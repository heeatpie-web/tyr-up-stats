// Armor: where shells land on each tank, what bounces, and what gets through.
// Zones are estimated from the shell's end point and the target's hull and turret facing (see shots.py).
import { el, svg, get, getCatalog, table, pct, num, one, plural, tipOn, day, show } from '../core.js';
import { card, empty, tile, note, segmented, picker } from '../ui.js';
import { hbars, tableView } from '../charts.js';
import { armorTank3d, shellPen, SPOTS } from '../armor3d.js';

const PERSP = [
  ['taken', 'Shots you took', 'Shells that hit or bounced off the tank you were driving'],
  ['fired', 'Shots you fired', 'Shells you fired that hit or bounced off an enemy tank'],
  ['all', 'Everyone\'s shots', 'Every shell at every player in your replays'],
];
const SHADE = [['plate', 'Armor mm'], ['imp', 'All impacts'], ['hit', 'Penetrations'], ['bounce', 'Bounces']];
const SHADE_VAR = { plate: '--accent', imp: '--accent', hit: '--enemy', bounce: '--ally' };
const PARTS = [['turret', 'Turret'], ['hull', 'Hull'], ['lower', 'Tracks / lower hull']];
const ZONES = ['Front', 'Left side', 'Right side', 'Rear'];
const ANGLE_SHORT = { straight: 'Straight on <18°', angled: 'Angled 18–31°', steep: 'Steep 32°+' };
const RANGE_SHORT = { close: 'Close <80 m', mid: 'Mid 80–200 m', long: 'Long >200 m' };
const FEW = 5;   // a zone with fewer shells than this is drawn faded

const sel = { persp: null, tank: null, shade: 'plate', model: '3d', shooter: '', shell: 'Standard' };
const filter = { days: '', match_id: '', result: '', map: '' };
let CAT = null;   // the tank and shell catalogue, for the penetration check

const rate = (a, b) => a + b ? pct(b / (a + b)) : '–';
const ofTank = (data, persp) => data?.perspectives?.[persp] ?? {};

// Which matches the page covers: a period, one match, wins or losses, one map.
function filterBar(data) {
  const set = change => { Object.assign(filter, change); show('armor'); }, r = data.results ?? {};
  const label = g => `${day(g.started_at)} · ${g.map ?? '?'} · ${g.tank} · ${g.won === true ? 'Win' : g.won === false ? 'Loss' : 'No result'}`;
  const on = Object.values(filter).some(Boolean);
  return el('div', { class: 'tools filterbar' },
    segmented('Period', [['', 'All time'], ['1', '24 h'], ['7', '7 days'], ['30', '30 days']], filter.days, v => set({ days: v, match_id: '' }), { small: true }),
    segmented('Result', [['', 'All'], ['win', `Wins ${r.win ?? 0}`], ['loss', `Losses ${r.loss ?? 0}`]], filter.result, v => set({ result: v, match_id: '' }), { small: true }),
    picker('Map', [{ key: '', name: 'All maps' }, ...(data.maps ?? []).map(m => ({ key: m, name: m }))], filter.map, v => set({ map: v, match_id: '' })),
    picker('Match', [{ key: '', name: 'Every match' }, ...(data.games ?? []).map(g => ({ key: g.match_id, name: label(g) }))], filter.match_id, v => set({ match_id: v })),
    el('span', { class: 'count' }, `${data.matches} of ${plural(data.matches_all, 'match', 'matches')}`),
    on ? el('button', { class: 'link', type: 'button', onclick: () => set({ days: '', match_id: '', result: '', map: '' }) }, 'Clear all') : null);
}

