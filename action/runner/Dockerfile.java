# Starter verifier (gates-only) runner image for Java repositories.
# Includes Eclipse Temurin JDK 21, Maven 3.9, Python 3.13 (required by the verifier process
# wrapper), and git. Gradle projects use their committed wrapper (`./gradlew`): pre-populate
# the wrapper distribution and dependency cache at build time as shown below, because the
# wrapper cannot download anything in the offline sandbox.
# Note: this image is for offline verification gates (`factory baseline`, `factory gate run`),
# not live agent runs (which also need the agent CLI; see `action/runner/Dockerfile.agent`).
#
# Build from your repository root using the image tag written into `.factory/runners/default.yaml`
# (typically `<repo>-factory-runner:latest`). Add a `.dockerignore` excluding `.git`, `target`,
# and `build` so Docker does not upload them in the build context:
#   docker build -f action/runner/Dockerfile.java -t <repo>-factory-runner:latest .
FROM maven:3.9-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320 AS java

FROM python:3.13-slim@sha256:7249d5587b78209a006dc4a3b5340678f84ea729239193aa559962cd8c1fce50
COPY --from=java /opt/java/openjdk /opt/java/openjdk
COPY --from=java /usr/share/maven /usr/share/maven
RUN ln -s /usr/share/maven/bin/mvn /usr/local/bin/mvn && \
    apt-get update && apt-get install -y --no-install-recommends git ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    mkdir -p /opt/m2 /opt/gradle
ENV JAVA_HOME=/opt/java/openjdk \
    PATH="/opt/java/openjdk/bin:${PATH}" \
    MAVEN_ARGS="-Dmaven.repo.local=/opt/m2/repository" \
    GRADLE_USER_HOME=/tmp/gradle \
    GRADLE_RO_DEP_CACHE=/opt/gradle/caches
# Pre-populate the offline dependency cache outside the sandbox (uncomment for your build tool;
# the bind mount gives it every module manifest without copying your source into the image):
# Maven — resolve dependencies and plugins into /opt/m2/repository (MAVEN_ARGS above points
# every `mvn` run at that repository). `dependency:go-offline` is best-effort: a few plugins
# resolve extra providers only when they execute (for example Surefire's test provider), so
# verify your gate offline and pre-run the test phase at build time if an artifact is missing:
# RUN --mount=type=bind,source=.,target=/src \
#     cd /src && mvn -B dependency:go-offline && \
#     chmod -R a+rX /opt/m2
# Gradle — fetch the wrapper distribution and download the actual compile/test artifacts
# into /opt/gradle (override GRADLE_USER_HOME for this build-time step only; at runtime
# GRADLE_USER_HOME points at writable /tmp/gradle and the pre-populated dependency cache
# is read via GRADLE_RO_DEP_CACHE=/opt/gradle/caches, so the image works with a read-only
# root fs). Note `./gradlew dependencies` is not enough: it only resolves the dependency
# graph and downloads no JARs, so the offline test gate would miss its test artifacts.
# `testClasses` alone is not enough either: it resolves the compile classpaths, which do
# not include `runtimeOnly` dependencies. The init script below adds a task that resolves
# the runtime classpaths too, so their JARs also land in the cache (add your own source
# sets' runtime configurations there if you have any). Compilation writes build/ output,
# so run it in a writable copy of the sources, not the read-only /src bind mount:
# RUN --mount=type=bind,source=.,target=/src \
#     cp -a /src /tmp/build && cd /tmp/build && \
#     printf '%s\n' 'allprojects { tasks.register("resolveOfflineDeps") { doLast { configurations.findByName("testRuntimeClasspath")?.resolve(); configurations.findByName("runtimeClasspath")?.resolve() } } }' > /tmp/resolve-offline.gradle && \
#     GRADLE_USER_HOME=/opt/gradle ./gradlew --no-daemon -I /tmp/resolve-offline.gradle testClasses resolveOfflineDeps && \
#     rm -rf /tmp/build /tmp/resolve-offline.gradle && chmod -R a+rX /opt/gradle
# Then run gates offline, e.g. `mvn -o test`. For Gradle, GRADLE_RO_DEP_CACHE covers
# dependency JARs only, not the wrapper distribution under /opt/gradle/wrapper/dists, so
# first copy the preloaded wrapper into the writable Gradle home in your runner setup
# step, then run the gate:
#   mkdir -p /tmp/gradle/wrapper && cp -r /opt/gradle/wrapper/. /tmp/gradle/wrapper/
#   ./gradlew --offline test
# Caches live under /opt (world-readable) and writable state under /tmp, so the image
# works as uid 65534 with a read-only root filesystem.
ENV HOME=/tmp
USER 65534:65534
