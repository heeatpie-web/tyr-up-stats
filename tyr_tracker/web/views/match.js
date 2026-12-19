// One match: what happened, the replay map with playback, fights, damage and health over time.
import { el, get, show, num, clock, day, state, nav, pct, showTip, hideTip, table, picture, getCatalog, svg } from '../core.js';
import { card, segmented, tile, resultChip, note } from '../ui.js';
import { lineChart, legend, hbars, tableView } from '../charts.js';
import { loadImage, plot, drawRoutes, drawHeat, drawSquares, dot, cross, hitAt, gifWriter } from '../maps.js';

const timeTicks = end => Array.from({ length: Math.floor(end / 60) + 1 }, (_, i) => [i * 60, clock(i * 60)]);
const PREFS = 'tyr.viewer';
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS)) ?? {}; } catch { return {}; } };
const savePrefs = v => { try { localStorage.setItem(PREFS, JSON.stringify(v)); } catch { /* private mode */ } };
const GAP = 3;          // seconds between track samples that still count as driving, not a gap
const SPOT = '#facc15';  // the spotted colour: rings, eye, spotter lines
const SHOT_TAIL = 1.2;  // seconds a shell's line stays after it lands
const HIT_SHOW = 1.6;   // seconds a hit stays marked
const ZONE = { heal: ['#4ade80', 'Heal zone'], ammo: ['#fbbf24', 'Ammo zone'], ability: ['#a78bfa', 'Energy zone'] };
const KIND = { bubble: 'Repulsor bubble', smoke: 'Smoke screen', bush: 'Bush', mortar: 'Mortar', spot_pulse: 'Spotting pulse' };
const parseClock = s => { const m = /^\s*(\d+)(?::(\d{1,2}))?\s*$/.exec(s ?? ''); return m ? (m[2] == null ? +m[1] : +m[1] * 60 + +m[2]) : null; };
const lerp = (a, b, f) => a + (b - a) * f;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export default async function match(id) {
  const [m, catalog] = await Promise.all([get('/api/match', { id }), getCatalog().catch(() => null)]), r = m.review, me = m.players.find(p => p.me), you = r.me, C = state.colors;
  const tel = m.telemetry ?? {};
  const side = p => p.me ? 'me' : me && p.team === me.team ? 'ally' : 'enemy', byName = new Map(m.players.map(p => [p.name, p]));
  const teamSide = team => me ? (team === me.team ? 'ally' : 'enemy') : team === 0 ? 'ally' : 'enemy';
  const end = m.duration_s;
  const codeOf = name => catalog && Object.entries(catalog.tanks ?? {}).find(([, v]) => v.name === name)?.[0];
  const fell = new Map(); for (const d of m.deaths) if (!fell.has(d.victim)) fell.set(d.victim, d);

  // Everything the viewer draws, worked out once.
  const P = m.players.map(p => {
    const code = codeOf(p.tank), info = code ? catalog.tanks[code] : null, stats = info?.stats ?? {};
    const mains = new Set((catalog?.trees?.[code]?.nodes ?? []).filter(n => n.main).map(n => catalog.talents[`${code}.${n.talent}`]?.name).filter(Boolean));
    const keystone = p.keystone ?? (p.me && m.loadout?.keystone ? m.loadout.keystone.name : p.talents.find(t => mains.has(t)) ?? null);
    return { ...p, side: side(p), code, stats, ability: info?.ability ?? null, keystone, maxHp: Math.max(stats.MaxHealth ?? 0, ...p.health.map(q => q[1])) || null,
      died: fell.get(p.name)?.t ?? null, death: fell.get(p.name) ?? null,
      T: Float64Array.from(p.track, q => q[0]), X: Float64Array.from(p.track, q => q[1]), Y: Float64Array.from(p.track, q => q[2]),
      line: tel.timelines?.[p.name] ?? null };
  });
  const PB = new Map(P.map(p => [p.name, p]));
  const color = p => C[p.side];
  // Where a tank was at t: smooth between samples (Catmull-Rom), straight across short steps,
  // never across a gap. `age` is how old the newest sample is, for fading stale tanks.
  const pos = (p, t) => {
    const T = p.T, n = T.length; if (!n || t < T[0] - 0.5) return null;
    let lo = 0, hi = n - 1;
    if (t >= T[hi]) return t - T[hi] <= GAP ? { x: p.X[hi], y: p.Y[hi], age: t - T[hi] } : null;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= t) lo = mid; else hi = mid; }
    const i = lo, j = i + 1;
    if (T[j] - T[i] > GAP) return t - T[i] <= GAP ? { x: p.X[i], y: p.Y[i], age: t - T[i] } : null;
    const f = clamp((t - T[i]) / (T[j] - T[i]), 0, 1), a = i > 0 && T[i] - T[i - 1] <= GAP ? i - 1 : i, b = j + 1 < n && T[j + 1] - T[j] <= GAP ? j + 1 : j;
    const cr = (p0, p1, p2, p3) => 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f);
    return { x: cr(p.X[a], p.X[i], p.X[j], p.X[b]), y: cr(p.Y[a], p.Y[i], p.Y[j], p.Y[b]), age: 0 };
  };
  const hpAt = (p, t) => { let v = null; for (const [s, h] of p.health) { if (s > t) break; v = h; } return v; };
  const inWindow = (list, t) => list?.some(([a, b]) => a <= t && t <= b);
  // Spotting, estimated by the backend from the game's spotting bonus. The recorder has no timeline, so their own spotted state is unknown.
  const spotting = tel.spotting ?? null, spotList = spotting?.spots ?? [], reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nm = n => n === me?.name ? 'you' : n;
  const spotAt = (name, t) => spotList.find(s => s.target === name && s.t <= t && t <= (s.end ?? end));
  const spotWho = (p, t) => { const s = spotAt(p.name, t); return s ? { by: s.spotters ?? [], likely: s.likely ?? null, dist: s.dist_m ?? null } : null; };
  const spotText = (p, t) => { const w = spotWho(p, t); return !w ? null : w.by.length ? `Spotted by ${w.by.map(nm).join(', ')} (estimated)` : w.likely ? `Likely ${nm(w.likely)}${w.dist != null ? `, ${Math.round(w.dist)} m` : ''} (estimated)` : 'Spotted, spotter not identified'; };

  // Shells the replay followed; a hit gets a shell when one landed on the victim just then.
  const shots = (tel.shots ?? []).map(s => ({ ...s, shooter: s.by ? PB.get(s.by) : null }));
  const hits = r.hits.map(h => {
    const v = PB.get(h.victim), at = v && pos(v, h.t), near = at && shots.filter(s => s.shooter && s.shooter.team !== v.team && Math.abs(s.end - h.t) <= 0.6 && Math.hypot(s.x1 - at.x, s.y1 - at.y) <= 1500);
    const shot = near?.sort((a, b) => Math.abs(a.end - h.t) - Math.abs(b.end - h.t))[0] ?? null;
    return { ...h, shot, from: h.exact ? h.source : shot ? shot.by : h.source };
  });
  const abilities = (tel.abilities ?? []).map(a => ({ ...a, owner: a.player ? PB.get(a.player) : null }));
  const zoneUses = tel.zones ?? [];

  // ---------- The viewer ----------
  const saved = prefs();
  const view = { layer: 'replay', who: 'all', shots: saved.shots ?? true, abilities: saved.abilities ?? true, zones: saved.zones ?? true, spotting: saved.spotting ?? false, spotLines: saved.spotLines ?? true,
    labels: saved.labels ?? 'tank', speed: saved.speed ?? 2, focus: null };
  const remember = () => savePrefs({ shots: view.shots, abilities: view.abilities, zones: view.zones, spotting: view.spotting, spotLines: view.spotLines, labels: view.labels, speed: view.speed });
  const image = m.fit && await loadImage(m.fit.image);
  const canvas = el('canvas', { role: 'img', 'aria-label': 'The match on the map', tabindex: 0 }), time = el('span', { class: 'num clock' });
  const slider = el('input', { type: 'range', min: 0, max: end, step: 0.1, value: 0, 'aria-label': 'Match time' });
  const routes = P.map(p => p.track.map(q => [q[1], q[2]]));
  const allPoints = [...routes.flat(), ...m.deaths.filter(d => d.x != null).map(d => [d.x, d.y])];
  let V = null, spots = [], now = 0, raf = 0, lastFrame = 0, heatKey = null, collecting = false, pulse = 0, spottedNow = false;
  const mark = s => { if (collecting) spots.push(s); };
  const ctx = canvas.getContext('2d');

  // The map picture, squares and routes, drawn once per size.
  const makeView = (w, h, ratio) => {
    const base = el('canvas'), v = plot(base, allPoints, m.fit, image, { w, h, ratio });
    drawRoutes(v, routes); if (v.pictured) drawSquares(v, m.fit, Math.max(10, Math.min(13, w / 70)));
    return { ...v, base, ratio };
  };
  const rebuild = () => {
    const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    V = makeView(w, h, ratio); canvas.width = w * ratio; canvas.height = h * ratio; heatKey = null;
  };

  const font = (g, px, weight = 500) => { g.font = `${weight} ${px}px ${getComputedStyle(document.body).fontFamily}`; };
  const ring = (g, x, y, rad, stroke, width = 2, alpha = 1, dash) => { g.globalAlpha = alpha; g.lineWidth = width; g.strokeStyle = stroke; g.setLineDash(dash ?? []); g.beginPath(); g.arc(x, y, rad, 0, 7); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; };
  const line = (g, a, b, stroke, width, alpha, dash) => { g.globalAlpha = alpha; g.lineWidth = width; g.strokeStyle = stroke; g.setLineDash(dash ?? []); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; };

  function drawZones(g, v, t) {
    for (const z of tel.zone_sites ?? []) {
      const [x, y] = v.at(z.x, z.y), [c] = ZONE[z.kind] ?? ['#fff'];
      g.fillStyle = c; g.globalAlpha = .9; g.beginPath();
      if (z.kind === 'heal') { g.rect(x - 2, y - 7, 4, 14); g.rect(x - 7, y - 2, 14, 4); }
      else if (z.kind === 'ammo') g.rect(x - 5.5, y - 5.5, 11, 11);
      else { g.moveTo(x, y - 7); g.lineTo(x + 7, y); g.lineTo(x, y + 7); g.lineTo(x - 7, y); g.closePath(); }
      g.fill(); g.lineWidth = 1.5; g.strokeStyle = C.ground; g.stroke(); g.globalAlpha = 1;
      for (const u of zoneUses) if (u.kind === z.kind && u.x === z.x && u.y === z.y && u.t <= t && t - u.t < 4) ring(g, x, y, 9 + (t - u.t) * 6, c, 2, 1 - (t - u.t) / 4);
    }
  }
  function drawAbilities(g, v, t) {
    for (const a of abilities) {
      if (a.t > t) continue;
      const [x, y] = v.at(a.x, a.y), c = a.owner ? color(a.owner) : C.soft, age = t - a.t;
      if (a.kind === 'bubble' && a.end != null && t <= a.end) {
        const grow = Math.min(1, age / 1.2), r0 = 10 + 12 * grow;
        g.globalAlpha = .18; g.fillStyle = c; g.beginPath(); g.arc(x, y, r0, 0, 7); g.fill(); g.globalAlpha = 1;
        ring(g, x, y, r0, c, 2, .9); ring(g, x, y, r0 * (0.55 + 0.45 * ((age * 0.8) % 1)), c, 1, .5);
        mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'smoke' && t <= (a.end ?? end)) {
        const left = (a.end ?? end) - t, fade = left < 3 ? Math.max(.25, left / 3) : 1, puff = Math.min(1, age / 1.5);
        g.fillStyle = '#d4dce6';
        for (const [dx, dy, rr] of [[-20, 3, 15], [-7, -6, 18], [9, 2, 17], [22, -3, 14], [0, 10, 14], [-14, 12, 11], [15, 12, 11]]) { g.globalAlpha = .34 * fade; g.beginPath(); g.arc(x + dx * puff, y + dy * puff, rr * (0.5 + 0.5 * puff), 0, 7); g.fill(); }
        g.globalAlpha = 1; ring(g, x, y, 4, c, 2, .9 * fade); mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'bush') {
        g.globalAlpha = age < 20 ? .9 : .35; g.fillStyle = '#65a30d'; g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fill(); g.globalAlpha = 1;
        if (age < 1.5) ring(g, x, y, 4 + age * 8, '#a3e635', 1.5, 1 - age / 1.5);
        mark({ px: x, py: y, ability: a });
      } else if ((a.kind === 'spot_pulse' && t <= (a.end ?? a.t + 3)) || (a.kind === 'mortar' && age < 3)) {
        const span = a.kind === 'mortar' ? 3 : (a.end ?? a.t + 3) - a.t, c2 = a.kind === 'mortar' ? '#fb923c' : '#22d3ee';
        ring(g, x, y, 5 + 18 * ((age % 1.5) / 1.5), c2, 2, .9 - .6 * (age / span)); dot(g, x, y, 3, c2); mark({ px: x, py: y, ability: a });
      }
    }
  }
  function drawShots(g, v, t) {
    for (const s of shots) {
      if (s.t > t || t > s.end + SHOT_TAIL) continue;
      const c = s.shooter ? color(s.shooter) : C.soft, start = v.at(s.x0, s.y0), stop = v.at(s.x1, s.y1);
      const f = s.end > s.t ? clamp((t - s.t) / (s.end - s.t), 0, 1) : 1, head = [lerp(start[0], stop[0], f), lerp(start[1], stop[1], f)];
      const fade = t > s.end ? 1 - (t - s.end) / SHOT_TAIL : 1;
      const gun = s.shooter && pos(s.shooter, s.t);
      if (gun) line(g, v.at(gun.x, gun.y), start, c, 1.5, .55 * fade, s.exact ? null : [4, 4]);
      line(g, start, head, c, 2, .95 * fade);
      dot(g, head[0], head[1], 2.6, '#fff');
      if (f >= 1) ring(g, stop[0], stop[1], 4 + 8 * (1 - fade), c, 1.5, fade);
    }
    // A reload starting is a shell fired, even one the replay didn't follow.
    for (const p of P) for (const at of p.line?.reloads ?? []) {
      if (at > t || t - at > .5) continue;
      const here = pos(p, at); if (here) { const [x, y] = v.at(here.x, here.y); ring(g, x, y, 9 + (t - at) * 14, color(p), 1.5, 1 - (t - at) / .5); }
    }
    for (const h of hits) {
      if (h.t > t || t - h.t > HIT_SHOW) continue;
      const vic = PB.get(h.victim), at = vic && (pos(vic, h.t) ?? (h.x != null ? { x: h.x, y: h.y } : null)); if (!at) continue;
      const [x, y] = v.at(at.x, at.y), fade = 1 - (t - h.t) / HIT_SHOW;
      ring(g, x, y, 8 + (t - h.t) * 10, '#f87171', 2.5, fade);
      const src = h.from && PB.get(h.from), there = src && !h.shot && pos(src, h.t);
      if (there) line(g, v.at(there.x, there.y), [x, y], color(src), h.exact ? 2 : 1.2, .75 * fade, h.exact ? null : [3, 5]);
    }
  }
  function drawSpotting(g, v, t) {
    for (const p of P) {
      if (p.died != null && t >= p.died) continue;
      const here = pos(p, t); if (!here) continue;
      const [x, y] = v.at(here.x, here.y), c = color(p);
      if (p.stats.DetectionRadius) { const rr = p.stats.DetectionRadius * 100 * v.k; g.globalAlpha = .07; g.fillStyle = c; g.beginPath(); g.arc(x, y, rr, 0, 7); g.fill(); ring(g, x, y, rr, c, 1, .55); }
      if (p.stats.VisionRadius && (p.name === view.focus || (!view.focus && p.me))) ring(g, x, y, p.stats.VisionRadius * 100 * v.k, c, 1, .45, [6, 6]);
    }
  }
  // An eye on a dark badge: this tank is spotted.
  function eye(g, x, y, s) {
    g.fillStyle = 'rgba(0,0,0,.8)'; g.beginPath(); g.arc(x, y, s + 3, 0, 7); g.fill(); ring(g, x, y, s + 3, SPOT, 1.5);
    g.fillStyle = SPOT; g.beginPath(); g.moveTo(x - s, y); g.quadraticCurveTo(x, y - s * 1.15, x + s, y); g.quadraticCurveTo(x, y + s * 1.15, x - s, y); g.fill();
    g.fillStyle = '#111'; g.beginPath(); g.arc(x, y, s * .4, 0, 7); g.fill();
  }
  // Lines from whoever the game credited with the spot (solid), or the nearest enemy in vision range (dashed, likely), to the spotted tank.
  function drawSpotters(g, v, t) {
    const shown = P.filter(p => (p.died == null || t < p.died) && spotWho(p, t) && pos(p, t)), few = shown.length <= 3;
    font(g, Math.max(9.5, Math.min(11.5, v.w / 85)), 600);
    for (const p of shown) {
      const w = spotWho(p, t), here = pos(p, t), to = v.at(here.x, here.y), guess = !w.by.length;
      for (const n of guess ? (w.likely ? [w.likely] : []) : w.by) {
        const s = PB.get(n), at = s && (s.died == null || t < s.died) && pos(s, t); if (!at) continue;
        const from = v.at(at.x, at.y);
        line(g, from, to, SPOT, guess ? 1.6 : 2.2, guess ? .8 : .95, guess ? [6, 5] : null); dot(g, from[0], from[1], 2.8, SPOT);
      }
      const text = (few || p.name === view.focus) && spotText(p, t);
      if (text) { const x = to[0] + 10, y = to[1] + 24; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeText(text, x, y); g.fillStyle = SPOT; g.fillText(text, x, y); }
    }
  }
  function drawTanks(g, v, t, hover) {
    const labelFont = Math.max(10, Math.min(12.5, v.w / 75));
    for (const p of P) {
      const c = color(p);
      if (p.died != null && t >= p.died) { if (p.death?.x != null) { cross(g, ...v.at(p.death.x, p.death.y), p.me ? 7 : 5, c); } continue; }
      const here = pos(p, t); if (!here) continue;
      const [x, y] = v.at(here.x, here.y), size = p.me ? 7.5 : 6;
      g.globalAlpha = here.age > 1.5 ? .45 : 1;
      const seen = inWindow(p.line?.spotted, t);
      if (seen) {
        spottedNow = true; const ph = reduced() ? .35 : (performance.now() / 900) % 1;
        g.globalAlpha = .2; g.fillStyle = SPOT; g.beginPath(); g.arc(x, y, size + 7, 0, 7); g.fill(); g.globalAlpha = 1;
        ring(g, x, y, size + 6, SPOT, 3, .95); ring(g, x, y, size + 8 + ph * 10, SPOT, 2.5, 1 - ph * .85);
      }
      for (const at of p.line?.abilities ?? []) if (at <= t && t - at < 2) ring(g, x, y, size + 6 + (t - at) * 10, '#e9d5ff', 2, 1 - (t - at) / 2);
      if (p.name === view.focus) ring(g, x, y, size + 8, C.ink, 2, .9);
      dot(g, x, y, size, c);
      if (seen) eye(g, x, y - size - 12, 5.5);
      const hp = hpAt(p, t);
      if (hp != null && p.maxHp) { const f = clamp(hp / p.maxHp, 0, 1); g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(x - 11, y + size + 3, 22, 3.5); g.fillStyle = f > .5 ? '#4ade80' : f > .25 ? '#fbbf24' : '#f87171'; g.fillRect(x - 11, y + size + 3, 22 * f, 3.5); }
      if (view.labels !== 'none') {
        font(g, labelFont); const text = view.labels === 'player' ? p.name : p.tank;
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.6)'; g.strokeText(text, x + size + 4, y + 4); g.fillStyle = v.pictured ? '#fff' : C.ink; g.fillText(text, x + size + 4, y + 4);
      }
      g.globalAlpha = 1;
      mark({ px: x, py: y, tank: p });
    }
  }
  const chosenHit = h => view.who === 'all' || (view.who === 'me' ? h.victim === me?.name : teamSide(h.team) === view.who && h.victim !== me?.name || (view.who === 'ally' && h.victim === me?.name));
  function drawStatic(g, v, t) {  // the summary layers
    if (view.layer === 'damage') {
      const shown = hits.filter(h => h.t <= t && h.x != null && chosenHit(h));
      drawHeat({ ...v, g }, shown.map(h => [h.x, h.y, h.amount]), 1600);
      for (const h of shown) {
        const [x, y] = v.at(h.x, h.y), c = h.victim === me?.name ? C.me : C[teamSide(h.team)], src = h.from && PB.get(h.from);
        const from = h.shot ? (h.shot.shooter && pos(h.shot.shooter, h.shot.t)) : src && pos(src, h.t);
        if (view.shots && from) line(g, v.at(from.x, from.y), [x, y], c, h.exact ? 2 : 1, h.exact ? .9 : .35);
        dot(g, x, y, Math.min(9, 3 + Math.sqrt(h.amount) / 5), c); mark({ px: x, py: y, h });
      }
      for (const d of m.deaths) if (d.t <= t && d.x != null) cross(g, ...v.at(d.x, d.y), 7, '#fff');
    } else if (view.layer === 'contact') {
      drawHeat({ ...v, g }, r.contacts.filter(c => c[0] <= t).map(c => [c[1], c[2], 1]), 1800);
    } else if (view.layer === 'fights') {
      for (const f of r.fights.filter(f => f.start <= t)) {
        const [x, y] = v.at(f.x, f.y), c = f.killed > f.lost ? C.ally : f.lost > f.killed ? C.enemy : C.soft;
        g.beginPath(); g.arc(x, y, 10 + Math.sqrt(f.taken + f.dealt) / 6, 0, 7); g.fillStyle = c; g.globalAlpha = .28; g.fill(); g.globalAlpha = 1;
        g.lineWidth = 2; g.strokeStyle = c; g.stroke(); mark({ px: x, py: y, f });
      }
    }
  }
  // One frame on any canvas: the page's, or an export's.
  function drawFrame(g, v, t, { hover = false, stamp = false } = {}) {
    collecting = hover; spottedNow = false;
    g.setTransform(v.ratio, 0, 0, v.ratio, 0, 0); g.clearRect(0, 0, v.w, v.h); g.drawImage(v.base, 0, 0, v.w, v.h);
    if (view.layer === 'replay') {
      if (view.zones) drawZones(g, v, t);
      if (view.spotting) drawSpotting(g, v, t);
      if (view.spotLines) drawSpotters(g, v, t);
      if (view.abilities) drawAbilities(g, v, t);
      if (view.shots) drawShots(g, v, t);
      drawTanks(g, v, t, hover);
    } else drawStatic(g, v, t);
    if (stamp) { font(g, Math.max(12, v.w / 55), 600); g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(8, 8, Math.max(120, v.w / 6), Math.max(24, v.w / 34)); g.fillStyle = '#fff'; g.fillText(`${clock(t)}  ${m.map ?? ''}`, 16, 8 + Math.max(17, v.w / 48)); }
  }
  const render = () => {
    if (!V) rebuild(); if (!V) return;
    const t = now;
    time.textContent = `${clock(t)} / ${clock(end)}`; slider.value = t; updateSide(t);
    if (view.layer !== 'replay') { const key = `${view.layer}|${view.who}|${view.shots}|${Math.floor(t)}|${V.w}`; if (key === heatKey) return; heatKey = key; }
    spots = []; drawFrame(ctx, V, t, { hover: true }); collecting = false;
    // Keep the spotted rings pulsing while paused.
    if (spottedNow && !raf && !pulse && !reduced() && canvas.isConnected) pulse = setTimeout(() => { pulse = 0; render(); }, 70);
  };
  const seek = t => { now = clamp(t, 0, end); render(); };

  // Hover: a tank's player, tank, health and build; a hit; a fight; an ability.
  const tankText = (p, t) => {
    const hp = hpAt(p, t), lines = [`${p.me ? 'You' : p.name} · ${p.tank}${p.side === 'enemy' ? ' (enemy)' : ''}`];
    lines.push(p.died != null && t >= p.died ? `Destroyed at ${clock(p.died)}` : `Health ${num(hp)}${p.maxHp ? ` of ${num(p.maxHp)}` : ''}`);
    lines.push(`Kills ${num(p.kills)} · dealt ${num(p.damage)} · taken ${num(p.damage_taken)} · blocked ${num(p.blocked)}`);
    if (p.keystone) lines.push(`Keystone: ${p.keystone}`);
    if (p.shells?.length) lines.push(`Shells: ${p.shells.join(', ')}`);
    if (p.components?.length) lines.push(`Components: ${p.components.join(', ')}`);
    if (p.ability) lines.push(`Ability: ${p.ability}${p.line ? `, used ${p.line.abilities.length}×` : ''}`);
    if (p.line) lines.push(inWindow(p.line.spotted, t) ? 'Spotted by the other team right now' : `Spotted ${p.line.spotted.length}× this match`);
    else if (p.me && tel.timelines) lines.push('Your own spotted state isn\'t in the replay');
    const sw = spotText(p, t); if (sw) lines.push(sw);
    const sx = spotting?.players?.[p.name]; if (sx?.spots != null) lines.push(`Spotting: assist ${num(p.assist)} · enemies spotted ${num(sx.spots)} (est.)`);
    if (p.stats.DetectionRadius) lines.push(`GameData: detection ${p.stats.DetectionRadius}, vision ${p.stats.VisionRadius}, ${p.stats.ShellDamage ?? '?'} per shell`);
    return lines;
  };
  const fightText = f => [`${clock(f.start)} to ${clock(f.end)}${f.square ? ` in ${f.square}` : ''}`, `Your team lost ${f.lost} and killed ${f.killed}`, `Damage taken ${num(f.taken)}, dealt ${num(f.dealt)}`];
  const abilityText = a => [`${KIND[a.kind] ?? a.kind} at ${clock(a.t)}`, a.owner ? `${a.likely ? 'Likely ' : ''}${a.owner.me ? 'yours' : `${a.owner.name} (${a.owner.tank})`}` : 'Whose isn\'t in the replay',
    a.end != null ? `Lasted until ${clock(a.end)}` : a.kind === 'bush' ? 'The replay doesn\'t say when it went' : 'End not in the replay',
    a.kind === 'bubble' || a.kind === 'smoke' ? 'Its size isn\'t in the replay: the marker shows where, not how far it reached' : null].filter(Boolean);
  canvas.addEventListener('mousemove', e => {
    const hit = hitAt(canvas, spots, e, 12);
    canvas.style.cursor = hit?.tank ? 'pointer' : '';
    if (!hit) return hideTip();
    if (hit.tank) return showTip(e, tankText(hit.tank, now));
    if (hit.ability) return showTip(e, abilityText(hit.ability));
    if (hit.f) return showTip(e, fightText(hit.f));
    const h = hit.h, victim = byName.get(h.victim), src = h.from;
    showTip(e, [`${h.victim === me?.name ? 'You' : h.victim} (${victim?.tank ?? '?'}) lost ${num(h.amount)} health`, `At ${clock(h.t)}${h.square ? ` in ${h.square}` : ''}`,
      src ? `${h.exact ? 'Killed by' : h.shot ? 'A traced shell from' : 'Likely from'} ${src === me?.name ? 'you' : src} (${PB.get(src)?.tank ?? '?'})${h.range && !h.shot ? `, ${Math.round(h.range / 100)} m away` : ''}` : 'No enemy in sight was close enough to name a source']);
  });
  canvas.addEventListener('mouseleave', hideTip);
  canvas.addEventListener('click', e => { const hit = hitAt(canvas, spots, e, 12); view.focus = hit?.tank && hit.tank.name !== view.focus ? hit.tank.name : null; heatKey = null; render(); });

  // Playback, smooth: requestAnimationFrame moves the clock by real time times the speed.
  const play = el('button', { class: 'act main play', type: 'button', 'aria-pressed': 'false' }, 'Play');
  const stop = () => { cancelAnimationFrame(raf); raf = 0; play.textContent = 'Play'; play.setAttribute('aria-pressed', 'false'); };
  const tick = stamp => {
    const dt = Math.min(0.1, (stamp - lastFrame) / 1000); lastFrame = stamp;
    now = Math.min(end, now + dt * view.speed); render();
    if (now >= end) stop(); else raf = requestAnimationFrame(tick);
  };
  play.addEventListener('click', () => {
    if (raf) return stop(); if (now >= end) now = 0;
    play.textContent = 'Pause'; play.setAttribute('aria-pressed', 'true'); lastFrame = performance.now(); raf = requestAnimationFrame(tick);
  });
  slider.addEventListener('input', () => seek(+slider.value));
  canvas.addEventListener('keydown', e => { if (e.key === ' ') { e.preventDefault(); play.click(); } else if (e.key === 'ArrowRight') seek(now + 5); else if (e.key === 'ArrowLeft') seek(now - 5); });
  let exporting = null;
  nav.cleanup = () => { stop(); clearTimeout(pulse); pulse = 0; exporting?.cancel(); };

  const set = key => value => { view[key] = value; remember(); heatKey = null; if (key === 'layer') { if (value !== 'replay' && now === 0) now = end; redrawControls(); } render(); };
  const check = (key, text, title) => el('label', { class: 'check', title }, el('input', { type: 'checkbox', checked: view[key], onchange: e => { view[key] = e.target.checked; remember(); heatKey = null; render(); keys.replaceChildren(keyFor()); } }), text);
  const layers = [['replay', 'Tanks'], ['damage', 'Damage taken'], ['contact', 'Where teams met'], ['fights', 'Fights']];
  const whose = [['all', 'Everyone'], ['me', 'You'], ['ally', 'Your team'], ['enemy', 'Enemies']];
  const hot = n => { n.classList.add('mv-hot'); return n; };
  const controls = el('div', { class: 'mv-controls' }), keys = el('div', { class: 'mv-keys' });
  const swatch = (c, text, shape = 'dot') => el('span', {}, el('i', { class: `mv-sw ${shape}`, style: `--c:${c}` }), text);
  const keyFor = () => view.layer === 'replay' ? el('div', { class: 'legend mv-legend' },
    swatch(C.me, 'You'), swatch(C.ally, 'Your team'), swatch(C.enemy, 'Enemy'),
    view.shots ? swatch('#fff', 'Shell in flight (dashed: gun traced back, likely)', 'line') : null, view.shots ? swatch('#f87171', 'Hit taken', 'ring') : null,
    view.abilities ? swatch('#cbd5e1', 'Smoke screen') : null, view.abilities ? swatch(C.soft, 'Repulsor bubble', 'ring') : null, view.abilities ? swatch('#e9d5ff', 'Ability used', 'ring') : null,
    view.zones ? Object.values(ZONE).map(([c, text]) => swatch(c, text, 'sq')) : null, swatch(SPOT, 'Spotted (pulsing ring and eye)', 'ring pulse'),
    view.spotLines && spotting ? swatch(SPOT, 'Spotter line (dashed: likely, estimated)', 'line') : null,
    view.spotting ? swatch(C.soft, 'Spotting radius (detection; dashed: vision)', 'ring') : null)
    : view.layer === 'damage' ? el('p', { class: 'summary' }, 'Each dot is a loss of health where the tank was; bigger dots are bigger hits. Lines run to a traced shell\'s gun when one landed there, else to the nearest enemy in range, the likely source. Solid lines are killing blows, which the replay names exactly. White crosses are deaths.')
      : view.layer === 'contact' ? el('p', { class: 'summary' }, 'Bright areas are where tanks of both teams were within 150 m of each other. Only enemies the game showed you count.')
        : el('p', { class: 'summary' }, 'Each circle is a fight: your team\'s colour when it killed more, the enemy\'s when it lost more. Bigger circles saw more damage.');
  const redrawControls = () => {
    controls.replaceChildren(...[segmented('Show', layers, view.layer, set('layer'), { small: true }),
      view.layer === 'damage' ? segmented('Whose damage', whose, view.who, set('who'), { small: true }) : null,
      view.layer === 'replay' ? el('div', { class: 'mv-checks' }, check('shots', 'Shots & hits'), check('abilities', 'Abilities'), check('zones', 'Zones'),
        spotting ? hot(check('spotLines', 'Spotter lines', 'A line from whoever spotted each spotted tank (estimated from the spotting bonus); dashed means the nearest enemy in vision range, a likely spotter')) : null,
        hot(check('spotting', 'Spotting radius', 'Circles on the map: detection range around every tank, and vision range (dashed) around you or the tank you click (GameData)')),
        segmented('Labels', [['tank', 'Tank'], ['player', 'Name'], ['none', 'None']], view.labels, set('labels'), { small: true })) : view.layer === 'damage' ? check('shots', 'Lines to the source') : null].filter(Boolean));
    keys.replaceChildren(keyFor());
  };
  const speedBox = el('span', { class: 'mv-speed' });
  const speedPick = v => { view.speed = v; remember(); speedBox.replaceChildren(segmented('Playback speed', [1, 2, 4, 8, 16].map(s => [s, `${s}×`]), view.speed, speedPick, { small: true })); };
  speedPick(view.speed);

  // ---------- Side bars: every tank's health now and when it took damage, and from whom ----------
  const eyeIcon = () => svg('svg', { viewBox: '0 0 24 24', class: 'mv-eye-ico', 'aria-hidden': 'true' }, svg('path', { d: 'M1.5 12S5.5 4.5 12 4.5 22.5 12 22.5 12 18.5 19.5 12 19.5 1.5 12 1.5 12z' }), svg('circle', { cx: 12, cy: 12, r: 3.6 }));
  const rowsFor = list => list.map(p => {
    const bar = el('i'), hpText = el('small', { class: 'num' }), cursor = el('b', { class: 'mv-cursor' }), strip = el('canvas', { class: 'mv-strip', 'aria-hidden': 'true' });
    const eyeBadge = el('span', { class: 'mv-eye', hidden: true, title: 'Spotted by the other team right now' }, eyeIcon()), spotBy = el('small', { class: 'mv-spotby' });
    const name = el('span', { class: 'mv-name' }); name.textContent = p.me ? 'You' : p.name;
    const row = el('div', { class: `mv-row ${p.side}`, tabindex: 0, role: 'button', title: `${p.name} · ${p.tank}`,
      onclick: () => { view.focus = view.focus === p.name ? null : p.name; heatKey = null; sideKey = -1; render(); },
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
    el('div', { class: 'mv-who' }, el('i', { class: 'mv-sw dot', style: `--c:${color(p)}` }), name, el('small', {}, p.tank), eyeBadge, hpText), spotBy,
    el('div', { class: 'mv-hp' }, bar), el('div', { class: 'mv-track' }, strip, cursor));
    strip.addEventListener('mousemove', e => {
      const box = strip.getBoundingClientRect(), t = (e.clientX - box.left) / box.width * end;
      const near = hits.filter(h => h.victim === p.name && Math.abs(h.t - t) < end / 80);
      if (!near.length) return hideTip();
      showTip(e, [`${p.me ? 'You' : p.name} took ${num(near.reduce((a, h) => a + h.amount, 0))} around ${clock(t)}`, ...near.map(h => `${clock(h.t)}: −${num(h.amount)} ${h.from ? `${h.exact ? 'killed by' : h.shot ? 'traced shell from' : 'likely from'} ${h.from === me?.name ? 'you' : `${h.from} (${PB.get(h.from)?.tank ?? '?'})`}` : 'source not seen'}`)]);
    });
    strip.addEventListener('mouseleave', hideTip);
    strip.addEventListener('click', e => { e.stopPropagation(); const box = strip.getBoundingClientRect(); seek((e.clientX - box.left) / box.width * end); });
    return { p, row, bar, hpText, cursor, strip, eye: eyeBadge, spotBy };
  });
  const sideRows = [...rowsFor(P.filter(p => p.side !== 'enemy')), ...rowsFor(P.filter(p => p.side === 'enemy'))];
  const feed = el('ol', { class: 'mv-feed' });
  const drawStrips = () => {
    for (const s of sideRows) {
      const w = s.strip.clientWidth, h = s.strip.clientHeight, ratio = devicePixelRatio || 1; if (!w) continue;
      s.strip.width = w * ratio; s.strip.height = h * ratio; const g = s.strip.getContext('2d'); g.scale(ratio, ratio);
      g.fillStyle = 'rgba(127,127,127,.12)'; g.fillRect(0, 0, w, h);
      if (s.p.died != null) { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(s.p.died / end * w, 0, w, h); }
      const top = Math.max(1, ...hits.map(x => x.amount));
      for (const hh of hits) if (hh.victim === s.p.name) {
        const src = hh.from && PB.get(hh.from); g.fillStyle = src ? color(src) : C.soft;
        const bh = Math.max(3, h * Math.sqrt(hh.amount / top)); g.fillRect(hh.t / end * w - 1, h - bh, 2.5, bh);
      }
    }
  };
  // Enemies spotted by each team over time, a step chart under the map. Estimated from the spotting bonus.
  const ts = spotting?.team_spotted ?? {}, tsKeys = Object.keys(ts);
  const teamTag = team => `Team ${team === 0 ? 'A' : 'B'}${me && team === me.team ? ' (yours)' : ''}`;
  const teamCount = (k, t) => ts[k].findLast(q => q[0] <= t)?.[1] ?? 0;
  const spotStrip = el('canvas', { class: 'mv-spotstrip', role: 'img', 'aria-label': 'Enemies spotted by each team over the match, 0 to 8' }), spotCursor = el('b', { class: 'mv-cursor' });
  const drawSpotStrip = () => {
    const w = spotStrip.clientWidth, h = spotStrip.clientHeight, ratio = devicePixelRatio || 1; if (!tsKeys.length || !w || !end) return;
    spotStrip.width = w * ratio; spotStrip.height = h * ratio; const g = spotStrip.getContext('2d'); g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const Y = n => h - 3 - clamp(n, 0, 8) / 8 * (h - 8), X = t => t / end * w;
    g.fillStyle = 'rgba(127,127,127,.12)'; g.fillRect(0, 0, w, h);
    for (const n of [2, 4, 6, 8]) line(g, [0, Y(n)], [w, Y(n)], C.soft, 1, n % 4 ? .12 : .35, [3, 4]);
    for (const k of tsKeys) {
      const c = C[teamSide(+k)]; let prev = 0;
      g.beginPath(); g.moveTo(0, Y(0));
      for (const [t, n] of ts[k]) { g.lineTo(X(t), Y(prev)); g.lineTo(X(t), Y(n)); prev = n; }
      g.lineTo(w, Y(prev)); g.lineWidth = 2.2; g.strokeStyle = c; g.globalAlpha = .95; g.stroke();
      g.lineTo(w, h); g.lineTo(0, h); g.closePath(); g.globalAlpha = .14; g.fillStyle = c; g.fill(); g.globalAlpha = 1;
    }
    font(g, 9.5, 600); g.fillStyle = C.soft; g.fillText('8', 3, Y(8) + 10); g.fillText('4', 3, Y(4) - 2);
  };
  const stripTime = e => { const box = spotStrip.getBoundingClientRect(); return clamp((e.clientX - box.left) / box.width * end, 0, end); };
  spotStrip.addEventListener('mousemove', e => { const t = stripTime(e); showTip(e, [`Enemies spotted at ${clock(t)} (estimated)`, ...tsKeys.map(k => `${teamTag(+k)}: ${teamCount(k, t)}`), 'Click to jump here']); });
  spotStrip.addEventListener('mouseleave', hideTip);
  spotStrip.addEventListener('click', e => seek(stripTime(e)));
  const spotBox = tsKeys.length ? el('div', { class: 'mv-spotbox' },
    el('div', { class: 'mv-spothead' }, el('b', {}, 'Enemies spotted by team A / B'), tsKeys.map(k => swatch(C[teamSide(+k)], teamTag(+k), 'line'))),
    el('div', { class: 'mv-spottrack' }, spotStrip, spotCursor),
    note('Height is how many enemy tanks that team had spotted at once (0 to 8), estimated from the spotting bonus the game awarded. Click to jump there. The recorder\'s own spotted state is not in the replay, so the recorder is left out of the other team\'s count.')) : null;
  let sideKey = -1;
  function updateSide(t) {
    const key = Math.round(t * 4); if (key === sideKey) return; sideKey = key;
    for (const s of sideRows) {
      const dead = s.p.died != null && t >= s.p.died, hp = dead ? 0 : hpAt(s.p, t), f = s.p.maxHp && hp != null ? clamp(hp / s.p.maxHp, 0, 1) : 0;
      s.bar.style.width = `${f * 100}%`; s.bar.className = f > .5 ? 'ok' : f > .25 ? 'mid' : 'low';
      s.hpText.textContent = dead ? 'destroyed' : hp == null ? '–' : num(hp); s.row.classList.toggle('dead', dead); s.row.classList.toggle('focus', view.focus === s.p.name);
      s.cursor.style.left = `${t / end * 100}%`;
      const seen = !dead && !!inWindow(s.p.line?.spotted, t); s.eye.hidden = !seen; s.row.classList.toggle('spotted', seen);
      s.spotBy.textContent = dead ? '' : spotText(s.p, t) ?? (seen ? 'Spotted by the other team' : '');
    }
    spotCursor.style.left = `${t / end * 100}%`;
    const recent = [];
    for (const h of hits) if (h.t <= t && t - h.t <= 12) recent.push([h.t, `${h.victim === me?.name ? 'You' : h.victim} −${num(h.amount)}`, h.from ? `${h.exact ? 'killed by' : h.shot ? 'shell from' : 'likely'} ${h.from === me?.name ? 'you' : PB.get(h.from)?.tank ?? '?'}` : 'unseen', PB.get(h.victim)]);
    for (const a of abilities) if (a.t <= t && t - a.t <= 12 && a.kind !== 'bush') recent.push([a.t, `${KIND[a.kind]}`, a.owner ? `${a.likely ? 'likely ' : ''}${a.owner.me ? 'you' : a.owner.tank}` : '', a.owner]);
    for (const d of m.deaths) if (d.t <= t && t - d.t <= 12) recent.push([d.t, `${d.victim === me?.name ? 'You' : PB.get(d.victim)?.tank ?? d.victim} destroyed`, d.killer ? `by ${d.killer === me?.name ? 'you' : PB.get(d.killer)?.tank ?? '?'}` : '', PB.get(d.victim)]);
    recent.sort((a, b) => b[0] - a[0]);
    feed.replaceChildren(...recent.slice(0, 7).map(([at, what, why, who]) => { const li = el('li', {}, el('span', { class: 'num' }, clock(at)), el('i', { class: 'mv-sw dot', style: `--c:${who ? color(who) : C.soft}` })); const b = el('b'); b.textContent = what; li.append(b, el('small', {}, why)); return li; }),
      ...(recent.length ? [] : [el('li', { class: 'none' }, 'Nothing in the last 12 s')]));
  }
  const sidebar = el('aside', { class: 'mv-side', 'aria-label': 'Tanks: health and damage taken' },
    el('div', { class: 'eyebrow' }, 'Your team'), sideRows.filter(s => s.p.side !== 'enemy').map(s => s.row),
    el('div', { class: 'eyebrow' }, 'Enemy team'), sideRows.filter(s => s.p.side === 'enemy').map(s => s.row),
    el('div', { class: 'eyebrow' }, 'Last 12 seconds'), feed);

  // ---------- Export a clip: WebM through MediaRecorder, or a small GIF ----------
  const exportBox = exportPanel({ end, map: m.map, getNow: () => now, size: () => V && [V.w, V.h], start: job => { exporting = job; }, done: () => { exporting = null; },
    frame: (w, h, ratio) => { const v = makeView(w, h, ratio), off = el('canvas', { width: Math.round(w * ratio), height: Math.round(h * ratio) }); return { off, draw: t => drawFrame(off.getContext('2d'), v, t, { stamp: true }) }; } });

  const won = m.result === 'win' ? true : m.result === 'loss' ? false : 'result' in m ? null : me && m.winning_team != null ? me.team === m.winning_team : null;
  const myDeath = me ? fell.get(me.name) : null, stopped = m.status === 'no_scoreboard';
  const leftLine = stopped && myDeath ? `You left at ${clock(end)} after being destroyed at ${clock(myDeath.t)}; the replay stops when you leave, so the rest of the match${won == null ? ' and its result are' : ' is'} missing.`
    : stopped ? `The replay stops at ${clock(end)}, before the end-of-match scoreboard, so the rest of the match${won == null ? ' and its result are' : ' is'} missing.` : null;
  const resultSource = m.result_note?.startsWith('Result from your XP') ? '' : stopped && won != null ? ' The result comes from Tyr\'s Battles page or log, not the replay.' : '';
  const est = r.thirds_scaled ?? m.breakdown?.thirds_scaled ? '' : '≈';
  const hitsOnMe = hits.filter(h => h.victim === me?.name);

  const series = r.damage_over_time, mine = me?.team ?? 0;
  const times = [...new Set([0, ...[0, 1].flatMap(t => (series[t] ?? []).map(q => q[0]))])].sort((a, b) => a - b);
  const valueAt = (team, t) => (series[team] ?? []).findLast(q => q[0] <= t)?.[1] ?? 0;
  const dmgRows = times.map(t => ({ t, ours: valueAt(mine, t), theirs: valueAt(1 - mine, t) }));
  const damageChart = (series[0]?.length || series[1]?.length) && end ? lineChart({ rows: dmgRows, x: r => r.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.ours, cls: 'ally', step: true, end }, { get: x => x.theirs, cls: 'enemy', step: true, end }], y: { min: 0 }, height: 150,
    tip: x => [clock(x.t), `Your team has taken ${num(x.ours)}`, `The enemy has taken ${num(x.theirs)}`], label: 'Damage each team took, added up over the match' }) : null;
  const hp = me?.health ?? [], last = hp.at(-1), died = last && last[1] <= 0 ? last[0] : end;
  const healthChart = hp.length ? lineChart({ rows: hp.map(([t, v]) => ({ t, v })), x: x => x.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.v, cls: 'me', step: true, end: died, area: true }], y: { min: 0 }, height: 140, tip: x => [clock(x.t), `${num(x.v)} health`], label: `Your health, from ${hp[0][1]} to ${last[1]}` }) : null;

  const players = (title, keep) => card({ eyebrow: 'Scoreboard', title }, table([{ head: 'Player', cell: p => p.name }, { head: 'Tank', cell: p => p.tank },
    ...['kills', 'damage', 'blocked', 'assist'].map(k => ({ head: k[0].toUpperCase() + k.slice(1), num: true, cell: p => num(p[k]) })),
    { head: 'Components', cell: p => p.components.join(', ') || '–' }], m.players.filter(keep), { mark: p => p.me, dense: true }));

  const head = el('section', { class: 'card match-head mv-head' },
    el('div', { class: 'mh-title' }, el('div', { class: 'eyebrow' }, `${day(m.started_at)} · ${clock(end)} long${m.mode ? ` · ${m.mode}` : ''}`),
      el('h1', {}, m.map ?? 'Unknown map', ' ', won == null ? resultChip(null, stopped) : resultChip(won)),
      el('p', { class: 'summary' }, me ? `You drove ${me.tank}.` : '', m.warnings.length ? ` Check: ${m.warnings.join('; ')}.` : ''),
      leftLine || m.result_note ? el('p', { class: 'mv-left' }, leftLine ?? '', leftLine && m.result_note ? ' ' : '', m.result_note ?? '', resultSource) : null),
    you ? el('div', { class: 'tiles six' }, tile('Damage dealt', num(me.damage), me.damage == null ? 'not recorded' : null), tile('Kills', num(me.kills)),
      tile('Damage taken', num(me.damage_taken ?? you.taken), me.damage_taken == null && you.taken != null ? 'from your health' : null), tile(you.died ? 'Alive for' : 'Survived', clock(you.alive), you.died && you.killer ? `killed by ${you.killer_tank ?? you.killer}` : null, { tone: you.died ? null : 'good' }),
      tile('Driven', `${num(you.travelled_m)} m`), tile('Nearest teammate', you.ally_gap_m == null ? '–' : `${you.ally_gap_m} m`, 'on average')) : null);

  const viewer = el('section', { class: 'card mv-viewer' },
    el('div', { class: 'card-head' }, el('div', {}, el('div', { class: 'eyebrow' }, 'Replay'), el('h2', {}, 'On the map')), el('div', { class: 'card-actions' }, exportBox)),
    m.fit?.approx ? note('This map is lined up from where tanks drove, not yet checked against the in-game minimap, so spots may be off by up to half a square.') : null,
    controls,
    el('div', { class: 'mv-body' },
      el('div', { class: 'mv-stage' }, canvas, el('div', { class: 'tools player' }, play, speedBox, slider, time), spotBox, keys,
        note(`Shells are the ones the server sent to your game (${shots.length} here), so far-off fights show fewer; yours rarely appear. Who fired is exact when the replay names the shooter (${shots.filter(s => s.exact).length}), otherwise traced back along the shell's path (${shots.filter(s => s.by && !s.exact).length}, likely). Hover a tank for its build; click one to follow it.`)),
      sidebar));

  const fightsCard = r.fights.length ? card({ eyebrow: 'Fights', title: `${r.fights.length} fights`, summary: 'Stretches where tanks of both teams were close. Click one to see it on the map.' },
    table([{ head: 'When', cell: f => `${clock(f.start)}–${clock(f.end)}` }, { head: 'Square', cell: f => f.square ?? '–' },
      { head: 'Outcome', cell: f => f.killed > f.lost ? el('span', { class: 'chip-result win' }, 'Ahead') : f.lost > f.killed ? el('span', { class: 'chip-result loss' }, 'Behind') : el('span', { class: 'chip-result unknown' }, 'Even') },
      { head: 'Lost', num: true, cell: f => f.lost }, { head: 'Killed', num: true, cell: f => f.killed }, { head: 'Taken', num: true, cell: f => num(f.taken) }, { head: 'Dealt', num: true, cell: f => num(f.dealt) }],
    r.fights, { dense: true, open: f => { view.layer = 'fights'; now = f.end; heatKey = null; redrawControls(); render(); canvas.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); } })) : null;

  const jump = t => { view.layer = 'replay'; now = clamp(t, 0, end); heatKey = null; redrawControls(); render(); canvas.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' }); };
  const cards = [
    buildCard(m.loadout, me, catalog), adviceCard(r.advice),
    r.lessons.length ? card({ eyebrow: 'Review', title: 'What happened' }, el('ul', { class: 'lessons' }, r.lessons.map(text => el('li', {}, text)))) : null,
    loadoutCard(P, me),
    m.breakdown ? card({ eyebrow: 'Breakdown', title: 'By square and phase' },
      m.breakdown.lines.length ? el('ul', { class: 'lessons' }, m.breakdown.lines.map(text => el('li', {}, text))) : null,
      el('div', { class: 'eyebrow sub' }, 'Thirds of the match'),
      hbars(m.breakdown.thirds.flatMap((x, i) => [{ label: `${['Opening', 'Middle', 'Last'][i]}: dealt`, value: x.dealt ?? 0, text: x.dealt == null ? '–' : est + num(x.dealt), cls: 'ally', tip: [`${['Opening', 'Middle', 'Last'][i]} third`, est ? `About ${num(x.dealt)} dealt, estimated from hits you likely made` : `${num(x.dealt)} dealt`] }, { label: `${['Opening', 'Middle', 'Last'][i]}: taken`, value: x.taken ?? 0, text: num(x.taken), cls: 'enemy' }])),
      m.breakdown.squares.length ? tableView([{ head: 'Square', cell: s => s.square }, { head: 'Time there', num: true, cell: s => clock(s.seconds) }, { head: est ? 'Likely dealt (≈)' : 'Dealt', num: true, cell: s => s.dealt == null ? '–' : est + num(s.dealt) }, { head: 'Taken', num: true, cell: s => num(s.taken) }], m.breakdown.squares, 'By square') : null,
      note(est ? '≈ marks estimates: damage dealt counts hits whose likely source was you, placed where you were when they landed. Damage taken comes from your own health.'
        : 'Damage dealt is scaled to your scoreboard total and placed where you were when your hits landed.')) : null,
    damageChart ? card({ eyebrow: 'Damage', title: 'Damage taken over time' }, legend([['ally', 'Your team', 'line'], ['enemy', 'Enemy team', 'line']]), damageChart) : null,
    healthChart ? card({ eyebrow: 'Health', title: 'Your health', summary: last[1] <= 0 ? `You died at ${clock(died)}.` : stopped ? `Alive when the replay stopped at ${clock(end)}.` : 'You made it to the end.' }, healthChart,
      tableView([{ head: 'Time', num: true, cell: x => clock(x.t) }, { head: 'Change', num: true, cell: x => (x.by > 0 ? '+' : '') + num(x.by) }, { head: 'Health', num: true, cell: x => num(x.v) }],
        hp.slice(1).map(([t, v], i) => ({ t, v, by: v - hp[i][1] })), 'Every change as a list')) : null,
    you?.taken_by.length ? card({ eyebrow: 'Damage taken', title: 'Who hurt you', summary: 'By the likely source of each hit. "Unseen": no enemy the game showed you was in range.' },
      hbars(you.taken_by.map(([tank, v]) => ({ label: tank, value: v, text: `${num(v)} · ${pct(v / you.taken)}`, cls: 'enemy' }))),
      tableView([{ head: 'Time', num: true, cell: h => clock(h.t) }, { head: 'Lost', num: true, cell: h => num(h.amount) }, { head: 'Likely from', cell: h => h.from ? `${PB.get(h.from)?.tank ?? '?'}${h.exact ? ' (kill)' : h.shot ? ' (traced shell)' : ''}` : 'Unseen' },
        { head: 'Range', num: true, cell: h => h.range ? `${Math.round(h.range / 100)} m` : '–' }, { head: 'Square', cell: h => h.square ?? '–' }], hitsOnMe, 'Every hit as a list')) : null,
    fightsCard,
    spottingCard(m, tel, me, end, jump),
    telemetryCard(tel, m.players, me, end),
    winnersCard(m.match_id),
    m.tips?.length ? card({ eyebrow: 'Tips', title: `Playing ${me?.tank ?? 'your tank'}` }, el('ul', { class: 'lessons' }, m.tips.map(t => el('li', {}, t))), note(m.tips_source)) : null,
  ].filter(Boolean);

  const redraw = () => { rebuild(); drawStrips(); drawSpotStrip(); sideKey = -1; heatKey = null; render(); };
  // Start where the tanks first move, not on an empty map.
  now = clamp(r.phase_start ?? Math.min(...P.filter(p => p.T.length).map(p => p.T[0]), end), 0, end);
  redrawControls();
  return [
    el('div', { class: 'tools mv-nav' }, el('button', { class: 'act ghost', type: 'button', onclick: () => show('matches') }, '← All matches'),
      m.map ? el('button', { class: 'act ghost', type: 'button', onclick: () => show('briefing', { map: m.map }) }, `${m.map} briefing`) : null),
    head, viewer,
    el('div', { class: 'mv-cards' }, cards.filter(c => !c.classList.contains('mv-wide'))),
    ...cards.filter(c => c.classList.contains('mv-wide')),
    el('div', { class: 'mv-boards' }, players('Your team', p => side(p) !== 'enemy'), players('Enemy team', p => side(p) === 'enemy')),
    redraw];
}

