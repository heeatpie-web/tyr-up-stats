// Rocks and buildings for the 3D map, read from the map's picture (no page needed, so it is tested in Node and run in relief-worker.js).
//
// Nothing we may read says where they stand, but the picture shows it: each map draws its solid things in one family of
// colours, with a dark line round them. So: pick those colours, keep the patches that have a clear outline and that tanks
// don't drive over, trace each one and draw it with straight sides. Where things stand is good evidence; how tall they are
// is only a guess from how wide they are. A map this list doesn't know stays flat.

export const VERSION = 1;          // raise when the outlines come out differently: they are kept between matches
const TRACE = 1024;                // the picture is read at this size
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// What is solid on each map, from looking at its picture: colours (red, green, blue, brightness; 0 to 255), and hills: ground nobody can
// drive up that has the colour of the ground around it, as ovals [x, y, half width, half height, turn] on a picture 1024 wide.
// steep: walls known, from playing the map, to go straight up. gap: how wide a slit in a roof is closed. least: smaller patches (m2) are left out.
// town: mostly buildings; wild: only rocks. open: places that look solid and aren't, tanks drive there (rubble, bridges).
export const MAPS = {
  Core: { steep: true, town: true, gap: 2, solid: (r, g, b, l) => l > 95, open: [[149, 211], [140, 296], [511, 393], [202, 390], [738, 440], [196, 473], [322, 480], [319, 541], [668, 566], [868, 687], [832, 827]] },
  'Wind Valley': { steep: true, solid: (r, g, b, l) => r - b < 26 && r - g < 30 && l < 126 && b - r < 30, hills: [[233, 297, 60, 62, 0], [282, 396, 38, 38, 0], [527, 329, 36, 60, -0.35], [553, 752, 47, 82, -0.12]] },
  Divide: { wild: true, solid: (r, g, b, l) => l < 76 && r - b < 26 },
  Expanse: { wild: true, solid: (r, g, b, l) => l < 86 && r - b < 26 && r - g < 16 },
  Ravine: { wild: true, least: 45, gap: 2, solid: (r, g, b, l) => l < 100 && g - b < 10 && b - r < 40 && r - b < 14, open: [[519, 219], [590, 303], [679, 303], [827, 329], [749, 354], [706, 393], [765, 399], [579, 443], [526, 508], [449, 533], [433, 694]] },
  Scorch: { solid: (r, g, b, l) => (l > 118 && r - b < 48 && b - r < 4) || (l < 60 && Math.abs(r - b) < 16) },
  Fields: { wild: true, least: 45, gap: 2, solid: (r, g, b, l) => l < 74 && r - b < 30 && b - r < 24, open: [[899, 307], [919, 578], [768, 572], [942, 718], [605, 793]] },
};

// Mean over a (2r+1) square, edges repeated.
export function blur(a, n, r) {
  const mid = new Float32Array(n * n), out = new Float32Array(n * n), k = 2 * r + 1;
  for (let j = 0; j < n; j++) { const o = j * n; let s = a[o] * r; for (let i = 0; i <= r; i++) s += a[o + Math.min(i, n - 1)]; for (let i = 0; i < n; i++) { mid[o + i] = s / k; s += a[o + Math.min(i + r + 1, n - 1)] - a[o + Math.max(i - r, 0)]; } }
  const sum = new Float32Array(n);   // whole rows at a time: the same sums, read in the order they lie in memory
  for (let j = -r; j <= r; j++) { const o = clamp(j, 0, n - 1) * n; for (let i = 0; i < n; i++) sum[i] += mid[o + i]; }
  for (let j = 0; j < n; j++) { const o = j * n, add = Math.min(j + r + 1, n - 1) * n, cut = Math.max(j - r, 0) * n; for (let i = 0; i < n; i++) { out[o + i] = sum[i] / k; sum[i] += mid[add + i] - mid[cut + i]; } }
  return out;
}
const over = (a, n, r, t) => { const b = blur(a, n, r), o = new Uint8Array(n * n); for (let i = 0; i < o.length; i++) o[i] = b[i] > t ? 1 : 0; return o; };
// Everything the picture's border can get to without crossing `wall`.
function reached(wall, n) {
  const o = new Uint8Array(n * n), todo = [], add = k => { if (!wall[k] && !o[k]) { o[k] = 1; todo.push(k); } };
  for (let i = 0; i < n; i++) { add(i); add((n - 1) * n + i); add(i * n); add(i * n + n - 1); }
  while (todo.length) { const k = todo.pop(), i = k % n; if (i > 0) add(k - 1); if (i < n - 1) add(k + 1); if (k >= n) add(k - n); if (k < n * n - n) add(k + n); }
  return o;
}
// The bright cyan the game paints over bushes (Wind Valley, Core and Ravine; checked against when tanks were in one).
const isBush = (r, g, b) => g > 150 && b > 140 && r < 100 && Math.min(g, b) - r > 105;

