// 3D isometric view of the match (no dependencies): lit terrain from the measured elevation, the tanks' real armor models,
// wrecks, shell tracers and ability effects, on a canvas.
//
// Speed: gl3d.js draws the ground, tanks and smoke walls on the graphics card, whose depth buffer hides what a hill covers.
// The ground is kept as a picture until the camera moves. Without WebGL a simple painter builds tanks from boxes instead and
// puts the ground back over a tank that stands behind a hill.

import { ABILITY_FX, SMOKE_WALL, layoutLabels, windowAt } from './viewmath.js';
import { renderer } from './gl3d.js';
import { drawBadges, outAt } from './modules.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, f) => a + (b - a) * f;
const TAU = Math.PI * 2;
const N = 48;                  // terrain grid: N x N quads; the minimap is mapped onto them as a real picture
export const ISO_DEFAULT = { yaw: -38, tilt: 48, zoom: 1, panX: 0, panY: 0, zScale: 2 };
const LIGHT = (() => { const l = Math.hypot(0.55, 0.75, 1.0); return [-0.55 / l, -0.75 / l, 1.0 / l]; })();   // from the north-west, above
const BUBBLE_R = 1400;         // cm. The replay and GameData do not say how big a Repulsor bubble is; this is an estimate.

// Which coarse cells are "raised blocks": ground no tank ever touched that tanks drove right around.
// A cell group counts only when every cell around it was driven and it is a few cells across, so open ground nobody
// happened to cross does not become a false pillar. This is an estimate, labelled so in the page.
export function findBlocks(driven, G) {
  const seen = new Uint8Array(G * G), blocks = [];
  for (let start = 0; start < G * G; start++) {
    if (driven[start] || seen[start]) continue;
    const comp = [], stack = [start]; seen[start] = 1; let edge = false;
    while (stack.length) {
      const c = stack.pop(); comp.push(c);
      const i = c % G, j = (c - i) / G;
      if (i === 0 || j === 0 || i === G - 1 || j === G - 1) edge = true;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= G || b >= G) continue;
        const k = b * G + a; if (!driven[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    if (edge || comp.length < 3 || comp.length > 16) continue;
    // Every cell touching the group (including diagonals) must have been driven.
    let ringDriven = true; const inComp = new Set(comp);
    for (const c of comp) { const i = c % G, j = (c - i) / G; for (let dj = -1; dj <= 1 && ringDriven; dj++) for (let di = -1; di <= 1; di++) { const k = (j + dj) * G + i + di; if (!inComp.has(k) && !driven[k]) { ringDriven = false; break; } } }
    if (ringDriven) blocks.push(...comp);
  }
  return blocks;
}

// A cached height grid plus the minimap colours, built once per match.
export function buildIsoTerrain(elev, fit, image) {
  if (!fit) return null;
  const size = fit.size || 80000;
  // The same world square maps.js plot() draws the minimap over: from (-fit.x, -fit.y) * size, `size` wide, +Y down.
  const x0 = -fit.x * size, y0 = -fit.y * size, cellW = size / N;
  const zMin = elev?.z_min ?? 0, zMax = elev?.z_max ?? 10, zMid = (zMin + zMax) * 0.5, zSpan = Math.max(1, zMax - zMin);
  let tex = null, texImg = null;
  if (image?.width) {
    try {
      const c = document.createElement('canvas'); c.width = N + 1; c.height = N + 1;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0, N + 1, N + 1);
      tex = g.getImageData(0, 0, N + 1, N + 1).data;       // one colour per grid point, for blocks and the no-picture fallback
      const side = Math.min(2048, image.width), big = document.createElement('canvas'); big.width = side; big.height = side;
      big.getContext('2d').drawImage(image, 0, 0, side, side); texImg = big;
    } catch { tex = null; texImg = null; }
  }
  const zGrid = new Float32Array((N + 1) * (N + 1)), hasGrid = new Uint8Array((N + 1) * (N + 1));
  const G = clamp(Math.round(size / 1500), 24, 72), gcell = size / G, drivenC = new Uint8Array(G * G);
  let blocks = [];
  if (elev?.points?.length) {
    const searchR = Math.max(cellW * 2.4, (elev.cell_cm || 500) * 3.0), searchR2 = searchR * searchR, sigma2 = 2 * (searchR * 0.5) ** 2;
    const bsz = searchR, bn = Math.max(2, Math.ceil(size / bsz) + 2), buckets = Array.from({ length: bn * bn }, () => []);
    for (const [wx, wy, wz] of elev.points) {
      const bx = clamp(Math.floor((wx - x0) / bsz), 0, bn - 1), by = clamp(Math.floor((wy - y0) / bsz), 0, bn - 1);
      buckets[by * bn + bx].push(wx, wy, wz);
      const qi = Math.floor((wx - x0) / gcell), qj = Math.floor((wy - y0) / gcell);
      if (qi >= 0 && qi < G && qj >= 0 && qj < G) drivenC[qj * G + qi] = 1;
    }
    blocks = findBlocks(drivenC, G);
    for (let j = 0; j <= N; j++) {
      const wy = y0 + j * cellW, by0 = Math.max(0, Math.floor((wy - y0 - searchR) / bsz)), by1 = Math.min(bn - 1, Math.floor((wy - y0 + searchR) / bsz));
      for (let i = 0; i <= N; i++) {
        const wx = x0 + i * cellW, bx0 = Math.max(0, Math.floor((wx - x0 - searchR) / bsz)), bx1 = Math.min(bn - 1, Math.floor((wx - x0 + searchR) / bsz));
        let ws = 0, zs = 0;
        for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) {
          const list = buckets[by * bn + bx];
          for (let k = 0; k < list.length; k += 3) {
            const dx = wx - list[k], dy = wy - list[k + 1], d2 = dx * dx + dy * dy; if (d2 > searchR2) continue;
            const w = Math.exp(-d2 / sigma2); ws += w; zs += w * clamp(list[k + 2], zMin - 3, zMax + 3);
          }
        }
        const idx = j * (N + 1) + i;
        if (ws > 0) { zGrid[idx] = zs / ws; hasGrid[idx] = 1; } else zGrid[idx] = NaN;
      }
    }
    // Where there is no data, take the nearest known height instead of an invented mid-level slab.
    for (let pass = 0; pass < 12; pass++) {
      let changed = false; const next = new Float32Array(zGrid);
      for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
        const idx = j * (N + 1) + i; if (!Number.isNaN(zGrid[idx])) continue;
        let s = 0, c = 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x > N || y > N) continue; const v = zGrid[y * (N + 1) + x]; if (!Number.isNaN(v)) { s += v; c++; } }
        if (c) { next[idx] = s / c; changed = true; }
      }
      zGrid.set(next); if (!changed) break;
    }
    for (let k = 0; k < zGrid.length; k++) if (Number.isNaN(zGrid[k])) zGrid[k] = zMid;
    // Smooth twice so steep ridges and sparse samples flow cleanly without harsh spikes.
    for (let pass = 0; pass < 2; pass++) {
      const sm = new Float32Array(zGrid);
      for (let j = 1; j < N; j++) for (let i = 1; i < N; i++) {
        const idx = j * (N + 1) + i;
        sm[idx] = (zGrid[idx] * 4 + zGrid[idx - 1] + zGrid[idx + 1] + zGrid[idx - N - 1] + zGrid[idx + N + 1]) / 8;
      }
      zGrid.set(sm);
    }
  } else zGrid.fill(zMid);
  const sampleZ = (wx, wy) => {
    const gx = clamp((wx - x0) / cellW, 0, N - 0.001), gy = clamp((wy - y0) / cellW, 0, N - 0.001), i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
    const a = zGrid[j * (N + 1) + i], b = zGrid[j * (N + 1) + i + 1], c = zGrid[(j + 1) * (N + 1) + i], d = zGrid[(j + 1) * (N + 1) + i + 1];
    return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
  };
  return { x0, y0, size, cellW, zMin, zMax, zMid, zSpan, zGrid, hasGrid, blocks, G, gcell, tex, texImg, sampleZ, lit: null };
}

const rgbCache = new Map();
const rgbOf = (g, css) => {
  let v = rgbCache.get(css); if (v) return v;
  g.fillStyle = '#000'; g.fillStyle = css; const s = g.fillStyle;
  v = /^#/.test(s) ? [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)) : (s.match(/[\d.]+/g) ?? [128, 128, 128]).slice(0, 3).map(Number);
  rgbCache.set(css, v); return v;
};
const shade = (rgb, f, a = 1) => `rgba(${clamp(Math.round(rgb[0] * f), 0, 255)},${clamp(Math.round(rgb[1] * f), 0, 255)},${clamp(Math.round(rgb[2] * f), 0, 255)},${a})`;
const hash = (a, i) => { const x = Math.sin(a * 91.7 + i * 12.9898) * 43758.5453; return x - Math.floor(x); };

// ---------- The ground: one lit picture per terrain and height scale, one cached drawing per camera ----------

