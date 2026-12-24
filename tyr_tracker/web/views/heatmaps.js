// Heatmaps: where you die, where you spend time, where the teams meet, where you get hurt.
import { el, get, state, show, num, clock, games, plural, pct, showTip, hideTip, table, tipOn, few } from '../core.js';
import { card, segmented, picker, empty, note } from '../ui.js';
import { hbars, legend } from '../charts.js';
import { loadImage, plot, drawRoutes, drawHeat, drawSquares, dot, cross, ramp, hitAt } from '../maps.js';

const SHOW = [['deaths', 'Deaths'], ['time', 'Time spent'], ['met', 'Teams met'], ['hurt', 'Damage taken'], ['fights', 'Fights']];
const WHO = { me: 'You', ally: 'Your team', enemy: 'Enemies', all: 'Everyone' };
const RESULT_NAME = { win: 'wins', loss: 'losses', none: 'matches with no result' };
// Result choices with how many of this map's matches (for the chosen tank) each holds. No result
// only shows when some match has no known winner, or while it is the chosen filter.
const resultOptions = (n, now) => [['', n ? `All (${n.all})` : 'All'], ['win', n ? `Wins (${n.win})` : 'Wins'], ['loss', n ? `Losses (${n.loss})` : 'Losses'],
  ...(n?.none || now === 'none' ? [['none', `No result (${n?.none ?? 0})`, 'Matches with no known winner: your replay stopped early or Tyr\'s log has no result']] : [])];