// The solid patches: { cells: pixels, edge: how much of the outline is a clear line in the picture, wide: metres in from the edge, size: m2 }.
export function patches(rgba, n, size, { solid, hills = [], gap = 1 }) {
  const N = n * n, px = size / 100 / n, k1 = n / 1024, ch = [0, 1, 2].map(c => { const f = new Float32Array(N); for (let i = 0; i < N; i++) f[i] = rgba[i * 4 + c]; return blur(f, n, 1); });
  const green = new Float32Array(N); for (let i = 0; i < N; i++) green[i] = isBush(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) ? 1 : 0;
  const bush = blur(green, n, Math.round(3 * k1)), step = new Float32Array(N); let m = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    const r = ch[0][k], g = ch[1][k], b = ch[2][k]; m[k] = bush[k] < 0.02 && solid(r, g, b, r * 0.3 + g * 0.59 + b * 0.11) ? 1 : 0;
    if (k % n < n - 1 && k < N - n) { let s = 0; for (const c of ch) s += (c[k] - c[k + 1]) ** 2 + (c[k] - c[k + n]) ** 2; step[k] = Math.sqrt(s); }
  }
  for (let j = 0; j < 84 * k1; j++) m.fill(0, j * n + Math.floor(30 * k1), j * n + Math.floor(76 * k1));   // the compass
  m = over(m, n, 1, 0.6); const own = m; m = over(over(m, n, gap, 0.001), n, gap, 0.999);
  const open = reached(m, n), seen = new Uint8Array(N);   // small holes are part of what is around them; big ones are ground inside a ring
  const gather = (from, take, done) => { const c = [from]; done[from] = 1; for (let a = 0; a < c.length; a++) { const k = c[a], i = k % n; for (const [z, ok] of [[k - 1, i > 0], [k + 1, i < n - 1], [k - n, k >= n], [k + n, k < N - n]]) if (ok && !done[z] && take(z)) { done[z] = 1; c.push(z); } } return c; };
  for (let k = 0; k < N; k++) if (!m[k] && !open[k] && !seen[k]) { const c = gather(k, z => !m[z] && !open[z], seen); if (c.length * px * px < 900) for (const z of c) m[z] = 1; }
  const hill = new Uint8Array(N);
  for (const [x, y, w, h, turn] of hills) { const R = Math.max(w, h), c = Math.cos(turn), s = Math.sin(turn); for (let j = Math.floor((y - R) * k1); j <= (y + R) * k1; j++) for (let i = Math.floor((x - R) * k1); i <= (x + R) * k1; i++) { const a = i / k1 - x, b = j / k1 - y; if (i >= 0 && j >= 0 && i < n && j < n && ((a * c + b * s) / w) ** 2 + ((b * c - a * s) / h) ** 2 <= 1) { hill[j * n + i] = 1; m[j * n + i] = 0; } } }
  const out = [], deep = depth(m, n), rise = depth(hill, n), done = new Uint8Array(N);
  for (let q = 0; q < N; q++) {
    const high = hill[q]; if (done[q] || !(high || m[q])) continue;
    const mask = high ? hill : m, d = high ? rise : deep, cells = gather(q, z => mask[z], done); let rim = 0, hits = 0, most = 0, side = 0, sure = 0;
    for (const k of cells) {
      sure += own[k]; const i = k % n, j = (k - i) / n; if (!i || !j || i === n - 1 || j === n - 1) { side++; continue; } most = Math.max(most, d[k]);
      if (mask[k - 1] && mask[k + 1] && mask[k - n] && mask[k + n]) continue;
      let best = 0; for (let y = Math.max(0, j - 2); y <= Math.min(n - 1, j + 2); y++) for (let x = Math.max(0, i - 2); x <= Math.min(n - 1, i + 2); x++) best = Math.max(best, step[y * n + x]); rim++; hits += best > 26 ? 1 : 0;
    }
    if (side <= 6 * k1) out.push({ cells, sure: high ? 1e9 : sure, edge: hits / (rim || 1), wide: most * px, size: cells.length * px * px, hill: !!high });   // what runs off the picture is the cliff around the map
  }
  return out;
}
// Pixels from each solid pixel to the nearest open one.
function depth(mask, n) {
  const d = new Float32Array(n * n), D = Math.SQRT2;
  for (let k = 0; k < n * n; k++) { if (!mask[k]) continue; const i = k % n; d[k] = i && k >= n && i < n - 1 ? Math.min(d[k - 1] + 1, d[k - n] + 1, d[k - n - 1] + D, d[k - n + 1] + D) : 1; }
  for (let k = n * n - 1; k >= 0; k--) { if (!mask[k]) continue; const i = k % n; d[k] = i && k < n * n - n && i < n - 1 ? Math.min(d[k], d[k + 1] + 1, d[k + n] + 1, d[k + n + 1] + D, d[k + n - 1] + D) : 1; }
  return d;
}

