#!/bin/sh
# Agentrail factory installer for macOS and Linux (https://get.agentrail.co).
#
#   curl -fsSL https://get.agentrail.co | sh
#   FACTORY_ENROLL_URL=<url> FACTORY_ENROLL_TOKEN="$(cat enroll.token)" \
#     sh -c "$(curl -fsSL https://get.agentrail.co)" -- --service
#
# Prefer the FACTORY_ENROLL_* environment variables over `--enroll <url> <token>`: a single-use
# enrollment token passed on argv lands in shell history and /proc/<pid>/cmdline. The --enroll
# flag still works for non-interactive automation.
#
# Downloads the release archive for this machine, verifies it against SHA256SUMS and against the
# build provenance GitHub attests for the release, unpacks it under FACTORY_PREFIX_DIR and links
# bin/factory and bin/factory-net into FACTORY_INSTALL_DIR. Nothing is installed unless both
# checks pass: SHA256SUMS comes from the same origin as the archive, so on its own it cannot tell
# a corrupted download from a substituted one.
#
# Environment:
#   FACTORY_VERSION           release to install, such as 0.2.0 (default: latest)
#   FACTORY_RELEASE_BASE_URL  download base (default: GitHub Releases of agentrail-co/software-factory)
#   FACTORY_INSTALL_DIR       where the commands are linked (default: $HOME/.local/bin)
#   FACTORY_PREFIX_DIR        where releases are unpacked (default: $HOME/.local/share/agentrail)
#   FACTORY_ENROLL_URL, FACTORY_ENROLL_TOKEN
#                             enroll a runner without putting the token on the command line
set -eu

REPOSITORY="agentrail-co/software-factory"
DEFAULT_BASE_URL="https://github.com/${REPOSITORY}/releases/download"

say() { printf 'factory-install: %s\n' "$*"; }
die() {
  printf 'factory-install: error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
Usage: install.sh [--version <version>] [--enroll <url> <token>] [--service] [--allow-unverified]

  --version <version>     install this release instead of the latest one
  --enroll <url> <token>  enroll this machine as a runner after installing
                          (prefer FACTORY_ENROLL_URL and FACTORY_ENROLL_TOKEN: a token on
                          argv is visible in shell history and /proc/<pid>/cmdline)
  --service               install the runner as a background service after installing
  --allow-unverified      install without the provenance check when gh is not installed
  -h, --help              show this help
USAGE
}

# The staging step (deploy/agentrail-get/stage.ts) replaces this placeholder with the release
# version the published installer was staged for, so a plain `curl | sh` installs that exact,
# provenance-verified release instead of whatever `latest` has since moved to. A source checkout
# keeps the placeholder and falls back to `latest`.
pinned_version="__FACTORY_PINNED_VERSION__"
case "$pinned_version" in *FACTORY_PINNED_VERSION*) pinned_version="latest" ;; esac
version="${FACTORY_VERSION:-$pinned_version}"
enroll_url="${FACTORY_ENROLL_URL:-}"
enroll_token="${FACTORY_ENROLL_TOKEN:-}"
service=0
allow_unverified=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "--version needs a value"
      version="$2"
      shift 2
      ;;
    --version=*)
      version="${1#--version=}"
      shift
      ;;
    --enroll)
      [ "$#" -ge 3 ] || die "--enroll needs a URL and a token"
      enroll_url="$2"
      enroll_token="$3"
      shift 3
      ;;
    --service)
      service=1
      shift
      ;;
    --allow-unverified)
      allow_unverified=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      die "unknown argument: $1"
      ;;
  esac
done
if [ -n "$enroll_url" ] && [ -z "$enroll_token" ]; then die "enrollment needs a token"; fi
if [ -z "$enroll_url" ] && [ -n "$enroll_token" ]; then die "enrollment needs a URL"; fi

[ -n "${HOME:-}" ] || die "HOME is not set"
base_url="${FACTORY_RELEASE_BASE_URL:-$DEFAULT_BASE_URL}"
base_url="${base_url%/}"
install_dir="${FACTORY_INSTALL_DIR:-$HOME/.local/bin}"
prefix_dir="${FACTORY_PREFIX_DIR:-$HOME/.local/share/agentrail}"

# Plain HTTP is accepted only for a server on this machine (tests and local mirrors).
case "$base_url" in
  https://*) secure=1 ;;
  http://127.0.0.1:* | http://127.0.0.1/* | http://localhost:* | http://localhost/*) secure=0 ;;
  *) die "FACTORY_RELEASE_BASE_URL must use https: $base_url" ;;
esac

# download <url> <file>
download() {
  if command -v curl >/dev/null 2>&1; then
    if [ "$secure" = 1 ]; then
      curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 -o "$2" "$1"
    else
      curl -fsSL --retry 3 -o "$2" "$1"
    fi
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    die "curl or wget is required"
  fi
}

# Resolves "latest" from the redirect GitHub sends for /releases/latest.
resolve_latest() {
  latest_url="${FACTORY_LATEST_URL:-https://github.com/${REPOSITORY}/releases/latest}"
  if command -v curl >/dev/null 2>&1; then
    effective="$(curl -fsSLI --proto '=https' --proto-redir '=https' -o /dev/null -w '%{url_effective}' "$latest_url")" ||
      die "could not resolve the latest release from $latest_url"
  else
    effective="$(wget -S --spider "$latest_url" 2>&1 | sed -n 's/^ *[Ll]ocation: *//p' | tail -n 1 | tr -d '\r')"
  fi
  tag="${effective##*/}"
  case "$tag" in
    v[0-9]*) printf '%s\n' "${tag#v}" ;;
    *) die "could not resolve the latest release from $latest_url (set FACTORY_VERSION)" ;;
  esac
}

