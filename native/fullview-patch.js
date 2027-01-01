#!/usr/bin/env node
/**
 * Applies deterministic FullView (1632x720) & Cockpit+ ecosystem patches to pinned
 * upstream open-source tree (`robertnisipeanu/idrive-apps`)
 * during cloud CI/Release builds so the repository stays compact (<100 files) while
 * compiling authentic GPL-3.0 / MPL-2.0 native MGU binaries.
 *
 * Usage:
 *   node native/fullview-patch.js --idrive-apps <dir>
 *
 * mgu-render (robertnisipeanu/mgu-store) is no longer built or published here since v0.9.35:
 * Cockpit+ doesn't use it, and the Store's own default source publishes it.
 */
'use strict';

const fs = require('fs');
const path = require('path');

// Published package versions stay in Cockpit+'s own upgrade stream. The source
// trees below are fetched from Robert's upstream commit and repackaged here.
const COCKPIT_PACKAGE_VERSIONS = {
  clusterRender: '2.12.1',   // upstream cluster-render 0.11.8 (+ Comfort Wings masks, upload_burst_ms 100, wide MapUpload dictionary, kPackThreads 2, PartialPackPool)
  wazeOnCluster: '2.22.1',   // upstream waze-on-cluster 0.21.8 (+ pan_blocks 1, 20/20 fps, PacketQueue batch wake, ID7 off 1000 ms poll, Waze extractor off the map loop)
  robertnWazeApp: '0.12.0'   // upstream robertn_waze_cluster 0.11.7 (above upstream's own number, which Hyperionism uses)
};

const UPSTREAM_PINS = {
  idriveAppsRepo: 'robertnisipeanu/idrive-apps',
  idriveAppsCommit: '2439f15826f12676215c63c451ac8e93bd5d991d'    // release: waze-on-cluster@0.21.8 (cluster-render 0.11.8)
};

function replaceExactOrThrow(text, target, replacement, label) {
  if (text.indexOf(target) === -1) {
    throw new Error('fullview-patch: expected snippet not found in ' + label);
  }
  return text.split(target).join(replacement);
}

function setIniLine(text, key, newValue) {
  const re = new RegExp('^(' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=).*$', 'm');
  if (!re.test(text)) {
    throw new Error('fullview-patch: INI key not found: ' + key);
  }
  return text.replace(re, '$1 ' + newValue);
}

function patchMapGeometry(crDir) {
  const hPath = path.join(crDir, 'kit', 'map_geometry.h');
  const cppPath = path.join(crDir, 'kit', 'map_geometry.cpp');

  let hText = fs.readFileSync(hPath, 'utf8');
  if (hText.indexOf('kMaxMapTexWidth') === -1) {
    hText = replaceExactOrThrow(
      hText,
      'constexpr uint32_t kMapAreaHeight = 480;',
      'constexpr uint32_t kMapAreaHeight = 480;\nconstexpr uint32_t kMaxMapTexWidth = 1632;\nconstexpr uint32_t kMaxMapTexHeight = 720;',
      'kit/map_geometry.h'
    );
    fs.writeFileSync(hPath, hText, 'utf8');
  }

  let cppText = fs.readFileSync(cppPath, 'utf8');
  if (cppText.indexOf('kMaxMapTexWidth') === -1) {
    cppText = replaceExactOrThrow(
      cppText,
      'if (tex_w > kMapAreaWidth || tex_h > kMapAreaHeight)\n        return "texture larger than the 1088x480 map area";',
      'if (tex_w > kMaxMapTexWidth || tex_h > kMaxMapTexHeight)\n        return "texture larger than 1632x720";',
      'kit/map_geometry.cpp'
    );
    fs.writeFileSync(cppPath, cppText, 'utf8');
  }
}

// Comfort Wings mask (mode 3), revision 2. Fitted to a photo of the stock G20 Comfort
// layout with the map off, in 1920x720 compositor coordinates. The inner wing rims
// are ~205px half-width at the top (y=99..113), widen almost linearly to ~450px at
// y=345 and narrow to ~369px at y=572. The aperture stays ~5px inside those rims:
//   - sides: two-slope hyperbola peaking at y=345 (446px), upper slope 0.764, lower 0.425
//   - top corners: chamfer 202px + 5.2px per row, so the map clears the wing tips
//   - speed pocket: rounded box x=380..677, y=316..420 left of center, so the stock
//     digital speed and its "km/h" (drawn by KOMBI below slot 0x203) are never covered;
//     edges fitted to a photo of the hosted map
//   - edge fade: mask_feather px (the app sends 75) inward from the whole outline,
//     pocket included, so the outline itself stays fully transparent; mask_feather
//     0 or 1 keeps a crisp 2.5px antialiased edge
// Hosts are told the revision through the
// hello key host_mask_wings so the app never sends modes 3 or 4 to an older binary, whose
// shader would draw the wrong mask shape instead.
const COMFORT_WINGS_MASK_REVISION = 3;
const COMFORT_WINGS_MASK_GLSL = [
  '        } else {',
  '            float dWy = wy - 345.0;',
  '            float sd;',
  '            if (u_mask.x < 3.5) {',
  '                float sSlope = dWy < 0.0 ? 0.764 : 0.425;',
  '                float qWy = sqrt(dWy * dWy + 1600.0);',
  '                float sideW = 446.0 - sSlope * (qWy - 40.0);',
  '                float sideSlope = sSlope * dWy / qWy;',
  '                sd = (ax - sideW) / sqrt(1.0 + sideSlope * sideSlope);',
  '                float sdCh = (ax - 202.0 - 5.2 * (wy - 112.0)) * 0.18886;',
  '                sd = -smin_m(-sd, -sdCh, 4.0);',
  '            } else {',
  '                float sSlope = dWy < 0.0 ? 0.79 : 0.435;',
  '                float qWy = sqrt(dWy * dWy + 4225.0);',
  '                float sideW = 544.0 - sSlope * (qWy - 65.0);',
  '                float sideSlope = sSlope * dWy / qWy;',
  '                sd = (ax - sideW) / sqrt(1.0 + sideSlope * sideSlope);',
  '                float sdCh = (ax - 320.0 - 4.5 * (wy - 112.0)) * 0.21693;',
  '                sd = -smin_m(-sd, -sdCh, 8.0);',
  '            }',
  '            sd = -smin_m(-sd, -(112.0 - wy), 10.0);',
  '            sd = -smin_m(-sd, -(wy - 608.0), 30.0);',
  '            if (wx < 960.0) {',
  '                vec2 pq = u_mask.x < 3.5',
  '                    ? abs(vec2(wx - 528.5, wy - 368.0)) - vec2(120.5, 24.0)',
  '                    : abs(vec2(wx - 468.0, wy - 354.0)) - vec2(128.0, 26.0);',
  '                float box = length(max(pq, 0.0)) + min(max(pq.x, pq.y), 0.0) - 28.0;',
  '                sd = -smin_m(-sd, box, 24.0);',
  '            }',
  '            float fW = clamp(u_mask.y, 0.0, 160.0);',
  '            ma = fW > 1.5 ? 1.0 - smoothstep(-fW, 0.0, sd) : 1.0 - smoothstep(-1.25, 1.25, sd);'
].join('\n');
const MASK_VIDEO_SHADERS_CPP = [
  'const char *const kMaskAtlasFragmentShader = R"(#version 100',
  'precision highp float;',
  'uniform sampler2D u_image;',
  'uniform vec2 u_size;',
  'uniform float u_opacity;',
  'uniform vec4 u_mask;',
  'uniform vec2 u_mask_sz;',
  'varying vec2 v_uv;',
  'float smin_m(float a, float b, float k) {',
  '    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);',
  '    return mix(b, a, h) - k * h * (1.0 - h);',
  '}',
  'void main() {',
  '    vec2 l = v_uv * u_size;',
  '    float th = u_size.y * 1.5;',
  '    vec2 c = clamp(vec2(l.x * 0.5 + 0.25, l.y * 0.5), vec2(0.5), u_size * 0.5 - 0.5);',
  '    float y = texture2D(u_image, vec2(v_uv.x, clamp(l.y, 0.5, u_size.y - 0.5) / th)).r;',
  '    float u = texture2D(u_image, vec2(c.x / u_size.x, (u_size.y + c.y) / th)).r - 128.0 / 255.0;',
  '    float v = texture2D(u_image, vec2((u_size.x * 0.5 + c.x) / u_size.x, (u_size.y + c.y) / th)).r - 128.0 / 255.0;',
  '    vec3 rgb = vec3(y + 1.402 * v, y - 0.344136 * u - 0.714136 * v, y + 1.772 * u);',
  '    float ma = 1.0;',
  '    if (u_mask.x > 0.5) {',
  '        float wx = u_mask.z + v_uv.x * u_mask_sz.x;',
  '        float wy = u_mask.w + v_uv.y * u_mask_sz.y;',
  '        float ax = abs(wx - 960.0);',
  '        float fPx = clamp(u_mask.y > 1.0 ? u_mask.y : 52.0, 28.0, 160.0);',
  '        if (u_mask.x < 1.5) {',
  '            if (ax < 620.0 - fPx * 1.4 && wy > 112.0 + fPx * 1.2 && wy < 598.0 - fPx) {',
  '                ma = 1.0;',
  '            } else {',
  '                float halfW;',
  '                float invSec;',
  '                if (wy <= 360.0) {',
  '                    float u = clamp((360.0 - wy) * (1.0 / 237.0), 0.0, 1.4);',
  '                    halfW = 808.0 + u * (-42.11 + u * (-230.84 + u * (172.68 - 157.64 * u)));',
  '                    invSec = clamp(0.9935 + u * (-0.4654 - 0.1617 * u), 0.25, 1.0);',
  '                } else {',
  '                    float v = clamp((wy - 360.0) * (1.0 / 239.0), 0.0, 1.4);',
  '                    halfW = 808.0 + v * (-30.44 + v * (-144.06 + 18.44 * v));',
  '                    invSec = clamp(1.0045 + v * (-0.3488 + 0.0061 * v), 0.60, 1.0);',
  '                }',
  '                float sdSide = (ax - halfW) * invSec;',
  '                float tTop = clamp(ax * (1.0 / 560.0), 0.0, 1.4);',
  '                float topY = 86.0 + 26.0 * tTop * tTop;',
  '                float sdTop = topY - wy;',
  '                float tBot = clamp(ax * (1.0 / 560.0), 0.0, 1.0);',
  '                float botY = 606.0 - 8.0 * tBot * tBot;',
  '                float sdBot = wy - botY;',
  '                float luma = dot(rgb, vec3(0.299, 0.587, 0.114));',
  '                float dayBoost = smoothstep(0.60, 0.90, luma);',
  '                float fSide = fPx * (1.0 + 0.35 * dayBoost);',
  '                float fTop = clamp(fPx * (0.85 + 0.25 * dayBoost), 24.0, 92.0);',
  '                float fBot = clamp(fPx * 0.85, 28.0, 64.0);',
  '                float nd = -smin_m(-(sdSide / fSide), -(sdTop / fTop), 0.45);',
  '                nd = -smin_m(-nd, -(sdBot / fBot), 0.45);',
  '                ma = 1.0 - smoothstep(-1.0, 0.0, nd);',
  '                ma = ma * (1.0 - 0.35 * dayBoost * (1.0 - ma));',
  '            }',
  '        } else if (u_mask.x < 2.5) {',
  '            float dy = (wy - 360.0) / 248.0;',
  '            float sdTop = 112.0 - wy;',
  '            float sdBot = wy - 608.0;',
  '            float fC = clamp(fPx * 0.85, 24.0, 88.0);',
  '            float aDy = sqrt(dy * dy + 0.025);',
  '            float halfW = 560.0 - 220.0 * aDy;',
  '            float dHalf = (-220.0 * (dy / aDy)) / 248.0;',
  '            float sdSide = (ax - halfW) / sqrt(1.0 + dHalf * dHalf);',
  '            float sd = -smin_m(-sdSide, -sdTop, 30.0);',
  '            sd = -smin_m(-sd, -sdBot, 30.0);',
  '            ma = 1.0 - smoothstep(-fC, 0.0, sd);',
  COMFORT_WINGS_MASK_GLSL,
  '        }',
  '        if (ma <= 0.002) discard;',
  '    }',
  '    gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), u_opacity * ma);',
  '})";',
  '',
  'static const char *const kMaskBlockHeader = R"(#version 100',
  'precision highp float;',
  'uniform sampler2D u_image;',
  'uniform vec2 u_size;',
  'uniform float u_opacity;',
  'uniform vec4 u_mask;',
  'uniform vec2 u_mask_sz;',
  'varying vec2 v_uv;',
  'float byte_of(float s) { return floor(s * 255.0 + 0.5); }',
  'float smin_m(float a, float b, float k) {',
  '    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);',
  '    return mix(b, a, h) - k * h * (1.0 - h);',
  '}',
  'vec3 rgb565(float lo, float hi) {',
  '    float v = hi * 256.0 + lo;',
  '    float r = floor(v / 2048.0);',
  '    float g = floor(mod(v, 2048.0) / 32.0);',
  '    float b = mod(v, 32.0);',
  '    return vec3(r / 31.0, g / 63.0, b / 31.0);',
  '}',
  ')";',
  '',
  'static const char *const kMaskBlockBody = R"(void main() {',
  '    vec2 p = clamp(floor(v_uv * u_size), vec2(0.0), u_size - 1.0);',
  '    vec2 blk = floor(p * 0.25);',
  '    vec2 q = p - blk * 4.0;',
  '    vec2 inv_tex = vec2(2.0, 4.0) / u_size;',
  '    blk = map_block(blk);',
  '    float ty = (blk.y + 0.5) * inv_tex.y;',
  '    vec4 e = texture2D(u_image, vec2((blk.x * 2.0 + 0.5) * inv_tex.x, ty));',
  '    vec4 s = texture2D(u_image, vec2((blk.x * 2.0 + 1.5) * inv_tex.x, ty));',
  '    vec3 c0 = rgb565(byte_of(e.r), byte_of(e.g));',
  '    vec3 c1 = rgb565(byte_of(e.b), byte_of(e.a));',
  '    float row = byte_of(q.y < 1.0 ? s.r : q.y < 2.0 ? s.g : q.y < 3.0 ? s.b : s.a);',
  '    float div = q.x < 1.0 ? 1.0 : q.x < 2.0 ? 4.0 : q.x < 3.0 ? 16.0 : 64.0;',
  '    float sel = mod(floor(row / div), 4.0);',
  '    vec3 c = sel < 0.5 ? c0 : sel < 1.5 ? c1 : sel < 2.5 ? (2.0 * c0 + c1) / 3.0 : (c0 + 2.0 * c1) / 3.0;',
  '    float ma = 1.0;',
  '    if (u_mask.x > 0.5) {',
  '        float wx = u_mask.z + v_uv.x * u_mask_sz.x;',
  '        float wy = u_mask.w + v_uv.y * u_mask_sz.y;',
  '        float ax = abs(wx - 960.0);',
  '        float fPx = clamp(u_mask.y > 1.0 ? u_mask.y : 52.0, 28.0, 160.0);',
  '        if (u_mask.x < 1.5) {',
  '            if (ax < 620.0 - fPx * 1.4 && wy > 112.0 + fPx * 1.2 && wy < 598.0 - fPx) {',
  '                ma = 1.0;',
  '            } else {',
  '                float halfW;',
  '                float invSec;',
  '                if (wy <= 360.0) {',
  '                    float u = clamp((360.0 - wy) * (1.0 / 237.0), 0.0, 1.4);',
  '                    halfW = 808.0 + u * (-42.11 + u * (-230.84 + u * (172.68 - 157.64 * u)));',
  '                    invSec = clamp(0.9935 + u * (-0.4654 - 0.1617 * u), 0.25, 1.0);',
  '                } else {',
  '                    float v = clamp((wy - 360.0) * (1.0 / 239.0), 0.0, 1.4);',
  '                    halfW = 808.0 + v * (-30.44 + v * (-144.06 + 18.44 * v));',
  '                    invSec = clamp(1.0045 + v * (-0.3488 + 0.0061 * v), 0.60, 1.0);',
  '                }',
  '                float sdSide = (ax - halfW) * invSec;',
  '                float tTop = clamp(ax * (1.0 / 560.0), 0.0, 1.4);',
  '                float topY = 86.0 + 26.0 * tTop * tTop;',
  '                float sdTop = topY - wy;',
  '                float tBot = clamp(ax * (1.0 / 560.0), 0.0, 1.0);',
  '                float botY = 606.0 - 8.0 * tBot * tBot;',
  '                float sdBot = wy - botY;',
  '                float luma = dot(c, vec3(0.299, 0.587, 0.114));',
  '                float dayBoost = smoothstep(0.60, 0.90, luma);',
  '                float fSide = fPx * (1.0 + 0.35 * dayBoost);',
  '                float fTop = clamp(fPx * (0.85 + 0.25 * dayBoost), 24.0, 92.0);',
  '                float fBot = clamp(fPx * 0.85, 28.0, 64.0);',
  '                float nd = -smin_m(-(sdSide / fSide), -(sdTop / fTop), 0.45);',
  '                nd = -smin_m(-nd, -(sdBot / fBot), 0.45);',
  '                ma = 1.0 - smoothstep(-1.0, 0.0, nd);',
  '                ma = ma * (1.0 - 0.35 * dayBoost * (1.0 - ma));',
  '            }',
  '        } else if (u_mask.x < 2.5) {',
  '            float dy = (wy - 360.0) / 248.0;',
  '            float sdTop = 112.0 - wy;',
  '            float sdBot = wy - 608.0;',
  '            float fC = clamp(fPx * 0.85, 24.0, 88.0);',
  '            float aDy = sqrt(dy * dy + 0.025);',
  '            float halfW = 560.0 - 220.0 * aDy;',
  '            float dHalf = (-220.0 * (dy / aDy)) / 248.0;',
  '            float sdSide = (ax - halfW) / sqrt(1.0 + dHalf * dHalf);',
  '            float sd = -smin_m(-sdSide, -sdTop, 30.0);',
  '            sd = -smin_m(-sd, -sdBot, 30.0);',
  '            ma = 1.0 - smoothstep(-fC, 0.0, sd);',
  COMFORT_WINGS_MASK_GLSL,
  '        }',
  '        if (ma <= 0.002) discard;',
  '    }',
  '    gl_FragColor = vec4(c, u_opacity * ma);',
  '})";',
  '',
  'static const char *const kWideMapLookup = R"(',
  'uniform float u_indexed;',
  'vec2 map_block(vec2 blk) {',
  '    if (u_indexed < 0.5) return blk;',
  '    float bw = u_size.x * 0.25;',
  '    float bh = u_size.y * 0.25;',
  '    float half_bw = u_size.x * 0.125;',
  '    float idx_rows = ceil(bh * 0.25);',
  '    float x = mod(blk.y, 4.0) * half_bw + floor(blk.x * 0.5);',
  '    vec2 uv = (vec2(x, floor(blk.y * 0.25)) + 0.5) / vec2(u_size.x * 0.5, bh);',
  '    vec4 ids = texture2D(u_image, uv);',
  '    vec2 id = mod(blk.x, 2.0) < 0.5 ? ids.rg : ids.ba;',
  '    float ix = byte_of(id.x) + 256.0 * byte_of(id.y);',
  '    float row = floor((ix + 0.5) / bw);',
  '    return vec2(ix - row * bw, idx_rows + row);',
  '}',
  ')";',
  '',
  'std::string wide_map_block_shader()',
  '{',
  '    return std::string(R"(#version 100',
  'precision highp float;',
  'uniform sampler2D u_image;',
  'uniform vec2 u_size;',
  'uniform float u_opacity;',
  'varying vec2 v_uv;',
  ')" CRK_BLOCK_DECODE_GLSL) + kWideMapLookup + R"(void main() {',
  '    vec2 p = clamp(floor(v_uv * u_size), vec2(0.0), u_size - 1.0);',
  '    vec2 blk = floor(p * 0.25);',
  '    vec2 q = p - blk * 4.0;',
  '    vec2 inv_tex = vec2(2.0, 4.0) / u_size;',
  '    blk = map_block(blk);',
  '    float ty = (blk.y + 0.5) * inv_tex.y;',
  '    vec4 e = texture2D(u_image, vec2((blk.x * 2.0 + 0.5) * inv_tex.x, ty));',
  '    vec4 s = texture2D(u_image, vec2((blk.x * 2.0 + 1.5) * inv_tex.x, ty));',
  '    vec3 c0 = rgb565(byte_of(e.r), byte_of(e.g));',
  '    vec3 c1 = rgb565(byte_of(e.b), byte_of(e.a));',
  '    float row = byte_of(q.y < 1.0 ? s.r : q.y < 2.0 ? s.g : q.y < 3.0 ? s.b : s.a);',
  '    float mul = q.x < 1.0 ? 1.0 : q.x < 2.0 ? 0.25 : q.x < 3.0 ? 0.0625 : 0.015625;',
  '    float shifted = floor(row * mul);',
  '    float sel = shifted - floor(shifted * 0.25) * 4.0;',
  '    float w = sel < 0.5 ? 0.0 : sel < 1.5 ? 1.0 : sel < 2.5 ? (1.0 / 3.0) : (2.0 / 3.0);',
  '    gl_FragColor = vec4(mix(c0, c1, w), u_opacity);',
  '})";',
  '}',
  '',
  'std::string wide_edge_block_shader()',
  '{',
  '    std::string s = edge_block_shader(true);',
  '    const size_t pos = s.find(crk::kMapLookup);',
  '    if (pos != std::string::npos)',
  '        s.replace(pos, std::strlen(crk::kMapLookup), kWideMapLookup);',
  '    return s;',
  '}',
  '',
  'std::string mask_block_shader(bool indexed)',
  '{',
  '    return std::string(kMaskBlockHeader) + (indexed ? kWideMapLookup : "vec2 map_block(vec2 b) { return b; }\\n") + kMaskBlockBody;',
  '}',
  ''
].join('\n');

