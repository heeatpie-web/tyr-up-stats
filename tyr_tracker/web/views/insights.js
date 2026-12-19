// Patterns across matches: when you play best, how sessions and losses change you, how you fight.
import { el, get, state, getCommunity, table, few, honest, rateText, shortRate, pct, num, day, date, games, plural, points, pointsText, sampleText } from '../core.js';
import { card, empty, tile, note, rateTip } from '../ui.js';
import { rangeRows, hbars, columns, streakChart, heatGrid, heatKey, legend, tableView, rangeDot } from '../charts.js';
import { spreadRows, spreadKey, tipList } from '../spread.js';

const LABELS = { tilt: 'After a loss', sessions: 'Through a session', squad: 'Squad or solo', alone: 'Dying alone', first: 'First kill', threat: 'Biggest threat', nemesis: 'Nemesis', keystone: 'Main talent matchup' };
const TONES = { tilt: 'warn', alone: 'warn', threat: 'warn', nemesis: 'warn', squad: 'good', first: 'info', sessions: 'info', keystone: 'info' };
const GLYPHS = { good: '▲', warn: '!', info: '●' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default async function insights() {
  const [o, c, community, cross, acts, comps, shotStats, abilityStats] = await Promise.all([
    get('/api/insights'), get('/api/cockpit').catch(() => null), getCommunity(),
    get('/api/cross').catch(() => null), get('/api/activations').catch(() => null),
    get('/api/compositions').catch(() => null), get('/api/shots-analytics').catch(() => null),
    get('/api/ability-impact').catch(() => null),
  ]);
  if (!o || !o.games) return [card({ eyebrow: 'Insights', title: 'Insights' }, empty('Play a few matches with replays on, and patterns show up here.'))];
  const s = o.streaks, p = o.periods, h = o.habits, t = o.tilt, base = honest(p.all)?.mid;
  const rows = list => list.map(([label, r, sub]) => ({ label, r, sub }));

  const findings = card({ eyebrow: 'Findings', title: 'What stands out', cls: 'span-2',
    summary: `From ${games(o.games)}. A pattern needs at least 5 games behind it before it shows. These are patterns, not proof of cause.` },
  o.findings.length ? el('div', { class: 'findings' }, o.findings.map(([kind, text]) => {
    const tone = TONES[kind] ?? 'info', n = text.match(/(\d+)\s+(?:games|matches)/)?.[1];
    return el('div', { class: `finding tone-${tone}` }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, GLYPHS[tone]),
      el('div', {}, el('b', {}, LABELS[kind] ?? kind, n ? el('small', {}, `n=${n}`) : null), el('p', {}, text)));
  })) : empty('Nothing stands out yet.', 'Findings appear as more matches come in.'));

  const form = card({ eyebrow: 'Form', title: 'Streaks and recent form', cls: 'span-2', summary: `${s.current ? `You're on ${plural(s.current, s.current_won ? 'win' : 'loss', s.current_won ? 'wins' : 'losses')} in a row.` : ''} Longest run: ${plural(s.longest_win, 'win')}${upTo(s.longest_win, s.longest_win_max, 'wins')}. A match without a result ends a run.` },
    el('div', { class: 'tiles six' },
      tile('Current streak', s.current ? `${s.current} ${s.current_won ? 'won' : 'lost'}` : '–', null, { tone: s.current ? (s.current_won ? 'good' : 'bad') : null }),
      tile('Longest winning run', String(s.longest_win || '–'), upToSub(s.longest_win, s.longest_win_max, 'wins')),
      tile('Longest losing run', String(s.longest_loss || '–'), upToSub(s.longest_loss, s.longest_loss_max, 'losses')),
      tile('Last 10', rateText(p.last_ten), sampleText(honest(p.last_ten).n)), tile('This week', rateText(p.this_week), sampleText(honest(p.this_week).n)),
      tile('Week before', rateText(p.last_week), honest(p.last_week).n ? sampleText(honest(p.last_week).n) : 'no games')),
    c?.streak?.length > 1 ? [el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Runs of wins and losses, oldest to newest')), streakChart(c.streak, { height: 120 })] : null);

  // Weekday × hour, from every match (local time). Unknown results widen each cell's range.
  const grid = {}, hours = new Set();
  for (const g of state.data.games) {
    const at = new Date(g.started_at); if (isNaN(at)) continue;
    const dow = (at.getDay() + 6) % 7, band = Math.floor(at.getHours() / 3); hours.add(band);
    const cell = grid[`${dow}.${band}`] ??= { games: 0, wins: 0, losses: 0, unknown: 0 };
    cell.games++; g.won === true ? cell.wins++ : g.won === false ? cell.losses++ : cell.unknown++;
  }
  for (const v of Object.values(grid)) { v.low = v.wins / v.games; v.high = (v.wins + v.unknown) / v.games; v.rate = v.unknown ? null : v.low; v.mid = (v.low + v.high) / 2; }
  const bands = [...hours].sort((a, b) => a - b).map(b => ({ key: b, label: `${String(b * 3).padStart(2, '0')}–${String(b * 3 + 3).padStart(2, '0')}` }));
  const when = card({ eyebrow: 'When', title: 'Day and time', cls: 'span-2', summary: whenSummary(grid, base) },
    heatKey(),
    heatGrid({ rows: DAYS.map((d, i) => ({ key: i, label: d })).filter(r => bands.some(b => grid[`${r.key}.${b.key}`])), cols: bands, label: 'Win rate by weekday and time of day',
      cell: (r, b) => { const v = grid[`${r.key}.${b.key}`]; return v && { n: v.games, mid: v.mid, text: shortRate(v), tip: rateTip(`${r.label} ${b.label}:00`, v, base) }; } }),
    note('Times are your PC\'s local time. Each square is three hours.'),
    tableView([{ head: 'Hour', cell: x => `${String(x.hour).padStart(2, '0')}:00` }, { head: 'Games', num: true, cell: x => honest(x).n }, { head: 'Win rate', num: true, cell: rateText }, { head: 'Range', cell: rangeDot }], o.times.hours, 'By hour as a table'),
    tableView([{ head: 'Day', cell: x => x.day }, { head: 'Games', num: true, cell: x => honest(x).n }, { head: 'Win rate', num: true, cell: rateText }, { head: 'Range', cell: rangeDot }], o.times.days, 'By weekday as a table'));

  const lengths = card({ eyebrow: 'Match length', title: 'How long games go', summary: 'Win rate by match length.' }, rangeRows(o.lengths.map(x => ({ label: x.band, r: x, sub: x.damage != null ? `${num(x.damage)} dmg` : null })), { base }));
  const tilt = card({ eyebrow: 'Momentum', title: 'After a win or a loss',
    summary: tiltSummary(t) },
  rangeRows(rows([['After a win', t.after_win], ['After a loss', t.after_loss], ['First three of a session', t.first_three], ['Later in a session', t.later]]), { base }),
  note('Games that follow within 45 minutes of another.'));

  const sessions = o.sessions.length ? card({ eyebrow: 'Sessions', title: 'Your sessions', cls: 'span-2', summary: 'A session is a run of games with less than 45 minutes between them. Newest on the right.' },
    legend([['win', 'Won'], ['loss', 'Lost'], ['dim', 'No result']]),
    columns({ rows: [...o.sessions].reverse(), stack: [{ get: x => x.wins, cls: 'win' }, { get: x => x.losses, cls: 'loss' }, { get: x => x.played - x.wins - x.losses, cls: 'dim' }],
      label: x => date(x.start), tip: x => [`${day(x.start)}`, `${plural(x.played, 'game')}: ${x.wins} won, ${x.losses} lost, ${x.played - x.wins - x.losses} no result`, `Win rate ${rateText(x)}`, `${num(x.damage)} damage a game`], height: 170 }),
    tableView([{ head: 'Started', cell: x => day(x.start) }, { head: 'Games', num: true, cell: x => x.played }, { head: 'Won', num: true, cell: x => x.wins }, { head: 'Lost', num: true, cell: x => x.losses },
      { head: 'Win rate', num: true, cell: rateText }, { head: 'Damage', num: true, cell: x => num(x.damage) }], o.sessions)) : null;

  const fight = h ? card({ eyebrow: 'Habits', title: 'How you fight', cls: 'span-2', summary: `Averages over the reviews of your last ${games(h.matches)} with a replay. Open any match for its own breakdown.` },
    el('div', { class: 'tiles seven' }, tile('Damage taken', num(h.taken), 'per match'), tile('Time alive', pct(h.alive_share), 'of each match'),
      tile('Nearest teammate', h.ally_gap_m == null ? '–' : `${Math.round(h.ally_gap_m)} m`, 'on average'), tile('Died far from help', `${h.died_alone} of ${h.died}`, 'over 120 m from a teammate', { tone: h.died && h.died_alone / h.died > .4 ? 'bad' : null }),
      tile('After the first hit', h.lasted_after_first_hit == null ? '–' : `${Math.round(h.lasted_after_first_hit)} s`, 'until you died'), tile('Fights', `${h.fights_ahead}–${h.fights_behind}`, `ahead–behind of ${h.fights}`),
      tile('Hit range', h.hit_range_m == null ? '–' : `${h.hit_range_m} m`, h.hit_range_won_m != null && h.hit_range_lost_m != null ? `${h.hit_range_won_m} m in wins, ${h.hit_range_lost_m} m in losses` : 'middle distance of your hits')),
    el('div', { class: 'two', style: 'margin-top:20px' },
      el('div', {}, el('h3', {}, 'Who hurts you'), hbars(h.taken_by.map(([tank, v]) => ({ label: tank, value: v, text: pct(v), cls: 'enemy', tip: [tank, `${pct(v)} of the damage you take`] })))),
      el('div', {}, el('h3', {}, 'The first kill'), rangeRows(rows([['Your team got it', h.first_kill.ours], ['The enemy got it', h.first_kill.theirs]]), { base }),
        el('h3', { style: 'margin-top:20px' }, 'Squad or solo'), rangeRows(rows([['In a squad', o.squad.squad], ['Alone', o.squad.solo]]), { base })))) : null;

  const keystones = o.keystones.length ? card({ eyebrow: 'Main talents', title: 'Your main talents', cls: 'span-2', summary: 'Your main talent is in every replay, so this works without saved builds. Open one to see how it does against each enemy tank.' },
    rangeRows(o.keystones.map(k => ({ label: k.name, sub: k.tank_name, r: k }))),
    ...o.keystones.map(k => el('details', { class: 'table-view' }, el('summary', {}, `${k.name} on ${k.tank_name}, against each enemy tank`),
      rangeRows(k.against.map(x => ({ label: x.tank, r: x, sub: x.damage != null ? `${num(x.damage)} dmg` : null })), { base: honest(k)?.mid })))) : null;

  const kills = card({ eyebrow: 'Kills and deaths', title: 'What kills you and what you kill', cls: 'span-2', summary: `From replays: you died ${plural(o.killers.deaths, 'time')} and got ${plural(o.killers.kills, 'kill')}.` },
    el('div', { class: 'three' },
      el('div', {}, el('h3', {}, 'What kills you'), hbars(o.killers.killed_by_tank.slice(0, 8).map(([x, n]) => ({ label: x, value: n, text: String(n), cls: 'enemy' })))),
      el('div', {}, el('h3', {}, 'Who kills you'), hbars(o.killers.killed_by_player.slice(0, 8).map(([x, n]) => ({ label: x, value: n, text: String(n), cls: 'enemy' })))),
      el('div', {}, el('h3', {}, 'What you kill'), hbars(o.killers.you_killed_tank.slice(0, 8).map(([x, n]) => ({ label: x, value: n, text: String(n), cls: 'ally' }))))));

  return [el('div', { class: 'grid' }, findings, shotStatsCard(shotStats), abilityImpactCard(abilityStats), crossCard(cross), compositionsCard(comps), spottingCard(cross), statesCard(cross), activationsCard(acts), form, versus(community), when, tilt, lengths, sessions, fight, keystones, kills)];
}

function abilityImpactCard(ab) {
  if (!ab) return null;
  const s = ab.siege ?? {}, m = ab.mines ?? {}, t = ab.terrapin ?? {};
  if (!s.matches && !m.matches && !t.matches) return null;
  return card({ eyebrow: 'Signature abilities', title: 'Ability damage & duration across matches', cls: 'span-2',
    summary: `Across your replays: Arbalest Siege (${plural(s.matches ?? 0, 'match', 'matches')}), Fortis Mines (${plural(m.matches ?? 0, 'match', 'matches')}), and Terrapin Armored Shell (${plural(t.matches ?? 0, 'match', 'matches')}).` },
    el('div', { class: 'three' },
      el('div', {},
        el('h3', {}, 'Arbalest — Siege Shot'),
        s.matches ? el('div', { class: 'tiles two-up' },
          tile('Total damage', num(s.damage), `${num(s.hits)} / ${num(s.shots)} hit`),
          tile('Avg / max hit', s.avg_damage != null ? num(s.avg_damage) : '–', s.max_hit ? `max ${num(s.max_hit)}` : null),
          tile('Bounced / missed', `${num(s.bounces)} / ${num(s.misses)}`, `${num(s.player_games)} player-games`),
          tile('Windups / cancels', `${num(s.windups)} / ${num(s.cancels)}`, `${num(s.boosts)} boosts`))
          : empty('No Siege shots yet.')),
      el('div', {},
        el('h3', {}, 'Fortis — Mines (estimated)'),
        m.matches ? el('div', { class: 'tiles two-up' },
          tile('Est. damage', num(m.est_damage), m.avg_damage_per_cast != null ? `${num(m.avg_damage_per_cast)} avg / cast` : null),
          tile('Est. hits', num(m.est_hits), `${num(m.track_breaks)} track breaks`),
          tile('Mines deployed', num(m.deployed), `${num(m.casts)} casts`),
          tile('Player-games', num(m.player_games), `${plural(m.matches, 'match', 'matches')}`))
          : empty('No Fortis mines yet.')),
      el('div', {},
        el('h3', {}, 'Terrapin — Armored Shell'),
        t.matches ? el('div', { class: 'tiles two-up' },
          tile('Median duration', t.median_duration_s != null ? `${t.median_duration_s.toFixed(1)} s` : '–', t.avg_duration_s != null ? `avg ${t.avg_duration_s.toFixed(1)} s` : null),
          tile('Range', t.min_duration_s != null && t.max_duration_s != null ? `${t.min_duration_s.toFixed(1)}–${t.max_duration_s.toFixed(1)} s` : '–', `${(t.total_active_s ?? 0).toFixed(1)} s total`),
          tile('Full / broken early', `${num(t.full_timer)} / ${num(t.broken_early)}`, `${num(t.casts)} casts`),
          tile('HP lost active', num(t.damage_taken_active), `${num(t.hits_taken_active)} hits taken`))
          : empty('No Terrapin casts yet.'))),
    note('Arbalest Siege damage and Terrapin Armored Shell active-to-cooldown duration come directly from replay cues and tags. Fortis mine hits are proximity estimates (unmatched enemy damage within 12 m of an armed mine).'));
}

function shotStatsCard(sa) {
  if (!sa?.total) return null;
  const ov = sa.overall ?? {};
  const cols = [
    { head: 'Group', cell: r => r.label },
    { head: 'Fired', num: true, cell: r => num(r.fired) },
    { head: 'Hit %', num: true, cell: r => pct(r.hit_rate) },
    { head: 'Bounce %', num: true, cell: r => r.bounce_on_target != null ? pct(r.bounce_on_target) : '–' },
    { head: 'Avg range', num: true, cell: r => r.avg_dist_m != null ? `${r.avg_dist_m} m` : '–' },
  ];
  return card({ eyebrow: '3D ballistics · holistic view', title: 'Shells, elevation, angle & context', cls: 'span-2',
    summary: `Across ${plural(sa.matches, 'match', 'matches')} (${sa.matches_3d} with full 3D trajectory, ${num(sa.total)} shells, ${num(sa.exact_blocked)} exact shell-matched blocks, ${num(sa.mines)} mines, ${num(sa.missiles)} missiles).` },
    el('div', { class: 'tiles four' },
      tile('Overall hit rate', pct(ov.hit_rate), `${num(ov.hits)} / ${num(ov.fired)}`),
      tile('Bounce rate', ov.bounce_on_target != null ? pct(ov.bounce_on_target) : '–', `${num(ov.bounces)} blocked/stopped`),
      tile('Over/under misses', num(sa.over_miss_count), '≥3 m vertical gap'),
      tile('Your shells', sa.you?.fired ? pct(sa.you.hit_rate) : '–', sa.you?.fired ? `${sa.you.hits} / ${sa.you.fired}` : 'reprocess for 3D')),
    sa.insights?.length ? el('ul', { class: 'lessons' }, sa.insights.map(t => el('li', {}, t))) : null,
    el('div', { class: 'two', style: 'margin-top:14px' },
      sa.by_part?.length ? el('div', {}, el('h3', {}, 'Turret vs. Hull vs. Tracks'), table(cols, sa.by_part, { dense: true })) : null,
      sa.by_panel?.length ? el('div', {}, el('h3', {}, 'By individual armor panel'), table(cols, sa.by_panel.slice(0, 10), { dense: true })) : null),
    el('div', { class: 'two', style: 'margin-top:14px' },
      sa.by_elevation?.length ? el('div', {}, el('h3', {}, 'By elevation'), table(cols, sa.by_elevation, { dense: true })) : null,
      sa.by_angle?.length ? el('div', {}, el('h3', {}, 'By armor angle'), table(cols, sa.by_angle, { dense: true })) : null),
    el('div', { class: 'two', style: 'margin-top:14px' },
      sa.by_ammo?.length ? el('div', {}, el('h3', {}, 'By shell type'), table(cols, sa.by_ammo.slice(0, 8), { dense: true })) : null,
      sa.by_spotted?.length ? el('div', {}, el('h3', {}, 'Spotted vs. unspotted'), table(cols, sa.by_spotted, { dense: true })) : null),
    sa.panel_elev?.length ? tableView([
      { head: 'Armor part', cell: r => r.part }, { head: 'Elevation', cell: r => r.elev },
      { head: 'Fired', num: true, cell: r => num(r.fired) }, { head: 'Hit %', num: true, cell: r => pct(r.hit_rate) },
      { head: 'Bounce %', num: true, cell: r => r.bounce_on_target != null ? pct(r.bounce_on_target) : '–' },
    ], sa.panel_elev, 'Armor part × elevation matrix') : null,
    sa.elev_range?.length ? tableView([
      { head: 'Elevation', cell: r => r.elev }, { head: 'Range', cell: r => r.range },
      { head: 'Fired', num: true, cell: r => num(r.fired) }, { head: 'Hit %', num: true, cell: r => pct(r.hit_rate) },
      { head: 'Bounce %', num: true, cell: r => r.bounce_on_target != null ? pct(r.bounce_on_target) : '–' },
    ], sa.elev_range, 'Elevation × range matrix') : null);
}

function whenSummary(grid, base) {
  const cells = Object.entries(grid).filter(([, v]) => v.games >= 5);
  if (cells.length < 2) return 'Win rate by weekday and three-hour block. Few games in each square yet, so treat it as a hint.';
  const [bk, best] = cells.reduce((a, b) => b[1].mid > a[1].mid ? b : a), [, worst] = cells.reduce((a, b) => b[1].mid < a[1].mid ? b : a);
  const [d, b] = bk.split('.').map(Number);
  return `Your best block with 5 or more games is ${DAYS[d]} ${String(b * 3).padStart(2, '0')}:00–${String(b * 3 + 3).padStart(2, '0')}:00 (${pointsText(points(best.mid, base))}, n=${best.games}); your worst is ${pointsText(points(worst.mid, base))}.`;
}
function tiltSummary(t) {
  const w = honest(t.after_win), l = honest(t.after_loss);
  if (!w?.n || !l?.n) return 'How a win or a loss carries into the next game.';
  const diff = Math.round((w.mid - l.mid) * 100);
  return diff > 5 ? `You win about ${diff} points more after a win than after a loss. A short break after a loss may help.` : diff < -5 ? `Oddly, you do better after a loss (${-diff} points). Losses seem to focus you.` : 'A loss doesn\'t seem to carry into your next game.';
}

// "up to 23 if the unknowns were wins", only when counting unknowns changes the run.
const upTo = (run, max, what) => max != null && max !== run ? ` (up to ${max} if the unknowns were ${what})` : '';
const upToSub = (run, max, what) => max != null && max !== run ? `up to ${max} if the unknowns were ${what}` : null;

// Your win range on each tank you've played 3+ times against TyrStats' overall rate for it.
function versus(community) {
  const theirs = new Map((community?.tanks?.overall ?? []).filter(r => r.win_rate != null).map(r => [r.tank, r]));
  if (!community?.on || !theirs.size) return null;
  const mine = (state.data?.tanks ?? []).filter(r => r.games >= 3 && theirs.has(r.key))
    .map(r => { const o = theirs.get(r.key), h = honest(r); return { r, o, h, diff: points(h.mid, o.win_rate) }; })
    .sort((a, b) => b.h.n - a.h.n);
  const lead = mine.filter(x => !few(x.h.n)).sort((a, b) => b.diff - a.diff)[0];
  return card({ eyebrow: 'Community', title: 'Community vs you', cls: 'span-2',
    summary: mine.length ? `${lead ? `Against other players you stand out most on ${lead.r.name} (${pointsText(lead.diff)}). ` : ''}The diamond is the TyrStats overall rate for that tank; points compare it with the middle of your range.`
      : 'Play a tank 3 or more times to compare it with other players.' },
  mine.length ? [legend([['me', 'You (range and middle)', 'band'], ['ink', 'TyrStats', 'diamond']]),
    rangeRows(mine.map(x => ({ label: x.r.name, r: x.r, sub: `TyrStats ${pct(x.o.win_rate)} · ${pointsText(x.diff)}${few(x.h.n) ? ' · few games' : ''}` })), { compare: row => theirs.get(row.r.key)?.win_rate, compareLabel: 'TyrStats' }),
    tableView([{ head: 'Tank', cell: x => x.r.name }, { head: 'You', num: true, cell: x => rateText(x.r) }, { head: 'n', num: true, cell: x => x.h.n },
      { head: 'TyrStats', num: true, cell: x => pct(x.o.win_rate) }, { head: 'Their games', num: true, cell: x => num(x.o.games) }, { head: 'Difference', num: true, cell: x => pointsText(x.diff) }], mine)]
    : empty('No tank with 3 games yet.'),
  el('p', { class: 'credit' }, 'Data: TyrStats (community uploads)'));
}

// Every tank in your replays: the other 15 players' winners against losers, and you
// against winners of your tanks (from match samples). Thin groups are faded, and
// groups under the minimum on either side never reach the page.
function crossCard(x) {
  if (!x || !x.decided) return null;
  const shown = list => list.filter(m => m.shown && !m.group && (m.winners.mid != null));
  // Your tanks with 3+ games, only the figures your own replays have (not your spotting or abilities).
  const overall = shown(x.overall), mine = x.by_tank.filter(t => t.games >= 3).map(t => ({ ...t, metrics: shown(t.metrics).filter(m => m.you?.mid != null) })).filter(t => t.metrics.length).slice(0, 3);
  const iso = x.isolation, you = x.your_isolation, states = [['close', 'Within 60 m'], ['between', '60–120 m'], ['isolated', 'Over 120 m']];
  const isoRows = states.filter(([k]) => iso[k].per_10_min != null).map(([k, label]) => ({ label, value: iso[k].per_10_min, text: `${iso[k].per_10_min} · n=${iso[k].deaths}`, cls: k === 'isolated' ? 'loss' : 'win',
    tip: [label, `${iso[k].deaths} destroyed over ${num(iso[k].minutes)} tank-minutes`, you[k].minutes ? `You: ${you[k].deaths} over ${num(you[k].minutes)} min` : 'You: no time here'] }));
  const cells = [
    overall.length ? el('div', {}, el('h3', {}, 'Every tank'), spreadRows(overall, { you: 'You, all tanks' })) : null,
    ...mine.map(t => el('div', {}, el('h3', {}, `${t.tank_name} (${games(t.games)} of yours)`), spreadRows(t.metrics, { you: `You on ${t.tank_name}` }))),
    isoRows.length ? el('div', {}, el('h3', {}, 'Destroyed per 10 minutes, by distance to a teammate'), hbars(isoRows),
      note('Your team\'s tanks only: the replay sends their position all match. Deaths count where the tank was when destroyed.')) : null,
  ].filter(Boolean);
  if (!cells.length && !x.tips?.length) return null;
  return card({ eyebrow: 'Your replays', title: 'Winners against losers', cls: 'span-2',
    summary: `From the other players in your replays: ${num(x.decided)} player-games in ${plural(x.decided_matches, 'match', 'matches')} with a known winner. Each figure needs ${x.min} player-games on each side; under ${x.solid} it's faded. Patterns, not proof of cause.` },
  x.tips?.filter(t => !String(t.kind).startsWith('state')).length ? [el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Tips from your replays')), tipList(x.tips.filter(t => !String(t.kind).startsWith('state')))] : null,
  cells.length ? [el('div', { class: 'sub-head', style: 'margin-top:16px' }, spreadKey()), el('div', { class: 'cross-split' }, cells)] : null,
  note('Position, spotting and ability figures use your own team, the side the replay sends in full; damage and deaths use all 16 players. Phases count from when the match began. Your spotting and ability timing aren\'t in your own replays, so they show only for others.'));
}

// What the replay's own state data adds: time in a bush, standing still, precision aim, gun
// reloading, ability energy and modules knocked out. Your own team only (every state is sent for it).
function statesCard(x) {
  if (!x || !x.decided) return null;
  const shown = list => list.filter(m => m.group === 'states' && m.shown && m.winners.mid != null);
  const overall = shown(x.overall);
  const mine = x.by_tank.filter(t => t.games >= 3).map(t => ({ ...t, metrics: shown(t.metrics).filter(m => m.you?.mid != null) })).filter(t => t.metrics.length).slice(0, 3);
  const tips = x.tips?.filter(t => String(t.kind).startsWith('state')) ?? [];
  if (!overall.length && !mine.length && !tips.length) return null;
  const cells = [
    overall.length ? el('div', {}, el('h3', {}, 'Every tank'), spreadRows(overall, { you: 'You, all tanks' })) : null,
    ...mine.map(t => el('div', {}, el('h3', {}, `${t.tank_name} (${games(t.games)} of yours)`), spreadRows(t.metrics, { you: `You on ${t.tank_name}` }))),
  ].filter(Boolean);
  return card({ eyebrow: 'Replay states', title: 'States and energy: winners against losers', cls: 'span-2',
    summary: `How long tanks sat in a bush, stood still, reloaded, held ability energy and lost modules, for the other players in your replays. Each figure needs ${x.min} player-games on each side; under ${x.solid} it's faded. Patterns, not proof of cause.` },
  tips.length ? [el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Tips')), tipList(tips)] : null,
  cells.length ? [el('div', { class: 'sub-head', style: 'margin-top:16px' }, spreadKey()), el('div', { class: 'cross-split' }, cells)] : null,
  note('Your own team only: the replay sends its tags all match, and an enemy shows only while seen. Modules knocked out come from the game\'s crit cues. Your own recording is in these figures too.'));
}

// Spotting, across matches: assist, enemies spotted and time spotted for winners, losers and you,
// all tanks and then each of your tanks (same class when a tank has too few games).
function spottingCard(x) {
  if (!x || !x.decided) return null;
  const shown = list => list.filter(m => m.group === 'spotting' && m.shown && m.winners.mid != null);
  const overall = shown(x.overall);
  const mine = x.by_tank.filter(t => t.games >= 3).map(t => ({ ...t, metrics: shown(t.metrics).filter(m => m.you?.mid != null) })).filter(t => t.metrics.length).slice(0, 4);
  const spots = x.tips?.filter(t => String(t.kind).startsWith('spot')) ?? [];
  if (!overall.length && !mine.length && !spots.length) return null;
  const cells = [
    overall.length ? el('div', {}, el('h3', {}, 'Every tank'), spreadRows(overall, { you: 'You, all tanks' })) : null,
    ...mine.map(t => el('div', {}, el('h3', {}, `${t.tank_name} (${games(t.games)} of yours)`), spreadRows(t.metrics, { you: `You on ${t.tank_name}` }))),
  ].filter(Boolean);
  return card({ eyebrow: 'Spotting', title: 'Spotting: winners against losers', cls: 'span-2',
    summary: `Spotting wins fights: assist, enemies spotted and time spent spotted, for the other players in your replays against you. Each figure needs ${x.min} player-games on each side; under ${x.solid} it's faded.` },
  spots.length ? [el('div', { class: 'sub-head' }, el('div', { class: 'eyebrow' }, 'Spotting tips')), tipList(spots)] : null,
  cells.length ? [el('div', { class: 'sub-head', style: 'margin-top:16px' }, spreadKey()), el('div', { class: 'cross-split' }, cells)] : null,
  note('Spotting assist is the scoreboard number. Enemies spotted, first spot and assisted damage are estimates matched on time and amount from the replay\'s running totals, so older replays need a re-import. Time spotted uses your own team only, since your own spotted state is never in your replay.'));
}

// Separate category: how often components & abilities activate across both teams.
function activationsCard(a) {
  if (!a || (!a.components?.length && !a.abilities?.length)) return null;
  const topLabel = list => list?.length ? list.map(([t, n]) => `${t} (${num(n)})`).join(', ') : '–';
  return card({ eyebrow: 'Separate · both teams', title: 'Component & ability activations', cls: 'span-2',
    summary: `Across ${plural(a.matches, 'match', 'matches')} with replay cue data. Tracked separately from clean scoreboard stats, comparing your team and the enemy team.` },
  a.components?.length ? [
    el('h3', {}, 'Components that send activation cues'),
    tableView([
      { head: 'Component', cell: x => x.name },
      { head: 'Total', num: true, cell: x => num(x.total) },
      { head: 'Your team', num: true, cell: x => num(x.ally_total) },
      { head: 'Enemy team', num: true, cell: x => num(x.enemy_total) },
      { head: 'Equipped', num: true, cell: x => x.equipped != null ? num(x.equipped) : '–' },
      { head: 'Per equipped', num: true, cell: x => x.per_equipped != null ? x.per_equipped.toFixed(1) : '–' },
      { head: 'Most used on', cell: x => topLabel(x.top_tanks) },
    ], a.components, 'Component activations', { open: true }),
  ] : null,
  a.abilities?.length ? [
    el('div', { class: 'sub-head', style: 'margin-top:14px' }, el('h3', {}, 'Abilities (one count per cast)')),
    hbars(a.abilities.slice(0, 10).map(x => ({
      label: x.name, value: x.total,
      text: `${num(x.total)} (${x.per_match}/match)`,
      cls: x.ally_total >= x.enemy_total ? 'ally' : 'enemy',
      tip: [x.name, `Total ${num(x.total)} across ${plural(x.matches, 'match', 'matches')}`, `Your team: ${num(x.ally_total)} · Enemy team: ${num(x.enemy_total)}`, `Most used on: ${topLabel(x.top_tanks)}`],
    }))),
    tableView([
      { head: 'Ability', cell: x => x.name },
      { head: 'Total', num: true, cell: x => num(x.total) },
      { head: 'Your team', num: true, cell: x => num(x.ally_total) },
      { head: 'Enemy team', num: true, cell: x => num(x.enemy_total) },
      { head: 'Per match', num: true, cell: x => x.per_match.toFixed(1) },
      { head: 'Most used on', cell: x => topLabel(x.top_tanks) },
    ], a.abilities, 'Every ability as a table'),
  ] : null,
  note(`${a.passive_distinct ? `${a.passive_distinct} other equipped components (${num(a.passive_equipped)} loadouts) do not emit activation cues in replays — they apply passive stat changes and aren't shown as zero. ` : ''}Counts cover both teams directly from the replay's gameplay cues.`));
}

// Team composition: how Light, Medium and Heavy tank counts affect the result.
const CLASS_LIST = ['Light', 'Medium', 'Heavy'];

function compositionsCard(c) {
  if (!c || !c.matches) return null;
  const edge = (c.by_class_edge ?? []).filter(x => x.games);
  // One plain sentence for the strongest signal, hedged when few matches back it.
  const lead = edge.filter(x => x.games >= 12 && x.rate != null).sort((a, b) => Math.abs(b.rate - 0.5) - Math.abs(a.rate - 0.5))[0];
  const verdict = lead
    ? `Teams with more ${lead.class} tanks than the other side won ${pct(lead.rate)} of those ${lead.games} matches${lead.games < 30 ? ' (a small sample)' : ''}.`
    : 'Not enough matches yet to say whether any class makes a difference.';
  const edgeBars = edge.map(x => ({
    label: `More ${x.class}`, value: x.rate ?? 0, text: `${pct(x.rate)} · ${x.wins} of ${x.games}`,
    cls: (x.rate ?? 0.5) >= 0.5 ? 'ally' : 'enemy',
    tip: [`One team had more ${x.class} tanks`, `That team won ${x.wins} of ${x.games} matches (${pct(x.rate)})`, `Winners averaged ${x.avg_win} ${x.class}, losers ${x.avg_loss}`],
  }));
  const lineups = (c.lineups ?? []).slice(0, 6);
  const edgeBlock = el('div', {}, el('h3', {}, 'When one team had more of a class'), hbars(edgeBars, { empty: 'No match had a different mix on each side yet.' }));
  const lineupBlock = lineups.length ? el('div', {}, el('h3', {}, 'Most common lineups'),
    table([
      { head: 'Light-Medium-Heavy', cell: x => x.label },
      { head: 'Won', num: true, cell: x => pct(x.rate) },
      { head: 'Record', num: true, cell: x => `${x.wins}–${x.games - x.wins}` },
    ], lineups, { dense: true })) : null;

  // Win rate by how many tanks of a class a team fielded: one compact grid instead of three charts.
  const counts = ['0', '1', '2', '3', '4+'];
  const countRows = CLASS_LIST.map(cls => ({ cls, by: new Map((c.by_count?.[cls] ?? []).map(r => [r.count, r])) })).filter(r => r.by.size);
  const countBlock = countRows.length ? el('div', {}, el('h3', {}, 'Win rate by number of tanks of a class'),
    table([{ head: 'Class', cell: r => r.cls },
      ...counts.map(k => ({ head: k, num: true, cell: r => { const x = r.by.get(k); return x ? `${pct(x.rate)} (${x.games})` : '–'; } }))], countRows, { dense: true })) : null;

  // Your lobbies next to everyone on TyrStats, one row per class.
  const mine = new Map((c.by_class_stats ?? []).map(x => [x.class, x]));
  const theirs = new Map((c.community?.classes ?? []).map(x => [x.class, x]));
  const outRows = CLASS_LIST.filter(k => mine.has(k) || theirs.has(k)).map(k => ({ cls: k, a: mine.get(k), b: theirs.get(k) }));
  const both = (x, k) => `${x.a?.[k] != null ? num(x.a[k]) : '–'}${theirs.size ? ` / ${x.b?.[k] != null ? num(x.b[k]) : '–'}` : ''}`;
  const outBlock = outRows.length ? el('div', {},
    el('h3', {}, theirs.size ? 'Output per class: your lobbies / all TyrStats players' : 'Output per class in your lobbies'),
    table([
      { head: 'Class', cell: x => x.cls },
      { head: 'Damage', num: true, cell: x => both(x, 'avg_damage') },
      { head: 'Blocked', num: true, cell: x => both(x, 'avg_blocked') },
      { head: 'Assist', num: true, cell: x => both(x, 'avg_assist') },
      ...(theirs.size ? [{ head: 'TyrStats win rate', num: true, cell: x => pct(x.b?.win_rate) }, { head: 'Picked', num: true, cell: x => pct(x.b?.pick_share) }] : []),
    ], outRows, { dense: true })) : null;

  const maps = c.community?.by_map ?? [];
  const mapBlock = maps.length ? el('div', {}, el('h3', {}, 'Heavy against Light, by map (TyrStats)'),
    table([
      { head: 'Map', cell: x => x.map },
      { head: 'Heavy', num: true, cell: x => pct(x.heavy) },
      { head: 'Medium', num: true, cell: x => pct(x.medium) },
      { head: 'Light', num: true, cell: x => pct(x.light) },
      { head: 'Heavy minus Light', num: true, cell: x => `${x.heavy_vs_light >= 0 ? '+' : ''}${(x.heavy_vs_light * 100).toFixed(1)} pts` },
    ], maps, { dense: true })) : null;

  const myRows = CLASS_LIST.slice().reverse().flatMap(cls => {
    const row = c.yours?.[cls]; if (!row) return [];
    return [['more', `More ${cls}`], ['even', `Equal ${cls}`], ['fewer', `Fewer ${cls}`]]
      .filter(([k]) => row[k]?.games)
      .map(([k, label]) => ({ label, r: row[k], sub: sampleText(honest(row[k]).n) }));
  });
  const grid = (...blocks) => { const b = blocks.filter(Boolean); return b.length ? el('div', { class: b.length > 1 ? 'two' : '', style: 'margin-top:14px' }, b) : null; };
  return card({ eyebrow: 'Team makeup', title: 'Does the Light, Medium, Heavy mix decide matches?', cls: 'span-2',
    summary: `${verdict} Based on ${plural(c.matches, 'finished match', 'finished matches')} where every tank is known${c.skipped ? ` (${c.skipped} left out for an unknown tank)` : ''}; both teams count, so the baseline is exactly 50%.` },
  grid(edgeBlock, lineupBlock),
  grid(countBlock, outBlock),
  grid(mapBlock, myRows.length ? el('div', {}, el('h3', {}, 'Your own record by class balance'), rangeRows(myRows)) : null),
  note('A pattern in the numbers is not proof of cause: stronger players may simply pick certain tanks. Your own record shows a range whenever a result is unknown.'));
}