detect_target() {
  os="$(uname -s)"
  case "$os" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    MINGW* | MSYS* | CYGWIN* | Windows_NT)
      die "on Windows, run: irm https://get.agentrail.co/install.ps1 | iex"
      ;;
    *) die "unsupported operating system: $os" ;;
  esac
  arch="$(uname -m)"
  case "$arch" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) die "unsupported architecture: $arch" ;;
  esac
  # An x64 shell under Rosetta still runs on Apple silicon: install the native build.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] &&
    [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  libc=""
  if [ "$os" = linux ]; then
    if ls /lib/ld-musl-* >/dev/null 2>&1; then
      libc="-musl"
    elif ldd --version 2>&1 | grep -qi musl; then
      libc="-musl"
    fi
  fi
  printf '%s-%s%s\n' "$os" "$arch" "$libc"
}

# verify_provenance <archive> — the release archives are built by the release workflow, which
# attests their provenance. gh checks that attestation against this repository, so a substituted
# archive fails here even when its checksum matches a substituted SHA256SUMS.
verify_provenance() {
  if command -v gh >/dev/null 2>&1; then
    # gh's own error stays visible: it names the fix when the CLI is installed but not signed in.
    # The source ref and signer workflow pin the attestation to this release's tag and to the
    # workflow that builds it, so a compromised mirror cannot substitute an older attested
    # archive for the version being installed.
    gh attestation verify "$1" --repo "$REPOSITORY" \
      --source-ref "refs/tags/v$version" \
      --signer-workflow "$REPOSITORY/.github/workflows/release.yml" >/dev/null ||
      die "could not verify the build provenance of $1 against $REPOSITORY (run gh auth login if gh is not signed in)"
    say "provenance verified"
    return 0
  fi
  if [ "$allow_unverified" != 1 ]; then
    die "gh is required to verify the release provenance: install it from https://cli.github.com, or re-run with --allow-unverified to install without that check"
  fi
  say "warning: gh is not installed, so the release provenance was not verified"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 -r "$1" | awk '{print $1}'
  else
    die "sha256sum, shasum or openssl is required to verify the download"
  fi
}

command -v tar >/dev/null 2>&1 || die "tar is required"
command -v gzip >/dev/null 2>&1 || die "gzip is required"

if [ "$version" = latest ]; then version="$(resolve_latest)"; fi
version="${version#v}"
case "$version" in
  [0-9]*) ;;
  *) die "invalid version: $version" ;;
esac
target="$(detect_target)"
name="factory-${version}-${target}"
archive="${name}.tar.gz"
url="${base_url}/v${version}"

tmp="$(mktemp -d 2>/dev/null || mktemp -d -t factory-install)"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM

say "installing factory ${version} for ${target}"
download "${url}/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download ${url}/SHA256SUMS"
download "${url}/${archive}" "$tmp/$archive" || die "could not download ${url}/${archive}"

expected="$(awk -v f="$archive" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || die "SHA256SUMS has no entry for $archive"
actual="$(sha256_of "$tmp/$archive")"
[ "$expected" = "$actual" ] || die "checksum mismatch for $archive (expected $expected, got $actual)"
say "checksum verified"
verify_provenance "$tmp/$archive"

mkdir -p "$tmp/unpack"
(cd "$tmp/unpack" && gzip -dc "../$archive" | tar -xf -) || die "could not extract $archive"
[ -x "$tmp/unpack/$name/bin/factory" ] || die "$archive does not contain $name/bin/factory"
[ -x "$tmp/unpack/$name/bin/factory-net" ] || die "$archive does not contain $name/bin/factory-net"

versions="$prefix_dir/versions"
mkdir -p "$versions" "$install_dir"
rm -rf "${versions:?}/$name.new"
mv "$tmp/unpack/$name" "$versions/$name.new"
rm -rf "${versions:?}/$name"
mv "$versions/$name.new" "$versions/$name"
ln -sfn "versions/$name" "$prefix_dir/current"
for command in factory factory-net; do
  ln -sfn "$prefix_dir/current/bin/$command" "$install_dir/$command"
done
say "installed $("$install_dir/factory" --version 2>/dev/null || printf 'factory %s' "$version") to $install_dir"

case ":${PATH:-}:" in
  *":$install_dir:"*) ;;
  *)
    say "$install_dir is not on your PATH. Add it with:"
    # shellcheck disable=SC2016 # print $PATH literally for the user's profile
    printf '\n    export PATH="%s:$PATH"\n\n' "$install_dir"
    say "and put that line in your shell profile (~/.profile, ~/.bashrc or ~/.zshrc)."
    ;;
esac

if [ -n "$enroll_url" ]; then
  say "enrolling this machine as a runner with $enroll_url"
  # Hand the token to the child in the environment, never on its argv, so it stays out of the
  # process list (/proc/<pid>/cmdline) for the duration of the enroll call.
  FACTORY_ENROLL_TOKEN="$enroll_token" "$install_dir/factory" runner enroll --url "$enroll_url"
fi
if [ "$service" = 1 ]; then
  say "installing the runner service"
  "$install_dir/factory" runner service install
fi
