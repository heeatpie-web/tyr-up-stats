// Community data: tank win rates and popular builds from TyrStats, map sides, patch notes.
import { el, get, post, state, show, doing, toast, copy, picture, getCatalog, num, one, pct, date, ago, games, plural, table, rateText, honest, tipOn } from '../core.js';
import { card, picker, empty, note, tile, segmented } from '../ui.js';
import { centerBars, legend, tableView } from '../charts.js';

const view = { map: '', tank: '', sort: 'rate', version: '', by: 'damage', against: 'all', compare: false };

export default async function meta() {
  const [c, catalog, mine, versus] = await Promise.all([get('/api/community').catch(() => null), getCatalog(), get('/api/meta-local', { version: view.version }).catch(() => null),
    get('/api/community-baselines').catch(() => null)]);
  state.community = c;
  // Everyone's numbers come first and yours follow; the toggle puts yours next to theirs at the top.
  const lens = versus?.on ? segmented('Show', [['everyone', 'Everyone'], ['versus', 'You vs everyone', 'Your averages next to the community\'s, tank by tank']], view.compare ? 'versus' : 'everyone', v => { view.compare = v === 'versus'; show('meta'); }, { small: true }) : null;
  if (!lens) view.compare = false;
  const local = [view.compare ? null : versusCard(versus), ...localSection(mine)].filter(Boolean);
  const credit = el('p', { class: 'credit' }, 'Data: TyrStats (community uploads)', c?.fetched_at?.tyrstats ? ` · fetched ${ago(c.fetched_at.tyrstats)}` : '');
  const turnOn = el('button', { class: 'act main', type: 'button', onclick: doing(async () => { await post('/api/settings', { community: true }); state.community = null; toast('Community data is on. It is fetched in the background, so give it a few minutes.'); await show('meta'); }) }, 'Fetch community data');
  const chip = playersChip(c);
  if (!c) return [...local, card({ eyebrow: 'Meta', title: 'Community data couldn\'t load' },
    empty('The backend didn\'t answer for community data.', 'Try again in a moment, or check Settings if it keeps failing.'))];
  if (!c.on) return [chip, card({ eyebrow: 'Meta', title: 'Community data is off' },
    empty('Turn it on to see tank win rates and popular builds from TyrStats, Steam patch notes and players online.', 'Only public pages are read; nothing about you is sent.'), el('div', { class: 'tools', style: 'margin-top:16px' }, turnOn)), ...local];
  const fetched = c.fetched_at?.tyrstats || c.fetched_at?.news || c.fetched_at?.players;
  if (!fetched) return [chip, card({ eyebrow: 'Meta', title: 'Community data' },
    empty('Not fetched yet.', c.errors?.length ? `Last try: ${c.errors[0]}` : 'The app fetches it in the background, a few minutes after starting and then every few hours. Check back soon.'), credit), ...local];

  const tankName = key => catalog.tanks[key]?.name ?? key;
  const maps = Object.keys(c.tanks?.by_map ?? {}).sort();
  const upd = c.current_update, UPD = '@update';
  if (view.map && !maps.includes(view.map) && !(view.map === UPD && upd)) view.map = '';
  const onUpd = view.map === UPD;
  const rows = (onUpd ? upd.tanks : view.map ? c.tanks.by_map[view.map] : c.tanks.overall) ?? [];
  const sorted = [...rows].filter(r => r.win_rate != null).sort((a, b) => view.sort === 'rate' ? b.win_rate - a.win_rate : b.games - a.games);
  const buildTanks = [...new Set(c.builds.map(b => b.tank))];
  if (view.tank && !buildTanks.includes(view.tank)) view.tank = '';
  // Opens on the tank you play most that has popular builds.
  const yours = [...(state.data?.tanks ?? [])].sort((a, b) => (b.games ?? 0) - (a.games ?? 0)).map(t => t.key).find(k => buildTanks.includes(k));
  view.tank ||= yours ?? buildTanks[0] ?? '';
  const ofTank = c.builds.filter(b => b.tank === view.tank).sort((a, b) => a.rank - b.rank);
  const again = () => show('meta');
  const known = (kind, key) => catalog[kind]?.[key] ?? { name: key };

  // TyrStats doesn't say which game update its numbers are from, so its cards say so.
  const tyrBadge = el('span', { class: 'update-badge other', title: 'TyrStats shows recent uploads without saying which game update they come from, so the update filter above can\'t apply to them.' },
    'TyrStats · update not stated', c.fetched_at?.tyrstats ? ` · fetched ${ago(c.fetched_at.tyrstats)}` : '');
  const rateBadge = onUpd ? el('span', { class: 'update-badge current', title: `Only uploads from TyrStats' newest update filter, ${upd.tag}. ${c.modes ?? ''}` }, `TyrStats · update ${upd.label}`, upd.fetched_at ? ` · fetched ${ago(upd.fetched_at)}` : '') : tyrBadge;
  return [
    chip,
    el('div', { class: 'grid' },
      view.compare ? versusCard(versus, lens) : card({ eyebrow: 'Tank win rates · everyone', title: onUpd ? `Tanks on update ${upd.label}` : view.map ? `Tanks on ${view.map}` : 'Tanks across all maps', cls: 'span-2',
        summary: [rateBadge, ' Matches other players uploaded to TyrStats. Bars grow from an even 50%; n is games behind each rate, and under 50 is drawn faint.', onUpd ? ' A new update has few uploads at first, so expect faint bars.' : ''],
        actions: [lens, picker('Map', [{ key: '', name: 'All maps' }, ...(upd ? [{ key: UPD, name: `All maps · update ${upd.label}` }] : []), ...maps.map(m => ({ key: m, name: m }))], view.map, v => { view.map = v; again(); }),
          segmented('Sort by', [['rate', 'Win rate'], ['games', 'Games']], view.sort, v => { view.sort = v; again(); }, { small: true })] },
      sorted.length ? [legend([['win', 'Wins more than half'], ['loss', 'Wins less than half'], ['ink', '50%', 'line']]), centerBars(sorted.map(r => ({ label: r.name ?? tankName(r.tank), value: r.win_rate, text: pct(r.win_rate), n: r.games, few: r.games < 50,
        tip: [r.name ?? tankName(r.tank), `${pct(r.win_rate)} won over ${games(r.games)}`, `${pointsFrom50(r.win_rate)} from an even 50%`, `${num(r.avg_damage)} damage on average (median ${num(r.median_damage)})`, `${num(r.avg_blocked)} blocked, ${num(r.avg_assist)} assist, ${r.avg_kills?.toFixed?.(1) ?? '–'} kills`, ...(r.games < 50 ? ['Under 50 games, so this rate is jumpy'] : [])] })))]
        : empty(onUpd ? 'No tank win rates for this update yet.' : view.map ? 'No tank win rates for this map yet.' : 'TyrStats win rates aren\'t fetched yet.', c.errors?.length ? `Last try: ${c.errors[0]}` : 'They arrive in the background with the next fetch.'),
      tableView([{ head: 'Tank', cell: r => r.name ?? tankName(r.tank) }, { head: 'Games', num: true, cell: r => num(r.games) }, { head: 'Win rate', num: true, cell: r => pct(r.win_rate) },
        { head: 'Damage', num: true, cell: r => num(r.avg_damage) }, { head: 'Blocked', num: true, cell: r => num(r.avg_blocked) }, { head: 'Assist', num: true, cell: r => num(r.avg_assist) }, { head: 'Picked', num: true, cell: r => pct(r.pick_share) }], sorted), credit),
      card({ eyebrow: 'Builds · everyone', title: 'Popular builds', cls: 'span-2', summary: [tyrBadge.cloneNode(true), ' What other players run most on each tank. Share is of that tank\'s players.'],
        actions: buildTanks.length ? picker('Tank', buildTanks.map(t => ({ key: t, name: tankName(t) })), view.tank, v => { view.tank = v; again(); }) : null },
      ofTank.length ? el('div', { class: 'meta-builds' }, ofTank.map(b => el('div', { class: 'meta-build' },
        el('div', { class: 'mb-rank' }, `#${b.rank}`),
        el('div', { class: 'mb-main' }, el('div', { class: 'chips' }, b.components.map(k => { const x = known('components', k); return el('span', { class: 'chip', title: x.text }, picture('components', x.id, x.name), x.name); }),
          b.ammo.map(k => { const x = known('ammo', k); return el('span', { class: 'chip', title: x.text }, picture('ammo', x.id, x.name), x.name); })),
        b.talents?.length ? el('small', {}, b.talents.slice(0, 6).map(t => `${catalog.talents[t.key]?.name ?? t.key} ${t.points}`).join(' · ')) : null),
        el('div', { class: 'mb-share' }, el('b', {}, pct(b.share)), el('small', {}, `${plural(b.players, 'player')} of ${num(b.tank_players)}`), el('span', { class: 'meter' }, el('i', { style: `width:${(b.share ?? 0) * 100}%` }))),
        b.code ? el('button', { class: 'act', type: 'button', onclick: () => copy(b.code) }, 'Copy code') : el('span', { class: 'note' }, 'No code')))) : empty('No popular builds fetched yet.', c.errors?.length ? `Last try: ${c.errors[0]}` : null), credit),
      c.sides?.length ? card({ eyebrow: 'Maps', title: 'Side balance', summary: [tyrBadge.cloneNode(true), ' How often the upper and lower spawn win on each map, from TyrStats uploads. n is games with a known winner on that side; maps under 50 games are drawn faint.'] },
        el('div', { class: 'sides' }, c.sides.map(sideRow)), legend([['ally', 'Upper side'], ['enemy', 'Lower side']]), credit) : null,
      card({ eyebrow: 'News', title: 'Patch notes', cls: c.sides?.length ? null : 'span-2', summary: c.fetched_at?.news ? `From Steam, fetched ${ago(c.fetched_at.news)}.` : null },
        c.news?.length ? el('div', { class: 'news' }, c.news.slice(0, 6).map((n, i) => el('details', { class: 'news-item' },
          el('summary', {}, el('b', {}, n.title), el('small', {}, date(n.date * 1000))),
          el('div', { class: 'news-body' }, n.paragraphs.map(p => p.startsWith('• ') ? el('p', { class: 'bullet' }, p.slice(2)) : el('p', {}, p)))))) : empty('No patch notes fetched yet.'))),
    ...local,
    c.warnings?.length ? note(c.warnings.join(' ')) : null];
}

