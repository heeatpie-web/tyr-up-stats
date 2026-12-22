// Rocks and buildings found from the map picture: node tests/relief.test.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
(async () => {
  const { buildRelief, light, SIDE: n } = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/relief.js')));
  // Sand with a big grey rock, a small one, and a green bush that tanks do drive through.
  const inside = (i, j, x, y, r) => Math.hypot(i - x, j - y) < r, rgba = new Uint8ClampedArray(n * n * 4), size = 80000, at = i => (i + 0.5) / n * size;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) rgba.set(inside(i, j, 200, 200, 16) || inside(i, j, 300, 300, 3) ? [70, 70, 80, 255] : inside(i, j, 200, 300, 8) ? [40, 110, 40, 255] : [190, 140, 90, 255], (j * n + i) * 4);
  const points = []; for (let j = 100; j < 400; j += 4) for (let i = 100; i < 400; i += 4) if (!inside(i, j, 200, 200, 19) && !inside(i, j, 300, 300, 6)) points.push([at(i), at(j), 5]);
  const r = buildRelief(rgba, points, { x0: 0, y0: 0, size }), h = (i, j) => r.h[j * n + i];
  assert.ok(h(200, 200) > h(300, 300) && h(300, 300) >= 1.4, 'both rocks stand up, the wide one taller');
  assert.ok(r.h.every(v => v <= 7), 'never taller than the cap');
  assert.equal(h(200, 300), 0, 'a bush tanks drive through stays flat');
  assert.equal(h(150, 150), 0, 'open ground stays flat');
  assert.equal(h(40, 40), 0, 'nothing is raised where nobody drove');
  for (const p of points) assert.equal(r.at(p[0] / size, p[1] / size), 0, 'driven ground is never raised');
  // A tank that drives over the rock in this match flattens it there.
  assert.equal(buildRelief(rgba, [...points, [at(200), at(200)]], { x0: 0, y0: 0, size }).h[200 * n + 200], 0);
  const lit = light(r.h, r.px, [-0.4, -0.55, 0.73], 2), px = (i, j) => { const o = (j * n + i) * 4; return lit[o] ? lit[o + 3] : 0 - lit[o + 3]; };
  assert.ok(px(189, 189) > 0 && px(212, 212) < 0, 'the side facing the sun is bright, the far side is in shadow');
  assert.equal(px(120, 380), 0, 'open ground keeps its own light');
  console.log('relief ok');
})().catch(e => { console.error(e); process.exit(1); });
