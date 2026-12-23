// 3D armor model on a canvas (no dependencies). Draws the tank's real armor mesh from GameData
// (via /api/armor-model) with true plating thickness colors, penetration checking (including HE = 50 mm),
// hover tooltips, mouse-wheel zoom, and an animated incoming-shell tracer for the match Action Cam.
// The graphics card draws the model once per view; the tracer is drawn over that picture, so an animation never redraws it.

import { get } from './core.js';
import { renderer } from './gl3d.js';
import { facesOpen, sightFrom } from './armorsight.js';

const models = new Map();   // tank -> Promise of the prepared mesh, or null
const ZONES = ['Front', 'Right side', 'Rear', 'Left side'];
const PARTS = ['hull', 'turret', 'lower'];
const PART_LABEL = { hull: 'Hull', turret: 'Turret', lower: 'Tracks / lower' };
const SCALE = { Light: 0.88, Medium: 1, Heavy: 1.12 };
const OUT = { hit: '#f87171', deflect: '#fbbf24' };

// Fixed penetration overrides: High Explosive (HE) is 50 mm regardless of the tank's AP stat.
export const HE_PEN_MM = 50;
export function isHeShell(name) {
  return /\bhigh[\s_-]?explosive\b|^he$/i.test(String(name ?? '').trim());
}
export function shellPen(catalog, shooterCodeOrName, shellName = 'Standard') {
  if (!catalog?.tanks) return {};
  const entries = Object.entries(catalog.tanks);
  const found = catalog.tanks[shooterCodeOrName]
    ? [shooterCodeOrName, catalog.tanks[shooterCodeOrName]]
    : entries.find(([, t]) => (t.name ?? '').toLowerCase() === String(shooterCodeOrName ?? '').toLowerCase());
  const tankName = found?.[1]?.name ?? shooterCodeOrName ?? 'Shell';
  if (isHeShell(shellName)) {
    return { pen: HE_PEN_MM, penLabel: `${tankName} HE`, isHe: true };
  }
  const base = found?.[1]?.stats?.ShellPenetration;
  if (!base) return {};
  const shell = Object.values(catalog.ammo ?? {}).find(a => a.name === shellName || a.tag?.endsWith(`.${shellName}`));
  const mod = shell?.modifiers?.penetration ?? 1;
  return { pen: Math.round(base * mod), penLabel: `${tankName} ${shell?.name ?? shellName}`, isHe: false };
}

