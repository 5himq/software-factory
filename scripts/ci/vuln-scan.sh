#!/usr/bin/env bash
# Scans for known vulnerabilities and appends what it finds to a Markdown report.
#   vuln-scan.sh install-govulncheck <dir>       installs the pinned govulncheck into <dir>
#   vuln-scan.sh go <module dir> [GOOS GOARCH]   govulncheck over one Go module, with the Go on PATH
#   vuln-scan.sh osv                             OSV-Scanner over bun.lock and the Go modules
# Findings exit 0 and are recorded: the report goes to $VULN_REPORT (default
# $RUNNER_TEMP/vuln-report.md in CI, ./vuln-report.md locally) and
# a line `found` is appended to $VULN_REPORT.found. A scanner that fails to run exits non-zero.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

GOVULNCHECK_VERSION="v1.11.0"
REPORT="${VULN_REPORT:-${RUNNER_TEMP:-.}/vuln-report.md}"
GO_MODULES=(go/factory-net go/cel-wasm)

record() {
  local title="$1" out="$2"
  {
    echo "## $title"
    echo
    echo '```'
    cat "$out"
    echo '```'
    echo
  } >> "$REPORT"
  echo found >> "$REPORT.found"
}

# Built for this machine: GOOS and GOARCH only select what govulncheck analyses.
install_govulncheck() {
  env -u GOOS -u GOARCH GOBIN="$1" go install "golang.org/x/vuln/cmd/govulncheck@${GOVULNCHECK_VERSION}"
}

out="$(mktemp)"
trap 'rm -f "$out"' EXIT

case "${1:-}" in
  install-govulncheck)
    install_govulncheck "${2:?install directory}"
    echo "vuln-scan: installed govulncheck ${GOVULNCHECK_VERSION} to $2"
    ;;
  go)
    module="${2:?module directory}"
    # govulncheck reports the standard library of the Go on PATH, so a module is scanned with
    # the Go it builds with. The govulncheck binary itself can come from a newer Go.
    if ! command -v govulncheck > /dev/null 2>&1; then
      bin="$(mktemp -d)"
      trap 'rm -f "$out"; rm -rf "$bin"' EXIT
      install_govulncheck "$bin"
      PATH="$bin:$PATH"
    fi
    status=0
    (
      cd "$module"
      if [ -n "${3:-}" ]; then export GOOS="$3" GOARCH="${4:?GOARCH}"; fi
      govulncheck ./...
    ) > "$out" 2>&1 || status=$?
    cat "$out"
    # govulncheck exits 3 when the code calls a vulnerable symbol.
    case "$status" in
      0) echo "vuln-scan: $module clean" ;;
      3) record "govulncheck: $module ($(go env GOVERSION))" "$out" ;;
      *) echo "vuln-scan: govulncheck failed on $module (exit $status)" >&2; exit "$status" ;;
    esac
    ;;
  osv)
    args=(scan source --lockfile bun.lock)
    for m in "${GO_MODULES[@]}"; do args+=(--lockfile "$m/go.mod"); done
    status=0
    osv-scanner "${args[@]}" > "$out" 2>&1 || status=$?
    cat "$out"
    # OSV-Scanner exits 1 when it finds vulnerabilities.
    case "$status" in
      0) echo "vuln-scan: lockfiles clean" ;;
      1) record "OSV-Scanner: bun.lock and Go modules" "$out" ;;
      *) echo "vuln-scan: osv-scanner failed (exit $status)" >&2; exit "$status" ;;
    esac
    ;;
  *)
    echo "usage: vuln-scan.sh install-govulncheck <dir> | go <module dir> [GOOS GOARCH] | osv" >&2
    exit 2
    ;;
esac
