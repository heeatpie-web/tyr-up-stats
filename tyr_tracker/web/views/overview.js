// The overview cockpit: headline numbers, form, where you win, and what stands out.
import { el, get, state, show, drill, honest, rateText, shortRate, pct, num, one, date, day, games, plural, points, pointsText, sampleText, few, clock, getCommunity, tipOn, desktop, doing, toast, picture } from '../core.js';
import { card, segmented, picker, empty, tile, tag, note, rateTip, resultChip } from '../ui.js';
import { isNew, welcome } from '../welcome.js';
import { dateTicks, sparkline, lineChart, rangeRows, heatGrid, heatKey, scatter, legend, tableView, rangeDot } from '../charts.js';

const KIND = { tank: 'Tank', map: 'Map', teammate: 'Teammate', enemy: 'Enemy tank' };
const GLYPH = { tank: '◆', map: '▦', teammate: '◎', enemy: '✕' };
const TONE = { good: '▲', info: '●', warn: '!' };

// The importer can hold the database for a moment; one more try usually gets through.
const retry = work => work().catch(() => new Promise(done => setTimeout(done, 600)).then(work)).catch(() => null);

export function filterBar(d, page = 'record') {
  const refilter = (key, value) => { state.filter[key] = value; show(page); };
  const f = state.filter, pair = ([key, name]) => ({ key, name });
  const tankName = Object.fromEntries(d.played_tanks), period = { 1: 'Last 24 hours', 7: 'Last 7 days', 30: 'Last 30 days' };
  const tags = [f.days && tag(period[f.days], () => refilter('days', '')), f.tank && tag(tankName[f.tank] ?? f.tank, () => refilter('tank', '')), f.map && tag(f.map, () => refilter('map', ''))].filter(Boolean);
  return el('div', { class: 'tools filterbar' },
    segmented('Period', [['', 'All time'], ['1', '24 h'], ['7', '7 days'], ['30', '30 days']], f.days, v => refilter('days', v), { small: true }),
    picker('Tank', [['', 'All tanks'], ...d.played_tanks].map(pair), f.tank, v => refilter('tank', v)),
    picker('Map', [['', 'All maps'], ...d.played_maps.map(m => [m, m])].map(pair), f.map, v => refilter('map', v)),
    el('span', { class: 'count' }, `${d.total.games} of ${games(d.every)}`),
    tags.length ? el('span', { class: 'tags' }, tags, tags.length > 1 ? el('button', { class: 'link', type: 'button', onclick: () => { state.filter = { days: '', tank: '', map: '' }; show(page); } }, 'Clear all') : null) : null);
}

// Only a warning while your newest match has no replay; once replays save again the
// gap is history, and Settings > Importing mentions it quietly (replayNote).
export function replayWarning(h) {
  if (!h) return null;
  const broken = 'latest_has_replay' in h ? h.latest_has_replay === false : h.recent_without_replay >= 3;
  if (!broken) return null;
  return el('div', { class: 'banner warn', role: 'note' }, el('b', {}, 'Replays are missing'),
    el('span', {}, `Your newest match left no replay${h.recent_without_replay ? ` (${h.recent_without_replay} of your last ${h.recent})` : ''}. Check Tyr's replay setting (Settings → Replays) is on; without replays the app can't see damage, positions or teammates.`));
}
export function replayNote(h) {
  if (!h?.latest_has_replay || !h.missing_days?.length) return null;
  const days = h.missing_days.map(x => date(x + 'T12:00')).join(', ');
  return note(`${h.recent_without_replay ? `${plural(h.recent_without_replay, 'recent match', 'recent matches')} on ${days}` : `Matches on ${days}`} left no replay; replays are saving again since ${h.newest_replay ? date(h.newest_replay) : 'then'}.`);
}

// A one-time nudge: matches are only imported while the app runs. Acts only on a click.
const NUDGE = 'tyr-nudge-startup';
async function startupNudge() {
  if (!desktop || localStorage.getItem(NUDGE)) return null;
  const app = await desktop.get().catch(() => null);
  if (!app || app.startWithWindows) return null;
  const box = el('div', { class: 'banner nudge', role: 'note' });
  const done = text => { localStorage.setItem(NUDGE, '1'); box.remove(); if (text) toast(text); };
  box.append(el('b', {}, 'Tip'),
    el('span', {}, 'Matches are only imported while the app runs. Start it with Windows (hidden in the tray) and every match gets its chime and HUD read.'),
    el('span', { class: 'banner-actions' },
      el('button', { class: 'act main small', type: 'button', onclick: doing(async () => { await desktop.set({ startWithWindows: true }); done('The app now starts with Windows. Change it in Settings → App.'); }) }, 'Start with Windows'),
      el('button', { class: 'act ghost small', type: 'button', onclick: () => done() }, 'No thanks')));
  return box;
}