export default async function armor() {
  const [data, sa] = await Promise.all([get('/api/armor', { days: filter.days, match: filter.match_id, result: filter.result, map: filter.map }).catch(() => null), get('/api/shots-analytics').catch(() => null)]);
  if (!data || !data.total_all) {
    return [card({ eyebrow: 'Armor', title: 'Armor' }, empty('No shell data yet.', 'Play a few matches with replays on, and impact maps show up here.'))];
  }
  const bar = filterBar(data);
  if (!data.total) return [bar, card({ eyebrow: 'Armor', title: 'No shells in these matches' }, empty('Nothing matches this period, result, map and match.', 'Remove a filter above to see more.'))];
  // Start on your own tank when you have shells taken; otherwise fall back to everyone's.
  if (!sel.persp || !Object.keys(ofTank(data, sel.persp)).length) sel.persp = Object.keys(ofTank(data, 'taken')).length ? 'taken' : 'all';
  if (!ofTank(data, sel.persp)[sel.tank]) sel.tank = Object.keys(ofTank(data, sel.persp))[0] ?? null;

  CAT = await getCatalog().catch(() => null);
  let live = [];
  const build = () => [mapCard(data, redraw), critCard(data), versusCard(data), outcomeCard(data), penCard(data)];
  function redraw() {
    const fresh = build();
    live.forEach((old, i) => old.replaceWith(fresh[i]));
    live = fresh;
  }
  live = build();
  return [bar, el('div', { class: 'grid armor' }, ...live, tanksCard(data, redraw), allShellsCard(sa))];
}

// ---- The top-down tank ----------------------------------------------------------------------
// Front is up, the same way match.js draws its hit zone. The tank is 360 x 440; gun points up.
const GEOM = {
  hull: {   // four triangles meeting at the middle, like the hull's diagonals
    Front: { d: 'M90,80 L270,80 L180,220 Z', at: [180, 118] },
    Rear: { d: 'M90,360 L270,360 L180,220 Z', at: [180, 330] },
    'Left side': { d: 'M90,80 L180,220 L90,360 Z', at: [112, 224] },
    'Right side': { d: 'M270,80 L180,220 L270,360 Z', at: [248, 224] },
  },
  lower: {
    Front: { d: 'M50,42 L310,42 L310,70 L50,70 Z', at: [180, 56] },
    Rear: { d: 'M50,370 L310,370 L310,398 L50,398 Z', at: [180, 384] },
    'Left side': { d: 'M50,78 L86,78 L86,362 L50,362 Z', at: [68, 220] },
    'Right side': { d: 'M274,78 L310,78 L310,362 L274,362 Z', at: [292, 220] },
  },
};
const TC = [180, 220], TR = 50;
const wedge = (from, to) => {   // degrees clockwise from straight up
  const p = a => [TC[0] + TR * Math.sin(a * Math.PI / 180), TC[1] - TR * Math.cos(a * Math.PI / 180)];
  const [x1, y1] = p(from), [x2, y2] = p(to);
  return `M${TC[0]},${TC[1]} L${x1.toFixed(1)},${y1.toFixed(1)} A${TR},${TR} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(1)},${y2.toFixed(1)} Z`;
};
const turretAt = a => [TC[0] + TR * 0.6 * Math.sin(a * Math.PI / 180), TC[1] - TR * 0.6 * Math.cos(a * Math.PI / 180) + 1];
GEOM.turret = {
  Front: { d: wedge(-40, 40), at: turretAt(0) },
  'Right side': { d: wedge(40, 140), at: turretAt(90) },
  Rear: { d: wedge(140, 220), at: turretAt(180) },
  'Left side': { d: wedge(220, 320), at: turretAt(270) },
};
const PART_NAME = { turret: 'Turret', hull: 'Hull', lower: 'Tracks' };

function value(c, mode) { return !c ? 0 : mode === 'hit' ? c.hits : mode === 'bounce' ? c.bounces : c.hits + c.bounces; }

