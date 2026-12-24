// Replays somebody else sent you: a button, dropping the file on the window, and the list.
// They're kept apart from your own matches (see guest.py), so your record never counts them.
import { el, get, post, show, toast, table, num, clock, day } from './core.js';
import { card, note, resultChip } from './ui.js';

const wait = ms => new Promise(done => setTimeout(done, ms));
let reading = null;   // { name, seconds, of } while files are being read; the list shows it
const watchers = new Set();
const changed = () => { for (const f of watchers) f(); };

async function readOne(file) {
  const reply = await fetch('/api/guest-replay', { method: 'POST', headers: { 'X-Tyr-Up-Stats': '1' }, body: file });
  let state = await reply.json().catch(() => null);
  if (!reply.ok) throw new Error(state?.error ?? (reply.status === 413 ? 'That file is too big to be a replay.' : `That didn't work (${reply.status})`));
  while (state?.state === 'reading') { reading = { ...reading, seconds: state.seconds }; changed(); await wait(700); state = await get('/api/guest-replay', { id: state.id }); }
  if (state?.state !== 'ready') throw new Error(state?.error ?? 'This replay couldn\'t be read.');
  return state.match_id;
}

// Reads the files one after another; a single one opens when it's ready, if you haven't gone elsewhere.
export async function openReplays(files) {
  const list = [...files].filter(f => /\.replay$/i.test(f.name));
  if (!list.length) return toast('Pick a Tyr replay: a file ending in .replay.');
  if (reading) return toast('Still reading the last one. Try again in a moment.');
  let ready = [], failed = 0;
  if (document.querySelector('#view').dataset.view !== 'matches') await show('matches');
  try {
    for (const [i, file] of list.entries()) {
      reading = { name: file.name, seconds: 0, part: list.length > 1 ? `${i + 1} of ${list.length}` : null }; changed();
      try { ready.push(await readOne(file)); }
      catch (error) { failed++; toast(`${file.name}: ${error.message}`); }
    }
  } finally { reading = null; changed(); }
  if (document.querySelector('#view').dataset.view !== 'matches') { if (ready.length) toast('The replay is ready, on the Replays page.'); return; }
  if (ready.length === 1 && !failed) await show('match', ready[0]); else await show('matches');
}

export function openButton() {
  const input = el('input', { type: 'file', accept: '.replay', multiple: true, hidden: true, onchange: () => { const files = [...input.files]; input.value = ''; if (files.length) openReplays(files).catch(e => toast(e.message)); } });
  return el('span', {}, input, el('button', { class: 'act', type: 'button', title: 'Watch a replay somebody sent you. You can also drop the file anywhere on this window.', onclick: () => input.click() }, 'Open a replay…'));
}

async function removeOne(row) {
  if (!confirm(`Remove ${row.player ? `${row.player}'s ` : 'this '}${row.map ?? ''} replay from the app? The file it was opened from isn't touched.`)) return;
  await post('/api/guest-remove', { match_id: row.match_id });
  await show('matches');
}

// The card on the Replays page. Hidden until there's something in it.
export async function guestCard(onLeave) {
  const rows = await get('/api/guest-matches').catch(() => []);
  const progress = el('p', { class: 'guest-busy', role: 'status' });
  const box = card({ eyebrow: 'Not in your record', title: 'Other people\'s replays', cls: 'guest-card',
    summary: 'Replays opened from a file. They never count towards your stats.' }, progress,
  rows.length ? el('div', { class: 'matches-list' }, table([
    { head: 'Played', cell: r => el('span', { class: 'when' }, day(r.started_at)) },
    { head: 'Recorded by', cell: r => { const s = el('span'); s.textContent = r.player ?? 'Not in the replay'; return s; } },
    { head: 'Result', cell: r => resultChip(r.won) }, { head: 'Map', cell: r => r.map ?? 'Unknown' }, { head: 'Tank', cell: r => r.tank_name ?? '–' },
    { head: 'Length', num: true, cell: r => clock(r.duration_s) }, { head: 'Damage', num: true, cell: r => num(r.damage) }, { head: 'Kills', num: true, cell: r => num(r.kills) },
    { head: '', cell: r => el('button', { class: 'act ghost small', type: 'button', 'aria-label': `Remove the ${r.map ?? ''} replay`, onkeydown: e => e.stopPropagation(), onclick: e => { e.stopPropagation(); removeOne(r).catch(x => toast(x.message)); } }, 'Remove') }],
  rows, { open: r => show('match', r.match_id) })) : null);
  const update = () => {
    progress.hidden = !reading; box.hidden = !reading && !rows.length;
    if (reading) progress.textContent = `Reading ${reading.name}${reading.part ? ` (${reading.part})` : ''}… ${reading.seconds ? `${reading.seconds} s` : ''} Usually about half a minute.`;
  };
  watchers.add(update); onLeave(() => watchers.delete(update)); update();
  return box;
}

// Dropping a replay anywhere. Without this the window would leave the app and try to show the file.
export function acceptDrops() {
  const files = e => [...(e.dataTransfer?.types ?? [])].includes('Files');
  let depth = 0;
  const mark = on => document.body.classList.toggle('dropping', on);
  addEventListener('dragenter', e => { if (files(e)) { depth++; mark(true); } });
  addEventListener('dragleave', e => { if (files(e) && --depth <= 0) { depth = 0; mark(false); } });
  addEventListener('dragover', e => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  addEventListener('drop', e => { if (!files(e)) return; e.preventDefault(); depth = 0; mark(false); openReplays(e.dataTransfer.files).catch(x => toast(x.message)); });
}

export const guestNote = (guest, name) => !guest || guest.you ? null
  : note(name ? `${name}'s replay, shown from ${name}'s side. It isn't part of your record.` : 'Somebody else\'s replay. It doesn\'t say who recorded it, so the teams are shown as A and B. It isn\'t part of your record.');