function patchHostVideoMask(crDir) {
  // Keep kit/yuv_atlas.cpp and kit/block_pack.cpp 100% untouched so upstream TraceGpu
  // golden shader/call hashes match byte-for-byte; lazily compile dedicated mask shaders
  // only when a host requests mask_mode > 0 (matching Compositor::edge_effects()).

  // 1. src/video_layer.h: mask_mode & mask_feather + dedicated mask shaders + set_mask()
  const vlHPath = path.join(crDir, 'src', 'video_layer.h');
  let vlH = fs.readFileSync(vlHPath, 'utf8');
  if (vlH.indexOf('kMaskAtlasFragmentShader') === -1) {
    vlH = replaceExactOrThrow(
      vlH,
      [
        'struct VideoEdge {',
        '    uint32_t top = 0, bottom = 0, fade = 0, dim = 0, blur = 0;',
        '    bool on() const { return top || bottom; }',
        '    bool operator==(const VideoEdge &o) const',
        '    {',
        '        return top == o.top && bottom == o.bottom && fade == o.fade && dim == o.dim && blur == o.blur;',
        '    }',
        '    bool operator!=(const VideoEdge &o) const { return !(*this == o); }',
        '};'
      ].join('\n'),
      [
        'struct VideoEdge {',
        '    uint32_t top = 0, bottom = 0, fade = 0, dim = 0, blur = 0, mask_mode = 0, mask_feather = 52;',
        '    bool on() const { return top || bottom; }',
        '    bool has_mask() const { return mask_mode > 0; }',
        '    bool any() const { return on() || has_mask(); }',
        '    bool operator==(const VideoEdge &o) const',
        '    {',
        '        return top == o.top && bottom == o.bottom && fade == o.fade && dim == o.dim && blur == o.blur &&',
        '               mask_mode == o.mask_mode && mask_feather == o.mask_feather;',
        '    }',
        '    bool operator!=(const VideoEdge &o) const { return !(*this == o); }',
        '};'
      ].join('\n'),
      'src/video_layer.h VideoEdge'
    );
    vlH = replaceExactOrThrow(
      vlH,
      'extern const char *const kEdgeAtlasFragmentShader;\nstd::string edge_block_shader(bool indexed);',
      'extern const char *const kEdgeAtlasFragmentShader;\nstd::string edge_block_shader(bool indexed);\nextern const char *const kMaskAtlasFragmentShader;\nstd::string mask_block_shader(bool indexed);\nstd::string wide_map_block_shader();\nstd::string wide_edge_block_shader();',
      'src/video_layer.h mask shader decls'
    );
    vlH = replaceExactOrThrow(
      vlH,
      'bool set_edge(const VideoEdge &e, int atlas_effect, int block_effect);',
      'bool set_edge(const VideoEdge &e, int atlas_effect, int block_effect, int mask_atlas = 0, int mask_block = 0);',
      'src/video_layer.h set_edge decl'
    );
    vlH = replaceExactOrThrow(
      vlH,
      '    void make_edge_quads();\n    void drop_edge_quads();',
      '    void make_edge_quads();\n    void drop_edge_quads();\n    int mask_fx_[2] = {0, 0};\n    bool masked_quads_ = false;\n    void set_mask();',
      'src/video_layer.h set_mask'
    );
    fs.writeFileSync(vlHPath, vlH, 'utf8');
  }

  // 2. src/video_layer.cpp: define mask shaders, swap quads lazily on mask_mode > 0, skip occlude() when masked
  const vlCppPath = path.join(crDir, 'src', 'video_layer.cpp');
  let vlCpp = fs.readFileSync(vlCppPath, 'utf8');
  if (vlCpp.indexOf('kMaskAtlasFragmentShader') === -1) {
    vlCpp = replaceExactOrThrow(
      vlCpp,
      'VideoLayer::VideoLayer(uint32_t id, int target, uint64_t seq, crk::UploadPacer &pacer, int atlas_effect,',
      MASK_VIDEO_SHADERS_CPP + '\nVideoLayer::VideoLayer(uint32_t id, int target, uint64_t seq, crk::UploadPacer &pacer, int atlas_effect,',
      'src/video_layer.cpp mask shaders'
    );
    vlCpp = replaceExactOrThrow(
      vlCpp,
      'if (g_ && s.drawn && opaque_ && s.opacity * s.fade >= 1.0f && !s.turned)',
      'if (g_ && s.drawn && opaque_ && s.opacity * s.fade >= 1.0f && !s.turned && !edge_.has_mask())',
      'src/video_layer.cpp occlude'
    );
    vlCpp = replaceExactOrThrow(
      vlCpp,
      [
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
        '}'
      ].join('\n'),
      [
        'bool VideoLayer::make_atlas_quads(Graph *g)',
        '{',
        '    const Rect r = drawn_params().rect;',
        '    const float size[2] = {(float)p_.w, (float)p_.h}, zero = 0.0f;',
        '    const bool masked = edge_.has_mask() && mask_fx_[0] && (!p_.pan_blocks || mask_fx_[1]);',
        '    atlas_quad_ = g->quad(masked ? mask_fx_[0] : atlas_effect_, r);',
        '    bool ok = atlas_quad_ && g->turn(atlas_quad_, drawn_params().turn()) && g->texture(atlas_quad_, "u_image", atlas_buf_) &&',
        '              g->uniform(atlas_quad_, "u_size", size, 2) && g->uniform(atlas_quad_, "u_opacity", &zero, 1) &&',
        '              g->show(atlas_quad_, false) && g->order(atlas_quad_, order_);',
        '    if (ok && masked) {',
        '        const float mask[4] = {(float)edge_.mask_mode, (float)edge_.mask_feather, (float)r.x, (float)r.y};',
        '        const float mask_sz[2] = {(float)r.w, (float)r.h};',
        '        ok = g->uniform(atlas_quad_, "u_mask", mask, 4) && g->uniform(atlas_quad_, "u_mask_sz", mask_sz, 2);',
        '    }',
        '    masked_quads_ = ok && masked;',
        '    return ok;',
        '}',
        '',
        'bool VideoLayer::make_block_quads(Graph *g)',
        '{',
        '    const Rect r = drawn_params().rect;',
        '    const float size[2] = {(float)p_.w, (float)p_.h}, zero = 0.0f;',
        '    const bool masked = edge_.has_mask() && mask_fx_[0] && mask_fx_[1];',
        '    block_quad_ = g->quad(masked ? mask_fx_[1] : block_effect_, r);',
        '    bool ok = block_quad_ && g->turn(block_quad_, drawn_params().turn()) && g->texture(block_quad_, "u_image", block_buf_[0]) &&',
        '              (!dictionary_ || g->uniform(block_quad_, "u_indexed", &zero, 1)) &&',
        '              g->uniform(block_quad_, "u_size", size, 2) && g->uniform(block_quad_, "u_opacity", &zero, 1) &&',
        '              g->show(block_quad_, false) && g->order(block_quad_, order_ + 1);',
        '    if (ok && masked) {',
        '        const float mask[4] = {(float)edge_.mask_mode, (float)edge_.mask_feather, (float)r.x, (float)r.y};',
        '        const float mask_sz[2] = {(float)r.w, (float)r.h};',
        '        ok = g->uniform(block_quad_, "u_mask", mask, 4) && g->uniform(block_quad_, "u_mask_sz", mask_sz, 2);',
        '    }',
        '    if (!atlas_quad_)',
        '        masked_quads_ = ok && masked;',
        '    return ok;',
        '}',
        '',
        'void VideoLayer::set_mask()',
        '{',
        '    if (!g_ || !masked_quads_ || (!atlas_quad_ && !block_quad_))',
        '        return;',
        '    const Rect r = drawn_params().rect;',
        '    const float mask[4] = {(float)edge_.mask_mode, (float)edge_.mask_feather, (float)r.x, (float)r.y};',
        '    const float mask_sz[2] = {(float)r.w, (float)r.h};',
        '    if (atlas_quad_) {',
        '        g_->uniform(atlas_quad_, "u_mask", mask, 4);',
        '        g_->uniform(atlas_quad_, "u_mask_sz", mask_sz, 2);',
        '    }',
        '    if (block_quad_) {',
        '        g_->uniform(block_quad_, "u_mask", mask, 4);',
        '        g_->uniform(block_quad_, "u_mask_sz", mask_sz, 2);',
        '    }',
        '}',
        '',
        'void VideoLayer::drop_quads()',
        '{',
        '    if (atlas_quad_) g_->drop_quad(atlas_quad_);',
        '    if (block_quad_) g_->drop_quad(block_quad_);',
        '    drop_edge_quads();',
        '}',
        '',
        'bool VideoLayer::set_edge(const VideoEdge &e, int atlas_effect, int block_effect, int mask_atlas, int mask_block)',
        '{',
        '    if (e == edge_ && (!e.on() || (atlas_effect == edge_fx_[0] && block_effect == edge_fx_[1])) &&',
        '        (!e.has_mask() || (mask_atlas == mask_fx_[0] && mask_block == mask_fx_[1])))',
        '        return false;',
        '    edge_ = e;',
        '    edge_fx_[0] = atlas_effect;',
        '    edge_fx_[1] = block_effect;',
        '    mask_fx_[0] = mask_atlas;',
        '    mask_fx_[1] = mask_block;',
        '    if (g_) {',
        '        const bool want_mask = edge_.has_mask() && mask_fx_[0] && (!p_.pan_blocks || mask_fx_[1]);',
        '        if (want_mask != masked_quads_ && (atlas_quad_ || block_quad_)) {',
        '            if (atlas_quad_) {',
        '                g_->drop_quad(atlas_quad_);',
        '                atlas_quad_ = 0;',
        '            }',
        '            if (block_quad_) {',
        '                g_->drop_quad(block_quad_);',
        '                block_quad_ = 0;',
        '            }',
        '            if (!p_.always_packed && atlas_buf_)',
        '                make_atlas_quads(g_);',
        '            if (p_.pan_blocks && block_buf_[0]) {',
        '                make_block_quads(g_);',
        '                if (block_quad_)',
        '                    bank_quads(block_buf_[block_bank_]);',
        '            }',
        '            show_quads(blocks_shown_);',
        '            set_opacity();',
        '        } else if (masked_quads_) {',
        '            set_mask();',
        '        }',
        '        drop_edge_quads();',
        '        make_edge_quads();',
        '    }',
        '    return true;',
        '}'
      ].join('\n'),
      'src/video_layer.cpp quads/set_edge'
    );
    vlCpp = replaceExactOrThrow(
      vlCpp,
      '    blocks_shown_ = parked_ = false;',
      '    blocks_shown_ = parked_ = masked_quads_ = false;',
      'src/video_layer.cpp detach'
    );
    vlCpp = replaceExactOrThrow(
      vlCpp,
      '    if (edge_.on() && drawn_params().rect != edge_at_) {   /* the edge\'s quads and blur follow the rect */\n        drop_edge_quads();\n        make_edge_quads();\n    }\n    set_opacity();',
      '    if (edge_.on() && drawn_params().rect != edge_at_) {   /* the edge\'s quads and blur follow the rect */\n        drop_edge_quads();\n        make_edge_quads();\n    }\n    set_mask();\n    set_opacity();',
      'src/video_layer.cpp place'
    );
    fs.writeFileSync(vlCppPath, vlCpp, 'utf8');
  }

  // 3. src/compositor.h: lazy mask_fx_[3] & mask_effects() declaration
  const compHPath = path.join(crDir, 'src', 'compositor.h');
  let compH = fs.readFileSync(compHPath, 'utf8');
  if (compH.indexOf('mask_effects()') === -1) {
    compH = replaceExactOrThrow(
      compH,
      '    int edge_fx_[3] = {};   /* atlas, direct blocks, indexed blocks */\n    bool edge_tried_ = false;\n    bool edge_effects();',
      '    int edge_fx_[3] = {};   /* atlas, direct blocks, indexed blocks */\n    bool edge_tried_ = false;\n    bool edge_effects();\n    int mask_fx_[3] = {};   /* atlas, direct blocks, indexed blocks */\n    bool mask_tried_ = false;\n    bool mask_effects();',
      'src/compositor.h mask_effects'
    );
    fs.writeFileSync(compHPath, compH, 'utf8');
  }

  // 4. src/compositor.cpp: lazy mask_effects() compile/drop & propagate mask_mode/mask_feather
  const compPath = path.join(crDir, 'src', 'compositor.cpp');
  let comp = fs.readFileSync(compPath, 'utf8');
  if (comp.indexOf('Compositor::mask_effects()') === -1) {
    comp = replaceExactOrThrow(
      comp,
      '    for (int fx : edge_fx_)\n        if (fx) gpu_->drop_effect(fx);',
      '    for (int fx : edge_fx_)\n        if (fx) gpu_->drop_effect(fx);\n    for (int fx : mask_fx_)\n        if (fx) gpu_->drop_effect(fx);',
      'src/compositor.cpp dtor'
    );
    comp = replaceExactOrThrow(
      comp,
      '    return edge_fx_[0] != 0;\n}',
      [
        '    return edge_fx_[0] != 0;',
        '}',
        '',
        'bool Compositor::mask_effects()',
        '{',
        '    if (!mask_tried_) {',
        '        mask_tried_ = true;',
        '        std::string why;',
        '        if (!(mask_fx_[0] = gpu_->effect(kQuadVertexShader, kMaskAtlasFragmentShader, &why)))',
        '            log_warn("compositor: no mask for hosts: %s", why.c_str());',
        '        else if (!(mask_fx_[1] = gpu_->effect(kQuadVertexShader, mask_block_shader(false).c_str(), &why)))',
        '            log_warn("compositor: no mask for hosts\' packed videos: %s", why.c_str());',
        '        else if (!(mask_fx_[2] = gpu_->effect(kQuadVertexShader, mask_block_shader(true).c_str(), &why)))',
        '            log_warn("compositor: no mask for hosts\' indexed map videos: %s", why.c_str());',
        '    }',
        '    return mask_fx_[0] != 0 && mask_fx_[1] != 0 && mask_fx_[2] != 0;',
        '}'
      ].join('\n'),
      'src/compositor.cpp mask_effects'
    );
    comp = replaceExactOrThrow(
      comp,
      [
        '                if (ed.on() && !edge_effects())',
        '                    ed = VideoEdge();',
        '                auto *video = static_cast<VideoLayer *>(e.layer.get());',
        '                if (video->set_edge(ed, edge_fx_[0], edge_fx_[video->dictionary() ? 2 : 1])) {'
      ].join('\n'),
      [
        '                if (ed.on() && !edge_effects())',
        '                    ed.top = ed.bottom = ed.fade = ed.dim = ed.blur = 0;',
        '                if (ed.has_mask() && !mask_effects())',
        '                    ed.mask_mode = 0;',
        '                auto *video = static_cast<VideoLayer *>(e.layer.get());',
        '                if (video->set_edge(ed, edge_fx_[0], edge_fx_[video->dictionary() ? 2 : 1],',
        '                                    mask_fx_[0], mask_fx_[video->dictionary() ? 2 : 1])) {'
      ].join('\n'),
      'src/compositor.cpp arrange'
    );
    comp = replaceExactOrThrow(
      comp,
      'if (!h.shown || !h.edge.on() || x0 < h.rect.x',
      'if (!h.shown || !h.edge.any() || x0 < h.rect.x',
      'src/compositor.cpp scene host'
    );
    comp = replaceExactOrThrow(
      comp,
      'return lh && lh->host.edge.on() ? clamped(lh->host.edge) : VideoEdge();',
      'return lh && lh->host.edge.any() ? clamped(lh->host.edge) : VideoEdge();',
      'src/compositor.cpp layer host'
    );
    fs.writeFileSync(compPath, comp, 'utf8');
  }

  // 5. src/server.cpp: advertise host_mask=1 (+ Comfort Wings mask revision) & parse mask_mode / mask_feather in op_host()
  const srvPath = path.join(crDir, 'src', 'server.cpp');
  let srv = fs.readFileSync(srvPath, 'utf8');
  if (srv.indexOf('"host_mask"') === -1) {
    srv = replaceExactOrThrow(
      srv,
      '{"host_edge", "1"},',
      '{"host_edge", "1"},\n                                 {"host_mask", "1"},\n                                 {"host_mask_wings", "' + COMFORT_WINGS_MASK_REVISION + '"},',
      'src/server.cpp hello'
    );
    srv = replaceExactOrThrow(
      srv,
      [
        '    static const char *const edge_keys[] = {"edge_top", "edge_bottom", "edge_fade", "edge_dim", "edge_blur"};',
        '    static const double edge_max[] = {720, 720, 360, 4096, 32};',
        '    double ev[5] = {0, 0, 0, 0, 0};',
        '    for (size_t i = 0; i < 5; i++)'
      ].join('\n'),
      [
        '    static const char *const edge_keys[] = {"edge_top", "edge_bottom", "edge_fade", "edge_dim", "edge_blur", "mask_mode", "mask_feather"};',
        '    static const double edge_max[] = {720, 720, 360, 4096, 32, 4, 160};',
        '    double ev[7] = {0, 0, 0, 0, 0, 0, 52};',
        '    for (size_t i = 0; i < 7; i++)'
      ].join('\n'),
      'src/server.cpp edge_keys'
    );
    srv = replaceExactOrThrow(
      srv,
      '    h.edge.dim = (uint32_t)ev[3];\n    h.edge.blur = (uint32_t)ev[4];',
      '    h.edge.dim = (uint32_t)ev[3];\n    h.edge.blur = (uint32_t)ev[4];\n    h.edge.mask_mode = (uint32_t)ev[5];\n    h.edge.mask_feather = (uint32_t)ev[6];',
      'src/server.cpp host edge assign'
    );
    fs.writeFileSync(srvPath, srv, 'utf8');
  }
}

