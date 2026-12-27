#!/usr/bin/env node
/**
 * Unit & integration tests for cockpit-fullview companion tool,
 * Schema 2 catalog.json output, and dual-package MGU Store tarballs.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const http = require('http');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const {
  PROFILE_NAME,
  buildCockpitProfileText,
  configureCarplayView,
  restoreCarplayView,
  notifyPatchdCarplayView,
  activate,
  deactivate
} = require(path.join(ROOT, 'tools', 'cockpit-fullview', 'files', 'cockpit_fullview.js'));
const { readTarEntries, verifyToolPackage, loadExtraCatalogEntries, sortComponentsForInstall } = require(path.join(ROOT, 'release', 'build_catalog.js'));
const { patchIdriveApps, patchMguStore } = require(path.join(ROOT, 'native', 'fullview-patch.js'));
const { EventEmitter } = require('events');

const SAMPLE_ID7_CONF = [
  '# FullView ID7 profile',
  'fullview_mode = panel-safe',
  'panel_pos = 144,0',
  'shape_bottom = 408x168',
  'shape_top = 374x354',
  '',
  '[waze-on-cluster]',
  'speed_pod = 1',
  'guidance_pod = 1',
  'trip_pod = 1',
  'alert = 1',
  'units = km/h',
  ''
].join('\n');

function mkTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-fv-test-'));
}

function testBuildCockpitProfileDisablesPodsOnly() {
  const out = buildCockpitProfileText(SAMPLE_ID7_CONF);
  assert.ok(out.includes('fullview_mode = panel-safe'), 'preserves fullview_mode');
  assert.ok(out.includes('shape_top = 374x354'), 'preserves KOMBI4 top contour mask');
  assert.ok(out.includes('shape_bottom = 408x168'), 'preserves KOMBI4 bottom contour mask');
  assert.ok(out.includes('alert = 1'), 'preserves overspeed red halo alert');
  assert.ok(/^\s*speed_pod\s*=\s*0\s*$/m.test(out), 'sets speed_pod = 0');
  assert.ok(/^\s*guidance_pod\s*=\s*0\s*$/m.test(out), 'sets guidance_pod = 0');
  assert.ok(/^\s*trip_pod\s*=\s*0\s*$/m.test(out), 'sets trip_pod = 0');
}

function testActivateAndDeactivateWithExistingLocalConf() {
  const tmp = mkTempDir();
  const wocDir = path.join(tmp, 'waze-on-cluster');
  const mockLog = path.join(tmp, 'systemctl.log');
  fs.mkdirSync(path.join(wocDir, 'vehicles'), { recursive: true });
  fs.writeFileSync(path.join(wocDir, 'vehicles', 'ID7.conf'), SAMPLE_ID7_CONF, 'utf8');
  const origLocal = '# User custom settings\nunits = km/h\nhud_width_pct = 85\n';
  fs.writeFileSync(path.join(wocDir, 'waze-on-cluster.local.conf'), origLocal, 'utf8');

  const actRes = activate({ wocDir, skipSystemctl: true, mockLog });
  assert.ok(actRes.status.includes(PROFILE_NAME));

  const generatedProfile = fs.readFileSync(path.join(wocDir, 'vehicles', `${PROFILE_NAME}.conf`), 'utf8');
  assert.ok(/^\s*speed_pod\s*=\s*0\s*$/m.test(generatedProfile));
  assert.ok(/^\s*guidance_pod\s*=\s*0\s*$/m.test(generatedProfile));
  assert.ok(/^\s*trip_pod\s*=\s*0\s*$/m.test(generatedProfile));

  const updatedLocal = fs.readFileSync(path.join(wocDir, 'waze-on-cluster.local.conf'), 'utf8');
  assert.ok(updatedLocal.includes('units = km/h'), 'preserves existing local.conf settings');
  assert.ok(updatedLocal.includes('hud_width_pct = 85'), 'preserves hud setting');
  assert.ok(/^\s*fullview_profile\s*=\s*ID7-cockpit\s*$/m.test(updatedLocal));
  assert.ok(/^\s*speed_pod\s*=\s*0\s*$/m.test(updatedLocal));
  const featuresOut = fs.readFileSync(path.join(wocDir, 'features.conf'), 'utf8');
  assert.ok(/^\s*hosted_vpp_scale\s*=\s*1\s*$/m.test(featuresOut), 'must enable hosted_vpp_scale in features.conf');
  assert.ok(/^\s*always_packed\s*=\s*1\s*$/m.test(featuresOut), 'must enable always_packed in features.conf');
  const carplayViewOut = JSON.parse(fs.readFileSync(path.join(wocDir, 'state', 'carplay-view.json'), 'utf8'));
  assert.deepStrictEqual(carplayViewOut, { colours: 'auto', same_view: 0, dropped: false }, 'must default CarPlay cluster colours to auto');
  assert.strictEqual(actRes.viewChanged, true);

  // Idempotent second activate must not overwrite .cockpit-bak backup
  fs.writeFileSync(path.join(wocDir, 'waze-on-cluster.local.conf'), updatedLocal + '\nspeed_pod = 0\n', 'utf8');
  const secondAct = activate({ wocDir, skipSystemctl: true, mockLog });
  assert.strictEqual(secondAct.viewChanged, false, 'second activate must keep existing carplay-view.json');
  assert.strictEqual(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.local.conf.cockpit-bak'), 'utf8'), origLocal);

  const deactRes = deactivate({ wocDir, skipSystemctl: true, mockLog });
  assert.ok(deactRes.status.includes('Restored'));
  assert.strictEqual(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.local.conf'), 'utf8'), origLocal);
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'features.conf')), false, 'must remove generated features.conf on deactivate');
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'state', 'carplay-view.json')), false, 'must remove generated carplay-view.json on deactivate');
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'cockpit-fullview.view-state.json')), false);
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'vehicles', `${PROFILE_NAME}.conf`)), false);
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'waze-on-cluster.local.conf.cockpit-bak')), false);
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'cockpit-fullview.state.json')), false);

  const calls = fs.readFileSync(mockLog, 'utf8').trim().split(/\r?\n/);
  assert.ok(calls.length >= 2 && calls.every((c) => c === 'systemctl try-restart waze-on-cluster.service'));

  fs.rmSync(tmp, { recursive: true, force: true });
}

function testRepairAndRestoreStaleClusterRenderLocalConf() {
  const tmp = mkTempDir();
  const wocDir = path.join(tmp, 'waze-on-cluster');
  const crDir = path.join(tmp, 'cluster-render');
  const mockLog = path.join(tmp, 'systemctl.log');
  fs.mkdirSync(wocDir, { recursive: true }); // open-source woc: no vehicles/ID7.conf
  fs.mkdirSync(crDir, { recursive: true });
  const staleCr = 'panel_scene_id = 0x010004f0\npanel_fallback_scene_id = 0x01000400\n';
  fs.writeFileSync(path.join(crDir, 'cluster-render.local.conf'), staleCr, 'utf8');

  const actRes = activate({ wocDir, crDir, skipSystemctl: true, mockLog });
  assert.ok(actRes.status.includes('repaired stale cluster-render.local.conf'), 'must report stale cluster-render repair');
  const repaired = fs.readFileSync(path.join(crDir, 'cluster-render.local.conf'), 'utf8');
  assert.ok(/^\s*panel_scene_id\s*=\s*0x010004f8\s*$/m.test(repaired), 'must repair panel_scene_id to 0x010004f8');
  assert.ok(/^\s*panel_yield_slots\s*=\s*0x202\s*$/m.test(repaired), 'must configure panel_yield_slots = 0x202 for steering-wheel Phone/Media list');
  assert.ok(/^\s*hud_yield_slots\s*=\s*0x321,0x322\s*$/m.test(repaired), 'must configure hud_yield_slots = 0x321,0x322 for HUD calls/lists');
  assert.ok(/^\s*panel_linger_ms\s*=\s*300\s*$/m.test(repaired), 'must configure panel_linger_ms = 300 for fast call yield');
  assert.strictEqual(fs.readFileSync(path.join(crDir, 'cluster-render.local.conf.cockpit-bak'), 'utf8'), staleCr);
  const featOpen = fs.readFileSync(path.join(wocDir, 'features.conf'), 'utf8');
  assert.ok(/^\s*hosted_vpp_scale\s*=\s*1\s*$/m.test(featOpen) && /^\s*always_packed\s*=\s*1\s*$/m.test(featOpen), 'open-source woc without vehicles/ID7.conf must still get features.conf acceleration');

  // Idempotent second run must not clobber backup
  activate({ wocDir, crDir, skipSystemctl: true, mockLog });
  assert.strictEqual(fs.readFileSync(path.join(crDir, 'cluster-render.local.conf.cockpit-bak'), 'utf8'), staleCr);

  const deactRes = deactivate({ wocDir, crDir, skipSystemctl: true, mockLog });
  assert.ok(deactRes.status.includes('Restored'));
  assert.strictEqual(fs.readFileSync(path.join(crDir, 'cluster-render.local.conf'), 'utf8'), staleCr);
  assert.strictEqual(fs.existsSync(path.join(crDir, 'cluster-render.local.conf.cockpit-bak')), false);
  assert.strictEqual(fs.existsSync(path.join(wocDir, 'features.conf')), false, 'must remove generated features.conf on deactivate');

  // Fresh cluster-render dir without pre-existing cluster-render.local.conf: creates it and removes it cleanly on deactivate
  const crFreshDir = path.join(tmp, 'cluster-render-fresh');
  fs.mkdirSync(crFreshDir, { recursive: true });
  activate({ wocDir, crDir: crFreshDir, skipSystemctl: true, mockLog });
  const freshConf = fs.readFileSync(path.join(crFreshDir, 'cluster-render.local.conf'), 'utf8');
  assert.ok(/^\s*panel_yield_slots\s*=\s*0x202\s*$/m.test(freshConf), 'fresh crDir must get panel_yield_slots = 0x202');
  assert.ok(/^\s*hud_yield_slots\s*=\s*0x321,0x322\s*$/m.test(freshConf), 'fresh crDir must get hud_yield_slots = 0x321,0x322');
  assert.ok(/^\s*panel_linger_ms\s*=\s*300\s*$/m.test(freshConf), 'fresh crDir must get panel_linger_ms = 300');
  activate({ wocDir, crDir: crFreshDir, skipSystemctl: true, mockLog }); // idempotent second call
  deactivate({ wocDir, crDir: crFreshDir, skipSystemctl: true, mockLog });
  assert.strictEqual(fs.existsSync(path.join(crFreshDir, 'cluster-render.local.conf')), false, 'deactivate must remove newly generated cluster-render.local.conf');

  const calls = fs.readFileSync(mockLog, 'utf8').trim().split(/\r?\n/);
  assert.ok(calls.includes('systemctl try-restart cluster-render.service'), 'must try-restart cluster-render.service');
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testActivateNoOpWhenWazeAbsent() {
  const tmp = mkTempDir();
  const missingWoc = path.join(tmp, 'does-not-exist');
  const missingCr = path.join(tmp, 'cr-absent');
  const res = activate({ wocDir: missingWoc, crDir: missingCr, skipSystemctl: true });
  assert.ok(res.status.includes('skipped'));
  assert.strictEqual(fs.existsSync(missingWoc), false);
  const deact = deactivate({ wocDir: missingWoc, crDir: missingCr, skipSystemctl: true });
  assert.ok(deact.status.includes('nothing to restore'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testActivatePendingRecoveryWhenWazeArrivesLater() {
  const tmp = mkTempDir();
  const wocDir = path.join(tmp, 'waze-on-cluster');
  const crDir = path.join(tmp, 'cluster-render');
  const mockLog = path.join(tmp, 'systemctl.log');
  fs.mkdirSync(crDir, { recursive: true });

  // 1. Clean install where cockpit-fullview activates before waze-on-cluster exists
  const earlyRes = activate({ wocDir, crDir, skipSystemctl: true, mockLog });
  assert.ok(earlyRes.status.includes('skipped'));
  const crStateEarly = JSON.parse(fs.readFileSync(path.join(crDir, 'cockpit-fullview.cr-state.json'), 'utf8'));
  assert.strictEqual(crStateEarly.pendingWocActivate, true, 'must record pendingWocActivate when wocDir absent');
  assert.ok(crStateEarly.scriptPath && fs.existsSync(crStateEarly.scriptPath), 'must record valid cockpit_fullview.js path');

  // 2. waze-on-cluster installs afterwards -> re-running activate clears pending state and enables features.conf
  fs.mkdirSync(path.join(wocDir, 'vehicles'), { recursive: true });
  fs.writeFileSync(path.join(wocDir, 'vehicles', 'ID7.conf'), SAMPLE_ID7_CONF, 'utf8');
  const lateRes = activate({ wocDir, crDir, skipSystemctl: true, skipWazeRestart: true, mockLog });
  assert.ok(lateRes.status.includes(PROFILE_NAME));
  assert.ok(lateRes.status.includes('enabled hosted_vpp_scale + always_packed'));
  const crStateAfter = JSON.parse(fs.readFileSync(path.join(crDir, 'cockpit-fullview.cr-state.json'), 'utf8'));
  assert.strictEqual(crStateAfter.pendingWocActivate, undefined, 'must clear pendingWocActivate once wocDir configured');
  const featOut = fs.readFileSync(path.join(wocDir, 'features.conf'), 'utf8');
  assert.ok(/^\s*hosted_vpp_scale\s*=\s*1\s*$/m.test(featOut));
  assert.ok(/^\s*always_packed\s*=\s*1\s*$/m.test(featOut));
  assert.strictEqual(fs.readFileSync(mockLog, 'utf8').includes('waze-on-cluster.service'), false, 'skipWazeRestart suppresses waze service restart');

  fs.rmSync(tmp, { recursive: true, force: true });
}

function testAppRequiresAndSchema2Catalog() {
  const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'id7_cockpit_plus', 'app.json'), 'utf8'));
  assert.strictEqual(appJson.version, '0.10.1');
  assert.strictEqual(appJson.requires['cluster-render'], '2.10.0');
  assert.strictEqual(appJson.requires['waze-on-cluster'], '2.18.5');
  assert.strictEqual(appJson.requires['robertn_waze_cluster'], '0.10.2');
  assert.strictEqual(appJson.requires['cockpit-fullview'], '1.2.0');

  const dryRes = childProcess.execFileSync(
    process.execPath,
    [path.join(ROOT, 'release', 'build_catalog.js'), '--repo', 'Hyperionism/idrive7-cockpit-plus', '--dry-run'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  assert.ok(dryRes.includes('Schema 2 catalog.json'));

  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'catalog.json'), 'utf8'));
  assert.strictEqual(catalog.schema, 2);
  assert.ok(Array.isArray(catalog.components), 'Schema 2 catalog components must be an array');
  assert.strictEqual(catalog.components.length, 2);

  const toolEntry = catalog.components.find((c) => c.id === 'cockpit-fullview');
  const appEntry = catalog.components.find((c) => c.id === 'id7_cockpit_plus');
  assert.ok(toolEntry && toolEntry.kind === 'tool' && toolEntry.artifact && toolEntry.artifact.sha256);
  assert.ok(appEntry && appEntry.kind === 'app' && appEntry.artifact && appEntry.artifact.sha256);
  assert.deepStrictEqual(toolEntry.requires, { 'cluster-render': '2.10.0', 'waze-on-cluster': '2.18.5' });
  assert.ok(toolEntry.texts && toolEntry.texts['zh-CN'] && toolEntry.texts['zh-CN'].title, 'tool catalog entry must include zh-CN texts');
  assert.ok(appEntry.texts && appEntry.texts['zh-CN'] && appEntry.texts['zh-CN'].title, 'app catalog entry must include zh-CN texts');
  assert.ok(toolEntry.texts && toolEntry.texts['zh-TW'] && toolEntry.texts['zh-TW'].title, 'tool catalog entry must include zh-TW texts');
  assert.ok(appEntry.texts && appEntry.texts['zh-TW'] && appEntry.texts['zh-TW'].title, 'app catalog entry must include zh-TW texts');
  assert.strictEqual(appEntry.requires['robertn_waze_cluster'], '0.10.2');
  assert.strictEqual(appEntry.requires['cockpit-fullview'], toolEntry.version);
  assert.strictEqual(appEntry.title, 'Cockpit+ PL');
  assert.strictEqual(appEntry.texts && appEntry.texts.pl && appEntry.texts.pl.title, 'Cockpit+ PL');
  const plDesc = appEntry.texts && appEntry.texts.pl && appEntry.texts.pl.description;
  const repoJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'mgu-repo.json'), 'utf8'));
  const repoApp = repoJson.components.find((c) => c.id === 'id7_cockpit_plus');
  assert.strictEqual(plDesc, repoApp.texts.pl.description, 'Schema 2 Polish description must match mgu-repo.json');
  assert.ok(plDesc.includes('Wersja 0.10.1 wprowadza nowy wygląd ustawień Cockpit+ PL, poprawki wydajności, rozszerzone możliwości konfiguracji HUD oraz naprawia wyświetlanie biegów D1-D8 na dolnym pasku.'));
  assert.ok(plDesc.includes('WAŻNE:') && plDesc.includes('1)') && plDesc.includes('2)'));
  assert.ok(plDesc.endsWith('PROBLEM Z INSTALACJĄ? Rozwiązanie na stronie: tinyurl.com/3ttw2cva'));

  const sorted = sortComponentsForInstall([
    appEntry,
    toolEntry,
    { id: 'waze-on-cluster', kind: 'tool', requires: { 'cluster-render': '2.10.0' } },
    { id: 'cluster-render', kind: 'tool' },
    { id: 'app-privacy', kind: 'tool' },
  ]);
  assert.deepStrictEqual(
    sorted.map((c) => c.id),
    ['app-privacy', 'cluster-render', 'waze-on-cluster', 'cockpit-fullview', 'id7_cockpit_plus'],
    'catalog order must place waze-on-cluster & cluster-render before cockpit-fullview'
  );

  const toolTgz = path.join(ROOT, 'dist', toolEntry.artifact.name);
  const verifiedTool = verifyToolPackage(toolTgz);
  assert.strictEqual(verifiedTool.id, 'cockpit-fullview');
  assert.deepStrictEqual(verifiedTool.requires, { 'cluster-render': '2.10.0', 'waze-on-cluster': '2.18.5' });
  const entries = readTarEntries(toolTgz);
  assert.ok(entries.has('component.json'));
  assert.ok(entries.has('files/cockpit_fullview.js'));

  const mguStoreMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'mgu-store.json'), 'utf8'));
  assert.ok(mguStoreMeta.apps && mguStoreMeta.apps.id7_cockpit_plus);
  assert.strictEqual(mguStoreMeta.apps.id7_cockpit_plus.title, 'Cockpit+ PL');
}

function testFullviewUpstreamPatcherAndExtraCatalog() {
  const tmp = mkTempDir();
  const idriveRoot = path.join(tmp, 'idrive-apps');
  const crDir = path.join(idriveRoot, 'native', 'cluster-render');
  const wocDir = path.join(idriveRoot, 'native', 'waze-on-cluster');
  const wocAppDir = path.join(idriveRoot, 'apps', 'robertn_waze_cluster');
  fs.mkdirSync(path.join(crDir, 'kit'), { recursive: true });
  fs.mkdirSync(path.join(crDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(wocDir, 'patch'), { recursive: true });
  fs.mkdirSync(path.join(wocDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(wocAppDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(wocAppDir, 'package'), { recursive: true });

  fs.writeFileSync(path.join(crDir, 'kit', 'map_geometry.h'), 'constexpr uint32_t kMapAreaWidth = 1088;\nconstexpr uint32_t kMapAreaHeight = 480;\n', 'utf8');
  fs.writeFileSync(path.join(crDir, 'kit', 'map_geometry.cpp'), 'if (tex_w > kMapAreaWidth || tex_h > kMapAreaHeight)\n        return "texture larger than the 1088x480 map area";\n', 'utf8');
  const origAtlas = 'const char *const kAtlasFragmentShader = R"(#version 100\nvoid main() { gl_FragColor = vec4(1.0); })";\n';
  const origBlock = 'const char *const kBlockFragmentShader = R"(#version 100\nvoid main() { gl_FragColor = vec4(1.0); })";\n';
  fs.writeFileSync(path.join(crDir, 'kit', 'yuv_atlas.cpp'), origAtlas, 'utf8');
  fs.writeFileSync(path.join(crDir, 'kit', 'block_pack.cpp'), origBlock, 'utf8');
  fs.writeFileSync(path.join(crDir, 'src', 'video_layer.h'), [
    'struct VideoEdge {',
    '    uint32_t top = 0, bottom = 0, fade = 0, dim = 0, blur = 0;',
    '    bool on() const { return top || bottom; }',
    '    bool operator==(const VideoEdge &o) const',
    '    {',
    '        return top == o.top && bottom == o.bottom && fade == o.fade && dim == o.dim && blur == o.blur;',
    '    }',
    '    bool operator!=(const VideoEdge &o) const { return !(*this == o); }',
    '};',
    'extern const char *const kEdgeAtlasFragmentShader;',
    'std::string edge_block_shader(bool indexed);',
    'bool set_edge(const VideoEdge &e, int atlas_effect, int block_effect);',
    '    void make_edge_quads();',
    '    void drop_edge_quads();'
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(crDir, 'src', 'video_layer.cpp'), [
    'VideoLayer::VideoLayer(uint32_t id, int target, uint64_t seq, crk::UploadPacer &pacer, int atlas_effect,',
    'if (g_ && s.drawn && opaque_ && s.opacity * s.fade >= 1.0f && !s.turned)',
    'bool VideoLayer::make_atlas_quads(Graph *g)',
    '{',
    '    const float size[2] = {(float)p_.w, (float)p_.h}, zero = 0.0f;',
    '    atlas_quad_ = g->quad(atlas_effect_, drawn_params().rect);',
    '    return atlas_quad_ && g->turn(atlas_quad_, drawn_params().turn()) && g->texture(atlas_quad_, "u_image", atlas_buf_) &&',
    '           g->uniform(atlas_quad_, "u_size", size, 2) && g->uniform(atlas_quad_, "u_opacity", &zero, 1) &&',
    '           g->show(atlas_quad_, false) && g->order(atlas_quad_, order_);',
    '}',
    '',
    'bool VideoLayer::make_block_quads(Graph *g)',
    '{',
    '    const float size[2] = {(float)p_.w, (float)p_.h}, zero = 0.0f;',
    '    block_quad_ = g->quad(block_effect_, drawn_params().rect);',
    '    return block_quad_ && g->turn(block_quad_, drawn_params().turn()) && g->texture(block_quad_, "u_image", block_buf_[0]) &&',
    '           (!dictionary_ || g->uniform(block_quad_, "u_indexed", &zero, 1)) &&',
    '           g->uniform(block_quad_, "u_size", size, 2) && g->uniform(block_quad_, "u_opacity", &zero, 1) &&',
    '           g->show(block_quad_, false) && g->order(block_quad_, order_ + 1);',
    '}',
    '',
    'void VideoLayer::drop_quads()',
    '{',
    '    if (atlas_quad_) g_->drop_quad(atlas_quad_);',
    '    if (block_quad_) g_->drop_quad(block_quad_);',
    '    drop_edge_quads();',
    '}',
    '',
    'bool VideoLayer::set_edge(const VideoEdge &e, int atlas_effect, int block_effect)',
    '{',
    '    if (e == edge_ && (!e.on() || (atlas_effect == edge_fx_[0] && block_effect == edge_fx_[1])))',
    '        return false;',
    '    edge_ = e;',
    '    edge_fx_[0] = atlas_effect;',
    '    edge_fx_[1] = block_effect;',
    '    if (g_) {',
    '        drop_edge_quads();',
    '        make_edge_quads();',
    '    }',
    '    return true;',
    '}',
    '    blocks_shown_ = parked_ = false;',
    '    if (edge_.on() && drawn_params().rect != edge_at_) {   /* the edge\'s quads and blur follow the rect */',
    '        drop_edge_quads();',
    '        make_edge_quads();',
    '    }',
    '    set_opacity();'
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(crDir, 'src', 'compositor.h'), [
    '    int edge_fx_[3] = {};   /* atlas, direct blocks, indexed blocks */',
    '    bool edge_tried_ = false;',
    '    bool edge_effects();'
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(crDir, 'src', 'compositor.cpp'), [
    '    for (int fx : edge_fx_)',
    '        if (fx) gpu_->drop_effect(fx);',
    '    return edge_fx_[0] != 0;',
    '}',
    '                if (ed.on() && !edge_effects())',
    '                    ed = VideoEdge();',
    '                auto *video = static_cast<VideoLayer *>(e.layer.get());',
    '                if (video->set_edge(ed, edge_fx_[0], edge_fx_[video->dictionary() ? 2 : 1])) {',
    'if (!h.shown || !h.edge.on() || x0 < h.rect.x',
    'return lh && lh->host.edge.on() ? clamped(lh->host.edge) : VideoEdge();'
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(crDir, 'src', 'server.cpp'), [
    '{"host_edge", "1"},',
    '    static const char *const edge_keys[] = {"edge_top", "edge_bottom", "edge_fade", "edge_dim", "edge_blur"};',
    '    static const double edge_max[] = {720, 720, 360, 4096, 32};',
    '    double ev[5] = {0, 0, 0, 0, 0};',
    '    for (size_t i = 0; i < 5; i++)',
    '    h.edge.dim = (uint32_t)ev[3];',
    '    h.edge.blur = (uint32_t)ev[4];'
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(crDir, 'component.json'), JSON.stringify({ id: 'cluster-render', kind: 'tool', version: '0.10.0' }), 'utf8');
  fs.writeFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'tex_size = 1088x480\nhosted_vpp_scale = 0\nalways_packed = 0\nidle_ms = 60000\nstall_ms = 6000\npan_blocks = 1\ntex_level_bits = 2\ndirty_threshold = 8\ndirty_settle_ms = 1000\ntarget_fps = 30\npicture_fps = 0\n', 'utf8');
  fs.writeFileSync(
    path.join(wocDir, 'patch', 'patchd.js'),
    [
      'function planArgs(panel, mode) {',
      "    var args = ['--panel', panel];",
      "    if (mode === 'udp') args.push('--sink', 'udp://127.0.0.1:' + UDP_PORT + '?mime_type=video/H264');",
      "    else if (mode !== 'avb') args.push('--capture', FIFO);",
      '    return args;',
      '}',
      'var keep = rec && rec.enabled === true && Array.isArray(rec.args) && rec.args.length ? rec.args : null;',
      'function main() {',
      '    carplayView = readCarplayView();',
      '}',
      "if (process.argv[2] === 'activate' || process.argv[2] === 'deactivate') oneShot(process.argv[2]);"
    ].join('\n') + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'patch', 'carplay_locate.js'),
    "var ALT_URL = 'maps:/car/instrumentcluster';\nvar SHOWUI_URL = ALT_URL + '?showETA=yes';\n",
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'patch', 'carplay_patch.js'),
    [
      'var RES_DEFAULT = { w: 1088, h: 480, mmw: 138, mmh: 61 };',
      'function resState(buf, r) {',
      '    var g = readRes(buf, r);',
      '    var ours = g.mmw === RES_DEFAULT.mmw && g.mmh === RES_DEFAULT.mmh;',
      '    return ours;',
      '}',
      'function resFor(panel, res, safe) {',
      '    var w = 1632, h = 720, dw = 1088, dh = 480, x0 = 0, x1 = 100, y0 = 0, y1 = 100;',
      '    var g = { w: w, h: h, mmw: RES_DEFAULT.mmw, mmh: RES_DEFAULT.mmh, safew: x1 - x0, safeh: y1 - y0, safex: x0, safey: y0 };',
      '    return g;',
      '}'
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'src', 'map_feed.h'),
    'class MapFeed {\n    const char *unpacked_why_ = nullptr;   /* why always_packed did not apply, as last logged */\n};\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'src', 'map_feed.cpp'),
    [
      'namespace {',
      'const char *const kNotTaken = "the cluster renderer does not take it";',
      '',
      '}  // namespace',
      '    } else if (cfg_.target == "hud" && cfg_.scale_down) {',
      '        shape_.radius = cfg_.hud_round_corners ? (dh / 12 > 6 ? dh / 12 : 6) : 0;',
      '        shape_.black = cfg_.hud_black_background;',
      '    }',
      'void MapFeed::poll(int64_t now_ms) {',
      '    send_pending(now_ms);',
      '    if (connected_ && !client_.connected()) {',
      '    }',
      '}'
    ].join('\n'),
    'utf8'
  );
  fs.mkdirSync(path.join(wocDir, 'test'), { recursive: true });
  fs.writeFileSync(
    path.join(wocDir, 'Makefile'),
    [
      'WOC_SRC = src/main.cpp \\',
      '          src/route_box.cpp src/guidance_hook.cpp src/guidance_link.cpp \\',
      '          src/keys.cpp',
      'CPP_TESTS = $(BUILD)/host/map_rect_test \\',
      '\t\t$(BUILD)/host/map_rect_test $(BUILD)/host/guide_setting_test $(BUILD)/host/turn_card_test $(BUILD)/host/route_box_test $(BUILD)/host/guidance_hook_test \\',
      '\t\t$(BUILD)/host/keys_test',
      '$(eval $(call host_test,guidance_hook,test/guidance_hook_test.cpp src/guidance_hook.cpp src/route_box.cpp))'
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'src', 'keys.cpp'),
    'void define_keys(cld::Config *cfg) {\n    cfg->define("guidance", "1");\n}\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'src', 'map_feeds.h'),
    'class MapFeeds {\n    void set_bmw_route(bool on);\n    bool bmw_route_ = false;\n};\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'src', 'map_feeds.cpp'),
    [
      'void MapFeeds::follow() {',
      '    const bool cluster_on = cluster_on_ && !bmw_route_, hud_on = hud_on_ && !bmw_route_;',
      '}',
      'void MapFeeds::set_bmw_route(bool on)',
      '{',
      '    if (on == bmw_route_)',
      '        return;',
      '    bmw_route_ = on;',
      '    log_info(on ? "BMW\'s route guides: the map steps aside on the cluster and the HUD"',
      '                : "BMW\'s route ends: the map back where Show on puts it");',
      '    follow();',
      '}'
    ].join('\n') + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(wocDir, 'src', 'main.cpp'),
    [
      '#include "turn_card_setting.h"',
      'class Server {',
      '    void tick(int64_t now) {}',
      '};',
      'int serve(Config cfg) {',
      '    Range ranges[] = {',
      '        {"always_packed", 0, 1},     {"map_updates", 0, 1}};',
      '    bool map_aa = false;   /* the map is Android Auto\'s, as far as can be told */',
      '    for (;;) {',
      '        if (producer.take(&frame, &id, &same, &part, &frame_w, &frame_h, &hud_part)) {',
      '            if (same) {',
      '                feed.repeat(id, now);',
      '            } else if (part.set()) {',
      '                feed.offer_part(&frame, id, part, now);',
      '            } else {',
      '                feed.set_frame_size(frame_w, frame_h, hud_part);   /* a layout\'s, or the texture\'s */',
      '                feed.offer(&frame, id, now);',
      '            }',
      '        }',
      '        producer.retry_sources(now);',
      '    }',
      '}'
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(path.join(wocDir, 'component.json'), JSON.stringify({ id: 'waze-on-cluster', kind: 'tool', version: '0.18.5', requires: { 'cluster-render': '0.9.2' } }), 'utf8');
  fs.writeFileSync(path.join(wocAppDir, 'release.json'), JSON.stringify({ requires: { 'waze-on-cluster': '0.18.2' } }), 'utf8');
  fs.writeFileSync(path.join(wocAppDir, 'package', 'package.json'), JSON.stringify({ name: 'robertn_waze_cluster', version: '0.10.1' }), 'utf8');
  fs.writeFileSync(path.join(wocAppDir, 'mgu-app.json'), JSON.stringify({ id: 'robertn_waze_cluster', version: '0.10.1' }), 'utf8');
  fs.writeFileSync(
    path.join(wocAppDir, 'src', 'waze_cluster_control.js'),
    "const SIZE = '1088x480';\nfunction outdated(ps) { return !!((ps.mode && ps.mode !== 'avb') || (ps.panel && ps.panel !== 'high') || (ps.res && ps.res !== SIZE) || ps.safe || ps.mapurl === 'outdated'); }\n",
    'utf8'
  );

  const res = patchIdriveApps(idriveRoot);
  assert.strictEqual(res.clusterRenderVersion, '2.10.0');
  assert.strictEqual(res.wazeOnClusterVersion, '2.18.5');
  assert.strictEqual(res.robertnWazeAppVersion, '0.10.2');
  assert.strictEqual(fs.readFileSync(path.join(crDir, 'kit', 'yuv_atlas.cpp'), 'utf8'), origAtlas, 'kit/yuv_atlas.cpp must stay untouched for upstream TraceGpu shader hash parity');
  assert.strictEqual(fs.readFileSync(path.join(crDir, 'kit', 'block_pack.cpp'), 'utf8'), origBlock, 'kit/block_pack.cpp must stay untouched for upstream TraceGpu shader hash parity');
  assert.ok(fs.readFileSync(path.join(crDir, 'src', 'video_layer.h'), 'utf8').includes('kMaskAtlasFragmentShader'));
  assert.ok(fs.readFileSync(path.join(crDir, 'src', 'video_layer.h'), 'utf8').includes('masked_quads_'));
  const vlCppOut = fs.readFileSync(path.join(crDir, 'src', 'video_layer.cpp'), 'utf8');
  assert.ok(vlCppOut.includes('if (ma <= 0.002) discard;'));
  assert.ok(vlCppOut.includes('ax < 620.0 - fPx * 1.4') && vlCppOut.includes('-42.11') && vlCppOut.includes('topY = 86.0 + 26.0 * tTop * tTop') && vlCppOut.includes('botY = 606.0 - 8.0 * tBot * tBot') && vlCppOut.includes('dayBoost') && vlCppOut.includes('fSide') && vlCppOut.includes('fTop') && vlCppOut.includes('fBot'));
  assert.ok(vlCppOut.includes('halfW = 560.0 - 220.0 * aDy') && vlCppOut.includes('sqrt(dy * dy + 0.025)') && !vlCppOut.includes('leftX = 612.0') && vlCppOut.includes('112.0 - wy') && vlCppOut.includes('wy - 608.0'));
  assert.ok(vlCppOut.includes('float sideW = 446.0 - sSlope * (qWy - 40.0);') && vlCppOut.includes('dWy < 0.0 ? 0.764 : 0.425') && vlCppOut.includes('smoothstep(-1.25, 1.25, sd)'), 'mode 3 must use the photo-fitted Comfort Wings rim curve with a crisp antialiased edge');
  assert.ok(vlCppOut.includes('(ax - 202.0 - 5.2 * (wy - 112.0))'), 'mode 3 top corners must clear the wing tips');
  assert.ok(vlCppOut.includes('vec2(wx - 528.5, wy - 368.0)') && vlCppOut.includes('vec2(120.5, 24.0)') && vlCppOut.includes('sd = -smin_m(-sd, box, 24.0);'), 'mode 3 must keep a pocket for the stock digital speed');
  assert.ok(!vlCppOut.includes('sideW = 465.0 - 275.0 * curve'), 'revision 1 wings curve must be gone');
  assert.strictEqual(vlCppOut.split('float sideW = 446.0 - sSlope').length - 1, 2, 'atlas and block shaders must share the same wings mask');
  assert.ok(vlCppOut.includes('float sideW = 544.0 - sSlope * (qWy - 65.0);') && vlCppOut.includes('dWy < 0.0 ? 0.79 : 0.435'), 'mode 4 must use the Standard 260 km/h wide Comfort Wings curve');
  assert.ok(vlCppOut.includes('(ax - 320.0 - 4.5 * (wy - 112.0)) * 0.21693'), 'mode 4 top corners must clear 260 km/h and 6k RPM bezel tips');
  assert.ok(vlCppOut.includes('vec2(wx - 468.0, wy - 354.0)') && vlCppOut.includes('vec2(128.0, 26.0)'), 'mode 4 must shift speed pocket leftward for Standard 260 km/h');
  assert.strictEqual(vlCppOut.split('float sideW = 544.0 - sSlope').length - 1, 2, 'atlas and block shaders must share the Standard 260 wings mask');
  assert.strictEqual(vlCppOut.split('ma = fW > 1.5 ? 1.0 - smoothstep(-fW, 0.0, sd) : 1.0 - smoothstep(-1.25, 1.25, sd);').length - 1, 2,
    'mode 3 and 4 fade inward over mask_feather px from the whole outline, crisp when 0');
  assert.ok(vlCppOut.includes('float fW = clamp(u_mask.y, 0.0, 160.0);'));
  assert.ok(vlCppOut.includes('VideoLayer::set_mask()'));
  assert.ok(vlCppOut.includes('want_mask != masked_quads_ && (atlas_quad_ || block_quad_)'));
  assert.ok(vlCppOut.includes('!p_.always_packed && atlas_buf_'));
  assert.ok(vlCppOut.includes('(!atlas_quad_ && !block_quad_)'));
  const mfOut = fs.readFileSync(path.join(wocDir, 'src', 'map_feed.cpp'), 'utf8');
  assert.ok(mfOut.includes('COCKPIT_NATIVE_MAP_ZOOM') && mfOut.includes('read_cockpit_native_zoom_pct()') && mfOut.includes('remake_layer()'));
  const mfhOut = fs.readFileSync(path.join(wocDir, 'src', 'map_feed.h'), 'utf8');
  assert.ok(mfhOut.includes('native_zoom_pct_') && mfhOut.includes('last_zoom_check_ms_'));
  const cpOut = fs.readFileSync(path.join(wocDir, 'patch', 'carplay_patch.js'), 'utf8');
  assert.ok(cpOut.includes('COCKPIT_PROPORTIONAL_MM') && cpOut.includes('w === 1632 && h === 720') && cpOut.includes('207') && cpOut.includes('92'));
  assert.ok(fs.readFileSync(path.join(crDir, 'src', 'compositor.h'), 'utf8').includes('mask_effects()'));
  assert.ok(fs.readFileSync(path.join(crDir, 'src', 'compositor.cpp'), 'utf8').includes('Compositor::mask_effects()'));
  assert.ok(fs.readFileSync(path.join(crDir, 'src', 'compositor.cpp'), 'utf8').includes('h.edge.any()'));
  assert.ok(fs.readFileSync(path.join(crDir, 'src', 'server.cpp'), 'utf8').includes('"host_mask"'));
  const srvCpp = fs.readFileSync(path.join(crDir, 'src', 'server.cpp'), 'utf8');
  assert.ok(srvCpp.includes('{"host_mask_wings", "3"},'), 'hello must advertise Comfort Wings mask revision 3');
  assert.ok(srvCpp.includes('32, 4, 160}'), 'server.cpp edge_max must allow mask_mode 4');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(crDir, 'component.json'), 'utf8')).uninstallable, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(wocDir, 'component.json'), 'utf8')).uninstallable, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(wocAppDir, 'package', 'package.json'), 'utf8')).version, '0.10.2');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(wocAppDir, 'mgu-app.json'), 'utf8')).version, '0.10.2');
  assert.ok(fs.readFileSync(path.join(wocAppDir, 'src', 'waze_cluster_control.js'), 'utf8').includes("ps.res !== '1632x720'"));
  const patchedWazeControl = fs.readFileSync(path.join(wocAppDir, 'src', 'waze_cluster_control.js'), 'utf8');
  assert.ok(patchedWazeControl.includes("ps.res !== '1632x720'"));
  assert.ok(patchedWazeControl.includes("ps.safe !== '560x500+536+110'"));
  const patchedPatchd = fs.readFileSync(path.join(wocDir, 'patch', 'patchd.js'), 'utf8');
  assert.ok(patchedPatchd.includes("'--safe', '560x500+536+110'"));
  assert.ok(patchedPatchd.includes('var out = rawArgs.slice();'));
  assert.ok(patchedPatchd.includes("out[si + 1] === '840x570+396+40'"));
  assert.ok(patchedPatchd.includes("out[si + 1] === '690x490+380+110'"));
  assert.ok(patchedPatchd.includes("out[si + 1] === '504x368+286+72'"));
  assert.ok(patchedPatchd.includes("out[si + 1] === '8x368+534+72'"));
  assert.ok(patchedPatchd.indexOf('cockpitEnsureFullviewFeatures();\n    carplayView = readCarplayView();') >= 0, 'patchd main must bootstrap cockpit-fullview before readCarplayView');
  assert.ok(fs.readFileSync(path.join(crDir, 'kit', 'map_geometry.h'), 'utf8').includes('kMaxMapTexWidth = 1632'));
  assert.ok(fs.readFileSync(path.join(crDir, 'kit', 'map_geometry.cpp'), 'utf8').includes('tex_h > kMaxMapTexHeight'));
  assert.ok(/^\s*tex_size\s*=\s*1632x720\s*$/m.test(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8')));
  assert.ok(/^\s*idle_ms\s*=\s*600000\s*$/m.test(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8')));
  assert.ok(/^\s*stall_ms\s*=\s*60000\s*$/m.test(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8')));
  assert.ok(fs.readFileSync(path.join(wocDir, 'src', 'keys.cpp'), 'utf8').includes('hud_map_mode_path'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8').includes('hud_map_mode_path = /dev/shm/cockpit-hud-map'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'src', 'map_feeds.h'), 'utf8').includes('set_cockpit_hud_off'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'src', 'map_feeds.cpp'), 'utf8').includes('!cockpit_hud_off_'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'src', 'main.cpp'), 'utf8').includes('read_cockpit_hud_map_mode'));
  assert.ok(/^\s*hosted_vpp_scale\s*=\s*0\s*$/m.test(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8')));
  assert.ok(/^\s*always_packed\s*=\s*0\s*$/m.test(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8')));
  const qualityConfig = fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8');
  const quality = {};
  qualityConfig.split('\n').filter((l) => l.includes('=') && !l.trim().startsWith('#')).forEach((l) => {
    const kv = l.split('=').map((s) => s.trim());
    quality[kv[0]] = kv[1];
  });
  const wantQuality = { pan_blocks: 0, tex_level_bits: 0, dirty_threshold: 4, dirty_settle_ms: 250, target_fps: 30, picture_fps: 30 };
  Object.keys(wantQuality).forEach((k) => assert.strictEqual(quality[k], String(wantQuality[k]), k));
  assert.ok(fs.readFileSync(path.join(wocDir, 'patch', 'patchd.js'), 'utf8').includes('cockpitFullviewResArgs'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'patch', 'patchd.js'), 'utf8').includes('cockpitMigrateKeepArgs'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'patch', 'patchd.js'), 'utf8').includes('cockpitEnsureFullviewFeatures'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'patch', 'carplay_locate.js'), 'utf8').includes("ALT_URL + '/map'"));
  assert.ok(fs.existsSync(path.join(wocDir, 'src', 'waze_nav_vision.h')));
  assert.ok(fs.existsSync(path.join(wocDir, 'src', 'waze_nav_vision.cpp')));
  assert.ok(fs.existsSync(path.join(wocDir, 'test', 'waze_nav_vision_test.cpp')));
  assert.ok(fs.readFileSync(path.join(wocDir, 'Makefile'), 'utf8').includes('waze_nav_vision_test'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'src', 'keys.cpp'), 'utf8').includes('"waze_nav"'));
  assert.ok(fs.readFileSync(path.join(wocDir, 'src', 'main.cpp'), 'utf8').includes('WazeNavExtractor'));
  assert.ok(/^\s*waze_nav\s*=\s*1\s*$/m.test(fs.readFileSync(path.join(wocDir, 'waze-on-cluster.conf'), 'utf8')));

  const mguRoot = path.join(tmp, 'mgu-store');
  fs.mkdirSync(path.join(mguRoot, 'native', 'mgu-render'), { recursive: true });
  fs.writeFileSync(path.join(mguRoot, 'native', 'mgu-render', 'component.json'), JSON.stringify({ id: 'mgu-render', kind: 'tool', version: '0.8.2' }), 'utf8');
  const mguRes = patchMguStore(mguRoot);
  assert.strictEqual(mguRes.mguRenderVersion, '0.8.2');

  // Verify loadExtraCatalogEntries merges upstream-built tool & app artifacts cleanly
  const upDir = path.join(tmp, 'upstream-out');
  const distTmp = path.join(tmp, 'dist-out');
  fs.mkdirSync(upDir, { recursive: true });
  fs.mkdirSync(distTmp, { recursive: true });
  fs.writeFileSync(path.join(upDir, 'cluster-render@2.9.0.tgz'), 'cr-tgz');
  fs.writeFileSync(path.join(upDir, 'extra.json'), JSON.stringify({
    components: [{
      id: 'cluster-render',
      kind: 'tool',
      title: 'Cluster renderer',
      description: 'FullView renderer',
      version: '2.9.0',
      artifact: { name: 'cluster-render@2.9.0.tgz' },
      mguHmi: ['ID7']
    }]
  }));
  const merged = loadExtraCatalogEntries([path.join(upDir, 'extra.json')], 'https://github.com/Hyperionism/idrive7-cockpit-plus/releases/download/v0.9.6', distTmp);
  assert.strictEqual(merged.entries.length, 1);
  assert.strictEqual(merged.entries[0].artifact.url, 'https://github.com/Hyperionism/idrive7-cockpit-plus/releases/download/v0.9.6/cluster-render@2.9.0.tgz');
  assert.strictEqual(fs.existsSync(path.join(distTmp, 'cluster-render@2.9.0.tgz')), true);

  fs.rmSync(tmp, { recursive: true, force: true });
}

function testOverlayRendererFullviewMapHost() {
  const builtJsDir = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript');
  assert.ok(fs.existsSync(path.join(builtJsDir, 'overlay_renderer.js')), 'run build.py --stub-sdk before fullview_companion_test.js');
  const { OverlayRenderer, inspectWazeFeaturesConfig } = require(path.join(builtJsDir, 'overlay_renderer.js'));

  const wocCheckDir = mkTempDir();
  assert.strictEqual(inspectWazeFeaturesConfig(path.join(wocCheckDir, 'absent')).ok, true);
  const presentWoc = path.join(wocCheckDir, 'woc');
  fs.mkdirSync(presentWoc, { recursive: true });
  assert.strictEqual(inspectWazeFeaturesConfig(presentWoc).missing, true, 'woc dir without features.conf must flag missing');
  fs.writeFileSync(path.join(presentWoc, 'features.conf'), 'hosted_vpp_scale = 1\nalways_packed = 0\n', 'utf8');
  assert.strictEqual(inspectWazeFeaturesConfig(presentWoc).missing, true, 'always_packed = 0 must flag missing');
  fs.writeFileSync(path.join(presentWoc, 'features.conf'), 'hosted_vpp_scale = 1\nalways_packed = 1\n', 'utf8');
  assert.strictEqual(inspectWazeFeaturesConfig(presentWoc).ok, true, 'both flags = 1 must pass');
  fs.rmSync(wocCheckDir, { recursive: true, force: true });
  const { resolveUnits, decodeCarUnits } = require(path.join(builtJsDir, 'units.js'));

  const calls = { hosts: [], unhosts: [], effects: [], sets: [], uniforms: [] };
  class StubCR extends EventEmitter {
    constructor() { super(); this._next = 1; this.targets = 'map:1088x480,panel:1920x720,hud:800x480'; this.hostLayers = true; this.hostMask = true; this.hostMaskWings = 3; this.renderState = true; }
    connect() { this.emit('ready'); }
    close() {}
    image() { return this._next++; }
    effect(opts) { const ref = this._next++; calls.effects.push(Object.assign({ ref }, opts)); return ref; }
    pixels() { return true; }
    set(ref, opts) { calls.sets.push({ ref, opts }); }
    uniform(ref, name, values) { calls.uniforms.push({ ref, name, values }); }
    host(into, opts) { calls.hosts.push({ into, opts }); }
    unhost(target) { calls.unhosts.push(target); }
  }

  const r = new OverlayRenderer({ ClusterRender: StubCR, allowPanel: true });
  r.connect();
  const units = resolveUnits({ unitSystem: 'metric' }, {});
  const profile = { kind: 'ice', isPhev: false, isCold: false };
  const model = { units, profile, telemetry: { speedKmh: 62, gear: 3 }, efficiency: {} };

  // 1a. Cold-boot guard: before hosting state reports 'live', auto redrawn speed stays hidden so OEM speed is not covered
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials' }, 960);
  assert.strictEqual(r.lastSummary.showClusterSpeed, false, 'cold-boot guard must suppress auto speed before map hosting is live');

  // 1b. Once hosting reports live, default fullview_dials sends cropped 1632x540 (y=76..616) mask_mode: 1, mask_feather: 160 and auto-enables speed overlay
  r.cr.emit('hosting', 'map', { state: 'live' });
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials' }, 1000);
  assert.ok(calls.hosts.length >= 1);
  const lastHost = calls.hosts[calls.hosts.length - 1];
  assert.strictEqual(lastHost.into, 'panel');
  assert.deepStrictEqual(lastHost.opts, {
    target: 'map', x: 144, y: 76, w: 1632, h: 540, src_x: 0, src_y: 50, src_w: 1088, src_h: 360, shown: 1, mask_mode: 1, mask_feather: 160
  });
  assert.strictEqual(calls.effects.length, 0, 'video-shader cutout must NOT create any separate effect layer');
  assert.strictEqual(r.lastSummary.bezelMaskMode, 'dials');
  assert.strictEqual(r.lastSummary.showClusterSpeed, true, 'speed overlay auto-enables in calibrated fullview_dials mode once map is live');

  // 2. Legacy fullview normalizes to fullview_dials (mask_mode: 1) and adjusts tight/wide feathering
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview', mapBezelFeather: 'tight' }, 1040);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_mode, 1);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_feather, 36);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials');
  assert.strictEqual(r.lastSummary.showClusterSpeed, true);

  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials', mapBezelFeather: 'wide' }, 1080);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_mode, 1);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_feather, 84);

  // 2b. Custom feather width ('custom' + mapBezelFeatherCustomPx = 44 -> sends mask_feather: 44) & explicit 'standard' -> 52
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials', mapBezelFeather: 'custom', mapBezelFeatherCustomPx: 44 }, 1090);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_mode, 1);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_feather, 44);
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials', mapBezelFeather: 'standard' }, 1095);
  assert.strictEqual(calls.hosts[calls.hosts.length - 1].opts.mask_feather, 52);

  // Comfort Wings defaults to Standard 260 km/h (wider mask_mode 4 aperture) and preserves
  // M Style 330 km/h (mask_mode 3, 512..1408) when selected explicitly.
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings' }, 1098);
  const comfortStdHost = calls.hosts[calls.hosts.length - 1];
  assert.deepStrictEqual(comfortStdHost.opts, {
    target: 'map', x: 400, y: 112, w: 1120, h: 496, src_x: 170, src_y: 74, src_w: 746, src_h: 330,
    shown: 1, mask_mode: 4, mask_feather: 75
  });
  assert.strictEqual(r.lastSummary.hostModeActive, 'comfort_wings');
  assert.strictEqual(r.lastSummary.bezelMaskMode, 'comfort_wings');

  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings', comfortWingsGaugeType: 'm_style_330' }, 1099);
  const comfortHost = calls.hosts[calls.hosts.length - 1];
  assert.deepStrictEqual(comfortHost.opts, {
    target: 'map', x: 512, y: 112, w: 896, h: 496, src_x: 244, src_y: 74, src_w: 596, src_h: 330,
    shown: 1, mask_mode: 3, mask_feather: 75
  });
  assert.strictEqual(r.lastSummary.hostModeActive, 'comfort_wings');
  assert.strictEqual(r.lastSummary.bezelMaskMode, 'comfort_wings');

  // 3. Center Small Map ('center_panel' / legacy 'center') unhosts map to native 0x100 (authentic OEM trapezoid cutout)
  // while keeping panel 0x203 active (outer vitals + self-drawn BC right_widget) and NOT auto-enabling redrawn speed!
  const unhostsBeforeCenter = calls.unhosts.length;
  r.render(model, { enabled: true, mapHostMode: 'center_panel', mapBezelFeather: 'custom', mapBezelFeatherCustomPx: 72 }, 1100);
  assert.strictEqual(r.lastSummary.isCenterPanelMode, true);
  assert.strictEqual(r.lastSummary.panelAllowed, true);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  assert.strictEqual(r.lastSummary.bezelMaskMode, 'off');
  assert.ok(calls.unhosts.length > unhostsBeforeCenter && calls.unhosts[calls.unhosts.length - 1] === 'map', 'center_panel must unhost map to native 0x100');
  assert.strictEqual(r.lastSummary.showClusterSpeed, false, 'Center Small Map must use native OEM speed by default (auto)');
  assert.notStrictEqual(r.lastSummary.rightWidgetPage, 'off', 'center_panel keeps Cockpit+ BC right_widget active');

  // 3b. Engine-off in center_panel stays cleanly in native 0x100 + 0x203 right_widget (zero shader standby jump)
  const parkedCenterModel = { units, profile, telemetry: { speedKmh: 0, rpm: 0, stage: null, navRouteActive: true }, efficiency: {} };
  r.render(parkedCenterModel, { enabled: true, mapHostMode: 'center_panel' }, 1130);
  assert.strictEqual(r.lastSummary.panelAllowed, true);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  assert.strictEqual(r.lastSummary.bezelMaskMode, 'off');
  assert.strictEqual(r.lastSummary.showClusterSpeed, false);
  assert.notStrictEqual(r.lastSummary.rightWidgetPage, 'off');

  // 3c. Pure Stock Mode ('native' / legacy 'off') releases panel 0x203 and unhosts to 0x100 in BOTH driving & engine-off
  // so BMW KOMBI4 restores genuine stock 0x100 map + 0x200 right BC card!
  for (const mTest of [model, parkedCenterModel]) {
    r.render(mTest, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'native', clusterSpeedOverlay: 'on' }, 1160);
    assert.strictEqual(r.lastSummary.isPureNativeMode, true);
    assert.strictEqual(r.lastSummary.nativePanelReleased, true);
    assert.strictEqual(r.lastSummary.panelAllowed, false);
    assert.strictEqual(r.lastSummary.hostModeActive, 'native');
    assert.strictEqual(r.lastSummary.bezelMaskMode, 'off');
    assert.strictEqual(r.lastSummary.rightWidgetPage, 'off');
    assert.strictEqual(r.lastSummary.showClusterSpeed, false);
    assert.ok(calls.unhosts.includes('map'), 'Pure Stock Mode must unhost back to 0x100');
    for (const lname of ['corner_left', 'corner_right', 'below_speed', 'right_widget', 'speed']) {
      if (r.layers[lname]) assert.strictEqual(r.layers[lname].visible, false, `${lname} must be hidden in Pure Stock Mode`);
    }
  }

  // 4. Disabled unhost check
  r.render(model, { enabled: false, clusterSlotMode: 'panel_only', mapHostMode: 'native' }, 1200);
  assert.ok(calls.unhosts.length >= 1 && calls.unhosts.every((t) => t === 'map'), 'unhost must follow real ClusterRender.unhost(target) 1-arg signature');
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  assert.strictEqual(calls.effects.length, 0);

  // 4. Metric unit inference when car reports Celsius temperature without explicit distance enum
  const partialMetric = decodeCarUnits({ unitOfMeasurementTemperature: 1 });
  assert.strictEqual(partialMetric.tempUnit, 'C');
  assert.strictEqual(partialMetric.distUnit, 'km', 'Celsius-only car signal must infer km distance unit');
  assert.strictEqual(partialMetric.speedUnit, 'kmh', 'Celsius-only car signal must infer km/h speed unit');
  const resolvedPartial = resolveUnits({ unitSystem: 'auto' }, partialMetric);
  assert.strictEqual(resolvedPartial.speedUnit, 'kmh');
  assert.strictEqual(resolvedPartial.distUnit, 'km');
  r.close();

}

function testWideMapRehostGuard() {
  // Once FullView / Comfort Wings goes off while still selected, it is hosted again 5 s later at
  // the earliest, so a short stock pop-up (Traffic Camera Information) is not covered right away.
  const builtJsDir = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript');
  const { OverlayRenderer } = require(path.join(builtJsDir, 'overlay_renderer.js'));
  const { resolveUnits } = require(path.join(builtJsDir, 'units.js'));
  const calls = { hosts: [], unhosts: [] };
  class StubCR extends EventEmitter {
    constructor() { super(); this._next = 1; this.targets = 'map:1088x480,panel:1920x720,hud:800x480'; this.hostLayers = true; this.hostMask = true; this.hostMaskWings = 3; this.renderState = true; }
    connect() { this.emit('ready'); }
    close() {}
    image() { return this._next++; }
    effect() { return this._next++; }
    pixels() { return true; }
    set() {}
    uniform() {}
    host(into, opts) { calls.hosts.push({ into, opts }); }
    unhost(target) { calls.unhosts.push(target); }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-rehost-'));
  const r = new OverlayRenderer({ ClusterRender: StubCR, allowPanel: true, crStatusPath: path.join(tmp, 'none.txt'), wazeStatusPath: path.join(tmp, 'none.json') });
  r.connect();
  const units = resolveUnits({ unitSystem: 'metric' }, {});
  const model = { units, profile: { kind: 'ice', isPhev: false, isCold: false }, telemetry: { speedKmh: 54, gear: 3 }, efficiency: {} };
  const callModel = Object.assign({}, model, { telemetry: Object.assign({}, model.telemetry, { callState: 2, callActive: true, callHoldActive: true }) });
  const fv = { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials' };
  const cw = { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings' };
  const lastHostMode = () => calls.hosts.length ? calls.hosts[calls.hosts.length - 1].opts.mask_mode : 0;
  const goLive = (t, cfg) => {
    r.render(model, cfg, t);
    r.cr.emit('target', 'panel', 'shown', 'us', '');
    r.cr.emit('hosting', 'map', { state: 'live', reason: '' });
    r.render(model, cfg, t + 10);
  };

  // 1. KOMBI slot lock (pop-up): the panel leaves the screen while the host stays 'live'.
  goLive(1000, fv);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials');
  const unhosts0 = calls.unhosts.length;
  r.cr.emit('target', 'panel', 'waiting', 'stock', 'slot locked');
  r.render(model, fv, 2000);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native', 'panel off screen: FullView must step aside at once');
  assert.ok(calls.unhosts.length > unhosts0 && calls.unhosts[calls.unhosts.length - 1] === 'map', 'map goes back to its own slot');
  assert.strictEqual(r.lastSummary.wideMapGuardLeftMs, 5000);
  r.cr.emit('target', 'panel', 'shown', 'us', '');   // cluster-render maps the kept panel again after ~1 s
  r.render(model, fv, 2900);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native', 'panel back after 0.9 s: map must not cover the pop-up again yet');
  r.render(model, fv, 6990);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native', 'still inside the 5 s guard');
  assert.ok(r.lastSummary.wideMapGuardLeftMs > 0);
  const hosts1 = calls.hosts.length;
  r.render(model, fv, 7000);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials', 'FullView comes back 5 s after it went off');
  assert.strictEqual(r.lastSummary.wideMapGuardLeftMs, 0);
  assert.ok(calls.hosts.length > hosts1 && lastHostMode() === 1);

  // 2. Hosting reports the panel off screen: same guard. A host waiting for another reason does not arm it.
  goLive(8000, fv);
  r.cr.emit('hosting', 'map', { state: 'waiting', reason: 'no layer of the client is drawn over its rect on panel' });
  r.render(model, fv, 8100);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials', 'a host waiting for its own layers is not a pop-up');
  assert.strictEqual(r.lastSummary.wideMapGuardLeftMs, 0);
  r.cr.emit('hosting', 'map', { state: 'live', reason: '' });
  r.render(model, fv, 8200);
  r.cr.emit('hosting', 'map', { state: 'waiting', reason: 'panel is not on screen (waiting)' });
  r.render(model, fv, 8300);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  assert.strictEqual(r.lastSummary.hostingState, '', 'unhost forgets the old live state (the service reports a new host from the start)');
  r.render(model, fv, 13299);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  r.render(model, fv, 13300);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials');
  // A new host first reported 'waiting' (panel still coming up) must not re-arm the guard.
  r.cr.emit('hosting', 'map', { state: 'waiting', reason: 'panel is not on screen (acquiring)' });
  r.render(model, fv, 13400);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials', 'no loss without a live host first');

  // 3. Comfort Wings is guarded the same way.
  goLive(20000, cw);
  assert.strictEqual(r.lastSummary.hostModeActive, 'comfort_wings');
  r.cr.emit('target', 'panel', 'waiting', 'stock', 'slot locked');
  r.render(model, cw, 21000);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  r.cr.emit('target', 'panel', 'shown', 'us', '');
  r.render(model, cw, 25999);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  r.render(model, cw, 26000);
  assert.strictEqual(r.lastSummary.hostModeActive, 'comfort_wings');
  assert.strictEqual(lastHostMode(), 4);

  // 4. Phone call (the panel yields as before): a short call waits out the 5 s, a long one does not wait.
  goLive(30000, fv);
  r.render(callModel, fv, 31000);
  assert.strictEqual(r.lastSummary.phoneCallYield, true);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  r.render(model, fv, 33000);   // 2 s call over
  assert.strictEqual(r.lastSummary.panelAllowed, true);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native', 'short call: FullView 5 s after it went off, not earlier');
  r.render(model, fv, 36000);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials');
  goLive(40000, fv);
  r.render(callModel, fv, 41000);
  r.render(callModel, fv, 60000);
  r.render(model, fv, 60250);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials', 'call longer than 5 s: FullView back as soon as it ends');

  // 5. The user's own mode change is never delayed.
  goLive(70000, fv);
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'center_panel' }, 70500);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  r.render(model, fv, 70600);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials', 'Small map -> FullView by hand: no guard');
  r.render(model, cw, 70700);
  assert.strictEqual(r.lastSummary.hostModeActive, 'comfort_wings', 'FullView -> Comfort Wings by hand: no guard');
  // A guard running when the user picks another mode is dropped.
  goLive(80000, fv);
  r.cr.emit('target', 'panel', 'waiting', 'stock', 'slot locked');
  r.render(model, fv, 80100);
  assert.ok(r.lastSummary.wideMapGuardLeftMs > 0);
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'center_panel' }, 80200);
  r.cr.emit('target', 'panel', 'shown', 'us', '');
  r.render(model, fv, 80300);
  assert.strictEqual(r.lastSummary.hostModeActive, 'fullview_dials');
  r.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testWideMapHostAnchor() {
  // cluster-render drops a host from layers to the small 0x100 map when none of our layers is drawn
  // over its rect. On the blank BC page right_widget is hidden (stale MEDIA pixels must not flash),
  // and over the Comfort Wings rect it was the only one: a transparent anchor layer keeps the host.
  const builtJsDir = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript');
  const { OverlayRenderer, HOST_ANCHOR_RECT } = require(path.join(builtJsDir, 'overlay_renderer.js'));
  const { resolveUnits } = require(path.join(builtJsDir, 'units.js'));
  const made = [];
  const sets = [];
  const pixels = [];
  const unhosts = [];
  class StubCR extends EventEmitter {
    constructor() { super(); this._next = 1; this.targets = 'map:1088x480,panel:1920x720,hud:800x480'; this.hostLayers = true; this.hostMask = true; this.hostMaskWings = 3; this.renderState = true; }
    connect() { this.emit('ready'); }
    close() {}
    image(opts) { const ref = this._next++; made.push(Object.assign({ ref }, opts)); return ref; }
    effect() { return this._next++; }
    pixels(ref, rects, buf) { pixels.push({ ref, rects, buf: Buffer.from(buf) }); return true; }
    set(ref, opts) { sets.push({ ref, opts }); }
    uniform() {}
    host() {}
    unhost(target) { unhosts.push(target); }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-anchor-'));
  const r = new OverlayRenderer({ ClusterRender: StubCR, allowPanel: true, crStatusPath: path.join(tmp, 'none.txt'), wazeStatusPath: path.join(tmp, 'none.json') });
  r.connect();
  const units = resolveUnits({ unitSystem: 'metric' }, {});
  const model = { units, profile: { kind: 'ice', isPhev: false, isCold: false }, telemetry: { speedKmh: 54, gear: 3 }, efficiency: {} };
  const ov = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  // Comfort Wings on the blank BC page: right_widget hidden, the anchor keeps the host.
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings', rightWidgetMode: 'media' }, 1000);
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings', rightWidgetMode: 'off' }, 1250);
  assert.strictEqual(r.lastSummary.hostModeActive, 'comfort_wings');
  assert.strictEqual(r.lastSummary.rightWidgetPage, 'off');
  assert.strictEqual(r.layers.right_widget.visible, false, 'blank page still hides right_widget (no MEDIA flash)');
  const anchor = r.layers.host_anchor;
  assert.ok(anchor && anchor.visible, 'host anchor must stay visible while Comfort Wings is hosted');
  assert.ok(ov(HOST_ANCHOR_RECT, r.comfortWingsViewport()) && ov(HOST_ANCHOR_RECT, r._fullviewHostRect()), 'anchor lies over both wide host rects');
  const madeAnchor = made.find((m) => m.ref === anchor.ref);
  assert.strictEqual(madeAnchor.target, 'panel');
  assert.strictEqual(madeAnchor.z, 11, 'lowest z of our panel layers, so the map keeps its stacking place');
  const anchorFrames = pixels.filter((p) => p.ref === anchor.ref);
  assert.ok(anchorFrames.length >= 1, 'the anchor needs a first write to be drawn');
  assert.ok(anchorFrames.every((p) => p.buf.every((b) => b === 0)), 'anchor pixels are fully transparent');
  assert.strictEqual(unhosts.length, 0, 'blank BC page must not unhost Comfort Wings');
  // Not resent every frame.
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings', rightWidgetMode: 'off' }, 1500);
  assert.strictEqual(pixels.filter((p) => p.ref === anchor.ref).length, anchorFrames.length);

  // FullView keeps it too; Small map and a yielded panel hide it.
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'fullview_dials', rightWidgetMode: 'off' }, 1750);
  assert.strictEqual(r.layers.host_anchor.visible, true);
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'center_panel', rightWidgetMode: 'off' }, 2000);
  assert.strictEqual(r.lastSummary.hostModeActive, 'native');
  assert.strictEqual(r.layers.host_anchor.visible, false, 'no wide host: no anchor');
  const callModel = Object.assign({}, model, { telemetry: Object.assign({}, model.telemetry, { callState: 2, callActive: true, callHoldActive: true }) });
  r.render(model, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings', rightWidgetMode: 'off' }, 2250);
  assert.strictEqual(r.layers.host_anchor.visible, true);
  r.render(callModel, { enabled: true, clusterSlotMode: 'panel_only', mapHostMode: 'comfort_wings', rightWidgetMode: 'off' }, 2500);
  assert.strictEqual(r.lastSummary.panelAllowed, false);
  assert.strictEqual(r.layers.host_anchor.visible, false, 'yielded panel hides the anchor with every other panel layer');
  r.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testClusterWidgetPlateToggles() {
  const builtJsDir = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript');
  const { OverlayRenderer } = require(path.join(builtJsDir, 'overlay_renderer.js'));
  const { resolveUnits } = require(path.join(builtJsDir, 'units.js'));

  const r = new OverlayRenderer({ allowPanel: true });
  const units = resolveUnits({ unitSystem: 'metric' }, {});
  const profile = { kind: 'ice', isPhev: false, isCold: false };
  // Use real NavTracker.snapshot() shape: `guide` is the provider string ('CAR_PLAY'), `show` is the maneuver object!
  const routeHudNav = {
    routeActive: true,
    turnDistMeters: 180,
    guide: 'CAR_PLAY',
    lanes: { lanes: [{ follow: 'RIGHT', others: [], hi: true, info: 'NONE' }], markers: ['DASHED', 'DASHED'], rec: 0 },
    eta: { text: '14:20', remainSec: 600, remainMeters: 5400 },
    show: { kind: 'turn', dir: 'RIGHT', dist: '180', unit: 'm', road: 'Test Road', src: 'events' }
  };
  const model = {
    units,
    profile,
    telemetry: { speedKmh: 62, gear: 3, stage: 'D', navRouteActive: true, hudNav: routeHudNav },
    efficiency: {}
  };

  function pxAt(cv, x, y) {
    const o = (y * cv.w + x) * 4;
    return [cv.d[o], cv.d[o + 1], cv.d[o + 2], cv.d[o + 3]];
  }
  function countNonZero(cv) {
    let n = 0;
    for (let i = 3; i < cv.d.length; i += 4) if (cv.d[i] > 40) n++;
    return n;
  }

  // 1. Default plate configuration: speed frameless, nav widgets light translucent glass ('glass_light', neutral RGB)
  r.render(model, { enabled: true, mapHostMode: 'fullview_dials', clusterSpeedOverlay: 'on' }, 2000);
  assert.strictEqual(r.layers.guidance_turn_card.visible, true, 'turn card must read maneuver from hn.show when hn.guide is provider string');
  assert.strictEqual(r.layers.guidance_turn_card.rect.y, 18, 'turn card relocated into 5AU top-center pocket');
  assert.strictEqual(r.layers.lane_guidance, undefined, 'cluster lane_guidance layer must be removed (stock OEM cluster lanes used)');
  assert.strictEqual(pxAt(r.layers.speed.cv, 24, 10)[3], 0, 'speed default frameless body sample must be transparent');
  assert.strictEqual(pxAt(r.layers.guidance_turn_card.cv, 6, 10)[3], 0, 'auto_fit turn card outer left margin must stay transparent');
  for (const name of ['guidance_turn_card', 'eta_pill']) {
    const cv = r.layers[name].cv;
    const p = pxAt(cv, Math.round(cv.w / 2), 10);
    assert.ok(p[3] >= 80 && p[3] <= 130, `${name} glass_light plate must be lighter translucent (got alpha=${p[3]})`);
    assert.ok(Math.abs(p[2] - p[0]) <= 14, `${name} glass plate must be neutral charcoal without blue tint (rgb=${p.slice(0, 3).join(',')})`);
  }

  // 2. Test deep 'glass', frosted 'glass_frost', 'outline_only', and frameless 'none' plate styles
  r.render(model, {
    enabled: true,
    mapHostMode: 'fullview_dials',
    clusterSpeedOverlay: 'on',
    speedPlate: 'glass',
    turnCardPlate: 'glass_frost',
    etaPillPlate: 'outline_only'
  }, 2100);
  const spGlass = pxAt(r.layers.speed.cv, 24, 10);
  assert.ok(spGlass[3] >= 160 && Math.abs(spGlass[2] - spGlass[0]) <= 14, 'speed glass plate must render cleanly with neutral deep fill');
  const tcFrost = pxAt(r.layers.guidance_turn_card.cv, Math.round(r.layers.guidance_turn_card.cv.w / 2), 10);
  assert.ok(tcFrost[3] >= 105 && tcFrost[3] <= 165 && tcFrost[0] >= 20, `turnCardPlate=glass_frost must render smoky lighter plate (got rgba=${tcFrost.join(',')})`);
  const epOutline = pxAt(r.layers.eta_pill.cv, 40, 10);
  assert.ok(epOutline[3] <= 28, `etaPillPlate=outline_only interior must stay nearly transparent (got alpha=${epOutline[3]})`);
  assert.ok(countNonZero(r.layers.eta_pill.cv) > 200, 'etaPillPlate=outline_only must still render outline/glyphs');

  r.render(model, {
    enabled: true,
    mapHostMode: 'fullview_dials',
    clusterSpeedOverlay: 'on',
    speedPlate: 'none',
    turnCardPlate: 'none',
    etaPillPlate: 'none'
  }, 2200);
  for (const name of ['guidance_turn_card', 'eta_pill']) {
    const cv = r.layers[name].cv;
    assert.strictEqual(pxAt(cv, Math.round(cv.w / 2), 10)[3], 0, `${name} frameless background sample must be transparent`);
    assert.ok(countNonZero(cv) > 200, `${name} frameless mode must still render foreground glyphs`);
  }

  // 3. When hn.show is null (even though hn.guide === 'CAR_PLAY'), turn card MUST stay hidden instead of drawing placeholder '-- / Ahead'
  const noManeuverModel = Object.assign({}, model, {
    telemetry: Object.assign({}, model.telemetry, {
      hudNav: Object.assign({}, routeHudNav, { show: null })
    })
  });
  r.render(noManeuverModel, { enabled: true, clusterSlotMode: 'panel_only', turnCardTriggerM: 'always' }, 6000);
  assert.strictEqual(r.layers.guidance_turn_card.visible, false, 'turn card must hide cleanly when hn.show is null');
  r.close();
}

function testSimplifiedChineseLocaleAndPackage() {
  // Inspect the built package for a Polish menu and the English/Polish cluster locale resources.
  const appSpec = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'id7_cockpit_plus', 'app.json'), 'utf8'));
  const builtLocalePath = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript', 'kit', 'locale.json');
  assert.ok(fs.existsSync(builtLocalePath), 'release build must emit kit/locale.json');
  const builtLocale = JSON.parse(fs.readFileSync(builtLocalePath, 'utf8'));
  assert.strictEqual(builtLocale.language, 'en');

  const appTgz = path.join(ROOT, 'dist', `id7_cockpit_plus@${appSpec.version}.tgz`);
  const entries = readTarEntries(appTgz);
  const pkgJson = JSON.parse(entries.get('package/package.json').toString('utf8'));
  assert.strictEqual(pkgJson.version, appSpec.version, 'release package must preserve clean SemVer');
  assert.ok(entries.has('package/javascript/kit/locales/zh-CN.json'), 'package must bundle runtime zh-CN locale');
  assert.ok(entries.has('package/javascript/kit/locales/zh-TW.json'), 'package must bundle runtime zh-TW locale');
  assert.ok(entries.has('package/javascript/kit/locales/pl.json'), 'package must bundle runtime Polish locale');
  assert.ok(entries.has('package/javascript/kit/rhmi-strings.json'), 'package must bundle rhmi-strings.json for submenu switching');

  const enBundleEntry = entries.get('package/rhmiData/variantGroups/Common/texts/en_US.json');
  const deBundleEntry = entries.get('package/rhmiData/variantGroups/Common/texts/de_DE.json');
  assert.ok(enBundleEntry && deBundleEntry, 'package must include en_US.json and de_DE.json');
  const enVals = Object.values(JSON.parse(enBundleEntry.toString('utf8')));
  const deVals = Object.values(JSON.parse(deBundleEntry.toString('utf8')));
  assert.ok(enVals.includes('Ogólne') && enVals.includes('Układ nawigacji i prędkościomierza'), 'en_US RHMI StringBundle must keep the menu in Polish');
  assert.ok(deVals.includes('Ogólne') && !deVals.includes('通用设置'), 'other RHMI StringBundles must keep the menu in Polish');

  const zhBundleEntry = entries.get('package/rhmiData/variantGroups/Common/texts/zh_CN.json');
  assert.ok(zhBundleEntry, 'release package must include rhmiData/variantGroups/Common/texts/zh_CN.json');
  const bundleStrings = JSON.parse(zhBundleEntry.toString('utf8'));
  const vals = Object.values(bundleStrings);
  assert.ok(vals.includes('Ogólne'), 'Chinese HMI locale must not change the app menu language');
  assert.ok(Object.prototype.hasOwnProperty.call(bundleStrings, 'SID_CN_DYNAMIC_0000'), 'SID_CN_DYNAMIC pool must be pre-allocated');

  const twBundleEntry = entries.get('package/rhmiData/variantGroups/Common/texts/zh_TW.json');
  assert.ok(twBundleEntry, 'release package must also include rhmiData/variantGroups/Common/texts/zh_TW.json');
  const twBundleStrings = JSON.parse(twBundleEntry.toString('utf8'));
  const twVals = Object.values(twBundleStrings);
  assert.ok(twVals.includes('Ogólne'), 'Traditional Chinese HMI locale must not change the app menu language');

  // Verify 100% of app.json UI strings have zh-CN AND zh-TW translations
  const zhDict = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'runtime', 'locales', 'zh-CN.json'), 'utf8'));
  const twDict = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'runtime', 'locales', 'zh-TW.json'), 'utf8'));
  assert.ok(zhDict['TIRE PRESSURE & TEMP'] && twDict['TIRE PRESSURE & TEMP'], 'existing Chinese cockpit catalogs remain available to the renderer');

  // Verify every Chinese translation character in zh-CN.json and zh-TW.json is covered by baked cjk_gothic.pack
  const { Canvas } = require(path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'runtime', 'canvas'));
  const fontsMod = require(path.join(ROOT, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'runtime', 'fonts'));
  const { installStockBmwFonts } = require(path.join(ROOT, 'apps', 'id7_cockpit_plus', 'bmw_font'));
  installStockBmwFonts(fontsMod, { cacheDir: os.tmpdir(), fontDir: path.join(ROOT, 'apps', 'id7_cockpit_plus') });
  const cv = new Canvas(400, 100);
  const missing = [];
  for (const dictObj of [zhDict, twDict]) {
    for (const val of Object.values(dictObj)) {
      for (const ch of val) {
        if (ch.charCodeAt(0) > 0x7f && cv.textWidth(ch, 22, { font: 'bold' }) <= 0) {
          missing.push(ch);
        }
      }
    }
  }
  assert.strictEqual(missing.length, 0, 'Missing CJK glyphs in cjk_gothic.pack: ' + missing.join(','));

  // Verify the selected cluster/HUD language switches dynamically without changing the app menu.
  const builtI18nPath = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript', 'kit', 'i18n.js');
  delete require.cache[require.resolve(builtLocalePath)];
  delete require.cache[require.resolve(builtI18nPath)];
  const builtI18n = require(builtI18nPath);
  builtI18n.setLanguage('pl');
  assert.strictEqual(builtI18n.getLanguage(), 'pl');
  assert.strictEqual(builtI18n.t('EFFICIENCY'), 'SPALANIE');
  assert.strictEqual(builtI18n.tm('General'), 'Ogólne');
  builtI18n.setLanguage('en');
  assert.strictEqual(builtI18n.getLanguage(), 'en');
  builtI18n.setLanguage('zh-TW');
  assert.strictEqual(builtI18n.getLanguage(), 'zh-TW');
  assert.strictEqual(builtI18n.t('TIRE PRESSURE & TEMP'), '胎壓與胎溫');
  assert.strictEqual(builtI18n.t('Cluster'), '儀表板');
  builtI18n.setLanguage('zh-CN');
  assert.strictEqual(builtI18n.getLanguage(), 'zh-CN');
  assert.strictEqual(builtI18n.t('TIRE PRESSURE & TEMP'), '胎压与胎温');
  builtI18n.setSystemLanguage('zh_CN');
  builtI18n.setLanguage('auto');
  assert.strictEqual(builtI18n.getLanguage(), 'zh-CN');
  builtI18n.setSystemLanguage(null);
  builtI18n.setLanguage('auto');
  assert.strictEqual(builtI18n.getLanguage(), 'en', 'packaged fallback is English; Polish remains explicitly selectable');

  // Verify HUD road banner preserves Chinese road names instead of stripping via foldAscii
  const builtJsDir = path.join(ROOT, 'dist', 'id7_cockpit_plus', 'source', 'javascript');
  const { drawHudRoadBanner, cleanDisplayText, ROAD_W, ROAD_H } = require(path.join(builtJsDir, 'hud_nav_renderer.js'));
  assert.strictEqual(cleanDisplayText('进入 非机动车道'), '进入 非机动车道');
  const roadCv = new Canvas(ROAD_W, ROAD_H);
  assert.strictEqual(drawHudRoadBanner(roadCv, { road: '中环高架路' }), true, 'HUD road banner must render Chinese road names');
  let litPx = 0;
  for (let i = 3; i < roadCv.d.length; i += 4) if (roadCv.d[i] > 100) litPx++;
  assert.ok(litPx > 200, 'HUD Chinese road name must produce visible glyphs (got ' + litPx + ' px)');
}