function tankSvg(entry, mode, who) {
  const cell = new Map(entry.cells.map(c => [`${c.part}|${c.zone}`, c]));
  const top = Math.max(1, ...entry.cells.map(c => value(c, mode)));
  const colour = SHADE_VAR[mode];
  const g = svg('svg', { viewBox: '0 0 360 440', class: 'armor-tank', role: 'img', 'aria-label': `Estimated impact map of ${who}, seen from above, front at the top` });
  g.append(svg('text', { x: 180, y: 26, 'text-anchor': 'middle', class: 'az-lbl' }, 'FRONT'), svg('text', { x: 180, y: 428, 'text-anchor': 'middle', class: 'az-lbl' }, 'REAR'));
  const draw = (part, zone) => {
    const geo = GEOM[part][zone], c = cell.get(`${part}|${zone}`), v = value(c, mode), n = c ? c.hits + c.bounces : 0;
    const alpha = v ? Math.round(14 + 70 * v / top) : 0;
    const tip = () => [`${PART_NAME[part]} · ${zone} (estimated)`, `${plural(n, 'shell')}: ${c?.hits ?? 0} penetrated, ${c?.bounces ?? 0} bounced`, n ? `${rate(c.hits, c.bounces)} of these bounced` : 'Nothing landed here', n && n < FEW ? `Only ${n}: treat as a hint` : null].filter(Boolean);
    const tinyZone = part === 'lower' && (zone === 'Front' || zone === 'Rear');
    g.append(svg('g', { class: 'az' + (n && n < FEW ? ' few' : '') + (n ? '' : ' none'), tabindex: 0, role: 'img', 'aria-label': tip().join('. '), ...tipOn(tip) },
      svg('path', { d: geo.d, style: `fill: ${v ? `color-mix(in srgb, var(${colour}) ${alpha}%, var(--surface))` : 'var(--surface)'}` }),
      svg('text', { x: geo.at[0], y: geo.at[1] + 4, 'text-anchor': 'middle', class: 'az-n' + (tinyZone ? ' tiny' : '') }, n ? String(mode === 'imp' ? n : v) : '·')));
  };
  for (const part of ['lower', 'hull']) for (const z of ZONES) draw(part, z);
  g.append(svg('circle', { cx: TC[0], cy: TC[1], r: TR + 3, class: 'az-ring' }));
  for (const z of ZONES) draw('turret', z);
  g.append(svg('rect', { x: 175, y: 142, width: 10, height: 34, rx: 3, class: 'az-gun' }));
  return g;
}

// Which plates hold against a shooter's shell: armour is in mm, HE is fixed at 45 mm pen.
function penOf() {
  if (!CAT || !sel.shooter) return {};
  return shellPen(CAT, sel.shooter, sel.shell);
}
function penPick(redraw) {
  const tanks = Object.entries(CAT.tanks).filter(([, t]) => t.stats?.ShellPenetration).sort((a, b) => a[1].name.localeCompare(b[1].name));
  const shells = Object.values(CAT.ammo ?? {}).filter(a => a.selectable && a.modifiers).map(a => a.name);
  if (!shells.includes('Standard')) shells.unshift('Standard');
  return el('span', { class: 'armor-pen' },
    el('select', { 'aria-label': 'Shooter tank', onchange: e => { sel.shooter = e.target.value; redraw(); } }, el('option', { value: '' }, 'Check against: no shooter'),
      tanks.map(([code, t]) => el('option', { value: code, selected: code === sel.shooter }, `${t.name} · ${t.stats.ShellPenetration} mm`))),
    sel.shooter ? el('select', { 'aria-label': 'Shell', onchange: e => { sel.shell = e.target.value; redraw(); } }, shells.map(n => el('option', { value: n, selected: n === sel.shell }, /high\s*explosive/i.test(n) ? `${n} (45 mm pen)` : n))) : null);
}