function patchCarplayPhysicalSize(wocDir) {
  const cpPath = path.join(wocDir, 'patch', 'carplay_patch.js');
  if (!fs.existsSync(cpPath)) return;
  let cp = fs.readFileSync(cpPath, 'utf8');
  if (cp.indexOf('COCKPIT_PROPORTIONAL_MM') === -1) {
    const proportionalSize = [
      '    /* COCKPIT_PROPORTIONAL_MM: keep ~200 PPI at 1632x720 (207x92mm) so iOS stays on @2x instead of @3x */',
      '    var mmw = (w === 1632 && h === 720) ? 207 : RES_DEFAULT.mmw;',
      '    var mmh = (w === 1632 && h === 720) ? 92 : RES_DEFAULT.mmh;'
    ];
    const legacyGeometry = '    var g = { w: w, h: h, mmw: RES_DEFAULT.mmw, mmh: RES_DEFAULT.mmh, safew: x1 - x0, safeh: y1 - y0, safex: x0, safey: y0 };';
    if (cp.indexOf(legacyGeometry) !== -1) {
      cp = replaceExactOrThrow(
        cp,
        legacyGeometry,
        proportionalSize.concat('    var g = { w: w, h: h, mmw: mmw, mmh: mmh, safew: x1 - x0, safeh: y1 - y0, safex: x0, safey: y0 };').join('\n'),
        'patch/carplay_patch.js resFor'
      );
      cp = replaceExactOrThrow(
        cp,
        '    var ours = g.mmw === RES_DEFAULT.mmw && g.mmh === RES_DEFAULT.mmh;',
        [
          '    var ours = (g.mmw === RES_DEFAULT.mmw && g.mmh === RES_DEFAULT.mmh) ||',
          '        (g.w === 1632 && g.h === 720 && g.mmw === 207 && g.mmh === 92);'
        ].join('\n'),
        'patch/carplay_patch.js resState'
      );
    } else {
      cp = replaceExactOrThrow(
        cp,
        '    var g = { w: w, h: h, mmw: RES_DEFAULT.mmw, mmh: RES_DEFAULT.mmh, safew: d.safew, safeh: d.safeh, safex: d.safex, safey: d.safey };',
        proportionalSize.concat('    var g = { w: w, h: h, mmw: mmw, mmh: mmh, safew: d.safew, safeh: d.safeh, safex: d.safex, safey: d.safey };').join('\n'),
        'patch/carplay_patch.js resFor'
      );
      cp = replaceExactOrThrow(
        cp,
        '    var ours = g.mmw === RES_DEFAULT.mmw && g.mmh === RES_DEFAULT.mmh;',
        [
          '    var ours = (g.mmw === RES_DEFAULT.mmw && g.mmh === RES_DEFAULT.mmh) ||',
          '        (g.w === 1632 && g.h === 720 && g.mmw === 207 && g.mmh === 92);'
        ].join('\n'),
        'patch/carplay_patch.js resState'
      );
    }
    fs.writeFileSync(cpPath, cp, 'utf8');
  }
}