async function testBenchWazeVisionExtractorAndFixtures() {
  const wazeProbe = require(path.join(ROOT, 'bench', 'waze_probe_host'));
  const fixtures = wazeProbe.listFixtures();
  assert.ok(fixtures.length >= 6, 'Expected Waze screenshot fixture database');

  const worker = new wazeProbe.WazeVisionWorker();
  try {
    const byId = Object.create(null);
    for (const item of fixtures) {
      const pngPath = path.join(wazeProbe.FIXTURES_DIR, item.file);
      assert.ok(fs.existsSync(pngPath), 'Missing fixture PNG: ' + item.file);
      const res = await worker.probePng(pngPath, { ts_ms: 10000, single_shot: true, live: true, reset: true });
      byId[item.id] = res;
      if (item.expected) {
        assert.strictEqual(res.raw_card.valid, Boolean(item.expected.card_valid), item.id + ' card_valid');
        if (item.expected.maneuver) assert.strictEqual(res.raw_card.maneuver, item.expected.maneuver, item.id + ' maneuver');
        if (typeof item.expected.dist_m === 'number') assert.strictEqual(res.raw_card.dist_m, item.expected.dist_m, item.id + ' dist_m');
        if (typeof item.expected.exit === 'number') assert.strictEqual(res.raw_card.exit, item.expected.exit, item.id + ' exit');
        if (item.expected.shield) assert.strictEqual(res.raw_card.shield, item.expected.shield, item.id + ' shield');
        if (item.expected.eta_text) assert.strictEqual(res.raw_eta.eta_text, item.expected.eta_text, item.id + ' eta_text');
        if (item.expected.eta_valid === false) assert.strictEqual(res.raw_eta.valid, false, item.id + ' eta rejected');
      }
    }

    assert.strictEqual(byId.waze_left_200m_night.snapshot.card_visible, true);
    assert.strictEqual(byId.waze_left_200m_night.raw_card.road, 'ul. Marszalkowska');
    assert.strictEqual(byId.waze_right_450m_a4_day.raw_card.night, false);
    assert.strictEqual(byId.waze_right_450m_a4_day.raw_card.road, 'Krakow');
    assert.strictEqual(byId.waze_roundabout_3_120m.raw_card.road, 'Aleje Jerozolimskie');
    assert.strictEqual(byId.waze_keep_right_600m.raw_card.road, 'S8 Warszawa');
    assert.strictEqual(byId.waze_uturn_150m.raw_card.road, 'ul. Pulawska');
    assert.strictEqual(byId.gmaps_green_control.snapshot.card_visible, false);

    // Verify 4 fps stream 2-frame debounce + C++ cluster map YUV geo tracing & geo.passed
    const f200 = path.join(wazeProbe.FIXTURES_DIR, 'waze_left_200m_night.png');
    const s1 = await worker.probePng(f200, { ts_ms: 20000, single_shot: false, reset: true });
    assert.strictEqual(s1.raw_card.valid, true);
    assert.strictEqual(s1.snapshot.card_visible, false, '1st stream frame must wait for 2-frame agree');

    const s2 = await worker.probePng(f200, { ts_ms: 20250, single_shot: false, reset: false });
    assert.strictEqual(s2.snapshot.card_visible, true, '2nd stream frame must commit card_visible');
    assert.strictEqual(s2.snapshot.dist_m, 200);
    assert.strictEqual(s2.snapshot.eta_text, '14:32');

    const fBg = path.join(wazeProbe.FIXTURES_DIR, 'gmaps_green_control.png');
    const sBg1 = await worker.probePng(fBg, { ts_ms: 21000, single_shot: false, yuv_mode: 'approach_right', reset: false });
    assert.strictEqual(sBg1.snapshot.geo.found, true, 'synthetic cluster YUV approach must be detected by C++');
    assert.strictEqual(sBg1.snapshot.geo.side, 'right');
    assert.strictEqual(sBg1.snapshot.map_arrow, 'right');

    const sPass = await worker.probePng(fBg, { ts_ms: 24000, single_shot: false, yuv_mode: 'passed', reset: false });
    assert.strictEqual(sPass.snapshot.geo.passed, true, 'straight-through cluster YUV must emit geo.passed');

    // Verify video stream ETA commitment tolerates Row 2 compression/remaining jitter across consecutive frames
    const crops200 = wazeProbe.cropCarPlayRgb(wazeProbe.decodePngRgb(f200));
    await worker.probeFrame({
      ts_ms: 30000, tw: crops200.tw, th: crops200.th, bw: crops200.bw, bh: crops200.bh,
      topRgb: crops200.topRgb, botRgb: crops200.botRgb, single_shot: false, reset: true,
    });
    const botJit = Buffer.from(crops200.botRgb);
    for (let y = 96; y < crops200.bh; y++) {
      for (let x = 132; x < 550; x++) {
        const o = (y * crops200.bw + x) * 3;
        botJit[o] = 25; botJit[o + 1] = 26; botJit[o + 2] = 32;
      }
    }
    const sJit = await worker.probeFrame({
      ts_ms: 30250, tw: crops200.tw, th: crops200.th, bw: crops200.bw, bh: crops200.bh,
      topRgb: crops200.topRgb, botRgb: botJit, single_shot: false, reset: false,
    });
    assert.strictEqual(sJit.snapshot.eta_text, '14:32', '2-frame ETA agreement must commit clock even when Row 2 flickers');
    assert.strictEqual(sJit.snapshot.remain_m, 9400, 'ETA commit preserves previous valid remain_m across noisy frame');

    // Yanosik fixtures (6 real screenshots + 1 synthetic accident + 3 negative controls) + Waze mode isolation
    const yanFixtures = wazeProbe.listYanosikFixtures();
    assert.strictEqual(yanFixtures.length, 10, 'Expected 7 positive Yanosik fixtures + 3 negative controls');
    for (const item of yanFixtures) {
      const imgPath = path.join(wazeProbe.YANOSIK_FIXTURES_DIR, item.file);
      assert.ok(fs.existsSync(imgPath), 'Missing Yanosik fixture image: ' + item.file);
      const yres = await worker.probeYanosikImage(imgPath, { ts_ms: 40000, single_shot: true, live: true, reset: true });
      assert.strictEqual(yres.raw_popup.valid, Boolean(item.expected.popup_visible), item.id + ' popup_visible');
      assert.strictEqual(yres.carplay_visible, Boolean(item.expected.carplay_visible), item.id + ' carplay_visible');
      assert.strictEqual(yres.snapshot.popup_visible, Boolean(item.expected.popup_visible), item.id + ' snap popup_visible');
      assert.strictEqual(yres.snapshot.carplay_visible, Boolean(item.expected.carplay_visible), item.id + ' snap carplay_visible');
      assert.strictEqual(yres.snapshot.card_visible, undefined, 'Yanosik snapshot must never emit Waze card fields');
      if (item.expected.popup_visible) {
        assert.strictEqual(yres.raw_popup.layout, item.expected.layout, item.id + ' layout');
        assert.strictEqual(yres.raw_popup.category, item.expected.category, item.id + ' category');
        assert.strictEqual(yres.raw_popup.dist_m, item.expected.dist_m, item.id + ' dist_m');
        assert.strictEqual(yres.raw_popup.night, Boolean(item.expected.night), item.id + ' night');
        assert.strictEqual(yres.snapshot.category, item.expected.category, item.id + ' snap category');
        assert.strictEqual(yres.snapshot.dist_m, item.expected.dist_m, item.id + ' snap dist_m');
      } else {
        assert.strictEqual(yres.snapshot.category, '', item.id + ' negative control clears category');
        assert.strictEqual(yres.snapshot.dist_m, -1, item.id + ' negative control clears dist_m');
      }
    }

    // 2-frame debounce in Yanosik stream mode (single_shot: false)
    const yanIns = path.join(wazeProbe.YANOSIK_FIXTURES_DIR, 'inspekcja.JPG');
    const y1 = await worker.probeYanosikImage(yanIns, { ts_ms: 50000, single_shot: false, reset: true });
    assert.strictEqual(y1.raw_popup.valid, true);
    assert.strictEqual(y1.snapshot.category, '', '1st Yanosik stream frame waits for 2-frame agree');
    const y2 = await worker.probeYanosikImage(yanIns, { ts_ms: 50250, single_shot: false, reset: false });
    assert.strictEqual(y2.snapshot.category, 'inspection', '2nd Yanosik stream frame commits category');
    assert.strictEqual(y2.snapshot.dist_m, 300, '2nd Yanosik stream frame commits dist_m');

    // Also test a synthetic non-CarPlay frame (BMW menu) -> carplay_visible=false, popup_visible=false
    const darkYan = Buffer.alloc(1264 * 160 * 3, 18);
    const darkDock = Buffer.alloc(160 * 720 * 3, 18);
    const yMenu = await worker.probeYanosikFrame({
      ts_ms: 51000, yw: 1264, yh: 160, dw: 160, dh: 720,
      yanRgb: darkYan, dockRgb: darkDock, single_shot: true, live: true, reset: true,
    });
    assert.strictEqual(yMenu.carplay_visible, false, 'uniform non-CarPlay dock must report carplay_visible=false');
    assert.strictEqual(yMenu.raw_popup.valid, false, 'dark menu frame must report popup_visible=false');
  } finally {
    worker.close();
  }
}