// The export panel: time range, format, size, frame rate, quality and speed.
function exportPanel({ end, map, getNow, size, frame, start, done }) {
  const from = el('input', { type: 'text', value: '0:00', size: 5, 'aria-label': 'Clip starts at (m:ss)' });
  const to = el('input', { type: 'text', value: clock(end), size: 5, 'aria-label': 'Clip ends at (m:ss)' });
  const pick = (label, options, value) => el('select', { 'aria-label': label }, options.map(([v, text]) => el('option', { value: v, selected: v === value }, text)));
  const format = pick('Format', [['webm', 'WebM video'], ['gif', 'GIF']], 'webm');
  const scale = pick('Size', [['0.5', 'Small (½)'], ['1', 'Normal'], ['1.5', 'Large (1.5×)'], ['2', 'Sharp (2×)']], '1');
  const fps = pick('Frames per second', [['10', '10 fps'], ['15', '15 fps'], ['30', '30 fps'], ['60', '60 fps']], '30');
  const quality = pick('Quality', [['2000000', 'Low (2 Mbps)'], ['5000000', 'Medium (5 Mbps)'], ['10000000', 'High (10 Mbps)']], '5000000');
  const speed = pick('Playback speed', [['1', '1× (real time)'], ['2', '2×'], ['4', '4×'], ['8', '8×']], '4');
  const status = el('span', { class: 'note mv-export-status' });
  const go = el('button', { class: 'act main', type: 'button' }, 'Export');
  const pixels = () => { const s = size(); return s ? `${Math.round(s[0] * +scale.value)} × ${Math.round(s[1] * +scale.value)} px` : ''; };
  const sizeNote = el('small', { class: 'note' });
  const refresh = () => { sizeNote.textContent = pixels(); quality.disabled = format.value === 'gif'; if (format.value === 'gif' && +fps.value > 15) fps.value = '15'; };
  for (const s of [format, scale, fps]) s.addEventListener('change', refresh);
  const download = (blob, ext) => {
    const url = URL.createObjectURL(blob), a = el('a', { href: url, download: `tyr-${(map ?? 'match').replace(/\W+/g, '-').toLowerCase()}-${clock(+from.dataset.t).replace(':', 'm')}-${clock(+to.dataset.t).replace(':', 'm')}.${ext}` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  let job = null;
  go.addEventListener('click', async () => {
    if (job) return job.cancel();
    const t0 = parseClock(from.value), t1 = parseClock(to.value);
    if (t0 == null || t1 == null || t1 <= t0 || t0 < 0) { status.textContent = 'Use m:ss times, with the end after the start.'; return; }
    const s = size(); if (!s) return;
    from.dataset.t = t0; to.dataset.t = Math.min(t1, end);
    const k = +scale.value, rate = +fps.value, step = +speed.value / rate, last = Math.min(t1, end);
    const { off, draw } = frame(s[0], s[1], k);
    let cancelled = false; job = { cancel: () => { cancelled = true; } }; start(job); go.textContent = 'Cancel';
    const finish = text => { status.textContent = text; go.textContent = 'Export'; job = null; done(); };
    if (format.value === 'gif') {
      const frames = Math.ceil((last - t0) / step) + 1;
      if (frames > 900) return finish(`That is ${frames} frames; pick a shorter range, a faster speed or fewer fps (900 at most).`);
      const gif = gifWriter(off.width, off.height, 1000 / rate), g = off.getContext('2d', { willReadFrequently: true });
      for (let i = 0, t = t0; t <= last + 1e-6; i++, t += step) {
        if (cancelled) return finish('Cancelled.');
        draw(t); gif.add(g.getImageData(0, 0, off.width, off.height).data);
        if (i % 3 === 0) { status.textContent = `Encoding GIF… ${Math.round((t - t0) / (last - t0 || 1) * 100)}%`; await new Promise(r => setTimeout(r, 0)); }
      }
      download(gif.done(), 'gif'); return finish('GIF saved.');
    }
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => window.MediaRecorder?.isTypeSupported(t));
    if (!type) return finish('This app can\'t record WebM here.');
    // Chromium records nothing from a canvas that isn't on the page (checked), so it sits
    // there, nearly invisible, while recording; each drawn frame is also pushed by hand.
    off.className = 'mv-recording'; document.body.append(off);
    const stream = off.captureStream(rate), track = stream.getVideoTracks()[0];
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: +quality.value }), chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    rec.onstop = () => { off.remove(); if (cancelled) return finish('Cancelled.'); download(new Blob(chunks, { type: 'video/webm' }), 'webm'); finish('Video saved.'); };
    rec.start(500);
    let t = t0;
    const timer = setInterval(() => {
      if (cancelled || t > last) { clearInterval(timer); rec.stop(); return; }
      draw(t); track.requestFrame?.(); status.textContent = `Recording… ${clock(t)} of ${clock(last)} (it records in real time at the chosen speed)`; t += step;
    }, 1000 / rate);
  });
  const nowBtn = (input, text) => el('button', { class: 'act ghost small', type: 'button', onclick: () => { input.value = clock(getNow()); } }, text);
  refresh();
  return el('details', { class: 'mv-export', ontoggle: refresh }, el('summary', { class: 'act' }, 'Export clip'),
    el('div', { class: 'mv-export-box' },
      el('div', { class: 'mv-export-row' }, el('label', {}, 'From', from), nowBtn(from, 'now'), el('label', {}, 'to', to), nowBtn(to, 'now')),
      el('div', { class: 'mv-export-row' }, format, scale, fps, quality, speed),
      el('div', { class: 'mv-export-row' }, go, sizeNote),
      status,
      el('p', { class: 'note' }, 'WebM plays in browsers and most players and is the better choice. GIF uses a fixed 252-colour palette, so maps look a little banded, and files get big fast.')));
}