function patchNativeMapZoom(wocDir) {
  const mfhPath = path.join(wocDir, 'src', 'map_feed.h');
  if (fs.existsSync(mfhPath)) {
    let mfh = fs.readFileSync(mfhPath, 'utf8');
    if (mfh.indexOf('COCKPIT_NATIVE_MAP_ZOOM') === -1) {
      mfh = replaceExactOrThrow(
        mfh,
        '    const char *unpacked_why_ = nullptr;   /* why always_packed did not apply, as last logged */',
        [
          '    const char *unpacked_why_ = nullptr;   /* why always_packed did not apply, as last logged */',
          '    /* COCKPIT_NATIVE_MAP_ZOOM */',
          '    uint32_t native_zoom_pct_ = 140;',
          '    int64_t last_zoom_check_ms_ = 0;'
        ].join('\n'),
        'waze-on-cluster/src/map_feed.h'
      );
      fs.writeFileSync(mfhPath, mfh, 'utf8');
    }
  }
  const mfPath = path.join(wocDir, 'src', 'map_feed.cpp');
  if (!fs.existsSync(mfPath)) return;
  let mf = fs.readFileSync(mfPath, 'utf8');
  if (mf.indexOf('COCKPIT_NATIVE_MAP_ZOOM') === -1) {
    mf = replaceExactOrThrow(
      mf,
      'const char *const kNotTaken = "the cluster renderer does not take it";\n\n}  // namespace',
      [
        'const char *const kNotTaken = "the cluster renderer does not take it";',
        '',
        'uint32_t read_cockpit_native_zoom_pct()',
        '{',
        '    static const char *const kPaths[] = {"/dev/shm/cockpit-native-zoom", "/tmp/cockpit-native-zoom"};',
        '    for (size_t i = 0; i < 2; i++) {',
        '        FILE *fp = std::fopen(kPaths[i], "r");',
        '        if (!fp)',
        '            continue;',
        '        unsigned val = 0;',
        '        const int ok = std::fscanf(fp, "%u", &val);',
        '        std::fclose(fp);',
        '        if (ok == 1 && val >= 100 && val <= 150)',
        '            return (uint32_t)val;',
        '    }',
        '    return 140;',
        '}',
        '',
        '}  // namespace'
      ].join('\n'),
      'waze-on-cluster/src/map_feed.cpp helper'
    );
    mf = replaceExactOrThrow(
      mf,
      [
        '        shape_.radius = cfg_.hud_round_corners ? (dh / 12 > 6 ? dh / 12 : 6) : 0;',
        '        shape_.black = cfg_.hud_black_background;',
        '    }'
      ].join('\n'),
      [
        '        shape_.radius = cfg_.hud_round_corners ? (dh / 12 > 6 ? dh / 12 : 6) : 0;',
        '        shape_.black = cfg_.hud_black_background;',
        '    /* COCKPIT_NATIVE_MAP_ZOOM */',
        '    } else if (cfg_.target == "map" && !cfg_.rect.set() && !hosted() && !layout() && cfg_.video.w > sw && cfg_.video.h > sh && sw >= 64 && sh >= 32) {',
        '        native_zoom_pct_ = read_cockpit_native_zoom_pct();',
        '        const uint32_t raw_cw = (uint32_t)(((uint64_t)cfg_.video.w * 100u + native_zoom_pct_ / 2u) / native_zoom_pct_);',
        '        const uint32_t cw = std::min(cfg_.video.w, std::max(sw, raw_cw & ~3u));',
        '        const uint32_t ch = std::min(cfg_.video.h, std::max(sh, (uint32_t)(((uint64_t)cw * sh + sw / 2u) / sw) & ~1u));',
        '        const uint32_t cx = ((cfg_.video.w - cw) / 2u) & ~1u;',
        '        const uint32_t cy = ((cfg_.video.h - ch) / 2u) & ~1u;',
        '        q.x += (q.w - sw) / 2;',
        '        q.y += (q.h - sh) / 2;',
        '        q.w = sw;',
        '        q.h = sh;',
        '        vo.w = sw;',
        '        vo.h = sh;',
        '        scaling_ = true;',
        '        shape_ = ScaleShape();',
        '        shape_.w = cfg_.video.w;',
        '        shape_.h = cfg_.video.h;',
        '        shape_.dw = sw;',
        '        shape_.dh = sh;',
        '        shape_.crop_x = cx;',
        '        shape_.crop_y = cy;',
        '        shape_.crop_w = cw;',
        '        shape_.crop_h = ch;',
        '        shape_.level_bits = cfg_.video.level_bits;',
        '        if (cfg_.vpp_scale)',
        '            part_ = OutputPart{cx, cy, cw, ch, sw, sh};',
        '    }'
      ].join('\n'),
      'waze-on-cluster/src/map_feed.cpp'
    );
    mf = replaceExactOrThrow(
      mf,
      '    send_pending(now_ms);\n    if (connected_ && !client_.connected()) {',
      [
        '    if (cfg_.target == "map" && !hosted() && layer_ && client_.connected() && now_ms - last_zoom_check_ms_ >= 500) {',
        '        last_zoom_check_ms_ = now_ms;',
        '        const uint32_t zpct = read_cockpit_native_zoom_pct();',
        '        if (zpct != native_zoom_pct_) {',
        '            log_info("render: native map zoom %u%% -> %u%%", native_zoom_pct_, zpct);',
        '            remake_layer();',
        '        }',
        '    }',
        '    send_pending(now_ms);',
        '    if (connected_ && !client_.connected()) {'
      ].join('\n'),
      'waze-on-cluster/src/map_feed.cpp poll'
    );
    fs.writeFileSync(mfPath, mf, 'utf8');
  }
}

function patchWazeNavVision(wocDir) {
  const visionSrcDir = path.join(__dirname, 'waze_nav');
  const srcH = path.join(visionSrcDir, 'src', 'waze_nav_vision.h');
  const srcCpp = path.join(visionSrcDir, 'src', 'waze_nav_vision.cpp');
  const testCpp = path.join(visionSrcDir, 'test', 'waze_nav_vision_test.cpp');
  if (!fs.existsSync(srcH) || !fs.existsSync(srcCpp) || !fs.existsSync(testCpp)) {
    throw new Error('Missing native/waze_nav sources required by patchWazeNavVision');
  }

  const wocSrcDir = path.join(wocDir, 'src');
  if (fs.existsSync(wocSrcDir)) {
    fs.copyFileSync(srcH, path.join(wocSrcDir, 'waze_nav_vision.h'));
    fs.copyFileSync(srcCpp, path.join(wocSrcDir, 'waze_nav_vision.cpp'));
  }
  const wocTestDir = path.join(wocDir, 'test');
  if (fs.existsSync(wocTestDir)) {
    fs.copyFileSync(testCpp, path.join(wocTestDir, 'waze_nav_vision_test.cpp'));
  }

  const mkPath = path.join(wocDir, 'Makefile');
  const keysPath = path.join(wocSrcDir, 'keys.cpp');
  const mainPath = path.join(wocSrcDir, 'main.cpp');
  const confPath = path.join(wocDir, 'waze-on-cluster.conf');
  if (!fs.existsSync(mkPath) || !fs.existsSync(keysPath) || !fs.existsSync(mainPath)) {
    return;
  }

  // The anchors are the parts of these lines that upstream releases have in common.
  let mk = fs.readFileSync(mkPath, 'utf8');
  if (mk.indexOf('waze_nav_vision.cpp') === -1) {
    mk = replaceExactOrThrow(
      mk,
      'src/guidance_link.cpp \\',
      'src/guidance_link.cpp src/waze_nav_vision.cpp \\',
      'waze-on-cluster/Makefile WOC_SRC'
    );
    mk = replaceExactOrThrow(
      mk,
      '$(BUILD)/host/turn_card_test $(BUILD)/host/route_box_test',
      '$(BUILD)/host/turn_card_test $(BUILD)/host/route_box_test $(BUILD)/host/waze_nav_vision_test',
      'waze-on-cluster/Makefile CPP_TESTS'
    );
    mk = replaceExactOrThrow(
      mk,
      '$(eval $(call host_test,guidance_hook,test/guidance_hook_test.cpp src/guidance_hook.cpp src/route_box.cpp))',
      [
        '$(eval $(call host_test,guidance_hook,test/guidance_hook_test.cpp src/guidance_hook.cpp src/route_box.cpp))',
        '',
        '$(BUILD)/host/waze_nav_vision_test: test/waze_nav_vision_test.cpp src/waze_nav_vision.cpp src/waze_nav_vision.h src/card_font.cpp src/card_font_data.cpp src/card_pack.cpp src/card_font.h $(CR)/src/log.cpp',
        '\tmkdir -p $(@D)',
        '\t$(CXX) $(CXXFLAGS) -Isrc -I$(CR)/src -o $@ test/waze_nav_vision_test.cpp src/waze_nav_vision.cpp src/card_font.cpp src/card_font_data.cpp src/card_pack.cpp $(CR)/src/log.cpp -lpthread'
      ].join('\n'),
      'waze-on-cluster/Makefile waze_nav_vision_test target'
    );
    fs.writeFileSync(mkPath, mk, 'utf8');
  }

  let keys = fs.readFileSync(keysPath, 'utf8');
  if (keys.indexOf('"waze_nav"') === -1) {
    keys = replaceExactOrThrow(
      keys,
      '    cfg->define("guidance", "1");',
      [
        '    cfg->define("guidance", "1");',
        '    cfg->define("waze_nav", "1");',
        '    cfg->define("waze_nav_fps", "4");',
        '    cfg->define("waze_templates_dir", "/var/opt/waze-on-cluster/hud-templates");',
        // Control files Cockpit+ writes: Waze reader (waze | off) and HUD map (allow | off)
        '    cfg->define("vision_mode_path", "/dev/shm/cockpit-vision-mode");',
        '    cfg->define("hud_map_mode_path", "/dev/shm/cockpit-hud-map");'
      ].join('\n'),
      'waze-on-cluster/src/keys.cpp define_keys'
    );
    fs.writeFileSync(keysPath, keys, 'utf8');
  }

  if (fs.existsSync(confPath)) {
    let conf = fs.readFileSync(confPath, 'utf8');
    if (!/^\s*waze_nav\s*=/m.test(conf)) {
      conf = conf.trimEnd() + '\n\n# --- Waze visual Turn Card & ETA extraction for Cockpit+ ---\nwaze_nav = 1\nwaze_nav_fps = 4\nwaze_templates_dir = /var/opt/waze-on-cluster/hud-templates\n';
    }
    if (!/^\s*vision_mode_path\s*=/m.test(conf)) {
      conf = conf.trimEnd() + '\n# Waze reader switch written by Cockpit+ (waze | off; missing, unknown or\n# not refreshed for over 10 s = off)\nvision_mode_path = /dev/shm/cockpit-vision-mode\n';
    }
    if (!/^\s*hud_map_mode_path\s*=/m.test(conf)) {
      conf = conf.trimEnd() + '\n# HUD map switch written by Cockpit+ (allow | off; missing, unknown or\n# not refreshed for over 10 s = allow)\nhud_map_mode_path = /dev/shm/cockpit-hud-map\n';
    }
    if (conf !== fs.readFileSync(confPath, 'utf8')) fs.writeFileSync(confPath, conf, 'utf8');
  }

  const mapFeedsHPath = path.join(wocSrcDir, 'map_feeds.h');
  const mapFeedsCppPath = path.join(wocSrcDir, 'map_feeds.cpp');
  if (fs.existsSync(mapFeedsHPath) && fs.existsSync(mapFeedsCppPath)) {
    let mfh = fs.readFileSync(mapFeedsHPath, 'utf8');
    if (mfh.indexOf('set_cockpit_hud_off') === -1) {
      mfh = replaceExactOrThrow(
        mfh,
        '    void set_bmw_route(bool on);',
        '    void set_bmw_route(bool on);\n    void set_cockpit_hud_off(bool off);',
        'waze-on-cluster/src/map_feeds.h set_cockpit_hud_off'
      );
      mfh = replaceExactOrThrow(
        mfh,
        '    bool bmw_route_ = false;',
        '    bool bmw_route_ = false;\n    bool cockpit_hud_off_ = false;',
        'waze-on-cluster/src/map_feeds.h cockpit_hud_off_'
      );
      fs.writeFileSync(mapFeedsHPath, mfh, 'utf8');
    }
    let mfc = fs.readFileSync(mapFeedsCppPath, 'utf8');
    if (mfc.indexOf('cockpit_hud_off_') === -1) {
      mfc = replaceExactOrThrow(
        mfc,
        'const bool cluster_on = cluster_on_ && !bmw_route_, hud_on = hud_on_ && !bmw_route_;',
        'const bool cluster_on = cluster_on_ && !bmw_route_, hud_on = hud_on_ && !bmw_route_ && !cockpit_hud_off_;',
        'waze-on-cluster/src/map_feeds.cpp follow'
      );
      mfc = replaceExactOrThrow(
        mfc,
        [
          'void MapFeeds::set_bmw_route(bool on)',
          '{',
          '    if (on == bmw_route_)',
          '        return;',
          '    bmw_route_ = on;',
          '    log_info(on ? "BMW\'s route guides: the map steps aside on the cluster and the HUD"',
          '                : "BMW\'s route ends: the map back where Show on puts it");',
          '    follow();',
          '}'
        ].join('\n'),
        [
          'void MapFeeds::set_bmw_route(bool on)',
          '{',
          '    if (on == bmw_route_)',
          '        return;',
          '    bmw_route_ = on;',
          '    log_info(on ? "BMW\'s route guides: the map steps aside on the cluster and the HUD"',
          '                : "BMW\'s route ends: the map back where Show on puts it");',
          '    follow();',
          '}',
          '',
          'void MapFeeds::set_cockpit_hud_off(bool off)',
          '{',
          '    if (off == cockpit_hud_off_)',
          '        return;',
          '    cockpit_hud_off_ = off;',
          '    log_info(off ? "Cockpit+: HUD map suppressed while HUD or HUD map is disabled"',
          '                 : "Cockpit+: HUD map allowed");',
          '    follow();',
          '}'
        ].join('\n'),
        'waze-on-cluster/src/map_feeds.cpp set_cockpit_hud_off'
      );
      fs.writeFileSync(mapFeedsCppPath, mfc, 'utf8');
    }
  }

  const mapFeedTestPath = path.join(wocTestDir, 'map_feed_test.cpp');
  if (fs.existsSync(mapFeedTestPath)) {
    let mft = fs.readFileSync(mapFeedTestPath, 'utf8');
    if (mft.indexOf('set_cockpit_hud_off') === -1) {
      mft = replaceExactOrThrow(
        mft,
        [
          '           !layer_on(0) && shown(2) && feeds.hud_feed()->scaled_frames() == 1 && !hud_px().empty());',
          '        feeds.set_cluster(true);',
          '        bpump(1500, &f6);'
        ].join('\n'),
        [
          '           !layer_on(0) && shown(2) && feeds.hud_feed()->scaled_frames() == 1 && !hud_px().empty());',
          '        feeds.set_cluster(true);',
          '        bpump(1500, &f6);',
          '        feeds.set_cockpit_hud_off(true);',
          '        bpump(1500, &f6);',
          '        ok("Cockpit+ HUD suppression drops the HUD feed while keeping cluster map and hud setting",',
          '           shown(0) && !layer_on(2) && feeds.status("decode").state == "showing" &&',
          '               feeds.status("decode").hud && feeds.status("decode").hud_state == "off");',
          '        feeds.set_cockpit_hud_off(false);',
          '        bpump(2500, &f6);',
          '        ok("Cockpit+ HUD restore brings the HUD feed back when Cluster + HUD is enabled",',
          '           shown(0) && shown(2) && feeds.status("decode").hud && feeds.status("decode").hud_state == "showing");'
        ].join('\n'),
        'waze-on-cluster/test/map_feed_test.cpp set_cockpit_hud_off'
      );
      fs.writeFileSync(mapFeedTestPath, mft, 'utf8');
    }
  }

  let main = fs.readFileSync(mainPath, 'utf8');
  if (main.indexOf('WazeNavExtractor') === -1) {
    main = replaceExactOrThrow(
      main,
      '#include "turn_card_setting.h"',
      '#include "turn_card_setting.h"\n#include "waze_nav_vision.h"',
      'waze-on-cluster/src/main.cpp include'
    );
    // 0.19.0 added guiding: Server's tick() is the only one with it
    const serverTick = main.includes('    void tick(int64_t now, bool guiding)')
      ? '    void tick(int64_t now, bool guiding)'
      : '    void tick(int64_t now)';
    main = replaceExactOrThrow(
      main,
      serverTick,
      '    bool someip_active() const { return choice_.shown().kind != Maneuver::None; }\n\n' + serverTick,
      'waze-on-cluster/src/main.cpp Server::someip_active'
    );
    // Upstream appends entries after it: anchor on this one alone
    main = replaceExactOrThrow(
      main,
      '{"always_packed", 0, 1}',
      '{"always_packed", 0, 1}, {"waze_nav", 0, 1}, {"waze_nav_fps", 0, 10}',
      'waze-on-cluster/src/main.cpp ranges'
    );
    main = replaceExactOrThrow(
      main,
      '    bool map_aa = false;   /* the map is Android Auto\'s, as far as can be told */',
      [
        '    bool map_aa = false;   /* the map is Android Auto\'s, as far as can be told */',
        '    WazeNavExtractor waze_nav(cfg.num("waze_nav") == 1, (int)cfg.num("waze_nav_fps"), cfg.str("waze_templates_dir"));',
        '    std::string last_waze_nav_json;',
        '    int64_t last_waze_nav_write = -1;',
        '    std::string vision_mode = "off";   /* waze | off */',
        '    int64_t last_cockpit_ctrl_read = -1;'
      ].join('\n'),
      'waze-on-cluster/src/main.cpp WazeNavExtractor init'
    );
    main = replaceExactOrThrow(
      main,
      '        if (producer.take(&frame, &id, &same, &part, &frame_w, &frame_h, &hud_part)) {',
      [
        '        if (producer.take(&frame, &id, &same, &part, &frame_w, &frame_h, &hud_part)) {',
        '            if (!same) {',
        '                const uint32_t fw = part.set() ? part.dw : (frame_w ? frame_w : vc.tex_width);',
        '                const uint32_t fh = part.set() ? part.dh : (frame_h ? frame_h : vc.tex_height);',
        '                if (fw > 0 && fh > 0 && frame.size() >= (size_t)fw * (fh + fh / 2))',
        '                    waze_nav.update_cluster_frame(frame.data(), (int)fw, (int)fh, now);',
        '            }'
      ].join('\n'),
      'waze-on-cluster/src/main.cpp producer.take'
    );
    // From waze-on-cluster 0.16.0 the card's manoeuvre can be the phone's own
    // (libwocpatch's guidance hook in carplay/aapd), not the SOME/IP route box.
    // The extractor must stand down only for route-box guidance: Waze on
    // CarPlay with an empty route box is the case Cockpit+ reads Waze for.
    const someipGuidedExpr = main.includes('guidance.on_hook()')
      ? 'guided && server.someip_active() && !guidance.on_hook()'
      : 'guided && server.someip_active()';
    main = replaceExactOrThrow(
      main,
      '        producer.retry_sources(now);',
      [
        '        producer.retry_sources(now);',
        '        const bool someip_guided = ' + someipGuidedExpr + ';',
        '        /* COCKPIT_VISION_MODE: Cockpit+ switches this reader and the HUD map through two small',
        '         * files, read every 500 ms. It rewrites them at least every 2 s; one not refreshed for',
        '         * over 10 s reads as reader off and HUD map allowed. */',
        '        if (last_cockpit_ctrl_read < 0 || now - last_cockpit_ctrl_read >= 500) {',
        '            last_cockpit_ctrl_read = now;',
        '            bool vm_stale = false;',
        '            const std::string vm = read_cockpit_vision_mode(cfg.str("vision_mode_path"), &vm_stale);',
        '            feed.set_cockpit_hud_off(read_cockpit_hud_map_mode(cfg.str("hud_map_mode_path")) == "off");',
        '            if (vm != vision_mode) {',
        '                log_info("waze_nav: vision mode %s -> %s%s", vision_mode.c_str(), vm.c_str(),',
        '                         vm_stale ? " (not refreshed by Cockpit+ for over 10 s)" : "");',
        '                vision_mode = vm;',
        '            }',
        '        }',
        '        if (vision_mode == "waze")',
        '            waze_nav.tick(live, someip_guided, now);',
        '        else',
        '            waze_nav.idle(now);',
        '        if (last_waze_nav_write < 0 || now - last_waze_nav_write >= 250) {',
        '            const std::string wnj = waze_nav.status_json(now);',
        '            if (last_waze_nav_write < 0 || wnj != last_waze_nav_json || (live && now - last_waze_nav_write >= 1000)) {',
        '                write_sibling_file(cfg.str("fifo_path"), "waze_nav.json", wnj);',
        '                last_waze_nav_json = wnj;',
        '                last_waze_nav_write = now;',
        '            }',
        '        }'
      ].join('\n'),
      'waze-on-cluster/src/main.cpp waze_nav tick'
    );
    fs.writeFileSync(mainPath, main, 'utf8');
  }
}

