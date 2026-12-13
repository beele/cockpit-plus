# Changelog

## v0.9.34

- **Album art stays on the media widget.** With Android Auto (seen with Spotify), the art could change to a placeholder a few seconds into a track and stay that way until the next one. The art now stays for the whole track.
- **A radio station's picture no longer replaces the art of the track that is playing.** With the tuner on in the background, a DAB station's picture could replace the art of a CarPlay or Android Auto track, and the media widget then showed a placeholder.
- **No art from an earlier track or station.**
  - If a track's art is still loading when the next track starts, the earlier art no longer appears on the new track.
  - When Android Auto moves to a track without art, the previous track's art goes after a few seconds.
  - A station's picture shows only for that station. Another station without a picture shows the placeholder, not the previous station's picture.
- If Android Auto's art can't be loaded at first, Cockpit+ tries again a few times in the next seconds.
- The other packages are unchanged.
- **To check in the car:** with Android Auto, the art should stay after a song ends and after skipping. It should match the song that is playing.

### Package versions in v0.9.34

- `id7_cockpit_plus`: **0.9.34**
- `cluster-render`: **2.9.11**
- `waze-on-cluster`: **2.9.11**
- `robertn_waze_cluster`: **0.6.19**
- `cockpit-fullview`: **1.1.0**
- `mgu-render`: **0.6.33**

## v0.9.33

- **`waze-on-cluster` updated** to 2.9.11 (upstream 0.16.5):
  - On iDrive 7, Android Auto's phone connection can grow its receive buffer with the traffic, so the main and cluster map video and the audio keep up while the map pans. It takes effect the next time Android Auto starts.
  - Maps on cluster's **Save logs** now helps track down CarPlay and Android Auto audio glitches. It keeps a once-a-second record of the last hour or so (the cluster stream, the car's Wi-Fi, the map and the CPU use of the audio and projection processes), and CarPlay's and Android Auto's own lines about audio dropouts. This record is kept in memory only, never on the head unit's storage.
  - While a wireless CarPlay or Android Auto session runs, the head unit's log tracing stays on, and only that app's media-player logs are made more detailed. They go back to normal 25 seconds after the session ends.
  - The shutdown checks for CarPlay and Android Auto run together and wait at most half a second.
- **`cluster-render` updated** to 2.9.11 (upstream 0.9.5): it writes a small `counters.txt` with what it has uploaded since the start, for Maps on cluster's Save logs.
- The other packages are unchanged.
- **To check in the car:** CarPlay and Android Auto audio and the cluster map should be as smooth as before, and Android Auto's map should keep up better while panning.

### Package versions in v0.9.33

- `id7_cockpit_plus`: **0.9.33**
- `cluster-render`: **2.9.11**
- `waze-on-cluster`: **2.9.11**
- `robertn_waze_cluster`: **0.6.19**
- `cockpit-fullview`: **1.1.0**
- `mgu-render`: **0.6.33**

## v0.9.32

- **FullView now starts with the car.** Before, the map could stay at the stock size from Maps on cluster until something was drawn over it, such as a tire pressure warning. This happened when no Cockpit+ widget covered the map area at startup, for example with the right widget's Trip and Media pages turned off. It also affected `bmw-apps/cockpit-plus-pl` and Hyperionism.
- With the right widget blank and the speed readout off, the map no longer drops back to the stock size.
- **`waze-on-cluster` updated** to 2.9.10 (upstream 0.16.2):
  - CarPlay and Android Auto ask the phone to send the cluster map at most 30 frames a second instead of up to 60. The cluster shows at most 30, and this leaves more of the Wi-Fi for the phone's audio. It takes effect the next time CarPlay or Android Auto starts.
  - For MGU Store's anonymous usage statistics, `waze-on-cluster` now notes which CarPlay and Android Auto builds it found and which of its patch edits each one takes. It keeps this in memory, not on the head unit's storage, and reads it shortly after each head-unit start.
- The other packages are unchanged.

### Package versions in v0.9.32

- `id7_cockpit_plus`: **0.9.32**
- `cluster-render`: **2.9.10**
- `waze-on-cluster`: **2.9.10**
- `robertn_waze_cluster`: **0.6.19**
- `cockpit-fullview`: **1.1.0**
- `mgu-render`: **0.6.33**

## v0.9.31 (English fork)

