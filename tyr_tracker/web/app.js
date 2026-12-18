// Player names come from other people, so text is only ever set as text, never as HTML.
const $ = s => document.querySelector(s), view = $('#view'), tip = $('#tip');
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
let COLORS;
const readColors = () => { COLORS = { ally: css('--ally'), enemy: css('--enemy'), me: css('--me'), line: css('--line'), soft: css('--soft'), dim: css('--dim'), ink: css('--ink'), ground: css('--ground') }; };
readColors();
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

const post = async (path, body) => {
  const reply = await fetch(path, { method: 'POST', headers: { 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify(body ?? {}) });
  const found = await reply.json().catch(() => null);
  if (!reply.ok) throw new Error(found?.error ?? `That didn't work (${reply.status})`);
  return found;
};
let toastTimer;
function toast(text) {
  const box = $('#toast'); box.textContent = text; box.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, 4000);
}
// Runs a control's work, and says so if it fails.
const doing = work => async event => { try { await work(event); } catch (error) { toast(error.message); } };
const desktop = window.tyrDesktop;  // only there in the desktop app
const picture = (kind, id) => id && el('img', { src: `/img/${kind}/${id}.png`, alt: '', loading: 'lazy' });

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
const everyone = { head: 'Everyone', num: true, cell: r => r.community ? pct(r.community.winrate) : '–' };
const legend = (...items) => el('div', { class: 'key' }, items.map(([color, text]) => el('span', {}, el('i', { style: `background:${color}` }), text)));
const result = (won, left) => won == null ? (left ? el('span', { title: 'The replay stops before the end-of-match scoreboard, so you left before the end.' }, 'Left early') : el('span', { title: 'Tyr\'s log records wins but not losses, and this match has no win in it. It was most likely a loss, or you left before the end.' }, 'No win recorded')) : el('span', { class: won ? 'win' : 'loss' }, won ? 'Win' : 'Loss');
const picker = (label, options, value, change) => el('select', { 'aria-label': label, onchange: e => change(e.target.value) },
  options.map(o => el('option', { value: o.key, selected: o.key === value }, o.name)));

