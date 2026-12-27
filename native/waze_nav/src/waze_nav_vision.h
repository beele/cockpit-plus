// SPDX-License-Identifier: GPL-3.0-or-later
/* Waze navigation visual extractor for BMW iDrive 7 MGU (modelled after
 * JustAnotherPU/waze-hud and extended with CarPlay ETA pill extraction,
 * out-of-the-box Roboto-calibrated OCR + icon geometry, and 1632x720
 * FullView scaling).
 *
 * Reads:
 *   1. Center-screen CarPlay Waze Turn Card & bottom-left ETA Pill via
 *      ScreenGrab (/usr/bin/winston-grabber --screen=center).
 *   2. Decoded cluster Waze video stream (I420 atlas) for the white junction
 *      arrow ahead of the chevron (MapArrowReader) and the cyan route ribbon
 *      (RouteTrace).
 *
 * Outputs a structured WazeNavReading snapshot written atomically to
 * /run/waze-on-cluster/waze_nav.json for Cockpit+ (`id7_cockpit_plus`).
 */
#ifndef WOC_WAZE_NAV_VISION_H
#define WOC_WAZE_NAV_VISION_H

#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace woc {

struct GrayImg {
    int w = 0;
    int h = 0;
    std::vector<uint8_t> px;

    GrayImg() = default;
    GrayImg(int w_, int h_, uint8_t fill = 0) : w(w_), h(h_), px((size_t)w_ * h_, fill) {}
    bool empty() const { return w <= 0 || h <= 0 || px.empty(); }
};

struct RgbROI {
    int w = 0;
    int h = 0;
    /* Interleaved RGB (3 bytes/px) so chroma checks distinguish Waze monochrome
     * turn cards & frosted ETA pills from Google Maps / Apple Maps banners. */
    std::vector<uint8_t> rgb;

    RgbROI() = default;
    RgbROI(int w_, int h_) : w(w_), h(h_), rgb((size_t)w_ * h_ * 3, 0) {}
    bool empty() const { return w <= 0 || h <= 0 || rgb.empty(); }
    GrayImg to_luma() const;
};

struct ScreenCropPair {
    RgbROI top;   /* Top-left CarPlay card band (0..740, 0..265 on 1920x720) */
    RgbROI bot;   /* Bottom-left CarPlay ETA pill band (0..740, 555..720 on 1920x720) */
    /* Yanosik crops, filled only when WazeScreenGrab::set_crop_mask enables them: */
    RgbROI yan;   /* Bottom-centre Yanosik popup band (400..1664, 541..701 on 1920x720) */
    RgbROI dock;  /* CarPlay left dock column (0..160, 0..720 on 1920x720) */
    bool valid() const { return !top.empty() && !bot.empty(); }
    bool yan_valid() const { return !yan.empty() && !dock.empty(); }
};

/* Geometry of the Yanosik crops on the 1920x720 centre screen. */
constexpr int kYanosikCropX = 400;
constexpr int kYanosikCropY = 541;   /* kBotCropY2 */
constexpr int kYanosikCropW = 1264;
constexpr int kYanosikCropH = 160;   /* kBotCropH2 */
constexpr int kYanosikDockW = 160;
constexpr int kYanosikDockH = 720;

struct TurnCardReading {
    bool valid = false;
    bool night_card = true;
    std::string maneuver;   /* straight, slight_left, left, sharp_left, uturn_left, ..., roundabout_1..9, arrive, keep_left/right */
    int roundabout_exit = 0;
    std::string distance;   /* e.g. "450 m", "1.2 km", "500 ft", "0.3 mi" */
    int dist_m = -1;
    std::string road;       /* street name */
    std::string shield;     /* highway shield badge if recognized, e.g. "A4", "E411" */
    float icon_score = 0.0f;
    float dist_score = 0.0f;

    bool operator==(const TurnCardReading &o) const {
        return valid == o.valid && maneuver == o.maneuver &&
               roundabout_exit == o.roundabout_exit && distance == o.distance &&
               dist_m == o.dist_m && road == o.road && shield == o.shield;
    }
    bool operator!=(const TurnCardReading &o) const { return !(*this == o); }
};

