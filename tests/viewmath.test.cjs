// Checks the replay viewer's pure maths: which side of a tank a shell struck (world +Y is south).
const assert = require('assert'), path = require('path'), { pathToFileURL } = require('url');
(async () => {
  const { impactZone, impactPanel, depthColor, depthRaster, layoutLabels, abilityWindows, windowAt } = await import(pathToFileURL(path.join(__dirname, '..', 'tyr_tracker', 'web', 'viewmath.js')).href);
  // A tank at the origin facing east (hull 0). Screen up is north, which is -Y.
  const at = (hull, fx, fy) => impactZone(hull, 0, 0, fx, fy);
  assert.equal(at(0, 0, -1000).zone, 'Left side', 'shooter to the north of an east-facing tank hits its left');
  assert.equal(at(0, 0, 1000).zone, 'Right side', 'shooter to the south hits its right');
  assert.equal(at(0, 1000, 0).zone, 'Front');
  assert.equal(at(0, -1000, 0).zone, 'Rear');
  // Facing south (hull 90): its left is east, its right is west.
  assert.equal(at(90, 1000, 0).zone, 'Left side');
  assert.equal(at(90, -1000, 0).zone, 'Right side');
  // Facing north (hull 270): left is west.
  assert.equal(at(270, -1000, 0).zone, 'Left side');
  assert.equal(at(270, 0, -1000).zone, 'Front');
  assert.equal(at(0, 0, -1000).rel, -90);
  assert.equal(at(0, 0, -1000).plateAngle, 0, 'a shell square onto a side plate is 0 degrees off the plate normal');
  // Individual armor panel separation: hull facing east (0), turret turned south (90), shooter due south.
  const tur = impactPanel(2.8, 'Medium', 0, 90, 0, 0, 0, 1000);
  assert.deepEqual([tur.part, tur.panel, tur.usedTurret], ['turret', 'Turret front', true]);
  const hull = impactPanel(1.5, 'Medium', 0, 90, 0, 0, 0, 1000);
  assert.deepEqual([hull.part, hull.panel, hull.usedTurret], ['hull', 'Hull right side', false]);
  const low = impactPanel(0.4, 'Medium', 0, 90, 0, 0, 0, 1000);
  assert.deepEqual([low.part, low.panel], ['lower', 'Tracks / lower hull']);
  const noZ = impactPanel(null, 'Medium', 0, 90, 0, 0, 0, 1000);
  assert.deepEqual([noZ.part, noZ.panel], [null, 'Right side']);
  // The ramp is continuous and ends are distinct.
  assert.notDeepEqual(depthColor(0), depthColor(1));
  // A flat patch of samples gives its own height and no data far away.
  const pts = []; for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) pts.push([i * 500 + 250, j * 500 + 250, 7]);
  const r = depthRaster(pts, 500, [0, 0, 20000, 20000]);
  assert.ok(Math.abs(r.z[5 * r.n + 5] - 7) < 1e-3);
  assert.ok(r.cover[35 * r.n + 35] < 0.01, 'no data, no cover');
  // Labels: ten tanks stacked on one spot all keep a label, none overlap, and the first claim stays put.
  const crowd = Array.from({ length: 10 }, (_, i) => ({ id: i, x: 100, y: 100, w: 60, h: 13, pri: i === 4 ? 9 : 0 }));
  const lay = layoutLabels(crowd);
  assert.equal(lay.length, 10, 'no label is dropped');
  assert.deepEqual([lay[4].x, lay[4].y, lay[4].moved], [100, 100, false], 'the priority label stays where it wanted');
  for (let i = 0; i < lay.length; i++) for (let j = i + 1; j < lay.length; j++) {
    const a = lay[i], b = lay[j], clash = a.x < b.x + 60 && a.x + 60 > b.x && a.y < b.y + 13 && a.y + 13 > b.y;
    assert.ok(!clash, `labels ${i} and ${j} overlap`);
  }
  assert.ok(lay.filter(l => l.moved).length === 9, 'the others moved to free space');
  const edge = layoutLabels([{ id: 'a', x: -20, y: -5, w: 50, h: 12, pri: 1 }], { bounds: [0, 0, 300, 200] })[0];
  assert.ok(edge.x >= 0 && edge.y >= 0, 'labels stay inside the bounds');
  // Ability windows from the game's own cues: the jet runs Windup to Complete and changes shape at Thrust.
  const jet = abilityWindows([[111, 'VTOL.Windup'], [114.7, 'VTOL.Thrust'], [132.8, 'VTOL.Complete'], [140, 'Missile.OnHit']], 600);
  assert.deepEqual([jet[0].kind, jet[0].t0, jet[0].tForm, jet[0].t1, jet[0].exact], ['jet', 111, 114.7, 132.8, true]);
  assert.equal(windowAt(jet, 120, 'jet').kind, 'jet');
  assert.equal(windowAt(jet, 140, 'jet'), null);
  const cloak = abilityWindows([[45.8, 'Stealth.Windup'], [48.4, 'Stealth.BodyEffect'], [48.8, 'Stealth.Cast'], [58.8, 'Stealth.End']], 600);
  assert.deepEqual([cloak[0].kind, cloak[0].t1], ['cloak', 58.8]);
  const shell = abilityWindows([[102.9, 'TurtleShell.Active'], [104.7, 'TurtleShell.Duration']], 600);
  assert.deepEqual([shell[0].kind, shell[0].exact, +(shell[0].t1 - shell[0].t0).toFixed(1)], ['shell', false, 15], 'no end cue: a 15 s estimate');
  const twice = abilityWindows([[10, 'SiegeMode.Windup'], [10.1, 'SiegeMode.Windup'], [14, 'SiegeMode.Cancel'], [20, 'SiegeMode.Windup']], 25);
  assert.equal(twice.length, 2, 'a repeated start cue is one window');
  assert.equal(twice[1].t1, 25, 'an unclosed window stops at the end of the match');
  console.log('viewmath ok');
})().catch(e => { console.error(e); process.exit(1); });
