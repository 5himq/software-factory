package api

import (
	"context"
	"crypto/tls"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

func validateExposureTLS(req ExposeRequest) error {
	var message string
	switch req.TLS {
	case TLSNone, TLSTailnetCert:
		if req.TLSFiles != nil {
			message = "tlsFiles requires tls=files"
		}
	case TLSFiles:
		if req.TLSFiles == nil || cleanAbsolutePath(req.TLSFiles.CertFile) == "" || cleanAbsolutePath(req.TLSFiles.KeyFile) == "" {
			message = "tls=files requires absolute and clean tlsFiles.certFile and tlsFiles.keyFile paths"
		}
	default:
		message = fmt.Sprintf("invalid tls mode %q: want none, tailnet-cert, or files", req.TLS)
	}
	if message != "" {
		return &apiError{http.StatusBadRequest, CodeBadRequest, message}
	}
	return nil
}

func (s *Server) exposureTLS(ctx context.Context, mode string, paths CertificateFiles) (*tls.Config, error) {
	config := &tls.Config{MinVersion: tls.VersionTLS12}
	switch mode {
	case TLSNone:
		return nil, nil
	case TLSTailnetCert:
		host, err := s.tailnetCertificateName(ctx)
		if err != nil {
			return nil, &apiError{http.StatusConflict, CodeConflict, err.Error()}
		}
		// Tailscale's public CA publishes this MagicDNS name in Certificate Transparency logs.
		get := func(ctx context.Context) (*tls.Certificate, error) {
			ctx, cancel := context.WithTimeout(ctx, time.Minute)
			defer cancel()
			certPEM, keyPEM, err := s.tn.CertPair(ctx, host)
			if err != nil {
				return nil, err
			}
			cert, err := tls.X509KeyPair(certPEM, keyPEM)
			if err != nil {
				return nil, err
			}
			return &cert, nil
		}
		// Verify issuance now. CertPair reuses Tailscale's cached pair and handles renewal.
		if _, err := get(ctx); err != nil {
			return nil, &apiError{http.StatusConflict, CodeConflict, fmt.Sprintf(
				"could not obtain the Tailscale HTTPS certificate for %s: %v", host, err)}
		}
		config.GetCertificate = func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			return get(hello.Context())
		}
	case TLSFiles:
		get, err := fileCertificate(paths, s.logf)
		if err != nil {
			return nil, &apiError{http.StatusBadRequest, CodeBadRequest, "load HTTPS certificate and key: " + err.Error()}
		}
		config.GetCertificate = get
	}
	return config, nil
}

func (s *Server) tailnetCertificateName(ctx context.Context) (string, error) {
	status, err := s.tn.Status(ctx)
	if err != nil {
		return "", fmt.Errorf("check Tailscale HTTPS support: %w", err)
	}
	var host string
	if status.Self != nil {
		host = strings.TrimSuffix(status.Self.DNSName, ".")
	}
	if host == "" || status.CurrentTailnet != nil && !status.CurrentTailnet.MagicDNSEnabled ||
		!slices.ContainsFunc(status.CertDomains, func(name string) bool {
			return strings.EqualFold(strings.TrimSuffix(name, "."), host)
		}) {
		return "", fmt.Errorf("tailnet cannot issue an HTTPS certificate for this node: enable HTTPS and MagicDNS in Tailscale, or provide PEM files (Headscale does not issue certificates)")
	}
	return host, nil
}

type certificateFileState [2]fs.FileInfo

func certificateFiles(paths CertificateFiles) (certificateFileState, error) {
	var state certificateFileState
	for i, path := range [2]string{paths.CertFile, paths.KeyFile} {
		path = cleanAbsolutePath(path)
		if path == "" {
			return state, fmt.Errorf("certificate and key paths must be absolute and clean")
		}
		info, err := os.Stat(path)
		if err != nil {
			return state, err
		}
		if !info.Mode().IsRegular() {
			return state, fmt.Errorf("%s is not a regular file", path)
		}
		state[i] = info
	}
	return state, nil
}

func (state certificateFileState) same(other certificateFileState) bool {
	for i, file := range state {
		if !os.SameFile(file, other[i]) || file.Size() != other[i].Size() ||
			file.Mode() != other[i].Mode() || !file.ModTime().Equal(other[i].ModTime()) {
			return false
		}
	}
	return true
}

func fileCertificate(paths CertificateFiles, logf func(string, ...any)) (func(*tls.ClientHelloInfo) (*tls.Certificate, error), error) {
	seen, err := certificateFiles(paths)
	if err != nil {
		return nil, err
	}
	first, err := tls.LoadX509KeyPair(paths.CertFile, paths.KeyFile)
	if err != nil {
		return nil, err
	}
	var mu sync.Mutex
	current := &first
	var lastError string
	return func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		mu.Lock()
		defer mu.Unlock()

		// Check on new handshakes. File identity detects a rename even when timestamps match.
		state, err := certificateFiles(paths)
		if err == nil && !seen.same(state) {
			seen = state
			var next tls.Certificate
			next, err = tls.LoadX509KeyPair(paths.CertFile, paths.KeyFile)
			if err == nil {
				current = &next
				lastError = ""
			}
		}
		if err != nil && err.Error() != lastError {
			// A rotation may replace the chain and key separately. Keep serving the last valid pair.
			lastError = err.Error()
			logf("expose: could not reload HTTPS certificate and key: %v", err)
		}
		return current, nil
	}, nil
}
