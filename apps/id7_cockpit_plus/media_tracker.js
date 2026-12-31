'use strict';
/**
 * media_tracker.js - Live head-unit media metadata, playback position, full-color album art
 * (`HmiMediaState` + `MediaPlayer`), and left-stalk BC button page cycling (`KombiIF` + `Light`).
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining, no ??, no native image codecs.
 */

const fs = require('fs');
const { decodeCoverThumb, decodeCoverThumbAsync, MAX_BYTES } = require('./image_decode');
const { foldAscii } = require('./hud_nav_renderer');

const COVER_SIDE = 176;
const MAX_TOTAL_MP_RAW_COVER_BYTES = 1024 * 1024;
const META_KEYS = { 3: 'TITLE', 5: 'ARTIST', 7: 'ALBUM', 9: 'ALBUM_ARTIST', 16: 'COVER_FILE', 17: 'COVER_FILE', 18: 'COVER_ART', 32: 'PERFORMER', 40: 'EPISODE', 47: 'SERIES' };
const ITEM_TYPES = { 0: 'UNDEFINED', 1: 'ARTIST', 2: 'ALBUM', 3: 'TITLE', ARTIST: 'ARTIST', ALBUM: 'ALBUM', TITLE: 'TITLE', TRACK: 'TITLE', SONG: 'TITLE', UNDEFINED: 'UNDEFINED' };
// 'trip' is the Efficiency card (Efficiency & trip), 'tpms' the Vehicle health & tires card
const PAGES = ['trip', 'media', 'tpms', 'off'];
const BOLD_OPTS = { font: 'bold' };

let _coverDiagProbe = null;
function setCoverDiagProbe(fn) {
    _coverDiagProbe = (typeof fn === 'function') ? fn : null;
}

const ALLOWED_INST_RE = /^(?:CarPlayMedia|ExternalDeviceBt[A-Z]|ExternalDeviceUsb[A-Z]|AndroidAuto|AndroidAutoProjectedMediaPlayer|InternalMusic|OnlineMusic|Tuner)$/;
function diagInst(inst) {
    const s = String(inst || '');
    if (!s) return '';
    return ALLOWED_INST_RE.test(s) ? s : 'other';
}

function diagSource(src) {
    const s = String(src || '');
    if (s === 'HMI' || s === 'CarPlay' || s === 'Android Auto' || s === 'Bluetooth' || s === 'USB' || s === 'Tuner' || s === 'Music' || s === 'Online' || s === 'Radio FM' || s === 'Radio DAB' || s === 'Radio AM') return s;
    return 'unknown';
}

function diagSink(sink) {
    if (sink === 0 || sink === 1 || sink === 2) return sink;
    if (sink === 'CID' || sink === 'FOND_LEFT' || sink === 'FOND_RIGHT') return sink;
    return (sink === undefined || sink === null) ? 'none' : 'other';
}

function diagScheme(uriStr) {
    const s = String(uriStr || '').trim();
    if (!s) return 'none';
    const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
    const sch = m ? m[1].toLowerCase() : (s[0] === '/' ? 'file' : 'other');
    if (sch === 'file' || sch === 'content' || sch === 'http' || sch === 'https' || sch === 'data') return sch;
    return 'other';
}

function diagMagic(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return 'none';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
    if (buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp';
    if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp';
    return 'unknown';
}

function diagRawShape(meta) {
    if (!meta) return 'NONE';
    const parts = [];
    if (meta.firstType === 'ARTIST' || meta.firstType === 'ALBUM' || meta.firstType === 'TITLE') parts.push(meta.firstType);
    if (meta.explicitTitle) parts.push('EXPLICIT_TITLE');
    else if (meta.title) parts.push('TITLE');
    if (meta.artist) parts.push('ARTIST');
    if (meta.album) parts.push('ALBUM');
    if (meta.coverFile) parts.push('COVER_FILE');
    if (meta.coverBytes && meta.coverBytes.length > 0) parts.push('COVER_BYTES');
    return parts.length ? parts.slice(0, 6).join('/') : 'OTHER';
}

function isObj(v) { return Boolean(v && typeof v === 'object' && !Array.isArray(v)); }

function normId(v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return String(v);
    if (typeof v === 'object') {
        if (typeof v.value === 'number' || typeof v.value === 'string') return String(v.value);
        if (v.high !== undefined || v.low !== undefined) return String(v.high || 0) + ':' + String(v.low || 0);
        try { return JSON.stringify(v); } catch (e) { return ''; }
    }
    return String(v);
}

function sourceLabelForInstance(inst) {
    const s = String(inst || '');
    if (/carplay/i.test(s)) return 'CarPlay';
    if (/androidauto|android|aap|projected/i.test(s)) return 'Android Auto';
    if (/bt|bluetooth|a2dp/i.test(s)) return 'Bluetooth';
    if (/usb|ipod|mtp/i.test(s)) return 'USB';
    if (/music|internal|hdd/i.test(s)) return 'Music';
    if (/online/i.test(s)) return 'Online';
    return 'Media';
}

function discoverMediaPlayerInstances(signalsApi) {
    const list = [];
    if (signalsApi && typeof signalsApi.loadConfig === 'function') {
        try {
            const cfg = signalsApi.loadConfig('de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer');
            const ins = cfg && cfg.instances;
            let raw = [];
            if (Array.isArray(ins)) {
                raw = ins.map((x) => (x && typeof x === 'object' ? (x.name || x.instance || x.id) : x));
            } else if (ins && typeof ins === 'object') {
                raw = Object.keys(ins);
            } else if (typeof ins === 'string' && ins !== '*') {
                raw = [ins];
            }
            for (let i = 0; i < raw.length; i++) {
                const name = typeof raw[i] === 'string' || typeof raw[i] === 'number' ? String(raw[i]).trim() : '';
                if (!name || name === '*') continue;
                if (/overlay|chime|speech|tts|nav/i.test(name)) continue;
                if (list.indexOf(name) < 0) list.push(name);
            }
        } catch (e) { /* fallback below */ }
    }
    if (!list.length) return ['CarPlayMedia'];
    const rank = (x) => {
        if (/carplay/i.test(x)) return 0;
        if (/bt|bluetooth|a2dp/i.test(x)) return 1;
        if (/usb|ipod|mtp/i.test(x)) return 2;
        if (/androidauto|android|aap|projected/i.test(x)) return 3;
        if (/music|internal|hdd/i.test(x)) return 4;
        return 5;
    };
    list.sort((a, b) => rank(a) - rank(b));
    return list.slice(0, 10);
}

function formatRadioFrequency(freqKhz, waveBand) {
    const f = Number(freqKhz);
    if (!isFinite(f) || f <= 0 || f >= 2000000) return '';
    const wb = String(waveBand || '').toUpperCase();
    if (/AM|MW|LW/.test(wb) || f < 3000) return Math.round(f) + ' kHz';
    return (f / 1000).toFixed(1) + ' MHz';
}

function parseTunerStation(v) {
    if (!isObj(v)) return null;
    const sle = isObj(v.stationListEntry) ? v.stationListEntry : v;
    const longName = cleanMediaText(sle.stationLongName || v.stationLongName || '', 80);
    const shortName = cleanMediaText(sle.stationShortName || v.stationShortName || '', 40);
    const dabLong = cleanMediaText(v.dabEnsembleNameLong || '', 80);
    const dabShort = cleanMediaText(v.dabEnsembleNameShort || '', 40);
    const wb = String(sle.waveBand || v.waveBand || '').toUpperCase();
    const freqKhz = Number(sle.frequencyKhz !== undefined ? sle.frequencyKhz : v.frequencyKhz);
    const freqText = formatRadioFrequency(freqKhz, wb);

    let bandLabel = 'Radio FM';
    if (/DAB/.test(wb) || dabLong || dabShort) bandLabel = 'Radio DAB';
    else if (/AM|MW|LW/.test(wb) || (isFinite(freqKhz) && freqKhz > 0 && freqKhz < 3000)) bandLabel = 'Radio AM';

    const stationName = longName || shortName || freqText;
    const songTitle = cleanMediaText(sle.titleName || '', 160);
    const songArtist = cleanMediaText(sle.artistName || '', 80);

    let radioText = cleanMediaText(v.radioTextName || '', 160);
    if (!radioText && Array.isArray(v.radioTextPlusItemList)) {
        for (let i = 0; i < v.radioTextPlusItemList.length; i++) {
            const it = v.radioTextPlusItemList[i];
            if (!isObj(it)) continue;
            const ct = cleanMediaText(it.contentTextName || it.itemTextName || '', 160);
            if (ct) { radioText = ct; break; }
        }
    }

    if (!stationName && !songTitle && !radioText && !dabLong) {
        return { empty: true };
    }

    let title = '';
    let artist = '';
    if (songTitle) {
        title = songTitle;
        artist = songArtist
            ? (stationName ? (songArtist + ' · ' + stationName) : songArtist)
            : (stationName + (freqText && stationName !== freqText ? (' · ' + freqText) : ''));
    } else if (stationName) {
        title = stationName;
        if (radioText && radioText !== stationName) {
            artist = (freqText && stationName !== freqText) ? (freqText + ' · ' + radioText) : radioText;
        } else {
            artist = (freqText && stationName !== freqText) ? freqText : (dabLong || dabShort || '');
        }
    } else {
        title = radioText || dabLong;
        artist = freqText;
    }

    const rawPic = (v.pictureSlideShow && (v.pictureSlideShow.data || v.pictureSlideShow)) ||
        (sle.albumCoverPicture && (sle.albumCoverPicture.data || sle.albumCoverPicture)) ||
        (sle.stationIconPicture && (sle.stationIconPicture.data || sle.stationIconPicture)) ||
        null;
    const coverBuf = toBytesBuffer(rawPic);
    const stationKey = [bandLabel, longName || shortName, isFinite(freqKhz) ? Math.round(freqKhz) : 0].join('|');

    return {
        empty: false,
        title,
        artist,
        shortName,
        longName,
        freqText,
        source: bandLabel,
        stationKey,
        coverBuf: hasImageMagic(coverBuf) ? coverBuf : null,
    };
}

// Whether two parsed tuner updates are the same station, so a picture sent for one may be shown for
// the other. Names are compared when both updates carry them (a station's long name can arrive after
// its short one); without names, the frequency identifies an FM/AM station, but not a DAB station,
// because one DAB ensemble frequency carries many stations.
function sameRadioStation(a, b) {
    if (!a || !b || a.source !== b.source || a.freqText !== b.freqText) return false;
    if (a.longName && b.longName) return a.longName === b.longName;
    if (a.shortName && b.shortName) return a.shortName === b.shortName;
    return a.source !== 'Radio DAB';
}

function fnv1aHex(buf) {
    if (!buf || !buf.length) return 'empty';
    let h = 2166136261;
    for (let i = 0; i < buf.length; i++) {
        h ^= buf[i];
        h = Math.imul(h, 16777619) >>> 0;
    }
    return 'b:' + buf.length + ':' + h.toString(16);
}

function hasImageMagic(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) return false;
    if (buf[0] === 0xff && buf[1] === 0xd8) return true;
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
    return false;
}

function isRenderableMediaCp(cp) {
    if (cp >= 0x20 && cp <= 0x7e) return true;
    // Polish Latin letters are part of song/artist metadata and must not be transliterated.
    if ([0x0104, 0x0105, 0x0106, 0x0107, 0x0118, 0x0119, 0x0141, 0x0142,
        0x0143, 0x0144, 0x00d3, 0x00f3, 0x015a, 0x015b, 0x0179, 0x017a,
        0x017b, 0x017c].indexOf(cp) >= 0) return true;
    if (cp >= 0x0370 && cp <= 0x04ff) return true; // Greek & Cyrillic
    if (cp === 0x00b0 || cp === 0x00b7 || cp === 0x2014 || cp === 0x2022 || cp === 0x2026) return true;
    if (cp >= 0x1100 && cp <= 0x11ff) return true; // Hangul Jamo
    if (cp >= 0x3000 && cp <= 0x30ff) return true; // CJK symbols, Hiragana, Katakana
    if (cp >= 0x3130 && cp <= 0x318f) return true; // Hangul Compatibility Jamo
    if (cp >= 0x31f0 && cp <= 0x31ff) return true; // Katakana phonetic extensions
    if (cp >= 0x3400 && cp <= 0x4dbf) return true; // CJK Extension A
    if (cp >= 0x4e00 && cp <= 0x9fff) return true; // CJK Unified Ideographs
    if (cp >= 0xf900 && cp <= 0xfaff) return true; // CJK Compatibility Ideographs
    if (cp >= 0xff00 && cp <= 0xffef) return true; // Halfwidth/Fullwidth forms
    if (cp >= 0xac00 && cp <= 0xd7af) return true; // Hangul syllables
    return false;
}

function isCjkBreakCp(cp) {
    return (cp >= 0x2e80 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xffef) || (cp >= 0xac00 && cp <= 0xd7af);
}

function cleanMediaText(raw, maxLen) {
    if (typeof raw !== 'string') return '';
    const rawTrim = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!rawTrim) return '';
    // Map common punctuation while keeping Polish, CJK, Japanese and Korean text intact.
    let mapped = rawTrim
        .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
        .replace(/[\u201C\u201D\u201E]/g, '"')
        .replace(/[\u2012\u2013\u2014\u2212]/g, '-')
        .replace(/\u2026/g, '...')
        .replace(/[\u00A0\u3000]/g, ' ')
        .replace(/\u00DF/g, 'ss')
        .replace(/\u00C6/g, 'AE')
        .replace(/\u00E6/g, 'ae')
        .replace(/\u00D8/g, 'O')
        .replace(/\u00F8/g, 'o')
        .replace(/\uFF08/g, '(')
        .replace(/\uFF09/g, ')')
        .replace(/\uFF01/g, '!')
        .replace(/\uFF1F/g, '?')
        .replace(/\uFF1A/g, ':')
        .replace(/\uFF5E/g, '~');
    if (typeof mapped.normalize === 'function') {
        // Preserve Polish letters when metadata arrives decomposed (e.g. 'ą' as 'a' + ogonek),
        // while folding other Latin accents to ASCII as before. Re-compose afterward so Japanese
        // dakuten/handakuten and Korean Hangul stay intact.
        mapped = mapped.normalize('NFD')
            .replace(/A\u0328/g, 'Ą').replace(/a\u0328/g, 'ą')
            .replace(/C\u0301/g, 'Ć').replace(/c\u0301/g, 'ć')
            .replace(/E\u0328/g, 'Ę').replace(/e\u0328/g, 'ę')
            .replace(/N\u0301/g, 'Ń').replace(/n\u0301/g, 'ń')
            .replace(/O\u0301/g, 'Ó').replace(/o\u0301/g, 'ó')
            .replace(/S\u0301/g, 'Ś').replace(/s\u0301/g, 'ś')
            .replace(/Z\u0301/g, 'Ź').replace(/z\u0301/g, 'ź')
            .replace(/Z\u0307/g, 'Ż').replace(/z\u0307/g, 'ż')
            .replace(/[\u0300-\u036f]/g, '')
            .normalize('NFC');
    }
    let kept = '';
    for (const ch of mapped) {
        const cp = ch.codePointAt(0);
        if (isRenderableMediaCp(cp)) {
            kept += ch;
        } else if (cp > 0x7e && cp < 0x0250) {
            // Remaining Latin-extended glyph: run through ASCII folder if transliterable
            const asc = foldAscii(ch);
            if (asc) kept += asc;
        }
    }
    kept = kept.replace(/\s+/g, ' ').trim();
    if (!kept) return rawTrim.length > 0 ? '[Track]' : '';
    const lim = maxLen || 160;
    return kept.length > lim ? (kept.slice(0, lim - 3).trim() + '...') : kept;
}

function extractMetaValue(v, depth) {
    if (typeof v === 'string') return v.replace(/\0/g, '').trim();
    if (!isObj(v) || depth > 3) return '';
    if (typeof v.stringValue === 'string') return v.stringValue.replace(/\0/g, '').trim();
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
        const s = extractMetaValue(v[keys[i]], depth + 1);
        if (s) return s;
    }
    return '';
}

function isNoSourcePlaceholder(s) {
    if (!s || typeof s !== 'string') return false;
    return /^(no active entertainment source|no entertainment source|no media( playing| source)?|no device connected|no source|entertainment)$/i.test(s.trim());
}

function parseMediaPlayerMetadata(meta) {
    const list = Array.isArray(meta) ? meta : (isObj(meta) && Array.isArray(meta.metadata) ? meta.metadata : null);
    if (list) {
        const map = {};
        let coverFile = '';
        let coverBytes = null;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (!isObj(e) || e.key === undefined) continue;
            let k = e.key;
            if (isObj(k)) k = k.name !== undefined ? k.name : k.value;
            k = typeof k === 'number' ? META_KEYS[k] : String(k).toUpperCase();
            if (k && /COVER|ARTWORK|THUMB|IMAGE/i.test(k)) {
                const rawBytes = toBytesBuffer(e.value) || (isObj(e.value)
                    ? toBytesBuffer(e.value.byteBufferValue || e.value.binaryValue || e.value.bytes || e.value.data) : null);
                if (rawBytes && hasImageMagic(rawBytes) && !coverBytes) coverBytes = rawBytes;
                const valStr = extractMetaValue(e.value, 0);
                if (valStr && !coverFile) coverFile = valStr.replace(/\0/g, '').trim();
                continue;
            }
            const val = extractMetaValue(e.value, 0);
            if (k && val && !map[k]) map[k] = val;
        }
        const title = cleanMediaText(map.TITLE || map.EPISODE || '', 160);
        const artist = cleanMediaText(map.ARTIST || map.SERIES || map.ALBUM_ARTIST || map.PERFORMER || '', 80);
        const album = cleanMediaText(map.ALBUM || '', 80);
        coverFile = coverFile || (typeof map.COVER_FILE === 'string' ? map.COVER_FILE.replace(/\0/g, '').trim() : '');
        if (!title && !artist) return null;
        if (!artist && isNoSourcePlaceholder(title)) return null;
        return { title: title || artist, artist: title ? artist : album, album, coverFile, coverBytes, explicitTitle: Boolean(title) };
    }
    if (!isObj(meta)) return null;
    const t = cleanMediaText(meta.title || meta.track || meta.episode || '', 160);
    const a = cleanMediaText(meta.artist || meta.series || meta.performer || '', 80);
    if (!t && !a) return null;
    if (!a && isNoSourcePlaceholder(t)) return null;
    return { title: t || a, artist: t ? a : '', album: cleanMediaText(meta.album || '', 80), coverFile: '', coverBytes: null, explicitTitle: Boolean(t) };
}

