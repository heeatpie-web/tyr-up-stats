// Saved builds, adding them from codes, the build maker, and what works on each tank.
import { el, get, post, dropTank, state, show, toast, doing, copy, picture, getCatalog, games, num, pct, rateText, table, honest, rankBuilds, MIN_GAMES, sampleText, few, points, pointsText, plural, date } from '../core.js';
import { card, picker, empty, note, rateLine } from '../ui.js';
import { rangeRows, rangeDot } from '../charts.js';

const winColumns = [{ head: 'Games', num: true, cell: r => r.games }, { head: 'Win rate', num: true, cell: r => rateText(r) }, { head: 'Range (line is 50%)', cell: rangeDot }];

export async function builds(tank = state.data.tanks[0]?.key ?? state.data.all_tanks[0]?.key) {
  const [b, mine, catalog, replay] = await Promise.all([get('/api/builds', { tank }), get('/api/my-builds'), getCatalog(), get('/api/replay-builds').catch(() => [])]);
  const base = honest(state.data.total)?.mid, tankName = k => catalog.tanks[k]?.name ?? state.data.all_tanks.find(t => t.key === k)?.name ?? k;
  const ranked = rankBuilds(mine, replay, { base, games: state.data.games, tankName });
  const idOf = { talents: r => catalog.talents[`${tank}.${r.part}`]?.id, components: r => catalog.components[r.part]?.id };
  const parts = (title, kind, rows) => card({ eyebrow: kind === 'talents' ? 'Talents' : 'Components', title, summary: 'From other players\' builds in your matches.' },
    rows.length ? rangeRows(rows.map(r => ({ label: r.label, r, icon: picture(kind, idOf[kind](r), r.label) }))) : empty('None recorded for this tank yet.'));
  const origin = x => x.source?.startsWith('Tyr Competitive Discord') ? 'competitive' : x.source?.startsWith('Tyr Discord') ? 'discord' : 'mine';
  const played = x => x.record ? x.record.wins + x.record.losses + x.record.unknown : 0;
  const ofTank = mine.filter(x => x.tank === tank)
    .sort((p, q) => q.in_use - p.in_use || (origin(p) !== 'mine') - (origin(q) !== 'mine') || played(q) - played(p) || q.id - p.id);
  const counts = { all: ofTank.length, mine: 0, discord: 0, competitive: 0 };
  ofTank.forEach(x => counts[origin(x)]++);
  if (!counts[state.buildSource]) state.buildSource = 'all';
  const here = ofTank.filter(x => state.buildSource === 'all' || origin(x) === state.buildSource), again = () => show('builds', tank);
  const sources = [['all', 'All'], ['mine', 'Mine'], ['discord', 'Tyr Discord'], ['competitive', 'Competitive Discord']].filter(([k]) => counts[k]);
  const paste = el('textarea', { 'aria-label': 'Build codes', placeholder: 'Paste TYR01_ codes, or a whole message that contains them' });
  const addCodes = doing(async () => {
    const r = await post('/api/builds/add', { text: paste.value });
    if (r.errors.length && !r.added && !r.repeated) throw new Error(r.errors[0]);
    const newest = r.added ? (await get('/api/my-builds')).reduce((p, q) => !p || q.id > p.id ? q : p, null) : null;
    await show('builds', newest?.tank ?? tank);
    toast([`${r.added} added`, r.repeated && `${r.repeated} already saved`, r.errors.length && `${r.errors.length} unreadable`].filter(Boolean).join(', '));
  });
  return [
    el('div', { class: 'tools filterbar' }, picker('Tank', state.data.all_tanks, tank, t => show('builds', t)),
      el('button', { class: 'act', type: 'button', onclick: () => show('edit', { tank }) }, 'Make a build')),
    rankedCard(ranked, base, tank),
    card({ eyebrow: 'Saved builds', title: `Your ${b.tank_name} builds`,
      summary: 'Matches count toward a build when its replay shows that build\'s talents, when HUD reading spots it, or while you\'ve marked it as the one you\'re running.' },
    sources.length > 2 ? el('div', { class: 'seg small', role: 'group', 'aria-label': 'Where builds came from', style: 'margin:0 0 12px' }, sources.map(([k, label]) =>
      el('button', { type: 'button', class: state.buildSource === k ? 'act main' : 'act', 'aria-pressed': String(state.buildSource === k), onclick: () => { state.buildSource = k; again(); } }, `${label} (${counts[k]})`))) : null,
    here.length ? el('div', { class: 'build-list' }, here.map(x => savedBuild(x, again, catalog))) : empty('No saved builds for this tank.', 'Make one, paste a code below, or press Export in Tyr with "Save builds I export" on.')),
    el('div', { class: 'grid' },
      card({ eyebrow: 'Suggested', title: `Components for ${b.tank_name}`, cls: 'span-2',
        summary: b.samples ? `From ${b.samples} ${b.tank_name} ${b.samples === 1 ? 'build' : 'builds'} used by other players in your matches. Winning with a part doesn't prove the part caused it.`
          : `No other ${b.tank_name} drivers in your replays yet, so there's nothing to compare parts with. The Meta page has what the community runs.` },
      b.suggested.length ? el('div', { class: 'pick' }, b.suggested.map(x => el('div', {}, el('strong', {}, x.label), el('span', {}, `${pct(x.rate)} over ${games(x.games)}`))))
        : empty('Nothing to suggest yet.', `A component needs at least ${b.min_games} games on this tank and more wins than losses.`)),
      ...(b.samples ? [parts('Components', 'components', b.components), parts('Talents', 'talents', b.talents)] : []),
      b.matchups?.length ? card({ eyebrow: 'Matchups', title: 'Against which tanks', cls: 'span-2',
        summary: `How each talent and component on ${b.tank_name} does when the enemy team has a given tank. Only pairings with ${b.min_games} or more games show, so a dash means too few games yet.` },
      table([{ head: 'Part', cell: x => x.label }, { head: 'Kind', cell: x => x.kind === 'talent' ? 'Talent' : 'Component' }, ...winColumns,
        { head: 'Damage', num: true, cell: x => num(x.damage) },
        { head: 'Best against', cell: x => x.best ? `${x.best.tank} ${pct(x.best.rate)} (${x.best.games})` : '–' },
        { head: 'Worst against', cell: x => x.worst ? `${x.worst.tank} ${pct(x.worst.rate)} (${x.worst.games})` : '–' }], b.matchups)) : null,
      unsavedCard(replay, tank, tankName),
      card({ eyebrow: 'Import', title: 'Add builds from codes', cls: 'span-2', summary: 'These are the same codes Tyr\'s loadout screen imports and exports.' }, paste,
        el('div', { class: 'tools', style: 'margin:12px 0 0' }, el('button', { class: 'act main', type: 'button', onclick: addCodes }, 'Add builds'))))];
}

