// 3D armor model on a canvas (no dependencies). Draws the tank's real armor mesh from GameData
// (via /api/armor-model) with true plating thickness colors, penetration checking (including HE = 50 mm),
// hover tooltips, mouse-wheel zoom, and an animated incoming-shell tracer for the match Action Cam.

import { get } from './core.js';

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
function prepare(m) {
  const n = m.pos.length / 3, P = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    P[i * 3] = m.pos[i * 3 + 2] / 100;     // glTF z (right) -> X
    P[i * 3 + 1] = m.pos[i * 3] / 100;     // glTF x (fwd)   -> Y
    P[i * 3 + 2] = m.pos[i * 3 + 1] / 100; // glTF y (up)    -> Z
  }
  const T = m.thick.length, C = new Float32Array(T * 3), N = new Float32Array(T * 3), zone = new Int8Array(T);
  const absorb = m.absorb ?? new Array(T).fill(0);
  let maxT = 1, r2 = 0, cx = 0, cy = 0, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < n; i++) {
    cx += P[i * 3]; cy += P[i * 3 + 1];
    minZ = Math.min(minZ, P[i * 3 + 2]); maxZ = Math.max(maxZ, P[i * 3 + 2]);
  }
  cx /= n; cy /= n; const cz = (minZ + maxZ) / 2;
  for (let i = 0; i < n; i++) {
    P[i * 3] -= cx; P[i * 3 + 1] -= cy; P[i * 3 + 2] -= cz;
    r2 = Math.max(r2, P[i * 3] ** 2 + P[i * 3 + 1] ** 2 + P[i * 3 + 2] ** 2);
  }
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
    const ang = h > 0.4 ? Math.atan2(nx, ny) : Math.atan2(C[t * 3], C[t * 3 + 1]);
    const d = Math.abs(ang * 180 / Math.PI);
    zone[t] = d <= 45 ? 0 : d >= 135 ? 2 : ang > 0 ? 1 : 3;   // Front, Right, Rear, Left
    const th = m.thick[t];
    if (th > 0 && th < 255) maxT = Math.max(maxT, th);
    const key = `${PARTS[m.part[t]]}|${ZONES[zone[t]]}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(t);
  }
  return { P, C, N, zone, T, tri: m.tri, thick: m.thick, part: m.part, absorb, maxT, R: Math.sqrt(r2), groups, name: m.name, code: m.code };
}

export const loadArmorModel = tank => {
  if (!tank) return Promise.resolve(null);
  if (!models.has(tank)) {
    models.set(tank, get(`/api/armor-model?tank=${encodeURIComponent(tank)}`).then(m => m && m.pos ? prepare(m) : null).catch(() => null));
  }
  return models.get(tank);
};

// Point-in-triangle hit test (screen coordinates) for hover inspection.
function inTri(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/**
 * armorTank3d({ tank, cells, dots, mode, tankClass, width, height, label, hilite, numbers, pen, penLabel, yaw, pitch, zoom, tracer, interactive, compact })
 *  mode: 'plate' (true mm colors) | 'imp' | 'hit' | 'bounce' (shade plates by shell counts)
 *  pen: optional shell penetration in mm (overrides plate shading to red/amber/green pen check)
 *  tracer: optional { fromX, fromY, fromZ, outcome, progress } unit vector in local tank coords (X right, Y fwd, Z up)
 */
export function armorTank3d({
  tank = null, cells = [], dots = [], mode = 'plate', tankClass = 'Medium',
  width = 380, height = 300, label = 'tank', hilite = null, numbers = true,
  pen = null, penLabel = '', yaw = 145, pitch = 24, zoom = 1,
  tracer = null, compact = false, showLegend = true, allowFullscreen = true,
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
  const plateMode = mode === 'plate';

  // Last projected triangle geometry for hover tooltips.
  let lastProj = null, hoverTri = -1, mesh = null;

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

  function drawMesh() {
    const M = mesh, W = canvas.width, H = canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); g.scale(dpr, dpr);
    const yr = view.yaw * Math.PI / 180, pr = view.pitch * Math.PI / 180;
    const cy = Math.cos(yr), sy = Math.sin(yr), cp = Math.cos(pr), sp = Math.sin(pr);
    const fitScale = Math.min(width, height) * (compact ? 0.56 : 0.47) / M.R;
    const px = fitScale * view.zoom, ox = width / 2, oy = height * (compact ? 0.52 : 0.50);
    const n = M.P.length / 3, SX = new Float32Array(n), SY = new Float32Array(n), SD = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = M.P[i * 3], y = M.P[i * 3 + 1], z = M.P[i * 3 + 2];
      const x1 = x * cy - y * sy, y1 = x * sy + y * cy;
      SX[i] = ox + x1 * px;
      SY[i] = oy - (z * cp + y1 * sp) * px;
      SD[i] = -(y1 * cp - z * sp);
    }
    const order = new Uint32Array(M.T), depth = new Float32Array(M.T);
    for (let t = 0; t < M.T; t++) {
      order[t] = t;
      depth[t] = (SD[M.tri[t * 3]] + SD[M.tri[t * 3 + 1]] + SD[M.tri[t * 3 + 2]]) / 3;
    }
    order.sort((a, b) => depth[a] - depth[b]);
    lastProj = { SX, SY, order };

    const dotAt = new Map();
    for (const [k, ds] of dotsBy) {
      const ids = M.groups.get(k); if (!ids) continue;
      // Prefer triangles facing the viewer so impact dots sit visibly on the outside surface instead of behind the hull.
      const frontIds = ids.filter(ti => {
        const nx = M.N[ti * 3], ny = M.N[ti * 3 + 1], nz = M.N[ti * 3 + 2];
        const wy = nx * sy + ny * cy;
        return -(wy * cp - nz * sp) > 0.08;
      });
      const pool = frontIds.length ? frontIds : ids;
      ds.slice(0, 60).forEach((d, i) => {
        // Spread dots across distinct triangles in the zone using golden-ratio stepping so clusters don't stack on top of each other.
        const idx = Math.floor(((i * 0.6180339887 + hash(pool.length + ids.length)) % 1) * pool.length);
        const t = pool[idx];
        (dotAt.get(t) ?? dotAt.set(t, []).get(t)).push([d, i]);
      });
    }

    const activePen = pen != null && pen > 0;
    const hiliteKey = hilite ? `${hilite.part}|${hilite.zone}` : null;
    let hiliteSumX = 0, hiliteSumY = 0, hiliteCnt = 0;
    const dotsOverlay = [];

    for (let q = 0; q < M.T; q++) {
      const t = order[q], a = M.tri[t * 3], b = M.tri[t * 3 + 1], c = M.tri[t * 3 + 2];
      const nx = M.N[t * 3], ny = M.N[t * 3 + 1], nz = M.N[t * 3 + 2];
      // Transform normal to view space for directional + ambient shading.
      const wx = nx * cy - ny * sy, wy = nx * sy + ny * cy;
      const vnY = nz * cp + wy * sp;
      const vnZ = -(wy * cp - nz * sp);
      // Double-sided diffuse light so thin skirts/shields don't go pure black.
      const faceDot = Math.abs(vnZ);
      const light = 0.42 + 0.58 * clamp(wx * -0.25 + vnY * 0.48 + faceDot * 0.52 + 0.14, 0, 1);

      const th = M.thick[t], ab = M.absorb[t] ?? 0;
      const key = `${PARTS[M.part[t]]}|${ZONES[M.zone[t]]}`, cl = cell.get(key), v = val(cl);
      const isLit = hiliteKey && key === hiliteKey;
      const isHover = t === hoverTri;

      let rgb = activePen ? penRgb(th, pen, ab) : plateRgb(th, M.maxT, ab);
      let r = rgb[0] * light, gr = rgb[1] * light, bl = rgb[2] * light;

      g.beginPath();
      g.moveTo(SX[a], SY[a]); g.lineTo(SX[b], SY[b]); g.lineTo(SX[c], SY[c]);
      g.closePath();
      g.fillStyle = `rgb(${r | 0},${gr | 0},${bl | 0})`;
      g.fill();

      // Only tint over plate colors when explicitly in impact/pen/bounce heatmap mode (NOT in plate or pen-check mode!).
      if (!plateMode && !activePen && v) {
        g.fillStyle = mix(accent, (0.28 + 0.58 * v / top) * ((cl.hits + cl.bounces) < 5 ? 0.72 : 1));
        g.fill();
      }
      // Subtle highlight on the struck zone so the underlying armor thickness color stays legible!
      if (isLit) {
        g.fillStyle = 'rgba(255,255,255,0.22)';
        g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.72)';
        g.lineWidth = 0.9;
        g.stroke();
        if (vnZ > -0.05) {
          hiliteSumX += (SX[a] + SX[b] + SX[c]) / 3;
          hiliteSumY += (SY[a] + SY[b] + SY[c]) / 3;
          hiliteCnt++;
        }
      } else if (isHover) {
        g.fillStyle = 'rgba(255,255,255,0.35)';
        g.fill();
        g.strokeStyle = '#fff';
        g.lineWidth = 1.2;
        g.stroke();
      } else {
        g.strokeStyle = g.fillStyle;
        g.lineWidth = 0.55;
        g.stroke();
      }

      const ds = dotAt.get(t);
      if (ds) for (const [d, i] of ds) {
        const u = 0.2 + 0.55 * hash(i * 3 + t), w = 0.15 + 0.3 * hash(i + t * 5);
        const x = SX[a] + (SX[b] - SX[a]) * u + (SX[c] - SX[a]) * w;
        const y = SY[a] + (SY[b] - SY[a]) * u + (SY[c] - SY[a]) * w;
        dotsOverlay.push([x, y, OUT[d.outcome] ?? '#fff']);
      }
    }
    // Draw impact dots ON TOP of the mesh so no pen/bounce marker is ever buried behind another plate!
    for (const [x, y, col] of dotsOverlay) {
      g.beginPath(); g.arc(x, y, compact ? 3.1 : 4.1, 0, 6.3);
      g.fillStyle = col; g.fill();
      g.strokeStyle = 'rgba(0,0,0,.85)'; g.lineWidth = 1.15; g.stroke();
    }

    // Animated incoming shell tracer (Action Cam!).
    if (tracer) {
      const p = clamp(tracer.progress ?? 1, 0, 1);
      const hitX = hiliteCnt ? hiliteSumX / hiliteCnt : ox;
      const hitY = hiliteCnt ? hiliteSumY / hiliteCnt : oy;
      const fx = tracer.fromX ?? 0, fy = tracer.fromY ?? 1, fz = tracer.fromZ ?? 0.2;
      const rx1 = fx * cy - fy * sy, ry1 = fx * sy + fy * cy;
      const startX = hitX + rx1 * M.R * 2.1 * px;
      const startY = hitY - (fz * cp + ry1 * sp) * M.R * 2.1 * px;
      const curX = startX + (hitX - startX) * p, curY = startY + (hitY - startY) * p;
      const hitCol = tracer.outcome === 'deflect' ? '#fbbf24' : '#f87171';
      g.save();
      // Dashed flight path
      g.setLineDash([4, 3]); g.strokeStyle = hitCol; g.globalAlpha = 0.65; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(startX, startY); g.lineTo(hitX, hitY); g.stroke(); g.setLineDash([]);
      // Glowing shell streak
      const tx0 = startX + (hitX - startX) * Math.max(0, p - 0.35);
      const ty0 = startY + (hitY - startY) * Math.max(0, p - 0.35);
      g.globalAlpha = 1; g.strokeStyle = hitCol; g.lineWidth = 4; g.lineCap = 'round';
      g.beginPath(); g.moveTo(tx0, ty0); g.lineTo(curX, curY); g.stroke();
      g.strokeStyle = '#fff'; g.lineWidth = 1.8;
      g.beginPath(); g.moveTo(tx0, ty0); g.lineTo(curX, curY); g.stroke();
      // Impact ring & burst when the shell arrives
      if (p >= 0.85) {
        const q = (p - 0.85) / 0.15;
        g.strokeStyle = hitCol; g.lineWidth = 2.2; g.globalAlpha = 1 - q * 0.4;
        g.beginPath(); g.arc(hitX, hitY, 5 + q * 16, 0, 6.3); g.stroke();
        g.fillStyle = '#fff'; g.globalAlpha = 0.9;
        g.beginPath(); g.arc(hitX, hitY, 3.8, 0, 6.3); g.fill();
        if (tracer.outcome === 'deflect') {
          // Ricochet chevron
          g.strokeStyle = '#fbbf24'; g.lineWidth = 2.2;
          g.beginPath(); g.moveTo(hitX - 8, hitY - 9); g.lineTo(hitX, hitY); g.lineTo(hitX + 9, hitY - 7); g.stroke();
        }
      }
      g.restore();
    }

    // Zone count badges (only when numbers enabled & not in pure plate mode).
    if (numbers && !plateMode) for (const [k, cl] of cell) {
      const v = val(cl), ids = M.groups.get(k); if (!v || !ids) continue;
      let sx = 0, sy2 = 0, nxs = 0, nys = 0, nzs = 0;
      for (const t of ids) { const a = M.tri[t * 3]; sx += SX[a]; sy2 += SY[a]; nxs += M.N[t * 3]; nys += M.N[t * 3 + 1]; nzs += M.N[t * 3 + 2]; }
      const m = ids.length, wy = (nxs * sy + nys * cy) / m, face = -((wy * cp) - (nzs / m) * sp);
      if (face < 0.12) continue;
      g.fillStyle = '#fff'; g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = 'rgba(0,0,0,.85)'; g.shadowBlur = 4;
      g.fillText(String(mode === 'imp' ? cl.hits + cl.bounces : v), sx / m, sy2 / m);
      g.shadowBlur = 0;
    }

    // Front orientation indicator (subtle "F" arrow at the nose so you always know which end is front).
    if (!compact) {
      g.fillStyle = ink; g.globalAlpha = 0.72; g.font = '700 10px system-ui, sans-serif';
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.fillText(`${M.name ?? label} · ${M.maxT} mm max · drag to turn, scroll to zoom`, 8, height - 8);
      g.globalAlpha = 1;
    }

    // Legend bar matching the active shading mode.
    if (showLegend && !compact) {
      const barW = 128, bx = width - barW - 10, by = height - 20;
      if (activePen) {
        g.fillStyle = 'rgb(239,68,68)'; g.fillRect(bx, by, barW * 0.34, 7);
        g.fillStyle = 'rgb(245,158,11)'; g.fillRect(bx + barW * 0.34, by, barW * 0.32, 7);
        g.fillStyle = 'rgb(34,197,94)'; g.fillRect(bx + barW * 0.66, by, barW * 0.34, 7);
        g.font = '600 10px system-ui, sans-serif'; g.fillStyle = ink; g.globalAlpha = 0.85;
        g.textAlign = 'left'; g.fillText(`Pen <${Math.round(pen * 0.88)}`, bx, by - 4);
        g.textAlign = 'right'; g.fillText(`Holds ≥${Math.round(pen * 1.12)} mm`, bx + barW, by - 4);
        g.textAlign = 'left'; g.fillStyle = '#fde047';
        g.fillText(`vs ${penLabel} (${pen} mm pen)`, 8, height - 22);
        g.globalAlpha = 1;
      } else {
        const lg = g.createLinearGradient(bx, 0, bx + barW, 0);
        lg.addColorStop(0.00, 'rgb(56,189,248)');
        lg.addColorStop(0.22, 'rgb(45,212,191)');
        lg.addColorStop(0.42, 'rgb(74,222,128)');
        lg.addColorStop(0.62, 'rgb(250,204,21)');
        lg.addColorStop(0.82, 'rgb(249,115,22)');
        lg.addColorStop(1.00, 'rgb(239,68,68)');
        g.fillStyle = lg; g.fillRect(bx, by, barW, 7);
        g.fillStyle = ink; g.globalAlpha = 0.78; g.font = '600 10px system-ui, sans-serif';
        g.textAlign = 'left'; g.fillText('0 mm', bx, by - 4);
        g.textAlign = 'right'; g.fillText(`${Math.max(100, M.maxT)} mm`, bx + barW, by - 4);
        g.globalAlpha = 1;
      }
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
    if (!mesh || !lastProj) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (width / rect.width);
    const my = (e.clientY - rect.top) * (height / rect.height);
    const { SX, SY, order } = lastProj;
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
        verdict = th === 255 ? ' · IMPERVIOUS' : th >= pen * 1.12 ? ' · HOLDS' : th >= pen * 0.88 ? ' · MARGINAL' : ' · PENETRATES';
      }
      const thText = th === 255 ? 'Impervious' : th === 0 ? 'No armor' : `${th} mm${ab === 1 ? ' (spaced)' : ab === 2 ? ' (module)' : ''}`;
      hoverTip.textContent = `${partName} · ${zName} — ${thText}${verdict}`;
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

  paint();
  loadArmorModel(tank).then(m => { if (m) { mesh = m; paint(); } });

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
      paint();
    };
    box.addEventListener('fullscreenchange', fit);
    box.append(btn);
  }
  box.setTracer = next => { tracer = next; redraw(); };
  box.setView = (y, p) => { view.yaw = y; view.pitch = clamp(p, -15, 85); redraw(); };
  return box;
}
