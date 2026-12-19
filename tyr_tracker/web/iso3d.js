// 3D isometric view of the match (no dependencies): lit terrain from the measured elevation, tanks
// with a hull, turret and gun, shell arcs and ability domes, on a canvas. Terrain, raised blocks and
// tanks are depth-sorted together (painter's algorithm), so a tank behind a block is hidden by it.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, f) => a + (b - a) * f;
const N = 48;                  // terrain grid: N x N quads; the minimap is mapped onto them as a real picture
export const ISO_DEFAULT = { yaw: -38, tilt: 48, zoom: 1, panX: 0, panY: 0, zScale: 2 };
const LIGHT = (() => { const l = Math.hypot(0.55, 0.75, 1.0); return [-0.55 / l, -0.75 / l, 1.0 / l]; })();   // from the north-west, above

// Which coarse cells are "raised blocks": ground no tank ever touched that tanks drove right around.
// A cell group counts only when every cell around it was driven and it is a few cells across, so open ground nobody
// happened to cross does not become a false pillar. This is an estimate, labelled so in the page.
export function findBlocks(driven, G) {
  const seen = new Uint8Array(G * G), blocks = [];
  for (let start = 0; start < G * G; start++) {
    if (driven[start] || seen[start]) continue;
    const comp = [], stack = [start]; seen[start] = 1; let edge = false;
    while (stack.length) {
      const c = stack.pop(); comp.push(c);
      const i = c % G, j = (c - i) / G;
      if (i === 0 || j === 0 || i === G - 1 || j === G - 1) edge = true;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= G || b >= G) continue;
        const k = b * G + a; if (!driven[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    if (edge || comp.length < 3 || comp.length > 16) continue;
    // Every cell touching the group (including diagonals) must have been driven.
    let ringDriven = true; const inComp = new Set(comp);
    for (const c of comp) { const i = c % G, j = (c - i) / G; for (let dj = -1; dj <= 1 && ringDriven; dj++) for (let di = -1; di <= 1; di++) { const k = (j + dj) * G + i + di; if (!inComp.has(k) && !driven[k]) { ringDriven = false; break; } } }
    if (ringDriven) blocks.push(...comp);
  }
  return blocks;
}

// A cached height grid plus the minimap colours, built once per match.
export function buildIsoTerrain(elev, fit, image) {
  if (!fit) return null;
  const size = fit.size || 80000;
  // The same world square maps.js plot() draws the minimap over: from (-fit.x, -fit.y) * size, `size` wide, +Y down.
  const x0 = -fit.x * size, y0 = -fit.y * size, cellW = size / N;
  const zMin = elev?.z_min ?? 0, zMax = elev?.z_max ?? 10, zMid = (zMin + zMax) * 0.5, zSpan = Math.max(1, zMax - zMin);
  let tex = null, texImg = null;
  if (image?.width) {
    try {
      const c = document.createElement('canvas'); c.width = N + 1; c.height = N + 1;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0, N + 1, N + 1);
      tex = g.getImageData(0, 0, N + 1, N + 1).data;       // one colour per grid point, for blocks and the no-picture fallback
      const side = Math.min(1024, image.width), big = document.createElement('canvas'); big.width = side; big.height = side;
      big.getContext('2d').drawImage(image, 0, 0, side, side); texImg = big;
    } catch { tex = null; texImg = null; }
  }
  const zGrid = new Float32Array((N + 1) * (N + 1)), hasGrid = new Uint8Array((N + 1) * (N + 1));
  const G = clamp(Math.round(size / 1500), 24, 72), gcell = size / G, drivenC = new Uint8Array(G * G);
  let blocks = [];
  if (elev?.points?.length) {
    const searchR = Math.max(cellW * 2.4, (elev.cell_cm || 500) * 3.0), searchR2 = searchR * searchR, sigma2 = 2 * (searchR * 0.5) ** 2;
    const bsz = searchR, bn = Math.max(2, Math.ceil(size / bsz) + 2), buckets = Array.from({ length: bn * bn }, () => []);
    for (const [wx, wy, wz] of elev.points) {
      const bx = clamp(Math.floor((wx - x0) / bsz), 0, bn - 1), by = clamp(Math.floor((wy - y0) / bsz), 0, bn - 1);
      buckets[by * bn + bx].push(wx, wy, wz);
      const qi = Math.floor((wx - x0) / gcell), qj = Math.floor((wy - y0) / gcell);
      if (qi >= 0 && qi < G && qj >= 0 && qj < G) drivenC[qj * G + qi] = 1;
    }
    blocks = findBlocks(drivenC, G);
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
    for (let pass = 0; pass < 12; pass++) {
      let changed = false; const next = new Float32Array(zGrid);
      for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
        const idx = j * (N + 1) + i; if (!Number.isNaN(zGrid[idx])) continue;
        let s = 0, c = 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x > N || y > N) continue; const v = zGrid[y * (N + 1) + x]; if (!Number.isNaN(v)) { s += v; c++; } }
        if (c) { next[idx] = s / c; changed = true; }
      }
      zGrid.set(next); if (!changed) break;
    }
    for (let k = 0; k < zGrid.length; k++) if (Number.isNaN(zGrid[k])) zGrid[k] = zMid;
    const sm = new Float32Array(zGrid);
    for (let j = 1; j < N; j++) for (let i = 1; i < N; i++) { const idx = j * (N + 1) + i; sm[idx] = (zGrid[idx] * 4 + zGrid[idx - 1] + zGrid[idx + 1] + zGrid[idx - N - 1] + zGrid[idx + N + 1]) / 8; }
    zGrid.set(sm);
  } else zGrid.fill(zMid);
  const sampleZ = (wx, wy) => {
    const gx = clamp((wx - x0) / cellW, 0, N - 0.001), gy = clamp((wy - y0) / cellW, 0, N - 0.001), i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
    const a = zGrid[j * (N + 1) + i], b = zGrid[j * (N + 1) + i + 1], c = zGrid[(j + 1) * (N + 1) + i], d = zGrid[(j + 1) * (N + 1) + i + 1];
    return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
  };
  return { x0, y0, size, cellW, zMin, zMax, zMid, zSpan, zGrid, hasGrid, blocks, G, gcell, tex, texImg, sampleZ };
}

