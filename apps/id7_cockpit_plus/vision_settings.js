'use strict';
/**
 * vision_settings.js - Which parts of the native reader and the HUD run, derived from the settings.
 *
 * Cockpit+ writes two control files for `waze-on-cluster`:
 *   /dev/shm/cockpit-vision-mode  'waze' | 'off'   - read Waze's turn card from the centre screen
 *   /dev/shm/cockpit-hud-map      'allow' | 'off'  - draw the phone map on the head-up display
 * Both are leases: Cockpit+ rewrites them at least every 2 s, and `waze-on-cluster` ignores a file
 * older than 10 s, so a crashed or stopped Cockpit+ never leaves its last choice behind.
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining (?.) or nullish coalescing (??).
 */
/** Words the vision-mode control file may hold. */
const VISION_MODES = Object.freeze(['waze', 'off']);
/** HUD display modes in Cockpit+ -> HUD. */
const HUD_MODES = Object.freeze(['all', 'guidance_only', 'map_only', 'off']);
/** Words written to the HUD-map lease file read by waze-on-cluster ('allow' | 'off'). */
const HUD_MAP_MODES = Object.freeze(['allow', 'off']);
/** Cockpit+ rewrites lease control files at least this often while running, even if unchanged. */
const VISION_LEASE_REFRESH_MS = 2000;
/** waze-on-cluster treats an existing control file whose mtime is older than this as expired. */
const VISION_LEASE_EXPIRY_MS = 10000;

function readSetting(settings, key) {
    if (settings == null) return undefined;
    if (typeof settings.get === 'function') return settings.get(key);
    return settings[key];
}

/**
 * Mode word for the vision-mode control file. The Waze reader runs unless the Waze turn card
 * setting (`wazeTurnEta`) or Cockpit+ itself is switched off, the runtime has stopped, or nothing
 * on screen uses its readings (`wazeShown === false`, from SignalHub's demand flags).
 */
function resolveVisionMode(settings, opts) {
    if (opts && (opts.runtimeStopped || opts.wazeShown === false)) return 'off';
    if (readSetting(settings, 'enabled') === false) return 'off';
    return readSetting(settings, 'wazeTurnEta') === false ? 'off' : 'waze';
}

function normalizeHudMode(value) {
    const v = String(value || '');
    return HUD_MODES.indexOf(v) >= 0 ? v : 'all';
}

/**
 * Resolves effective HUD display permissions and external HUD map suppression (`hudMapControl`)
 * from settings (`enabled`, `displayTarget`, `hudMode`) so UI, signals, and renderer share one rule.
 */
function resolveHudModeState(settings, opts) {
    const o = opts || {};
    const runtimeStopped = Boolean(o.runtimeStopped);
    const cockpitEnabled = readSetting(settings, 'enabled') !== false;
    const targetPref = String(readSetting(settings, 'displayTarget') || 'both');
    const wantHudTarget = !runtimeStopped && cockpitEnabled && (targetPref === 'both' || targetPref === 'hud');
    const hudMode = normalizeHudMode(readSetting(settings, 'hudMode'));
    const hudActive = wantHudTarget && hudMode !== 'off';
    const allowGuidanceOnHud = hudActive && (hudMode === 'all' || hudMode === 'guidance_only');
    const allowTelemetryOnHud = hudActive && hudMode === 'all';
    const allowMapOnHud = hudActive && (hudMode === 'all' || hudMode === 'map_only');
    // When Cockpit+ itself is paused/stopped, fail open ('allow') so standalone Maps on cluster still works.
    // While Cockpit+ is active, disabling HUD (displayTarget='cluster') or selecting off/guidance_only
    // suppresses waze-on-cluster's HUD feed without overwriting its saved map.state.conf toggle.
    const hudMapControl = (runtimeStopped || !cockpitEnabled)
        ? 'allow'
        : ((targetPref === 'cluster' || !allowMapOnHud) ? 'off' : 'allow');
    return {
        cockpitEnabled,
        targetPref,
        wantHudTarget,
        hudMode,
        hudActive,
        allowGuidanceOnHud,
        allowTelemetryOnHud,
        allowMapOnHud,
        hudMapControl,
    };
}

function defaultShmControlPath(envName, fileName, fsMod) {
    const f = fsMod || require('fs');
    if (envName && process.env[envName]) return process.env[envName];
    let shm = false;
    try { shm = f.existsSync('/dev/shm'); } catch (e) { shm = false; }
    return (shm ? '/dev/shm/' : '/tmp/') + fileName;
}

/**
 * Resolves the vision-mode control file path: explicit option, then
 * `COCKPIT_VISION_MODE_PATH`, then `/dev/shm/cockpit-vision-mode` when `/dev/shm` exists,
 * else `/tmp/cockpit-vision-mode` (same scheme as `cockpit-native-zoom`).
 */
function defaultVisionModePath(fsMod) {
    return defaultShmControlPath('COCKPIT_VISION_MODE_PATH', 'cockpit-vision-mode', fsMod);
}

/**
 * Resolves the HUD-map suppression lease file path read by `waze-on-cluster`.
 */
function defaultHudMapModePath(fsMod) {
    return defaultShmControlPath('COCKPIT_HUD_MAP_PATH', 'cockpit-hud-map', fsMod);
}

/**
 * Atomic lease-file writer shared by vision-mode and HUD-map control writers.
 * Rewrites when the value changes or when `leaseMs` (default 2000 ms) has elapsed. Never throws.
 */
class LeaseFileWriter {
    constructor(opts) {
        const o = opts || {};
        this.fs = o.fs || require('fs');
        this.log = o.log || null;
        this.label = o.label || 'control';
        this.validModes = Array.isArray(o.validModes) ? o.validModes : VISION_MODES;
        // What the reader of the file assumes without a fresh one: needs no lease, so it is written once.
        this.restMode = o.restMode || 'off';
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
        if (this.validModes.indexOf(mode) < 0) {
            this._warnOnce('mode:' + String(mode), this.label + ': ignoring unknown mode ' + JSON.stringify(mode));
            return false;
        }
        if (mode === this.restMode && this._last === mode) return true;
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
            this._warnOnce('err:' + why, this.label + ': cannot write mode to ' + this.path + ': ' +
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
                this.log.info(this.label + ': mode ' + (prev || '-') + ' -> ' + mode + ' (' + this.path + ')');
            }
        }
        return true;
    }
}

class VisionModeWriter extends LeaseFileWriter {
    constructor(opts) {
        const o = opts || {};
        super(Object.assign({}, o, {
            label: 'vision',
            validModes: VISION_MODES,
            path: o.path || defaultVisionModePath(o.fs),
        }));
    }
}

class HudMapModeWriter extends LeaseFileWriter {
    constructor(opts) {
        const o = opts || {};
        super(Object.assign({}, o, {
            label: 'hud_map',
            validModes: HUD_MAP_MODES,
            restMode: 'allow',
            path: o.path || defaultHudMapModePath(o.fs),
        }));
    }
}

module.exports = {
    VISION_MODES,
    HUD_MODES,
    HUD_MAP_MODES,
    VISION_LEASE_REFRESH_MS,
    VISION_LEASE_EXPIRY_MS,
    resolveVisionMode,
    normalizeHudMode,
    resolveHudModeState,
    defaultVisionModePath,
    defaultHudMapModePath,
    LeaseFileWriter,
    VisionModeWriter,
    HudMapModeWriter,
};