// Each player's loadout next to what they did: per team, by damage dealt.
function loadoutCard(P, me) {
  if (!P.some(p => p.damage != null)) return null;
  const top = Math.max(1, ...P.map(p => p.damage ?? 0));
  const keystones = P.some(p => !p.me && p.keystone);
  const cols = [
    { head: 'Player', cell: p => { const s = el('span', { class: 'mv-name' }); s.textContent = p.me ? 'You' : p.name; return el('span', {}, s, el('small', { class: 'few' }, ` ${p.tank}`)); } },
    ...(keystones ? [{ head: 'Keystone', cell: p => p.keystone ?? '–' }] : []),
    { head: 'Shells', cell: p => p.shells?.length ? p.shells.join(', ') : '–' },
    { head: 'Dealt', num: true, cell: p => el('span', { class: 'cellbar' }, el('i', { class: `f-${p.side}`, style: `width:${Math.max(2, (p.damage ?? 0) / top * 100)}%` }), el('span', {}, num(p.damage))) },
    { head: 'Taken', num: true, cell: p => num(p.damage_taken) },
    { head: 'Blocked', num: true, cell: p => num(p.blocked) },
    { head: 'K', num: true, cell: p => num(p.kills) },
  ];
  const team = keep => table(cols, P.filter(keep).sort((a, b) => (b.damage ?? -1) - (a.damage ?? -1)), { dense: true, mark: p => p.me });
  const takeaway = loadoutTakeaway(P);
  return card({ eyebrow: 'Loadouts', title: 'Loadout and damage', cls: 'mv-wide', summary: keystones ? 'Every player\'s keystone and shells from the replay, next to the damage they dealt and took. A keystone shows only when the game sent that talent.' : 'Every player\'s shells from the replay, next to the damage they dealt and took. This replay doesn\'t name other players\' keystones; yours is in Your build.' },
    el('div', { class: 'mv-two' }, el('div', {}, el('div', { class: 'eyebrow sub' }, 'Your team'), team(p => p.side !== 'enemy')), el('div', {}, el('div', { class: 'eyebrow sub' }, 'Enemy team'), team(p => p.side === 'enemy'))),
    takeaway ? el('p', { class: 'mv-takeaway' }, takeaway) : note('No shell or component splits the 16 players into groups of at least 5, across different tanks, with a big enough damage gap to point at.'));
}

