import { writeMp4 } from './mp4.js';

// Makes videos: encodes a canvas frame by frame (videoWriter, for WebM and MP4) and writes the WebM file (no dependencies, no page needed, so it is tested in Node).
//
// MediaRecorder stamps frames with the clock on the wall: a frame that took half a second to draw became a half-second
// freeze, and the file had no length or index, so players couldn't seek. Here every frame carries its own exact time, and
// the file ends up with a duration, a frame rate and an index of keyframes.

const text = s => new TextEncoder().encode(s);
const join = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const idBytes = id => { const b = []; for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v % 256); return Uint8Array.from(b); };
const uint = (n, least = 1) => { const b = []; for (let v = Math.round(n); v > 0 || b.length < least; v = Math.floor(v / 256)) b.unshift(v % 256); return Uint8Array.from(b); };
const float = n => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, n); return b; };
// A length in EBML's variable form. `wide` always takes 8 bytes, so sizes known late don't move anything.
export function vint(n, wide = false) {
  let len = 1; while (!wide && len < 8 && n >= 2 ** (7 * len) - 1) len++;
  if (wide) len = 8;
  const b = new Uint8Array(len); let v = n;
  for (let i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
  b[0] |= 1 << (8 - len); return b;
}
const node = (id, ...body) => { const data = join(body); return join([idBytes(id), vint(data.length), data]); };

const ID = { ebml: 0x1A45DFA3, segment: 0x18538067, seekHead: 0x114D9B74, seek: 0x4DBB, seekId: 0x53AB, seekPos: 0x53AC, info: 0x1549A966, tracks: 0x1654AE6B, cluster: 0x1F43B675, cues: 0x1C53BB6B };
// The numbers WebM uses for the colour spaces WebCodecs names.
const MATRIX = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 }, TRANSFER = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13 }, PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9 };

// The header every Opus track carries, for an encoder that doesn't hand over its own.
const opusHead = () => { const b = new Uint8Array(19); b.set(text('OpusHead')); const d = new DataView(b.buffer); b[8] = 1; b[9] = 2; d.setUint16(10, 312, true); d.setUint32(12, 48000, true); return b; };

// frames: [{ data: Uint8Array, key: boolean }], in order, one every 1/fps seconds. audio: { head, packets: [{ data, ms }] } of Opus, or null. Returns the file as a list of byte arrays.
export function writeWebm({ width, height, fps, codec = 'V_VP9', color = null, frames, audio = null }) {
  if (!frames.length || !frames[0].key) throw new Error('A video has to start with a keyframe.');
  const ms = i => Math.round(i * 1000 / fps);
  const shade = color && [[0x55B1, MATRIX[color.matrix]], [0x55BA, TRANSFER[color.transfer]], [0x55BB, PRIMARIES[color.primaries]], [0x55B9, color.fullRange == null ? null : color.fullRange ? 2 : 1]].filter(([, v]) => v != null);
  const info = node(ID.info, node(0x2AD7B1, uint(1e6)), node(0x4489, float(frames.length * 1000 / fps)), node(0x4D80, text('Tyr Up Stats')), node(0x5741, text('Tyr Up Stats')));
  const tracks = node(ID.tracks, node(0xAE, node(0xD7, uint(1)), node(0x73C5, uint(1)), node(0x9C, uint(0)), node(0x83, uint(1)), node(0x86, text(codec)), node(0x23E383, uint(1e9 / fps)),
    node(0xE0, node(0xB0, uint(width)), node(0xBA, uint(height)), ...(shade?.length ? [node(0x55B0, ...shade.map(([id, v]) => node(id, uint(v))))] : []))), ...(audio ? [soundTrack(audio.head ?? opusHead())] : []));

  const sound = audio?.packets ?? []; let heard = 0;   // sound goes in right after the picture it belongs with
  const block = (c, track, at, key, data) => { const rel = at - c.start, head = Uint8Array.from([0x80 | track, rel >> 8 & 255, rel & 255, key ? 0x80 : 0]); c.parts.push(idBytes(0xA3), vint(head.length + data.length), head, data); };
  // A cluster starts at every keyframe (and before a block's 16-bit offset would run out), so each one can be jumped to.
  const clusters = [];
  frames.forEach((f, i) => {
    let c = clusters.at(-1);
    if (!c || f.key || ms(i) - c.start > 30000) { c = { start: ms(i), key: f.key, parts: [node(0xE7, uint(ms(i)))] }; clusters.push(c); }
    block(c, 1, ms(i), f.key, f.data);
    const until = i + 1 < frames.length ? ms(i + 1) : Infinity; while (heard < sound.length && sound[heard].ms < until) { block(c, 2, sound[heard].ms, true, sound[heard].data); heard++; }
  });
  for (const c of clusters) { const size = c.parts.reduce((n, p) => n + p.length, 0); c.bytes = [idBytes(ID.cluster), vint(size), ...c.parts]; c.length = c.bytes.reduce((n, p) => n + p.length, 0); }

  // Positions count from the first byte inside the segment. Fixed-width numbers keep the header's own size steady.
  const cuesFor = first => { let at = first; return node(ID.cues, ...clusters.flatMap(c => { const here = at; at += c.length; return c.key ? [node(0xBB, node(0xB3, uint(c.start)), node(0xB7, node(0xF7, uint(1)), node(0xF1, uint(here, 8))))] : []; })); };
  const seekFor = where => node(ID.seekHead, ...where.map(([id, pos]) => node(ID.seek, node(ID.seekId, idBytes(id)), node(ID.seekPos, uint(pos, 8)))));
  const seekLen = seekFor([[ID.info, 0], [ID.tracks, 0], [ID.cues, 0]]).length, cuesLen = cuesFor(0).length;
  const infoAt = seekLen, tracksAt = infoAt + info.length, cuesAt = tracksAt + tracks.length, firstCluster = cuesAt + cuesLen;   // the index goes before the pictures: players find it at once
  const body = [seekFor([[ID.info, infoAt], [ID.tracks, tracksAt], [ID.cues, cuesAt]]), info, tracks, cuesFor(firstCluster), ...clusters.flatMap(c => c.bytes)];
  const head = node(ID.ebml, node(0x4286, uint(1)), node(0x42F7, uint(1)), node(0x42F2, uint(4)), node(0x42F3, uint(8)), node(0x4282, text('webm')), node(0x4287, uint(4)), node(0x4285, uint(2)));
  return [head, idBytes(ID.segment), vint(body.reduce((n, p) => n + p.length, 0), true), ...body];
}

