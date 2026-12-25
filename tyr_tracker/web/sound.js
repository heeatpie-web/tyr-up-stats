// The sound of a clip: guns, hits, explosions, missiles and abilities, all made here from noise, tones and struck metal (they are
// not the game's own sounds). Plain arithmetic on arrays, so it runs without a page and is tested in Node.
//
// An event is { t, kind, gain, pan }, plus two that may be left out:
//   weight  0 light to 1 heavy (0.5): a heavier gun is deeper, longer and a little louder
//   far     0 near to 1 far away (0): duller, with less of the sound itself and more of its echo
export const RATE = 48000;
const TAU = Math.PI * 2, TAKES = 4, PEAK = 0.9;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), unit = (v, or) => (Number.isFinite(v) ? clamp(v, 0, 1) : or);
// A sine from a table, for a phase counted in turns: several times faster than Math.sin.
const WAVE = Float64Array.from({ length: 4097 }, (_, i) => Math.sin(TAU * i / 4096)), sine = turns => { const x = (turns - Math.floor(turns)) * 4096, i = x | 0; return WAVE[i] + (WAVE[i + 1] - WAVE[i]) * (x - i); };
// Random numbers from -1 to 1, the same ones every time for the same seed.
const dice = seed => { let s = seed | 0; return () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return (t ^ t >>> 14) / 2147483648; }; };

// The canvas one sound is painted on. Every layer adds to `out`. Times are seconds, `at` is when the layer starts, `decay` is the time to
// fall to 37%, `rise` the time to come up, and a pair [from, to] glides with time constant `sweep`. Pitches and decays follow the weight.
function canvas(long, seed, weight) {
  const roll = dice(seed), deep = 2 ** ((0.5 - weight) * 0.9) * (1 + 0.05 * roll()), slow = (0.7 + 0.6 * weight) * (1 + 0.08 * roll());
  const n = Math.round(long * (0.8 + 0.4 * weight) * RATE), out = new Float32Array(n);
  const some = share => 1 + share * roll();
  const span = (at, rise, hold, decay) => { const from = Math.max(0, Math.round(at * RATE)); return [from, Math.min(n, from + Math.ceil((rise + hold + decay * 7) * RATE))]; };
  const c = {
    roll, some, out, n,
    // A thump or a tone: a sine whose pitch glides. `rich` adds overtones, `wobble` [Hz, depth] shakes the pitch, `pulse` [Hz, depth] the loudness.
    tone({ at = 0, hz, sweep = 0.05, decay, rise = 0.001, hold = 0, level = 1, rich = 0, wobble, pulse, fixed = false }) {
      const [a, b] = [].concat(hz, hz).slice(0, 2).map(f => f * (fixed ? 1 : deep) / RATE), d = fixed ? decay : decay * slow, [from, to] = span(at, rise, hold, d), up = rise * RATE, stay = up + hold * RATE, keep = Math.exp(-1 / (d * RATE)), glide = Math.exp(-1 / (sweep * RATE));
      let phase = 0, gap = a - b, fall = level;
      for (let i = from, j = 0; i < to; i++, j++) {
        phase += wobble ? (b + gap) * (1 + wobble[1] * sine(wobble[0] * j / RATE)) : b + gap; gap *= glide; if (j >= stay) fall *= keep;
        let v = sine(phase) * fall; if (rich) v += rich * fall * (sine(phase * 2) * 0.5 + sine(phase * 3) * 0.33 + sine(phase * 5) * 0.16);
        if (j < up) { const x = j / up; v *= x * x * (3 - 2 * x); } if (pulse) v *= 1 - pulse[1] * (0.5 + 0.5 * sine(pulse[0] * j / RATE));
        out[i] += v;
      }
    },
    // Noise through a resonant filter (state variable, so it can sweep without clicks). pass: 'low', 'band' or 'high'. rough: [Hz, depth] of random flutter.
    noise({ at = 0, pass = 'low', hz, sweep = 0.05, q = 0.7, decay, rise = 0.0004, hold = 0, level = 1, rough }) {
      const bend = Math.sqrt(deep), [a, b] = [].concat(hz, hz).slice(0, 2).map(f => f * bend), d = decay * slow, [from, to] = span(at, rise, hold, d), up = rise * RATE, stay = up + hold * RATE, keep = Math.exp(-1 / (d * RATE)), k = 1 / q;
      let s1 = 0, s2 = 0, a1 = 0, a2 = 0, a3 = 0, even = 1, flutter = 1, aim = 1, fall = level;
      const every = rough ? Math.max(1, Math.round(RATE / rough[0] / 32)) : 0;
      for (let i = from; i < to; i++) {
        const j = i - from;
        if (!(j & 31)) { const f = clamp(b + (a - b) * Math.exp(-j / RATE / sweep), 20, 20000), g = Math.tan(Math.PI * f / RATE); a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; even = pass === 'high' ? 1 : Math.sqrt(9000 / f); if (every && !((j >> 5) % every)) aim = 1 + rough[1] * roll(); }
        if (every) flutter += (aim - flutter) * 0.004;
        const x = roll(), v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3; s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
        if (j >= stay) fall *= keep; let v = (pass === 'low' ? v2 : pass === 'band' ? v1 * k : x - k * v1 - v2) * fall * even * flutter;
        if (j < up) { const u = j / up; v *= u * u * (3 - 2 * u); } out[i] += v;
      }
    },
    // Struck metal: each [ratio, decay, level] is a resonance knocked by a very short burst of noise, slightly out of tune in every take.
    metal({ at = 0, hz, modes, level = 1, hard = 0.0012 }) {
      const from = Math.round(at * RATE), knock = Math.max(4, Math.round(hard * RATE)), hit = Float32Array.from({ length: knock }, (_, i) => (0.6 + 0.4 * roll()) * Math.sin(Math.PI * (i + 1) / (knock + 1)));
      const sum = hit.reduce((s, v) => s + v, 0);
      for (const [ratio, decay, loud] of modes) {
        const d = decay * slow * some(0.15), w = TAU * Math.min(16000, hz * ratio * deep * some(0.025)) / RATE, r = Math.exp(-1 / (d * RATE)), b1 = 2 * r * Math.cos(w), b2 = r * r, g = level * loud * some(0.25) * Math.sin(w) / sum, to = Math.min(n, from + Math.ceil(d * 7 * RATE));
        let y1 = 0, y2 = 0;
        for (let i = from; i < to; i++) { const j = i - from, y = (j < knock ? hit[j] : 0) + b1 * y1 - b2 * y2; y2 = y1; y1 = y; out[i] += y * g; }
      }
    },
    // Bits falling or burning: `count` tiny clicks scattered from `at` over `over` seconds, thinning out.
    bits({ at = 0, over, count, hz, q = 2.5, level = 1, decay = 0.006 }) { for (let i = 0; i < count; i++) { const u = 0.5 + 0.5 * roll(); c.noise({ at: at + over * u * u, pass: 'band', hz: hz * 2 ** (roll() * 1.1), q, decay: decay * 2 ** roll(), level: level * (0.3 + 0.7 * Math.abs(roll())) }); } },
    // Soft saturation: gives the lows overtones a small speaker can play.
    drive(amount) { for (let i = 0; i < n; i++) out[i] = Math.tanh(out[i] * amount); },
  };
  return c;
}
const HULL = [[1, 0.2, 0.8], [1.59, 0.22, 0.9], [2.14, 0.2, 0.8], [2.83, 0.17, 0.7], [3.61, 0.14, 0.55], [4.87, 0.1, 0.45], [6.53, 0.07, 0.35], [9.1, 0.045, 0.25]];
const PLATE = [[1, 0.42, 0.7], [1.48, 0.38, 1], [2.09, 0.3, 0.8], [2.76, 0.22, 0.6], [3.63, 0.16, 0.45], [4.91, 0.1, 0.3], [6.37, 0.07, 0.2]];
const CLUNK = [[1, 0.06, 1], [1.72, 0.05, 0.8], [2.41, 0.04, 0.7], [3.87, 0.025, 0.5], [5.23, 0.016, 0.35]];

