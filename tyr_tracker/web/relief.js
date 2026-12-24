// Rocks and buildings for the 3D map, read from the map's picture (no page needed, so it is tested in Node and run in relief-worker.js).
//
// Nothing we may read says where they stand, but the picture shows it: each map draws its solid things in one family of
// colours, with a dark line round them. So: pick those colours, keep the patches that have a clear outline and that tanks
// don't drive over, trace each one and draw it with straight sides. Where things stand is good evidence; how tall they are
// is only a guess from how wide they are. A map this list doesn't know stays flat.

export const VERSION = 2;          // raise when the outlines come out differently: they are kept between matches
const TRACE = 1024;                // the picture is read at this size
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// What is solid on each map, from looking at its picture: colours (red, green, blue, brightness; 0 to 255), and hills: ground nobody can
// drive up that has the colour of the ground around it, as ovals [x, y, half width, half height, turn] on a picture 1024 wide.
// steep: walls known, from playing the map, to go straight up. gap: how wide a slit in a roof is closed. least: smaller patches (m2) are left out.
// leaf: the colours bushes are marked in, and leaves: the colour they get in 3D.
// town: mostly buildings; wild: only rocks. open: places that look solid and aren't, tanks drive there (rubble, bridges).
const cyan = (r, g, b) => isBush(r, g, b);
export const MAPS = {
  Core: { leaf: cyan, leaves: [34, 128, 128], steep: true, town: true, gap: 2, solid: (r, g, b, l) => l > 95, open: [[149, 211], [140, 296], [511, 393], [202, 390], [738, 440], [196, 473], [322, 480], [319, 541], [668, 566], [868, 687], [832, 827]] },
  'Wind Valley': { leaf: cyan, leaves: [30, 150, 142], steep: true, solid: (r, g, b, l) => r - b < 26 && r - g < 30 && l < 126 && b - r < 30, hills: [[233, 297, 60, 62, 0], [282, 396, 38, 38, 0], [527, 329, 36, 60, -0.35], [553, 752, 47, 82, -0.12]] },
  Divide: { leaf: (r, g, b) => g - b > 32 && g >= r - 14 && g > 55, leaves: [112, 108, 50], wild: true, solid: (r, g, b, l) => l < 76 && r - b < 26 },
  Expanse: { leaf: (r, g, b) => r - g > 30 && r - g < 75 && Math.abs(g - b) < 28 && r > 140 && r < 225 && g > 85, leaves: [150, 92, 66], wild: true, solid: (r, g, b, l) => l < 86 && r - b < 26 && r - g < 16 },
  Ravine: { leaf: (r, g, b) => g > 110 && g - r > 55 && b - r > 20 && g > b + 8, leaves: [26, 138, 96], wild: true, least: 45, gap: 2, solid: (r, g, b, l) => l < 100 && g - b < 10 && b - r < 40 && r - b < 14, open: [[519, 219], [590, 303], [679, 303], [827, 329], [749, 354], [706, 393], [765, 399], [579, 443], [526, 508], [449, 533], [433, 694]] },
  Scorch: { leaf: (r, g, b) => b > 95 && b - r > 38 && b - g > 18, leaves: [52, 98, 142], solid: (r, g, b, l) => (l > 118 && r - b < 48 && b - r < 4) || (l < 60 && Math.abs(r - b) < 16) },
  Fields: { leaf: (r, g, b) => b > 160 && b - g > 50 && r - g > 5, leaves: [138, 96, 188], wild: true, least: 45, gap: 2, solid: (r, g, b, l) => l < 74 && r - b < 30 && b - r < 24, open: [[899, 307], [919, 578], [768, 572], [942, 718], [605, 793]] },
};