// One clear pattern across both teams, or nothing: a shell or component carried by at least 5
// players on at least 2 different tanks (so it isn't just one tank's numbers) and missing from
// at least 5, whose holders dealt at least 40% more (or less).
function loadoutTakeaway(P) {
  const known = P.filter(p => p.damage != null); if (known.length < 8) return null;
  const parts = new Map();
  for (const p of known) for (const [kind, list] of [['shell', p.shells ?? []], ['component', p.components ?? []]]) for (const x of new Set(list)) parts.set(`${kind}|${x}`, [...(parts.get(`${kind}|${x}`) ?? []), p]);
  const mean = list => list.reduce((a, p) => a + p.damage, 0) / list.length;
  let best = null;
  for (const [key, holders] of parts) {
    const others = known.filter(p => !holders.includes(p)); if (holders.length < 5 || others.length < 5 || new Set(holders.map(p => p.tank)).size < 2) continue;
    const a = mean(holders), b = mean(others), ratio = Math.max(a, b) / Math.max(1, Math.min(a, b));
    if (ratio >= 1.4 && Math.abs(a - b) >= 300 && (!best || ratio > best.ratio)) best = { key, a, b, ratio, n: holders.length, m: others.length };
  }
  if (!best) return null;
  const [kind, name] = best.key.split('|');
  return `The ${best.n} players carrying ${name}${kind === 'shell' ? ' shells' : ''} dealt ${num(best.a)} on average, against ${num(best.b)} for the ${best.m} without. One match (n=${best.n} vs ${best.m}), so a hint about this game, not a rule.`;
}

