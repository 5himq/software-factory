#!/usr/bin/env bash
# Pulls digest-pinned images, retrying each with a bounded exponential backoff.
# cr.agentgateway.dev sits behind Cloudflare and now and then answers 522; one such
# timeout should not fail the whole job. Every reference must carry its @sha256: digest,
# so a retry can only fetch the same image.
#
#   bash scripts/ci/docker-pull.sh <image@sha256:...>...
#
# Five attempts, waiting 2, 4, 8 and 16 s between them (SF_PULL_ATTEMPTS, SF_PULL_DELAY).
set -euo pipefail

attempts="${SF_PULL_ATTEMPTS:-5}"
delay="${SF_PULL_DELAY:-2}"

for image in "$@"; do
  case "$image" in
    *@sha256:*) ;;
    *)
      echo "docker-pull: $image is not pinned by digest" >&2
      exit 2
      ;;
  esac
  wait="$delay"
  for attempt in $(seq 1 "$attempts"); do
    if docker pull "$image"; then
      break
    fi
    if [ "$attempt" -eq "$attempts" ]; then
      echo "docker-pull: $image failed after $attempts attempts" >&2
      exit 1
    fi
    echo "docker-pull: attempt $attempt of $attempts for $image failed, retrying in ${wait}s" >&2
    sleep "$wait"
    wait=$((wait * 2))
  done
done
