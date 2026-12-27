// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)
'use strict';

// Studio v2.2: OEM-grade graphical menu for BMW iDrive 7 (MGU), localized for Cockpit+ PL.
// Strict Node 8.16.2 (ES2017): no optional chaining, no ??, no parameterless catch.
const { Canvas } = require('./kit/canvas');
const { t, getLanguage } = require('./kit/i18n');
const { reconcileVisionSettings, resolveHudModeState } = require('./vision_settings');
const studioAssets = require('./studio_assets');

const W = 1280;
const H = 416;
const COUNT = 5;

const names = {
    home: ['Cockpit+ PL', 'Cockpit+ PL'],
    cluster: ['Instrument cluster', 'Zestaw wskaźników'],
    nav: ['Map & navigation', 'Mapa i nawigacja'],
    hud: ['Head-up display', 'Wyświetlacz HUD'],
    layout: ['Position editor', 'Edytor położenia'],
    system: ['System settings', 'Ustawienia systemu'],
    diagnostics: ['Diagnostics & logs', 'Diagnostyka i logi'],
    record: ['Record diagnostic logs', 'Nagrywaj logi diagnostyczne'],
    stop: ['Stop recording', 'Zatrzymaj nagrywanie'],
    exportLogs: ['Export via phone QR', 'Eksportuj logi (kod QR)'],
    exportBasic: ['Export basic logs', 'Eksportuj podstawowe logi'],
    exportFull: ['Export full logs', 'Eksportuj pełne logi'],
    finish: ['Stop & export full logs', 'Zatrzymaj i wyeksportuj logi'],
    refreshLogs: ['Update archive', 'Zaktualizuj archiwum'],
    stopExport: ['Stop sharing', 'Zatrzymaj udostępnianie'],
    packing: ['Packing logs...', 'Pakowanie logów...'],
    scan: ['Scan with phone to download', 'Zeskanuj telefonem, aby pobrać'],
    failed: ['Export failed', 'Błąd eksportu'],
    diagModeBasic: ['Basic logs only (record first for issues)', 'Tylko logi podstawowe (najpierw włącz nagrywanie)'],
    diagModeFull: ['Full trace ready to export', 'Pełny ślad gotowy do eksportu'],
    diagModeRec: ['Recording full diagnostic logs', 'Trwa nagrywanie pełnych logów'],
    diagModeRecCrash: ['Recording (includes pre-crash history)', 'Nagrywanie (z historią sprzed awarii)'],
    diagDiff1: ['Basic: snapshot, system logs & saved traces', 'Podstawowe: zrzut stanu, logi systemowe i ślady'],
    diagDiff2: ['Full: record -> reproduce -> stop & export', 'Pełne: nagrywaj -> odtwórz problem -> eksportuj'],
    diagGuide3: ['Connect phone to car Wi-Fi / hotspot & scan QR', 'Połącz telefon z hotspotem auta i zeskanuj QR'],
    xAxis: ['Horizontal offset', 'Przesunięcie poziome (X)'],
    yAxis: ['Vertical offset', 'Przesunięcie pionowe (Y)'],
    adjust: ['Turn to adjust, press to confirm', 'Obróć, aby przesunąć; wciśnij, aby zakończyć'],
    read: ['Read vehicle sensors', 'Odczytaj czujniki auta (UDS)'],
    details: ['All sensor details', 'Szczegóły wszystkich czujników'],
    alerts: ['Alert previews', 'Podgląd alertów'],
    sensors: ['Sensor request', 'Żądanie UDS'],
    temps: ['Oil / coolant / gearbox', 'Olej / płyn / skrzynia'],
    scene: ['Preview scene', 'Scena podglądu'],
    ordinary: ['City street', 'Miasto'],
    highway: ['Highway', 'Autostrada'],
    lanes: ['Multi-lane', 'Wiele pasów'],
    left: ['Left', 'W lewo'],
    right: ['Right', 'W prawo'],
    up: ['Up', 'W górę'],
    down: ['Down', 'W dół'],
    reset: ['Reset this item', 'Resetuj wybrany element'],
    clusterPreview: ['Cluster preview', 'Podgląd zestawu wskaźników'],
    hudPreview: ['HUD preview', 'Podgląd wyświetlacza HUD'],
    parked: ['Stop vehicle to adjust', 'Zatrzymaj auto, aby regulować'],
    road: ['Puławska', 'Puławska'],
    exit: ['Exit', 'Zjazd'],
    back: ['Back', 'Wstecz'],
    backParent: ['< Back to previous menu', '< Powrót do poprzedniego menu'],
    lockedByWaze: ['Locked (Waze active)', 'Zablokowane (aktywny Waze)'],
    lockedByYanosik: ['Locked (Yanosik active)', 'Zablokowane (aktywny Yanosik)'],
    yanosikAlertsOff: ['Yanosik alerts off', 'Wyłączone (alerty Yanosik wył.)'],
    alwaysOnYanosikMode: ['Active in this mode', 'Zawsze włączone w tym trybie'],
    disabledByHudMode: ['Off in current HUD mode', 'Wyłączone w trybie HUD'],
    onlyComfortWings: ['Requires Comfort Wings Map', 'Tylko dla trybu Comfort Wings'],
    about: ['About & License', 'O aplikacji i licencji'],
    aboutOverview: ['Cockpit+ PL overview', 'Informacje o Cockpit+ PL'],
    aboutLicense: ['License & Attribution', 'Licencja GPL-3.0 i autorstwo'],
    aboutLicSub: ['GPL-3.0 · Read', 'GPL-3.0 · Szczegóły'],
    aboutAuthor: ['Original author: Copyright (C) 2026 Hyperionism', 'Autor oryginału: Copyright (C) 2026 Hyperionism'],
    aboutForkNote: [
        'Polish fork with Yanosik alerts, Waze OCR cards, Comfort Wings Map & Studio UI.',
        'Wersja PL: ostrzeżenia Yanosik, karty Waze OCR, Comfort Wings i menu STUDIO.',
    ],
    aboutGpl1: ['GPL-3.0-only · NO WARRANTY', 'Licencja GPL-3.0-only · Brak gwarancji'],
    aboutGpl2: [
        'Free & open source software. Redistributions must keep attribution, LICENSE/NOTICE & source (Sec. 5-7).',
        'Oprogramowanie otwarte (GPL-3.0): zachowaj autorstwo, LICENSE/NOTICE oraz kod źródłowy (Sec. 5-7).',
    ],
    aboutLicIntro: [
        'Open source under GPL-3.0, provided AS IS with no warranty (Sec. 15-16).',
        'Oprogramowanie udostępniane na licencji GPL-3.0 bez żadnej gwarancji (Sec. 15-16).',
    ],
    aboutLicB1: [
        'Keep original author credit (Hyperionism), LICENSE / NOTICE and in-car legal notices (Sec. 5/7).',
        'Wymagane zachowanie informacji o autorze (Hyperionism), plików LICENSE / NOTICE i not prawnych (Sec. 5/7).',
    ],
    aboutLicB2: [
        'Modified forks must clearly mark changes and provide corresponding source per GPL-3.0 Sec. 6.',
        'Wersje zmodyfikowane muszą oznaczać zmiany i udostępniać pełny kod źródłowy zgodnie z GPL-3.0 Sec. 6.',
    ],
    aboutLicB3: [
        'Includes Comfort Wings Map, Yanosik/Waze OCR, polished GPU fonts & diagnostics adapted cleanly.',
        'Zawiera polskie tłumaczenie, Yanosik, Waze OCR, Comfort Wings oraz wbudowane polskie czcionki STUDIO.',
    ],
    aboutLicRepo: ['Upstream: Hyperionism/idrive7-cockpit-plus', 'Oryginał: Hyperionism/idrive7-cockpit-plus'],
    aboutLicRepoSub: ['Polish fork: bmw-apps/cockpit-plus-pl · GPL-3.0', 'Wersja PL: bmw-apps/cockpit-plus-pl · GPL-3.0'],
    on: ['On', 'Wł.'],
    off: ['Off', 'Wył.'],
    version: ['Version', 'Wersja'],
    valid: ['Valid for', 'Ważny jeszcze'],
    minUnit: ['min', 'min'],
    secUnit: ['s', 's'],
    recPrefix: ['Recorded', 'Nagrano'],
    classicMenu: ['Classic list menu', 'Klasyczne menu listy (MAIN)'],
    sensorsPage: ['All sensor details', 'Szczegóły wszystkich czujników'],
    sensorPower: ['Powertrain & efficiency', 'Napęd i zużycie'],
    sensorTemps: ['Temperatures', 'Temperatury'],
    sensorChassis: ['Chassis & TPMS', 'Podwozie, hamulce i TPMS'],
    sensorAux: ['12V, UDS & memory', '12 V, UDS i pamięć'],
    sensorNav: ['Navigation & overlays', 'Nawigacja i tryby mapy'],
};