// Crisp armor plating color ramp (matches classic tank armor inspectors):
// 0 / spaced -> slate, thin -> cyan/teal, light -> green, medium -> yellow, heavy -> orange, max -> red, 255 -> violet.
export function plateRgb(th, maxT, absorb = 0) {
  if (th === 255) return [139, 92, 246];      // impervious / ricochet cap
  if (th <= 0) return [64, 76, 92];           // zero / non-armor
  if (absorb === 1) return [100, 116, 139];   // spaced / absorber layer
  const denom = Math.max(100, maxT || 120);
  const f = Math.max(0, Math.min(1, th / denom));
  // Stops: 0.0 cyan-blue, 0.22 teal, 0.42 green, 0.62 yellow, 0.82 orange, 1.0 red
  const stops = [
    [0.00, [56, 189, 248]],
    [0.22, [45, 212, 191]],
    [0.42, [74, 222, 128]],
    [0.62, [250, 204, 21]],
    [0.82, [249, 115, 22]],
    [1.00, [239, 68, 68]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (f <= stops[i][0]) {
      const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
      const u = (f - t0) / (t1 - t0);
      return [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u];
    }
  }
  return stops[stops.length - 1][1];
}

// How much armor a shell meets: a plate struck at a slant is thicker along the shell's path. `cos` is the cosine of the angle
// between the shell and the plate's normal. The game's own ricochet rules aren't in its data, so this is plain geometry.
export const effectiveMm = (th, cos) => th >= 255 || th <= 0 ? th : Math.round(th / Math.max(0.17, Math.abs(cos)));
export const penVerdict = (mm, pen) => mm >= 255 ? 'impervious' : mm >= pen * 1.12 ? 'holds' : mm >= pen * 0.88 ? 'marginal' : 'penetrates';

// Color a plate against an incoming shell's penetration (mm).
function penRgb(th, pen, absorb = 0) {
  if (th === 255) return [139, 92, 246];      // impervious
  if (th <= 0) return [64, 76, 92];
  if (absorb === 1) return [71, 85, 105];     // spaced armor
  if (th >= pen * 1.12) return [34, 197, 94]; // green: holds reliably
  if (th >= pen * 0.88) return [245, 158, 11];// amber: marginal (angle decides)
  return [239, 68, 68];                       // red: penetrates
}

// Generic box fallback (used only if a tank mesh fails to load).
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
const mix = (hex, a) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${v >> 16 & 255},${v >> 8 & 255},${v & 255},${a})`;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Turn the server's mesh into per-triangle data in this file's axes (X right, Y forward, Z up, metres).
// The barrel's outline, [[metres forward of its joint, radius], ...]: a collar, the tube, the muzzle and its dark end.
function gunShape({ length, r, muzzle }) {
  const L = length / 100, a = r / 100, b = muzzle / 100, collar = Math.min(0.5, L * 0.16), brake = Math.min(0.7, L * 0.14);
  return [[0, 0], [0, a * 1.55], [collar, a * 1.55], [collar + 0.05, a * 1.1], [L - brake, a], [L - brake + 0.02, b], [L, b], [L, b * 0.55], [L - 0.12, 0]];
}
// The parts that can be knocked out, in the order the server numbers them (armormodel.SPOTS).
export const SPOTS = [
  ['track', 'Track', [250, 204, 21]], ['turret', 'Turret', [96, 165, 250]], ['gun', 'Gun', [45, 212, 191]], ['engine', 'Engine', [249, 115, 22]],
  ['fire', 'Fire', [239, 68, 68]], ['ability', 'Ability module', [192, 132, 252]], ['bonus', 'Bonus spot', [244, 244, 245]],
];
function prepare(m) {
  const n = m.pos.length / 3, P = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    P[i * 3] = m.pos[i * 3 + 2] / 100;     // glTF z (right) -> X
    P[i * 3 + 1] = m.pos[i * 3] / 100;     // glTF x (fwd)   -> Y
    P[i * 3 + 2] = m.pos[i * 3 + 1] / 100; // glTF y (up)    -> Z
  }
  const T = m.thick.length, C = new Float32Array(T * 3), N = new Float32Array(T * 3), zone = new Int8Array(T);
  const absorb = m.absorb ?? new Array(T).fill(0);
  // Positions stay in the model's own frame (its origin is where the replay says the tank is); `mid` is the middle, for viewing it.
  let maxT = 1, r2 = 0; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < n * 3; i++) { lo[i % 3] = Math.min(lo[i % 3], P[i]); hi[i % 3] = Math.max(hi[i % 3], P[i]); }
  const mid = lo.map((v, k) => (v + hi[k]) / 2);
  for (let i = 0; i < n; i++) r2 = Math.max(r2, (P[i * 3] - mid[0]) ** 2 + (P[i * 3 + 1] - mid[1]) ** 2 + (P[i * 3 + 2] - mid[2]) ** 2);
  const groups = new Map();
  for (let t = 0; t < T; t++) {
    const a = m.tri[t * 3] * 3, b = m.tri[t * 3 + 1] * 3, c = m.tri[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) C[t * 3 + k] = (P[a + k] + P[b + k] + P[c + k]) / 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    // Server already verified triangle winding against GLB vertex normals.
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1; nx /= len; ny /= len; nz /= len;
    N[t * 3] = nx; N[t * 3 + 1] = ny; N[t * 3 + 2] = nz;
    const h = Math.hypot(nx, ny);
    const ang = h > 0.4 ? Math.atan2(nx, ny) : Math.atan2(C[t * 3] - mid[0], C[t * 3 + 1] - mid[1]);
    const d = Math.abs(ang * 180 / Math.PI);
    zone[t] = d <= 45 ? 0 : d >= 135 ? 2 : ang > 0 ? 1 : 3;   // Front, Right, Rear, Left
    const th = m.thick[t];
    if (th > 0 && th < 255) maxT = Math.max(maxT, th);
    const key = `${PARTS[m.part[t]]}|${ZONES[zone[t]]}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(t);
  }
  return { P, C, N, zone, T, tri: m.tri, thick: m.thick, part: m.part, absorb, spot: m.spot ?? null, maxT, R: Math.sqrt(r2), mid, lo, hi, pivot: m.pivot ? [m.pivot[0] / 100, m.pivot[2] / 100, m.pivot[1] / 100] : null,   // forward, right, up: the order the renderer's vertices have
    gun: m.gun ? { at: [m.gun.at[0] / 100, m.gun.at[2] / 100, m.gun.at[1] / 100], shape: gunShape(m.gun) } : null, groups, name: m.name, code: m.code };
}

export const loadArmorModel = tank => {
  if (!tank) return Promise.resolve(null);
  if (!models.has(tank)) {
    models.set(tank, get(`/api/armor-model?tank=${encodeURIComponent(tank)}`).then(m => m && m.pos ? prepare(m) : null).catch(() => null));
  }
  return models.get(tank);
};

// A tank with the shapes its ability gives it, Ikarus as a jet and Arbalest on its legs: { ...mesh, forms: [mesh, ...], formSeconds } from
// tank to deployed, or the plain mesh for any other tank or when they aren't there.
export const SHAPESHIFTERS = new Set(['Vtol', 'CanOpener']);
const formsOf = new Map();
export const loadForms = code => formsOf.get(code) ?? formsOf.set(code, Promise.all([loadArmorModel(code), get('/api/armor-model', { tank: code }), get('/api/armor-model', { tank: code, form: 'deployed' })])
  .then(([mesh, m, to]) => { if (mesh && to?.frames) { mesh.forms ??= to.frames.map((pos, k) => prepare({ ...m, pos, pivot: to.pivots[k], gun: m.gun && { ...m.gun, at: to.guns[k], length: to.guns[k][3] } })); mesh.formSeconds = to.seconds; } return mesh; }).catch(() => null)).get(code);