// Things tanks drive over and under: the ground's height grid has one height for each place, so these are a second floor above it.
// line: the middle of the deck, [x, y on a picture 1024 wide, height of the deck in the game's metres, half its width in picture pixels, open].
// open: from here to the next point there is no wall below, so tanks pass underneath. hollow: open lengthwise too. roof: nobody stands on it.
// Fields' heights are what tanks on it recorded: two decks with a tunnel under each (floors at 27.6 and 21.4 m). Tanks were recorded under the
// wreck; its own height is a guess. Expanse's bridge is known from playing: tanks were recorded under it at 24 m, and the deck is put level
// with the ground on both sides (45 m).
const crop = rows => rows.map(([x, y, ...rest]) => [620 + x / 3, 170 + y / 3, ...rest]);
export const SPANS = {
  Fields: [
    { thick: 4, stone: true, paint: [112, 118, 142], line: crop([[565, 70, 28, 27], [580, 125, 34, 29], [592, 165, 35.6, 31], [612, 215, 42, 30], [640, 290, 47.2, 32], [662, 325, 47.4, 43], [674, 360, 47.4, 50], [683, 405, 47.4, 52], [690, 450, 47.4, 50], [696, 490, 47.4, 42], [703, 535, 47.3, 28], [708, 600, 45.3, 28], [711, 645, 43.1, 28], [716, 760, 42.9, 28], [718, 878, 42.9, 27, 1], [719, 958, 42.9, 26], [722, 1005, 42.2, 24]]) },
    { thick: 4, stone: true, paint: [112, 118, 142], line: crop([[735, 1250, 33.4, 24], [712, 1290, 35.6, 26], [694, 1318, 36.9, 27, 1], [652, 1388, 37, 27], [610, 1470, 36.9, 27], [560, 1560, 36.9, 29], [525, 1610, 36.9, 43], [492, 1662, 36.9, 51], [460, 1710, 36.9, 53], [430, 1758, 36.9, 51], [402, 1805, 36.9, 43], [378, 1850, 36.8, 28], [352, 1900, 35.5, 27], [320, 1965, 34.2, 28], [262, 2065, 34.1, 34], [232, 2110, 34, 36], [216, 2150, 27, 36]]) },
{ thick: 2.5, belly: 8, roof: true, square: true, crown: 8, paint: [124, 146, 132], line: [[655, 547, 17, 3, 1], [669, 546, 18, 8, 1], [676, 547, 19, 31, 1], [697, 546, 20.5, 35, 1], [702, 557, 21, 51, 1], [712, 544, 22, 65, 1], [730, 545, 23.5, 69, 1], [760, 548, 25, 73, 1], [778, 550, 26.5, 65, 1], [790, 546, 27.5, 58, 1], [803, 544, 29, 59, 1], [810, 544, 30, 51, 1], [830, 545, 32.5, 43, 1], [844, 546, 34.5, 37, 1], [860, 549, 37, 29, 1], [873, 547, 39, 12]] },
  ],
  Expanse: [{ thick: 3.5, hollow: true, lip: 0.9, paint: [158, 178, 186], piers: [[353, 469, 383, 469, 6.5, 44, 7], [303, 469, 273, 469, 6.5, 44, 7], [353, 530, 382, 530, 6.5, 44, 7], [303, 530, 272, 530, 6.5, 44, 7]], line: [[328, 377, 45.6, 26, 1], [328, 465, 45.6, 26, 1], [328, 535, 45.6, 26, 1], [328, 623, 45.6, 26]] }],
};
// Big things the colours miss, as ovals [x, y, half width, half height, metres high (a guess)] on a picture 1024 wide.
const DOMES = { Expanse: [[886, 509, 143, 145, 20]] };

