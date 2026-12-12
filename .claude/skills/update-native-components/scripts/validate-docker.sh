#!/usr/bin/env bash
# validate-docker.sh: builds and tests the native components at the pins in
# native/fullview-patch.js, patched, the way .github/workflows/release.yml
# does, before a release finds out.
#
#   validate-docker.sh [--work DIR] [--skip-tests] [--skip-build] [--with-mgu-render]
#
#   1. prepare  clones idrive-apps and mgu-store at the pins, removes the tags
#               not merged into them, applies fullview-patch.js, commits it
#   2. tests    upstream's `make test` for cluster-render and waze-on-cluster,
#               in a container like upstream's CI, as a non-root user, in the
#               git clone (some tests read older tags)
#   3. build    upstream's `release/release.js build cluster-render
#               waze-on-cluster robertn_waze_cluster`: linux/amd64 Docker
#               builds for the head unit; then checks the catalog's versions
#               against COCKPIT_PACKAGE_VERSIONS and that the waze-on-cluster
#               binary carries the Waze extractor
#   4. mgu-render (only with --with-mgu-render) `release/release.js build mgu-render`
#
# Logs go to DIR/logs. Needs Docker, git and node. The work dir must be one
# Docker can bind-mount (on macOS: under /Users, /Volumes, /private or /tmp).
# The build stage mounts it at the same path in its container, so the
# build containers that release.js starts see the same paths.
# Environment: DOCKER_PLATFORM (e.g. linux/amd64) runs the tests on that
# platform instead of the host's.
set -euo pipefail

SKILL_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
REPO_ROOT=$(git -C "$SKILL_DIR" rev-parse --show-toplevel)
PATCH="$REPO_ROOT/native/fullview-patch.js"
WORK=/tmp/cockpit-native-upstream
RUN_TESTS=1 RUN_BUILD=1 RUN_MGU=0
while [ $# -gt 0 ]; do
  case "$1" in
    --work) WORK=$2; shift 2 ;;
    --skip-tests) RUN_TESTS=0; shift ;;
    --skip-build) RUN_BUILD=0; shift ;;
    --with-mgu-render) RUN_MGU=1; shift ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$WORK"
WORK=$(cd "$WORK" && pwd -P)
LOGS=$WORK/logs
IDRIVE=$WORK/idrive-apps
MGU=$WORK/mgu-store
mkdir -p "$LOGS"
: > "$LOGS/summary.txt"
PLATFORM_ARGS=()
[ -n "${DOCKER_PLATFORM:-}" ] && PLATFORM_ARGS=(--platform "$DOCKER_PLATFORM")

step() { printf '\n=== %s\n' "$*"; }
result() { echo "$*" | tee -a "$LOGS/summary.txt"; }
js() { node -e "console.log(require(process.argv[1]).$1)" "$PATCH"; }

clone_at() { # <owner/repo> <dir> <sha>
  if [ ! -d "$2/.git" ]; then
    git clone -q "https://github.com/$1.git" "$2"
  fi
  git -C "$2" fetch -q --tags origin
  git -C "$2" reset -q --hard
  git -C "$2" clean -qfdx
  git -C "$2" checkout -q -B main "$3"
  # as release.yml: release.js reads <id>@<version> tags, so none past the pin
  git -C "$2" tag --no-merged HEAD | xargs -r git -C "$2" tag -d >/dev/null
}

# ---- 1. prepare -------------------------------------------------------------
step "prepare: clone at the pins and apply fullview-patch.js"
IDRIVE_SHA=$(js UPSTREAM_PINS.idriveAppsCommit)
MGU_SHA=$(js UPSTREAM_PINS.mguStoreCommit)
clone_at "$(js UPSTREAM_PINS.idriveAppsRepo)" "$IDRIVE" "$IDRIVE_SHA"
clone_at "$(js UPSTREAM_PINS.mguStoreRepo)" "$MGU" "$MGU_SHA"
node "$PATCH" --idrive-apps "$IDRIVE" --mgu-store "$MGU"
git -C "$IDRIVE" add -A
git -C "$IDRIVE" -c user.name=ci -c user.email=ci@local commit -q -m "Apply Cockpit+ FullView 1632x720 patch"
git -C "$MGU" -c user.name=ci -c user.email=ci@local commit -q --allow-empty -am "Prepare mgu-render release"
for f in native/waze-on-cluster/src/waze_nav_vision.h native/waze-on-cluster/src/waze_nav_vision.cpp \
         native/waze-on-cluster/test/waze_nav_vision_test.cpp; do
  git -C "$IDRIVE" cat-file -e "HEAD:$f" || { echo "missing committed source: $f" >&2; exit 1; }
