// Shared helpers and state. Player names come from other people, so text is only ever
// set as text (textContent / append), never as HTML.
export const $ = s => document.querySelector(s);
export const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const SVG = 'http://www.w3.org/2000/svg';
export const desktop = window.tyrDesktop;  // only there in the desktop app

// Everything that lives across views.
export const state = {
  data: null,                                   // /api/overview (filtered on the overview only)
  filter: { days: '', tank: '', map: '' },      // the overview's filter bar
  heat: { show: 'deaths', who: 'me', tank: '', result: '' },
  list: { result: 'all', map: '', tank: '' },   // the matches page's own filters
  catalog: null, community: null, buildSource: 'all',
  sound: { sound: 'chime', volume: 60 }, updateLabel: null, colors: {},
};

// Set by app.js: open a view, or the drill-down for one tank, map, teammate or enemy.
export const nav = { show: async () => {}, drill: async () => {}, cleanup: () => {} };
export const show = (...args) => nav.show(...args);
export const drill = (kind, key) => nav.drill(kind, key);

export const readColors = () => {
  for (const k of ['ally', 'enemy', 'me', 'line', 'soft', 'dim', 'ink', 'ground', 'surface', 'win', 'loss']) state.colors[k] = css(`--${k}`);
};

function add(node, props, kids) {
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  node.append(...kids.flat(Infinity).filter(k => k != null && k !== false).map(k => k instanceof Node ? k : String(k)));
  return node;
}
export const el = (tag, props, ...kids) => add(document.createElement(tag), props, kids);
export const svg = (tag, props, ...kids) => add(document.createElementNS(SVG, tag), props, kids);

export const get = async (path, params) => {
  const clean = params && Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  const reply = await fetch(path + (clean && Object.keys(clean).length ? '?' + new URLSearchParams(clean) : ''));
  if (!reply.ok) throw new Error(`Couldn't load ${path} (${reply.status})`);
  return reply.json();
};
export const post = async (path, body) => {
  const reply = await fetch(path, { method: 'POST', headers: { 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify(body ?? {}) });
  const found = await reply.json().catch(() => null);
  if (!reply.ok) throw new Error(found?.error ?? `That didn't work (${reply.status})`);
  return found;
};

let toastTimer;
export function toast(text) {
  const box = $('#toast'); box.textContent = text; box.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, 4000);
}
// Runs a control's work, and says so if it fails.
export const doing = work => async event => { try { await work(event); } catch (error) { toast(error.message); } };
export const picture = (kind, id) => id && el('img', { src: `/img/${kind}/${id}.png`, alt: '', loading: 'lazy' });
export const getCatalog = async () => state.catalog ??= await get('/api/catalog');
export const getCommunity = async () => state.community ??= await get('/api/community').catch(() => null);

