// A small SVG chart kit. Colours come only from CSS classes (s-* strokes, f-* fills), so
// every theme restyles every chart. Charts are built at their real width and rebuilt
// only when that width changes.
import { el, svg, showTip, hideTip, honest, rateText, pct, points, pointsText, few, tipOn, table } from './core.js';

const observers = new Set();
export function disposeCharts() { for (const o of observers) o.disconnect(); observers.clear(); }

// A box that builds its SVG once it knows its width.
export function mount(build, { cls = '', label } = {}) {
  const box = el('div', { class: 'viz ' + cls, role: label ? 'img' : null, 'aria-label': label });
  let width = 0;
  const o = new ResizeObserver(() => {
    const w = Math.floor(box.clientWidth);
    if (w > 0 && Math.abs(w - width) > 1) { width = w; hideTip(); box.replaceChildren(build(w)); }
  });
  o.observe(box); observers.add(o);
  return box;
}

const extent = values => { const v = values.filter(x => x != null && isFinite(x)); return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1]; };
// Round numbers for an axis: 0 / 500 / 1,000.
export function niceTicks(lo, hi, count = 4) {
  if (hi === lo) hi = lo + 1;
  const raw = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const start = Math.floor(lo / step) * step, out = [];
  for (let v = start; v <= hi + step * 0.5; v += step) out.push(+v.toFixed(10));
  return out;
}
const tickText = (x, y, text, anchor = 'end') => svg('text', { x, y, 'text-anchor': anchor, class: 'tick' }, text);

export const legend = items => el('div', { class: 'legend' }, items.map(([cls, text, shape = 'dot']) => el('span', {}, el('i', { class: `${shape} f-${cls}` }), text)));

// A "Show as a table" fold, so every chart can be read without colour.
export const tableView = (columns, rows, label = 'Show as a table', { open = false } = {}) => rows.length ? el('details', { class: 'table-view', open: open || null }, el('summary', {}, label), table(columns, rows, { dense: true })) : null;

// Ticks for an index axis: one per new day, thinned to about `most` labels.
export function dateTicks(rows, at, most = 6) {
  const firsts = []; let last = '';
  rows.forEach((r, i) => { const d = new Date(at(r)), key = d.toDateString(); if (key !== last) { last = key; firsts.push([i, d.toLocaleDateString([], { month: 'short', day: 'numeric' })]); } });
  const step = Math.max(1, Math.ceil(firsts.length / most));
  return firsts.filter((_, k) => k % step === 0);
}

// ---- Sparkline ------------------------------------------------------------------
export function sparkline(values, { cls = 'me', height = 32, domain } = {}) {
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (pts.length < 2) return el('div', { class: 'spark-empty' });
  return mount(w => {
    const [lo, hi] = domain ?? extent(pts.map(p => p[1])), n = values.length - 1 || 1;
    const x = i => 2 + i / n * (w - 6), y = v => 3 + (1 - (v - lo) / (hi - lo || 1)) * (height - 6);
    const line = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const [li, lv] = pts.at(-1);
    return svg('svg', { width: w, height, class: 'spark', 'aria-hidden': 'true' },
      svg('path', { d: `${line}L${x(li)},${height}L${x(pts[0][0])},${height}Z`, class: `f-${cls} wash` }),
      svg('path', { d: line, class: `s-${cls} line` }), svg('circle', { cx: x(li), cy: y(lv), r: 3, class: `f-${cls} ring` }));
  }, { cls: 'spark-box' });
}

