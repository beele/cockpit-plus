'use strict';
/**
 * yanosik_tracker.js - Yanosik (iPhone / CarPlay) alert state reader, background hold
 * and vehicle-speed distance reckoning for the cluster Alert_Bar.
 *
 * Reads `/run/waze-on-cluster/yanosik_alert.json` emitted by `waze-on-cluster`
 * (`YanosikReader` in `waze_nav_vision.cpp`) while the vision mode is `yanosik`.
 * Yanosik's CarPlay popup displays a static initial distance, so once an alert is read
 * we count down continuously from vehicle speed on every tick regardless of whether the
 * popup stays static, disappears on CarPlay, or moves to background. The displayed
 * distance steps down every 100 m (e.g. 1.4 km -> 1.3 km -> ... -> 1.0 km -> 900 m -> ... -> 100 m,
 * or 650 m -> 550 m -> ... -> 50 m) and hides only once the full distance has been driven
 * (<= 0 m), a different/new alert arrives, `carplay_session` becomes `false`, Yanosik
 * alerts are turned off, or the state file goes missing/unreadable/stale.
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining (?.) or nullish coalescing (??).
 */

const fs = require('fs');
const path = require('path');
const { shortName } = require('./yanosik_catalog');

let defaultGetLanguage = () => 'en';
try {
    const i18nMod = require('./kit/i18n');
    if (i18nMod && typeof i18nMod.getLanguage === 'function') defaultGetLanguage = i18nMod.getLanguage;
} catch (e) { /* standalone unit test without bundled ./kit/i18n */ }

const DEFAULT_YANOSIK_ALERT_PATH = '/run/waze-on-cluster/yanosik_alert.json';
const POLL_INTERVAL_MS = 200;
const STALE_FILE_MS = 12000;
const MAX_STEP_SEC = 5;
const STEP_INTERVAL_M = 100;
const DIST_EPSILON_M = 1e-6;
const SECTION_RETRIGGER_WINDOW_M = 500;
const UNMARKED_FAR_DIST_M = 3000;
const UNMARKED_FAR_TTL_MS = 15000;
const DIAG_LOG_REPEAT_MS = 15000;
const SERVICE_UNSUPPORTED_MS = 10000;

function validSectionLimit(raw) {
    if (!raw || raw.category !== 'section_control') return 0;
    const v = raw.speed_limit_kmh;
    return (typeof v === 'number' && isFinite(v) && v >= 10 && v <= 250) ? Math.round(v) : 0;
}

const CAPTURE_NAMES = ['stopped', 'waiting', 'grabber_missing', 'fifo_create_failed', 'spawn_failed', 'fifo_open_timeout', 'streaming', 'frame_read_failed'];

function resolveDefaultAlertPath(wazeStatusPath) {
    if (process.env.YANOSIK_ALERT_PATH) return process.env.YANOSIK_ALERT_PATH;
    if (wazeStatusPath && typeof wazeStatusPath === 'string') {
        return path.join(path.dirname(wazeStatusPath), 'yanosik_alert.json');
    }
    return DEFAULT_YANOSIK_ALERT_PATH;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
}

/**
 * One reckoning step: `max(0, distM - (speedKmh / 3.6) * dtSec)`. Non-finite or negative
 * speed/dt count as 0, so the result never exceeds `distM` (Req 8.4/8.5). A non-finite or
 * negative `distM` yields 0.
 */
function reckonStep(distM, speedKmh, dtSec) {
    if (!isFiniteNumber(distM) || distM <= 0) return 0;
    const v = isFiniteNumber(speedKmh) && speedKmh > 0 ? speedKmh : 0;
    const dt = isFiniteNumber(dtSec) && dtSec > 0 ? dtSec : 0;
    const next = distM - (v / 3.6) * dt;
    return next > 0 ? Math.min(next, distM) : 0;
}

/**
 * Quantize remaining distance into 100 m driven steps anchored to `initialDistM`:
 * - 1400 -> 1400, 1300, 1200, 1100, 1000, 900, ..., 100, then 0 once driven >= 1400 m.
 * - 650 -> 650, 550, 450, 350, 250, 150, 50, then 0 once driven >= 650 m (i.e. 50 m past 50 m).
 */