// Verified extra replay telemetry: ping, team HP, zones, callouts, spotting & module breaks.
function telemetryCard(tel, allPlayers, me, end) {
  if (!tel) return null;
  const pings = tel.pings ?? {}, events = tel.player_events ?? {}, zones = tel.zones ?? [];
  const callouts = tel.ping_wheel ?? [], dcs = (tel.disconnects ?? []).filter(d => d.alive);
  const titles = tel.titles ?? {}, deploy = tel.deployables ?? {}, disp = tel.dispersion ?? null;
  const th = tel.team_health ?? {}, mine = String(me?.team ?? 0), theirs = String(1 - (me?.team ?? 0));
  const hasAny = Object.keys(pings).length || Object.keys(events).length || zones.length || callouts.length || dcs.length || th[mine]?.length || th[theirs]?.length || Object.keys(deploy).length || disp;
  if (!hasAny) return null;
  const myPing = me ? pings[me.name] : null;
  const thTimes = [...new Set([0, ...(th[mine] ?? []).map(q => q[0]), ...(th[theirs] ?? []).map(q => q[0])])].sort((a, b) => a - b);
  const hpAt = (team, t) => (th[team] ?? []).findLast(q => q[0] <= t)?.[1] ?? null;
  const thRows = thTimes.map(t => ({ t, ours: hpAt(mine, t), theirs: hpAt(theirs, t) }));
  const hpChart = thTimes.length > 1 && end ? lineChart({ rows: thRows, x: r => r.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.ours, cls: 'ally', step: true, end }, { get: x => x.theirs, cls: 'enemy', step: true, end }], y: { min: 0 }, height: 130,
    tip: x => [clock(x.t), `Your team: ${num(x.ours)} HP`, `Enemy team: ${num(x.theirs)} HP`], label: 'Team health over time' }) : null;
  const zoneLabel = { heal: 'Heal', ammo: 'Ammo', ability: 'Energy' };
  const depLabel = { bush: 'Bush', smoke: 'Smoke', bubble: 'Bubble', push: 'Bubble', mortar: 'Mortar', spot_pulse: 'Spot pulse' };
  const pingLabel = tag => tag.replace(/\./g, ' · ');
  const mods = e => {
    const bits = [];
    if (e.track_breaks) bits.push(`Track ${e.track_breaks}`);
    if (e.gun_breaks) bits.push(`Gun ${e.gun_breaks}`);
    if (e.fires) bits.push(`Fire ${e.fires}`);
    if (e.flips) bits.push(`Flip ${e.flips}`);
    return bits.length ? bits.join(', ') : '–';
  };
  const utilText = name => { const d = deploy[name]; return d ? Object.entries(d).map(([k, v]) => `${depLabel[k] ?? k} ${v}`).join(', ') : '–'; };
  const dcSet = new Map(dcs.map(d => [d.player, d.t]));
  const rows = allPlayers.filter(p => pings[p.name] || events[p.name] || deploy[p.name] || dcSet.has(p.name));
  const summaryBits = [];
  if (myPing) summaryBits.push(`Your ping averaged ${Math.round(myPing.avg)} ms (${myPing.min}–${myPing.max} ms)`);
  if (disp) summaryBits.push(`Your dispersion avg ${disp.avg.toFixed(2)} (min ${disp.min.toFixed(2)})`);
  if (zones.length) summaryBits.push(`${zones.length} zone ${zones.length === 1 ? 'use' : 'uses'}`);
  if (callouts.length) summaryBits.push(`${callouts.length} ping ${callouts.length === 1 ? 'callout' : 'callouts'}`);
  if (dcs.length) summaryBits.push(`${dcs.length} mid-match ${dcs.length === 1 ? 'disconnect' : 'disconnects'}`);
  const who = name => { const s = el('span'); s.textContent = name ?? ''; return s; };
  return card({ eyebrow: 'Telemetry', title: 'Ping, spotting and match events', cls: 'mv-wide', summary: summaryBits.join(' · ') || null },
    hpChart ? el('div', { class: 'tel-chart' }, el('div', { class: 'eyebrow sub' }, 'Team health pool'), legend([['ally', 'Your team', 'line'], ['enemy', 'Enemy team', 'line']]), hpChart) : null,
    (zones.length || callouts.length || dcs.length) ? el('div', { class: 'chips tel-events' },
      zones.map(z => el('span', { class: 'chip text', title: `Zone used at ${clock(z.t)}` }, `${zoneLabel[z.kind] ?? z.kind} zone · ${clock(z.t)}`)),
      callouts.slice(0, 12).map(c => el('span', { class: 'chip text', title: c.player ? `${c.player} at ${clock(c.t)}` : clock(c.t) }, `${pingLabel(c.tag)} · ${clock(c.t)}`)),
      dcs.map(d => el('span', { class: 'chip text tel-dc', title: `${d.player} disconnected while alive at ${clock(d.t)}` }, 'DC: ', who(d.player), ` · ${clock(d.t)}`))) : null,
    rows.length ? table([
      { head: 'Player', cell: p => {
        const tm = titles[p.name], tagText = tm?.mastery ? `L${tm.mastery}` : null;
        return el('span', {}, who(p.name), tagText ? el('small', { class: 'few', title: tm.title ?? 'Mastery' }, ` ${tagText}`) : null,
          dcSet.has(p.name) ? el('small', { class: 'few' }, ` left ${clock(dcSet.get(p.name))}`) : null);
      } },
      { head: 'Tank', cell: p => p.tank },
      { head: 'Ping', num: true, cell: p => pings[p.name] ? `${Math.round(pings[p.name].avg)} ms` : '–' },
      { head: 'Spotted', num: true, cell: p => { const e = events[p.name]; return !e ? '–' : `${clock(e.spotted_s)}${e.alive_s ? ` (${pct(e.spotted_s / e.alive_s)})` : ''}`; } },
      { head: '1st spot', num: true, cell: p => events[p.name]?.first_spotted_s != null ? clock(events[p.name].first_spotted_s) : '–' },
      { head: 'Shots', num: true, cell: p => events[p.name] ? num(events[p.name].reloads) : '–' },
      { head: 'Ability', num: true, cell: p => events[p.name] ? num(events[p.name].abilities) : '–' },
      { head: 'Placed', cell: p => utilText(p.name) },
      { head: 'Modules', cell: p => events[p.name] ? mods(events[p.name]) : '–' },
    ], rows, { mark: p => p.me, dense: true }) : null,
    note('Ping comes from the replay\'s compressed ping (4 ms steps). Spotting, shots (reloads started), ability uses and module breaks come from replicated tag changes; the game doesn\'t send your own the same way, so those show – for you. Placed counts uses (an Ark bush use plants several).'));
}