- **New version number:** 0.9.31, so MGU Store offers it as an update over the Polish 0.9.30 from `bmw-apps/cockpit-plus-pl`. Install it from the `beele/cockpit-plus` source.
- **The app is in English.** The iDrive menu is English again, as it was up to v0.9.24, and the cluster and HUD texts now default to English. Labels for features added in v0.9.25–v0.9.30 were translated from Polish.
- **One Display language setting** (General → Display language) now switches the menu and the cluster/HUD texts together. Polish is still available there. Choosing it shows the same Polish menu as v0.9.30.
- **Existing installs switch to English once** when they update, even if the old Polish default was saved. After that, your choice is kept.
- The turn card distance setting now marks the real default ("Always show while routing") instead of "350 m before turn".
- The desktop simulator (`npm run bench`) and its Waze test images are labelled in English.
- **Native components updated** to the latest sources from `robertnisipeanu/idrive-apps` and `robertnisipeanu/mgu-store`:
  - `waze-on-cluster` 2.9.9 (upstream 0.16.1): the Maps on cluster turn card can show the phone's own next manoeuvre from CarPlay or Android Auto, even when the cluster's central display area is set to Off or Assisted Driving View. Reading CarPlay's guidance cannot crash CarPlay.
  - `robertn_waze_cluster` 0.6.19 (upstream 0.7.1): Maps on cluster names the cluster setting to change when its turn card gets no manoeuvres.
  - `mgu-render` 0.6.33 (optional): more apps can be connected at once, and apps not on screen use less memory.
  - `cluster-render` stays at 2.9.10: upstream has not changed it.
- **Waze guidance still works with the phone's own guidance.** As before, Cockpit+'s Waze turn cards and ETA give way only to the car's navigation over SOME/IP (Google Maps, Apple Maps, BMW), not to the phone guidance that `waze-on-cluster` now reads.
- If you now see a second turn card on the cluster map, it is the one from Maps on cluster. Set its **Turn card** option to Off.

### Package versions in v0.9.31

- `id7_cockpit_plus`: **0.9.31**
- `cluster-render`: **2.9.10**
- `waze-on-cluster`: **2.9.9**
- `robertn_waze_cluster`: **0.6.19**
- `cockpit-fullview`: **1.1.0**
- `mgu-render`: **0.6.33**

