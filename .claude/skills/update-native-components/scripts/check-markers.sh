#!/usr/bin/env bash
# check-markers.sh: checks that every edit of native/fullview-patch.js landed
# in a patched idrive-apps tree. Several patch steps return quietly when a
# file is missing or upstream already does what they want, so a patch run
# that succeeds does not prove each edit is in.
#
#   check-markers.sh <idrive-apps dir>
#
# Keep the list in step with fullview-patch.js when a step is added or changed.
set -euo pipefail
ROOT=${1:?usage: check-markers.sh <idrive-apps dir>}
CR=native/cluster-render
WOC=native/waze-on-cluster
APP=apps/robertn_waze_cluster
S='[[:space:]]*'

# file<TAB>extended regex<TAB>what it shows
MARKERS=$(cat <<EOF
$CR/kit/map_geometry.h	kMaxMapTexWidth = 1632	map texture limit raised to 1632x720
$CR/kit/map_geometry.cpp	kMaxMapTexHeight	map texture check uses the new limit
$CR/src/video_layer.h	masked_quads_	bezel/dial mask state in VideoLayer
$CR/src/video_layer.cpp	if \(ma <= 0\.002\) discard;	mask shaders in the video layer
$CR/src/compositor.cpp	Compositor::mask_effects\(\)	compositor builds the mask effects
$CR/src/server.cpp	"host_mask"	host_mask capability reported to clients
$CR/src/video_layer.cpp	float sdCh = 	Comfort Wings mask shape (mask_mode 3)
$CR/src/video_layer.cpp	mask_block_shader\(bool indexed\)	mask for direct and indexed blocks (always_packed)
$CR/src/video_layer.cpp	float sideW = 544\.0	Comfort Wings mask for the 260 km/h gauges (mask_mode 4)
$CR/src/server.cpp	32, 4, 160\}	mask_mode 4 accepted from clients
$CR/cluster-render.conf	^${S}upload_burst_ms${S}=${S}100	conf: upload burst below one exact map picture
$CR/src/server.cpp	"host_mask_wings"	Comfort Wings mask revision reported to clients
$CR/src/map_upload.h	COCKPIT_WIDE_MAP_UPLOAD	generalized MapUpload dictionary sizes (1632x540, 896x496, 1632x720)
$CR/src/map_upload.cpp	COCKPIT_WIDE_MAP_UPLOAD	runtime-sized MapUpload::encode and delta planner
$CR/src/video_layer.h	kPackThreads = 2;	2-thread block packing cap for 4-core MGU
$CR/src/video_layer.cpp	PartialPackPool	2-thread run-aware partial block packing in write_packed()
$CR/src/video_layer.cpp	wide_map_block_shader\(\)	wide indexed map block shader (kWideMapLookup)
$CR/src/compositor.cpp	wide_map_fx_	compositor compiles wide indexed shaders for non-1088x480 maps
$CR/component.json	"uninstallable": true	cluster-render uninstallable
$WOC/waze-on-cluster.conf	^${S}tex_size${S}=${S}1632x720	conf: 1632x720 texture
$WOC/waze-on-cluster.conf	^${S}target_fps${S}=${S}20	conf: 20 fps cluster map target
$WOC/waze-on-cluster.conf	^${S}picture_fps${S}=${S}20	conf: 20 fps decoder picture cap
$WOC/waze-on-cluster.conf	^${S}waze_nav${S}=${S}1	conf: Waze extractor on
$WOC/src/packet_queue.h	COCKPIT_PQ_BATCH_WAKE	PacketQueue batches cv_.notify_one() on 0->1 transitions
$WOC/src/main.cpp	fs\.state != "idle" && fs\.state != "off"	ID7 slow-polls (1000 ms) when cluster and HUD are both off
$WOC/src/keys.cpp	"waze_nav"	waze_nav config keys defined
$WOC/src/main.cpp	WazeNavExtractor	Waze extractor wired into main.cpp
$WOC/src/main.cpp	COCKPIT_VISION_MODE	Cockpit+ switches the Waze reader (vision_mode_path)
$WOC/src/main.cpp	feed\.set_cockpit_hud_off\(	Cockpit+ switches the HUD map (hud_map_mode_path)
$WOC/src/map_feeds.cpp	!bmw_route_ && !cockpit_hud_off_	the HUD map obeys that switch
$WOC/test/map_feed_test.cpp	set_cockpit_hud_off	upstream test extended for that switch
$WOC/src/main.cpp	const bool someip_guided = 	extractor priority (someip_guided)
$WOC/src/main.cpp	read_cockpit_vision_mode\(	Cockpit+'s vision mode picks the reader
$WOC/src/map_feed.cpp	COCKPIT_NATIVE_MAP_ZOOM	native map zoom
$WOC/Makefile	src/waze_nav_vision\.cpp	extractor in WOC_SRC
$WOC/Makefile	^[$][(]BUILD[)]/host/waze_nav_vision_test: 	extractor test rule
$WOC/src/waze_nav_vision.cpp	WazeNavExtractor	extractor source copied in
$WOC/test/waze_nav_vision_test.cpp	.	extractor test copied in
$WOC/patch/patchd.js	COCKPIT_FULLVIEW_RES	patchd: FullView --res/--safe
$WOC/patch/patchd.js	^${S}cockpitEnsureFullviewFeatures\(\);	patchd: runs cockpit-fullview when it was installed first
$WOC/patch/carplay_patch.js	COCKPIT_PROPORTIONAL_MM	CarPlay screen size in mm
$WOC/patch/carplay_locate.js	COCKPIT_MAP_ONLY_SHOWUI|var SHOWUI_URL = MAP_URL;	map-only ShowUI (ours, or upstream's own)
$WOC/component.json	"uninstallable": true	waze-on-cluster uninstallable
$APP/src/waze_cluster_control.js	'1632x720'	Maps on cluster accepts the FullView geometry
EOF
)

missing=0
while IFS=$'\t' read -r file re what; do
  if [ -f "$ROOT/$file" ] && grep -Eq -- "$re" "$ROOT/$file"; then
    printf 'ok    %-44s %s\n' "$file" "$what"
  else
    printf 'MISS  %-44s %s (no /%s/)\n' "$file" "$what" "$re"
    missing=1
  fi
done <<< "$MARKERS"

# From waze-on-cluster 0.16.0 the turn card can follow the phone's own
# guidance (guidance.on_hook()); the extractor must still stand down only for
# the SOME/IP route box.
if grep -q 'set_hook_socket' "$ROOT/$WOC/src/main.cpp" 2>/dev/null; then
  if grep -q 'someip_guided = guided && server.someip_active() && !guidance.on_hook()' "$ROOT/$WOC/src/main.cpp"; then
    printf 'ok    %-44s %s\n' "$WOC/src/main.cpp" "extractor ignores the phone's own guidance (on_hook)"
  else
    printf 'MISS  %-44s %s\n' "$WOC/src/main.cpp" "someip_guided must exclude guidance.on_hook()"
    missing=1
  fi
fi
exit $missing