// "1,234 playing now on Steam" with the fetch time, from Steam's public player count (via community.py).
// With community data off nothing is fetched, so a short note replaces it. A count older than
// 90 minutes (the app refreshes it every 20) is shown as "last seen" rather than "now".
const STALE_MS = 90 * 60 * 1000;
function playersChip(c) {
  if (!c) return null;
  if (!c.on) return el('p', { class: 'note players-note' }, 'The Steam player count is hidden while community data is off.');
  const at = c.fetched_at?.players, count = c.players;
  if (count == null) return el('div', { class: 'players-chip none', role: 'status' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('b', {}, 'Steam player count'),
    el('small', {}, c.errors?.find(e => e.startsWith('Players:')) ?? 'not fetched yet; it arrives with the next community fetch'));
  const stale = at && Date.now() - new Date(at) > STALE_MS;
  return el('div', { class: 'players-chip' + (stale ? ' stale' : ''), role: 'status', title: 'Steam\'s public count of players in Tyr right now. Refreshed about every 20 minutes while the app runs.' },
    el('span', { class: 'dot', 'aria-hidden': 'true' }), el('b', {}, num(count)), el('span', {}, stale ? ' on Steam, last seen' : ' playing now on Steam'),
    at ? el('small', {}, `fetched ${ago(at)}`) : null);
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

// ---- From your own replays: which update, and damage per tank -------------------------
const METRICS = [['damage', 'Damage dealt'], ['dpm', 'Per minute'], ['blocked', 'Blocked'], ['taken', 'Damage taken']];
const updateDate = u => u?.first_seen ? date(u.first_seen) : null;

function localSection(d) {
  if (!d) return [];
  const again = () => show('meta');
  if (!d.updates.length) return [card({ eyebrow: 'Your matches', title: 'Damage by tank' }, empty('No replays yet.', 'Every player in your replays is counted here once Tyr saves some.'))];
  const current = d.updates[0], chosen = d.updates.find(u => u.version === d.version);
  const options = [{ key: '', name: `Current: ${current.label}` }, ...d.updates.slice(1).filter(u => u.matches).map(u => ({ key: String(u.version), name: u.label })), { key: 'all', name: 'All updates' }];
  const isCurrent = d.version === current.version;
  const badge = el('span', { class: 'update-badge' + (isCurrent ? ' current' : d.version == null ? ' all' : ' old'),
    title: d.version == null ? `Every update in your replays: ${d.updates.map(u => u.label).join(', ')}` : `Game version ${d.version}, first seen in your replays ${updateDate(chosen) ?? '?'}${chosen?.last_seen ? `, last ${date(chosen.last_seen)}` : ''}` },
    d.version == null ? 'All updates' : chosen.label, isCurrent ? el('b', {}, 'current') : d.version != null ? el('b', {}, 'older') : null);
  const bar = el('div', { class: 'tools filterbar update-bar' },
    el('span', { class: 'eyebrow' }, 'Game update'),
    picker('Game update', options, view.version, v => { view.version = v; again(); }),
    badge,
    el('span', { class: 'count' }, `${plural(d.matches, 'match', 'matches')} · ${d.scored_matches} with a scoreboard`),
    !isCurrent ? el('button', { class: 'link', type: 'button', onclick: () => { view.version = ''; again(); } }, 'Back to current') : null);

  const rows = d.tanks.filter(r => r.n > 0), by = view.by;
  const sorted = [...rows].sort((a, b) => (b[by] ?? -1) - (a[by] ?? -1));
  const max = Object.fromEntries(METRICS.map(([k]) => [k, Math.max(1, ...rows.map(r => r[k] ?? 0))]));
  const barCell = (k, cls) => r => r[k] == null ? '–' : el('span', { class: 'mbar' + (k === by ? ' on' : '') }, el('span', {}, num(r[k])), el('i', { class: cls, style: `width:${Math.max(2, r[k] / max[k] * 100)}%` }));
  const tip = r => [r.name, `${games(r.games)} by players in your matches; ${r.n} with a scoreboard`, `Damage ${num(r.damage)} (median ${num(r.median_damage)}), ${num(r.dpm)} a minute`,
    `Blocked ${num(r.blocked)}, taken ${num(r.taken)}, assist ${num(r.assist)}, ${one(r.kills)} kills`, `Win rate ${rateText(r)}${r.unknown ? ` (${r.unknown} without a winner)` : ''}`, ...(r.few ? [`Under ${d.min_games} games: a hint, not a pattern`] : [])];
  const cols = [
    { head: 'Tank', cell: r => el('span', { class: 'tank-cell', tabindex: 0, ...tipOn(tip(r)) }, el('b', {}, r.name)) },
    { head: 'Damage dealt', cls: 'mcol', cell: barCell('damage', 'f-ally') },
    { head: 'Per minute', cls: 'mcol', cell: barCell('dpm', 'f-ally') },
    { head: 'Blocked', cls: 'mcol', cell: barCell('blocked', 'f-me') },
    { head: 'Damage taken', cls: 'mcol', cell: barCell('taken', 'f-enemy') },
    { head: 'Assist', num: true, cell: r => num(r.assist) },
    { head: 'Kills', num: true, cell: r => one(r.kills) },
    { head: 'Win rate', num: true, cell: r => el('span', { title: r.unknown ? 'A range: some of these matches have no known winner' : null }, rateText(r)) },
    { head: 'n', num: true, cell: r => el('span', { class: r.few ? 'few' : null, title: r.few ? `Under ${d.min_games} games: a hint, not a pattern` : null }, r.few ? `${num(r.n)}*` : num(r.n)) },
  ];
  const fewCount = rows.filter(r => r.few).length;
  return [bar, card({ eyebrow: 'Your matches · every player', title: 'Damage by tank', cls: 'span-2',
    summary: `Averages per match for every player in your replays${d.version == null ? '' : ' on this update'}, you included. n is games with the end-of-match scoreboard (a replay that stops early is left out); per minute uses the replay's length.${fewCount ? ` ${fewCount} of ${rows.length} tanks have under ${d.min_games} games, so they're faint and marked *: hints, not patterns.` : ''} Hover a tank for its median and win-rate detail.`,
    actions: segmented('Sort by', METRICS, by, v => { view.by = v; again(); }, { small: true }) },
  rows.length ? table(cols, sorted, { dense: true, rowClass: r => r.few ? 'is-few' : null }) : empty('No scoreboards on this update yet.', 'Pick another update above.'))];
}

// ---- You vs the community: your own replays next to TyrStats totals, per tank ----------
// TyrStats rows have no match length, so this compares per-match numbers, not per minute.
const VERSUS = [['damage', 'Damage'], ['blocked', 'Blocked'], ['assist', 'Assist'], ['kills', 'Kills']];
const signed = p => `${p > 0 ? '+' : p < 0 ? '−' : '±'}${Math.abs(p)}%`;

function versusCard(b, lens = null) {
  if (!b || !b.on) return null;
  const again = () => show('meta');
  const update = b.update;
  if (!update) view.against = 'all';
  const onUpdate = view.against === 'update';
  const [youKey, themKey, deltaKey] = onUpdate ? ['you_update', 'community_update', 'delta_update'] : ['you', 'community', 'delta'];
  const played = b.tanks.filter(r => r[youKey]?.games);
  const rows = played.filter(r => r[themKey]), missing = played.filter(r => !r[themKey]).map(r => r.name);
  const them = onUpdate
    ? el('span', { class: 'update-badge current', title: `TyrStats' newest update filter (${update.tag}). ${b.modes}.` }, `TyrStats community · update ${update.label}`, update.fetched_at ? ` · fetched ${ago(update.fetched_at)}` : '')
    : el('span', { class: 'update-badge other', title: `TyrStats mixes every game update here and doesn't say which. ${b.modes}.` }, 'TyrStats community · update not stated', b.fetched_at ? ` · fetched ${ago(b.fetched_at)}` : '');
  const you = el('span', { class: 'update-badge' }, onUpdate ? `Your replays · ${update.label} only` : 'Your replays · all updates');
  const fmt = (key, v) => key === 'kills' ? one(v) : num(v);
  const cell = key => r => {
    const mine = r[youKey][key], avg = r[themKey][`avg_${key}`], median = r[themKey][`median_${key}`], d = r[deltaKey]?.[key];
    const p = d?.share == null ? null : Math.round(d.share * 100);
    return el('span', { class: 'vs-cell', ...tipOn([`${r.name} · ${key}`, `Your replays: ${fmt(key, mine)} a match over ${games(r[youKey].n)} with final numbers`,
      `TyrStats community: ${fmt(key, avg)} a match${median != null ? ` (median ${fmt(key, median)})` : ''} over ${games(r[themKey].games)}`,
      ...(p != null ? [`You: ${signed(p)} against the community average`] : [])]) },
    el('b', {}, fmt(key, mine)), el('small', { class: 'note' }, ` vs ${fmt(key, avg)} `), p != null ? el('span', { class: 'delta' + (p > 0 ? ' up' : p < 0 ? ' down' : '') }, signed(p)) : null);
  };
  const cols = [
    { head: 'Tank', cell: r => el('b', {}, r.name) },
    { head: 'Your games', num: true, cell: r => el('span', { class: r[youKey].n < 5 ? 'few' : null, title: `${games(r[youKey].games)} in your replays; ${r[youKey].n} with final numbers (a game you left early is left out of the averages)` }, `${num(r[youKey].n)}${r[youKey].n < 5 ? '*' : ''}`) },
    ...VERSUS.map(([key, head]) => ({ head, cls: 'mcol', cell: cell(key) })),
    { head: 'Win rate', num: true, cell: r => el('span', { title: 'Yours is a range while some results are unknown. TyrStats\' is from uploaded games.' }, rateText(r[youKey]), el('small', { class: 'note' }, ` vs ${pct(r[themKey].win_rate)}`)) },
    { head: 'Picked', num: true, cell: r => el('span', { title: 'Share of all tank picks in TyrStats uploads' }, pct(r[themKey].pick_share)) },
  ];
  const toggle = update ? segmented('Compare with', [['all', 'All updates'], ['update', `Update ${update.label}`, 'Only your games on TyrStats\' newest update, against TyrStats on that update']], view.against, v => { view.against = v; again(); }, { small: true }) : null;
  const body = !b.fetched_at ? empty('TyrStats totals aren\'t fetched yet.', 'They arrive with the next community fetch.')
    : !played.length ? empty(onUpdate ? `None of your replays are on update ${update.label} yet.` : 'No replays of yours yet.', onUpdate ? 'Switch to All updates above.' : 'Your numbers appear once Tyr saves some replays.')
    : rows.length ? table(cols, rows, { dense: true, rowClass: r => r[youKey].n < 5 ? 'is-few' : null })
    : empty('TyrStats has no totals for the tanks you play here.');
  return card({ eyebrow: 'You vs the community', title: 'Your tanks against TyrStats averages', cls: 'span-2',
    summary: [you, ' ', them, ` Your average per match next to the community's for the same tank. TyrStats counts ${b.modes}; it has no match length, so this is per match, not per minute. Under 5 of your games is marked *: a hint, not a pattern.`],
    actions: [lens, toggle] },
  body, missing.length ? note(`No TyrStats totals for ${missing.join(', ')}${onUpdate ? ` on update ${update.label}` : ''}.`) : null,
  el('p', { class: 'credit' }, 'Sources: your replays; TyrStats (community uploads), totals only.'));
}