// The outer outline of a patch as [x, y] corners, solid ground on the right-hand side (clockwise on a picture).
export function outline(cells, n) {
  const inside = new Set(cells), from = new Map(), W = n + 1, put = (a, b) => { const l = from.get(a); if (l) l.push(b); else from.set(a, [b]); };
  for (const k of cells) { const i = k % n, j = (k - i) / n, c = j * W + i; if (!inside.has(k - n) || !j) put(c, c + 1); if (!inside.has(k + 1) || i === n - 1) put(c + 1, c + W + 1); if (!inside.has(k + n)) put(c + W + 1, c + W); if (!inside.has(k - 1) || !i) put(c + W, c); }
  let best = [], most = 0;
  while (from.size) {
    const start = from.keys().next().value, ring = []; let at = start;
    do { ring.push([at % W, Math.floor(at / W)]); const l = from.get(at), next = l.pop(); if (!l.length) from.delete(at); at = next; } while (at !== start && from.has(at));
    const a = Math.abs(area(ring)); if (a > most) { most = a; best = ring; }
  }
  return best;
}
export const area = ring => { let s = 0; for (let k = 0; k < ring.length; k++) { const [x, y] = ring[k], [u, v] = ring[(k + 1) % ring.length]; s += x * v - u * y; } return s / 2; };
// Fewer corners: none left out is further than `slack` from the line that replaces it (Douglas-Peucker).
export function simplify(ring, slack) {
  if (ring.length < 5) return ring;
  let a = 0, b = 0, most = -1; const far = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
  for (let turn = 0; turn < 3; turn++) { most = -1; ring.forEach((p, i) => { const d = far(p, ring[a]); if (d > most) { most = d; b = i; } }); [a, b] = [b, a]; }   // two corners at opposite ends
  if (a > b) [a, b] = [b, a];
  const run = pts => {
    const keep = new Uint8Array(pts.length), todo = [[0, pts.length - 1]]; keep[0] = keep[pts.length - 1] = 1;
    while (todo.length) { const [i, j] = todo.pop(), [x, y] = pts[i], ex = pts[j][0] - x, ey = pts[j][1] - y, l = Math.hypot(ex, ey) || 1; let worst = slack, at = -1; for (let k = i + 1; k < j; k++) { const d = Math.abs((pts[k][0] - x) * ey - (pts[k][1] - y) * ex) / l; if (d > worst) { worst = d; at = k; } } if (at > 0) { keep[at] = 1; todo.push([i, at], [at, j]); } }
    return pts.filter((_, k) => keep[k]);
  };
  return [...run(ring.slice(a, b + 1)).slice(0, -1), ...run([...ring.slice(b), ...ring.slice(0, a + 1)]).slice(0, -1)];
}
export const inRing = (ring, x, y) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [a, b] = ring[i], [u, v] = ring[j]; if (b > y !== v > y && x < (u - a) * (y - b) / (v - b) + a) c = !c; } return c; };
// Triangles that fill an outline, as corner numbers (ear clipping).
export function fill(ring) {
  const left = ring.map((_, k) => k), out = [], sign = Math.sign(area(ring)) || 1, turn = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * sign;
  while (left.length > 3) {
    let cut = -1;
    for (let k = 0; k < left.length && cut < 0; k++) {
      const ia = left[(k + left.length - 1) % left.length], ib = left[k], ic = left[(k + 1) % left.length], a = ring[ia], b = ring[ib], c = ring[ic];
      if (turn(a, b, c) <= 0) continue;
      if (left.every(q => q === ia || q === ib || q === ic || turn(a, b, ring[q]) < 0 || turn(b, c, ring[q]) < 0 || turn(c, a, ring[q]) < 0)) cut = k;
    }
    if (cut < 0) cut = 0;   // a crossed outline: give up a corner instead of hanging
    out.push([left[(cut + left.length - 1) % left.length], left[cut], left[(cut + 1) % left.length]]); left.splice(cut, 1);
  }
  out.push([...left]); return out;
}

