// Rocks and buildings for the 3D map, found by looking (no page needed, so it is tested in Node).
//
// Nothing we may read says where they stand: the replay's heights come from where tanks drove, and tanks never drive on
// a rock. But every map is a picture, and we know where tanks went. A colour that tanks keep off, in places they drive
// all around, is something solid. So: count for each colour how often it was driven on, and mark the patches of colours
// that were avoided. Where they stand is good evidence; how tall they are is only a guess from how wide they are.

export const SIDE = 512;          // the picture is read at this size
export const GRID = 320;          // squares along one side of the finished ground
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Mean over a (2r+1) square, edges repeated.
export function blur(a, n, r) {
  const mid = new Float32Array(n * n), out = new Float32Array(n * n), k = 2 * r + 1;
  for (let j = 0; j < n; j++) { let s = 0; const at = i => a[j * n + clamp(i, 0, n - 1)]; for (let i = -r; i <= r; i++) s += at(i); for (let i = 0; i < n; i++) { mid[j * n + i] = s / k; s += at(i + r + 1) - at(i - r); } }
  for (let i = 0; i < n; i++) { let s = 0; const at = j => mid[clamp(j, 0, n - 1) * n + i]; for (let j = -r; j <= r; j++) s += at(j); for (let j = 0; j < n; j++) { out[j * n + i] = s / k; s += at(j + r + 1) - at(j - r); } }
  return out;
}

// Which pixels are something solid. rgba: SIDE x SIDE picture; driven: 1 where a tank has been.
export function solid(rgba, driven, n = SIDE) {
  const chan = [0, 1, 2].map(c => { const a = new Float32Array(n * n); for (let i = 0; i < n * n; i++) a[i] = rgba[i * 4 + c]; return blur(a, n, 1); });
  const around = blur(driven, n, Math.round(n * 0.047)), bin = new Uint16Array(n * n), on = new Float64Array(8800), off = new Float64Array(8800);
  let ons = 0, offs = 0;
  for (let i = 0; i < n * n; i++) {
    const y = chan[0][i] * 0.3 + chan[1][i] * 0.59 + chan[2][i] * 0.11;
    bin[i] = clamp(Math.floor(y / 12), 0, 21) * 400 + clamp(Math.floor((chan[2][i] - y + 130) / 13), 0, 19) * 20 + clamp(Math.floor((chan[0][i] - y + 130) / 13), 0, 19);
    if (around[i] > 0.45) { if (driven[i]) { on[bin[i]]++; ons++; } else { off[bin[i]]++; offs++; } }
  }
  const mask = new Uint8Array(n * n); if (!ons || !offs) return mask;
  const usual = offs / (ons + offs), score = Float32Array.from(bin, b => (off[b] + usual * 20) / (on[b] + off[b] + 20) / usual), smooth = blur(score, n, 1);
  const rough = Float32Array.from(smooth, (v, i) => v > 1.45 && !driven[i] ? 1 : 0), firm = blur(rough, n, 2);
  for (let i = 0; i < n * n; i++) mask[i] = firm[i] > 0.5 && !driven[i] && around[i] > 0.3 ? 1 : 0;   // only inside the area tanks use, not past the map's edge
  return mask;
}