// Colour and light of one terrain cell: the height tint and the sun, the same for the picture and the flat-colour fallback.
function cellShade(terrain, zScale, i, j) {
  const { zGrid, hasGrid, zMin, zSpan, cellW } = terrain, W1 = N + 1;
  const i0 = j * W1 + i, i1 = i0 + 1, i2 = i0 + W1 + 1, i3 = i0 + W1;
  const zAvg = (zGrid[i0] + zGrid[i1] + zGrid[i2] + zGrid[i3]) * 0.25, f = clamp((zAvg - zMin) / zSpan, 0, 1);
  // Surface normal from the height differences (x east, y south, z up), lit from the north-west.
  const dzdx = ((zGrid[i1] + zGrid[i2]) - (zGrid[i0] + zGrid[i3])) * 0.5 / (cellW / 100), dzdy = ((zGrid[i3] + zGrid[i2]) - (zGrid[i0] + zGrid[i1])) * 0.5 / (cellW / 100);
  const nx = -dzdx * zScale, ny = -dzdy * zScale, nl = Math.hypot(nx, ny, 1), lit = clamp(0.5 + 0.62 * ((nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl), 0.34, 1.3);
  const known = hasGrid[i0] + hasGrid[i1] + hasGrid[i2] + hasGrid[i3] > 0;
  const ex = f < 0.5 ? [lerp(40, 140, f * 2), lerp(96, 156, f * 2), lerp(190, 176, f * 2)] : [lerp(140, 240, (f - 0.5) * 2), lerp(156, 168, (f - 0.5) * 2), lerp(176, 70, (f - 0.5) * 2)];
  return { lit, known, ex, zAvg };
}
// The minimap with smooth bilinearly-interpolated height tint and sun lighting baked in (no blocky cell seams!).
function litTexture(terrain, zScale) {
  if (!terrain.texImg) return null;
  if (terrain.lit?.zScale === zScale) return terrain.lit.canvas;
  const side = terrain.texImg.width, c = terrain.lit?.canvas ?? document.createElement('canvas'); c.width = c.height = side;
  const q = c.getContext('2d', { willReadFrequently: true }); q.drawImage(terrain.texImg, 0, 0);
  // Precompute per-vertex shade (N+1 x N+1) and draw a smooth overlay at low resolution upscaled cleanly.
  const W1 = N + 1, { zGrid, hasGrid, zMin, zSpan, cellW } = terrain;
  const ov = document.createElement('canvas'); ov.width = ov.height = W1;
  const og = ov.getContext('2d'), img = og.createImageData(W1, W1), d = img.data;
  for (let j = 0; j < W1; j++) for (let i = 0; i < W1; i++) {
    const idx = j * W1 + i;
    const zL = zGrid[j * W1 + Math.max(0, i - 1)], zR = zGrid[j * W1 + Math.min(N, i + 1)];
    const zU = zGrid[Math.max(0, j - 1) * W1 + i], zD = zGrid[Math.min(N, j + 1) * W1 + i];
    const span = cellW / 100;
    const dzdx = (zR - zL) / ((i === 0 || i === N ? 1 : 2) * span);
    const dzdy = (zD - zU) / ((j === 0 || j === N ? 1 : 2) * span);
    const nx = -dzdx * zScale, ny = -dzdy * zScale, nl = Math.hypot(nx, ny, 1);
    const lit = clamp(0.55 + 0.55 * ((nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl), 0.45, 1.24);
    const f = clamp((zGrid[idx] - zMin) / zSpan, 0, 1);
    const known = hasGrid[idx] > 0;
    const ex = f < 0.5 ? [lerp(40, 140, f * 2), lerp(96, 156, f * 2), lerp(190, 176, f * 2)] : [lerp(140, 240, (f - 0.5) * 2), lerp(156, 168, (f - 0.5) * 2), lerp(176, 70, (f - 0.5) * 2)];
    const p4 = idx * 4;
    d[p4] = clamp(Math.round(ex[0] * lit), 0, 255);
    d[p4 + 1] = clamp(Math.round(ex[1] * lit), 0, 255);
    d[p4 + 2] = clamp(Math.round(ex[2] * lit), 0, 255);
    d[p4 + 3] = Math.round((known ? 0.24 : 0.08) * 255);
  }
  og.putImageData(img, 0, 0);
  q.save();
  q.imageSmoothingEnabled = true; q.imageSmoothingQuality = 'high';
  q.drawImage(ov, 0, 0, side, side);
  // Subtle lighting multiply pass for terrain relief.
  const lv = document.createElement('canvas'); lv.width = lv.height = W1;
  const lg = lv.getContext('2d'), limg = lg.createImageData(W1, W1), ld = limg.data;
  for (let j = 0; j < W1; j++) for (let i = 0; i < W1; i++) {
    const zL = zGrid[j * W1 + Math.max(0, i - 1)], zR = zGrid[j * W1 + Math.min(N, i + 1)];
    const zU = zGrid[Math.max(0, j - 1) * W1 + i], zD = zGrid[Math.min(N, j + 1) * W1 + i];
    const span = cellW / 100;
    const dzdx = (zR - zL) / ((i === 0 || i === N ? 1 : 2) * span);
    const dzdy = (zD - zU) / ((j === 0 || j === N ? 1 : 2) * span);
    const nx = -dzdx * zScale, ny = -dzdy * zScale, nl = Math.hypot(nx, ny, 1);
    const lit = clamp(0.56 + 0.56 * ((nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl), 0.42, 1.25);
    const p4 = (j * W1 + i) * 4;
    const v = clamp(Math.round(lit * 210), 75, 255);
    ld[p4] = ld[p4 + 1] = ld[p4 + 2] = v; ld[p4 + 3] = 255;
  }
  lg.putImageData(limg, 0, 0);
  q.globalCompositeOperation = 'multiply';
  q.globalAlpha = 0.55;
  q.drawImage(lv, 0, 0, side, side);
  q.restore();
  terrain.lit = { zScale, canvas: c };
  return c;
}

// World (cm, cm, metres) -> [screen x, screen y, depth]; a larger depth is nearer the viewer.
function makeView(terrain, cam, w, h) {
  const { x0, y0, size, zMid } = terrain;
  const yaw = (cam.yaw ?? ISO_DEFAULT.yaw) * Math.PI / 180, tilt = clamp(cam.tilt ?? ISO_DEFAULT.tilt, 16, 80) * Math.PI / 180;
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw), sinT = Math.sin(tilt), cosT = Math.cos(tilt);
  const baseScale = (Math.min(w, h) * 0.9 / size) * (cam.zoom ?? 1);
  const zScale = cam.zScale ?? ISO_DEFAULT.zScale, zExag = zScale * 100;
  const cxW = x0 + size * 0.5, cyW = y0 + size * 0.5, ox = w * 0.5 + (cam.panX ?? 0), oy = h * 0.5 + (cam.panY ?? 0);
  const proj = (wx, wy, zm) => {
    const dx = wx - cxW, dy = wy - cyW, dz = (zm - zMid) * zExag, rx = dx * cosY - dy * sinY, ry = dx * sinY + dy * cosY;
    return [ox + rx * baseScale, oy + (ry * sinT - dz * cosT) * baseScale, ry];
  };
  const rows = [[cosY, -sinY, 0], [-sinY * sinT, -cosY * sinT, cosT], [sinY * cosT, cosY * cosT, sinT]];   // screen right, screen up, toward the viewer
  return { proj, cosY, sinY, sinT, cosT, baseScale, zScale, zExag, cxW, cyW, zMid, scene: ratio => ({ w, h, ratio, rows, scale: baseScale, ox, oy, reach: size * 1.6 }) };
}

const baseCache = new WeakMap();   // target canvas -> its cached ground
function groundFor(g, terrain, V, cam, w, h, ratio, fast, showBlocks, gl) {
  const key = fast => `${w}x${h}@${ratio}|${(cam.yaw ?? ISO_DEFAULT.yaw).toFixed(2)}|${(cam.tilt ?? ISO_DEFAULT.tilt).toFixed(2)}|${(cam.zoom ?? 1).toFixed(3)}|${Math.round(cam.panX ?? 0)}|${Math.round(cam.panY ?? 0)}|${V.zScale}|${showBlocks ? 1 : 0}|${fast ? 1 : 0}${gl ? 'g' : ''}`;
  const have = baseCache.get(g.canvas);
  if (have && have.terrain === terrain && (have.key === key(fast) || (fast && have.key === key(false)))) return have.base;
  const base = gl ? glGround(gl, terrain, V, w, h, ratio, showBlocks, have?.base.canvas) : buildGround(terrain, V, w, h, ratio, fast, showBlocks);
  baseCache.set(g.canvas, { terrain, key: key(fast), base });
  return base;
}

// The ground as geometry for the graphics card: the height grid, a dark skirt round the edge, and the raised blocks.
const blockHeight = terrain => clamp(terrain.zSpan * 0.1, 2.5, 5);
function groundMesh(terrain, showBlocks) {
  const { x0, y0, cellW, zGrid, zMin, blocks, G, gcell, tex, sampleZ } = terrain, W1 = N + 1, pos = [], uv = [], col = [], index = [];
  const vert = (x, y, z, u = 0, v = 0, c = null) => { pos.push(x, y, z); uv.push(u, v); if (c) col.push(c[0], c[1], c[2], 255); else col.push(0, 0, 0, 0); return pos.length / 3 - 1; };
  const quad = (a, b, c, d) => index.push(a, b, c, a, c, d);
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) vert(x0 + i * cellW, y0 + j * cellW, zGrid[j * W1 + i], i / N, j / N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const q = j * W1 + i; quad(q, q + 1, q + W1 + 1, q + W1); }
  const floorZ = zMin - 6, wall = (i0, j0, i1, j1, c) => quad(...[[i0, j0, 0], [i1, j1, 0], [i1, j1, 1], [i0, j0, 1]].map(([i, j, low]) => vert(x0 + i * cellW, y0 + j * cellW, low ? floorZ : zGrid[j * W1 + i], 0, 0, c)));
  for (let k = 0; k < N; k++) { wall(k, 0, k + 1, 0, [14, 23, 28]); wall(k, N, k + 1, N, [14, 23, 28]); wall(0, k, 0, k + 1, [10, 18, 22]); wall(N, k, N, k + 1, [10, 18, 22]); }
  if (showBlocks) for (const c of blocks) {
    const ci = c % G, cj = (c - ci) / G, xa = x0 + ci * gcell, ya = y0 + cj * gcell, xb = xa + gcell, yb = ya + gcell, z = sampleZ((xa + xb) / 2, (ya + yb) / 2), top = z + blockHeight(terrain);
    const ti = (Math.round((cj + 0.5) * gcell / cellW) * W1 + Math.round((ci + 0.5) * gcell / cellW)) * 4, tc = tex ? [tex[ti], tex[ti + 1], tex[ti + 2]] : [90, 104, 112], lit = f => tc.map(v => clamp(Math.round(v * f), 0, 255));
    const cs = [[xa, ya], [xb, ya], [xb, yb], [xa, yb]];
    [[0, -1], [1, 0], [0, 1], [-1, 0]].forEach(([nx, ny], k) => { const a = cs[k], b = cs[(k + 1) % 4], f = lit(clamp(0.5 + 0.7 * (nx * LIGHT[0] + ny * LIGHT[1]), 0.28, 0.9) * 0.78); quad(vert(a[0], a[1], z - 1, 0, 0, f), vert(b[0], b[1], z - 1, 0, 0, f), vert(b[0], b[1], top, 0, 0, f), vert(a[0], a[1], top, 0, 0, f)); });
    quad(...cs.map(([x, y]) => vert(x, y, top, 0, 0, lit(1.05))));
  }
  return { pos: new Float32Array(pos), uv: new Float32Array(uv), col: new Uint8Array(col), index: new Uint16Array(index) };
}
const groundPart = (terrain, V, showBlocks, extra) => {
  const keys = terrain.glKeys ??= [{}, {}], b = showBlocks ? 1 : 0;
  return { key: keys[b], build: () => groundMesh(terrain, showBlocks), texture: litTexture(terrain, V.zScale), version: V.zScale, at: [-V.cxW, -V.cyW, -V.zMid], size: [1, 1, V.zExag], ...extra };
};
function backdrop(g, w, h) {
  const bg = g.createRadialGradient(w * 0.5, h * 0.46, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.75); bg.addColorStop(0, '#16222b'); bg.addColorStop(1, '#0a1013'); g.fillStyle = bg; g.fillRect(0, 0, w, h);
}
function glGround(gl, terrain, V, w, h, ratio, showBlocks, reuse) {
  const cv = reuse ?? document.createElement('canvas'), W = Math.max(1, Math.round(w * ratio)), H = Math.max(1, Math.round(h * ratio));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext('2d', { alpha: false }); g.setTransform(ratio, 0, 0, ratio, 0, 0); backdrop(g, w, h);
  gl.begin(V.scene(ratio)); gl.ground(groundPart(terrain, V, showBlocks)); g.drawImage(gl.canvas, 0, 0, w, h);
  return { canvas: cv };
}

function buildGround(terrain, V, w, h, ratio, fast, showBlocks = false) {
  const { x0, y0, cellW, zMin, zGrid, blocks: rawBlocks, G, gcell, tex, texImg, sampleZ } = terrain, { proj, sinY, cosY, cxW, cyW, zScale } = V, W1 = N + 1;
  const blocks = showBlocks ? rawBlocks : [];
  const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w * ratio)); cv.height = Math.max(1, Math.round(h * ratio));
  const g = cv.getContext('2d'); g.setTransform(ratio, 0, 0, ratio, 0, 0);
  backdrop(g, w, h);
  const vx = new Float32Array(W1 * W1), vy = new Float32Array(W1 * W1), vz = new Float32Array(W1 * W1);
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const idx = j * W1 + i, p = proj(x0 + i * cellW, y0 + j * cellW, zGrid[idx]); vx[idx] = p[0]; vy[idx] = p[1]; vz[idx] = p[2]; }

  // Slab skirts on the two near edges.
  const floorZ = zMin - 6;
  const skirt = (ax, ay, bx, by, aZ, bZ, fill) => {
    const p0 = proj(ax, ay, aZ), p1 = proj(bx, by, bZ), p2 = proj(bx, by, floorZ), p3 = proj(ax, ay, floorZ);
    g.fillStyle = fill; g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.lineTo(p3[0], p3[1]); g.closePath(); g.fill();
  };
  const frontJ = cosY >= 0 ? N : 0, frontI = sinY >= 0 ? N : 0;
  for (let i = 0; i < N; i++) skirt(x0 + i * cellW, y0 + frontJ * cellW, x0 + (i + 1) * cellW, y0 + frontJ * cellW, zGrid[frontJ * W1 + i], zGrid[frontJ * W1 + i + 1], '#0e171c');
  for (let j = 0; j < N; j++) skirt(x0 + frontI * cellW, y0 + j * cellW, x0 + frontI * cellW, y0 + (j + 1) * cellW, zGrid[j * W1 + frontI], zGrid[(j + 1) * W1 + frontI], '#0a1216');

  // One list, sorted back to front: terrain quads (2 x 2 cells while the camera is moving) and raised blocks.
  const step = fast ? 2 : 1, lit = litTexture(terrain, zScale), items = [], blockPts = [];
  for (let j = 0; j < N; j += step) for (let i = 0; i < N; i += step) { const i0 = j * W1 + i, s = step; items.push([(vz[i0] + vz[i0 + s] + vz[i0 + s * W1 + s] + vz[i0 + s * W1]) * 0.25, 0, i, j]); }
  const blockH = blockHeight(terrain);
  blocks.forEach((c, n) => { const ci = c % G, cj = (c - ci) / G, wx = x0 + (ci + 0.5) * gcell, wy = y0 + (cj + 0.5) * gcell; items.push([(wx - cxW) * sinY + (wy - cyW) * cosY + gcell * 0.5, 1, ci, cj, n]); });
  items.sort((a, b) => a[0] - b[0]);

  // Draw an exact affine-mapped triangle from texture space (u,v) -> screen space, with safe determinant guard so steep slopes never tear or streak!
  const drawTexTri = (lit, s0, s1, s2, p0, p1, p2) => {
    const u0 = s0[0], v0 = s0[1], u1 = s1[0], v1 = s1[1], u2 = s2[0], v2 = s2[1];
    const x0t = p0[0], y0t = p0[1], x1t = p1[0], y1t = p1[1], x2t = p2[0], y2t = p2[1];
    const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    if (Math.abs(det) < 1e-4) return;
    const screenDet = (x1t - x0t) * (y2t - y0t) - (x2t - x0t) * (y1t - y0t);
    if (Math.abs(screenDet) < 0.05) return;
    const a = ((x1t - x0t) * (v2 - v0) - (x2t - x0t) * (v1 - v0)) / det;
    const b = ((y1t - y0t) * (v2 - v0) - (y2t - y0t) * (v1 - v0)) / det;
    const c = ((u1 - u0) * (x2t - x0t) - (u2 - u0) * (x1t - x0t)) / det;
    const d = ((u1 - u0) * (y2t - y0t) - (u2 - u0) * (y1t - y0t)) / det;
    const e = x0t - a * u0 - c * v0;
    const f = y0t - b * u0 - d * v0;
    const cx = (x0t + x1t + x2t) / 3, cy = (y0t + y1t + y2t) / 3;
    const pad = (x, y) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + dx / l * 0.75, y + dy / l * 0.75]; };
    const q0 = pad(x0t, y0t), q1 = pad(x1t, y1t), q2 = pad(x2t, y2t);
    g.save();
    g.beginPath(); g.moveTo(q0[0], q0[1]); g.lineTo(q1[0], q1[1]); g.lineTo(q2[0], q2[1]); g.closePath(); g.clip();
    g.transform(a, b, c, d, e, f);
    const minU = Math.max(0, Math.floor(Math.min(u0, u1, u2) - 1)), minV = Math.max(0, Math.floor(Math.min(v0, v1, v2) - 1));
    const maxU = Math.min(lit.width, Math.ceil(Math.max(u0, u1, u2) + 1)), maxV = Math.min(lit.height, Math.ceil(Math.max(v0, v1, v2) + 1));
    if (maxU > minU && maxV > minV) g.drawImage(lit, minU, minV, maxU - minU, maxV - minV, minU, minV, maxU - minU, maxV - minV);
    g.restore();
  };
  const drawQuad = (i, j) => {
    const s = step, i0 = j * W1 + i, i1 = i0 + s, i2 = i0 + s * W1 + s, i3 = i0 + s * W1;
    if (lit) {
      const sw = texImg.width / N, sh = texImg.height / N;
      const uA = i * sw, uB = (i + s) * sw, vA = j * sh, vB = (j + s) * sh;
      drawTexTri(lit, [uA, vA], [uB, vA], [uA, vB], [vx[i0], vy[i0]], [vx[i1], vy[i1]], [vx[i3], vy[i3]]);
      drawTexTri(lit, [uB, vB], [uA, vB], [uB, vA], [vx[i2], vy[i2]], [vx[i3], vy[i3]], [vx[i1], vy[i1]]);
      return;
    }
    const { lit: l, ex } = cellShade(terrain, zScale, i, j);
    g.fillStyle = `rgb(${clamp(Math.round(ex[0] * l), 0, 255)},${clamp(Math.round(ex[1] * l), 0, 255)},${clamp(Math.round(ex[2] * l), 0, 255)})`;
    g.strokeStyle = g.fillStyle; g.lineWidth = 0.6; g.beginPath(); g.moveTo(vx[i0], vy[i0]); g.lineTo(vx[i1], vy[i1]); g.lineTo(vx[i2], vy[i2]); g.lineTo(vx[i3], vy[i3]); g.closePath(); g.fill(); g.stroke();
  };
  const drawBlock = (ci, cj, n) => {
    const wxA = x0 + ci * gcell, wxB = wxA + gcell, wyA = y0 + cj * gcell, wyB = wyA + gcell, base = sampleZ(wxA + gcell / 2, wyA + gcell / 2);
    const cs = [[wxA, wyA], [wxB, wyA], [wxB, wyB], [wxA, wyB]], bot = cs.map(([x, y]) => proj(x, y, base)), top = cs.map(([x, y]) => proj(x, y, base + blockH));
    blockPts[n] = [...bot, ...top];
    const sides = [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([nx, ny], k) => ({ k, n: (k + 1) % 4, f: 0.5 + 0.5 * (nx * LIGHT[0] + ny * LIGHT[1]) * 1.4, d: (bot[k][2] + bot[(k + 1) % 4][2]) / 2 })).sort((a, b) => a.d - b.d);
    const ti = (Math.round((cj + 0.5) * gcell / cellW) * W1 + Math.round((ci + 0.5) * gcell / cellW)) * 4, tc = tex ? [tex[ti], tex[ti + 1], tex[ti + 2]] : [90, 104, 112];
    for (const s of sides) {
      const f = clamp(s.f, 0.28, 0.9) * 0.78; g.fillStyle = `rgb(${Math.round(tc[0] * f)},${Math.round(tc[1] * f)},${Math.round(tc[2] * f)})`;
      g.beginPath(); g.moveTo(bot[s.k][0], bot[s.k][1]); g.lineTo(bot[s.n][0], bot[s.n][1]); g.lineTo(top[s.n][0], top[s.n][1]); g.lineTo(top[s.k][0], top[s.k][1]); g.closePath(); g.fill();
    }
    g.fillStyle = `rgb(${Math.min(255, Math.round(tc[0] * 1.05))},${Math.min(255, Math.round(tc[1] * 1.05))},${Math.min(255, Math.round(tc[2] * 1.05))})`; g.beginPath(); g.moveTo(top[0][0], top[0][1]); for (let k = 1; k < 4; k++) g.lineTo(top[k][0], top[k][1]); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 0.6; g.stroke();
  };
  for (const it of items) { if (it[1] === 0) drawQuad(it[2], it[3]); else drawBlock(it[2], it[3], it[4]); }

  // Per full-resolution quad: depth, mean height and screen box, so a tank can find the ground that stands in front of it.
  const qd = new Float32Array(N * N), qz = new Float32Array(N * N), qb = new Float32Array(N * N * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const q = j * N + i, i0 = j * W1 + i, i1 = i0 + 1, i2 = i0 + W1 + 1, i3 = i0 + W1;
    qd[q] = (vz[i0] + vz[i1] + vz[i2] + vz[i3]) * 0.25; qz[q] = (zGrid[i0] + zGrid[i1] + zGrid[i2] + zGrid[i3]) * 0.25;
    qb[q * 4] = Math.min(vx[i0], vx[i1], vx[i2], vx[i3]); qb[q * 4 + 1] = Math.min(vy[i0], vy[i1], vy[i2], vy[i3]);
    qb[q * 4 + 2] = Math.max(vx[i0], vx[i1], vx[i2], vx[i3]); qb[q * 4 + 3] = Math.max(vy[i0], vy[i1], vy[i2], vy[i3]);
  }
  const blockInfo = blocks.map((c, n) => {
    const pts = blockPts[n] ?? [], ci = c % G, cj = (c - ci) / G, wx = x0 + (ci + 0.5) * gcell, wy = y0 + (cj + 0.5) * gcell;
    return { depth: (wx - cxW) * sinY + (wy - cyW) * cosY + gcell * 0.5, hull: hullOf(pts), box: [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))] };
  });
  return { canvas: cv, vx, vy, qd, qz, qb, blockInfo };
}
// Convex hull of a few screen points (a block's silhouette).
function hullOf(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]), cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  if (p.length < 3) return p;
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// ---------- Tank proportions, in metres with +x forward: measured from the game's own model files (GameData models). ----------
// L0/L1 hull rear and front, W half width over the tracks, H hull top, tx turret centre (forward), tl/tw turret half length and
// half width, th turret top, gl muzzle distance from the turret centre, gy muzzle height. Six models (Fortis, Arbalest, Maul,
// Ranger, Seeker, Tricera) are not in the data checkout (Git LFS pointers), so they take their class's size.
const SHAPES = {
  Blink: { L0: -3.7, L1: 3.7, W: 2.4, H: 1.7, tx: -1.5, tl: 1.6, tw: 1, th: 2.3, gl: 3.5, gy: 2, hover: true },
  Burn: { L0: -3.6, L1: 4.2, W: 2.2, H: 1.8, tx: 0.2, tl: 2.4, tw: 1.8, th: 3, gl: 5.2, gy: 2.4, hover: true, fat: 1.7 },
  Bush: { L0: -2.9, L1: 4, W: 2.3, H: 1.3, tx: 0, tl: 2.7, tw: 1.6, th: 2.3, gl: 6.5, gy: 1.6 },
  Deadeye: { L0: -4.5, L1: 4.1, W: 2.7, H: 2, tx: 0.7, tl: 2.9, tw: 2.4, th: 3, gl: 8.1, gy: 2.5 },
  Drone: { L0: -2.7, L1: 3.2, W: 2.1, H: 1.6, tx: -0.5, tl: 2.2, tw: 1.3, th: 2.7, gl: 3.8, gy: 1.9 },
  Healer: { L0: -3, L1: 3.4, W: 2.4, H: 1.6, tx: -0.8, tl: 1.9, tw: 1.7, th: 2.5, gl: 5.1, gy: 1.9 },
  Recall: { L0: -2.7, L1: 3.1, W: 2.3, H: 1.8, tx: -0.3, tl: 1.9, tw: 1.3, th: 2.8, gl: 4.7, gy: 2.1 },
  Slow: { L0: -4.5, L1: 3.3, W: 2.6, H: 1.9, tx: -2.1, tl: 1.9, tw: 1.8, th: 3, gl: 6.3, gy: 2.3 },
  Sonar: { L0: -5.6, L1: 5.3, W: 3, H: 2.5, tx: -1.6, tl: 3.1, tw: 2.2, th: 3.8, gl: 8.6, gy: 3 },
  Stealth: { L0: -2.5, L1: 2.6, W: 1.4, H: 1.5, tx: 0, tl: 0, tw: 0, th: 1.5, gl: 2.9, gy: 1.2, hover: true, kind: 'diamond' },
  Terrapin: { L0: -4.7, L1: 5.3, W: 3.2, H: 2.6, tx: 1.7, tl: 0.8, tw: 1.4, th: 3.1, gl: 6.1, gy: 1.9, kind: 'turtle' },
  Vanguard: { L0: -2.9, L1: 2.5, W: 1.9, H: 1.4, tx: -0.2, tl: 1.6, tw: 1.5, th: 2.3, gl: 4.4, gy: 1.7 },
  Vtol: { L0: -2.7, L1: 2.9, W: 1.6, H: 1.6, tx: -0.7, tl: 1.1, tw: 1.2, th: 2.2, gl: 3.8, gy: 1.9 },
  Wall: { L0: -3.6, L1: 2.3, W: 2.4, H: 2, tx: -0.4, tl: 1.8, tw: 1.5, th: 3.2, gl: 5, gy: 2.7, kind: 'shield' },
  Brawler: { L0: -4.6, L1: 4.4, W: 2.7, H: 2.1, tx: -0.3, tl: 2.4, tw: 1.8, th: 3.1, gl: 5.4, gy: 2.6 },
  CanOpener: { L0: -4, L1: 3.8, W: 2.4, H: 1.9, tx: 0.3, tl: 2.4, tw: 1.7, th: 2.8, gl: 8.6, gy: 2.4, hover: true },
  Ram: { L0: -4.5, L1: 5.2, W: 2.9, H: 2, tx: -0.4, tl: 2.4, tw: 1.8, th: 2.9, gl: 5, gy: 2.4, kind: 'wedge' },
  Ranger: { L0: -3.8, L1: 3.8, W: 2.3, H: 1.7, tx: 0, tl: 2.1, tw: 1.5, th: 2.6, gl: 6, gy: 2.2 },
  Seeker: { L0: -3, L1: 2.9, W: 1.9, H: 1.45, tx: -0.2, tl: 1.6, tw: 1.4, th: 2.3, gl: 4.2, gy: 1.8 },
  Sentinel: { L0: -4.6, L1: 4.3, W: 2.8, H: 2, tx: -0.3, tl: 2.5, tw: 1.9, th: 3.1, gl: 5.6, gy: 2.5 },
};
const CLASS_SHAPE = {
  Light: { L0: -3, L1: 2.9, W: 1.9, H: 1.45, tx: -0.2, tl: 1.6, tw: 1.4, th: 2.3, gl: 4.2, gy: 1.8 },
  Medium: { L0: -3.9, L1: 3.9, W: 2.4, H: 1.8, tx: 0, tl: 2.2, tw: 1.6, th: 2.7, gl: 6, gy: 2.3 },
  Heavy: { L0: -4.7, L1: 4.6, W: 2.8, H: 2.1, tx: -0.4, tl: 2.6, tw: 1.9, th: 3.1, gl: 5.8, gy: 2.6 },
};
const shapeOf = (code, tclass, silhouettes) => {
  const base = SHAPES[code] ?? CLASS_SHAPE[tclass] ?? CLASS_SHAPE.Medium;
  const sil = silhouettes?.[code];
  if (!sil) return base;
  return {
    ...base,
    L0: sil.L0, L1: sil.L1, W: sil.W, H: sil.H,
    tx: sil.tx, tl: sil.tl, tw: sil.tw, th: sil.th,
    gl: Math.max(1, (base.tx + base.gl) - sil.tx), gy: base.gy || sil.gy,   // the gun's tip, measured from the joint the turret turns about
    hullPoly: sil.hull?.length >= 3 ? sil.hull : null,
    turretPoly: sil.turret?.length >= 3 ? sil.turret : null,
  };
};

