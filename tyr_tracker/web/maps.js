// Drawing on the minimap: routes, heat, squares and markers, on a canvas.
import { el, css, state } from './core.js';

const images = {};
export const loadImage = name => images[name] ??= new Promise(done => {
  const i = new Image(); i.onload = () => done(i); i.onerror = () => done(null); i.src = `/img/minimap/${name}.png`;
});

// One scale for both axes, so distances stay true. With a fit, the view is the minimap
// picture; otherwise it is as big as the points.
export function plot(canvas, points, fit, image) {
  const pictured = !!(fit && image);
  if (pictured) points = [[-fit.x * fit.size, -fit.y * fit.size], [(1 - fit.x) * fit.size, (1 - fit.y) * fit.size]];
  const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, pad = pictured ? 0 : 28;
  canvas.width = w * ratio; canvas.height = h * ratio;
  const g = canvas.getContext('2d'); g.scale(ratio, ratio);
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!isFinite(x0)) [x0, x1, y0, y1] = [0, 1, 0, 1];
  const k = Math.min((w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (y1 - y0 || 1));
  const at = (x, y) => [w / 2 + (x - (x0 + x1) / 2) * k, h / 2 + (y - (y0 + y1) / 2) * k];
  if (pictured) { g.globalAlpha = .62; g.drawImage(image, ...at(x0, y0), (x1 - x0) * k, (y1 - y0) * k); g.globalAlpha = 1; }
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
export function drawHeat(p, points, size) {
  const step = 4, w = Math.ceil(p.w / step), h = Math.ceil(p.h / step), sum = new Float32Array(w * h), soft = Math.max(size * p.k / step, 1.5), reach = Math.ceil(soft * 3);
  for (const [x, y, weight] of points) {
    const at = p.at(x, y), cx = at[0] / step, cy = at[1] / step;
    for (let j = Math.max(0, Math.floor(cy - reach)); j < Math.min(h, cy + reach); j++) for (let i = Math.max(0, Math.floor(cx - reach)); i < Math.min(w, cx + reach); i++)
      sum[j * w + i] += weight * Math.exp(-((i - cx) ** 2 + (j - cy) ** 2) / (2 * soft * soft));
  }
  const top = sum.reduce((a, b) => Math.max(a, b), 0); if (!top) return;
  const layer = el('canvas', { width: w, height: h }), g = layer.getContext('2d'), picture = g.createImageData(w, h);
  sum.forEach((value, i) => { const f = Math.sqrt(value / top); picture.data.set([255, 60 + 180 * f, 20 + 130 * f * f, f < .12 ? 0 : 60 + 170 * f], i * 4); });
  g.putImageData(picture, 0, 0); p.g.drawImage(layer, 0, 0, w * step, h * step);
}

// The same squares as the in-game minimap: A to J down, 1 to 0 across.
export function drawSquares(p, fit) {
  const at = (u, v) => p.at((u - fit.x) * fit.size, (v - fit.y) * fit.size), cell = fit.size * p.k / 10;
  p.g.strokeStyle = 'rgba(255,255,255,.16)'; p.g.lineWidth = 1; p.g.beginPath();
  for (let i = 0; i <= 10; i++) { p.g.moveTo(...at(i / 10, 0)); p.g.lineTo(...at(i / 10, 1)); p.g.moveTo(...at(0, i / 10)); p.g.lineTo(...at(1, i / 10)); }
  p.g.stroke(); p.g.fillStyle = state.colors.soft; p.g.font = `12px ${css('--sans')}`;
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
  g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill(); g.lineWidth = 2; g.strokeStyle = state.colors.ground; g.stroke();
}
export function cross(g, x, y, r, color) {
  g.lineWidth = 2.5; g.strokeStyle = color; g.beginPath();
  g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke();
}
// The colour ramp the heat layers use, for keys.
export const ramp = (low, high) => el('div', { class: 'legend' }, el('span', {}, low), el('i', { class: 'ramp' }), el('span', {}, high));
// Finds the marker under the mouse.
export const hitAt = (canvas, spots, e, radius = 14) => {
  const box = canvas.getBoundingClientRect();
  return spots.findLast(s => Math.hypot(s.px - e.clientX + box.left, s.py - e.clientY + box.top) < radius);
};
