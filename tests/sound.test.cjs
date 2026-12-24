// The sounds of a clip and how they are mixed: node tests/sound.test.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { KINDS, RATE, voice, placeSounds, mixer } = await import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web/sound.js')));
  const top = x => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0), energy = x => x.reduce((s, v) => s + v * v, 0);
  // The part of the energy below a pitch, by a gentle low-pass run twice.
  const lows = (x, hz) => { const k = 1 - Math.exp(-2 * Math.PI * hz / RATE); let a = 0, b = 0, s = 0; for (const v of x) { a += k * (v - a); b += k * (a - b); s += b * b; } return s / energy(x); };
  const whole = (placed, seconds, blocks = [RATE]) => { const next = mixer(placed), n = Math.round(seconds * RATE), out = [new Float32Array(n), new Float32Array(n)]; for (let at = 0, k = 0; at < n; k++) { const size = Math.min(n - at, blocks[k % blocks.length]), part = next(size); assert.equal(part[0].length, size); out[0].set(part[0], at); out[1].set(part[1], at); at += size; } return out; };

  for (const kind of ['shot', 'hit', 'bounce', 'miss', 'death', 'glom', 'fire', 'missile', 'stick', 'mortar', 'mine', 'ram', 'bubble', 'smoke', 'blink', 'jet', 'cloak', 'pulse', 'heal', 'wall', 'ramp', 'shell', 'siege', 'raise', 'burn', 'capture']) assert.ok(KINDS.includes(kind), kind);
  for (const kind of KINDS) {
    const takes = [0, 1, 2, 3].map(t => voice(kind, t));
    for (const v of takes) {
      assert.ok(v.every(Number.isFinite), kind); const peak = top(v); assert.ok(peak > .8 && peak <= .901, `${kind} peaks at ${peak}`);
      assert.ok(Math.abs(v[0]) < .01 && Math.abs(v.at(-1)) < .001 && top(v.slice(-240)) < .01, `${kind} starts and ends quietly`);
      assert.ok(Math.abs(v.reduce((s, x) => s + x, 0) / v.length) < .001, `${kind} has no offset`);
    }
    for (let a = 0; a < 4; a++) for (let b = 0; b < a; b++) { const n = Math.min(takes[a].length, takes[b].length); let diff = 0; for (let i = 0; i < n; i++) diff += (takes[a][i] - takes[b][i]) ** 2; assert.ok(diff > .1 * energy(takes[a]), `${kind}: takes ${a} and ${b} differ`); }
  }

  for (const odd of ['nothing like it', 'constructor', undefined, null]) { assert.ok(top(voice(odd)) > .8); assert.ok(top(whole([{ at: 0, kind: odd }], .3)[0]) > .05, 'an unknown kind is still heard'); }
  assert.ok(whole([{ at: 0, kind: 'shot', gain: NaN, pan: NaN, weight: NaN, far: NaN }], .3)[0].every(Number.isFinite));

  // Heavier is deeper and longer, farther is duller, and a missile that lands is not an explosion.
  assert.ok(lows(voice('shot', 0, { weight: 1 }), 80) > lows(voice('shot', 0, { weight: 0 }), 80)); assert.ok(voice('shot', 0, { weight: 1 }).length > voice('shot', 0, { weight: 0 }).length);
  assert.ok(lows(voice('hit', 0, { far: 1 }), 400) > lows(voice('hit', 0), 400));
  assert.ok(lows(voice('stick'), 120) < .15 * lows(voice('mine'), 120));

  // Loud things are louder than quiet ones: the strongest 0.3 s of each, at the same gain.
  const loud = kind => { const [l] = whole([{ at: 0, kind }], 2); let best = 0; for (let i = 0; i + 14400 <= l.length; i += 2400) best = Math.max(best, energy(l.subarray(i, i + 14400))); return best; };
  assert.ok(loud('death') > loud('shot') && loud('shot') > loud('bounce')); for (const kind of ['bubble', 'smoke', 'blink', 'jet', 'cloak', 'pulse', 'heal', 'ramp', 'shell', 'siege', 'raise', 'capture']) assert.ok(loud(kind) < loud('shot') / 4, `${kind} stays behind the guns`);

  // Doubles within 45 ms are heard once, as the louder one.
  const times = Array.from({ length: 101 }, (_, i) => i / 10), put = placeSounds([{ t: 1, kind: 'shot', gain: .4, pan: -.5, weight: 0 }, { t: 1.02, kind: 'shot', gain: .8, pan: .5, weight: 1 }, { t: 1.03, kind: 'hit', gain: 1 }, { t: 1.2, kind: 'shot', gain: .5 }, { t: 40, kind: 'shot', gain: 1 }], times, 10);
  assert.deepEqual(put.map(e => [e.kind, e.gain, e.weight]), [['shot', .8, 1], ['hit', 1, undefined], ['shot', .5, undefined]]); assert.equal(put[0].pan, .5); assert.ok(Math.abs(put[0].at - 1) < 1e-9);

  // A crowded fight, given out of order: never past the ceiling, and the same however it is cut up.
  const fight = Array.from({ length: 120 }, (_, i) => ({ at: (i * .37) % 4, kind: KINDS[i * 5 % KINDS.length], gain: 1, pan: (i % 5 - 2) / 2, weight: i % 3 / 2, far: i % 4 / 3 })).concat(Array.from({ length: 30 }, () => ({ at: 2, kind: 'death', gain: 1, pan: 0 })));
  const one = whole(fight, 5), two = whole(fight, 5, [1, 777, 9600, 255, 256, 257]); assert.ok(Math.max(top(one[0]), top(one[1])) <= .9 && top(one[0]) > .5);
  for (const c of [0, 1]) assert.ok(one[c].every((v, i) => v === two[c][i]), 'the same for any block size');
  // A death pushes other sounds down, and one side stays on its side.
  const shotOnly = whole([{ at: .3, kind: 'jet', pan: -1 }], 1), under = whole([{ at: .3, kind: 'jet', pan: -1 }, { at: .3, kind: 'death', pan: 1 }], 1);
  assert.equal(top(shotOnly[1]) < 1e-6, true); assert.ok(energy(under[0]) < .6 * energy(shotOnly[0]), 'a death is heard over the rest');
  assert.ok(whole([], .1)[0].every(v => v === 0));
  { const at = Array.from({ length: 20 }, (_, i) => i / 10), two = src => placeSounds([{ t: 1, kind: 'shot', gain: .5, src: 'a' }, { t: 1.01, kind: 'shot', gain: .5, src }], at, 10).length;
    assert.deepEqual([two('a'), two('b')], [1, 2], 'one gun never hides another'); }
  console.log('sounds: ok');
})().catch(e => { console.error(e); process.exit(1); });
