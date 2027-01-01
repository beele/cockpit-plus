'use strict';
/**
 * main.js - Cluster+ entry point for BMW iDrive 7 (MGU OAP).
 *
 * Uses BMW's native full-screen-width RHMI list (`LT_State_Wide`):
 *   - MAIN: native switches, dropdowns, live status summary, and a button to open Diagnostics.
 *   - DIAG: native full-width Live Telemetry & Diagnostics view to inspect live sensors & UDS reads.
 *
 * Strict Node 8.16.2 (ES2017): no optional chaining, no ??, no dependencies.
 */

const fs = require('fs');
const mgu = require('./kit/mgu');
const fontsMod = require('./kit/fonts');
const { tm, setLanguage } = require('./kit/i18n');
const { installStockBmwFonts, warmupCjkAsync, getFontStatus, trimGlyphCache } = require('./bmw_font');
const { DriverProfileStore, migrateLaneSettings } = require('./driver_profile');
const { DiagRecorder } = require('./diag_recorder');
const { SignalHub, clusterPauseMode } = require('./signals');
const { EfficiencyTracker } = require('./efficiency');
const { VehicleProfile } = require('./vehicle_profile');
const { OverlayRenderer } = require('./overlay_renderer');
const { formatTemp, formatSpeed } = require('./units');
const { resolveVisionMode, resolveHudModeState, VisionModeWriter, HudMapModeWriter } = require('./vision_settings');

function asciiOnly(str) {
    return tm(String(str == null ? '' : str)).replace(/[\x00-\x1f\x7f]/g, '');
}

// The setting controls the app menu and the cluster/HUD texts together.
// English is the default when the setting is absent or contains a legacy value.
function requestedUiLanguage(value) {
    const language = String(value || '').toLowerCase();
    return language === 'pl' ? 'pl' : 'en';
}

// Why nothing is drawn (renderer.drawBlock): what it is, and what to do about it.
const DRAW_BLOCK_TEXT = {
    blocked: ['Nothing shown: cluster-render blocked Cockpit+',
        'The cluster display dropped out twice while Cockpit+ drew. Switch the car off for 3 minutes'],
    waiting: ['Nothing shown: cluster-render has not answered yet',
        'After a dropout, apps come back one at a time. This takes about a minute'],
    offline: ['Nothing shown: cluster-render is not running',
        'It should restart by itself. If not, save the logs in Maps on cluster'],
    unavailable: ['Nothing shown: the cluster display does not answer',
        'If this stays, save the logs in Maps on cluster before restarting'],
};

function yieldReasonName(value) {
    const names = {
        phone_call: tm('phone call'), waze_hud: tm('Waze HUD'), route: tm('route'),
        minimap: tm('mini-map'), lanes: tm('lane guidance'), bmw_nav_fallback: tm('BMW navigation'),
    };
    return names[value] || '';
}

function vehicleModeName(value) {
    const names = { gas_warm: tm('Petrol'), gas_cold: tm('Cold engine'), ev_drive: tm('Electric'), ev_regen: tm('Regen') };
    return names[value] || tm('Live');
}

// The head unit reports its own memory pressure: free the caches that can be rebuilt.
function normalizeMemoryLevel(raw) {
    if (raw === undefined || raw === null) return 'normal';
    let val = raw;
    if (val && typeof val === 'object') {
        val = val.memory !== undefined ? val.memory
            : (val.memoryLevel !== undefined ? val.memoryLevel
                : (val.level !== undefined ? val.level : val.value));
    }
    if (val && typeof val === 'object') {
        val = val.name !== undefined ? val.name : val.value;
    }
    if (typeof val === 'number' && isFinite(val)) {
        if (val >= 2) return 'out';
        if (val === 1) return 'low';
        return 'normal';
    }
    const s = String(val || '').trim().toUpperCase();
    if (/MEMORY_OUT|CRITICAL|OOM|^OUT$/.test(s)) return 'out';
    if (/MEMORY_LOW|WARNING|^LOW$/.test(s)) return 'low';
    return 'normal';
}

function bindMemoryLevelListener(bg, deps) {
    const log = (deps && deps.log) || { warn() {} };
    const renderer = deps && deps.renderer;
    const hub = deps && deps.hub;
    const diagRecorder = deps && deps.diagRecorder;
    let lastMemLowAt = 0;
    let lastMemOutAt = 0;
    let lastMemShedAt = 0;
    let memCleanedUp = false;
    let memSub = undefined;
    let memEventObj = null;
    let memProxyBound = null;

    const releaseMemSub = (evObj, sub) => {
        if (sub === undefined || sub === null) return;
        if (typeof sub === 'object') {
            const fn = typeof sub.unsubscribe === 'function' ? 'unsubscribe'
                : typeof sub.shutdown === 'function' ? 'shutdown'
                : typeof sub.stop === 'function' ? 'stop'
                : typeof sub.close === 'function' ? 'close'
                : null;
            if (!fn) return;
            try { Promise.resolve(sub[fn]()).catch(() => {}); } catch (e) { /* non-fatal */ }
            return;
        }
        if (evObj && typeof evObj.unsubscribe === 'function') {
            try { Promise.resolve(evObj.unsubscribe(sub)).catch(() => {}); } catch (e) { /* non-fatal */ }
        }
    };

    const onMemoryLevelChanged = (rawLevel) => {
        if (memCleanedUp) return;
        const lvl = normalizeMemoryLevel(rawLevel);
        if (lvl === 'normal') return;
        const now = Date.now();
        if (lvl === 'low') {
            if (lastMemLowAt > 0 && now >= lastMemLowAt && now - lastMemLowAt < 10000) return;
            lastMemLowAt = now;
        } else {
            if (lastMemOutAt > 0 && now >= lastMemOutAt && now - lastMemOutAt < 10000) return;
            lastMemOutAt = now;
        }
        try {
            let clearedLayers = 0;
            let evictedCovers = 0;
            let trimmedGlyphs = 0;
            if (!(lastMemShedAt > 0 && now >= lastMemShedAt && now - lastMemShedAt < 10000)) {
                lastMemShedAt = now;
                clearedLayers = (renderer && typeof renderer.shedInactiveCaches === 'function') ? renderer.shedInactiveCaches() : 0;
                evictedCovers = (hub && hub.mediaTracker && typeof hub.mediaTracker.shedInactiveCaches === 'function')
                    ? hub.mediaTracker.shedInactiveCaches() : 0;
                trimmedGlyphs = typeof trimGlyphCache === 'function' ? trimGlyphCache() : 0;
            }
            const mem = process.memoryUsage();
            const rssMB = Math.round(mem.rss / 1048576);
            const heapMB = Math.round(mem.heapUsed / 1048576);
            const extMB = Math.round((mem.external || 0) / 1048576);
            log.warn('memoryLevelChanged=' + lvl + ' rss=' + rssMB + 'MB heap=' + heapMB + 'MB ext=' + extMB +
                'MB shedLayers=' + clearedLayers + ' shedCovers=' + evictedCovers + ' trimmedGlyphs=' + trimmedGlyphs);
            if (diagRecorder && diagRecorder.active) {
                diagRecorder.recordEvent('mem_pressure', {
                    level: lvl,
                    rssMB,
                    heapMB,
                    externalMB: extMB,
                    shedLayers: clearedLayers,
                    shedCovers: evictedCovers,
                }, now);
                if (lvl === 'out') diagRecorder.flush(now);
            }
        } catch (e) { /* non-fatal */ }
    };

    const ocl = bg && bg.app && (bg.app._oapControllerListener || bg.app.oapControllerListener);
    const memProxy = (ocl && ocl.oapControllerSomeipProxy) ||
        (bg && bg.app && (bg.app.oapControllerSomeipProxy || bg.app._oapControllerSomeipProxy));
    if (memProxy && memProxy.memoryLevelChanged && typeof memProxy.memoryLevelChanged.subscribe === 'function') {
        const boundEventObj = memProxy.memoryLevelChanged;
        memEventObj = boundEventObj;
        try {
            Promise.resolve(boundEventObj.subscribe(onMemoryLevelChanged)).then((sub) => {
                if (memCleanedUp) {
                    releaseMemSub(boundEventObj, sub);
                } else {
                    memSub = sub;
                }
            }).catch((e) => { log.warn('memoryLevelChanged subscribe: ' + (e && e.message || e)); });
        } catch (e) { log.warn('memoryLevelChanged subscribe: ' + (e && e.message || e)); }
    } else if (memProxy && typeof memProxy.on === 'function') {
        memProxyBound = memProxy;
        memProxy.on('memoryLevelChanged', onMemoryLevelChanged);
    } else if (bg && bg.app && typeof bg.app.on === 'function') {
        memProxyBound = bg.app;
        bg.app.on('memoryLevelChanged', onMemoryLevelChanged);
    }

    return {
        cleanup() {
            memCleanedUp = true;
            const subToRelease = memSub;
            const evToRelease = memEventObj;
            memSub = undefined;
            memEventObj = null;
            if (subToRelease !== undefined && subToRelease !== null) {
                releaseMemSub(evToRelease, subToRelease);
            }
            if (memProxyBound && typeof memProxyBound.removeListener === 'function') {
                memProxyBound.removeListener('memoryLevelChanged', onMemoryLevelChanged);
                memProxyBound = null;
            }
        },
    };
}

function fmtTempAscii(tempC, units) {
    return asciiOnly(formatTemp(tempC, units).text);
}

function buildPreviewTpms(liveTpms, overrideCorner, overrideVal) {
    const base = {
        FL: { pressureBar: 2.41, targetBar: 2.41, tempC: 24 },
        FR: { pressureBar: 2.41, targetBar: 2.41, tempC: 24 },
        RL: { pressureBar: 2.62, targetBar: 2.62, tempC: 23 },
        RR: { pressureBar: 2.62, targetBar: 2.62, tempC: 23 },
    };
    const src = liveTpms && typeof liveTpms === 'object' ? liveTpms : {};
    ['FL', 'FR', 'RL', 'RR'].forEach((k) => {
        if (src[k] && typeof src[k].pressureBar === 'number') {
            base[k] = Object.assign({}, base[k], src[k]);
        }
    });
    if (overrideCorner && base[overrideCorner]) {
        base[overrideCorner] = Object.assign({}, base[overrideCorner], overrideVal);
    }
    return base;
}