// Your build in this match, as the replay shows it.
function buildCard(l, me, catalog) {
  if (!l) return null;
  // Talent keys come without the tank; the catalog keys them by codename, so find it by name.
  const tank = catalog && Object.entries(catalog.tanks ?? {}).find(([, v]) => v.name === me?.tank)?.[0];
  const icon = (kind, key, name) => !catalog ? null : kind === 'talents' ? (tank ? picture('talents', catalog.talents[`${tank}.${key}`]?.id, name) : null) : picture(kind, catalog[kind]?.[key]?.id, name);
  const chips = (kind, list) => el('div', { class: 'chips' }, list.map(x => el('span', { class: 'chip' }, icon(kind, x.key, x.name), x.name)));
  const row = (label, body) => el('div', { class: 'build-row' }, el('div', { class: 'eyebrow' }, label), body);
  const b = l.matched_build;
  return card({ eyebrow: 'Loadout', title: 'Your build', summary: b ? `Matches your saved build ${b.name}.` : 'Not a saved build. Save it from Tyr\'s loadout screen to track how it does.' },
    el('div', { class: 'build-rows' },
      l.keystone ? row('Keystone', chips('talents', [l.keystone])) : null,
      l.shells?.length ? row('Shells', chips('ammo', l.shells)) : null,
      row('Talents', l.talents == null ? el('span', { class: 'note' }, 'Unknown: two of your talents share an effect, so the replay can\'t tell them apart.') : l.talents.length ? chips('talents', l.talents) : el('span', { class: 'note' }, 'None seen')),
      l.components?.length ? row('Components', chips('components', l.components)) : null),
    note('From the game effects your tank got when it spawned. Talent points aren\'t in the replay.'));
}

