// One sitting on one page: how it went, your best moments, what to work on. The Briefing's session card has the details.
import { el, get, show, nav, num, plural, rateText, clock } from '../core.js';
import { card, tile, empty, note, resultChip } from '../ui.js';
import { makeReel, momentText } from '../reel.js';
import { sittingCard } from '../casting.js';

const hour = s => new Date(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const long = day => new Date(day + 'T12:00').toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
const share = (value, usual) => value == null || !usual ? null : Math.round((value / usual - 1) * 100);
const against = (value, usual) => { const p = share(value, usual); return p == null ? null : Math.abs(p) < 3 ? 'about your usual' : `${p > 0 ? '+' : '−'}${Math.abs(p)}% on your usual`; };
const tone = (value, usual, less) => { const p = share(value, usual); return p == null || Math.abs(p) < 20 ? undefined : (p > 0) !== !!less ? 'good' : 'bad'; };

export default async function summary({ day, session } = {}) {
  const data = await get('/api/session', { day, session }), s = data.session;
  if (!s) return [card({ eyebrow: 'Session', title: 'Your last session' }, empty('No matches yet.', 'Play a few with replays on and a summary shows up here.'))];
  const d = s.damage, played = s.matches.filter(m => m.damage != null && !m.left);
  // Against your usual for that tank, so a scout game isn't measured by a heavy's damage.
  const ranked = played.filter(m => m.usual_damage).sort((a, b) => b.damage / b.usual_damage - a.damage / a.usual_damage), best = ranked[0], worst = ranked.length > 2 ? ranked.at(-1) : null;
  const matchBox = (m, head) => m ? el('button', { class: 'sum-match', type: 'button', onclick: () => show('match', m.match_id) }, el('span', { class: 'eyebrow' }, head),
    el('b', {}, `${m.tank_name} on ${m.map}`), el('span', {}, resultChip(m.won, m.left), ` ${num(m.damage)} damage${m.kills != null ? `, ${plural(m.kills, 'kill')}` : ''}`), el('small', {}, against(m.damage, m.usual_damage) ?? '')) : null;
  const reel = el('section', { class: 'card', 'aria-busy': 'true' }, el('div', { class: 'eyebrow' }, 'Highlights'), el('h2', {}, 'Your best moments'), el('p', { class: 'note' }, 'Finding them…'));
  let left = false; nav.cleanup = () => { left = true; };
  get('/api/highlights', { day: data.day, session: data.number }).then(found => { if (!left) highlights(reel, found, data.day, () => left, work => { nav.cleanup = work; }); })
    .catch(error => { reel.removeAttribute('aria-busy'); reel.lastChild.textContent = `Couldn't find them: ${error.message}`; });
  return [el('section', { class: 'card sum-head' },
    el('div', { class: 'card-head' }, el('div', {}, el('div', { class: 'eyebrow' }, 'Session summary'), el('h1', {}, long(data.day))),
      el('div', { class: 'card-actions' }, el('button', { class: 'act ghost', type: 'button', onclick: () => show('briefing') }, 'All the details'))),
    el('p', { class: 'summary' }, `${plural(s.matches.length, 'match', 'matches')}, ${hour(s.start)} to ${hour(s.end)}, in ${s.tanks.slice(0, 3).map(t => t.name).join(', ')}${s.tanks.length > 3 ? ` and ${s.tanks.length - 3} more` : ''}.`),
    el('div', { class: 'tiles four' }, tile('Record', `${s.total.wins}–${s.total.losses}`, `${rateText(s.total)} won${s.total.unknown ? ` · ${s.total.unknown} with no result` : ''}`),
      tile('Damage a match', num(d.dealt), against(d.dealt, d.usual_dealt), { tone: tone(d.dealt, d.usual_dealt) }),
      tile('Taken a match', num(d.taken), against(d.taken, d.usual_taken), { tone: tone(d.taken, d.usual_taken, true) }),
      tile('Kills', num(played.reduce((n, m) => n + (m.kills ?? 0), 0)), `${plural(s.deaths.list.length, 'death')} in ${plural(s.with_replay, 'replay')}`)),
    best ? el('div', { class: 'sum-pair' }, matchBox(best, 'Best match'), matchBox(worst, 'Toughest match')) : null),
  reel, sittingCard(s.casting),
  card({ eyebrow: 'Next time', title: 'Worth a look' }, s.takeaways.length ? el('ol', { class: 'sum-list' }, s.takeaways.slice(0, 3).map(t => el('li', {}, t.text, ' ', el('small', {}, `n=${t.n}`))))
    : note('No clear pattern in this session. One needs at least 5 shells that hurt you.'))];
}

function highlights(box, { moments, estimated }, day, left, onLeave) {
  box.removeAttribute('aria-busy');
  if (!moments.length) { box.lastChild.textContent = 'No kills or bigger hits to show. Highlights come from matches with a replay.'; return; }
  const status = el('span', { class: 'note', role: 'status' }), size = el('select', { 'aria-label': 'Video size' }, [['720', '720p'], ['1080', '1080p'], ['1440', '1440p']].map(([v, t]) => el('option', { value: v, selected: v === '1080' }, t)));
  const fps = el('select', { 'aria-label': 'Frames per second' }, [['30', '30 fps'], ['60', '60 fps']].map(([v, t]) => el('option', { value: v }, t)));
  const picks = moments.map(m => el('input', { type: 'checkbox', checked: true, 'aria-label': `Put ${m.map} ${clock(m.start)} in the reel` })), go = el('button', { class: 'act main', type: 'button' }, 'Make highlight reel');
  const count = () => { go.disabled = !working && !picks.some(p => p.checked); }; for (const p of picks) p.addEventListener('change', count);
  let working = false, stop = false; onLeave(() => { stop = true; });
  go.addEventListener('click', async () => {
    if (working) { stop = true; return; }
    working = true; stop = false; go.textContent = 'Cancel'; size.disabled = fps.disabled = true;
    try {
      const made = await makeReel(moments.filter((_, i) => picks[i].checked), { height: +size.value, fps: +fps.value, say: text => { status.textContent = text; }, stopped: () => stop });
      if (!made) status.textContent = 'Cancelled.';
      else {
        const url = URL.createObjectURL(made.file), a = el('a', { href: url, download: `tyr-highlights-${day}.${made.format}` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
        status.textContent = `Reel saved: ${(made.file.size / 1e6).toFixed(0)} MB${made.sound ? '' : ', without sound: this PC can\'t encode it'}${made.skipped ? `. ${plural(made.skipped, 'moment')} couldn't be drawn` : ''}.`;
      }
    } catch (error) { status.textContent = `Couldn't make the reel: ${error.message}`; }
    working = false; go.textContent = 'Make highlight reel'; size.disabled = fps.disabled = false; count();
  });
  box.lastChild.replaceWith(el('div', { class: 'sum-moments' }, moments.map((m, i) => el('div', { class: 'sum-moment' + (m.best ? ' best' : '') }, picks[i],
    el('div', {}, el('b', {}, `${m.map} · ${m.tank_name}`), el('span', {}, momentText(m)), el('small', {}, `${clock(m.start)}–${clock(m.end)}${m.best ? ' · best moment' : ''}`)),
    el('button', { class: 'act ghost small', type: 'button', onclick: () => show('match', { id: m.match_id, t: m.start }) }, 'Watch')))),
  el('div', { class: 'tools sum-make' }, go, size, fps, status), note(estimated));
}
