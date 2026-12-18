// Community data: tank win rates and popular builds from TyrStats, map sides, patch notes.
import { el, get, post, state, show, doing, toast, copy, picture, getCatalog, num, pct, date, ago, games, plural } from '../core.js';
import { card, picker, empty, note, tile, segmented } from '../ui.js';
import { centerBars, legend, tableView } from '../charts.js';

const view = { map: '', tank: '', sort: 'rate' };

export default async function meta() {
  const [c, catalog] = await Promise.all([get('/api/community').catch(() => null), getCatalog()]);
  state.community = c;
  const credit = el('p', { class: 'credit' }, 'Data: TyrStats (community uploads)', c?.fetched_at?.tyrstats ? ` · fetched ${ago(c.fetched_at.tyrstats)}` : '');
  const turnOn = el('button', { class: 'act main', type: 'button', onclick: doing(async () => { await post('/api/settings', { community: true }); state.community = null; toast('Community data is on. It is fetched in the background, so give it a few minutes.'); await show('meta'); }) }, 'Fetch community data');
  if (!c || !c.on) return [card({ eyebrow: 'Meta', title: 'Community data is off' },
    empty('Turn it on to see tank win rates and popular builds from TyrStats, Steam patch notes and players online.', 'Only public pages are read; nothing about you is sent.'), el('div', { class: 'tools', style: 'margin-top:16px' }, turnOn))];
  const fetched = c.fetched_at?.tyrstats || c.fetched_at?.news || c.fetched_at?.players;
  if (!fetched) return [card({ eyebrow: 'Meta', title: 'Community data' },
    empty('Not fetched yet.', c.errors?.length ? `Last try: ${c.errors[0]}` : 'The app fetches it in the background, a few minutes after starting and then every few hours. Check back soon.'), credit)];

  const tankName = key => catalog.tanks[key]?.name ?? key;
  const maps = Object.keys(c.tanks?.by_map ?? {}).sort();
  if (view.map && !maps.includes(view.map)) view.map = '';
  const rows = (view.map ? c.tanks.by_map[view.map] : c.tanks.overall) ?? [];
  const sorted = [...rows].filter(r => r.win_rate != null).sort((a, b) => view.sort === 'rate' ? b.win_rate - a.win_rate : b.games - a.games);
  const buildTanks = [...new Set(c.builds.map(b => b.tank))];
  if (view.tank && !buildTanks.includes(view.tank)) view.tank = '';
  // Opens on the tank you play most that has popular builds.
  const yours = [...(state.data?.tanks ?? [])].sort((a, b) => (b.games ?? 0) - (a.games ?? 0)).map(t => t.key).find(k => buildTanks.includes(k));
  view.tank ||= yours ?? buildTanks[0] ?? '';
  const ofTank = c.builds.filter(b => b.tank === view.tank).sort((a, b) => a.rank - b.rank);
  const again = () => show('meta');
  const known = (kind, key) => catalog[kind]?.[key] ?? { name: key };

  return [
    el('div', { class: 'grid' },
      el('div', { class: 'tiles three span-2 strip' },
        tile('Players online', c.players == null ? '–' : num(c.players), c.fetched_at?.players ? `from Steam, ${ago(c.fetched_at.players)}` : 'not fetched yet'),
        tile('Tanks rated', String(c.tanks?.overall?.length ?? 0), view.map ? `on ${view.map}` : 'across all maps'),
        tile('Popular builds', String(c.builds.length), c.builds_checked_at ? `checked ${ago(c.builds_checked_at)}` : 'from TyrStats')),
      card({ eyebrow: 'Tank win rates', title: view.map ? `Tanks on ${view.map}` : 'Tanks across all maps', cls: 'span-2',
        summary: 'From matches other players uploaded to TyrStats, not just yours. Bars grow from an even 50%: right wins more, left wins less. n is games behind each rate; under 50 is drawn faint.',
        actions: [picker('Map', [{ key: '', name: 'All maps' }, ...maps.map(m => ({ key: m, name: m }))], view.map, v => { view.map = v; again(); }),
          segmented('Sort by', [['rate', 'Win rate'], ['games', 'Games']], view.sort, v => { view.sort = v; again(); }, { small: true })] },
      sorted.length ? [legend([['win', 'Wins more than half'], ['loss', 'Wins less than half'], ['ink', '50%', 'line']]), centerBars(sorted.map(r => ({ label: r.name ?? tankName(r.tank), value: r.win_rate, text: pct(r.win_rate), n: r.games, few: r.games < 50,
        tip: [r.name ?? tankName(r.tank), `${pct(r.win_rate)} won over ${games(r.games)}`, `${pointsFrom50(r.win_rate)} from an even 50%`, `${num(r.avg_damage)} damage on average (median ${num(r.median_damage)})`, `${num(r.avg_blocked)} blocked, ${num(r.avg_assist)} assist, ${r.avg_kills?.toFixed?.(1) ?? '–'} kills`, ...(r.games < 50 ? ['Under 50 games, so this rate is jumpy'] : [])] })))]
        : empty(view.map ? 'No tank win rates for this map yet.' : 'TyrStats win rates aren\'t fetched yet.', c.errors?.length ? `Last try: ${c.errors[0]}` : 'They arrive in the background with the next fetch.'),
      tableView([{ head: 'Tank', cell: r => r.name ?? tankName(r.tank) }, { head: 'Games', num: true, cell: r => num(r.games) }, { head: 'Win rate', num: true, cell: r => pct(r.win_rate) },
        { head: 'Damage', num: true, cell: r => num(r.avg_damage) }, { head: 'Blocked', num: true, cell: r => num(r.avg_blocked) }, { head: 'Assist', num: true, cell: r => num(r.avg_assist) }], sorted), credit),
      card({ eyebrow: 'Builds', title: 'Popular builds', cls: 'span-2', summary: 'What other players run most on each tank. Share is of that tank\'s players.',
        actions: buildTanks.length ? picker('Tank', buildTanks.map(t => ({ key: t, name: tankName(t) })), view.tank, v => { view.tank = v; again(); }) : null },
      ofTank.length ? el('div', { class: 'meta-builds' }, ofTank.map(b => el('div', { class: 'meta-build' },
        el('div', { class: 'mb-rank' }, `#${b.rank}`),
        el('div', { class: 'mb-main' }, el('div', { class: 'chips' }, b.components.map(k => { const x = known('components', k); return el('span', { class: 'chip', title: x.text }, picture('components', x.id, x.name), x.name); }),
          b.ammo.map(k => { const x = known('ammo', k); return el('span', { class: 'chip', title: x.text }, picture('ammo', x.id, x.name), x.name); })),
        b.talents?.length ? el('small', {}, b.talents.slice(0, 6).map(t => `${catalog.talents[t.key]?.name ?? t.key} ${t.points}`).join(' · ')) : null),
        el('div', { class: 'mb-share' }, el('b', {}, pct(b.share)), el('small', {}, `${plural(b.players, 'player')} of ${num(b.tank_players)}`), el('span', { class: 'meter' }, el('i', { style: `width:${(b.share ?? 0) * 100}%` }))),
        b.code ? el('button', { class: 'act', type: 'button', onclick: () => copy(b.code) }, 'Copy code') : el('span', { class: 'note' }, 'No code')))) : empty('No popular builds fetched yet.', c.errors?.length ? `Last try: ${c.errors[0]}` : null), credit),
      c.sides?.length ? card({ eyebrow: 'Maps', title: 'Side balance', summary: 'How often the upper and lower spawn win on each map, from TyrStats uploads. n is games with a known winner on that side; maps under 50 games are drawn faint.' },
        el('div', { class: 'sides' }, c.sides.map(sideRow)), legend([['ally', 'Upper side'], ['enemy', 'Lower side']]), credit) : null,
      card({ eyebrow: 'News', title: 'Patch notes', cls: c.sides?.length ? null : 'span-2', summary: c.fetched_at?.news ? `From Steam, fetched ${ago(c.fetched_at.news)}.` : null },
        c.news?.length ? el('div', { class: 'news' }, c.news.slice(0, 6).map((n, i) => el('details', { class: 'news-item' },
          el('summary', {}, el('b', {}, n.title), el('small', {}, date(n.date * 1000))),
          el('div', { class: 'news-body' }, n.paragraphs.map(p => p.startsWith('• ') ? el('p', { class: 'bullet' }, p.slice(2)) : el('p', {}, p)))))) : empty('No patch notes fetched yet.'))),
    c.warnings?.length ? note(c.warnings.join(' ')) : null];
}