export default async function heatmaps(asked) {
  const d0 = state.data, heat = state.heat, C = state.colors;
  // Games per map for this tank and result, most first; without it, the maps with deaths.
  const counts = await get('/api/heat-maps', { tank: heat.tank, result: heat.result }).catch(() => null);
  // This one reads the review of every match, which takes seconds the first time, so the map doesn't wait for it.
  const summary = el('div', { class: 'side-stack' }, note('Reading all your matches…'));
  const readAll = () => get('/api/death-summary', { tank: heat.tank, result: heat.result }).then(s => summary.replaceChildren(...[summaryCard(s)].filter(Boolean)), () => summary.replaceChildren());
  // With the Deaths layer on, open on the map where you died most; otherwise the most played.
  const byDeaths = heat.show === 'deaths' && counts?.some(x => x.deaths != null);
  const known = counts ? [...counts].sort((a, b) => (byDeaths ? (b.deaths ?? 0) - (a.deaths ?? 0) : 0) || b.games - a.games) : d0.death_maps.map(m => ({ map: m, games: null }));
  const withGames = known.filter(x => x.games == null || x.games > 0);
  const map = asked ?? withGames[0]?.map ?? d0.death_maps[0];
  if (map) readAll();
  if (!map) return [card({ eyebrow: 'Heatmaps', title: 'Where you die' }, empty('No deaths recorded yet.', 'They appear after your first match with a replay.'))];
  const listed = withGames.some(x => x.map === map) ? withGames : [...withGames, known.find(x => x.map === map) ?? { map, games: 0 }];
  const tally = await get('/api/heat-results', { map, tank: heat.tank }).catch(() => null);
  const mapPicker = picker('Map', listed.map(x => ({ key: x.map, name: x.games == null ? x.map : byDeaths ? `${x.map} (${plural(x.deaths ?? 0, 'death')}, ${games(x.games)})` : `${x.map} (${x.games})` })), map, m => show('deaths', m));
  const option = list => list.map(([key, name]) => ({ key, name }));
  const setFilter = key => value => { heat[key] = value; show('deaths', map); };
  const filters = count => el('div', { class: 'tools filterbar' }, mapPicker,
    picker('Your tank', option([['', 'Any tank'], ...d0.played_tanks]), heat.tank, setFilter('tank')),
    segmented('Result', resultOptions(tally, heat.result), heat.result, setFilter('result'), { small: true }), count != null ? el('span', { class: 'count' }, count) : null);
  const hereGames = counts ? (known.find(x => x.map === map)?.games ?? 0) : null;
  if (hereGames === 0) {
    const other = withGames.find(x => x.map !== map);
    const what = [heat.tank && (d0.played_tanks.find(([k]) => k === heat.tank)?.[1] ?? heat.tank), heat.result && RESULT_NAME[heat.result]].filter(Boolean).join(', ');
    return [filters('0 games'), el('div', { class: 'grid heat-layout' },
      card({ eyebrow: map, title: 'Nothing to draw here', cls: 'map-card' },
        empty(`No ${map} games with a replay${what ? ` for ${what}` : ''}.`, other ? `${other.map} has the most: ${games(other.games)}.` : 'Remove a filter to see more.'),
        other ? el('div', { class: 'tools', style: 'margin-top:14px' }, el('button', { class: 'act main', type: 'button', onclick: () => show('deaths', other.map) }, `Show ${other.map}`)) : null),
      summary)];
  }
  const teams = ['met', 'hurt', 'fights'].includes(heat.show), inTime = heat.show === 'time';
  const [d, tm] = await Promise.all([get('/api/deaths', { map, tank: heat.tank, result: heat.result }), teams ? get('/api/team-map', { map, tank: heat.tank, result: heat.result }) : null]);
  const image = d.fit && await loadImage(d.fit.image);
  const chosen = x => heat.who === 'all' || x.side === heat.who;
  const deaths = d.deaths.filter(chosen), time = d.time.filter(chosen), seconds = time.reduce((sum, c) => sum + c.seconds, 0);
  const set = setFilter;
  const what = teams ? { met: 'where the teams met', hurt: 'where you took damage', fights: 'fights' }[heat.show] : inTime ? `${clock(seconds)} of time spent` : plural(deaths.length, 'death');
  const canvas = el('canvas', { role: 'img', 'aria-label': `${map}: ${what}, ${WHO[heat.who]}${heat.result ? `, ${RESULT_NAME[heat.result]} only` : ''}` });
  let spots = [];
  const draw = () => {
    const p = plot(canvas, [...d.routes.flat(), ...d.deaths.filter(x => x.x != null && x.y != null).map(x => [x.x, x.y])], d.fit, image); drawRoutes(p, d.routes);
    spots = [];
    if (teams) {
      if (heat.show === 'met') drawHeat(p, tm.contact.map(([x, y]) => [x, y, 1]), 1600);
      if (heat.show === 'hurt') drawHeat(p, tm.hurt.map(h => [h.x, h.y, h.amount]), 1600);
      if (p.pictured) drawSquares(p, d.fit);
      if (heat.show === 'hurt') for (const h of tm.hurt) {
        const [px, py] = p.at(h.x, h.y);
        if (h.from) { const [fx, fy] = p.at(...h.from); p.g.strokeStyle = C.enemy; p.g.globalAlpha = .35; p.g.lineWidth = 1.5; p.g.beginPath(); p.g.moveTo(fx, fy); p.g.lineTo(px, py); p.g.stroke(); p.g.globalAlpha = 1; }
        dot(p.g, px, py, 2 + Math.min(3, h.amount / 250), C.me); spots.push({ px, py, h });
      }
      if (heat.show === 'fights') for (const f of tm.fights) {
        const [px, py] = p.at(f.x, f.y), color = f.killed > f.lost ? C.ally : f.lost > f.killed ? C.enemy : C.dim;
        p.g.globalAlpha = .6; dot(p.g, px, py, 3 + 2.2 * Math.sqrt(f.killed + f.lost), color); p.g.globalAlpha = 1; spots.push({ px, py, f });
      }
      return;
    }
    drawHeat(p, inTime ? time.map(c => [c.x, c.y, c.seconds]) : deaths.map(x => [x.x, x.y, 1]), inTime ? 1400 : 1700, inTime ? 0 : 3);
    if (p.pictured) drawSquares(p, d.fit);
    spots = inTime ? [] : deaths.map(x => { const [px, py] = p.at(x.x, x.y); if (x.side === 'me') dot(p.g, px, py, 3.5, C.me); else cross(p.g, px, py, 3, C[x.side] ?? '#fff'); return { px, py, x }; });
  };
  canvas.addEventListener('mousemove', e => {
    const hit = hitAt(canvas, spots, e);
    if (hit?.h) return showTip(e, [`You lost ${num(hit.h.amount)} health`, hit.h.tank ? `${hit.h.exact ? 'From' : 'Likely from'} ${hit.h.tank}` : 'No enemy seen in range', 'Click to open the match']);
    if (hit?.f) return showTip(e, ['A fight', `Your team lost ${hit.f.lost}, the enemy lost ${hit.f.killed}`, 'Click to open the match']);
    hit ? showTip(e, [`${{ me: 'You', ally: 'A teammate', enemy: 'An enemy' }[hit.x.side] ?? 'A player'} in ${hit.x.tank ?? 'an unknown tank'}`, `Died at ${clock(hit.x.t)}${hit.x.square ? ` in ${hit.x.square}` : ''}`, 'Click to open the match']) : hideTip();
  });
  canvas.addEventListener('mouseleave', hideTip);
  canvas.addEventListener('click', e => {
    const hit = hitAt(canvas, spots, e), id = hit?.h?.match_id ?? hit?.f?.match_id ?? hit?.x?.match_id; if (id) { hideTip(); show('match', id); }
  });
  const mine = d.deaths.filter(x => x.side === 'me');
  const byTank = teams && heat.show === 'hurt' ? Object.entries(tm.hurt.reduce((a, h) => { const k = h.tank ?? 'No enemy seen in range'; a[k] = (a[k] ?? 0) + h.amount; return a; }, {})).sort((a, b) => b[1] - a[1]) : [];
  const hurtTotal = byTank.reduce((s, [, v]) => s + v, 0) || 1;
  const key = teams ? { met: ramp('Less contact', 'More contact'), hurt: legend([['me', 'Where you lost health (bigger is more)'], ['enemy', 'Line to the likely source', 'line']]),
    fights: legend([['ally', 'Your team lost fewer'], ['enemy', 'Your team lost more'], ['dim', 'Even']]) }[heat.show]
    : inTime ? ramp('Less time', 'More time') : legend([['me', 'You'], ['ally', 'Your team (cross)', 'cross'], ['enemy', 'Enemy (cross)', 'cross']]);
  const explain = teams ? `From the reviews of your last ${games(tm.matches)} on this map. ${{ met: 'Bright areas are where tanks of the two teams were within 150 m of each other.', hurt: 'The game doesn\'t record who hit whom, so the source is the nearest enemy in range, except killing blows, which are exact.', fights: 'Each circle is a fight, bigger when more tanks died. Click one to open its match.' }[heat.show]}`
    : `From ${games(d.matches)} on this map with a replay.${mine.length < 10 ? ' That\'s too few to call a pattern yet, so treat bright spots as hints.' : ''}`;
  const fitNote = !image ? 'This map isn\'t lined up with the in-game minimap yet, so it may be turned. Pale trails are routes tanks drove.' : d.fit?.approx ? 'This map is lined up from where tanks drove, not yet checked against the in-game minimap, so spots may be off by up to half a square.' : null;
  const count = teams ? (heat.show === 'fights' ? plural(tm.fights.length, 'fight') : heat.show === 'hurt' ? `${num(hurtTotal === 1 ? 0 : hurtTotal)} damage` : plural(tm.contact.length, 'contact')) : inTime ? `${clock(seconds)} recorded` : plural(deaths.length, 'death');
  const top = Math.max(1, ...d.squares.map(s => s.me));

  return [
    filters(count),
    el('div', { class: 'grid heat-layout' },
      card({ eyebrow: map, title: teams ? 'Red against blue' : 'Where you die', cls: 'map-card', summary: explain },
        el('div', { class: 'tools' }, segmented('Show', SHOW, heat.show, set('show'), { small: true }), teams ? null : segmented('Whose', Object.entries(WHO), heat.who, set('who'), { small: true })),
        key, canvas, fitNote ? note(fitNote) : null,
        inTime && heat.who !== 'me' ? note('Other tanks only count while the game was sending you their position, so hidden enemies are missing.') : null),
      el('div', { class: 'side-stack' },
        byTank.length ? card({ eyebrow: 'Sources', title: 'Damage you took here', summary: 'By likely source.' },
          hbars(byTank.map(([tank, v]) => ({ label: tank, value: v, text: pct(v / hurtTotal), cls: 'enemy', tip: [tank, `${num(v)} damage, ${pct(v / hurtTotal)} of what you took here`] })))) : null,
        d.squares.length ? card({ eyebrow: 'Squares', title: 'Most dangerous squares', summary: 'Letters and numbers match Tyr\'s minimap. Time there shows whether a square is risky or just busy.' },
          squareList(d.squares.filter(s => s.me).slice(0, 8), top)) : null,
        summary,
        card({ eyebrow: 'Deaths', title: 'Your deaths', summary: mine.length ? 'Click one to open its match.' : null },
          mine.length ? table([{ head: 'Tank', cell: r => r.tank ?? 'Unknown' }, { head: 'Square', cell: r => r.square ?? '–' }, { head: 'Time', num: true, cell: r => clock(r.t) }], mine, { open: r => show('match', r.match_id), dense: true })
            : empty('You haven\'t died in these matches.')))),
    draw];
}

