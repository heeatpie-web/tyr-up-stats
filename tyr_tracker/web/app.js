// Boot, navigation and the status pill. Each page lives in views/<name>.js.
import { $, el, svg, get, post, state, nav, desktop, doing, toast, hideTip, readColors, day, ago, num, plural } from './core.js';
import { disposeCharts } from './charts.js';
import { openNews } from './news.js';
import { openDrill } from './views/drill.js';
import overview from './views/overview.js';
import matches from './views/matches.js';
import match from './views/match.js';
import deaths from './views/heatmaps.js';
import briefing from './views/briefing.js';
import summary from './views/summary.js';
import { builds, edit } from './views/builds.js';
import people from './views/people.js';
import damage from './views/damage.js';
import meta from './views/meta.js';
import insights from './views/insights.js';
import armor from './views/armor.js';
import { acceptDrops } from './guest.js';
import { isNew } from './welcome.js';
import settings, { updateText } from './views/settings.js';

const views = { record: overview, matches, match, deaths, briefing, summary, builds, edit, people, meta, insights, armor, settings, damage };
const parent = { match: 'matches', edit: 'builds', damage: 'record', summary: 'briefing' };
const view = $('#view');

export const setTheme = name => { document.documentElement.dataset.theme = name; readColors(); };
state.setTheme = setTheme;

// A grey outline of a page, shown while a slow one loads so a click is answered at once.
const skeleton = () => el('div', { class: 'skel', 'aria-hidden': 'true' }, el('i', { class: 'skel-head' }), el('i', { class: 'skel-line' }),
  el('div', { class: 'skel-grid' }, [0, 1, 2, 3].map(() => el('i', { class: 'skel-block' }))), el('i', { class: 'skel-tall' }));

let turn = 0, redraw = null, current = ['record'];
async function show(name, arg) {
  const mine = ++turn; current = [name, arg]; nav.cleanup(); nav.cleanup = () => {}; redraw = null; hideTip();
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.view === (parent[name] ?? name)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  view.setAttribute('aria-busy', 'true');
  disposeCharts();  // the old page's charts; the new page's are made below
  const wait = view.dataset.view !== name ? setTimeout(() => { if (mine === turn) view.replaceChildren(skeleton()); }, 120) : null;  // only if it is slow
  try {
    if (name !== 'match' && name !== 'edit') await load(name === 'record' || name === 'damage');  // new matches may have been imported
    if (mine !== turn) return;
    const parts = await views[name](arg, { isStale: () => mine !== turn }); if (mine !== turn) return;
    redraw = parts.find(p => typeof p === 'function') ?? null;
    view.dataset.view = name;
    view.replaceChildren(...parts.filter(p => p instanceof Node)); redraw?.();
  } catch (error) {
    if (mine === turn) view.replaceChildren(el('section', { class: 'card' }, el('div', { class: 'eyebrow' }, 'Problem'), el('h2', {}, 'That didn\'t load'), el('p', {}, error.message)));
  } finally { clearTimeout(wait); if (mine === turn) view.removeAttribute('aria-busy'); }
  scrollTo(0, 0);
}
nav.show = show;
acceptDrops();
nav.drill = openDrill;
let resizing;
addEventListener('resize', () => { cancelAnimationFrame(resizing); resizing = requestAnimationFrame(() => redraw?.()); });

async function load(filtered) {
  state.data = await get('/api/overview', filtered ? state.filter : undefined);
  $('#who').textContent = state.data.name ?? 'Choose player';
  const problem = isNew(state.data) ? ''   // the welcome card says what to do
    : !state.data.me ? 'I can\'t tell which player you are yet. Choose one in Settings.'
    : state.data.replay_count === 0 ? 'Tyr isn\'t saving replays, so new matches won\'t have damage, deaths or teammates. Turn on replays in the game\'s settings.' : '';
  $('#notice').textContent = problem; $('#notice').hidden = !problem;
}

