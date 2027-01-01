# Changelog

## v0.11.2

Reduces MGU CPU load across Cockpit+, `cluster-render` and `waze-on-cluster`, and increases moving FullView map frame rates while keeping the full `1632x540` display size and 3.02:1 aspect ratio.

### Performance (Cockpit+)

- **Layer repaint & upload caching:** every cluster and HUD layer now keeps a change key (`_renderedKey`) and skips both canvas painting and `changedRects()` buffer scans when its displayed values have not changed.
- **Stricter demand gating:** high-rate SOME/IP feeds (`AcceleratorPedal`, `VehicleStabilizationManagement`, `CDS`/`CDS2`, `FES`, `Efficiencytainment2`, `BasicDataSet`, `MDrive`, `KombiIF` BC fields, `TPMS`, `Light`, `LSCDataSink`) now subscribe only to the fields required by active widgets and powertrain. Dynamic subscription poll timers are cleaned up on teardown.
- **BEV telemetry trimming:** splits fast 420 ms SME kW polling from slow HV battery SoC/temp reads, skips ICE/PHEV-only UDS (`gbxUds`, `v12Uds`, `iatUds`, `fuelUds`) on BEVs, slows IPC file scans to 2 s when live power/brake aren't shown, and requests `{ power: false, soc: true }` from eDrive IPC when HV kW isn't displayed (auto-re-enabling when plugged in).
- **Adaptive tick rate:** slows the main tick loop from 250 ms to 1000 ms when paused or only slow static badges are active, waking immediately on setting/demand changes. Removes per-tick `JSON.stringify()` in `NavTracker` diagnostics.

### Native components (`cluster-render` 2.12.1 & `waze-on-cluster` 2.22.1)

- **Wide dictionary compression for FullView maps (`cluster-render`):** generalizes `MapUpload` dictionary compression and adds a `u_size`-aware indexed block shader (`kWideMapLookup`) for `1632x540`, `896x496` and `1632x720`, including when `always_packed` is enabled. Cuts moving FullView `1632x540` uploads from ~440 KB/frame to ~176 KB/frame (~40%), letting the 5500 KB/s link sustain ~20–25 FPS instead of saturating at 9–11 FPS.
- **2-thread packing & parallel partial packing (`cluster-render`):** caps `kPackThreads` at 2 (leaving 2 cores free on the 4-core MGU) and parallelizes partial block packing in `write_packed()` across 2 threads while skipping unchanged interior runs.
- **20 FPS pacing & lower idle overhead (`waze-on-cluster`):** sets shipped defaults to `target_fps = 20`, `picture_fps = 20`, `tex_level_bits = 2`, `dirty_threshold = 8`, `dirty_settle_ms = 1000`; batches `PacketQueue::push()` wakeups on empty→non-empty transitions (~90% fewer `futex` wakes); and fixes iDrive 7 polling to drop to 1000 ms (instead of 250 ms) when both cluster and HUD maps are disabled.

### To check in the car

- FullView `1632x540` moving map smoothness (target ~20 FPS) and clean bezel/dial masking while driving.
- Total MGU CPU load during normal driving and when both cluster and HUD maps are disabled.
- All active cluster/HUD widgets update cleanly without stale values.

### Package versions in v0.11.2

- `id7_cockpit_plus`: **0.11.2**
- `cluster-render`: **2.12.1** (upstream 0.11.8 + wide dictionary compression & 2-thread packing)
- `waze-on-cluster`: **2.22.1** (upstream 0.21.8 + 20 fps pacing, wakeup batching & ID7 off-state poll fix)
- `robertn_waze_cluster`: **0.12.0** (upstream 0.11.7)
- `cockpit-fullview`: **1.2.27**

## v0.11.1

Brings in `bmw-apps/cockpit-plus-pl` v0.10.2, and reports why nothing is drawn.

### Cluster

- **Current gear next to D for M Style gauges** (from bmw-apps): a fourth option of **Current gear (1-8 in D)**. It shows `D1` to `D8` left of the drive mode in the bottom bar, clear of the strip where M Style gauges black out part of the screen. The existing **Next to D (bottom bar)** is unchanged.

### Right widget (Efficiency card)

