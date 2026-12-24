// The Briefing page's session card: one day's sitting of matches, what happened in it, and where
// you were getting hit. Everything comes from /api/session; this only lays it out.
import { el, get, show, num, plural, rateText, clock, table } from '../core.js';
import { card, picker, segmented, tile, empty, note, resultChip } from '../ui.js';
import { hbars, rangeRows } from '../charts.js';
import { armorTank3d } from '../armor3d.js';

const PART = { turret: 'Turret', hull: 'Hull', lower: 'Tracks / lower hull' };
const hour = s => new Date(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayName = (day, today) => {
  const back = new Date(today + 'T12:00'); back.setDate(back.getDate() - 1);
  return day === today ? 'Today' : day === iso(back) ? 'Yesterday' : new Date(day + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
};
// "+12% on your usual 1,400": a number against what you normally do.
const versus = (value, usual) => value == null || !usual ? null : `${value >= usual ? '+' : '−'}${Math.abs(Math.round((value / usual - 1) * 100))}% on your usual ${num(usual)}`;
const pens = n => plural(n, 'pen');

// The card for the chosen day and sitting, with its own pickers. Changing a picker fetches
// that sitting and swaps only this card; `pick` remembers the choice while you change maps.
export function sessionCard(first, pick = {}) {
  const host = el('div', { class: 'session-host' });
  let turn = 0;
  const change = async (day, number) => {
    const mine = ++turn;
    host.setAttribute('aria-busy', 'true');
    try {
      const next = await get('/api/session', { day, session: number });
      if (mine === turn) draw(next);
    } catch (error) {
      if (mine === turn) host.replaceChildren(card({ eyebrow: 'Session', title: 'That didn\'t load' }, el('p', {}, error.message)));
    } finally { if (mine === turn) host.removeAttribute('aria-busy'); }
  };
  const draw = data => { pick.day = data.day; pick.session = data.number; host.replaceChildren(layout(data, change)); };
  draw(first);
  return host;
}

function layout(data, change) {
  if (!data.day) return card({ eyebrow: 'Session', title: 'Today' }, empty('No matches yet.', 'Play a few with replays on and your session shows up here.'));
  const s = data.session, name = dayName(data.day, data.today);
  const controls = el('div', { class: 'tools filterbar' },
    picker('Day', data.days.map(d => ({ key: d.day, name: `${dayName(d.day, data.today)} (${plural(d.matches, 'match', 'matches')})` })), data.day, day => change(day, null)),
    data.sessions.length > 1 ? segmented('Session', [['0', `All matches · ${data.sessions.reduce((n, x) => n + x.games, 0)}`, 'Every session of this day together'], ...data.sessions.map(x => [String(x.number), `${hour(x.start)}–${hour(x.end)} · ${x.games}`, plural(x.games, 'match', 'matches')])], String(data.number), n => change(data.day, +n), { small: true }) : null);
  const all = data.number === 0;
  const label = all ? 'that day' : data.day === data.today && data.sessions.length === data.number ? 'this session' : 'that session';
  return card({ eyebrow: data.day === data.today ? 'Today' : 'Session', title: all ? `${name}, ${data.sessions.length === 2 ? 'both' : `all ${data.sessions.length}`} sessions` : data.sessions.length > 1 ? `${name}, session ${data.number} of ${data.sessions.length}` : name,
    summary: `${plural(s.matches.length, 'match', 'matches')} from ${hour(s.start)} to ${hour(s.end)}. Results come from the replay, the Battles page or Tyr's log; where some are missing the record is a range, never a guess from who was left alive.`, cls: 'session-card' },
  el('div', { class: 'tools' }, el('button', { class: 'act main', type: 'button', onclick: () => show('summary', { day: data.day, session: data.number }) }, 'One-page summary and highlight reel')),
  controls, takeaways(s), tiles(s), el('h3', { class: 'sub-head' }, 'Match by match'), matchTable(s),
  el('h3', { class: 'sub-head' }, 'Where you\'re getting penetrated', el('span', { class: 'est-tag', title: s.pens.estimated }, 'estimated')), penetrations(s.pens, label),
  el('h3', { class: 'sub-head' }, 'Deaths'), deaths(s),
  s.tanks.length > 1 ? [el('h3', { class: 'sub-head' }, 'Tanks driven'), rangeRows(s.tanks.map(t => ({ label: t.name, r: t, sub: plural(t.games, 'game') })), { base: null })] : null);
}

function takeaways(s) {
  if (!s.takeaways.length) return el('div', { class: 'findings' }, el('div', { class: 'finding tone-info' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, '–'),
    el('p', {}, 'No clear pattern yet. A side, tank or square needs at least 5 shells that hurt you before it is worth naming.')));
  return el('div', { class: 'findings' }, s.takeaways.map((t, i) => el('div', { class: 'finding tone-info' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, String(i + 1)),
    el('p', {}, t.text, ' ', el('small', { class: 'n' }, `n=${t.n}`)))));
}

function tiles(s) {
  const d = s.damage, died = s.deaths.list.length;
  // Green when it is clearly better than usual (more dealt, less taken), red when clearly worse.
  const tone = (value, usual, lowerIsBetter) => value == null || !usual || Math.abs(value / usual - 1) < 0.1 ? undefined : (value > usual) === !lowerIsBetter ? 'good' : 'bad';
  return el('div', { class: 'tiles five' },
    tile('Record', `${s.total.wins}–${s.total.losses}`, `${rateText(s.total)} won${s.total.unknown ? ` · ${s.total.unknown} with no result` : ''}`),
    tile('Damage dealt a match', num(d.dealt), versus(d.dealt, d.usual_dealt) ?? (d.games ? null : 'not recorded'), { tone: tone(d.dealt, d.usual_dealt, false) }),
    tile('Damage taken a match', num(d.taken), versus(d.taken, d.usual_taken) ?? (d.games ? null : 'not recorded'), { tone: tone(d.taken, d.usual_taken, true) }),
    tile('Deaths', String(died), s.with_replay ? `in ${plural(s.with_replay, 'replay match', 'replay matches')}` : 'needs replays'),
    tile('Tanks driven', String(s.tanks.length), s.tanks.map(t => t.name).join(', ') || null));
}

function matchTable(s) {
  // How a match compares with your usual for that tank: green is better (more dealt, less taken).
  const against = (value, base, lowerIsBetter) => base ? el('small', { class: 'delta ' + ((value >= base) === !lowerIsBetter ? 'up' : 'down') }, ` ${value >= base ? '+' : '−'}${Math.abs(Math.round((value / base - 1) * 100))}%`) : null;
  return table([
    { head: 'Time', cell: m => hour(m.started_at) }, { head: 'Map', cell: m => m.map ?? '–' }, { head: 'Tank', cell: m => m.tank_name },
    { head: 'Result', cell: m => resultChip(m.won, m.left) },
    { head: 'Dealt', num: true, cell: m => m.damage == null ? '–' : [num(m.damage), m.left ? null : against(m.damage, m.usual_damage, false)] },
    { head: 'Taken', num: true, cell: m => m.damage_taken == null ? '–' : [num(m.damage_taken), m.left ? null : against(m.damage_taken, m.usual_taken, true)] },
    { head: 'Kills', num: true, cell: m => m.kills ?? '–' },
    { head: 'Died', num: true, cell: m => m.detail ? (m.died_at == null ? 'Survived' : clock(m.died_at)) : '–' }],
  s.matches, { dense: true, open: m => show('match', m.match_id) });
}

function sessionArmor3d(p) {
  const models = p.models ?? {};
  const names = Object.keys(models).sort((a, b) => {
    const sum = k => models[k].reduce((s, c) => s + c.hits + c.bounces, 0);
    return sum(b) - sum(a);
  });
  if (!names.length) return null;
  let picked = names[0], mode = 'hit';
  const wrap = el('div', { class: 'session-armor3d' });
  const draw = () => {
    const cells = models[picked] ?? [];
    const dots = cells.flatMap(c => [
      ...Array.from({ length: Math.min(c.hits, 12) }, () => ({ part: c.part, zone: c.zone, outcome: 'hit' })),
      ...Array.from({ length: Math.min(c.bounces, 8) }, () => ({ part: c.part, zone: c.zone, outcome: 'deflect' })),
    ]);
    const totalPens = cells.reduce((s, c) => s + c.hits, 0), totalB = cells.reduce((s, c) => s + c.bounces, 0);
    const controls = el('div', { class: 'armor-controls' },
      names.length > 1 ? el('select', { 'aria-label': 'Tank armor model', onchange: e => { picked = e.target.value; draw(); } },
        names.map(n => el('option', { value: n, selected: n === picked }, `${n} · ${models[n].reduce((s, c) => s + c.hits, 0)} pens`))) : el('b', {}, picked),
      segmented('Shade', [['hit', 'Pens'], ['imp', 'All'], ['bounce', 'Bounces'], ['plate', 'Armor mm']], mode, v => { mode = v; draw(); }, { small: true }));
    wrap.replaceChildren(
      controls,
      armorTank3d({ tank: picked, cells, dots, mode, label: picked, width: 390, height: 290 }),
      el('div', { class: 'armor-key' },
        el('span', {}, el('i', { style: 'background:#f87171' }), `${plural(totalPens, 'pen')}`),
        el('span', {}, el('i', { style: 'background:#fbbf24' }), `${plural(totalB, 'bounce')}`),
        el('span', { class: 'dim' }, 'Drag to turn · hover for mm')));
  };
  draw();
  return wrap;
}

function penetrations(p, label) {
  if (!p.shells) return empty('No shell data for these matches.', 'Shell paths are only in replays you recorded yourself, from the newer game versions.');
  const rows = (list, title, nameOf = x => x.name) => list.slice(0, 6).map((x, i) => ({
    label: nameOf(x), value: x.pens, cls: `c${i % 6}`, text: `${pens(x.pens)} · ${x.bounced} bounced`,
    tip: [nameOf(x), `${pens(x.pens)} and ${plural(x.bounced, 'bounce')} (estimated)`, `${title}, ${label}`] }));
  const panel = (title, list, nameOf) => el('div', {}, el('div', { class: 'eyebrow sub' }, title), hbars(rows(list, title, nameOf), { empty: 'Nothing recorded.' }));
  const model3d = sessionArmor3d(p);
  return [
    el('p', { class: 'summary' }, `${plural(p.shells, 'shell')} reached you across ${plural(p.matches, 'replay')}: ${p.pens} went through${p.damage ? ` (${num(p.damage)} damage matched to them)` : ''} and ${p.bounced} bounced. ` +
      `${p.inferred ? `${p.inferred} of the pens were read from a health drop rather than a recorded hit. ` : ''}${p.skipped ? `${plural(p.skipped, 'replay')} couldn't be read. ` : ''}`),
    model3d ? el('div', { class: 'session-pen-layout' },
      model3d,
      el('div', { class: 'two pen-panels' },
        panel('By side of your tank', p.by_zone),
        panel('By part', p.by_part, x => PART[x.name] ?? x.name),
        panel('By enemy tank', p.by_tank),
        panel('By map square', p.by_square, x => `${x.name} · ${x.map}`)))
      : el('div', { class: 'two pen-panels' },
        panel('By side of your tank', p.by_zone),
        panel('By part', p.by_part, x => PART[x.name] ?? x.name),
        panel('By enemy tank', p.by_tank),
        panel('By map square', p.by_square, x => `${x.name} · ${x.map}`)),
    note(p.estimated)];
}

function deaths(s) {
  const d = s.deaths;
  if (!d.list.length) return empty(s.with_replay ? 'No deaths in these matches.' : 'No replays of these matches, so no deaths to show.');
  return [
    el('div', { class: 'two pen-panels' },
      el('div', {}, el('div', { class: 'eyebrow sub' }, 'Where'), hbars(d.squares.slice(0, 6).map((x, i) => ({ label: `${x.name} · ${x.map}`, value: x.n, text: String(x.n), cls: `c${i % 6}` })), { empty: 'No deaths in a known square.' })),
      el('div', {}, el('div', { class: 'eyebrow sub' }, 'Killed by'), hbars(d.killers.slice(0, 6).map(([t, n], i) => ({ label: t, value: n, text: String(n), cls: `c${(i + 3) % 6}` })), { empty: 'No killer recorded.' }))),
    note(`${plural(d.list.length, 'death')} in ${plural(s.with_replay, 'replay match', 'replay matches')}. Squares use the in-game minimap grid.`)];
}
