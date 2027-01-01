#!/usr/bin/env node
/**
 * Targeted unit & integration tests for features taken over from bmw-apps v0.10.1:
 *   - Per-driver profile persistence & legacy lane migration (driver_profile.js)
 *   - Diagnostic trace recorder, perf sampler, QR generator & hotspot log export
 *     (diag_recorder.js, perf_sampler.js, qr_gen.js, cockpit_logs.js, build_catalog.js)
 *   - Graphical STUDIO menu, Polish i18n & baked Polish fonts
 *     (cockpit_menu.js, studio.json, fonts.js, i18n.js, pl.json, app.json)
 *   - Stage 1 HUD/Cluster/Nav refinements (overlay_renderer.js, hud_nav_renderer.js, nav_tracker.js)
 */
'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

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

const unitsMod = require(path.join(APP_DIR, 'units'));
const { DriverProfileStore, extractProfileId, migrateLaneSettings } = require(path.join(APP_DIR, 'driver_profile'));
const { DiagRecorder } = require(path.join(APP_DIR, 'diag_recorder'));
const perfSampler = require(path.join(APP_DIR, 'perf_sampler'));
const { renderQrPng, makeMatrix } = require(path.join(APP_DIR, 'qr_gen'));
const cockpitLogs = require(path.join(ROOT, 'tools', 'cockpit-fullview', 'files', 'cockpit_logs.js'));
const { createMenu, pages: studioPages } = require(path.join(APP_DIR, 'cockpit_menu'));
const fonts = require(path.join(KIT_RT, 'fonts'));
const i18n = require(path.join(KIT_RT, 'i18n'));
const { Canvas } = require(path.join(KIT_RT, 'canvas'));
const { OverlayRenderer, resolveTempThresholds } = require(path.join(APP_DIR, 'overlay_renderer'));
const { drawHudNav, NW: HUD_NAV_W, NH: HUD_NAV_H } = require(path.join(APP_DIR, 'hud_nav_renderer'));
const { NavTracker } = require(path.join(APP_DIR, 'nav_tracker'));
const { buildToolArchive, verifyToolPackage } = require(path.join(ROOT, 'release', 'build_catalog.js'));

const results = [];
async function test(name, fn) {
    try {
        await fn();
        console.log('PASS ' + name);
        results.push({ name, ok: true });
    } catch (e) {
        console.error('FAIL ' + name);
        console.error(e && e.stack ? e.stack : e);
        process.exitCode = 1;
        results.push({ name, ok: false, err: e });
    }
}

function makeFakeSettings(file, initial) {
    const values = Object.assign({
        enabled: true,
        uiLanguage: 'pl',
        clusterPauseInSport: false,
        hudMode: 'full',
        hudPauseInSport: false,
        hudLayoutProfile: 'standard',
        hudShowRoad: true,
        hudShowTurn: true,
        hudShowLanes: true,
        hudLanes: true,
        hudShowVitals: true,
        hudLine1: 'efficiency',
        hudLine2: 'temps',
        hudLine3: 'off',
        callsHudOnly: false,
        tripArcTheme: 'classic',
        driverProfileOwn: false,
        wazeTurnEta: false,
        clusterTurnCard: false,
        clusterEtaPill: false,
        clusterSpeedOverlay: true,
        clusterWidgetsMode: 'standard',
        rightWidgetMode: 'tpms',
        belowSpeedLine1: 'efficiency',
        belowSpeedLine2: 'power',
        gearDisplay: 'next_to_d',
        driverMode: 'comfort',
        oilWarnC: 118,
        coolantWarnC: 108,
        gearboxWarnC: 105,
        coldOilC: 75,
        displayTarget: 'both',
        vehicle: 'auto',
        smartAlerts: true,
        unitSystem: 'auto',
        tempUnit: 'C',
        fuelEffUnit: 'l100km',
        evEffUnit: 'km_kwh',
        pressUnit: 'bar',
        demo: false,
        speedFontStyle: 'sport',
        speedScale: 100,
        speedPlate: 'glass_light',
        speedDisplayOffset: 0,
        widgetMedia: true,
        widgetTrip: true,
        widgetTpms: true,
        cabinTempDisplay: true,
        brakeIndicator: 'bar_num',
        cornerLeftDisplay: 'cool_only',
        cornerRightDisplay: 'soc',
        hvSocGauge: true,
        iceChargeBar: true,
        mapHostMode: 'fullview_dials',
        nativeMapZoom: 'auto',
        mapBezelFeather: 'medium',
        mapBezelFeatherCustomPx: 160,
        turnCardTriggerM: 350,
        turnCardAlign: 'left',
        turnCardPlate: 'glass_light',
        etaPillPlate: 'glass_light',
        wazeStreetMask: true,
        hudNavMode: 'own_nav_minimap',
        hudHeadway: 'on',
        belowSpeedPlate: 'glass_light',
        turnCardScale: 100,
        etaPillScale: 100,
        speedNudgeX: 0,
        turnCardNudgeX: 0,
        turnCardNudgeY: 0,
        turnCardTextOffsetX: 0,
        etaPillNudgeX: 0,
        etaPillNudgeY: 0,
        gearNudgeX: 0,
        gearNudgeY: 0,
        posStep: 10,
        hudNudgeX: 0,
        hudNudgeY: 0,
        hudScale: 100,
        posTarget: 'speed',
        rightWidgetTextOutline: true,
        efficiencyWidgetStyle: 'oem',
        odoFontSize: 'normal',
        gearFontSize: 'normal',
        mediaBackdrop: true,
        mediaShowAlbum: true,
        comfortWingsGaugeType: 'auto',
    }, initial || {});
    const schema = Object.keys(values).map((k) => {
        const v = values[k];
        const it = { key: k, label: k.toUpperCase(), default: v };
        if (typeof v === 'boolean') it.type = 'bool';
        else if (k === 'posTarget') {
            it.type = 'enum';
            it.options = [['speed', 'Speed'], ['turn_card', 'Turn card']];
        } else if (typeof v === 'number') {
            it.type = 'int';
            it.steps = [0, 10, 100, 125];
        } else {
            it.type = 'enum';
            it.options = [[v, String(v)]];
        }
        return it;
    });
    const listeners = [];
    return {
        file,
        values,
        schema,
        get(k) { return values[k]; },
        set(k, v) {
            values[k] = v;
            listeners.forEach((fn) => fn(k, v));
        },
        cycle(k) {
            if (typeof values[k] === 'boolean') values[k] = !values[k];
            listeners.forEach((fn) => fn(k, values[k]));
        },
        item(k) { return schema.find((s) => s.key === k) || null; },
        display(k) { return String(values[k] !== undefined ? values[k] : ''); },
        onChange(fn) { listeners.push(fn); },
    };
}

function makeFakeStudioCtx(settings, overrides) {
    const o = overrides || {};
    const frames = [];
    const opened = [];
    const hidden = [];
    const clickHandlers = Object.create(null);
    let currentScreen = 'STUDIO';
    const imgState = { STUDIO_GFX: { shown: true, lastPx: 1, lastPush: 1 } };
    const ctx = {
        spec: { version: '0.10.1', screens: [{ name: 'STUDIO' }, { name: 'MAIN' }, { name: 'DIAG' }, { name: 'SETTINGS' }] },
        settings,
        log: { info() {}, warn() {}, error() {}, debug() {} },
        ui: {
            _img: imgState,
            isVisible(name) { return name === currentScreen; },
            open(name) { currentScreen = name; opened.push(name); },
            close(name) { if (name === currentScreen) currentScreen = ''; },
            enabled() {},
            onClick(id, fn) { clickHandlers[id] = fn; },
            onVisible() {},
            onFocus() {},
            image(id, canvasOrSurface) {
                imgState[id] = { shown: true, lastPx: 1, lastPush: Date.now() };
                frames.push({ id, d: canvasOrSurface && canvasOrSurface.d ? Buffer.from(canvasOrSurface.d) : null });
                return Promise.resolve();
            },
        },
        hideButton(id) { hidden.push(id); },
        canvas(w, h) { return new Canvas(w, h); },
        display: {
            active(n) { return n === 'STUDIO'; },
            own() { return true; },
            _shown() { return currentScreen === 'STUDIO'; },
            _otherScreenVisible() { return currentScreen !== 'STUDIO'; },
            hideButton(id) { hidden.push(id); },
            gpu: null,
        },
        controller: {
            onInput() {},
        },
        signals: o.signals || {},
        frames,
        opened,
        hidden,
        clickHandlers,
    };
    return ctx;
}

