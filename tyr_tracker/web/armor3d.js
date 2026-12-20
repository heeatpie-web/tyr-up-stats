// 3D armor model on a canvas (no dependencies). A tank built from boxes (tracks, hull, turret, gun) that you drag to turn.
// Each plate is shaded by how many shells landed on it, and every shell can be drawn as a dot on its plate.
// It only redraws while you drag, so it costs nothing at rest. Zones are estimates (see shots.py), same as the 2D map.

const ZONES = ['Front', 'Right side', 'Rear', 'Left side'];
const SCALE = { Light: 0.88, Medium: 1, Heavy: 1.12 };
const OUT = { hit: '#f87171', deflect: '#fbbf24' };

// A box is [part, x0, x1, y0, y1, z0, z1]; x is right, y is forward (the gun points +y), z is up, in metres.
function boxes(cls) {
  const k = SCALE[cls] ?? 1;
  const s = v => v * k;
  return [
    ['lower', -1.95 * k, -1.2 * k, -2.7 * k, 2.7 * k, 0, 0.85 * k],
    ['lower', 1.2 * k, 1.95 * k, -2.7 * k, 2.7 * k, 0, 0.85 * k],
    ['hull', s(-1.2), s(1.2), s(-2.5), s(2.5), 0.45 * k, 1.95 * k],
    ['turret', s(-1.0), s(1.0), s(-1.4), s(0.9), 1.95 * k, 2.85 * k],
    ['gun', s(-0.14), s(0.14), s(0.9), s(3.5), 2.25 * k, 2.55 * k],
  ];
}
// The six faces of a box: [zone or null for top/bottom, normal, four corner indices].
const FACES = [
  ['Front', [0, 1, 0], [[1, 1, 0], [1, 1, 1], [0, 1, 1], [0, 1, 0]]],
  ['Rear', [0, -1, 0], [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]]],
  ['Right side', [1, 0, 0], [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]]],
  ['Left side', [-1, 0, 0], [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]]],
  [null, [0, 0, 1], [[0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1]]],
  [null, [0, 0, -1], [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]],
];