function buildPreviewAlertByKey(key, units, seq, liveTpms) {
    const isBar = units && units.pressUnit === 'bar';
    const isF = units && units.tempUnit === 'F';
    if (key === 'tpms_low') {
        return {
            id: 'tpms', severity: 'amber', corner: 'FL', seq,
            label: isBar ? 'FL 1.9b' : 'FL 28psi',
            hudText: 'Tire Pressure Low',
            title: 'TIRE PRESSURE LOW',
            heroVal: isBar ? '1.9 bar' : '28 psi',
            detail: isBar ? 'Front Left: 1.9 bar (Target 2.4 bar)' : 'Front Left: 28 psi (Target 35 psi)',
            advice: 'Inflate tire when safe',
            previewTpms: buildPreviewTpms(liveTpms, 'FL', { pressureBar: 1.93, targetBar: 2.41 }),
            desc: 'TPMS Low Pressure (Amber)',
        };
    }
    if (key === 'tpms_crit') {
        return {
            id: 'tpms', severity: 'red', corner: 'FL', seq,
            label: isBar ? 'FL 1.4b' : 'FL 21psi',
            hudText: 'Tire Pressure Critical',
            title: 'TIRE FLAT - CRITICAL',
            heroVal: isBar ? '1.4 bar' : '21 psi',
            detail: isBar ? 'Front Left: 1.4 bar (Target 2.4 bar)' : 'Front Left: 21 psi (Target 35 psi)',
            advice: 'Stop safely & inspect tire',
            previewTpms: buildPreviewTpms(liveTpms, 'FL', { pressureBar: 1.44, targetBar: 2.41 }),
            desc: 'TPMS Critical Flat (Red)',
        };
    }
    if (key === 'tpms_hot') {
        return {
            id: 'tpms_temp', severity: 'amber', corner: 'FR', seq,
            label: isF ? 'FR 187\u00B0F' : 'FR 86\u00B0C',
            hudText: 'Tire Temp High',
            title: 'TIRE TEMP HIGH',
            heroVal: isF ? '187\u00B0F' : '86\u00B0C',
            detail: isF ? 'Front Right: 187\u00B0F (Limit 185\u00B0F)' : 'Front Right: 86\u00B0C (Limit 85\u00B0C)',
            advice: 'Reduce speed & let tire cool',
            previewTpms: buildPreviewTpms(liveTpms, 'FR', { tempC: 86 }),
            desc: 'TPMS Hot Tire (Amber)',
        };
    }
    if (key === 'gbx_warn') {
        return {
            id: 'gbox', severity: 'amber', seq,
            label: isF ? 'GBX 226\u00B0F' : 'GBX 108\u00B0C',
            hudText: 'Gearbox Hot',
            title: 'GEARBOX OIL HOT',
            heroVal: isF ? '226\u00B0F' : '108\u00B0C',
            detail: isF ? 'Transmission oil > 221\u00B0F' : 'Transmission oil > 105\u00B0C',
            advice: 'Reduce load & allow cooling',
            desc: 'Gearbox Hot (Amber)',
        };
    }
    if (key === 'gbx_crit') {
        return {
            id: 'gbox', severity: 'red', seq,
            label: isF ? 'GBX 244\u00B0F' : 'GBX 118\u00B0C',
            hudText: 'Gearbox Critical',
            title: 'GEARBOX TEMP CRITICAL',
            heroVal: isF ? '244\u00B0F' : '118\u00B0C',
            detail: isF ? 'Transmission oil > 239\u00B0F' : 'Transmission oil > 115\u00B0C',
            advice: 'Pull over safely & cool down',
            desc: 'Gearbox Critical (Red)',
        };
    }
    if (key === 'soc12') {
        return {
            id: 'soc12', severity: 'amber', seq,
            label: '12V 52%',
            hudText: '12V Battery Low',
            title: '12V BATTERY LOW',
            heroVal: '52%',
            detail: '12V Aux State of Charge < 55%',
            advice: 'Drive or charge to replenish 12V',
            desc: '12V Battery Low % (Amber)',
        };
    }
    if (key === 'v12') {
        return {
            id: 'v12', severity: 'red', seq,
            label: '12V 11.5V',
            hudText: '12V Battery Critical',
            title: '12V VOLTAGE CRITICAL',
            heroVal: '11.5 V',
            detail: '12V Aux Voltage < 11.7 V',
            advice: 'Check charging system / battery',
            desc: '12V Battery Critical V (Red)',
        };
    }
    return null;
}

const REMOVED_SETTINGS = ['clusterProfile', 'yanosikAlerts', 'hudYanosik', 'yanosikBarNudgeX', 'yanosikBarNudgeY', 'hudYanosikNudgeX', 'hudYanosikNudgeY'];