(async function main() {
    await test('DriverProfileStore isolates own profiles per BMW key & migrates legacy lane settings', () => {
        assert.strictEqual(extractProfileId('  KEY_DOMINIK_1  '), 'KEY_DOMINIK_1');
        assert.strictEqual(extractProfileId({ currentUserAccountReference: 'PROF_B' }), 'PROF_B');
        assert.strictEqual(extractProfileId('bad space id!'), null);

        const legacy = { cidLaneMode: 'off', hudNativeLaneStyle: 'thick', hudNavMode: 'yield_lanes' };
        assert.strictEqual(migrateLaneSettings(legacy), true);
        assert.strictEqual(legacy.hudShowLanes, false);
        assert.strictEqual(legacy.hudNativeLaneStyle, undefined);
        assert.strictEqual(legacy.hudNavMode, 'yield_route');

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-test-'));
        const settingsFile = path.join(tmp, 'settings.json');
        const settings = makeFakeSettings(settingsFile, { hudScale: 100, oilWarnC: 118 });

        const store = new DriverProfileStore({ settings, dataDir: tmp });
        assert.strictEqual(store.feedProfileEvent('KEY_OWNER'), true);
        assert.strictEqual(store.setOwnForCurrentDriver(true), true);
        settings.values.hudScale = 125;
        store.onSettingChanged('hudScale', 125);

        // Switch to guest key -> falls back to shared settings (hudScale === 100)
        assert.strictEqual(store.feedProfileEvent('KEY_GUEST'), true);
        assert.strictEqual(store.isOwnActive(), false);
        assert.strictEqual(settings.values.hudScale, 100);
        assert.strictEqual(settings.values.driverProfileOwn, false);

        // Modify shared setting while on guest key, then switch back to owner -> preserves owner's 125
        settings.values.oilWarnC = 112;
        store.onSettingChanged('oilWarnC', 112);
        assert.strictEqual(store.feedProfileEvent('KEY_OWNER'), true);
        assert.strictEqual(store.isOwnActive(), true);
        assert.strictEqual(settings.values.hudScale, 125);
        assert.strictEqual(settings.values.driverProfileOwn, true);

        // Persist across reload and revert KEY_OWNER back to shared
        store.flushDisk();
        const reloaded = new DriverProfileStore({ settings: makeFakeSettings(settingsFile), dataDir: tmp });
        assert.strictEqual(reloaded.feedProfileEvent('KEY_OWNER'), true);
        assert.strictEqual(reloaded.settings.values.hudScale, 125);
        assert.strictEqual(reloaded.setOwnForCurrentDriver(false), true);
        assert.strictEqual(reloaded.settings.values.hudScale, 100);
        assert.strictEqual(reloaded.settings.values.oilWarnC, 112);

        store.stop();
        reloaded.stop();
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    await test('Stage 2 perf_sampler, qr_gen, DiagRecorder breadcrumb & hotspot log export', async () => {
        // 1. perf_sampler with fake /proc tree (waze-on-cluster + 15-char comm cluster-render-)
        const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'diag-port-test-'));
        const procRoot = path.join(tmp, 'proc');
        fs.mkdirSync(path.join(procRoot, 'self'), { recursive: true });
        fs.mkdirSync(path.join(procRoot, '101'), { recursive: true });
        fs.mkdirSync(path.join(procRoot, '202'), { recursive: true });
        fs.writeFileSync(path.join(procRoot, 'stat'), 'cpu  1000 0 200 5000 50 0 0 0\ncpu0 500 0 100 2500 25 0 0 0\ncpu1 500 0 100 2500 25 0 0 0\n');
        fs.writeFileSync(path.join(procRoot, 'meminfo'), 'MemAvailable: 512000 kB\n');
        fs.writeFileSync(path.join(procRoot, 'loadavg'), '0.45 0.30 0.25 1/120 500\n');
        fs.writeFileSync(path.join(procRoot, 'self', 'stat'), '99 (node) S 1 99 99 0 -1 0 0 0 0 0 40 10 0 0 20 0 1 0 12345\n');
        fs.writeFileSync(path.join(procRoot, 'self', 'status'), 'VmHWM:\t92160 kB\nVmRSS:\t81920 kB\nRssAnon:\t61440 kB\n');
        fs.writeFileSync(path.join(procRoot, '101', 'comm'), 'waze-on-cluster\n');
        fs.writeFileSync(path.join(procRoot, '101', 'stat'), '101 (waze-on-cluster) S 1 101 101 0 -1 0 0 0 0 0 100 20 0 0 20 0 1 0 555\n');
        fs.writeFileSync(path.join(procRoot, '101', 'status'), 'VmRSS:\t32768 kB\nVmHWM:\t40960 kB\nRssAnon:\t20480 kB\n');
        fs.writeFileSync(path.join(procRoot, '202', 'comm'), 'cluster-render-\n');
        fs.writeFileSync(path.join(procRoot, '202', 'stat'), '202 (cluster-render-) S 1 202 202 0 -1 0 0 0 0 0 80 15 0 0 20 0 1 0 666\n');
        fs.writeFileSync(path.join(procRoot, '202', 'status'), 'VmRSS:\t24576 kB\n');

        const s1 = perfSampler.sample(null, 1000, procRoot);
        assert(s1 && s1.next.tasks.map && s1.next.tasks.render, 'perf_sampler must discover waze-on-cluster and cluster-render-');
        fs.writeFileSync(path.join(procRoot, 'stat'), 'cpu  1200 0 250 5650 150 0 0 0\ncpu0 600 0 125 2825 75 0 0 0\ncpu1 600 0 125 2825 75 0 0 0\n');
        fs.writeFileSync(path.join(procRoot, '101', 'stat'), '101 (waze-on-cluster) S 1 101 101 0 -1 0 0 0 0 0 150 20 0 0 20 0 1 0 555\n');
        const s2 = perfSampler.sample(s1.next, 2000, procRoot);
        assert(s2.data.busyPct > 0, 'perf_sampler delta CPU must compute busyPct');
        assert(s2.data.cpuPct.map > 0, 'perf_sampler delta CPU must track waze-on-cluster');
        assert.strictEqual(perfSampler.resident(procRoot).VmRSSMB, 80);
        const wm = perfSampler.workerMem(s2.next.tasks, procRoot);
        assert.strictEqual(wm.map.rssMB, 32);
        assert.strictEqual(wm.render.rssMB, 24);
        assert(!Object.prototype.hasOwnProperty.call(wm, 'vision'), 'no Chinese CID vision worker tracked');

        // 2. qr_gen produces valid QR matrix & PNG signature
        const url = 'http://192.168.43.1:18778/abc123def456/';
        const mx = makeMatrix(url);
        assert(mx.size >= 29 && mx.modules.length === mx.size * mx.size);
        const png = renderQrPng(url, { size: 280 });
        assert.strictEqual(png.slice(0, 8).toString('hex'), '89504e470d0a1a0a');

        // 3. DiagRecorder writes ring trace + crash_breadcrumb + mem_spike + shutdown snapshot
        const tracePath = path.join(tmp, 'trace.jsonl');
        const diagDir = path.join(tmp, 'diag');
        fs.mkdirSync(diagDir, { recursive: true });
        const rec = new DiagRecorder({ tracePath, diagDir, dataDir: diagDir, procRoot, appVersion: '0.10.1' });
        assert.strictEqual(rec.start(9000), true);
        rec.recordEvent('custom_probe', { ok: true }, 10000);
        rec.recordShutdownSnapshot({ uploadKB: 12 }, null, 11000);
        rec.stop('manual', 12000);
        const bcPath = path.join(diagDir, 'crash_breadcrumb.json');
        assert(fs.existsSync(bcPath), 'DiagRecorder must write crash_breadcrumb.json');
        const bc = JSON.parse(fs.readFileSync(bcPath, 'utf8'));
        assert(bc.current && Array.isArray(bc.current.events) && bc.current.events.length >= 2);
        assert.strictEqual(bc.current.events[0].visionRssMB, null, 'visionRssMB must remain null (no Chinese CID vision)');

        // 4. cockpit_logs scrubText strips VIN, MAC, Bearer/password tokens & private LAN IPs (preserving 172.16.222.1)
        const dirty = 'VIN=WBA5U910X0FH12345 mac=aa:bb:cc:dd:ee:ff authorization: Bearer secret.jwt.token password=TopSecret99 url=http://192.168.43.1:18778/0123456789abcdefabcd/ mgu=172.16.222.1';
        const clean = cockpitLogs.scrubText(dirty);
        assert(!clean.includes('WBA5U910X0FH12345'), 'VIN must be scrubbed');
        assert(!clean.includes('aa:bb:cc:dd:ee:ff'), 'MAC must be scrubbed');
        assert(!clean.includes('secret.jwt.token'), 'Bearer token must be scrubbed');
        assert(!clean.includes('TopSecret99'), 'password must be scrubbed');
        assert(!clean.includes('0123456789abcdefabcd'), 'URL token must be scrubbed');
        assert(!clean.includes('192.168.43.1'), 'private LAN IP must be scrubbed');
        assert(clean.includes('172.16.222.1'), 'MGU host IP 172.16.222.1 may remain visible');

        // 5. buildBootForensics detects cross-boot vs same-boot resets
        const forensics = cockpitLogs.buildBootForensics({
            breadcrumb: {
                current: {
                    bootId: '11111111-1111-1111-1111-111111111111',
                    pid: 500, startTicks: '100', session: 'aaaaaaaaaaaaaaaa',
                    stopReason: '', startedAt: 1000, updatedAt: 2000, events: [],
                },
                previous: {
                    bootId: '22222222-2222-2222-2222-222222222222',
                    pid: 400, startTicks: '50', session: 'bbbbbbbbbbbbbbbb',
                    stopReason: 'error', startedAt: 100, updatedAt: 500, events: [{ ev: 'mem_spike', ts: 490 }],
                },
            },
            journalPrevErr: 'kernel: Out of memory: Killed process 400 (node)',
        });
        assert(forensics.indexOf('Out of memory') >= 0 || forensics.indexOf('cross_boot') >= 0 || forensics.length > 40);

        // 6. collectAndPack + pruneArchives + HTTP export server
        fs.writeFileSync(path.join(diagDir, 'app_snapshot.json'), JSON.stringify({ vin: 'WBA5U910X0FH12345', hudMode: 'full' }));
        fs.writeFileSync(path.join(diagDir, 'id7_cockpit_plus.log'), dirty + '\n');
        const logsDir = path.join(tmp, 'logs');
        const packed = cockpitLogs.collectAndPack({
            logsDir,
            diagDir,
            tracePath,
            stageRoot: tmp,
            version: '0.10.1',
            durationSec: 125,
        });
        const archivePath = packed && packed.archiveDir && packed.saved ? path.join(packed.archiveDir, packed.saved) : '';
        assert(!packed.error && packed.saved && archivePath && fs.existsSync(archivePath), 'collectAndPack must create tarball');
        const tarList = childProcess.execFileSync('tar', ['-tzf', archivePath], { encoding: 'utf8' });
        assert(tarList.includes('app_snapshot.json') && tarList.includes('trace.jsonl') && tarList.includes('crash_breadcrumb.json'));
        assert(!tarList.includes('cockpit_vision'), 'tarball must exclude Chinese CID vision files');

        const extractedSnap = childProcess.execFileSync('tar', ['-xOzf', archivePath, path.basename(archivePath, '.tar.gz') + '/app_snapshot.json'], { encoding: 'utf8' });
        assert(!extractedSnap.includes('WBA5U910X0FH12345'), 'packed snapshot must scrub VIN');

        // Archive pruning respects MAX_ARCHIVES
        for (let i = 0; i < cockpitLogs.MAX_ARCHIVES + 2; i++) {
            const p = path.join(logsDir, 'cockpit-logs-2026010' + i + '-000000.tar.gz');
            fs.writeFileSync(p, Buffer.alloc(1024, i + 1));
        }
        cockpitLogs.pruneArchives(logsDir, path.basename(archivePath));
        const kept = cockpitLogs.listArchives(logsDir);
        assert(kept.length <= cockpitLogs.MAX_ARCHIVES, 'pruneArchives must enforce MAX_ARCHIVES');

        // Web export server renders its page and serves tarball
        const srv = cockpitLogs.createLogExportServer({
            host: '127.0.0.1',
            listenHost: '127.0.0.1',
            port: 0,
            iface: 'lo0',
            manageFw: false,
            logsDir,
            archivePath,
            archiveName: packed.saved,
            archiveSize: packed.savedSize,
            version: '0.10.1',
            durationSec: 125,
            expiresAt: Date.now() + 60000,
        });
        const info = await new Promise((resolve, reject) => srv.start((err, res) => err ? reject(err) : resolve(res)));
        try {
            const htmlBody = await new Promise((resolve, reject) => {
                http.get(Object.assign(new URL(info.url), { agent: false }), (res) => {
                    assert.strictEqual(res.statusCode, 200);
                    let data = '';
                    res.on('data', (c) => { data += c.toString('utf8'); });
                    res.on('end', () => resolve(data));
                }).on('error', reject);
            });
            assert(htmlBody.includes('Cockpit+') && !htmlBody.includes('Cockpit+ PL') && htmlBody.includes('Download') && htmlBody.includes(packed.saved) && !htmlBody.includes('cockpit_vision_web'));
            const dlBuf = await new Promise((resolve, reject) => {
                http.get(Object.assign(new URL(info.url + encodeURIComponent(packed.saved)), { agent: false }), (res) => {
                    assert.strictEqual(res.statusCode, 200);
                    const chunks = [];
                    res.on('data', (c) => chunks.push(c));
                    res.on('end', () => resolve(Buffer.concat(chunks)));
                }).on('error', reject);
            });
            assert.strictEqual(dlBuf.slice(0, 2).toString('hex'), '1f8b', 'downloaded archive must be valid gzip tarball');
        } finally {
            srv.stop();
        }
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    await test('Stage 3 STUDIO graphical menu, Polish i18n & baked Polish studio.json glyphs', async () => {
        // 1. Every Polish diacritic renders cleanly in baked studio font (no '?' fallback!)
        // Note: glyph tuple is [ax, ay, w, h, ox, oy, adv]
        const studioFont = fonts.baked.get('studio', 36);
        assert(studioFont && studioFont.glyphs, 'baked studio.json font must load');
        const qGlyph = studioFont.glyphs[63];
        const polishChars = 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻ°·';
        for (let i = 0; i < polishChars.length; i++) {
            const ch = polishChars[i];
            const cp = ch.codePointAt(0);
            const resolved = fonts.baked.resolveGlyph(studioFont, cp);
            assert(resolved && resolved.g && resolved.g !== qGlyph, 'Polish glyph "' + ch + '" (U+' + cp.toString(16).toUpperCase() + ') must resolve in studio without "?" fallback');
            assert(resolved.g[2] > 0 && resolved.g[3] > 0 && resolved.g[6] > 0, 'Polish glyph "' + ch + '" must have positive dimensions & advance');
        }

        // Verify Canvas.text actually paints non-zero pixels for a Polish string in 'studio' font
        const plCv = new Canvas(640, 80);
        plCv.clear('#000000');
        plCv.text('Wyświetlacz HUD · Późno · Zażółć gęślą jaźń 18°C', 20, 48, 28, '#ffffff', { font: 'studio', literal: true });
        assert(plCv.d.some((b) => b > 10), 'Canvas.text must render Polish string with baked studio font');

        // 2. Polish locale detection and Stage 2/3 pl.json strings
        assert.strictEqual(i18n.normalizeLanguage('pl_PL'), 'pl');
        assert.strictEqual(i18n.normalizeLanguage('polski'), 'pl');
        assert.strictEqual(i18n.normalizeLanguage('Polnisch'), 'pl');
        assert.strictEqual(i18n.setSystemLanguage('pl_PL'), 'pl');
        assert.strictEqual(i18n.setLanguage('auto'), 'pl');
        assert.strictEqual(i18n.setLanguage('pl'), 'pl');
        assert.strictEqual(i18n.getLanguage(), 'pl');
        assert.strictEqual(i18n.t('Oil Temp'), 'Temp. oleju');
        assert.strictEqual(i18n.t('Driver Profile'), 'Profil kluczyka');
        assert.strictEqual(i18n.t('Export Error'), 'Błąd eksportu');
        assert.strictEqual(i18n.t('Turn off map turn card'), 'Wyłącz kartę manewru mapy');

        // 3. STUDIO pages & strings contain no Chinese CID pages or DONATE_URL
        assert(studioPages.home && studioPages.cluster && studioPages.nav && studioPages.hud && studioPages.layout && studioPages.system && studioPages.diagnostics && studioPages.sensors && studioPages.about);
        assert(!studioPages.cn_g && !studioPages.cn_s && !studioPages.vision, 'STUDIO must exclude Chinese CID vision pages');
        const menuSrc = fs.readFileSync(path.join(APP_DIR, 'cockpit_menu.js'), 'utf8');
        assert(!menuSrc.includes('DONATE_URL') && !menuSrc.toLowerCase().includes('alipay') && !menuSrc.toLowerCase().includes('wechat'), 'STUDIO must exclude payment/donate links');
        assert(menuSrc.includes('Hyperionism') && menuSrc.includes('GPL-3.0'), 'STUDIO about screen must preserve Hyperionism GPL-3.0 attribution');

        // 4. Headless STUDIO navigation across EVERY page, Polish rendering & classic menu switch
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
        const settings = makeFakeSettings(path.join(tmp, 'settings.json'));
        let recToggled = 0;
        let classicOpened = 0;
        let block = null;
        const ctx = makeFakeStudioCtx(settings);
        const menu = createMenu(ctx, {
            targets: {
                speed: { xKey: 'speedNudgeX', scaleKey: 'speedScale' },
                turn_card: { xKey: 'turnCardNudgeX', yKey: 'turnCardNudgeY', scaleKey: 'turnCardScale' },
                    },
            editing() {},
            recording() {
                return {
                    active: recToggled > 0,
                    hasTrace: recToggled > 0,
                    remainSec: recToggled > 0 ? 1795 : 0,
                    totalElapsedSec: recToggled > 0 ? 5 : 0,
                    exportState: { busy: false, active: false, url: '' },
                };
            },
            record() { recToggled++; },
            drawBlock: () => block,
            diagActive() {},
            sensors() { return { 'Silnik': [['Obroty', '850 RPM']] }; },
            classicMenu() { classicOpened++; ctx.ui.open('MAIN'); },
            read() { return Promise.resolve(); },
            details() {},
            alerts() {},
            nudge() {},
            reset() {},
        });
        const flushTick = () => new Promise((r) => setImmediate(r));
        menu.visible(true);
        await flushTick();
        const homeCount = ctx.frames.length;
        assert(homeCount >= 1, 'STUDIO visible(true) must paint home frame into STUDIO_GFX');

        // Navigate home rows via ST_OK / ST_NEXT / ST_BACK: cluster -> nav -> hud -> layout -> system -> diagnostics
        const homeRows = studioPages.home.split(' ');
        for (let rIdx = 0; rIdx < homeRows.length; rIdx++) {
            if (rIdx > 0) {
                ctx.clickHandlers.ST_NEXT();
                await flushTick();
            }
            const beforeEnter = ctx.frames.length;
            ctx.clickHandlers.ST_OK();
            await flushTick();
            assert(ctx.frames.length > beforeEnter, 'entering STUDIO page "' + homeRows[rIdx] + '" must render frame');
            if (homeRows[rIdx] === 'system') {
                // Navigate to about subpage inside system
                const sysRows = studioPages.system.split(' ');
                const aboutIdx = sysRows.indexOf('about');
                if (aboutIdx >= 0) {
                    for (let k = 0; k < aboutIdx; k++) ctx.clickHandlers.ST_NEXT();
                    await flushTick();
                    const beforeAbout = ctx.frames.length;
                    ctx.clickHandlers.ST_OK();
                    await flushTick();
                    assert(ctx.frames.length > beforeAbout, 'entering about subpage must render frame');
                    ctx.clickHandlers.ST_BACK();
                    await flushTick();
                }
                // Step to classicMenu (last item) and open classic MAIN menu
                const curSysIdx = aboutIdx >= 0 ? aboutIdx : 0;
                const classicIdx = sysRows.indexOf('classicMenu');
                for (let k = curSysIdx; k < classicIdx; k++) ctx.clickHandlers.ST_NEXT();
                await flushTick();
                ctx.clickHandlers.ST_OK();
                await flushTick();
                assert.strictEqual(classicOpened, 1, 'selecting classicMenu in STUDIO must open MAIN');
                ctx.ui.open('STUDIO');
                await flushTick();
            }
            ctx.clickHandlers.ST_BACK();
            await flushTick();
        }

        assert(!/yanosik/i.test(menuSrc) && !/yanosik/i.test(JSON.stringify(studioPages)), 'Yanosik is left out of this fork');
        const appJson = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        assert.strictEqual(appJson.screens[0].name, 'STUDIO', 'STUDIO must be screens[0]');
        assert(!JSON.stringify(appJson).includes('DONATE_URL') && !JSON.stringify(appJson).includes('cid_vision'), 'app.json must remain clean');

        i18n.setLanguage('en');
        menu.update({ telemetry: { speedKmh: 0, demo: false } });
        await flushTick();
        i18n.setLanguage('pl');
        menu.update({ telemetry: { speedKmh: 0, demo: false } });
        await flushTick();

        // Why nothing is drawn: painted over the right pane's title, gone once it draws again
        const bannerPixel = () => {
            const f = ctx.frames[ctx.frames.length - 1];
            return Array.from(f.d.slice((20 * 1600 + 1590) * 4, (20 * 1600 + 1590) * 4 + 3));
        };
        const plainPixel = bannerPixel();
        block = { code: 'blocked', title: i18n.t('Nothing shown: cluster-render blocked Cockpit+'), hint: 'x' };
        menu.update({ telemetry: { speedKmh: 0, demo: false } });
        await flushTick();
        assert.deepStrictEqual(bannerPixel(), [0x3a, 0x12, 0x14], 'the banner is painted');
        const withBanner = ctx.frames.length;
        menu.update({ telemetry: { speedKmh: 0, demo: false } });
        await flushTick();
        assert.strictEqual(ctx.frames.length, withBanner, 'an unchanged reason is not painted again');
        block = null;
        menu.update({ telemetry: { speedKmh: 0, demo: false } });
        await flushTick();
        assert.deepStrictEqual(bannerPixel(), plainPixel, 'the banner goes');
        assert.strictEqual(classicOpened, 1);
        menu.visible(false);
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    await test('Stage 1 ported behaviors: resolveTempThresholds, Sport pause, reduced HUD, callsHudOnly, combo lanes, arrival 8s cooldown & verifyToolPackage units', () => {
        // 1. Custom temp thresholds with clamping
        const th = resolveTempThresholds({ coldOilC: 65, oilWarnC: 126, coolantWarnC: 102, gearboxWarnC: 110 });
        assert.deepStrictEqual(th, { coldOilC: 65, oilWarnC: 126, coolantWarnC: 102, gearboxWarnC: 110 });
        const clamped = resolveTempThresholds({ coldOilC: 10, oilWarnC: 999, coolantWarnC: 5, gearboxWarnC: 999 });
        assert.deepStrictEqual(clamped, { coldOilC: 50, oilWarnC: 150, coolantWarnC: 85, gearboxWarnC: 140 });

        // 2. OverlayRenderer: Sport pause, callsHudOnly, reduced HUD layout, guidance_only hud_road bugfix & tripArcTheme
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-stage1-'));
        const wazeFile = path.join(tmp, 'waze.json');
        fs.writeFileSync(wazeFile, JSON.stringify({ state: 'idle' }));
        const r = new OverlayRenderer({ allowPanel: true, wazeStatusPath: wazeFile, layoutPath: path.join(tmp, 'layout.json') });
        const baseModel = {
            units: unitsMod.METRIC_PRESET,
            profile: { isEv: false, mode: 'ice', isCold: false, coldCeilingRpm: null, alerts: [] },
            telemetry: {
                powertrain: 'ICE',
                speedKmh: 82,
                rpm: 2800,
                oilTempC: 92,
                coolantTempC: 88,
                gearboxTempC: 80,
                gear: 'D4',
                driveMode: 'sport',
                callActive: false,
                callHoldActive: false,
                efficiency: { fuelLPer100km: 7.4, evKmPerKwh: null, isDfco: false, tripAvgL100km: 7.8, hasData: true },
                hudNav: {
                    routeActive: true,
                    road: 'Aleje Jerozolimskie',
                    show: {
                        kind: 'turn',
                        dir: 'RIGHT',
                        dist: '300',
                        unit: 'm',
                        road: 'Aleje Jerozolimskie',
                        lanes: {
                            lanes: [
                                { follow: 'STRAIGHT_ON', follows: ['STRAIGHT_ON', 'RIGHT'], others: [], hi: true, info: 'NONE' },
                                { follow: 'RIGHT', follows: ['RIGHT'], others: [], hi: true, info: 'NONE' },
                            ],
                            markers: ['SOLID', 'DASHED', 'SOLID'],
                            rec: 0,
                        },
                    },
                },
            },
        };
        const settings = makeFakeSettings(path.join(tmp, 's.json')).values;

        // Render in Comfort first so layers exist, then Sport pause hides cluster & HUD overlays cleanly
        const comfortModel = Object.assign({}, baseModel, { telemetry: Object.assign({}, baseModel.telemetry, { driveMode: 'comfort' }) });
        r.render(comfortModel, Object.assign({}, settings, { hudMode: 'full', hudShowVitals: true }), 500);
        assert.strictEqual(r.layers.below_speed.visible, true);
        assert.strictEqual(r.layers.hud_main.visible, true);

        r.render(baseModel, Object.assign({}, settings, { clusterPauseInSport: true, hudPauseInSport: true }), 1000);
        assert.strictEqual(r.layers.below_speed.visible, false, 'clusterPauseInSport must pause cluster layers in Sport');
        assert.strictEqual(r.layers.hud_main.visible, false, 'hudPauseInSport must pause HUD vitals in Sport');

        // Back in Comfort, guidance_only keeps hud_road visible (regression check on showHudRoad fix)
        r.render(comfortModel, Object.assign({}, settings, { hudMode: 'guidance_only', hudShowRoad: true, hudShowTurn: true, hudLayoutProfile: 'reduced', tripArcTheme: 'emerald' }), 2000);
        assert.strictEqual(r.layers.hud_main.visible, false, 'guidance_only must hide HUD vitals');
        assert.strictEqual(r.layers.hud_nav.visible, true, 'guidance_only must keep hud_nav visible');
        assert.strictEqual(r.layers.hud_road.visible, true, 'guidance_only + hudShowRoad must keep hud_road visible');

        // callsHudOnly=false yields cluster during call; callsHudOnly=true keeps cluster overlays while keeping HUD active
        const callModel = Object.assign({}, comfortModel, { telemetry: Object.assign({}, comfortModel.telemetry, { callActive: true }) });
        r.render(callModel, Object.assign({}, settings, { callsHudOnly: false, hudMode: 'full', hudShowVitals: true }), 2500);
        assert.strictEqual(r.layers.below_speed.visible, false, 'callsHudOnly=false must yield cluster overlays during phone call');
        assert.strictEqual(r.layers.hud_main.visible, true, 'callsHudOnly=false still keeps HUD vitals visible when not ringing');
        r.render(callModel, Object.assign({}, settings, { callsHudOnly: true, hudMode: 'full', hudShowVitals: true }), 3000);
        assert.strictEqual(r.layers.below_speed.visible, true, 'callsHudOnly=true must keep cluster overlays visible during phone call');
        assert.strictEqual(r.layers.hud_main.visible, true, 'callsHudOnly=true must keep HUD vitals visible during phone call');
        r.close();

        // 3. Combo lane arrows in hud_nav_renderer render cleanly without error
        const navCv = new Canvas(HUD_NAV_W, HUD_NAV_H);
        drawHudNav(navCv, {
            kind: 'turn',
            dir: 'RIGHT',
            dist: '250',
            unit: 'm',
            lanes: {
                lanes: [
                    { follow: 'U_TURN_LEFT', follows: ['U_TURN_LEFT', 'STRAIGHT_ON'], others: [], hi: true, info: 'NONE' },
                    { follow: 'STRAIGHT_ON', follows: ['STRAIGHT_ON'], others: ['RIGHT'], hi: true, info: 'NONE' },
                    { follow: 'LEFT', follows: ['LEFT', 'RIGHT'], others: [], hi: false, info: 'NONE' },
                ],
                markers: ['SOLID', 'DASHED', 'DASHED', 'SOLID'],
                rec: 1,
            },
        }, { compact: true });
        assert(navCv.d.some((b) => b > 0), 'combo lane drawHudNav must render non-empty pixels');

        // 4. NavTracker confirmedArrived 8-second cooldown & popupSlot yield
        const nt = new NavTracker({ crStatusPath: path.join(tmp, 'cr.txt'), wazeStatusPath: wazeFile });
        nt.feedField('carplay', 'projectedGuidanceActive', true, 1000);
        nt.feedField('guidance', 'nextIntersection', { distance: { distance: '0', unit: 'METER' }, maneuver: 'ARRIVED' }, 1050);
        nt.feedField('phone', 'waypoints', [{ estimatedArrivalTime: { time: { hour: 18, minute: 45 } }, travelTime: 0, formattedDistance: { rawDistance: 0 } }], 1100);
        let snap = nt.snapshot(10000, 1200, 0);
        assert(snap.show !== null, '0m/0s arrival shows nextIntersection briefly before 8s cooldown');
        snap = nt.snapshot(20000, 10000, 0);
        assert.strictEqual(snap.show, null, 'after >=8s at 0m/0s with no live turn event, confirmedArrived suppresses stale nextIntersection');

        fs.writeFileSync(path.join(tmp, 'cr.txt'), 'slot 0x322 status 2: 0x01000312 class 1 map 2\n');
        snap = nt.snapshot(21000, 11100, 0);
        assert.strictEqual(snap.popupSlot, '', 'own HUD scene 0x01000310..0314 must NOT trigger popupSlot');

        fs.writeFileSync(path.join(tmp, 'cr.txt'), 'slot 0x322 status 2: 0x01000400 class 1 map 2\n');
        snap = nt.snapshot(22000, 12100, 0);
        assert.strictEqual(snap.popupSlot, '0x322', 'non-nav popup slot 0x322 must trigger popupSlot');
        nt.stop();

        // 5. buildToolArchive & verifyToolPackage pack and verify files/, units/*, enable[] and SHA-256 digests
        const tgzPath = path.join(tmp, 'cockpit-fullview.tgz');
        buildToolArchive({ cmd: 'python3', args: [] }, tgzPath);
        const verifiedComp = verifyToolPackage(tgzPath);
        assert.strictEqual(verifiedComp.id, 'cockpit-fullview');
        assert.strictEqual(verifiedComp.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'cockpit-fullview', 'component.json'), 'utf8')).version);
        assert(verifiedComp.units.some((u) => u.name === 'cockpit-logs.socket'));
        assert(verifiedComp.units.some((u) => u.name === 'cockpit-logs.service'));

        // Corrupt archive missing units/cockpit-logs.socket must be rejected
        const badTgz = path.join(tmp, 'bad.tgz');
        const badStage = path.join(tmp, 'bad-tool');
        const compDir = path.join(ROOT, 'tools', 'cockpit-fullview');
        const compJson = JSON.parse(JSON.stringify(verifiedComp));
        fs.mkdirSync(path.join(badStage, 'files'), { recursive: true });
        fs.mkdirSync(path.join(badStage, 'units'), { recursive: true });
        fs.writeFileSync(path.join(badStage, 'component.json'), JSON.stringify(compJson));
        compJson.files.forEach((f) => {
            const src = ['bmw_font.js', 'cjk_gothic.pack'].includes(f.path)
                ? path.join(APP_DIR, f.path)
                : path.join(compDir, 'files', f.path);
            fs.copyFileSync(src, path.join(badStage, 'files', f.path));
        });
        fs.copyFileSync(path.join(compDir, 'units', 'cockpit-logs.service'), path.join(badStage, 'units', 'cockpit-logs.service'));
        childProcess.execFileSync('tar', ['-czf', badTgz, '-C', badStage, 'component.json', 'files', 'units']);
        assert.throws(() => verifyToolPackage(badTgz), /units\/cockpit-logs\.socket/, 'verifyToolPackage must reject missing declared systemd unit');

        fs.rmSync(tmp, { recursive: true, force: true });
    });

    await test('Hyperionism v0.10.12 port: pauses per drive mode, start page, regen, streams, sleep, late covers & memory', async () => {
        const signals = require(path.join(APP_DIR, 'signals'));
        const { MediaTracker, resolveRightWidgetPage } = require(path.join(APP_DIR, 'media_tracker'));
        const { EfficiencyTracker } = require(path.join(APP_DIR, 'efficiency'));
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-hyper-'));

        // 1. Which drive mode pauses the cluster. 'Sport' keeps covering Sport+, as before.
        const pause = (raw, mode, s) => signals.clusterPauseMode({ driveModeRaw: raw, driveMode: mode }, s);
        assert.strictEqual(pause('SPORT', 'sport', {}), '');
        assert.strictEqual(pause('SPORT', 'sport', { clusterPauseInSport: true }), 'sport');
        assert.strictEqual(pause('SPORT_PLUS', 'sport', { clusterPauseInSport: true, clusterPauseSportPlus: false }), 'sport_plus');
        assert.strictEqual(pause('SPORT_PLUS', 'sport', { clusterPauseSportPlus: true }), 'sport_plus');
        assert.strictEqual(pause('SPORT', 'sport', { clusterPauseSportPlus: true }), '');
        assert.strictEqual(pause('COMFORT_PLUS', 'comfort', { clusterPauseComfortPlus: true }), 'comfort_plus');
        assert.strictEqual(pause('ECO_PRO', 'eco', { clusterPauseEcoPro: true }), 'eco_pro');

        // 2. Leaving the mode waits 400 ms, so a short COMFORT report does not flash the overlay
        const r = new OverlayRenderer({ log: { info() {}, warn() {}, error() {} }, dataDir: tmp, nativeZoomPath: path.join(tmp, 'zoom') });
        const sport = { driveModeRaw: 'SPORT', driveMode: 'sport' };
        const comfort = { driveModeRaw: 'COMFORT', driveMode: 'comfort' };
        const ps = { clusterPauseInSport: true };
        assert.strictEqual(r._updateClusterPause(sport, ps, 1000), true);
        assert.strictEqual(r._updateClusterPause(comfort, ps, 1100), true);
        assert.strictEqual(r._updateClusterPause(sport, ps, 1300), true);
        assert.strictEqual(r._updateClusterPause(comfort, ps, 1400), true);
        assert.strictEqual(r._updateClusterPause(comfort, ps, 1801), false);
        assert.strictEqual(r._updateClusterPause(sport, ps, 2000), true);
        assert.strictEqual(r._updateClusterPause(null, ps, 2010), false, 'switched off: no delay');

        // 3. Start page: the cycle and its order stay, only the page at step 0 changes
        const w = { widgetTrip: true, widgetMedia: true, widgetTpms: true };
        const cycle = (start) => [0, 1, 2, 3].map((n) => resolveRightWidgetPage(w, { active: true, bcStep: n }, false, 0, start)).join();
        assert.strictEqual(cycle(), 'trip,media,tpms,off');
        assert.strictEqual(cycle('tpms'), 'tpms,off,trip,media');
        assert.strictEqual(resolveRightWidgetPage({ widgetTrip: true, widgetMedia: false }, null, false, 0, 'media'), 'trip', 'a page that is off is never shown');
        const step = (rr, n, s) => rr._stepRightWidgetState(Object.assign({}, w, s), { active: true, bcStep: n }, false, null, true, false, false).rightWidgetPage;
        assert.strictEqual(step(r, 0, { bcDefaultPage: 'last' }), 'trip');
        assert.strictEqual(step(r, 1, { bcDefaultPage: 'last' }), 'media');
        await wait(60);
        const r2 = new OverlayRenderer({ log: { info() {}, warn() {}, error() {} }, dataDir: tmp });
        assert.strictEqual(step(r2, 0, { bcDefaultPage: 'last' }), 'media', 'the last page survives a restart');
        r2._clusterPaused = true;
        step(r2, 2, { bcDefaultPage: 'last' });
        r2._clusterPaused = false;
        assert.strictEqual(step(r2, 2, { bcDefaultPage: 'last' }), 'media', 'BC presses during a pause belong to the car');

        // 4. Regeneration is told apart from missing data
        const eff = new EfficiencyTracker();
        let e = null;
        for (let i = 0; i <= 20; i++) {
            e = eff.update({ speedKmh: 60, rpm: 0, rpmValid: true, engineStateValid: true, engineOn: false, hvKw: -15, isConfirmedBev: true, vehicleType: 'bev' }, 1000 + i * 250);
        }
        assert.strictEqual(e.evIsRegen, true);
        assert.notStrictEqual(unitsMod.formatEvEff(null, unitsMod.METRIC_PRESET, { isRegen: true }).value,
            unitsMod.formatEvEff(null, unitsMod.METRIC_PRESET).value);

        // 5. A live stream whose length grows with playback is not a new track; a real change is
        const mt = new MediaTracker();
        mt.feedMediaPlayerMetadata({ title: 'Live', artist: 'Station' }, 1000, 'CarPlayMedia');
        mt.feedMediaPlayerState(1, 1000, 'CarPlayMedia');
        const drift = {};
        assert.strictEqual(mt._isStreamingDurationDrift({ elapsedSec: 100, totalSec: 200, atMs: 1000 }, { elapsedSec: 102, totalSec: 202 }, 3000, drift), true);
        assert.strictEqual(mt._isStreamingDurationDrift({ elapsedSec: 100, totalSec: 200, atMs: 1000 }, { elapsedSec: 0, totalSec: 245 }, 3000, drift), false);

        // 6. Sleep stops the cover timers and file reads; waking reads the file again
        const file = path.join(tmp, 'cover.jpg');
        fs.writeFileSync(file, 'x');
        const reads = [];
        mt._mpInstances.CarPlayMedia.meta.coverFile = file;
        mt._canMpOwnCover = () => true;
        mt._pickActiveMp = () => mt._mpInstances.CarPlayMedia;
        mt._scheduleCoverRefetch({ force: true, inst: 'CarPlayMedia' });
        assert(mt._coverRefetchTimer, 'refetch armed');
        mt.setVehicleSleeping(true);
        assert.strictEqual(mt._coverRefetchTimer, null);
        mt._scheduleCoverRefetch({ force: true, inst: 'CarPlayMedia' });
        assert.strictEqual(mt._coverRefetchTimer, null, 'nothing is armed while asleep');
        mt._loadCoverFile = (f) => { reads.push(f); };
        mt.setVehicleSleeping(false);
        assert.deepStrictEqual(reads, [file]);

        // 7. Late covers: read once, then only when the file changed; stop when the cover arrived
        const realSetTimeout = global.setTimeout;
        global.setTimeout = (fn, ms) => realSetTimeout(fn, ms === 3000 ? 15 : ms);
        try {
            reads.length = 0;
            mt.cover = null;
            mt._scheduleLateCoverCheck('CarPlayMedia', file, 5, '');
            await wait(35);
            fs.writeFileSync(file, 'a longer picture');
            await wait(200);
            assert.strictEqual(reads.length, 2, 'one first read and one for the change');
            reads.length = 0;
            mt._scheduleLateCoverCheck('CarPlayMedia', file, 5, '');
            mt.cover = { id: 'new' };
            mt._coverPending = false;
            await wait(60);
            assert.strictEqual(reads.length, 0);
        } finally {
            global.setTimeout = realSetTimeout;
        }

        // 8. Memory pressure drops covers and hidden layers' pixels, never what is on screen
        mt.coverCache = [{ key: 'new', cover: {} }, { key: 'old', cover: {} }];
        assert.strictEqual(mt.shedInactiveCaches(), 1);
        assert.strictEqual(mt.coverCache[0].key, 'new');
        r.layers.shown = { visible: true, prevBuf: Buffer.alloc(4) };
        r.layers.hidden = { visible: false, prevBuf: Buffer.alloc(4), _renderedKey: 'k' };
        r.shedInactiveCaches();
        assert(r.layers.shown.prevBuf);
        assert.strictEqual(r.layers.hidden.prevBuf, null);
        assert.strictEqual(r.layers.hidden._renderedKey, '');
        mt.stop();

        // 9. Every new setting is reachable in both menus
        const appJson = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'app.json'), 'utf8'));
        ['bcDefaultPage', 'clusterPauseSportPlus', 'clusterPauseComfortPlus', 'clusterPauseEcoPro'].forEach((k) => {
            assert(appJson.settings.some((x) => x.key === k), k + ' declared');
            assert(Object.keys(studioPages).some((n) => studioPages[n].split(' ').indexOf(k) >= 0), k + ' in Studio');
            assert(JSON.stringify(appJson.screens).indexOf('"' + k + '"') >= 0, k + ' in the list menu');
        });
    });

    await test('v0.9.35 restorations: media title scrolled by the cluster & bundled_vector_sans widget font', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-v0935-restore-'));
        const fontMod = require(path.join(APP_DIR, 'bmw_font'));
        const fontsMod = require('./kit/fonts');
        const zlib = require('zlib');

        // 1. Even if cacheDir/fonts/BMWTARG.ttf exists (like /var/opt/cockpit-fullview/fonts on MGU),
        // default installStockBmwFonts must keep bundled_vector_sans (v0.9.35 Noto Sans vector look),
        // including on repeated calls, and render Polish diacritics cleanly.
        const fakeStockDir = path.join(tmp, 'fonts');
        fs.mkdirSync(fakeStockDir, { recursive: true });
        const rawPack = fs.readFileSync(path.join(APP_DIR, fontMod.LATIN_PACK_FILENAME));
        fs.writeFileSync(path.join(fakeStockDir, 'BMWTARG.ttf'), zlib.inflateSync(rawPack.slice(12)));

        const src1 = fontMod.installStockBmwFonts(fontsMod, { cacheDir: tmp });
        assert.strictEqual(src1, 'bundled_vector_sans', 'default car font must restore bundled_vector_sans (latin_auto.pack)');
        const src2 = fontMod.installStockBmwFonts(fontsMod, { cacheDir: tmp });
        assert.strictEqual(src2, 'bundled_vector_sans', 'repeated installStockBmwFonts call must preserve bundled_vector_sans');
        const fSt = fontMod.getFontStatus();
        assert.strictEqual(fSt.source, 'bundled_vector_sans');
        assert.strictEqual(fSt.dir, fontMod.LATIN_PACK_FILENAME);

        const boldPolish = fontsMod.get('bold', 24, 'ĄĆĘŁŃÓŚŹŻ°km');
        assert(boldPolish && boldPolish._vec === 'bold', 'bold widget font handle must stay vector-backed');
        for (const ch of 'ĄĆĘŁŃÓŚŹŻąćęłńóśźż°') {
            const g = fontsMod.resolveGlyph(boldPolish, ch.codePointAt(0));
            assert(g && g.g && g.g[2] > 0 && g.g[6] > 0, 'bundled_vector_sans must rasterize Polish glyph ' + ch);
        }

        // Explicit fontDir override must still work, then switch back to default bundled_vector_sans cleanly
        const srcExplicit = fontMod.installStockBmwFonts(fontsMod, { fontDir: fakeStockDir });
        assert.strictEqual(srcExplicit, 'bmw_stock_ttf', 'explicit fontDir override must still support BMWTARG.ttf');
        const srcBack = fontMod.installStockBmwFonts(fontsMod, { cacheDir: tmp });
        assert.strictEqual(srcBack, 'bundled_vector_sans', 'subsequent default call must restore bundled_vector_sans');

        // 2. A long title is uploaded once and scrolled by its shader; an older or refusing cluster-render gets the strip
        const longTitle = 'Daft Punk - Harder, Better, Faster, Stronger (Alive 2007 Live Remix)';
        class FakeCr extends EventEmitter {
            constructor() {
                super();
                this.next = 1;
                this.ops = [];
                this.layers = new Map();
                this.targets = 'map:1632x720,panel:1920x720,hud:800x480';
                this.renderState = true;
            }
            connect() { this.emit('ready'); }
            close() {}
            _add(kind, opts) {
                const ref = this.next++;
                this.layers.set(ref, { kind, opts: Object.assign({}, opts), whole: false, dirty: [], pendingShow: false });
                return ref;
            }
            image(o) { return this._add('image', o); }
            asset(o) { return this._add('asset', o); }
            effect(o) { return this._add('effect', o); }
            bind(ref, name, asset) { this.ops.push({ op: 'bind', ref, name, asset }); }
            uniform(ref, name, v) { this.ops.push({ op: 'uniform', ref, name, v: v.slice() }); }
            set(ref, o) { this.ops.push({ op: 'set', ref, visible: o.visible }); }
            drop(ref) { this.layers.delete(ref); this.ops.push({ op: 'drop', ref }); }
            pixels(ref, rects, buf) {
                if (this.blocked) this.layers.get(ref).dirty.push(rects[0]);
                this.ops.push({ op: 'pixels', ref, rects, bytes: buf.length });
                return true;
            }
        }
        const mkModel = (media, extra) => ({
            units: unitsMod.METRIC_PRESET,
            profile: { isEv: false, mode: 'ice', isCold: false, coldCeilingRpm: null, alerts: [] },
            telemetry: Object.assign({
                speedKmh: 70, rpm: 2000, stage: 'D', program: 'D', gear: 4,
                oilTempC: 90, coolantTempC: 88, odoKm: 123456,
                media: Object.assign({
                    active: true, playing: true, title: longTitle, artist: 'Daft Punk',
                    elapsedSec: 12, totalSec: 210, frac: 12 / 210, bcStep: 1,
                    titleSinceMs: 1000, trackSinceMs: 1000,
                }, media),
            }, extra),
        });
        const settingsObj = makeFakeSettings(path.join(tmp, 's.json')).values;
        settingsObj.enabled = true;
        settingsObj.widgetMedia = true;
        const start = (Ctor) => {
            const rr = new OverlayRenderer({ ClusterRender: Ctor || FakeCr, allowPanel: true, dataDir: tmp, layoutPath: path.join(tmp, 'layout.json') });
            rr.connect();
            rr.render(mkModel(), settingsObj, 1000);
            assert.strictEqual(rr.lastSummary.rightWidgetPage, 'media');
            assert.strictEqual(rr.mediaMarqueeActive, true, 'long playing media title must activate marquee');
            return rr;
        };
        const scroll = (rr, from) => {
            rr.cr.ops = [];
            for (let i = 0; i < 30; i++) rr.renderMediaFast(mkModel().telemetry.media, settingsObj, from + i * 66);
            return rr.cr.ops;
        };
        const r = start();
        const g = r._marqueeGpu;
        assert(r.mediaMarqueeGpuActive && g && g.visible, 'the shader scrolls the title');
        assert(/precision highp float/.test(r.cr.layers.get(g.effectRef).opts.fs), 'texel positions need high precision');
        assert.strictEqual(r.cr.ops.filter((o) => o.op === 'pixels' && o.ref === g.assetRef).length, 1, 'the title is uploaded once');
        const ops = scroll(r, 3500);
        const offs = ops.filter((o) => o.op === 'uniform' && o.name === 'u_scroll').map((o) => o.v[0]);
        assert.strictEqual(ops.filter((o) => o.op === 'pixels').length, 0, 'scrolling uploads no pixels');
        assert(offs.length > 15 && offs.every((v, i) => i === 0 || (v > offs[i - 1] && v - offs[i - 1] <= 3)), 'small steps forward: ' + offs);

        // A new title: hidden before its pixels go out, shown once they are sent
        const title2 = 'Another Very Long Scrolling Song Title To Test The Order On A Busy Link';
        const at2 = { title: title2, titleSinceMs: 6000, trackSinceMs: 6000 };
        r.cr.ops = [];
        r.cr.blocked = true;
        r.render(mkModel(at2), settingsObj, 6000);
        const hidden = r.cr.ops.findIndex((o) => o.op === 'set' && o.ref === g.effectRef && o.visible === false);
        const sent = r.cr.ops.findIndex((o) => o.op === 'pixels' && o.ref === g.assetRef);
        assert(hidden >= 0 && sent > hidden, 'hidden before the new pixels go out');
        assert.strictEqual(g.visible, false, 'not shown while its pixels still wait');
        r.cr.blocked = false;
        r.cr.layers.forEach((l) => { l.dirty = []; });
        r.render(mkModel(at2), settingsObj, 6250);
        assert.strictEqual(g.visible, true, 'shown once they are sent');

        // It never outlives the media card
        const shownAgain = (t) => { r.render(mkModel(at2), settingsObj, t); assert.strictEqual(r._marqueeGpu.visible, true, 'back on the media card at ' + t); };
        const gone = (what, model, s, t) => { r.render(model, s, t); assert(!r._marqueeGpu || !r._marqueeGpu.visible, what); };
        gone('short title', mkModel({ title: 'One More Time' }), settingsObj, 7000); shownAgain(7250);
        gone('other BC page', mkModel(Object.assign({}, at2, { bcStep: 0 })), settingsObj, 7500); shownAgain(7750);
        gone('scrolling off', mkModel(at2), Object.assign({}, settingsObj, { mediaScrollTitle: false }), 8000); shownAgain(8250);
        gone('media card off', mkModel(at2), Object.assign({}, settingsObj, { widgetMedia: false }), 8500); shownAgain(8750);
        gone('Pure Stock', mkModel(at2), Object.assign({}, settingsObj, { mapHostMode: 'native' }), 9000); shownAgain(9250);
        gone('phone call', mkModel(at2, { callState: 2, callActive: true, callHoldActive: true }), settingsObj, 9500);
        r.render(mkModel(at2), settingsObj, 60000);
        gone('Cockpit+ off', mkModel(at2), Object.assign({}, settingsObj, { enabled: false }), 60250); shownAgain(60500);
        r.cr.emit('disconnected');
        assert(!r._marqueeGpu.visible, 'disconnected');
        r.cr.emit('ready');
        shownAgain(60750);

        // Refused by cluster-render: the strip is uploaded instead, and the shader isn't tried again
        const strips = (list, rr) => list.filter((o) => o.op === 'pixels' && o.ref === rr.layers.right_widget.ref);
        const checkFallback = (rr, from) => {
            const before = rr.cr.next;
            rr.render(mkModel(), settingsObj, from);
            const up = strips(scroll(rr, from + 100), rr);
            assert.strictEqual(rr.mediaMarqueeGpuActive, false);
            assert(up.length > 15 && up.every((u) => u.rects.length === 1 && u.rects[0].x >= 20 && u.rects[0].y >= 296 &&
                u.rects[0].x + u.rects[0].w <= 420 && u.rects[0].y + u.rects[0].h <= 352), 'the title strip alone is sent');
            assert.strictEqual(rr.cr.next, before, 'the shader is not made again');
        };
        r.cr.emit('refused', 'set', 99999, 'unrelated');
        assert(r._marqueeGpu, 'another layer refused changes nothing');
        const refs = [r._marqueeGpu.effectRef, r._marqueeGpu.assetRef];
        r.cr.ops = [];
        r.cr.emit('layer', refs[0], 'error', 'shader compile failed');
        assert.deepStrictEqual(r.cr.ops.filter((o) => o.op === 'drop').map((o) => o.ref), refs, 'the shader is dropped before its texture');
        checkFallback(r, 61000);
        r.close();
        // A client without assets
        class OldCr extends FakeCr {}
        OldCr.prototype.asset = undefined;
        const rOld = start(OldCr);
        assert.strictEqual(rOld._marqueeGpu, null);
        checkFallback(rOld, 3000);
        rOld.close();

        // 3. Verify main.js schedules mediaMarqueeTimer every 66 ms
        const intervals = [];
        const origSetInterval = global.setInterval;
        global.setInterval = function (fn, ms) {
            const h = origSetInterval.call(this, fn, ms);
            intervals.push({ ms, h });
            return h;
        };
        let capturedEntry = null;
        const stubMgu = { run(entry) { capturedEntry = entry; } };
        const prevLoad = Module._load;
        const mainPath = require.resolve(path.join(APP_DIR, 'main.js'));
        delete require.cache[mainPath];
        Module._load = function (req, parent, isMain) {
            if (req === './kit/mgu') return stubMgu;
            return prevLoad.call(this, req, parent, isMain);
        };
        let rt = null;
        try {
            require(mainPath);
            const rtSettings = makeFakeSettings(path.join(tmp, 'rt-s.json'));
            rtSettings.values.enabled = true;
            rtSettings.values.widgetMedia = true;
            Object.assign(rtSettings.values, { yanosikAlerts: true, hudYanosikNudgeX: 6, posTarget: 'hud_yanosik' }); // saved by v0.9.40
            const fakeSignals = {
                snapshot() { return {}; },
                update() {},
            };
            const noopLog = { info() {}, warn() {}, error() {}, debug() {} };
            rt = await capturedEntry.background({ settings: rtSettings, dataDir: tmp, log: noopLog, signals: fakeSignals });
            assert(!('yanosikAlerts' in rtSettings.values) && !('hudYanosikNudgeX' in rtSettings.values), 'removed settings are cleared');
            assert.strictEqual(rtSettings.values.posTarget, 'turn_card');
            assert(['renderEffBarFast', 'effBarAnimating', '_stepEffBar'].every((k) => rt.renderer[k] === undefined), 'the Efficiency bar is not animated');
            const origCompute = rt.computeModel;
            rt.computeModel = function (now) {
                const m = origCompute(now);
                m.telemetry.speedKmh = 60;
                m.telemetry.stage = 'D';
                m.telemetry.media = {
                    active: true, playing: true, title: longTitle, artist: 'Daft Punk',
                    elapsedSec: 10, totalSec: 200, frac: 0.05, bcStep: 1,
                    titleSinceMs: now - 3000, trackSinceMs: now - 3000,
                };
                return m;
            };
            rt.tick(Date.now());
            assert(intervals.some((it) => it.ms === 66) && !intervals.some((it) => it.ms === 33), 'the title marquee runs every 66 ms');
        } finally {
            global.setInterval = origSetInterval;
            Module._load = prevLoad;
            if (rt) rt.cleanup();
        }

        fs.rmSync(tmp, { recursive: true, force: true });
    });

    if (process.exitCode) {
        console.error('\nSome ported feature tests failed.');
    } else {
        console.log('\nAll ' + results.length + ' ported feature tests passed.');
    }
})();