function quantizeYanosikStep(initialDistM, remainingM) {
    if (!isFiniteNumber(initialDistM) || initialDistM <= 0) return 0;
    if (!isFiniteNumber(remainingM) || remainingM <= DIST_EPSILON_M) return 0;
    const rem = Math.min(remainingM, initialDistM);
    const driven = initialDistM - rem;
    const steps = Math.floor((driven + DIST_EPSILON_M) / STEP_INTERVAL_M);
    const out = Math.round(initialDistM - steps * STEP_INTERVAL_M);
    return out > 0 ? out : 0;
}

/** True when the file carries a published alert: non-empty category and a distance >= 0. */
function hasPublishedAlert(raw) {
    return Boolean(raw && typeof raw.category === 'string' && raw.category.length > 0
        && isFiniteNumber(raw.dist_m) && raw.dist_m >= 0);
}

class YanosikTracker {
    constructor(opts) {
        const o = opts || {};
        this.alertPath = o.alertPath || resolveDefaultAlertPath(o.wazeStatusPath);
        this.pollIntervalMs = typeof o.pollIntervalMs === 'number' ? o.pollIntervalMs : POLL_INTERVAL_MS;
        this.getLanguage = typeof o.getLanguage === 'function' ? o.getLanguage : defaultGetLanguage;
        this.log = o.log || null;
        this.lastPollM = -1;
        this.lastReadAtM = -1;
        this.raw = null;
        this.active = null;
        this.completedPopup = null;
        this.lastClosedSection = null;
        this.activeMode = '';
        this.disabled = false;
        this.tsStale = false;
        this.readState = 'not_read';
        this.readError = '';
        this._lastDiagSig = '';
        this._lastDiagLogM = -1;
    }

    reset(preserveRaw) {
        this.active = null;
        this.activeMode = '';
        if (!preserveRaw) {
            this.raw = null;
            this.completedPopup = null;
            this.lastClosedSection = null;
        }
    }

    /** Inject a parsed state object (tests / bench) instead of reading the file. */
    feedRaw(obj, mNow) {
        this.raw = (obj && typeof obj === 'object') ? obj : null;
        this.lastReadAtM = typeof mNow === 'number' ? mNow : Date.now();
        this.lastPollM = this.lastReadAtM;
        this.readState = this.raw ? 'injected' : 'invalid_injected_data';
        this.readError = '';
    }

