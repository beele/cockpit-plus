# Host-test image for the upstream idrive-apps native components, matching
# upstream's own CI (.github/workflows/test.yml in robertnisipeanu/idrive-apps):
# Ubuntu 24.04, Node, the Rust toolchain that
# native/waze-on-cluster/daemon/rust-toolchain.toml pins (with clippy), and
# Mesa EGL/GLES for cluster-render's text_gl_check.
# scripts/validate-docker.sh passes NODE_VERSION and RUST_VERSION read from
# the upstream tree, so the image follows upstream when it moves.
FROM ubuntu:24.04
ARG NODE_VERSION=22.12.0
ARG RUST_VERSION=1.90.0
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential python3 git curl ca-certificates xz-utils \
      libegl1 libgles2 libegl-mesa0 libgl1-mesa-dri \
    && rm -rf /var/lib/apt/lists/*
RUN arch=$(dpkg --print-architecture | sed 's/amd64/x64/') \
    && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.xz" \
       | tar -xJ -C /usr/local --strip-components=1
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
# World-writable so the tests can run as a non-root user (some check file
# modes, which root would bypass).
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain "${RUST_VERSION}" --component clippy \
    && chmod -R a+rwX /opt/rustup /opt/cargo
# The trees are bind-mounted and owned by the host user.
RUN git config --system --add safe.directory '*'
# Run as the host user (HOST_UID/HOST_GID), with a passwd entry for it.
COPY as-host-user.sh /usr/local/bin/as-host-user
RUN chmod 755 /usr/local/bin/as-host-user
ENTRYPOINT ["/usr/local/bin/as-host-user"]
