'use strict';
/**
 * vision_settings.js - Mutual exclusion of the two center-screen vision readers in
 * `waze-on-cluster`: Waze Turn Cards / ETA (`wazeTurnEta`) and Yanosik alerts
 * (`yanosikAlerts`, iPhone / CarPlay). Only one reader may run at a time, so the
 * menu greys out the other toggle and a stored conflict is resolved in favor of Waze.
 *
 * The reconciled `visionMode` combined with the runtime gates (`effectiveVisionMode`: Cockpit+
 * switched off, CarPlay known not on the centre screen) is what Cockpit+ writes to the
 * vision-mode control file (`/dev/shm/cockpit-vision-mode`) read by the native extractor.
 * The file is a lease: Cockpit+ rewrites it at least every 2 s and `waze-on-cluster` treats a
 * file older than 10 s as `off`, so a crashed or stopped Cockpit+ never leaves the grabber on.
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining (?.) or nullish coalescing (??).
 */
/** Modes derived from the two toggles alone (reconcileVisionSettings().visionMode). */
const VISION_MODES = Object.freeze(['waze', 'yanosik', 'off']);
/**
 * Words the control file may hold. `yanosik_paused`: Yanosik selected, but Cockpit+ knows CarPlay
 * is not on the centre screen - no capture, the published alert stays as hidden, heartbeats go on.
 */
const CONTROL_MODES = Object.freeze(['waze', 'yanosik', 'yanosik_paused', 'off']);
/** Cockpit+ rewrites the control file at least this often while running, even if unchanged. */
const VISION_LEASE_REFRESH_MS = 2000;
/** waze-on-cluster treats an existing control file whose mtime is older than this as `off`. */
const VISION_LEASE_EXPIRY_MS = 10000;

function readSetting(settings, key) {
    if (settings == null) return undefined;
    if (typeof settings.get === 'function') return settings.get(key);
    return settings[key];
}

/**
 * Reconciles both toggles and derives the vision mode.
 *
 * `settings` is either a settings store with `get(key)` or a plain values object;
 * null/undefined is treated as empty. Defaults: `wazeTurnEta` on unless strictly
 * `false`, `yanosikAlerts` off unless strictly `true`.
 *
 * Returns:
 *   wazeEnabled / yanosikEnabled - effective toggles, never both true (Req 2.5: Waze wins)
 *   wazeLocked    - Waze toggle greyed out because Yanosik is on (Req 2.2)
 *   yanosikLocked - Yanosik toggle greyed out because Waze is on (Req 2.1)
 *   visionMode    - 'yanosik' | 'waze' | 'off' (Req 3.1-3.3)
 *   changed       - true when a stored `yanosikAlerts: true` was forced off; the caller
 *                   should persist `yanosikAlerts = false`
 */
function reconcileVisionSettings(settings) {
    const waze = readSetting(settings, 'wazeTurnEta') !== false;
    const yanRequested = readSetting(settings, 'yanosikAlerts') === true;
    const changed = waze && yanRequested;
    const yan = yanRequested && !changed;
    return {
        wazeEnabled: waze,
        yanosikEnabled: yan,
        wazeLocked: yan,
        yanosikLocked: waze,
        visionMode: yan ? 'yanosik' : (waze ? 'waze' : 'off'),
        changed,
    };
}

/**
 * Mode word for the control file: the reconciled toggles plus the runtime gates.
 *
 *   reconciled - reconcileVisionSettings() result (only `visionMode` is read; a missing or
 *                unknown value counts as 'off', so a bad input never starts a reader)
 *   gates      - optional { cockpitEnabled, wazeShown, carplayOnScreen, yanosikRelevant }. Each gate only
 *                acts when strictly `false`; `true`/undefined/null mean "on / unknown = no effect".
 *     cockpitEnabled  === false -> 'off' whatever the toggles say (Cockpit+ switched off)
 *     wazeShown       === false -> 'off' instead of 'waze' (nothing of Cockpit+ shows its readings)
 *     yanosikRelevant === false -> 'off' instead of a Yanosik mode (its alerts are shown nowhere)
 *     carplayOnScreen === false -> 'yanosik_paused' instead of 'yanosik' (CarPlay known not on
 *                                  the centre screen); never affects 'waze' (Waze has its own
 *                                  SOME/IP and frame gates in waze-on-cluster)
 *
 * main.js sets wazeShown and yanosikRelevant from SignalHub's demand flags. No car signal for
 * carplayOnScreen is wired today (none is documented for the MGU); the native reader gates on
 * the CarPlay stream and on frames without CarPlay UI.
 */
function effectiveVisionMode(reconciled, gates) {
    const g = gates || {};
    const base = reconciled && VISION_MODES.indexOf(reconciled.visionMode) >= 0 ? reconciled.visionMode : 'off';
    if (g.cockpitEnabled === false) return 'off';
    if (base === 'waze' && g.wazeShown === false) return 'off';
    if (base !== 'yanosik') return base;
    if (g.yanosikRelevant === false) return 'off';
    if (g.carplayOnScreen === false) return 'yanosik_paused';
    return 'yanosik';
}

