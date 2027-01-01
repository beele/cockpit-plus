# AGENTS.md

Cockpit+ (`id7_cockpit_plus`) is an app for BMW iDrive 7 (MGU). It draws widgets on the KOMBI4 instrument cluster and the HUD, and hosts a full-width CarPlay map (FullView) through Robert Nisipeanu's native `cluster-render` and `waze-on-cluster`.

## Priorities

This fork exists for **performance and stability**. The app shares the head unit's CPU with the car's own software, and every widget upload shares one link to the cluster with the map. In order of importance:

1. **Never harm the car.** Diagnostics stay read-only, the car must be able to sleep, and no error may stop the main loop.
2. **No work for what is off.** A setting that is off, or a widget not on screen in the current mode, costs nothing: no reads, timers, layers or native work.
3. **Keep the FullView map smooth.** Every byte a widget uploads slows the map.
4. **Keep the code simple, tested and easy to merge.**

## Upstreams

```text
Hyperionism/idrive7-cockpit-plus   original (EN/ZH)                 not in our history: ported by hand
 └─ bmw-apps/cockpit-plus-pl       Polish fork, git remote upstream   merged with git
     └─ beele/cockpit-plus         this repo (English), remote origin
robertnisipeanu/idrive-apps        cluster-render, waze-on-cluster,   patched and built at release time
                                   robertn_waze_cluster
```

| Source | How changes come in |
| --- | --- |
| bmw-apps | `git fetch upstream && git merge upstream/main` |
| Hyperionism | A three-way merge of each file, with the last ported commit (recorded in `upstream-diff.md`) as base: `git merge-file -p <ours> <(git show <base>:<file>) <(git show FETCH_HEAD:<file>)` |
| idrive-apps | `UPSTREAM_PINS` in `native/fullview-patch.js`. Use the `update-native-components` skill (`.claude/skills/update-native-components/`) |

`upstream-diff.md` records every divergence and the reason for it. Read the relevant section before a merge or port. Update it in the same change whenever you add, change or drop a divergence. **When an upstream change conflicts with a divergence below, ask the maintainer which way to go.**

### Where we diverge from bmw-apps

Keep all of these through every merge:

- **Language.** The menu in `app.json` is English. One **Display language** setting (English by default, or Polski) drives both the menu and the cluster/HUD texts. Polish text lives in `vendor/cauliflowermossgrape-idrive7-apps/kit/runtime/locales/pl.json`, keyed by the English label.
  - bmw-apps labels arrive in Polish: translate them to English and move the Polish to `pl.json`. The tests fail until you do.
  - Drop bmw-apps' `texts.pl` store blocks from `mgu-repo.json` and `release/build_catalog.js`.
  - Translate their README and release notes into `README.md` and `CHANGELOG.md`.
- **Right widget (BC pages).** Hyperionism's Efficiency card, Vehicle health card and coloured media card replace bmw-apps' Trip, Fuel and Tire pressure pages and their media card look.
  - bmw-apps changes to those pages (`_paintRightFuel`, their `_paintRightTrip`, `tripModeLabelKey`, `odoFontSize`, the fuel card style, the `_paintRightMedia` look) don't apply here. Port only fixes that our cards also need.
  - Their spring-animated gauge bar was rejected for performance: it repaints up to 25 times a second.
