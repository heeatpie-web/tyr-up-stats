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
// Where a tank's turret starts: the top of its own hull, else by its class (shots.py turret_cut).
export const turretCut = (sil, cls) => sil?.H && sil.H + 0.15 < (sil.th ?? 0) ? sil.H + 0.15 : TURRET_CUT[cls] ?? 2.1;
// How far outside a tank's box a point is, in metres (the rest in cm); null when its shape or a height isn't known (shots.py off_tank_m).
export function offTankM(sil, hullDeg, tx, ty, tz, x, y, z) {
  if (!sil || hullDeg == null || tz == null || z == null) return null;
  const [side, ahead] = spotOn(x - tx, y - ty, hullDeg), up = (z - tz) / 100;
  return Math.hypot(Math.max(sil.L0 - ahead, 0, ahead - sil.L1), Math.max(Math.abs(side) - sil.W, 0), Math.max(-up, 0, up - Math.max(sil.th ?? 0, sil.H ?? 0)));
}
// A place (cm from the tank) on its model: [right, forward] in metres. For a turret, turned back about its joint, `joint` metres forward.
export function spotOn(dx, dy, hullDeg, turretDeg = null, joint = 0) {
  const turn = (f, r, d) => { const c = Math.cos(d * Math.PI / 180), s = Math.sin(d * Math.PI / 180); return [f * c + r * s, r * c - f * s]; };
  let [f, r] = turn(dx / 100, dy / 100, hullDeg); if (turretDeg != null) { [f, r] = turn(f - joint, r, turretDeg - hullDeg); f += joint; }
  return [r, f];
}
export function impactPanel(relHeightM, tankClass, hullDeg, turretDeg, atX, atY, fromX, fromY, cut = TURRET_CUT[tankClass] ?? 2.1) {
  let part = null;
  if (relHeightM != null && isFinite(relHeightM)) {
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

// A Ranger's ramp, in metres. Where it stands and which way it launches are in the replay; its size isn't (tanks are thrown from about
// 3 m past its middle, up to 2 m to either side).
export const RAMP = { long: 6, wide: 5, high: 1.3 };
// A Rook's wall, in metres, running along the way it was placed. Measured from walls put together: side by side they stand 5.3 m apart,
// on top of each other 1.8 m. How thick it is, is an estimate.
export const WALL = { long: 5.3, thick: 0.9, high: 1.8 };
// Ramps and walls stay until the game takes them away, however many there are.
export const stands = (a, t) => t >= a.t && (a.end == null || t <= a.end);
// How many walls each wall stands on: Map(wall -> 0, 1, ...). The ground's height under it isn't known well enough to say it another way.
export function wallLevels(walls) {
  const level = new Map();
  for (const w of [...walls].sort((a, b) => a.t - b.t)) {
    let most = -1;
    for (const [q, n] of level) { const up = w.z != null && q.z != null ? w.z - q.z : 0; if (stands(q, w.t) && Math.hypot(q.x - w.x, q.y - w.y) < 260 && up > 90 && up < 270) most = Math.max(most, n); }
    level.set(w, most + 1);
  }
  return level;
}
// How far a tank is into its deployed shape, 0 to 1: it takes `seconds` to change, and the same to change back.
export function deployForm(wins, t, kind, seconds) {
  let form = 0;
  for (const w of wins ?? []) if (w.kind === kind && t >= w.t0 && t <= w.t1 + seconds) form = Math.max(form, Math.min((Math.min(t, w.t1) - w.t0) / seconds, 1) - Math.max(0, t - w.t1) / seconds);
  return Math.max(0, form);
}

// The joint a turret turns about: forward, right and up in metres, the order the renderer has (not the mesh's own right, forward, up).
export const turretJoint = (mesh, shape) => mesh.pivot ?? [shape.tx, 0, shape.H];

// ---- Ability effects: one table of colours and names the HUD, the 2D map and the 3D view all share.
export const ABILITY_FX = {
  bubble: { label: 'Repulsor bubble', short: 'Bubble', color: '#9b8cfa' },
  smoke: { label: 'Smoke wall', short: 'Smoke', color: '#cbd5e1' },
  jet: { label: 'Jet form', short: 'Jet', color: '#fde047' },
  cloak: { label: 'Cloaked', short: 'Cloak', color: '#c084fc' },
  shell: { label: 'Armored shell', short: 'Shell', color: '#22d3ee' },
  raise: { label: 'Turret raised', short: 'Raised', color: '#f472b6' },
  siege: { label: 'Siege mode', short: 'Siege', color: '#f59e0b' },
  heal: { label: 'Healing shot', short: 'Heal', color: '#4ade80' },
  drone: { label: 'Drone scanning', short: 'Drone', color: '#38bdf8' },
  ram: { label: 'Ram charge', short: 'Ram', color: '#fb923c' },
  sonar: { label: 'Sonar ping', short: 'Sonar', color: '#60a5fa' },
  wall: { label: 'Wall', short: 'Wall', color: '#d6d3d1' },
  teleport: { label: 'Teleport', short: 'Teleport', color: '#a78bfa' },
  mines: { label: 'Mines', short: 'Mines', color: '#ef4444' },
  missile: { label: 'Missile', short: 'Missile', color: '#f97316' },
  mortar: { label: 'Mortar', short: 'Mortar', color: '#fb923c' },
  spot_pulse: { label: 'Spotting pulse', short: 'Pulse', color: '#22d3ee' },
  bush: { label: 'Bush', short: 'Bush', color: '#84cc16' },
  ramp: { label: 'Launch ramp', short: 'Ramp', color: '#fcd34d' },
};

// Abilities whose ring round the tank only says that they are on. The coloured word after the tank's name says the same, so the ring is drawn
// only when names are off. A pulse, a flash or the shell's plates show something of their own and always stay.
const RING_ONLY = new Set(['cloak', 'jet', 'siege', 'raise', 'drone', 'mines', 'missile', 'wall']);
export const ringShown = (kind, labels) => labels === 'none' || !RING_ONLY.has(kind);

// Which game cues start and end each ability. `end` lists the cues that close it (exact); without one the window
// is `dur` seconds long (an estimate). `form` is the cue where the body changes shape (the jet).
const FAMILIES = [
  { kind: 'jet', start: 'VTOL.Windup', form: 'VTOL.Thrust', end: ['VTOL.Complete', 'VTOL.ErrorOut'], max: 45, dur: 8 },
  { kind: 'cloak', start: 'Stealth.Windup', form: 'Stealth.BodyEffect', end: ['Stealth.End'], max: 15 },
  { kind: 'shell', start: 'TurtleShell.Active', end: [], dur: 16.8 },
  { kind: 'raise', start: 'TurretRaise.Windup', end: ['TurretRaise.End'], max: 23, dur: 8 },
  { kind: 'siege', start: 'SiegeMode.Windup', end: ['SiegeMode.Cancel'], max: 20, dur: 10 },
  { kind: 'heal', start: 'HealingShot.Load', end: [], dur: 6 },
  { kind: 'teleport', start: 'Teleport.Cast', end: ['Teleport.Depart'], max: 8, dur: 6 },
  { kind: 'missile', start: 'Missile.Duration', end: [], dur: 1.6 },
  { kind: 'ram', start: 'Ram', end: [], dur: 1.8, longer: ['Ram Thrust Duration', 1.5] },
  { kind: 'drone', start: 'Drone.Arrival', end: [], dur: 10 },
  { kind: 'sonar', start: 'Sonar.Cast', end: [], dur: 3 },
  { kind: 'wall', start: 'Wall.Cast', end: [], dur: 2 },
  { kind: 'mines', start: 'Minefield.Cast', end: [], dur: 2 },
];
// events: [[t, 'Family.Step'], ...] for one player (the part after "CommanderAbilities."), any order.
// keystone: that player's, for the ones that make an ability longer. Returns [{ kind, t0, t1, tForm, exact }] sorted by start; `exact` means an end cue closed it.
export function abilityWindows(events, matchEnd = Infinity, keystone = null) {
  const ev = [...events].sort((a, b) => a[0] - b[0]), out = [];
  for (const family of FAMILIES) {
    const f = family.longer?.[0] === keystone ? { ...family, dur: family.dur * family.longer[1] } : family;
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

// ---- Ikarus in the air. rows: [t, x, y, z metres, yaw, pitch, roll], in time order.
const fold = d => ((d + 540) % 360 + 360) % 360 - 180, unit = f => Math.max(0, Math.min(1, f)), ease = f => { f = unit(f); return f * f * (3 - 2 * f); };
// One column of those rows at t: a smooth curve through every row that never swings past them. turn: the column is an angle.
export function curveAt(rows, k, t, turn = false) {
  const n = rows.length; if (!n) return null; if (t <= rows[0][0]) return rows[0][k]; if (t >= rows[n - 1][0]) return rows[n - 1][k];
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (rows[mid][0] <= t) lo = mid; else hi = mid; }
  const a = rows[lo], b = rows[hi], h = b[0] - a[0], p1 = a[k], near = v => turn ? p1 + fold(v - p1) : v, p2 = near(b[k]), slope = (p2 - p1) / h; if (!slope) return p1;
  const q = rows[lo - 1], r = rows[hi + 1], limit = m => slope * Math.max(0, Math.min(3, m / slope));
  const m1 = q && a[0] - q[0] < 3 ? limit((p2 - near(q[k])) / (b[0] - q[0])) : slope, m2 = r && r[0] - b[0] < 3 ? limit((near(r[k]) - p1) / (r[0] - a[0])) : slope;
  const f = (t - a[0]) / h, f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * p1 + (f3 - 2 * f2 + f) * h * m1 + (3 * f2 - 2 * f3) * p2 + (f3 - f2) * h * m2;
}
// When it was back on the ground: the first row after which it neither climbs nor falls, either near the ground or hardly moving (it may have
// landed on a roof). Level flight is neither. above(row): metres over the ground, or null.
export function landingAt(rows, from, until, above) {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]; if (r[0] < from) continue; if (r[0] > until) break;
    const h = above(r), low = h != null && h <= 6;
    let n = 0, still = true, moved = 0; for (let j = i + 1; j < rows.length && rows[j][0] <= r[0] + 0.8; j++) { n++; moved = Math.hypot(rows[j][1] - r[1], rows[j][2] - r[2]); if (Math.abs(rows[j][3] - r[3]) > 1.2) { still = false; break; } }
    if (n && still && (low || moved < 150)) return r[0];
  }
  return null;
}
// One flight per jet window: { t0, tForm, tEnd (it starts turning back into a tank), land, t1 (its height is the ground's again), rows }.
export function flightsOf(wins, rows, above) {
  const jets = (wins ?? []).filter(w => w.kind === 'jet').sort((a, b) => a.t0 - b.t0), out = [];
  jets.forEach((w, i) => {
    const next = jets[i + 1]?.t0 ?? Infinity, own = rows.filter(r => r[0] >= w.t0 - 0.6 && r[0] <= Math.min(next, w.t0 + 50));
    if (own.length < 3) return;
    const down = landingAt(own, w.exact ? w.t1 - 1.5 : w.tForm + 1.5, Infinity, above), land = down ?? own[own.length - 1][0] + 3, tEnd = w.exact ? w.t1 : land;   // no landing on record: it comes down after the last height we have
    out.push({ t0: w.t0, tForm: w.tForm, tEnd, land, landed: down != null, t1: Math.min(next, Math.max(land + 1, tEnd + 0.87)), rows: own, win: w });
  });
  return out;
}
export const flightNow = (flights, t) => flights?.find(F => t >= F.t0 && t <= F.t1) ?? null;
// How far to go by the flight's own rows rather than the tank's track, 0 to 1: over from one to the other at both ends, so nothing jumps.
export const flightShare = (F, t) => ease(Math.min((t - F.t0) / 0.6, (F.t1 - t) / 0.6));
// The exact rows, with the rougher ones where those leave a gap and before and after them.
export function fillGaps(rows, rough, gap = 0.45) {
  const out = [], between = (a, b) => { if (b - a > gap) for (const q of rough) if (q[0] > a + 0.15 && q[0] < b - 0.15) out.push(q); };
  between(-Infinity, rows[0]?.[0] ?? Infinity); rows.forEach((r, i) => { out.push(r); between(r[0], rows[i + 1]?.[0] ?? Infinity); }); return out;
}
export const turnedBy = (from, to, f) => from + fold(to - from) * f;   // degrees, the short way round
// How far it has turned into the plane, 0 to 1. The game's take-off animation runs 1.87 s and ends as the engines fire; landing takes 0.87 s.
export const flightForm = (F, t) => Math.min(unit((t - F.tForm + 1.87) / 1.87), 1 - unit((t - F.tEnd) / 0.87));
// Its height in metres, never a jump: the recorded climb and dive, moved so that it leaves from and comes back to the drawn ground,
// which is a smoothed one. `ground` is the ground right below it, groundAt(x, y) the ground anywhere.
export function flightHeight(F, t, ground, groundAt) {
  let m = F.marks; if (m?.groundAt !== groundAt) { const off = at => groundAt(curveAt(F.rows, 1, at), curveAt(F.rows, 2, at)) - curveAt(F.rows, 3, at); 
    const fit = v => Math.abs(v) <= 8 ? v : 0, seen = F.rows[0][0] <= F.t0 + 1, down = F.landed ? fit(off(F.land)) : seen ? fit(off(F.t0)) : 0;   // further off than that, it stood on something the drawn ground doesn't have
    m = F.marks = { groundAt, up: seen ? fit(off(F.t0)) : down, down };   // first seen when already climbing: only the landing tells
  }
  const z = curveAt(F.rows, 3, t) + m.up + (m.down - m.up) * ease((t - F.t0) / Math.max(0.1, F.land - F.t0));
  return ground + Math.max(0, z - ground) * Math.min(ease((t - F.t0) / 0.8), ease((F.t1 - t) / Math.max(0.1, F.t1 - F.land)));
}
// Rows for a match read before flights were kept: its half-second heights, with the nose along the path and the bank a turn at that speed needs.
export function flightRows(orient, place) {
  const got = (orient ?? []).map(o => { const at = o[3] == null ? null : place(o[0]); return at && [o[0], at.x, at.y, o[3], o[1], 0, 0]; }).filter(Boolean), z = got.map(r => r[3]);
  got.forEach((r, i) => {
    const a = got[i - 1], b = got[i + 1]; if (!a || !b || b[0] - a[0] > 2.5) return;
    const dt = b[0] - a[0], flat = Math.hypot(b[1] - a[1], b[2] - a[2]) / 100;
    r[3] = (z[i - 1] + 2 * z[i] + z[i + 1]) / 4;   // the old times are rounded to a tenth of a second, a metre or two at this speed
    r[5] = Math.atan2(z[i + 1] - z[i - 1], Math.max(1, flat)) * 180 / Math.PI;
    r[6] = Math.atan(flat / dt * fold(b[4] - a[4]) / dt * Math.PI / 180 / 9.81) * 180 / Math.PI;
  });
  return got;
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
  const long = s => (s.last ?? s.end) - s.end;   // a burst stays up until its last shell has landed too
  let seen = null, shown = null, since = 0, queue = [];
  return (t, video) => {
    for (const s of shots) if (s.end - .18 <= t && s.end - .18 > (seen ?? t - .2)) queue.push({ s, at: video });
    seen = t; queue = queue.filter(q => video - q.at <= wait);
    if (!shown || video - since >= hold + long(shown)) {
      const next = queue.sort((a, b) => prio(b.s) - prio(a.s) || a.at - b.at).shift();
      if (next) { shown = next.s; since = video; } else if (shown && video - since >= stay + long(shown)) shown = null;
    }
    return shown && { shot: shown, age: video - since };
  };
}

// ---- Shared by the 2D and the 3D replay, so both show the same thing.
// How much larger than life a tank is drawn, from how long it really is on screen in pixels. Zoomed out it would be a speck; zoomed
// in it is true to the map. In between it eases over, so on screen a tank always grows as you zoom in and never faster than the map.
export const tankScale = (px, most = 3.4) => 1 + (most - 1) / (1 + (px / 10) ** 2);

// A shell's line after it lands: the whole path stays bright a moment and then fades, while the streak runs into the target.
export const TRACER = { linger: 2.4, hold: 0.7, streak: 0.7 };
export function tracerFade(since) {
  if (since <= 0) return { path: 1, streak: 1 };
  return { path: since < TRACER.hold ? 1 : Math.max(0, 1 - (since - TRACER.hold) / (TRACER.linger - TRACER.hold)), streak: Math.max(0, 1 - since / TRACER.streak) };
}

// An explosion `since` seconds after it went off: how far it has spread (0 to 1), and how strong its flash, fire, shock ring and smoke are.
export const BLAST = { seconds: 2.2, death: 1100, glom: 800 };   // radii in cm, for the picture only: the replay has no blast size
export function blastAt(since) {
  if (!(since >= 0 && since < BLAST.seconds)) return null;
  const q = since / BLAST.seconds;
  return { spread: 1 - (1 - Math.min(1, since / 0.9)) ** 3, flash: Math.max(0, 1 - since / 0.25), fire: Math.max(0, 1 - since / 1.1), ring: Math.max(0, 1 - since / 0.9), smoke: Math.min(1, since / 0.3) * (1 - q) };
}

// Where a tank drove in the last `keep` seconds: runs of [t, x, y], oldest first, ending at t. track: [[t, x, y], ...] in time order.
// A run breaks where the replay lost sight of it, where it jumped (a teleport) and while it was in the air (`flown`: [[from, to], ...]).
export function trackMarks(track, t, { keep = 14, gap = 2.6, fastest = 3500, flown = [] } = {}) {
  let hi = track.length; for (let lo = 0; lo < hi;) { const mid = (lo + hi) >> 1; if (track[mid][0] <= t) lo = mid + 1; else hi = mid; }
  const runs = []; let run = null, last = null;
  let i = hi; while (i > 0 && track[i - 1][0] > t - keep) i--;
  for (; i < hi; i++) {
    const q = track[i], up = flown.some(([a, b]) => q[0] >= a && q[0] <= b);
    if (up) { run = last = null; continue; }
    const step = last && Math.hypot(q[1] - last[1], q[2] - last[2]), dt = last && q[0] - last[0];
    if (last && (dt > gap || step > fastest * Math.max(dt, 0.4))) run = last = null;
    if (last && step < 40) { last = [q[0], last[1], last[2]]; continue; }   // standing still leaves no new mark
    if (!run) runs.push(run = []);
    run.push(last = [q[0], q[1], q[2]]);
  }
  return runs.filter(r => r.length > 1);
}

// Shells that landed on the same tank close together, as one burst: { target, shots, end, last }, by when the first one landed.
export function shotBursts(shots, { gap = 1.2, most = 2.5 } = {}) {
  const open = new Map(), out = [];
  for (const s of [...shots].sort((a, b) => a.end - b.end)) {
    const b = open.get(s.targetTank);
    if (b && s.end - b.last <= gap && s.end - b.end <= most) { b.shots.push(s); b.last = s.end; }
    else { const next = { target: s.targetTank, shots: [s], end: s.end, last: s.end }; open.set(s.targetTank, next); out.push(next); }
  }
  return out;
}

// The shells a clip shows: those fired by a tank in the picture, and every one fired by or landing on the tank it follows. Decided once for a
// shell, when it's fired, so none blinks as the camera moves. inView(x, y, t) says whether a place is in the picture.
export const clipShots = (shots, hero, inView) => new Set(shots.filter(s => (hero && (s.by === hero || s.shooter?.name === hero || s.targetTank === hero)) || (s.x0 != null && inView(s.x0, s.y0, s.t, s.shooter))));

// The volleys a clip's Action cam shows: those that land on a tank in the picture. When the clip follows a tank, only the ones it fired or took.
export const clipBursts = (bursts, hero, seen) => bursts.filter(b => (!hero || b.target === hero || b.shots.some(s => s.shooter?.name === hero)) && seen(b.target, b.end));

// How far each side is with taking the other's base: { ours, theirs }, each [[t, percent], ...], or null when the replay says nothing about it.
// A zone's points are the other team's progress on that base, and 100 ends the match. The game never sends a value that is still the default:
// a zone without a team is team 0's, and one it says nothing about was never touched.
export function captureLines(tel, mine) {
  const zones = tel?.objectives?.capture ?? [], old = tel?.capture ?? [];
  if (mine == null || (!zones.length && (!old.length || old.some(z => z.max_points > 0)))) return null;
  const of = team => zones.find(z => (z.team ?? 0) === team)?.points ?? [];
  return { ours: of(1 - mine), theirs: of(mine) };
}
export function captureAt(line, t) {
  let now = 0; for (const [at, n] of line) { if (at > t) break; now = n; }
  return Math.max(0, Math.min(100, now));
}

// The blocks left in Terrapin's shell at t, from [[t, left], ...], or null when it isn't up.
export function blocksLeft(steps, t) {
  let left = null; for (const [at, n] of steps ?? []) { if (at > t) break; left = n; }
  return left > 0 ? left : null;
}

// Fights in time order, numbered, each on the first line that is free, so overlapping ones don't cover each other.
export function fightLanes(fights) {
  const free = []; return [...fights].sort((a, b) => a.start - b.start).map((f, i) => { let lane = free.findIndex(end => end <= f.start); if (lane < 0) lane = free.length; free[lane] = f.end; return { ...f, lane, n: i + 1 }; });
}
// When the drive out of the base is over: 8 seconds before the first shot, hit or fight. null when that is too soon to be worth skipping.
export function openingEnds(times, lead = 8, least = 15) {
  const first = Math.min(...times.filter(t => t != null)) - lead; return isFinite(first) && first >= least ? +first.toFixed(1) : null;
}

// A supply zone (heal, ammo or energy) at time t: { state: 'ready' | 'taking' | 'empty', share: 0 to 1 of the way there, left: seconds to go }.
// A tank has to stay on one for 10 s, and it then recharges for 180 s: both measured in replays. captures: each stay as the replay recorded it.
// Matches read before those were kept only know when a zone was taken, so the 10 s before that are shown.
export const ZONE_TAKE = 10, ZONE_REST = 180;
export function zoneAt(site, uses, captures, t) {
  const here = q => q.kind === site.kind && q.x === site.x && q.y === site.y, used = uses.findLast(u => here(u) && u.t <= t);
  if (used && t < (used.ready ?? used.t + ZONE_REST)) { const end = used.ready ?? used.t + ZONE_REST; return { state: 'empty', share: (t - used.t) / (end - used.t), left: end - t }; }
  const own = captures?.find(c => here(c) && t >= c.points[0][0] && t <= c.points.at(-1)[0]);
  if (own) {
    const k = Math.max(1, own.points.findIndex(p => p[0] >= t)), [t0, v0] = own.points[k - 1], [t1, v1] = own.points[k], left = v0 + (v1 - v0) * (t1 > t0 ? (t - t0) / (t1 - t0) : 1);
    return { state: 'taking', share: Math.min(1, Math.max(0, 1 - left / ZONE_TAKE)), left };
  }
  const next = captures ? null : uses.find(u => here(u) && u.t > t && u.t - t <= ZONE_TAKE);
  return next ? { state: 'taking', share: 1 - (next.t - t) / ZONE_TAKE, left: next.t - t } : { state: 'ready', share: 1, left: 0 };
}
// The energy bar, cut into one piece per cast as in the game: how many casts are in it now, how many fit, and in shares of
// the bar, one cast's width and how far the paid-for part reaches. `held` is the bar's share that is filled.
export function castsHeld(held, max, cost) {
  if (held == null || !(max > 0) || !(cost > 0)) return null;
  const now = Math.floor(held * max / cost + 1e-6), most = Math.floor(max / cost + 1e-6);
  return { now, most, step: cost / max, paid: Math.min(1, now * cost / max) };
}
// How far a Repulsor bubble reaches at some age, in cm, measured in the game's sandbox: a fifth of its size within a
// second, then steadily up to 13.3 m at 15 s, where it stays. casting.py uses the same size.
export const bubbleRadius = (age, scale = 1) => 1330 * scale * (age < 1 ? 0.2 * Math.max(0, age) : 0.2 + 0.8 * (Math.min(age, 15) - 1) / 14);