- **Electric distance on plug-in hybrids:** when the car gives none for the selected period, the card shows Cockpit+'s own estimate for this drive, marked **EV EST**. The **Simple** style now has the electric distance too.
- **Average electric consumption:** when the car gives none, the card shows this drive's own average. The gauge marks it **TRIP EST**.
- **Electric consumption units:** the gauge has its own scale and label for kWh/100mi, Wh/km and km/kWh, instead of showing mi/kWh.
- In Polish, the status line uses bmw-apps' shorter wording.

### Fixes

- **Efficiency averages** on cars that report them through the second-generation trip computer (`ResetLogic2`): they are used when the newest table lacks the selected period, and a message without averages no longer clears them.
- **Cockpit+ says why nothing is drawn.** When the cluster and HUD stay empty, Studio, the main status row and the diagnostics page show the reason and what to do, and the log records when it started and ended:
  - `cluster-render` blocked Cockpit+, because the cluster display dropped out twice while it drew;
  - `cluster-render` has not answered yet, as when it lets apps back one at a time after a dropout;
  - `cluster-render` is not running;
  - the cluster display does not answer.
- **A stuck "head unit off" state ends once the car drives.** If that state arrived at the wrong moment, the cluster and HUD stayed empty for the whole drive. Above 5 km/h Cockpit+ now ignores it. A locked car stays off.

These do not prevent the cluster from dropping its connection to the head unit, which has an open report upstream (`robertnisipeanu/idrive-apps` issue 395).

### To check in the car

- With M Style gauges and **Next to D (bottom bar), M Style gauges**: the gear shows, nothing around it turns black, and it doesn't cover the ETA pill or cabin temperature.
- On a plug-in hybrid: the electric distance on the Efficiency card matches the car's own, and **EV EST** appears only when the car shows none.
- No message appears in Studio during a normal start and drive.
- If the cluster and HUD go empty: note the message, and use **Save logs** in Maps on cluster before restarting the head unit.
- After locking the car, the widgets go off as before.

### Package versions in v0.11.1

Only the app is new; the native components are those of v0.11.0.

- `id7_cockpit_plus`: **0.11.1**
- `cluster-render`: **2.12.0** (upstream 0.11.8)
- `waze-on-cluster`: **2.22.0** (upstream 0.21.8)
- `robertn_waze_cluster`: **0.12.0** (upstream 0.11.7)
- `cockpit-fullview`: **1.2.26**

## v0.11.0

Brings in `bmw-apps/cockpit-plus-pl` v0.10.1, the fixes and general features of Hyperionism v0.10.12, and updates the native components (`cluster-render` 0.11.8, `waze-on-cluster` 0.21.8). **Yanosik alerts are gone**, see below.

### Menu

- **New Studio menu** (from bmw-apps): a drawn menu with a live preview of the cluster and HUD. It is in English and follows **Display language**. The list menu is still there, under **System**.
- **Separate settings per key:** each BMW driver profile can keep its own Cockpit+ settings (off by default).
- **Diagnostic log recording and export:** record up to 30 minutes and download the log on a phone with a QR code. The download server runs only while an export is open, at most 15 minutes, on a random address.

### Cluster and HUD

- **Pause per drive mode:** besides Sport, the cluster overlay can pause in Sport+ only, Comfort+ or Eco Pro, so BMW's own dials show. **Pause in Sport mode** also covers Sport+. After leaving the mode, the overlay returns after 0.4 s. BC presses during a pause turn the car's own page, not Cockpit+'s.
- **HUD content:** everything, guidance only, map only, or off. Road name, turn arrow and readouts can be switched separately, and the HUD can pause in Sport.
- **Calls on HUD only** keeps the cluster map during a phone call.
- **Long media titles no longer slow the map.** A title is sent to the cluster once, and the cluster scrolls it. In a desktop measurement, a scrolling title went from about 640 KB/s to 2 KB/s, after about 270 KB once per title. It moves in whole pixels instead of half pixels. If the cluster refuses this, Cockpit+ scrolls the old way.

### Right widget (BC pages)