// Short, specific advice for next time.
function adviceCard(advice) {
  if (!advice?.length) return null;
  const glyph = { good: '▲', warn: '!', info: '●' };
  return card({ eyebrow: 'Next time', title: 'What to do next time' },
    el('ul', { class: 'advice' }, advice.map(a => el('li', { class: `tone-${a.tone ?? 'info'}` }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, glyph[a.tone] ?? '●'), el('span', {}, a.text)))));
}
// This match against winners of your tank in your other replays, plus tips from your
// replays. Filled when /api/match-compare answers; stays hidden when it has nothing.
function winnersCard(id) {
  const body = el('div', {}), box = card({ eyebrow: 'Your replays', title: 'Against winners on your tank' }, body);
  box.hidden = true;
  Promise.all([get('/api/match-compare', { id }), import('../spread.js')]).then(([x, { spreadRows, spreadKey, tipList }]) => {
    const rows = x?.compare?.rows ?? [], tips = x?.tips ?? [];
    if (!rows.length && !tips.length) return;
    body.append(...[rows.length ? el('p', { class: 'summary' }, `This match against the middle half of winners on ${x.compare.tank} (or its class, where noted) in your replays. Faded rows rest on few games.`) : null,
      rows.length ? spreadKey('You, this match') : null, spreadRows(rows, { you: 'You, this match' }), tipList(tips),
      note(x.tips_source)].filter(Boolean));
    box.hidden = false;
  }).catch(() => {});
  return box;
}