// ---- Impact map card ------------------------------------------------------------------------
function mapCard(data, redraw) {
  const group = ofTank(data, sel.persp);
  const tanks = Object.keys(group);
  const entry = group[sel.tank];
  const title = sel.persp === 'taken' ? 'Where shells hit your tank' : sel.persp === 'fired' ? 'Where your shells land' : 'Where shells land, from everyone';
  const pick = el('select', { 'aria-label': 'Tank', onchange: e => { sel.tank = e.target.value; redraw(); } },
    tanks.map(t => el('option', { value: t, selected: t === sel.tank }, `${t} · ${plural(group[t].n, 'shell')}`)));
  const head = el('div', { class: 'armor-controls' },
    segmented('Whose shots', PERSP, sel.persp, k => {
      sel.persp = k; sel.tank = Object.keys(ofTank(data, k))[0] ?? null; redraw();
    }),
    tanks.length ? pick : null,
    segmented('Model', [['3d', '3D (drag to turn)'], ['2d', 'Flat map']], sel.model, k => { sel.model = k; redraw(); }, { small: true }),
    sel.model === '3d' && CAT ? penPick(redraw) : null,
    segmented('Shade by', SHADE, sel.shade, k => { sel.shade = k; redraw(); }, { small: true }));
  const none = sel.persp === 'taken' ? 'No shells have hit a tank you drove yet.' : sel.persp === 'fired' ? 'None of your shells have reached a tank yet.' : 'No shell data yet.';
  if (!entry) return card({ eyebrow: 'Impact map', title, cls: 'span-2' }, head, empty(none, 'Reprocess your replays if you expected data here.'));
  const placed = entry.n - entry.unplaced;
  const rows = entry.cells.slice().sort((a, b) => PARTS.findIndex(p => p[0] === a.part) - PARTS.findIndex(p => p[0] === b.part) || ZONES.indexOf(a.zone) - ZONES.indexOf(b.zone));
  const cols = [
    { head: 'Where (estimated)', cell: r => `${PART_NAME[r.part]} · ${r.zone}` },
    { head: 'Penetrated', num: true, cell: r => num(r.hits) },
    { head: 'Bounced', num: true, cell: r => num(r.bounces) },
    { head: 'Bounce %', num: true, cell: r => rate(r.hits, r.bounces) },
    { head: 'n', num: true, cell: r => num(r.hits + r.bounces) },
  ];
  return card({ eyebrow: 'Impact map · estimated', title, cls: 'span-2',
    summary: `${sel.tank}, ${sel.persp === 'fired' ? 'the tank your shells hit' : sel.persp === 'taken' ? 'the tank you drove' : 'every shell at this tank'}: ${plural(entry.n, 'shell')} (n=${entry.n}). A penetration means the shell did damage; a bounce means it was stopped without damage.` },
    head,
    el('div', { class: 'armor-body' },
      el('div', { class: 'armor-figure' }, sel.model === '3d' ? armorTank3d({ tank: sel.tank, ...penOf(), cells: entry.cells, mode: sel.shade, label: sel.tank, width: 460, height: 350 }) : tankSvg(entry, sel.shade === 'plate' ? 'imp' : sel.shade, sel.tank),
        sel.model === '3d' && sel.shade === 'plate' && !sel.shooter
          ? el('div', { class: 'armor-key' }, el('span', {}, 'Thin', el('i', { class: 'armor-ramp' }), 'Thick (mm)'), el('span', { class: 'dim' }, 'Hover any plate for exact mm · purple = impervious'))
          : sel.model === '3d' && sel.shade === 'plate'
          ? el('div', { class: 'armor-key' }, el('span', { class: 'dim' }, 'Green goes through · yellow is 50-50 · red bounces · purple = impervious. Slanted plates count as thicker.'))
          : el('div', { class: 'armor-key' }, el('span', {}, el('i', { style: `background: color-mix(in srgb, var(${SHADE_VAR[sel.shade]}) 14%, var(--surface))` }), 'few'),
            el('span', {}, el('i', { style: `background: color-mix(in srgb, var(${SHADE_VAR[sel.shade]}) 84%, var(--surface))` }), 'most'),
            el('span', { class: 'dim' }, sel.shade === 'imp' ? 'Number = shells in that zone' : `Number = ${sel.shade === 'hit' ? 'penetrations' : 'bounces'}`))),
      el('div', { class: 'armor-side' },
        el('div', { class: 'tiles two-up' },
          tile('Shells landed', num(entry.n), `n=${entry.n}`),
          tile('Penetrated', rate(entry.bounces, entry.hits), `${num(entry.hits)} of ${num(entry.n)}`),
          tile('Bounced', rate(entry.hits, entry.bounces), `${num(entry.bounces)} of ${num(entry.n)}`),
          tile('Placed on the tank', num(placed), entry.unplaced ? `${num(entry.unplaced)} had no height reading` : 'every one had a height reading')),
        tableView(cols, rows, 'Every zone as a table', { open: true }),
        note(`Estimated. A replay records where a shell stopped and which way the tank faced, not which plate it struck, so each zone is inferred: the side from the shell's bearing against the hull (or turret) heading, the part from the impact height above the tank. ${num(entry.exact_panels)} of ${num(entry.n)} are confirmed by a module-break cue. ${num(entry.exact_bounces)} of ${num(entry.bounces)} bounces are confirmed by the game's own block message; the rest are shells that stopped next to a tank without damage. Zones with fewer than ${FEW} shells are faded.`))));
}

