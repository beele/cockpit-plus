# Differences from upstream

This repository (`beele/cockpit-plus`, v0.9.31) is a fork of a fork:

```text
Hyperionism/idrive7-cockpit-plus   v0.9.24 (366ab0f) ──► v0.9.26 (acdd9e6)
                                        │
bmw-apps/cockpit-plus-pl                └─► v0.9.25 … v0.9.30 (5608b5d)
                                                         │
beele/cockpit-plus (this repo)                           └─► v0.9.31
```

| Repository | Role | Compared at |
| --- | --- | --- |
| [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus) | The original project, in English and Chinese | `acdd9e6`, v0.9.26 (2026-12-08) |
| [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl) | Polish fork, the direct parent (git remote `upstream`) | `5608b5d`, v0.9.30 (2026-12-11) |

Comparison made on 2026-12-11. The commands at the end show how to redo it.

## Compared with bmw-apps/cockpit-plus-pl

Every difference is a language change or a release change. Features, native components, component versions and upstream source pins are identical to bmw-apps v0.9.30.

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

- Version 0.9.31 in `app.json`, `package.json` and `mgu-repo.json`, so MGU Store sees an update over bmw-apps 0.9.30.
- The repository link (`repoLink` in `app.json`, the default repo in `release/build_catalog.js`, the README install source) points to `beele/cockpit-plus`.
- The turn card distance setting marks its real default ("Always show while routing") instead of "350 m before turn". bmw-apps has the same wrong marker.
- **Tests:**
  - They expect an English menu and restore the original checks for the Chinese iDrive string bundles.
  - A new check in `test/run_tests.js` fails if Polish characters appear in `app.json` menu text.

### Merging new bmw-apps releases

- **Polish labels:** new or changed labels in `app.json` arrive in Polish, and the test suite fails on them. Translate each one to English and add the Polish text to `pl.json` under the English key.
- **Store texts:** bmw-apps adds a `texts.pl` block to `mgu-repo.json` and `release/build_catalog.js` each release. Drop it and update the English `description` instead.
- **Version numbers:** a bmw-apps 0.9.31 would collide with ours. Always release a version higher than both.
- **Docs:** the README and release notes arrive in Polish. Translate them into `README.md` and `CHANGELOG.md`.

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

Details are in `CHANGELOG.md` (v0.9.25–v0.9.31).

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
  - Rebuilt from a newer `robertnisipeanu/idrive-apps` commit: `53923db` here, `9da968c` in Hyperionism.
  - Published as `cluster-render` 2.9.10, `waze-on-cluster` 2.9.8 and `robertn_waze_cluster` 0.6.18. Hyperionism has 2.9.9, 2.9.7 and 0.6.17.
  - These numbers now live in `COCKPIT_PACKAGE_VERSIONS` in `native/fullview-patch.js`.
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

## Redoing this comparison

```sh
git fetch upstream                                                     # bmw-apps/cockpit-plus-pl
git fetch https://github.com/Hyperionism/idrive7-cockpit-plus.git main # leaves Hyperionism in FETCH_HEAD
git diff --stat upstream/main                                          # this repo vs bmw-apps
git diff --stat FETCH_HEAD                                             # this repo vs Hyperionism
git log --oneline $(git merge-base HEAD FETCH_HEAD)..upstream/main     # bmw-apps commits since the split
```