// Metres from each solid pixel to the nearest open one, and the tallest such number in its patch.
function depths(mask, n, px) {
  const d = new Float32Array(n * n), D = Math.SQRT2, get = (i, j) => i < 0 || j < 0 || i >= n || j >= n ? 0 : d[j * n + i];
  for (let i = 0; i < n * n; i++) d[i] = mask[i] ? 1e6 : 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = j * n + i; if (d[k]) d[k] = Math.min(d[k], get(i - 1, j) + 1, get(i, j - 1) + 1, get(i - 1, j - 1) + D, get(i + 1, j - 1) + D); }
  for (let j = n - 1; j >= 0; j--) for (let i = n - 1; i >= 0; i--) { const k = j * n + i; if (d[k]) d[k] = Math.min(d[k], get(i + 1, j) + 1, get(i, j + 1) + 1, get(i + 1, j + 1) + D, get(i - 1, j + 1) + D); }
  const widest = new Float32Array(n * n), seen = new Uint8Array(n * n);
  for (let s = 0; s < n * n; s++) {
    if (!mask[s] || seen[s]) continue;
    const patch = [s]; seen[s] = 1; let most = 0;
    for (let q = 0; q < patch.length; q++) { const c = patch[q], i = c % n; most = Math.max(most, d[c]); for (const [o, ok] of [[c - 1, i > 0], [c + 1, i < n - 1], [c - n, c >= n], [c + n, c < n * (n - 1)]]) if (ok && mask[o] && !seen[o]) { seen[o] = 1; patch.push(o); } }
    for (const c of patch) widest[c] = patch.length < 7 ? 0 : most * px;   // a few stray pixels are noise
  }
  for (let i = 0; i < n * n; i++) d[i] *= px;
  return { d, widest };
}

// Height in metres above the ground, per pixel: steep sides and a rounded top, taller the wider it is (1.5 to 7 m, a guess).
export function bumps(mask, px, n = SIDE) {
  const { d, widest } = depths(mask, n, px), h = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) if (widest[i]) { const f = clamp(d[i] / Math.max(px, Math.min(widest[i], 6) * 0.7), 0, 1); h[i] = clamp(widest[i] * 0.65, 1.5, 7) * (1 - (1 - f) ** 2); }
  return h;
}

// Maps whose raised parts are built, not grown: straight up, flat on top. Where they stand is found the same way; the shape is known
// from playing them, the height is still a guess.
export const isSteep = map => map === 'Core' || map === 'Wind Valley';
function blocks(mask, px, n = SIDE) {
  const { widest } = depths(mask, n, px), h = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) if (widest[i]) h[i] = clamp(widest[i] * 0.65, 2.5, 7);
  let near = h; for (let r = 0; r < 4; r++) { const from = near; near = Float32Array.from(from); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = j * n + i; if (!from[k]) near[k] = Math.max(i ? from[k - 1] : 0, i < n - 1 ? from[k + 1] : 0, j ? from[k - n] : 0, j < n - 1 ? from[k + n] : 0); } }
  return { h, near, solid: blur(blur(Float32Array.from(h, v => v ? 1 : 0), n, 1), n, 1) };   // the blur takes the pixel steps out of the outline
}
// One square of the ground where a block's edge may run through it. f: how solid each corner is (its edge is at 0.5), h: how high the
// block there is; corners in the order (0,0) (1,0) (1,1) (0,1). Gives polygons [[x, y, height], ...]: the block's top, the open ground,
// and rim, the lines [from, to] a wall drops from, with the open ground on the same side each time.
export function cutCell(f, h) {
  const at = [[0, 0], [1, 0], [1, 1], [0, 1]], inside = f.map(v => v >= 0.5), top = [], low = [], rim = [], walk = [];
  if (inside.every(Boolean)) return { top: [at.map((p, k) => [...p, h[k]])], low, rim };
  if (!inside.some(Boolean)) return { top, low: [at.map(p => [...p, 0])], rim };
  const cross = k => { const m = (k + 1) % 4, u = (0.5 - f[k]) / (f[m] - f[k]); return [at[k][0] + (at[m][0] - at[k][0]) * u, at[k][1] + (at[m][1] - at[k][1]) * u, h[inside[k] ? k : m]]; };
  for (let k = 0; k < 4; k++) { if (inside[k]) walk.push([...at[k], h[k]]); if (inside[k] !== inside[(k + 1) % 4]) walk.push(cross(k)); }
  top.push(walk);
  for (let k = 0; k < 4; k++) if (inside[k] && !inside[(k + 1) % 4]) {   // from here to where it is solid again
    const a = cross(k), open = [a]; let m = (k + 1) % 4; while (!inside[m]) { open.push([...at[m], 0]); m = (m + 1) % 4; }
    const b = cross((m + 3) % 4); open.push(b); rim.push([a, b]); low.push(open.map(p => [p[0], p[1], 0]));
  }
  return { top, low, rim };
}