// ---- Parts knocked out ------------------------------------------------------------------------
// The spots come from the tank's own armor model; the counts from the game's knock-out messages in each replay.
function critCard(data) {
  const c = ofTank(data, sel.persp)[sel.tank]?.crits, hidden = el('div', { hidden: true }); if (!c) return hidden;
  const taken = sel.persp === 'taken', fired = sel.persp === 'fired', each = n => (c.lives ? n / c.lives : null), top = Math.max(1, ...c.kinds.map(k => k.n));
  const found = new Map(c.kinds.map(k => [k.kind, k])), rows = SPOTS.map(([kind, name, rgb]) => ({ kind, name, rgb, ...(found.get(kind) ?? { n: 0, others: null }) })).filter(r => r.kind !== 'bonus' && (r.n || !c.n)).sort((a, b) => b.n - a.n);
  const rest = taken && c.others_lives >= 10 ? rows.filter(r => r.n >= 5 && r.others != null).map(r => ({ ...r, gap: each(r.n) - r.others })).sort((a, b) => b.gap - a.gap)[0] : null;
  const says = !c.n ? 'Nothing has been knocked out in these matches.' : rest && rest.gap > rest.others * 0.25 ? `Your ${rest.name.toLowerCase()} goes more often than on other players' ${sel.tank}: ${each(rest.n).toFixed(2)} times a match against ${rest.others.toFixed(2)}.` : taken && c.others_lives >= 10 ? `No part goes much more often than on other players' ${sel.tank}.` : `The ${rows[0].name.toLowerCase()} goes most often.`;
  return card({ eyebrow: 'Crit spots', title: fired ? `What you knock out on ${sel.tank}` : taken ? `What gets knocked out on your ${sel.tank}` : `What gets knocked out on ${sel.tank}`, cls: 'span-2', summary: says },
    el('div', { class: 'armor-body' },
      el('div', { class: 'armor-figure' }, armorTank3d({ tank: sel.tank, mode: 'crit', label: `${sel.tank}'s crit spots`, width: 460, height: 330, showLegend: false }),
        el('div', { class: 'armor-key' }, el('span', { class: 'dim' }, 'Colored = a part that can be knocked out. White = a bonus spot. Drag to see the back.'))),
      el('div', { class: 'armor-side' },
        el('div', { class: 'tiles two-up' },
          tile('Knocked out', num(c.n), c.lives ? `${each(c.n).toFixed(1)} a match` : 'by your shells'),
          tile('Shells that broke a part', c.landed ? pct(c.broke / c.landed) : '–', `${num(c.broke)} of ${num(c.landed)} that landed`)),
        el('div', { class: 'crit-rows' }, rows.map(r => el('div', { class: 'crit-row' + (r.n ? '' : ' is-none') }, el('i', { class: 'crit-dot', style: `background: rgb(${r.rgb})` }), el('span', {}, r.name),
          el('span', { class: 'crit-bar' }, el('i', { style: `width: ${r.n / top * 100}%; background: rgb(${r.rgb})` })), el('b', { class: 'num' }, num(r.n)),
          el('span', { class: 'note' }, r.n && c.lives ? `${each(r.n).toFixed(2)} a match${r.others != null && c.others_lives >= 10 ? ` · others ${r.others.toFixed(2)}` : ''}` : '')))),
        c.by.length ? note(`Most often by: ${c.by.map(b => `${b.tank} ${b.n}`).join(', ')}.`) : null,
        note('The spots are the ones marked in Stoke Games\' armor data, and every knock-out is one the replay recorded. A shell that hits a spot without breaking it leaves no trace, so it isn\'t counted. Which shell did it is matched by time; the rest were mines, missiles, fire or ramming, or can\'t be told.'))));
}