const pages = {
    home: 'cluster nav hud layout system diagnostics',
    system: 'enabled driverProfileOwn displayTarget vehicle uiLanguage smartAlerts unitSystem tempUnit fuelEffUnit evEffUnit pressUnit coldOilC oilWarnC coolantWarnC gearboxWarnC demo about classicMenu',
    about: 'aboutOverview aboutLicense',
    diagnostics: 'record exportLogs stopExport read details alerts',
    sensors: 'sensorPower sensorTemps sensorChassis sensorAux sensorNav read',
    cluster: 'clusterSpeedOverlay speedFontStyle speedScale speedPlate speedDisplayOffset ' +
        'widgetMedia mediaBackdrop mediaShowAlbum widgetTrip efficiencyWidgetStyle tripArcTheme rightWidgetTextOutline odoFontSize widgetTpms ' +
        'gearDisplay gearFontSize belowSpeedLine1 belowSpeedLine2 belowSpeedPlate ' +
        'cabinTempDisplay brakeIndicator cornerLeftDisplay cornerRightDisplay hvSocGauge iceChargeBar',
    nav: 'mapHostMode comfortWingsGaugeType nativeMapZoom mapBezelFeather mapBezelFeatherCustomPx clusterPauseInSport callsHudOnly ' +
        'clusterTurnCard turnCardTriggerM turnCardAlign turnCardScale turnCardTextOffsetX turnCardPlate ' +
        'clusterEtaPill etaPillScale etaPillPlate wazeTurnEta yanosikAlerts hudYanosik wazeStreetMask',
    hud: 'hudMode scene hudYanosik hudNavMode hudLayoutProfile hudShowRoad hudShowTurn ' +
        'hudHeadway hudShowVitals hudLine1 hudLine2 hudLine3 hudPauseInSport',
    layout: 'posTarget posStep xAxis yAxis reset',
};

const scenes = ['ordinary', 'highway', 'lanes'];

function word(key) {
    const lang = getLanguage();
    const entry = names[key];
    if (!entry) return String(key);
    return entry[lang === 'en' ? 0 : 1];
}

function fitPage(cv) {
    const extra = (cv && typeof cv.extra === 'number' && cv.extra > 0) ? cv.extra : 0;
    const topY = cv.chrome ? 38 : 0;
    const effH = (520 - topY) + extra;
    const scale = Math.min(1600 / W, effH / H);
    const ox = (1600 - W * scale) / 2;
    const oy = topY + Math.max(0, (effH - H * scale) / 2);
    function points(list) { return list.map(p => [ox + p[0] * scale, oy + p[1] * scale]); }
    return {
        ox, oy, scale,
        clear: c => cv.clear(c),
        text: (str, x, y, size, c, o) => cv.text(str, Math.round(ox + x * scale), Math.round(oy + y * scale), Math.round(size * scale), c, o),
        textWidth: (str, size, o) => cv.textWidth(str, Math.round(size * scale), o) / scale,
        line: (x, y, u, v, w, c) => cv.line(ox + x * scale, oy + y * scale, ox + u * scale, oy + v * scale, w * scale, c),
        polyline: (list, w, c) => cv.polyline(points(list), w * scale, c),
        quad: (list, c) => cv.quad(points(list), c),
        arc: (x, y, a, b, start, end, c) => cv.arc(ox + x * scale, oy + y * scale, a * scale, b * scale, start, end, c),
        circle: (x, y, r, c) => cv.circle(ox + x * scale, oy + y * scale, r * scale, c),
        roundRect: (x, y, w, h, r, c) => cv.roundRect(ox + x * scale, oy + y * scale, w * scale, h * scale, r * scale, c),
        strokeRoundRect: (x, y, w, h, r, l, c) => cv.strokeRoundRect(ox + x * scale, oy + y * scale, w * scale, h * scale, r * scale, l * scale, c),
        fillRect: (x, y, w, h, c) => cv.fillRect(ox + x * scale, oy + y * scale, w * scale, h * scale, c),
        rampRect: (x, y, w, h, r, c) => cv.rampRect(ox + x * scale, oy + y * scale, w * scale, h * scale, r * scale, c),
        image: (asset, x, y, w, h) => {
            if (!asset) return;
            const dx = ox + x * scale, dy = oy + y * scale, dw = w * scale, dh = h * scale;
            if (typeof cv.image === 'function') cv.image(asset.id, dx, dy, dw, dh);
            else if (typeof cv.drawImage === 'function' && asset.data) cv.drawImage(asset.data, asset.w, asset.h, dx, dy, dw, dh);
        },
        target: (x, y, w, h, fn, key) => cv.target(ox + x * scale, oy + y * scale, w * scale, h * scale, fn, key, 6),
    };
}

