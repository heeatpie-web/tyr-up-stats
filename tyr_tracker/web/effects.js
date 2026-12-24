// Effects both the 2D map and the 3D view paint: explosions, bushes, burning ground, stuck missiles and the blocks in Terrapin's shell.
// Each is worked out from the match clock alone, so a paused, rewound or exported frame always looks the same.
import { blastAt } from './viewmath.js';

const TAU = Math.PI * 2;
const noise = (a, i) => { const x = Math.sin(a * 91.7 + i * 12.9898) * 43758.5453; return x - Math.floor(x); };

// An explosion at a screen place. R: its full radius in pixels; flat: how flat a circle on the ground looks (1 from straight above).
export function drawBlast(g, x, y, R, since, { flat = 1, seed = 1 } = {}) {
  const b = blastAt(since); if (!b) return;
  const r = Math.max(2, R * b.spread), lift = (1 - flat) * r * 0.45;
  g.save();
  if (b.smoke > 0) for (let n = 0; n < 6; n++) {   // dark puffs rolling outwards
    const a = noise(seed, n) * TAU, d = r * (0.3 + 0.45 * noise(seed, n + 20)), s = r * (0.26 + 0.2 * noise(seed, n + 40));
    g.globalAlpha = 0.4 * b.smoke; g.fillStyle = n % 2 ? '#3a3532' : '#524a44'; g.beginPath(); g.arc(x + Math.cos(a) * d, y - lift * 1.6 + Math.sin(a) * d * flat, s, 0, TAU); g.fill();
  }
  if (b.fire > 0) {
    const f = g.createRadialGradient(x, y - lift, 0, x, y - lift, r * 0.8); f.addColorStop(0, 'rgba(255,247,214,.95)'); f.addColorStop(0.35, 'rgba(253,186,60,.8)'); f.addColorStop(0.7, 'rgba(234,88,12,.5)'); f.addColorStop(1, 'rgba(127,29,29,0)');
    g.globalAlpha = b.fire; g.fillStyle = f; g.beginPath(); g.arc(x, y - lift, r * 0.8, 0, TAU); g.fill();
    g.lineCap = 'round'; g.strokeStyle = '#fed7aa'; g.lineWidth = 1.7; g.beginPath();   // sparks
    for (let n = 0; n < 9; n++) { const a = noise(seed, n + 60) * TAU, d = r * (0.65 + 0.6 * noise(seed, n + 80)); g.moveTo(x + Math.cos(a) * d * 0.8, y - lift + Math.sin(a) * d * 0.8 * flat); g.lineTo(x + Math.cos(a) * d, y - lift + Math.sin(a) * d * flat); }
    g.stroke();
  }
  if (b.ring > 0) { g.globalAlpha = 0.9 * b.ring; g.strokeStyle = '#fdba74'; g.lineWidth = 1 + 2.4 * b.ring; g.beginPath(); g.ellipse(x, y, r, r * flat, 0, 0, TAU); g.stroke(); }
  if (b.flash > 0) { g.globalAlpha = b.flash; g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y - lift, Math.max(3, R * 0.4 * (1.2 - b.flash * 0.4)), 0, TAU); g.fill(); }
  g.restore();
}

