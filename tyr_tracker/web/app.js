// Player names come from other people, so text is only ever set as text, never as HTML.
const $ = s => document.querySelector(s), view = $('#view'), tip = $('#tip');
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const COLORS = { ally: css('--ally'), enemy: css('--enemy'), me: css('--me'), line: css('--line'), soft: css('--soft'), dim: css('--dim'), ink: css('--ink'), ground: css('--ground') };
const SVG = 'http://www.w3.org/2000/svg';

function add(node, props, kids) {
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  node.append(...kids.flat(Infinity).filter(k => k != null).map(k => k instanceof Node ? k : String(k)));
  return node;
}
const el = (tag, props, ...kids) => add(document.createElement(tag), props, kids);
const svg = (tag, props, ...kids) => add(document.createElementNS(SVG, tag), props, kids);
const get = async (path, params) => {
  const reply = await fetch(path + (params ? '?' + new URLSearchParams(params) : ''));
  if (!reply.ok) throw new Error(`Couldn't load ${path} (${reply.status})`);
  return reply.json();
};

const num = v => v == null ? '–' : Math.round(v).toLocaleString();
const one = v => v == null ? '–' : v.toFixed(1);
const pct = v => v == null ? '–' : Math.round(v * 100) + '%';
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const day = s => s ? new Date(s).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '–';
const games = n => `${n} ${n === 1 ? 'game' : 'games'}`;

function showTip(event, text) {
  tip.textContent = text; tip.hidden = false;
  tip.style.left = Math.min(event.clientX + 16, innerWidth - tip.offsetWidth - 8) + 'px';
  tip.style.top = Math.min(event.clientY + 16, innerHeight - tip.offsetHeight - 8) + 'px';
}
const hideTip = () => { tip.hidden = true; };

function table(columns, rows, options = {}) {
  return el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, columns.map(c => el('th', { class: c.num && 'num', scope: 'col' }, c.head)))),
    el('tbody', {}, rows.map(r => {
      const open = options.open && (options.can?.(r) ?? true) && (() => options.open(r));
      return el('tr', { class: [options.mark?.(r) && 'me', open && 'link'].filter(Boolean).join(' ') || null, tabindex: open && 0,
        ...(open && { onclick: open, onkeydown: e => { if (e.key === 'Enter') open(); } }) },
        columns.map(c => el('td', { class: c.num && 'num' }, c.cell(r))));
    }))));
}

// The dot is the win rate; the bar is where the true rate plausibly sits.
function range(r) {
  if (r.low == null) return '–';
  const x = v => 5 + v * 180;
  if (r.rate == null) return svg('svg', { class: 'range', viewBox: '0 0 190 16', role: 'img', 'aria-label': `Between ${pct(r.low)} and ${pct(r.high)}`,
    onmousemove: e => showTip(e, `${r.wins} won, ${r.losses} lost, ${r.unknown} unknown\nWin rate is between ${pct(r.low)} and ${pct(r.high)}`), onmouseleave: hideTip },
    svg('rect', { width: 190, height: 16, fill: 'transparent' }),
    svg('line', { x1: x(.5), x2: x(.5), y1: 0, y2: 16, stroke: COLORS.dim }),
    svg('line', { x1: x(r.low), x2: x(r.high), y1: 8, y2: 8, stroke: COLORS.ally, 'stroke-width': 6, 'stroke-dasharray': '3 3' }));
  return svg('svg', { class: 'range', viewBox: '0 0 190 16', role: 'img', 'aria-label': `${pct(r.rate)}, likely ${pct(r.low)} to ${pct(r.high)}`,
    onmousemove: e => showTip(e, `${pct(r.rate)} over ${games(r.games)}\nTrue rate is likely ${pct(r.low)} to ${pct(r.high)}`), onmouseleave: hideTip },
    svg('rect', { width: 190, height: 16, fill: 'transparent' }),
    svg('line', { x1: x(.5), x2: x(.5), y1: 0, y2: 16, stroke: COLORS.dim }),
    svg('line', { x1: x(r.low), x2: x(r.high), y1: 8, y2: 8, stroke: COLORS.ally, 'stroke-width': 2, opacity: .6 }),
    svg('circle', { cx: x(r.rate), cy: 8, r: 4.5, fill: COLORS.ally }));
}
const winColumns = [
  { head: 'Games', num: true, cell: r => r.games }, { head: 'Win rate', num: true, cell: r => pct(r.rate) },
  { head: 'Likely range (line is 50%)', cell: range }];