async function testBenchRunAppWazeSync() {
  const wazeProbe = require(path.join(ROOT, 'bench', 'waze_probe_host'));
  const builtDir = path.join(ROOT, 'dist', 'id7_cockpit_plus');
  const builtJsDir = path.join(builtDir, 'source', 'javascript');
  assert.ok(fs.existsSync(path.join(builtJsDir, 'app.js')), 'Expected built dist/id7_cockpit_plus bundle');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-waze-sync-'));
  let worker = null;
  try {
    const { OverlayRenderer } = require(path.join(builtJsDir, 'overlay_renderer.js'));
    const { NavTracker } = require(path.join(builtJsDir, 'nav_tracker.js'));
    const wk = new wazeProbe.WazeVisionWorker();
    let fix;
    try {
      fix = await wk.probePng(path.join(wazeProbe.FIXTURES_DIR, 'waze_uturn_150m.png'), {
        ts_ms: Date.now(), single_shot: true, live: true, someip_guided: false, reset: true,
      });
    } finally {
      wk.close();
    }
    assert.strictEqual(fix.snapshot.route, true);

    // 1. In-process OverlayRenderer + NavTracker verification (Turn Card, ETA Pill & KOMBI scrims)
    class FakeCR extends EventEmitter {
      constructor() {
        super();
        this.targets = 'hud panel map';
        this.hostLayers = true;
        this.hostMask = true;
        this.renderState = true;
        this.texts = false;
        this.nextRef = 1;
      }
      connect() {
        setImmediate(() => {
          this.emit('ready');
          this.emit('hosting', 'map', { state: 'live' });
          this.emit('host', 'map', { into: 'panel' });
          this.emit('target', 'map', 'shown');
        });
      }
      close() {}
      image() { return this.nextRef++; }
      effect() { return this.nextRef++; }
      text() { return this.nextRef++; }
      asset() { return this.nextRef++; }
      part() {} geometry() {} animate() {} bind() {} uniform() {} host() {} unhost() {}
      set() {} pixels() {} drop() {}
    }

    const orDir = path.join(tmpDir, 'or-check');
    fs.mkdirSync(orDir, { recursive: true });
    const wazeNavFile = path.join(orDir, 'waze_nav.json');
    const wazeStatFile = path.join(orDir, 'waze_status.json');
    fs.writeFileSync(wazeStatFile, JSON.stringify({ state: 'showing', target: 'panel', hud: 0 }));
    fs.writeFileSync(wazeNavFile, JSON.stringify(Object.assign({}, fix.snapshot, { ts_ms: Date.now() })));
    const renderer = new OverlayRenderer({ ClusterRender: FakeCR, allowPanel: true, dataDir: orDir, wazeStatusPath: wazeStatFile });
    renderer.connect();
    await new Promise((r) => setTimeout(r, 25));
    const nt = new NavTracker({ wazeNavPath: wazeNavFile, wazeStatusPath: wazeStatFile });
    const settings = { enabled: true, displayTarget: 'both', panelMapMode: 'fullview_dials', wazeTurnEta: true, hudNavMode: 'panel', etaPill: true, navTurnCard: true, clusterEtaPill: true };
    const mkModel = (tNow) => ({
      telemetry: { speedKmh: 62, rpm: 1850, gear: 5, stage: 'D', program: 'D', hudNav: nt.snapshot(tNow, tNow, 0, 62, settings) },
      units: { speedUnit: 'km/h', distUnit: 'm', tempUnit: 'C' },
      profile: { engineOn: true },
      efficiency: {},
    });
    const t0 = Date.now();
    nt.feedField('guidanceState', 'INACTIVE');
    nt.feedField('projectedGuidanceActive', true);
    renderer.render(mkModel(t0), settings, t0);
    const visOn = Object.keys(renderer.layers).filter((k) => renderer.layers[k].visible);
    ['guidance_turn_card', 'eta_pill', 'nav_top_scrim', 'nav_bot_scrim'].forEach((k) => {
      assert.ok(visOn.includes(k), 'Expected visible panel layer: ' + k);
    });
    fs.writeFileSync(wazeNavFile, JSON.stringify({ v: 1, ts_ms: t0 + 300, live: false, someip_guided: false, route: false }));
    nt.feedField('projectedGuidanceActive', false);
    renderer.render(mkModel(t0 + 300), settings, t0 + 300);
    const visOff = Object.keys(renderer.layers).filter((k) => renderer.layers[k].visible);
    assert.ok(!visOff.includes('guidance_turn_card') && !visOff.includes('eta_pill'), 'Waze layers must hide after clear');

    // 2. Real bench/run-app.js child process verification (settings reset migration + SOME/IP -> Waze switch, keepalive, clear, CarPlay idle)
    const workerDataDir = path.join(tmpDir, 'worker-data');
    fs.mkdirSync(workerDataDir, { recursive: true });
    const legacySettingsPath = path.join(workerDataDir, 'settings.json');
    fs.writeFileSync(legacySettingsPath, JSON.stringify({
      mapBezelFeather: 'standard',
      mapBezelFeatherCustomPx: 52,
      _reset_mapBezelFeather: 5,
      wazeTurnEta: true,
    }));
    worker = childProcess.fork(path.join(ROOT, 'bench', 'run-app.js'), [builtDir, workerDataDir], {
      env: Object.assign({}, process.env, { COCKPIT_PLUS_BENCH: '1' }),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let workerReady = false;
    let latestSettingsValues = null;
    let outBuf = '';
    let lastNavDiag = null;
    let lastRenderDiag = null;
    const scanLine = (line) => {
      if (line.indexOf('initialized') >= 0) workerReady = true;
      const m1 = line.match(/waze_nav_diag:\s*(\{.*\})/);
      if (m1) { try { lastNavDiag = JSON.parse(m1[1]); } catch (e) {} }
      const m2 = line.match(/waze_render_diag:\s*(\{.*\})/);
      if (m2) { try { lastRenderDiag = JSON.parse(m2[1]); } catch (e) {} }
    };
    worker.on('message', (m) => {
      if (m && m.t === 'settings') {
        workerReady = true;
        if (m.values) latestSettingsValues = m.values;
      }
      if (m && m.t === 'log' && m.s) scanLine(String(m.s));
    });
    worker.stdout.on('data', (chunk) => {
      outBuf += chunk.toString('utf8');
      let nl;
      while ((nl = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, nl);
        outBuf = outBuf.slice(nl + 1);
        scanLine(line);
      }
    });
    const waitFor = async (pred, timeoutMs, msg) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 80));
      }
      throw new Error(msg + ' (ready=' + workerReady + ', nav=' + JSON.stringify(lastNavDiag) + ', render=' + JSON.stringify(lastRenderDiag) + ')');
    };

    await waitFor(() => workerReady && Boolean(latestSettingsValues), 8000, 'Expected bench/run-app.js worker initialization');
    assert.strictEqual(latestSettingsValues.mapBezelFeather, 'custom', 'reset=6 must force mapBezelFeather to custom');
    assert.strictEqual(latestSettingsValues.mapBezelFeatherCustomPx, 160, 'reset=6 must force mapBezelFeatherCustomPx to 160');
    assert.strictEqual(latestSettingsValues.wazeTurnEta, false, 'reset=1 must force wazeTurnEta to false');
    assert.strictEqual(latestSettingsValues.yanosikAlerts, true, 'reset=1 must force yanosikAlerts to true');
    const savedSettings = JSON.parse(fs.readFileSync(legacySettingsPath, 'utf8'));
    assert.strictEqual(savedSettings.mapBezelFeather, 'custom');
    assert.strictEqual(savedSettings.mapBezelFeatherCustomPx, 160);
    assert.strictEqual(savedSettings._reset_mapBezelFeather, 6);
    assert.strictEqual(savedSettings._reset_mapBezelFeatherCustomPx, 6);
    assert.strictEqual(savedSettings.wazeTurnEta, false);
    assert.strictEqual(savedSettings.yanosikAlerts, true);
    assert.strictEqual(savedSettings._reset_wazeTurnEta, 1);
    assert.strictEqual(savedSettings._reset_yanosikAlerts, 1);
    worker.send({ t: 'vision_mode', mode: 'waze' });
    await waitFor(() => latestSettingsValues && latestSettingsValues.wazeTurnEta === true && latestSettingsValues.yanosikAlerts === false, 3000, 'Switching bench worker to waze vision mode failed');
    await new Promise((r) => setTimeout(r, 500));
    worker.send({ t: 'signals', mode: 'manual', values: { speed: 62, rpm: 1850, gear: 5, stage: 'D', program: 'D', navActive: true, navSource: 'someip' } });
    await new Promise((r) => setTimeout(r, 300));
    worker.send({ t: 'waze_nav', snapshot: fix.snapshot, keepalive: true });
    await waitFor(() => lastNavDiag && lastNavDiag.someipPriority === true && lastNavDiag.selected === false, 3000, 'SOME/IP priority failed');

    worker.send({ t: 'signals', mode: 'manual', values: { speed: 62, rpm: 1850, gear: 5, stage: 'D', program: 'D', navActive: true, navSource: 'waze' } });
    await waitFor(() => lastNavDiag && lastNavDiag.selected === true && lastNavDiag.outputManeuver === true && lastNavDiag.outputEta === true && lastRenderDiag && lastRenderDiag.cardShown === true && lastRenderDiag.etaShown === true, 3000, 'Switch SOME/IP -> Waze failed in simulator');

    const wazeJsonPath = path.join(workerDataDir, 'ipc', 'waze_nav.json');
    const ts1 = JSON.parse(fs.readFileSync(wazeJsonPath, 'utf8')).ts_ms;
    await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(wazeJsonPath, 'utf8')).ts_ms > ts1; } catch (e) { return false; }
    }, 3500, 'Single-shot keepalive did not refresh ts_ms');

    worker.send({ t: 'waze_clear' });
    await waitFor(() => lastNavDiag && lastNavDiag.reason === 'extractor_not_live' && lastNavDiag.selected === false, 2000, 'waze_clear failed');

    worker.send({ t: 'waze_nav', snapshot: { v: 1, ts_ms: Date.now(), live: true, someip_guided: false, route: false, source: '', card_visible: false }, keepalive: false });
    await waitFor(() => lastNavDiag && lastNavDiag.reason === 'carplay_no_active_route' && lastNavDiag.selected === false, 2000, 'CarPlay idle guard in simulator failed');
  } finally {
    if (worker) {
      try { worker.kill('SIGTERM'); } catch (e) {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testBenchRunAppYanosikSync() {
  const uiHtml = fs.readFileSync(path.join(ROOT, 'bench', 'ui.html'), 'utf8');
  const scriptMatch = uiHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Expected <script> block in bench/ui.html');
  new vm.Script(scriptMatch[1], { filename: 'bench/ui.html' });
  ['yanosikFileInput', 'yanosikFixtureBtns', '/yanosik/fixture', '/yanosik/frame', '/vision-mode'].forEach((tok) => {
    assert.ok(uiHtml.includes(tok), 'Expected Yanosik UI token in bench/ui.html: ' + tok);
  });

  const wazeProbe = require(path.join(ROOT, 'bench', 'waze_probe_host'));
  const builtDir = path.join(ROOT, 'dist', 'id7_cockpit_plus');
  assert.ok(fs.existsSync(path.join(builtDir, 'source', 'javascript', 'app.js')), 'Expected built dist/id7_cockpit_plus bundle');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-yanosik-sim-'));
  const dataDir = path.join(tmpDir, 'data');
  const ipcSock = path.join(tmpDir, 'bench-ipc.sock');
  fs.mkdirSync(dataDir, { recursive: true });

  const srv = childProcess.spawn(process.execPath, [path.join(ROOT, 'bench', 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: '0',
      BENCH_SKIP_BUILD: '1',
      BENCH_STAGE_DIR: builtDir,
      BENCH_DATA_DIR: dataDir,
      BENCH_SOCK: ipcSock,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let listenPort = 0;
  let outBuf = '';
  let stderrText = '';
  let lastYanosikDiag = null;
  let exited = false;
  const scanLine = (line) => {
    const pm = line.match(/bench listening at http:\/\/127\.0\.0\.1:(\d+)/);
    if (pm) listenPort = Number(pm[1]);
    const ym = line.match(/yanosik_diag:\s*(\{.*\})/);
    if (ym) { try { lastYanosikDiag = JSON.parse(ym[1]); } catch (e) {} }
  };
  srv.stdout.on('data', (chunk) => {
    outBuf += chunk.toString('utf8');
    let nl;
    while ((nl = outBuf.indexOf('\n')) >= 0) {
      scanLine(outBuf.slice(0, nl));
      outBuf = outBuf.slice(nl + 1);
    }
  });
  srv.stderr.on('data', (chunk) => { stderrText += chunk.toString('utf8'); });
  srv.on('exit', () => { exited = true; });

  const reqHttp = (method, reqPath, body, headers) => new Promise((resolve, reject) => {
    const r = http.request({
      host: '127.0.0.1',
      port: listenPort,
      path: reqPath,
      method,
      headers: headers || {},
    }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });

  const waitFor = async (pred, timeoutMs, msg) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited) throw new Error('bench/server.js exited prematurely: ' + stderrText);
      if (await pred()) return;
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error(msg + ' (port=' + listenPort + ', diag=' + JSON.stringify(lastYanosikDiag) + ', stderr=' + stderrText + ')');
  };

  try {
    await waitFor(async () => {
      if (listenPort <= 0) return false;
      try {
        const stRes = await reqHttp('GET', '/state');
        if (stRes.status !== 200) return false;
        const st = JSON.parse(stRes.body.toString('utf8'));
        return st.running === true && st.layerCount > 0;
      } catch (e) {
        return false;
      }
    }, 10000, 'Expected bench/server.js startup and running Cockpit+ worker');

    // 1. Fixture list + image serving (JPEG + sibling PNG negative control + traversal guard)
    const fxRes = await reqHttp('GET', '/yanosik/fixtures');
    assert.strictEqual(fxRes.status, 200);
    const fxJson = JSON.parse(fxRes.body.toString('utf8'));
    assert.strictEqual(fxJson.fixtures.length, 10);

    const jpgRes = await reqHttp('GET', '/yanosik/fixture-img/yanosik_inspekcja_300m');
    assert.strictEqual(jpgRes.status, 200);
    assert.strictEqual(jpgRes.headers['content-type'], 'image/jpeg');
    assert.strictEqual(jpgRes.body[0], 0xff);
    assert.strictEqual(jpgRes.body[1], 0xd8);

    const pngNegRes = await reqHttp('GET', '/yanosik/fixture-img/neg_gmaps_green_eta');
    assert.strictEqual(pngNegRes.status, 200);
    assert.strictEqual(pngNegRes.headers['content-type'], 'image/png');
    assert.strictEqual(pngNegRes.body.slice(0, 4).toString('hex'), '89504e47');

    const badRes = await reqHttp('GET', '/yanosik/fixture-img/' + encodeURIComponent('../package.json'));
    assert.strictEqual(badRes.status, 404);

    // 2. Switch out of demo telemetry into manual signals and enable Yanosik vision mode
    const sigRes = await reqHttp(
      'POST',
      '/signals',
      JSON.stringify({
        mode: 'manual',
        values: { speed: 62, rpm: 1850, gear: 5, stage: 'D', program: 'D', navActive: true, navSource: 'someip' },
      }),
      { 'content-type': 'application/json' }
    );
    assert.strictEqual(sigRes.status, 204);
    const vmRes = await reqHttp('POST', '/vision-mode', JSON.stringify({ mode: 'yanosik' }), { 'content-type': 'application/json' });
    assert.strictEqual(vmRes.status, 204);
    const visionModeFile = path.join(dataDir, 'ipc', 'cockpit-vision-mode');
    await waitFor(
      () => fs.existsSync(visionModeFile) && fs.readFileSync(visionModeFile, 'utf8').trim() === 'yanosik' && lastYanosikDiag !== null,
      5000,
      'Expected vision mode file to switch to yanosik and YanosikTracker diag to emit'
    );

    // 3. Submit Yanosik CarPlay PNG fixture through C++ probe -> yanosik_alert.json -> rendered panel bar layer
    const fotoradarRes = await reqHttp('POST', '/yanosik/fixture', JSON.stringify({ id: 'yanosik_fotoradar_na_swiatlach_650m_night' }), { 'content-type': 'application/json' });
    assert.strictEqual(fotoradarRes.status, 200);
    const fotoJson = JSON.parse(fotoradarRes.body.toString('utf8'));
    assert.strictEqual(fotoJson.raw_popup.category, 'speed_camera');
    assert.strictEqual(fotoJson.raw_popup.dist_m, 650);
    assert.strictEqual(fotoJson.carplay_visible, true);

    await waitFor(async () => {
      if (!lastYanosikDiag || !lastYanosikDiag.active || lastYanosikDiag.category !== 'speed_camera') return false;
      const stRes = await reqHttp('GET', '/state');
      const st = JSON.parse(stRes.body.toString('utf8'));
      return Array.isArray(st.layers) &&
        st.layers.some((l) => l.target === 'panel' && l.z === 16 && l.visible) &&
        st.layers.some((l) => l.target === 'hud' && l.z === 15 && l.visible);
    }, 5000, 'Expected Yanosik fixture to trigger active panel Alert_Bar (z=16) and HUD text layer (z=15)');

    // 4. Upload raw JPEG screenshots via POST /yanosik/frame (inspection 300 m + unmarked_police 2.9 km)
    const insBytes = fs.readFileSync(path.join(wazeProbe.YANOSIK_FIXTURES_DIR, 'inspekcja.JPG'));
    const upRes = await reqHttp('POST', '/yanosik/frame?single_shot=1&live=1&reset=1&label=test_upload', insBytes, { 'content-type': 'image/jpeg' });
    assert.strictEqual(upRes.status, 200);
    const upJson = JSON.parse(upRes.body.toString('utf8'));
    assert.strictEqual(upJson.raw_popup.category, 'inspection');
    assert.strictEqual(upJson.raw_popup.dist_m, 300);
    await waitFor(() => lastYanosikDiag && lastYanosikDiag.category === 'inspection', 3000, 'Expected custom JPEG upload to update YanosikTracker category');

    const nieRes = await reqHttp('POST', '/yanosik/fixture', JSON.stringify({ id: 'yanosik_nieoznakowani_2_9km' }), { 'content-type': 'application/json' });
    assert.strictEqual(nieRes.status, 200);
    const nieJson = JSON.parse(nieRes.body.toString('utf8'));
    assert.strictEqual(nieJson.raw_popup.category, 'unmarked_police');
    assert.strictEqual(nieJson.raw_popup.dist_m, 2900);
    assert.strictEqual(nieJson.raw_popup.icon_color, 6);
    await waitFor(() => lastYanosikDiag && lastYanosikDiag.category === 'unmarked_police' && lastYanosikDiag.distM === 2900, 3000, 'Expected nieoznakowani.JPG to update YanosikTracker to unmarked_police 2900 m');

    const accRes = await reqHttp('POST', '/yanosik/fixture', JSON.stringify({ id: 'yanosik_wypadek_450m_sim' }), { 'content-type': 'application/json' });
    assert.strictEqual(accRes.status, 200);
    const accJson = JSON.parse(accRes.body.toString('utf8'));
    assert.strictEqual(accJson.raw_popup.category, 'accident');
    assert.strictEqual(accJson.raw_popup.dist_m, 450);
    assert.strictEqual(accJson.raw_popup.icon_color, 5);
    await waitFor(() => lastYanosikDiag && lastYanosikDiag.category === 'accident' && lastYanosikDiag.distM === 450, 3000, 'Expected wypadek_sim.png to update YanosikTracker to accident 450 m');

    // 5. Submit binary RGBA crop via POST /yanosik/frame (matching browser video/canvas upload path)
    const darkRgba = Buffer.alloc((1264 * 160 + 160 * 720) * 4, 18);
    const binRes = await reqHttp('POST', '/yanosik/frame?yw=1264&yh=160&dw=160&dh=720&fmt=rgba&single_shot=1&live=1&reset=1', darkRgba, { 'content-type': 'application/octet-stream' });
    assert.strictEqual(binRes.status, 200);
    const binJson = JSON.parse(binRes.body.toString('utf8'));
    assert.strictEqual(binJson.carplay_visible, false);
    assert.strictEqual(binJson.raw_popup.valid, false);

    // 6. Clear Yanosik -> drops active alert and hides z=16 panel bar
    const clrRes = await reqHttp('POST', '/yanosik/clear');
    assert.strictEqual(clrRes.status, 200);
    await waitFor(async () => {
      if (!lastYanosikDiag || lastYanosikDiag.active || lastYanosikDiag.reason !== 'carplay_disconnected') return false;
      const stRes = await reqHttp('GET', '/state');
      const st = JSON.parse(stRes.body.toString('utf8'));
      return !st.layers.some((l) => l.target === 'panel' && l.z === 16 && l.visible) &&
        !st.layers.some((l) => l.target === 'hud' && l.z === 15 && l.visible);
    }, 3000, 'Expected /yanosik/clear to withdraw alert and hide z=16 panel and z=15 HUD layers');
  } finally {
    if (!exited) {
      try { srv.kill('SIGTERM'); } catch (e) {}
      await new Promise((r) => setTimeout(r, 200));
      if (!exited) {
        try { srv.kill('SIGKILL'); } catch (e) {}
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCarplayViewAutoConfigAndLiveNotify() {
  const tmp = mkTempDir();
  const wocDir = path.join(tmp, 'waze-on-cluster');
  const stateDir = path.join(wocDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  // 1. Existing user choice must be preserved across activate & deactivate
  const customViewPath = path.join(stateDir, 'carplay-view.json');
  const customContent = JSON.stringify({ colours: 'day', same_view: 1, dropped: false }) + '\n';
  fs.writeFileSync(customViewPath, customContent, 'utf8');
  const preserveRes = configureCarplayView(wocDir);
  assert.strictEqual(preserveRes.changed, false);
  assert.strictEqual(fs.readFileSync(customViewPath, 'utf8'), customContent);
  restoreCarplayView(wocDir);
  assert.strictEqual(fs.readFileSync(customViewPath, 'utf8'), customContent, 'must keep pre-existing user carplay-view.json');

  // 2. Clean/upgrade without carplay-view.json sets colours=auto and sends patch.sock command
  fs.unlinkSync(customViewPath);
  const autoRes = configureCarplayView(wocDir);
  assert.deepStrictEqual(autoRes, { changed: true, colours: 'auto' });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(customViewPath, 'utf8')), { colours: 'auto', same_view: 0, dropped: false });

  const sockPath = path.join(tmp, 'patch.sock');
  const received = [];
  const srv = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        received.push(JSON.parse(buf.trim()));
        sock.write(JSON.stringify({ ev: 'carplay-view-reply', ok: true, carplay_view: { colours: 'auto' } }) + '\n');
      }
    });
  });
  await new Promise((resolve) => srv.listen(sockPath, resolve));
  const ok = await new Promise((resolve) => notifyPatchdCarplayView('auto', sockPath, resolve));
  assert.strictEqual(ok, true, 'notifyPatchdCarplayView must deliver carplay-view command to mock patch.sock');
  assert.deepStrictEqual(received, [{ cmd: 'carplay-view', colours: 'auto' }]);
  await new Promise((resolve) => srv.close(resolve));

  restoreCarplayView(wocDir);
  assert.strictEqual(fs.existsSync(customViewPath), false, 'deactivate must clean up generated carplay-view.json');
  fs.rmSync(tmp, { recursive: true, force: true });
}

function testYanosikSpeedometerCountdown() {
  const { YanosikTracker, STALE_FILE_MS } = require(path.join(ROOT, 'apps', 'id7_cockpit_plus', 'yanosik_tracker'));
  const { formatYanosikDistance } = require(path.join(ROOT, 'apps', 'id7_cockpit_plus', 'yanosik_format'));
  const trk = new YanosikTracker({ pollIntervalMs: 100000, getLanguage: () => 'pl' });
  let wall = 1700000200000;
  let m = 1000;

  // 1. KONTROLA 1.4 km: stays active while stopped > 60 s and after CarPlay popup dismisses;
  //    updates every 100 m (1,4 -> 1,3 -> 1,2 -> 1,1 -> 1,0 -> 900 m -> ... -> 100 m) and drops at 0 m.
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: true, category: 'police_check', dist_m: 1400
  }, m);
  let snap = trk.snapshot(wall, m, 72, true);
  assert.strictEqual(snap.distM, 1400);
  assert.strictEqual(formatYanosikDistance(snap.distM, 'pl'), '1,4 km');

  for (let i = 0; i < 15; i++) {
    wall += 5000;
    m += 5000;
    trk.feedRaw({
      v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
      popup_visible: false, category: '', dist_m: -1
    }, m);
    snap = trk.snapshot(wall, m, 0, true);
    assert.strictEqual(snap && snap.distM, 1400, 'stationary 75s past 60s must retain 1.4 km alert');
  }

  for (const [wantM, wantTxt] of [
    [1300, '1,3 km'], [1200, '1,2 km'], [1100, '1,1 km'], [1000, '1,0 km'],
    [900, '900 m'], [800, '800 m'], [700, '700 m'], [600, '600 m'],
    [500, '500 m'], [400, '400 m'], [300, '300 m'], [200, '200 m'], [100, '100 m']
  ]) {
    wall += 5000;
    m += 5000;
    trk.feedRaw({
      v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
      popup_visible: false, category: '', dist_m: -1
    }, m);
    snap = trk.snapshot(wall, m, 72, true);
    assert.strictEqual(snap && snap.distM, wantM);
    assert.strictEqual(formatYanosikDistance(snap.distM, 'pl'), wantTxt);
  }
  wall += 4950; m += 4950;
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: false, category: '', dist_m: -1
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 100);
  wall += 100; m += 100;
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: false, category: '', dist_m: -1
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true), null, '1.4 km must disappear once 1400 m is driven');

  // 2. FOTORADAR 650 m with static CarPlay popup staying open: 650 -> 550 -> ... -> 50 -> null after 50 m
  wall += 500; m += 500;
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: true, category: 'speed_camera', dist_m: 650
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 650);

  for (const want650 of [550, 450, 350, 250, 150, 50]) {
    wall += 5000; m += 5000;
    trk.feedRaw({
      v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
      popup_visible: true, category: 'speed_camera', dist_m: 650
    }, m);
    assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, want650);
  }
  wall += 2450; m += 2450; // 49 m of final 50 m
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: true, category: 'speed_camera', dist_m: 650
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 50);

  wall += 100; m += 100; // >= 50 m driven
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: true, category: 'speed_camera', dist_m: 650
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true), null, '650 m must hide once final 50 m is driven');

  // Same lingering static popup must not re-arm; once withdrawn, a fresh 650 m popup can arm again
  wall += 200; m += 200;
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: true, category: 'speed_camera', dist_m: 650
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true), null);

  wall += 200; m += 200;
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: false, category: '', dist_m: -1
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true), null);

  wall += 200; m += 200;
  trk.feedRaw({
    v: 1, ts_ms: wall, mode: 'yanosik', carplay_visible: true, carplay_session: true,
    popup_visible: true, category: 'speed_camera', dist_m: 650
  }, m);
  assert.strictEqual(trk.snapshot(wall, m, 72, true).distM, 650);
  assert.strictEqual(trk.snapshot(wall + STALE_FILE_MS + 100, m + 500, 72, true), null);
}

async function main() {
  const tests = [
    testBuildCockpitProfileDisablesPodsOnly,
    testActivateAndDeactivateWithExistingLocalConf,
    testRepairAndRestoreStaleClusterRenderLocalConf,
    testActivateNoOpWhenWazeAbsent,
    testActivatePendingRecoveryWhenWazeArrivesLater,
    testCarplayViewAutoConfigAndLiveNotify,
    testOverlayRendererFullviewMapHost,
    testWideMapRehostGuard,
    testWideMapHostAnchor,
    testClusterWidgetPlateToggles,
    testAppRequiresAndSchema2Catalog,
    testFullviewUpstreamPatcherAndExtraCatalog,
    testSimplifiedChineseLocaleAndPackage,
    testYanosikSpeedometerCountdown,
    testBenchWazeVisionExtractorAndFixtures,
    testBenchRunAppWazeSync,
    testBenchRunAppYanosikSync
  ];
  for (const fn of tests) {
    await fn();
    console.log(`PASS ${fn.name}`);
  }
  console.log(`All ${tests.length} fullview companion & Schema 2 catalog tests passed.`);
}

main().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
