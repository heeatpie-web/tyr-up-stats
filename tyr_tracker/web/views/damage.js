// Damage: every match on one graph, what was behind each one, and where your damage comes from.
import { el, get, state, show, num, one, pct, plural, games, date, day, clock, few, tipOn } from '../core.js';
import { card, segmented, empty, tile, note, resultChip } from '../ui.js';
import { dateTicks, lineChart, legend, hbars, tableView } from '../charts.js';
import { filterBar, bestsCard } from './overview.js';

const sel = { match: null, by: 'maps' };
const short = v => v >= 1000 ? `${v / 1000}K` : String(v);
const dot = r => r.won === true ? 'win' : r.won === false ? 'loss' : 'dim';
const buildText = b => [b.keystone, b.components?.join(' + '), b.shells?.join(' / ')].filter(Boolean).join(' · ') || 'Parts not shown in the replay';
const share = (part, whole) => whole ? pct(part / whole) : '–';

export default async function damage(arg, { isStale }) {
  if (arg) sel.match = arg;
  const d = state.data, [data, bests] = await Promise.all([get('/api/damage', state.filter), get('/api/build-bests', state.filter).catch(() => null)]);
  if (isStale()) return [];
  const back = el('div', {}, el('button', { class: 'act ghost small', type: 'button', onclick: () => show('record') }, '← Overview')), bar = filterBar(d, 'damage');
  // The API lists the newest first; a graph reads left to right in time.
  const rows = data.games.filter(g => g.damage != null).sort((a, b) => a.started_at < b.started_at ? -1 : 1);
  if (!rows.length) return [back, bar, card({ eyebrow: 'Damage', title: 'No damage to show' }, empty('No match here has a damage figure.', 'Damage comes from the scoreboard in a replay. Try a wider filter.'))];
  let sum = 0; const roll = [];
  rows.forEach((r, i) => { sum += r.damage; if (i >= 10) sum -= rows[i - 10].damage; roll.push(i >= 4 ? sum / Math.min(i + 1, 10) : null); });
  const index = new Map(rows.map((r, i) => [r, i]));
  if (!rows.some(r => r.match_id === sel.match)) sel.match = rows.at(-1).match_id;

  const picked = el('div', { class: 'dmg-picked', 'aria-live': 'polite' });
  const chart = el('div', {}), pick = r => { sel.match = r.match_id; picked.replaceChildren(matchPanel(r, data, rows)); chart.replaceChildren(draw()); };
  const draw = () => lineChart({ rows, series: [{ get: r => r.damage, cls: 'none', dots: true, thin: true }, { get: r => roll[index.get(r)], cls: 'ally' }], dotClass: dot, y: { min: 0, format: short }, xTicks: dateTicks(rows, r => r.started_at), height: 420, picked: r => r.match_id === sel.match,
    open: pick, label: 'Damage in each match',
    tip: r => [`${num(r.damage)} damage · ${r.won === true ? 'Win' : r.won === false ? 'Loss' : 'No result'}`, `${r.tank_name} on ${r.map ?? '?'}`, day(r.started_at), r.build ? `Build: ${r.build.label}` : 'Build not in the replay', 'Click to see what was behind it'] });
  pick(rows.find(r => r.match_id === sel.match));

  const wonBit = data.won_average != null && data.lost_average != null ? `You average ${num(data.won_average)} in the ${plural(data.won, 'match', 'matches')} you won and ${num(data.lost_average)} in the ${data.lost} you lost${data.unknown ? `; ${data.unknown} have no result` : ''}.` : null;
  return [back, bar,
    el('section', { class: 'card' }, el('div', { class: 'eyebrow' }, `Damage · ${games(rows.length)}`), el('h2', {}, 'Damage in every match'), wonBit ? el('p', { class: 'summary' }, wonBit) : null,
      el('div', { class: 'tiles five' }, tile('Average', num(data.average)), tile('Middle match', num(data.median), 'half do more'), tile('Best', num(data.best)),
        tile('When you win', num(data.won_average), `n=${data.won}`), tile('When you lose', num(data.lost_average), `n=${data.lost}`)),
      el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Click a match on the graph'), legend([['win', 'Win'], ['loss', 'Loss'], ['dim', 'No result'], ['ally', 'Average of last 10', 'line']])),
      el('div', { class: 'dmg-split' }, chart, picked),
      tableView([{ head: 'Played', cell: r => day(r.started_at) }, { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'A minute', num: true, cell: r => num(r.per_minute) }, { head: 'Map', cell: r => r.map ?? '–' }, { head: 'Tank', cell: r => r.tank_name },
        { head: 'Build', cell: r => r.build?.label ?? '–' }, { head: 'Result', cell: r => resultChip(r.won, r.left) }], rows.toReversed(), 'Every match as a table')),
    el('div', { class: 'grid' }, groupCard(data), sourceCard(data.split), bestsCard(bests, r => r.detail === false ? null : show('match', r.match_id))),
    note('Damage is the scoreboard\'s own total. "A minute" divides it by the whole match, including any time after you were destroyed.')];
}

