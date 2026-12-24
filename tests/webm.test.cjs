// The video file writer and the follow camera: node tests/webm.test.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '../tyr_tracker/web', name)));

// Reads EBML back: [id, start of data, size] for each element between two places.
function read(b, from, to) {
  const out = [];
  for (let i = from; i < to;) {
    const lead = b[i], idLen = Math.clz32(lead) - 23; let id = 0; for (let k = 0; k < idLen; k++) id = id * 256 + b[i + k]; i += idLen;
    const len = Math.clz32(b[i]) - 23; let size = b[i] & (0xff >> len); for (let k = 1; k < len; k++) size = size * 256 + b[i + k]; i += len;
    out.push([id, i, size]); i += size;
  }
  return out;
}
const num = (b, [, at, size]) => { let v = 0; for (let k = 0; k < size; k++) v = v * 256 + b[at + k]; return v; };

(async () => {
  const { writeWebm, vint } = await load('webm.js'), { steadyPoint } = await load('viewmath.js');
  assert.deepEqual([...vint(5)], [0x85]); assert.deepEqual([...vint(127)], [0x40, 127]); assert.equal(vint(3, true).length, 8);

  const frames = Array.from({ length: 150 }, (_, i) => ({ key: i % 60 === 0, data: new Uint8Array(20 + i).fill(i) }));
  const b = Buffer.concat(writeWebm({ width: 640, height: 480, fps: 30, frames }));
  const top = read(b, 0, b.length); assert.deepEqual(top.map(x => x[0]), [0x1A45DFA3, 0x18538067]);
  const [, segAt, segSize] = top[1]; assert.equal(segAt + segSize, b.length, 'the segment ends with the file');
  const parts = read(b, segAt, b.length), find = id => parts.filter(p => p[0] === id);
  const info = read(b, find(0x1549A966)[0][1], find(0x1549A966)[0][1] + find(0x1549A966)[0][2]);
  assert.equal(b.readDoubleBE(info.find(x => x[0] === 0x4489)[1]), 5000, 'five seconds long');
  // Every frame is there, once, evenly spaced.
  const times = [];
  for (const [, at, size] of find(0x1F43B675)) { const kids = read(b, at, at + size), start = num(b, kids[0]); for (const k of kids.slice(1)) times.push(start + b.readInt16BE(k[1] + 1)); }
  assert.equal(times.length, 150); times.forEach((t, i) => assert.equal(t, Math.round(i * 1000 / 30)));
  // The index points at real clusters, one for each keyframe.
  const cues = read(b, find(0x1C53BB6B)[0][1], find(0x1C53BB6B)[0][1] + find(0x1C53BB6B)[0][2]); assert.equal(cues.length, 3);
  for (const c of cues) { const [time, track] = read(b, c[1], c[1] + c[2]), pos = num(b, read(b, track[1], track[1] + track[2])[1]); assert.equal(b.readUInt32BE(segAt + pos), 0x1F43B675); assert.equal(num(b, time) % 2000, 0); }
  assert.throws(() => writeWebm({ width: 2, height: 2, fps: 30, frames: [{ key: false, data: new Uint8Array(1) }] }));

  // A clip without sound is the same file as before sound existed, to the byte.
  assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'), 'ca560e96a8e36202beb4cde5d1cd3ec6ae19484284fd52878b468c1aab3d09ef');
  { const packets = Array.from({ length: 250 }, (_, i) => ({ ms: i * 20, data: new Uint8Array(9).fill(i) })), s = Buffer.concat(writeWebm({ width: 640, height: 480, fps: 30, frames, audio: { head: null, packets } }));
    const [, sAt] = read(s, 0, s.length)[1], all = read(s, sAt, s.length), track = all.find(p => p[0] === 0x1654AE6B), kinds = read(s, track[1], track[1] + track[2]).map(k => num(s, read(s, k[1], k[1] + k[2]).find(q => q[0] === 0x83))); assert.deepEqual(kinds, [1, 2]);
    const seen = { 1: [], 2: [] }; for (const [, at, size] of all.filter(p => p[0] === 0x1F43B675)) { const kids = read(s, at, at + size), start = num(s, kids[0]); for (const k of kids.slice(1)) seen[s[k[1]] & 15].push(start + s.readInt16BE(k[1] + 1)); }
    assert.deepEqual(seen[1], times, 'the pictures keep their times'); assert.deepEqual(seen[2], packets.map(p => p.ms), 'every bit of sound, in order'); }
  // The sounds themselves: audible, never past full scale, silent at the end, and the same every time.
  const { KINDS, RATE, voice, placeSounds, mixer } = await load('sound.js');
  for (const kind of KINDS) for (const take of [0, 1]) { const v = voice(kind, take); let peak = 0; for (const x of v) { assert.ok(Number.isFinite(x)); peak = Math.max(peak, Math.abs(x)); } assert.ok(peak > .8 && peak <= .91, `${kind} peaks at ${peak}`); assert.ok(Math.abs(v.at(-1)) < .01); }
  assert.notDeepEqual([...voice('shot', 0).slice(100, 200)], [...voice('shot', 1).slice(100, 200)], 'takes differ');
  // Ten match seconds shown at 4x and then at real time: a sound lands where its moment is seen.
  const clockOf = [...Array.from({ length: 20 }, (_, i) => i * .4), ...Array.from({ length: 20 }, (_, i) => 8 + i * .1)], put = placeSounds([{ t: 8.55, kind: 'hit', gain: 1 }, { t: 4, kind: 'shot', gain: 1 }, { t: 4.01, kind: 'shot', gain: .5 }, { t: 99, kind: 'shot', gain: 1 }], clockOf, 10);
  assert.deepEqual(put.map(q => [q.kind, +q.at.toFixed(3)]), [['shot', 1], ['hit', 2.55]], 'in video time, doubles merged, outside the clip dropped');
  { const next = mixer(put.map(q => ({ ...q, pan: -1 }))), left = [], right = []; for (let i = 0; i < 40; i++) { const [l, r] = next(RATE / 10); left.push(...l); right.push(...r); }
    const first = left.findIndex(v => Math.abs(v) > .02) / RATE; assert.ok(first >= 1 && first < 1.01, `heard at ${first} s`); assert.ok(right.every(v => Math.abs(v) < 1e-6), 'panned left'); assert.ok(left.every(v => Math.abs(v) <= 1)); }
  { const next = mixer(Array.from({ length: 40 }, () => ({ at: 0, kind: 'death', gain: 1, pan: 0 }))), [l] = next(RATE); assert.ok(l.every(v => Math.abs(v) <= 1), 'forty at once still fits'); }

  // A clip with a size limit: it fits, whatever happens in it, and one that would have fitted anyway keeps its quality.
  { const { pacer, rateLeft } = await load('webm.js'), run = (limit, size, guess = null, total = 900, slope = 18) => { const p = pacer({ base: 38, limit, total, fps: 30, guess }), late = [], qs = []; let used = 0; const flush = () => { const [i, q] = late.shift(), n = size(i) * (i % 60 ? 1 : 5) * 2 ** ((38 - q) / slope); used += n; p.took(n, q); };
      for (let i = 0; i < total; i++) { const q = p.next(); qs.push(q); late.push([i, q]); if (late.length > 6) flush(); } while (late.length) flush(); return { used, qs }; };
    const calm = run(20e6, () => 9000); assert.ok(calm.qs.every(q => q === 38), 'room to spare: nothing is taken away');
    for (const [name, size] of [['steady', () => 45000], ['busy at the end', i => (i < 600 ? 15000 : 55000)], ['busy at the start', i => (i < 300 ? 70000 : 8000)]]) { const r = run(20e6, size); assert.ok(r.used <= 20e6, `${name}: ${(r.used / 1e6).toFixed(1)} MB`); assert.ok(r.qs.every((q, i) => !i || Math.abs(q - r.qs[i - 1]) <= 4), 'no jumps'); }
    { const at = { limit: 20e6, total: 900, fps: 30 }, even = rateLeft({ ...at, sent: 0, came: 0, used: 0 }); assert.ok(even * 30 / 8 <= 19.1e6 && even * 30 / 8 > 18.5e6);
      assert.ok(Math.abs(rateLeft({ ...at, sent: 450, came: 450, used: 9.5e6 }) / even - 1) < .01, 'on course: as before'); assert.ok(rateLeft({ ...at, sent: 450, came: 450, used: 14e6 }) < even * .6); assert.ok(rateLeft({ ...at, sent: 450, came: 430, used: 5e6 }) > even); assert.ok(rateLeft({ ...at, sent: 880, came: 880, used: 30e6 }) > 0); }
    const far = run(20e6, () => 45000, 41e6); assert.ok(far.used <= 20e6 && far.used > 15e6, `uses the room it has: ${(far.used / 1e6).toFixed(1)} MB`); for (const slope of [12, 24]) { const r = run(20e6, () => 35000, 32e6, 900, slope); assert.ok(r.used <= 20e6, `an encoder that differs: ${(r.used / 1e6).toFixed(1)} MB`); } assert.ok(run(Infinity, () => 9e5).qs.every(q => q === 38)); }

  const line = t => (t < 0 || t > 10 ? null : { x: t * 100, y: 5 });
  assert.ok(Math.abs(steadyPoint(line, 5).x - 500) < 1e-9); assert.ok(steadyPoint(line, 0).x > 0); assert.equal(steadyPoint(() => null, 3), null);
  console.log('webm and follow camera: ok');
})().catch(e => { console.error(e); process.exit(1); });