- **Data only on demand & low-CPU rendering.** `SignalHub.syncDemand()` gates far more than bmw-apps does (see [Performance rules](#performance-rules)): ResetLogic3/2/1 are subscribed only while the Efficiency page is on (with one `receiveResetLogic` handler feeding both decoders); high-rate SOME/IP feeds (`AcceleratorPedal`, `VehicleStabilizationManagement`, `CDS`/`CDS2`, `FES`, `Efficiencytainment2`, `BasicDataSet`, `MDrive`, `KombiIF` BC fields, `TPMS`, `Light`, `LSCDataSink`) subscribe only for fields currently used; BEV skips ICE/PHEV-only UDS (`gbxUds`, `v12Uds`, `iatUds`, `fuelUds`) and splits fast SME kW polling (`hvPowerUds`) from slow SoC/temp (`hvUds`); every rendered layer in `overlay_renderer.js` caches a `_renderedKey` so unchanged ticks skip both painting and `_upload()`; and `main.js` slows its base tick from 250 ms to 1000 ms when paused or only slow badges are active.
- **FullView startup fix.** The `host_anchor` layer in `overlay_renderer.js` and its test, which runs against a fake cluster-render that applies the real host-eligibility rule. bmw-apps has its own anchor; keep ours.
- **Media cover fix** in `media_tracker.js` (`_trackGen`, `_canMpOwnCover()`, `_playerArtMatchesHmi()`, `radioCover`, `coverKey`, `_coverSong`) and test 36b.
- **Media card scroll long titles** setting. With it off, the title is truncated and the marquee timer never starts.
- **Long titles scroll on the cluster's GPU** (`_canUseMarqueeGpu()`, as Hyperionism does). bmw-apps returns `false` there, which uploads the title strip at every step.
- **Native components.**
  - A newer idrive-apps pin.
  - No `mgu-store` or `mgu-render`: drop those parts of a merge.
  - `pan_blocks 1` (bmw-apps uses `0`, which limits a moving map to about 4 updates a second), `tex_level_bits 2`, `dirty_threshold 8`, `dirty_settle_ms 1000`, `target_fps 20`, `picture_fps 20`.
  - **`cluster-render` performance patches (`patchClusterRenderPerf`):** generalizes `MapUpload` dictionary compression (`COCKPIT_WIDE_MAP_UPLOAD`, `kWideMapLookup` shader) from 1088x480 to FullView `1632x540`, Comfort Wings `896x496`, and `1632x720` — including when `always_packed` is enabled (~40% raw bandwidth on moving maps, boosting FullView FPS from ~9–11 to ~20–25 FPS); caps `kPackThreads = 2` (leaving 2 cores free on the 4-core MGU) and adds a 2-thread run-aware `PartialPackPool` for `write_packed()`. `kit/yuv_atlas.cpp` and `kit/block_pack.cpp` stay untouched for upstream `TraceGpu` golden hash parity.
  - **`waze-on-cluster` performance patches (`patchWazePerf`):** batches `PacketQueue::push()` wakeups (`notify = count_ == 1`) to cut `futex` wakes, and fixes `main.cpp` so iDrive 7 slows polling to 1000 ms when both cluster and HUD are `off` (matching `idle`).
  - The Waze OCR runs on the extractor's screen-grab thread.
  - The extractor runs only while `/dev/shm/cockpit-vision-mode` says `waze` (or `off`; missing or older than 10 s means `off`). Cockpit+ writes `off` while nothing shows its readings. It also stops for the car's SOME/IP route box, but not for the phone's own guidance.
  - `cockpit-fullview` leaves the cluster map's colours alone (Dark by default); bmw-apps sets them to Auto.
- **No Yanosik.** The feature, its settings, its HUD alerts, the native reader and its bench were removed in v0.11.0: drop those parts of a merge. Tests fail if it returns. `wazeTurnEta` stays on by default, without a `reset`; bmw-apps turns it off.
- **Menu.** Studio (`cockpit_menu.js`) is the first screen, in English; the list menu stays reachable from its System page.
- **Maps on cluster is optional.** `robertn_waze_cluster` isn't in `requires`.
- **Versions.** The app and each native package always get a version higher than both upstreams'.

### Where we diverge from Hyperionism

- We include everything bmw-apps added since v0.9.24: Waze turn cards from the C++ extractor, Android Auto and radio media, Comfort Wings, `SpeedDisplayFilter`, extra corner modes, the gear font size, and more.
- **Language:** English or Polski only. There is no Auto option, and Chinese can't be chosen in the menu, although the Chinese bundles and CJK font are still built.
- Several defaults differ (see the table in `upstream-diff.md`).
- When porting their changes to `media_tracker.js`, the BC cards or `fullview-patch.js`, merge them with our fixes above; don't copy their files over ours.

## Runtime constraints (the car)

- **Node 8.16.2 (ES2017), CommonJS, no npm dependencies.** Don't use `?.`, `??`, `Object.fromEntries` or `.flat()`. The first test checks this for `apps/id7_cockpit_plus/*.js`, and `shared/` follows the same rule.
- Cluster and HUD text is drawn with baked fonts, so strings passed to `.text()` must be ASCII or `°` (tested). Translated strings go through `kit/i18n`.
- Diagnostics go only through `kit/readonly-diag`, which applies the sleep guard (`kit/runtime/condition.js`: no requests from 60 s after the car is locked and left, or after the head unit sleeps). Never `require('./kit/diag')`. Write services are blocked, and tests check both rules.
- Installed native components can be older than the ones the app requires. Check what they report and fall back to stock behaviour. For example, Comfort Wings needs a cluster-render that supports its mask; otherwise the map stays in its stock slot.

## Architecture

- `main.js` wires everything together:
  - `SignalHub` (`signals.js`) collects SOME/IP signals, UDS reads and the native status files;
  - `state.computeModel()` builds the model;
  - `OverlayRenderer.render()` (`overlay_renderer.js`) paints the layers and sends them to cluster-render through `cluster_render_client.js` (vendored from `redline`, Robert's MPL-2.0 file).
- **Ticks.** The base tick runs adaptively (`tickIntervalMs()` in `main.js`): `250 ms` while fast widgets, menus, DIAG, charging or demo are active, and `1000 ms` when paused or only slow static badges are shown (waking immediately on settings/demand changes). Each fast path starts only while it is needed: the speed readout (at most 30 Hz, `onSpeedChange` → `renderSpeedFast`), media (`renderMediaFast`), the title marquee (66 ms) and the HUD lane animation (50 ms).
- **`syncDemand()`** turns the settings into demand flags (`this._demand`). It starts and stops SOME/IP subscriptions (`_setDynSub`), UDS polls, the media and nav trackers, and the Waze extractor. It runs on every settings change and when the diagnostics screen opens or closes.
- **Native components talk to the app only through files.**
  - The app reads `/run/cluster-render/status.txt`, `/run/waze-on-cluster/status.json` and `/run/waze-on-cluster/waze_nav.json`.
  - The app writes `/dev/shm/cockpit-native-zoom`, `/dev/shm/cockpit-vision-mode` and `/dev/shm/cockpit-hud-map` (`off` keeps the phone map off the HUD), or the same names under `/tmp` where there is no `/dev/shm`.

| Path | What |
| --- | --- |
| `apps/id7_cockpit_plus/` | The app. `app.json` holds the manifest, settings menu, signals and `requires` |
| `shared/visible.js` | The areas of the cluster and HUD that widgets must keep clear of |
| `vendor/cauliflowermossgrape-idrive7-apps/` | The vendored kit runtime and build tools, with a few local changes (`i18n.js`, `mgu.js`, `locales/pl.json`) |
| `native/fullview-patch.js` | Build-time edits to idrive-apps, plus `UPSTREAM_PINS` and `COCKPIT_PACKAGE_VERSIONS` |
| `native/waze_nav/` | The C++ Waze extractor, copied into waze-on-cluster at build time |
| `tools/cockpit-fullview/` | The FullView companion tool |
| `release/`, `mgu-repo.json` | MGU Store catalog and packaging |
| `bench/` | Desktop simulator and Waze test fixtures |
| `test/` | `run_tests.js` (the app), `fullview_companion_test.js` (patch, catalog, extractor bench), `ported_features_test.js` (Studio and other ported features) |

## Performance rules

- **Gate at the source.** A feature that is off, or not on screen in the current mode (Pure Stock shows no panel, for example), starts nothing: no subscription, poll, file read, timer, tracker, layer or native work. Add a demand flag in `syncDemand()` instead of checking in the code that uses the data, and extend the test "Disabled widgets and modes start no data sources".
- **Clear values when their source stops** (for example `live.dmeFuelLh = undefined`), so an old reading is never shown as live.
- **Run timers only while they are needed.** Follow the `syncXTimer(active)` pattern in `main.js`: start on demand, clear when idle, and `unref()`. Don't use free-running intervals, and don't poll where an event exists.
- **Create a layer only when it is first shown,** with `_ensureLayer()`. Hide it with `_setVisible()`, and don't repaint hidden layers.
- **Paint only on change.** Build a key (`_renderedKey`) from everything a widget's pixels depend on (see `hudNavKey`, the turn-card key, and each layer's `_renderedKey` in `overlay_renderer.js`) and skip both painting and `_upload()` while it is unchanged (re-uploading only when the key changes or `this.cr && !layer.prevBuf`). `_upload()` then sends only the changed rectangle bands. Don't force whole uploads.
- **Stay within the upload budget.**
  - cluster-render paces every write to the cluster under one budget of a few MB/s, which the hosted map shares. One exact picture of the 1632x540 map is about 1.3 MB, and a media title scrolled by uploading its strip costs about 640 KB/s: that is why its shader scrolls it.
  - Avoid continuous animation. If something has to move, keep its area and rate small, and measure `renderer.bytesSent` in the bench or a test.
- **Keep the hot paths lean.** `render`, `tick`, `computeModel` and the fast paths get:
  - no file reads, synchronous I/O or `JSON.stringify` per frame (file checks are throttled, for example the slot config is re-read at most every 2 s);
  - images cached by their inputs (as the cover backdrop is);
  - reused buffers.
- **Native code:** keep heavy work off waze-on-cluster's map loop, and keep the extractor's stop file working.
- **Logs:** log a repeated message only when it changes, or at most every 15 s (as `waze_render_diag` does).

## Stability rules

- No exception may stop the tick or a callback. Wrap timer and event callbacks in `try { … } catch (e) { log.warn(…) }`, as `main.js` does.
- Every outside input can be missing, late, partial, duplicated or from an older component. Fall back to stock behaviour, never to a blank or wrong reading.
- New settings need a default in `app.json`. Renamed or removed values need a migration, and `"reset": n` applies a new default once.
- When a bug depends on how a real component behaves, test it against a fake that implements the real rule, not one that answers "ok" to everything.

## Code style

- Match the code around you: `'use strict'`, CommonJS, single quotes, `const`/`let`. Indent with 4 spaces in `apps/`, `shared/`, `test/` and `bench/`, and 2 in `native/`, `release/` and `tools/`.
- Follow DRY and KISS, pragmatically: extract shared logic when a second caller appears, and don't build abstractions for a single caller.
- Comment only what the code can't say: hardware and protocol facts, why a value is what it is, upstream behaviour. Don't narrate the code, don't leave commented-out code, and don't write history in comments: that belongs in `CHANGELOG.md` and `upstream-diff.md`.
- Keep diffs small in files we share with upstream. Don't reformat or reorder upstream code; it causes conflicts at every merge. The same goes for `vendor/`.

## Testing

```sh
npm run build:stub                      # builds the package that REQUIRE_DIST checks
REQUIRE_DIST=1 node test/run_tests.js   # the app tests, as CI runs them
node test/fullview_companion_test.js    # native patch, catalog, Waze extractor bench
node test/ported_features_test.js       # Studio, driver profiles, log export, pauses
npm run bench                           # desktop preview on http://localhost:8078
```

- Every behaviour change or fix gets a test in `test/run_tests.js`. It uses a small `await test(name, fn)` harness with `assert`, and fakes for cluster-render, SOME/IP and the head unit (`kit/tools/hu-stub.js`). All three suites must pass before a commit.
- `fullview_companion_test.js` patches small stand-in files, so it can't notice upstream changes. After changing `native/fullview-patch.js` or the pin, run the skill's `check-upstream.sh` and `validate-docker.sh`. Upstream code only ever runs in containers.
- What only the car can confirm goes under "To check in the car" in `CHANGELOG.md`.

## Releases

- **Bump the version in:**
  - `version` and `requires` in `app.json` and `mgu-repo.json`;
  - `package.json`;
  - `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`, for each native package that changed;
  - the expected versions in both test files;
  - the release note and component table in `README.md`, and the component table in `docs/GITHUB_SETUP_ZH.md`;
  - `CHANGELOG.md` and `upstream-diff.md`.
- Pushing the tag `v<version>` runs `.github/workflows/release.yml`: it runs the tests, then patches, builds and publishes everything.
- Never commit `dist/`, `oap-sdk/`, or the tracked `vendor/**/__pycache__/*.pyc` files that the build rewrites.