// Bushes are one small picture stamped wherever one stands, so even fifty cost next to nothing.
let leaves = null;
const bushPicture = () => {
  if (leaves) return leaves;
  leaves = document.createElement('canvas'); leaves.width = leaves.height = 64; const q = leaves.getContext('2d');
  q.fillStyle = 'rgba(0,0,0,.35)'; q.beginPath(); q.ellipse(33, 46, 24, 11, 0, 0, TAU); q.fill();
  for (const [x, y, r, c] of [[19, 38, 13, '#2f5d1c'], [45, 38, 13, '#2f5d1c'], [32, 42, 14, '#39701f'], [24, 27, 12, '#4d8a29'], [41, 26, 12, '#4d8a29'], [32, 20, 11, '#69a836'], [27, 32, 7, '#7dbb45'], [39, 34, 6, '#7dbb45'], [31, 17, 5, '#9bd45c']]) { q.fillStyle = c; q.beginPath(); q.arc(x, y, r, 0, TAU); q.fill(); }
  return leaves;
};
export const BUSH_BURNS = 1.6;   // seconds a bush takes to burn away on screen
// since: seconds it has stood. gone: seconds since it was burned, or null while it stands.
export function drawBush(g, x, y, r, since, gone) {
  const q = gone == null ? 0 : gone / BUSH_BURNS; if (q >= 1) return;
  const s = r * 2.2 * Math.min(1, 0.3 + since) * (1 - 0.6 * q); g.save(); g.globalAlpha = 1 - q; g.drawImage(bushPicture(), x - s / 2, y - s * 0.62, s, s);
  if (gone != null) flames(g, x, y, r * 0.8, 1, gone * 9, 4, x, 1 - q);
  g.restore();
}
function flames(g, x, y, R, flat, clock, n, seed, alpha) {
  for (let i = 0; i < n; i++) {
    const a = noise(seed, i) * TAU, d = Math.sqrt(noise(seed, i + 30)) * R, ph = (clock * 0.12 + noise(seed, i + 50)) % 1, h = Math.max(3, R * 0.2) * (1 - ph * 0.6), px = x + Math.cos(a) * d, py = y + Math.sin(a) * d * flat;
    g.globalAlpha = alpha * 0.8 * (1 - ph); g.fillStyle = i % 3 ? '#f97316' : '#fde047'; g.beginPath(); g.moveTo(px - h * 0.4, py); g.quadraticCurveTo(px - h * 0.3, py - h, px, py - h * (1.3 + ph)); g.quadraticCurveTo(px + h * 0.3, py - h, px + h * 0.4, py); g.fill();
  }
}
// Ground Pyre set on fire: scorched, with low flames for as long as it burns. left: seconds until it is out, or null when the replay ends first.
export function drawBurn(g, x, y, R, since, left, flat = 1, seed = 1) {
  const grow = Math.min(1, 0.25 + since * 1.5), fade = left == null ? 1 : Math.min(1, left / 2), r = R * grow;
  g.save(); g.globalAlpha = fade;
  g.fillStyle = 'rgba(28,16,10,.5)'; g.beginPath(); g.ellipse(x, y, r, r * flat, 0, 0, TAU); g.fill();
  g.strokeStyle = 'rgba(249,115,22,.75)'; g.lineWidth = 1.6; g.setLineDash([7, 5]); g.lineDashOffset = -since * 9; g.stroke(); g.setLineDash([]);
  flames(g, x, y, r * 0.92, flat, since * 7, 26, seed, fade); g.restore();
}
// A missile stuck to a tank or the ground, waiting to be set off.
export function drawGlom(g, x, y, t, seed) {
  const on = 0.5 + 0.5 * Math.sin(t * 7 + seed);
  g.save(); g.fillStyle = '#1c1917'; g.strokeStyle = '#fb923c'; g.lineWidth = 1.6; g.beginPath(); g.arc(x, y, 3.8, 0, TAU); g.fill(); g.stroke();
  g.fillStyle = `rgba(253,224,71,${(0.35 + 0.65 * on).toFixed(2)})`; g.beginPath(); g.arc(x, y, 1.7, 0, TAU); g.fill(); g.restore();
}
// Terrapin's shell: six plates around the tank, and a pip for each shot it can still block. left: null when the replay doesn't say.
export function drawShell(g, x, y, r, flat, since, fade, left, color) {
  const shut = Math.min(1, since / 1.2), R = r * (1.45 - 0.45 * shut);
  g.save(); g.globalAlpha = 0.17 * fade; g.fillStyle = color; g.beginPath(); g.ellipse(x, y, R, R * flat, 0, 0, TAU); g.fill();
  const at = (a, k) => [x + Math.cos(a) * R * k, y + Math.sin(a) * R * k * flat]; g.lineJoin = 'round';
  for (let n = 0; n < 6; n++) {
    const a = n / 6 * TAU + 0.05, b = (n + 1) / 6 * TAU - 0.05; g.beginPath(); for (const [q, k] of [[a, 1.06], [b, 1.06], [b, 0.86], [a, 0.86]]) g.lineTo(...at(q, k)); g.closePath();
    g.globalAlpha = 0.4 * fade; g.fill(); g.globalAlpha = 0.95 * fade; g.strokeStyle = color; g.lineWidth = 1.7; g.stroke();
  }
  if (left != null) for (let n = 0; n < 3; n++) {
    const px = x + (n - 1) * 11, py = y + R * flat * 1.06 + 9; g.globalAlpha = fade; g.beginPath(); g.moveTo(px - 4, py - 4.5); g.lineTo(px + 4, py - 4.5); g.lineTo(px + 4, py + 0.5); g.lineTo(px, py + 5); g.lineTo(px - 4, py + 0.5); g.closePath();
    g.fillStyle = n < left ? color : 'rgba(10,16,20,.8)'; g.fill(); g.strokeStyle = n < left ? '#ecfeff' : 'rgba(148,163,184,.7)'; g.lineWidth = 1.2; g.stroke();
  }
  g.restore();
}
// Two lines per tank where its tracks pressed the ground, fading with age. runs: trackMarks(); at(x, y) puts a map place on screen;
// half: from the middle of the tank to a track, in cm; width in pixels.
export function drawTrackMarks(g, runs, t, at, half, width, keep = 14) {
  g.lineCap = 'butt'; g.lineJoin = 'round'; g.strokeStyle = '#17120d'; g.lineWidth = width;
  const bands = [[], [], [], []];   // by age, one stroke each
  for (const run of runs) {
    const side = run.map((q, i) => { const a = run[Math.max(0, i - 1)], b = run[Math.min(run.length - 1, i + 1)], l = Math.hypot(b[1] - a[1], b[2] - a[2]) || 1, nx = -(b[2] - a[2]) / l * half, ny = (b[1] - a[1]) / l * half; return [at(q[1] + nx, q[2] + ny), at(q[1] - nx, q[2] - ny)]; });
    for (let i = 1; i < run.length; i++) bands[Math.min(3, Math.floor((t - run[i][0]) / keep * 4))].push(side[i - 1], side[i]);
  }
  bands.forEach((list, k) => {
    if (!list.length) return; g.globalAlpha = 0.42 * (1 - k / 4); g.beginPath();
    for (let i = 0; i < list.length; i += 2) for (const s of [0, 1]) { g.moveTo(list[i][s][0], list[i][s][1]); g.lineTo(list[i + 1][s][0], list[i + 1][s][1]); }
    g.stroke();
  });
  g.globalAlpha = 1;
}
// Tanks that run on tracks; the others hover or roll on wheels.
export const TRACKED = new Set(['Brawler', 'Bush', 'Deadeye', 'Drone', 'Healer', 'Ram', 'Ranger', 'Recall', 'Seeker', 'Sentinel', 'Slow', 'Sonar', 'Terrapin', 'Vanguard', 'Vtol', 'Wall']);

