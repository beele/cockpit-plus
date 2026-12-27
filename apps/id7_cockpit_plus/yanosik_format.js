'use strict';
/**
 * yanosik_format.js - text formatting for the Yanosik Alert_Bar on the cluster
 * ("Fotoradar za 650 m" / "Speed camera in 650 m").
 *
 * Pure functions, no I/O. Callers pass the Cockpit language explicitly ('pl' or 'en',
 * e.g. from getLanguage()); any value other than 'pl' is treated as 'en'.
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining (?.) or nullish coalescing (??).
 */

/**
 * Format an Alert_Bar distance (Requirements 9.9, 9.10).
 *
 * - Below 1000 m: whole meters, e.g. 650 -> "650 m".
 * - From 1000 m: kilometers with exactly one decimal digit, k = round(m / 100) / 10,
 *   decimal comma for 'pl' ("1,1 km") and decimal point otherwise ("1.1 km").
 *
 * Threshold edge case: the meter value is rounded first and the km branch is chosen
 * when round(m) >= 1000. So 999.5 <= m < 1000 yields "1,0 km" / "1.0 km", never
 * "1000 m". For every integer m >= 1 this matches the plain "m < 1000" rule; property
 * tests that draw fractional m must treat [999.5, 1000) as the km branch.
 *
 * Invalid input (not a number, NaN, +/-Infinity, or negative) returns ''.
 *
 * @param {number} meters distance in meters
 * @param {string} lang 'pl' or 'en'
 * @returns {string}
 */
function formatYanosikDistance(meters, lang) {
    if (typeof meters !== 'number' || !isFinite(meters) || meters < 0) return '';
    const r = Math.round(meters);
    if (r < 1000) return r + ' m';
    const s = (Math.round(meters / 100) / 10).toFixed(1);
    return (lang === 'pl' ? s.replace('.', ',') : s) + ' km';
}

/**
 * Compose the Alert_Bar text (Requirements 9.5, 9.6):
 * 'pl' -> "<shortName> za <dist>", otherwise "<shortName> in <dist>",
 * where dist = formatYanosikDistance(meters, lang). The template is applied as is,
 * so callers must pass a valid distance (an invalid one yields an empty dist).
 *
 * @param {string} shortName Short_Name already localized for lang
 * @param {number} meters distance in meters
 * @param {string} lang 'pl' or 'en'
 * @returns {string}
 */
function formatYanosikBarText(shortName, meters, lang) {
    const dist = formatYanosikDistance(meters, lang);
    return lang === 'pl' ? (shortName + ' za ' + dist) : (shortName + ' in ' + dist);
}

/**
 * Alert_Bar text parts with section_control speed limit + post-entry "za"/"in" omission.
 * Non-section alerts keep the standard "<shortName> za|in <dist>" phrasing.
 *
 * @param {object} alert
 * @param {string} fallbackName
 * @param {string} lang
 * @returns {{name:string,connector:string,dist:string,lead:string,text:string}}
 */
function formatYanosikAlertBarParts(alert, fallbackName, lang) {
    const a = alert || {};
    const isSec = a.category === 'section_control';
    const limit = (isSec && typeof a.speedLimitKmh === 'number' && isFinite(a.speedLimitKmh) && a.speedLimitKmh > 0)
        ? Math.round(a.speedLimitKmh) : 0;
    const inProgress = Boolean(isSec && a.sectionInProgress);
    const dist = formatYanosikDistance(Number(a.distM) || 0, lang);
    let name;
    let connector;
    if (isSec && limit > 0) {
        name = (lang === 'pl' ? 'Odcinkowy ' : 'Section ') + limit + ' km/h';
        connector = inProgress ? ' ' : (lang === 'pl' ? ' za ' : ' in ');
    } else {
        name = String(fallbackName || '');
        connector = (isSec && inProgress) ? ' ' : (lang === 'pl' ? ' za ' : ' in ');
    }
    const lead = name + connector;
    return {
        name,
        connector,
        dist,
        lead,
        text: lead + dist,
    };
}

/**
 * Plain-text HUD parts; only section_control with a valid speedLimitKmh includes the
 * "<N> KM/H" limit and omits "ZA"/"IN" once section measurement is active.
 */
function formatYanosikAlertHudParts(alert, fallbackName, lang) {
    const a = alert || {};
    const isSec = a.category === 'section_control';
    const limit = (isSec && typeof a.speedLimitKmh === 'number' && isFinite(a.speedLimitKmh) && a.speedLimitKmh > 0)
        ? Math.round(a.speedLimitKmh) : 0;
    if (!isSec || limit <= 0) {
        if (isSec && a.sectionInProgress) {
            const name = String(fallbackName || '').trim().toUpperCase();
            const dist = formatYanosikDistance(Number(a.distM) || 0, lang).toUpperCase();
            if (!name && !dist) return null;
            const lead = name ? (name + (dist ? ' ' : '')) : '';
            return { name, dist, lead, text: lead + dist };
        }
        return formatYanosikHudParts(fallbackName, Number(a.distM) || 0, lang);
    }
    const inProgress = Boolean(a.sectionInProgress);
    const name = (lang === 'pl' ? 'ODCINKOWY ' : 'SECTION ') + limit + ' KM/H';
    const dist = formatYanosikDistance(Number(a.distM) || 0, lang).toUpperCase();
    const sep = dist ? (inProgress ? ' ' : (lang === 'pl' ? ' ZA ' : ' IN ')) : '';
    const lead = name + sep;
    return {
        name,
        dist,
        lead,
        text: lead + dist,
    };
}

/**
 * Compose plain-text HUD Yanosik alert parts without filler words or glass plate
 * ("POLICJA 1,4 KM" / "FOTORADAR 650 M" / "POLICE 1.4 KM").
 *
 * @param {string} shortName Short_Name already localized for lang
 * @param {number} meters distance in meters
 * @param {string} lang 'pl' or 'en'
 * @returns {{name:string,dist:string,lead:string,text:string}|null}
 */
function formatYanosikHudParts(shortName, meters, lang) {
    const name = String(shortName || '').trim().toUpperCase();
    const dist = formatYanosikDistance(meters, lang).toUpperCase();
    if (!name && !dist) return null;
    const lead = name ? (name + (dist ? ' ' : '')) : '';
    return {
        name,
        dist,
        lead,
        text: lead + dist,
    };
}

module.exports = {
    formatYanosikDistance,
    formatYanosikBarText,
    formatYanosikHudParts,
    formatYanosikAlertBarParts,
    formatYanosikAlertHudParts,
};
