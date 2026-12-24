// Every match, newest first, with its own filters (the overview's filters don't apply here).
import { el, get, dropTank, state, show, nav, num, day, date, clock, games, plural, table } from '../core.js';
import { card, segmented, picker, empty, resultChip, tag } from '../ui.js';
import { cellBar } from '../charts.js';
import { guestCard, openButton } from '../guest.js';
import { isNew, welcome } from '../welcome.js';

const GAP = 45 * 60 * 1000;  // a longer break than this starts a new session
const at = g => g.started_at ? new Date(g.started_at).getTime() : null;

// Which build each match was played with: saved builds first, then unsaved replay loadouts.
async function buildNames() {
  const [mine, replay] = await Promise.all([get('/api/my-builds').catch(() => null), get('/api/replay-builds').catch(() => null)]);
  const names = new Map();
  for (const x of replay ?? []) for (const id of x.match_ids ?? []) names.set(id, { name: dropTank(x.label, x.tank_name) || [x.keystone?.name ?? 'No keystone', ...(x.components ?? []).map(c => c.name)].join(' + '), saved: false });
  for (const x of mine ?? []) for (const id of x.match_ids ?? []) names.set(id, { name: x.name || x.detail?.name || 'Unnamed build', saved: true });
  return names;
}

// Sessions: matches with less than 45 minutes between one ending and the next starting.
function sessions(list) {
  const order = list.filter(g => at(g) != null).sort((a, b) => at(a) - at(b)), of = new Map(), all = [];
  let current = null, end = -Infinity;
  for (const g of order) {
    if (!current || at(g) - end > GAP) { current = { games: [], wins: 0, losses: 0, unknown: 0 }; all.push(current); }
    current.games.push(g); g.won === true ? current.wins++ : g.won === false ? current.losses++ : current.unknown++;
    end = Math.max(end, at(g) + (g.duration_s ?? 0) * 1000); of.set(g, current);
  }
  all.forEach((x, i) => { x.number = i + 1; });
  return of;
}