// A heal, ammo or energy zone: its sign, a ring that fills while a tank takes it, and a faint sign with the seconds left while it recharges.
export function drawZone(g, x, y, kind, color, now, { r = 7, flat = 1, ground = '#0b1114', ring = 0 } = {}) {   // ring: only the ring and seconds, this wide, to go over the tank that is taking it
  const taking = !!ring, empty = now.state === 'empty', R = ring || r * 1.9, a0 = -Math.PI / 2;
  g.save(); g.lineCap = 'butt';
  if (taking || empty) {
    g.lineWidth = taking ? 4 : 2; g.strokeStyle = 'rgba(8,13,16,.75)'; g.beginPath(); g.ellipse(x, y, R, R * flat, 0, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = color; g.globalAlpha = taking ? 1 : 0.55; g.beginPath(); g.ellipse(x, y, R, R * flat, 0, a0, a0 + Math.PI * 2 * now.share); g.stroke();
  }
  // A lit pad on the ground and a round badge with what it gives: a cross for health, shells for ammo, a bolt for energy. In 3D the badge stands on a stem.
  if (!ring) {
    const lift = flat < 1 ? r * 2.1 : 0, by = y - lift, dim = empty ? 0.45 : 1, oval = (k, a) => { g.globalAlpha = a * dim; g.beginPath(); g.ellipse(x, y, r * k, r * k * flat, 0, 0, Math.PI * 2); };
    g.fillStyle = color; if (!empty) { oval(2.5, 0.1); g.fill(); oval(1.75, 0.18); g.fill(); } if (lift) { oval(0.55, 0.7); g.fill(); g.globalAlpha = 0.8 * dim; g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, y); g.lineTo(x, by); g.stroke(); }
    g.globalAlpha = 0.95 * dim; g.fillStyle = ground; g.beginPath(); g.arc(x, by, r * 1.28, 0, Math.PI * 2); g.fill(); g.strokeStyle = color; g.lineWidth = Math.max(1.4, r * 0.2); g.stroke();
    g.globalAlpha = dim; g.fillStyle = color; g.beginPath();
    if (kind === 'heal') { const w = r * 0.24, l = r * 0.76; g.rect(x - w, by - l, w * 2, l * 2); g.rect(x - l, by - w, l - w, w * 2); g.rect(x + w, by - w, l - w, w * 2); }
    else if (kind === 'ammo') for (const k of [-1, 0, 1]) { const w = r * 0.17, l = x + k * r * 0.48 - w, top = by - r * 0.34; g.rect(l, top, w * 2, r * 0.95); g.moveTo(l, top - r * 0.07); g.lineTo(l + w, top - r * 0.42); g.lineTo(l + w * 2, top - r * 0.07); g.closePath(); }
    else { [[0.22, -0.86], [-0.52, 0.14], [-0.06, 0.14], [-0.22, 0.86], [0.52, -0.16], [0.06, -0.16]].forEach(([u, v], i) => g[i ? 'lineTo' : 'moveTo'](x + u * r, by + v * r)); g.closePath(); }
    g.fill();
  }
  if (taking || (empty && now.left < 100)) {
    const text = `${Math.ceil(now.left)}s`; g.globalAlpha = taking ? 1 : 0.7; g.font = `700 ${taking ? 12 : 10}px system-ui, sans-serif`; g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = 'rgba(8,13,16,.85)';
    g.strokeText(text, x, y + R * flat + 13); g.fillStyle = '#f1f5f4'; g.fillText(text, x, y + R * flat + 13); g.textAlign = 'left';
  }
  g.restore();
}

