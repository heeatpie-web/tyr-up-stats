// Building blocks every view uses: cards, segmented controls, tiles, empty states.
import { el, honest, rateText, pointsText, points, sampleText, few, tipOn } from './core.js';

// A card: eyebrow, heading, one-sentence summary, then the body.
export function card({ eyebrow, title, summary, actions, cls, id, level = 2 } = {}, ...body) {
  const head = eyebrow || title || actions ? el('div', { class: 'card-head' },
    el('div', {}, eyebrow ? el('div', { class: 'eyebrow' }, eyebrow) : null, title ? el(`h${level}`, {}, title) : null),
    actions ? el('div', { class: 'card-actions' }, actions) : null) : null;
  return el('section', { class: ['card', cls].filter(Boolean).join(' '), id },
    head, summary ? el('p', { class: 'summary' }, summary) : null, ...body);
}

// A row of mutually exclusive choices, as radio buttons.
export function segmented(label, options, value, change, { small } = {}) {
  const group = el('div', { class: 'seg' + (small ? ' small' : ''), role: 'radiogroup', 'aria-label': label });
  const pick = key => { if (key !== value) change(key); };
  options.forEach(([key, text, title]) => group.append(el('button', {
    type: 'button', role: 'radio', 'aria-checked': String(key === value), 'data-value': key, title,
    tabindex: key === value ? 0 : -1, onclick: () => pick(key),
    onkeydown: e => {
      const i = options.findIndex(o => o[0] === key), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (step) { e.preventDefault(); const next = options[(i + step + options.length) % options.length][0]; pick(next); }
    },
  }, text)));
  return group;
}

export const picker = (label, options, value, change) => el('select', { 'aria-label': label, onchange: e => change(e.target.value) },
  options.map(o => el('option', { value: o.key, selected: o.key === value }, o.name)));

export const empty = (text, hint) => el('div', { class: 'empty' }, el('b', {}, text), hint ? el('span', {}, hint) : null);
export const eyebrow = text => el('div', { class: 'eyebrow' }, text);
export const note = (...kids) => el('p', { class: 'note' }, ...kids);

// A small stat: label, value, a line of context.
export const tile = (label, value, sub, { tone, spark } = {}) => el('div', { class: 'tile' + (tone ? ` tone-${tone}` : '') },
  el('div', { class: 'eyebrow' }, label), el('strong', {}, value), sub ? el('small', {}, sub) : null, spark ?? null);

// A result chip: Win, Loss, or why it isn't known.
export function resultChip(won, left) {
  if (won === true) return el('span', { class: 'chip-result win' }, 'Win');
  if (won === false) return el('span', { class: 'chip-result loss' }, 'Loss');
  return left ? el('span', { class: 'chip-result unknown', title: 'The replay stops before the end-of-match scoreboard, so you left before the end.' }, 'Left early')
    : el('span', { class: 'chip-result unknown', title: 'Tyr\'s log records wins but not losses, and this match has no win in it. It was most likely a loss, or you left before the end.' }, 'No result');
}

// "50–69% · n=28 · +4 pts" with the parts styled.
export function rateLine(r, base) {
  const h = honest(r); if (!h) return '–';
  const p = points(h.mid, base);
  return el('span', { class: 'rate-line' }, el('b', {}, rateText(r)), el('small', { class: few(h.n) ? 'few' : null }, sampleText(h.n)),
    p != null && h.n ? el('small', { class: 'delta ' + (p > 0 ? 'up' : p < 0 ? 'down' : '') }, pointsText(p)) : null);
}

// The tooltip text for a rate.
export function rateTip(title, r, base) {
  const h = honest(r); if (!h) return [title];
  const lines = [title, `${h.wins ?? 0} won, ${h.losses ?? 0} lost${h.unknown ? `, ${h.unknown} unknown` : ''} (${h.n})`];
  if (h.low != null) lines.push(h.rate != null ? `Win rate ${rateText(r)}, true rate likely ${Math.round(h.low * 100)}–${Math.round(h.high * 100)}%` : `Win rate between ${rateText(r)}`);
  const p = points(h.mid, base); if (p != null && h.n) lines.push(`${pointsText(p)} against your overall rate`);
  if (few(h.n)) lines.push('Few games: a hint, not a pattern');
  return lines;
}

// A filter tag you can remove.
export const tag = (text, remove) => el('button', { class: 'tag', type: 'button', onclick: remove, 'aria-label': `Remove filter ${text}` }, text, el('span', { 'aria-hidden': 'true' }, '×'));

// Make any element act like a button that opens a drill-down.
export const opens = (text, open) => ({ tabindex: 0, role: 'button', ...tipOn(text, open) });