export default async function matches() {
  const d = state.data, f = state.list, again = () => show('matches');
  const builds = await buildNames(), sessionOf = sessions(d.games);
  // Search by teammate only when the overview's match rows carry teammate names.
  const searchable = d.games.some(g => Array.isArray(g.teammates));
  const needle = searchable ? (f.mate ?? '').trim().toLowerCase() : '';
  const set = key => value => { f[key] = value; again(); };
  const kept = d.games.filter(g => (f.result === 'all' || (f.result === 'win' ? g.won === true : f.result === 'loss' ? g.won === false : g.won == null))
    && (!f.map || g.map === f.map) && (!f.tank || g.tank === f.tank)
    && (!needle || (g.teammates ?? []).some(n => String(n).toLowerCase().includes(needle))));
  const counts = { win: 0, loss: 0, none: 0 }; d.games.forEach(g => counts[g.won === true ? 'win' : g.won === false ? 'loss' : 'none']++);
  const top = Math.max(1, ...kept.map(g => g.damage ?? 0)), replays = kept.filter(g => g.detail).length;
  const tankName = Object.fromEntries(d.played_tanks);
  const tags = [f.map && tag(f.map, () => set('map')('')), f.tank && tag(tankName[f.tank] ?? f.tank, () => set('tank')('')), needle && tag(`With “${f.mate.trim()}”`, () => set('mate')(''))].filter(Boolean);
  let typing, leave = () => {};
  const others = await guestCard(f => { leave = f; });
  nav.cleanup = () => { clearTimeout(typing); leave(); };
  const search = searchable ? el('input', { type: 'search', class: 'search', placeholder: 'Teammate name', 'aria-label': 'Show matches with this teammate', value: f.mate ?? '',
    oninput: e => { clearTimeout(typing); const v = e.target.value; typing = setTimeout(async () => { f.mate = v; await show('matches'); const box = document.querySelector('input.search'); if (box) { box.focus(); box.setSelectionRange(v.length, v.length); } }, 300); } }) : null;
  const bar = el('div', { class: 'tools filterbar' },
    segmented('Result', [['all', `All ${d.games.length}`], ['win', `Wins ${counts.win}`], ['loss', `Losses ${counts.loss}`], ['none', `No result ${counts.none}`]], f.result, set('result'), { small: true }),
    picker('Map', [{ key: '', name: 'All maps' }, ...d.played_maps.map(m => ({ key: m, name: m }))], f.map, set('map')),
    picker('Tank', [{ key: '', name: 'All tanks' }, ...d.played_tanks.map(([key, name]) => ({ key, name }))], f.tank, set('tank')), search,
    el('span', { class: 'count' }, `${kept.length} shown`), openButton(), tags.length ? el('span', { class: 'tags' }, tags) : null);
  const cls = g => g.won === true ? 'win' : g.won === false ? 'loss' : 'dim';
  const first = isNew(d) ? welcome(await get('/api/health').catch(() => null)) : null;
  return [first, d.games.length ? bar : null, others, d.games.length || !first ? card({ eyebrow: 'Replays', title: 'Your matches',
    summary: `${replays ? 'Click a match to watch it. ' : ''}${plural(replays, 'match', 'matches')} here ${replays === 1 ? 'has' : 'have'} a replay. The rest come from Tyr's log, which only knows the map, your tank and wins.` },
  kept.length ? el('div', { class: 'matches-list' }, table([
    { head: 'Replay', cls: 'watch-cell', cell: r => r.detail ? el('span', { class: 'act main small watch' }, '▶ Watch') : el('span', { class: 'src log', title: 'Tyr saved no replay of this match' }, 'No replay') },
    { head: 'Played', cell: r => el('span', { class: 'when', title: day(r.started_at) }, r.started_at ? new Date(r.started_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '–') }, { head: 'Result', cell: r => resultChip(r.won, r.left) },
    { head: 'Map', cell: r => r.map ?? 'Unknown' }, { head: 'Tank', cell: r => r.tank_name ?? '–' },
    { head: 'Build', cls: 'build-cell', cell: r => { const b = builds.get(r.match_id); return b ? el('span', { class: 'build-tag' + (b.saved ? '' : ' unsaved'), title: b.saved ? b.name : `${b.name} (not saved)` }, b.name) : '–'; } },
    { head: 'Length', num: true, cell: r => clock(r.duration_s) },
    { head: 'Damage', cls: 'wide', cell: r => r.damage == null ? '–' : cellBar(r.damage, top, num(r.damage), cls(r)) },
    { head: 'Taken', num: true, cell: r => num(r.damage_taken) },
    { head: 'Kills', num: true, cell: r => num(r.kills) }, { head: 'Blocked', num: true, cell: r => num(r.blocked) }, { head: 'Assist', num: true, cell: r => num(r.assist) },
    { head: 'Died', num: true, cell: r => !r.detail ? '–' : r.died_at == null ? 'Survived' : clock(r.died_at) }],
  kept, { open: r => show('match', r.match_id), can: r => r.detail, before: (r, i) => sessionHead(sessionOf.get(r), sessionOf.get(kept[i - 1])) })) : empty(d.games.length ? 'No matches fit these filters.' : 'No finished matches yet.', d.games.length ? 'Change the filters above.' : `Play a match and it appears here. ${games(0)} so far.`)) : null];
}

// "Dec 11", or "Dec 11–12" when a session runs past midnight ("Dec 31 – Jan 1" across months).
function dayRange(start, end) {
  if (start.toDateString() === end.toDateString()) return date(start);
  if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) return `${date(start)}–${end.getDate()}`;
  return `${date(start)} – ${date(end)}`;
}

// A header row where a new session starts: when, how many games, and its record.
function sessionHead(x, previous) {
  if (!x || x === previous) return null;
  const first = x.games[0], last = x.games.at(-1), w = x.wins, l = x.losses, u = x.unknown;
  const start = new Date(first.started_at), end = new Date(at(last) + (last.duration_s ?? 0) * 1000);
  const time = t => t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return el('span', { class: 'session-head' }, el('b', {}, `Session · ${dayRange(start, end)}`),
    el('small', {}, `${time(start)} – ${time(end)} · ${games(x.games.length)}`),
    el('span', { class: 'session-record' }, el('b', { class: 'w' }, `${w}W`), ' – ', el('b', { class: 'l' }, `${l}L`), u ? el('small', {}, ` · ${u} no result`) : null));
}