// Point-in-triangle hit test (screen coordinates) for hover inspection.
function inTri(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

// Where a shell first meets the tank: from far along `from` (a direction toward the shooter: right, forward, up) aimed at
// `aim`. Returns { t, at, cos } for the first plate of that part, or null when it would fly past.
export function firstPlate(M, from, aim, part = null) {
  const l = Math.hypot(...from) || 1, d = from.map(v => -v / l), o = aim.map((v, k) => v - d[k] * 60); let best = null, bestS = Infinity;
  for (let t = 0; t < M.T; t++) {
    if (part != null && M.part[t] !== part) continue;
    const a = M.tri[t * 3] * 3, b = M.tri[t * 3 + 1] * 3, c = M.tri[t * 3 + 2] * 3, P = M.P;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-9) continue;
    const s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]], u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det; if (u < 0 || u > 1) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det; if (v < 0 || u + v > 1) continue;
    const far = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
    if (far > 0 && far < bestS) { bestS = far; best = { t, at: o.map((x, k) => x + d[k] * far), cos: Math.abs(M.N[t * 3] * d[0] + M.N[t * 3 + 1] * d[1] + M.N[t * 3 + 2] * d[2]) }; }
  }
  return best;
}

/**
 * armorTank3d({ tank, cells, dots, mode, tankClass, width, height, label, hilite, numbers, pen, penLabel, yaw, pitch, zoom, tracer, interactive, compact })
 *  mode: 'plate' (true mm colors) | 'imp' | 'hit' | 'bounce' (shade plates by shell counts)
 *    'crit' (the parts that can be knocked out, each in its own colour)
 *  pen: optional shell penetration in mm (overrides plate shading to red/amber/green pen check)
 *  shotFrom: optional [right, forward, up] toward the shooter: with `pen`, plates are checked at the angle that shell meets them,
 *    plates it can't reach are grey, and the plate it struck is marked
 *  volley: several shells on this tank at once, [{ hilite, shotFrom, struckUp }, ...], drawn numbered; tracer is then { volley: [progress or null, ...] }
 *  tracer: optional { fromX, fromY, fromZ, outcome, progress } unit vector in local tank coords (X right, Y fwd, Z up)
 */