    _pollFile(mNow) {
        if (this.lastPollM >= 0 && mNow - this.lastPollM < this.pollIntervalMs) return;
        this.lastPollM = mNow;
        try {
            if (!fs.existsSync(this.alertPath)) {
                this.raw = null;
                this.readState = 'missing';
                this.readError = '';
                return;
            }
            const txt = fs.readFileSync(this.alertPath, 'utf8');
            if (!txt || !txt.trim()) {
                this.raw = null;
                this.readState = 'empty';
                this.readError = '';
                return;
            }
            const parsed = JSON.parse(txt);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                this.raw = parsed;
                this.lastReadAtM = mNow;
                this.readState = 'ok';
                this.readError = '';
            } else {
                this.raw = null;
                this.readState = 'invalid_json_shape';
                this.readError = '';
            }
        } catch (e) {
            // Tolerate transient read/JSON-parse errors up to STALE_FILE_MS (12 s, matching
            // WazeNavTracker) so an atomic-rename race or glitch while CarPlay is in the
            // background does not drop a reckoned alert before the 12 s timeout (Req 8.10).
            this.readState = e && e.code === 'ENOENT' ? 'missing' : 'read_error';
            this.readError = e && (e.code || e.message) ? String(e.code || e.message) : 'unknown';
        }
    }

    _readOk() {
        return this.readState === 'ok' || this.readState === 'injected';
    }

    diagnostics(mNow) {
        const m = typeof mNow === 'number' ? mNow : Date.now();
        const raw = this.raw;
        const ageMs = this.lastReadAtM >= 0 ? Math.max(0, m - this.lastReadAtM) : null;
        let reason = 'ready';
        if (this.disabled) reason = 'disabled_by_setting';
        else if (!this._readOk()) reason = this.readState;
        else if (!raw) reason = 'no_data';
        else if (raw.mode !== 'yanosik') reason = 'not_yanosik_mode';
        else if (this.tsStale || (ageMs !== null && ageMs > STALE_FILE_MS)) reason = 'stale_file';
        else if (!this.active && raw.carplay_session === false) reason = 'carplay_disconnected';
        else if (!this.active) reason = 'no_popup';
        const captureState = raw && typeof raw.capture_state === 'number' ? raw.capture_state : null;
        const published = hasPublishedAlert(raw);
        let category = '';
        let distM = null;
        if (this.active) {
            category = this.active.category;
            distM = quantizeYanosikStep(this.active.initialDistM, this.active.remM);
        } else if (published) {
            category = raw.category;
            distM = raw.dist_m;
        }
        return {
            path: this.alertPath,
            readState: this.readState,
            readError: this.readError,
            reason,
            ageMs,
            mode: raw ? String(raw.mode || '') : '',
            captureState,
            captureStatus: captureState !== null ? (CAPTURE_NAMES[captureState] || 'unknown') : 'unreported',
            captureFrames: raw && typeof raw.capture_frames === 'number' ? raw.capture_frames : null,
            captureAgeMs: raw && typeof raw.capture_age_ms === 'number' ? raw.capture_age_ms : null,
            carplayVisible: raw ? raw.carplay_visible === true : null,
            // null when the file (or an older waze-on-cluster) does not report the field
            carplaySession: raw && typeof raw.carplay_session === 'boolean' ? raw.carplay_session : null,
            paused: raw && typeof raw.paused === 'boolean' ? raw.paused : null,
            pauseReason: raw && typeof raw.pause_reason === 'string' ? raw.pause_reason : '',
            popupVisible: raw ? raw.popup_visible === true : null,
            layout: raw && typeof raw.layout === 'number' ? raw.layout : null,
            category,
            distM,
            titleRaw: raw ? String(raw.title_raw || '') : '',
            active: Boolean(this.active),
            activeMode: this.active ? this.activeMode : '',
        };
    }

    _maybeLogDiag(mNow) {
        if (!this.log || typeof this.log.info !== 'function') return;
        const d = this.diagnostics(mNow);
        const signature = JSON.stringify({
            path: d.path,
            readState: d.readState,
            readError: d.readError,
            reason: d.reason,
            mode: d.mode,
            captureState: d.captureState,
            carplayVisible: d.carplayVisible,
            carplaySession: d.carplaySession,
            paused: d.paused,
            pauseReason: d.pauseReason,
            popupVisible: d.popupVisible,
            layout: d.layout,
            category: d.category,
            distM: d.activeMode === 'live' ? d.distM : null,
            active: d.active,
            activeMode: d.activeMode,
        });
        const repeatDue = Boolean(this.active) && (this._lastDiagLogM < 0 || mNow - this._lastDiagLogM >= DIAG_LOG_REPEAT_MS);
        if (signature !== this._lastDiagSig || repeatDue) {
            this.log.info('yanosik_diag: ' + JSON.stringify(d));
            this._lastDiagSig = signature;
            this._lastDiagLogM = mNow;
        }
    }

    /**
     * Step the Yanosik alert state and return the Active_Alert
     * `{ category, shortName, distM, carplayVisible, popupVisible, mode, src }` or null.
     * `now` is wall-clock ms (compared with the file's `ts_ms`), `mNow` drives polling and dt.
     */
    snapshot(now, mNow, speedKmh, enabled) {
        const m = typeof mNow === 'number' ? mNow : Date.now();
        if (enabled === false) {
            // Req 8.3: no file reads while the setting is off.
            this.disabled = true;
            this.tsStale = false;
            this.reset();
            this._maybeLogDiag(m);
            return null;
        }
        this.disabled = false;
        const wall = typeof now === 'number' ? now : Date.now();
        this._pollFile(m);

        const raw = this.raw;
        this.tsStale = Boolean(raw && isFiniteNumber(raw.ts_ms) && raw.ts_ms > 0 && wall - raw.ts_ms > STALE_FILE_MS);
        if (!raw || raw.mode !== 'yanosik' || this.tsStale
            || (this.lastReadAtM >= 0 && m - this.lastReadAtM > STALE_FILE_MS)) {
            this.reset(true);
            this.completedPopup = null;
            this.lastClosedSection = null;
            this._maybeLogDiag(m);
            return null;
        }

        if (this.lastClosedSection) {
            const secDt = clamp((m - this.lastClosedSection.lastStepM) / 1000, 0, MAX_STEP_SEC);
            this.lastClosedSection.lastStepM = m;
            const secSpd = (isFiniteNumber(speedKmh) && speedKmh > 0) ? speedKmh : 0;
            this.lastClosedSection.drivenSinceCloseM += (secSpd / 3.6) * secDt;
            if (this.lastClosedSection.drivenSinceCloseM > SECTION_RETRIGGER_WINDOW_M + DIST_EPSILON_M) {
                this.lastClosedSection = null;
            }
        }

        const freshRead = this._readOk();
        const carplayVisible = freshRead ? (raw.carplay_visible === true) : false;
        const popupVisible = freshRead ? (raw.popup_visible === true) : false;
        const published = hasPublishedAlert(raw);
        const rawSecLimit = validSectionLimit(raw);

        if (freshRead && this.completedPopup && (raw.carplay_session === false || !published
            || raw.category !== this.completedPopup.category || raw.dist_m !== this.completedPopup.initialDistM)) {
            this.completedPopup = null;
        }

        const isSuppressedSame = Boolean(freshRead && this.completedPopup && published
            && raw.category === this.completedPopup.category && raw.dist_m === this.completedPopup.initialDistM);
        const isActiveSameStatic = Boolean(freshRead && this.active && published
            && raw.category === this.active.category && raw.dist_m === this.active.initialDistM && !this.active.sawGone);

        if (freshRead && raw.carplay_session === false) {
            // The car reports no CarPlay stream (phone disconnected): nothing to reckon towards.
            // Only an explicit false counts; older services without the field keep the hold below.
            this.reset(true);
            this.completedPopup = null;
            this.lastClosedSection = null;
        } else if (freshRead && published && popupVisible && raw.dist_m > 0 && !isSuppressedSame && !isActiveSameStatic) {
            // New event or updated popup: initialize underlying speedometer distance countdown.
            this.completedPopup = null;
            let sectionInProgress = false;
            if (raw.category === 'section_control' && rawSecLimit > 0) {
                if (this.lastClosedSection &&
                    this.lastClosedSection.speedLimitKmh === rawSecLimit &&
                    this.lastClosedSection.drivenSinceCloseM <= SECTION_RETRIGGER_WINDOW_M + DIST_EPSILON_M) {
                    sectionInProgress = true;
                    this.lastClosedSection = null;
                } else if (this.active &&
                    this.active.category === 'section_control' &&
                    !this.active.sectionInProgress &&
                    this.active.speedLimitKmh === rawSecLimit &&
                    this.active.remM <= SECTION_RETRIGGER_WINDOW_M + DIST_EPSILON_M &&
                    raw.dist_m > this.active.remM + SECTION_RETRIGGER_WINDOW_M) {
                    // Approaching countdown almost finished and CarPlay swapped directly into active measurement.
                    sectionInProgress = true;
                    this.lastClosedSection = null;
                } else {
                    this.lastClosedSection = null;
                }
            }
            this.active = {
                category: raw.category,
                initialDistM: raw.dist_m,
                remM: raw.dist_m,
                lastStepM: m,
                startedAtM: m,
                sawGone: false,
                speedLimitKmh: rawSecLimit,
                sectionInProgress,
            };
            this.activeMode = 'live';
        } else if (this.active) {
            // Static popup still on screen, popup dismissed on CarPlay, or CarPlay in background:
            // ignore popup disappearance and continuously count down remaining distance by speed.
            const a = this.active;
            if (freshRead && !published) {
                a.sawGone = true;
            }
            if (freshRead && published && popupVisible && !a.sawGone && a.category === 'section_control' && rawSecLimit > 0) {
                a.speedLimitKmh = rawSecLimit;
                if (!a.sectionInProgress && this.lastClosedSection) {
                    if (this.lastClosedSection.speedLimitKmh === rawSecLimit &&
                        this.lastClosedSection.drivenSinceCloseM <= SECTION_RETRIGGER_WINDOW_M + DIST_EPSILON_M) {
                        a.sectionInProgress = true;
                    }
                    this.lastClosedSection = null;
                }
            }
            const prevRemM = a.remM;
            const dt = clamp((m - a.lastStepM) / 1000, 0, MAX_STEP_SEC);
            a.lastStepM = m;
            a.remM = reckonStep(a.remM, speedKmh, dt);
            this.activeMode = (freshRead && popupVisible && !a.sawGone) ? 'live' : 'reckon';
            const unmarkedFarExpired = Boolean(
                a.category === 'unmarked_police' &&
                a.initialDistM > UNMARKED_FAR_DIST_M &&
                (m - a.startedAtM) >= UNMARKED_FAR_TTL_MS
            );
            if (a.remM <= DIST_EPSILON_M || unmarkedFarExpired) {
                if (!a.sawGone) {
                    this.completedPopup = { category: a.category, initialDistM: a.initialDistM };
                }
                if (a.remM <= DIST_EPSILON_M) {
                    const spdMs = (isFiniteNumber(speedKmh) && speedKmh > 0) ? (speedKmh / 3.6) : 0;
                    const overshootM = Math.max(0, spdMs * dt - prevRemM);
                    if (a.category === 'section_control') {
                        if (!a.sectionInProgress && a.speedLimitKmh > 0 &&
                            overshootM <= SECTION_RETRIGGER_WINDOW_M + DIST_EPSILON_M) {
                            this.lastClosedSection = {
                                speedLimitKmh: a.speedLimitKmh,
                                drivenSinceCloseM: overshootM,
                                lastStepM: m,
                            };
                        } else {
                            this.lastClosedSection = null;
                        }
                    }
                }
                this.reset(true);
            }
        }

        this._maybeLogDiag(m);
        if (!this.active) return null;
        const lang = this.getLanguage();
        const out = {
            category: this.active.category,
            shortName: shortName(this.active.category, lang),
            distM: quantizeYanosikStep(this.active.initialDistM, this.active.remM),
            carplayVisible,
            popupVisible,
            mode: this.activeMode,
            src: 'yanosik',
        };
        if (this.active.category === 'section_control') {
            if (this.active.speedLimitKmh > 0) out.speedLimitKmh = this.active.speedLimitKmh;
            if (this.active.sectionInProgress) out.sectionInProgress = true;
        }
        return out;
    }
}