function parseHmiPlayerMetadata(v) {
    if (!isObj(v)) return null;
    const rawLine = (s) => (typeof s === 'string' ? s.replace(/[\0\r]+/g, '').trim() : '');
    const l1 = rawLine(v.firstLineText);
    const l2 = rawLine(v.secondLineText);
    const l3Raw = typeof v.threeRowText === 'string' ? v.threeRowText.replace(/\0/g, '').trim() : '';
    const t1 = ITEM_TYPES[v.firstLineType] || '';
    const t2 = ITEM_TYPES[v.secondLineType] || '';
    const uiType = v.uiType;
    const isThreeRow = uiType === 2 || uiType === 'THREE_ROWS_TEXT' || l3Raw.length > 0;

    // Extract any unique track/episode line inside threeRowText (BMW often sends Show in firstLineText,
    // Date/Album in secondLineText, and Episode/Track in threeRowText).
    const trackId = typeof v.trackId === 'number' && isFinite(v.trackId) ? v.trackId : null;
    const l3Parts = l3Raw ? l3Raw.split(/\n+/).map((s) => s.trim()).filter(Boolean) : [];
    const shape = (t1 || String(v.firstLineType !== undefined ? v.firstLineType : '?')) + '/' +
        (t2 || String(v.secondLineType !== undefined ? v.secondLineType : '?')) +
        (l3Raw ? ('/3R(' + l3Parts.length + ')') : '');
    if ((!l1 || isNoSourcePlaceholder(l1)) && (!l2 || isNoSourcePlaceholder(l2)) && (!l3Parts.length || l3Parts.every(isNoSourcePlaceholder))) {
        return { empty: true, trackId, shape };
    }
    const l3Unique = [];
    for (let i = 0; i < l3Parts.length; i++) {
        const s = l3Parts[i];
        if (s !== l1 && s !== l2 && l3Unique.indexOf(s) < 0) l3Unique.push(s);
    }

    const l1l2AreMetaOnly = (t1 === 'ARTIST' && t2 === 'ALBUM') ||
        (t1 === 'ALBUM' && t2 === 'ARTIST') || (t1 === 'ARTIST' && !l2) || (t1 === 'ALBUM' && !l2);
    let rawTitle = '';
    let explicitTitle = false;
    if (t1 === 'TITLE' && l1) {
        rawTitle = l1;
        explicitTitle = true;
    } else if (t2 === 'TITLE' && l2) {
        rawTitle = l2;
        explicitTitle = true;
    } else if (l1l2AreMetaOnly && l3Unique.length > 0) {
        rawTitle = l3Unique[0];
        explicitTitle = true;
    } else if (l1 && t1 !== 'ARTIST' && t1 !== 'ALBUM') {
        rawTitle = l1;
        explicitTitle = Boolean(l3Unique.length > 0);
    } else if (l3Unique.length > 0) {
        rawTitle = l3Unique[0];
        explicitTitle = true;
    } else if (isThreeRow && l3Parts.length > 0) {
        rawTitle = l3Parts[l3Parts.length - 1];
        explicitTitle = Boolean(rawTitle);
    } else {
        rawTitle = l1 || l2 || '';
        explicitTitle = false;
    }

    // Choose artist / show name (never concatenate album/date onto artist like "Artist - Album")
    let rawArtist = '';
    if (t1 === 'ARTIST' && l1 && l1 !== rawTitle) rawArtist = l1;
    else if (t2 === 'ARTIST' && l2 && l2 !== rawTitle) rawArtist = l2;
    else if (l1 && l1 !== rawTitle && t1 !== 'ALBUM') rawArtist = l1;
    else if (l2 && l2 !== rawTitle && t2 !== 'ALBUM') rawArtist = l2;
    else if (l1 && l1 !== rawTitle) rawArtist = l1;
    else if (l2 && l2 !== rawTitle) rawArtist = l2;

    let rawAlbum = (t1 === 'ALBUM' && l1) ? l1 : ((t2 === 'ALBUM' && l2) ? l2 : '');
    const explicitAlbum = Boolean(rawAlbum);
    if (!rawAlbum) {
        for (let i = 0; i < l3Unique.length; i++) {
            const cand = l3Unique[i];
            if (cand && cand !== rawTitle && cand !== rawArtist && !isNoSourcePlaceholder(cand)) { rawAlbum = cand; break; }
        }
    }
    const title = cleanMediaText(rawTitle, 160);
    const artist = cleanMediaText(rawArtist, 80);
    const album = cleanMediaText(rawAlbum, 80);

    if (!title && !artist) return { empty: true, trackId, shape };
    return {
        empty: false,
        title: title || artist,
        artist: title ? artist : album,
        album,
        explicitTitle,
        explicitAlbum,
        firstType: t1,
        secondType: t2,
        trackId,
        shape,
    };
}

/**
 * Resize long titles (Latin & CJK) down across `sizes` until `minSize`; if still wider than `maxW`,
 * split cleanly between words (Latin) or characters (CJK) and paginate across segments over time.
 */
function paginateTitle(cv, title, maxW, sizes, minSize, elapsedMs) {
    const szList = Array.isArray(sizes) && sizes.length ? sizes : [30, 27, 24, 22];
    const minSz = minSize || szList[szList.length - 1] || 22;
    const clean = cleanMediaText(String(title || ''), 220);
    if (!clean) return { text: '', size: szList[0], page: 0, pages: 1 };

    for (let i = 0; i < szList.length; i++) {
        const sz = szList[i];
        if (cv.textWidth(clean, sz, BOLD_OPTS) <= maxW) {
            return { text: clean, size: sz, page: 0, pages: 1 };
        }
    }

    // Tokenize into words (Latin runs) & single characters (CJK) so CJK wraps without inserting extra spaces
    const tokens = [];
    let curWord = '';
    let pendingSpace = false;
    for (const ch of clean) {
        if (/\s/.test(ch)) {
            if (curWord) {
                tokens.push({ str: curWord, spaceBefore: pendingSpace });
                curWord = '';
                pendingSpace = false;
            }
            if (tokens.length > 0) pendingSpace = true;
            continue;
        }
        const cp = ch.codePointAt(0);
        if (isCjkBreakCp(cp)) {
            if (curWord) {
                tokens.push({ str: curWord, spaceBefore: pendingSpace });
                curWord = '';
                pendingSpace = false;
            }
            tokens.push({ str: ch, spaceBefore: pendingSpace });
            pendingSpace = false;
        } else {
            curWord += ch;
        }
    }
    if (curWord) tokens.push({ str: curWord, spaceBefore: pendingSpace });

    const segs = [];
    const contW = cv.textWidth('..', minSz, BOLD_OPTS);
    let idx = 0;

    while (idx < tokens.length && segs.length < 6) {
        const firstTok = tokens[idx++];
        let line = firstTok.str;
        if (cv.textWidth(line, minSz, BOLD_OPTS) > maxW - contW && line.length > 3) {
            // Very long single non-CJK token without spaces: slice cleanly to fit
            let part = line;
            while (part.length > 3 && cv.textWidth(part + '..', minSz, BOLD_OPTS) > maxW) {
                part = part.slice(0, -1);
            }
            const rest = line.slice(part.length);
            if (rest) tokens.splice(idx, 0, { str: rest, spaceBefore: false });
            segs.push({ text: part, truncated: idx < tokens.length });
            continue;
        }
        while (idx < tokens.length) {
            const nxt = tokens[idx];
            const cand = line + (nxt.spaceBefore ? ' ' : '') + nxt.str;
            const isFinal = (idx === tokens.length - 1);
            const limitW = isFinal ? maxW : (maxW - contW);
            if (cv.textWidth(cand, minSz, BOLD_OPTS) <= limitW) {
                line = cand;
                idx++;
            } else {
                break;
            }
        }
        segs.push({ text: line, truncated: idx < tokens.length });
    }

    if (segs.length <= 1) {
        return { text: (segs[0] && segs[0].text) || clean, size: minSz, page: 0, pages: 1 };
    }

    const formatted = [];
    for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        formatted.push(s.truncated ? (s.text + (i === segs.length - 1 && segs.length === 6 ? '...' : '..')) : s.text);
    }

    const FIRST_HOLD_MS = 3500;
    const NEXT_HOLD_MS = 2800;
    const totalCycle = FIRST_HOLD_MS + (formatted.length - 1) * NEXT_HOLD_MS;
    const tIn = Math.max(0, typeof elapsedMs === 'number' && isFinite(elapsedMs) ? elapsedMs : 0) % totalCycle;
    const page = tIn < FIRST_HOLD_MS ? 0 : (1 + Math.floor((tIn - FIRST_HOLD_MS) / NEXT_HOLD_MS));
    const safePage = Math.max(0, Math.min(formatted.length - 1, page));
    return { text: formatted[safePage], size: minSz, page: safePage, pages: formatted.length };
}

/**
 * Longest prefix of `text` that fits `maxW` at `size` with a trailing '...'.
 * Binary search: this runs on every render tick, so don't measure once per
 * dropped code point.
 */
function truncateTitleToWidth(cv, text, maxW, size) {
    const cps = Array.from(text);
    const cutAt = (n) => cps.slice(0, n).join('').trim() + '...';
    let lo = 3;
    let hi = cps.length - 1;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (cv.textWidth(cutAt(mid), size, BOLD_OPTS) <= maxW) lo = mid;
        else hi = mid - 1;
    }
    return cutAt(lo);
}

/**
 * C^1 smooth fixed-duration ease-in -> constant-speed glide -> ease-out progression.
 * Using a fixed ramp (~350 ms) prevents multi-second dead zones on very long song titles
 * while keeping the steady reading cruise slow (~24 px/s forward, ~34 px/s return).
 */
function easeMarqueeMove(elapsedMoveMs, totalMoveMs, rampMs) {
    if (totalMoveMs <= 0) return 1;
    const t = Math.max(0, Math.min(totalMoveMs, elapsedMoveMs));
    const r = Math.max(1, Math.min(rampMs, totalMoveMs * 0.25));
    const denom = totalMoveMs - r;
    if (t < r) return (t * t) / (2 * r * denom);
    if (t < totalMoveMs - r) return (t - 0.5 * r) / denom;
    const u = totalMoveMs - t;
    return 1 - (u * u) / (2 * r * denom);
}

/**
 * Smooth back-and-forth horizontal marquee for long titles and lyrics:
 * fits cleanly inside `maxW` across `sizes` if possible; otherwise glides slowly
 * at a steady reading pace from start -> end -> start with comfortable end pauses.
 * With `scroll === false` (setting `mediaScrollTitle` off) a title that doesn't fit is
 * cut off with '...' instead.
 */
function computeTitleMarquee(cv, title, maxW, sizes, minSize, elapsedMs, scroll) {
    const szList = Array.isArray(sizes) && sizes.length ? sizes : [38, 35, 32];
    const minSz = minSize || szList[szList.length - 1] || 32;
    const clean = cleanMediaText(String(title || ''), 220);
    if (!clean) return { text: '', size: szList[0], scrolling: false, offsetPx: 0, rawOffsetPx: 0, overflow: 0, textW: 0 };

    for (let i = 0; i < szList.length; i++) {
        const sz = szList[i];
        const w = cv.textWidth(clean, sz, BOLD_OPTS);
        if (w <= maxW) {
            return { text: clean, size: sz, scrolling: false, offsetPx: 0, rawOffsetPx: 0, overflow: 0, textW: w };
        }
    }

    const textW = cv.textWidth(clean, minSz, BOLD_OPTS);
    const overflow = Math.max(0, Math.ceil(textW - maxW));
    if (overflow <= 2) {
        return { text: clean, size: minSz, scrolling: false, offsetPx: 0, rawOffsetPx: 0, overflow: 0, textW };
    }

    if (scroll === false) {
        const cut = truncateTitleToWidth(cv, clean, maxW, minSz);
        return { text: cut, size: minSz, scrolling: false, offsetPx: 0, rawOffsetPx: 0, overflow: 0, textW: cv.textWidth(cut, minSz, BOLD_OPTS) };
    }

    const START_HOLD_MS = 1400;
    const END_HOLD_MS = 2000;
    const RAMP_MS = 350;
    const fwdMs = Math.max(2400, Math.round((overflow / 24) * 1000));
    const backMs = Math.max(1800, Math.round((overflow / 34) * 1000));
    const totalCycle = START_HOLD_MS + fwdMs + END_HOLD_MS + backMs;
    const tIn = Math.max(0, typeof elapsedMs === 'number' && isFinite(elapsedMs) ? elapsedMs : 0) % totalCycle;

    let rawOff = 0;
    if (tIn < START_HOLD_MS) {
        rawOff = 0;
    } else if (tIn < START_HOLD_MS + fwdMs) {
        rawOff = overflow * easeMarqueeMove(tIn - START_HOLD_MS, fwdMs, RAMP_MS);
    } else if (tIn < START_HOLD_MS + fwdMs + END_HOLD_MS) {
        rawOff = overflow;
    } else {
        rawOff = overflow * (1 - easeMarqueeMove(tIn - START_HOLD_MS - fwdMs - END_HOLD_MS, backMs, RAMP_MS));
    }
    const rawOffsetPx = Math.max(0, Math.min(overflow, rawOff));
    const offsetPx = Math.max(0, Math.min(overflow, Math.round(rawOffsetPx)));
    return { text: clean, size: minSz, scrolling: true, offsetPx, rawOffsetPx, overflow, textW };
}

function parseTimeStruct(v) {
    if (!isObj(v)) return null;
    if (v.hasProgress === false) return null;
    const e = Number(v.elapsed);
    const t = Number(v.total);
    if (!isFinite(e) || !isFinite(t) || !(t > 0) || e < 0) return null;
    if (t >= 0xFFFFFFF0 || e >= 0xFFFFFFF0) return null;
    const scale = (t > 21600 || e > 21600) ? 1000 : 1;
    const totalSec = t / scale;
    const elapsedSec = e / scale;
    if (totalSec <= 0 || totalSec > 6 * 3600 || elapsedSec > totalSec + 2) return null;
    return {
        elapsedSec: Math.min(totalSec, Math.max(0, elapsedSec)),
        totalSec,
    };
}

function toBytesBuffer(raw) {
    if (!raw) return null;
    if (Buffer.isBuffer(raw)) return raw;
    if (raw instanceof Uint8Array) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    if (typeof ArrayBuffer !== 'undefined') {
        if (ArrayBuffer.isView(raw)) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
        if (raw instanceof ArrayBuffer) return Buffer.from(raw);
    }
    if (Array.isArray(raw) && raw.length > 0) return Buffer.from(raw);
    if (typeof raw === 'string' && raw.length > 64 && /^(?:\/9j\/|iVBOR)/.test(raw.trim())) {
        try { return Buffer.from(raw.trim(), 'base64'); } catch (e) { return null; }
    }
    if (isObj(raw)) {
        if (raw.type === 'Buffer' && Array.isArray(raw.data)) return Buffer.from(raw.data);
        const nested = raw.data || raw.bytes || raw.byteBufferValue || raw.binaryValue;
        if (nested && nested !== raw) return toBytesBuffer(nested);
    }
    return null;
}

let cachedDemoCover = null;
function getDemoCover() {
    if (cachedDemoCover) return cachedDemoCover;
    const n = COVER_SIDE;
    const d = Buffer.allocUnsafe(n * n * 4);
    for (let y = 0; y < n; y++) {
        const fy = y / (n - 1);
        for (let x = 0; x < n; x++) {
            const fx = x / (n - 1);
            const dx = fx - 0.5, dy = fy - 0.44;
            const dist = Math.sqrt(dx * dx + dy * dy);
            let r = Math.round(18 + 42 * (1 - fy) + 60 * fx);
            let g = Math.round(52 + 115 * (1 - dist * 1.4));
            let b = Math.round(118 + 125 * (1 - fy * 0.6));
            if (dist < 0.23) {
                r = 235; g = 188; b = 96;
            } else if (fy > 0.68 && ((y % 5) === 0)) {
                r = Math.round(r * 0.55); g = Math.round(g * 0.7); b = Math.min(255, Math.round(b * 1.15));
            }
            const o = (y * n + x) * 4;
            d[o] = Math.max(0, Math.min(255, r));
            d[o + 1] = Math.max(0, Math.min(255, g));
            d[o + 2] = Math.max(0, Math.min(255, b));
            d[o + 3] = 255;
        }
    }
    cachedDemoCover = { w: n, h: n, d, accent: [56, 178, 246], id: 'demo' };
    return cachedDemoCover;
}

class MediaTracker {
    constructor(opts) {
        const o = opts || {};
        this.hmiMeta = null;
        this._hmiMetaAt = 0;
        this.hmiMainThird = '';
        this.hmiMain = null;
        this._hmiMainAt = 0;
        this.mpMeta = null;
        this.mpPlaying = false;
        this.mpUpdatedAt = 0;
        this._mpInstances = Object.create(null);
        this._mpSubs = [];
        this._activeMpInst = '';
        this.radioMeta = null;
        this._radioActive = false;
        this._radioUpdatedAt = 0;
        this.time = null; // { elapsedSec, totalSec, atMs }
        this.playing = false;
        this.source = '';
        this.trackKey = '';
        this.trackSinceMs = 0;
        this.titleKey = '';
        this.titleSinceMs = 0;
        this._lastHmiProg = null;
        this._hmiProgAdvAt = 0;
        this._hmiProgAdvCount = 0;
        this._hmiProgStallSince = 0;
        this.cover = null; // { w, h, d, accent, id }
        this.coverRev = 0;
        this._coverOrigin = 'media';
        this._coverOwnerInst = '';
        this.coverCache = []; // [{ key, cover }] (keyed strictly by image byte FNV-1a hash!)
        this._coverUpdatedAt = 0;
        this._coverClearAt = 0;
        this._coverPending = true;
        this._song = ''; // 'title|artist' last announced as a new track, and by which source
        this._songBy = '';
        this._coverSong = ''; // the song the media art was awaited for; '' when not known
        this._lastTrackChangeAt = 0;
        this._lastEmptyCoverAt = 0;
        this._hmiEmptySince = 0;
        this._hmiEmptyTimer = null;
        this._everActive = false;
        this._chunkState = null; // { id, totalSize, buf, written }
        this._decodeTimer = null;
        this._pendingDecode = null; // { inst, key, trackSig, buf, seq }
        this._coverRefetchTimer = null;
        this._coverRefetchTimer2 = null;
        this._coverRefetchTimer3 = null;
        this._coverRefetchTimer4 = null;
        this._coverFileRetryTimer = null;
        this._hmiEmptyRefetchTimer = null;
        this._refetchActiveKey = '';
        this._refetchDoneKey = '';
        this._hmiQueryInFlight = false;
        this._mpQueryInFlight = Object.create(null);
        this._coverFileInFlight = false;
        this._coverFileOwner = '';
        this._coverFilePath = '';
        this._coverFileWatch = null;
        this._decodeSeq = 0;
        this._trackGen = 0;
        this._sourceEpoch = 0;
        this._activeDecode = null;
        this._nextDecode = null;
        this._nextDecodeWaitTimer = null;
        this.coverDecodeStats = { aborted: 0, staleSkipped: 0, coalesced: 0, jsFallback: 0 };
        this.coverQueryStats = { ok: 0, empty: 0, skipped: 0, aborted: 0, staleGen: 0, jsFallback: 0 };
        this.trackGenReasons = { hmi_meta: 0, hmi_main: 0, hmi_prog: 0, mp_meta: 0, mp_state: 0, mp_prog: 0, track_id: 0, other: 0 };
        this._lastReliableTrackId = null;
        this._lastReliableTrackEpoch = -1;
        this._refreshBatchSeq = 0;
        this._boundToken = null;
        this._coverFileSeq = 0;
        this._hmiSub = null;
        this._mpSub = null;
        this._hmiSourceKind = '';
        // The station picture has its own slot: it never replaces the media art, nor the other way round
        this.radioCover = null;
        this.radioCoverRev = 0;
        this._radioCoverStation = null; // the station (parsed) the picture was sent for
        this._radioDecodeSeq = 0;
        this._radioDecodeHandle = null;
        this._tunerStationName = '';

        // Right-wing BC page cycling state (checkbox-driven; isolated per-channel stalk tracking)
        this.bcStep = 0;
        this.pageIndex = 0;
        this.bcClicks = 0;
        this.lastBcAt = 0;
        this.lastBcSource = '';
        this.onBcClick = typeof o.onBcClick === 'function' ? o.onBcClick : null;
        this.onMediaChange = typeof o.onMediaChange === 'function' ? o.onMediaChange : null;
        this._kombiSelBase = null;
        this._kombiBcBase = null;
        this._kombiBcSeen = false;
        this._stalkRest = null;
        this._stalkChannels = Object.create(null);
        this._lastTurnSignalAt = 0;
        this.rawStalk = null;
        this.rawKombiSel = null;

        this._subs = [];
        this._stopped = false;
    }

    _notifyMediaChange(reason) {
        if (typeof this.onMediaChange === 'function') {
            try { this.onMediaChange(reason || 'meta'); } catch (e) { /* ignore listener errors */ }
        }
    }

    _cacheGet(key) {
        for (let i = 0; i < this.coverCache.length; i++) {
            if (this.coverCache[i].key === key) return this.coverCache[i].cover;
        }
        return null;
    }

    _activeSlotCoverKeys() {
        const pinned = Object.create(null);
        if (this.cover && this.cover.id) pinned[this.cover.id] = true;
        if (this._mpInstances) {
            const keys = Object.keys(this._mpInstances);
            for (let i = 0; i < keys.length; i++) {
                const slot = this._mpInstances[keys[i]];
                if (slot && slot.meta && slot.meta.coverKey) {
                    pinned[slot.meta.coverKey] = true;
                }
            }
        }
        return pinned;
    }