export function armorTank3d({
  tank = null, cells = [], dots = [], mode = 'plate', tankClass = 'Medium',
  width = 380, height = 300, label = 'tank', hilite = null, numbers = true,
  pen = null, penLabel = '', yaw = 145, pitch = 24, zoom = 1,
  shotFrom = null, struckUp = null, tracer = null, volley = null, compact = false, showLegend = true, allowFullscreen = true,
} = {}) {
  const canvas = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = width * dpr; canvas.height = height * dpr;
  canvas.style.cssText = `width:100%;max-width:${width}px;height:auto;aspect-ratio:${width}/${height};touch-action:none;cursor:grab;display:block`;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `3D armor model of ${label}. Drag to turn, scroll to zoom.`);
  canvas.tabIndex = 0;
  const g = canvas.getContext('2d');
  const view = { yaw, pitch, zoom };
  const val = c => !c ? 0 : mode === 'hit' ? c.hits : mode === 'bounce' ? c.bounces : mode === 'imp' ? c.hits + c.bounces : 0;
  const cell = new Map(cells.map(c => [`${c.part}|${c.zone}`, c]));
  const top = Math.max(1, ...cells.map(val));
  const dotsBy = new Map();
  for (const d of dots) { const k = `${d.part}|${d.zone}`; (dotsBy.get(k) ?? dotsBy.set(k, []).get(k)).push(d); }
  const fallbackModel = boxes(tankClass);
  const accent = { imp: css('--accent', '#60a5fa'), hit: css('--enemy', '#f87171'), bounce: css('--ally', '#4ade80') }[mode] ?? '#60a5fa';
  const ink = css('--ink', '#e5e7eb'), line = css('--line', '#334155');
  const plateMode = mode === 'plate' || mode === 'crit', critMode = mode === 'crit';

  let hoverTri = -1, mesh = null;

  const hoverTip = document.createElement('div');
  hoverTip.className = 'armor-hover-tip';
  hoverTip.hidden = true;

  function drawFallback() {
    const W = canvas.width, H = canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); g.scale(dpr, dpr);
    const yr = view.yaw * Math.PI / 180, pr = view.pitch * Math.PI / 180;
    const cy = Math.cos(yr), sy = Math.sin(yr), cp = Math.cos(pr), sp = Math.sin(pr);
    const rot = (x, y, z) => {
      const x1 = x * cy - y * sy, y1 = x * sy + y * cy;
      return [x1, z * cp + y1 * sp, -(y1 * cp - z * sp)];
    };
    const px = 44 * view.zoom * (width / 380), ox = width / 2, oy = height * 0.6;
    const faces = [];
    fallbackModel.forEach(([part, x0, x1, y0, y1, z0, z1], bi) => {
      FACES.forEach(([zone, n, idx], fi) => {
        const nr = rot(n[0], n[1], n[2]);
        if (nr[2] <= 0.02) return;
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
      g.fillStyle = `rgb(${Math.round(sh * 0.3)},${Math.round(sh * 0.38)},${Math.round(sh * 0.46)})`;
      g.fill();
      if (v || lit) { g.fillStyle = mix(accent, lit ? 0.75 : (0.2 + 0.65 * v / top) * (c.hits + c.bounces < 5 ? 0.7 : 1)); g.fill(); }
      g.strokeStyle = lit ? '#fff' : line; g.lineWidth = lit ? 2 : 1; g.stroke();
    }
    if (!compact) {
      g.fillStyle = ink; g.globalAlpha = 0.65; g.font = '600 10px system-ui, sans-serif'; g.textAlign = 'left';
      g.fillText(`Loading ${label} armor model…`, 8, height - 8); g.globalAlpha = 1;
    }
  }

  // The plate the shell struck: aimed at the height it hit when the replay has it, else the middle of that part.
  let struck = null, all = [];
  const findStruck = () => {
    all = mesh && volley ? volley.map(v => ({ ...v, struck: strike(v.hilite, v.shotFrom, v.struckUp) })) : [];
    struck = volley ? null : strike(hilite, shotFrom, struckUp);
  };
  const strike = (hilite, shotFrom, struckUp) => {
    let struck = null; const M = mesh; if (!M || !hilite) return null;
    const part = PARTS.indexOf(hilite.part), ids = M.groups.get(`${hilite.part}|${hilite.zone}`) ?? [];
    const mean = k => ids.reduce((a, t) => a + M.C[t * 3 + k], 0) / ids.length;
    if (shotFrom) {
      const up = struckUp != null ? clamp(struckUp, M.lo[2] + 0.2, M.hi[2] - 0.15) : ids.length ? mean(2) : M.mid[2];
      const aims = [[M.mid[0], M.mid[1], up], ids.length ? [mean(0), mean(1), mean(2)] : null, [M.mid[0], M.mid[1], M.mid[2]]].filter(Boolean);
      for (const p of [part, null]) for (const aim of aims) { struck ??= firstPlate(M, shotFrom, aim, p); }
    }
    if (!struck && ids.length) { const t = ids.reduce((a, q) => M.C[q * 3] ** 2 + M.C[q * 3 + 1] ** 2 > M.C[a * 3] ** 2 + M.C[a * 3 + 1] ** 2 ? q : a, ids[0]); struck = { t, at: [M.C[t * 3], M.C[t * 3 + 1], M.C[t * 3 + 2]], cos: 1 }; }
    if (struck && shotFrom) struck.outer = firstPlate(M, shotFrom, struck.at);   // a skirt or track in front of the plate is where the shell is seen to land
    return struck;
  };
  const activePen = () => pen != null && pen > 0;
  // What a shell from `shotFrom` meets on this plate: { mm, reach }. Without a direction, the plate's own thickness.
  const meets = t => {
    const th = mesh.thick[t]; if (!shotFrom) return { mm: th, reach: true };
    const l = Math.hypot(...shotFrom) || 1, cos = (mesh.N[t * 3] * shotFrom[0] + mesh.N[t * 3 + 1] * shotFrom[1] + mesh.N[t * 3 + 2] * shotFrom[2]) / l;
    return { mm: effectiveMm(th, cos), reach: cos > 0.02 };
  };
  // Every plate's colour for this mode, worked out once per model: thickness, the pen check, or the shell-count tint.
  let colors = null;
  const plateColors = () => {
    if (colors) return colors;
    const M = mesh, out = new Uint8Array(M.T * 4), tint = /^#([0-9a-f]{6})$/i.exec(accent), ac = tint ? [16, 8, 0].map(q => parseInt(tint[1], 16) >> q & 255) : [96, 165, 250];
    for (let t = 0; t < M.T; t++) {
      const th = M.thick[t], ab = M.absorb[t] ?? 0; let c;
      if (critMode) { const s = M.spot?.[t]; c = s ? SPOTS[s - 1][2] : [58, 68, 84]; }
      else if (activePen()) { const m = meets(t); c = m.reach ? penRgb(m.mm, pen, ab) : [82, 94, 110]; } else c = plateRgb(th, M.maxT, ab);
      const cl = cell.get(`${PARTS[M.part[t]]}|${ZONES[M.zone[t]]}`), v = val(cl);
      if (!plateMode && !activePen() && v) { const a = (0.28 + 0.58 * v / top) * (cl.hits + cl.bounces < 5 ? 0.72 : 1); c = c.map((x, k) => x + (ac[k] - x) * a); }
      out.set([c[0], c[1], c[2], 255], t * 4);
    }
    return colors = out;
  };
  // Impact dots: fixed spots spread over the plates of their zone, so they stay put while the model turns.
  let dotSpots = null;
  const spotsOf = () => {
    if (dotSpots) return dotSpots;
    const M = mesh; dotSpots = [];
    for (const [k, ds] of dotsBy) {
      const ids = M.groups.get(k); if (!ids) continue;
      const area = t => { const a = M.tri[t * 3] * 3, b = M.tri[t * 3 + 1] * 3, c = M.tri[t * 3 + 2] * 3, P = M.P, u = [0, 1, 2].map(q => P[b + q] - P[a + q]), v = [0, 1, 2].map(q => P[c + q] - P[a + q]); return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]); };
      const want = Math.max(6, Math.ceil(ids.length / 3)), big = ids.map(t => [t, area(t)]).sort((a, b) => b[1] - a[1]).slice(0, want * 2), open = big.filter(([t]) => facesOpen(M, t)).slice(0, want), pool = open.length ? open : big;   // the big outer plates, not bolts or inner faces
      ds.slice(0, 60).forEach((d, i) => {
        const t = pool[Math.floor((i * 0.6180339887 + hash(ids.length)) % 1 * pool.length)][0], a = M.tri[t * 3] * 3, b = M.tri[t * 3 + 1] * 3, c = M.tri[t * 3 + 2] * 3, u = 0.2 + 0.55 * hash(i * 3 + t), w = (1 - u) * (0.2 + 0.6 * hash(i + t * 5));
        dotSpots.push({ t, col: OUT[d.outcome] ?? '#fff', p: [0, 1, 2].map(q => M.P[a + q] + (M.P[b + q] - M.P[a + q]) * u + (M.P[c + q] - M.P[a + q]) * w) });
      });
    }
    return dotSpots;
  };

  const picture = document.createElement('canvas'), pg = picture.getContext('2d');   // the model as last drawn; the tracer goes over it
  let pictureKey = '', projected = null, sight = null;
  const projection = () => {
    const yr = view.yaw * Math.PI / 180, pr = view.pitch * Math.PI / 180, cy = Math.cos(yr), sy = Math.sin(yr), cp = Math.cos(pr), sp = Math.sin(pr);
    const px = Math.min(width, height) * (compact ? 0.56 : 0.47) / mesh.R * view.zoom, m = mesh.mid;
    const right = [cy, -sy, 0], up = [sy * sp, cy * sp, cp], eye = [-sy * cp, -cy * cp, sp];   // on (right, forward, up)
    const dot3 = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z, ox = width / 2 - dot3(right, ...m) * px, oy = height * (compact ? 0.52 : 0.50) + dot3(up, ...m) * px;
    return { px, ox, oy, right, up, eye, at: (x, y, z) => [ox + dot3(right, x, y, z) * px, oy - dot3(up, x, y, z) * px], face: t => dot3(eye, mesh.N[t * 3], mesh.N[t * 3 + 1], mesh.N[t * 3 + 2]), depth: (x, y, z) => dot3(eye, x, y, z) };
  };
  // Screen place of every corner and the plates back to front: for the pointer, and for the painter used without WebGL.
  const project = () => {
    if (projected?.key === pictureKey) return projected;
    const M = mesh, V = projection(), n = M.P.length / 3, SX = new Float32Array(n), SY = new Float32Array(n), SD = new Float32Array(n), order = new Uint32Array(M.T), depth = new Float32Array(M.T);
    for (let i = 0; i < n; i++) { const x = M.P[i * 3], y = M.P[i * 3 + 1], z = M.P[i * 3 + 2]; [SX[i], SY[i]] = V.at(x, y, z); SD[i] = V.depth(x, y, z); }
    for (let t = 0; t < M.T; t++) { order[t] = t; depth[t] = (SD[M.tri[t * 3]] + SD[M.tri[t * 3 + 1]] + SD[M.tri[t * 3 + 2]]) / 3; }
    order.sort((a, b) => depth[a] - depth[b]);
    return projected = { key: pictureKey, SX, SY, SD, order };
  };
  const clear = (hit, shotFrom) => hit.at.map((v, k) => v + (shotFrom ? shotFrom[k] / (Math.hypot(...shotFrom) || 1) : mesh.N[hit.t * 3 + k]) * 0.03);   // just off the plate, on the side the shell came from
  // What this side of the tank shows: worked out when the view changes, not for every step of an animation.
  const inSight = V => {
    if (sight?.key === pictureKey) return sight;
    const seen = sightFrom(mesh, V), spots = spotsOf().map(d => V.face(d.t) >= 0.05 && seen(d.p));
    const side = (h, from) => from && from.reduce((q, v, k) => q + v * mesh.N[h.t * 3 + k], 0) < 0 ? -1 : 1, shows = (h, from) => V.face(h.t) * side(h, from) > 0 && seen(clear(h, from));   // the face the shell met must be turned this way too
    const visible = (h, from) => !h ? null : shows(h, from) ? h.at : h.outer && shows(h.outer, from) ? h.outer.at : null;
    const badges = numbers && !plateMode ? [...cell].map(([k, cl]) => {   // a count sits in the middle of the plates of its zone that can be seen
      const ids = mesh.groups.get(k); if (!val(cl) || !ids) return null;
      let x = 0, y = 0, shown = 0; for (const t of ids) { const c = [0, 1, 2].map(q => mesh.C[t * 3 + q]); if (V.face(t) < 0.12 || !seen(c)) continue; const at = V.at(...c); x += at[0]; y += at[1]; shown++; }
      return shown >= ids.length * 0.15 ? { cl, x: x / shown, y: y / shown } : null;
    }).filter(Boolean) : [];
    return sight = { key: pictureKey, seen, spots, away: spots.filter(v => !v).length, badges, struck: visible(struck, shotFrom), all: all.map(v => visible(v.struck, v.shotFrom)) };
  };
  const swap = v => [v[1], v[0], v[2]];   // (right, forward, up) -> the renderer's (forward, right, up)
  function drawPicture() {
    const key = `${view.yaw.toFixed(2)}|${view.pitch.toFixed(2)}|${view.zoom.toFixed(3)}|${width}x${height}`;
    if (key === pictureKey) return;
    pictureKey = key; const M = mesh, V = projection(), col = plateColors(), gl = renderer('armor');
    picture.width = canvas.width; picture.height = canvas.height;
    if (gl) {
      gl.begin({ w: width, h: height, ratio: dpr, rows: [swap(V.right), swap(V.up), swap(V.eye)], scale: V.px, ox: V.ox, oy: V.oy, reach: M.R * 6 });
      gl.tank({ mesh: M, colors: col, light: swap([0, 1, 2].map(k => -0.25 * V.right[k] + 0.48 * V.up[k])), shade: [0.5, 0.58, 0.52, 1],
        gun: M.gun ? { ...M.gun, color: [0.36, 0.4, 0.44] } : null });   // no armor value of its own, so plain steel
      pg.drawImage(gl.canvas, 0, 0); return;
    }
    const { SX, SY, order } = project(); pg.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const t of order) {
      const a = M.tri[t * 3], b = M.tri[t * 3 + 1], c = M.tri[t * 3 + 2], face = Math.abs(V.face(t)), up = M.N[t * 3] * V.up[0] + M.N[t * 3 + 1] * V.up[1] + M.N[t * 3 + 2] * V.up[2], l = clamp(0.5 + 0.58 * (up * 0.48 + face * 0.52), 0.42, 1);
      pg.fillStyle = pg.strokeStyle = `rgb(${col[t * 4] * l | 0},${col[t * 4 + 1] * l | 0},${col[t * 4 + 2] * l | 0})`; pg.lineWidth = 0.55;
      pg.beginPath(); pg.moveTo(SX[a], SY[a]); pg.lineTo(SX[b], SY[b]); pg.lineTo(SX[c], SY[c]); pg.closePath(); pg.fill(); pg.stroke();
    }
  }

  function drawMesh() {
    const M = mesh; drawPicture(); const V = projection(), pencheck = activePen(), S = inSight(V);
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); g.drawImage(picture, 0, 0); g.scale(dpr, dpr);
    if (hoverTri >= 0) {   // the plate under the pointer
      const at = [0, 1, 2].map(k => { const v = M.tri[hoverTri * 3 + k] * 3; return V.at(M.P[v], M.P[v + 1], M.P[v + 2]); });
      g.beginPath(); at.forEach((p, k) => k ? g.lineTo(...p) : g.moveTo(...p)); g.closePath(); g.fillStyle = 'rgba(255,255,255,0.3)'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.stroke();
    }
    for (const [i, d] of spotsOf().entries()) {
      if (!S.spots[i]) continue;   // on another side, or behind another part of the tank
      const [x, y] = V.at(...d.p); g.beginPath(); g.arc(x, y, compact ? 3.1 : 4.1, 0, 6.3); g.fillStyle = d.col; g.fill(); g.strokeStyle = 'rgba(0,0,0,.85)'; g.lineWidth = 1.15; g.stroke();
    }

    // The struck plate: a ring and a dot on the spot, so the armor's own colours stay readable all around it.
    const drawHit = (struck, seenAt, hilite, shotFrom, tracer) => {
      const [hitX, hitY] = V.at(...(seenAt ?? struck.at)), p = tracer ? clamp(tracer.progress ?? 1, 0, 1) : 1, out = tracer?.outcome ?? hilite.outcome, hitCol = out === 'deflect' ? '#fbbf24' : '#f87171';
      g.save(); g.lineCap = 'round';
      if (tracer || shotFrom) {
        const f = shotFrom ?? [tracer.fromX ?? 0, tracer.fromY ?? 1, tracer.fromZ ?? 0.2], l = Math.hypot(...f) || 1, [sx, sy] = V.at(...struck.at.map((v, k) => v + f[k] / l * M.R * 2.1)), mixP = u => [sx + (hitX - sx) * u, sy + (hitY - sy) * u];
        const free = u => S.seen(struck.at.map((v, k) => v + f[k] / l * M.R * 2.1 * (1 - u) + f[k] / l * 0.03));   // the tank hides the part of the path behind it
        const along = (a, b, col, w) => { for (let n = 0, m = Math.max(1, Math.ceil((b - a) * 28)); n < m; n++) { const u = a + (b - a) * n / m, v = a + (b - a) * (n + 1) / m; if (free((u + v) / 2)) path(mixP(u), mixP(v), col, w); } };
        const path = (a, b, col, w) => { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); };
        g.globalAlpha = 0.65; along(0, 1, hitCol, 1.6); g.setLineDash([]); g.globalAlpha = 1;
        if (tracer) { along(Math.max(0, p - 0.35), p, hitCol, 4); along(Math.max(0, p - 0.35), p, '#fff', 1.8); }
      }
      if (p >= 0.85 && seenAt) {
        const q = (p - 0.85) / 0.15, rad = compact ? 8 : 11;
        g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.7)'; g.beginPath(); g.arc(hitX, hitY, rad, 0, 6.3); g.stroke();
        g.lineWidth = 2.2; g.strokeStyle = hitCol; g.stroke(); g.globalAlpha = 0.7 * (1 - q * 0.6); g.beginPath(); g.arc(hitX, hitY, rad + q * 8, 0, 6.3); g.stroke(); g.globalAlpha = 1;
        g.beginPath(); g.arc(hitX, hitY, 3, 0, 6.3); g.fillStyle = hitCol; g.fill(); g.strokeStyle = 'rgba(0,0,0,.85)'; g.lineWidth = 1; g.stroke();
        if (out === 'deflect') { g.strokeStyle = '#fbbf24'; g.lineWidth = 2.2; g.beginPath(); g.moveTo(hitX - 9, hitY - 11); g.lineTo(hitX, hitY); g.lineTo(hitX + 10, hitY - 9); g.stroke(); }
      }
      g.restore(); return [hitX, hitY, hitCol, p];
    };
    if (struck) drawHit(struck, S.struck, hilite, shotFrom, tracer);
    const tags = [];
    all.forEach((v, n) => {
      const p = tracer?.volley ? tracer.volley[n] : 1; if (p == null || !v.struck) return;
      const [x, y, col, at] = drawHit(v.struck, S.all[n], v.hilite, v.shotFrom, { progress: p }); if (at >= 0.85) tags.push({ n, x, y, col });
    });
    const put = [], size = compact ? 8 : 10;   // each shell's number beside where it struck, never on another number
    for (const q of tags) {
      let at = null; for (let k = 0; k < 24 && !at; k++) { const a = -0.9 + q.n * 1.3 + k * 0.8, d = size * (2.1 + Math.floor(k / 8) * 1.8), x = clamp(q.x + Math.cos(a) * d, size + 1, width - size - 1), y = clamp(q.y + Math.sin(a) * d, size + 1, height - size - 1); if (put.every(o => Math.hypot(o[0] - x, o[1] - y) > size * 2.1)) at = [x, y]; }
      if (!at) continue; put.push(at); g.strokeStyle = q.col; g.lineWidth = 1.4; g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(...at); g.stroke();
      g.beginPath(); g.arc(...at, size, 0, 6.3); g.fillStyle = q.col; g.fill(); g.strokeStyle = 'rgba(0,0,0,.8)'; g.lineWidth = 1.3; g.stroke();
      g.fillStyle = '#0b1114'; g.font = `800 ${size * 1.4}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(q.n + 1), at[0], at[1] + 0.5); g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    }

    // Zone count badges (only when numbers enabled & not in pure plate mode).
    for (const { cl, x, y } of S.badges) {
      g.fillStyle = '#fff'; g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.8)';
      const text = String(val(cl)); g.strokeText(text, x, y); g.fillText(text, x, y); g.textBaseline = 'alphabetic';
    }
    const away = struck && !S.struck ? 'This hit is on the other side' : S.away ? `${S.away} more on the sides you can't see` : '';
    if (away) { g.fillStyle = ink; g.globalAlpha = 0.8; g.font = '600 11px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillText(away, 8, 16); g.globalAlpha = 1; }
    if (compact) return;
    g.fillStyle = ink; g.globalAlpha = 0.72; g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(`${M.name ?? label} · ${M.maxT} mm max · drag to turn, scroll to zoom`, 8, height - 8); g.globalAlpha = 1;
    if (!showLegend) return;
    // Legend bar matching the active shading mode.
    const barW = 128, bx = width - barW - 10, by = height - 20; g.font = '600 10px system-ui, sans-serif';
    if (pencheck) {
      [['rgb(239,68,68)', 0, 0.34], ['rgb(245,158,11)', 0.34, 0.32], ['rgb(34,197,94)', 0.66, 0.34]].forEach(([c, a, w]) => { g.fillStyle = c; g.fillRect(bx + barW * a, by, barW * w, 7); });
      g.fillStyle = ink; g.globalAlpha = 0.85; g.textAlign = 'left'; g.fillText(`Pen <${Math.round(pen * 0.88)}`, bx, by - 4);
      g.textAlign = 'right'; g.fillText(`Holds ≥${Math.round(pen * 1.12)} mm`, bx + barW, by - 4);
      g.textAlign = 'left'; g.fillText(`vs ${penLabel} (${pen} mm pen)${shotFrom ? ', at the angle it came in' : ', hit straight on'}`, 8, height - 22); g.globalAlpha = 1;
    } else {
      const lg = g.createLinearGradient(bx, 0, bx + barW, 0); for (const f of [0, 0.22, 0.42, 0.62, 0.82, 1]) lg.addColorStop(f, `rgb(${plateRgb(f * 100 || 0.01, 100).map(Math.round)})`);
      g.fillStyle = lg; g.fillRect(bx, by, barW, 7); g.fillStyle = ink; g.globalAlpha = 0.78;
      g.textAlign = 'left'; g.fillText('0 mm', bx, by - 4); g.textAlign = 'right'; g.fillText(`${Math.max(100, M.maxT)} mm`, bx + barW, by - 4); g.textAlign = 'left'; g.globalAlpha = 1;
    }
  }

  let drag = null, queued = false;
  const paint = () => mesh ? drawMesh() : drawFallback();
  const redraw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; paint(); }); };

  canvas.addEventListener('pointerdown', e => {
    drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch, moved: false };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    hoverTip.hidden = true;
  });
  canvas.addEventListener('pointermove', e => {
    if (drag) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 2) drag.moved = true;
      view.yaw = drag.yaw + (e.clientX - drag.x) * 0.6;
      view.pitch = clamp(drag.pitch + (e.clientY - drag.y) * 0.45, -15, 85);
      redraw();
      return;
    }
    // Hover inspection: find topmost triangle under cursor.
    if (!mesh) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (width / rect.width);
    const my = (e.clientY - rect.top) * (height / rect.height);
    const { SX, SY, order } = project();
    let found = -1;
    for (let q = order.length - 1; q >= 0; q--) {
      const t = order[q], a = mesh.tri[t * 3], b = mesh.tri[t * 3 + 1], c = mesh.tri[t * 3 + 2];
      if (inTri(mx, my, SX[a], SY[a], SX[b], SY[b], SX[c], SY[c])) { found = t; break; }
    }
    if (found !== hoverTri) { hoverTri = found; redraw(); }
    if (found >= 0) {
      const th = mesh.thick[found], ab = mesh.absorb[found] ?? 0;
      const partName = PART_LABEL[PARTS[mesh.part[found]]] ?? 'Hull';
      const zName = ZONES[mesh.zone[found]] ?? '';
      let verdict = '';
      if (pen != null && pen > 0 && th > 0) {
        const m = meets(found); verdict = !m.reach ? ' · faces away from this shot' : `${shotFrom && m.mm !== th ? ` → ${m.mm} mm at this angle` : ''} · ${penVerdict(m.mm, pen).toUpperCase()}`;
      }
      const part = mesh.spot?.[found] ? ` · ${SPOTS[mesh.spot[found] - 1][1]}` : '';
      const thText = th === 255 ? 'Impervious' : th === 0 ? 'No armor' : `${th} mm${ab === 1 ? ' (spaced)' : ab === 2 ? ' (module)' : ''}`;
      hoverTip.textContent = `${partName} · ${zName} — ${thText}${part}${verdict}`;
      hoverTip.style.left = `${Math.min(width - 14, Math.max(6, mx + 12))}px`;
      hoverTip.style.top = `${Math.max(6, my - 24)}px`;
      hoverTip.hidden = false;
    } else {
      hoverTip.hidden = true;
    }
  });
  const end = () => { drag = null; canvas.style.cursor = 'grab'; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => { hoverTri = -1; hoverTip.hidden = true; redraw(); });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    view.zoom = clamp(view.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), 0.7, 3.0);
    redraw();
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { view.yaw = yaw; view.pitch = pitch; view.zoom = zoom; redraw(); });
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -6], ArrowDown: [0, 6] }[e.key];
    if (k) { view.yaw += k[0]; view.pitch = clamp(view.pitch + k[1], -15, 85); redraw(); e.preventDefault(); }
  });

  const ready = loadArmorModel(tank).then(m => { if (m) { mesh = m; findStruck(); } paint(); return struckInfo(); });
  // What the shell met: { th, mm, angle, verdict } for the struck plate, or null.
  const struckInfo = () => { if (!struck || !mesh || !shotFrom) return null; const th = mesh.thick[struck.t], mm = effectiveMm(th, struck.cos); return { th, mm, angle: Math.round(Math.acos(clamp(struck.cos, 0, 1)) * 180 / Math.PI), verdict: activePen() && th > 0 ? penVerdict(mm, pen) : null }; };

  const box = document.createElement('div'), home = { width, height };
  box.className = 'armor3d-box';
  box.style.cssText = 'position:relative;display:inline-block;max-width:100%;background:var(--surface,#0b1220);border-radius:10px;overflow:hidden';
  box.append(canvas, hoverTip);
  if (allowFullscreen) {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.textContent = '⛶'; btn.title = 'Full screen (Esc to leave)'; btn.setAttribute('aria-label', 'Full screen');
    btn.className = 'armor3d-fs';
    btn.onclick = () => document.fullscreenElement ? document.exitFullscreen() : box.requestFullscreen?.();
    const fit = () => {
      const full = document.fullscreenElement === box;
      width = full ? screen.width : home.width; height = full ? screen.height : home.height;
      canvas.width = width * dpr; canvas.height = height * dpr;
      canvas.style.maxWidth = full ? 'none' : `${home.width}px`;
      canvas.style.width = full ? '100vw' : '100%';
      canvas.style.height = full ? '100vh' : 'auto';
      pictureKey = ''; paint();
    };
    box.addEventListener('fullscreenchange', fit);
    box.append(btn);
  }
  box.ready = ready; box.canvas = canvas; box.paint = paint;   // for the clip export, which draws this model into a video frame
  box.setTracer = (next, now = false) => { tracer = next; if (now) paint(); else redraw(); };
  box.setView = (y, p) => { view.yaw = y; view.pitch = clamp(p, -15, 85); redraw(); };
  return box;
}