function createMenu(ctx, actions) {
    const { ui, settings } = ctx;
    const hideBarBtn = typeof ctx.hideButton === 'function'
        ? (id) => ctx.hideButton(id)
        : (ctx.display && typeof ctx.display.hideButton === 'function' ? (id) => ctx.display.hideButton(id) : null);
    if (hideBarBtn) ['ST_PREV', 'ST_NEXT', 'ST_OK', 'ST_BACK'].forEach(hideBarBtn);
    let shown = false, focus = true, covered = false, asleep = false, stopped = false, editing = false, diagOn = false;
    let page = 'home', index = 0, scene = 0, surface = null, dirty = true, pending = false, visEpoch = 0;
    let language, generation = 0, nextSample = 0, telemetry, reading = false;
    let lastSnapshot = '', choice = null, axis = '', qr = null, bridge = null;
    let bridgeDropTimer = null, knobTimer = null, knobDelta = 0, fallbackDone = false;
    let renderdPrev, inputSource = '';

    const FALLBACK_OTHER_SCREENS = ['SETTINGS', 'MAIN', 'GENERAL', 'UNITS', 'ALERTS', 'CLUSTER', 'COCKPIT_NAV', 'LAYOUT_POS', 'HUD', 'DIAG'];
    function isCovered() {
        const d = ctx.display;
        if (d && typeof d._otherScreenVisible === 'function') return Boolean(d._otherScreenVisible());
        if (!ui || typeof ui.isVisible !== 'function') return false;
        if (ui.isVisible('SETTINGS')) return true;
        const list = (ctx.spec && Array.isArray(ctx.spec.screens) && ctx.spec.screens.length)
            ? ctx.spec.screens.map(s => s && s.name).filter(n => n && n !== 'STUDIO')
            : FALLBACK_OTHER_SCREENS;
        for (let i = 0; i < list.length; i++) {
            if (ui.isVisible(list[i])) return true;
        }
        return false;
    }

    function resetRenderdCcu() { renderdPrev = undefined; inputSource = ''; clearKnob(); }

    function handleCcuPacket(v, prevRef, fromRenderd) {
        if (!v) return prevRef;
        const n = v.frontRotaryEncoderOperation;
        if (!Number.isInteger(n) || n < 0 || n > 65535) return prevRef;
        const pb = v.frontRotaryEncoderPushButton, def = v.frontRotaryEncoderDeflection;
        const pressed = pb === 1 || pb === 2 || /^DREHGEBER_(KURZ|LANG)_GEDRUECKT$/.test(pb);
        let dir = '';
        ['NORD', 'OST', 'SUED', 'WEST'].forEach((name, j) => {
            if (def === 1 + j * 3 || def === 2 + j * 3 || (String(def).indexOf(name + '_') === 0 &&
                /_(KURZ|LANG)_GEDRUECKT$/.test(def))) dir = name;
        });
        const old = prevRef;
        const nextPrev = { n, pressed, dir };
        if (!old) return nextPrev;
        const delta = ((n - old.n + 32768) & 65535) - 32768;
        if (pb === 15 && def === 15) return nextPrev;
        if (pressed && !old.pressed) {
            flushKnob();
            go(keys()[index]);
        } else if (dir && dir !== old.dir) {
            if (dir === 'OST') { flushKnob(); go(keys()[index]); }
            else if (dir === 'WEST' && fromRenderd) { flushKnob(); go('back'); }
            else if (dir === 'NORD' || dir === 'SUED') move(dir === 'NORD' ? -1 : 1);
        } else if (delta && Math.abs(delta) <= 64) {
            queueKnob(Math.sign(delta) * Math.min(5, Math.abs(delta)));
        }
        return nextPrev;
    }

    if (ctx.controller && typeof ctx.controller.onInput === 'function') {
        ctx.controller.onInput((v) => {
            const d = ctx.display;
            if (!active() || (d && d.own && !d.own()) || (d && typeof d._shown === 'function' && !d._shown())) {
                resetRenderdCcu();
                return;
            }
            if (inputSource && inputSource !== 'renderd') clearKnob();
            inputSource = 'renderd';
            renderdPrev = handleCcuPacket(v, renderdPrev, true);
        });
    }

    function wantsBridge() {
        const d = ctx.display;
        return active() && ctx.signals && ctx.signals.watch && d && d.own && d.own() &&
            d.active('STUDIO') && d.gpu && d.gpu.info && d.gpu.info.controller === false;
    }

    function clearKnob() {
        if (knobTimer) { clearTimeout(knobTimer); knobTimer = null; }
        knobDelta = 0;
    }

    function teardownBridge() {
        clearKnob();
        if (bridgeDropTimer) { clearTimeout(bridgeDropTimer); bridgeDropTimer = null; }
        if (!bridge) return;
        const old = bridge;
        bridge = null;
        if (old && old.sub) old.sub.shutdown();
    }

    function syncController(immediateDrop) {
        if (!wantsBridge()) {
            if (immediateDrop || !active()) clearKnob();
            if (bridge) {
                clearKnob();
                if (bridge.reset) bridge.reset();
            }
            if (!bridge) return;
            if (immediateDrop || !shown || asleep || !focus || covered) {
                teardownBridge();
                return;
            }
            if (!bridgeDropTimer) {
                bridgeDropTimer = setTimeout(() => {
                    bridgeDropTimer = null;
                    if (!wantsBridge()) teardownBridge();
                }, 400);
                if (bridgeDropTimer && typeof bridgeDropTimer.unref === 'function') bridgeDropTimer.unref();
            }
            return;
        }
        if (bridgeDropTimer) { clearTimeout(bridgeDropTimer); bridgeDropTimer = null; }
        if (bridge) return;
        const owner = bridge = {};
        let prev;
        owner.reset = () => { prev = undefined; };
        function receive(v) {
            if (owner !== bridge || !v) return;
            if (!wantsBridge()) { prev = undefined; clearKnob(); return; }
            if (inputSource && inputSource !== 'bridge') clearKnob();
            inputSource = 'bridge';
            prev = handleCcuPacket(v, prev, false);
        }
        ctx.signals.watch('de.bmw.infotainment.controlelements.FrontCCU', '1',
            { statusRotaryEncoderState: receive }, ctx.log).then(sub => {
            if (bridge !== owner) sub.shutdown();
            else owner.sub = sub;
        }).catch(err => ctx.log.warn('Menu controller: ' + err));
    }

    function flushKnob() {
        if (knobTimer) { clearTimeout(knobTimer); knobTimer = null; }
        if (knobDelta) { const d = knobDelta; knobDelta = 0; move(d); }
    }

    function queueKnob(delta) {
        if (!active()) return;
        knobDelta += delta;
        if (knobTimer) return;
        const first = knobDelta;
        knobDelta = 0;
        move(first);
        knobTimer = setTimeout(() => {
            knobTimer = null;
            if (knobDelta && active()) {
                const rem = knobDelta;
                knobDelta = 0;
                move(rem);
            }
        }, 40);
        if (knobTimer && typeof knobTimer.unref === 'function') knobTimer.unref();
    }

    function isKeyLocked(key) {
        const vr = reconcileVisionSettings(settings);
        const hs = resolveHudModeState(settings);
        if (key === 'wazeTurnEta') return Boolean(vr.wazeLocked);
        if (key === 'yanosikAlerts') return Boolean(vr.yanosikLocked);
        if (key === 'hudYanosik') return Boolean(vr.yanosikLocked || !vr.yanosikEnabled || !hs.hudActive || hs.hudMode !== 'all');
        if (key === 'comfortWingsGaugeType') return settings.get('mapHostMode') !== 'comfort_wings';
        if (key === 'gearFontSize') {
            const gd = settings.get('gearDisplay');
            return gd !== 'below_speed' && gd !== 'left_of_speed';
        }
        if (key === 'hudNavMode' || key === 'hudLayoutProfile' || key === 'hudShowRoad' || key === 'hudShowTurn') {
            return !hs.allowGuidanceOnHud;
        }
        if (key === 'hudHeadway' || key === 'hudShowVitals' || key === 'hudLine1' || key === 'hudLine2' || key === 'hudLine3') {
            return !hs.allowTelemetryOnHud;
        }
        return false;
    }

    function snapshot(view) {
        const data = {};
        if (view === 'system') {
            ['enabled', 'displayTarget', 'vehicle', 'uiLanguage', 'unitSystem'].forEach(k => {
                data[k] = [t(settings.item(k).label), k === 'enabled' ? word(settings.get(k) ? 'on' : 'off') : t(settings.display(k))];
            });
        } else if (view === 'diagnostics') {
            const mem = process.memoryUsage();
            const mb = bytes => Math.round(bytes / 1048576);
            data.rss = mb(mem.rss); data.heap = mb(mem.heapUsed); data.external = mb(mem.external);
            const st = actions.recording();
            data.active = st.active;
            data.hasTrace = Boolean(st.hasTrace || st.active);
            data.recovered = Boolean(st.recovered);
            data.totalElapsedSec = st.totalElapsedSec || 0;
            const ex = st.exportState || {};
            data.busy = !!ex.busy; data.failed = !!ex.error;
            data.url = !st.active && ex.active && !ex.busy && !ex.error ? ex.url : '';
            data.archive = ex.archiveName || '';
            data.kb = Math.ceil((ex.archiveSize || 0) / 1024);
            data.localTime = ex.localTime || '';
            data.durationSec = ex.durationSec || 0;
            data.version = ex.version || ((ctx.spec && ctx.spec.version) ? ('v' + ctx.spec.version) : '');
            data.remainMin = ex.expiresAt ? Math.max(1, Math.ceil((ex.expiresAt - Date.now()) / 60000)) : 0;
            data.log = st.active ? Math.ceil(st.remainSec / 60) + ' ' + word('minUnit') : word('off');
            const v = telemetry || {};
            data.temps = [v.oilTempC, v.coolantTempC, v.gearboxOilC].map(n => Number.isFinite(n) ? Math.round(n) : '--').join(' / ') + ' \u00b0C';
            data.read = reading ? t('Reading UDS...') : '--';
        } else if (view === 'sensors') {
            data.groups = typeof actions.sensors === 'function' ? (actions.sensors() || {}) : {};
            data.read = reading ? t('Reading UDS...') : '--';
        } else if (view === 'about') {
            data.version = (ctx.spec && ctx.spec.version) ? ('v' + ctx.spec.version) : '';
        }
        return data;
    }

    function active() { return shown && focus && !asleep && !covered; }
    function targetKey() {
        const k = String(settings.get('posTarget') || '');
        return actions.targets[k] ? k : 'turn_card';
    }
    function target() { return actions.targets[targetKey()] || actions.targets.turn_card; }

    let lastNeedsBack = false;
    function needsBackRow() {
        const d = ctx.display;
        return Boolean(page !== 'home' && !choice && d && d.gpu && d.gpu.info && d.gpu.info.controller === false);
    }

    function keys() {
        if (choice) return choice.options.map((v, i) => 'option' + i);
        const list = pages[page].split(' ').filter(k => {
            if (k === 'yAxis') return !!target().yKey;
            if (k === 'stopExport') {
                const ex = actions.recording().exportState;
                return ex && (ex.active || ex.busy);
            }
            if (page === 'hud' && settings.get('hudNavMode') === 'yield_route') {
                return !/^(scene|hudShowRoad|hudShowTurn)$/.test(k);
            }
            return true;
        });
        if (needsBackRow()) list.push('rowBack');
        return list;
    }

    function sync(immediateDrop) {
        syncController(immediateDrop);
        if (!active()) resetRenderdCcu();
        if (!active() || !stopped) {
            axis = '';
            if (page === 'layout' && choice) { index = choice.parent; choice = null; }
        }
        if (!active() || page !== 'diagnostics') qr = null;
        const next = active() && stopped && page === 'layout';
        if (editing !== next) { editing = next; actions.editing(next); }
        const nextDiag = active() && (page === 'diagnostics' || page === 'sensors');
        if (diagOn !== nextDiag) {
            diagOn = nextDiag;
            if (typeof actions.diagActive === 'function') actions.diagActive(nextDiag);
        }
    }

    function refresh() {
        dirty = true;
        if (!active() || pending) return;
        pending = true;
        setImmediate(() => {
            pending = false;
            if (!active() || !dirty) return;
            dirty = false;
            try { paint(); } catch (err) { fail(err); }
        });
    }

    function fail(err) {
        ctx.log.warn('Graphical menu: ' + err);
        if (shown && !fallbackDone) {
            fallbackDone = true;
            visible(false);
            if (ui && typeof ui.open === 'function') ui.open('MAIN');
        }
    }

    function releaseStudioLastPx(expectedVisEpoch) {
        if (shown) return;
        if (expectedVisEpoch !== undefined && visEpoch !== expectedVisEpoch) return;
        const st = ui && ui._img && ui._img.STUDIO_GFX;
        if (!st) return;
        if (st.busy) {
            const closeVisEpoch = visEpoch;
            Promise.resolve(st.busy).then(() => {
                if (shown || visEpoch !== closeVisEpoch) return;
                const cur = ui && ui._img && ui._img.STUDIO_GFX;
                if (!cur) return;
                if (cur.busy) { releaseStudioLastPx(closeVisEpoch); return; }
                if (cur.lastPx) cur.lastPx = null;
            }, () => {});
            return;
        }
        if (st.lastPx) st.lastPx = null;
    }

    function visible(on) {
        shown = on;
        visEpoch++;
        lastSnapshot = ''; nextSample = 0; telemetry = null;
        focus = true;
        covered = on ? isCovered() : false;
        generation++;
        if (!on) {
            resetRenderdCcu();
            surface = null; choice = null; axis = ''; qr = null;
            page = 'home'; index = 0;
            studioAssets.releaseAssets();
            releaseStudioLastPx(visEpoch);
        }
        sync(!on); refresh();
    }

    function update(model) {
        const v = model.telemetry || {};
        if (shown) telemetry = v;
        syncController(false);
        const curNeedsBack = needsBackRow();
        const backChanged = curNeedsBack !== lastNeedsBack;
        if (backChanged) {
            lastNeedsBack = curNeedsBack;
            const maxIdx = Math.max(0, keys().length - 1);
            if (index > maxIdx) index = maxIdx;
            lastSnapshot = '';
            generation++;
        }
        const sleep = !!(v.carLocked || v.huPowerOff);
        const stationary = v.speedKmh === 0 && !v.demo;
        if (active() && !sleep && (page === 'diagnostics' || page === 'sensors') && Date.now() >= nextSample) {
            nextSample = Date.now() + 1000;
            refresh();
        }
        if (!backChanged && asleep === sleep && stopped === stationary && language === getLanguage()) return;
        if (asleep !== sleep) lastSnapshot = '';
        asleep = sleep; stopped = stationary; language = getLanguage();
        sync(sleep); refresh();
    }

    function go(key) {
        if (!active() || !key) return;
        if (key === 'rowBack') key = 'back';
        if (pages[key]) { choice = null; axis = ''; }
        if (choice) {
            if (key !== 'back') {
                const optIdx = keys().indexOf(key);
                const pick = optIdx >= 0 ? choice.options[optIdx] : null;
                if (pick && (page !== 'layout' || stopped)) {
                    if (choice.key === 'scene') scene = pick[0];
                    else settings.set(choice.key, pick[0]);
                }
            }
            index = choice.parent; choice = null;
            generation++; sync(false); refresh(); return;
        }
        if (axis && key === 'back') { axis = ''; generation++; refresh(); return; }
        if (key !== 'xAxis' && key !== 'yAxis') axis = '';
        const selected = keys().indexOf(key);
        if (selected >= 0) index = selected;
        if (key === 'back' && page === 'home') return ui.close('STUDIO');
        if (key === 'back') {
            if (page === 'sensors') {
                page = 'diagnostics';
                const di = keys().indexOf('details');
                index = di >= 0 ? di : 0;
            } else if (page === 'about') {
                page = 'system';
                const ai = keys().indexOf('about');
                index = ai >= 0 ? ai : 0;
            } else {
                const prevPage = page;
                page = 'home';
                index = Math.max(0, pages.home.split(' ').indexOf(prevPage));
            }
        } else if (pages[key]) {
            page = key;
            index = 0;
        } else if (key === 'classicMenu') {
            if (actions.classicMenu) actions.classicMenu();
        } else if (page === 'diagnostics' || page === 'sensors') {
            if (key === 'read') {
                if (reading) return;
                reading = true;
                const done = () => { reading = false; refresh(); };
                Promise.resolve(actions.read()).then(done, done);
            } else if (key === 'details') {
                page = 'sensors';
                index = 0;
            } else if (page === 'sensors') {
                // Selecting a group shows it in the right pane
            } else if (actions[key]) actions[key]();
        } else if (page === 'layout' && !stopped) return;
        else if (key === 'reset') actions.reset();
        else if (key === 'xAxis' || key === 'yAxis') axis = axis === key ? '' : key;
        else if (key === 'left' || key === 'right') actions.nudge(key === 'left' ? -1 : 1, 0);
        else if (key === 'up' || key === 'down') actions.nudge(0, key === 'up' ? -1 : 1);
        else {
            if (isKeyLocked(key)) return;
            const it = settings.item(key);
            const options = key === 'scene' ? scenes.map((v, i) => [i, word(v)]) :
                it && (it.options || (it.steps && it.steps.map(v => [v, (it.labels && it.labels[v]) || String(v) + (it.unit ? ' ' + it.unit : '')])));
            if (options && options.length) {
                const value = key === 'scene' ? scene : settings.get(key);
                choice = { key, parent: index, options, value };
                const curIdx = options.findIndex(v => v[0] === value);
                index = curIdx >= 0 ? curIdx : 0;
            } else if (it) settings.cycle(key);
        }
        generation++; sync(false); refresh();
    }

    function move(delta) {
        if (!active()) return;
        if (axis && stopped) {
            actions.nudge(axis === 'xAxis' ? delta : 0, axis === 'yAxis' ? delta : 0);
            generation++; refresh(); return;
        }
        const n = keys().length;
        index = (index + delta % n + n) % n; generation++; refresh();
    }

    function jumpPage(nextIndex) {
        if (!active()) return;
        axis = '';
        const n = keys().length;
        if (!n) return;
        index = Math.max(0, Math.min(n - 1, nextIndex));
        generation++; refresh();
    }

    function paint() {
        syncController(false);
        lastNeedsBack = needsBackRow();
        const list = keys();
        if (index >= list.length) index = Math.max(0, list.length - 1);
        index = Math.min(index, list.length - 1);
        const size = (page === 'home' || (page === 'layout' && !choice) || page === 'sensors') ? 6 : COUNT;
        const start = Math.floor(index / size) * size;
        const view = page === 'home' ? list[index] : page;
        const data = snapshot(view);
        if (choice) data.title = choice.key === 'scene' ? word('scene') : t(settings.item(choice.key).label);
        if (page === 'diagnostics' || page === 'sensors') {
            const key = JSON.stringify([generation, index, language, data]);
            if (key === lastSnapshot) return;
            lastSnapshot = key;
        }
        const frame = ctx.display && ctx.display.active('STUDIO') ? ctx.canvas(1600, 520) : null;
        if (frame) surface = null;
        const output = frame || surface || (surface = new Canvas(1600, 520));
        const cv = fitPage(output);
        const gpuInfo = ctx.display && ctx.display.gpu && ctx.display.gpu.info;
        const pixmapSide = !frame ? Infinity : (gpuInfo && gpuInfo.pixmap ? (Number(gpuInfo.pixmapSide) || Infinity) : 0);
        function getPixmapAsset(name) {
            if (!pixmapSide) return null;
            const asset = studioAssets.getAsset(name);
            if (!asset) return null;
            if (asset.w > pixmapSide || asset.h > pixmapSide) return null;
            return asset;
        }
        const token = generation;
        function hit(key, x, y, w, h, fn) {
            if (frame && frame.own) cv.target(x, y, w, h, () => {
                if (token === generation && active()) fn();
            }, page + '-' + key);
        }
        const focusedKey = choice ? choice.key : list[index];
        const vr = reconcileVisionSettings(settings);
        const hs = resolveHudModeState(settings);
        const rows = list.slice(start, start + size).map((key, i) => {
            const sel = index === i + start;
            if (choice) {
                const opt = choice.options[i + start];
                return { key, label: t(opt[1]), checked: opt[0] === choice.value, selected: sel };
            }
            if (key === 'xAxis' || key === 'yAxis') {
                const n = settings.get(key === 'xAxis' ? target().xKey : target().yKey);
                return { key, label: word(key), value: axis === key ? word('adjust') : n + ' px', selected: sel };
            }
            if (key === 'exportLogs') {
                const lblKey = data.busy ? 'packing'
                    : (data.active ? 'finish'
                        : (data.url ? 'refreshLogs' : (data.hasTrace ? 'exportFull' : 'exportBasic')));
                return { key, label: word(lblKey), selected: sel };
            }
            if (key === 'rowBack') return { key: 'rowBack', label: word('backParent'), selected: sel, isBackRow: true };
            if (key === 'aboutOverview') return { key: 'aboutOverview', label: word('aboutOverview'), value: (ctx.spec && ctx.spec.version) ? ('v' + ctx.spec.version) : '', selected: sel };
            if (key === 'aboutLicense') return { key: 'aboutLicense', label: word('aboutLicense'), value: word('aboutLicSub'), selected: sel };
            const locked = isKeyLocked(key);
            const item = settings.item(key);
            let value = key === 'scene' ? word(scenes[scene]) : !item ? '' :
                item.type === 'bool' ? word(settings.get(key) ? 'on' : 'off') :
                (key === 'posTarget' && item.options
                    ? t((item.options.find(v => v[0] === targetKey()) || item.options[0])[1])
                    : t(settings.display(key)));
            const alwaysOnHudYan = Boolean(key === 'hudYanosik' && vr.yanosikEnabled && hs.hudActive && hs.hudMode === 'yanosik_only');
            if (locked) {
                if (key === 'wazeTurnEta') value = word('lockedByYanosik');
                else if (key === 'yanosikAlerts') value = word('lockedByWaze');
                else if (key === 'hudYanosik') {
                    if (vr.yanosikLocked) value = word('lockedByWaze');
                    else if (!vr.yanosikEnabled) value = word('yanosikAlertsOff');
                    else if (alwaysOnHudYan) value = word('alwaysOnYanosikMode');
                    else value = word('disabledByHudMode');
                }
                else if (key === 'comfortWingsGaugeType') value = word('onlyComfortWings');
                else value = word('disabledByHudMode');
            }
            return {
                key,
                locked,
                toggle: item && item.type === 'bool',
                toggleOn: item && item.type === 'bool'
                    ? (key === 'yanosikAlerts' ? vr.yanosikEnabled : (alwaysOnHudYan ? true : Boolean(settings.get(key))))
                    : false,
                label: item ? t(item.label) : word(key === 'record' && data.active ? 'stop' : key),
                value,
                selected: sel,
            };
        });
        draw(cv, settings.values, data, page, view, rows, index, list.length, scene, stopped, target(), focusedKey, getPixmapAsset, hit, go, move, jumpPage, targetKey());
        if (page === 'diagnostics' && data.url) {
            if (!qr || qr.url !== data.url) qr = { url: data.url, m: require('./qr_gen').makeMatrix(data.url) };
            if (qr.m) {
                drawCode(output, qr.m, (output && typeof output.extra === 'number' && output.extra > 0) ? output.extra : 0);
            }
        } else qr = null;
        const isSoftwareFrame = !frame;
        const prevImg = ui && ui._img && ui._img.STUDIO_GFX;
        const prevPush = (prevImg && prevImg.lastPush) || 0;
        const hadLastPx = Boolean(prevImg && prevImg.lastPx);
        Promise.resolve(ui.image('STUDIO_GFX', output)).then(() => {
            if (generation !== token || !shown) return;
            const imgState = ui && ui._img && ui._img.STUDIO_GFX;
            if (isSoftwareFrame && imgState) {
                const pushedOk = Boolean(imgState.shown && imgState.lastPx !== null && (hadLastPx || imgState.lastPx || (imgState.lastPush || 0) > prevPush));
                if (pushedOk) fallbackDone = false;
                else if (!fallbackDone) fail('software first frame not shown');
            } else {
                fallbackDone = false;
            }
        }).catch(err => { if (generation === token) fail(err); });
    }

    ui.onClick('BTN_STUDIO', () => {
        if (typeof ui.isVisible === 'function' && ui.isVisible('MAIN') && typeof ui.close === 'function') {
            ui.close('MAIN');
        }
        if (typeof ui.open === 'function') ui.open('STUDIO');
    });
    function usingCcu() {
        const d = ctx.display;
        return Boolean((bridge && bridge.sub && bridge.sub.available) ||
            (d && d.own && d.own() && d.gpu && d.gpu.info && d.gpu.info.controller));
    }
    ui.onClick('ST_PREV', () => { if (!usingCcu()) move(-1); });
    ui.onClick('ST_NEXT', () => { if (!usingCcu()) move(1); });
    ui.onClick('ST_OK', () => { if (!usingCcu()) go(keys()[index]); });
    ui.onClick('ST_BACK', () => go('back'));
    if (ctx.onLayout) ctx.onLayout(() => { syncController(false); lastSnapshot = ''; refresh(); });
    if (ui.onVisible) ui.onVisible((name) => {
        if (name === 'STUDIO') return;
        const nextCov = isCovered();
        if (nextCov !== covered) {
            covered = nextCov;
            generation++;
            sync(covered);
            refresh();
        }
    });
    if (ui.onFocus) ui.onFocus((name, on) => {
        if (name === 'STUDIO') { focus = on; generation++; sync(!on); refresh(); }
    });
    settings.onChange(refresh);
    return { visible, update };
}