struct EtaCardReading {
    bool valid = false;
    std::string eta_text;   /* "HH:MM" 24-hour arrival clock */
    int eta_hour = -1;
    int eta_min = -1;
    int remain_sec = -1;    /* remaining duration in seconds, -1 unknown */
    int remain_m = -1;      /* remaining distance in meters, -1 unknown */
    float score = 0.0f;

    bool operator==(const EtaCardReading &o) const {
        return valid == o.valid && eta_text == o.eta_text &&
               remain_sec == o.remain_sec && remain_m == o.remain_m;
    }
    bool operator!=(const EtaCardReading &o) const { return !(*this == o); }
};

struct MapArrowReading {
    bool found = false;
    std::string maneuver;   /* turn direction read from white arrow on cluster map */
    float angle_deg = 0.0f;
    int cx = 0;
    int cy = 0;
};

struct GeoRouteReading {
    bool found = false;
    bool seed_covered = false;
    bool passed = false;
    int bend_x = 0;
    int bend_y = 0;
    std::string bend_side;  /* "", "left", "right" */
    float bend_angle = 0.0f;
    int arc = 0;
    float conf = 0.0f;
    int dist_px = 0;
};

struct WazeNavSnapshot {
    int64_t ts_ms = 0;
    bool live = false;
    bool someip_guided = false;
    bool route = false;
    bool card_visible = false;
    int capture_state = 0;
    uint64_t capture_frames = 0;
    int64_t capture_age_ms = -1;
    std::string source;     /* "card", "hold", "map", "" */
    TurnCardReading card;
    EtaCardReading eta;
    MapArrowReading map_arrow;
    GeoRouteReading geo;
};

struct NamedTemplate {
    std::string label;
    GrayImg img;
};

/* Template bank holding built-in Apache-2.0 Roboto digit/letter templates
 * plus optional user-supplied PGM templates from hud_templates_dir. */
class WazeTemplates {
public:
    WazeTemplates();
    int load_dir(const std::string &dir, std::string *report = nullptr);

    const std::vector<NamedTemplate> &ext_icons() const { return ext_icons_; }
    const std::vector<NamedTemplate> &ext_dists() const { return ext_dists_; }
    const std::vector<NamedTemplate> &ext_strs() const { return ext_strs_; }

    /* out_second/out_second_score (optional): the best template of a different
     * character, so callers can tell a clear match from a near tie. */
    char match_char(const GrayImg &glyph, const char *allowed, float *out_score,
                    float cap_ratio = 1.0f, char *out_second = nullptr,
                    float *out_second_score = nullptr) const;

private:
    struct CharTpl {
        char ch = 0;
        bool tall = true;
        int w = 0;
        int h = 0;
        float rel_h = 1.0f;
        std::vector<float> vec;        /* 16x20 stretched normalized intensities */
        std::vector<float> aspect_vec; /* 16x20 aspect-preserving centered intensities */
    };

    void init_builtin();
    static std::vector<float> normalize_vec(const GrayImg &g, int tw = 16, int th = 20);
    static std::vector<float> normalize_aspect_vec(const GrayImg &g, int tw = 16, int th = 20);

    std::vector<CharTpl> dist_tpls_;
    std::vector<CharTpl> road_tpls_;
    std::vector<NamedTemplate> ext_icons_;
    std::vector<NamedTemplate> ext_dists_;
    std::vector<NamedTemplate> ext_strs_;
};

/* Parse a recognized distance string (e.g. "450 m", "1.2 km", "500 ft",
 * "0,5 mi") into canonical form and meters. Returns false if invalid. */
bool parse_waze_distance(const std::string &raw, std::string *formatted_out, int *meters_out);

/* Parse ETA Row 1 clock ("7:08 arrival", "19:45", "11:30 PM") into HH:MM 24h. */
bool parse_waze_eta_clock(const std::string &raw, std::string *hhmm_out, int *hour_out, int *min_out);

/* Parse ETA Row 2 duration & distance ("39 min · 11 km", "1 h 12 min · 84 km"). */
void parse_waze_eta_remaining(const std::string &raw, int *remain_sec_out, int *remain_m_out);

