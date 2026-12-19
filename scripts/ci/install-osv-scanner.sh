#!/usr/bin/env bash
# Installs the pinned OSV-Scanner release into $OSV_SCANNER_INSTALL_DIR (default ~/.local/bin).
# The binary is checked against a SHA-256 pinned in this file. No root needed.
set -euo pipefail

VERSION="2.7.1"
INSTALL_DIR="${OSV_SCANNER_INSTALL_DIR:-$HOME/.local/bin}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    asset="osv-scanner_linux_amd64"
    sha256="fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8"
    ;;
  Darwin-arm64)
    asset="osv-scanner_darwin_arm64"
    sha256="b22c02877a811c8f78956e8643efa554932b7378f590d13f8e97d4e9448a29f3"
    ;;
  *)
    echo "install-osv-scanner: no pinned build for $(uname -s)-$(uname -m); install osv-scanner by hand" >&2
    exit 1
    ;;
esac

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

url="https://github.com/google/osv-scanner/releases/download/v${VERSION}/${asset}"
curl --fail --silent --show-error --location -o "$tmp/$asset" "$url"

if command -v sha256sum > /dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$asset" | cut -d' ' -f1)"
else
  actual="$(shasum -a 256 "$tmp/$asset" | cut -d' ' -f1)"
fi
if [ "$actual" != "$sha256" ]; then
  echo "install-osv-scanner: checksum mismatch for $asset (expected $sha256, got $actual)" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
install -m 0755 "$tmp/$asset" "$INSTALL_DIR/osv-scanner"
echo "install-osv-scanner: installed osv-scanner ${VERSION} to $INSTALL_DIR/osv-scanner"