- The cycle stays Efficiency, Media, Vehicle health, Off.
- **Right widget start page:** choose which page shows first, or the last page used.
- **Efficiency card style:** the gauge, or only average and current consumption as text. **Efficiency gauge color** sets the gauge's colour.
- Electrified cars: the trip average counts recovered energy, regeneration shows as such instead of as missing data, and electric cars and plug-in hybrids are recognised more reliably.

### Fixes

- **Media covers:** a CarPlay cover that arrives more than 5 seconds after the title is still picked up. Live streams whose length keeps growing no longer count as a new track every few seconds.
- **Sleep:** cover timers and file reads stop once the car is locked or the head unit is off, and the cover is checked again on wake.
- **Memory:** when the head unit reports low memory, Cockpit+ frees caches it can rebuild.

### Removed: Yanosik alerts

- The Yanosik reader that v0.9.40 added is gone, with its settings, its HUD text and its position targets. Its saved settings are cleared on the first start.
- **If you used Yanosik:** you had to switch **Waze turn cards & ETA** off for it, and that setting stays off. Switch it back on if you want Waze's cards.

### Native components

- **`cluster-render`** (upstream 0.11.0 to 0.11.8): steadier road and background colours while the map moves; the map appears even when a display reply is missing or late; no extra two-second pause when a scene is replaced; clean shutdown.
- **`waze-on-cluster`** (upstream 0.21.1 to 0.21.8): asks CarPlay for a fresh picture when the map stays washed out or smeared; clears stale directions when Android Auto restarts; adding a stop to a BMW route keeps BMW's map on the cluster and HUD.
- **`robertn_waze_cluster`** (upstream 0.11.3 to 0.11.7): goes with the above.
- **`cockpit-fullview`:** carries the log export, a service that starts only when you open an export.

### Left out

- bmw-apps' automatic day/night colours for the CarPlay map: the map stays dark.
- bmw-apps' animated consumption bar: it would repaint the card up to 25 times a second and slow the map.
- Hyperionism's reading of Amap and Baidu lanes and junctions from the screen, its live HUD map with colour filter, and its M cluster adaptation.

### To check in the car

- FullView moves as smoothly as in v0.9.40, and road colours stay steady while it moves.
- With Waze or Google Maps guiding, only one turn card should show: Cockpit+'s, or the one from Maps on cluster.
- Long media titles scroll more slowly than before (24 px/s), and evenly. The title sits in its place on the media card, changes cleanly with the song, and goes away with the card.
- **Waze turn cards & ETA** still appear, and stop after switching the setting off.
- With **HUD content** on Guidance only, the phone's map stays off the HUD the whole drive.
- Studio opens from the app list, and every page answers to the iDrive controller.
- If you use a pause setting: the overlay leaves and returns with the drive mode.

### Package versions in v0.11.0

- `id7_cockpit_plus`: **0.11.0**
- `cluster-render`: **2.12.0** (upstream 0.11.8)
- `waze-on-cluster`: **2.22.0** (upstream 0.21.8)
- `robertn_waze_cluster`: **0.12.0** (upstream 0.11.7)
- `cockpit-fullview`: **1.2.26**

## v0.9.40

Brings in `bmw-apps/cockpit-plus-pl` v0.9.33 and v0.9.34, and the latest native components from `robertnisipeanu/idrive-apps`. Hyperionism has no new release.

### FullView map

- **The map now always goes to the cluster as small updates** (from bmw-apps), also at a standstill. This keeps it smooth and takes the least room on the link to the cluster. The price: it stays slightly soft when parked, where it used to turn sharp shortly after stopping.
  - `cockpit-fullview` sets this in waze-on-cluster's `features.conf` (`hosted_vpp_scale = 1`, `always_packed = 1`). It now also works when `cockpit-fullview` was installed before `waze-on-cluster`.
  - If the settings are missing, the Cockpit+ main menu says **Action Needed: FullView map acceleration off**.
- **Comfort Wings gauge type** (from bmw-apps): choose **Standard 260 km/h gauges** (the default, with a wider map window) or **M Style 330 km/h gauges** (the window of v0.9.38). The edges now fade over 75 px instead of 50.

### Yanosik alerts for iPhone (from bmw-apps, off by default)