function patchClusterRenderPerf(crDir) {
  // 1. Generalize MapUpload dictionary compression from hardcoded 1088x480 to any supported
  //    size (including FullView 1632x540 and Comfort Wings 896x496), keeping static 1088x480
  //    constants intact for upstream unit tests.
  const muHPath = path.join(crDir, 'src', 'map_upload.h');
  const muCppPath = path.join(crDir, 'src', 'map_upload.cpp');
  if (fs.existsSync(muHPath) && fs.existsSync(muCppPath)) {
    let muH = fs.readFileSync(muHPath, 'utf8');
    if (muH.indexOf('COCKPIT_WIDE_MAP_UPLOAD') === -1) {
      muH = replaceExactOrThrow(
        muH,
        [
          '    static constexpr size_t kTable = 65536;',
          '    static constexpr size_t kRow = 544 * 4;',
          '    static constexpr size_t kIndices = 30 * kRow;',
          '    static constexpr size_t kBytes = 120 * kRow;',
          '',
          '    crk::UploadPlan plan(Bytes &blocks, unsigned bank, bool index);'
        ].join('\n'),
        [
          '    /* COCKPIT_WIDE_MAP_UPLOAD */',
          '    static constexpr size_t kTable = 65536;',
          '    static constexpr size_t kRow = 544 * 4;',
          '    static constexpr size_t kIndices = 30 * kRow;',
          '    static constexpr size_t kBytes = 120 * kRow;',
          '',
          '    explicit MapUpload(uint32_t w = 1088, uint32_t h = 480)',
          '        : bw_(w / 4), tex_w_(w / 2), row_((size_t)(w / 2) * 4),',
          '          indices_((size_t)((h / 4 + 3) / 4) * (size_t)(w / 2) * 4),',
          '          bytes_((size_t)(h / 4) * (size_t)(w / 2) * 4) {}',
          '    static bool supported(uint32_t w, uint32_t h)',
          '    {',
          '        const size_t bw = w / 4, bh = h / 4, idx_rows = (bh + 3) / 4;',
          '        return w >= 64 && h >= 32 && w % 8 == 0 && h % 4 == 0 && bh > idx_rows &&',
          '               bw * (bh - idx_rows) <= 65535;',
          '    }',
          '    uint32_t tex_w() const { return tex_w_; }',
          '    size_t row_bytes() const { return row_; }',
          '    size_t indices_bytes() const { return indices_; }',
          '    size_t total_bytes() const { return bytes_; }',
          '',
          '    crk::UploadPlan plan(Bytes &blocks, unsigned bank, bool index);'
        ].join('\n'),
        'src/map_upload.h MapUpload'
      );
      muH = replaceExactOrThrow(
        muH,
        '    Bank banks_[2];\n    Bytes dictionary_;',
        '    uint32_t bw_ = 272, tex_w_ = 544;\n    size_t row_ = kRow, indices_ = kIndices, bytes_ = kBytes;\n    Bank banks_[2];\n    Bytes dictionary_;',
        'src/map_upload.h fields'
      );
      fs.writeFileSync(muHPath, muH, 'utf8');
    }

    let muCpp = fs.readFileSync(muCppPath, 'utf8');
    if (muCpp.indexOf('COCKPIT_WIDE_MAP_UPLOAD') === -1) {
      muCpp = replaceExactOrThrow(
        muCpp,
        [
          'size_t MapUpload::encode(const Bytes &blocks, size_t limit)',
          '{',
          '    dictionary_.resize(kBytes);',
          '    lookup_.assign(kTable, 0);',
          '    size_t end = kIndices;',
          '    for (size_t i = 0; i < kBytes; i += 8) {',
          '        uint64_t key;',
          '        std::memcpy(&key, &blocks[i], 8);',
          '        uint16_t pos = (uint16_t)(((key ^ (key >> 31)) * 11400714819323198485ull) >> 48);',
          '        unsigned probes = 0;',
          '        while (lookup_[pos] && std::memcmp(&dictionary_[kIndices + (lookup_[pos] - 1) * 8], &blocks[i], 8)) {',
          '            if (++probes == 32)',
          '                return 0;',
          '            ++pos;',
          '        }',
          '        if (!lookup_[pos]) {',
          '            if (end + 8 > limit)',
          '                return 0;',
          '            lookup_[pos] = (uint16_t)((end - kIndices) / 8 + 1);',
          '            std::memcpy(&dictionary_[end], &blocks[i], 8);',
          '            end += 8;',
          '        }',
          '        const unsigned id = lookup_[pos] - 1;',
          '        dictionary_[i / 4] = (uint8_t)id;',
          '        dictionary_[i / 4 + 1] = (uint8_t)(id >> 8);',
          '    }',
          '    const size_t padded = (end + kRow - 1) / kRow * kRow;',
          '    std::fill(dictionary_.begin() + end, dictionary_.begin() + padded, 0);',
          '    return padded;',
          '}',
          '',
          '// A partial write addresses 8-byte blocks in the destination bank. An',
          '// indexed image can use a shorter prefix than its predecessor.',
          'static UploadPlan changes(const MapUpload::Bytes &before, const MapUpload::Bytes &after, size_t bytes)',
          '{',
          '    const uint32_t rows = (uint32_t)(bytes / MapUpload::kRow);',
          '    if (before.size() >= bytes) {',
          '        for (unsigned tile : {4u, 8u, 16u, 32u}) {',
          '            crk::UploadPlanner planner(272, rows, 8, tile, tile);',
          '            UploadPlan delta = planner.plan(before.data(), after.data(), 0, nullptr, nullptr, false);',
          '            if (delta.rects.size() > kMaxWrites)',
          '                continue;',
          '            for (PixelRect &r : delta.rects) {',
          '                r.x *= 2;',
          '                r.w *= 2;',
          '            }',
          '            if (delta.bytes + delta.rects.size() * kRectCost < bytes)',
          '                return delta;',
          '            break;',
          '        }',
          '    }',
          '    UploadPlan p;',
          '    p.bytes = bytes;',
          '    p.rects.push_back({0, 0, 544, rows});',
          '    return p;',
          '}',
          '',
          'UploadPlan MapUpload::plan(Bytes &blocks, unsigned bank, bool index)',
          '{',
          '    Bank &dst = banks_[bank];',
          '    UploadPlan p = changes(dst.bytes, blocks, kBytes);',
          '    const size_t cost = p.bytes + kRectCost * p.rects.size();',
          '    const size_t limit = std::min(cost - cost / 16, kBytes - kRow);',
          '    const size_t n = index && limit > kIndices ? encode(blocks, limit) : 0;',
          '    dst.indexed = n && n <= limit;',
          '    if (dst.indexed) {',
          '        p = changes(dst.bytes, dictionary_, n);',
          '        dictionary_.resize(n);',
          '        dst.bytes.swap(dictionary_);',
          '    } else {',
          '        dst.bytes.swap(blocks);',
          '    }',
          '    return p;',
          '}'
        ].join('\n'),
        [
          '/* COCKPIT_WIDE_MAP_UPLOAD */',
          'size_t MapUpload::encode(const Bytes &blocks, size_t limit)',
          '{',
          '    dictionary_.resize(bytes_);',
          '    const size_t idx_used = bytes_ / 4;',
          '    if (indices_ > idx_used)',
          '        std::fill(dictionary_.begin() + idx_used, dictionary_.begin() + indices_, 0);',
          '    lookup_.assign(kTable, 0);',
          '    size_t end = indices_;',
          '    for (size_t i = 0; i < bytes_; i += 8) {',
          '        uint64_t key;',
          '        std::memcpy(&key, &blocks[i], 8);',
          '        uint16_t pos = (uint16_t)(((key ^ (key >> 31)) * 11400714819323198485ull) >> 48);',
          '        unsigned probes = 0;',
          '        while (lookup_[pos] && std::memcmp(&dictionary_[indices_ + (lookup_[pos] - 1) * 8], &blocks[i], 8)) {',
          '            if (++probes == 32)',
          '                return 0;',
          '            ++pos;',
          '        }',
          '        if (!lookup_[pos]) {',
          '            if (end + 8 > limit)',
          '                return 0;',
          '            lookup_[pos] = (uint16_t)((end - indices_) / 8 + 1);',
          '            std::memcpy(&dictionary_[end], &blocks[i], 8);',
          '            end += 8;',
          '        }',
          '        const unsigned id = lookup_[pos] - 1;',
          '        dictionary_[i / 4] = (uint8_t)id;',
          '        dictionary_[i / 4 + 1] = (uint8_t)(id >> 8);',
          '    }',
          '    const size_t padded = (end + row_ - 1) / row_ * row_;',
          '    std::fill(dictionary_.begin() + end, dictionary_.begin() + padded, 0);',
          '    return padded;',
          '}',
          '',
          '// A partial write addresses 8-byte blocks in the destination bank. An',
          '// indexed image can use a shorter prefix than its predecessor.',
          'static UploadPlan changes(const MapUpload::Bytes &before, const MapUpload::Bytes &after, size_t bytes,',
          '                          uint32_t bw, uint32_t tex_w, size_t row_bytes)',
          '{',
          '    const uint32_t rows = (uint32_t)(bytes / row_bytes);',
          '    if (before.size() >= bytes) {',
          '        for (unsigned tile : {4u, 8u, 16u, 32u}) {',
          '            crk::UploadPlanner planner(bw, rows, 8, tile, tile);',
          '            UploadPlan delta = planner.plan(before.data(), after.data(), 0, nullptr, nullptr, false);',
          '            if (delta.rects.size() > kMaxWrites)',
          '                continue;',
          '            for (PixelRect &r : delta.rects) {',
          '                r.x *= 2;',
          '                r.w *= 2;',
          '            }',
          '            if (delta.bytes + delta.rects.size() * kRectCost < bytes)',
          '                return delta;',
          '            break;',
          '        }',
          '    }',
          '    UploadPlan p;',
          '    p.bytes = bytes;',
          '    p.rects.push_back({0, 0, tex_w, rows});',
          '    return p;',
          '}',
          '',
          'UploadPlan MapUpload::plan(Bytes &blocks, unsigned bank, bool index)',
          '{',
          '    Bank &dst = banks_[bank];',
          '    UploadPlan p = changes(dst.bytes, blocks, bytes_, bw_, tex_w_, row_);',
          '    const size_t cost = p.bytes + kRectCost * p.rects.size();',
          '    const size_t limit = std::min(cost - cost / 16, bytes_ - row_);',
          '    const size_t n = index && limit > indices_ ? encode(blocks, limit) : 0;',
          '    dst.indexed = n && n <= limit;',
          '    if (dst.indexed) {',
          '        p = changes(dst.bytes, dictionary_, n, bw_, tex_w_, row_);',
          '        dictionary_.resize(n);',
          '        dst.bytes.swap(dictionary_);',
          '    } else {',
          '        dst.bytes.swap(blocks);',
          '    }',
          '    return p;',
          '}'
        ].join('\n'),
        'src/map_upload.cpp MapUpload'
      );
      fs.writeFileSync(muCppPath, muCpp, 'utf8');
    }
  }

  // 2. VideoLayer: kPackThreads=2 (leave 2 cores free on 4-core MGU), generalized map_banks(),
  //    always_packed + map_updates dictionary compression, and 2-thread run-aware write_packed().
  const vlHPath = path.join(crDir, 'src', 'video_layer.h');
  if (fs.existsSync(vlHPath)) {
    let vlH = fs.readFileSync(vlHPath, 'utf8');
    if (vlH.indexOf('COCKPIT_CR_PERF') === -1 && vlH.indexOf('kPackThreads = 3;') !== -1) {
      vlH = replaceExactOrThrow(
        vlH,
        '    static const unsigned kPackThreads = 3;',
        '    /* COCKPIT_CR_PERF: 2 threads leave 2 cores free for waze-on-cluster and BMW HMI on 4-core MGU */\n    static const unsigned kPackThreads = 2;',
        'src/video_layer.h kPackThreads'
      );
      vlH = replaceExactOrThrow(
        vlH,
        '    bool map_banks() const { return p_.map_updates && p_.w == 1088 && p_.h == 480; }',
        '    bool map_banks() const { return p_.map_updates && MapUpload::supported(p_.w, p_.h); }',
        'src/video_layer.h map_banks'
      );
      fs.writeFileSync(vlHPath, vlH, 'utf8');
    }
  }

  const vlCppPath = path.join(crDir, 'src', 'video_layer.cpp');
  if (fs.existsSync(vlCppPath)) {
    let vlCpp = fs.readFileSync(vlCppPath, 'utf8');
    if (vlCpp.indexOf('COCKPIT_CR_PERF') === -1 && vlCpp.indexOf('VideoLayer::write_packed(') !== -1) {
      vlCpp = replaceExactOrThrow(
        vlCpp,
        '#include <algorithm>',
        '#include <algorithm>\n#include <condition_variable>\n#include <mutex>\n#include <system_error>\n#include <thread>',
        'src/video_layer.cpp includes'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        '      motion_(p.w, crk::atlas_height(p.h), 1, crk::kTileSize, crk::kTileSize, p.dirty_threshold, 0), dictionary_(dictionary)',
        '      motion_(p.w, crk::atlas_height(p.h), 1, crk::kTileSize, crk::kTileSize, p.dirty_threshold, 0), dictionary_(dictionary),\n      map_(p.w, p.h)',
        'src/video_layer.cpp ctor map_'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        [
          '    } else {',
          '        const uint32_t bw = crk::block_texels_w(p_.w), bh = crk::block_texels_h(p_.h);',
          '        good = (block_buf_[0] = g->buffer(TexFormat::RGBA8, bw, bh, Sampling::Nearest)) != 0;',
          '        good = good && make_block_quads(g);',
          '        block_bank_ = 0;',
          '    }'
        ].join('\n'),
        [
          '    } else {',
          '        const uint32_t bw = crk::block_texels_w(p_.w), bh = crk::block_texels_h(p_.h);',
          '        const int banks = dictionary_ ? 2 : 1;',
          '        for (int k = 0; k < banks && good; k++)',
          '            good = (block_buf_[k] = g->buffer(TexFormat::RGBA8, bw, bh, Sampling::Nearest)) != 0;',
          '        good = good && make_block_quads(g);',
          '        block_bank_ = 0;',
          '    }'
        ].join('\n'),
        'src/video_layer.cpp attach always_packed banks'
      );
      const partialPoolCpp = [
        '/* COCKPIT_CR_PERF: 2-thread run-aware partial block packer for write_packed() */',
        'namespace {',
        'class PartialPackPool {',
        'public:',
        '    ~PartialPackPool()',
        '    {',
        '        {',
        '            std::lock_guard<std::mutex> lk(mu_);',
        '            stop_ = true;',
        '        }',
        '        cv_work_.notify_all();',
        '        if (worker_.joinable())',
        '            worker_.join();',
        '    }',
        '    void run(const uint8_t *src, uint32_t w, uint32_t h, const uint8_t *mask, uint8_t *dst)',
        '    {',
        '        const uint32_t bh = h / 4;',
        '        if (bh < 4) {',
        '            pack_span(src, w, h, mask, dst, 0, bh);',
        '            return;',
        '        }',
        '        std::lock_guard<std::mutex> call_lk(call_mu_);',
        '        if (!started_) {',
        '            started_ = true;',
        '            try {',
        '                worker_ = std::thread([this] { loop(); });',
        '            } catch (const std::system_error &) {}',
        '        }',
        '        if (!worker_.joinable()) {',
        '            pack_span(src, w, h, mask, dst, 0, bh);',
        '            return;',
        '        }',
        '        const uint32_t mid = bh / 2;',
        '        {',
        '            std::lock_guard<std::mutex> lk(mu_);',
        '            src_ = src; w_ = w; h_ = h; mask_ = mask; dst_ = dst;',
        '            by0_ = mid; by1_ = bh;',
        '            busy_ = true;',
        '            gen_++;',
        '        }',
        '        cv_work_.notify_one();',
        '        pack_span(src, w, h, mask, dst, 0, mid);',
        '        std::unique_lock<std::mutex> lk(mu_);',
        '        cv_done_.wait(lk, [this] { return !busy_; });',
        '    }',
        '    static void pack_span(const uint8_t *src, uint32_t w, uint32_t h, const uint8_t *mask, uint8_t *dst,',
        '                          uint32_t by0, uint32_t by1)',
        '    {',
        '        const uint32_t bw = w / 4;',
        '        for (uint32_t by = by0; by < by1; by++) {',
        '            const uint8_t *row = mask + (size_t)by * bw;',
        '            uint32_t bx = 0;',
        '            while (bx < bw) {',
        '                while (bx < bw && !row[bx])',
        '                    bx++;',
        '                if (bx >= bw)',
        '                    break;',
        '                const uint32_t x0 = bx;',
        '                while (bx < bw) {',
        '                    while (bx < bw && row[bx])',
        '                        bx++;',
        '                    uint32_t gap = 0;',
        '                    while (bx + gap < bw && !row[bx + gap] && gap <= 4)',
        '                        gap++;',
        '                    if (gap <= 4 && bx + gap < bw)',
        '                        bx += gap;',
        '                    else',
        '                        break;',
        '                }',
        '                crk::pack_block_rect(src, w, h, x0, by, bx, by + 1, dst + ((size_t)by * bw + x0) * 8);',
        '            }',
        '        }',
        '    }',
        'private:',
        '    void loop()',
        '    {',
        '        uint64_t seen = 0;',
        '        for (;;) {',
        '            const uint8_t *src = nullptr, *mask = nullptr;',
        '            uint8_t *dst = nullptr;',
        '            uint32_t w = 0, h = 0, by0 = 0, by1 = 0;',
        '            {',
        '                std::unique_lock<std::mutex> lk(mu_);',
        '                cv_work_.wait(lk, [this, seen] { return stop_ || gen_ != seen; });',
        '                if (stop_)',
        '                    return;',
        '                seen = gen_;',
        '                src = src_; w = w_; h = h_; mask = mask_; dst = dst_; by0 = by0_; by1 = by1_;',
        '            }',
        '            pack_span(src, w, h, mask, dst, by0, by1);',
        '            {',
        '                std::lock_guard<std::mutex> lk(mu_);',
        '                busy_ = false;',
        '            }',
        '            cv_done_.notify_one();',
        '        }',
        '    }',
        '    std::mutex call_mu_, mu_;',
        '    std::condition_variable cv_work_, cv_done_;',
        '    std::thread worker_;',
        '    bool started_ = false, stop_ = false, busy_ = false;',
        '    uint64_t gen_ = 0;',
        '    const uint8_t *src_ = nullptr, *mask_ = nullptr;',
        '    uint8_t *dst_ = nullptr;',
        '    uint32_t w_ = 0, h_ = 0, by0_ = 0, by1_ = 0;',
        '};',
        'PartialPackPool &partial_pack_pool() { static PartialPackPool p; return p; }',
        '}  // namespace',
        ''
      ].join('\n');
      vlCpp = replaceExactOrThrow(
        vlCpp,
        'size_t VideoLayer::write_packed(const std::vector<PixelRect> &rects, bool whole, bool fill, bool *written)',
        partialPoolCpp + 'size_t VideoLayer::write_packed(const std::vector<PixelRect> &rects, bool whole, bool fill, bool *written)',
        'src/video_layer.cpp partial pool'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        [
          '    /* Into packed_: all of it on the packing threads, else each row\'s',
          '     * marked blocks from the first to the last, its rows converted once. */',
          '    if (out.size() == 1 && out[0].w == bw && out[0].h == bh) {',
          '        crk::pack_blocks(src, p_.w, p_.h, packed_.data(), kPackThreads, times_ ? &helpers_ns : nullptr);',
          '    } else {',
          '        for (uint32_t by = 0; by < bh; by++) {',
          '            const uint8_t *row = block_mask_.data() + (size_t)by * bw;',
          '            uint32_t x0 = 0, x1 = bw;',
          '            while (x0 < bw && !row[x0])',
          '                x0++;',
          '            while (x1 > x0 && !row[x1 - 1])',
          '                x1--;',
          '            if (x0 < x1)',
          '                crk::pack_block_rect(src, p_.w, p_.h, x0, by, x1, by + 1, packed_.data() + ((size_t)by * bw + x0) * 8);',
          '        }',
          '    }'
        ].join('\n'),
        [
          '    /* Into packed_: full frame on PackPool, partial frames with >=256 dirty blocks',
          '     * across 2 threads skipping unchanged interior runs. */',
          '    if (out.size() == 1 && out[0].w == bw && out[0].h == bh) {',
          '        crk::pack_blocks(src, p_.w, p_.h, packed_.data(), kPackThreads, times_ ? &helpers_ns : nullptr);',
          '    } else {',
          '        size_t marked_blocks = 0;',
          '        for (const PixelRect &b : out)',
          '            marked_blocks += (size_t)b.w * b.h;',
          '        if (marked_blocks >= 256)',
          '            partial_pack_pool().run(src, p_.w, p_.h, block_mask_.data(), packed_.data());',
          '        else',
          '            PartialPackPool::pack_span(src, p_.w, p_.h, block_mask_.data(), packed_.data(), 0, bh);',
          '    }'
        ].join('\n'),
        'src/video_layer.cpp write_packed parallel'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        'staged_.small_motion = m.bytes <= MapUpload::kIndices;',
        'staged_.small_motion = m.bytes <= map_.indices_bytes();',
        'src/video_layer.cpp small_motion'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        [
          '    if (p_.always_packed) {',
          '        /* the blocks that changed, the buffer whole when stale */',
          '        staged_.packed = true;',
          '        staged_.raw = staged_.accepted = write_packed(staged_.rects, whole, buffer_stale_, &written);',
          '    } else {'
        ].join('\n'),
        [
          '    if (p_.always_packed && dictionary_ && (whole || map_.indexed(block_bank_) || raw > map_.indices_bytes())) {',
          '        const Stage st = stage_blocks(now_ms, fresh);',
          '        if (st == Stage::Wrote) {',
          '            planned_hidden(true);',
          '            if (uncover)',
          '                uncovers_++;',
          '        }',
          '        return st;',
          '    }',
          '    if (p_.always_packed) {',
          '        /* the blocks that changed, the buffer whole when stale */',
          '        staged_.packed = true;',
          '        staged_.raw = staged_.accepted = write_packed(staged_.rects, whole, buffer_stale_, &written);',
          '        if (map_banks())',
          '            map_.commit(block_bank_, false);',
          '    } else {'
        ].join('\n'),
        'src/video_layer.cpp always_packed dictionary'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        '            map_.pixels(staged_.next_bank).data(), 544, 4, plan.rects, &rect_scratch_,',
        '            map_.pixels(staged_.next_bank).data(), map_.tex_w(), 4, plan.rects, &rect_scratch_,',
        'src/video_layer.cpp stage_blocks tex_w'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        [
          '    if (s.kind == Kind::Blocks) {',
          '        block_bank_ = s.next_bank;',
          '        if (p_.map_updates)'
        ].join('\n'),
        [
          '    if (s.kind == Kind::Blocks) {',
          '        block_bank_ = s.next_bank;',
          '        if (p_.always_packed) {',
          '            shown_.swap(front_);',
          '            front_stale_ = true;',
          '            planner_.reset();',
          '            buffer_stale_ = false;',
          '            first_ = false;',
          '            packed_writes_++;',
          '            shown_ms_ = front_ms_;',
          '            front_pending_ = false;',
          '            return;',
          '        }',
          '        if (p_.map_updates)'
        ].join('\n'),
        'src/video_layer.cpp committed always_packed blocks'
      );
      vlCpp = replaceExactOrThrow(
        vlCpp,
        '    if (p_.always_packed)\n        return block_buf_[0] ? b : 0;',
        '    if (p_.always_packed)\n        return (block_buf_[0] ? b : 0) + (block_buf_[1] ? b : 0);',
        'src/video_layer.cpp buffer_bytes'
      );
      fs.writeFileSync(vlCppPath, vlCpp, 'utf8');
    }
  }

  // 3. Compositor: enable MapUpload dictionary for all supported sizes (including 1632x540
  //    and always_packed + map_updates) while keeping 1088x480 on untouched crk::map_block_shader().
  const compHPath = path.join(crDir, 'src', 'compositor.h');
  const compPath = path.join(crDir, 'src', 'compositor.cpp');
  if (fs.existsSync(compHPath) && fs.existsSync(compPath)) {
    let compH = fs.readFileSync(compHPath, 'utf8');
    if (compH.indexOf('wide_map_fx_') === -1 && compH.indexOf('int map_fx_ = 0;') !== -1) {
      compH = replaceExactOrThrow(
        compH,
        '    int map_fx_ = 0;\n    bool map_tried_ = false;',
        '    int map_fx_ = 0;\n    bool map_tried_ = false;\n    int wide_map_fx_ = 0, wide_edge_fx_ = 0;\n    bool wide_map_tried_ = false;',
        'src/compositor.h wide_map_fx_'
      );
      fs.writeFileSync(compHPath, compH, 'utf8');
    }
    let comp = fs.readFileSync(compPath, 'utf8');
    if (comp.indexOf('wide_map_fx_') === -1 && comp.indexOf('if (map_fx_) gpu_->drop_effect(map_fx_);') !== -1) {
      comp = replaceExactOrThrow(
        comp,
        '    if (map_fx_) gpu_->drop_effect(map_fx_);',
        '    if (map_fx_) gpu_->drop_effect(map_fx_);\n    if (wide_map_fx_) gpu_->drop_effect(wide_map_fx_);\n    if (wide_edge_fx_) gpu_->drop_effect(wide_edge_fx_);',
        'src/compositor.cpp dtor wide_map_fx_'
      );
      comp = replaceExactOrThrow(
        comp,
        [
          '    const bool map = vp.map_updates && pan && !packed_only && vp.w == 1088 && vp.h == 480;',
          '    const size_t bytes = atlas * (packed_only ? 3 : 4) + (pan ? crk::block_bytes(vp.w, vp.h) : 0) +',
          '                         (map ? 3 * MapUpload::kBytes + 2 * MapUpload::kTable : 0);',
          '    const uint32_t id = admit(owner, target, (int64_t)bytes + (int64_t)composites - (int64_t)now_composites, err);',
          '    if (!id)',
          '        return 0;',
          '    Entry &e = layers_[id];',
          '    if (map && !map_tried_) {',
          '        map_tried_ = true;',
          '        std::string why;',
          '        map_fx_ = gpu_->effect(kQuadVertexShader, crk::map_block_shader().c_str(), &why);',
          '        if (map_fx_)',
          '            edge_fx_[2] = gpu_->effect(kQuadVertexShader, edge_block_shader(true).c_str(), &why);',
          '        if (!edge_fx_[2])',
          '            log_warn("map dictionary unavailable: %s", why.c_str());',
          '    }',
          '    const bool indexed = map && map_fx_ && edge_fx_[2];',
          '    VideoLayer *v = new VideoLayer(id, target, ++seq_, pacer_for(target), atlas_fx_, indexed ? map_fx_ : block_fx_,',
          '                                   vp, now_ms, indexed);'
        ].join('\n'),
        [
          '    const bool map = vp.map_updates && pan && MapUpload::supported(vp.w, vp.h);',
          '    const size_t map_bytes = map ? crk::block_bytes(vp.w, vp.h) : 0;',
          '    const size_t bytes = atlas * (packed_only ? 3 : 4) + (pan ? crk::block_bytes(vp.w, vp.h) : 0) +',
          '                         (map ? 3 * map_bytes + 2 * MapUpload::kTable : 0);',
          '    const uint32_t id = admit(owner, target, (int64_t)bytes + (int64_t)composites - (int64_t)now_composites, err);',
          '    if (!id)',
          '        return 0;',
          '    Entry &e = layers_[id];',
          '    const bool wide_map = map && (vp.w != 1088 || vp.h != 480);',
          '    if (map && !wide_map && !map_tried_) {',
          '        map_tried_ = true;',
          '        std::string why;',
          '        map_fx_ = gpu_->effect(kQuadVertexShader, crk::map_block_shader().c_str(), &why);',
          '        if (map_fx_)',
          '            edge_fx_[2] = gpu_->effect(kQuadVertexShader, edge_block_shader(true).c_str(), &why);',
          '        if (!edge_fx_[2])',
          '            log_warn("map dictionary unavailable: %s", why.c_str());',
          '    }',
          '    if (wide_map && !wide_map_tried_) {',
          '        wide_map_tried_ = true;',
          '        std::string why;',
          '        wide_map_fx_ = gpu_->effect(kQuadVertexShader, wide_map_block_shader().c_str(), &why);',
          '        if (wide_map_fx_)',
          '            wide_edge_fx_ = gpu_->effect(kQuadVertexShader, wide_edge_block_shader().c_str(), &why);',
          '        if (!wide_edge_fx_)',
          '            log_warn("wide map dictionary unavailable: %s", why.c_str());',
          '    }',
          '    const bool indexed = wide_map ? (wide_map_fx_ && wide_edge_fx_) : (map && map_fx_ && edge_fx_[2]);',
          '    const int bfx = indexed ? (wide_map ? wide_map_fx_ : map_fx_) : block_fx_;',
          '    VideoLayer *v = new VideoLayer(id, target, ++seq_, pacer_for(target), atlas_fx_, bfx,',
          '                                   vp, now_ms, indexed);'
        ].join('\n'),
        'src/compositor.cpp add_video wide_map'
      );
      comp = replaceExactOrThrow(
        comp,
        [
          '                if (video->set_edge(ed, edge_fx_[0], edge_fx_[video->dictionary() ? 2 : 1],',
          '                                    mask_fx_[0], mask_fx_[video->dictionary() ? 2 : 1])) {'
        ].join('\n'),
        [
          '                const bool wide_idx = video->dictionary() && (video->video().w != 1088 || video->video().h != 480);',
          '                const int efx_blk = video->dictionary() ? (wide_idx ? wide_edge_fx_ : edge_fx_[2]) : edge_fx_[1];',
          '                if (video->set_edge(ed, edge_fx_[0], efx_blk,',
          '                                    mask_fx_[0], mask_fx_[video->dictionary() ? 2 : 1])) {'
        ].join('\n'),
        'src/compositor.cpp arrange wide_edge_fx_'
      );
      fs.writeFileSync(compPath, comp, 'utf8');
    }
  }
}

