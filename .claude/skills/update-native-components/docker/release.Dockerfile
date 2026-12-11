# The test image plus the Docker CLI: runs upstream's `release/release.js build`,
# whose `make target` starts its own linux/amd64 build containers through the
# host's Docker socket (docker-outside-of-docker). buildx: upstream's
# Makefiles call `docker build --progress=plain`, which the legacy builder
# doesn't know. Runs as root (no HOST_UID): it needs the socket.
ARG BASE=cockpit-native-test:node22.12.0-rust1.90.0
FROM ${BASE}
RUN apt-get update && apt-get install -y --no-install-recommends docker.io docker-buildx \
    && rm -rf /var/lib/apt/lists/*
