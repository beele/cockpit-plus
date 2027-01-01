<img src="apps/id7_cockpit_plus/icon.png" width="76" align="right" alt="Cockpit+">

# Cockpit+ for BMW iDrive 7 (`id7_cockpit_plus`)

**An extension for the KOMBI4 digital instrument cluster and the head-up display (HUD) in BMW iDrive 7 (MGU).**

Cockpit+ is open-source software for FullView navigation and additional cockpit readouts. The app reads UDS telemetry in read-only mode. The app is in English: both the iDrive menu and the texts shown on the instrument cluster and HUD. Polish is available as an option.

This is an English fork of [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl), which in turn builds on the original [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus).

> [!NOTE]
> Version `0.11.2` cuts MGU CPU usage across Cockpit+, `cluster-render` and `waze-on-cluster` (layer repaint/upload caching, stricter SOME/IP and BEV UDS demand gating, adaptive tick rate, 2-thread block packing, `PacketQueue` wakeup batching, ID7 off-state slow polling and 20 FPS pacing) and generalizes dictionary compression to FullView `1632x540` so moving maps update roughly twice as smoothly without shrinking the map. Version `0.11.1` shows in Studio why the cluster or HUD stays empty, clears a "head unit off" state that could keep them empty for a whole drive, and merges bmw-apps v0.10.2: the current gear next to D for M Style gauges, and estimates of electric distance and average consumption on the Efficiency card. Version `0.11.0` opens in a new graphical menu (Studio), adds pauses per drive mode, HUD content modes, settings per key and log export by QR code, updates the native components, and removes the Yanosik alerts of `0.9.40`. Version `0.9.40` updated `cluster-render`, `waze-on-cluster` and Maps on cluster to Robert Nisipeanu's December 23 releases and merged bmw-apps v0.9.34: a choice of gauge style for Comfort Wings, and a corrected trip distance above 65,535 km. The FullView map now always sends small updates, which keeps it smooth and leaves it slightly softer, also when parked. Version `0.9.39` stops the FullView map from pausing every second or two while driving, and makes widget updates take less room from the map. Version `0.9.38` merges bmw-apps v0.9.32: a fourth map mode, Comfort Wings, with a curved mask fitted to the Comfort layout's panels, a coolant-only bottom-right indicator and a wider HUD headway position range. It also updates `cluster-render` and `waze-on-cluster`, whose map now steps aside on the cluster and HUD while BMW's own navigation guides a route. Version `0.9.37` makes the FullView map update faster while it moves, and stops background work for settings that are off. Version `0.9.36` adds a setting to stop long media titles from scrolling. Version `0.9.35` brought Hyperionism's Efficiency and Vehicle health cards, adjustable red warning temperatures, a sleep guard that lets the car's body module sleep, and media fixes, plus bmw-apps' steadier speed readout and better Waze street names. Version `0.9.34` keeps album art on the media widget, which could change to a placeholder a few seconds into an Android Auto track. Version `0.9.33` updated `cluster-render` and `waze-on-cluster`. Version `0.9.32` made FullView start with the car. Since `0.9.31` the whole app is in English, with one **Display language** setting for English or Polish. The Waze turn-by-turn guidance from `0.9.30` only works when Waze is open full-screen on the main CarPlay screen. See [CHANGELOG.md](CHANGELOG.md) for all changes and [upstream-diff.md](upstream-diff.md) for how this fork differs from its upstreams. The CarPlay video, map, gauge and HUD features are designed for BMW iDrive 7 with MGU and KOMBI4. Back up your car's settings before installing or configuring. Do not uninstall `mgu-store` or `mgu-deploy`.

## Example FullView setup

<img width="5712" height="4284" alt="Example FullView setup (photo from bmw-apps)" src="https://github.com/user-attachments/assets/b85c74fd-3cc0-4909-a867-1db9bda99470" />

## Example Comfort Wings setup

<img width="5451" height="3869" alt="Example Comfort Wings setup (photo from bmw-apps)" src="https://github.com/user-attachments/assets/9520de14-b1c6-406f-be47-954412b2070c" />

## Features

