// SPDX-License-Identifier: GPL-3.0-or-later
/* Self-contained host tests for waze_nav_vision (compiled into waze-on-cluster make test). */
#include "waze_nav_vision.h"
#include "card_font.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <sys/stat.h>
#include <sys/time.h>
#include <unistd.h>
#include <vector>

using namespace woc;

static int failures = 0;

static void ok(const char *name, bool cond)
{
    std::printf("%-4s %s\n", cond ? "ok" : "FAIL", name);
    if (!cond) failures++;
}

static void draw_str_roboto(GrayImg *dst, const CardFont &f, const std::string &s, int x0, int baseline_y, uint8_t fg = 255)
{
    int x = x0;
    int last_x0 = -1, last_x1 = -1, last_y0 = 0;
    for (unsigned char ch : s) {
        if (ch == ' ') { x += f.px / 3; continue; }
        /* \x01 / \x02: an acute / a dot over the previous glyph (Polish 'ó', 'ż') */
        if ((ch == 1 || ch == 2) && last_x0 >= 0) {
            int cx = (last_x0 + last_x1) / 2;
            for (int k = 0; k < 5; k++)
                for (int t = 0; t < 2; t++) {
                    int px = ch == 1 ? cx - 1 + k / 2 + t : cx - 1 + (k % 3);
                    int py = ch == 1 ? last_y0 - 3 - k : last_y0 - 4 - (k / 3) - t;
                    if (px >= 0 && px < dst->w && py >= 0 && py < dst->h) dst->px[py * dst->w + px] = fg;
                }
            continue;
        }
        const CardGlyph *g = card_glyph(f, ch);
        if (!g) { x += f.px / 3; continue; }
        last_x0 = x + g->x;
        last_x1 = x + g->x + g->w - 1;
        last_y0 = baseline_y + g->y;
        for (int gy = 0; gy < g->h; gy++) {
            for (int gx = 0; gx < g->w; gx++) {
                uint8_t c = card_glyph_px(f, *g, gx, gy);
                if (c < 30) continue;
                int px = x + g->x + gx, py = baseline_y + g->y + gy;
                if (px >= 0 && px < dst->w && py >= 0 && py < dst->h) {
                    int val = (fg * c) / 255;
                    dst->px[py * dst->w + px] = (uint8_t)std::max<int>(dst->px[py * dst->w + px], val);
                }
            }
        }
        x += (g->adv16 + 8) / 16;
    }
}

static void draw_thick_line(GrayImg *g, int x0, int y0, int x1, int y1, int rad, uint8_t v = 255)
{
    int steps = std::max(std::abs(x1 - x0), std::abs(y1 - y0)) + 1;
    for (int i = 0; i <= steps; i++) {
        float t = (float)i / steps;
        int cx = (int)std::lround(x0 + (x1 - x0) * t);
        int cy = (int)std::lround(y0 + (y1 - y0) * t);
        for (int dy = -rad; dy <= rad; dy++) {
            for (int dx = -rad; dx <= rad; dx++) {
                if (dx * dx + dy * dy > rad * rad) continue;
                int px = cx + dx, py = cy + dy;
                if (px >= 0 && px < g->w && py >= 0 && py < g->h)
                    g->px[py * g->w + px] = std::max(g->px[py * g->w + px], v);
            }
        }
    }
}

static void draw_synthetic_arrow(GrayImg *g, const std::string &kind)
{
    int w = g->w, h = g->h;
    int cx = w / 2, bot = h - 10;
    if (kind == "straight") {
        draw_thick_line(g, cx, bot, cx, 12, 4);
        draw_thick_line(g, cx, 10, cx - 12, 24, 3);
        draw_thick_line(g, cx, 10, cx + 12, 24, 3);
    } else if (kind == "left") {
        draw_thick_line(g, cx + 12, bot, cx + 12, h / 2 - 4, 4);
        draw_thick_line(g, cx + 12, h / 2 - 4, 12, h / 2 - 4, 4);
        draw_thick_line(g, 10, h / 2 - 4, 22, h / 2 - 14, 3);
        draw_thick_line(g, 10, h / 2 - 4, 22, h / 2 + 6, 3);
    } else if (kind == "right") {
        draw_thick_line(g, cx - 12, bot, cx - 12, h / 2 - 4, 4);
        draw_thick_line(g, cx - 12, h / 2 - 4, w - 12, h / 2 - 4, 4);
        draw_thick_line(g, w - 10, h / 2 - 4, w - 22, h / 2 - 14, 3);
        draw_thick_line(g, w - 10, h / 2 - 4, w - 22, h / 2 + 6, 3);
    } else if (kind == "slight_left") {
        draw_thick_line(g, cx + 10, bot, cx + 10, h * 55 / 100, 4);
        draw_thick_line(g, cx + 10, h * 55 / 100, cx - 16, 16, 4);
        draw_thick_line(g, cx - 16, 16, cx - 2, 18, 3);
    } else if (kind == "sharp_right") {
        draw_thick_line(g, 20, bot, 20, 20, 4);
        draw_thick_line(g, 20, 20, w - 14, h - 18, 4);
        draw_thick_line(g, w - 14, h - 18, w - 16, h - 32, 3);
    } else if (kind == "uturn_left") {
        draw_thick_line(g, w - 18, bot, w - 18, 22, 4);
        draw_thick_line(g, w - 18, 22, 20, 22, 4);
        draw_thick_line(g, 20, 22, 20, bot - 8, 4);
        draw_thick_line(g, 20, bot - 4, 12, bot - 16, 3);
        draw_thick_line(g, 20, bot - 4, 28, bot - 16, 3);
    } else if (kind == "roundabout_1") {
        int r = 20;
        for (int deg = 0; deg < 360; deg += 4) {
            double a = deg * 3.14159265 / 180.0;
            int px = (int)std::lround(cx + r * std::cos(a));
            int py = (int)std::lround(h * 45 / 100 + r * std::sin(a));
            draw_thick_line(g, px, py, px, py, 3, (deg <= 120 || deg >= 250) ? 255 : 95);
        }
        draw_thick_line(g, cx, bot, cx, h * 45 / 100 + r, 3, 255);
        draw_thick_line(g, cx + r, h * 45 / 100, w - 8, h * 45 / 100, 4, 255);
    } else if (kind.compare(0, 14, "roundabout_num") == 0) {
        int r = 20;
        int rcy = h / 2 - 4;
        for (int deg = 0; deg < 360; deg += 2) {
            double a = deg * 3.14159265 / 180.0;
            int px = (int)std::lround(cx + r * std::cos(a));
            int py = (int)std::lround(rcy + r * std::sin(a));
            /* Match Waze CarPlay shaded circular ring (bright white arc + dimmer grey segments) */
            uint8_t col = ((deg >= 25 && deg <= 75) || (deg >= 195 && deg <= 240)) ? 75 : 245;
            draw_thick_line(g, px, py, px, py, 2, col);
        }
        std::string d = (kind.size() > 15) ? kind.substr(15) : "1";
        const CardFont &df = card_font_road();
        const CardGlyph *dg = card_glyph(df, (uint8_t)d[0]);
        int dw = dg ? (dg->adv16 + 8) / 16 : 8;
        int dh = dg ? dg->h : 14;
        draw_str_roboto(g, df, d, cx - dw / 2, rcy + dh / 2, 255);
    } else if (kind == "arrive") {
        for (int r = 0; r < 3; r++)
            for (int c = 0; c < 4; c++)
                if ((r + c) % 2 == 0)
                    draw_thick_line(g, 20 + c * 12, 16 + r * 12, 24 + c * 12, 20 + r * 12, 4, 255);
    }
}

