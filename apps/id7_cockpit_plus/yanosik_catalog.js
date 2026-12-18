'use strict';
/**
 * yanosik_catalog.js - Yanosik (iPhone / CarPlay) event dictionary: categories,
 * Yanosik popup titles, Event_Icon colors and cluster Short_Name labels (pl/en).
 *
 * Mirrors the native table in `waze_nav_vision.cpp` (YanosikReader). Icon color
 * Icon color codes are shared with the native side (`YanosikPopupReading.icon_color`):
 * 0 unknown, 1 yellow, 2 blue, 3 green, 4 orange, 5 red, 6 white.
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining (?.) or nullish coalescing (??).
 */
const ICON_COLOR = Object.freeze({
    UNKNOWN: 0,
    YELLOW: 1,
    BLUE: 2,
    GREEN: 3,
    ORANGE: 4,
    RED: 5,
    WHITE: 6,
});

/** Display RGB per icon color code, resembling the Yanosik CarPlay popup icons. */
const ICON_COLOR_RGB = Object.freeze({
    0: Object.freeze([142, 142, 147]),
    1: Object.freeze([255, 214, 0]),
    2: Object.freeze([47, 128, 237]),
    3: Object.freeze([39, 174, 96]),
    4: Object.freeze([255, 107, 0]),
    5: Object.freeze([237, 52, 43]),
    6: Object.freeze([226, 228, 234]),
});

/** Detail-row words that mark a Distance_First_Layout popup as section control (Req 5.8). */
const SECTION_CONTROL_DETAIL_WORDS = Object.freeze(['Ograniczenie', 'Długość']);

const OTHER_CATEGORY = 'other';

function entry(category, titles, colorRule, labelPl, labelEn, iconKind, confirmed) {
    return Object.freeze({
        category,
        titles: Object.freeze(titles.slice()),
        colorRule,
        iconRgb: ICON_COLOR_RGB[colorRule],
        labelPl,
        labelEn,
        iconKind,
        confirmed,
    });
}

/**
 * Requirement 6 dictionary. `colorRule` is the Event_Icon color of the category
 * (ICON_COLOR code); `confirmed` marks categories backed by a reference screenshot.
 * The color-only fallback (Req 6.3) is a separate rule, see categoryFromColor().
 */
const YANOSIK_CATEGORIES = Object.freeze([
    entry('speed_camera', ['Fotoradar', 'Fotoradar na światłach', 'Fotoradar mobilny'],
        ICON_COLOR.YELLOW, 'Fotoradar', 'Speed camera', 'camera', true),
    entry('section_control', ['Odcinkowy pomiar prędkości'],
        ICON_COLOR.YELLOW, 'Pomiar odcinkowy', 'Section control', 'section', true),
    entry('speed_check', ['Kontrola', 'Kontrola prędkości'],
        ICON_COLOR.BLUE, 'Kontrola', 'Speed check', 'speed_check', true),
    entry('police', ['Policja', 'Patrol policji'],
        ICON_COLOR.BLUE, 'Policja', 'Police', 'police', false),
    entry('unmarked_police', ['Nieoznakowany radiowóz', 'Nieoznakowani'],
        ICON_COLOR.WHITE, 'Nieoznakowani', 'Unmarked police', 'unmarked', true),
    entry('inspection', ['Inspekcja', 'Inspekcja Transportu Drogowego'],
        ICON_COLOR.GREEN, 'Inspekcja', 'Inspection', 'inspection', true),
    entry('stopped_vehicle', ['Zatrzymany pojazd'],
        ICON_COLOR.ORANGE, 'Zatrzymany pojazd', 'Stopped vehicle', 'stopped_vehicle', true),
    entry('accident', ['Wypadek'],
        ICON_COLOR.RED, 'Wypadek', 'Accident', 'accident', false),
    entry('roadworks', ['Roboty drogowe'],
        ICON_COLOR.ORANGE, 'Roboty drogowe', 'Roadworks', 'roadworks', false),
    entry('traffic_jam', ['Korek'],
        ICON_COLOR.RED, 'Korek', 'Traffic jam', 'jam', false),
    entry('hazard', ['Utrudnienie', 'Niebezpieczeństwo', 'Przeszkoda'],
        ICON_COLOR.ORANGE, 'Utrudnienie', 'Hazard', 'hazard', false),
    entry(OTHER_CATEGORY, [],
        ICON_COLOR.UNKNOWN, 'Ostrzeżenie', 'Warning', 'warning', false),
]);

const CATEGORY_IDS = Object.freeze(YANOSIK_CATEGORIES.map((c) => c.category));

const BY_ID = (() => {
    const m = Object.create(null);
    for (let i = 0; i < YANOSIK_CATEGORIES.length; i++) {
        m[YANOSIK_CATEGORIES[i].category] = YANOSIK_CATEGORIES[i];
    }
    return m;
})();

/** Color-only fallback (Req 6.3): yellow, blue, green, orange, white; red/unknown are skipped (Req 6.4). */
const COLOR_RULE = Object.freeze({
    1: 'speed_camera',
    2: 'speed_check',
    3: 'inspection',
    4: 'hazard',
    6: 'unmarked_police',
});

const COLOR_NAMES = Object.freeze({
    unknown: ICON_COLOR.UNKNOWN,
    yellow: ICON_COLOR.YELLOW,
    blue: ICON_COLOR.BLUE,
    green: ICON_COLOR.GREEN,
    orange: ICON_COLOR.ORANGE,
    red: ICON_COLOR.RED,
    white: ICON_COLOR.WHITE,
});

/** Table entry for a category id; unknown ids fall back to `other`. */
function getCategory(category) {
    const key = typeof category === 'string' ? category : '';
    return BY_ID[key] || BY_ID[OTHER_CATEGORY];
}

/** Cluster Short_Name: `pl` -> labelPl, any other language -> labelEn (Req 6.1). */
function shortName(category, lang) {
    const c = getCategory(category);
    return lang === 'pl' ? c.labelPl : c.labelEn;
}

/** Event_Icon display RGB for a category (unknown ids -> `other` grey). */
function iconRgb(category) {
    return getCategory(category).iconRgb;
}

/** Normalizes a numeric code or color name ('yellow', 'Blue', ...) to an ICON_COLOR code. */
function toIconColorCode(iconColor) {
    if (typeof iconColor === 'number') {
        return Object.prototype.hasOwnProperty.call(ICON_COLOR_RGB, iconColor) ? iconColor : ICON_COLOR.UNKNOWN;
    }
    if (typeof iconColor === 'string') {
        const key = iconColor.trim().toLowerCase();
        return Object.prototype.hasOwnProperty.call(COLOR_NAMES, key) ? COLOR_NAMES[key] : ICON_COLOR.UNKNOWN;
    }
    return ICON_COLOR.UNKNOWN;
}

/** Event_Category from the Event_Icon color alone, or '' when the color is outside the rule. */
function categoryFromColor(iconColor) {
    const code = toIconColorCode(iconColor);
    return Object.prototype.hasOwnProperty.call(COLOR_RULE, code) ? COLOR_RULE[code] : '';
}

module.exports = {
    YANOSIK_CATEGORIES,
    CATEGORY_IDS,
    ICON_COLOR,
    ICON_COLOR_RGB,
    SECTION_CONTROL_DETAIL_WORDS,
    OTHER_CATEGORY,
    getCategory,
    shortName,
    iconRgb,
    categoryFromColor,
    toIconColorCode,
};