/* ---- Yanosik (iPhone / CarPlay) popup text helpers ----------------------------------
 * Event_Icon color codes, shared with ICON_COLOR in apps/id7_cockpit_plus/yanosik_catalog.js. */
enum YanosikIconColor : int {
    YANOSIK_COLOR_UNKNOWN = 0,
    YANOSIK_COLOR_YELLOW = 1,
    YANOSIK_COLOR_BLUE = 2,
    YANOSIK_COLOR_GREEN = 3,
    YANOSIK_COLOR_ORANGE = 4,
    YANOSIK_COLOR_RED = 5,
    YANOSIK_COLOR_WHITE = 6,
};

/* One Yanosik popup title of the native event dictionary (mirror of YANOSIK_CATEGORIES in
 * apps/id7_cockpit_plus/yanosik_catalog.js, which is the source of truth). */
struct YanosikDictEntry {
    std::string category;    /* Event_Category id, e.g. "speed_camera" */
    std::string title;       /* Yanosik title as shown in the popup (UTF-8) */
    std::string title_norm;  /* yanosik_normalize_title(title) */
    int icon_color = 0;      /* category Event_Icon color (YanosikIconColor) */
};

/* Comparison form of a popup text row: ASCII lowercase, Polish diacritics folded to their
 * base letter (both cases), other non-ASCII bytes (emoji, arrows, '·', '…') dropped, runs of
 * whitespace collapsed to one space, trimmed. Output is capped at 96 characters. */
std::string yanosik_normalize_title(const std::string &utf8);

/* Every dictionary title in table order (categories without titles, i.e. "other", have none). */
const std::vector<YanosikDictEntry> &yanosik_dictionary();

/* Event_Category from a Standard_Layout title row (Req 5.2-5.4): a dictionary title of
 * normalized length L matches when the Levenshtein distance between it and the first L
 * characters of the normalized title (the whole title when shorter) is <= L/5 (floor).
 * The longest matching title wins (ties: table order). "" when nothing matches. */
std::string yanosik_match_category_by_title(const std::string &title);

/* True when a Distance_First_Layout detail row names section control, i.e. its normalized
 * text contains "ograniczenie" or "dlugosc" with at most one edit (Req 5.8). */
bool yanosik_detail_is_section_control(const std::string &detail);

/* Parse posted speed limit (km/h) from a Distance_First_Layout section_control detail row
 * (e.g. "Ograniczenie: 140 km/hDługość: 13..." or "Ograniczenie: 140 km/hŚrednia: 12...").
 * Returns 0 when no valid limit in [10, 250] is found before length/average fields. */
int yanosik_read_speed_limit(const std::string &detail);

/* Event_Icon disk color (median RGB) to a YanosikIconColor code via HSV hue bands + bright
 * neutral white/light-grey disk; dark or weakly saturated colors are YANOSIK_COLOR_UNKNOWN. */
int yanosik_classify_icon_color(int r, int g, int b);

/* Color-only Event_Category (Req 6.3): yellow speed_camera, blue speed_check, green
 * inspection, orange hazard, white unmarked_police; "" for any other code (Req 6.4). */
std::string yanosik_category_from_color(int icon_color);

/* Leading Yanosik distance of a popup row ("300 m ↖️", "1,1 km"), Req 5.9/5.10: integer
 * metres 1..9999 or kilometres 0.1..99.9 with at most one digit after ',' or '.'. Trailing
 * arrow/emoji bytes are ignored; ft/mi/yd and speeds ("km/h") are rejected. On success
 * stores metres in *meters_out (when non-null) and returns true; otherwise leaves it as is. */
bool yanosik_read_distance(const std::string &row_text, int *meters_out);

/* Yanosik-style distance text for round-trip tests: "650 m" (1..9999 m) or, with as_km,
 * "1,1 km" / "1.1 km" (comma selects ',') for multiples of 100 m in 100..99900; whole
 * kilometres print without a fractional digit ("2 km"). "" for out-of-range input. */
std::string yanosik_format_distance_text(int meters, bool as_km, bool comma);