- **Yanosik alerts (iPhone)** reads the Yanosik popup on the main CarPlay screen (speed cameras, section control, checks, police, stopped vehicles, accidents and more). It shows the alert with its distance under the maneuver card, and on the HUD with **Yanosik alerts on the HUD**. The distance counts down from the car's speed after the popup is gone.
- It reads the same screen as the Waze turn cards, so only one of the two can be on: switch **Waze turn cards & ETA** off first, and the other setting unlocks.
- The **Widget Position Studio** can move both the bar and the HUD text, and **Diagnostics** has a Yanosik row.
- While it is off, nothing runs for it. Waze turn cards stay on by default; bmw-apps turns them off and Yanosik on.

### Fixes

- **Trip distance above 65,535 km** (from bmw-apps): the EX FACTORY distance is right on a car with more than 65,535 km, also when the car sends only its short counter, which starts over at that point.
- **Album art:** the car's own media screen and the phone each announce a new song. The second announcement no longer makes Cockpit+ treat art it already has as missing, which cost an extra request and could blank the art.
- **Trip period:** after switching the trip computer to another period, the Efficiency card no longer keeps the previous period's distance when the car sends the new one late.
- **Gear in the small stock map's bottom bar** has a fixed size that fits (from bmw-apps). The gear font size setting now only applies under or beside the speed, and is greyed out otherwise.

### Native components

- **`cluster-render` 2.11.0** (upstream 0.11.0, was 0.9.11): notices when the cluster loses part of an upload, and bmw-apps' second Comfort Wings shape in the map shaders.
- **`waze-on-cluster` 2.21.1** (upstream 0.21.1, was 0.16.9):
  - when the cluster map loses its picture, the car asks the phone for a new one at once;
  - Android Auto at 1920x1080, with 1280x720 also offered so phones on 2.4 GHz Wi-Fi work again;
  - CarPlay and Android Auto map layouts change without reconnecting the phone;
  - the cluster map's colours can be Dark, Light or Auto. Cockpit+ leaves this at **Dark**; bmw-apps sets Auto;
  - its own turn card can follow the map app in CarPlay, and can be resized from 75 to 150%;
  - less CPU use, and **Save logs** includes the process list.
- **`robertn_waze_cluster` 0.11.4** (upstream 0.11.3, was 0.7.2): the settings for the above, with pictures, and a 12 or 24 hour clock.
- **`cockpit-fullview` 1.1.3**: the map settings above.

### Not taken from bmw-apps v0.9.33 and v0.9.34

- Their switch from Waze to Yanosik as the default, and Auto as the cluster map's colours.
- The **OEM** default for their fuel card, which this fork doesn't have.
- Maps on cluster as a required app: it stays optional here.
- `mgu-render`.

### To check in the car

- **After updating,** restart the head unit once: Android Auto on 2.4 GHz Wi-Fi needs it.
- **The main menu** shows no "Action Needed" line about map acceleration.
- **FullView, Comfort Wings and the small stock map** move smoothly and never pause. Judge whether the softer picture at a standstill is acceptable.
- **Comfort Wings:** the window fits the gauges. If its edges run over the panels, try the other gauge type.
- **Waze turn cards & ETA** still appear, and stop after switching the setting off.
- **Yanosik, if you use it:** alerts appear within about a second, and Waze can't be switched on at the same time.
- **EX FACTORY distance** on the Efficiency card matches the car's.
- **Album art** stays on after a song change, and shows the right song's art when you skip quickly.

### Package versions in v0.9.40

- `id7_cockpit_plus`: **0.9.40**
- `cluster-render`: **2.11.0**
- `waze-on-cluster`: **2.21.1**
- `robertn_waze_cluster`: **0.11.4**
- `cockpit-fullview`: **1.1.3**

## v0.9.39

### FullView map

- **The map no longer pauses every second or two while driving.** Since v0.9.37 a moving map goes as a lighter picture, but `cluster-render` still sent a full-quality one whenever its upload budget had room for it. A full-quality FullView picture is about 1.3 MB and holds the link to the cluster for about a quarter of a second, so the moving map stopped briefly each time.
  - `cluster-render` now keeps at most 100 ms of upload in reserve, instead of 250 ms. That is less than one full-quality picture, so a moving map stays on the lighter picture (FullView, Comfort Wings and the small stock map alike), and the sharp picture returns within about a quarter of a second of stopping, as before.
  - The average upload rate is unchanged.
