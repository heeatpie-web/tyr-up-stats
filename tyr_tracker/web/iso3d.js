// 3D isometric view of the match (no dependencies): lit terrain from the measured elevation, the tanks' real armor models,
// wrecks, shell tracers and ability effects, on a canvas.
//
// Speed: gl3d.js draws the ground, tanks and smoke walls on the graphics card, whose depth buffer hides what a hill covers.
// The ground is kept as a picture until the camera moves. Without WebGL a simple painter builds tanks from boxes instead and
// puts the ground back over a tank that stands behind a hill.

import { FLAT, MAPS, VERSION, blockMesh, floorAt, spansOf } from './relief.js';
import { ABILITY_FX, ringShown, BLAST, bubbleRadius, RAMP, SMOKE_WALL, TRACER, WALL, blocksLeft, curveAt, deployForm, flightForm, flightHeight, flightNow, flightShare, turnedBy, layoutLabels, stands, tankScale, tracerFade, trackMarks, turretJoint, wallLevels, windowAt } from './viewmath.js';
import { renderer } from './gl3d.js';
import { filmLook } from './film.js';
import { drawBadges, drawEye, outAt } from './modules.js';
import { BAR, BUSH_BURNS, TRACKED, drawBars, drawBlast, drawBurn, drawBush, drawGlom, drawShell, drawTrackMarks, drawZone } from './effects.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, f) => a + (b - a) * f;
const TAU = Math.PI * 2;
const ISO_BAR = 32;   // how wide a tank's bars are
const FINE = 128, COARSE = 48; // terrain grid, n x n quads with the minimap mapped onto them: with and without a graphics card
export const ISO_DEFAULT = { yaw: -38, tilt: 48, zoom: 1, panX: 0, panY: 0, zScale: 2 };
const LIGHT = (() => { const l = Math.hypot(0.55, 0.75, 1.0); return [-0.55 / l, -0.75 / l, 1.0 / l]; })();   // from the north-west, above

// A cached height grid plus the minimap colours, built once per match.
// The rocks and buildings are read off the picture in the background: `ready` settles when they are in, and until then the ground is flat.
export function buildIsoTerrain(elev, fit, image, map = null) {
  if (!fit) return null;
  const size = fit.size || 80000, onCard = !!renderer('replay'), N = onCard ? FINE : COARSE;
  // The same world square maps.js plot() draws the minimap over: from (-fit.x, -fit.y) * size, `size` wide, +Y down.
  const x0 = -fit.x * size, y0 = -fit.y * size, cellW = size / N;
  const zMin = elev?.z_min ?? 0, zMax = elev?.z_max ?? 10, zMid = (zMin + zMax) * 0.5, zSpan = Math.max(1, zMax - zMin);
  let tex = null, texImg = null;
  if (image?.width) {
    try {
      const c = document.createElement('canvas'); c.width = N + 1; c.height = N + 1;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0, N + 1, N + 1);
      tex = g.getImageData(0, 0, N + 1, N + 1).data;       // one colour per grid point, for the no-picture fallback
      texImg = groundPicture(image, onCard);
    } catch { tex = null; texImg = null; }
  }
  const spans = onCard ? spansOf(map, { x0, y0, size }) : [], under = p => spans.some(s => { const z = s.roof ? null : s.at(p[0], p[1], 300); return z != null && p[2] > z - 5; });   // on a deck, so not the ground
  const zGrid = new Float32Array((N + 1) * (N + 1)), hasGrid = new Uint8Array((N + 1) * (N + 1));
  if (elev?.points?.length) {
    const searchR = Math.max(size / COARSE * (onCard ? 1.2 : 2.4), (elev.cell_cm || 500) * 3.0), searchR2 = searchR * searchR, sigma2 = 2 * (onCard ? 600 : searchR * 0.5) ** 2;
    const bsz = searchR, bn = Math.max(2, Math.ceil(size / bsz) + 2), buckets = Array.from({ length: bn * bn }, () => []);
    for (const p of elev.points) {
      if (spans.length && under(p)) continue; const [wx, wy, wz] = p;
      const bx = clamp(Math.floor((wx - x0) / bsz), 0, bn - 1), by = clamp(Math.floor((wy - y0) / bsz), 0, bn - 1);
      buckets[by * bn + bx].push(wx, wy, wz);
    }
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
    for (let pass = 0; pass < N / 4; pass++) {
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
    for (let pass = 0; pass < (onCard ? 1 : 2); pass++) {
      const sm = new Float32Array(zGrid);
      for (let j = 1; j < N; j++) for (let i = 1; i < N; i++) {
        const idx = j * (N + 1) + i;
        sm[idx] = (zGrid[idx] * 4 + zGrid[idx - 1] + zGrid[idx + 1] + zGrid[idx - N - 1] + zGrid[idx + N + 1]) / 8;
      }
      zGrid.set(sm);
    }
  } else zGrid.fill(zMid);
  const groundZ = (wx, wy) => {
    const gx = clamp((wx - x0) / cellW, 0, N - 0.001), gy = clamp((wy - y0) / cellW, 0, N - 0.001), i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
    const a = zGrid[j * (N + 1) + i], b = zGrid[j * (N + 1) + i + 1], c = zGrid[(j + 1) * (N + 1) + i], d = zGrid[(j + 1) * (N + 1) + i + 1];
    return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
  };
  const sampleZ = spans.length ? (wx, wy, z = null) => floorAt(spans, groundZ(wx, wy), wx, wy, z) : groundZ;
  const terrain = { spans, groundZ, n: N, x0, y0, size, cellW, zMin, zMax, zMid, zSpan, zGrid, hasGrid, tex, texImg, relief: null, sampleZ, lits: [null, null], ready: Promise.resolve() };
  // The outlines come from the plain picture; the ground, roofs and rocks wear the finer one where there is one. With the 3D things off the ground keeps the picture that shows its bushes.
  if (texImg && MAPS[map]) {
    const start = () => Promise.all([readPicture(image, { points: elev?.points ?? [], x0, y0, size, map, clean: !image.sharp }), image.sharp ? image.ground() : null]);
    terrain.ready = (image.sharp === undefined ? Promise.resolve(image.finer).then(start) : start()).then(([{ blocks, bushes, picture }, ground]) => {
    Object.assign(terrain, { leaves: MAPS[map].leaves, relief: { blocks, bushes }, texImg: groundPicture(ground ?? picture, onCard), texFlat: ground ? () => groundPicture(image.sharp, onCard) : null, lits: [null, null], glKeys: null, look: (terrain.look ?? 0) + 1 }); ground?.close();
  }).catch(err => console.warn(`3D map: staying flat (${err.message})`));
  }
  return terrain;
}
// The worker is started while the page is idle: asked for on opening the 3D view, its script would wait in line behind every tank's model.
let spare = null;
const newWorker = () => new Worker(new URL('./relief-worker.js', import.meta.url), { type: 'module' });
export const warmOutlines = () => { if (spare) return; spare = newWorker(); spare.onerror = () => { spare = null; }; };
// Outlines, bushes and a clean picture from relief-worker.js. The outlines are kept, so a map is only traced again when more of its ground is known.
function readPicture(image, about) {
  const n = image.width, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0);
  const rgba = g.getImageData(0, 0, n, n).data, name = `tyr-outlines-${about.map}`, key = `${VERSION}|${n}|${Math.round(Math.log(about.points.length + 1) * 20)}`;
  let known = null; try { const kept = JSON.parse(localStorage.getItem(name)); if (kept?.key === key) known = kept.blocks; } catch { /* traced again */ }
  return new Promise((done, fail) => {
    const worker = spare ?? newWorker(); spare = null;
    worker.onerror = e => { worker.terminate(); fail(new Error(e.message || 'the worker failed')); };
    worker.onmessage = ({ data }) => {
      worker.terminate(); if (!known) try { localStorage.setItem(name, JSON.stringify({ key, blocks: data.blocks })); } catch { /* no room: traced again next time */ }
      g.putImageData(new ImageData(data.rgba, n, n), 0, 0); done({ blocks: data.blocks, bushes: data.bushes, picture: c });
    };
    worker.postMessage({ rgba, n, known, ...about }, [rgba.buffer]);
  });
}

