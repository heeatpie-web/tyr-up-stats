// Checks the replay viewer's pure maths: which side of a tank a shell struck (world +Y is south).
const assert = require('assert'), path = require('path'), { pathToFileURL } = require('url');
(async () => {
  const { impactZone, impactPanel, depthColor, depthRaster } = await import(pathToFileURL(path.join(__dirname, '..', 'tyr_tracker', 'web', 'viewmath.js')).href);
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
  console.log('viewmath ok');
})().catch(e => { console.error(e); process.exit(1); });
