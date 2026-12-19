// The match-end tune, made as a small WAV file and played by Windows itself, so it
// sounds even when the app's window is closed and Tyr is full screen. Same notes as
// the page's own chime: rising for a win, falling for a loss, one note otherwise.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
// Full path, so a program planted next to the app can't stand in for it.
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const RATE = 22050;

function wav(won, style = 'chime', volume = 60) {
  const notes = won === true ? [523, 659, 784] : won === false ? [440, 370, 294] : [587];
  const soft = style === 'soft', peak = Math.min(1, Math.max(0, volume / 100)) * (soft ? 0.25 : 0.45);
  const step = 0.14, length = 0.5, total = Math.ceil((step * (notes.length - 1) + length + 0.05) * RATE);
  const mix = new Float32Array(total);
  notes.forEach((hz, n) => {
    const start = Math.round(n * step * RATE);
    for (let i = 0; i < length * RATE && start + i < total; i++) {
      const t = i / RATE, phase = (t * hz) % 1;
      const wave = soft ? Math.sin(2 * Math.PI * phase) : 1 - 4 * Math.abs(phase - 0.5);
      const envelope = t < 0.02 ? t / 0.02 : Math.exp(-(t - 0.02) * 9);
      mix[start + i] += wave * envelope * peak;
    }
  });
  const data = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, mix[i])) * 32767), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// folder: a folder of ours to keep the file in. Resolves when played (or on failure).
function play(folder, won, style, volume) {
  if (style === 'off' || process.platform !== 'win32') return Promise.resolve(false);
  const file = path.join(folder, 'chime.wav');
  const tmp = path.join(folder, `chime-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(tmp, wav(won, style, volume));
    try { fs.renameSync(tmp, file); } catch {
      // Another sound may still be playing chime.wav; play the temp copy and remove it afterwards.
      const script = '(New-Object System.Media.SoundPlayer $env:TYR_CHIME).PlaySync()';
      return new Promise(done => execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 10_000, env: { ...process.env, TYR_CHIME: tmp } },
        error => { fs.rm(tmp, { force: true }, () => {}); done(!error); }));
    }
  } catch {
    fs.rm(tmp, { force: true }, () => {});
    return Promise.resolve(false);
  }
  // The path goes in through the environment, never pasted into the command text.
  const script = '(New-Object System.Media.SoundPlayer $env:TYR_CHIME).PlaySync()';
  return new Promise(done => execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 10_000, env: { ...process.env, TYR_CHIME: file } }, error => done(!error)));
}

module.exports = { wav, play };
