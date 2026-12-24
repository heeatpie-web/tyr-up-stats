// The icons for a tank's knocked-out modules (tracks, gun, engine, ability), shared by the 2D map, the 3D view and the team list.
// One set of outlines on a 24 x 24 grid, drawn as canvas paths and as SVG, so the same sign means the same thing everywhere.
import { svg } from './core.js';

export const MODULES = {
  track: { label: 'Tracks', word: 'Tracked', text: 'can\'t drive', color: '#fb923c', path: 'M7 6h10a6 6 0 0 1 0 12H7A6 6 0 0 1 7 6zM7 12h.01M12 12h.01M17 12h.01' },
  gun: { label: 'Gun', word: 'Gun out', text: 'can\'t shoot properly', color: '#f43f5e', path: 'M3 15.5h7a3.5 3.5 0 0 0 0-7H3zM13 12h8M18.5 9.5v5' },
  engine: { label: 'Engine', word: 'Engine out', text: 'slowed', color: '#eab308', path: 'M5 9h4V6h6v3h4v9H5zM2 12v4M22 12v4M9 13h6' },
  ability: { label: 'Ability', word: 'Ability out', text: 'can\'t use its ability', color: '#60a5fa', path: 'M13 3L6 13h5l-1 8 8-11h-5z' },
};
const ORDER = ['track', 'gun', 'engine', 'ability'];
const paths = new Map();
const pathOf = kind => paths.get(kind) ?? paths.set(kind, new Path2D(MODULES[kind].path)).get(kind);

// windows: { kind: [[from, to, estimated?], ...] }. Returns what is out at t: [{ kind, t0, t1, est }].
export function outAt(windows, t) {
  if (!windows) return [];
  const out = [];
  for (const kind of ORDER) { const w = windows[kind]?.find(q => t >= q[0] && t < q[1]); if (w) out.push({ kind, t0: w[0], t1: w[1], est: !!w[2] }); }
  return out;
}

// A row of badges centred on x, or (side 1 or -1) starting at x and going right or left: a dark disc with the icon struck through, and a ring that runs down until the repair.
export function drawBadges(g, list, x, y, r, t, side = 0) {
  const gap = r * 2 + 3; let cx = side > 0 ? x + r : side < 0 ? x - r - (list.length - 1) * gap : x - (list.length - 1) * gap / 2;
  for (const m of list) {
    const { color } = MODULES[m.kind], age = t - m.t0, grow = age < 0.25 ? 0.6 + age * 1.6 : 1, left = Math.max(0, Math.min(1, (m.t1 - t) / Math.max(0.1, m.t1 - m.t0))), R = r * grow, k = R * 1.35 / 24;
    g.save(); g.translate(cx, y); g.setLineDash([]); g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.arc(0, 0, R, 0, 7); g.fillStyle = 'rgba(12,16,20,.92)'; g.fill(); g.lineWidth = 1.4; g.strokeStyle = 'rgba(255,255,255,.25)'; g.stroke();
    g.beginPath(); g.arc(0, 0, R, -Math.PI / 2, -Math.PI / 2 + left * Math.PI * 2); g.lineWidth = 2.2; g.strokeStyle = color; g.stroke();
    g.save(); g.scale(k, k); g.translate(-12, -12); g.lineWidth = 2.1; g.strokeStyle = '#fff'; g.stroke(pathOf(m.kind)); g.restore();
    g.beginPath(); g.moveTo(-R * 0.62, R * 0.62); g.lineTo(R * 0.62, -R * 0.62); g.lineWidth = 3.4; g.strokeStyle = 'rgba(12,16,20,.92)'; g.stroke(); g.lineWidth = 1.8; g.strokeStyle = color; g.stroke();
    g.restore(); cx += gap;
  }
}

// A small eye beside a tank the other team can see right now. x, y: its middle; r: half its width.
const EYE = new Path2D('M1.5 12S5.5 4.5 12 4.5 22.5 12 22.5 12 18.5 19.5 12 19.5 1.5 12 1.5 12z');
export function drawEye(g, x, y, r, color) {
  g.save(); g.translate(x, y); g.setLineDash([]); g.lineJoin = 'round'; g.scale(r / 12, r / 12); g.translate(-12, -12);
  g.lineWidth = 7; g.strokeStyle = 'rgba(12,16,20,.85)'; g.stroke(EYE); g.fillStyle = 'rgba(12,16,20,.85)'; g.fill(EYE);
  g.lineWidth = 2.6; g.strokeStyle = color; g.stroke(EYE); g.beginPath(); g.arc(12, 12, 3.8, 0, 7); g.fillStyle = color; g.fill(); g.restore();
}

export const moduleIcon = kind => svg('svg', { viewBox: '0 0 24 24', class: 'mv-mod-ico', 'aria-hidden': 'true' }, svg('path', { d: MODULES[kind].path }), svg('path', { d: 'M4 20L20 4', class: 'slash' }));
