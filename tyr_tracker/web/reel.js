// The highlight reel: your best moments of one sitting, from several matches, in one video. Every match is drawn by its own
// viewer, off the page, the same way "Export clip" does it.
import { el, num, plural } from './core.js';
import match from './views/match.js';
import { QUANTIZER, canMp4, videoWriter } from './webm.js';
import { placeSounds, soundtrack } from './sound.js';

const LAYOUT = 760, FADE = 0.35, TITLE = 3.2;   // px high the picture is laid out at; seconds of fade and of title
export const momentText = m => [m.kills ? plural(m.kills, 'kill') : null, m.damage ? `${num(m.damage)} damage` : null].filter(Boolean).join(' · ');

// How dark a frame is between two moments: 0 in the middle of a clip, 1 at its very ends.
export const fadeAt = (into, length) => Math.max(0, 1 - Math.min(into, length - into) / FADE);

function title(g, w, h, m, n, of, into) {
  const show = Math.min(1, into / 0.3, (TITLE - into) / 0.5); if (show <= 0) return;
  const k = h / LAYOUT; g.save(); g.setTransform(k, 0, 0, k, 0, 0); g.globalAlpha = show; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  const font = (px, weight) => { g.font = `${weight} ${px}px "Segoe UI", system-ui, sans-serif`; }, top = LAYOUT - 118;
  font(26, 800); const head = `${m.map} · ${m.tank_name}`, wide = g.measureText(head).width; font(17, 600); const line = momentText(m), W = Math.max(wide, g.measureText(line).width) + 44;
  g.fillStyle = 'rgba(13,20,24,.86)'; g.beginPath(); g.roundRect(24, top, W, 88, 10); g.fill(); g.fillStyle = m.best ? '#fbbf24' : '#4ade80'; g.fillRect(24, top + 10, 4, 68);
  font(12, 700); g.fillStyle = m.best ? '#fbbf24' : '#97a6a4'; g.fillText(m.best ? `${n} OF ${of} · BEST MOMENT` : `${n} OF ${of}`, 42, top + 21);
  font(26, 800); g.fillStyle = '#f1f5f4'; g.fillText(head, 42, top + 49); font(17, 600); g.fillStyle = '#c3cfcd'; g.fillText(line, 42, top + 74); g.restore();
}

// Makes the video. say(text) hears how far it is; stopped() is asked before every frame. Returns { file, format, sound, skipped } or null when stopped.
export async function makeReel(moments, { height = 1080, fps = 30, say = () => {}, stopped = () => false } = {}) {
  const width = Math.round(height * 16 / 9 / 2) * 2, out = el('canvas', { width, height }), g = out.getContext('2d', { alpha: false });
  const total = moments.reduce((n, m) => n + Math.max(1, Math.round((m.end - m.start) * fps)), 0), heard = [];
  const format = await canMp4(width, height, fps) ? 'mp4' : 'webm', video = await videoWriter({ canvas: out, fps, format, bitrate: width * height * fps * 0.12, quantizer: QUANTIZER[format]['0.12'] });
  let done = 0, made = 0, skipped = 0, shown = 0, open = null; const began = performance.now();
  try {
    for (const [i, m] of moments.entries()) {
      say(`Opening ${m.map}…`);
      if (open?.id !== m.match_id) { open = null; let clean; const parts = await match(m.match_id, { isStale: stopped, own: work => { clean = work; } }); clean?.(); open = { id: m.match_id, clip: parts.clip }; }
      if (stopped()) { video.cancel(); return null; }
      const { clip } = open, frames = Math.max(1, Math.round((m.end - m.start) * fps));
      if (!clip?.me) { skipped++; done += frames; continue; }
      const made1 = await clip.frame('iso', width / height * LAYOUT, LAYOUT, height / LAYOUT, { follow: clip.me }, { action: true, film: true, labels: 'tank', near: '5', from: m.start, to: m.end, fps }), times = [];
      for (let f = 0; f < frames; f++) {
        if (stopped()) { video.cancel(); return null; }
        const t = Math.min(m.end, m.start + f / fps), into = f / fps; times.push(t);
        await made1.prepare(t); made1.draw(t);
        g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.drawImage(made1.off, 0, 0, width, height); title(g, width, height, m, i + 1, moments.length, into);
        const dark = fadeAt(into, frames / fps); if (dark > 0) { g.fillStyle = `rgba(0,0,0,${dark})`; g.fillRect(0, 0, width, height); }
        await video.add(); done++;
        const now = performance.now();
        if (now - shown > 80) { shown = now; const left = (now - began) / done * (total - done) / 1000; say(`Making the reel… ${Math.floor(done / total * 100)}%${now - began > 4000 ? ` · about ${left < 60 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`); await new Promise(r => setTimeout(r)); }
      }
      heard.push(...placeSounds(made1.sounds(), times, fps).map(e => ({ ...e, at: e.at + made / fps }))); made += frames;
    }
    if (!made) throw new Error('None of these matches could be drawn.');
    say('Finishing…');
    const audio = await soundtrack(heard, made / fps, format).catch(() => null);
    return { file: await video.finish(audio), format, sound: !!audio, skipped };
  } catch (error) { video.cancel(); throw error; }
}
