// Pure maths the replay viewer shares: which side of a tank a shell struck, and the depth-map colours.
// Kept free of the DOM so a node test can check it.

// World coordinates: +X is east, +Y is SOUTH (screen down), and a tank's hull angle 0 points east, growing
// clockwise on screen. `rel` is the shooter's bearing minus the hull angle, folded into -180..180:
//   0 = dead ahead, +90 = to the tank's RIGHT (facing east, right is south), -90 = LEFT (north), ±180 = rear.
export function impactZone(hullDeg, atX, atY, fromX, fromY) {
  const inBear = ((Math.atan2(fromY - atY, fromX - atX) * 180) / Math.PI + 360) % 360;
  const rel = ((inBear - hullDeg + 540) % 360) - 180;
  const abs = Math.abs(rel);
  const zone = abs <= 40 ? 'Front' : abs >= 140 ? 'Rear' : rel > 0 ? 'Right side' : 'Left side';
  const plateAngle = zone === 'Front' ? Math.round(abs) : zone === 'Rear' ? Math.round(180 - abs) : Math.round(Math.abs(abs - 90));
  return { zone, rel: Math.round(rel), abs: Math.round(abs), plateAngle };
}

// Separate turret vs. hull vs. tracks/lower hits using 3D impact height above the tank origin
// and turret yaw (for turret panels) vs. hull yaw (for hull/lower panels).
// Returns { part: 'turret'|'hull'|'lower'|null, panel, zone, rel, abs, plateAngle, usedTurret }.
const TURRET_CUT = { Light: 1.8, Medium: 2.1, Heavy: 2.4 };
export function impactPanel(relHeightM, tankClass, hullDeg, turretDeg, atX, atY, fromX, fromY) {
  let part = null;
  if (relHeightM != null && isFinite(relHeightM)) {
    const cut = TURRET_CUT[tankClass] ?? 2.1;
    if (relHeightM < 0.85) part = 'lower';
    else if (relHeightM < cut) part = 'hull';
    else if (relHeightM <= 5.0) part = 'turret';
  }
  const usedTurret = part === 'turret' && turretDeg != null;
  const z = impactZone(usedTurret ? turretDeg : hullDeg, atX, atY, fromX, fromY);
  const panel = part === 'turret' ? `Turret ${z.zone.toLowerCase()}`
    : part === 'hull' ? `Hull ${z.zone.toLowerCase()}`
    : part === 'lower' ? 'Tracks / lower hull'
    : z.zone;
  return { part, panel, ...z, usedTurret };
}