static RgbROI make_card_scene(const std::string &kind, const std::string &dist, const std::string &road,
                              bool night, bool google_green = false, const std::string &road2 = "")
{
    RgbROI roi(740, 265);
    /* Map background around card */
    for (size_t i = 0; i < roi.rgb.size(); i += 3) {
        roi.rgb[i] = 40; roi.rgb[i + 1] = 85; roi.rgb[i + 2] = 95;
    }
    int bx0 = 132, by0 = 16, bw = 538, bh = 186;
    uint8_t br = google_green ? 15 : (night ? 0 : 250);
    uint8_t bg = google_green ? 95 : (night ? 0 : 250);
    uint8_t bb = google_green ? 52 : (night ? 0 : 250);
    for (int y = by0; y < by0 + bh; y++) {
        for (int x = bx0; x < bx0 + bw; x++) {
            size_t o = ((size_t)y * roi.w + x) * 3;
            roi.rgb[o] = br; roi.rgb[o + 1] = bg; roi.rgb[o + 2] = bb;
        }
    }

    GrayImg icon(92, 92, 0);
    draw_synthetic_arrow(&icon, kind);
    for (int y = 0; y < icon.h; y++) {
        for (int x = 0; x < icon.w; x++) {
            uint8_t v = icon.px[y * icon.w + x];
            if (v > 20) {
                int px = bx0 + 20 + x, py = by0 + 12 + y;
                size_t o = ((size_t)py * roi.w + px) * 3;
                uint8_t c = night ? v : (uint8_t)(255 - v);
                roi.rgb[o] = c; roi.rgb[o + 1] = c; roi.rgb[o + 2] = c;
            }
        }
    }

    /* As in Waze: the distance right of the icon, the street from the card's left text margin */
    GrayImg txt(520, 180, 0);
    draw_str_roboto(&txt, card_font_distance(), dist, 96, 48, 255);
    draw_str_roboto(&txt, card_font_road(), road, 4, road2.empty() ? 118 : 106, 255);
    if (!road2.empty()) draw_str_roboto(&txt, card_font_road(), road2, 4, 140, 255);
    for (int y = 0; y < txt.h; y++) {
        for (int x = 0; x < txt.w; x++) {
            uint8_t v = txt.px[y * txt.w + x];
            if (v > 20) {
                int px = bx0 + 28 + x, py = by0 + 20 + y;
                if (px >= roi.w || py >= roi.h) continue;
                size_t o = ((size_t)py * roi.w + px) * 3;
                int fg = night ? v : (255 - v);
                int cur = roi.rgb[o];
                int val = night ? std::max(cur, fg) : std::min(cur, fg);
                roi.rgb[o] = roi.rgb[o + 1] = roi.rgb[o + 2] = (uint8_t)val;
            }
        }
    }
    return roi;
}

static RgbROI make_eta_scene(const std::string &line1, const std::string &line2, bool night, bool google_green = false)
{
    RgbROI roi(740, 165);
    /* Left dock 0..120 + frosted ETA card 132..670 */
    for (int y = 0; y < roi.h; y++) {
        for (int x = 0; x < roi.w; x++) {
            size_t o = ((size_t)y * roi.w + x) * 3;
            if (x < 120) { roi.rgb[o] = 28; roi.rgb[o + 1] = 36; roi.rgb[o + 2] = 44; }
            else if (google_green) { roi.rgb[o] = 24; roi.rgb[o + 1] = 128; roi.rgb[o + 2] = 56; }
            else if (night) { roi.rgb[o] = 38; roi.rgb[o + 1] = 74; roi.rgb[o + 2] = 68; }
            else { roi.rgb[o] = 235; roi.rgb[o + 1] = 238; roi.rgb[o + 2] = 242; }
        }
    }
    GrayImg txt(500, 120, 0);
    draw_str_roboto(&txt, card_font_distance(), line1, 10, 42, 255);
    draw_str_roboto(&txt, card_font_road(), line2, 10, 92, 255);
    for (int y = 0; y < txt.h; y++) {
        for (int x = 0; x < txt.w; x++) {
            uint8_t v = txt.px[y * txt.w + x];
            if (v > 25) {
                int px = 148 + x, py = 32 + y;
                if (px >= roi.w || py >= roi.h) continue;
                size_t o = ((size_t)py * roi.w + px) * 3;
                if (night) {
                    roi.rgb[o] = std::max<uint8_t>(roi.rgb[o], v);
                    roi.rgb[o + 1] = std::max<uint8_t>(roi.rgb[o + 1], v);
                    roi.rgb[o + 2] = std::max<uint8_t>(roi.rgb[o + 2], v);
                } else {
                    uint8_t d = (uint8_t)(255 - v);
                    roi.rgb[o] = std::min<uint8_t>(roi.rgb[o], d);
                    roi.rgb[o + 1] = std::min<uint8_t>(roi.rgb[o + 1], d);
                    roi.rgb[o + 2] = std::min<uint8_t>(roi.rgb[o + 2], d);
                }
            }
        }
    }
    return roi;
}

static void write_bgra_frame(const std::string &path, const RgbROI &top, const RgbROI &bot)
{
    std::vector<uint8_t> bgra((size_t)1920 * 720 * 4, 0);
    for (int y = 0; y < top.h; y++) {
        for (int x = 0; x < top.w; x++) {
            size_t si = ((size_t)y * top.w + x) * 3;
            size_t di = ((size_t)y * 1920 + x) * 4;
            bgra[di + 0] = top.rgb[si + 2];
            bgra[di + 1] = top.rgb[si + 1];
            bgra[di + 2] = top.rgb[si + 0];
            bgra[di + 3] = 255;
        }
    }
    for (int y = 0; y < bot.h; y++) {
        for (int x = 0; x < bot.w; x++) {
            size_t si = ((size_t)y * bot.w + x) * 3;
            size_t di = ((size_t)(555 + y) * 1920 + x) * 4;
            bgra[di + 0] = bot.rgb[si + 2];
            bgra[di + 1] = bot.rgb[si + 1];
            bgra[di + 2] = bot.rgb[si + 0];
            bgra[di + 3] = 255;
        }
    }
    std::ofstream ofs(path.c_str(), std::ios::binary);
    ofs.write(reinterpret_cast<const char *>(bgra.data()), (std::streamsize)bgra.size());
}

