// Every match, newest first, with its own filters (the overview's filters don't apply here).
import { el, state, show, num, day, clock, games, plural, table } from '../core.js';
import { card, segmented, picker, empty, resultChip, tag } from '../ui.js';
import { cellBar } from '../charts.js';

export default function matches() {
  const d = state.data, f = state.list, again = () => show('matches');
  const set = key => value => { f[key] = value; again(); };
  const kept = d.games.filter(g => (f.result === 'all' || (f.result === 'win' ? g.won === true : f.result === 'loss' ? g.won === false : g.won == null))
    && (!f.map || g.map === f.map) && (!f.tank || g.tank === f.tank));
  const counts = { win: 0, loss: 0, none: 0 }; d.games.forEach(g => counts[g.won === true ? 'win' : g.won === false ? 'loss' : 'none']++);
  const top = Math.max(1, ...kept.map(g => g.damage ?? 0)), replays = kept.filter(g => g.detail).length;
  const tankName = Object.fromEntries(d.played_tanks);
  const tags = [f.map && tag(f.map, () => set('map')('')), f.tank && tag(tankName[f.tank] ?? f.tank, () => set('tank')(''))].filter(Boolean);
  const bar = el('div', { class: 'tools filterbar' },
    segmented('Result', [['all', `All ${d.games.length}`], ['win', `Wins ${counts.win}`], ['loss', `Losses ${counts.loss}`], ['none', `No result ${counts.none}`]], f.result, set('result'), { small: true }),
    picker('Map', [{ key: '', name: 'All maps' }, ...d.played_maps.map(m => ({ key: m, name: m }))], f.map, set('map')),
    picker('Tank', [{ key: '', name: 'All tanks' }, ...d.played_tanks.map(([key, name]) => ({ key, name }))], f.tank, set('tank')),
    el('span', { class: 'count' }, `${kept.length} shown`), tags.length ? el('span', { class: 'tags' }, tags) : null);
  const cls = g => g.won === true ? 'win' : g.won === false ? 'loss' : 'dim';
  return [bar, card({ eyebrow: 'History', title: 'Matches',
    summary: `${plural(replays, 'match', 'matches')} here have a replay and open to show health, movement and fights. The rest come from Tyr's log, which only knows the map, your tank and wins.` },
  kept.length ? table([
    { head: 'Played', cell: r => el('span', { class: 'when' }, day(r.started_at)) }, { head: 'Result', cell: r => resultChip(r.won, r.left) },
    { head: 'Map', cell: r => r.map ?? 'Unknown' }, { head: 'Tank', cell: r => r.tank_name ?? '–' }, { head: 'Length', num: true, cell: r => clock(r.duration_s) },
    { head: 'Damage', cls: 'wide', cell: r => r.damage == null ? '–' : cellBar(r.damage, top, num(r.damage), cls(r)) },
    { head: 'Taken', num: true, cell: r => num(r.damage_taken) },
    { head: 'Kills', num: true, cell: r => num(r.kills) }, { head: 'Blocked', num: true, cell: r => num(r.blocked) }, { head: 'Assist', num: true, cell: r => num(r.assist) },
    { head: 'Died', num: true, cell: r => !r.detail ? '–' : r.died_at == null ? 'Survived' : clock(r.died_at) },
    { head: 'Source', cell: r => el('span', { class: 'src ' + (r.detail ? 'replay' : 'log') }, r.detail ? 'Replay' : 'Log') }],
  kept, { open: r => show('match', r.match_id), can: r => r.detail }) : empty(d.games.length ? 'No matches fit these filters.' : 'No finished matches yet.', d.games.length ? 'Change the filters above.' : `Play a match and it appears here. ${games(0)} so far.`))];
}