// Everything solid on a map: [{ ring: [[u, v], ...] 0 to 1 across the picture, high: metres (a guess), wide, built: straight walls and a flat roof }].
// points: [x, y, height, how many tanks were there] per 5 m of ground. What tanks do drive over (a bridge, a road) isn't solid.
export function findBlocks(rgba, n, points, { x0, y0, size, map }) {
  const rule = MAPS[map]; if (!rule) return [];
  const px = size / 100 / n, used = new Uint8Array(n * n), out = [];
  for (const [x, y, , tanks = 1] of points) { const i = Math.floor((x - x0) / size * n), j = Math.floor((y - y0) / size * n); if (tanks >= 3 && i >= 0 && j >= 0 && i < n && j < n) used[j * n + i] = 1; }
  for (const p of patches(rgba, n, size, rule)) {
    if (p.size < (rule.least ?? 14) || (!p.hill && p.edge < 0.7)) continue;
    if (p.size < 40) { let c = 0; const near = v => Math.abs(v - Math.round(v / n * 10) * n / 10) < 2.5; for (const k of p.cells) c += near(k % n) || near(Math.floor(k / n)) ? 1 : 0; if (c > p.cells.length / 2) continue; }   // a bit of the picture's own grid
    let driven = 0; for (const k of p.cells) driven += used[k]; if (driven > p.size / 25 * 0.45) continue;
    const ring = simplify(outline(p.cells, n), p.hill ? 1.8 : p.wide > 5 ? 2.3 : 1.3); if (ring.length < 3 || rule.open?.some(([x, y]) => inRing(ring, x * n / 1024, y * n / 1024)) || p.sure < Math.abs(area(ring)) * 0.62) continue;   // a line drawn round open ground isn't a building
    let round = 0, straight = 0; ring.forEach((a, k) => { const b = ring[(k + 1) % ring.length], l = Math.hypot(a[0] - b[0], a[1] - b[1]) * px; round += l; if (l >= 7) straight += l; });
    const built = !p.hill && !rule.wild && straight / round > (rule.town ? 0.2 : 0.55);
    out.push({ ring: ring.map(([x, y]) => [x / n, y / n]), wide: p.wide, built, hill: p.hill, steep: built || !!rule.steep, high: p.hill ? clamp(p.wide * 0.3, 9, 13) : clamp(p.wide * 0.6, built ? 2.5 : 1.4, built ? 8 : 7) });
  }
  return out;
}