// A map's spans in the world: { ends: [{ x, y, z, half, nx, ny, open }], at(x, y): the deck's height there or null, ... }. x, y and half in cm.
export function spansOf(map, { x0, y0, size }) {
  return (SPANS[map] ?? []).map(s => {
    const px = size / 1024, raw = s.line.map(([x, y, z, half, open = 0]) => ({ x: x0 + x * px, y: y0 + y * px, z, half: half * px, open: !!open })), ends = [];
    raw.forEach((a, k) => {   // pieces of 14 m at most, so the walls follow the ground
      const b = raw[k + 1]; if (!b) { ends.push(a); return; }
      const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 1400); for (let i = 0; i < n; i++) { const f = i / n, mix = q => a[q] + (b[q] - a[q]) * f; ends.push({ x: mix('x'), y: mix('y'), z: mix('z'), half: mix('half'), open: a.open }); }
    });
    ends.forEach((e, k) => { const a = ends[s.square ? 0 : Math.max(0, k - 1)], b = ends[s.square ? ends.length - 1 : Math.min(ends.length - 1, k + 1)], l = Math.hypot(b.x - a.x, b.y - a.y) || 1; e.nx = -(b.y - a.y) / l; e.ny = (b.x - a.x) / l; });
    const reach = Math.max(...ends.map(e => e.half)), box = [Math.min(...ends.map(e => e.x)) - reach, Math.min(...ends.map(e => e.y)) - reach, Math.max(...ends.map(e => e.x)) + reach, Math.max(...ends.map(e => e.y)) + reach];
    const at = (x, y, more = 0) => {
      if (x < box[0] - more || y < box[1] - more || x > box[2] + more || y > box[3] + more) return null;
      let best = null, near = Infinity;
      for (let k = 0; k + 1 < ends.length; k++) {
        const a = ends[k], b = ends[k + 1], far = reach + more + 1500; if (Math.abs(x - a.x) > far || Math.abs(y - a.y) > far) continue;
        const dx = b.x - a.x, dy = b.y - a.y, f = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy); if (f < -0.02 || f > 1.02) continue;
        const c = clamp(f, 0, 1), off = Math.hypot(x - a.x - dx * c, y - a.y - dy * c); if (off <= a.half + (b.half - a.half) * c + more && off < near) { near = off; best = a.z + (b.z - a.z) * c; }
      }
      return best;
    };
    // The deck is painted on the map picture too, so the ground below it takes its look from the same distance outside the nearest edge.
    const total = ends.reduce((s, e, k) => k ? s + Math.hypot(e.x - ends[k - 1].x, e.y - ends[k - 1].y) : 0, 0);
    const covers = (x, y) => x > box[0] - 350 && y > box[1] - 350 && x < box[2] + 350 && y < box[3] + 350;
    const beside = (x, y, pad = 350) => {
      if (!covers(x, y)) return [x, y];
      let best = null, gone = 0;
      for (let k = 0; k + 1 < ends.length; k++) {
        const a = ends[k], b = ends[k + 1], l = Math.hypot(b.x - a.x, b.y - a.y) || 1, tx = (b.x - a.x) / l, ty = (b.y - a.y) / l, go = (x - a.x) * tx + (y - a.y) * ty, off = (x - a.x) * -ty + (y - a.y) * tx;
        if (go >= (k ? 0 : -pad) && go <= l + (k + 2 < ends.length ? 0 : pad)) { const side = a.half + (b.half - a.half) * clamp(go / l, 0, 1) + pad - Math.abs(off); if (side > 0 && (!best || Math.abs(off) < Math.abs(best.off))) best = { side, off, tx, ty, along: gone + go }; }
        gone += l;
      }
      if (!best) return [x, y];
      const { side, off, tx, ty, along } = best, end = Math.min(along, total - along) + pad, s = off < 0 ? -1 : 1, back = along < total / 2 ? -1 : 1;
      return end < side ? [x + tx * back * 2 * end, y + ty * back * 2 * end] : [x - ty * s * 2 * side, y + tx * s * 2 * side];
    };
    const ring = [...ends.map(e => [e.x + e.nx * e.half, e.y + e.ny * e.half]), ...ends.map(e => [e.x - e.nx * e.half, e.y - e.ny * e.half]).reverse()].map(([x, y]) => [(x - x0) / size, (y - y0) / size]);
    const piers = s.piers?.map(([ax, ay, bx, by, w, high, fall]) => [x0 + ax * size / 1024, y0 + ay * size / 1024, x0 + bx * size / 1024, y0 + by * size / 1024, w * size / 1024, high, fall]);
    return { ...s, piers, ends, at, beside, covers, ring, box };
  });
}
// The floor something stands on: the ground, or the deck above it when `z` (the height it was recorded at) is nearer to that.
// Without a height it is taken to be on the deck, except on a bridge that nobody was recorded on.
export function floorAt(spans, ground, x, y, z = null) {
  for (const s of spans) {
    if (s.roof) continue; const deck = s.at(x, y); if (deck == null) continue;
    return z == null ? (s.hollow ? ground : deck) : Math.abs(z - deck) < Math.abs(z - ground) ? deck : ground;
  }
  return ground;
}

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
// as it is); WALL a building's side, uv in metres along and up it; METAL and STONE the sides of a bridge or an old wall; LEAF a bush; FLAT just the colour.
export const TONED = 128, WALL = 192, METAL = 208, STONE = 224, LEAF = 64, FLAT = 255;
export function blockMesh({ blocks = [], bushes = [], spans = [] }, { sampleZ, x0, y0, size, colorAt, sun, first = 0, leaves = [58, 104, 74] }) {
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
  for (const s of spans) {   // a deck with open air or walls below it. Wall uv: metres along it, metres below its top
    const E = s.ends, uvAt = (x, y) => [(x - x0) / size, (y - y0) / size], crown = s.crown ?? 0, KIND = s.stone ? STONE : METAL, rough = (a, b) => Math.abs(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453) % 1;
    const side = E.map(e => [1, -1].map(k => { const x = e.x + e.nx * e.half * k, y = e.y + e.ny * e.half * k; return { x, y, z: e.z, low: Math.min(sampleZ(x, y), sampleZ(x + e.nx * 300 * k, y + e.ny * 300 * k)) - 2 }; }));
    const picture = (p, z, tone = 134) => put(p.x, p.y, z, ...uvAt(p.x, p.y), [tone, 0, 0, TONED]);
    const top = E.map((e, k) => [side[k][0], { x: e.x, y: e.y, z: e.z + crown * Math.min(1, e.half / 3000) }, side[k][1]].map(p => picture(p, p.z)));
    const mean = E.reduce((c, e) => colorAt(...uvAt(e.x + e.nx * e.half * 0.8, e.y + e.ny * e.half * 0.8)).map((v, i) => c[i] + v / E.length), [0, 0, 0]), rgb = s.paint ? mean.map((v, i) => v * 0.35 + s.paint[i] * 0.65) : mean;
    const skin = (f, kind = KIND) => [...rgb.map((v, i) => clamp(v * f * [1.03, 1, 0.98][i], 0, 255) | 0), kind], dark = skin(0.22, FLAT);
    // One upright face from p to q, darker toward its foot. above: how far each end stands over the deck. to: how low it goes, or null for the ground.
    const face = (p, q, from, l, tone, above = 0, to = null) => {
      const heads = [p.z + above, q.z + above], feet = [to == null ? p.low : p.z - to, to == null ? q.low : q.z - to], mid = [0, 1].map(k => to == null ? Math.max(feet[k], Math.min(heads[k], feet[k] + 9)) : feet[k]);
      const row = (z, f) => [put(p.x, p.y, z[0], from, heads[0] - z[0], skin(tone * f)), put(q.x, q.y, z[1], from + l, heads[1] - z[1], skin(tone * f))];
      const [a, b] = row(heads, 1.08), [c, d] = row(mid, to == null ? 0.88 : 0.8); quad(a, b, d, c); if (to == null) { const [e, g] = row(feet, 0.42); quad(c, d, g, e); }
    };
    const tone = (nx, ny) => 0.7 + 0.4 * facing(nx, ny), along = [0, 0];
    // Stone: a row of pillars standing out from the wall, broken off at different heights.
    const pillars = (p, q, nx, ny, l, from, to) => {
      const n = Math.max(1, Math.round(l / 8)), tx = (q.x - p.x) / l, ty = (q.y - p.y) / l, at = (f, out) => ({ x: p.x + (q.x - p.x) * f + nx * out * 100, y: p.y + (q.y - p.y) * f + ny * out * 100, z: p.z + (q.z - p.z) * f, low: p.low + (q.low - p.low) * f });
      for (let i = 0; i < n; i++) {
        const w = 1 / n, f = i * w, seed = from + i * 7.3, up = to == null ? 0.5 + 2.6 * rough(seed, p.x * 0.01) ** 2 : 0.6, A = at(f, 0), B = at(f + 0.1 * w, 1.5), C = at(f + 0.68 * w, 1.5), D = at(f + 0.78 * w, 0), F = at(f + w, 0), u = from + f * l, len = l / n;
        const slant = [nx * 0.75 - tx * 0.0066, ny * 0.75 - ty * 0.0066], other = [nx * 0.75 + tx * 0.0066, ny * 0.75 + ty * 0.0066];
        face(A, B, u, 1.7, tone(...slant), up, to); face(B, C, u + 1.7, len * 0.58, tone(nx, ny), up, to); face(C, D, u + 1.7 + len * 0.58, 1.7, tone(...other), up, to); face(D, F, u + len * 0.8, len * 0.22, tone(nx, ny) * 0.72, 0, to);
        const G = at(f + 0.1 * w, -1.3), H = at(f + 0.68 * w, -1.3), cap = [B, C, H, G].map(e => picture(e, e.z + up, 150)); quad(...cap);
        face(H, G, u, len * 0.58, tone(-nx, -ny), up, 0); face(D, H, u, 2, tone(...other), up, 0); face(G, A, u, 2, tone(...slant), up, 0);
      }
    };
    for (let k = 0; k + 1 < E.length; k++) {
      const [a, b] = [top[k], top[k + 1]], open = E[k].open; quad(a[0], a[1], b[1], b[0]); quad(a[1], a[2], b[2], b[1]);
      [0, 1].forEach(n => {
        const p = side[k][n], q = side[k + 1][n], w = n ? -1 : 1, l = Math.max(0.1, Math.hypot(q.x - p.x, q.y - p.y) / 100), nx = E[k].nx * w, ny = E[k].ny * w, to = open ? s.thick : null;
        if (s.stone) pillars(p, q, nx, ny, l, along[n], to); else face(p, q, along[n], l, tone(nx, ny), s.lip ?? 0, to);
        along[n] += l;
      });
      if (open) {   // the underside, hanging lower along the middle like a girder
        const keel = e => put(e.x, e.y, e.z - (s.belly ?? s.thick * (s.hollow ? 1.8 : 1)), 0, 0, dark), rim = e => put(e.x, e.y, e.z - s.thick, 0, 0, skin(0.34, FLAT)); [0, 1].forEach(n => quad(rim(side[k][n]), keel(E[k]), keel(E[k + 1]), rim(side[k + 1][n])));
      }
      if (k && !s.hollow && !s.roof && open !== E[k - 1].open) { const [p, q] = side[k]; face({ ...p, z: p.z - s.thick }, { ...q, z: q.z - s.thick }, 0, E[k].half / 50, 0.42); }
    }
    for (const k of [0, E.length - 1]) { const [p, q] = side[k], out = k ? 1 : -1; face(p, q, 0, E[k].half / 50, tone(E[k].ny * out, -E[k].nx * out), 0, s.hollow || s.roof ? s.thick : null); }
    for (const [ax, ay, bx, by, wide, high, fall] of s.piers ?? []) {   // a leg beside the deck, from [ax, ay] at the deck out to [bx, by], falling away outward
      const l = Math.hypot(bx - ax, by - ay), nx = -(by - ay) / l, ny = (bx - ax) / l, spot = (x, y, w, z) => ({ x: x + nx * wide * w, y: y + ny * wide * w, z, low: sampleZ(x, y) - 2 }), c = [spot(ax, ay, 1, high), spot(bx, by, 1, high - fall), spot(bx, by, -1, high - fall), spot(ax, ay, -1, high)];
      quad(...c.map(e => picture(e, e.z, 140))); c.forEach((p, k) => { const q = c[(k + 1) % 4], m = Math.hypot(q.x - p.x, q.y - p.y); face(p, q, 0, m / 100, 1.15 * tone((q.y - p.y) / m * -1, (q.x - p.x) / m)); });
    }
  }
  // A bush: a few round tufts close together, each a dome of seven sides, darker toward the ground and away from the sun. uv: metres, for the leaves.
  for (const [u, v, wide] of bushes) {
    const [x, y] = at(u, v), any = k => { const q = Math.sin(u * 7919 + v * 104729 + k * 37.7) * 43758.5453; return q - Math.floor(q); }, n = wide > 2.6 ? 3 : 2;
    for (let q = 0; q < n; q++) {
      const turn = any(q) * 6.28, off = wide * 24 * (q ? 1 : 0.35), r = wide * 50 * (0.52 + any(q + 5) * 0.2), h = r / 100 * (0.95 + any(q + 9) * 0.35), cx = x + Math.cos(turn) * off, cy = y + Math.sin(turn) * off, z = sampleZ(cx, cy), g = 0.82 + any(q + 13) * 0.36, warm = (any(q + 17) - 0.5) * 16;
      const shade = f => [clamp((leaves[0] + warm) * g * f, 0, 255) | 0, clamp(leaves[1] * g * f, 0, 255) | 0, clamp((leaves[2] - warm) * g * f, 0, 255) | 0, LEAF], spot = (a, w, up, f) => put(cx + Math.cos(a) * r * w, cy + Math.sin(a) * r * w, z + h * up, (cx + Math.cos(a) * r * w) / 100, (cy + Math.sin(a) * r * w) / 100, shade(f));
      const tip = spot(0, 0, 1, 1.32), low = [], mid = []; for (let k = 0; k < 7; k++) { const a = turn + k * Math.PI / 3.5, f = facing(Math.cos(a), Math.sin(a)), rough = 0.9 + any(q * 7 + k + 20) * 0.22; low.push(spot(a, rough, -0.12, 0.5 + 0.12 * f)); mid.push(spot(a + 0.2, 0.74 * rough, 0.66, 0.98 + 0.3 * f)); }
      for (let k = 0; k < 7; k++) { const j = (k + 1) % 7; quad(low[k], low[j], mid[j], mid[k]); index.push(mid[k], mid[j], tip); }
    }
  }
  return { pos, uv, col, index };
}