// One scale for both axes, so distances stay true.
const images = {};
const loadImage = name => images[name] ??= new Promise(done => {
  const i = new Image(); i.onload = () => done(i); i.onerror = () => done(null); i.src = `/img/minimap/${name}.png`;
});
// With a fit, the view is the minimap picture; otherwise it is as big as the points.
function plot(canvas, points, fit, image) {
  const pictured = !!(fit && image);
  if (pictured) points = [[-fit.x * fit.size, -fit.y * fit.size], [(1 - fit.x) * fit.size, (1 - fit.y) * fit.size]];
  const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, pad = pictured ? 0 : 28;
  canvas.width = w * ratio; canvas.height = h * ratio;
  const g = canvas.getContext('2d'); g.scale(ratio, ratio);
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const k = Math.min((w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (y1 - y0 || 1));
  const at = (x, y) => [w / 2 + (x - (x0 + x1) / 2) * k, h / 2 + (y - (y0 + y1) / 2) * k];
  if (pictured) { g.globalAlpha = .62; g.drawImage(image, ...at(x0, y0), (x1 - x0) * k, (y1 - y0) * k); g.globalAlpha = 1; }
  return { g, w, h, k, at, pictured };
}
// A bigger step than this is a gap in the recording, not driving.
const JUMP = 8000;
function drawRoutes(p, routes) {
  if (p.pictured) return;
  p.g.strokeStyle = COLORS.soft; p.g.lineWidth = 5; p.g.lineJoin = 'round'; p.g.globalAlpha = .07;
  for (const route of routes) { p.g.beginPath(); route.forEach(([x, y], i) => p.g[i && Math.hypot(x - route[i - 1][0], y - route[i - 1][1]) < JUMP ? 'lineTo' : 'moveTo'](...p.at(x, y))); p.g.stroke(); }
  p.g.globalAlpha = 1;
}
// Adds up a soft spot of `size` world units per point, then colors the total.
function drawHeat(p, points, size) {
  const step = 4, w = Math.ceil(p.w / step), h = Math.ceil(p.h / step), sum = new Float32Array(w * h), soft = Math.max(size * p.k / step, 1.5), reach = Math.ceil(soft * 3);
  for (const [x, y, weight] of points) {
    const at = p.at(x, y), cx = at[0] / step, cy = at[1] / step;
    for (let j = Math.max(0, Math.floor(cy - reach)); j < Math.min(h, cy + reach); j++) for (let i = Math.max(0, Math.floor(cx - reach)); i < Math.min(w, cx + reach); i++)
      sum[j * w + i] += weight * Math.exp(-((i - cx) ** 2 + (j - cy) ** 2) / (2 * soft * soft));
  }
  const top = sum.reduce((a, b) => Math.max(a, b), 0); if (!top) return;
  const layer = el('canvas', { width: w, height: h }), g = layer.getContext('2d'), picture = g.createImageData(w, h);
  sum.forEach((value, i) => { const f = Math.sqrt(value / top); picture.data.set([255, 60 + 180 * f, 20 + 130 * f * f, f < .12 ? 0 : 60 + 170 * f], i * 4); });
  g.putImageData(picture, 0, 0); p.g.drawImage(layer, 0, 0, w * step, h * step);
}
// The same squares as the in-game minimap: A to J down, 1 to 0 across.
function drawSquares(p, fit) {
  const at = (u, v) => p.at((u - fit.x) * fit.size, (v - fit.y) * fit.size), cell = fit.size * p.k / 10;
  p.g.strokeStyle = 'rgba(255,255,255,.16)'; p.g.lineWidth = 1; p.g.beginPath();
  for (let i = 0; i <= 10; i++) { p.g.moveTo(...at(i / 10, 0)); p.g.lineTo(...at(i / 10, 1)); p.g.moveTo(...at(0, i / 10)); p.g.lineTo(...at(1, i / 10)); }
  p.g.stroke(); p.g.fillStyle = COLORS.soft; p.g.font = `12px ${css('--sans')}`;
  for (let i = 0; i < 10; i++) { const [x, y] = at(0, i / 10), [u, v] = at(i / 10, 0); p.g.fillText('ABCDEFGHIJ'[i], x - 16, y + cell / 2 + 4); p.g.fillText('1234567890'[i], u + cell / 2 - 3, v + 13); }
}
// Shade map squares: [['E9', value], ...], positive in the ally colour, negative in the enemy colour.
function shadeSquares(p, fit, values) {
  const most = Math.max(1, ...values.map(([, v]) => Math.abs(v))), cell = fit.size * p.k / 10;
  for (const [name, value] of values) {
    const row = 'ABCDEFGHIJ'.indexOf(name[0]), col = '1234567890'.indexOf(name[1]);
    if (row < 0 || col < 0 || !value) continue;
    const [x, y] = p.at((col / 10 - fit.x) * fit.size, (row / 10 - fit.y) * fit.size);
    p.g.globalAlpha = .15 + .45 * Math.abs(value) / most; p.g.fillStyle = value > 0 ? COLORS.ally : COLORS.enemy;
    p.g.fillRect(x + 1, y + 1, cell - 2, cell - 2); p.g.globalAlpha = 1;
  }
}
function tipList(list, source) {
  return list?.length ? [el('ul', { class: 'lessons' }, list.map(text => el('li', {}, text))), el('p', { class: 'note' }, source)] : [el('div', { class: 'empty' }, 'No tips for this tank yet.')];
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
    const t = data.total, pair = ([key, name]) => ({ key, name });
    const filters = el('div', { class: 'tools' },
      picker('Period', [['', 'All time'], ['1', 'Last 24 hours'], ['7', 'Last 7 days'], ['30', 'Last 30 days']].map(pair), filter.days, v => refilter('days', v)),
      picker('Tank', [['', 'All tanks'], ...data.played_tanks].map(pair), filter.tank, v => refilter('tank', v)),
      picker('Map', [['', 'All maps'], ...data.played_maps.map(m => [m, m])].map(pair), filter.map, v => refilter('map', v)),
      `${t.games} of ${games(data.every)}`);
    if (!t.games) return [filters, el('section', {}, el('div', { class: 'empty' }, data.every ? 'No matches fit these filters.' : 'No matches yet. Play one with this app open and it will appear here.'))];
    return [
      filters,
      el('section', { class: 'hero' },
        el('div', {}, el('h1', {}, t.unknown ? 'Win rate, at least' : 'Win rate'), el('div', { class: 'big' }, pct(t.unknown ? t.low : t.rate)),
          el('p', {}, t.unknown ? `${t.wins} won, ${t.losses} lost, ${t.unknown} unknown${t.left ? ` (${t.left} left early)` : ''}. Matches from before replays were saved only have Tyr's log, which records wins but not losses.`
            : `${t.wins} of ${games(t.games)}. ${t.games ? `True rate is likely ${pct(t.low)} to ${pct(t.high)}.` : ''}`)),
        el('div', { class: 'tiles' }, [[num(t.damage), 'Damage'], [num(t.blocked), 'Blocked'], [num(t.assist), 'Assist'], [one(t.kills), 'Kills'], [t.detailed ? `${t.survived}/${t.detailed}` : '–', 'Survived']]
          .map(([value, name]) => el('div', {}, el('strong', {}, value), el('span', {}, name === 'Survived' ? name : name + ' per game'))))),
      el('section', {}, el('h2', {}, 'Matches per day'), legend([COLORS.ally, 'Won'], [COLORS.enemy, 'Lost'], [COLORS.dim, 'Unknown']), trend(data.days)),
      el('p', {}, `"Everyone" is the average win rate in 938 matches other players shared in August 2026. Damage, blocked, assist and kills come from the ${games(t.scored)} where they're known, and survival from the ${games(t.detailed)} with a replay.`),
      ...[['Your tanks', 'Tank', data.tanks], ['Your maps', 'Map', data.maps]].map(([title, head, rows]) => el('section', {}, el('h2', {}, title),
        table([{ head, cell: r => r.name }, ...recordColumns, ...(head === 'Tank' ? [everyone] : []), { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Blocked', num: true, cell: r => num(r.blocked) },
          { head: 'Assist', num: true, cell: r => num(r.assist) }, { head: 'Kills', num: true, cell: r => one(r.kills) }, { head: 'Survived', num: true, cell: r => r.detailed ? `${r.survived}/${r.detailed}` : '–' }], rows)))];
  },

  async deaths(map = data.death_maps[0]) {
    if (!map) return [el('section', {}, el('h2', {}, 'Where you die'), el('div', { class: 'empty' }, 'No deaths recorded yet. They appear after your first match with a replay.'))];
    const d = await get('/api/deaths', { map, tank: heat.tank }), image = d.fit && await loadImage(d.fit.image);
    const teams = ['met', 'hurt', 'fights'].includes(heat.show), tm = teams ? await get('/api/team-map', { map, tank: heat.tank }) : null;
    const inTime = heat.show === 'time', chosen = x => heat.who === 'all' || x.side === heat.who;
    const deaths = d.deaths.filter(chosen), time = d.time.filter(chosen), seconds = time.reduce((sum, c) => sum + c.seconds, 0);
    const who = { me: 'You', ally: 'Your team', enemy: 'Enemies', all: 'Everyone' }, set = key => value => { heat[key] = value; show('deaths', map); };
    const canvas = el('canvas', { role: 'img', 'aria-label': `${map}: ${teams ? { met: 'where the teams met', hurt: 'where you took damage', fights: 'fights' }[heat.show] : inTime ? `${clock(seconds)} of time spent` : games(deaths.length).replace(/games?/, deaths.length === 1 ? 'death' : 'deaths')}, ${who[heat.who]}` });
    let spots = [];
    const draw = () => {
      const p = plot(canvas, [...d.routes.flat(), ...d.deaths.map(x => [x.x, x.y])], d.fit, image); drawRoutes(p, d.routes);
      if (teams) {
        if (heat.show === 'met') drawHeat(p, tm.contact.map(([x, y]) => [x, y, 1]), 1600);
        if (heat.show === 'hurt') drawHeat(p, tm.hurt.map(h => [h.x, h.y, h.amount]), 1600);
        if (p.pictured) drawSquares(p, d.fit);
        spots = [];
        if (heat.show === 'hurt') for (const h of tm.hurt) {
          const [px, py] = p.at(h.x, h.y);
          if (h.from) { const [fx, fy] = p.at(...h.from); p.g.strokeStyle = COLORS.enemy; p.g.globalAlpha = .35; p.g.lineWidth = 1.5; p.g.beginPath(); p.g.moveTo(fx, fy); p.g.lineTo(px, py); p.g.stroke(); p.g.globalAlpha = 1; }
          dot(p.g, px, py, 3 + Math.min(5, h.amount / 150), COLORS.me); spots.push({ px, py, h });
        }
        if (heat.show === 'fights') for (const f of tm.fights) {
          const [px, py] = p.at(f.x, f.y), color = f.killed > f.lost ? COLORS.ally : f.lost > f.killed ? COLORS.enemy : COLORS.dim;
          p.g.globalAlpha = .55; dot(p.g, px, py, 6 + 3 * (f.killed + f.lost), color); p.g.globalAlpha = 1; spots.push({ px, py, f });
        }
        return;
      }
      drawHeat(p, inTime ? time.map(c => [c.x, c.y, c.seconds]) : deaths.map(x => [x.x, x.y, 1]), inTime ? 1400 : 2400);
      if (p.pictured) drawSquares(p, d.fit);
      spots = inTime ? [] : deaths.map(x => { const [px, py] = p.at(x.x, x.y); if (x.side === 'me') dot(p.g, px, py, 7, COLORS.me); else cross(p.g, px, py, 5, COLORS[x.side] ?? '#fff'); return { px, py, x }; });
    };
    canvas.addEventListener('mousemove', e => {
      const box = canvas.getBoundingClientRect(), hit = spots.findLast(s => Math.hypot(s.px - e.clientX + box.left, s.py - e.clientY + box.top) < 14);
      if (hit?.h) return showTip(e, `You lost ${num(hit.h.amount)} health\n${hit.h.tank ? `${hit.h.exact ? 'From' : 'Likely from'} ${hit.h.tank}` : 'No enemy seen in range'}\nClick to open the match`);
      if (hit?.f) return showTip(e, `A fight: your team lost ${hit.f.lost}, the enemy lost ${hit.f.killed}\nClick to open the match`);
      hit ? showTip(e, `${{ me: 'You', ally: 'A teammate', enemy: 'An enemy' }[hit.x.side] ?? 'A player'} in ${hit.x.tank ?? 'an unknown tank'}\nDied at ${clock(hit.x.t)}${hit.x.square ? ` in ${hit.x.square}` : ''}`) : hideTip();
    });
    canvas.addEventListener('mouseleave', hideTip);
    canvas.addEventListener('click', e => {
      const box = canvas.getBoundingClientRect(), hit = spots.findLast(s => Math.hypot(s.px - e.clientX + box.left, s.py - e.clientY + box.top) < 14);
      const id = hit?.h?.match_id ?? hit?.f?.match_id ?? hit?.x?.match_id; if (id) { hideTip(); show('match', id); }
    });
    const mine = d.deaths.filter(x => x.side === 'me'), option = list => list.map(([key, name]) => ({ key, name }));
    const byTank = teams && heat.show === 'hurt' ? Object.entries(tm.hurt.reduce((a, h) => { const k = h.tank ?? 'No enemy seen in range'; a[k] = (a[k] ?? 0) + h.amount; return a; }, {})).sort((a, b) => b[1] - a[1]) : [];
    const hurtTotal = byTank.reduce((s, [, v]) => s + v, 0) || 1;
    const teamKey = { met: el('div', { class: 'key' }, 'Less contact', el('span', { class: 'ramp' }), 'More contact'),
      hurt: legend([COLORS.me, 'Where you lost health (bigger is more)'], [COLORS.enemy, 'Line to the likely source']),
      fights: legend([COLORS.ally, 'Your team lost fewer'], [COLORS.enemy, 'Your team lost more'], [COLORS.dim, 'Even']) }[heat.show];
    const teamNote = teams ? `From the reviews of your last ${games(tm.matches)} on this map. ${{ met: 'Bright areas are where tanks of the two teams were within 150 m of each other.', hurt: 'The game doesn\'t record who hit whom, so the source is the nearest enemy in range, except killing blows, which are exact.', fights: 'Each circle is a fight, bigger when more tanks died. Click one to open its match.' }[heat.show]}` : null;
    return [el('section', {}, el('h2', {}, teams ? 'Red against blue' : 'Where you die'),
      el('p', {}, `From ${games(d.matches)} on this map with a replay. ${mine.length < 10 ? 'That\'s too few to call a pattern yet, so treat bright spots as hints. ' : ''}`,
        !image ? 'This map isn\'t lined up with the in-game minimap yet, so it may be turned. Pale trails are routes tanks drove.' : d.fit?.approx ? 'This map is lined up from where tanks drove, not yet checked against the in-game minimap, so spots may be off by up to half a square.' : ''),
      el('div', { class: 'tools' }, picker('Map', data.death_maps.map(m => ({ key: m, name: m })), map, m => show('deaths', m)),
        picker('Show', option([['deaths', 'Deaths'], ['time', 'Time spent'], ['met', 'Where the teams met'], ['hurt', 'Where you took damage'], ['fights', 'Fights']]), heat.show, set('show')),
        teams ? null : picker('Whose', option(Object.entries(who)), heat.who, set('who')),
        picker('Your tank', option([['', 'Any tank'], ...data.played_tanks]), heat.tank, set('tank')),
        teams ? '' : inTime ? `${clock(seconds)} recorded` : `${deaths.length} ${deaths.length === 1 ? 'death' : 'deaths'}`),
      teamNote ? el('p', {}, teamNote) : null,
      teams ? teamKey : inTime ? el('div', { class: 'key' }, 'Less time', el('span', { class: 'ramp' }), 'More time') : legend([COLORS.me, 'You'], [COLORS.ally, 'Your team (cross)'], [COLORS.enemy, 'Enemy (cross)']), canvas,
      byTank.length ? el('div', { style: 'margin-top:20px' }, el('h3', {}, 'Damage you took here, by likely source'),
        table([{ head: 'Tank', cell: x => x[0] }, { head: 'Damage', num: true, cell: x => num(x[1]) }, { head: 'Share', cell: x => el('span', { class: 'share' }, el('i', { style: `width:${Math.round(x[1] / hurtTotal * 100)}%` }), pct(x[1] / hurtTotal)) }], byTank)) : null,
      inTime && heat.who !== 'me' ? el('p', { style: 'margin:12px 0 0' }, 'Other tanks only count while the game was sending you their position, so hidden enemies are missing.') : null),
    d.squares.length ? el('section', {}, el('h2', {}, 'By map square'), el('p', {}, 'Squares use the letters and numbers on Tyr\'s minimap. Your time there shows whether a square is dangerous or you just visit it often.'),
      table([{ head: 'Square', cell: r => r.square }, { head: 'Your deaths', num: true, cell: r => r.me }, { head: 'Your time', num: true, cell: r => clock(r.seconds) },
        { head: 'Team deaths', num: true, cell: r => r.ally }, { head: 'Enemy deaths', num: true, cell: r => r.enemy }], d.squares.slice(0, 12))) : null,
    el('section', {}, el('h2', {}, 'Your deaths'), mine.length ? table([{ head: 'Tank', cell: r => r.tank ?? 'Unknown' }, { head: 'Square', cell: r => r.square ?? '–' }, { head: 'Time', num: true, cell: r => clock(r.t) }], mine, { open: r => show('match', r.match_id) })
      : el('div', { class: 'empty' }, 'You haven\'t died in these matches.')), draw];
  },

  async builds(tank = data.tanks[0]?.key ?? data.all_tanks[0]?.key) {
    const [b, mine] = await Promise.all([get('/api/builds', { tank }), get('/api/my-builds'), getCatalog()]);
    const idOf = { talents: r => catalog.talents[`${tank}.${r.part}`]?.id, components: r => catalog.components[r.part]?.id };
    const list = (title, kind, rows) => el('section', {}, el('h2', {}, title), rows.length
      ? table([{ head: 'Part', cell: r => el('span', {}, picture(kind, idOf[kind](r)), r.label) }, ...winColumns], rows)
      : el('div', { class: 'empty' }, 'None recorded for this tank yet.'));
    const origin = x => x.source?.startsWith('Tyr Competitive Discord') ? 'competitive' : x.source?.startsWith('Tyr Discord') ? 'discord' : 'mine';
    const played = x => x.record ? x.record.wins + x.record.losses + x.record.unknown : 0;
    const ofTank = mine.filter(x => x.tank === tank)
      .sort((p, q) => q.in_use - p.in_use || (origin(p) !== 'mine') - (origin(q) !== 'mine') || played(q) - played(p) || q.id - p.id);
    const counts = { all: ofTank.length, mine: 0, discord: 0, competitive: 0 };
    ofTank.forEach(x => counts[origin(x)]++);
    if (!counts[buildSource]) buildSource = 'all';
    const here = ofTank.filter(x => buildSource === 'all' || origin(x) === buildSource), again = () => show('builds', tank);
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
      el('div', { class: 'tools' }, picker('Tank', data.all_tanks, tank, t => show('builds', t)), el('button', { class: 'act', onclick: () => show('edit', { tank }) }, 'Make a build')),
      el('section', {}, el('h2', {}, `Your ${b.tank_name} builds`),
        el('p', {}, 'Replays leave out your own build. Mark the one you\'re running, or turn on HUD reading in Settings, and your matches on this tank count toward it.'),
        sources.length > 2 ? el('div', { class: 'tools', role: 'group', 'aria-label': 'Where builds came from', style: 'margin:0 0 12px' }, sources.map(([k, label]) =>
          el('button', { class: buildSource === k ? 'act main' : 'act', 'aria-pressed': String(buildSource === k), onclick: () => { buildSource = k; again(); } }, `${label} (${counts[k]})`))) : null,
        here.length ? here.map(x => savedBuild(x, again)) : el('div', { class: 'empty' }, 'No saved builds for this tank.')),
      el('section', {}, el('h2', {}, 'Add builds from codes'), el('p', {}, 'These are the same codes Tyr\'s loadout screen imports and exports.'), paste,
        el('div', { class: 'tools', style: 'margin:12px 0 0' }, el('button', { class: 'act main', onclick: addCodes }, 'Add builds'))),
      el('section', {}, el('h2', {}, `Suggested components for ${b.tank_name}`),
        el('p', {}, `From ${b.samples} ${b.tank_name} ${b.samples === 1 ? 'build' : 'builds'} used by other players in your matches. Winning with a part doesn't prove the part caused it.`),
        b.suggested.length ? el('div', { class: 'pick' }, b.suggested.map(x => el('div', {}, el('strong', {}, x.label), el('span', {}, `${pct(x.rate)} over ${games(x.games)}`))))
          : el('div', { class: 'empty' }, `Nothing to suggest yet. A component needs at least ${b.min_games} games on this tank and more wins than losses.`)),
      el('div', { class: 'two' }, list('Components', 'components', b.components), list('Talents', 'talents', b.talents)),
      b.matchups?.length ? el('section', {}, el('h2', {}, `Against which tanks`),
        el('p', {}, `How each talent and component on ${b.tank_name} does when the enemy team has a given tank. Only pairings with ${b.min_games} or more games show, so a dash means too few games yet.`),
        table([{ head: 'Part', cell: x => x.label }, { head: 'Kind', cell: x => x.kind === 'talent' ? 'Talent' : 'Component' }, ...winColumns,
          { head: 'Damage', num: true, cell: x => num(x.damage) },
          { head: 'Best against', cell: x => x.best ? `${x.best.tank} ${pct(x.best.rate)} (${x.best.games})` : '–' },
          { head: 'Worst against', cell: x => x.worst ? `${x.worst.tank} ${pct(x.worst.rate)} (${x.worst.games})` : '–' }], b.matchups)) : null];
  },

  async edit({ tank, from }) {
    await getCatalog();
    const tree = catalog.trees[tank], old = from?.detail;
    const points = Object.fromEntries((old?.talents ?? []).map(t => [t.key, t.points]));
    const sorted = entries => entries.map(([key, v]) => ({ key, name: v.name })).sort((a, b) => a.name.localeCompare(b.name));
    const parts = [{ key: '', name: 'Empty' }, ...sorted(Object.entries(catalog.components))];
    const shells = sorted(Object.entries(catalog.ammo).filter(([, v]) => v.selectable));
    const chosen = [0, 1, 2].map(i => old?.components[i] ?? ''), ammo = [0, 1].map(i => old?.ammo[i] ?? 'Standard');
    const name = el('input', { type: 'text', maxlength: 40, value: old?.name ?? '', placeholder: 'Build name', 'aria-label': 'Build name' });
    const total = el('strong', {}), grid = el('div', { class: 'tree' });
    const draw = () => {
      total.textContent = `Points used: ${Object.values(points).reduce((a, b) => a + b, 0)}`;
      grid.replaceChildren(...tree.nodes.map(n => {
        const t = catalog.talents[n.talent], now = points[n.talent] ?? 0, step = by => () => { points[n.talent] = now + by; draw(); };
        return el('div', { class: 'node' + (now ? ' on' : ''), style: `grid-column:${n.tier + 1};grid-row:${n.row + 1}`, title: t.text }, picture('talents', t.id), t.name,
          el('div', {}, el('button', { 'aria-label': `Remove a point from ${t.name}`, disabled: now <= 0, onclick: step(-1) }, '−'), `${now}/${n.max}`,
            el('button', { 'aria-label': `Add a point to ${t.name}`, disabled: now >= n.max, onclick: step(1) }, '+')));
      }));
    };
    draw();
    const save = doing(async () => {
      const used = Object.fromEntries(Object.entries(points).filter(([, n]) => n));
      const r = await post('/api/builds/make', { tank, name: name.value, components: chosen.filter(Boolean), ammo, points: used });
      await show('builds', tank); await copy(r.code);
    });
    return [el('div', { class: 'tools' }, el('button', { class: 'act', onclick: () => show('builds', tank) }, 'Back to builds')),
      el('section', {}, el('h1', {}, `${catalog.tanks[tank]?.name ?? tank} build`),
        el('p', {}, 'Full builds use 31 points. The game decides which talents unlock others, so check the build there after importing it.'),
        el('div', { class: 'tools' }, name, chosen.map((v, i) => picker(`Component ${i + 1}`, parts, v, k => { chosen[i] = k; })),
          ammo.map((v, i) => picker(`Extra shell ${i + 1}`, shells, v, k => { ammo[i] = k; }))),
        el('div', { class: 'tools' }, total, el('button', { class: 'act main', onclick: save }, 'Save and copy code')), el('div', { class: 'scroll' }, grid))];
  },

  async settings() {
    const [s, h] = await Promise.all([get('/api/settings'), get('/api/health')]), app = await desktop?.get();
    const name = p => `${p.name ?? `Unknown (${p.steam_id.slice(-4)})`} (${games(p.games)})`;
    const group = (title, people) => people.length ? el('optgroup', { label: title }, people.map(p => el('option', { value: p.steam_id, selected: p.steam_id === s.me }, name(p)))) : null;
    const choose = doing(async e => {
      await post('/api/me', { steam_id: e.target.value });
      filter = { days: '', tank: '', map: '' }; heat.tank = ''; await show('record');
watchStatus(); toast(`Now showing ${data.name ?? 'this player'}`);
    });
    const tick = (title, text, key) => el('label', { class: 'row' }, el('span', {}, title, el('small', {}, text)),
      el('input', { type: 'checkbox', checked: app[key], onchange: doing(e => desktop.set({ [key]: e.target.checked })) }));
    updateLabel = el('span', {}, updateText(app?.update));
    return [
      el('section', {}, el('h2', {}, 'Active player'),
        el('p', {}, 'All stats are for this player. Accounts that played on this PC have their full history. Anyone else only has the matches you shared that have a replay.'),
        s.people.length ? el('select', { 'aria-label': 'Active player', onchange: choose }, s.me ? null : el('option', {}, 'Choose a player'),
          group('Played on this PC', s.people.filter(p => p.local)), group('Seen in your matches', s.people.filter(p => !p.local)))
          : el('div', { class: 'empty' }, 'No players yet. They appear after the first imported match.')),
      el('section', {}, el('h2', {}, 'Colors'), el('div', { class: 'themes' }, THEMES.map(([key, title]) => el('button', { 'data-theme': key, 'aria-pressed': String(s.theme === key),
        onclick: doing(async () => { await post('/api/settings', { theme: key }); setTheme(key); await show('settings'); }) }, el('i'), el('span', {}, title))))),
      el('section', {}, el('h2', {}, 'Sound'),
        el('label', { class: 'row' }, el('span', {}, 'When a match is imported', el('small', {}, 'Plays a short tune: rising for a win, falling for a loss.')),
          el('select', { 'aria-label': 'Match sound', onchange: doing(async e => { const r = await post('/api/settings', { sound: e.target.value }); sound = { sound: r.sound, volume: r.volume }; chime(true); }) },
            [['chime', 'Chime'], ['soft', 'Soft'], ['off', 'Off']].map(([v, text]) => el('option', { value: v, selected: s.sound === v }, text)))),
        el('label', { class: 'row' }, el('span', {}, 'Volume'),
          el('input', { type: 'range', min: 0, max: 100, step: 5, value: s.volume, 'aria-label': 'Volume', onchange: doing(async e => {
            const r = await post('/api/settings', { volume: +e.target.value }); sound = { sound: r.sound, volume: r.volume }; chime(false, true);
          }) }))),
      el('section', {}, el('h2', {}, 'Suggestions'), el('label', { class: 'row' },
        el('span', {}, 'Games needed before suggesting a component', el('small', {}, 'Higher is more reliable. Lower gives suggestions sooner.')),
        el('input', { type: 'number', min: 1, max: 100, value: s.min_games, onchange: doing(async e => {
          const r = await post('/api/settings', { min_games: Math.round(+e.target.value) }); e.target.value = r.min_games;
        }) }))),
      el('section', {}, el('h2', {}, 'Performance'),
        el('label', { class: 'row' }, el('span', {}, 'Wait for Tyr to close before reading replays', el('small', {}, 'New replays are still copied right away, so none is lost. Reading them takes a few seconds of CPU each, which this leaves for after you play.')),
          el('input', { type: 'checkbox', checked: s.pause_while_playing, onchange: doing(e => post('/api/settings', { pause_while_playing: e.target.checked })) })),
        el('label', { class: 'row' }, el('span', {}, 'Look for new matches every', el('small', {}, 'Less often uses a little less of your PC between matches.')),
          el('select', { 'aria-label': 'Look for new matches every', onchange: doing(e => post('/api/settings', { check_every: +e.target.value })) },
            [[10, '10 seconds'], [30, '30 seconds'], [60, 'minute'], [120, '2 minutes']].map(([v, text]) => el('option', { value: v, selected: s.check_every === v }, text))))),
      desktop ? el('section', {}, el('h2', {}, 'App'),
        tick('Start with Windows', 'Starts hidden in the tray, so no match is missed.', 'startWithWindows'),
        tick('Keep running when closed', 'Closing the window leaves the app importing in the tray.', 'keepRunning'),
        tick('Save builds I export', 'While on, checks the clipboard for Tyr build codes, so pressing Export in Tyr saves the build here and counts your next matches on that tank toward it. Anything else you copy is ignored.', 'pickUpBuilds'),
        tick('Read my build from the HUD', 'While Tyr is running, looks for the shell and component icons on your HUD every 30 seconds until it finds them, then every 4 minutes, so each match counts toward the saved build you really used. Only the icon names are kept, never a picture.', 'readHud'),
        tick('Update automatically', 'Downloads updates in the background and installs them when you quit.', 'autoUpdate'),
        el('div', { class: 'tools', style: 'margin:16px 0 0' }, el('button', { class: 'act', onclick: doing(() => desktop.openData()) }, 'Open data folder'),
          el('button', { class: 'act', onclick: doing(() => desktop.moveData()) }, 'Use another data folder'),
          el('button', { class: 'act', onclick: doing(() => desktop.checkForUpdate()) }, 'Check for updates'), updateLabel)) : null,
      importing(h),
      el('section', {}, el('h2', {}, 'About'),
        el('p', {}, `Tyr Up Stats ${s.version}. Game data version ${s.game_data ?? 'unknown'}.${data.last_check ? ` Last looked for new matches ${day(data.last_check)}.` : ''}`),
        el('p', {}, 'Your stats stay on this PC. Game data and images belong to Stoke Games and are used under their GameData licence. Stoke Games doesn\'t make or endorse this app.'))];
  },

  people() {
    const rows = data.teammates, again = rows.filter(r => r.games > 1);
    const columns = [{ head: 'Player', cell: r => r.name }, { head: 'Squad', cell: r => r.squad ? 'Yes' : '' }, ...winColumns, { head: 'Your damage', num: true, cell: r => num(r.my_damage) }];
    return [el('section', {}, el('h2', {}, 'Best and worst teammates'),
      el('p', {}, 'Best first. Players with few games are ranked closer to the middle, because one win says little.'),
      again.length ? table(columns, again) : el('div', { class: 'empty' }, 'You haven\'t had the same teammate twice yet.')),
      el('section', {}, el('details', {}, el('summary', {}, `Played with once (${rows.length - again.length})`), table(columns, rows.filter(r => r.games === 1)))),
      el('section', {}, el('h2', {}, 'Enemy tanks'), el('p', {}, 'Your record when each tank is on the other team. The tanks that kill you most come first.'),
        data.against.length ? table([{ head: 'Tank', cell: r => r.name }, { head: 'Killed you', num: true, cell: r => r.killed_you }, { head: 'You killed', num: true, cell: r => r.you_killed }, ...winColumns], data.against)
          : el('div', { class: 'empty' }, 'This needs matches with a replay.'))];
  },

  matches() {
    return [el('section', {}, el('h2', {}, 'Matches'), el('p', {}, 'Matches with a replay open to show health, movement and builds. The rest come from Tyr\'s log, which only knows the map, your tank and wins.'),
      data.games.length ? table([{ head: 'Played', cell: r => day(r.started_at) }, { head: 'Result', cell: r => result(r.won, r.left) }, { head: 'Map', cell: r => r.map ?? 'Unknown' }, { head: 'Tank', cell: r => r.tank_name },
        ...['kills', 'damage', 'blocked', 'assist'].map(k => ({ head: k[0].toUpperCase() + k.slice(1), num: true, cell: r => num(r[k]) })), { head: 'Died', num: true, cell: r => !r.detail ? '–' : r.died_at == null ? 'Survived' : clock(r.died_at) }, { head: 'Source', cell: r => r.detail ? 'Replay' : 'Log' }],
        data.games, { open: r => show('match', r.match_id), can: r => r.detail }) : el('div', { class: 'empty' }, 'No finished matches yet.'))];
  },

  async briefing({ map, tank } = {}) {
    map ??= data.played_maps.includes(data.death_maps[0]) ? data.death_maps[0] : data.played_maps[0];
    if (!map) return [el('section', {}, el('h1', {}, 'Briefing'), el('div', { class: 'empty' }, 'Play a match and a briefing for its map appears here.'))];
    const b = await get('/api/briefing', { map, tank: tank ?? '' }), pos = b.positions, image = b.fit && await loadImage(b.fit.image);
    const tankChoices = [...b.tanks.map(t => ({ key: t.key, name: `${t.name} (${games(t.games)})` })), ...data.all_tanks.filter(t => !b.tanks.some(x => x.key === t.key))];
    const canvas = pos && b.fit ? el('canvas', { role: 'img', 'aria-label': `${b.tank_name} on ${map}: squares shaded by damage dealt minus taken a minute` }) : null;
    const draw = () => {
      if (!canvas) return;
      const p = plot(canvas, [], b.fit, image);
      if (!p.pictured) return;
      shadeSquares(p, b.fit, pos.squares.map(s => [s.square, s.net_per_min])); drawSquares(p, b.fit);
    };
    const rateOf = r => r.rate == null ? (r.low == null ? '–' : `${pct(r.low)}–${pct(r.high)}`) : pct(r.rate);
    return [
      el('section', {}, el('h1', {}, `Briefing: ${map}`),
        el('div', { class: 'tools' }, picker('Map', data.played_maps.map(m => ({ key: m, name: m })), map, m => show('briefing', { map: m })),
          b.tank ? picker('Tank', tankChoices, b.tank, t => show('briefing', { map, tank: t })) : null),
        el('p', {}, 'What your matches say about this map. Each line says how many games it rests on; a handful of games is a hint, not a rule.'),
        el('div', { class: 'findings' }, b.lines.map(text => el('div', { class: 'finding' }, el('p', {}, text)))),
        b.build ? el('div', { class: 'tools', style: 'margin-top:14px' }, el('button', { class: 'act main', onclick: () => copy(b.build.code) }, `Copy ${b.build.name}`))
          : b.tank ? el('p', { class: 'note' }, `No build pick yet: none of your ${b.tank_name} builds has 3 games with a result. Matches are put on a build by HUD reading, by the build you last exported in Tyr, or by the main talent when only one of your builds has it.`) : null),
      pos ? el('section', {}, el('h2', {}, `Where ${b.tank_name} does well`),
        el('p', {}, `From every ${b.tank_name} in your replays on ${map}: ${pos.matches} ${pos.matches === 1 ? 'match' : 'matches'}, ${pos.players} ${pos.players === 1 ? 'driver' : 'drivers'}. Squares in your team's colour dealt more damage than they took a minute; squares in the enemy colour took more. Only squares with at least a minute of driving count.`),
          b.fit?.approx ? el('p', { class: 'note' }, 'This map is lined up from where tanks drove, not yet checked against the in-game minimap, so squares may be off by up to half a square.') : null,
          el('div', { class: 'two' }, canvas ?? el('div', { class: 'empty' }, 'No minimap for this map yet.'),
            pos.squares.length ? table([{ head: 'Square', cell: s => s.square }, { head: 'Minutes', num: true, cell: s => s.minutes }, { head: 'Dealt a min', num: true, cell: s => num(s.dealt_per_min) },
              { head: 'Taken a min', num: true, cell: s => num(s.taken_per_min) }, { head: 'Deaths', num: true, cell: s => s.deaths }], pos.squares)
              : el('div', { class: 'empty' }, `Not enough ${b.tank_name} driving on ${map} yet.`))) : null,
      el('div', { class: 'two' },
        el('section', {}, el('h2', {}, 'Your tanks here'), b.tanks.length ? table([{ head: 'Tank', cell: t => t.name }, { head: 'Games', num: true, cell: t => t.games }, { head: 'Win rate', num: true, cell: rateOf },
          { head: 'Damage', num: true, cell: t => num(t.damage) }], b.tanks, { open: t => show('briefing', { map, tank: t.key }) }) : el('div', { class: 'empty' }, 'None yet.')),
        el('section', {}, el('h2', {}, 'Where and what kills you'), el('p', {}, `${b.deaths} ${b.deaths === 1 ? 'death' : 'deaths'} here in replays.`),
          table([{ head: 'Square', cell: x => x[0] }, { head: 'Deaths', num: true, cell: x => x[1] }], b.death_squares.slice(0, 6)),
          el('h3', { style: 'margin-top:20px' }, 'Killed by'), table([{ head: 'Tank', cell: x => x[0] }, { head: 'Times', num: true, cell: x => x[1] }], b.killers.slice(0, 6)))),
      b.tank ? el('section', {}, el('h2', {}, `Playing ${b.tank_name}`), ...tipList(b.tips, b.tips_source)) : null,
      draw];
  },
  async insights() {
    const o = await get('/api/insights');
    if (!o || !o.games) return [el('section', {}, el('h2', {}, 'Insights'), el('div', { class: 'empty' }, 'Play a few matches with replays on, and patterns show up here.'))];
    const tile = (label, value, note) => el('div', {}, el('strong', {}, value), el('span', {}, label), note ? el('small', {}, note) : null);
    const s = o.streaks, p = o.periods, h = o.habits, t = o.tilt;
    const rateOf = r => r.rate == null ? '–' : pct(r.rate);
    const versus = (a, b) => a.rate == null || b.rate == null ? '' : `${a.rate >= b.rate ? '+' : '−'}${Math.round(Math.abs(a.rate - b.rate) * 100)} points`;
    const share = v => el('span', { class: 'share' }, el('i', { style: `width:${Math.round(v * 100)}%` }), pct(v));
    const LABELS = { tilt: 'After a loss', sessions: 'Through a session', squad: 'Squad or solo', alone: 'Dying alone', first: 'First kill', threat: 'Biggest threat', nemesis: 'Nemesis', keystone: 'Main talent matchup' };
    return [
      el('section', {}, el('h1', {}, 'Insights'), el('p', {}, `From ${games(o.games)}. Patterns need at least 5 games behind them before they show, and every number says how many games it rests on. These are patterns, not proof of cause.`),
        o.findings.length ? el('div', { class: 'findings' }, o.findings.map(([kind, text]) => el('div', { class: 'finding' }, el('b', {}, LABELS[kind] ?? kind), el('p', {}, text))))
          : el('div', { class: 'empty' }, 'Nothing stands out yet. Findings appear as more matches come in.')),
      el('section', {}, el('h2', {}, 'Form'), el('div', { class: 'tiles six' },
        tile('Current streak', s.current ? `${s.current} ${s.current_won ? 'won' : 'lost'}` : '–'), tile('Longest winning run', s.longest_win || '–'), tile('Longest losing run', s.longest_loss || '–'),
        tile('Last 10 known', rateOf(p.last_ten), `${p.last_ten.games} with a result`), tile('This week', rateOf(p.this_week), `${p.this_week.games} games`),
        tile('Week before', rateOf(p.last_week), p.last_week.games ? `${p.last_week.games} games` : 'no games'))),
      h ? el('section', {}, el('h2', {}, 'How you fight'), el('p', {}, `Averages over the reviews of your last ${games(h.matches)} with a replay. Open any match for its own breakdown.`),
        el('div', { class: 'tiles six seven' }, tile('Damage taken', num(h.taken), 'per match'), tile('Time alive', pct(h.alive_share), 'of each match'),
          tile('Nearest teammate', h.ally_gap_m == null ? '–' : `${Math.round(h.ally_gap_m)} m`, 'on average'), tile('Deaths far from help', `${h.died_alone} of ${h.died}`, 'over 120 m from a teammate'),
          tile('After the first hit', h.lasted_after_first_hit == null ? '–' : `${Math.round(h.lasted_after_first_hit)} s`, 'until you died'), tile('Fights', `${h.fights_ahead} ahead, ${h.fights_behind} behind`, `of ${h.fights}`),
          tile('Hit range', h.hit_range_m == null ? '–' : `${h.hit_range_m} m`, h.hit_range_won_m != null && h.hit_range_lost_m != null ? `${h.hit_range_won_m} m in wins, ${h.hit_range_lost_m} m in losses` : 'middle distance of your hits')),
        el('div', { class: 'two', style: 'margin-top:20px' },
          el('div', {}, el('h3', {}, 'Who hurts you'), table([{ head: 'Likely source', cell: x => x[0] }, { head: 'Share of damage you take', cell: x => share(x[1]) }], h.taken_by)),
          el('div', {}, el('h3', {}, 'The first kill'), table([{ head: 'First kill', cell: x => x[0] }, ...winColumns], [['Your team', h.first_kill.ours], ['Enemy team', h.first_kill.theirs]].map(([k, v]) => ({ 0: k, ...v })), {})))) : null,
      o.keystones.length ? el('section', {}, el('h2', {}, 'Main talents'), el('p', {}, 'Your main talent is in every replay, so this works without saved builds. Open one to see how it does against each enemy tank.'),
        ...o.keystones.map(k => el('details', { class: 'block' }, el('summary', {}, el('b', {}, `${k.name}`), ` on ${k.tank_name}: ${k.games ? `${rateOf(k)} over ${games(k.games)}` : 'no results yet'}, ${num(k.damage)} damage, ${num(k.blocked)} blocked`),
          table([{ head: 'Enemy has', cell: x => x.tank }, ...winColumns, { head: 'Your damage', num: true, cell: x => num(x.damage) }], k.against)))) : null,
      el('section', {}, el('h2', {}, 'Momentum and tilt'), el('p', {}, 'Games that follow within 45 minutes of another, and games by their place in a session.'),
        table([{ head: '', cell: x => x.name }, ...winColumns, { head: 'Against the other', num: true, cell: x => x.diff }],
          [{ name: 'After a win', ...t.after_win, diff: versus(t.after_win, t.after_loss) }, { name: 'After a loss', ...t.after_loss, diff: versus(t.after_loss, t.after_win) },
           { name: 'First three of a session', ...t.first_three, diff: versus(t.first_three, t.later) }, { name: 'Later in a session', ...t.later, diff: versus(t.later, t.first_three) }])),
      el('section', {}, el('h2', {}, 'Sessions'), el('p', {}, 'A session is a run of games with less than 45 minutes between them.'),
        table([{ head: 'Started', cell: x => day(x.start) }, { head: 'Games', num: true, cell: x => x.played }, { head: 'Won', num: true, cell: x => x.wins }, { head: 'Lost', num: true, cell: x => x.losses },
          { head: 'Win rate', num: true, cell: rateOf }, { head: 'Damage', num: true, cell: x => num(x.damage) }], o.sessions)),
      el('div', { class: 'two' },
        el('section', {}, el('h2', {}, 'Time of day'), table([{ head: 'Hour', cell: x => `${String(x.hour).padStart(2, '0')}:00` }, ...winColumns], o.times.hours)),
        el('section', {}, el('h2', {}, 'Day of the week'), table([{ head: 'Day', cell: x => x.day }, ...winColumns], o.times.days),
          el('h2', { style: 'margin-top:24px' }, 'Match length'), table([{ head: 'Length', cell: x => x.band }, ...winColumns], o.lengths))),
      el('section', {}, el('h2', {}, 'Kills and deaths'), el('p', {}, `From replays: you died ${o.killers.deaths} times and got ${o.killers.kills} kills.`),
        el('div', { class: 'two' },
          el('div', {}, el('h3', {}, 'What kills you'), table([{ head: 'Tank', cell: x => x[0] }, { head: 'Times', num: true, cell: x => x[1] }], o.killers.killed_by_tank.slice(0, 8)),
            el('h3', { style: 'margin-top:20px' }, 'Who kills you'), table([{ head: 'Player', cell: x => x[0] }, { head: 'Times', num: true, cell: x => x[1] }], o.killers.killed_by_player.slice(0, 8))),
          el('div', {}, el('h3', {}, 'What you kill'), table([{ head: 'Tank', cell: x => x[0] }, { head: 'Times', num: true, cell: x => x[1] }], o.killers.you_killed_tank.slice(0, 8)),
            el('h3', { style: 'margin-top:20px' }, 'Squad or solo'), table([{ head: '', cell: x => x.name }, ...winColumns], [{ name: 'In a squad', ...o.squad.squad }, { name: 'Alone', ...o.squad.solo }])))),
    ];
  },

  async match(id) {
    const m = await get('/api/match', { id }), r = m.review, me = m.players.find(p => p.me), you = r.me;
    const side = p => p.me ? 'me' : me && p.team === me.team ? 'ally' : 'enemy', byName = new Map(m.players.map(p => [p.name, p]));
    const teamSide = team => me ? (team === me.team ? 'ally' : 'enemy') : team === 0 ? 'ally' : 'enemy';
    const columns = [{ head: 'Player', cell: p => p.name }, { head: 'Tank', cell: p => p.tank }, ...['kills', 'damage', 'blocked', 'assist'].map(k => ({ head: k[0].toUpperCase() + k.slice(1), num: true, cell: p => num(p[k]) })),
      { head: 'Components', cell: p => p.components.join(', ') || '–' }];
    const image = m.fit && await loadImage(m.fit.image);
    const canvas = el('canvas', { role: 'img', 'aria-label': 'The match on the map' }), time = el('span', { class: 'num' });
    const slider = el('input', { type: 'range', min: 0, max: Math.ceil(m.duration_s), value: Math.ceil(m.duration_s), 'aria-label': 'Match time' });
    const routes = m.players.map(p => p.track.map(q => q.slice(1))), fell = new Map(m.deaths.map(d => [d.victim, d]));
    const where = (name, t) => { const q = byName.get(name)?.track.findLast(q => q[0] <= t); return q && t - q[0] <= 3 ? [q[1], q[2]] : null; };
    const view = { layer: 'damage', who: 'all', lines: true };
    const layers = [['playback', 'Tanks at a moment'], ['damage', 'Damage taken'], ['contact', 'Where the teams met'], ['fights', 'Fights']];
    const whose = { all: 'Everyone', me: 'You', ally: 'Your team', enemy: 'Enemies' };
    const chosenHit = h => view.who === 'all' || (view.who === 'me' ? h.victim === me?.name : teamSide(h.team) === view.who && h.victim !== me?.name || (view.who === 'ally' && h.victim === me?.name));
    let timer, spots = [];
    const draw = () => {
      const t = +slider.value, p = plot(canvas, [...routes.flat(), ...m.deaths.filter(d => d.x != null).map(d => [d.x, d.y])], m.fit, image);
      time.textContent = `${clock(t)} / ${clock(m.duration_s)}`; drawRoutes(p, routes); if (p.pictured) drawSquares(p, m.fit);
      spots = [];
      if (view.layer === 'playback') {
        for (const who of m.players) {
          const death = fell.get(who.name), color = COLORS[side(who)];
          if (death && death.t <= t) { if (death.x != null) cross(p.g, ...p.at(death.x, death.y), who.me ? 8 : 5, color); continue; }
          const seen = who.track.findLast(q => q[0] <= t); if (!seen) continue;
          const [x, y] = p.at(seen[1], seen[2]); p.g.globalAlpha = t - seen[0] > 5 ? .4 : 1; dot(p.g, x, y, 7, color);
          p.g.fillStyle = p.pictured ? '#fff' : COLORS.soft; p.g.font = `12px ${css('--sans')}`; p.g.fillText(who.tank, x + 11, y + 4); p.g.globalAlpha = 1;
        }
      } else if (view.layer === 'damage') {
        const shown = r.hits.filter(h => h.t <= t && h.x != null && chosenHit(h));
        drawHeat(p, shown.map(h => [h.x, h.y, h.amount]), 1600);
        for (const h of shown) {
          const [x, y] = p.at(h.x, h.y), color = h.victim === me?.name ? COLORS.me : COLORS[teamSide(h.team)];
          if (view.lines && h.source) {
            const from = where(h.source, h.t);
            if (from) { p.g.strokeStyle = color; p.g.globalAlpha = h.exact ? .9 : .35; p.g.lineWidth = h.exact ? 2 : 1; p.g.beginPath(); p.g.moveTo(...p.at(...from)); p.g.lineTo(x, y); p.g.stroke(); p.g.globalAlpha = 1; }
          }
          dot(p.g, x, y, Math.min(9, 3 + Math.sqrt(h.amount) / 5), color); spots.push({ px: x, py: y, h });
        }
        for (const d of m.deaths) if (d.t <= t && d.x != null) cross(p.g, ...p.at(d.x, d.y), 7, '#fff');
      } else if (view.layer === 'contact') {
        drawHeat(p, r.contacts.filter(c => c[0] <= t).map(c => [c[1], c[2], 1]), 1800);
      } else {
        for (const f of r.fights.filter(f => f.start <= t)) {
          const [x, y] = p.at(f.x, f.y), color = f.killed > f.lost ? COLORS.ally : f.lost > f.killed ? COLORS.enemy : COLORS.soft;
          p.g.beginPath(); p.g.arc(x, y, 10 + Math.sqrt(f.taken + f.dealt) / 6, 0, 7); p.g.fillStyle = color; p.g.globalAlpha = .28; p.g.fill(); p.g.globalAlpha = 1;
          p.g.lineWidth = 2; p.g.strokeStyle = color; p.g.stroke(); spots.push({ px: x, py: y, f });
        }
      }
    };
    canvas.addEventListener('mousemove', e => {
      const box = canvas.getBoundingClientRect(), hit = spots.findLast(s => Math.hypot(s.px - e.clientX + box.left, s.py - e.clientY + box.top) < 12);
      if (!hit) return hideTip();
      if (hit.f) return showTip(e, fightText(hit.f));
      const h = hit.h, victim = byName.get(h.victim);
      showTip(e, `${h.victim === me?.name ? 'You' : h.victim} (${victim?.tank ?? '?'}) lost ${num(h.amount)} health at ${clock(h.t)}${h.square ? ` in ${h.square}` : ''}\n` +
        (h.source ? `${h.exact ? 'Killed by' : 'Likely from'} ${h.source === me?.name ? 'you' : h.source} (${h.source_tank ?? '?'})${h.range ? `, ${Math.round(h.range / 100)} m away` : ''}` : 'No enemy in sight was close enough to name a source'));
    });
    canvas.addEventListener('mouseleave', hideTip);
    const fightText = f => `${clock(f.start)} to ${clock(f.end)}${f.square ? ` in ${f.square}` : ''}\nYour team lost ${f.lost} and killed ${f.killed}\nDamage taken ${num(f.taken)}, dealt ${num(f.dealt)}`;
    const stop = () => { clearInterval(timer); timer = null; play.textContent = 'Play'; };
    const play = el('button', { class: 'act', onclick: () => {
      if (timer) return stop(); if (+slider.value >= +slider.max) slider.value = 0; play.textContent = 'Pause';
      timer = setInterval(() => { slider.value = +slider.value + 1; draw(); if (+slider.value >= +slider.max) stop(); }, 125);
    } }, 'Play');
    slider.addEventListener('input', draw); cleanup = stop;
    const set = key => value => { view[key] = value; if (key === 'layer' && value === 'playback' && +slider.value >= +slider.max) slider.value = 0; redraw(); };
    const controls = el('div', { class: 'tools' }), lineBox = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: view.lines, onchange: e => { view.lines = e.target.checked; draw(); } }), 'Lines to the likely source');
    const keys = el('div', {});
    const redraw = () => {
      controls.replaceChildren(picker('Show', layers.map(([key, name]) => ({ key, name })), view.layer, set('layer')),
        view.layer === 'damage' ? picker('Whose damage', Object.entries(whose).map(([key, name]) => ({ key, name })), view.who, set('who')) : '', view.layer === 'damage' ? lineBox : '');
      keys.replaceChildren(view.layer === 'playback' ? legend([COLORS.ally, 'Your team'], [COLORS.enemy, 'Enemy'], [COLORS.me, 'You'])
        : view.layer === 'damage' ? el('p', {}, 'Each dot is a loss of health where the tank was; bigger dots are bigger hits. A line runs to the nearest enemy in range at that moment, so it is the likely source, not a certainty. Solid lines are killing blows, which the replay names exactly. White crosses are deaths.')
        : view.layer === 'contact' ? el('p', {}, 'Bright areas are where tanks of both teams were within 150 m of each other. Only enemies the game showed you count.')
        : el('p', {}, 'Each circle is a fight: green when your team killed more, red when it lost more. Bigger circles saw more damage.'));
      draw();
    };
    const tile = (label, value, note) => el('div', {}, el('strong', {}, value), el('span', {}, label), note ? el('small', {}, note) : null);
    const won = me && m.winning_team != null ? me.team === m.winning_team : null;
    const damageChart = teamDamage(r.damage_over_time, m.duration_s, me?.team ?? 0);
    const hitsOnMe = r.hits.filter(h => h.victim === me?.name);
    return [el('section', {}, el('div', { class: 'tools' }, el('button', { class: 'act', onclick: () => show('matches') }, 'All matches')),
      el('h1', {}, m.map ?? 'Unknown map'),
      el('p', {}, `${day(m.started_at)}, ${clock(m.duration_s)} long. `, won == null ? 'Result unknown' : result(won), m.warnings.length ? `. Check: ${m.warnings.join('; ')}` : ''),
      you ? el('div', { class: 'tiles six' }, tile('Damage dealt', num(me.damage), me.damage == null ? 'not recorded' : null), tile('Kills', num(me.kills)),
        tile('Damage taken', num(you.taken)), tile(you.died ? 'Alive for' : 'Survived', clock(you.alive), you.died && you.killer ? `killed by ${you.killer_tank ?? you.killer}` : null),
        tile('Driven', `${num(you.travelled_m)} m`), tile('Nearest teammate', you.ally_gap_m == null ? '–' : `${you.ally_gap_m} m`, 'on average')) : null),
      r.lessons.length ? el('section', {}, el('h2', {}, 'What happened'), el('ul', { class: 'lessons' }, r.lessons.map(text => el('li', {}, text)))) : null,
      m.breakdown ? el('section', {}, el('h2', {}, 'Your match by square and phase'), m.breakdown.lines.length ? el('ul', { class: 'lessons' }, m.breakdown.lines.map(text => el('li', {}, text))) : null,
        el('div', { class: 'two' },
          m.breakdown.squares.length ? table([{ head: 'Square', cell: s => s.square }, { head: 'Time there', num: true, cell: s => clock(s.seconds) }, { head: 'Likely dealt from there', num: true, cell: s => num(s.dealt) }, { head: 'Taken there', num: true, cell: s => num(s.taken) }], m.breakdown.squares)
            : el('div', { class: 'empty' }, 'No minimap squares for this map yet.'),
          table([{ head: 'Part of the match', cell: x => x.name }, { head: 'Likely dealt', num: true, cell: x => num(x.dealt) }, { head: 'Taken', num: true, cell: x => num(x.taken) }],
            m.breakdown.thirds.map((x, i) => ({ name: ['Opening third', 'Middle third', 'Last third'][i], ...x })))),
        el('p', { class: 'note' }, 'Damage dealt counts hits whose likely source was you, placed where you were when they landed. ',
          m.map ? el('button', { class: 'link', onclick: () => show('briefing', { map: m.map }) }, `Open the ${m.map} briefing`) : null)) : null,
      m.tips?.length ? el('section', {}, el('details', { class: 'block' }, el('summary', {}, el('b', {}, `Tips for ${me?.tank ?? 'your tank'}`)), ...tipList(m.tips, m.tips_source))) : null,
      el('section', {}, el('h2', {}, 'On the map'), m.fit?.approx ? el('p', {}, 'This map is lined up from where tanks drove, not yet checked against the in-game minimap, so spots may be off by up to half a square.') : null, controls, keys, el('div', { class: 'tools' }, play, slider, time), canvas),
      r.fights.length ? el('section', {}, el('h2', {}, 'Fights'), el('p', {}, 'A fight is a stretch where tanks of both teams were close, grouped by time and place.'),
        table([{ head: 'When', cell: f => `${clock(f.start)}–${clock(f.end)}` }, { head: 'Square', cell: f => f.square ?? '–' },
          { head: 'Outcome', cell: f => f.killed > f.lost ? el('span', { class: 'win' }, 'Ahead') : f.lost > f.killed ? el('span', { class: 'loss' }, 'Behind') : 'Even' },
          { head: 'Lost', num: true, cell: f => f.lost }, { head: 'Killed', num: true, cell: f => f.killed }, { head: 'Damage taken', num: true, cell: f => num(f.taken) }, { head: 'Damage dealt', num: true, cell: f => num(f.dealt) }],
          r.fights, { open: f => { view.layer = 'fights'; slider.value = f.end; redraw(); canvas.scrollIntoView({ behavior: 'smooth', block: 'center' }); } })) : null,
      damageChart ? el('section', {}, el('h2', {}, 'Damage taken over time'), legend([COLORS.ally, 'Your team'], [COLORS.enemy, 'Enemy team']), damageChart) : null,
      me?.health.length ? el('section', {}, el('h2', {}, 'Your health'), health(me, m)) : null,
      you?.taken_by.length ? el('section', {}, el('h2', {}, 'Who hurt you'), el('p', {}, 'By the likely source of each hit. "Unseen" means no enemy the game showed you was in range.'),
        el('div', { class: 'two' }, table([{ head: 'Tank', cell: x => x[0] }, { head: 'Damage', num: true, cell: x => num(x[1]) }, { head: 'Share', num: true, cell: x => pct(x[1] / you.taken) }], you.taken_by),
          table([{ head: 'Time', num: true, cell: h => clock(h.t) }, { head: 'Lost', num: true, cell: h => num(h.amount) }, { head: 'Likely from', cell: h => h.source ? `${h.source_tank ?? '?'}${h.exact ? ' (kill)' : ''}` : 'Unseen' },
            { head: 'Range', num: true, cell: h => h.range ? `${Math.round(h.range / 100)} m` : '–' }, { head: 'Square', cell: h => h.square ?? '–' }], hitsOnMe))) : null,
      ...[['Your team', p => side(p) !== 'enemy'], ['Enemy team', p => side(p) === 'enemy']].map(([title, keep]) => el('section', {}, el('h2', {}, title), table(columns, m.players.filter(keep), { mark: p => p.me }))), redraw];
  },
};