// ---- Line chart with optional band and crosshair --------------------------------
// rows: data; x(r, i): number; series: [{get, cls, label, step, dots}]; band: {low, high, cls}
export function lineChart({ rows, x = (r, i) => i, xDomain, xTicks = [], series = [], band, y = {}, ref, height = 220, tip, open, label, dotClass, picked }) {
  if (!rows.length) return el('div', {});
  return mount(w => {
    const xs = rows.map(x), [x0, x1] = xDomain ?? extent(xs);
    const all = [...series.flatMap(s => rows.map(s.get)), ...(band ? rows.flatMap(r => [band.low(r), band.high(r)]) : []), ...(ref ? [ref.value] : [])];
    let [lo, hi] = [y.min ?? extent(all)[0], y.max ?? extent(all)[1]];
    const ticks = y.ticks ?? niceTicks(y.min ?? Math.min(0, lo), hi);
    lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks.at(-1));
    const fmt = y.format ?? (v => v.toLocaleString()), L = 10 + Math.max(...ticks.map(t => fmt(t).length)) * 6.5, R = 14, T = 12, B = xTicks.length ? 26 : 10;
    const sx = v => L + (v - x0) / (x1 - x0 || 1) * (w - L - R), sy = v => T + (1 - (v - lo) / (hi - lo || 1)) * (height - T - B);
    const g = svg('svg', { width: w, height, class: 'chart-svg' });
    for (const t of ticks) g.append(svg('line', { x1: L, x2: w - R, y1: sy(t), y2: sy(t), class: 'gl' }), tickText(L - 8, sy(t) + 4, fmt(t)));
    let lastTick = -Infinity;
    for (const [v, text] of xTicks) { const at = sx(v); if (at - lastTick < text.length * 6.5 + 8) continue; lastTick = at; g.append(tickText(at, height - 8, text, 'middle')); }
    if (band) {
      const top = rows.map((r, i) => [sx(xs[i]), sy(band.high(r))]), bottom = rows.map((r, i) => [sx(xs[i]), sy(band.low(r))]).reverse();
      g.append(svg('path', { d: 'M' + [...top, ...bottom].map(p => p.map(v => v.toFixed(1)).join(',')).join('L') + 'Z', class: `f-${band.cls ?? 'me'} band` }));
    }
    if (ref) g.append(svg('line', { x1: L, x2: w - R, y1: sy(ref.value), y2: sy(ref.value), class: 'ref' }), svg('text', { x: w - R, y: sy(ref.value) - 5, 'text-anchor': 'end', class: 'tick ref-label' }, ref.label));
    for (const s of series) {
      let d = '', started = false, prev;
      rows.forEach((r, i) => {
        const v = s.get(r); if (v == null) { started = false; return; }
        const px = sx(xs[i]).toFixed(1), py = sy(v).toFixed(1);
        d += !started ? `M${px},${py}` : s.step ? `H${px}V${py}` : `L${px},${py}`; started = true; prev = px;
      });
      if (s.step && s.end != null && prev) d += `H${sx(s.end).toFixed(1)}`;
      if (s.area && d) {
        const firstIdx = rows.findIndex(r => s.get(r) != null);
        if (firstIdx >= 0) g.append(svg('path', { d: d + `V${sy(lo)}H${sx(xs[firstIdx])}Z`, class: `f-${s.cls} wash` }));
      }
      if (s.cls !== 'none' && d) g.append(svg('path', { d, class: `s-${s.cls} line${s.thin ? ' thin' : ''}` }));
    }
    const dotLayer = svg('g', {});
    if (dotClass) rows.forEach((r, i) => { const s = series.find(s => s.dots); const v = s?.get(r); if (v != null) dotLayer.append(svg('circle', { cx: sx(xs[i]), cy: sy(v), r: 3.5, class: `f-${dotClass(r)} ring` })); if (v != null && picked?.(r)) dotLayer.append(svg('circle', { cx: sx(xs[i]), cy: sy(v), r: 8, class: 'dot-picked' })); });
    g.append(dotLayer);
    // The crosshair: one invisible layer finds the nearest row.
    const hair = svg('line', { y1: T, y2: height - B, class: 'hair', visibility: 'hidden' }), marks = svg('g', {});
    const hit = svg('rect', { x: L, y: 0, width: Math.max(0, w - L - R), height, fill: 'transparent', class: open ? 'clickable' : null });
    const nearest = e => {
      const box = g.getBoundingClientRect(), px = e.clientX - box.left; let best = 0, gap = Infinity;
      xs.forEach((v, i) => { const d = Math.abs(sx(v) - px); if (d < gap) { gap = d; best = i; } });
      return best;
    };
    hit.addEventListener('mousemove', e => {
      const i = nearest(e), r = rows[i], px = sx(xs[i]);
      hair.setAttribute('x1', px); hair.setAttribute('x2', px); hair.setAttribute('visibility', 'visible');
      marks.replaceChildren(...series.filter(s => s.get(r) != null).map(s => svg('circle', { cx: px, cy: sy(s.get(r)), r: 5, class: `f-${s.cls} ring` })));
      if (tip) showTip(e, tip(r, i));
    });
    hit.addEventListener('mouseleave', () => { hair.setAttribute('visibility', 'hidden'); marks.replaceChildren(); hideTip(); });
    if (open) hit.addEventListener('click', e => { hideTip(); open(rows[nearest(e)]); });
    g.append(hair, marks, hit);
    return g;
  }, { cls: 'line-box', label });
}

