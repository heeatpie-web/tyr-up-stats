// One match: what happened, the map with playback, fights, damage and health over time.
import { el, get, show, num, clock, day, state, nav, pct, showTip, hideTip, table, picture, getCatalog } from '../core.js';
import { card, segmented, tile, resultChip, note } from '../ui.js';
import { lineChart, legend, hbars, tableView } from '../charts.js';
import { loadImage, plot, drawRoutes, drawHeat, drawSquares, dot, cross, hitAt } from '../maps.js';

const timeTicks = end => Array.from({ length: Math.floor(end / 60) + 1 }, (_, i) => [i * 60, clock(i * 60)]);

export default async function match(id) {
  const [m, catalog] = await Promise.all([get('/api/match', { id }), getCatalog().catch(() => null)]), r = m.review, me = m.players.find(p => p.me), you = r.me, C = state.colors;
  const side = p => p.me ? 'me' : me && p.team === me.team ? 'ally' : 'enemy', byName = new Map(m.players.map(p => [p.name, p]));
  const teamSide = team => me ? (team === me.team ? 'ally' : 'enemy') : team === 0 ? 'ally' : 'enemy';
  const image = m.fit && await loadImage(m.fit.image);
  const canvas = el('canvas', { role: 'img', 'aria-label': 'The match on the map' }), time = el('span', { class: 'num clock' });
  const slider = el('input', { type: 'range', min: 0, max: Math.ceil(m.duration_s), value: Math.ceil(m.duration_s), 'aria-label': 'Match time' });
  const routes = m.players.map(p => p.track.map(q => q.slice(1))), fell = new Map(m.deaths.map(d => [d.victim, d]));
  const where = (name, t) => { const q = byName.get(name)?.track.findLast(q => q[0] <= t); return q && t - q[0] <= 3 ? [q[1], q[2]] : null; };
  const view = { layer: 'damage', who: 'all', lines: true };
  const layers = [['playback', 'Tanks at a moment'], ['damage', 'Damage taken'], ['contact', 'Where teams met'], ['fights', 'Fights']];
  const whose = [['all', 'Everyone'], ['me', 'You'], ['ally', 'Your team'], ['enemy', 'Enemies']];
  const chosenHit = h => view.who === 'all' || (view.who === 'me' ? h.victim === me?.name : teamSide(h.team) === view.who && h.victim !== me?.name || (view.who === 'ally' && h.victim === me?.name));
  let timer, spots = [];
  const draw = () => {
    const t = +slider.value, p = plot(canvas, [...routes.flat(), ...m.deaths.filter(d => d.x != null).map(d => [d.x, d.y])], m.fit, image);
    time.textContent = `${clock(t)} / ${clock(m.duration_s)}`; drawRoutes(p, routes); if (p.pictured) drawSquares(p, m.fit);
    spots = [];
    if (view.layer === 'playback') {
      for (const who of m.players) {
        const death = fell.get(who.name), color = C[side(who)];
        if (death && death.t <= t) { if (death.x != null) cross(p.g, ...p.at(death.x, death.y), who.me ? 8 : 5, color); continue; }
        const seen = who.track.findLast(q => q[0] <= t); if (!seen) continue;
        const [x, y] = p.at(seen[1], seen[2]); p.g.globalAlpha = t - seen[0] > 5 ? .4 : 1; dot(p.g, x, y, 7, color);
        p.g.fillStyle = p.pictured ? '#fff' : C.soft; p.g.font = `12px ${getComputedStyle(document.body).fontFamily}`; p.g.fillText(who.tank, x + 11, y + 4); p.g.globalAlpha = 1;
      }
    } else if (view.layer === 'damage') {
      const shown = r.hits.filter(h => h.t <= t && h.x != null && chosenHit(h));
      drawHeat(p, shown.map(h => [h.x, h.y, h.amount]), 1600);
      for (const h of shown) {
        const [x, y] = p.at(h.x, h.y), color = h.victim === me?.name ? C.me : C[teamSide(h.team)];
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
        const [x, y] = p.at(f.x, f.y), color = f.killed > f.lost ? C.ally : f.lost > f.killed ? C.enemy : C.soft;
        p.g.beginPath(); p.g.arc(x, y, 10 + Math.sqrt(f.taken + f.dealt) / 6, 0, 7); p.g.fillStyle = color; p.g.globalAlpha = .28; p.g.fill(); p.g.globalAlpha = 1;
        p.g.lineWidth = 2; p.g.strokeStyle = color; p.g.stroke(); spots.push({ px: x, py: y, f });
      }
    }
  };
  const fightText = f => [`${clock(f.start)} to ${clock(f.end)}${f.square ? ` in ${f.square}` : ''}`, `Your team lost ${f.lost} and killed ${f.killed}`, `Damage taken ${num(f.taken)}, dealt ${num(f.dealt)}`];
  canvas.addEventListener('mousemove', e => {
    const hit = hitAt(canvas, spots, e, 12);
    if (!hit) return hideTip();
    if (hit.f) return showTip(e, fightText(hit.f));
    const h = hit.h, victim = byName.get(h.victim);
    showTip(e, [`${h.victim === me?.name ? 'You' : h.victim} (${victim?.tank ?? '?'}) lost ${num(h.amount)} health`, `At ${clock(h.t)}${h.square ? ` in ${h.square}` : ''}`,
      h.source ? `${h.exact ? 'Killed by' : 'Likely from'} ${h.source === me?.name ? 'you' : h.source} (${h.source_tank ?? '?'})${h.range ? `, ${Math.round(h.range / 100)} m away` : ''}` : 'No enemy in sight was close enough to name a source']);
  });
  canvas.addEventListener('mouseleave', hideTip);
  const stop = () => { clearInterval(timer); timer = null; play.textContent = 'Play'; play.setAttribute('aria-pressed', 'false'); };
  const play = el('button', { class: 'act main play', type: 'button', 'aria-pressed': 'false', onclick: () => {
    if (timer) return stop(); if (+slider.value >= +slider.max) slider.value = 0; play.textContent = 'Pause'; play.setAttribute('aria-pressed', 'true');
    timer = setInterval(() => { slider.value = +slider.value + 1; draw(); if (+slider.value >= +slider.max) stop(); }, 125);
  } }, 'Play');
  slider.addEventListener('input', draw); nav.cleanup = stop;
  const set = key => value => { view[key] = value; if (key === 'layer' && value === 'playback' && +slider.value >= +slider.max) slider.value = 0; redraw(); };
  const controls = el('div', { class: 'tools' }), keys = el('div', {});
  const lineBox = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: view.lines, onchange: e => { view.lines = e.target.checked; draw(); } }), 'Lines to the likely source');
  const redraw = () => {
    controls.replaceChildren(segmented('Show', layers, view.layer, set('layer'), { small: true }),
      view.layer === 'damage' ? segmented('Whose damage', whose, view.who, set('who'), { small: true }) : '', view.layer === 'damage' ? lineBox : '');
    keys.replaceChildren(view.layer === 'playback' ? legend([['ally', 'Your team'], ['enemy', 'Enemy'], ['me', 'You']])
      : view.layer === 'damage' ? el('p', { class: 'summary' }, 'Each dot is a loss of health where the tank was; bigger dots are bigger hits. A line runs to the nearest enemy in range, the likely source. Solid lines are killing blows, which the replay names exactly. White crosses are deaths.')
        : view.layer === 'contact' ? el('p', { class: 'summary' }, 'Bright areas are where tanks of both teams were within 150 m of each other. Only enemies the game showed you count.')
          : el('p', { class: 'summary' }, 'Each circle is a fight: your team\'s colour when it killed more, the enemy\'s when it lost more. Bigger circles saw more damage.'));
    draw();
  };
  // The server's result, which falls back to the Battles page or the log like the Matches list does.
  const won = m.result === 'win' ? true : m.result === 'loss' ? false : 'result' in m ? null : me && m.winning_team != null ? me.team === m.winning_team : null;
  const est = r.thirds_scaled ?? m.breakdown?.thirds_scaled ? '' : '≈';
  const hitsOnMe = r.hits.filter(h => h.victim === me?.name);
  const end = m.duration_s;

  // Damage each team took, added up: both lines share one time axis.
  const series = r.damage_over_time, mine = me?.team ?? 0;
  const times = [...new Set([0, ...[0, 1].flatMap(t => (series[t] ?? []).map(q => q[0]))])].sort((a, b) => a - b);
  const valueAt = (team, t) => (series[team] ?? []).findLast(q => q[0] <= t)?.[1] ?? 0;
  const dmgRows = times.map(t => ({ t, ours: valueAt(mine, t), theirs: valueAt(1 - mine, t) }));
  const damageChart = (series[0]?.length || series[1]?.length) && end ? lineChart({ rows: dmgRows, x: r => r.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.ours, cls: 'ally', step: true, end }, { get: x => x.theirs, cls: 'enemy', step: true, end }], y: { min: 0 }, height: 200,
    tip: x => [clock(x.t), `Your team has taken ${num(x.ours)}`, `The enemy has taken ${num(x.theirs)}`], label: 'Damage each team took, added up over the match' }) : null;

  const hp = me?.health ?? [], last = hp.at(-1), died = last && last[1] <= 0 ? last[0] : end;
  const healthChart = hp.length ? lineChart({ rows: hp.map(([t, v]) => ({ t, v })), x: x => x.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.v, cls: 'me', step: true, end: died, area: true }], y: { min: 0 }, height: 180, tip: x => [clock(x.t), `${num(x.v)} health`], label: `Your health, from ${hp[0][1]} to ${last[1]}` }) : null;

  const players = (title, keep) => card({ eyebrow: 'Scoreboard', title, cls: 'span-2' }, table([{ head: 'Player', cell: p => p.name }, { head: 'Tank', cell: p => p.tank },
    ...['kills', 'damage', 'blocked', 'assist'].map(k => ({ head: k[0].toUpperCase() + k.slice(1), num: true, cell: p => num(p[k]) })),
    { head: 'Components', cell: p => p.components.join(', ') || '–' }], m.players.filter(keep), { mark: p => p.me }));

  return [
    el('div', { class: 'tools' }, el('button', { class: 'act ghost', type: 'button', onclick: () => show('matches') }, '← All matches'),
      m.map ? el('button', { class: 'act ghost', type: 'button', onclick: () => show('briefing', { map: m.map }) }, `${m.map} briefing`) : null),
    el('section', { class: 'card match-head' },
      el('div', { class: 'mh-title' }, el('div', { class: 'eyebrow' }, `${day(m.started_at)} · ${clock(m.duration_s)} long`),
        el('h1', {}, m.map ?? 'Unknown map', ' ', won == null ? el('span', { class: 'chip-result unknown' }, 'Result unknown') : resultChip(won)),
        el('p', { class: 'summary' }, me ? `You drove ${me.tank}.` : '', m.warnings.length ? ` Check: ${m.warnings.join('; ')}.` : '')),
      you ? el('div', { class: 'tiles six' }, tile('Damage dealt', num(me.damage), me.damage == null ? 'not recorded' : null), tile('Kills', num(me.kills)),
        tile('Damage taken', num(me.damage_taken ?? you.taken), me.damage_taken == null && you.taken != null ? 'from your health' : null), tile(you.died ? 'Alive for' : 'Survived', clock(you.alive), you.died && you.killer ? `killed by ${you.killer_tank ?? you.killer}` : null, { tone: you.died ? null : 'good' }),
        tile('Driven', `${num(you.travelled_m)} m`), tile('Nearest teammate', you.ally_gap_m == null ? '–' : `${you.ally_gap_m} m`, 'on average')) : null),
    el('div', { class: 'grid' },
      buildCard(m.loadout, me, catalog), adviceCard(r.advice),
      r.lessons.length ? card({ eyebrow: 'Review', title: 'What happened', cls: m.breakdown ? null : 'span-2' }, el('ul', { class: 'lessons' }, r.lessons.map(text => el('li', {}, text)))) : null,
      m.breakdown ? card({ eyebrow: 'Breakdown', title: 'By square and phase', cls: r.lessons.length ? null : 'span-2' },
        m.breakdown.lines.length ? el('ul', { class: 'lessons' }, m.breakdown.lines.map(text => el('li', {}, text))) : null,
        el('div', { class: 'eyebrow sub' }, 'Thirds of the match'),
        hbars(m.breakdown.thirds.flatMap((x, i) => [{ label: `${['Opening', 'Middle', 'Last'][i]}: dealt`, value: x.dealt ?? 0, text: x.dealt == null ? '–' : est + num(x.dealt), cls: 'ally', tip: [`${['Opening', 'Middle', 'Last'][i]} third`, est ? `About ${num(x.dealt)} dealt, estimated from hits you likely made` : `${num(x.dealt)} dealt`] }, { label: `${['Opening', 'Middle', 'Last'][i]}: taken`, value: x.taken ?? 0, text: num(x.taken), cls: 'enemy' }])),
        m.breakdown.squares.length ? tableView([{ head: 'Square', cell: s => s.square }, { head: 'Time there', num: true, cell: s => clock(s.seconds) }, { head: est ? 'Likely dealt (≈)' : 'Dealt', num: true, cell: s => s.dealt == null ? '–' : est + num(s.dealt) }, { head: 'Taken', num: true, cell: s => num(s.taken) }], m.breakdown.squares, 'By square') : null,
        note(est ? '≈ marks estimates: damage dealt counts hits whose likely source was you, placed where you were when they landed. Damage taken comes from your own health.'
          : 'Damage dealt is scaled to your scoreboard total and placed where you were when your hits landed.')) : null,
      card({ eyebrow: 'Map', title: 'On the map', cls: 'span-2' }, m.fit?.approx ? note('This map is lined up from where tanks drove, not yet checked against the in-game minimap, so spots may be off by up to half a square.') : null,
        controls, keys, el('div', { class: 'tools player' }, play, slider, time), canvas),
      r.fights.length ? card({ eyebrow: 'Fights', title: `${r.fights.length} fights`, cls: 'span-2', summary: 'A fight is a stretch where tanks of both teams were close, grouped by time and place. Click one to see it on the map.' },
        table([{ head: 'When', cell: f => `${clock(f.start)}–${clock(f.end)}` }, { head: 'Square', cell: f => f.square ?? '–' },
          { head: 'Outcome', cell: f => f.killed > f.lost ? el('span', { class: 'chip-result win' }, 'Ahead') : f.lost > f.killed ? el('span', { class: 'chip-result loss' }, 'Behind') : el('span', { class: 'chip-result unknown' }, 'Even') },
          { head: 'Lost', num: true, cell: f => f.lost }, { head: 'Killed', num: true, cell: f => f.killed }, { head: 'Damage taken', num: true, cell: f => num(f.taken) }, { head: 'Damage dealt', num: true, cell: f => num(f.dealt) }],
        r.fights, { open: f => { view.layer = 'fights'; slider.value = f.end; redraw(); canvas.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); } })) : null,
      damageChart ? card({ eyebrow: 'Damage', title: 'Damage taken over time', summary: 'Each line adds up the damage one team took.' }, legend([['ally', 'Your team', 'line'], ['enemy', 'Enemy team', 'line']]), damageChart) : null,
      healthChart ? card({ eyebrow: 'Health', title: 'Your health', summary: last[1] <= 0 ? `You died at ${clock(died)}.` : 'You made it to the end.' }, healthChart,
        tableView([{ head: 'Time', num: true, cell: x => clock(x.t) }, { head: 'Change', num: true, cell: x => (x.by > 0 ? '+' : '') + num(x.by) }, { head: 'Health', num: true, cell: x => num(x.v) }],
          hp.slice(1).map(([t, v], i) => ({ t, v, by: v - hp[i][1] })), 'Every change as a list')) : null,
      you?.taken_by.length ? card({ eyebrow: 'Damage taken', title: 'Who hurt you', cls: 'span-2', summary: 'By the likely source of each hit. "Unseen" means no enemy the game showed you was in range.' },
        el('div', { class: 'two' }, hbars(you.taken_by.map(([tank, v]) => ({ label: tank, value: v, text: `${num(v)} · ${pct(v / you.taken)}`, cls: 'enemy' }))),
          table([{ head: 'Time', num: true, cell: h => clock(h.t) }, { head: 'Lost', num: true, cell: h => num(h.amount) }, { head: 'Likely from', cell: h => h.source ? `${h.source_tank ?? '?'}${h.exact ? ' (kill)' : ''}` : 'Unseen' },
            { head: 'Range', num: true, cell: h => h.range ? `${Math.round(h.range / 100)} m` : '–' }, { head: 'Square', cell: h => h.square ?? '–' }], hitsOnMe, { dense: true }))) : null,
      m.tips?.length ? card({ eyebrow: 'Tips', title: `Playing ${me?.tank ?? 'your tank'}`, cls: 'span-2' }, el('ul', { class: 'lessons' }, m.tips.map(t => el('li', {}, t))), note(m.tips_source)) : null,
      telemetryCard(m.telemetry, m.players, me, end),
      players('Your team', p => side(p) !== 'enemy'), players('Enemy team', p => side(p) === 'enemy')),
    redraw];
}

