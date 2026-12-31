'use strict';
/**
 * test/run_tests.js - Automated verification suite for idrive7-cluster-plus (Cluster+).
 */

const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const Module = require('module');
const net = require('net');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const APP_DIR = path.join(ROOT, 'apps', 'id7_cockpit_plus');
const VENDOR = path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps');
const KIT_RT = path.join(VENDOR, 'kit', 'runtime');
const VENDOR_FILES = {
    './cluster_render_client': path.join(VENDOR, 'apps', 'redline', 'cluster_render_client.js'),
    './redline_hud_nav': path.join(VENDOR, 'apps', 'redline', 'hud-nav.js'),
    './redline_nav': path.join(VENDOR, 'apps', 'redline', 'nav.js'),
    './jpeg_decoder': path.join(APP_DIR, 'jpeg_decoder.js'),
};

// Map ./kit/* and build-time vendor/npm modules just as kit/tools/build.py packages them
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
    if (req.startsWith('./kit/')) {
        return origLoad.call(this, path.join(KIT_RT, req.slice(6)), parent, isMain);
    }
    if (Object.prototype.hasOwnProperty.call(VENDOR_FILES, req)) {
        return origLoad.call(this, VENDOR_FILES[req], parent, isMain);
    }
    return origLoad.call(this, req, parent, isMain);
};

const visible = require(path.join(ROOT, 'shared', 'visible'));
const unitsMod = require(path.join(APP_DIR, 'units'));
const { EfficiencyTracker } = require(path.join(APP_DIR, 'efficiency'));
const { VehicleProfile, coldRevCeilingRpm, detectAnomaly } = require(path.join(APP_DIR, 'vehicle_profile'));
const {
    OverlayRenderer, inspectClusterSlotConfig, resolveCornerRightMode, formatLeadHeadwayParts, cabinHvacPalette, CLUSTER_LAYER_NAMES,
    RIGHT_WIDGET_BASE, SPEED_BASE, TURN_CARD_BASE, ETA_PILL_BASE,
} = require(path.join(APP_DIR, 'overlay_renderer'));
const { ClusterRender } = require(VENDOR_FILES['./cluster_render_client']);
const {
    LayoutStore, DEFAULT_LAYOUT, LOCKED_WIDGETS, mergeExternalLayout,
} = require(path.join(APP_DIR, 'layout_config'));
const {
    SignalHub, FastKw, LeadVehicleTracker, decodeStatusBattery2, decodeCabinTemp,
    createHvacState, feedHvacClimate2, feedHvacClimateMaster, resolveHvacMode,
    calcCarClockOffsetMin,
    computeFrictionBrake, computeChargingState, computeIceBatteryCharge, decodeIceStartReason,
    decodeDscPressure, decodeDscPedal, decodeDscRegen, flagActive, mdriveProgramOf,
} = require(path.join(APP_DIR, 'signals'));
const { NavTracker, parseHudStatusText, parseWazeHudShowing, decodeDestinationInfo } = require(path.join(APP_DIR, 'nav_tracker'));
const {
    NW: HUD_NAV_W, NH: HUD_NAV_H, ROAD_W: HUD_ROAD_W, ROAD_H: HUD_ROAD_H,
    drawHudNav, drawHudRoadBanner, hudNavKey, hudRoadKey,
} = require(path.join(APP_DIR, 'hud_nav_renderer'));
const { MediaTracker, parseHmiPlayerMetadata, paginateTitle } = require(path.join(APP_DIR, 'media_tracker'));
const { decodeCoverThumb, buildStockBackdrop } = require(path.join(APP_DIR, 'image_decode'));
const { Canvas } = require(path.join(KIT_RT, 'canvas'));
const { check: diagCheck } = require(path.join(KIT_RT, 'readonly-diag'));
const { headUnit } = require(path.join(VENDOR, 'kit', 'tools', 'hu-stub.js'));

// Single loading point for fast-check (devDependency, test-only; never shipped to the head unit).
// Property-based tests must call loadFastCheck() and run each property with at least
// PBT_MIN_RUNS iterations, e.g. fc.assert(fc.property(...), { numRuns: PBT_MIN_RUNS }).
// A missing package fails the run loudly instead of silently skipping property tests.
const PBT_MIN_RUNS = 200;
let fastCheck = null;
function loadFastCheck() {
    if (fastCheck) return fastCheck;
    try {
        fastCheck = require('fast-check');
    } catch (err) {
        if (err && err.code === 'MODULE_NOT_FOUND' && /fast-check/.test(String(err.message))) {
            throw new Error('fast-check is required for property-based tests: run `npm ci` in ' + ROOT + ' first');
        }
        throw err;
    }
    return fastCheck;
}

// Keep the vision-mode control file written by the booted app runtime (vision_settings.js)
// and Yanosik alert IPC path inside a per-run temp dir instead of the real /dev/shm or /run.
if (!process.env.COCKPIT_VISION_MODE_PATH || !process.env.COCKPIT_HUD_MAP_PATH || !process.env.YANOSIK_ALERT_PATH) {
    const visionModeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-vision-mode-test-'));
    if (!process.env.COCKPIT_VISION_MODE_PATH) {
        process.env.COCKPIT_VISION_MODE_PATH = path.join(visionModeDir, 'cockpit-vision-mode');
    }
    if (!process.env.COCKPIT_HUD_MAP_PATH) {
        process.env.COCKPIT_HUD_MAP_PATH = path.join(visionModeDir, 'cockpit-hud-map');
    }
    if (!process.env.YANOSIK_ALERT_PATH) {
        process.env.YANOSIK_ALERT_PATH = path.join(visionModeDir, 'yanosik_alert.json');
    }
    process.on('exit', () => {
        try { fs.rmSync(visionModeDir, { recursive: true, force: true }); } catch (e) { /* best effort */ }
    });
}

let passed = 0;
async function test(name, fn) {
    await fn();
    passed++;
    console.log('PASS ' + name);
}

function stripCommentsAndStrings(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .replace(/'([^'\\]|\\.)*'/g, "''")
        .replace(/"([^"\\]|\\.)*"/g, '""');
}

function openRealSettings(schema, dataDir) {
    const mguSrc = fs.readFileSync(path.join(KIT_RT, 'mgu.js'), 'utf8').replace(/\r\n/g, '\n');
    const settingsClsMatch = mguSrc.match(/class Settings[\s\S]*?\n}\n/);
    assert(settingsClsMatch, 'kit/runtime/mgu.js must expose class Settings');
    const { Settings } = new Function('fs', 'path', 'DATA_DIR', 'log', settingsClsMatch[0] + '\nreturn { Settings };')(
        fs, path, dataDir, { info: () => {}, warn: () => {}, error: () => {} }
    );
    return new Settings(schema);
}

function inBox(x, y, box) {
    return x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
}

(async () => {
    /* 1. ES2017 / Node 8.16.2 Syntax & Font Charset Check */
    await test('Node 8.16.2 (ES2017) syntax & baked font ASCII+degree check', () => {
        const files = fs.readdirSync(APP_DIR).filter((f) => f.endsWith('.js'));
        assert(files.length >= 6);
        assert(!files.includes('shoulder_graphs.js'), 'shoulder_graphs.js must be retired');
        for (let i = 0; i < files.length; i++) {
            const p = path.join(APP_DIR, files[i]);
            const code = fs.readFileSync(p, 'utf8');
            new vm.Script(code, { filename: files[i] });
            const stripped = stripCommentsAndStrings(code);
            assert(!/\?\./.test(stripped), files[i] + ': forbidden optional chaining ?.');
            assert(!/\?\?/.test(stripped), files[i] + ': forbidden nullish coalescing ??');
            assert(!/Object\.fromEntries/.test(stripped), files[i] + ': forbidden Object.fromEntries');
            assert(!/\.flat\s*\(/.test(stripped), files[i] + ': forbidden Array.prototype.flat');
            const reText = /\.text\([^;\n]+\)/g;
            let m;
            while ((m = reText.exec(code)) !== null) {
                for (let j = 0; j < m[0].length; j++) {
                    const cp = m[0].codePointAt(j);
                    assert(cp <= 0x7e || cp === 0x00b0, files[i] + ' unsupported glyph codepoint in: ' + m[0]);
                }
            }
        }
    });

    /* 2. ReadOnlyDiag Enforcement */
    await test('ReadOnlyDiag security audit (no raw diag import, write UDS blocked)', () => {
        const files = fs.readdirSync(APP_DIR).filter((f) => f.endsWith('.js'));
        for (let i = 0; i < files.length; i++) {
            const code = fs.readFileSync(path.join(APP_DIR, files[i]), 'utf8');
            assert(!/require\(['"]\.\/kit\/diag['"]\)/.test(code), files[i] + ' must not require raw ./kit/diag');
        }
        diagCheck(0x12, 0x22, [0xF4, 0x0C], false);
        diagCheck(0x12, 0x01, [0x5E], false);
        diagCheck(0x12, 0x09, [0x02], false);
        diagCheck(0xDF, 0x22, [0xF1, 0x50], true);
        [0x10, 0x11, 0x14, 0x27, 0x28, 0x2C, 0x2E, 0x2F, 0x31, 0x34, 0x3E, 0x85].forEach((sid) => {
            assert.throws(() => diagCheck(0x12, sid, [0x01], false), /not allowed/);
        });
        assert.throws(() => diagCheck(0xDF, 0x22, [0x56, 0x56], true), /22 F1 50/);
    });

    /* 3. Units Decoding, Auto Sync & Overrides */
    await test('Units decode BMW signals + support Auto/US/Metric/UK overrides', () => {
        const metricDet = unitsMod.decodeCarUnits({
            unitOfMeasurementTemperature: 1,
            unitOfMeasurementAirPressure: 1,
            unitOfMeasurementDistance: 1,
            unitOfMeasurementConsumptionFuel: 1,
            unitOfMeasurementConsumptionElectric: 'KWH_100KM',
        });
        const autoMetric = unitsMod.resolveUnits({ unitSystem: 'auto' }, metricDet);
        assert.strictEqual(autoMetric.tempUnit, 'C');
        assert.strictEqual(autoMetric.pressUnit, 'bar');
        assert.strictEqual(autoMetric.fuelEffUnit, 'l_100km');
        assert.strictEqual(autoMetric.evEffUnit, 'kwh_100km');

        const usOverride = unitsMod.resolveUnits({ unitSystem: 'us' }, metricDet);
        assert.strictEqual(usOverride.tempUnit, 'F');
        assert.strictEqual(usOverride.fuelEffUnit, 'mpg_us');
        assert.strictEqual(usOverride.evEffUnit, 'mi_kwh');
        assert.strictEqual(usOverride.pressUnit, 'psi');

        assert.strictEqual(unitsMod.formatEvEff(6.11, unitsMod.US_PRESET).value, '3.8');
        assert.strictEqual(unitsMod.formatEvEff(6.11, unitsMod.METRIC_PRESET).value, '16.4');
        assert.strictEqual(unitsMod.formatFuelEff(7.0, false, unitsMod.US_PRESET).value, '33.6');
        assert.strictEqual(unitsMod.formatFuelEff(7.0, true, unitsMod.US_PRESET).value, '99+');
        assert.strictEqual(unitsMod.formatFuelEff(7.0, true, unitsMod.METRIC_PRESET).value, '0.0');
        assert.strictEqual(unitsMod.formatTemp(23.5, unitsMod.US_PRESET).text, '74\u00B0F');
    });

    /* 4. Efficiency Raw Instantaneous (Shows '---' at 0 mph) & DFCO */
    await test('Efficiency reports raw instant mi/kWh when moving, returns null (---) at 0 mph & handles DFCO', () => {
        const eff = new EfficiencyTracker();
        let t = 100000;
        const cruising = eff.update({ speedKmh: 72, rpm: 0, engineOn: false, hvKw: 12.0 }, t + 1000);
        assert(Math.abs(cruising.evKmPerKwh - 6.0) < 0.05, 'expected 6.0 km/kWh, got ' + cruising.evKmPerKwh);

        const stopped = eff.update({ speedKmh: 0, rpm: 0, engineOn: false, hvKw: 1.6 }, t + 2000);
        assert.strictEqual(stopped.evKmPerKwh, null, 'stopped at 0 mph must return null so UI shows --- mi/kWh');

        const renderer = new OverlayRenderer({ allowPanel: true });
        const profile = { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null };
        renderer.render({
            telemetry: { speedKmh: 0, rpm: 0, hvKw: 1.6, soc: 68, battTempC: 23.5, stage: 'D', program: 'D', gear: 1 },
            units: unitsMod.US_PRESET,
            profile,
            efficiency: stopped,
        }, { enabled: true, gearDisplay: 'next_to_d' }, t + 2000);
        assert.strictEqual(renderer.lastSummary.hero.value, '---');
        assert.strictEqual(renderer.lastSummary.hero.unit, 'mi/kWh');
        assert.strictEqual(renderer.lastSummary.subText, '1.6 kW');
        assert.strictEqual(renderer.lastSummary.subBolt, false);

        const gasRes = eff.update({ speedKmh: 95, rpm: 1800, engineOn: true, dmeFuelLh: 0.0 }, t + 3000);
        assert.strictEqual(gasRes.isDfco, true);
    });

    /* 5. VehicleProfile Hysteresis, Cold Ceiling & Smart Alerts */
    await test('VehicleProfile auto PHEV/ICE detection, 1.5s hysteresis, cold ceiling & alerts', () => {
        const vp = new VehicleProfile();
        let t = 50000;
        let p = vp.evaluate({ speedKmh: 60, rpm: 0, hvKw: 14, soc: 70, oilTempC: 45 }, { vehicle: 'auto', coldOilC: 75 }, unitsMod.US_PRESET, t);
        assert.strictEqual(p.isEv, true);
        assert.strictEqual(p.mode, 'ev_drive');
        p = vp.evaluate({ speedKmh: 85, rpm: 2200, hvKw: 2, soc: 70, oilTempC: 48 }, { vehicle: 'auto', coldOilC: 75 }, unitsMod.US_PRESET, t + 500);
        assert.strictEqual(p.engineOn, true);
        assert.strictEqual(p.mode, 'gas_cold');
        assert.strictEqual(coldRevCeilingRpm(48, 75), 3900);
        p = vp.evaluate({ speedKmh: 80, rpm: 0, hvKw: 10, soc: 70, oilTempC: 48 }, { vehicle: 'auto', coldOilC: 75 }, unitsMod.US_PRESET, t + 1000);
        assert.strictEqual(p.engineOn, true);
        p = vp.evaluate({ speedKmh: 80, rpm: 0, hvKw: 10, soc: 70, oilTempC: 48 }, { vehicle: 'auto', coldOilC: 75 }, unitsMod.US_PRESET, t + 2600);
        assert.strictEqual(p.engineOn, false);
        assert.strictEqual(p.mode, 'ev_drive');

        const ast = { _v12LowSince: 0, _soc12LowSince: 0 };
        assert.strictEqual(detectAnomaly({ tpms: { FL: { pressureBar: 2.4, targetBar: 2.4 } }, gearboxOilC: 85, v12: 14.1, soc12: 84 }, unitsMod.US_PRESET, ast, 1000), null);
        const lowTire = detectAnomaly({ tpms: { FL: { pressureBar: 1.9, targetBar: 2.4 } } }, unitsMod.US_PRESET, ast, 2000);
        assert(lowTire && lowTire.id === 'tpms' && lowTire.label.indexOf('FL') === 0);
        const hotGbx = detectAnomaly({ gearboxOilC: 110 }, unitsMod.US_PRESET, ast, 3000);
        assert(hotGbx && hotGbx.id === 'gbox');
        assert.strictEqual(detectAnomaly({ soc12: 48 }, unitsMod.US_PRESET, ast, 3200), null);
        const lowSoc12 = detectAnomaly({ soc12: 48 }, unitsMod.US_PRESET, ast, 8500);
        assert(lowSoc12 && lowSoc12.id === 'soc12' && lowSoc12.severity === 'amber' && lowSoc12.label === '12V 48%');
        const critSoc12 = detectAnomaly({ soc12: 35 }, unitsMod.US_PRESET, ast, 9000);
        assert(critSoc12 && critSoc12.id === 'soc12' && critSoc12.severity === 'red');
        assert.strictEqual(detectAnomaly({ soc12: 82, v12: 11.9 }, unitsMod.US_PRESET, ast, 10000), null);
        const lowV12 = detectAnomaly({ soc12: 82, v12: 11.9 }, unitsMod.US_PRESET, ast, 16000);
        assert(lowV12 && lowV12.id === 'v12');
    });

    /* 6. Gear Digit Strictly Clear of KOMBI4 GEAR_WIN (1380..1460) & Baseline Aligned (664..698) */
    await test('Gear digit stays strictly clear of GEAR_WIN (x >= 1461), left of cabin_temp (1488..1539), and hides in S/M/P/R/N', () => {
        const r = new OverlayRenderer({ allowPanel: true });
        const modelBase = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: { speedKmh: 72, rpm: 0, hvKw: 14.2, soc: 68, soc12: 86, cabinTempC: 22.0, battTempC: 23.5, oilTempC: 48, coolantTempC: 73, stage: 'D', program: 'D', gear: 2 },
        };

        [-12, 0, 12].forEach((nudgeX) => {
            r.render(modelBase, { enabled: true, gearDisplay: 'next_to_d', gearFontSize: '2', clusterNudgeX: nudgeX }, 1000);
            assert.strictEqual(r.layers.gear_d.visible, true);
            const gd = r.layers.gear_d;
            assert.strictEqual(gd.rect.w, 26, 'gear_d width must stay fixed at 100% (26px) regardless of gearFontSize=2');
            assert.strictEqual(gd.rect.h, 56, 'gear_d height must stay fixed at 100% (56px) regardless of gearFontSize=2');
            assert(gd.rect.x >= 1461 && gd.rect.x <= 1464, 'gear_d layer rect must stay strictly clear of GEAR_WIN (1461..1464), got x=' + gd.rect.x);
            assert(r.layers.cabin_temp.rect.x >= gd.rect.x + gd.rect.w - 3 && r.layers.cabin_temp.rect.x + r.layers.cabin_temp.rect.w <= 1540,
                'cabin_temp must sit cleanly between gear_d and AMBIENT_TEMP (1540), got ' + JSON.stringify(r.layers.cabin_temp.rect));
            const gdd = gd.cv.d;
            let maxR = 0, maxG = 0, maxB = 0, minWx = 9999, minWy = 999, maxWy = 0;
            for (let py = 0; py < gd.rect.h; py++) {
                for (let px = 0; px < gd.rect.w; px++) {
                    const off = (py * gd.rect.w + px) * 4;
                    const a = gdd[off + 3];
                    if (a === 0) continue;
                    const rr = gdd[off], gg = gdd[off + 1], bb = gdd[off + 2];
                    if (a >= 80) assert(bb - rr <= 30, 'gear_d must stay white in EV mode');
                    if (rr > maxR) maxR = rr;
                    if (gg > maxG) maxG = gg;
                    if (bb > maxB) maxB = bb;
                    const wx = gd.rect.x + px, wy = gd.rect.y + py;
                    assert(wx >= 1461 && wx < 1490, 'gear_d pixel must stay clear of GEAR_WIN (<=1460) at wx=' + wx);
                    if (wx < minWx) minWx = wx;
                    if (wy < minWy) minWy = wy;
                    if (wy > maxWy) maxWy = wy;
                }
            }
            assert(maxR > 200 && maxG > 200 && maxB > 200, 'gear_d expected bright white text pixels');
            if (nudgeX <= 0) assert.strictEqual(minWx, 1461, 'gear_d first ink pixel must sit flush at x=1461 (right outside GEAR_WIN)');
            assert(minWy >= 660 && minWy <= 674, 'gear_d top should align with BMW D (~666), got minWy=' + minWy);
            assert(maxWy >= 690 && maxWy <= 700, 'gear_d bottom should align with BMW D (~696), got maxWy=' + maxWy);
        });

        modelBase.telemetry.program = 'S';
        r.render(modelBase, { enabled: true, gearDisplay: 'next_to_d' }, 1200);
        assert.strictEqual(r.layers.gear_d.visible, false);

        modelBase.telemetry.program = 'M';
        r.render(modelBase, { enabled: true, gearDisplay: 'next_to_d' }, 1400);
        assert.strictEqual(r.layers.gear_d.visible, false);

        modelBase.telemetry.program = 'D';
        ['P', 'R', 'N'].forEach((st) => {
            modelBase.telemetry.stage = st;
            r.render(modelBase, { enabled: true, gearDisplay: 'next_to_d' }, 1600);
            assert.strictEqual(r.layers.gear_d.visible, false);
            assert.strictEqual(r.layers.brake_rail.visible, st !== 'P', 'brake_rail must hide in Park (P) and stay visible in ' + st);
        });

        // Stationary / charging state before EGS emits stage (stage=null, speed=0, gear=null) must also hide brake_rail
        modelBase.telemetry.stage = null;
        modelBase.telemetry.gear = null;
        modelBase.telemetry.speedKmh = 0;
        r.render(modelBase, { enabled: true, gearDisplay: 'next_to_d' }, 1800);
        assert.strictEqual(r.layers.brake_rail.visible, false, 'brake_rail must hide when parked/charging with stage=null');

        // Stopped at traffic light in D (stage='D', speed=0) must keep brake_rail visible
        modelBase.telemetry.stage = 'D';
        modelBase.telemetry.gear = 1;
        modelBase.telemetry.speedKmh = 0;
        r.render(modelBase, { enabled: true, gearDisplay: 'next_to_d' }, 1900);
        assert.strictEqual(r.layers.brake_rail.visible, true, 'brake_rail must remain visible when stopped in D');
    });

    /* 7. Pixel-Level Hardware Clearance Audit (5 Cluster Zones + 800x480 HUD) */
    await test('Pixel-level hardware clearance check against HOOD, GEAR_WIN, BLACK_BOX, telltales, sub-gauges & full album art', () => {
        const scenarios = [
            {
                name: 'EV drive D5 (idle dim brake rail + large OIL/CL + HV gauge SoC + 12V % + Cabin Temp)',
                profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
                telemetry: { speedKmh: 108, rpm: 0, hvKw: 14.2, soc: 72, soc12: 86, cabinTempC: 22.0, battTempC: 24, oilTempC: 48, coolantTempC: 73, stage: 'D', program: 'D', gear: 5, frictionG: 0, pureRegen: false },
                efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            },
            {
                name: 'EV pure regen D4 (100% SoC width check + dim brake rail)',
                profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_regen', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
                telemetry: { speedKmh: 54, rpm: 0, hvKw: -26, soc: 100, soc12: 100, cabinTempC: 20.0, battTempC: 3, oilTempC: 46, coolantTempC: 70, stage: 'D', program: 'D', gear: 4, frictionG: 0, pureRegen: true },
                efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            },
            {
                name: 'EV blended brake D3 + ABS (low SoC amber + active friction brake segments + g)',
                profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
                telemetry: { speedKmh: 36, rpm: 0, hvKw: -22, soc: 15, soc12: 49, cabinTempC: 24.5, battTempC: 42, oilTempC: 54, coolantTempC: 76, stage: 'D', program: 'D', gear: 3, frictionG: 0.42, pureRegen: false, absActive: true },
                efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            },
            {
                name: 'Gas cold D6 + TPMS alert (triple-digit °F OIL/CL + 12V %)',
                profile: { vehicleType: 'phev', engineOn: true, mode: 'gas_cold', isEv: false, isCold: true, coldCeilingRpm: 3800, alert: { id: 'tpms', severity: 'amber', label: 'FL 28psi' } },
                telemetry: { speedKmh: 98, rpm: 2400, soc: 8, soc12: 78, cabinTempC: -8.0, oilTempC: 98, coolantTempC: 96, battTempC: 25, boostBar: 0.4, stage: 'D', program: 'D', gear: 6, frictionG: 0.18, pureRegen: false },
                efficiency: { evKmPerKwh: 6.1, fuelLPer100km: 7.2, isDfco: false },
            },
        ];

        const keepoutBoxes = [
            ['LANE_CENTERING', visible.LANE_CENTERING],
            ['BRAKE_ABS_DSC', visible.BRAKE_ABS_DSC],
            ['AUTO_HOLD_PARK', visible.AUTO_HOLD_PARK],
            ['STEERING_FAULT', visible.STEERING_FAULT],
            ['MIDDLE_RIGHT_ICONS', visible.MIDDLE_RIGHT_ICONS],
            ['SPEED_NEEDLE_FAN', visible.SPEED_NEEDLE_FAN],
            ['MAIN_SPEED_DIGITS', visible.MAIN_SPEED_DIGITS],
            ['TRAFFIC_LIGHT_SIGN', visible.TRAFFIC_LIGHT_SIGN],
            ['CENTER_MAP', visible.CENTER_MAP],
            ['MEDIA_WIDGET', visible.MEDIA_WIDGET],
            ['BLACK_BOX', visible.BLACK_BOX],
            ['MASTER_WARN_TRIANGLE', visible.MASTER_WARN_TRIANGLE],
            ['POWER_PCT_LABEL', visible.POWER_PCT_LABEL],
            ['BOTTOM_BRACKET_LINE', visible.BOTTOM_BRACKET_LINE],
            ['FUEL_GAUGE_LOWER_LEFT', visible.FUEL_GAUGE_LOWER_LEFT],
            ['FUEL_RANGE_CLOCK', visible.FUEL_RANGE_CLOCK],
            ['BELT', visible.BELT],
            ['REAR_BELTS_AIRBAG', visible.REAR_BELTS_AIRBAG],
            ['DRIVE_MODE_STOCK_D', visible.DRIVE_MODE_STOCK_D],
            ['GEAR_WIN', visible.GEAR_WIN],
            ['AMBIENT_TEMP', visible.AMBIENT_TEMP],
            ['SOC_GAUGE_LOWER_RIGHT', visible.SOC_GAUGE_LOWER_RIGHT],
            ['EV_RANGE', visible.EV_RANGE],
        ];

        for (let si = 0; si < scenarios.length; si++) {
            const r = new OverlayRenderer({ allowPanel: true });
            r.render({
                units: unitsMod.US_PRESET,
                profile: scenarios[si].profile,
                telemetry: scenarios[si].telemetry,
                efficiency: scenarios[si].efficiency,
            }, {
                enabled: true, gearDisplay: 'next_to_d',
                belowSpeedLine1: 'efficiency', belowSpeedLine2: 'power',
                hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake',
                cornerLeftDisplay: 'oil_cool',
            }, 3000);

            assert.strictEqual(r.lastSummary.cornerRightMode, 'oil', 'corner_right defaults to oil temperature');
            assert.strictEqual(r.layers.hv_soc_gauge.visible, true, 'PHEV must display hv_soc_gauge over the bottom-right HV battery gauge');
            assert.strictEqual(r.layers.cabin_temp.visible, true, 'cabin_temp car-box badge must render left of ambient temp');
            // Verify cabin_temp clears every keepout box (GEAR_WIN, AMBIENT_TEMP, BOTTOM_BRACKET_LINE)
            const ctL = r.layers.cabin_temp;
            let ctPainted = 0;
            for (let py = 0; py < ctL.rect.h; py++) {
                const wy = ctL.rect.y + py;
                for (let px = 0; px < ctL.rect.w; px++) {
                    if (ctL.cv.d[(py * ctL.rect.w + px) * 4 + 3] === 0) continue;
                    ctPainted++;
                    const wx = ctL.rect.x + px;
                    for (let ki = 0; ki < keepoutBoxes.length; ki++) {
                        assert(!inBox(wx, wy, keepoutBoxes[ki][1]),
                            scenarios[si].name + ' cabin_temp hits ' + keepoutBoxes[ki][0] + ' at (' + wx + ',' + wy + ')');
                    }
                }
            }
            assert(ctPainted > 250, 'cabin_temp car-silhouette badge must paint frame + digits');
            assert.strictEqual(r.layers.below_speed.rect.x, 392, 'below_speed must sit shifted left at x=392 under main speed digits');
            assert.strictEqual(r.layers.below_speed.rect.y, 445, 'below_speed must sit shifted down at y=445 for balanced clearance under speed & above traffic light sign');
            assert.strictEqual(r.layers.corner_right.rect.y, 646, 'corner_right must sit shifted 3px down at y=646 away from battery icon');
            assert.strictEqual(CLUSTER_LAYER_NAMES.length, 5);
            CLUSTER_LAYER_NAMES.forEach((name) => {
                const l = r.layers[name];
                assert(l && l.visible, scenarios[si].name + ' missing ' + name);
                const { x: ox, y: oy, w, h } = l.rect;
                const d = l.cv.d;
                let paintedCount = 0;
                let topHalfPixels = 0;
                let bottomHalfPixels = 0;
                let maxTagBlueness = -1;
                for (let py = 0; py < h; py++) {
                    const wy = oy + py;
                    for (let px = 0; px < w; px++) {
                        const off = (py * w + px) * 4;
                        const a = d[off + 3];
                        if (a === 0) continue;
                        paintedCount++;
                        if (py < h / 2) topHalfPixels++; else bottomHalfPixels++;
                        if (name === 'corner_right' && py < 26 && a > 180) {
                            const blueness = d[off + 2] - d[off];
                            if (blueness > maxTagBlueness) maxTagBlueness = blueness;
                        }
                        const wx = ox + px;
                        assert(wy > visible.hoodY(wx) + 4, scenarios[si].name + ' ' + name + ' pixel under HOOD at (' + wx + ',' + wy + ')');
                        for (let ki = 0; ki < keepoutBoxes.length; ki++) {
                            assert(!inBox(wx, wy, keepoutBoxes[ki][1]),
                                scenarios[si].name + ' ' + name + ' hits ' + keepoutBoxes[ki][0] + ' at (' + wx + ',' + wy + ')');
                        }
                    }
                }
                if (name === 'corner_right') {
                    assert(maxTagBlueness <= 22, 'corner_right SOC label must stay neutral gray matching battery icon (not blue), got B-R=' + maxTagBlueness);
                }
                assert(paintedCount > 30, scenarios[si].name + ' ' + name + ' expected painted pixels');
                if (name === 'corner_left' || name === 'corner_right') {
                    assert(topHalfPixels > 25 && bottomHalfPixels > 40,
                        scenarios[si].name + ' ' + name + ' must render large two-line readout');
                }
                if (name === 'brake_rail' && scenarios[si].telemetry.frictionG === 0) {
                    assert.strictEqual(topHalfPixels, 0, scenarios[si].name + ' idle brake_rail must omit text above segments');
                    assert(bottomHalfPixels >= 1000, scenarios[si].name + ' idle brake_rail must keep 20 dim segments visible');
                }
            });

            // Also verify right_widget stays inside KOMBI4's right-wing pocket, clear of HOOD, CENTER_MAP, telltales & gauges
            const rwL = r.layers.right_widget;
            assert(rwL && rwL.visible, scenarios[si].name + ' expected right_widget visible');
            const rwKeepouts = keepoutBoxes.filter((kb) => kb[0] !== 'MEDIA_WIDGET' && kb[0] !== 'BLACK_BOX');
            let rwPainted = 0;
            for (let py = 0; py < rwL.rect.h; py++) {
                const wy = rwL.rect.y + py;
                for (let px = 0; px < rwL.rect.w; px++) {
                    if (rwL.cv.d[(py * rwL.rect.w + px) * 4 + 3] === 0) continue;
                    rwPainted++;
                    const wx = rwL.rect.x + px;
                    assert(wy > visible.hoodY(wx) + 4, 'right_widget pixel under HOOD at (' + wx + ',' + wy + ')');
                    for (let ki = 0; ki < rwKeepouts.length; ki++) {
                        assert(!inBox(wx, wy, rwKeepouts[ki][1]),
                            'right_widget hits ' + rwKeepouts[ki][0] + ' at (' + wx + ',' + wy + ')');
                    }
                }
            }
            assert(rwPainted > 500, 'right_widget must paint rich content');

            const hudL = r.layers.hud_main;
            const win = visible.HUD_WINDOW;
            assert(hudL.rect.x >= win.x && hudL.rect.y >= win.y &&
                hudL.rect.x + hudL.rect.w <= win.x + win.w &&
                hudL.rect.y + hudL.rect.h <= win.y + win.h, 'hud_main outside HUD_WINDOW');
            assert(hudL.rect.x + hudL.rect.w <= visible.HUD_STOCK_NAV[0], 'hud_main hits HUD nav');
            assert(hudL.rect.y + hudL.rect.h <= visible.HUD_ACC_ASSIST[1], 'hud_main hits Assisted Driving / ACC display (y>=202)');
            assert(hudL.rect.y + hudL.rect.h <= visible.HUD_BMW[1], 'hud_main hits HUD_BMW speed/Sport rev band');
        }

        // Metric KOMBI4 cabin_temp non-overlapping placement check (+14.5°C spans 1495..1674 on real G20/G30 clusters)
        const rIce = new OverlayRenderer({ allowPanel: true });
        rIce.render({
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            telemetry: { speedKmh: 60, rpm: 1800, oilTempC: 92, coolantTempC: 90, cabinTempC: 22.0, stage: 'D', program: 'D', gear: 4, frictionG: 0 },
            efficiency: { evKmPerKwh: null, fuelLPer100km: 7.5, isDfco: false },
        }, { enabled: true, gearDisplay: 'next_to_d' }, 3500);
        assert.strictEqual(rIce.layers.cabin_temp.rect.x, 1712, 'Metric ICE cabin_temp must sit right of stock +14.5C at x=1712');
        assert(rIce.layers.cabin_temp.rect.x >= 1678 && rIce.layers.cabin_temp.rect.x + rIce.layers.cabin_temp.rect.w <= 1810,
            'Metric ICE cabin_temp must clear both stock +14.5C (<=1674) and corner_right (>=1816)');

        const rPhevMetric = new OverlayRenderer({ allowPanel: true });
        rPhevMetric.render({
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            telemetry: { speedKmh: 60, rpm: 0, hvKw: 12, soc: 65, oilTempC: 50, coolantTempC: 72, cabinTempC: 22.0, stage: 'D', program: 'D', gear: 5, frictionG: 0 },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
        }, { enabled: true, gearDisplay: 'next_to_d' }, 3600);
        assert.strictEqual(rPhevMetric.layers.cabin_temp.rect.x, 1170, 'Metric PHEV cabin_temp must sit left of COMFORT at x=1170');
        assert(rPhevMetric.layers.cabin_temp.rect.x >= 1164 && rPhevMetric.layers.cabin_temp.rect.x + rPhevMetric.layers.cabin_temp.rect.w <= 1228,
            'Metric PHEV cabin_temp must clear ETA pill (<=1160) and DRIVE_MODE_STOCK_D (>=1230)');
    });

    /* 8. Friction Brake Physics, Lift-Throttle Regen Gate, Brake Hold & Corner-Right Mode */
    await test('Friction brake longitudinal force balance, lift-throttle regen gate, stationary hold & corner_right SoC %', () => {
        // BN2020 brake flag variants (German enum strings + resting numeric code)
        assert.strictEqual(flagActive('FAHRER_BREMST_NICHT'), false);
        assert.strictEqual(flagActive('FAHRER_BREMST'), true);
        assert.strictEqual(flagActive(1, 1), false, 'learned resting value 1 must map to false');
        assert.strictEqual(flagActive(2, 1), true, 'active value 2 must map to true');
        assert.strictEqual(flagActive(3, 1), null, '2-bit BN2020 invalid 3 must map to null');

        // Pure lift-off throttle regen (foot OFF brake pedal, even if UDS hvKw is temporarily null!) must NEVER light friction bar
        const liftOffNoUds = computeFrictionBrake({ speedKmh: 58, rpm: 0, gear: 5, hvKw: null, recupPct: 28, gLong: -0.14, pedalPct: 0, driverBraking: false, massKg: 2100 });
        assert.strictEqual(liftOffNoUds.frictionG, 0, 'lift-off throttle regen must never show friction brake');
        assert.strictEqual(liftOffNoUds.pureRegen, true);

        const pure = computeFrictionBrake({ speedKmh: 54, rpm: 0, gear: 4, hvKw: -26.0, gLong: -0.11, pedalPct: 0, driverBraking: true, massKg: 2100 });
        assert.strictEqual(pure.frictionG, 0);
        assert.strictEqual(pure.pureRegen, true);

        const blend = computeFrictionBrake({ speedKmh: 36, rpm: 0, gear: 3, hvKw: -22.0, gLong: -0.34, pedalPct: 0, driverBraking: true, massKg: 2100 });
        assert(blend.frictionG > 0.14 && blend.frictionG < 0.28, 'expected ~0.20g friction, got ' + blend.frictionG);
        assert(blend.frictionKw > 30);

        // Stationary brake hold (stopped at 0 mph in D with foot on brake): brakeHold=true, frictionG=0
        const holdStop = computeFrictionBrake({ speedKmh: 0, rpm: 0, gear: 1, hvKw: 0.8, gLong: 0.0, pedalPct: 0, driverBraking: true, massKg: 2100 });
        assert.strictEqual(holdStop.frictionG, 0);
        assert.strictEqual(holdStop.brakeHold, true);

        const r = new OverlayRenderer({ allowPanel: true });
        const model = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPerKwh: null, fuelLPer100km: null, isDfco: false },
            telemetry: { speedKmh: 45, rpm: 0, hvKw: -20, soc: 65, battTempC: 24, oilTempC: 50, coolantTempC: 75, stage: 'D', program: 'D', gear: 4, frictionG: 0.22 },
        };
        r.render(model, { enabled: true, brakeIndicator: 'bar_num' }, 4000);
        const br = r.layers.brake_rail;
        assert.strictEqual(br.visible, true);
        assert.strictEqual(br.rect.y + 21, 630, 'brake_rail segments must sit lowered at world y=630..637');
        assert(br.rect.x + 294 <= 1576, 'brake_rail right edge must clear CHARGE needle arc');
        const rightOff = (24 * br.rect.w + (br.rect.w - 8)) * 4;
        const leftOff = (24 * br.rect.w + 10) * 4;
        assert(br.cv.d[rightOff] > 200 && br.cv.d[rightOff + 3] === 255, 'rightmost segment must light up first');
        assert(br.cv.d[leftOff] < 80 && br.cv.d[leftOff + 3] === 125, 'leftmost unlit segment must stay dim visible');

        r.render(model, { enabled: true, brakeIndicator: 'bar_only' }, 4100);
        let topPx = 0;
        for (let py = 0; py < 18; py++) {
            for (let px = 0; px < br.rect.w; px++) {
                if (br.cv.d[(py * br.rect.w + px) * 4 + 3] > 0) topPx++;
            }
        }
        assert.strictEqual(topPx, 0, 'bar_only must omit numeric g text');

        // Stationary brakeHold renders 1 lit segment and zero fake g text even in bar_num mode
        model.telemetry.speedKmh = 0;
        model.telemetry.frictionG = 0;
        model.telemetry.brakeHold = true;
        r.render(model, { enabled: true, brakeIndicator: 'bar_num' }, 4200);
        assert.strictEqual(r.lastSummary.brakeLit, 1);
        let holdTopPx = 0;
        for (let py = 0; py < 18; py++) {
            for (let px = 0; px < br.rect.w; px++) {
                if (br.cv.d[(py * br.rect.w + px) * 4 + 3] > 0) holdTopPx++;
            }
        }
        assert.strictEqual(holdTopPx, 0, 'stationary brakeHold must not show fake g text');

        assert.strictEqual(resolveCornerRightMode('auto', { vehicleType: 'phev' }, { soc12: 86, soc: 68 }, true), 'soc12');
        assert.strictEqual(resolveCornerRightMode('auto', { vehicleType: 'phev' }, { v12: 14.1, soc: 68 }, true), 'v12');
        assert.strictEqual(resolveCornerRightMode('auto', { vehicleType: 'phev' }, { soc: 68 }, false), 'soc');
        assert.strictEqual(resolveCornerRightMode('soc12', { vehicleType: 'ice' }, {}), 'soc12');
        assert.strictEqual(resolveCornerRightMode('soc', { vehicleType: 'phev' }, {}), 'soc');
        assert.strictEqual(resolveCornerRightMode('batt', { vehicleType: 'phev' }, {}), 'batt');
        assert.strictEqual(resolveCornerRightMode('auto', { vehicleType: 'ice' }, { iatC: 28 }), 'iat');
        assert.strictEqual(resolveCornerRightMode('auto', { vehicleType: 'ice' }, { soc12: 82, iatC: 28 }), 'soc12');
    });

    /* 9. Real DidReader + SignalHub UDS Byte-Frame + FastKw + Self-Healing SME Wake Test */
    await test('SignalHub + DidReader + FastKw decode UDS bytes, write eDrive wanted IPC & auto-recover from silent SME', async () => {
        // Verify FastKw RLS needle-to-kW interpolation bridges UDS gaps smoothly
        const fkw = new FastKw();
        fkw.needle(20, 0, 1000);
        fkw.reading(15.6, 1250);
        fkw.needle(0, 40, 1500);
        fkw.reading(-21.4, 1750);
        fkw.needle(10, 0, 2000);
        fkw.reading(8.1, 2250);
        fkw.needle(20, 0, 2600);
        const estKw = fkw.now(2700);
        assert(typeof estKw === 'number' && estKw > 12 && estKw < 19, 'FastKw expected ~15.6 kW, got ' + estKw);

        const tmpWanted = path.join(os.tmpdir(), 'edrive-wanted-' + process.pid + '.json');
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        let smeSilent = false;
        let wokeCount = 0;
        const fakeDiag = {
            available: true,
            busy: 0,
            stats: { sent: 0, replies: 0, missed: 0, blocked: 0 },
            silent: (ecu) => (ecu === 7 ? smeSilent : false),
            wake: (ecu) => { if (ecu === undefined || ecu === 7) { smeSilent = false; wokeCount++; } },
            cancel: () => {},
            async physical(ecu, sid, payload) {
                if (ecu === 7 && smeSilent) return null;
                fakeDiag.stats.sent++;
                fakeDiag.stats.replies++;
                if (sid === 0x22) {
                    const did = ((payload[0] << 8) | payload[1]).toString(16).toUpperCase().padStart(4, '0');
                    // SME 0x07: DDBC = 73.5% (735 = 0x02DF), DDB4 = 355.00V (35500 = 0x8AAC), DD69 = -40.00A (-4000 = 0xFFFFF060) => +14.20 kW
                    if (ecu === 7 && did === 'DDBC') return [0x62, 0xDD, 0xBC, 0x02, 0xDF];
                    if (ecu === 7 && did === 'DDB4') return [0x62, 0xDD, 0xB4, 0x8A, 0xAC];
                    if (ecu === 7 && did === 'DD69') return [0x62, 0xDD, 0x69, 0xFF, 0xFF, 0xF0, 0x60];
                    if (ecu === 7 && did === 'DDC0') return [0x62, 0xDD, 0xC0, 0x09, 0x60, 0x09, 0xC4, 0x09, 0x92]; // avg = 24.50C
                    if (ecu === 18 && did === 'F442') return [0x62, 0xF4, 0x42, 0x37, 0x14]; // 14.100V
                    if (ecu === 24 && did === '6000') return [0x62, 0x60, 0x00, 122]; // 82C
                    if (ecu === 18 && did === 'F40F') return [0x62, 0xF4, 0x0F, 68]; // 28C
                }
                return null;
            },
        };

        const ctxStub = {
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: appSpec,
            settings: { values: { demo: 'off', vehicle: 'auto' }, get: (k) => (k === 'demo' ? 'off' : (k === 'enabled' ? true : 'auto')) },
            signals: null,
        };
        const hub = new SignalHub(ctxStub, {
            diagLink: fakeDiag,
            ipcDir: path.join(os.tmpdir(), 'nonexistent-ipc-' + process.pid),
            edriveWantedPath: tmpWanted,
        });
        hub.start();
        await hub.pollNow();
        const snap = hub.snapshot(Date.now());

        // Simulate transient gateway contention muting SME, then verify pollNow() / wakeUds() un-silences SME
        smeSilent = true;
        await hub.pollNow();
        assert.strictEqual(smeSilent, false, 'pollNow/wakeUds must clear silent SME state');
        assert(wokeCount >= 2);
        const wantedJson = JSON.parse(fs.readFileSync(tmpWanted, 'utf8'));
        assert.strictEqual(wantedJson.power, true);
        assert.strictEqual(wantedJson.soc, true);

        hub.stop();
        try { fs.unlinkSync(tmpWanted); } catch (e) { /* ignore */ }

        assert.strictEqual(snap.demo, false);
        assert.strictEqual(snap.smeAnswered, true);
        assert(Math.abs(snap.soc - 73.5) < 0.05, 'expected UDS SoC 73.5%, got ' + snap.soc);
        assert(Math.abs(snap.hvKw - 14.2) < 0.05, 'expected UDS HV power +14.2 kW, got ' + snap.hvKw);
        assert(Math.abs(snap.battTempC - 24.5) < 0.05, 'expected UDS cellT avg 24.5C, got ' + snap.battTempC);
        assert(Math.abs(snap.v12 - 14.1) < 0.05, 'expected UDS 12V 14.1V, got ' + snap.v12);
        assert.strictEqual(snap.gearboxOilC, 82);
        assert.strictEqual(snap.iatC, 28);
    });

    /* 10. Live Binary Socket Protocol: Default 0x203 Active + Legacy 0x202 Power-Gauge Conflict Guard */
    await test('Live cluster-render socket protocol: default 0x203 works out-of-the-box & legacy 0x202 is blocked', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-ov-test-'));
        const confDir = path.join(tmpDir, 'conf');
        fs.mkdirSync(confDir);
        const wazeFile = path.join(tmpDir, 'waze-status.json');
        const sockPath = path.join(tmpDir, 'cr.sock');

        const recorded = { layers: [], frames: [], ops: [] };
        function attachServerWireHandler(sock) {
            let buf = Buffer.alloc(0);
            sock.on('data', (chunk) => {
                buf = Buffer.concat([buf, chunk]);
                while (buf.length >= 5) {
                    const len = buf.readUInt32LE(0);
                    if (buf.length < 4 + len) break;
                    const type = buf[4];
                    const body = buf.slice(5, 4 + len);
                    buf = buf.slice(4 + len);
                    if (type === 0x4a) {
                        const m = JSON.parse(body.toString('utf8'));
                        recorded.ops.push(m);
                        if (m.op === 'hello') {
                            const ev = Buffer.from(JSON.stringify({ ev: 'hello', backend: 'test', targets: 'hud panel map', proto: 1 }), 'utf8');
                            const msg = Buffer.alloc(5 + ev.length);
                            msg.writeUInt32LE(ev.length + 1, 0);
                            msg[4] = 0x4a;
                            ev.copy(msg, 5);
                            sock.write(msg);
                        } else if (m.op === 'layer') {
                            recorded.layers.push(m);
                        }
                    } else if (type === 0x46) {
                        recorded.frames.push({ ref: body.readUInt32LE(0), rects: body.readUInt16LE(12), bytes: body.length });
                    }
                }
            });
        }

        const server = net.createServer(attachServerWireHandler);
        const serverBound = await new Promise((resolve) => {
            server.once('error', () => resolve(false));
            server.listen(sockPath, () => resolve(true));
        });
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));

        const canConnectUnix = !serverBound ? false : await new Promise((resolve) => {
            const c = net.connect(sockPath, () => { c.destroy(); resolve(true); });
            c.on('error', () => resolve(false));
        });

        let CustomCR = ClusterRender;
        if (!canConnectUnix) {
            CustomCR = class InMemoryClusterRender extends ClusterRender {
                _open() {
                    if (this.closed || this.sock) return;
                    const clientEnd = new EventEmitter();
                    const serverEnd = new EventEmitter();
                    clientEnd.write = (buf) => { setImmediate(() => serverEnd.emit('data', Buffer.from(buf))); return true; };
                    serverEnd.write = (buf) => { setImmediate(() => clientEnd.emit('data', Buffer.from(buf))); return true; };
                    clientEnd.destroy = () => {
                        setImmediate(() => {
                            clientEnd.emit('close');
                            serverEnd.emit('close');
                        });
                    };
                    serverEnd.destroy = clientEnd.destroy;
                    attachServerWireHandler(serverEnd);
                    this.sock = clientEnd;
                    this.blocked = false;
                    this.connected = false;
                    this.inbuf = Buffer.alloc(0);
                    clientEnd.on('connect', () => {
                        this.connected = true;
                        this._send({ op: 'hello', app: this.app, proto: 1 });
                    });
                    clientEnd.on('data', (d) => { if (this.sock === clientEnd) this._data(d); });
                    clientEnd.on('close', () => { if (this.sock === clientEnd) { this.sock = null; this.ready = false; this.connected = false; } });
                    setImmediate(() => clientEnd.emit('connect'));
                }
            };
        }

        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'idle', target: 'map' }));
        const prevBench = process.env.CLUSTER_METRICS_BENCH;
        delete process.env.CLUSTER_METRICS_BENCH;

        const modelA = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: { speedKmh: 70, rpm: 0, hvKw: 14.2, soc: 68, battTempC: 23, stage: 'D', program: 'D', gear: 5, navRouteActive: false, navHasLanes: false },
        };

        // Phase A1: Default 'panel_only' activates all 5 outer zones + right_widget (6 panel layers) + 3-line HUD!
        assert.strictEqual(inspectClusterSlotConfig(confDir).safe, true);
        assert.strictEqual(inspectClusterSlotConfig(confDir).conflictSlot, false);
        const rDefault = new OverlayRenderer({ ClusterRender: CustomCR, socketPath: sockPath, confDir, wazeStatusPath: wazeFile, allowPanel: false });
        rDefault.connect();
        await wait(60);
        const fullCfg = {
            enabled: true, gearDisplay: 'next_to_d',
            belowSpeedLine1: 'efficiency', belowSpeedLine2: 'power',
            hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake',
        };
        rDefault.render(modelA, fullCfg, 5000);
        await wait(60);

        assert.strictEqual(recorded.layers.filter((l) => l.target === 'panel' && (!l.kind || l.kind === 'image')).length, 7, 'when crHostMask is absent, fullview_dials falls back to native and activates 5 outer zones + hv_soc_gauge + right_widget (auto-hiding speed)');
        assert.strictEqual(recorded.layers.some((l) => l.target === 'panel' && l.kind === 'effect'), false, 'must never create blackening overlay effect layers');
        assert(rDefault.layerCount() <= 16);
        assert(rDefault.pixelBytesTotal() < 3.5 * 1024 * 1024);

        const firstFrames = recorded.frames.length;
        rDefault.render(modelA, fullCfg, 5250);
        await wait(40);
        assert.strictEqual(recorded.frames.length, firstFrames, 'identical render must send zero frames');

        modelA.telemetry.gear = 6;
        rDefault.render(modelA, fullCfg, 5500);
        await wait(40);
        assert.strictEqual(recorded.frames.length, firstFrames + 2);

        // Retired clusterSlotMode ('auto'/'map_only') always keeps full panel & right_widget enabled
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'showing', target: 'map' }));
        rDefault.render(modelA, Object.assign({}, fullCfg, { clusterSlotMode: 'map_only' }), 5800);
        await wait(30);
        assert.strictEqual(rDefault.lastSummary.clusterSlotMode, 'panel_only');
        assert.strictEqual(rDefault.lastSummary.panelAllowed, true, 'retired clusterSlotMode must keep full panel 0x203 active');
        assert.strictEqual(rDefault.layers.below_speed.visible, true);
        assert.strictEqual(rDefault.layers.corner_left.visible, true);
        assert.strictEqual(rDefault.layers.corner_right.visible, true);
        assert.strictEqual(rDefault.layers.right_widget.visible, true);
        assert(!rDefault.layers.map_speed || !rDefault.layers.map_speed.visible);
        assert(!rDefault.layers.map_left || !rDefault.layers.map_left.visible);
        assert(!rDefault.layers.map_right || !rDefault.layers.map_right.visible);
        assert.strictEqual(rDefault.layers.corner_left.rect.x, 8, 'outer corner_left stays in original rim position');

        // Phase A3: HUD navigation auto-yield -> active route unmaps hud_main (0x323) so KOMBI4 restores BMW HUD directions (0x300)
        modelA.telemetry.navRouteActive = true;
        rDefault.render(modelA, Object.assign({}, fullCfg, { hudNavMode: 'yield_route' }), 6300);
        await wait(30);
        assert.strictEqual(rDefault.lastSummary.hudYieldedToNav, true);
        assert.strictEqual(rDefault.layers.hud_main.visible, false, 'HUD must yield 0x323 during active navigation route');
        rDefault.render(modelA, { enabled: true, hudNavMode: 'keep', hudLine1: 'efficiency', hudLine2: 'soc', hudLine3: 'temps' }, 6400);
        await wait(30);
        assert.strictEqual(rDefault.layers.hud_main.visible, true, 'hudNavMode=keep must keep HUD visible');
        modelA.telemetry.navRouteActive = false;
        rDefault.close();

        // Phase B: Legacy local.conf with panel_slot = 0x202 -> blocked to protect BMW Power Gauge & Media!
        recorded.layers.length = 0;
        recorded.frames.length = 0;
        fs.writeFileSync(path.join(confDir, 'cluster-render.local.conf'), 'panel_slot = 0x202\n');
        const stConflict = inspectClusterSlotConfig(confDir);
        assert.strictEqual(stConflict.safe, false);
        assert.strictEqual(stConflict.conflictSlot, true);

        const rConflict = new OverlayRenderer({ ClusterRender: CustomCR, socketPath: sockPath, confDir, wazeStatusPath: wazeFile, allowPanel: false });
        rConflict.connect();
        await wait(60);
        rConflict.render(modelA, Object.assign({}, fullCfg, { clusterSlotMode: 'panel_only' }), 7000);
        await wait(60);
        assert.strictEqual(recorded.layers.some((l) => l.target === 'panel'), false, 'must NOT map panel onto slot 0x202');
        assert.strictEqual(recorded.layers.some((l) => l.target === 'hud'), true);
        const mapLayer = recorded.layers.find((l) => l.target === 'map');
        assert(mapLayer && mapLayer.contend === 0);
        rConflict.close();

        if (prevBench !== undefined) process.env.CLUSTER_METRICS_BENCH = prevBench;
        if (serverBound) await new Promise((resolve) => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 11. End-to-End Built App Runtime in hu-stub.js (3-Tab Native Settings + Widget Checkboxes + DIAG) */
    await test('End-to-end built app runtime in hu-stub.js (3-tab General/Cluster/HUD + DIAG screen)', async () => {
        const stageDir = path.join(ROOT, 'dist', 'id7_cockpit_plus');
        if (!fs.existsSync(path.join(stageDir, 'source', 'package.json'))) {
            if (process.env.CI || process.env.REQUIRE_DIST === '1') {
                throw new Error('Missing built bundle dist/id7_cockpit_plus (run build.py --stub-sdk id7_cockpit_plus first)');
            }
            console.log('  SKIP built RHMI/hu-stub runtime verification (dist/id7_cockpit_plus not built locally without Python 3)');
            return;
        }
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-plus-hu-'));
        const dataDir = path.join(tmpDir, 'data');
        const ipcDir = path.join(tmpDir, 'ipc');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ clusterProfile: 'm_compat' }), 'utf8');
        fs.mkdirSync(ipcDir, { recursive: true });

        // Verify built uiDescription.json uses BMW's native full-width LT_State_Wide across all screens
        const uiXml = fs.readFileSync(path.join(stageDir, 'rhmiData', 'uiDescription', 'application.xml'), 'utf8');
        const wideMatches = uiXml.match(/widget="LT_State_Wide"/g) || [];
        assert(wideMatches.length >= 6, 'MAIN, GENERAL, CLUSTER, COCKPIT_NAV, HUD, and DIAG must all use native LT_State_Wide');
        assert(uiXml.indexOf('widget="LT_CheckBox_1Row"') >= 0, 'CLUSTER/GENERAL must include native BMW checkbox switches');
        const uiDesc = JSON.parse(fs.readFileSync(path.join(stageDir, 'rhmiData', 'uiDescription', 'uiDescription.json'), 'utf8'));
        assert(uiDesc.containers && Object.values(uiDesc.containers).some((c) => c.name === 'GENERAL'));
        assert(uiDesc.containers && Object.values(uiDesc.containers).some((c) => c.name === 'CLUSTER'));
        assert(uiDesc.containers && Object.values(uiDesc.containers).some((c) => c.name === 'COCKPIT_NAV'));
        assert(uiDesc.containers && Object.values(uiDesc.containers).some((c) => c.name === 'HUD'));
        const clusterCont = Object.values(uiDesc.containers).find((c) => c.name === 'CLUSTER');
        const chgComp = Object.values(clusterCont.components).find((c) => c.name === 'WIDGET_CHARGING');
        assert(chgComp && chgComp.type === 'checkBox', 'CLUSTER must include WIDGET_CHARGING checkbox');

        const enStrings = fs.readFileSync(path.join(stageDir, 'rhmiData', 'strings', 'en_GB.json'), 'utf8');
        assert(enStrings.indexOf('github.com/') >= 0, 'Settings footer must link to GitHub repository');
        assert.strictEqual(enStrings.toLowerCase().indexOf('cauliflowermossgrape'), -1, 'No cauliflowermossgrape link in UI strings');

        const prevIpc = process.env.CLUSTER_INFO_DIR;
        const prevSock = process.env.COCKPIT_PLUS_SOCKET;
        const prevBench = process.env.COCKPIT_PLUS_BENCH;
        process.env.CLUSTER_INFO_DIR = ipcDir;
        process.env.COCKPIT_PLUS_SOCKET = path.join(tmpDir, 'unused.sock');
        process.env.COCKPIT_PLUS_BENCH = '1';

        const errors = [];
        const cellsUpdated = {};
        const log = { info: () => {}, warn: () => {}, error: (...a) => errors.push(a.join(' ')), debug: () => {} };
        const hu = headUnit(stageDir, { live: true, dataDir, log });
        const origCells = hu.ui.cells;
        hu.ui.cells = (name, row, obj) => {
            cellsUpdated[name] = obj;
            return origCells(name, row, obj);
        };
        const enabledStates = {};
        const origEnabled = hu.ui.enabled;
        hu.ui.enabled = (name, flag) => {
            enabledStates[name] = Boolean(flag);
            return origEnabled ? origEnabled(name, flag) : undefined;
        };

        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        try {
            hu.start();
            await wait(120);
            assert.strictEqual(errors.length, 0, 'startup must produce zero errors: ' + errors.join('; '));
            assert.strictEqual(hu.settings.get('clusterProfile'), undefined, 'legacy clusterProfile must be cleared on startup');
            assert(!fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8').includes('clusterProfile'), 'settings.json must strip legacy clusterProfile');
            assert(cellsUpdated.STATUS_SUMMARY, 'STATUS_SUMMARY native row must populate on MAIN');
            assert(cellsUpdated.TAB_GENERAL && cellsUpdated.TAB_CLUSTER && cellsUpdated.TAB_HUD, 'MAIN 3 setting category tabs must populate');

            // Navigate across General, Cluster, and HUD screens and exercise switches/checkboxes/dropdowns
            hu.ui.comp('TAB_GENERAL').emit('action', {});
            await wait(20);
            assert(hu.stack.includes('GENERAL'), 'TAB_GENERAL must open GENERAL page');
            hu.ui.comp('SET_ENABLED').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('enabled'), false);
            hu.ui.comp('SET_ENABLED').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('enabled'), true);

            hu.ui.comp('TAB_GENERAL').emit('action', {});
            await wait(15);
            hu.ui.comp('SET_UILANGUAGE').emit('action', { row: 1 }); // 'pl'
            await wait(15);
            assert.strictEqual(hu.settings.get('uiLanguage'), 'pl');
            hu.ui.comp('SET_UILANGUAGE').emit('action', { row: 0 }); // 'en'
            await wait(15);
            assert.strictEqual(hu.settings.get('uiLanguage'), 'en');
            hu.ui.comp('TAB_CLUSTER').emit('action', {});
            await wait(20);
            assert(hu.stack.includes('CLUSTER'), 'TAB_CLUSTER must open CLUSTER page');
            assert(!Object.values(clusterCont.components).some((c) => c.name === 'SET_CLUSTERSLOTMODE'), 'clusterSlotMode must be removed from UI');
            assert(!Object.values(clusterCont.components).some((c) => c.name === 'SET_CLUSTERPROFILE'), 'clusterProfile must be removed from UI');
            assert.strictEqual(hu.settings.get('gearFontSize'), '2', 'gearFontSize must default to 200% ("2")');
            assert.strictEqual(enabledStates.SET_GEARFONTSIZE, false, 'SET_GEARFONTSIZE must start disabled when gearDisplay is off');
            hu.ui.comp('SET_GEARDISPLAY').emit('action', { row: 0 }); // 'below_speed'
            await wait(15);
            assert.strictEqual(hu.settings.get('gearDisplay'), 'below_speed');
            assert.strictEqual(enabledStates.SET_GEARFONTSIZE, true, 'SET_GEARFONTSIZE must enable when gearDisplay is below_speed');
            hu.ui.comp('SET_GEARDISPLAY').emit('action', { row: 1 }); // 'next_to_d'
            await wait(15);
            assert.strictEqual(hu.settings.get('gearDisplay'), 'next_to_d');
            assert.strictEqual(enabledStates.SET_GEARFONTSIZE, false, 'SET_GEARFONTSIZE must disable when gearDisplay is next_to_d');
            hu.ui.comp('SET_GEARDISPLAY').emit('action', { row: 2 }); // back to 'off'
            await wait(15);
            assert.strictEqual(hu.settings.get('gearDisplay'), 'off');
            assert.strictEqual(enabledStates.SET_GEARFONTSIZE, false, 'SET_GEARFONTSIZE must stay disabled when gearDisplay is off');
            hu.ui.comp('SET_CORNERRIGHTDISPLAY').emit('action', { row: 2 }); // 'batt'
            await wait(15);
            assert.strictEqual(hu.settings.get('cornerRightDisplay'), 'batt');
            hu.ui.comp('SET_CORNERRIGHTDISPLAY').emit('action', { row: 0 }); // 'auto' -> soc
            await wait(15);
            assert.strictEqual(hu.settings.get('cornerRightDisplay'), 'auto');
            hu.ui.comp('SET_WIDGETTRIP').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('widgetTrip'), false);
            hu.ui.comp('SET_WIDGETTRIP').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('widgetTrip'), true);
            hu.ui.comp('SET_WIDGETMEDIA').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('widgetMedia'), false);
            hu.ui.comp('SET_WIDGETMEDIA').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('widgetMedia'), true);

            // Interactive free-positioning studio (LAYOUT_POS) & zero duplicated setting keys across menus
            const seenMenuKeys = new Set();
            const rawAppSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
            (rawAppSpec.screens || []).forEach((sc) => {
                (sc.settings || []).forEach((ent) => {
                    if (typeof ent === 'string') {
                        assert(!seenMenuKeys.has(ent), 'Setting key duplicated across menus: ' + ent + ' (in ' + sc.name + ')');
                        seenMenuKeys.add(ent);
                    }
                });
            });
            hu.ui.comp('BTN_LAYOUT_POS').emit('action', {});
            await wait(20);
            assert(hu.stack.includes('LAYOUT_POS'), 'BTN_LAYOUT_POS must open LAYOUT_POS studio');
            hu.ui.comp('SET_POSSTEP').emit('action', { row: 0 }); // Fine 2 px
            await wait(15);
            hu.ui.comp('BTN_POS_RIGHT').emit('action', {});
            hu.ui.comp('BTN_POS_UP').emit('action', {});
            await wait(20);
            assert.strictEqual(hu.settings.get('turnCardNudgeX'), 2);
            assert.strictEqual(hu.settings.get('turnCardNudgeY'), -2);
            hu.ui.comp('SET_POSSTEP').emit('action', { row: 2 }); // Fast 30 px
            await wait(15);
            hu.ui.comp('BTN_POS_RIGHT').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('turnCardNudgeX'), 32);
            hu.ui.comp('BTN_POS_RESET_ONE').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('turnCardNudgeX'), 0);
            assert.strictEqual(hu.settings.get('turnCardNudgeY'), 0);
            hu.ui.comp('SET_POSSTEP').emit('action', { row: 0 }); // Fine 2 px
            await wait(15);
            const posTargetOpts = rawAppSpec.settings.find((x) => x.key === 'posTarget').options;
            const yanBarRow = posTargetOpts.findIndex((o) => o[0] === 'yanosik_bar');
            assert(yanBarRow >= 0, 'posTarget must include yanosik_bar');
            hu.ui.comp('SET_POSTARGET').emit('action', { row: yanBarRow });
            await wait(15);
            assert.strictEqual(hu.settings.get('posTarget'), 'yanosik_bar');
            assert(cellsUpdated.POS_STATUS.Text1stRow.indexOf('Ostrze') >= 0, 'POS_STATUS must show Yanosik target label');
            hu.ui.comp('BTN_POS_RIGHT').emit('action', {});
            hu.ui.comp('BTN_POS_DOWN').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeX'), 2);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeY'), 2);
            hu.ui.comp('BTN_POS_UP').emit('action', {});
            hu.ui.comp('BTN_POS_UP').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeY'), 0, 'yanosikBarNudgeY must clamp at >= 0');
            hu.ui.comp('BTN_POS_RESET_ONE').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeX'), 0);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeY'), 0);
            hu.ui.comp('BTN_POS_RIGHT').emit('action', {});
            hu.ui.comp('BTN_POS_DOWN').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeX'), 2);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeY'), 2);
            hu.ui.comp('BTN_POS_RESET_ALL').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeX'), 0);
            assert.strictEqual(hu.settings.get('yanosikBarNudgeY'), 0);
            const hudYanRow = posTargetOpts.findIndex((o) => o[0] === 'hud_yanosik');
            assert(hudYanRow >= 0, 'posTarget must include hud_yanosik');
            hu.ui.comp('SET_POSTARGET').emit('action', { row: hudYanRow });
            await wait(15);
            assert.strictEqual(hu.settings.get('posTarget'), 'hud_yanosik');
            assert(cellsUpdated.POS_STATUS.Text1stRow.indexOf('Ostrze') >= 0, 'POS_STATUS must show HUD Yanosik label');
            hu.ui.comp('BTN_POS_RIGHT').emit('action', {});
            hu.ui.comp('BTN_POS_DOWN').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeX'), 2);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeY'), 2);
            hu.ui.comp('SET_POSSTEP').emit('action', { row: 2 }); // Fast 30 px
            await wait(15);
            hu.ui.comp('BTN_POS_LEFT').emit('action', {});
            hu.ui.comp('BTN_POS_UP').emit('action', {});
            hu.ui.comp('BTN_POS_UP').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeX'), -16, 'hudYanosikNudgeX must clamp at >= -16');
            assert.strictEqual(hu.settings.get('hudYanosikNudgeY'), -2, 'hudYanosikNudgeY must clamp at >= -2');
            hu.ui.comp('BTN_POS_RESET_ONE').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeX'), 0);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeY'), 0);
            hu.ui.comp('BTN_POS_RIGHT').emit('action', {});
            hu.ui.comp('BTN_POS_DOWN').emit('action', {});
            await wait(15);
            hu.ui.comp('BTN_POS_RESET_ALL').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeX'), 0);
            assert.strictEqual(hu.settings.get('hudYanosikNudgeY'), 0);
            hu.ui.comp('SET_POSTARGET').emit('action', { row: 0 });
            hu.ui.comp('SET_POSSTEP').emit('action', { row: 1 }); // Standard 10 px
            await wait(15);

            // Navigate into COCKPIT_NAV and exercise Comfort Wings gauge selector enablement + Waze Turn Card / ETA
            hu.ui.comp('BTN_COCKPIT_NAV').emit('action', {});
            await wait(20);
            assert(hu.stack.includes('COCKPIT_NAV'), 'BTN_COCKPIT_NAV must open COCKPIT_NAV page');
            assert.strictEqual(hu.settings.get('comfortWingsGaugeType'), 'standard_260', 'comfortWingsGaugeType must default to standard_260');
            assert.strictEqual(enabledStates.SET_COMFORTWINGSGAUGETYPE, false, 'SET_COMFORTWINGSGAUGETYPE must stay disabled until mapHostMode === comfort_wings');
            hu.ui.comp('SET_MAPHOSTMODE').emit('action', { row: 2 }); // 'comfort_wings'
            await wait(15);
            assert.strictEqual(hu.settings.get('mapHostMode'), 'comfort_wings');
            assert.strictEqual(enabledStates.SET_COMFORTWINGSGAUGETYPE, true, 'SET_COMFORTWINGSGAUGETYPE must enable when mapHostMode === comfort_wings');
            hu.ui.comp('SET_COMFORTWINGSGAUGETYPE').emit('action', { row: 1 }); // 'm_style_330'
            await wait(15);
            assert.strictEqual(hu.settings.get('comfortWingsGaugeType'), 'm_style_330');
            hu.ui.comp('SET_COMFORTWINGSGAUGETYPE').emit('action', { row: 0 }); // 'standard_260'
            await wait(15);
            assert.strictEqual(hu.settings.get('comfortWingsGaugeType'), 'standard_260');
            hu.ui.comp('SET_MAPHOSTMODE').emit('action', { row: 0 }); // back to 'fullview_dials'
            await wait(15);
            assert.strictEqual(hu.settings.get('mapHostMode'), 'fullview_dials');
            assert.strictEqual(enabledStates.SET_COMFORTWINGSGAUGETYPE, false, 'SET_COMFORTWINGSGAUGETYPE must disable again when leaving comfort_wings');
            assert.strictEqual(hu.settings.get('yanosikAlerts'), true, 'yanosikAlerts must default to true');
            assert.strictEqual(hu.settings.get('hudYanosik'), true, 'hudYanosik must default to true');
            assert.strictEqual(hu.settings.get('wazeTurnEta'), false, 'wazeTurnEta must default to false');
            assert.strictEqual(enabledStates.SET_WAZETURNETA, false, 'SET_WAZETURNETA must be locked while yanosikAlerts is on');
            assert.strictEqual(enabledStates.SET_HUDYANOSIK, true, 'SET_HUDYANOSIK must be enabled while yanosikAlerts is on');
            hu.ui.comp('SET_HUDYANOSIK').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('hudYanosik'), false);
            hu.ui.comp('SET_HUDYANOSIK').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('hudYanosik'), true);
            hu.ui.comp('SET_YANOSIKALERTS').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('yanosikAlerts'), false);
            assert.strictEqual(enabledStates.SET_HUDYANOSIK, false, 'SET_HUDYANOSIK must disable when yanosikAlerts is off');
            assert.strictEqual(enabledStates.SET_WAZETURNETA, true, 'SET_WAZETURNETA must unlock once yanosikAlerts is turned off');
            hu.ui.comp('SET_WAZETURNETA').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('wazeTurnEta'), true);
            assert.strictEqual(enabledStates.SET_YANOSIKALERTS, false, 'SET_YANOSIKALERTS must lock while wazeTurnEta is on');
            assert.strictEqual(enabledStates.SET_HUDYANOSIK, false, 'SET_HUDYANOSIK must lock while wazeTurnEta is on');
            hu.ui.comp('SET_WAZETURNETA').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('wazeTurnEta'), false);
            hu.ui.comp('SET_WAZETURNETA').emit('action', {});
            await wait(15);
            assert.strictEqual(hu.settings.get('wazeTurnEta'), true);

            hu.ui.comp('TAB_HUD').emit('action', {});
            await wait(20);
            assert(hu.stack.includes('HUD'), 'TAB_HUD must open HUD page');
            assert.strictEqual(hu.settings.get('hudMode'), 'all', 'hudMode must default to all');
            assert.strictEqual(fs.readFileSync(process.env.COCKPIT_HUD_MAP_PATH, 'utf8').trim(), 'allow');
            hu.ui.comp('SET_HUDMODE').emit('action', { row: 1 }); // 'yanosik_only'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudMode'), 'yanosik_only');
            assert.strictEqual(enabledStates.SET_HUDNAVMODE, false, 'yanosik_only disables SET_HUDNAVMODE');
            assert.strictEqual(enabledStates.SET_HUDHEADWAY, false, 'yanosik_only disables SET_HUDHEADWAY');
            assert.strictEqual(enabledStates.SET_HUDLINE1, false, 'yanosik_only disables SET_HUDLINE1');
            assert.strictEqual(fs.readFileSync(process.env.COCKPIT_HUD_MAP_PATH, 'utf8').trim(), 'off');
            hu.ui.comp('SET_HUDMODE').emit('action', { row: 2 }); // 'guidance_only'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudMode'), 'guidance_only');
            assert.strictEqual(enabledStates.SET_HUDNAVMODE, true, 'guidance_only enables SET_HUDNAVMODE');
            assert.strictEqual(enabledStates.SET_HUDHEADWAY, false, 'guidance_only disables SET_HUDHEADWAY');
            assert.strictEqual(fs.readFileSync(process.env.COCKPIT_HUD_MAP_PATH, 'utf8').trim(), 'off');
            hu.ui.comp('SET_HUDMODE').emit('action', { row: 3 }); // 'map_only'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudMode'), 'map_only');
            assert.strictEqual(enabledStates.SET_HUDNAVMODE, false, 'map_only disables SET_HUDNAVMODE');
            assert.strictEqual(fs.readFileSync(process.env.COCKPIT_HUD_MAP_PATH, 'utf8').trim(), 'allow');
            hu.ui.comp('SET_HUDMODE').emit('action', { row: 4 }); // 'off'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudMode'), 'off');
            assert.strictEqual(fs.readFileSync(process.env.COCKPIT_HUD_MAP_PATH, 'utf8').trim(), 'off');
            hu.ui.comp('SET_HUDMODE').emit('action', { row: 0 }); // 'all'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudMode'), 'all');
            assert.strictEqual(enabledStates.SET_HUDNAVMODE, true);
            assert.strictEqual(enabledStates.SET_HUDHEADWAY, true);
            assert.strictEqual(fs.readFileSync(process.env.COCKPIT_HUD_MAP_PATH, 'utf8').trim(), 'allow');
            hu.ui.comp('SET_HUDNAVMODE').emit('action', { row: 1 }); // 'own_nav_keep'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudNavMode'), 'own_nav_keep');
            hu.ui.comp('SET_HUDNAVMODE').emit('action', { row: 2 }); // 'yield_lanes'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudNavMode'), 'yield_lanes');
            hu.ui.comp('SET_HUDNAVMODE').emit('action', { row: 0 }); // 'own_nav_minimap'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudNavMode'), 'own_nav_minimap');
            hu.ui.comp('SET_HUDLINE3').emit('action', { row: 1 }); // 'soc'
            await wait(15);
            assert.strictEqual(hu.settings.get('hudLine3'), 'soc');

            // Open native DIAG screen via BTN_DIAG and verify all diagnostic rows populate including DIAG_HEADWAY & DIAG_CHARGING
            hu.ui.comp('BTN_DIAG').emit('action', {});
            await wait(80);
            assert(hu.stack.includes('DIAG'), 'BTN_DIAG must open native DIAG screen');
            ['DIAG_RENDER', 'DIAG_NAV', 'DIAG_WAZE', 'DIAG_WAZE_CAPTURE', 'DIAG_YANOSIK', 'DIAG_HEADWAY', 'DIAG_MEDIA', 'DIAG_CHARGING', 'DIAG_BRAKE_ECU', 'DIAG_POWERTRAIN', 'DIAG_BATTERY', 'DIAG_TEMPS', 'DIAG_CHASSIS', 'DIAG_UDS'].forEach((k) => {
                assert(cellsUpdated[k] && cellsUpdated[k].Text2ndRow, 'DIAG must populate ' + k);
            });
            assert(cellsUpdated.DIAG_YANOSIK.Text1stRow.indexOf('blocked_by_waze') >= 0,
                'DIAG_YANOSIK must report blocked_by_waze while wazeTurnEta is on: ' + cellsUpdated.DIAG_YANOSIK.Text1stRow);

            // Trigger on-demand UDS read button & 30s brake+nav probe button
            const prevProbeLog = process.env.CLUSTER_METRICS_PROBE_LOG;
            process.env.CLUSTER_METRICS_PROBE_LOG = path.join(tmpDir, 'ui-probe.log');
            hu.ui.comp('BTN_READ_NOW').emit('action', {});
            await wait(60);
            hu.ui.comp('BTN_PROBE_BRAKE').emit('action', {});
            await wait(80);
            if (prevProbeLog !== undefined) process.env.CLUSTER_METRICS_PROBE_LOG = prevProbeLog;
            else delete process.env.CLUSTER_METRICS_PROBE_LOG;

            // Feed live SOME/IP + IPC data
            fs.writeFileSync(path.join(ipcDir, 'edrive.json'), JSON.stringify({
                t: Date.now(), app: 'edrive_test', power: { kw: 15.5, old: false }, values: { soc: { pct: 74 } },
            }));
            hu.feed('de.bmw.infotainment.vehicle.Vehicle2', 'statusCarSpeed2', { speedVehicleCentreOfGravity: Math.round(72 / 0.015625) });
            hu.feed('de.bmw.infotainment.vehicle.CDS', 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: 0 });
            hu.feed('de.bmw.infrastructure.VehicleInformation', 'statusGearboxDrive', { statusActualGearDrive: 'G5', statusActualStageDrive: 'D' });
            hu.feed('de.bmw.infotainment.vehicle.CDS', 'statusEngineTemperature', { temperatureEngineDrive: 74 + 48, temperatureEngineOilDrive: 52 + 48 });
            await wait(620);
            assert(cellsUpdated.DIAG_BATTERY.Text2ndRow.indexOf('74.0%') >= 0, 'DIAG_BATTERY must show live 74.0% SoC');
            assert.strictEqual(errors.length, 0, 'runtime interactions must produce zero errors: ' + errors.join('; '));
        } finally {
            if (hu.ctx && typeof hu.ctx.stop === 'function') hu.ctx.stop();
            if (prevIpc !== undefined) process.env.CLUSTER_INFO_DIR = prevIpc; else delete process.env.CLUSTER_INFO_DIR;
            if (prevSock !== undefined) process.env.COCKPIT_PLUS_SOCKET = prevSock; else delete process.env.COCKPIT_PLUS_SOCKET;
            if (prevBench !== undefined) process.env.COCKPIT_PLUS_BENCH = prevBench; else delete process.env.COCKPIT_PLUS_BENCH;
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    /* 12. SOME/IP Signal Flag Compatibility Audit */
    await test('SOME/IP signal flags match MGU /etc/oap/someip/someip-interfaces.json (no getter requested on event-only fields)', () => {
        const appJson = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const sigs = appJson.signals || {};
        const EVENT_ONLY = {
            'de.bmw.chassis.VehicleStabilizationManagement': ['StabilizationManagement'],
            'de.bmw.powertrain.AcceleratorPedal': ['AngleAcceleratorPedal'],
            'de.bmw.infotainment.vehicle.Vehicle2': ['highVoltageStorageInfoToExternal'],
            'de.bmw.infrastructure.VehicleInformation': ['statusGearboxDrive', 'DataPowerTrain2'],
            'de.bmw.infotainment.misc.MDrive': ['dataDisplayGearbox'],
            'de.bmw.infrastructure.analytics.BasicDataSet': ['basicDataSet'],
            'de.bmw.infrastructure.EnvironmentalInformation': ['ExteriorTemperature'],
            'de.bmw.infotainment.lsc.LSCDataSink': ['statusHighVoltageStorage'],
            'de.bmw.infrastructure.VehicleCondition': ['VehicleCondition'],
            'de.bmw.body.Light': ['IndicatorSteeringColumn', 'IndicatorSteeringColumnComplete', 'StatusFunctionsIndicators'],
            'de.bmw.dass.GapVehicleAhead': ['GapVehicleDrivingAhead', 'DataFrontVehicle', 'DataFrontVehicleExtended'],
        };
        Object.keys(EVENT_ONLY).forEach((iface) => {
            const group = sigs[iface] || {};
            EVENT_ONLY[iface].forEach((field) => {
                if (field in group) {
                    assert.strictEqual(group[field], 's', iface + '.' + field + ' has no getter on MGU and must be "s"');
                }
            });
        });

        // When the local G30 master SOME/IP catalog dump is present (gitignored), audit every single
        // interface, instance, attribute (r/w/s), method, and broadcast in app.json against it!
        const g30CatPath = path.join(ROOT, 'design', 'resources', 'g30-someip-interfaces.json');
        if (fs.existsSync(g30CatPath)) {
            const rawLines = fs.readFileSync(g30CatPath, 'utf8').split(/\r?\n/);
            const jsonLine = rawLines.find((l) => l.trim().indexOf('{') === 0);
            const cat = JSON.parse(jsonLine);
            const ifaces = cat.interfaces || {};
            const instMap = cat.instanceIDs || {};
            Object.keys(sigs).forEach((iname) => {
                const inf = ifaces[iname];
                assert(inf, 'G30 catalog missing interface ' + iname);
                const spec = sigs[iname];
                const wantInst = spec._instances || '1';
                const availInsts = instMap[iname] || {};
                if (wantInst !== '*') {
                    assert(wantInst in availInsts, iname + ' instance "' + wantInst + '" missing in G30 catalog: ' + JSON.stringify(availInsts));
                }
                const catFields = inf.fields || {};
                const catMethods = inf.methods || {};
                const catEvents = inf.events || {};
                Object.keys(spec).forEach((k) => {
                    if (k === '_optional' || k === '_instances') return;
                    if (k === '_methods') {
                        spec._methods.forEach((m) => {
                            const md = catMethods[m];
                            assert(md && (md.id || md.methodId), iname + ' missing or zero-ID method ' + m);
                        });
                        return;
                    }
                    if (k === '_broadcasts') {
                        spec._broadcasts.forEach((b) => {
                            const ev = catEvents[b];
                            assert(ev && (ev.id || ev.eventId), iname + ' missing or zero-ID broadcast ' + b);
                        });
                        return;
                    }
                    const cf = catFields[k];
                    assert(cf, iname + ' missing field ' + k);
                    const flags = String(spec[k]);
                    // CRITICAL: MainApp's generateSomeipInterfaces treats { id: 0 } as NO getter/notifier/setter!
                    if (flags.indexOf('r') >= 0) {
                        assert(cf.getter && cf.getter.id, iname + '.' + k + ' requested "r" but getter.id is 0/missing on G30: ' + JSON.stringify(cf));
                    }
                    if (flags.indexOf('s') >= 0) {
                        assert(cf.notifier && cf.notifier.id, iname + '.' + k + ' requested "s" but notifier.id is 0/missing on G30: ' + JSON.stringify(cf));
                    }
                    if (flags.indexOf('w') >= 0) {
                        assert(cf.setter && cf.setter.id, iname + '.' + k + ' requested "w" but setter.id is 0/missing on G30: ' + JSON.stringify(cf));
                    }
                });
            });

            // Also audit the built source/manifest.json (with ${userId} -> 12252) exactly as MainApp's generateSomeipInterfaces does
            const builtManPath = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'manifest.json');
            if (fs.existsSync(builtManPath)) {
                const rawMan = fs.readFileSync(builtManPath, 'utf8').split('${userId}').join('12252');
                const builtMan = JSON.parse(rawMan);
                ['proxies', 'services'].forEach((sec) => {
                    const map = builtMan[sec] || {};
                    Object.keys(map).forEach((iname) => {
                        const inf = ifaces[iname];
                        assert(inf, 'built manifest ' + sec + ' missing interface in G30 catalog: ' + iname);
                        const spec = map[iname];
                        if (spec === '*') return;
                        const insts = Array.isArray(spec.instances) ? spec.instances : (spec.instances ? [spec.instances] : []);
                        insts.forEach((inst) => {
                            if (inst === '*') return;
                            assert(instMap[iname] && (inst in instMap[iname]), 'built manifest bad instance ' + iname + '[' + inst + ']');
                        });
                        Object.keys(spec.attributes || {}).forEach((attr) => {
                            const f = inf.fields && inf.fields[attr];
                            assert(f, 'built manifest missing field ' + iname + '.' + attr);
                            const fl = String(spec.attributes[attr]);
                            if (fl.indexOf('r') >= 0) assert(f.getter && f.getter.id, 'built manifest zero/missing getter.id on ' + iname + '.' + attr);
                            if (fl.indexOf('s') >= 0) assert(f.notifier && f.notifier.id, 'built manifest zero/missing notifier.id on ' + iname + '.' + attr);
                            if (fl.indexOf('w') >= 0) assert(f.setter && f.setter.id, 'built manifest zero/missing setter.id on ' + iname + '.' + attr);
                        });
                    });
                });
            }
        }
    });

    /* 13. HUD Navigation Re-Renderer + Non-Distance Intersection Mini-Map Auto-Yield */
    await test('HUD navigation re-renderer draws maneuvers/lanes in HUD_WINDOW and yields ONLY on mini-map (never distance)', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-nav-test-'));
        const crFile = path.join(tmpDir, 'status.txt');
        const wazeFile = path.join(tmpDir, 'waze.json');
        fs.writeFileSync(crFile, 'slot 0x300 status 2: 0x1000210 class 0 map 1\n'); // standard arrow scene, NOT mini-map
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'idle', target: 'map' }));

        assert.strictEqual(parseHudStatusText('slot 0x300 status 2: 0x1000210 class 0 map 1\n').miniMapScene, false);
        // Critical real-car fix #1: cached unmapped `0x1000200 ... map 0` beside active arrow `0x1000210 ... map 1` must NEVER trigger yield!
        assert.strictEqual(parseHudStatusText('slot 0x300 status 2: 0x1000210 class 1024 map 1, 0x1000200 class 1024 map 0\n').miniMapScene, false,
            'unmapped map 0 0x1000200 row alongside active arrow must NOT false-trigger dcsm_0x1000200');
        assert.strictEqual(parseHudStatusText('slot 0x300 status 0: 0x1000211 class 1024 map 0, 0x1000200 class 1024 map 0\n').miniMapScene, false);
        assert.strictEqual(parseHudStatusText('slot 0x300 status 2: 0x1000200 class 0 map 1\n').miniMapScene, true);
        // While 0x323 is shown on KOMBI4, parked mini-map scene with `map 3` (parked/invisible) DOES trigger yield!
        assert.strictEqual(parseHudStatusText('slot 0x300 status 1: 0x01000200 class 0 map 3\nslot 0x323 status 2: 0x010004f9 class 1 map 1\n').miniMapScene, true,
            'parked map 3 mini-map scene behind 0x323 must yield immediately');
        assert.strictEqual(parseHudStatusText('slot 0x330 status 2: 0x01000201 class 0 map 3\n').miniMapScene, true);

        // Verify startup order where conclusiveDart arrives before guidingProvider settles into 'BMW' preserves dart (no "waiting for turn")
        // AND passiveManeuver/nextIntersection decode cleanly, plus 5s noTurnFallback triggers if a BMW route truly lacks maneuver data!
        const ntBmw = new NavTracker({ crStatusPath: crFile, wazeStatusPath: wazeFile });
        ntBmw.feedField('guidance', 'guidanceState', 'ACTIVE', 1000);
        ntBmw.feedField('guidance', 'conclusiveDart', { maneuver: { intersection: { direction: 'SLIGHT_RIGHT', formattedDistance: { distance: '500', unit: 'FEET' } } } }, 1050);
        ntBmw.feedField('guidance', 'guidingProvider', 'CAR_PLAY', 1100);
        ntBmw.feedField('guidance', 'guidingProvider', 'NONE', 1150);
        const snapPreserved = ntBmw.snapshot(20000, 1200);
        assert(snapPreserved.show && snapPreserved.show.dir === 'SLIGHT_RIGHT', 'conclusiveDart must survive guidingProvider settling to BMW');

        const ntFallback = new NavTracker({ crStatusPath: crFile, wazeStatusPath: wazeFile });
        ntFallback.feedField('guidance', 'guidanceState', 'ACTIVE', 1000);
        ntFallback.feedField('guidance', 'guidingProvider', 'NONE', 1050);
        ntFallback.feedEvents({
            GuidanceEventListError: 'NO_ERROR',
            viewContent: [{ eventsInView: [{ passiveManeuver: { passiveManeuverType: 'JUNCTION', formattedDistance: { distance: '1.4', unit: 'MILE_US' }, description: { elements: [{ text: 'I-280 South' }] } } }] }],
        }, 1200, 1180);
        const snapPassive = ntFallback.snapshot(20000, 1250);
        assert(snapPassive.show && snapPassive.show.dir === 'STRAIGHT_ON' && snapPassive.show.road === 'South' &&
            Array.isArray(snapPassive.show.shields) && snapPassive.show.shields[0] &&
            snapPassive.show.shields[0].kind === 'interstate' && snapPassive.show.shields[0].num === '280',
            'passiveManeuver on highway must extract Interstate shield and draw straight guidance instead of waiting');

        // Empty route on BMW for >=5s triggers bmw_nav_fallback so stock HUD arrow takes over cleanly
        ntFallback.feedEvents({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [] }] }, 1500, 1480);
        assert.strictEqual(ntFallback.snapshot(25000, 7000).noTurnFallback, true, 'empty BMW turn list after 5s must trigger bmw_nav_fallback');
        assert.strictEqual(parseWazeHudShowing(JSON.stringify({ state: 'showing', target: 'hud' })), true);
        assert.strictEqual(parseWazeHudShowing(JSON.stringify({ state: 'showing', target: 'map', hud: 1, hud_state: 'showing' })), true);
        assert.strictEqual(parseWazeHudShowing(JSON.stringify({ state: 'idle', target: 'map', hud: 1, hud_state: 'idle' })), false);
        assert.strictEqual(parseWazeHudShowing(JSON.stringify({ state: 'showing', target: 'map' })), false);
        assert.strictEqual(HUD_NAV_W, 264);
        assert.strictEqual(HUD_NAV_H, 232);
        assert.strictEqual(HUD_ROAD_W, 544);
        assert.strictEqual(HUD_ROAD_H, 38);

        // Verify 544x38 full-width top road banner + Highway Green [14B] exit square + 264x232 maneuver/lane card
        const roadCv = new Canvas(HUD_ROAD_W, HUD_ROAD_H);
        assert.strictEqual(drawHudRoadBanner(roadCv, { exitBadge: '14B', road: 'San Tomas Expressway Northbound toward US-101' }), true);
        let greenExitPixels = 0, rightHalfRoadPixels = 0;
        for (let py = 0; py < HUD_ROAD_H; py++) {
            for (let px = 0; px < HUD_ROAD_W; px++) {
                const o = (py * HUD_ROAD_W + px) * 4;
                if (roadCv.d[o + 3] === 0) continue;
                if (px < 80 && roadCv.d[o + 1] > 110 && roadCv.d[o + 1] > roadCv.d[o] + 50 && roadCv.d[o + 1] > roadCv.d[o + 2] + 35) {
                    greenExitPixels++;
                }
                if (px > 300) rightHalfRoadPixels++;
            }
        }
        assert(greenExitPixels > 250, 'highway exit badge must paint authentic green square (#15803d), got ' + greenExitPixels);
        assert(rightHalfRoadPixels > 200, 'long road name must span across full 544px top row');

        const navCv = new Canvas(HUD_NAV_W, HUD_NAV_H);
        const samples = [
            { kind: 'turn', dir: 'LEFT', dist: '350', unit: 'ft', road: 'El Camino Real', lanes: { lanes: [{ follow: 'LEFT', follows: ['LEFT'], others: [], hi: true, info: 'NONE' }, { follow: 'NONE', follows: [], others: ['STRAIGHT_ON'], hi: false, info: 'NONE' }], rec: 0, markers: ['SOLID', 'DASHED', 'SOLID'] } },
            { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', exitBadge: '14B', geom: 'EXIT_RIGHT_TWO_WAY_FORK_TAKE_RIGHT_LEFT', dist: '0.4', unit: 'mi', road: 'CA-85 North', then: { kind: 'turn', dir: 'RIGHT', gap: 90 } },
            { kind: 'roundabout', exit: 3, exitAngle: 270, side: 'right', dist: '120', unit: 'm', road: 'Civic Ring' },
            { kind: 'destination', dir: 'RIGHT', flag: true, dist: '50', unit: 'ft', road: 'Destination' },
        ];
        samples.forEach((m) => {
            assert.strictEqual(drawHudNav(navCv, m, { hideRoad: true }), true);
            assert(hudNavKey(m).length > 5 && hudRoadKey(m).length >= 3);
            let midBand = 0, botBand = 0;
            for (let py = 0; py < HUD_NAV_H; py++) {
                for (let px = 0; px < HUD_NAV_W; px++) {
                    if (navCv.d[(py * HUD_NAV_W + px) * 4 + 3] > 0) {
                        if (py < 145) midBand++;
                        else botBand++;
                    }
                }
            }
            assert(midBand > 400 && botBand > 200,
                'HUD nav card must paint hero glyph and bottom distance/lanes for ' + m.kind);
        });

        // Trace NavTracker lifecycle (including DescriptionIcon highway exit extraction):
        const nt = new NavTracker({ crStatusPath: crFile, wazeStatusPath: wazeFile });
        let mNow = 10000, wNow = 50000;
        nt.feedField('guidance', 'guidanceState', 'ACTIVE', mNow);
        nt.feedField('guidance', 'guidingProvider', 'NONE', mNow);
        nt.feedEvents({
            GuidanceEventListError: 'NO_ERROR',
            viewContent: [{
                eventsInView: [{
                    branch: {
                        uid: '10',
                        distanceToDestination: 1200,
                        branchType: 'HIGHWAY_OUT_RIGHT',
                        formattedDistance: { distance: '40', unit: 'FEET' }, // Very close distance alone must NOT trigger hide!
                        description: { elements: [{ icon: { text: '14B', iconHandle: 1 } }, { text: 'De Anza Blvd / Sunnyvale Saratoga Rd' }] },
                    },
                }],
            }],
        }, mNow, mNow - 20);

        const r = new OverlayRenderer({ allowPanel: true, wazeStatusPath: wazeFile });
        const baseModel = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: { speedKmh: 45, rpm: 0, hvKw: 10.2, soc: 70, stage: 'D', program: 'D', gear: 4, hudNav: nt.snapshot(wNow, mNow) },
        };
        assert.strictEqual(baseModel.telemetry.hudNav.show.exitBadge, '14B', 'DescriptionElement.icon.text must extract highway exit number 14B');
        const hudNavCfg = { enabled: true, hudNavMode: 'own_nav_minimap', hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake' };
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.lastSummary.hudYieldedToNav, false, '40 ft turn without mini-map must NOT hide HUD');
        assert.strictEqual(r.lastSummary.showHudRoad, true, 'active road + exitBadge must enable full-width top hud_road banner');
        assert.strictEqual(r.layers.hud_road.visible, true);
        assert.strictEqual(r.layers.hud_main.visible, true);
        assert.strictEqual(r.layers.hud_nav.visible, true);
        assert.strictEqual(r.layers.hud_road.rect.w, 544);
        // Verify hud_main shifts compact metrics strictly into Row 2 (py >= 38) below hud_road AND strictly <= 202 ACC!
        let hudMainRow1Pixels = 0, hudMainRow2Pixels = 0;
        for (let py = 0; py < r.layers.hud_main.rect.h; py++) {
            for (let px = 0; px < r.layers.hud_main.rect.w; px++) {
                if (r.layers.hud_main.cv.d[(py * r.layers.hud_main.rect.w + px) * 4 + 3] > 0) {
                    if (py < 38) hudMainRow1Pixels++;
                    else hudMainRow2Pixels++;
                }
            }
        }
        assert.strictEqual(hudMainRow1Pixels, 0, 'hud_main top 38px must stay clear for full-width hud_road banner');
        assert(hudMainRow2Pixels > 250, 'hud_main Row 2 must render compact telemetry metrics');
        assert(r.layers.hud_main.rect.y + r.layers.hud_main.rect.h <= visible.HUD_ACC_ASSIST[1], 'hud_main must stay above Assisted Driving / ACC');
        assert(r.layers.hud_nav.rect.y > r.layers.hud_road.rect.y + r.layers.hud_road.rect.h - 1, 'hud_nav sits cleanly below hud_road');
        assert(r.layers.hud_nav.rect.x >= visible.HUD_WINDOW.x &&
            r.layers.hud_nav.rect.y >= visible.HUD_WINDOW.y &&
            r.layers.hud_nav.rect.x + r.layers.hud_nav.rect.w <= visible.HUD_WINDOW.x + visible.HUD_WINDOW.w &&
            r.layers.hud_nav.rect.y + r.layers.hud_nav.rect.h <= visible.HUD_WINDOW.y + visible.HUD_WINDOW.h,
            'hud_nav inside HUD_WINDOW');
        assert.strictEqual(visible.overlaps(r.layers.hud_nav.rect, visible.HUD_ACC_ASSIST), false, 'hud_nav clear of left-side ACC');
        assert.strictEqual(visible.overlaps(r.layers.hud_nav.rect, visible.HUD_BMW), false, 'hud_nav clear of left-side HUD_BMW');
        assert(r.layers.hud_main.rect.x + r.layers.hud_main.rect.w < r.layers.hud_nav.rect.x, 'hud_main and hud_nav must not overlap');

        // Feed active BMW lane guidance for this intersection (dtd=1210 ~ 1200) -> still draws our HUD + 6-lane box!
        mNow += 500; wNow += 600;
        nt.feedField('guidance', 'currentLaneGuiding', {
            rows: [{
                distanceToDestination: 1210,
                lanes: [
                    { directionToFollow: 'NONE', otherDirections: ['STRAIGHT_ON'], isHighlighted: false },
                    { directionToFollow: 'RIGHT', directionsToFollow: ['RIGHT'], otherDirections: [], isHighlighted: true },
                ],
                laneMarkers: ['SOLID', 'DASHED', 'SOLID'],
                recommendedCarPositionLaneIndex: 1,
            }],
        }, mNow);
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.hasLanes, true);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, false);
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.layers.hud_main.visible, true);
        assert.strictEqual(r.layers.hud_nav.visible, true);

        // Now BMW swaps lane guidance to empty while the exact same RIGHT turn is active -> mini-map detected!
        mNow += 500; wNow += 600;
        nt.feedField('guidance', 'currentLaneGuiding', { rows: [] }, mNow);
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, true);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapReason, 'lanes_to_minimap');
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.lastSummary.hudYieldedToNav, true);
        assert.strictEqual(r.layers.hud_main.visible, false, 'HUD metrics must yield for intersection mini-map');
        assert.strictEqual(r.layers.hud_nav.visible, false, 'HUD nav must yield for intersection mini-map');

        // Turn completes (next maneuver arrives) -> HUD metrics + own HUD nav immediately return!
        mNow += 500; wNow += 600;
        nt.feedEvents({
            GuidanceEventListError: 'NO_ERROR',
            viewContent: [{
                eventsInView: [{
                    intersection: {
                        uid: '11',
                        distanceToDestination: 400,
                        direction: 'LEFT',
                        formattedDistance: { distance: '0.8', unit: 'MILE_US' },
                        description: { elements: [{ text: 'Homestead Rd' }] },
                    },
                }],
            }],
        }, mNow, mNow - 20);
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, false, 'mini-map state must clear after turn completes');
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.layers.hud_main.visible, true);
        assert.strictEqual(r.layers.hud_nav.visible, true);

        // Live DCSM2 HUD mini-map scene 0x1000200 in status.txt -> yields immediately even without prior lane guidance!
        wNow += 600;
        fs.writeFileSync(crFile, 'slot 0x300 status 2: 0x1000200 class 0 map 1\n');
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, true);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapReason, 'dcsm_0x1000200');
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.layers.hud_main.visible, false);

        // First-party BMW GuidanceRenderedContent (service 64284):
        //   - IC/Cluster mini-map (targetUI: 'IC' / 2) must NOT hide HUD!
        //   - HUD HIGH_GUIDING / JUNCTION_VIEW (targetUI: 'HUD' / 3) MUST yield HUD immediately!
        //   - HUD NONE (0) restores HUD immediately and suppresses false lane-drop triggers!
        wNow += 600;
        fs.writeFileSync(crFile, 'slot 0x300 status 2: 0x1000210 class 0 map 1\n');
        nt.feedRenderedConfig('view_ic', { viewConfig: { targetUI: 'IC' } });
        nt.feedRenderedConfig('view_hud', { viewConfig: { targetUI: 3 } }); // 3 = HUD
        nt.feedRenderedContent('view_ic', { ramsesSceneId: 0x01000300, type: { contentType: 'HIGH_GUIDING' } });
        nt.feedRenderedContent('view_hud', { ramsesSceneId: 0x01000210, type: { contentType: 'NONE' } });
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, false, 'IC mini-map must not hide HUD when HUD contentType=NONE');

        nt.feedRenderedContent('view_hud', { ramsesSceneId: 0x01000200, type: { contentType: 1 } }); // 1 = HIGH_GUIDING
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, true);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapReason, 'bmw_high_guiding');
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.layers.hud_main.visible, false, 'GuidanceRenderedContent HIGH_GUIDING must yield HUD');

        nt.feedRenderedContent('view_hud', { ramsesSceneId: 0x01000201, type: { contentType: 'JUNCTION_VIEW' } });
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, true);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapReason, 'bmw_junction_view');

        nt.feedRenderedContent('view_hud', { ramsesSceneId: 0, type: { contentType: 'NONE' } });
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, false, 'contentType=NONE must immediately restore HUD');
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.layers.hud_main.visible, true);

        // Waze-on-Cluster HUD projection active -> overlays hud_main on top of Waze's 0x323 HUD map and hides only hud_nav!
        wNow += 600;
        fs.writeFileSync(crFile, 'slot 0x300 status 2: 0x1000210 class 0 map 1\n');
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'showing', target: 'map', hud: 1, hud_state: 'showing' }));
        baseModel.telemetry.hudNav = nt.snapshot(wNow, mNow);
        assert.strictEqual(baseModel.telemetry.hudNav.wocHudShowing, true);
        assert.strictEqual(baseModel.telemetry.hudNav.miniMapActive, false, 'Waze HUD shares 0x323 and must not trigger 0x300 mini-map yield');
        r.render(baseModel, hudNavCfg, wNow);
        assert.strictEqual(r.lastSummary.hudYieldedToNav, false);
        assert.strictEqual(r.lastSummary.wocHudOverlay, true);
        assert.strictEqual(r.layers.hud_main.visible, true, 'hud_main must stay visible overlaid on Waze HUD projection');
        assert.strictEqual(r.layers.hud_nav.visible, false, 'hud_nav must hide when Waze HUD map already shows turns');

        // Explicit yield_route mode still hides HUD metrics during Waze HUD if user asked to hide during route
        r.render(baseModel, Object.assign({}, hudNavCfg, { hudNavMode: 'yield_route' }), wNow);
        assert.strictEqual(r.layers.hud_main.visible, false);

        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 14. DSC 0x29 Hydraulic Brake Pressure UDS (DBE5 / DB29 / DBF5 / DBF6), 0 mph Floor Pedal & 30s Probe Log */
    await test('DSC 0x29 hydraulic brake UDS separates pedal EV regen from caliper friction, fills 20/20 at 0 mph & writes probe log', async () => {
        // Unit-check SGBD DSC_G30N 0xDBE5 (6x s16 * 0.1 bar), 0xDBF5 (pedal mm), and 0xDBF6 (regen Nm)
        // K1 = 12.0 bar (120 = 0x0078), K2 = 11.8 bar (0x0076), VA(@4) = 0.0 bar (0xFFFF = -0.1 noise -> 0), HA(@8) = 0.0 bar
        const regenOnlyFrame = [0x62, 0xDB, 0xE5, 0x00, 0x78, 0x00, 0x76, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        const decRegen = decodeDscPressure(0xDBE5, regenOnlyFrame);
        assert.strictEqual(decRegen.k1, 12.0);
        assert.strictEqual(decRegen.wheelMax, 0, 'negative zero-offset noise 0xFFFF (-0.1 bar) must clamp to 0 bar');

        // Hard stop / floor pedal: K1 = 52.0 bar (520 = 0x0208), VA(@4) = 50.0 bar (500 = 0x01F4), HA(@8) = 38.0 bar (380 = 0x017C)
        const hardClampFrame = [0x62, 0xDB, 0xE5, 0x02, 0x08, 0x02, 0x08, 0x01, 0xF4, 0x00, 0x00, 0x01, 0x7C, 0x00, 0x00];
        const decClamp = decodeDscPressure(0xDBE5, hardClampFrame);
        assert.strictEqual(decClamp.wheelMax, 50.0);

        const pedDec = decodeDscPedal([0x62, 0xDB, 0xF5, 0x09, 0xC4, 0x00, 0x00, 0x00, 0x32, 0x03, 0xE8]); // 25.00mm, null=0.50mm, leer=10.00mm
        assert(Math.abs(pedDec.wegIstMm - 25.0) < 0.01 && Math.abs(pedDec.wegLeerMm - 10.0) < 0.01);
        const regDec = decodeDscRegen([0x62, 0xDB, 0xF6, 0xFE, 0x70, 0xFE, 0x7A]); // -400 Nm, -390 Nm
        assert.strictEqual(regDec.regenSollNm, -400);
        assert.strictEqual(regDec.regenIstNm, -390);

        // Live SignalHub + OverlayRenderer test:
        //   Step 1: Stopped at 0 mph pressing brake to floor (50 bar) -> fills 20/20 segments and renders "50 bar"
        //   Step 2: Moving at 55 km/h pressing brake lightly in Eco Pro (K1=12 bar simulator, VA=0 bar, EV regen -18 kW) -> 0/20 segments!
        //   Step 3: Pressing deeper past regen limit (VA=18 bar) -> lights 8/20 segments + "18 bar"!
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsc-probe-test-'));
        const probeFile = path.join(tmpDir, 'probe.log');
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        let currentDbe5 = hardClampFrame;

        const fakeDiag = {
            available: true,
            busy: 0,
            stats: { sent: 0, replies: 0, missed: 0, blocked: 0 },
            silent: () => false,
            wake: () => {},
            cancel: () => {},
            async physical(ecu, sid, payload) {
                fakeDiag.stats.sent++;
                fakeDiag.stats.replies++;
                if (sid !== 0x22) return null;
                const did = ((payload[0] << 8) | payload[1]);
                if (ecu === 0x29 && did === 0xF150) return [0x62, 0xF1, 0x50, 0x0F, 0x28, 0x50]; // DSC_G30N = 0F2850
                if (ecu === 0x29 && did === 0xDBE5) return currentDbe5;
                if (ecu === 0x29 && did === 0xDBF5) return [0x62, 0xDB, 0xF5, 0x09, 0xC4, 0x00, 0x00, 0x00, 0x00, 0x03, 0xE8];
                if (ecu === 0x29 && did === 0xDBF6) return [0x62, 0xDB, 0xF6, 0xFE, 0x70, 0xFE, 0x7A];
                if (ecu === 0x07 && did === 0xDDBC) return [0x62, 0xDD, 0xBC, 0x02, 0xBC]; // 70.0%
                if (ecu === 0x07 && did === 0xDDB4) return [0x62, 0xDD, 0xB4, 0x8C, 0xA0]; // 360.0V
                if (ecu === 0x07 && did === 0xDD69) return [0x62, 0xDD, 0x69, 0x00, 0x00, 0x13, 0x88]; // +50.0A => -18.0 kW regen
                return null;
            },
        };

        const ctxStub = {
            dataDir: tmpDir,
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: appSpec,
            settings: { values: { demo: 'off', vehicle: 'phev' }, get: (k) => (k === 'demo' ? 'off' : (k === 'enabled' ? true : 'phev')) },
            signals: null,
        };
        const hub = new SignalHub(ctxStub, {
            diagLink: fakeDiag,
            ipcDir: path.join(tmpDir, 'no-ipc'),
            edriveWantedPath: path.join(tmpDir, 'wanted.json'),
            probeLogPath: probeFile,
        });
        hub.live.stage = 'D';
        hub.live.gear = 1;
        hub.live.speedKmh = 0;
        hub.live.driverBraking = true;
        hub.start();
        await hub.pollNow();

        const r = new OverlayRenderer({ allowPanel: true });
        const prof = { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null };
        const eff = { evKmPerKwh: 6.0, fuelLPer100km: null, isDfco: false };

        // Step 1: 0 mph stopped in D, pedal to floor (50 bar) -> 20/20 segments lit!
        const snapFloor = hub.snapshot(Date.now());
        assert.strictEqual(snapFloor.dscBrake.sgbd, '0F2850');
        assert.strictEqual(snapFloor.brakeBar, 50.0);
        assert.strictEqual(snapFloor.brakeHold, false, '50 bar floor press must show full hydraulic bar, not 1-seg hold');
        r.render({ units: unitsMod.US_PRESET, profile: prof, efficiency: eff, telemetry: snapFloor }, { enabled: true, brakeIndicator: 'bar_num' }, Date.now());
        assert.strictEqual(r.lastSummary.brakeLit, 20, 'depressing brake to floor at 0 mph (50 bar) must fill all 20/20 segments');

        // Step 2: Moving at 55 km/h, pure brake-pedal EV regen (K1=12 bar simulator, wheel VA=0 bar, -18 kW) -> 0/20 segments!
        hub.live.speedKmh = 55;
        hub.live.gear = 4;
        currentDbe5 = regenOnlyFrame;
        await hub.startProbe(180);
        await new Promise((res) => setTimeout(res, 220));
        const snapPurePedalRegen = hub.snapshot(Date.now());
        assert.strictEqual(snapPurePedalRegen.probeRemainingSec, 0, 'probe must be finished before Step 3');
        assert.strictEqual(snapPurePedalRegen.brakeBar, 0, 'decoupled wheel caliper 0 bar during pedal EV regen must report 0 bar');
        assert.strictEqual(snapPurePedalRegen.frictionG, 0, 'pure brake-pedal EV regen must keep frictionG = 0');
        assert.strictEqual(snapPurePedalRegen.pureRegen, true);
        r.render({ units: unitsMod.US_PRESET, profile: prof, efficiency: eff, telemetry: snapPurePedalRegen }, { enabled: true, brakeIndicator: 'bar_num' }, Date.now());
        assert.strictEqual(r.lastSummary.brakeLit, 0, 'pure brake-pedal EV regen must light 0 friction segments');

        // Step 3: Pressing deeper past regen limit at 55 km/h WITH driverBraking=false & NO probe running ->
        // dedicated 260ms dscTimer reads VA = 18.0 bar = 0x00B4 automatically and lights friction segments!
        hub.live.driverBraking = false;
        hub.live.pedalPct = 0;
        currentDbe5 = [0x62, 0xDB, 0xE5, 0x00, 0xDC, 0x00, 0xDC, 0x00, 0xB4, 0x00, 0x00, 0x00, 0x78, 0x00, 0x00];
        await new Promise((res) => setTimeout(res, 380));
        const snapBlend = hub.snapshot(Date.now());
        assert.strictEqual(snapBlend.brakeBar, 18.0, 'dedicated 260ms dscTimer must update brakeBar at 55 km/h even when driverBraking=false');
        r.render({ units: unitsMod.US_PRESET, profile: prof, efficiency: eff, telemetry: snapBlend }, { enabled: true, brakeIndicator: 'bar_num' }, Date.now());
        assert(r.lastSummary.brakeLit >= 7 && r.lastSummary.brakeLit <= 9, '18 bar blended braking expected ~8/20 segments, got ' + r.lastSummary.brakeLit);

        // Step 4: Stepping back onto accelerator pedal (pedalPct = 12%) immediately clears caliperBar to 0!
        hub.live.pedalPct = 12;
        await new Promise((res) => setTimeout(res, 300));
        assert.strictEqual(hub.snapshot(Date.now()).brakeBar, 0, 'accelerating must zero caliperBar immediately');

        // Verify probe log file was written to both /tmp path and dataDir/brake-probe.log
        const logTxt = fs.readFileSync(probeFile, 'utf8');
        assert(logTxt.indexOf('0F2850') >= 0 && logTxt.indexOf('"regenIstNm":-390') >= 0, 'probe log must contain SGBD + DSC channels');
        assert(fs.existsSync(path.join(tmpDir, 'brake-probe.log')), 'probe log must also mirror to dataDir/brake-probe.log');

        hub.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 15. TPMS Display-Unit Scaling (No "FL 479psi"), Pure-JS PNG Cover Art, Right-Wing Media Widget & BC Stalk Cycling */
    await test('TPMS PSI raw 330/360 decodes to ~2.28/2.48 bar (never 479psi), PNG cover art decodes, and BC stalk cycles right_widget', async () => {
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const hub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: appSpec,
            settings: { values: { demo: 'off', unitSystem: 'us' }, get: (k) => (k === 'demo' ? 'off' : 'us') },
            signals: null,
        }, { diagLink: { available: false, stats: {} }, ipcDir: path.join(os.tmpdir(), 'no-ipc-' + process.pid) });

        // Simulate G30 US car reporting TPMS raw 330 (33.0 psi) & target 360 (36.0 psi)
        hub._updateTpms('pressure', {
            actualValuePressureTyreFLH: 330, actualValuePressureTyreFRH: 340,
            actualValuePressureTyreRLH: 350, actualValuePressureTyreRRH: 350,
        });
        hub._updateTpms('target', {
            targetPressureTyreFLH: 360, targetPressureTyreFRH: 360,
            targetPressureTyreRLH: 380, targetPressureTyreRRH: 380,
        });
        hub._updateTpms('temp', { actualValueTemperatureTyreFLH: 78 + 40 }); // 78F -> ~25.6C
        const fl = hub.live.tpms.FL;
        assert(fl.pressureBar > 2.20 && fl.pressureBar < 2.35, '330 raw in PSI mode must decode to ~2.28 bar, got ' + fl.pressureBar);
        assert(fl.targetBar > 2.42 && fl.targetBar < 2.55, '360 raw in PSI mode must decode to ~2.48 bar, got ' + fl.targetBar);
        assert(fl.tempC > 22 && fl.tempC < 29, '78F tire temp must convert to ~25.6C, got ' + fl.tempC);
        const ast = { _v12LowSince: 0 };
        assert.strictEqual(detectAnomaly({ tpms: hub.live.tpms }, unitsMod.US_PRESET, ast, 1000), null,
            '33 psi vs 36 psi target (3 psi diff) must NEVER trigger false "FL 479psi" red alert');

        // Verify pure-JS PNG decoder + full-wing gauge-edge backdrop + multi-chunk HmiMediaState.coverArt + 3-row title + pagination
        const iconPng = fs.readFileSync(path.join(APP_DIR, 'icon.png'));
        const thumb = decodeCoverThumb(iconPng, 144);
        assert(thumb && thumb.w === 144 && thumb.h === 144 && thumb.d.length === 144 * 144 * 4, 'PNG cover must decode to 144x144 RGBA');
        const bg = buildStockBackdrop(thumb, 536, 516, { ox: 1252, oy: 88, vx: 186, vy: 224 });
        assert(bg && bg.length === 536 * 516 * 4, 'stock gauge-edge backdrop must render across 536x516 widget canvas');
        assert.strictEqual(buildStockBackdrop(thumb, 536, 516, { ox: 1252, oy: 88, vx: 186, vy: 224 }), bg, 'backdrop must be cached per track');
        // Verify backdrop reaches right-wing outer bezel (world 1700, 355 -> local 448, 267) at uniform translucency without darkened border!
        const wingSampleOff = (267 * 536 + 448) * 4;
        assert(bg[wingSampleOff + 3] >= 65, 'right-wing cover backdrop must extend smoothly to outer gauge edge, got alpha=' + bg[wingSampleOff + 3]);

        // BMW 3-row podcast/song PlayerMetadata: firstLineType=ARTIST, secondLineType=ALBUM, threeRowText=Episode Title
        const parsedPodcast = parseHmiPlayerMetadata({
            firstLineText: 'Freakonomics Radio',
            firstLineType: 1, // ARTIST
            secondLineText: 'October 16',
            secondLineType: 2, // ALBUM
            threeRowText: 'Freakonomics Radio\nOctober 16\n691. Is This What a Healthy Economy Looks Like?',
            uiType: 2,
        });
        assert.strictEqual(parsedPodcast.title, '691. Is This What a Healthy Economy Looks Like?');
        assert.strictEqual(parsedPodcast.artist, 'Freakonomics Radio');
        assert.strictEqual(parsedPodcast.explicitTitle, true);

        const mt = new MediaTracker();
        // When HmiMediaState omits threeRowText (ARTIST + ALBUM only) while CarPlayMedia has TITLE, snapshot must pick CarPlay TITLE!
        mt.feedMediaPlayerState('PLAYER_STATE_PLAY', 9900);
        mt.feedMediaPlayerMetadata([
            { key: 3, value: { stringValue: '691. Is This What a Healthy Economy Looks Like?' } },
            { key: 5, value: { stringValue: 'Freakonomics Radio' } },
        ], 9950);
        mt.feedHmiMetadata({ firstLineText: 'Freakonomics Radio', secondLineText: 'October 16', firstLineType: 1, secondLineType: 2 }, 10000);
        mt.feedHmiProgress({ elapsed: 84000, total: 230000, hasProgress: true }, 10000);
        // Split PNG into 2 chunks to exercise multi-chunk CoverArt reassembly
        const half = Math.floor(iconPng.length / 2);
        assert.strictEqual(mt.feedHmiCoverArt({ coverArtId: 77, totalSize: iconPng.length, offset: 0, coverArt: iconPng.slice(0, half) }, true), false);
        assert.strictEqual(mt.feedHmiCoverArt({ coverArtId: 77, totalSize: iconPng.length, offset: half, coverArt: iconPng.slice(half) }, true), true);

        let mSnap = mt.snapshot(12000, false);
        assert.strictEqual(mSnap.active, true);
        assert.strictEqual(mSnap.title, '691. Is This What a Healthy Economy Looks Like?');
        assert.strictEqual(mSnap.artist, 'Freakonomics Radio');
        assert(mSnap.cover && mSnap.cover.w === 176);
        assert.strictEqual(mSnap.page, 'trip');

        // Verify long title shrinks to 22px min and paginates smoothly over time (never truncating permanently)
        const testCv = new Canvas(456, 396);
        const pg0 = paginateTitle(testCv, mSnap.title, 336, [30, 27, 24, 22], 22, 500);
        const pg1 = paginateTitle(testCv, mSnap.title, 336, [30, 27, 24, 22], 22, 4200);
        assert.strictEqual(pg0.size, 22);
        assert(pg0.pages >= 2 && pg0.page === 0 && pg1.page === 1, 'long title must paginate cleanly across segments');
        assert(pg0.text !== pg1.text && pg1.text.indexOf('Looks') >= 0);

        const r = new OverlayRenderer({ allowPanel: true });
        const model = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: { speedKmh: 60, rpm: 0, hvKw: 12.4, soc: 76, erangeKm: 28, frangeKm: 310, tripDistKm: 19.4, gearboxOilC: 84, battTempC: 25, v12: 14.1, stage: 'D', program: 'D', gear: 5, frictionG: 0.24, brakeBar: 20, media: mSnap },
        };
        r.render(model, { enabled: true, rightWidgetMode: 'cycle', hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake' }, 12000);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'trip');
        assert.strictEqual(r.layers.right_widget.visible, true);

        // Verify non-shifting HUD Line 1 Efficiency + Gear alignment (uniform Row-2 band y=38..62):
        //   - Changing efficiency value ("3.8" -> "12.0" -> "--") keeps Gear "D5" pixel slice (x=110..146) identical!
        //   - Changing Stage P (no gear) <-> D5 keeps Efficiency pixel slice (x=0..108) identical!
        const grabHudSlice = (cv, x0, x1) => {
            const chunks = [];
            for (let y = 38; y < 62; y++) chunks.push(Buffer.from(cv.d.slice((y * cv.w + x0) * 4, (y * cv.w + x1) * 4)));
            return Buffer.concat(chunks);
        };
        const gearSliceA = grabHudSlice(r.layers.hud_main.cv, 110, 146);
        const effSliceA = grabHudSlice(r.layers.hud_main.cv, 0, 108);

        model.efficiency.evKmPerKwh = 21.5; // "12.0 mi/kWh" (wider digits)
        r.render(model, { enabled: true, hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake' }, 12050);
        assert.strictEqual(Buffer.compare(gearSliceA, grabHudSlice(r.layers.hud_main.cv, 110, 146)), 0,
            'Gear D5 on HUD Row 1 must NOT shift when efficiency changes width');

        model.efficiency.evKmPerKwh = 6.1;
        model.telemetry.stage = 'P';
        model.telemetry.gear = null;
        r.render(model, { enabled: true, hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake' }, 12100);
        assert.strictEqual(Buffer.compare(effSliceA, grabHudSlice(r.layers.hud_main.cv, 0, 108)), 0,
            'Efficiency on HUD Row 1 must NOT shift when Gear disappears in Park');
        model.telemetry.stage = 'D';
        model.telemetry.gear = 5;

        // Cycle 1: KombiIF.statusKombiSelection change -> flips page 'trip' -> 'fuel'
        mt.feedKombiSelection({ statusActivationInstrumentPackContent: 1, statusActivationInstrumentPackBC: 10 }, 12000); // baseline
        assert.strictEqual(mt.feedKombiSelection({ statusActivationInstrumentPackContent: 2, statusActivationInstrumentPackBC: 11 }, 12500), true);
        mSnap = mt.snapshot(12500, false);
        assert.strictEqual(mSnap.page, 'fuel');
        model.telemetry.media = mSnap;
        r.render(model, { enabled: true, rightWidgetMode: 'cycle' }, 12500);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'fuel');
        assert.strictEqual(r.layers.right_widget.visible, true);

        // Cycle 2: Left-stalk momentary BC button pulse (operationColumnStalks 0 -> 64 -> 0, bit 0x40) -> flips 'fuel' -> 'media'
        mt.feedStalk({ operationColumnStalks: 0 }, 13000); // baseline rest
        mt.feedStalk({ operationColumnStalks: 64 }, 13100); // press BC (0x40)
        assert.strictEqual(mt.feedStalk({ operationColumnStalks: 0 }, 13220), true); // release
        mSnap = mt.snapshot(13220, false);
        assert.strictEqual(mSnap.page, 'media');
        model.telemetry.media = mSnap;
        r.render(model, { enabled: true, rightWidgetMode: 'cycle' }, 13220);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'media');
        assert.strictEqual(r.layers.right_widget.visible, true);

        // Cycle 3: Quick double-tap of left-stalk HBA button must NOT cycle right_widget; genuine BC click advances to TPMS in the tracker, while the disabled TPMS widget resolves to Off.
        mt.feedStalk({ operationColumnStalks: 0, statusPushButtonMainBeamAssistant: 'TASTER_GEDRUECKT' }, 14000);
        mt.feedStalk({ operationColumnStalks: 0, statusPushButtonMainBeamAssistant: 'KEINE_BETAETIGUNG' }, 14080);
        mt.feedStalk({ operationColumnStalks: 0, statusPushButtonMainBeamAssistant: 'TASTER_GEDRUECKT' }, 14200);
        mt.feedStalk({ operationColumnStalks: 0, statusPushButtonMainBeamAssistant: 'KEINE_BETAETIGUNG' }, 14280);
        await new Promise((res) => setTimeout(res, 700));
        mSnap = mt.snapshot(15100, false);
        assert.strictEqual(mSnap.bcStep, 2, 'double-tap HBA button fallback must be removed');
        assert.strictEqual(mt.feedKombiSelection({ statusActivationInstrumentPackContent: 3, statusActivationInstrumentPackBC: 12 }, 15150), true);
        mSnap = mt.snapshot(15150, false);
        model.telemetry.media = mSnap;
        r.render(model, { enabled: true, rightWidgetMode: 'cycle' }, 15150);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'off', '3rd genuine BC click must cycle right_widget to Off after Trip, Fuel and Media');

        // Fallback rendering when audio source has no cover art or is inactive
        model.telemetry.media = { active: true, title: 'FM 88.5 KQED', artist: 'Live Radio', cover: null, playing: true, page: 'media', bcStep: 0 };
        r.render(model, { enabled: true, rightWidgetMode: 'media' }, 15200);
        assert.strictEqual(r.layers.right_widget.visible, true, 'right_widget visible for no-cover active media');
        model.telemetry.media = { active: false, page: 'media', bcStep: 0 };
        r.render(model, { enabled: true, rightWidgetMode: 'media' }, 15300);
        assert.strictEqual(r.layers.right_widget.visible, true, 'right_widget visible for inactive media standby');
        // Cycle 4: Trip, Fuel and Media are distinct pages even when media is paused; Off follows them.
        const { resolveRightWidgetPage } = require(path.join(APP_DIR, 'media_tracker'));
        const idleSettings = { widgetMedia: true, widgetTrip: true, widgetTpms: false };
        const p0 = resolveRightWidgetPage(idleSettings, { active: false, playing: false, bcStep: 0 }, false, 0);
        const p1 = resolveRightWidgetPage(idleSettings, { active: false, playing: false, bcStep: 1 }, false, 0);
        const p2 = resolveRightWidgetPage(idleSettings, { active: false, playing: false, bcStep: 2 }, false, 0);
        assert.deepStrictEqual([p0, p1, p2], ['trip', 'fuel', 'media'], 'trip, fuel and media must cycle as separate pages');

        // Cycle 5: Per-channel stalk isolation ('isc' vs 'isc_complete'), instant tap (heldMs >= 0),
        // cross-channel dedup (< 420ms), and immediate onBcClick listener!
        let bcCbCount = 0;
        const mtCh = new MediaTracker({ onBcClick: () => { bcCbCount++; } });
        mtCh.feedStalk({ operationColumnStalks: 0 }, 1000, 'isc');
        mtCh.feedStalk({ operationColumnStalks: 16 }, 1005, 'isc_complete'); // different baseline on complete channel!
        mtCh.feedStalk({ operationColumnStalks: 64 }, 1100, 'isc');
        mtCh.feedStalk({ operationColumnStalks: 0 }, 1105, 'isc'); // 5ms quick tap must still trigger!
        assert.strictEqual(mtCh.bcClicks, 1, 'isolated stalk channel must trigger even on fast 5ms pulse');
        assert.strictEqual(bcCbCount, 1, 'onBcClick listener must fire immediately on BC click');
        // Matching kombi_sel arriving 120ms later (< 420ms cross-source dedup) must NOT double-skip!
        mtCh.feedKombiSelection({ statusActivationInstrumentPackContent: 1, statusActivationInstrumentPackBC: 1 }, 900);
        assert.strictEqual(mtCh.feedKombiSelection({ statusActivationInstrumentPackContent: 2, statusActivationInstrumentPackBC: 2 }, 1220), false,
            'kombi_sel within 420ms of stalk_bc must dedup instead of double-cycling');
        // Genuine next press after 600ms advances cleanly:
        assert.strictEqual(mtCh.feedKombiSelection({ statusActivationInstrumentPackContent: 3, statusActivationInstrumentPackBC: 3 }, 1820), true);
        assert.strictEqual(bcCbCount, 2);
        mtCh.stop();

        mt.stop();
    });

    /* 16. v0.7.1: Int64 CoverArt Update (Never Stuck), CJK Title/Artist Rendering, Widget Checkboxes & Charging Finish Time + Power Meter */
    await test('v0.7.1: Int64 coverArt updates across tracks, Chinese/Japanese titles render cleanly, and Charging locks finish-time + kW meter', () => {
        // A. Cover art must NEVER stick when BMW sends Int64 object coverArtId ({ high: 0, low: 1 }) or reuses IDs!
        const mt = new MediaTracker();
        const cvBlue = new Canvas(64, 64);
        cvBlue.clear('#1d4ed8');
        const pngBlue = cvBlue.png();
        const cvRed = new Canvas(64, 64);
        cvRed.clear('#dc2626');
        const pngRed = cvRed.png();

        mt.feedHmiMetadata({ firstLineText: 'Blue Track', firstLineType: 3, secondLineText: 'Artist A', secondLineType: 1 }, 1000);
        assert.strictEqual(mt.feedHmiCoverArt({ coverArtId: { high: 0, low: 1 }, totalSize: pngBlue.length, offset: 0, coverArt: pngBlue }, true), true);
        let snap1 = mt.snapshot(1050, false);
        assert(snap1.cover && snap1.cover.d[2] > snap1.cover.d[0], 'first cover must be blue');

        mt.feedHmiMetadata({ firstLineText: 'Red Track', firstLineType: 3, secondLineText: 'Artist B', secondLineType: 1 }, 2000);
        assert.strictEqual(mt.feedHmiCoverArt({ coverArtId: { high: 0, low: 1 }, totalSize: pngRed.length, offset: 0, coverArt: pngRed }, true), true);
        let snap2 = mt.snapshot(2050, false);
        assert(snap2.coverRev > snap1.coverRev && snap2.cover.id !== snap1.cover.id, 'second track cover must invalidate Int64 collision cache');
        assert(snap2.cover.d[0] > snap2.cover.d[2], 'second cover must update to red artwork');

        // B. Chinese & Japanese title/artist preservation (never "[Track]") + Canvas glyph rendering + CJK pagination
        const jpTitle = '\u591c\u306b\u99c6\u3051\u308b'; // "Yoru ni Kakeru"
        const cnTitle = '\u4e03\u91cc\u9999'; // "Qilixiang"
        const cnArtist = '\u5468\u6770\u502b'; // "Jay Chou" (TC)
        mt.feedHmiMetadata({ firstLineText: jpTitle, firstLineType: 3, secondLineText: 'YOASOBI', secondLineType: 1 }, 3000);
        const jpSnap = mt.snapshot(3050, false);
        assert.strictEqual(jpSnap.title, jpTitle, 'Japanese Hiragana/Kanji title must be preserved');
        assert.strictEqual(jpSnap.artist, 'YOASOBI');

        mt.feedHmiMetadata({ firstLineText: cnTitle + ' - ' + cnArtist, firstLineType: 3, secondLineText: cnArtist, secondLineType: 1 }, 4000);
        const cnSnap = mt.snapshot(4050, false);
        assert(cnSnap.title.indexOf(cnTitle) >= 0 && cnSnap.title.indexOf('[Track]') === -1, 'Chinese SC+TC title must never degrade to [Track]');
        assert.strictEqual(cnSnap.artist, cnArtist);

        const cjkTestCv = new Canvas(536, 516);
        const longJp = '\u3053\u308c\u306f\u3068\u3066\u3082\u9577\u3044\u65e5\u672c\u8a9e\u306e\u66f2\u540d\u30c6\u30b9\u30c8\u3067\u3059\u5168\u90e8\u8868\u793a\u3055\u308c\u307e\u3059';
        const cjkPg0 = paginateTitle(cjkTestCv, longJp, 332, [30, 27, 24, 22], 22, 500);
        const cjkPg1 = paginateTitle(cjkTestCv, longJp, 332, [30, 27, 24, 22], 22, 4200);
        assert(cjkPg0.pages >= 2 && cjkPg0.text !== cjkPg1.text, 'long CJK title must paginate cleanly across character boundaries');

        // Render Chinese/Japanese track onto right_widget and verify non-empty painted glyph pixels in title & artist rows!
        const r = new OverlayRenderer({ allowPanel: true });
        const model = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 0, rpm: 0, hvKw: 0.4, soc: 68, erangeKm: 26, frangeKm: 390,
                stage: 'P', program: 'D', gear: 0, frictionG: 0, brakeBar: 0,
                media: Object.assign({}, snap2, { title: jpTitle + ' (' + cnTitle + ')', artist: cnArtist + ' / YOASOBI', bcStep: 2 }),
                charging: { active: false, plugConnected: false },
            },
        };
        r.render(model, { enabled: true, widgetMedia: true, widgetTrip: true }, 4100);
        assert.strictEqual(r.layers.right_widget.rect.x, 1244, 'right_widget shifted to x=1244 (cover top-left at world 1376,164)');
        let titleGlyphPixels = 0;
        let artistGlyphPixels = 0;
        const rwCv = r.layers.right_widget.cv;
        for (let y = 308; y <= 346; y++) {
            for (let x = 90; x <= 340; x++) {
                const o = (y * rwCv.w + x) * 4;
                if (rwCv.d[o] > 210 && rwCv.d[o + 1] > 210 && rwCv.d[o + 2] > 210 && rwCv.d[o + 3] > 200) titleGlyphPixels++;
            }
        }
        for (let y = 354; y <= 390; y++) {
            for (let x = 90; x <= 340; x++) {
                const o = (y * rwCv.w + x) * 4;
                if (rwCv.d[o] > 165 && rwCv.d[o + 1] > 170 && rwCv.d[o + 3] > 200) artistGlyphPixels++;
            }
        }
        assert(titleGlyphPixels > 120 && artistGlyphPixels > 80,
            'Chinese & Japanese glyphs must draw crisp bright pixels (title=' + titleGlyphPixels + ', artist=' + artistGlyphPixels + ')');

        // C. Checkbox cycling + Charge detection + Charging widget lock + Charging speed hero meter
        r.render(model, { enabled: true, widgetMedia: false, widgetTrip: false }, 4200);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'off', 'both checkboxes unchecked -> right_widget off when not charging');
        assert.strictEqual(r.layers.right_widget.visible, false);

        const chgRaw = {
            wirePlugged: true, lscStatus: 'active',
            endHour: 23, endMin: 45, residualMin: 95, maxAmps: 16, targetSoc: 100, _shorePowerSince: 0,
        };
        const chgOn = computeChargingState(chgRaw, { speedKmh: 0, rpm: 0, hvKw: -3.5, soc: 68, stage: 'P' }, 5000);
        assert.strictEqual(chgOn.active, true);
        assert.strictEqual(chgOn.finishTimeText, '23:45');
        assert.strictEqual(chgOn.remainText, '1h 35m');
        assert.strictEqual(chgOn.chargeKw, 3.5);

        model.telemetry.hvKw = -3.5;
        model.telemetry.charging = chgOn;
        // Even with BOTH widgetMedia=false and widgetTrip=false, charging forces rightWidgetPage='charging'!
        r.render(model, { enabled: true, widgetMedia: false, widgetTrip: false }, 5100);
        assert.strictEqual(r.lastSummary.isCharging, true);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'charging', 'charging widget must auto-activate and cannot be turned off while charging');
        assert.strictEqual(r.layers.right_widget.visible, true);
        assert.strictEqual(r.lastSummary.hero.value, '+3.5', 'below_speed must replace -- mi/kWh with charging speed +kW');
        assert.strictEqual(r.lastSummary.hero.bolt, true, 'charging speed hero must display lightning bolt');
        assert.strictEqual(r.lastSummary.hero.unit, 'kW');
        assert.strictEqual(r.lastSummary.subText, 'CHARGING 16A');

        // When car finishes/unplugs (not charging), charging widget automatically disables
        const chgOff = computeChargingState({ wirePlugged: false, lscStatus: 'done', _shorePowerSince: 0 }, { speedKmh: 0, rpm: 0, hvKw: 0.1, soc: 100, stage: 'P' }, 6000);
        assert.strictEqual(chgOff.active, false);
        model.telemetry.charging = chgOff;
        model.telemetry.hvKw = 0.2;
        r.render(model, { enabled: true, widgetMedia: false, widgetTrip: false }, 6100);
        assert.strictEqual(r.lastSummary.isCharging, false);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'off', 'charging widget must disable automatically when not charging');
        // Cycle 4: Trip, Fuel and Media remain distinct pages when media is paused; Off follows them.
        const { resolveRightWidgetPage } = require(path.join(APP_DIR, 'media_tracker'));
        const idleSettings = { widgetMedia: true, widgetTrip: true, widgetTpms: false };
        const p0 = resolveRightWidgetPage(idleSettings, { active: false, playing: false, bcStep: 0 }, false, 0);
        const p1 = resolveRightWidgetPage(idleSettings, { active: false, playing: false, bcStep: 1 }, false, 0);
        const p2 = resolveRightWidgetPage(idleSettings, { active: false, playing: false, bcStep: 2 }, false, 0);
        assert.deepStrictEqual([p0, p1, p2], ['trip', 'fuel', 'media'], 'trip, fuel and media must cycle as separate pages');

        // Cycle 5: Per-channel stalk isolation ('isc' vs 'isc_complete'), instant tap (heldMs >= 0),
        // cross-channel dedup (< 420ms), and immediate onBcClick listener!
        let bcCbCount = 0;
        const mtCh = new MediaTracker({ onBcClick: () => { bcCbCount++; } });
        mtCh.feedStalk({ operationColumnStalks: 0 }, 1000, 'isc');
        mtCh.feedStalk({ operationColumnStalks: 16 }, 1005, 'isc_complete'); // different baseline on complete channel!
        mtCh.feedStalk({ operationColumnStalks: 64 }, 1100, 'isc');
        mtCh.feedStalk({ operationColumnStalks: 0 }, 1105, 'isc'); // 5ms quick tap must still trigger!
        assert.strictEqual(mtCh.bcClicks, 1, 'isolated stalk channel must trigger even on fast 5ms pulse');
        assert.strictEqual(bcCbCount, 1, 'onBcClick listener must fire immediately on BC click');
        // Matching kombi_sel arriving 120ms later (< 420ms cross-source dedup) must NOT double-skip!
        mtCh.feedKombiSelection({ statusActivationInstrumentPackContent: 1, statusActivationInstrumentPackBC: 1 }, 900);
        assert.strictEqual(mtCh.feedKombiSelection({ statusActivationInstrumentPackContent: 2, statusActivationInstrumentPackBC: 2 }, 1220), false,
            'kombi_sel within 420ms of stalk_bc must dedup instead of double-cycling');
        // Genuine next press after 600ms advances cleanly:
        assert.strictEqual(mtCh.feedKombiSelection({ statusActivationInstrumentPackContent: 3, statusActivationInstrumentPackBC: 3 }, 1820), true);
        assert.strictEqual(bcCbCount, 2);
        mtCh.stop();

        mt.stop();
    });

    /* 17. Lead-Car Headway HUD, 12V Battery SoC %, PHEV-Only HV Gauge SoC, Cabin Temp Car-Box & On-Demand Signal Gating */
    await test('Lead-car headway HUD, 12V SoC %, PHEV-only HV gauge SoC, cabin temp car-box, and dynamic on-demand signal teardown', async () => {
        // A. Pure signal decoders: 12V SoC %, Cabin Temp, and LeadVehicleTracker
        assert.strictEqual(decodeStatusBattery2({ conditionBatteryChargingCondition: 86 }), 86);
        assert.strictEqual(decodeStatusBattery2({ conditionBatteryChargingCondition: 0 }), 0);
        assert.strictEqual(decodeStatusBattery2({ conditionBatteryChargingCondition: 255 }), null, '255 invalid must return null');

        assert.strictEqual(decodeCabinTemp({ temperatureInside: 160 }), 22.0); // 160 * 0.1 + 6.0 = 22.0C (72F)
        assert.strictEqual(decodeCabinTemp({ temperatureInside: 146 }), 20.6); // Real G30 road-test raw=146 -> 20.6C (69F)
        assert.strictEqual(decodeCabinTemp({ temperatureInside: 154 }), 21.4); // Real G30 road-test raw=154 -> 21.4C (71F)
        assert.strictEqual(decodeCabinTemp({ temperatureInside: 0 }), 6.0);
        assert.strictEqual(decodeCabinTemp({ temperatureInside: 255 }), null, '255 invalid must return null');

        const lt = new LeadVehicleTracker();
        assert.strictEqual(lt.snapshot(100, 1000).active, false);
        // Feed DataFrontVehicle: 576 * 0.0625 = 36.0m at 72 km/h (20 m/s) -> 1.80s headway
        lt.feedDataFront({ frontVehicleObjectID: 7, frontVehicleGapX: 576, qualifierEventDataFunctionFrontVehicle: 0 }, 1000);
        let lSnap = lt.snapshot(72, 1050);
        assert.strictEqual(lSnap.active, true);
        assert(Math.abs(lSnap.gapM - 36.0) < 0.01);
        assert(Math.abs(lSnap.headwaySec - 1.8) < 0.02);

        // 500ms later, gap closes from 36.0m -> 31.0m (-5.0m in 0.5s = -10 m/s = -36 km/h closing)
        lt.feedDataFront({ frontVehicleObjectID: 7, frontVehicleGapX: 496, qualifierEventDataFunctionFrontVehicle: 0 }, 1500);
        lSnap = lt.snapshot(72, 1520);
        assert(lSnap.relSpeedKmh < -20, 'closing gap must yield negative relSpeedKmh, got ' + lSnap.relSpeedKmh);
        const hwFmt = formatLeadHeadwayParts(lSnap, unitsMod.US_PRESET, 'full');
        assert.strictEqual(hwFmt.primaryStr, '1.6s');
        assert(hwFmt.secDistStr.indexOf('ft') > 0);
        assert(hwFmt.deltaStr.indexOf('-') === 0 && hwFmt.deltaStr.indexOf('mph') > 0, 'closing speed must format in mph');

        // Below 12 km/h creep: headwaySec is null so primary readout shows distance cleanly instead of 9.9s noise
        const creepSnap = lt.snapshot(5, 1600);
        assert.strictEqual(creepSnap.headwaySec, null);
        const creepFmt = formatLeadHeadwayParts(creepSnap, unitsMod.METRIC_PRESET, 'compact');
        assert.strictEqual(creepFmt.primaryStr, '31 m');
        assert.strictEqual(creepFmt.secDistStr, '');
        assert.strictEqual(creepFmt.deltaStr, '');

        // Staleness > 2.5s or explicit EVENT_DATA_NOT_AVAILABLE clears lead vehicle immediately
        assert.strictEqual(lt.snapshot(72, 4200).active, false, 'stale radar data >2.5s must auto-hide');
        lt.feedDataFront({ frontVehicleObjectID: 7, frontVehicleGapX: 400, qualifierEventDataFunctionFrontVehicle: 0 }, 4500);
        assert.strictEqual(lt.snapshot(72, 4550).active, true);
        lt.feedDataFront({ frontVehicleObjectID: 255, frontVehicleGapX: 4095, qualifierEventDataFunctionFrontVehicle: 2 }, 4600);
        assert.strictEqual(lt.snapshot(72, 4620).active, false, 'EVENT_DATA_NOT_AVAILABLE must clear lead vehicle immediately');

        // B. OverlayRenderer: PHEV-only hv_soc_gauge, cabin_temp toggle, and hud_headway geometry across nudges
        const r = new OverlayRenderer({ allowPanel: true });
        const phevModel = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 96, rpm: 0, hvKw: 14.0, soc: 68, soc12: 86, v12: 14.0, cabinTempC: 22.0,
                stage: 'D', program: 'D', gear: 6,
                leadVehicle: { active: true, gapM: 32.0, headwaySec: 1.2, relSpeedKmh: -11.0, status: 'ok' },
            },
        };

        [-40, 0, 40].forEach((nudge) => {
            r.render(phevModel, { enabled: true, hudHeadway: 'full', hudNudgeX: nudge, hudNudgeY: nudge }, 5000);
            const hwL = r.layers.hud_headway;
            assert(hwL && hwL.visible, 'hud_headway must be visible when leadVehicle.active=true');
            const hudIssues = visible.check([{ id: 'hud_headway', x: hwL.rect.x, y: hwL.rect.y, w: hwL.rect.w, h: hwL.rect.h }], 'hud');
            assert.strictEqual(hudIssues.length, 0, 'hud_headway must pass visible.check at nudge=' + nudge + ': ' + hudIssues.join(', '));
            assert(hwL.rect.y + hwL.rect.h <= visible.HUD_ACC_ASSIST[1], 'hud_headway must stay strictly above ACC y=202');
            assert(hwL.rect.x + hwL.rect.w < visible.HUD_STOCK_NAV[0], 'hud_headway must stay strictly left of HUD nav x=405');
        });

        // Turning off hudHeadway or having no lead car hides hud_headway
        r.render(phevModel, { enabled: true, hudHeadway: 'off' }, 5100);
        assert.strictEqual(r.layers.hud_headway.visible, false, 'hudHeadway=off must hide hud_headway');

        // PHEV vs ICE: hv_soc_gauge MUST be hidden on ICE cars even if soc were present!
        assert.strictEqual(r.layers.hv_soc_gauge.visible, true, 'PHEV must show hv_soc_gauge');
        const iceModel = Object.assign({}, phevModel, {
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
        });
        r.render(iceModel, { enabled: true, hvSocGauge: true }, 5200);
        assert.strictEqual(r.layers.hv_soc_gauge.visible, false, 'ICE cars must NEVER render hv_soc_gauge over their oil-temp gauge');

        // Turning off cabinTempDisplay hides cabin_temp
        r.render(phevModel, { enabled: true, cabinTempDisplay: false, hvSocGauge: false }, 5300);
        assert.strictEqual(r.layers.cabin_temp.visible, false, 'cabinTempDisplay=false must hide cabin_temp');
        assert.strictEqual(r.layers.hv_soc_gauge.visible, false, 'hvSocGauge=false must hide hv_soc_gauge');

        // C. Strict On-Demand Subscription Gating (`SignalHub.syncDemand` tears down disabled SOME/IP watchers)
        const watched = {};
        const shutdownCounts = {};
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const fakeSignals = {
            watch(iface) {
                watched[iface] = (watched[iface] || 0) + 1;
                return Promise.resolve({
                    iface,
                    available: true,
                    shutdown() {
                        shutdownCounts[iface] = (shutdownCounts[iface] || 0) + 1;
                        return Promise.resolve();
                    },
                });
            },
        };
        const settingsValues = {
            enabled: true,
            demo: 'off',
            displayTarget: 'both',
            hudHeadway: 'full',
            cabinTempDisplay: true,
            widgetMedia: true,
            widgetTrip: true,
        };
        const demandHub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: appSpec,
            settings: { values: settingsValues, get: (k) => settingsValues[k] },
            signals: fakeSignals,
        }, { noDiag: true, ipcDir: path.join(os.tmpdir(), 'no-ipc-demand-' + process.pid) });

        demandHub.start();
        await new Promise((res) => setTimeout(res, 25));
        assert.strictEqual(demandHub.activeWatchers().gapAhead, true);
        assert.strictEqual(demandHub.activeWatchers().climate, true);
        assert.strictEqual(demandHub.activeWatchers().climateMaster, true);
        assert.strictEqual(demandHub.activeWatchers().media, true);
        assert.strictEqual(watched['de.bmw.dass.GapVehicleAhead'], 1);
        assert.strictEqual(watched['de.bmw.infotainment.climate.Climate2'], 1);
        assert.strictEqual(watched['de.bmw.infotainment.climate.climatemaster.ClimateMaster'], 1);

        // Turn OFF hudHeadway, cabinTempDisplay, and right-wing widgets -> proxies MUST shut down!
        settingsValues.hudHeadway = 'off';
        settingsValues.cabinTempDisplay = false;
        settingsValues.widgetMedia = false;
        settingsValues.widgetTrip = false;
        demandHub.syncDemand(settingsValues, { diagVisible: false });
        await new Promise((res) => setTimeout(res, 25));
        assert.strictEqual(demandHub.activeWatchers().gapAhead, false);
        assert.strictEqual(demandHub.activeWatchers().climate, false);
        assert.strictEqual(demandHub.activeWatchers().climateMaster, false);
        assert.strictEqual(demandHub.activeWatchers().media, false);
        assert.strictEqual(shutdownCounts['de.bmw.dass.GapVehicleAhead'], 1, 'GapVehicleAhead proxy must be shut down when hudHeadway=off');
        assert.strictEqual(shutdownCounts['de.bmw.infotainment.climate.Climate2'], 1, 'Climate2 proxy must be shut down when cabinTempDisplay=false');
        assert.strictEqual(shutdownCounts['de.bmw.infotainment.climate.climatemaster.ClimateMaster'], 1, 'ClimateMaster proxy must be shut down when cabinTempDisplay=false');
        assert.strictEqual(shutdownCounts['de.bmw.infotainment.hmi.hmimediastate.HmiMediaState'], 1, 'HmiMediaState proxy must be shut down when right widgets are off');

        // Re-enabling hudHeadway & cabinTempDisplay cleanly re-subscribes
        settingsValues.hudHeadway = 'compact';
        settingsValues.cabinTempDisplay = true;
        demandHub.syncDemand(settingsValues, { diagVisible: false });
        await new Promise((res) => setTimeout(res, 25));
        assert.strictEqual(demandHub.activeWatchers().gapAhead, true);
        assert.strictEqual(demandHub.activeWatchers().climate, true);
        assert.strictEqual(demandHub.activeWatchers().climateMaster, true);
        assert.strictEqual(watched['de.bmw.dass.GapVehicleAhead'], 2);
        assert.strictEqual(watched['de.bmw.infotainment.climate.Climate2'], 2);
        assert.strictEqual(watched['de.bmw.infotainment.climate.climatemaster.ClimateMaster'], 2);

        demandHub.stop();
    });

    /* 18. BMW MainApp & MGU Store OAP Package Manifest + JS Entry Validation */
    await test('OAP package manifest, RHMI XML/JSON parity, and JS entry validation (MainApp installer rules)', () => {
        const srcDir = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source');
        if (!fs.existsSync(srcDir)) {
            if (process.env.CI || process.env.REQUIRE_DIST === '1') {
                throw new Error('dist/id7_cockpit_plus/source must exist (run build.py --stub-sdk id7_cockpit_plus first)');
            }
            console.log('  SKIP built OAP package manifest validation (dist/id7_cockpit_plus not built locally without Python 3)');
            return;
        }

        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const pkg = JSON.parse(fs.readFileSync(path.join(srcDir, 'package.json'), 'utf8'));

        // MainApp package.json manifest schema & JS entry point requirements
        assert.strictEqual(pkg.name, 'id7_cockpit_plus');
        assert.strictEqual(pkg.version, appSpec.version);
        assert(/^\d+\.\d+\.\d+$/.test(pkg.version), 'package.json version must be strict x.y.z semver');
        assert.strictEqual(pkg.main, 'javascript/app.js', 'package.json MUST declare main: "javascript/app.js" for MainApp');
        assert(fs.statSync(path.join(srcDir, pkg.main)).isFile(), 'package.json main entry file must exist in package');
        assert.strictEqual(pkg.private, false, 'package.json must set private: false');
        assert(typeof pkg.author === 'string' && pkg.author.length > 0, 'package.json must carry string author');
        assert(typeof pkg.license === 'string' && pkg.license.length > 0, 'package.json must carry string license');
        assert(pkg.engines && typeof pkg.engines.node === 'string', 'package.json must carry engines.node');
        assert.strictEqual(pkg.mguAppStartType, 'autostart', 'id7_cockpit_plus must declare mguAppStartType: "autostart"');
        assert.deepStrictEqual(pkg.mguHmi, ['ID7']);

        const oap = pkg.oapAppSettings;
        assert(oap && typeof oap === 'object', 'oapAppSettings must be present');
        assert.strictEqual(oap.someipManifest, 'manifest.json');
        assert(/^[A-Z0-9]{4}$/.test(oap.loggingId), 'oapAppSettings.loggingId must be 4 uppercase chars');

        // permissions.json & npm-shrinkwrap.json
        const perms = JSON.parse(fs.readFileSync(path.join(srcDir, 'permissions.json'), 'utf8'));
        assert(Array.isArray(perms.masterAccessTable) && Array.isArray(perms.masterRegistrationTable),
            'permissions.json must define masterAccessTable and masterRegistrationTable');
        const shrink = JSON.parse(fs.readFileSync(path.join(srcDir, 'npm-shrinkwrap.json'), 'utf8'));
        assert.strictEqual(shrink.name, pkg.name);
        assert.strictEqual(shrink.version, pkg.version);

        // SOME/IP manifest.json (+ local G30 interface catalog check when available)
        const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));
        assert(manifest.proxies && typeof manifest.proxies === 'object');
        assert(manifest.services && typeof manifest.services === 'object');

        const g30CatalogPath = path.join(ROOT, 'design', 'resources', 'g30-someip-interfaces.json');
        if (fs.existsSync(g30CatalogPath)) {
            const rawCat = fs.readFileSync(g30CatalogPath, 'utf8');
            const db = JSON.parse(rawCat.slice(rawCat.indexOf('{')));
            const problems = [];
            const members = (ifData, key, depth) => {
                const base = ifData.extends && depth < 20 ? db.interfaces[ifData.extends] : null;
                return Object.assign({}, base ? members(base, key, depth + 1) : {}, ifData[key]);
            };
            Object.keys(manifest.proxies).forEach((id) => {
                const ifData = db.interfaces[id];
                if (!ifData) { problems.push(id + ': missing interface'); return; }
                const cfg = manifest.proxies[id];
                if (cfg === '*') return;
                const inst = cfg.instances;
                if (inst && inst !== '*') {
                    (Array.isArray(inst) ? inst : [inst]).forEach((n) => {
                        if (!/\$\{userId\}/.test(n) && !(db.instanceIDs[id] && db.instanceIDs[id][n])) {
                            problems.push(id + ': missing instance ' + n);
                        }
                    });
                }
                const fields = members(ifData, 'fields', 0);
                Object.keys(cfg.attributes || {}).forEach((fn) => {
                    const fd = fields[fn];
                    if (!fd) { problems.push(id + ': missing field ' + fn); return; }
                    const mode = String(cfg.attributes[fn]);
                    [['r', 'getter'], ['w', 'setter'], ['s', 'notifier']].forEach((pair) => {
                        if (mode.indexOf(pair[0]) >= 0 && !fd[pair[1]]) {
                            problems.push(id + '.' + fn + ': missing ' + pair[1]);
                        }
                    });
                });
                const methods = members(ifData, 'methods', 0);
                (cfg.methods || []).forEach((mn) => { if (!methods[mn]) problems.push(id + ': missing method ' + mn); });
                const events = members(ifData, 'events', 0);
                (cfg.broadcasts || []).forEach((bn) => { if (!events[bn]) problems.push(id + ': missing broadcast ' + bn); });
            });
            assert.deepStrictEqual(problems, [], 'SOME/IP manifest problems against G30 catalog: ' + problems.join('; '));
        }

        // RHMI application.xml <-> uiDescription.json parity
        const id7Dir = path.join(srcDir, 'rhmiData', 'uiDescriptions', 'ID7');
        const xml = fs.readFileSync(path.join(id7Dir, 'application.xml'), 'utf8');
        const uiDesc = JSON.parse(fs.readFileSync(path.join(id7Dir, 'uiDescription.json'), 'utf8'));
        assert.strictEqual(uiDesc.schemaVersion, '1.3.0');
        assert(xml.indexOf('<property id="1"') < 0, 'application.xml should not emit custom property id="1" on stock widgets');

        // Compile-check every packaged .js file as a CommonJS module (as oap_link.nodeCheck does)
        const walkJs = (dir, acc) => {
            fs.readdirSync(dir).forEach((n) => {
                const p = path.join(dir, n);
                if (fs.statSync(p).isDirectory()) walkJs(p, acc);
                else if (n.endsWith('.js')) acc.push(p);
            });
            return acc;
        };
        const packagedJs = walkJs(srcDir, []);
        assert(packagedJs.length >= 20);
        packagedJs.forEach((f) => {
            const text = fs.readFileSync(f, 'utf8');
            new vm.Script(Module.wrap(text), { filename: f });
        });
    });

    /* 19. v0.8.2: Cabin Temp Option A + HVAC Mode Color Coding & Non-Redundant Charging Widget */
    await test('v0.8.2: Cabin Temp Option A + HVAC color coding (AC blue, Fan white, Heating orange) & de-duplicated Charging widget', () => {
        // A. HVAC thermal mode classifier (Climate2 + ClimateMaster)
        let hs = createHvacState();
        assert.strictEqual(resolveHvacMode(hs, 22.0), null, 'empty HVAC state must return null (white fallback)');

        // Summer AC cooling: ClimateMaster ON + AC ON + target 20C while cabin is 25C
        feedHvacClimateMaster(hs, 'statusClimateSystemOn', [{ operationZone: 'DRIVER', airConditioningOn: true }]);
        feedHvacClimateMaster(hs, 'statusAirCondAC', [{ operationZone: 'DRIVER', acButton: true }]);
        feedHvacClimateMaster(hs, 'statusTemperature', [{ operationZone: 'DRIVER', targetTemperature: 20.0 }]);
        assert.strictEqual(resolveHvacMode(hs, 25.0), 'cooling');

        // Winter AUTO cabin warming: AC dehumidifier button stays ON, but cabin is 15.5C and target is 21.5C -> MUST be 'heating' (orange)!
        feedHvacClimateMaster(hs, 'statusTemperature', [{ operationZone: 'DRIVER', targetTemperature: 21.5 }]);
        assert.strictEqual(resolveHvacMode(hs, 15.5), 'heating', 'winter AUTO heating with AC dehumidifier on must classify as heating');

        // Fan-only ventilation: AC button OFF, target near cabin temp -> 'fan' (white)
        feedHvacClimateMaster(hs, 'statusAirCondAC', [{ operationZone: 'DRIVER', acButton: false }]);
        feedHvacClimate2(hs, 'statusAirConditionDRStatus', { statusBlowerSettingDR: 4, statusAirInjectionManifoldProgramDR: 'VENT' });
        assert.strictEqual(resolveHvacMode(hs, 21.2), 'fan');

        // Front Defrost / HI override -> 'heating'; MAX AC override -> 'cooling'; System OFF -> 'off'
        feedHvacClimate2(hs, 'statusACFrontFunctions', { statusDefrost: 'DEFROST_EIN' });
        assert.strictEqual(resolveHvacMode(hs, 21.2), 'heating');
        feedHvacClimate2(hs, 'statusACFrontFunctions', { statusDefrost: 'DEFROST_AUS' });
        feedHvacClimateMaster(hs, 'statusAirCondMaxAC', [{ operationZone: 'DRIVER', maxAirConditioning: true }]);
        assert.strictEqual(resolveHvacMode(hs, 21.2), 'cooling');
        feedHvacClimateMaster(hs, 'statusClimateSystemOn', [{ operationZone: 'DRIVER', airConditioningOn: false }]);
        assert.strictEqual(resolveHvacMode(hs, 21.2), 'off');

        // B. Cabin Temp Option A pixel colors (Blue for cooling, White for fan/unknown, Orange for heating)
        assert.strictEqual(cabinHvacPalette('cooling').val, '#5bc8ff');
        assert.strictEqual(cabinHvacPalette('heating').val, '#ff9f43');
        assert.strictEqual(cabinHvacPalette('fan').val, '#f2f5fa');
        assert.strictEqual(cabinHvacPalette(null).val, '#f2f5fa');

        const r = new OverlayRenderer({ allowPanel: true });
        const countValuePixels = (cv) => {
            let blue = 0, orange = 0, white = 0;
            for (let y = 24; y <= 45; y++) {
                for (let x = 4; x < cv.w - 2; x++) {
                    const o = (y * cv.w + x) * 4;
                    const pr = cv.d[o], pg = cv.d[o + 1], pb = cv.d[o + 2], pa = cv.d[o + 3];
                    if (pa < 200) continue;
                    if (pb > pr + 60 && pg > 140) blue++;
                    else if (pr > pb + 90 && pg > 110) orange++;
                    else if (pr > 220 && pg > 220 && pb > 220) white++;
                }
            }
            return { blue, orange, white };
        };

        const baseModel = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 72, rpm: 0, hvKw: 12.0, hvVolts: 364, soc: 68, soc12: 86, v12: 14.0,
                cabinTempC: 22.0, cabinHvacMode: 'cooling', stage: 'D', program: 'D', gear: 6,
            },
        };

        r.render(baseModel, { enabled: true }, 7000);
        const pxCool = countValuePixels(r.layers.cabin_temp.cv);
        assert(pxCool.blue > 40 && pxCool.orange === 0, 'AC cooling must render blue cabin temp value pixels, got ' + JSON.stringify(pxCool));

        baseModel.telemetry.cabinHvacMode = 'heating';
        r.render(baseModel, { enabled: true }, 7100);
        const pxHeat = countValuePixels(r.layers.cabin_temp.cv);
        assert(pxHeat.orange > 40 && pxHeat.blue === 0, 'Heating must render orange cabin temp value pixels, got ' + JSON.stringify(pxHeat));

        baseModel.telemetry.cabinHvacMode = 'fan';
        r.render(baseModel, { enabled: true }, 7200);
        const pxFan = countValuePixels(r.layers.cabin_temp.cv);
        assert(pxFan.white > 40 && pxFan.blue === 0 && pxFan.orange === 0, 'Fan-only must render white cabin temp value pixels, got ' + JSON.stringify(pxFan));

        // C. Session addedKwh integration & Non-Redundant Charging Widget clearance above world y = 550
        const chgRaw = { wirePlugged: true, plugLocked: true, phases: 1, lscStatus: 'active', endHour: 16, endMin: 35, residualMin: 129, targetSoc: 100 };
        let cState = computeChargingState(chgRaw, { speedKmh: 0, rpm: 0, hvKw: -3.6, soc: 70, stage: 'P' }, 10000);
        assert.strictEqual(cState.active, true);
        assert.strictEqual(cState.plugLocked, true);
        assert.strictEqual(cState.phases, 1);
        // 10 seconds later at 3.6 kW = +0.01 kWh; plus SoC rising 70 -> 80% (~1.08 kWh)
        cState = computeChargingState(chgRaw, { speedKmh: 0, rpm: 0, hvKw: -3.6, soc: 80, stage: 'P' }, 20000);
        assert(cState.addedKwh > 1.0, 'session addedKwh must track charging energy, got ' + cState.addedKwh);

        const chgModel = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 0, rpm: 0, hvKw: -3.6, hvVolts: 396, battTempC: 24.5, soc: 80, soc12: 91,
                cabinTempC: 21.0, cabinHvacMode: null, stage: 'P', program: 'D', gear: 0,
                charging: cState,
            },
        };
        r.render(chgModel, { enabled: true }, 20100);
        const rwCv = r.layers.right_widget.cv;
        let heroClockPixels = 0;
        let lowerGridPixels = 0;
        let belowSafeZonePixels = 0;
        for (let y = 170; y <= 232; y++) {
            for (let x = 60; x <= 312; x++) {
                if (rwCv.d[(y * rwCv.w + x) * 4 + 3] > 200) heroClockPixels++;
            }
        }
        for (let y = 298; y <= 416; y++) {
            for (let x = 28; x <= 346; x++) {
                if (rwCv.d[(y * rwCv.w + x) * 4 + 3] > 200) lowerGridPixels++;
            }
        }
        // World y = 550 corresponds to ry = 550 - 88 = 462; verify ry >= 428 has ZERO pixels!
        for (let y = 428; y < rwCv.h; y++) {
            for (let x = 0; x < rwCv.w; x++) {
                if (rwCv.d[(y * rwCv.w + x) * 4 + 3] > 0) belowSafeZonePixels++;
            }
        }
        assert(heroClockPixels > 800, 'enlarged 68px finish clock must paint substantial hero pixels, got ' + heroClockPixels);
        assert(lowerGridPixels > 500, 'non-redundant 2x2 charging grid must populate lower deck, got ' + lowerGridPixels);
        assert.strictEqual(belowSafeZonePixels, 0, 'charging widget must leave ry >= 428 (world y >= 516) 100% clear of stock range labels');

        // Unplugging resets session addedKwh cleanly
        chgRaw.wirePlugged = false;
        chgRaw.plugLocked = false;
        chgRaw.lscStatus = 'done';
        const cUnplugged = computeChargingState(chgRaw, { speedKmh: 0, rpm: 0, hvKw: 0, soc: 80, stage: 'P' }, 25000);
        assert.strictEqual(cUnplugged.active, false);
        assert.strictEqual(cUnplugged.addedKwh, null);
    });

    /* 20. v0.8.3: Local Timezone Finish Clock, Smoothed Charging ETA, BC Cycling While Charging, Larger Media & Alert Preview */
    await test('v0.8.3: Local timezone Est. Finish (PST vs UTC), smoothed ETA, BC cycling while charging & alert preview', () => {
        // A. Timezone offset from car clock (13:44 PST when UTC is 21:44 -> -480 min)
        const utc2144 = Date.UTC(2026, 10, 19, 21, 44, 0); // Nov 19, 2026 21:44 UTC = 13:44 PST
        assert.strictEqual(calcCarClockOffsetMin(13, 44, utc2144), -480);
        assert.strictEqual(calcCarClockOffsetMin(22, 44, utc2144), 60);

        // With 85 min remaining at 13:44 PST (21:44 UTC), Est. Finish MUST be 15:09 (NEVER 23:09 UTC!)
        const tzRaw = { wirePlugged: true, plugLocked: true, lscStatus: 'active', residualMin: 85, targetSoc: 100 };
        const tzState = computeChargingState(tzRaw, { speedKmh: 0, rpm: 0, hvKw: -2.8, soc: 63, stage: 'P', localOffsetMin: -480 }, utc2144);
        assert.strictEqual(tzState.remainText, '1h 25m');
        assert.strictEqual(tzState.finishTimeText, '15:09', 'Est. Finish must use car local timezone (15:09 PST, not 23:09 UTC)');

        // B. Fallback ETA smoothing: brief 1-second dip from 2.8 kW -> 1.4 kW must NOT double remainMin!
        const smRaw = { wirePlugged: true, lscStatus: 'active', targetSoc: 100 };
        const s0 = computeChargingState(smRaw, { speedKmh: 0, rpm: 0, hvKw: -2.8, soc: 63, stage: 'P', localOffsetMin: -480 }, utc2144);
        const s1 = computeChargingState(smRaw, { speedKmh: 0, rpm: 0, hvKw: -1.4, soc: 63, stage: 'P', localOffsetMin: -480 }, utc2144 + 1000);
        assert(Math.abs(s1.remainMin - s0.remainMin) <= 4,
            'brief 1s kW dip must be smoothed in ETA (s0=' + s0.remainMin + ', s1=' + s1.remainMin + ')');

        // C. BC button cycles Charging -> Trip -> Fuel -> Media -> Off -> Charging while plugged in!
        const r = new OverlayRenderer({ allowPanel: true });
        const model = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 0, rpm: 0, hvKw: -2.8, hvVolts: 396, battTempC: 24.0, soc: 72, soc12: 91,
                cabinTempC: 20.0, stage: 'P', program: 'D', gear: 0,
                media: { active: true, playing: true, title: 'Finally, a Vaccine for...', artist: 'The Daily - Subscriber Feed', elapsedSec: 120, totalSec: 723, remainSec: 603, frac: 0.17, bcStep: 5 },
                charging: tzState,
            },
        };
        const opts = { enabled: true, widgetMedia: true, widgetTrip: true };
        r.render(model, opts, 1000);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'charging', 'charging must auto-open on charging widget');
        model.telemetry.media.bcStep = 6;
        r.render(model, opts, 1200);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'trip', '1st BC click while charging must switch to trip');
        model.telemetry.media.bcStep = 7;
        r.render(model, opts, 1400);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'fuel', '2nd BC click while charging must switch to fuel');
        model.telemetry.media.bcStep = 8;
        r.render(model, opts, 1600);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'media', '3rd BC click while charging must switch to media');
        model.telemetry.media.bcStep = 9;
        r.render(model, opts, 1800);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'off', '4th BC click while charging must hide right widget');
        model.telemetry.media.bcStep = 10;
        r.render(model, opts, 2000);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'charging', '5th BC click must cycle back to charging');

        // D. Smart alert preview auto-switches right_widget to 'tpms' & HUD (and NEVER draws tiny text on brake_rail)
        model.previewAlert = {
            id: 'tpms', severity: 'red', corner: 'FL', seq: 1,
            label: 'FL 21psi', hudText: 'Tire Pressure Critical', title: 'TIRE FLAT - CRITICAL',
            detail: 'Front Left: 21 psi (Target 35 psi)',
        };
        r.render(model, opts, 2000);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'tpms', 'previewAlert must auto-switch right_widget to tpms alert view');
        assert.strictEqual(r.layers.brake_rail.visible, false, 'brake_rail must stay hidden in Park without tiny alert text');
    });

    /* 21. v0.8.5: Highway Shields (US-101, I-880, CA-85) in HUD Nav + Calibrated Right-Wing Gauge Backdrop */
    await test('v0.8.5: HUD highway shield extraction (US-101, I-880, CA-85), vector shield rendering & calibrated gauge backdrop', () => {
        const { decodeDescription } = require(path.join(APP_DIR, 'nav_tracker'));
        const { drawHudRoadBanner, ROAD_W, ROAD_H } = require(path.join(APP_DIR, 'hud_nav_renderer'));
        const { buildStockBackdrop } = require(path.join(APP_DIR, 'image_decode'));
        const { Canvas } = require('./kit/canvas');

        // A. Text extraction: Exit + US-101
        const d1 = decodeDescription({ description: { elements: [{ text: 'Exit 399A US-101 N Bayshore Fwy' }] } }, true);
        assert.strictEqual(d1.exitBadge, '399A');
        assert.deepStrictEqual(d1.shields, [{ kind: 'us', num: '101' }]);
        assert.strictEqual(d1.road, 'N Bayshore Fwy');

        // B. Text extraction: Interstate + State Route interchange
        const d2 = decodeDescription({ description: { elements: [{ text: 'I-880 N / CA-237 W' }] } }, false);
        assert.deepStrictEqual(d2.shields, [{ kind: 'interstate', num: '880' }, { kind: 'state', num: '237' }]);

        // C. Native BMW el.icon objects (Exit icon + Interstate icon + street text)
        const d3 = decodeDescription({
            description: {
                elements: [
                    { icon: { text: '12B' } },
                    { icon: { type: 'INTERSTATE', text: '280' } },
                    { text: 'North / Wolfe Rd' },
                ],
            },
        }, true);
        assert.strictEqual(d3.exitBadge, '12B');
        assert.deepStrictEqual(d3.shields, [{ kind: 'interstate', num: '280' }]);
        assert.strictEqual(d3.road, 'North / Wolfe Rd');

        // D. Must NOT false-trigger on plain street addresses
        const d4 = decodeDescription({ description: { elements: [{ text: '101 Main St' }] } }, false);
        assert.deepStrictEqual(d4.shields, []);
        assert.strictEqual(d4.road, '101 Main St');

        // E. Vector shield rendering produces red/blue Interstate pixels + white US shield pixels + green State pixels
        const cv = new Canvas(ROAD_W, ROAD_H);
        const ok = drawHudRoadBanner(cv, {
            exitBadge: '399A',
            shields: [{ kind: 'interstate', num: '880' }, { kind: 'us', num: '101' }],
            road: 'N Bayshore Fwy',
        });
        assert.strictEqual(ok, true);
        let redPx = 0, bluePx = 0, greenPx = 0, whitePx = 0;
        for (let i = 0; i < cv.d.length; i += 4) {
            if (cv.d[i + 3] < 200) continue;
            const r0 = cv.d[i], g0 = cv.d[i + 1], b0 = cv.d[i + 2];
            if (r0 > 180 && g0 < 80 && b0 < 80) redPx++;
            else if (b0 > 180 && r0 < 70 && g0 < 120) bluePx++;
            else if (g0 > 110 && r0 < 60 && b0 < 90) greenPx++;
            else if (r0 > 220 && g0 > 220 && b0 > 220) whitePx++;
        }
        assert(redPx > 40 && bluePx > 120, 'Interstate shield must paint red crown + royal blue body (red=' + redPx + ', blue=' + bluePx + ')');
        assert(greenPx > 120, 'Exit badge must paint green body');
        assert(whitePx > 200, 'US shield + road text must paint bright white pixels');

        // F. Homography-calibrated G30 right-wing backdrop covers pointed top-left eyebrow tip (1248, 96),
        //    trims top-right bezel purple zone (1560, 122), fills mid-right cyan bezel (1755, 355),
        //    and trims bottom '100 %' / 'Power %' strip (1560, 610 === 0 while 1560, 592 > 20).
        const cov = { w: 176, h: 176, d: Buffer.alloc(176 * 176 * 4, 220) };
        const bg = buildStockBackdrop(cov, 536, 520, { ox: 1244, oy: 88, vx: 220, vy: 252 });
        const alphaAt = (wx, wy) => bg[((wy - 88) * 536 + (wx - 1244)) * 4 + 3];
        assert(alphaAt(1248, 96) > 20, 'backdrop must fill pointed top-left eyebrow tip at (1248, 96)');
        assert.strictEqual(alphaAt(1560, 122), 0, 'backdrop must NOT exceed top-right bezel at (1560, 122)');
        assert(alphaAt(1768, 355) > 20, 'backdrop must fill mid-right bezel curve out to (1768, 355)');
        assert.strictEqual(alphaAt(1776, 355), 0, 'backdrop must NOT spill past outer-right bezel at (1776, 355)');
        assert.strictEqual(alphaAt(1400, 600), 0, 'backdrop must NOT spill onto bottom-left map at (1400, 600)');
        assert(alphaAt(1560, 592) > 20, 'backdrop must reach bottom-right gauge curve at (1560, 592)');
        assert.strictEqual(alphaAt(1560, 606), 0, 'backdrop must stop cleanly above Power % / 100% strip at y>=604');
    });

    /* 22. v0.8.6: Two-Level Stacked HUD Lane Guidance & Promotion Slide-Down Animation */
    await test('v0.8.6: Two-level stacked HUD lane guidance (rows[0]+rows[1]), dtd ordering & promotion animation', () => {
        const { NavTracker, decodeLanes } = require(path.join(APP_DIR, 'nav_tracker'));
        const { drawHudNav, hudNavKey, NW, NH } = require(path.join(APP_DIR, 'hud_nav_renderer'));
        const { Canvas } = require('./kit/canvas');

        const rowImmediate = {
            uid: '10',
            distanceToDestination: 5200,
            lanes: [
                { directionToFollow: 'NONE', otherDirections: [], isHighlighted: false, additionalLaneInfo: 'HOV' },
                { directionToFollow: 'STRAIGHT_ON', otherDirections: [], isHighlighted: true, additionalLaneInfo: 'NONE' },
                { directionToFollow: 'STRAIGHT_ON', otherDirections: [], isHighlighted: true, additionalLaneInfo: 'NONE' },
                { directionToFollow: 'STRAIGHT_ON', otherDirections: ['RIGHT'], isHighlighted: true, additionalLaneInfo: 'NONE' },
            ],
            laneMarkers: ['SOLID', 'SOLID', 'DASHED', 'DASHED', 'SOLID'],
            recommendedCarPositionLaneIndex: 2,
        };
        const rowUpcoming = {
            uid: '11',
            distanceToDestination: 4700,
            lanes: [
                { directionToFollow: 'NONE', otherDirections: ['STRAIGHT_ON'], isHighlighted: false, additionalLaneInfo: 'NONE' },
                { directionToFollow: 'NONE', otherDirections: ['STRAIGHT_ON'], isHighlighted: false, additionalLaneInfo: 'NONE' },
                { directionToFollow: 'SLIGHT_RIGHT', otherDirections: [], isHighlighted: true, additionalLaneInfo: 'NONE' },
                { directionToFollow: 'RIGHT', otherDirections: [], isHighlighted: true, additionalLaneInfo: 'NONE' },
            ],
            laneMarkers: ['SOLID', 'DASHED', 'DASHED', 'DASHED', 'SOLID'],
            recommendedCarPositionLaneIndex: 3,
        };

        // A. Multi-row decoding self-orders by distanceToDestination (larger dtd = immediate lower row)
        const decReversed = decodeLanes({ rows: [rowUpcoming, rowImmediate] });
        assert(decReversed && decReversed.uid === '10' && decReversed.next && decReversed.next.uid === '11',
            'decodeLanes must place larger dtd row in primary lower slot and smaller dtd row in upper next slot');

        // B. NavTracker tracks 2 stacked rows and fires promotion animation when upper row promotes into lower row
        const nt = new NavTracker({ crStatusPath: '/nonexistent/cr', wazeStatusPath: '/nonexistent/woc' });
        nt.feedField('guidance', 'guidanceState', 'ACTIVE', 1000);
        nt.feedField('guidance', 'conclusiveDart', {
            maneuver: {
                branch: {
                    branchType: 'HIGHWAY_OUT_RIGHT',
                    formattedDistance: { distance: '0.4', unit: 'MILE_US' },
                    description: { elements: [{ text: 'Exit 399A US-101 N Bayshore Fwy' }] },
                },
            },
        }, 1050);
        nt.feedField('guidance', 'currentLaneGuiding', { rows: [rowImmediate, rowUpcoming] }, 1100);
        const snapStacked = nt.snapshot(20000, 1150);
        assert.strictEqual(snapStacked.hasStackedLanes, true);
        assert.strictEqual(snapStacked.laneAnimating, false);
        assert(snapStacked.summary.indexOf('[4+4 lanes]') >= 0, 'summary should note stacked lane counts, got ' + snapStacked.summary);

        // Drive past first split: rowImmediate disappears, rowUpcoming promotes to rows[0]!
        nt.feedField('guidance', 'currentLaneGuiding', { rows: [rowUpcoming] }, 2000);
        const snapAnimMid = nt.snapshot(20200, 2210);
        assert.strictEqual(snapAnimMid.laneAnimating, true, 'promotion must trigger laneAnimating=true');
        assert(snapAnimMid.show.lanes.anim && snapAnimMid.show.lanes.anim.t > 0.4 && snapAnimMid.show.lanes.anim.t < 0.6);
        assert(snapAnimMid.show.lanes.anim.droppedRow && snapAnimMid.show.lanes.anim.droppedRow.lanes.length === 4);

        // After 420 ms, promotion animation finishes cleanly
        const snapAnimDone = nt.snapshot(20600, 2500);
        assert.strictEqual(snapAnimDone.laneAnimating, false, 'promotion animation must finish cleanly after 420ms');
        assert.strictEqual(snapAnimDone.hasStackedLanes, false);

        // C. Stacked renderer paints both upper tucked tier (y=137..167) and lower primary tier (y=175..225)
        const cvStacked = new Canvas(NW, NH);
        drawHudNav(cvStacked, snapStacked.show, { hideRoad: true });
        let upperLit = 0, lowerLit = 0;
        for (let py = 136; py <= 167; py++) {
            for (let px = 20; px < NW - 20; px++) {
                if (cvStacked.d[(py * NW + px) * 4 + 3] > 80) upperLit++;
            }
        }
        for (let py = 175; py <= 226; py++) {
            for (let px = 20; px < NW - 20; px++) {
                if (cvStacked.d[(py * NW + px) * 4 + 3] > 140) lowerLit++;
            }
        }
        assert(upperLit > 80, 'upper tucked lane row must render visible pixels (got ' + upperLit + ')');
        assert(lowerLit > 200, 'lower primary lane row must render visible pixels (got ' + lowerLit + ')');

        // D. Animation frames produce distinct hudNavKey values & render cleanly
        const kMid = hudNavKey(snapAnimMid.show);
        const kDone = hudNavKey(snapAnimDone.show);
        assert.notStrictEqual(kMid, kDone, 'mid-animation and steady-state must produce distinct hudNavKey');
        const cvAnim = new Canvas(NW, NH);
        drawHudNav(cvAnim, snapAnimMid.show, { hideRoad: true });
        assert(cvAnim.d.some((v, idx) => idx % 4 === 3 && v > 120), 'mid-animation frame must render visible pixels');
    });

    /* 23. Timezone UTC-1.5 Fix (KombiIF/AutoTime/HMIContext), Right-Wing TPMS+Alert Auto-Switch & BC Dismiss, and Stock BMW TTF */
    await test('Timezone UTC-1.5 fix (17:36 PST + 2h 3m = 19:39), Right-Wing TPMS/Alert widget + BC HUD dismiss & BMW TTF rasterizer', () => {
        const {
            calcAutoTimeOffsetMin, calcKombiShowTimeOffsetMin, parseHmiTimeZoneOffsetMin, computeChargingState,
        } = require(path.join(APP_DIR, 'signals'));
        const { detectAnomaly } = require(path.join(APP_DIR, 'vehicle_profile'));
        const { parseTtf, bakeSizeAtlas } = require(path.join(APP_DIR, 'bmw_font'));

        // A. Exact reproduction & fix of user's 17:36 PST (01:36 UTC) + 2h 03m remaining bug:
        //    - Uninitialized AutoTime.current { year: 0, month: 0, day: 0, hour: 0, minute: 0 } MUST return null (NEVER -90 / UTC-1.5!)
        const utc0136 = Date.UTC(2026, 10, 22, 1, 36, 10); // Nov 21, 2026 17:36:10 PST = Nov 22, 2026 01:36:10 UTC
        assert.strictEqual(
            calcAutoTimeOffsetMin({ time: { hour: 0, minute: 0, second: 0 }, date: { year: 0, month: 0, day: 0 } }, utc0136),
            null,
            'uninitialized zero AutoTime.current struct must NEVER produce UTC-1.5 (-90 min)'
        );
        assert.strictEqual(
            calcKombiShowTimeOffsetMin({ displayHour: 255, displayMinute: 255, displayDateYear: 65535, statusDisplayClockTimeDate: 15 }, utc0136),
            null,
            'uninitialized 0xFF KombiIF.statusShowTimeDate struct must return null'
        );

        // Valid KombiIF.statusShowTimeDate (17:36 on 2026-11-21) -> -480 min (UTC-8)
        assert.strictEqual(
            calcKombiShowTimeOffsetMin({
                displayDateYear: 2026, displayDateMonth: 11, displayDateDay: 21,
                displayHour: 17, displayMinute: 36, displaySecond: 10, statusDisplayClockTimeDate: 1,
            }, utc0136),
            -480
        );
        // Valid AutoTime.current (17:36 on 2026-11-21) -> -480 min (UTC-8)
        assert.strictEqual(
            calcAutoTimeOffsetMin({
                date: { year: 2026, month: 11, day: 21 },
                time: { hour: 17, minute: 36, second: 10 },
            }, utc0136),
            -480
        );
        // Valid HMIContext.currentTimeZone (string & numeric enum)
        assert.strictEqual(parseHmiTimeZoneOffsetMin('UTC_MINUS_0800_1'), -480);
        assert.strictEqual(parseHmiTimeZoneOffsetMin(4), -480);
        assert.strictEqual(parseHmiTimeZoneOffsetMin('UTC_PLUS_0530'), 330);
        assert.strictEqual(parseHmiTimeZoneOffsetMin(64), 330);
        assert.strictEqual(parseHmiTimeZoneOffsetMin('UNKNOWN'), null);
        assert.strictEqual(parseHmiTimeZoneOffsetMin(0), null);

        // Verify 17:36 PST + 123 min (2h 3m) = 19:39!
        const chg1736 = computeChargingState(
            { wirePlugged: true, plugLocked: true, lscStatus: 'active', residualMin: 123, targetSoc: 100 },
            { speedKmh: 0, rpm: 0, hvKw: -3.5, soc: 44, stage: 'P', localOffsetMin: -480 },
            utc0136
        );
        assert.strictEqual(chg1736.remainText, '2h 3m');
        assert.strictEqual(chg1736.finishTimeText, '19:39', '17:36 PST + 2h 3m must equal 19:39');

        // B. Readable HUD alert strings & detailed Right-Wing TPMS / Alert auto-switch + BC dismissal
        const aState = { _v12LowSince: 0, _soc12LowSince: 0 };
        const aTpms = detectAnomaly({
            tpms: { FL: { pressureBar: 2.05, targetBar: 2.41, tempC: 24 }, FR: { pressureBar: 2.41, targetBar: 2.41, tempC: 24 } },
        }, unitsMod.US_PRESET, aState, 1000);
        assert.strictEqual(aTpms.hudText, 'Tire Pressure Low');
        assert.strictEqual(aTpms.title, 'TIRE PRESSURE LOW');
        assert(aTpms.detail.indexOf('Front Left') >= 0 && aTpms.detail.indexOf('Target 35 psi') >= 0);

        const aGbx = detectAnomaly({ gearboxOilC: 118 }, unitsMod.US_PRESET, aState, 1000);
        assert.strictEqual(aGbx.hudText, 'Gearbox Critical');
        assert.strictEqual(aGbx.severity, 'red');

        detectAnomaly({ v12: 11.5 }, unitsMod.US_PRESET, aState, 1000);
        const aV12 = detectAnomaly({ v12: 11.5 }, unitsMod.US_PRESET, aState, 6500);
        assert.strictEqual(aV12.hudText, '12V Battery Critical');

        // Verify normal 4-wheel TPMS widget + alert auto-switch + BC dismiss (even when bcStep starts at 1!)
        const r = new OverlayRenderer({ allowPanel: true });
        const settingsObj = { enabled: true, widgetMedia: true, widgetTrip: true, widgetTpms: true };
        const m = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.2, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 72, rpm: 0, hvKw: 12.0, soc: 74, stage: 'D', program: 'D', gear: 5, frictionG: 0,
                oilTempC: 90, coolantTempC: 88, v12: 14.1, soc12: 88,
                tpms: {
                    FL: { pressureBar: 2.41, targetBar: 2.41, tempC: 26 },
                    FR: { pressureBar: 2.41, targetBar: 2.41, tempC: 27 },
                    RL: { pressureBar: 2.62, targetBar: 2.62, tempC: 25 },
                    RR: { pressureBar: 2.62, targetBar: 2.62, tempC: 26 },
                },
                media: { active: true, playing: true, title: 'The Daily', artist: 'NYT', bcStep: 3 },
            },
        };
        // Step 3 in ['trip', 'fuel', 'media', 'tpms', 'off'] -> normal 4-wheel TPMS view.
        r.render(m, settingsObj, 3000);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'tpms');
        let belowSafe = 0;
        for (let y = 428; y < r.layers.right_widget.cv.h; y++) {
            for (let x = 0; x < r.layers.right_widget.cv.w; x++) {
                if (r.layers.right_widget.cv.d[(y * r.layers.right_widget.cv.w + x) * 4 + 3] > 0) belowSafe++;
            }
        }
        assert.strictEqual(belowSafe, 0, 'normal 4-wheel TPMS widget must keep ry >= 428 clear');

        // Driver is on 'trip' (bcStep = 0), then TPMS Low Alert fires -> auto-switches to 'tpms' + shows HUD alert!
        m.telemetry.media.bcStep = 0;
        r.render(m, settingsObj, 3200);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'trip');

        m.profile.alert = aTpms;
        r.render(m, settingsObj, 3400);
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'tpms', 'alert must auto-switch right_widget to tpms alert view');
        assert(r.lastSummary.activeAlert && r.lastSummary.activeAlert.hudText === 'Tire Pressure Low');
        let hudRow3Lit = 0;
        for (let y = 74; y < 99; y++) {
            for (let x = 4; x < 240; x++) {
                if (r.layers.hud_main.cv.d[(y * r.layers.hud_main.cv.w + x) * 4 + 3] > 180) hudRow3Lit++;
            }
        }
        assert(hudRow3Lit > 120, 'HUD Row 3 must render readable "Tire Pressure Low" message');

        // Driver presses BC once (bcStep 0 -> 1): HUD alert MUST dismiss and reset the page cycle to Trip.
        m.telemetry.media.bcStep = 1;
        r.render(m, settingsObj, 3600);
        assert.strictEqual(r.lastSummary.alertDismissed, true, 'BC press must dismiss active alert');
        assert.strictEqual(r.lastSummary.activeAlert, null, 'HUD activeAlert must clear on BC press');
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'trip', 'BC dismiss must switch right_widget away from tpms and reset to Trip');
        let hudRow3AfterDismiss = 0;
        for (let y = 74; y < 99; y++) {
            for (let x = 4; x < 240; x++) {
                if (r.layers.hud_main.cv.d[(y * r.layers.hud_main.cv.w + x) * 4 + 3] > 180) hudRow3AfterDismiss++;
            }
        }
        assert.strictEqual(hudRow3AfterDismiss, 0, 'HUD Row 3 alert text must clear immediately after BC dismiss');

        // C. Stock BMW TrueType rasterizer + CJK NFC & 1:1 vector Gothic check (incl. '季節は次々死んでいく', SC/TC/KR)
        const { cleanMediaText } = require(path.join(APP_DIR, 'media_tracker'));
        const jpFixed = cleanMediaText('季節は次々死んでいく');
        assert.strictEqual(jpFixed, '季節は次々死んでいく', 'cleanMediaText must keep voiced kana (で U+3067) NFC-composed');
        assert.strictEqual(jpFixed.indexOf('\u3099'), -1, 'cleanMediaText must never leave dangling NFD combining dakuten U+3099');
        assert.strictEqual(cleanMediaText('밤편지 - 아이유'), '밤편지 - 아이유', 'cleanMediaText must preserve NFC Korean Hangul');
        assert.strictEqual(cleanMediaText('Caf\u00E9 R\u00E9sum\u00E9'), 'Cafe Resume', 'cleanMediaText must still fold Latin accents');

        const fontsMod = require('./kit/fonts');
        const { getFontStatus } = require(path.join(APP_DIR, 'bmw_font'));
        const fSt = getFontStatus();
        assert(fSt.source === 'bmw_stock_ttf' || fSt.source === 'bundled_vector_sans',
            'font engine must activate 1:1 vector Latin (BMW TTF or bundled Vector Sans), got ' + fSt.source);
        const f42 = fontsMod.get('bold', 42, jpFixed);
        assert.strictEqual(f42.size, 42, 'vector font handle must match exact requested pixel size (1:1 scale, zero bilinear blur)');
        for (const ch of '季節は次々死んでいく七里香周杰伦밤편지') {
            const rg = fontsMod.resolveGlyph(f42, ch.codePointAt(0));
            assert(rg && rg.g && rg.g[2] >= 12 && rg.g[3] >= 12 && rg.font.size === 42, 'vector CJK must rasterize exact 1:1 glyph for ' + ch);
        }

        const localFontRg = path.resolve(ROOT, '..', 'mgu-fonts', 'mnt-dataro-dataro2-hmi-common-font', 'BMWTARG.ttf');
        if (fs.existsSync(localFontRg)) {
            const parsedRg = parseTtf(fs.readFileSync(localFontRg));
            assert(parsedRg && parsedRg.numGlyphs > 200, 'BMWTARG.ttf must parse cleanly');
            const atlas = bakeSizeAtlas(parsedRg, 36, '19:39 Tire Pressure Low', 0.016);
            assert(atlas.atlasW > 64 && atlas.glyphs[57] && atlas.glyphs[57][2] > 10, 'BMWTARG.ttf must rasterize crisp glyphs');
        }
    });

    /* 24. DME 0x5656 SGBD fuel factor, 16-bit injection counter wraparound, '/' slant bar & white HUD gas mode */
    await test('DME 0x5656 SGBD fuel factor (0.00429153), 16-bit injection wrap, "/" slant bar & white HUD gas mode', () => {
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const did5656 = appSpec.config.dids.dme.fuelRate.find((c) => c.did === '5656');
        assert(did5656 && Math.abs(did5656.factor - 0.00429153) < 1e-6,
            'DME DID 5656 must use SGBD factor 0.00119209 * 3.6 = 0.00429153 L/h (never 2.33x inflated 0.01)');

        const { bcToL100 } = require(path.join(APP_DIR, 'signals'));
        assert(Math.abs(bcToL100(35.0, 3) - (235.214583 / 35.0)) < 0.01, 'bcToL100 must decode numeric enum 3 as MPG_US');
        assert(Math.abs(bcToL100(42.0, 2) - (282.480936 / 42.0)) < 0.01, 'bcToL100 must decode numeric enum 2 as MPG_UK');
        assert.strictEqual(bcToL100(35.0, 7), null, 'bcToL100 must reject SIGNAL_UNGUELTIG = 7');

        // 16-bit statusInjectionVolume wraparound (65400 -> 136 = +272 counts over 0.5s = 544 counts/s)
        // must calibrate cleanly against DME L/h and NOT decay toward 0 on unchanged 100ms render ticks!
        const et = new EfficiencyTracker();
        et.update({ speedKmh: 64.37, rpm: 1800, engineOn: true, dmeFuelLh: 4.30, injVolumeRaw: 65400 }, 1000);
        et.update({ speedKmh: 64.37, rpm: 1800, engineOn: true, dmeFuelLh: 4.30, injVolumeRaw: 65400 }, 1100);
        et.update({ speedKmh: 64.37, rpm: 1800, engineOn: true, dmeFuelLh: 4.30, injVolumeRaw: 136 }, 1500);
        const rWrap = et.update({ speedKmh: 64.37, rpm: 1800, engineOn: true, dmeFuelLh: 4.30, injVolumeRaw: 136 }, 1600);
        assert(et.injCalibrated && Math.abs(rWrap.lPerHour - 4.30) < 0.15,
            'calibrated 16-bit wrapped injection counter must match 4.30 L/h (~35 MPG at 40 mph), got ' + rWrap.lPerHour);

        // Verify '/' forward-slash media progress bar (top row extends further right than bottom row) & white HUD gas mode
        const r = new OverlayRenderer({ allowPanel: true });
        const cov176 = { w: 176, h: 176, d: Buffer.alloc(176 * 176 * 4, 180) };
        r.render({
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: true, mode: 'gas_cold', isEv: false, isCold: true, coldCeilingRpm: 3800, alert: null },
            efficiency: { evKmPerKwh: 5.5, fuelLPer100km: 6.72, isDfco: false },
            telemetry: {
                speedKmh: 72, rpm: 1850, boostBar: 0.35, soc: 14, soc12: 88, oilTempC: 58, coolantTempC: 65,
                stage: 'D', program: 'D', gear: 6, frictionG: 0,
                media: {
                    active: true, playing: true, title: '季節は次々死んでいく', artist: 'amazarashi',
                    cover: cov176, coverRev: 1, totalSec: 240, elapsedSec: 120, remainSec: 120, frac: 0.5, bcStep: 2,
                },
            },
        }, { enabled: true, widgetMedia: true }, 5000);

        assert.strictEqual(r.lastSummary.heroCol, '#f2f5fa', 'Gas mode MPG hero value must be white (never blue)');
        assert.strictEqual(r.lastSummary.heroUnitCol, '#f2f5fa', 'Gas mode MPG unit must be white (never blue)');
        assert.strictEqual(r.lastSummary.subCol, '#f2f5fa', 'Gas mode Line 2 must be white (never blue)');
        assert.strictEqual(r.lastSummary.subText, '1850 / 3800 RPM', 'Cold gas mode must show Live RPM / Cold Rev Ceiling');

        // Warm gas mode switches Line 2 to Live RPM + Turbo Boost Pressure in white
        r.render({
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 5.5, fuelLPer100km: 6.72, isDfco: false },
            telemetry: {
                speedKmh: 88, rpm: 2143, boostBar: 0.35, soc: 14, soc12: 88, oilTempC: 92, coolantTempC: 89,
                stage: 'D', program: 'D', gear: 7, frictionG: 0,
                media: {
                    active: true, playing: true, title: '季節は次々死んでいく', artist: 'amazarashi',
                    cover: cov176, coverRev: 1, totalSec: 240, elapsedSec: 120, remainSec: 120, frac: 0.5, bcStep: 2,
                },
            },
        }, { enabled: true, widgetMedia: true }, 5200);
        assert.strictEqual(r.lastSummary.subText, '2143 RPM  +5.1 PSI', 'Warm gas mode must show raw Live RPM + Turbo Boost PSI');
        assert.strictEqual(r.lastSummary.subCol, '#f2f5fa', 'Warm gas mode Line 2 must stay white');

        // Check '/' forward-slash right end of OEM-red progress fill at barY=444 (top row y=444 vs bottom row y=449)
        const rw = r.layers.right_widget.cv;
        const maxRedX = (py) => {
            let mx = -1;
            for (let x = 52; x < 395; x++) {
                const o = (py * rw.w + x) * 4;
                if (rw.d[o] > 200 && rw.d[o + 1] < 100 && rw.d[o + 2] < 120 && rw.d[o + 3] === 255) mx = x;
            }
            return mx;
        };
        const topBarRight = maxRedX(444);
        const botBarRight = maxRedX(449);
        assert(topBarRight > botBarRight + 3,
            'Media progress bar must slant "/" (top-right > bottom-right), got top=' + topBarRight + ' vs bot=' + botBarRight);
    });

    /* 25. Option D: Idle Brake-Rail Engine Battery-Charge Bar (PHEV), FastKw ICE Gate & Instant Brake Yield */
    await test('Option D: Idle brake_rail shows ICE -> HV battery charging, rejects DFCO/regen, keeps RPM+Boost & Media intact, and yields 0ms on brake', async () => {
        // 1. decodeIceStartReason handles numeric codes and BMW enum strings
        assert.strictEqual(decodeIceStartReason({ displaySwitchOffPreventionCombustionEngineReason: 3 }), 'LOW_SOC');
        assert.strictEqual(decodeIceStartReason({ displaySwitchOffPreventionCombustionEngineReason: 'VM_LAEUFT_WEGEN_BATTERIELADEZUSTAND' }), 'LOW_SOC');
        assert.strictEqual(decodeIceStartReason({ displaySwitchOffPreventionCombustionEngineReason: 'KEIN_ENGOFFPROHIBITOR' }), 'NONE');
        assert.strictEqual(decodeIceStartReason({ displaySwitchOffPreventionCombustionEngineReason: 255 }), null);

        // 2. computeIceBatteryCharge unit matrix
        const st = {};
        // Pure EV regen (rpm=0) -> rejected
        let c = computeIceBatteryCharge({ speedKmh: 65, rpm: 0, engineOn: false, hvKw: -18.0, pedalPct: 0, torqueNm: 0 }, st, 1000);
        assert.strictEqual(c.active, false);

        // Manual-throttle low-SoC cruise charging -> active!
        c = computeIceBatteryCharge({ speedKmh: 102, rpm: 1780, engineOn: true, hvKw: -6.0, pedalPct: 24, torqueNm: 138, isDfco: false }, st, 2000);
        assert.strictEqual(c.active, true);
        assert(Math.abs(c.chargeKw - 6.0) < 0.05);

        // Brief 400ms 8HP upshift dip while still running & unbraked -> held smoothly without blinking
        c = computeIceBatteryCharge({ speedKmh: 103, rpm: 1420, engineOn: true, hvKw: -0.1, pedalPct: 22, torqueNm: 60, isDfco: false }, st, 2400);
        assert.strictEqual(c.active, true);
        assert(Math.abs(c.chargeKw - 6.0) < 0.05);

        // Highway lift-off DFCO wheel regen with spinning ICE (rpm=1750, hvKw=-16.5, torqueNm=-24, isDfco=true) -> immediately rejected!
        c = computeIceBatteryCharge({ speedKmh: 98, rpm: 1750, engineOn: true, hvKw: -16.5, pedalPct: 0, torqueNm: -24, isDfco: true }, st, 2500);
        assert.strictEqual(c.active, false);

        // Off-throttle coasting without torque proof (pedalPct=0, torqueNm=null) -> rejected!
        c = computeIceBatteryCharge({ speedKmh: 90, rpm: 1600, engineOn: true, hvKw: -11.0, pedalPct: 0, torqueNm: null, isDfco: false }, st, 3000);
        assert.strictEqual(c.active, false);

        // Hands-free ACC highway cruise (pedalPct=0, positive DME torqueNm=132, recupPct=0, gLong=0.0) -> active!
        c = computeIceBatteryCharge({ speedKmh: 108, rpm: 1680, engineOn: true, hvKw: -5.8, pedalPct: 0, torqueNm: 132, recupPct: 0, gLong: 0.0, isDfco: false }, st, 4000);
        assert.strictEqual(c.active, true);
        assert(Math.abs(c.chargeKw - 5.8) < 0.05);

        // Stationary red-light idle generation (speedKmh=0, rpm=1050, hvKw=-3.2, unplugged) -> active!
        const stIdle = {};
        c = computeIceBatteryCharge({ speedKmh: 0, rpm: 1050, engineOn: true, hvKw: -3.2, pedalPct: 0, torqueNm: 38, plugConnected: false }, stIdle, 5000);
        assert.strictEqual(c.active, true);
        assert(Math.abs(c.chargeKw - 3.2) < 0.05);

        // Plug-in shore charging -> rejected!
        c = computeIceBatteryCharge({ speedKmh: 0, rpm: 1050, engineOn: true, hvKw: -3.5, plugConnected: true }, stIdle, 5200);
        assert.strictEqual(c.active, false);

        // 3. FastKw ICE gate in SignalHub: steady-throttle ICE charging (needle 0/0, udsKw=-6.4) must NOT be masked by FastKw!
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const hub = new SignalHub({
            spec: appSpec,
            settings: { values: { enabled: true, demo: 'off', vehicle: 'phev', iceChargeBar: true }, get(k) { return this.values[k]; } },
            signals: null,
            log: { info() {}, warn() {}, error() {} },
        }, { noDiag: true, ipcDir: path.join(os.tmpdir(), 'cm-no-ipc-' + process.pid), edriveSharedPath: '' });
        const now0 = Date.now();
        hub.lastRealSignalT = now0;
        // Pre-train FastKw in pure EV mode so fastKw.now() would return ~+0.6 kW at needle [0, 0]
        for (let k = 0; k < 6; k++) {
            hub.fastKw.needle(20, 0, now0 - 1500 + k * 100);
            hub.fastKw.reading(17.6, now0 - 1480 + k * 100);
        }
        hub.fastKw.needle(0, 0, now0);
        const thetaRestBefore = hub.fastKw.theta[2];
        assert(hub.fastKw.now(now0) !== null, 'FastKw must be primed in EV mode');

        // Switch to ICE running (rpm=1780) with SME udsKw = -6.4 kW
        hub.live.stage = 'D';
        hub.live.speedKmh = 102;
        hub.live.rpm = 1780;
        hub.live.udsKw = -6.4;
        hub.live.udsKwT = now0;
        const snapIce = hub.snapshot(now0);
        assert.strictEqual(snapIce.hvKw, -6.4, 'snapshot() must report raw SME udsKw (-6.4 kW) instead of FastKw when ICE is running');
        assert.strictEqual(hub.fastKw.theta[2], thetaRestBefore, 'EV resting offset theta[2] must stay uncorrupted');

        // Demand gating of Efficiencytainment (effReason) when iceChargeBar is toggled off
        hub._started = true;
        hub.ctx.signals = {
            watch() {
                let closed = false;
                return Promise.resolve({ shutdown() { closed = true; }, get closed() { return closed; } });
            },
        };
        hub.syncDemand({ enabled: true, vehicle: 'phev', iceChargeBar: true }, {});
        assert.strictEqual(hub.activeWatchers().effReason, true, 'effReason must watch when iceChargeBar is enabled on PHEV');
        hub.syncDemand({ enabled: true, vehicle: 'phev', iceChargeBar: false }, {});
        assert.strictEqual(hub.activeWatchers().effReason, false, 'effReason must tear down when iceChargeBar is disabled');
        hub.stop();

        // 4. OverlayRenderer Option D visual rendering, layout isolation & 0ms brake priority
        const r = new OverlayRenderer({ allowPanel: true });
        const baseModel = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 5.8, fuelLPer100km: 10.8, isDfco: false },
            telemetry: {
                speedKmh: 102, rpm: 1780, boostBar: 0.14, hvKw: -6.0, soc: 11, soc12: 88,
                oilTempC: 92, coolantTempC: 90, pedalPct: 24, torqueNm: 140, gLong: 0.02,
                stage: 'D', program: 'D', gear: 7, frictionG: 0, driverBraking: false,
                media: { active: true, playing: true, title: 'Night Drive', artist: 'amazarashi', totalSec: 200, elapsedSec: 80, remainSec: 120, frac: 0.4, bcStep: 0 },
            },
        };
        r.render(baseModel, { enabled: true, widgetMedia: true, brakeIndicator: 'bar_num', iceChargeBar: true, hudLine3: 'brake' }, 10000);

        assert.strictEqual(r.lastSummary.iceChargeActive, true);
        assert.strictEqual(r.lastSummary.iceChargeLit, 8, '6.0 / 15.0 kW must light 8/20 left-to-right segments');
        assert.strictEqual(r.lastSummary.subText, '1780 RPM  +2.0 PSI', 'Line 2 RPM + Boost must stay 100% untouched');
        assert.strictEqual(r.lastSummary.rightWidgetPage, 'trip', 'The first BC page must show trip data while media remains available on its own page');

        const brCv = r.layers.brake_rail.cv;
        // Leftmost segment (x=6, y=24) must be bright cyan (#38c7ff -> R=56, G=199, B=255), while rightmost (x=288, y=24) stays dim
        const leftOff = (24 * brCv.w + 6) * 4;
        const rightOff = (24 * brCv.w + 288) * 4;
        assert(brCv.d[leftOff + 1] > 180 && brCv.d[leftOff + 2] > 240 && brCv.d[leftOff + 3] === 255, 'Leftmost brake_rail segment must be lit cyan');
        assert(brCv.d[rightOff + 3] < 160, 'Rightmost brake_rail segment must stay dim at 8/20');

        // Top half (y=0..18): 'CHG +6.0 kW' text + bolt sits strictly on left (x < 160), leaving KOMBI4 'Power %' (x >= 195) 100% clear!
        let leftLabelPx = 0;
        let powerPctZonePx = 0;
        for (let py = 0; py < 19; py++) {
            for (let px = 0; px < brCv.w; px++) {
                if (brCv.d[(py * brCv.w + px) * 4 + 3] > 0) {
                    if (px < 165) leftLabelPx++;
                    if (px >= 195) powerPctZonePx++;
                }
            }
        }
        assert(leftLabelPx > 80, 'expected bolt + CHG +6.0 kW label in left half of brake_rail');
        assert.strictEqual(powerPctZonePx, 0, 'CHG label must stay 100% clear of stock Power % label on right');

        // HUD Line 3 ('brake') must also render cyan charge bar + '+6.0 kW'
        const hudCv = r.layers.hud_main.cv;
        let hudRow3Cyan = 0;
        for (let py = 74; py < 98; py++) {
            for (let px = 4; px < hudCv.w; px++) {
                const o = (py * hudCv.w + px) * 4;
                if (hudCv.d[o + 1] > 180 && hudCv.d[o + 2] > 240 && hudCv.d[o + 3] > 200) hudRow3Cyan++;
            }
        }
        assert(hudRow3Cyan > 60, 'HUD Line 3 brake slot must render cyan ICE charge bar & kW');

        // bar_only mode hides text above segments while keeping cyan segments lit
        r.render(baseModel, { enabled: true, brakeIndicator: 'bar_only', iceChargeBar: true }, 10200);
        let barOnlyTopPx = 0;
        for (let py = 0; py < 19; py++) {
            for (let px = 0; px < brCv.w; px++) {
                if (brCv.d[(py * brCv.w + px) * 4 + 3] > 0) barOnlyTopPx++;
            }
        }
        assert.strictEqual(barOnlyTopPx, 0, 'bar_only must omit CHG +kW text above segments');

        // Touching the brake yields in 0 ms to right-to-left Amber/Orange/Red friction brake!
        const brakedModel = Object.assign({}, baseModel, {
            telemetry: Object.assign({}, baseModel.telemetry, { pedalPct: 0, driverBraking: true, frictionG: 0.24, brakeBar: 18 }),
        });
        r.render(brakedModel, { enabled: true, brakeIndicator: 'bar_num', iceChargeBar: true }, 10250);
        assert.strictEqual(r.lastSummary.iceChargeActive, false, 'ICE charge bar must yield in 0ms when braking');
        assert(r.lastSummary.brakeLit >= 8, 'Friction brake segments must light immediately');
        assert(brCv.d[rightOff + 0] > 220 && brCv.d[rightOff + 3] === 255, 'Rightmost segment must immediately switch to amber/orange brake color');

        // Disabling iceChargeBar turns Option D off completely
        r.render(baseModel, { enabled: true, brakeIndicator: 'bar_num', iceChargeBar: false }, 11000);
        assert.strictEqual(r.lastSummary.iceChargeActive, false);
        assert.strictEqual(r.lastSummary.iceChargeLit, 0);
    });

    /* 26. Road-Test Feedback Fixes: Raw Telemetry (No Smoothing), Uniform HUD & Zero Headway Overlap, Right-to-Left HUD Brake, Bolt/+ Consistency, Cabin Temp & Bold/Tall Lane Arrows */
    await test('Road-test fixes: zero telemetry smoothing, uniform non-overlapping HUD, R->L HUD brake, bolt/+ power, IHKA cabin temp & bold tall lane arrows', () => {
        // 1. Zero smoothing: immediate step response for EV eff, fuel eff, injection flow, and ICE charging kW
        const et = new EfficiencyTracker();
        let res = et.update({ speedKmh: 72, rpm: 0, engineOn: false, hvKw: 12.0 }, 1000);
        assert(Math.abs(res.evKmPerKwh - 6.0) < 0.01, 'instant EV eff must read 6.0 km/kWh on first moving sample');
        res = et.update({ speedKmh: 72, rpm: 0, engineOn: false, hvKw: 24.0 }, 1200);
        assert(Math.abs(res.evKmPerKwh - 3.0) < 0.01, 'step change 12->24 kW must jump immediately to 3.0 km/kWh with zero smoothing');
        res = et.update({ speedKmh: 0, rpm: 0, engineOn: false, hvKw: 1.2 }, 1500);
        assert.strictEqual(res.evKmPerKwh, null, 'stopping at 0 mph must return null so UI displays --- mi/kWh');
        res = et.update({ speedKmh: 0, rpm: 750, engineOn: true, dmeFuelLh: 0.9 }, 1600);
        assert.strictEqual(res.fuelLPer100km, null, 'stopping at 0 mph in gas mode must return null so UI displays --- MPG');

        res = et.update({ speedKmh: 64.37, rpm: 1800, engineOn: true, dmeFuelLh: 4.30 }, 2000);
        const l100A = (4.30 / 64.37) * 100;
        assert(Math.abs(res.fuelLPer100km - l100A) < 0.05, 'instant fuel eff must match raw DME L/h immediately');
        res = et.update({ speedKmh: 64.37, rpm: 2400, engineOn: true, dmeFuelLh: 8.60 }, 2200);
        assert(Math.abs(res.fuelLPer100km - l100A * 2) < 0.05, 'step change in fuel rate must respond 100% immediately with zero lag');

        const iceSt = {};
        let c1 = computeIceBatteryCharge({ speedKmh: 90, rpm: 1800, engineOn: true, hvKw: -4.2, pedalPct: 20, torqueNm: 120 }, iceSt, 1000);
        assert(Math.abs(c1.chargeKw - 4.2) < 0.01);
        let c2 = computeIceBatteryCharge({ speedKmh: 90, rpm: 2100, engineOn: true, hvKw: -11.4, pedalPct: 35, torqueNm: 180 }, iceSt, 1200);
        assert(Math.abs(c2.chargeKw - 11.4) < 0.01, 'ICE charging kW must jump immediately from 4.2 to raw 11.4 kW (zero EMA lag), got ' + c2.chargeKw);

        // 2. Uniform HUD font/layout across nav & headway states + ZERO overlap with hud_headway
        const r = new OverlayRenderer({ allowPanel: true });
        const navRoad = {
            routeActive: true, guide: 'BMW', hasLanes: false, miniMapActive: false, wocHudShowing: false,
            show: { kind: 'turn', dir: 'RIGHT', dist: '0.4', unit: 'mi', exitBadge: '14B', road: 'I-280 North' },
        };
        const leadOn = { active: true, gapM: 32.0, headwaySec: 1.3, relSpeedKmh: -9.0, status: 'ok' };
        const makeHudModel = (withRoad, withLead, isEv, hvKw, frictionG, brakeBar) => ({
            units: unitsMod.US_PRESET,
            profile: isEv
                ? { vehicleType: 'phev', engineOn: false, mode: hvKw < -0.5 ? 'ev_regen' : 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null }
                : { vehicleType: 'phev', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: 7.4, isDfco: false },
            telemetry: {
                speedKmh: 96, rpm: isEv ? 0 : 2143, boostBar: 0.35, hvKw, soc: 45, soc12: 88,
                oilTempC: 92, coolantTempC: 90, pedalPct: 22, torqueNm: 140,
                stage: 'D', program: 'D', gear: 7, frictionG: frictionG || 0, brakeBar: brakeBar || 0,
                leadVehicle: withLead ? leadOn : { active: false },
                hudNav: withRoad ? navRoad : { routeActive: false, show: null },
            },
        });
        const hudOpts = { enabled: true, hudNavMode: 'own_nav_minimap', hudHeadway: 'full', hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'brake' };

        r.render(makeHudModel(false, false, false, 0, 0, 0), hudOpts, 1000);
        const hudBufNoNavNoLead = Buffer.from(r.layers.hud_main.cv.d);
        r.render(makeHudModel(false, true, false, 0, 0, 0), hudOpts, 1100);
        const hudBufNoNavWithLead = Buffer.from(r.layers.hud_main.cv.d);
        const hwRect = r.layers.hud_headway.rect;
        r.render(makeHudModel(true, false, false, 0, 0, 0), hudOpts, 1200);
        const hudBufNavNoLead = Buffer.from(r.layers.hud_main.cv.d);
        r.render(makeHudModel(true, true, false, 0, 0, 0), hudOpts, 1300);
        const hudBufNavWithLead = Buffer.from(r.layers.hud_main.cv.d);

        assert.strictEqual(Buffer.compare(hudBufNoNavNoLead, hudBufNoNavWithLead), 0, 'hud_main must stay pixel-identical when lead vehicle appears (zero font jump)');
        assert.strictEqual(Buffer.compare(hudBufNoNavNoLead, hudBufNavNoLead), 0, 'hud_main must stay pixel-identical when hud_road appears (zero font jump)');
        assert.strictEqual(Buffer.compare(hudBufNoNavNoLead, hudBufNavWithLead), 0, 'hud_main must stay pixel-identical with both hud_road and hud_headway');

        // Verify ZERO painted hud_main pixels fall inside hud_headway bounding box in world space!
        const hudRect = r.layers.hud_main.rect;
        let hwOverlapPx = 0;
        for (let py = 0; py < hudRect.h; py++) {
            const wy = hudRect.y + py;
            if (wy < hwRect.y || wy >= hwRect.y + hwRect.h) continue;
            for (let px = 0; px < hudRect.w; px++) {
                const wx = hudRect.x + px;
                if (wx < hwRect.x || wx >= hwRect.x + hwRect.w) continue;
                if (hudBufNavWithLead[(py * hudRect.w + px) * 4 + 3] > 0) hwOverlapPx++;
            }
        }
        assert.strictEqual(hwOverlapPx, 0, 'hud_main must have 0 pixels overlapping hud_headway, got ' + hwOverlapPx);

        // 3. HUD brake meter grows RIGHT-to-LEFT while HUD ICE charging grows LEFT-to-RIGHT
        r.render(makeHudModel(false, false, false, 0, 0.14, 12), hudOpts, 2000); // ~3/12 brake segments
        const hCv = r.layers.hud_main.cv;
        const leftSegX = 10;                  // i=0 (leftmost segment center)
        const rightSegX = 6 + 11 * 14 + 4;    // i=11 (rightmost segment center)
        const segMidY = 89;
        const leftOff = (segMidY * hCv.w + leftSegX) * 4;
        const rightOff = (segMidY * hCv.w + rightSegX) * 4;
        assert(hCv.d[rightOff] > 220 && hCv.d[rightOff + 3] === 255, 'HUD brake light pressure must light RIGHTMOST segment amber');
        assert(hCv.d[leftOff] < 80 && hCv.d[leftOff + 1] < 90, 'HUD brake light pressure must leave LEFTMOST segment dim (right-to-left growth)');

        r.render(makeHudModel(false, false, false, -5.0, 0, 0), hudOpts, 2200); // ~4/12 ICE charge segments
        assert(hCv.d[leftOff + 1] > 180 && hCv.d[leftOff + 2] > 240 && hCv.d[leftOff + 3] === 255, 'HUD ICE charge must light LEFTMOST segment cyan');
        assert(hCv.d[rightOff + 1] < 90 && hCv.d[rightOff + 2] < 130, 'HUD ICE charge must leave RIGHTMOST segment dim (left-to-right growth)');

        // 4. Consumption has NO '+' sign; Charging/Regen consistently shows bolt + '+' everywhere
        assert.strictEqual(unitsMod.formatPowerKw(12.4).text, '12.4 kW');
        assert.strictEqual(unitsMod.formatPowerKw(12.4).charging, false);
        assert.strictEqual(unitsMod.formatPowerKw(0.0).text, '0.0 kW');
        assert.strictEqual(unitsMod.formatPowerKw(-18.5).text, '+18.5 kW');
        assert.strictEqual(unitsMod.formatPowerKw(-18.5).charging, true);

        r.render(makeHudModel(false, false, true, 12.4, 0, 0), hudOpts, 2400);
        assert.strictEqual(r.lastSummary.subText, '12.4 kW');
        assert.strictEqual(r.lastSummary.subBolt, false);

        r.render(makeHudModel(false, false, true, -18.5, 0, 0), hudOpts, 2600);
        assert.strictEqual(r.lastSummary.subText, '+18.5 kW');
        assert.strictEqual(r.lastSummary.subBolt, true);
        // Verify cyan bolt pixels exist left of '+18.5 kW' on HUD Line 2 (x=6..14, y=60..72)
        let hudRegenBoltPx = 0;
        for (let py = 60; py <= 72; py++) {
            for (let px = 6; px <= 14; px++) {
                const o = (py * hCv.w + px) * 4;
                if (hCv.d[o + 1] > 180 && hCv.d[o + 2] > 240 && hCv.d[o + 3] === 255) hudRegenBoltPx++;
            }
        }
        assert(hudRegenBoltPx >= 20, 'EV regen on HUD Line 2 must draw cyan lightning bolt before +18.5 kW, got ' + hudRegenBoltPx);

        // 5. Bold, full-height HUD lane guidance arrows (turning height matches straight; straight stem >= 7px wide)
        const { drawHudNav, NW, NH } = require(path.join(APP_DIR, 'hud_nav_renderer'));
        const { Canvas } = require('./kit/canvas');
        const laneCv = new Canvas(NW, NH);
        drawHudNav(laneCv, {
            kind: 'turn', dir: 'RIGHT', dist: '500', unit: 'ft', road: '',
            lanes: {
                lanes: [
                    { follows: ['LEFT'], others: [], hi: true, info: 'NONE' },
                    { follows: ['STRAIGHT_ON'], others: [], hi: true, info: 'NONE' },
                    { follows: ['STRAIGHT_ON', 'RIGHT'], others: [], hi: true, info: 'NONE' },
                    { follows: ['RIGHT'], others: [], hi: true, info: 'NONE' },
                ],
                markers: ['SOLID', 'DASHED', 'DASHED', 'DASHED', 'SOLID'],
                rec: 3,
            },
        }, { hideRoad: true });
        // 4 lanes * 40px = 160px centered in 264px -> x = 52..212 (Lane 0: 52..92, Lane 1: 92..132, Lane 3: 172..212), cy = 194 (y = 169..219)
        const spanY = (x0, x1) => {
            let lo = 999, hi = -1;
            for (let y = 166; y <= 220; y++) {
                for (let x = x0; x <= x1; x++) {
                    const o = (y * NW + x) * 4;
                    if (laneCv.d[o] > 200 && laneCv.d[o + 1] > 200 && laneCv.d[o + 2] > 200 && laneCv.d[o + 3] > 200) {
                        if (y < lo) lo = y;
                        if (y > hi) hi = y;
                    }
                }
            }
            return hi - lo + 1;
        };
        const leftTurnH = spanY(56, 88);
        const straightH = spanY(96, 128);
        const rightTurnH = spanY(176, 208);
        assert(leftTurnH >= 36 && rightTurnH >= 36,
            'Turning lane arrows must be tall (>=36px, not stubby 14px), got left=' + leftTurnH + ', right=' + rightTurnH + ', straight=' + straightH);

        // Straight arrow stem thickness at y = 204 (mid-stem well below arrowhead) in Lane 1 (x = 96..128)
        let stemWidthPx = 0;
        for (let x = 96; x <= 128; x++) {
            const o = (204 * NW + x) * 4;
            if (laneCv.d[o] > 200 && laneCv.d[o + 3] > 200) stemWidthPx++;
        }
        assert(stemWidthPx >= 7, 'Straight lane arrow stem must be bold (>=7px wide), got ' + stemWidthPx + 'px');
    });

    /* 27. Stopped '---' Efficiency, KombiIF Trip km->mi Fix, Media Wing Calibration (+22px & Middle-Right Curve), and Cluster Below-Speed Per-Line Off */
    await test('Stopped --- MPG/mi/kWh, KombiIF trip km decoding, calibrated media backdrop & per-line belowSpeed Off toggles', async () => {
        // 1. Stopped at red light: '--- MPG' (Gas) and '--- mi/kWh' (EV)
        assert.strictEqual(unitsMod.formatEvEff(null, unitsMod.US_PRESET).value, '---');
        assert.strictEqual(unitsMod.formatFuelEff(null, false, unitsMod.US_PRESET).value, '---');

        const et = new EfficiencyTracker();
        assert(Math.abs(et.update({ speedKmh: 60, rpm: 1800, engineOn: true, dmeFuelLh: 5.0, bcFuelLPer100km: 8.5 }, 1000).fuelLPer100km - 8.333) < 0.05);
        const gasStopped = et.update({ speedKmh: 0, rpm: 750, engineOn: true, dmeFuelLh: 0.8, bcFuelLPer100km: 8.5 }, 1500);
        assert.strictEqual(gasStopped.fuelLPer100km, null, 'stopped gas engine must NOT fall back to bcFuelLPer100km');
        assert.strictEqual(gasStopped.isDfco, false);

        // 2. KombiIF.statusBordcomputerTravelData.wayPassed is ALWAYS in km (never double-scaled on US cars!)
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const watchHandlers = {};
        const fakeSigs = {
            watch(iface, inst, handlers) {
                watchHandlers[iface] = handlers;
                return Promise.resolve({ shutdown() {} });
            },
        };
        const hub = new SignalHub({
            spec: appSpec,
            settings: { values: { enabled: true, demo: 'off', unitSystem: 'us' }, get(k) { return this.values[k]; } },
            signals: fakeSigs,
            log: { info() {}, warn() {}, error() {} },
        }, { noDiag: true, ipcDir: path.join(os.tmpdir(), 'cm-trip-test-' + process.pid), edriveSharedPath: '' });
        hub.start();
        await new Promise((res) => setTimeout(res, 20));
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({
            wayPassed: 100, rideDurationHours: 1, rideDurationMinutes: 25,
        });
        const snapTrip = hub.snapshot(Date.now());
        assert.strictEqual(snapTrip.tripDistKm, 100, 'wayPassed=100 must stay 100 km (62.1 mi), never 160.9 km on US cars');
        assert.strictEqual(snapTrip.rawWayPassed, 100);
        assert.strictEqual(snapTrip.tripMinutes, 85);

        // 2b. Pre-start sentinel wayPassed >= 65533 in SINCE START shows 0 km; EX FACTORY (>65535 km) unwraps uint16 wrap & sentinel
        watchHandlers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({ activeResetLogic: 4 });
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({ wayPassed: 65533 });
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 0, 'pre-start sentinel 65533 in start_of_driving stays 0 km');

        // Car with odoKm = 100,000 km in EX FACTORY (longterm): KombiIF uint16 wraps 100000 % 65536 = 34464 (-65536 km!)
        watchHandlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ mileageKilometre: 100000, range: 500 });
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({ wayPassed: 100000 % 65536 });
        watchHandlers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({ activeResetLogic: 5 });
        assert.strictEqual(hub.snapshot(Date.now()).tripMode, 'longterm');
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 100000, 'EX FACTORY must unwrap 16-bit wayPassed wrap back to 100000 km');

        // Car with 185,432 km (> 2 * 65536) & small PDI offset (-12 km -> 185,420)
        watchHandlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ mileageKilometre: 185432, range: 500 });
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({ wayPassed: 185420 % 65536 });
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 185420, 'EX FACTORY must unwrap multiple 65536 wraps while preserving PDI offset');

        // EX FACTORY when wayPassed hits sentinel 65533..65535 (or saturates) uses ResetLogic3 / odoKm instead of 0 km
        watchHandlers['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ mileageKilometre: 95000, range: 500 });
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({ wayPassed: 65533 });
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 95000, 'EX FACTORY with sentinel 65533 must fall back to odoKm (never 0 km)');

        // EX FACTORY with validated ResetLogic3 0.1 km counterDistance preserves exact 0.1 km precision even over 65535 km
        watchHandlers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({
            activeResetLogic: 5,
            bcData3: [
                { resetOption: 'STARTOFDRIVING', counterDistance: 142 },
                { resetOption: 'LONGTERM', counterDistance: 950004 },
            ],
        });
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 95000.4, 'EX FACTORY uses ResetLogic3 0.1 km counterDistance when wayPassed is sentinel');

        // Switching back to SINCE REFUEL (420 km) / SINCE START (14 km) returns exact trip distance
        watchHandlers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({ activeResetLogic: 2 });
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({ wayPassed: 420 });
        assert.strictEqual(hub.snapshot(Date.now()).tripMode, 'refuel');
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 420);

        watchHandlers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({ activeResetLogic: 4 });
        watchHandlers['de.bmw.infotainment.KombiIF'].statusBordcomputerTravelData({ wayPassed: 14 });
        assert.strictEqual(hub.snapshot(Date.now()).tripDistKm, 14);
        hub.stop();

        // 3. Media wing backdrop calibration (top inset y>=91, bottom inset y<=599, middle-right reaches x=1768 at y=358)
        const { buildStockBackdrop } = require(path.join(APP_DIR, 'image_decode'));
        const cov = { w: 176, h: 176, d: Buffer.alloc(176 * 176 * 4, 210) };
        const bg = buildStockBackdrop(cov, 536, 520, { ox: 1244, oy: 88, vx: 220, vy: 274 });
        const alphaAt = (wx, wy) => bg[((wy - 88) * 536 + (wx - 1244)) * 4 + 3];
        assert.strictEqual(alphaAt(1300, 90), 0, 'top edge must stay inset cleanly below y=90');
        assert.strictEqual(alphaAt(1520, 600), 0, 'bottom edge must stay inset cleanly above y=600');
        assert(alphaAt(1768, 358) > 35, 'middle-right backdrop must reach cyan arc around x=1768 at y=358, got alpha=' + alphaAt(1768, 358));

        // 4. Cluster below_speed & map_speed per-line Off settings
        const r = new OverlayRenderer({ allowPanel: true });
        const m = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.0, fuelLPer100km: null, isDfco: false },
            telemetry: { speedKmh: 72, rpm: 0, hvKw: 12.4, soc: 68, soc12: 88, stage: 'D', program: 'D', gear: 5, frictionG: 0 },
        };
        const countBandPx = (cv, y0, y1) => {
            let n = 0;
            for (let y = y0; y < y1; y++) {
                for (let x = 0; x < cv.w; x++) if (cv.d[(y * cv.w + x) * 4 + 3] > 180) n++;
            }
            return n;
        };

        // Line 1 ON, Line 2 OFF -> top band painted, bottom band empty
        r.render(m, { enabled: true, belowSpeedLine1: 'efficiency', belowSpeedLine2: 'off', gearDisplay: 'next_to_d' }, 5000);
        assert.strictEqual(r.layers.below_speed.visible, true);
        assert(countBandPx(r.layers.below_speed.cv, 4, 52) > 200, 'Line 1 ON must paint top band');
        assert.strictEqual(countBandPx(r.layers.below_speed.cv, 55, 84), 0, 'Line 2 OFF must leave bottom band completely empty');

        // Line 1 OFF, Line 2 ON -> Line 2 shifts cleanly up to y=44
        r.render(m, { enabled: true, belowSpeedLine1: 'off', belowSpeedLine2: 'power', gearDisplay: 'next_to_d' }, 5100);
        assert.strictEqual(r.layers.below_speed.visible, true);
        assert(countBandPx(r.layers.below_speed.cv, 20, 52) > 100, 'Line 1 OFF + Line 2 ON must draw power line cleanly up at y=44');
        assert.strictEqual(countBandPx(r.layers.below_speed.cv, 56, 84), 0, 'bottom band must stay clean when Line 2 shifts up');

        // BOTH OFF -> below_speed hidden completely (and HUD stays visible!)
        r.render(m, { enabled: true, belowSpeedLine1: 'off', belowSpeedLine2: 'off', gearDisplay: 'next_to_d', hudLine1: 'efficiency_gear' }, 5200);
        assert.strictEqual(r.layers.below_speed.visible, false, 'both lines OFF must hide below_speed layer completely');
        assert.strictEqual(r.lastSummary.showBelowSpeed, false);
        assert.strictEqual(r.layers.hud_main.visible, true, 'disabling cluster below_speed must not hide HUD');

        // Also hides map_speed in legacy 0x202 conflict fallback mode
        const tmpConf27 = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-conf27-'));
        fs.writeFileSync(path.join(tmpConf27, 'cluster-render.local.conf'), 'panel_slot = 0x202\n');
        const tmpWaze = path.join(os.tmpdir(), 'cm-waze-test27-' + process.pid + '.json');
        fs.writeFileSync(tmpWaze, JSON.stringify({ state: 'showing', target: 'map' }));
        const rMap = new OverlayRenderer({ allowPanel: false, confDir: tmpConf27, wazeStatusPath: tmpWaze });
        rMap.render(m, { enabled: true, belowSpeedLine1: 'efficiency', belowSpeedLine2: 'power', gearDisplay: 'next_to_d' }, 5300);
        assert.strictEqual(rMap.layers.map_speed.visible, true);
        rMap.render(m, { enabled: true, belowSpeedLine1: 'off', belowSpeedLine2: 'off', gearDisplay: 'next_to_d' }, 5350);
        assert.strictEqual(rMap.layers.map_speed.visible, false, 'both lines OFF must also hide map_speed in 0x202 fallback mode');
        fs.unlinkSync(tmpWaze);
        fs.rmSync(tmpConf27, { recursive: true, force: true });
    });

    /* 28. Cockpit+ 5AU-Pocket iOS Turn Card, Bottom ETA Pill, Frameless Speed, HUD Lanes Kept & Locked Right Wing */
    await test('Cockpit+ 5AU-pocket iOS turn card (<=350m trigger + clearance), bottom ETA pill, HUD lanes kept & locked right_widget', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-plus-ui-'));
        const layoutPath = path.join(tmpDir, 'cockpit_layout.json');
        const crFile = path.join(tmpDir, 'cr_status.txt');
        const wazeFile = path.join(tmpDir, 'waze_status.json');
        fs.writeFileSync(crFile, '');
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'idle', target: 'map' }));

        const nt = new NavTracker({ crStatusPath: crFile, wazeStatusPath: wazeFile });
        // 1. Active CarPlay route with standalone 5AU lanes + waypoints (even BEFORE any maneuver arrives!)
        nt.feedField('carplay', 'projectedGuidanceActive', true, 1000);
        nt.feedField('phone', 'currentLaneGuiding', {
            rows: [{
                lanes: [
                    { directionToFollow: 'STRAIGHT_ON', otherDirections: [], isHighlighted: true, additionalLaneInfo: 'NONE' },
                    { directionToFollow: 'STRAIGHT_ON', otherDirections: ['RIGHT'], isHighlighted: true, additionalLaneInfo: 'NONE' },
                    { directionToFollow: 'NONE', otherDirections: ['RIGHT'], isHighlighted: false, additionalLaneInfo: 'NONE' },
                ],
                laneMarkers: ['SOLID', 'DASHED', 'DASHED', 'SOLID'],
                recommendedCarPositionLaneIndex: 1,
            }],
        }, 1050);
        nt.feedField('phone', 'waypoints', [{
            estimatedArrivalTime: { time: { hour: 14, minute: 38 } },
            travelTime: 720,
            formattedDistance: { rawDistance: 4200 },
        }], 1100);

        const wallNow = Date.UTC(2026, 10, 25, 6, 26, 0);
        let hn = nt.snapshot(wallNow, 1150, 480);
        assert.strictEqual(hn.routeActive, true);
        assert.strictEqual(hn.show, null);
        assert.strictEqual(hn.hasLanes, true);
        assert.strictEqual(hn.eta && hn.eta.text, '14:38');
        assert.strictEqual(hn.eta && hn.eta.remainSec, 720);
        assert.strictEqual(hn.eta && hn.eta.remainMeters, 4200);

        const r = new OverlayRenderer({ allowPanel: true, layoutPath, crStatusPath: crFile, wazeStatusPath: wazeFile });
        const model = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: 7.4, isDfco: false },
            telemetry: {
                speedKmh: 72, rpm: 1850, stage: 'D', program: 'D', gear: 6,
                media: { active: true, title: 'Midnight City', artist: 'M83', cover: null, playing: true, page: 'media', bcStep: 0 },
                hudNav: hn,
            },
        };
        const settings = { enabled: true, hudNavMode: 'own_nav_minimap', turnCardTriggerM: '350', clusterSpeedOverlay: 'on' };
        r.render(model, settings, 1200);

        // Verify cluster lane_guidance is removed (stock OEM cluster lanes used) while ETA pill & speed work cleanly
        assert.strictEqual(r.layers.lane_guidance, undefined, 'cluster lane_guidance must not be created');
        assert.strictEqual(r.layers.eta_pill.visible, true);
        assert.strictEqual(r.layers.eta_pill.rect.x, 760);
        assert.strictEqual(r.layers.eta_pill.rect.y, 628);
        assert(!r.layers.guidance_turn_card || !r.layers.guidance_turn_card.visible, 'turn card must wait until within trigger distance');
        assert.strictEqual(r.layers.speed.visible, true);
        assert.strictEqual(r.layers.speed.rect.x, 334);
        assert.strictEqual(r.layers.speed.cv.d[3], 0, 'frameless digital speed corners must remain transparent');

        // Verify scalable speed / turn card / ETA pill + sporty italic speed + turnCardAlign & turnCardTextOffsetX
        const sportRes = Object.assign({}, settings, {
            speedScale: 'large', speedFontStyle: 'sport_italic',
            turnCardScale: 'large', turnCardAlign: 'auto_fit', turnCardTextOffsetX: 20, turnCardTriggerM: 'always',
            etaPillScale: 'large',
        });
        r.render(model, sportRes, 1300);
        assert(r.layers.speed.rect.w > SPEED_BASE.w, 'speedScale=large must enlarge speed canvas');
        assert(r.layers.eta_pill.rect.w > ETA_PILL_BASE.w, 'etaPillScale=large must enlarge ETA capsule');
        r.render(model, settings, 1400);

        const countOpaque = (cv) => {
            let n = 0;
            for (let i = 3; i < cv.d.length; i += 4) if (cv.d[i] > 140) n++;
            return n;
        };
        assert(countOpaque(r.layers.eta_pill.cv) > 200, 'eta_pill must render CJK arrival ETA');
        assert(countOpaque(r.layers.speed.cv) > 150, 'speed overlay must render digits');

        // 2. Feed maneuver at 600m -> still > 350m threshold -> turn card stays hidden; HUD lanes + nav still render cleanly!
        nt.feedEvents({
            GuidanceEventListError: 'NO_ERROR',
            viewContent: [{ eventsInView: [{ intersection: { direction: 'LEFT', formattedDistance: { distance: '600', unit: 'METER' }, description: { elements: [{ text: '\u4e2d\u5c71\u4e1c\u4e00\u8def' }] } } }] }],
        }, 1500, 1480);
        nt.feedField('guidance', 'nextIntersection', { distance: { distance: '600', unit: 'METER' } }, 1500);
        model.telemetry.hudNav = nt.snapshot(wallNow + 300, 1550, 480);
        assert.strictEqual(model.telemetry.hudNav.guide, 'CAR_PLAY');
        assert.strictEqual(model.telemetry.hudNav.show.dir, 'LEFT');
        assert.strictEqual(model.telemetry.hudNav.show.road, '\u4e2d\u5c71\u4e1c\u4e00\u8def');
        r.render(model, settings, 1550);
        assert(!r.layers.guidance_turn_card || !r.layers.guidance_turn_card.visible, 'turn card at 600m must not appear before 350m trigger');
        assert.strictEqual(r.layers.hud_nav.visible, true, 'HUD vector nav & lanes must stay active');

        // 3. Distance drops to 220m <= 350m -> iOS turn card triggers cleanly in 5AU top-center pocket (760, 18)!
        nt.feedField('guidance', 'nextIntersection', { distance: { distance: '220', unit: 'METER' } }, 2000);
        model.telemetry.hudNav = nt.snapshot(wallNow + 800, 2050, 480);
        r.render(model, settings, 2050);
        assert.strictEqual(r.layers.guidance_turn_card.visible, true, 'turn card must trigger at 220m <= 350m');
        const tc = r.layers.guidance_turn_card;
        const rw = r.layers.right_widget;
        assert.strictEqual(tc.rect.x, 760);
        assert.strictEqual(tc.rect.y, 18);
        assert.strictEqual(tc.rect.w, 400);
        assert.strictEqual(tc.rect.h, 96);
        assert(tc.rect.x > 722 && (tc.rect.x + tc.rect.w) < 1198, '5AU turn card must sit cleanly between left ring (<=722) and right redline (>=1198)');
        assert(tc.rect.x + tc.rect.w + 80 <= rw.rect.x, 'turn card must leave >=80px gap left of right_widget (x=1244)');
        assert(countOpaque(tc.cv) > 300, 'turn card must draw vector arrow + distance + CJK street name');
        // Verify real maneuver arrow + live distance ('220 m') rendered rather than fallback dot/'--'
        let brightTextPx = 0;
        for (let py = 20; py < 62; py++) {
            for (let px = 104; px < 260; px++) {
                const o = (py * tc.cv.w + px) * 4;
                if (tc.cv.d[o + 3] > 200 && tc.cv.d[o] > 180) brightTextPx++;
            }
        }
        assert(brightTextPx > 120, 'turn card must render bright distance digits (not "--"), got px=' + brightTextPx);

        // 4. Hysteresis (2.5s hold) and clean hide on route cancel (never stuck on '--:--'!)
        nt.feedField('guidance', 'nextIntersection', { distance: { distance: '520', unit: 'METER' } }, 2400);
        model.telemetry.hudNav = nt.snapshot(wallNow + 1200, 2450, 480);
        r.render(model, settings, 2450);
        assert.strictEqual(r.layers.guidance_turn_card.visible, true, 'turn card must hold inside 2.5s dismiss hysteresis');

        nt.feedField('carplay', 'projectedGuidanceActive', false, 6000);
        nt.feedField('guidance', 'guidanceState', 'INACTIVE', 6000);
        model.telemetry.hudNav = nt.snapshot(wallNow + 4800, 6050, 480);
        assert.strictEqual(model.telemetry.hudNav.routeActive, false);
        assert.strictEqual(model.telemetry.hudNav.eta, null);
        r.render(model, settings, 6050);
        assert.strictEqual(r.layers.guidance_turn_card.visible, false, 'turn card must hide immediately on route end');
        assert.strictEqual(r.layers.eta_pill.visible, false, 'eta_pill must hide immediately on route end');

        // 5. Adjustable layout config moves custom widgets while locking right_widget and protecting GEAR_WIN (>=1461)
        nt.feedField('carplay', 'projectedGuidanceActive', true, 7000);
        nt.feedField('guidance', 'nextIntersection', { distance: { distance: '150', unit: 'METER' } }, 7000);
        nt.feedField('phone', 'currentLaneGuiding', {
            rows: [{
                lanes: [{ directionToFollow: 'STRAIGHT_ON', otherDirections: [], isHighlighted: true, additionalLaneInfo: 'NONE' }],
                laneMarkers: ['SOLID', 'SOLID'],
            }],
        }, 7000);
        nt.feedField('phone', 'waypoints', [{ travelTime: 300, formattedDistance: { rawDistance: 1500 } }], 7000);
        fs.writeFileSync(layoutPath, JSON.stringify({
            widgets: {
                right_widget: { x: 100, y: 100, w: 200, h: 200 },
                guidance_turn_card: { x: 730, y: 140 },
                eta_pill: { x: 745, y: 632 },
                speed: { x: 380, y: 315 },
                gear_d: { x: 1200, y: 650 },
            },
        }));
        model.telemetry.hudNav = nt.snapshot(wallNow + 6000, 7050, 480);
        r.render(model, Object.assign({}, settings, { gearDisplay: 'next_to_d' }), 8200);
        assert.strictEqual(r.layers.right_widget.rect.x, RIGHT_WIDGET_BASE.x, 'right_widget MUST stay locked against layout overrides');
        assert.strictEqual(r.layers.right_widget.rect.y, RIGHT_WIDGET_BASE.y);
        assert.strictEqual(r.layers.right_widget.rect.w, RIGHT_WIDGET_BASE.w);
        assert.strictEqual(r.layers.guidance_turn_card.rect.x, 730);
        assert.strictEqual(r.layers.guidance_turn_card.rect.y, 140);
        assert.strictEqual(r.layers.eta_pill.rect.x, 745);
        assert.strictEqual(r.layers.speed.rect.x, 380);
        assert.strictEqual(r.layers.gear_d.rect.x, 1461, 'gear_d custom override must never breach KOMBI4 GEAR_WIN x>=1461 floor');

        // 6. clusterSpeedOverlay=false disables frameless speed overlay cleanly
        r.render(model, Object.assign({}, settings, { clusterSpeedOverlay: false }), 8300);
        assert.strictEqual(r.layers.speed.visible, false);

        nt.stop();
        r.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 29. Cockpit+ Manifest, Genuine WOC Icon, and MGU Store Repo Integrity */
    await test('Cockpit+ app.json, mgu-repo.json, package.json, icon.png & build_catalog.js offline validation', () => {
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        assert.strictEqual(appSpec.id, 'id7_cockpit_plus');
        assert.strictEqual(appSpec.title, 'Cockpit+ PL');
        assert.strictEqual(appSpec.loggingId, 'OA7C');
        assert.strictEqual(appSpec.version, '0.10.2');
        assert.strictEqual(appSpec.requires && appSpec.requires['cluster-render'], '2.10.0');
        assert.strictEqual(appSpec.requires && appSpec.requires['waze-on-cluster'], '2.18.5');
        assert.strictEqual(appSpec.requires && appSpec.requires['robertn_waze_cluster'], '0.10.2');
        assert.strictEqual(appSpec.requires && appSpec.requires['cockpit-fullview'], '1.2.0');
        assert(!appSpec.npmFiles, 'jpeg_decoder.js must be bundled directly without npmFiles');
        assert(fs.existsSync(path.join(APP_DIR, 'jpeg_decoder.js')));

        const iconBuf = fs.readFileSync(path.join(APP_DIR, 'icon.png'));
        assert.strictEqual(iconBuf.slice(0, 8).toString('hex'), '89504e470d0a1a0a', 'icon.png must be valid PNG');

        const mguRepo = JSON.parse(fs.readFileSync(path.join(ROOT, 'mgu-repo.json'), 'utf8'));
        assert.strictEqual(mguRepo.schema, 1);
        assert(Array.isArray(mguRepo.components) && mguRepo.components.length === 2);
        const repoTool = mguRepo.components.find((c) => c.id === 'cockpit-fullview');
        const repoApp = mguRepo.components.find((c) => c.id === 'id7_cockpit_plus');
        assert(repoTool && repoTool.kind === 'tool' && fs.existsSync(path.join(ROOT, repoTool.path, 'component.json')));
        assert(repoApp && repoApp.version === appSpec.version);
        assert.strictEqual(repoApp.title, 'Cockpit+ PL');
        assert.strictEqual(repoApp.texts && repoApp.texts.pl && repoApp.texts.pl.title, 'Cockpit+ PL');
        assert(fs.existsSync(path.join(ROOT, repoApp.icon)));
        assert(fs.existsSync(path.join(ROOT, repoApp.build.python)));

        const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        assert.strictEqual(pkgJson.name, 'idrive7-cockpit-plus');
        assert.strictEqual(pkgJson.version, appSpec.version);

        // Verify DestinationInfo decoder handles BMW minute/hour & meter formatting safely
        const dInfo = decodeDestinationInfo({
            arrivalTime: { hour: 9, minute: 5 },
            distanceToDestination: { distance: '12.4', unit: 'KM' },
            timeToDestination: 2100,
        });
        assert(dInfo && dInfo.hour === 9 && dInfo.min === 5 && dInfo.remainMeters === 12400 && dInfo.remainSec === 2100);

        // Verify release/build_catalog.js matches build.py's dist/<id>/source + package/*.tgz layout
        const { execFileSync } = require('child_process');
        const { verifyPackage } = require(path.join(ROOT, 'release', 'build_catalog'));
        const mockBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-pkg-test-'));
        const mockStage = path.join(mockBase, appSpec.id);
        const mockSrc = path.join(mockStage, 'source');
        fs.mkdirSync(path.join(mockSrc, 'javascript'), { recursive: true });
        fs.writeFileSync(path.join(mockSrc, 'package.json'), JSON.stringify({
            name: appSpec.id,
            version: appSpec.version,
            private: false,
            main: 'javascript/app.js',
            oapAppSettings: { someipManifest: 'manifest.json' },
        }));
        fs.writeFileSync(path.join(mockSrc, 'manifest.json'), '{}');
        fs.writeFileSync(path.join(mockSrc, 'javascript', 'app.js'), "'use strict';\n");
        const mockTgz = path.join(mockBase, appSpec.id + '@' + appSpec.version + '.tgz');
        const pkgLink = path.join(mockBase, 'package');
        fs.renameSync(mockSrc, pkgLink);
        const tarCmd = process.platform === 'win32' ? 'tar.exe' : 'tar';
        execFileSync(tarCmd, ['-czf', mockTgz, '-C', mockBase, 'package']);
        fs.renameSync(pkgLink, mockSrc);
        const vRes = verifyPackage(mockStage, mockTgz, appSpec);
        assert(vRes && vRes.size > 0 && vRes.entryCount >= 3);
        fs.rmSync(mockBase, { recursive: true, force: true });
    });

    /* 30. FullView Host, Native 0x100 Unhost, and Shader-Level Alpha Cutout Contract */
    await test('FullView host uses native video-shader mask_mode cutout (zero blackening effects), auto-hides double speed, and falls back without host_mask', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fullview-shader-mask-test-'));
        const confDir = path.join(tmpDir, 'conf');
        fs.mkdirSync(confDir);
        const wazeFile = path.join(tmpDir, 'waze-status.json');
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'showing', target: 'map' }));

        function makeMockCR(helloCaps) {
            const ops = [];
            let serverSock = null;
            class MockCR extends ClusterRender {
                _open() {
                    if (this.closed || this.sock) return;
                    const clientEnd = new EventEmitter();
                    const serverEnd = new EventEmitter();
                    serverSock = serverEnd;
                    let buf = Buffer.alloc(0);
                    const sendEv = (obj) => {
                        const ev = Buffer.from(JSON.stringify(obj), 'utf8');
                        const msg = Buffer.alloc(5 + ev.length);
                        msg.writeUInt32LE(ev.length + 1, 0);
                        msg[4] = 0x4a;
                        ev.copy(msg, 5);
                        setImmediate(() => clientEnd.emit('data', msg));
                    };
                    serverEnd.on('data', (chunk) => {
                        buf = Buffer.concat([buf, chunk]);
                        while (buf.length >= 5) {
                            const len = buf.readUInt32LE(0);
                            if (buf.length < 4 + len) break;
                            const type = buf[4];
                            const body = buf.slice(5, 4 + len);
                            buf = buf.slice(4 + len);
                            if (type === 0x4a) {
                                const m = JSON.parse(body.toString('utf8'));
                                ops.push(m);
                                if (m.op === 'hello') {
                                    sendEv(Object.assign({
                                        ev: 'hello',
                                        backend: 'id7',
                                        targets: 'map:1632x720,panel:1920x720,hud:800x480',
                                        proto: 1,
                                    }, helloCaps));
                                } else if (m.op === 'host') {
                                    sendEv({ ev: 'hosting', target: m.target, into: m.into, state: 'live', reason: '' });
                                    sendEv({ ev: 'host', target: m.target, into: m.into, shown: 1, x: m.x, y: m.y, w: m.w, h: m.h });
                                } else if (m.op === 'unhost') {
                                    sendEv({ ev: 'host', target: m.target, into: '', shown: 0 });
                                }
                            }
                        }
                    });
                    clientEnd.write = (b) => { setImmediate(() => serverEnd.emit('data', Buffer.from(b))); return true; };
                    clientEnd.destroy = () => {
                        setImmediate(() => {
                            clientEnd.emit('close');
                            serverEnd.emit('close');
                        });
                    };
                    this.sock = clientEnd;
                    this.blocked = false;
                    this.connected = false;
                    this.inbuf = Buffer.alloc(0);
                    clientEnd.on('data', (d) => { if (this.sock === clientEnd) this._data(d); });
                    clientEnd.on('close', () => { if (this.sock === clientEnd) { this.sock = null; this.ready = false; this.connected = false; } });
                    setImmediate(() => {
                        this.connected = true;
                        this._send({ op: 'hello', app: this.app, proto: 1 });
                    });
                }
            }
            return { MockCR, ops, closeServer: () => { if (serverSock) serverSock.removeAllListeners(); } };
        }

        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const model = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'cruise', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: 7.4, isDfco: false },
            telemetry: { speedKmh: 62, rpm: 1650, stage: 'D', program: 'D', gear: 5, navRouteActive: false, navHasLanes: false },
        };

        // 1. Modern cluster-render 2.9.1+ (host_layers: 1, host_mask: 1)
        const env1 = makeMockCR({ host_layers: 1, host_mask: 1, render_state: 1 });
        const crStatFile = path.join(tmpDir, 'cr-status.txt');
        fs.writeFileSync(crStatFile, '');
        const r1 = new OverlayRenderer({ ClusterRender: env1.MockCR, confDir, crStatusPath: crStatFile, wazeStatusPath: wazeFile, allowPanel: true });
        r1.connect();
        await wait(50);

        // 1a. Default fullview_dials -> hosts 1632x540 (y=76..616) with mask_mode=1, mask_feather=160 (custom 160px), ZERO effect layers, speed ON (auto)
        r1.render(model, { enabled: true }, 1000);
        await wait(50);

        const hostOps1 = env1.ops.filter((o) => o.op === 'host');
        assert(hostOps1.length >= 1, 'fullview_dials must host map on panel');
        const lastHost1 = hostOps1[hostOps1.length - 1];
        assert.deepStrictEqual({ into: lastHost1.into, x: lastHost1.x, y: lastHost1.y, w: lastHost1.w, h: lastHost1.h, mask_mode: lastHost1.mask_mode, mask_feather: lastHost1.mask_feather }, {
            into: 'panel', x: 144, y: 76, w: 1632, h: 540, mask_mode: 1, mask_feather: 160,
        });
        assert.strictEqual(env1.ops.some((o) => o.op === 'layer' && o.kind === 'effect'), false, 'must NEVER create separate effect mask layer');
        assert.strictEqual(r1.lastSummary.bezelMaskMode, 'dials');
        assert.strictEqual(r1.lastSummary.showClusterSpeed, true, 'speed overlay auto-enables in calibrated fullview_dials mode');

        // 1b. Legacy fullview normalizes to fullview_dials (mask_mode = 1, feather tight = 36)
        r1.render(model, { enabled: true, mapHostMode: 'fullview', mapBezelFeather: 'tight' }, 1600);
        await wait(50);
        const hostOps2 = env1.ops.filter((o) => o.op === 'host');
        const lastHost2 = hostOps2[hostOps2.length - 1];
        assert.strictEqual(lastHost2.mask_mode, 1);
        assert.strictEqual(lastHost2.mask_feather, 36);
        assert.strictEqual(r1.lastSummary.hostModeActive, 'fullview_dials');
        assert.strictEqual(r1.lastSummary.showClusterSpeed, true);

        // 1c. Feather wide = 84
        r1.render(model, { enabled: true, mapHostMode: 'fullview_dials', mapBezelFeather: 'wide' }, 1900);
        await wait(50);
        const hostOps3 = env1.ops.filter((o) => o.op === 'host');
        const lastHost3 = hostOps3[hostOps3.length - 1];
        assert.strictEqual(lastHost3.mask_mode, 1);
        assert.strictEqual(lastHost3.mask_feather, 84);

        // 1c2. Custom feather width ('custom' + mapBezelFeatherCustomPx = 44 -> sends mask_feather: 44) & explicit 'standard' -> 52
        r1.render(model, { enabled: true, mapHostMode: 'fullview_dials', mapBezelFeather: 'custom', mapBezelFeatherCustomPx: 44 }, 2000);
        await wait(50);
        const hostCustom = env1.ops.filter((o) => o.op === 'host').pop();
        assert.strictEqual(hostCustom.mask_mode, 1);
        assert.strictEqual(hostCustom.mask_feather, 44);
        assert.strictEqual(r1.lastSummary.mapFeatherPx, 44);

        r1.render(model, { enabled: true, mapHostMode: 'fullview_dials', mapBezelFeather: 'standard' }, 2050);
        await wait(50);
        const hostStd = env1.ops.filter((o) => o.op === 'host').pop();
        assert.strictEqual(hostStd.mask_feather, 52);

        // 1d. Center Small Map ('center_panel' / legacy 'center'):
        // Unhosts map back to native BMW 0x100 slot (preserving OEM cutout + OEM speed box) while keeping
        // 0x203 overlay active for self-drawn right_widget BC cards, turn card, ETA pill, and outer vitals!
        for (const cMode of ['center_panel', 'center']) {
            const unhostsBefore = env1.ops.filter((o) => o.op === 'unhost' && o.target === 'map').length;
            r1.render(model, { enabled: true, mapHostMode: cMode, mapBezelFeather: 'custom', mapBezelFeatherCustomPx: 52 }, 2200);
            await wait(30);
            assert.strictEqual(r1.lastSummary.isCenterPanelMode, true);
            assert.strictEqual(r1.lastSummary.panelAllowed, true);
            assert.strictEqual(r1.lastSummary.hostModeActive, 'native');
            assert.strictEqual(r1.lastSummary.bezelMaskMode, 'off');
            assert.strictEqual(r1.lastSummary.showClusterSpeed, false, 'center_panel uses native OEM speed under default auto');
            assert.notStrictEqual(r1.lastSummary.rightWidgetPage, 'off', 'center_panel keeps Cockpit+ right_widget active');
            if (cMode === 'center_panel') {
                assert(env1.ops.filter((o) => o.op === 'unhost' && o.target === 'map').length > unhostsBefore, 'center_panel must unhost map to OEM 0x100');
            }
        }
        const standbyModel = Object.assign({}, model, {
            telemetry: { speedKmh: 0, rpm: 0, stage: null, program: 'D', gear: 0, navRouteActive: true, navHasLanes: false },
        });
        r1.render(standbyModel, { enabled: true, mapHostMode: 'center_panel', mapBezelFeather: 'standard' }, 2500);
        await wait(40);
        assert.strictEqual(r1.lastSummary.isCenterPanelMode, true);
        assert.strictEqual(r1.lastSummary.panelAllowed, true);
        assert.strictEqual(r1.lastSummary.hostModeActive, 'native');
        assert.strictEqual(r1.lastSummary.bezelMaskMode, 'off');
        assert.strictEqual(r1.lastSummary.showClusterSpeed, false);
        assert.notStrictEqual(r1.lastSummary.rightWidgetPage, 'off');

        // Engine restarts -> stays in native 0x100 + 0x203 widgets cleanly without forced redrawn speed
        const drivingModel = Object.assign({}, model, {
            telemetry: { speedKmh: 0, rpm: 850, stage: 'D', program: 'D', gear: 1, navRouteActive: true, navHasLanes: false },
        });
        r1.render(drivingModel, { enabled: true, mapHostMode: 'center_panel' }, 2700);
        await wait(40);
        assert.strictEqual(r1.lastSummary.isCenterPanelMode, true);
        assert.strictEqual(r1.lastSummary.hostModeActive, 'native');
        assert.strictEqual(r1.lastSummary.showClusterSpeed, false);
        assert.notStrictEqual(r1.lastSummary.rightWidgetPage, 'off');

        // 1e. Pure Stock Mode ('native' / legacy 'off') releases panel 0x203 and unhosts to native 0x100
        // in BOTH driving and engine-off so BMW KOMBI4 displays genuine stock map + stock 0x200 BC card while HUD stays active!
        for (const mMode of ['native', 'off']) {
            for (const testMod of [drivingModel, standbyModel]) {
                const unhostsBefore = env1.ops.filter((o) => o.op === 'unhost' && o.target === 'map').length;
                r1.render(testMod, { enabled: true, mapHostMode: mMode, clusterSpeedOverlay: 'on' }, 3100);
                await wait(30);
                assert.strictEqual(r1.lastSummary.isPureNativeMode, true);
                assert.strictEqual(r1.lastSummary.nativePanelReleased, true, 'pure stock mode must release panel 0x203');
                assert.strictEqual(r1.lastSummary.panelAllowed, false);
                assert.strictEqual(r1.lastSummary.hostModeActive, 'native');
                assert.strictEqual(r1.lastSummary.bezelMaskMode, 'off');
                assert.strictEqual(r1.lastSummary.showClusterSpeed, false);
                assert.strictEqual(r1.lastSummary.rightWidgetPage, 'off');
                assert.strictEqual(r1.lastSummary.showHud, true, 'HUD stays active in pure stock mode');
                Object.keys(r1.layers).forEach((lname) => {
                    if (r1.layers[lname].target === 'panel') {
                        assert.strictEqual(r1.layers[lname].visible, false, 'panel layer ' + lname + ' must hide in pure stock mode');
                    }
                });
                const unhostsAfter = env1.ops.filter((o) => o.op === 'unhost' && o.target === 'map').length;
                assert(unhostsAfter >= 1, 'unhost("map") must run in pure stock mode (' + unhostsBefore + ' -> ' + unhostsAfter + ')');
            }
        }

        // cluster-render 2.9.10 had host_mask but drew mode 3 as the soft Center mask clipped into
        // vertical edges; without host_mask_wings >= 2 Comfort Wings must not send mode 3.
        const hostsBeforeWings = env1.ops.filter((o) => o.op === 'host').length;
        r1.render(drivingModel, { enabled: true, mapHostMode: 'comfort_wings' }, 3800);
        await wait(30);
        assert.strictEqual(r1.lastSummary.hostModeActive, 'native', 'Comfort Wings needs host_mask_wings >= 2');
        assert.strictEqual(env1.ops.filter((o) => o.op === 'host').length, hostsBeforeWings, 'no host may be sent to a binary without the wings shader');
        assert.strictEqual(env1.ops.some((o) => o.op === 'host' && Number(o.mask_mode) === 3), false);
        // Disabling Cockpit+ unhosts back to native 0x100
        r1.render(drivingModel, { enabled: false, mapHostMode: 'native' }, 3900);
        await wait(30);
        assert.strictEqual(r1.lastSummary.hostModeActive, 'native');
        assert(env1.ops.some((o) => o.op === 'unhost' && o.target === 'map'), 'disabling must call unhost("map")');

        r1.close();
        env1.closeServer();

        // 2. Older cluster-render <= 2.9.0 without host_mask: fullview_dials safely falls back to native 0x100
        const env2 = makeMockCR({ host_layers: 1, host_mask: 0, render_state: 1 });
        const r2 = new OverlayRenderer({ ClusterRender: env2.MockCR, confDir, wazeStatusPath: wazeFile, allowPanel: true });
        r2.connect();
        await wait(50);
        r2.render(model, { enabled: true, mapHostMode: 'fullview_dials' }, 3000);
        await wait(50);
        assert.strictEqual(r2.lastSummary.hostModeActive, 'native', 'missing host_mask must safely fall back from fullview_dials to native');
        assert.strictEqual(env2.ops.some((o) => o.op === 'layer' && o.kind === 'effect'), false);
        assert.strictEqual(env2.ops.some((o) => o.op === 'host'), false, 'fallback must not host over dials');
        assert(env2.ops.some((o) => o.op === 'unhost' && o.target === 'map'));
        r2.render(model, { enabled: true, mapHostMode: 'comfort_wings' }, 3050);
        await wait(30);
        assert.strictEqual(r2.lastSummary.hostModeActive, 'native', 'Comfort Wings must fall back when the renderer cannot apply a curved host mask');
        assert.strictEqual(env2.ops.some((o) => o.op === 'host'), false, 'Comfort Wings must never fall back to a rectangular host');
        r2.close();
        env2.closeServer();
        // 3. cluster-render 2.9.11 (host_mask_wings: 2) backward compatibility + 2.9.12 (host_mask_wings: 3) Standard 260 vs M Style 330.
        const env3 = makeMockCR({ host_layers: 1, host_mask: 1, host_mask_wings: 2, render_state: 1 });
        const r3 = new OverlayRenderer({ ClusterRender: env3.MockCR, confDir, wazeStatusPath: wazeFile, allowPanel: true });
        r3.connect();
        await wait(50);
        r3.render(model, { enabled: true, mapHostMode: 'comfort_wings' }, 3100);
        await wait(30);
        const wingsHost = env3.ops.filter((o) => o.op === 'host').pop();
        assert(wingsHost, 'Comfort Wings must host on 2.9.11');
        assert.strictEqual(Number(wingsHost.mask_mode), 3, 'host_mask_wings: 2 safely falls back to mode 3');
        assert.strictEqual(Number(wingsHost.mask_feather), 75);
        assert.strictEqual(wingsHost.x, 512);
        assert.strictEqual(wingsHost.w, 896);
        r3.close();
        env3.closeServer();

        const env4 = makeMockCR({ host_layers: 1, host_mask: 1, host_mask_wings: 3, render_state: 1 });
        const r4 = new OverlayRenderer({ ClusterRender: env4.MockCR, confDir, wazeStatusPath: wazeFile, allowPanel: true });
        r4.connect();
        await wait(50);
        r4.render(model, { enabled: true, mapHostMode: 'comfort_wings' }, 3150);
        await wait(30);
        const stdHost = env4.ops.filter((o) => o.op === 'host').pop();
        assert(stdHost, 'Comfort Wings must host Standard 260 by default on 2.9.12+');
        assert.strictEqual(Number(stdHost.mask_mode), 4);
        assert.strictEqual(Number(stdHost.mask_feather), 75);
        assert.strictEqual(stdHost.x, 400);
        assert.strictEqual(stdHost.w, 1120);
        r4.render(model, { enabled: true, mapHostMode: 'comfort_wings', comfortWingsGaugeType: 'm_style_330' }, 3200);
        await wait(30);
        const mHost = env4.ops.filter((o) => o.op === 'host').pop();
        assert(mHost, 'Comfort Wings M Style 330 must host mask_mode 3 on 2.9.12+');
        assert.strictEqual(Number(mHost.mask_mode), 3);
        assert.strictEqual(Number(mHost.mask_feather), 75);
        assert.strictEqual(mHost.x, 512);
        assert.strictEqual(mHost.w, 896);
        r4.close();
        env4.closeServer();

        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 31. Auto Vehicle Detection (BEV / PHEV / ICE) + Adaptive M-Cluster Anti-Blackbox + Independent gearNudgeX */
    await test('Auto BEV/PHEV/ICE detection & adaptive MDrive anti-blackbox protect GEAR_WIN across variants', () => {
        const vp = new VehicleProfile();
        // BEV detection: zero ICE combustion, valid HV SoC, explicit frangeKm === 0 (no wait needed) or 3s sustained BEV telemetry
        const bevProf = vp.evaluate({ rpm: 0, hvSocPct: 82, erangeKm: 340, frangeKm: 0, speedKmh: 45 }, { vehicle: 'auto' }, unitsMod.METRIC_PRESET, 1000);
        assert.strictEqual(bevProf.vehicleType, 'bev', 'Zero fuel range + HV SoC must auto-detect BEV');

        const vpIce = new VehicleProfile();
        const iceProf = vpIce.evaluate({ rpm: 1400, oilTempC: 92, coolantTempC: 90, frangeKm: 410, speedKmh: 60 }, { vehicle: 'auto' }, unitsMod.METRIC_PRESET, 1000);
        assert.strictEqual(iceProf.vehicleType, 'ice');

        const vpPhev = new VehicleProfile();
        const phevProf = vpPhev.evaluate({ rpm: 1400, hvSocPct: 55, erangeKm: 32, frangeKm: 380, speedKmh: 60 }, { vehicle: 'auto' }, unitsMod.METRIC_PRESET, 1000);
        assert.strictEqual(phevProf.vehicleType, 'phev');

        const r = new OverlayRenderer({ allowPanel: true });
        const phevUsModel = {
            units: unitsMod.US_PRESET,
            profile: { vehicleType: 'phev', engineOn: false, mode: 'ev_drive', isEv: true, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 6.1, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 72, rpm: 0, hvKw: 12.0, soc: 68, hvSocPct: 68, soc12: 86, cabinTempC: 22.0,
                oilTempC: 55, coolantTempC: 72, stage: 'D', program: 'D', gear: 5, frictionG: 0.12,
                hudNav: { routeActive: true, eta: { text: '14:20', remainSec: 600, remainMeters: 5400 } },
            },
        };

        // 1. Standard non-M ICE/PHEV with gearDisplay=next_to_d keeps [1461..1464] clamp; gearNudgeX=40 shifts past 1490
        r.render(phevUsModel, { enabled: true, gearDisplay: 'next_to_d', gearNudgeX: 0 }, 1000);
        assert.strictEqual(r.layers.gear_d.visible, true);
        assert.strictEqual(r.layers.gear_d.rect.x, 1461);
        assert.strictEqual(r.layers.cabin_temp.rect.x, 1488);

        r.render(phevUsModel, { enabled: true, gearDisplay: 'next_to_d', gearNudgeX: 40 }, 1100);
        assert.strictEqual(r.layers.gear_d.visible, true);
        assert.strictEqual(r.layers.gear_d.rect.x, 1501);

        // 1b. below_speed gear mode supports free X/Y nudging via independent gear_badge layer
        r.render(phevUsModel, { enabled: true, gearDisplay: 'below_speed', gearFontSize: '1', gearNudgeX: 50, gearNudgeY: -40 }, 1150);
        assert.strictEqual(r.layers.gear_badge.visible, true, 'below_speed nudged gear must render on standalone gear_badge layer');
        assert.strictEqual(r.layers.gear_badge.rect.x, 510);
        assert.strictEqual(r.layers.gear_badge.rect.y, 432);
        assert.strictEqual(r.layers.gear_d.visible, false);

        // 2. Explicit gearDisplay=next_to_d works on all non-BEV cars (even when mdriveActive or legacy clusterProfile is set),
        //    while mdriveActive still guards bottom-right cabin_temp (1170) & eta_pill (<=1258) and S/M still hide gear_d.
        assert.strictEqual(mdriveProgramOf('INVALID'), undefined, 'invalid MDrive sentinel must not latch mdriveActive');
        assert.strictEqual(mdriveProgramOf('SIGNAL_UNGUELTIG'), undefined);
        assert.strictEqual(mdriveProgramOf(255), undefined);
        assert.strictEqual(mdriveProgramOf('D_PROGRAMM'), 'D');
        assert.strictEqual(mdriveProgramOf('S_MINUS_PROGRAMM'), 'S');

        const mClusterModel = Object.assign({}, phevUsModel, {
            telemetry: Object.assign({}, phevUsModel.telemetry, { mdriveActive: true }),
        });
        r.render(mClusterModel, {
            enabled: true, gearDisplay: 'next_to_d', clusterProfile: 'm_compat',
            belowSpeedLine1: 'efficiency', belowSpeedLine2: 'power',
            etaPillNudgeX: 520, etaPillNudgeY: 40,
        }, 1200);
        assert.strictEqual(r.layers.gear_d.visible, true, 'explicit gearDisplay=next_to_d must display bottom-bar gear_d cleanly');
        assert.strictEqual(r.layers.gear_d.rect.x, 1461);
        assert.strictEqual(r.layers.below_speed.visible, true, 'below_speed metrics must stay visible');
        assert.strictEqual(r.layers.cabin_temp.rect.x, 1170, 'mdriveActive must keep US PHEV cabin_temp clear of 1488..1539');
        assert(r.layers.eta_pill.rect.x + r.layers.eta_pill.rect.w <= 1258, 'mdriveActive must guard bottom-right bar before x=1258');
        assert.strictEqual(r.lastSummary.showGearDigit, true);

        // S/M drive program still hides bottom-bar D1-D8 gear_d
        r.render(Object.assign({}, mClusterModel, {
            telemetry: Object.assign({}, mClusterModel.telemetry, { program: 'S' }),
        }), { enabled: true, gearDisplay: 'next_to_d' }, 1250);
        assert.strictEqual(r.layers.gear_d.visible, false, 'S program must still hide D1-D8 bottom-bar gear_d');

        // SignalHub MDrive listener ignores invalid sentinels & only latches on valid programs
        const mdriveHandlers = {};
        const mdriveHub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8')),
            signals: {
                watch(iface, _inst, handlers) {
                    mdriveHandlers[iface] = handlers;
                    return Promise.resolve({ shutdown() {} });
                },
            },
        });
        mdriveHub.start();
        const mdCb = mdriveHandlers['de.bmw.infotainment.misc.MDrive'].dataDisplayGearbox;
        mdCb({});
        mdCb({ displayProgramGearbox: 'SIGNAL_UNGUELTIG' });
        mdCb({ displayProgramGearbox: 255 });
        assert.strictEqual(Boolean(mdriveHub.live.mdriveActive), false, 'invalid MDrive payloads must not latch mdriveActive');
        mdCb({ displayProgramGearbox: 'D_PROGRAMM' });
        assert.strictEqual(mdriveHub.live.mdriveActive, true);
        assert.strictEqual(mdriveHub.live.mdriveProgram, 'D');
        mdriveHub.stop();

        // 3. BEV rendering: corner_left draws BAT/SOC & hv_soc_gauge stays active without ICE coolant/oil
        const bevModel = {
            units: unitsMod.METRIC_PRESET,
            profile: bevProf,
            efficiency: { evKmPerKwh: 5.8, fuelLPer100km: null, isDfco: false },
            telemetry: {
                speedKmh: 60, rpm: 0, hvKw: 18, soc: 82, hvSocPct: 82, erangeKm: 340, frangeKm: 0,
                battTempC: 24, v12: 14.1, soc12: 88, oilTempC: null, coolantTempC: null, stage: 'D', gear: 1,
            },
        };
        r.render(bevModel, { enabled: true }, 1300);
        assert.strictEqual(r.layers.gear_d.visible, false, 'BEV must keep GEAR_WIN protected');
        assert.strictEqual(r.layers.hv_soc_gauge.visible, true, 'BEV must show HV SOC gauge');
        r.close();
    });

    /* 32. MediaTracker Anti-Stutter, Lyric Continuity, BC Dedup & Backdrop Cache */
    await test('MediaTracker holds transient empty/cover drops, ignores lyric updates & deduplicates BC', () => {
        const mt = new MediaTracker({ enabled: true });
        let coverCalls = 0;
        mt._scheduleCoverRefetch = () => { coverCalls++; };

        // 1. Initial track becomes active & starts timer via HMI metadata
        mt.feedHmiMetadata({
            firstLineText: 'Song A',
            secondLineText: 'Singer X',
            firstLineType: 'TRACK',
            secondLineType: 'ARTIST',
            trackId: 101,
        }, 10000);
        const s1 = mt.snapshot(10100, false);
        assert.strictEqual(s1.active, true);
        assert.strictEqual(s1.everActive, true);
        assert.strictEqual(s1.title, 'Song A');
        const initialStartMs = s1.trackSinceMs;
        const callsAfterInitial = coverCalls;
        assert.strictEqual(callsAfterInitial, 1, 'Initial track with no cover must schedule cover refetch');

        // 2. CarPlay dynamic lyric changes `firstLineText` while `artist` & `trackId` stay identical -> preserves timer & skips cover refetch!
        mt.feedHmiMetadata({
            firstLineText: 'Lyric line 2...',
            secondLineText: 'Singer X',
            firstLineType: 'TRACK',
            secondLineType: 'ARTIST',
            trackId: 101,
        }, 12000);
        const sLyric = mt.snapshot(12050, false);
        assert.strictEqual(sLyric.title, 'Lyric line 2...');
        assert.strictEqual(sLyric.trackSinceMs, initialStartMs, 'Lyric updates must preserve trackSinceMs without resetting card');
        assert.strictEqual(coverCalls, callsAfterInitial, 'Lyric updates must not trigger redundant cover refetch');

        // 3. Transient empty metadata + totalSize:0 cover drop during CarPlay buffer glitch / voice ducking holds active media (5000ms) instead of flashing TPMS!
        mt.feedHmiMetadata({ firstLineText: '', secondLineText: '' }, 13000);
        mt.feedHmiCoverArt({ totalSize: 0, coverArt: [] }, true);
        const sHold = mt.snapshot(17000, false); // within 5000ms hold window
        assert.strictEqual(sHold.active, true, 'Transient empty HMI metadata must hold previous active media for 5s');
        assert.strictEqual(sHold.everActive, true);
        const { resolveRightWidgetPage } = require(path.join(APP_DIR, 'media_tracker'));
        assert.strictEqual(resolveRightWidgetPage({ rightWidget: true, widgetMedia: true, widgetTrip: true, widgetTpms: true }, sHold, false, 0), 'trip', 'Transient media packet drops must keep the selected first Trip page, not flash TPMS');

        // 4. BC cross-channel dedup within 650ms advances page only ONCE, while >= 650ms advances cleanly!
        assert.strictEqual(mt.pageIndex, 0);
        assert.strictEqual(mt.triggerBcClick('stalk_isc', 20000), true);
        assert.strictEqual(mt.pageIndex, 1);
        assert.strictEqual(mt.triggerBcClick('kombi_sel', 20400), false, 'Cross-channel BC duplicate within 650ms must be ignored');
        assert.strictEqual(mt.pageIndex, 1);
        assert.strictEqual(mt.triggerBcClick('kombi_sel', 20700), true, 'BC press after >= 650ms gap must advance page');
        assert.strictEqual(mt.pageIndex, 2);

        // 5. BC false-trigger immunity while driving:
        // 5a. feedKombiSelection ignores statusActivationInstrumentPackContent (c1) popup noise when c2 (BC) is unchanged!
        const mt2 = new MediaTracker({ log: { info: () => {}, warn: () => {}, error: () => {} } });
        assert.strictEqual(mt2.feedKombiSelection({ statusActivationInstrumentPackContent: 1, statusActivationInstrumentPackBC: 0 }, 30000), false);
        assert.strictEqual(mt2.pageIndex, 0);
        assert.strictEqual(mt2.feedKombiSelection({ statusActivationInstrumentPackContent: 5, statusActivationInstrumentPackBC: 0 }, 31000), false, 'c1 drive-mode/nav popup open must NOT trigger BC');
        assert.strictEqual(mt2.feedKombiSelection({ statusActivationInstrumentPackContent: 1, statusActivationInstrumentPackBC: 0 }, 32000), false, 'c1 popup close must NOT trigger BC');
        assert.strictEqual(mt2.pageIndex, 0);
        assert.strictEqual(mt2.feedKombiSelection({ statusActivationInstrumentPackContent: 1, statusActivationInstrumentPackBC: 2 }, 33000), true, 'Real c2 BC change must trigger BC');
        assert.strictEqual(mt2.pageIndex, 1);

        // 5b. feedStalk uses hardware-verified BMW BC bit 0x40 (64):
        // ignores turn-left (1), turn-right (2), high-beam flash (4!), steady high-beam (8), latched stalk (16/32), HBA, and SNA (255);
        // genuine BC bit 0x40 (0 -> 64 -> 0) on isc triggers once (even with turn signal active: 1 -> 65 -> 1), and isc_complete (16 -> 80 -> 16) 200ms later is cross-deduped!
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 0 }, 40000, 'isc'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 16 }, 40000, 'isc_complete'), false);
        // Turn-left (1), turn-right (2), flash-to-pass high-beam (4), steady high-beam (8), other bits (16, 32), SNA (255) -> ALL ignored!
        for (const bogus of [1, 2, 3, 4, 8, 16, 32, 255]) {
            assert.strictEqual(mt2.feedStalk({ operationColumnStalks: bogus }, 41000 + bogus * 10, 'isc'), false);
            assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 0 }, 41005 + bogus * 10, 'isc'), false);
        }
        assert.strictEqual(mt2.pageIndex, 1, 'Turn signals & high-beam flash (0x04) must NEVER flip BC page');
        // HBA active -> ignored even if bit 0x40 toggles
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 64, statusPushButtonMainBeamAssistant: 'GEDRUECKT' }, 45000, 'isc'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 0, statusPushButtonMainBeamAssistant: 'KEINE_BETAETIGUNG' }, 45100, 'isc'), false);
        assert.strictEqual(mt2.pageIndex, 1);
        // Long-press BC (> 1200ms trip reset) -> ignored!
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 64 }, 46000, 'isc'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 0 }, 47500, 'isc'), false);
        assert.strictEqual(mt2.pageIndex, 1);
        // Genuine BC press (0 -> 64 -> 0) triggers ONCE, and isc_complete (16 -> 80 -> 16) 200ms later is cross-deduped!
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 64 }, 49000, 'isc'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 0 }, 49100, 'isc'), true);
        assert.strictEqual(mt2.pageIndex, 2);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 80 }, 49200, 'isc_complete'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 16 }, 49300, 'isc_complete'), false, 'isc_complete duplicate 200ms after isc must be cross-deduped');
        assert.strictEqual(mt2.pageIndex, 2);
        // Genuine BC press while turn signal is active (1 -> 65 -> 1) ALSO works cleanly!
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 1 }, 50000, 'isc'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 65 }, 50100, 'isc'), false);
        assert.strictEqual(mt2.feedStalk({ operationColumnStalks: 1 }, 50200, 'isc'), true);
        assert.strictEqual(mt2.pageIndex, 3);

        // 6. Right-wing curved album-art backdrop MUST update when track cover art changes (must NOT stay stuck on song 1)
        const makeSolidCover = (id, r, g, b) => {
            const buf = Buffer.alloc(176 * 176 * 4);
            for (let i = 0; i < buf.length; i += 4) {
                buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
            }
            return { w: 176, h: 176, id, d: buf };
        };
        const rBg = new OverlayRenderer({ allowPanel: true });
        const bgCfg = { enabled: true, mapHostMode: 'fullview_dials', rightWidget: true, widgetMedia: true, widgetTrip: false, widgetTpms: false };
        const cov1 = makeSolidCover('blue-cover', 20, 80, 240);
        const cov2 = makeSolidCover('red-cover', 245, 70, 20);
        const makeMediaModel = (title, artist, cov, rev) => ({
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, alert: null },
            efficiency: { fuelLPer100km: 7.5 },
            telemetry: {
                speedKmh: 50, rpm: 1600, stage: 'D', program: 'D', gear: 4,
                media: { active: true, everActive: true, playing: true, title, artist, cover: cov, coverRev: rev, trackSinceMs: 1000, bcStep: 0 },
            },
        });
        const samplePx = (cv, x, y) => {
            const off = (y * cv.w + x) * 4;
            return { r: cv.d[off], g: cv.d[off + 1], b: cv.d[off + 2], a: cv.d[off + 3] };
        };
        rBg.render(makeMediaModel('Song 1', 'Artist 1', cov1, 1), bgCfg, 1000);
        const px1 = samplePx(rBg.layers.right_widget.cv, 350, 260);
        assert(px1.a > 0 && px1.b > px1.r + 20, 'Curved wing backdrop for Song 1 must reflect blue album art, got ' + JSON.stringify(px1));

        rBg.render(makeMediaModel('Song 2', 'Artist 2', cov2, 2), bgCfg, 2000);
        const px2 = samplePx(rBg.layers.right_widget.cv, 350, 260);
        assert(px2.a > 0 && px2.r > px2.b + 20, 'Curved wing backdrop for Song 2 must update to red/orange art, got ' + JSON.stringify(px2));
        const cachedRef2 = rBg._backdropCache && rBg._backdropCache.buf;
        assert(cachedRef2, 'Backdrop cache must be populated');

        // Re-rendering Song 2 with same cover object must reuse cached backdrop buffer
        rBg.render(makeMediaModel('Song 2', 'Artist 2', cov2, 2), bgCfg, 2200);
        assert.strictEqual(rBg._backdropCache.buf, cachedRef2, 'Unchanged song cover must hit _backdropCache');

        // 6. mediaBackdrop: false turns off curved ambient album backdrop while keeping cover/text visible
        rBg.render(makeMediaModel('Song 2', 'Artist 2', cov2, 2), Object.assign({}, bgCfg, { mediaBackdrop: false }), 2300);
        const pxOff = samplePx(rBg.layers.right_widget.cv, 350, 260);
        assert.strictEqual(pxOff.a, 0, 'mediaBackdrop=false must keep curved wing background transparent, got ' + JSON.stringify(pxOff));

        // 7. MediaTracker.onMediaChange + OverlayRenderer.renderMediaFast() pushes lyric updates immediately
        let mediaChangeCount = 0;
        mt.onMediaChange = () => { mediaChangeCount++; };
        mt.feedHmiMetadata({ firstLineText: 'Lyric line 3...', secondLineText: 'Singer X', firstLineType: 'TRACK', secondLineType: 'ARTIST', trackId: 101 }, 25000);
        assert.strictEqual(mediaChangeCount, 1, 'Lyric change must fire onMediaChange callback');
        const fastMedia = mt.snapshot(25010, false);
        assert.strictEqual(rBg.renderMediaFast(fastMedia, bgCfg, 25010), true, 'renderMediaFast must immediately repaint right_widget when lyric changes');
        assert.strictEqual(rBg.renderMediaFast(fastMedia, bgCfg, 25020), false, 'renderMediaFast must skip redundant repaint when media unchanged');
        rBg.close();

        // 8. NavTracker auto-arrival clearing: empty waypoints clears ETA, 3 empty event polls clear stale turn, 0m arrival auto-expires
        const nt = new NavTracker();
        const wall0 = Date.UTC(2026, 5, 1, 4, 0, 0);
        nt.feedField('carplay', 'projectedGuidanceActive', true, 1000);
        nt.feedField('guidance', 'guidingProvider', 'CAR_PLAY', 1000);
        nt.feedField('phone', 'waypoints', [{ travelTime: 60, formattedDistance: { rawDistance: 500 }, estimatedArrivalTime: { hour: 12, minute: 30 } }], 1000);
        nt.feedField('guidance', 'nextIntersection', { distance: { distance: '120', unit: 'METER' }, intersection: { elements: [{ text: 'Main St' }] } }, 1000);
        const snapInit = nt.snapshot(wall0, 1500, 480);
        assert(snapInit.eta !== null && snapInit.show !== null, 'Active route must show ETA and turn');
        nt.feedField('phone', 'waypoints', [], 2000);
        assert.strictEqual(nt.snapshot(wall0 + 1000, 2100, 480).eta, null, 'Empty waypoints on auto-arrival must clear ETA immediately');
        nt.feedEvents({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [] }] }, 2200, 2180);
        nt.feedEvents({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [] }] }, 2500, 2480);
        nt.feedEvents({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [] }] }, 2800, 2780);
        assert.strictEqual(nt.snapshot(wall0 + 2000, 2900, 480).show, null, 'Three consecutive empty event polls must clear stale turn card');
        nt.feedField('phone', 'waypoints', [{ travelTime: 0, formattedDistance: { rawDistance: 0 }, estimatedArrivalTime: { hour: 12, minute: 31 } }], 3000);
        assert(nt.snapshot(wall0 + 4000, 5000, 480).eta !== null, '0m arrival briefly stays visible within 8s');
        assert.strictEqual(nt.snapshot(wall0 + 10500, 11500, 480).eta, null, 'Stuck 0m arrival with no maneuver must auto-clear after 8s');
    });

    /* 33. High-Speedometer Responsiveness (Event Fast-Path + Native GPU Text Layer) & Speed Display Offset */
    await test('formatSpeed offset compensation, event-driven renderSpeedFast & cluster-render GPU text speedometer', () => {
        // 1. Speed display offset math & standstill guard
        assert.strictEqual(unitsMod.formatSpeed(0.3, unitsMod.METRIC_PRESET, 'oem').value, '0', 'Standstill must stay 0 even with oem offset');
        assert.strictEqual(unitsMod.formatSpeed(0.5, unitsMod.METRIC_PRESET, '3').value, '0', 'Standstill must stay 0 even with +3 offset');
        assert.strictEqual(unitsMod.formatSpeed(80, unitsMod.METRIC_PRESET, '0').value, '80');
        assert.strictEqual(unitsMod.formatSpeed(80, unitsMod.METRIC_PRESET, 'oem').value, '84');  // 80*1.025+1.5 = 83.5 -> 84
        assert.strictEqual(unitsMod.formatSpeed(120, unitsMod.METRIC_PRESET, 'oem').value, '124'); // 120*1.025+1.5 = 124.5 -> 125
        assert.strictEqual(unitsMod.formatSpeed(60, unitsMod.METRIC_PRESET, '3').value, '63');
        assert.strictEqual(unitsMod.formatSpeed(60, unitsMod.METRIC_PRESET, '-2').value, '58');
        assert.strictEqual(unitsMod.formatSpeed(100, unitsMod.US_PRESET, '2').value, '64'); // 62.14 + 2 = 64.14 -> 64

        // 1b. Displayed speed must not flicker between two integers around the .5 boundary
        const spf = new unitsMod.SpeedDisplayFilter();
        const M = unitsMod.METRIC_PRESET;
        assert.strictEqual(spf.format(56.4, M, '0', 0).value, '56');
        let flips = 0;
        let prevShown = '56';
        for (let i = 0; i < 200; i++) {
            const noisy = 56.5 + (i % 2 ? 0.25 : -0.25) + ((i * 7919) % 11 - 5) / 100;
            const shown = spf.format(noisy, M, '0', 20 * i).value;
            if (shown !== prevShown) flips++;
            prevShown = shown;
        }
        assert(flips <= 1, 'Speed near 56.5 with +-0.3 km/h noise must not flicker, flips=' + flips);
        const ramp = new unitsMod.SpeedDisplayFilter();
        let lastRamp = -1;
        for (let i = 0; i <= 100; i++) {
            const v = Number(ramp.format(50 + i * 0.1, M, '0', i * 30).value);
            assert(v >= lastRamp && v >= Math.round(50 + i * 0.1) - 1, 'Ramp must rise monotonically with at most 1 km/h lag');
            lastRamp = v;
        }
        assert.strictEqual(lastRamp, 60);
        assert.strictEqual(ramp.format(0.3, M, '0', 4000).value, '0', 'Standstill must show 0 at once');
        assert.strictEqual(ramp.format(30, M, '0', 4010).value, '30', 'Leaving standstill must not be held');
        assert.strictEqual(ramp.format(null, M, '0', 4020).value, '--');
        assert.strictEqual(ramp.format(80, M, 'oem', 4030).value, '84', 'Offset change must reset the filter');
        // 2. Bitmap fallback renderSpeedFast(): skips unchanged integers, uploads minimal pixels when speed changes
        const bmpOps = { pixels: [] };
        class BmpCR extends EventEmitter {
            constructor() { super(); this._n = 1; this.targets = 'map:1088x480,panel:1920x720'; this.hostMask = true; this.hostLayers = true; this.texts = false; }
            connect() { this.emit('ready'); }
            close() {}
            image() { return this._n++; }
            pixels(ref, rects) { bmpOps.pixels.push({ ref, rects }); return true; }
            set() {}
            host() {}
            unhost() {}
        }
        const rBmp = new OverlayRenderer({ ClusterRender: BmpCR, allowPanel: true });
        rBmp.connect();
        const model = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, alert: null },
            efficiency: { fuelLPer100km: 7.2 },
            telemetry: { speedKmh: 80, rpm: 2100, stage: 'D', program: 'D', gear: 6 },
        };
        // Cold-boot guard: auto speed stays hidden until FullView map is actually live
        rBmp.render(model, { enabled: true, mapHostMode: 'fullview_dials', speedDisplayOffset: '3' }, 950);
        assert.strictEqual(rBmp.lastSummary.showClusterSpeed, false, 'Cold-boot guard must suppress auto redrawn speed before map is live');
        rBmp.cr.emit('hosting', 'map', { state: 'live' });
        rBmp.render(model, { enabled: true, mapHostMode: 'fullview_dials', speedDisplayOffset: '3' }, 1000);
        assert.strictEqual(rBmp.lastSummary.showClusterSpeed, true, 'Auto redrawn speed must enable once hosting state is live');
        assert.strictEqual(rBmp.lastSummary.speedGpuText, false);
        const pxBefore = bmpOps.pixels.length;
        // Same rounded displayed speed ('83') -> zero uploads!
        assert.strictEqual(rBmp.renderSpeedFast(80.2, unitsMod.METRIC_PRESET, { enabled: true, speedDisplayOffset: '3' }), false);
        assert.strictEqual(bmpOps.pixels.length, pxBefore);
        // Changed speed (85 + 3 = '88') -> uploads ONLY speed layer!
        assert.strictEqual(rBmp.renderSpeedFast(85, unitsMod.METRIC_PRESET, { enabled: true, speedDisplayOffset: '3' }), true);
        assert.strictEqual(bmpOps.pixels.length, pxBefore + 1);
        assert.strictEqual(bmpOps.pixels[bmpOps.pixels.length - 1].ref, rBmp.layers.speed.ref);
        rBmp.close();

        // 3. GPU native text layer mode (cr.texts = true) + SignalHub.onSpeedChange trigger
        const gpuOps = { fonts: [], texts: [], setTexts: [], sets: [], drops: [], pixels: [] };
        class GpuTextCR extends EventEmitter {
            constructor() { super(); this._n = 1; this.targets = 'map:1088x480,panel:1920x720'; this.hostMask = true; this.hostLayers = true; this.texts = true; }
            connect() { this.emit('ready'); }
            close() {}
            image() { return this._n++; }
            pixels(ref, rects) { gpuOps.pixels.push({ ref, rects }); return true; }
            set(ref, o) { gpuOps.sets.push({ ref, opts: o }); }
            drop(ref) { gpuOps.drops.push(ref); }
            host() {}
            unhost() {}
            font(o) { const ref = this._n++; gpuOps.fonts.push(Object.assign({ ref }, o)); return ref; }
            text(o) { const ref = this._n++; gpuOps.texts.push(Object.assign({ ref }, o)); return ref; }
            setText(ref, t) { gpuOps.setTexts.push({ ref, text: t }); return true; }
        }
        const rGpu = new OverlayRenderer({ ClusterRender: GpuTextCR, allowPanel: true });
        rGpu.connect();
        rGpu.cr.emit('hosting', 'map', { state: 'live' });
        const cfgGpu = { enabled: true, mapHostMode: 'fullview_dials', speedDisplayOffset: 'oem', speedFontStyle: 'sport' };
        rGpu.render(model, cfgGpu, 2000);
        assert.strictEqual(rGpu.lastSummary.speedGpuText, true, 'Must use GPU text layer when cluster-render announces texts:1');
        assert.strictEqual(gpuOps.fonts.length, 2, 'Must upload 2 R8 digit glyph atlases (main + dilated bold shadow)');
        assert.strictEqual(gpuOps.fonts[0].pixels.length, gpuOps.fonts[0].w * gpuOps.fonts[0].h);
        assert.strictEqual(gpuOps.fonts[1].pixels.length, gpuOps.fonts[1].w * gpuOps.fonts[1].h);
        ['45:', '48:', '49:', '57:'].forEach((prefix) => {
            assert(gpuOps.fonts[0].glyphs.indexOf(prefix) >= 0, 'Atlas must pack glyph code ' + prefix);
        });
        assert.strictEqual(gpuOps.texts.length, 2, 'Must create shadow + main GPU text layers');
        assert(gpuOps.texts.every((t) => t.contend === false), 'GPU speed text layers must set contend:false');
        assert.strictEqual(gpuOps.texts[1].text, '84', 'Initial GPU text must include oem speedDisplayOffset');
        assert.strictEqual(gpuOps.texts[1].align, 'right', 'GPU digits must right-align so unit stays anchored on the right');

        const pxAfterInit = gpuOps.pixels.length;
        // Fast speed update sends setText only -> ZERO pixel uploads!
        assert.strictEqual(rGpu.renderSpeedFast(90, unitsMod.METRIC_PRESET, cfgGpu), true); // 90*1.025+1.5 = 93.75 -> 94
        assert.strictEqual(gpuOps.pixels.length, pxAfterInit, 'GPU text speed update must transmit ZERO bitmap pixels');
        assert.strictEqual(gpuOps.setTexts.length, 2);
        assert.strictEqual(gpuOps.setTexts[1].text, '94');

        // Switching font style drops text layers BEFORE dropping font + shadowFont refs
        rGpu.render(model, Object.assign({}, cfgGpu, { speedFontStyle: 'oem' }), 2250);
        assert.strictEqual(gpuOps.fonts.length, 4);
        assert.strictEqual(gpuOps.drops.length, 4);
        assert.strictEqual(gpuOps.drops[2], gpuOps.fonts[0].ref, 'Font asset must be dropped AFTER its text layers');
        assert.strictEqual(gpuOps.drops[3], gpuOps.fonts[1].ref, 'Shadow font asset must be dropped AFTER its text layers');

        // All 4 speedScale x 2 speedFontStyle presets MUST produce power-of-two w, 4-byte aligned w & h (prevents GL_R8 GL_UNPACK_ALIGNMENT=4 shearing!)
        let tAtlas = 2300;
        for (const sc of ['compact', 'standard', 'large', 'xlarge']) {
            for (const fsName of ['sport', 'oem']) {
                tAtlas += 100;
                rGpu.render(model, Object.assign({}, cfgGpu, { speedScale: sc, speedFontStyle: fsName }), tAtlas);
                for (const latestFont of gpuOps.fonts.slice(-2)) {
                    assert.strictEqual(latestFont.w & (latestFont.w - 1), 0, 'GPU R8 atlas w must be power-of-two for ' + sc + '/' + fsName + ', got ' + latestFont.w);
                    assert.strictEqual(latestFont.w % 4, 0, 'GPU R8 atlas w must be 4-byte aligned for ' + sc + '/' + fsName);
                    assert.strictEqual(latestFont.h % 4, 0, 'GPU R8 atlas h must be 4-byte aligned for ' + sc + '/' + fsName);
                    assert.strictEqual(latestFont.pixels.length, latestFont.w * latestFont.h, 'Atlas buffer length must equal w*h');
                }
            }
        }

        // Hiding speed hides both GPU text layers cleanly
        rGpu.render(model, Object.assign({}, cfgGpu, { clusterSpeedOverlay: 'off' }), tAtlas + 200);
        assert.strictEqual(rGpu.lastSummary.speedGpuText, false);
        assert(gpuOps.sets.some((s) => s.opts.visible === false));
        rGpu.close();

        // 4. SignalHub fires onSpeedChange when statusCarSpeed2 arrives (and skips identical values)
        const watchHandlers = {};
        const mockHub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8')),
            signals: {
                watch(iface, _inst, handlers) {
                    watchHandlers[iface] = handlers;
                    return Promise.resolve({ shutdown() {} });
                },
            },
        });
        const seen = [];
        mockHub.onSpeedChange = (val) => seen.push(val);
        mockHub.start();
        const spdCb = watchHandlers['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2;
        spdCb({ speedVehicleCentreOfGravity: 5120 }); // 5120 * 0.015625 = 80 km/h
        spdCb({ speedVehicleCentreOfGravity: 5120 }); // duplicate -> no fire
        spdCb({ speedVehicleCentreOfGravity: 5248 }); // 82 km/h
        assert.deepStrictEqual(seen, [80, 82]);
        mockHub.stop();
    });

    /* 34. Walkthrough Polish: Clean Defaults, 3-Tier (38/35/32) BC Title, Trip Avg, Phone Call Yield & contend:false */
    await test('Walkthrough polish: off defaults, 3-tier 38/35/32 BC title, Trip Avg, phone call yield & contend=false', () => {
        const { decodeCallState } = require(path.join(APP_DIR, 'signals'));
        const { paginateTitle } = require(path.join(APP_DIR, 'media_tracker'));
        const { Canvas } = require(path.join(KIT_RT, 'canvas'));
        const { EfficiencyTracker } = require(path.join(APP_DIR, 'efficiency'));
        const { EventEmitter } = require('events');

        // 1. Clean minimal defaults: belowSpeedLine1/2 & hudLine1/2/3 default to 'off', hud_main hidden, gear_badge still active
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const settingDefault = (k) => appSpec.settings.find((x) => x.key === k).default;
        assert.strictEqual(settingDefault('belowSpeedLine1'), 'off');
        assert.strictEqual(settingDefault('belowSpeedLine2'), 'off');
        assert.strictEqual(settingDefault('hudLine1'), 'off');
        assert.strictEqual(settingDefault('hudLine2'), 'off');
        assert.strictEqual(settingDefault('hudLine3'), 'off');
        assert.strictEqual(settingDefault('gearDisplay'), 'off');

        const createdLayers = [];
        class ContendCheckCR extends EventEmitter {
            constructor() { super(); this._n = 1; }
            connect() { this.emit('connect', { protocol: 3, targets: ['panel', 'hud', 'map'], host: ['map'] }); }
            close() {}
            image(o) { createdLayers.push(o); return this._n++; }
            pixels() { return true; }
            set() {}
            drop() {}
            host() {}
            unhost() {}
        }
        const rClean = new OverlayRenderer({ ClusterRender: ContendCheckCR, allowPanel: true });
        rClean.connect();
        const baseModel = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'ice_drive', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: 8.2, tripAvgFuelL100: 7.4, isDfco: false },
            telemetry: {
                speedKmh: 65, rpm: 2100, stage: 'D', program: 'D', gear: 5,
                oilTempC: 92, coolantTempC: 90, gearboxOilC: 78, v12: 14.1, soc12: 88,
                frangeKm: 420, tripDistKm: 18.5, bcFuelLPer100km: 7.6,
                media: { active: true, playing: true, title: 'A Very Long Chinese And English Song Title That Must Stay 42px', artist: 'Artist', elapsedSec: 30, totalSec: 210, remainSec: 180, frac: 0.14, trackSinceMs: 1000, bcStep: 1 },
                callState: 0, callActive: false, callRinging: false, callEndedAt: 0, callHoldActive: false,
            },
        };
        rClean.render(baseModel, { enabled: true }, 5000);
        assert.strictEqual(rClean.lastSummary.belowSpeedLine1, 'off');
        assert.strictEqual(rClean.lastSummary.belowSpeedLine2, 'off');
        assert.strictEqual(rClean.lastSummary.hudLine1, 'off');
        assert.strictEqual(rClean.lastSummary.hudLine2, 'off');
        assert.strictEqual(rClean.lastSummary.hudLine3, 'off');
        assert.strictEqual(rClean.lastSummary.showHudMain, false, 'hud_main must stay hidden when all 3 HUD lines are off and no alert');
        assert(!rClean.layers.hud_main || !rClean.layers.hud_main.visible);
        assert.strictEqual(rClean.layers.gear_badge.visible, true, 'D5 gear_badge must remain visible even when below-speed lines are off');
        assert(createdLayers.length > 0 && createdLayers.every((l) => l.contend === false), 'All overlay layers must default to contend:false so stock Phone Menu is never evicted');

        // 2. BC Media title uses 3-tier sizing [38, 35, 32] (short -> 38px, long -> 32px)
        const cv = new Canvas(440, 520);
        const shortT = paginateTitle(cv, 'Short', 392, [38, 35, 32], 32, 0);
        const longT = paginateTitle(cv, 'A Very Long Song Title That Steps Down Smoothly To 32px', 392, [38, 35, 32], 32, 0);
        assert.strictEqual(shortT.size, 38);
        assert.strictEqual(longT.size, 32);

        // 3. EfficiencyTracker tripAvgFuelL100 integration & separate BC Fuel page (no IAT dependency)
        const et = new EfficiencyTracker();
        for (let i = 0; i <= 10; i++) {
            et.update({ speedKmh: 72, rpm: 2000, engineOn: true, dmeFuelLh: 5.76 }, 10000 + i * 1000);
        }
        const effSnap = et.update({ speedKmh: 72, rpm: 2000, engineOn: true, dmeFuelLh: 5.76 }, 21000);
        assert(typeof effSnap.tripAvgFuelL100 === 'number' && Math.abs(effSnap.tripAvgFuelL100 - 8.0) < 0.2, 'Expected ~8.0 L/100km tripAvgFuelL100, got ' + effSnap.tripAvgFuelL100);

        rClean.render(baseModel, { enabled: true, widgetMedia: false, widgetTrip: true }, 5200);
        assert.strictEqual(rClean.lastSummary.rightWidgetPage, 'fuel');
        assert(rClean.lastRightWidgetKey.indexOf('|76|') >= 0, 'Fuel rwKey must track bcFuelLPer100km (7.6 -> 76)');

        // 4. Phone call state decoding + SignalHub subscription + full-call panel yield & ringing HUD yield
        assert.strictEqual(decodeCallState(0), 0);
        assert.strictEqual(decodeCallState(1), 1);
        assert.strictEqual(decodeCallState(2), 2);
        assert.strictEqual(decodeCallState(3), 3);
        assert.strictEqual(decodeCallState(4), 4);
        assert.strictEqual(decodeCallState('INCOMING'), 1);
        assert.strictEqual(decodeCallState('ACTIVE'), 2);
        assert.strictEqual(decodeCallState('DIALING'), 3);
        assert.strictEqual(decodeCallState('HELD'), 4);
        assert.strictEqual(decodeCallState('DISCONNECTED'), 0);
        assert.strictEqual(decodeCallState({ aggregatedCallState: 2 }), 2);

        const watchMap = {};
        const callHub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: appSpec,
            signals: {
                watch(iface, _inst, handlers) {
                    watchMap[iface] = handlers;
                    return Promise.resolve({ shutdown() {} });
                },
            },
        });
        const callTransitions = [];
        callHub.onCallStateChange = (st, prev) => callTransitions.push([prev, st]);
        callHub.start();
        const callCb = watchMap['de.bmw.infotainment.connectivity.telephony.ConnectivityAggregator'].aggregatedCallState;
        assert(typeof callCb === 'function', 'SignalHub must watch ConnectivityAggregator.aggregatedCallState');
        callCb(1); // INCOMING
        const snapRing = callHub.snapshot(Date.now());
        assert.strictEqual(snapRing.callState, 1);
        assert.strictEqual(snapRing.callActive, true);
        assert.strictEqual(snapRing.callRinging, true);
        assert.strictEqual(snapRing.callHoldActive, true);

        callCb(2); // ACTIVE
        const snapAct = callHub.snapshot(Date.now());
        assert.strictEqual(snapAct.callActive, true);
        assert.strictEqual(snapAct.callRinging, false);
        assert.strictEqual(snapAct.callHoldActive, true);

        callCb(0); // DISCONNECTED -> 2s grace hold
        const tHangup = callHub.callEndedAt;
        assert.strictEqual(callHub.snapshot(tHangup + 500).callHoldActive, true, 'Must hold panel yield for 2s after hangup');
        assert.strictEqual(callHub.snapshot(tHangup + 2500).callHoldActive, false, 'Must restore panel after 2s hangup grace');
        assert.deepStrictEqual(callTransitions, [[0, 1], [1, 2], [2, 0]]);
        callHub.stop();

        // Renderer behavior during ringing (yields panel + HUD) vs active call (yields panel, keeps HUD)
        const hudOnCfg = { enabled: true, hudLine1: 'efficiency_gear' };
        const ringModel = Object.assign({}, baseModel, {
            telemetry: Object.assign({}, baseModel.telemetry, { callState: 1, callActive: true, callRinging: true, callHoldActive: true }),
        });
        rClean.render(ringModel, hudOnCfg, 6000);
        assert.strictEqual(rClean.lastSummary.phoneCallYield, true);
        assert.strictEqual(rClean.lastSummary.panelAllowed, false, 'Incoming call must yield panel 0x203 to BMW Call Card');
        assert.strictEqual(rClean.lastSummary.hudYieldedToNav, true, 'Incoming/dialing call must yield HUD 0x323');
        assert.strictEqual(rClean.lastSummary.hudYieldReason, 'phone_call');

        const activeCallModel = Object.assign({}, baseModel, {
            telemetry: Object.assign({}, baseModel.telemetry, { callState: 2, callActive: true, callRinging: false, callHoldActive: true }),
        });
        rClean.render(activeCallModel, hudOnCfg, 7000);
        assert.strictEqual(rClean.lastSummary.phoneCallYield, true);
        assert.strictEqual(rClean.lastSummary.panelAllowed, false, 'Active call must keep panel 0x203 yielded so Call Card stays visible instead of BC Music');
        assert.strictEqual(rClean.lastSummary.hudYieldedToNav, false, 'Active call allows HUD telemetry back');
        rClean.close();
    });

    /* 35. v0.9.23 Regression Suite: Zoom, Native 0x100 Nav, i18n, Marquee, BC Shadows, Gearbox UDS, BT/USB Media, Disconnected FullView Speed */
    await test('v0.9.23 regressions: native zoom, 0x100 turn/ETA, multi-lang RHMI, marquee, BC shadows, EGS polling, BT/USB media, CarPlay speed guard', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v0923-reg-'));
        const zoomFile = path.join(tmpDir, 'native-zoom');
        const wazeFile = path.join(tmpDir, 'waze-status.json');
        const crFile = path.join(tmpDir, 'cr-status.txt');
        fs.writeFileSync(crFile, '');
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'idle', target: 'panel', reason: "Waiting for the phone's map" }));

        const modelBase = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, alert: null },
            efficiency: { fuelLPer100km: 7.4, tripAvgFuelL100: 7.9 },
            telemetry: {
                speedKmh: 68, rpm: 1950, stage: 'D', program: 'D', gear: 5,
                oilTempC: 92, coolantTempC: 90, gearboxOilC: 76, tripDistKm: 24.5, frangeKm: 420,
                v12: 14.2, soc12: 88, navRouteActive: true,
                hudNav: {
                    routeActive: true,
                    turnDistMeters: 180,
                    show: { arrow: 'right', dist: '180', unit: 'm', road: 'Main St', src: 'carplay' },
                    eta: { text: '19:45', remainSec: 900, remainMeters: 11200 },
                },
            },
        };

        // 1. Disconnected CarPlay FullView speed guard (Item 9) & nativeMapZoom writer (Item 1)
        class GuardCR extends EventEmitter {
            constructor() { super(); this._n = 1; this.targets = 'map:1088x480,panel:1920x720'; this.hostMask = true; this.hostLayers = true; this.texts = false; this.created = []; }
            connect() { this.emit('ready'); }
            close() {}
            image(opts) { const ref = this._n++; this.created.push(Object.assign({ ref }, opts)); return ref; }
            pixels() { return true; }
            set() {}
            host() {}
            unhost() {}
        }
        const rGuard = new OverlayRenderer({ ClusterRender: GuardCR, allowPanel: true, wazeStatusPath: wazeFile, crStatusPath: crFile, nativeZoomPath: zoomFile });
        rGuard.connect();
        rGuard.cr.emit('host', 'map', { into: 'panel' });
        rGuard.cr.emit('hosting', 'map', { state: 'live' });
        rGuard.render(modelBase, { enabled: true, mapHostMode: 'fullview_dials', nativeMapZoom: '120' }, 1000);
        assert.strictEqual(rGuard.lastSummary.showClusterSpeed, false, 'FullView auto speed MUST stay hidden when CarPlay is not connected (wazeStatus=idle)');
        assert.strictEqual(fs.readFileSync(zoomFile, 'utf8').trim(), '120', 'nativeMapZoom setting must write atomically to nativeZoomPath');

        // Once CarPlay stream is actually showing, FullView auto speed enables cleanly
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'showing', target: 'panel' }));
        rGuard.render(modelBase, { enabled: true, mapHostMode: 'fullview_dials', nativeMapZoom: '100' }, 1600);
        assert.strictEqual(rGuard.lastSummary.showClusterSpeed, true, 'FullView auto speed must show once waze-on-cluster is actively showing');
        assert.strictEqual(fs.readFileSync(zoomFile, 'utf8').trim(), '100', 'nativeMapZoom update to 1.0x must write 100');

        // 2. Pure Native mode (0x100) Turn Card & ETA Pill with toggles and position nudges (Item 2)
        rGuard.render(modelBase, {
            enabled: true, mapHostMode: 'native', clusterTurnCard: true, clusterEtaPill: true,
            turnCardNudgeX: 40, turnCardNudgeY: 20, etaPillNudgeX: -30, etaPillNudgeY: -25,
        }, 2200);
        assert.strictEqual(rGuard.lastSummary.panelAllowed, false, 'Pure Native mode releases panel 0x203');
        assert.strictEqual(rGuard.lastSummary.showNativeMapTurnCard, true, 'Pure Native mode renders turn card on 0x100');
        assert.strictEqual(rGuard.lastSummary.showNativeMapEtaPill, true, 'Pure Native mode renders ETA pill on 0x100');
        assert.strictEqual(rGuard.layers.map_turn_card.target, 'map');
        assert.strictEqual(rGuard.layers.map_turn_card.visible, true);
        assert.strictEqual(rGuard.layers.map_eta_pill.target, 'map');
        assert.strictEqual(rGuard.layers.map_eta_pill.visible, true);
        const mtcCreated = rGuard.cr.created.find((c) => c.target === 'map' && c.z === 22);
        const mepCreated = rGuard.cr.created.find((c) => c.target === 'map' && c.z === 21);
        assert(mtcCreated && mtcCreated.contend === false, 'map_turn_card must use contend: false');
        assert(mepCreated && mepCreated.contend === false, 'map_eta_pill must use contend: false');
        assert(rGuard.layers.map_turn_card.rect.x > 354, 'turnCardNudgeX must shift map_turn_card right');
        assert(rGuard.layers.map_turn_card.rect.y > 12, 'turnCardNudgeY must shift map_turn_card down');
        assert(rGuard.layers.map_eta_pill.rect.x < 364, 'etaPillNudgeX must shift map_eta_pill left');
        assert(rGuard.layers.map_eta_pill.rect.y < 422, 'etaPillNudgeY must shift map_eta_pill up');

        // Toggling turn card & ETA off in Pure Native mode hides both 0x100 layers
        rGuard.render(modelBase, { enabled: true, mapHostMode: 'native', clusterTurnCard: false, clusterEtaPill: false }, 2800);
        assert.strictEqual(rGuard.lastSummary.showNativeMapTurnCard, false);
        assert.strictEqual(rGuard.lastSummary.showNativeMapEtaPill, false);
        assert.strictEqual(rGuard.layers.map_turn_card.visible, false);
        assert.strictEqual(rGuard.layers.map_eta_pill.visible, false);
        rGuard.close();

        // 3. Multi-language RHMI bundle & runtime i18n auto-follow (Item 4)
        const i18nMod = require(path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'runtime', 'i18n'));
        assert.strictEqual(i18nMod.normalizeLanguage('en_US.UTF-8'), 'en');
        assert.strictEqual(i18nMod.normalizeLanguage('de_DE'), 'en');
        assert.strictEqual(i18nMod.normalizeLanguage('zh_CN'), 'zh-CN');
        assert.strictEqual(i18nMod.normalizeLanguage('zh_TW'), 'zh-TW');
        assert.strictEqual(i18nMod.normalizeLanguage('pl-PL'), 'pl');
        assert.strictEqual(i18nMod.normalizeLanguage('polish'), 'pl');
        assert.strictEqual(i18nMod.setLanguage('pl'), 'pl');
        assert.strictEqual(i18nMod.t('EFFICIENCY'), 'SPALANIE');
        assert.strictEqual(i18nMod.tm('Display language'), 'Język tekstów kokpitu');
        assert.strictEqual(i18nMod.setLanguage('auto'), 'en', 'legacy Auto preference should fall back to English');
        i18nMod.setSystemLanguage('zh_CN');
        assert.strictEqual(i18nMod.setLanguage('auto'), 'zh-CN');
        i18nMod.setSystemLanguage('en_GB');
        assert.strictEqual(i18nMod.setLanguage('auto'), 'en');
        i18nMod.setSystemLanguage(null);
        i18nMod.setLanguage('en');

        const distAppDir = path.join(ROOT, 'dist', 'id7_cockpit_plus');
        if (fs.existsSync(path.join(distAppDir, 'rhmiData', 'strings', 'en_US.json'))) {
            const enStr = JSON.parse(fs.readFileSync(path.join(distAppDir, 'rhmiData', 'strings', 'en_US.json'), 'utf8'));
            const deStr = JSON.parse(fs.readFileSync(path.join(distAppDir, 'rhmiData', 'strings', 'de_DE.json'), 'utf8'));
            const cnStr = JSON.parse(fs.readFileSync(path.join(distAppDir, 'rhmiData', 'strings', 'zh_CN.json'), 'utf8'));
            const twStr = JSON.parse(fs.readFileSync(path.join(distAppDir, 'rhmiData', 'strings', 'zh_TW.json'), 'utf8'));
            assert.strictEqual(enStr.SID_APP_LANG_DETECT, 'en');
            assert.strictEqual(deStr.SID_APP_LANG_DETECT, 'en');
            assert.strictEqual(cnStr.SID_APP_LANG_DETECT, 'zh-CN');
            assert.strictEqual(twStr.SID_APP_LANG_DETECT, 'zh-TW');
            assert.strictEqual(enStr.SID_ID7_COCKPIT_PLUS_CLUSTER_TITLE, 'Zestaw wskaźników', 'menu title must be Polish in English HMI locale');
            assert.strictEqual(deStr.SID_ID7_COCKPIT_PLUS_CLUSTER_TITLE, 'Zestaw wskaźników', 'menu title must remain Polish in other HMI locales');
            assert.strictEqual(cnStr.SID_ID7_COCKPIT_PLUS_CLUSTER_TITLE, 'Zestaw wskaźników', 'Chinese HMI locale must not change the app menu language');
            assert(fs.existsSync(path.join(distAppDir, 'source', 'javascript', 'kit', 'rhmi-strings.json')), 'rhmi-strings.json must be emitted for runtime submenu switching');
            const rtSpec = JSON.parse(fs.readFileSync(path.join(distAppDir, 'source', 'javascript', 'kit', 'app-spec.json'), 'utf8'));
            const wmSetting = rtSpec.settings.find((x) => x.key === 'widgetMedia');
            assert.strictEqual(wmSetting.label, 'Prawy widżet: multimedia', 'runtime setting labels must be Polish');
        }

        // 4. Smooth Lyrics Marquee + titleSinceMs reset on lyric change (Item 5)
        const { computeTitleMarquee } = require(path.join(APP_DIR, 'media_tracker'));
        const { Canvas } = require(path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'runtime', 'canvas'));
        const mqCv = new Canvas(420, 60);
        const shortMq = computeTitleMarquee(mqCv, 'Midnight City', 392, [38, 35, 32], 32, 2000);
        assert.strictEqual(shortMq.scrolling, false);
        assert.strictEqual(shortMq.offsetPx, 0);
        const longLyric = 'When the streetlights shimmer across the midnight boulevard we keep driving forward together';
        const mq0 = computeTitleMarquee(mqCv, longLyric, 392, [38, 35, 32], 32, 0);
        const mqHold = computeTitleMarquee(mqCv, longLyric, 392, [38, 35, 32], 32, 1300);
        const mqMid = computeTitleMarquee(mqCv, longLyric, 392, [38, 35, 32], 32, 1800);
        assert.strictEqual(mq0.scrolling, true);
        assert.strictEqual(mq0.offsetPx, 0, 'Marquee must start at left edge (0px)');
        assert.strictEqual(mqHold.rawOffsetPx, 0, 'Marquee must pause smoothly at start edge');
        assert(mqMid.offsetPx > 0 && mqMid.offsetPx <= mq0.overflow, 'Marquee must advance smoothly right');

        // Very long song title must glide slowly (<= 32 px/s cruise), advance <= 1.2 px per 33 ms frame,
        // and renderMediaFast must update smoothly via subpixel cache without corrupting cover pixels.
        const veryLongTitle = 'Symphony No. 9 in D Minor Op. 125 IV. Presto - Allegro Assai Extended Remastered Collector Edition Version 2026';
        const v0 = computeTitleMarquee(mqCv, veryLongTitle, 392, [38, 35, 32], 32, 0);
        assert(v0.overflow > 500, 'Very long title must exceed 500px overflow, got ' + v0.overflow);
        let maxStepPx = 0;
        let prevRaw = 0;
        for (let ms = 1400; ms <= 18000; ms += 33) {
            const cur = computeTitleMarquee(mqCv, veryLongTitle, 392, [38, 35, 32], 32, ms);
            const delta = Math.abs(cur.rawOffsetPx - prevRaw);
            if (delta > maxStepPx) maxStepPx = delta;
            prevRaw = cur.rawOffsetPx;
        }
        assert(maxStepPx > 0.4 && maxStepPx <= 1.1, '33ms step on long title must stay <= 1.1px (~27px/s max), got ' + maxStepPx.toFixed(3));
        const mqSlowCheck = computeTitleMarquee(mqCv, veryLongTitle, 392, [38, 35, 32], 32, 11400);
        assert(mqSlowCheck.rawOffsetPx > 150 && mqSlowCheck.rawOffsetPx < 320,
            'At 10s of scroll, offset must stay slow & readable (~240px), got ' + mqSlowCheck.rawOffsetPx);
        {
            const rMq = new OverlayRenderer({ allowPanel: true, wazeStatusPath: wazeFile, nativeZoomPath: zoomFile });
            const cfgMq = Object.assign({}, modelBase.settings || {}, { enabled: true, mapHostMode: 'fullview_dials', widgetMedia: true, mediaBackdrop: false });
            const mqSnap = (nowAt) => ({
                active: true, playing: true, source: 'Spotify', title: veryLongTitle, artist: 'Beethoven',
                elapsedSec: 10, totalSec: 300, remainSec: 290, frac: 10 / 300,
                cover: null, coverRev: 0, trackSinceMs: 1000, titleSinceMs: 1000, page: 'media',
            });
            rMq.render({
                telemetry: { speedKmh: 0, rpm: 0, stage: 'P', gear: 'P', media: mqSnap(1000), rightWidgetPage: 'media' },
                units: unitsMod.METRIC_PRESET, profile: modelBase.profile, efficiency: {},
            }, cfgMq, 1000);
            assert.strictEqual(rMq.renderMediaFast(mqSnap(3000), cfgMq, 3000), true, 'renderMediaFast must paint 33ms marquee progression');
            assert.strictEqual(rMq.renderMediaFast(mqSnap(3033), cfgMq, 3033), true, 'renderMediaFast must advance half-pixel step at +33ms');
            const titleAreaNonZero = (() => {
                const cv = rMq.layers.right_widget.cv;
                let cnt = 0;
                for (let y = 296; y < 352; y++) for (let x = 20; x < 420; x++) if (cv.d[(y * cv.w + x) * 4 + 3] > 200) cnt++;
                return cnt;
            })();
            assert(titleAreaNonZero > 500, 'Marquee subpixel blit must paint crisp title pixels');
            rMq.close();
        }

        // 5. BT/USB playback: stale CarPlayMedia PAUSED must not pause advancing BT/USB; lyrics preserved; cover refetch on 1st track (Item 8)
        const mt = new MediaTracker();
        let coverQueries = 0;
        mt._hmiSub = { proxy: { getValue: (k) => { if (k === 'coverArt') coverQueries++; return Promise.resolve(null); } } };
        mt.feedMediaPlayerState('PAUSED', 1000);
        mt.feedHmiMainMenuMetadata({ firstLineText: 'Artist Name', secondLineText: 'Album Name', thirdLineText: 'Static Album Tag' });
        mt.feedHmiMetadata({ firstLineText: 'First Lyric Line Over Bluetooth', firstLineType: 0, secondLineText: 'Artist Name', secondLineType: 1, trackId: 42 }, 1500);
        mt.feedHmiProgress({ elapsed: 10, total: 240, hasProgress: true }, 2000);
        mt.feedHmiProgress({ elapsed: 12, total: 240, hasProgress: true }, 4000);
        mt.feedMediaPlayerState('PAUSED', 4200); // stale CarPlayMedia pause must NOT override active BT/USB!
        const btSnap1 = mt.snapshot(4300, false);
        assert.strictEqual(btSnap1.playing, true, 'Advancing BT/USB progress must stay playing=true despite stale CarPlayMedia PAUSED');
        assert.strictEqual(btSnap1.title, 'First Lyric Line Over Bluetooth', 'BT/USB UNDEFINED-type lyrics must not be overwritten by hmiMainThird');
        const ts1 = btSnap1.titleSinceMs;
        // Next lyric line within same trackId resets titleSinceMs so marquee starts from left!
        mt.feedHmiMetadata({ firstLineText: 'Second Lyric Line Over Bluetooth', firstLineType: 0, secondLineText: 'Artist Name', secondLineType: 1, trackId: 42 }, 7000);
        const btSnap2 = mt.snapshot(7100, false);
        assert.strictEqual(btSnap2.title, 'Second Lyric Line Over Bluetooth');
        assert(btSnap2.titleSinceMs > ts1, 'titleSinceMs must reset on every lyric change within the same track');
        assert(mt._coverRefetchTimer && mt._coverRefetchTimer2, 'First BT/USB track must arm 2-stage cover refetch timers');
        mt.stop();

        // 6. Gearbox oil temp: DA12 fallback DID + BasicDataSet raw-48 fallback without overriding fresh EGS (Item 7)
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const egsDids = appSpec.config && appSpec.config.dids && appSpec.config.dids.egs && appSpec.config.dids.egs.gearboxOil;
        assert(Array.isArray(egsDids) && egsDids.some((d) => d.did === '6000') && egsDids.some((d) => d.did === 'DA12'), 'app.json must include both 6000 and DA12 EGS DIDs');
        const gbxWatch = {};
        const gbxHub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: appSpec,
            settings: { get: (k) => (k === 'demo' ? 'off' : undefined) },
            signals: {
                watch(iface, _inst, handlers) { gbxWatch[iface] = handlers; return Promise.resolve({ shutdown() {} }); },
            },
        });
        gbxHub.start();
        const bdsCb = gbxWatch['de.bmw.infrastructure.analytics.BasicDataSet'].basicDataSet;
        bdsCb({ valueTemperatureTransmissionOil: 118 }); // 118 - 48 = 70 C
        assert.strictEqual(gbxHub.snapshot(Date.now()).gearboxOilC, 70, 'BasicDataSet raw 118 must decode to 70C (raw - 48)');
        gbxHub.live.gearboxOilEgsC = 84;
        gbxHub.live.gearboxOilEgsT = Date.now();
        bdsCb({ valueTemperatureTransmissionOil: 120 }); // 72 C stale BasicDataSet must NOT override fresh EGS 84 C
        assert.strictEqual(gbxHub.snapshot(Date.now()).gearboxOilC, 84, 'Fresh EGS UDS temp must take priority over BasicDataSet');
        gbxHub.stop();

        // 7. BC card shadow uniformity check (Item 6): _paintRightTrip renders cleanly with lighter uniform shadows
        const tripCv = new Canvas(536, 520);
        const rSh = new OverlayRenderer({ allowPanel: true, wazeStatusPath: wazeFile, nativeZoomPath: zoomFile });
        rSh._paintRightTrip(tripCv, modelBase.telemetry, { value: '7.4', unit: 'L/100' }, modelBase.profile, unitsMod.METRIC_PRESET, modelBase.efficiency);
        let nonZeroPx = 0;
        for (let i = 3; i < tripCv.d.length; i += 4) if (tripCv.d[i] > 0) nonZeroPx++;
        assert(nonZeroPx > 1000, 'BC trip card must render visible text with uniform lighter shadow');
        rSh.close();

        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 36. v0.9.24 Cover Art Stability Regressions */
    await test('v0.9.24 cover art stability: poll immunity, timer cancel, same-track protection, inline-over-uri, strict chunking', () => {
        const iconPng = fs.readFileSync(path.join(APP_DIR, 'icon.png'));

        // 1. Transition { totalSize: 0 } followed by valid cover cancels _hmiEmptyRefetchTimer & never clears cover after +6s
        const mt1 = new MediaTracker();
        mt1.feedHmiMetadata({ firstLineText: 'Song 1', firstLineType: 3, secondLineText: 'Artist 1', secondLineType: 1, trackId: 1 }, Date.now());
        mt1.feedHmiCoverArt({ totalSize: 0, coverArt: [] }, true, false);
        assert(mt1._hmiEmptyRefetchTimer, 'Empty transition cover should arm _hmiEmptyRefetchTimer while pending');
        assert(mt1._coverClearAt > 0, 'Empty transition cover should arm 5s grace clear while pending');
        assert.strictEqual(mt1.feedHmiCoverArt({ coverArtId: 1, totalSize: iconPng.length, offset: 0, coverArt: iconPng }, true, false), true);
        assert.strictEqual(mt1._hmiEmptyRefetchTimer, null, 'Valid cover arrival must cancel _hmiEmptyRefetchTimer');
        assert.strictEqual(mt1._coverClearAt, 0, 'Valid cover arrival must clear _coverClearAt');
        assert.strictEqual(mt1._coverPending, false, 'Valid cover arrival must mark _coverPending=false');
        const snap1 = mt1.snapshot(Date.now() + 6000, false);
        assert(snap1.cover && snap1.cover.d, 'Cover must remain present past 5s window after valid arrival');
        mt1.stop();

        // 2. Cover arrives BEFORE playerMetadata and CarPlayMedia arrives after; poll { totalSize: 0 } never clears cover or _chunkState
        const mt2 = new MediaTracker();
        assert.strictEqual(mt2.feedHmiCoverArt({ coverArtId: 2, totalSize: iconPng.length, offset: 0, coverArt: iconPng }, true, false), true);
        mt2.feedHmiMetadata({ firstLineText: 'Song 2', firstLineType: 3, secondLineText: 'Artist 2', secondLineType: 1, trackId: 2 }, Date.now());
        mt2.feedMediaPlayerMetadata([{ key: 'TITLE', value: 'Song 2' }, { key: 'ARTIST', value: 'Artist 2' }], Date.now());
        assert.strictEqual(mt2._coverPending, false, 'Cover received just before metadata must keep _coverPending=false');
        const half = Math.floor(iconPng.length / 2);
        assert.strictEqual(mt2.feedHmiCoverArt({ coverArtId: 99, totalSize: iconPng.length, offset: 0, coverArt: iconPng.slice(0, half) }, true, false), false);
        assert(mt2._chunkState, 'Chunk 0 should start multi-chunk state');
        assert.strictEqual(mt2.feedHmiCoverArt({ totalSize: 0, coverArt: [] }, false, true), false, 'Poll empty response must return false');
        assert.strictEqual(mt2._coverClearAt, 0, 'fromPoll=true empty response must NEVER arm _coverClearAt');
        assert(mt2._chunkState, 'fromPoll=true empty response must NEVER abort active _chunkState');
        assert.strictEqual(mt2.snapshot(Date.now() + 6000, false).cover.id, mt2.cover.id, 'Poll empty response must NEVER clear cover');
        mt2.stop();

        // 3. Mid-song stray { totalSize: 0 } broadcast on same track after cover is shown must NOT wipe cover
        const mt3 = new MediaTracker();
        mt3.feedHmiMetadata({ firstLineText: 'Song 3', firstLineType: 3, secondLineText: 'Artist 3', secondLineType: 1, trackId: 3 }, Date.now());
        assert.strictEqual(mt3.feedHmiCoverArt({ coverArtId: 3, totalSize: iconPng.length, offset: 0, coverArt: iconPng }, true, false), true);
        mt3.feedHmiCoverArt({ totalSize: 0, coverArt: [] }, true, false);
        assert.strictEqual(mt3._coverClearAt, 0, 'Mid-song stray totalSize:0 broadcast must NOT arm _coverClearAt');
        assert(mt3.snapshot(Date.now() + 6000, false).cover, 'Cover must remain intact on mid-song stray totalSize:0');
        mt3.stop();

        // 4a. Track A (with cover) -> Track B (no cover): meta -> empty clears stale Cover A after 5s
        const mt4a = new MediaTracker();
        mt4a.feedHmiMetadata({ firstLineText: 'Track A', firstLineType: 3, secondLineText: 'Artist A', secondLineType: 1, trackId: 10 }, Date.now());
        assert.strictEqual(mt4a.feedHmiCoverArt({ coverArtId: 10, totalSize: iconPng.length, offset: 0, coverArt: iconPng }, true, false), true);
        mt4a._coverUpdatedAt = Date.now() - 3000;
        mt4a._lastTrackChangeAt = Date.now() - 3000;
        mt4a.feedHmiMetadata({ firstLineText: 'Track B', firstLineType: 3, secondLineText: 'Artist B', secondLineType: 1, trackId: 11 }, Date.now());
        assert.strictEqual(mt4a._coverPending, true, 'Switching to new track after >1.2s must set _coverPending=true');
        mt4a.feedHmiCoverArt({ totalSize: 0, coverArt: [] }, true, false);
        assert(mt4a._coverClearAt > 0, 'New track without cover must arm 5s clear on empty broadcast');
        assert.strictEqual(mt4a.snapshot(Date.now() + 6000, false).cover, null, 'Stale Cover A must clear after 5s grace on Track B');
        mt4a.stop();

        // 4b. Track A (with cover) -> Track B (no cover): empty -> meta clears stale Cover A after 5s
        const mt4b = new MediaTracker();
        mt4b.feedHmiMetadata({ firstLineText: 'Track A', firstLineType: 3, secondLineText: 'Artist A', secondLineType: 1, trackId: 20 }, Date.now());
        assert.strictEqual(mt4b.feedHmiCoverArt({ coverArtId: 20, totalSize: iconPng.length, offset: 0, coverArt: iconPng }, true, false), true);
        mt4b._coverUpdatedAt = Date.now() - 3000;
        mt4b._lastTrackChangeAt = Date.now() - 3000;
        mt4b.feedHmiCoverArt({ totalSize: 0, coverArt: [] }, true, false);
        assert.strictEqual(mt4b._coverClearAt, 0, 'Empty before metadata must not clear Track A before switch');
        mt4b.feedHmiMetadata({ firstLineText: 'Track B', firstLineType: 3, secondLineText: 'Artist B', secondLineType: 1, trackId: 21 }, Date.now());
        assert(mt4b._coverClearAt > 0, 'Track switch immediately after empty broadcast must arm 5s clear');
        assert.strictEqual(mt4b.snapshot(Date.now() + 6000, false).cover, null, 'Stale Cover A must clear after 5s grace (empty->meta order)');
        mt4b.stop();

        // 5. Inline coverArt bytes take priority over unreadable uri/filePath
        const mt5 = new MediaTracker();
        mt5.feedHmiMetadata({ firstLineText: 'Song 5', firstLineType: 3, secondLineText: 'Artist 5', secondLineType: 1, trackId: 5 }, Date.now());
        assert.strictEqual(mt5.feedHmiCoverArt({
            coverArtId: 5,
            uri: '/nonexistent/path/cover.png',
            totalSize: iconPng.length,
            offset: 0,
            coverArt: iconPng,
        }, true, false), true, 'Inline coverArt bytes must take priority over unreadable uri');
        assert(mt5.cover && mt5.cover.d, 'Inline cover must decode cleanly despite unreadable uri');
        mt5.stop();

        // 6. Orphaned trailing chunk (offset > 0 without chunk 0) and non-image garbage do not clobber cover or _decodeSeq
        const mt6 = new MediaTracker();
        mt6.feedHmiMetadata({ firstLineText: 'Song 6', firstLineType: 3, secondLineText: 'Artist 6', secondLineType: 1, trackId: 6 }, Date.now());
        assert.strictEqual(mt6.feedHmiCoverArt({ coverArtId: 6, totalSize: iconPng.length, offset: 0, coverArt: iconPng }, true, false), true);
        const seqBefore = mt6._decodeSeq;
        const coverIdBefore = mt6.cover.id;
        assert.strictEqual(mt6.feedHmiCoverArt({ coverArtId: 60, totalSize: iconPng.length, offset: 16, coverArt: iconPng.slice(16) }, true, false), false, 'Orphaned trailing chunk must be rejected');
        assert.strictEqual(mt6.feedHmiCoverArt({ coverArtId: 61, totalSize: 64, offset: 0, coverArt: Buffer.alloc(64, 0x00) }, true, false), false, 'Non-JPEG/PNG garbage buffer must be rejected');
        assert.strictEqual(mt6._decodeSeq, seqBefore, 'Rejected orphan/garbage packets must not bump _decodeSeq');
        assert.strictEqual(mt6.cover.id, coverIdBefore, 'Existing cover must remain intact after orphan/garbage packets');
        mt6.stop();
    });

    /* 37. Next-release UX improvements: odoFontSize, dynamic ResetLogic trip mode label, flicker-free BC switch */
    await test('odoFontSize scaling, ResetLogic dynamic trip labels, and flicker-free right_widget BC cycling', () => {
        const { normalizeResetOption, decodeResetLogicTripMode } = require(path.join(APP_DIR, 'signals'));
        const i18nMod = require(KIT_RT + '/i18n');
        const appJson = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const odoSetting = appJson.settings.find((s) => s.key === 'odoFontSize');
        assert(odoSetting && odoSetting.default === '1', 'odoFontSize setting must default to "1" (current 31px size)');
        const optionVals = odoSetting.options.map((o) => o[0]);
        assert(optionVals.includes('1.2') && optionVals.includes('1.4') && optionVals.includes('2.6'),
            'odoFontSize options must include +20%, +40%, and +160%');

        // A. odoFontSize scales top odometer band without colliding with TOTAL MILEAGE or divider line (y=218)
        function inkSpanY(cv, yStart, yEnd) {
            let minY = 999, maxY = -1, px = 0;
            for (let y = yStart; y < yEnd; y++) {
                for (let x = 0; x < cv.w; x++) {
                    if (cv.d[(y * cv.w + x) * 4 + 3] > 64) {
                        px++;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
                }
            }
            return { px, minY, maxY, h: maxY >= minY ? (maxY - minY + 1) : 0 };
        }

        const rOdo = new OverlayRenderer({ allowPanel: true });
        const odoModel = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: 8.2, isDfco: false },
            telemetry: {
                speedKmh: 65, rpm: 1900, stage: 'D', program: 'D', gear: 5, frictionG: 0,
                oilTempC: 92, coolantTempC: 90, odoKm: 285432, tripDistKm: 42.3, tripMinutes: 51,
                media: { active: false, bcStep: 0 },
            },
        };
        const heights = [];
        const scanTopByScale = { '1': 152, '1.2': 146, '1.4': 140, '2.6': 120 };
        for (const scaleKey of ['1', '1.2', '1.4', '2.6']) {
            rOdo.render(odoModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'simple', odoFontSize: scaleKey }, 4000);
            const span = inkSpanY(rOdo.layers.right_widget.cv, scanTopByScale[scaleKey], 217);
            heights.push(span.h);
            assert(span.px > 100 && span.maxY < 218, 'odoFontSize=' + scaleKey + ' digits must render cleanly above divider y=218 (got maxY=' + span.maxY + ')');
        }
        assert(heights[0] < heights[1] && heights[1] < heights[2] && heights[2] < heights[3],
            'odoFontSize scaling must increase odometer height monotonically: ' + JSON.stringify(heights));
        rOdo.close();

        // The OEM/Simple choice belongs to the fuel page; the trip page always keeps total mileage.
        const rFuelStyle = new OverlayRenderer({ allowPanel: true });
        const paintCalls = [];
        rFuelStyle._paintRightFuel = () => paintCalls.push('simple-fuel');
        rFuelStyle._paintRightTrip = () => paintCalls.push('oem-fuel');
        rFuelStyle._paintRightTripSimple = () => paintCalls.push('total-mileage');
        const styleModel = Object.assign({}, odoModel, {
            telemetry: Object.assign({}, odoModel.telemetry, { media: { active: false, bcStep: 1 } }),
        });
        rFuelStyle.render(styleModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'oem' }, 4300);
        assert.strictEqual(rFuelStyle.lastSummary.rightWidgetPage, 'fuel');
        assert.strictEqual(paintCalls[0], 'oem-fuel', 'OEM efficiency style must replace the average/instant fuel card');
        rFuelStyle.render(styleModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'simple' }, 4400);
        assert.strictEqual(paintCalls[1], 'simple-fuel', 'Simple style must keep the average/instant fuel card');
        styleModel.telemetry.media.bcStep = 0;
        rFuelStyle.render(styleModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'oem' }, 4500);
        assert.strictEqual(paintCalls[2], 'total-mileage', 'Changing fuel style must not replace the total mileage page');
        styleModel.telemetry.media.bcStep = 1;
        rFuelStyle.render(styleModel, { enabled: true, widgetMedia: false, widgetTrip: true }, 4600);
        assert.strictEqual(paintCalls[3], 'oem-fuel', 'OEM is the default fuel card style');
        const fuelStyleSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8')).settings.find((it) => it.key === 'efficiencyWidgetStyle');
        assert.strictEqual(fuelStyleSpec.default, 'oem');
        assert.strictEqual(fuelStyleSpec.reset, 2, 'reset stays at 2 so updating cars on Simple keep Simple while fresh installs start on OEM');
        rFuelStyle.close();
        // Verify real Settings semantics from kit/runtime/mgu.js:
        // fresh install -> 'oem', existing 0.9.32 install on 'simple' (reset=2) -> keeps 'simple'
        {
            const appSettingsSchema = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8')).settings;
            const tmpSetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-eff-style-'));
            try {
                const freshStore = openRealSettings(appSettingsSchema, tmpSetDir);
                assert.strictEqual(freshStore.get('efficiencyWidgetStyle'), 'oem', 'Fresh install must default efficiencyWidgetStyle to OEM');

                fs.writeFileSync(path.join(tmpSetDir, 'settings.json'), JSON.stringify({
                    efficiencyWidgetStyle: 'simple',
                    _reset_efficiencyWidgetStyle: 2,
                }), 'utf8');
                const upgSimple = openRealSettings(appSettingsSchema, tmpSetDir);
                assert.strictEqual(upgSimple.get('efficiencyWidgetStyle'), 'simple', 'Updating car on Simple (reset=2) must keep Simple');

                fs.writeFileSync(path.join(tmpSetDir, 'settings.json'), JSON.stringify({
                    efficiencyWidgetStyle: 'oem',
                    _reset_efficiencyWidgetStyle: 2,
                }), 'utf8');
                const upgOem = openRealSettings(appSettingsSchema, tmpSetDir);
                assert.strictEqual(upgOem.get('efficiencyWidgetStyle'), 'oem', 'Updating car on OEM (reset=2) must keep OEM');
            } finally {
                fs.rmSync(tmpSetDir, { recursive: true, force: true });
            }
        }
        // Simple card while the battery charges (OEM: COASTING + blue battery): blue CHARGING section + battery icon.
        const rSimple = new OverlayRenderer({ allowPanel: true });
        const paintSimple = (eff, hvKw) => {
            const cv = new Canvas(536, 520);
            const texts = [];
            const origText = cv.text.bind(cv);
            cv.text = (str, x, y, size, color, opts) => { texts.push({ str, y, size, color }); return origText(str, x, y, size, color, opts); };
            rSimple._paintRightFuel(cv, { bcFuelLPer100km: 6.8, hvKw }, unitsMod.METRIC_PRESET, eff, false, { vehicleType: 'phev', isEv: false });
            return { cv, texts };
        };
        const countCyanIcon = (cv) => {
            let n = 0;
            for (let y = 366; y < 386; y++) for (let x = 181; x < 207; x++) {
                const o = (y * 536 + x) * 4;
                if (cv.d[o] === 56 && cv.d[o + 1] === 199 && cv.d[o + 2] === 255 && cv.d[o + 3] > 0) n++;
            }
            return n;
        };
        const sNorm = paintSimple({ fuelInstLPer100km: 9.4, isDfco: false }, null);
        const sDfco = paintSimple({ fuelInstLPer100km: 0, isDfco: true }, null);
        const sHv = paintSimple({ fuelInstLPer100km: 5.1, isDfco: false }, -4.2);
        const label = (p, y) => p.texts.find((x) => x.y === y);
        assert.strictEqual(countCyanIcon(sNorm.cv), 0, 'no battery icon while burning fuel');
        assert.strictEqual(label(sNorm, 304).color, '#858b92');
        assert.strictEqual(label(sNorm, 350).color, '#f0f1f2');
        for (const p of [sDfco, sHv]) {
            assert.ok(countCyanIcon(p.cv) > 40, 'charging draws the blue OEM battery icon under the value');
            assert.strictEqual(label(p, 304).color, '#38c7ff', 'charging label is blue');
            assert.strictEqual(label(p, 350).color, '#38c7ff', 'charging value is blue');
            assert.notStrictEqual(label(p, 304).str, label(sNorm, 304).str, 'charging label replaces INSTANT FUEL');
        }
        assert.strictEqual(label(sDfco, 350).str, label(paintSimple({ fuelInstLPer100km: 0, isDfco: true }, null), 350).str);
        assert.ok(/^0\.0 /.test(label(sDfco, 350).str), 'value formatted as before (fuel cut: 0.0)');
        // Top section is 20% larger; the bottom one keeps its size.
        const avgLabel = sNorm.texts.find((x) => x.y < 200 && x.size < 24);
        const avgValue = label(sNorm, 226);
        assert.strictEqual(avgLabel.size, 21, 'AVG. FUEL label 16 -> 21 px (+30%)');
        assert.ok(avgValue.size >= 29 && avgValue.size <= 39 && avgValue.size > label(sNorm, 350).size, 'AVG. FUEL value larger than the instant one');
        assert.strictEqual(label(sNorm, 304).size, 16);
        rSimple.close();

        // B. ResetLogic3 / ResetLogic2 / ResetLogic decoding -> dynamic Trip subtitle in pl & en
        assert.strictEqual(normalizeResetOption('INDIVIDUAL'), 'individual');
        assert.strictEqual(normalizeResetOption('REFUEL'), 'refuel');
        assert.strictEqual(normalizeResetOption('CHARGE'), 'charge');
        assert.strictEqual(normalizeResetOption('STARTOFDRIVING'), 'start_of_driving');
        assert.strictEqual(normalizeResetOption('LONGTERM'), 'longterm');
        assert.strictEqual(decodeResetLogicTripMode({ activeResetLogic: 1 }), 'individual');
        assert.strictEqual(decodeResetLogicTripMode({ activeResetLogic: 2 }), 'refuel');
        assert.strictEqual(decodeResetLogicTripMode({ activeResetLogic: 4 }), 'start_of_driving');
        // Disambiguate when activeResetLogic=0 indexes into bcData3 vs enum, or when index vs enum disagree
        assert.strictEqual(decodeResetLogicTripMode({
            activeResetLogic: 0,
            bcData3: [{ resetOption: 'REFUEL' }, { resetOption: 'INDIVIDUAL' }],
        }), 'refuel');
        assert.strictEqual(decodeResetLogicTripMode({
            activeResetLogic: 2,
            bcData3: [
                { resetOption: 'STARTOFDRIVING', dateTimeTrip: { day: 0, hour: 0, minute: 20 } },
                { resetOption: 'REFUEL', dateTimeTrip: { day: 0, hour: 3, minute: 10 } },
                { resetOption: 'INDIVIDUAL', dateTimeTrip: { day: 0, hour: 5, minute: 45 } },
            ],
        }, { tripMinutes: 345 }), 'individual');

        const watchers = {};
        const rlHub = new SignalHub({
            log: { info: () => {}, warn: () => {}, error: () => {} },
            spec: { config: {} },
            signals: {
                watch: (iface, _inst, handlers) => { watchers[iface] = handlers; return null; },
            },
        }, { enableUds: false });
        rlHub.start();
        assert(watchers['de.bmw.infotainment.resetlogic.ResetLogic3'] && watchers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll);
        watchers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({ activeResetLogic: 1 });
        assert.strictEqual(rlHub.snapshot(Date.now()).tripMode, 'individual');
        watchers['de.bmw.infotainment.resetlogic.ResetLogic3'].bcDataAll({ activeResetLogic: 2 });
        assert.strictEqual(rlHub.snapshot(Date.now()).tripMode, 'refuel');
        // Lower-version fallback must not overwrite ResetLogic3 once 3 responded
        watchers['de.bmw.infotainment.resetlogic.ResetLogic'].bcDataAll({ activeResetLogic: 4 });
        assert.strictEqual(rlHub.snapshot(Date.now()).tripMode, 'refuel');
        rlHub.stop();

        i18nMod.setLanguage('pl');
        assert.strictEqual(i18nMod.t('INDIVIDUAL'), 'WYBRANY MOMENT');
        assert.strictEqual(i18nMod.t('SINCE REFUEL'), 'TANKOWANIE');
        assert.strictEqual(i18nMod.t('SINCE CHARGE'), 'OD ŁADOWANIA');
        assert.strictEqual(i18nMod.t('AVG. FUEL'), 'ŚR. SPALANIE');
        assert.strictEqual(i18nMod.t('INSTANT FUEL'), 'SPALANIE CHWILOWE');
        assert.strictEqual(i18nMod.t('GAS ENGINE'), 'CHWILOWE');
        assert.strictEqual(i18nMod.t('COASTING'), 'ŻEGLOWANIE');
        assert.strictEqual(i18nMod.t('HYBRID DRIVE'), 'NAPĘD HYBRYDOWY');
        assert.strictEqual(i18nMod.t('EV DRIVE'), 'JAZDA ELEKTRYCZNA');
        assert.strictEqual(i18nMod.t('EV REGEN'), 'REKUPERACJA');
        i18nMod.setLanguage('en');

        // Verify label region (y=236..260) visually updates when tripMode changes from start_of_driving -> individual -> refuel
        const rTripMode = new OverlayRenderer({ allowPanel: true });
        odoModel.telemetry.tripMode = 'start_of_driving';
        rTripMode.render(odoModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'simple' }, 5000);
        const bufStart = Buffer.from(rTripMode.layers.right_widget.cv.d);
        odoModel.telemetry.tripMode = 'individual';
        rTripMode.render(odoModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'simple' }, 5100);
        const bufInd = Buffer.from(rTripMode.layers.right_widget.cv.d);
        odoModel.telemetry.tripMode = 'refuel';
        rTripMode.render(odoModel, { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'simple' }, 5200);
        const bufRefuel = Buffer.from(rTripMode.layers.right_widget.cv.d);
        assert(!bufStart.equals(bufInd), 'Changing tripMode to individual must repaint subtitle');
        assert(!bufInd.equals(bufRefuel), 'Changing tripMode to refuel must repaint subtitle');
        rTripMode.close();

        // C. Switching between live BC pages keeps right_widget visible (no blank blink); exiting to 'off' hides & clears cleanly
        const ops = [];
        const rVis = new OverlayRenderer({ allowPanel: true });
        rVis.targets = 'panel hud';
        rVis.connected = true;
        rVis.ready = true;
        let nextRef = 1;
        rVis.cr = {
            image: (spec) => { const ref = 'ref_' + (nextRef++); ops.push({ op: 'image', ref, visible: spec.visible }); return ref; },
            set: (ref, spec) => { if ('visible' in spec) ops.push({ op: 'set', ref, visible: spec.visible }); },
            pixels: (ref, rects, buf) => {
                let nonZero = false;
                for (let i = 3; i < buf.length; i += 4) { if (buf[i] > 0) { nonZero = true; break; } }
                ops.push({ op: 'pixels', ref, whole: rects === null, nonZero });
            },
            close: () => {},
        };
        const bcCfg = { enabled: true, widgetMedia: true, widgetTrip: true, widgetTpms: false };
        const bcModel = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: null, fuelLPer100km: 7.4, isDfco: false },
            telemetry: {
                speedKmh: 50, rpm: 1600, stage: 'D', program: 'D', gear: 4, frictionG: 0,
                oilTempC: 90, coolantTempC: 88, odoKm: 120000, tripDistKm: 12.5, tripMinutes: 20,
                media: { active: true, playing: true, title: 'Track', artist: 'Artist', bcStep: 2 },
            },
        };
        // Step 2: 'media' (initial mount from null -> hidden during upload -> shown)
        rVis.render(bcModel, bcCfg, 6000);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'media');
        const rwRef = rVis.layers.right_widget.ref;
        const rwOps = (startIdx) => ops.slice(startIdx).filter((o) => o.ref === rwRef);

        // Live switch: 'media' -> 'trip' (bcStep 2 -> 0) MUST NOT emit visible:false!
        let mark = ops.length;
        bcModel.telemetry.media.bcStep = 0;
        rVis.render(bcModel, bcCfg, 6200);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'trip');
        assert(!rwOps(mark).some((o) => o.op === 'set' && o.visible === false),
            'media -> trip must NOT hide right_widget');

        // Live switch: 'trip' -> 'fuel' (bcStep 0 -> 1) MUST NOT emit visible:false!
        mark = ops.length;
        bcModel.telemetry.media.bcStep = 1;
        rVis.render(bcModel, bcCfg, 6400);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'fuel');
        assert(!rwOps(mark).some((o) => o.op === 'set' && o.visible === false),
            'trip -> fuel must NOT hide right_widget');

        // Live switch: 'fuel' -> 'media' (bcStep 1 -> 2) MUST NOT emit visible:false!
        mark = ops.length;
        bcModel.telemetry.media.bcStep = 2;
        rVis.render(bcModel, bcCfg, 6600);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'media');
        assert(!rwOps(mark).some((o) => o.op === 'set' && o.visible === false),
            'fuel -> media must NOT hide right_widget');

        // Exit to blank ('media' -> 'off', bcStep 2 -> 3): MUST hide AND upload clear zero buffer before settling!
        mark = ops.length;
        bcModel.telemetry.media.bcStep = 3;
        rVis.render(bcModel, bcCfg, 6800);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'off');
        const offOps = rwOps(mark);
        assert(offOps.some((o) => o.op === 'set' && o.visible === false), 'exiting media to off must hide right_widget');
        assert(offOps.some((o) => o.op === 'pixels' && o.whole && !o.nonZero), 'exiting media to off must clear right_widget host buffer to transparent');

        // Opening 'trip' after blank ('off' -> 'trip', bcStep 3 -> 0): must upload trip pixels BEFORE setting visible:true
        mark = ops.length;
        bcModel.telemetry.media.bcStep = 0;
        rVis.render(bcModel, bcCfg, 7000);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'trip');
        const wakeOps = rwOps(mark);
        const pxIdx = wakeOps.findIndex((o) => o.op === 'pixels' && o.nonZero);
        const showIdx = wakeOps.findIndex((o) => o.op === 'set' && o.visible === true);
        assert(pxIdx >= 0 && showIdx > pxIdx, 'waking from off must upload trip frame before showing right_widget');

        // D. Low-latency renderRightWidgetFast() switches ONLY right_widget (zero ops on other layers,
        //    identical flicker-free sequencing, alert dismissal & rapid double-tap dedup).
        mark = ops.length;
        bcModel.telemetry.media.bcStep = 1;
        assert.strictEqual(rVis.renderRightWidgetFast(bcModel.telemetry.media, bcCfg, 7100), true);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'fuel');
        assert(ops.slice(mark).every((o) => o.ref === rwRef), 'renderRightWidgetFast must only touch right_widget');
        assert(!rwOps(mark).some((o) => o.op === 'set' && o.visible === false), 'fast trip -> fuel must not hide');

        mark = ops.length;
        bcModel.telemetry.media.bcStep = 2;
        assert.strictEqual(rVis.renderRightWidgetFast(bcModel.telemetry.media, bcCfg, 7200), true);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'media');
        assert(ops.slice(mark).every((o) => o.ref === rwRef));

        mark = ops.length;
        bcModel.telemetry.media.bcStep = 3;
        assert.strictEqual(rVis.renderRightWidgetFast(bcModel.telemetry.media, bcCfg, 7300), true);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'off');
        assert(rwOps(mark).some((o) => o.op === 'set' && o.visible === false));
        assert(rwOps(mark).some((o) => o.op === 'pixels' && o.whole && !o.nonZero));

        mark = ops.length;
        bcModel.telemetry.media.bcStep = 0;
        assert.strictEqual(rVis.renderRightWidgetFast(bcModel.telemetry.media, bcCfg, 7400), true);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'trip');
        const fastWakeOps = rwOps(mark);
        const fPxIdx = fastWakeOps.findIndex((o) => o.op === 'pixels' && o.nonZero);
        const fShowIdx = fastWakeOps.findIndex((o) => o.op === 'set' && o.visible === true);
        assert(fPxIdx >= 0 && fShowIdx > fPxIdx, 'fast wake from off must upload pixels before visible:true');

        // BC fast-path must also dismiss active smart alerts immediately
        const alertModel = Object.assign({}, bcModel, {
            profile: Object.assign({}, bcModel.profile, { alert: { id: 'v12', severity: 'amber', heroVal: '11.8 V', label: '12V LOW' } }),
        });
        alertModel.telemetry = Object.assign({}, bcModel.telemetry, { media: Object.assign({}, bcModel.telemetry.media, { bcStep: 0 }) });
        rVis.render(alertModel, bcCfg, 7500);
        assert.strictEqual(rVis.lastSummary.rightWidgetPage, 'tpms');
        assert.strictEqual(rVis.lastSummary.alertDismissed, false);
        alertModel.telemetry.media.bcStep = 1;
        assert.strictEqual(rVis.renderRightWidgetFast(alertModel.telemetry.media, bcCfg, 7580), true);
        assert.strictEqual(rVis.lastSummary.alertDismissed, true, 'fast BC path must dismiss active alert immediately');

        // Rapid same-channel double-tap (>= 60 ms) triggers cleanly while < 60 ms bounce & 650 ms cross-channel dedup hold
        const mtFast = new MediaTracker();
        assert.strictEqual(mtFast.triggerBcClick('stalk_isc', 1000), true);
        assert.strictEqual(mtFast.triggerBcClick('stalk_isc', 1040), false, '<60ms bounce ignored');
        assert.strictEqual(mtFast.triggerBcClick('stalk_isc', 1080), true, '80ms rapid same-source double-click accepted');
        assert.strictEqual(mtFast.triggerBcClick('kombi_sel', 1200), false, 'cross-channel within 650ms still deduped');
        mtFast.stop();

        rVis.close();
    });

    /* 38. Multi-source MediaPlayer (BT/USB/AA) + Radio FM/DAB (TunerFmAmDab) + empty media fallback */
    await test('Multi-source MediaPlayer, Android Auto player, FM/DAB Radio display & empty fallback', async () => {
        const {
            discoverMediaPlayerInstances, sourceLabelForInstance, formatRadioFrequency, parseTunerStation,
        } = require(path.join(APP_DIR, 'media_tracker'));
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        assert.strictEqual(appSpec.signals['de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer']._instances, '*');
        assert(appSpec.signals['de.bmw.infotainment.tuner.fmamdab.tunerfmamdab.TunerFmAmDab'].currentStationFmDab);
        assert(appSpec.signals['de.bmw.infotainment.sdi.aap.androidautoprojectedmediaplayer.AndroidAutoProjectedMediaPlayer'].playbackStatus);

        // 1. Multi-instance discovery & BT/USB isolation
        const mockSig = {
            loadConfig: () => ({
                instances: { OapGenericOverlay: 42, ExternalDeviceBtA: 4, CarPlayMedia: 10, ExternalDeviceUsbFrontA: 2, AndroidAutoProjected: 41 },
            }),
        };
        const insts = discoverMediaPlayerInstances(mockSig);
        assert(insts.indexOf('OapGenericOverlay') < 0);
        assert.strictEqual(insts[0], 'CarPlayMedia');
        assert.strictEqual(sourceLabelForInstance('ExternalDeviceBtA'), 'Bluetooth');
        assert.strictEqual(sourceLabelForInstance('ExternalDeviceUsbFrontA'), 'USB');
        assert.strictEqual(sourceLabelForInstance('AndroidAutoProjected'), 'Android Auto');

        const mtBt = new MediaTracker();
        mtBt.feedMediaPlayerState('PLAYER_STATE_PLAY', 1000, 'ExternalDeviceBtA');
        mtBt.feedMediaPlayerMetadata([{ key: 'TITLE', value: 'BT Song' }, { key: 'ARTIST', value: 'BT Artist' }], 1000, 'ExternalDeviceBtA');
        mtBt.feedMediaPlayerState('PLAYER_STATE_PAUSE', 1500, 'CarPlayMedia');
        mtBt.feedMediaPlayerMetadata([{ key: 'TITLE', value: 'BT Song Line 2' }, { key: 'ARTIST', value: 'BT Artist' }], 3000, 'ExternalDeviceBtA');
        const btSnap = mtBt.snapshot(3500, false);
        assert.strictEqual(btSnap.title, 'BT Song Line 2');
        assert.strictEqual(btSnap.source, 'Bluetooth');
        assert.strictEqual(btSnap.playing, true);
        mtBt.stop();

        // 2. AndroidAutoProjectedMediaPlayer feed
        const mtAa = new MediaTracker();
        mtAa.feedAapPlaybackStatus({ mediaState: 2, playbackSeconds: 45 }, 1000);
        mtAa.feedAapMetadata({ songName: 'AA Track', artistName: 'AA Artist', albumName: 'Road', durationInSeconds: 200 }, 1000);
        const aaSnap = mtAa.snapshot(3000, false);
        assert.strictEqual(aaSnap.active, true);
        assert.strictEqual(aaSnap.title, 'AA Track');
        assert.strictEqual(aaSnap.artist, 'AA Artist');
        assert.strictEqual(aaSnap.source, 'Android Auto');
        assert.strictEqual(aaSnap.playing, true);
        mtAa.feedAapPlaybackStatus({ mediaState: 1 }, 4000); // STOPPED
        assert.strictEqual(mtAa.snapshot(4100, false).active, false);
        mtAa.stop();

        // 3. FM Radio via TunerFmAmDab + priority vs active MediaPlayer + clean empty fallback
        assert.strictEqual(formatRadioFrequency(96000, 'FM'), '96.0 MHz');
        assert.strictEqual(formatRadioFrequency(531, 'AM'), '531 kHz');
        const parsedRmf = parseTunerStation({
            stationListEntry: { waveBand: 'FM', stationLongName: 'RMF FM', stationShortName: 'RMF', frequencyKhz: 96000 },
            radioTextName: 'Najlepsza Muzyka',
        });
        assert.strictEqual(parsedRmf.title, 'RMF FM');
        assert.strictEqual(parsedRmf.artist, '96.0 MHz · Najlepsza Muzyka');
        assert.strictEqual(parsedRmf.source, 'Radio FM');

        const mtRad = new MediaTracker();
        // When nothing plays -> active=false (renders No Media Playing)
        assert.strictEqual(mtRad.snapshot(1000, false).active, false);

        // Tune RMF FM -> Radio FM displays cleanly with live audio (no track duration bar)
        const iconPng = fs.readFileSync(path.join(APP_DIR, 'icon.png'));
        mtRad.feedTunerStation({
            stationListEntry: { waveBand: 'FM', stationLongName: 'RMF FM', stationShortName: 'RMF', frequencyKhz: 96000 },
            radioTextName: 'Najlepsza Muzyka',
            pictureSlideShow: { data: iconPng },
        }, 2000, true);
        const rSnap1 = mtRad.snapshot(2100, false);
        assert.strictEqual(rSnap1.active, true);
        assert.strictEqual(rSnap1.source, 'Radio FM');
        assert.strictEqual(rSnap1.title, 'RMF FM');
        assert.strictEqual(rSnap1.playing, true);
        assert.strictEqual(rSnap1.totalSec, null);
        assert(rSnap1.cover && rSnap1.cover.d, 'Radio station slideshow image must decode when supplied');

        // Start CarPlay music -> CarPlay immediately takes priority over background FM Radio and masks Radio artwork
        mtRad.feedMediaPlayerState('PLAYER_STATE_PLAY', 3000, 'CarPlayMedia');
        mtRad.feedMediaPlayerMetadata([{ key: 'TITLE', value: 'CarPlay Song' }, { key: 'ARTIST', value: 'Singer' }], 3000, 'CarPlayMedia');
        const cpSnap = mtRad.snapshot(3100, false);
        assert.strictEqual(cpSnap.source, 'CarPlay');
        assert.strictEqual(cpSnap.title, 'CarPlay Song');
        assert.strictEqual(cpSnap.cover, null, 'Radio artwork must not leak onto CarPlay track without cover');

        // Stop CarPlay and tune next FM station (Radio ZET) -> immediately switches back to Radio FM
        mtRad.feedMediaPlayerState('PLAYER_STATE_STOP', 4000, 'CarPlayMedia');
        mtRad.feedTunerStation({
            stationListEntry: { waveBand: 'FM', stationLongName: 'Radio ZET', frequencyKhz: 107500 },
            radioTextName: 'Sila Muzyki',
        }, 4200, true);
        const rSnap2 = mtRad.snapshot(4300, false);
        assert.strictEqual(rSnap2.active, true);
        assert.strictEqual(rSnap2.source, 'Radio FM');
        assert.strictEqual(rSnap2.title, 'Radio ZET');

        // Turn off entertainment / tuner inactive -> falls back to active=false ("No Media Playing")
        mtRad.feedTunerState({ statusPresentSelectionTunerFrequency: 2147483647 });
        mtRad.feedHmiMetadata({ firstLineText: '', secondLineText: '', threeRowText: '' }, 5000);
        const offSnap = mtRad.snapshot(5100, false);
        assert.strictEqual(offSnap.active, false);
        mtRad.stop();
    });

    /* 39. Waze Turn Cards, ETA pill, speed reckoning, wazeTurnEta checkbox & Google Maps non-interference */
    await test('Waze Turn Cards, ETA pill, vehicle-speed reckoning, wazeTurnEta checkbox & Google Maps parity', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waze-nav-test-'));
        const crFile = path.join(tmpDir, 'cr_status.txt');
        const wazeStatusFile = path.join(tmpDir, 'status.json');
        const wazeNavFile = path.join(tmpDir, 'waze_nav.json');
        fs.writeFileSync(crFile, '');
        fs.writeFileSync(wazeStatusFile, JSON.stringify({ state: 'showing', target: 'panel', hud: 0 }));

        const navPayload = {
            v: 1,
            ts_ms: Date.now(),
            live: true,
            someip_guided: false,
            route: true,
            card_visible: true,
            source: 'card',
            maneuver: 'left',
            exit: 0,
            distance: '450 m',
            dist_m: 450,
            road: 'Boulevard de la Woluwe',
            shield: 'E411',
            eta_text: '07:08',
            eta_hour: 7,
            eta_min: 8,
            remain_sec: 2340,
            remain_m: 11000,
            map_arrow: 'left',
            geo: { found: true, seed_covered: false, passed: false, side: 'left', angle: 78, dist_px: 140, conf: 90 },
        };
        fs.writeFileSync(wazeNavFile, JSON.stringify(navPayload));

        const nt = new NavTracker({ crStatusPath: crFile, wazeStatusPath: wazeStatusFile, wazeNavPath: wazeNavFile });
        let wNow = Date.UTC(2026, 11, 10, 6, 29, 0);
        let mNow = 10000;

        // A. When CarPlay Waze is on center screen and SOME/IP is idle, Waze supplies Turn Card + ETA Pill
        let snap1 = nt.snapshot(wNow, mNow, 60, 72, { wazeTurnEta: true });
        assert.strictEqual(snap1.routeActive, true);
        assert.strictEqual(snap1.guide, 'WAZE');
        assert.strictEqual(snap1.turnDistMeters, 450);
        assert(snap1.show && snap1.show.dir === 'LEFT' && snap1.show.src === 'waze' && snap1.show.road === 'Boulevard de la Woluwe');
        assert(snap1.show.shields && snap1.show.shields[0] && snap1.show.shields[0].kind === 'eu_green' && snap1.show.shields[0].num === 'E411');
        assert(snap1.eta && snap1.eta.text === '07:08' && snap1.eta.remainSec === 2340 && snap1.eta.remainMeters === 11000 && snap1.eta.src === 'waze');

        // B. Switch center screen away from CarPlay (card_visible=false): vehicle-speed reckoning counts down distance & ETA!
        fs.writeFileSync(wazeNavFile, JSON.stringify(Object.assign({}, navPayload, {
            card_visible: false, maneuver: '', distance: '', dist_m: -1, road: '', source: 'map',
        })));
        mNow += 5000; // 5s at 72 km/h (20 m/s) -> 450m - 100m = 350m, ETA remain 11000m - 100m = 10900m
        let snapReckon = nt.snapshot(wNow + 5000, mNow, 60, 72, { wazeTurnEta: true });
        assert.strictEqual(snapReckon.guide, 'WAZE');
        assert.strictEqual(snapReckon.wazeNav.mode, 'reckon');
        assert.strictEqual(snapReckon.turnDistMeters, 350, 'reckon must integrate 72 km/h over 5s (450m -> 350m)');
        assert.strictEqual(snapReckon.show.dir, 'LEFT');
        assert.strictEqual(snapReckon.show.road, 'Boulevard de la Woluwe');
        assert.strictEqual(snapReckon.eta.remainMeters, 10900);
        assert.strictEqual(snapReckon.eta.remainSec, 2335);

        // Two consecutive geo.passed reads clear reckoned turn, leaving cluster map_arrow fallback if present
        fs.writeFileSync(wazeNavFile, JSON.stringify(Object.assign({}, navPayload, {
            card_visible: false, maneuver: '', distance: '', dist_m: -1, map_arrow: 'right',
            geo: { found: false, seed_covered: false, passed: true, side: '', angle: 0, dist_px: 0, conf: 0 },
        })));
        nt.snapshot(wNow + 5300, mNow + 300, 60, 72, { wazeTurnEta: true });
        let snapAfterPass = nt.snapshot(wNow + 5600, mNow + 600, 60, 72, { wazeTurnEta: true });
        assert.strictEqual(snapAfterPass.wazeNav.mode, 'map_arrow', 'geo.passed x2 ends reckon cleanly and falls back to cluster map_arrow');
        assert.strictEqual(snapAfterPass.show.dir, 'RIGHT');

        // Restore full card payload and verify OverlayRenderer FullView (panel 0x203) + Pure Native (map 0x100) + wazeTurnEta toggle
        fs.writeFileSync(wazeNavFile, JSON.stringify(navPayload));
        mNow += 1200;
        const snapLive = nt.snapshot(wNow + 7000, mNow, 60, 72, { wazeTurnEta: true });

        class TestCR extends require('events').EventEmitter {
            constructor() { super(); this._n = 1; this.imgs = {}; this.targets = 'map:1632x720,panel:1920x720'; this.hostMask = true; this.hostLayers = true; this.texts = false; }
            connect() { this.emit('ready'); }
            close() {}
            image(o) { const id = this._n++; this.imgs[id] = o; return id; }
            pixels() { return true; }
            set() {}
            host() {}
            unhost() {}
        }
        const r = new OverlayRenderer({ ClusterRender: TestCR, allowPanel: true, crStatusPath: crFile, wazeStatusPath: wazeStatusFile });
        r.connect();
        r.cr.emit('host', 'map', { into: 'panel' });
        r.cr.emit('hosting', 'map', { state: 'live' });
        const wazeModel = {
            units: unitsMod.METRIC_PRESET,
            profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, alert: null },
            efficiency: { fuelLPer100km: 7.2 },
            telemetry: { speedKmh: 72, rpm: 1900, stage: 'D', program: 'D', gear: 5, hudNav: snapLive },
        };

        // 1. Distance trigger (350m hides 450m Waze turn card while ETA pill renders; 'always' shows 450m card immediately!)
        r.render(wazeModel, { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: true, clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: '350' }, 1000);
        assert.strictEqual(r.lastSummary.showClusterTurnCard, false, 'Waze 450m waits cleanly when turnCardTriggerM=350');
        assert.strictEqual(r.lastSummary.showClusterEtaPill, true, 'Waze ETA pill must still render while turn card awaits 350m trigger');

        r.render(wazeModel, { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: true, clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: 'always' }, 1300);
        assert.strictEqual(r.lastSummary.showClusterTurnCard, true);
        assert.strictEqual(r.lastSummary.showClusterEtaPill, true);
        assert.strictEqual(r.layers.guidance_turn_card.visible, true);
        assert.strictEqual(r.layers.eta_pill.visible, true);
        assert.strictEqual(r.layers.nav_top_scrim.visible, true, 'Waze nav must cover stock KOMBI4 top ///M badge');
        assert.strictEqual(r.layers.nav_bot_scrim.visible, true, 'Waze nav must cover stock KOMBI4 bottom street bar');
        assert(r.cr.imgs[r.layers.nav_top_scrim.ref].z < r.cr.imgs[r.layers.guidance_turn_card.ref].z, 'top scrim must sit behind guidance_turn_card');
        assert(r.cr.imgs[r.layers.nav_bot_scrim.ref].z < r.cr.imgs[r.layers.eta_pill.ref].z, 'bottom scrim must sit behind eta_pill');
        assert(r.layers.nav_bot_scrim.rect.y <= 660 && r.layers.nav_bot_scrim.rect.y + r.layers.nav_bot_scrim.rect.h >= 716,
            'bottom scrim must extend behind eta_pill (y<=660) down through y>=716 so OEM street tips do not peek under ETA pill');
        assert.strictEqual(r.layers.nav_bot_scrim.rect.w, 800, 'default long street mask must use full 800px width');
        assert(r.layers.nav_bot_scrim.rect.x <= 560 && r.layers.nav_bot_scrim.rect.x + r.layers.nav_bot_scrim.rect.w <= 1380,
            'default long bottom scrim must cover OEM street bar while staying clear of GEAR_WIN (x>=1380)');

        r.render(wazeModel, { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: true, wazeStreetMask: 'short', clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: 'always' }, 1320);
        assert.strictEqual(r.layers.nav_bot_scrim.visible, true, 'short street mask must remain visible');
        assert(r.layers.nav_bot_scrim.rect.y <= 660 && r.layers.nav_bot_scrim.rect.y + r.layers.nav_bot_scrim.rect.h >= 716,
            'short bottom scrim must retain vertical coverage behind eta_pill');
        assert.strictEqual(r.layers.nav_bot_scrim.rect.w, 560, 'short street mask must narrow width to 560px');
        assert(r.layers.nav_bot_scrim.rect.x + r.layers.nav_bot_scrim.rect.w <= 1220,
            'short bottom scrim must stay clear of drive-mode indicator (x>=1230) and GEAR_WIN (x>=1380)');

        r.render(wazeModel, { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: true, clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: 'always' }, 1340);
        assert.strictEqual(r.layers.nav_bot_scrim.rect.w, 800, 'restoring default long street mask must widen nav_bot_scrim back to 800px');

        // 2. wazeTurnEta=true -> Pure Native (0x100) map_turn_card & map_eta_pill render
        r.render(wazeModel, { enabled: true, mapHostMode: 'native', wazeTurnEta: true, clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: 'always' }, 1600);
        assert.strictEqual(r.lastSummary.showNativeMapTurnCard, true);
        assert.strictEqual(r.lastSummary.showNativeMapEtaPill, true);
        assert.strictEqual(r.layers.map_turn_card.visible, true);
        assert.strictEqual(r.layers.map_eta_pill.visible, true);

        // 3. wazeTurnEta=false -> Disables Turn Cards & ETA Pill specifically for Waze in BOTH FullView & Native modes
        r.render(wazeModel, { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: false, clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: 'always' }, 2200);
        assert.strictEqual(r.lastSummary.showClusterTurnCard, false, 'wazeTurnEta=false must disable Waze FullView Turn Card');
        assert.strictEqual(r.lastSummary.showClusterEtaPill, false, 'wazeTurnEta=false must disable Waze FullView ETA Pill');
        assert.strictEqual(r.layers.guidance_turn_card.visible, false);
        assert.strictEqual(r.layers.eta_pill.visible, false);
        assert.strictEqual(r.layers.nav_top_scrim.visible, false, 'wazeTurnEta=false must restore KOMBI4 top area');
        assert.strictEqual(r.layers.nav_bot_scrim.visible, false, 'wazeTurnEta=false must restore KOMBI4 bottom street area');

        r.render(wazeModel, { enabled: true, mapHostMode: 'native', wazeTurnEta: false, clusterTurnCard: true, clusterEtaPill: true, turnCardTriggerM: 'always' }, 2800);
        assert.strictEqual(r.lastSummary.showNativeMapTurnCard, false, 'wazeTurnEta=false must disable Waze Native map_turn_card');
        assert.strictEqual(r.lastSummary.showNativeMapEtaPill, false, 'wazeTurnEta=false must disable Waze Native map_eta_pill');

        assert.strictEqual(nt.snapshot(wNow + 9000, mNow + 2000, 60, 72, { wazeTurnEta: false }).routeActive, false,
            'NavTracker with wazeTurnEta=false must suppress Waze nav source');

        // 3b. When SOME/IP explicitly reports CarPlay guidance inactive (scrolling CarPlay without active route), block Waze overlays
        nt.feedField('carplay', 'projectedGuidanceActive', false, mNow + 2200);
        const idleCarplaySnap = nt.snapshot(wNow + 9200, mNow + 2300, 60, 50, { wazeTurnEta: true });
        assert.strictEqual(idleCarplaySnap.routeActive, false, 'explicitly inactive CarPlay SOME/IP must block idle Waze card/ETA noise');
        assert.strictEqual(idleCarplaySnap.wazeDiagnostic.reason, 'carplay_no_active_route');

        nt.feedField('carplay', 'projectedGuidanceActive', true, mNow + 2500);
        const activeWazeCarplaySnap = nt.snapshot(wNow + 9500, mNow + 2600, 60, 50, { wazeTurnEta: true });
        assert.strictEqual(activeWazeCarplaySnap.routeActive, true, 'active CarPlay Waze session re-enables Waze Turn Card & ETA Pill');
        assert.strictEqual(activeWazeCarplaySnap.guide, 'WAZE');

        // 4. Google Maps (SOME/IP CarPlay) priority & invariance when wazeTurnEta=false OR Waze file is present
        nt.feedField('carplay', 'projectedGuidanceActive', true, mNow + 3000);
        nt.feedField('phone', 'waypoints', [{
            estimatedArrivalTime: { time: { hour: 15, minute: 42 } },
            travelTime: 600,
            formattedDistance: { rawDistance: 5200 },
        }], mNow + 3000);
        nt.feedEvents({
            GuidanceEventListError: 'NO_ERROR',
            viewContent: [{ eventsInView: [{ intersection: { direction: 'RIGHT', formattedDistance: { distance: '250', unit: 'METER' }, description: { elements: [{ text: 'Google St' }] } } }] }],
        }, mNow + 3000, mNow + 3000);
        const gmapsSnap = nt.snapshot(wNow + 10000, mNow + 3100, 60, 60, { wazeTurnEta: false });
        assert.strictEqual(gmapsSnap.guide, 'CAR_PLAY', 'Google Maps SOME/IP must always take priority even if wazeTurnEta=false');
        assert.strictEqual(gmapsSnap.show.dir, 'RIGHT');
        assert.strictEqual(gmapsSnap.show.road, 'Google St');
        assert.strictEqual(gmapsSnap.eta.text, '15:42');

        const gmapsModel = Object.assign({}, wazeModel, { telemetry: Object.assign({}, wazeModel.telemetry, { hudNav: gmapsSnap }) });
        r.render(gmapsModel, { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: false, clusterTurnCard: true, clusterEtaPill: true }, 3400);
        assert.strictEqual(r.lastSummary.showClusterTurnCard, true, 'Google Maps Turn Card MUST stay ON when wazeTurnEta=false');
        assert.strictEqual(r.lastSummary.showClusterEtaPill, true, 'Google Maps ETA Pill MUST stay ON when wazeTurnEta=false');

        // 5. Verify wazeTurnEta and wazeStreetMask settings exist in built dist/ app schema & toggle cleanly
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const wazeSetting = appSpec.settings.find((x) => x.key === 'wazeTurnEta');
        const wazeMaskSetting = appSpec.settings.find((x) => x.key === 'wazeStreetMask');
        const cnavScreen = appSpec.screens.find((sc) => sc.name === 'COCKPIT_NAV');
        assert(wazeSetting && wazeSetting.type === 'bool' && wazeSetting.default === false && wazeSetting.reset === 1,
            'app.json must define wazeTurnEta bool setting defaulting to false with reset=1');
        assert(cnavScreen && cnavScreen.settings.includes('wazeTurnEta'), 'COCKPIT_NAV menu must expose wazeTurnEta checkbox');
        assert(wazeMaskSetting && wazeMaskSetting.type === 'choice' && wazeMaskSetting.default === 'long', 'app.json must define wazeStreetMask choice setting defaulting to long');
        assert(Array.isArray(wazeMaskSetting.options) && wazeMaskSetting.options.some((opt) => opt[0] === 'long') && wazeMaskSetting.options.some((opt) => opt[0] === 'short'),
            'wazeStreetMask options must include long and short');
        assert(cnavScreen && cnavScreen.settings.includes('wazeStreetMask'), 'COCKPIT_NAV menu must expose wazeStreetMask setting');
        // Yanosik alerts: enabled by default for both fresh installs and all updates (reset=1)
        const yanosikSetting = appSpec.settings.find((x) => x.key === 'yanosikAlerts');
        assert(yanosikSetting && yanosikSetting.type === 'bool' && yanosikSetting.default === true && yanosikSetting.reset === 1,
            'app.json must define yanosikAlerts bool setting defaulting to true with reset=1');
        assert.strictEqual(yanosikSetting.label, 'Ostrzeżenia Yanosik (dla iPhone)', 'yanosikAlerts must use the Polish menu label');

        // Verify actual Settings class migration across fresh install, Waze=ON upgrade, Waze=OFF upgrade, and post-migration persistence
        const { reconcileVisionSettings } = require(path.join(APP_DIR, 'vision_settings'));
        const freshDir = path.join(tmpDir, 'set-fresh');
        fs.mkdirSync(freshDir, { recursive: true });
        const freshSet = openRealSettings(appSpec.settings, freshDir);
        assert.strictEqual(freshSet.get('wazeTurnEta'), false);
        assert.strictEqual(freshSet.get('yanosikAlerts'), true);
        assert.strictEqual(reconcileVisionSettings(freshSet).visionMode, 'yanosik');

        [
            ['legacy_waze_on', { wazeTurnEta: true }],
            ['legacy_waze_off', { wazeTurnEta: false }],
            ['legacy_explicit_both_off', { wazeTurnEta: false, yanosikAlerts: false }],
        ].forEach(([name, seed]) => {
            const upgDir = path.join(tmpDir, 'set-' + name);
            fs.mkdirSync(upgDir, { recursive: true });
            fs.writeFileSync(path.join(upgDir, 'settings.json'), JSON.stringify(seed));
            const upgSet = openRealSettings(appSpec.settings, upgDir);
            assert.strictEqual(upgSet.get('wazeTurnEta'), false, name + ': upgrade must force wazeTurnEta=false');
            assert.strictEqual(upgSet.get('yanosikAlerts'), true, name + ': upgrade must force yanosikAlerts=true');
            assert.strictEqual(reconcileVisionSettings(upgSet).visionMode, 'yanosik', name + ': upgrade must switch visionMode to yanosik');
            // User manually switches back to Waze afterwards -> must persist across restarts
            upgSet.set('yanosikAlerts', false);
            upgSet.set('wazeTurnEta', true);
            const reopenSet = openRealSettings(appSpec.settings, upgDir);
            assert.strictEqual(reopenSet.get('yanosikAlerts'), false, name + ': manual switch off must persist');
            assert.strictEqual(reopenSet.get('wazeTurnEta'), true, name + ': manual switch to Waze must persist');
            assert.strictEqual(reconcileVisionSettings(reopenSet).visionMode, 'waze');
        });
        const cwGaugeSetting = appSpec.settings.find((x) => x.key === 'comfortWingsGaugeType');
        assert(cwGaugeSetting && cwGaugeSetting.type === 'choice' && cwGaugeSetting.default === 'standard_260',
            'app.json must define comfortWingsGaugeType choice setting defaulting to standard_260');
        assert.strictEqual(cwGaugeSetting.label, 'Comfort Wings: rodzaj zegarów:');
        assert.deepStrictEqual(cwGaugeSetting.options, [
            ['standard_260', 'Standardowe zegary 260 km/h'],
            ['m_style_330', 'Zegary M Style 330 km/h'],
        ]);
        const cnavMapHostIdx = cnavScreen.settings.indexOf('mapHostMode');
        assert(cnavMapHostIdx >= 0 && cnavScreen.settings[cnavMapHostIdx + 1] === 'comfortWingsGaugeType',
            'COCKPIT_NAV menu must list comfortWingsGaugeType immediately after mapHostMode');
        const cnavWazeIdx = cnavScreen.settings.indexOf('wazeTurnEta');
        assert(cnavWazeIdx >= 0 && cnavScreen.settings[cnavWazeIdx + 1] === 'yanosikAlerts',
            'COCKPIT_NAV menu must list yanosikAlerts immediately after wazeTurnEta');
        assert.strictEqual(cnavScreen.settings[cnavWazeIdx + 2], 'hudYanosik',
            'COCKPIT_NAV menu must list hudYanosik immediately below yanosikAlerts');

        const distUiDesc = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'uiDescriptions', 'ID7', 'uiDescription.json');
        const distTexts = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'variantGroups', 'Common', 'texts', 'en_US.json');
        if (fs.existsSync(distUiDesc) && fs.existsSync(distTexts)) {
            const uiDescRaw = fs.readFileSync(distUiDesc, 'utf8');
            assert(uiDescRaw.indexOf('SET_COMFORTWINGSGAUGETYPE') >= 0, 'built uiDescription.json must include SET_COMFORTWINGSGAUGETYPE');
            assert(uiDescRaw.indexOf('SET_WAZETURNETA') >= 0, 'built uiDescription.json must include SET_WAZETURNETA');
            assert(uiDescRaw.indexOf('SET_WAZESTREETMASK') >= 0, 'built uiDescription.json must include SET_WAZESTREETMASK');
            assert(uiDescRaw.indexOf('SET_YANOSIKALERTS') >= 0, 'built uiDescription.json must include SET_YANOSIKALERTS');
            const strs = JSON.parse(fs.readFileSync(distTexts, 'utf8'));
            const strVals = Object.values(strs);
            assert(strVals.includes('Comfort Wings: rodzaj zegarów:'), 'built RHMI string bundle must expose Comfort Wings gauge label');
            assert(strVals.includes('Standardowe zegary 260 km/h') && strVals.includes('Zegary M Style 330 km/h'),
                'built RHMI string bundle must expose Comfort Wings gauge choice options');
            assert(strVals.includes('Karty manewru i ETA dla Waze'), 'built RHMI string bundle must expose Polish Waze checkbox label');
            assert(strVals.includes('Przysłanianie ulicy OEM (Waze)'), 'built RHMI string bundle must expose wazeStreetMask label');
            assert(strVals.includes('Ostrzeżenia Yanosik (dla iPhone)'), 'built RHMI string bundle must expose Polish yanosikAlerts checkbox label');
            assert(strVals.includes('Długie (pełne zakrycie)') && strVals.includes('Krótkie (bez trybu jazdy)'),
                'built RHMI string bundle must expose wazeStreetMask choice options');
        }

        nt.stop();
        r.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    /* 40. Yanosik catalog & formatting properties (P-SHORTNAME, P-DISTFMT, P-BARTEXT) */
    await test('Yanosik catalog & formatting properties: Short_Name <= 18 chars, distance format, bar text template', () => {
        const fc = loadFastCheck();
        const { CATEGORY_IDS, OTHER_CATEGORY, shortName, categoryFromColor, ICON_COLOR } = require(path.join(APP_DIR, 'yanosik_catalog'));
        const { formatYanosikDistance, formatYanosikBarText } = require(path.join(APP_DIR, 'yanosik_format'));
        assert.strictEqual(categoryFromColor(ICON_COLOR.WHITE), 'unmarked_police');
        assert.strictEqual(categoryFromColor('white'), 'unmarked_police');
        const LANGS = ['pl', 'en'];
        // Any language other than 'pl' must behave as 'en', so generators also draw arbitrary strings.
        const langArb = fc.oneof(fc.constantFrom('pl', 'en'), fc.string());
        // Integers, doubles over the whole range, and doubles focused on the 1000 m threshold.
        const metersArb = fc.oneof(
            fc.integer({ min: 1, max: 1000000 }),
            fc.double({ min: 1, max: 1000000, noNaN: true }),
            fc.double({ min: 990, max: 1010, noNaN: true })
        );

        // Feature: yanosik-alerts, Property 6: P-SHORTNAME (Req 6.2)
        const assertShortName = (name, ctx) => {
            assert(typeof name === 'string' && name.trim().length > 0, 'Short_Name must be non-empty for ' + ctx);
            assert(Array.from(name).length <= 18 && name.length <= 18,
                'Short_Name must be <= 18 chars for ' + ctx + ', got "' + name + '" (' + name.length + ')');
        };
        // Exhaustive over the finite table.
        assert(CATEGORY_IDS.length >= 12 && CATEGORY_IDS.indexOf(OTHER_CATEGORY) >= 0, 'catalog must list all Requirement 6 categories incl. other');
        CATEGORY_IDS.forEach((id) => LANGS.forEach((lang) => assertShortName(shortName(id, lang), id + '/' + lang)));
        // Arbitrary category ids: unknown ones fall back to `other`.
        fc.assert(fc.property(fc.oneof(fc.constantFrom.apply(fc, CATEGORY_IDS), fc.string()), langArb, (cat, lang) => {
            const name = shortName(cat, lang);
            assertShortName(name, JSON.stringify(cat) + '/' + JSON.stringify(lang));
            if (CATEGORY_IDS.indexOf(cat) < 0) {
                assert.strictEqual(name, shortName(OTHER_CATEGORY, lang), 'unknown category must fall back to other');
            }
        }), { numRuns: PBT_MIN_RUNS });

        // Feature: yanosik-alerts, Property 8: P-DISTFMT (Req 9.9, 9.10)
        // Rule as implemented: round(m) < 1000 -> "<round(m)> m"; otherwise "<k> km" with exactly one
        // digit after the separator, k = round(m/100)/10, ',' for pl and '.' for any other language.
        fc.assert(fc.property(metersArb, langArb, (m, lang) => {
            const out = formatYanosikDistance(m, lang);
            const r = Math.round(m);
            if (r < 1000) {
                assert.strictEqual(out, r + ' m', 'below 1000 m expects whole meters for m=' + m);
                assert(/^\d{1,3} m$/.test(out), 'meter format must be "<int> m", got ' + out);
                return;
            }
            const km = /^(\d+)([.,])(\d) km$/.exec(out);
            assert(km, 'from 1000 m expects "<int><sep><digit> km" for m=' + m + ', got ' + JSON.stringify(out));
            assert.strictEqual(km[2], lang === 'pl' ? ',' : '.', 'decimal separator for lang=' + JSON.stringify(lang));
            assert.strictEqual(Number(km[1]) * 10 + Number(km[3]), Math.round(m / 100),
                'km value must equal round(m/100)/10 for m=' + m + ', got ' + out);
        }), { numRuns: PBT_MIN_RUNS });
        // Examples: threshold edge (fractional m in [999.5, 1000) takes the km branch) and invalid input.
        assert.strictEqual(formatYanosikDistance(650, 'pl'), '650 m');
        assert.strictEqual(formatYanosikDistance(999.4, 'pl'), '999 m');
        assert.strictEqual(formatYanosikDistance(999.5, 'pl'), '1,0 km');
        assert.strictEqual(formatYanosikDistance(999.5, 'en'), '1.0 km');
        assert.strictEqual(formatYanosikDistance(1100, 'pl'), '1,1 km');
        assert.strictEqual(formatYanosikDistance(1100, 'de'), '1.1 km', 'non-pl languages behave as en');
        [-1, NaN, Infinity, -Infinity, '650', null, undefined].forEach((bad) => {
            assert.strictEqual(formatYanosikDistance(bad, 'pl'), '', 'invalid distance ' + String(bad) + ' must format as empty');
        });

        // Feature: yanosik-alerts, Property 9: P-BARTEXT (Req 9.5, 9.6)
        fc.assert(fc.property(fc.string({ minLength: 1 }), metersArb, langArb, (name, m, lang) => {
            const expected = lang === 'pl'
                ? name + ' za ' + formatYanosikDistance(m, 'pl')
                : name + ' in ' + formatYanosikDistance(m, lang);
            assert.strictEqual(formatYanosikBarText(name, m, lang), expected,
                'bar text template for ' + JSON.stringify([name, m, lang]));
        }), { numRuns: PBT_MIN_RUNS });
        assert.strictEqual(formatYanosikBarText(shortName('speed_camera', 'pl'), 650, 'pl'), 'Fotoradar za 650 m');
        assert.strictEqual(formatYanosikBarText(shortName('speed_camera', 'en'), 650, 'en'), 'Speed camera in 650 m');
        assert.strictEqual(formatYanosikBarText(shortName('section_control', 'pl'), 1100, 'pl'), 'Pomiar odcinkowy za 1,1 km');
    });

    /* 41. Yanosik vision settings reconcile & mode properties (P-RECONCILE, P-MODE) */
    await test('Yanosik vision settings properties: toggles never both on, Waze wins, locks mirror the other toggle, total vision mode', () => {
        const fc = loadFastCheck();
        const { VISION_MODES, reconcileVisionSettings } = require(path.join(APP_DIR, 'vision_settings'));
        const STATE_KEYS = ['wazeEnabled', 'yanosikEnabled', 'wazeLocked', 'yanosikLocked', 'visionMode', 'changed'];
        const pick = (r) => {
            const o = {};
            STATE_KEYS.forEach((k) => { o[k] = r[k]; });
            return o;
        };
        // Input shapes the function accepts: plain values object (key present or omitted when
        // undefined) and a settings store with get(key). All shapes must reconcile identically.
        const shapes = (waze, yan) => {
            const plain = { wazeTurnEta: waze, yanosikAlerts: yan };
            const sparse = {};
            if (waze !== undefined) sparse.wazeTurnEta = waze;
            if (yan !== undefined) sparse.yanosikAlerts = yan;
            const store = { get(k) { return k === 'wazeTurnEta' ? waze : (k === 'yanosikAlerts' ? yan : undefined); } };
            return [plain, sparse, store];
        };
        const reconcileAll = (waze, yan) => {
            const results = shapes(waze, yan).map((s) => pick(reconcileVisionSettings(s)));
            results.slice(1).forEach((r, i) => assert.deepStrictEqual(r, results[0],
                'input shape #' + (i + 1) + ' must reconcile like the plain object for ' + JSON.stringify([waze, yan])));
            return results[0];
        };
        // Tri-state values from the spec plus arbitrary values (exact semantics: Waze on iff === true,
        // Yanosik requested iff !== false).
        const toggleArb = fc.oneof(fc.constantFrom(true, false, undefined), fc.anything());

        // Feature: yanosik-alerts, Property 1: P-RECONCILE (Req 2.1, 2.2, 2.3, 2.5)
        const assertReconcile = (r, wazeIn, yanIn, ctx) => {
            const wazeReq = wazeIn === true;
            const yanReq = yanIn !== false;
            assert(!(r.wazeEnabled && r.yanosikEnabled), 'both toggles must never be enabled ' + ctx);
            assert.strictEqual(r.wazeEnabled, wazeReq, 'Waze toggle must never be turned off by reconcile ' + ctx);
            if (wazeReq && yanReq) {
                assert.strictEqual(r.wazeEnabled, true, 'conflict must keep Waze ' + ctx);
                assert.strictEqual(r.yanosikEnabled, false, 'conflict must drop Yanosik ' + ctx);
                assert.strictEqual(r.changed, true, 'conflict must request persisting yanosikAlerts=false ' + ctx);
            } else {
                assert.strictEqual(r.changed, false, 'changed only on conflict ' + ctx);
                assert.strictEqual(r.yanosikEnabled, yanReq, 'non-conflicting Yanosik toggle must pass through ' + ctx);
            }
            assert.strictEqual(r.yanosikLocked, r.wazeEnabled, 'Yanosik toggle locked iff Waze on ' + ctx);
            assert.strictEqual(r.wazeLocked, r.yanosikEnabled, 'Waze toggle locked iff Yanosik on ' + ctx);
            assert.strictEqual(!r.wazeLocked && !r.yanosikLocked, !r.wazeEnabled && !r.yanosikEnabled,
                'both unlocked iff both disabled ' + ctx);
            // Idempotent: feeding the reconciled toggles back is a fixed point with nothing to persist.
            const again = reconcileAll(r.wazeEnabled, r.yanosikEnabled);
            assert.deepStrictEqual(again, Object.assign({}, r, { changed: false }), 'reconcile must be idempotent ' + ctx);
        };
        // Feature: yanosik-alerts, Property 2: P-MODE (Req 3.1, 3.2, 3.3)
        const assertMode = (r, ctx) => {
            assert(VISION_MODES.indexOf(r.visionMode) >= 0, 'visionMode must be one of ' + VISION_MODES.join('|') + ' ' + ctx);
            assert.strictEqual(r.visionMode === 'yanosik', r.yanosikEnabled, "'yanosik' iff yanosikEnabled " + ctx);
            assert.strictEqual(r.visionMode === 'off', !r.wazeEnabled && !r.yanosikEnabled, "'off' iff both disabled " + ctx);
            if (r.yanosikEnabled || (!r.wazeEnabled && !r.yanosikEnabled)) return;
            assert.strictEqual(r.visionMode, 'waze', "otherwise 'waze' " + ctx);
        };

        assert.deepStrictEqual(VISION_MODES.slice().sort(), ['off', 'waze', 'yanosik']);
        fc.assert(fc.property(toggleArb, toggleArb, (waze, yan) => {
            const ctx = 'for ' + fc.stringify([waze, yan]);
            const r = reconcileAll(waze, yan);
            assertReconcile(r, waze, yan, ctx);
            assertMode(r, ctx);
        }), { numRuns: PBT_MIN_RUNS });

        // Missing settings (null/undefined) behave as an empty store: Yanosik on, Waze off.
        [null, undefined, {}].forEach((s) => {
            const r = pick(reconcileVisionSettings(s));
            assert.deepStrictEqual(r, reconcileAll(undefined, undefined), 'empty settings ' + String(s));
            assertReconcile(r, undefined, undefined, 'for settings=' + String(s));
            assertMode(r, 'for settings=' + String(s));
        });

        // Exhaustive table over {true,false,undefined}^2: [waze, yan] -> [wazeEn, yanEn, wazeLk, yanLk, mode, changed].
        const T = true;
        const F = false;
        const U = undefined;
        const TABLE = [
            [T, T, T, F, F, T, 'waze', T],
            [T, F, T, F, F, T, 'waze', F],
            [T, U, T, F, F, T, 'waze', T],
            [F, T, F, T, T, F, 'yanosik', F],
            [F, F, F, F, F, F, 'off', F],
            [F, U, F, T, T, F, 'yanosik', F],
            [U, T, F, T, T, F, 'yanosik', F],
            [U, F, F, F, F, F, 'off', F],
            [U, U, F, T, T, F, 'yanosik', F],
        ];
        TABLE.forEach((row) => {
            assert.deepStrictEqual(reconcileAll(row[0], row[1]), {
                wazeEnabled: row[2],
                yanosikEnabled: row[3],
                wazeLocked: row[4],
                yanosikLocked: row[5],
                visionMode: row[6],
                changed: row[7],
            }, 'reconcile table row ' + JSON.stringify([String(row[0]), String(row[1])]));
        });
    });

    /* 42. Yanosik effectiveVisionMode PBT (P-EFFMODE) & VisionModeWriter lease test (Task 3.6) */
    await test('Yanosik effectiveVisionMode property (P-EFFMODE) and VisionModeWriter 2 s lease', () => {
        const fc = loadFastCheck();
        const {
            VISION_MODES, CONTROL_MODES, VISION_LEASE_REFRESH_MS,
            reconcileVisionSettings, effectiveVisionMode, VisionModeWriter,
        } = require(path.join(APP_DIR, 'vision_settings'));
        assert.deepStrictEqual(VISION_MODES.slice().sort(), ['off', 'waze', 'yanosik']);
        assert.deepStrictEqual(CONTROL_MODES.slice().sort(), ['off', 'waze', 'yanosik', 'yanosik_paused']);
        assert.strictEqual(VISION_LEASE_REFRESH_MS, 2000);

        const toggleArb = fc.oneof(fc.constantFrom(true, false, undefined), fc.anything());
        const gateArb = fc.constantFrom(true, false, undefined, null);

        // Feature: yanosik-alerts, Property 13: P-EFFMODE (Req 3.1, 3.2, 3.3, 3.14)
        fc.assert(fc.property(toggleArb, toggleArb, gateArb, gateArb, gateArb, (waze, yan, cockpitEnabled, carplayOnScreen, yanosikRelevant) => {
            const rec = reconcileVisionSettings({ wazeTurnEta: waze, yanosikAlerts: yan });
            const gates = { cockpitEnabled, carplayOnScreen, yanosikRelevant };
            const mode = effectiveVisionMode(rec, gates);
            const ctx = fc.stringify([waze, yan, gates]);
            assert(CONTROL_MODES.indexOf(mode) >= 0, 'effectiveVisionMode in CONTROL_MODES ' + ctx);
            if (cockpitEnabled === false) {
                assert.strictEqual(mode, 'off', 'cockpitEnabled===false forces off ' + ctx);
            }
            if (mode === 'yanosik' || mode === 'yanosik_paused') {
                assert.strictEqual(rec.yanosikEnabled, true, 'yanosik* only when yanosikEnabled ' + ctx);
            }
            if (mode === 'waze') {
                assert.strictEqual(rec.wazeEnabled, true, 'waze only when wazeEnabled ' + ctx);
            }
            if (mode === 'yanosik_paused') {
                assert.strictEqual(carplayOnScreen, false, 'yanosik_paused only when carplayOnScreen===false ' + ctx);
                assert.notStrictEqual(cockpitEnabled, false, 'yanosik_paused cannot override cockpitEnabled===false ' + ctx);
                assert.notStrictEqual(yanosikRelevant, false, 'yanosik_paused cannot override yanosikRelevant===false ' + ctx);
            }
            if (cockpitEnabled !== false && carplayOnScreen !== false && yanosikRelevant !== false) {
                assert.strictEqual(mode, rec.visionMode, 'non-false gates preserve visionMode ' + ctx);
            }
        }), { numRuns: PBT_MIN_RUNS });
        assert.strictEqual(effectiveVisionMode(null, {}), 'off');
        assert.strictEqual(effectiveVisionMode({ visionMode: 'bogus' }, {}), 'off');

        // VisionModeWriter lease test with injected clock & atomic writes (Req 3.15)
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmw-lease-test-'));
        try {
            const ctrlPath = path.join(tmpDir, 'cockpit-vision-mode');
            let nowMs = 10000;
            let writeCount = 0;
            let renameCount = 0;
            const spyFs = Object.create(fs);
            spyFs.writeFileSync = function (p, data, enc) { writeCount++; return fs.writeFileSync(p, data, enc); };
            spyFs.renameSync = function (a, b) { renameCount++; return fs.renameSync(a, b); };
            const logs = [];
            const writer = new VisionModeWriter({
                fs: spyFs,
                path: ctrlPath,
                now: () => nowMs,
                log: { info: (m) => logs.push(m), warn: (m) => logs.push('WARN:' + m) },
            });

            // 1. Initial write at t=10000
            assert.strictEqual(writer.write('yanosik'), true);
            assert.strictEqual(writeCount, 1);
            assert.strictEqual(renameCount, 1);
            assert.strictEqual(writer.lastWritten(), 'yanosik');
            assert.strictEqual(writer.lastWrittenAt(), 10000);
            assert.strictEqual(fs.readFileSync(ctrlPath, 'utf8'), 'yanosik\n');
            assert.deepStrictEqual(fs.readdirSync(tmpDir), ['cockpit-vision-mode'], 'atomic write leaves no tmp files');

            // 2. Calling every 250 ms before 2000 ms must NOT rewrite the file
            for (let step = 250; step < 2000; step += 250) {
                nowMs = 10000 + step;
                assert.strictEqual(writer.write('yanosik'), true);
                assert.strictEqual(writeCount, 1, 'no rewrite at +' + step + 'ms');
            }

            // 3. At +2000 ms the lease expires and rewrites silently
            nowMs = 12000;
            assert.strictEqual(writer.write('yanosik'), true);
            assert.strictEqual(writeCount, 2, 'lease refresh writes at +2000ms');
            assert.strictEqual(renameCount, 2);
            assert.strictEqual(writer.lastWrittenAt(), 12000);
            assert.strictEqual(logs.length, 1, 'lease refresh does not spam log');

            // 4. Changing mode writes immediately even 250 ms after last write
            nowMs = 12250;
            assert.strictEqual(writer.write('waze'), true);
            assert.strictEqual(writeCount, 3, 'mode change writes immediately');
            assert.strictEqual(fs.readFileSync(ctrlPath, 'utf8'), 'waze\n');
            assert.strictEqual(logs.length, 2, 'mode change is logged');

            // 5. Clock moving backwards forces a rewrite
            nowMs = 5000;
            assert.strictEqual(writer.write('waze'), true);
            assert.strictEqual(writeCount, 4, 'backwards clock refreshes lease');

            // 6. Unknown mode is rejected without touching the file
            assert.strictEqual(writer.write('invalid_mode'), false);
            assert.strictEqual(writeCount, 4);
            assert.strictEqual(fs.readFileSync(ctrlPath, 'utf8'), 'waze\n');
            assert.deepStrictEqual(fs.readdirSync(tmpDir), ['cockpit-vision-mode']);

            // 7. Failed write resets lastWritten() and cleans up temp file, then succeeds on retry
            let failNext = true;
            spyFs.renameSync = function (a, b) {
                if (failNext) {
                    failNext = false;
                    const err = new Error('simulated EACCES');
                    err.code = 'EACCES';
                    throw err;
                }
                renameCount++;
                return fs.renameSync(a, b);
            };
            assert.strictEqual(writer.write('yanosik_paused'), false);
            assert.strictEqual(writer.lastWritten(), null, 'failed write clears cached mode so next tick retries');
            assert.deepStrictEqual(fs.readdirSync(tmpDir), ['cockpit-vision-mode'], 'failed write unlinks tmp file');
            assert.strictEqual(writer.write('yanosik_paused'), true);
            assert.strictEqual(writer.lastWritten(), 'yanosik_paused');
            assert.strictEqual(fs.readFileSync(ctrlPath, 'utf8'), 'yanosik_paused\n');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    /* 43. Yanosik reckonStep & zero-drop PBT (P-RECKON, Task 4.3) */
    await test('Yanosik reckonStep monotonic non-increasing and 0 m drop property (P-RECKON)', () => {
        const fc = loadFastCheck();
        const { reckonStep, quantizeYanosikStep, YanosikTracker } = require(path.join(APP_DIR, 'yanosik_tracker'));

        // Feature: yanosik-alerts, Property 7: P-RECKON (Req 8.4, 8.5, 8.6)
        fc.assert(fc.property(
            fc.double({ min: 0, max: 100000, noNaN: true }),
            fc.double({ min: 0, max: 350, noNaN: true }),
            fc.array(fc.double({ min: 0, max: 10, noNaN: true }), { minLength: 1, maxLength: 25 }),
            (d0, vKmh, dts) => {
                let d = d0;
                for (let i = 0; i < dts.length; i++) {
                    const next = reckonStep(d, vKmh, dts[i]);
                    assert(isFinite(next) && next >= 0 && next <= d,
                        'reckon must satisfy 0 <= d\' <= d: prev=' + d + ' next=' + next + ' v=' + vKmh + ' dt=' + dts[i]);
                    assert(quantizeYanosikStep(d0, next) <= quantizeYanosikStep(d0, d));
                    d = next;
                }
            }
        ), { numRuns: PBT_MIN_RUNS });

        // Quantization invariants: 650 m counts 650->550->...->50->0; 1400 m counts 1400->1300->...->100->0
        assert.strictEqual(quantizeYanosikStep(650, 650), 650);
        assert.strictEqual(quantizeYanosikStep(650, 550.1), 650);
        assert.strictEqual(quantizeYanosikStep(650, 550), 550);
        assert.strictEqual(quantizeYanosikStep(650, 50.1), 150);
        assert.strictEqual(quantizeYanosikStep(650, 50), 50);
        assert.strictEqual(quantizeYanosikStep(650, 0.1), 50);
        assert.strictEqual(quantizeYanosikStep(650, 0), 0);
        assert.strictEqual(quantizeYanosikStep(1400, 1400), 1400);
        assert.strictEqual(quantizeYanosikStep(1400, 1300), 1300);
        assert.strictEqual(quantizeYanosikStep(1400, 1000), 1000);
        assert.strictEqual(quantizeYanosikStep(1400, 900), 900);
        assert.strictEqual(quantizeYanosikStep(1400, 100), 100);
        assert.strictEqual(quantizeYanosikStep(1400, 1), 100);
        assert.strictEqual(quantizeYanosikStep(1400, 0), 0);

        // Tracker drops Active_Alert only once driven distance reaches d0 (whether CarPlay visible or hidden)
        fc.assert(fc.property(
            fc.integer({ min: 10, max: 2000 }),
            fc.integer({ min: 20, max: 200 }),
            fc.boolean(),
            (d0, vKmh, keepPopupVisible) => {
                const trk = new YanosikTracker({ pollIntervalMs: 100000 });
                let wall = 1700000000000;
                let m = 1000;
                trk.feedRaw({
                    v: 1, ts_ms: wall, mode: 'yanosik',
                    carplay_visible: true, carplay_session: true, popup_visible: true,
                    category: 'speed_camera', dist_m: d0,
                }, m);
                const live = trk.snapshot(wall, m, vKmh, true);
                assert(live && live.distM === d0);

                const stepM = vKmh / 3.6;
                const stepsToZero = Math.ceil(d0 / stepM) + 2;
                let prev = d0;
                let dropped = false;
                for (let s = 1; s <= stepsToZero; s++) {
                    wall += 1000;
                    m += 1000;
                    trk.feedRaw({
                        v: 1, ts_ms: wall, mode: 'yanosik',
                        carplay_visible: keepPopupVisible, carplay_session: true, popup_visible: keepPopupVisible,
                        category: 'speed_camera', dist_m: keepPopupVisible ? d0 : -1,
                    }, m);
                    const snap = trk.snapshot(wall, m, vKmh, true);
                    if (!snap) {
                        dropped = true;
                        break;
                    }
                    assert(snap.distM <= prev, 'tracker distM must not grow during reckon');
                    prev = snap.distM;
                }
                assert.strictEqual(dropped, true, 'must drop Active_Alert only when driven distance reaches d0 (d0=' + d0 + ', v=' + vKmh + ')');
            }
        ), { numRuns: PBT_MIN_RUNS });

        // Edge cases: non-finite / negative inputs
        assert.strictEqual(reckonStep(-5, 50, 1), 0);
        assert.strictEqual(reckonStep(NaN, 50, 1), 0);
        assert.strictEqual(reckonStep(300, -10, 1), 300);
        assert.strictEqual(reckonStep(300, 50, -1), 300);
        assert.strictEqual(reckonStep(300, NaN, 1), 300);
    });

    /* 44. Yanosik Alert_Bar geometry PBT (P-BARSIZE, P-GEOM, Task 5.4) */
    await test('Yanosik Alert_Bar geometry properties (P-BARSIZE, P-GEOM): size scaling, slot clearance, flip above, centering, screen bounds', () => {
        const fc = loadFastCheck();
        const {
            computePanelTurnCardSlot, computeNativeMapTurnCardSlot, computeAlertBarRect,
            NATIVE_MAP_BOUNDS,
        } = require(path.join(APP_DIR, 'overlay_renderer'));

        const SCALES = [0.85, 1.0, 1.15, 1.30];
        const scaleArb = fc.constantFrom.apply(fc, SCALES);
        const contentWArb = fc.oneof(
            fc.integer({ min: 0, max: 2400 }),
            fc.double({ min: -100, max: 2600, noNaN: true }),
            fc.constantFrom(NaN, Infinity, -Infinity, undefined)
        );
        const rectsOverlap = (a, b) => (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h);

        // Feature: yanosik-alerts, Property 10: P-BARSIZE (Req 9.11, 9.12)
        fc.assert(fc.property(scaleArb, contentWArb, (sc, cw) => {
            const slot = { x: 760, y: 18, w: Math.round(400 * sc), h: Math.round(96 * sc) };
            const bar = computeAlertBarRect(slot, sc, cw, 0, 0);
            assert.strictEqual(bar.h, Math.round(92 * sc), 'height must be round(92*scale)');
            assert(bar.w >= Math.round(600 * sc) && bar.w <= Math.round(1280 * sc),
                'width ' + bar.w + ' must be in [' + Math.round(600 * sc) + ',' + Math.round(1280 * sc) + ']');
            const barMap = computeAlertBarRect({ x: 354, y: 12, w: Math.round(380 * sc), h: Math.round(90 * sc) }, sc, cw, 0, 0, NATIVE_MAP_BOUNDS);
            assert.strictEqual(barMap.h, Math.round(92 * sc));
            assert(barMap.w >= Math.round(600 * sc) && barMap.w <= Math.min(NATIVE_MAP_BOUNDS.w, Math.round(1280 * sc)));
        }), { numRuns: PBT_MIN_RUNS });

        // Feature: yanosik-alerts, Property 11: P-GEOM (Req 9.14, 9.15)
        const emptyLayout = { widgets: {}, customKeys: {} };
        const assertGeom = (slot, sc, cw, nx, ny, bounds, allowPanelCenterStrict, ctx) => {
            const bw = bounds ? bounds.w : 1920;
            const bh = bounds ? bounds.h : 720;
            const bar = computeAlertBarRect(slot, sc, cw, nx, ny, bounds);
            const gap = Math.round(8 * sc);
            const h = Math.round(92 * sc);
            assert.strictEqual(rectsOverlap(bar, slot), false, 'bar must never overlap slot ' + ctx + ' bar=' + JSON.stringify(bar) + ' slot=' + JSON.stringify(slot));
            assert(bar.x >= 0 && bar.y >= 0 && bar.x + bar.w <= bw && bar.y + bar.h <= bh,
                'bar must stay within [0,' + bw + ']x[0,' + bh + '] ' + ctx + ' bar=' + JSON.stringify(bar));

            const belowMinY = slot.y + slot.h + gap;
            if (belowMinY + h <= bh) {
                assert.strictEqual(bar.placement, 'below', 'fits below -> placement=below ' + ctx);
                assert.strictEqual(bar.y, Math.min(belowMinY + ny, bh - h), 'below y with clamped nudgeY ' + ctx);
            } else {
                assert.strictEqual(bar.placement, 'above', 'no room below -> placement=above ' + ctx);
                assert.strictEqual(bar.y, slot.y - gap - h, 'above y ignores nudgeY ' + ctx);
            }

            const centeredX = slot.x + Math.round(slot.w / 2) - Math.round(bar.w / 2);
            const expectedX = Math.max(0, Math.min(bw - bar.w, centeredX + nx));
            assert.strictEqual(bar.x, expectedX, 'horizontal centering + nudgeX + clamp ' + ctx);
            if (allowPanelCenterStrict && nx === 0) {
                assert.strictEqual(bar.x, centeredX, 'un-nudged center panel slot never engages edge clamp ' + ctx);
            }
        };

        fc.assert(fc.property(
            scaleArb,
            fc.integer({ min: -520, max: 520 }),
            fc.integer({ min: -18, max: 500 }),
            fc.integer({ min: -12, max: 12 }),
            fc.integer({ min: -12, max: 12 }),
            fc.integer({ min: -520, max: 520 }),
            fc.integer({ min: 0, max: 400 }),
            fc.integer({ min: 400, max: 1600 }),
            (sc, tcNx, tcNy, cx, cy, bNx, bNy, cw) => {
                const s = { turnCardNudgeX: tcNx, turnCardNudgeY: tcNy };
                const panelSlot = computePanelTurnCardSlot(s, emptyLayout, sc, cx, cy);
                assertGeom(panelSlot, sc, cw, bNx, bNy, null, false, 'panel');
                const centerSlot = computePanelTurnCardSlot({ turnCardNudgeX: 0, turnCardNudgeY: tcNy }, emptyLayout, sc, cx, cy);
                assertGeom(centerSlot, sc, cw, 0, bNy, null, true, 'panel-center-nx0');

                const mapSlot = computeNativeMapTurnCardSlot(s, sc, cx, cy);
                assertGeom(mapSlot, sc, cw, bNx, bNy, NATIVE_MAP_BOUNDS, false, 'native-map');
            }
        ), { numRuns: PBT_MIN_RUNS });

        // Edge-case examples: custom layout slot near right edge and low slot flipping above
        const edgeLayout = { widgets: { guidance_turn_card: { x: 1620, y: 20, w: 300, h: 96 } }, customKeys: { guidance_turn_card: true } };
        const edgeSlot = computePanelTurnCardSlot({}, edgeLayout, 1.0, 0, 0);
        const edgeBar = computeAlertBarRect(edgeSlot, 1.0, 800, 0, 0);
        assert.strictEqual(edgeBar.x + edgeBar.w, 1920, 'custom edge slot clamps bar inside right screen border');
        assert.strictEqual(rectsOverlap(edgeBar, edgeSlot), false);

        const lowSlot = computePanelTurnCardSlot({ turnCardNudgeY: 500 }, emptyLayout, 1.30, 0, 12);
        const lowBar = computeAlertBarRect(lowSlot, 1.30, 840, 0, 300);
        assert.strictEqual(lowBar.placement, 'above', 'nudged-low turn card flips Alert_Bar above slot');
        assert.strictEqual(lowBar.y + lowBar.h + Math.round(8 * 1.30), lowSlot.y);

        const lowMapSlot = computeNativeMapTurnCardSlot({ turnCardNudgeY: 400 }, 1.0, 0, 0);
        const lowMapBar = computeAlertBarRect(lowMapSlot, 1.0, 720, 0, 100, NATIVE_MAP_BOUNDS);
        assert.strictEqual(lowMapBar.placement, 'above', 'low native map turn card flips Alert_Bar above slot');
        assert.strictEqual(lowMapBar.y + lowMapBar.h + 8, lowMapSlot.y);
    });

    /* 45. Yanosik Alert_Bar render tests (Task 5.5) */
    await test('Yanosik Alert_Bar render: element order, colors, turnCardPlate, Card_Context, routeOn independence, panel & native map', () => {
        const {
            OverlayRenderer, layoutYanosikBar, computePanelTurnCardSlot, computeNativeMapTurnCardSlot,
        } = require(path.join(APP_DIR, 'overlay_renderer'));
        const { setLanguage, getLanguage } = require(path.join(KIT_RT, 'i18n'));
        const prevLang = getLanguage();
        try {
            setLanguage('pl');
            const r = new OverlayRenderer({ allowPanel: true });
            const baseModel = (yanAlert, extraTel) => ({
                units: unitsMod.METRIC_PRESET,
                profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, alert: null },
                efficiency: { fuelLPer100km: 7.2 },
                telemetry: Object.assign({
                    speedKmh: 70, rpm: 2000, stage: 'D', program: 'D', gear: 5,
                    navRouteActive: false, hudNav: null,
                    yanosikAlert: yanAlert,
                }, extraTel || {}),
            });
            const alert650 = { category: 'speed_camera', shortName: 'Fotoradar', distM: 650, carplayVisible: true, src: 'yanosik' };
            const baseSet = { enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: false, yanosikAlerts: true, turnCardPlate: 'glass_light' };

            // 1. Shown when yanosikEnabled, Active_Alert and Card_Context even with routeOn=false and turn card hidden (Req 9.1, 9.2, 9.14)
            r.render(baseModel(alert650), baseSet, 1000);
            assert.strictEqual(r.lastSummary.showPanelYanosikBar, true);
            assert.strictEqual(r.lastSummary.showClusterTurnCard, false, 'turn card hidden while routeOn=false');
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, true);
            assert.ok(r.lastSummary.yanosikBarRect, 'lastSummary.yanosikBarRect must be populated after render()');
            assert.deepStrictEqual(r.lastSummary.yanosikBarRect, r.layers.yanosik_alert_bar.barRect);
            const expectedSlot = computePanelTurnCardSlot(baseSet, r.layoutStore.get(1000), 1.0, 0, 0);
            assert.strictEqual(r.lastSummary.yanosikBarRect.y, expectedSlot.y + expectedSlot.h + 8);
            assert.strictEqual(r.lastSummary.yanosikBarRect.h, 92);

            // Also stays visible when routeOn=true (Req 9.2)
            r.render(baseModel(alert650, { navRouteActive: true }), baseSet, 1200);
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, true);

            // 2. Verify element order, 2x size metrics, white Short_Name, amber distance, and turnCardPlate background on canvas (Req 9.4, 9.7, 9.8, 9.13)
            const lay = r.layers.yanosik_alert_bar;
            const bar = lay.barRect;
            const boxX = Math.round((lay.cv.w - bar.w) / 2);
            const L = layoutYanosikBar(lay.cv, alert650, 1.0, 'pl', bar.w);
            assert.strictEqual(L.fontSize, 44, 'font size doubled to 44 px at 100% scale');
            assert.strictEqual(L.m.markSize, 52, 'Yanosik mark size doubled to 52 px');
            assert.strictEqual(L.m.iconSize, 60, 'Event_Icon size doubled to 60 px');
            assert(L.markX < L.iconX && L.iconX < L.sepX && L.sepX < L.textX,
                'left-to-right element order: source mark -> Event_Icon -> separator -> text');
            assert.strictEqual(L.lead, 'Fotoradar za ');
            assert.strictEqual(L.dist, '650 m');

            const sampleBand = (x0, x1) => {
                let white = 0;
                let dark = 0;
                let red = 0;
                let amber = 0;
                let colored = 0;
                let opaqueBg = 0;
                for (let y = 2; y < lay.cv.h - 2; y++) {
                    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(lay.cv.w, Math.ceil(x1)); x++) {
                        const o = (y * lay.cv.w + x) * 4;
                        const rr = lay.cv.d[o], gg = lay.cv.d[o + 1], bb = lay.cv.d[o + 2], aa = lay.cv.d[o + 3];
                        if (aa > 40) opaqueBg++;
                        if (aa > 160 && rr > 190 && gg > 190 && bb > 190) white++;
                        if (aa > 200 && rr < 45 && gg < 45 && bb < 45) dark++;
                        if (aa > 180 && rr > 140 && gg < 70 && bb < 70) red++;
                        if (aa > 160 && rr > 200 && gg > 130 && gg < 210 && bb < 110) amber++;
                        if (aa > 160 && rr > 200 && gg > 160 && bb < 80) colored++; // yellow speed_camera circle
                    }
                }
                return { white, dark, red, amber, colored, opaqueBg };
            };
            const markStats = sampleBand(boxX + L.markX, boxX + L.markX + L.m.markSize);
            const iconStats = sampleBand(boxX + L.iconX, boxX + L.iconX + L.m.iconSize);
            const leadStats = sampleBand(boxX + L.textX, boxX + L.textX + L.leadW - 2);
            const distStats = sampleBand(boxX + L.textX + L.leadW, boxX + L.textX + L.leadW + L.distW + 2);
            assert(markStats.opaqueBg > 50, 'Yanosik source mark pixels must be drawn');
            assert(markStats.white > 500 && markStats.dark > 80 && markStats.red > 30,
                'Yanosik source mark must use day-mode white tile with dark ring and red dart: ' + JSON.stringify(markStats));
            assert(iconStats.colored > 80, 'Event_Icon yellow disk must be drawn for speed_camera');
            assert(leadStats.white > 40 && leadStats.amber === 0, 'Short_Name lead must be white, not amber: ' + JSON.stringify(leadStats));
            assert(distStats.amber > 25 && distStats.white === 0, 'distance must be amber (#ffb347), not white: ' + JSON.stringify(distStats));

            // Outside `box` on wide canvas stays transparent; inside `box` background reflects turnCardPlate
            const bgAlpha = (plate) => {
                r.render(baseModel(alert650), Object.assign({}, baseSet, { turnCardPlate: plate }), 1300);
                const cv = r.layers.yanosik_alert_bar.cv;
                const bx = Math.round((cv.w - r.layers.yanosik_alert_bar.barRect.w) / 2);
                const o = (5 * cv.w + (bx + Math.round(r.layers.yanosik_alert_bar.barRect.w / 2))) * 4;
                const outO = (5 * cv.w + 0) * 4;
                assert.strictEqual(cv.d[outO + 3], 0, 'pixels outside bar box must stay transparent');
                return cv.d[o + 3];
            };
            const aLight = bgAlpha('glass_light');
            const aFrost = bgAlpha('glass_frost');
            const aNone = bgAlpha('none');
            assert(aLight >= 80 && aLight <= 140, 'glass_light plate alpha expected 80..140, got ' + aLight);
            assert(aFrost > aLight, 'glass_frost plate must differ from glass_light (' + aFrost + ' vs ' + aLight + ')');
            assert.strictEqual(aNone, 0, 'turnCardPlate=none must leave bar background transparent');

            // 3. Updating distance / category / language refreshes bar within 500 ms (Req 9.17)
            setLanguage('en');
            r.render(baseModel({ category: 'section_control', distM: 1100, src: 'yanosik' }), baseSet, 1500);
            assert(r.layers.yanosik_alert_bar._renderedKey.indexOf('section_control|1.1 km|en|') === 0,
                'render key must reflect updated category, distance and language: ' + r.layers.yanosik_alert_bar._renderedKey);

            // 3b. unmarked_police renders white Event_Icon disk with dark car symbol (nieoznakowani.JPG parity)
            setLanguage('pl');
            const unmarked = { category: 'unmarked_police', distM: 2900, src: 'yanosik' };
            r.render(baseModel(unmarked), baseSet, 1600);
            assert(r.layers.yanosik_alert_bar._renderedKey.indexOf('unmarked_police|2,9 km|pl|') === 0,
                'unmarked_police render key: ' + r.layers.yanosik_alert_bar._renderedKey);
            {
                const cvU = r.layers.yanosik_alert_bar.cv;
                const barU = r.layers.yanosik_alert_bar.barRect;
                const bxU = Math.round((cvU.w - barU.w) / 2);
                const Lu = layoutYanosikBar(cvU, unmarked, 1.0, 'pl', barU.w);
                let brightNeutral = 0, darkGlyph = 0;
                for (let y = 10; y < cvU.h - 10; y++) {
                    for (let x = bxU + Lu.iconX + 6; x < bxU + Lu.iconX + Lu.m.iconSize - 6; x++) {
                        const o = (y * cvU.w + x) * 4;
                        const rr = cvU.d[o], gg = cvU.d[o + 1], bb = cvU.d[o + 2], aa = cvU.d[o + 3];
                        if (aa > 200 && rr > 205 && gg > 205 && bb > 205) brightNeutral++;
                        if (aa > 200 && rr < 60 && gg < 60 && bb < 60) darkGlyph++;
                    }
                }
                assert(brightNeutral > 200 && darkGlyph > 50,
                    'unmarked_police Event_Icon must render white circle with dark glyph (bright=' + brightNeutral + ', dark=' + darkGlyph + ')');
            }

            // 3c. accident renders Yanosik red circle (237,52,43) with white colliding-cars glyph
            const accident450 = { category: 'accident', distM: 450, src: 'yanosik' };
            r.render(baseModel(accident450), baseSet, 1650);
            assert(r.layers.yanosik_alert_bar._renderedKey.indexOf('accident|450 m|pl|') === 0,
                'accident render key: ' + r.layers.yanosik_alert_bar._renderedKey);
            {
                const cvA = r.layers.yanosik_alert_bar.cv;
                const barA = r.layers.yanosik_alert_bar.barRect;
                const bxA = Math.round((cvA.w - barA.w) / 2);
                const La = layoutYanosikBar(cvA, accident450, 1.0, 'pl', barA.w);
                let redDisk = 0, whiteCollision = 0;
                for (let y = 10; y < cvA.h - 10; y++) {
                    for (let x = bxA + La.iconX + 4; x < bxA + La.iconX + La.m.iconSize - 4; x++) {
                        const o = (y * cvA.w + x) * 4;
                        const rr = cvA.d[o], gg = cvA.d[o + 1], bb = cvA.d[o + 2], aa = cvA.d[o + 3];
                        if (aa > 200 && rr > 210 && gg >= 35 && gg <= 75 && bb < 65) redDisk++;
                        if (aa > 200 && rr > 220 && gg > 220 && bb > 220) whiteCollision++;
                    }
                }
                assert(redDisk > 800 && whiteCollision > 250,
                    'accident Event_Icon must render Yanosik red circle with white colliding-cars glyph (red=' + redDisk + ', white=' + whiteCollision + ')');
            }

            // 4. Native map mode (0x100) renders map_yanosik_alert_bar and hides panel bar
            r.render(baseModel(alert650), Object.assign({}, baseSet, { mapHostMode: 'native' }), 1700);
            assert.strictEqual(r.lastSummary.showPanelYanosikBar, false);
            assert.strictEqual(r.lastSummary.showNativeMapYanosikBar, true);
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, false);
            assert.strictEqual(r.layers.map_yanosik_alert_bar.visible, true);
            assert.deepStrictEqual(r.lastSummary.mapYanosikBarRect, r.layers.map_yanosik_alert_bar.barRect);
            const mapSlot = computeNativeMapTurnCardSlot(baseSet, 1.0, 0, 0);
            assert.strictEqual(r.lastSummary.mapYanosikBarRect.y, mapSlot.y + mapSlot.h + 8);

            // 5. Card_Context gating & withdrawal hide the bar (Req 1.4, 9.3, 9.16)
            [
                ['HUD only', baseModel(alert650), Object.assign({}, baseSet, { displayTarget: 'hud' })],
                ['Phone call active', baseModel(alert650, { callActive: true, callHoldActive: true }), baseSet],
                ['Cockpit+ disabled', baseModel(alert650), Object.assign({}, baseSet, { enabled: false })],
                ['Waze conflict (Waze wins)', baseModel(alert650), Object.assign({}, baseSet, { wazeTurnEta: true, yanosikAlerts: true })],
                ['Active_Alert removed', baseModel(null), baseSet],
            ].forEach(([label, m, s]) => {
                r.render(m, s, 2000);
                assert.strictEqual(r.lastSummary.showPanelYanosikBar, false, label + ': panel bar hidden');
                assert.strictEqual(r.lastSummary.showNativeMapYanosikBar, false, label + ': map bar hidden');
                assert.strictEqual(r.layers.yanosik_alert_bar.visible, false, label + ': panel layer hidden');
                assert.strictEqual(r.layers.map_yanosik_alert_bar.visible, false, label + ': map layer hidden');
            });
            r.close();
        } finally {
            setLanguage(prevLang);
        }
    });

    /* 46. Yanosik Position_Studio & clamp PBT (P-POSCLAMP, Tasks 6.1, 6.2, 6.3) */
    await test('Yanosik Position_Studio settings, previewYanosikBar, RHMI string limit, and P-POSCLAMP property', () => {
        const fc = loadFastCheck();
        const {
            OverlayRenderer, clampAlertBarNudge, computeAlertBarRect, computePanelTurnCardSlot,
        } = require(path.join(APP_DIR, 'overlay_renderer'));
        const { setLanguage, getLanguage } = require(path.join(KIT_RT, 'i18n'));

        // Feature: yanosik-alerts, Property 12: P-POSCLAMP (Req 10.2, 10.3)
        const numOrJunkArb = fc.oneof(
            fc.integer({ min: -5000, max: 5000 }),
            fc.double({ min: -5000, max: 5000, noNaN: true }),
            fc.constantFrom(NaN, Infinity, -Infinity, undefined, null, '120', '')
        );
        const baseSlot = computePanelTurnCardSlot({}, { widgets: {}, customKeys: {} }, 1.0, 0, 0);
        const baseRect = computeAlertBarRect(baseSlot, 1.0, 720, 0, 0);
        fc.assert(fc.property(numOrJunkArb, numOrJunkArb, (x, y) => {
            const c = clampAlertBarNudge(x, y);
            assert(Number.isInteger(c.x) && c.x >= -520 && c.x <= 520, 'clamped X in [-520,520]: ' + JSON.stringify(c));
            assert(Number.isInteger(c.y) && c.y >= 0 && c.y <= 400, 'clamped Y in [0,400]: ' + JSON.stringify(c));
            assert.deepStrictEqual(clampAlertBarNudge(c.x, c.y), c, 'clampAlertBarNudge must be idempotent');
            const nudged = computeAlertBarRect(baseSlot, 1.0, 720, x, y);
            const fromClamped = computeAlertBarRect(baseSlot, 1.0, 720, c.x, c.y);
            assert.deepStrictEqual(nudged, fromClamped, 'rect uses clamped nudge');
            assert.strictEqual(nudged.x, baseRect.x + c.x, 'final x = base x + clamped.x for default panel slot');
            assert.strictEqual(nudged.y, baseRect.y + c.y, 'final y = base y + clamped.y for default panel slot');
        }), { numRuns: PBT_MIN_RUNS });

        // app.json settings & RHMI 1024 string pool check
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const nxSet = appSpec.settings.find((x) => x.key === 'yanosikBarNudgeX');
        const nySet = appSpec.settings.find((x) => x.key === 'yanosikBarNudgeY');
        const ptSet = appSpec.settings.find((x) => x.key === 'posTarget');
        assert(nxSet && nxSet.type === 'number' && nxSet.default === 0, 'yanosikBarNudgeX must exist in app.json');
        assert(nySet && nySet.type === 'number' && nySet.default === 0, 'yanosikBarNudgeY must exist in app.json');
        assert(ptSet && ptSet.options.some((o) => o[0] === 'yanosik_bar' && o[1] === 'Ostrzeżenie Yanosik'),
            'posTarget must expose yanosik_bar ("Ostrzeżenie Yanosik")');
        const distTexts = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'variantGroups', 'Common', 'texts', 'en_US.json');
        if (fs.existsSync(distTexts)) {
            const strs = JSON.parse(fs.readFileSync(distTexts, 'utf8'));
            const keys = Object.keys(strs);
            const vals = Object.values(strs);
            assert(keys.length <= 1024, 'RHMI string table must stay <= 1024 entries (got ' + keys.length + ')');
            assert(vals.includes('Ostrzeżenie Yanosik'), 'RHMI strings must include Ostrzeżenie Yanosik');
        }

        // Preview bar rendering when Position_Studio is open with yanosik_bar and no Active_Alert (Req 10.5)
        const prevLang = getLanguage();
        try {
            setLanguage('pl');
            const r = new OverlayRenderer({ allowPanel: true });
            const baseModel = (previewYanosikBar, yanosikAlert) => ({
                units: unitsMod.METRIC_PRESET,
                profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, alert: null },
                efficiency: { fuelLPer100km: 7.2 },
                previewYanosikBar,
                telemetry: { speedKmh: 50, rpm: 1800, stage: 'D', program: 'D', gear: 4, yanosikAlert },
            });
            // Works even when yanosikAlerts is off while positioning in studio
            r.render(baseModel(true, null), {
                enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: true, yanosikAlerts: false,
                yanosikBarNudgeX: 0, yanosikBarNudgeY: 0,
            }, 900);
            const unnudgedRect = Object.assign({}, r.lastSummary.yanosikBarRect);
            r.render(baseModel(true, null), {
                enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: true, yanosikAlerts: false,
                yanosikBarNudgeX: 40, yanosikBarNudgeY: 20,
            }, 1000);
            assert.strictEqual(r.lastSummary.previewYanosikBar, true);
            assert.strictEqual(r.lastSummary.showPanelYanosikBar, true);
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, true);
            assert(r.layers.yanosik_alert_bar._renderedKey.indexOf('speed_camera|650 m|pl|') === 0,
                'preview must render Fotoradar za 650 m: ' + r.layers.yanosik_alert_bar._renderedKey);
            assert.strictEqual(r.lastSummary.yanosikBarRect.x, unnudgedRect.x + 40);
            assert.strictEqual(r.lastSummary.yanosikBarRect.y, unnudgedRect.y + 20);

            // Real Active_Alert takes precedence over preview
            r.render(baseModel(true, { category: 'inspection', distM: 300, src: 'yanosik' }), {
                enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: false, yanosikAlerts: true,
                yanosikBarNudgeX: 40, yanosikBarNudgeY: 20,
            }, 1200);
            assert.strictEqual(r.lastSummary.previewYanosikBar, false);
            assert(r.layers.yanosik_alert_bar._renderedKey.indexOf('inspection|300 m|pl|') === 0);

            // Closing Position_Studio hides the preview bar
            r.render(baseModel(false, null), {
                enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: false, yanosikAlerts: true,
            }, 1400);
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, false);
            r.close();
        } finally {
            setLanguage(prevLang);
        }
    });

    /* 47. Yanosik diagnostics row & yanosik_diag logging (Tasks 9.1, 9.2) */
    await test('Yanosik diagnostics: DIAG_YANOSIK row, blocked_by_waze, service_unsupported (10 s), and 15 s yanosik_diag logging', () => {
        const { VisionModeWriter } = require(path.join(APP_DIR, 'vision_settings'));
        const { YanosikTracker, resolveYanosikDiagReason, formatYanosikDiagRow } = require(path.join(APP_DIR, 'yanosik_tracker'));

        // 1. app.json & built RHMI contain DIAG_YANOSIK
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const diagScreen = appSpec.screens.find((sc) => sc.name === 'DIAG');
        const diagYanItem = diagScreen && diagScreen.items.find((it) => Array.isArray(it) && it[1] === 'DIAG_YANOSIK');
        assert(diagYanItem && diagYanItem[0] === 'tworow' && diagYanItem[2] === 'Diagnostyka Yanosik: odczyt ostrzeżeń',
            'DIAG screen must include DIAG_YANOSIK tworow');
        const distUiDesc = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'uiDescriptions', 'ID7', 'uiDescription.json');
        const distTexts = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'variantGroups', 'Common', 'texts', 'en_US.json');
        if (fs.existsSync(distUiDesc) && fs.existsSync(distTexts)) {
            assert(fs.readFileSync(distUiDesc, 'utf8').indexOf('DIAG_YANOSIK') >= 0, 'uiDescription.json must include DIAG_YANOSIK');
            const strs = Object.values(JSON.parse(fs.readFileSync(distTexts, 'utf8')));
            assert(strs.includes('Diagnostyka Yanosik: odczyt ostrzeżeń'), 'RHMI strings must include DIAG_YANOSIK label');
            assert(strs.length <= 1024, 'RHMI strings must stay <= 1024');
        }

        // 2. VisionModeWriter modeAgeMs survives 2 s lease refreshes and triggers service_unsupported after 10 s
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yan-diag-test-'));
        try {
            let clk = 1000;
            const vmw = new VisionModeWriter({ path: path.join(tmpDir, 'vm'), now: () => clk });
            vmw.write('yanosik');
            assert.strictEqual(vmw.modeAgeMs(), 0);
            clk += 2000;
            vmw.write('yanosik'); // lease refresh must not reset modeAgeMs
            assert.strictEqual(vmw.modeAgeMs(), 2000);
            clk += 7999; // 9999 ms total
            assert.strictEqual(resolveYanosikDiagReason({ readState: 'missing', reason: 'missing' }, { wazeEnabled: false, yanosikEnabled: true }, 'yanosik', vmw.modeAgeMs()),
                'missing', 'under 10 s keeps missing reason');
            clk += 1; // 10000 ms total
            assert.strictEqual(resolveYanosikDiagReason({ readState: 'missing', reason: 'missing' }, { wazeEnabled: false, yanosikEnabled: true }, 'yanosik', vmw.modeAgeMs()),
                'service_unsupported', '10 s after mode=yanosik without state file reports service_unsupported');
            vmw.write('waze');
            assert.strictEqual(vmw.modeAgeMs(), 0, 'changing mode resets modeAgeMs');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }

        // 3. Reason priorities & row formatting (Req 11.3, 11.4)
        assert.strictEqual(resolveYanosikDiagReason({ readState: 'disabled_by_setting' }, { wazeEnabled: true, yanosikEnabled: false }, 'waze', 20000),
            'blocked_by_waze');
        assert.strictEqual(resolveYanosikDiagReason({ readState: 'ok', active: false, paused: true, pauseReason: 'carplay_not_on_screen', reason: 'no_popup' },
            { wazeEnabled: false, yanosikEnabled: true }, 'yanosik', 5000), 'carplay_not_on_screen');
        const fmt = formatYanosikDiagRow({
            readState: 'ok', reason: 'ready', mode: 'yanosik', captureStatus: 'streaming', captureFrames: 77,
            carplayVisible: true, carplaySession: true, paused: false, pauseReason: '', popupVisible: true,
            category: 'speed_camera', distM: 650, active: true,
        }, { wazeEnabled: false, yanosikEnabled: true }, 'yanosik', 3000, true);
        assert.strictEqual(fmt.row1, 'Yanosik ok (mode=yanosik): ready');
        assert.strictEqual(fmt.row2, 'cap=streaming frames=77 | cp=1 sess=1 pop=1 | alert=speed_camera 650m | UI bar=1');

        // 4. yanosik_diag logging on state change & every 15 s while active (Req 11.6, 11.7)
        const logs = [];
        const tmpAlertDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yan-log-test-'));
        try {
            const alertPath = path.join(tmpAlertDir, 'yanosik_alert.json');
            const trk = new YanosikTracker({
                alertPath,
                pollIntervalMs: 100,
                log: { info: (m) => logs.push(m) },
            });
            let wall = 1700000000000;
            let m = 1000;
            // Disabled initial -> logs once, steady disabled -> no repeat
            trk.snapshot(wall, m, 50, false);
            assert.strictEqual(logs.length, 1);
            assert(logs[0].indexOf('yanosik_diag: ') === 0);
            m += 20000; wall += 20000;
            trk.snapshot(wall, m, 50, false);
            assert.strictEqual(logs.length, 1, 'steady disabled must not repeat yanosik_diag');

            // Enabled with missing file -> logs state change; steady missing does not repeat
            m += 250; wall += 250;
            trk.snapshot(wall, m, 50, true);
            assert.strictEqual(logs.length, 2);
            assert.strictEqual(JSON.parse(logs[1].slice('yanosik_diag: '.length)).reason, 'missing');
            m += 16000; wall += 16000;
            trk.snapshot(wall, m, 50, true);
            assert.strictEqual(logs.length, 2, 'inactive missing state must not repeat every 15 s');

            // Live alert -> logs transition to ready, repeats every 15 s during reckon without spamming every 250 ms
            fs.writeFileSync(alertPath, JSON.stringify({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                paused: false, pause_reason: '', capture_state: 6, capture_frames: 10, capture_age_ms: 50,
                popup_visible: true, layout: 1, category: 'speed_camera', dist_m: 800, title_raw: 'Fotoradar',
            }));
            m += 250; wall += 250;
            trk.snapshot(wall, m, 54, true);
            assert.strictEqual(logs.length, 3);
            assert.strictEqual(JSON.parse(logs[2].slice('yanosik_diag: '.length)).reason, 'ready');

            // Background reckon: transition live -> reckon logs once, then stays silent for < 15 s, repeats at +15 s
            fs.writeFileSync(alertPath, JSON.stringify({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false, carplay_session: true,
                paused: true, pause_reason: 'carplay_not_on_screen', capture_state: 0, capture_frames: 13, capture_age_ms: 500,
                popup_visible: false, layout: 0, category: 'speed_camera', dist_m: 800, title_raw: '',
            }));
            m += 250; wall += 250;
            trk.snapshot(wall, m, 54, true);
            assert.strictEqual(logs.length, 4, 'entering reckon logs state change');
            const reckonStartM = m;
            for (let k = 0; k < 20; k++) {
                m += 500; wall += 500;
                trk.snapshot(wall, m, 54, true);
            }
            assert.strictEqual(logs.length, 4, 'reckon dist changes within 15 s must not spam yanosik_diag');
            m = reckonStartM + 15000;
            wall += 5000;
            fs.writeFileSync(alertPath, JSON.stringify({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false, carplay_session: true,
                paused: true, pause_reason: 'carplay_not_on_screen', capture_state: 0, capture_frames: 13, capture_age_ms: 500,
                popup_visible: false, layout: 0, category: 'speed_camera', dist_m: 800, title_raw: '',
            }));
            trk.snapshot(wall, m, 54, true);
            assert.strictEqual(logs.length, 5, 'active alert must repeat yanosik_diag after 15 s');
        } finally {
            fs.rmSync(tmpAlertDir, { recursive: true, force: true });
        }
    });

    /* 48. YanosikTracker FSM: 100 m speedometer countdown, static-popup resilience & file tolerance */
    await test('YanosikTracker: 100 m speedometer countdown (1.4 km & 650 m), static popup handling, carplay_session, and 12 s error tolerance', () => {
        const { YanosikTracker, STALE_FILE_MS } = require(path.join(APP_DIR, 'yanosik_tracker'));
        const { formatYanosikDistance } = require(path.join(APP_DIR, 'yanosik_format'));
        const { setLanguage, getLanguage } = require(path.join(KIT_RT, 'i18n'));
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yan-tracker-test-'));
        const prevLang = getLanguage();
        try {
            setLanguage('pl');
            const alertPath = path.join(tmpDir, 'yanosik_alert.json');
            const writeAlert = (obj) => fs.writeFileSync(alertPath, JSON.stringify(obj), 'utf8');
            const trk = new YanosikTracker({ alertPath, pollIntervalMs: 100 });
            let wall = 1700000100000;
            let m = 5000;

            // 1. enabled=false skips file reading completely (Req 8.3)
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_camera', dist_m: 650,
            });
            assert.strictEqual(trk.snapshot(wall, m, 50, false), null);
            assert.strictEqual(trk.readState, 'not_read', 'disabled tracker must not read file');
            assert.strictEqual(trk.diagnostics(m).reason, 'disabled_by_setting');

            // 2. Live popup publishes Active_Alert with localized Short_Name (Req 8.1)
            m += 200; wall += 200;
            const s1 = trk.snapshot(wall, m, 72, true);
            assert.deepStrictEqual(s1, {
                category: 'speed_camera', shortName: 'Fotoradar', distM: 650,
                carplayVisible: true, popupVisible: true, mode: 'live', src: 'yanosik',
            });
            const d1 = trk.diagnostics(m);
            assert.strictEqual(d1.carplaySession, true);
            assert.strictEqual(d1.paused, null);
            assert.strictEqual(d1.pauseReason, '');

            // 3. Backgrounded CarPlay holds & reckons down from vehicle speed (Req 8.4, 8.5)
            m += 5000; wall += 5000;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false, carplay_session: true,
                paused: true, pause_reason: 'carplay_not_on_screen',
                popup_visible: false, category: 'speed_camera', dist_m: 650,
            });
            const sReckon = trk.snapshot(wall, m, 72, true); // 72 km/h = 20 m/s -> 5s step (clamped to MAX_STEP_SEC=5s) -> 650 - 100 = 550
            assert.strictEqual(sReckon.distM, 550);
            assert.strictEqual(sReckon.mode, 'reckon');
            assert.strictEqual(sReckon.carplayVisible, false);
            const dHold = trk.diagnostics(m);
            assert.strictEqual(dHold.carplaySession, true);
            assert.strictEqual(dHold.paused, true);
            assert.strictEqual(dHold.pauseReason, 'carplay_not_on_screen');

            // 4. Transient JSON parse / read error preserves alert and continues 100 m quantized countdown
            m += 2000; wall += 2000;
            fs.writeFileSync(alertPath, '{corrupt json', 'utf8');
            const sDuringErr = trk.snapshot(wall, m, 72, true); // 100 + 40 = 140 m driven (< 200 m -> keeps 550 m)
            assert(sDuringErr && sDuringErr.distM === 550, 'transient parse error keeps 100m step: ' + JSON.stringify(sDuringErr));
            assert.strictEqual(trk.diagnostics(m).readState, 'read_error');

            // Recover when a valid background file returns; cross 200 m driven -> drops to 450 m
            m += 1000; wall += 1000;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false, carplay_session: true,
                paused: true, pause_reason: 'carplay_not_on_screen',
                popup_visible: false, category: 'speed_camera', dist_m: 650,
            });
            const sRecov = trk.snapshot(wall, m, 72, true); // 160 m driven -> still 550 m
            assert(sRecov && sRecov.distM === 550);
            assert.strictEqual(trk.diagnostics(m).readState, 'ok');
            m += 2000; wall += 2000;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false, carplay_session: true,
                paused: true, pause_reason: 'carplay_not_on_screen',
                popup_visible: false, category: 'speed_camera', dist_m: 650,
            });
            const sStep450 = trk.snapshot(wall, m, 72, true); // 200 m driven -> updates to 450 m
            assert(sStep450 && sStep450.distM === 450);

            // Persistent read error past STALE_FILE_MS (12 s) drops Active_Alert (Req 8.10)
            fs.writeFileSync(alertPath, '{still corrupt', 'utf8');
            m += 5000; wall += 5000;
            assert(trk.snapshot(wall, m, 36, true), 'still within 12 s tolerance');
            m += STALE_FILE_MS - 4000; wall += STALE_FILE_MS - 4000;
            assert.strictEqual(trk.snapshot(wall, m, 36, true), null, 'persistent read error >12 s drops alert');
            assert.strictEqual(trk.diagnostics(m).reason, 'read_error');

            // 5. Fresh popup replaces reckoned distance (Req 8.8) & new category replaces old
            m += 200; wall += 200;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'inspection', dist_m: 400,
            });
            const sNew = trk.snapshot(wall, m, 50, true);
            assert.strictEqual(sNew.category, 'inspection');
            assert.strictEqual(sNew.shortName, 'Inspekcja');
            assert.strictEqual(sNew.distM, 400);

            // 6. KONTROLA 1.4 km: static popup / dismissed popup keeps counting down every 100 m past 60 s and < 1000 m, hidden only at 0 m
            m += 200; wall += 200;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'police_check', dist_m: 1400,
            });
            const s14 = trk.snapshot(wall, m, 72, true); // 20 m/s
            assert(s14 && s14.distM === 1400 && formatYanosikDistance(s14.distM, 'pl') === '1,4 km');

            // Stationary for 75 s (no 60 s expiry!) keeps 1,4 km intact
            for (let t = 0; t < 15; t++) {
                m += 5000; wall += 5000;
                writeAlert({
                    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                    popup_visible: false, category: '', dist_m: -1,
                });
                const sWait = trk.snapshot(wall, m, 0, true);
                assert(sWait && sWait.distM === 1400, 'stationary past 60s must retain alert until driven');
            }

            // Drive 1400 m in 5 s (100 m) increments at 72 km/h: 1,3 -> 1,2 -> 1,1 -> 1,0 -> 900 -> ... -> 100 -> null
            const expected14 = [1300, 1200, 1100, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100];
            for (let idx = 0; idx < expected14.length; idx++) {
                m += 5000; wall += 5000;
                writeAlert({
                    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                    popup_visible: false, category: '', dist_m: -1,
                });
                const st = trk.snapshot(wall, m, 72, true);
                assert.strictEqual(st && st.distM, expected14[idx], '1.4 km step #' + idx + ' must equal ' + expected14[idx]);
            }
            // Drive 99 m more -> still 100 m; drive remaining 1 m -> gone (null)
            m += 4950; wall += 4950;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: false, category: '', dist_m: -1,
            });
            assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 100);
            m += 100; wall += 100;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: false, category: '', dist_m: -1,
            });
            assert.strictEqual(trk.snapshot(wall, m, 72, true), null, '1.4 km disappears once full 1400 m is driven');

            // 6b. FOTORADAR 650 m while static popup stays open on CarPlay: 650->550->...->50, stays 50 until full 50 m driven, then does not re-trigger
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_camera', dist_m: 650,
            });
            assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 650);
            for (const want650 of [550, 450, 350, 250, 150, 50]) {
                m += 5000; wall += 5000;
                writeAlert({
                    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                    popup_visible: true, category: 'speed_camera', dist_m: 650,
                });
                const st = trk.snapshot(wall, m, 72, true);
                assert.strictEqual(st && st.distM, want650, 'static 650m popup must count down to ' + want650);
            }
            // Drive 40 m of the last 50 m -> still 50 m
            m += 2000; wall += 2000;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_camera', dist_m: 650,
            });
            assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 50);
            // Drive remaining 10 m -> exact 650 m total driven -> disappears and does not re-arm on same lingering static popup
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_camera', dist_m: 650,
            });
            assert.strictEqual(trk.snapshot(wall, m, 72, true), null, '650 m alert disappears after final 50 m is driven');
            m += 200; wall += 200;
            assert.strictEqual(trk.snapshot(wall, m, 72, true), null, 'same unclosed static popup must not re-trigger after finishing');

            // 7. carplay_session: false drops Active_Alert instead of reckoning (Req 8.11)
            m += 500;
            wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_check', dist_m: 500,
            });
            assert(trk.snapshot(wall, m, 60, true));
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false, carplay_session: false,
                paused: true, pause_reason: 'carplay_disconnected',
                popup_visible: false, category: '', dist_m: -1,
            });
            assert.strictEqual(trk.snapshot(wall, m, 60, true), null, 'carplay_session=false must clear Active_Alert');
            assert.strictEqual(trk.diagnostics(m).reason, 'carplay_disconnected');

            // 8. Missing carplay_session field (older service) preserves hold & reckon, diagnostics reports null
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true,
                popup_visible: true, category: 'stopped_vehicle', dist_m: 700,
            });
            assert(trk.snapshot(wall, m, 36, true));
            m += 1000; wall += 1000;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false,
                popup_visible: false, category: 'stopped_vehicle', dist_m: 700,
            });
            const sLegacy10 = trk.snapshot(wall, m, 36, true); // 10 m/s * 1s -> 10 m driven, keeps 700 m step
            assert(sLegacy10 && sLegacy10.distM === 700);
            assert.strictEqual(trk.diagnostics(m).carplaySession, null);
            for (let t = 0; t < 2; t++) {
                m += 4500; wall += 4500;
                writeAlert({
                    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: false,
                    popup_visible: false, category: 'stopped_vehicle', dist_m: 700,
                });
                trk.snapshot(wall, m, 36, true);
            }
            const sLegacy100 = trk.snapshot(wall, m, 36, true); // 100 m driven -> 600 m step
            assert(sLegacy100 && sLegacy100.distM === 600);

            // 9. Popup dismissal on visible CarPlay keeps countdown alive; stale ts_ms (12 s) and missing file clear it
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: false, category: '', dist_m: -1,
            });
            const sAfterDismiss = trk.snapshot(wall, m, 36, true);
            assert(sAfterDismiss && sAfterDismiss.distM === 600, 'popup dismissal on CarPlay must keep speedometer countdown');
            m += 5000; wall += 5000;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: false, category: 'speed_camera', dist_m: 700,
            });
            // Even if popup cleared before, total 155 m driven keeps 600 m until 200 m
            assert.strictEqual(trk.snapshot(wall, m, 36, true).distM, 600);

            // Stale ts_ms > 12 s
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall - (STALE_FILE_MS + 100), mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_camera', dist_m: 300,
            });
            assert.strictEqual(trk.snapshot(wall, m, 36, true), null, 'stale ts_ms > 12 s clears Active_Alert');
            assert.strictEqual(trk.diagnostics(m).reason, 'stale_file');

            // Missing file clears Active_Alert immediately
            m += 500; wall += 500;
            writeAlert({
                v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, category: 'speed_camera', dist_m: 300,
            });
            assert(trk.snapshot(wall, m, 36, true));
            m += 500; wall += 500;
            fs.unlinkSync(alertPath);
            assert.strictEqual(trk.snapshot(wall, m, 36, true), null, 'missing file drops Active_Alert');
            assert.strictEqual(trk.diagnostics(m).reason, 'missing');
        } finally {
            setLanguage(prevLang);
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    /* 49. HUD Yanosik plain-text alert, toggle gating, countdown sync, and Position Studio nudging */
    await test('HUD Yanosik plain-text alert: formatting, toggle below yanosikAlerts, countdown sync, and HUD bounds', () => {
        const {
            OverlayRenderer, HUD_YANOSIK_BASE, clampHudYanosikNudge, yanosikHudTextParts,
        } = require(path.join(APP_DIR, 'overlay_renderer'));
        const { formatYanosikHudParts } = require(path.join(APP_DIR, 'yanosik_format'));
        const { YANOSIK_CATEGORIES } = require(path.join(APP_DIR, 'yanosik_catalog'));
        const { setLanguage, getLanguage } = require(path.join(KIT_RT, 'i18n'));

        assert.strictEqual(formatYanosikHudParts('Policja', 1400, 'pl').text, 'POLICJA 1,4 KM');
        assert.strictEqual(formatYanosikHudParts('Fotoradar', 650, 'pl').text, 'FOTORADAR 650 M');
        assert.strictEqual(formatYanosikHudParts('Police', 1400, 'en').text, 'POLICE 1.4 KM');
        assert.strictEqual(formatYanosikHudParts('Speed camera', 650, 'en').text, 'SPEED CAMERA 650 M');
        assert.deepStrictEqual(clampHudYanosikNudge(-500, 999), { x: -16, y: 244 });

        const prevLang = getLanguage();
        try {
            setLanguage('pl');
            const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
            const hudYanSetting = appSpec.settings.find((x) => x.key === 'hudYanosik');
            assert(hudYanSetting && hudYanSetting.type === 'bool' && hudYanSetting.default === true,
                'app.json must define hudYanosik bool setting defaulting to true');
            assert.strictEqual(hudYanSetting.label, 'Ostrzeżenia Yanosik na HUD');
            const hxSet = appSpec.settings.find((x) => x.key === 'hudYanosikNudgeX');
            const hySet = appSpec.settings.find((x) => x.key === 'hudYanosikNudgeY');
            const ptSet = appSpec.settings.find((x) => x.key === 'posTarget');
            assert(hxSet && hySet && hxSet.type === 'number' && hySet.type === 'number',
                'app.json must define hudYanosikNudgeX and hudYanosikNudgeY');
            assert(ptSet && ptSet.options.some((o) => o[0] === 'hud_yanosik' && o[1] === 'Ostrzeżenie Yanosik (HUD)'),
                'posTarget must expose hud_yanosik');

            const distTexts = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'variantGroups', 'Common', 'texts', 'en_US.json');
            const distUiDesc = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'uiDescriptions', 'ID7', 'uiDescription.json');
            if (fs.existsSync(distTexts) && fs.existsSync(distUiDesc)) {
                assert(fs.readFileSync(distUiDesc, 'utf8').indexOf('SET_HUDYANOSIK') >= 0, 'uiDescription.json must include SET_HUDYANOSIK');
                const strVals = Object.values(JSON.parse(fs.readFileSync(distTexts, 'utf8')));
                assert(strVals.includes('Ostrzeżenia Yanosik na HUD'), 'RHMI strings must include Ostrzeżenia Yanosik na HUD');
                assert(strVals.includes('Ostrzeżenie Yanosik (HUD)'), 'RHMI strings must include Ostrzeżenie Yanosik (HUD)');
            }

            const r = new OverlayRenderer({ allowPanel: true });
            const mkModel = (distM, cat, previewHudYanosik) => ({
                units: unitsMod.METRIC_PRESET,
                profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
                telemetry: {
                    speedKmh: 72, rpm: 2000, oilTempC: 92, coolantTempC: 90,
                    stage: 'D', program: 'D', gear: 5, frictionG: 0,
                    yanosikAlert: distM === null ? null : {
                        category: cat || 'police',
                        distM,
                        carplayVisible: true,
                        popupVisible: true,
                        mode: 'live',
                        src: 'yanosik',
                    },
                },
                efficiency: { evKmPerKwh: null, fuelLPer100km: 7.1, isDfco: false },
                previewHudYanosik: Boolean(previewHudYanosik),
            });
            const baseSet = {
                enabled: true, displayTarget: 'both', mapHostMode: 'fullview_dials',
                wazeTurnEta: false, yanosikAlerts: true, hudYanosik: true,
                hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'temps',
            };

            // 1. Default un-nudged position passes HUD_WINDOW + BMW keepouts & tracks speedometer countdown
            r.render(mkModel(1400, 'police', false), baseSet, 1000);
            const hl = r.layers.hud_yanosik;
            assert(hl && hl.visible, 'hud_yanosik must render when yanosikAlerts & hudYanosik are enabled');
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, true, 'panel bar also renders');
            assert.strictEqual(hl.rect.x, HUD_YANOSIK_BASE.x);
            assert.strictEqual(hl.rect.y, HUD_YANOSIK_BASE.y);
            const hudIssues = visible.check([{ id: 'hud_yanosik', ...hl.rect }], 'hud');
            assert.strictEqual(hudIssues.length, 0, 'hud_yanosik default rect must pass visible.check: ' + hudIssues.join(', '));
            assert(hl.rect.y + hl.rect.h < 139, 'hud_yanosik sits strictly above hud_main telemetry rows (y>=139)');
            assert(hl._renderedKey.indexOf('police|POLICJA 1,4 KM|pl|') === 0, 'unexpected HUD key: ' + hl._renderedKey);

            // Live 100 m steps update both cluster bar and HUD plain text
            for (const step of [[1300, 'POLICJA 1,3 KM'], [950, 'POLICJA 950 M'], [50, 'POLICJA 50 M']]) {
                r.render(mkModel(step[0], 'police', false), baseSet, 2000 + step[0]);
                assert(r.layers.hud_yanosik._renderedKey.indexOf('police|' + step[1] + '|pl|') === 0,
                    'HUD must update to ' + step[1] + ', got ' + r.layers.hud_yanosik._renderedKey);
            }

            // All categories format without truncation / throw at 1400 m
            for (const cat of YANOSIK_CATEGORIES) {
                const pPl = yanosikHudTextParts({ category: cat.category, distM: 1400 }, 'pl');
                assert(pPl && pPl.text.length > 0 && pPl.text.indexOf('ZA ') < 0, 'HUD string omits filler za: ' + JSON.stringify(pPl));
            }

            // 2. Disabling hudYanosik hides HUD text while keeping cluster Yanosik bar visible
            r.render(mkModel(650, 'speed_camera', false), Object.assign({}, baseSet, { hudYanosik: false }), 5000);
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, true, 'panel bar stays on when only hudYanosik is off');
            assert.strictEqual(r.layers.hud_yanosik.visible, false, 'hud_yanosik must hide when hudYanosik=false');

            // 3. Disabling yanosikAlerts, Waze conflict, cluster-only displayTarget, or active phone call hides hud_yanosik
            r.render(mkModel(650, 'speed_camera', false), Object.assign({}, baseSet, { yanosikAlerts: false }), 5100);
            assert.strictEqual(r.layers.hud_yanosik.visible, false);
            r.render(mkModel(650, 'speed_camera', false), Object.assign({}, baseSet, { wazeTurnEta: true, yanosikAlerts: true }), 5200);
            assert.strictEqual(r.layers.hud_yanosik.visible, false);
            r.render(mkModel(650, 'speed_camera', false), Object.assign({}, baseSet, { displayTarget: 'cluster' }), 5300);
            assert.strictEqual(r.layers.hud_yanosik.visible, false);

            // 4. Position Studio preview + X/Y nudging + clamping within HUD_WINDOW (120..680 x 100..380)
            r.render(mkModel(null, null, true), Object.assign({}, baseSet, {
                hudYanosik: false, hudYanosikNudgeX: 120, hudYanosikNudgeY: 90,
            }), 5400);
            assert.strictEqual(r.layers.hud_yanosik.visible, true, 'Position Studio preview shows hud_yanosik even without live alert');
            assert(r.layers.hud_yanosik._renderedKey.indexOf('police|POLICJA 1,4 KM|pl|') === 0);
            assert.strictEqual(r.layers.hud_yanosik.rect.x, HUD_YANOSIK_BASE.x + 120);
            assert.strictEqual(r.layers.hud_yanosik.rect.y, HUD_YANOSIK_BASE.y + 90);

            // Extreme nudges clamp cleanly inside HUD_WINDOW
            r.render(mkModel(null, null, true), Object.assign({}, baseSet, {
                hudYanosikNudgeX: 999, hudYanosikNudgeY: 999, hudNudgeX: 40, hudNudgeY: 40,
            }), 5500);
            assert.strictEqual(r.layers.hud_yanosik.rect.x + r.layers.hud_yanosik.rect.w, visible.HUD_WINDOW.x + visible.HUD_WINDOW.w);
            assert.strictEqual(r.layers.hud_yanosik.rect.y + r.layers.hud_yanosik.rect.h, visible.HUD_WINDOW.y + visible.HUD_WINDOW.h);

            // 5. Critical HUD Yanosik fixes: NEVER yield under yield_route, wocHudShowing, or miniMapActive!
            const wocHudModel = mkModel(900, 'speed_camera', false);
            wocHudModel.telemetry.navRouteActive = true;
            wocHudModel.telemetry.hudNav = {
                routeActive: true, wocHudShowing: true, miniMapActive: false, noTurnFallback: false, hasLanes: false,
                guide: 'WAZE', show: { kind: 'LEFT', dist: '200', unit: 'm', road: 'A2', src: 'waze' },
            };
            r.render(wocHudModel, Object.assign({}, baseSet, { hudNavMode: 'yield_route' }), 5600);
            assert.strictEqual(r.lastSummary.hudYieldedToNav, true, 'telemetry yields on Waze HUD + yield_route');
            assert.strictEqual(r.layers.hud_main.visible, false);
            assert.strictEqual(r.layers.hud_yanosik.visible, true, 'Yanosik alert MUST stay visible on Waze HUD even with yield_route');
            assert(r.layers.hud_yanosik._renderedKey.indexOf('speed_camera|FOTORADAR 900 M|pl|') === 0);

            const miniMapModel = mkModel(500, 'police', false);
            miniMapModel.telemetry.navRouteActive = true;
            miniMapModel.telemetry.hudNav = {
                routeActive: true, wocHudShowing: false, miniMapActive: true, miniMapReason: 'dcsm_0x1000200',
                guide: 'BMW', show: { kind: 'LEFT', dist: '100', unit: 'm', road: 'Marszalkowska', src: 'events' },
            };
            r.render(miniMapModel, Object.assign({}, baseSet, { hudNavMode: 'own_nav_minimap' }), 5700);
            assert.strictEqual(r.lastSummary.hudYieldedToNav, true);
            assert.strictEqual(r.layers.hud_yanosik.visible, true, 'Yanosik alert MUST stay visible during BMW mini-map yield');

            // 6. When hud_road overlaps un-nudged hud_yanosik in 'all' mode, _paintHudYanosik draws a readable dark backdrop
            const roadOverlapModel = mkModel(600, 'speed_camera', false);
            roadOverlapModel.telemetry.navRouteActive = true;
            roadOverlapModel.telemetry.hudNav = {
                routeActive: true, wocHudShowing: false, miniMapActive: false, noTurnFallback: false, hasLanes: false,
                guide: 'BMW', show: { kind: 'RIGHT', dist: '350', unit: 'm', road: 'Aleja Krakowska', src: 'events' },
            };
            r.render(roadOverlapModel, baseSet, 5800);
            assert.strictEqual(r.layers.hud_road.visible, true);
            assert.strictEqual(r.layers.hud_yanosik.visible, true);
            assert(r.layers.hud_yanosik._renderedKey.endsWith('|bg'), 'overlapping hud_road selects dark backdrop');
            assert(r.layers.hud_yanosik.cv.d[((2 * r.layers.hud_yanosik.cv.w + 2) * 4) + 3] > 0, 'backdrop pixel must be non-transparent');
            r.render(wocHudModel, Object.assign({}, baseSet, { hudNavMode: 'own_nav_minimap' }), 5900);
            assert(r.layers.hud_yanosik._renderedKey.endsWith('|clear'), 'without overlapping hud_road backdrop stays clear');
            assert.strictEqual(r.layers.hud_yanosik.cv.d[((2 * r.layers.hud_yanosik.cv.w + 2) * 4) + 3], 0);
        } finally {
            setLanguage(prevLang);
        }
    });

    /* 50. HUD display modes (all / yanosik_only / guidance_only / map_only / off) & live ClusterRender IPC / Yanosik E2E */
    await test('HUD modes (5 options), COCKPIT_HUD_MAP lease control, SignalHub demand, and live HUD socket delivery', async () => {
        const fc = loadFastCheck();
        const {
            HUD_MODES, HUD_MAP_MODES, resolveHudModeState, HudMapModeWriter,
        } = require(path.join(APP_DIR, 'vision_settings'));
        const { setLanguage, getLanguage } = require(path.join(KIT_RT, 'i18n'));

        // 1. app.json & built RHMI expose the 5 Polish hudMode options
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const hudScreen = appSpec.screens.find((sc) => sc.name === 'HUD');
        assert(hudScreen && hudScreen.settings[0] === 'hudMode', 'HUD screen must put hudMode first');
        const hudModeSetting = appSpec.settings.find((x) => x.key === 'hudMode');
        assert(hudModeSetting && hudModeSetting.type === 'choice' && hudModeSetting.default === 'all');
        assert.deepStrictEqual(hudModeSetting.options, [
            ['all', 'Wszystko'],
            ['yanosik_only', 'Tylko ostrzeżenia Yanosik'],
            ['guidance_only', 'Tylko wskazówki dojazdu'],
            ['map_only', 'Tylko mapa'],
            ['off', 'Wył. (off)'],
        ]);
        const distTexts = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'variantGroups', 'Common', 'texts', 'en_US.json');
        const distUiDesc = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'rhmiData', 'uiDescriptions', 'ID7', 'uiDescription.json');
        if (fs.existsSync(distTexts) && fs.existsSync(distUiDesc)) {
            assert(fs.readFileSync(distUiDesc, 'utf8').indexOf('SET_HUDMODE') >= 0, 'uiDescription.json must include SET_HUDMODE');
            const strVals = Object.values(JSON.parse(fs.readFileSync(distTexts, 'utf8')));
            assert(strVals.includes('Tryb HUD') && strVals.includes('Tylko ostrzeżenia Yanosik') && strVals.includes('Wył. (off)'));
            assert(strVals.length <= 1024, 'RHMI strings must stay <= 1024, got ' + strVals.length);
        }

        // 2. Property test (fast-check >= 200 runs) on resolveHudModeState + HudMapModeWriter
        fc.assert(fc.property(
            fc.boolean(),
            fc.constantFrom('both', 'cluster', 'hud'),
            fc.constantFrom('all', 'yanosik_only', 'guidance_only', 'map_only', 'off', 'legacy_unknown'),
            fc.boolean(),
            (enabled, displayTarget, hudMode, runtimeStopped) => {
                const st = resolveHudModeState({ enabled, displayTarget, hudMode }, { runtimeStopped });
                if (runtimeStopped || !enabled) {
                    return st.hudMapControl === 'allow' && !st.hudActive && !st.allowYanosikOnHud && !st.allowGuidanceOnHud && !st.allowTelemetryOnHud;
                }
                if (displayTarget === 'cluster') {
                    return st.hudMapControl === 'off' && !st.hudActive && !st.allowYanosikOnHud && !st.allowGuidanceOnHud && !st.allowTelemetryOnHud;
                }
                const norm = HUD_MODES.includes(hudMode) ? hudMode : 'all';
                assert.strictEqual(st.hudMode, norm);
                assert.strictEqual(HUD_MAP_MODES.includes(st.hudMapControl), true);
                if (norm === 'off') return st.hudMapControl === 'off' && !st.hudActive;
                if (norm === 'yanosik_only') return st.hudMapControl === 'off' && st.allowYanosikOnHud && !st.allowGuidanceOnHud && !st.allowTelemetryOnHud && !st.allowMapOnHud;
                if (norm === 'guidance_only') return st.hudMapControl === 'off' && !st.allowYanosikOnHud && st.allowGuidanceOnHud && !st.allowTelemetryOnHud && !st.allowMapOnHud;
                if (norm === 'map_only') return st.hudMapControl === 'allow' && !st.allowYanosikOnHud && !st.allowGuidanceOnHud && !st.allowTelemetryOnHud && st.allowMapOnHud;
                return st.hudMapControl === 'allow' && st.allowYanosikOnHud && st.allowGuidanceOnHud && st.allowTelemetryOnHud && st.allowMapOnHud;
            }
        ), { numRuns: PBT_MIN_RUNS });

        // 3. HudMapModeWriter atomic writes & 2s lease refresh
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-hud-mode-e2e-'));
        const hmPath = path.join(tmpDir, 'cockpit-hud-map');
        const yPath = path.join(tmpDir, 'yanosik_alert.json');
        const wPath = path.join(tmpDir, 'status.json');
        const crPath = path.join(tmpDir, 'cr_status.txt');
        const sockPath = path.join(tmpDir, 'cr.sock');
        const prevLang = getLanguage();
        setLanguage('pl');
        let sockSrv = null;
        try {
            let fakeNow = 10000;
            const hmw = new HudMapModeWriter({ path: hmPath, now: () => fakeNow });
            assert.strictEqual(hmw.write('invalid'), false);
            assert.strictEqual(hmw.write('off'), true);
            assert.strictEqual(fs.readFileSync(hmPath, 'utf8'), 'off\n');
            fs.writeFileSync(hmPath, 'clobber\n');
            fakeNow += 1500; // within 2 s lease -> cached skip
            hmw.write('off');
            assert.strictEqual(fs.readFileSync(hmPath, 'utf8'), 'clobber\n');
            fakeNow += 600; // past 2 s -> lease rewrite
            hmw.write('off');
            assert.strictEqual(fs.readFileSync(hmPath, 'utf8'), 'off\n');
            assert.strictEqual(hmw.write('allow'), true);
            assert.strictEqual(fs.readFileSync(hmPath, 'utf8'), 'allow\n');

            // 4. SignalHub + YanosikTracker -> OverlayRenderer -> ClusterRender wire protocol (all 5 hudModes + Yanosik pixels!)
            const sockOps = [];
            const sockFrames = [];
            const sockLayers = new Map();
            const attachHudWire = (c) => {
                let buf = Buffer.alloc(0);
                c.on('data', (chunk) => {
                    buf = Buffer.concat([buf, chunk]);
                    while (buf.length >= 5) {
                        const len = buf.readUInt32LE(0);
                        if (buf.length < 4 + len) break;
                        const type = buf[4];
                        const body = buf.slice(5, 4 + len);
                        buf = buf.slice(4 + len);
                        if (type === 0x4a) {
                            const m = JSON.parse(body.toString('utf8'));
                            sockOps.push(m);
                            if (m.op === 'hello') {
                                const ev = Buffer.from(JSON.stringify({ ev: 'hello', backend: 'id7', targets: 'map:1632x720,panel:1920x720,hud:800x480', proto: 1 }), 'utf8');
                                const pkt = Buffer.alloc(5 + ev.length);
                                pkt.writeUInt32LE(ev.length + 1, 0); pkt[4] = 0x4a; ev.copy(pkt, 5);
                                c.write(pkt);
                            } else if (m.op === 'layer') {
                                sockLayers.set(m.ref, Object.assign({}, m));
                            } else if (m.op === 'set' && sockLayers.has(m.ref)) {
                                Object.assign(sockLayers.get(m.ref), m);
                            }
                        } else if (type === 0x46) {
                            sockFrames.push({ ref: body.readUInt32LE(0), rects: body.readUInt16LE(12), bytes: body.length });
                        }
                    }
                });
            };
            sockSrv = net.createServer(attachHudWire);
            const srvBound = await new Promise((res) => {
                sockSrv.once('error', () => res(false));
                sockSrv.listen(sockPath, () => res(true));
            });
            const canUnix = !srvBound ? false : await new Promise((res) => {
                const c = net.connect(sockPath, () => { c.destroy(); res(true); });
                c.on('error', () => res(false));
            });
            let WireCR = ClusterRender;
            if (!canUnix) {
                WireCR = class InMemCR extends ClusterRender {
                    _open() {
                        if (this.closed || this.sock) return;
                        const ce = new EventEmitter();
                        const se = new EventEmitter();
                        ce.write = (b) => { setImmediate(() => se.emit('data', Buffer.from(b))); return true; };
                        se.write = (b) => { setImmediate(() => ce.emit('data', Buffer.from(b))); return true; };
                        ce.destroy = () => { setImmediate(() => { ce.emit('close'); se.emit('close'); }); };
                        se.destroy = ce.destroy;
                        attachHudWire(se);
                        this.sock = ce;
                        this.blocked = false;
                        this.connected = false;
                        this.inbuf = Buffer.alloc(0);
                        ce.on('connect', () => {
                            this.connected = true;
                            this._send({ op: 'hello', app: this.app, proto: 1 });
                            this._replay(false);
                        });
                        ce.on('data', (d) => { if (this.sock === ce) this._data(d); });
                        ce.on('close', () => { if (this.sock === ce) { this.sock = null; this.ready = false; this.connected = false; } });
                        setImmediate(() => ce.emit('connect'));
                    }
                };
            }

            const wallNow = Date.now();
            fs.writeFileSync(crPath, 'slot 0x300 status 2: 0x1000210 class 0 map 1\nslot 0x323 status 2: 0x1000400 class 0 map 1\n');
            fs.writeFileSync(wPath, JSON.stringify({ state: 'showing', target: 'map', hud: 1, hud_state: 'showing' }));
            fs.writeFileSync(yPath, JSON.stringify({
                v: 1, ts_ms: wallNow, mode: 'yanosik', carplay_visible: true, carplay_session: true,
                popup_visible: true, layout: 1, category: 'speed_camera', dist_m: 650, paused: false, pause_reason: '',
            }));

            const hub = new SignalHub({ log: { info: () => {}, warn: () => {}, error: () => {} } }, {
                ipcDir: tmpDir, crStatusPath: crPath, wazeStatusPath: wPath, yanosikAlertPath: yPath,
            });
            hub.lastRealSignalT = 5000;
            hub.live.speedKmh = 72;
            hub.live.rpm = 1800;
            hub.live.stage = 'D';
            hub.live.gear = 5;
            hub.live.oilTempC = 92;
            hub.live.coolantTempC = 90;
            hub.leadTracker.feedGapAhead({ statusMeasurementVehicleDrivingAhead: 1, gapVehicleDrivingAhead: 35 }, 5000);
            hub.navTracker.feedField('guidance', 'guidanceState', 'ACTIVE');
            hub.navTracker.feedField('guidance', 'guidingProvider', 'NONE');
            hub.navTracker.feedEvents({
                GuidanceEventListError: 'NO_ERROR',
                viewContent: [{
                    eventsInView: [{
                        branch: {
                            uid: '20',
                            distanceToDestination: 250,
                            branchType: 'TURN_LEFT',
                            formattedDistance: { distance: '250', unit: 'METER' },
                            description: { elements: [{ text: 'Pulawska' }] },
                        },
                    }],
                }],
            });

            const snap = hub.snapshot(5200);
            assert(snap.yanosikAlert && snap.yanosikAlert.category === 'speed_camera' && snap.yanosikAlert.distM === 650,
                'SignalHub must read yanosik_alert.json alongside waze HUD status');

            const renderer = new OverlayRenderer({
                ClusterRender: WireCR,
                socketPath: sockPath,
                crStatusPath: crPath,
                wazeStatusPath: wPath,
                allowPanel: true,
            });
            renderer.connect();
            await new Promise((r) => setTimeout(r, 80));

            const model = {
                units: unitsMod.METRIC_PRESET,
                profile: { vehicleType: 'ice', engineOn: true, mode: 'gas_warm', isEv: false, isCold: false, coldCeilingRpm: null, alert: null },
                telemetry: snap,
                efficiency: { evKmPerKwh: null, fuelLPer100km: 6.8, isDfco: false },
            };
            const baseCfg = {
                enabled: true, displayTarget: 'both', mapHostMode: 'fullview_dials',
                wazeTurnEta: false, yanosikAlerts: true, hudYanosik: true,
                hudNavMode: 'yield_route', hudHeadway: 'full',
                hudLine1: 'efficiency_gear', hudLine2: 'power', hudLine3: 'temps',
            };

            // (a) hudMode = 'all' with Waze HUD + yield_route: HUD Yanosik still sends layer & non-empty RGBA pixels!
            renderer.render(model, Object.assign({}, baseCfg, { hudMode: 'all' }), 6000);
            await new Promise((r) => setTimeout(r, 60));
            assert.strictEqual(renderer.layers.hud_yanosik.visible, true);
            assert(!renderer.layers.hud_main || !renderer.layers.hud_main.visible);
            const yanCreate = sockOps.find((op) => op.op === 'layer' && op.target === 'hud' && op.ref === renderer.layers.hud_yanosik.ref);
            assert(yanCreate && yanCreate.contend === 1, 'hud_yanosik socket layer must set contend:1');
            const yanFrames = sockFrames.filter((f) => f.ref === renderer.layers.hud_yanosik.ref);
            assert(yanFrames.length > 0, 'hud_yanosik must upload RGBA pixel frames to cluster-render');
            assert.strictEqual(renderer.layers.hud_yanosik.cv.d.some((v, idx) => (idx & 3) === 3 && v > 0), true,
                'hud_yanosik rendered buffer must contain non-transparent pixels');

            // Materialize all HUD layers first (no Waze HUD, own_nav_minimap -> all 5 HUD layers active),
            // then switch cleanly across yanosik_only / guidance_only / map_only / off to prove 100% teardown.
            const modelNoWocHud = Object.assign({}, model, {
                telemetry: Object.assign({}, snap, {
                    hudNav: Object.assign({}, snap.hudNav, { wocHudShowing: false }),
                }),
            });
            renderer.render(modelNoWocHud, Object.assign({}, baseCfg, { hudMode: 'all', hudNavMode: 'own_nav_minimap' }), 6100);
            assert.strictEqual(renderer.layers.hud_yanosik.visible, true);
            assert.strictEqual(renderer.layers.hud_main.visible, true);
            assert.strictEqual(renderer.layers.hud_headway.visible, true);
            assert.strictEqual(renderer.layers.hud_nav.visible, true);
            assert.strictEqual(renderer.layers.hud_road.visible, true);

            // (b) hudMode = 'yanosik_only': ONLY hud_yanosik visible, even with hudYanosik=false & telemetry/guidance data!
            // With displayTarget:'both', cluster turn cards still need nav; with displayTarget:'hud', nav unsubscribes too.
            hub.syncDemand(Object.assign({}, baseCfg, { hudMode: 'yanosik_only' }));
            assert.strictEqual(hub._demand.gapAhead, false);
            assert.strictEqual(hub._demand.nav, true, 'cluster nav stays subscribed when displayTarget is both');
            hub.syncDemand(Object.assign({}, baseCfg, { displayTarget: 'hud', hudMode: 'yanosik_only' }));
            assert.strictEqual(hub._demand.nav, false, 'HUD-only yanosik_only unsubscribes nav');
            renderer.render(modelNoWocHud, Object.assign({}, baseCfg, { hudMode: 'yanosik_only', hudNavMode: 'own_nav_minimap', hudYanosik: false }), 6200);
            assert.strictEqual(renderer.layers.hud_yanosik.visible, true);
            assert.strictEqual(renderer.layers.hud_main.visible, false);
            assert.strictEqual(renderer.layers.hud_headway.visible, false);
            assert.strictEqual(renderer.layers.hud_nav.visible, false);
            assert.strictEqual(renderer.layers.hud_road.visible, false);

            // (c) hudMode = 'guidance_only': ONLY hud_nav + hud_road visible (ignores yield_route!), Yanosik/telemetry off
            hub.syncDemand(Object.assign({}, baseCfg, { displayTarget: 'hud', hudMode: 'guidance_only' }));
            assert.strictEqual(hub._demand.gapAhead, false);
            assert.strictEqual(hub._demand.nav, true);
            renderer.render(modelNoWocHud, Object.assign({}, baseCfg, { hudMode: 'guidance_only' }), 6400);
            assert.strictEqual(renderer.layers.hud_nav.visible, true);
            assert.strictEqual(renderer.layers.hud_road.visible, true);
            assert.strictEqual(renderer.layers.hud_yanosik.visible, false);
            assert.strictEqual(renderer.layers.hud_main.visible, false);
            assert.strictEqual(renderer.layers.hud_headway.visible, false);

            // (d) hudMode = 'map_only': ALL Cockpit+ HUD layers hidden
            hub.syncDemand(Object.assign({}, baseCfg, { displayTarget: 'hud', hudMode: 'map_only' }));
            assert.strictEqual(hub._demand.gapAhead, false);
            assert.strictEqual(hub._demand.nav, false);
            renderer.render(modelNoWocHud, Object.assign({}, baseCfg, { hudMode: 'map_only', hudNavMode: 'own_nav_keep' }), 6600);
            assert.strictEqual(renderer.layers.hud_nav.visible, false);
            assert.strictEqual(renderer.layers.hud_road.visible, false);
            assert.strictEqual(renderer.layers.hud_yanosik.visible, false);
            assert.strictEqual(renderer.layers.hud_main.visible, false);
            assert.strictEqual(renderer.layers.hud_headway.visible, false);

            // (e) hudMode = 'off': ALL Cockpit+ HUD layers hidden
            renderer.render(modelNoWocHud, Object.assign({}, baseCfg, { hudMode: 'off', hudNavMode: 'own_nav_keep' }), 6800);
            assert.strictEqual(renderer.layers.hud_nav.visible, false);
            assert.strictEqual(renderer.layers.hud_road.visible, false);
            assert.strictEqual(renderer.layers.hud_yanosik.visible, false);
            assert.strictEqual(renderer.layers.hud_main.visible, false);
            assert.strictEqual(renderer.layers.hud_headway.visible, false);

            // (f) 'all' with Polish 'other' (OSTRZEŻENIE) & speed_camera still renders non-empty pixels
            const warnModel = Object.assign({}, model, {
                telemetry: Object.assign({}, snap, { yanosikAlert: { category: 'other', distM: 450, carplayVisible: true, popupVisible: true, mode: 'live', src: 'yanosik' } }),
            });
            renderer.render(warnModel, Object.assign({}, baseCfg, { hudMode: 'all', hudNavMode: 'own_nav_keep' }), 7000);
            assert.strictEqual(renderer.layers.hud_yanosik.visible, true);
            assert(renderer.layers.hud_yanosik.cv.d.some((v, idx) => (idx & 3) === 3 && v > 0));

            renderer.close();
            hub.stop();
        } finally {
            setLanguage(prevLang);
            if (sockSrv) try { sockSrv.close(); } catch (e) {}
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('Section control (odcinkowy): speed limit formatting, 500 m active-measurement transition, Alert_Bar & HUD render', () => {
        const {
            yanosikBarTextOf, yanosikBarTextParts, yanosikHudTextParts, layoutYanosikBar,
        } = require(path.join(APP_DIR, 'overlay_renderer'));
        const { formatYanosikAlertBarParts, formatYanosikAlertHudParts } = require(path.join(APP_DIR, 'yanosik_format'));
        const { YanosikTracker } = require(path.join(APP_DIR, 'yanosik_tracker'));
        const { setLanguage, getLanguage } = require(path.join(KIT_RT, 'i18n'));
        const prevLang = getLanguage();
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yan-sec-ctrl-'));
        try {
            // 1. Formatting (PL + EN, approaching vs active measurement, fallback, non-section immunity)
            const aWait = { category: 'section_control', distM: 1400, speedLimitKmh: 140, sectionInProgress: false };
            const aActive = { category: 'section_control', distM: 13200, speedLimitKmh: 140, sectionInProgress: true };
            assert.strictEqual(yanosikBarTextOf(aWait, 'pl'), 'Odcinkowy 140 km/h za 1,4 km');
            assert.strictEqual(yanosikBarTextOf(aActive, 'pl'), 'Odcinkowy 140 km/h 13,2 km');
            assert.strictEqual(yanosikBarTextOf(aWait, 'en'), 'Section 140 km/h in 1.4 km');
            assert.strictEqual(yanosikBarTextOf(aActive, 'en'), 'Section 140 km/h 13.2 km');

            const barPWait = yanosikBarTextParts(aWait, 'pl');
            assert.strictEqual(barPWait.lead, 'Odcinkowy 140 km/h za ');
            assert.strictEqual(barPWait.dist, '1,4 km');
            const barPAct = yanosikBarTextParts(aActive, 'pl');
            assert.strictEqual(barPAct.lead, 'Odcinkowy 140 km/h ');
            assert.strictEqual(barPAct.dist, '13,2 km');

            assert.strictEqual(yanosikHudTextParts(aWait, 'pl').text, 'ODCINKOWY 140 KM/H ZA 1,4 KM');
            assert.strictEqual(yanosikHudTextParts(aActive, 'pl').text, 'ODCINKOWY 140 KM/H 13,2 KM');
            assert.strictEqual(yanosikHudTextParts(aWait, 'en').text, 'SECTION 140 KM/H IN 1.4 KM');
            assert.strictEqual(yanosikHudTextParts(aActive, 'en').text, 'SECTION 140 KM/H 13.2 KM');

            // No speed limit falls back to legacy label; non-section categories never adopt section fields
            assert.strictEqual(formatYanosikAlertBarParts({ category: 'section_control', distM: 1100 }, 'Pomiar odcinkowy', 'pl').text, 'Pomiar odcinkowy za 1,1 km');
            assert.strictEqual(formatYanosikAlertHudParts({ category: 'section_control', distM: 1100 }, 'Pomiar odcinkowy', 'pl').text, 'POMIAR ODCINKOWY 1,1 KM');
            assert.strictEqual(yanosikBarTextOf({ category: 'speed_camera', distM: 650, speedLimitKmh: 140, sectionInProgress: true }, 'pl'), 'Fotoradar za 650 m');
            assert.strictEqual(yanosikHudTextParts({ category: 'police', distM: 650, speedLimitKmh: 140, sectionInProgress: true }, 'pl').text, 'POLICJA 650 M');

            // 2. Tracker state machine: close 1st event -> retrigger <= 500 m same limit -> active measurement
            setLanguage('pl');
            const alertPath = path.join(tmpDir, 'yanosik_alert.json');
            const writeAlert = (o) => fs.writeFileSync(alertPath, JSON.stringify(o), 'utf8');
            const trk = new YanosikTracker({ alertPath, pollIntervalMs: 50 });
            let wall = 1700001000000;
            let m = 1000;

            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 1400, speed_limit_kmh: 140 });
            const first = trk.snapshot(wall, m, 108, true); // 30 m/s
            assert.strictEqual(first.category, 'section_control');
            assert.strictEqual(first.speedLimitKmh, 140);
            assert.strictEqual(Boolean(first.sectionInProgress), false);

            // Drive all 1400 m (1400 / 30 = 46.67 s; step 10 x 4.5s = 45s -> 50 m left, then +2s = 60 m -> closes with 10 m overshoot)
            for (let i = 0; i < 10; i++) {
                m += 4500; wall += 4500;
                writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1, speed_limit_kmh: 0 });
                assert(trk.snapshot(wall, m, 108, true));
            }
            m += 2000; wall += 2000; // 60 m driven -> rem was 50 m -> closed with 10 m overshoot
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1, speed_limit_kmh: 0 });
            assert.strictEqual(trk.snapshot(wall, m, 108, true), null, '1st section alert closes after 1400 m');

            // Drive another 300 m (total 310 m <= 500 m after close): 2nd popup arrives with same 140 km/h
            m += 5000; wall += 5000; writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1 });
            assert.strictEqual(trk.snapshot(wall, m, 108, true), null); // 160 m
            m += 5000; wall += 5000;
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 13200, speed_limit_kmh: 140 });
            const activeSnap = trk.snapshot(wall, m, 108, true); // 310 m <= 500 m!
            assert.strictEqual(activeSnap.distM, 13200);
            assert.strictEqual(activeSnap.speedLimitKmh, 140);
            assert.strictEqual(activeSnap.sectionInProgress, true);
            assert.strictEqual(yanosikBarTextOf(activeSnap, 'pl'), 'Odcinkowy 140 km/h 13,2 km');

            // Drive > 500 m after close -> keeps "za"; different speed limit within 500 m -> keeps "za"
            const trk2 = new YanosikTracker({ alertPath, pollIntervalMs: 50 });
            m += 1000; wall += 1000;
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 400, speed_limit_kmh: 140 });
            assert.strictEqual(trk2.snapshot(wall, m, 144, true).distM, 400); // 40 m/s
            m += 5000; wall += 5000; writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1 }); // 200 m left
            assert(trk2.snapshot(wall, m, 144, true));
            m += 5000; wall += 5000; writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1 }); // closed at 0 m
            assert.strictEqual(trk2.snapshot(wall, m, 144, true), null);
            // Drive 360 m at 72 km/h (20 m/s) in 15s (3 x 5s) + different speed limit 120 km/h -> stays approaching
            m += 4000; wall += 4000; // 80 m <= 500 m
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 9000, speed_limit_kmh: 120 });
            const diffLimit = trk2.snapshot(wall, m, 72, true);
            assert.strictEqual(diffLimit.speedLimitKmh, 120);
            assert.strictEqual(Boolean(diffLimit.sectionInProgress), false);

            // > 500 m after close with SAME limit 140 -> stays approaching
            const trk3 = new YanosikTracker({ alertPath, pollIntervalMs: 50 });
            m += 1000; wall += 1000;
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 200, speed_limit_kmh: 140 });
            assert.strictEqual(trk3.snapshot(wall, m, 144, true).distM, 200);
            m += 5000; wall += 5000; writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1 }); // closes exact at 200 m
            assert.strictEqual(trk3.snapshot(wall, m, 144, true), null);
            for (let k = 0; k < 4; k++) { // 4 x 150 m = 600 m (> 500 m)
                m += 5000; wall += 5000; writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1 });
                assert.strictEqual(trk3.snapshot(wall, m, 108, true), null);
            }
            m += 1000; wall += 1000;
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 13200, speed_limit_kmh: 140 });
            const past500 = trk3.snapshot(wall, m, 108, true);
            assert.strictEqual(Boolean(past500.sectionInProgress), false);

            // Late speed_limit_kmh fill-in within 500 m & immediate gantry swap while <= 500 m left
            const trk4 = new YanosikTracker({ alertPath, pollIntervalMs: 50 });
            m += 1000; wall += 1000;
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 300, speed_limit_kmh: 140 });
            assert.strictEqual(trk4.snapshot(wall, m, 72, true).distM, 300);
            m += 5000; wall += 5000; // 100 m driven -> 200 m rem (<= 500 m)
            writeAlert({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: true, category: 'section_control', dist_m: 13200, speed_limit_kmh: 140 });
            const swapSnap = trk4.snapshot(wall, m, 72, true);
            assert.strictEqual(swapSnap.sectionInProgress, true);
            assert.strictEqual(swapSnap.distM, 13200);

            // 3. OverlayRenderer Cluster Alert_Bar + HUD render & key update without '...' truncation
            const r = new OverlayRenderer(null);
            const mkM = (yanosikAlert) => ({
                telemetry: { speedKmh: 129, rpm: 2200, stage: 'D', program: 'D', gear: 7, yanosikAlert },
                units: { speed: 'kmh', temp: 'C', press: 'bar' },
                profile: { fuelType: 'benzin', maxRpm: 7000 },
                efficiency: {},
            });
            const cfg = {
                enabled: true, mapHostMode: 'fullview_dials', wazeTurnEta: false, yanosikAlerts: true,
                hudYanosik: true, hudMode: 'yanosik_only', hudEnabled: true, displayTarget: 'both',
                turnCardPlate: 'glass_light', turnCardScale: 1.0,
            };
            r.render(mkM(Object.assign({ carplayVisible: true, popupVisible: true, mode: 'live', src: 'yanosik' }, aWait)), cfg, 1000);
            assert.strictEqual(r.layers.yanosik_alert_bar.visible, true);
            assert.strictEqual(r.layers.hud_yanosik.visible, true);
            const keyWaitBar = r.layers.yanosik_alert_bar._renderedKey;
            const keyWaitHud = r.layers.hud_yanosik._renderedKey;
            assert.strictEqual(keyWaitHud.indexOf('section_control|ODCINKOWY 140 KM/H ZA 1,4 KM|'), 0);
            const layoutWait = layoutYanosikBar(r.layers.yanosik_alert_bar.cv, aWait, 1.0, 'pl', r.layers.yanosik_alert_bar.barRect.w);
            assert.strictEqual(layoutWait.name.indexOf('...'), -1, 'Alert_Bar must fit Odcinkowy 140 km/h za 1,4 km without truncation');

            r.render(mkM(Object.assign({ carplayVisible: true, popupVisible: true, mode: 'live', src: 'yanosik' }, aActive)), cfg, 1200);
            assert.notStrictEqual(r.layers.yanosik_alert_bar._renderedKey, keyWaitBar);
            assert.notStrictEqual(r.layers.hud_yanosik._renderedKey, keyWaitHud);
            assert.strictEqual(r.layers.hud_yanosik._renderedKey.indexOf('section_control|ODCINKOWY 140 KM/H 13,2 KM|'), 0);
            assert(r.layers.hud_yanosik.cv.d.some((v, idx) => (idx & 3) === 3 && v > 0));
        } finally {
            setLanguage(prevLang);
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await test('PHEV/EV v0.10.12 fixes, Simple EV consumption & centered PHEV eDRIVE distance', async () => {
        const { decodeResetLogicData, bcEvToKmPerKwh } = require(path.join(APP_DIR, 'signals'));
        const { setLanguage, getLanguage, t: trFn } = require(path.join(KIT_RT, 'i18n'));
        const prevLang = getLanguage();
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));

        try {
            // 1. All 6 BMW EV units + explicit regen formatting without 4.0 / 12.0 clamps
            const evCases = [
                { ec: 1, expected: 'kwh_100km', regenVal: '0.0', regenUnit: 'kWh/100km' },
                { ec: 2, expected: 'mi_kwh', regenVal: '99+', regenUnit: 'mi/kWh' },
                { ec: 3, expected: 'km_kwh', regenVal: '99+', regenUnit: 'km/kWh' },
                { ec: 4, expected: 'wh_km', regenVal: '0', regenUnit: 'Wh/km' },
                { ec: 5, expected: 'wh_mi', regenVal: '0', regenUnit: 'Wh/mi' },
                { ec: 6, expected: 'kwh_100mi', regenVal: '0.0', regenUnit: 'kWh/100mi' },
            ];
            for (let i = 0; i < evCases.length; i++) {
                const c = evCases[i];
                const u = unitsMod.decodeCarUnits({ unitOfMeasurementConsumptionElectric: c.ec });
                assert.strictEqual(u.evEffUnit, c.expected, 'ec=' + c.ec + ' -> ' + c.expected);
                const reg = unitsMod.formatEvEff(null, { evEffUnit: c.expected }, { isRegen: true });
                assert.strictEqual(reg.value, c.regenVal);
                assert.strictEqual(reg.unit, c.regenUnit);
            }
            assert.strictEqual(unitsMod.formatEvEff(50.0, unitsMod.METRIC_PRESET).value, '2.0', 'sub-4.0 kWh/100km must not clamp to 4.0');
            assert.strictEqual(unitsMod.formatEvEff(40.0, unitsMod.US_PRESET).value, '24.9', 'values >12 mi/kWh must not clamp to 12.0');

            // 2. EfficiencyTracker: evIsRegen, signed net_regen, observed-only PHEV estEdriveDistKm, sleep/RPM outage guards
            const etPhev = new EfficiencyTracker();
            const rReg = etPhev.update({ speedKmh: 72, rpm: 0, rpmValid: true, engineStateValid: true, engineOn: false, hvKw: 0.0, tripDistKm: 10.0, vehicleType: 'phev' }, 1000);
            assert.strictEqual(rReg.evIsRegen, true, 'moving coasting EV with hvKw=0.0 must set evIsRegen=true');
            assert.strictEqual(rReg.evKmPerKwh, null);
            assert.strictEqual(rReg.estEdriveDistKm, 0, 'pre-existing tripDistKm=10.0 must not backfill estEdriveDistKm');
            etPhev.update({ speedKmh: 72, rpm: 0, rpmValid: true, engineStateValid: true, engineOn: false, hvKw: 12.0, tripDistKm: 10.1, vehicleType: 'phev' }, 6000);
            const rDrive = etPhev.update({ speedKmh: 72, rpm: 0, rpmValid: true, engineStateValid: true, engineOn: false, hvKw: 12.0, tripDistKm: 10.2, vehicleType: 'phev' }, 11000);
            assert(Math.abs(rDrive.estEdriveDistKm - 0.2) < 0.005, 'observed 2x5s at 72 km/h must add 0.2 km without backfilling 10.0 km, got ' + rDrive.estEdriveDistKm);
            etPhev.update({ speedKmh: 72, rpm: 0, rpmValid: false, engineStateValid: false, engineOn: false, hvKw: 12.0, tripDistKm: 12.0, vehicleType: 'phev' }, 12000);
            assert(Math.abs(etPhev.estEdriveDistKm - 0.2) < 0.005, 'invalid RPM outage must freeze estEdriveDistKm');
            const rSleep = etPhev.update({ speedKmh: 0, rpm: 0, sleeping: true, vehicleType: 'phev' }, 13000);
            assert.strictEqual(rSleep.estEdriveDistKm, 0, 'sleep must reset estEdriveDistKm');

            const etBev = new EfficiencyTracker();
            etBev.update({ speedKmh: 60, rpm: 0, rpmValid: false, engineStateValid: false, engineOn: false, hvKw: -15, isConfirmedBev: true, tripDistKm: 2.0, vehicleType: 'bev' }, 1000);
            const rBevNet = etBev.update({ speedKmh: 60, rpm: 0, rpmValid: false, engineStateValid: false, engineOn: false, hvKw: -15, isConfirmedBev: true, tripDistKm: 2.5, vehicleType: 'bev' }, 5000);
            assert.strictEqual(rBevNet.tripAvgEvState, 'net_regen', 'net regeneration over >=50 m must report net_regen');

            // 3. VehicleProfile strong ICE proof + SignalHub KombiIF/ResetLogic/sleep guards
            const watches = {};
            const hub = new SignalHub({
                log: { info: () => {}, warn: () => {}, error: () => {} },
                spec: appSpec,
                settings: { get: (k) => (k === 'demo' ? 'off' : undefined) },
                signals: { watch: (iface, _inst, handlers) => { watches[iface] = handlers; return Promise.resolve({ shutdown() {} }); } },
            }, { enableUds: false });
            hub.start();
            watches['de.bmw.infotainment.vehicle.CDS'].statusEngineSpeed2({ actualValueRPMEngineCrankshaft: 0 });
            watches['de.bmw.infotainment.vehicle.CDS'].statusEngineTemperature({ temperatureEngineDrive: 74, temperatureEngineOilDrive: 48 }); // coolant=26, oil=0 (cds)
            watches['de.bmw.infotainment.KombiIF'].statusRangeTankStatus({ range: 234 });
            watches['de.bmw.infotainment.KombiIF'].displayRangeElectricVehicle({ displayRangeElectricVehicle: 261 });
            watches['de.bmw.infotainment.vehicle.Vehicle2'].highVoltageStorageInfoToExternal({
                electricRange: 261, energyDischargeHighVoltageStoragePresentDynamic: 7349, energyDischargeHighVoltageStorageMaximalDynamic: 10000,
            });
            hub.live.gear = 1;
            const vpBev = new VehicleProfile();
            const pBev = vpBev.evaluate(hub.snapshot(Date.now()), { vehicle: 'auto' }, unitsMod.METRIC_PRESET, 10000);
            assert.strictEqual(pBev.confirmedIce, false, 'generic oil=0 + combined frange must not latch confirmedIce');
            assert.strictEqual(pBev.vehicleType, 'bev');

            assert.strictEqual(bcEvToKmPerKwh(1213, 1, 3, false, 'kwh_100km'), null, 'commaPos=3 SIGNAL_UNBEFUELLT must return null');
            watches['de.bmw.infotainment.KombiIF'].statusBordcomputerElectricData({
                consumptionAverageElectricBC1: 185, statusUnitOfMeasurementConsumptionElectricBC: 1, commaPositionValueBC: 1,
            });
            watches['de.bmw.infotainment.KombiIF'].statusConsumptionAverageElectricVehicle({
                consumptionAverageElectricVehicleBC1: 240, unitOfMeasurementConsumptionElectricVehicleBC: 1,
            });
            assert.strictEqual(hub.snapshot(Date.now()).bcEvMeta.source, 'SrcA', 'SrcA must beat SrcB');
            watches['de.bmw.infotainment.KombiIF'].statusBordcomputerElectricData({
                consumptionAverageElectricBC1: 185, statusUnitOfMeasurementConsumptionElectricBC: 1, commaPositionValueBC: 3,
            });
            assert.strictEqual(hub.snapshot(Date.now()).bcEvMeta.source, 'SrcB', 'commaPos=3 on SrcA must yield to fresh SrcB');

            const decBad = decodeResetLogicData({
                activeResetLogic: 4,
                bcUnits: { averageConsumptionElectric: 1, tachoDigital: 1 },
                bcData3: [{ resetOption: 4, counterDistance: 100, counterDistanceEDrive: 120, counterDistanceCoasting: 0xFFFFF5 }],
            }, unitsMod.METRIC_PRESET, {});
            assert.strictEqual(decBad.edriveDistKm, null, 'edrive > trip + 0.5 must be rejected');
            assert.strictEqual(decBad.coastingDistKm, null, '0xFFFFF5 24-bit sentinel must be rejected');

            watches['de.bmw.infrastructure.VehicleCondition'].VehicleCondition({ statusConditionVehicle: 'PARKEN_BN_IO' });
            assert.strictEqual(hub.snapshot(Date.now()).rpmValid, false, 'sleep/lock must revoke rpmValid');
            hub.stop();

            // 4. Simple mode (_paintRightFuel) for EV/PHEV + centered EV distance under OEM & Simple
            setLanguage('pl');
            assert.strictEqual(trFn('AVG. EV'), 'ŚR. ZUŻYCIE EV');
            assert.strictEqual(trFn('INSTANT EV'), 'ZUŻYCIE CHWILOWE EV');
            assert.strictEqual(trFn('EV DISTANCE'), 'DYSTANS EV');
            assert.strictEqual(trFn('EV EST'), 'EV SZAC.');

            const renderer = new OverlayRenderer({ allowPanel: true });
            const drawSimpleCapture = (tel, effObj, profObj) => {
                const cv = new Canvas(536, 520);
                const texts = [];
                const origText = cv.text.bind(cv);
                cv.text = (str, x, y, size, color, opts) => {
                    texts.push({ str, x, y, size, color, align: opts && opts.align });
                    return origText(str, x, y, size, color, opts);
                };
                renderer._paintRightFuel(cv, tel, unitsMod.METRIC_PRESET, effObj, false, profObj);
                return { cv, texts };
            };

            const simpleEvDrive = drawSimpleCapture(
                { bcEvKmPerKwh: 5.0, bcEdriveKm: 12.4, hvKw: 14.0, speedKmh: 50 },
                { evKmPerKwh: 4.0, evInstKmPerKwh: 4.0, evIsRegen: false },
                { vehicleType: 'phev', isEv: true, mode: 'ev_drive' }
            );
            assert.strictEqual(simpleEvDrive.texts.find((t) => t.y < 200).str, 'ŚR. ZUŻYCIE EV');
            assert.strictEqual(simpleEvDrive.texts.find((t) => t.y === 226).str, '20.0 kWh/100km');
            assert.strictEqual(simpleEvDrive.texts.find((t) => t.y === 304).str, 'ZUŻYCIE CHWILOWE EV');
            assert.strictEqual(simpleEvDrive.texts.find((t) => t.y === 350).str, '25.0 kWh/100km');
            const simpLblDrive = simpleEvDrive.texts.find((t) => t.y === 418);
            const simpValDrive = simpleEvDrive.texts.find((t) => t.y === 452);
            assert(simpLblDrive && simpLblDrive.str === 'DYSTANS EV' && simpLblDrive.x === 194 && simpLblDrive.align === 'center' && simpLblDrive.size === 20);
            assert(simpValDrive && simpValDrive.str === '12.4 km' && simpValDrive.x === 194 && simpValDrive.align === 'center' && simpValDrive.size >= 30);

            const simpleEvRegen = drawSimpleCapture(
                { hvKw: -9.5, speedKmh: 65 },
                { evKmPerKwh: null, evInstKmPerKwh: null, evIsRegen: true, tripAvgEvKmPerKwh: 6.25, estEdriveDistKm: 3.2 },
                { vehicleType: 'phev', isEv: true, mode: 'ev_regen' }
            );
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 226).str, '16.0 kWh/100km', 'Simple EV mode falls back to tripAvgEvKmPerKwh');
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 304).str, 'REKUPERACJA');
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 304).color, '#38c7ff');
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 350).str, '0.0 kWh/100km', 'Simple EV regen must render 0.0 kWh/100km instead of 5.3');
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 350).color, '#38c7ff');
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 418).str, 'EV SZAC.');
            assert.strictEqual(simpleEvRegen.texts.find((t) => t.y === 452).str, '3.2 km');

            // Verify ICE omits PHEV EV distance under Simple card
            const simpleIce = drawSimpleCapture(
                { bcFuelLPer100km: 7.5, hvKw: null },
                { fuelInstLPer100km: 8.2, isDfco: false },
                { vehicleType: 'ice', isEv: false, mode: 'gas_warm' }
            );
            assert.strictEqual(simpleIce.texts.find((t) => t.y >= 410), undefined, 'Pure ICE Simple card must not show EV distance');

            // 5. OEM card (_paintRightTrip) draws centered PHEV EV distance under status / "Jazda elektryczna"/"Rekuperacja"
            const drawOemCapture = (tel, effObj, profObj) => {
                const cv = new Canvas(536, 520);
                const texts = [];
                const origText = cv.text.bind(cv);
                cv.text = (str, x, y, size, color, opts) => {
                    texts.push({ str, x, y, size, color, align: opts && opts.align });
                    return origText(str, x, y, size, color, opts);
                };
                renderer._paintRightTrip(cv, tel, null, profObj, unitsMod.METRIC_PRESET, effObj, 'blue');
                return { cv, texts };
            };
            const oemPhev = drawOemCapture(
                { avgEvKmPerKwh: 5.5, bcEdriveKm: 12.4, hvKw: -6.0, speedKmh: 55 },
                { evKmPerKwh: null, evIsRegen: true },
                { vehicleType: 'phev', isEv: true, mode: 'ev_regen' }
            );
            const oemStatus = oemPhev.texts.find((t) => t.y === 407 && t.color === '#38c7ff');
            const oemEdTexts = oemPhev.texts.filter((t) => t.y === 445 && t.color === '#38c7ff');
            assert(oemStatus && oemStatus.str === 'REKUPERACJA', 'OEM status line renders REKUPERACJA');
            assert(oemEdTexts.some((t) => t.str === '12.4 km' && t.size >= 26), 'OEM card renders larger native bcEdriveKm centered underneath at y=445');

            const oemPhevEst = drawOemCapture(
                { hvKw: 12.0, speedKmh: 55 },
                { evKmPerKwh: 5.0, evIsRegen: false, estEdriveDistKm: 4.7 },
                { vehicleType: 'phev', isEv: true, mode: 'ev_drive' }
            );
            assert(oemPhevEst.texts.some((t) => t.y === 445 && t.color === '#9fc4e8' && t.str === 'EV SZAC.  '), 'OEM card falls back to estEdriveDistKm label');
            assert(oemPhevEst.texts.some((t) => t.y === 445 && t.color === '#38c7ff' && t.str === '4.7 km'), 'OEM card falls back to estEdriveDistKm value');

            const oemIce = drawOemCapture(
                { bcFuelLPer100km: 7.4 },
                { fuelLPer100km: 7.1, isDfco: false },
                { vehicleType: 'ice', isEv: false, mode: 'gas_warm' }
            );
            assert.strictEqual(oemIce.texts.find((t) => t.y === 445), undefined, 'Pure ICE OEM card must not draw EV distance row');

            // 6. rwKey invalidates on isEv transition (PHEV petrol <-> EV) & bcEdriveKm change in Simple mode
            const simpleModel = {
                units: unitsMod.METRIC_PRESET,
                profile: { vehicleType: 'phev', isEv: true, mode: 'ev_drive', engineOn: false },
                efficiency: { evKmPerKwh: 5.0, evInstKmPerKwh: 5.0, evIsRegen: false },
                telemetry: { speedKmh: 50, rpm: 0, hvKw: 10.0, bcEdriveKm: 5.0, bcFuelLPer100km: 6.0, avgEvKmPerKwh: 5.5, media: { active: false, bcStep: 1 }, hudNav: { routeActive: false } },
            };
            const simpleSettings = { enabled: true, widgetMedia: false, widgetTrip: true, efficiencyWidgetStyle: 'simple' };
            renderer.render(simpleModel, simpleSettings, 1000);
            assert.strictEqual(renderer.lastSummary.rightWidgetPage, 'fuel', 'bcStep=1 must select fuel page');
            const kEv = renderer.lastRightWidgetKey;
            simpleModel.profile = { vehicleType: 'phev', isEv: false, mode: 'gas_warm', engineOn: true };
            renderer.render(simpleModel, simpleSettings, 2000);
            const kGas = renderer.lastRightWidgetKey;
            assert.notStrictEqual(kEv, kGas, 'Simple card rwKey must change when PHEV toggles isEv');
            simpleModel.telemetry.bcEdriveKm = 5.2;
            renderer.render(simpleModel, simpleSettings, 3000);
            assert.notStrictEqual(renderer.lastRightWidgetKey, kGas, 'Simple card rwKey must change when bcEdriveKm changes');

            renderer.close();
        } finally {
            setLanguage(prevLang);
        }
    });

    await test('M Style bottom-bar gear (next_to_d_m): clears KOMBI4 M keep-out, avoids cabin_temp/eta_pill & keeps standard next_to_d unchanged', () => {
        const appSpec = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        const gdSetting = appSpec.settings.find((x) => x.key === 'gearDisplay');
        assert(gdSetting && Array.isArray(gdSetting.options));
        assert.deepStrictEqual(gdSetting.options[0][0], 'below_speed');
        assert.deepStrictEqual(gdSetting.options[1][0], 'next_to_d');
        assert.deepStrictEqual(gdSetting.options[2][0], 'off');
        assert.deepStrictEqual(gdSetting.options[3], ['next_to_d_m', 'Obok D (dolny pasek) dla zegarów M']);

        const r = new OverlayRenderer({ allowPanel: true });
        const mkModel = (vType, unitsObj, extraTel) => ({
            units: unitsObj,
            profile: { vehicleType: vType, engineOn: vType === 'ice', mode: vType === 'ice' ? 'gas_warm' : 'ev_drive', isEv: vType !== 'ice', isCold: false, coldCeilingRpm: null, alert: null },
            efficiency: { evKmPerKwh: 5.5, fuelLPer100km: 7.4, isDfco: false },
            telemetry: Object.assign({
                speedKmh: 72, rpm: vType === 'ice' ? 1800 : 0, hvKw: 12, soc: 65, soc12: 88,
                cabinTempC: 21.5, oilTempC: 90, coolantTempC: 88, stage: 'D', program: 'D', gear: 5,
                hudNav: { routeActive: true, eta: { text: '14:20', remainSec: 600, remainMeters: 5400 } },
            }, extraTel || {}),
        });

        // 1. Standard next_to_d remains 100% unchanged (1461, 650, 26x56)
        r.render(mkModel('ice', unitsMod.METRIC_PRESET), { enabled: true, gearDisplay: 'next_to_d', clusterEtaPill: true, cabinTempDisplay: true }, 1000);
        assert.strictEqual(r.layers.gear_d.visible, true);
        assert.deepStrictEqual(r.layers.gear_d.rect, { x: 1461, y: 650, w: 26, h: 56 });
        assert.strictEqual(r.layers.cabin_temp.rect.x, 1712);

        // 2. next_to_d_m on ICE: clears 1210..1605 keep-out, avoids eta_pill, leaves cabin_temp untouched at 1712
        r.render(mkModel('ice', unitsMod.METRIC_PRESET), { enabled: true, gearDisplay: 'next_to_d_m', clusterEtaPill: true, cabinTempDisplay: true }, 1100);
        assert.strictEqual(r.layers.gear_d.visible, true);
        assert.deepStrictEqual(r.layers.gear_d.rect, { x: 1144, y: 654, w: 54, h: 50 });
        assert(r.layers.gear_d.rect.x + r.layers.gear_d.rect.w <= 1210, 'next_to_d_m default must stay strictly left of 1210');
        assert(r.layers.eta_pill.rect.x + r.layers.eta_pill.rect.w <= r.layers.gear_d.rect.x - 8, 'eta_pill must clear next_to_d_m');
        assert.strictEqual(r.layers.cabin_temp.rect.x, 1712, 'ICE cabin_temp must stay untouched');
        assert.strictEqual(r.lastSummary.showGearDigit, true);

        // 2b. Even at clusterNudgeX=+12, default next_to_d_m must NOT jump above y=644
        r.render(mkModel('ice', unitsMod.METRIC_PRESET), { enabled: true, gearDisplay: 'next_to_d_m', clusterNudgeX: 12 }, 1150);
        assert.strictEqual(r.layers.gear_d.rect.x, 1156);
        assert.strictEqual(r.layers.gear_d.rect.y, 654);

        // 3. next_to_d_m on metric PHEV: shifts 6px left of cabin_temp (1170) to x=1110, avoids eta_pill
        r.render(mkModel('phev', unitsMod.METRIC_PRESET), { enabled: true, gearDisplay: 'next_to_d_m', clusterEtaPill: true, cabinTempDisplay: true }, 1200);
        assert.strictEqual(r.layers.gear_d.visible, true);
        assert.deepStrictEqual(r.layers.gear_d.rect, { x: 1110, y: 654, w: 54, h: 50 });
        assert.strictEqual(r.layers.cabin_temp.rect.x, 1170);
        assert(r.layers.gear_d.rect.x + r.layers.gear_d.rect.w <= r.layers.cabin_temp.rect.x - 6);
        assert(r.layers.eta_pill.rect.x + r.layers.eta_pill.rect.w <= r.layers.gear_d.rect.x - 8);

        // 4. Nudging next_to_d_m into KOMBI4 M-style protected strip (1210..1605) lifts it to y+h <= 644
        r.render(mkModel('ice', unitsMod.METRIC_PRESET), { enabled: true, gearDisplay: 'next_to_d_m', gearNudgeX: 250 }, 1300);
        assert(r.layers.gear_d.rect.x === 1394 && r.layers.gear_d.rect.y + r.layers.gear_d.rect.h <= 644,
            'next_to_d_m nudged inside 1210..1605 must clamp to M_SAFE_BOTTOM=644, got ' + JSON.stringify(r.layers.gear_d.rect));

        // 5. Nudging next_to_d_m right past 1605 allows bottom-bar placement (y=654)
        r.render(mkModel('ice', unitsMod.METRIC_PRESET), { enabled: true, gearDisplay: 'next_to_d_m', gearNudgeX: 520 }, 1400);
        assert.strictEqual(r.layers.gear_d.rect.x, 1664);
        assert.strictEqual(r.layers.gear_d.rect.y, 654);

        // 6. Hides in S/M and on BEV
        r.render(mkModel('ice', unitsMod.METRIC_PRESET, { program: 'S' }), { enabled: true, gearDisplay: 'next_to_d_m' }, 1500);
        assert.strictEqual(r.layers.gear_d.visible, false);
        r.render(mkModel('bev', unitsMod.METRIC_PRESET, { frangeKm: 0, erangeKm: 300 }), { enabled: true, gearDisplay: 'next_to_d_m' }, 1600);
        assert.strictEqual(r.layers.gear_d.visible, false);
        r.close();
    });

    await test('YanosikTracker: unmarked_police > 3 km auto-dismisses after 15 s (only unmarked_police)', () => {
        const { YanosikTracker, UNMARKED_FAR_DIST_M, UNMARKED_FAR_TTL_MS } = require(path.join(APP_DIR, 'yanosik_tracker'));
        assert.strictEqual(UNMARKED_FAR_DIST_M, 3000);
        assert.strictEqual(UNMARKED_FAR_TTL_MS, 15000);

        const mkRaw = (category, distM, wallMs, popupVisible) => ({
            v: 1, ts_ms: wallMs, mode: 'yanosik', carplay_visible: true, carplay_session: true,
            popup_visible: popupVisible !== false, category, dist_m: distM,
        });

        // 1. unmarked_police at 4.0 km stays visible for 14.999 s, expires at 15 s, stays suppressed while static popup remains
        const trk = new YanosikTracker({ pollIntervalMs: 100000, getLanguage: () => 'pl' });
        let wall = 100000;
        let m = 1000;
        trk.feedRaw(mkRaw('unmarked_police', 4000, wall, true), m);
        const a0 = trk.snapshot(wall, m, 90, true);
        assert(a0 && a0.category === 'unmarked_police' && a0.distM === 4000);

        // Step in 3 s increments up to 14.9 s (stays visible)
        for (let k = 1; k <= 4; k++) {
            m += 3000; wall += 3000;
            trk.feedRaw(mkRaw('unmarked_police', 4000, wall, true), m);
            assert(trk.snapshot(wall, m, 90, true) !== null, 'must stay visible before 15 s (elapsed=' + (m - 1000) + 'ms)');
        }
        m += 2999; wall += 2999; // elapsed = 14999 ms
        trk.feedRaw(mkRaw('unmarked_police', 4000, wall, true), m);
        assert(trk.snapshot(wall, m, 90, true) !== null, 'must stay visible at 14999 ms');

        m += 1; wall += 1; // elapsed = 15000 ms
        trk.feedRaw(mkRaw('unmarked_police', 4000, wall, true), m);
        assert.strictEqual(trk.snapshot(wall, m, 90, true), null, 'must auto-dismiss unmarked_police > 3 km at 15000 ms');

        // Same static popup still on CarPlay must NOT re-appear
        m += 2000; wall += 2000;
        trk.feedRaw(mkRaw('unmarked_police', 4000, wall, true), m);
        assert.strictEqual(trk.snapshot(wall, m, 90, true), null, 'dismissed static unmarked_police popup must stay suppressed');

        // 2. unmarked_police at 3.2 km (initial > 3 km) still expires at 15 s even after remaining dist drops below 3 km
        const trk32 = new YanosikTracker({ pollIntervalMs: 100000, getLanguage: () => 'pl' });
        wall = 200000; m = 1000;
        trk32.feedRaw(mkRaw('unmarked_police', 3200, wall, true), m);
        assert(trk32.snapshot(wall, m, 108, true) !== null);
        for (let i = 0; i < 4; i++) { m += 3000; wall += 3000; trk32.feedRaw(mkRaw('unmarked_police', 3200, wall, true), m); assert(trk32.snapshot(wall, m, 108, true) !== null); }
        m += 3000; wall += 3000; // elapsed = 15000 ms, driven = 450 m -> remM = 2750 m (< 3000 m)
        trk32.feedRaw(mkRaw('unmarked_police', 3200, wall, true), m);
        assert.strictEqual(trk32.snapshot(wall, m, 108, true), null, 'initial 3.2 km unmarked_police must still dismiss at 15 s');

        // 3. unmarked_police disappearing from CarPlay (reckon mode) also expires at 15 s
        const trkGone = new YanosikTracker({ pollIntervalMs: 100000, getLanguage: () => 'pl' });
        wall = 300000; m = 1000;
        trkGone.feedRaw(mkRaw('unmarked_police', 4500, wall, true), m);
        assert(trkGone.snapshot(wall, m, 90, true) !== null);
        for (let i = 0; i < 5; i++) {
            m += 3000; wall += 3000;
            trkGone.feedRaw({ v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true, popup_visible: false, category: '', dist_m: -1 }, m);
            const res = trkGone.snapshot(wall, m, 90, true);
            if (i < 4) assert(res !== null && res.mode === 'reckon');
            else assert.strictEqual(res, null, 'reckoned unmarked_police > 3 km must dismiss at 15 s');
        }

        // 4. unmarked_police at exact 3000 m (NOT > 3000 m) stays past 15 s
        const trkExact = new YanosikTracker({ pollIntervalMs: 100000, getLanguage: () => 'pl' });
        wall = 400000; m = 1000;
        trkExact.feedRaw(mkRaw('unmarked_police', 3000, wall, true), m);
        assert(trkExact.snapshot(wall, m, 90, true) !== null);
        for (let i = 0; i < 6; i++) { m += 3000; wall += 3000; trkExact.feedRaw(mkRaw('unmarked_police', 3000, wall, true), m); }
        assert(trkExact.snapshot(wall, m, 90, true) !== null, 'unmarked_police at exact 3000 m must NOT auto-dismiss at 15 s');

        // 5. Other categories > 3 km (e.g. speed_camera, police, section_control) stay past 15 s
        for (const cat of ['speed_camera', 'police', 'section_control', 'inspection', 'accident']) {
            const trkOther = new YanosikTracker({ pollIntervalMs: 100000, getLanguage: () => 'pl' });
            wall = 500000; m = 1000;
            trkOther.feedRaw(mkRaw(cat, 4500, wall, true), m);
            assert(trkOther.snapshot(wall, m, 90, true) !== null);
            for (let i = 0; i < 6; i++) {
                m += 3000; wall += 3000;
                trkOther.feedRaw(mkRaw(cat, 4500, wall, true), m);
                assert(trkOther.snapshot(wall, m, 90, true) !== null, cat + ' > 3 km must NOT expire at 15 s');
            }
        }
    });

    console.log('\nAll ' + passed + ' tests passed.');
    process.exit(0);
})().catch((err) => {
    console.error('\nTEST FAILED:', err && err.stack ? err.stack : err);
    process.exit(1);
});