// ---- Streak: green steps above zero, red below -----------------------------------
export function streakChart(rows, { height = 120, open } = {}) {
  if (!rows.length) return el('div', {});
  return mount(w => {
    const runs = rows.map(r => r.run), top = Math.max(1, ...runs), bottom = Math.min(-1, ...runs), L = 34, R = 10, T = 8, B = 8;
    const spanW = Math.max(0, w - L - R);
    const slot = spanW / rows.length, sy = v => T + (top - v) / (top - bottom) * (height - T - B), zero = sy(0);
    const g = svg('svg', { width: w, height, class: 'chart-svg' });
    for (const t of [top, 0, bottom]) g.append(svg('line', { x1: L, x2: w - R, y1: sy(t), y2: sy(t), class: t ? 'gl' : 'ax' }), tickText(L - 8, sy(t) + 4, t > 0 ? `+${t}` : String(t)));
    const path = keep => 'M' + L + ',' + zero + rows.map((r, i) => { const v = keep(r.run) ? r.run : 0; return `V${sy(v).toFixed(1)}H${(L + (i + 1) * slot).toFixed(1)}`; }).join('') + `V${zero}Z`;
    g.append(svg('path', { d: path(v => v > 0), class: 'f-win step' }), svg('path', { d: path(v => v < 0), class: 'f-loss step' }));
    const hair = svg('rect', { y: T, height: height - T - B, width: Math.max(slot, 1), class: 'hair-band', visibility: 'hidden' });
    const hit = svg('rect', { x: L, y: 0, width: spanW, height, fill: 'transparent', class: open ? 'clickable' : null });
    const at = e => Math.max(0, Math.min(rows.length - 1, Math.floor((e.clientX - g.getBoundingClientRect().left - L) / slot)));
    hit.addEventListener('mousemove', e => {
      const i = at(e), r = rows[i]; hair.setAttribute('x', L + i * slot); hair.setAttribute('visibility', 'visible');
      showTip(e, [`${r.run > 0 ? `${r.run} won in a row` : r.run < 0 ? `${-r.run} lost in a row` : 'No result'}`, new Date(r.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), ...(open && r.match_id ? ['Click to open the match'] : [])]);
    });
    hit.addEventListener('mouseleave', () => { hair.setAttribute('visibility', 'hidden'); hideTip(); });
    if (open) hit.addEventListener('click', e => { const r = rows[at(e)]; if (r.match_id) { hideTip(); open(r); } });
    g.append(hair, hit);
    return g;
  }, { cls: 'line-box', label: `Streaks over ${rows.length} matches with a result` });
}

// ---- Stacked columns (matches per day, sessions) ---------------------------------
// stack: [{get, cls, label}], label(r): short x label, tip(r): lines
export function columns({ rows, stack, label, tip, open, height = 180, every }) {
  if (!rows.length) return el('div', {});
  return mount(w => {
    const totals = rows.map(r => stack.reduce((s, k) => s + (k.get(r) || 0), 0)), ticks = niceTicks(0, Math.max(1, ...totals), 3).filter(Number.isInteger);
    const top = Math.max(...ticks, 1), L = 10 + String(top).length * 7, R = 6, T = 10, B = 24;
    const spanW = Math.max(0, w - L - R);
    const slot = spanW / Math.max(rows.length, 6), wide = Math.min(24, slot * 0.72), sy = v => T + (1 - v / top) * (height - T - B);
    const g = svg('svg', { width: w, height, class: 'chart-svg' });
    for (const t of ticks) g.append(svg('line', { x1: L, x2: w - R, y1: sy(t), y2: sy(t), class: t ? 'gl' : 'ax' }), tickText(L - 6, sy(t) + 4, t));
    const step = every ?? Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor((w - L) / 56))));
    let shown = null;
    rows.forEach((r, i) => {
      const text = label(r), put = i % step === 0 && text !== shown; if (put) shown = text;
      const left = L + i * slot, x = left + (slot - wide) / 2, parts = stack.filter(k => k.get(r) > 0);
      let base = 0;
      const marks = parts.map((k, j) => {
        const from = sy(base); base += k.get(r); const to = sy(base), last = j === parts.length - 1, gap = j ? 2 : 0;
        const h = Math.max(from - to - gap, 1), yTop = from - gap - h;
        if (!last) return svg('rect', { x, y: yTop, width: wide, height: h, class: `f-${k.cls}` });
        const rr = Math.min(4, h, wide / 2);
        return svg('path', { d: `M${x},${yTop + h}V${yTop + rr}Q${x},${yTop} ${x + rr},${yTop}H${x + wide - rr}Q${x + wide},${yTop} ${x + wide},${yTop + rr}V${yTop + h}Z`, class: `f-${k.cls}` });
      });
      g.append(svg('g', { class: 'col' + (open ? ' clickable' : ''), ...(open ? { tabindex: 0, role: 'button', 'aria-label': `${text}: ${totals[i]}` } : {}), ...tipOn(() => tip(r), open && (() => open(r))) },
        svg('rect', { x: left, y: 0, width: slot, height: height - B, fill: 'transparent' }), marks,
        put ? tickText(x + wide / 2, height - 7, text, 'middle') : null));
    });
    return g;
  }, { cls: 'line-box' });
}