/* One analysed frame of the Yanosik popup band (read_yanosik_popup_rgb). */
struct YanosikPopupReading {
    bool valid = false;        /* popup found in the band */
    bool night = false;        /* dark (night) popup background */
    int layout = 0;            /* 0 none, 1 Standard_Layout, 2 Distance_First_Layout */
    std::string category;      /* Event_Category; "" when the text could not be read */
    std::string title_raw;     /* OCR of the title row (UTF-8, diagnostics) */
    std::string detail_raw;    /* OCR of the detail row (UTF-8, diagnostics) */
    int dist_m = -1;           /* distance in metres, -1 unknown */
    int speed_limit_kmh = 0;   /* parsed km/h limit for section_control, 0 when unknown */
    int icon_color = 0;        /* YanosikIconColor of the Event_Icon disk */
    float score = 0.0f;        /* mean template score of the distance glyphs, 0 when not read */
};

/* Published Yanosik state written to yanosik_alert.json. */
struct YanosikSnapshot {
    int64_t ts_ms = 0;
    std::string mode = "yanosik";
    bool carplay_visible = false;   /* last analysed frame shows the CarPlay UI */
    int capture_state = 0;
    uint64_t capture_frames = 0;
    int64_t capture_age_ms = -1;
    bool popup_visible = false;     /* popup present in the last analysed frame */
    int layout = 0;                 /* layout of the popup in the last analysed frame */
    std::string title_raw;          /* title row of the last analysed frame (diagnostics) */
    /* Published alert (after the 2-frame debounce); "" / -1 when none. */
    std::string category;
    int dist_m = -1;
    int speed_limit_kmh = 0;
    /* Gating (appended to the JSON after title_raw): */
    bool carplay_session = false;   /* the car reports an open CarPlay stream (alt screen) */
    bool paused = false;            /* the grabber is stopped on purpose */
    std::string pause_reason;       /* "carplay_disconnected" | "carplay_not_on_screen" |
                                     * "cockpit_paused"; "" when not paused */
};

/* Find and read the Yanosik popup in the popup band crop (kYanosikCrop* geometry, RGB). The
 * popup is accepted only when its anchors agree: the app-icon square on the left, a saturated
 * Event_Icon disk of the expected size, the round grey "›" button on the right and white text
 * rows in between. A popup whose text cannot be read comes back valid with category "" and
 * dist_m -1. */
YanosikPopupReading read_yanosik_popup_rgb(const RgbROI &roi, const WazeTemplates &tpls);

/* CarPlay_Visible from the left dock crop (kYanosikDock* geometry, RGB): a dark dock column
 * with the white status-bar clock near its top and at least one app icon below it. */
bool yanosik_carplay_visible_rgb(const RgbROI &dock);

std::string serialize_yanosik_json(const YanosikSnapshot &s);

/* ---- Vision mode control file (written by Cockpit+, apps/id7_cockpit_plus/vision_settings.js) ----
 * One word: "waze", "yanosik", "yanosik_paused" or "off" (plus an optional newline). Cockpit+
 * rewrites it at least every 2 s while it runs (a lease): a file not refreshed for more than
 * kVisionModeLeaseMs means Cockpit+ stopped, crashed or was disabled, and reads as "off". */
constexpr const char *kVisionModeDefaultPath = "/dev/shm/cockpit-vision-mode";
constexpr const char *kVisionModeFallbackPath = "/tmp/cockpit-vision-mode";
constexpr int64_t kVisionModeLeaseMs = 10000;

/* Vision_Mode from the control file's content (D1 / Req 3.10): leading/trailing ASCII
 * whitespace is trimmed; exactly "waze", "yanosik" or "yanosik_paused" select that mode,
 * anything else ("off", empty, unknown word, other case, embedded spaces or NULs) is "off". */
std::string parse_cockpit_vision_mode(const std::string &content);

/* Vision_Mode from the control file's state: a missing file is "off" (D1 / Req 3.10); an
 * existing file whose mtime is more than kVisionModeLeaseMs older than wall_now_ms (both Unix
 * epoch ms) is "off" whatever it says; otherwise parse_cockpit_vision_mode(content). A future
 * mtime (the wall clock jumped back) counts as fresh. */
std::string resolve_cockpit_vision_mode(bool exists, const std::string &content, int64_t mtime_ms,
                                        int64_t wall_now_ms);