// kind -> how to make it. long: seconds. level: how loud it is in the mix. echo: how much of the open air is heard. rank: 1 and 2 push quieter things down for a moment.
const RECIPES = {
  shot: { long: 1.3, level: 0.71, echo: 0.3, make(c) {
    c.noise({ pass: 'high', hz: 2600, decay: 0.008, level: 1.7 }); c.noise({ pass: 'band', hz: 1300 * c.some(0.15), q: 0.8, decay: 0.024, level: 1.5 });
    c.noise({ hz: [2800, 210], sweep: 0.06, q: 0.9, decay: 0.1, level: 1.8 }); c.tone({ hz: [250, 92], sweep: 0.02, decay: 0.05, level: 0.7 });
    c.tone({ hz: [140, 48], sweep: 0.045, decay: 0.19, level: 0.95 }); c.noise({ hz: [460, 110], sweep: 0.2, rise: 0.03, decay: 0.24, level: 0.22 }); c.drive(1.7);
    c.metal({ at: 0.11 * c.some(0.15), hz: 520, modes: CLUNK, level: 0.05 });
  } },
  hit: { long: 1.4, level: 0.90, echo: 0.24, make(c) {
    c.noise({ pass: 'high', hz: 3200, decay: 0.007, level: 1.6 }); c.noise({ pass: 'band', hz: [1500, 600], sweep: 0.03, q: 1.1, decay: 0.05, level: 1.5 });
    c.tone({ hz: [125, 50], sweep: 0.035, decay: 0.15, level: 0.8 }); c.noise({ at: 0.035 * c.some(0.3), hz: [1700, 170], sweep: 0.05, decay: 0.11, rise: 0.004, level: 0.7 }); c.drive(1.6);
    c.metal({ hz: 235 * c.some(0.08), modes: HULL, level: 0.6, hard: 0.0004 }); c.drive(1); c.bits({ at: 0.08, over: 0.6, count: 14, hz: 2600, level: 0.16 });
  } },
  bounce: { long: 1.3, level: 0.67, echo: 0.2, make(c) {
    c.noise({ pass: 'high', hz: 4200, decay: 0.003, level: 0.9 }); c.noise({ pass: 'band', hz: 2100, q: 1, decay: 0.012, level: 0.6 }); c.tone({ hz: [190, 105], sweep: 0.02, decay: 0.05, level: 0.6 });
    c.metal({ hz: 640 * c.some(0.12), modes: PLATE, level: 0.6, hard: 0.0004 });
    const up = 2500 * c.some(0.2); c.tone({ at: 0.015, hz: [up, up * 0.42], sweep: 0.22, decay: 0.13, rise: 0.02, level: 0.12, wobble: [31 * c.some(0.3), 0.025] }); c.noise({ at: 0.015, pass: 'band', hz: [up, up * 0.42], sweep: 0.22, q: 9, rise: 0.02, decay: 0.12, level: 0.16 });
  } },
  miss: { long: 0.8, level: 0.74, echo: 0.2, make(c) {
    c.noise({ pass: 'band', hz: 700, q: 0.8, decay: 0.012, level: 0.6 }); c.noise({ hz: [950, 170], sweep: 0.05, decay: 0.08, rise: 0.002, level: 0.9 }); c.tone({ hz: [105, 52], sweep: 0.03, decay: 0.07, level: 0.5 }); c.drive(1.3);
    c.bits({ at: 0.05, over: 0.4, count: 16, hz: 1100, q: 1.2, level: 0.12 });
  } },
  death: { long: 3.6, level: 1.25, echo: 0.34, rank: 2, make(c) {
    c.noise({ pass: 'high', hz: 2200, decay: 0.008, level: 1 }); c.noise({ hz: [4200, 150], sweep: 0.2, q: 0.8, decay: 0.34, level: 1.8 }); c.tone({ hz: [210, 70], sweep: 0.03, decay: 0.09, level: 0.7 }); c.tone({ hz: [110, 39], sweep: 0.12, decay: 0.45, level: 1.1 });
    const two = 0.21 * c.some(0.25); c.noise({ at: two, hz: [2600, 150], sweep: 0.1, decay: 0.26, rise: 0.003, level: 0.9 }); c.tone({ at: two, hz: [120, 40], sweep: 0.06, decay: 0.32, level: 0.8 });
    c.noise({ hz: [240, 75], sweep: 0.5, rise: 0.08, decay: 0.8, level: 0.35, rough: [14, 0.8] }); c.drive(1.9);
    c.metal({ hz: 170 * c.some(0.1), modes: HULL, level: 0.4 }); for (let i = 0; i < 4; i++) c.metal({ at: 0.55 + i * 0.28 * c.some(0.35), hz: 380 * c.some(0.35), modes: CLUNK, level: 0.13 / (1 + i * 0.4) });
    c.bits({ at: 0.15, over: 2.2, count: 42, hz: 2000, level: 0.2, decay: 0.009 });
  } },
  glom: { long: 1.9, level: 1.08, echo: 0.3, rank: 1, make(c) {
    c.noise({ pass: 'high', hz: 2800, decay: 0.005, level: 0.8 }); c.noise({ hz: [3400, 200], sweep: 0.09, decay: 0.17, level: 1.7 }); c.tone({ hz: [125, 45], sweep: 0.06, decay: 0.24, level: 0.95 });
    c.noise({ at: 0.06, pass: 'band', hz: [900, 300], sweep: 0.12, q: 2.2, decay: 0.12, rise: 0.01, level: 0.5 }); c.drive(1.7); c.bits({ at: 0.1, over: 0.9, count: 20, hz: 1500, level: 0.16 });
  } },
  fire: { long: 2.4, level: 0.43, echo: 0.08, make(c) {
    c.noise({ hz: [520, 330], sweep: 0.8, rise: 0.25, hold: 0.7, decay: 0.42, level: 0.55, rough: [11, 1] }); c.noise({ pass: 'band', hz: 1300, q: 0.7, rise: 0.3, hold: 0.6, decay: 0.4, level: 0.13, rough: [17, 1.2] }); c.tone({ hz: 62, rise: 0.25, hold: 0.6, decay: 0.4, level: 0.12, wobble: [7, 0.2] });
    c.bits({ at: 0.08, over: 1.9, count: 46, hz: 2400, level: 0.3, decay: 0.004 });
  } },
  missile: { long: 1.5, level: 0.37, echo: 0.2, make(c) {
    c.tone({ hz: [150, 62], sweep: 0.03, decay: 0.07, level: 0.9 }); c.noise({ pass: 'band', hz: 1500, q: 0.8, decay: 0.012, level: 0.5 });
    c.noise({ pass: 'band', hz: [650, 2300], sweep: 0.16, q: 0.9, rise: 0.06, decay: 0.26, level: 0.75 }); c.noise({ hz: [900, 260], sweep: 0.3, rise: 0.04, hold: 0.12, decay: 0.3, level: 0.6, rough: [38, 0.9] }); c.tone({ hz: [118, 82], sweep: 0.4, rise: 0.05, hold: 0.1, decay: 0.27, level: 0.25, rich: 0.8 }); c.drive(1.3);
  } },
  stick: { long: 0.75, level: 0.63, echo: 0.1, make(c) {
    c.noise({ pass: 'band', hz: 2600, q: 1.2, decay: 0.003, level: 0.4 }); c.metal({ hz: 390 * c.some(0.08), modes: CLUNK, level: 0.9, hard: 0.0004 }); c.metal({ at: 0.034 * c.some(0.2), hz: 560 * c.some(0.08), modes: CLUNK, level: 0.55, hard: 0.0004 });
    const note = 1700 * c.some(0.04); c.tone({ at: 0.15, hz: note, rise: 0.004, hold: 0.025, decay: 0.012, level: 0.2, rich: 0.25, fixed: true }); c.tone({ at: 0.215, hz: note * 1.335, rise: 0.004, hold: 0.03, decay: 0.018, level: 0.2, rich: 0.25, fixed: true });
  } },
  mortar: { long: 1, level: 0.94, echo: 0.28, make(c) {
    c.noise({ pass: 'band', hz: 900, q: 0.8, decay: 0.009, level: 0.6 }); c.tone({ hz: [135, 66], sweep: 0.03, decay: 0.13, level: 1.2 }); c.noise({ pass: 'band', hz: [330, 210], sweep: 0.06, q: 4, decay: 0.09, rise: 0.003, level: 0.9 }); c.drive(1.4);
    c.metal({ hz: 172, modes: [[1, 0.12, 1], [2.02, 0.09, 0.6], [3.05, 0.06, 0.35], [4.1, 0.04, 0.2]], level: 0.4 });
  } },
  mine: { long: 1.2, level: 0.69, echo: 0.26, make(c) {
    c.noise({ pass: 'high', hz: 2400, decay: 0.004, level: 0.8 }); c.noise({ hz: [3000, 260], sweep: 0.05, decay: 0.08, level: 1.7 }); c.tone({ hz: [150, 55], sweep: 0.035, decay: 0.12, level: 0.8 }); c.drive(1.6); c.bits({ at: 0.05, over: 0.5, count: 18, hz: 1500, q: 1.4, level: 0.15 });
  } },
  ram: { long: 1.5, level: 0.92, echo: 0.2, make(c) {
    c.noise({ pass: 'band', hz: [900, 350], sweep: 0.03, q: 0.8, decay: 0.05, level: 1.4 }); c.tone({ hz: [105, 48], sweep: 0.04, decay: 0.13, level: 0.8 }); c.drive(1.6);
    c.metal({ hz: 128 * c.some(0.08), modes: HULL, level: 0.8, hard: 0.0008 }); c.metal({ at: 0.075 * c.some(0.2), hz: 210 * c.some(0.1), modes: HULL, level: 0.5, hard: 0.0006 });
    c.noise({ at: 0.05, pass: 'band', hz: [1700, 1100], sweep: 0.2, q: 5, rise: 0.03, decay: 0.12, level: 0.22, rough: [60, 1.4] });
  } },
  bubble: { long: 1.3, level: 0.18, echo: 0.16, make(c) {
    for (const [k, loud] of [[1, 0.5], [1.007, 0.5], [1.5, 0.28], [2.01, 0.18]]) c.tone({ hz: [150 * k, 330 * k], sweep: 0.22, rise: 0.16, hold: 0.12, decay: 0.2, level: loud, wobble: [5.5, 0.006] });
    c.noise({ pass: 'band', hz: [350, 1700], sweep: 0.3, q: 2.5, rise: 0.2, decay: 0.2, level: 0.35 }); c.tone({ at: 0.3, hz: 1320, rise: 0.05, decay: 0.16, level: 0.06 });
  } },
  smoke: { long: 1.4, level: 0.25, echo: 0.14, make(c) {
    c.tone({ hz: [240, 95], sweep: 0.015, decay: 0.035, level: 1 }); c.noise({ pass: 'band', hz: 1400, q: 1, decay: 0.008, level: 0.6 }); c.noise({ at: 0.03, pass: 'band', hz: [3600, 1700], sweep: 0.4, q: 0.7, rise: 0.05, hold: 0.1, decay: 0.3, level: 0.4, rough: [22, 0.4] }); c.noise({ at: 0.03, hz: 420, rise: 0.06, decay: 0.28, level: 0.2 });
  } },
  blink: { long: 0.8, level: 0.31, echo: 0.24, make(c) {
    c.tone({ hz: [260, 2100], sweep: 0.05, rise: 0.02, hold: 0.04, decay: 0.03, level: 0.5, wobble: [70, 0.08] }); c.noise({ pass: 'band', hz: [500, 3200], sweep: 0.05, q: 2, rise: 0.05, hold: 0.02, decay: 0.03, level: 0.6 });
    c.tone({ at: 0.09, hz: [1500, 240], sweep: 0.07, rise: 0.003, decay: 0.11, level: 0.5, rich: 0.3, wobble: [48, 0.05] }); c.tone({ at: 0.09, hz: [170, 70], sweep: 0.03, decay: 0.08, level: 0.6 }); c.noise({ at: 0.09, pass: 'band', hz: [4200, 900], sweep: 0.08, q: 1.5, decay: 0.07, level: 0.4 });
  } },
  jet: { long: 2, level: 0.17, echo: 0.1, make(c) {
    for (const [k, loud] of [[1, 0.3], [1.012, 0.25], [2.43, 0.14]]) c.tone({ hz: [190 * k, 900 * k], sweep: 0.5, rise: 0.6, hold: 0.25, decay: 0.24, level: loud, wobble: [23, 0.004] });
    c.noise({ pass: 'band', hz: [260, 1600], sweep: 0.6, q: 0.9, rise: 0.7, hold: 0.15, decay: 0.25, level: 0.7, rough: [30, 0.3] }); c.noise({ hz: [180, 420], sweep: 0.5, rise: 0.4, hold: 0.4, decay: 0.24, level: 0.45 });
  } },
  cloak: { long: 1.5, level: 0.13, echo: 0.34, make(c) {
    for (const [hz, wait] of [[880, 0], [1174, 0.05], [1568, 0.1], [2093, 0.15], [2637, 0.2]]) c.tone({ at: wait, hz: [hz * 1.03, hz * 0.97], sweep: 0.5, rise: 0.2, hold: 0.1, decay: 0.2, level: 0.3 * 880 / hz, pulse: [9 * c.some(0.4), 0.7] });
    c.noise({ pass: 'band', hz: [6500, 2600], sweep: 0.4, q: 1.2, rise: 0.25, decay: 0.24, level: 0.16 });
  } },
  pulse: { long: 1.6, level: 0.14, echo: 0.4, make(c) { const hz = 940 * c.some(0.02); c.tone({ hz: [hz * 1.02, hz], sweep: 0.06, rise: 0.004, decay: 0.24, level: 1 }); c.tone({ hz: hz * 2.01, rise: 0.003, decay: 0.07, level: 0.16 }); c.tone({ hz: hz / 2, rise: 0.008, decay: 0.12, level: 0.25 }); c.tone({ at: 0.34, hz, rise: 0.02, decay: 0.16, level: 0.2 }); } },
  heal: { long: 1.3, level: 0.16, echo: 0.24, make(c) { for (const [i, hz] of [392, 523.3, 659.3].entries()) { c.tone({ at: i * 0.12, hz: hz * 1.003, rise: 0.05, hold: 0.04, decay: 0.2, level: 0.5 }); c.tone({ at: i * 0.12, hz: hz * 1.998, rise: 0.05, decay: 0.12, level: 0.1 }); } } },
  wall: { long: 1, level: 0.53, echo: 0.2, make(c) {
    c.noise({ hz: [900, 130], sweep: 0.03, decay: 0.07, level: 1 }); c.tone({ hz: [105, 50], sweep: 0.035, decay: 0.12, level: 0.75 }); c.drive(1.4); c.metal({ hz: 148, modes: [[1, 0.06, 1], [1.63, 0.05, 0.8], [2.61, 0.035, 0.5]], level: 0.5, hard: 0.003 }); c.bits({ at: 0.04, over: 0.35, count: 16, hz: 1300, q: 1.2, level: 0.14 });
  } },
  ramp: { long: 1.2, level: 0.37, echo: 0.12, make(c) {
    c.metal({ hz: 310 * c.some(0.08), modes: CLUNK, level: 0.8 }); c.noise({ pass: 'band', hz: 1800, q: 1, decay: 0.004, level: 0.4 }); c.noise({ at: 0.06, pass: 'band', hz: [1300, 700], sweep: 0.2, q: 2, rise: 0.06, hold: 0.18, decay: 0.05, level: 0.28 }); c.tone({ at: 0.06, hz: [105, 165], sweep: 0.2, rise: 0.05, hold: 0.2, decay: 0.05, level: 0.2, rich: 0.8 });
    c.metal({ at: 0.42, hz: 215 * c.some(0.08), modes: CLUNK, level: 0.9, hard: 0.002 }); c.tone({ at: 0.42, hz: [130, 65], sweep: 0.02, decay: 0.06, level: 0.5 });
  } },
  shell: { long: 1.2, level: 0.45, echo: 0.14, make(c) {
    c.tone({ hz: [140, 260], sweep: 0.12, rise: 0.04, hold: 0.16, decay: 0.02, level: 0.22, rich: 0.7 }); c.noise({ pass: 'band', hz: [900, 1900], sweep: 0.12, q: 3, rise: 0.05, hold: 0.14, decay: 0.03, level: 0.22 });
    c.metal({ at: 0.25, hz: 185 * c.some(0.06), modes: HULL.map(([r, d, l]) => [r, d * 0.45, l]), level: 0.9, hard: 0.002 }); c.tone({ at: 0.25, hz: [120, 58], sweep: 0.025, decay: 0.09, level: 0.8 }); c.metal({ at: 0.31, hz: 420, modes: CLUNK, level: 0.35 });
  } },
  siege: { long: 1.3, level: 0.45, echo: 0.14, make(c) {
    c.noise({ pass: 'band', hz: [1500, 800], sweep: 0.2, q: 1.8, rise: 0.05, hold: 0.25, decay: 0.07, level: 0.2 });
    for (const [at, loud] of [[0.04, 0.6], [0.2, 0.7], [0.4, 1]]) { const when = at * c.some(0.08); c.metal({ at: when, hz: 165 * c.some(0.1), modes: CLUNK, level: 0.8 * loud, hard: 0.002 }); c.tone({ at: when, hz: [115, 56], sweep: 0.025, decay: 0.08, level: 0.8 * loud }); c.noise({ at: when, hz: [1200, 250], sweep: 0.02, decay: 0.03, level: 0.4 * loud }); }
  } },
  raise: { long: 1.3, level: 0.18, echo: 0.1, make(c) {
    c.tone({ hz: [72, 128], sweep: 0.35, rise: 0.09, hold: 0.5, decay: 0.06, level: 0.4, rich: 0.9, wobble: [13, 0.012] }); c.noise({ pass: 'band', hz: [550, 1250], sweep: 0.4, q: 1.8, rise: 0.12, hold: 0.45, decay: 0.07, level: 0.42, rough: [25, 0.3] }); c.metal({ at: 0.66, hz: 340 * c.some(0.08), modes: CLUNK, level: 0.5 });
  } },
  burn: { long: 1.7, level: 0.41, echo: 0.14, make(c) {
    c.noise({ pass: 'band', hz: [280, 1100], sweep: 0.09, q: 0.8, rise: 0.09, decay: 0.16, level: 0.9 }); c.noise({ hz: [900, 260], sweep: 0.3, rise: 0.12, hold: 0.1, decay: 0.32, level: 0.8, rough: [15, 0.9] }); c.tone({ hz: [58, 92], sweep: 0.1, rise: 0.08, decay: 0.16, level: 0.4 }); c.bits({ at: 0.15, over: 1.1, count: 22, hz: 2300, level: 0.22, decay: 0.004 });
  } },
  capture: { long: 1.2, level: 0.15, echo: 0.24, make(c) { for (const [at, hz] of [[0, 587.3], [0.17, 880]]) { c.tone({ at, hz, rise: 0.008, hold: 0.03, decay: 0.17, level: 0.7 }); c.tone({ at, hz: hz * 2, rise: 0.006, decay: 0.07, level: 0.12 }); } } },
};
export const KINDS = Object.keys(RECIPES);
// What an unknown kind sounds like: a dull thud that fits almost anything.
const known = kind => (Object.hasOwn(RECIPES, String(kind)) ? String(kind) : 'miss');