function drawCode(out, m, extra) {
    const p = Math.floor(276 / (m.size + 8)), w = p * (m.size + 8);
    const x = 1350 - Math.floor(w / 2), y = 264 + Math.round((extra || 0) / 2) - Math.floor(w / 2);
    out.roundRect(x - 10, y - 10, w + 20, w + 20, 12, '#ffffff');
    for (let r = 0; r < m.size; r++) {
        let c = 0;
        while (c < m.size) {
            if (!m.modules[r * m.size + c]) { c++; continue; }
            const a = c++;
            while (c < m.size && m.modules[r * m.size + c]) c++;
            out.fillRect(x + (a + 4) * p, y + (r + 4) * p, (c - a) * p, p, '#000000');
        }
    }
}

const ink = '#f5f9ff', muted = '#9eb5ce', aqua = '#66e5fa', red = '#ff5545', green = '#38d996', amber = '#ffeeb8';

function formatDur(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '';
    if (s < 60) return s + ' ' + word('secUnit');
    return Math.ceil(s / 60) + ' ' + word('minUnit');
}

function draw(cv, s, data, page, view, rows, index, count, scene, stopped, cfg, focusedKey, getPixmapAsset, hit, go, move, jumpPage, posTargetKey) {
    cv.clear('#050a12');
    function text(str, x, y, size, color, align, max) {
        const opt = { literal: true, align: align || 'left', font: 'studio' };
        if (max && cv.textWidth(str, size, opt) > max) {
            size = Math.max(17, Math.floor(size * max / cv.textWidth(str, size, opt)));
            if (cv.textWidth(str, size, opt) > max) {
                while (str.length && cv.textWidth(str + '...', size, opt) > max) str = str.slice(0, -1);
                str += '...';
            }
        }
        cv.text(str, x, y, size, color || ink, opt);
    }
    function wrapLines(str, maxW, size) {
        const opt = { literal: true, font: 'studio' };
        const raw = String(str || '');
        if (!raw) return [];
        const chars = Array.from(raw);
        const noLead = ',.;:!?)';
        const rtrim = strVal => strVal.replace(/\s+$/, '');
        const isWordChar = ch => /^[A-Za-z0-9_.\/\-\u2013\u00C0-\u024F]$/.test(ch);
        const tokens = [];
        for (let i = 0; i < chars.length; ) {
            const ch = chars[i];
            if (/\s/.test(ch)) {
                while (i < chars.length && /\s/.test(chars[i])) i++;
                tokens.push(' ');
            } else if (isWordChar(ch)) {
                let w = ch;
                i++;
                while (i < chars.length && isWordChar(chars[i])) { w += chars[i]; i++; }
                tokens.push(w);
            } else {
                tokens.push(ch);
                i++;
            }
        }
        const splitOversized = (tok) => {
            const parts = [];
            const cps = Array.from(tok);
            let chunk = '';
            for (let i = 0; i < cps.length; i++) {
                const nc = chunk + cps[i];
                if (chunk && cv.textWidth(nc, size, opt) > maxW) {
                    parts.push(chunk);
                    chunk = cps[i];
                } else {
                    chunk = nc;
                }
            }
            if (chunk) parts.push(chunk);
            return parts;
        };
        const lines = [];
        let curTokens = [];
        const flush = () => {
            const line = rtrim(curTokens.join(''));
            if (line) lines.push(line);
            curTokens = [];
        };
        const hangLimit = Math.min(size * 0.45, 8);
        for (let k = 0; k < tokens.length; k++) {
            const tok = tokens[k];
            if (curTokens.length === 0 && tok === ' ') continue;
            if (curTokens.length === 0) {
                if (cv.textWidth(tok, size, opt) > maxW) {
                    const pieces = splitOversized(tok);
                    for (let p = 0; p < pieces.length - 1; p++) lines.push(pieces[p]);
                    curTokens = [pieces[pieces.length - 1]];
                } else {
                    curTokens.push(tok);
                }
                continue;
            }
            const cur = curTokens.join('');
            const cand = cur + tok;
            if (cv.textWidth(cand, size, opt) <= maxW) {
                curTokens.push(tok);
            } else if (noLead.indexOf(tok) >= 0) {
                let runEnd = k + 1;
                let punctRun = tok;
                while (runEnd < tokens.length && noLead.indexOf(tokens[runEnd]) >= 0) {
                    punctRun += tokens[runEnd++];
                }
                if (cv.textWidth(cur + punctRun, size, opt) <= maxW + hangLimit) {
                    curTokens.push(tok);
                } else {
                    while (curTokens.length > 1 && curTokens[curTokens.length - 1] === ' ') curTokens.pop();
                    let pullIdx = curTokens.length - 1;
                    while (pullIdx > 0 && noLead.indexOf(curTokens[pullIdx]) >= 0) pullIdx--;
                    const pulled = curTokens.slice(pullIdx);
                    if (pullIdx > 0 && cv.textWidth(pulled.join('') + punctRun, size, opt) <= maxW) {
                        curTokens = curTokens.slice(0, pullIdx);
                        flush();
                        curTokens = pulled.concat([tok]);
                    } else {
                        flush();
                        curTokens = [tok];
                    }
                }
            } else {
                flush();
                if (tok !== ' ') {
                    if (cv.textWidth(tok, size, opt) > maxW) {
                        const pieces = splitOversized(tok);
                        for (let p = 0; p < pieces.length - 1; p++) lines.push(pieces[p]);
                        curTokens = [pieces[pieces.length - 1]];
                    } else {
                        curTokens = [tok];
                    }
                }
            }
        }
        flush();
        return lines;
    }
    function chevron(x, y, d, color) {
        cv.polyline([[x - 7 * d, y - 9], [x + 3 * d, y], [x - 7 * d, y + 9]], 2.8, color);
    }

    const home = page === 'home', layout = page === 'layout' && !data.title, sensorsView = page === 'sensors';
    const pageSize = (home || layout || sensorsView) ? 6 : COUNT;
    if (!home) { chevron(30, 31, -1, red); hit('back', 0, 0, 348, 60, () => go('back')); }
    text(data.title || (sensorsView ? word('sensorsPage') : word(page)), home ? 22 : 56, 41, 30, ink, 'left', 310);
    if (!home && count > pageSize) {
        text((Math.floor(index / pageSize) + 1) + ' / ' + Math.ceil(count / pageSize), 447, 39, 22, muted, 'center');
        [-1, 1].forEach(d => {
            const x = 447 + d * 64;
            chevron(x, 31, d, ink);
            const pagesCount = Math.ceil(count / pageSize);
            const nextPage = (Math.floor(index / pageSize) + d + pagesCount) % pagesCount;
            hit('page' + d, x - 30, 0, 60, 60, () => jumpPage(nextPage * pageSize));
        });
    }
    cv.fillRect(0, 60, 540, 1, '#26384c');

    rows.forEach((r, i) => {
        const height = (home || layout || sensorsView) ? 56 : 68, y = 63 + i * (height + 2);
        if (r.selected) {
            cv.rampRect(0, y, 540, height, 0, ['#8e211e', '#521619', '#200e14']);
            cv.fillRect(0, y, 5, height, red);
            cv.fillRect(0, y + height - 1, 540, 1, red);
        } else cv.fillRect(16, y + height - 1, 508, 1, '#1c2a3a');

        if (home) {
            const c = r.selected ? ink : aqua;
            const x = 44, m = y + 28;
            if (i === 0) {
                cv.arc(x, m + 4, 15, 18, 260, 460, c);
                cv.line(x, m + 4, x + 10, m - 8, 3, c);
            } else if (i === 1) cv.polyline([[x - 13, m + 13], [x, m - 16], [x + 13, m + 13], [x, m + 5], [x - 13, m + 13]], 3, c);
            else if (i === 2) {
                cv.strokeRoundRect(x - 17, m - 12, 34, 24, 6, 2, c);
                cv.polyline([[x - 7, m + 4], [x, m - 5], [x + 7, m + 4]], 3, c);
            } else if (i === 3) {
                cv.strokeRoundRect(x - 11, m - 11, 22, 22, 4, 2, c);
                cv.line(x - 18, m, x + 18, m, 2, c); cv.line(x, m - 18, x, m + 18, 2, c);
            } else if (i === 5) {
                cv.polyline([[x - 18, m], [x - 8, m], [x - 4, m - 13], [x + 4, m + 13], [x + 8, m], [x + 18, m]], 3, c);
            } else for (let h = -9; h <= 9; h += 9) cv.line(x - 14, m + h, x + 14, m + h, 3, c);
        }
        const compactRow = !home && height <= 56;
        const labelCol = r.locked ? muted : (r.isBackRow ? (r.selected ? ink : aqua) : ink);
        text(r.label, home ? 88 : 22, y + (home ? 37 : compactRow ? (r.value ? 24 : 37) : (r.value ? 28 : 43)), home ? 28 : (compactRow ? 22 : 24), labelCol, 'left', home ? 395 : r.toggle ? 418 : 472);
        if (r.value) text(r.value, 22, y + (compactRow ? 47 : 55), compactRow ? 19 : 21, r.locked ? '#74889e' : (r.selected ? '#ffded2' : aqua), 'left', 430);
        if (r.checked !== undefined) {
            cv.circle(506, y + height / 2, 11, muted);
            cv.circle(506, y + height / 2, 8, r.checked ? aqua : '#101928');
        } else if (r.toggle) {
            const ty = Math.round(y + height / 2 - 14);
            const activeTog = r.toggleOn && !r.locked;
            cv.roundRect(456, ty, 58, 28, 14, r.locked ? '#283545' : (activeTog ? aqua : '#425366'));
            cv.circle(activeTog ? 500 : 470, ty + 14, 10, activeTog ? '#07121d' : (r.locked ? '#7e90a6' : ink));
        } else chevron(512, y + height / 2, 1, r.selected ? ink : muted);
        if (!layout || stopped) hit(r.key, 0, y, 540, height, () => go(r.key));
    });
    cv.fillRect(541, 0, 1, H, '#243548');

    // Right pane: Built-in All Sensor Details
    if (view === 'sensors') {
        const catMap = { sensorPower: 'power', sensorTemps: 'temps', sensorChassis: 'chassis', sensorAux: 'aux', sensorNav: 'nav' };
        const catKey = catMap[focusedKey] || 'power';
        const catTitleKey = catMap[focusedKey] ? focusedKey : 'sensorPower';
        text(word(catTitleKey), 578, 41, 24, muted);
        if (data.read && data.read !== '--') text(data.read, 1236, 41, 19, aqua, 'right', 260);
        const rowsList = (data.groups && Array.isArray(data.groups[catKey])) ? data.groups[catKey] : [];
        rowsList.slice(0, 6).forEach((pair, i) => {
            const fy = 100 + i * 50;
            text(String(pair[0] || ''), 578, fy, 20, muted, 'left', 260);
            text(String(pair[1] != null ? pair[1] : '--'), 1236, fy, 20, ink, 'right', 390);
            cv.fillRect(578, fy + 13, 658, 1, '#1f3042');
        });
        return;
    }

    // Right pane: About & GPL-3.0 Attribution (zero payment/donation links)
    if (view === 'about') {
        const rawOpt = { literal: true, align: 'left', font: 'studio' };
        const rawText = (str, x, y, size, color, opt) => cv.text(str, x, y, size, color, opt || rawOpt);
        const fitFontText = (str, x, y, maxSz, minSz, maxW, color, align) => {
            const opt = { literal: true, align: align || 'left', font: 'studio' };
            let sz = maxSz;
            while (sz > minSz && cv.textWidth(str, sz, opt) > maxW) sz--;
            cv.text(str, x, y, sz, color, opt);
            return sz;
        };
        if (focusedKey === 'aboutLicense') {
            rawText(word('aboutLicense'), 576, 36, 23, ink);
            cv.roundRect(1110, 14, 130, 28, 14, '#0d2236');
            cv.strokeRoundRect(1110, 14, 130, 28, 14, 1.2, '#2b6b8f');
            rawText('GPL-3.0-only', 1175, 33, 15, aqua, { literal: true, align: 'center', font: 'studio' });

            cv.roundRect(576, 54, 664, 344, 10, '#0c1828');
            cv.strokeRoundRect(576, 54, 664, 344, 10, 1.5, '#2b6b8f');
            fitFontText(word('aboutAuthor'), 596, 80, 18, 15, 624, aqua, 'left');

            const introLines = wrapLines(word('aboutLicIntro'), 624, 16);
            const introLH = 21;
            for (let i = 0; i < introLines.length; i++) {
                rawText(introLines[i], 596, 106 + i * introLH, 16, '#dce8f5');
            }
            const div1Y = 106 + introLines.length * introLH - 2;
            cv.fillRect(596, div1Y, 624, 1, '#1e3650');

            const bullets = [
                wrapLines(word('aboutLicB1'), 608, 15),
                wrapLines(word('aboutLicB2'), 608, 15),
                wrapLines(word('aboutLicB3'), 608, 15),
            ];
            let yCur = div1Y + 26;
            for (let bi = 0; bi < bullets.length; bi++) {
                const bl = bullets[bi];
                cv.circle(602, yCur - 5, 3.5, aqua);
                for (let j = 0; j < bl.length; j++) {
                    rawText(bl[j], 616, yCur + j * 21, 15, ink);
                }
                yCur += bl.length * 21 + 12;
            }

            const footerDivY = 336;
            cv.fillRect(596, footerDivY, 624, 1, '#1e3650');
            fitFontText(word('aboutLicRepo'), 596, 361, 16, 14, 624, aqua, 'left');
            fitFontText(word('aboutLicRepoSub'), 596, 385, 14, 12, 624, muted, 'left');
            return;
        }
        rawText('ID7 Cockpit+ PL ' + (data.version || ''), 576, 36, 25, ink);
        fitFontText(word('aboutAuthor'), 576, 66, 18, 15, 660, aqua, 'left');

        const cardY = 88;
        const cardH = 308;
        cv.roundRect(576, cardY, 664, cardH, 10, '#0d1e2d');
        cv.strokeRoundRect(576, cardY, 664, cardH, 10, 1.5, '#2b6b8f');
        const forkLines = wrapLines(word('aboutForkNote'), 624, 18);
        let yCursor = cardY + 34;
        for (let i = 0; i < forkLines.length; i++) {
            rawText(forkLines[i], 596, yCursor, 18, green);
            yCursor += 24;
        }
        yCursor += 10;
        rawText(word('aboutGpl1'), 596, yCursor, 17, amber);
        yCursor += 26;
        const gplLines = wrapLines(word('aboutGpl2'), 624, 16);
        for (let i = 0; i < gplLines.length; i++) {
            rawText(gplLines[i], 596, yCursor, 16, '#dce8f5');
            yCursor += 22;
        }
        cv.fillRect(596, cardY + cardH - 86, 624, 1, '#1e3650');
        fitFontText(word('aboutLicRepo'), 596, cardY + cardH - 54, 16, 14, 624, aqua, 'left');
        fitFontText(word('aboutLicRepoSub'), 596, cardY + cardH - 26, 15, 13, 624, muted, 'left');
        return;
    }

    // Right pane: System or Diagnostics & Logs
    if (view === 'system' || view === 'diagnostics') {
        const diag = view === 'diagnostics';
        text(word(view), 578, 41, 24, muted);
        if (diag && data.version) text(data.version, 1236, 41, 21, aqua, 'right');
        if (!home && diag && data.url) {
            text(word('scan'), 578, 92, 24, aqua, 'left', 360);
            cv.roundRect(578, 108, 380, 74, 10, '#0d1c2e');
            cv.strokeRoundRect(578, 108, 380, 74, 10, 1.2, '#24466b');
            text(data.localTime || data.archive, 596, 142, 23, ink, 'left', 346);
            const subParts = [];
            const durS = formatDur(data.durationSec);
            if (durS) subParts.push(word('recPrefix') + ' ' + durS);
            subParts.push(data.kb >= 1024 ? ((data.kb / 1024).toFixed(1) + ' MB') : (data.kb + ' KB'));
            text(subParts.join('  \u00b7  '), 596, 171, 18, green, 'left', 346);
            const exRows = [];
            if (data.version) exRows.push([word('version'), data.version]);
            if (data.remainMin) exRows.push([word('valid'), data.remainMin + ' ' + word('minUnit')]);
            exRows.forEach((p, i) => {
                const fy = 224 + i * 44;
                text(p[0], 578, fy, 19, muted, 'left', 160);
                text(p[1], 958, fy, 19, ink, 'right', 200);
                cv.fillRect(578, fy + 11, 380, 1, '#1d2e40');
            });
            text(word('diagGuide3'), 578, 366, 18, muted, 'left', 385);
            return;
        }
        if (diag && data.failed && !data.busy) text(word('failed'), 578, 396, 21, red);
        const fields = diag ? [
            [word('temps'), data.temps], [word('record'), data.log], [word('sensors'), data.read],
        ] : ['enabled', 'displayTarget', 'vehicle', 'uiLanguage', 'unitSystem'].map(k => [data[k][0], data[k][1]]);
        fields.forEach((pair, i) => {
            const fy = 104 + i * 52;
            text(pair[0], 578, fy, 22, muted, 'left', 290);
            text(pair[1], 1236, fy, 22, ink, 'right', 340);
            cv.fillRect(578, fy + 14, 658, 1, '#1f3042');
        });
        if (diag) {
            const badgeText = data.active
                ? (data.recovered ? word('diagModeRecCrash') : word('diagModeRec'))
                : (data.hasTrace ? word('diagModeFull') : word('diagModeBasic'));
            const badgeCol = data.active ? green : (data.hasTrace ? aqua : amber);
            const badgeBg = data.active ? '#0d261e' : (data.hasTrace ? '#0d2030' : '#261e0d');
            cv.roundRect(578, 258, 658, 34, 8, badgeBg);
            text(badgeText, 596, 282, 18, badgeCol, 'left', 624);
            cv.roundRect(578, 300, 658, 96, 10, '#0c1828');
            text(word('diagDiff1'), 598, 326, 18, muted, 'left', 620);
            text(word('diagDiff2'), 598, 354, 18, ink, 'left', 620);
            text(word('diagGuide3'), 598, 382, 18, muted, 'left', 620);
        }
        return;
    }

    // Right pane: Live Cluster / HUD Preview
    const resolvedPosTarget = posTargetKey || s.posTarget || 'turn_card';
    const hud = view === 'hud' || (view === 'layout' && (resolvedPosTarget === 'hud_all' || resolvedPosTarget === 'hud_headway' || resolvedPosTarget === 'hud_yanosik'));
    const selected = layout ? resolvedPosTarget : '';
    text(hud ? word('hudPreview') : word('clusterPreview'), 578, 41, 24, muted);
    if (hud) {
        const scLabel = word(scenes[scene]);
        const pw = Math.max(92, Math.round(cv.textWidth(scLabel, 19, { literal: true, font: 'studio' }) + 28));
        cv.roundRect(1240 - pw, 17, pw, 30, 15, '#0d1c2e');
        cv.strokeRoundRect(1240 - pw, 17, pw, 30, 15, 1.2, '#2d4b69');
        text(scLabel, 1240 - pw / 2, 38, 19, aqua, 'center');
        if (page === 'hud' && !data.title && s.hudNavMode !== 'yield_route') hit('scene-switch', 1040, 0, 230, 60, () => go('scene'));
    }

    function lanes(x, y, n, sc) {
        const k = sc || 1;
        const step = 30 * k;
        for (let i = 0; i < n; i++) {
            const u = x + (i - (n - 1) / 2) * step;
            const hi = i >= n - 2;
            const c = hi ? ink : '#6b829c';
            if (i < n - 1) {
                const dx = u + step / 2;
                cv.line(dx, y - 10 * k, dx, y - 4 * k, 1.5, '#465d75');
                cv.line(dx, y + 1 * k, dx, y + 7 * k, 1.5, '#465d75');
            }
            if (i === n - 1) {
                const sx = u - 3 * k;
                cv.line(sx, y + 10 * k, sx, y - 9 * k, 2.8 * k, c);
                cv.polyline([[sx - 4.5 * k, y - 4 * k], [sx, y - 10 * k], [sx + 4.5 * k, y - 4 * k]], 2.5 * k, c);
                cv.polyline([[sx, y + 4 * k], [sx + 6 * k, y - 1 * k], [sx + 10 * k, y - 1 * k]], 2.4 * k, c);
                cv.polyline([[sx + 7 * k, y - 4.5 * k], [sx + 11 * k, y - 1 * k], [sx + 7 * k, y + 2.5 * k]], 2.1 * k, c);
            } else {
                cv.line(u, y + 10 * k, u, y - 9 * k, 2.8 * k, c);
                cv.polyline([[u - 5 * k, y - 3.5 * k], [u, y - 10 * k], [u + 5 * k, y - 3.5 * k]], 2.5 * k, c);
            }
            if (hi) cv.fillRect(u - 9 * k, y + 13 * k, 18 * k, 2.8 * k, aqua);
        }
    }

    function turn(x, y, sc, c) {
        const k = sc || 1;
        cv.polyline([[x, y + 12 * k], [x, y - 4 * k], [x + 18 * k, y - 4 * k]], 4.2 * k, c);
        cv.polyline([[x + 11 * k, y - 11 * k], [x + 19 * k, y - 4 * k], [x + 11 * k, y + 3 * k]], 4.2 * k, c);
    }

    if (hud) {
        const vx = 574, vy = 66, vw = 674, vh = 286;
        const hudBg = getPixmapAsset('hud');
        if (hudBg) {
            cv.image(hudBg, vx, vy, vw, vh);
            cv.strokeRoundRect(vx, vy, vw, vh, 12, 1.2, '#22364c');
        } else {
            cv.roundRect(vx, vy, vw, vh, 12, '#07111e');
            cv.strokeRoundRect(vx, vy, vw, vh, 12, 1.2, '#283d54');
        }
        const ox = vx + 454 + (s.hudNudgeX || 0) * 0.6;
        const oy = vy + 18 + (s.hudNudgeY || 0) * 0.5;
        const compact = s.hudLayoutProfile !== 'standard';
        const laneY = vy + 244;

        const vrHud = reconcileVisionSettings(s);
        const hsHud = resolveHudModeState(s);
        if ((s.hudShowVitals !== false && hsHud.allowTelemetryOnHud) || layout) {
            text('92\u00b0 / 90\u00b0', vx + 178, vy + 116, 17, '#7ee0ff', 'center');
            cv.circle(vx + 106, vy + 204, 18, '#ffffff');
            cv.arc(vx + 106, vy + 204, 13, 18, 0, 360, '#e32727');
            text('40', vx + 106, vy + 211, 16, '#111111', 'center');
            cv.fillRect(vx + 138, vy + 180, 86, 2, '#dde8f5');
            text(scene === 1 ? '110' : '68', vx + 182, vy + 220, 44, ink, 'center');
            text('km/h', vx + 224, vy + 208, 16, muted, 'left');
        }
        if ((s.hudHeadway !== 'off' && selected === 'hud_headway')) {
            const hwX = vx + 290 + (s.hudHeadwayNudgeX || 0) * 0.35;
            const hwY = vy + 110 + (s.hudHeadwayNudgeY || 0) * 0.35;
            cv.strokeRoundRect(hwX - 42, hwY - 20, 84, 40, 8, 2, red);
            text('1.4 s', hwX, hwY + 7, 20, aqua, 'center');
        }
        const hudYanEnabled = Boolean(vrHud.yanosikEnabled && (hsHud.hudMode === 'yanosik_only' || s.hudYanosik !== false));
        const showHudYanPreview = Boolean((hsHud.allowYanosikOnHud && hudYanEnabled) || selected === 'hud_yanosik');
        if (showHudYanPreview) {
            const yanTextOpts = { literal: true, font: 'studio' };
            const yanTotalW = cv.textWidth('FOTORADAR 600 M', 18, yanTextOpts);
            const yanLeadW = cv.textWidth('FOTORADAR ', 18, yanTextOpts);
            const rawHyX = vx + 182 + Math.round((Number(s.hudYanosikNudgeX) || 0) * (vw / 560));
            const rawHyY = vy + 36 + Math.round((Number(s.hudYanosikNudgeY) || 0) * ((vh - 60) / 244));
            const hyY = Math.max(vy + 24, Math.min(vy + vh - 20, rawHyY));
            const yanStartX = Math.max(vx + 14, Math.min(vx + vw - yanTotalW - 14, rawHyX - Math.round(yanTotalW / 2)));
            if (selected === 'hud_yanosik') {
                cv.strokeRoundRect(yanStartX - 10, hyY - 17, Math.round(yanTotalW) + 20, 30, 8, 2, red);
            }
            text('FOTORADAR ', yanStartX, hyY + 5, 18, ink, 'left');
            text('600 M', yanStartX + yanLeadW, hyY + 5, 18, '#ff9848', 'left');
        }
        if ((s.hudNavMode !== 'yield_route' && hsHud.allowGuidanceOnHud) || layout) {
            if (s.hudShowRoad !== false || layout) {
                text(word('road'), ox + 6, oy + (compact ? 94 : 66), compact ? 22 : 24, ink, 'center');
            }
            if (s.hudShowTurn !== false || layout) {
                const ty = oy + (compact ? 148 : 122);
                turn(ox - 54, ty, compact ? 0.92 : 1.08, amber);
                text(scene === 1 ? '1.2 km' : '350 m', ox - 20, ty + 11, compact ? 30 : 34, amber, 'left');
            }
            lanes(ox + 8, laneY, scene === 2 ? 5 : 2, 0.96);
        }
    } else {
        const bx = 572, by = 76, bw = 676, bh = 254;
        const cx = bx + bw / 2 + (s.clusterNudgeX || 0) * 0.25;
        const cy = by + bh / 2 + (s.clusterNudgeY || 0) * 0.25;
        const kombiBg = getPixmapAsset('kombi');
        if (kombiBg && s.mapHostMode !== 'native') {
            cv.image(kombiBg, bx, by, bw, bh);
            cv.strokeRoundRect(bx, by, bw, bh, 12, 1.2, '#1f3348');
        } else {
            cv.roundRect(bx, by, bw, bh, 12, '#060c15');
            cv.strokeRoundRect(bx, by, bw, bh, 12, 1.2, '#22364c');
            if (s.mapHostMode !== 'native') {
                const mw = s.mapHostMode === 'center_panel' ? 110 : (s.mapHostMode === 'comfort_wings' ? 165 : 150);
                cv.rampRect(cx - mw, by + 16, mw * 2, bh - 44, 14, ['#07101d', '#142c44', '#07101d']);
                cv.polyline([[cx - 18, by + bh - 36], [cx + 4, cy + 8], [cx + 68, cy - 32]], 6, '#1a94ff');
            }
            for (const d of [-1, 1]) {
                const p = [[116, -98], [218, -94], [286, -48], [308, 6], [272, 78], [182, 98]].map(q => [cx + q[0] * d, cy + q[1]]);
                cv.polyline(p, 8, '#16304c');
                cv.polyline(p, 2.5, d < 0 ? aqua : '#ff6448');
            }
        }

        if (focusedKey === 'mapBezelFeather' || focusedKey === 'mapBezelFeatherCustomPx') {
            const fw = s.mapBezelFeather === 'custom' ? (s.mapBezelFeatherCustomPx || 60) : 60;
            cv.roundRect(bx + 94, by + 102, 54, 24, 10, '#0a1f36e0');
            text(fw + ' px', bx + 121, by + 120, 15, aqua, 'center');
        }

        const scale = k => ({ compact: 0.85, large: 1.12, xlarge: 1.22 }[s[k]] || 1);
        function badge(key, x, y, w, h, content, plain) {
            const lit = selected === key;
            x = Math.max(bx + w / 2 + 4, Math.min(bx + bw - w / 2 - 4, x));
            y = Math.max(by + h / 2 + 4, Math.min(by + bh - h / 2 - 14, y));
            if (lit || !plain) cv.roundRect(x - w / 2, y - h / 2, w, h, 8, lit ? '#4a2130e8' : '#07111fd4');
            if (lit) cv.strokeRoundRect(x - w / 2, y - h / 2, w, h, 8, 2, red);
            content(x, y);
        }

        if (s.clusterSpeedOverlay !== 'off' || selected === 'speed_overlay') {
            badge('speed_overlay', cx - 186 + (s.speedOverlayNudgeX || 0) * 0.25, cy - 8 + (s.speedOverlayNudgeY || 0) * 0.28, 104, 72, (x, y) => {
                text(String(s.speedDisplayOffset === 'oem' ? 71 : 68 + Number(s.speedDisplayOffset || 0)), x, y + 10, 44 * scale('speedScale'), ink, 'center');
                text('km/h', x, y + 30, 16, muted, 'center');
            }, true);
        }

        const rightMode =
            (focusedKey === 'widgetTrip' || focusedKey === 'tripArcTheme' || focusedKey === 'efficiencyWidgetStyle') ? 'trip' :
            (focusedKey === 'widgetTpms') ? 'tpms' :
            (focusedKey === 'widgetMedia' || focusedKey === 'mediaBackdrop' || focusedKey === 'mediaShowAlbum') ? 'media' :
            (s.widgetTrip ? 'trip' : (s.widgetMedia ? 'media' : ''));
        const rx = cx + 182, ry = cy - 6;
        if (rightMode === 'trip') {
            const themeCols = {
                orange: '#ff7a14', blue: '#2db8ff', red: '#ff3838', gray: '#c8d4e0', auto: '#ff7a14',
            };
            const bc = themeCols[s.tripArcTheme] || '#ff7a14';
            cv.polyline([[rx + 28, ry - 44], [rx + 50, ry - 6], [rx + 36, ry + 42]], 10, '#1a2a3c');
            cv.polyline([[rx + 39, ry - 24], [rx + 50, ry - 6], [rx + 42, ry + 24]], 10, bc);
            cv.polyline([[rx + 42, ry + 24], [rx + 36, ry + 42]], 10, '#1d9cff');
            text('7.2', rx + 18, ry + 4, 30, ink, 'right');
            text('L/100', rx + 18, ry + 24, 15, muted, 'right');
        } else if (rightMode === 'tpms') {
            cv.roundRect(rx - 14, ry - 38, 28, 68, 10, '#182b40');
            cv.strokeRoundRect(rx - 14, ry - 38, 28, 68, 10, 1.5, '#6893b8');
            text('2.4', rx - 24, ry - 18, 16, green, 'right');
            text('2.4', rx + 24, ry - 18, 16, green, 'left');
            text('2.6', rx - 24, ry + 24, 16, green, 'right');
            text('2.6', rx + 24, ry + 24, 16, green, 'left');
        } else if (rightMode === 'media') {
            cv.rampRect(rx - 32, ry - 34, 64, 54, 6, s.mediaBackdrop ? ['#144461', '#5eaad6'] : ['#223042']);
            for (let i = 0; i < 6; i++) {
                const hh = [10, 18, 26, 16, 30, 14][i];
                cv.fillRect(rx - 20 + i * 8, ry - 7 - hh / 2, 4, hh, ink);
            }
            text(s.mediaShowAlbum ? 'ALBUM' : 'MEDIA', rx, ry + 38, 16, muted, 'center');
        }

        const vrCluster = reconcileVisionSettings(s);
        if (vrCluster.yanosikEnabled || selected === 'yanosik_bar') {
            badge('yanosik_bar', cx + (s.yanosikBarNudgeX || 0) * 0.28, by + 32 + (s.yanosikBarNudgeY || 0) * 0.28, 178, 36, (x, y) => {
                text('Fotoradar 650 m', x, y + 7, 17, '#ff9848', 'center');
            }, false);
        } else if (s.clusterTurnCard || selected.indexOf('turn_card') === 0) {
            badge('turn_card', cx + (s.turnCardNudgeX || 0) * 0.28, by + 32 + (s.turnCardNudgeY || 0) * 0.30, 164 * scale('turnCardScale'), 42, (x, y) => {
                turn(x - 58, y, 0.72, aqua);
                text('350 m', x + 10 + (s.turnCardTextOffsetX || 0) * 0.25, y + 8, 22, ink, 'center');
            }, false);
        }

        if (s.clusterEtaPill || selected === 'eta_pill') {
            badge('eta_pill', cx + (s.etaPillNudgeX || 0) * 0.28, by + bh - 34 + (s.etaPillNudgeY || 0) * 0.26, 184 * scale('etaPillScale'), 24, (x, y) => {
                text('22:48  \u00b7  5.9 km', x, y + 7, 16, aqua, 'center');
            }, false);
        }
        if (s.gearDisplay !== 'off' || selected === 'gear_d') {
            badge('gear_d', cx + 178 + (s.gearNudgeX || 0) * 0.25, by + bh - 36 + (s.gearNudgeY || 0) * 0.26, 44, 28, (x, y) => {
                text('D4', x, y + 8, 20, aqua, 'center');
            }, false);
        }
    }

    if (layout) {
        cv.fillRect(574, 358, 666, 1, '#23364b');
        text(stopped ? 'X  ' + s[cfg.xKey] + (cfg.yKey ? '    Y  ' + s[cfg.yKey] : '') + '    /    ' + s.posStep + ' px' : word('parked'), 574, 396, 20, stopped ? aqua : red, 'left', 300);
        if (stopped) ['left', 'up', 'down', 'right'].forEach((key, i) => {
            if (!cfg.yKey && (i === 1 || i === 2)) return;
            const x = 960 + i * 58;
            cv.roundRect(x, 364, 52, 44, 8, '#1b334a');
            if (i === 0 || i === 3) chevron(x + 26, 386, i === 0 ? -1 : 1, ink);
            else {
                const d = i === 1 ? -1 : 1;
                cv.polyline([[x + 16, 386 - 5 * d], [x + 26, 386 + 5 * d], [x + 36, 386 - 5 * d]], 2.8, ink);
            }
            hit('pad-' + key, x, 362, 52, 48, () => go(key));
        });
    }
}

module.exports = { createMenu, pages };
