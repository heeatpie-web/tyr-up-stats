// Drawing on the minimap: routes, heat, squares and markers, on a canvas.
import { el, css, state } from './core.js';

const load = src => new Promise(done => { const i = new Image(); i.onload = () => done(i); i.onerror = () => done(null); i.src = src; });
// The finer pictures are large (4096 px), so they are read and unpacked off the page's own thread: null when this copy of the app has none.
const packed = src => fetch(src).then(r => (r.status === 200 ? r.blob() : null)).catch(() => null), unpack = file => file.then(b => b && createImageBitmap(b)).catch(() => null);
// A map's picture, there at once. `finer` promises the sharper one drawn from it (same frame, no grid or height lines) and puts it in `sharp` (null: there is none);
// `ground()` reads the same without its bushes, for the 3D view, which stands its own there. Rocks and buildings are always traced from the plain picture.
// Only the map looked at last is kept: unpacked, a sharp picture is 64 MB.
let images = {};
export const loadImage = name => (images[name] ? images : images = {})[name] ??= load(`/img/minimap/${name}.png`).then(i => {
  // The ground is fetched ahead, still packed: in 3D it would wait behind every tank's model.
  if (i) { i.finer = unpack(packed(`/img/maps/${name}.webp`)).then(b => (i.sharp = b)); const ground = i.finer.then(b => b && packed(`/img/maps/${name}-ground.webp`)); i.ground = () => unpack(ground); }
  return i;
});
// The same for a page that draws its map only once: waits for the sharper picture.
export const loadFiner = name => loadImage(name).then(async i => { await i?.finer; return i; });
// The game's own loading-screen picture of a map, faint behind a page's heading. Loaded after the page is up; without one the heading stays as it is.
export function artBehind(node, map) {
  const src = map && `/img/lobby/${map.toLowerCase().replace(/\W+/g, '-')}.webp`; if (src) load(src).then(i => { if (i) { node.style.setProperty('--art', `url("${src}")`); node.classList.add('with-art'); } });
  return node;
}
export const PICTURE = .62, SHARP = .8;   // how strongly the map shows on the 2D views: the finer picture has no lines of its own to fight the marks on it

// One scale for both axes, so distances stay true. With a fit, the view is the minimap
// picture; otherwise it is as big as the points. `size` ({w, h, ratio}) draws on a canvas
// that isn't on the page, such as a cached base layer or a video frame. bare: everything but the picture.
export function plot(canvas, points, fit, image, size) {
  const pictured = !!(fit && image);
  if (pictured) points = [[-fit.x * fit.size, -fit.y * fit.size], [(1 - fit.x) * fit.size, (1 - fit.y) * fit.size]];
  const ratio = size?.ratio ?? (devicePixelRatio || 1), w = size?.w ?? canvas.clientWidth, h = size?.h ?? canvas.clientHeight, pad = pictured ? 0 : 28;
  canvas.width = w * ratio; canvas.height = h * ratio;
  const g = canvas.getContext('2d'); g.scale(ratio, ratio);
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!isFinite(x0)) [x0, x1, y0, y1] = [0, 1, 0, 1];
  const k = Math.min((w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (y1 - y0 || 1));
  const at = (x, y) => [w / 2 + (x - (x0 + x1) / 2) * k, h / 2 + (y - (y0 + y1) / 2) * k];
  if (pictured && !size?.bare) { g.globalAlpha = image.sharp ? SHARP : PICTURE; g.imageSmoothingQuality = 'high'; g.drawImage(image.sharp ?? image, ...at(x0, y0), (x1 - x0) * k, (y1 - y0) * k); g.globalAlpha = 1; }
  return { g, w, h, k, at, pictured };
}

