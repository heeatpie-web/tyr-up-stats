// The "What's new" box: opened once after an update, and from Settings.
import { $, el } from './core.js';
import { newsSince } from './changelog.js';
export function openNews(seen) {
  const entries = newsSince(seen), box = $('#news'); if (!entries.length || box.open) return;
  const one = (e, first) => el('details', { class: 'news-entry', open: first }, el('summary', {}, el('b', {}, e.version), ` ${e.title}`),
    e.groups.map(([head, items]) => [el('h3', {}, head), el('ul', {}, items.map(t => el('li', {}, t)))]).flat());
  box.replaceChildren(el('h2', { id: 'news-title' }, 'What\'s new'), el('div', { class: 'news-list', tabindex: 0 }, entries.map((e, i) => one(e, i === 0))),
    el('form', { method: 'dialog', class: 'tools' }, el('button', { class: 'act main', autofocus: true }, 'Got it')));
  box.showModal();
}