// Numbers
export const num = v => v == null ? '–' : Math.round(v).toLocaleString();
export const one = v => v == null ? '–' : v.toFixed(1);
export const pct = v => v == null ? '–' : Math.round(v * 100) + '%';
export const compact = v => v == null ? '–' : Math.abs(v) >= 10000 ? (v / 1000).toFixed(0) + 'K' : Math.abs(v) >= 1000 ? (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K' : String(Math.round(v));
export const clock = s => s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const day = s => s ? new Date(s).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '–';
export const date = s => s ? new Date(s).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '–';
export const games = n => `${n} ${n === 1 ? 'game' : 'games'}`;
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const ago = when => { const s = Math.max(0, (Date.now() - new Date(when)) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : day(when); };

// Win rates, honestly. Tyr's log records most wins but few losses, so while some results
// are unknown a win rate is a range: low counts every unknown as a loss, high as a win.
// Rows come in two shapes: overview rows (games = all, unknown given) and insight rows
// (games = with a result, played = all).
export function honest(r) {
  if (!r) return null;
  if ('played' in r && !('unknown' in r)) {
    const n = r.played, unknown = Math.max(0, n - r.games), wins = r.wins;
    if (!n) return { n: 0, wins: 0, losses: 0, unknown: 0, rate: null, low: null, high: null, mid: null };
    if (unknown) return { n, wins, losses: r.games - wins, unknown, rate: null, low: wins / n, high: (wins + unknown) / n, mid: (wins + unknown / 2) / n };
    return { n, wins, losses: n - wins, unknown: 0, rate: r.rate, low: r.low, high: r.high, mid: r.rate };
  }
  const n = r.games ?? 0, unknown = r.unknown ?? 0;
  const mid = r.mid ?? (r.rate != null ? r.rate : r.low != null ? (r.low + r.high) / 2 : null);
  return { n, wins: r.wins ?? 0, losses: r.losses ?? Math.max(0, n - (r.wins ?? 0) - unknown), unknown, rate: r.rate, low: r.low, high: r.high, mid };
}
// "62%" when every result is known, "50–69%" while some aren't.
export const rateText = r => { const h = honest(r); return !h || h.low == null ? '–' : h.rate != null ? pct(h.rate) : Math.round(h.low * 100) === Math.round(h.high * 100) ? pct(h.low) : `${Math.round(h.low * 100)}–${pct(h.high)}`; };
// The same, short enough for a heat-grid square: "68" or "40–52".
export const shortRate = r => { const t = rateText(r); return t.replace('%', ''); };
export const points = (v, base) => v == null || base == null ? null : Math.round((v - base) * 100);
export const pointsText = p => p == null ? '' : p === 0 ? '±0 pts' : `${p > 0 ? '+' : '−'}${Math.abs(p)} pts`;
export const few = n => n < 5;
export const sampleText = n => `n=${n}${few(n) ? ' · few games' : ''}`;

// The tooltip: a title line, then lines of detail.
const tip = () => $('#tip');
export function showTip(event, text) {
  const box = tip(), lines = Array.isArray(text) ? text : String(text).split('\n');
  box.replaceChildren(el('b', {}, lines[0]), ...lines.slice(1).map(l => el('span', {}, l)));
  box.hidden = false;
  const x = event.clientX ?? event.x, y = event.clientY ?? event.y;
  box.style.left = Math.max(8, Math.min(x + 16, innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.max(8, Math.min(y + 16, innerHeight - box.offsetHeight - 8)) + 'px';
}
export const hideTip = () => { tip().hidden = true; };
// Hover and keyboard focus show the same tooltip.
export const tipOn = (text, open) => ({
  onmousemove: e => showTip(e, typeof text === 'function' ? text() : text), onmouseleave: hideTip,
  onfocus: e => { const b = e.target.getBoundingClientRect(); showTip({ clientX: b.left, clientY: b.bottom }, typeof text === 'function' ? text() : text); }, onblur: hideTip,
  ...(open && { onclick: () => { hideTip(); open(); }, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hideTip(); open(); } } }),
});

export function table(columns, rows, options = {}) {
  return el('div', { class: 'scroll' }, el('table', { class: options.dense ? 'dense' : null },
    el('thead', {}, el('tr', {}, columns.map(c => el('th', { class: c.num ? 'num' : c.cls, scope: 'col' }, c.head)))),
    el('tbody', {}, rows.map(r => {
      const open = options.open && (options.can?.(r) ?? true) && (() => options.open(r));
      return el('tr', { class: [options.mark?.(r) && 'me', open && 'link', options.rowClass?.(r)].filter(Boolean).join(' ') || null, tabindex: open && 0,
        ...(open && { onclick: open, onkeydown: e => { if (e.key === 'Enter') open(); } }) },
        columns.map(c => el('td', { class: c.num ? 'num' : c.cls }, c.cell(r))));
    }))));
}

export async function copy(code) {
  try {
    await (desktop ? desktop.copy(code) : navigator.clipboard.writeText(code));
    toast('Code copied. Import it on Tyr\'s loadout screen.');
  } catch { toast('The build is saved, but I couldn\'t reach the clipboard. Try Copy code.'); }
}
