---
name: update-native-components
description: Update Cockpit+'s native MGU packages (cluster-render, waze-on-cluster and robertn_waze_cluster from robertnisipeanu/idrive-apps) to newer upstream commits, and validate them with Docker. Covers seeing what changed upstream, moving the pins in native/fullview-patch.js, fixing patch snippets that no longer match, spotting upstream changes that clash with Cockpit+ (Waze extractor, status files, config keys, release tooling), bumping the Cockpit+ package versions in every file that names them, and running upstream's tests and release build in containers. Use it whenever the user asks to update, bump, sync or port the native tools, components or packages, Robert's upstream or idrive-apps; when fullview-patch.js fails with "expected snippet not found"; or when the release workflow fails in its native build step.
---

# Update the native components from upstream

Cockpit+ doesn't keep the source of its native packages. Each release (`.github/workflows/release.yml`) clones pinned upstream commits, edits them with `native/fullview-patch.js`, builds them with upstream's own tooling and publishes them under Cockpit+'s own version numbers. `upstream-diff.md`, section "Native components", describes this pipeline and every edit the patch makes: read it before you start.

| Package | Upstream source | Pin in `UPSTREAM_PINS` | Published version |
| --- | --- | --- | --- |
| `cluster-render` | `idrive-apps` `native/cluster-render` | `idriveAppsCommit` | `COCKPIT_PACKAGE_VERSIONS.clusterRender` |
| `waze-on-cluster` | `idrive-apps` `native/waze-on-cluster` | `idriveAppsCommit` | `COCKPIT_PACKAGE_VERSIONS.wazeOnCluster` |
| `robertn_waze_cluster` ("Maps on cluster") | `idrive-apps` `apps/robertn_waze_cluster` | `idriveAppsCommit` | `COCKPIT_PACKAGE_VERSIONS.robertnWazeApp` |

`mgu-render` (from `robertnisipeanu/mgu-store`) is no longer built or published here since v0.9.35: Cockpit+ doesn't use it, and Robert publishes it, release-gated, from the Store's own default source. Don't add it back without asking.

An update is done when the patch applies to the new commits, no upstream change breaks what Cockpit+ relies on, every file agrees on the versions, this repository's tests pass, and the Docker validation passes. Upstream code only ever runs inside containers.

The scripts below live in `.claude/skills/update-native-components/scripts/` and share one work directory for the upstream clone (`--work`, default `/tmp/cockpit-native-upstream`).

## 1. See what changed

```sh
.claude/skills/update-native-components/scripts/check-upstream.sh
```

It clones or updates `idrive-apps` and compares the pin with the latest commit. It shows:

- the commits, and each package's upstream version before and after;
- the new changelog entries;
- upstream's changes to the files the patch edits;
- changes to the release tooling and CI that the release workflow depends on, and the host-test dependencies upstream's CI installs;
- changes to what Cockpit+ reads (cluster-render's protocol and client, the fields of waze-on-cluster's `status.json`);
- a dry run of the patch at the target: does it apply, does a second run change nothing, did every edit land (`check-markers.sh`).

`--idrive-ref` picks another target, `--idrive-from` another starting point. It runs no upstream code.

Pick as target the latest release commit (`release: <id>@<version>`, tagged `<id>@<version>`), not a commit between releases, so each package matches a version upstream published. If nothing changed, say so and stop.

Read the changelog entries closely. Upstream writes them in plain language, and they are the fastest way to see what a release means for Cockpit+.

## 2. Make the patch apply

A failing step names its file and step: `expected snippet not found in waze-on-cluster/Makefile WOC_SRC`. Find the step in `native/fullview-patch.js` and compare its snippet with the file at the target.

- **Anchor on what the old and the new upstream share.** Prefer the shortest piece of text both versions contain over a whole line that upstream may extend. When the new shape is too different, keep the old snippet and add a branch for the new one, as the `carplay_patch.js` and `patchd.js` steps do (`git show 1b39349 -- native/fullview-patch.js`). Keeping the old shape working costs little and lets the patch still run on bmw-apps' older pins.
- **Make each anchor unique.** `replaceExactOrThrow` replaces *every* occurrence, so an anchor found twice is patched twice without an error. Count it in the old and the new file.
- **Keep lines whole.** If an anchor ends in `\n`, the replacement must too, or the next line is glued onto it.
- **Keep the markers** (`COCKPIT_*`, `WazeNavExtractor`, `waze_nav_vision.cpp`, ...) that each step checks before it edits: they make a second run a no-op.
- **A new step needs a marker in `scripts/check-markers.sh`**, and a changed step may need its marker changed.

Re-run `check-upstream.sh` until its dry run shows: applies, a second run changes nothing, and every marker is in.

## 3. Look for clashes with Cockpit+

A clean apply only proves the text matched. Read upstream's diff of every file the patch edits and of anything Cockpit+ reads, looking for these:

- **The Waze extractor's priority.** The patch adds `Server::someip_active()` to waze-on-cluster's `main.cpp`. It tells the extractor to stand down while the car's SOME/IP route box guides. `apps/id7_cockpit_plus/nav_tracker.js` relies on the extractor running when CarPlay guides but the route box is empty: the common Waze-on-CarPlay case. Any upstream change to what feeds the turn card (`choice_`, `GuidanceLink`, `card_choice.h`, `guided_card.h`) can change what `someip_active()` means. Example: waze-on-cluster 0.16.0 put the phone's own guidance (a hook in `carplay` and `aapd`) into the card, so the patch now adds `&& !guidance.on_hook()`.
- **What the app reads.**
  - `nav_tracker.js` and `overlay_renderer.js` read `/run/waze-on-cluster/status.json` and `/run/cluster-render/status.txt`.
  - `overlay_renderer.js` talks to cluster-render's socket through the vendored `cluster_render_client.js` (`vendor/cauliflowermossgrape-idrive7-apps/apps/redline/`), and reads the `.conf` files and fonts in `/var/opt/cluster-render`.
  - `waze_nav.js` reads `waze_nav.json`, which the patched-in extractor writes. `vision_settings.js` writes `/dev/shm/cockpit-vision-mode`, which starts and stops the reader, and `/dev/shm/cockpit-hud-map`, which switches the HUD map.

  A removed or renamed field or file, or a change in `native/cluster-render/PROTOCOL.md`, needs a matching change in the app. A new optional field needs none.