// The blocks and bushes as triangles, to go with the ground's: { pos, uv, col, index }, corners numbered from `first`.
// The last byte of a corner's colour says what it is: GROUND 0 the picture; TONED the picture, darker or lighter by the first byte (128 is
// as it is); WALL a building's side, uv in metres along and up it; LEAF a bush; FLAT just the colour.
export const TONED = 128, WALL = 192, LEAF = 64, FLAT = 255;
export function blockMesh({ blocks = [], bushes = [] }, { sampleZ, x0, y0, size, colorAt, sun, first = 0 }) {
  const pos = [], uv = [], col = [], index = [], at = (u, v) => [x0 + u * size, y0 + v * size], m = size / 100;
  const put = (x, y, z, a, b, c) => { pos.push(x, y, z); uv.push(a, b); col.push(...c); return first + pos.length / 3 - 1; }, quad = (a, b, c, d) => index.push(a, b, c, a, c, d);
  const flat = Math.hypot(sun[0], sun[1]), facing = (nx, ny) => (nx * sun[0] + ny * sun[1]) / flat;   // 1 toward the sun, -1 away from it
  for (const b of blocks) {
    const ring = area(b.ring) > 0 ? b.ring : [...b.ring].reverse(), n = ring.length, foot = ring.map(([u, v]) => sampleZ(...at(u, v)));
    const mean = foot.reduce((s, z) => s + z, 0) / n, roof = Math.max(mean + b.high, Math.max(...foot) + b.high * 0.35);
    const out = ring.map((p, k) => { const q = ring[(k + 1) % n], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]; });   // the way each side faces
    const bend = ring.map((_, k) => { const a = out[(k + n - 1) % n], c = out[k], l = Math.hypot(a[0] + c[0], a[1] + c[1]) || 1; return [(a[0] + c[0]) / l, (a[1] + c[1]) / l]; });
    if (b.built) {   // one level roof, walls straight down past the lowest ground
      let rgb = [0, 0, 0]; ring.forEach((p, k) => { const c = colorAt(p[0] - bend[k][0] * 3 / m, p[1] - bend[k][1] * 3 / m); rgb = rgb.map((v, i) => v + c[i] / n); });
      const top = ring.map(([u, v]) => put(...at(u, v), roof, u, v, [134, 0, 0, TONED])); for (const t of fill(ring)) index.push(...t.map(k => top[k]));
      let along = 0;
      ring.forEach((p, k) => {
        const j = (k + 1) % n, q = ring[j], l = Math.hypot(q[0] - p[0], q[1] - p[1]) * m, f = facing(...out[k]), tone = 0.66 + 0.36 * f, c = [...rgb.map((v, i) => clamp(v * tone * (f > 0 ? [1.06, 1, 0.94][i] : [0.92, 0.98, 1.1][i]) + 6, 0, 255) | 0), WALL];
        quad(put(...at(...p), roof, along, roof - foot[k], c), put(...at(...q), roof, along + l, roof - foot[j], c), put(...at(...q), foot[j] - 2, along + l, -2, c), put(...at(...p), foot[k] - 2, along, -2, c)); along += l;
      });
    } else {   // a rock: steep or sloping sides with the picture on them, and a rounded top
      const w = b.wide / m, levels = b.steep ? [[0, -1], [0.05, 0.55], [0.2, 0.9], [0.45, 1]] : [[0, -1], [0.1, 0.45], [0.32, 0.85], [0.55, 1]], rings = levels.map(([inset, up], q) => ring.map(([u, v], k) => {
        const a = u - bend[k][0] * w * inset, c = v - bend[k][1] * w * inset, rough = q > 0 && q < 3 ? (Math.abs(Math.sin(k * 12.9 + q * 4.1 + u * 900)) - 0.5) * 0.16 : 0, tone = q === 3 ? 136 : 128 + (q === 0 ? -34 : 0) + facing(...bend[k]) * (q === 2 ? 34 : 52);
        return put(...at(a, c), up < 0 ? foot[k] - 1 : foot[k] + (b.hill ? roof - foot[k] : b.high) * (up + rough), a, c, [clamp(tone, 40, 215) | 0, 0, 0, TONED]);
      }));
      for (let q = 0; q + 1 < rings.length; q++) for (let k = 0; k < n; k++) { const j = (k + 1) % n; quad(rings[q][k], rings[q][j], rings[q + 1][j], rings[q + 1][k]); }
      for (const t of fill(ring)) index.push(...t.map(k => rings[3][k]));
    }
  }
  for (const [u, v, wide] of bushes) {   // a low dome of leaves, each a little different
    const [x, y] = at(u, v), z = sampleZ(x, y), s = Math.abs(Math.sin(u * 7919 + v * 104729)), r = wide * 50 * (0.85 + s * 0.4), h = 1.1 + s * 0.8, lean = s * 6, g = 0.8 + s * 0.35, shade = f => [clamp(58 * g * f, 0, 255) | 0, clamp(104 * g * f, 0, 255) | 0, clamp(74 * g * f, 0, 255) | 0, LEAF];
    const tip = put(x, y, z + h, u, v, shade(1.35)), low = [], mid = [];
    for (let k = 0; k < 6; k++) { const a = lean + k * Math.PI / 3, c = Math.cos(a), d = Math.sin(a), f = facing(c, d); low.push(put(x + c * r, y + d * r, z - 0.3, u, v, shade(0.55 + 0.15 * f))); mid.push(put(x + c * r * 0.75, y + d * r * 0.75, z + h * 0.65, u, v, shade(0.95 + 0.3 * f))); }
    for (let k = 0; k < 6; k++) { const j = (k + 1) % 6; quad(low[k], low[j], mid[j], mid[k]); index.push(mid[k], mid[j], tip); }
  }
  return { pos, uv, col, index };
}