function teamDamage(series, end, mine) {
  const lines = [[mine, COLORS.ally], [1 - mine, COLORS.enemy]].filter(([team]) => series[team]?.length);
  if (!lines.length || !end) return null;
  const W = 1000, H = 220, L = 60, B = 26, top = Math.max(...lines.map(([team]) => series[team].at(-1)[1]));
  const x = t => L + t / end * (W - L - 12), y = v => 12 + (1 - v / top) * (H - B - 12);
  return svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Damage each team took, added up over the match' },
    [0, .5, 1].map(f => [svg('line', { x1: L, x2: W - 12, y1: y(top * f), y2: y(top * f), stroke: COLORS.line }), svg('text', { x: L - 8, y: y(top * f) + 4, 'text-anchor': 'end', fill: COLORS.soft, 'font-size': 12 }, num(top * f))]),
    Array.from({ length: Math.floor(end / 60) + 1 }, (_, i) => svg('text', { x: x(i * 60), y: H - 8, 'text-anchor': 'middle', fill: COLORS.soft, 'font-size': 12 }, clock(i * 60))),
    lines.map(([team, color]) => svg('path', { d: `M${x(0)},${y(0)}` + series[team].map(([t, v]) => `H${x(t)}V${y(v)}`).join('') + `H${x(end)}`, fill: 'none', stroke: color, 'stroke-width': 2 })));
}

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