// What the importer is doing, in the rail. New matches refresh the page you're on.
// The watcher only writes `activity` while it works, and a pass can be over between two
// polls, so the pill also says when Tyr has written a replay the next pass will read,
// what a paused pass is holding back, and for a while afterwards what was added.
let lastCount = null, added = null;
const ADDED_FOR = 15000;
export function statusText(s, now = Date.now()) {
  const a = s.activity, text = a?.text ?? '';
  const replays = n => plural(n, 'new replay');
  if (a?.paused) return s.waiting ? { state: 'paused', main: `Waiting for Tyr to close before reading ${replays(s.waiting)}`, sub: 'Settings → Performance' }
    : { state: 'paused', main: 'Paused while Tyr runs', sub: 'New replays are read after it closes' };
  if (a && /^Reading/.test(text)) return { state: 'busy', main: `Reading ${replays(a.total ?? 1)}…`, sub: a.total > 1 ? `${a.number} of ${a.total}` : null, part: a.total > 1 ? (a.number - 1) / a.total : null };
  if (a && /^Updating/.test(text)) return { state: 'busy', main: 'Updating saved matches…', sub: a.total ? `${a.number} of ${a.total}` : null, part: a.total ? (a.number - 1) / a.total : null };
  if (added && now - added.at < ADDED_FOR) return { state: 'done', main: `Added ${plural(added.n, 'match', 'matches')}`, sub: added.text };
  if (s.found) {
    // The watcher wakes for a finished replay within a couple of seconds, so no countdown.
    return { state: 'busy', main: s.found === 1 ? 'Tyr saved a replay' : `Tyr saved ${s.found} replays`, sub: 'Reading it in a few seconds' };
  }
  if (s.waiting) return { state: 'paused', main: `${replays(s.waiting)} waiting to be read`, sub: 'Read on the next check' };
  if (a) return { state: 'idle', main: 'Checking for new matches…', sub: null };
  return { state: 'idle', main: s.last_check ? 'Up to date' : 'Starting…', sub: s.last_check ? `Checked ${ago(s.last_check)}` : null };
}
// Once a sitting is over, its summary is offered on whatever page you're on, one time.
async function offerSummary() {
  try {
    const { session: s } = await get('/api/last-session'), box = $('#session-ready'); box.hidden = !s; if (!s) return;
    const seen = () => { box.hidden = true; post('/api/settings', { seen_session: s.key }).catch(() => { /* offered again next time */ }); };
    box.replaceChildren(el('span', {}, el('b', {}, 'Session over. '), `${plural(s.games, 'match', 'matches')}: ${s.wins} won, ${s.losses} lost${s.unknown ? `, ${s.unknown} with no result` : ''}.`),
      el('button', { class: 'act main', type: 'button', onclick: () => { seen(); show('summary', { day: s.day, session: s.session }); } }, 'See the summary'), el('button', { class: 'act ghost', type: 'button', onclick: seen }, 'Not now'));
  } catch { /* asked again in a while */ }
}
// Right after a match: the one thing to do differently in the next one, until it is dismissed or 45 minutes have passed.
let staleTip = 0;
async function offerTip() {
  try {
    const { tip } = await get('/api/next-tip'), box = $('#next-tip'); box.hidden = !tip; clearTimeout(staleTip); if (!tip) return;
    staleTip = setTimeout(() => { box.hidden = true; }, 45 * 60000);
    const seen = () => { box.hidden = true; post('/api/settings', { seen_tip: tip.match_id }).catch(() => { /* offered again next time */ }); };
    box.replaceChildren(...[el('span', {}, el('b', {}, 'Next match: '), `${tip.do}. ${tip.why}`, tip.times > 1 ? el('small', {}, ` Same in ${tip.times} of your last ${tip.of}.`) : null),
      tip.at != null ? el('button', { class: 'act main', type: 'button', onclick: () => { seen(); show('match', { id: tip.match_id, t: tip.at }); } }, 'Watch it') : null,
      el('button', { class: 'act ghost', type: 'button', onclick: seen }, 'Got it')].filter(Boolean));
  } catch { /* the next match brings another */ }
}
async function watchStatus() {
  let busy = false;
  try {
    const s = await get('/api/status'), badge = $('#status');
    if (lastCount !== null && s.matches > lastCount) {
      const l = s.latest, n = s.matches - lastCount;
      added = { at: Date.now(), n, text: l ? `${l.won === true ? 'Win' : l.won === false ? 'Loss' : 'Match'} on ${l.map} · ${l.tank}` : null };
      // In the desktop app the main process plays the tune and sends the notice.
      if (!desktop) toast(l ? `${l.won === true ? 'Win' : l.won === false ? 'Loss' : 'Match'} on ${l.map} with ${l.tank}${l.damage != null ? `: ${num(l.damage)} damage, ${l.kills ?? 0} kills` : ''}.${n > 1 ? ` ${n} new matches in all.` : ''}`
        : n === 1 ? 'A new match was imported.' : `${n} new matches were imported.`);
      if (!desktop) chime(l?.won);
      // Refresh only the list pages. The sidebar keeps "Matches" lit while a single match is
      // open, so read the page actually showing: reloading would throw you out of a replay.
      const here = document.querySelector('nav [aria-current]')?.dataset.view;
      if (current[0] === here && ['record', 'insights', 'matches', 'deaths', 'people'].includes(here) && !$('#drill').open) show(here);
    }
    if (lastCount !== s.matches) { offerSummary(); offerTip(); }
    lastCount = s.matches;
    const t = statusText(s);
    busy = t.state === 'busy' || t.state === 'done';
    badge.dataset.state = t.state;
    badge.replaceChildren(...[el('span', { class: 'st-text' }, el('span', { class: 'st-main' }, t.main), t.sub ? el('small', {}, t.sub) : null),
      t.part != null ? el('span', { class: 'st-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.round(t.part * 100)}%` })) : null].filter(Boolean));
    badge.title = [t.main, t.sub, s.activity?.since ? `Since ${day(s.activity.since)}` : null].filter(Boolean).join('\n');
  } catch { /* the backend is restarting; try again next time */ }
  // Quicker while something is happening, so a short pass isn't missed.
  setTimeout(watchStatus, busy ? 1500 : 4000);
}
state.watchStatus = watchStatus;

// The refresh button beside the pill: the watcher starts a pass now instead of at its
// interval, community data is fetched again (the server limits how often), and in the
// desktop app the Battles page reader gets a minute to look even if Tyr's log doesn't
// say that page is open. It spins until the pass is over, then reloads the page you're on.
const REFRESH_MOST = 45000;
const refreshButton = el('button', { id: 'refresh', type: 'button', 'aria-label': 'Check for new matches now', title: 'Check for new matches now' },
  svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' }, svg('path', { d: 'M16 10a6 6 0 1 1-1.8-4.3' }), svg('path', { d: 'M16.2 3.2v3.6h-3.6' })));
{ const pill = $('#status'), row = el('div', { class: 'st-row' }); pill.before(row); row.append(pill, refreshButton); }
async function refreshNow() {
  if (refreshButton.getAttribute('aria-busy') === 'true') return;
  refreshButton.setAttribute('aria-busy', 'true'); refreshButton.setAttribute('aria-disabled', 'true');
  try {
    await post('/api/refresh');
    desktop?.refresh?.().catch(() => {});
    const until = Date.now() + REFRESH_MOST;
    let s;
    do { await new Promise(r => setTimeout(r, 1000)); s = await get('/api/status'); }
    while (Date.now() < until && (s.refresh_pending || s.community_refreshing));  // the watcher clears it after its pass
    if (s.refresh_pending) toast('The importer didn\'t answer. It may be off or busy reading replays.');
    state.community = null;  // getCommunity keeps its first answer; take the new one
    if (!$('#drill').open) await show(...current);
  } catch (error) { toast(error.message); }
  finally { refreshButton.removeAttribute('aria-busy'); refreshButton.removeAttribute('aria-disabled'); }
}
refreshButton.addEventListener('click', refreshNow);

// A short synthesised tune, so no sound file ships with the app: rising for a win,
// falling for a loss, one note when the result isn't known.
let audio;
export function chime(won, force) {
  if (state.sound.sound === 'off' && !force) return;
  // In the desktop app Windows plays it, the same way as the background match chime.
  if (desktop?.chime) { desktop.chime(won, state.sound.sound, state.sound.volume).catch(() => {}); return; }
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    const notes = won === true ? [523, 659, 784] : won === false ? [440, 370, 294] : [587];
    const soft = state.sound.sound === 'soft', gain = (state.sound.volume / 100) * (soft ? 0.12 : 0.22);
    notes.forEach((hz, i) => {
      const at = audio.currentTime + i * 0.14, osc = audio.createOscillator(), env = audio.createGain();
      osc.type = soft ? 'sine' : 'triangle'; osc.frequency.value = hz;
      env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(gain, at + 0.02); env.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(env).connect(audio.destination); osc.start(at); osc.stop(at + 0.55);
    });
  } catch { /* no audio device */ }
}
state.chime = chime;

desktop?.onMatch(text => toast(`${text}.`));
desktop?.onBuild(text => { toast(text); if (document.querySelector('nav [data-view=builds][aria-current]') && !document.querySelector('.tree')) show('builds'); });
desktop?.onUpdate(u => { if (state.updateLabel) state.updateLabel.textContent = updateText(u); if (u.state === 'ready') toast(updateText(u)); });

for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => show(b.dataset.view));
$('#who').addEventListener('click', () => show('settings'));

// Feedback: the picture is taken first, so the box itself isn't in it.
if (desktop?.feedbackPicture) {
  const box = $('#feedback'), text = $('#feedback-text');
  $('#ideas').hidden = false;
  $('#ideas').addEventListener('click', doing(async () => { await desktop.feedbackPicture(); box.showModal(); text.focus(); }));
  box.addEventListener('close', doing(async () => {
    if (box.returnValue !== 'save' || !text.value.trim()) return;
    const page = document.querySelector('nav [aria-current]')?.textContent.trim() ?? '';
    await desktop.feedback(text.value.trim(), page);
    text.value = '';
    toast('Saved. Claude will read it next time you ask it to work on the app.');
  }));
}

let news = null;
try {
  const s = await get('/api/settings');
  setTheme(s.theme);
  state.sound = { sound: s.sound, volume: s.volume }; news = s;
} catch { /* fall back to default theme/sound until the backend answers */ }
await show('record');
watchStatus();
setInterval(offerSummary, 120000);
if (news) {
  if (news.whats_new != null) openNews(news.whats_new);
  post('/api/settings', { seen_version: news.version }).catch(() => { /* told again next time */ });
}
