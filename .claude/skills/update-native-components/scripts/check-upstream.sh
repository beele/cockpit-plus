#!/usr/bin/env bash
# check-upstream.sh: what changed upstream since the pins in
# native/fullview-patch.js, and whether the patch still applies.
#
#   check-upstream.sh [--work DIR] [--idrive-ref REF] [--mgu-ref REF]
#                     [--idrive-from REF] [--mgu-from REF]
#
#   --work        where the upstream clones live (default /tmp/cockpit-native-upstream;
#                 validate-docker.sh uses the same clones)
#   --*-ref       the commit to update to (default origin/HEAD, the latest)
#   --*-from      the commit to compare from (default: the pin in fullview-patch.js)
#
# Runs no upstream code: it reads the trees and applies fullview-patch.js
# (this repository's Node script) to them, then resets them.
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && git rev-parse --show-toplevel)
PATCH="$REPO_ROOT/native/fullview-patch.js"
WORK=/tmp/cockpit-native-upstream
IDRIVE_REF=origin/HEAD
MGU_REF=origin/HEAD
IDRIVE_FROM=
MGU_FROM=
while [ $# -gt 0 ]; do
  case "$1" in
    --work) WORK=$2; shift 2 ;;
    --idrive-ref) IDRIVE_REF=$2; shift 2 ;;
    --mgu-ref) MGU_REF=$2; shift 2 ;;
    --idrive-from) IDRIVE_FROM=$2; shift 2 ;;
    --mgu-from) MGU_FROM=$2; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$WORK"
WORK=$(cd "$WORK" && pwd -P)

pin() { node -e 'console.log(require(process.argv[1]).UPSTREAM_PINS[process.argv[2]])' "$PATCH" "$1"; }
IDRIVE_REPO=$(pin idriveAppsRepo)
MGU_REPO=$(pin mguStoreRepo)
IDRIVE_FROM=${IDRIVE_FROM:-$(pin idriveAppsCommit)}
MGU_FROM=${MGU_FROM:-$(pin mguStoreCommit)}
IDRIVE=$WORK/idrive-apps
MGU=$WORK/mgu-store

sync_repo() { # <owner/repo> <dir>
  if [ ! -d "$2/.git" ]; then
    git clone -q "https://github.com/$1.git" "$2"
  fi
  git -C "$2" fetch -q --tags origin
  git -C "$2" remote set-head origin -a >/dev/null
  git -C "$2" reset -q --hard
  git -C "$2" clean -qfdx
}

# The "version" of a JSON file at a commit, or "-".
ver_at() { # <dir> <rev> <path>
  git -C "$1" show "$2:$3" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).version||"-")}catch(e){console.log("-")}})'
}

# Applies the patch at <rev>; prints the files it changed (one per line) or
# the error, and returns the patch's status. Leaves the tree clean.
patch_at() { # <dir> <rev> <--idrive-apps|--mgu-store>
  local out rc=0
  git -C "$1" checkout -q --detach "$2"
  out=$(node "$PATCH" "$3" "$1" 2>&1) || rc=$?
  if [ $rc -eq 0 ]; then
    git -C "$1" status --porcelain | awk '{print $2}'
  else
    printf '%s\n' "$out" | grep -m1 -E 'Error|fullview-patch:' || printf '%s\n' "$out" | tail -3
  fi
  git -C "$1" reset -q --hard
  git -C "$1" clean -qfdx
  return $rc
}

section() { printf '\n=== %s\n' "$*"; }

sync_repo "$IDRIVE_REPO" "$IDRIVE"
sync_repo "$MGU_REPO" "$MGU"
IDRIVE_TO=$(git -C "$IDRIVE" rev-parse "$IDRIVE_REF")
MGU_TO=$(git -C "$MGU" rev-parse "$MGU_REF")

section "idrive-apps ($IDRIVE_REPO)"
echo "from  $(git -C "$IDRIVE" log -1 --format='%h %ad %s' --date=short "$IDRIVE_FROM")"
echo "to    $(git -C "$IDRIVE" log -1 --format='%h %ad %s' --date=short "$IDRIVE_TO")  (full: $IDRIVE_TO)"
echo "tags on target: $(git -C "$IDRIVE" tag --points-at "$IDRIVE_TO" | tr '\n' ' ')"
echo "commits: $(git -C "$IDRIVE" rev-list --count "$IDRIVE_FROM..$IDRIVE_TO")"
git -C "$IDRIVE" log --format='  %h %ad %s' --date=short "$IDRIVE_FROM..$IDRIVE_TO"

section "component versions (upstream numbers)"
for c in native/cluster-render/component.json native/waze-on-cluster/component.json \
         apps/robertn_waze_cluster/package/package.json; do
  printf '  %-48s %s -> %s\n' "$c" "$(ver_at "$IDRIVE" "$IDRIVE_FROM" "$c")" "$(ver_at "$IDRIVE" "$IDRIVE_TO" "$c")"