/* Read the control file at path and resolve it with resolve_cockpit_vision_mode against
 * wall_clock_ms(). When path is kVisionModeDefaultPath and does not exist, kVisionModeFallbackPath
 * is tried (Cockpit+ uses it on systems without /dev/shm). An existing but unreadable file or one
 * longer than 256 bytes reads as empty content ("off"). *stale_out (optional) is set when an
 * existing file was resolved to "off" because its lease ran out. */
std::string read_cockpit_vision_mode(const std::string &path, bool *stale_out = nullptr);

/* ---- HUD map control file (written by Cockpit+, apps/id7_cockpit_plus/vision_settings.js) ----
 * Fail-open: missing file, unreadable, unknown content, or a file not refreshed for more than
 * kVisionModeLeaseMs resolves to "allow" (obey Mapy Na Zegarach's own HUD setting). Only a
 * fresh file containing "off" suppresses waze-on-cluster's HUD feed. */
constexpr const char *kHudMapModeDefaultPath = "/dev/shm/cockpit-hud-map";
constexpr const char *kHudMapModeFallbackPath = "/tmp/cockpit-hud-map";

std::string parse_cockpit_hud_map_mode(const std::string &content);
std::string resolve_cockpit_hud_map_mode(bool exists, const std::string &content, int64_t mtime_ms,
                                         int64_t wall_now_ms);
std::string read_cockpit_hud_map_mode(const std::string &path, bool *stale_out = nullptr);

/* Wall-clock (Unix epoch) milliseconds. yanosik_alert.json carries this as ts_ms because
 * Cockpit+ compares it with Date.now(); the main loop's now_ms() is CLOCK_MONOTONIC. */
int64_t wall_clock_ms();

/* Classify a Waze turn card maneuver icon (white/dark foreground over card bg). */
std::string classify_waze_icon(const GrayImg &icon_norm, const WazeTemplates &tpls,
                               int *roundabout_exit_out, float *score_out,
                               const GrayImg *icon_mid_gray = nullptr);

/* Read CarPlay Waze Turn Card from an RGB or Gray crop (auto-locates dark/light
 * monochrome banner, extracts icon, distance, shield, street name). */
TurnCardReading read_waze_turn_card_rgb(const RgbROI &roi, const WazeTemplates &tpls);
TurnCardReading read_waze_turn_card_gray(const GrayImg &roi, const WazeTemplates &tpls);

/* Read CarPlay Waze bottom-left ETA pill from an RGB or Gray crop. */
EtaCardReading read_waze_eta_card_rgb(const RgbROI &roi, const WazeTemplates &tpls);
EtaCardReading read_waze_eta_card_gray(const GrayImg &roi, const WazeTemplates &tpls);

/* Read Waze's white turn arrow painted ahead of the chevron on the cluster map I420 Y plane. */
MapArrowReading read_waze_map_arrow(const uint8_t *y_plane, int w, int h);

/* Trace Waze's cyan route ribbon ahead of the chevron on an I420/yuv_atlas frame. */
GeoRouteReading trace_waze_cluster_route(const uint8_t *atlas, int w, int h);

/* Async center-screen grabber spawning /usr/bin/winston-grabber on MGU.
 * Never throws; degrades cleanly when winston-grabber is absent. */
class WazeScreenGrab {
public:
    WazeScreenGrab(std::string fifo_path = "/run/waze-on-cluster/grab.bgra",
                   int fps = 4,
                   std::string grabber_bin = "/usr/bin/winston-grabber");
    ~WazeScreenGrab();

    void set_enabled(bool on);
    bool running() const { return running_.load(); }
    int state() const { return state_.load(); }
    bool take(ScreenCropPair *out);

    /* Which crops the worker cuts out of each frame: the Waze turn card + ETA pill (top/bot,
     * default on) and the Yanosik popup band + dock (yan/dock, default off). Takes effect with
     * the next frame; a frame whose crops are all off is still counted but carries no pixels. */
    void set_crop_mask(bool waze_crops, bool yan_crops);

private:
    void worker();