const soundTrack = head => node(0xAE, node(0xD7, uint(2)), node(0x73C5, uint(2)), node(0x9C, uint(0)), node(0x83, uint(2)), node(0x86, text('A_OPUS')), node(0x63A2, head),
  node(0x56AA, uint((head[10] | head[11] << 8) * 1e9 / 48000)), node(0x56BB, uint(8e7)), node(0xE1, node(0xB5, float(48000)), node(0x9F, uint(2))));

// Keeps a clip under `limit` bytes. Every frame gets the picture quality asked for (`base`, 0 best to 63 worst) as long as the clip is on
// course to fit; when it isn't, quality drops just enough, a few steps per frame at most. next() is the quantizer for the
// following frame, took(bytes, quantizer) reports each finished one. step: how many quantizer steps halve a frame's size, roughly; it is
// corrected all the time by what frames really take. worst: the end of the scale.
export const SCALE = { webm: { step: 18, worst: 63 }, mp4: { step: 4.6, worst: 48 } };   // VP9, and H.264 as measured on an NVIDIA card
export function pacer({ base, limit = Infinity, total, fps, guess = null, step: STEP = 18, worst = 63 }) {
  const fine = STEP / 18, span = Math.max(8, Math.round(fps * 2)), recent = [], inside = []; let used = 0, q = base, sent = 0;   // inside: the quantizers of frames the encoder still holds
  const go = () => { sent++; inside.push(Math.round(q)); return inside.at(-1); };
  if (guess && limit < Infinity) q = Math.min(worst, Math.max(base, base + STEP * Math.log2(guess / limit)));
  return {
    next() {
      if (limit === Infinity || recent.length < Math.min(span, 12)) return go();
      const mean = list => list.reduce((n, r) => n + r, 0) / list.length, last = recent.slice(-10).sort((a, b) => a - b).slice(0, -1);
      const heavy = Math.max(mean(recent), mean(last));   // the size of a frame at quantizer 0, over two seconds or, when it has just got busy, over the last few frames (without a keyframe)
      const held = inside.reduce((n, at) => n + mean(recent) * 2 ** (-at / STEP), 0), each = Math.max(1, (limit * .95 - used - held) / Math.max(1, total - sent));   // a twentieth is kept back for the end
      const want = Math.min(worst, Math.max(base, STEP * Math.log2(heavy / each))); q += Math.max(-.5 * fine, Math.min((want - q > 6 * fine ? 4 : 1.5) * fine, want - q)); return go();
    },
    took(bytes, at) { used += bytes; inside.shift(); recent.push(bytes * 2 ** (at / STEP)); if (recent.length > span) recent.shift(); },
  };
}