// A bigger step than this is a gap in the recording, not driving.
const JUMP = 8000;
export function drawRoutes(p, routes) {
  if (p.pictured) return;
  p.g.strokeStyle = state.colors.soft; p.g.lineWidth = 5; p.g.lineJoin = 'round'; p.g.globalAlpha = .07;
  for (const route of routes) { p.g.beginPath(); route.forEach(([x, y], i) => p.g[i && Math.hypot(x - route[i - 1][0], y - route[i - 1][1]) < JUMP ? 'lineTo' : 'moveTo'](...p.at(x, y))); p.g.stroke(); }
  p.g.globalAlpha = 1;
}

// Adds up a soft spot of `size` world units per point, then colours the total.
// least: what counts as full brightness at least, so one lone point stays a faint glow.
export function drawHeat(p, points, size, least = 0) {
  const step = 4, w = Math.ceil(p.w / step), h = Math.ceil(p.h / step), sum = new Float32Array(w * h), soft = Math.max(size * p.k / step, 1.5), reach = Math.ceil(soft * 3);
  for (const [x, y, weight] of points) {
    const at = p.at(x, y), cx = at[0] / step, cy = at[1] / step;
    for (let j = Math.max(0, Math.floor(cy - reach)); j < Math.min(h, cy + reach); j++) for (let i = Math.max(0, Math.floor(cx - reach)); i < Math.min(w, cx + reach); i++)
      sum[j * w + i] += weight * Math.exp(-((i - cx) ** 2 + (j - cy) ** 2) / (2 * soft * soft));
  }
  const top = Math.max(least, sum.reduce((a, b) => Math.max(a, b), 0)); if (!top) return;
  const layer = el('canvas', { width: w, height: h }), g = layer.getContext('2d'), picture = g.createImageData(w, h);
  const data = picture.data;
  for (let i = 0; i < sum.length; i++) {
    const f = Math.sqrt(sum[i] / top), p = i * 4;
    data[p] = 255; data[p + 1] = 60 + 180 * f; data[p + 2] = 20 + 130 * f * f; data[p + 3] = 225 * f ** 1.4;
  }
  g.putImageData(picture, 0, 0); p.g.drawImage(layer, 0, 0, w * step, h * step);
}

// The same squares as the in-game minimap: A to J down, 1 to 0 across.
export function drawSquares(p, fit, font = 12, family = css('--sans')) {
  const at = (u, v) => p.at((u - fit.x) * fit.size, (v - fit.y) * fit.size), cell = fit.size * p.k / 10;
  p.g.strokeStyle = 'rgba(255,255,255,.16)'; p.g.lineWidth = 1; p.g.beginPath();
  for (let i = 0; i <= 10; i++) { p.g.moveTo(...at(i / 10, 0)); p.g.lineTo(...at(i / 10, 1)); p.g.moveTo(...at(0, i / 10)); p.g.lineTo(...at(1, i / 10)); }
  p.g.stroke(); p.g.fillStyle = state.colors.soft; p.g.font = `${font}px ${family}`;
  for (let i = 0; i < 10; i++) { const [x, y] = at(0, i / 10), [u, v] = at(i / 10, 0); p.g.fillText('ABCDEFGHIJ'[i], x - 16, y + cell / 2 + 4); p.g.fillText('1234567890'[i], u + cell / 2 - 3, v + 13); }
}

// Shade map squares: [['E9', value], ...], positive in the ally colour, negative in the enemy colour.
export function shadeSquares(p, fit, values) {
  const most = Math.max(1, ...values.map(([, v]) => Math.abs(v))), cell = fit.size * p.k / 10;
  for (const [name, value] of values) {
    const row = 'ABCDEFGHIJ'.indexOf(name[0]), col = '1234567890'.indexOf(name[1]);
    if (row < 0 || col < 0 || !value) continue;
    const [x, y] = p.at((col / 10 - fit.x) * fit.size, (row / 10 - fit.y) * fit.size);
    p.g.globalAlpha = .15 + .45 * Math.abs(value) / most; p.g.fillStyle = value > 0 ? state.colors.ally : state.colors.enemy;
    p.g.fillRect(x + 1, y + 1, cell - 2, cell - 2); p.g.globalAlpha = 1;
  }
}