const recordColumns = [
  { head: 'Games', num: true, cell: r => r.games }, { head: 'Won', num: true, cell: r => r.wins }, { head: 'Lost', num: true, cell: r => r.losses },
  { head: 'Unknown', num: true, cell: r => r.unknown }, { head: 'Win rate', num: true, cell: r => r.rate == null ? `${pct(r.low)} to ${pct(r.high)}` : pct(r.rate) },
  { head: 'Range (line is 50%)', cell: range }];
const legend = (...items) => el('div', { class: 'key' }, items.map(([color, text]) => el('span', {}, el('i', { style: `background:${color}` }), text)));
const result = won => won == null ? 'Unknown' : el('span', { class: won ? 'win' : 'loss' }, won ? 'Win' : 'Loss');
const picker = (label, options, value, change) => el('select', { 'aria-label': label, onchange: e => change(e.target.value) },
  options.map(o => el('option', { value: o.key, selected: o.key === value }, o.name)));

// One scale for both axes, so distances stay true.
function plot(canvas, points) {
  const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, pad = 28;
  canvas.width = w * ratio; canvas.height = h * ratio;
  const g = canvas.getContext('2d'); g.scale(ratio, ratio);
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const k = Math.min((w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (y1 - y0 || 1));
  return { g, w, h, at: (x, y) => [w / 2 + (x - (x0 + x1) / 2) * k, h / 2 + (y - (y0 + y1) / 2) * k] };
}
// A bigger step than this is a gap in the recording, not driving.
const JUMP = 8000;
function drawRoutes(p, routes) {
  p.g.strokeStyle = COLORS.soft; p.g.lineWidth = 5; p.g.lineJoin = 'round'; p.g.globalAlpha = .07;
  for (const route of routes) { p.g.beginPath(); route.forEach(([x, y], i) => p.g[i && Math.hypot(x - route[i - 1][0], y - route[i - 1][1]) < JUMP ? 'lineTo' : 'moveTo'](...p.at(x, y))); p.g.stroke(); }
  p.g.globalAlpha = 1;
}
function dot(g, x, y, r, color) {
  g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill(); g.lineWidth = 2; g.strokeStyle = COLORS.ground; g.stroke();
}
function cross(g, x, y, r, color) {
  g.lineWidth = 2.5; g.strokeStyle = color; g.beginPath();
  g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke();
}

let data, cleanup = () => {};
const views = {
  record() {
    const t = data.total;
    return [
      el('section', { class: 'hero' },
        el('div', {}, el('h1', {}, t.unknown ? 'Win rate, at least' : 'Win rate'), el('div', { class: 'big' }, pct(t.unknown ? t.low : t.rate)),
          el('p', {}, t.unknown ? `${t.wins} won, ${t.losses} lost, ${t.unknown} unknown. Tyr's log records wins, but not losses or games you left early.`
            : `${t.wins} of ${games(t.games)}. ${t.games ? `True rate is likely ${pct(t.low)} to ${pct(t.high)}.` : ''}`)),
        el('div', { class: 'tiles' }, [[num(t.damage), 'Damage'], [num(t.blocked), 'Blocked'], [num(t.assist), 'Assist'], [one(t.kills), 'Kills'], [`${t.survived}/${t.detailed}`, 'Survived']]
          .map(([value, name]) => el('div', {}, el('strong', {}, value), el('span', {}, name === 'Survived' ? name : name + ' per game'))))),
      el('p', {}, `Damage, blocked, assist, kills and survival come from the ${games(t.detailed)} with a replay.`),
      ...[['Your tanks', 'Tank', data.tanks], ['Your maps', 'Map', data.maps]].map(([title, head, rows]) => el('section', {}, el('h2', {}, title),
        table([{ head, cell: r => r.name }, ...recordColumns, { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Blocked', num: true, cell: r => num(r.blocked) },
          { head: 'Assist', num: true, cell: r => num(r.assist) }, { head: 'Kills', num: true, cell: r => one(r.kills) }, { head: 'Survived', num: true, cell: r => r.detailed ? `${r.survived}/${r.detailed}` : '–' }], rows)))];
  },

  async deaths(map = data.death_maps[0]) {
    if (!map) return [el('section', {}, el('h2', {}, 'Death map'), el('div', { class: 'empty' }, 'No deaths recorded yet. They appear after your first imported match.'))];
    const d = await get('/api/deaths', { map }), mine = d.deaths.filter(x => x.mine), others = d.deaths.filter(x => !x.mine);
    const canvas = el('canvas', { role: 'img', 'aria-label': `${map}: ${mine.length} of your deaths and ${others.length} others` });
    let spots = [];
    const draw = () => {
      const p = plot(canvas, [...d.routes.flat(), ...d.deaths.map(x => [x.x, x.y])]); drawRoutes(p, d.routes);
      spots = [...others, ...mine].map(x => { const [px, py] = p.at(x.x, x.y); if (x.mine) dot(p.g, px, py, 9, COLORS.me); else cross(p.g, px, py, 4, COLORS.dim); return { px, py, x }; });
    };
    canvas.addEventListener('mousemove', e => {
      const box = canvas.getBoundingClientRect(), hit = spots.findLast(s => Math.hypot(s.px - e.clientX + box.left, s.py - e.clientY + box.top) < 14);
      hit ? showTip(e, `${hit.x.mine ? 'You' : 'Another player'} in ${hit.x.tank ?? 'an unknown tank'}\nDied at ${clock(hit.x.t)}`) : hideTip();
    });
    canvas.addEventListener('mouseleave', hideTip);
    return [el('section', {}, el('h2', {}, 'Where tanks die'),
      el('p', {}, 'Pale trails are routes tanks drove, so they sketch the map. This view isn\'t lined up with the in-game minimap yet, so it may be turned.'),
      el('div', { class: 'tools' }, picker('Map', data.death_maps.map(m => ({ key: m, name: m })), map, m => show('deaths', m)), `${mine.length} yours, ${others.length} others`),
      legend([COLORS.me, 'You'], [COLORS.dim, 'Everyone else (cross)']), canvas,
      el('details', {}, el('summary', {}, 'Your deaths as a list'), table([{ head: 'Tank', cell: r => r.tank ?? 'Unknown' }, { head: 'Time', num: true, cell: r => clock(r.t) }], mine, { open: r => show('match', r.match_id) }))), draw];
  },

  async builds(tank = data.tanks[0]?.key ?? data.all_tanks[0]?.key) {
    if (!tank) return [el('section', {}, el('h2', {}, 'Builds'), el('div', { class: 'empty' }, 'No builds recorded yet.'))];
    const b = await get('/api/builds', { tank });
    const list = (title, rows) => el('section', {}, el('h2', {}, title), rows.length ? table([{ head: 'Part', cell: r => r.label }, ...winColumns], rows) : el('div', { class: 'empty' }, 'None recorded for this tank yet.'));
    return [el('section', {}, el('h2', {}, `Suggested components for ${b.tank_name}`),
      el('p', {}, `From ${b.samples} ${b.tank_name} ${b.samples === 1 ? 'build' : 'builds'} used by other players in your matches. Your own build isn't in the replay, so it isn't counted.`),
      el('div', { class: 'tools' }, picker('Tank', data.all_tanks, tank, t => show('builds', t))),
      b.suggested.length ? el('div', { class: 'pick' }, b.suggested.map(s => el('div', {}, el('strong', {}, s.label), el('span', {}, `${pct(s.rate)} over ${games(s.games)}`))))
        : el('div', { class: 'empty' }, `Nothing to suggest yet. A component needs at least ${b.min_games} games on this tank and more wins than losses.`)),
      el('div', { class: 'two' }, list('Components', b.components), list('Talents', b.talents))];
  },

  people() {
    const rows = data.teammates, again = rows.filter(r => r.games > 1);
    const columns = [{ head: 'Player', cell: r => r.name }, { head: 'Squad', cell: r => r.squad ? 'Yes' : '' }, ...winColumns, { head: 'Your damage', num: true, cell: r => num(r.my_damage) }];
    return [el('section', {}, el('h2', {}, 'Best and worst teammates'),
      el('p', {}, 'Best first. Players with few games are ranked closer to the middle, because one win says little.'),
      again.length ? table(columns, again) : el('div', { class: 'empty' }, 'You haven\'t had the same teammate twice yet.')),
      el('section', {}, el('details', {}, el('summary', {}, `Played with once (${rows.length - again.length})`), table(columns, rows.filter(r => r.games === 1))))];
  },

  matches() {
    return [el('section', {}, el('h2', {}, 'Matches'), el('p', {}, 'Matches with a replay open to show health, movement and builds. The rest come from Tyr\'s log, which only knows the map, your tank and wins.'),
      data.games.length ? table([{ head: 'Played', cell: r => day(r.started_at) }, { head: 'Result', cell: r => result(r.won) }, { head: 'Map', cell: r => r.map ?? 'Unknown' }, { head: 'Tank', cell: r => r.tank_name },
        ...['kills', 'damage', 'blocked', 'assist'].map(k => ({ head: k[0].toUpperCase() + k.slice(1), num: true, cell: r => num(r[k]) })), { head: 'Died', num: true, cell: r => !r.detail ? '–' : r.died_at == null ? 'Survived' : clock(r.died_at) }, { head: 'Source', cell: r => r.detail ? 'Replay' : 'Log' }],
        data.games, { open: r => show('match', r.match_id), can: r => r.detail }) : el('div', { class: 'empty' }, 'No finished matches yet.'))];
  },

  async match(id) {
    const m = await get('/api/match', { id }), me = m.players.find(p => p.me), side = p => p.me ? 'me' : me && p.team === me.team ? 'ally' : 'enemy';
    const columns = [{ head: 'Player', cell: p => p.name }, { head: 'Tank', cell: p => p.tank }, ...['kills', 'damage', 'blocked', 'assist'].map(k => ({ head: k[0].toUpperCase() + k.slice(1), num: true, cell: p => num(p[k]) })),
      { head: 'Components', cell: p => p.components.join(', ') || '–' }];
    const canvas = el('canvas', { role: 'img', 'aria-label': 'Tank positions at the chosen time' }), time = el('span', { class: 'num' });
    const slider = el('input', { type: 'range', min: 0, max: Math.ceil(m.duration_s), value: 0, 'aria-label': 'Match time' });
    const routes = m.players.map(p => p.track.map(q => q.slice(1))), fell = new Map(m.deaths.map(d => [d.victim, d]));
    let timer;
    const draw = () => {
      const t = +slider.value, p = plot(canvas, [...routes.flat(), ...m.deaths.filter(d => d.x != null).map(d => [d.x, d.y])]);
      time.textContent = `${clock(t)} / ${clock(m.duration_s)}`; drawRoutes(p, routes);
      for (const who of m.players) {
        const death = fell.get(who.name), color = COLORS[side(who)];
        if (death && death.t <= t) { if (death.x != null) cross(p.g, ...p.at(death.x, death.y), who.me ? 8 : 5, color); continue; }
        const seen = who.track.findLast(q => q[0] <= t); if (!seen) continue;
        const [x, y] = p.at(seen[1], seen[2]); p.g.globalAlpha = t - seen[0] > 5 ? .4 : 1; dot(p.g, x, y, 7, color);
        p.g.fillStyle = COLORS.soft; p.g.font = `12px ${css('--sans')}`; p.g.fillText(who.tank, x + 11, y + 4); p.g.globalAlpha = 1;
      }
    };
    const stop = () => { clearInterval(timer); timer = null; play.textContent = 'Play'; };
    const play = el('button', { class: 'act', onclick: () => {
      if (timer) return stop(); if (+slider.value >= +slider.max) slider.value = 0; play.textContent = 'Pause';
      timer = setInterval(() => { slider.value = +slider.value + 1; draw(); if (+slider.value >= +slider.max) stop(); }, 125);
    } }, 'Play');
    slider.addEventListener('input', draw); cleanup = stop;
    return [el('section', {}, el('div', { class: 'tools' }, el('button', { class: 'act', onclick: () => show('matches') }, 'All matches')), el('h1', {}, m.map ?? 'Unknown map'),
      el('p', {}, `${day(m.started_at)}, ${clock(m.duration_s)} long. `, me && m.winning_team != null ? result(me.team === m.winning_team) : 'Result unknown', m.warnings.length ? `. Check: ${m.warnings.join('; ')}` : ''),
      me?.health.length ? [el('h2', {}, 'Your health'), health(me, m)] : null),
      el('section', {}, el('h2', {}, 'Movement'), el('p', {}, 'Tanks fade when the replay has had no new position for 5 seconds. Your own route isn\'t in the replay, only where you died.'),
        legend([COLORS.ally, 'Your team'], [COLORS.enemy, 'Enemy'], [COLORS.me, 'Where you died']), el('div', { class: 'tools' }, play, slider, time), canvas),
      ...[['Your team', p => side(p) !== 'enemy'], ['Enemy team', p => side(p) === 'enemy']].map(([title, keep]) => el('section', {}, el('h2', {}, title), table(columns, m.players.filter(keep), { mark: p => p.me }))), draw];
  },
};

function health(me, m) {
  const W = 1000, H = 220, L = 52, B = 26, top = Math.max(...me.health.map(h => h[1])), end = m.duration_s;
  const x = t => L + t / end * (W - L - 12), y = v => 12 + (1 - v / top) * (H - B - 12), at = t => me.health.findLast(h => h[0] <= t) ?? me.health[0];
  const last = me.health.at(-1), stop = last[1] <= 0 ? last[0] : end;
  const path = me.health.map(([t, v], i) => i ? `H${x(t)}V${y(v)}` : `M${x(t)},${y(v)}`).join('') + `H${x(stop)}`;
  const hair = svg('line', { y1: 12, y2: H - B, stroke: COLORS.soft, visibility: 'hidden' });
  const chart = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Your health, from ${me.health[0][1]} to ${last[1]}` },
    [0, .5, 1].map(f => [svg('line', { x1: L, x2: W - 12, y1: y(top * f), y2: y(top * f), stroke: COLORS.line }), svg('text', { x: L - 8, y: y(top * f) + 4, 'text-anchor': 'end', fill: COLORS.soft, 'font-size': 12 }, num(top * f))]),
    Array.from({ length: Math.floor(end / 60) + 1 }, (_, i) => svg('text', { x: x(i * 60), y: H - 8, 'text-anchor': 'middle', fill: COLORS.soft, 'font-size': 12 }, clock(i * 60))),
    svg('path', { d: path, fill: 'none', stroke: COLORS.me, 'stroke-width': 2, 'stroke-linejoin': 'round' }), hair);
  chart.addEventListener('mousemove', e => {
    const box = chart.getBoundingClientRect(), t = Math.max(0, Math.min(end, ((e.clientX - box.left) / box.width * W - L) / (W - L - 12) * end));
    hair.setAttribute('x1', x(t)); hair.setAttribute('x2', x(t)); hair.setAttribute('visibility', 'visible'); showTip(e, `${clock(t)}\n${num(t > stop ? 0 : at(t)[1])} health`);
  });
  chart.addEventListener('mouseleave', () => { hair.setAttribute('visibility', 'hidden'); hideTip(); });
  const changes = me.health.slice(1).map(([t, v], i) => ({ t, v, by: v - me.health[i][1] }));
  return el('div', {}, chart, el('details', {}, el('summary', {}, 'Every change as a list'),
    table([{ head: 'Time', num: true, cell: r => clock(r.t) }, { head: 'Change', num: true, cell: r => (r.by > 0 ? '+' : '') + num(r.by) }, { head: 'Health', num: true, cell: r => num(r.v) }], changes)));
}

let turn = 0, redraw = null;
async function show(name, arg) {
  const mine = ++turn; cleanup(); cleanup = () => {}; redraw = null; hideTip();
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.view === (name === 'match' ? 'matches' : name)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  try {
    if (name !== 'match') await load();  // new matches may have been imported
    const parts = await views[name](arg); if (mine !== turn) return;
    redraw = parts.find(p => typeof p === 'function') ?? null;
    view.replaceChildren(...parts.filter(p => p instanceof Node)); redraw?.();
  } catch (error) { if (mine === turn) view.replaceChildren(el('section', {}, el('h2', {}, 'That didn\'t load'), el('p', {}, error.message))); }
  scrollTo(0, 0);
}
addEventListener('resize', () => redraw?.());
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => show(b.dataset.view));

async function load() {
  data = await get('/api/overview');
  $('#who').textContent = data.name ?? '';
  const problem = !data.known ? 'I can\'t tell which player you are yet. Import three matches, or run: python -m tyr_tracker me "YourName"'
    : data.replay_count === 0 ? 'Tyr is set to keep 0 replays, so new matches may not be saved. Turn on replays in the game\'s settings.' : '';
  $('#notice').textContent = problem; $('#notice').hidden = !problem;
}
await show('record');