    std::string fifo_path_;
    int fps_;
    std::string bin_path_;
    std::atomic<bool> waze_crops_{true};
    std::atomic<bool> yan_crops_{false};
    std::atomic<bool> wanted_{false};
    std::atomic<bool> stop_{false};
    std::atomic<bool> running_{false};
    std::atomic<int> state_{0};
    std::thread th_;
    std::mutex mu_;
    ScreenCropPair latest_;
    bool has_new_ = false;
    bool logged_missing_ = false;
};

/* Orchestrates ScreenGrab + Card/ETA readers + Cluster MapArrow/RouteTrace
 * + 2-frame debounce + 3s card hold, producing compact JSON for Cockpit+. */
/* Street-name consensus over the turn-card frames of the last 2 s (waze_nav_vision.cpp). */
class RoadConsensus {
public:
    std::string feed(const std::string &maneuver, const std::string &road, int64_t now_ms);
    void reset() { votes_.clear(); shown_.clear(); maneuver_.clear(); }
private:
    struct Vote { std::string road; int64_t ms; };
    std::vector<Vote> votes_;
    std::string shown_;
    std::string maneuver_;
};
class WazeNavExtractor {
public:
    WazeNavExtractor(bool enabled = true, int grab_fps = 4,
                     const std::string &templates_dir = "/var/opt/waze-on-cluster/hud-templates",
                     const std::string &grab_fifo = "/run/waze-on-cluster/grab.bgra");
    ~WazeNavExtractor();

    void set_templates_dir(const std::string &dir);
    void update_cluster_frame(const uint8_t *atlas, int w, int h, int64_t now_ms);
    void tick(bool live, bool someip_guided, int64_t now_ms);

    std::string status_json(int64_t now_ms) const;
    WazeNavSnapshot snapshot() const { return snap_; }

    /* The grabber and template bank are shared with YanosikReader (one screen capture only). */
    WazeScreenGrab &grab() { return grab_; }
    const WazeTemplates &templates() const { return tpls_; }

    /* Vision mode "yanosik": drop all Waze readings and skip the turn card, ETA, map arrow and
     * route readers until the next tick(), without touching the shared grabber. */
    void suspend(int64_t now_ms);

    /* Vision mode "off" (Req 3.9): suspend() plus stopping the shared grabber, so the centre
     * screen is no longer captured. The next tick() resumes as usual. */
    void idle(int64_t now_ms);

private:
    void reset_readings(bool clear_map);

    bool enabled_;
    bool suspended_ = false;
    int64_t last_grab_ms_ = -1;
    int64_t last_map_ms_ = -1;
    uint64_t capture_frames_ = 0;
    int64_t card_hold_until_ms_ = 0;

    WazeTemplates tpls_;
    WazeScreenGrab grab_;

    /* 2-frame debounce state */
    TurnCardReading pending_card_;
    int card_agree_ = 0;
    TurnCardReading held_card_;

    EtaCardReading pending_eta_;
    int eta_agree_ = 0;

    int miss_card_streak_ = 0;
    bool route_confirmed_ = false;
    int64_t route_confirmed_until_ms_ = 0;
    RoadConsensus road_vote_;
    WazeNavSnapshot snap_;
};

std::string serialize_waze_nav_json(const WazeNavSnapshot &s);

/* Yanosik popup reader (vision modes "yanosik" and "yanosik_paused").
 *
 * It borrows the WazeScreenGrab and WazeTemplates owned by WazeNavExtractor (grab() and
 * templates()), so there is still one winston-grabber process and one template bank. Only one
 * reader runs per loop tick: in the yanosik modes the main loop calls WazeNavExtractor::suspend(),
 * set_cockpit_paused() and YanosikReader::tick(); in the other modes it calls set_enabled(false)
 * here, then the Waze tick as before ("waze") or WazeNavExtractor::idle() ("off").
 * set_enabled(true) switches the grabber crops to the popup band + dock (the grabber itself is
 * started by tick() when the gate allows it); set_enabled(false) restores the Waze crops and
 * clears the published alert, leaving the grabber's on/off state to WazeNavExtractor::tick.
 *
 * Grabber gate (checked in this order every tick, see step_gate()):
 *   1. carplay_disconnected: the car reports no CarPlay stream. Grabber stopped, published alert
 *      withdrawn (the phone is gone), backoff forgotten.
 *   2. cockpit_paused: Cockpit+ wrote "yanosik_paused". Grabber stopped, no probing, published
 *      alert held (carplay_visible/popup_visible false, Req 7.7). Unpausing grabs at once.
 *   3. carplay_not_on_screen (backoff): kYanosikOffscreenFrames analysed frames in a row without
 *      CarPlay on the centre screen stop the grabber; the alert is held. Every
 *      kYanosikProbeIntervalMs (counted from the end of the previous probe) the grabber runs for
 *      one frame; a probe frame showing CarPlay resumes normal grabbing (the grabber stays on), any
 *      other probe frame or no frame within kYanosikProbeTimeoutMs stops it again.
 *   Otherwise the grabber runs and every frame goes through feed_frame().
 *
 * Both pointers may be null: tests drive step_gate()/feed_frame() (or feed_reading()) directly
 * with their own clock. */
