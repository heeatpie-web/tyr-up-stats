// What somebody new sees until their first replay is in: how to get one, and what the app can already see of Tyr on this PC.
import { el } from './core.js';
import { card } from './ui.js';
import { openButton } from './guest.js';

// Nobody has a match to watch yet. Matches known only from Tyr's log don't count: there is nothing to open in them.
export const isNew = d => !d?.games?.some(g => g.detail);

// Whether Tyr saves replays, from its own setting: [state, words]. Null when Tyr's settings can't be read.
export function savingText(count) {
  if (count == null) return ['unknown', 'I can\'t find Tyr\'s settings on this PC yet. Start the game once, then check this.'];
  if (count === 0) return ['off', 'Replays are off in Tyr right now.'];
  return ['on', count < 0 ? 'Replays are on. You\'re set.' : `Replays are on, and Tyr keeps the last ${count}. Leave this app running while you play, so each one is copied before Tyr deletes it.`];
}

export function welcome(health) {
  const [state, words] = savingText(health?.replay_count), found = health?.in_game_folder ?? 0, failed = health?.failed?.length ?? 0;
  const step = (done, title, text, extra) => el('li', { class: done ? 'done' : null }, el('b', {}, title), el('span', {}, text), extra ?? null);
  return card({ eyebrow: 'Welcome', title: 'Watch your first replay', cls: 'welcome', summary: 'The app reads the replay files Tyr saves on this PC. It never touches the running game, and your matches stay here.' },
    el('ol', { class: 'steps' },
      step(state === 'on', 'Let Tyr save replays', state === 'on' ? words : `${words} In Tyr, open Settings, then Replays, and set how many to keep to Unlimited.`),
      step(false, 'Play a match', found ? `Tyr has ${found} ${found === 1 ? 'replay' : 'replays'} saved. Reading one takes up to half a minute.${failed ? ' Some could not be read: see Settings, Importing.' : ''}` : 'It shows up here by itself, about a minute after the match ends.'),
      step(false, 'Press Watch', 'Every match with a replay has a Watch button on the Replays page. It plays on the map or in 3D, and you can export clips from it.')),
    el('div', { class: 'steps-more' }, el('span', {}, 'Did somebody send you a replay? You can watch that right away.'), openButton()));
}

// One line over the first replay somebody opens, until they close it.
const SEEN = 'tyr-replay-hint';
export function replayHint() {
  if (localStorage.getItem(SEEN)) return null;
  const box = el('div', { class: 'banner nudge', role: 'note' }, el('b', {}, 'First replay?'),
    el('span', {}, 'Press Space to play. Scroll to zoom, drag to move, and double-click a tank to follow it. Export clip saves a video.'),
    el('span', { class: 'banner-actions' }, el('button', { class: 'act main small', type: 'button', onclick: () => { localStorage.setItem(SEEN, '1'); box.remove(); } }, 'Got it')));
  return box;
}