// Verified extra replay telemetry: ping, team HP, zones, callouts, spotting & module breaks.
function telemetryCard(tel, allPlayers, me, end) {
  if (!tel) return null;
  const pings = tel.pings ?? {}, events = tel.player_events ?? {}, zones = tel.zones ?? [];
  const callouts = tel.ping_wheel ?? [], dcs = (tel.disconnects ?? []).filter(d => d.alive);
  const titles = tel.titles ?? {}, deploy = tel.deployables ?? {}, disp = tel.dispersion ?? null;
  const th = tel.team_health ?? {}, mine = String(me?.team ?? 0), theirs = String(1 - (me?.team ?? 0));
  const hasAny = Object.keys(pings).length || Object.keys(events).length || zones.length || callouts.length || dcs.length || th[mine]?.length || th[theirs]?.length || Object.keys(deploy).length || disp;
  if (!hasAny) return null;
  const myPing = me ? pings[me.name] : null;
  const thTimes = [...new Set([0, ...(th[mine] ?? []).map(q => q[0]), ...(th[theirs] ?? []).map(q => q[0])])].sort((a, b) => a - b);
  const hpAt = (team, t) => (th[team] ?? []).findLast(q => q[0] <= t)?.[1] ?? null;
  const thRows = thTimes.map(t => ({ t, ours: hpAt(mine, t), theirs: hpAt(theirs, t) }));
  const hpChart = thTimes.length > 1 && end ? lineChart({ rows: thRows, x: r => r.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.ours, cls: 'ally', step: true, end }, { get: x => x.theirs, cls: 'enemy', step: true, end }], y: { min: 0 }, height: 170,
    tip: x => [clock(x.t), `Your team: ${num(x.ours)} HP`, `Enemy team: ${num(x.theirs)} HP`], label: 'Team health over time' }) : null;
  const zoneLabel = { heal: 'Heal', ammo: 'Ammo', ability: 'Ability' };
  const depLabel = { bush: 'Bush', smoke: 'Smoke', push: 'Push', mortar: 'Mortar', spot_pulse: 'Spot pulse' };
  const pingLabel = tag => tag.replace(/\./g, ' · ');
  const mods = e => {
    const bits = [];
    if (e.track_breaks) bits.push(`Track ${e.track_breaks}`);
    if (e.gun_breaks) bits.push(`Gun ${e.gun_breaks}`);
    if (e.fires) bits.push(`Fire ${e.fires}`);
    if (e.flips) bits.push(`Flip ${e.flips}`);
    return bits.length ? bits.join(', ') : '–';
  };
  const utilText = name => {
    const d = deploy[name];
    if (!d) return '–';
    return Object.entries(d).map(([k, v]) => `${depLabel[k] ?? k} ${v}`).join(', ');
  };
  const dcSet = new Map(dcs.map(d => [d.player, d.t]));
  const rows = allPlayers.filter(p => pings[p.name] || events[p.name] || deploy[p.name] || dcSet.has(p.name));
  const summaryBits = [];
  if (myPing) summaryBits.push(`Your ping averaged ${Math.round(myPing.avg)} ms (${myPing.min}–${myPing.max} ms)`);
  if (disp) summaryBits.push(`Your dispersion avg ${disp.avg.toFixed(2)} (min ${disp.min.toFixed(2)})`);
  if (zones.length) summaryBits.push(`${zones.length} zone ${zones.length === 1 ? 'activation' : 'activations'}`);
  if (callouts.length) summaryBits.push(`${callouts.length} ping ${callouts.length === 1 ? 'callout' : 'callouts'}`);
  if (dcs.length) summaryBits.push(`${dcs.length} mid-match ${dcs.length === 1 ? 'disconnect' : 'disconnects'}`);
  return card({ eyebrow: 'Telemetry', title: 'Ping, spotting & match events', cls: 'span-2', summary: summaryBits.join(' · ') || null },
    hpChart ? el('div', { class: 'tel-chart' }, el('div', { class: 'eyebrow sub' }, 'Team health pool'), legend([['ally', 'Your team', 'line'], ['enemy', 'Enemy team', 'line']]), hpChart) : null,
    (zones.length || callouts.length || dcs.length) ? el('div', { class: 'chips tel-events' },
      zones.map(z => el('span', { class: 'chip text', title: `Zone activated at ${clock(z.t)}` }, `${zoneLabel[z.kind] ?? z.kind} zone · ${clock(z.t)}`)),
      callouts.slice(0, 12).map(c => el('span', { class: 'chip text', title: c.player ? `${c.player} at ${clock(c.t)}` : clock(c.t) }, `${pingLabel(c.tag)} · ${clock(c.t)}`)),
      dcs.map(d => el('span', { class: 'chip text tel-dc', title: `${d.player} disconnected while alive at ${clock(d.t)}` }, `DC: ${d.player} · ${clock(d.t)}`))) : null,
    rows.length ? table([
      { head: 'Player', cell: p => {
        const tm = titles[p.name];
        const tagText = tm?.mastery ? `L${tm.mastery}` : null;
        return el('span', {}, p.name, tagText ? el('small', { class: 'few', title: tm.title ?? 'Mastery' }, ` ${tagText}`) : null,
          dcSet.has(p.name) ? el('small', { class: 'few' }, ` left ${clock(dcSet.get(p.name))}`) : null);
      } },
      { head: 'Tank', cell: p => p.tank },
      { head: 'Ping', num: true, cell: p => pings[p.name] ? `${Math.round(pings[p.name].avg)} ms` : '–' },
      { head: 'Range', num: true, cell: p => pings[p.name] ? `${pings[p.name].min}–${pings[p.name].max}` : '–' },
      { head: 'Spotted', num: true, cell: p => { const e = events[p.name]; return !e ? '–' : `${clock(e.spotted_s)}${e.alive_s ? ` (${pct(e.spotted_s / e.alive_s)})` : ''}`; } },
      { head: '1st spot', num: true, cell: p => events[p.name]?.first_spotted_s != null ? clock(events[p.name].first_spotted_s) : '–' },
      { head: 'Reloads', num: true, cell: p => events[p.name] ? num(events[p.name].reloads) : '–' },
      { head: 'Abilities', num: true, cell: p => events[p.name] ? num(events[p.name].abilities) : '–' },
      { head: 'Utility', cell: p => utilText(p.name) },
      { head: 'Modules / flips', cell: p => events[p.name] ? mods(events[p.name]) : '–' },
    ], rows, { mark: p => p.me, dense: true }) : null,
    note('Ping comes from the replay\'s compressed ping (4 ms steps). Spotting, reloads, abilities and module breaks come from replicated tag changes; the game doesn\'t replicate your own the same way, so those show – for you.'));
}