constexpr int kYanosikOffscreenFrames = 3;
constexpr int64_t kYanosikProbeIntervalMs = 5000;
constexpr int64_t kYanosikProbeTimeoutMs = 3000;

class YanosikReader {
public:
    YanosikReader(WazeScreenGrab *grab, const WazeTemplates *tpls);

    void set_enabled(bool on);
    bool enabled() const { return enabled_; }

    /* "yanosik_paused" from Cockpit+ (set before every tick). Leaving the pause clears any
     * backoff, so grabbing resumes immediately. */
    void set_cockpit_paused(bool paused);

    /* One loop tick: step_gate(), start/stop the grabber accordingly, analyse at most one new
     * grabbed frame with feed_frame(). carplay_session: the car reports an open CarPlay stream
     * (main loop: CarPlay's alternate-screen connection, see fullview-patch.js). Not gated by
     * SOME/IP guidance (Req 3.13). */
    void tick(bool carplay_session, int64_t now_ms);

    /* Clock-driven gate: updates the pause state and returns whether the grabber should run in
     * this tick (also for a probe frame). */
    bool step_gate(bool carplay_session, int64_t now_ms);

    /* One analysed frame while the gate lets the grabber run: feed_reading() plus the
     * not-on-screen streak / probe verdict. Ignored while the gate keeps the grabber stopped. */
    void feed_frame(const YanosikPopupReading &r, bool carplay_visible, int64_t now_ms);

    /* Debounce/publication step for one analysed frame (Req 7.1-7.7). */
    void feed_reading(const YanosikPopupReading &r, bool carplay_visible, int64_t now_ms);

    bool grab_wanted() const { return grab_wanted_; }
    bool backoff() const { return backoff_; }
    bool probing() const { return backoff_ && probe_started_ms_ >= 0; }
    int64_t next_probe_ms() const { return backoff_ ? next_probe_ms_ : -1; }
    uint64_t probes_started() const { return probes_; }
    uint64_t probe_timeouts() const { return probe_timeouts_; }

    std::string status_json(int64_t now_ms) const;
    YanosikSnapshot snapshot() const { return snap_; }

private:
    void clear_state();
    void reset_debounce();
    void reset_backoff();
    void set_pause(const char *reason);   /* nullptr: not paused */
    void hide_frame_state();

    WazeScreenGrab *grab_;
    const WazeTemplates *tpls_;
    bool enabled_ = false;
    bool cockpit_paused_ = false;
    bool grab_wanted_ = false;
    bool grab_on_ = false;            /* last state requested from the grabber by tick() */
    uint64_t capture_frames_ = 0;
    int64_t last_grab_ms_ = -1;
    int64_t absent_since_ms_ = -1;    /* first CarPlay frame of the current run without the popup */
    std::string pending_category_;    /* candidate of the previous readable frame */
    int pending_dist_m_ = -1;
    int agree_ = 0;
    int pending_speed_limit_kmh_ = 0;
    int speed_limit_agree_ = 0;
    int offscreen_streak_ = 0;        /* analysed frames in a row without CarPlay on screen */
    bool backoff_ = false;
    int64_t next_probe_ms_ = -1;
    int64_t probe_started_ms_ = -1;   /* >= 0 while a probe frame is awaited */
    uint64_t probes_ = 0;
    uint64_t probe_timeouts_ = 0;
    YanosikSnapshot snap_;
};

}  // namespace woc

#endif