    _cachePut(key, cover) {
        for (let i = this.coverCache.length - 1; i >= 0; i--) {
            if (this.coverCache[i].key === key) this.coverCache.splice(i, 1);
        }
        this.coverCache.unshift({ key, cover });
        if (this.coverCache.length > 4) {
            const pinned = this._activeSlotCoverKeys();
            while (this.coverCache.length > 4) {
                let evictIdx = -1;
                for (let i = this.coverCache.length - 1; i >= 1; i--) {
                    if (!pinned[this.coverCache[i].key]) {
                        evictIdx = i;
                        break;
                    }
                }
                this.coverCache.splice(evictIdx >= 0 ? evictIdx : (this.coverCache.length - 1), 1);
            }
        }
    }

    _notifyDoneCbs(cbs, ok, reason) {
        if (!Array.isArray(cbs) || !cbs.length) return;
        for (let i = 0; i < cbs.length; i++) {
            const fn = cbs[i];
            if (typeof fn === 'function') fn(ok, reason);
        }
    }

    _clearNextDecode(reason) {
        if (this._nextDecodeWaitTimer) {
            clearTimeout(this._nextDecodeWaitTimer);
            this._nextDecodeWaitTimer = null;
        }
        const next = this._nextDecode;
        this._nextDecode = null;
        if (next) {
            if (reason === 'stale_gen') this.coverDecodeStats.staleSkipped++;
            this._notifyDoneCbs(next.doneCbs, false, reason || 'stale_gen');
        }
    }

    _cancelActiveDecode(reason, forceDestroy) {
        const cur = this._activeDecode;
        if (!cur) return;
        if (!cur.cancelled) {
            cur.cancelled = true;
            this.coverDecodeStats.aborted++;
            if (this.coverQueryStats) this.coverQueryStats.aborted++;
        }
        if (cur.payloadSent && !forceDestroy) {
            return;
        }
        if (cur.handle && typeof cur.handle.cancel === 'function') {
            cur.handle.cancel();
        }
        if (this._activeDecode === cur) {
            this._activeDecode = null;
            this._notifyDoneCbs(cur.doneCbs, false, reason || 'stale_gen');
        }
    }

    _flushNextDecodeSoon(delayMs) {
        if (this._stopped || !this._nextDecode || this._nextDecodeWaitTimer) return;
        const ms = (typeof delayMs === 'number' && delayMs >= 0) ? delayMs : 0;
        this._nextDecodeWaitTimer = setTimeout(() => {
            this._nextDecodeWaitTimer = null;
            if (this._stopped || !this._nextDecode) return;
            if (this._activeDecode) return;
            const job = this._nextDecode;
            this._nextDecode = null;
            this._launchDecodeJob(job);
        }, ms);
        if (this._nextDecodeWaitTimer && typeof this._nextDecodeWaitTimer.unref === 'function') {
            this._nextDecodeWaitTimer.unref();
        }
    }

    _isDecodeJobCurrent(job) {
        if (!job || this._stopped || job.cancelled || job.seq !== this._decodeSeq) return false;
        if (job.owner) {
            return job.reqGen === (this._trackGen || 0) && this._canMpOwnCover(job.owner, null);
        }
        return job.sourceEpoch === (this._sourceEpoch || 0);
    }

    _launchDecodeJob(job) {
        if (!job || !this._isDecodeJobCurrent(job)) {
            if (job && this._pendingDecode && this._pendingDecode.seq === job.seq) {
                this._pendingDecode = null;
            }
            if (job) {
                this.coverDecodeStats.staleSkipped++;
                this._notifyDoneCbs(job.doneCbs, false, 'stale_gen');
            }
            return;
        }
        this._activeDecode = job;
        job.startedAt = Date.now();
        job.deadlineAt = job.startedAt + 3000;
        const opts = {};
        opts.isCurrent = () => this._isDecodeJobCurrent(job);
        opts.onSent = () => { job.payloadSent = true; };
        const handle = decodeCoverThumbAsync(job.buf, COVER_SIDE, opts, (thumb, reason) => {
            const wasActive = (this._activeDecode === job);
            if (wasActive) this._activeDecode = null;
            if (reason === 'js_fallback') {
                this.coverDecodeStats.jsFallback++;
                if (this.coverQueryStats) this.coverQueryStats.jsFallback++;
            }
            if (reason === 'stale_gen') {
                this.coverDecodeStats.staleSkipped++;
                if (this.coverQueryStats) this.coverQueryStats.staleGen++;
            }
            const ok = (reason !== 'stale_gen') ? job.commitThumb(thumb) : false;
            if (!ok && this._pendingDecode && this._pendingDecode.seq === job.seq) {
                this._pendingDecode = null;
            }
            const outReason = ok ? 'none' : (reason === 'stale_gen' || !this._isDecodeJobCurrent(job) ? 'stale_gen' : 'bad_magic');
            this._notifyDoneCbs(job.doneCbs, ok, outReason);
            if (this._nextDecode && !this._activeDecode) {
                this._flushNextDecodeSoon(0);
            }
        });
        if (this._activeDecode === job) {
            job.handle = handle;
        }
    }

    _flushAndCancelPendingDecode(forNewInst) {
        if (this._decodeTimer) {
            clearTimeout(this._decodeTimer);
            this._decodeTimer = null;
        }
        const pend = this._pendingDecode;
        this._pendingDecode = null;
        if (!pend || !pend.inst || pend.inst === forNewInst) return;
        const slot = this._mpInstances && this._mpInstances[pend.inst];
        if (!slot || !slot.meta) return;
        const curSig = (slot.meta.title || '') + '|' + (slot.meta.artist || '');
        if (slot.meta.coverKey === pend.key &&
            (!pend.trackSig || pend.trackSig === curSig) &&
            (!slot.meta.coverTrackSig || slot.meta.coverTrackSig === curSig) &&
            !slot.meta.coverFile &&
            !slot.meta.coverBytes &&
            !this._cacheGet(pend.key)) {
            this._stashCoverThumb(slot.meta, pend.buf);
        }
    }

    _cancelPendingDecodeForInst(inst) {
        if (!inst) return;
        let touched = false;
        if (this._pendingDecode && this._pendingDecode.inst === inst) {
            this._pendingDecode = null;
            if (this._decodeTimer) {
                clearTimeout(this._decodeTimer);
                this._decodeTimer = null;
            }
            touched = true;
        }
        if (this._activeDecode && this._activeDecode.owner === inst) {
            touched = true;
            this._cancelActiveDecode('stale_gen', true);
        }
        if (this._nextDecode && this._nextDecode.owner === inst) {
            touched = true;
            this._clearNextDecode('stale_gen');
        }
        if (touched && (!this._activeDecode || this._activeDecode.owner === inst) && (!this._nextDecode || this._nextDecode.owner === inst)) {
            this._decodeSeq++;
        }
    }

    _isReliableTrackId(id) {
        return typeof id === 'number' && isFinite(id) && id > 0;
    }

    _tryCoalesceTrackBound(kind, now, relTrackId, mainSig, preTrackId) {
        const curEpoch = this._sourceEpoch || 0;
        const curGen = this._trackGen || 0;
        const tok = this._boundToken;
        const hasRel = this._isReliableTrackId(relTrackId);
        if (tok && !tok.settled && tok.epoch === curEpoch && tok.gen === curGen && (now - tok.atMs) >= 0 && (now - tok.atMs) <= 600) {
            const idConflict = Boolean(hasRel && this._isReliableTrackId(tok.trackId) && relTrackId !== tok.trackId);
            const matchesPreOnly = Boolean(kind === 'meta' && hasRel && this._isReliableTrackId(tok.preTrackId) && relTrackId === tok.preTrackId);
            const alreadySeen = Boolean(tok.kinds[kind]);
            if (!idConflict && !matchesPreOnly && !alreadySeen) {
                tok.kinds[kind] = true;
                if (hasRel && !this._isReliableTrackId(tok.trackId)) tok.trackId = relTrackId;
                if (mainSig && !tok.mainSig) tok.mainSig = mainSig;
                return { coalesced: true, hadProg: Boolean(tok.kinds.prog && kind !== 'prog') };
            }
        }
        const kinds = Object.create(null);
        kinds[kind] = true;
        this._boundToken = {
            epoch: curEpoch,
            gen: curGen,
            atMs: now,
            kinds,
            trackId: hasRel ? relTrackId : null,
            preTrackId: this._isReliableTrackId(preTrackId) ? preTrackId : null,
            mainSig: mainSig || '',
            settled: false,
        };
        return { coalesced: false, hadProg: false };
    }

    _syncBoundTokenGen() {
        if (this._boundToken && this._boundToken.epoch === (this._sourceEpoch || 0)) {
            this._boundToken.gen = this._trackGen || 0;
        }
    }

    _emitCoverDiag(fields) {
        const f = fields || {};
        if (this.coverQueryStats && (f.ev === 'query' || f.ev === 'refetch_skip' || f.ev === 'file')) {
            if (f.result === 'ok') this.coverQueryStats.ok++;
            else if (f.result === 'empty') this.coverQueryStats.empty++;
            else if (f.result === 'skipped') this.coverQueryStats.skipped++;
            if (f.rejectReason === 'stale_gen') this.coverQueryStats.staleGen++;
        }
        if (!_coverDiagProbe) return;
        const instKeys = Object.keys(this._mpInstances || {});
        const mpInsts = [];
        for (let i = 0; i < instKeys.length && i < 8; i++) mpInsts.push(diagInst(instKeys[i]));
        const meta = this.hmiMeta || this.mpMeta;
        const payload = {
            ev: String(f.ev || 'query').slice(0, 24),
            mpInsts,
            source: diagSource(f.source || this.source),
            ownerInst: diagInst(f.ownerInst !== undefined ? f.ownerInst : this._coverOwnerInst),
            rawShape: f.rawShape || diagRawShape(meta),
            sink: diagSink(f.sink),
            hasBuf: Boolean(f.hasBuf),
            bufLen: typeof f.bufLen === 'number' && isFinite(f.bufLen) ? Math.max(0, Math.round(f.bufLen)) : 0,
            magic: f.magic || 'none',
            totalSize: typeof f.totalSize === 'number' && isFinite(f.totalSize) ? Math.max(0, Math.round(f.totalSize)) : 0,
            offset: typeof f.offset === 'number' && isFinite(f.offset) ? Math.max(0, Math.round(f.offset)) : 0,
            scheme: f.scheme || 'none',
            stage: f.stage || 'none',
            result: f.result || 'pending',
            ms: typeof f.ms === 'number' && isFinite(f.ms) ? Math.max(0, Math.round(f.ms)) : 0,
            cacheHit: Boolean(f.cacheHit),
            rejectReason: f.rejectReason || 'none',
            coverRev: this.coverRev || 0,
            coverNull: !this.cover,
        };
        try { _coverDiagProbe(payload); } catch (e) { /* ignore probe error */ }
    }