done
if ! "$SKILL_DIR/scripts/check-markers.sh" "$IDRIVE" > "$LOGS/markers.txt"; then
  grep '^MISS' "$LOGS/markers.txt" >&2
  result "prepare: FAILED, the patch applied but these edits are missing (see $LOGS/markers.txt)"
  exit 1
fi
result "prepare: ok, every edit's marker is in (idrive-apps $(git -C "$IDRIVE" rev-parse --short "$IDRIVE_SHA"), mgu-store $(git -C "$MGU" rev-parse --short "$MGU_SHA"))"

# The image follows upstream's CI: its Node version and the daemons' Rust toolchain.
NODE_VERSION=$(sed -n 's/^ *node-version: *\([0-9.]*\).*/\1/p' "$IDRIVE/.github/workflows/test.yml" | head -1)
RUST_VERSION=$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$IDRIVE/native/waze-on-cluster/daemon/rust-toolchain.toml")
NODE_VERSION=${NODE_VERSION:-22.12.0}
TEST_IMAGE=cockpit-native-test:node$NODE_VERSION-rust$RUST_VERSION
RELEASE_IMAGE=cockpit-native-release:node$NODE_VERSION-rust$RUST_VERSION
FAILED=0

# ---- 2. tests -----------------------------------------------------------------
if [ $RUN_TESTS -eq 1 ]; then
  step "tests: image $TEST_IMAGE"
  docker build -q ${PLATFORM_ARGS[@]+"${PLATFORM_ARGS[@]}"} -t "$TEST_IMAGE" --build-arg NODE_VERSION="$NODE_VERSION" \
    --build-arg RUST_VERSION="$RUST_VERSION" -f "$SKILL_DIR/docker/test.Dockerfile" "$SKILL_DIR/docker" >/dev/null
  for c in cluster-render waze-on-cluster; do
    step "tests: make -C native/$c test (log: $LOGS/$c-test.log)"
    rc=0
    # as the host user, with a passwd entry (docker/as-host-user.sh): never root
    docker run --rm ${PLATFORM_ARGS[@]+"${PLATFORM_ARGS[@]}"} -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
      -e HOME=/tmp -e CARGO_HOME=/tmp/cargo-home \
      -v "$IDRIVE:/w" -w /w "$TEST_IMAGE" make -C "native/$c" test > "$LOGS/$c-test.log" 2>&1 || rc=$?
    if [ $rc -eq 0 ]; then
      result "tests $c: ok"
    else
      FAILED=1
      result "tests $c: FAILED (exit $rc); failing targets:"
      grep -E '\*\*\* \[' "$LOGS/$c-test.log" | grep -v 'Error 2$' | sed 's/^/    /' | tee -a "$LOGS/summary.txt" || true
    fi
  done
  # leave the clone as release.js expects it: what's committed, nothing else
  git -C "$IDRIVE" clean -qfdx
fi

# ---- 3. build -----------------------------------------------------------------
release_build() { # <dir> <log> <ids...>
  local dir=$1 log=$2; shift 2
  mkdir -p "$WORK/tmp"
  local attempt
  for attempt in 1 2 3; do   # as release.yml: Ubuntu 18.04 mirrors fail now and then
    if docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$WORK:$WORK" -e TMPDIR="$WORK/tmp" \
         -w "$dir" "$RELEASE_IMAGE" node release/release.js build "$@" >> "$log" 2>&1; then
      return 0
    fi
    echo "--- attempt $attempt failed" >> "$log"
  done
  return 1
}

if [ $RUN_BUILD -eq 1 ] || [ $RUN_MGU -eq 1 ]; then
  docker image inspect "$TEST_IMAGE" >/dev/null 2>&1 ||
    docker build -q -t "$TEST_IMAGE" --build-arg NODE_VERSION="$NODE_VERSION" --build-arg RUST_VERSION="$RUST_VERSION" \
      -f "$SKILL_DIR/docker/test.Dockerfile" "$SKILL_DIR/docker" >/dev/null
  docker build -q -t "$RELEASE_IMAGE" --build-arg BASE="$TEST_IMAGE" \
    -f "$SKILL_DIR/docker/release.Dockerfile" "$SKILL_DIR/docker" >/dev/null
  # release.js keeps a failed build's export in TMPDIR; the containers wrote
  # it as root, so a container removes it
  docker run --rm -v "$WORK:$WORK" "$RELEASE_IMAGE" rm -rf "$WORK/tmp"
