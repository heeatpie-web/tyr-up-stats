// A map briefing: which tank and build to bring, where that tank does well, what kills you.
import { el, get, state, show, drill, copy, games, num, plural, honest, table } from '../core.js';
import { card, picker, empty, note } from '../ui.js';
import { rangeRows, hbars } from '../charts.js';
import { artBehind, loadFiner, plot, drawSquares, shadeSquares } from '../maps.js';
import { sessionCard } from './session.js';

const picked = {};  // the day and session chosen on the session card; kept while you change map or tank

export default async function briefing({ map, tank } = {}) {
  const d = state.data;
  if (map === undefined && tank === undefined) delete picked.day, delete picked.session;  // coming in from the sidebar: start from today again
  const session = get('/api/session', picked).catch(() => null);  // asked for now, so it loads beside the map briefing
  map ??= d.played_maps.includes(d.death_maps[0]) ? d.death_maps[0] : d.played_maps[0];
  if (!map) return [card({ eyebrow: 'Briefing', title: 'Briefing' }, empty('Play a match and a briefing for its map appears here.'))];
  const [b, today] = await Promise.all([get('/api/briefing', { map, tank: tank ?? '' }), session]), pos = b.positions, image = b.fit && await loadFiner(b.fit.image);
  const tankChoices = [...b.tanks.map(t => ({ key: t.key, name: `${t.name} (${games(t.games)})` })), ...d.all_tanks.filter(t => !b.tanks.some(x => x.key === t.key))];
  const canvas = pos && b.fit ? el('canvas', { role: 'img', 'aria-label': `${b.tank_name} on ${map}: squares shaded by damage dealt minus taken a minute` }) : null;
  const draw = () => {
    if (!canvas) return;
    const p = plot(canvas, [], b.fit, image);
    if (!p.pictured) return;
    shadeSquares(p, b.fit, pos.squares.map(s => [s.square, s.net_per_min])); drawSquares(p, b.fit);
  };
  const base = honest(d.total)?.mid;
  return [
    today ? sessionCard(today, picked) : null,
    el('div', { class: 'tools filterbar' }, picker('Map', d.played_maps.map(m => ({ key: m, name: m })), map, m => show('briefing', { map: m })),
      b.tank ? picker('Tank', tankChoices, b.tank, t => show('briefing', { map, tank: t })) : null,
      el('button', { class: 'act ghost', type: 'button', onclick: () => drill('map', map) }, `All ${map} numbers`)),
    artBehind(el('section', { class: 'card brief-head' },
      el('div', { class: 'eyebrow' }, 'Briefing'), el('h1', {}, map),
      el('p', { class: 'summary' }, 'What your matches say about this map. Each line says how many games it rests on; a handful of games is a hint, not a rule.'),
      b.lines.length ? el('div', { class: 'findings' }, b.lines.map(plain).map((text, i) => el('div', { class: 'finding tone-info' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, String(i + 1)), el('p', {}, text))))
        : empty('Nothing to brief yet.', 'Play this map a few times with replays on.'),
      b.build ? el('div', { class: 'tools', style: 'margin-top:16px' }, el('button', { class: 'act main', type: 'button', onclick: () => copy(b.build.code) }, `Copy ${b.build.name}`))
        : b.tank ? note(`No build pick yet: none of your ${b.tank_name} builds has 3 games with a result. Matches are put on a build by HUD reading, by the build you last exported in Tyr, or by the main talent when only one of your builds has it.`) : null), map),
    el('div', { class: 'grid' },
      pos ? card({ eyebrow: 'Positions', title: `Where ${b.tank_name} does well`, cls: 'span-2',
        summary: `From every ${b.tank_name} in your replays on ${map}: ${plural(pos.matches, 'match', 'matches')}, ${plural(pos.players, 'driver')}. Squares in your team's colour dealt more damage than they took a minute; the enemy colour took more. Only squares with at least a minute of driving count.` },
      b.fit?.approx ? note('This map is lined up from where tanks drove, not yet checked against the in-game minimap, so squares may be off by up to half a square.') : null,
      el('div', { class: 'two' }, canvas ?? empty('No minimap for this map yet.'),
        pos.squares.length < 3 ? empty('Not enough replays on this map yet.', pos.squares.length ? `Only ${plural(pos.squares.length, 'square')} with a minute or more of ${b.tank_name} driving so far. A list needs at least 3 to compare.` : `No square has a minute of ${b.tank_name} driving yet.`)
          : table([{ head: 'Square', cell: s => s.square }, { head: 'Minutes', num: true, cell: s => s.minutes }, { head: 'Dealt a min', num: true, cell: s => num(s.dealt_per_min) },
          { head: 'Taken a min', num: true, cell: s => num(s.taken_per_min) }, { head: 'Deaths', num: true, cell: s => s.deaths }], pos.squares, { dense: true }))) : null,
      card({ eyebrow: 'Tank pick', title: 'Your tanks here', summary: 'Click a tank to brief it for this map.' },
        rangeRows(b.tanks.map(t => ({ label: t.name, r: t, sub: `${num(t.damage)} dmg`, open: () => show('briefing', { map, tank: t.key }) })), { base, empty: 'None yet.' })),
      card({ eyebrow: 'Threats', title: 'Where and what kills you', summary: `${plural(b.deaths, 'death')} here in replays.` },
        el('div', { class: 'eyebrow sub' }, 'Squares'),
        hbars(b.death_squares.slice(0, 6).map(([sq, n], i) => ({ label: sq, value: n, text: String(n), cls: `c${i % 6}` })), { empty: 'No deaths in a known square.' }),
        el('div', { class: 'eyebrow sub' }, 'Killed by'),
        hbars(b.killers.slice(0, 6).map(([t, n], i) => ({ label: t, value: n, text: String(n), cls: `c${(i + 3) % 6}` })), { empty: 'Nobody has killed you here yet.' })),
      b.tank ? card({ eyebrow: 'Tips', title: `Playing ${b.tank_name}`, cls: 'span-2' },
        replayTips(map, b.tank), b.tips?.length ? [el('ul', { class: 'lessons' }, b.tips.map(text => el('li', {}, text))), note(b.tips_source)] : empty('No tips for this tank yet.')) : null,
      abilityUses(b.tank)),
    draw];
}

