// Writes an MP4 video file from already encoded H.264 frames and AAC sound (no dependencies, no page needed, so it is tested in Node).
// The index goes before the pictures, so a player or a chat app can start and seek without the whole file.

const text = s => Uint8Array.from(s, c => c.charCodeAt(0));
const join = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const u8 = (...v) => Uint8Array.from(v);
const u16 = (...v) => Uint8Array.from(v.flatMap(n => [n >> 8 & 255, n & 255]));
const u32 = (...v) => { const b = new Uint8Array(v.length * 4), d = new DataView(b.buffer); v.forEach((n, i) => d.setUint32(i * 4, n)); return b; };   // takes negative numbers too
const box = (type, ...body) => { const data = join(body); return join([u32(data.length + 8), text(type), data]); };
const full = (type, version, flags, ...body) => box(type, u32(version * 2 ** 24 + flags), ...body);
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9 }, TRANSFER = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 }, SPACE = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

const TICKS = 512;          // clock ticks per frame, so every frame time is exact
const AAC = 1024, RATE = 48000, MS = 1000;
// Equal neighbours as [how many, value] pairs, the way MP4 keeps its tables.
const runs = list => { const out = []; for (const v of list) if (out.length && out.at(-1)[1] === v) out.at(-1)[0]++; else out.push([1, v]); return out; };
const descriptor = (tag, ...body) => { const data = join(body); return join([u8(tag, 0x80, 0x80, 0x80, data.length), data]); };

function track({ id, kind, scale, length, ms, skip = 0, size = [0, 0], entry, samples, each, shift = null, chunks, chunkAt }) {
  const video = kind === 'vide', keys = video ? samples.flatMap((s, i) => (s.key ? [i + 1] : [])) : null, perChunk = [];
  chunks.forEach((n, i) => { if (!perChunk.length || perChunk.at(-1)[1] !== n) perChunk.push([i + 1, n, 1]); });
  const table = box('stbl', full('stsd', 0, 0, u32(1), entry), full('stts', 0, 0, u32(1, samples.length, each)),
    ...(shift ? [full('ctts', 1, 0, u32(shift.length, ...shift.flat()))] : []), ...(keys ? [full('stss', 0, 0, u32(keys.length), u32(...keys))] : []),
    full('stsc', 0, 0, u32(perChunk.length, ...perChunk.flat())), full('stsz', 0, 0, u32(0, samples.length), u32(...samples.map(s => s.data.length))), full('stco', 0, 0, u32(chunkAt.length), u32(...chunkAt)));
  return box('trak', full('tkhd', 0, 3, u32(0, 0, id, 0, ms, 0, 0), u16(0, 0, video ? 0 : 0x100, 0), MATRIX, u32(size[0] * 65536, size[1] * 65536)),
    box('edts', full('elst', 0, 0, u32(1, ms, skip, 0x10000))),
    box('mdia', full('mdhd', 0, 0, u32(0, 0, scale, length), u16(0x55C4, 0)), full('hdlr', 0, 0, u32(0), text(kind), u32(0, 0, 0), text(video ? 'Video\0' : 'Sound\0')),
      box('minf', video ? full('vmhd', 0, 1, u16(0, 0, 0, 0)) : full('smhd', 0, 0, u16(0, 0)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), table)));
}

// frames: [{ data, key, at }] in the order the encoder gave them, `at` being each one's place in the video. avcC: the decoder's setup, from the encoder.
// audio: { head, packets: [{ data }], skip } of AAC at 48 kHz, or null; skip: samples of silence the encoder put first. Returns the file as a list of byte arrays.
export function writeMp4({ width, height, fps, avcC, color = null, frames, audio = null }) {
  if (!frames.length || !frames[0].key) throw new Error('A video has to start with a keyframe.');
  const ms = Math.round(frames.length * MS / fps), sound = audio?.packets ?? [], moved = frames.map((f, i) => (f.at - i) * TICKS);
  // Pictures and sound take turns, about half a second each, so a player reads on without jumping about.
  const turn = Math.max(1, Math.round(fps / 2)), pics = [], bits = [], order = []; let heard = 0;
  for (let i = 0; i < frames.length; i += turn) {
    const some = frames.slice(i, i + turn), until = i + turn >= frames.length ? sound.length : Math.min(sound.length, Math.ceil((i + turn) / fps * RATE / AAC));
    pics.push(some.length); order.push([0, some]); if (until > heard) { bits.push(until - heard); order.push([1, sound.slice(heard, until)]); heard = until; }
  }
  const shade = color && SPACE[color.matrix] != null ? [box('colr', text('nclx'), u16(PRIMARIES[color.primaries] ?? 2, TRANSFER[color.transfer] ?? 2, SPACE[color.matrix]), u8(color.fullRange ? 128 : 0))] : [];
  const avc1 = box('avc1', u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(24, 0xFFFF), box('avcC', avcC), ...shade);
  const mp4a = audio && box('mp4a', u32(0), u16(0, 1), u32(0, 0), u16(2, 16, 0, 0), u32(RATE * 65536), full('esds', 0, 0, descriptor(3, u16(2), u8(0), descriptor(4, u8(0x40, 0x15, 0, 0, 0), u32(0, 0), descriptor(5, audio.head)), descriptor(6, u8(2)))));
  const moov = places => box('moov', full('mvhd', 0, 0, u32(0, 0, MS, ms, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 3)),
    track({ id: 1, kind: 'vide', scale: fps * TICKS, length: frames.length * TICKS, ms, size: [width, height], entry: avc1, samples: frames, each: TICKS, shift: moved.some(Boolean) ? runs(moved) : null, chunks: pics, chunkAt: places[0] }),
    ...(sound.length ? [track({ id: 2, kind: 'soun', scale: RATE, length: sound.length * AAC, ms: Math.min(ms, Math.floor((sound.length * AAC - (audio.skip ?? 0)) * MS / RATE)), skip: audio.skip ?? 0, entry: mp4a, samples: sound, each: AAC, chunks: bits, chunkAt: places[1] })] : []));
  const head = box('ftyp', text('isom'), u32(0x200), text('isomiso2avc1mp41')), index = moov([pics.map(() => 0), bits.map(() => 0)]).length;   // as long as with the real places in it
  const places = [[], []], total = order.reduce((n, [, list]) => n + list.reduce((k, s) => k + s.data.length, 0), 8); let at = head.length + index + 8;
  if (at + total > 0xFFFFFFFF) throw new Error('The video is too large for MP4. Pick a shorter range.');
  for (const [which, list] of order) { places[which].push(at); for (const s of list) at += s.data.length; }
  return [head, moov(places), u32(total), text('mdat'), ...order.flatMap(([, list]) => list.map(s => s.data))];
}