// The open air around a sound: a few reflections off the ground and buildings, then a short dark tail. Returns what is heard in the
// middle and, for a little width, what differs between the ears. It is dull anyway, so it is worked out at a quarter of the rate.
function air(dry, seed) {
  const n = dry.length, slow = RATE / 4, few = Math.ceil(n / 4) + 1, roll = dice(seed ^ 0x5bd1e995), ms = v => Math.round(v * (1 + 0.06 * roll()) * slow / 1000), soft = new Float64Array(few), mids = new Float64Array(few), sides = new Float64Array(few);
  const dull = 1 - Math.exp(-TAU * 2300 / RATE); let a = 0, b = 0; for (let i = 0; i < n; i++) { a += dull * (dry[i] - a); b += dull * (a - b); soft[i >> 2] += b * 0.25; }
  const smear = new Float64Array(soft); for (const late of [ms(7.3), ms(11.9)]) { const from = Float64Array.from(smear); for (let i = 0; i < few; i++) smear[i] = i < late ? -0.6 * from[i] : -0.6 * from[i] + from[i - late] + 0.6 * smear[i - late]; }
  const t1 = ms(19), t2 = ms(33), t3 = ms(54), t4 = ms(83), damp = 1 - Math.exp(-TAU * 1500 / slow), keep = 0.33, [A, B, C, D] = [31, 41, 53, 67].map(v => new Float64Array(ms(v)));
  let ia = 0, ib = 0, ic = 0, id = 0, la = 0, lb = 0, lc = 0, ld = 0;
  for (let i = 0; i < few; i++) {
    const w = i < t1 ? 0 : soft[i - t1] * 0.5, x = i < t2 ? 0 : soft[i - t2] * 0.42, y = i < t3 ? 0 : soft[i - t3] * 0.34, z = i < t4 ? 0 : soft[i - t4] * 0.25, va = A[ia], vb = B[ib], vc = C[ic], vd = D[id], into = smear[i];
    la += damp * (va - la); lb += damp * (vb - lb); lc += damp * (vc - lc); ld += damp * (vd - ld);
    A[ia] = into + keep * (la + lb + lc + ld); B[ib] = into + keep * (la - lb + lc - ld); C[ic] = keep * (la + lb - lc - ld) - into; D[id] = into + keep * (la - lb - lc + ld);
    if (++ia === A.length) ia = 0; if (++ib === B.length) ib = 0; if (++ic === C.length) ic = 0; if (++id === D.length) id = 0;
    mids[i] = w + x + y + z + (va + vb + vc + vd) * 0.32; sides[i] = (w - x + y - z + (va - vb + vc - vd) * 0.32) * 0.8;
  }
  const mid = new Float32Array(n), side = new Float32Array(n);
  for (let i = 0; i < n; i++) { const j = i >> 2, k = (i & 3) / 4; mid[i] = mids[j] + (mids[j + 1] - mids[j]) * k; side[i] = sides[j] + (sides[j + 1] - sides[j]) * k; }
  return [mid, side];
}
// Takes out what is too low to hear and any constant offset, and rounds off the fizz above about 12 kHz, in place.
function clean(x) {
  const w = TAU * 24 / RATE, al = Math.sin(w) / 1.4142, cos = Math.cos(w), a0 = 1 + al, b0 = (1 + cos) / 2 / a0, a1 = -2 * cos / a0, a2 = (1 - al) / a0; let z1 = 0, z2 = 0, soft = 0, softer = 0; const k = 1 - Math.exp(-TAU * 12000 / RATE);
  for (let i = 0; i < x.length; i++) { const v = x[i], y = v * b0 + z1; z1 = -2 * b0 * v - a1 * y + z2; z2 = b0 * v - a2 * y; soft += k * (y - soft); softer += k * (soft - softer); x[i] = softer; }
}

