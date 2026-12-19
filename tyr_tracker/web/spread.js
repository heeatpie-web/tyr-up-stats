// Winners against losers (and you) for one figure at a time, from /api/cross and
// /api/match-compare: the winners' middle half as a band, their median as a tick, the
// losers' median as a diamond and yours as a dot. Rows with few games are faded.
import { el, num, pct, clock, tipOn } from './core.js';

export const fmt = (v, unit) => v == null ? '–' : unit === 'share' ? pct(v) : unit === 'clock' ? clock(v) : unit === 'm' ? `${Math.round(v)} m` : unit === 'pct' ? `${Math.round(v)}%` : unit === 'rate' ? v.toFixed(2) : num(v);
const span = (s, unit) => s?.low == null ? fmt(s?.mid, unit) : fmt(s.low, unit) === fmt(s.high, unit) ? fmt(s.low, unit)
  : unit === 'share' ? `${Math.round(s.low * 100)}–${pct(s.high)}` : unit === 'm' ? `${Math.round(s.low)}–${fmt(s.high, unit)}` : `${fmt(s.low, unit)}–${fmt(s.high, unit)}`;
const youOf = r => typeof r.you === 'number' ? { mid: r.you, n: null } : r.you ?? {};

function scale(rows) {
  // One scale per unit, so rows of the same kind line up.
  const out = {};
  for (const r of rows) {
    if (r.unit === 'share') { out.share = [0, 1]; continue; }
    const v = [r.winners?.low, r.winners?.high, r.winners?.mid, r.losers?.mid, youOf(r).mid].filter(x => x != null);
    if (!v.length) continue;
    const [lo, hi] = out[r.unit] ?? [Infinity, -Infinity];
    out[r.unit] = [Math.min(lo, ...v), Math.max(hi, ...v)];
  }
  for (const [k, [lo, hi]] of Object.entries(out)) if (k !== 'share') { const pad = (hi - lo) * .08 || 1; out[k] = [Math.max(0, lo - pad), hi + pad]; }
  return out;
}

export function spreadRows(rows, { you = 'You' } = {}) {
  if (!rows.length) return null;
  const sc = scale(rows);
  const at = (v, unit) => { const range = sc[unit]; if (!range) return '50%'; const [lo, hi] = range; return `${Math.max(0, Math.min(100, (v - lo) / (hi - lo || 1) * 100))}%`; };
  return el('div', { class: 'spreads' }, rows.map(r => {
    const w = r.winners ?? {}, l = r.losers ?? {}, y = youOf(r), u = r.unit;
    const lines = [r.label, ...(r.scope ? [`Compared with: ${r.scope}`] : []),
      `Winners: ${span(w, u)}${w.low != null ? ' (middle half)' : ''}, median ${fmt(w.mid, u)}, n=${w.n}`,
      `Losers: median ${fmt(l.mid, u)}, n=${l.n}`, ...(y.mid != null ? [`${you}: ${fmt(y.mid, u)}${y.n ? ` over ${y.n} games` : ''}`] : []),
      ...(r.thin ? ['Few player-games: a hint, not a pattern'] : [])];
    return el('div', { class: 'spread-row' + (r.thin ? ' is-few' : ''), tabindex: 0, ...tipOn(lines) },
      el('span', { class: 'rr-label' }, el('span', {}, r.label), r.scope ? el('small', {}, r.scope) : null),
      el('span', { class: 'sp-mid' }, el('span', { class: 'sp-track' },
        w.low != null ? el('i', { class: 'sp-band', style: `left:${at(w.low, u)};width:calc(${at(w.high, u)} - ${at(w.low, u)})` }) : null,
        w.mid != null ? el('i', { class: 'sp-win', style: `left:${at(w.mid, u)}` }) : null,
        l.mid != null ? el('i', { class: 'sp-loss', style: `left:${at(l.mid, u)}` }) : null,
        y.mid != null ? el('i', { class: 'sp-you', style: `left:${at(y.mid, u)}` }) : null),
        el('small', { class: 'sp-cap' }, `W ${span(w, u)} · L ${fmt(l.mid, u)} · n ${w.n}/${l.n}`)),
      el('span', { class: 'sp-value' }, el('b', {}, y.mid != null ? fmt(y.mid, u) : '–')));
  }));
}

export const spreadKey = (you = 'You') => el('div', { class: 'legend sp-key' },
  el('span', {}, el('i', { class: 'k-band' }), 'Winners, middle half'), el('span', {}, el('i', { class: 'k-win' }), 'Winners, median'),
  el('span', {}, el('i', { class: 'k-loss' }), 'Losers, median'), el('span', {}, el('i', { class: 'k-you' }), you));

// Tips from your replays: [{kind, tone, text, n, thin}].
const GLYPHS = { good: '▲', warn: '!', info: '●' };
export const tipList = tips => tips?.length ? el('ul', { class: 'advice dyn-tips' }, tips.map(t =>
  el('li', { class: `tone-${t.tone ?? 'info'}${t.thin ? ' is-few' : ''}` }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, GLYPHS[t.tone] ?? '●'),
    el('span', {}, t.text)))) : null;