function patchWazePerf(wocDir) {
  // 1. Batch PacketQueue::push() wakeups: notify consumer only on 0 -> 1 transition (~90% fewer futex wakes)
  const pqPath = path.join(wocDir, 'src', 'packet_queue.h');
  if (fs.existsSync(pqPath)) {
    let pq = fs.readFileSync(pqPath, 'utf8');
    if (pq.indexOf('COCKPIT_PQ_BATCH_WAKE') === -1) {
      pq = replaceExactOrThrow(
        pq,
        [
          '        const int64_t now = now_us();',
          '        {',
          '            std::lock_guard<std::mutex> lock(mutex_);',
          '            while (count_ > 0 && (count_ == slots_.size() || bytes_ + len > max_bytes_))',
          '                drop_oldest();',
          '            if (len > max_bytes_ || slots_.empty()) {',
          '                carry_++;',
          '                overflows_++;',
          '                return;',
          '            }',
          '            Packet &p = slots_[(head_ + count_) % slots_.size()];',
          '            if (p.data.capacity() == 0 && !free_.empty()) {',
          '                p.data = std::move(free_.back());',
          '                free_.pop_back();',
          '            }',
          '            p.data.assign(data, data + len);',
          '            p.source = source;',
          '            p.dropped = carry_;',
          '            p.frame_start = frame_start;',
          '            p.arrived_us = now;',
          '            carry_ = 0;',
          '            count_++;',
          '            bytes_ += len;',
          '            starts_ += frame_start;',
          '            if (count_ > high_)',
          '                high_ = count_;',
          '        }',
          '        cv_.notify_one();'
        ].join('\n'),
        [
          '        const int64_t now = now_us();',
          '        bool notify = false;',
          '        {',
          '            std::lock_guard<std::mutex> lock(mutex_);',
          '            while (count_ > 0 && (count_ == slots_.size() || bytes_ + len > max_bytes_))',
          '                drop_oldest();',
          '            if (len > max_bytes_ || slots_.empty()) {',
          '                carry_++;',
          '                overflows_++;',
          '                return;',
          '            }',
          '            Packet &p = slots_[(head_ + count_) % slots_.size()];',
          '            if (p.data.capacity() == 0 && !free_.empty()) {',
          '                p.data = std::move(free_.back());',
          '                free_.pop_back();',
          '            }',
          '            p.data.assign(data, data + len);',
          '            p.source = source;',
          '            p.dropped = carry_;',
          '            p.frame_start = frame_start;',
          '            p.arrived_us = now;',
          '            carry_ = 0;',
          '            count_++;',
          '            bytes_ += len;',
          '            starts_ += frame_start;',
          '            if (count_ > high_)',
          '                high_ = count_;',
          '            /* COCKPIT_PQ_BATCH_WAKE: only wake decode thread on empty -> non-empty transition */',
          '            notify = count_ == 1;',
          '        }',
          '        if (notify)',
          '            cv_.notify_one();'
        ].join('\n'),
        'waze-on-cluster/src/packet_queue.h push'
      );
      fs.writeFileSync(pqPath, pq, 'utf8');
    }
  }

  // 2. Fix active poll rate when cluster and HUD are both off on iDrive 7 (1000 ms instead of 250 ms)
  const mainPath = path.join(wocDir, 'src', 'main.cpp');
  if (fs.existsSync(mainPath)) {
    let main = fs.readFileSync(mainPath, 'utf8');
    const oldActive = 'active = live || control.owner_fd() >= 0 || (fs.state != "idle" && !(id8 && fs.state == "off")) ||';
    if (main.indexOf(oldActive) !== -1) {
      main = replaceExactOrThrow(
        main,
        oldActive,
        'active = live || control.owner_fd() >= 0 || (fs.state != "idle" && fs.state != "off") ||',
        'waze-on-cluster/src/main.cpp active off poll'
      );
      fs.writeFileSync(mainPath, main, 'utf8');
    }
  }
}