The entries below are the English translation of the release notes published (in Polish) on [`bmw-apps/cockpit-plus-pl`](https://github.com/bmw-apps/cockpit-plus-pl/releases). Where a note names something shown in the car, the Polish label is given in parentheses.

## v0.9.30 (2026-12-11)

### New

- **Waze navigation on the instrument cluster and HUD:** added Turn Card maneuver cards and the ETA Pill. They show the next turn, the distance to it, the road name and the estimated arrival time.
- **Separate Waze settings:** a new option turns maneuver cards and ETA on or off for Waze, without affecting other navigation sources.
- **Waze diagnostics:** new sections on the Live telemetry & diagnostics screen (Telemetria i diagnostyka na żywo). They let you monitor navigation data extraction, screen capture and guidance recognition.
- **Covering the stock street name:** new setting for how the original BMW street label is covered while Waze guidance is shown.

### Improvements

- **Navigation source priority:** SOME/IP navigation (Google Maps, Apple Maps and BMW) keeps priority over the additional Waze guidance.
- **Smoother navigation guidance:** the last maneuver card stays on screen during brief image dropouts, and the distance to the turn is estimated from vehicle speed.
- **Map edge fading:** the default mode is now custom, with a 160 px fade width.

### Diagnostics and testing

- Added Waze extractor diagnostics, plus status data for screen capture and image recognition.
- Extended the simulator with sample Waze images, frame-stream tests and checks of the C++ extractor.

Important: Waze guidance only works when Waze is open full-screen on the main CarPlay screen.

## v0.9.29 (2026-12-09)

### New features and improvements

- **Total mileage font size:** a new option in the cluster menu sets the font size: Default 100% (Domyślny), +20%, +40%, +60% or +160%. The previous size remains the default.
- **Dynamic trip mode label:** the trip card used to show a fixed "SINCE START" label. It now reads the active trip computer mode from the head unit (`ResetLogic3` / `ResetLogic2` / `ResetLogic`) and shows the matching label:
  - **SINCE START** (OD POCZĄTKU JAZDY)
  - **INDIVIDUAL** (WYBRANY MOMENT)
  - **SINCE REFUEL** (TANKOWANIE)
  - **SINCE CHARGE** (OD ŁADOWANIA)
  - **EX FACTORY** (OD FABRYKI)
- **Flicker-free BC card switching:** the widget no longer blanks briefly when you cycle through the active cards (Trip ↔ Fuel ↔ Media ↔ Tires). The layer is still cleared before switching to an empty screen, so stale Media pixels do not appear.
- **Multi-source Media widget and FM/DAB radio:**
  - Full support for multiple `MediaPlayer` instances (CarPlay, Bluetooth, USB, Android Auto) and for the dedicated `AndroidAutoProjectedMediaPlayer`. Title, artist, live lyrics, pause state and cover art now display correctly whichever source is active.
  - Support for **FM / DAB / AM radio** (`TunerFmAmDab`): shows the current station, frequency, RadioText (RDS/DLS) and station artwork. When no source is playing, the card shows a "no media" message.

## v0.9.28 (2026-12-09)

> **Important:** this version fixes map centering (the vehicle arrow) in navigation mode and updates the FullView integration to the latest base packages.

### Main changes

- **Fixed map centering in navigation mode:** an updated `waze-on-cluster` and new safe-area parameters (`--safe 560x500+536+110` in `patchd.js` and `robertn_waze_cluster`) center the car's position on the cluster map correctly again, in all CarPlay apps.
- **Fixed FullView corner clipping (cluster mask) for `always_packed`:** the `cluster-render` patch (`VideoLayer::set_edge`, `set_mask`, `make_block_quads`) was updated so the corner mask also works when no `atlas_quad_` layer is created. The map once again stays clear of the tachometer and speedometer.
- **Base component update (upstream `robertnisipeanu/idrive-apps`):**
  - GPU memory and frame transfer optimizations in `always_packed` mode.
  - More stable map slot display on iDrive 7, including recovery after KOMBI hides the slot and protection against losing the connection to the display service.
  - The existing Cockpit+ package version numbering is kept, so MGU Store updates smoothly.

### Package versions in this release

- `id7_cockpit_plus`: **0.9.28**
- `cluster-render`: **2.9.10**
- `waze-on-cluster`: **2.9.7**
- `robertn_waze_cluster`: **0.6.18**
- `cockpit-fullview`: **1.1.0**
- `mgu-render`: **0.6.26**

## v0.9.27 (2026-12-08)

### What's new

- Polish is now the default language for texts shown on the cluster and HUD.
- The maneuver card stays visible during navigation.
- Fault alerts, the tire pressure widget, the braking indicator and the D1–D8 gear display are now off by default. Each can be turned on in the settings.
- Fixed the fuel consumption unit format, for example `70.8 l/100 km`.
- Added a font size setting for the D1–D8 gear display.
- Added an optional black outline that makes text easier to read on the TRIP and fuel widgets and in MEDIA (title, artist and track timer).

### Settings

Optional alerts and indicators can be turned on in the Cockpit+ settings. The text outline has its own on/off setting.

## v0.9.26 (2026-12-07)

### Improvements

- Centered the content of the mileage and driving time screen.
- Average and instant fuel consumption are now stacked one above the other, with larger text.
- Trip distance since start is now shown to 100 m. Whole kilometres still come from KOMBI; only the decimal part is estimated.
- The technical value `65533 km`, which appears before the engine starts, is now shown as `0 km`.
- Track titles and artist names keep Polish characters, for example "Miłość".
- Removed the brief flash of the previous Media screen when switching BC to Trip.
- Added a **BC · next screen** button to the simulator for cycling through the widget pages.

## v0.9.25 (2026-12-07)

### What's new

- The Cockpit+ app menu is in Polish.
- Texts shown on the instrument cluster and HUD are in English by default and can be switched to Polish in the Cockpit+ settings. (v0.9.27 changed the default to Polish.)
- Refreshed the right widget with a more stock look.
- Trip computer data, fuel consumption and media are now separate screens, cycled with the BC button:
  1. total mileage, plus distance and time since start;
  2. average and instant fuel consumption;
  3. the playing track and media information.
- Updated the Polish README.

### About trip data

The available vehicle signals do not say whether the head unit is set to show values ex factory, since a chosen point, or since start. The trip screen therefore shows distance and time since start. (v0.9.29 added reading the active trip mode from the head unit.)
