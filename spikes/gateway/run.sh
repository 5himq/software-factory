#!/usr/bin/env bash
# Reproduces the P0-08 spike: agentgateway + credential broker + negative tests.
#
#   ./run.sh               full run, then tear everything down
#   ./run.sh --keep        leave the default stack running afterwards (for poking at it)
#   ./run.sh --mutations   also prove each control is load-bearing (about 2 min more)
#   ./run.sh --down        tear down a stack left behind by --keep
#
# Needs Docker, Bun >= 1.2.15 and Node 24 (picked up through nvm if present).
# Uses ports 59000-59041 on 127.0.0.1 and containers named sf-p0-08-*.
# No real credential is involved: every key is generated here and deleted at the end.
#
# The default stack (docker-compose.yaml) is what an agent's traffic can reach.
# The gateway that is wrong on purpose (negative-controls/) is added as an
# overlay only after the default stack has passed its own tests, and is removed
# again before --keep hands the stack over.
set -euo pipefail

SPIKE_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SPIKE_DIR/../.." && pwd)"
cd "$SPIKE_DIR"

KEEP=0
MUTATIONS=0
DOWN_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    --mutations) MUTATIONS=1 ;;
    --down) DOWN_ONLY=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

export SF_UID="$(id -u)" SF_GID="$(id -g)"

# The default stack, and the default stack plus the negative controls.
DEFAULT_STACK=(-f docker-compose.yaml)
TEST_STACK=(-f docker-compose.yaml -f negative-controls/docker-compose.yaml)

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

teardown() {
  docker compose "${TEST_STACK[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  # Compose refuses to load a file whose env_file is gone, so remove by name too.
  leftovers="$(docker ps -aq --filter 'name=^sf-p0-08-' 2>/dev/null || true)"
  # shellcheck disable=SC2086
  [ -z "$leftovers" ] || docker rm -f $leftovers >/dev/null 2>&1 || true
  docker network rm sf-p0-08-net >/dev/null 2>&1 || true
  rm -rf "$SPIKE_DIR/.run"
}

if [ "$DOWN_ONLY" = 1 ]; then
  teardown
  echo "stack removed"
  exit 0
fi

# Node 24 is not always the default (AGENTS.md).
if ! node -v 2>/dev/null | grep -q '^v24\.'; then
  if [ -s "$HOME/.nvm/nvm.sh" ]; then
    set +u
    # shellcheck disable=SC1091
    . "$HOME/.nvm/nvm.sh"
    cd "$REPO_DIR"
    nvm use >/dev/null || true
    cd "$SPIKE_DIR"
    set -u
  fi