// ---- Wins against losses ----------------------------------------------------------------------
// Penetrations a match, not totals: more wins than losses would otherwise make wins look worse.
function versusCard(data) {
  const hidden = el('div', { hidden: true }); if (filter.match_id || filter.result) return hidden;
  const [win, loss] = ['win', 'loss'].map(k => data.versus?.[k]?.[sel.persp]?.[sel.tank]);
  if (!win?.games || !loss?.games) return hidden;
  const fired = sel.persp === 'fired', per = (e, c) => (c?.hits ?? 0) / e.games, cell = (e, part, zone) => e.cells.find(c => c.part === part && c.zone === zone);
  const zones = PARTS.flatMap(([part]) => ZONES.map(zone => ({ part, zone, w: cell(win, part, zone), l: cell(loss, part, zone) }))).filter(z => (z.w?.hits ?? 0) + (z.l?.hits ?? 0) > 0)
    .map(z => ({ ...z, pw: per(win, z.w), pl: per(loss, z.l), n: (z.w?.hits ?? 0) + (z.l?.hits ?? 0) })).sort((a, b) => Math.max(b.pw, b.pl) - Math.max(a.pw, a.pl));
  const top = Math.max(0.01, ...zones.map(z => Math.max(z.pw, z.pl))), name = z => `${PART_NAME[z.part]} · ${z.zone}`, solid = zones.filter(z => z.n >= 10);
  const worst = [...solid].sort((a, b) => (b.pl - b.pw) - (a.pl - a.pw))[0], many = win.games >= 5 && loss.games >= 5;
  const says = !many ? 'Few matches on one side, so treat this as a hint.' : worst && worst.pl > worst.pw * 1.15 ? `The biggest difference is ${name(worst).toLowerCase()}: ${worst.pl.toFixed(2)} a match when you lose, ${worst.pw.toFixed(2)} when you win.` : 'No zone stands out: you are hit in much the same places either way.';
  const bar = (v, cls) => el('span', { class: 'vs-bar' }, el('i', { class: `f-${cls}`, style: `width:${v / top * 100}%` }), el('b', {}, v.toFixed(2)));
  const side = (e, title, cls) => el('div', { class: 'armor-vs' }, el('h3', { class: cls }, title), el('p', { class: 'note' }, `${plural(e.games, 'match', 'matches')} with hits · ${one(e.hits / e.games)} penetrations and ${one(e.bounces / e.games)} bounces a match · ${rate(e.hits, e.bounces)} bounced`),
    armorTank3d({ tank: sel.tank, cells: e.cells, mode: 'hit', label: sel.tank, width: 460, height: 310 }));
  return card({ eyebrow: 'Wins against losses · estimated zones', title: fired ? `Where you penetrate ${sel.tank} when you win and when you lose` : `Where ${sel.tank} gets penetrated when ${sel.persp === 'taken' ? 'you win and when you lose' : 'your team wins and loses'}`, cls: 'span-2',
    summary: `Penetrations a match, so having more wins than losses doesn't skew it. ${says}` },
  el('div', { class: 'two' }, side(win, 'When you win', 'win-ink'), side(loss, 'When you lose', 'loss-ink')),
  el('div', { class: 'vs-rows' }, el('div', { class: 'vs-row vs-head' }, el('span', {}, 'Penetrations a match'), el('b', { class: 'win-ink' }, 'Won'), el('b', { class: 'loss-ink' }, 'Lost'), el('span', {}, 'Count')),
    zones.map(z => el('div', { class: 'vs-row' + (z.n < 10 ? ' is-few' : '') }, el('span', {}, name(z)), bar(z.pw, 'win'), bar(z.pl, 'loss'), el('span', { class: 'num' }, `${z.w?.hits ?? 0} · ${z.l?.hits ?? 0}`)))),
  note('Zones with fewer than 10 penetrations in all are faded. Matches with no result are left out.'));
}