// A tank's health on the map and, under it, its ability energy in the look of the list beside the map: cut into one piece per
// cast, light up to where casts are paid for. x is the middle, y the top. No energy bar when the replay doesn't tell.
export const BAR = { hp: 6, en: 4, tall: 13 };   // tall: both bars with their dark rim
export function drawBars(g, x, y, w, health, energy, held) {
  const left = x - w / 2, two = energy != null;
  g.fillStyle = 'rgba(5,9,11,.88)'; g.fillRect(left - 1, y, w + 2, BAR.hp + 2 + (two ? BAR.en + 1 : 0));
  g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(left, y + 1, w, BAR.hp);
  g.fillStyle = health > .5 ? '#4ade80' : health > .25 ? '#fbbf24' : '#f87171'; g.fillRect(left, y + 1, w * health, BAR.hp);
  if (!two) return;
  const top = y + BAR.hp + 2, paid = Math.min(energy, held?.paid ?? 0);
  g.fillStyle = 'rgba(59,130,246,.28)'; g.fillRect(left, top, w, BAR.en);
  g.fillStyle = '#2563eb'; g.fillRect(left, top, w * energy, BAR.en);
  g.fillStyle = '#7db8fc'; g.fillRect(left, top, w * paid, BAR.en);
  if (held && held.step * w >= 4) { g.fillStyle = '#0b1114'; for (let at = held.step; at < .995; at += held.step) g.fillRect(left + at * w - .5, top, 1, BAR.en); }
}
