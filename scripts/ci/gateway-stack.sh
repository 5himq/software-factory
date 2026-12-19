#!/usr/bin/env bash
# Hook (P0-08): the gateway stack, end to end, plus the mutation check.
#
# Delegates to spikes/gateway/run.sh --mutations: the default Docker stack (agentgateway,
# broker, coordinator, two mock upstreams), its tests on Node 24 and on Bun, the negative
# controls, the log scan, and a check that breaks each control and expects a test to fail.
# It takes about 160 s locally, and uses ports 59000-59041 on 127.0.0.1 and containers
# named sf-p0-08-*. run.sh tears its stack down on exit, also after a failure.
#
# Without Docker, run.sh fails. That is right in CI and wrong on a laptop, so this wrapper
# checks the tools first: in CI (CI=true) a missing tool fails the job, and locally it skips.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [ ! -f spikes/gateway/run.sh ]; then
  echo "gateway-stack: skipped, spikes/gateway/run.sh does not exist"
  exit 0
fi

missing=""
for tool in docker curl bun; do
  command -v "$tool" > /dev/null 2>&1 || missing="$missing $tool"
done
if [ -z "$missing" ]; then
  docker compose version > /dev/null 2>&1 || missing="$missing docker-compose-plugin"
  docker info > /dev/null 2>&1 || missing="$missing docker-daemon"
fi
if [ -n "$missing" ]; then
  if [ "${CI:-}" = "true" ]; then
    echo "gateway-stack: CI cannot run the stack, missing:$missing" >&2
    exit 1
  fi
  echo "gateway-stack: skipped locally, missing:$missing"
  exit 0
fi

# Pull the pinned agentgateway image with retries first; compose then finds it locally.
# shellcheck disable=SC2046
bash scripts/ci/docker-pull.sh $(grep -ho 'cr\.agentgateway\.dev/[^"[:space:]]*' \
  spikes/gateway/docker-compose.yaml spikes/gateway/negative-controls/docker-compose.yaml | sort -u)

echo "gateway-stack: spikes/gateway/run.sh --mutations"
bash spikes/gateway/run.sh --mutations
echo "gateway-stack: ok"