done
c=native/mgu-render/component.json
printf '  %-48s %s -> %s\n' "mgu-store/$c" "$(ver_at "$MGU" "$MGU_FROM" "$c")" "$(ver_at "$MGU" "$MGU_TO" "$c")"

section "changelogs (new lines)"
for c in native/cluster-render native/waze-on-cluster apps/robertn_waze_cluster/package; do
  lines=$(git -C "$IDRIVE" diff "$IDRIVE_FROM" "$IDRIVE_TO" -- "$c/CHANGELOG.md" | grep '^+' | grep -v '^+++' || true)
  [ -n "$lines" ] && printf -- '--- %s\n%s\n' "$c" "$lines"
done
lines=$(git -C "$MGU" diff "$MGU_FROM" "$MGU_TO" -- native/mgu-render/CHANGELOG.md | grep '^+' | grep -v '^+++' || true)
[ -n "$lines" ] && printf -- '--- mgu-store/native/mgu-render\n%s\n' "$lines"

section "upstream changes in the files the patch edits"
if touched=$(patch_at "$IDRIVE" "$IDRIVE_FROM" --idrive-apps); then
  # shellcheck disable=SC2086
  git -C "$IDRIVE" diff --stat "$IDRIVE_FROM" "$IDRIVE_TO" -- $touched | cat
else
  echo "the patch does not apply at the 'from' commit either: $touched"
fi

section "release tooling and CI that the release workflow depends on"
git -C "$IDRIVE" diff --stat "$IDRIVE_FROM" "$IDRIVE_TO" -- release .github/workflows/test.yml native/cluster-render/docker \
  native/waze-on-cluster/daemon/rust-toolchain.toml native/waze-on-cluster/daemon/docker | cat
git -C "$MGU" diff --stat "$MGU_FROM" "$MGU_TO" -- release native/mgu-render/component.json native/mgu-render/docker | cat
echo "host-test dependencies in upstream CI at the target:"
git -C "$IDRIVE" show "$IDRIVE_TO:.github/workflows/test.yml" | grep -nE 'apt-get install|rustup toolchain|node-version' | sed 's/^/  /' || true

section "Cockpit+ interfaces (read by apps/id7_cockpit_plus)"
git -C "$IDRIVE" diff --stat "$IDRIVE_FROM" "$IDRIVE_TO" -- native/cluster-render/PROTOCOL.md \
  native/cluster-render/js/cluster_render_client.js native/cluster-render/src/status* | cat
echo "status_line() / status.json fields in waze-on-cluster main.cpp:"
git -C "$IDRIVE" diff "$IDRIVE_FROM" "$IDRIVE_TO" -- native/waze-on-cluster/src/main.cpp | grep -E '^[+-].*\\"[a-z_]+\\":' | sed 's/^/  /' || echo "  (no change)"

section "dry run of fullview-patch.js at the target"
rc=0
git -C "$IDRIVE" checkout -q --detach "$IDRIVE_TO"
if out=$(node "$PATCH" --idrive-apps "$IDRIVE" 2>&1); then
  echo "idrive-apps: applies ($(git -C "$IDRIVE" status --porcelain | wc -l | tr -d ' ') files changed)"
  # a second run must change nothing (each step checks its marker first)
  before=$(git -C "$IDRIVE" diff | git hash-object --stdin)
  node "$PATCH" --idrive-apps "$IDRIVE" >/dev/null 2>&1 || true
  after=$(git -C "$IDRIVE" diff | git hash-object --stdin)
  if [ "$before" = "$after" ]; then echo "idrive-apps: a second run changes nothing"; else echo "idrive-apps: a second run CHANGES the tree: a step is not idempotent"; rc=1; fi
  "$(dirname "${BASH_SOURCE[0]}")/check-markers.sh" "$IDRIVE" | grep -v '^ok' || echo "idrive-apps: every edit's marker is in"
  "$(dirname "${BASH_SOURCE[0]}")/check-markers.sh" "$IDRIVE" >/dev/null || rc=1
else
  rc=1
  echo "idrive-apps: FAILS: $(printf '%s\n' "$out" | grep -m1 -E 'Error|fullview-patch:' || printf '%s\n' "$out" | tail -3)"
fi
git -C "$IDRIVE" reset -q --hard
git -C "$IDRIVE" clean -qfdx
rc2=0
out=$(patch_at "$MGU" "$MGU_TO" --mgu-store) || rc2=$?
if [ $rc2 -eq 0 ]; then echo "mgu-store: applies"; else echo "mgu-store: FAILS: $out"; fi

git -C "$IDRIVE" checkout -q --detach "$IDRIVE_TO"
git -C "$MGU" checkout -q --detach "$MGU_TO"
echo
echo "Clones left at the target commits in $WORK."
exit $(( rc != 0 || rc2 != 0 ))