export async function edit({ tank, from }) {
  const catalog = await getCatalog();
  const tree = catalog.trees[tank], old = from?.detail;
  const points = Object.fromEntries((old?.talents ?? []).map(t => [t.key, t.points]));
  const sorted = entries => entries.map(([key, v]) => ({ key, name: v.name })).sort((a, b) => a.name.localeCompare(b.name));
  const parts = [{ key: '', name: 'Empty' }, ...sorted(Object.entries(catalog.components))];
  const shells = sorted(Object.entries(catalog.ammo).filter(([, v]) => v.selectable));
  const chosen = [0, 1, 2].map(i => old?.components[i] ?? ''), ammo = [0, 1].map(i => old?.ammo[i] ?? 'Standard');
  const name = el('input', { type: 'text', maxlength: 40, value: old?.name ?? '', placeholder: 'Build name', 'aria-label': 'Build name' });
  const total = el('strong', { class: 'points' }), grid = el('div', { class: 'tree' });
  const saveBtn = el('button', { class: 'act main', type: 'button' }, 'Save and copy code');
  const draw = () => {
    const used = Object.values(points).reduce((a, b) => a + b, 0);
    total.textContent = `Points used: ${used} of 31`; total.classList.toggle('over', used > 31);
    saveBtn.disabled = used > 31; saveBtn.title = used > 31 ? 'Remove talent points to 31 or fewer before saving.' : '';
    grid.replaceChildren(...tree.nodes.map(n => {
      const t = catalog.talents[n.talent], now = points[n.talent] ?? 0, step = by => () => { points[n.talent] = now + by; draw(); };
      return el('div', { class: 'node' + (now ? ' on' : ''), style: `grid-column:${n.tier + 1};grid-row:${n.row + 1}`, title: t.text }, picture('talents', t.id, t.name), el('span', {}, t.name),
        el('div', {}, el('button', { type: 'button', 'aria-label': `Remove a point from ${t.name}`, disabled: now <= 0, onclick: step(-1) }, '−'), `${now}/${n.max}`,
          el('button', { type: 'button', 'aria-label': `Add a point to ${t.name}`, disabled: now >= n.max, onclick: step(1) }, '+')));
    }));
  };
  draw();
  const save = doing(async () => {
    const totalPts = Object.values(points).reduce((a, b) => a + b, 0);
    if (totalPts > 31) throw new Error(`A build can use at most 31 talent points (${totalPts} used).`);
    const used = Object.fromEntries(Object.entries(points).filter(([, n]) => n));
    const r = await post('/api/builds/make', { tank, name: name.value, components: chosen.filter(Boolean), ammo, points: used });
    await show('builds', tank); await copy(r.code);
  });
  saveBtn.addEventListener('click', save);
  return [el('div', { class: 'tools' }, el('button', { class: 'act ghost', type: 'button', onclick: () => show('builds', tank) }, 'Back to builds')),
    card({ eyebrow: 'Build maker', title: `${catalog.tanks[tank]?.name ?? tank} build`, level: 1,
      summary: 'Full builds use 31 points. The game decides which talents unlock others, so check the build there after importing it.' },
    el('div', { class: 'tools' }, name, chosen.map((v, i) => picker(`Component ${i + 1}`, parts, v, k => { chosen[i] = k; })),
      ammo.map((v, i) => picker(`Extra shell ${i + 1}`, shells, v, k => { ammo[i] = k; }))),
    el('div', { class: 'tools' }, total, saveBtn), el('div', { class: 'scroll' }, grid))];
}