// ---- Scatter -------------------------------------------------------------------------
// points: [{x, y, cls, tip, open}]; x/y: {label, format, refs:[[value, label]]}
export function scatter({ points: pts, x = {}, y = {}, height = 240, label }) {
  if (!pts.length) return el('div', {});
  return mount(w => {
    const xt = niceTicks(Math.min(0, ...pts.map(p => p.x)), Math.max(...pts.map(p => p.x), ...(x.refs ?? []).map(r => r[0])), 4);
    const yt = niceTicks(Math.min(0, ...pts.map(p => p.y)), Math.max(...pts.map(p => p.y)), 4);
    const fx = x.format ?? String, fy = y.format ?? (v => v.toLocaleString()), L = 12 + Math.max(...yt.map(t => fy(t).length)) * 6.5, R = 14, T = 12, B = 40;
    const spanW = Math.max(0, w - L - R);
    const sx = v => L + (v - xt[0]) / (xt.at(-1) - xt[0] || 1) * spanW, sy = v => T + (1 - (v - yt[0]) / (yt.at(-1) - yt[0] || 1)) * (height - T - B);
    const g = svg('svg', { width: w, height, class: 'chart-svg' });
    for (const t of yt) g.append(svg('line', { x1: L, x2: w - R, y1: sy(t), y2: sy(t), class: 'gl' }), tickText(L - 8, sy(t) + 4, fy(t)));
    for (const t of xt) g.append(tickText(sx(t), height - 22, fx(t), 'middle'));
    if (x.label) g.append(svg('text', { x: L + (w - L - R) / 2, y: height - 4, 'text-anchor': 'middle', class: 'tick axis-title' }, x.label));
    for (const [v, text] of x.refs ?? []) g.append(svg('line', { x1: sx(v), x2: sx(v), y1: T, y2: height - B + 4, class: 'ref' }), svg('text', { x: sx(v) + 4, y: T + 10, class: 'tick ref-label' }, text));
    for (const p of pts) g.append(svg('circle', { cx: sx(p.x), cy: sy(p.y), r: 5.5, class: `f-${p.cls} ring dot${p.open ? ' clickable' : ''}`, ...tipOn(p.tip, p.open) }));
    return g;
  }, { cls: 'line-box', label });
}

