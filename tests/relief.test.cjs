// Rocks and buildings found from the map picture: node tests/relief.test.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
(async () => {
  const R = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/relief.js')));
  const n = 512, size = 51200, px = size / 100 / n, at = i => (i + 0.5) * px * 100;   // 1 m a pixel
  // Dark ground with a pale building (outlined, with a dark slit across its roof), a soft pale patch, a pale bridge tanks use, and a line round open ground.
  const rgba = new Uint8ClampedArray(n * n * 4), box = (i, j, a, b, c, d) => i >= a && i < c && j >= b && j < d, ground = [40, 50, 55], roof = [120, 150, 165];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let c = ground; const soft = Math.max(0, 1 - Math.hypot(i - 380, j - 130) / 45);
    if (soft) c = ground.map((v, k) => v + (roof[k] - v) * soft);
    if (box(i, j, 120, 120, 180, 160)) c = i >= 150 && i < 152 ? ground : roof;
    if (box(i, j, 270, 320, 290, 380)) c = roof;
    if (box(i, j, 400, 400, 440, 440) && !box(i, j, 402, 402, 438, 438)) c = roof;
    rgba.set([...c, 255], (j * n + i) * 4);
  }
  const drive = tanks => { const p = []; for (let j = 60; j < 480; j += 5) for (let i = 60; i < 480; i += 5) if (!box(i, j, 117, 117, 183, 163)) p.push([at(i), at(j), 5, tanks]); return p; };
  const where = { x0: 0, y0: 0, size, map: 'Core' }, blocks = R.findBlocks(rgba, n, drive(9), where);
  assert.equal(blocks.length, 1, 'only the building: not the soft patch, the bridge or the ring');
  const [b] = blocks, xs = b.ring.map(p => p[0] * n), ys = b.ring.map(p => p[1] * n);
  assert.deepEqual([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v, k) => Math.abs(v - [120, 120, 180, 160][k]) <= 1.5), [true, true, true, true], 'its walls are where the picture has them');
  assert.ok(b.ring.length <= 8 && b.built && b.high >= 2.5 && b.high <= 8, 'straight walls in one piece, a modest height');
  assert.equal(R.findBlocks(rgba, n, [], where).length, 2, 'without any driving known the building still stands (and nothing says the bridge is one)');
  assert.deepEqual(R.findBlocks(rgba, n, drive(9), { ...where, map: 'A new map' }), [], 'a map nobody has looked at stays flat');
  assert.deepEqual(['Core', 'Wind Valley'].map(m => R.MAPS[m].steep), [true, true]);

  // Outlines: traced round the outside, few corners, filled without a gap.
  const L = []; for (let j = 0; j < 20; j++) for (let i = 0; i < 20; i++) if (i < 8 || j < 8) L.push(j * n + i);
  const ring = R.simplify(R.outline(L, n), 0.5); assert.equal(ring.length, 6, 'an L has six corners'); assert.equal(Math.abs(R.area(ring)), L.length);
  assert.equal(R.fill(ring).reduce((s, t) => s + Math.abs(R.area(t.map(k => ring[k]))), 0), L.length, 'the triangles cover it exactly');
  assert.ok(R.inRing(ring, 3, 15) && !R.inRing(ring, 15, 15));

  // The model: a level roof even on a slope, walls that reach into the ground, everything finite.
  const sun = [-0.4, -0.55, 0.73], slope = (x, y) => x / 5000, land = { sampleZ: slope, x0: 0, y0: 0, size, colorAt: () => [100, 100, 100], sun, first: 7 };
  const m = R.blockMesh({ blocks: [b] }, land), kind = k => m.col[k * 4 + 3], z = k => m.pos[k * 3 + 2], all = Array.from({ length: m.pos.length / 3 }, (_, k) => k);
  assert.equal(new Set(all.filter(k => kind(k) === R.TONED).map(z)).size, 1, 'a flat roof');
  assert.ok(all.filter(k => m.uv[k * 2 + 1] === -2 && kind(k) === R.WALL).every(k => z(k) < slope(m.pos[k * 3])), 'no gap under a wall');
  assert.ok(m.index.every(k => k >= 7 && k < 7 + all.length), 'corners are numbered on from the ground');
  const rock = R.blockMesh({ blocks: [{ ...b, built: false, steep: false }], bushes: [[0.5, 0.5, 3]] }, land); assert.ok(rock.pos.every(Number.isFinite) && rock.index.length > m.index.length);

  // The picture without what is only drawn on it.
  const pic = new Uint8ClampedArray(n * n * 4); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const line = Math.abs(i - 256) < 1 || Math.abs(j - 256) < 1; pic.set(box(i, j, 300, 100, 306, 106) ? [20, 230, 220, 255] : line ? [130, 130, 130, 255] : [90, 60, 40, 255], (j * n + i) * 4); }
  assert.equal(R.findBushes(pic, n, size).length > 0, true, 'the bush is found first');
  R.cleanPicture(pic, n); const p = (i, j) => [...pic.subarray((j * n + i) * 4, (j * n + i) * 4 + 3)];
  assert.deepEqual(p(303, 103), [90, 60, 40], 'the bush mark is gone');
  // Two floors: a deck, the tunnel under it, and a bridge nobody was recorded on.
  const wide = { x0: 0, y0: 0, size: 102400 }, fields = R.spansOf('Fields', wide), spot = [860 * 100, 477 * 100], stand = (spans, x, y, z) => R.floorAt(spans, 27.6, x, y, z);
  assert.equal(R.spansOf('Divide', wide).length, 0);
  assert.ok(Math.abs(stand(fields, ...spot, 42.8) - 42.9) < 0.3 && stand(fields, ...spot, 27.7) === 27.6, 'on the deck, and in the tunnel');
  assert.ok(stand(fields, ...spot) > 42 && stand(fields, 50000, 50000, 90) === 27.6, 'no height: on the deck; elsewhere: the ground');
  assert.equal(stand(fields, 740 * 100, 545 * 100, 26), 27.6, 'nobody stands on the wreck');
  const [bridge] = R.spansOf('Expanse', wide); assert.deepEqual([R.floorAt([bridge], 24, 32400, 50000), R.floorAt([bridge], 24, 32400, 50000, 45)], [24, bridge.at(32400, 50000)]);
  assert.deepEqual([bridge.beside(10000, 10000), bridge.beside(33800, 50000).map(Math.round)], [[10000, 10000], [37700, 50000]], 'the ground under a deck looks like the ground beside it');
  const mesh = R.blockMesh({ spans: fields }, { sampleZ: () => 10, ...wide, sun: [-0.4, -0.5, 0.7], colorAt: () => [90, 90, 90] });
  assert.ok(mesh.pos.every(Number.isFinite) && Math.max(...mesh.index) < mesh.pos.length / 3 && mesh.pos.length / 3 < 16000, 'a small, sound mesh');
  console.log('relief ok');
})().catch(e => { console.error(e); process.exit(1); });