function resolveYanosikDiagReason(diag, visionRec, modeWritten, modeAgeMs) {
    const d = diag || {};
    const rec = visionRec || {};
    if (rec.wazeEnabled) return 'blocked_by_waze';
    if (!rec.yanosikEnabled) return 'disabled_by_setting';
    if (modeWritten === 'off') return 'cockpit_disabled';
    if (modeWritten === 'yanosik' &&
        (d.readState === 'missing' || d.readState === 'not_read') &&
        typeof modeAgeMs === 'number' && modeAgeMs >= SERVICE_UNSUPPORTED_MS) {
        return 'service_unsupported';
    }
    if (!d.active && d.paused && d.pauseReason) return d.pauseReason;
    return d.reason || d.readState || 'unavailable';
}

function fmtDiagFlag(v) {
    return v === true ? '1' : (v === false ? '0' : '?');
}

function formatYanosikDiagRow(diag, visionRec, modeWritten, modeAgeMs, barShown, hudShown) {
    const d = diag || {};
    const reason = resolveYanosikDiagReason(d, visionRec, modeWritten, modeAgeMs);
    const modeTag = d.mode || modeWritten || 'off';
    const row1 = 'Yanosik ' + (d.readState || 'not_read') + ' (mode=' + modeTag + '): ' + reason;
    const framesTag = typeof d.captureFrames === 'number' ? (' frames=' + d.captureFrames) : '';
    const distTag = (typeof d.distM === 'number' && d.distM >= 0) ? (d.distM + 'm') : '--';
    const alertTag = (d.category || '--') + ' ' + distTag;
    const pauseTag = d.paused ? (' paused=' + (d.pauseReason || '1')) : '';
    const errTag = d.readError ? (' err=' + d.readError) : '';
    const hudTag = typeof hudShown === 'boolean' ? (' hud=' + (hudShown ? '1' : '0')) : '';
    const row2 = 'cap=' + (d.captureStatus || 'unreported') + framesTag +
        ' | cp=' + fmtDiagFlag(d.carplayVisible) +
        ' sess=' + fmtDiagFlag(d.carplaySession) +
        ' pop=' + fmtDiagFlag(d.popupVisible) +
        pauseTag +
        ' | alert=' + alertTag +
        ' | UI bar=' + (barShown ? '1' : '0') + hudTag + errTag;
    return { reason, row1, row2 };
}

module.exports = {
    YanosikTracker,
    reckonStep,
    quantizeYanosikStep,
    resolveYanosikDiagReason,
    formatYanosikDiagRow,
    DEFAULT_YANOSIK_ALERT_PATH,
    STALE_FILE_MS,
    STEP_INTERVAL_M,
    SECTION_RETRIGGER_WINDOW_M,
    UNMARKED_FAR_DIST_M,
    UNMARKED_FAR_TTL_MS,
    DIAG_LOG_REPEAT_MS,
    SERVICE_UNSUPPORTED_MS,
};