int main()
{
    WazeTemplates tpls;

    std::string fmt;
    int m = -1;
    ok("distance parser handles m/km/ft/mi and comma",
       parse_waze_distance("450 m", &fmt, &m) && fmt == "450 m" && m == 450 &&
       parse_waze_distance("1,4km", &fmt, &m) && fmt == "1.4 km" && m == 1400 &&
       parse_waze_distance("500ft", &fmt, &m) && fmt == "500 ft" && m == 152 &&
       parse_waze_distance("0.5 mi", &fmt, &m) && fmt == "0.5 mi" && m == 805 &&
       !parse_waze_distance("07 m", &fmt, &m));

    std::string hhmm;
    int hr = -1, mn = -1;
    ok("ETA clock parser handles 24h and 12h AM/PM",
       parse_waze_eta_clock("7:08 arrival", &hhmm, &hr, &mn) && hhmm == "07:08" && hr == 7 && mn == 8 &&
       parse_waze_eta_clock("19:45 przyjazd", &hhmm, &hr, &mn) && hhmm == "19:45" &&
       parse_waze_eta_clock("2:15 PM", &hhmm, &hr, &mn) && hhmm == "14:15");

    int rsec = -1, rm = -1;
    parse_waze_eta_remaining("1 h 25 min 142 km", &rsec, &rm);
    ok("ETA remaining parser handles hours+min and km", rsec == 5100 && rm == 142000);

    const char *kinds[] = {"straight", "left", "right", "slight_left", "sharp_right", "uturn_left", "roundabout_1", "arrive"};
    int icon_ok = 0;
    for (int night = 0; night < 2; night++) {
        for (const char *k : kinds) {
            RgbROI scene = make_card_scene(k, "450 m", "Main St", night == 1);
            TurnCardReading r = read_waze_turn_card_rgb(scene, tpls);
            if (r.valid && r.maneuver == k && r.distance == "450 m" && r.dist_m == 450) icon_ok++;
            else std::printf("   mismatch night=%d want=%s got valid=%d man=%s dist=%s\n",
                             night, k, (int)r.valid, r.maneuver.c_str(), r.distance.c_str());
        }
    }
    ok("turn card reads all maneuvers + 450 m day & night", icon_ok == 16);

    TurnCardReading gcard = read_waze_turn_card_rgb(make_card_scene("right", "300 m", "Test", true, true), tpls);
    ok("green Google Maps top banner is rejected by Waze reader", !gcard.valid);

    EtaCardReading en = read_waze_eta_card_rgb(make_eta_scene("07:08", "39 min 11 km", true), tpls);
    if (!(en.valid && en.eta_text == "07:08" && en.remain_sec == 2340 && en.remain_m == 11000)) {
        std::printf("   ETA night got valid=%d text='%s' sec=%d m=%d\n",
                    (int)en.valid, en.eta_text.c_str(), en.remain_sec, en.remain_m);
    }
    ok("ETA night pill reads 07:08 + 39 min + 11 km",
       en.valid && en.eta_text == "07:08" && en.remain_sec == 2340 && en.remain_m == 11000);

    EtaCardReading ed = read_waze_eta_card_rgb(make_eta_scene("19:45", "1 h 12 min 48 km", false), tpls);
    ok("ETA day pill reads 19:45 + 72 min + 48 km",
       ed.valid && ed.eta_text == "19:45" && ed.remain_sec == 4320 && ed.remain_m == 48000);

    EtaCardReading eg = read_waze_eta_card_rgb(make_eta_scene("14:20", "15 min 8 km", true, true), tpls);
    ok("green Google Maps bottom ETA pill is rejected", !eg.valid);

    /* Thick rounded SF Pro-style colon dots where lower dot edge grazes mid1 row */
    {
        RgbROI esf = make_eta_scene("14:32", "18 min 9.4 km", true);
        int col_x0 = -1, col_x1 = -1;
        for (int x = 148 + 30; x < 148 + 75; x++) {
            int col_hits = 0;
            for (int y = 32 + 12; y < 32 + 48; y++) {
                if (esf.rgb[((size_t)y * esf.w + x) * 3] > 200) col_hits++;
            }
            if (col_hits > 0 && col_hits <= 13) {
                if (col_x0 < 0) col_x0 = x;
                col_x1 = x;
            } else if (col_x0 >= 0 && col_x1 - col_x0 <= 6) {
                break;
            } else {
                col_x0 = -1;
            }
        }
        int mid_y = 32 + 34;
        if (col_x0 >= 0) {
            for (int x = col_x0; x <= col_x1; x++) {
                int p = (mid_y * esf.w + x) * 3;
                esf.rgb[p] = esf.rgb[p + 1] = esf.rgb[p + 2] = 248;
            }
        }
        EtaCardReading er = read_waze_eta_card_rgb(esf, tpls);
        ok("ETA pill accepts SF Pro-style rounded colon with 1px middle border edge",
           col_x0 >= 0 && er.valid && er.eta_text == "14:32");
    }

    /* Narrow translucent Day & Night ETA pills over bright/contrasting map regions + Polish "u celu" */
    {
        auto make_narrow_translucent_eta = [&](bool night, const std::string &l1, const std::string &l2) -> RgbROI {
            RgbROI roi(740, 165);
            for (int y = 0; y < roi.h; y++) {
                for (int x = 0; x < roi.w; x++) {
                    size_t o = ((size_t)y * roi.w + x) * 3;
                    if (x < 112) {
                        roi.rgb[o] = 18; roi.rgb[o + 1] = 20; roi.rgb[o + 2] = 26;
                    } else if (x >= 132 && x < 445 && y >= 24 && y < 142) {
                        bool road = (std::abs((y - 24) - (x - 210) / 2) <= 10);
                        uint8_t br = night ? (road ? 56 : 26) : (road ? 250 : 228);
                        uint8_t bg = night ? (road ? 68 : 30) : (road ? 250 : 232);
                        uint8_t bb = night ? (road ? 92 : 36) : (road ? 252 : 236);
                        roi.rgb[o] = br; roi.rgb[o + 1] = bg; roi.rgb[o + 2] = bb;
                    } else if (night) {
                        bool park = x >= 445;
                        roi.rgb[o] = park ? 35 : 95; roi.rgb[o + 1] = park ? 120 : 135; roi.rgb[o + 2] = park ? 90 : 165;
                    } else {
                        roi.rgb[o] = 152; roi.rgb[o + 1] = 178; roi.rgb[o + 2] = 148;
                    }
                }
            }
            GrayImg txt(400, 120, 0);
            draw_str_roboto(&txt, card_font_distance(), l1, 10, 42, 255);
            draw_str_roboto(&txt, card_font_road(), l2, 10, 90, 255);
            for (int y = 0; y < txt.h; y++) {
                for (int x = 0; x < txt.w; x++) {
                    uint8_t v = txt.px[y * txt.w + x];
                    if (v > 25) {
                        int px = 146 + x, py = 28 + y;
                        if (px >= 445 || py >= roi.h) continue;
                        size_t o = ((size_t)py * roi.w + px) * 3;
                        if (night) {
                            roi.rgb[o] = std::max<uint8_t>(roi.rgb[o], v);
                            roi.rgb[o + 1] = std::max<uint8_t>(roi.rgb[o + 1], v);
                            roi.rgb[o + 2] = std::max<uint8_t>(roi.rgb[o + 2], v);
                        } else {
                            uint8_t d = (uint8_t)(255 - v);
                            roi.rgb[o] = std::min<uint8_t>(roi.rgb[o], d);
                            roi.rgb[o + 1] = std::min<uint8_t>(roi.rgb[o + 1], d);
                            roi.rgb[o + 2] = std::min<uint8_t>(roi.rgb[o + 2], d);
                        }
                    }
                }
            }
            return roi;
        };
        EtaCardReading rn = read_waze_eta_card_rgb(make_narrow_translucent_eta(true, "09:45 u celu", "12 min 4,9 km"), tpls);
        EtaCardReading rd = read_waze_eta_card_rgb(make_narrow_translucent_eta(false, "09:45 u celu", "12 min 4,9 km"), tpls);
        ok("narrow translucent Day & Night ETA pills over textured map read 09:45 u celu + 12 min 4.9 km",
           rn.valid && rn.eta_text == "09:45" && rn.remain_sec == 720 && rn.remain_m == 4900 &&
           rd.valid && rd.eta_text == "09:45" && rd.remain_sec == 720 && rd.remain_m == 4900);
    }

    /* Cluster map route + arrow at 1632x720 FullView scale (1.5x 1088x480) */
    {
        int W = 1632, H = 720;
        std::vector<uint8_t> atlas((size_t)W * (H + H / 2), 40);
        std::fill(atlas.begin() + (size_t)W * H, atlas.end(), 128);
        /* Paint cyan route going up center x=816 from y=460 to y=200 then curving right to x=960 */
        auto paint_cyan = [&](int x, int y, int r) {
            for (int dy = -r; dy <= r; dy++)
                for (int dx = -r; dx <= r; dx++) {
                    int px = x + dx, py = y + dy;
                    if (px < 0 || py < 0 || px >= W || py >= H) continue;
                    atlas[(size_t)py * W + px] = 175;
                    size_t uv_row = (size_t)H + (size_t)(py / 2);
                    atlas[uv_row * W + (size_t)(px / 2)] = 180;
                    atlas[uv_row * W + (size_t)(W / 2 + px / 2)] = 42;
                }
        };
        for (int y = 460; y >= 210; y -= 2) paint_cyan(816, y, 8);
        for (int x = 816; x <= 960; x += 2) paint_cyan(x, 210, 8);
        GeoRouteReading gr = trace_waze_cluster_route(atlas.data(), W, H);
        ok("1632x720 scaled RouteTrace detects cyan route bend right", gr.found && gr.bend_side == "right" && !gr.passed);
    }

    /* Waze purple/violet route ribbon on daytime cluster map (Y~77, U~207, V~137) */
    {
        int W = 1632, H = 720;
        std::vector<uint8_t> atlas((size_t)W * (H + H / 2), 210);
        std::fill(atlas.begin() + (size_t)W * H, atlas.end(), 128);
        auto paint_purple = [&](int x, int y, int r) {
            for (int dy = -r; dy <= r; dy++)
                for (int dx = -r; dx <= r; dx++) {
                    int px = x + dx, py = y + dy;
                    if (px < 0 || py < 0 || px >= W || py >= H) continue;
                    atlas[(size_t)py * W + px] = 77;
                    size_t uv_row = (size_t)H + (size_t)(py / 2);
                    atlas[uv_row * W + (size_t)(px / 2)] = 207;
                    atlas[uv_row * W + (size_t)(W / 2 + px / 2)] = 137;
                }
        };
        for (int y = 460; y >= 210; y -= 2) paint_purple(816, y, 8);
        for (int x = 816; x >= 660; x -= 2) paint_purple(x, 210, 8);
        GeoRouteReading gp = trace_waze_cluster_route(atlas.data(), W, H);
        ok("1632x720 scaled RouteTrace detects purple/violet Waze daytime route left", gp.found && gp.bend_side == "left" && !gp.passed);
    }

    /* Scrolling CarPlay UI without valid distance / ETA remaining must be rejected */
    {
        TurnCardReading no_dist = read_waze_turn_card_rgb(make_card_scene("left", "Scroll UI", "Podcast", true), tpls);
        ok("CarPlay dark UI card without numeric turn distance is rejected", !no_dist.valid);

        EtaCardReading clock_only = read_waze_eta_card_rgb(make_eta_scene("19:27", "Now Playing", true), tpls);
        ok("CarPlay clock-only bottom card parses no remaining duration/distance",
           !clock_only.valid || (clock_only.remain_sec < 0 && clock_only.remain_m < 0));

        /* Full WazeNavExtractor rejects clock-only bottom frame when neither cluster route nor Turn Card is active */
        std::string tmp_fifo = "/tmp/woc_idle_gate_" + std::to_string((int)getpid()) + ".fifo";
        std::string tmp_sh = "/tmp/woc_idle_gate_" + std::to_string((int)getpid()) + ".sh";
        std::string tmp_bgra = "/tmp/woc_idle_gate_" + std::to_string((int)getpid()) + ".bgra";
        RgbROI c_no_dist = make_card_scene("left", "Scroll UI", "Podcast", true);
        RgbROI e_clock_only = make_eta_scene("19:27", "Now Playing", true);
        write_bgra_frame(tmp_bgra, c_no_dist, e_clock_only);
        {
            std::ofstream sfs(tmp_sh.c_str());
            sfs << "#!/bin/sh\nFIFO=\"\"; for a in \"$@\"; do FIFO=\"$a\"; done\n"
                << "cat " << tmp_bgra << " > \"$FIFO\" 2>/dev/null\nexec sleep 5\n";
        }
        ::chmod(tmp_sh.c_str(), 0755);
        WazeScreenGrab ig(tmp_fifo, 4, tmp_sh);
        ig.set_enabled(true);
        ScreenCropPair ip;
        bool igot = false;
        for (int i = 0; i < 40; i++) { if (ig.take(&ip)) { igot = true; break; } usleep(50000); }
        ig.set_enabled(false);
        ::unlink(tmp_fifo.c_str()); ::unlink(tmp_sh.c_str()); ::unlink(tmp_bgra.c_str());
        TurnCardReading rc = igot ? read_waze_turn_card_rgb(ip.top, tpls) : TurnCardReading();
        EtaCardReading re = igot ? read_waze_eta_card_rgb(ip.bot, tpls) : EtaCardReading();
        ok("idle CarPlay scroll frame yields no valid Turn Card and no ETA remaining data",
           igot && !rc.valid && (!re.valid || (re.remain_sec < 0 && re.remain_m < 0)));

        TurnCardReading bold_street = read_waze_turn_card_rgb(make_card_scene("uturn_left", "350 m", "Okopowa", true), tpls);
        ok("turn card reads street name cleanly alongside distance",
           bold_street.valid && bold_street.maneuver == "uturn_left" && bold_street.dist_m == 350 && bold_street.road == "Okopowa");

        /* Street: first line only, comma kept inside the line, Polish marks, near-tie context */
        {
            TurnCardReading two = read_waze_turn_card_rgb(
                make_card_scene("roundabout_num_3", "470 m", "Jakuszyce,", true, false, "Szklarska Poreba"), tpls);
            std::printf("     two-line street: \"%s\"\n", two.road.c_str());
            ok("turn card reads only the first street line (\"Jakuszyce\") and drops its trailing comma",
               two.valid && two.road == "Jakuszyce");
            TurnCardReading two_day = read_waze_turn_card_rgb(
                make_card_scene("left", "150 m", "Zgorzelecka,", false, false, "Jelenia Gora"), tpls);
            ok("day card ignores the second street line", two_day.valid && two_day.road == "Zgorzelecka");
            TurnCardReading comma = read_waze_turn_card_rgb(
                make_card_scene("roundabout_num_1", "580 m", "Zielona Go\x01ra, Wroclaw", true), tpls);
            std::printf("     comma street: \"%s\"\n", comma.road.c_str());
            ok("street keeps the comma between names and reads the acute as \"ó\"",
               comma.valid && comma.road == "Zielona G\xC3\xB3ra, Wroclaw");
            TurnCardReading dot = read_waze_turn_card_rgb(
                make_card_scene("right", "200 m", "Wiez\x02owa", true), tpls);
            std::printf("     dot street: \"%s\"\n", dot.road.c_str());
            ok("street reads a dot over z as \"ż\"", dot.valid && dot.road == "Wie\xC5\xBCowa");
        }
        {
            RoadConsensus rc;
            std::string r1 = rc.feed("left", "Okopowa", 0);
            std::string r2 = rc.feed("left", "Okopowa", 250);
            std::string r3 = rc.feed("left", "Okop0wa", 500);    /* one misread frame */
            std::string r4 = rc.feed("left", "Okopowa", 750);
            std::string r5 = rc.feed("left", "Okopuwa", 1000);
            ok("street consensus waits for two agreeing frames and ignores single misreads",
               r1.empty() && r2 == "Okopowa" && r3 == "Okopowa" && r4 == "Okopowa" && r5 == "Okopowa");
            std::string n1 = rc.feed("right", "Zgorzelecka", 1250);
            std::string n2 = rc.feed("right", "Zgorzelecka", 1500);
            ok("street consensus starts over on a new maneuver", n1.empty() && n2 == "Zgorzelecka");
            RoadConsensus noisy;
            noisy.feed("left", "Abc", 0); noisy.feed("left", "Abc", 100);
            noisy.feed("left", "Xyz1", 3000); noisy.feed("left", "Xyz2", 3100);
            std::string nz = noisy.feed("left", "Xyz3", 3200);
            ok("street consensus shows nothing rather than a guess when frames disagree", nz.empty());
        }
        TurnCardReading rb_n1 = read_waze_turn_card_rgb(make_card_scene("roundabout_num_1", "320 m", "Zielona", true), tpls);
        TurnCardReading rb_n3 = read_waze_turn_card_rgb(make_card_scene("roundabout_num_3", "30 m", "Jakuszyce", true), tpls);
        TurnCardReading rb_d2 = read_waze_turn_card_rgb(make_card_scene("roundabout_num_2", "180 m", "Krakow", false), tpls);
        ok("Waze numbered-ring roundabout icons detect exit digits 1..3 in day and night cards",
           rb_n1.valid && rb_n1.maneuver == "roundabout_1" && rb_n1.roundabout_exit == 1 && rb_n1.dist_m == 320 &&
           rb_n3.valid && rb_n3.maneuver == "roundabout_3" && rb_n3.roundabout_exit == 3 && rb_n3.dist_m == 30 &&
           rb_d2.valid && rb_d2.maneuver == "roundabout_2" && rb_d2.roundabout_exit == 2 && rb_d2.dist_m == 180);
    }

    /* MapArrow white junction arrow on 1632x720 */
    {
        int W = 1632, H = 720;
        std::vector<uint8_t> yplane((size_t)W * H, 45);
        GrayImg crop(100, 100, 0);
        draw_synthetic_arrow(&crop, "left");
        for (int y = 0; y < 100; y++)
            for (int x = 0; x < 100; x++)
                if (crop.px[y * 100 + x] > 180)
                    yplane[(size_t)(300 + y) * W + (766 + x)] = 250;
        MapArrowReading mr = read_waze_map_arrow(yplane.data(), W, H);
        ok("1632x720 scaled MapArrow reads white junction arrow left", mr.found && mr.maneuver == "left");
    }

    WazeNavSnapshot snap;
    snap.live = true;
    snap.route = true;
    snap.card_visible = true;
    snap.source = "card";
    snap.card.valid = true;
    snap.card.maneuver = "left";
    snap.card.distance = "80 m";
    snap.card.dist_m = 80;
    snap.eta.valid = true;
    snap.eta.eta_text = "07:08";
    snap.eta.eta_hour = 7;
    snap.eta.eta_min = 8;
    snap.eta.remain_sec = 2340;
    snap.eta.remain_m = 11000;
    std::string j = serialize_waze_nav_json(snap);
    ok("waze_nav.json serialization includes maneuver, dist_m, eta_text, remain_sec, remain_m",
       j.find("\"maneuver\":\"left\"") != std::string::npos &&
       j.find("\"dist_m\":80") != std::string::npos &&
       j.find("\"eta_text\":\"07:08\"") != std::string::npos &&
       j.find("\"remain_sec\":2340") != std::string::npos &&
       j.find("\"remain_m\":11000") != std::string::npos);

    /* Live WazeScreenGrab posix_spawn + XDG_RUNTIME_DIR + O_RDWR FIFO + BGRA crop integration */
    {
        int pid_id = (int)getpid();
        std::string pfx = "/tmp/woc_grab_test_" + std::to_string(pid_id);
        std::string fifo_p = pfx + ".fifo";
        std::string frame_p = pfx + ".bgra";
        std::string env_p = pfx + ".env";
        std::string script_p = pfx + ".sh";

        RgbROI top_scene = make_card_scene("left", "450 m", "Main St", true);
        RgbROI bot_scene = make_eta_scene("07:08", "39 min 11 km", true);
        write_bgra_frame(frame_p, top_scene, bot_scene);
        {
            std::ofstream sfs(script_p.c_str());
            sfs << "#!/bin/sh\n"
                << "env > " << env_p << "\n"
                << "FIFO=\"\"; for a in \"$@\"; do FIFO=\"$a\"; done\n"
                << "cat " << frame_p << " > \"$FIFO\" 2>/dev/null\n"
                << "exec sleep 5\n";
        }
        ::chmod(script_p.c_str(), 0755);

        WazeScreenGrab grab(fifo_p, 4, script_p);
        grab.set_enabled(true);
        ScreenCropPair pair;
        bool got_pair = false;
        for (int i = 0; i < 40; i++) {
            if (grab.take(&pair)) { got_pair = true; break; }
            usleep(50000);
        }
        int grab_st = grab.state();
        grab.set_enabled(false);
        for (int i = 0; i < 30 && grab.state() != 0; i++) usleep(50000);
        int stopped_st = grab.state();

        /* Re-enabling after SOME/IP yields must spawn a fresh grabber and deliver another frame cleanly. */
        grab.set_enabled(true);
        ScreenCropPair pair2;
        bool got_pair2 = false;
        for (int i = 0; i < 40; i++) {
            if (grab.take(&pair2)) { got_pair2 = true; break; }
            usleep(50000);
        }
        int restart_st = grab.state();
        grab.set_enabled(false);

        std::string env_txt;
        {
            std::ifstream ifs(env_p.c_str());
            env_txt.assign(std::istreambuf_iterator<char>(ifs), std::istreambuf_iterator<char>());
        }
        TurnCardReading gc = got_pair ? read_waze_turn_card_rgb(pair.top, tpls) : TurnCardReading();
        EtaCardReading ge = got_pair ? read_waze_eta_card_rgb(pair.bot, tpls) : EtaCardReading();
        TurnCardReading gc2 = got_pair2 ? read_waze_turn_card_rgb(pair2.top, tpls) : TurnCardReading();
        ok("WazeScreenGrab passes XDG_RUNTIME_DIR, captures BGRA FIFO frame & decodes Turn Card + ETA",
           got_pair && grab_st == 6 &&
           env_txt.find("XDG_RUNTIME_DIR=") != std::string::npos &&
           gc.valid && gc.maneuver == "left" && gc.dist_m == 450 &&
           ge.valid && ge.eta_text == "07:08" && ge.remain_sec == 2340 && ge.remain_m == 11000);
        ok("WazeScreenGrab stops cleanly (state=0) and resumes capture when re-enabled",
           stopped_st == 0 && got_pair2 && restart_st == 6 && gc2.valid && gc2.dist_m == 450);

        ::unlink(fifo_p.c_str());
        ::unlink(frame_p.c_str());
        ::unlink(env_p.c_str());
        ::unlink(script_p.c_str());
    }

    /* ---- Yanosik (iPhone / CarPlay) unit & property-based tests (Task 7.4) ---- */

    /* 1. Text normalization, title matching, color fallback, section control, distance parser */
    ok("yanosik_normalize_title folds Polish marks, case, whitespace and strips emoji/arrows",
       yanosik_normalize_title("  \xC5\xB9" "r\xC3\xB3" "d\xC5\x82" "o  \xC4\x84\xC4\x86\xC4\x98\xC5\x81\xC5\x83\xC3\x93\xC5\x9A\xC5\xB9\xC5\xBB "
                               "\xC4\x85\xC4\x87\xC4\x99\xC5\x82\xC5\x84\xC3\xB3\xC5\x9B\xC5\xBA\xC5\xBC "
                               "\xE2\x86\x96\xEF\xB8\x8F  300\xC2\xA0m  ") == "zrodlo acelnoszz acelnoszz 300 m");

    ok("yanosik_match_category_by_title matches exact, Polish-folded and OCR-noisy titles (longest wins)",
       yanosik_match_category_by_title("Fotoradar na \xC5\x9B" "wiat\xC5\x82" "ach") == "speed_camera" &&
       yanosik_match_category_by_title("fotoradar ma swiatlach") == "speed_camera" &&
       yanosik_match_category_by_title("Odcinkowy pomiar pr\xC4\x99" "dko\xC5\x9B" "ci") == "section_control" &&
       yanosik_match_category_by_title("Kontrola") == "speed_check" &&
       yanosik_match_category_by_title("Inspekcja Transportu Drogowego") == "inspection" &&
       yanosik_match_category_by_title("Zatrzymany pojazd") == "stopped_vehicle" &&
       yanosik_match_category_by_title("Nieoznakowany radiowoz") == "unmarked_police" &&
       yanosik_match_category_by_title("Nieoznakowani") == "unmarked_police" &&
       yanosik_match_category_by_title("Wypadek") == "accident" &&
       yanosik_match_category_by_title("Zupelnie nieznany tekst") == "");

    ok("yanosik_classify_icon_color handles saturated colors, white unmarked disk, and neutral grey exclusion",
       yanosik_classify_icon_color(248, 232, 33) == YANOSIK_COLOR_YELLOW &&
       yanosik_classify_icon_color(47, 111, 230) == YANOSIK_COLOR_BLUE &&
       yanosik_classify_icon_color(38, 185, 127) == YANOSIK_COLOR_GREEN &&
       yanosik_classify_icon_color(254, 93, 0) == YANOSIK_COLOR_ORANGE &&
       yanosik_classify_icon_color(255, 59, 48) == YANOSIK_COLOR_RED &&
       yanosik_classify_icon_color(237, 52, 43) == YANOSIK_COLOR_RED &&
       yanosik_classify_icon_color(218, 218, 218) == YANOSIK_COLOR_WHITE &&
       yanosik_classify_icon_color(100, 100, 100) == YANOSIK_COLOR_UNKNOWN);

    ok("yanosik_category_from_color implements Req 6.3/6.4 color rule",
       yanosik_category_from_color(YANOSIK_COLOR_YELLOW) == "speed_camera" &&
       yanosik_category_from_color(YANOSIK_COLOR_BLUE) == "speed_check" &&
       yanosik_category_from_color(YANOSIK_COLOR_GREEN) == "inspection" &&
       yanosik_category_from_color(YANOSIK_COLOR_ORANGE) == "hazard" &&
       yanosik_category_from_color(YANOSIK_COLOR_WHITE) == "unmarked_police" &&
       yanosik_category_from_color(YANOSIK_COLOR_RED) == "" &&
       yanosik_category_from_color(YANOSIK_COLOR_UNKNOWN) == "");

    ok("yanosik_detail_is_section_control detects Ograniczenie/Dlugosc/Srednia incl. 1-edit OCR slip",
       yanosik_detail_is_section_control("Ograniczenie: 120 km/hD\xC5\x82" "ugo\xC5\x9B\xC4\x87" ": 3\xE2\x80\xA6") &&
       yanosik_detail_is_section_control("Ograniczenie: 140 km/h\xC5\x9A" "rednia: 12\xE2\x80\xA6") &&
       yanosik_detail_is_section_control("dtugosc: 4.2 km") &&
       yanosik_detail_is_section_control("Srednla: 129 km/h") &&
       !yanosik_detail_is_section_control("300 m \xE2\x86\x96\xEF\xB8\x8F"));

    {
        bool sl_ok = true;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie: 140 km/hD\xC5\x82" "ugo\xC5\x9B\xC4\x87" ": 13\xE2\x80\xA6") == 140;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie: 140 km/h\xC5\x9A" "rednia: 12\xE2\x80\xA6") == 140;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie: 140 km/h\xC5\x9A" "rednia: 129 km/h") == 140;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie. 80 km/hDlugosc: 4,2 km") == 80;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenle l4O kn/hDlugosc l3") == 140;
        sl_ok = sl_ok && yanosik_read_speed_limit("Limit: 100 km/h") == 100;
        sl_ok = sl_ok && yanosik_read_speed_limit("140 km/hD\xC5\x82" "ugo\xC5\x9B\xC4\x87" ": 13") == 140;
        sl_ok = sl_ok && yanosik_read_speed_limit("\xC5\x9A" "rednia: 129 km/h") == 0;
        sl_ok = sl_ok && yanosik_read_speed_limit("D\xC5\x82" "ugo\xC5\x9B\xC4\x87" ": 13,6 km") == 0;
        sl_ok = sl_ok && yanosik_read_speed_limit("Fotoradar 300 m") == 0;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie: 500 km/h") == 0;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie: 5 km/h") == 0;
        sl_ok = sl_ok && yanosik_read_speed_limit("Ograniczenie: 140 m") == 0;
        sl_ok = sl_ok && yanosik_read_speed_limit("2140 km/h") == 0;
        ok("yanosik_read_speed_limit reads limits from Ograniczenie rows and ignores Dlugosc/Srednia", sl_ok);
    }

    {
        int dm = -1;
        bool d_ok = true;
        d_ok = d_ok && yanosik_read_distance("300 m \xE2\x86\x96\xEF\xB8\x8F", &dm) && dm == 300;
        d_ok = d_ok && yanosik_read_distance("1,1 km", &dm) && dm == 1100;
        d_ok = d_ok && yanosik_read_distance("2.5 km", &dm) && dm == 2500;
        d_ok = d_ok && yanosik_read_distance("650 rn", &dm) && dm == 650;
        d_ok = d_ok && yanosik_read_distance("1,4 kn", &dm) && dm == 1400;
        d_ok = d_ok && !yanosik_read_distance("500 ft", &dm);
        d_ok = d_ok && !yanosik_read_distance("0.5 mi", &dm);
        d_ok = d_ok && !yanosik_read_distance("120 km/h", &dm);
        d_ok = d_ok && !yanosik_read_distance("07 m", &dm);
        d_ok = d_ok && !yanosik_read_distance("0,0 km", &dm);
        ok("yanosik_read_distance parses m/km ignoring arrows and rejects non-metric or speeds", d_ok);
    }

    /* 2. Debounce sequences in YanosikReader::feed_reading (Req 7.1-7.7 & D8a) */
    {
        YanosikReader yr(nullptr, nullptr);
        yr.set_enabled(true);
        yr.step_gate(true, 1000);
        YanosikPopupReading r;
        r.valid = true; r.layout = 1; r.category = "speed_camera"; r.dist_m = 650;

        /* 1st frame doesn't publish; missing category/dist never publishes */
        YanosikPopupReading r_no_cat = r; r_no_cat.category.clear();
        yr.feed_reading(r_no_cat, true, 1000);
        yr.feed_reading(r_no_cat, true, 1250);
        bool deb_ok = yr.snapshot().category.empty() && yr.snapshot().dist_m == -1;

        yr.feed_reading(r, true, 1500);
        deb_ok = deb_ok && yr.snapshot().category.empty();

        /* 2nd frame within max(100 m, 25%) publishes newer distance (650 -> 600) */
        r.dist_m = 600;
        yr.feed_reading(r, true, 1750);
        deb_ok = deb_ok && yr.snapshot().category == "speed_camera" && yr.snapshot().dist_m == 600;

        /* Single OCR outlier jump (600 -> 50) is rejected and keeps 600; 2 consistent frames update to 550 */
        r.dist_m = 50;
        yr.feed_reading(r, true, 2000);
        deb_ok = deb_ok && yr.snapshot().dist_m == 600;
        r.dist_m = 580;
        yr.feed_reading(r, true, 2250);
        deb_ok = deb_ok && yr.snapshot().dist_m == 600; /* 580 vs pending 50 is outside tolerance */
        r.dist_m = 550;
        yr.feed_reading(r, true, 2500);
        deb_ok = deb_ok && yr.snapshot().dist_m == 550;

        /* Unreadable popup leaves published alert intact (Req 7.5) */
        YanosikPopupReading r_unreadable; r_unreadable.valid = true; r_unreadable.layout = 1;
        yr.feed_reading(r_unreadable, true, 2750);
        deb_ok = deb_ok && yr.snapshot().category == "speed_camera" && yr.snapshot().dist_m == 550;

        /* Different category requires 2 consecutive frames (Req 7.4) */
        YanosikPopupReading r2; r2.valid = true; r2.layout = 1; r2.category = "inspection"; r2.dist_m = 300;
        yr.feed_reading(r2, true, 3000);
        deb_ok = deb_ok && yr.snapshot().category == "speed_camera";
        yr.feed_reading(r2, true, 3250);
        deb_ok = deb_ok && yr.snapshot().category == "inspection" && yr.snapshot().dist_m == 300;

        /* CarPlay hidden holds published alert with popup_visible=false (Req 7.7) */
        YanosikPopupReading r_none;
        yr.feed_reading(r_none, false, 4000);
        yr.feed_reading(r_none, false, 10000);
        deb_ok = deb_ok && yr.snapshot().category == "inspection" && yr.snapshot().dist_m == 300 &&
                 !yr.snapshot().carplay_visible && !yr.snapshot().popup_visible;

        /* CarPlay visible without popup holds < 2 s and withdraws at >= 2 s (Req 7.6) */
        yr.feed_reading(r_none, true, 11000);
        yr.feed_reading(r_none, true, 12999);
        deb_ok = deb_ok && yr.snapshot().category == "inspection";
        yr.feed_reading(r_none, true, 13000);
        deb_ok = deb_ok && yr.snapshot().category.empty() && yr.snapshot().dist_m == -1;
        ok("YanosikReader debounce handles publish, tolerance update, OCR jump, unreadable hold, replace, and 2 s withdraw", deb_ok);

        /* 2b. section_control speed_limit_kmh debouncing, hold, reset, and JSON serialization */
        YanosikPopupReading rs;
        rs.valid = true; rs.layout = 2; rs.category = "section_control"; rs.dist_m = 1400; rs.speed_limit_kmh = 140;
        yr.feed_reading(rs, true, 14000);
        bool sl_deb_ok = yr.snapshot().category.empty();
        rs.dist_m = 1300;
        yr.feed_reading(rs, true, 14250);
        sl_deb_ok = sl_deb_ok && yr.snapshot().category == "section_control" &&
                    yr.snapshot().dist_m == 1300 && yr.snapshot().speed_limit_kmh == 140;
        sl_deb_ok = sl_deb_ok && yr.status_json(14250).find("\"speed_limit_kmh\":140") != std::string::npos;

        /* Transient speed_limit=0 OCR miss keeps previously agreed 140 */
        rs.dist_m = 1200; rs.speed_limit_kmh = 0;
        yr.feed_reading(rs, true, 14500);
        yr.feed_reading(rs, true, 14750);
        sl_deb_ok = sl_deb_ok && yr.snapshot().dist_m == 1200 && yr.snapshot().speed_limit_kmh == 140;

        /* Late update of limit (2 agreeing frames) updates to 120; replacing with speed_camera resets to 0 */
        rs.speed_limit_kmh = 120;
        yr.feed_reading(rs, true, 15000);
        sl_deb_ok = sl_deb_ok && yr.snapshot().speed_limit_kmh == 140;
        yr.feed_reading(rs, true, 15250);
        sl_deb_ok = sl_deb_ok && yr.snapshot().speed_limit_kmh == 120;

        yr.feed_reading(r, true, 15500);
        yr.feed_reading(r, true, 15750);
        sl_deb_ok = sl_deb_ok && yr.snapshot().category == "speed_camera" &&
                    yr.snapshot().speed_limit_kmh == 0 &&
                    yr.status_json(15750).find("\"speed_limit_kmh\":0") != std::string::npos;
        ok("YanosikReader debounces section_control speed_limit_kmh, holds across 0-limit frames, and resets on category switch", sl_deb_ok);
    }

    /* 3. Control file lease resolution (D1: missing/unknown -> off, fresh -> word, stale > 10 s -> off) */
    {
        bool ctrl_ok = true;
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(false, "", 0, 50000) == "off";
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(true, "yanosik\n", 45000, 50000) == "yanosik";
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(true, "waze\n", 40000, 50000) == "waze";
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(true, "yanosik_paused", 40000, 50000) == "yanosik_paused";
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(true, "yanosik", 39999, 50000) == "off";
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(true, "waze", 39999, 50000) == "off";
        ctrl_ok = ctrl_ok && resolve_cockpit_vision_mode(true, "garbage", 49000, 50000) == "off";

        /* Real filesystem test for read_cockpit_vision_mode + *stale_out */
        const std::string tmp_vm = "/tmp/woc_vm_test_" + std::to_string((int)getpid());
        ::unlink(tmp_vm.c_str());
        bool stale = false;
        ctrl_ok = ctrl_ok && read_cockpit_vision_mode(tmp_vm, &stale) == "off" && !stale;
        {
            std::ofstream vmfs(tmp_vm.c_str());
            vmfs << "yanosik\n";
        }
        ctrl_ok = ctrl_ok && read_cockpit_vision_mode(tmp_vm, &stale) == "yanosik" && !stale;
        struct timeval tv[2];
        tv[0].tv_sec = 1000; tv[0].tv_usec = 0;
        tv[1].tv_sec = 1000; tv[1].tv_usec = 0;
        ::utimes(tmp_vm.c_str(), tv);
        ctrl_ok = ctrl_ok && read_cockpit_vision_mode(tmp_vm, &stale) == "off" && stale;
        ::unlink(tmp_vm.c_str());
        ok("cockpit vision mode lease resolves missing->off, fresh->word, stale(>10 s)->off", ctrl_ok);
    }

    /* 4. YanosikReader pause/backoff/probe state machine (Req 3.17-3.19) */
    {
        YanosikReader yr(nullptr, nullptr);
        yr.set_enabled(true);
        YanosikPopupReading r_pop;
        r_pop.valid = true; r_pop.layout = 1; r_pop.category = "speed_camera"; r_pop.dist_m = 650;
        YanosikPopupReading r_empty;

        /* Publish an alert first */
        bool gate_ok = yr.step_gate(true, 1000) && yr.grab_wanted();
        yr.feed_frame(r_pop, true, 1000);
        yr.step_gate(true, 1250);
        yr.feed_frame(r_pop, true, 1250);
        gate_ok = gate_ok && yr.snapshot().category == "speed_camera" && !yr.snapshot().paused;

        /* 3 frames without CarPlay -> backoff, alert held hidden, probe every 5 s */
        yr.step_gate(true, 2000); yr.feed_frame(r_empty, false, 2000);
        yr.step_gate(true, 2250); yr.feed_frame(r_empty, false, 2250);
        yr.step_gate(true, 2500); yr.feed_frame(r_empty, false, 2500);
        gate_ok = gate_ok && yr.backoff() && !yr.grab_wanted() && yr.next_probe_ms() == 7500;
        gate_ok = gate_ok && yr.snapshot().paused && yr.snapshot().pause_reason == "carplay_not_on_screen";
        gate_ok = gate_ok && yr.snapshot().category == "speed_camera" && !yr.snapshot().carplay_visible;

        /* Before 5 s -> no probe; at 5 s -> probe starts */
        gate_ok = gate_ok && !yr.step_gate(true, 7499) && !yr.grab_wanted() && !yr.probing();
        gate_ok = gate_ok && yr.step_gate(true, 7500) && yr.grab_wanted() && yr.probing() && yr.probes_started() == 1;

        /* Probe timeout after 3 s -> stops probe and schedules next +5 s */
        gate_ok = gate_ok && !yr.step_gate(true, 10500) && !yr.grab_wanted() && !yr.probing() &&
                  yr.probe_timeouts() == 1 && yr.next_probe_ms() == 15500;

        /* Negative probe frame -> stays in backoff */
        gate_ok = gate_ok && yr.step_gate(true, 15500) && yr.probing() && yr.probes_started() == 2;
        yr.feed_frame(r_empty, false, 15600);
        gate_ok = gate_ok && yr.backoff() && !yr.probing() && !yr.grab_wanted() && yr.next_probe_ms() == 20600;

        /* Positive probe frame -> exits backoff and keeps grabber on */
        gate_ok = gate_ok && yr.step_gate(true, 20600) && yr.probing();
        yr.feed_frame(r_empty, true, 20700);
        gate_ok = gate_ok && !yr.backoff() && !yr.snapshot().paused && yr.snapshot().pause_reason.empty() && yr.grab_wanted();

        /* cockpit_paused (yanosik_paused) -> no grab, holds alert, mode="yanosik" in JSON */
        yr.step_gate(true, 21000);
        yr.feed_frame(r_pop, true, 21000);
        yr.step_gate(true, 21250);
        yr.feed_frame(r_pop, true, 21250);
        yr.set_cockpit_paused(true);
        gate_ok = gate_ok && !yr.step_gate(true, 21500) && !yr.grab_wanted();
        gate_ok = gate_ok && yr.snapshot().paused && yr.snapshot().pause_reason == "cockpit_paused";
        gate_ok = gate_ok && yr.snapshot().category == "speed_camera" && !yr.snapshot().carplay_visible;
        const std::string pjson = yr.status_json(21500);
        gate_ok = gate_ok && pjson.find("\"mode\":\"yanosik\"") != std::string::npos &&
                  pjson.find("\"pause_reason\":\"cockpit_paused\"") != std::string::npos;

        /* Unpausing resumes immediately; carplay_session=false withdraws alert */
        yr.set_cockpit_paused(false);
        gate_ok = gate_ok && yr.step_gate(true, 22000) && yr.grab_wanted();
        gate_ok = gate_ok && !yr.step_gate(false, 22250) && !yr.grab_wanted();
        gate_ok = gate_ok && yr.snapshot().paused && yr.snapshot().pause_reason == "carplay_disconnected" &&
                  !yr.snapshot().carplay_session && yr.snapshot().category.empty() && yr.snapshot().dist_m == -1;
        ok("YanosikReader pause/backoff/probe FSM handles offscreen backoff, 5 s probe, 3 s timeout, cockpit_paused, and disconnect", gate_ok);
    }

    /* 5. Native deterministic PBT loops (xorshift128+, >= 1000 iterations each) */
    struct Xor128Plus {
        uint64_t s[2];
        uint64_t next() {
            uint64_t x = s[0], y = s[1];
            s[0] = y;
            x ^= x << 23;
            s[1] = x ^ y ^ (x >> 17) ^ (y >> 26);
            return s[1] + y;
        }
        uint32_t bound(uint32_t n) { return n ? (uint32_t)(next() % n) : 0; }
    };

    /* P-CTRL (D1 / Req 3.10) */
    {
        const uint64_t seed0 = 0x9E3779B97F4A7C15ULL, seed1 = 0xD1B54A32D192ED03ULL;
        Xor128Plus rng{{seed0, seed1}};
        static const char *const kWords[] = {"waze", "yanosik", "yanosik_paused", "off", "WAZE", "Yanosik", "foo", ""};
        static const char *const kWs = " \t\n\r\v\f";
        bool pctrl_ok = true;
        for (int iter = 0; iter < 1500; iter++) {
            std::string raw;
            if (iter % 3 == 0) {
                const char *w = kWords[rng.bound(8)];
                uint32_t lw = rng.bound(4), rw = rng.bound(4);
                for (uint32_t i = 0; i < lw; i++) raw.push_back(kWs[rng.bound(6)]);
                raw += w;
                if (rng.bound(5) == 0) raw.push_back((char)('a' + rng.bound(26)));
                for (uint32_t i = 0; i < rw; i++) raw.push_back(kWs[rng.bound(6)]);
            } else {
                uint32_t len = rng.bound(32);
                for (uint32_t i = 0; i < len; i++) {
                    raw.push_back((char)(rng.bound(10) == 0 ? 0 : (1 + rng.bound(126))));
                }
            }
            const std::string got = parse_cockpit_vision_mode(raw);
            auto is_ws = [](char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f'; };
            size_t b = 0, e = raw.size();
            while (b < e && is_ws(raw[b])) b++;
            while (e > b && is_ws(raw[e - 1])) e--;
            const std::string trimmed = raw.substr(b, e - b);
            std::string expected = "off";
            if (trimmed == "waze" || trimmed == "yanosik" || trimmed == "yanosik_paused") expected = trimmed;
            if (got != expected) {
                std::printf("   P-CTRL fail iter=%d seed=(%llx,%llx) got=%s exp=%s\n",
                            iter, (unsigned long long)seed0, (unsigned long long)seed1, got.c_str(), expected.c_str());
                pctrl_ok = false;
                break;
            }
        }
        ok("P-CTRL PBT (1500 runs): parse_cockpit_vision_mode accepts only exact active words, else off", pctrl_ok);
    }

    /* P-DIST-RT (Req 5.10, 5.11) */
    {
        const uint64_t seed0 = 0x243F6A8885A308D3ULL, seed1 = 0x13198A2E03707344ULL;
        Xor128Plus rng{{seed0, seed1}};
        bool pdist_ok = true;
        static const char *const kBad[] = {"", "0 m", "10000 m", "0,0 km", "100,0 km", "500 ft", "0.5 mi", "120 km/h", "abc", "1,23 km", "300"};
        for (int iter = 0; iter < 1500; iter++) {
            const bool as_km = (iter % 2) == 1;
            const int target_m = as_km ? ((int)(1 + rng.bound(999)) * 100) : (int)(1 + rng.bound(9999));
            const bool comma = rng.bound(2) == 0;
            const std::string txt = yanosik_format_distance_text(target_m, as_km, comma);
            int parsed = -1;
            if (txt.empty() || !yanosik_read_distance(txt, &parsed) || parsed != target_m) {
                std::printf("   P-DIST-RT fail iter=%d seed=(%llx,%llx) target=%d txt='%s' parsed=%d\n",
                            iter, (unsigned long long)seed0, (unsigned long long)seed1, target_m, txt.c_str(), parsed);
                pdist_ok = false;
                break;
            }
            const char *bad = kBad[rng.bound(11)];
            int dummy = 777;
            if (yanosik_read_distance(bad, &dummy) || dummy != 777) {
                std::printf("   P-DIST-RT bad-string fail iter=%d seed=(%llx,%llx) bad='%s'\n",
                            iter, (unsigned long long)seed0, (unsigned long long)seed1, bad);
                pdist_ok = false;
                break;
            }
        }
        ok("P-DIST-RT PBT (1500 runs): yanosik_read_distance round-trips m/km and rejects invalid strings", pdist_ok);
    }

    /* P-TITLE (Req 5.2, 5.3, 5.4) */
    {
        const uint64_t seed0 = 0xA4093822299F31D0ULL, seed1 = 0x082EFA98EC4E6C89ULL;
        Xor128Plus rng{{seed0, seed1}};
        const std::vector<YanosikDictEntry> &dict = yanosik_dictionary();
        bool ptitle_ok = !dict.empty();
        for (int iter = 0; iter < 1500 && ptitle_ok; iter++) {
            const YanosikDictEntry &e = dict[rng.bound((uint32_t)dict.size())];
            /* Start from normalized base or raw UTF-8 title, apply random case and <= floor(len/5) edits */
            std::string cand = (rng.bound(2) == 0) ? e.title : e.title_norm;
            if (rng.bound(2) == 0) {
                /* Random ASCII case toggles on the normalized string */
                cand = e.title_norm;
                for (size_t i = 0; i < cand.size(); i++) {
                    if (cand[i] >= 'a' && cand[i] <= 'z' && rng.bound(2) == 0) {
                        cand[i] = (char)(cand[i] - 'a' + 'A');
                    }
                }
            }
            const int len = (int)e.title_norm.size();
            const int max_edits = len / 5;
            if (max_edits > 0 && cand == e.title_norm) {
                /* Inject <= max_edits OCR-like substitutions on non-space positions */
                std::string mut = e.title_norm;
                const int edits = (int)rng.bound((uint32_t)(max_edits + 1));
                for (int k = 0; k < edits; k++) {
                    const size_t pos = rng.bound((uint32_t)mut.size());
                    if (mut[pos] != ' ') mut[pos] = (char)('a' + rng.bound(26));
                }
                cand = mut;
            } else if (max_edits > 0 && rng.bound(3) == 0) {
                /* Also test trailing garbage after the title (prefix matching, Req 5.3) */
                cand += " extra123";
            }
            const std::string got = yanosik_match_category_by_title(cand);
            /* If a strictly longer dictionary entry also happens to match the mutated prefix, verify
             * the result is non-empty and matches an entry at least as long as e (longest wins). */
            bool ok_cat = (got == e.category);
            if (!ok_cat && !got.empty()) {
                for (const YanosikDictEntry &other : dict) {
                    if (other.category == got && other.title_norm.size() >= e.title_norm.size()) {
                        ok_cat = true;
                        break;
                    }
                }
            }
            if (!ok_cat) {
                std::printf("   P-TITLE fail iter=%d seed=(%llx,%llx) title='%s' cand='%s' got='%s' exp='%s'\n",
                            iter, (unsigned long long)seed0, (unsigned long long)seed1,
                            e.title.c_str(), cand.c_str(), got.c_str(), e.category.c_str());
                ptitle_ok = false;
                break;
            }
        }
        /* Explicit longest-match tie-breaker checks */
        ptitle_ok = ptitle_ok &&
            yanosik_match_category_by_title("Fotoradar na swiatlach") == "speed_camera" &&
            yanosik_match_category_by_title("Kontrola predkosci") == "speed_check" &&
            yanosik_match_category_by_title("Inspekcja Transportu Drogowego") == "inspection";
        ok("P-TITLE PBT (1500 runs): title matching handles case, diacritics, <=floor(len/5) edits, and longest match", ptitle_ok);
    }

    /* HUD map mode lease file (Cockpit+ -> waze-on-cluster) */
    {
        bool hm_ok = true;
        hm_ok = hm_ok && parse_cockpit_hud_map_mode("off\n") == "off";
        hm_ok = hm_ok && parse_cockpit_hud_map_mode("  off  ") == "off";
        hm_ok = hm_ok && parse_cockpit_hud_map_mode("allow\n") == "allow";
        hm_ok = hm_ok && parse_cockpit_hud_map_mode("") == "allow";
        hm_ok = hm_ok && parse_cockpit_hud_map_mode("OFF") == "allow";
        hm_ok = hm_ok && parse_cockpit_hud_map_mode("garbage") == "allow";
        hm_ok = hm_ok && resolve_cockpit_hud_map_mode(false, "off", 50000, 50000) == "allow";
        hm_ok = hm_ok && resolve_cockpit_hud_map_mode(true, "off\n", 50000, 59999) == "off";
        hm_ok = hm_ok && resolve_cockpit_hud_map_mode(true, "off\n", 50000, 60000) == "off";
        hm_ok = hm_ok && resolve_cockpit_hud_map_mode(true, "off\n", 50000, 60001) == "allow";
        hm_ok = hm_ok && resolve_cockpit_hud_map_mode(true, "allow\n", 50000, 50500) == "allow";

        const std::string p = "/tmp/waze_nav_hud_map_test_" + std::to_string((long)getpid());
        remove(p.c_str());
        bool stale = true;
        hm_ok = hm_ok && read_cockpit_hud_map_mode(p, &stale) == "allow" && !stale;
        if (FILE *f = std::fopen(p.c_str(), "wb")) {
            std::fputs("off\n", f);
            std::fclose(f);
        }
        hm_ok = hm_ok && read_cockpit_hud_map_mode(p, &stale) == "off" && !stale;
        if (FILE *f = std::fopen(p.c_str(), "wb")) {
            std::fputs("allow\n", f);
            std::fclose(f);
        }
        hm_ok = hm_ok && read_cockpit_hud_map_mode(p, &stale) == "allow" && !stale;
        remove(p.c_str());
        ok("HUD map lease control: fail-open on missing/stale, 'off' suppresses when fresh", hm_ok);
    }

    std::printf(failures ? "%d FAILED\n" : "all waze_nav_vision tests passed\n", failures);
    return failures ? 1 : 0;
}