/**
 * Resolves the vision-mode control file path: explicit option, then
 * `COCKPIT_VISION_MODE_PATH`, then `/dev/shm/cockpit-vision-mode` when `/dev/shm` exists,
 * else `/tmp/cockpit-vision-mode` (same scheme as `cockpit-native-zoom`).
 */
function defaultVisionModePath(fsMod) {
    const f = fsMod || require('fs');
    if (process.env.COCKPIT_VISION_MODE_PATH) return process.env.COCKPIT_VISION_MODE_PATH;
    let shm = false;
    try { shm = f.existsSync('/dev/shm'); } catch (e) { shm = false; }
    return shm ? '/dev/shm/cockpit-vision-mode' : '/tmp/cockpit-vision-mode';
}

/**
 * Writes the vision mode (one of CONTROL_MODES) to the control file read by `waze-on-cluster`
 * (Req 3.1-3.3). The write is atomic (temp file in the same directory + rename) and happens
 * when the value differs from the last successful write or when that write is at least
 * `leaseMs` (default 2000 ms) old: the file is a lease the native side lets expire after 10 s
 * without a rewrite. Calling `write()` on every 250 ms tick therefore touches the file about
 * once every 2 s. 'off' needs no lease (an expired file means the same) and is written once.
 * A failed write leaves the cached value unset, so the next call retries.
 * `opts.now` injects the clock (ms) for tests. Never throws.
 */
class VisionModeWriter {
    constructor(opts) {
        const o = opts || {};
        this.fs = o.fs || require('fs');
        this.log = o.log || null;
        this.path = o.path || defaultVisionModePath(this.fs);
        this.now = typeof o.now === 'function' ? o.now : Date.now;
        this.leaseMs = typeof o.leaseMs === 'number' && o.leaseMs >= 0 ? o.leaseMs : VISION_LEASE_REFRESH_MS;
        this._last = null;
        this._lastAt = -1;
        this._modeSinceMode = null;
        this._modeSinceAt = -1;
        this._logged = null;
        this._warned = Object.create(null);
    }

    _warnOnce(key, msg) {
        if (this._warned[key]) return;
        this._warned[key] = true;
        if (this.log && typeof this.log.warn === 'function') this.log.warn(msg);
    }

    /** Last value successfully written to the file, or null (never written / last write failed). */
    lastWritten() {
        return this._last;
    }

    /** Clock time (ms) of the last successful write, or -1. */
    lastWrittenAt() {
        return this._lastAt;
    }

    /** Elapsed ms since the current written mode was first entered (survives lease refreshes). */
    modeAgeMs(nowMs) {
        if (!this._modeSinceMode || this._modeSinceAt < 0) return 0;
        const now = typeof nowMs === 'number' ? nowMs : this.now();
        return now >= this._modeSinceAt ? (now - this._modeSinceAt) : 0;
    }

    /**
     * Returns true when the file holds `mode` after the call (written now, or already current
     * and the lease still fresh).
     */
    write(mode) {
        if (CONTROL_MODES.indexOf(mode) < 0) {
            this._warnOnce('mode:' + String(mode), 'vision: ignoring unknown vision mode ' + JSON.stringify(mode));
            return false;
        }
        if (mode === 'off' && this._last === 'off') return true;
        const now = this.now();
        // A clock that went backwards counts as an expired lease (rewrite rather than go stale).
        if (mode === this._last && this._lastAt >= 0 && now >= this._lastAt && now - this._lastAt < this.leaseMs) {
            return true;
        }
        if (!this.path) return false;
        const f = this.fs;
        const tmpPath = this.path + '.tmp-' + process.pid;
        try {
            f.writeFileSync(tmpPath, mode + '\n', 'utf8');
            try { f.chmodSync(tmpPath, 0o644); } catch (e) { /* windows / non-posix */ }
            f.renameSync(tmpPath, this.path);
        } catch (e) {
            this._last = null;
            try { f.unlinkSync(tmpPath); } catch (e2) { /* tmp never created */ }
            const why = (e && (e.code || e.message)) || String(e);
            this._warnOnce('err:' + why, 'vision: cannot write vision mode to ' + this.path + ': ' +
                ((e && e.message) || e) + ' (will retry)');
            return false;
        }
        this._last = mode;
        this._lastAt = now;
        if (mode !== this._modeSinceMode) {
            this._modeSinceMode = mode;
            this._modeSinceAt = now;
        }
        // Lease refreshes and retries after a failed write are silent; only a new value is logged.
        if (mode !== this._logged) {
            const prev = this._logged;
            this._logged = mode;
            if (this.log && typeof this.log.info === 'function') {
                this.log.info('vision: mode ' + (prev || '-') + ' -> ' + mode + ' (' + this.path + ')');
            }
        }
        return true;
    }
}

module.exports = {
    VISION_MODES,
    CONTROL_MODES,
    VISION_LEASE_REFRESH_MS,
    VISION_LEASE_EXPIRY_MS,
    reconcileVisionSettings,
    effectiveVisionMode,
    defaultVisionModePath,
    VisionModeWriter,
};