// Made sounds, the least recently used dropped first so a long reel doesn't fill the memory.
const made = new Map(), ROOM = 160;
function make(kind, take, weight) {
  const name = known(kind), turn = ((Math.trunc(take) || 0) % 64 + 64) % 64, steps = ['shot', 'hit', 'bounce', 'miss'].includes(name) ? 4 : 2, heavy = Math.round(unit(weight, 0.5) * steps) / steps, key = `${name}|${turn}|${heavy}`;
  let got = made.get(key); if (got) { made.delete(key); made.set(key, got); return got; }
  const { long, echo, make: paint } = RECIPES[name], seed = KINDS.indexOf(name) * 7919 + turn * 104729 + 17, c = canvas(long, seed, heavy); paint(c);
  const dry = c.out, n = dry.length; clean(dry); const [mid, side] = air(dry, seed);
  const up = Math.round(0.0005 * RATE), fade = Math.round(Math.min(0.25, long * 0.25) * RATE); let peak = 1e-9;
  for (let i = 0; i < n; i++) { const left = (n - 1 - i) / fade, f = Math.min(1, i / up) * (left < 1 ? left * left * (3 - 2 * left) : 1); dry[i] *= f; mid[i] *= f * echo; side[i] *= f * echo; peak = Math.max(peak, Math.abs(dry[i] + mid[i])); }
  for (let i = 0; i < n; i++) { dry[i] *= PEAK / peak; mid[i] *= PEAK / peak; side[i] *= PEAK / peak; }
  got = { dry, mid, side }; made.set(key, got); if (made.size > ROOM) made.delete(made.keys().next().value);
  return got;
}
// What distance does: how much of the sound itself is left, how much more echo, and how fast its highs go (two gentle low-passes).
const distance = far => ({ direct: 1 - 0.45 * far, echo: 1 + 1.6 * far, dull: far ? 1 - Math.exp(-TAU * 13000 * 0.08 ** far / RATE) : 1 });
// One sound as samples from -1 to 1, always at full level: the mixer knows how loud each kind should be. Takes differ, so a burst
// doesn't sound like one shell copied. An unknown kind gives a dull thud.
export function voice(kind, take = 0, { weight, far } = {}) {
  const { dry, mid } = make(kind, take, weight), { direct, echo, dull } = distance(unit(far, 0)), out = new Float32Array(dry.length); let a = 0, b = 0;
  for (let i = 0; i < out.length; i++) { a += dull * (dry[i] - a); b += dull * (a - b); out[i] = b * direct + mid[i] * echo; }
  if (echo > 1) { let peak = 1e-9; for (const v of out) peak = Math.max(peak, Math.abs(v)); for (let i = 0; i < out.length; i++) out[i] *= PEAK / peak; }
  return out;
}