function createBackgroundRuntime(bg) {
    const { settings, log, dataDir } = bg;
    setLanguage(requestedUiLanguage(settings.get('uiLanguage')));
    installStockBmwFonts(fontsMod, { cacheDir: dataDir, log });

    if (migrateLaneSettings(settings.values)) {
        settings.set('hudShowLanes', settings.values.hudShowLanes !== false);
    }

    // Clear saved values of settings that no longer exist
    const staleKeys = REMOVED_SETTINGS.filter((k) => settings.values && settings.values[k] !== undefined);
    if (/yanosik/.test(settings.get('posTarget'))) settings.set('posTarget', 'turn_card');
    if (staleKeys.length) {
        staleKeys.forEach((k) => { delete settings.values[k]; });
        if (settings.file) {
            try { fs.writeFileSync(settings.file, JSON.stringify(settings.values, null, 1)); } catch (e) { /* read-only */ }
        }
    }

    // Migrate legacy v0.6/v0.7.0 rightWidgetMode dropdown into widgetMedia + widgetTrip checkboxes once
    if (settings.values && settings.values.rightWidgetMode !== undefined) {
        const leg = settings.values.rightWidgetMode;
        delete settings.values.rightWidgetMode;
        if (leg === 'media') {
            settings.set('widgetMedia', true);
            settings.set('widgetTrip', false);
        } else if (leg === 'trip') {
            settings.set('widgetMedia', false);
            settings.set('widgetTrip', true);
        } else if (leg === 'off') {
            settings.set('widgetMedia', false);
            settings.set('widgetTrip', false);
        } else {
            settings.set('widgetMedia', true);
            settings.set('widgetTrip', true);
        }
    }

    // Tells waze-on-cluster whether to read Waze's turn card from the screen, and whether to draw
    // the phone map on the head-up display. Both files are leases: write() rewrites them when the
    // value changes and at least every 2 s (the 250 ms tick calls it), and the native side ignores
    // a file older than 10 s (Cockpit+ stopped or crashed). A failed write is retried on the next tick.
    const visionModeWriter = new VisionModeWriter({ log });
    const hudMapModeWriter = new HudMapModeWriter({ log });
    let runtimeStopped = false; // after cleanup() the file stays 'off' (no late tick revives the reader)
    const currentVisionMode = () => resolveVisionMode(settings, { runtimeStopped, wazeShown: hub.demand().waze });
    const currentHudMapMode = () => resolveHudModeState(settings, { runtimeStopped }).hudMapControl;

    const hub = new SignalHub(bg);
    const effTracker = new EfficiencyTracker();
    const profileEval = new VehicleProfile();
    const renderer = new OverlayRenderer({ log, dataDir });
    const diagRecorder = new DiagRecorder({
        log,
        dataDir,
        appVersion: (bg && bg.spec && bg.spec.version) || '',
        getIpcDiag: () => renderer.getIpcDiag(),
        getMediaDiag: () => {
            const mt = hub && hub.mediaTracker;
            if (!mt) return null;
            return Object.assign({}, mt.coverDecodeStats || {}, {
                queryStats: mt.coverQueryStats ? Object.assign({}, mt.coverQueryStats) : undefined,
                trackGenReasons: mt.trackGenReasons ? Object.assign({}, mt.trackGenReasons) : undefined,
            });
        },
    });
    const memListener = bindMemoryLevelListener(bg, { log, renderer, hub, diagRecorder });
    let shutdownFlushed = false;
    const flushOnShutdown = () => {
        if (shutdownFlushed) return;
        shutdownFlushed = true;
        try {
            diagRecorder.recordShutdownSnapshot(renderer.lastSummary, hub && hub.mediaTracker, Date.now());
        } catch (e) { /* non-fatal */ }
    };
    if (bg && bg.app && typeof bg.app.on === 'function') {
        bg.app.on('shutdown', flushOnShutdown);
    }
    let onProfileApplied = null;
    const driverProfiles = new DriverProfileStore({
        settings,
        dataDir,
        log,
        onApplied: (st) => {
            setLanguage(requestedUiLanguage(settings.get('uiLanguage')));
            state.syncDiagDemand();
            state.tick(Date.now(), true);
            if (typeof onProfileApplied === 'function') onProfileApplied(st);
        },
    });
    if (bg && bg.signals) driverProfiles.attach(bg.signals, log);
    let prevEnabled = settings.get('enabled') !== false;

    const visiblePages = Object.create(null);
    const state = {
        hub,
        effTracker,
        profileEval,
        renderer,
        driverProfiles,
        diagRecorder,
        setOnProfileApplied(fn) { onProfileApplied = fn; },
        setPageVisible(name, shown) { visiblePages[String(name || '')] = Boolean(shown); },
        studioDiagVisible: false,
        studioEditing: false,
        lastModel: null,
        syncDiagDemand() {
            hub.syncDemand(settings.values, { diagVisible: Boolean(state.diagVisible || state.studioDiagVisible) });
            if (typeof rescheduleTick === 'function') rescheduleTick();
        },
        writeControlFiles() {
            visionModeWriter.write(currentVisionMode());
            hudMapModeWriter.write(currentHudMapMode());
        },
        // vision-mode control file writer; lastWritten()/path for diagnostics
        visionModeWriter,
        // HUD-map lease writer (allow | off for waze-on-cluster's HUD feed)
        hudMapModeWriter,
        diagVisible: false,
        layoutPosVisible: false,
        alertPreviewKey: null,
        alertPreviewSeq: 0,
        alertPreviewUntilMs: 0,
        onUiTick: null,
        setAlertPreview(key, nowMs) {
            const now = typeof nowMs === 'number' ? nowMs : Date.now();
            if (!key) {
                state.alertPreviewKey = null;
                state.alertPreviewUntilMs = 0;
                return false;
            }
            state.alertPreviewKey = key;
            state.alertPreviewSeq = (state.alertPreviewSeq + 1) % 1000000;
            state.alertPreviewUntilMs = now + 30000;
            return true;
        },
        computeModel(nowMs) {
            const now = typeof nowMs === 'number' ? nowMs : Date.now();
            const telemetry = hub.snapshot(now);
            const units = hub.resolvedUnits();
            const profile = profileEval.evaluate(telemetry, settings.values, units, now);
            const sleeping = Boolean(telemetry.carLocked || telemetry.huPowerOff);
            const efficiency = effTracker.update({
                speedKmh: telemetry.speedKmh,
                rpm: telemetry.rpm,
                rpmValid: Boolean(telemetry.rpmValid),
                engineStateValid: Boolean(telemetry.engineStateValid),
                engineOn: profile.engineOn,
                hvKw: telemetry.hvKw,
                dmeFuelLh: telemetry.dmeFuelLh,
                injVolumeRaw: telemetry.injVolumeRaw,
                bcFuelLPer100km: telemetry.bcFuelLPer100km,
                chargingActive: Boolean(telemetry.charging && telemetry.charging.active),
                sleeping,
                isConfirmedBev: Boolean(profile.effectiveType === 'bev' && profile.vehicleConfirmed && !profile.confirmedIce),
                tripDistKm: telemetry.tripDistKm,
                bcResetOption: telemetry.bcResetOption || null,
                tripDistSource: telemetry.tripDistSource || null,
                vehicleType: profile.vehicleType,
            }, now);
            let previewAlert = null;
            let alertPreviewRemSec = 0;
            if (state.alertPreviewKey && state.alertPreviewUntilMs > now) {
                previewAlert = buildPreviewAlertByKey(state.alertPreviewKey, units, state.alertPreviewSeq, telemetry.tpms);
                alertPreviewRemSec = Math.ceil((state.alertPreviewUntilMs - now) / 1000);
            } else if (state.alertPreviewUntilMs > 0) {
                state.alertPreviewKey = null;
                state.alertPreviewUntilMs = 0;
            }
            hub.mediaTracker.setVehicleSleeping(sleeping);
            if (sleeping) {
                if (diagRecorder.active) diagRecorder.stop('vehicle_sleep', now);
                const expSt = diagRecorder.getStatus(now).exportState;
                if (expSt && (expSt.active || expSt.busy)) diagRecorder.stopExportServer();
            }
            return {
                telemetry,
                units,
                profile,
                efficiency,
                layoutTarget: ((state.layoutPosVisible || (visiblePages.STUDIO && state.studioEditing)) &&
                    !sleeping && settings.get('enabled') !== false) ? settings.get('posTarget') : null,
                previewAlert,
                alertPreviewRemSec,
            };
        },
        tick(nowMs, forceUi) {
            const now = typeof nowMs === 'number' ? nowMs : Date.now();
            // before render (which may throw): refresh lease files every 2 s, retry failed writes
            state.writeControlFiles();
            const model = state.computeModel(now);
            state.lastModel = model;
            if (state.updateStudio) state.updateStudio(model);
            const huOff = Boolean(model.telemetry && model.telemetry.huPowerOff);
            if (huOff) {
                if (!state._huPowerOffSent) {
                    state._huPowerOffSent = true;
                    renderer.render(model, Object.assign({}, settings.values, { enabled: false }), now);
                }
                syncLaneAnimTimer(false);
                syncMediaMarqueeTimer(false);
                return model;
            }
            state._huPowerOffSent = false;
            renderer.render(model, settings.values, now);
            try { diagRecorder.tick(model, renderer.lastSummary, now); } catch (e) { /* non-fatal */ }
            // The lane promotion is drawn by the HUD's own navigation only.
            const animating = Boolean(model.telemetry && model.telemetry.hudNav && model.telemetry.hudNav.laneAnimating &&
                renderer.lastSummary && renderer.lastSummary.showOwnHudNav);
            syncLaneAnimTimer(animating);
            syncMediaMarqueeTimer(Boolean(renderer.mediaMarqueeActive));
            if (typeof state.onUiTick === 'function') {
                state.onUiTick(model, now, Boolean(forceUi));
            }
            return model;
        },
        cleanup() {
            if (tickTimer) {
                clearTimeout(tickTimer);
                tickTimer = null;
            }
            clearTimeout(cjkWarmupTimer);
            // best effort: stop the Waze reader now instead of waiting for the 10 s lease,
            // and let Maps on cluster draw its own HUD map again when Cockpit+ exits.
            runtimeStopped = true;
            visionModeWriter.write('off');
            hudMapModeWriter.write('allow');
            if (speedFastTimer) {
                clearTimeout(speedFastTimer);
                speedFastTimer = null;
            }
            if (mediaFastTimer) {
                clearTimeout(mediaFastTimer);
                mediaFastTimer = null;
            }
            if (callRecoverTimer) {
                clearTimeout(callRecoverTimer);
                callRecoverTimer = null;
            }
            if (trimGcTimer) {
                clearTimeout(trimGcTimer);
                trimGcTimer = null;
            }
            syncLaneAnimTimer(false);
            syncMediaMarqueeTimer(false);
            flushOnShutdown();
            if (bg && bg.app && typeof bg.app.removeListener === 'function') {
                bg.app.removeListener('shutdown', flushOnShutdown);
            }
            memListener.cleanup();
            diagRecorder.shutdown();
            driverProfiles.stop();
            hub.stop();
            renderer.close();
        },
    };

    let laneAnimTimer = null;
    function syncLaneAnimTimer(active) {
        if (active && !laneAnimTimer) {
            laneAnimTimer = setInterval(() => {
                try {
                    const now = Date.now();
                    if (hub.navTracker && typeof renderer.renderHudNavFast === 'function') {
                        const navSnap = hub.navTracker.snapshot(now);
                        const stillAnim = Boolean(navSnap && navSnap.laneAnimating);
                        if (renderer.renderHudNavFast(navSnap, settings.values, now)) {
                            if (!stillAnim) syncLaneAnimTimer(false);
                            return;
                        }
                    }
                    state.tick(now, false);
                } catch (e) { log.warn('anim tick: ' + (e.message || e)); }
            }, 50);
            if (laneAnimTimer && typeof laneAnimTimer.unref === 'function') laneAnimTimer.unref();
        } else if (!active && laneAnimTimer) {
            clearInterval(laneAnimTimer);
            laneAnimTimer = null;
        }
    }

    let lastTrimGcMs = 0;
    let trimGcTimer = null;
    function maybeTrimMemory(nowMs) {
        if (typeof global.gc !== 'function') return;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (trimGcTimer || (now - lastTrimGcMs) < 30000) return;
        trimGcTimer = setTimeout(() => {
            trimGcTimer = null;
            try {
                if (process.memoryUsage().rss >= 150 * 1048576) {
                    lastTrimGcMs = Date.now();
                    global.gc();
                }
            } catch (e) { /* ignore */ }
        }, 150);
        if (trimGcTimer && typeof trimGcTimer.unref === 'function') trimGcTimer.unref();
    }

    let mediaMarqueeTimer = null;
    function syncMediaMarqueeTimer(active) {
        if (active && !mediaMarqueeTimer) {
            mediaMarqueeTimer = setInterval(() => {
                try { flushMediaFast(); } catch (e) { log.warn('marquee tick: ' + (e.message || e)); }
            }, 66);
            if (mediaMarqueeTimer && typeof mediaMarqueeTimer.unref === 'function') mediaMarqueeTimer.unref();
        } else if (!active && mediaMarqueeTimer) {
            clearInterval(mediaMarqueeTimer);
            mediaMarqueeTimer = null;
        }
    }

    let lastSpeedFastAt = 0;
    let speedFastTimer = null;
    let pendingSpeedKmh = null;
    const flushSpeedFast = () => {
        speedFastTimer = null;
        if (pendingSpeedKmh === null) return;
        const spd = pendingSpeedKmh;
        pendingSpeedKmh = null;
        lastSpeedFastAt = Date.now();
        try {
            if (settings.get('enabled') !== false && typeof renderer.renderSpeedFast === 'function') {
                renderer.renderSpeedFast(spd, hub.resolvedUnits(), settings.values, lastSpeedFastAt);
            }
        } catch (e) { log.warn('speed fast: ' + (e.message || e)); }
    };
    hub.onSpeedChange = (val, nowMs) => {
        // Only the digital speed overlay takes the fast path; while it is not shown, nothing is scheduled
        // (the next tick that shows it starts from the current speed).
        const spCtx = renderer._lastSpeedCtx;
        if (!spCtx || !spCtx.show) {
            pendingSpeedKmh = null;
            return;
        }
        pendingSpeedKmh = val;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const elapsed = now - lastSpeedFastAt;
        if (elapsed >= 33 && !speedFastTimer) {
            flushSpeedFast();
        } else if (!speedFastTimer) {
            speedFastTimer = setTimeout(flushSpeedFast, Math.max(5, 33 - elapsed));
            if (speedFastTimer && typeof speedFastTimer.unref === 'function') speedFastTimer.unref();
        }
    };

    let mediaFastTimer = null;
    let lastTrimCoverRev = null;
    const flushMediaFast = () => {
        mediaFastTimer = null;
        const now = Date.now();
        try {
            if (settings.get('enabled') === false) return;
            if (hub.mediaTracker && typeof renderer.renderMediaFast === 'function') {
                const snap = hub.mediaTracker.snapshot(now, Boolean(settings.get('demoMode')));
                if (snap && snap.coverRev !== undefined && snap.coverRev !== null && snap.coverRev !== lastTrimCoverRev) {
                    const hadPrev = lastTrimCoverRev !== null;
                    lastTrimCoverRev = snap.coverRev;
                    if (hadPrev) maybeTrimMemory(now);
                }
                const handled = renderer.renderMediaFast(snap, settings.values, now);
                syncMediaMarqueeTimer(Boolean(renderer.mediaMarqueeActive));
                if (!handled && renderer._lastMediaCtx && renderer._lastMediaCtx.panelAllowed &&
                    renderer._lastMediaCtx.page === 'media') {
                    return;
                }
            }
        } catch (e) { log.warn('media fast: ' + (e.message || e)); }
    };

    let callRecoverTimer = null;
    // The drive mode can change between two ticks: free the cluster for BMW's Sport dials at once
    hub.onDriveModeChange = (live) => {
        if (settings.get('enabled') === false || live.carLocked || live.huPowerOff) return;
        if (!clusterPauseMode(live, settings.values) && !renderer._clusterPaused) return;
        try { state.tick(Date.now(), false); } catch (e) { log.warn('drive mode tick: ' + (e.message || e)); }
    };
    hub.onCallStateChange = (st, prev) => {
        if (callRecoverTimer) {
            clearTimeout(callRecoverTimer);
            callRecoverTimer = null;
        }
        try { state.tick(Date.now(), false); } catch (e) { log.warn('call tick: ' + (e.message || e)); }
        if (st === 0 && prev > 0) {
            callRecoverTimer = setTimeout(() => {
                callRecoverTimer = null;
                try { state.tick(Date.now(), false); } catch (e) { log.warn('call recover tick: ' + (e.message || e)); }
            }, 2100);
            if (callRecoverTimer && typeof callRecoverTimer.unref === 'function') callRecoverTimer.unref();
        }
    };
    hub.start();
    if (hub.mediaTracker) {
        hub.mediaTracker.onBcClick = () => {
            const now = Date.now();
            try {
                if (settings.get('enabled') !== false &&
                    typeof renderer.renderRightWidgetFast === 'function' &&
                    renderer.renderRightWidgetFast(hub.mediaTracker.snapshot(now, Boolean(settings.get('demoMode'))), settings.values, now)) {
                    syncMediaMarqueeTimer(Boolean(renderer.mediaMarqueeActive));
                    return;
                }
                state.tick(now, false);
            } catch (e) { log.warn('bc tick: ' + (e.message || e)); }
        };
        hub.mediaTracker.onMediaChange = () => {
            if (!mediaFastTimer) {
                mediaFastTimer = setTimeout(flushMediaFast, 25);
                if (mediaFastTimer && typeof mediaFastTimer.unref === 'function') mediaFastTimer.unref();
            }
        };
    }
    renderer.onHostStateChange = () => {
        try { state.tick(Date.now(), false); } catch (e) { log.warn('host tick: ' + (e.message || e)); }
    };
    renderer.connect();
    hub.syncDemand(settings.values, { diagVisible: false });
    state.writeControlFiles();

    // Song titles can hold Chinese, Japanese or Korean: only the Media card needs those glyphs.
    let cjkWarmupTimer = null;
    let cjkWarmed = false;
    const syncCjkWarmup = () => {
        if (cjkWarmed || !hub.demand().media) return;
        cjkWarmed = true;
        cjkWarmupTimer = setTimeout(() => {
            try { warmupCjkAsync(log); } catch (e) { /* non-fatal */ }
        }, 800);
        if (cjkWarmupTimer && typeof cjkWarmupTimer.unref === 'function') cjkWarmupTimer.unref();
    };
    syncCjkWarmup();

    const tickIntervalMs = () => {
        if (settings.get('enabled') === false) return 1000;
        const d = hub.demand() || {};
        const fastDemand = Boolean(d.nav || d.media || d.consumption || d.gapAhead || d.brakeUds || d.hvPowerUds || d.fuelUds);
        if (fastDemand || state.diagVisible || state.studioDiagVisible || state.layoutPosVisible ||
            state.studioEditing || state.alertPreviewKey || visiblePages.STUDIO ||
            (diagRecorder && diagRecorder.active)) {
            return 250;
        }
        const lm = state.lastModel;
        if (lm && lm.telemetry && (lm.telemetry.demo || (lm.telemetry.charging && lm.telemetry.charging.active))) {
            return 250;
        }
        if (renderer.lastSummary && renderer.lastSummary.showClusterSpeed) return 250;
        if ((settings.get('gearDisplay') || 'off') !== 'off' && settings.get('vehicle') !== 'bev') return 250;
        return 1000;
    };
    let tickTimer = null;
    let tickIntervalCur = 250;
    const scheduleNextTick = () => {
        if (runtimeStopped) return;
        const ms = tickIntervalMs();
        tickIntervalCur = ms;
        tickTimer = setTimeout(() => {
            tickTimer = null;
            if (runtimeStopped) return;
            try { state.tick(Date.now(), false); } catch (e) { log.warn('tick: ' + (e.message || e)); }
            scheduleNextTick();
        }, ms);
    };
    function rescheduleTick() {
        if (runtimeStopped || !tickTimer) return;
        const wantMs = tickIntervalMs();
        if (wantMs < tickIntervalCur) {
            clearTimeout(tickTimer);
            tickTimer = null;
            scheduleNextTick();
        }
    }

    settings.onChange(() => {
        setLanguage(requestedUiLanguage(settings.get('uiLanguage')));
        state.syncDiagDemand();
        state.writeControlFiles();
        syncCjkWarmup();
        const nowEnabled = settings.get('enabled') !== false;
        if (!prevEnabled && nowEnabled) {
            if (hub.mediaTracker && typeof hub.mediaTracker.refresh === 'function') {
                hub.mediaTracker.refresh();
            }
            hub.pollNow().then(() => state.tick(Date.now(), true)).catch(() => {});
        }
        prevEnabled = nowEnabled;
        state.tick(Date.now(), true);
        rescheduleTick();
    });

    state.tickIntervalMs = tickIntervalMs;
    state.tick(Date.now(), false);
    scheduleNextTick();

    state.maybeTrimMemory = maybeTrimMemory;
    return state;
}