// The map picture made ready to be seen close up: smoothly enlarged, so it doesn't go blocky. Most maps come as 1024 pixels for 800 m;
// this can't add detail that isn't there.
function groundPicture(image, onCard) {
  const from = Math.min(2048, image.width), side = onCard ? Math.max(2048, Math.min(4096, image.width)) : from, c = document.createElement('canvas'); c.width = c.height = side;
  const q = c.getContext('2d'); q.imageSmoothingQuality = 'high'; q.drawImage(image, 0, 0, side, side); return c;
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
  const { n: N, zGrid, hasGrid, zMin, zSpan, cellW } = terrain, W1 = N + 1;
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
// Which ground cells lie under a deck, looked up once per map.
function deckCells({ spans, x0, y0, cellW }, W1) {
  const out = new Uint8Array(W1 * W1), cell = (v, from) => clamp(Math.round((v - from) / cellW), 0, W1 - 1);
  for (const s of spans) for (let j = cell(s.box[1], y0); j <= cell(s.box[3], y0); j++) for (let i = cell(s.box[0], x0); i <= cell(s.box[2], x0); i++) if (!out[j * W1 + i] && s.at(x0 + i * cellW, y0 + j * cellW) != null) out[j * W1 + i] = 1;
  return out;
}
function litTexture(terrain, zScale, raised) {
  if (!terrain.texImg) return null;
  const slot = raised ? 1 : 0, had = terrain.lits[slot]; if (had?.zScale === zScale) return had.canvas;
  const side = terrain.texImg.width, c = had?.canvas ?? document.createElement('canvas'); c.width = c.height = side;
  const q = c.getContext('2d'); q.drawImage((!raised && terrain.texFlat?.()) || terrain.texImg, 0, 0);
  // Precompute per-vertex shade (N+1 x N+1) and draw a smooth overlay at low resolution upscaled cleanly.
  const { n: N, zGrid, hasGrid, zMin, zSpan, cellW } = terrain, W1 = N + 1;
  const ov = document.createElement('canvas'); ov.width = ov.height = W1;
  const deck = terrain.deck ??= deckCells(terrain, W1);   // level, whatever the ground below it does
  const og = ov.getContext('2d'), img = og.createImageData(W1, W1), d = img.data;
  for (let j = 0; j < W1; j++) for (let i = 0; i < W1; i++) {
    const idx = j * W1 + i;
    const zL = zGrid[j * W1 + Math.max(0, i - 1)], zR = zGrid[j * W1 + Math.min(N, i + 1)];
    const zU = zGrid[Math.max(0, j - 1) * W1 + i], zD = zGrid[Math.min(N, j + 1) * W1 + i];
    const span = cellW / 100;
    const dzdx = (zR - zL) / ((i === 0 || i === N ? 1 : 2) * span);
    const dzdy = (zD - zU) / ((j === 0 || j === N ? 1 : 2) * span);
    const nx = deck[j * W1 + i] ? 0 : -dzdx * zScale, ny = deck[j * W1 + i] ? 0 : -dzdy * zScale, nl = Math.hypot(nx, ny, 1);
    const lit = clamp(0.55 + 0.55 * ((nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl), 0.45, 1.24);
    const f = clamp((zGrid[idx] - zMin) / zSpan, 0, 1);
    const known = hasGrid[idx] > 0;
    const ex = f < 0.5 ? [lerp(40, 140, f * 2), lerp(96, 156, f * 2), lerp(190, 176, f * 2)] : [lerp(140, 240, (f - 0.5) * 2), lerp(156, 168, (f - 0.5) * 2), lerp(176, 70, (f - 0.5) * 2)];
    const p4 = idx * 4;
    d[p4] = clamp(Math.round(ex[0] * lit), 0, 255);
    d[p4 + 1] = clamp(Math.round(ex[1] * lit), 0, 255);
    d[p4 + 2] = clamp(Math.round(ex[2] * lit), 0, 255);
    d[p4 + 3] = Math.round((known ? 0.06 : 0.03) * 255);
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
    const nx = deck[j * W1 + i] ? 0 : -dzdx * zScale, ny = deck[j * W1 + i] ? 0 : -dzdy * zScale, nl = Math.hypot(nx, ny, 1);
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
  if (raised) { const s = document.createElement('canvas'); s.width = s.height = 2048; paintShadows(s.getContext('2d'), 2048, terrain, zScale); q.imageSmoothingQuality = 'high'; q.drawImage(s, 0, 0, side, side); }   // soft anyway, so 2048 is enough
  terrain.lits[slot] = { zScale, canvas: c };
  return c;
}

// The shadows of rocks and buildings on the ground, painted into its picture once: the sun never moves. A straight block's shadow is its
// outline swept along the light. Softer and wider first (the sky it hides), then the sun's own.
export function paintShadows(q, side, terrain, zScale) {
  const { relief: { blocks: solid, bushes }, spans, groundZ, x0, y0, size } = terrain, k = side / (size / 100), sun = Math.hypot(LIGHT[0], LIGHT[1]), dx = -LIGHT[0] / sun, dy = -LIGHT[1] / sun, reach = sun / LIGHT[2] * zScale * 0.8 * k;
  const decks = spans.map(s => ({ ring: s.ring, high: clamp(s.ends.reduce((q, e) => q + e.z - groundZ(e.x + e.nx * (e.half + 400), e.y + e.ny * (e.half + 400)), 0) / s.ends.length, 0, 16) })).filter(d => d.high > 2), blocks = [...solid, ...decks];
  const sheet = () => { const c = document.createElement('canvas'); c.width = c.height = side; return [c, c.getContext('2d')]; }, trace = (g, ring, ox = 0, oy = 0) => { ring.forEach(([u, v], i) => i ? g.lineTo(u * side + ox, v * side + oy) : g.moveTo(u * side + ox, v * side + oy)); g.closePath(); };
  const [cast, g] = sheet(), [foot, f] = sheet();
  g.fillStyle = f.strokeStyle = f.fillStyle = '#06090f'; f.lineJoin = 'round';
  for (const b of blocks) {
    const ox = dx * b.high * reach, oy = dy * b.high * reach; g.beginPath(); trace(g, b.ring, ox, oy); g.fill();
    b.ring.forEach(([u, v], i) => { const [a, c] = b.ring[(i + 1) % b.ring.length], x = u * side, y = v * side, p = a * side, r = c * side; g.beginPath(); g.moveTo(x, y); g.lineTo(p, r); g.lineTo(p + ox, r + oy); g.lineTo(x + ox, y + oy); g.closePath(); g.fill(); });
    f.lineWidth = Math.min(5, 1 + b.high * 0.6) * k; f.beginPath(); trace(f, b.ring); f.stroke();
  }
  for (const [u, v, w] of bushes) { g.beginPath(); g.ellipse(u * side + dx * reach * 0.7, v * side + dy * reach * 0.7, w * k * 0.6, w * k * 0.6, 0, 0, TAU); g.fill(); }
  const [soft, s] = sheet(); s.filter = `blur(${(2.2 * k).toFixed(1)}px)`; s.globalAlpha = 0.5; s.drawImage(foot, 0, 0); s.filter = `blur(${(0.45 * k).toFixed(1)}px)`; s.globalAlpha = 0.55; s.drawImage(cast, 0, 0);
  s.filter = 'none'; s.globalAlpha = 1; s.globalCompositeOperation = 'destination-out'; for (const b of blocks) { s.beginPath(); trace(s, b.ring); s.fill(); }   // not on the roofs
  q.drawImage(soft, 0, 0);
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

// The pan that puts a place on the map in the middle of the picture, for a camera that follows a tank.
export function panTo(terrain, cam, w, h, x, y, z = null) {
  const [sx, sy] = makeView(terrain, { ...cam, panX: 0, panY: 0 }, w, h).proj(x, y, z ?? terrain.sampleZ(x, y));
  return { panX: w / 2 - sx, panY: h / 2 - sy };
}

// Where a place on the ground lands on a w x h picture, for a camera.
export function placeOn(terrain, cam, w, h) { const V = makeView(terrain, cam, w, h); return (x, y) => V.proj(x, y, terrain.sampleZ(x, y)); }

const baseCache = new WeakMap();   // target canvas -> its cached ground
function groundFor(g, terrain, V, cam, w, h, ratio, fast, raised, gl) {
  const key = fast => `${w}x${h}@${ratio}|${(cam.yaw ?? ISO_DEFAULT.yaw).toFixed(2)}|${(cam.tilt ?? ISO_DEFAULT.tilt).toFixed(2)}|${(cam.zoom ?? 1).toFixed(3)}|${Math.round(cam.panX ?? 0)}|${Math.round(cam.panY ?? 0)}|${V.zScale}|${raised ? 1 : 0}|${fast ? 1 : 0}${gl ? 'g' : ''}`;
  const have = baseCache.get(g.canvas);
  if (have && have.terrain === terrain && have.look === terrain.look && (have.key === key(fast) || (fast && have.key === key(false)))) return have.base;
  const base = gl ? glGround(gl, terrain, V, w, h, ratio, raised, have?.base.canvas, have?.base.over) : buildGround(terrain, V, w, h, ratio, fast, raised);
  baseCache.set(g.canvas, { terrain, look: terrain.look, key: key(fast), base });
  return base;
}

// Where on the picture each ground point takes its look from: its own place, or beside the deck that covers it. Worked out once per map.
function groundLook({ n: N, x0, y0, size, spans }) {
  const N1 = N + 1, cell = size / N, out = new Float32Array(N1 * N1 * 2);
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const q = (j * N1 + i) * 2; let p = null; for (const s of spans) if (s.covers(x0 + i * cell, y0 + j * cell)) p = s.beside(...(p ?? [x0 + i * cell, y0 + j * cell])); out[q] = p ? clamp((p[0] - x0) / size, 0, 1) : i / N; out[q + 1] = p ? clamp((p[1] - y0) / size, 0, 1) : j / N; }
  return out;
}
// The ground as geometry for the graphics card: the height grid and a dark skirt round the edge.
function groundMesh(terrain, raised) {
  const { n: N, x0, y0, size, zGrid, zMin, relief, tex, spans, groundZ } = terrain, N1 = N + 1, cell = size / N, pos = [], uv = [], col = [], index = [];
  const vert = (x, y, z, u = 0, v = 0, c = null) => { pos.push(x, y, z); uv.push(u, v); if (c) col.push(c[0], c[1], c[2], FLAT); else col.push(0, 0, 0, 0); return pos.length / 3 - 1; };
  const quad = (a, b, c, d) => index.push(a, b, c, a, c, d);
  const look = terrain.groundLook ??= groundLook(terrain);
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const q = j * N1 + i; vert(x0 + i * cell, y0 + j * cell, zGrid[q], look[q * 2], look[q * 2 + 1]); }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const q = j * N1 + i; quad(q, q + 1, q + N1 + 1, q + N1); }
  const floorZ = zMin - 6, wall = (i0, j0, i1, j1, c) => quad(...[[i0, j0, 0], [i1, j1, 0], [i1, j1, 1], [i0, j0, 1]].map(([i, j, low]) => vert(x0 + i * cell, y0 + j * cell, low ? floorZ : pos[(j * N1 + i) * 3 + 2], 0, 0, c)));
  for (let k = 0; k < N; k++) { wall(k, 0, k + 1, 0, [14, 23, 28]); wall(k, N, k + 1, N, [14, 23, 28]); wall(0, k, 0, k + 1, [10, 18, 22]); wall(N, k, N, k + 1, [10, 18, 22]); }
  const split = index.length, add = raised || spans.length ? blockMesh({ ...(raised ? relief : {}), spans }, { sampleZ: groundZ, x0, y0, size, sun: LIGHT, leaves: terrain.leaves, first: pos.length / 3, colorAt: (u, v) => { const k = (clamp(Math.round(v * N), 0, N) * N1 + clamp(Math.round(u * N), 0, N)) * 4; return tex ? [tex[k], tex[k + 1], tex[k + 2]] : [96, 100, 104]; } }) : null;
  const all = (a, b) => add ? a.concat(b) : a;
  return { pos: new Float32Array(all(pos, add?.pos)), uv: new Float32Array(all(uv, add?.uv)), col: new Uint8Array(all(col, add?.col)), index: new Uint32Array(all(index, add?.index)), split };   // split: the ground's own triangles end here
}
// Leaving a match: its painted ground is let go at once (each is up to 4096 pixels a side). Painted again if something still draws it.
export function dropGround(terrain) {
  for (const lit of terrain?.lits ?? []) if (lit) lit.canvas.width = lit.canvas.height = 0;
  if (terrain) terrain.lits = [null, null];
}
const groundPart = (terrain, V, raised, extra) => {
  const keys = terrain.glKeys ??= [{}, {}], b = raised ? 1 : 0;
  return { key: keys[b], build: () => groundMesh(terrain, raised), texture: litTexture(terrain, V.zScale, raised), version: V.zScale, at: [-V.cxW, -V.cyW, -V.zMid], size: [1, 1, V.zExag], ...extra };
};
function backdrop(g, w, h) {
  const bg = g.createRadialGradient(w * 0.5, h * 0.46, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.75); bg.addColorStop(0, '#16222b'); bg.addColorStop(1, '#0a1013'); g.fillStyle = bg; g.fillRect(0, 0, w, h);
}
function glGround(gl, terrain, V, w, h, ratio, raised, reuse, old) {
  const cv = reuse ?? document.createElement('canvas'), W = Math.max(1, Math.round(w * ratio)), H = Math.max(1, Math.round(h * ratio));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext('2d', { alpha: false }); g.setTransform(ratio, 0, 0, ratio, 0, 0); backdrop(g, w, h);
  gl.begin(V.scene(ratio)); gl.ground(groundPart(terrain, V, raised)); g.drawImage(gl.canvas, 0, 0, w, h); if (!raised) return { canvas: cv };
  // The blocks once more by themselves, to put back over what is drawn flat on the ground.
  const over = old ?? document.createElement('canvas'); if (over.width !== W || over.height !== H) { over.width = W; over.height = H; }
  gl.begin(V.scene(ratio)); gl.ground(groundPart(terrain, V, raised, { depthOnly: true, part: 'land' })); gl.ground(groundPart(terrain, V, raised, { part: 'blocks' }));
  const o = over.getContext('2d'); o.setTransform(1, 0, 0, 1, 0, 0); o.clearRect(0, 0, W, H); o.drawImage(gl.canvas, 0, 0); return { canvas: cv, over };
}

// Without a graphics card the coarse grid stays: rocks get their light and shadow, not their height.
function buildGround(terrain, V, w, h, ratio, fast, raised) {
  const { n: N, x0, y0, cellW, zMin, zGrid, texImg } = terrain, { proj, sinY, cosY, zScale } = V, W1 = N + 1;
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

  // One list, sorted back to front: terrain quads (2 x 2 cells while the camera is moving).
  const step = fast ? 2 : 1, lit = litTexture(terrain, zScale, raised), items = [];
  for (let j = 0; j < N; j += step) for (let i = 0; i < N; i += step) { const i0 = j * W1 + i, s = step; items.push([(vz[i0] + vz[i0 + s] + vz[i0 + s * W1 + s] + vz[i0 + s * W1]) * 0.25, i, j]); }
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
  for (const it of items) drawQuad(it[1], it[2]);

  // Per full-resolution quad: depth, mean height and screen box, so a tank can find the ground that stands in front of it.
  const qd = new Float32Array(N * N), qz = new Float32Array(N * N), qb = new Float32Array(N * N * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const q = j * N + i, i0 = j * W1 + i, i1 = i0 + 1, i2 = i0 + W1 + 1, i3 = i0 + W1;
    qd[q] = (vz[i0] + vz[i1] + vz[i2] + vz[i3]) * 0.25; qz[q] = (zGrid[i0] + zGrid[i1] + zGrid[i2] + zGrid[i3]) * 0.25;
    qb[q * 4] = Math.min(vx[i0], vx[i1], vx[i2], vx[i3]); qb[q * 4 + 1] = Math.min(vy[i0], vy[i1], vy[i2], vy[i3]);
    qb[q * 4 + 2] = Math.max(vx[i0], vx[i1], vx[i2], vx[i3]); qb[q * 4 + 3] = Math.max(vy[i0], vy[i1], vy[i2], vy[i3]);
  }
  return { canvas: cv, vx, vy, qd, qz, qb };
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
    gl: sil.gl || Math.max(1, (base.tx + base.gl) - sil.tx), gy: sil.gy || base.gy,   // the gun's tip, measured from the joint the turret turns about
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

// A Ranger's ramp as a mesh like the tanks': a wedge that rises the way it launches, with three arrows on it (part 2, so they take
// the second colour). No model of it is in the game data; the shape is ours and its size an estimate.
const shapeMesh = build => {
  const P = [], tri = [], N = [], part = [];
  const face = (pts, kind) => { const o = P.length / 3; for (const p of pts) P.push(...p); for (let k = 1; k + 1 < pts.length; k++) {
    const [a, b, c] = [pts[0], pts[k], pts[k + 1]], u = b.map((v, q) => v - a[q]), w = c.map((v, q) => v - a[q]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    tri.push(o, o + k, o + k + 1); N.push(...n.map(v => v / l)); part.push(kind); } };
  build(face); return { P, tri, N, part, T: part.length };
};
const RAMP_MESH = shapeMesh(face => {
  const L = RAMP.long / 2, W = RAMP.wide / 2, H = RAMP.high, on = (x, y) => [x, y, 0.08 + (y + L) / RAMP.long * H];
  face([on(-W, -L), on(W, -L), on(W, L), on(-W, L)], 0); face([[-W, L, 0], [W, L, 0], on(W, L), on(-W, L)], 0);
  for (const s of [-W, W]) face([[s, -L, 0], [s, L, 0], on(s, L), on(s, -L)], 0);
  const lift = p => [p[0], p[1], p[2] + 0.07];
  for (const y of [-1.9, -0.3, 1.3]) for (const s of [-1, 1]) face([on(0, y + 1.1), on(s * W * 0.72, y), on(s * W * 0.72, y - 0.6), on(0, y + 0.5)].map(lift), 2);
});
// A Rook's wall: a slab along the way it was placed, a little narrower at the top, with a band in the team's colour. The slab is part 2.
const WALL_MESH = shapeMesh(face => {
  const L = WALL.long / 2, D = WALL.thick / 2, H = WALL.high, ring = (d, l, z) => [[-d, -l, z], [d, -l, z], [d, l, z], [-d, l, z]];
  const band = (a, b, kind) => { for (let k = 0; k < 4; k++) face([a[k], a[(k + 1) % 4], b[(k + 1) % 4], b[k]], kind); };
  const foot = ring(D, L, 0), low = ring(D * 0.92, L, H * 0.7), high = ring(D * 0.88, L, H * 0.86), top = ring(D * 0.8, L * 0.99, H);
  band(foot, low, 2); band(low, high, 0); band(high, top, 2); face(top, 2);
});

// ---------- One frame ----------
// interacting: the camera is being dragged, so the ground is drawn at half detail until it settles.
export function drawIsoFrame({ g, w, h, ratio, terrain, cam, t, P, shots, abilities, colors, pos, orientAt, hpAt, energyOf = () => [null, null], inWindow, view, mark, spotColor, focus, mines = [], missiles = [], burns = [], gloms = [], blasts = [], zones = [], only = null, interacting = false, silhouettes = null, meshes = null, full = false, film = false }) {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (!terrain) {
    g.clearRect(0, 0, w, h);
    backdrop(g, w, h);
    g.fillStyle = '#a3b1b0'; g.font = '500 13px sans-serif'; g.textAlign = 'center'; g.fillText('No map fit data available for 3D view.', w / 2, h / 2); g.textAlign = 'left'; return;
  }
  const { sampleZ, cellW, n: N } = terrain, up3 = zm => (zm - terrain.zMid) * V.zExag;
  const V = makeView(terrain, cam, w, h), { proj, sinT, baseScale, zScale, zExag } = V;
  const gl = renderer('replay'), effRatio = full ? ratio : Math.min(ratio, 2);   // a video frame gets every pixel it asked for
  const raised = !!view.relief && !!terrain.relief, ground = groundFor(g, terrain, V, cam, w, h, effRatio, interacting && !gl, raised, gl);
  g.drawImage(ground.canvas, 0, 0, ground.canvas.width, ground.canvas.height, 0, 0, w, h);
  const byName = new Map(P.map(p => [p.name, p]));

  // One scale for every tank, so they keep their real sizes next to each other: true to the map zoomed in, larger than life zoomed out.
  const tankK = view.trueSize ? 1 : tankScale(760 * baseScale);

  // ---- helpers on the ground picture ----
  const ellipseAt = (x, y, zm, rCm) => { const p = proj(x, y, zm), rx = rCm * baseScale; return [p[0], p[1], rx, rx * sinT]; };
  const ringG = (x, y, zm, rCm, stroke, width = 1.5, alpha = 1, dash = null) => { const [cx, cy, rx, ry] = ellipseAt(x, y, zm, rCm); g.save(); g.globalAlpha = alpha; g.strokeStyle = stroke; g.lineWidth = width; if (dash) g.setLineDash(dash); g.beginPath(); g.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.3, ry), 0, 0, TAU); g.stroke(); g.restore(); };
  const discG = (x, y, zm, rCm, fill, alpha = 1) => { const [cx, cy, rx, ry] = ellipseAt(x, y, zm, rCm); g.save(); g.globalAlpha = alpha; g.fillStyle = fill; g.beginPath(); g.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.3, ry), 0, 0, TAU); g.fill(); g.restore(); };
  // Put the ground back over a tank where a hill or block stands in front of it.
  const occlude = (cx, cy, R, depth, groundM) => {
    const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), x1 = Math.min(w, cx + R), y1 = Math.min(h, cy + R);
    if (x1 <= x0 || y1 <= y0) return;
    const { vx, vy, qd, qz, qb } = ground, W1 = N + 1, polys = [];
    for (let q = 0; q < N * N; q++) {
      if (qd[q] <= depth || qz[q] < groundM + 1.2) continue;
      if (qb[q * 4] > x1 || qb[q * 4 + 2] < x0 || qb[q * 4 + 1] > y1 || qb[q * 4 + 3] < y0) continue;
      const i = q % N, j = (q - i) / N, i0 = j * W1 + i; polys.push([i0, i0 + 1, i0 + W1 + 1, i0 + W1]);
    }

    if (!polys.length) return;
    const blit = () => { g.drawImage(ground.canvas, x0 * effRatio, y0 * effRatio, (x1 - x0) * effRatio, (y1 - y0) * effRatio, x0, y0, x1 - x0, y1 - y0); };
    if (polys.length) {
      g.save(); g.beginPath();
      for (const [a, b, c, d] of polys) { g.moveTo(vx[a], vy[a]); g.lineTo(vx[b], vy[b]); g.lineTo(vx[c], vy[c]); g.lineTo(vx[d], vy[d]); g.closePath(); }
      g.clip(); blit(); g.restore();
    }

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
  // How a tank stands at this moment: on the ground, or for an Ikarus in the air at the height and attitude the replay recorded.
  // form is how far it has turned into its plane, 0 to 1; air is how much it flies rather than drives.
  const stance = tk => tk.st ??= (() => {
    const { p, here, ori, wreck } = tk, gz = sampleZ(here.x, here.y, ori?.z), F = !wreck && p.code === 'Vtol' ? flightNow(p.flights, t) : null, turn = Math.PI / 180;
    if (p.code === 'CanOpener') return { gz, tz: gz, F: null, form: wreck ? 0 : deployForm(p.wins, t, 'siege', meshes?.get(p.code)?.formSeconds ?? 2.5), air: 0, hull: (ori?.hull ?? 0) * turn, tilt: [0, 0, 0] };   // siege mode
    if (wreck && p.code === 'Vtol' && t < p.died + 6) {   // shot down: it falls
      const G = flightNow(p.flights, p.died - 0.05), up = G ? flightHeight(G, p.died - 0.05, gz, sampleZ) - gz - 4.9 * (t - p.died) ** 2 : 0;
      if (up > 0) return { gz, tz: gz + up, F: null, form: flightForm(G, p.died - 0.05), air: 1, hull: (ori?.hull ?? 0) * turn, tilt: [-Math.min(0.9, (t - p.died) * 0.8), (t - p.died) * 1.4, 1.1] };
    }
    if (!F) { const w = !wreck && p.code === 'Vtol' ? windowAt(p.wins, t, 'jet') : null; return { gz, tz: gz, F: null, form: w && t >= w.tForm ? 1 : 0, air: 0, hull: (ori?.hull ?? 0) * turn, tilt: [0, 0, 0] }; }
    const tz = flightHeight(F, t, gz, sampleZ), air = clamp((tz - gz) / 3, 0, 1), nose = Math.atan(Math.tan(clamp(curveAt(F.rows, 5, t), -80, 80) * turn) * zScale);   // steeper with the heights, so it points along its path
    return { gz, tz, F, form: flightForm(F, t), air, hull: turnedBy(ori?.hull ?? curveAt(F.rows, 4, t, true), curveAt(F.rows, 4, t, true), flightShare(F, t)) * turn, tilt: [nose * air, curveAt(F.rows, 6, t, true) * turn * air, 1.1] };
  })();
  // One tank or wreck, in two passes: 'under' (its shadow and rings, before the models) and 'over' (the model when the graphics
  // card isn't drawing it, and its markings). Returns where it sits on screen.
  // Your tank has a white line round it and every other tank a thin dark one, so none melts into the ground.
  const edged = tk => !!(gl && !tk.wreck && (meshes?.get(tk.p.code) ?? meshes?.get(tk.p.tank))) && cloakOf(tk.p, false) * (tk.here.held ? 0.55 : 1) >= 1;
  const drawTank = (tk, pass) => {
    const { p, here, ori, wreck } = tk, col = colors[p.side], rgb = wreck ? WRECK : rgbOf(g, col), sh = shapeOf(p.code, p.tclass, silhouettes);
    const { gz, tz, F, form, hull } = stance(tk), jet = p.code === 'Vtol' && form >= 0.5, air = tz > gz + 1.5;
    const k = tankK, f = 100 * k, Hm = m => m * k / zScale;
    const hc = Math.cos(hull), hs = Math.sin(hull);
    const alpha = cloakOf(p, wreck) * (here.held ? 0.55 : 1);
    const gp = proj(here.x, here.y, gz), tp = proj(here.x, here.y, tz), reach = Math.max(sh.L1, -sh.L0) * f, footR = reach * baseScale;
    const place = () => { const top = proj(here.x, here.y, tz + Hm(sh.th + 0.3)); return { cx: tp[0], cy: (tp[1] + top[1]) / 2, R: Math.max(footR * 1.5, 18) + Math.abs(tp[1] - top[1]) * 0.6, anchor: top, gz, tz, reach, f, k, sh, jet, alpha }; };
    if (pass === 'under') {
    g.save(); if (alpha < 1) g.globalAlpha = alpha;
    if (!gl || !meshes?.get(p.code)) { g.fillStyle = 'rgba(0,0,0,.42)'; g.beginPath(); g.ellipse(gp[0], gp[1], footR * (jet ? 1.3 : 1.0), footR * (jet ? 1.3 : 1.0) * sinT * 0.8, 0, 0, TAU); g.fill(); }
    if (!wreck) {
      if (p.me && !edged(tk)) {   // your own tank, where the graphics card can't draw the line round it
        g.save(); g.strokeStyle = col; g.lineWidth = 2.4; g.globalAlpha = 0.95;
        g.beginPath(); g.ellipse(gp[0], gp[1], footR * 1.48, footR * 1.48 * sinT, 0, 0, TAU); g.stroke();
        g.restore();
      }
      if (p.name === focus && !p.me) { g.save(); g.strokeStyle = '#fff'; g.globalAlpha = .9; g.lineWidth = 1.6; g.beginPath(); g.ellipse(gp[0], gp[1], footR * 1.3, footR * 1.3 * sinT, 0, 0, TAU); g.stroke(); g.restore(); }
      if (air) { g.save(); g.strokeStyle = col; g.globalAlpha = .55; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(gp[0], gp[1]); g.lineTo(tp[0], tp[1]); g.stroke(); g.restore(); }
    }
    g.restore(); return place();
    }
    g.save(); if (alpha < 1) g.globalAlpha = alpha;
    if (jet) {
      // The plane form: a long fuselage, swept wings and a fin, flying at the altitude the replay recorded.
      const m = (a, b) => [a * f, b * f], wing = [m(1.1, -0.55), m(-1.6, -4.6), m(-2.7, -4.4), m(-1.8, -0.55), m(-1.8, 0.55), m(-2.7, 4.4), m(-1.6, 4.6), m(1.1, 0.55)];
      const body = [m(3.6, 0), m(2.3, -0.62), m(-2.7, -0.68), m(-3.3, 0), m(-2.7, 0.68), m(2.3, 0.62)], fin = [m(-1.9, -0.08), m(-3.5, -0.08), m(-3.5, 0.08), m(-1.9, 0.08)];
      for (let n = 1; n <= 6; n++) {   // contrail
        const u = t - n * 0.3, q = u >= (F?.tForm ?? Infinity) ? pos(p, u) : null; if (!q) break;
        const a = proj(q.x, q.y, flightHeight(F, u, sampleZ(q.x, q.y), sampleZ)); g.save(); g.globalAlpha = 0.42 * (1 - n / 7); g.fillStyle = '#e2e8f0'; g.beginPath(); g.arc(a[0], a[1], Math.max(1.2, 3.4 - n * 0.35), 0, TAU); g.fill(); g.restore();
      }
      const burn = F ? 1 - (t - F.tForm) / 3.2 : 0;
      if (burn > 0 && burn <= 1) { const back = reach * 0.95, a = proj(here.x - hc * back, here.y - hs * back, tz + Hm(1) - Math.tan(clamp(stance(tk).tilt[0], -1.2, 1.2)) * back / zExag); g.save(); g.globalAlpha = 0.6 * burn; g.fillStyle = '#fb923c'; g.beginPath(); g.arc(a[0], a[1], 3 + 4 * burn, 0, TAU); g.fill(); g.restore(); }
      if (!(gl && meshes?.get('Vtol')?.forms)) {   // no model to draw: a plain plane
      prism(here.x, here.y, hull, wing, tz + Hm(0.45), tz + Hm(0.62), rgb, 1.0);
      prism(here.x, here.y, hull, body, tz + Hm(0.2), tz + Hm(0.95), rgb, 1.2);
      prism(here.x, here.y, hull, fin, tz + Hm(0.9), tz + Hm(1.9), rgb, 1.0);
      const nose = proj(here.x + hc * 3.6 * f, here.y + hs * 3.6 * f, tz + Hm(0.6)); g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(nose[0], nose[1], 1.8, 0, TAU); g.fill();
      }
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
  function glTank(tk, as = null) {   // as: 'cast' its shadow, 'ghost' the faint shape of it behind a building
    const { p, here, ori, wreck } = tk, base = meshes?.get(p.code) ?? meshes?.get(p.tank); if (!base) return;
    const { tz, form, air, hull, tilt } = stance(tk), forms = form > 0 ? base.forms : null, flying = p.code === 'Vtol'; if (flying && form >= 0.5 && !forms) return;   // the plane's model didn't load
    const mesh = forms ? forms[Math.round(form * (forms.length - 1))] : base;
    const sh = shapeOf(p.code, p.tclass, silhouettes), k = tankK, f = 100 * k, d = 300 * k;
    const slope = [(sampleZ(here.x + d, here.y, ori?.z) - sampleZ(here.x - d, here.y, ori?.z)) * zExag / (2 * d), (sampleZ(here.x, here.y + d, ori?.z) - sampleZ(here.x, here.y - d, ori?.z)) * zExag / (2 * d)].map(v => clamp(v, -0.8, 0.8) * (1 - air));
    const aim = ((ori?.turret ?? ori?.hull ?? 0) * Math.PI / 180 - hull + 3 * Math.PI) % TAU - Math.PI;   // the turret folds in to point ahead
    const turret = wreck ? ((ori?.turret ?? ori?.hull ?? 0) + 24 + hash(p.died ?? 1, 2) * 40) * Math.PI / 180 : hull + aim * (flying ? 1 - Math.min(1, form * 2) : 1);
    const rw = !wreck && windowAt(p.wins, t, 'raise'), lift = wreck ? [0, sh.W * 0.22, -0.2] : [0, 0, rw ? 1.1 * clamp((t - rw.t0) / 1.2, 0, 1) : 0], pivot = turretJoint(mesh, sh);
    const seen = cloakOf(p, wreck) * (here.held ? 0.55 : 1), how = as === 'cast' ? { cast: [-LIGHT[0] / LIGHT[2], -LIGHT[1] / LIGHT[2], up3(sampleZ(here.x, here.y, ori?.z))], alpha: 0.5 * seen } : as === 'edge' ? { edge: p.me ? 2.6 : 1.3 } : as ? { ghost: true, alpha: 0.3 * seen } : { alpha: seen };
    const flat = as === 'cast' || (as === 'edge' && !p.me) ? [0, 0, 0] : as === 'edge' ? [1, 1, 1] : null;
    gl.tank({ mesh, at: [here.x - V.cxW, here.y - V.cyW, up3(tz) - (flying ? base : mesh).lo[2] * f], size: f, hull, turret, lift, pivot, slope, tilt, light: LIGHT, shade: as === 'edge' ? [1, 0, 0, 1] : [0.44, 0.56, 0.12, 1.25],
      tint: flat ?? (wreck ? WRECK : rgbOf(g, colors[p.side])).map(v => v / 255), tracks: flat ?? (wreck ? [30, 28, 27] : TRACK).map(v => v / 255), ...how,
      gun: !mesh.gun ? null : { ...mesh.gun, fat: 1 + 0.2 * Math.min(2, k - 1), pitch: wreck ? -0.18 : (ori?.pitch ?? 0) * Math.PI / 180 * (flying ? 1 - form : 1), color: flat ?? (wreck ? WRECK : rgbOf(g, colors[p.side])).map((v, q) => (v * 0.5 + [46, 52, 58][q]) / 255) } });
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

  // ---- Under the tanks: the marks their tracks left, burning ground, bushes, mines and ability marks ----
  if (view.marks !== false) {
    g.save();
    for (const p of P) {
      if (!TRACKED.has(p.code) || !p.track?.length || (p.died != null && t > p.died + 14)) continue;
      const half = (silhouettes?.[p.code]?.W ?? 2.2) * 80 * tankK;
      drawTrackMarks(g, trackMarks(p.track, t, { flown: (p.flights ?? []).map(F => [F.t0, F.t1]) }), t, (x, y) => proj(x, y, sampleZ(x, y)), half, clamp(45 * tankK * baseScale, 1, 9));
    }
    g.restore(); if (ground.over) g.drawImage(ground.over, 0, 0, ground.over.width, ground.over.height, 0, 0, w, h);
  }
  for (const z of zones) { const p = proj(z.x, z.y, sampleZ(z.x, z.y)); if (p[0] > -40 && p[1] > -40 && p[0] < w + 40 && p[1] < h + 40) drawZone(g, p[0], p[1], z.kind, z.color, z.now, { r: clamp(260 * baseScale, 6, 13), flat: sinT }); }
  if (view.abilities) {
    for (const b of burns) {
      if (t < b.t || (b.end != null && t > b.end)) continue;
      const [cx, cy, rx] = ellipseAt(b.x, b.y, sampleZ(b.x, b.y), b.radius ?? 1200); drawBurn(g, cx, cy, rx, t - b.t, b.end == null ? null : b.end - t, sinT, b.t);
      mark({ px: cx, py: cy, ability: { kind: 'burn', t: b.t, x: b.x, y: b.y, end: b.end, exactEnd: b.end != null, dur: b.end == null ? null : +(b.end - b.t).toFixed(1), owner: byName.get(b.player) } });
    }
    for (const a of abilities) {
      if (a.kind !== 'bush' || a.x == null || t < a.t || (a.end != null && t > a.end + BUSH_BURNS)) continue;
      const cp = proj(a.x, a.y, a.z != null ? a.z / 100 : sampleZ(a.x, a.y)), r = Math.max(4.5, 330 * baseScale); if (cp[0] < -r || cp[0] > w + r || cp[1] < -r || cp[1] > h + r) continue;
      drawBush(g, cp[0], cp[1], r, t - a.t, a.end != null && t > a.end ? t - a.end : null); mark({ px: cp[0], py: cp[1], ability: a });
    }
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
      }
    }
  }

  // Ramps: the wedge is drawn with the tanks below, so what stands in front hides it.
  const ramps = view.abilities ? abilities.filter(a => a.kind === 'ramp' && a.x != null && stands(a, t)) : [], rampK = tankK;
  for (const a of ramps) {
    const zz = sampleZ(a.x, a.y), at = proj(a.x, a.y, zz), col = a.owner ? colors[a.owner.side] : ABILITY_FX.ramp.color, fade = 1, age = t - a.t, R = RAMP.long * 50 * rampK, rad = (a.yaw ?? 0) * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
    ringG(a.x, a.y, zz, R * 1.35, col, 1.6, 0.75 * fade); if (age < 1.2) ringG(a.x, a.y, zz, R * (1.35 + age * 2), col, 2, 0.8 * (1 - age / 1.2));
    if (!gl && a.yaw != null) { g.save(); g.globalAlpha = fade; for (const u of [-0.7, 0, 0.7]) { const q = (l, m) => proj(a.x + c * l * R - s * m * R, a.y + s * l * R + c * m * R, zz); poly([q(u + 0.4, 0), q(u, 0.7), q(u - 0.25, 0.7), q(u + 0.15, 0), q(u - 0.25, -0.7), q(u, -0.7)], ABILITY_FX.ramp.color, 'rgba(0,0,0,.6)'); } g.restore(); }
    mark({ px: at[0], py: at[1], ability: a });
  }

  // Rook walls, drawn with the tanks below too. One on top of another stands as high as those under it.
  const built = view.abilities ? abilities.filter(a => a.kind === 'wall' && a.x != null && a.yaw != null && stands(a, t)) : [], levels = wallLevels(built);
  const slabs = built.map(a => {
    const d = 260 * rampK, slope = [sampleZ(a.x + d, a.y) - sampleZ(a.x - d, a.y), sampleZ(a.x, a.y + d) - sampleZ(a.x, a.y - d)].map(v => clamp(v * zExag / (2 * d), -0.8, 0.8));
    return { a, slope, z: up3(sampleZ(a.x, a.y)) + levels.get(a) * WALL.high * 100 * rampK };
  });
  for (const { a } of slabs) {
    const zz = sampleZ(a.x, a.y), at = proj(a.x, a.y, zz), col = a.owner ? colors[a.owner.side] : ABILITY_FX.wall.color, age = t - a.t, L = WALL.long * 50 * rampK, D = WALL.thick * 50 * rampK;
    if (age < 1.2) ringG(a.x, a.y, zz, L * (1.1 + age * 1.6), col, 2, 0.8 * (1 - age / 1.2));
    if (!gl) prism(a.x, a.y, a.yaw * Math.PI / 180, [[L, -D], [L, D], [-L, D], [-L, -D]], zz, zz + WALL.high * rampK * (1 + levels.get(a)) / zScale, a.owner ? rgbOf(g, col) : [150, 156, 162]);
    mark({ px: at[0], py: at[1] - WALL.high * 50 * rampK * baseScale, ability: a });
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
    gl.begin(V.scene(effRatio)); gl.ground(groundPart(terrain, V, raised, { depthOnly: true, bias: 250 }));
    for (const tk of things) glTank(tk, 'cast');
    for (const a of ramps) if (a.yaw != null) {
      const d = 300 * rampK, z = up3(sampleZ(a.x, a.y)), slope = [sampleZ(a.x + d, a.y) - sampleZ(a.x - d, a.y), sampleZ(a.x, a.y + d) - sampleZ(a.x, a.y - d)].map(v => clamp(v * zExag / (2 * d), -0.8, 0.8));
      gl.tank({ mesh: RAMP_MESH, at: [a.x - V.cxW, a.y - V.cyW, z], size: 100 * rampK, hull: a.yaw * Math.PI / 180, slope, light: LIGHT, shade: [0.5, 0.52, 0.1, 1.25],
        tint: (a.owner ? rgbOf(g, colors[a.owner.side]) : [150, 156, 162]).map(v => v / 255), tracks: rgbOf(g, ABILITY_FX.ramp.color).map(v => v / 255) });
    }
    for (const { a, z, slope } of slabs) gl.tank({ mesh: WALL_MESH, at: [a.x - V.cxW, a.y - V.cyW, z], size: 100 * rampK, hull: a.yaw * Math.PI / 180, slope, light: LIGHT, shade: [0.5, 0.52, 0.1, 1.2],
      tint: (a.owner ? rgbOf(g, colors[a.owner.side]) : [150, 156, 162]).map(v => v / 255), tracks: [0.6, 0.59, 0.57] });
    for (const tk of things) if (edged(tk) && !tk.p.me) glTank(tk, 'edge');
    for (const tk of things) if (edged(tk) && tk.p.me) glTank(tk, 'edge');
    for (const tk of things) glTank(tk);
    if (raised) for (const tk of things) if (!tk.wreck) glTank(tk, 'ghost');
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
    overlay.push({ p: tk.p, x: at.anchor[0], y: at.anchor[1] - 17, r: at.reach * baseScale, mid: at.cy });
    mark({ px: at.anchor[0], py: at.anchor[1], tank: tk.p });
    // The effect of an ability this tank is using.
    if (view.abilities) {
      const wins = (tk.p.wins ?? []).filter(q => t >= q.t0 && t <= q.t1 + 0.4);
      for (const q of wins) {
        const fx = ABILITY_FX[q.kind]; if (!fx || q.kind === 'bubble' || q.kind === 'smoke' || !ringShown(q.kind, view.labels)) continue;
        const age = t - q.t0, left = clamp((q.t1 - t) / 0.4, 0, 1), cx = tk.here.x, cy = tk.here.y, r0 = at.reach * 1.25;
        if (q.kind === 'cloak') { for (let n = 0; n < 3; n++) ringG(cx, cy, at.gz, r0 * (0.8 + 0.35 * ((age * 0.8 + n / 3) % 1)), fx.color, 1.2, 0.5 * left); continue; }
        if (q.kind === 'jet') { if (t < q.tForm) ringG(cx, cy, at.gz, r0 * (1.6 - 0.9 * ((t - q.t0) / Math.max(0.3, q.tForm - q.t0))), fx.color, 2, 0.9); continue; }
        if (q.kind === 'shell') { const [sx, sy, sr] = ellipseAt(cx, cy, at.gz, r0 * 1.1); drawShell(g, sx, sy, Math.max(12, sr), sinT, age, left, blocksLeft(tk.p.blocks, t), fx.color); continue; }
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

  for (const z of zones) if (z.now.state === 'taking') { const p = proj(z.x, z.y, sampleZ(z.x, z.y)); drawZone(g, p[0], p[1], z.kind, z.color, z.now, { ring: Math.max(17, 700 * baseScale), flat: sinT }); }
  // ---- Over the tanks: domes, smoke, missiles ----
  if (view.abilities) {
    for (const a of abilities) {
      if (a.t > t || (a.end != null && t > a.end) || a.x == null) continue;
      const age = t - a.t, zz = a.z != null ? a.z / 100 : sampleZ(a.x, a.y);
      if (a.kind === 'bubble') {
        // A translucent dome that grows as it ages.
        const rCm = bubbleRadius(age, a.scale), fade = a.end != null ? clamp((a.end - t) / 1.5, 0, 1) : 1;
        const cp = proj(a.x, a.y, zz), R = Math.max(3.5, rCm * baseScale);
        g.save(); g.globalAlpha = fade;
        const gr = g.createRadialGradient(cp[0] - R * 0.3, cp[1] - R * 0.55, R * 0.08, cp[0], cp[1] - R * 0.25, R * 1.1); gr.addColorStop(0, 'rgba(237,233,254,.30)'); gr.addColorStop(0.7, 'rgba(150,132,250,.17)'); gr.addColorStop(1, 'rgba(124,98,240,.40)');
        g.fillStyle = gr; g.beginPath(); g.arc(cp[0], cp[1], R, Math.PI, TAU); g.ellipse(cp[0], cp[1], R, R * sinT, 0, 0, Math.PI); g.closePath(); g.fill();
        g.strokeStyle = 'rgba(184,172,253,.92)'; g.lineWidth = 1.8; g.stroke();
        g.strokeStyle = 'rgba(237,233,254,.55)'; g.lineWidth = 1; g.beginPath(); g.ellipse(cp[0], cp[1] - R * 0.45, R * 0.87, R * 0.87 * sinT, 0, Math.PI, TAU); g.stroke();   // a latitude line
        { const ph = age % 1; g.strokeStyle = `rgba(212,204,254,${(0.6 * (1 - ph)).toFixed(2)})`; g.lineWidth = 1.2; g.beginPath(); g.ellipse(cp[0], cp[1], R * ph, R * ph * sinT, 0, 0, TAU); g.stroke(); }
        if (a.end != null && age >= 12) { g.font = '700 10px system-ui, "Segoe UI", sans-serif'; g.textAlign = 'center'; const txt = `${!a.owner || view.labels === 'none' ? '' : view.labels === 'player' ? (a.owner.me ? view.you : a.owner.name) + ' · ' : a.owner.tank + ' '}bubble ${Math.max(0, Math.ceil(a.end - t))}s`; g.lineWidth = 3; g.strokeStyle = 'rgba(6,24,38,.85)'; const ty = cp[1] + R * sinT + 12; g.strokeText(txt, cp[0], ty); g.fillStyle = '#ddd6fe'; g.fillText(txt, cp[0], ty); g.textAlign = 'left'; }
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
    // Missiles: a bright head with a fading smoke trail. One that lands doesn't explode: it sticks, until something sets it off.
    for (const ms of missiles) {
      if (t < ms.t || t > ms.end) continue;
      const dur = Math.max(0.3, ms.end - ms.t), fr = clamp((t - ms.t) / dur, 0, 1), z0 = (ms.z0 ?? 0) / 100, z1 = (ms.z1 ?? ms.z0 ?? 0) / 100;
      const at = u => proj(lerp(ms.x0, ms.x1, u), lerp(ms.y0, ms.y1, u), lerp(z0, z1, u) + Math.sin(u * Math.PI) * 3);
      {
        const u0 = Math.max(0, fr - 0.4); g.save(); g.lineCap = 'round';
        for (let n = 0; n < 8; n++) { const a = at(lerp(u0, fr, n / 8)), b = at(lerp(u0, fr, (n + 1) / 8)); g.strokeStyle = `rgba(251,146,60,${(0.15 + 0.75 * (n + 1) / 8).toFixed(2)})`; g.lineWidth = 1 + 2.2 * (n + 1) / 8; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
        const hd = at(fr); g.fillStyle = '#fff7ed'; g.beginPath(); g.arc(hd[0], hd[1], 2.4, 0, TAU); g.fill(); g.restore();
      }
    }
    for (const m of gloms) {   // on a tank it rides along
      if (t < m.t || (m.end != null && t >= m.end)) continue;
      const on = m.on && byName.get(m.on), at = on ? pos(on, t) : m; if (!at || (on?.died != null && t >= on.died)) continue;
      const q = proj(at.x, at.y, on ? sampleZ(at.x, at.y) + 2.4 * tankK / zScale : m.z != null ? m.z / 100 : sampleZ(m.x, m.y)); drawGlom(g, q[0], q[1], t, m.t);
      mark({ px: q[0], py: q[1], ability: { kind: 'glom', t: m.t, x: at.x, y: at.y, end: m.end, popped: m.popped, on, owner: byName.get(m.owner) } });
    }
  }
  for (const b of blasts) {
    if (t < b.t || t > b.t + BLAST.seconds) continue;
    const q = proj(b.x, b.y, sampleZ(b.x, b.y) + (b.up ?? 1)); drawBlast(g, q[0], q[1], Math.max(b.kind === 'death' ? 26 : 15, b.r * baseScale * Math.sqrt(tankK)), t - b.t, { flat: sinT, seed: b.t });
  }

  // ---- Shells: a bright tracer with a short trail while it flies, a streak that lingers, and a flash or spark where it lands ----
  if (view.shots) {
    for (const s of shots) {
      if (s.t > t || t - s.end > TRACER.linger || s.x0 == null || s.x1 == null || (only && !only.shot(s))) continue;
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
      const tail = tracerFade(since), fade = tail.path;
      g.save(); g.lineCap = 'round';
      // The path that lingers after the flight, so a shot that took 0.1 s can still be seen.
      const p0 = at(0), p1 = at(landed ? 1 : frac), pm = at((landed ? 1 : frac) * 0.5);
      g.globalAlpha = (hit ? 0.72 : 0.45) * fade; g.strokeStyle = glow; g.lineWidth = hit ? 2.2 : 1.4; g.beginPath(); g.moveTo(p0[0], p0[1]); g.quadraticCurveTo(pm[0], pm[1], p1[0], p1[1]); g.stroke();
      // The tracer: a few segments of rising brightness behind the head.
      const u1 = landed ? 1 : frac, u0 = Math.max(0, u1 - (landed ? 0.35 * tail.streak : 0.35));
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

  if (film) filmLook(g);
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
    const hp = hpAt(o.p, t), bars = hp != null && o.p.maxHp ? [clamp(hp / o.p.maxHp, 0, 1), ...energyOf(o.p, t)] : null;
    const broken = view.crits === false ? [] : outAt(o.p.out, t); if (broken.length) drawBadges(g, broken, o.x + Math.max(16, o.r + 5), o.mid, 8, t, 1);   // beside the tank, not on it
    if (inWindow(o.p.line?.spotted, t)) drawEye(g, o.x - Math.max(20, o.r + 12), o.mid, 7, spotColor);
    const named = view.labels !== 'none'; if (!named && !bars) continue;
    const win = view.abilities ? windowAt(o.p.wins, t, null, 0) : null, tag = win && ABILITY_FX[win.kind] ? ` · ${ABILITY_FX[win.kind].short}` : '';
    const text = named ? (view.labels === 'player' ? (o.p.me ? view.you : o.p.name) : o.p.tank) + tag : '', tw = text ? g.measureText(text).width : 0;
    const wide = Math.max(tw + 6, bars ? ISO_BAR + 2 : 0), top = named ? 14 : 0, tall = top + (bars ? BAR.tall : 0);   // a tank's name and its bars move aside as one
    items.push({ id: texts.length, x: o.x - wide / 2, y: o.y + BAR.tall - tall, w: wide, h: tall, pri: o.p.me ? 1e6 : o.p.name === focus ? 9e5 : o.y });
    texts.push({ o, text, tw, win: named ? win : null, bars, wide, top, tall });
  }
  const placedL = layoutLabels(items, { gap: 1, bounds: [2, 2, w - 2, h - 2] });
  g.textAlign = 'center';
  // Lowest priority first, so the labels that matter most are painted on top.
  for (const L of placedL.map(l => ({ l, it: items[l.id], tx: texts[l.id] })).sort((a, b) => a.it.pri - b.it.pri)) {
    const { l, tx } = L, cx = l.x + tx.wide / 2, ty = l.y + 11;
    if (l.moved) {   // a thin line from the label to its tank
      const ax = tx.o.x, ay = tx.o.y + BAR.tall + 1, bx = clamp(ax, l.x, l.x + tx.wide), by = ay < l.y ? l.y : ay > l.y + tx.tall ? l.y + tx.tall : ay;
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1; g.beginPath(); g.moveTo(bx, by); g.lineTo(ax, ay); g.stroke(); g.fillStyle = 'rgba(255,255,255,.8)'; g.beginPath(); g.arc(ax, ay, 1.6, 0, TAU); g.fill();
    }
    if (tx.bars) drawBars(g, cx, l.y + tx.top, ISO_BAR, ...tx.bars);
    if (!tx.text) continue;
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