const rgbCache = new Map();
const rgbOf = (g, css) => {
  let v = rgbCache.get(css); if (v) return v;
  g.fillStyle = '#000'; g.fillStyle = css; const s = g.fillStyle;
  v = /^#/.test(s) ? [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)) : (s.match(/[\d.]+/g) ?? [128, 128, 128]).slice(0, 3).map(Number);
  rgbCache.set(css, v); return v;
};
const shade = (rgb, f, a = 1) => `rgba(${clamp(Math.round(rgb[0] * f), 0, 255)},${clamp(Math.round(rgb[1] * f), 0, 255)},${clamp(Math.round(rgb[2] * f), 0, 255)},${a})`;

export function drawIsoFrame({ g, w, h, ratio, terrain, cam, t, P, shots, abilities, colors, pos, orientAt, hpAt, inWindow, view, mark, spotColor, focus }) {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  const bg = g.createRadialGradient(w * 0.5, h * 0.46, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
  bg.addColorStop(0, '#16222b'); bg.addColorStop(1, '#0a1013');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  if (!terrain) {
    g.fillStyle = '#a3b1b0'; g.font = '500 13px sans-serif'; g.textAlign = 'center'; g.fillText('No map fit data available for 3D view.', w / 2, h / 2); g.textAlign = 'left'; return;
  }
  const { x0, y0, size, cellW, zMin, zMid, zSpan, zGrid, hasGrid, blocks, G, gcell, tex, texImg, sampleZ } = terrain;
  const yaw = (cam.yaw ?? ISO_DEFAULT.yaw) * Math.PI / 180, tilt = clamp(cam.tilt ?? ISO_DEFAULT.tilt, 16, 80) * Math.PI / 180;
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw), sinT = Math.sin(tilt), cosT = Math.cos(tilt);
  const baseScale = (Math.min(w, h) * 0.9 / size) * (cam.zoom ?? 1);
  const zScale = cam.zScale ?? ISO_DEFAULT.zScale, zExag = zScale * 100;
  const cxW = x0 + size * 0.5, cyW = y0 + size * 0.5, ox = w * 0.5 + (cam.panX ?? 0), oy = h * 0.5 + (cam.panY ?? 0);
  // World (cm, cm, metres) -> [screen x, screen y, depth]; a larger depth is nearer the viewer.
  const proj = (wx, wy, zm) => {
    const dx = wx - cxW, dy = wy - cyW, dz = (zm - zMid) * zExag, rx = dx * cosY - dy * sinY, ry = dx * sinY + dy * cosY;
    return [ox + rx * baseScale, oy + (ry * sinT - dz * cosT) * baseScale, ry];
  };
  const W1 = N + 1, vx = new Float32Array(W1 * W1), vy = new Float32Array(W1 * W1), vz = new Float32Array(W1 * W1);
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

  // One list, sorted back to front: terrain quads, raised blocks and tanks.
  const items = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const i0 = j * W1 + i; items.push([(vz[i0] + vz[i0 + 1] + vz[i0 + N + 2] + vz[i0 + N + 1]) * 0.25, 0, i, j]); }
  const blockH = clamp(zSpan * 0.1, 2.5, 5);
  for (const c of blocks) { const ci = c % G, cj = (c - ci) / G, wx = x0 + (ci + 0.5) * gcell, wy = y0 + (cj + 0.5) * gcell; items.push([(wx - cxW) * sinY + (wy - cyW) * cosY + gcell * 0.5, 1, ci, cj]); }
  const tanks = [];
  for (const p of P) {
    if (p.died != null && t >= p.died) continue;
    const here = pos(p, t); if (!here) continue;
    const ori = orientAt(p, t), ry = proj(here.x, here.y, 0)[2];
    const tk = { p, here, ori, ry }; tanks.push(tk); items.push([ry + cellW * 1.2, 2, tk]);
  }
  items.sort((a, b) => a[0] - b[0]);

  const drawQuad = (i, j) => {
    const i0 = j * W1 + i, i1 = i0 + 1, i2 = i0 + N + 2, i3 = i0 + N + 1;
    const zAvg = (zGrid[i0] + zGrid[i1] + zGrid[i2] + zGrid[i3]) * 0.25, f = clamp((zAvg - zMin) / zSpan, 0, 1);
    // Surface normal from the height differences (x east, y south, z up), lit from the north-west.
    const dzdx = ((zGrid[i1] + zGrid[i2]) - (zGrid[i0] + zGrid[i3])) * 0.5 / (cellW / 100), dzdy = ((zGrid[i3] + zGrid[i2]) - (zGrid[i0] + zGrid[i1])) * 0.5 / (cellW / 100);
    const nx = -dzdx * zScale, ny = -dzdy * zScale, nl = Math.hypot(nx, ny, 1), lit = clamp(0.5 + 0.62 * ((nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / nl), 0.34, 1.3);
    const known = hasGrid[i0] + hasGrid[i1] + hasGrid[i2] + hasGrid[i3] > 0;
    const ex = f < 0.5 ? [lerp(40, 140, f * 2), lerp(96, 156, f * 2), lerp(190, 176, f * 2)] : [lerp(140, 240, (f - 0.5) * 2), lerp(156, 168, (f - 0.5) * 2), lerp(176, 70, (f - 0.5) * 2)];
    const path = () => { g.beginPath(); g.moveTo(vx[i0], vy[i0]); g.lineTo(vx[i1], vy[i1]); g.lineTo(vx[i2], vy[i2]); g.lineTo(vx[i3], vy[i3]); g.closePath(); };
    if (texImg) {   // the minimap, laid onto the quad (an affine map of its own square), then tinted by height and lit
      const sw = texImg.width / N, sh = texImg.height / N;
      g.save();   // clip to the quad, grown by a pixel so neighbouring pictures overlap and no seam shows
      { const cx = (vx[i0] + vx[i1] + vx[i2] + vx[i3]) / 4, cy = (vy[i0] + vy[i1] + vy[i2] + vy[i3]) / 4; g.beginPath();
        [i0, i1, i2, i3].forEach((k, n) => { const dx = vx[k] - cx, dy = vy[k] - cy, d = Math.hypot(dx, dy) || 1, x = vx[k] + dx / d * 0.9, y = vy[k] + dy / d * 0.9; n ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.clip(); }
      g.transform(vx[i1] - vx[i0], vy[i1] - vy[i0], vx[i3] - vx[i0], vy[i3] - vy[i0], vx[i0], vy[i0]);
      g.drawImage(texImg, i * sw, j * sh, sw, sh, -0.02, -0.02, 1.04, 1.04);
      g.restore();
      path(); g.fillStyle = `rgba(${Math.round(ex[0])},${Math.round(ex[1])},${Math.round(ex[2])},${known ? 0.24 : 0.08})`; g.fill();
      path(); g.fillStyle = lit < 1 ? `rgba(0,0,0,${((1 - lit) * 0.85).toFixed(3)})` : `rgba(255,255,255,${((lit - 1) * 0.55).toFixed(3)})`; g.fill();
      return;
    }
    const R = ex[0], G2 = ex[1], B = ex[2];
    g.fillStyle = `rgb(${clamp(Math.round(R * lit), 0, 255)},${clamp(Math.round(G2 * lit), 0, 255)},${clamp(Math.round(B * lit), 0, 255)})`;
    g.strokeStyle = g.fillStyle; g.lineWidth = 0.6; path(); g.fill(); g.stroke();
  };
  const drawBlock = (ci, cj) => {
    const wxA = x0 + ci * gcell, wxB = wxA + gcell, wyA = y0 + cj * gcell, wyB = wyA + gcell, base = sampleZ(wxA + gcell / 2, wyA + gcell / 2);
    const cs = [[wxA, wyA], [wxB, wyA], [wxB, wyB], [wxA, wyB]], bot = cs.map(([x, y]) => proj(x, y, base)), top = cs.map(([x, y]) => proj(x, y, base + blockH));
    const sides = [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([nx, ny], k) => ({ k, n: (k + 1) % 4, f: 0.5 + 0.5 * (nx * LIGHT[0] + ny * LIGHT[1]) * 1.4, d: (bot[k][2] + bot[(k + 1) % 4][2]) / 2 })).sort((a, b) => a.d - b.d);
    const ti = (Math.round((cj + 0.5) * gcell / cellW) * W1 + Math.round((ci + 0.5) * gcell / cellW)) * 4, tc = tex ? [tex[ti], tex[ti + 1], tex[ti + 2]] : [90, 104, 112];
    for (const s of sides) {
      const f = clamp(s.f, 0.28, 0.9) * 0.78; g.fillStyle = `rgb(${Math.round(tc[0] * f)},${Math.round(tc[1] * f)},${Math.round(tc[2] * f)})`;
      g.beginPath(); g.moveTo(bot[s.k][0], bot[s.k][1]); g.lineTo(bot[s.n][0], bot[s.n][1]); g.lineTo(top[s.n][0], top[s.n][1]); g.lineTo(top[s.k][0], top[s.k][1]); g.closePath(); g.fill();
    }
    g.fillStyle = `rgb(${Math.min(255, Math.round(tc[0] * 1.05))},${Math.min(255, Math.round(tc[1] * 1.05))},${Math.min(255, Math.round(tc[2] * 1.05))})`; g.beginPath(); g.moveTo(top[0][0], top[0][1]); for (let k = 1; k < 4; k++) g.lineTo(top[k][0], top[k][1]); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 0.6; g.stroke();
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

  const overlay = [];   // labels and health bars, drawn last so a tank behind a block can still be read
  const drawTank = tk => {
    const { p, here, ori } = tk, col = colors[p.side], rgb = rgbOf(g, col);
    const gz = sampleZ(here.x, here.y), tz = ori?.z != null ? Math.max(gz - 0.5, ori.z) : gz, air = tz - gz > 3.5;
    const k = Math.max(1, 9 / (780 * baseScale)), tc = p.tclass;                 // keep every tank at least ~18 px long
    const hL = (tc === 'Heavy' ? 880 : tc === 'Light' ? 680 : 780) * k, hW = (tc === 'Heavy' ? 540 : tc === 'Light' ? 380 : 460) * k;
    const hH = (tc === 'Heavy' ? 2.6 : tc === 'Light' ? 1.8 : 2.2) * Math.min(k, 1.6), hull = ((ori?.hull ?? 0) * Math.PI) / 180;
    const gp = proj(here.x, here.y, gz), tp = proj(here.x, here.y, tz);
    g.fillStyle = 'rgba(0,0,0,.42)'; g.beginPath(); g.ellipse(gp[0], gp[1], hL * baseScale * 1.05, hL * baseScale * 1.05 * sinT * 0.8, 0, 0, 7); g.fill();
    if (inWindow(p.line?.spotted, t)) { g.save(); g.strokeStyle = spotColor; g.globalAlpha = .8; g.lineWidth = 1.4; g.setLineDash([4, 3]); g.beginPath(); g.ellipse(gp[0], gp[1], hL * baseScale * 1.7, hL * baseScale * 1.7 * sinT, 0, 0, 7); g.stroke(); g.restore(); }
    if (p.name === focus) { g.save(); g.strokeStyle = '#fff'; g.globalAlpha = .9; g.lineWidth = 1.6; g.beginPath(); g.ellipse(gp[0], gp[1], hL * baseScale * 1.35, hL * baseScale * 1.35 * sinT, 0, 0, 7); g.stroke(); g.restore(); }
    if (air) { g.save(); g.strokeStyle = col; g.globalAlpha = .55; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(gp[0], gp[1]); g.lineTo(tp[0], tp[1]); g.stroke(); g.restore(); }
    const outline = [[hL, -hW * 0.5], [hL * 0.6, -hW], [-hL * 0.9, -hW], [-hL, -hW * 0.78], [-hL, hW * 0.78], [-hL * 0.9, hW], [hL * 0.6, hW], [hL, hW * 0.5]];
    prism(here.x, here.y, hull, outline, tz, tz + hH, rgb);
    // A bright wedge on the nose, so the heading reads at a glance.
    const nose = [[hL * 0.96, 0], [hL * 0.5, -hW * 0.34], [hL * 0.5, hW * 0.34]], cs = Math.cos(hull), sn = Math.sin(hull);
    g.fillStyle = 'rgba(255,255,255,.82)'; g.beginPath();
    nose.forEach(([lx, ly], i) => { const q = proj(here.x + lx * cs - ly * sn, here.y + lx * sn + ly * cs, tz + hH + 0.02); i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); }); g.closePath(); g.fill();
    // Turret and gun.
    const turRad = ((ori?.turret ?? ori?.hull ?? 0) * Math.PI) / 180, pitch = ((ori?.pitch ?? 0) * Math.PI) / 180;
    const tr = hW * 0.62, tOutline = Array.from({ length: 10 }, (_, i) => { const a = i / 10 * Math.PI * 2; return [Math.cos(a) * tr * 1.15, Math.sin(a) * tr]; });
    const tz1 = tz + hH, tH = hH * 0.55;
    const barrelLen = hL * 1.9, bz0 = tz1 + tH * 0.55, bx = here.x + Math.cos(turRad) * Math.cos(pitch) * barrelLen, by = here.y + Math.sin(turRad) * Math.cos(pitch) * barrelLen, bz1 = bz0 + Math.sin(pitch) * barrelLen / 100;
    const b0 = proj(here.x, here.y, bz0), b1 = proj(bx, by, bz1), barrelBehind = (b1[2] < b0[2]);
    const drawBarrel = () => { g.lineCap = 'round'; g.strokeStyle = 'rgba(0,0,0,.75)'; g.lineWidth = 4; g.beginPath(); g.moveTo(b0[0], b0[1]); g.lineTo(b1[0], b1[1]); g.stroke(); g.strokeStyle = '#e8eef0'; g.lineWidth = 2; g.beginPath(); g.moveTo(b0[0], b0[1]); g.lineTo(b1[0], b1[1]); g.stroke(); };
    if (barrelBehind) drawBarrel();
    prism(here.x, here.y, turRad, tOutline, tz1, tz1 + tH, rgb, 1.18);
    if (!barrelBehind) drawBarrel();
    const tBase = proj(here.x, here.y, tz1 + tH);
    overlay.push({ p, x: tBase[0], y: tBase[1] - 9, r: hL * baseScale });
    mark({ px: tBase[0], py: tBase[1], tank: p });
  };

  for (const it of items) { if (it[1] === 0) drawQuad(it[2], it[3]); else if (it[1] === 1) drawBlock(it[2], it[3]); else drawTank(it[2]); }

  // Ability domes, smoke, and deployed bushes, over the scene.
  if (view.abilities) {
    for (const a of abilities) {
      if (a.t > t || (a.end != null && t > a.end) || (a.end == null && t - a.t > 20) || a.x == null) continue;
      const isBubble = a.kind === 'bubble', isBush = a.kind === 'bush';
      const worldR = isBubble ? 2800 * (a.scale ?? 1) : isBush ? 900 : 2200;
      const cp = proj(a.x, a.y, a.z != null ? a.z / 100 : sampleZ(a.x, a.y)), rad = Math.max(isBush ? 6 : 8, worldR * baseScale), fade = a.end != null ? clamp((a.end - t) / 1.5, 0, 1) : 1;
      g.save(); g.globalAlpha = fade * (isBubble ? 0.26 : isBush ? 0.34 : 0.36);
      const gr = g.createRadialGradient(cp[0] - rad * 0.25, cp[1] - rad * 0.45, 2, cp[0], cp[1] - rad * 0.2, rad);
      gr.addColorStop(0, isBubble ? '#bae6fd' : isBush ? '#4ade80' : '#e2e8f0');
      gr.addColorStop(1, isBubble ? 'rgba(56,189,248,.06)' : isBush ? 'rgba(22,163,74,.08)' : 'rgba(148,163,184,.05)');
      g.fillStyle = gr; g.beginPath(); g.arc(cp[0], cp[1] - rad * 0.22, rad, 0, 7); g.fill(); g.restore();
    }
  }
  // Shell arcs: use real 3D z0/z_mid/z1 from Extractor v13 replays when present, else ground estimate.
  if (view.shots) {
    for (const s of shots) {
      if (s.t > t || t - s.end > 1.25 || s.x0 == null || s.x1 == null) continue;
      const frac = clamp((t - s.t) / Math.max(0.05, s.end - s.t), 0, 1), fade = t <= s.end ? 1 : 1 - (t - s.end) / 1.25;
      const has3d = s.z0 != null && s.z1 != null;
      const z0 = has3d ? s.z0 / 100 : ((s.shooter ? orientAt(s.shooter, s.t)?.z : null) ?? sampleZ(s.x0, s.y0)) + 2.2;
      const z1 = has3d ? s.z1 / 100 : sampleZ(s.x1, s.y1) + 1.8;
      // Quadratic Bezier control Z that passes through z_mid at t=0.5 (or adds a visual arc on 2D replays).
      const zMid = has3d && s.z_mid != null ? s.z_mid / 100 : (z0 + z1) * 0.5 + (has3d ? 0 : Math.min(8, Math.hypot(s.x1 - s.x0, s.y1 - s.y0) / 7000));
      const zCtrl = 2 * zMid - 0.5 * (z0 + z1);
      const qz = u => (1 - u) * (1 - u) * z0 + 2 * (1 - u) * u * zCtrl + u * u * z1;
      const ex = lerp(s.x0, s.x1, frac), ey = lerp(s.y0, s.y1, frac);
      const ez = qz(frac), em = qz(frac * 0.5);
      const p0 = proj(s.x0, s.y0, z0), pm = proj((s.x0 + ex) * 0.5, (s.y0 + ey) * 0.5, em), p1 = proj(ex, ey, ez);
      const col = s.outcome === 'hit' ? '#f87171' : s.outcome === 'deflect' ? '#fbbf24' : '#94a3b8';
      g.save(); g.globalAlpha = fade * (s.outcome === 'miss' ? 0.55 : 0.95); g.strokeStyle = col; g.lineWidth = s.outcome === 'hit' ? 2.2 : 1.5;
      g.beginPath(); g.moveTo(p0[0], p0[1]); g.quadraticCurveTo(pm[0], pm[1], p1[0], p1[1]); g.stroke();
      if (t >= s.end) { g.fillStyle = col; g.beginPath(); g.arc(p1[0], p1[1], s.outcome === 'hit' ? 4.2 : 3.2, 0, 7); g.fill(); mark({ px: p1[0], py: p1[1], shot: s }); }
      g.restore();
    }
  }
  // Health bars and labels last. Nearer tanks get the first claim on space; a label that would sit on another is skipped (hover shows it).
  const placed = [], font = '600 11px system-ui, "Segoe UI", sans-serif';
  g.font = font; g.textAlign = 'center';
  overlay.sort((a, b) => (b.p.me - a.p.me) || ((b.p.name === focus) - (a.p.name === focus)) || (b.y - a.y));
  for (const o of overlay) {
    const hp = hpAt(o.p, t);
    if (hp != null && o.p.maxHp) { const f = clamp(hp / o.p.maxHp, 0, 1); g.fillStyle = 'rgba(0,0,0,.65)'; g.fillRect(o.x - 11, o.y, 22, 3.2); g.fillStyle = f > .5 ? '#4ade80' : f > .25 ? '#fbbf24' : '#f87171'; g.fillRect(o.x - 11, o.y, 22 * f, 3.2); }
    if (view.labels === 'none') continue;
    const text = view.labels === 'player' ? o.p.name : o.p.tank, tw = g.measureText(text).width, box = [o.x - tw / 2 - 2, o.y - 15, o.x + tw / 2 + 2, o.y - 1];
    if (placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    placed.push(box); g.lineWidth = 3; g.strokeStyle = 'rgba(8,12,14,.85)'; g.strokeText(text, o.x, o.y - 4); g.fillStyle = '#fff'; g.fillText(text, o.x, o.y - 4);
  }
  g.textAlign = 'left';
  // A compass: which way north (map up) points in this view.
  const cx = 34, cy = 40, nxs = sinY, nys = -cosY * sinT, nl = Math.hypot(nxs, nys) || 1;
  g.save(); g.strokeStyle = 'rgba(163,177,176,.55)'; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, 17, 0, 7); g.stroke();
  g.strokeStyle = '#e9efec'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx - nxs / nl * 8, cy - nys / nl * 8); g.lineTo(cx + nxs / nl * 12, cy + nys / nl * 12); g.stroke();
  g.fillStyle = '#e9efec'; g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('N', cx + nxs / nl * 23, cy + nys / nl * 23 + 3.5); g.restore();
}