const pointsFrom50 = v => { const p = Math.round((v - .5) * 100); return p === 0 ? '±0 pts' : `${p > 0 ? '+' : '−'}${Math.abs(p)} pts`; };

// One map's spawn sides: a split bar with n per side, or "no games yet".
function sideRow(s) {
  const up = s.upper_known ?? 0, low = s.lower_known ?? 0;
  if (!up && !low) return el('div', { class: 'side-row empty-side' }, el('span', {}, s.map), el('span', { class: 'none' }, 'No games yet'), el('small', {}, 'n=0'));
  const share = s.upper_rate ?? (s.lower_rate != null ? 1 - s.lower_rate : .5), thin = Math.max(up, low) < 50;
  // Under 50 games the split is jumpy, so it's drawn faint, like the tank chart.
  return el('div', { class: 'side-row' + (thin ? ' is-few' : ''), title: `${s.map}: upper ${pct(s.upper_rate)} over ${games(up)}, lower ${pct(s.lower_rate)} over ${games(low)}${thin ? '\nUnder 50 games, so this split is jumpy' : ''}` },
    el('span', {}, s.map, thin ? el('small', { class: 'few' }, 'few games') : null), el('span', { class: 'split' }, el('i', { class: 'f-ally', style: `width:${share * 100}%` }), el('i', { class: 'f-enemy' })),
    el('small', {}, `${pct(s.upper_rate)} `, el('span', { class: 'n' }, `n=${num(up)}`), ` / ${pct(s.lower_rate)} `, el('span', { class: 'n' }, `n=${num(low)}`)));
}