// The hull's body outline (forward, right) in centimetres; prefers the real GLB silhouette when loaded.
function bodyOutline(sh, f) {
  if (sh.hullPoly) return sh.hullPoly.map(([x, z]) => [x * f, z * f]);
  const L0 = sh.L0 * f, L1 = sh.L1 * f, Wb = sh.W * f * (sh.hover ? 0.92 : 0.8);
  if (sh.kind === 'diamond') return [[L1, 0], [L1 * 0.15, -Wb * 1.1], [L0, -Wb * 0.7], [L0, Wb * 0.7], [L1 * 0.15, Wb * 1.1]];
  if (sh.kind === 'turtle') { const pts = []; for (let a = 0; a < 10; a++) { const r = a / 10 * TAU, c = Math.cos(r); pts.push([c >= 0 ? c * L1 : c * -L0, Wb * 1.18 * Math.sin(r)]); } return pts; }
  if (sh.kind === 'wedge') return [[L1, 0], [L1 * 0.5, -Wb * 1.1], [L0 * 0.8, -Wb], [L0, -Wb * 0.8], [L0, Wb * 0.8], [L0 * 0.8, Wb], [L1 * 0.5, Wb * 1.1]];
  return [[L1, -Wb * 0.5], [L1 * 0.62, -Wb], [L0 * 0.8, -Wb], [L0, -Wb * 0.78], [L0, Wb * 0.78], [L0 * 0.8, Wb], [L1 * 0.62, Wb], [L1, Wb * 0.5]];
}