// The bitrate for what is left of a clip that has to stay under `limit` bytes: what is left of the room, over the seconds left. Asked again at
// few seconds, so a busy stretch is paid back by the rest. sent: frames given to the encoder, came: frames it has returned, `used` bytes in all.
// keys: how many keyframes are still to come, keySize: what one takes beyond an ordinary frame. That much is kept back for them.
export function rateLeft({ limit, total, fps, sent, came, used, keys = 0, keySize = 0 }) {
  const even = limit * .95 / total, held = (sent - came) * (came ? used / came : even), each = (limit * .95 - used - held - keys * keySize) / Math.max(1, total - sent);
  return Math.round(Math.max(even * .25, Math.min(even * 2.5, each)) * fps * 8);
}

// With a bitrate, the encoder gives a keyframe about six frames' worth of it at most, however much the picture needs. In a clip with little to spare
// that turned the whole picture to mush for a moment at every keyframe. So the bitrate goes up for that one frame, and keyframes come less often.
export const bytesOf = d => new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d);
const KEY_BOOST = 6, KEY_CAP = 6;
const CODECS = [['vp09.00.51.08', 'V_VP9'], ['vp8', 'V_VP8']];
// The settings for one picture quality throughout, in either format.
const steadyFor = (format, width, height, fps) => (format === 'mp4' ? h264(width, height, fps) : { codec: CODECS[0][0], width, height, framerate: fps, bitrateMode: 'quantizer', latencyMode: 'quality' });
// MP4 (H.264) plays on phones and in most apps. It is made only by a graphics card that takes a quality for each frame: for the same picture its files are
// about half the size of the WebM ones, while the browser's own H.264 encoder is worse than its VP9. A bitrate is no use there: changing it midway did nothing.
const h264 = (width, height, fps) => { const blocks = Math.ceil(width / 16) * Math.ceil(height / 16), level = blocks <= 8704 && blocks * fps <= 522240 ? '2a' : blocks * fps <= 983040 ? '33' : '34';
  return { codec: `avc1.6400${level}`, width, height, framerate: fps, bitrateMode: 'quantizer', latencyMode: 'quality', hardwareAcceleration: 'prefer-hardware', avc: { format: 'avc' } }; };
export const canMp4 = async (width, height, fps) => !!(globalThis.VideoEncoder && globalThis.AudioEncoder && (await VideoEncoder.isConfigSupported(h264(width, height, fps)).catch(() => null))?.supported
  && (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }).catch(() => null))?.supported);
// The quantizer for each of the export panel's qualities.
export const QUANTIZER = { webm: { '0.05': 50, '0.12': 38, '0.25': 24 }, mp4: { '0.05': 27, '0.12': 22, '0.25': 18 } };