// ---- Range rows: the honest win-rate chart --------------------------------------------
// Each row: a track from 0 to 100%, the range where the rate sits, a dot at its middle,
// a dashed line at 50%, and optionally a marker for another rate (the community's).
export function rangeRows(rows, { base, compare, compareLabel = 'Everyone', empty: none = 'Nothing yet.' } = {}) {
  if (!rows.length) return el('div', { class: 'empty' }, el('b', {}, none));
  const marker = v => v == null ? null : el('i', { class: 'cmp', style: `left:${v * 100}%`, title: `${compareLabel}: ${pct(v)}` });
  return el('div', { class: 'ranges' }, rows.map(row => {
    const h = honest(row.r), p = points(h?.mid, base), other = compare?.(row);
    const lines = [row.label, ...(row.sub ? [row.sub] : []), `${h?.wins ?? 0} won, ${h?.losses ?? 0} lost${h?.unknown ? `, ${h.unknown} unknown` : ''}`,
      h?.low == null ? 'No result yet' : h.rate != null ? `Win rate ${pct(h.rate)} (likely ${pct(h.low)}–${pct(h.high)})` : `Win rate between ${rateText(row.r)}`,
      ...(p != null && h.n ? [`${pointsText(p)} against your overall rate`] : []), ...(other != null ? [`${compareLabel}: ${pct(other)}`] : []),
      ...(few(h?.n ?? 0) ? ['Few games: a hint, not a pattern'] : []), ...(row.open ? ['Click for details'] : [])];
    return el('div', { class: 'range-row' + (few(h?.n ?? 0) ? ' is-few' : '') + (row.open ? ' clickable' : ''), ...(row.open ? { tabindex: 0, role: 'button' } : {}), ...tipOn(lines, row.open) },
      el('span', { class: 'rr-label' }, row.icon ?? null, el('span', {}, row.label), row.sub ? el('small', {}, row.sub) : null),
      el('span', { class: 'rr-track' }, el('i', { class: 'half' }),
        h?.low != null ? el('i', { class: 'band', style: `left:${h.low * 100}%;width:${Math.max(0.6, (h.high - h.low) * 100)}%` }) : null,
        h?.mid != null ? el('i', { class: 'mid', style: `left:${h.mid * 100}%` }) : null, marker(other)),
      el('span', { class: 'rr-value' }, el('b', {}, rateText(row.r)), el('small', {}, `n=${h?.n ?? 0}`),
        p != null && h.n ? el('small', { class: 'delta ' + (p > 0 ? 'up' : p < 0 ? 'down' : '') }, pointsText(p)) : el('small', {})));
  }));
}

// ---- Horizontal bars ------------------------------------------------------------------
// rows: [{label, value, text, cls, tip, open}]
export function hbars(rows, { max, empty: none = 'Nothing yet.' } = {}) {
  if (!rows.length) return el('div', { class: 'empty' }, el('b', {}, none));
  const top = max ?? Math.max(...rows.map(r => r.value), 1);
  return el('div', { class: 'hbars' }, rows.map(r => el('div', { class: 'hbar' + (r.open ? ' clickable' : ''), ...(r.open ? { tabindex: 0, role: 'button' } : {}), ...tipOn(r.tip ?? [r.label, r.text ?? String(r.value)], r.open) },
    el('span', { class: 'hb-label' }, r.label), el('span', { class: 'hb-track' }, r.value > 0 ? el('i', { class: `f-${r.cls ?? 'me'}`, style: `width:${Math.max(0.5, r.value / top * 100)}%` }) : null),
    el('span', { class: 'hb-value' }, r.text ?? String(r.value)))));
}

// Bars that grow left or right from 50%, for win rates: rows [{label, value (0..1), text, n, tip, open, few}].
// The scale is symmetric around 50%, wide enough for the furthest rate (at least ±10 points).
export function centerBars(rows, { empty: none = 'Nothing yet.', span } = {}) {
  if (!rows.length) return el('div', { class: 'empty' }, el('b', {}, none));
  const reach = span ?? Math.max(0.1, Math.ceil(Math.max(...rows.map(r => Math.abs((r.value ?? .5) - .5))) * 20) / 20);
  const at = v => 50 + (Math.max(-reach, Math.min(reach, v - .5)) / reach) * 50;
  return el('div', { class: 'cbars' },
    el('div', { class: 'cb-axis', 'aria-hidden': 'true' }, el('span', {}), el('span', { class: 'cb-ticks' },
      el('small', { style: 'left:0' }, `${Math.round((.5 - reach) * 100)}%`), el('small', { style: 'left:50%' }, '50%'), el('small', { style: 'left:100%' }, `${Math.round((.5 + reach) * 100)}%`)), el('span', {})),
    rows.map(r => {
      const val = r.value ?? .5, x = at(val), up = val >= .5;
      return el('div', { class: 'cbar' + (r.few ? ' is-few' : '') + (r.open ? ' clickable' : ''), ...(r.open ? { tabindex: 0, role: 'button' } : {}), ...tipOn(r.tip ?? [r.label, r.text], r.open) },
        el('span', { class: 'hb-label' }, r.label),
        el('span', { class: 'cb-track' }, el('i', { class: 'cb-mid' }),
          el('i', { class: `cb-bar ${up ? 'up f-win' : 'down f-loss'}`, style: `left:${Math.min(50, x)}%;width:${Math.max(0.6, Math.abs(x - 50))}%` })),
        el('span', { class: 'hb-value' }, el('b', {}, r.text), r.n != null ? el('small', {}, `n=${typeof r.n === 'number' ? r.n.toLocaleString() : r.n}`) : null));
    }));
}