- **Widgets take less upload room from the map.** A widget update now sends only the parts that changed, in up to four pieces, instead of one box around all of them. On the Efficiency card a typical change while driving went from 60–125 KB to about 15 KB.

### Native components

- **`cluster-render` 2.9.14** (upstream 0.9.11, unchanged): the upload reserve above (`upload_burst_ms` 100). `waze-on-cluster` 2.9.14 and `robertn_waze_cluster` 0.7.3 are unchanged; the rebuilt `waze-on-cluster` asks for `cluster-render` 2.9.14.
- Upstream (`robertnisipeanu/idrive-apps`) and bmw-apps have no newer releases.

### To check in the car

- **While driving in FullView,** the map moves without stopping every second or two. It is slightly softer while it moves.
- **At a stop,** the map turns sharp within about a quarter of a second.
- **The widgets** (Efficiency card, media card, speed, turn cards) still update as before, with no leftover pieces of old values.
- **Comfort Wings and the small stock map** move as smoothly as FullView.

### Package versions in v0.9.39

- `id7_cockpit_plus`: **0.9.39**
- `cluster-render`: **2.9.14**
- `waze-on-cluster`: **2.9.14**
- `robertn_waze_cluster`: **0.7.3**
- `cockpit-fullview`: **1.1.0**

## v0.9.38

Brings in `bmw-apps/cockpit-plus-pl` v0.9.32 and the latest native components from `robertnisipeanu/idrive-apps`. Hyperionism has no new release.

### New map mode: Comfort Wings (from bmw-apps)

- **Full-screen CarPlay map host → Comfort Wings Map:** the map sits between the side panels of the cluster's Comfort layout, in a curved window fitted to their inner edges. A cut-out keeps the stock digital speed and its "km/h" visible, and the edges fade over 50 px. Cockpit+'s widgets stay as in FullView.
- The Cockpit+ speed readout on **Auto** stays off in this mode, since the stock speed shows through.
- It needs `cluster-render` 2.9.13 (this release). With an older one, Cockpit+ leaves the map in its small stock slot.

### FullView and Comfort Wings

- **After a stock pop-up, the map waits 5 seconds before covering the cluster again** (from bmw-apps). When the cluster shows a pop-up of its own (Traffic Camera Information, the audio source list) or a phone call takes over, the map steps back to its small stock slot, and now returns 5 seconds later instead of at once, so a short pop-up isn't covered again right away.
- **While BMW's own navigation guides a route, the map steps aside** on the cluster and the HUD (`waze-on-cluster` 0.16.7), so BMW's map and route show. It comes back when the route ends. CarPlay and Android Auto routes never hide it.
  - In FullView or Comfort Wings the cluster then shows its stock content under Cockpit+'s widgets, and the Auto speed readout hides, as when the phone isn't connected.
  - Maps on cluster shows **Hidden while BMW navigation guides**.
- **The map's upload adapts to the link to the cluster** (`cluster-render` 0.9.8–0.9.11). It slows down when the cluster answers late or briefly stops taking data, and speeds up again once it keeps up. If the cluster stops answering mid-drive, later drives start a step slower, so a cluster that can't keep up stops losing the map.

### Settings

- **Bottom-right indicator → Coolant only** (from bmw-apps). It turns red at the **Coolant red warning temp**.
- **HUD headway horizontal offset** and **HUD headway vertical offset** (from bmw-apps) move the lead-car headway badge on its own, over a much wider range than the HUD offsets. In the **Widget Position Studio**, **Widget to adjust** has a matching entry, **Lead-car headway (HUD)**. The **Adjust HUD position (free X/Y)...** button still opens **HUD telemetry & nav**; bmw-apps changed it to open the headway badge.
- **Efficiency card:** a plug-in hybrid running on fuel now reads **HYBRID DRIVE** under the value instead of GAS ENGINE (from bmw-apps).

### Not taken from bmw-apps v0.9.32