// The briefing's lines say "60% adjusted"; say what that means instead.
const plain = text => String(text).replace(/(\d+%) adjusted/g, '$1 after allowing for few games');
// Tips from your own replays for this tank (and map, where it has enough data), above the
// community tips. Filled when /api/tips answers; nothing shows when there are none.
function replayTips(map, tank) {
  const box = el('div', { hidden: true, style: 'margin-bottom:14px' });
  Promise.all([get('/api/tips', { tank, map }), import('../spread.js')]).then(([x, { tipList }]) => {
    if (!x?.tips?.length) return;
    box.append(el('div', { class: 'eyebrow sub' }, 'From your replays'), tipList(x.tips), note(x.tips_source), el('div', { class: 'eyebrow sub' }, 'From the community'));
    box.hidden = false;
  }).catch(() => {});
  return box;
}

// How often each tank's ability is used in a match: the average, the high end and you. Slow the first time, so it fills in later.
function abilityUses(tank) {
  const box = el('div', {}, note('Counting ability uses…')), few = x => x.games < 10 ? el('small', { class: 'few' }, ' few games') : null;
  get('/api/activations').then(a => {
    const rows = a?.abilities ?? [], mine = rows.find(x => x.key === tank);
    if (!rows.length) return box.replaceChildren(empty('No ability uses yet.', 'They come from replays.'));
    box.replaceChildren(
      mine ? el('p', { class: 'summary' }, `${mine.name}: ${mine.per_game.toFixed(1)} uses a match on average${mine.high == null ? '' : `, and ${mine.high} or more in the top 10% of games`}.${mine.you_games ? ` You average ${mine.you_per_game.toFixed(1)} (${games(mine.you_games)}).` : ''}`) : null,
      table([{ head: 'Tank and ability', cell: x => el('span', {}, x.name, few(x)) }, { head: 'Average', num: true, cell: x => x.per_game.toFixed(1) },
        { head: 'High end (top 10%)', num: true, cell: x => x.high == null ? '–' : `${x.high}+` }, { head: 'Most in one match', num: true, cell: x => num(x.most) },
        { head: 'You', num: true, cell: x => x.you_games ? el('span', {}, x.you_per_game.toFixed(1), el('small', { class: 'few' }, ` ${games(x.you_games)}`)) : '–' },
        { head: 'Games', num: true, cell: x => num(x.games) }], rows, { mark: x => x.key === tank, dense: true }),
      note('Every player in your replays, on every map and on both teams. Games that ended early for a player count too, so tanks that die sooner show fewer uses.'));
  }).catch(() => box.replaceChildren(empty('The ability uses didn\'t load.')));
  return card({ eyebrow: 'Abilities', title: 'How often abilities get used', cls: 'span-2' }, box);
}
