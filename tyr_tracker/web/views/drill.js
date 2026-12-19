// The drill-down drawer: one tank, map, teammate or enemy tank, opened from anywhere.
import { $, el, get, show, honest, rateText, pct, num, one, day, games, pointsText, sampleText, few, clock, state } from '../core.js';
import { empty, tile, resultChip } from '../ui.js';
import { lineChart, rangeRows, cellBar, dateTicks } from '../charts.js';

const KIND = { tank: 'Your tank', map: 'Map', teammate: 'Teammate', enemy: 'Enemy tank' };
const box = $('#drill'), body = $('#drill-body');
box.addEventListener('click', e => { if (e.target === box) box.close(); });  // the backdrop
box.addEventListener('close', () => { body.replaceChildren(); });
const stack = [];
let drillTurn = 0;

// mode: 'push' opens on top of the current one, 'back' shows the one below.
export async function openDrill(kind, key, mode) {
  const mine = ++drillTurn;
  if (mode === 'push') stack.push([kind, key]); else if (mode !== 'back') stack.splice(0, stack.length, [kind, key]);
  body.replaceChildren(el('div', { class: 'drawer-loading' }, 'Loading…'));
  if (!box.open) box.showModal();
  let d;
  try { d = await get('/api/drill', { kind, key }); } catch (error) { if (mine === drillTurn) body.replaceChildren(header(KIND[kind], key, stack.length > 1), empty('That didn\'t load.', error.message)); return; }
  if (mine !== drillTurn) return;
  if (!d) { body.replaceChildren(header(KIND[kind], key), empty('Nothing recorded for this yet.')); return; }
  const base = honest(state.data?.total)?.mid, s = d.summary ?? {}, h = honest(s), p = d.impact == null ? null : Math.round(d.impact * 100);
  const nested = (k, rows) => rows.map(r => ({ label: r.name, r, sub: r.damage != null ? `${num(r.damage)} dmg` : null, open: () => openDrill(k, r.key, 'push') }));
  const trend = d.trend ?? [];
  const detailed = new Set((d.matches ?? []).filter(m => m.detail).map(m => m.match_id));
  const go = m => { box.close(); show('match', m.match_id); };
  const top = Math.max(1, ...(d.matches ?? []).map(m => m.damage ?? 0));
  body.replaceChildren(...[
    header(KIND[kind], d.title ?? key, stack.length > 1),
    el('div', { class: 'drawer-hero' },
      el('div', {}, el('div', { class: 'eyebrow' }, h?.unknown ? 'Win rate, between' : 'Win rate'), el('div', { class: 'big' }, rateText(s)),
        el('p', {}, `${s.wins ?? 0} won, ${s.losses ?? 0} lost${s.unknown ? `, ${s.unknown} without a result` : ''}. ${few(d.games) ? 'Few games, so this is a hint, not a pattern.' : ''}`)),
      el('div', { class: 'tiles two-up' },
        tile('Games', String(d.games), sampleText(d.games)),
        tile('Against your overall', p == null ? '–' : pointsText(p), 'middle of the range', { tone: p > 2 ? 'good' : p < -2 ? 'bad' : null }),
        tile('Damage', num(s.damage), 'per game'), tile('Kills', one(s.kills), 'per game'), tile('Blocked', num(s.blocked), 'per game'),
        tile('Survived', s.detailed ? `${s.survived}/${s.detailed}` : '–', 'of games with a replay'))),
    trend.length > 2 ? section('Form', 'Rolling 10-game win rate',
      lineChart({ rows: trend, band: { low: r => r.low, high: r => r.high, cls: 'me' }, series: [{ get: r => (r.low + r.high) / 2, cls: 'me' }], y: { min: 0, max: 1, ticks: [0, .5, 1], format: v => pct(v) },
        ref: { value: .5, label: '50%' }, height: 150, xTicks: dateTicks(trend, r => r.at, 5),
        tip: r => [`${day(r.at)} · ${r.map}`, `${r.tank} · ${r.won === true ? 'Win' : r.won === false ? 'Loss' : 'No result'}`, `${num(r.damage)} damage`],
        open: r => detailed.has(r.match_id) ? go(r) : null })) : null,
    kind !== 'tank' && d.tanks?.length ? section('Tanks', kind === 'map' ? 'Your tanks here' : 'Your tanks in these games', rangeRows(nested('tank', d.tanks), { base })) : null,
    kind !== 'map' && d.maps?.length ? section('Maps', 'By map', rangeRows(nested('map', d.maps), { base })) : null,
    d.durations?.length ? section('Match length', 'Short games or long ones', rangeRows(d.durations.map(r => ({ label: r.name, r })), { base })) : null,
    section('Matches', `${games(d.matches?.length ?? 0)}, newest first`, d.matches?.length ? el('div', { class: 'mini-list' }, d.matches.map(m =>
      el(m.detail ? 'button' : 'div', { class: 'mini-match' + (m.detail ? ' clickable' : ''), type: m.detail ? 'button' : null, onclick: m.detail ? () => go(m) : null, title: m.detail ? 'Open the match' : 'Known only from Tyr\'s log' },
        resultChip(m.won, m.left), el('span', { class: 'mm-main' }, el('b', {}, m.map ?? 'Unknown map'), el('small', {}, `${m.tank_name ?? ''} · ${day(m.started_at)} · ${clock(m.duration_s)}`)),
        cellBar(m.damage, top, num(m.damage), m.won === true ? 'win' : m.won === false ? 'loss' : 'dim')))) : empty('No matches.'))].filter(Boolean));
  body.scrollTop = 0;
}

function header(kind, title, canGoBack) {
  return el('div', { class: 'drawer-head' },
    canGoBack ? el('button', { class: 'act ghost', type: 'button', onclick: () => { stack.pop(); const [k, key] = stack.at(-1); openDrill(k, key, 'back'); } }, '← Back') : null,
    el('div', {}, el('div', { class: 'eyebrow' }, kind), el('h2', { id: 'drill-title' }, title)),
    el('button', { class: 'act ghost close', type: 'button', 'aria-label': 'Close', onclick: () => box.close() }, '✕'));
}
const section = (eyebrow, title, ...kids) => el('section', { class: 'drawer-section' }, el('div', { class: 'eyebrow' }, eyebrow), el('h3', {}, title), ...kids);