function trend(days) {
  const shown = days.slice(-30), W = 1000, H = 190, L = 40, B = 26, top = Math.max(1, ...shown.map(d => d.wins + d.losses + d.unknown));
  const slot = (W - L) / Math.max(shown.length, 8), wide = Math.min(slot * .7, 56), y = v => 10 + (1 - v / top) * (H - B - 10);
  const short = d => new Date(d + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
  const label = (x, text, anchor, at) => svg('text', { x, y: at, 'text-anchor': anchor, fill: COLORS.soft, 'font-size': 12 }, text);
  const bars = shown.map((d, i) => {
    const left = L + i * slot, x = left + (slot - wide) / 2, text = `${short(d.day)}\n${d.wins} won, ${d.losses} lost, ${d.unknown} unknown`;
    let base = 0;
    return svg('g', { onmousemove: e => showTip(e, text), onmouseleave: hideTip }, svg('rect', { x: left, y: 0, width: slot, height: H - B, fill: 'transparent' }),
      [[d.wins, COLORS.ally], [d.losses, COLORS.enemy], [d.unknown, COLORS.dim]].filter(([n]) => n).map(([n, color]) => {
        const from = y(base); base += n;
        return svg('rect', { x, y: y(base) + 1, width: wide, height: Math.max(from - y(base) - 2, 1), fill: color });
      }),
      shown.length < 16 || i % 3 === 0 ? label(x + wide / 2, short(d.day), 'middle', H - 8) : null);
  });
  return el('div', {}, svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Matches per day over ${shown.length} days with games` },
    [...new Set([0, Math.round(top / 2), top])].map(v => [svg('line', { x1: L, x2: W, y1: y(v), y2: y(v), stroke: COLORS.line }), label(L - 8, v, 'end', y(v) + 4)]), bars),
    el('details', {}, el('summary', {}, 'Show as a table'), table([{ head: 'Day', cell: d => short(d.day) }, { head: 'Won', num: true, cell: d => d.wins },
      { head: 'Lost', num: true, cell: d => d.losses }, { head: 'Unknown', num: true, cell: d => d.unknown }], days.toReversed())));
}

function importing(h) {
  const problems = [
    !h.tyr_folder && 'Tyr\'s replay folder wasn\'t found. Start Tyr once, and turn on replay saving in its settings if it\'s off.',
    h.waiting && `${h.waiting} copied ${h.waiting === 1 ? 'replay is' : 'replays are'} waiting to be read. That happens after Tyr closes if "Wait for Tyr to close" is on.`,
    h.failed.length && `${h.failed.length} ${h.failed.length === 1 ? 'replay' : 'replays'} couldn't be read. Usually a game patch changed the replay format; an app update fixes it.`,
    h.missing_copy && `${h.missing_copy} read ${h.missing_copy === 1 ? 'replay has' : 'replays have'} no copy in the data folder, so they can't be read again after an update.`,
  ].filter(Boolean);
  const row = (label, value) => el('tr', {}, el('td', {}, label), el('td', { class: 'num' }, value));
  return el('section', {}, el('h2', {}, 'Importing'),
    el('p', {}, problems.length ? 'Something needs a look:' : 'Working. Every replay Tyr saved has been copied and read.'),
    problems.length ? el('div', { class: 'findings' }, problems.map(text => el('div', { class: 'finding' }, el('p', {}, text)))) : null,
    el('table', {}, el('tbody', {},
      row('Replays in Tyr\'s folder now', h.tyr_folder ? `${num(h.in_game_folder)}${h.newest_in_game ? `, newest ${day(h.newest_in_game)}` : ''}` : 'folder not found'),
      row('Replays copied to the data folder', num(h.copied)),
      row('Read into matches', num(h.read)),
      row('Matches known only from Tyr\'s log', num(h.log_only)),
      row('Last looked', h.last_check ? day(h.last_check) : 'not yet'))),
    h.failed.length ? el('details', { class: 'block' }, el('summary', {}, 'Replays that failed'),
      el('table', {}, el('tbody', {}, h.failed.map(f => row(`${f.sha} · ${day(f.at)}`, f.error))))) : null,
    el('p', { class: 'note' }, 'Tyr keeps only its newest replays, so this app copies each one as soon as it appears. Copies are what get read, and they stay in the data folder.'));
}

async function copy(code) {
  try {
    await (desktop ? desktop.copy(code) : navigator.clipboard.writeText(code));
    toast('Code copied. Import it on Tyr\'s loadout screen.');
  } catch { toast('The build is saved, but I couldn\'t reach the clipboard. Try Copy code.'); }
}

function savedBuild(x, again) {
  const d = x.detail, r = x.record, chip = (kind, id, text, tip) => el('span', { class: 'chip', title: tip }, picture(kind, id), text);
  const act = (text, work, main) => el('button', { class: main ? 'act main' : 'act', onclick: doing(work) }, text);
  const known = (kind, key) => catalog[kind][key] ?? { name: key };
  return el('div', { class: 'build' },
    el('div', {}, el('h3', {}, d.name || 'Unnamed build'),
      el('p', {}, r ? `${r.wins} won, ${r.losses} lost, ${r.unknown} unknown while in use.` : 'No matches counted yet.', x.source ? ` From ${x.source}.` : '',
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
    d.problems.length ? el('p', { class: 'loss', style: 'grid-column:1/-1' }, d.problems.join('. ') + '.') : null);
}

const THEMES = [['slate', 'Slate'], ['midnight', 'Midnight'], ['ember', 'Ember'], ['contrast', 'High contrast'], ['paper', 'Paper (light)']];
const setTheme = name => { document.documentElement.dataset.theme = name; readColors(); };
let buildSource = 'all';
let catalog, filter = { days: '', tank: '', map: '' }, heat = { show: 'deaths', who: 'me', tank: '' }, updateLabel;
const getCatalog = async () => catalog ??= await get('/api/catalog');
const refilter = (key, value) => { filter[key] = value; show('record'); };
const updateText = u => ({
  off: 'Updates aren\'t set up for this copy yet.', checking: 'Checking…', current: 'You have the latest version.',
  loading: `Downloading version ${u?.version}…`, ready: `Version ${u?.version} installs when you quit.`, failed: 'Couldn\'t check for updates. Try again later.',
})[u?.state] ?? '';
desktop?.onMatch(text => toast(`${text}.`));
desktop?.onBuild(text => { toast(text); if (document.querySelector('nav [data-view=builds][aria-current]') && !document.querySelector('.tree')) show('builds'); });
desktop?.onUpdate(u => { if (updateLabel) updateLabel.textContent = updateText(u); if (u.state === 'ready') toast(updateText(u)); });

let turn = 0, redraw = null;
async function show(name, arg) {
  const mine = ++turn; cleanup(); cleanup = () => {}; redraw = null; hideTip();
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.view === ({ match: 'matches', edit: 'builds' }[name] ?? name)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  try {
    if (name !== 'match' && name !== 'edit') await load(name === 'record');  // new matches may have been imported
    const parts = await views[name](arg); if (mine !== turn) return;
    redraw = parts.find(p => typeof p === 'function') ?? null;
    view.replaceChildren(...parts.filter(p => p instanceof Node)); redraw?.();
  } catch (error) { if (mine === turn) view.replaceChildren(el('section', {}, el('h2', {}, 'That didn\'t load'), el('p', {}, error.message))); }
  scrollTo(0, 0);
}
addEventListener('resize', () => redraw?.());
// What the importer is doing, in the header. New matches refresh the page you're on.
let lastCount = null;
async function watchStatus() {
  try {
    const s = await get('/api/status'), badge = $('#status'), a = s.activity;
    badge.dataset.state = a ? (a.paused ? 'paused' : 'busy') : 'idle';
    badge.textContent = a ? (a.total > 1 ? `${a.text} (${a.number} of ${a.total})` : a.text) : s.last_check ? `Up to date · checked ${ago(s.last_check)}` : 'Starting…';
    badge.title = a?.since ? `Since ${day(a.since)}` : '';
    if (lastCount !== null && s.matches > lastCount) {
      const l = s.latest, n = s.matches - lastCount;
      // In the desktop app the main process plays the tune and sends the notice.
      if (!desktop) toast(l ? `${l.won === true ? 'Win' : l.won === false ? 'Loss' : 'Match'} on ${l.map} with ${l.tank}${l.damage != null ? `: ${num(l.damage)} damage, ${l.kills ?? 0} kills` : ''}.${n > 1 ? ` ${n} new matches in all.` : ''}`
        : n === 1 ? 'A new match was imported.' : `${n} new matches were imported.`);
      if (!desktop) chime(l?.won);
      const here = document.querySelector('nav [aria-current]')?.dataset.view;
      if (['record', 'insights', 'matches', 'deaths', 'people'].includes(here)) show(here);
    }
    lastCount = s.matches;
  } catch { /* the backend is restarting; try again next time */ }
  setTimeout(watchStatus, 4000);
}
// A short synthesised tune, so no sound file ships with the app: rising for a win,
// falling for a loss, one note when the result isn't known.
let sound = { sound: 'chime', volume: 60 }, audio;
function chime(won, force) {
  if (sound.sound === 'off' && !force) return;
  try {
    audio ??= new AudioContext();
    const notes = won === true ? [523, 659, 784] : won === false ? [440, 370, 294] : [587];
    const soft = sound.sound === 'soft', gain = (sound.volume / 100) * (soft ? 0.12 : 0.22);
    notes.forEach((hz, i) => {
      const at = audio.currentTime + i * 0.14, osc = audio.createOscillator(), env = audio.createGain();
      osc.type = soft ? 'sine' : 'triangle'; osc.frequency.value = hz;
      env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(gain, at + 0.02); env.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(env).connect(audio.destination); osc.start(at); osc.stop(at + 0.55);
    });
  } catch { /* no audio device */ }
}
const ago = when => { const s = Math.max(0, (Date.now() - new Date(when)) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : day(when); };
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => show(b.dataset.view));

async function load(filtered) {
  data = await get('/api/overview', filtered ? filter : undefined);
  $('#who').textContent = data.name ?? 'Choose player';
  const problem = !data.me ? 'I can\'t tell which player you are yet. Choose one in Settings.'
    : data.replay_count === 0 ? 'Tyr isn\'t saving replays, so new matches won\'t have damage, deaths or teammates. Turn on replays in the game\'s settings.' : '';
  $('#notice').textContent = problem; $('#notice').hidden = !problem;
}
$('#who').addEventListener('click', () => show('settings'));
// Feedback: the picture is taken first, so the box itself isn't in it.
if (desktop?.feedbackPicture) {
  const box = $('#feedback'), text = $('#feedback-text');
  $('#ideas').hidden = false;
  $('#ideas').addEventListener('click', doing(async () => { await desktop.feedbackPicture(); box.showModal(); text.focus(); }));
  box.addEventListener('close', doing(async () => {
    if (box.returnValue !== 'save' || !text.value.trim()) return;
    const page = document.querySelector('nav [aria-current]')?.textContent ?? '';
    await desktop.feedback(text.value.trim(), page);
    text.value = '';
    toast('Saved. Claude will read it next time you ask it to work on the app.');
  }));
}
{ const s = await get('/api/settings'); setTheme(s.theme); sound = { sound: s.sound, volume: s.volume }; }
await show('record');
watchStatus();
