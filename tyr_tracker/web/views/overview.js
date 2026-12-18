// The overview cockpit: headline numbers, form, where you win, and what stands out.
import { el, get, state, show, drill, honest, rateText, shortRate, pct, num, one, date, day, games, plural, points, pointsText, sampleText, few, clock, getCommunity, tipOn, desktop, doing, toast, rankBuilds, MIN_GAMES } from '../core.js';
import { card, segmented, picker, empty, tile, tag, note, rateTip } from '../ui.js';
import { dateTicks, sparkline, lineChart, streakChart, columns, rangeRows, heatGrid, heatKey, scatter, legend, tableView, rangeDot } from '../charts.js';

const KIND = { tank: 'Tank', map: 'Map', teammate: 'Teammate', enemy: 'Enemy tank' };
const GLYPH = { tank: '◆', map: '▦', teammate: '◎', enemy: '✕' };
const TONE = { good: '▲', info: '●', warn: '!' };

// The importer can hold the database for a moment; one more try usually gets through.
const retry = work => work().catch(() => new Promise(done => setTimeout(done, 600)).then(work)).catch(() => null);
const refilter = (key, value) => { state.filter[key] = value; show('record'); };

export function filterBar(d) {
  const f = state.filter, pair = ([key, name]) => ({ key, name });
  const tankName = Object.fromEntries(d.played_tanks), period = { 1: 'Last 24 hours', 7: 'Last 7 days', 30: 'Last 30 days' };
  const tags = [f.days && tag(period[f.days], () => refilter('days', '')), f.tank && tag(tankName[f.tank] ?? f.tank, () => refilter('tank', '')), f.map && tag(f.map, () => refilter('map', ''))].filter(Boolean);
  return el('div', { class: 'tools filterbar' },
    segmented('Period', [['', 'All time'], ['1', '24 h'], ['7', '7 days'], ['30', '30 days']], f.days, v => refilter('days', v), { small: true }),
    picker('Tank', [['', 'All tanks'], ...d.played_tanks].map(pair), f.tank, v => refilter('tank', v)),
    picker('Map', [['', 'All maps'], ...d.played_maps.map(m => [m, m])].map(pair), f.map, v => refilter('map', v)),
    el('span', { class: 'count' }, `${d.total.games} of ${games(d.every)}`),
    tags.length ? el('span', { class: 'tags' }, tags, tags.length > 1 ? el('button', { class: 'link', type: 'button', onclick: () => { state.filter = { days: '', tank: '', map: '' }; show('record'); } }, 'Clear all') : null) : null);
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

export default async function overview() {
  const d = state.data, t = d.total;
  const [c, community, progress, health, mine, replay, nudge] = await Promise.all([
    retry(() => get('/api/cockpit', state.filter)), getCommunity(), get('/api/progress').catch(() => null), get('/api/health').catch(() => null),
    get('/api/my-builds').catch(() => null), get('/api/replay-builds').catch(() => null), startupNudge().catch(() => null)]);
  const bar = filterBar(d);
  if (!t.games) return [bar, nudge, replayWarning(health), card({ eyebrow: 'Overview', title: d.every ? 'No matches fit these filters' : 'No matches yet' },
    empty(d.every ? 'Nothing matches this period, tank and map.' : 'Play a match with this app open and it appears here.', d.every ? 'Remove a filter above to see more.' : 'Replays and Tyr\'s log are read in the background.'))].filter(Boolean);
  const base = honest(t).mid, detailed = new Set(d.games.filter(g => g.detail).map(g => g.match_id));
  const openMatch = r => detailed.has(r.match_id) ? show('match', r.match_id) : null;
  const winKpi = c?.kpis.find(k => k.key === 'win');

  // Headline: the win rate as a range, then the other numbers with their trend.
  const hero = el('section', { class: 'card hero' },
    el('div', { class: 'hero-main' },
      el('div', { class: 'eyebrow' }, t.unknown ? 'Win rate, between' : 'Win rate'),
      el('div', { class: 'big' }, rateText(t)),
      el('p', {}, t.unknown ? `${t.wins} won, ${t.losses} lost and ${t.unknown} without a result${t.left ? ` (${t.left} left early)` : ''}. Tyr's log records wins but few losses, so the rate is a range until replays fill the gaps.`
        : `${t.wins} won of ${games(t.games)}. The true rate is likely ${pct(t.low)} to ${pct(t.high)}.`),
      winKpi?.spark?.length ? el('div', { class: 'hero-spark' }, sparkline(winKpi.spark, { cls: 'me', domain: [0, 1] }), el('small', {}, 'Middle of your rolling 10-game range, oldest to newest')) : null),
    el('div', { class: 'kpis' }, (c?.kpis ?? []).filter(k => k.key !== 'win').map(k => {
      const value = k.key === 'form' ? pointsText(Math.round(k.value * 100)) : k.key === 'kills' ? one(k.value) : num(k.value);
      const tone = k.key === 'form' ? (k.value > 0.02 ? 'good' : k.value < -0.02 ? 'bad' : null) : null;
      return tile(k.label, value, k.sub, { tone, spark: k.spark?.length ? sparkline(k.key === 'form' && winKpi?.spark?.length ? winKpi.spark : k.spark, { cls: k.key === 'form' ? 'me' : 'ally' }) : null });
    }), c ? null : [tile('Damage', num(t.damage), 'per game'), tile('Kills', one(t.kills), 'per game'), tile('Blocked', num(t.blocked), 'per game')]));

  const rowOf = f => ({ tank: d.tanks, map: d.maps, enemy: d.against }[f.kind]?.find(r => r.key === f.key) ?? (f.kind === 'teammate' ? d.teammates.find(r => r.name === f.key) : null));
  // Best build: the same evidence ranking as the Builds page. Builds ignore the period and map
  // filters, so the card says it's all time, and it follows the tank filter.
  const tankName = k => d.all_tanks.find(x => x.key === k)?.name ?? k;
  const ranked = rankBuilds(mine, replay, { base, tankName }).filter(r => r.n > 0 && (!state.filter.tank || r.tank === state.filter.tank));
  const bestBuild = ranked.find(r => r.n >= MIN_GAMES);
  // No build has enough games to be crowned yet: show the one leading so far, muted.
  const leader = bestBuild ? null : ranked[0];
  const buildCard = leader ? (() => {
    const h = honest(leader.record);
    return el('button', { class: 'focus kind-build provisional', type: 'button', onclick: () => show('builds', leader.tank), title: `${leader.name}\nNot ranked until a build has ${MIN_GAMES} games. Open ${leader.tankName} builds.` },
      el('span', { class: 'focus-top' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, '⬡'), el('span', { class: 'eyebrow' }, 'Leading so far')),
      el('strong', {}, leader.name),
      el('span', { class: 'focus-sub' }, `${leader.tankName} · ${rateText(leader.record)} · n=${h.n}`, el('span', { class: 'few' }, 'not ranked yet')));
  })() : bestBuild ? (() => {
    const h = honest(bestBuild.record), p = points(h.mid, base);
    return el('button', { class: 'focus kind-build', type: 'button', onclick: () => show('builds', bestBuild.tank), title: `${bestBuild.name}\nOpen ${bestBuild.tankName} builds` },
      el('span', { class: 'focus-top' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, '⬡'), el('span', { class: 'eyebrow' }, 'Best build · all time')),
      el('strong', {}, bestBuild.name),
      el('span', { class: 'focus-sub' }, `${bestBuild.tankName} · ${bestBuild.source} · ${rateText(bestBuild.record)} · n=${h.n}`,
        p != null ? el('span', { class: 'delta ' + (p > 0 ? 'up' : p < 0 ? 'down' : '') }, pointsText(p)) : null, few(h.n) ? el('span', { class: 'few' }, 'few games') : null));
  })() : null;
  // An even grid: up to 6 across on wide windows, 3 or 2 below, never a lone tile on a row.
  const tiles = (buildCard ? 1 : 0) + Math.min(c?.focus?.length ?? 0, buildCard ? 5 : 6);
  const shape = ['focus-grid', tiles % 2 && 'odd', tiles === 4 ? 'n4' : tiles % 3 ? `rem-${tiles % 3}` : null].filter(Boolean).join(' ');
  const focus = tiles ? el('div', { class: shape, style: `--wide:${Math.min(6, tiles)}` }, buildCard, (c?.focus ?? []).slice(0, buildCard ? 5 : 6).map(f => {
    const p = f.impact == null ? null : Math.round(f.impact * 100), row = rowOf(f);
    return el('button', { class: `focus kind-${f.kind}`, type: 'button', onclick: () => drill(f.kind, f.key), title: `Open ${f.name}` },
      el('span', { class: 'focus-top' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, GLYPH[f.kind]), el('span', { class: 'eyebrow' }, f.title)),
      el('strong', {}, f.name),
      el('span', { class: 'focus-sub' }, f.count != null ? `${plural(f.count, 'time')} in ${games(f.games)}` : `${row ? rateText(row) : `about ${pct(f.mid)}`} · n=${f.games}`,
        p != null ? el('span', { class: 'delta ' + (p > 0 ? 'up' : p < 0 ? 'down' : '') }, pointsText(p)) : null,
        few(f.games) ? el('span', { class: 'few' }, 'few games') : null));
  })) : null;

  // Form over time: the rolling win-rate range, and damage, in two charts on one time axis.
  const trend = c?.trend ?? [], xTicks = dateTicks(trend, r => r.at), scored = trend.filter(r => r.damage != null);
  const trendTip = r => [`${day(r.at)} · ${r.map ?? '?'}`, `${r.tank} · ${r.won === true ? 'Win' : r.won === false ? 'Loss' : 'No result'}`, `${num(r.damage)} damage, ${r.kills ?? '–'} kills`,
    `Last 10: ${Math.round(r.low * 100) === Math.round(r.high * 100) ? pct(r.low) : `${Math.round(r.low * 100)}–${pct(r.high)}`} won`, ...(detailed.has(r.match_id) ? ['Click to open the match'] : [])];
  const form = trend.length > 2 ? card({ eyebrow: 'Form', title: 'Rolling win rate', cls: 'span-2',
    summary: `The band is where your last 10 games' win rate sits; it narrows as results are known. Dashed line is 50%.` },
  lineChart({ rows: trend, band: { low: r => r.low, high: r => r.high, cls: 'me' }, series: [{ get: r => (r.low + r.high) / 2, cls: 'me' }],
    y: { min: 0, max: 1, ticks: [0, .25, .5, .75, 1], format: v => pct(v) }, ref: { value: .5, label: '50%' }, xTicks, height: 200, tip: trendTip, open: openMatch, label: 'Rolling win rate over your matches' }),
  el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, `Damage per match · the ${games(scored.length)} with damage known`), legend([['win', 'Win'], ['loss', 'Loss'], ['dim', 'No result'], ['ally', 'Average of last 10', 'line']])),
  lineChart({ rows: scored, series: [{ get: r => r.damage, cls: 'none', dots: true, thin: true }, { get: r => r.avg_damage, cls: 'ally' }], dotClass: r => r.won === true ? 'win' : r.won === false ? 'loss' : 'dim',
    y: { min: 0, format: v => v >= 1000 ? `${v / 1000}K` : String(v) }, xTicks: dateTicks(scored, r => r.at), height: 170, tip: trendTip, open: openMatch, label: 'Damage per match' }),
  tableView([{ head: 'Played', cell: r => day(r.at) }, { head: 'Map', cell: r => r.map }, { head: 'Tank', cell: r => r.tank }, { head: 'Result', cell: r => r.won === true ? 'Win' : r.won === false ? 'Loss' : '–' },
    { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Last 10', num: true, cell: r => `${pct(r.low)}–${pct(r.high)}` }], trend.toReversed())) : null;

  const streak = c?.streak?.length > 1 ? card({ eyebrow: 'Streaks', title: 'Runs of wins and losses', summary: streakSummary(c.streak) },
    streakChart(c.streak, { height: 130 })) : null;

  const days = card({ eyebrow: 'Activity', title: 'Matches per day', summary: `${plural(d.days.length, 'day')} with games. Hover a day for its results.` },
    legend([['win', 'Won'], ['loss', 'Lost'], ['dim', 'No result']]),
    columns({ rows: d.days.slice(-30), stack: [{ get: x => x.wins, cls: 'win' }, { get: x => x.losses, cls: 'loss' }, { get: x => x.unknown, cls: 'dim' }],
      label: x => date(x.day + 'T12:00'), tip: x => [date(x.day + 'T12:00'), `${x.wins} won, ${x.losses} lost, ${x.unknown} no result`], height: 160 }));

  // Where you win: tank by map.
  const m = c?.matrix, matrix = m?.cells?.length ? card({ eyebrow: 'Tank × map', title: 'Where each tank wins', cls: 'span-2',
    summary: `Each square shows the win rate (a range while some results are unknown) and, below it, games. Colour is the middle of the range. Click a square to filter everything to that tank and map.` },
  heatKey(),
  heatGrid({ rows: m.tanks.map(x => ({ key: x.key, label: x.name, title: `${x.name}: ${games(x.games)}` })), cols: m.maps.map(x => ({ key: x, label: x })), label: 'Win rate by tank and map',
    cell: (r, col) => { const v = m.cells.find(x => x.tank === r.key && x.map === col.key); return v && { n: v.games, mid: v.mid, text: shortRate(v), tip: [...rateTip(`${r.label} on ${col.label}`, v, base), `${num(v.damage)} damage a game`, 'Click to filter to this'], open: () => { state.filter = { ...state.filter, tank: r.key, map: col.key }; show('record'); } }; } })) : null;

  const lengths = c?.durations?.length ? card({ eyebrow: 'Match length', title: 'Short games or long ones', summary: lengthSummary(c.durations, base) },
    rangeRows(c.durations.map(x => ({ label: x.name, r: x, sub: `${num(x.damage)} dmg` })), { base })) : null;

  const team = c?.team && c.team.matches ? card({ eyebrow: 'Teamplay', title: 'Near your team or alone', summary: teamSummary(c.team) },
    el('div', { class: 'tiles three' }, [['close', `Within ${c.team.close_m} m`], ['mid', `${c.team.close_m}–${c.team.far_m} m`], ['far', `Over ${c.team.far_m} m`]].map(([k, label]) => {
      const r = c.team[k], h = honest(r), p = points(h?.mid, base);
      return tile(label, h?.n ? rateText(r) : '–', h?.n ? `${sampleText(h.n)}${p != null ? ` · ${pointsText(p)}` : ''}` : 'no games');
    })),
    el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Average gap to the nearest teammate, by match'), legend([['win', 'Win'], ['loss', 'Loss'], ['dim', 'No result']])),
    scatter({ points: c.team.points.map(p => ({ x: p.gap, y: p.damage, cls: p.won === true ? 'win' : p.won === false ? 'loss' : 'dim',
      tip: [`${p.map} · ${p.won === true ? 'Win' : p.won === false ? 'Loss' : 'No result'}`, `${p.gap} m from the nearest teammate on average`, `${num(p.damage)} damage`, 'Click to open the match'], open: () => show('match', p.match_id) })),
    x: { label: 'Metres to the nearest teammate', refs: [[c.team.close_m, `${c.team.close_m} m`], [c.team.far_m, `${c.team.far_m} m`]] }, y: { format: v => v >= 1000 ? `${v / 1000}K` : String(v) }, height: 230, label: 'Team gap against damage' })) : null;

  const badges = c?.badges?.length ? card({ eyebrow: 'Highlights', title: 'Badges', cls: progress ? null : 'span-2' },
    el('div', { class: 'badges' }, c.badges.map(b => el(b.match_id ? 'button' : 'div', { class: `badge tone-${b.tone}`, type: b.match_id ? 'button' : null, onclick: b.match_id && detailed.has(b.match_id) ? () => show('match', b.match_id) : null },
      el('span', { class: 'glyph', 'aria-hidden': 'true' }, TONE[b.tone] ?? '●'), el('span', {}, el('b', {}, b.title), el('span', {}, b.text)))))) : null;

  // Your tanks against everyone else's.
  const tyrstats = Object.fromEntries((community?.tanks?.overall ?? []).map(r => [r.tank, r.win_rate]));
  const others = r => tyrstats[r.key] ?? r.community?.winrate ?? null, hasOthers = d.tanks.some(r => others(r) != null);
  const recordCols = head => [{ head, cell: r => r.name }, { head: 'Games', num: true, cell: r => r.games }, { head: 'Won', num: true, cell: r => r.wins }, { head: 'Lost', num: true, cell: r => r.losses },
    { head: 'No result', num: true, cell: r => r.unknown }, { head: 'Win rate', num: true, cell: r => rateText(r) }, { head: 'Range', cell: rangeDot },
    { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Blocked', num: true, cell: r => num(r.blocked) }, { head: 'Assist', num: true, cell: r => num(r.assist) },
    { head: 'Kills', num: true, cell: r => one(r.kills) }, { head: 'Survived', num: true, cell: r => r.detailed ? `${r.survived}/${r.detailed}` : '–' }];
  const tanks = card({ eyebrow: 'Record', title: 'Your tanks', summary: hasOthers ? `Bars show where your win rate sits; the diamond is everyone else's on that tank${tyrstats && Object.keys(tyrstats).length ? ' (TyrStats community uploads)' : ' (938 shared matches, August 2026)'}. Click a tank for more.` : 'Bars show where your win rate sits. Click a tank for more.' },
    hasOthers ? legend([['me', 'You (range and middle)', 'band'], ['ink', 'Everyone', 'diamond']]) : null,
    rangeRows(d.tanks.map(r => ({ label: r.name, r, open: () => drill('tank', r.key), sub: `${num(r.damage)} dmg` })), { base, compare: row => others(row.r) }),
    tableView(recordCols('Tank'), d.tanks, 'All numbers'));
  const maps = card({ eyebrow: 'Record', title: 'Your maps', summary: 'Click a map for its tanks, lengths and matches.' },
    rangeRows(d.maps.map(r => ({ label: r.name, r, open: () => drill('map', r.key), sub: `${num(r.damage)} dmg` })), { base }),
    tableView(recordCols('Map'), d.maps, 'All numbers'));

  return [bar, nudge, replayWarning(health), c ? null : el('div', { class: 'banner' }, el('span', {}, 'Some charts couldn\'t load just now. They come back when the page refreshes after the next match, or when you open Overview again.')), hero, focus, el('div', { class: 'grid' }, form, streak, days, matrix, lengths, team, tanks, maps, progressCard(progress), badges),
    note(`Damage, blocked, assist and kills come from the ${games(t.scored)} where they're known, and survival from the ${games(t.detailed)} with a replay.`)].filter(Boolean);
}

function streakSummary(rows) {
  const best = Math.max(0, ...rows.map(r => r.run)), worst = Math.min(0, ...rows.map(r => r.run)), now = rows.at(-1).run;
  return `Now ${now > 0 ? `${plural(now, 'win')} in a row` : now < 0 ? `${plural(-now, 'loss', 'losses')} in a row` : 'no run'}. Longest: ${plural(best, 'win')} and ${plural(-worst, 'loss', 'losses')}.${rows.some(r => r.unknown) ? ' A match without a result ends a run.' : ''}`;
}
function lengthSummary(rows, base) {
  const known = rows.filter(r => r.games >= 5);
  if (known.length < 2) return 'Few games in each band yet, so treat these as hints.';
  const best = known.reduce((a, b) => b.mid > a.mid ? b : a), worst = known.reduce((a, b) => b.mid < a.mid ? b : a);
  return `You do best in games ${best.name.toLowerCase()} (${pointsText(points(best.mid, base))}) and worst ${worst.name.toLowerCase()} (${pointsText(points(worst.mid, base))}).`;
}
function teamSummary(t) {
  const c = honest(t.close), f = honest(t.far);
  if (!c?.n || !f?.n) return `From ${games(t.matches)} with a replay. Each dot is a match.`;
  const diff = Math.round((c.mid - f.mid) * 100);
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
  return card({ eyebrow: 'Progress', title: 'Rank and levels', summary },
    el('div', { class: 'tiles three' },
      tile(reset ? 'This season' : 'Rank', rank?.rank != null ? `#${num(rank.rank)}` : rank?.tier ?? '–', rank ? [rank.rank != null ? rank.tier : null, rank.score != null ? `${num(rank.score)} points` : null, rank.queue].filter(Boolean).join(' · ') || null : null),
      reset ? tile('Last season', prev?.rank != null ? `#${num(prev.rank)}` : prev?.tier ?? '–', prev ? [prev.rank != null ? prev.tier : null, prev.score != null ? `${num(prev.score)} points` : null, `final, ${date(prev.at)}`].filter(Boolean).join(' · ') : 'not recorded')
        : tile('Rating', last ? num(last.new) : '–', last ? `${last.change > 0 ? '+' : ''}${num(last.change)} last match${last.best != null ? ` · best ${num(last.best)}` : ''}` : 'no changes yet', { tone: last ? (last.change > 0 ? 'good' : last.change < 0 ? 'bad' : null) : null }),
      tile('Queue wait', wait(p.queue?.all), p.queue?.count ? `${plural(p.queue.count, 'queue')} · solo ${wait(p.queue.solo)}, party ${wait(p.queue.party)}` : 'none timed yet')),
    reset && last ? note(`Rating ${num(last.new)} (${last.change > 0 ? '+' : ''}${num(last.change)} on ${date(last.at)}) is from last season.`) : null,
    score.length > 1 ? lineChart({ rows: score, series: [{ get: x => x.v, cls: 'me', step: true }], height: 150, xTicks: dateTicks(score, x => x.at, 5),
      tip: x => [day(x.at), `${num(x.v)}${x.r.change != null ? ` (${x.r.change > 0 ? '+' : ''}${x.r.change})` : ''}`, ...(x.r.new_rank ? [x.r.new_rank] : [])], label: reset ? 'Score this season' : 'Rating over time' }) : null,
    p.tanks.length ? el('div', { class: 'levels' }, el('div', { class: 'eyebrow' }, 'Tank levels'), p.tanks.slice(0, 8).map(x => el('div', { class: 'level', ...tipOn([`${x.name} level ${x.level}`, x.xp_next ? `${num(x.xp)} of ${num(x.xp_next)} XP to the next level` : `${num(x.xp)} XP`, `As of ${day(x.at)}`]) },
      el('span', {}, x.name), el('b', {}, `Lv ${x.level}`), el('span', { class: 'meter' }, el('i', { style: `width:${x.xp_next ? Math.min(100, x.xp / x.xp_next * 100) : 100}%` }))))) : null);
}