// ---- Bounce vs penetration by angle and range -------------------------------------------------
function outcomeCard(data) {
  const entry = ofTank(data, sel.persp)[sel.tank];
  if (!entry) return el('div', { hidden: true });
  const bars = (list, names) => hbars(list.map(r => ({
    label: names[r.key] ?? r.label, value: r.n ? r.bounces / r.n : 0, cls: 'ally',
    text: `${rate(r.hits, r.bounces)} bounced · n=${r.n}`,
    tip: [names[r.key] ?? r.label, `${r.hits} penetrated, ${r.bounces} bounced (n=${r.n})`, r.n < FEW ? 'Very few shells: a hint at most' : null].filter(Boolean),
  })), { max: 1, empty: 'No shells in this group yet.' });
  return card({ eyebrow: 'Bounce vs penetration', title: `How often ${sel.tank} bounced shells`, cls: 'span-2',
    summary: `Share of shells that bounced, by how steeply the shell met the plate and how far away it was fired from (n=${entry.n}). The angle is estimated from the shell's bearing and the target's facing.` },
    el('div', { class: 'two' },
      el('div', {}, el('h3', {}, 'By impact angle'), bars(entry.by_angle, ANGLE_SHORT)),
      el('div', {}, el('h3', {}, 'By range'), bars(entry.by_range, RANGE_SHORT))),
    el('div', { class: 'two', style: 'margin-top:14px' },
      el('div', {}, el('h3', {}, 'By shell type'), entry.by_ammo.length ? table([
        { head: 'Shell' + ' type', cell: r => r.label }, { head: 'Penetrated', num: true, cell: r => num(r.hits) },
        { head: 'Bounced', num: true, cell: r => num(r.bounces) }, { head: 'Bounce %', num: true, cell: r => rate(r.hits, r.bounces) }, { head: 'n', num: true, cell: r => num(r.n) },
      ], entry.by_ammo, { dense: true }) : empty('No shell types recorded.')),
      el('div', {}, note('Steeper plates should bounce more; if the bars barely move, angle isn\'t protecting this tank as much as it feels like. Bars with few shells move around a lot.'))));
}

// ---- Where it gets penetrated most ------------------------------------------------------------
function penCard(data) {
  const entry = ofTank(data, sel.persp)[sel.tank];
  if (!entry) return el('div', { hidden: true });
  const taken = sel.persp !== 'fired';
  const zones = entry.cells.filter(c => c.hits).sort((a, b) => b.hits - a.hits).slice(0, 8);
  const cols = [
    { head: 'Where (estimated)', cell: r => r.panel },
    ...(taken ? [{ head: 'Fired by', cell: r => r.tank ?? 'Shooter unknown' }] : []),
    { head: 'Shell', cell: r => r.ammo },
    { head: 'Penetrated', num: true, cell: r => num(r.hits) },
    { head: 'Bounced', num: true, cell: r => num(r.bounces) },
  ];
  return card({ eyebrow: 'Penetrations', title: taken ? `Where ${sel.tank} gets penetrated most` : `Where your shells get through on ${sel.tank}`, cls: 'span-2',
    summary: `${plural(entry.hits, 'penetration')} out of ${plural(entry.n, 'shell')} (n=${entry.n}). Zone and part are estimated from the impact point; the shooter's tank and shell come straight from the replay.` },
    el('div', { class: 'two' },
      el('div', {}, el('h3', {}, 'Penetrations by zone'), hbars(zones.map(c => ({
        label: `${PART_NAME[c.part]} · ${c.zone}`, value: c.hits, cls: 'enemy', text: `${c.hits} of ${c.hits + c.bounces}`,
        tip: [`${PART_NAME[c.part]} · ${c.zone} (estimated)`, `${c.hits} penetrated, ${c.bounces} bounced`],
      })), { empty: 'Nothing has got through yet.' })),
      el('div', {}, el('h3', {}, taken ? 'Which tanks and shells did it' : 'Which shells got through'), entry.pen_top.length
        ? table(cols, entry.pen_top, { dense: true }) : empty('No penetrations yet.'))));
}

