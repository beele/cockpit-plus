# Differences from upstream

This repository (`beele/cockpit-plus`, v0.9.37) is a fork of a fork:

```text
Hyperionism/idrive7-cockpit-plus   v0.9.24 (366ab0f) ──► v0.9.26 (acdd9e6) ──► v0.9.29 (8459ae5)
                                        │                                         ┆ ported by hand
bmw-apps/cockpit-plus-pl                └─► v0.9.25 … v0.9.30 (5608b5d) ─► v0.9.31 (822e9d1)
                                                         │                  │ merged
beele/cockpit-plus (this repo)                           └─► v0.9.31 … v0.9.34 ─► v0.9.35 … v0.9.37
```

| Repository | Role | Compared at |
| --- | --- | --- |
| [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus) | The original project, in English and Chinese | `8459ae5`, v0.9.29 (2026-12-13) |
| [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl) | Polish fork, the direct parent (git remote `upstream`) | `822e9d1`, v0.9.31 (2026-12-12) |
| [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) | Source of the native components `cluster-render`, `waze-on-cluster` and `robertn_waze_cluster`, built during each release (see [Native components](#native-components)) | `2cafdd6`, pinned (2026-12-13); `4709af7` (waze-on-cluster 0.16.7) is newer, not taken yet |
| [`robertnisipeanu/mgu-store`](https://github.com/robertnisipeanu/mgu-store) | Source of `mgu-render`, which this fork published until v0.9.34. No longer built or published here (see [Hyperionism v0.9.29 here](#hyperionism-v0929-here)) | not pinned since v0.9.35 |

Comparison made on 2026-12-13, checked again on 2026-12-16 for v0.9.37: bmw-apps and Hyperionism have no newer commit. `idrive-apps` released `4709af7` (`waze-on-cluster` 0.16.7, `robertn_waze_cluster` 0.7.2) on 2026-12-14, which v0.9.37 does not include yet. The commands at the end show how to redo it.

## Compared with bmw-apps/cockpit-plus-pl (forked from Hyperionism/idrive7-cockpit-plus)

bmw-apps v0.9.31 is merged. Beyond it, this fork has:

- the [FullView startup fix](#fullview-startup-fix) and the [media cover fix](#media-cover-fix);
- the [Hyperionism v0.9.29 port](#hyperionism-v0929-here), which replaces bmw-apps' Trip, Fuel and Tire pressure pages with Hyperionism's Efficiency and Vehicle health cards, and bmw-apps' stock-look media card with Hyperionism's coloured one;
- the [native component update](#native-component-update);
- the **Media card scroll long titles** setting (v0.9.36, on by default). Off, `computeTitleMarquee()` in `media_tracker.js` cuts a title that doesn't fit to the longest start that fits with "..." (`truncateTitleToWidth()`), at the smallest size, and the marquee timer never starts;
- language and release changes.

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

New in v0.9.34, extended in v0.9.35. bmw-apps and Hyperionism both have these bugs.

- **The bugs:**
  - With Android Auto, the art comes from the cover file named in AA's metadata (`albumArtPath`). The HMI often reports the same track change more than 1.2 s later. That marked the art as still pending, and the HMI's empty `coverArt` then cleared it 5 s later. Nothing read the file again, so the media card showed the placeholder until the next track.
  - Media and radio art shared one slot. A station picture the tuner sent in the background replaced the media art, which the media card then hid as radio art.
- **The fix,** all in `media_tracker.js`:
  - Each MediaPlayer counts its track changes (`trackGen`). While a player plays, art loaded from its cover file for its current track is not marked pending by other signals (`_fileCoverIsCurrent()`).
  - A cover file read that finishes after the player moved to another track is dropped. When the player moves to a track without a cover file, its previous art is cleared after the usual 5 s grace.
  - The cover retries also read the playing player's cover file again, not only the HMI's `coverArt`.
  - Radio pictures have their own slot (`radioCover`) and show only for the station they were sent for (`sameRadioStation()`).
- **v0.9.35:** Hyperionism v0.9.29 reads art sent inside a MediaPlayer's own metadata (`COVER_ART`, key 18). That art gets the same protection: `coverKey` (a hash of the bytes) stands in for the cover file's path, and it is decoded synchronously, so a late decode cannot cancel a pending clear.
- **Tests:** test 36b in `test/run_tests.js` covers each case with real cover files, and case 6 the art inside the metadata.
- **When merging from bmw-apps or porting from Hyperionism:** keep these changes and the test.

### Language

- **The menu is English.** All menu strings in `apps/id7_cockpit_plus/app.json` are English:
  - most use the original wording from Hyperionism (v0.9.24, and v0.9.29 for its new settings);
  - some adjust that wording where bmw-apps changed the behaviour, such as unit symbols and which option is the default;
  - the labels bmw-apps added are translated from the Polish.
- **One Display language setting drives the menu and the cluster/HUD texts.** In bmw-apps, the menu was always Polish and a separate setting ("Język tekstów kokpitu") switched only the cluster/HUD texts.
  - The setting defaults to English, where bmw-apps defaulted to Polish. Its options are English and Polski. There is no Auto option: Hyperionism v0.9.29's automatic language detection is not ported.
  - It has `"reset": 2`, so cars updating from bmw-apps switch to English once.
- **Polish is still available.** `kit/runtime/locales/pl.json` maps each English label this fork added to Polish:
  - for bmw-apps' labels, bmw-apps' own Polish text, so Polski shows the same Polish menu as bmw-apps. The one exception is the setting's own name, now "Język wyświetlania";
  - for Hyperionism v0.9.29's 7 new labels and 29 card texts (v0.9.35), and the scroll setting's label (v0.9.36), Polish written for this fork, not by bmw-apps. A native speaker should check them;
  - v0.9.35 removed the entries of the settings that went away (Total mileage font size and its options, Trip & fuel, Tire pressure & alerts).
- **Runtime code:**
  - In `kit/runtime/i18n.js`, `tm()` follows the selected language (`tm = t`). It no longer always translates to Polish.
  - `kit/runtime/mgu.js` is back to the original kit logic for menu strings.
  - `main.js` falls back to English instead of Polish.
- **Store listing:** the Polish `texts.pl` description is removed from `mgu-repo.json` and `release/build_catalog.js`, so MGU Store shows the English description. That description now carries the note that Waze guidance needs Waze open full-screen on CarPlay.
- **Docs:** `README.md` is translated. `CHANGELOG.md` is new and has English translations of the bmw-apps release notes. This file is new.
- **Desktop simulator** (`npm run bench`): `bench/ui.html` and the Waze test-image labels in `bench/gen_waze_fixtures.js` and `bench/waze_fixtures/index.json` are in English.

### Release and other changes

- Version 0.9.31 and up (now 0.9.37) in `app.json`, `package.json` and `mgu-repo.json`. MGU Store sees an update over bmw-apps 0.9.31 and Hyperionism 0.9.29.
- The repository link (`repoLink` in `app.json`, the default repo in `release/build_catalog.js`, the README install source) points to `beele/cockpit-plus`.
- The turn card distance setting marks its real default ("Always show while routing") instead of "350 m before turn". bmw-apps has the same wrong marker.
- **Tests:**
  - They expect an English menu and restore the original checks for the Chinese iDrive string bundles.
  - A check in `test/run_tests.js` fails if Polish characters appear in `app.json` menu text, and another if a v0.9.35 label or card text has no Polish.
  - The BC page tests follow the v0.9.35 cycle: Efficiency, Media, Vehicle health, Off.

### Native component update

bmw-apps v0.9.31 builds from older upstream commits. This fork is on the latest ones (details in [Last port](#last-port-2026-12-13)):

| | bmw-apps v0.9.31 | Hyperionism v0.9.29 | Here |
| --- | --- | --- | --- |
| `idrive-apps` pin | `53923db` | `115018d` | `2cafdd6` |
| `mgu-store` pin | `37702a8` | (dropped) | (dropped in v0.9.35) |
| `cluster-render` | 2.9.10 (upstream 0.9.4) | 2.9.11 (upstream 0.9.4) | 2.9.12 (upstream 0.9.7) |
| `waze-on-cluster` | 2.9.9 (upstream 0.15.2) | 2.9.8 (upstream 0.16.0) | 2.9.13 (upstream 0.16.6) |
| `robertn_waze_cluster` | 0.6.18 (upstream 0.7.0) | 0.7.1 (upstream's number) | 0.7.2 (upstream 0.7.1) |
| `mgu-render` | 0.6.26 | not published | not published (Robert's own source has it) |

`native/fullview-patch.js` differs from bmw-apps' in ways that still work on their older commits:

- The `Makefile` snippets it looks for are the parts that waze-on-cluster 0.15 and 0.16 have in common.
- The Waze extractor stands down only for the car's SOME/IP route box, not for the phone's own guidance that 0.16 reads.
- bmw-apps v0.9.31's `waze-on-cluster.conf` settings `tex_level_bits 0`, `dirty_threshold 4`, `dirty_settle_ms 250`, `target_fps 30` and `picture_fps 30` are kept. Upstream 0.16.6 has every one of these keys, with the same ranges.
- `pan_blocks` is back at upstream's `1` (since v0.9.37; bmw-apps sets `0`, as v0.9.35 and v0.9.36 did here). With `0`, every update of the hosted 1632x540 map is an exact picture of about 1.32 MB, and cluster-render paces all cluster writes to 5500 KB/s (2000 KB/s at its floor), so a moving FullView map managed about 4 updates a second, and the map updated visibly slowly in the car. With `1`, an update the budget can't carry exact goes as 4x4 blocks (about 0.44 MB) and the exact picture follows once the budget allows, or a quarter second after the map stops: about three times the update rate while the map moves, just as sharp when it is still.
- The Waze extractor stands down while Cockpit+ shows none of its readings (since v0.9.37): Cockpit+ writes `0` to `/dev/shm/cockpit-waze-nav` when "Waze turn cards & ETA" is off, or when no turn card, ETA capsule, Waze street cover or HUD navigation is on. The extractor checks the file every 500 ms and then behaves as if the map were not live: no centre-screen grab, no OCR, no route tracing. No file means on, as in bmw-apps, which always runs it while the map is live.
- The Waze extractor reads the turn card and ETA pill (the OCR) on its screen-grab thread (`WazeScreenGrab::set_reader`, `take_readings`) instead of in waze-on-cluster's map loop, so the loop that hands map frames to cluster-render no longer waits for it four times a second. bmw-apps reads them in `WazeNavExtractor::tick()`. The 2-frame agreement, hold and route checks are unchanged and still run in `tick()`.
- From Hyperionism v0.9.29: a saved CarPlay patch with upstream's own 1632x720 safe area (`12x552+801+108`, `safe_area.js`'s map-alone default scaled 1.5x) is moved to Cockpit+'s `560x500+536+110`, like the 1088x480 default before it.

The release workflow takes the package versions in its release notes from `COCKPIT_PACKAGE_VERSIONS` instead of fixed numbers. It no longer clones `mgu-store` or builds `mgu-render`; bmw-apps still does, as an optional component.

### Merging new bmw-apps releases

- **Polish labels:** new or changed labels in `app.json` arrive in Polish, and the test suite fails on them. Translate each one to English and add the Polish text to `pl.json` under the English key.
- **Store texts:** bmw-apps adds a `texts.pl` block to `mgu-repo.json` and `release/build_catalog.js` each release. Drop it and update the English `description` instead.
- **Version numbers:** always release a version higher than both bmw-apps' and ours.
- **Docs:** the README and release notes arrive in Polish. Translate them into `README.md` and `CHANGELOG.md`.
- **Native components:** if bmw-apps changes `UPSTREAM_PINS` or `COCKPIT_PACKAGE_VERSIONS`, keep the newer pin and, for each component, a version higher than both. Keep the changes to `fullview-patch.js` listed above.
- **mgu-render:** bmw-apps still pins `mgu-store` and builds `mgu-render` (`mguStoreCommit`, `mguRenderVersion`, `patchMguStore`, the release workflow's mgu-store steps). Drop those parts of a merge: this fork doesn't publish it since v0.9.35.
- **BC pages:** bmw-apps' Trip and Fuel pages (`_paintRightTrip`, `_paintRightFuel`, `tripModeLabelKey`, the `odoFontSize` setting), their Tire pressure page and their media card's look (`_paintRightMedia`) are replaced here. Changes bmw-apps makes to them don't apply; port only what fixes something the Efficiency or Vehicle health card also has.
- **ResetLogic:** bmw-apps watches ResetLogic3/2/1 all the time for its trip mode. Here those subscriptions are demand-driven (only while the Efficiency page is on), in `syncDemand()`, and one handler (`applyResetLogic`) feeds both decoders. Keep that if bmw-apps changes its decoder.

## Compared with Hyperionism/idrive7-cockpit-plus (this is the original repo where bmw-apps/cockpit-plus-pl is forked from)

The two repositories share history up to v0.9.24 (`366ab0f`). Hyperionism's later commits (v0.9.26 `acdd9e6`, v0.9.29 `8459ae5`) are not in this repository's history:

- bmw-apps re-implemented v0.9.26 (see below).
- This fork ported v0.9.29 by hand in v0.9.35: a three-way merge of each file with v0.9.26 as the base, then a review of each change (see below).

Port later Hyperionism releases the same way:

```sh
git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main
git diff 8459ae5 FETCH_HEAD --stat
git merge-file -p <our file> <(git show 8459ae5:<file>) <(git show FETCH_HEAD:<file>)
```

### Hyperionism v0.9.26 here

| Hyperionism v0.9.26 change | Status here |
| --- | --- |
| CarPlay safe area `560x500+536+110`, with migration of older safe-area arguments | Included, from bmw-apps v0.9.28 |
| Media from every `MediaPlayer` instance (Bluetooth, USB, Android Auto), live lyrics, pause freeze, `COVER_FILE` covers, slow Bluetooth cover refresh | Included, from bmw-apps v0.9.29. About 95% of the lines match. A few details in `media_tracker.js` differ: pausing while another player is active, choosing between MediaPlayer and HMI metadata, and loading cover files. |
| Media title marquee timer sync in `main.js` | Included |
| Regression test "v0.9.25 BT/USB multi-instance MediaPlayer…" | Not included. bmw-apps has its own test, "Multi-source MediaPlayer, Android Auto player, FM/DAB Radio…". |

### Hyperionism v0.9.29 here

Ported in v0.9.35.

| Hyperionism v0.9.29 change | Status here |
| --- | --- |
| **BDC sleep guard:** `kit/runtime/condition.js` (new), `diag.js` and `readonly-diag.js` send nothing 60 s after the car is locked and left or the head unit goes to sleep. Also the 0x22 reply-identifier check and `onPending` in `diag.js`. `VehicleCondition.vehicleConditionNoCrc` declared and watched | Included as is |
| **Efficiency card** (curved gauge, `_paintRightTrip`, `_smoothTripEfficiency`, `formatEfficiencyStatus`), ResetLogic3/ResetLogic/ConsumptionHistory3 decoding (`decodeResetLogicData`), `RegenTracker`, `statusConsumptionAverageElectricVehicle` | Included, **replacing bmw-apps' Trip and Fuel pages** (your choice, 2026-12-13). Adapted: <ul><li>One demand-driven ResetLogic handler for both decoders, with ResetLogic2 added (`bcData2`) and the newest generation preferred.</li><li>bmw-apps' trip-mode decoder labels the card when Hyperionism's can't confirm a period.</li><li>The period labels reuse bmw-apps' keys, which have Polish (`EX FACTORY` rather than `SINCE FACTORY`).</li><li>The label is capped at 130 px so long Polish text stays clear of the gauge's "20".</li><li>Trip distance falls back to bmw-apps' 100 m estimate of KombiIF's distance.</li></ul> The page cycle is Efficiency, Media, Vehicle health, Off; there is no Fuel page. `odoFontSize` is removed |
| **Vehicle health & tires card** (`_paintRightTpmsAlerts`, `_paintRightAlertBanner`, `drawTopDownCarTpms`, `car_schematic.js`) | Included as is, **replacing the Tire pressure page**. It draws down to ry 455 (world y 543); the clearance test follows Hyperionism's new limit |
| **Custom red warning temps** (`oilWarnC`, `coolantWarnC`, `gearboxWarnC`, `resolveTempThresholds`, gearbox alert in `vehicle_profile.js`); hot oil and gearbox red instead of amber | Included, and extended to bmw-apps' corner modes (`oil_only`, `cool_only`, the right corner's `oil`) and to the right corner in the map modes, which Hyperionism leaves on the defaults |
| **Coloured media card** (orange or cyan by powertrain, amber paused, remaining time right-aligned, raised 12 px bar) and **album line** (`mediaShowAlbum`) | Included, replacing bmw-apps' stock-look media card (your choice, 2026-12-13). One change: bmw-apps' **Subtle black outline** setting still applies to the media text and marquee title; with it off, the text gets Hyperionism's bold shadow. Their media-colour and layout tests are ported |
| **Media fixes** in `media_tracker.js` | Included, merged with the [media cover fix](#media-cover-fix):<ul><li>more metadata keys and cover sources (art inside the metadata, more HMI fields, `file://localhost` and URL-encoded paths);</li><li>placeholder texts ignored; Android Auto three-row title and album;</li><li>start paused; no forced "playing" on HMI metadata;</li><li>more player states (`IDLE`/`NONE`/`0`/`4`: a stop when the HMI shows nothing, else a pause; `NOT_PLAYING` checked before `PLAYING`);</li><li>stalled progress pauses; disconnect clears after 5 s (`_clearDisconnectedMedia`, which keeps the HMI main-menu text while the radio is on, for bmw-apps' radio card);</li><li>broader cover-refetch condition.</li></ul> |
| JPEG `FF FF` padding, recalibrated wing backdrop geometry (`image_decode.js`) | Included as is |
| App version at the start of the status line (`main.js`) | Included |
| `idrive-apps` upgrade (`115018d`, packages 2.9.11 / 2.9.8 / 0.7.1), `always_packed` mask rewrite in `patchHostVideoMask` | Here newer (`2cafdd6`). Their mask rewrite is equivalent to bmw-apps' (since v0.9.28), which is kept: `mask_effects()` compiles the block mask only after the atlas mask, and `always_packed` implies `pan_blocks` |
| `12x552+801+108` safe-area migration | Included |
| Dropped `mgu-render` and the `--mgu-store` patch option | Followed in v0.9.35 (your choice, 2026-12-13). Their release notes say only "removed redundant dependencies". What we found: <ul><li>Cockpit+ doesn't use it: no `requires`, no code. The kit's GPU screen path could use it, but Cockpit+'s screens are all iDrive menus.</li><li>Robert publishes it himself from `robertnisipeanu/mgu-store`, one of the sources MGU Store comes with, as a release (`mgu-render@0.6.34`).</li><li>In his `release/release.js` it is one of the `GATED` components (with the Store, Updater and Deploy): published only after a passing `release-check`, because it "draws an app's picture". Our copy was built from his release commit but outside that gate, under the same version number.</li></ul> Cars that installed it from this source keep it, with updates from Robert's source |
| Rust toolchain step in `release.yml` | Not needed: GitHub's runner has rustup, which installs the pinned toolchain (`rust-toolchain.toml`) by itself; the v0.9.34 release ran upstream's Rust tests |
| `scripts/configure-waze-pods.sh` removed | Followed: it writes `waze-on-cluster.local.conf`, which the open-source waze-on-cluster doesn't read |
| **Auto display language** (`HMIContext.currentDisplayLanguage`, `mgu.js`/`i18n.js` detection, `reportSystemLanguage`) | Not included: English or Polski, no Auto (bmw-apps removed it) |
| Tracked `__pycache__` files and `locales/zh-CN.tsv` removed | Not followed (no effect on the app) |
| Tests | Ported: sleep guard, Efficiency, Vehicle health and thresholds, media pause/disconnect/AA. Their media-colour test is rewritten for our media card; their language-detection test is replaced by a Polish coverage test |

### Added since v0.9.24

Details are in `CHANGELOG.md` (v0.9.25–v0.9.37).

- **Waze guidance:**
  - Turn cards and ETA from Waze, read off the CarPlay screen by a C++ extractor. The sources are `apps/id7_cockpit_plus/waze_nav.js` and `native/waze_nav/`; the extractor is built into `waze-on-cluster`.
  - Street names are voted over the last 2 s of turn-card frames (bmw-apps v0.9.31).
  - Two new Waze diagnostics rows, and a setting to cover the stock street name.
  - Navigation over SOME/IP (Google Maps, Apple Maps, BMW) keeps priority over Waze.
- **Right widget:**
  - Efficiency, Media and Vehicle health are separate BC pages (Hyperionism v0.9.29's cards; bmw-apps' Trip and Fuel pages were replaced in v0.9.35).
  - Android Auto and FM/DAB/AM radio as media sources, an optional album line, and an optional black text outline on the media card.
  - BC page switching without flicker.
- **Cluster:**
  - A font size setting for the D1–D8 gear display.
  - New options for the corner indicators: engine oil temp, coolant only, engine oil only.
  - Adjustable red warning temperatures for oil, coolant and gearbox.
  - The speed readout holds its number until speed is 0.3 km/h past the rounding point (`SpeedDisplayFilter`, bmw-apps v0.9.31).
  - Fixed map centering, and fixed corner clipping in `always_packed` mode (`cluster-render` patch).
- **Sleep guard** in the kit's diagnostics (Hyperionism v0.9.29).
- **Native components:**
  - Rebuilt from a newer `robertnisipeanu/idrive-apps` commit: `2cafdd6` here, `115018d` in Hyperionism.
  - Published as `cluster-render` 2.9.12, `waze-on-cluster` 2.9.13 and `robertn_waze_cluster` 0.7.2. Hyperionism has 2.9.11, 2.9.8 and 0.7.1.
  - These numbers live in `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`.
  - How these components are built and how to port upstream changes: see [Native components](#native-components).
- **Release workflow:**
  - Builds with `--language en`.
  - Fails if the Waze extractor sources are missing.
  - Takes package versions from `COCKPIT_PACKAGE_VERSIONS`.
- **Simulator:**
  - A Waze screenshot and video test bench (`bench/waze_probe_host.js`, `bench/waze_fixtures/`).
  - A "BC · next screen" button and a media/radio source picker.

### Language options

- **Hyperionism:** a Display language setting with Auto (follow the car), Simplified Chinese, Traditional Chinese and English, defaulting to Auto. v0.9.29 reads the car's display language from `HMIContext`. Its README and release notes are in Chinese and English.
- **Here:** English (default) or Polski. bmw-apps removed the Auto and Chinese options.
  - The Chinese translations and CJK font are still bundled, with Hyperionism v0.9.29's new strings.
  - The Chinese iDrive string bundles are still built.
  - The cockpit can no longer be switched to Chinese from the menu.

### Changed defaults

| Setting | Hyperionism | Here |
| --- | --- | --- |
| Display language | Auto | English |
| Media card ambient album backdrop | On | Off |
| Right widget: Vehicle health & tires | On | Off |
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

1. Clones `idrive-apps` at `UPSTREAM_PINS.idriveAppsCommit` in `native/fullview-patch.js`, now `2cafdd6`. (Up to v0.9.34 it also cloned `robertnisipeanu/mgu-store` to build `mgu-render`.)
2. Runs `node native/fullview-patch.js --idrive-apps <dir>`. The script edits upstream files by exact search and replace, and stops with an error if a snippet it looks for is missing:
   - **cluster-render:** raises the map texture limit to 1632x720 and adds the bezel and dial mask to the video shaders.
   - **waze-on-cluster:**
     - Sets `tex_size`, `idle_ms` and `stall_ms` in `waze-on-cluster.conf`, bmw-apps' exact-picture settings (`tex_level_bits`, `dirty_threshold`, `dirty_settle_ms`, `target_fps`, `picture_fps`), and `pan_blocks 1` (upstream's default, since v0.9.37; bmw-apps sets 0).
     - Patches the native map zoom, the CarPlay screen size in mm, the resolution and safe-area arguments in `patchd.js`, and map-only ShowUI in `carplay_locate.js`.
     - Copies the Waze extractor from `native/waze_nav/` and adds it to `Makefile`, `keys.cpp` and `main.cpp`.
     - Stops the extractor while the car's SOME/IP route box guides (`someip_guided`), but not for the phone's own guidance from the 0.16 guidance hook (`guidance.on_hook()`).
   - **robertn_waze_cluster:** shows the 1632x720 resolution and safe area as "Patched" instead of "Update needed".
3. Runs upstream's `make test` for `cluster-render` and `waze-on-cluster`, then upstream's `release/release.js build`, which builds all three in Docker.
4. `release/build_catalog.js --extra-catalog` copies the built `.tgz` files into `dist/` and adds them to this repository's catalog.

Each component is published with a version from `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`, so MGU Store sees it as newer than the packages of older forks:

| Component | Upstream version at the pin | Published as |
| --- | --- | --- |
| `cluster-render` | 0.9.7 | 2.9.12 |
| `waze-on-cluster` | 0.16.6 | 2.9.13 (2.9.12 plus Cockpit+'s v0.9.37 changes: `pan_blocks 1` and the Waze extractor's) |
| `robertn_waze_cluster` | 0.7.1 | 0.7.2 (above Hyperionism's 0.7.1, which uses upstream's number) |

### How Cockpit+ uses them

- **cluster-render:** `overlay_renderer.js` draws the cluster and HUD layers over its socket with `cluster_render_client.js`. That client is Robert Nisipeanu's MPL-2.0 file, taken from the vendored `redline` app through `vendorFiles` in `app.json`. The app also reads `/run/cluster-render/status.txt`, and the `.conf` files and fonts in `/var/opt/cluster-render`.
- **waze-on-cluster:** only through files. `nav_tracker.js` and `overlay_renderer.js` read `/run/waze-on-cluster/status.json`. `waze_nav.js` reads `/run/waze-on-cluster/waze_nav.json`, which the patched-in Waze extractor writes. In the other direction, `overlay_renderer.js` writes the native map zoom to `/dev/shm/cockpit-native-zoom`, and `signals.js` writes `0` or `1` to `/dev/shm/cockpit-waze-nav` (both `/tmp/...` where there is no `/dev/shm`): with `0` the Waze extractor stops its screen grab and readers (since v0.9.37).
- **robertn_waze_cluster:** the app does not use it. It is the optional "Maps on cluster" app.
- **cockpit-fullview** (`tools/cockpit-fullview`): edits the `.local.conf` files of `cluster-render` and `waze-on-cluster`, and restores them when it is deactivated.
- `requires` in `app.json` and `mgu-repo.json` names `cluster-render` 2.9.12 and `waze-on-cluster` 2.9.13.

### Porting changes from idrive-apps

The Claude Code skill `update-native-components` (`.claude/skills/update-native-components/`) walks through these steps in more detail. Its scripts check upstream (`check-upstream.sh`), check that every edit of the patch landed (`check-markers.sh`) and validate in Docker (`validate-docker.sh`). They also work without Claude.

1. **Apply the patch to the new commit.** Clone `idrive-apps` at the commit you want and run `node native/fullview-patch.js --idrive-apps <dir>`. This runs no upstream code. The commands are below.
2. **Fix each snippet that moved.** The error names the file and the patch step, for example `expected snippet not found in waze-on-cluster/Makefile WOC_SRC`.
   - Keep the old snippet and add a branch for the new one. bmw-apps did this for `carplay_patch.js` and `patchd.js` in v0.9.28 (`git show 1b39349 -- native/fullview-patch.js`).
   - Keep the `COCKPIT_*` markers. They stop a patch from being applied twice.
3. **Read the upstream changes, not only the failed snippets.** A change can apply cleanly and still clash with what Cockpit+ adds, such as the Waze turn cards.
4. **Update the numbers:**
   - `idriveAppsCommit` in `UPSTREAM_PINS`.
   - In `COCKPIT_PACKAGE_VERSIONS`, the version of each component that changed.
   - `requires` in `apps/id7_cockpit_plus/app.json` and `mgu-repo.json`.
   - The expected versions in `test/run_tests.js` and `test/fullview_companion_test.js`.
   - The component tables in `README.md` and `docs/GITHUB_SETUP_ZH.md`, and the package versions in `CHANGELOG.md`.
5. **Test against the real upstream tree.** `test/fullview_companion_test.js` patches small made-up files, so it does not notice upstream changes. Run `make test` in `native/cluster-render` and `native/waze-on-cluster` of the patched tree, as the release workflow does. This builds and runs upstream code, so on your own machine run it in a container: `validate-docker.sh` runs these tests and then upstream's release build.
6. **Update `cluster_render_client.js` if you need newer client features.** The copy in `vendor/cauliflowermossgrape-idrive7-apps/apps/redline/` is older than upstream's `native/cluster-render/js/cluster_render_client.js`. 95 lines differ, even at the pinned commit.

Changes that bmw-apps makes to these components arrive with a normal merge of `upstream/main`, as edits to `native/fullview-patch.js`, `native/waze_nav/` and the version numbers. Hyperionism is not in this repository's history, so port its changes to those paths by hand.

### Last port (2026-12-13)

Checked again on 2026-12-14 for v0.9.36: `idrive-apps` is still at `2cafdd6`, so the pin and the package versions are unchanged, and the patch still applies with every marker in.

v0.9.37 (2026-12-16) keeps the pin at `2cafdd6`. `waze-on-cluster` goes to 2.9.13 for Cockpit+'s own changes: `pan_blocks 1`, the Waze extractor's OCR on its grab thread, and the extractor standing down on `/dev/shm/cockpit-waze-nav`. `cluster-render` (2.9.12) and `robertn_waze_cluster` (0.7.2) are unchanged, as in v0.9.32 when only waze-on-cluster moved. Upstream's newer `4709af7` (`waze-on-cluster` 0.16.7: the map steps aside on the cluster and the HUD while BMW's own navigation guides) is not ported yet.

- **`idrive-apps`:** from `8890f56` to `2cafdd6` (`release: cluster-render@0.9.7, waze-on-cluster@0.16.6`), 5 commits over two releases:
  - `cluster-render` went from upstream 0.9.5 to 0.9.7;
  - `waze-on-cluster` went from 0.16.5 to 0.16.6;
  - `robertn_waze_cluster` (0.7.1) is unchanged upstream.
- **`mgu-store`:** no longer pinned. `mgu-render` is not built or published from this source any more (as Hyperionism did in v0.9.29). The patch script, the release workflow and the skill's scripts no longer clone `mgu-store`.
- **Versions:** v0.9.35 wasn't released yet, so the packages kept the numbers first chosen for it:
  - `cluster-render` and `waze-on-cluster` 2.9.12 carry both upstream releases (0.9.6 and 0.9.7, 0.16.6) and the patch's changes;
  - `robertn_waze_cluster` 0.7.2: unchanged content, numbered above Hyperionism's 0.7.1 (your choice, 2026-12-13).

What changed upstream:

- **cluster-render 0.9.6:**
  - On iDrive 7, **Hide BMW's turn box** resumes after seat-belt warnings (#384). BMW's warning display still takes priority.
  - An invalid upload cap, floor or step is reported at startup instead of silently disabling the limit (#116). An explicit cap of 0 still means no limit.
- **cluster-render 0.9.7 and waze-on-cluster 0.16.6 (#385, "Reduce cluster map traffic and skip superseded phone frames"):** a new optional layer hint, `map_updates`, which waze-on-cluster now sends by default (`map_updates = 1` in its conf). With it:
  - exact writes are trimmed to the bytes that changed;
  - a waiting shared-memory frame is replaced by a newer one without being copied;
  - the map's writes are paced at least 16 ms apart at 30 fps;
  - a whole exact refresh can span several flushes;
  - a **1088x480** map with packed blocks can send a dictionary of distinct 4×4 blocks plus indices, drawn by a new indexed block shader (`crk::map_block_shader()`, `edge_block_shader(true)`, `VideoLayer::dictionary()`).
  - `picture_fps` now defaults to 30, as bmw-apps already set it.

What the port needed in `fullview-patch.js`:

- the pin and the upstream numbers in the comments;
- **`patchHostVideoMask`, for 0.9.7** (each step keeps working on 0.9.6, checked by applying the patch to `84a4365`):
  - `video_layer.h`: the mask shader declarations anchor on `kEdgeAtlasFragmentShader`'s declaration, since `kEdgeBlockFragmentShader` became `edge_block_shader(bool)`;
  - `video_layer.cpp`: `make_block_quads` keeps upstream's new `u_indexed` line; a dictionary layer is never masked (`!dictionary_` in `masked` and `want_mask`), because the mask shaders read direct blocks only;
  - `compositor.h`: anchors on the lines both shapes share, since `edge_fx_` is now three long;
  - `compositor.cpp` `arrange()`: a branch for the new shape, which also clears the mask for a dictionary layer (`video->dictionary() || !mask_effects()`).
  - In practice no masked layer is a dictionary layer: the dictionary is only for a 1088x480 map, and Cockpit+'s hosted FullView map is 1632x540, so its packed blocks (`pan_blocks 1` since v0.9.37) are direct blocks, which the block mask shader reads. The unhosted map can be 1088x480 and use the dictionary, but it is never masked. The guard only makes sure our shader never meets indexed data.
- `waze-on-cluster/src/main.cpp`: the config-range edit anchors on `{"always_packed", 0, 1}`, which 0.16.6 follows with `map_updates`;
- bmw-apps v0.9.31's six `waze-on-cluster.conf` keys, merged from bmw-apps. Their meaning in 0.16.6:
  - `pan_blocks 0`: every update exact, never the softer 4×4 blocks, which also turns `always_packed` and the dictionary off in cluster-render (back to upstream's `1` in v0.9.37: the map updated too slowly while moving, see [Native component update](#native-component-update));
  - `tex_level_bits 0`: exact levels, which also helps the Waze extractor read the frame;
  - `dirty_threshold`/`dirty_settle_ms`: a finer noise filter;
  - `picture_fps 30`: no pictures beyond the 30 a second the cluster takes (now upstream's default too).
  - `map_updates` stays at upstream's 1: its trimming, coalescing and pacing apply to our exact writes too.
- one more safe area in `cockpitMigrateKeepArgs`, from Hyperionism.
- One anchor matches twice in both trees: `blocks_shown_ = parked_ = false;` (`video_layer.cpp`, in attach and in detach). The patch resets `masked_quads_` in both, which is what both places need.

What needed no change:

- `status.json`'s fields, cluster-render's `status.txt`, the `host` op Cockpit+ uses, the release tooling and upstream's CI dependencies are unchanged. PROTOCOL.md only adds the `map_updates` layer key, which Cockpit+ doesn't send (it hosts the map; waze-on-cluster owns the layer).

Validated with `validate-docker.sh` on the patched tree at `2cafdd6`:

- Upstream's `make test` passes for `cluster-render` (with 0.9.7's new compositor tests) and `waze-on-cluster`, including bmw-apps v0.9.31's Waze extractor changes and their test.
- The release build passes. The built versions and `requires` match `COCKPIT_PACKAGE_VERSIONS`, and the `waze-on-cluster` binary contains the Waze extractor.
- The patch also still applies, idempotently and with every marker in, at `84a4365` (0.9.6 / 0.16.5).

Still to check in the car:

- The cluster map with bmw-apps' exact-picture settings and 0.9.7's map updates: as smooth as before while panning, and sharper. bmw-apps tested their settings on waze-on-cluster 0.15.2; here they run on 0.16.6. **Result:** the FullView map updated slowly while moving, so `pan_blocks` is back at `1` in v0.9.37. To check again with it: the map moves smoothly, and is sharp once it stops.
- The FullView edge mask after the 0.9.7 shader rework: dials and bezel still fade cleanly.
- **Hide BMW's turn box** after seat-belt warnings.

### Checking a new upstream commit

```sh
.claude/skills/update-native-components/scripts/check-upstream.sh       # what changed since the pins, and a dry run of the patch
.claude/skills/update-native-components/scripts/validate-docker.sh      # after moving the pins: upstream's tests and release build
```

The same by hand:

```sh
git clone https://github.com/robertnisipeanu/idrive-apps.git /tmp/idrive-apps
git -C /tmp/idrive-apps log --oneline 2cafdd6..HEAD           # commits since the pin
git -C /tmp/idrive-apps diff --stat 2cafdd6 HEAD -- native/cluster-render native/waze-on-cluster apps/robertn_waze_cluster
node native/fullview-patch.js --idrive-apps /tmp/idrive-apps  # stops at the first snippet that moved
```

Replace `2cafdd6` with the current `idriveAppsCommit` after a port.

## Redoing this comparison

```sh
git fetch upstream                                                     # bmw-apps/cockpit-plus-pl
git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main # leaves Hyperionism in FETCH_HEAD
git diff --stat upstream/main                                          # this repo vs bmw-apps
git diff --stat FETCH_HEAD                                             # this repo vs Hyperionism
git log --oneline $(git merge-base HEAD FETCH_HEAD)..upstream/main     # bmw-apps commits since the split
```
