// 3D armor model on a canvas (no dependencies). A tank built from boxes (tracks, hull, turret, gun) that you drag to turn.
// Each plate is shaded by how many shells landed on it, and every shell can be drawn as a dot on its plate.
// It only redraws while you drag, so it costs nothing at rest. Zones are estimates (see shots.py), same as the 2D map.

import { get } from './core.js';

const models = new Map();   // tank -> Promise of the prepared mesh, or null
const ZONES = ['Front', 'Right side', 'Rear', 'Left side'];
const SCALE = { Light: 0.88, Medium: 1, Heavy: 1.12 };
const OUT = { hit: '#f87171', deflect: '#fbbf24' };

// A box is [part, x0, x1, y0, y1, z0, z1]; x is right, y is forward (the gun points +y), z is up, in metres.
function boxes(cls) {
  const k = SCALE[cls] ?? 1;
  const s = v => v * k;
  return [
    ['lower', -1.95 * k, -1.2 * k, -2.7 * k, 2.7 * k, 0, 0.85 * k],
    ['lower', 1.2 * k, 1.95 * k, -2.7 * k, 2.7 * k, 0, 0.85 * k],
    ['hull', s(-1.2), s(1.2), s(-2.5), s(2.5), 0.45 * k, 1.95 * k],
    ['turret', s(-1.0), s(1.0), s(-1.4), s(0.9), 1.95 * k, 2.85 * k],
    ['gun', s(-0.14), s(0.14), s(0.9), s(3.5), 2.25 * k, 2.55 * k],
  ];
}
// The six faces of a box: [zone or null for top/bottom, normal, four corner indices].
const FACES = [
  ['Front', [0, 1, 0], [[1, 1, 0], [1, 1, 1], [0, 1, 1], [0, 1, 0]]],
  ['Rear', [0, -1, 0], [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]]],
  ['Right side', [1, 0, 0], [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]]],
  ['Left side', [-1, 0, 0], [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]]],
  [null, [0, 0, 1], [[0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1]]],
  [null, [0, 0, -1], [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]],
];

const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const mix = (hex, a) => { // '#rrggbb' or 'rgb(...)' -> rgba with alpha a
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${v >> 16 & 255},${v >> 8 & 255},${v & 255},${a})`;
};

// Turn the server's mesh into per-triangle data in this file's axes (X right, Y forward, Z up, metres).
function prepare(m) {
  const n = m.pos.length / 3, P = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { P[i * 3] = m.pos[i * 3 + 2] / 100; P[i * 3 + 1] = m.pos[i * 3] / 100; P[i * 3 + 2] = m.pos[i * 3 + 1] / 100; }
  const T = m.thick.length, C = new Float32Array(T * 3), N = new Float32Array(T * 3), zone = new Int8Array(T);
  let maxT = 1, r2 = 0, cx = 0, cy = 0, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < n; i++) { cx += P[i * 3]; cy += P[i * 3 + 1]; minZ = Math.min(minZ, P[i * 3 + 2]); maxZ = Math.max(maxZ, P[i * 3 + 2]); }
  cx /= n; cy /= n; const cz = (minZ + maxZ) / 2;
  for (let i = 0; i < n; i++) { P[i * 3] -= cx; P[i * 3 + 1] -= cy; P[i * 3 + 2] -= cz; r2 = Math.max(r2, P[i * 3] ** 2 + P[i * 3 + 1] ** 2 + P[i * 3 + 2] ** 2); }
  const groups = new Map();
  for (let t = 0; t < T; t++) {
    const [a, b, c] = [m.tri[t * 3] * 3, m.tri[t * 3 + 1] * 3, m.tri[t * 3 + 2] * 3];
    for (let k = 0; k < 3; k++) C[t * 3 + k] = (P[a + k] + P[b + k] + P[c + k]) / 3;
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    let nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
    const len = Math.hypot(nx, ny, nz) || 1; nx /= len; ny /= len; nz /= len;
    // Wind the normal outward: away from the model's middle line.
    if (nx * C[t * 3] + ny * C[t * 3 + 1] + nz * (C[t * 3 + 2] + 0.2) < 0) { nx = -nx; ny = -ny; nz = -nz; }
    N[t * 3] = nx; N[t * 3 + 1] = ny; N[t * 3 + 2] = nz;
    const h = Math.hypot(nx, ny);
    const ang = h > 0.45 ? Math.atan2(nx, ny) : Math.atan2(C[t * 3], C[t * 3 + 1]);
    const d = Math.abs(ang * 180 / Math.PI);
    zone[t] = d <= 45 ? 0 : d >= 135 ? 2 : ang > 0 ? 1 : 3;   // Front, Right, Rear, Left
    maxT = Math.max(maxT, m.thick[t] === 255 ? 0 : m.thick[t]);
    const key = `${PARTS[m.part[t]]}|${ZONES[zone[t]]}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(t);
  }
  return { P, C, N, zone, T, tri: m.tri, thick: m.thick, part: m.part, maxT, R: Math.sqrt(r2), groups, name: m.name };
}
const PARTS = ['hull', 'turret', 'lower'];
const loadModel = tank => {
  if (!tank) return Promise.resolve(null);
  if (!models.has(tank)) models.set(tank, get(`/api/armor-model?tank=${encodeURIComponent(tank)}`).then(m => m && m.pos ? prepare(m) : null).catch(() => null));
  return models.get(tank);
};