// Bars only once some square has 3 or more deaths; before that, plain counts say it better.
function squareList(rows, top) {
  const tip = s => [`Square ${s.square}`, `You died here ${plural(s.me, 'time')}`, `You spent ${clock(s.seconds)} here`, `Team deaths ${s.ally}, enemy deaths ${s.enemy}`];
  if (!rows.length) return empty('You haven\'t died in a known square.');
  if (top > 2) return hbars(rows.map(s => ({ label: s.square, value: s.me, text: `${s.me} · ${clock(s.seconds)}`, cls: 'loss', tip: tip(s) })), { max: top });
  return [el('ul', { class: 'counts' }, rows.map(s => el('li', { tabindex: 0, ...tipOn(tip(s)) }, el('b', {}, s.square), el('span', {}, plural(s.me, 'death')), el('small', {}, `${clock(s.seconds)} there`)))),
    note('No square has more than 2 of your deaths yet, so none stands out.')];
}

// Every map at once: when in the match you die, who kills you, how far from your team.
function summaryCard(s) {
  if (!s) return null;
  if (!s.deaths) return card({ eyebrow: 'All maps', title: 'Your deaths everywhere' }, empty('No deaths with a replay for this tank and result.'));
  // "Unknown" buckets (deaths the replay can't place) are drawn muted, so the rows still add up to the total.
  const unknown = r => /^unknown$/i.test(r.name ?? '');
  const bars = (rows, cls, label) => rows?.length ? [el('div', { class: 'eyebrow sub' }, label), hbars(rows.map(r => ({ label: r.name, value: r.deaths, text: `${r.deaths} · ${pct(r.deaths / s.deaths)}`, cls: unknown(r) ? 'dim' : cls,
    tip: [r.name, `${plural(r.deaths, 'death')}, ${pct(r.deaths / s.deaths)} of ${s.deaths}`, ...(unknown(r) ? ['Not known for these deaths'] : [])] })), { max: Math.max(...rows.map(r => r.deaths), 1) })] : null;
  const phase = (s.by_phase ?? []).reduce((a, b) => b.deaths > (a?.deaths ?? -1) ? b : a, null);
  return card({ eyebrow: 'All maps', title: 'Your deaths everywhere',
    summary: `${plural(s.deaths, 'death')} with a replay${phase?.deaths ? `; most in the ${phase.name.toLowerCase()}` : ''}${s.avg_gap_m != null ? `. On average your nearest teammate was ${num(s.avg_gap_m)} m away` : ''}.${few(s.deaths) ? ' Few deaths, so these are hints.' : ''}` },
  bars(s.by_phase, 'loss', 'When in the match'),
  bars((s.by_killer ?? []).slice(0, 6).map(k => ({ name: k.name ?? k.tank ?? 'Unknown', deaths: k.deaths })), 'enemy', 'Killed by'),
  s.by_gap ? bars(s.by_gap, 'ally', 'Nearest teammate when you died') : note('Distance to your team isn\'t known for these deaths.'));
}