function patchIdriveApps(rootDir) {
  const crDir = path.join(rootDir, 'native', 'cluster-render');
  const wocDir = path.join(rootDir, 'native', 'waze-on-cluster');
  const wocAppDir = path.join(rootDir, 'apps', 'robertn_waze_cluster');

  // 1. Unlock native 1632x720 map texture ceiling while keeping 1088x480 map_quad default
  patchMapGeometry(crDir);
  // 1b. Embed alpha-cutout dial/bezel mask + discard directly in video shaders so KOMBI4 dials stay 100% intact
  patchHostVideoMask(crDir);
  // 1c. Generalize MapUpload dictionary compression to FullView 1632x540 & parallelize write_packed()
  patchClusterRenderPerf(crDir);

  // 2. Bump cluster-render SemVer cleanly (> 2.0.29 forks) & ensure uninstallable in MGU Store
  const crCompPath = path.join(crDir, 'component.json');
  const crComp = JSON.parse(fs.readFileSync(crCompPath, 'utf8'));
  crComp.version = COCKPIT_PACKAGE_VERSIONS.clusterRender;
  crComp.uninstallable = true;
  fs.writeFileSync(crCompPath, JSON.stringify(crComp, null, 2) + '\n', 'utf8');

  // 2b. The upload budget holds at most upload_burst_ms of its rate. At 5500 KB/s, upstream's 250 ms
  // (1.4 MB) fits an exact 1632x540 FullView picture (1.32 MB), which video_layer.cpp sends instead of
  // packed blocks whenever a moving map leaves that much budget over: ~240 ms on the link, with the
  // packed pictures queued behind it. 100 ms (563 KB) is below every host's exact picture (Comfort
  // Wings 667 KB, the stock 1088x480 slot 783 KB), so a moving map stays packed and the exact
  // picture comes back in strips once it stops.
  const crConfPath = path.join(crDir, 'cluster-render.conf');
  fs.writeFileSync(crConfPath, setIniLine(fs.readFileSync(crConfPath, 'utf8'), 'upload_burst_ms', '100'), 'utf8');

  // 3. Configure waze-on-cluster defaults for crisp 1632x720 hosted FullView & engine-off standby keep-alive (keep opt-in keys = 0 for opt_in_test)
  const wocConfPath = path.join(wocDir, 'waze-on-cluster.conf');
  let wocConf = fs.readFileSync(wocConfPath, 'utf8');
  wocConf = setIniLine(wocConf, 'tex_size', '1632x720');
  wocConf = setIniLine(wocConf, 'idle_ms', '600000');
  wocConf = setIniLine(wocConf, 'stall_ms', '60000');
  // pan_blocks 1 (upstream's default): an update the upload budget can't carry exact goes as 4x4 blocks
  // (a third of the bytes) and the exact picture follows. With 0 (bmw-apps v0.9.31, v0.9.35-0.9.36 here)
  // every 1632x540 hosted update waited for ~1.3 MB of budget: a moving FullView map managed ~4 updates/s.
  wocConf = setIniLine(wocConf, 'pan_blocks', '1');
  // Live MGU A/B test on 1632x540 FullView: upstream defaults (2 / 8 / 1000) drop static
  // cluster-render CPU by ~35% and static KOMBI uploads by ~96% vs bmw-apps' 0 / 4 / 250.
  wocConf = setIniLine(wocConf, 'tex_level_bits', '2');
  wocConf = setIniLine(wocConf, 'dirty_threshold', '8');
  wocConf = setIniLine(wocConf, 'dirty_settle_ms', '1000');
  // 20 fps matches FullView 1632x540 dictionary-compressed throughput while cutting VPP/pack/diff CPU ~33% vs 30 fps.
  wocConf = setIniLine(wocConf, 'target_fps', '20');
  wocConf = setIniLine(wocConf, 'picture_fps', '20');
  fs.writeFileSync(wocConfPath, wocConf, 'utf8');

  // 3b. Scale/crop unhosted 1632x720 frame with live 1.0x..1.5x centered zoom in native 1088x480 mode
  patchNativeMapZoom(wocDir);
  // 3c. Scale CarPlay physical mm proportionally with --res so 1632x720 stays at ~200 PPI (@2x, never @3x)
  patchCarplayPhysicalSize(wocDir);
  // 3d. Embed Waze Turn Card & ETA Pill center-screen + cluster-map visual extractor (`waze_nav.json`)
  patchWazeNavVision(wocDir);
  // 3e. Batch PacketQueue wakeups & fix idle/off poll interval on iDrive 7
  patchWazePerf(wocDir);

  // 4. Patch patchd.js so --panel high defaults to 1632x720 when waze-on-cluster.conf sets tex_size = 1632x720
  // (Leaving mock unit tests without that conf expecting 1088x480 passing 100%)
  const patchdPath = path.join(wocDir, 'patch', 'patchd.js');
  let patchd = fs.readFileSync(patchdPath, 'utf8');
  if (patchd.indexOf('COCKPIT_FULLVIEW_RES') === -1) {
    const fullviewHelpers = [
        'function cockpitFullviewResArgs() {',
        '    try {',
        "        var cf = fs.existsSync('/var/opt/waze-on-cluster/current/waze-on-cluster.conf')",
        "            ? '/var/opt/waze-on-cluster/current/waze-on-cluster.conf'",
        "            : '/var/opt/waze-on-cluster/waze-on-cluster.conf';",
        "        if (fs.existsSync(cf) && /^\\s*tex_size\\s*=\\s*1632x720\\b/m.test(fs.readFileSync(cf, 'utf8'))) {",
        "            return ['--res', '1632x720', '--safe', '560x500+536+110'];",
        '        }',
        '    } catch (e) {}',
        '    return [];',
        '}',
        'function cockpitMigrateKeepArgs(rawArgs) {',
        '    var out = rawArgs.slice();',
        '    var fv = cockpitFullviewResArgs();',
        '    if (!fv.length) return out;',
        '    var pi = out.indexOf(\'--panel\');',
        '    if (pi !== -1 && out[pi + 1] !== \'high\') return out;',
        '    var ri = out.indexOf(\'--res\');',
        '    if (ri === -1) { out.push(\'--res\', \'1632x720\'); }',
        '    else if (out[ri + 1] === \'1088x480\') { out[ri + 1] = \'1632x720\'; }',
        '    var si = out.indexOf(\'--safe\');',
        '    if (si === -1) {',
        '        out.push(\'--safe\', \'560x500+536+110\');',
        '    } else if (si + 1 < out.length && (',
        '        out[si + 1] === \'840x570+396+40\' ||',
        '        out[si + 1] === \'690x490+380+110\' ||',
        '        out[si + 1] === \'504x368+286+72\' ||',
        '        out[si + 1] === \'8x368+534+72\' ||',
        '        out[si + 1] === \'12x552+801+108\'',
        '    )) {',
        '        out[si + 1] = \'560x500+536+110\';',
        '    }',
        '    return out;',
        '}',
        'function cockpitEnsureFullviewFeatures() {',
        '    try {',
        '        if (process.env.WOC_STATE_DIR) return;',
        "        var wocDir = '/var/opt/waze-on-cluster';",
        "        var crStatePath = '/var/opt/cluster-render/cockpit-fullview.cr-state.json';",
        '        if (!fs.existsSync(wocDir) || !fs.existsSync(crStatePath)) return;',
        '        var st = {};',
        "        try { st = JSON.parse(fs.readFileSync(crStatePath, 'utf8')) || {}; } catch (e) { st = {}; }",
        "        var featPath = wocDir + '/features.conf';",
        '        var featMissing = !fs.existsSync(featPath);',
        '        if (!featMissing) {',
        "            var featTxt = fs.readFileSync(featPath, 'utf8');",
        '            featMissing = !/^\\s*hosted_vpp_scale\\s*=\\s*1\\s*$/m.test(featTxt) || !/^\\s*always_packed\\s*=\\s*1\\s*$/m.test(featTxt);',
        '        }',
        '        if (!st.pendingWocActivate && !featMissing) return;',
        '        var candidates = [];',
        '        if (st.scriptPath) candidates.push(st.scriptPath);',
        "        candidates.push('/var/opt/cockpit-fullview/current/cockpit_fullview.js');",
        "        candidates.push('/var/opt/cockpit-fullview/current/files/cockpit_fullview.js');",
        '        for (var i = 0; i < candidates.length; i++) {',
        '            if (candidates[i] && fs.existsSync(candidates[i])) {',
        "                require('child_process').execFileSync(process.execPath, [candidates[i], 'activate'], {",
        "                    stdio: 'ignore',",
        '                    timeout: 8000',
        '                });',
        '                break;',
        '            }',
        '        }',
        '    } catch (e) {}',
        '}'
    ];
    const legacyPlanArgs = 'function planArgs(panel, mode, unproven) {';
    if (patchd.indexOf(legacyPlanArgs) !== -1) {
      patchd = replaceExactOrThrow(
        patchd,
        legacyPlanArgs,
        fullviewHelpers.concat(['/* COCKPIT_FULLVIEW_RES */', legacyPlanArgs]).join('\n'),
        'patch/patchd.js FullView config helper'
      );
      patchd = replaceExactOrThrow(
        patchd,
        "    var args = ['--panel', panel, '--coding', CODING].concat(unproven ? ['--unproven'] : []);",
        "    var args = ['--panel', panel, '--coding', CODING].concat(unproven ? ['--unproven'] : []).concat(panel === 'high' ? cockpitFullviewResArgs() : []);",
        'patch/patchd.js args'
      );
    } else {
      const currentPlanArgs = [
        'function planArgs(panel, mode) {',
        "    var args = ['--panel', panel];",
        "    if (mode === 'udp') args.push('--sink', 'udp://127.0.0.1:' + UDP_PORT + '?mime_type=video/H264');",
        "    else if (mode !== 'avb') args.push('--capture', FIFO);",
        '    return args;',
        '}'
      ].join('\n');
      patchd = replaceExactOrThrow(
        patchd,
        currentPlanArgs,
        fullviewHelpers.concat([
          '/* COCKPIT_FULLVIEW_RES */',
          'function planArgs(panel, mode) {',
          "    var args = ['--panel', panel];",
          "    if (mode === 'udp') args.push('--sink', 'udp://127.0.0.1:' + UDP_PORT + '?mime_type=video/H264');",
          "    else if (mode !== 'avb') args.push('--capture', FIFO);",
          "    if (panel === 'high') args = args.concat(cockpitFullviewResArgs());",
          '    return args;',
          '}'
        ]).join('\n'),
        'patch/patchd.js planArgs'
      );
    }
    const keepArgs = 'var keep = rec && rec.enabled === true && Array.isArray(rec.args) && rec.args.length ? rec.args : null;';
    if (patchd.indexOf(keepArgs) !== -1) {
      patchd = replaceExactOrThrow(
        patchd,
        keepArgs,
        'var keep = rec && rec.enabled === true && Array.isArray(rec.args) && rec.args.length ? cockpitMigrateKeepArgs(rec.args) : null;',
        'patch/patchd.js keep migration'
      );
    }
    const readCarplayViewCall = '    carplayView = readCarplayView();';
    if (patchd.indexOf(readCarplayViewCall) !== -1) {
      patchd = replaceExactOrThrow(
        patchd,
        readCarplayViewCall,
        '    cockpitEnsureFullviewFeatures();\n' + readCarplayViewCall,
        'patch/patchd.js main bootstrap'
      );
    }
    const oneShotEntry = "if (process.argv[2] === 'activate' || process.argv[2] === 'deactivate') oneShot(process.argv[2]);";
    if (patchd.indexOf(oneShotEntry) !== -1) {
      patchd = replaceExactOrThrow(
        patchd,
        oneShotEntry,
        "if (process.argv[2] === 'activate') cockpitEnsureFullviewFeatures();\n    " + oneShotEntry,
        'patch/patchd.js oneShot bootstrap'
      );
    }
    fs.writeFileSync(patchdPath, patchd, 'utf8');
  }

  // 4b. Patch carplay_locate.js so ShowUI requests pure map-only mode (maps:/car/instrumentcluster/map, itemType 1)
  // on the head unit when tex_size = 1632x720, suppressing Apple Maps' duplicate grey turn card & ETA pill
  // while leaving host unit tests (where /var/opt/waze-on-cluster is absent) on stock ?showETA=yes.
  const locatePath = path.join(wocDir, 'patch', 'carplay_locate.js');
  if (fs.existsSync(locatePath)) {
    let loc = fs.readFileSync(locatePath, 'utf8');
    if (loc.indexOf('COCKPIT_MAP_ONLY_SHOWUI') === -1) {
      const oldShowUi = "var SHOWUI_URL = ALT_URL + '?showETA=yes';";
      if (loc.indexOf(oldShowUi) !== -1) {
        loc = replaceExactOrThrow(
          loc,
          oldShowUi,
          [
            'var COCKPIT_MAP_ONLY_SHOWUI = (function () {',
            '    try {',
            "        var _fs = require('fs');",
            "        var cf = _fs.existsSync('/var/opt/waze-on-cluster/current/waze-on-cluster.conf')",
            "            ? '/var/opt/waze-on-cluster/current/waze-on-cluster.conf'",
            "            : '/var/opt/waze-on-cluster/waze-on-cluster.conf';",
            "        return _fs.existsSync(cf) && /^\\s*tex_size\\s*=\\s*1632x720\\b/m.test(_fs.readFileSync(cf, 'utf8'));",
            '    } catch (e) { return false; }',
            '})();',
            '/* COCKPIT_MAP_ONLY_SHOWUI */',
            "var SHOWUI_URL = COCKPIT_MAP_ONLY_SHOWUI ? (ALT_URL + '/map') : (ALT_URL + '?showETA=yes');"
          ].join('\n'),
          'patch/carplay_locate.js'
        );
        fs.writeFileSync(locatePath, loc, 'utf8');
      } else if (loc.indexOf("var MAP_URL = 'maps:/car/instrumentcluster/map';") === -1) {
        throw new Error('fullview-patch: map-only ShowUI URL not found in patch/carplay_locate.js');
      }
    }
  }

  // 5. Bump waze-on-cluster SemVer (> 2.0.29 forks), ensure uninstallable & align app release/UI
  const wocCompPath = path.join(wocDir, 'component.json');
  const wocComp = JSON.parse(fs.readFileSync(wocCompPath, 'utf8'));
  wocComp.version = COCKPIT_PACKAGE_VERSIONS.wazeOnCluster;
  wocComp.uninstallable = true;
  wocComp.requires = Object.assign({}, wocComp.requires || {}, {
    'cluster-render': COCKPIT_PACKAGE_VERSIONS.clusterRender
  });
  fs.writeFileSync(wocCompPath, JSON.stringify(wocComp, null, 2) + '\n', 'utf8');

  const wocRelPath = path.join(wocAppDir, 'release.json');
  if (fs.existsSync(wocRelPath)) {
    const wocRel = JSON.parse(fs.readFileSync(wocRelPath, 'utf8'));
    wocRel.requires = Object.assign({}, wocRel.requires || {}, {
      'waze-on-cluster': COCKPIT_PACKAGE_VERSIONS.wazeOnCluster
    });
    fs.writeFileSync(wocRelPath, JSON.stringify(wocRel, null, 2) + '\n', 'utf8');
  }

  // 6. Patch Maps on cluster UI (_outdated) so 1632x720 + 560x500+536+110 shows "Patched" instead of "Update needed"
  const wocCtrlPath = path.join(wocAppDir, 'src', 'waze_cluster_control.js');
  if (fs.existsSync(wocCtrlPath)) {
    let wocCtrl = fs.readFileSync(wocCtrlPath, 'utf8');
    if (wocCtrl.indexOf("'1632x720'") === -1) {
      const legacyOutdated = "(ps.res && ps.res !== SIZE) || (ps.safe && ps.safe !== SAFE) || ps.mapurl === 'no-eta'";
      const currentOutdated = "(ps.res && ps.res !== SIZE) || ps.safe || ps.mapurl === 'outdated'";
      if (wocCtrl.indexOf(legacyOutdated) !== -1) {
        wocCtrl = replaceExactOrThrow(
          wocCtrl,
          legacyOutdated,
          "(ps.res && ps.res !== SIZE && ps.res !== '1632x720') || (ps.safe && ps.safe !== SAFE && ps.safe !== '560x500+536+110') || ps.mapurl === 'no-eta'",
          'apps/robertn_waze_cluster/src/waze_cluster_control.js'
        );
      } else {
        wocCtrl = replaceExactOrThrow(
          wocCtrl,
          currentOutdated,
          "(ps.res && ps.res !== SIZE && ps.res !== '1632x720') || (ps.safe && ps.safe !== '560x500+536+110') || ps.mapurl === 'outdated'",
          'apps/robertn_waze_cluster/src/waze_cluster_control.js'
        );
      }
      fs.writeFileSync(wocCtrlPath, wocCtrl, 'utf8');
    }
  }
  const wocAppMetaPaths = [
    path.join(wocAppDir, 'package', 'package.json'),
    path.join(wocAppDir, 'mgu-app.json')
  ];
  for (const mp of wocAppMetaPaths) {
    if (fs.existsSync(mp)) {
      const mj = JSON.parse(fs.readFileSync(mp, 'utf8'));
      mj.version = COCKPIT_PACKAGE_VERSIONS.robertnWazeApp;
      fs.writeFileSync(mp, JSON.stringify(mj, null, 2) + '\n', 'utf8');
    }
  }

  return {
    clusterRenderVersion: crComp.version,
    wazeOnClusterVersion: wocComp.version,
    robertnWazeAppVersion: COCKPIT_PACKAGE_VERSIONS.robertnWazeApp
  };
}

function parseCli(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--idrive-apps' && argv[i + 1]) out.idriveApps = argv[++i];
  }
  return out;
}

if (require.main === module) {
  const opts = parseCli(process.argv.slice(2));
  if (!opts.idriveApps) {
    process.stderr.write('Usage: node native/fullview-patch.js --idrive-apps <dir>\n');
    process.exit(2);
  }
  const summary = { idriveApps: patchIdriveApps(path.resolve(opts.idriveApps)) };
  console.log('[fullview-patch]', JSON.stringify(summary));
}

module.exports = {
  COCKPIT_PACKAGE_VERSIONS,
  UPSTREAM_PINS,
  patchMapGeometry,
  patchHostVideoMask,
  patchClusterRenderPerf,
  patchNativeMapZoom,
  patchWazePerf,
  patchIdriveApps
};