// Two-sided bars: one measure to the left, another to the right (killed you / you killed).
export function divergingBars(rows, { left, right }) {
  const top = Math.max(1, ...rows.flatMap(r => [r.left, r.right]));
  return el('div', { class: 'dbars' }, el('div', { class: 'db-head' }, el('span', {}, left), el('span', {}), el('span', {}, right)), rows.map(r =>
    el('div', { class: 'db-row' + (r.open ? ' clickable' : ''), ...(r.open ? { tabindex: 0, role: 'button' } : {}), ...tipOn(r.tip, r.open) },
      el('span', { class: 'db-side l' }, el('small', {}, r.left), el('i', { class: 'f-loss', style: `width:${r.left / top * 100}%` })),
      el('span', { class: 'db-label' }, r.label),
      el('span', { class: 'db-side r' }, el('i', { class: 'f-win', style: `width:${r.right / top * 100}%` }), el('small', {}, r.right)))));
}

// ---- Heat grid --------------------------------------------------------------------------
// The colour is the middle of the win-rate range: loss colour below 50%, win colour above,
// grey at 50%. Cells with few games are drawn pale and dashed.
export function heatColor(mid) {
  if (mid == null) return null;
  const t = Math.max(-1, Math.min(1, (mid - 0.5) * 2.4)), share = Math.round(Math.abs(t) * 100);
  return `color-mix(in oklab, var(${t >= 0 ? '--win' : '--loss'}) calc(${share}% * var(--heat-max)), var(--cell))`;
}
export function heatGrid({ rows, cols, cell, corner = '', rowHead, colHead, label }) {
  const grid = el('div', { class: 'heat', role: 'table', 'aria-label': label, style: `grid-template-columns: minmax(84px, max-content) repeat(${cols.length}, minmax(44px, 1fr))` });
  grid.append(el('span', { class: 'hh corner', role: 'columnheader' }, corner), ...cols.map(c => el('span', { class: 'hh', role: 'columnheader', title: c.title }, colHead ? colHead(c) : c.label)));
  for (const r of rows) {
    grid.append(el('span', { class: 'hr', role: 'rowheader', title: r.title }, rowHead ? rowHead(r) : r.label));
    for (const c of cols) {
      const v = cell(r, c);
      if (!v || !v.n) { grid.append(el('span', { class: 'hc none', role: 'cell', 'aria-label': `${r.label}, ${c.label}: no games` })); continue; }
      const bg = heatColor(v.mid);
      grid.append(el('span', { class: 'hc' + (few(v.n) ? ' is-few' : '') + (v.open ? ' clickable' : ''), role: v.open ? 'button' : 'cell', style: bg ? `background:${bg}` : null,
        ...(v.open ? { tabindex: 0 } : {}), ...tipOn(v.tip, v.open) }, el('b', {}, v.text ?? ''), el('small', {}, v.n)));
    }
  }
  return el('div', { class: 'heat-wrap' }, grid);
}
export const heatKey = () => el('div', { class: 'heat-key' }, el('span', {}, 'Loses more'),
  el('i', { class: 'ramp-div' }), el('span', {}, 'Wins more'), el('span', { class: 'sep' }), el('i', { class: 'few-swatch' }), el('span', {}, 'Under 5 games'));

// A small inline range for table cells.
export function rangeDot(r) {
  const h = honest(r); if (!h || h.low == null) return '–';
  return el('span', { class: 'rr-track inline', ...tipOn([`${rateText(r)} over ${h.n}`, h.rate != null ? `True rate likely ${pct(h.low)}–${pct(h.high)}` : `${h.unknown} without a result`]) },
    el('i', { class: 'half' }), el('i', { class: 'band', style: `left:${h.low * 100}%;width:${Math.max(0.6, (h.high - h.low) * 100)}%` }), el('i', { class: 'mid', style: `left:${h.mid * 100}%` }));
}

// A bar inside a table cell, for comparing a column at a glance.
export const cellBar = (value, top, text, cls = 'me') => el('span', { class: 'cellbar' }, el('i', { class: `f-${cls}`, style: `width:${value == null ? 0 : Math.max(2, value / (top || 1) * 100)}%` }), el('span', {}, text));
