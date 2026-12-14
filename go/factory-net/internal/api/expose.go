package api

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"tailscale.com/ipn/ipnstate"
)

type exposure struct {
	generation io.ReadCloser
	https      *HTTPSPlane
	info       Exposure
	ln         net.Listener
	srv        *http.Server
	owner      string
	files      CertificateFiles
	// The data plane's routes (startDataPlane), or an exposure's reverse proxy to its target,
	// replaceable in place.
	plane  *planeHandler
	target *target
}

// Expose makes a local server reachable on the tailnet at the given port.
//
// A port exposed already is in use while its target answers. When its target no longer answers
// (a server whose process died without unexposing, such as a coordinator that crashed and starts
// its listener again on a new socket; P2-R2a H3), the same owner can replace the target in place.
// Changing TLS mode or the configured certificate paths requires stopping the old exposure explicitly.
func (s *Server) Expose(req ExposeRequest) (Exposure, error) {
	e, _, err := s.expose(context.Background(), req, "")
	return e, err
}

func (s *Server) expose(ctx context.Context, req ExposeRequest, owner string) (Exposure, bool, error) {
	if req.TLS == "" {
		req.TLS = TLSNone
	}
	if req.Port < 1 || req.Port > 65535 {
		return Exposure{}, false, &apiError{http.StatusBadRequest, CodeBadRequest, fmt.Sprintf("port %d out of range 1-65535", req.Port)}
	}
	if err := validateExposureTLS(req); err != nil {
		return Exposure{}, false, err
	}
	destination, err := parseTarget(req.Target)
	if err != nil {
		return Exposure{}, false, &apiError{http.StatusBadRequest, CodeBadRequest, err.Error()}
	}

	if req.Private {
		if err := checkPrivateSocket(destination.unix); err != nil {
			return Exposure{}, false, &apiError{http.StatusBadRequest, CodeBadRequest, err.Error()}
		}
		destination.private = true
	}
	inUse := func() error {
		return &apiError{http.StatusConflict, CodeConflict, fmt.Sprintf("tailnet port %d is already exposed", req.Port)}
	}

	s.mu.Lock()
	if s.closing || (s.dataPlane != nil && s.dataPlane.info.Port == req.Port) {
		s.mu.Unlock()
		return Exposure{}, false, inUse()
	}
	var files CertificateFiles
	if req.TLSFiles != nil {
		files = *req.TLSFiles
	}
	old := s.exposed[req.Port]
	var previous *target
	if old != nil {
		if old.owner != owner || old.info.TLS != req.TLS || old.files != files {
			s.mu.Unlock()
			return Exposure{}, false, inUse()
		}
		previous = old.target
	}
	s.mu.Unlock()
	if previous != nil && previous.answers(s.dialTimeout) {
		return Exposure{}, false, inUse()
	}
	config, err := s.exposureTLS(ctx, req.TLS, files)
	if err != nil {
		return Exposure{}, false, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	// Certificate acquisition and liveness checks can take time. The port and any old target
	// must still be in the state we checked before starting them.
	if s.closing || (s.dataPlane != nil && s.dataPlane.info.Port == req.Port) ||
		s.exposed[req.Port] != old || (old != nil && old.target != previous) {
		return Exposure{}, false, inUse()
	}
	if err := ctx.Err(); err != nil {
		return Exposure{}, false, err
	}
	if old != nil {
		old.plane.set(destination.reverseProxy(s.logf))
		old.info.Target = req.Target
		old.target = destination
		s.logf("expose: tailnet port %d taken over from a target that no longer answers -> %s", req.Port, req.Target)
		return old.info, false, nil
	}
	ln, err := s.tn.Listen(":" + strconv.Itoa(req.Port))
	if err != nil {
		return Exposure{}, false, &apiError{http.StatusConflict, CodeConflict, fmt.Sprintf("listen on tailnet port %d: %v", req.Port, err)}
	}
	if config != nil {
		ln = tls.NewListener(ln, config)
	}
	handler := &planeHandler{}
	handler.set(destination.reverseProxy(s.logf))
	e := &exposure{
		info: Exposure{Port: req.Port, Target: req.Target, TLS: req.TLS},
		ln:   ln,
		srv: &http.Server{
			Handler:                      s.requireTailnetPeer(handler),
			DisableGeneralOptionsHandler: true,
			ReadHeaderTimeout:            10 * time.Second,
		},
		plane:  handler,
		target: destination,
		owner:  owner,
		files:  files,
	}
	s.exposed[req.Port] = e
	go func() {
		if err := e.srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			s.logf("expose: tailnet port %d stopped: %v", req.Port, err)
		}
	}()
	s.logf("expose: tailnet port %d -> %s (tls=%s)", req.Port, req.Target, req.TLS)
	return e.info, true, nil
}