// Where the picture marks bushes: [[u, v, metres across], ...], about one per 3 m.
export function findBushes(rgba, n, size, leaf = isBush) {
  const px = size / 100 / n, cell = Math.max(2, Math.round(3 / px)), out = [], across = Math.ceil(n / cell), full = new Uint8Array(across * across);
  for (let q = 0; q < across; q++) for (let p = 0; p < across; p++) {
    const j = q * cell, i = p * cell; let c = 0, x = 0, y = 0;
    for (let b = j; b < Math.min(n, j + cell); b++) for (let a = i; a < Math.min(n, i + cell); a++) { const k = (b * n + a) * 4; if (leaf(rgba[k], rgba[k + 1], rgba[k + 2])) { c++; x += a + 0.5; y += b + 0.5; } }
    if (c > cell * cell * 0.3) { full[q * across + p] = 1; out.push([x / c / n, y / c / n, Math.sqrt(c) * px * 1.25]); }
  }
  // Some maps draw the middle of a bush in another colour than its edge: a small gap with leaves on both sides is bush too.
  const near = (p, q, dx, dy) => [1, 2, 3].some(d => { const a = p + dx * d, b = q + dy * d; return a >= 0 && b >= 0 && a < across && b < across && full[b * across + a]; });
  for (let q = 0; q < across; q++) for (let p = 0; p < across; p++) if (!full[q * across + p] && near(p, q, 1, 0) && near(p, q, -1, 0) && near(p, q, 0, 1) && near(p, q, 0, -1)) out.push([(p + 0.5) * cell / n, (q + 0.5) * cell / n, cell * px]);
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
// clean: false when the ground gets another picture, so this one needn't be cleaned.
export function readMap({ rgba, n, points = [], x0, y0, size, map, known = null, clean = true }) {
  const small = shrink(rgba, n), spans = spansOf(map, { x0, y0, size }), inSpan = b => { const u = b.ring.reduce((s, p) => s + p[0], 0) / b.ring.length, v = b.ring.reduce((s, p) => s + p[1], 0) / b.ring.length; return spans.some(s => s.at(x0 + u * size, y0 + v * size, 300) != null); };
  const domes = (DOMES[map] ?? []).map(([x, y, w, h, high]) => ({ ring: Array.from({ length: 36 }, (_, k) => [(x + Math.cos(k * Math.PI / 18) * w) / 1024, (y + Math.sin(k * Math.PI / 18) * h) / 1024]).filter(([u]) => u <= 1).map(p => p), wide: w * size / 102400, built: false, hill: true, steep: false, high }));
  const inDome = b => domes.some(d => inRing(d.ring, ...b.ring[0]));
  const blocks = known ?? [...findBlocks(small.rgba, small.n, points, { x0, y0, size, map }).filter(b => !inSpan(b) && !inDome(b)), ...domes], found = findBushes(small.rgba, small.n, size, MAPS[map]?.leaf);
  // No leaves on a deck, a dome or a roof.
  const bushes = found.filter(([u, v]) => !spans.some(s => s.at(x0 + u * size, y0 + v * size, 300) != null) && !blocks.some(b => inRing(b.ring, u, v)));
  return { blocks, bushes, rgba: clean ? cleanPicture(rgba, n) : rgba };
}
