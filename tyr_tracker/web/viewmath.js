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