    _findMpSub(inst) {
        if (!inst) return null;
        const list = this._mpSubs.length
            ? this._mpSubs
            : (this._mpSub ? [{ inst: 'CarPlayMedia', sub: this._mpSub }] : []);
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e && e.inst === inst && e.sub && e.sub.proxy && typeof e.sub.proxy.getValue === 'function') {
                return e;
            }
        }
        return null;
    }

    _refetchKeyFor(inst, mode) {
        const instPart = inst || this._activeMpInst || 'hmi';
        return instPart + '#' + (this._trackGen || 0) + (mode === 'nometa' ? ':nometa' : '');
    }

    _hasRefetchCycleFor(inst) {
        const key = this._refetchKeyFor(inst, '');
        return this._refetchActiveKey === key || this._refetchDoneKey === key;
    }

    _cancelCoverTimers() {
        if (this._lateCoverTimer) {
            clearTimeout(this._lateCoverTimer);
            this._lateCoverTimer = null;
        }
        if (this._coverRefetchTimer) {
            clearTimeout(this._coverRefetchTimer);
            this._coverRefetchTimer = null;
        }
        if (this._coverRefetchTimer2) {
            clearTimeout(this._coverRefetchTimer2);
            this._coverRefetchTimer2 = null;
        }
        if (this._coverRefetchTimer3) {
            clearTimeout(this._coverRefetchTimer3);
            this._coverRefetchTimer3 = null;
        }
        if (this._coverRefetchTimer4) {
            clearTimeout(this._coverRefetchTimer4);
            this._coverRefetchTimer4 = null;
        }
        if (this._coverFileRetryTimer) {
            clearTimeout(this._coverFileRetryTimer);
            this._coverFileRetryTimer = null;
        }
        if (this._hmiEmptyRefetchTimer) {
            clearTimeout(this._hmiEmptyRefetchTimer);
            this._hmiEmptyRefetchTimer = null;
        }
        if (this._hmiEmptyTimer) { clearTimeout(this._hmiEmptyTimer); this._hmiEmptyTimer = null; }
    }

    _mpRawCoverBytes() {
        let total = 0;
        const keys = Object.keys(this._mpInstances);
        for (let i = 0; i < keys.length; i++) {
            const slot = this._mpInstances[keys[i]];
            if (slot && slot.meta && Buffer.isBuffer(slot.meta.coverBytes)) {
                total += slot.meta.coverBytes.length;
            }
        }
        return total;
    }

    _stashCoverThumb(meta, buf) {
        if (!meta || !Buffer.isBuffer(buf) || buf.length < 16 || buf.length > MAX_BYTES || !hasImageMagic(buf)) return false;
        const key = meta.coverKey || fnv1aHex(buf);
        meta.coverKey = key;
        if (this._cacheGet(key)) return true;
        const thumb = decodeCoverThumb(buf, COVER_SIDE);
        if (!thumb) return false;
        thumb.id = key;
        this._cachePut(key, thumb);
        return true;
    }

    _clearRawCoverForKey(key) {
        if (!key || !this._mpInstances) return;
        const keys = Object.keys(this._mpInstances);
        for (let i = 0; i < keys.length; i++) {
            const slot = this._mpInstances[keys[i]];
            if (slot && slot.meta && slot.meta.coverKey === key && slot.meta.coverBytes) {
                slot.meta.coverBytes = null;
            }
        }
    }

    _pruneMpRawCovers(preferInst, activeDecodeInst) {
        const keys = Object.keys(this._mpInstances);
        for (let i = 0; i < keys.length; i++) {
            const slot = this._mpInstances[keys[i]];
            if (!slot || !slot.meta || !Buffer.isBuffer(slot.meta.coverBytes)) continue;
            const key = slot.meta.coverKey || fnv1aHex(slot.meta.coverBytes);
            slot.meta.coverKey = key;
            if (this._cacheGet(key)) {
                slot.meta.coverBytes = null;
                continue;
            }
            if (slot.meta.coverBytes.length > MAX_TOTAL_MP_RAW_COVER_BYTES) {
                if (!slot.meta.coverFile && slot.inst !== activeDecodeInst) {
                    this._stashCoverThumb(slot.meta, slot.meta.coverBytes);
                }
                slot.meta.coverBytes = null;
            }
        }
        let total = this._mpRawCoverBytes();
        if (total <= MAX_TOTAL_MP_RAW_COVER_BYTES) return;
        const candidates = [];
        for (let i = 0; i < keys.length; i++) {
            const slot = this._mpInstances[keys[i]];
            if (!slot || !slot.meta || !Buffer.isBuffer(slot.meta.coverBytes)) continue;
            candidates.push(slot);
        }
        candidates.sort((a, b) => {
            const ap = a.playing === true ? 2 : (a.inst === preferInst ? 1 : 0);
            const bp = b.playing === true ? 2 : (b.inst === preferInst ? 1 : 0);
            if (ap !== bp) return ap - bp;
            return (a.metaAt || a.updatedAt || 0) - (b.metaAt || b.updatedAt || 0);
        });
        for (let i = 0; i < candidates.length && total > MAX_TOTAL_MP_RAW_COVER_BYTES; i++) {
            const slot = candidates[i];
            const raw = slot.meta.coverBytes;
            if (!raw) continue;
            if (!slot.meta.coverFile && slot.inst !== activeDecodeInst) {
                this._stashCoverThumb(slot.meta, raw);
            }
            total -= raw.length;
            slot.meta.coverBytes = null;
        }
    }

    _getMpSlot(instName) {
        const inst = instName || 'CarPlayMedia';
        let slot = this._mpInstances[inst];
        if (!slot) {
            slot = {
                inst,
                source: sourceLabelForInstance(inst),
                meta: null,
                metaAt: 0,
                time: null,
                timeAt: 0,
                playing: null,
                stateAt: 0,
                updatedAt: 0,
            };
            this._mpInstances[inst] = slot;
        }
        return slot;
    }

    _pickActiveMp() {
        const keys = Object.keys(this._mpInstances);
        let best = null;
        for (let i = 0; i < keys.length; i++) {
            const e = this._mpInstances[keys[i]];
            if (!e) continue;
            if (!e.meta && !e.time && e.playing === null) continue;
            if (e.playing !== true && e.meta && /^(Android Auto|Apple CarPlay)$/i.test(e.meta.title) && !e.meta.artist) continue;
            if (!best) {
                best = e;
                continue;
            }
            const ePlay = e.playing === true ? 1 : 0;
            const bPlay = best.playing === true ? 1 : 0;
            if (ePlay !== bPlay) {
                if (ePlay > bPlay) best = e;
                continue;
            }
            const eHasMeta = e.meta && e.meta.title ? 1 : 0;
            const bHasMeta = best.meta && best.meta.title ? 1 : 0;
            if (eHasMeta !== bHasMeta && !(ePlay && e.time && !best.time)) {
                if (eHasMeta > bHasMeta) best = e;
                continue;
            }
            if (e.updatedAt !== best.updatedAt) {
                if (e.updatedAt > best.updatedAt) best = e;
                continue;
            }
            if (e.inst === 'CarPlayMedia' && best.inst !== 'CarPlayMedia') best = e;
        }
        return best;
    }

    _hasTrustedActiveMpOwner() {
        const slot = this._pickActiveMp();
        if (!slot || slot.playing !== true || !slot.meta) return false;
        if (!slot.meta.coverFile && !slot.meta.coverKey) return false;
        const hk = this._hmiSourceKind || '';
        const src = String(slot.source || '').toUpperCase();
        if (hk) {
            if (/CARPLAY/.test(hk) && src !== 'CARPLAY') return false;
            if (/^(BT|BLUETOOTH|A2DP)/.test(hk) && src !== 'BLUETOOTH') return false;
            if (/^(USB|IPOD|MTP)/.test(hk) && src !== 'USB') return false;
            if (/^(ANDROID|AAP|PROJECTED)/.test(hk) && src !== 'ANDROID AUTO') return false;
            if (/^(FM|AM|DAB|TUNER|RADIO|HD_RADIO|FM_DAB|SDARS|SXM)/.test(hk)) return false;
        }
        return true;
    }

    // The playing player already supplied art for the track the HMI now reports (the HMI can lag by seconds)
    _playerArtMatchesHmi() {
        const slot = this._coverOwnerInst ? this._mpInstances[this._coverOwnerInst] : null;
        return Boolean(this.cover && slot && slot.playing === true && slot.meta && slot.meta.coverKey &&
            slot.meta.coverKey === this.cover.id && this._mpMatchesHmiTrack(slot.meta, true, this._resolveHmiTrack()));
    }

    // song ('title|artist') and by (the source) are given only when metadata announced the track
    _markTrackChanged(reason, song, by) {
        if (this.trackGenReasons) {
            const rk = (reason && Object.prototype.hasOwnProperty.call(this.trackGenReasons, reason)) ? reason : 'other';
            this.trackGenReasons[rk]++;
        }
        const wallNow = Date.now();
        const coverJustArrived = (reason === 'track_id') ? false : Boolean(
            this.cover &&
            this._coverUpdatedAt > 0 &&
            (wallNow - this._coverUpdatedAt) <= 1200 &&
            (this._coverUpdatedAt >= this._lastTrackChangeAt ||
                (!this._coverPending && (wallNow - this._lastTrackChangeAt) <= 1200 &&
                    !(song && this._coverSong && this._coverSong !== song)))
        );
        // The HMI and the media player each announce every song: the second one must not undo the
        // art that already came for it.
        const songHasCover = Boolean(song && this.cover && !this._coverPending &&
            song === this._song && by !== this._songBy && song === this._coverSong);
        this._song = song || '';
        this._songBy = by || '';
        // Art nobody was waiting for, just before a new song: it came ahead of that song's metadata
        if (song && coverJustArrived && !this._coverSong) this._coverSong = song;
        const ownArt = reason === 'hmi_meta' && this._playerArtMatchesHmi();
        this._lastTrackChangeAt = wallNow;
        this._trackGen = (this._trackGen || 0) + 1;
        this._coverPending = !coverJustArrived && !songHasCover && !ownArt;
        if (this._coverPending && this.cover && this._lastEmptyCoverAt > 0 &&
            (wallNow - this._lastEmptyCoverAt) <= 1500 &&
            this._coverUpdatedAt < this._lastEmptyCoverAt && !this._coverClearAt) {
            this._coverClearAt = wallNow + 5000;
        }
    }

    _resolveHmiTrack() {
        const h = this.hmiMeta;
        const hArtistNorm = h ? (h.firstType === 'ARTIST' ? h.title : h.artist) : '';
        const hNeedsMainTitle = Boolean(h && !h.explicitTitle && (h.firstType === 'ARTIST' || h.firstType === 'ALBUM' || !h.title));
        let mainTitleCand = '';
        let hmiMainMatchesH = false;
        if (hNeedsMainTitle && this.hmiMain) {
            const cands = [this.hmiMain.l1, this.hmiMain.l2, this.hmiMain.l3];
            hmiMainMatchesH = Boolean(
                cands.some((c) => c && (
                    (hArtistNorm && c === hArtistNorm) ||
                    (h.artist && c === h.artist) ||
                    (h.album && c === h.album)
                ))
            );
            if (hmiMainMatchesH) {
                for (let i = 0; i < cands.length; i++) {
                    const c = cands[i];
                    if (!c || isNoSourcePlaceholder(c)) continue;
                    if (c === hArtistNorm || c === h.artist || c === h.album) continue;
                    mainTitleCand = c;
                    break;
                }
            }
        }
        const hmiTitle = (h && h.explicitTitle) ? h.title
            : (mainTitleCand || (h && this.hmiMainThird && hmiMainMatchesH && h.firstType === 'ARTIST' && this.hmiMainThird !== h.album ? this.hmiMainThird : ''));
        return { h, hArtistNorm, hNeedsMainTitle, hmiMainMatchesH, mainTitleCand, hmiTitle };
    }

    _mpMatchesHmiTrack(mpMeta, isPlaying, hmiInfo) {
        const info = hmiInfo || this._resolveHmiTrack();
        const h = info.h;
        if (!h) return true;
        if (isPlaying) return true;
        if (!mpMeta) return false;
        if (info.hmiTitle) {
            if (mpMeta.explicitTitle && mpMeta.title && mpMeta.title !== info.hmiTitle) return false;
            if (mpMeta.title !== info.hmiTitle) return false;
            const hArt = info.hArtistNorm || h.artist || '';
            if (hArt && mpMeta.artist && mpMeta.artist !== hArt) return false;
            return true;
        }
        return Boolean(
            mpMeta.title === h.title ||
            mpMeta.artist === h.title ||
            mpMeta.artist === h.artist ||
            (info.hArtistNorm && mpMeta.artist === info.hArtistNorm) ||
            (h.artist && mpMeta.album === h.artist) ||
            (h.album && mpMeta.album === h.album)
        );
    }

    _canMpOwnCover(inst, parsedMeta) {
        if (!inst) return true;
        const slot = this._mpInstances && this._mpInstances[inst];
        const isPlaying = Boolean(slot && slot.playing === true);
        const hmiInfo = this._resolveHmiTrack();
        if (!hmiInfo.h || isPlaying) return true;
        const meta = parsedMeta || (slot && slot.meta);
        if (!meta) return false;
        return this._mpMatchesHmiTrack(meta, false, hmiInfo);
    }

    _applyCoverBytes(_hintKey, buf, syncDecode, originTag, ownerInst, doneCb, immediateAsync, expectedCoverFile, expectedSourceEpoch) {
        if (!buf || buf.length < 16 || buf.length > MAX_BYTES || !hasImageMagic(buf)) {
            if (typeof doneCb === 'function') doneCb(false);
            return false;
        }
        const owner = ownerInst || '';
        const origin = originTag || (String(_hintKey || '').indexOf('radio:') === 0 ? 'radio' : 'media');
        const reqGen = this._trackGen || 0;
        const curSourceEpoch = (typeof expectedSourceEpoch === 'number') ? expectedSourceEpoch : (this._sourceEpoch || 0);
        if (!owner && origin !== 'radio' && curSourceEpoch !== (this._sourceEpoch || 0)) {
            if (typeof doneCb === 'function') doneCb(false, 'stale_gen');
            return false;
        }
        if (owner && !this._canMpOwnCover(owner, null)) {
            if (typeof doneCb === 'function') doneCb(false);
            return false;
        }
        const key = fnv1aHex(buf);
        if (!syncDecode) {
            const matchJob = (j) => Boolean(
                j && !j.cancelled && j.key === key && j.owner === owner &&
                (owner ? (j.reqGen === reqGen) : (j.sourceEpoch === curSourceEpoch))
            );
            if (matchJob(this._activeDecode)) {
                if (typeof doneCb === 'function' && this._activeDecode.doneCbs.length < 12) {
                    this._activeDecode.doneCbs.push(doneCb);
                }
                this.coverDecodeStats.coalesced++;
                return true;
            }
            if (matchJob(this._nextDecode)) {
                if (typeof doneCb === 'function' && this._nextDecode.doneCbs.length < 12) {
                    this._nextDecode.doneCbs.push(doneCb);
                }
                this.coverDecodeStats.coalesced++;
                return true;
            }
        }
        const awaitedFor = this._coverPending ? this._song : '';
        this._coverClearAt = 0;
        this._coverPending = false;
        this._cancelCoverTimers();
        this._coverUpdatedAt = Date.now();
        this._flushAndCancelPendingDecode(owner);
        const cached = this._cacheGet(key);
        if (cached) {
            this._decodeSeq++;
            this._clearNextDecode('stale_gen');
            this._cancelActiveDecode('stale_gen');
            const changed = this.cover !== cached || this._coverOrigin !== origin || this._coverOwnerInst !== owner;
            if (awaitedFor || changed) this._coverSong = awaitedFor;
            this.cover = cached;
            this._coverOrigin = origin;
            this._coverOwnerInst = owner;
            const slotMeta = owner && this._mpInstances && this._mpInstances[owner] ? this._mpInstances[owner].meta : null;
            if (slotMeta) slotMeta.coverKey = key;
            const fwCached = this._coverFileWatch;
            if (fwCached && fwCached.inst === owner && fwCached.oldKey && key !== fwCached.oldKey) {
                this._clearCoverFileWatch();
            }
            if (changed) {
                this.coverRev++;
                this._notifyMediaChange('cover');
            }
            if (typeof doneCb === 'function') doneCb(true);
            return true;
        }
        const seq = ++this._decodeSeq;
        if (syncDecode) {
            this._clearNextDecode('stale_gen');
            this._cancelActiveDecode('stale_gen');
        }
        const slotMeta = owner && this._mpInstances && this._mpInstances[owner] ? this._mpInstances[owner].meta : null;
        const trackSig = slotMeta ? (slotMeta.coverTrackSig || ((slotMeta.title || '') + '|' + (slotMeta.artist || ''))) : '';
        const commitThumb = (thumb) => {
            if (this._pendingDecode && this._pendingDecode.seq === seq) {
                this._pendingDecode = null;
            }
            if (this._stopped || seq !== this._decodeSeq) return false;
            if (owner) {
                if (reqGen !== (this._trackGen || 0) || !this._canMpOwnCover(owner, null)) return false;
            } else if (origin !== 'radio' && curSourceEpoch !== (this._sourceEpoch || 0)) {
                return false;
            }
            if (!thumb) return false;
            thumb.id = key;
            this._cachePut(key, thumb);
            this._clearRawCoverForKey(key);
            this.cover = thumb;
            this._coverSong = awaitedFor;
            this._coverOrigin = origin;
            this._coverOwnerInst = owner;
            if (owner && this._mpInstances && this._mpInstances[owner] && this._mpInstances[owner].meta) {
                const curMeta = this._mpInstances[owner].meta;
                if (curMeta === slotMeta || (expectedCoverFile && curMeta.coverFile === expectedCoverFile && reqGen === (this._trackGen || 0))) {
                    curMeta.coverKey = key;
                }
            }
            this.coverRev++;
            this._coverClearAt = 0;
            this._coverPending = false;
            this._coverUpdatedAt = Date.now();
            const fw = this._coverFileWatch;
            if (fw && fw.inst === owner && fw.oldKey && key !== fw.oldKey) {
                this._clearCoverFileWatch();
            }
            this._notifyMediaChange('cover');
            return true;
        };
        if (syncDecode) {
            const ok = commitThumb(decodeCoverThumb(buf, COVER_SIDE));
            if (typeof doneCb === 'function') doneCb(ok);
            return ok;
        }
        const job = {
            seq,
            owner,
            key,
            reqGen,
            sourceEpoch: curSourceEpoch,
            buf,
            handle: null,
            payloadSent: false,
            cancelled: false,
            startedAt: 0,
            deadlineAt: 0,
            doneCbs: typeof doneCb === 'function' ? [doneCb] : [],
            commitThumb,
        };
        this._pendingDecode = owner ? { inst: owner, key, trackSig, buf, seq } : null;
        const scheduleJob = () => {
            this._decodeTimer = null;
            if (!this._isDecodeJobCurrent(job)) {
                if (this._pendingDecode && this._pendingDecode.seq === seq) this._pendingDecode = null;
                this.coverDecodeStats.staleSkipped++;
                this._notifyDoneCbs(job.doneCbs, false, 'stale_gen');
                return;
            }
            if (this._activeDecode) {
                this._clearNextDecode('stale_gen');
                this._nextDecode = job;
                this._cancelActiveDecode('stale_gen', false);
                if (!this._activeDecode) {
                    this._flushNextDecodeSoon(0);
                }
                return;
            }
            this._clearNextDecode('stale_gen');
            this._launchDecodeJob(job);
        };
        if (immediateAsync) {
            scheduleJob();
            return true;
        }
        this._decodeTimer = setTimeout(scheduleJob, 60);
        if (this._decodeTimer && typeof this._decodeTimer.unref === 'function') this._decodeTimer.unref();
        return true;
    }

    _scheduleCoverRefetch(opts) {
        if (this._stopped || this._vehicleSleeping) return;
        const o = (opts && typeof opts === 'object') ? opts : {};
        const mode = o.mode === 'nometa' ? 'nometa' : '';
        const targetInst = o.inst || this._activeMpInst || '';
        const key = this._refetchKeyFor(targetInst, mode);
        if (!o.force && (this._refetchActiveKey === key || this._refetchDoneKey === key)) {
            this._emitCoverDiag({
                ev: 'refetch_skip',
                ownerInst: targetInst,
                stage: mode === 'nometa' ? 'nometa' : 'none',
                result: 'skipped',
                rejectReason: this._refetchDoneKey === key ? 'cycle_done' : 'inflight',
            });
            return;
        }
        if (mode !== 'nometa' && (this._pendingDecode || this._coverFileInFlight)) {
            this._emitCoverDiag({
                ev: 'refetch_skip',
                ownerInst: targetInst,
                stage: 'none',
                result: 'skipped',
                rejectReason: 'inflight',
            });
            return;
        }
        this._cancelCoverTimers();
        this._refetchActiveKey = key;
        this._refetchDoneKey = '';
        const changedAt = Date.now();
        const scheduleStage = (delayMs, stageName, isFinal) => {
            const timer = setTimeout(() => {
                if (this._stopped || this._refetchActiveKey !== key) return;
                if (mode === 'nometa') {
                    const curSlot = this._mpInstances && this._mpInstances[targetInst];
                    if (curSlot && curSlot.meta) {
                        this._cancelCoverTimers();
                        this._refetchActiveKey = '';
                        this._refetchDoneKey = key;
                        return;
                    }
                    if (isFinal) {
                        this._refetchActiveKey = '';
                        this._refetchDoneKey = key;
                    }
                    this._queryCoverArtNow('nometa', targetInst);
                    return;
                }
                if (this.cover && this._coverUpdatedAt >= changedAt) {
                    this._cancelCoverTimers();
                    this._refetchActiveKey = '';
                    this._refetchDoneKey = key;
                    return;
                }
                if (isFinal) {
                    this._refetchActiveKey = '';
                    this._refetchDoneKey = key;
                    const lateSlot = this._pickActiveMp();
                    if (lateSlot && lateSlot.meta && lateSlot.meta.coverFile) {
                        this._scheduleLateCoverCheck(lateSlot.inst, lateSlot.meta.coverFile, 5, '');
                    }
                }
                if (this._pendingDecode || this._coverFileInFlight) {
                    this._emitCoverDiag({
                        ev: 'refetch_skip',
                        ownerInst: targetInst,
                        stage: stageName,
                        result: 'skipped',
                        rejectReason: 'inflight',
                    });
                    return;
                }
                if (this._coverPending || !this.cover) {
                    this._queryCoverArtNow(stageName, '');
                }
            }, delayMs);
            if (timer && typeof timer.unref === 'function') timer.unref();
            return timer;
        };
        this._coverRefetchTimer = scheduleStage(450, 's1_450', false);
        this._coverRefetchTimer2 = scheduleStage(1800, 's2_1800', false);
        this._coverRefetchTimer3 = scheduleStage(3200, 's3_3200', false);
        this._coverRefetchTimer4 = scheduleStage(5000, 's4_5000', true);
    }

    _queryCoverArtNow(stage, nometaInst) {
        const reqGen = this._trackGen || 0;
        const stageName = stage || 'manual';
        if (stageName === 'nometa') {
            const entry = this._findMpSub(nometaInst);
            const mpx = entry && entry.sub && entry.sub.proxy;
            if (!mpx) {
                this._emitCoverDiag({ ev: 'query', ownerInst: nometaInst, stage: 'nometa', result: 'skipped', rejectReason: 'no_proxy' });
                return;
            }
            const reqInst = entry.inst;
            if (this._mpQueryInFlight[reqInst]) {
                this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: 'nometa', result: 'skipped', rejectReason: 'inflight' });
                return;
            }
            this._mpQueryInFlight[reqInst] = true;
            const t0 = Date.now();
            mpx.getValue('currentItemMetadata', 2500).then((v) => {
                this._mpQueryInFlight[reqInst] = false;
                const ms = Date.now() - t0;
                if (this._stopped || reqGen !== (this._trackGen || 0)) {
                    this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: 'nometa', result: 'rejected', rejectReason: 'stale_gen', ms });
                    return;
                }
                const curActive = this._pickActiveMp();
                if (curActive && curActive.inst !== reqInst) {
                    this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: 'nometa', result: 'rejected', rejectReason: 'foreign_owner', ms });
                    return;
                }
                if (!v) {
                    this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: 'nometa', result: 'empty', rejectReason: 'no_buf', ms });
                    return;
                }
                const parsed = parseMediaPlayerMetadata(v);
                this._emitCoverDiag({
                    ev: 'query',
                    ownerInst: reqInst,
                    rawShape: diagRawShape(parsed),
                    hasBuf: Boolean(parsed && parsed.coverBytes && parsed.coverBytes.length > 0),
                    bufLen: parsed && parsed.coverBytes ? parsed.coverBytes.length : 0,
                    magic: parsed && parsed.coverBytes ? diagMagic(parsed.coverBytes) : 'none',
                    scheme: parsed && parsed.coverFile ? diagScheme(parsed.coverFile) : 'none',
                    stage: 'nometa',
                    result: parsed ? 'ok' : 'empty',
                    ms,
                });
                if (parsed) this.feedMediaPlayerMetadata(v, Date.now(), reqInst);
            }).catch(() => {
                this._mpQueryInFlight[reqInst] = false;
                this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: 'nometa', result: 'err', ms: Date.now() - t0 });
            });
            return;
        }
        const px = this._hmiSub && this._hmiSub.proxy;
        if (px && typeof px.getValue === 'function' && !this._hmiQueryInFlight) {
            this._hmiQueryInFlight = true;
            const reqSourceEpoch = this._sourceEpoch || 0;
            const h0 = Date.now();
            px.getValue('coverArt', 2500).then((v) => {
                this._hmiQueryInFlight = false;
                const ms = Date.now() - h0;
                if (this._stopped || reqGen !== (this._trackGen || 0) || reqSourceEpoch !== (this._sourceEpoch || 0)) {
                    this._emitCoverDiag({ ev: 'query', ownerInst: '', stage: stageName, result: 'rejected', rejectReason: 'stale_gen', ms });
                    return;
                }
                if (!v) {
                    this._emitCoverDiag({ ev: 'query', ownerInst: '', stage: stageName, result: 'empty', rejectReason: 'no_buf', ms });
                    return;
                }
                const ok = this.feedHmiCoverArt(v, false, true);
                if (ok && this._boundToken && this._boundToken.epoch === reqSourceEpoch && this._boundToken.gen === reqGen) {
                    this._boundToken.settled = true;
                }
                this._emitCoverDiag({ ev: 'query', ownerInst: '', stage: stageName, result: ok ? 'ok' : 'empty', ms });
            }).catch(() => {
                this._hmiQueryInFlight = false;
                this._emitCoverDiag({ ev: 'query', ownerInst: '', stage: stageName, result: 'err', ms: Date.now() - h0 });
            });
        }
        if (!this.cover) {
            const activeSlot = this._pickActiveMp();
            if (activeSlot && activeSlot.meta && activeSlot.meta.coverFile && !this._coverFileInFlight && !this._pendingDecode &&
                this._canMpOwnCover(activeSlot.inst, activeSlot.meta)) {
                this._loadCoverFile(activeSlot.meta.coverFile, false, activeSlot.inst);
            }
            const entry = activeSlot && this._canMpOwnCover(activeSlot.inst, activeSlot.meta) &&
                this._findMpSub(activeSlot.inst);
            const mpx = entry && entry.sub && entry.sub.proxy;
            if (mpx && typeof mpx.getValue === 'function' && !this._mpQueryInFlight[entry.inst]) {
                const reqInst = entry.inst;
                this._mpQueryInFlight[reqInst] = true;
                const m0 = Date.now();
                mpx.getValue('currentItemMetadata', 2500).then((v) => {
                    this._mpQueryInFlight[reqInst] = false;
                    const ms = Date.now() - m0;
                    if (this._stopped || reqGen !== (this._trackGen || 0) || this.cover || !v) {
                        this._emitCoverDiag({
                            ev: 'query', ownerInst: reqInst, stage: stageName,
                            result: !v ? 'empty' : 'rejected',
                            rejectReason: !v ? 'no_buf' : (reqGen !== (this._trackGen || 0) ? 'stale_gen' : 'none'),
                            ms,
                        });
                        return;
                    }
                    const parsed = parseMediaPlayerMetadata(v);
                    if (!parsed) return;
                    const curActive = this._pickActiveMp();
                    if (curActive && curActive.inst !== reqInst) return;
                    if (!this._canMpOwnCover(reqInst, parsed)) {
                        this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: stageName, result: 'rejected', rejectReason: 'foreign_owner', ms });
                        return;
                    }
                    const curSlot = this._mpInstances && this._mpInstances[reqInst];
                    const curMeta = curSlot && curSlot.meta;
                    const h = this.hmiMeta;
                    const hArt = h ? (h.firstType === 'ARTIST' ? h.title : h.artist) : '';
                    if (!curMeta && !h) return;
                    let matchesCur = false;
                    if (curMeta) {
                        if (curMeta.title && parsed.title && parsed.title !== curMeta.title) return;
                        if (curMeta.artist && parsed.artist && parsed.artist !== curMeta.artist) return;
                        matchesCur = Boolean(
                            (curMeta.title && parsed.title === curMeta.title) ||
                            (!curMeta.title && curMeta.artist && parsed.artist === curMeta.artist)
                        );
                    } else if (h) {
                        if (h.explicitTitle && parsed.title && parsed.title !== h.title) return;
                        matchesCur = Boolean(
                            (h.explicitTitle && parsed.title === h.title) ||
                            (!h.explicitTitle && hArt && parsed.artist === hArt && (!h.album || !parsed.album || parsed.album === h.album))
                        );
                    }
                    if (!matchesCur) return;
                    if (parsed.coverBytes && hasImageMagic(parsed.coverBytes)) {
                        this._emitCoverDiag({
                            ev: 'query', ownerInst: reqInst, rawShape: diagRawShape(parsed),
                            hasBuf: true, bufLen: parsed.coverBytes.length, magic: diagMagic(parsed.coverBytes),
                            stage: stageName, result: 'ok', ms,
                        });
                        this._applyCoverBytes('mp:' + reqInst, parsed.coverBytes, false, 'media', reqInst);
                    } else if (parsed.coverFile) {
                        this._emitCoverDiag({
                            ev: 'query', ownerInst: reqInst, rawShape: diagRawShape(parsed),
                            scheme: diagScheme(parsed.coverFile), stage: stageName, result: 'ok', ms,
                        });
                        this._loadCoverFile(parsed.coverFile, true, reqInst);
                    } else {
                        this._emitCoverDiag({
                            ev: 'query', ownerInst: reqInst, rawShape: diagRawShape(parsed),
                            stage: stageName, result: 'empty', rejectReason: 'no_buf', ms,
                        });
                    }
                }).catch(() => {
                    this._mpQueryInFlight[reqInst] = false;
                    this._emitCoverDiag({ ev: 'query', ownerInst: reqInst, stage: stageName, result: 'err', ms: Date.now() - m0 });
                });
            }
        }
    }

    refresh() {
        if (this._stopped) return;
        const myBatchId = ++this._refreshBatchSeq;
        const batch = {
            epoch: this._sourceEpoch || 0,
            gen: this._trackGen || 0,
            metaGen: -1,
            mainGen: -1,
            metaDone: false,
            metaTrackId: null,
            pendingCover: null,
            pendingCoverTid: null,
        };
        const isBatchAlive = () => !this._stopped && myBatchId === this._refreshBatchSeq && batch.epoch === (this._sourceEpoch || 0);
        const isAllowedGen = (g) => (
            g === batch.gen ||
            (batch.metaGen >= 0 && g === batch.metaGen) ||
            (batch.mainGen >= 0 && g === batch.mainGen)
        );
        const px = this._hmiSub && this._hmiSub.proxy;
        if (px && typeof px.getValue === 'function') {
            px.getValue('playerMetadata', 2500).then((v) => {
                if (!isBatchAlive()) return;
                if (!v) {
                    batch.metaDone = true;
                    batch.pendingCover = null;
                    batch.pendingCoverTid = null;
                    return;
                }
                const curGen = this._trackGen || 0;
                if (curGen !== batch.gen && !(batch.mainGen >= 0 && curGen === batch.mainGen)) return;
                this.feedHmiMetadata(v, Date.now());
                batch.metaDone = true;
                if (!isBatchAlive()) {
                    batch.pendingCover = null;
                    batch.pendingCoverTid = null;
                    return;
                }
                batch.metaGen = this._trackGen || 0;
                const tid = this.hmiMeta ? this.hmiMeta.trackId : null;
                batch.metaTrackId = this._isReliableTrackId(tid) ? tid : null;
                const pc = batch.pendingCover;
                const pTid = batch.pendingCoverTid;
                batch.pendingCover = null;
                batch.pendingCoverTid = null;
                if (pc && batch.metaTrackId !== null && pTid === batch.metaTrackId) {
                    this.feedHmiCoverArt(pc, false, true);
                }
            }).catch(() => {
                batch.metaDone = true;
                batch.pendingCover = null;
                batch.pendingCoverTid = null;
            });
            px.getValue('mainMenuMetadata', 2500).then((v) => {
                if (!isBatchAlive() || !v) return;
                const beforeGen = this._trackGen || 0;
                if (!isAllowedGen(beforeGen)) return;
                this.feedHmiMainMenuMetadata(v);
                const afterGen = this._trackGen || 0;
                if (afterGen === beforeGen + 1 && isBatchAlive()) {
                    batch.mainGen = afterGen;
                }
            }).catch(() => {});
            px.getValue('coverArt', 2500).then((v) => {
                if (!isBatchAlive() || !v) return;
                const curGen = this._trackGen || 0;
                if (!isAllowedGen(curGen)) return;
                const vTid = (v && typeof v === 'object' && v.trackId !== undefined && v.trackId !== null) ? Number(v.trackId) : null;
                const curRelId = (this._lastReliableTrackEpoch === batch.epoch && this._isReliableTrackId(this._lastReliableTrackId))
                    ? this._lastReliableTrackId : null;
                if (this._isReliableTrackId(vTid) && curRelId !== null && vTid !== curRelId) {
                    if (!batch.metaDone) {
                        batch.pendingCover = v;
                        batch.pendingCoverTid = vTid;
                    }
                    return;
                }
                this.feedHmiCoverArt(v, false, true);
            }).catch(() => {});
        }
        const mpList = this._mpSubs.length
            ? this._mpSubs
            : (this._mpSub ? [{ inst: 'CarPlayMedia', sub: this._mpSub }] : []);
        for (let i = 0; i < mpList.length; i++) {
            const entry = mpList[i];
            const mpx = entry && entry.sub && entry.sub.proxy;
            if (!mpx || typeof mpx.getValue !== 'function') continue;
            const inst = entry.inst;
            mpx.getValue('currentItemMetadata', 2500).then((v) => {
                if (!this._stopped && v) this.feedMediaPlayerMetadata(v, Date.now(), inst);
            }).catch(() => {});
            mpx.getValue('currentItemTime', 2500).then((v) => {
                if (!this._stopped && v) this.feedMediaPlayerTime(v, Date.now(), inst);
            }).catch(() => {});
            mpx.getValue('playerState', 2500).then((v) => {
                if (!this._stopped && v !== undefined && v !== null) this.feedMediaPlayerState(v, Date.now(), inst);
            }).catch(() => {});
        }
    }

    _isStreamingDurationDrift(prev, t, now, driftState) {
        if (!prev || !t) return false;
        const dElap = t.elapsedSec - prev.elapsedSec;
        const dTot = t.totalSec - prev.totalSec;
        const dtSec = Math.max(0, (now - prev.atMs) / 1000);
        const trackRestarted = prev.elapsedSec > 8 && t.elapsedSec < 4;
        if (trackRestarted || Math.abs(dTot) <= 1.5) return false;
        // 1. Live stream / buffered podcast: elapsed and total grow together smoothly
        const syncedGrowth = dElap >= 0.3 && dTot > 0 &&
            Math.abs(dTot - dElap) <= Math.max(2.0, 0.35 * dElap) &&
            dTot <= Math.max(12, dtSec * 3.0);
        if (syncedGrowth) {
            if (driftState) {
                driftState.count = (driftState.count || 0) + 1;
                driftState.lastAt = now;
            }
            return true;
        }
        // 2. Repeated small totalSec jitter on a stable track without restart
        const smallJitter = dElap >= -0.25 && Math.abs(dTot) <= 8 && dtSec <= 15;
        if (smallJitter && driftState) {
            if (driftState.lastAt > 0 && (now - driftState.lastAt) <= 15000 && driftState.count >= 1) {
                driftState.count++;
                driftState.lastAt = now;
                return true;
            }
            driftState.count = 1;
            driftState.lastAt = now;
            return false;
        }
        if (driftState) {
            driftState.count = 0;
            driftState.lastAt = 0;
        }
        return false;
    }

    /** Drops cached covers that no player slot shows (memory pressure). */
    shedInactiveCaches() {
        const pinned = this._activeSlotCoverKeys();
        let evicted = 0;
        for (let i = this.coverCache.length - 1; i >= 0; i--) {
            if (!pinned[this.coverCache[i].key]) {
                this.coverCache.splice(i, 1);
                evicted++;
            }
        }
        return evicted;
    }

    /**
     * Locked or head unit off: stop every cover timer and file check. On wake, ask the players again
     * and re-read a cover file that may have been replaced meanwhile.
     */
    setVehicleSleeping(sleeping) {
        const next = Boolean(sleeping);
        if (next === Boolean(this._vehicleSleeping)) return;
        this._vehicleSleeping = next;
        if (next) {
            this._coverFileSeq++;
            this._coverFileInFlight = false;
            this._coverFileOwner = '';
            this._coverFilePath = '';
            this._refetchActiveKey = '';
            this._refetchDoneKey = '';
            this._clearCoverFileWatch();
            this._cancelCoverTimers();
            return;
        }
        if (this._stopped) return;
        this.refresh();
        const slot = this._pickActiveMp();
        if (this.cover && !this._coverPending) return;
        if (slot && slot.meta && slot.meta.coverFile) this._loadCoverFile(slot.meta.coverFile, true, slot.inst);
        else if (this.hmiMeta || (slot && slot.meta)) this._scheduleCoverRefetch({ force: true });
    }

    /**
     * CarPlay reuses one cover file name, and on a slow connection rewrites it long after the title
     * changed. Once the regular refetch stages (5 s) still saw the previous picture, look at the file
     * five more times, 3 s apart: read it once, then only when it changed on disk.
     */
    _scheduleLateCoverCheck(inst, rawPath, checksLeft, lastStat) {
        if (this._lateCoverTimer) clearTimeout(this._lateCoverTimer);
        this._lateCoverTimer = null;
        if (this._stopped || this._vehicleSleeping || checksLeft <= 0) return;
        const gen = this._trackGen || 0;
        const isStale = () => {
            const slot = this._mpInstances && this._mpInstances[inst];
            return this._stopped || this._vehicleSleeping || gen !== (this._trackGen || 0) || (this.cover && !this._coverPending) ||
                !slot || !slot.meta || slot.meta.coverFile !== rawPath || !this._canMpOwnCover(inst, null);
        };
        this._lateCoverTimer = setTimeout(() => {
            this._lateCoverTimer = null;
            if (isStale()) return;
            const localPath = String(rawPath).replace(/^file:\/\/(?:localhost)?/i, '').trim();
            if (!localPath || localPath.length > 360 || localPath.indexOf('..') >= 0) return;
            fs.stat(localPath, (err, st) => {
                if (isStale()) return;
                const sig = (!err && st && st.isFile()) ? [st.size, st.mtimeMs || (st.mtime && st.mtime.getTime()) || 0, st.ino].join(':') : lastStat;
                if (sig && sig !== lastStat && !this._coverFileInFlight && !this._pendingDecode) {
                    this._loadCoverFile(rawPath, false, inst);
                }
                this._scheduleLateCoverCheck(inst, rawPath, checksLeft - 1, sig);
            });
        }, 3000);
        if (this._lateCoverTimer && typeof this._lateCoverTimer.unref === 'function') this._lateCoverTimer.unref();
    }

    _clearCoverFileWatch() {
        const w = this._coverFileWatch;
        if (w && w.timer) {
            clearTimeout(w.timer);
            w.timer = null;
        }
        this._coverFileWatch = null;
    }

    _startCoverFileWatch(inst, filePath, oldKey) {
        this._clearCoverFileWatch();
        if (!inst || !filePath || this._stopped) return;
        this._coverFileWatch = {
            inst,
            filePath,
            oldKey: oldKey || '',
            reqGen: this._trackGen || 0,
            untilMs: Date.now() + 4000,
            baseStat: null,
            timer: null,
            step: 0,
            readsDone: 0,
            statInFlight: false,
        };
        this._scheduleCoverFileWatch();
    }

    _scheduleCoverFileWatch() {
        const w = this._coverFileWatch;
        if (!w || this._stopped) return;
        const delays = [250, 250, 400, 700];
        if (w.step >= delays.length || Date.now() > w.untilMs) {
            this._clearCoverFileWatch();
            return;
        }
        const waitMs = delays[w.step++];
        w.timer = setTimeout(() => {
            w.timer = null;
            if (this._stopped || this._coverFileWatch !== w) return;
            if (w.reqGen !== (this._trackGen || 0) || Date.now() > w.untilMs || !this._canMpOwnCover(w.inst, null)) {
                this._clearCoverFileWatch();
                return;
            }
            if (this._coverFileInFlight || w.statInFlight) {
                this._scheduleCoverFileWatch();
                return;
            }
            const localPath = w.resolvedPath || String(w.filePath).replace(/^file:\/\/(?:localhost)?/i, '').trim();
            if (!localPath || localPath.length > 360 || localPath.indexOf('..') >= 0) {
                this._clearCoverFileWatch();
                return;
            }
            w.statInFlight = true;
            fs.stat(localPath, (err, st) => {
                w.statInFlight = false;
                if (this._stopped || this._coverFileWatch !== w) return;
                if (w.reqGen !== (this._trackGen || 0) || Date.now() > w.untilMs || !this._canMpOwnCover(w.inst, null)) {
                    this._clearCoverFileWatch();
                    return;
                }
                if (err || !st || !st.isFile() || st.size <= 0 || st.size > MAX_BYTES) {
                    this._scheduleCoverFileWatch();
                    return;
                }
                const mt = typeof st.mtimeMs === 'number' ? st.mtimeMs : (st.mtime ? st.mtime.getTime() : 0);
                const changed = Boolean(w.baseStat && (
                    st.size !== w.baseStat.size || mt !== w.baseStat.mtimeMs || st.ino !== w.baseStat.ino
                ));
                if ((changed || !w.baseStat || w.readsDone < 3) && !this._coverFileInFlight) {
                    w.readsDone++;
                    this._loadCoverFile(w.filePath, false, w.inst);
                }
                this._scheduleCoverFileWatch();
            });
        }, waitMs);
        if (w.timer && typeof w.timer.unref === 'function') w.timer.unref();
    }

    _loadCoverFile(rawPath, allowRetry, ownerInst) {
        if (this._vehicleSleeping) return;
        const scheme = diagScheme(rawPath);
        const filePath = typeof rawPath === 'string' ? rawPath.replace(/^file:\/\/(?:localhost)?/i, '').trim() : '';
        if (!filePath || filePath.length > 360 || filePath.indexOf('..') >= 0) {
            this._emitCoverDiag({ ev: 'file', ownerInst: ownerInst || '', scheme, result: 'rejected', rejectReason: 'bad_path' });
            return;
        }
        const owner = ownerInst || '';
        const reqGen = this._trackGen || 0;
        const reqSourceEpoch = this._sourceEpoch || 0;
        if (owner && !this._canMpOwnCover(owner, null)) {
            this._emitCoverDiag({ ev: 'file', ownerInst: owner, scheme, result: 'rejected', rejectReason: 'foreign_owner' });
            return;
        }
        const fseq = ++this._coverFileSeq;
        this._coverFileInFlight = true;
        this._coverFileOwner = owner;
        this._coverFilePath = rawPath;
        if (this._coverFileRetryTimer) {
            clearTimeout(this._coverFileRetryTimer);
            this._coverFileRetryTimer = null;
        }
        const t0 = Date.now();
        const isFileReqStale = () => {
            if (this._stopped || fseq !== this._coverFileSeq) return true;
            if (owner) return reqGen !== (this._trackGen || 0) || !this._canMpOwnCover(owner, null);
            return reqSourceEpoch !== (this._sourceEpoch || 0);
        };
        const onFail = (reason) => {
            if (fseq === this._coverFileSeq) { this._coverFileInFlight = false; this._coverFileOwner = ''; this._coverFilePath = ''; }
            this._emitCoverDiag({ ev: 'file', ownerInst: owner, scheme, result: 'err', rejectReason: reason || 'read_err', ms: Date.now() - t0 });
            if (!allowRetry || isFileReqStale()) return;
            this._scheduleCoverRefetch({ inst: owner });
            this._coverFileRetryTimer = setTimeout(() => {
                this._coverFileRetryTimer = null;
                if (!isFileReqStale()) {
                    this._loadCoverFile(filePath, false, owner);
                }
            }, 700);
            if (this._coverFileRetryTimer && typeof this._coverFileRetryTimer.unref === 'function') {
                this._coverFileRetryTimer.unref();
            }
        };
        const tryReadPath = (candidate, canDecodeFallback) => {
            fs.stat(candidate, (err, st) => {
                if (err || !st || !st.isFile() || st.size <= 0 || st.size > MAX_BYTES || isFileReqStale()) {
                    if (isFileReqStale()) {
                        if (fseq === this._coverFileSeq) { this._coverFileInFlight = false; this._coverFileOwner = ''; this._coverFilePath = ''; }
                        return;
                    }
                    if (canDecodeFallback && candidate.indexOf('%') >= 0) {
                        let decoded = '';
                        try { decoded = decodeURIComponent(candidate); } catch (e) { decoded = ''; }
                        if (decoded && decoded !== candidate && decoded.indexOf('..') < 0) { tryReadPath(decoded, false); return; }
                    }
                    onFail(st && st.size > MAX_BYTES ? 'too_large' : 'read_err');
                    return;
                }
                const fw = this._coverFileWatch;
                if (fw && fw.inst === owner && fw.filePath === rawPath) {
                    if (!fw.resolvedPath) fw.resolvedPath = candidate;
                    if (!fw.baseStat) {
                        const mt = typeof st.mtimeMs === 'number' ? st.mtimeMs : (st.mtime ? st.mtime.getTime() : 0);
                        fw.baseStat = { size: st.size, mtimeMs: mt, ino: st.ino };
                    }
                }
                fs.readFile(candidate, (err2, buf) => {
                    if (err2 || !buf || fseq !== this._coverFileSeq || this._stopped) {
                        if (fseq === this._coverFileSeq) { this._coverFileInFlight = false; this._coverFileOwner = ''; this._coverFilePath = ''; }
                        if (!isFileReqStale()) onFail('read_err');
                        return;
                    }
                    if (isFileReqStale()) {
                        if (fseq === this._coverFileSeq) { this._coverFileInFlight = false; this._coverFileOwner = ''; this._coverFilePath = ''; }
                        this._emitCoverDiag({ ev: 'file', ownerInst: owner, scheme, hasBuf: true, bufLen: buf.length, magic: diagMagic(buf), result: 'rejected', rejectReason: 'stale_gen', ms: Date.now() - t0 });
                        return;
                    }
                    this._applyCoverBytes('file:' + candidate, buf, false, 'media', owner, (ok, reason) => {
                        if (fseq === this._coverFileSeq) { this._coverFileInFlight = false; this._coverFileOwner = ''; this._coverFilePath = ''; }
                        this._emitCoverDiag({
                            ev: 'file', ownerInst: owner, scheme, hasBuf: true, bufLen: buf.length, magic: diagMagic(buf),
                            result: ok ? 'ok' : 'rejected', rejectReason: ok ? 'none' : (reason || 'bad_magic'), ms: Date.now() - t0,
                        });
                        if (!ok && reason !== 'stale_gen') onFail('bad_magic');
                    }, true, rawPath, reqSourceEpoch);
                });
            });
        };
        tryReadPath(filePath, true);
    }

    _clearDisconnectedMedia(now) {
        if (this._hmiEmptyTimer) { clearTimeout(this._hmiEmptyTimer); this._hmiEmptyTimer = null; }
        const emptySince = this._hmiEmptySince || now;
        const keys = Object.keys(this._mpInstances);
        let anyActiveMp = false;
        for (let i = 0; i < keys.length; i++) {
            const slot = this._mpInstances[keys[i]];
            if (slot && (slot.playing === true || (slot.meta && slot.metaAt > emptySince))) anyActiveMp = true;
        }
        this.hmiMeta = null;
        this._hmiEmptySince = 0;
        if (anyActiveMp) return;
        if (!this._radioActive) {
            // With the radio on, the main menu text is the station's: the radio card still needs it
            this.hmiMain = null;
            this.hmiMainThird = '';
        }
        for (let i = 0; i < keys.length; i++) {
            const slot = this._mpInstances[keys[i]];
            if (slot && slot.playing !== true) { slot.meta = null; slot.time = null; }
        }
        this.mpMeta = null; this.mpPlaying = false; this._activeMpInst = '';
        this.time = null; this._lastHmiProg = null; this._hmiProgAdvCount = 0; this._hmiProgStallSince = 0;
        this.playing = false; this._coverClearAt = 0;
        this._sourceEpoch = (this._sourceEpoch || 0) + 1;
        this._refreshBatchSeq++;
        this._boundToken = null;
        this._lastReliableTrackId = null;
        this._lastReliableTrackEpoch = -1;
        this._chunkState = null;
        this._coverFileSeq++;
        this._coverFileInFlight = false;
        this._coverFileOwner = '';
        this._coverFilePath = '';
        this._decodeSeq++;
        this._clearNextDecode('stale_gen');
        this._cancelActiveDecode('stale_gen', true);
        this._clearCoverFileWatch();
        this._cancelCoverTimers();
        if (this.cover) { this.cover = null; this._coverOrigin = 'media'; this._coverOwnerInst = ''; this._coverUpdatedAt = 0; this.coverRev++; }
        this._notifyMediaChange('disconnect');
    }

    feedHmiMenu(v) {
        if (!isObj(v)) return;
        const sel = normId(v.selectedEntryId);
        const list = Array.isArray(v.menuEntries) ? v.menuEntries : [];
        if (!sel || !list.length) return;
        let hit = null;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            if (it && typeof it === 'object' && normId(it.id) === sel) {
                if (hit) return;
                hit = it;
            }
        }
        if (!hit) return;
        const rawKind = hit.iconKind !== undefined ? String(hit.iconKind) : '';
        const nextKind = rawKind.toUpperCase();
        const prevKind = this._hmiSourceKind || '';
        this._hmiSourceKind = nextKind;
        if (prevKind && nextKind && prevKind !== nextKind) {
            this._sourceEpoch = (this._sourceEpoch || 0) + 1;
            this._refreshBatchSeq++;
            this._boundToken = null;
            this._lastReliableTrackId = null;
            this._lastReliableTrackEpoch = -1;
            this._chunkState = null;
            if (this._coverFileInFlight && (!this._coverFileOwner || !this._canMpOwnCover(this._coverFileOwner, null))) {
                this._coverFileSeq++;
                this._coverFileInFlight = false;
                this._coverFileOwner = '';
                this._coverFilePath = '';
            }
            if (this._activeDecode && !this._activeDecode.owner) {
                this._cancelActiveDecode('stale_gen', false);
            }
            if (this._nextDecode && !this._nextDecode.owner) {
                this._clearNextDecode('stale_gen');
            }
        }
    }

    _isTunerSource() {
        const k = this._hmiSourceKind || '';
        if (/^(FM|AM|DAB|TUNER|RADIO|HD_RADIO|FM_DAB|SDARS|SXM)/.test(k)) return true;
        if (this._tunerStationName && this.hmiMeta && !this.mpPlaying) {
            const t = (this.hmiMeta.title || '').toLowerCase();
            const a = (this.hmiMeta.artist || '').toLowerCase();
            const st = this._tunerStationName.toLowerCase();
            if (st && (t.indexOf(st) >= 0 || a.indexOf(st) >= 0 || st.indexOf(t) >= 0)) return true;
        }
        return false;
    }

    feedHmiMainMenuMetadata(v, nowMs) {
        if (!isObj(v)) return;
        const l1 = typeof v.firstLineText === 'string' ? v.firstLineText.replace(/\0/g, '').trim() : '';
        const l2 = typeof v.secondLineText === 'string' ? v.secondLineText.replace(/\0/g, '').trim() : '';
        const l3 = typeof v.thirdLineText === 'string' ? v.thirdLineText.replace(/\0/g, '').trim() : '';
        const prevThird = this.hmiMainThird;
        const prevMainSig = this.hmiMain ? (this.hmiMain.l1 + '|' + this.hmiMain.l2 + '|' + this.hmiMain.l3) : '';
        this.hmiMain = (l1 || l2 || l3) ? {
            l1: cleanMediaText(l1, 160),
            l2: cleanMediaText(l2, 80),
            l3: cleanMediaText(l3, 160),
        } : null;
        if (this.hmiMain) this._everActive = true;
        if (l3 && l3 !== l1 && l3 !== l2) {
            this.hmiMainThird = cleanMediaText(l3, 160);
        } else if (!l3) {
            this.hmiMainThird = '';
        }
        const nextMainSig = this.hmiMain ? (this.hmiMain.l1 + '|' + this.hmiMain.l2 + '|' + this.hmiMain.l3) : '';
        if (this.hmiMainThird !== prevThird || nextMainSig !== prevMainSig) {
            const wallNow = typeof nowMs === 'number' ? nowMs : Date.now();
            this._hmiMainAt = wallNow;
            const hMetaOnly = Boolean(this.hmiMeta && !this.hmiMeta.explicitTitle &&
                (this.hmiMeta.firstType === 'ARTIST' || this.hmiMeta.firstType === 'ALBUM' || !this.hmiMeta.title));
            if (hMetaOnly && nextMainSig && nextMainSig !== prevMainSig && !this._hasTrustedActiveMpOwner()) {
                const preId = (this._lastReliableTrackEpoch === (this._sourceEpoch || 0)) ? this._lastReliableTrackId : null;
                const coal = this._tryCoalesceTrackBound('main', wallNow, null, nextMainSig, preId);
                if (!coal.coalesced) {
                    this._markTrackChanged('hmi_main');
                    this._syncBoundTokenGen();
                    this._scheduleCoverRefetch();
                }
            }
            this._notifyMediaChange('hmi_main');
        }
    }

    feedHmiMetadata(v, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const parsed = parseHmiPlayerMetadata(v);
        if (!parsed) return;
        if (parsed.empty) {
            if (!this._hmiEmptySince) this._hmiEmptySince = now;
            if (now - this._hmiEmptySince >= 5000) {
                this._clearDisconnectedMedia(now);
            } else if (!this._hmiEmptyTimer && !this._stopped) {
                this._hmiEmptyTimer = setTimeout(() => {
                    this._hmiEmptyTimer = null;
                    if (!this._stopped && this._hmiEmptySince && Date.now() - this._hmiEmptySince >= 5000) this._clearDisconnectedMedia(Date.now());
                }, 5100);
                if (this._hmiEmptyTimer && typeof this._hmiEmptyTimer.unref === 'function') this._hmiEmptyTimer.unref();
            }
            return;
        }
        this._hmiEmptySince = 0;
        if (this._hmiEmptyTimer) { clearTimeout(this._hmiEmptyTimer); this._hmiEmptyTimer = null; }
        this._everActive = true;
        const prevMeta = this.hmiMeta;
        const prevKey = prevMeta ? (prevMeta.title + '|' + prevMeta.artist) : '';
        const prevArtist = prevMeta ? (prevMeta.artist || '') : '';
        const prevAlbum = prevMeta ? (prevMeta.album || '') : '';
        const prevTrackId = prevMeta ? prevMeta.trackId : null;
        const nextKey = parsed.title + '|' + parsed.artist;
        this.hmiMeta = parsed;
        this._hmiMetaAt = now;
        if (!this.source) this.source = 'HMI';
        // Drop stale non-playing MediaPlayer metadata when user switched HMI to a different source/show
        if (this.mpMeta && !this.mpPlaying &&
            this.mpMeta.artist !== parsed.title && this.mpMeta.artist !== parsed.artist &&
            this.mpMeta.title !== parsed.title) {
            this.mpMeta = null;
        }
        const curEpoch = this._sourceEpoch || 0;
        const curRelId = this._isReliableTrackId(parsed.trackId) ? parsed.trackId : null;
        const prevRelId = (this._lastReliableTrackEpoch === curEpoch && this._isReliableTrackId(this._lastReliableTrackId))
            ? this._lastReliableTrackId : null;
        const trackIdChanged = Boolean(curRelId !== null && prevRelId !== null && curRelId !== prevRelId);
        if (curRelId !== null) {
            this._lastReliableTrackId = curRelId;
            this._lastReliableTrackEpoch = curEpoch;
        }
        const albumChanged = Boolean(
            parsed.explicitAlbum && prevMeta && prevMeta.explicitAlbum &&
            prevAlbum && parsed.album && parsed.album !== prevAlbum
        );
        const authoritativeBoundary = Boolean(trackIdChanged || albumChanged);
        const hasTrustedMp = this._hasTrustedActiveMpOwner();
        const isMetaOnlyShape = parsed.firstType === 'ARTIST' || parsed.firstType === 'ALBUM';
        const isSameTrackIdLyric = Boolean(
            prevMeta && curRelId !== null && prevRelId !== null && curRelId === prevRelId &&
            !albumChanged && prevArtist && parsed.artist === prevArtist && parsed.explicitTitle
        );
        const isLyricOnlyUpdate = !authoritativeBoundary && (
            isSameTrackIdLyric ||
            (!isMetaOnlyShape && Boolean(prevArtist && parsed.artist === prevArtist)) ||
            (hasTrustedMp && isMetaOnlyShape)
        );
        if (!prevKey || authoritativeBoundary || (prevKey !== nextKey && !isLyricOnlyUpdate)) {
            const coal = prevKey
                ? this._tryCoalesceTrackBound('meta', now, curRelId, '', prevRelId)
                : { coalesced: false, hadProg: false };
            if (prevKey && !coal.hadProg) {
                this.time = null;
                this._lastHmiProg = null;
                this._hmiProgAdvCount = 0;
                this._hmiProgStallSince = 0;
            }
            this.trackSinceMs = now;
            if (!coal.coalesced) {
                this._markTrackChanged(trackIdChanged ? 'track_id' : 'hmi_meta', nextKey, 'HMI');
                this._syncBoundTokenGen();
                this._scheduleCoverRefetch();
            }
        } else if (!this.trackSinceMs) {
            this.trackSinceMs = now;
        }
        if (prevKey !== nextKey || prevAlbum !== parsed.album || authoritativeBoundary) {
            this._notifyMediaChange('hmi_meta');
        }
    }

    feedHmiProgress(v, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const t = parseTimeStruct(v);
        if (!t) {
            if (isObj(v) && v.hasProgress === false) {
                this.time = null;
                this._lastHmiProg = null;
                this._hmiProgAdvCount = 0;
                this._hmiProgStallSince = 0;
                this._hmiDriftState = { count: 0, lastAt: 0 };
            }
            return;
        }
        const prev = this._lastHmiProg;
        if (prev) {
            const dtMs = now - prev.atMs;
            const dElap = t.elapsedSec - prev.elapsedSec;
            const durationChanged = Math.abs(t.totalSec - prev.totalSec) > 1.5;
            const trackRestarted = prev.elapsedSec > 8 && t.elapsedSec < 4;
            if (!this._hmiDriftState) this._hmiDriftState = { count: 0, lastAt: 0 };
            const isStreamDrift = durationChanged && !trackRestarted && this._isStreamingDurationDrift(prev, t, now, this._hmiDriftState);
            if (!isStreamDrift && (durationChanged || trackRestarted)) {
                this._hmiProgAdvCount = 0;
                this._hmiProgStallSince = 0;
                const preId = (this._lastReliableTrackEpoch === (this._sourceEpoch || 0)) ? this._lastReliableTrackId : null;
                const coal = this._tryCoalesceTrackBound('prog', now, null, '', preId);
                if (!coal.coalesced) {
                    this._markTrackChanged('hmi_prog');
                    this._syncBoundTokenGen();
                    this._scheduleCoverRefetch();
                }
            }
            if ((dElap > 0.15 && dtMs >= 0 && dtMs < 15000) || (durationChanged && t.elapsedSec > 0)) {
                this._hmiProgAdvAt = now;
                this._hmiProgAdvCount++;
                this._hmiProgStallSince = 0;
                if (!this.playing) {
                    this.playing = true;
                    this._notifyMediaChange('hmi_play');
                }
            } else if (Math.abs(dElap) <= 0.15 && !durationChanged) {
                if (!this._hmiProgStallSince) this._hmiProgStallSince = prev.atMs;
                const activeMpStall = this._pickActiveMp();
                const mpStalePlay = Boolean(activeMpStall && activeMpStall.stateAt < this._hmiProgStallSince && (now - this._hmiProgStallSince >= 3000));
                if (this.playing && ((!this.mpPlaying && (now - this._hmiProgStallSince >= 2500)) || mpStalePlay)) {
                    this.playing = false;
                    this._notifyMediaChange('hmi_pause');
                }
            } else if (dElap < -0.5) {
                // Track restarted or seeked backward
                this._hmiProgStallSince = 0;
            }
        }
        this._lastHmiProg = { elapsedSec: t.elapsedSec, totalSec: t.totalSec, atMs: now };
        const activeMp = this._pickActiveMp();
        const mpHasFreshTime = Boolean(activeMp && activeMp.playing === true && activeMp.time && (now - activeMp.timeAt) < 2500);
        if (!mpHasFreshTime) {
            this.time = { elapsedSec: t.elapsedSec, totalSec: t.totalSec, atMs: now };
        }
    }

    feedHmiCoverArt(v, syncDecode, fromPoll) {
        if (!isObj(v)) return false;
        const sink = diagSink(v.sink);
        if (v.sink === 1 || v.sink === 2 || v.sink === 'FOND_LEFT' || v.sink === 'FOND_RIGHT') {
            this._emitCoverDiag({ ev: 'hmi_cover', sink, result: 'rejected', rejectReason: 'sink' });
            return false;
        }
        const chunk = toBytesBuffer(v.coverArt || v.data || v.image || v.bytes || v.imageData || v.binaryData || v.picture);
        const uriStr = (typeof v.filePath === 'string' && v.filePath.trim()) ||
            (typeof v.coverArtUri === 'string' && v.coverArtUri.trim()) ||
            (typeof v.uri === 'string' && v.uri.trim()) || (typeof v.path === 'string' && v.path.trim()) ||
            (typeof v.coverPath === 'string' && v.coverPath.trim()) || (typeof v.artworkUri === 'string' && v.artworkUri.trim()) ||
            (typeof v.imageUri === 'string' && v.imageUri.trim()) || '';
        const scheme = diagScheme(uriStr);
        if ((!chunk || chunk.length === 0) && uriStr && /^(?:file:\/\/(?:localhost)?)?\//i.test(uriStr)) {
            this._emitCoverDiag({ ev: 'hmi_cover', sink, scheme, result: 'pending', rejectReason: 'none' });
            this._loadCoverFile(uriStr, true);
            return true;
        }
        const cidRaw = normId(v.coverArtId);
        const trkRaw = normId(v.trackId);
        const cid = (cidRaw ? cidRaw : 'noid') + ':' + trkRaw;
        const rawTotal = typeof v.totalSize === 'number' && isFinite(v.totalSize) ? v.totalSize : -1;
        const totalSize = rawTotal > 0 ? rawTotal : (chunk && chunk.length > 0 ? chunk.length : 0);
        const offset = typeof v.offset === 'number' && isFinite(v.offset) && v.offset >= 0 ? v.offset : 0;

        if (!chunk || chunk.length === 0 || totalSize <= 0) {
            this._emitCoverDiag({
                ev: 'hmi_cover', sink, hasBuf: Boolean(chunk && chunk.length > 0),
                bufLen: chunk ? chunk.length : 0, magic: chunk ? diagMagic(chunk) : 'none',
                totalSize: Math.max(0, totalSize), offset, scheme,
                result: 'empty', rejectReason: 'no_buf',
            });
            if (fromPoll) return false;
            if (totalSize === 0) {
                this._chunkState = null;
                const wallNow = Date.now();
                this._lastEmptyCoverAt = wallNow;
                if (this._coverPending || !this.cover) {
                    if (!this._coverClearAt) {
                        this._coverClearAt = wallNow + 5000;
                    }
                    if (this.hmiMeta && !this._stopped && !this._hmiEmptyRefetchTimer && !this._hmiQueryInFlight && !this._pendingDecode && !this._coverFileInFlight) {
                        this._hmiEmptyRefetchTimer = setTimeout(() => {
                            this._hmiEmptyRefetchTimer = null;
                            if (!this._stopped && this.hmiMeta && this._coverPending && !this._pendingDecode && !this._coverFileInFlight) {
                                this._queryCoverArtNow('empty_retry', '');
                            }
                        }, 1500);
                        if (this._hmiEmptyRefetchTimer && typeof this._hmiEmptyRefetchTimer.unref === 'function') {
                            this._hmiEmptyRefetchTimer.unref();
                        }
                    }
                }
            }
            return false;
        }
        this._coverClearAt = 0;
        if (this._hmiEmptyRefetchTimer) {
            clearTimeout(this._hmiEmptyRefetchTimer);
            this._hmiEmptyRefetchTimer = null;
        }
        if (totalSize > MAX_BYTES) {
            this._emitCoverDiag({
                ev: 'hmi_cover', sink, hasBuf: true, bufLen: chunk.length, magic: diagMagic(chunk),
                totalSize, offset, scheme, result: 'rejected', rejectReason: 'too_large',
            });
            return false;
        }

        if (offset === 0 && chunk.length >= totalSize) {
            this._chunkState = null;
            const full = chunk.length === totalSize ? chunk : chunk.slice(0, totalSize);
            return this._applyCoverBytes(cid, full, Boolean(syncDecode));
        }

        // Multi-chunk CoverArt reassembly: require chunk 0 to start, bind to sourceEpoch, reject orphaned/cross-source chunks
        const chunkEpoch = this._sourceEpoch || 0;
        if (offset === 0) {
            this._chunkState = {
                id: cid,
                sourceEpoch: chunkEpoch,
                totalSize,
                buf: Buffer.alloc(totalSize),
                written: 0,
            };
        } else if (!this._chunkState || this._chunkState.sourceEpoch !== chunkEpoch || this._chunkState.id !== cid || this._chunkState.totalSize !== totalSize || offset > this._chunkState.written) {
            return false;
        }
        const st = this._chunkState;
        const copyLen = Math.max(0, Math.min(chunk.length, st.totalSize - offset));
        if (copyLen > 0) {
            chunk.copy(st.buf, offset, 0, copyLen);
            st.written = Math.max(st.written, offset + copyLen);
        }
        if (st.written >= st.totalSize) {
            const doneBuf = st.buf;
            this._chunkState = null;
            return this._applyCoverBytes(cid, doneBuf, Boolean(syncDecode));
        }
        return false;
    }

    feedMediaPlayerState(v, nowMs, instName) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        let raw = isObj(v)
            ? (v.playerState !== undefined ? v.playerState
                : (v.playState !== undefined ? v.playState
                    : (v.state !== undefined ? v.state
                        : (v.name !== undefined ? v.name : v.value))))
            : v;
        if (isObj(raw)) raw = raw.name !== undefined ? raw.name : raw.value;
        let playing = null;
        let stopped = false;
        let idle = false;
        if (typeof raw === 'number') {
            if (raw === 1) playing = true;
            else if (raw === 2) playing = false;
            else if (raw === 3) { playing = false; stopped = true; }
            else if (raw === 0 || raw === 4) { playing = false; idle = true; }
        } else if (typeof raw === 'string') {
            // NOT_PLAYING first: it ends in _PLAYING
            if (/NOT_PLAY/i.test(raw)) playing = false;
            else if (/(^|_)PLAY(ING)?$/i.test(raw)) playing = true;
            else if (/STOP/i.test(raw)) { playing = false; stopped = true; }
            else if (/IDLE|NONE|INACTIVE/i.test(raw)) { playing = false; idle = true; }
            else if (/PAUSE/i.test(raw)) playing = false;
        }
        if (playing === null) return;

        const slot = this._getMpSlot(instName);
        const prevSlotPlaying = slot.playing === true;
        const prevActiveInst = this._activeMpInst;
        slot.playing = playing;
        slot.stateAt = now;
        slot.updatedAt = Math.max(slot.updatedAt, now);
        // STOP: the player has nothing (bmw-apps). IDLE/NONE/INACTIVE (Hyperionism): the same, unless the
        // HMI still shows a track, which then decides as for a pause.
        if (idle && !this.hmiMeta) stopped = true;
        if (stopped) {
            this._cancelPendingDecodeForInst(slot.inst);
            slot.meta = null;
            slot.time = null;
            slot.playing = false;
        }

        const activeMp = this._pickActiveMp();
        this.mpPlaying = Boolean(activeMp && activeMp.playing === true);
        if (stopped && slot.inst === this._activeMpInst) {
            this.mpMeta = activeMp ? activeMp.meta : null;
            if (!activeMp) this.time = null;
        }

        if (playing === true) {
            if (this._pendingDecode && this._pendingDecode.inst && this._pendingDecode.inst !== slot.inst) {
                this._flushAndCancelPendingDecode(slot.inst);
                this._decodeSeq++;
            }
            const switchedToSlot = !prevSlotPlaying || prevActiveInst !== slot.inst || this._coverOwnerInst !== slot.inst;
            this._activeMpInst = slot.inst;
            this.source = slot.source;
            this._hmiProgStallSince = 0;
            if (slot.meta) {
                this.mpMeta = slot.meta;
                this.mpUpdatedAt = slot.metaAt || now;
            }
            if (slot.time) {
                this.time = slot.time;
            }
            if (switchedToSlot && slot.meta) {
                const conflictsCurrentCover = Boolean(
                    this._coverOwnerInst !== slot.inst &&
                    (this._coverOwnerInst !== '' || !this._mpMatchesHmiTrack(slot.meta, false, this._resolveHmiTrack()))
                );
                const slotSig = (slot.meta.title || '') + '|' + (slot.meta.artist || '');
                const cachedThumb = (slot.meta.coverKey && (!slot.meta.coverTrackSig || slot.meta.coverTrackSig === slotSig))
                    ? this._cacheGet(slot.meta.coverKey)
                    : null;
                if (cachedThumb) {
                    this._flushAndCancelPendingDecode(slot.inst);
                    this._decodeSeq++;
                    const changed = this.cover !== cachedThumb || this._coverOrigin !== 'media' || this._coverOwnerInst !== slot.inst;
                    this.cover = cachedThumb;
                    this._coverOrigin = 'media';
                    this._coverOwnerInst = slot.inst;
                    this._coverClearAt = 0;
                    this._coverPending = false;
                    this._cancelCoverTimers();
                    this._coverUpdatedAt = now;
                    if (changed) {
                        this.coverRev++;
                        this._notifyMediaChange('cover');
                    }
                    this._emitCoverDiag({ ev: 'mp_state', ownerInst: slot.inst, cacheHit: true, result: 'ok' });
                } else if (slot.meta.coverBytes && hasImageMagic(slot.meta.coverBytes)) {
                    if (conflictsCurrentCover && this.cover) {
                        this.cover = null;
                        this._coverOwnerInst = '';
                        this.coverRev++;
                    }
                    this._applyCoverBytes('mp:' + slot.inst, slot.meta.coverBytes, false, 'media', slot.inst);
                } else if (slot.meta.coverFile) {
                    if (conflictsCurrentCover && this.cover) {
                        this.cover = null;
                        this._coverOwnerInst = '';
                        this.coverRev++;
                    }
                    const needFileLoad = Boolean(
                        conflictsCurrentCover || !this.cover || this._coverOwnerInst !== slot.inst ||
                        !prevSlotPlaying || prevActiveInst !== slot.inst || this._coverPending
                    );
                    if (needFileLoad && !this._coverFileInFlight) {
                        this._markTrackChanged('mp_state');
                        this._loadCoverFile(slot.meta.coverFile, true, slot.inst);
                    }
                } else if (conflictsCurrentCover && (this.cover || !prevSlotPlaying || prevActiveInst !== slot.inst)) {
                    if (this.cover) {
                        this.cover = null;
                        this._coverOwnerInst = '';
                        this.coverRev++;
                    }
                    this._markTrackChanged('mp_state');
                    this._scheduleCoverRefetch({ inst: slot.inst });
                } else if (!this.cover && !this._pendingDecode && !this._coverFileInFlight) {
                    this._scheduleCoverRefetch({ inst: slot.inst });
                }
            } else if (switchedToSlot && !slot.meta) {
                if (this._coverFileInFlight && this._coverFileOwner !== slot.inst) {
                    this._coverFileSeq++;
                    this._coverFileInFlight = false;
                    this._coverFileOwner = '';
                    if (this._coverFileRetryTimer) {
                        clearTimeout(this._coverFileRetryTimer);
                        this._coverFileRetryTimer = null;
                    }
                }
                if (this._coverOwnerInst && this._coverOwnerInst !== slot.inst) {
                    this._flushAndCancelPendingDecode(slot.inst);
                    this._decodeSeq++;
                    this.cover = null;
                    this._coverOwnerInst = '';
                    this._coverClearAt = 0;
                    this._coverPending = true;
                    this.coverRev++;
                    this._notifyMediaChange('cover');
                }
                if (this._findMpSub(slot.inst)) {
                    this._emitCoverDiag({ ev: 'mp_state', ownerInst: slot.inst, stage: 'nometa', result: 'pending', rejectReason: 'no_buf' });
                    this._scheduleCoverRefetch({ inst: slot.inst, mode: 'nometa' });
                }
            }
            if (!this.playing) {
                this.playing = true;
                this._notifyMediaChange('mp_play');
            }
            return;
        }

        // Another MediaPlayer instance (e.g. BT or USB) is actively playing -> ignore this idle instance's PAUSE/STOP
        if (activeMp && activeMp.playing === true && activeMp.inst !== slot.inst) {
            return;
        }

        const h = this.hmiMeta;
        const m = slot.meta;
        const owns = stopped || slot.inst === this._activeMpInst || !h || Boolean(m && (
            m.title === h.title || m.artist === h.artist || m.artist === h.title || m.album === h.artist
        )) || (slot.timeAt > 0 && now - slot.timeAt < 10000);
        if (!owns || (!stopped && this._hmiProgAdvAt && (now - this._hmiProgAdvAt < 3500) && !m && slot.inst !== this._activeMpInst)) {
            return;
        }
        if (stopped) {
            if (!activeMp && this._hmiEmptySince > 0) this.hmiMeta = null;
            this.playing = false;
            this._notifyMediaChange('mp_stop');
            return;
        }
        if (this.playing) {
            if (this.time) {
                const prog = this._computeProgress(now, true);
                if (prog) this.time = { elapsedSec: prog.elapsedSec, totalSec: prog.totalSec, atMs: now };
            }
            this.playing = false;
            this._notifyMediaChange('mp_pause');
        }
    }

    feedMediaPlayerMetadata(v, nowMs, instName) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const parsed = parseMediaPlayerMetadata(v);
        const slot = this._getMpSlot(instName);
        if (!parsed) {
            this._cancelPendingDecodeForInst(slot.inst);
            slot.meta = null;
            slot.time = null;
            if (slot.inst === this._activeMpInst) {
                const nextActive = this._pickActiveMp();
                this.mpMeta = nextActive ? nextActive.meta : null;
                if (!nextActive && !this.hmiMeta) {
                    this._activeMpInst = '';
                    this.time = null;
                    this.playing = false;
                    if (this.cover) { this.cover = null; this._coverUpdatedAt = 0; this.coverRev++; }
                    this._notifyMediaChange('disconnect');
                    return;
                }
                this._notifyMediaChange('mp_meta');
            }
            return;
        }
        if (slot.playing !== true && /^(Android Auto|Apple CarPlay)$/i.test(parsed.title) && !parsed.artist) {
            return;
        }

        const prev = slot.meta;
        const prevTrack = prev ? (prev.title + '|' + prev.artist) : '';
        const prevArtist = prev ? (prev.artist || '') : '';
        const prevAlbum = prev ? (prev.album || '') : '';
        const nextTrack = parsed.title + '|' + parsed.artist;
        const artistChanged = Boolean(prev && prevArtist && parsed.artist && prevArtist !== parsed.artist);
        const albumChanged = Boolean(prev && prevAlbum && parsed.album && prevAlbum !== parsed.album);
        const coverFileChanged = Boolean(parsed.coverFile && (!prev || parsed.coverFile !== prev.coverFile));
        const trackChanged = Boolean(!prev || artistChanged || albumChanged || coverFileChanged || (prevTrack !== nextTrack && !prevArtist));
        const isLyricOnlyUpdate = Boolean(prev && !artistChanged && !albumChanged && !coverFileChanged && prevArtist && parsed.artist === prevArtist && prev.title !== parsed.title);

        const rawCover = (parsed.coverBytes && hasImageMagic(parsed.coverBytes)) ? parsed.coverBytes : null;
        const explicitTrackChange = Boolean(trackChanged && !isLyricOnlyUpdate);
        const preserveFileKey = Boolean(
            !rawCover && parsed.coverFile && prev && !explicitTrackChange && !coverFileChanged &&
            prev.coverFile === parsed.coverFile && prev.coverKey
        );
        parsed.coverKey = rawCover ? fnv1aHex(rawCover) : (preserveFileKey ? prev.coverKey : '');
        parsed.coverTrackSig = (parsed.title || '') + '|' + (parsed.artist || '');

        slot.meta = parsed;
        slot.metaAt = now;
        slot.updatedAt = Math.max(slot.updatedAt, now);

        const activeMp = this._pickActiveMp();
        const preferInst = (activeMp && activeMp.playing === true) ? activeMp.inst : slot.inst;
        const canOwnNow = Boolean(
            !(activeMp && activeMp.playing === true && activeMp.inst !== slot.inst) &&
            this._canMpOwnCover(slot.inst, parsed)
        );
        this._pruneMpRawCovers(preferInst, canOwnNow && rawCover ? slot.inst : '');

        if (!canOwnNow) {
            return;
        }
        if (this._pendingDecode && this._pendingDecode.inst && this._pendingDecode.inst !== slot.inst) {
            this._flushAndCancelPendingDecode(slot.inst);
            this._decodeSeq++;
        }
        if (this._coverFileInFlight && this._coverFileOwner !== slot.inst) {
            this._coverFileSeq++;
            this._coverFileInFlight = false;
            this._coverFileOwner = '';
            this._coverFilePath = '';
            if (this._coverFileRetryTimer) {
                clearTimeout(this._coverFileRetryTimer);
                this._coverFileRetryTimer = null;
            }
        }

        this._activeMpInst = slot.inst;
        this.mpMeta = parsed;
        this.mpUpdatedAt = now;
        this._everActive = true;
        this.source = slot.source;

        if (trackChanged && !isLyricOnlyUpdate) {
            if (prev && (!slot.timeAt || now - slot.timeAt > 1500)) {
                this.time = null;
            }
            this._hmiProgAdvCount = 0;
            this.trackSinceMs = now;
            this._markTrackChanged('mp_meta', nextTrack, slot.inst);
            if (!rawCover && !parsed.coverFile && this.cover &&
                ((this._coverOwnerInst && this._coverOwnerInst !== slot.inst) ||
                 (this._coverOwnerInst === '' && this._coverOrigin !== 'radio' && !this._mpMatchesHmiTrack(parsed, false, this._resolveHmiTrack())))) {
                this.cover = null;
                this._coverOwnerInst = '';
                this.coverRev++;
            } else if (!rawCover && !parsed.coverFile && this.cover && this._coverOwnerInst === slot.inst && !this._coverClearAt) {
                // This player's previous art: gone after the grace unless the new track's art arrives
                this._coverClearAt = Date.now() + 5000;
            }
        } else if (!this.trackSinceMs) {
            this.trackSinceMs = now;
        }
        if (rawCover) {
            this._clearCoverFileWatch();
            this._applyCoverBytes('mp:' + slot.inst, rawCover, false, 'media', slot.inst);
        } else if (parsed.coverFile) {
            const sameFileInFlight = Boolean(
                this._coverFileInFlight && this._coverFileOwner === slot.inst &&
                this._coverFilePath === parsed.coverFile
            );
            if (explicitTrackChange || coverFileChanged) {
                this._clearCoverFileWatch();
                this._loadCoverFile(parsed.coverFile, true, slot.inst);
            } else if ((!this.cover || this._coverPending || this._coverOrigin === 'radio') && !sameFileInFlight) {
                this._loadCoverFile(parsed.coverFile, true, slot.inst);
            }
        } else if (explicitTrackChange) {
            this._scheduleCoverRefetch({ inst: slot.inst });
        } else if (!this.cover && !this._pendingDecode && !this._coverFileInFlight && !this._hasRefetchCycleFor(slot.inst)) {
            this._scheduleCoverRefetch({ inst: slot.inst });
        }
        if (prevTrack !== nextTrack || !prev) {
            this._notifyMediaChange('mp_meta');
        }
    }

    feedMediaPlayerTime(v, nowMs, instName) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const t = parseTimeStruct(v);
        if (!t) return;
        const slot = this._getMpSlot(instName);
        const prevTime = slot.time;
        const durationChanged = Boolean(prevTime && Math.abs(t.totalSec - prevTime.totalSec) > 1.5);
        const trackRestarted = Boolean(prevTime && prevTime.elapsedSec > 8 && t.elapsedSec < 4);
        if (!slot._mpDriftState) slot._mpDriftState = { count: 0, lastAt: 0 };
        const isStreamDrift = Boolean(durationChanged && !trackRestarted && this._isStreamingDurationDrift(prevTime, t, now, slot._mpDriftState));
        slot.time = { elapsedSec: t.elapsedSec, totalSec: t.totalSec, atMs: now };
        slot.timeAt = now;
        slot.updatedAt = Math.max(slot.updatedAt, now);

        const activeMp = this._pickActiveMp();
        if (activeMp && activeMp.playing === true && activeMp.inst !== slot.inst) {
            return;
        }
        if (!this._canMpOwnCover(slot.inst, slot.meta)) {
            return;
        }
        this.time = slot.time;
        if (!this._activeMpInst) this._activeMpInst = slot.inst;
        if (prevTime && (t.elapsedSec - prevTime.elapsedSec) > 0.15 && (now - prevTime.atMs) < 15000) {
            if (slot.playing !== false && !this.playing) {
                this.playing = true;
                this._notifyMediaChange('mp_play');
            }
        } else if (prevTime && Math.abs(t.elapsedSec - prevTime.elapsedSec) <= 0.15 && !durationChanged && (now - prevTime.atMs) >= 2500 && slot.playing !== true && this.playing) {
            this.playing = false;
            this._notifyMediaChange('mp_pause');
        }
        if (!isStreamDrift && (durationChanged || trackRestarted)) {
            const prevKey = (slot.meta && slot.meta.coverKey) || (this.cover && this.cover.id) || '';
            this._markTrackChanged('mp_prog');
            if (slot.meta && slot.meta.coverFile) {
                this._startCoverFileWatch(slot.inst, slot.meta.coverFile, prevKey);
                this._loadCoverFile(slot.meta.coverFile, true, slot.inst);
            } else {
                this._clearCoverFileWatch();
                this._scheduleCoverRefetch();
            }
        }
    }

    feedAapMetadata(v, nowMs) {
        if (!isObj(v)) return;
        const song = typeof v.songName === 'string' ? v.songName.replace(/\0/g, '').trim() : '';
        const artist = typeof v.artistName === 'string' ? v.artistName.replace(/\0/g, '').trim() : '';
        const album = typeof v.albumName === 'string' ? v.albumName.replace(/\0/g, '').trim() : '';
        const artPath = typeof v.albumArtPath === 'string' ? v.albumArtPath.replace(/\0/g, '').trim() : '';
        if (!song && !artist) {
            this.feedMediaPlayerMetadata(null, nowMs, 'AndroidAutoProjectedMediaPlayer');
            return;
        }
        const metaList = [];
        if (song) metaList.push({ key: 'TITLE', value: song });
        if (artist) metaList.push({ key: 'ARTIST', value: artist });
        if (album) metaList.push({ key: 'ALBUM', value: album });
        if (artPath) metaList.push({ key: 'COVER_FILE', value: artPath });
        this.feedMediaPlayerMetadata(metaList, nowMs, 'AndroidAutoProjectedMediaPlayer');
        const dur = Number(v.durationInSeconds);
        if (isFinite(dur) && dur > 0) {
            const slot = this._getMpSlot('AndroidAutoProjectedMediaPlayer');
            const elapsed = slot.time ? slot.time.elapsedSec : 0;
            this.feedMediaPlayerTime({ elapsed: Math.min(dur, elapsed), total: dur }, nowMs, 'AndroidAutoProjectedMediaPlayer');
        }
    }

    feedAapPlaybackStatus(v, nowMs) {
        if (!isObj(v)) return;
        const ms = v.mediaState;
        let mappedState = null;
        if (ms === 2 || /^PLAY/i.test(String(ms))) mappedState = 'PLAYER_STATE_PLAY';
        else if (ms === 3 || /^PAUS/i.test(String(ms))) mappedState = 'PLAYER_STATE_PAUSE';
        else if (ms === 1 || /^STOP/i.test(String(ms))) mappedState = 'PLAYER_STATE_STOP';
        if (mappedState) this.feedMediaPlayerState(mappedState, nowMs, 'AndroidAutoProjectedMediaPlayer');
        const sec = Number(v.playbackSeconds);
        if (isFinite(sec) && sec >= 0) {
            const slot = this._getMpSlot('AndroidAutoProjectedMediaPlayer');
            if (slot.time && slot.time.totalSec > 0) {
                this.feedMediaPlayerTime({ elapsed: Math.min(slot.time.totalSec, sec), total: slot.time.totalSec }, nowMs, 'AndroidAutoProjectedMediaPlayer');
            }
        }
    }

    _applyRadioCover(buf, syncDecode, station) {
        const key = fnv1aHex(buf);
        if (this.radioCover && this.radioCover.id === key) {
            if (!sameRadioStation(this._radioCoverStation, station)) this.radioCoverRev++;
            this._radioCoverStation = station;
            return;
        }
        this._cancelRadioDecode();
        const seq = this._radioDecodeSeq;
        const commit = (thumb) => {
            if (this._stopped || seq !== this._radioDecodeSeq || !thumb) return;
            thumb.id = key;
            this.radioCover = thumb;
            this._radioCoverStation = station;
            this.radioCoverRev++;
            this._notifyMediaChange('cover');
        };
        if (syncDecode) commit(decodeCoverThumb(buf, COVER_SIDE));
        else this._radioDecodeHandle = decodeCoverThumbAsync(buf, COVER_SIDE, {}, commit);
    }

    _cancelRadioDecode() {
        this._radioDecodeSeq++;
        if (this._radioDecodeHandle) this._radioDecodeHandle.cancel();
        this._radioDecodeHandle = null;
    }

    _clearRadioCover() {
        this._cancelRadioDecode();
        this.radioCover = null;
        this._radioCoverStation = null;
    }

    feedTunerStation(v, nowMs, syncDecode) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const parsed = parseTunerStation(v);
        if (!parsed) return;
        if (parsed.empty) {
            if (this._radioActive || this.radioMeta) {
                this._radioActive = false;
                this.radioMeta = null;
                this._clearRadioCover();
                this._notifyMediaChange('radio_off');
            }
            return;
        }
        const prev = this.radioMeta;
        const prevDisplayKey = prev ? (prev.stationKey + '|' + prev.title + '|' + prev.artist) : '';
        const nextDisplayKey = parsed.stationKey + '|' + parsed.title + '|' + parsed.artist;
        this.radioMeta = parsed;
        this._radioActive = true;
        this._everActive = true;
        if (!prev || prevDisplayKey !== nextDisplayKey) {
            this._radioUpdatedAt = now;
            if (prev && prev.stationKey !== parsed.stationKey) {
                this.trackSinceMs = now;
                this.titleSinceMs = now;
            }
            this._notifyMediaChange('radio');
        }
        if (parsed.longName || parsed.shortName) {
            this._tunerStationName = parsed.longName || parsed.shortName;
        }
        if (parsed.coverBuf) {
            this._applyRadioCover(parsed.coverBuf, Boolean(syncDecode), parsed);
        }
    }

    feedTunerState(v) {
        if (!isObj(v)) return;
        const freq = Number(v.statusPresentSelectionTunerFrequency);
        if (!isFinite(freq)) return;
        if (freq >= 2147483647 || freq <= 0) {
            if (this._hmiEmptySince > 0 && !this.mpPlaying && !this.mpMeta) {
                this.hmiMeta = null;
            }
            if (this._radioActive || this.radioMeta) {
                this._radioActive = false;
                this.radioMeta = null;
                this._clearRadioCover();
                this._notifyMediaChange('radio_off');
            }
        }
    }

    triggerBcClick(reason, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const src = reason || 'bc';
        const minGapMs = (this.lastBcSource && this.lastBcSource !== src) ? 650 : 60;
        if (this.lastBcAt > 0 && now - this.lastBcAt < minGapMs) return false;
        this.lastBcAt = now;
        this.bcClicks++;
        this.bcStep++;
        this.lastBcSource = src;
        this.pageIndex = (this.pageIndex + 1) % PAGES.length;
        if (typeof this.onBcClick === 'function') {
            try { this.onBcClick(this.bcStep, src); } catch (e) { /* ignore listener errors */ }
        }
        return true;
    }

    feedKombiSelection(v, nowMs) {
        if (!isObj(v)) return false;
        const c1 = typeof v.statusActivationInstrumentPackContent === 'number' && v.statusActivationInstrumentPackContent < 65535
            ? v.statusActivationInstrumentPackContent : null;
        const c2 = typeof v.statusActivationInstrumentPackBC === 'number' && v.statusActivationInstrumentPackBC < 2147483647
            ? v.statusActivationInstrumentPackBC : null;
        if (c1 === null && c2 === null) return false;
        this.rawKombiSel = String(c1) + ':' + String(c2);
        // Track statusActivationInstrumentPackBC (c2) exclusively whenever available:
        // statusActivationInstrumentPackContent (c1) changes automatically while driving
        // (drive mode banners, ACC, nav popups, Check Control) without pressing the BC button!
        if (c2 !== null) {
            this._kombiBcSeen = true;
            if (this._kombiBcBase === null) {
                this._kombiBcBase = c2;
                return false;
            }
            if (c2 !== this._kombiBcBase) {
                this._kombiBcBase = c2;
                return this.triggerBcClick('kombi_sel', nowMs);
            }
            return false;
        }
        if (this._kombiBcSeen) return false;
        const sig = String(c1);
        if (this._kombiSelBase === null) {
            this._kombiSelBase = sig;
            return false;
        }
        if (sig !== this._kombiSelBase) {
            this._kombiSelBase = sig;
            return this.triggerBcClick('kombi_sel', nowMs);
        }
        return false;
    }

    feedTurnSignal(v, nowMs) {
        if (!isObj(v)) return;
        this._lastTurnSignalAt = typeof nowMs === 'number' ? nowMs : Date.now();
    }

    feedStalk(v, nowMs, channel) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const raw = isObj(v) ? v.operationColumnStalks : v;
        if (typeof raw !== 'number' || !isFinite(raw) || raw < 0 || raw >= 255) return false;
        this.rawStalk = raw;
        const chKey = channel || 'default';
        // Real BMW iDrive 7 (KOMBI4) hardware-verified bitmask on de.bmw.body.Light.IndicatorSteeringColumn:
        //   0x01 (1) = turn left, 0x02 (2) = turn right, 0x04 (4) = high-beam flash (Lichthupe),
        //   0x08 (8) = steady high beam, 0x40 (64) = BC button!
        const bcPressed = (raw & 0x40) !== 0;
        let st = this._stalkChannels[chKey];
        if (!st) {
            st = { bcDown: bcPressed, downAt: bcPressed ? now : 0 };
            this._stalkChannels[chKey] = st;
            this._stalkRest = raw;
            return false;
        }
        // Ignore if HBA button is actively pressed on the same event object
        if (isObj(v)) {
            const hba = String(v.statusPushButtonMainBeamAssistant || '').toUpperCase();
            if (hba && /GEDRUECKT|PRESSED|ACTIVE|ON/.test(hba) && !/KEINE|NOT|INACTIVE|OFF/.test(hba)) {
                st.bcDown = false;
                return false;
            }
        }
        if (bcPressed) {
            if (!st.bcDown) {
                st.bcDown = true;
                st.downAt = now;
            }
            return false;
        }
        // BC bit (0x40) released: short tap (<= 1200ms) counts as BC click; long press (> 1200ms trip reset) ignored
        if (st.bcDown) {
            const heldMs = now - st.downAt;
            st.bcDown = false;
            if (heldMs >= 0 && heldMs <= 1200) {
                return this.triggerBcClick('stalk_' + chKey, now);
            }
        }
        return false;
    }

    _computeProgress(nowMs, effectivePlaying) {
        if (!this.time || !(this.time.totalSec > 0)) return null;
        const isPlay = effectivePlaying !== undefined ? Boolean(effectivePlaying) : this.playing;
        const addSec = isPlay ? Math.max(0, (nowMs - this.time.atMs) / 1000) : 0;
        const elapsedSec = Math.min(this.time.totalSec, Math.max(0, this.time.elapsedSec + addSec));
        const totalSec = this.time.totalSec;
        return {
            elapsedSec,
            totalSec,
            remainSec: Math.max(0, totalSec - elapsedSec),
            frac: totalSec > 0 ? Math.min(1, Math.max(0, elapsedSec / totalSec)) : 0,
        };
    }

    demoSnapshot(nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const totalSec = 208;
        const elapsedSec = ((now / 1000) % totalSec);
        return {
            active: true,
            everActive: true,
            playing: true,
            source: 'CarPlay',
            title: 'Midnight City',
            artist: 'M83',
            elapsedSec,
            totalSec,
            remainSec: totalSec - elapsedSec,
            frac: elapsedSec / totalSec,
            cover: getDemoCover(),
            coverRev: 1,
            trackSinceMs: 0,
            titleSinceMs: 0,
            rawShape: 'DEMO',
            page: PAGES[this.pageIndex] || 'media',
            bcStep: this.bcStep,
            bcClicks: this.bcClicks,
            lastBcSource: this.lastBcSource,
            rawStalk: this.rawStalk,
            rawKombiSel: this.rawKombiSel,
        };
    }

    snapshot(nowMs, isDemo) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (isDemo) return this.demoSnapshot(now);
        if (this._hmiEmptySince && now - this._hmiEmptySince >= 5000) this._clearDisconnectedMedia(now);
        if (this._coverClearAt && now >= this._coverClearAt) {
            this._coverClearAt = 0;
            this.cover = null;
            this.coverRev++;
            this._coverUpdatedAt = now;
        }

        let title = '';
        let artist = '';
        const hmiInfo = this._resolveHmiTrack();
        const h = hmiInfo.h;
        const hArtistNorm = hmiInfo.hArtistNorm;
        const hmiMainMatchesH = hmiInfo.hmiMainMatchesH;
        const mainTitleCand = hmiInfo.mainTitleCand;
        const hm = this.hmiMain;
        const activeMp = this._pickActiveMp();
        const m = activeMp ? activeMp.meta : this.mpMeta;
        const mAt = activeMp ? (activeMp.metaAt || 0) : (this.mpUpdatedAt || 0);
        const mPlaying = Boolean(activeMp && activeMp.playing === true);
        const mPaused = Boolean(activeMp && activeMp.playing === false);
        const mTouchAt = activeMp ? Math.max(activeMp.stateAt || 0, activeMp.metaAt || 0) : (this.mpUpdatedAt || 0);
        const hAt = this._hmiMetaAt || 0;
        const mpMatchesHmi = Boolean(h && m && m.explicitTitle && this._mpMatchesHmiTrack(m, mPlaying, hmiInfo));
        const r = this._radioActive ? this.radioMeta : null;
        const rAt = this._radioUpdatedAt || 0;
        const hmiShowsRadio = Boolean(r && (
            (hm && (hm.l1 === r.shortName || hm.l1 === r.longName || hm.l2 === r.freqText || hm.l1 === r.freqText)) ||
            (h && (h.title === r.longName || h.title === r.shortName || h.title === r.title ||
                h.artist === r.longName || h.artist === r.freqText))
        ));
        const useRadio = Boolean(r && !mPlaying && (hmiShowsRadio || (!mpMatchesHmi && (!m || rAt > mTouchAt))));
        const mpFresherThanHmi = Boolean(!useRadio && m && m.title && (
            !h ||
            (mPlaying && (!h.explicitTitle || mAt >= hAt)) ||
            (mAt > hAt && mpMatchesHmi) ||
            (mAt > hAt && !h.explicitTitle && !mainTitleCand && !mPaused)
        ));

        let usedMp = false;
        if (useRadio) {
            title = r.title;
            artist = r.artist;
        } else if (mpFresherThanHmi) {
            usedMp = true;
            title = m.title;
            artist = m.artist || (h ? (hArtistNorm || h.artist || (!h.explicitTitle ? h.title : '')) : '') || m.album || '';
        } else if (h && h.explicitTitle) {
            title = h.title;
            artist = h.artist || (mpMatchesHmi ? m.artist : '');
        } else if (m && m.explicitTitle && m.title && (!h || mpMatchesHmi || mPlaying) && (!h || m.title !== h.album)) {
            usedMp = true;
            title = m.title;
            artist = m.artist || hArtistNorm || (h ? h.artist : '') || '';
        } else if (m && m.title && (!h || mpMatchesHmi)) {
            usedMp = true;
            title = m.title;
            artist = m.artist || hArtistNorm || (h ? h.title : '') || '';
        } else if (h && mainTitleCand) {
            title = mainTitleCand;
            artist = hArtistNorm || h.artist || '';
        } else if (h && this.hmiMainThird && hmiMainMatchesH && h.firstType === 'ARTIST' && this.hmiMainThird !== h.album) {
            title = this.hmiMainThird;
            artist = h.title || h.artist || '';
        } else if (h) {
            title = h.title;
            artist = h.artist || '';
        } else if (m) {
            usedMp = true;
            title = m.title;
            artist = m.artist || m.album || '';
        } else if (hm && (hm.l1 || hm.l3)) {
            title = hm.l3 || hm.l1;
            artist = hm.l3 ? (hm.l1 || hm.l2 || '') : (hm.l2 || '');
        }

        const trackIdent = useRadio
            ? ('RADIO:' + r.stationKey + ':' + r.title)
            : ((h && h.trackId !== null && h.trackId !== undefined)
                ? ('ID:' + h.trackId)
                : (artist ? ('A:' + artist) : ('T:' + title)));
        if (title && trackIdent !== this.trackKey) {
            if (this.trackKey || !this.trackSinceMs) {
                this.trackSinceMs = now;
            }
            this.trackKey = trackIdent;
        } else if (!title) {
            this.trackKey = '';
        }

        if (title && title !== this.titleKey) {
            this.titleKey = title;
            this.titleSinceMs = now;
        } else if (!title) {
            this.titleKey = '';
            this.titleSinceMs = 0;
        }

        const active = Boolean(title);
        let album = '';
        if (mpFresherThanHmi) album = (m && m.album) || (mpMatchesHmi && h ? h.album : '') || '';
        else if (h) album = h.album || (mpMatchesHmi && m ? m.album : '') || '';
        else if (m) album = m.album || '';
        if (album === title || album === artist) album = '';
        const explicitMpPaused = Boolean(
            activeMp &&
            activeMp.playing === false &&
            activeMp.inst === this._activeMpInst &&
            !(this._hmiProgAdvAt > activeMp.stateAt + 300)
        );
        const hmiSilentPause = Boolean(
            !useRadio &&
            this.playing &&
            !mPlaying &&
            this.time &&
            (now - this.time.atMs) >= 3500
        );
        const effectivePlaying = useRadio ? true : (this.playing && !explicitMpPaused && !hmiSilentPause);
        const prog = (active && !useRadio) ? this._computeProgress(now, effectivePlaying) : null;
        const mpOwnsTrack = Boolean(!useRadio && activeMp && (usedMp || mpMatchesHmi || mPlaying || !h));
        const resolvedSource = useRadio ? r.source
            : (mpOwnsTrack ? activeMp.source
                : ((this.source && (!activeMp || this.source !== activeMp.source)) ? this.source : 'HMI'));
        const foreignHmiCoverOnMp = Boolean(
            mpOwnsTrack && mPlaying && activeMp && this._coverOwnerInst === '' && this._coverOrigin !== 'radio' &&
            h && m && !this._mpMatchesHmiTrack(m, false, hmiInfo)
        );
        const outCover = !active ? null
            : (useRadio ? (sameRadioStation(this._radioCoverStation, r) ? this.radioCover : null)
                : (((this._coverOwnerInst && !mpOwnsTrack) || foreignHmiCoverOnMp) ? null : this.cover));

        return {
            active,
            coverCacheBytes: this.coverCache.reduce((n, c) => n + (c.cover && c.cover.d ? c.cover.d.byteLength : 0), 0),
            mpRawCoverBytes: this._mpRawCoverBytes(),
            everActive: Boolean(this._everActive || active),
            playing: effectivePlaying,
            source: resolvedSource,
            title,
            artist,
            album,
            elapsedSec: prog ? prog.elapsedSec : null,
            totalSec: prog ? prog.totalSec : null,
            remainSec: prog ? prog.remainSec : null,
            frac: prog ? prog.frac : null,
            cover: outCover,
            coverRev: useRadio ? ('r' + this.radioCoverRev) : this.coverRev,
            trackSinceMs: this.trackSinceMs || now,
            titleSinceMs: this.titleSinceMs || this.trackSinceMs || now,
            rawShape: useRadio ? r.source : (h ? h.shape : (m ? (activeMp ? activeMp.source : 'CarPlayMeta') : '--')),
            page: PAGES[this.pageIndex] || 'media',
            bcStep: this.bcStep,
            bcClicks: this.bcClicks,
            lastBcSource: this.lastBcSource,
            rawStalk: this.rawStalk,
            rawKombiSel: this.rawKombiSel,
        };
    }

    start(ctx, log, opts) {
        this._stopped = false;
        const o = opts || {};
        if (!ctx || !ctx.signals || typeof ctx.signals.watch !== 'function') return;

        const addSub = (p, onReady) => {
            if (p && typeof p.then === 'function') {
                p.then((r) => {
                    if (!r) return;
                    if (this._stopped) {
                        try { if (r.shutdown) r.shutdown(); } catch (e) { /* ignore */ }
                        return;
                    }
                    this._subs.push(r);
                    if (onReady) onReady(r);
                }).catch(() => {});
            } else if (p) {
                this._subs.push(p);
                if (onReady) onReady(p);
            }
        };

        try {
            addSub(ctx.signals.watch(
                'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState',
                'HMI_CID',
                {
                    playerMetadata: (v) => this.feedHmiMetadata(v, Date.now()),
                    mainMenuMetadata: (v) => this.feedHmiMainMenuMetadata(v),
                    trackProgress: (v) => this.feedHmiProgress(v, Date.now()),
                    coverArt: (v) => this.feedHmiCoverArt(v, false),
                    menu: (v) => this.feedHmiMenu(v),
                },
                log
            ), (r) => { this._hmiSub = r; });
        } catch (e) { /* optional */ }

        const mpInsts = discoverMediaPlayerInstances(ctx.signals);
        for (let i = 0; i < mpInsts.length; i++) {
            const inst = mpInsts[i];
            try {
                addSub(ctx.signals.watch(
                    'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer',
                    inst,
                    {
                        currentItemMetadata: (v) => this.feedMediaPlayerMetadata(v, Date.now(), inst),
                        currentItemTime: (v) => this.feedMediaPlayerTime(v, Date.now(), inst),
                        playerState: (v) => this.feedMediaPlayerState(v, Date.now(), inst),
                    },
                    log
                ), (r) => {
                    this._mpSubs.push({ inst, sub: r });
                    if (inst === 'CarPlayMedia' || !this._mpSub) this._mpSub = r;
                });
            } catch (e) { /* optional */ }
        }

        try {
            addSub(ctx.signals.watch(
                'de.bmw.infotainment.sdi.aap.androidautoprojectedmediaplayer.AndroidAutoProjectedMediaPlayer',
                'AndroidAutoProjectedMediaPlayerInst1',
                {
                    currentItemMetadata: (v) => this.feedAapMetadata(v, Date.now()),
                    playbackStatus: (v) => this.feedAapPlaybackStatus(v, Date.now()),
                },
                log
            ));
        } catch (e) { /* optional */ }

        try {
            let tunerInst = '1';
            if (ctx.signals && typeof ctx.signals.loadConfig === 'function') {
                const tCfg = ctx.signals.loadConfig('de.bmw.infotainment.tuner.fmamdab.tunerfmamdab.TunerFmAmDab');
                if (tCfg && tCfg.instances && typeof tCfg.instances === 'object') {
                    const tKeys = Object.keys(tCfg.instances);
                    if (tKeys.length) tunerInst = tKeys[0];
                }
            }
            addSub(ctx.signals.watch(
                'de.bmw.infotainment.tuner.fmamdab.tunerfmamdab.TunerFmAmDab',
                tunerInst,
                {
                    currentStationFmDab: (v) => this.feedTunerStation(v, Date.now(), false),
                    currentStationFmDabAm: (v) => this.feedTunerStation(v, Date.now(), false),
                    currentStationAm: (v) => this.feedTunerStation(v, Date.now(), false),
                    stateTuner: (v) => this.feedTunerState(v),
                },
                log
            ), (r) => {
                if (r && r.proxy && typeof r.proxy.getValue === 'function') {
                    r.proxy.getValue('currentStationFmDab', 2500).then((v) => {
                        if (!this._stopped && v) this.feedTunerStation(v, Date.now(), false);
                    }).catch(() => {});
                }
            });
        } catch (e) { /* optional */ }

        if (!o.skipStalk) {
            try {
                addSub(ctx.signals.watch(
                    'de.bmw.body.Light',
                    '1',
                    {
                        StatusFunctionsIndicators: (v) => this.feedTurnSignal(v, Date.now()),
                        IndicatorSteeringColumn: (v) => this.feedStalk(v, Date.now(), 'isc'),
                        IndicatorSteeringColumnComplete: (v) => this.feedStalk(v, Date.now(), 'isc_complete'),
                    },
                    log
                ));
            } catch (e) { /* optional */ }
        }
    }

    stop() {
        this._stopped = true;
        this._sourceEpoch = (this._sourceEpoch || 0) + 1;
        this._refreshBatchSeq++;
        this._boundToken = null;
        this._lastReliableTrackId = null;
        this._lastReliableTrackEpoch = -1;
        this._chunkState = null;
        this._decodeSeq++;
        this._pendingDecode = null;
        if (this._decodeTimer) {
            clearTimeout(this._decodeTimer);
            this._decodeTimer = null;
        }
        this._clearNextDecode('stale_gen');
        this._cancelActiveDecode('stale_gen', true);
        if (this._hmiEmptyTimer) {
            clearTimeout(this._hmiEmptyTimer);
            this._hmiEmptyTimer = null;
        }
        this._clearCoverFileWatch();
        this._clearRadioCover();
        this._cancelCoverTimers();
        for (let i = 0; i < this._subs.length; i++) {
            const s = this._subs[i];
            try {
                if (s && typeof s.stop === 'function') s.stop();
                else if (s && typeof s.shutdown === 'function') s.shutdown();
            } catch (e) { /* ignore */ }
        }
        this._subs = [];
        this._mpSubs = [];
        this._hmiSub = null;
        this._mpSub = null;
    }
}