export function dot(g, x, y, r, color) {
  g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill(); g.lineWidth = r < 5 ? 1 : 1.5; g.strokeStyle = state.colors.ground; g.stroke();
}
export function cross(g, x, y, r, color) {
  g.lineWidth = 1.6; g.strokeStyle = color; g.beginPath();
  g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke();
}
// The colour ramp the heat layers use, for keys.
export const ramp = (low, high) => el('div', { class: 'legend' }, el('span', {}, low), el('i', { class: 'ramp' }), el('span', {}, high));
// Finds the marker under the mouse.
export const hitAt = (canvas, spots, e, radius = 14) => {
  const box = canvas.getBoundingClientRect();
  return spots.findLast(s => Math.hypot(s.px - e.clientX + box.left, s.py - e.clientY + box.top) < radius);
};


// A small animated-GIF writer: a fixed 6x7x6 colour cube, no dithering, LZW per frame.
// Enough for short map clips; WebM (MediaRecorder) looks better and is smaller.
export function gifWriter(w, h, delayMs) {
  const chunks = [], byte = b => chunks.push(new Uint8Array([b & 255])), word = v => chunks.push(new Uint8Array([v & 255, (v >> 8) & 255]));
  const bytes = arr => chunks.push(arr instanceof Uint8Array ? arr : Uint8Array.from(arr));
  const text = s => bytes(Uint8Array.from(s, c => c.charCodeAt(0)));
  text('GIF89a'); word(w); word(h); byte(0xF7); byte(0); byte(0);
  const pal = new Uint8Array(256 * 3);
  for (let i = 0; i < 252; i++) { const r = Math.floor(i / 42), g = Math.floor(i / 6) % 7, b = i % 6; pal[i * 3] = r * 51; pal[i * 3 + 1] = Math.round(g * 42.5); pal[i * 3 + 2] = b * 51; }
  bytes(pal);
  byte(0x21); byte(0xFF); byte(11); text('NETSCAPE2.0'); byte(3); byte(1); word(0); byte(0);
  const delay = Math.max(2, Math.round(delayMs / 10)), pixels = new Uint8Array(w * h);
  return {
    add(rgba) {
      for (let i = 0, j = 0; i < pixels.length; i++, j += 4) pixels[i] = Math.round(rgba[j] / 51) * 42 + Math.round(rgba[j + 1] / 42.5) * 6 + Math.round(rgba[j + 2] / 51);
      bytes([0x21, 0xF9, 4, 0, delay & 255, (delay >> 8) & 255, 0, 0, 0x2C, 0, 0, 0, 0, w & 255, (w >> 8) & 255, h & 255, (h >> 8) & 255, 0, 8]);
      const frame = [];
      let block = new Uint8Array(256), blen = 0, acc = 0, bits = 0, size = 9, next = 258, dict = new Map();
      const flush = () => { if (blen) { block[0] = blen; frame.push(block.slice(0, blen + 1)); blen = 0; } };
      const emit = code => { acc |= code << bits; bits += size; while (bits >= 8) { block[++blen] = acc & 255; acc >>>= 8; bits -= 8; if (blen === 255) flush(); } };
      emit(256);
      let prefix = pixels[0];
      for (let i = 1; i < pixels.length; i++) {
        const k = pixels[i], key = prefix * 256 + k, found = dict.get(key);
        if (found !== undefined) { prefix = found; continue; }
        emit(prefix);
        if (next < 4096) { dict.set(key, next++); if (next > (1 << size) && size < 12) size++; }
        else { emit(256); dict = new Map(); next = 258; size = 9; }
        prefix = k;
      }
      emit(prefix); emit(257);
      if (bits > 0) { block[++blen] = acc & 255; }
      flush();
      for (const b of frame) chunks.push(b);
      byte(0);
    },
    done() { byte(0x3B); return new Blob(chunks, { type: 'image/gif' }); },
  };
}