// Your build in this match, as the replay shows it.
function buildCard(l, me, catalog) {
  if (!l) return null;
  // Talent keys come without the tank; the catalog keys them by codename, so find it by name.
  const tank = catalog && Object.entries(catalog.tanks ?? {}).find(([, v]) => v.name === me?.tank)?.[0];
  const icon = (kind, key, name) => !catalog ? null : kind === 'talents' ? (tank ? picture('talents', catalog.talents[`${tank}.${key}`]?.id, name) : null) : picture(kind, catalog[kind]?.[key]?.id, name);
  const chips = (kind, list) => el('div', { class: 'chips' }, list.map(x => el('span', { class: 'chip' }, icon(kind, x.key, x.name), x.name)));
  const row = (label, body) => el('div', { class: 'build-row' }, el('div', { class: 'eyebrow' }, label), body);
  const b = l.matched_build;
  return card({ eyebrow: 'Loadout', title: 'Your build', summary: b ? `This matches your saved build ${b.name}.` : 'Not a saved build. Save it from Tyr\'s loadout screen to track how it does.' },
    el('div', { class: 'build-rows' },
      row('Saved build', b ? el('span', { class: 'chip text on' }, b.name) : el('span', { class: 'chip text' }, 'Not a saved build')),
      l.keystone ? row('Keystone', chips('talents', [l.keystone])) : null,
      l.shells?.length ? row('Shells', chips('ammo', l.shells)) : null,
      row('Talents', l.talents == null ? el('span', { class: 'note' }, 'Unknown: two of your talents share an effect, so the replay can\'t tell them apart.') : l.talents.length ? chips('talents', l.talents) : el('span', { class: 'note' }, 'None seen')),
      l.components?.length ? row('Components', chips('components', l.components)) : null),
    note('From the game effects your tank got when it spawned. Talent points aren\'t in the replay.'));
}

// Short, specific advice for next time.
function adviceCard(advice) {
  if (!advice?.length) return null;
  const glyph = { good: '▲', warn: '!', info: '●' };
  return card({ eyebrow: 'Next time', title: 'What to do next time' },
    el('ul', { class: 'advice' }, advice.map(a => el('li', { class: `tone-${a.tone ?? 'info'}` }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, glyph[a.tone] ?? '●'), el('span', {}, a.text)))));
}