// One match: the numbers, the map, tank and build behind it, and who took the damage.
function matchPanel(r, data, rows) {
  const better = rows.filter(x => x.damage < r.damage).length, gap = r.damage - data.average;
  const fact = (name, ...value) => el('div', { class: 'dmg-fact' }, el('span', {}, name), el('b', {}, ...value));
  return el('div', {},
    el('div', { class: 'dmg-top' }, el('strong', {}, num(r.damage)), resultChip(r.won, r.left)),
    el('p', { class: 'note' }, `${day(r.started_at)} · ${gap >= 0 ? '+' : '−'}${num(Math.abs(gap))} against your average${rows.length > 1 ? `, more than ${pct(better / (rows.length - 1))} of these matches` : ''}`),
    fact('Map', r.map ?? '–'), fact('Tank', r.tank_name), fact('Build', r.build ? r.build.label : 'Not in the replay', r.build ? el('small', {}, buildText(r.build)) : null),
    fact('A minute', num(r.per_minute)), fact('Lasted', `${clock(r.died_at ?? r.duration_s)} of ${clock(r.duration_s)}`), fact('Kills · assist', `${r.kills ?? '–'} · ${num(r.assist)}`), fact('Blocked · taken', `${num(r.blocked)} · ${num(r.damage_taken)}`),
    r.targets?.length ? [el('div', { class: 'eyebrow sub' }, 'Who took it'), hbars(r.targets.slice(0, 6).map(t => ({ label: t.tank ?? 'Unknown', value: t.amount, cls: 'enemy', text: `${num(t.amount)} · ${share(t.amount, r.damage)}` })))] : null,
    r.detail ? el('button', { class: 'act main small', type: 'button', onclick: () => show('match', r.match_id) }, 'Open the replay') : note('No replay for this match.'));
}

const GROUPS = [['maps', 'Map'], ['tanks', 'Tank'], ['builds', 'Build']];
function groupCard(data) {
  const body = el('div', {}), actions = el('div', {});
  const paint = () => {
    const list = [...data[sel.by]].sort((a, b) => few(a.games) - few(b.games) || b.damage - a.damage), top = list.slice(0, 12);
    actions.replaceChildren(segmented('Compare by', GROUPS, sel.by, v => { sel.by = v; paint(); }, { small: true }));
    body.replaceChildren(hbars(top.map(x => ({ label: sel.by === 'builds' ? `${x.tank} · ${x.name}` : x.name, value: x.damage, cls: few(x.games) ? 'dim' : 'me', text: `${num(x.damage)} · n=${x.games}`,
      tip: [x.name, `${num(x.damage)} a match over ${games(x.games)}`, `${num(x.per_minute)} a minute · best ${num(x.best)}`, ...(few(x.games) ? ['Few games: a hint, not a pattern'] : [])] }))),
    tableView([{ head: 'Name', cell: x => x.name }, { head: 'Games', num: true, cell: x => x.games }, { head: 'Average', num: true, cell: x => num(x.damage) }, { head: 'A minute', num: true, cell: x => num(x.per_minute) }, { head: 'Best', num: true, cell: x => num(x.best) }], list, `All ${list.length} as a table`));
  };
  paint();
  return card({ eyebrow: 'Compare', title: 'Where you do the most', actions, summary: 'Average damage a match. Grey bars have fewer than 5 games and come last.' }, body);
}

// Read out of the replays: which hits were yours, from how far, when, and on what.
function sourceCard(s) {
  if (!s?.total) return card({ eyebrow: 'From your replays', title: 'What your damage is made of' }, empty('No replay here has your damage in detail.', 'It is read from matches you recorded, on the newer game versions.'));
  const rows = (list, label, cls) => hbars(list.map(x => ({ label: label(x), value: x.damage, cls, text: `${share(x.damage, s.total)}`, tip: [label(x), `${num(x.damage)} damage, ${share(x.damage, s.total)} of the total`, ...(x.hits ? [`${plural(x.hits, 'hit')} over ${games(x.games)}`] : [])] })));
  return card({ eyebrow: `From ${plural(s.replays ?? s.matches, 'replay')}`, title: 'What your damage is made of',
    summary: `${num(s.total)} damage read hit by hit. ${share(s.exact, s.total)} of it is certain to be yours, because the replay's running totals add up to it.${s.rams?.hits ? ` Ramming did ${num(s.rams.damage)} of it in ${plural(s.rams.hits, 'hit')}.` : ''}` },
  el('div', { class: 'eyebrow sub' }, 'How far away'), rows(s.by_range, x => x.label, 'me'),
  el('div', { class: 'eyebrow sub' }, 'When in the match'), rows(s.by_minute, x => `Minute ${x.minute + 1}`, 'me'),
  el('div', { class: 'eyebrow sub' }, 'Tanks you hurt most'), rows(s.by_tank.slice(0, 8), x => x.tank ?? 'Unknown', 'enemy'),
  s.unplaced ? note(`Another ${num(s.unplaced)} damage is in the replay's totals but couldn't be tied to a single hit, so it isn't in these bars.`) : null);
}