- **Their Trip and Fuel pages,** with a fuel card style setting (Simple: average + instant, or OEM). This fork keeps the Efficiency card it has had since v0.9.35. bmw-apps' OEM style is the same Hyperionism gauge, moved down, without the bottom row.
- **The gauge's spring-animated bar.** It repaints the right widget up to 25 times a second while the bar moves, which is most of the time while driving, and that would take upload room from the map (see v0.9.37).
- **Their media and Android Auto fixes, sleep guard and trip computer reads:** the same Hyperionism v0.9.29 changes this fork brought in with v0.9.35, so nothing changes here.
- **Their own fix for FullView not starting with the car** (a transparent anchor layer): the same fix as this fork's since v0.9.32. Ours is kept, now also for Comfort Wings, and moved from z 1 to z 10 so the map keeps its place over other apps' lower layers.

### Polish

- The Efficiency card's tags use bmw-apps' Polish (by a native speaker) instead of this fork's own: EV DRIVE → JAZDA ELEKTRYCZNA, GAS ENGINE → CHWILOWE, HYBRID DRIVE and EV REGEN unchanged. COASTING keeps TOCZENIE, because this card also shows "COASTING - FUEL CUT" and ŻEGLOWANIE already stands for SAILING.

### Native components

- **`cluster-render` 2.9.13** (upstream 0.9.11, was 0.9.7): the upload changes above, and bmw-apps' Comfort Wings mask (`mask_mode` 3) in the map shaders.
- **`waze-on-cluster` 2.9.14** (upstream 0.16.9, was 0.16.6):
  - the map steps aside for BMW's own routes (0.16.7);
  - **Save logs** adds `wifi-power.txt`: the car's Wi-Fi and P2P power changes and the Wi-Fi chip's failures, which show why wireless CarPlay or Android Auto dropped (0.16.8, 0.16.9).
  - Its link to the navigation now always starts, not only once its own turn card is on. Cockpit+'s Waze reader therefore also stands down for the car's route box when that turn card is off, as it already did with the turn card on.
- **`robertn_waze_cluster` 0.7.3** (upstream 0.7.2): the **Hidden while BMW navigation guides** status.

### To check in the car

- **Comfort Wings:** the map fills the space between the panels with clean, faded edges; the stock speed and "km/h" are fully visible; switching the BC page off keeps the map.
- **After a stock pop-up** (the audio source list, for example), the map comes back after about 5 seconds, in FullView and in Comfort Wings.
- **A BMW navigation route in FullView:** the map steps aside and the cluster stays readable with Cockpit+'s widgets over BMW's map; the map returns when the route ends. With a CarPlay or Waze route, the map stays.
- **The FullView map still moves smoothly** with `cluster-render`'s new upload control. If it gets slower over a drive, or from one drive to the next, note it.
- **The FullView edge fade** still looks as before.
- **HUD headway badge:** it follows the new offsets, and **Adjust HUD position (free X/Y)...** still moves the HUD telemetry.
- **Plug-in hybrids:** HYBRID DRIVE shows under the value while the engine runs.

### Package versions in v0.9.38

- `id7_cockpit_plus`: **0.9.38**
- `cluster-render`: **2.9.13**
- `waze-on-cluster`: **2.9.14**
- `robertn_waze_cluster`: **0.7.3**
- `cockpit-fullview`: **1.1.0**

## v0.9.37

### FullView map

- **The map updates faster while it moves.** Since v0.9.35 every map update was a full-quality picture, and the link to the instrument cluster can carry only about four of those a second, so a moving map lagged. A picture that doesn't fit now goes as a lighter version first, and the full-quality one follows as soon as there is room or the map stops. While driving the map is about three times smoother, slightly softer only during fast movement, and just as sharp when it is still (as up to v0.9.34).
- **Reading Waze's turn card and arrival time no longer holds up the map.** It now happens on its own thread in `waze-on-cluster`, instead of between map frames four times a second.

### Less background work for what is switched off

Cockpit+ no longer reads data or runs timers for features that are off:

- With **Waze turn cards & ETA** off, or with no turn card, ETA capsule or HUD navigation on, `waze-on-cluster` stops capturing the centre screen and reading Waze from it.
- With the **Media** card off, the media players and album art are no longer followed, even when the Efficiency card is on.
- In **Pure Stock** map mode, nothing is read for the right widget, cabin temperature or Vehicle health card, which that mode doesn't show.
- The Efficiency card no longer starts 12V and gearbox diagnostic requests, which only the Vehicle health card and the corner readouts show.
- The engine's fuel rate is requested only while an efficiency figure is shown (Efficiency card, an "efficiency" line below the speed or on the HUD, or the PHEV engine charge bar).
- The digital speed refresh, the HUD lane animation and the Cockpit+ menu's status line only run while they are on screen.

### Fixed

- **HUD during navigation: Hide HUD metrics during entire active route** now works when the display target is **HUD only**. Before, the HUD never hid in that combination.

### Native components

- **`waze-on-cluster`** 2.9.13 (upstream 0.16.6, unchanged): the map and Waze changes above. `cluster-render` and `robertn_waze_cluster` are unchanged.
- Not included yet: upstream `waze-on-cluster` 0.16.7 (14 December), which takes the map off the cluster while BMW's own navigation guides a route.

### To check in the car

- The FullView map moves smoothly while driving and is sharp again within a moment of stopping.
- Waze turn cards and the ETA capsule still appear during a Waze route.
- With **Waze turn cards & ETA** off, Waze cards stay away. Switched back on, they return within a few seconds.
- With the Media card off and the Efficiency card on, pressing BC still cycles the right widget.

### Package versions in v0.9.37

- `id7_cockpit_plus`: **0.9.37**
- `cluster-render`: **2.9.12**
- `waze-on-cluster`: **2.9.13**
- `robertn_waze_cluster`: **0.7.2**
- `cockpit-fullview`: **1.1.0**

## v0.9.36

- **New setting: Media card scroll long titles** (on by default). With it off, a title too long for the media card no longer slides back and forth. It shows at the smallest size, cut off with "..." where it stops fitting. Titles that fit are unchanged.
- No new upstream releases: `bmw-apps/cockpit-plus-pl` is still at v0.9.31, Hyperionism at v0.9.29 and `robertnisipeanu/idrive-apps` at the commit v0.9.35 was built from. The other packages are unchanged.
- **To check in the car:** with the setting off, a long title stays still and ends in "..." without running into the art or the time left. Lyrics shown as the title behave the same way.

### Package versions in v0.9.36

- `id7_cockpit_plus`: **0.9.36**
- `cluster-render`: **2.9.12**
- `waze-on-cluster`: **2.9.12**
- `robertn_waze_cluster`: **0.7.2**
- `cockpit-fullview`: **1.1.0**

## v0.9.35

Brings in `bmw-apps/cockpit-plus-pl` v0.9.31 and Hyperionism v0.9.29, and updates the native components.

### Right widget (BC pages)

- **New Efficiency card**, in place of the Trip and Fuel pages (from Hyperionism):
  - A curved gauge in the style of BMW's own, with the current consumption and a Ø mark for the average.
  - The average and distances follow the period chosen in the car's trip computer (Since start, Since refuel, Individual, ...), whose name shows at the top left.
  - A row with coasting distance (or driving time), average speed and trip distance. Plug-in hybrids show the eDrive distance; electric cars the EV range when coasting isn't known.
  - Electrified cars show eDrive, regeneration and why the engine started. Combustion cars use orange.
  - The total mileage page and its **Total mileage font size** setting are gone. The setting **Right widget: Trip & fuel** is now **Right widget: Efficiency & trip**.
- **New Vehicle health & tires card**, in place of **Tire pressure & alerts** (from Hyperionism): a drawing of the car with the four tire pressures and temperatures, and 12V, oil (or the high-voltage battery) and gearbox (or charge level) below it. Anything out of range is highlighted, and alerts show on the same card.
- **Coloured media card** (from Hyperionism), in place of the grey and red stock look:
  - The progress bar, the note icon and the glow behind it are orange on combustion cars and cyan on electrified ones, and amber while paused.
  - The time left shows above the right end of the bar, with "PAUSED" in front of it while paused.
  - Without art, the note icon sits on a dark tile.
  - The title, artist and bar sit a little higher, clear of the stock scale below the card.
  - New setting **Media card show album line** (off by default) adds the album under the artist.
  - **Subtle black outline** is thinner, and now applies to the media card only; with it off, the text has Hyperionism's soft shadow. The new cards have their own outline.