function resolveRightWidgetPage(settingsObj, media, isCharging, bcBase, startPage) {
    const s = settingsObj || {};
    if (!isCharging && s.rightWidgetMode && s.widgetMedia === undefined && s.widgetTrip === undefined && s.widgetTpms === undefined) {
        const legacyMode = s.rightWidgetMode;
        if (legacyMode === 'off') return 'off';
        if (legacyMode === 'media') return 'media';
        if (legacyMode === 'trip') return 'trip';
        if (legacyMode === 'tpms') return 'tpms';
    }
    const allowMedia = s.widgetMedia !== false;
    const allowTrip = s.widgetTrip !== false;
    const allowTpms = Boolean(s.widgetTpms);
    const enabled = [];
    if (isCharging) enabled.push('charging');
    // 'trip': the Efficiency card (consumption gauge with the trip computer's period, distance and time)
    if (allowTrip) enabled.push('trip');
    if (allowMedia) enabled.push('media');
    if (allowTpms) enabled.push('tpms');
    if (!enabled.length) return 'off';

    const cycle = enabled.concat(['off']);
    const stepRaw = (media && typeof media.bcStep === 'number') ? media.bcStep
        : (media && typeof media.bcClicks === 'number' ? media.bcClicks
            : (media && media.page ? Math.max(0, PAGES.indexOf(media.page)) : 0));
    const base = (typeof bcBase === 'number' && isFinite(bcBase)) ? bcBase : 0;
    // The page at step 0; a page that is switched off falls back to the first one
    const startOffset = (!isCharging && startPage) ? Math.max(0, enabled.indexOf(startPage)) : 0;
    const relStep = stepRaw - base + startOffset;
    const idx = ((relStep % cycle.length) + cycle.length) % cycle.length;
    return cycle[idx];
}

module.exports = {
    COVER_SIDE,
    PAGES,
    MediaTracker,
    parseHmiPlayerMetadata,
    parseMediaPlayerMetadata,
    parseTimeStruct,
    paginateTitle,
    computeTitleMarquee,
    resolveRightWidgetPage,
    cleanMediaText,
    fnv1aHex,
    normId,
    getDemoCover,
    discoverMediaPlayerInstances,
    sourceLabelForInstance,
    formatRadioFrequency,
    parseTunerStation,
    setCoverDiagProbe,
};