// Light for those bumps, as an RGBA layer to paint over the picture: sunlit and shaded sides, a cast shadow, and a dark foot.
// sun: the way to the light, x east, y south, z up.
export function light(h, px, sun, zScale, n = SIDE) {
  const out = new Uint8ClampedArray(n * n * 4), flat = Math.hypot(sun[0], sun[1]), dx = sun[0] / flat, dy = sun[1] / flat, rise = sun[2] / flat * px, at = (i, j) => h[clamp(j, 0, n - 1) * n + clamp(i, 0, n - 1)] * zScale;
  const reach = Math.ceil(7 * zScale / rise), near = blur(h, n, 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, z = at(i, j); if (!z && !near[k] && !h[clamp(Math.round(j + dy * 6), 0, n - 1) * n + clamp(Math.round(i + dx * 6), 0, n - 1)] && !blurHit(i, j)) continue;
    const nx = (at(i - 1, j) - at(i + 1, j)) / (2 * px), ny = (at(i, j - 1) - at(i, j + 1)) / (2 * px), l = Math.hypot(nx, ny, 1);
    let v = ((nx * sun[0] + ny * sun[1] + sun[2]) / l - sun[2]) * 0.75, hidden = 0;
    for (let s = 1; s <= reach; s++) hidden = Math.max(hidden, at(Math.round(i + dx * s), Math.round(j + dy * s)) - z - rise * s);
    v -= clamp(hidden / 1.5, 0, 1) * 0.4 + (z ? 0 : clamp(near[k] / 3, 0, 1) * 0.3);
    const o = k * 4; if (v > 0) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = clamp(v, 0, 0.4) * 255; } else out[o + 3] = clamp(-v, 0, 0.62) * 255;
  }
  return out;
  function blurHit(i, j) { for (let s = 1; s <= reach; s += 2) if (at(Math.round(i + dx * s), Math.round(j + dy * s))) return true; return false; }
}

// Everything for one map: { h: heights per pixel, px: metres per pixel, at(u, v): metres above ground at 0..1 across the picture }.
export function buildRelief(rgba, points, { x0, y0, size, steep = false }) {
  const n = SIDE, px = size / 100 / n, driven = new Uint8Array(n * n), r = Math.max(1, Math.round(2.5 / px));   // a tank is wider than the point it stands on
  for (const p of points) {
    const i = Math.floor((p[0] - x0) / size * n), j = Math.floor((p[1] - y0) / size * n); if (i < 0 || j < 0 || i >= n || j >= n) continue;
    for (let b = Math.max(0, j - r); b <= Math.min(n - 1, j + r); b++) for (let a = Math.max(0, i - r); a <= Math.min(n - 1, i + r); a++) driven[b * n + a] = 1;
  }
  if (steep) {   // solid(u, v): 0 to 1, a block's edge at 0.5; height(u, v): of the block there or right beside it
    const b = blocks(solid(rgba, driven), px), smooth = (a, u, v) => { const x = clamp(u * n - 0.5, 0, n - 1.001), y = clamp(v * n - 0.5, 0, n - 1.001), i = Math.floor(x), j = Math.floor(y), p = x - i, q = y - j, k = j * n + i; return (a[k] * (1 - p) + a[k + 1] * p) * (1 - q) + (a[k + n] * (1 - p) + a[k + n + 1] * p) * q; };
    const pick = a => (u, v) => a[clamp(Math.floor(v * n), 0, n - 1) * n + clamp(Math.floor(u * n), 0, n - 1)];
    return { h: b.h, px, at: pick(b.h), solid: (u, v) => smooth(b.solid, u, v), height: pick(b.near) };
  }
  const h = bumps(solid(rgba, driven), px);
  return { h, px, at: (u, v) => h[clamp(Math.floor(v * n), 0, n - 1) * n + clamp(Math.floor(u * n), 0, n - 1)] };
}