fi

if [ $RUN_BUILD -eq 1 ]; then
  step "build: release.js build cluster-render waze-on-cluster robertn_waze_cluster (log: $LOGS/release-build.log)"
  : > "$LOGS/release-build.log"
  if release_build "$IDRIVE" "$LOGS/release-build.log" cluster-render waze-on-cluster robertn_waze_cluster; then
    result "build: ok"
    ls -l "$IDRIVE/release/out" | sed 's/^/    /'
    step "build: catalog and artifacts"
    if node - "$IDRIVE/release/out/catalog.json" "$PATCH" <<'EOF' | tee -a "$LOGS/summary.txt"
const [catPath, patchPath] = process.argv.slice(2);
const cat = require(catPath);
const v = require(patchPath).COCKPIT_PACKAGE_VERSIONS;
const by = Object.fromEntries((cat.components || []).map((e) => [e.id, e]));
let ok = true;
const check = (label, got, want) => {
  const good = got === want;
  ok = ok && good;
  console.log(`${good ? 'ok  ' : 'BAD '} ${label}: ${got === undefined ? 'missing' : got} (want ${want})`);
};
check('cluster-render version', by['cluster-render'] && by['cluster-render'].version, v.clusterRender);
check('waze-on-cluster version', by['waze-on-cluster'] && by['waze-on-cluster'].version, v.wazeOnCluster);
check('robertn_waze_cluster version', by['robertn_waze_cluster'] && by['robertn_waze_cluster'].version, v.robertnWazeApp);
const req = (id, dep) => by[id] && by[id].requires && by[id].requires[dep];
check('waze-on-cluster requires cluster-render', req('waze-on-cluster', 'cluster-render'), v.clusterRender);
check('robertn_waze_cluster requires waze-on-cluster', req('robertn_waze_cluster', 'waze-on-cluster'), v.wazeOnCluster);
process.exit(ok ? 0 : 1);
EOF
    then :; else FAILED=1; fi
    WOC_TGZ="$IDRIVE/release/out/waze-on-cluster@$(js COCKPIT_PACKAGE_VERSIONS.wazeOnCluster).tgz"
    WOC_BIN=$(tar -tzf "$WOC_TGZ" | grep -E '(^|/)waze-on-cluster$' | head -1 || true)
    # Extracted to a file first: piped into `grep -q`, which stops at the
    # first match, tar can die of SIGPIPE and pipefail fails the check.
    WOC_BIN_FILE="$WORK/tmp/waze-on-cluster.bin"
    if [ -n "$WOC_BIN" ] && tar -xzOf "$WOC_TGZ" "$WOC_BIN" > "$WOC_BIN_FILE" &&
       LC_ALL=C grep -aq 'waze_nav.json' "$WOC_BIN_FILE"; then
      result "ok   waze-on-cluster binary ($WOC_BIN) writes waze_nav.json: the Waze extractor is in"
    else
      FAILED=1
      result "BAD  waze-on-cluster binary ${WOC_BIN:-not found} in $(basename "$WOC_TGZ") has no Waze extractor"
    fi
  else
    FAILED=1
    result "build: FAILED, see $LOGS/release-build.log"
    tail -20 "$LOGS/release-build.log"
  fi
fi

# ---- 4. mgu-render ------------------------------------------------------------
if [ $RUN_MGU -eq 1 ]; then
  step "mgu-render: release.js build mgu-render (log: $LOGS/mgu-render-build.log)"
  : > "$LOGS/mgu-render-build.log"
  if release_build "$MGU" "$LOGS/mgu-render-build.log" mgu-render; then
    result "mgu-render build: ok"
    ls -l "$MGU/release/out" | sed 's/^/    /'
  else
    # optional in release.yml too: a failure there is only a warning
    result "mgu-render build: FAILED (optional component), see $LOGS/mgu-render-build.log"
  fi
fi

step "summary ($LOGS/summary.txt)"
cat "$LOGS/summary.txt"
exit $FAILED
