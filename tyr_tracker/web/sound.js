// The sound of a clip: guns, hits, bounces, near misses and explosions, made here from noise and tones (they are not the game's
// own sounds). Plain arithmetic on arrays, so it runs without a page and is tested in Node.
export const RATE = 48000;
const TAU = Math.PI * 2;
const dice = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

// kind -> seconds, and what to add up. low: a falling thump [from Hz, to Hz, decay s, level]; hiss: noise [cutoff Hz from, to, decay s, level];
// ring: tones [Hz, decay s, level]; late: an echo's level.
const RECIPES = {
  shot: { long: 0.7, low: [150, 42, 0.11, 0.9], hiss: [5200, 380, 0.075, 0.9], late: 0.25 },
  hit: { long: 0.6, low: [120, 55, 0.08, 0.6], hiss: [7000, 700, 0.05, 0.7], ring: [[410, 0.09, 0.28], [873, 0.07, 0.2], [1490, 0.045, 0.14]], late: 0.12 },
  bounce: { long: 0.8, low: [210, 130, 0.03, 0.25], hiss: [9000, 2500, 0.018, 0.4], ring: [[1240, 0.2, 0.26], [2113, 0.15, 0.2], [3170, 0.1, 0.13], [4480, 0.06, 0.08]], late: 0.1 },
  miss: { long: 0.4, low: [95, 50, 0.05, 0.4], hiss: [1500, 260, 0.07, 0.4] },
  death: { long: 2.4, low: [92, 27, 0.5, 1], hiss: [3400, 110, 0.55, 0.95], late: 0.3 },
  glom: { long: 1.2, low: [130, 38, 0.2, 0.8], hiss: [4200, 220, 0.2, 0.8], late: 0.2 },
  fire: { long: 1.6, hiss: [1300, 420, 0.6, 0.5] },
};
export const KINDS = Object.keys(RECIPES);
const made = new Map();
// One sound as samples from -1 to 1. A few takes of each, so a burst doesn't sound like one shell copied.
export function voice(kind, take = 0) {
  const key = `${kind}${take}`; if (made.has(key)) return made.get(key);
  const { long, low, hiss, ring, late } = RECIPES[kind], n = Math.round(long * RATE), out = new Float32Array(n), roll = dice(KINDS.indexOf(kind) * 7919 + take * 104729 + 17), tune = 0.94 + 0.12 * roll();
  let phase = 0, a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE; let v = 0;
    if (low) { phase += TAU * tune * (low[1] + (low[0] - low[1]) * Math.exp(-t / low[2] * 1.6)) / RATE; v += Math.sin(phase) * low[3] * Math.exp(-t / low[2]); }
    if (hiss) { const cut = (hiss[1] + (hiss[0] - hiss[1]) * Math.exp(-t / hiss[2])) * tune, k = 1 - Math.exp(-TAU * cut / RATE); a += k * (roll() * 2 - 1 - a); b += k * (a - b); v += b * 2.2 * hiss[3] * Math.exp(-t / hiss[2]) * (kind === 'fire' ? Math.min(1, t / 0.25) : 1); }
    for (const [hz, decay, level] of ring ?? []) v += Math.sin(TAU * hz * tune * t) * level * Math.exp(-t / decay);
    out[i] = v * Math.min(1, t / 0.0015);
  }
  if (late) { const gap = Math.round(0.085 * RATE); for (let i = gap; i < n; i++) out[i] += out[i - gap] * late; }
  let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v));
  const fade = Math.round(0.03 * RATE); for (let i = 0; i < n; i++) out[i] *= 0.9 / peak * Math.min(1, (n - 1 - i) / fade);
  made.set(key, out); return out;
}

// When each match moment is heard. times: the match time of every frame. events: [{ t, kind, gain, pan }]. What falls between
// two frames is placed between them, so it stays in step whatever the Bullet cam does with the speed.
export function placeSounds(events, times, fps) {
  const out = []; let i = 0;
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    if (e.t < times[0] || e.t > times.at(-1)) continue;
    while (i < times.length - 2 && times[i + 1] <= e.t) i++;
    const step = (times[i + 1] ?? times[i]) - times[i]; out.push({ ...e, at: (i + (step > 0 ? Math.min(1, (e.t - times[i]) / step) : 0)) / fps });
  }
  // Sped up, a fight would be one long roar: the same sound within 45 ms is heard once, at the louder one's level.
  const last = new Map();
  return out.filter(e => { const was = last.get(e.kind); if (was && e.at - was.at < 0.045) { was.gain = Math.max(was.gain, e.gain); return false; } last.set(e.kind, e); return true; });
}

// Mixes placed sounds a block at a time: next(n) gives [left, right] for the following n samples. Loud moments are squeezed, never clipped.
export function mixer(placed) {
  let at = 0, first = 0; const live = placed.map((e, k) => ({ from: Math.round(e.at * RATE), data: voice(e.kind, k % 4), l: e.gain * Math.cos((1 + (e.pan ?? 0)) * Math.PI / 4), r: e.gain * Math.sin((1 + (e.pan ?? 0)) * Math.PI / 4) }));
  return n => {
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let k = first; k < live.length; k++) {
      const { from, data, l, r } = live[k]; if (from >= at + n) break; if (from + data.length <= at) { if (k === first) first++; continue; }
      for (let i = Math.max(0, from - at), end = Math.min(n, from + data.length - at); i < end; i++) { const v = data[i + at - from]; L[i] += v * l; R[i] += v * r; }
    }
    for (let i = 0; i < n; i++) { L[i] = Math.tanh(L[i]); R[i] = Math.tanh(R[i]); }
    at += n; return [L, R];
  };
}

// Encodes the sound of a clip `seconds` long. Returns { head, packets: [{ data, ms }] } for writeWebm, or null when this PC can't.
export async function soundtrack(placed, seconds) {
  const config = { codec: 'opus', sampleRate: RATE, numberOfChannels: 2, bitrate: 112000 };
  if (!globalThis.AudioEncoder || !(await AudioEncoder.isConfigSupported(config).catch(() => null))?.supported) return null;
  const packets = []; let head = null, failed = null;
  const encoder = new AudioEncoder({ error: e => { failed = e; }, output: (chunk, meta) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); packets.push({ data, ms: Math.round(chunk.timestamp / 1000) }); const d = meta?.decoderConfig?.description; if (d) head ??= new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d); } });
  encoder.configure(config); const next = mixer(placed), all = Math.ceil(seconds * RATE), block = RATE / 5;
  for (let at = 0; at < all && !failed; at += block) {
    const n = Math.min(block, all - at), [l, r] = next(n), data = new Float32Array(n * 2); data.set(l); data.set(r, n);
    const part = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(at * 1e6 / RATE), data }); encoder.encode(part); part.close();
    if (encoder.encodeQueueSize > 20) await new Promise(done => setTimeout(done, 5));
  }
  if (!failed) await encoder.flush().catch(e => { failed = e; });
  if (encoder.state !== 'closed') encoder.close();
  return failed || !packets.length ? null : { head, packets: packets.filter(p => p.ms < seconds * 1000) };
}
