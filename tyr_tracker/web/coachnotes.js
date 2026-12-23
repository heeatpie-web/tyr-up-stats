// Notes written by an AI from your own numbers, each with the lines it rests on: for all your matches, or for one.
import { el } from './core.js';
const COACH = { good: ['good', 'Keep doing'], work: ['warn', 'Work on'], watch: ['info', 'Keep an eye on'] }, GLYPHS = { good: '▲', warn: '!', info: '●' };
export const coachNotes = notes => el('div', { class: 'findings' }, notes.map(n => {
  const [tone, label] = COACH[n.tone] ?? COACH.watch;
  return el('div', { class: `finding tone-${tone}` }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, GLYPHS[tone]),
    el('div', {}, el('b', {}, label), el('strong', {}, n.title), el('p', {}, n.text), el('p', { class: 'try' }, el('em', {}, 'Try: '), n.try),
      el('details', {}, el('summary', {}, 'The numbers behind it'), el('ul', {}, n.facts.map(f => el('li', {}, f))))));
}));
