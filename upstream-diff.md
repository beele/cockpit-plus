# Differences from upstream

This repository (`beele/cockpit-plus`, v0.9.33) is a fork of a fork:

```text
Hyperionism/idrive7-cockpit-plus   v0.9.24 (366ab0f) ──► v0.9.26 (acdd9e6)
                                        │
bmw-apps/cockpit-plus-pl                └─► v0.9.25 … v0.9.30 (5608b5d)
                                                         │
beele/cockpit-plus (this repo)                           └─► v0.9.31 … v0.9.33
```

| Repository | Role | Compared at |
| --- | --- | --- |
| [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus) | The original project, in English and Chinese | `acdd9e6`, v0.9.26 (2026-12-08) |
| [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl) | Polish fork, the direct parent (git remote `upstream`) | `5608b5d`, v0.9.30 (2026-12-11) |
| [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) | Source of the native components `cluster-render`, `waze-on-cluster` and `robertn_waze_cluster`, built during each release (see [Native components](#native-components)) | `8890f56`, pinned, the latest (2026-12-12) |
| [`robertnisipeanu/mgu-store`](https://github.com/robertnisipeanu/mgu-store) | Source of the optional `mgu-render`, built during each release | `272ab8f`, pinned (2026-12-11). The newer commits, up to `9af2c49`, change only other tools |

Comparison made on 2026-12-11. The native components and bmw-apps were checked again on 2026-12-12. The commands at the end show how to redo it.

## Compared with bmw-apps/cockpit-plus-pl

Apart from the native component update, the [FullView startup fix](#fullview-startup-fix) and the [media cover fix](#media-cover-fix), every difference is a language change or a release change. Features are identical to bmw-apps v0.9.30.

### FullView startup fix

New in v0.9.32. bmw-apps and Hyperionism both have this bug.

- **The bug:**
  - cluster-render keeps a host from layers live only while the hosting client has a visible layer over the host rect (`host_eligibility()` in `compositor.cpp`, PROTOCOL.md "Hosting from layers").
  - Cockpit+'s only default layers inside its rect (`144,76 1632x540`) are the right widget and the speed readout.
  - With the right widget blank, the host waits, and the speed readout on Auto stays hidden until the hosted map is live. Neither ever starts, so the map stays on waze-on-cluster's stock `0x100` slot until something else (an alert) draws there.
- **The fix:** `overlay_renderer.js` adds `host_anchor`, a transparent 16x16 panel layer in the middle of the rect. It sits at z 1, below every other panel layer, and is shown only in `fullview_dials`.
- **Tests:** a new test in `test/run_tests.js` drives the renderer against a fake cluster-render that applies the real eligibility rule. The older FullView tests answer every `host` with `live`, so they could not catch this.
- **When merging from bmw-apps:** keep `host_anchor` and the test.

### Media cover fix

Not released yet. bmw-apps and Hyperionism both have these bugs.

- **The bugs:**
  - With Android Auto, the art comes from the cover file named in AA's metadata (`albumArtPath`). The HMI often reports the same track change more than 1.2 s later. That marked the art as still pending, and the HMI's empty `coverArt` then cleared it 5 s later. Nothing read the file again, so the media card showed the placeholder until the next track.
  - Media and radio art shared one slot. A station picture the tuner sent in the background replaced the media art, which the media card then hid as radio art.
- **The fix,** all in `media_tracker.js`:
  - Each MediaPlayer counts its track changes (`trackGen`). While a player plays, art loaded from its cover file for its current track is not marked pending by other signals (`_fileCoverIsCurrent()`).
  - A cover file read that finishes after the player moved to another track is dropped. When the player moves to a track without a cover file, its previous art is cleared after the usual 5 s grace.
  - The cover retries also read the playing player's cover file again, not only the HMI's `coverArt`.
  - Radio pictures have their own slot (`radioCover`) and show only for the station they were sent for (`sameRadioStation()`).
- **Tests:** a new test in `test/run_tests.js` covers each case with real cover files.
- **When merging from bmw-apps:** keep these changes and the test.

### Language

- **The menu is English.** All 319 menu strings in `apps/id7_cockpit_plus/app.json` are English again:
  - 283 use the original wording from Hyperionism v0.9.24.
  - 10 adjust that wording where bmw-apps changed the behaviour, such as unit symbols and which option is the default.
  - 26 are labels bmw-apps added, translated from the Polish.
- **One Display language setting drives the menu and the cluster/HUD texts.** In bmw-apps, the menu was always Polish and a separate setting ("Język tekstów kokpitu") switched only the cluster/HUD texts.
  - The setting defaults to English, where bmw-apps defaulted to Polish. Its options are English and Polski.
  - It has `"reset": 2`, so cars updating from bmw-apps switch to English once.
- **Polish is still available.** `kit/runtime/locales/pl.json` has 35 new entries, the fork's Polish text for each new English label. Choosing Polski shows the same Polish menu as bmw-apps v0.9.30. The one exception is the setting's own name, now "Język wyświetlania".
- **Runtime code:**
  - In `kit/runtime/i18n.js`, `tm()` follows the selected language (`tm = t`). It no longer always translates to Polish.
  - `kit/runtime/mgu.js` is back to the original kit logic for menu strings.
  - `main.js` falls back to English instead of Polish.
- **Store listing:** the Polish `texts.pl` description is removed from `mgu-repo.json` and `release/build_catalog.js`, so MGU Store shows the English description. That description now carries the note that Waze guidance needs Waze open full-screen on CarPlay.
- **Docs:** `README.md` is translated. `CHANGELOG.md` is new and has English translations of the bmw-apps release notes. This file is new.
- **Desktop simulator** (`npm run bench`): `bench/ui.html` and the Waze test-image labels in `bench/gen_waze_fixtures.js` and `bench/waze_fixtures/index.json` are in English.

### Release and other changes

- Version 0.9.31 and up (now 0.9.33) in `app.json`, `package.json` and `mgu-repo.json`, so MGU Store sees an update over bmw-apps 0.9.30.
- The repository link (`repoLink` in `app.json`, the default repo in `release/build_catalog.js`, the README install source) points to `beele/cockpit-plus`.
- The turn card distance setting marks its real default ("Always show while routing") instead of "350 m before turn". bmw-apps has the same wrong marker.
- **Tests:**
  - They expect an English menu and restore the original checks for the Chinese iDrive string bundles.
  - A new check in `test/run_tests.js` fails if Polish characters appear in `app.json` menu text.

### Native component update

bmw-apps v0.9.30 builds from older upstream commits. This fork moved to the latest ones (details in [Last port](#last-port-2026-12-12)):

| | bmw-apps v0.9.30 | Here |
| --- | --- | --- |
| `idrive-apps` pin | `53923db` | `8890f56` |
| `mgu-store` pin | `37702a8` | `272ab8f` |
| `cluster-render` | 2.9.10 (upstream 0.9.4) | 2.9.11 (upstream 0.9.5) |
| `waze-on-cluster` | 2.9.8 (upstream 0.15.2) | 2.9.11 (upstream 0.16.5) |
| `robertn_waze_cluster` | 0.6.18 (upstream 0.7.0) | 0.6.19 (upstream 0.7.1) |
| `mgu-render` | 0.6.26 | 0.6.33 |

`native/fullview-patch.js` changed with it, in ways that still work on the older commits:

- The `Makefile` snippets it looks for are the parts that waze-on-cluster 0.15 and 0.16 have in common.
- The Waze extractor stands down only for the car's SOME/IP route box, not for the phone's own guidance that 0.16 reads.

The release workflow also takes the `mgu-render` version in its release notes from `UPSTREAM_PINS` instead of a fixed number.

### Merging new bmw-apps releases

- **Polish labels:** new or changed labels in `app.json` arrive in Polish, and the test suite fails on them. Translate each one to English and add the Polish text to `pl.json` under the English key.
- **Store texts:** bmw-apps adds a `texts.pl` block to `mgu-repo.json` and `release/build_catalog.js` each release. Drop it and update the English `description` instead.
- **Version numbers:** a bmw-apps 0.9.31 to 0.9.33 would collide with ours. Always release a version higher than both.
- **Docs:** the README and release notes arrive in Polish. Translate them into `README.md` and `CHANGELOG.md`.
- **Native components:** if bmw-apps changes `UPSTREAM_PINS` or `COCKPIT_PACKAGE_VERSIONS`, keep the newer pin and, for each component, a version higher than both. Keep the two changes to `fullview-patch.js` listed above.

## Compared with Hyperionism/idrive7-cockpit-plus

The two repositories share history up to v0.9.24 (`366ab0f`). After that, Hyperionism released v0.9.26 (`acdd9e6`). That commit is not in this repository's history, but bmw-apps re-implemented its changes. Everything else below came from bmw-apps v0.9.25–v0.9.30, plus this fork's language changes.

### Hyperionism v0.9.26 here

| Hyperionism v0.9.26 change | Status here |
| --- | --- |
| CarPlay safe area `560x500+536+110`, with migration of older safe-area arguments | Included, from bmw-apps v0.9.28 |
| Media from every `MediaPlayer` instance (Bluetooth, USB, Android Auto), live lyrics, pause freeze, `COVER_FILE` covers, slow Bluetooth cover refresh | Included, from bmw-apps v0.9.29. About 95% of the lines match. A few details in `media_tracker.js` differ: pausing while another player is active, choosing between MediaPlayer and HMI metadata, and loading cover files. |
| Media title marquee timer sync in `main.js` | Included |
| Regression test "v0.9.25 BT/USB multi-instance MediaPlayer…" | Not included. bmw-apps has its own test, "Multi-source MediaPlayer, Android Auto player, FM/DAB Radio…". |

### Added since v0.9.24

Details are in `CHANGELOG.md` (v0.9.25–v0.9.33).

- **Waze guidance:**
  - Turn cards and ETA from Waze, read off the CarPlay screen by a C++ extractor. The sources are `apps/id7_cockpit_plus/waze_nav.js` and `native/waze_nav/`; the extractor is built into `waze-on-cluster`.
  - Two new Waze diagnostics rows, and a setting to cover the stock street name.
  - Navigation over SOME/IP (Google Maps, Apple Maps, BMW) keeps priority over Waze.
- **Right widget:**
  - Trip, fuel and media are separate BC pages, with a more stock look.
  - The trip mode label follows the car's trip computer setting (`ResetLogic`).
  - Trip distance is shown to 100 m.
  - A total-mileage font size setting, and an optional black text outline.
  - Android Auto and FM/DAB/AM radio as media sources.
  - BC page switching without flicker.
- **Cluster:**
  - A font size setting for the D1–D8 gear display.
  - New options for the corner indicators: engine oil temp, coolant only, engine oil only.
  - Fixed map centering, and fixed corner clipping in `always_packed` mode (`cluster-render` patch).
- **Native components:**
  - Rebuilt from a newer `robertnisipeanu/idrive-apps` commit: `8890f56` here, `9da968c` in Hyperionism.
  - Published as `cluster-render` 2.9.11, `waze-on-cluster` 2.9.11 and `robertn_waze_cluster` 0.6.19. Hyperionism has 2.9.9, 2.9.7 and 0.6.17.
  - These numbers now live in `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`.
  - How these components are built and how to port upstream changes: see [Native components](#native-components).
- **Release workflow:**
  - Builds with `--language en`.
  - Fails if the Waze extractor sources are missing.
  - Takes package versions from `COCKPIT_PACKAGE_VERSIONS`.
- **Simulator:**
  - A Waze screenshot and video test bench (`bench/waze_probe_host.js`, `bench/waze_fixtures/`).
  - A "BC · next screen" button and a media/radio source picker.

### Language options

- **Hyperionism:** a Display language setting with Auto (follow the car), Simplified Chinese, Traditional Chinese and English, defaulting to Auto. Its README and release notes are in Chinese and English.
- **Here:** English (default) or Polski. bmw-apps removed the Auto and Chinese options.
  - The Chinese translations and CJK font are still bundled.
  - The Chinese iDrive string bundles are still built.
  - The cockpit can no longer be switched to Chinese from the menu.

### Changed defaults

| Setting | Hyperionism | Here |
| --- | --- | --- |
| Display language | Auto | English |
| Media card ambient album backdrop | On | Off |
| Right widget: Tire pressure & alerts | On | Off |
| Smart anomaly alerts | On | Off |
| Friction brake indicator | Segments + bar / g | Off |
| Current gear (1-8 in D) | Below speed | Off |
| Bottom-left indicator | Oil + Coolant | Coolant only |
| Bottom-right indicator | Auto | Engine oil temp |
| Bezel fade width | Standard 52 px | Custom, 160 px |
| Turn card trigger distance | 350 m | Always while routing |

## Native components

`cluster-render`, `waze-on-cluster` and `robertn_waze_cluster` are not in this repository. Each release builds them from [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps), patches them for Cockpit+ and publishes them under Cockpit+ version numbers.

### How a release builds them

The "Fetch, patch & build" step in `.github/workflows/release.yml`:

1. Clones `idrive-apps` at `UPSTREAM_PINS.idriveAppsCommit` in `native/fullview-patch.js`, now `8890f56`. It also clones `robertnisipeanu/mgu-store` at `mguStoreCommit`, now `272ab8f`, for `mgu-render`.
2. Runs `node native/fullview-patch.js --idrive-apps <dir> --mgu-store <dir>`. The script edits upstream files by exact search and replace, and stops with an error if a snippet it looks for is missing:
   - **cluster-render:** raises the map texture limit to 1632x720 and adds the bezel and dial mask to the video shaders.
   - **waze-on-cluster:**
     - Sets `tex_size`, `idle_ms` and `stall_ms` in `waze-on-cluster.conf`.
     - Patches the native map zoom, the CarPlay screen size in mm, the resolution and safe-area arguments in `patchd.js`, and map-only ShowUI in `carplay_locate.js`.
     - Copies the Waze extractor from `native/waze_nav/` and adds it to `Makefile`, `keys.cpp` and `main.cpp`.
     - Stops the extractor while the car's SOME/IP route box guides (`someip_guided`), but not for the phone's own guidance from the 0.16 guidance hook (`guidance.on_hook()`).
   - **robertn_waze_cluster:** shows the 1632x720 resolution and safe area as "Patched" instead of "Update needed".
3. Runs upstream's `make test` for `cluster-render` and `waze-on-cluster`, then upstream's `release/release.js build`, which builds all three in Docker.
4. `release/build_catalog.js --extra-catalog` copies the built `.tgz` files into `dist/` and adds them to this repository's catalog.

Each component is published with a version from `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`, so MGU Store sees it as newer than the packages of older forks:

| Component | Upstream version at the pin | Published as |
| --- | --- | --- |
| `cluster-render` | 0.9.5 | 2.9.11 |
| `waze-on-cluster` | 0.16.5 | 2.9.11 |
| `robertn_waze_cluster` | 0.7.1 | 0.6.19 |
| `mgu-render` (from `mgu-store`) | 0.6.33 | 0.6.33, its upstream number |

### How Cockpit+ uses them

- **cluster-render:** `overlay_renderer.js` draws the cluster and HUD layers over its socket with `cluster_render_client.js`. That client is Robert Nisipeanu's MPL-2.0 file, taken from the vendored `redline` app through `vendorFiles` in `app.json`. The app also reads `/run/cluster-render/status.txt`, and the `.conf` files and fonts in `/var/opt/cluster-render`.
- **waze-on-cluster:** only through files. `nav_tracker.js` and `overlay_renderer.js` read `/run/waze-on-cluster/status.json`. `waze_nav.js` reads `/run/waze-on-cluster/waze_nav.json`, which the patched-in Waze extractor writes.
- **robertn_waze_cluster:** the app does not use it. It is the optional "Maps on cluster" app.
- **cockpit-fullview** (`tools/cockpit-fullview`): edits the `.local.conf` files of `cluster-render` and `waze-on-cluster`, and restores them when it is deactivated.
- `requires` in `app.json` and `mgu-repo.json` names `cluster-render` 2.9.11 and `waze-on-cluster` 2.9.11.

### Porting changes from idrive-apps

The Claude Code skill `update-native-components` (`.claude/skills/update-native-components/`) walks through these steps in more detail. Its scripts check upstream (`check-upstream.sh`), check that every edit of the patch landed (`check-markers.sh`) and validate in Docker (`validate-docker.sh`). They also work without Claude.

1. **Apply the patch to the new commit.** Clone `idrive-apps` at the commit you want and run `node native/fullview-patch.js --idrive-apps <dir>`. This runs no upstream code. The commands are below.
2. **Fix each snippet that moved.** The error names the file and the patch step, for example `expected snippet not found in waze-on-cluster/Makefile WOC_SRC`.
   - Keep the old snippet and add a branch for the new one. bmw-apps did this for `carplay_patch.js` and `patchd.js` in v0.9.28 (`git show 1b39349 -- native/fullview-patch.js`).
   - Keep the `COCKPIT_*` markers. They stop a patch from being applied twice.
3. **Read the upstream changes, not only the failed snippets.** A change can apply cleanly and still clash with what Cockpit+ adds, such as the Waze turn cards.
4. **Update the numbers:**
   - `idriveAppsCommit` in `UPSTREAM_PINS`, and `mguStoreCommit` and `mguRenderVersion` for `mgu-render`.
   - In `COCKPIT_PACKAGE_VERSIONS`, the version of each component that changed.
   - `requires` in `apps/id7_cockpit_plus/app.json` and `mgu-repo.json`.
   - The expected versions in `test/run_tests.js` and `test/fullview_companion_test.js`.
   - The component tables in `README.md` and `docs/GITHUB_SETUP_ZH.md`, and the package versions in `CHANGELOG.md`.
5. **Test against the real upstream tree.** `test/fullview_companion_test.js` patches small made-up files, so it does not notice upstream changes. Run `make test` in `native/cluster-render` and `native/waze-on-cluster` of the patched tree, as the release workflow does. This builds and runs upstream code, so on your own machine run it in a container: `validate-docker.sh` runs these tests and then upstream's release build.
6. **Update `cluster_render_client.js` if you need newer client features.** The copy in `vendor/cauliflowermossgrape-idrive7-apps/apps/redline/` is older than upstream's `native/cluster-render/js/cluster_render_client.js`. 95 lines differ, even at the pinned commit.

Changes that bmw-apps makes to these components arrive with a normal merge of `upstream/main`, as edits to `native/fullview-patch.js`, `native/waze_nav/` and the version numbers. Hyperionism is not in this repository's history, so port its changes to those paths by hand.

### Last port (2026-12-12)

- **`idrive-apps`:** from `585571d` to `8890f56` (`release: cluster-render@0.9.5, waze-on-cluster@0.16.5`), 6 commits. `waze-on-cluster` went from upstream 0.16.2 to 0.16.5 and is published as 2.9.11 (was 2.9.10). `cluster-render` went from upstream 0.9.4 to 0.9.5 and is published as 2.9.11 (was 2.9.10). `robertn_waze_cluster` is unchanged.
- **`mgu-store`:** stays at `272ab8f`. Its 19 newer commits, up to `9af2c49`, change other tools, but nothing in `native/mgu-render` or `release/`. `mgu-render` stays at 0.6.33.

What changed upstream:

- **Shutdown checks (#382, 0.16.3).** `shutdown_mark.sh` checks CarPlay and Android Auto together and waits at most half a second for each service's status.
- **Android Auto receive buffer (#375, 0.16.4).** On iDrive 7, the in-memory patch (`preload/wocpatch.c`) now also wraps `setsockopt`, so Android Auto's phone connection keeps TCP receive autotuning. It takes effect the next time Android Auto starts.
- **Save logs for audio glitches (#383, 0.16.5 and cluster-render 0.9.5).**
  - The `woc-journal` daemon has a new sampler (`daemon/src/sampler.rs`). Once a second it writes the cluster stream, the Wi-Fi interfaces, the map state (from `status.json`), cluster-render's upload (from the new `/run/cluster-render/counters.txt`) and the CPU time of the audio and projection threads to `samples.log`, in RAM only.
  - `patchd.js` keeps DLT tracing on during a wireless CarPlay or Android Auto session (`projection.js`, `followSync`), raises only that app's Cinemo contexts to INFO, and keeps their audio lines for Save logs. dlt-receive now runs only while that follow or a capture window is open.
  - `map_feeds.cpp` adds a `pictures:` line to the map's report.

What the port needed: only the pin and the version numbers. `fullview-patch.js` is unchanged.

What needed no change:

- Every snippet still matches. In the files the patch edits, upstream changed `Makefile` (a new `projection` node test, a preload test library), `patchd.js` (the DLT follow) and `component.json` (the new `projection.js`), away from the patch's anchors.
- `main.cpp`, `keys.cpp`, `waze-on-cluster.conf`, `card_choice.h` and `guided_card.h` are unchanged, so `someip_active()` and the Waze extractor mean the same as before.
- `status.json`'s fields and cluster-render's `status.txt` and protocol are unchanged. `counters.txt` is a new file beside `status.txt`; Cockpit+ does not read it. The new sampler reads `status.json` as JSON, so the patch's extra fields do no harm.
- Upstream's CI dependencies (Node 22.12.0, the GL libraries, Rust from `rust-toolchain.toml`) and its release tooling are unchanged.

Validated with `validate-docker.sh --with-mgu-render` on the patched tree:

- Upstream's `make test` passes for `cluster-render` and `waze-on-cluster`, including the new `projection` test.
- The release build passes. The built versions and `requires` match `COCKPIT_PACKAGE_VERSIONS`, and the `waze-on-cluster` binary contains the Waze extractor.
- `mgu-render` 0.6.33 builds.
- The script's extractor check failed at first although the extractor was in. It piped `tar` into `grep -q`, and under `pipefail` tar's broken pipe failed the check. It now extracts the binary to a file first.

Still to check:

- **In the car:**
  - CarPlay and Android Auto audio and the cluster map should be as smooth as before. During a wireless session the head unit now keeps DLT tracing on, with the CarPlay or Android Auto app's media logs at INFO.
  - Android Auto's main and cluster map should keep up better while panning (iDrive 7, from the next Android Auto start).
  - Maps on cluster's Save logs should now include `samples.log` and the `audio` lines in `patchd-logs.json`.

### Checking a new upstream commit

```sh
.claude/skills/update-native-components/scripts/check-upstream.sh       # what changed since the pins, and a dry run of the patch
.claude/skills/update-native-components/scripts/validate-docker.sh      # after moving the pins: upstream's tests and release build
```

The same by hand:

```sh
git clone https://github.com/robertnisipeanu/idrive-apps.git /tmp/idrive-apps
git clone https://github.com/robertnisipeanu/mgu-store.git /tmp/mgu-store
git -C /tmp/idrive-apps log --oneline 8890f56..HEAD           # commits since the pin
git -C /tmp/idrive-apps diff --stat 8890f56 HEAD -- native/cluster-render native/waze-on-cluster apps/robertn_waze_cluster
git -C /tmp/mgu-store diff --stat 272ab8f HEAD -- native/mgu-render release
node native/fullview-patch.js --idrive-apps /tmp/idrive-apps --mgu-store /tmp/mgu-store  # stops at the first snippet that moved
```

Replace `8890f56` and `272ab8f` with the current `idriveAppsCommit` and `mguStoreCommit` after a port.

## Redoing this comparison

```sh
git fetch upstream                                                     # bmw-apps/cockpit-plus-pl
git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main # leaves Hyperionism in FETCH_HEAD
git diff --stat upstream/main                                          # this repo vs bmw-apps
git diff --stat FETCH_HEAD                                             # this repo vs Hyperionism
git log --oneline $(git merge-base HEAD FETCH_HEAD)..upstream/main     # bmw-apps commits since the split
```