function savedBuild(x, again, catalog) {
  const d = x.detail, r = x.record, chip = (kind, id, text, tip) => el('span', { class: 'chip', title: tip }, picture(kind, id, text), text);
  const act = (text, work, main) => el('button', { type: 'button', class: main ? 'act main' : 'act', onclick: doing(work) }, text);
  const known = (kind, key) => catalog[kind][key] ?? { name: key };
  const n = r ? r.wins + r.losses + r.unknown : 0;
  return el('div', { class: 'build' + (x.in_use ? ' in-use' : '') },
    el('div', {}, el('h3', {}, d.name || 'Unnamed build', x.in_use ? el('span', { class: 'pill' }, 'In use') : null),
      el('p', {}, r && n ? [el('b', {}, rateText(r)),
        ` · ${r.wins} won, ${r.losses} lost, ${r.unknown} unknown while in use.`] : 'No matches counted yet.', x.source ? ` From ${x.source}.` : '',
      x.from_hud ? ` ${x.from_hud} of these ${x.from_hud === 1 ? 'was' : 'were'} recognised from your HUD.` : '',
      x.from_talent ? ` ${x.from_talent} of these ${x.from_talent === 1 ? 'was' : 'were'} known from the replay: it's your only build for this tank with that main talent.` : '',
      x.skipped ? ` ${x.skipped} ${x.skipped === 1 ? 'match' : 'matches'} not counted: the replay shows a different main talent, so another build was in use.` : '')),
    el('div', { class: 'tools' },
      x.in_use ? act('In use (stop)', async () => { await post('/api/builds/stop', { tank: x.tank }); await again(); }, true)
        : act('I\'m using this', async () => { await post('/api/builds/use', { id: x.id }); await again(); }),
      act('Copy code', () => copy(x.code)), act('Edit a copy', () => show('edit', { tank: x.tank, from: x })),
      act('Delete', async () => { if (confirm(`Delete ${d.name || 'this build'}?`)) { await post('/api/builds/remove', { id: x.id }); await again(); } })),
    el('div', { class: 'chips' }, d.components.map(k => { const c = known('components', k); return chip('components', c.id, c.name, c.text); }),
      d.ammo.map(k => { const a = known('ammo', k); const m = Object.entries(a.modifiers ?? {}).filter(([, v]) => v !== 1).map(([n, v]) => `${v}× ${n}`).join(', '); return chip('ammo', a.id, a.name, [a.text, m ? `Modifiers: ${m}` : ''].filter(Boolean).join(' ')); }), el('span', { class: 'chip text' }, `${d.points} talent points`)),
    el('details', { style: 'grid-column:1/-1' }, el('summary', {}, 'Talents'),
      el('div', { class: 'chips', style: 'margin-top:12px' }, d.talents.map(t => chip('talents', catalog.talents[t.key]?.id, `${t.name} ${t.points}`, t.text)))),
    d.problems.length ? el('p', { class: 'problem', style: 'grid-column:1/-1' }, d.problems.join('. ') + '.') : null);
}

// Every build you've played, all tanks, best first by evidence. Only builds with
// MIN_GAMES or more are ranked; the rest wait below a divider, muted.
const COUNTS = 'A match counts for a build when its replay shows exactly that build\'s talents, or when the app read your loadout on screen.';
const NO_CODE = 'Talent points aren\'t in replays; save it in Tyr and export to add it here.';

// An unsaved loadout with a code: copy it, then add it the same way pasted codes are added.
const saveCode = code => doing(async e => {
  e?.stopPropagation?.();
  await copy(code);
  const r = await post('/api/builds/add', { text: code });
  if (r.errors?.length && !r.added && !r.repeated) throw new Error(r.errors[0]);
  toast(r.added ? 'Saved as a build. The code is on your clipboard too.' : 'That build is already saved.');
  await show('builds');
});