// Where the picture marks bushes: [[u, v, metres across], ...], about one per 3 m.
export function findBushes(rgba, n, size) {
  const px = size / 100 / n, cell = Math.max(2, Math.round(3 / px)), out = [];
  for (let j = 0; j < n; j += cell) for (let i = 0; i < n; i += cell) { let c = 0, x = 0, y = 0; for (let b = j; b < Math.min(n, j + cell); b++) for (let a = i; a < Math.min(n, i + cell); a++) { const k = (b * n + a) * 4; if (isBush(rgba[k], rgba[k + 1], rgba[k + 2])) { c++; x += a + 0.5; y += b + 0.5; } } if (c > cell * cell * 0.3) out.push([x / c / n, y / c / n, Math.sqrt(c) * px * 1.25]); }
  return out;
}

// The picture without what is only drawn on it: the pale grid, the compass in the corner and the bush marks. Changes rgba in place.
export function cleanPicture(rgba, n) {
  const gone = new Uint8Array(n * n), k1 = n / 1024, mark = (i, j) => { if (i >= 0 && j >= 0 && i < n && j < n) gone[j * n + i] = 1; };
  for (let j = Math.floor(14 * k1); j < 82 * k1; j++) for (let i = Math.floor(34 * k1); i < 72 * k1; i++) { const o = (j * n + i) * 4, r = rgba[o], g = rgba[o + 1], b = rgba[o + 2]; if ((r > 200 && g > 200 && b > 200) || (r > 180 && g < 60 && b < 60)) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) mark(i + x, j + y); }
  const w = Math.max(1, Math.round(2 * k1)), glow = Math.round(6 * k1);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const o = (j * n + i) * 4; if (isBush(rgba[o], rgba[o + 1], rgba[o + 2])) for (let y = -glow; y <= glow; y++) for (let x = -glow; x <= glow; x++) mark(i + x, j + y); }
  // The grid: ten squares a side. A line is brighter than the picture on both sides of it, by the same amount along most of its length.
  const lum = (i, j) => { const o = (clamp(j, 0, n - 1) * n + clamp(i, 0, n - 1)) * 4; return rgba[o] + rgba[o + 1] + rgba[o + 2]; };
  for (const turned of [false, true]) for (let q = 0; q <= 10; q++) {
    const mid = Math.round(q * n / 10);
    for (let c = mid - 3 * w; c <= mid + 3 * w; c++) {
      if (c < 0 || c >= n) continue;
      const at = turned ? s => lum(s, c) : s => lum(c, s), beside = turned ? (s, d) => lum(s, c + d) : (s, d) => lum(c + d, s), rises = [];
      for (let s = 0; s < n; s += 3) rises.push(at(s) - Math.max(beside(s, -3 * w), beside(s, 3 * w)) * 0.5 - Math.min(beside(s, -3 * w), beside(s, 3 * w)) * 0.5);
      rises.sort((a, b) => a - b); if (rises[Math.floor(rises.length * 0.3)] < 5) continue;
      for (let s = 0; s < n; s++) { const k = turned ? c * n + s : s * n + c; if (!gone[k]) gone[k] = turned ? 3 : 2; }
    }
  }
  // Grid lines take the picture from both sides; the rest is filled from its edge inwards.
  const copy = (k, a, b, f) => { for (let c = 0; c < 3; c++) rgba[k * 4 + c] = rgba[a * 4 + c] * (1 - f) + rgba[b * 4 + c] * f; };
  for (const kind of [2, 3]) { const d = kind === 2 ? 1 : n; for (let k = 0; k < n * n; k++) { if (gone[k] !== kind) continue; let a = k, b = k; while (a - d >= 0 && gone[a] === kind) a -= d; while (b + d < n * n && gone[b] === kind) b += d; if (gone[a] === kind) a = b; if (gone[b] === kind) b = a; copy(k, a, b, (k - a) / (b - a || 1)); } }
  for (let k = 0; k < n * n; k++) if (gone[k] > 1) gone[k] = 0;
  let todo = []; for (let k = 0; k < n * n; k++) if (gone[k]) todo.push(k);
  while (todo.length) {
    const later = [], done = [];
    for (const k of todo) { let c = 0, r = 0, g = 0, b = 0; const i = k % n; for (const [z, ok] of [[k - 1, i > 0], [k + 1, i < n - 1], [k - n, k >= n], [k + n, k < n * n - n]]) if (ok && !gone[z]) { c++; r += rgba[z * 4]; g += rgba[z * 4 + 1]; b += rgba[z * 4 + 2]; } if (c) done.push([k, r / c, g / c, b / c]); else later.push(k); }
    if (!done.length) break; for (const [k, r, g, b] of done) { rgba[k * 4] = r; rgba[k * 4 + 1] = g; rgba[k * 4 + 2] = b; gone[k] = 0; } todo = later;
  }
  return rgba;
}
// The picture at the size it is traced at.
export function shrink(rgba, n) {
  if (n <= TRACE || n % TRACE) return { rgba, n };
  const f = n / TRACE, out = new Uint8ClampedArray(TRACE * TRACE * 4);
  for (let j = 0; j < TRACE; j++) for (let i = 0; i < TRACE; i++) for (let c = 0; c < 4; c++) { let s = 0; for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) s += rgba[((j * f + b) * n + i * f + a) * 4 + c]; out[(j * TRACE + i) * 4 + c] = s / f / f; }
  return { rgba: out, n: TRACE };
}
// All of it: what relief-worker.js answers. known: outlines kept from last time.
export function readMap({ rgba, n, points = [], x0, y0, size, map, known = null }) {
  const small = shrink(rgba, n), blocks = known ?? findBlocks(small.rgba, small.n, points, { x0, y0, size, map }), bushes = findBushes(small.rgba, small.n, size);
  return { blocks, bushes, rgba: cleanPicture(rgba, n) };
}