// ---------- One frame ----------
// interacting: the camera is being dragged, so the ground is drawn at half detail until it settles.
export function drawIsoFrame({ g, w, h, ratio, terrain, cam, t, P, shots, abilities, colors, pos, orientAt, hpAt, inWindow, view, mark, spotColor, focus, mines = [], missiles = [], interacting = false, silhouettes = null, meshes = null }) {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (!terrain) {
    g.clearRect(0, 0, w, h);
    backdrop(g, w, h);
    g.fillStyle = '#a3b1b0'; g.font = '500 13px sans-serif'; g.textAlign = 'center'; g.fillText('No map fit data available for 3D view.', w / 2, h / 2); g.textAlign = 'left'; return;
  }
  const { sampleZ, cellW } = terrain, up3 = zm => (zm - terrain.zMid) * V.zExag;
  const V = makeView(terrain, cam, w, h), { proj, sinT, baseScale, zScale, zExag } = V;
  const gl = renderer('replay'), effRatio = Math.min(ratio, 2);
  const ground = groundFor(g, terrain, V, cam, w, h, effRatio, interacting && !gl, !!view.isoBlocks, gl);
  g.drawImage(ground.canvas, 0, 0, ground.canvas.width, ground.canvas.height, 0, 0, w, h);
  const byName = new Map(P.map(p => [p.name, p]));

  // ---- helpers on the ground picture ----
  const ellipseAt = (x, y, zm, rCm) => { const p = proj(x, y, zm), rx = rCm * baseScale; return [p[0], p[1], rx, rx * sinT]; };
  const ringG = (x, y, zm, rCm, stroke, width = 1.5, alpha = 1, dash = null) => { const [cx, cy, rx, ry] = ellipseAt(x, y, zm, rCm); g.save(); g.globalAlpha = alpha; g.strokeStyle = stroke; g.lineWidth = width; if (dash) g.setLineDash(dash); g.beginPath(); g.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.3, ry), 0, 0, TAU); g.stroke(); g.restore(); };
  const discG = (x, y, zm, rCm, fill, alpha = 1) => { const [cx, cy, rx, ry] = ellipseAt(x, y, zm, rCm); g.save(); g.globalAlpha = alpha; g.fillStyle = fill; g.beginPath(); g.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.3, ry), 0, 0, TAU); g.fill(); g.restore(); };
  // Put the ground back over a tank where a hill or block stands in front of it.
  const occlude = (cx, cy, R, depth, groundM) => {
    const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), x1 = Math.min(w, cx + R), y1 = Math.min(h, cy + R);
    if (x1 <= x0 || y1 <= y0) return;
    const { vx, vy, qd, qz, qb, blockInfo } = ground, W1 = N + 1, polys = [];
    for (let q = 0; q < N * N; q++) {
      if (qd[q] <= depth || qz[q] < groundM + 1.2) continue;
      if (qb[q * 4] > x1 || qb[q * 4 + 2] < x0 || qb[q * 4 + 1] > y1 || qb[q * 4 + 3] < y0) continue;
      const i = q % N, j = (q - i) / N, i0 = j * W1 + i; polys.push([i0, i0 + 1, i0 + W1 + 1, i0 + W1]);
    }
    const near = blockInfo.filter(b => b.depth > depth && b.box[0] < x1 && b.box[2] > x0 && b.box[1] < y1 && b.box[3] > y0);
    if (!polys.length && !near.length) return;
    const blit = () => { g.drawImage(ground.canvas, x0 * effRatio, y0 * effRatio, (x1 - x0) * effRatio, (y1 - y0) * effRatio, x0, y0, x1 - x0, y1 - y0); };
    if (polys.length) {
      g.save(); g.beginPath();
      for (const [a, b, c, d] of polys) { g.moveTo(vx[a], vy[a]); g.lineTo(vx[b], vy[b]); g.lineTo(vx[c], vy[c]); g.lineTo(vx[d], vy[d]); g.closePath(); }
      g.clip(); blit(); g.restore();
    }
    for (const b of near) { g.save(); g.beginPath(); b.hull.forEach((p, n) => n ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); g.clip(); blit(); g.restore(); }
  };

  // A prism from a local outline (forward, right) turned by `rad`, between two heights. Faces are lit by their direction.
  const prism = (cx, cy, rad, outline, z0, z1, rgb, topF = 1.08, edge = 'rgba(0,0,0,.5)') => {
    const c = Math.cos(rad), s = Math.sin(rad), wp = outline.map(([lx, ly]) => [cx + lx * c - ly * s, cy + lx * s + ly * c]);
    const bot = wp.map(([x, y]) => proj(x, y, z0)), top = wp.map(([x, y]) => proj(x, y, z1)), faces = [];
    for (let k = 0; k < wp.length; k++) {
      const n = (k + 1) % wp.length, ex = wp[n][0] - wp[k][0], ey = wp[n][1] - wp[k][1], el2 = Math.hypot(ex, ey) || 1, nx = ey / el2, ny = -ex / el2;
      faces.push({ k, n, d: (bot[k][2] + bot[n][2]) / 2, f: clamp(0.62 + 0.5 * (nx * LIGHT[0] + ny * LIGHT[1]), 0.36, 1.05) });
    }
    faces.sort((a, b) => a.d - b.d);
    for (const f of faces) {
      g.fillStyle = shade(rgb, f.f); g.beginPath(); g.moveTo(bot[f.k][0], bot[f.k][1]); g.lineTo(bot[f.n][0], bot[f.n][1]); g.lineTo(top[f.n][0], top[f.n][1]); g.lineTo(top[f.k][0], top[f.k][1]); g.closePath(); g.fill();
      g.strokeStyle = edge; g.lineWidth = 0.6; g.stroke();
    }
    g.fillStyle = shade(rgb, topF); g.beginPath(); g.moveTo(top[0][0], top[0][1]); for (let k = 1; k < top.length; k++) g.lineTo(top[k][0], top[k][1]); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 0.7; g.stroke();
    return top;
  };
  const poly = (pts, fill, stroke = null, width = 1) => { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke(); } };

  const overlay = [];   // labels and health bars, drawn last so a tank behind a block can still be read
  const WRECK = [46, 42, 40], TRACK = [40, 46, 52];
  // How see-through a cloaked tank is: fading out as the cloak forms, back in when it ends.
  const cloakOf = (p, wreck) => {
    const c = wreck ? null : windowAt(p.wins, t, 'cloak', 0.6); if (!c) return 1;
    return t < c.tForm ? lerp(1, 0.38, clamp((t - c.t0) / Math.max(0.3, c.tForm - c.t0), 0, 1)) : t <= c.t1 ? 0.38 + 0.08 * Math.sin(t * 9) : lerp(0.38, 1, clamp((t - c.t1) / 0.6, 0, 1));
  };
  // One tank or wreck, in two passes: 'under' (its shadow and rings, before the models) and 'over' (the model when the graphics
  // card isn't drawing it, and its markings). Returns where it sits on screen.
  const drawTank = (tk, pass) => {
    const { p, here, ori, wreck } = tk, col = colors[p.side], rgb = wreck ? WRECK : rgbOf(g, col), sh = shapeOf(p.code, p.tclass, silhouettes);
    const jetWin = !wreck && p.code === 'Vtol' ? windowAt(p.wins, t, 'jet') : null, jet = !!jetWin && t >= jetWin.tForm;
    // Keep ground tanks anchored flush on the terrain; only flying Ikarus (jet form) lifts off the ground.
    const gz = sampleZ(here.x, here.y), air = jet && ori?.z != null && ori.z > gz + 1.5, tz = air ? ori.z : gz;
    // One scale for every tank, so they keep their real sizes next to each other. Zoomed in it is 1: true to the map. Zoomed
    // out a tank would be a few pixels long, so all of them are drawn larger, by the same amount.
    const k = clamp(22 / (760 * baseScale), 1, 3.4), f = 100 * k, Hm = m => m * k / zScale;
    const hull = ((ori?.hull ?? 0) * Math.PI) / 180, hc = Math.cos(hull), hs = Math.sin(hull);
    const alpha = cloakOf(p, wreck) * (here.held ? 0.55 : 1);
    const gp = proj(here.x, here.y, gz), tp = proj(here.x, here.y, tz), reach = Math.max(sh.L1, -sh.L0) * f, footR = reach * baseScale;
    const place = () => { const top = proj(here.x, here.y, tz + Hm(sh.th + 0.3)); return { cx: tp[0], cy: (tp[1] + top[1]) / 2, R: Math.max(footR * 1.5, 18) + Math.abs(tp[1] - top[1]) * 0.6, anchor: top, gz, tz, reach, f, k, sh, jet, alpha }; };
    if (pass === 'under') {
    g.save(); if (alpha < 1) g.globalAlpha = alpha;
    g.fillStyle = 'rgba(0,0,0,.42)'; g.beginPath(); g.ellipse(gp[0], gp[1], footR * (jet ? 1.3 : 1.0), footR * (jet ? 1.3 : 1.0) * sinT * 0.8, 0, 0, TAU); g.fill();
    if (!wreck) {
      if (p.me) {   // Unmistakable marker on YOUR tank so you never lose track of yourself in 3D view.
        g.save(); g.strokeStyle = col; g.lineWidth = 2.4; g.globalAlpha = 0.95;
        g.beginPath(); g.ellipse(gp[0], gp[1], footR * 1.48, footR * 1.48 * sinT, 0, 0, TAU); g.stroke();
        g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.globalAlpha = 0.65;
        g.beginPath(); g.ellipse(gp[0], gp[1], footR * 1.82, footR * 1.82 * sinT, 0, 0, TAU); g.stroke();
        g.restore();
      }
      if (inWindow(p.line?.spotted, t)) { g.save(); g.strokeStyle = spotColor; g.globalAlpha = .8; g.lineWidth = 1.4; g.setLineDash([4, 3]); g.beginPath(); g.ellipse(gp[0], gp[1], footR * 1.6, footR * 1.6 * sinT, 0, 0, TAU); g.stroke(); g.restore(); }
      if (p.name === focus && !p.me) { g.save(); g.strokeStyle = '#fff'; g.globalAlpha = .9; g.lineWidth = 1.6; g.beginPath(); g.ellipse(gp[0], gp[1], footR * 1.3, footR * 1.3 * sinT, 0, 0, TAU); g.stroke(); g.restore(); }
      if (air) { g.save(); g.strokeStyle = col; g.globalAlpha = .55; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(gp[0], gp[1]); g.lineTo(tp[0], tp[1]); g.stroke(); g.restore(); }
    }
    if (sh.hover && !wreck && !jet) { g.globalAlpha = 0.35; g.strokeStyle = '#67e8f9'; g.lineWidth = 1.2; g.beginPath(); g.ellipse(gp[0], gp[1], footR * 0.85, footR * 0.85 * sinT, 0, 0, TAU); g.stroke(); }
    g.restore(); return place();
    }
    g.save(); if (alpha < 1) g.globalAlpha = alpha;
    if (jet) {
      // The plane form: a long fuselage, swept wings and a fin, flying at the altitude the replay recorded.
      const m = (a, b) => [a * f, b * f], wing = [m(1.1, -0.55), m(-1.6, -4.6), m(-2.7, -4.4), m(-1.8, -0.55), m(-1.8, 0.55), m(-2.7, 4.4), m(-1.6, 4.6), m(1.1, 0.55)];
      const body = [m(3.6, 0), m(2.3, -0.62), m(-2.7, -0.68), m(-3.3, 0), m(-2.7, 0.68), m(2.3, 0.62)], fin = [m(-1.9, -0.08), m(-3.5, -0.08), m(-3.5, 0.08), m(-1.9, 0.08)];
      if (t < jetWin.tForm + 3.2) { const a = tp, r = 1 - (t - jetWin.tForm) / 3.2; g.save(); g.globalAlpha = 0.5 * r; g.fillStyle = '#fb923c'; g.beginPath(); g.arc(a[0] - hc * reach * baseScale * 0.9, a[1] - hs * reach * baseScale * 0.9 * sinT, 3 + 4 * r, 0, TAU); g.fill(); g.restore(); }
      for (let n = 1; n <= 6; n++) {   // contrail
        const q = pos(p, t - n * 0.3), qo = orientAt(p, t - n * 0.3); if (!q) break;
        const a = proj(q.x, q.y, qo?.z ?? tz); g.save(); g.globalAlpha = 0.42 * (1 - n / 7); g.fillStyle = '#e2e8f0'; g.beginPath(); g.arc(a[0], a[1], Math.max(1.2, 3.4 - n * 0.35), 0, TAU); g.fill(); g.restore();
      }
      prism(here.x, here.y, hull, wing, tz + Hm(0.45), tz + Hm(0.62), rgb, 1.0);
      prism(here.x, here.y, hull, body, tz + Hm(0.2), tz + Hm(0.95), rgb, 1.2);
      prism(here.x, here.y, hull, fin, tz + Hm(0.9), tz + Hm(1.9), rgb, 1.0);
      const nose = proj(here.x + hc * 3.6 * f, here.y + hs * 3.6 * f, tz + Hm(0.6)); g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(nose[0], nose[1], 1.8, 0, TAU); g.fill();
    } else {
      const mesh = meshes?.get(p.code) ?? meshes?.get(p.tank) ?? null;
      const turDeg = wreck ? (ori?.turret ?? ori?.hull ?? 0) + 24 + hash(p.died ?? 1, 2) * 40 : (sh.tl ? (ori?.turret ?? ori?.hull ?? 0) : (ori?.hull ?? 0));
      const turRad = turDeg * Math.PI / 180, raise = !wreck && windowAt(p.wins, t, 'raise') ? Hm(1.1) * clamp((t - windowAt(p.wins, t, 'raise').t0) / 1.2, 0, 1) : 0;
      const pitch = wreck ? -0.5 : ((ori?.pitch ?? 0) * Math.PI) / 180;
      const tcx = here.x + hc * sh.tx * f + (wreck ? -hs * sh.W * f * 0.25 : 0), tcy = here.y + hs * sh.tx * f + (wreck ? hc * sh.W * f * 0.25 : 0);
      const tz0 = tz + Hm(sh.H) + raise - (wreck ? Hm(0.25) : 0), tz1 = tz + Hm(Math.max(sh.th, sh.H + 0.3)) + raise - (wreck ? Hm(0.25) : 0);
      const barrelLen = Math.max(1, sh.gl) * f, bz0 = tz + Hm(sh.gy) + raise - (wreck ? Hm(0.4) : 0);
      const bx0 = sh.tl ? tcx : here.x + hc * sh.tx * f, by0 = sh.tl ? tcy : here.y + hs * sh.tx * f;
      const bx1 = bx0 + Math.cos(turRad) * Math.cos(pitch) * barrelLen, by1 = by0 + Math.sin(turRad) * Math.cos(pitch) * barrelLen, bz1 = bz0 + Hm(Math.sin(pitch) * sh.gl);
      const b0 = proj(bx0, by0, bz0), b1 = proj(bx1, by1, bz1), barrelBehind = b1[2] < b0[2], bw = clamp(0.55 * f * baseScale * (sh.fat ?? 1), 2, 6);
      const drawBarrel = () => { g.lineCap = 'round'; g.strokeStyle = 'rgba(0,0,0,.75)'; g.lineWidth = bw + 2; g.beginPath(); g.moveTo(b0[0], b0[1]); g.lineTo(b1[0], b1[1]); g.stroke(); g.strokeStyle = wreck ? '#4a4540' : '#e8eef0'; g.lineWidth = bw; g.beginPath(); g.moveTo(b0[0], b0[1]); g.lineTo(b1[0], b1[1]); g.stroke(); g.lineCap = 'butt'; };

      if (!(gl && mesh)) {
        const body = bodyOutline(sh, f), trackW = sh.W * f * 0.3;
        const ride = sh.hover ? Hm(0.5) : 0;
        const side = s => { const y0 = s * sh.W * f, y1 = s * (sh.W * f - trackW); return [[sh.L1 * f * 0.9, y0], [sh.L1 * f * 0.9, y1], [sh.L0 * f * 0.92, y1], [sh.L0 * f * 0.92, y0]]; };
        const sideDepth = s => proj(here.x - hs * s * sh.W * f, here.y + hc * s * sh.W * f, tz)[2];
        const farS = sideDepth(1) < sideDepth(-1) ? 1 : -1, tcol = wreck ? [30, 28, 27] : TRACK;
        if (sh.hover) prism(here.x, here.y, hull, body.map(([a, b]) => [a * 0.9, b * 0.9]), tz, tz + Hm(0.5), [30, 36, 44], 1.0);
        else prism(here.x, here.y, hull, side(farS), tz, tz + Hm(sh.H * 0.5), tcol, 1.0);
        prism(here.x, here.y, hull, body, tz + (sh.hover ? ride : Hm(sh.H * 0.2)), tz + Hm(sh.H), rgb, 1.08);
        if (!sh.hover) prism(here.x, here.y, hull, side(-farS), tz, tz + Hm(sh.H * 0.5), tcol, 1.0);
        if (!wreck) { const nose = [[sh.L1 * f * 0.96, 0], [sh.L1 * f * 0.55, -sh.W * f * 0.28], [sh.L1 * f * 0.55, sh.W * f * 0.28]]; g.fillStyle = 'rgba(255,255,255,.82)'; g.beginPath(); nose.forEach(([lx, ly], i) => { const q = proj(here.x + lx * hc - ly * hs, here.y + lx * hs + ly * hc, tz + Hm(sh.H) + 0.02); i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); }); g.closePath(); g.fill(); }
        if (sh.kind === 'shield' && !wreck) prism(here.x, here.y, hull, [[sh.L1 * f * 1.06, -sh.W * f * 0.78], [sh.L1 * f * 1.06, sh.W * f * 0.78], [sh.L1 * f * 0.94, sh.W * f * 0.78], [sh.L1 * f * 0.94, -sh.W * f * 0.78]], tz, tz + Hm(sh.H * 1.2), [186, 182, 176], 1.0);
        const tOutline = sh.turretPoly ? sh.turretPoly.map(([x, z]) => [x * f, z * f]) : sh.tl ? Array.from({ length: 8 }, (_, i) => { const a = i / 8 * TAU; return [Math.cos(a) * sh.tl * f, Math.sin(a) * sh.tw * f]; }) : null;
        if (raise > 0) { g.strokeStyle = 'rgba(30,30,34,.85)'; g.lineWidth = 1.4; for (const s of [-1, 1]) { const a = proj(tcx - hs * s * sh.tw * f * 0.6, tcy + hc * s * sh.tw * f * 0.6, tz + Hm(sh.H)), b = proj(tcx - hs * s * sh.tw * f * 0.6, tcy + hc * s * sh.tw * f * 0.6, tz0); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); } }
        if (barrelBehind) drawBarrel();
        if (tOutline) prism(tcx, tcy, turRad, tOutline, tz0, tz1, rgb, 1.18);
        if (!barrelBehind) drawBarrel();
      }
      // Subtle nose dot on real meshes too so heading pops at a glance.
      if (mesh && !wreck) { const noseP = proj(here.x + hc * sh.L1 * f * 0.9, here.y + hs * sh.L1 * f * 0.9, tz + Hm(sh.H * 0.7)); g.fillStyle = 'rgba(255,255,255,.85)'; g.beginPath(); g.arc(noseP[0], noseP[1], 1.6, 0, TAU); g.fill(); }
      // A few signature touches, so the models do not all read the same.
      if (!wreck) {
        const topP = proj(tcx, tcy, tz1);
        if (p.code === 'Slow') { g.strokeStyle = '#bae6fd'; g.lineWidth = 1.4; g.beginPath(); g.ellipse(topP[0], topP[1], sh.tl * f * baseScale * 0.55, sh.tl * f * baseScale * 0.55 * sinT, 0, 0, TAU); g.stroke(); }
        else if (p.code === 'Healer') { g.fillStyle = '#fff'; const a = sh.tw * f * baseScale * 0.5; g.fillRect(topP[0] - a, topP[1] - 1, 2 * a, 2); g.fillRect(topP[0] - 1, topP[1] - a * sinT - 1, 2, 2 * a * sinT + 2); }
        else if (p.code === 'Sonar') { g.strokeStyle = '#e0f2fe'; g.lineWidth = 1.4; g.beginPath(); g.ellipse(topP[0], topP[1] - 3, sh.tl * f * baseScale * 0.5, sh.tl * f * baseScale * 0.3, 0, 0, TAU); g.stroke(); }
        else if (p.code === 'Drone') { g.fillStyle = '#fff'; g.beginPath(); g.arc(topP[0], topP[1], 1.6, 0, TAU); g.fill(); }
      }
      if (wreck) {
        // Embers on the hull.
        for (let n = 0; n < 3; n++) { const a = proj(here.x + hc * (n - 1) * sh.L1 * f * 0.45 + hs * (hash(p.died ?? 1, n) - 0.5) * sh.W * f, here.y + hs * (n - 1) * sh.L1 * f * 0.45 - hc * (hash(p.died ?? 1, n) - 0.5) * sh.W * f, tz + Hm(sh.H) + 0.02), fl = 0.5 + 0.5 * Math.sin(t * 7 + n * 2.1); g.fillStyle = `rgba(251,146,60,${(0.35 + 0.5 * fl).toFixed(2)})`; g.beginPath(); g.arc(a[0], a[1], 1.4 + fl, 0, TAU); g.fill(); }
        // A thin strip in the team colour, so the wreck still says whose it was.
        const sa = proj(here.x - hc * sh.L1 * f * 0.3, here.y - hs * sh.L1 * f * 0.3, tz + Hm(sh.H) + 0.03), sb = proj(here.x + hc * sh.L1 * f * 0.3, here.y + hs * sh.L1 * f * 0.3, tz + Hm(sh.H) + 0.03); g.strokeStyle = col; g.globalAlpha = 0.85; g.lineWidth = 2; g.beginPath(); g.moveTo(sa[0], sa[1]); g.lineTo(sb[0], sb[1]); g.stroke();
      }
    }
    g.restore();
    return place();
  };
  // The same tank as drawTank, on the graphics card: tilted to the slope it stands on, at full detail.
  function glTank(tk) {
    const { p, here, ori, wreck } = tk, mesh = meshes?.get(p.code) ?? meshes?.get(p.tank); if (!mesh) return;
    const jetWin = !wreck && p.code === 'Vtol' ? windowAt(p.wins, t, 'jet') : null; if (jetWin && t >= jetWin.tForm) return;   // the plane form has no armor model
    const sh = shapeOf(p.code, p.tclass, silhouettes), k = clamp(22 / (760 * baseScale), 1, 3.4), f = 100 * k, hull = (ori?.hull ?? 0) * Math.PI / 180, d = 300 * k;
    const slope = [(sampleZ(here.x + d, here.y) - sampleZ(here.x - d, here.y)) * zExag / (2 * d), (sampleZ(here.x, here.y + d) - sampleZ(here.x, here.y - d)) * zExag / (2 * d)].map(v => clamp(v, -0.8, 0.8));
    const turret = wreck ? ((ori?.turret ?? ori?.hull ?? 0) + 24 + hash(p.died ?? 1, 2) * 40) * Math.PI / 180 : (ori?.turret ?? ori?.hull ?? 0) * Math.PI / 180;
    const rw = !wreck && windowAt(p.wins, t, 'raise'), lift = wreck ? [0, sh.W * 0.22, -0.2] : [0, 0, rw ? 1.1 * clamp((t - rw.t0) / 1.2, 0, 1) : 0], pivot = mesh.pivot ? [mesh.pivot[1], mesh.pivot[0], mesh.pivot[2]] : [sh.tx, 0, sh.H];
    gl.tank({ mesh, at: [here.x - V.cxW, here.y - V.cyW, up3(sampleZ(here.x, here.y)) - mesh.lo[2] * f], size: f, hull, turret, lift, pivot, slope, light: LIGHT, shade: [0.44, 0.56, 0.12, 1.25],
      tint: (wreck ? WRECK : rgbOf(g, colors[p.side])).map(v => v / 255), tracks: (wreck ? [30, 28, 27] : TRACK).map(v => v / 255), alpha: cloakOf(p, wreck) * (here.held ? 0.55 : 1),
      gun: { length: Math.max(1, (sh.tx + sh.gl) - pivot[0]), width: 0.3 * (sh.fat ?? 1) + 0.12 * Math.min(2, k - 1), pitch: wreck ? -0.18 : (ori?.pitch ?? 0) * Math.PI / 180, up: sh.gy, color: wreck ? [0.29, 0.27, 0.25] : [0.86, 0.9, 0.92] } });
  }
  // Smoke rising from a wreck, drawn over everything near it.
  const wreckSmoke = (p, here, gz, sh, f) => {
    const age = t - p.died, strength = age < 40 ? 1 - age / 80 : 0.5 - Math.min(0.3, (age - 40) / 600), base = proj(here.x, here.y, gz);
    for (let n = 0; n < 5; n++) {
      const ph = ((t * 0.35 + n / 5) % 1), rise = ph * sh.H * 4 * f * baseScale * 0.5 + 4, drift = (hash(p.died ?? 1, n + 5) - 0.5) * 16 * ph + ph * 9;
      g.fillStyle = `rgba(${28 + n * 5},${28 + n * 5},${30 + n * 5},${(0.34 * strength * (1 - ph)).toFixed(3)})`; g.beginPath(); g.arc(base[0] + drift, base[1] - rise - sh.H * f * baseScale * 0.5, 3 + ph * 8 + n * 0.4, 0, TAU); g.fill();
    }
  };

  // ---- Depth-sorted list: tanks and wrecks ----
  const things = [];
  for (const p of P) {
    if (p.died != null && t >= p.died) {
      const at = p.death?.x != null ? { x: p.death.x, y: p.death.y } : (pos(p, p.died - 0.05) ?? pos(p, p.died - 1.5) ?? null);
      if (!at) continue;
      const ori = orientAt(p, p.died - 0.05) ?? orientAt(p, p.died);
      things.push({ p, here: at, ori, wreck: true, ry: proj(at.x, at.y, 0)[2] }); continue;
    }
    const here = pos(p, t); if (!here) continue;
    things.push({ p, here, ori: orientAt(p, t), wreck: false, ry: proj(here.x, here.y, 0)[2] });
  }
  things.sort((a, b) => a.ry - b.ry);

  // ---- Under the tanks: mines (small markers) and ability marks on the ground ----
  if (view.abilities) {
    for (let n = 0; n < mines.length; n++) {
      const m = mines[n], age = t - m.t; if (age < 0.4 || age > 90 || m.x == null) continue;
      const own = byName.get(m.owner), c = own ? colors[own.side] : '#ef4444', zz = m.z != null ? m.z / 100 : sampleZ(m.x, m.y), a = proj(m.x, m.y, zz), fade = clamp((90 - age) / 10, 0.25, 1), blink = 0.5 + 0.5 * Math.sin(t * 6 + n);
      g.save(); g.globalAlpha = fade; g.fillStyle = 'rgba(20,24,28,.9)'; g.strokeStyle = c; g.lineWidth = 1.3; g.beginPath(); g.ellipse(a[0], a[1], 3.4, 2.3, 0, 0, TAU); g.fill(); g.stroke();
      g.fillStyle = `rgba(239,68,68,${(0.45 + 0.55 * blink).toFixed(2)})`; g.beginPath(); g.arc(a[0], a[1] - 1.2, 1.3, 0, TAU); g.fill(); g.restore();
      mark({ px: a[0], py: a[1], ability: { kind: 'mines', t: m.t, x: m.x, y: m.y, owner: own, end: m.t + 90, likely: false, estimated: true } });
    }
    for (const a of abilities) {
      if (a.t > t || a.x == null) continue;
      const age = t - a.t, zz = a.z != null ? a.z / 100 : sampleZ(a.x, a.y);
      if (a.kind === 'spot_pulse' && t <= (a.end ?? a.t + 3)) {
        const span = (a.end ?? a.t + 3) - a.t, r = (age / span) * 3500, fade = 1 - age / span; ringG(a.x, a.y, zz, r, '#22d3ee', 2.2, 0.9 * fade); ringG(a.x, a.y, zz, r * 0.6, '#a5f3fc', 1.2, 0.6 * fade);
        const cp = proj(a.x, a.y, zz); g.fillStyle = '#22d3ee'; g.beginPath(); g.arc(cp[0], cp[1], 2.4, 0, TAU); g.fill(); mark({ px: cp[0], py: cp[1], ability: a });
      } else if (a.kind === 'mortar' && age < 3.2) {
        // The bomb's flight is not in the replay: a dashed guide from its owner to where it was first seen, and a ring where it landed.
        const o = a.owner && pos(a.owner, a.t), cp = proj(a.x, a.y, zz), fade = 1 - age / 3.2;
        if (o) { const oz = sampleZ(o.x, o.y) + 2.4, mid = proj((o.x + a.x) / 2, (o.y + a.y) / 2, Math.max(oz, zz) + Math.hypot(o.x - a.x, o.y - a.y) / 4000), s = proj(o.x, o.y, oz); g.save(); g.globalAlpha = 0.7 * fade; g.strokeStyle = '#fb923c'; g.lineWidth = 1.6; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(s[0], s[1]); g.quadraticCurveTo(mid[0], mid[1] - 8, cp[0], cp[1]); g.stroke(); g.restore(); }
        ringG(a.x, a.y, zz, 400 + age * 900, '#fb923c', 2.4, fade); ringG(a.x, a.y, zz, 200 + age * 450, '#fde68a', 1.6, fade);
        g.fillStyle = '#fb923c'; g.beginPath(); g.arc(cp[0], cp[1], 2.6, 0, TAU); g.fill(); mark({ px: cp[0], py: cp[1], ability: a });
      } else if (a.kind === 'bush' && age < 25) {
        const cp = proj(a.x, a.y, zz), r = Math.max(2.6, 480 * baseScale), grow = Math.min(1, age / 0.8), fade = age > 18 ? 1 - (age - 18) / 7 : 1;
        g.save(); g.globalAlpha = 0.92 * fade; const gr = g.createRadialGradient(cp[0] - r * 0.3, cp[1] - r * 0.7, 1, cp[0], cp[1] - r * 0.4, r * 1.2); gr.addColorStop(0, '#bef264'); gr.addColorStop(1, '#3f7d20'); g.fillStyle = gr; g.beginPath(); g.ellipse(cp[0], cp[1] - r * 0.45 * grow, r * grow, r * 0.85 * grow, 0, 0, TAU); g.fill(); g.restore();
        mark({ px: cp[0], py: cp[1], ability: a });
      }
    }
  }

  // Smoke walls standing now: where, how high and which way. A wall runs across the way it faces.
  const walls = view.abilities ? abilities.filter(a => a.kind === 'smoke' && a.x != null && a.yaw != null && a.t <= t && t <= (a.end ?? a.t + SMOKE_WALL.seconds)).map(a => {
    const left = (a.end ?? a.t + SMOKE_WALL.seconds) - t, grow = clamp((t - a.t) / 1.2, 0, 1), rad = ((a.yaw ?? 0) + 90) * Math.PI / 180, tall = clamp(16 / (SMOKE_WALL.high * 100 * baseScale), 1, 3);
    const len = Math.max(SMOKE_WALL.long * 100, 26 / baseScale) * (0.3 + 0.7 * grow), dir = [Math.cos(rad), Math.sin(rad)], z = Math.min(sampleZ(a.x, a.y), a.z != null ? a.z / 100 : Infinity);
    return { a, z, len, dir, high: SMOKE_WALL.high * tall * (0.25 + 0.75 * grow), fade: left < 3 ? Math.max(0.15, left / 3) : 1, ends: [-0.5, 0.5].map(u => { const x = a.x + dir[0] * len * u, y = a.y + dir[1] * len * u; return [x, y, sampleZ(x, y)]; }) };
  }) : [];
  const loose = view.abilities ? abilities.filter(a => a.kind === 'smoke' && a.x != null && a.yaw == null && a.t <= t && t <= (a.end ?? a.t + SMOKE_WALL.seconds)) : [];
  for (const a of loose) ringG(a.x, a.y, sampleZ(a.x, a.y), Math.max(SMOKE_WALL.long * 50, 13 / baseScale), '#e8eef5', 1.8, 0.85, [5, 5]);   // facing not in the replay: no wall is drawn
  for (const q of walls) {   // its foot on the ground, so the exact line it blocks can be read from above
    const [p0, p1] = q.ends.map(e => proj(...e)); g.save(); g.lineCap = 'round'; g.globalAlpha = 0.5 * q.fade; g.strokeStyle = 'rgba(10,16,20,.9)'; g.lineWidth = 5; g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke(); g.restore();
  }

  // ---- The tanks and wrecks: shadows and rings, the models, then markings, back to front ----
  const smokes = [];
  for (const tk of things) drawTank(tk, 'under');
  if (gl) {
    gl.begin(V.scene(effRatio)); gl.ground(groundPart(terrain, V, !!view.isoBlocks, { depthOnly: true, bias: 250 }));
    for (const tk of things) glTank(tk);
    for (const q of [...walls].sort((a, b) => proj(a.a.x, a.a.y, a.z)[2] - proj(b.a.x, b.a.y, b.z)[2])) {
      const [e0, e1] = q.ends, foot = [(e0[0] + e1[0]) / 2 - V.cxW, (e0[1] + e1[1]) / 2 - V.cyW, (up3(e0[2]) + up3(e1[2])) / 2], along = [e1[0] - e0[0], e1[1] - e0[1], up3(e1[2]) - up3(e0[2])];
      for (const side of [-1, 1]) gl.smoke({ at: [foot[0] - q.dir[1] * 60 * side, foot[1] + q.dir[0] * 60 * side, foot[2] - 60], along, up: [0, 0, q.high * 100], alpha: 0.72 * q.fade, time: t, seed: q.a.t % 17 + side });
    }
    g.drawImage(gl.canvas, 0, 0, w, h);
  }
  for (const tk of things) {
    const sh = shapeOf(tk.p.code, tk.p.tclass, silhouettes), at = drawTank(tk, 'over'), depth = tk.ry + cellW * 1.2 + at.reach * 0.4;
    if (!gl) occlude(at.cx, at.cy, at.R, depth, at.gz);
    if (tk.wreck) { smokes.push([tk, at, sh]); mark({ px: at.cx, py: at.cy, tank: tk.p }); continue; }
    overlay.push({ p: tk.p, x: at.anchor[0], y: at.anchor[1] - 8, r: at.reach * baseScale });
    mark({ px: at.anchor[0], py: at.anchor[1], tank: tk.p });
    // The effect of an ability this tank is using.
    if (view.abilities) {
      const wins = (tk.p.wins ?? []).filter(q => t >= q.t0 && t <= q.t1 + 0.4);
      for (const q of wins) {
        const fx = ABILITY_FX[q.kind]; if (!fx || q.kind === 'bubble' || q.kind === 'smoke') continue;
        const age = t - q.t0, left = clamp((q.t1 - t) / 0.4, 0, 1), cx = tk.here.x, cy = tk.here.y, r0 = at.reach * 1.25;
        if (q.kind === 'cloak') { for (let n = 0; n < 3; n++) ringG(cx, cy, at.gz, r0 * (0.8 + 0.35 * ((age * 0.8 + n / 3) % 1)), fx.color, 1.2, 0.5 * left); continue; }
        if (q.kind === 'jet') { if (t < q.tForm) ringG(cx, cy, at.gz, r0 * (1.6 - 0.9 * ((t - q.t0) / Math.max(0.3, q.tForm - q.t0))), fx.color, 2, 0.9); continue; }
        if (q.kind === 'shell') { discG(cx, cy, at.gz, r0 * 1.15, 'rgba(34,211,238,.13)', left); ringG(cx, cy, at.gz, r0 * 1.15, fx.color, 2, 0.9 * left); ringG(cx, cy, at.gz + 0.1, r0 * 1.15 * (0.55 + 0.45 * ((age * 0.7) % 1)), '#a5f3fc', 1, 0.55 * left); continue; }
        if (q.kind === 'siege') { ringG(cx, cy, at.gz, r0, fx.color, 2, 0.9 * left, [5, 3]); continue; }
        if (q.kind === 'raise') { ringG(cx, cy, at.gz, r0, fx.color, 1.6, 0.85 * left, [3, 3]); continue; }
        if (q.kind === 'heal') { ringG(cx, cy, at.gz, r0 * (0.6 + 1.2 * ((age * 0.9) % 1)), fx.color, 2.2, 0.9 * (1 - ((age * 0.9) % 1)) * left); continue; }
        if (q.kind === 'ram') { const hh = ((tk.ori?.hull ?? 0) * Math.PI) / 180, hc = Math.cos(hh), hs = Math.sin(hh); g.save(); g.globalAlpha = 0.8 * left; g.strokeStyle = fx.color; g.lineWidth = 1.6; for (const s of [-0.6, 0, 0.6]) { const a = proj(cx - hc * r0 * 0.6 - hs * s * r0 * 0.7, cy - hs * r0 * 0.6 + hc * s * r0 * 0.7, at.gz + 0.8), b = proj(cx - hc * r0 * 1.8 - hs * s * r0 * 0.7, cy - hs * r0 * 1.8 + hc * s * r0 * 0.7, at.gz + 0.8); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); } g.restore(); continue; }
        if (q.kind === 'sonar') { ringG(cx, cy, at.gz, 600 + (age / Math.max(0.5, q.t1 - q.t0)) * 3600, fx.color, 2.2, 0.9 * (1 - age / Math.max(0.5, q.t1 - q.t0))); continue; }
        if (q.kind === 'teleport') { const c0 = proj(cx, cy, at.gz), c1 = proj(cx, cy, at.gz + 14 / zScale); g.save(); g.globalAlpha = 0.5 * left; g.strokeStyle = fx.color; g.lineWidth = 3; g.beginPath(); g.moveTo(c0[0], c0[1]); g.lineTo(c1[0], c1[1]); g.stroke(); g.restore(); ringG(cx, cy, at.gz, r0 * (1.4 - 0.7 * clamp(age / 1.5, 0, 1)), fx.color, 2, 0.8 * left); continue; }
        ringG(cx, cy, at.gz, r0 * (1 + 0.5 * clamp(age / 1.2, 0, 1)), fx.color, 1.8, 0.8 * left);
      }
    }
  }
  for (const [tk, at, sh] of smokes) wreckSmoke(tk.p, tk.here, at.gz, sh, at.f);

  // ---- Over the tanks: domes, smoke, missiles ----
  if (view.abilities) {
    for (const a of abilities) {
      if (a.t > t || (a.end != null && t > a.end) || a.x == null) continue;
      const age = t - a.t, zz = a.z != null ? a.z / 100 : sampleZ(a.x, a.y);
      if (a.kind === 'bubble') {
        // An expanding translucent dome: starts small and grows smoothly over its duration.
        const span = Math.max(4, Math.min((a.end != null ? a.end - a.t : 12), 12));
        const grow = clamp(age / span, 0, 1), e = 1 - Math.pow(1 - grow, 2), rCm = BUBBLE_R * (a.scale ?? 1) * (0.12 + 0.88 * e), fade = a.end != null ? clamp((a.end - t) / 1.5, 0, 1) : 1;
        const cp = proj(a.x, a.y, zz), R = Math.max(3.5, rCm * baseScale);
        g.save(); g.globalAlpha = fade;
        const gr = g.createRadialGradient(cp[0] - R * 0.3, cp[1] - R * 0.55, R * 0.08, cp[0], cp[1] - R * 0.25, R * 1.1); gr.addColorStop(0, 'rgba(224,242,254,.30)'); gr.addColorStop(0.7, 'rgba(56,189,248,.16)'); gr.addColorStop(1, 'rgba(14,165,233,.38)');
        g.fillStyle = gr; g.beginPath(); g.arc(cp[0], cp[1], R, Math.PI, TAU); g.ellipse(cp[0], cp[1], R, R * sinT, 0, 0, Math.PI); g.closePath(); g.fill();
        g.strokeStyle = 'rgba(125,211,252,.9)'; g.lineWidth = 1.8; g.stroke();
        g.strokeStyle = 'rgba(224,242,254,.55)'; g.lineWidth = 1; g.beginPath(); g.ellipse(cp[0], cp[1] - R * 0.45, R * 0.87, R * 0.87 * sinT, 0, Math.PI, TAU); g.stroke();   // a latitude line
        for (let n = 0; n < 2; n++) { const ph = (age * 0.6 + n / 2) % 1; g.strokeStyle = `rgba(186,230,253,${(0.6 * (1 - ph)).toFixed(2)})`; g.lineWidth = 1.2; g.beginPath(); g.ellipse(cp[0], cp[1], R * (0.35 + 0.65 * ph), R * (0.35 + 0.65 * ph) * sinT, 0, 0, TAU); g.stroke(); }
        if (a.end != null && grow >= 1) { g.font = '700 10px system-ui, "Segoe UI", sans-serif'; g.textAlign = 'center'; const txt = `${a.owner ? (a.owner.me ? 'Your' : a.owner.name) + ' ' : ''}bubble ${Math.max(0, Math.ceil(a.end - t))}s`; g.lineWidth = 3; g.strokeStyle = 'rgba(6,24,38,.85)'; const ty = cp[1] + R * sinT + 12; g.strokeText(txt, cp[0], ty); g.fillStyle = '#bae6fd'; g.fillText(txt, cp[0], ty); g.textAlign = 'left'; }
        g.restore(); mark({ px: cp[0], py: cp[1] - R * 0.4, ability: a });
      }
    }
    for (const a of loose) { const at = proj(a.x, a.y, sampleZ(a.x, a.y)); mark({ px: at[0], py: at[1], ability: a }); }
    for (const q of walls) {
      const [p0, p1] = q.ends.map(e => proj(...e)), rise = q.high * 100 * V.cosT * baseScale, mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2 - rise * 0.55;
      if (!gl) { g.save(); g.globalAlpha = 0.72 * q.fade; g.fillStyle = '#dbe3ec'; g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.lineTo(p1[0], p1[1] - rise); g.lineTo(p0[0], p0[1] - rise); g.closePath(); g.fill(); g.restore(); }
      // A line in its team's colour along the foot, and a countdown: from above, pale smoke looks much like the map's pale bridges.
      const own = q.a.owner ? colors[q.a.owner.side] : '#e8eef5', text = `smoke ${Math.max(0, Math.ceil((q.a.end ?? q.a.t + SMOKE_WALL.seconds) - t))}s`, ty = Math.max(p0[1], p1[1]) + 14;
      g.save(); g.globalAlpha = q.fade; g.lineCap = 'round'; g.strokeStyle = own; g.lineWidth = 2.2; g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke();
      g.font = '700 10px system-ui, "Segoe UI", sans-serif'; g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = 'rgba(6,16,22,.85)'; g.strokeText(text, mx, ty); g.fillStyle = '#e8eef5'; g.fillText(text, mx, ty); g.restore();
      mark({ px: mx, py: my, ability: q.a });
    }
    // Missiles: a bright head with a fading smoke trail, and a pop where it lands.
    for (const ms of missiles) {
      if (t < ms.t || t > ms.end + 0.7) continue;
      const dur = Math.max(0.3, ms.end - ms.t), fr = clamp((t - ms.t) / dur, 0, 1), z0 = (ms.z0 ?? 0) / 100, z1 = (ms.z1 ?? ms.z0 ?? 0) / 100;
      const at = u => proj(lerp(ms.x0, ms.x1, u), lerp(ms.y0, ms.y1, u), lerp(z0, z1, u) + Math.sin(u * Math.PI) * 3);
      if (fr < 1) {
        const u0 = Math.max(0, fr - 0.4); g.save(); g.lineCap = 'round';
        for (let n = 0; n < 8; n++) { const a = at(lerp(u0, fr, n / 8)), b = at(lerp(u0, fr, (n + 1) / 8)); g.strokeStyle = `rgba(251,146,60,${(0.15 + 0.75 * (n + 1) / 8).toFixed(2)})`; g.lineWidth = 1 + 2.2 * (n + 1) / 8; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
        const hd = at(fr); g.fillStyle = '#fff7ed'; g.beginPath(); g.arc(hd[0], hd[1], 2.4, 0, TAU); g.fill(); g.restore();
      } else { const hd = at(1), age = t - ms.end, f = 1 - age / 0.7; g.save(); g.globalAlpha = f; g.strokeStyle = '#fb923c'; g.lineWidth = 2; g.beginPath(); g.arc(hd[0], hd[1], 4 + age * 26, 0, TAU); g.stroke(); g.fillStyle = 'rgba(253,186,116,.5)'; g.beginPath(); g.arc(hd[0], hd[1], 3 + age * 10, 0, TAU); g.fill(); g.restore(); }
    }
  }

  // ---- Shells: a bright tracer with a short trail while it flies, a streak that lingers, and a flash or spark where it lands ----
  if (view.shots) {
    for (const s of shots) {
      if (s.t > t || t - s.end > 0.78 || s.x0 == null || s.x1 == null) continue;
      const dur = Math.max(0.05, s.end - s.t), frac = clamp((t - s.t) / dur, 0, 1), landed = t >= s.end, since = t - s.end;
      const has3d = s.z0 != null && s.z1 != null;
      const z0 = has3d ? s.z0 / 100 : ((s.shooter ? orientAt(s.shooter, s.t)?.z : null) ?? sampleZ(s.x0, s.y0)) + 2.2;
      const z1 = has3d ? s.z1 / 100 : sampleZ(s.x1, s.y1) + 1.8;
      // Quadratic Bezier control Z that passes through z_mid at t=0.5 (or adds a visual arc on 2D replays).
      const zMidS = has3d && s.z_mid != null ? s.z_mid / 100 : (z0 + z1) * 0.5 + (has3d ? 0 : Math.min(8, Math.hypot(s.x1 - s.x0, s.y1 - s.y0) / 7000));
      const zCtrl = 2 * zMidS - 0.5 * (z0 + z1), qz = u => (1 - u) * (1 - u) * z0 + 2 * (1 - u) * u * zCtrl + u * u * z1;
      const at = u => proj(lerp(s.x0, s.x1, u), lerp(s.y0, s.y1, u), qz(u));
      const hit = s.outcome === 'hit', def = s.outcome === 'deflect', big = hit && ((s.hit?.amount ?? 0) >= 220);
      const core = hit ? '#fff7ed' : def ? '#fefce8' : '#e2e8f0', glow = hit ? '#f97316' : def ? '#fbbf24' : '#94a3b8';
      const fade = landed ? clamp(1 - since / 1.1, 0, 1) : 1;
      g.save(); g.lineCap = 'round';
      // The path that lingers after the flight, so a shot that took 0.1 s can still be seen.
      const p0 = at(0), p1 = at(landed ? 1 : frac), pm = at((landed ? 1 : frac) * 0.5);
      g.globalAlpha = (hit ? 0.5 : 0.32) * fade; g.strokeStyle = glow; g.lineWidth = hit ? 1.8 : 1.2; g.beginPath(); g.moveTo(p0[0], p0[1]); g.quadraticCurveTo(pm[0], pm[1], p1[0], p1[1]); g.stroke();
      // The tracer: a few segments of rising brightness behind the head.
      const u1 = landed ? 1 : frac, u0 = Math.max(0, u1 - (landed ? 0.28 * Math.max(0, 1 - since / 0.25) : 0.35));
      if (u1 > u0) for (let n = 0; n < 7; n++) {
        const a = at(lerp(u0, u1, n / 7)), b = at(lerp(u0, u1, (n + 1) / 7)), k = (n + 1) / 7;
        g.globalAlpha = (0.15 + 0.85 * k) * (s.outcome === 'miss' ? 0.8 : 1); g.strokeStyle = glow; g.lineWidth = (big ? 6.5 : 5) * k; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
        g.strokeStyle = core; g.lineWidth = (big ? 3 : 2.2) * k; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      }
      g.globalAlpha = 1;
      if (!landed) { const hd = at(frac); const gr = g.createRadialGradient(hd[0], hd[1], 0, hd[0], hd[1], 9); gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(0.35, hit ? 'rgba(251,146,60,.6)' : 'rgba(250,204,21,.45)'); gr.addColorStop(1, 'rgba(251,146,60,0)'); g.fillStyle = gr; g.beginPath(); g.arc(hd[0], hd[1], 9, 0, TAU); g.fill(); }
      // Muzzle flash at the gun.
      const since0 = t - s.t;
      if (since0 < 0.2) { const f0 = 1 - since0 / 0.2, mz = p0; const gr = g.createRadialGradient(mz[0], mz[1], 0, mz[0], mz[1], 10 * f0 + 3); gr.addColorStop(0, `rgba(255,251,235,${f0.toFixed(2)})`); gr.addColorStop(1, 'rgba(253,186,116,0)'); g.fillStyle = gr; g.beginPath(); g.arc(mz[0], mz[1], 10 * f0 + 3, 0, TAU); g.fill(); }
      if (landed && since < 0.8) {
        // Impact: a hit flashes and throws sparks, a bounce throws a few sparks up and away, a miss kicks up dust.
        const q = since / 0.8, im = at(1), n = hit ? 7 : def ? 5 : 3;
        if (hit) { const r = (big ? 16 : 11) * (0.5 + q); const gr = g.createRadialGradient(im[0], im[1], 0, im[0], im[1], r); gr.addColorStop(0, `rgba(255,255,255,${(1 - q).toFixed(2)})`); gr.addColorStop(0.45, `rgba(249,115,22,${(0.8 * (1 - q)).toFixed(2)})`); gr.addColorStop(1, 'rgba(239,68,68,0)'); g.fillStyle = gr; g.beginPath(); g.arc(im[0], im[1], r, 0, TAU); g.fill(); g.strokeStyle = `rgba(248,113,113,${(1 - q).toFixed(2)})`; g.lineWidth = 2; g.beginPath(); g.arc(im[0], im[1], 4 + 16 * q, 0, TAU); g.stroke(); }
        if (!hit && !def) { g.fillStyle = `rgba(148,163,184,${(0.45 * (1 - q)).toFixed(2)})`; g.beginPath(); g.arc(im[0], im[1] - 3 * q, 3 + 6 * q, 0, TAU); g.fill(); }
        g.lineWidth = 1.6; g.strokeStyle = `rgba(${hit ? '254,215,170' : def ? '253,224,71' : '203,213,225'},${(1 - q).toFixed(2)})`;
        for (let i = 0; i < n; i++) { const a = hash(s.t, i) * TAU, sp = (def ? 14 : 10) + 14 * hash(s.t, i + 9), up = def ? -1 : 0, dx = Math.cos(a) * sp * q, dy = Math.sin(a) * sp * q * 0.6 + up * 12 * q - (hit ? 0 : 0); g.beginPath(); g.moveTo(im[0] + dx * 0.6, im[1] + dy * 0.6); g.lineTo(im[0] + dx * 1.2, im[1] + dy * 1.2); g.stroke(); }
        if (def) { g.strokeStyle = `rgba(251,191,36,${(1 - q).toFixed(2)})`; g.lineWidth = 2; g.beginPath(); g.moveTo(im[0] - 6, im[1] - 7 - 4 * q); g.lineTo(im[0], im[1]); g.lineTo(im[0] + 6, im[1] - 7 - 4 * q); g.stroke(); }
      }
      g.restore();
      if (landed) { const im = at(1); mark({ px: im[0], py: im[1], shot: s }); }
    }
  }

  // ---- Health bars and labels last. Every tank keeps its name: one that would sit on another moves aside with a leader line. ----
  const font = '600 11px system-ui, "Segoe UI", sans-serif';
  g.font = font; g.textAlign = 'left';
  const items = [], texts = [];
  for (const o of overlay) {
    if (o.x < 0 || o.x > w || o.y < -6 || o.y > h + 4) {   // out of view: a small arrow at the edge pointing its way, no bare name
      const ex = clamp(o.x, 12, w - 12), ey = clamp(o.y, 12, h - 12), ang = Math.atan2(o.y - h / 2, o.x - w / 2);
      g.save(); g.translate(ex, ey); g.rotate(ang); g.globalAlpha = .75; g.fillStyle = o.p.me ? colors.me ?? '#34d399' : '#e9efec'; g.strokeStyle = 'rgba(8,12,14,.8)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(6, 0); g.lineTo(-4, -5); g.lineTo(-4, 5); g.closePath(); g.stroke(); g.fill(); g.restore();
      continue;
    }
    const hp = hpAt(o.p, t);
    if (hp != null && o.p.maxHp) { const f = clamp(hp / o.p.maxHp, 0, 1); g.fillStyle = 'rgba(0,0,0,.65)'; g.fillRect(o.x - 11, o.y, 22, 3.2); g.fillStyle = f > .5 ? '#4ade80' : f > .25 ? '#fbbf24' : '#f87171'; g.fillRect(o.x - 11, o.y, 22 * f, 3.2); }
    const broken = view.crits === false ? [] : outAt(o.p.out, t); if (broken.length) drawBadges(g, broken, o.x, o.y + 14, 8, t);
    if (view.labels === 'none') continue;
    const win = view.abilities ? windowAt(o.p.wins, t, null, 0) : null, tag = win && ABILITY_FX[win.kind] ? ` · ${ABILITY_FX[win.kind].short}` : '';
    const text = (view.labels === 'player' ? (o.p.me ? 'You' : o.p.name) : o.p.tank) + tag, tw = g.measureText(text).width;
    items.push({ id: texts.length, x: o.x - tw / 2 - 3, y: o.y - 17, w: tw + 6, h: 14, pri: o.p.me ? 1e6 : o.p.name === focus ? 9e5 : o.y });
    texts.push({ o, text, tw, win });
  }
  const placedL = layoutLabels(items, { gap: 1, bounds: [2, 2, w - 2, h - 2] });
  g.textAlign = 'center';
  // Lowest priority first, so the labels that matter most are painted on top.
  for (const L of placedL.map(l => ({ l, it: items[l.id], tx: texts[l.id] })).sort((a, b) => a.it.pri - b.it.pri)) {
    const { l, tx } = L, cx = l.x + (tx.tw + 6) / 2, ty = l.y + 11;
    if (l.moved) {   // a thin line from the label to its tank
      const ax = tx.o.x, ay = tx.o.y + 1, bx = clamp(ax, l.x, l.x + tx.tw + 6), by = ay < l.y ? l.y : ay > l.y + 14 ? l.y + 14 : ay;
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1; g.beginPath(); g.moveTo(bx, by); g.lineTo(ax, ay); g.stroke(); g.fillStyle = 'rgba(255,255,255,.8)'; g.beginPath(); g.arc(ax, ay, 1.6, 0, TAU); g.fill();
    }
    g.lineWidth = 3; g.strokeStyle = tx.o.p.me ? 'rgba(6,28,22,.92)' : 'rgba(8,12,14,.85)'; g.strokeText(tx.text, cx, ty); g.fillStyle = tx.o.p.me ? (colors.me ?? '#34d399') : '#fff'; g.fillText(tx.text, cx, ty);
    if (tx.win && ABILITY_FX[tx.win.kind]) { const sw = g.measureText(ABILITY_FX[tx.win.kind].short).width; g.fillStyle = ABILITY_FX[tx.win.kind].color; g.fillText(ABILITY_FX[tx.win.kind].short, cx + tx.tw / 2 - sw / 2, ty); }
  }
  g.textAlign = 'left';
  // A compass: which way north (map up) points in this view.
  const cx = 34, cy = 40, nxs = V.sinY, nys = -V.cosY * sinT, nl = Math.hypot(nxs, nys) || 1;
  g.save(); g.strokeStyle = 'rgba(163,177,176,.55)'; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, 17, 0, 7); g.stroke();
  g.strokeStyle = '#e9efec'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx - nxs / nl * 8, cy - nys / nl * 8); g.lineTo(cx + nxs / nl * 12, cy + nys / nl * 12); g.stroke();
  g.fillStyle = '#e9efec'; g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('N', cx + nxs / nl * 23, cy + nys / nl * 23 + 3.5); g.restore();
}
