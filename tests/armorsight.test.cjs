// What the armor view may show from one side: node tests/armorsight.test.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const { sightFrom, facesOpen } = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/armorsight.js')));
  // Upright square plates across the tank at x = -2 (left side), -1 (the inner face of the left cover, pointing right) and 2 (right side).
  const P = [], tri = [], N = [], C = [], plate = (x, nx) => { const o = P.length / 3; P.push(x, -1, 0, x, 1, 0, x, 1, 2, x, -1, 2); tri.push(o, o + 1, o + 2, o, o + 2, o + 3); for (const c of [[1 / 3, 2 / 3], [-1 / 3, 4 / 3]]) { N.push(nx, 0, 0); C.push(x, ...c); } };
  plate(-2, -1); plate(-1, 1); plate(2, 1);
  const M = { P, tri, N, C, T: 6 }, left = sightFrom(M, { right: [0, -1, 0], up: [0, 0, 1], eye: [-1, 0, 0] }), right = sightFrom(M, { right: [0, 1, 0], up: [0, 0, 1], eye: [1, 0, 0] });
  assert.deepEqual([left([-2, 0, 1]), left([2, 0, 1])], [true, false], 'from the left, a hit on the right side is hidden');
  assert.deepEqual([right([-2, 0, 1]), right([2, 0, 1])], [false, true], 'and the other way round');
  assert.equal(left([2, 3, 1]), true, 'past the edge of the tank nothing is in the way');
  assert.deepEqual([0, 2, 4].map(t => facesOpen(M, t)), [true, false, true], 'an inner face is not a place a shell can land');
  // The game's rule: green goes through, yellow is a coin toss, red always bounces. Measured on 16,000 recorded shells.
  const { penVerdict, effectiveMm, shellPen, penRgb } = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/penrule.js')));
  assert.deepEqual([79, 80, 99, 100, 255].map(mm => penVerdict(mm, 80)), ['penetrates', '50-50', '50-50', 'blocked', 'impervious']);
  assert.equal(penVerdict(effectiveMm(45, 0.5), 85), '50-50', '45 mm at 60 degrees is 90 mm');
  const green = penRgb(50, 80), yellow = penRgb(90, 80), red = penRgb(120, 80); assert.ok(green[1] > green[0] && red[0] > red[1] * 2 && yellow[0] > 200 && yellow[1] > 150, 'green, yellow, red');
  const cat = { tanks: { SiegeMode: { name: 'Arbalest', stats: { ShellPenetration: 100 } } }, ammo: {} };
  assert.deepEqual([shellPen(cat, 'Arbalest', 'HighExplosive').pen, shellPen(cat, 'Arbalest', 'Siege').pen, shellPen(cat, 'Arbalest').pen], [45, 130, 100]);
  console.log('armorsight ok');
})().catch(e => { console.error(e); process.exit(1); });