// The depth-map ramp: f 0 (lowest ground) to 1 (highest). One function colours the map and the legend, so they agree.
// Returns [r, g, b, a] with a 0..255.
const lerp = (a, b, f) => a + (b - a) * f;
export function depthColor(f) {
  f = Math.max(0, Math.min(1, f));
  if (f < 0.5) { const t = f / 0.5; return [lerp(40, 150, t), lerp(96, 168, t), lerp(190, 190, t), lerp(150, 40, t)]; }
  const t = (f - 0.5) / 0.5;
  return [lerp(150, 246, t), lerp(168, 168, t), lerp(190, 60, t), lerp(40, 150, t)];
}
export const depthCss = f => { const [r, g, b, a] = depthColor(f); return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${(a / 255).toFixed(2)})`; };

// A depth raster from scattered ground samples, honest about where there is no data. Samples are averaged
// into cells, then spread with a Gaussian that is divided by the same blur of "was there data", so a
// sparse patch is not dragged toward a distant pit. Returns { z, cover, n, x0, y0, step }.
export function depthRaster(points, cellCm, bounds, sigmaCells = 1.15) {
  const step = cellCm, [x0, y0, x1, y1] = bounds, n = Math.max(2, Math.ceil(Math.max(x1 - x0, y1 - y0) / step));
  const sum = new Float32Array(n * n), cnt = new Float32Array(n * n);
  for (const [x, y, z] of points) {
    const i = Math.floor((x - x0) / step), j = Math.floor((y - y0) / step);
    if (i < 0 || j < 0 || i >= n || j >= n) continue;
    sum[j * n + i] += z; cnt[j * n + i]++;
  }
  const val = new Float32Array(n * n), has = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) if (cnt[k]) { val[k] = sum[k] / cnt[k]; has[k] = 1; }
  const radius = Math.ceil(sigmaCells * 2.6), kern = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigmaCells ** 2)));
  const blur = (src, out, wt) => {   // separable Gaussian; wt multiplies the source (so value*has is blurred as one)
    const tmp = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let s = 0; for (let d = -radius; d <= radius; d++) { const a = i + d; if (a >= 0 && a < n) s += kern[d + radius] * src[j * n + a] * (wt ? wt[j * n + a] : 1); }
      tmp[j * n + i] = s;
    }
    let norm = 0; for (const k of kern) norm += k;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let s = 0; for (let d = -radius; d <= radius; d++) { const b = j + d; if (b >= 0 && b < n) s += kern[d + radius] * tmp[b * n + i]; }
      out[j * n + i] = s / (norm * norm);
    }
  };
  const bz = new Float32Array(n * n), bw = new Float32Array(n * n);
  blur(val, bz, has); blur(has, bw, null);
  const z = new Float32Array(n * n), cover = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) { cover[k] = bw[k]; z[k] = bw[k] > 1e-4 ? bz[k] / bw[k] : NaN; }
  return { z, cover, n, x0, y0, step };
}

// ---- Labels: every tank keeps its label. A label that would sit on another moves (up first, then sideways or down)
// to the nearest free spot instead of being dropped, and the caller draws a leader line back to the tank.
// items: [{ id, x, y, w, h, pri }] with x, y the preferred top-left of the box and a bigger `pri` claiming space first.
// Returns [{ id, x, y, moved }] in the same order as the input. Pure, so a node test can check it.
const lastSlot = new Map();   // a label keeps the slot it had last frame while that still fits, so names don't jump around
export function layoutLabels(items, { gap = 2, bounds = null } = {}) {
  const out = new Array(items.length), placed = [];
  const order = items.map((it, i) => i).sort((a, b) => (items[b].pri ?? 0) - (items[a].pri ?? 0) || a - b);
  const hit = (b, c) => b[0] < c[2] + gap && b[2] + gap > c[0] && b[1] < c[3] + gap && b[3] + gap > c[1];
  const overlap = (b, c) => Math.max(0, Math.min(b[2], c[2]) - Math.max(b[0], c[0])) * Math.max(0, Math.min(b[3], c[3]) - Math.max(b[1], c[1]));
  for (const idx of order) {
    const it = items[idx], cands = [];
    for (let i = -3; i <= 3; i++) for (let j = -6; j <= 6; j++) cands.push([i, j, Math.abs(i) * it.w * 0.55 + Math.abs(j) * (it.h + gap) * (j < 0 ? 1 : 1.25)]);
    cands.sort((a, b) => a[2] - b[2]);
    const prev = it.key != null ? lastSlot.get(it.key) : null;
    if (prev) cands.unshift([prev[0], prev[1], -1]);
    let best = null, bestArea = Infinity;
    for (const [i, j] of cands) {
      let x = it.x + i * (it.w + gap), y = it.y + j * (it.h + gap);
      if (bounds) { x = Math.max(bounds[0], Math.min(bounds[2] - it.w, x)); y = Math.max(bounds[1], Math.min(bounds[3] - it.h, y)); }
      const box = [x, y, x + it.w, y + it.h]; let area = 0;
      for (const c of placed) if (hit(box, c)) area += overlap(box, c) + 1;
      if (area === 0) { best = { x, y, box, i, j }; bestArea = 0; break; }
      if (area < bestArea) { bestArea = area; best = { x, y, box, i, j }; }
    }
    if (it.key != null) lastSlot.set(it.key, [best.i, best.j]);
    placed.push(best.box);
    out[idx] = { id: it.id, x: best.x, y: best.y, moved: Math.abs(best.x - it.x) > 0.5 || Math.abs(best.y - it.y) > 0.5 };
  }
  return out;
}

// Tricera's smoke wall. Where it stands, the way it faces and its 25 s are exact; its length and height in metres are estimates
// (the replay and GameData don't give them).
export const SMOKE_WALL = { long: 40, high: 7, seconds: 25 };

// ---- Ability effects: one table of colours and names the HUD, the 2D map and the 3D view all share.
export const ABILITY_FX = {
  bubble: { label: 'Repulsor bubble', short: 'Bubble', color: '#38bdf8' },
  smoke: { label: 'Smoke wall', short: 'Smoke', color: '#cbd5e1' },
  jet: { label: 'Jet form', short: 'Jet', color: '#fde047' },
  cloak: { label: 'Cloaked', short: 'Cloak', color: '#c084fc' },
  shell: { label: 'Armored shell', short: 'Shell', color: '#22d3ee' },
  raise: { label: 'Turret raised', short: 'Raised', color: '#f472b6' },
  siege: { label: 'Siege mode', short: 'Siege', color: '#f59e0b' },
  heal: { label: 'Healing shot', short: 'Heal', color: '#4ade80' },
  ram: { label: 'Ram charge', short: 'Ram', color: '#fb923c' },
  sonar: { label: 'Sonar ping', short: 'Sonar', color: '#60a5fa' },
  wall: { label: 'Wall', short: 'Wall', color: '#d6d3d1' },
  teleport: { label: 'Teleport', short: 'Teleport', color: '#a78bfa' },
  mines: { label: 'Mines', short: 'Mines', color: '#ef4444' },
  missile: { label: 'Missile', short: 'Missile', color: '#f97316' },
  mortar: { label: 'Mortar', short: 'Mortar', color: '#fb923c' },
  spot_pulse: { label: 'Spotting pulse', short: 'Pulse', color: '#22d3ee' },
  bush: { label: 'Bush', short: 'Bush', color: '#84cc16' },
};

// Which game cues start and end each ability. `end` lists the cues that close it (exact); without one the window
// is `dur` seconds long (an estimate). `form` is the cue where the body changes shape (the jet).
const FAMILIES = [
  { kind: 'jet', start: 'VTOL.Windup', form: 'VTOL.Thrust', end: ['VTOL.Complete', 'VTOL.ErrorOut'], max: 45, dur: 8 },
  { kind: 'cloak', start: 'Stealth.Windup', form: 'Stealth.BodyEffect', end: ['Stealth.End'], max: 15 },
  { kind: 'shell', start: 'TurtleShell.Active', end: [], dur: 15 },
  { kind: 'raise', start: 'TurretRaise.Windup', end: ['TurretRaise.End'], max: 15, dur: 8 },
  { kind: 'siege', start: 'SiegeMode.Windup', end: ['SiegeMode.Cancel'], max: 20, dur: 10 },
  { kind: 'heal', start: 'HealingShot.Load', end: [], dur: 6 },
  { kind: 'teleport', start: 'Teleport.Cast', end: ['Teleport.Depart'], max: 8, dur: 6 },
  { kind: 'missile', start: 'Missile.Duration', end: ['Missile.Pop'], max: 12, dur: 8 },
  { kind: 'ram', start: 'Ram', end: [], dur: 1.8 },
  { kind: 'sonar', start: 'Sonar.Cast', end: [], dur: 3 },
  { kind: 'wall', start: 'Wall.Cast', end: [], dur: 2 },
  { kind: 'mines', start: 'Minefield.Cast', end: [], dur: 2 },
];
// events: [[t, 'Family.Step'], ...] for one player (the part after "CommanderAbilities."), any order.
// Returns [{ kind, t0, t1, tForm, exact }] sorted by start; `exact` means an end cue closed it.
export function abilityWindows(events, matchEnd = Infinity) {
  const ev = [...events].sort((a, b) => a[0] - b[0]), out = [];
  for (const f of FAMILIES) {
    let lastStart = -Infinity;
    for (const [t, tag] of ev) {
      if (tag !== f.start || t - lastStart < 0.3) continue;
      lastStart = t;
      const nextStart = ev.find(([t2, tag2]) => tag2 === f.start && t2 > t + 0.3)?.[0] ?? Infinity;
      const close = f.end.length ? ev.find(([t2, tag2]) => t2 > t && t2 < nextStart && t2 <= t + (f.max ?? Infinity) && f.end.includes(tag2)) : null;
      const exact = !!close, limit = f.max ?? f.dur;
      const t1 = Math.min(matchEnd, close ? close[0] : Math.min(nextStart, t + (f.dur ?? limit)));
      const form = f.form ? ev.find(([t2, tag2]) => t2 >= t && t2 <= t1 && tag2 === f.form)?.[0] ?? t : t;
      out.push({ kind: f.kind, t0: t, t1, tForm: form, exact });
    }
  }
  return out.sort((a, b) => a.t0 - b.t0);
}
// The window of a kind (or any kind) that is running at t, newest first. `grace` keeps it a little after it ends.
export function windowAt(list, t, kind = null, grace = 0) {
  if (!list) return null;
  let best = null;
  for (const w of list) if ((!kind || w.kind === kind) && t >= w.t0 && t <= w.t1 + grace && (!best || w.t0 > best.t0)) best = w;
  return best;
}

// Where a camera that follows something should look at time t: the average of where it was and will be just around then,
// so a turn or a gap in the recording doesn't shake the picture. at(t) gives {x, y} or null.
export function steadyPoint(at, t, span = 0.7, n = 5) {
  let x = 0, y = 0, s = 0;
  for (let i = -n; i <= n; i++) { const q = at(t + i / n * span); if (!q || q.x == null) continue; const w = n + 1 - Math.abs(i); x += q.x * w; y += q.y * w; s += w; }
  return s ? { x: x / s, y: y / s } : null;
}

// A camera that keeps a group in frame. boxes: [{ x0, y0, x1, y1 }], one every `step` seconds, on a picture at zoom 1 whose
// zoom grows from (ox, oy). Each moment takes the widest view needed within `look` seconds, so the camera pulls back before
// someone arrives, then both the zoom and the middle are smoothed. Returns i => ({ zoom, x, y }): x, y is the middle at zoom 1.
export function groupCamera(boxes, { width, height, step, look = 3, least = 1.5, most = 11 }) {
  const n = boxes.length, reach = Math.round(look / step), clampTo = (v, a, b) => Math.min(b, Math.max(a, v));
  const need = boxes.map(b => clampTo(Math.min(width / Math.max(1e-6, b.x1 - b.x0), height / Math.max(1e-6, b.y1 - b.y0)), least, most));
  const smooth = get => boxes.map((_, i) => { let sum = 0, all = 0; for (let j = i - reach; j <= i + reach; j++) { const w = Math.exp(-(((j - i) / (reach * .5)) ** 2) / 2); sum += w * get(clampTo(j, 0, n - 1)); all += w; } return sum / all; });
  const wide = need.map((_, i) => Math.log(Math.min(...need.slice(Math.max(0, i - reach), i + reach + 1))));
  const z = smooth(i => wide[i]), x = smooth(i => (boxes[i].x0 + boxes[i].x1) / 2), y = smooth(i => (boxes[i].y0 + boxes[i].y1) / 2);
  return at => { const i = clampTo(at, 0, n - 1), a = Math.floor(i), b = Math.min(n - 1, a + 1), f = i - a, mix = q => q[a] + (q[b] - q[a]) * f; return { zoom: Math.exp(mix(z)), x: mix(x), y: mix(y) }; };
}

// Which shot a clip's Action cam shows, counted in seconds of video, not of the match: at 2x speed a match second is half as
// long to the viewer. Each shot stays `hold` seconds at least; one that lands meanwhile waits its turn, the most important first.
export function shotQueue(shots, prio, { hold = 2.5, stay = 3.5, wait = 4 } = {}) {
  let seen = null, shown = null, since = 0, queue = [];
  return (t, video) => {
    for (const s of shots) if (s.end - .18 <= t && s.end - .18 > (seen ?? t - .2)) queue.push({ s, at: video });
    seen = t; queue = queue.filter(q => video - q.at <= wait);
    if (!shown || video - since >= hold) {
      const next = queue.sort((a, b) => prio(b.s) - prio(a.s) || a.at - b.at).shift();
      if (next) { shown = next.s; since = video; } else if (shown && video - since >= stay) shown = null;
    }
    return shown && { shot: shown, age: video - since };
  };
}