/**
 * armorTank3d({ cells, dots, mode, tankClass, width, height, label, hilite })
 *  cells: [{ part, zone, hits, bounces }] to shade plates and number them
 *  dots: [{ part, zone, outcome: 'hit' | 'deflect' }] drawn on the plate they landed on
 *  mode: 'imp' | 'hit' | 'bounce', which count shades the plates
 *  hilite: { part, zone } shows one plate lit up (for a single shell)
 */
export function armorTank3d({ tank = null, cells = [], dots = [], mode = 'imp', tankClass = 'Medium', width = 380, height = 300, label = 'tank', hilite = null, numbers = true, pen = null, penLabel = '' } = {}) {
  const canvas = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = width * dpr; canvas.height = height * dpr;
  canvas.style.cssText = `width:100%;max-width:${width}px;height:auto;aspect-ratio:${width}/${height};touch-action:none;cursor:grab`;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `3D armor model of ${label}. Drag to turn it.`);
  canvas.tabIndex = 0;
  const g = canvas.getContext('2d');
  const view = { yaw: -35, pitch: 28 };
  const val = c => !c ? 0 : mode === 'hit' ? c.hits : mode === 'bounce' ? c.bounces : c.hits + c.bounces;
  const cell = new Map(cells.map(c => [`${c.part}|${c.zone}`, c]));
  const top = Math.max(1, ...cells.map(val));
  const dotsBy = new Map();
  for (const d of dots) { const k = `${d.part}|${d.zone}`; (dotsBy.get(k) ?? dotsBy.set(k, []).get(k)).push(d); }
  const model = boxes(tankClass);
  const accent = { imp: css('--accent', '#60a5fa'), hit: css('--enemy', '#f87171'), bounce: css('--ally', '#4ade80') }[mode];
  const ink = css('--ink', '#e5e7eb'), line = css('--line', '#334155'), surface = css('--surface', '#1e293b');

  function draw() {
    const W = canvas.width, H = canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); g.scale(dpr, dpr);
    const yaw = view.yaw * Math.PI / 180, pit = view.pitch * Math.PI / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit);
    // World -> camera: spin around z, then tip toward the viewer. Camera x right, y up, depth toward the viewer.
    const rot = (x, y, z) => {
      const x1 = x * cy - y * sy, y1 = x * sy + y * cy;
      return [x1, z * cp + y1 * sp, -(y1 * cp - z * sp)];   // [right, up, depth], bigger depth = nearer
    };
    const px = 46 * (width / 380), ox = width / 2, oy = height * 0.62;
    const faces = [];
    model.forEach(([part, x0, x1, y0, y1, z0, z1], bi) => {
      FACES.forEach(([zone, n, idx], fi) => {
        const nr = rot(n[0], n[1], n[2]);
        if (nr[2] <= 0.02) return;   // facing away
        const pts = idx.map(([a, b, c]) => rot(a ? x1 : x0, b ? y1 : y0, c ? z1 : z0));
        const cx = pts.reduce((s, p) => s + p[0], 0) / 4, cyy = pts.reduce((s, p) => s + p[1], 0) / 4, cd = pts.reduce((s, p) => s + p[2], 0) / 4;
        faces.push({ part, zone, pts, light: 0.55 + 0.45 * Math.max(0, nr[1] * 0.7 + nr[2] * 0.5), depth: cd, cx, cy: cyy, bi, fi });
      });
    });
    faces.sort((a, b) => a.depth - b.depth);
    const P = p => [ox + p[0] * px, oy - p[1] * px];
    for (const f of faces) {
      const c = f.zone ? cell.get(`${f.part}|${f.zone}`) : null, v = val(c);
      const lit = hilite && f.zone && hilite.part === f.part && hilite.zone === f.zone;
      g.beginPath();
      f.pts.forEach((p, i) => { const [x, y] = P(p); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.closePath();
      const sh = Math.round(f.light * 255);
      g.fillStyle = `rgb(${Math.round(sh * 0.34)},${Math.round(sh * 0.4)},${Math.round(sh * 0.5)})`;
      g.fill();
      if (v || lit) { g.fillStyle = mix(accent, lit ? 0.85 : (0.2 + 0.65 * v / top) * (c.hits + c.bounces < 5 ? 0.7 : 1)); g.fill(); }
      g.strokeStyle = lit ? ink : line; g.lineWidth = lit ? 2 : 1; g.stroke();
      const [mx, my] = P([f.cx, f.cy]);
      if (numbers && v && f.zone) {
        g.fillStyle = '#fff'; g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.shadowColor = 'rgba(0,0,0,.7)'; g.shadowBlur = 3; g.fillText(String(mode === 'imp' ? c.hits + c.bounces : v), mx, my); g.shadowBlur = 0;
      }
      const ds = f.zone ? dotsBy.get(`${f.part}|${f.zone}`) : null;
      if (ds) {
        const a = P(f.pts[0]), b = P(f.pts[2]);
        ds.slice(0, 40).forEach((d, i) => {   // a stable scatter across the plate; the real spot on a plate isn't recorded
          const u = 0.15 + 0.7 * hash(i * 2 + f.bi * 7 + f.fi), w = 0.15 + 0.7 * hash(i * 2 + 1 + f.bi * 7 + f.fi);
          const q = P(f.pts[0]), r = P(f.pts[1]), s2 = P(f.pts[3]);
          const x = q[0] + (s2[0] - q[0]) * u + (r[0] - q[0]) * w, y = q[1] + (s2[1] - q[1]) * u + (r[1] - q[1]) * w;
          g.beginPath(); g.arc(x, y, 3.4, 0, 6.3); g.fillStyle = OUT[d.outcome] ?? '#fff'; g.fill(); g.strokeStyle = 'rgba(0,0,0,.7)'; g.lineWidth = 1; g.stroke();
        });
        void a; void b;
      }
    }
    g.fillStyle = ink; g.globalAlpha = 0.6; g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText('Generic model (real one unavailable) · drag to turn', 8, height - 8); g.globalAlpha = 1;
    void surface; void ZONES;
  }

  let mesh = null;
  function drawMesh() {
    const M = mesh, W = canvas.width, H = canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); g.scale(dpr, dpr);
    const yaw = view.yaw * Math.PI / 180, pit = view.pitch * Math.PI / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit);
    const px = Math.min(width, height) * 0.46 / M.R, ox = width / 2, oy = height * 0.52;
    const n = M.P.length / 3, SX = new Float32Array(n), SY = new Float32Array(n), SD = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = M.P[i * 3], y = M.P[i * 3 + 1], z = M.P[i * 3 + 2], x1 = x * cy - y * sy, y1 = x * sy + y * cy;
      SX[i] = ox + x1 * px; SY[i] = oy - (z * cp + y1 * sp) * px; SD[i] = -(y1 * cp - z * sp);
    }
    const order = new Uint32Array(M.T), depth = new Float32Array(M.T);
    for (let t = 0; t < M.T; t++) { order[t] = t; depth[t] = (SD[M.tri[t * 3]] + SD[M.tri[t * 3 + 1]] + SD[M.tri[t * 3 + 2]]) / 3; }
    order.sort((a, b) => depth[a] - depth[b]);
    const dotAt = new Map();
    for (const [k, ds] of dotsBy) {
      const ids = M.groups.get(k); if (!ids) continue;
      ds.slice(0, 40).forEach((d, i) => { const t = ids[Math.floor(hash(i + ids.length) * ids.length)]; (dotAt.get(t) ?? dotAt.set(t, []).get(t)).push([d, i]); });
    }
    for (let q = 0; q < M.T; q++) {
      const t = order[q], a = M.tri[t * 3], b = M.tri[t * 3 + 1], c = M.tri[t * 3 + 2];
      const nx = M.N[t * 3], ny = M.N[t * 3 + 1], nz = M.N[t * 3 + 2];
      const wx = nx * cy - ny * sy, wy = nx * sy + ny * cy;
      const light = 0.45 + 0.55 * Math.max(0, wx * -0.3 + (wy * cp + nz * sp) * 0.5 + (nz * cp - wy * sp) * 0.35 + 0.3);
      const th = M.thick[t] === 255 ? 0 : M.thick[t], f = Math.min(1, th / M.maxT);
      const key = `${PARTS[M.part[t]]}|${ZONES[M.zone[t]]}`, cl = cell.get(key), v = val(cl);
      let r = 38 + f * 150, gr = 74 + f * 20, bl = 128 - f * 80;
      r *= light; gr *= light; bl *= light;
      g.fillStyle = `rgb(${r | 0},${gr | 0},${bl | 0})`;
      g.beginPath(); g.moveTo(SX[a], SY[a]); g.lineTo(SX[b], SY[b]); g.lineTo(SX[c], SY[c]); g.closePath(); g.fill();
      const lit = hilite && hilite.part === PARTS[M.part[t]] && hilite.zone === ZONES[M.zone[t]];
      if (v || lit) { g.fillStyle = mix(accent, lit ? 0.7 : (0.25 + 0.6 * v / top) * (cl.hits + cl.bounces < 5 ? 0.7 : 1)); g.fill(); }
      if (pen && th >= pen) { g.fillStyle = 'rgba(56,189,248,.5)'; g.fill(); }   // thicker than the shell's penetration: it should hold
      g.strokeStyle = g.fillStyle; g.lineWidth = 0.6; g.stroke();
      const ds = dotAt.get(t);
      if (ds) for (const [d, i] of ds) {
        const u = 0.2 + 0.6 * hash(i * 3 + t), w = 0.2 * hash(i + t * 5) + 0.2;
        const x = SX[a] + (SX[b] - SX[a]) * u + (SX[c] - SX[a]) * w, y = SY[a] + (SY[b] - SY[a]) * u + (SY[c] - SY[a]) * w;
        g.beginPath(); g.arc(x, y, 3.6, 0, 6.3); g.fillStyle = OUT[d.outcome] ?? '#fff'; g.fill(); g.strokeStyle = 'rgba(0,0,0,.75)'; g.lineWidth = 1; g.stroke();
      }
    }
    if (numbers) for (const [k, cl] of cell) {
      const v = val(cl), ids = M.groups.get(k); if (!v || !ids) continue;
      let sx = 0, sy2 = 0, sd = 0, nxs = 0, nys = 0, nzs = 0;
      for (const t of ids) { const a = M.tri[t * 3]; sx += SX[a]; sy2 += SY[a]; sd += SD[a]; nxs += M.N[t * 3]; nys += M.N[t * 3 + 1]; nzs += M.N[t * 3 + 2]; }
      const m = ids.length, wy = (nxs * sy + nys * cy) / m, face = (nzs / m) * cp - wy * sp;
      if (face < 0.15) continue;   // that side faces away from you
      g.fillStyle = '#fff'; g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 3; g.fillText(String(mode === 'imp' ? cl.hits + cl.bounces : v), sx / m, sy2 / m); g.shadowBlur = 0; void sd;
    }
    // Legend: plate value shading.
    const lg = g.createLinearGradient(width - 118, 0, width - 12, 0);
    lg.addColorStop(0, 'rgb(38,74,128)'); lg.addColorStop(1, 'rgb(188,94,48)');
    g.fillStyle = lg; g.fillRect(width - 118, height - 20, 106, 7);
    g.fillStyle = ink; g.globalAlpha = 0.75; g.font = '600 10px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText('thin', width - 118, height - 24); g.textAlign = 'right'; g.fillText(`thick (${M.maxT} mm)`, width - 12, height - 24); g.textAlign = 'left';
    g.fillText(`${M.name ?? label} armour plates (mm) · drag to turn`, 8, height - 8);
    if (pen) { g.fillStyle = 'rgb(56,189,248)'; g.fillText(`Cyan: holds against ${penLabel} (${pen} mm pen)`, 8, height - 22); } g.globalAlpha = 1;
  }
  let drag = null, queued = false;
  const redraw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; paint(); }); };
  canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch }; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; });
  canvas.addEventListener('pointermove', e => {
    if (!drag) return;
    view.yaw = drag.yaw + (e.clientX - drag.x) * 0.6;
    view.pitch = Math.max(8, Math.min(80, drag.pitch + (e.clientY - drag.y) * 0.4));
    redraw();
  });
  const end = () => { drag = null; canvas.style.cursor = 'grab'; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', () => { view.yaw = -35; view.pitch = 28; redraw(); });
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -6], ArrowDown: [0, 6] }[e.key];
    if (k) { view.yaw += k[0]; view.pitch = Math.max(8, Math.min(80, view.pitch + k[1])); redraw(); e.preventDefault(); }
  });
  const paint = () => mesh ? drawMesh() : draw();
  paint();
  loadModel(tank).then(m => { if (m) { mesh = m; paint(); } });
  // Full screen: the wrapper goes full screen and the picture is redrawn at the screen's size.
  const box = document.createElement('div'), home = { width, height };
  box.style.cssText = 'position:relative;display:inline-block;max-width:100%;background:var(--surface,#0b1220)';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.textContent = '⛶'; btn.title = 'Full screen (Esc to leave)'; btn.setAttribute('aria-label', 'Full screen');
  btn.style.cssText = 'position:absolute;top:6px;right:6px;border:1px solid var(--line,#334155);background:rgba(15,23,42,.75);color:#fff;border-radius:6px;padding:2px 8px;cursor:pointer;font-size:16px';
  btn.onclick = () => document.fullscreenElement ? document.exitFullscreen() : box.requestFullscreen?.();
  const fit = () => {
    const full = document.fullscreenElement === box;
    width = full ? screen.width : home.width; height = full ? screen.height : home.height;
    canvas.width = width * dpr; canvas.height = height * dpr;
    canvas.style.maxWidth = full ? 'none' : `${home.width}px`; canvas.style.width = full ? '100vw' : '100%'; canvas.style.height = full ? '100vh' : 'auto';
    paint();
  };
  box.addEventListener('fullscreenchange', fit);
  box.append(canvas, btn);
  return box;
}