// How large a clip will be: the same settings make files five times apart, depending on what happens in it. So a few short runs of frames from all over
// the clip are really encoded. draw(i) puts frame i of `total` on the canvas; stale() is asked before each one. Returns bytes, or null when it can't tell.
export const sampleSpots = (total, spots = 5, run = 8) => { const n = Math.min(spots, total), long = Math.min(run, Math.floor(total / n)); return Array.from({ length: n }, (_, s) => { const at = Math.round((s + .5) / n * total - long / 2); return Array.from({ length: long }, (_, k) => Math.max(0, Math.min(total - 1, at + k))); }); };
export const sizeOf = ({ keys, rest, total, fps }) => { const mean = list => list.reduce((n, v) => n + v, 0) / (list.length || 1), count = Math.ceil(total / Math.max(2, Math.round(fps * 2))); return count * mean(keys) + (total - count) * mean(rest); };
export async function sampleSize({ canvas, fps, format, quantizer, total, draw, stale = () => false }) {
  const { width, height } = canvas, config = steadyFor(format, width, height, fps); if (!total || !globalThis.VideoEncoder || !(await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) return null;
  const keys = [], rest = []; let failed = false, count = 0;
  const encoder = new VideoEncoder({ output: chunk => { (chunk.type === 'key' ? keys : rest).push(chunk.byteLength); }, error: () => { failed = true; } }); encoder.configure(config);
  for (const run of sampleSpots(total)) for (const [k, i] of run.entries()) {
    await new Promise(done => setTimeout(done)); if (failed || stale()) { if (encoder.state !== 'closed') encoder.close(); return null; }
    await draw(i); const frame = new VideoFrame(canvas, { timestamp: Math.round(count++ * 1e6 / fps), alpha: 'discard' }); encoder.encode(frame, { keyFrame: !k, [format === 'mp4' ? 'avc' : 'vp9']: { quantizer } }); frame.close();
  }
  await encoder.flush().catch(() => { failed = true; }); if (encoder.state !== 'closed') encoder.close();
  return failed || !keys.length ? null : sizeOf({ keys, rest: rest.length ? rest : keys, total, fps });
}

// Encodes a canvas frame by frame: await add() after each drawing, then finish() for the file.
// quantizer (0 best, 63 worst) asks for the same picture quality in every frame, so a calm scene makes a small file.
// But even its worst is close to flawless (Chromium's 63 is 64 on VP9's own scale of 255), so it can't make a small file of a busy clip: 4K at 60 a
// second took 131 MB for 30 s. A bitrate can, though it gets used up even when little moves. So: the quantizer while the clip fits, else a bitrate.
// limit: the most bytes the pictures may take, for a clip of `total` frames; guess: how many they would take without one.
export async function videoWriter({ canvas, fps, format = 'webm', bitrate, quantizer, limit = Infinity, total = 0, guess = null }) {
  if (!globalThis.VideoEncoder) throw new Error('This browser can\'t make videos. Use the desktop app, or pick GIF.');
  const { width, height } = canvas, mp4 = format === 'mp4'; let config, webmCodec;
  const steady = steadyFor(format, width, height, fps);
  const tight = guess != null && guess > limit * .7;   // some room for a clip busier than guessed
  if (mp4) { if (!await canMp4(width, height, fps)) throw new Error(`This PC can't make MP4 at ${width} × ${height}. Pick WebM, or a smaller size.`); config = steady; }
  else if (quantizer != null && !tight && (await VideoEncoder.isConfigSupported(steady).catch(() => null))?.supported) { config = steady; webmCodec = CODECS[0][1]; }
  else for (const [codec, name] of CODECS) {
    const c = { codec, width, height, framerate: fps, bitrate: limit < Infinity ? Math.min(bitrate, rateLeft({ limit, total, fps, sent: 0, came: 0, used: 0 })) : bitrate, bitrateMode: 'variable', latencyMode: 'quality' };
    if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) { config = c; webmCodec = name; break; }
  }
  if (!config) throw new Error(`This PC can't encode video at ${width} × ${height}. Pick a smaller size.`);
  const pace = pacer({ base: quantizer, limit, total, fps, guess, ...SCALE[format] }), asked = []; let used = 0;
  const frames = []; let count = 0, failed = null, color = null, avcC = null, keySize = KEY_BOOST * KEY_CAP * limit * .95 / Math.max(1, total);   // a guess, until the first one is back
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); used += data.length; pace.took(data.length, asked[frames.length]); if (chunk.type === 'key') keySize = frames.length ? Math.max(keySize, data.length) : data.length; frames.push({ data, key: chunk.type === 'key', at: Math.round(chunk.timestamp * fps / 1e6) }); if (mp4 && !avcC && meta?.decoderConfig?.description) avcC = bytesOf(meta.decoderConfig.description); color ??= meta?.decoderConfig?.colorSpace ?? null; },
    error: e => { failed = e; } });
  encoder.configure(config);
  const aim = Math.max(2, Math.round(fps * 2)), every = config === steady ? aim : Math.max(2, Math.round(fps * 5));   // a keyframe every 2 seconds, so seeking lands close; every 5 with a bitrate, where they cost the other frames
  const rateNow = () => limit === Infinity ? bitrate : Math.min(bitrate, rateLeft({ limit, total, fps, sent: count, came: frames.length, used, keys: Math.max(0, Math.ceil(total / every) - Math.ceil(count / every)), keySize }));
  return {
    async add() {
      if (failed) throw failed;
      const frame = new VideoFrame(canvas, { timestamp: Math.round(count * 1e6 / fps), duration: Math.round(1e6 / fps), alpha: 'discard' });
      if (config !== steady && (count % every < 2 || count % aim === 0)) { const rate = rateNow(); encoder.configure({ ...config, bitrate: count % every ? rate : Math.min(rate * KEY_BOOST, Math.max(rate, 2e8)) }); }
      const q = pace.next(); asked.push(q);
      encoder.encode(frame, { keyFrame: count % every === 0, ...(config === steady ? { [mp4 ? 'avc' : 'vp9']: { quantizer: q } } : {}) }); frame.close(); count++;
      while (encoder.encodeQueueSize > 6 && !failed) await new Promise(done => { const t = setTimeout(done, 250); encoder.addEventListener('dequeue', () => { clearTimeout(t); done(); }, { once: true }); });
    },
    async finish(audio = null) {
      await encoder.flush(); encoder.close(); if (failed) throw failed;
      if (frames.length !== count) throw new Error(`The encoder returned ${frames.length} of ${count} frames.`);
      if (mp4) return new Blob(writeMp4({ width, height, fps, avcC, color, frames, audio }), { type: 'video/mp4' });
      return new Blob(writeWebm({ width, height, fps, codec: webmCodec, color, frames, audio }), { type: 'video/webm' });
    },
    cancel() { if (encoder.state !== 'closed') encoder.close(); },
  };
}