fi
node -v | grep -q '^v24\.' || { echo "Node 24 is required (found $(node -v 2>/dev/null || echo none))" >&2; exit 1; }
command -v bun >/dev/null || { echo "bun is required" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is not running" >&2; exit 1; }
[ -d "$REPO_DIR/node_modules/jose" ] || (cd "$REPO_DIR" && bun install)

wait_for() { # wait_for <url> <name>: until the listener answers 401 to an unauthenticated POST
  printf 'waiting for %s ' "$2"
  code=000
  for _ in $(seq 1 120); do
    code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$1" || true)"
    [ "$code" = 401 ] && break
    printf '.'
    sleep 0.5
  done
  echo " HTTP $code"
  [ "$code" = 401 ] || { echo "$2 did not come up" >&2; exit 1; }
}

RESULT=1
finish() {
  if [ "$KEEP" = 1 ] && [ "$RESULT" = 0 ]; then
    echo
    echo "Default stack left running (--keep), without the negative controls."
    echo "Try: bun scripts/mint-run-token.ts --profile bugfix-small"
    echo "Remove it with: ./run.sh --down"
  else
    if [ "$RESULT" != 0 ]; then
      echo
      echo "FAILED. Container logs, scanned first and then redacted (last 30 lines each):"
      # Never raw: a failure caused by a logged secret must not publish that secret.
      bun scripts/log-scan.ts --diagnostics --tail 30 || true
    fi
    teardown
  fi
}
trap finish EXIT

step "1/10 typecheck the spike"
(cd "$REPO_DIR" && bun x tsc -p spikes/gateway/tsconfig.json)

step "2/10 broker and model-proxy unit tests (no Docker), on Node (Vitest) and on Bun"
(cd "$REPO_DIR" && bun x vitest run packages/broker packages/model-proxy)
(cd "$REPO_DIR" && bun test packages/broker packages/model-proxy)

step "3/10 generate runtime keys and start the default stack"
teardown
bun src/setup.ts
docker compose "${DEFAULT_STACK[@]}" up -d --quiet-pull
wait_for http://127.0.0.1:59000/mcp "the gateway"
docker compose "${DEFAULT_STACK[@]}" ps --format 'table {{.Name}}\t{{.Status}}\t{{.Ports}}'
if docker compose "${DEFAULT_STACK[@]}" ps --format '{{.Ports}}' | grep -E '0\.0\.0\.0|\[::\]' >/dev/null; then
  echo "a port is published on a non-loopback address" >&2
  exit 1
fi
# The default stack has one gateway listener. Nothing may answer on the
# negative-control port, and no negative-control container may exist.
if docker ps -a --format '{{.Names}}' | grep -q '^sf-p0-08-gateway-negative$'; then
  echo "the default stack started the negative-control gateway" >&2
  exit 1
fi
if curl -s -o /dev/null --max-time 2 -X POST http://127.0.0.1:59002/no-rules/mcp; then
  echo "something answers on the negative-control port 59002 in the default stack" >&2
  exit 1
fi
echo "default stack: one gateway listener (59000); nothing listens on 59002"

step "4/10 end-to-end tests against the default stack, on Node 24 (Vitest)"
bun x vitest run --config vitest.config.ts

step "5/10 the same tests on Bun"
bun test ./test

step "6/10 add the negative controls (a second gateway that is wrong on purpose)"
bun negative-controls/setup.ts
docker compose "${TEST_STACK[@]}" up -d --quiet-pull
# The overlay publishes on any free loopback port; the tests and the mutation check read it here.
negative_port="$(docker compose "${TEST_STACK[@]}" port gateway-negative 59002)"
export SF_NEGATIVE_GATEWAY_PORT="${negative_port##*:}"
wait_for "http://127.0.0.1:$SF_NEGATIVE_GATEWAY_PORT/no-rules/mcp" "the negative-control gateway"
wait_for http://127.0.0.1:59000/mcp "the gateway"
# The broker was recreated to learn the negative-control client: let it reconnect.
for _ in $(seq 1 60); do
  docker inspect -f '{{.State.Health.Status}}' sf-p0-08-broker 2>/dev/null | grep -q '^healthy$' && break
  sleep 0.5
done
sleep 2

step "7/10 negative-control tests, on Node 24 (Vitest) and on Bun"
bun x vitest run --config negative-controls/vitest.config.ts
bun test ./negative-controls

step "8/10 no token material in any container log"
# Before any log line is printed: a secret in a log fails the run here.
bun scripts/log-scan.ts

step "9/10 what the mock upstream logged for the bearer tokens it received (sample)"
bun scripts/log-scan.ts --grep '"event":"bearer_token"' --tail 4 sf-p0-08-upstream-tracker
bun scripts/log-scan.ts --grep '"accepted":false' --tail 2 sf-p0-08-upstream-tracker
bun scripts/log-scan.ts --grep '"event":"bearer_token"' --tail 2 sf-p0-08-upstream-wiki

step "10/10 latency of the security path"
bun scripts/measure.ts

if [ "$MUTATIONS" = 1 ]; then
  step "extra: mutation check (break each control, expect the tests to notice)"
  bun scripts/mutation-check.ts
fi

if [ "$KEEP" = 1 ]; then
  step "extra: remove the negative controls before handing the stack over (--keep)"
  docker compose "${DEFAULT_STACK[@]}" up -d --remove-orphans --quiet-pull
  wait_for http://127.0.0.1:59000/mcp "the gateway"
  if docker ps -a --format '{{.Names}}' | grep -q '^sf-p0-08-gateway-negative$'; then
    echo "the negative-control gateway is still there" >&2
    exit 1
  fi
fi

RESULT=0
step "PASSED"