// When each match moment is heard. times: the match time of every frame. events: see the top. What falls between
// two frames is placed between them, so it stays in step whatever the Bullet cam does with the speed.
export function placeSounds(events, times, fps) {
  const out = []; let i = 0;
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    if (e.t < times[0] || e.t > times.at(-1)) continue;
    while (i < times.length - 2 && times[i + 1] <= e.t) i++;
    const step = (times[i + 1] ?? times[i]) - times[i]; out.push({ ...e, at: (i + (step > 0 ? Math.min(1, (e.t - times[i]) / step) : 0)) / fps });
  }
  // Sped up, a fight would be one long roar: the same sound within 45 ms is heard once, as the louder one and from its side.
  const last = new Map();
  return out.filter(e => {
    const key = `${e.kind}|${e.src ?? ''}`, was = last.get(key); if (!was || e.at - was.at >= 0.045) { last.set(key, e); return true; }   // src: who made it, so one tank's gun never hides another's
    if ((e.gain ?? 1) > (was.gain ?? 1)) Object.assign(was, { gain: e.gain, pan: e.pan, weight: e.weight, far: e.far });
    return false;
  });
}

const CHUNK = 256, AHEAD = 240, CEILING = 0.82, MAKEUP = 1.35;
// Mixes placed sounds a block at a time: next(n) gives [left, right] for the following n samples, the same whatever n is.
// Explosions push the rest down for a moment, a busy fight is eased together, and peaks are turned down just before they come, never clipped.
export function mixer(placed) {
  const turns = new Map(), live = [...placed].filter(e => Number.isFinite(e.at)).sort((a, b) => a.at - b.at).map(e => {
    const kind = known(e.kind), { level, rank = 0 } = RECIPES[kind], take = turns.get(kind) ?? 0, weight = unit(e.weight, 0.5), far = unit(e.far, 0), gain = Number.isFinite(e.gain) ? Math.max(0, e.gain) : 1, pan = clamp(Number.isFinite(e.pan) ? e.pan : 0, -1, 1); turns.set(kind, take + 1);
    const loud = gain * level * MAKEUP * (0.85 + 0.3 * weight) * (1 - 0.35 * far);
    return { from: Math.round(e.at * RATE), kind, take: take % TAKES, weight, ...distance(far), a: 0, b: 0, l: loud * Math.cos((1 + pan) * Math.PI / 4), r: loud * Math.sin((1 + pan) * Math.PI / 4), wide: loud * (1 - Math.abs(pan)) * 0.7071, force: gain * (1 - 0.5 * far), rank: rank || (kind === 'hit' && gain * (0.5 + weight) > 0.75 ? 1 : 0), data: null };
  });
  // How far each big moment pushes down what ranks below it: down just before it, held, then let go.
  const pushes = live.filter(e => e.rank && e.force > 0.15).map(e => ({ rank: e.rank, from: e.from - 0.02 * RATE, down: 0.02 * RATE, hold: (e.rank > 1 ? 0.3 : 0.09) * RATE, back: (e.rank > 1 ? 0.7 : 0.22) * RATE, depth: Math.min(1, e.force) * (e.rank > 1 ? 0.6 : 0.35) }));
  const pushed = (rank, at) => {
    let g = 1; for (const p of near) { if (p.rank <= rank) continue; const t = at - p.from; if (t <= 0) continue; const k = t < p.down ? t / p.down : t < p.down + p.hold ? 1 : 1 - (t - p.down - p.hold) / p.back; if (k > 0) g = Math.min(g, 1 - p.depth * k * k * (3 - 2 * k)); }
    return g;
  };
  let near = [], coming = 0, first = 0, playing = [], at = 0, power = 0, ease = 1; const tailL = [0, 0, 0], tailR = [0, 0, 0];
  const buses = [0, 1, 2].map(() => [new Float32Array(CHUNK), new Float32Array(CHUNK)]), held = [1, 1, 1];
  // The next CHUNK samples before the limiter.
  const raw = () => {
    const L = new Float64Array(CHUNK), R = new Float64Array(CHUNK), end = at + CHUNK, used = [false, false, false];
    while (first < live.length && live[first].from < end) playing.push(live[first++]);
    while (coming < pushes.length && pushes[coming].from < end) near.push(pushes[coming++]);
    for (const e of playing) {
      e.data ??= make(e.kind, e.take, e.weight); const { dry, mid, side } = e.data, { l, r, direct, echo, dull } = e, wide = e.wide * echo, [bl, br] = buses[e.rank]; used[e.rank] = true;
      let { a, b } = e;
      for (let i = Math.max(0, e.from - at), to = Math.min(CHUNK, e.from + mid.length - at), j = i + at - e.from; i < to; i++, j++) { a += dull * (dry[j] - a); b += dull * (a - b); const m = b * direct + mid[j] * echo, s = side[j] * wide; bl[i] += m * l + s; br[i] += m * r - s; }
      e.a = a; e.b = b;
    }
    for (let b = 0; b < 3; b++) {
      // Eases a crowded moment down slowly (about 2 to 1), so one shot keeps its punch. Deaths come after it and stay above the crowd.
      if (b === 2) {
        let sum = 0; for (let i = 0; i < CHUNK; i++) sum += L[i] * L[i] + R[i] * R[i]; sum /= CHUNK; power += (sum - power) * (sum > power ? 0.06 : 0.025);
        const want = power > 0.05 ? Math.sqrt(0.05 / power) ** 0.5 : 1; for (let i = 0; i < CHUNK; i++) { const g = ease + (want - ease) * i / CHUNK; L[i] *= g; R[i] *= g; } ease = want;
      }
      const to = pushed(b, end), was = held[b], [bl, br] = buses[b]; held[b] = to; if (!used[b]) continue;
      for (let i = 0; i < CHUNK; i++) { const g = was + (to - was) * i / CHUNK; L[i] += bl[i] * g; R[i] += br[i] * g; } bl.fill(0); br.fill(0);
    }
    playing = playing.filter(e => { if (e.from + e.data.mid.length > end) return true; e.data = null; return false; }); near = near.filter(p => p.from + p.down + p.hold + p.back > end); at = end;
    // The wave can swing higher between two samples than on them, so the halfway points count too.
    const need = new Float64Array(CHUNK), peaks = (x, past) => { let [a, b, c] = past; for (let i = 0; i < CHUNK; i++) { const d = x[i], top = Math.max(Math.abs(d), Math.abs(0.5625 * (b + c) - 0.0625 * (a + d))); if (top > need[i]) need[i] = top; a = b; b = c; c = d; } past[0] = a; past[1] = b; past[2] = c; };
    peaks(L, tailL); peaks(R, tailR); for (let i = 0; i < CHUNK; i++) need[i] = need[i] > CEILING ? CEILING / need[i] : 1;
    return { L, R, need };
  };
  // The limiter: the lowest gain needed in the next 5 ms, let go slowly, then averaged over 5 ms so it glides there in time.
  let now = raw(), then = raw(), gain = 1, slot = 0, total = AHEAD + 1; const ring = new Float64Array(AHEAD + 1).fill(1), letGo = 1 - Math.exp(-1 / (0.09 * RATE)), both = new Float64Array(CHUNK * 2), low = new Float64Array(CHUNK);
  const limited = () => {
    const { L, R } = now, l = new Float32Array(CHUNK), r = new Float32Array(CHUNK); both.set(now.need); both.set(then.need, CHUNK);
    let least = 1, seen = -1;
    for (let i = 0; i < CHUNK; i++) { if (seen < i) { least = 2; for (let j = i; j <= i + AHEAD; j++) if (both[j] <= least) { least = both[j]; seen = j; } } else if (both[i + AHEAD] <= least) { least = both[i + AHEAD]; seen = i + AHEAD; } low[i] = least; }
    for (let i = 0; i < CHUNK; i++) { gain = Math.min(low[i], gain + (1 - gain) * letGo); total += gain - ring[slot]; ring[slot] = gain; slot = slot === AHEAD ? 0 : slot + 1; const g = total / (AHEAD + 1); l[i] = clamp(L[i] * g, -0.89, 0.89); r[i] = clamp(R[i] * g, -0.89, 0.89); }
    now = then; then = raw(); return [l, r];
  };
  let ready = null, used = CHUNK;
  return n => {
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n;) { if (used === CHUNK) { ready = limited(); used = 0; } const take = Math.min(n - i, CHUNK - used); L.set(ready[0].subarray(used, used + take), i); R.set(ready[1].subarray(used, used + take), i); i += take; used += take; }
    return [L, R];
  };
}

// Encodes the sound of a clip `seconds` long: Opus for WebM, AAC for MP4. Returns { head, packets: [{ data, ms }] } for writeWebm or writeMp4, or null when this PC can't.
export async function soundtrack(placed, seconds, format = 'webm') {
  const config = { sampleRate: RATE, numberOfChannels: 2, ...(format === 'mp4' ? { codec: 'mp4a.40.2', bitrate: 128000 } : { codec: 'opus', bitrate: 112000 }) };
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
