# Differences from upstream

This repository (`beele/cockpit-plus`, v0.11.2) is a fork of a fork:

```text
Hyperionism/idrive7-cockpit-plus   v0.9.24 (366ab0f) ──► v0.9.29 (8459ae5) ──► … ──► v0.10.12 (458e5d0)
                                        │                    ┆ ported by hand             ┆ ported in part
bmw-apps/cockpit-plus-pl                └─► v0.9.25 … v0.9.31 ─► v0.9.32 ─► v0.9.34 (d2f34e2) ─► v0.10.1 (93124ab) ─► v0.10.2 (c481e78)
                                                         │ merged     │ merged    │ merged             │ merged             │ merged
beele/cockpit-plus (this repo)                           └─► v0.9.31 … v0.9.37 ─► v0.9.39 ─► v0.9.40 ─► v0.11.0 ─► v0.11.1 ─► v0.11.2
```

| Repository | Role | Compared at |
| --- | --- | --- |
| [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus) | The original project, in English and Chinese | `458e5d0`, v0.10.12 (2026-12-31) |
| [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl) | Polish fork, the direct parent (git remote `upstream`) | `c481e78`, v0.10.2 (2027-01-01) |
| [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) | Source of the native components `cluster-render`, `waze-on-cluster` and `robertn_waze_cluster`, built during each release (see [Native components](#native-components)) | `2439f15`, pinned, the latest release (2026-12-30) |
| [`robertnisipeanu/mgu-store`](https://github.com/robertnisipeanu/mgu-store) | Source of `mgu-render`, which this fork published until v0.9.34. No longer built or published here (see [Hyperionism v0.9.29 here](#hyperionism-v0929-here)) | not pinned since v0.9.35 |

Comparison made on 2026-12-31 for v0.11.0, and for bmw-apps v0.10.2 on 2027-01-01. The commands at the end show how to redo it.

## Compared with bmw-apps/cockpit-plus-pl (forked from Hyperionism/idrive7-cockpit-plus)

bmw-apps v0.10.2 is merged (see [v0.10.2](#bmw-apps-v0102-here), [the decisions for v0.10.1](#decisions-for-bmw-apps-v0101), [v0.9.33 and v0.9.34](#bmw-apps-v0933-and-v0934-here) and [v0.9.32](#bmw-apps-v0932-here)). Beyond it, this fork has:

- the [FullView startup fix](#fullview-startup-fix) (bmw-apps v0.9.32 has its own) and the [media cover fix](#media-cover-fix);
- the [Hyperionism v0.9.29 port](#hyperionism-v0929-here), which replaces bmw-apps' Trip, Fuel and Tire pressure pages with Hyperionism's Efficiency and Vehicle health cards, and bmw-apps' stock-look media card with Hyperionism's coloured one;
- the [native component update](#native-component-update);
- the **Media card scroll long titles** setting (v0.9.36, on by default). Off, `computeTitleMarquee()` in `media_tracker.js` cuts a title that doesn't fit to the longest start that fits with "..." (`truncateTitleToWidth()`), at the smallest size, and the marquee timer never starts;
- **long titles scroll on the cluster's GPU** (v0.11.0, from Hyperionism). The title goes out once as a texture and a shader moves it. bmw-apps ships the same code with `_canUseMarqueeGpu()` returning `false`, to keep half-pixel steps. Measured on the client's socket over 58 s: 641.6 KB/s their way, 2.3 KB/s ours, after one upload of about 270 KB per title. Ours also asks for `highp` in the shader, because `mediump` can be too coarse for a 2048 px texture, and draws the title as the uploaded strip does (same colour and outline or shadow). It falls back to the strip when cluster-render refuses the shader;
- [widget uploads in bands](#widget-uploads-in-bands);
- [CPU and FullView FPS optimizations](#cpu-and-fullview-fps-optimizations);
- language and release changes.

### bmw-apps v0.10.2 here

Merged on 2027-01-01. Most of it is bmw-apps' port of Hyperionism v0.10.12's energy code, which v0.11.0 already had: `efficiency.js`, `units.js` and `vehicle_profile.js` are identical in both.

| bmw-apps change | Status here |
| --- | --- |
| **`next_to_d_m`**, a fourth option of `gearDisplay` for M Style gauges: `GEAR_D_M_BASE`, kept out of x 1210-1605 below y 644 (`M_SAFE_BOTTOM`); the ETA pill and cabin temperature make room | Included as is. English label "Next to D (bottom bar), M Style gauges" |
| **Electric distance of a plug-in hybrid** on both consumption cards, with an estimate (`estEdriveDistKm`) when the car gives none | Included, fitted to our Efficiency card (your choice, 2027-01-01). The gauge already has the distance in its bottom row, so that value falls back to the estimate (**EV EST**); bmw-apps' extra line at y 445 would lie over that row. The Simple style gets bmw-apps' line. The card's paint key holds an estimate only while it is shown |
| **Average electric consumption** falls back to this trip's own, marked **TRIP EST** on the gauge | Included; the label is fitted to our gauge's narrower margin. The Simple style has the same fallback without the mark, as in bmw-apps |
| **Gauge scales** for kWh/100mi, Wh/km and km/kWh | Included |
| Simple card labels per drive (AVG. EV, INSTANT EV, EV REGEN) | Not taken: our Simple style says AVERAGE and CURRENT, and the unit tells them apart |
| **ResetLogic** store and reconciliation (`_reconcileResetLogic`) | Already here, demand-driven. Taken from theirs: several `bcData2` rows count as a table to match, a ResetLogic2 average stands in when the table lacks the selected period, and a message without averages is not stored as one |
| `sleepingEarly` in `main.js` | Already here as `sleeping`. It reads `carLocked` and `huPowerOff`, so `_setHuPowerOff()` also ends it when a stuck state is cleared (tested) |
| Polish status texts of the Efficiency card | Theirs replace ours (native speaker) |
| Yanosik: unmarked-police alerts end after 15 s | Dropped with Yanosik |
| Version numbers, `texts.pl` store blocks, `package-lock.json` | Not taken, as before. The native pins didn't change |

### Decisions for bmw-apps v0.10.1

Chosen by the owner of this fork on 2026-12-31. Keep them in later merges unless they say otherwise.

- **Menu:** Studio is the first screen, in English, and follows **Display language**. The list menu stays reachable from its System page.
- **Yanosik is removed** (v0.9.40 had it, off by default): the feature, its settings, its HUD alerts, the native reader and its bench. `main.js` clears its saved settings (`REMOVED_SETTINGS`). `fast-check` and `package-lock.json` went with it, since only its tests used them. Tests in `test/run_tests.js` and `test/ported_features_test.js` fail if it returns. Waze turn cards stay on by default.
- **BC pages:** the cycle stays Efficiency, Media, Vehicle health, Off. bmw-apps' plain-text consumption is a style of the Efficiency card (`efficiencyWidgetStyle: simple`), and its gauge colours are `tripArcTheme`. Its spring-animated bar stays out.
- **BMW route:** as upstream does, the phone's map steps aside while BMW navigation guides.
- **Map colours stay dark:** bmw-apps' code that writes `carplay-view.json` with `colours: 'auto'` is not here.
- **Maps on cluster stays optional:** bmw-apps' app requires `robertn_waze_cluster`; ours doesn't.
- **Log export** (`cockpit_logs.js`, a root service started on demand): kept, with its web page in English.

### FullView startup fix

New in v0.9.32. Hyperionism has this bug; bmw-apps fixed it the same way in their v0.9.32.

- **The bug:**
  - cluster-render keeps a host from layers live only while the hosting client has a visible layer over the host rect (`host_eligibility()` in `compositor.cpp`, PROTOCOL.md "Hosting from layers").
  - Cockpit+'s only default layers inside its rect (`144,76 1632x540`) are the right widget and the speed readout.
  - With the right widget blank, the host waits, and the speed readout on Auto stays hidden until the hosted map is live. Neither ever starts, so the map stays on waze-on-cluster's stock `0x100` slot until something else (an alert) draws there.
- **The fix:** `overlay_renderer.js` adds `host_anchor`, a transparent 16x16 panel layer in the middle of the rect. It is shown in `fullview_dials` and, since v0.9.38, in `comfort_wings` (`isWideMapMode()`).
  - z 10 since v0.9.38 (z 1 before): just below our lowest panel layers (z 11). cluster-render draws the hosted map just under the anchor, over other clients' lower layers, so z 1 would have put the map under any other app's panel layer with z 1 to 10.
- **bmw-apps v0.9.32** has the same layer under the same name, at z 11 and y 352. The merge kept ours: one `HOST_ANCHOR_RECT`/`HOST_ANCHOR_Z` (two `const` declarations are a syntax error), and bmw-apps' test (`testWideMapHostAnchor` in `test/fullview_companion_test.js`) now expects ours.
- **Tests:** a new test in `test/run_tests.js` drives the renderer against a fake cluster-render that applies the real eligibility rule. The older FullView tests answer every `host` with `live`, so they could not catch this.
- **When merging from bmw-apps:** keep our `host_anchor` constants and the test.

### Media cover fix

New in v0.9.34, extended in v0.9.35. bmw-apps and Hyperionism both have these bugs.

- **The bugs:**
  - With Android Auto, the art comes from the cover file named in AA's metadata (`albumArtPath`). The HMI often reports the same track change more than 1.2 s later. That marked the art as still pending, and the HMI's empty `coverArt` then cleared it 5 s later. Nothing read the file again, so the media card showed the placeholder until the next track.
  - Media and radio art shared one slot. A station picture the tuner sent in the background replaced the media art, which the media card then hid as radio art.
- **The fix,** all in `media_tracker.js`:
  - The tracker counts track changes (`_trackGen`). Art that the playing player supplied for the track the HMI now reports is not marked pending by that late report (`_playerArtMatchesHmi()`), and a player's art is used only while `_canMpOwnCover()` holds.
  - A cover file read that finishes after the player moved to another track is dropped. When the player moves to a track without a cover file, its previous art is cleared after the usual 5 s grace.
  - The cover retries also read the playing player's cover file again, not only the HMI's `coverArt`.
  - Radio pictures have their own slot (`radioCover`) and show only for the station they were sent for (`sameRadioStation()`).
- **v0.9.35:** Hyperionism v0.9.29 reads art sent inside a MediaPlayer's own metadata (`COVER_ART`, key 18). That art gets the same protection: `coverKey` (a hash of the bytes) stands in for the cover file's path, and it is decoded synchronously, so a late decode cannot cancel a pending clear.
- **v0.9.40:** the HMI and the MediaPlayer each announce every song, and the second announcement marked art that had already come as pending. The tracker now remembers the last announced song (`_song`, `_songBy`) and the song the art was awaited for (`_coverSong`), and ignores a second source naming that same song. After a quick skip the art still belongs to the previous song, so the second announcement marks it pending as before. Test: "Media art survives a second source announcing the same song, but not a quick skip".
- **Tests:** test 36b in `test/run_tests.js` covers each case with real cover files, and case 6 the art inside the metadata.
- **When merging from bmw-apps or porting from Hyperionism:** keep these changes and the test.

### Widget uploads in bands

`OverlayRenderer._upload()` sends a layer's changes as up to 4 rects (`changedRects()`), where Hyperionism's `changes()`, which bmw-apps keeps, sent one box around all of them. Every byte comes out of the upload budget the hosted map shares, and on the 536x520 Efficiency card that box took in the value, the gauge bar and the bottom row: 58-125 KB for a typical change while driving, up to 555 KB, every second or two. Now each band of 16 rows gets its own box, neighbours merge when that costs at most a quarter more pixels (a line of text stays one rect), and the cheapest pairs merge down to 4: the same changes take 14-15 KB.

- At most 4 rects, because cluster-render keeps at most 16 rects pending per image (`kMaxRects`, `layer.h`) while its write waits for budget, and then writes the whole image; `cluster_render_client.js` does the same (`MAX_DIRTY`) while its socket is busy. A layer that changes faster than its writes go (the media title marquee) would otherwise reach that limit sooner than with one rect.
- A change of more than 72 % of the layer still goes whole, as before.
- **When merging:** keep `changedRects()` and its test ("Widget uploads send each changed band") if upstream touches `changes()` or `_upload()`.

### CPU and FullView FPS optimizations

Added after live MGU profiling on an iDrive 7 BEV (4-core Apollo Lake @ 1.61 GHz), where `cluster-render`, `waze-on-cluster` and `id7_cockpit_plus` together pinned total MGU CPU at 90–97% and FullView (`1632x540`) saturated the 5500 KB/s link at 9–11 FPS. Keeps FullView's full `1632x540` geometry and 3.02:1 aspect ratio intact:

- **`overlay_renderer.js`:** added `_renderedKey` change-detection caches to all remaining uncached layers (`host_anchor`, `below_speed`, `cabin_temp`, `brake_rail`, `corner_left`, `corner_right`, `hv_soc_gauge`, `hud_main`, `hud_headway`, `map_speed`, `map_left`, `map_right`), and moved `_upload()` inside dirty checks for every cached layer so unchanged ticks skip both canvas painting and `changedRects()` buffer scans.
- **`signals.js`:**
  - upgraded `_setDynSub()` with field-set signatures (`sig`) and proper `pollTimer` teardown (fixing leaked `setInterval` timers on stop/teardown);
  - moved high-rate SOME/IP feeds into `syncDemand()` (`AcceleratorPedal`, `VehicleStabilizationManagement`, `CDS2`, `CDS`, `FES`, `Efficiencytainment2`, `BasicDataSet`, `MDrive`, `KombiIF` BC fields, `TPMS`, `Light`, `LSCDataSink`), subscribing only to the fields needed for the current settings and powertrain (e.g. BEV skips 10–20 Hz `statusPowerRelativHybrid` when HV kW is unused and disables `MDrive`);
  - split fast 420 ms SME kW polling (`hvPowerUds`) from slow SoC/temp (`hvUds`), skipped ICE/PHEV-only UDS (`gbxUds`, `v12Uds`, `iatUds`, `fuelUds`) on BEV, gated startup UDS priming on demand, slowed `_scanIpc()` to 2000 ms when live power/brake aren't used, and wrote `{ power: false, soc: true }` to `/tmp/mgu-edrive-wanted.json` when HV kW is unused (re-enabling automatically on plug-in charging).
- **`main.js` & `nav_tracker.js`:** replaced the fixed 250 ms `setInterval` with an adaptive `tickIntervalMs()` (`1000 ms` when paused or only slow static badges are active, `250 ms` whenever any fast widget/menu/DIAG/charging/demo is active, waking immediately on setting/demand changes), and replaced the per-tick 25-field `JSON.stringify()` diag signature in `nav_tracker.js` with a flat pipe-delimited string.
- **`native/fullview-patch.js` (`patchClusterRenderPerf` & `patchWazePerf`):** see [Native component update](#native-component-update) and [How a release builds them](#how-a-release-builds-them).
- **Tests:** regression coverage in `test/run_tests.js` ("Option 1 CPU optimizations: widget _renderedKey caches skip unchanged repaints/uploads & BEV minimal config gates high-rate SOME/IP + DME/EGS UDS") and `test/fullview_companion_test.js` (`testFullviewUpstreamPatcherAndExtraCatalog`).
- **When merging from bmw-apps or porting from Hyperionism:** keep the `_renderedKey` upload guards, demand-gated SOME/IP/UDS teardown, adaptive tick timer, and `patchClusterRenderPerf`/`patchWazePerf`.

### bmw-apps v0.9.33 and v0.9.34 here

Merged in v0.9.40 (2026-12-24).

| bmw-apps change | Status here |
| --- | --- |
| **Yanosik alerts** (iPhone): `yanosik_tracker.js`, `yanosik_format.js`, `yanosik_catalog.js`, the C++ `YanosikReader`, the cluster bar and HUD text, the position targets `yanosik_bar` and `hud_yanosik`, the `DIAG_YANOSIK` row, the simulator panel and fixtures | **Removed in v0.11.0** (your choice, 2026-12-31). In v0.9.40 it was included, off by default. bmw-apps turns it on and Waze off, with `reset` 1. Differences: <ul><li>`reconcileVisionSettings()` treats a missing `wazeTurnEta` as on and a missing `yanosikAlerts` as off.</li><li>The demand flag `yanosik` in `syncDemand()`: the tracker reads its file only while the setting is on and the bar or HUD text can show. Off, `snapshot()` returns at once. `diagnostics()` runs only for the diagnostics screen, and the log signature isn't built with `JSON.stringify` on every tick.</li><li>The native reader runs its OCR on the screen-grab thread, like the Waze reader (`WazeScreenGrab::take_yanosik`).</li></ul> |
| **`/dev/shm/cockpit-vision-mode`** (`vision_settings.js`): one file, rewritten every 2 s, tells the extractor which reader to run; older than 10 s means off | Included. It **replaces our `/dev/shm/cockpit-waze-nav`** (v0.9.37). The same demand rules now give `off` (the gates `wazeShown` and `yanosikRelevant` in `effectiveVisionMode()`). `off` is written once, without the 2 s refresh |
| **`always_packed`** for the hosted map: `cockpit-fullview` and `patchd.js` (`cockpitEnsureFullviewFeatures`) set `hosted_vpp_scale` and `always_packed` in `features.conf`, and the main menu warns when they are missing (`inspectWazeFeaturesConfig()`) | Included (your choice, 2026-12-24), so the map stays slightly soft at a standstill too. Until v0.9.39 this fork relied on `pan_blocks 1` alone, which brought the exact picture back at a stop. `pan_blocks 1` and `upload_burst_ms 100` stay for cars without that `features.conf` |
| **CarPlay map colours set to Auto** (`carplay-view.json`, `configureCarplayView()` and the `patch.sock` message in `cockpit-fullview`) | Not taken (your choice, 2026-12-24): upstream's default, Dark, stays. `cockpit-fullview` is 1.1.3 without that code, and the `patchd.js` bootstrap doesn't look for `carplay-view.json` |
| **Comfort Wings gauge type** (`comfortWingsGaugeType`, `mask_mode` 4, `host_mask_wings` 3), 75 px fade | Included as is |
| **Mask on indexed map blocks** (`mask_block_shader(bool indexed)`) | Included. It replaces our guard that left a dictionary layer unmasked |
| **Trip distance above 65,535 km** (`resolveTripDistKm()`, `kombiWayPassedRaw`, the long-term distances of `decodeResetLogicData()`) | Included, fed from our `applyResetLogic`. ResetLogic's own distance still comes first. Ours in addition: when the trip mode changes, the previous period's figures are dropped |
| **Gear size on the map's bottom bar** fixed at 38, gear font setting greyed where it has no effect | Included, with our adjustable red thresholds on the same call |
| `robertn_waze_cluster` in `requires` | Not taken: it stays optional |
| **Catalog order** (`sortComponentsForInstall`), `requires` on the tool, `fast-check` as a test dependency (`npm ci` in CI) | Included, except `fast-check`, dropped in v0.11.0 with the Yanosik tests |
| `efficiencyWidgetStyle` default OEM, Polish store texts, `mgu-render` 0.8.2 | Not applicable or dropped, as before |

### bmw-apps v0.9.32 here

Merged in v0.9.38 (2026-12-18). bmw-apps v0.9.32 also ported Hyperionism v0.9.29's changes, in its own way, so a large part of it was already here.

| bmw-apps v0.9.32 change | Status here |
| --- | --- |
| **Comfort Wings map mode** (`mapHostMode` `comfort_wings`, `comfortWingsViewport()`, `isWideMapMode()`): the map in a curved aperture between the Comfort layout's panels, with a pocket for the stock speed. Needs cluster-render's `mask_mode` 3 shader (`COMFORT_WINGS_MASK_GLSL` in `fullview-patch.js`) and the hello key `host_mask_wings` (2), which the vendored `cluster_render_client.js` now reads | Included as is. `cluster-render` goes to 2.9.13. The Comfort Wings shader edits have markers in `check-markers.sh` |
| **Re-host guard** (`WIDE_MAP_REHOST_GUARD_MS`): after a stock pop-up or our own yield turns FullView/Comfort Wings off, the map stays on its own slot for 5 s | Included as is |
| **Coolant only** for the bottom-right indicator (`cornerRightDisplay` `coolant`) | Included, with our adjustable red threshold (`th.coolantWarnC`) instead of their fixed 108 °C |
| **HUD headway offsets** (`hudHeadwayNudgeX`/`Y`, the `hud_headway` position target) | Included. The labels are English ("Lead-car headway (HUD)" already had their Polish in `pl.json`). Their change of the **Adjust HUD position** button to open `hud_headway` is not taken (your choice, 2026-12-18): it still opens `hud_all` |
| **Efficiency widget:** Trip and Fuel pages kept, with a fuel card style setting `efficiencyWidgetStyle` (Simple, the default with `reset` 2, or OEM). OEM is Hyperionism's curved gauge moved down 28 px, without its bottom row, grey for petrol-only cars, plus a spring-animated bar (`_stepEffBar`, `renderEffBarFast`, a 40 ms timer in `main.js`) | Not taken (your choice, 2026-12-18): this fork keeps its Efficiency card (since v0.9.35). Only the PHEV tag is ported: a plug-in hybrid on fuel reads **HYBRID DRIVE** instead of GAS ENGINE. The spring bar would repaint the 536x520 right widget at 25 fps while the bar moves, most of the time while driving, taking upload room from the map. The Simple card's tests and `isFuelCardCharging`/`drawEffBatteryIcon` are not taken |
| **Media and Android Auto fixes, album line** (`media_tracker.js`), **sleep guard** (`condition.js`, `diag.js`, `readonly-diag.js`), **ResetLogic/ConsumptionHistory3 reads** (`signals.js`), `statusConsumptionAverageElectricVehicle`, `vehicleConditionNoCrc` | Already here from Hyperionism v0.9.29 (v0.9.35). The kit files are identical. `media_tracker.js` and `signals.js` keep ours, which also has the [media cover fix](#media-cover-fix) and the demand-driven ResetLogic; two cleanly merged duplicates were left out (a second `statusConsumptionAverageElectricVehicle` handler, which would have replaced ours, and a `_hmiEmptyTimer` clear in `_cancelCoverTimers()`, which would cancel a pending disconnect clear). Their `_instances: "1"` lines are left out too: `build.py` defaults to `1` |
| **Polish** for the Efficiency card's tags | Theirs replaces ours (native speaker): GAS ENGINE → CHWILOWE, EV DRIVE → JAZDA ELEKTRYCZNA. COASTING keeps our TOCZENIE, since our card also shows "COASTING - FUEL CUT" (dropped in theirs) and ŻEGLOWANIE is our SAILING. The merge had left these keys twice in `pl.json` |
| Host anchor (FullView startup) | See [FullView startup fix](#fullview-startup-fix) |
| `cluster-render` 2.9.11 (their number for the Comfort Wings shader, still upstream 0.9.4) | Here newer (see [Native component update](#native-component-update)) |
| README example photos (FullView, Comfort Wings) | Included in `README.md`, with English captions |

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

- Version 0.9.31 and up (now 0.11.2) in `app.json`, `package.json` and `mgu-repo.json`. MGU Store sees an update over bmw-apps 0.10.2 and Hyperionism 0.10.12.
- The repository link (`repoLink` in `app.json`, the default repo in `release/build_catalog.js`, the README install source) points to `beele/cockpit-plus`.
- The turn card distance setting marks its real default ("Always show while routing") instead of "350 m before turn". bmw-apps has the same wrong marker.
- **Tests:**
  - They expect an English menu and restore the original checks for the Chinese iDrive string bundles.
  - A check in `test/run_tests.js` fails if Polish characters appear in `app.json` menu text, and another if a v0.9.35 label or card text has no Polish.
  - The BC page tests follow the v0.9.35 cycle: Efficiency, Media, Vehicle health, Off.

### Native component update

bmw-apps v0.10.2 builds from an older upstream commit. This fork is on the latest one (details in [Last port](#last-port-2026-12-31)):

| | bmw-apps v0.10.2 | Hyperionism v0.10.12 | Here |
| --- | --- | --- | --- |
| `idrive-apps` pin | `f475a8e` | `2cafdd6` | `2439f15` |
| `mgu-store` pin | `d995200` | (dropped) | (dropped in v0.9.35) |
| `cluster-render` | 2.10.0 (upstream 0.10.0, + Comfort Wings) | 2.9.14 (upstream 0.9.7) | 2.12.1 (upstream 0.11.8, + Comfort Wings, `upload_burst_ms` 100, wide dictionary & 2-thread packing) |
| `waze-on-cluster` | 2.18.5 (upstream 0.18.5) | 2.9.19 (upstream 0.16.6) | 2.22.1 (upstream 0.21.8, + 20 fps pacing, wakeup batching & ID7 off poll fix) |
| `robertn_waze_cluster` | 0.10.2 (upstream 0.10.1) | 0.7.1 (upstream's number) | 0.12.0 (upstream 0.11.7) |
| `mgu-render` | 0.8.2 | not published | not published (Robert's own source has it) |

`native/fullview-patch.js` differs from bmw-apps' in ways that still work on their older commits:

- The `Makefile` snippets it looks for are the parts that waze-on-cluster 0.15 and 0.16 have in common.
- The Waze extractor stands down only for the car's SOME/IP route box, not for the phone's own guidance that 0.16 reads.
- `waze-on-cluster.conf` quality/pacing defaults are tuned for the 4-core MGU: `tex_level_bits 2`, `dirty_threshold 8`, `dirty_settle_ms 1000`, `target_fps 20` and `picture_fps 20` (bmw-apps sets `tex_level_bits 0`, `dirty_threshold 4`, `dirty_settle_ms 250`, `target_fps 30`, `picture_fps 30`). Capping at 20 fps eliminates wasted decoder/packer work beyond the cluster link budget while matching the 20–25 fps FullView ceiling.
- **`cluster-render` wide dictionary compression & 2-thread packing (`patchClusterRenderPerf`):**
  - Upstream's `MapUpload` dictionary compression (`src/map_upload.{h,cpp}`) was hardcoded to `1088x480` and disabled when `always_packed = 1`. Our patch generalizes `MapUpload(w, h)` to any supported resolution (`1088x480`, FullView `1632x540`, Comfort Wings `896x496`, `1632x720`), zero-padding tail index bytes when `(h/4) % 4 != 0`, and adds `kWideMapLookup` / `wide_map_block_shader()` / `wide_edge_block_shader()` (using `u_size`, zero extra uniforms) while updating `mask_block_shader(true)` to use `kWideMapLookup`. `1088x480` stays on upstream's untouched `crk::map_block_shader()` and `kit/block_pack.cpp` / `kit/yuv_atlas.cpp` stay byte-for-byte untouched for upstream `TraceGpu` golden hash parity.
  - Enables `MapUpload` dictionary compression for `always_packed && map_updates` (2 packed banks; whole/large/indexed frames go through `stage_blocks()`, small direct updates stay in-place via `write_packed()`), reducing FullView `1632x540` moving-map uploads from 440 KB/frame to ~176 KB/frame (40%) so the 5500 KB/s link sustains ~20–25 FPS instead of saturating at 9–11 FPS.
  - Lowers `kPackThreads` from `3` to `2` (leaving 2 cores free for `waze-on-cluster` and BMW HMI on the 4-core MGU) and adds a 2-thread run-aware `PartialPackPool` inside `src/video_layer.cpp` for `write_packed()`.
- **`waze-on-cluster` wakeup batching & ID7 off-state poll fix (`patchWazePerf`):**
  - `PacketQueue::push()` (`src/packet_queue.h`) notifies the decode thread only on the empty→non-empty (`count_ == 1`) transition, cutting ~90% of `futex` wakes under AVB/UDP bursts.
  - `main.cpp` fixes the active poll condition from `(fs.state != "idle" && !(id8 && fs.state == "off"))` to `(fs.state != "idle" && fs.state != "off")` so iDrive 7 slows polling to 1000 ms (instead of 250 ms) when both cluster and HUD maps are disabled.
- Since v0.9.40 `always_packed` (from `features.conf`) sends the hosted map as blocks all the time, so the next two settings matter only where it is off. `pan_blocks` is back at upstream's `1` (since v0.9.37; bmw-apps sets `0`, as v0.9.35 and v0.9.36 did here). With `0`, every update of the hosted 1632x540 map is an exact picture of about 1.32 MB, and cluster-render paces all cluster writes to 5500 KB/s (2000 KB/s at its floor), so a moving FullView map managed about 4 updates a second, and the map updated visibly slowly in the car. With `1`, an update the budget can't carry exact goes as 4x4 blocks (about 0.44 MB), and the exact picture comes back a quarter second after the map stops: about three times the update rate while the map moves, just as sharp when it is still.
- `cluster-render.conf`'s `upload_burst_ms` is `100` (upstream and bmw-apps: `250`). The upload budget holds at most this long of its rate. At 5500 KB/s, 250 ms (1.4 MB) fits an exact 1632x540 picture (1.32 MB), and cluster-render's video layer sends one instead of blocks whenever the budget has that much left (`pack_now()` in `video_layer.cpp`). While driving, the phone sends fewer new frames than the budget can carry as blocks, so the budget filled up every 1-2 s, and each exact picture held the link for about 240 ms with the blocks queued behind it: the moving map paused every second or two. 100 ms (563 KB) is below an exact picture of every host (FullView 1.32 MB, Comfort Wings 667 KB, the stock 1088x480 slot 783 KB), so a moving map stays packed, and the exact picture comes back in strips of at most 563 KB once it stops. A write never waits for a full burst, only for the budget to be above 0, so the average rate is unchanged; the most sent back to back drops from 1.4 MB to 563 KB.
- The extractor stands down while Cockpit+ shows none of its readings (since v0.9.37). Since v0.9.40 through bmw-apps' `/dev/shm/cockpit-vision-mode`: Cockpit+ writes `off` when "Waze turn cards & ETA" is off, or when nothing on the cluster or HUD can show them. The extractor checks the file every 500 ms: no centre-screen grab, no OCR, no route tracing while it is off.
- The Waze extractor reads the turn card and ETA pill (the OCR) on its screen-grab thread (`WazeScreenGrab::set_reader`, `take_readings`) instead of in waze-on-cluster's map loop, so the loop that hands map frames to cluster-render no longer waits for it four times a second. bmw-apps reads them in `WazeNavExtractor::tick()`. The 2-frame agreement, hold and route checks are unchanged and still run in `tick()`.
- The Comfort Wings masks (`mask_mode` 3 and 4) are the same in both.
- From Hyperionism v0.9.29: a saved CarPlay patch with upstream's own 1632x720 safe area (`12x552+801+108`, `safe_area.js`'s map-alone default scaled 1.5x) is moved to Cockpit+'s `560x500+536+110`, like the 1088x480 default before it.

The release workflow takes the package versions in its release notes from `COCKPIT_PACKAGE_VERSIONS` instead of fixed numbers. It no longer clones `mgu-store` or builds `mgu-render`; bmw-apps still does, as an optional component.

### Merging new bmw-apps releases

- **Polish labels:** new or changed labels in `app.json` arrive in Polish, and the test suite fails on them. Translate each one to English and add the Polish text to `pl.json` under the English key.
- **Store texts:** bmw-apps adds a `texts.pl` block to `mgu-repo.json` and `release/build_catalog.js` each release. Drop it and update the English `description` instead.
- **Version numbers:** always release a version higher than both bmw-apps' and ours.
- **Docs:** the README and release notes arrive in Polish. Translate them into `README.md` and `CHANGELOG.md`.
- **Native components:** if bmw-apps changes `UPSTREAM_PINS` or `COCKPIT_PACKAGE_VERSIONS`, keep the newer pin and, for each component, a version higher than both. Keep the changes to `fullview-patch.js` listed above.
- **mgu-render:** bmw-apps still pins `mgu-store` and builds `mgu-render` (`mguStoreCommit`, `mguRenderVersion`, `patchMguStore`, the release workflow's mgu-store steps). Drop those parts of a merge: this fork doesn't publish it since v0.9.35.
- **Yanosik:** drop every part of it (see [Decisions for bmw-apps v0.10.1](#decisions-for-bmw-apps-v0101)). bmw-apps tests `wazeTurnEta === true`; here it is `wazeTurnEta !== false`, in `vision_settings.js`, `nav_tracker.js`, `overlay_renderer.js` and `main.js`.
- **BC pages:** bmw-apps' Trip and Fuel pages (`_paintRightTripSimple`, `_paintRightFuel`, `tripModeLabelKey`, the `odoFontSize` setting), their Tire pressure page and their media card's look (`_paintRightMedia`) are replaced here. Since v0.9.32 their OEM fuel card is Hyperionism's gauge under the same name as ours (`_paintRightTrip`, `_smoothTripEfficiency`), so its hunks conflict with our Efficiency card: keep ours. Changes bmw-apps makes to them don't apply; port only what fixes something the Efficiency or Vehicle health card also has.
- **Code both forks ported from Hyperionism** (media, sleep guard, ResetLogic): bmw-apps' copy lands next to ours. Besides the conflicts, look for clean merges that add a function, a `const` or an object key a second time, and for duplicate keys in `pl.json` and `app.json`: v0.9.32 left a duplicate `HOST_ANCHOR_RECT`, `paintWingContrastBackdrop`, a `statusConsumptionAverageElectricVehicle` handler and five `pl.json` keys.
- **ResetLogic:** bmw-apps watches ResetLogic3/2/1 all the time for its trip mode. Here those subscriptions are demand-driven (only while the Efficiency page is on), in `syncDemand()`, and one handler (`receiveResetLogic`) feeds both decoders. Keep that if bmw-apps changes its decoder.

## Compared with Hyperionism/idrive7-cockpit-plus (this is the original repo where bmw-apps/cockpit-plus-pl is forked from)

The two repositories share history up to v0.9.24 (`366ab0f`). Hyperionism's later commits (v0.9.26 `acdd9e6`, v0.9.29 `8459ae5`) are not in this repository's history:

- bmw-apps re-implemented v0.9.26 (see below), and took over much of v0.10.6 in its v0.10.1.
- This fork ported the fixes and general features of v0.10.12 in v0.11.0 ([below](#hyperionism-v01012-here)).
- This fork ported v0.9.29 by hand in v0.9.35: a three-way merge of each file with v0.9.26 as the base, then a review of each change (see below).

Port later Hyperionism releases the same way:

```sh
git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main
git diff 9d4670e FETCH_HEAD --stat
git merge-file -p <our file> <(git show 9d4670e:<file>) <(git show FETCH_HEAD:<file>)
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
| `idrive-apps` upgrade (`115018d`, packages 2.9.11 / 2.9.8 / 0.7.1), `always_packed` mask rewrite in `patchHostVideoMask` | Here newer (`1c96bd5` since v0.9.40). Their mask rewrite is equivalent to bmw-apps' (since v0.9.28), which is kept: `mask_effects()` compiles the block mask only after the atlas mask, and `always_packed` implies `pan_blocks` |
| `12x552+801+108` safe-area migration | Included |
| Dropped `mgu-render` and the `--mgu-store` patch option | Followed in v0.9.35 (your choice, 2026-12-13). Their release notes say only "removed redundant dependencies". What we found: <ul><li>Cockpit+ doesn't use it: no `requires`, no code. The kit's GPU screen path could use it, but Cockpit+'s screens are all iDrive menus.</li><li>Robert publishes it himself from `robertnisipeanu/mgu-store`, one of the sources MGU Store comes with, as a release (`mgu-render@0.6.34`).</li><li>In his `release/release.js` it is one of the `GATED` components (with the Store, Updater and Deploy): published only after a passing `release-check`, because it "draws an app's picture". Our copy was built from his release commit but outside that gate, under the same version number.</li></ul> Cars that installed it from this source keep it, with updates from Robert's source |
| Rust toolchain step in `release.yml` | Not needed: GitHub's runner has rustup, which installs the pinned toolchain (`rust-toolchain.toml`) by itself; the v0.9.34 release ran upstream's Rust tests |
| `scripts/configure-waze-pods.sh` removed | Followed: it writes `waze-on-cluster.local.conf`, which the open-source waze-on-cluster doesn't read |
| **Auto display language** (`HMIContext.currentDisplayLanguage`, `mgu.js`/`i18n.js` detection, `reportSystemLanguage`) | Not included: English or Polski, no Auto (bmw-apps removed it) |
| Tracked `__pycache__` files and `locales/zh-CN.tsv` removed | Not followed (no effect on the app) |
| Tests | Ported: sleep guard, Efficiency, Vehicle health and thresholds, media pause/disconnect/AA. Their media-colour test is rewritten for our media card; their language-detection test is replaced by a Polish coverage test |

### Hyperionism v0.10.12 here

Ported in v0.11.0, by a three-way merge of each file with v0.9.29 as the base, then a review of each change.

Taken over:

- `signals.js`: validity flags for engine speed and temperatures, sleep handling, ResetLogic2, which data source an average came from, and drive modes from BMW's own codes. Ours stay: the distance unwrap, the trip mode label and the demand-driven subscriptions.
- `efficiency.js`, `vehicle_profile.js`, `units.js`: net electric average, regeneration (`evIsRegen`), detection of electric cars and plug-in hybrids, six electric consumption units.
- `media_tracker.js`: `_isStreamingDurationDrift()` and `shedInactiveCaches()` as they are. Late covers and sleep are written for this fork (`_scheduleLateCoverCheck()`, `setVehicleSleeping()`), because our media tracker keeps radio support and our own cover rules.
- `main.js`: the memory pressure listener, without its scan of other apps' processes.
- Pauses per drive mode. Unlike Hyperionism, **Pause in Sport mode** always covers Sport+, so no setting needs migrating.
- The start page of the right widget. The default is the first page of the cycle; Hyperionism's is the last page used.

Changed since:

- `signals.js`: the head-unit-off state (`huPowerOff`) also ends when a speed above 5 km/h arrives and the car is not locked, and a sleep state is ignored while a fresh speed says the car drives (`_setHuPowerOff()`). Hyperionism re-evaluates it only at the next power event, so a state that arrived at the wrong moment left the cluster and HUD empty.

Left out:

- reading Amap and Baidu lanes and junctions from the screen (`cockpit-cid-vision`), lane injection and the native cover decoder that belongs to it;
- the live HUD map with its colour filter: it needs Hyperionism's own native patch;
- M cluster adaptation and the four M geometries. Hyperionism lists open alignment problems with it;
- the GPU layers for the right widget, Chinese road signs and place names, donation links.

Its two native fixes (display replies paired by session, and signals blocked before the log thread starts) are in upstream's own `cluster-render` 0.11.8.

### Added since v0.9.24

Details are in `CHANGELOG.md` (v0.9.25–v0.11.2).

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
  - A fourth map mode, Comfort Wings (bmw-apps v0.9.32).
  - A font size setting for the D1–D8 gear display.
  - New options for the corner indicators: engine oil temp, coolant only (both corners since v0.9.38), engine oil only.
  - Adjustable red warning temperatures for oil, coolant and gearbox.
  - The speed readout holds its number until speed is 0.3 km/h past the rounding point (`SpeedDisplayFilter`, bmw-apps v0.9.31).
  - Fixed map centering, and fixed corner clipping in `always_packed` mode (`cluster-render` patch).
- **Sleep guard** in the kit's diagnostics (Hyperionism v0.9.29).
- **Native components:**
  - Rebuilt from a newer `robertnisipeanu/idrive-apps` commit: `2439f15` here, `2cafdd6` in Hyperionism.
  - Published as `cluster-render` 2.12.1, `waze-on-cluster` 2.22.1 and `robertn_waze_cluster` 0.12.0. Hyperionism has `cluster-render` 2.9.14 and `waze-on-cluster` 2.9.19.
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

1. Clones `idrive-apps` at `UPSTREAM_PINS.idriveAppsCommit` in `native/fullview-patch.js`, now `2439f15`. (Up to v0.9.34 it also cloned `robertnisipeanu/mgu-store` to build `mgu-render`.)
2. Runs `node native/fullview-patch.js --idrive-apps <dir>`. The script edits upstream files by exact search and replace, and stops with an error if a snippet it looks for is missing:
   - **cluster-render:** raises the map texture limit to 1632x720, adds the bezel and dial mask to the video shaders (`mask_mode` 3 and 4, `host_mask_wings` 3 in the hello), generalizes `MapUpload` dictionary compression + `kWideMapLookup` shaders to `1632x540`/`896x496`/`1632x720` (including `always_packed && map_updates`), lowers `kPackThreads` to 2 with a 2-thread run-aware `PartialPackPool` for `write_packed()`, and sets `upload_burst_ms` 100 in `cluster-render.conf` (see [Native component update](#native-component-update)).
   - **waze-on-cluster:**
     - Sets `tex_size`, `idle_ms` and `stall_ms` in `waze-on-cluster.conf`, our MGU-tuned pacing settings (`tex_level_bits 2`, `dirty_threshold 8`, `dirty_settle_ms 1000`, `target_fps 20`, `picture_fps 20`), and `pan_blocks 1` (upstream's default, since v0.9.37; bmw-apps sets 0).
     - Batches `PacketQueue::push()` wakeups on 0→1 transitions (`src/packet_queue.h`) and fixes iDrive 7 off-state polling to 1000 ms (`src/main.cpp`).
     - Patches the native map zoom, the CarPlay screen size in mm, the resolution and safe-area arguments in `patchd.js`, and map-only ShowUI in `carplay_locate.js`. `patchd.js` also runs `cockpit-fullview` once when `features.conf` lacks the map settings.
     - Copies the Waze extractor from `native/waze_nav/` and adds it to `Makefile`, `keys.cpp` and `main.cpp`.
     - Stops the extractor while the car's SOME/IP route box guides (`someip_guided`), but not for the phone's own guidance from the 0.16 guidance hook (`guidance.on_hook()`).
   - **robertn_waze_cluster:** shows the 1632x720 resolution and safe area as "Patched" instead of "Update needed".
3. Runs upstream's `make test` for `cluster-render` and `waze-on-cluster`, then upstream's `release/release.js build`, which builds all three in Docker.
4. `release/build_catalog.js --extra-catalog` copies the built `.tgz` files into `dist/` and adds them to this repository's catalog.

Each component is published with a version from `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`, so MGU Store sees it as newer than the packages of older forks:

| Component | Upstream version at the pin | Published as |
| --- | --- | --- |
| `cluster-render` | 0.11.8 | 2.12.1 |
| `waze-on-cluster` | 0.21.8 | 2.22.1 |
| `robertn_waze_cluster` | 0.11.7 | 0.12.0 (above upstream's number, which Hyperionism publishes) |

### How Cockpit+ uses them

- **cluster-render:** `overlay_renderer.js` draws the cluster and HUD layers over its socket with `cluster_render_client.js`. That client is Robert Nisipeanu's MPL-2.0 file, taken from the vendored `redline` app through `vendorFiles` in `app.json`. The app also reads `/run/cluster-render/status.txt`, and the `.conf` files and fonts in `/var/opt/cluster-render`.
- **waze-on-cluster:** only through files. `nav_tracker.js` and `overlay_renderer.js` read `/run/waze-on-cluster/status.json`. `waze_nav.js` reads `/run/waze-on-cluster/waze_nav.json`, which the patched-in Waze extractor writes. In the other direction, `overlay_renderer.js` writes the native map zoom to `/dev/shm/cockpit-native-zoom`, and `vision_settings.js` writes whether the reader runs to `/dev/shm/cockpit-vision-mode` and whether the phone map may use the HUD to `/dev/shm/cockpit-hud-map` (all `/tmp/...` where there is no `/dev/shm`).
- **robertn_waze_cluster:** the app does not use it. It is the optional "Maps on cluster" app.
- **cockpit-fullview** (`tools/cockpit-fullview`): edits the `.local.conf` files of `cluster-render` and `waze-on-cluster` and waze-on-cluster's `features.conf`, and restores them when it is deactivated.
- `requires` in `app.json` and `mgu-repo.json` names `cluster-render` 2.12.1, `waze-on-cluster` 2.22.1 and `cockpit-fullview` 1.2.27.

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
6. **Update `cluster_render_client.js` if you need newer client features.** The copy in `vendor/cauliflowermossgrape-idrive7-apps/apps/redline/` is older than upstream's `native/cluster-render/js/cluster_render_client.js`. 95 lines differ, even at the pinned commit. One piece of upstream's is ported: the `quarantine` event of cluster-render's loss guard, which `_syncDrawBlock()` in `overlay_renderer.js` needs to tell why nothing is drawn. Neither bmw-apps nor Hyperionism handles it.

Changes that bmw-apps makes to these components arrive with a normal merge of `upstream/main`, as edits to `native/fullview-patch.js`, `native/waze_nav/` and the version numbers. Hyperionism is not in this repository's history, so port its changes to those paths by hand.

### Last port (2026-12-31)

For v0.11.0, together with the bmw-apps v0.10.1 merge and the Hyperionism v0.10.12 port.

- **`idrive-apps`:** from `1c96bd5` to `2439f15` (`release: waze-on-cluster@0.21.8`):

  | Package | Upstream | Here |
  | --- | --- | --- |
  | `cluster-render` | 0.11.0 → 0.11.8 | 2.11.0 → 2.12.0 |
  | `waze-on-cluster` | 0.21.1 → 0.21.8 | 2.21.1 → 2.22.0 |
  | `robertn_waze_cluster` | 0.11.3 → 0.11.7 | 0.11.4 → 0.12.0 |
  | `cockpit-fullview` | (this fork's own) | 1.1.3 → 1.2.26 |

What changed upstream, as far as it matters here: see `CHANGELOG.md` v0.11.0. The iDrive 8 changes don't concern Cockpit+.

What the port needed in `fullview-patch.js`:

- the pin, the versions and anchors for the new upstream shapes;
- from bmw-apps v0.10.1: HUD map suppression. `MapFeeds::set_cockpit_hud_off()` follows `/dev/shm/cockpit-hud-map` (`off`; missing or older than 10 s means `allow`), with an extension of upstream's `map_feed_test.cpp`;
- the Yanosik reader is gone from `main.cpp` and the extractor. One read of the control files every 500 ms starts and stops the Waze reader.

What needed no change:

- `someip_active()`: the Waze extractor still stands down only for the car's own route box.
- BMW route: upstream hides the phone's map while `guidance = 1` in its conf. No extra patch.

Validated on 2026-12-31:

- `check-upstream.sh`: nothing newer upstream; the patch applies, a second run changes nothing, every marker is in.
- `validate-docker.sh`: upstream's `make test` passes for `cluster-render` and `waze-on-cluster`, with the patch's own tests. The release build passes, the built versions and `requires` match, and the `waze-on-cluster` binary contains the Waze extractor.
- `test/run_tests.js` (52 tests), `test/fullview_companion_test.js` (14) and `test/ported_features_test.js` (6) pass on the built app.

Still to check in the car: listed in `CHANGELOG.md` v0.11.0.

### Port of 2026-12-24 (v0.9.40)

For v0.9.40, together with the bmw-apps v0.9.34 merge.

- **`idrive-apps`:** from `f726a23` to `1c96bd5` (`release: waze-on-cluster@0.21.1`), 237 commits:
  - `cluster-render` from upstream 0.9.11 to 0.11.0;
  - `waze-on-cluster` from 0.16.9 to 0.21.1;
  - `robertn_waze_cluster` from 0.7.2 to 0.11.3.
- **Versions:** `cluster-render` 2.11.0, `waze-on-cluster` 2.21.1, `robertn_waze_cluster` 0.11.4, all above bmw-apps (2.10.0, 2.18.5, 0.10.2) and Hyperionism. The first two follow bmw-apps' new series: a 2 before upstream's minor number.

What changed upstream, as far as it matters here: see `CHANGELOG.md` v0.9.40. cluster-render 0.10 and 0.11 also let a host show waze-on-cluster's turn card at a place the host gives. Cockpit+ gives none, so no second card appears on the hosted map.

What the port needed in `fullview-patch.js`:

- **`main.cpp`:** `someip_active()` goes in before `tick(int64_t now, bool guiding)` (0.19.0; the older shape still works). The extractor's frame feed goes in right after the `if (producer.take(...)) {` line, which 0.21.0 follows with `share.put(...)`.
- **`Makefile`:** the extractor's test rule follows upstream's `$(eval $(call host_test,guidance_hook,...))`.
- **`patchHostVideoMask`:** bmw-apps' version, which also masks indexed blocks.
- **`patchd.js`:** bmw-apps' `features.conf` bootstrap, without its check for `carplay-view.json`.
- `check-markers.sh` checks the new edits.

What needed no change: `status.json` and PROTOCOL.md only gained optional fields. 1632x720 with the safe area `560x500+536+110` is still accepted. Upstream's CI now installs `ccache`, only as a cache.

Validated on 2026-12-24:

- `check-upstream.sh`: nothing newer upstream; the patch applies, a second run changes nothing, every marker is in.
- `validate-docker.sh`: upstream's `make test` passes for `cluster-render` and `waze-on-cluster`, with the merged Waze and Yanosik extractor test. The release build passes and the built versions and `requires` match.
- The three mask shaders (atlas, direct blocks, indexed blocks) pass `glslangValidator`.
- `test/run_tests.js` (60 tests) and `test/fullview_companion_test.js` (16) pass on the built app.

Still to check in the car: listed in `CHANGELOG.md` v0.9.40.

### Port of 2026-12-18 (v0.9.38)

For v0.9.38, together with the bmw-apps v0.9.32 merge.

- **`idrive-apps`:** from `2cafdd6` to `f726a23` (`release: cluster-render@0.9.11`), 33 commits over six releases:
  - `cluster-render` from upstream 0.9.7 to 0.9.11;
  - `waze-on-cluster` from 0.16.6 to 0.16.9;
  - `robertn_waze_cluster` from 0.7.1 to 0.7.2.
- **Versions:** `cluster-render` 2.9.13, `waze-on-cluster` 2.9.14, `robertn_waze_cluster` 0.7.3, all above bmw-apps (2.9.11, 2.9.9, 0.6.18) and Hyperionism (2.9.11, 2.9.8, 0.7.1).

What changed upstream:

- **waze-on-cluster 0.16.7 and robertn_waze_cluster 0.7.2 (#390):** while BMW's own route guides, the map steps aside on the cluster and the HUD.
  - `GuidedCard::bmw_route()` is guidanceState 2 with no phone in guidingProvider, so CarPlay and Android Auto routes never count.
  - `MapFeeds::set_bmw_route()` then drops both feeds whatever the settings. The cluster-render connection closes, so the KOMBI shows its own content again, and `status.json` gets `"bmw_route":1`, which Maps on cluster shows as **Hidden while BMW navigation guides**.
  - `GuidanceLink` now starts with waze-on-cluster, not once its turn card is first on.
- **waze-on-cluster 0.16.8 and 0.16.9 (#392, #399):** **Save logs** adds `wifi-power.txt` (connman's Wi-Fi and P2P power lines, P2P start errors, Wi-Fi driver failures). Only `tools/collect-logs.sh` and its test change.
- **cluster-render 0.9.8 to 0.9.11 (#395 to #400):** the upload governor.
  - A KOMBI link lost mid-drive while the map uploads counts as a removal, and later drives start a step lower. A loss pending at a restart counts at the next start; the ceiling files are synced to flash.
  - The writes' TCP connection is read from `/proc/net/tcp` every 100 ms, with retransmissions and heartbeat replies, into the log.
  - A second of slow link (late heartbeat replies, undrained writes) is evidence for the governor, which lowers the upload and raises it again once the cluster keeps up.

What this means for Cockpit+ (your choices, 2026-12-18):

- **BMW routes:** taken as is. In FullView and Comfort Wings the hosted map goes away during a BMW route: the cluster shows its stock content under Cockpit+'s panel layers, and `fullviewMapLive` turns false (waze-on-cluster's state is no longer `showing`), so an Auto speed readout hides, as when the phone isn't connected. The Waze extractor already stood down then (the route box guides, `someip_guided`). Not changed: a `bmw_route` field in the app, a conf key to turn the step-aside off, or stepping aside only outside FullView.
- **`GuidanceLink` always on:** the extractor's `someip_guided` (`guided && server.someip_active() && !guidance.on_hook()`) now also holds when waze-on-cluster's own turn card is off. Before, with that card off, `guided` stayed false and the extractor never stood down for the route box. Now it follows the priority Cockpit+ documents (SOME/IP before Waze) in both cases.
- **Governor:** the hosted FullView map's exact pictures (about 1.32 MB) are what the governor paces. With `pan_blocks 1` (v0.9.37) a moving map still sends 4x4 blocks when the budget is short. To check in the car: whether the map gets slower over a drive or from drive to drive.

What the port needed in `fullview-patch.js`:

- the pin, the package versions and their comments. Every snippet still matched: the dry run applied, a second run changed nothing, and every marker was in. 0.16.7's edits to `main.cpp` and `waze-on-cluster.conf` don't touch the patch's anchors.
- bmw-apps v0.9.32's Comfort Wings mask, merged in: `COMFORT_WINGS_MASK_GLSL` after the center mask (`} else if (u_mask.x < 2.5) {`) in both mask shaders, and `{"host_mask_wings", "2"}` in the hello. `op_host` already accepted `mask_mode` up to 3. `check-markers.sh` checks both.

What needed no change:

- `status.json`: only the optional `bmw_route` field is new, which Cockpit+ doesn't read. cluster-render's `status.txt`, PROTOCOL.md, the `host` op, the release tooling (`release/`) and upstream's CI (`.github/`) are unchanged.
- The conf keys the patch sets are all still there; `guidance` keeps its default of 1.

Validated on 2026-12-18:

- `validate-docker.sh` on the patched tree at `f726a23`: upstream's `make test` passes for `cluster-render` and `waze-on-cluster`, the release build passes, the built versions and `requires` match `COCKPIT_PACKAGE_VERSIONS`, and the `waze-on-cluster` binary contains the Waze extractor.
- Upstream's tests compile the text shaders, not the patched mask shaders, which cluster-render compiles only when a host asks for a mask. Both mask shaders, as patched into `video_layer.cpp` with the Comfort Wings branch, pass `glslangValidator -S frag` (GLSL ES 1.00).
- `test/run_tests.js` (49 tests) and `test/fullview_companion_test.js` (13) pass on the built app.

Still to check in the car: listed in `CHANGELOG.md` v0.9.38.

v0.9.39 (2026-12-18) keeps the pin at `f726a23` (upstream had nothing newer). `cluster-render` goes to 2.9.14 for Cockpit+'s own change, `upload_burst_ms` 100 (see [Native component update](#native-component-update)). `waze-on-cluster` (2.9.14) and `robertn_waze_cluster` (0.7.3) keep their versions; the rebuilt `waze-on-cluster` asks for `cluster-render` 2.9.14, since its `requires` follows `COCKPIT_PACKAGE_VERSIONS`. `validate-docker.sh` passed on the patched tree, and the built `cluster-render` package ships `upload_burst_ms = 100`.

### Port of 2026-12-13 (v0.9.35)

- **`idrive-apps`:** from `2cafdd6` to `2439f15` (`release: waze-on-cluster@0.21.8`):

v0.9.37 (2026-12-16) keeps the pin at `2cafdd6`. `waze-on-cluster` goes to 2.9.13 for Cockpit+'s own changes: `pan_blocks 1`, the Waze extractor's OCR on its grab thread, and the extractor standing down on `/dev/shm/cockpit-waze-nav`. `cluster-render` (2.9.12) and `robertn_waze_cluster` (0.7.2) are unchanged, as in v0.9.32 when only waze-on-cluster moved. Upstream's newer `4709af7` (`waze-on-cluster` 0.16.7: the map steps aside on the cluster and the HUD while BMW's own navigation guides) was not ported until v0.9.38.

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

- `someip_active()`: the Waze extractor still stands down only for the car's own route box.
- BMW route: upstream hides the phone's map while `guidance = 1` in its conf. No extra patch.

Validated with `validate-docker.sh` at `2439f15`: upstream's `make test` passes for `cluster-render` and `waze-on-cluster`, with the patch's own tests; the release build passes with the versions above, and the `waze-on-cluster` binary contains the Waze extractor.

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
git -C /tmp/idrive-apps log --oneline 2439f15..HEAD           # commits since the pin
git -C /tmp/idrive-apps diff --stat 2439f15 HEAD -- native/cluster-render native/waze-on-cluster apps/robertn_waze_cluster
node native/fullview-patch.js --idrive-apps /tmp/idrive-apps  # stops at the first snippet that moved
```

Replace `2439f15` with the current `idriveAppsCommit` after a port.

## Redoing this comparison

```sh
git fetch upstream                                                     # bmw-apps/cockpit-plus-pl
git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main # leaves Hyperionism in FETCH_HEAD
git diff --stat upstream/main                                          # this repo vs bmw-apps
git diff --stat FETCH_HEAD                                             # this repo vs Hyperionism
git log --oneline $(git merge-base HEAD FETCH_HEAD)..upstream/main     # bmw-apps commits since the split
```