- **Config keys and defaults.** The patch sets `tex_size`, `idle_ms` and `stall_ms` in `waze-on-cluster.conf`, and adds the `waze_nav*` keys there and in `keys.cpp`. Check that upstream still has these keys and still reads that file. (waze-on-cluster no longer reads `waze-on-cluster.local.conf` at all, see `kUnreadLocalConf`: that is why `cockpit-fullview`'s pod settings do nothing on the open-source version.)
- **The code the patch inserts.** The `main.cpp` insertions use `server`, `guidance`, `guided`, `live`, `vc.tex_width`, `write_sibling_file`, `cfg.str("fifo_path")` and `Maneuver::None`. The Docker tests prove they compile; check that they still mean the same.
- **FullView geometry.** `patchd.js`, `carplay_patch.js`, `carplay_locate.js` and Maps on cluster's `_outdated()` carry the 1632x720 resolution and the `560x500+536+110` safe area. Upstream changes to how they handle `--res`, `--safe` or the ShowUI URL need a matching change.
- **Release tooling.** The workflow runs `node release/release.js build <ids>` in `idrive-apps` and reads `release/out/catalog.json`. `release/build_catalog.js` (`loadExtraCatalogEntries`) uses each entry's `id`, `kind`, `artifact.name`, `icon`, `title` and `description`. Check that the command and those fields are still there.
- **New build or test dependencies.** This repository's release workflow runs upstream's `make test` directly on GitHub's `ubuntu-24.04` runner. If upstream's CI starts installing something new (check-upstream lists its `apt-get install`, `rustup` and `node-version` lines), add it to `release.yml` too, and keep `docker/test.Dockerfile` in step.
- **Behaviour in the car.** New upstream features can overlap with what Cockpit+ draws (0.16.0's turn card can now appear next to Cockpit+'s own). Nothing here can test that, so tell the user what to look for.

## 4. Move the pins and bump the versions

Cockpit+ publishes these packages in its own version series (cluster-render 2.11.x, waze-on-cluster 2.21.x, robertn_waze_cluster 0.11.x: upstream's minor under a 2 for the first two), so MGU Store keeps offering them as updates to cars that installed an older fork. So:

- never adopt upstream's numbers, and never go down;
- a package's content is upstream's source plus the patch, so raise its patch number when either changed for it, and leave it when neither did;
- bmw-apps (git remote `upstream`) publishes the same series: stay above their numbers too.
- Hyperionism publishes these packages as well, `robertn_waze_cluster` under upstream's own number (0.7.1 at their v0.9.29): stay above theirs too (`robertn_waze_cluster` 0.7.2 from v0.9.35). Check `UPSTREAM_PINS` in their `native/fullview-patch.js` (`git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main`).

Then update:

1. `native/fullview-patch.js`:
   - `UPSTREAM_PINS`: the full 40-character SHA for `idriveAppsCommit`.
   - `COCKPIT_PACKAGE_VERSIONS`, with each package's upstream version in a comment.
2. `requires` in `apps/id7_cockpit_plus/app.json` and `mgu-repo.json`.
3. The expected versions in `test/run_tests.js` and `test/fullview_companion_test.js`.
4. `README.md` (component table), `docs/GITHUB_SETUP_ZH.md` (version numbers only) and `CHANGELOG.md`.

For each old number, `grep -rn '<old>' --exclude-dir=.git --exclude-dir=dist --exclude-dir=vendor .` finds any left behind.

**The app's own version.** The app's `requires` changed, so MGU Store needs a new app release to pick the packages up.

- **Not released yet** (no `v<version>` tag on origin, see `git ls-remote --tags origin` and `gh release list -R <origin repo>`): include the update in the current version.
- **Already released:** raise the version in `app.json`, `package.json` and `mgu-repo.json`, and start a new `CHANGELOG.md` section.

Releases are the user's call: ask if it's unclear.

## 5. Update the patcher's test fixture

`testFullviewUpstreamPatcherAndExtraCatalog` in `test/fullview_companion_test.js` patches small made-up copies of the upstream files.

- For each anchor you changed, update the fixture's snippet to the new upstream shape, copying the real lines.
- Add an assertion for each new branch or insertion, so a later change to the patch can't silently undo it.

The fixture can't notice upstream drift. That's what `check-upstream.sh` and the Docker run are for.

## 6. Validate

First this repository's checks, as its CI runs them:

```sh
python3 vendor/cauliflowermossgrape-idrive7-apps/kit/tools/build.py --app-root . --language en --stub-sdk id7_cockpit_plus
REQUIRE_DIST=1 node test/run_tests.js
node test/fullview_companion_test.js
node release/build_catalog.js --repo "$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')" --dry-run
git checkout -- vendor/cauliflowermossgrape-idrive7-apps/kit/tools/__pycache__/   # build.py rewrites these tracked files
```

Then upstream's tests and the release build, in Docker (Docker must be running):

```sh
.claude/skills/update-native-components/scripts/validate-docker.sh
```

It does what `release.yml` does, at the pins now in `fullview-patch.js`:

1. **Prepare.** Clones `idrive-apps` at the pin, removes tags not merged into it, applies and commits the patch, and checks every edit's marker.
2. **Tests.** Runs `make test` for cluster-render and waze-on-cluster in a container like upstream's CI (`docker/test.Dockerfile`, with Node and Rust versions read from upstream).
   - The tests run as your own uid, never as root, because some check file modes, which root would bypass. That uid gets a passwd entry in the container (`docker/as-host-user.sh`), because `recovery_test.js` calls `os.userInfo()`.
   - They run inside the git clone, because some read older tags: `node-locate` and `node-permissions` fail with "not a git repository" anywhere else.
3. **Build.** Runs `release/release.js build cluster-render waze-on-cluster robertn_waze_cluster`, which cross-compiles for the head unit in linux/amd64 containers. Then it checks:
   - that the built versions and `requires` match `COCKPIT_PACKAGE_VERSIONS`;
   - that the waze-on-cluster binary contains the Waze extractor.

Logs and `summary.txt` are in `<work>/logs`; the script exits non-zero on any failure. On an Apple Silicon Mac, the tests take a few minutes and the release build much longer, because amd64 is emulated: run it in the background. `--skip-tests` and `--skip-build` rerun one half.

When something fails:

- **A test.** Open `<work>/logs/<component>-test.log`; `summary.txt` lists the failing make targets. Before blaming the port, rerun with the old pins (stash your changes to `fullview-patch.js`) to see whether it fails there too.
- **Something that looks architecture-specific.** The tests run natively (arm64 on a Mac); GitHub's runner is x86-64. Rerun with `DOCKER_PLATFORM=linux/amd64`.
- **A new compiler warning.** `-Werror` turns it into a failure. GCC 13 builds the host tests, here and on the runner; GCC 7.5 builds the target.
- **A build failure.** See `<work>/logs/release-build.log`. Ubuntu 18.04 mirror errors are retried three times, as in `release.yml`. release.js keeps a failed build's tree in `<work>/tmp/release-export-*` for you to inspect.
- **Errors that come from the setup, not the code:**
  - `unknown flag: --progress`: the Docker CLI has no buildx; `docker/release.Dockerfile` installs `docker-buildx`.
  - `uv_os_get_passwd returned ENOENT`: a test ran as a uid without a passwd entry. Run it through the image's entrypoint with `HOST_UID`, not `docker run --user`.

## 7. Record it

- **`CHANGELOG.md`**, in the release's section:
  - what changed for users, taken from upstream's changelogs and written for drivers;
  - anything to check in the car;
  - the list of package versions.
- **`upstream-diff.md`:**
  - the pins and versions in "Native components";
  - the comparison with bmw-apps, which may still be on older pins;
  - "Last port", rewritten for this port: from and to commits, what the patch needed, what needed nothing, and what is left to check.
- **No commit or push** unless the user asks for it.

## Report to the user

End with:

- each package's old and new version, upstream and Cockpit+;
- what changed in `fullview-patch.js`, and why;
- what was validated, and the results: the repository's tests, the Docker tests and the build;
- what couldn't be tested here, and what to look for in the car.