function rankedCard(rows, base, tank) {
  if (!rows.length) return card({ eyebrow: 'Ranking', title: 'Your builds' },
    empty('No build has a counted match yet.', 'Play with a saved build, or let replays show your loadout, and builds are ranked here.'), note(COUNTS));
  const ranked = rows.filter(r => r.n >= MIN_GAMES), waiting = rows.filter(r => r.n < MIN_GAMES).sort((a, b) => b.n - a.n || b.score - a.score);
  const list = [...ranked, ...waiting], top = ranked[0];
  const stop = work => e => { e.stopPropagation(); work(); };
  const action = r => r.code ? (r.kind === 'replay' ? el('button', { class: 'act small', type: 'button', onclick: saveCode(r.code) }, 'Save as build')
    : el('button', { class: 'act small', type: 'button', onclick: stop(() => copy(r.code)) }, 'Copy'))
    : r.kind === 'replay' ? el('span', { class: 'note-inline', title: NO_CODE }, 'No code') : null;
  return card({ eyebrow: 'Ranking', title: 'Your builds',
    summary: `${top ? `${top.name} on ${top.tankName} leads. ` : `No build has ${MIN_GAMES} games yet, so none is crowned. `}Ranked by evidence: each win rate is pulled toward your overall rate by a few games, and a build needs ${MIN_GAMES} games to be ranked. Click a row for that tank.` },
  note(COUNTS),
  el('div', { class: 'ranked' }, table([
    { head: '#', num: true, cell: r => r.n >= MIN_GAMES ? String(ranked.indexOf(r) + 1) : '–' },
    { head: 'Build', cell: r => el('span', { class: 'build-name' }, el('b', { title: r.name }, r.name),
      el('span', { class: 'src-tag ' + (r.kind === 'replay' ? 'unsaved' : '') }, r.source)) },
    { head: 'Tank', cell: r => r.tankName },
    { head: 'Record', cell: r => rateLine(r.record, base) },
    { head: 'Damage', num: true, cell: r => num(r.record.damage) },
    { head: 'Best map', cell: r => r.map ? `${r.map.name} (${r.map.wins}/${r.map.games})` : '–' },
    { head: '', cell: action }],
  list, { open: r => show('builds', r.tank), mark: r => r.tank === tank && r.kind === 'saved' && r.raw.in_use, rowClass: r => r.n < MIN_GAMES ? 'muted' : null,
    before: (r, i) => waiting.length && i === ranked.length ? el('span', { class: 'divider' }, 'Not enough games yet', el('small', {}, `fewer than ${MIN_GAMES} games each, so not ranked`)) : null })),
  note('Best map is the map with the highest win rate over 2 or more games with that build (wins/games). Saved builds show it once their matches are listed by the app.',
    rows.some(r => r.kind === 'replay' && !r.code) ? ` Unsaved loadouts have no code: ${NO_CODE.charAt(0).toLowerCase()}${NO_CODE.slice(1)}` : ''));
}

// Loadouts your replays show that no saved build has.
function unsavedCard(list, tank, tankName) {
  const here = (list ?? []).filter(x => x.tank === tank);
  if (!here.length) return null;
  const chips = items => items.map(x => el('span', { class: 'chip' }, x.name));
  return card({ eyebrow: 'From replays', title: 'Loadouts you played but haven\'t saved', cls: 'span-2',
    summary: `Your ${tankName(tank)} replays show these talent sets, which none of your saved builds have.${here.some(x => !x.code) ? ` ${NO_CODE}` : ''}` },
  el('div', { class: 'loadouts' }, here.map(x => el('div', { class: 'loadout' },
    el('div', { class: 'lo-head' }, el('b', {}, dropTank(x.label, tankName(tank)) || (x.keystone?.name ?? 'No keystone')), rateLine(x.record), el('small', {}, x.last_played ? `last ${date(x.last_played)}` : '')),
    el('div', { class: 'chips' }, chips(x.components ?? []), chips(x.shells ?? [])),
    el('details', {}, el('summary', {}, `${plural(x.talents.length, 'talent')}`), el('div', { class: 'chips', style: 'margin-top:8px' }, chips(x.talents))),
    x.could_be?.length ? el('small', { class: 'note' }, `Could still be ${x.could_be.map(c => c.name).join(' or ')}: those have a talent a replay can't show.`) : null,
    x.code ? el('div', { class: 'tools' }, el('button', { class: 'act', type: 'button', onclick: saveCode(x.code) }, 'Save as build')) : null))));
}
