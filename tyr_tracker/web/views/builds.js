// Saved builds, adding them from codes, the build maker, and what works on each tank.
import { el, get, post, state, show, toast, doing, copy, picture, getCatalog, games, num, pct, rateText, table } from '../core.js';
import { card, picker, empty } from '../ui.js';
import { rangeRows, rangeDot } from '../charts.js';

const winColumns = [{ head: 'Games', num: true, cell: r => r.games }, { head: 'Win rate', num: true, cell: r => rateText(r) }, { head: 'Range (line is 50%)', cell: rangeDot }];

export async function builds(tank = state.data.tanks[0]?.key ?? state.data.all_tanks[0]?.key) {
  const [b, mine, catalog] = await Promise.all([get('/api/builds', { tank }), get('/api/my-builds'), getCatalog()]);
  const idOf = { talents: r => catalog.talents[`${tank}.${r.part}`]?.id, components: r => catalog.components[r.part]?.id };
  const parts = (title, kind, rows) => card({ eyebrow: kind === 'talents' ? 'Talents' : 'Components', title, summary: 'From other players\' builds in your matches.' },
    rows.length ? rangeRows(rows.map(r => ({ label: r.label, r, icon: picture(kind, idOf[kind](r)) }))) : empty('None recorded for this tank yet.'));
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
    const newest = r.added ? (await get('/api/my-builds')).reduce((p, q) => q.id > p.id ? q : p) : null;
    await show('builds', newest?.tank ?? tank);
    toast([`${r.added} added`, r.repeated && `${r.repeated} already saved`, r.errors.length && `${r.errors.length} unreadable`].filter(Boolean).join(', '));
  });
  return [
    el('div', { class: 'tools filterbar' }, picker('Tank', state.data.all_tanks, tank, t => show('builds', t)),
      el('button', { class: 'act', type: 'button', onclick: () => show('edit', { tank }) }, 'Make a build')),
    card({ eyebrow: 'Saved builds', title: `Your ${b.tank_name} builds`,
      summary: 'Replays leave out your own build. Mark the one you\'re running, or turn on HUD reading in Settings, and your matches on this tank count toward it.' },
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
  const draw = () => {
    const used = Object.values(points).reduce((a, b) => a + b, 0);
    total.textContent = `Points used: ${used} of 31`; total.classList.toggle('over', used > 31);
    grid.replaceChildren(...tree.nodes.map(n => {
      const t = catalog.talents[n.talent], now = points[n.talent] ?? 0, step = by => () => { points[n.talent] = now + by; draw(); };
      return el('div', { class: 'node' + (now ? ' on' : ''), style: `grid-column:${n.tier + 1};grid-row:${n.row + 1}`, title: t.text }, picture('talents', t.id), el('span', {}, t.name),
        el('div', {}, el('button', { type: 'button', 'aria-label': `Remove a point from ${t.name}`, disabled: now <= 0, onclick: step(-1) }, '−'), `${now}/${n.max}`,
          el('button', { type: 'button', 'aria-label': `Add a point to ${t.name}`, disabled: now >= n.max, onclick: step(1) }, '+')));
    }));
  };
  draw();
  const save = doing(async () => {
    const used = Object.fromEntries(Object.entries(points).filter(([, n]) => n));
    const r = await post('/api/builds/make', { tank, name: name.value, components: chosen.filter(Boolean), ammo, points: used });
    await show('builds', tank); await copy(r.code);
  });
  return [el('div', { class: 'tools' }, el('button', { class: 'act ghost', type: 'button', onclick: () => show('builds', tank) }, 'Back to builds')),
    card({ eyebrow: 'Build maker', title: `${catalog.tanks[tank]?.name ?? tank} build`, level: 1,
      summary: 'Full builds use 31 points. The game decides which talents unlock others, so check the build there after importing it.' },
    el('div', { class: 'tools' }, name, chosen.map((v, i) => picker(`Component ${i + 1}`, parts, v, k => { chosen[i] = k; })),
      ammo.map((v, i) => picker(`Extra shell ${i + 1}`, shells, v, k => { ammo[i] = k; }))),
    el('div', { class: 'tools' }, total, el('button', { class: 'act main', type: 'button', onclick: save }, 'Save and copy code')), el('div', { class: 'scroll' }, grid))];
}

function savedBuild(x, again, catalog) {
  const d = x.detail, r = x.record, chip = (kind, id, text, tip) => el('span', { class: 'chip', title: tip }, picture(kind, id), text);
  const act = (text, work, main) => el('button', { type: 'button', class: main ? 'act main' : 'act', onclick: doing(work) }, text);
  const known = (kind, key) => catalog[kind][key] ?? { name: key };
  const n = r ? r.wins + r.losses + r.unknown : 0;
  return el('div', { class: 'build' + (x.in_use ? ' in-use' : '') },
    el('div', {}, el('h3', {}, d.name || 'Unnamed build', x.in_use ? el('span', { class: 'pill' }, 'In use') : null),
      el('p', {}, r && n ? [el('b', {}, rateText({ games: n, wins: r.wins, losses: r.losses, unknown: r.unknown, rate: r.unknown ? null : r.wins / n, low: r.wins / n, high: (r.wins + r.unknown) / n })),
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
      d.ammo.map(k => { const a = known('ammo', k); return chip('ammo', a.id, a.name, a.text); }), el('span', { class: 'chip text' }, `${d.points} talent points`)),
    el('details', { style: 'grid-column:1/-1' }, el('summary', {}, 'Talents'),
      el('div', { class: 'chips', style: 'margin-top:12px' }, d.talents.map(t => chip('talents', catalog.talents[t.key]?.id, `${t.name} ${t.points}`, t.text)))),
    d.problems.length ? el('p', { class: 'problem', style: 'grid-column:1/-1' }, d.problems.join('. ') + '.') : null);
}
