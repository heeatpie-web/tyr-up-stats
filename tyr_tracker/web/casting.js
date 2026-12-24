// How you used your ability: against what your energy and cooldown allowed, and against others in the same tank.
import { el, get, show, clock, num, pct, plural, games } from './core.js';
import { card, tile, note } from './ui.js';

const HOLDING = 'Holding it for the right moment can be the better call.';
const room = r => r.could > r.casts ? `, and energy and cooldown allowed up to ${r.could}` : ', as often as energy and cooldown allowed';

// Helio's bubble only pushes: who it reached, and enemies who sat still and hurt your team while one was ready.
function bubbleRows(b, jump, theirs) {
  if (!b || !(b.cast || b.chances.length)) return null;
  const caught = b.cast ? `${b.caught} of ${plural(b.cast, 'bubble')} had an enemy within about ${b.within_m} m of the middle.` : 'No bubbles were cast.';
  return [el('div', { class: 'eyebrow sub' }, 'Bubbles'), el('p', { class: 'note' }, caught, b.chances.length ? ` ${theirs ? 'A bubble' : 'You'} could have moved these enemies: they held one spot and hurt the team while a bubble was ready.` : ''),
    b.chances.length ? el('div', { class: 'cast-fights' }, b.chances.map(c => el('button', { class: 'act ghost small', type: 'button', title: c.player, onclick: () => jump(c.start) }, `${c.tank}${c.square ? ` in ${c.square}` : ''}, ${clock(c.start)}–${clock(c.end)} · ${num(c.damage)} damage · ${c.range_m} m`))) : null,
    note(`Judged by distance: a replay doesn't record who a bubble pushed, and the ${b.within_m} m is measured from where enemies stay away${b.within_m > 9 ? ', with the bigger-bubble capstone' : ''}.${b.chances.length ? ' The reach is an estimate: most casts in replays stay within 190 m. Whether a wall was in the way isn\'t known.' : ''}`)];
}

// Your row against everybody else's in one tank, in words; null when there is too little to compare.
export function compareText(row) {
  const o = row?.others;
  if (!o || o.games < 5 || o.share == null || row.you.share == null) return null;
  const gap = Math.round((row.you.share - o.share) * 100);
  return `Across your replays you use ${pct(row.you.share)} of the casts you could make in ${row.name}. Others in it use ${pct(o.share)}${Math.abs(gap) < 5 ? ', about the same' : ''} (${games(o.games)}).`;
}

// One match: a strip of when it was ready, when you cast, and the fights it sat out.
export function castingCard(c, tank, jump, { theirs, who = 'You' } = {}) {
  if (!c) return null;
  const at = t => `${(100 * (t - c.start) / (c.end - c.start)).toFixed(2)}%`, wide = (a, b) => `${(100 * (b - a) / (c.end - c.start)).toFixed(2)}%`;
  const missed = c.fights.filter(f => f.missed), spare = Math.floor((c.left + 0.05) / c.cost), usual = el('p', { class: 'note', hidden: true });
  if (!theirs) get('/api/casting').then(all => { const text = compareText(all.tanks.find(t => t.name === tank)); if (text) { usual.textContent = text; usual.hidden = false; } }).catch(() => { /* only the comparison is missing */ });
  return card({ eyebrow: 'Ability', title: theirs ? `How ${who} used the ability` : 'How you used your ability',
    summary: c.could ? `${who} cast it ${plural(c.casts, 'time')}${room(c)}.${c.early ? ` Another ${c.early} came before the first shot or hit.` : ''}` : 'There was never enough energy for a cast.' },
  el('div', { class: 'tiles two-up' }, tile('Sat ready', pct(c.ready_s / c.live_s), `${clock(c.ready_s)} of ${clock(c.live_s)}`),
    tile('Energy left', String(Math.round(c.left)), spare ? `enough for ${plural(spare, 'more cast')}` : `a cast costs ${c.cost}`)),
  el('div', { class: 'cast-strip', role: 'img', 'aria-label': `Ready for ${clock(c.ready_s)} of ${clock(c.live_s)}, cast ${plural(c.casts, 'time')}` },
    c.fights.map(f => el('i', { class: 'fight', style: `left:${at(Math.max(f.start, c.start))};width:${wide(Math.max(f.start, c.start), Math.min(f.end, c.end))}` })),
    c.ready.map(([a, b]) => el('i', { class: 'ready', style: `left:${at(a)};width:${wide(a, Math.min(b, c.end))}` })),
    c.cast_at.filter(t => t > c.start && t <= c.end).map(t => el('i', { class: 'cast', style: `left:${at(t)}` }))),
  el('div', { class: 'cast-key' }, el('span', {}, clock(c.start)), el('span', { class: 'ready' }, 'Ready'), el('span', { class: 'cast' }, 'Cast'), el('span', { class: 'fight' }, 'Fight'), el('span', {}, clock(c.end))),
  missed.length ? [el('div', { class: 'eyebrow sub' }, 'Ready but not used in these fights'),
    el('div', { class: 'cast-fights' }, missed.map(f => el('button', { class: 'act ghost small', type: 'button', onclick: () => jump(f.start) }, `${clock(f.start)}–${clock(f.end)}${f.square ? ` in ${f.square}` : ''} · ready ${Math.round(f.ready_s)} s`)))] : null,
  bubbleRows(c.bubbles, jump, theirs), usual, note(`Counted from the first shot or hit until ${theirs ? 'they' : 'you'} died or the match ended. ${HOLDING}`));
}

// One sitting.
export function sittingCard(c) {
  if (!c?.could) return null;
  return card({ eyebrow: 'Ability', title: 'How you used your ability', summary: `In ${games(c.games)} you cast it ${plural(c.casts, 'time')}${room(c)} (${pct(c.share)}).` },
    c.missed.length ? [el('p', { class: 'note' }, `It sat ready and unused in ${c.missed.length} of ${plural(c.fights, 'fight')} you were in. The longest:`),
      el('div', { class: 'cast-fights' }, c.missed.slice(0, 4).map(f => el('button', { class: 'act ghost small', type: 'button', onclick: () => show('match', { id: f.match_id, t: f.start }) }, `${f.tank_name} on ${f.map}, ${clock(f.start)} · ready ${Math.round(f.ready_s)} s`)))]
      : el('p', { class: 'note' }, 'You used it in every fight where it was ready for a while.'),
    note(HOLDING));
}

// Every tank you drive.
export function castingTable(all) {
  if (!all?.tanks.length) return null;
  const line = (name, r, cls) => el('div', { class: 'cast-row' }, el('span', {}, name), el('div', { class: 'cast-bar' }, el('i', { class: cls, style: `width:${(100 * (r.share ?? 0)).toFixed(1)}%` })),
    el('span', {}, pct(r.share), el('small', {}, ` ${(r.casts / r.games).toFixed(1)} of ${(r.could / r.games).toFixed(1)} a match · ${games(r.games)}`)));
  return card({ eyebrow: 'Ability', title: 'How often you use your ability', cls: 'span-2', summary: 'The casts you made, out of the most your energy and cooldown allowed, from your first shot or hit until you died.' },
    el('div', { class: 'cast-tanks' }, all.tanks.map(t => el('div', {}, el('h3', {}, t.name, t.you.games < 5 ? el('small', {}, ' few games') : null), line('You', t.you, 'you'), t.others ? line('Others', t.others, 'others') : null))),
    note(`${HOLDING}${all.left_out.length ? ` Not shown for ${all.left_out.join(', ')}: replays don't say clearly when their cooldown starts.` : ''}`));
}