// Generic exposures authenticate the connection here. The downstream
// application still decides which authenticated peers may use each route.
func (s *Server) requireTailnetPeer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/mcp" {
			if r.RequestURI != "/mcp" {
				w.WriteHeader(403)
				return
			}
			host := r.Host
			if h, _, err := net.SplitHostPort(host); err == nil {
				host = h
			}
			for k := range r.Header {
				if strings.EqualFold(k, "Forwarded") || strings.HasPrefix(strings.ToLower(k), "x-forwarded-") {
					w.WriteHeader(403)
					return
				}
			}
			if r.TLS != nil && r.TLS.ServerName != host {
				w.WriteHeader(403)
				return
			}
		}
		if s.tailnetPeer(r) == nil {
			// Reply immediately instead of waiting for net/http to drain the upload.
			w.Header().Set("Connection", "close")
			_ = http.NewResponseController(w).SetReadDeadline(time.Now())
			writeError(w, http.StatusUnauthorized, CodeUnauthenticated, "tailnet peer identity required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// Unexpose stops serving a tailnet port. It reports whether it was exposed.
func (s *Server) Unexpose(ctx context.Context, port int) bool {
	return s.unexpose(ctx, port, "") == nil
}

func (s *Server) unexpose(ctx context.Context, port int, owner string) error {
	s.mu.Lock()
	e := s.exposed[port]
	if e == nil {
		s.mu.Unlock()
		return &apiError{http.StatusNotFound, CodeNotFound, fmt.Sprintf("tailnet port %d is not exposed", port)}
	}
	if owner != "" && e.owner != owner {
		s.mu.Unlock()
		return &apiError{http.StatusConflict, CodeConflict, fmt.Sprintf("tailnet port %d is exposed by another owner", port)}
	}
	delete(s.exposed, port)
	s.mu.Unlock()
	_ = e.srv.Shutdown(ctx)
	_ = e.ln.Close()
	s.logf("expose: tailnet port %d closed", port)
	return nil
}

// Close stops every exposure.
func (s *Server) Close(ctx context.Context) {
	s.mu.Lock()
	// An HTTPS listener owns these device grants for its current generation.
	for _, g := range s.grants {
		if g.device != nil {
			s.removeDataGrant(g)
		}
	}
	s.closing = true
	// Keep the tombstones for the final snapshot and any save that is already in flight.
	for _, revoked := range s.revokedGrants {
		revoked.timer.Stop()
	}
	saveRevocations := s.revocationLoadErr == nil && len(s.revokedGrants) != 0
	ports := make([]int, 0, len(s.exposed))
	for p := range s.exposed {
		ports = append(ports, p)
	}
	s.mu.Unlock()
	s.stopDataPlane()
	if saveRevocations {
		if err := s.saveGrantRevocations(); err != nil {
			s.logf("save data-plane revocations on shutdown: %v", err)
		}
	}
	for _, p := range ports {
		s.Unexpose(ctx, p)
	}
}

// Exposures lists the exposures, with URLs when st knows the node's name.
func (s *Server) Exposures(st *ipnstate.Status) []Exposure {
	s.mu.Lock()
	out := make([]Exposure, 0, len(s.exposed))
	for _, e := range s.exposed {
		out = append(out, e.info)
	}
	s.mu.Unlock()
	slices.SortFunc(out, func(a, b Exposure) int { return a.Port - b.Port })
	if st != nil && st.Self != nil && st.Self.DNSName != "" {
		host := strings.TrimSuffix(st.Self.DNSName, ".")
		for i := range out {
			out[i].URL = exposureURL(host, out[i])
		}
	}
	return out
}

func exposureURL(host string, e Exposure) string {
	scheme, def := "http", 80
	if e.TLS == TLSTailnetCert || e.TLS == TLSFiles {
		scheme, def = "https", 443
	}
	if e.Port == def {
		return scheme + "://" + host
	}
	return scheme + "://" + net.JoinHostPort(host, strconv.Itoa(e.Port))
}

func (s *Server) handleListExposed(w http.ResponseWriter, r *http.Request) {
	st, _ := s.tn.Status(r.Context())
	writeJSON(w, http.StatusOK, s.Exposures(st))
}

func (s *Server) handleExpose(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ExposeRequest
		Owner string `json:"owner,omitempty"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	if req.TLS == TLSTailnetCert && !s.running(w, r.Context()) {
		return
	}
	e, created, err := s.expose(r.Context(), req.ExposeRequest, req.Owner)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	st, _ := s.tn.Status(r.Context())
	if st != nil && st.Self != nil && st.Self.DNSName != "" {
		e.URL = exposureURL(strings.TrimSuffix(st.Self.DNSName, "."), e)
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, e)
}

func (s *Server) handleUnexpose(w http.ResponseWriter, r *http.Request) {
	port, err := strconv.Atoi(r.PathValue("port"))
	if err != nil {
		writeError(w, http.StatusBadRequest, CodeBadRequest, "port must be a number")
		return
	}
	if err := s.unexpose(r.Context(), port, r.URL.Query().Get("owner")); err != nil {
		writeAPIError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// target is where an exposure forwards requests.
type target struct {
	origin  *url.URL // scheme and host used on the outgoing request
	unix    string   // socket path, when the target is a Unix socket
	private bool
}

// parseTarget accepts a loopback HTTP origin or "unix:/abs/path". Anything
// else is refused: an exposure must not turn the node into an open relay.
func parseTarget(raw string) (*target, error) {
	if path, ok := strings.CutPrefix(raw, "unix:"); ok {
		if !strings.HasPrefix(path, "/") {
			return nil, fmt.Errorf("target %q: unix socket path must be absolute", raw)
		}
		return &target{origin: &url.URL{Scheme: "http", Host: "localhost"}, unix: path}, nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.Host == "" {
		return nil, fmt.Errorf("target %q: want http://127.0.0.1:<port> or unix:/path", raw)
	}
	if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.User != nil {
		return nil, fmt.Errorf("target %q: want an origin only, with no path, query or credentials", raw)
	}
	switch u.Hostname() {
	case "127.0.0.1", "::1", "localhost":
	default:
		return nil, fmt.Errorf("target %q: host must be loopback (127.0.0.1, ::1 or localhost)", raw)
	}
	return &target{origin: &url.URL{Scheme: "http", Host: u.Host}}, nil
}

// answers reports whether something accepts a connection at the target now.
func (t *target) answers(timeout time.Duration) bool {
	network, addr := "tcp", t.origin.Host
	if t.unix != "" {
		network, addr = "unix", t.unix
	}
	conn, err := net.DialTimeout(network, addr, timeout)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func (t *target) reverseProxy(logf func(string, ...any)) http.Handler {
	tr := &http.Transport{
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     90 * time.Second,
	}
	if t.unix != "" {
		path := t.unix
		tr.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			if t.private {
				if err := checkPrivateSocket(path); err != nil {
					return nil, err
				}
			}
			var d net.Dialer
			return d.DialContext(ctx, "unix", path)
		}
	}
	return &httputil.ReverseProxy{
		Transport: tr,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(t.origin)
			pr.Out.Host = pr.In.Host
			stripOwnHeaders(pr.Out.Header)
			// RemoteAddr is the peer's tailnet ip:port, set by tsnet.
			pr.Out.Header.Set(HeaderRemoteAddr, pr.In.RemoteAddr)
			if !(t.private && pr.In.URL.Path == "/mcp") {
				pr.SetXForwarded()
			}
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			logf("expose: forwarding to %s failed: %v", t.origin.Host, err)
			writeError(w, http.StatusBadGateway, CodeUnavailable, "the local server behind this port did not answer")
		},
	}
}

// The caller selects the directory. Reject traversal instead of silently
// redirecting a path containing a symlink followed by "..".
func cleanAbsolutePath(path string) string {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) || clean != path {
		return ""
	}
	return clean
}

func checkPrivateSocket(path string) error {
	path = cleanAbsolutePath(path)
	if path == "" {
		return errors.New("private exposure requires a Unix socket with a clean absolute path")
	}
	dir, err := os.Lstat(filepath.Dir(path))
	if err != nil || !dir.IsDir() || dir.Mode().Perm() != 0o700 || !ownedByUser(dir) {
		return errors.New("private exposure requires an owner-only 0700 socket directory")
	}
	sock, err := os.Lstat(path)
	if err != nil || sock.Mode().Type() != os.ModeSocket || sock.Mode().Perm() != 0o600 || !ownedByUser(sock) {
		return errors.New("private exposure requires an owner-only 0600 socket")
	}
	return nil
}

type apiError struct {
	status int
	code   string
	msg    string
}

func (e *apiError) Error() string { return e.msg }

func writeAPIError(w http.ResponseWriter, err error) {
	var ae *apiError
	if errors.As(err, &ae) {
		writeError(w, ae.status, ae.code, ae.msg)
		return
	}
	writeError(w, http.StatusInternalServerError, CodeInternal, err.Error())
}