const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const mix = (hex, a) => { // '#rrggbb' or 'rgb(...)' -> rgba with alpha a
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${v >> 16 & 255},${v >> 8 & 255},${v & 255},${a})`;
};

/**
 * armorTank3d({ cells, dots, mode, tankClass, width, height, label, hilite })
 *  cells: [{ part, zone, hits, bounces }] to shade plates and number them
 *  dots: [{ part, zone, outcome: 'hit' | 'deflect' }] drawn on the plate they landed on
 *  mode: 'imp' | 'hit' | 'bounce', which count shades the plates
 *  hilite: { part, zone } shows one plate lit up (for a single shell)
 */
export function armorTank3d({ cells = [], dots = [], mode = 'imp', tankClass = 'Medium', width = 380, height = 300, label = 'tank', hilite = null, numbers = true } = {}) {
  const canvas = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = width * dpr; canvas.height = height * dpr;
  canvas.style.cssText = `width:100%;max-width:${width}px;height:auto;aspect-ratio:${width}/${height};touch-action:none;cursor:grab`;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `3D armor model of ${label}. Drag to turn it.`);
  canvas.tabIndex = 0;
  const g = canvas.getContext('2d');
  const view = { yaw: -35, pitch: 28 };
  const val = c => !c ? 0 : mode === 'hit' ? c.hits : mode === 'bounce' ? c.bounces : c.hits + c.bounces;
  const cell = new Map(cells.map(c => [`${c.part}|${c.zone}`, c]));
  const top = Math.max(1, ...cells.map(val));
  const dotsBy = new Map();
  for (const d of dots) { const k = `${d.part}|${d.zone}`; (dotsBy.get(k) ?? dotsBy.set(k, []).get(k)).push(d); }
  const model = boxes(tankClass);
  const accent = { imp: css('--accent', '#60a5fa'), hit: css('--enemy', '#f87171'), bounce: css('--ally', '#4ade80') }[mode];
  const ink = css('--ink', '#e5e7eb'), line = css('--line', '#334155'), surface = css('--surface', '#1e293b');

  function draw() {
    const W = canvas.width, H = canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); g.scale(dpr, dpr);
    const yaw = view.yaw * Math.PI / 180, pit = view.pitch * Math.PI / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit);
    // World -> camera: spin around z, then tip toward the viewer. Camera x right, y up, depth toward the viewer.
    const rot = (x, y, z) => {
      const x1 = x * cy - y * sy, y1 = x * sy + y * cy;
      return [x1, z * cp + y1 * sp, -(y1 * cp - z * sp)];   // [right, up, depth], bigger depth = nearer
    };
    const px = 46 * (width / 380), ox = width / 2, oy = height * 0.62;
    const faces = [];
    model.forEach(([part, x0, x1, y0, y1, z0, z1], bi) => {
      FACES.forEach(([zone, n, idx], fi) => {
        const nr = rot(n[0], n[1], n[2]);
        if (nr[2] <= 0.02) return;   // facing away
        const pts = idx.map(([a, b, c]) => rot(a ? x1 : x0, b ? y1 : y0, c ? z1 : z0));
        const cx = pts.reduce((s, p) => s + p[0], 0) / 4, cyy = pts.reduce((s, p) => s + p[1], 0) / 4, cd = pts.reduce((s, p) => s + p[2], 0) / 4;
        faces.push({ part, zone, pts, light: 0.55 + 0.45 * Math.max(0, nr[1] * 0.7 + nr[2] * 0.5), depth: cd, cx, cy: cyy, bi, fi });
      });
    });
    faces.sort((a, b) => a.depth - b.depth);
    const P = p => [ox + p[0] * px, oy - p[1] * px];
    for (const f of faces) {
      const c = f.zone ? cell.get(`${f.part}|${f.zone}`) : null, v = val(c);
      const lit = hilite && f.zone && hilite.part === f.part && hilite.zone === f.zone;
      g.beginPath();
      f.pts.forEach((p, i) => { const [x, y] = P(p); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.closePath();
      const sh = Math.round(f.light * 255);
      g.fillStyle = `rgb(${Math.round(sh * 0.34)},${Math.round(sh * 0.4)},${Math.round(sh * 0.5)})`;
      g.fill();
      if (v || lit) { g.fillStyle = mix(accent, lit ? 0.85 : (0.2 + 0.65 * v / top) * (c.hits + c.bounces < 5 ? 0.7 : 1)); g.fill(); }
      g.strokeStyle = lit ? ink : line; g.lineWidth = lit ? 2 : 1; g.stroke();
      const [mx, my] = P([f.cx, f.cy]);
      if (numbers && v && f.zone) {
        g.fillStyle = '#fff'; g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.shadowColor = 'rgba(0,0,0,.7)'; g.shadowBlur = 3; g.fillText(String(mode === 'imp' ? c.hits + c.bounces : v), mx, my); g.shadowBlur = 0;
      }
      const ds = f.zone ? dotsBy.get(`${f.part}|${f.zone}`) : null;
      if (ds) {
        const a = P(f.pts[0]), b = P(f.pts[2]);
        ds.slice(0, 40).forEach((d, i) => {   // a stable scatter across the plate; the real spot on a plate isn't recorded
          const u = 0.15 + 0.7 * hash(i * 2 + f.bi * 7 + f.fi), w = 0.15 + 0.7 * hash(i * 2 + 1 + f.bi * 7 + f.fi);
          const q = P(f.pts[0]), r = P(f.pts[1]), s2 = P(f.pts[3]);
          const x = q[0] + (s2[0] - q[0]) * u + (r[0] - q[0]) * w, y = q[1] + (s2[1] - q[1]) * u + (r[1] - q[1]) * w;
          g.beginPath(); g.arc(x, y, 3.4, 0, 6.3); g.fillStyle = OUT[d.outcome] ?? '#fff'; g.fill(); g.strokeStyle = 'rgba(0,0,0,.7)'; g.lineWidth = 1; g.stroke();
        });
        void a; void b;
      }
    }
    g.fillStyle = ink; g.globalAlpha = 0.6; g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText('Drag to turn · double-click to reset', 8, height - 8); g.globalAlpha = 1;
    void surface; void ZONES;
  }
  let drag = null, queued = false;
  const redraw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; draw(); }); };
  canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch }; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; });
  canvas.addEventListener('pointermove', e => {
    if (!drag) return;
    view.yaw = drag.yaw + (e.clientX - drag.x) * 0.6;
    view.pitch = Math.max(8, Math.min(80, drag.pitch + (e.clientY - drag.y) * 0.4));
    redraw();
  });
  const end = () => { drag = null; canvas.style.cursor = 'grab'; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', () => { view.yaw = -35; view.pitch = 28; redraw(); });
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -6], ArrowDown: [0, 6] }[e.key];
    if (k) { view.yaw += k[0]; view.pitch = Math.max(8, Math.min(80, view.pitch + k[1])); redraw(); e.preventDefault(); }
  });
  draw();
  return canvas;
}
