// Where a team stood in wins and losses: node tests/history.test.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
(async () => {
  const { around, placeAt, verdict, shape, middle, tiltLine } = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/history.js')));
  const still = (x, y, to = 100) => { const k = []; for (let t = 0; t <= to; t += 2) k.push(t, x, y); return k; };
  const games = [...[0, 4, 8].map(d => ({ won: true, tracks: [still(100 + d, 100), still(300, 300 + d)] })), ...[0, 4, 8].map(d => ({ won: false, tracks: [still(500 + d, 100), still(300, 300 + d)] }))];
  const now = around(games, 50), a = placeAt(now, 100, 100), b = placeAt(now, 500, 100), c = placeAt(now, 300, 300), d = placeAt(now, 900, 900);
  assert.deepEqual([a.wins, a.losses, verdict(a)], [3, 0, 'win']); assert.deepEqual([b.wins, b.losses, verdict(b)], [0, 3, 'loss']);
  assert.equal(verdict(c), 'both'); assert.equal(verdict(d), 'few');
  // More tanks alive in wins must not make every place look like a winning one.
  const more = [...[0, 1, 2].map(() => ({ won: true, tracks: Array.from({ length: 8 }, (_, i) => still(300 + i * 90, 300)) })), ...[0, 1, 2].map(() => ({ won: false, tracks: Array.from({ length: 8 }, (_, i) => still(300 + i * 90, 300, i < 4 ? 100 : 10)) }))];
  assert.ok(placeAt(around(more, 50), 330, 300).tilt < 0.05);
  assert.equal(around(games, 500).every(g => !g.spots.length), true, 'nothing after the tracks end');
  const s = shape([still(0, 0), still(30, 0), still(0, 40, 10)], 50);
  assert.deepEqual([s.alive, s.gap, s.spread], [2, 30, 15]); assert.equal(shape([still(0, 0, 10)], 50).alive, 0);
  assert.equal(middle([1, 2]), null); assert.equal(middle([5, 1, 3]), 3);
  const line = tiltLine([still(100, 100), still(104, 100)], games, 100); assert.ok(line.length === 10 && line[4][1] > 0.5);
  console.log('history ok');
})().catch(e => { console.error(e); process.exit(1); });