### Media

- **Pause is shown correctly** (from Hyperionism):
  - Until playback is confirmed, a track shows as paused, and a paused track stays paused when the head unit sends its details again.
  - Players that report "idle" or "stopped" are understood. When the head unit's progress stops for a few seconds, the track shows as paused.
- **After a phone disconnects**, the card shows "No Media Playing" after 5 seconds instead of the last track.
- "No active entertainment source" and similar texts are no longer shown as a track title.
- **Android Auto:** the title no longer turns into the album name, and the album comes from the third line.
- **More album art reaches the card:**
  - art sent inside the player's own track details;
  - cover files given as `file://` addresses or with encoded characters;
  - JPEG files with padding bytes;
  - single-part covers without a size.
- **Art inside a player's own track details stays for the whole track,** like Android Auto's cover files since v0.9.34.

### Cluster

- **Adjustable red warning temperatures** for oil, coolant and gearbox, in **Units & Thresholds** (from Hyperionism). The defaults are the same as before (118, 108 and 105 °C).
  - Hot oil and gearbox now show red, like coolant, instead of amber.
  - The gearbox warning alert uses the same temperature.
- **The speed readout no longer flickers** between two numbers (53/54) at a steady speed (from bmw-apps). The calibration is unchanged.
- **Waze turn cards read street names better:** the name shown is the one most frames of the last 2 seconds agree on (from bmw-apps).
- **The cluster map is sharper:** waze-on-cluster sends exact pictures instead of softer 4×4 blocks while the map moves, and makes at most 30 pictures a second (from bmw-apps).
- The status line on the Cockpit+ screen starts with the app version.

### Battery

- **The car can go to sleep** (from Hyperionism): 60 seconds after the car is locked and left, or the head unit goes to sleep, Cockpit+ stops sending diagnostic requests. Before, they could keep the car's body module awake. Everything resumes when the car is unlocked or the head unit wakes.

### Native components

- **`cluster-render`** 2.9.12 (upstream 0.9.7):
  - **Less map traffic to the instrument cluster:** only the parts of a map picture that changed are written, a newer phone picture replaces one still waiting without being copied first, and the map's writes are spaced evenly. The head unit does less work per map frame.
  - On iDrive 7, **Hide BMW's turn box** keeps working after repeated seat-belt warnings.
  - An invalid upload limit in its settings is reported at startup.
- **`waze-on-cluster`** 2.9.12 (upstream 0.16.6): asks cluster-render for those smaller map updates, on the cluster and the HUD. Also the sharper map settings above, and a CarPlay patch saved with upstream's own 1632x720 safe area is moved to Cockpit+'s FullView safe area.
- **`robertn_waze_cluster`** 0.7.2 (upstream 0.7.1, unchanged): only the number changed, to stay above Hyperionism's 0.7.1.
- **`mgu-render` is no longer published here** (as in Hyperionism v0.9.29). Cockpit+ doesn't use it. Robert publishes it himself from `robertnisipeanu/mgu-store`, a source MGU Store comes with, after his own release checks. If you installed it from this source, it stays installed and gets its updates from his.

### To check in the car

- The Efficiency card: the period name matches the one chosen in the car's trip computer, and the Ø average and trip distance match the car's.
- The Vehicle health card: tire pressures, 12V, oil and gearbox look right, and nothing overlaps the stock range labels under the card.
- Media: pause and resume show correctly with CarPlay, Android Auto and Bluetooth, and the art stays for the whole track. The coloured progress bar stays clear of the stock scale under the card.
- The cluster map: as smooth as before while panning, and sharper.
- After locking the car: the car goes to sleep as it did without Cockpit+.

### Package versions in v0.9.35

- `id7_cockpit_plus`: **0.9.35**
- `cluster-render`: **2.9.12**
- `waze-on-cluster`: **2.9.12**
- `robertn_waze_cluster`: **0.7.2**
- `cockpit-fullview`: **1.1.0**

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