// Makes a tile open something, by click or keyboard.
const opens = (node, open, label) => {
  node.classList.add('clickable'); node.tabIndex = 0; node.setAttribute('role', 'button'); node.title = label;
  node.addEventListener('click', open); node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  return node;
};
const PERIOD = { 1: 'last 24 hours', 7: 'last 7 days', 30: 'last 30 days' };

// Layout, top to bottom: one answer (your win rate, as a range while results are unknown),
// four supporting numbers, what stands out, then the cards to act on. Every number opens
// the matches, a drill-down, or a filter it came from.
export default async function overview() {
  const d = state.data, t = d.total;
  const [c, community, progress, health, nudge] = await Promise.all([
    retry(() => get('/api/cockpit', state.filter)), getCommunity(), get('/api/progress').catch(() => null), get('/api/health').catch(() => null),
    startupNudge().catch(() => null)]);
  const bar = filterBar(d);
  if (isNew(d) && !d.every) return [welcome(health)];
  if (!t.games) return [isNew(d) ? welcome(health) : null, bar, nudge, replayWarning(health), card({ eyebrow: 'Overview', title: d.every ? 'No matches fit these filters' : 'No matches yet' },
    empty(d.every ? 'Nothing matches this period, tank and map.' : 'Play a match with this app open and it appears here.', d.every ? 'Remove a filter above to see more.' : 'Replays and Tyr\'s log are read in the background.'))].filter(Boolean);
  const base = honest(t).mid, detailed = new Set(d.games.filter(g => g.detail).map(g => g.match_id));
  const openMatch = r => detailed.has(r.match_id) ? show('match', r.match_id) : null;
  const kpi = key => c?.kpis.find(k => k.key === key);
  const f = state.filter, tankName = k => d.all_tanks.find(x => x.key === k)?.name ?? k;
  const scope = [f.tank && tankName(f.tank), f.map && `on ${f.map}`, f.days ? PERIOD[f.days] : 'all time'].filter(Boolean).join(' · ');

  // 1. The answer. Recent form says which way it's heading.
  const form = kpi('form'), formPts = form?.value != null ? Math.round(form.value * 100) : null;
  const formTone = formPts == null ? '' : formPts > 2 ? 'up' : formPts < -2 ? 'down' : '';
  const answer = el('div', { class: 'answer' },
    el('div', { class: 'eyebrow' }, `Win rate · ${scope}`),
    el('div', { class: 'big', title: t.unknown ? 'Low: every match without a result was a loss. High: every one was a win.' : null }, rateText(t)),
    opens(el('p', { class: 'answer-count' },
      el('b', { class: 'win-ink' }, `${t.wins} won`), ' · ', el('b', { class: 'loss-ink' }, `${t.losses} lost`),
      t.unknown ? [' · ', el('b', {}, `${t.unknown} no result`)] : null, el('span', { class: 'of' }, ` of ${games(t.games)}`)), () => show('matches'), 'Open these matches'),
    formPts != null ? el('p', { class: 'answer-form' }, 'Last 20 games: ', el('b', { class: 'delta ' + formTone }, pointsText(formPts)), ' against your rate above') : null,
    t.unknown ? el('p', { class: 'answer-why' }, `A range, not one number: Tyr's log records wins but few losses, so ${t.unknown} ${t.unknown === 1 ? 'match has' : 'matches have'} no result${t.left ? ` (${t.left} left early)` : ''}.`) : null);

  // 2. Four supporting numbers, each with its trend over your last games.
  const stat = (key, label, value, sub, cls = 'ally', go = () => show('matches'), says = 'open these matches') => {
    const k = kpi(key);
    return opens(tile(label, value, sub, { spark: k?.spark?.length > 2 ? sparkline(k.spark, { cls }) : null }), go, `${label}: ${says}`);
  };
  const dpm = kpi('dpm')?.value;
  const numbers = el('div', { class: 'kpis four' },
    stat('damage', 'Damage per match', num(t.damage), dpm != null ? `${num(dpm)} a minute →` : 'every match →', 'ally', () => show('damage'), 'every match, its map and build'),
    stat('kills', 'Kills per match', one(t.kills), null),
    stat('blocked', 'Blocked per match', num(t.blocked), null),
    opens(tile('Survived', t.detailed ? pct(t.survived / t.detailed) : '–', t.detailed ? `${t.survived} of ${t.detailed} replays` : 'needs replays'), () => show('matches'), 'Survived: open these matches'));
  const hero = el('section', { class: 'card hero' }, answer, numbers);

  // 3. What stands out: best tank, map, teammate; the enemy that beats you.
  const rowOf = x => ({ tank: d.tanks, map: d.maps, enemy: d.against }[x.kind]?.find(r => r.key === x.key) ?? (x.kind === 'teammate' ? d.teammates.find(r => r.name === x.key) : null));
  const delta = p => p != null ? el('span', { class: 'delta ' + (p > 0 ? 'up' : p < 0 ? 'down' : '') }, pointsText(p)) : null;
  const focusCard = ({ cls, glyph, title, name, sub, open, tip }) => el('button', { class: `focus ${cls}`, type: 'button', onclick: open, title: tip },
    el('span', { class: 'focus-top' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, glyph), el('span', { class: 'eyebrow' }, title)),
    el('strong', {}, name), el('span', { class: 'focus-sub' }, sub));
  const picks = (c?.focus ?? []).slice(0, 6).map(x => {
    const row = rowOf(x), p = x.impact == null ? null : Math.round(x.impact * 100);
    return focusCard({ cls: `kind-${x.kind}`, glyph: GLYPH[x.kind], title: x.title, name: x.name, open: () => drill(x.kind, x.key), tip: `Open ${x.name}`,
      sub: x.count != null ? [`Killed you ${plural(x.count, 'time')}`, el('span', { class: 'focus-note' }, `in ${games(x.games)}`)]
        : [`${row ? rateText(row) : '–'} · n=${x.games}`, delta(p), few(x.games) ? el('span', { class: 'few' }, 'few games') : null] });
  });
  const tiles = picks;
  const focus = tiles.length ? el('section', { class: 'stands-out' }, el('div', { class: 'section-label' }, el('span', { class: 'eyebrow' }, 'What stands out'), el('small', {}, 'against your overall rate · click for details')),
    el('div', { class: 'focus-grid', style: `--wide:${Math.min(6, tiles.length)}` }, tiles)) : null;

  // 4. Form over time: the rolling win-rate range, and damage, on one time axis.
  const trend = c?.trend ?? [], xTicks = dateTicks(trend, r => r.at), scored = trend.filter(r => r.damage != null);
  const trendTip = r => [`${day(r.at)} · ${r.map ?? '?'}`, `${r.tank} · ${r.won === true ? 'Win' : r.won === false ? 'Loss' : 'No result'}`, `${num(r.damage)} damage, ${r.kills ?? '–'} kills`,
    `Last 10: ${Math.round(r.low * 100) === Math.round(r.high * 100) ? pct(r.low) : `${Math.round(r.low * 100)}–${pct(r.high)}`} won`, ...(detailed.has(r.match_id) ? ['Click to open the match'] : [])];
  const formCard = trend.length > 2 ? card({ eyebrow: 'Form', title: 'Win rate over your last 10 games', cls: 'span-2',
    summary: `The band is your last 10 games' win rate; it narrows as results are known. ${c?.streak?.length > 1 ? streakSummary(c.streak) : ''}` },
  lineChart({ rows: trend, band: { low: r => r.low, high: r => r.high, cls: 'me' }, series: [{ get: r => (r.low + r.high) / 2, cls: 'me' }],
    y: { min: 0, max: 1, ticks: [0, .5, 1], format: v => pct(v) }, ref: { value: .5, label: '50%' }, xTicks, height: 160, tip: trendTip, open: openMatch, label: 'Rolling win rate over your matches' }),
  scored.length > 2 ? [el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, `Damage per match · ${games(scored.length)} with damage known`), legend([['win', 'Win'], ['loss', 'Loss'], ['dim', 'No result'], ['ally', 'Average of last 10', 'line']])),
    lineChart({ rows: scored, series: [{ get: r => r.damage, cls: 'none', dots: true, thin: true }, { get: r => r.avg_damage, cls: 'ally' }], dotClass: r => r.won === true ? 'win' : r.won === false ? 'loss' : 'dim',
      y: { min: 0, format: v => v >= 1000 ? `${v / 1000}K` : String(v) }, xTicks: dateTicks(scored, r => r.at), height: 130, tip: r => [...trendTip(r).filter(q => q !== 'Click to open the match'), 'Click to see what was behind it'], open: r => show('damage', r.match_id), label: 'Damage per match' })] : null,
  tableView([{ head: 'Played', cell: r => day(r.at) }, { head: 'Map', cell: r => r.map }, { head: 'Tank', cell: r => r.tank }, { head: 'Result', cell: r => r.won === true ? 'Win' : r.won === false ? 'Loss' : '–' },
    { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Last 10', num: true, cell: r => `${pct(r.low)}–${pct(r.high)}` }], trend.toReversed())) : null;

  // 5. Your tanks and maps: where to play.
  const tyrstats = Object.fromEntries((community?.tanks?.overall ?? []).map(r => [r.tank, r.win_rate]));
  const others = r => tyrstats[r.key] ?? r.community?.winrate ?? null, hasOthers = d.tanks.some(r => others(r) != null);
  const recordCols = head => [{ head, cell: r => r.name }, { head: 'Games', num: true, cell: r => r.games }, { head: 'Won', num: true, cell: r => r.wins }, { head: 'Lost', num: true, cell: r => r.losses },
    { head: 'No result', num: true, cell: r => r.unknown }, { head: 'Win rate', num: true, cell: r => rateText(r) }, { head: 'Range', cell: rangeDot },
    { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Blocked', num: true, cell: r => num(r.blocked) }, { head: 'Assist', num: true, cell: r => num(r.assist) },
    { head: 'Kills', num: true, cell: r => one(r.kills) }, { head: 'Survived', num: true, cell: r => r.detailed ? `${r.survived}/${r.detailed}` : '–' }];
  const tanksCard = card({ eyebrow: 'Tanks', title: 'Your tanks', summary: `Your win rate on each tank, with its n and points against your overall rate.${hasOthers ? ' ◇ is everyone else on that tank (TyrStats).' : ''} Click for more.` },
    rangeRows(d.tanks.map(r => ({ label: r.name, r, open: () => drill('tank', r.key), sub: `${num(r.damage)} dmg` })), { base, compare: row => others(row.r) }),
    tableView(recordCols('Tank'), d.tanks, 'All numbers'));
  const mapsCard = card({ eyebrow: 'Maps', title: 'Your maps', summary: 'Your win rate on each map. Click for its tanks, lengths and matches.' },
    rangeRows(d.maps.map(r => ({ label: r.name, r, open: () => drill('map', r.key), sub: `${num(r.damage)} dmg` })), { base }),
    tableView(recordCols('Map'), d.maps, 'All numbers'));

  // 6. Where each tank wins.
  const m = c?.matrix, matrix = m?.cells?.length && m.tanks.length > 1 ? card({ eyebrow: 'Tank × map', title: 'Where each tank wins', cls: 'span-2',
    summary: 'Win rate (a range while results are unknown) with games below. Colour is the middle of the range. Click a square to filter the page to it.', actions: heatKey() },
  heatGrid({ rows: m.tanks.map(x => ({ key: x.key, label: x.name, title: `${x.name}: ${games(x.games)}` })), cols: m.maps.map(x => ({ key: x, label: x })), label: 'Win rate by tank and map',
    cell: (r, col) => { const v = m.cells.find(x => x.tank === r.key && x.map === col.key); return v && { n: v.games, mid: v.mid, text: shortRate(v), tip: [...rateTip(`${r.label} on ${col.label}`, v, base), `${num(v.damage)} damage a game`, 'Click to filter to this'], open: () => { state.filter = { ...state.filter, tank: r.key, map: col.key }; show('record'); } }; } })) : null;

  // 7. How you play: match length and staying with your team.
  const lengths = c?.durations?.length ? card({ eyebrow: 'Match length', title: 'Do short or long games suit you?', summary: lengthVerdict(c.length) },
    rangeRows(c.durations.map(x => ({ label: x.name, r: x, sub: `${num(x.damage)} dmg` })), { base }),
    c.length?.won_pace != null && c.length.lost_pace != null ? note(`What does differ is pace: ${num(c.length.won_pace)} damage a minute when you win, ${num(c.length.lost_pace)} when you lose.`) : null) : null;
  const team = c?.team && c.team.matches ? card({ eyebrow: 'Teamplay', title: 'Near your team or alone', summary: teamSummary(c.team) },
    rangeRows([['close', `Within ${c.team.close_m} m`], ['mid', `${c.team.close_m}–${c.team.far_m} m`], ['far', `Over ${c.team.far_m} m`]].filter(([k]) => c.team[k]?.games)
      .map(([k, label]) => ({ label, r: c.team[k], sub: `${num(c.team[k].damage)} dmg` })), { base }),
    el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Gap to the nearest teammate, by match'), legend([['win', 'Win'], ['loss', 'Loss'], ['dim', 'No result']])),
    scatter({ points: c.team.points.map(p => ({ x: p.gap, y: p.damage, cls: p.won === true ? 'win' : p.won === false ? 'loss' : 'dim',
      tip: [`${p.map} · ${p.won === true ? 'Win' : p.won === false ? 'Loss' : 'No result'}`, `${p.gap} m from the nearest teammate on average`, `${num(p.damage)} damage`, 'Click to open the match'], open: () => show('match', p.match_id) })),
    x: { label: 'Metres to the nearest teammate', refs: [[c.team.close_m, `${c.team.close_m} m`], [c.team.far_m, `${c.team.far_m} m`]] }, y: { format: v => v >= 1000 ? `${v / 1000}K` : String(v) }, height: 170, label: 'Team gap against damage' })) : null;

  // What changes between the matches you win and the ones you lose, and your latest matches.
  const known = d.games.filter(g => g.won != null), sides = [true, false].map(w => known.filter(g => g.won === w));
  const mean = (list, get2) => { const v = list.map(get2).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const FIGURES = [['Damage', g => g.damage, num], ['Kills', g => g.kills, one], ['Blocked', g => g.blocked, num], ['Assist', g => g.assist, num], ['Damage taken', g => g.damage_taken, num]];
  const versus = sides.every(x => x.length >= 5) ? card({ eyebrow: 'Wins against losses', title: 'What you do differently when you win', summary: `Your averages in ${plural(sides[0].length, 'win')} and ${plural(sides[1].length, 'loss', 'losses')}. It shows what goes together, not what causes it.` },
    el('div', { class: 'vs-rows' }, el('div', { class: 'vs-row vs-head' }, el('span', {}), el('b', { class: 'win-ink' }, 'Won'), el('b', { class: 'loss-ink' }, 'Lost'), el('span', {}, 'Difference')),
      FIGURES.map(([name, get2, fmt]) => { const [w, l] = sides.map(x => mean(x, get2)); if (w == null || l == null) return null; const top = Math.max(w, l) || 1, change = l ? Math.round((w - l) / l * 100) : null;
        const bar = (v, cls) => el('span', { class: 'vs-bar' }, el('i', { class: `f-${cls}`, style: `width:${v / top * 100}%` }), el('b', {}, fmt(v)));
        return el('div', { class: 'vs-row' }, el('span', {}, name), bar(w, 'win'), bar(l, 'loss'), el('span', { class: 'num' }, change == null ? '–' : `${change > 0 ? '+' : change < 0 ? '−' : '±'}${Math.abs(change)}%`)); }))) : null;
  const latest = card({ eyebrow: 'Latest', title: 'Your last matches', summary: d.games.slice(0, 7).some(g => g.detail) ? 'Click a match to watch its replay.' : null, actions: el('button', { class: 'act ghost small', type: 'button', onclick: () => show('matches') }, 'All matches') },
    el('div', { class: 'last-rows' }, d.games.slice(0, 7).map(g => el(g.detail ? 'button' : 'div', { class: 'last-row', type: g.detail ? 'button' : null, onclick: g.detail ? () => openMatch(g) : null }, resultChip(g.won, g.left), el('b', {}, g.map ?? '–'), el('span', {}, g.tank_name), el('span', { class: 'num' }, `${num(g.damage)} dmg · ${g.kills ?? '–'} K`), el('small', {}, date(g.started_at)), el('span', { class: 'last-watch', 'aria-hidden': 'true' }, g.detail ? '▶' : '')))));

  // 8. Rank and highlights.
  const badges = c?.badges?.length ? card({ eyebrow: 'Highlights', title: 'Badges', cls: progress ? null : 'span-2' },
    el('div', { class: 'badges' }, c.badges.map(b => el(b.match_id ? 'button' : 'div', { class: `badge tone-${b.tone}`, type: b.match_id ? 'button' : null, onclick: b.match_id && detailed.has(b.match_id) ? () => show('match', b.match_id) : null },
      el('span', { class: 'glyph', 'aria-hidden': 'true' }, TONE[b.tone] ?? '●'), el('span', {}, el('b', {}, b.title), el('span', {}, b.text)))))) : null;

  return [bar, nudge, replayWarning(health), c ? null : el('div', { class: 'banner' }, el('span', {}, 'Some charts couldn\'t load just now. They come back when the page refreshes after the next match, or when you open Overview again.')),
    hero, focus, el('div', { class: 'grid' }, formCard, versus, latest, tanksCard, mapsCard, matrix, lengths, team, progressCard(progress), badges),
    note(`Damage, blocked and kills are averages over the ${games(t.scored)} where they're known; survival is from the ${games(t.detailed)} with a replay.`)].filter(Boolean);
}

// Your best matches per figure and the build behind each, then the build with the best average on
// each tank. Follows the period, tank and map filters. Averages under 3 games are faded.
const BEST = [['damage', 'Damage'], ['blocked', 'Blocked'], ['assist', 'Assist'], ['kills', 'Kills'], ['survival', 'Survival']];
const BEST_TOP = { damage: 'Highest damage', blocked: 'Most blocked', assist: 'Most assist', kills: 'Most kills', survival: 'Longest alive' };
const BEST_AVG = { damage: 'Best average damage', blocked: 'Best average blocked', assist: 'Best average assist', kills: 'Best average kills', survival: 'Best survival rate' };
const partsText = b => [b.keystone, b.components?.join(' + '), b.shells?.join(' / ')].filter(Boolean).join(' · ') || 'Parts not shown in the replay';
const buildName = b => b.source === 'saved' ? b.label : 'Unsaved loadout';

export function bestsCard(b, open) {
  if (!b?.attributed) return null;
  const byKey = new Map(b.builds.map(x => [x.key, x]));
  let by = 'damage';
  const actions = el('div', {}), body = el('div', { class: 'bests' });
  const value = (m, v) => m === 'survival' ? clock(v) : m === 'kills' ? String(Math.round(v)) : num(v);
  const average = (m, v) => m === 'survival' ? pct(v) : m === 'kills' ? one(v) : num(v);
  const buildLine = (x, extra) => el('span', { class: 'best-build' }, el('b', {}, buildName(x)), el('small', {}, partsText(x)), extra);
  const paint = () => {
    actions.replaceChildren(segmented('Figure', BEST, by, v => { by = v; paint(); }, { small: true }));
    const top = b.top[by] ?? [], best = b.best[by] ?? [];
    body.replaceChildren(
      el('div', { class: 'best-col' }, el('div', { class: 'eyebrow' }, `${BEST_TOP[by]} · your top ${top.length}`),
        top.length ? top.map(r => { const x = byKey.get(r.build), click = () => open(r);
          return el('button', { class: 'best-row', type: 'button', onclick: click, title: 'Open the match' },
            el('b', { class: 'best-val' }, value(by, r.value)),
            el('span', { class: 'best-main' }, el('span', { class: 'best-where' }, `${r.tank_name} · ${r.map ?? '?'} · ${date(r.started_at)}`, ' ', el('span', { class: 'chip-result ' + (r.won === true ? 'win' : r.won === false ? 'loss' : 'unknown') }, r.won === true ? 'Win' : r.won === false ? 'Loss' : 'No result'),
              by === 'survival' && r.survived ? el('span', { class: 'chip-result win' }, 'Survived') : null), x ? buildLine(x) : null)); })
          : el('p', { class: 'note' }, 'No matches with this figure yet.')),
      el('div', { class: 'best-col' }, el('div', { class: 'eyebrow' }, `${BEST_AVG[by]} · per tank`),
        best.length ? best.map(r => { const x = byKey.get(r.build), faded = r.few;
          return el('div', { class: 'best-row static' + (faded ? ' is-few' : ''), tabindex: 0, ...tipOn([`${r.tank_name}: ${buildName(x)}`, partsText(x), `${average(by, r.value)} ${by === 'survival' ? 'survival rate' : 'on average'} over ${games(r.n)}`,
            r.builds > 1 ? `Best of ${r.builds} builds on this tank` : 'Your only build on this tank', ...(faded ? [`Under ${b.min_games} games: a hint, not a pattern`] : [])]) },
            el('b', { class: 'best-val' }, average(by, r.value)),
            el('span', { class: 'best-main' }, el('span', { class: 'best-where' }, r.tank_name, el('small', { class: faded ? 'few' : 'n' }, ` n=${r.n}${faded ? ' · few games' : ''}${r.builds > 1 ? ` · of ${r.builds} builds` : ''}`)), buildLine(x))); })
          : el('p', { class: 'note' }, 'No build averages yet.')));
  };
  paint();
  return card({ eyebrow: 'Builds · your best matches', title: 'Which build was behind them', cls: 'span-2', actions,
    summary: `The build in each of your best matches, and the build with the best average on each tank (n is games with that figure; faded under ${b.min_games}). ${plural(b.attributed, 'replay match', 'replay matches')} with a known build${b.unattributed ? `, ${b.unattributed} without` : ''}. Click a match to open it.` }, body);
}

function streakSummary(rows) {
  const best = Math.max(0, ...rows.map(r => r.run)), worst = Math.min(0, ...rows.map(r => r.run)), now = rows.at(-1).run;
  return `Now ${now > 0 ? `${plural(now, 'win')} in a row` : now < 0 ? `${plural(-now, 'loss', 'losses')} in a row` : 'no run'}. Longest: ${plural(best, 'win')} and ${plural(-worst, 'loss', 'losses')}.${rows.some(r => r.unknown) ? ' A match without a result ends a run.' : ''}`;
}
// Says there's a link between length and winning only when deepdive.length found one that unknown results can't explain away.
function lengthVerdict(l) {
  if (!l?.games) return 'Your win rate by how long the match ran.';
  const middle = clock(l.middle_s), left = l.left ? ` ${plural(l.left, 'match', 'matches')} you left early ${l.left === 1 ? 'isn\'t' : 'aren\'t'} counted.` : '';
  if (l.verdict) return `Yes: you win more of your ${l.verdict} games. Under ${middle} you win ${rateText(l.short)}, over it ${rateText(l.long)}.${left}`;
  return `Not that these ${games(l.games)} can show. Under ${middle} you win ${rateText(l.short)}, over it ${rateText(l.long)}, too close to call.${left}`;
}
function teamSummary(t) {
  const c = honest(t.close), f = honest(t.far);
  if (!c?.n || !f?.n) return `From ${games(t.matches)} with a replay. Each dot is a match.`;
  const diff = Math.round((c.mid - f.mid) * 100);
  if (Math.abs(diff) < 5) return `Little difference between staying within ${t.close_m} m of a teammate and roaming over ${t.far_m} m (${c.n} and ${f.n} games). Each dot is a match.`;
  return `Staying within ${t.close_m} m of a teammate ${diff >= 0 ? 'wins' : 'loses'} about ${Math.abs(diff)} points ${diff >= 0 ? 'more' : 'less'} than roaming over ${t.far_m} m (${c.n} and ${f.n} games${few(c.n) || few(f.n) ? ', few games' : ''}).`;
}

// Rank, MMR, tank levels and queue times from Tyr's logs.
function progressCard(p) {
  if (!p) return null;
  const has = p.rank.length || p.mmr.length || p.tanks.length || p.queue?.count;
  if (!has) return card({ eyebrow: 'Progress', title: 'Rank and levels' }, empty('No rank or tank level updates in Tyr\'s logs yet.', 'They appear after a ranked match or a level up while this app is running.'));
  // The newest rank, from the server when it knows it. After a season reset the old rating
  // belongs to last season, so it's labelled that way rather than shown beside the new score.
  const rank = p.current ?? p.rank.at(-1), mmr = p.mmr, last = mmr.at(-1), reset = !!p.reset, prev = p.last_season;
  const place = r => r ? [r.rank != null ? `#${num(r.rank)}` : null, r.tier].filter(Boolean).join(' · ') || '–' : '–';
  // After a reset the chart shows only this season's score, so the two seasons never share an axis.
  const score = reset ? p.rank.filter(r => r.score != null && (!p.reset_at || r.at >= p.reset_at)).map(r => ({ at: r.at, v: r.score, r }))
    : mmr.length ? mmr.map(r => ({ at: r.at, v: r.new, r })) : p.rank.filter(r => r.score != null).map(r => ({ at: r.at, v: r.score, r }));
  const wait = s => s == null ? '–' : clock(s);
  const summary = !rank ? null : reset
    ? `New season since ${date(p.reset_at ?? rank.at)}: placement so far ${rank.rank != null ? `#${num(rank.rank)}` : 'unranked'}${rank.tier ? `, tier ${rank.tier}` : ''}.${prev ? ` Last season you finished ${place(prev)}.` : ''}`
    : `${place(rank)}${rank.score != null ? `, ${num(rank.score)} points` : ''}${rank.queue ? ` in ${rank.queue}` : ''}, as of ${date(rank.at)}.`;
  const RANK_ICONS = new Set(['wood', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'master', 'grandmaster']);
  const rankIcon = t => { const key = t?.toLowerCase(); if (!RANK_ICONS.has(key)) return null; const img = picture('icons', `rank-${key}`, t); if (img && img.tagName === 'IMG') img.style.cssText = 'width:16px;height:16px;vertical-align:-3px;margin-right:4px'; return img; };
  const rankSub = r => el('span', {}, r.rank != null && r.tier ? rankIcon(r.tier) : null, [r.rank != null ? r.tier : null, r.score != null ? `${num(r.score)} points` : null, r.queue].filter(Boolean).join(' · ') || null);
  return card({ eyebrow: 'Progress · all time', title: 'Rank and levels', summary },
    el('div', { class: 'tiles three' },
      tile(reset ? 'This season' : 'Rank', rank?.rank != null ? `#${num(rank.rank)}` : rank?.tier ?? '–', rank ? rankSub(rank) : null),
      reset ? tile('Last season', prev?.rank != null ? `#${num(prev.rank)}` : prev?.tier ?? '–', prev ? el('span', {}, prev.rank != null && prev.tier ? rankIcon(prev.tier) : null, [prev.rank != null ? prev.tier : null, prev.score != null ? `${num(prev.score)} points` : null, `final, ${date(prev.at)}`].filter(Boolean).join(' · ')) : 'not recorded')
        : tile('Rating', last ? num(last.new) : '–', last ? `${last.change > 0 ? '+' : ''}${num(last.change)} last match${last.best != null ? ` · best ${num(last.best)}` : ''}` : 'no changes yet', { tone: last ? (last.change > 0 ? 'good' : last.change < 0 ? 'bad' : null) : null }),
      tile('Queue wait', wait(p.queue?.all), p.queue?.count ? `${plural(p.queue.count, 'queue')} · solo ${wait(p.queue.solo)}, party ${wait(p.queue.party)}` : 'none timed yet')),
    reset && last ? note(`Rating ${num(last.new)} (${last.change > 0 ? '+' : ''}${num(last.change)} on ${date(last.at)}) is from last season.`) : null,
    score.length > 1 ? lineChart({ rows: score, series: [{ get: x => x.v, cls: 'me', step: true }], height: 150, xTicks: dateTicks(score, x => x.at, 5),
      tip: x => [day(x.at), `${num(x.v)}${x.r.change != null ? ` (${x.r.change > 0 ? '+' : ''}${x.r.change})` : ''}`, ...(x.r.new_rank ? [x.r.new_rank] : [])], label: reset ? 'Score this season' : 'Rating over time' }) : null,
    p.tanks.length ? el('div', { class: 'levels' }, el('div', { class: 'eyebrow' }, 'Tank levels'), p.tanks.slice(0, 8).map(x => el('div', { class: 'level', ...tipOn([`${x.name} level ${x.level}`, x.xp_next ? `${num(x.xp)} of ${num(x.xp_next)} XP to the next level` : `${num(x.xp)} XP`, `As of ${day(x.at)}`]) },
      el('span', {}, x.name), el('b', {}, `Lv ${x.level}`), el('span', { class: 'meter' }, el('i', { style: `width:${x.xp_next ? Math.min(100, x.xp / x.xp_next * 100) : 100}%` }))))) : null);
}
