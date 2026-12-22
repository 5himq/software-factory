# Starter verifier (gates-only) runner image for Ruby repositories.
# Includes Ruby 3.4 (with Bundler), Python 3.13 (required by the verifier process wrapper),
# and git. Gems with native extensions need their build tools and -dev libraries added to the
# apt-get line below (for example `build-essential` and `libpq-dev` for the `pg` gem), plus
# the matching runtime libraries.
# Note: this image is for offline verification gates (`factory baseline`, `factory gate run`),
# not live agent runs (which also need the agent CLI; see `action/runner/Dockerfile.agent`).
#
# Build from your repository root using the image tag written into `.factory/runners/default.yaml`
# (typically `<repo>-factory-runner:latest`). Add a `.dockerignore` excluding `.git` and
# `vendor/bundle` so Docker does not upload them in the build context:
#   docker build -f action/runner/Dockerfile.ruby -t <repo>-factory-runner:latest .
FROM ruby:3.4-slim@sha256:d1495ff8630c2f86d61f9bda1b8951851f90274aa840c7e62e97876f7c4b3130 AS ruby

FROM python:3.13-slim@sha256:7249d5587b78209a006dc4a3b5340678f84ea729239193aa559962cd8c1fce50
COPY --from=ruby /usr/local /usr/local
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates libyaml-0-2 && \
    rm -rf /var/lib/apt/lists/* && \
    mkdir -p /opt/bundle
ENV BUNDLE_PATH=/opt/bundle \
    BUNDLE_APP_CONFIG=/opt/bundle \
    BUNDLE_FROZEN=true \
    BUNDLE_SILENCE_ROOT_WARNING=1
# Pre-install gems outside the offline sandbox (uncomment for your repo; needs a committed
# Gemfile.lock). BUNDLE_FROZEN above makes the install fail rather than change the lockfile
# (the old `bundle install --frozen` flag is deprecated), and keeps `bundle exec` from
# trying to update it on the read-only root filesystem. The bind mount gives Bundler your
# Gemfile without copying your source into the image:
# RUN --mount=type=bind,source=.,target=/src \
#     cd /src && bundle install && chmod -R a+rX /opt/bundle
# Then run gates offline, e.g. `bundle exec rake test`. Gems live under /opt (world-readable)
# and writable state under /tmp, so the image works as uid 65534 with a read-only root
# filesystem.
ENV HOME=/tmp
USER 65534:65534