// ---- Per-tank table ---------------------------------------------------------------------------
function tanksCard(data, redraw) {
  const mine = ofTank(data, 'taken');
  const names = Object.keys(mine);
  if (!names.length) return card({ eyebrow: 'Your tanks', title: 'Armor by tank you drove', cls: 'span-2' }, empty('No shells have hit a tank you drove yet.', 'This needs your replays and your player picked in Settings.'));
  const rows = names.map(name => {
    const e = mine[name];
    const zones = new Map();
    for (const c of e.cells) { const k = `${PART_NAME[c.part]} · ${c.zone}`; const z = zones.get(k) ?? { k, hits: 0, bounces: 0 }; z.hits += c.hits; z.bounces += c.bounces; zones.set(k, z); }
    const list = [...zones.values()];
    const weak = list.slice().sort((a, b) => b.hits - a.hits)[0];
    const solid = list.filter(z => z.hits + z.bounces >= FEW).sort((a, b) => b.bounces / (b.hits + b.bounces) - a.bounces / (a.hits + a.bounces))[0];
    return { name, e, weak: weak?.hits ? weak : null, solid: solid?.bounces ? solid : null };
  });
  return card({ eyebrow: 'Your tanks · estimated zones', title: 'Armor by tank you drove', cls: 'span-2',
    summary: 'Shells that hit the tank you were driving. Click a row to see it on the map.' },
    table([
      { head: 'Tank', cell: r => r.name },
      { head: 'Shells taken', num: true, cell: r => num(r.e.n) },
      { head: 'Penetrated', num: true, cell: r => rate(r.e.bounces, r.e.hits) },
      { head: 'Bounced', num: true, cell: r => rate(r.e.hits, r.e.bounces) },
      { head: 'Most penetrated', cell: r => r.weak ? `${r.weak.k} (${r.weak.hits})` : '–' },
      { head: `Best at bouncing (${FEW}+ shells)`, cell: r => r.solid ? `${r.solid.k} (${rate(r.solid.hits, r.solid.bounces)})` : '–' },
      { head: 'Sample', cell: r => r.e.n < 30 ? `n=${r.e.n}, few` : `n=${r.e.n}` },
    ], rows, { dense: true, open: r => { sel.persp = 'taken'; sel.tank = r.name; redraw(); scrollTo(0, 0); } }),
    note('Zone names are estimates from the impact point and the tank\'s facing. "Best at bouncing" ignores zones with fewer than 5 shells.'));
}

// ---- Everything else about shells (moved from Insights) -----------------------------------------
function allShellsCard(sa) {
  if (!sa?.total) return null;
  const ov = sa.overall ?? {};
  const cols = [
    { head: 'Group', cell: r => r.label },
    { head: 'Fired', num: true, cell: r => num(r.fired) },
    { head: 'Hit %', num: true, cell: r => pct(r.hit_rate) },
    { head: 'Bounce %', num: true, cell: r => r.bounce_on_target != null ? pct(r.bounce_on_target) : '–' },
    { head: 'Avg range', num: true, cell: r => r.avg_dist_m != null ? `${r.avg_dist_m} m` : '–' },
  ];
  return card({ eyebrow: 'All shells · every player', title: 'Shells, elevation, angle & context', cls: 'span-2',
    summary: `Across ${plural(sa.matches, 'match', 'matches')} (${sa.matches_3d} with full 3D trajectory, ${num(sa.total)} shells, ${num(sa.exact_blocked)} exact shell-matched blocks, ${num(sa.mines)} mines, ${num(sa.missiles)} missiles). Hit and bounce rates here count every player's shells.` },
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
    ], sa.elev_range, 'Elevation × range matrix') : null,
    note('Hit % is hits over every shell fired in the group, so misses count against it. Bounce % is bounces over shells that reached a tank. Elevation, range and angle are measured from the replay; which plate was struck is estimated.'));
}
