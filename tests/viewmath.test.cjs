// Checks the replay viewer's pure maths: which side of a tank a shell struck (world +Y is south).
const assert = require('assert'), path = require('path'), { pathToFileURL } = require('url');
(async () => {
  const { impactZone, impactPanel, depthColor, depthRaster, layoutLabels, abilityWindows, windowAt, groupCamera, shotQueue, curveAt, flightsOf, flightNow, flightForm, fightLanes, openingEnds, offTankM, spotOn, turretCut, flightHeight, flightShare, fillGaps, turnedBy, flightRows, stands, wallLevels, deployForm, turretJoint } = await import(pathToFileURL(path.join(__dirname, '..', 'tyr_tracker', 'web', 'viewmath.js')).href);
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
  assert.deepEqual([shell[0].kind, shell[0].exact, +(shell[0].t1 - shell[0].t0).toFixed(1)], ['shell', false, 16.8], 'nothing says when it ended: two seconds to close and fifteen up');
  const twice = abilityWindows([[10, 'SiegeMode.Windup'], [10.1, 'SiegeMode.Windup'], [14, 'SiegeMode.Cancel'], [20, 'SiegeMode.Windup']], 25);
  assert.equal(twice.length, 2, 'a repeated start cue is one window');
  assert.equal(twice[1].t1, 25, 'an unclosed window stops at the end of the match');
  // The group camera has pulled back before a far tank arrives, and never jumps.
  const small = { x0: 45, x1: 55, y0: 45, y1: 55 }, big = { x0: 10, x1: 60, y0: 40, y1: 60 }, boxes = Array.from({ length: 60 }, (_, i) => (i >= 30 && i < 40 ? big : small));
  const cam = groupCamera(boxes, { width: 100, height: 100, step: .5 });
  assert.ok(Math.abs(cam(0).zoom - 10) < .01 && cam(30).zoom < 3.2 && cam(35).zoom < 2.2, 'zooms to fit the group');
  for (let i = 0; i < 59; i += .25) assert.ok(Math.abs(Math.log(cam(i + .25).zoom / cam(i).zoom)) < .2, 'the zoom moves smoothly');
  // Action cam cards in a clip: at 2x speed, with shots close together, each stays up at least 2.5 s of video.
  const shots = [{ end: 1, p: 0 }, { end: 2, p: 5 }, { end: 20, p: 1 }], next = shotQueue(shots, q => q.p), runs = [];
  for (let f = 0; f < 600; f++) { const got = next(f / 30 * 2, f / 30)?.shot ?? null; if (runs.at(-1)?.s !== got) runs.push({ s: got, n: 0 }); runs.at(-1).n++; }
  assert.deepEqual(runs.filter(q => q.s).map(q => q.s.end), [1, 2, 20], 'each shot is shown once, in turn'); assert.ok(runs.filter(q => q.s).every(q => q.n >= 74), 'no card flickers');
  { const burst = { end: 1, last: 3 }, alone = { end: 1.5 }, q = shotQueue([burst, alone], () => 1); let up = 0, then = null; for (let f = 0; f < 240; f++) { const got = q(f / 30, f / 30)?.shot; if (got === burst) up++; else if (got && !then) then = got; } assert.ok(up / 30 > 4.4, 'a burst is not cut off before its last shell'); assert.equal(then, alone); }
  // Ikarus: recorded heights of a real flight (metres), 3 m above a bumpy drawn ground. It must leave the ground before the engines
  // fire, as it did in the game, and never jump: that was the hop.
  const zs = [[34, 1], [36, 1], [37.7, 1], [37.8, 3.4], [38.2, 8.8], [38.7, 12.4], [39.1, 14.4], [39.5, 17.2], [40, 23], [41, 39], [42, 50], [43, 62], [44, 62], [45, 45], [46, 24], [47, 16], [49, 9], [51, 5], [52, 1.4], [52.4, 1.2], [53, 1.1], [54, 1.2], [56, 1]];
  const rows = zs.map(([t, z]) => [t, t * 2500, 0, z, 350 + t, 0, 0]), ground = x => 4 + Math.sin(x / 900) * 0.8;
  const [F] = flightsOf(abilityWindows([[35.7, 'VTOL.Windup'], [39.1, 'VTOL.Thrust'], [52.2, 'VTOL.Complete']], 600), rows, r => r[3] - 1), high = t => { const g = ground(t * 2500); return flightNow([F], t) ? flightHeight(F, t, g, ground) : g; };
  assert.ok(F.land >= 51 && F.land <= 53, `lands at ${F.land}`);
  assert.ok(high(38.7) - ground(38.7 * 2500) > 8, 'off the ground before the engines fire');
  let worst = 0; for (let t = 35; t < 55; t += 1 / 60) worst = Math.max(worst, Math.abs(high(t + 1 / 60) - high(t)));
  assert.ok(worst < 0.6, `no jump between two pictures (${worst.toFixed(2)} m)`);
  assert.ok(Math.abs(high(43.5) - 65) < 3.5, 'at the height the replay recorded');
  assert.deepEqual([flightForm(F, 36), flightForm(F, 45), flightForm(F, 53.2)], [0, 1, 0], 'tank, plane, tank');
  // Without a cue for the end, it flies until it is down again, not for a fixed 8 seconds.
  const [G] = flightsOf(abilityWindows([[35.7, 'VTOL.Windup'], [39.1, 'VTOL.Thrust']], 600), rows, r => r[3] - 1); assert.ok(G.land >= 51, 'still in the air until it lands');
  // Two real flights that were drawn along the ground: one levels off at 20 m after its last cue, one has no cue for the end and stays at 65 m.
  const fly = (pts, cues) => { const own = pts.map(([t, z]) => [t, t * 3000, 0, z, 0, 0, 0]), [J] = flightsOf(abilityWindows(cues, 600), own, r => r[3]); return { J, up: t => flightHeight(J, t, 0, () => 0) }; };
  const dive = fly([[127, 1], [131, 11], [134, 45], [137, 45], [139.5, 12], [141, 17], [141.6, 19.5], [142.1, 20], [142.6, 19.8], [143.1, 19], [143.6, 14], [144.1, 7.5], [144.6, 0], [145.1, 0], [145.6, 0], [146.1, 0], [147, 0]], [[127.9, 'VTOL.Windup'], [130.9, 'VTOL.Thrust'], [143.5, 'VTOL.Complete']]);
  assert.equal(dive.J.land, 144.6, 'level flight is not a landing'); assert.ok(dive.up(140.5) > 12); assert.ok(dive.J.t1 >= 143.5 + 0.87, 'time to turn back into a tank');
  const lost = fly([[203, 0], [206.5, 14], [208, 40], [210, 56], [211, 65], [212, 65], [213, 58]], [[203.1, 'VTOL.Windup'], [206.5, 'VTOL.Thrust']]); assert.ok(lost.up(211) > 60, 'its landing was never recorded: still up');
  // Where its flight path and its track on the ground disagree, it moves over from one to the other instead of jumping.
  assert.deepEqual([0, 0.3, 5, 9.7, 10].map(t => +flightShare({ t0: 0, t1: 10 }, t).toFixed(2)), [0, 0.5, 1, 0.5, 0]);
  assert.deepEqual(fillGaps([[0], [0.2], [2], [2.2]], [[0.1], [0.3], [1], [1.5], [1.9], [3]]).map(r => r[0]), [0, 0.2, 1, 1.5, 2, 2.2, 3]); assert.equal(turnedBy(350, 10, 0.5), 360);
  assert.equal(curveAt([[0, 1], [1, 1], [2, 9], [3, 9]], 1, 0.5), 1); for (let t = 0; t < 3; t += .1) { const v = curveAt([[0, 1], [1, 1], [2, 9], [3, 9]], 1, t); assert.ok(v >= 1 && v <= 9, 'a curve never swings past its points'); }
  assert.ok(Math.abs(curveAt([[0, 350], [1, 10]], 1, 0.5, true) - 360) < 1e-9, 'angles go the short way round');
  // Old matches: nose up in a climb, left wing down (negative) in a turn to the left, as the replay's own numbers have it.
  const turn = flightRows([0, .5, 1, 1.5].map(t => [t, 90 - t * 50, null, 10 + t * 10]), t => ({ x: 0, y: t * 2500 })); assert.ok(turn[1][5] > 15 && turn[1][6] < -50, `pitch ${turn[1][5]}, roll ${turn[1][6]}`);
  // Tank size: zooming in, a tank always grows on screen, never faster than the map, and never jumps.
  const { tankScale, tracerFade, TRACER, blastAt, trackMarks, shotBursts, clipShots, clipBursts, captureLines, captureAt, blocksLeft } = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/viewmath.js')));
  for (const most of [3.4, 4.2]) for (let px = .5, was = null; px < 400; px *= 1.05) {
    const drawn = px * tankScale(px, most); if (was) { const grew = drawn / was; assert.ok(grew > 1.008 && grew <= 1.05 + 1e-9, `at ${px.toFixed(1)} px it grew ${grew.toFixed(3)}`); } was = drawn;
  }
  assert.ok(4.3 * tankScale(4.3) > 12 && tankScale(150) < 1.02, 'readable from afar, true to the map up close');
  assert.deepEqual([tracerFade(0).path, tracerFade(TRACER.linger).path, tracerFade(9).path], [1, 0, 0]); assert.ok(tracerFade(1.2).path > .6, 'still easy to see after a second');
  assert.equal(blastAt(-.1), null); assert.equal(blastAt(5), null); assert.ok(blastAt(.05).flash > .5 && blastAt(1.5).flash === 0 && blastAt(1.5).smoke > 0);
  { const drive = Array.from({ length: 30 }, (_, i) => [i, i * 1000, 0]);
    const [run] = trackMarks(drive, 20.5, { keep: 5 }); assert.deepEqual([run[0][0], run.at(-1)[0]], [16, 20], 'the last five seconds, nothing from the future');
    assert.equal(trackMarks([[0, 0, 0], [1, 900, 0], [2, 60000, 0], [3, 60900, 0]], 3).length, 2, 'no line across a teleport');
    assert.equal(trackMarks([[0, 0, 0], [1, 900, 0], [6, 1500, 0], [7, 2400, 0]], 7).length, 2, 'nor across a time out of sight');
    assert.equal(trackMarks(drive, 20, { keep: 10, flown: [[13, 16]] }).length, 2, 'none in the air'); assert.equal(trackMarks([[0, 0, 0], [1, 1, 0], [2, 2, 0]], 2).length, 0, 'none standing still'); }
  { const S = (end, targetTank, by, x0 = 0) => ({ end, t: end - .3, targetTank, by, x0, y0: 0 }), all = [S(1, 'A', 'x'), S(1.1, 'B', 'x'), S(1.6, 'A', 'y'), S(2.4, 'A', 'z'), S(6, 'A', 'x')], bursts = shotBursts(all);
    assert.deepEqual(bursts.map(b => [b.target, b.shots.length, b.end, b.last]), [['A', 3, 1, 2.4], ['B', 1, 1.1, 1.1], ['A', 1, 6, 6]], 'by target, never two tanks in one');
    assert.ok(shotBursts(Array.from({ length: 30 }, (_, i) => S(i, 'A', 'x')), { gap: 1.2, most: 2.5 }).every(b => b.last - b.end <= 2.5), 'a long siege is still split up');
    const far = S(9, 'B', 'far', 99999), mine = S(9, 'B', 'me', 99999), onMe = S(9, 'me', 'far', 99999), near = S(9, 'B', 'n', 10), kept = clipShots([far, mine, onMe, near], 'me', x => x < 1000);
    assert.deepEqual([far, mine, onMe, near].map(s => kept.has(s)), [false, true, true, true]); assert.equal(clipShots([far], null, () => false).size, 0);
    // The Action cam of a clip: only what lands on a tank in the picture, for the tank it follows too.
    const V = (target, by, end) => ({ target, end, shots: [{ shooter: { name: by } }] }), volleys = [V('me', 'far', 1), V('away', 'me', 2), V('near', 'me', 3), V('near', 'far', 4)], seen = (who, t) => who !== 'away' && t < 5;
    assert.deepEqual(clipBursts(volleys, 'me', seen).map(b => b.end), [1, 3]); assert.deepEqual(clipBursts(volleys, null, seen).map(b => b.end), [1, 3, 4]); }
  // Base capture: a zone's points are the other team's progress on it, and a zone without a team is team 0's.
  { const tel = { objectives: { capture: [{ team: null, points: [[10, 5], [20, 60], [30, 0]] }, { team: 1, points: [[40, 100]] }] } }, L = captureLines(tel, 0);
    assert.deepEqual([5, 12, 25, 31].map(t => captureAt(L.theirs, t)), [0, 5, 60, 0]); assert.deepEqual([39, 41].map(t => captureAt(L.ours, t)), [0, 100]);
    assert.deepEqual(captureLines(tel, 1).ours, L.theirs); assert.deepEqual(captureLines({ capture: [{ team: 1, max_points: 0 }] }, 0), { ours: [], theirs: [] });
    assert.equal(captureLines({ capture: [{ team: 1, max_points: 40 }] }, 0), null, 'an old match that only kept the highest value'); assert.equal(captureLines({}, 0), null); assert.equal(captureLines(tel, undefined), null); }
  assert.deepEqual([9, 10, 12.5, 28].map(t => blocksLeft([[10, 3], [12, 1], [27.5, 0]], t)), [null, 3, 1, null]); assert.equal(blocksLeft(undefined, 5), null);
  // Ramps and walls last until the replay says they are gone.
  assert.deepEqual([stands({ t: 10, end: null }, 9), stands({ t: 10, end: null }, 900), stands({ t: 10, end: 20 }, 20), stands({ t: 10, end: 20 }, 21)], [false, true, true, false]);
  { const [low, high, side, later] = [{ t: 1, x: 0, y: 0, z: 0, end: 50 }, { t: 5, x: 30, y: 0, z: 180, end: null }, { t: 6, x: 530, y: 0, z: 10, end: null }, { t: 60, x: 0, y: 0, z: 180, end: null }];
  const levels = wallLevels([high, low, side, later]); assert.deepEqual([low, high, side, later].map(w => levels.get(w)), [0, 1, 0, 0], 'stacked, side by side, and after the lower one went'); }
  const siegeWin = [{ kind: 'siege', t0: 10, t1: 20 }]; assert.deepEqual([9, 11, 15, 21, 23].map(t => deployForm(siegeWin, t, 'siege', 2)), [0, .5, 1, .5, 0]);
  assert.deepEqual([deployForm([{ kind: 'siege', t0: 10, t1: 11 }], 11.5, 'siege', 2), deployForm(null, 5, 'siege', 2)], [.25, 0], 'cancelled halfway, it goes back from there');
  // A turret turns about its own joint, given the way the renderer's vertices are: forward, right, up. Swapped, Helio's swung around in a circle.
  assert.deepEqual([turretJoint({ pivot: [-2.12, 0, 1.87] }, {}), turretJoint({}, { tx: 0.3, H: 2 })], [[-2.12, 0, 1.87], [0.3, 0, 2]]);
  // A plane over a building did not drive there, so it must not cut a slot through it.
  // How far outside a tank's box a shell ended, in metres (hull facing north-east etc. is turned back first). No height or shape: unknown.
  const box = { L0: -4, L1: 3, W: 2, H: 1.8, th: 3, tx: -1 };
  assert.deepEqual([[300, 0, 100], [450, 0, 100], [0, 350, 100], [0, 0, 500], [-400, 200, 0]].map(([x, y, z]) => +offTankM(box, 0, 0, 0, 0, x, y, z).toFixed(2)), [0, 1.5, 1.5, 2, 0]);
  assert.equal(+offTankM(box, 90, 0, 0, 0, 0, 450, 100).toFixed(2), 1.5, 'turned with the hull'); assert.deepEqual([offTankM(null, 0, 0, 0, 0, 1, 1, 1), offTankM(box, 0, 0, 0, null, 1, 1, 1)], [null, null]);
  // Where on the tank it struck: [right, forward] in metres. A turret is turned back about its own joint.
  const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-6); assert.ok(near(spotOn(200, 100, 0), [1, 2])); assert.ok(near(spotOn(-100, 200, 0, 90, -1), [0, 1]));
  assert.deepEqual([turretCut({ H: 1.87, th: 3.04 }, 'Heavy'), turretCut({ H: 2.82, th: 2.35 }, 'Heavy'), turretCut(null, 'Light')].map(v => +v.toFixed(2)), [2.02, 2.4, 1.8]);
  assert.equal(impactPanel(2.2, 'Heavy', 0, 0, 0, 0, 0, 1000, 2.02).part, 'turret');
  // Fights on the timeline: ones that overlap get a line each.
  assert.deepEqual(fightLanes([{ start: 50, end: 60 }, { start: 10, end: 30 }, { start: 20, end: 40 }, { start: 30, end: 35 }]).map(f => [f.start, f.lane, f.n]), [[10, 0, 1], [20, 1, 2], [30, 0, 3], [50, 0, 4]]);
  // The opening ends a little before the first thing that happens; a match that starts fast has none.
  assert.equal(openingEnds([70, 52.4, 90]), 44.4); assert.deepEqual([openingEnds([18]), openingEnds([]), openingEnds([undefined, null])], [null, null, null]);
  // A supply zone: ten seconds to take, a fresh start when the tank leaves, then empty until it is back.
  const { zoneAt } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../tyr_tracker/web/viewmath.js')));
  const site = { kind: 'ammo', x: 1, y: 2 }, took = [{ kind: 'ammo', x: 1, y: 2, t: 30, ready: 210 }], stays = [{ ...site, done: false, points: [[5, 10], [8, 7]] }, { ...site, done: true, points: [[20, 10], [30, 0]] }];
  const say = (t, c = stays) => { const z = zoneAt(site, took, c, t); return [z.state, +z.share.toFixed(2)]; };
  assert.deepEqual([say(4), say(7), say(12), say(25), say(120), say(211)], [['ready', 1], ['taking', 0.2], ['ready', 1], ['taking', 0.5], ['empty', 0.5], ['ready', 1]]);
  assert.deepEqual([say(25, null), say(7, null)], [['taking', 0.5], ['ready', 1]], 'a match read before stays were kept');
  assert.equal(zoneAt({ ...site, x: 9 }, took, stays, 25).state, 'ready', 'another zone');
  // A raised turret stays up longer than 15 s, a drone scans for 10 s from its arrival, and Maul's capstone makes its ram half as long again.
  const len = (events, talent) => { const [w] = abilityWindows(events, 600, talent); return [w.kind, +(w.t1 - w.t0).toFixed(2), w.exact]; };
  assert.deepEqual(len([[10, 'TurretRaise.Windup'], [29.5, 'TurretRaise.End']]), ['raise', 19.5, true]);
  assert.deepEqual(len([[8, 'Drone.Launch'], [10, 'Drone.Arrival']]), ['drone', 10, false]);
  assert.deepEqual([len([[10, 'Ram']])[1], len([[10, 'Ram']], 'Ram Thrust Duration')[1]], [1.8, 2.7]);
  // The energy bar in pieces of one cast: 150 energy at 40 a cast is three pieces and a bit.
  const { castsHeld } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../tyr_tracker/web/viewmath.js')));
  const bar = (held, max, cost) => { const c = castsHeld(held, max, cost); return [c.now, c.most, +c.step.toFixed(3), +c.paid.toFixed(3)]; };
  assert.deepEqual(bar(0.6, 150, 40), [2, 3, 0.267, 0.533]); assert.deepEqual(bar(1, 100, 50), [2, 2, 0.5, 1]); assert.deepEqual(bar(0.2, 100, 50), [0, 2, 0.5, 0]);
  assert.equal(bar(0.3, 100, 25)[0], 1); assert.equal(bar(0.3, 100, 12.5)[0], 2, 'half the cost, more casts');
  assert.deepEqual([castsHeld(null, 100, 50), castsHeld(.5, 100, 0)], [null, null]);
  // A Repulsor bubble is a fifth of its size after a second, 13.3 m at 15 s and stays that big; its capstone makes it 35% bigger all along. In cm.
  const { bubbleRadius } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../tyr_tracker/web/viewmath.js')));
  assert.deepEqual([-1, 0, .5, 1, 8, 15, 19].map(a => Math.round(bubbleRadius(a))), [0, 0, 133, 266, 798, 1330, 1330]); assert.equal(Math.round(bubbleRadius(15, 1.35)), 1796);
  // The bars over a tank: health, and energy only when the replay tells it, in the look of the list beside the map.
  const { drawBars } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../tyr_tracker/web/effects.js')));
  const drawnBars = (...a) => { const out = [], g = { fillStyle: '', fillRect: (x, y, w, h) => out.push([g.fillStyle, +w.toFixed(1), h]) }; drawBars(g, 50, 10, 40, ...a); return Object.fromEntries(out.map(([c, w]) => [c, w])); };
  assert.equal(drawnBars(.6, null, null)['#4ade80'], 24); assert.equal(drawnBars(.6, null, null)['#2563eb'], undefined); assert.equal(drawnBars(.4, null, null)['#fbbf24'], 16); assert.equal(drawnBars(.1, null, null)['#f87171'], 4);
  { const b = drawnBars(1, .75, castsHeld(.75, 100, 50)); assert.equal(b['#2563eb'], 30); assert.equal(b['#7db8fc'], 20); assert.equal(b['#0b1114'], 1); }   // three quarters full: one cast of two paid for
  // A ring round a tank that only says an ability is on is left out while the name says it too.
  const { ringShown } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../tyr_tracker/web/viewmath.js')));
  assert.deepEqual(['missile', 'jet', 'raise'].map(k => ringShown(k, 'tank')), [false, false, false]); assert.equal(ringShown('missile', 'none'), true); assert.deepEqual(['sonar', 'heal', 'shell'].map(k => ringShown(k, 'tank')), [true, true, true]);
  console.log('viewmath ok');
})().catch(e => { console.error(e); process.exit(1); });