mgu.run({
    async background(bg) {
        return createBackgroundRuntime(bg);
    },
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const runtime = ctx.background || createBackgroundRuntime(ctx);
        const { hub, renderer, driverProfiles, diagRecorder, computeModel, tick, visionModeWriter } = runtime;

        // The HMI reports a screen when it is shown or hidden: an app started with the car and never
        // opened has MAIN hidden, so its summary is not rebuilt every second (start() fills it once).
        let mainVisible = ui && typeof ui.isVisible === 'function' ? Boolean(ui.isVisible('MAIN')) : true;
        runtime.setPageVisible('STUDIO', Boolean(ui && typeof ui.isVisible === 'function' && ui.isVisible('STUDIO')));
        let clusterVisible = false;
        let alertsVisible = false;
        let layoutPosVisible = false;
        let diagVisible = false;
        let lastProbeActive = false;
        let lastMainUpdate = 0;
        let lastDiagUpdate = 0;
        let lastChargingActive = null;
        const lastRowCache = Object.create(null);

        let lastAppliedLangPref = null;
        const syncUiLanguage = (force) => {
            const pref = requestedUiLanguage(settings.get('uiLanguage'));
            if (!force && pref === lastAppliedLangPref) return;
            lastAppliedLangPref = pref;
            Object.keys(lastRowCache).forEach((k) => { delete lastRowCache[k]; });
            if (ui && typeof ui.applyLanguage === 'function') {
                ui.applyLanguage(pref).catch(() => {});
            } else {
                setLanguage(pref);
            }
            try { ui.text('BTN_READ_NOW', tm('Read UDS Sensors Now')); } catch (e) { /* ignore */ }
            if (!lastProbeActive) {
                try { ui.text('BTN_PROBE_BRAKE', tm('Record 30s Brake Probe')); } catch (e) { /* ignore */ }
            }
            try { syncDiagRecordStatus(Date.now()); } catch (e) { /* ignore */ }
        };
        syncUiLanguage(true);

        // Rows that do nothing in the selected HUD mode are greyed out (Enabled=0). Component names
        // follow the kit's settings binder ('SET_' + key.toUpperCase()). force=true re-sends them
        // (screen shown, start).
        let lastHudLocks = null;
        const syncHudLocks = (force) => {
            const hs = resolveHudModeState(settings);
            const navModeEnabled = hs.allowGuidanceOnHud;
            const telemetryEnabled = hs.allowTelemetryOnHud;
            const pair = (navModeEnabled ? 'N' : 'n') + (telemetryEnabled ? 'T' : 't');
            if (!force && pair === lastHudLocks) return;
            lastHudLocks = pair;
            ui.enabled('SET_HUDNAVMODE', navModeEnabled);
            ui.enabled('SET_HUDHEADWAY', telemetryEnabled);
            ui.enabled('SET_HUDLINE1', telemetryEnabled);
            ui.enabled('SET_HUDLINE2', telemetryEnabled);
            ui.enabled('SET_HUDLINE3', telemetryEnabled);
            ['SET_HUDLAYOUTPROFILE', 'SET_HUDSHOWROAD', 'SET_HUDSHOWTURN'].forEach((cid) => {
                try { ui.enabled(cid, navModeEnabled); } catch (e) { /* optional */ }
            });
            ['SET_HUDSHOWVITALS', 'SET_HUDPAUSEINSPORT'].forEach((cid) => {
                try { ui.enabled(cid, telemetryEnabled); } catch (e) { /* optional */ }
            });
        };
        syncHudLocks(true);

        // Comfort Wings gauge-style selector only applies when Comfort Wings Map is active.
        let lastComfortWingsEnabled = null;
        const syncComfortWingsGaugeSetting = (force) => {
            const enabled = settings.get('mapHostMode') === 'comfort_wings';
            if (!force && enabled === lastComfortWingsEnabled) return;
            lastComfortWingsEnabled = enabled;
            ui.enabled('SET_COMFORTWINGSGAUGETYPE', enabled);
        };
        syncComfortWingsGaugeSetting(true);

        // Gear font-size selector only applies when gearDisplay is 'below_speed'.
        let lastGearFontSizeEnabled = null;
        const syncGearFontSizeSetting = (force) => {
            const gd = settings.get('gearDisplay');
            const enabled = gd === 'below_speed' || gd === 'left_of_speed';
            if (!force && enabled === lastGearFontSizeEnabled) return;
            lastGearFontSizeEnabled = enabled;
            ui.enabled('SET_GEARFONTSIZE', enabled);
        };
        syncGearFontSizeSetting(true);

        settings.onChange((key, value) => {
            driverProfiles.onSettingChanged(key, value);
            if (key === 'uiLanguage') {
                syncUiLanguage(true);
                tick(Date.now(), true);
            }
            // every change (cached, so only a new lock pair reaches the HMI)
            syncHudLocks(false);
            syncComfortWingsGaugeSetting(false);
            syncGearFontSizeSetting(false);
        });
        runtime.setOnProfileApplied(() => {
            runtime.writeControlFiles();
            syncHudLocks(true);
            syncComfortWingsGaugeSetting(true);
            syncGearFontSizeSetting(true);
            syncUiLanguage(true);
            tick(Date.now(), true);
        });
        function setTwoRow(name, row1, row2) {
            const r1 = asciiOnly(row1);
            const r2 = asciiOnly(row2);
            const key = r1 + '\n' + r2;
            if (lastRowCache[name] === key) return;
            lastRowCache[name] = key;
            ui.cells(name, 0, { Text1stRow: r1, Text2ndRow: r2 });
        }

        function syncChargingWidgetCheckbox(model, force) {
            const active = Boolean(model && model.telemetry && model.telemetry.charging && model.telemetry.charging.active);
            if (!force && lastChargingActive === active) return;
            lastChargingActive = active;
            ui.enabled('WIDGET_CHARGING', false);
            ui.checked('WIDGET_CHARGING', active);
        }

        const POS_TARGETS = {
            turn_card:      { label: 'Top-center iOS turn card', xKey: 'turnCardNudgeX',      yKey: 'turnCardNudgeY',     minX: -520, maxX: 520, minY: -18,  maxY: 500 },
            turn_card_text: { label: 'Turn card text offset',    xKey: 'turnCardTextOffsetX', yKey: 'turnCardNudgeY',     minX: -80,  maxX: 80,  minY: -18,  maxY: 500 },
            eta_pill:       { label: 'Bottom ETA capsule',       xKey: 'etaPillNudgeX',       yKey: 'etaPillNudgeY',      minX: -520, maxX: 520, minY: -560, maxY: 60  },
            speed_overlay:  { label: 'Digital speed overlay',    xKey: 'speedOverlayNudgeX',  yKey: 'speedOverlayNudgeY', minX: -300, maxX: 960, minY: -300, maxY: 220 },
            gear_d:         { label: 'Gear display',             xKey: 'gearNudgeX',          yKey: 'gearNudgeY',         minX: -300, maxX: 1220, minY: -360, maxY: 230 },
            cluster_all:    { label: 'Cluster outer readouts',   xKey: 'clusterNudgeX',       yKey: 'clusterNudgeY',      minX: -12,  maxX: 12,  minY: -12,  maxY: 12  },
            hud_all:        { label: 'HUD telemetry & nav',      xKey: 'hudNudgeX',           yKey: 'hudNudgeY',          minX: -40,  maxX: 40,  minY: -40,  maxY: 80  },
            hud_headway:    { label: 'Lead-car headway (HUD)', xKey: 'hudHeadwayNudgeX', yKey: 'hudHeadwayNudgeY', minX: -284, maxX: 396, minY: -139, maxY: 300 },
        };

        function currentPosTarget() {
            const k = String(settings.get('posTarget') || 'turn_card');
            return POS_TARGETS[k] || POS_TARGETS.turn_card;
        }

        function currentPosStep() {
            const n = Number(settings.get('posStep'));
            return (n === 2 || n === 10 || n === 30) ? n : 10;
        }

        function syncLayoutPosStatus() {
            const cfg = currentPosTarget();
            const step = currentPosStep();
            const vx = Math.round(Number(settings.get(cfg.xKey)) || 0);
            const vy = Math.round(Number(settings.get(cfg.yKey)) || 0);
            const fmtSigned = (n) => (n > 0 ? ('+' + n) : String(n));
            setTwoRow(
                'POS_STATUS',
                tm(cfg.label) + '  |  X ' + fmtSigned(vx) + ' px, Y ' + fmtSigned(vy) + ' px',
                tm('Step') + ': ' + step + ' px  |  X [' + cfg.minX + '..+' + cfg.maxX + '], Y [' + cfg.minY + '..+' + cfg.maxY + ']'
            );
        }

        function nudgeSelectedPos(dx, dy) {
            const cfg = currentPosTarget();
            const step = currentPosStep();
            if (dx) {
                const curX = Math.round(Number(settings.get(cfg.xKey)) || 0);
                const nextX = Math.max(cfg.minX, Math.min(cfg.maxX, curX + dx * step));
                settings.set(cfg.xKey, nextX);
            }
            if (dy) {
                const curY = Math.round(Number(settings.get(cfg.yKey)) || 0);
                const nextY = Math.max(cfg.minY, Math.min(cfg.maxY, curY + dy * step));
                settings.set(cfg.yKey, nextY);
            }
            syncLayoutPosStatus();
        }

        function syncAlertPreviewStatus(model) {
            const pa = model && model.previewAlert;
            const rem = model && model.alertPreviewRemSec ? model.alertPreviewRemSec : 0;
            const dismissed = Boolean(renderer.lastSummary && renderer.lastSummary.alertDismissed);
            if (pa && rem > 0) {
                setTwoRow(
                    'ALERT_PREVIEW_STATUS',
                    tm(dismissed ? 'Dismissed via BC: ' : 'Showing: ') + tm(pa.hudText || pa.label) + ' (' + rem + 's)',
                    tm(pa.desc || 'Preview active') + (dismissed ? (' - ' + tm('Tap any alert to re-trigger')) : (' - ' + tm('Press BC to dismiss')))
                );
            } else {
                setTwoRow(
                    'ALERT_PREVIEW_STATUS',
                    tm('No Alert Preview Active'),
                    tm('Tap any alert below to auto-switch Right Widget & HUD for 30s')
                );
            }
        }

        function drawBlockText() {
            const text = renderer.drawBlock && DRAW_BLOCK_TEXT[renderer.drawBlock.code];
            return text ? { code: renderer.drawBlock.code, title: tm(text[0]), hint: tm(text[1]) } : null;
        }

        function updateMainSummary(model) {
            const t = model.telemetry;
            const units = model.units;
            const sum = renderer.lastSummary || {};
            const hero = sum.hero || { value: '--', unit: '' };
            const enabled = settings.get('enabled') !== false;

            if (renderer.slotStatus && (renderer.slotStatus.conflictSlot || renderer.slotStatus.conflictScene)) {
                const isScene = Boolean(renderer.slotStatus.conflictScene && !renderer.slotStatus.conflictSlot);
                setTwoRow(
                    'STATUS_SUMMARY',
                    isScene
                        ? (tm('Action Needed: Stale cluster-render.local.conf') + ' (' + renderer.slotStatus.sceneId + ')')
                        : (tm('Action Needed: Revert cluster-render.local.conf') + ' (' + renderer.slotStatus.panelSlot + ')'),
                    isScene
                        ? tm('panel_scene_id 0x010004f0 conflicts with map; reinstall cockpit-fullview or set 0x010004f8')
                        : tm('Slot 0x202 hides Power Gauge; reinstall cockpit-fullview to restore 0x203')
                );
                return;
            }
            if (renderer.wazeFeaturesStatus && renderer.wazeFeaturesStatus.missing) {
                setTwoRow(
                    'STATUS_SUMMARY',
                    tm('Action Needed: FullView map acceleration off'),
                    tm('Missing waze-on-cluster features.conf (always_packed=1); reinstall cockpit-fullview')
                );
                return;
            }

            const block = enabled ? drawBlockText() : null;
            if (block) {
                setTwoRow('STATUS_SUMMARY', block.title, block.hint);
                return;
            }

            const clusterNote = (sum.showMapOverlay || sum.nativePanelReleased) ? ('  |  ' + tm('Map 0x100 (BC OK)'))
                : (sum.isCharging ? ('  |  ' + tm('Charging (auto)'))
                    : (sum.hudYieldedToNav ? ('  |  ' + tm('HUD yielded') + ' (' + (yieldReasonName(sum.hudYieldReason) || tm('mini-map')) + ')')
                        : (sum.wocHudOverlay ? ('  |  ' + tm('HUD over Waze'))
                            : (sum.showOwnHudNav ? ('  |  ' + tm('HUD + Nav')) : ''))));
            const verPrefix = (ctx.spec && ctx.spec.version) ? ('v' + ctx.spec.version + '  |  ') : '';
            const stateTag = verPrefix + (!enabled ? tm('Metrics Paused')
                : (renderer.ready ? tm('Metrics Active') : tm('Waiting for cluster-render')) +
                  '  |  ' + (t.demo ? tm('Demo') : tm('Live')) + ' ' + vehicleModeName(model.profile.mode) +
                  clusterNote);

            const socPart = (typeof t.soc === 'number' && isFinite(t.soc)) ? ('SOC ' + Math.round(t.soc) + '%')
                : (tm('OIL') + ' ' + fmtTempAscii(t.oilTempC, units));
            const gearPart = sum.isCharging ? (tm('Stage') + ' P') : (sum.inNormalD ? (tm('Gear') + ' D' + Math.round(t.gear)) : (tm('Stage') + ' ' + (t.stage || '--')));
            const detailLine = hero.value + ' ' + hero.unit +
                '  |  ' + asciiOnly(sum.subText || '--') +
                '  |  ' + socPart +
                '  |  ' + gearPart;

            setTwoRow('STATUS_SUMMARY', stateTag, detailLine);

            const targetNames = { both: tm('Cluster + HUD'), cluster: tm('Cluster only'), hud: tm('HUD only') };
            const genLine = (enabled ? tm('Enabled') : tm('Paused')) + '  |  ' +
                (targetNames[settings.get('displayTarget') || 'both'] || tm('Cluster + HUD')) +
                '  |  ' + tm('Units') + ': ' + units.system.toUpperCase();
            setTwoRow('TAB_GENERAL', tm('General'), genLine);

            const rwParts = [];
            if (settings.get('widgetMedia') !== false) rwParts.push(tm('Media'));
            if (settings.get('widgetTrip') !== false) rwParts.push(tm('Trip'));
            if (settings.get('widgetTpms') !== false) rwParts.push(tm('Tires'));
            if (sum.isCharging) rwParts.push(tm('Charging'));
            const clusExtras = [];
            if (settings.get('clusterTurnCard') !== false) clusExtras.push(tm('Turn'));
            if (settings.get('clusterEtaPill') !== false) clusExtras.push('ETA');
            if (sum.showClusterSpeed) clusExtras.push(tm('Spd'));
            if (settings.get('cabinTempDisplay') !== false) clusExtras.push(tm('Cabin'));
            if (settings.get('hvSocGauge') !== false && (model.profile.vehicleType === 'phev' || model.profile.vehicleType === 'bev')) clusExtras.push('HV%');
            const mapModeVal = String(settings.get('mapHostMode') || 'fullview_dials');
            const mapModeLbl = mapModeVal === 'center_panel' ? tm('Center Map')
                : (mapModeVal === 'comfort_wings' ? 'Comfort Wings Map'
                    : (mapModeVal === 'native' ? tm('Native Map') : tm('FullView')));
            const clusLine = mapModeLbl +
                '  |  ' + tm('Widgets') + ': ' + (rwParts.length ? rwParts.join('+') : tm('Off')) +
                (clusExtras.length ? ('  |  +' + clusExtras.join('/')) : '') +
                '  |  ' + tm('Gear') + ': ' + settings.display('gearDisplay');
            setTwoRow('TAB_CLUSTER', tm('Cluster'), clusLine);

            const hudModeVal = resolveHudModeState(settings).hudMode;
            const hudLine = hudModeVal === 'all'
                ? (settings.display('hudMode') +
                    '  |  ' + tm('Nav') + ': ' + settings.display('hudNavMode') +
                    '  |  ' + settings.display('hudLine1') +
                    '/' + settings.display('hudLine2') +
                    '/' + settings.display('hudLine3'))
                : (hudModeVal === 'guidance_only'
                    ? (settings.display('hudMode') + '  |  ' + tm('Nav') + ': ' + settings.display('hudNavMode'))
                    : settings.display('hudMode'));
            setTwoRow('TAB_HUD', tm('HUD'), hudLine);
        }

        function syncDiagRecordStatus(nowMs) {
            const now = typeof nowMs === 'number' ? nowMs : Date.now();
            const st = diagRecorder.getStatus(now);
            const exp = st.exportState || {};
            try {
                if (st.active) {
                    ui.text('BTN_REC_LOGS', tm('Stop Log Recording') + ' (' + st.events + ')');
                } else {
                    ui.text('BTN_REC_LOGS', tm('Record Debug Logs (30 min)'));
                }
            } catch (e) { /* ignore */ }
            try {
                if (exp.busy) {
                    ui.text('BTN_EXPORT_LOGS', tm('Packing & Starting Log Server...'));
                } else if (st.active || exp.active) {
                    ui.text('BTN_EXPORT_LOGS', tm(st.active ? 'Stop recording and export' : 'Update download archive'));
                } else {
                    ui.text('BTN_EXPORT_LOGS', tm('Export Logs via Phone QR'));
                }
            } catch (e) { /* ignore */ }
            if (ui.visible) {
                ui.visible('BTN_STOP_EXPORT', Boolean(exp.active || exp.busy));
                ui.visible('DIAG_LOG_QR', Boolean(!st.active && exp.active && !exp.busy && !exp.error && exp.qrPng));
            }
            const recCrashTag = st.recovered ? (' [' + tm('includes pre-crash history') + '] ') : ' ';
            const recDesc = st.active
                ? (tm('Recording') + recCrashTag +
                    '(' + (st.totalElapsedSec > 0 ? (Math.ceil(st.totalElapsedSec / 60) + 'm / ') : '') +
                    Math.ceil(st.remainSec / 60) + 'm left | ' + st.events + ' ev)')
                : tm('Recording Idle');
            let expDesc = tm('Phone QR idle');
            if (exp.busy) expDesc = tm('Packing logs...');
            else if (exp.error) expDesc = tm('Export Error') + ' ' + exp.error;
            else if (exp.active && st.active) expDesc = tm('Stop recording and export');
            else if (exp.active) {
                const parts = [];
                if (exp.localTime) parts.push(exp.localTime);
                else if (exp.archiveName) parts.push(exp.archiveName);
                if (exp.durationSec > 0) {
                    parts.push(exp.durationSec < 60 ? (exp.durationSec + 's') : (Math.ceil(exp.durationSec / 60) + 'm'));
                }
                parts.push(Math.max(1, Math.round((exp.archiveSize || 0) / 1024)) + ' KB');
                expDesc = parts.join(' | ');
            }
            setTwoRow('DIAG_LOG_STATUS', tm('Diagnostic Log Recording & Export'), recDesc + ' | ' + expDesc);
        }

        function updateDiagRows(model) {
            const t = model.telemetry;
            const units = model.units;
            const profile = model.profile;
            const sum = renderer.lastSummary || {};
            const hero = sum.hero || { value: '--', unit: '' };
            const spd = formatSpeed(t.speedKmh, units);
            const diagStats = (hub.uds && hub.uds.stats) || {};

            const connState = renderer.ready ? tm('Connected') : (renderer.connected ? tm('Handshake') : tm('Disconnected'));
            const blockNote = renderer.drawBlock
                ? ('NOT DRAWN: ' + renderer.drawBlock.code + (renderer.drawBlock.reason ? ' (' + renderer.drawBlock.reason + ')' : '') + ' | ')
                : '';
            const clusterModeNote = renderer.slotStatus.conflictSlot
                ? (renderer.slotStatus.panelSlot + ' (BLOCKS POWER GAUGE - revert local.conf!)')
                : (renderer.slotStatus.conflictScene
                    ? (renderer.slotStatus.sceneId + ' (CONFLICTS WITH MAP - set 0x010004f8!)')
                    : (sum.nativePanelReleased ? 'native 0x100 (0x203 off -> stock BC 0x200)'
                        : (sum.showMapOverlay ? 'map 0x100 (BC widget OK)'
                            : (sum.panelAllowed ? ('panel ' + renderer.slotStatus.panelSlot + ' [RW:' + (sum.rightWidgetPage || 'off') + ']') : 'cluster idle'))));
            const hudNote = sum.hudYieldedToNav ? ('HUD yielded (' + (yieldReasonName(sum.hudYieldReason) || tm('nav')) + ')')
                : (sum.wocHudOverlay ? 'HUD 3-line over Waze'
                    : (sum.showOwnHudNav ? ('HUD ' + (sum.showHudRoad ? 'RoadBanner+Nav' : 'FullNav'))
                        : (sum.showHud ? 'HUD 3-line' : 'HUD off')));
            const hudModeDiag = 'hud=' + (sum.hudMode || 'all') + '(woc:' + (sum.hudMapControl || 'allow') + ')';
            const fSt = getFontStatus();
            const fontTag = fSt.source === 'bmw_stock_ttf'
                ? 'BMW TTF'
                : (fSt.source === 'bundled_vector_sans'
                    ? 'Vector Sans'
                    : ('Ubuntu' + (fSt.error ? ' (' + fSt.error + ')' : '')));
            const refusedNote = renderer.refused.length ? (' | Refused: ' + renderer.refused[renderer.refused.length - 1]) : '';
            const hostStateWord = sum.hostingState === 'live' ? 'active' : sum.hostingState;
            const hostTag = !sum.crHostLayers
                ? 'host=no-host-layers'
                : (hostStateWord
                    ? ('host=' + hostStateWord + (sum.hostingReason ? '(' + sum.hostingReason + ')' : ''))
                    : ('host=' + (sum.hostModeActive || 'native')));
            const maskTag = (sum.crHostLayers && sum.bezelMaskMode && sum.bezelMaskMode !== 'off')
                ? (' mask=' + sum.bezelMaskMode + (sum.crHostMask ? '(shader)' : '(hm=0)'))
                : '';
            const guardTag = sum.wideMapGuardLeftMs > 0 ? (' rehost-in=' + (sum.wideMapGuardLeftMs / 1000).toFixed(1) + 's') : '';
            const wocTag = sum.wazeStatus
                ? ('woc=' + (sum.wazeStatus.state || '?') + '@' + (sum.wazeStatus.target || '?') + (sum.wazeStatus.error ? '(' + sum.wazeStatus.error + ')' : ''))
                : 'woc=absent';
            setTwoRow(
                'DIAG_RENDER',
                'Cluster & HUD Renderer (' + connState + ' - Font: ' + fontTag + ')',
                blockNote + clusterModeNote + ' | ' + hostTag + (sum.mapHostedInto ? '->' + sum.mapHostedInto : '') + maskTag + guardTag + ' | ' + wocTag + ' | ' + hudModeDiag + ' ' + hudNote + ' | Layers: ' + renderer.layerCount() + '/64 (' +
                    (renderer.pixelBytesTotal() / 1048576).toFixed(2) + ' MiB)' + refusedNote
            );

            const hn = t.hudNav || {};
            const navModeLabel = settings.get('hudNavMode') || 'own_nav_minimap';
            const wazeTag = settings.get('wazeTurnEta') === false
                ? ' | Waze:Off'
                : (hn.wazeNav ? (' | Waze:' + (hn.wazeNav.mode || 'on')) : '');
            const cockpitNavNote = (sum.standbyRescue ? ' | Standby:On' : '') +
                (sum.showClusterTurnCard ? ' | Card:On' : '') +
                (sum.showClusterEtaPill ? ' | ETA:On' : '') +
                wazeTag +
                (typeof sum.turnDistMeters === 'number' ? (' | Turn:' + sum.turnDistMeters + 'm') : '') +
                (hn.show && hn.show.src ? (' | Src:' + hn.show.src) : '') +
                (hn.routeActive ? (' | ev=' + (hn.lastEventCount || 0) + '/' + (hn.lastEventRaw || 0) + (hn.lastEventKinds && hn.lastEventKinds.length ? '(' + hn.lastEventKinds.join(',') + ')' : '')) : '');
            const dpSt = driverProfiles.getStatus();
            const dpTag = dpSt.profileId ? (' | Key:' + dpSt.shortId + (dpSt.own ? '(Own)' : '(Shared)')) : '';
            const navDetail = (hn.summary || 'No active route') +
                cockpitNavNote +
                dpTag +
                (hn.hudSlots ? (' | DCSM: ' + hn.hudSlots) : '') +
                ' | Mode: ' + navModeLabel;
            setTwoRow(
                'DIAG_NAV',
                'HUD Navigation & Mini-Map Detector',
                navDetail
            );

            const wd = hn.wazeDiagnostic || {};
            const ageText = typeof wd.ageMs === 'number' ? (Math.round(wd.ageMs / 1000) + 's') : '--';
            setTwoRow(
                'DIAG_WAZE',
                'Waze JSON ' + (wd.readState || 'not_read') + ': ' + (wd.path || 'path unknown'),
                'age=' + ageText + ' ' + (wd.reason || 'unavailable') +
                    (wd.readError ? (' err=' + wd.readError) : '') +
                    ' | picked=' + (wd.selected ? '1' : '0') +
                    ' someip-prio=' + (wd.someipPriority ? '1' : '0') +
                    ' turn=' + (wd.maneuver || '--') + ' eta=' + (wd.etaText || '--') +
                    ' | UI card=' + (sum.showClusterTurnCard ? '1' : '0') +
                    ' eta=' + (sum.showClusterEtaPill ? '1' : '0')
            );
            const grabText = (wd.captureStatus || 'unreported') +
                (typeof wd.captureFrames === 'number' ? (' frames=' + wd.captureFrames) : '') +
                (typeof wd.captureAgeMs === 'number' ? (' last=' + Math.round(wd.captureAgeMs) + 'ms') : '');
            setTwoRow(
                'DIAG_WAZE_CAPTURE',
                'Waze extractor: ' + grabText,
                'live=' + (wd.live === null || wd.live === undefined ? '?' : (wd.live ? '1' : '0')) +
                    ' someip=' + (wd.someipGuided === null || wd.someipGuided === undefined ? '?' : (wd.someipGuided ? '1' : '0')) +
                    ' route=' + (wd.route === null || wd.route === undefined ? '?' : (wd.route ? '1' : '0')) +
                    ' card=' + (wd.cardVisible ? '1' : '0') +
                    ' turn=' + (wd.maneuver || '--') + ' eta=' + (wd.etaText || '--') +
                    ' map=' + (wd.mapArrowRecognized ? '1' : '0') +
                    ' geo=' + (wd.geoRecognized ? '1' : '0')
            );

            const lv = t.leadVehicle || {};
            const hwSetting = settings.get('hudHeadway') || 'full';
            let lvDetail;
            if (hwSetting === 'off' && !hub.activeWatchers().gapAhead) {
                lvDetail = 'Disabled in HUD settings (GapVehicleAhead unsubscribed)';
            } else if (lv.active && typeof lv.gapM === 'number') {
                const distTxt = units.distUnit === 'mi'
                    ? (Math.round(lv.gapM * 3.28084) + ' ft')
                    : (lv.gapM.toFixed(1) + ' m');
                const hwTxt = typeof lv.headwaySec === 'number' ? (lv.headwaySec.toFixed(2) + 's') : 'low-spd';
                const relTxt = typeof lv.relSpeedKmh === 'number'
                    ? ((lv.relSpeedKmh >= 0 ? '+' : '') + (units.speedUnit === 'mph' ? (lv.relSpeedKmh * 0.621371).toFixed(1) + ' mph' : lv.relSpeedKmh.toFixed(1) + ' km/h'))
                    : '--';
                lvDetail = 'Headway: ' + hwTxt + ' | Dist: ' + distTxt + ' | Rel: ' + relTxt +
                    (lv.rawGapX !== null && lv.rawGapX !== undefined ? (' | gapX=' + lv.rawGapX) : '');
            } else {
                lvDetail = 'No lead vehicle (st=' + (lv.status || 'idle') +
                    (lv.rawGap8 !== null && lv.rawGap8 !== undefined ? ', g8=' + lv.rawGap8 : '') + ')';
            }
            setTwoRow(
                'DIAG_HEADWAY',
                'HUD Lead-Car Headway (' + (lv.active ? 'TRACKING' : 'Clear') + ' - mode: ' + hwSetting + ')',
                lvDetail
            );

            const md = t.media || {};
            const rwPage = sum.rightWidgetPage || 'off';
            const mdTrack = md.active
                ? (md.title + (md.artist ? (' - ' + md.artist) : '') + (md.cover ? ' [Art OK]' : ' [No Art]'))
                : 'No active media';
            const bcInfo = 'Page: ' + rwPage.toUpperCase() + ' (BC clicks: ' + (md.bcClicks || 0) +
                (md.lastBcSource ? ' via ' + md.lastBcSource : '') +
                ', meta=' + (md.rawShape || '--') +
                ', stalk=' + (md.rawStalk !== null && md.rawStalk !== undefined ? md.rawStalk : '--') +
                ', sel=' + (md.rawKombiSel || '--') + ')';
            setTwoRow(
                'DIAG_MEDIA',
                'Right Widget (' + bcInfo + ')',
                mdTrack
            );

            const chg = t.charging || {};
            const chgKw = (typeof chg.chargeKw === 'number' && isFinite(chg.chargeKw)) ? (chg.chargeKw.toFixed(1) + ' kW') : '-- kW';
            const chgAmps = chg.maxAmps ? (' (' + Math.round(chg.maxAmps) + 'A)') : '';
            const chgRem = chg.remainText ? (' (' + chg.remainText + ' left)') : '';
            const chgHvV = (typeof t.hvVolts === 'number' && isFinite(t.hvVolts)) ? (' | Pack: ' + Math.round(t.hvVolts) + 'V') : '';
            const tzOff = typeof t.localClockOffsetMin === 'number'
                ? (' | TZ: UTC' + (t.localClockOffsetMin >= 0 ? '+' : '') + (t.localClockOffsetMin / 60).toFixed(t.localClockOffsetMin % 60 === 0 ? 0 : 1) +
                    (t.carClockSource ? ' (' + t.carClockSource + ')' : ''))
                : '';
            const chgDetail = chg.active
                ? ('Finish: ' + (chg.finishTimeText || '--:--') + chgRem + chgHvV + ' | ' + chgKw + chgAmps + tzOff)
                : ('Plug: ' + (chg.plugConnected ? 'Connected (' + (chg.source || 'idle') + ')' : 'Unplugged') + tzOff);
            setTwoRow(
                'DIAG_CHARGING',
                'Plug-In Charging (' + (chg.active ? 'ACTIVE - ' + (chg.source || 'charging') : 'Inactive') + ')',
                chgDetail
            );

            const dsc = t.dscBrake || {};
            const fmtBar = (v) => (typeof v === 'number' && isFinite(v) ? v.toFixed(1) + 'b' : '--');
            const dscTitle = 'Brake ECU (DSC 0x29' + (dsc.sgbd ? ' SGBD ' + dsc.sgbd : '') + (dsc.did ? ' DID 0x' + dsc.did : '') + ')';
            const pedPart = (typeof dsc.wegIstMm === 'number')
                ? (' | Pedal: ' + dsc.wegIstMm.toFixed(1) + '/' + (typeof dsc.wegLeerMm === 'number' ? dsc.wegLeerMm.toFixed(1) : '--') + 'mm')
                : '';
            const regPart = (typeof dsc.regenIstNm === 'number')
                ? (' | Regen: ' + dsc.regenIstNm + 'Nm')
                : '';
            const dscLine = t.demo
                ? 'Demo mode (connect to car for live DSC 0x29 hydraulic pressure & 30s probe)'
                : ('Caliper: ' + fmtBar(dsc.caliperBar) + ' | K1/K2: ' + fmtBar(dsc.k1Bar) + '/' + fmtBar(dsc.k2Bar) +
                    ' | VA/HA: ' + fmtBar(dsc.ch4Bar) + '/' + fmtBar(dsc.ch8Bar) + pedPart + regPart +
                    (dsc.nrc ? (' | NRC ' + dsc.nrc) : ''));
            setTwoRow('DIAG_BRAKE_ECU', dscTitle, dscLine);

            if (t.probeRemainingSec > 0) {
                ui.text('BTN_PROBE_BRAKE', 'Recording Probe (' + t.probeRemainingSec + 's)...');
            } else if (lastProbeActive) {
                lastProbeActive = false;
                ui.text('BTN_PROBE_BRAKE', 'Saved ' + asciiOnly(t.probeSavedPath || '/tmp/cluster-metrics-probe.log'));
            }

            const tripDiag = (typeof t.tripDistKm === 'number' && isFinite(t.tripDistKm))
                ? (' | Trip: ' + (units.distUnit === 'mi' ? (t.tripDistKm * 0.621371).toFixed(1) + ' mi' : t.tripDistKm.toFixed(1) + ' km') +
                    (typeof t.rawWayPassed === 'number' ? ' (raw=' + t.rawWayPassed + ')' : ''))
                : '';
            setTwoRow(
                'DIAG_POWERTRAIN',
                'Powertrain (' + profile.vehicleType.toUpperCase() + (t.demo ? ' DEMO' : ' LIVE') + ' - ' + profile.mode.toUpperCase() + ')',
                'Efficiency: ' + hero.value + ' ' + hero.unit + ' | Secondary: ' + (sum.subText || '--') +
                    ' | Speed: ' + spd.value + ' ' + spd.unit + ' @ ' + Math.round(t.rpm || 0) + ' rpm' + tripDiag
            );

            const socStr = (typeof t.soc === 'number' && isFinite(t.soc)) ? (t.soc.toFixed(1) + '%') : '--';
            const kwStr = (typeof t.hvKw === 'number' && isFinite(t.hvKw))
                ? (t.hvKw < -0.05 ? ('+' + Math.abs(t.hvKw).toFixed(1) + ' kW CHG') : (Math.abs(t.hvKw).toFixed(1) + ' kW'))
                : '--';
            const erangeStr = (typeof t.erangeKm === 'number' && isFinite(t.erangeKm))
                ? (units.distUnit === 'mi' ? Math.round(t.erangeKm * 0.621371) + ' mi' : Math.round(t.erangeKm) + ' km')
                : '--';
            const hybExtra = (t.opModeHybrid !== null && t.opModeHybrid !== undefined ? ' | Op:' + t.opModeHybrid : '') +
                (t.iceStartReason && t.iceStartReason !== 'NONE' ? ' | ICE:' + t.iceStartReason : '');
            setTwoRow(
                'DIAG_BATTERY',
                'HV Battery (Charge / Power / Temp)',
                'SoC: ' + socStr + ' | Power: ' + kwStr + ' | Temp: ' + fmtTempAscii(t.battTempC, units) + ' | EV Range: ' + erangeStr + hybExtra
            );

            const hvacTag = t.cabinHvacMode === 'cooling' ? ' [AC]'
                : (t.cabinHvacMode === 'heating' ? ' [HEAT]'
                    : (t.cabinHvacMode === 'fan' ? ' [FAN]'
                        : (t.cabinHvacMode === 'off' ? ' [OFF]' : '')));
            const rawCabinTag = typeof t.rawCabinTemp === 'number' ? (' (raw=' + t.rawCabinTemp + ')') : '';
            setTwoRow(
                'DIAG_TEMPS',
                'Engine, Gearbox & Cabin Temperatures',
                'Oil: ' + fmtTempAscii(t.oilTempC, units) +
                    ' | Cool: ' + fmtTempAscii(t.coolantTempC, units) +
                    ' | GBX: ' + fmtTempAscii(t.gearboxOilC, units) +
                    ' | Cabin: ' + fmtTempAscii(t.cabinTempC, units) + rawCabinTag + hvacTag +
                    ' | IAT: ' + fmtTempAscii(t.iatC, units)
            );

            const gdActive = sum.showGearDigit
                ? (sum.gearDisplay === 'next_to_d_m' ? 'bottom M safe' : 'bottom next to D')
                : (sum.gearDisplay === 'below_speed' && sum.inNormalD ? 'below speed'
                    : (sum.gearDisplay === 'off' ? 'off' : 'hidden'));
            const gearDesc = sum.inNormalD
                ? ('D' + Math.round(t.gear) + ' [' + gdActive + (sum.mdriveActive ? ', MDrive' : '') + ']')
                : ((t.stage || '--') + ' / prog=' + (t.program || 'D') + ' / gear=' + (t.gear !== null ? t.gear : '--') + ' (hidden)');
            const swTag = t.driverBraking === true ? 'ON' : (t.driverBraking === false ? 'OFF' : '--');
            const barTag = (typeof t.brakeBar === 'number' && isFinite(t.brakeBar)) ? (t.brakeBar.toFixed(1) + ' bar, ') : '';
            const brakeDesc = sum.brakeMode === 'off'
                ? 'Off'
                : (sum.isParked ? 'Hidden in Park'
                    : (sum.brakeHold ? ('Pedal hold 1/20 (' + barTag + 'sw=' + swTag + ')')
                        : (t.frictionG > 0.02
                            ? (barTag + t.frictionG.toFixed(2) + 'g (' + sum.brakeLit + '/20, sw=' + swTag + ')' + (t.absActive ? ' ABS' : ''))
                            : (sum.iceChargeActive
                                ? ('ICE Chg +' + sum.iceChargeKw.toFixed(1) + ' kW (' + sum.iceChargeLit + '/20)')
                                : ('0.00g idle (' + barTag + 'sw=' + swTag + ')')))));
            setTwoRow(
                'DIAG_CHASSIS',
                'Gearbox & Friction Brake',
                'Gear: ' + gearDesc + ' | Brake: ' + brakeDesc
            );

            const v12Parts = [];
            if (typeof t.v12 === 'number' && isFinite(t.v12)) v12Parts.push(t.v12.toFixed(2) + 'V');
            if (typeof t.soc12 === 'number' && isFinite(t.soc12)) v12Parts.push(Math.round(t.soc12) + '%');
            const v12Str = v12Parts.length ? v12Parts.join(' ') : '--';
            const alertStr = profile.alert ? profile.alert.label : 'Nominal';
            const srcTag = t.ipcActive ? 'IPC+UDS' : ((hub.uds && hub.uds.smeSilentSince) ? 'UDS(auto-wake)' : 'UDS');
            setTwoRow(
                'DIAG_UDS',
                'Read-Only UDS & Aux Telemetry (Units: ' + units.system.toUpperCase() + ')',
                srcTag + ' sent=' + (diagStats.sent || 0) + ' ok=' + (diagStats.replies || 0) +
                    ' miss=' + (diagStats.missed || 0) + ' blk=' + (diagStats.blocked || 0) +
                    ' | 12V: ' + v12Str + ' | Alerts: ' + alertStr
            );
        }

        runtime.onUiTick = (model, now, forceUi) => {
            const sum = renderer.lastSummary || {};
            const heroStr = sum.hero ? (sum.hero.value + ' ' + sum.hero.unit) : '--';
            if (process.env.COCKPIT_PLUS_BENCH === '1' || process.env.CLUSTER_METRICS_BENCH === '1') {
                const statusLine = (settings.get('enabled') === false ? 'OFF' : model.profile.mode.toUpperCase()) +
                    '  |  ' + heroStr +
                    '  |  ' + (renderer.canUsePanel() ? 'Cluster+HUD' : 'HUD only');
                try { ui.text('STATUS', asciiOnly(statusLine)); } catch (e) { /* optional bench hook */ }
            }

            syncChargingWidgetCheckbox(model, clusterVisible || forceUi);
            if (alertsVisible || forceUi) syncAlertPreviewStatus(model);
            if (layoutPosVisible || forceUi) syncLayoutPosStatus();
            if (runtime.clusterMenuShown || forceUi) {
                const mode = renderer.wazeStatus && renderer.wazeStatus.turnCard;
                const active = mode === 'top' || mode === 'bottom';
                const detail = active && settings.get('clusterTurnCard') !== false
                    ? tm('Two turn cards enabled')
                    : tm('Map turn card');
                try {
                    setTwoRow('WOC_CARD_STATUS', detail, renderer.cardRequestStatus(now) ||
                        tm(active ? (mode === 'top' ? 'At the top' : 'Below the arrow') :
                            (mode === 'off' ? 'Off' : 'Status unavailable')));
                } catch (e) { /* optional component */ }
            }

            if ((mainVisible || forceUi) && (forceUi || now - lastMainUpdate >= 1000)) {
                lastMainUpdate = now;
                try { updateMainSummary(model); } catch (e) { log.warn('main summary: ' + (e.message || e)); }
            }
            if ((diagVisible || forceUi) && (forceUi || now - lastDiagUpdate >= 240)) {
                lastDiagUpdate = now;
                try {
                    updateDiagRows(model);
                    syncDiagRecordStatus(now);
                } catch (e) { log.warn('diag update: ' + (e.message || e)); }
            }
        };

        ui.onClick('TAB_GENERAL', () => {
            ui.open('GENERAL');
        });

        ui.onClick('BTN_UNITS_MENU', () => {
            ui.open('UNITS');
        });

        ui.onClick('BTN_ALERTS_MENU', openAlerts);
        function openAlerts() {
            alertsVisible = true;
            syncAlertPreviewStatus(computeModel(Date.now()));
            ui.open('ALERTS');
        }

        const alertButtons = [
            ['ALERT_TPMS_LOW', 'tpms_low'],
            ['ALERT_TPMS_CRIT', 'tpms_crit'],
            ['ALERT_TPMS_HOT', 'tpms_hot'],
            ['ALERT_GBX_WARN', 'gbx_warn'],
            ['ALERT_GBX_CRIT', 'gbx_crit'],
            ['ALERT_12V_SOC', 'soc12'],
            ['ALERT_12V_VOLT', 'v12'],
            ['ALERT_CLEAR', null],
        ];
        alertButtons.forEach((pair) => {
            ui.onClick(pair[0], () => {
                runtime.setAlertPreview(pair[1], Date.now());
                tick(Date.now(), true);
            });
        });

        ui.onClick('TAB_CLUSTER', () => {
            clusterVisible = true;
            syncChargingWidgetCheckbox(computeModel(Date.now()), true);
            ui.open('CLUSTER');
        });

        ui.onClick('BTN_COCKPIT_NAV', () => {
            ui.open('COCKPIT_NAV');
        });

        function openLayoutPos(targetKey) {
            if (targetKey && POS_TARGETS[targetKey] && settings.get('posTarget') !== targetKey) {
                settings.set('posTarget', targetKey);
            }
            layoutPosVisible = true;
            runtime.layoutPosVisible = true;
            syncLayoutPosStatus();
            tick(Date.now(), true);
            ui.open('LAYOUT_POS');
        }

        ui.onClick('BTN_LAYOUT_POS', () => {
            openLayoutPos(null);
        });

        ui.onClick('BTN_NAV_TO_POS', () => {
            openLayoutPos(null);
        });

        ui.onClick('BTN_HUD_TO_POS', () => {
            openLayoutPos('hud_all');
        });

        ui.onClick('BTN_POS_LEFT', () => { nudgeSelectedPos(-1, 0); });
        ui.onClick('BTN_POS_RIGHT', () => { nudgeSelectedPos(1, 0); });
        ui.onClick('BTN_POS_UP', () => { nudgeSelectedPos(0, -1); });
        ui.onClick('BTN_POS_DOWN', () => { nudgeSelectedPos(0, 1); });
        ui.onClick('BTN_POS_RESET_ONE', resetSelectedPos);
        function resetSelectedPos() {
            const cfg = currentPosTarget();
            settings.set(cfg.xKey, 0);
            settings.set(cfg.yKey, 0);
            syncLayoutPosStatus();
        }
        ui.onClick('BTN_POS_RESET_ALL', () => {
            Object.keys(POS_TARGETS).forEach((k) => {
                settings.set(POS_TARGETS[k].xKey, 0);
                settings.set(POS_TARGETS[k].yKey, 0);
            });
            syncLayoutPosStatus();
        });

        ui.onClick('TAB_HUD', () => {
            ui.open('HUD');
        });

        ui.onClick('WIDGET_CHARGING', () => {
            // Auto-managed read-only status indicator: cannot be turned off while charging or enabled when not charging
            ui.enabled('WIDGET_CHARGING', false);
            ui.checked('WIDGET_CHARGING', Boolean(lastChargingActive));
        });

        ui.onClick('BTN_DIAG', openDiagnostics);
        function openDiagnostics() {
            diagVisible = true;
            runtime.diagVisible = true;
            runtime.syncDiagDemand();
            tick(Date.now(), true);
            syncDiagRecordStatus(Date.now());
            ui.open('DIAG');
        }

        try {
            ui.onClick('BTN_WOC_OFF', () => {
                renderer.requestMapCardOff(Date.now());
                tick(Date.now(), true);
            });
        } catch (e) { /* optional button */ }

        ui.onClick('BTN_READ_NOW', readSensors);
        function readSensors() {
            ui.text('BTN_READ_NOW', tm('Reading UDS...'));
            return hub.pollNow().then(() => {
                ui.text('BTN_READ_NOW', tm('Read UDS Sensors Now'));
                tick(Date.now(), true);
            }).catch(() => {
                ui.text('BTN_READ_NOW', tm('Read UDS Sensors Now'));
            });
        }

        ui.onClick('BTN_PROBE_BRAKE', () => {
            lastProbeActive = true;
            ui.text('BTN_PROBE_BRAKE', tm('Recording Probe (30s)...'));
            hub.startProbe(30000).then(() => {
                tick(Date.now(), true);
            }).catch(() => {});
        });

        function toggleRecording() {
            const now = Date.now();
            if (diagRecorder.active) {
                diagRecorder.stop('manual', now);
            } else {
                diagRecorder.start(now);
            }
            syncDiagRecordStatus(now);
            tick(now, true);
        }
        function stopExport() {
            diagRecorder.stopExportServer();
            syncDiagRecordStatus(Date.now());
        }
        function exportLogs() {
            const now = Date.now();
            const cur = diagRecorder.getStatus(now).exportState;
            if (cur.busy) return;
            if (diagRecorder.active) diagRecorder.stop('manual', now);
            const m = computeModel(now);
            const snap = {
                version: (ctx.spec && ctx.spec.version) || '',
                driverProfile: driverProfiles.getStatus(),
                settings: settings.values,
                summary: renderer.lastSummary || null,
                telemetry: m ? m.telemetry : null,
            };
            diagRecorder.requestExport(snap, (expSt) => {
                if (expSt && expSt.qrPng && typeof ui.image === 'function') {
                    try { ui.image('DIAG_LOG_QR', expSt.qrPng); } catch (e) { /* ignore */ }
                }
                syncDiagRecordStatus(Date.now());
            });
            syncDiagRecordStatus(now);
        }
        try { ui.onClick('BTN_REC_LOGS', toggleRecording); } catch (e) { /* optional */ }
        try { ui.onClick('BTN_EXPORT_LOGS', exportLogs); } catch (e) { /* optional */ }
        try { ui.onClick('BTN_STOP_EXPORT', stopExport); } catch (e) { /* optional */ }

        const studio = require('./cockpit_menu').createMenu(ctx, {
            targets: POS_TARGETS,
            nudge: nudgeSelectedPos,
            reset: resetSelectedPos,
            recording: () => diagRecorder.getStatus(Date.now()),
            record: toggleRecording,
            read: readSensors,
            details: openDiagnostics,
            alerts: openAlerts,
            classicMenu() { ui.open('MAIN'); },
            drawBlock: () => (settings.get('enabled') !== false ? drawBlockText() : null),
            diagActive(on) {
                runtime.studioDiagVisible = Boolean(on);
                runtime.syncDiagDemand();
            },
            sensors() {
                const m = runtime.lastModel || computeModel(Date.now());
                const t = m.telemetry || {};
                const u = m.units || {};
                const p = m.profile || {};
                const sum = renderer.lastSummary || {};
                const ds = (hub.uds && hub.uds.stats) || {};
                const mem = process.memoryUsage();
                const mb = (b) => Math.round(b / 1048576) + 'MB';
                const fT = (c) => (typeof c === 'number' && isFinite(c))
                    ? (u.tempUnit === 'F' ? (Math.round(c * 9 / 5 + 32) + ' \u00b0F') : (Math.round(c) + ' \u00b0C')) : '--';
                const tp = t.tpms || {};
                const fTp = (c) => {
                    const it = tp[c];
                    if (!it || typeof it.pressureBar !== 'number') return '--';
                    const pv = u.pressUnit === 'psi' ? (it.pressureBar * 14.5038).toFixed(0) + ' psi' : it.pressureBar.toFixed(2) + ' bar';
                    const tv = (typeof it.tempC === 'number' && isFinite(it.tempC)) ? (' ' + fT(it.tempC)) : '';
                    return pv + tv;
                };
                const dsc = t.dscBrake || {};
                const hn = t.hudNav || {};
                const dpSt = driverProfiles.getStatus();
                const hero = sum.hero ? (sum.hero.value + ' ' + sum.hero.unit) : '--';
                const spdStr = (typeof t.speedKmh === 'number' && isFinite(t.speedKmh))
                    ? (function () { const s = formatSpeed(t.speedKmh, u); return s.value + ' ' + s.unit; })()
                    : '--';
                const rpmStr = (typeof t.rpm === 'number' && isFinite(t.rpm)) ? (Math.round(t.rpm) + ' rpm') : '--';
                const wazeLabel = resolveVisionMode(settings) === 'waze' ? tm('On') : tm('Off');
                return {
                    power: [
                        [tm('Vehicle'), String(p.vehicleType || '--').toUpperCase() + (t.demo ? ' DEMO' : ' LIVE') + ' / ' + vehicleModeName(p.mode)],
                        [tm('Efficiency'), hero + ' | ' + (sum.subText || '--')],
                        [tm('Speed / RPM'), spdStr + ' @ ' + rpmStr],
                        [tm('HV Battery'), (typeof t.soc === 'number' ? t.soc.toFixed(1) + '%' : '--') + ' | ' + (typeof t.hvKw === 'number' ? t.hvKw.toFixed(1) + ' kW' : '--') + ' | ' + (typeof t.hvVolts === 'number' ? Math.round(t.hvVolts) + ' V' : '--')],
                        [tm('Range'), 'EV ' + (typeof t.erangeKm === 'number' ? Math.round(t.erangeKm) + ' km' : '--') + ' | ' + tm('Fuel') + ' ' + (typeof t.frangeKm === 'number' ? Math.round(t.frangeKm) + ' km' : '--')],
                    ],
                    temps: [
                        [tm('Oil Temp'), fT(t.oilTempC)],
                        [tm('Coolant Temp'), fT(t.coolantTempC)],
                        [tm('Gearbox Oil'), fT(t.gearboxOilC)],
                        [tm('Intake Air (IAT)'), fT(t.iatC)],
                        [tm('Cabin Temp'), fT(t.cabinTempC) + (t.cabinHvacMode ? (' [' + String(t.cabinHvacMode).toUpperCase() + ']') : '')],
                        [tm('HV Batt Temp'), fT(t.battTempC)],
                    ],
                    chassis: [
                        [tm('Gear / Stage'), (t.stage || '--') + ' / ' + (t.program || 'D') + ' / G' + (t.gear != null ? Math.round(t.gear) : '-')],
                        [tm('Brake Pressure'), (typeof dsc.caliperBar === 'number' ? dsc.caliperBar.toFixed(1) + ' bar' : (typeof t.brakeBar === 'number' ? t.brakeBar.toFixed(1) + ' bar' : '--')) + (typeof t.frictionG === 'number' ? (' / ' + t.frictionG.toFixed(2) + ' g') : '')],
                        ['FL / FR', fTp('FL') + '  |  ' + fTp('FR')],
                        ['RL / RR', fTp('RL') + '  |  ' + fTp('RR')],
                    ],
                    aux: [
                        [tm('12V Battery'), (typeof t.v12 === 'number' ? t.v12.toFixed(2) + ' V' : '--') + '  |  ' + (typeof t.soc12 === 'number' ? Math.round(t.soc12) + '%' : '--')],
                        [tm('UDS Traffic'), 'sent=' + (ds.sent || 0) + ' ok=' + (ds.replies || 0) + ' miss=' + (ds.missed || 0)],
                        [tm('OAP Memory'), 'RSS ' + mb(mem.rss) + ' | Heap ' + mb(mem.heapUsed) + ' | Ext ' + mb(mem.external)],
                        [tm('Alert'), p.alert ? p.alert.label : tm('Nominal')],
                        [tm('Font'), String(sum.fontSource || '--')],
                    ],
                    nav: [
                        [tm('Map Host'), String(settings.get('mapHostMode') || '--') + ' (' + String(renderer.hostingState || '--') + ')'],
                        [tm('HUD Mode'), String(sum.hudMode || 'all') + ' (woc:' + String(sum.hudMapControl || 'allow') + ') / ' + String(settings.get('hudNavMode') || '--')],
                        [tm('Waze reader'), wazeLabel + (hn.guide ? (' | ' + hn.guide) : '')],
                        [tm('Driver Profile'), dpSt.profileId ? (dpSt.shortId + ' (' + (dpSt.own ? tm('Own') : tm('Shared')) + ')') : '--'],
                    ],
                };
            },
            exportLogs,
            stopExport,
            editing(active) {
                runtime.studioEditing = Boolean(active);
                tick(Date.now(), true);
            },
        });
        runtime.updateStudio = studio.update;

        ui.onVisible((name, shown) => {
            runtime.setPageVisible(name, shown);
            if (name === 'STUDIO') {
                studio.visible(shown);
                if (!shown && typeof runtime.maybeTrimMemory === 'function') runtime.maybeTrimMemory();
            }
            if (name === 'MAIN') {
                mainVisible = shown;
                if (shown) tick(Date.now(), true);
            } else if (name === 'CLUSTER') {
                clusterVisible = shown;
                if (shown) {
                    syncChargingWidgetCheckbox(computeModel(Date.now()), true);
                    syncGearFontSizeSetting(true);
                }
            } else if (name === 'ALERTS') {
                alertsVisible = shown;
                if (shown) syncAlertPreviewStatus(computeModel(Date.now()));
            } else if (name === 'LAYOUT_POS') {
                layoutPosVisible = shown;
                runtime.layoutPosVisible = shown;
                if (shown) syncLayoutPosStatus();
                tick(Date.now(), shown);
            } else if (name === 'HUD') {
                if (shown) syncHudLocks(true);
            } else if (name === 'COCKPIT_NAV') {
                // the HMI may rebuild the screen (updateResources after a language change): re-send the locks
                runtime.clusterMenuShown = shown;
                if (shown) {
                    syncHudLocks(true);
                    syncComfortWingsGaugeSetting(true);
                    tick(Date.now(), true);
                }
            } else if (name === 'DIAG') {
                diagVisible = shown;
                runtime.diagVisible = shown;
                runtime.syncDiagDemand();
                if (shown) {
                    const now = Date.now();
                    tick(now, true);
                    syncDiagRecordStatus(now);
                    const st = diagRecorder.getStatus(now).exportState;
                    if (st && st.active && st.qrPng && typeof ui.image === 'function') {
                        try { ui.image('DIAG_LOG_QR', st.qrPng); } catch (e) { /* ignore */ }
                    }
                }
            }
        });

        tick(Date.now(), true);

        ctx.stop = () => {
            studio.visible(false);
            return runtime.cleanup();
        };
        return ctx.stop;
    },
});