// Spotting: who spotted whom and what it led to. Everything but the scoreboard assist is estimated by the backend.
function spottingCard(m, tel, me, end, jump) {
  const sp = tel?.spotting ?? null;
  if (!sp && !m.players.some(p => p.assist)) return null;
  const first = me?.team ?? 0, nm = n => n === me?.name ? 'you' : n, text = t => { const s = el('span'); s.textContent = t ?? ''; return s; };
  const info = p => sp?.players?.[p.name] ?? null, blind = new Set(sp?.blind ?? []);
  const sorted = [...m.players].sort((a, b) => (a.team === first ? 0 : 1) - (b.team === first ? 0 : 1) || (b.assist ?? -1) - (a.assist ?? -1));
  const group = (p, i) => i && sorted[i - 1].team === p.team ? null : me ? (p.team === me.team ? 'Your team' : 'Enemy team') : `Team ${p.team === 0 ? 'A' : 'B'}`;
  const badge = () => el('span', { class: 'mv-est', title: 'Matched on time and amount; the replay does not state it' }, 'estimated');
  const capped = (items, make, cap, what) => {
    const box = el('div'); let all = false;
    const draw = () => box.replaceChildren(el('ol', { class: 'mv-chain' }, (all ? items : items.slice(0, cap)).map(make)),
      items.length > cap ? el('button', { class: 'act ghost small', type: 'button', onclick: () => { all = !all; draw(); } }, all ? `Show first ${cap}` : `Show all ${items.length} ${what}`) : null);
    draw(); return box;
  };
  const row = (t, kids, key) => el('li', { class: 'mv-chain-row', tabindex: 0, title: 'Jump to this moment on the map', onclick: () => jump(Math.max(0, t - 2)),
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(Math.max(0, t - 2)); } } }, el('span', { class: 'num' }, clock(t)), el('span', { class: 'mv-chain-text' }, kids), badge());
  const mi = me && info(me);
  const tiles = mi ? el('div', { class: 'tiles mv-spottiles' }, tile('Your spotting assist', num(me.assist), 'from the scoreboard'), tile('Enemies you spotted', num(mi.spots), 'estimated'),
    tile('Hits you set up', num(mi.assisted_hits), mi.assisted_damage != null ? `${num(mi.assisted_damage)} damage, estimated` : null), tile('Time you were spotted', 'not in replay', 'the recorder has no timeline')) : null;
  const table1 = table([
    { head: 'Player', cell: p => el('span', {}, text(p.me ? 'You' : p.name), el('small', { class: 'few' }, ` ${p.tank}`), blind.has(p.name) ? el('small', { class: 'few', title: 'No tag data for this player, so their spotting is unknown' }, ' no data') : null) },
    { head: 'Spotting assist', num: true, cell: p => num(p.assist) },
    { head: 'Time spotted', num: true, cell: p => { const i = info(p); return i?.spotted_s != null ? `${clock(i.spotted_s)}${i.spotted_count != null ? ` (${i.spotted_count}×)` : ''}` : p.me ? 'not in replay' : '–'; } },
    { head: 'Enemies spotted (est.)', num: true, cell: p => num(info(p)?.spots) },
    { head: 'Assist: spot bonus (est.)', num: true, cell: p => num(info(p)?.spot_bonus) },
    { head: 'Assist: ally damage (est.)', num: true, cell: p => num(info(p)?.damage_assist) },
    { head: 'Assist: other (est.)', num: true, cell: p => num(info(p)?.other_assist) },
    { head: 'Hits assisted (est.)', num: true, cell: p => { const i = info(p); return i?.assisted_hits != null ? `${num(i.assisted_hits)} · ${num(i.assisted_damage)} dmg` : '–'; } },
  ], sorted, { mark: p => p.me, dense: true, before: group });
  const chains = sp?.chains ?? [], disables = sp?.disables ?? [], KIND_OFF = { track: 'Track', gun: 'Gun', engine: 'Engine', ability: 'Ability' };
  const chainRow = c => row(c.t, [text(c.spotters?.length ? c.spotters.map(s => nm(s.name)).join(', ') : 'unknown spotter'), ' → ', text(nm(c.attacker)), ' hit ', text(c.victim ? nm(c.victim) : 'a spotted target'), ` for ${num(c.amount)}`]);
  const disableRow = d => row(d.t, [`${KIND_OFF[d.kind] ?? d.kind} knocked out on `, text(nm(d.victim)), d.end != null ? ` for ${Math.round(d.end - d.t)} s` : '', d.by ? ', likely by ' : '', d.by ? text(nm(d.by)) : '',
    d.spotted === true ? `, target was spotted${d.spotters?.length ? ' by ' : ''}` : d.spotted === false ? ', target was not spotted' : '', d.spotted === true && d.spotters?.length ? text(d.spotters.map(nm).join(', ')) : '']);
  return card({ eyebrow: 'Spotting', title: 'Who spotted, and what it set up', cls: 'mv-wide',
    summary: sp ? 'Spotting assist is the scoreboard number. Everything marked estimated is worked out from the replay\'s spotting bonus and damage times.' : 'Only the scoreboard assist is available for this match. Re-import this replay to get spotting detail.' },
  tiles, table1,
  sp ? [el('div', { class: 'eyebrow sub' }, 'Estimated spotter → damage chain'),
    chains.length ? capped(chains, chainRow, 40, 'hits') : note('No ally hit on a target a spotter had spotted was found.'),
    disables.length ? [el('div', { class: 'eyebrow sub' }, 'Disables (estimated)'), capped(disables, disableRow, 20, 'disables')] : null,
    sp.blind?.length ? note(`No tag data for ${sp.blind.join(', ')}, so their spotting is unknown.`) : null] : null,
  el('p', { class: 'mv-takeaway' }, 'How to read this: the game keeps one assist number (AssistDamage). This page splits it into a flat spotting bonus, paid when an enemy becomes spotted, and a share of the damage your allies deal to a target you had spotted. The links between names are matched on time and amount, so they are estimates, not something the replay states. The recorder\'s own spotted state is not in the replay.'));
}