- **Studio menu:** a graphical settings menu with a live preview. The classic list menu is available under **System**.
- **Four instrument-cluster map modes:** FullView with smooth edge fading, a small map in the stock `0x100` area with Cockpit+ widgets, Comfort Wings with a curved mask fitted to the inner rims of the Comfort layout's panels (the stock digital speed stays visible), and stock mode with the BMW map and BC card.
- **GPU digital speedometer:** sport or stock typeface, four sizes, and an offset correction relative to the BMW speedometer reading.
- **Right BC widget:** multi-source media (CarPlay, Android Auto, Bluetooth, USB, FM/DAB radio) with album or station artwork, text, an optional album line, long titles that scroll or are cut off, and a progress bar coloured by powertrain. An Efficiency card with a curved consumption gauge and the trip computer's period, distances and average speed. A Vehicle health card with tire pressures and temperatures on a drawing of the car, 12V, oil and gearbox, and alerts. A plug-in hybrid charge-completion estimate.
- **Maneuver card and ETA:** adjustable size, background, alignment, display distance and position.
- **Element position studio:** move cluster and HUD readouts independently.
- **HUD:** navigation, vehicle data and distance to the vehicle ahead. Navigation mode can give way to the stock junction map.
- **Automatic vehicle adaptation:** supports BEV, PHEV and combustion cars, including temperature, gear, battery, braking and regeneration data, with adjustable red warning temperatures for oil, coolant and gearbox.
- **Pause per drive mode:** hands the cluster back to BMW's dials in Sport, Sport+, Comfort+ or Eco Pro.
- **Settings per key:** optional separate settings for each BMW driver profile.
- **Log export:** records diagnostics and offers them to a phone by QR code.
- **Sleep guard:** stops all diagnostic requests once the car is locked and left or the head unit goes to sleep, so the car can sleep.

## MGU Store source contents

This repository builds packages from Robert Nisipeanu's current sources in [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps). It keeps its own version numbers for the components Cockpit+ distributes, so MGU Store recognizes them as updates to existing installations.

| Component | Type | Version | Purpose |
| --- | --- | --- | --- |
| `cluster-render` | Tool | `2.12.1` (upstream `0.11.8`) | Renders the cluster and HUD layers, GPU text, map edge fading and wide dictionary compression |
| `waze-on-cluster` | Tool | `2.22.1` (upstream `0.21.8`) | FullView `1632x720`, Waze extractor diagnostics, and projection onto the cluster and HUD |
| `robertn_waze_cluster` | Optional app | `0.12.0` (upstream `0.11.7`) | "Maps on cluster" control and diagnostics panel |
| `cockpit-fullview` | Tool | `1.2.27` | FullView mode configuration, repair of conflicting settings, and log export by QR code |
| `id7_cockpit_plus` | App | `0.11.2` | Graphical settings menu, cluster widgets and HUD |

## Installing from MGU Store

1. Connect the car to Wi-Fi or a hotspot and open **MGU Store → Sources**.
2. Add a source of type **Releases**:

   ```text
   beele/cockpit-plus
   ```

3. Install **Cockpit+**. MGU Store should resolve the `cluster-render`, `waze-on-cluster` and `cockpit-fullview` dependencies.
4. If you use the **Maps on cluster** app, install it separately from its own source.
5. Restart iDrive by holding the volume knob for about 30 seconds.

If you previously used another source that provides `cluster-render` or `waze-on-cluster`, such as `bmw-apps/cockpit-plus-pl`, keep only one source that provides these components active while you update. Do not remove `mgu-store` or `mgu-deploy`.

## Display language

Cockpit+ is in English by default. Under **General → Display language** you can switch to **Polski** (Polish). This changes the iDrive menu and the texts on the cluster and HUD together.

If you update from a Polish build, the language switches to English once. After that, Cockpit+ keeps whatever you choose. Units and temperature thresholds are set separately, under **General → Fine-tune units & oil threshold...**.

## Building and testing

You need Python 3 and Node.js. To build a local test package, use the stub SDK:

```sh
python3 vendor/cauliflowermossgrape-idrive7-apps/kit/tools/build.py --app-root . --language en --stub-sdk id7_cockpit_plus
```

Run the repository tests and the FullView tool tests:

```sh
REQUIRE_DIST=1 node test/run_tests.js
node test/fullview_companion_test.js
node test/ported_features_test.js
```

Start the desktop preview with:

```sh
npm run bench
```

## Licenses and acknowledgements

- `id7_cockpit_plus`, `waze-on-cluster` and `robertn_waze_cluster`: GPL-3.0-only / GPL-3.0-or-later.
- `cluster-render` client and protocol: MPL-2.0; service: GPL-3.0-or-later.
- The project builds on work from [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus), [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl), [`chyiz/idrive7-cluster-plus`](https://github.com/chyiz/idrive7-cluster-plus), [`cauliflowermossgrape/idrive7-apps`](https://github.com/cauliflowermossgrape/idrive7-apps), [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps) and [`robertnisipeanu/mgu-store`](https://github.com/robertnisipeanu/mgu-store).
