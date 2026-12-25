// One match: what happened, the replay map with playback, fights, damage and health over time.
import { el, get, show, num, clock, day, state, nav, pct, showTip, hideTip, table, picture, getCatalog, svg } from '../core.js';
import { card, segmented, tile, resultChip, note } from '../ui.js';
import { lineChart, legend, hbars, tableView } from '../charts.js';
import { SHARP, artBehind, loadImage, plot, drawRoutes, drawHeat, drawSquares, dot, cross, hitAt, gifWriter } from '../maps.js';
import { renderer, warmRenderer } from '../gl3d.js';
import { buildIsoTerrain, dropGround, warmOutlines, drawIsoFrame, paintShadows, panTo, placeOn, ISO_DEFAULT } from '../iso3d.js';
import { armorTank3d, loadArmorModel, shellPen, loadForms, SHAPESHIFTERS } from '../armor3d.js';
import { castsHeld, bubbleRadius, impactPanel, depthColor, depthCss, depthRaster, layoutLabels, abilityWindows, windowAt, ABILITY_FX, ringShown, SMOKE_WALL, steadyPoint, groupCamera, shotQueue, clipBursts, captureLines, captureAt, RAMP, WALL, deployForm, curveAt, fightLanes, openingEnds, offTankM, spotOn, turretCut, flightHeight, flightNow, flightShare, fillGaps, flightRows, flightsOf, stands, tankScale, tracerFade, TRACER, BLAST, zoneAt, blocksLeft, trackMarks, shotBursts, clipShots } from '../viewmath.js';
import { QUANTIZER, canMp4, sampleSize, videoWriter } from '../webm.js';
import { filmLook } from '../film.js';
import { coachNotes } from '../coachnotes.js';
import { castingCard } from '../casting.js';
import { placeSounds, soundtrack } from '../sound.js';
import { around, placeAt, verdict, shape, middle, tiltLine } from '../history.js';
import { guestNote } from '../guest.js';
import { replayHint } from '../welcome.js';
import { MODULES, drawBadges, drawEye, moduleIcon, outAt } from '../modules.js';
import { BAR, BUSH_BURNS, TRACKED, drawBars, drawBlast, drawBurn, drawBush, drawGlom, drawShell, drawTrackMarks, drawZone } from '../effects.js';

// What the page calls the player it follows: you, or whoever recorded somebody else's replay.
let YOU = 'You', OURS = 'Your team';

let _silPromise = null;
const getSilhouettes = () => (_silPromise ??= get('/api/tank-silhouettes').catch(() => ({})));

const timeTicks = end => Array.from({ length: Math.floor(end / 60) + 1 }, (_, i) => [i * 60, clock(i * 60)]);
const PREFS = 'tyr.viewer';
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS)) ?? {}; } catch { return {}; } };
const savePrefs = v => { try { localStorage.setItem(PREFS, JSON.stringify(v)); } catch { /* private mode */ } };
const GAP = 3;          // seconds between track samples that still count as driving, not a gap
const SPOT = '#facc15';  // the spotted colour: rings, eye, spotter lines
const SHOT_TAIL = 1.2;  // seconds a muzzle flash stays
const HIT_SHOW = 1.6;   // seconds a hit stays marked
const ENERGY = '#60a5fa';  // energy and ability casts
const OUT_FOR = { track: 5, gun: 2.5, engine: 8, ability: 1.5 };   // seconds a module usually stays out (the middle of 2,600 timed ones), for your own tank, whose repairs aren't in the replay
const ZONE = { heal: ['#4ade80', 'Heal zone'], ammo: ['#fbbf24', 'Ammo zone'], ability: [ENERGY, 'Energy zone'] };
const KIND = { bubble: 'Repulsor bubble', smoke: 'Smoke screen', bush: 'Bush', mortar: 'Mortar', spot_pulse: 'Spotting pulse', mines: 'Mine', ramp: 'Launch ramp', wall: 'Rook wall', burn: 'Burning ground', glom: 'Stuck missile' };
const parseClock = s => { const m = /^\s*(\d+)(?::(\d{1,2}))?\s*$/.exec(s ?? ''); return m ? (m[2] == null ? +m[1] : +m[1] * 60 + +m[2]) : null; };
const lerp = (a, b, f) => a + (b - a) * f;
const hashf = (a, i) => { const x = Math.sin(a * 91.7 + i * 12.9898) * 43758.5453; return x - Math.floor(x); };   // a steady pseudo-random 0..1, so a spark pattern does not flicker
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export default async function match(id, navCtx) {
  let startAt = null; if (id && typeof id === 'object') ({ id, t: startAt } = id);   // opened at one moment
  const [m, catalog, silhouettes, notes] = await Promise.all([get('/api/match', { id }), getCatalog().catch(() => null), getSilhouettes(), get('/api/coach-match', { id }).catch(() => null)]);
  if (navCtx?.isStale?.()) return [];
  const r = m.review, me = m.players.find(p => p.me), you = r.me, C = state.colors;
  const theirs = !!m.guest && !m.guest.you;   // somebody else's match
  YOU = theirs ? me?.name ?? 'Recorder' : 'You'; OURS = theirs ? (me ? `${me.name}'s team` : 'Team A') : 'Your team';
  const fullElev = m.map ? await get('/api/map-elevation', { map: m.map }).catch(() => null) : null;
  if (navCtx?.isStale?.()) return [];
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
    return { ...p, side: side(p), code, tclass: info?.class ?? 'Medium', vid: info?.id ?? null, stats, ability: info?.ability ?? null, abilityDesc: info?.ability_desc ?? null, clan: tel.clans?.[p.name] ?? null, keystone, maxHp: Math.max(stats.MaxHealth ?? 0, ...p.health.map(q => q[1])) || null,
      died: fell.get(p.name)?.t ?? null, death: fell.get(p.name) ?? null,
      T: Float64Array.from(p.track, q => q[0]), X: Float64Array.from(p.track, q => q[1]), Y: Float64Array.from(p.track, q => q[2]),
      ori: tel.orientations?.[p.name] ?? null,
      line: tel.timelines?.[p.name] ?? null,
      en: tel.energy?.[p.name] ?? null, rest: tel.states?.[p.name] ?? null, ammo: tel.ammo?.[p.name] ?? null, bld: tel.build?.[p.name] ?? null };
  });
  const PB = new Map(P.map(p => [p.name, p]));
  const color = p => C[p.side];
  // Where a tank was at t: smooth between samples (Catmull-Rom), straight across short steps,
  // never across a gap. `age` is how old the newest sample is, for fading stale tanks.
  const pos = (p, t) => {
    const F = p.flightPath && flightNow(p.flightPath, t), at = groundPos(p, t); if (!F) return at;   // in the air: several places a second, not one
    const R = F.rows, i = R.findIndex(r => r[0] > t); if (i <= 0 || R[i][0] - R[i - 1][0] > 1) return at;
    const x = curveAt(R, 1, t), y = curveAt(R, 2, t), f = at ? flightShare(F, t) : 1; return { x: at ? at.x + (x - at.x) * f : x, y: at ? at.y + (y - at.y) * f : y, age: 0 };
  };
  const groundPos = (p, t) => {
    const T = p.T, n = T.length; if (!n || t < T[0] - 0.5) return null;
    let lo = 0, hi = n - 1;
    if (t >= T[hi]) return t - T[hi] <= GAP ? { x: p.X[hi], y: p.Y[hi], age: t - T[hi] } : null;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= t) lo = mid; else hi = mid; }
    const i = lo, j = i + 1;
    if (T[j] - T[i] > GAP) return t - T[i] <= GAP ? { x: p.X[i], y: p.Y[i], age: t - T[i] } : null;
    if (p.code === 'Blink' || p.code === 'Recall') {   // Alecto's blink and Tempest's recall are instant jumps: the tank is at the start, then at the end, never between
      const jump = Math.hypot(p.X[j] - p.X[i], p.Y[j] - p.Y[i]) / Math.max(0.05, T[j] - T[i]);
      if (jump > (p.stats?.MaxSpeed || 57) / 3.6 * 100 * 2.2) { const k = t - T[i] < (T[j] - T[i]) * 0.5 ? i : j; return { x: p.X[k], y: p.Y[k], age: 0 }; }
    }
    const f = clamp((t - T[i]) / (T[j] - T[i]), 0, 1), a = i > 0 && T[i] - T[i - 1] <= GAP ? i - 1 : i, b = j + 1 < n && T[j + 1] - T[j] <= GAP ? j + 1 : j;
    const cr = (p0, p1, p2, p3) => 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f);
    return { x: cr(p.X[a], p.X[i], p.X[j], p.X[b]), y: cr(p.Y[a], p.Y[i], p.Y[j], p.Y[b]), age: 0 };
  };
  // Where to draw a tank. The game stops sending a tank that isn't moving (and now and then one that is), so a teammate stays at
  // the last place the replay gave until the next one arrives, instead of vanishing. `held` marks a spot that may be out of date;
  // when the next place is the same one, the tank was just parked. Enemies do vanish: that is when your team lost sight of them.
  const where = (p, t) => {
    const at = pos(p, t); if (at || p.side === 'enemy') return at;
    const T = p.T, n = T.length; if (!n || t < T[0]) return null;
    let lo = 0, hi = n - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T[mid] <= t) lo = mid; else hi = mid - 1; }
    const next = lo + 1 < n ? lo + 1 : null, parked = next != null && Math.hypot(p.X[next] - p.X[lo], p.Y[next] - p.Y[lo]) < 400;
    return { x: p.X[lo], y: p.Y[lo], age: parked ? 0 : t - T[lo], held: !parked };
  };
  const latestAt = (arr, t) => {
    const n = arr?.length ?? 0;
    if (!n || t < arr[0][0]) return null;
    let lo = 0, hi = n - 1;
    if (t >= arr[hi][0]) return arr[hi][1];
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arr[mid][0] <= t) lo = mid; else hi = mid; }
    return arr[lo][1];
  };
  const hpAt = (p, t) => latestAt(p.health, t);
  const lerpDeg = (a, b, f) => ((a + (((b - a + 540) % 360) - 180) * f) + 360) % 360;
  const compass = deg => ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  const orientAt = (p, t) => {
    const O = p.ori;
    if (O?.length) {
      let lo = 0, hi = O.length - 1;
      const pick = q => ({ hull: q[1], turret: q[2] ?? null, z: q[3] ?? null, pitch: q[4] ?? null, exact: true });
      if (t <= O[0][0]) return pick(O[0]);
      if (t >= O[hi][0]) return pick(O[hi]);
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (O[mid][0] <= t) lo = mid; else hi = mid; }
      const a = O[lo], b = O[hi];
      if (b[0] - a[0] > GAP) return pick(a);
      const f = clamp((t - a[0]) / (b[0] - a[0]), 0, 1);
      return {
        hull: lerpDeg(a[1], b[1], f),
        turret: a[2] != null && b[2] != null ? lerpDeg(a[2], b[2], f) : (a[2] ?? b[2] ?? null),
        z: a[3] != null && b[3] != null ? lerp(a[3], b[3], f) : (a[3] ?? b[3] ?? null),
        pitch: a[4] != null && b[4] != null ? lerp(a[4], b[4], f) : (a[4] ?? b[4] ?? null),
        exact: true,
      };
    }
    // Fallback for older replays: estimate hull heading from recent velocity vector.
    const p0 = pos(p, t - 0.35), p1 = pos(p, t + 0.35);
    if (p0 && p1 && Math.hypot(p1.x - p0.x, p1.y - p0.y) > 120) {
      return { hull: ((Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI + 360) % 360, turret: null, z: null, pitch: null, exact: false };
    }
    return null;
  };
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  // Exact 3D aim check: turret yaw ray (plus pitch when available) sweeping over an enemy model.
  const aimTarget = (p, t) => {
    const ori = orientAt(p, t), here = pos(p, t);
    if (!ori || ori.turret == null || !here) return null;
    let best = null;
    for (const q of P) {
      if (q.team === p.team || (q.died != null && t >= q.died)) continue;
      const there = pos(q, t); if (!there) continue;
      const dx = there.x - here.x, dy = there.y - here.y, distM = Math.hypot(dx, dy) / 100;
      if (distM < 3 || distM > 450) continue;
      const bear = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      const yawErr = angDiff(ori.turret, bear);
      if (yawErr > 6) continue;
      const qori = orientAt(q, t);
      const dzM = ori.z != null && qori?.z != null ? qori.z - ori.z : null;
      const pitchErr = dzM != null && ori.pitch != null ? Math.abs(ori.pitch - (Math.atan2(dzM, distM) * 180) / Math.PI) : null;
      if (pitchErr != null && pitchErr > 12) continue;
      const score = yawErr + distM / 150;
      if (!best || score < best.score) best = { target: q, distM: Math.round(distM), dzM: dzM != null ? Math.round(dzM) : null, yawErr: +yawErr.toFixed(1), pitchErr: pitchErr != null ? +pitchErr.toFixed(1) : null, score };
    }
    return best;
  };
  const inWindow = (list, t) => {
    const n = list?.length ?? 0;
    if (!n) return false;
    let lo = 0, hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, [a, b] = list[mid];
      if (t < a) hi = mid - 1; else if (t > b) lo = mid + 1; else return true;
    }
    return false;
  };
  // Ability energy (a share of what the tank can hold), module-break cues and the match clock, all straight from the replay.
  const energyAt = (p, t) => { const e = p.en; if (!e?.pts?.length || !e.max) return null; const v = latestAt(e.pts, t); return v == null ? null : clamp(v / e.max, 0, 1); };
  const CRIT = { engine: 'Engine', gun: 'Gun', turret: 'Turret', track: 'Track', fire: 'Fire', ability: 'Ability module' };
  const critList = (() => {
    const c = tel.cue_log, out = []; if (!c?.ev) return out;
    for (const [at, pi, ti] of c.ev) { const kind = /^Module\.(\w+)\.Destruct$/.exec(c.tags[ti] ?? '')?.[1]?.toLowerCase(), who = PB.get(c.players[pi]); if (CRIT[kind] && who) out.push({ t: at, p: who, kind }); }
    return out.sort((a, b) => a.t - b.t);
  })();
  // Which modules are out, and until when. The replay times them for everyone but the recorder, whose own breaks have no end.
  for (const p of P) {
    p.out = p.line?.disabled ?? null;
    if (!p.out && p.me) {
      p.out = {};
      for (const c of critList) if (c.p === p) { const kind = c.kind === 'turret' ? 'gun' : c.kind; if (OUT_FOR[kind]) (p.out[kind] ??= []).push([c.t, c.t + OUT_FOR[kind], true]); }
    }
  }
  const matchLeft = t => tel.clock && t >= tel.clock.t0 ? Math.max(0, tel.clock.left0 - (t - tel.clock.t0)) : null;
  // Spotting, estimated by the backend from the game's spotting bonus. The recorder has no timeline, so their own spotted state is unknown.
  const spotting = tel.spotting ?? null, spotList = spotting?.spots ?? [];
  const spotByTarget = new Map();
  for (const s of spotList) {
    if (!spotByTarget.has(s.target)) spotByTarget.set(s.target, []);
    spotByTarget.get(s.target).push(s);
  }
  const nm = n => n === me?.name ? 'you' : n, named = nm, tankOf = n => PB.get(n)?.tank ?? 'a tank';
  const spotAt = (name, t) => spotByTarget.get(name)?.find(s => s.t <= t && t <= (s.end ?? end)) ?? null;
  const spotWho = (p, t) => { const s = spotAt(p.name, t); return s ? { by: s.spotters ?? [], likely: s.likely ?? null, dist: s.dist_m ?? null } : null; };
  const spotText = (p, t, nm = named) => { const w = spotWho(p, t); return !w ? null : w.by.length ? `Spotted by ${w.by.map(nm).join(', ')} (estimated)` : w.likely ? `Likely ${nm(w.likely)}${w.dist != null ? `, ${Math.round(w.dist)} m` : ''} (estimated)` : 'Spotted, spotter not identified'; };

  // Shells the replay followed; classify each as hit, deflect (blocked/bounced), or miss.
  const blockedTimes = tel.blocked_events ?? [];
  const hpDroppedNear = (p, t) => {
    if ((tel.gloms ?? []).some(g => g.popped && g.on === p.name && Math.abs(g.end - t) <= .75)) return false;   // a missile stuck to it went off then: the loss says nothing about a shell
    const before = hpAt(p, t - 0.15), after = hpAt(p, t + 0.6);
    return before != null && after != null && after < before;
  };
  const muzzles = (tel.shots ?? []).filter(s => s.x1 == null).map(s => ({ ...s, shooter: s.by ? PB.get(s.by) : null }));
  const dist3 = (s, p, at, t) => {
    const dx = s.x1 - at.x, dy = s.y1 - at.y;
    const oz = s.z1 != null ? orientAt(p, t)?.z : null;
    if (s.z1 != null && oz != null) return { d: Math.hypot(dx, dy, s.z1 - oz * 100), is3d: true };
    return { d: Math.hypot(dx, dy), is3d: false };
  };
  const shots = (tel.shots ?? []).filter(s => s.x1 != null).map(s => ({ ...s, shooter: s.by ? PB.get(s.by) : null, outcome: 'miss', outcomeNote: null, hit: null, nearestM: null, targetTank: null }));
  const hits = r.hits.map(h => {
    const v = PB.get(h.victim), at = v && pos(v, h.t);
    const near = (h.how !== 'missile' && at || null) && shots.filter(s => {
      if (s.outcome === 'hit' || s.blocked || !s.shooter || s.shooter.team === v.team || Math.abs(s.end - h.t) > 0.6) return false;
      const { d, is3d } = dist3(s, v, at, h.t);
      return d <= (is3d ? 1800 : 1500);
    });
    const shot = near?.sort((a, b) => Math.abs(a.end - h.t) - Math.abs(b.end - h.t))[0] ?? null;
    if (shot && !(['kill', 'total'].includes(h.proof) && shot.by !== h.source)) { shot.outcome = 'hit'; shot.hit = h; shot.targetTank = v.name; shot.outcomeNote = `${num(h.amount)} dmg to ${nm(h.victim)}`; }
    // In the API `from` is the shooter's [x, y] and `source` the shooter's name. `src` is the name we settle on, `fromXY` the position.
    // The running damage totals (damage.py) settle most of them; a traced shell comes next, then the nearest enemy.
    const sure = h.exact || ['kill', 'total', 'likely'].includes(h.proof);
    return { ...h, shot: sure && shot && shot.by !== h.source ? null : shot, sure: h.exact || h.proof === 'total' || h.proof === 'kill', src: sure ? h.source : shot ? shot.by : h.source, fromXY: Array.isArray(h.from) ? h.from : null };
  });
  // How we know who did it, in a word or two before the name.
  const byWord = h => h.how === 'ram' ? 'rammed by' : h.how === 'missile' ? 'stuck missile from' : h.exact ? 'killed by' : h.sure ? 'hit by' : h.shot ? 'traced shell from' : 'likely from';
  const besideM = (s, foe) => { const at = pos(foe, s.end), o = orientAt(foe, s.end); return at ? offTankM(silhouettes?.[foe.code], o?.hull, at.x, at.y, o?.z != null ? o.z * 100 : null, s.x1, s.y1, s.z1) : null; };
  for (const s of shots) {
    if (s.outcome === 'hit') continue;
    const foes = P.filter(p => (p.died == null || p.died >= s.end - 0.2) && (!s.shooter || p.team !== s.shooter.team));
    let best = null, bestD = Infinity, best3d = false;
    for (const f of foes) {
      const at = pos(f, s.end); if (!at) continue;
      const { d, is3d } = dist3(s, f, at, s.end);
      if (d < bestD) { bestD = d; best = f; best3d = is3d; }
    }
    if (best && isFinite(bestD)) { s.nearestM = Math.round(bestD / 100); if (bestD <= 3500) s.targetTank = best.name; }
    const exactBlocked = !!s.blocked, rpcBlocked = exactBlocked || blockedTimes.some(bt => Math.abs(bt - s.end) <= 0.25);
    if (exactBlocked) {
      s.outcome = 'deflect'; if (best && bestD <= 3000) s.targetTank = best.name;
      s.outcomeNote = best && bestD <= 3000 ? `bounced off ${nm(best.name)} (exact shell blocked)` : 'blocked/bounced (exact shell RPC)';
    } else if (best && bestD <= (best3d ? 2000 : 1800) && hpDroppedNear(best, s.end)) {
      s.outcome = 'hit'; s.targetTank = best.name; s.outcomeNote = `connected near ${nm(best.name)} (${best3d ? '3D' : '2D'} est.)`;
    } else if (best && besideM(s, best) > 1) {
      s.outcome = 'miss'; s.outcomeNote = `stopped ${besideM(s, best).toFixed(1)} m short of or beside ${nm(best.name)}`;
    } else if (rpcBlocked) {
      s.outcome = 'deflect'; if (best && bestD <= 3000) s.targetTank = best.name;
      s.outcomeNote = best && bestD <= 2500 ? `bounced off ${nm(best.name)} (blocked RPC)` : 'blocked/bounced (blocked RPC)';
    } else if (best && bestD <= (best3d ? 1500 : 1400)) {
      s.outcome = 'deflect'; s.targetTank = best.name; s.outcomeNote = `stopped on ${nm(best.name)} with no HP loss (${best3d ? '3D' : '2D'} est.)`;
    } else {
      s.outcome = 'miss'; s.outcomeNote = s.nearestM != null ? `missed (nearest tank ${s.nearestM} m away${best3d ? ' in 3D' : ''})` : 'no hit recorded';
    }
  }
  // Estimate which part of a tank each shell hit or bounced off from the victim's hull angle,
  // incoming shell bearing, shooter height difference, and real track-hit cues.
  // Prefer uncapped, deduplicated cue_log Module.Track.Destruct (matching shots.py); fall back to legacy cues.track_hits.
  const trackHits = (() => {
    const cl = tel?.cue_log;
    if (cl?.ev?.length && cl.players?.length && cl.tags?.length) {
      return cl.ev
        .filter(ev => ev.length >= 3 && cl.tags[ev[2]] === 'Module.Track.Destruct' && cl.players[ev[1]])
        .map(ev => [ev[0], cl.players[ev[1]]]);
    }
    return tel?.cues?.track_hits ?? [];
  })();
  const impactOn = (target, t, fromX, fromY, shooter, impactZ = null, end1 = null) => {
    if (!target || fromX == null || fromY == null) return null;
    const ori = orientAt(target, t); if (!ori) return null;
    const at = pos(target, t); if (!at) return null;
    const relH = impactZ != null && ori.z != null ? +(impactZ / 100 - ori.z).toFixed(2) : null;
    const { part, panel, zone, rel, abs, plateAngle, usedTurret } = impactPanel(relH, target.tclass, ori.hull, ori.turret, at.x, at.y, fromX, fromY, turretCut(silhouettes?.[target.code], target.tclass));
    const trackHit = trackHits.some(([ct, cn]) => cn === target.name && Math.abs(ct - t) <= 0.45);
    const sOri = shooter ? orientAt(shooter, t) : null;
    const dz = sOri?.z != null && ori.z != null ? +(sOri.z - ori.z).toFixed(1) : null;
    const vert = dz != null && dz >= 6 ? 'from above' : dz != null && dz <= -6 ? 'from below' : null;
    const angleWord = plateAngle >= 32 ? 'steep angle' : plateAngle >= 18 ? 'angled' : 'straight on';
    const label = trackHit ? `Tracks (${zone.toLowerCase()})` : panel;
    return { part: trackHit ? 'lower' : part, panel: trackHit ? 'Tracks' : panel, zone, label, rel, abs, plateAngle, angleWord, trackHit, relH, spot: end1 && spotOn(end1[0] - at.x, end1[1] - at.y, ori.hull, usedTurret ? ori.turret : null, silhouettes?.[target.code]?.tx ?? 0), usedTurret, dz, vert, exactHull: !!ori.exact };
  };
  for (const s of shots) {
    if ((s.outcome === 'hit' || s.outcome === 'deflect') && s.targetTank) {
      s.impact = impactOn(PB.get(s.targetTank), s.end, s.x0, s.y0, s.shooter, s.z1 ?? null, [s.x1, s.y1]);
    }
  }
  // Also tag damage hits with the side struck when hull angle and shooter position are known.
  for (const h of hits) {
    if (h.victim && (h.src || h.fromXY)) {
      const vic = PB.get(h.victim), src = h.src ? PB.get(h.src) : null, sp = src ? pos(src, h.t) : h.fromXY ? { x: h.fromXY[0], y: h.fromXY[1] } : null;
      if (vic && sp) h.impact = impactOn(vic, h.t, sp.x, sp.y, src);
    }
  }
  // Abilities: auto-determine duration & keystone modifiers for Helio (Repulsor) and Tricera (Smokescreen).
  const KEYSTONE_FX = {
    'Repulsor Magnification': { scale: 1.35, note: 'Magnified ×1.35 radius (Repulsor Magnification)' },
    'Repulsor Galvanization': { scale: 1, note: '+50% energy gain while active (Repulsor Galvanization)' },
    'Smoke Wall Haste': { scale: 1, note: '+20% speed for unspotted allies near wall (Smoke Wall Haste)' },
    'Lingering Mist': { scale: 1, note: '−2 s spotted time while active (Lingering Mist)' },
  };
  const abilities = (tel.abilities ?? []).map(a => {
    const owner = a.player ? PB.get(a.player) : null;
    const baseDur = a.kind === 'bubble' ? (owner?.stats?.AbilityDuration ?? 15) : a.kind === 'smoke' ? (owner?.stats?.AbilityDuration ?? 25) : null;
    const exactEnd = a.end != null;
    const effEnd = exactEnd ? a.end : (baseDur != null ? Math.min(end, a.t + baseDur) : null);
    const dur = effEnd != null ? +(effEnd - a.t).toFixed(1) : null;
    const extraPts = a.kind === 'bubble' && exactEnd && baseDur ? Math.max(0, Math.min(4, Math.round((dur - baseDur) / 1.2))) : 0;
    const fx = owner?.keystone ? KEYSTONE_FX[owner.keystone] ?? null : null;
    return { ...a, owner, baseDur, end: effEnd, exactEnd, dur, extraPts, scale: a.kind === 'bubble' ? (fx?.scale ?? 1) : 1, keystoneNote: fx?.note ?? null };
  });
  const zoneUses = tel.zones ?? [];
  // Ability windows per tank. The game's own cues say exactly when a jet, cloak, siege mode, raised turret and the like start and end;
  // a bubble or smoke wall carries its own end. With no end cue a window is the ability's listed length (marked as an estimate).
  const terrapin = new Map((m.ability_impact?.terrapin ?? []).map(e => [e.player, e.casts_detail ?? []]));
  const cueEvents = new Map();
  { const c = tel.cue_log; if (c?.ev) for (const [at, pi, ti] of c.ev) { const tag = c.tags[ti] ?? ''; if (!tag.startsWith('CommanderAbilities.')) continue; const who = c.players[pi]; if (!cueEvents.has(who)) cueEvents.set(who, []); cueEvents.get(who).push([at, tag.slice(19)]); } }
  for (const p of P) {
    p.wins = abilityWindows(cueEvents.get(p.name) ?? [], end, p.keystone);
    const tc = terrapin.get(p.name);
    if (tc) for (const w of p.wins) if (w.kind === 'shell') { const c = tc.find(x => Math.abs(x.t - w.t0) < 1.5); if (c?.end != null && c.end > w.t0 + 2) { w.t1 = c.end; w.exact = true; } }
    for (const a of abilities) if (a.owner === p && (a.kind === 'bubble' || a.kind === 'smoke') && a.end != null) p.wins.push({ kind: a.kind, t0: a.t, t1: a.end, tForm: a.t, exact: a.exactEnd });
    p.wins.sort((x, y) => x.t0 - y.t0);
  }
  // Ikarus flights, for its height and attitude. Matches read since 0.6 have them in full; older ones only heights twice a second.
  {
    const land = fullElev?.points?.length ? fullElev : tel.elevation, c = land?.cell_cm ?? 500, cells = new Map((land?.points ?? []).map(q => [`${Math.round(q[0] / c)}|${Math.round(q[1] / c)}`, q[2]]));
    const above = r => { const i = Math.round(r[1] / c), j = Math.round(r[2] / c); for (let k = 0; k <= 4; k++) for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) { const z = Math.max(Math.abs(a), Math.abs(b)) === k ? cells.get(`${i + a}|${j + b}`) : null; if (z != null) return r[3] - z; } return null; };
    for (const p of P) {
      if (p.code !== 'Vtol') continue;
      const exact = tel.flights?.[p.name]?.map(q => [q[0], q[1], q[2], q[3] / 100, q[4], q[5], q[6]]), rough = flightRows(p.ori, t => groundPos(p, t)), found = flightsOf(p.wins, exact ? fillGaps(exact, rough) : rough, above);
      for (const F of found) if (!F.win.exact) F.win.t1 = F.land;   // no cue ended it: it is a plane until it is down
      p.flights = found; p.flightPath = exact ? found : null;
    }
  }
  const mines = tel.mines ?? [], missiles = tel.missiles ?? [], burns = tel.burns ?? [], gloms = tel.gloms ?? [];
  for (const p of P) p.blocks = tel.shell_blocks?.[p.name] ?? null;
  // Explosions: every tank that died, and every stuck missile that was set off, where the tank it sat on was by then.
  const blasts = [
    ...P.filter(p => p.died != null).map(p => ({ p, at: p.death?.x != null ? p.death : pos(p, p.died - 0.05) ?? pos(p, p.died - 1.5) })).filter(q => q.at).map(({ p, at }) => ({ kind: 'death', t: p.died, x: at.x, y: at.y, r: BLAST.death })),
    ...gloms.filter(q => q.popped && q.end != null).map(q => { const at = (q.on && PB.get(q.on) && pos(PB.get(q.on), q.end)) || q; return { kind: 'glom', t: q.end, x: at.x, y: at.y, r: BLAST.glom, up: 2 }; }),
  ].sort((a, b) => a.t - b.t);
  for (const p of P) if (p.me) p.comps = groupComponents(tel.component_events?.[p.name]);
  // What a tank's ability is doing at t, for the team list: a window from the cues, else a cast just now.
  // What a cast costs right now: Atlas's Second Sense halves it while Atlas is spotted.
  const costAt = (p, t) => p.en?.cost ? p.en.cost * (p.keystone === 'Second Sense' && p.line && inWindow(p.line.spotted, t) ? .5 : 1) : 0;
  const castTimes = p => { const all = [...castsOf(p), ...(p.wins ?? []).map(w => w.t0)].sort((a, b) => a - b); return all.filter((t, i) => !i || t - all[i - 1] > 1.2); };
  const abilityNow = (p, t) => {
    const w = windowAt(p.wins, t);
    if (w) {
      const fx = ABILITY_FX[w.kind], left = w.t1 - t, long = w.t1 - w.t0 > 3.5;
      return { kind: w.kind, color: fx.color, text: long ? `${fx.short} ${w.exact || w.kind === 'bubble' || w.kind === 'smoke' ? '' : '~'}${Math.max(1, Math.ceil(left))}s` : fx.short, title: `${fx.label}${long ? `, ${w.exact ? '' : 'about '}${Math.max(1, Math.ceil(left))} s left${w.exact ? '' : ' (estimated)'}` : ''}` };
    }
    const cast = castsOf(p).some(c => c <= t && t - c < 2.5);
    return cast ? { kind: 'cast', color: '#93c5fd', text: p.ability ?? 'Ability', title: `${p.ability ?? 'Ability'} used just now` } : null;
  };

  // ---------- The viewer ----------
  const saved = prefs();
  const view = { hidden: new Set(), layer: 'replay', who: 'all', shots: saved.shots ?? true, abilities: saved.abilities ?? true, zones: saved.zones ?? true, spotting: saved.spotting ?? false, spotLines: saved.spotLines ?? true,
    depth: saved.depth ?? false, aimLines: saved.aimLines ?? false, crits: saved.crits ?? true, relief: saved.relief ?? true, trueSize: saved.trueSize ?? false, marks: saved.marks ?? true,
    actionCam: saved.actionCam ?? true, replayTips: saved.replayTips ?? false, skipOpening: saved.skipOpening ?? false,
    labels: saved.labels ?? 'tank', speed: saved.speed ?? 2, focus: null, follow: null, you: YOU };   // follow: the player the camera is locked on
  const cam = { z: 1, ox: 0, oy: 0 };
  let pinned = null;  // clicked item popup: { kind, data, wx, wy }
  const remember = () => savePrefs({ shots: view.shots, abilities: view.abilities, zones: view.zones, spotting: view.spotting, spotLines: view.spotLines, depth: view.depth, aimLines: view.aimLines, crits: view.crits, relief: view.relief, trueSize: view.trueSize, marks: view.marks, actionCam: view.actionCam, replayTips: view.replayTips, skipOpening: view.skipOpening, labels: view.labels, speed: view.speed });
  const image = m.fit && await loadImage(m.fit.image);
  const canvas = el('canvas', { role: 'img', 'aria-label': 'The match on the map', tabindex: 0 }), time = el('span', { class: 'num clock' });
  const slider = el('input', { type: 'range', min: 0, max: end, step: 0.1, value: 0, 'aria-label': 'Match time' });
  const popup = el('div', { class: 'mv-popup', hidden: true, role: 'dialog', 'aria-label': 'Selected map detail' });
  const actionCamEl = el('div', { class: 'mv-acam', role: 'region', 'aria-label': 'Shot impact Action Cam', 'aria-hidden': 'true' });
  const tipToastEl = el('div', { class: 'mv-tip-toast', hidden: true, role: 'status', 'aria-live': 'polite' });
  const momentBar = el('div', { class: 'mv-moment-bar', hidden: true, 'aria-hidden': 'true' });
  const zoomOutBtn = el('button', { class: 'act ghost small', type: 'button', title: 'Zoom out', 'aria-label': 'Zoom out' }, '−');
  const zoomLabel = el('span', { class: 'num mv-zlabel' }, '1.0×');
  const zoomInBtn = el('button', { class: 'act ghost small', type: 'button', title: 'Zoom in', 'aria-label': 'Zoom in' }, '+');
  const zoomResetBtn = el('button', { class: 'act ghost small', type: 'button', hidden: true, title: 'Reset zoom (double-click map)' }, 'Reset');
  const fullBtn = el('button', { class: 'act ghost small mv-fs-btn', type: 'button', title: 'Full screen map view (Esc to leave)', 'aria-label': 'Full screen map view', onclick: () => {
    const target = document.querySelector('.mv-viewer') ?? canvas.parentElement;
    if (document.fullscreenElement) document.exitFullscreen(); else target?.requestFullscreen?.();
  } }, '⛶ Full screen');
  const syncFsBtn = () => { const full = !!document.fullscreenElement; fullBtn.textContent = full ? 'Exit full screen' : '⛶ Full screen'; if (full || V) requestAnimationFrame(() => redraw(true)); };
  document.addEventListener('fullscreenchange', syncFsBtn);
  const showAllBtn = el('button', { class: 'act ghost small', type: 'button', hidden: true, title: 'Show every player again', onclick: () => { view.hidden.clear(); document.querySelectorAll('.mv-row.hidden').forEach(r => r.classList.remove('hidden')); showAllBtn.hidden = true; sideKey = -1; heatKey = null; render(); } }, 'Show everyone');
  const zoomBox = el('span', { class: 'mv-zoom', role: 'group', 'aria-label': 'Map zoom' }, zoomOutBtn, zoomLabel, zoomInBtn, zoomResetBtn, fullBtn, showAllBtn);
  const routes = P.map(p => p.track.map(q => [q[1], q[2]]));
  const allPoints = [...routes.flat(), ...m.deaths.filter(d => d.x != null).map(d => [d.x, d.y])];
  let V = null, spots = [], now = 0, raf = 0, lastFrame = 0, heatKey = null, collecting = false;
  // While the 3D camera is being dragged or the height slider moved, the ground is drawn at half detail; a moment after it stops it is redrawn in full.
  let isoBusy = false, isoSettle = 0, frameMs = 0;
  const busyIso = ms => { isoBusy = true; clearTimeout(isoSettle); isoSettle = setTimeout(() => { isoBusy = false; render(); }, ms); };
  const mark = s => { if (collecting) spots.push(s); };
  const ctx = canvas.getContext('2d');

  const clampCam = () => {
    cam.z = clamp(cam.z, 1, 24);
    if (!V || cam.z <= 1.001) { cam.z = 1; cam.ox = 0; cam.oy = 0; return; }
    const mx = (V.w * (cam.z - 1)) / 2, my = (V.h * (cam.z - 1)) / 2;
    cam.ox = clamp(cam.ox, -mx, mx); cam.oy = clamp(cam.oy, -my, my);
  };
  const updateZoomUI = () => {
    const iso = view.layer === 'iso', zz = iso ? isoCam.zoom : cam.z;
    zoomLabel.textContent = `${zz.toFixed(1)}×`;
    zoomResetBtn.hidden = iso ? !isoMoved() : cam.z <= 1.001;
    canvas.style.cursor = iso || cam.z > 1.001 ? 'grab' : 'default';
  };
  const zoomAt = (factor, sx, sy) => {
    if (!V) return;
    const prevZ = cam.z, nextZ = clamp(prevZ * factor, 1, 24);
    if (Math.abs(nextZ - prevZ) < 0.001) return;
    const cx = view.follow ? V.w / 2 : sx ?? V.w / 2, cy = view.follow ? V.h / 2 : sy ?? V.h / 2;
    const bx = (cx - V.w / 2 - cam.ox) / prevZ, by = (cy - V.h / 2 - cam.oy) / prevZ;
    cam.z = nextZ; cam.ox = cx - V.w / 2 - bx * nextZ; cam.oy = cy - V.h / 2 - by * nextZ;
    clampCam(); heatKey = null; updateZoomUI(); render();
  };
  const resetZoom = () => { view.follow = null; cam.z = 1; cam.ox = 0; cam.oy = 0; heatKey = null; updateZoomUI(); render(); };
  const camView = (base, { z, ox, oy } = cam) => {
    if (z <= 1.001) return base;
    const at = (wx, wy) => {
      const [bx, by] = base.at(wx, wy);
      return [base.w / 2 + (bx - base.w / 2) * z + ox, base.h / 2 + (by - base.h / 2) * z + oy];
    };
    return { ...base, k: base.k * z, at, z, ox, oy };
  };
  // Following a tank: where the camera looks at time t (it stays on the wreck), and the map offset that centres it.
  const levelOf = (name, t) => { const p = PB.get(name); return p ? orientAt(p, t)?.z ?? null : null; };   // the height it was recorded at: on a bridge or under it
  const followPoint = (name, t) => {
    const p = PB.get(name); if (!p) return null; const stop = p.died != null ? Math.max(0, p.died - .05) : end; const seen = steadyPoint(u => where(p, clamp(u, 0, stop)), Math.min(t, stop)); if (seen || !p.track.length) return seen;
    const q = p.track.findLast(x => x[0] <= t) ?? p.track[0]; return { x: q[1], y: q[2] };   // out of sight: where it was last, or will first be, seen
  };
  const centred = (base, z, at, shift = 0) => { const [bx, by] = base.at(at.x, at.y), mx = base.w * (z - 1) / 2, my = base.h * (z - 1) / 2; return { z, ox: clamp(-(bx - base.w / 2) * z + shift, -mx, mx), oy: clamp(-(by - base.h / 2) * z, -my, my) }; };
  const FOLLOW_ZOOM = 3.2, followZoom = z => (z > 1.5 ? z : FOLLOW_ZOOM);
  const followChip = el('button', { class: 'mv-follow', type: 'button', hidden: true, title: 'Let go of this tank (F)', onclick: () => setFollow(null) });
  function setFollow(name) {
    view.follow = name; followChip.hidden = !name;
    if (name) {
      view.focus = name; const p = PB.get(name);
      followChip.replaceChildren('Following ', Object.assign(document.createElement('b'), { textContent: p.me ? YOU : p.name }), ` · ${p.tank} ×`);
      if (view.layer === 'iso') isoCam.zoom = followZoom(isoCam.zoom); else cam.z = followZoom(cam.z);
    }
    if (!(pinned?.tank && (!name || pinned.tank.name === name))) closePopup();   // the followed tank's own card may stay open
    sideKey = -1; heatKey = null; updateZoomUI(); render();
  }
  const aimFollow = t => {
    followChip.hidden = !view.follow; if (!view.follow) return;
    const at = followPoint(view.follow, t); if (!at) return;
    const shift = pinned?.tank?.name === view.follow ? -(popup.offsetWidth + 8) / 2 : 0;   // the open card covers the right side
    if (view.layer === 'iso') { const land = ensureIso(); if (land) { const F = flightNow(PB.get(view.follow)?.flights, t); Object.assign(isoCam, panTo(land, isoCam, V.w, V.h, at.x, at.y, F ? flightHeight(F, t, land.sampleZ(at.x, at.y), land.sampleZ) : land.sampleZ(at.x, at.y, levelOf(view.follow, t)))); isoCam.panX += shift; } } else Object.assign(cam, centred(V, cam.z, at, shift));
  };

  // The map picture, squares and routes, drawn once per size.
  const makeView = (w, h, ratio) => {
    const base = el('canvas'), v = plot(base, allPoints, m.fit, image, { w, h, ratio: Math.max(ratio, Math.min(4, 1600 / Math.min(w, h))) });   // kept big enough that zooming in shows the picture's own detail
    drawRoutes(v, routes); if (v.pictured) drawSquares(v, m.fit, Math.max(10, Math.min(13, w / 70)));
    return { ...v, base, ratio };
  };
  const rebuild = () => {
    const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    V = makeView(w, h, ratio); canvas.width = w * ratio; canvas.height = h * ratio; heatKey = null;
  };

  image?.finer?.then(sharp => { if (sharp && V) { rebuild(); render(); } });   // the page is up with the plain picture; the sharper one takes its place when it is unpacked

  const family = getComputedStyle(document.body).fontFamily;   // read once: asking on every frame makes the browser lay the page out again
  const font = (g, px, weight = 500) => { g.font = `${weight} ${px}px ${family}`; };
  const ring = (g, x, y, rad, stroke, width = 2, alpha = 1, dash) => { g.globalAlpha = alpha; g.lineWidth = width; g.strokeStyle = stroke; g.setLineDash(dash ?? []); g.beginPath(); g.arc(x, y, rad, 0, 7); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; };
  const line = (g, a, b, stroke, width, alpha, dash) => { g.globalAlpha = alpha; g.lineWidth = width; g.strokeStyle = stroke; g.setLineDash(dash ?? []); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; };

  // The depth map: ground height from where tanks actually drove, in one cached picture in world space.
  // It is built once per match (not per size or zoom) and drawn through the view's own transform, so
  // resizing and zooming only re-draw one image. Cells nobody drove near stay clear instead of guessed.
  const elev = fullElev?.points?.length ? fullElev : (tel.elevation ?? null);
  let topo;   // undefined = not built yet, null = no data
  function buildTopo() {
    if (!elev?.points?.length) return null;
    const f = m.fit, pts = elev.points;
    let box;
    if (f) box = [-f.x * f.size, -f.y * f.size, (1 - f.x) * f.size, (1 - f.y) * f.size];
    else { let [a, b, c, d] = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, y] of pts) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } box = [a - 500, b - 500, c + 500, d + 500]; }
    const R = depthRaster(pts, elev.cell_cm ?? 500, box), UP = Math.max(2, Math.min(5, Math.floor(1000 / R.n))), W = R.n * UP;
    const zMin = elev.z_min, zSpan = Math.max(1, elev.z_max - zMin), at = (arr, x, y) => {   // bilinear lookup at fractional cell coordinates
      const gx = clamp(x / UP - 0.5, 0, R.n - 1.001), gy = clamp(y / UP - 0.5, 0, R.n - 1.001), i0 = Math.floor(gx), j0 = Math.floor(gy), fx = gx - i0, fy = gy - j0, k = j0 * R.n + i0;
      return lerp(lerp(arr[k], arr[k + 1], fx), lerp(arr[k + R.n], arr[k + R.n + 1], fx), fy);
    };
    const zf = new Float32Array(R.z.length); for (let k = 0; k < zf.length; k++) zf[k] = Number.isNaN(R.z[k]) ? (elev.z_min + elev.z_max) / 2 : R.z[k];
    const Z = new Float32Array(W * W), A = new Float32Array(W * W);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { Z[y * W + x] = at(zf, x, y); A[y * W + x] = at(R.cover, x, y); }
    const off = el('canvas', { width: W, height: W }), og = off.getContext('2d'), img = og.createImageData(W, W), d = img.data, bands = 12;
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x, cov = clamp((A[k] - 0.12) / 0.4, 0, 1); if (cov <= 0) continue;
      const z = Z[k], zx = Z[k + (x + 1 < W ? 1 : 0)] - Z[k - (x > 0 ? 1 : 0)], zy = Z[k + (y + 1 < W ? W : 0)] - Z[k - (y > 0 ? W : 0)];
      const f = clamp((z - zMin) / zSpan, 0, 1), gradN = Math.hypot(zx, zy) / 2 / zSpan;
      const shade = clamp(1 - (zx + zy) / 2 / zSpan * 90, 0.8, 1.22);
      const [r, g2, b, a] = depthColor(f), level = f * bands, near = Math.round(level), major = near % 3 === 0;
      const line = clamp(1 - Math.abs(level - near) / Math.max(0.05, gradN * bands * 1.1), 0, 1) * (major ? 0.6 : 0.26);
      const p4 = k * 4, lr = lerp(200, 255, f), lg = lerp(225, 236, f), lb = lerp(255, 200, f);
      d[p4] = lerp(clamp(r * shade, 0, 255), lr, line); d[p4 + 1] = lerp(clamp(g2 * shade, 0, 255), lg, line); d[p4 + 2] = lerp(clamp(b * shade, 0, 255), lb, line);
      d[p4 + 3] = Math.max(a, line * 200) * cov;
    }
    og.putImageData(img, 0, 0);
    return { canvas: off, box, size: R.n * R.step };
  }
  function drawDepthMap(g, v) {
    if (topo === undefined) topo = buildTopo();
    if (!topo) return;
    const [ax, ay] = v.at(topo.box[0], topo.box[1]), side = topo.size * v.k;
    g.save(); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(topo.canvas, ax, ay, side, side); g.restore();
  }
  function drawAimLines(g, v, t) {
    for (const p of P) {
      if (p.died != null && t >= p.died) continue;
      const ori = orientAt(p, t), here = pos(p, t);
      if (!ori || ori.turret == null || !here) continue;
      const [x, y] = v.at(here.x, here.y), lock = aimTarget(p, t);
      if (lock) {
        const there = pos(lock.target, t); if (!there) continue;
        const [tx, ty] = v.at(there.x, there.y), c = color(p);
        line(g, [x, y], [tx, ty], c, 1.8, .78);
        ring(g, tx, ty, 11, c, 1.5, .85, [3, 3]);
      } else {
        const rad = ori.turret * Math.PI / 180, len = Math.min(26000 * v.k, 120 * Math.sqrt(v.z ?? 1));
        line(g, [x, y], [x + Math.cos(rad) * len, y + Math.sin(rad) * len], color(p), 1, .28, [4, 5]);
      }
    }
  }
  function drawTaking(g, v, t) {   // over the tanks: how far whoever is on a zone has got
    for (const z of tel.zone_sites ?? []) { const now = zoneAt(z, zoneUses, tel.zone_captures, t); if (now.state === 'taking') drawZone(g, ...v.at(z.x, z.y), z.kind, ZONE[z.kind]?.[0] ?? '#fff', now, { ring: Math.max(17, 700 * v.k) }); }
  }
  function drawZones(g, v, t) {
    for (const z of tel.zone_sites ?? []) {
      const [x, y] = v.at(z.x, z.y), [c] = ZONE[z.kind] ?? ['#fff'];
      drawZone(g, x, y, z.kind, c, zoneAt(z, zoneUses, tel.zone_captures, t), { ground: C.ground });
      for (const u of zoneUses) if (u.kind === z.kind && u.x === z.x && u.y === z.y && u.t <= t && t - u.t < 4) ring(g, x, y, 9 + (t - u.t) * 6, c, 2, 1 - (t - u.t) / 4);
    }
  }
  function drawAbilities(g, v, t) {
    for (const b of burns) {
      if (t < b.t || (b.end != null && t > b.end)) continue;
      const [x, y] = v.at(b.x, b.y); drawBurn(g, x, y, (b.radius ?? 1200) * v.k, t - b.t, b.end == null ? null : b.end - t, 1, b.t);
      mark({ px: x, py: y, ability: { kind: 'burn', t: b.t, x: b.x, y: b.y, end: b.end, exactEnd: b.end != null, dur: b.end == null ? null : +(b.end - b.t).toFixed(1), owner: PB.get(b.player) } });
    }
    for (const a of abilities) {
      if (a.t > t) continue;
      const [x, y] = v.at(a.x, a.y), c = a.owner ? color(a.owner) : C.soft, age = t - a.t;
      if (a.kind === 'bubble' && a.end != null && t <= a.end) {
        // A dome that grows as it ages, in world units.
        const r0 = Math.max(4, bubbleRadius(age, a.scale) * v.k), fade = Math.min(1, (a.end - t) / 1.5);
        const gr = g.createRadialGradient(x, y, r0 * .1, x, y, r0); gr.addColorStop(0, 'rgba(221,214,254,.10)'); gr.addColorStop(.75, 'rgba(150,132,250,.23)'); gr.addColorStop(1, 'rgba(124,98,240,.5)');
        g.globalAlpha = fade; g.fillStyle = gr; g.beginPath(); g.arc(x, y, r0, 0, 7); g.fill(); g.globalAlpha = 1;
        ring(g, x, y, r0, '#b8acfd', 2.4, .95 * fade); ring(g, x, y, r0 + 3, c, 1.4, .8 * fade, [4, 3]);
        ring(g, x, y, r0 * (age % 1), '#ddd6fe', 1.3, .6 * (1 - age % 1) * fade);   // it pulses once a second
        if (age >= 12) { font(g, Math.max(9.5, Math.min(11, v.w / 88)), 700); g.textAlign = 'center'; const txt = `bubble ${Math.max(0, Math.ceil(a.end - t))}s`; g.lineWidth = 3; g.strokeStyle = 'rgba(6,24,38,.85)'; g.strokeText(txt, x, y - r0 - 5); g.fillStyle = '#ddd6fe'; g.fillText(txt, x, y - r0 - 5); g.textAlign = 'left'; }
        mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'smoke' && t <= (a.end ?? end)) {
        const left = (a.end ?? end) - t, fade = left < 3 ? Math.max(.25, left / 3) : 1, puff = Math.min(1, age / 1.2);
        // A thin wall across the way it faces: place, facing and time are exact, its length is an estimate.
        // Without a facing in the replay it is a dashed circle: somewhere across it.
        const rad = ((a.yaw ?? 0) + 90) * Math.PI / 180, half = Math.max(11, SMOKE_WALL.long * 50 * v.k) * (0.3 + 0.7 * puff), dx = Math.cos(rad) * half, dy = Math.sin(rad) * half;
        g.save(); g.lineCap = 'round';
        if (a.yaw == null) { g.globalAlpha = .16 * fade; g.fillStyle = '#e8eef5'; g.beginPath(); g.arc(x, y, half, 0, 7); g.fill(); g.setLineDash([5, 5]); ring(g, x, y, half, '#e8eef5', 1.8, .85 * fade); g.restore(); mark({ px: x, py: y, ability: a }); continue; }
        line(g, [x - dx, y - dy], [x + dx, y + dy], '#0b1216', 8, .6 * fade); line(g, [x - dx, y - dy], [x + dx, y + dy], '#e8eef5', 5, .92 * fade); line(g, [x - dx, y - dy], [x + dx, y + dy], c, 1.4, .95 * fade);
        g.restore(); mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'ramp' && stands(a, t)) {
        // Where it stands and which way it throws tanks are exact; its size is an estimate.
        const s = Math.max(RAMP.long * 100 * v.k, 13), w = s * RAMP.wide / RAMP.long, fade = 1;
        g.save(); g.globalAlpha = fade; g.translate(x, y); if (age < 1.2) ring(g, 0, 0, s * (.8 + age), c, 2, 1 - age / 1.2);
        if (a.yaw == null) { ring(g, 0, 0, s * .6, ABILITY_FX.ramp.color, 2, fade); }
        else {
          g.globalAlpha = fade; g.rotate(a.yaw * Math.PI / 180); g.fillStyle = 'rgba(15,20,24,.85)'; g.strokeStyle = c; g.lineWidth = 1.6; g.beginPath(); g.rect(-s / 2, -w / 2, s, w); g.fill(); g.stroke();
          g.strokeStyle = ABILITY_FX.ramp.color; g.lineWidth = Math.max(1.4, s * .09); g.lineJoin = 'round'; for (const u of [-.3, 0, .3]) { g.beginPath(); g.moveTo(s * (u - .1), -w * .3); g.lineTo(s * (u + .1), 0); g.lineTo(s * (u - .1), w * .3); g.stroke(); }
        }
        g.restore(); mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'wall' && stands(a, t)) {
        // It runs along its yaw. Drawn to size, but never too thin to see.
        const s = Math.max(WALL.long * 100 * v.k, 11), w = Math.max(WALL.thick * 100 * v.k, 3.4);
        g.save(); g.translate(x, y); if (age < 1.2) ring(g, 0, 0, s * (.6 + age), c, 2, 1 - age / 1.2);
        if (a.yaw != null) g.rotate(a.yaw * Math.PI / 180); g.fillStyle = '#d6d3d1'; g.strokeStyle = 'rgba(0,0,0,.8)'; g.lineWidth = 1; g.beginPath(); g.rect(-s / 2, -w / 2, s, w); g.fill(); g.stroke();
        g.strokeStyle = c; g.lineWidth = Math.max(1.3, w * .4); g.beginPath(); g.moveTo(-s / 2 + 1, 0); g.lineTo(s / 2 - 1, 0); g.stroke();
        g.restore(); mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'bush' && (a.end == null || t <= a.end + BUSH_BURNS)) {
        const r = Math.max(4.5, 330 * v.k); if (x < -r || x > v.w + r || y < -r || y > v.h + r) continue;
        drawBush(g, x, y, r, age, a.end != null && t > a.end ? t - a.end : null); mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'spot_pulse' && t <= (a.end ?? a.t + 3)) {
        const span = (a.end ?? a.t + 3) - a.t;
        ring(g, x, y, 5 + 18 * (age / span), '#22d3ee', 2, .9 * (1 - age / span)); ring(g, x, y, 3 + 11 * (age / span), '#a5f3fc', 1.2, .6 * (1 - age / span)); dot(g, x, y, 3, '#22d3ee'); mark({ px: x, py: y, ability: a });
      } else if (a.kind === 'mortar' && age < 3.2) {
        // The bomb's flight is not in the replay: a dashed guide from its owner to where it was first seen, and a ring there.
        const o = a.owner && pos(a.owner, a.t), fd = 1 - age / 3.2;
        if (o) { const [ox, oy] = v.at(o.x, o.y), mx = (ox + x) / 2, my = (oy + y) / 2 - Math.hypot(x - ox, y - oy) * .18; g.globalAlpha = .7 * fd; g.strokeStyle = '#fb923c'; g.lineWidth = 1.5; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(ox, oy); g.quadraticCurveTo(mx, my, x, y); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
        ring(g, x, y, 5 + 16 * (age / 3.2), '#fb923c', 2.4, fd); ring(g, x, y, 3 + 8 * (age / 3.2), '#fde68a', 1.5, fd); dot(g, x, y, 3, '#fb923c'); mark({ px: x, py: y, ability: a });
      }
    }
    // Mines: a small dark marker with a blinking light. The replay lists where each was dropped but not when it went off, so they stay for the 90 s the game keeps them armed (estimated).
    for (let n = 0; n < mines.length; n++) {
      const mn = mines[n], age = t - mn.t; if (age < .4 || age > 90 || mn.x == null) continue;
      const [x, y] = v.at(mn.x, mn.y), own = mn.owner && PB.get(mn.owner), fade = clamp((90 - age) / 10, .3, 1), blink = .5 + .5 * Math.sin(t * 6 + n);
      g.globalAlpha = fade; g.fillStyle = '#1f2937'; g.strokeStyle = own ? color(own) : '#ef4444'; g.lineWidth = 1.4; g.beginPath(); g.moveTo(x, y - 3.6); g.lineTo(x + 3.6, y); g.lineTo(x, y + 3.6); g.lineTo(x - 3.6, y); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = `rgba(239,68,68,${(.4 + .6 * blink).toFixed(2)})`; g.beginPath(); g.arc(x, y, 1.3, 0, 7); g.fill(); g.globalAlpha = 1;
      mark({ px: x, py: y, ability: { kind: 'mines', t: mn.t, x: mn.x, y: mn.y, owner: own || null, end: mn.t + 90, estimated: true } });
    }
    // Missiles: a bright head with a fading trail. One that lands sticks, and only goes off when something sets it off.
    for (const ms of missiles) {
      if (t < ms.t || t > ms.end) continue;
      const a0 = v.at(ms.x0, ms.y0), a1 = v.at(ms.x1, ms.y1), fr = clamp((t - ms.t) / Math.max(.3, ms.end - ms.t), 0, 1), at = u => [lerp(a0[0], a1[0], u), lerp(a0[1], a1[1], u)];
      {
        const u0 = Math.max(0, fr - .4); for (let n = 0; n < 6; n++) line(g, at(lerp(u0, fr, n / 6)), at(lerp(u0, fr, (n + 1) / 6)), '#fb923c', 1 + 2.4 * (n + 1) / 6, .15 + .8 * (n + 1) / 6);
        const hd = at(fr); dot(g, hd[0], hd[1], 2.4, '#fff7ed');
      }
    }
  }
  // High-damage threshold: top ~30% of hits in this match (at least 220 dmg) or any kill shot.
  const dmgVals = hits.map(h => h.amount).filter(v => v > 0).sort((a, b) => a - b);
  const highDmgCutoff = Math.max(220, dmgVals.length ? dmgVals[Math.floor(dmgVals.length * 0.7)] : 220);
  const isBigShot = s => (s.hit?.amount ?? 0) >= highDmgCutoff || !!s.hit?.exact;
  const REC = '#c4b5fd';
  // The marks tracks leave on the ground for a few seconds.
  function drawMarks(g, v, t) {
    const perM = tankPx(v.k * 100); g.save();
    for (const p of P) {
      if (view.hidden.has(p.name) || !TRACKED.has(p.code) || !p.track?.length || (p.died != null && t > p.died + 14)) continue;
      drawTrackMarks(g, trackMarks(p.track, t, { flown: (p.flights ?? []).map(F => [F.t0, F.t1]) }), t, v.at, (silhouettes?.[p.code]?.W ?? 2.2) * .8 * perM / v.k, clamp(perM * .45, 1, 9));
    }
    g.restore();
  }
  // Missiles stuck to a tank ride along with it, so they are drawn over the tanks.
  function drawGloms(g, v, t) {
    for (const q of gloms) {
      if (t < q.t || (q.end != null && t >= q.end)) continue;
      const on = q.on && PB.get(q.on), at = on ? pos(on, t) : q; if (!at || (on?.died != null && t >= on.died)) continue;
      const [x, y] = v.at(at.x, at.y); drawGlom(g, x, y, t, q.t); mark({ px: x, py: y, ability: { kind: 'glom', t: q.t, x: at.x, y: at.y, end: q.end, popped: q.popped, on, owner: PB.get(q.owner) } });
    }
  }
  function drawShots(g, v, t, only = null) {
    // The recorder's shots the replay shows only as a muzzle flash: a ring at the gun and a short tick along the turret's aim.
    for (const s of muzzles) {
      if (s.t > t || t - s.t > SHOT_TAIL) continue;
      const fade = 1 - (t - s.t) / SHOT_TAIL, [x, y] = v.at(s.x0, s.y0);
      ring(g, x, y, 6 + 10 * (1 - fade), REC, 2, fade);
      if (s.az != null) { const a = s.az * Math.PI / 180, L = 34; line(g, [x, y], [x + Math.cos(a) * L, y + Math.sin(a) * L], REC, 2, .9 * fade, [4, 3]); }
    }
    for (const s of shots) {
      if (s.t > t || t > s.end + TRACER.linger || (only && !only.shot(s))) continue;
      const c = s.shooter ? color(s.shooter) : C.soft, start = v.at(s.x0, s.y0), stop = v.at(s.x1, s.y1);
      const f = s.end > s.t ? clamp((t - s.t) / (s.end - s.t), 0, 1) : 1, landed = t >= s.end, since = t - s.end;
      const tail = tracerFade(since), fade = tail.path, at = u => [lerp(start[0], stop[0], u), lerp(start[1], stop[1], u)], head = at(f);
      const isHit = s.outcome === 'hit', isDef = s.outcome === 'deflect', big = isBigShot(s);
      const glow = isHit ? (big ? '#fbbf24' : '#f97316') : isDef ? '#fbbf24' : '#94a3b8', core = isHit ? '#fff7ed' : isDef ? '#fefce8' : '#e2e8f0';
      const gun = s.shooter && pos(s.shooter, s.t);
      if (s.rec) ring(g, start[0], start[1], 5, REC, 1.6, fade);
      if (gun) line(g, v.at(gun.x, gun.y), start, c, isHit ? 1.8 : 1.2, (isHit ? .65 : isDef ? .5 : .3) * fade, s.exact ? null : [4, 4]);
      // The whole path lingers and fades, so a shell that flew for a tenth of a second can still be seen.
      line(g, start, landed ? stop : head, isHit ? '#fb7185' : isDef ? '#e2e8f0' : c, isHit ? 2.2 : 1.4, (isHit ? .75 : isDef ? .6 : .4) * fade, isDef ? [5, 3] : isHit ? null : [2, 4]);
      // The tracer: a bright head with a short trail that thickens toward it.
      const u1 = landed ? 1 : f, u0 = Math.max(0, u1 - (landed ? .4 * tail.streak : .4));
      if (u1 > u0) for (let n = 0; n < 6; n++) {
        const a0 = at(lerp(u0, u1, n / 6)), a1 = at(lerp(u0, u1, (n + 1) / 6)), k = (n + 1) / 6, al = (.15 + .85 * k) * (s.outcome === 'miss' ? .8 : 1);
        line(g, a0, a1, glow, (big ? 7 : 5.5) * k, al * .55); line(g, a0, a1, core, (big ? 3.4 : 2.4) * k, al);
      }
      if (!landed) { const gr = g.createRadialGradient(head[0], head[1], 0, head[0], head[1], 8); gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(.4, isHit ? 'rgba(251,146,60,.55)' : 'rgba(250,204,21,.4)'); gr.addColorStop(1, 'rgba(251,146,60,0)'); g.fillStyle = gr; g.beginPath(); g.arc(head[0], head[1], 8, 0, 7); g.fill(); }
      if (t - s.t < .2) { const m = 1 - (t - s.t) / .2, r = 9 * m + 3, gr = g.createRadialGradient(start[0], start[1], 0, start[0], start[1], r); gr.addColorStop(0, `rgba(255,251,235,${m.toFixed(2)})`); gr.addColorStop(1, 'rgba(253,186,116,0)'); g.fillStyle = gr; g.beginPath(); g.arc(start[0], start[1], r, 0, 7); g.fill(); }
      if (landed) {
        const q = clamp(since / .8, 0, 1), sparks = (n, len, up, col) => {
          g.lineWidth = 1.6; g.strokeStyle = col; g.globalAlpha = 1 - q;
          for (let i = 0; i < n; i++) { const a = hashf(s.t, i) * 6.283, sp = (len + len * hashf(s.t, i + 9)) * (.3 + q), dx = Math.cos(a) * sp, dy = Math.sin(a) * sp * .8 - up * 10 * q; g.beginPath(); g.moveTo(stop[0] + dx * .55, stop[1] + dy * .55); g.lineTo(stop[0] + dx, stop[1] + dy); g.stroke(); }
          g.globalAlpha = 1;
        };
        if (isHit) {
          const r = (big ? 17 : 12) * (.5 + q), gr = g.createRadialGradient(stop[0], stop[1], 0, stop[0], stop[1], r);
          gr.addColorStop(0, `rgba(255,255,255,${(1 - q).toFixed(2)})`); gr.addColorStop(.45, `rgba(249,115,22,${(.8 * (1 - q)).toFixed(2)})`); gr.addColorStop(1, 'rgba(239,68,68,0)');
          g.fillStyle = gr; g.beginPath(); g.arc(stop[0], stop[1], r, 0, 7); g.fill();
          ring(g, stop[0], stop[1], 4 + 16 * q, big ? '#fde047' : '#f87171', big ? 3 : 2.2, 1 - q);
          if (big) ring(g, stop[0], stop[1], 8 + 22 * q, '#f87171', 2, (1 - q) * .8);
          sparks(7, 9, 0, 'rgba(254,215,170,1)');
          if (big && s.hit?.amount) {
            font(g, 13, 800);
            const label = `−${num(s.hit.amount)}!`;
            g.globalAlpha = fade; g.lineWidth = 3.5; g.strokeStyle = 'rgba(0,0,0,.85)'; g.strokeText(label, stop[0] + 10, stop[1] - 10 - q * 10);
            g.fillStyle = '#fde047'; g.fillText(label, stop[0] + 10, stop[1] - 10 - q * 10); g.globalAlpha = 1;
          }
        } else if (isDef) {
          // A bounce: a chevron pointing back along the shell's path and sparks thrown up and away.
          const ang = Math.atan2(stop[1] - start[1], stop[0] - start[0]), r0 = 6 + 4 * q;
          g.save(); g.globalAlpha = fade; g.translate(stop[0], stop[1]); g.rotate(ang);
          g.strokeStyle = '#fbbf24'; g.lineWidth = 2; g.beginPath(); g.moveTo(-4, -r0); g.lineTo(3, 0); g.lineTo(-4, r0); g.stroke();
          g.strokeStyle = '#f8fafc'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(2, 0); g.lineTo(9, -7); g.moveTo(2, 0); g.lineTo(9, 7); g.stroke();
          g.restore(); sparks(5, 10, 1, 'rgba(253,224,71,1)');
        } else {
          g.globalAlpha = .5 * fade; g.fillStyle = '#94a3b8'; g.beginPath(); g.arc(stop[0], stop[1], 2.5 + 5 * q, 0, 7); g.fill(); g.globalAlpha = .55 * fade; cross(g, stop[0], stop[1], 3.5, C.soft); g.globalAlpha = 1;
        }
        mark({ px: stop[0], py: stop[1], shot: s });
      }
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
      const src = h.src && PB.get(h.src), there = src && !h.shot && pos(src, h.t);
      if (there && (!only || only.from(src, h.victim, h.t))) line(g, v.at(there.x, there.y), [x, y], color(src), h.exact ? 2 : 1.2, .75 * fade, h.exact ? null : [3, 5]);
    }
  }
  // A module breaking (engine, gun, turret, track, fire), where the tank was when the game cued it.
  function drawCrits(g, v, t) {
    font(g, Math.max(9.5, Math.min(11.5, v.w / 85)), 700);
    for (const c of critList) {
      if (c.t > t || t - c.t > 3) continue;
      const here = pos(c.p, c.t); if (!here) continue;
      const [x, y] = v.at(here.x, here.y), fade = 1 - (t - c.t) / 3, top = y - 16 - (t - c.t) * 4;
      g.globalAlpha = fade; g.fillStyle = '#fb923c'; g.strokeStyle = C.ground; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(x, top - 6); g.lineTo(x + 6, top); g.lineTo(x, top + 6); g.lineTo(x - 6, top); g.closePath(); g.stroke(); g.fill();
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeText(CRIT[c.kind], x + 9, top + 4); g.fillStyle = '#fed7aa'; g.fillText(CRIT[c.kind], x + 9, top + 4); g.globalAlpha = 1;
    }
  }
  function drawSpotting(g, v, t) {
    for (const p of P) {
      if (p.died != null && t >= p.died) continue;
      const here = where(p, t); if (!here) continue;
      const [x, y] = v.at(here.x, here.y), c = color(p);
      if (p.stats.DetectionRadius) { const rr = p.stats.DetectionRadius * 100 * v.k; g.globalAlpha = .07; g.fillStyle = c; g.beginPath(); g.arc(x, y, rr, 0, 7); g.fill(); ring(g, x, y, rr, c, 1, .55); }
      if (p.stats.VisionRadius && (p.name === view.focus || (!view.focus && p.me))) ring(g, x, y, p.stats.VisionRadius * 100 * v.k, c, 1, .45, [6, 6]);
    }
  }
  // Subtle dashed lines from whoever spotted a tank (solid when credited, dashed when likely).
  function drawSpotters(g, v, t) {
    const shown = P.filter(p => !view.hidden.has(p.name) && (p.died == null || t < p.died) && spotWho(p, t) && where(p, t)), few = shown.length <= 2;
    font(g, Math.max(9.5, Math.min(11, v.w / 88)), 600);
    for (const p of shown) {
      const w = spotWho(p, t), here = where(p, t), to = v.at(here.x, here.y), guess = !w.by.length;
      for (const n of guess ? (w.likely ? [w.likely] : []) : w.by) {
        const s = PB.get(n), at = s && (s.died == null || t < s.died) && where(s, t); if (!at) continue;
        const from = v.at(at.x, at.y);
        line(g, from, to, SPOT, guess ? 1.0 : 1.4, guess ? .38 : .58, guess ? [5, 5] : [6, 3]);
      }
      const text = (few || p.name === view.focus) && spotText(p, t, view.labels === 'player' ? nm : tankOf);
      if (text) { const x = to[0] + 10, y = to[1] + 22; g.lineWidth = 2.5; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeText(text, x, y); g.fillStyle = 'rgba(250,204,21,.9)'; g.fillText(text, x, y); }
    }
  }
  // Top-down silhouettes from each tank's real GLB armor mesh (falling back to hand-tuned hulls if unavailable).
  // Pixels per metre a tank is drawn at, given the map's own: the same for every tank, so they keep their real sizes next to each other.
  const tankPx = perM => view.trueSize ? perM : perM * tankScale(7.6 * perM, 3.8);
  function drawTankBody(g, p, x, y, ori, size, sScale, c, jet = false, wreck = false, perM = 0) {
    const hr = ori.hull * Math.PI / 180, code = p.code, tc = p.tclass;
    const sil = !jet ? silhouettes?.[code] : null;
    if (sil && sil.hull?.length >= 3) {
      const mpx = tankPx(perM);
      const mx = (vx, vz) => [vx * mpx, vz * mpx];
      g.save(); g.translate(x, y); g.rotate(hr);
      if (!wreck) {   // a dark line round every tank, and a white one round yours
        const edge = new Path2D(); for (const part of [sil.hull, ...(sil.tracks ?? [])]) { part.forEach(([vx, vz], i) => { const [px, py] = mx(vx, vz); i ? edge.lineTo(px, py) : edge.moveTo(px, py); }); edge.closePath(); }
        g.lineJoin = 'round'; for (const [ink, wide] of p.me ? [['rgba(8,12,14,.8)', 7.5], ['#fff', 5]] : [['rgba(8,12,14,.8)', 3.6]]) { g.strokeStyle = ink; g.lineWidth = wide; g.stroke(edge); }
      }
      g.fillStyle = 'rgba(0,0,0,.68)';   // the tracks, where they show past the hull
      for (const side of sil.tracks ?? []) { g.beginPath(); side.forEach(([vx, vz], i) => { const [px, py] = mx(vx, vz); i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.closePath(); g.fill(); }
      // Real hull silhouette
      g.fillStyle = c; g.strokeStyle = wreck ? 'rgba(0,0,0,.8)' : C.ground; g.lineWidth = 1.25;
      g.beginPath();
      sil.hull.forEach(([vx, vz], i) => { const [px, py] = mx(vx, vz); i ? g.lineTo(px, py) : g.moveTo(px, py); });
      g.closePath(); g.fill(); g.stroke();
      // Subtle nose chevron so heading always reads clearly
      if (!wreck) {
        g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(sil.L1 * 0.55 * mpx, -sil.W * 0.25 * mpx); g.lineTo(sil.L1 * 0.92 * mpx, 0); g.lineTo(sil.L1 * 0.55 * mpx, sil.W * 0.25 * mpx); g.stroke();
      }
      g.restore();

      // Real turret silhouette rotated to turret heading, plus gun barrel.
      const tr = (ori.turret ?? ori.hull) * Math.PI / 180;
      const txW = Math.cos(hr) * sil.tx * mpx, tyW = Math.sin(hr) * sil.tx * mpx;
      const isSniper = code === 'Deadeye' || code === 'CanOpener';
      const BL = (sil.gl || (isSniper ? 7.8 : tc === 'Heavy' ? 5.8 : tc === 'Light' ? 4.2 : 5.2)) * mpx, gw = Math.max(1, mpx / 2.6);
      g.save(); g.translate(x + txW, y + tyW); g.rotate(tr);
      if (ori.turret != null) {
        g.lineCap = 'round';
        g.strokeStyle = C.ground; g.lineWidth = (isSniper ? 3.0 : tc === 'Heavy' ? 4.0 : 3.2) * Math.min(3, gw);
        g.beginPath(); g.moveTo(0, 0); g.lineTo(BL, 0); g.stroke();
        g.strokeStyle = wreck ? '#6b6560' : '#f1f5f9'; g.lineWidth = (isSniper ? 1.3 : tc === 'Heavy' ? 2.0 : 1.5) * Math.min(3, gw);
        g.beginPath(); g.moveTo(0, 0); g.lineTo(BL, 0); g.stroke();
      }
      if (sil.turret?.length >= 3) {
        g.fillStyle = c; g.strokeStyle = 'rgba(0,0,0,.78)'; g.lineWidth = 1.1;
        g.beginPath();
        sil.turret.forEach(([vx, vz], i) => { const [px, py] = mx(vx, vz); i ? g.lineTo(px, py) : g.moveTo(px, py); });
        g.closePath(); g.fill(); g.stroke();
      } else {
        g.fillStyle = c; g.strokeStyle = 'rgba(0,0,0,.78)'; g.lineWidth = 1.1;
        g.beginPath(); g.arc(0, 0, Math.max(2.4, sil.W * 0.42 * mpx), 0, 7); g.fill(); g.stroke();
      }
      if (!wreck && code === 'Healer') {
        g.strokeStyle = '#fff'; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(-2.3, 0); g.lineTo(2.3, 0); g.moveTo(0, -2.3); g.lineTo(0, 2.3); g.stroke();
      } else if (!wreck && code === 'Slow') {
        ring(g, 0, 0, Math.max(2, sil.tw * 0.45 * mpx), '#bae6fd', 1.1, .9);
      }
      g.restore();
      return;
    }
    const L = (size + (tc === 'Heavy' ? 2.6 : tc === 'Light' ? 1.8 : 2.1)) * sScale;
    const W = (size + (tc === 'Heavy' ? 1.2 : tc === 'Light' ? -0.9 : 0.0)) * sScale;
    g.save(); g.translate(x, y); g.rotate(hr);
    // Tracks for tracked ground tanks (not in the jet form).
    if (!jet) {
      g.fillStyle = 'rgba(0,0,0,.62)';
      const tw = tc === 'Heavy' ? W * 0.34 : tc === 'Light' ? W * 0.22 : W * 0.26;
      g.fillRect(-L * 0.85, -W - tw * 0.25, L * 1.66, tw);
      g.fillRect(-L * 0.85, W - tw * 0.75, L * 1.66, tw);
    }
    g.fillStyle = c; g.strokeStyle = C.ground; g.lineWidth = 1.25;
    g.beginPath();
    const plane = jet && isoMeshes.get('Vtol')?.forms?.at(-1);
    if (plane) {   // the real shape from above, drawn once and kept
      const path = plane.top ??= (() => { const q = new Path2D(); for (let t = 0; t < plane.T; t++) { const at = [0, 1, 2].map(k => plane.tri[t * 3 + k] * 3), turn = plane.N[t * 3 + 2] >= 0 ? at : at.reverse(); turn.forEach((o, k) => q[k ? 'lineTo' : 'moveTo'](plane.P[o + 1], plane.P[o])); q.closePath(); } return q; })();
      const mpx = tankPx(perM); g.scale(mpx, mpx); g.lineJoin = 'round'; g.strokeStyle = C.ground; g.lineWidth = 2.4 / mpx; g.stroke(path); g.fillStyle = c; g.fill(path); g.restore(); return;
    }
    if (jet) {
      // Ikarus in jet form (only while its VTOL ability is flying it): sleek jet with swept wings and rear twin fins.
      g.moveTo(L * 1.15, 0); g.lineTo(L * 0.25, W * 0.55); g.lineTo(-L * 0.15, W * 1.75);
      g.lineTo(-L * 0.6, W * 1.45); g.lineTo(-L * 0.45, W * 0.5); g.lineTo(-L * 0.98, W * 0.95);
      g.lineTo(-L * 0.98, -W * 0.95); g.lineTo(-L * 0.45, -W * 0.5); g.lineTo(-L * 0.6, -W * 1.45);
      g.lineTo(-L * 0.15, -W * 1.75); g.lineTo(L * 0.25, -W * 0.55);
    } else if (code === 'Stealth') {
      // Phantom: fixed casemate stealth diamond wedge.
      g.moveTo(L * 1.12, 0); g.lineTo(L * 0.05, W * 1.05); g.lineTo(-L * 0.92, W * 0.68);
      g.lineTo(-L * 0.75, 0); g.lineTo(-L * 0.92, -W * 0.68); g.lineTo(L * 0.05, -W * 1.05);
    } else if (code === 'Ram') {
      // Maul: heavy hull with sharp angled ramming wedge plow.
      g.moveTo(L * 1.18, 0); g.lineTo(L * 0.42, W * 1.1); g.lineTo(-L * 0.86, W * 0.96);
      g.lineTo(-L * 0.92, -W * 0.96); g.lineTo(L * 0.42, -W * 1.1);
    } else if (code === 'Terrapin') {
      // Terrapin: wide rounded armored turtle carapace.
      g.ellipse(-L * 0.04, 0, L * 0.98, W * 1.06, 0, 0, Math.PI * 2);
    } else if (code === 'Wall') {
      // Rook: flat squared shield-bearing front hull.
      g.rect(-L * 0.86, -W * 0.95, L * 1.72, W * 1.9);
    } else if (code === 'Blink') {
      // Alecto: sharp agile delta dart.
      g.moveTo(L * 1.15, 0); g.lineTo(-L * 0.35, W * 1.05); g.lineTo(-L * 0.92, W * 0.55);
      g.lineTo(-L * 0.92, -W * 0.55); g.lineTo(-L * 0.35, -W * 1.05);
    } else if (code === 'Sentinel') {
      // Tricera: broad rear shoulders tapering to sloped front.
      g.moveTo(L * 0.95, -W * 0.48); g.lineTo(L * 0.95, W * 0.48); g.lineTo(-L * 0.15, W * 1.12);
      g.lineTo(-L * 0.92, W * 0.96); g.lineTo(-L * 0.92, -W * 0.96); g.lineTo(-L * 0.15, -W * 1.12);
    } else if (code === 'Slow') {
      // Helio: octagonal heavy chassis.
      g.moveTo(L * 0.95, -W * 0.45); g.lineTo(L * 0.95, W * 0.45); g.lineTo(L * 0.42, W * 1.02);
      g.lineTo(-L * 0.45, W * 1.02); g.lineTo(-L * 0.92, W * 0.45); g.lineTo(-L * 0.92, -W * 0.45);
      g.lineTo(-L * 0.45, -W * 1.02); g.lineTo(L * 0.42, -W * 1.02);
    } else if (code === 'Vanguard' || code === 'Seeker' || code === 'Drone' || code === 'Vtol') {
      // Light recon/missile chassis.
      g.moveTo(L * 1.02, 0); g.lineTo(L * 0.28, W * 0.92); g.lineTo(-L * 0.84, W * 0.82);
      g.lineTo(-L * 0.84, -W * 0.82); g.lineTo(L * 0.28, -W * 0.92);
    } else if (tc === 'Heavy') {
      // Atlas / Fortis: chunky wide tracked hull.
      g.moveTo(L * 0.96, -W * 0.62); g.lineTo(L * 1.02, 0); g.lineTo(L * 0.96, W * 0.62);
      g.lineTo(L * 0.4, W); g.lineTo(-L * 0.88, W); g.lineTo(-L * 0.88, -W); g.lineTo(L * 0.4, -W);
    } else {
      // Medium hulls (Arbalest, Ark, Parallax, Pyre, Ranger, Tempest, Valor).
      g.moveTo(L * 1.0, 0); g.lineTo(L * 0.42, W * 0.94); g.lineTo(-L * 0.85, W * 0.9);
      g.lineTo(-L * 0.88, -W * 0.9); g.lineTo(L * 0.42, -W * 0.94);
    }
    g.closePath(); g.fill(); g.stroke();
    // Signature hull accents.
    g.strokeStyle = 'rgba(255,255,255,.78)'; g.lineWidth = 1.2;
    if (wreck) { /* charred: no markings */ }
    else if (code === 'Wall') { g.beginPath(); g.moveTo(L * 0.96, -W * 1.05); g.lineTo(L * 0.96, W * 1.05); g.stroke(); }
    else if (code === 'Ranger') { g.beginPath(); g.moveTo(-L * 0.82, -W * 0.72); g.lineTo(-L * 0.82, W * 0.72); g.stroke(); }
    else if (code === 'Vanguard') { g.fillStyle = '#fff'; g.fillRect(L * 0.1, -W * 1.02, L * 0.35, 2); g.fillRect(L * 0.1, W * 1.02 - 2, L * 0.35, 2); }
    else if (code === 'Burn') { g.fillStyle = '#fb923c'; g.fillRect(-L * 0.65, -W * 0.9, L * 0.4, 2); g.fillRect(-L * 0.65, W * 0.9 - 2, L * 0.4, 2); }
    else if (code === 'Ram') { g.beginPath(); g.moveTo(L * 0.45, -W * 0.9); g.lineTo(L * 1.12, 0); g.lineTo(L * 0.45, W * 0.9); g.stroke(); }
    else if (code === 'Recall') { g.beginPath(); g.moveTo(-L * 0.5, -W * 0.7); g.lineTo(-L * 0.78, 0); g.lineTo(-L * 0.5, W * 0.7); g.stroke(); }
    else if (code === 'Seeker') { g.fillStyle = '#fff'; g.fillRect(-L * 0.2, -W * 0.78, L * 0.5, 2); g.fillRect(-L * 0.2, W * 0.78 - 2, L * 0.5, 2); }
    else { g.beginPath(); g.moveTo(L * 0.4, -W * 0.36); g.lineTo(L * 0.85, 0); g.lineTo(L * 0.4, W * 0.36); g.stroke(); }
    g.restore();

    // Turret + gun barrel scaled & styled per tank.
    const tr = (ori.turret ?? ori.hull) * Math.PI / 180;
    const isSniper = code === 'Deadeye' || code === 'CanOpener';
    const BL = (size + (isSniper ? 11.5 : code === 'Ram' || code === 'Vanguard' ? 5.5 : tc === 'Heavy' ? 8.5 : tc === 'Light' ? 6.0 : 7.5)) * sScale;
    const trRad = Math.max(2.3, (tc === 'Heavy' ? size * 0.56 : tc === 'Light' ? size * 0.4 : size * 0.48) * sScale);
    if (ori.turret != null && !jet) {
      g.save(); g.translate(x, y); g.rotate(tr);
      g.strokeStyle = C.ground; g.lineWidth = isSniper ? 2.8 : tc === 'Heavy' ? 3.8 : 3.0; g.lineCap = 'round';
      g.beginPath(); g.moveTo(0, 0); g.lineTo(BL, 0); g.stroke();
      g.strokeStyle = '#fff'; g.lineWidth = isSniper ? 1.25 : tc === 'Heavy' ? 1.9 : 1.45;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(BL, 0); g.stroke();
      if (code === 'Brawler' || code === 'CanOpener') { g.fillStyle = '#fff'; g.fillRect(BL - 1.5, -2.0, 2.4, 4.0); }
      g.restore();
    }
    if (jet) {
      dot(g, x, y, trRad * 0.8, '#fff');
      return;
    }
    g.fillStyle = c; g.strokeStyle = C.ground; g.lineWidth = 1.25;
    g.beginPath();
    if (code === 'Brawler' || code === 'Bush' || code === 'Sonar' || code === 'Wall') { g.rect(x - trRad * 0.82, y - trRad * 0.72, trRad * 1.64, trRad * 1.44); }
    else if (code === 'Stealth') { g.moveTo(x + trRad * 0.9, y); g.lineTo(x - trRad * 0.55, y + trRad * 0.7); g.lineTo(x - trRad * 0.55, y - trRad * 0.7); g.closePath(); }
    else { g.arc(x, y, trRad, 0, 7); }
    g.fill(); g.stroke();
    if (wreck) return;
    // Signature turret markings (tiny & crisp).
    if (code === 'Healer') {
      g.strokeStyle = '#fff'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(x - 2.3, y); g.lineTo(x + 2.3, y); g.moveTo(x, y - 2.3); g.lineTo(x, y + 2.3); g.stroke();
    } else if (code === 'Sonar') {
      g.save(); g.translate(x, y); g.rotate(tr + Math.PI / 2);
      g.strokeStyle = '#e0f2fe'; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(-trRad * 1.05, 0); g.lineTo(trRad * 1.05, 0); g.stroke();
      g.restore();
    } else if (code === 'Slow') {
      ring(g, x, y, trRad * 0.52, '#bae6fd', 1.1, .9);
    } else if (code === 'Drone') {
      dot(g, x, y, 1.3, '#fff');
    }
  }
  function drawTanks(g, v, t) {
    const labelFont = Math.max(10.5, Math.min(12, v.w / 72)), sk = clamp(v.w / 900, 0.9, 1.35), drawn = [], bars = [], sScale = Math.min(1.45, 0.96 + ((v.z ?? 1) - 1) * 0.12);
    for (const p of P) {
      if (view.hidden.has(p.name)) continue;
      const c = color(p);
      if (p.died != null && t >= p.died) {
        // A burnt-out wreck stays where the tank died: a dark hull, an X in the team colour, an ember and a thread of smoke.
        const at = p.death?.x != null ? { x: p.death.x, y: p.death.y } : (pos(p, p.died - 0.05) ?? null); if (!at) continue;
        const [x, y] = v.at(at.x, at.y), size = (p.me ? 7.8 : 6.4) * sk, ori = orientAt(p, p.died - 0.05) ?? orientAt(p, p.died);
        g.globalAlpha = .92; if (ori) drawTankBody(g, p, x, y, { hull: ori.hull, turret: null, z: null, pitch: null }, size, sScale, '#2b2724', false, true, v.k * 100); else dot(g, x, y, size, '#2b2724');
        g.globalAlpha = 1; cross(g, x, y, (p.me ? 6 : 4.5) * sk, c);
        const since = t - p.died;   // the elimination: two expanding rings and a tag for a few seconds, so a kill can't be missed
        if (since >= 0 && since < 3.2) {
          const k = since / 3.2, killer = p.death?.killer ? PB.get(p.death.killer)?.tank ?? null : null;
          ring(g, x, y, 8 + k * 46, '#f87171', 2.4, (1 - k) * .9); ring(g, x, y, 5 + k * 26, '#fff', 1.6, (1 - k) * .8);
          font(g, Math.max(10.5, labelFont), 800); g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.75)'; g.fillStyle = '#fecaca'; g.globalAlpha = Math.min(1, (1 - k) * 2);
          const tag = `ELIMINATED${killer ? ` · ${killer}` : ''}`; g.strokeText(tag, x, y - size - 12 - k * 8); g.fillText(tag, x, y - size - 12 - k * 8); g.globalAlpha = 1; g.textAlign = 'left';
        }
        const fl = .5 + .5 * Math.sin(t * 7 + p.name.length); g.fillStyle = `rgba(251,146,60,${(.4 + .5 * fl).toFixed(2)})`; g.beginPath(); g.arc(x + size * .3, y - size * .25, 1.3 + fl, 0, 7); g.fill();
        for (let n = 0; n < 3; n++) { const ph = (t * .3 + n / 3) % 1; g.fillStyle = `rgba(60,60,64,${(.32 * (1 - ph)).toFixed(3)})`; g.beginPath(); g.arc(x + 3 + ph * 7 + n, y - size * .6 - ph * 15, 2 + ph * 4.5, 0, 7); g.fill(); }
        mark({ px: x, py: y, tank: p }); continue;
      }
      const here = where(p, t); if (!here) continue;
      const shape = silhouettes?.[p.code], size = Math.max((p.me ? 7.8 : 6.4) * sk, shape ? (shape.L1 - shape.L0) * .5 * tankPx(v.k * 100) : 0), [x, y] = v.at(here.x, here.y);   // rings and bars keep clear of a tank zoomed in on
      const jetWin = p.code === 'Vtol' ? windowAt(p.wins, t, 'jet') : null, jet = !!jetWin && t >= jetWin.tForm;
      const cloak = windowAt(p.wins, t, 'cloak', .6);
      g.globalAlpha = here.age > 1.5 ? .45 : cloak ? (t <= cloak.t1 ? .42 : .8) : 1;
      // An amber eye above a tank the other team can see right now (nothing pulses, so a paused frame stays still).
      if (inWindow(p.line?.spotted, t)) drawEye(g, x, y - size - 9, 7, SPOT);
      for (const at of castsOf(p)) if (at <= t && t - at < 1.8) ring(g, x, y, size + 5 + (t - at) * 8, '#bfdbfe', 2, (1 - (t - at) / 1.8) * .8);
      if (view.abilities) for (const w of p.wins ?? []) {
        if (t < w.t0 || t > w.t1 + .3 || w.kind === 'bubble' || w.kind === 'smoke') continue;
        const fx = ABILITY_FX[w.kind], age = t - w.t0, left = clamp((w.t1 + .3 - t) / .4, 0, 1);
        if (w.kind === 'shell') drawShell(g, x, y, size + 7, 1, age, left, blocksLeft(p.blocks, t), fx.color);
        else if (w.kind === 'heal') ring(g, x, y, size + 3 + 14 * ((age * .9) % 1), fx.color, 2, .9 * (1 - ((age * .9) % 1)) * left);
        else if (w.kind === 'sonar') ring(g, x, y, size + 4 + 40 * (age / Math.max(.5, w.t1 - w.t0)), fx.color, 2, .9 * (1 - age / Math.max(.5, w.t1 - w.t0)));
        else if (w.kind === 'cloak') { if (ringShown(w.kind, view.labels)) ring(g, x, y, size + 4 + 3 * Math.sin(t * 7), fx.color, 1.3, .8 * left, [2, 3]); }
        else if (w.kind === 'jet') { if (t < w.tForm && ringShown(w.kind, view.labels)) ring(g, x, y, size + 14 - 9 * (age / Math.max(.3, w.tForm - w.t0)), fx.color, 2, .9); }
        else if (w.kind === 'siege') {   // on its four legs
          if (ringShown(w.kind, view.labels)) ring(g, x, y, size + 6, fx.color, 1.8, .85 * left, [4, 3]); const out = deployForm([w], t, 'siege', 1), hull = (orientAt(p, t)?.hull ?? 0) * Math.PI / 180, L = Math.max(size * 1.45, 540 * v.k);
          g.save(); g.translate(x, y); g.rotate(hull); g.globalAlpha = out; g.lineCap = 'round'; for (const [ink, wide] of [['#05080a', 2.4], [fx.color, 0]]) { g.strokeStyle = ink; g.lineWidth = Math.max(2.4, L * .09) + wide; for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { g.beginPath(); g.moveTo(a * L * .3, b * L * .25); g.lineTo(a * L * (.3 + .48 * out), b * L * (.25 + .39 * out)); g.stroke(); } } g.restore();
        }
        else if (view.labels === 'none') ring(g, x, y, size + 6, fx.color, 1.8, .85 * left, ['raise'].includes(w.kind) ? [4, 3] : undefined);
      }
      if (p.me && (jet || !(shape?.hull?.length >= 3))) ring(g, x, y, size + 6.5, '#fff', 2, .92);   // no outline to draw a line round
      if (p.name === view.focus && !p.me) ring(g, x, y, size + 7, C.ink, 1.6, .88);
      if (view.abilities) for (const cg of p.comps ?? []) {   // a small tag over your tank when one of your components fires
        const age = t - cg.t; if (age < 0 || age > 2.2) continue;
        font(g, 10, 700); g.textAlign = 'center'; g.globalAlpha = Math.min(1, (2.2 - age) / .8); const txt = cg.names.join(' + '), yy = y - size - 22 - age * 5; g.lineWidth = 3; g.strokeStyle = 'rgba(30,20,50,.85)'; g.strokeText(txt, x, yy); g.fillStyle = '#ddd6fe'; g.fillText(txt, x, yy); g.textAlign = 'left'; g.globalAlpha = 1;
      }
      const ori = orientAt(p, t);
      if (ori) drawTankBody(g, p, x, y, ori, size, sScale, c, jet, false, v.k * 100); else dot(g, x, y, size, c);
      const hp = hpAt(p, t);
      if (hp != null && p.maxHp) {
        const f = clamp(hp / p.maxHp, 0, 1), before = hpAt(p, t - 0.7), big = before != null && (before - hp) / p.maxHp >= 0.2;   // a big hit just landed: the bar flashes gently
        const bw = 38, bh = BAR.tall, bx = x - bw / 2, by = y + size + 4, e = energyAt(p, t), alpha = g.globalAlpha;
        bars.push(() => { g.globalAlpha = alpha; if (big) { g.save(); g.globalAlpha = 0.35 + 0.25 * Math.sin(t * 14); g.fillStyle = '#fff'; g.fillRect(bx - 2, by - 2, bw + 4, bh + 4); g.restore(); } drawBars(g, x, by, bw, f, e, castsHeld(e, p.en?.max, costAt(p, t))); });
      }
      g.globalAlpha = 1;
      if (x > -4 && x < v.w + 4 && y > -4 && y < v.h + 4) drawn.push({ p, x, y, size, faded: here.age > 1.5 });   // off-screen tanks get no label
      const broken = view.crits ? outAt(p.out, t) : []; if (broken.length) drawBadges(g, broken, x - size - 11, y, 8.5 * Math.min(1.25, sk), t, -1);   // on its left: its name is on the right
      mark({ px: x, py: y, tank: p });
    }
    for (const draw of bars) draw();   // over every tank, so a neighbour never hides one
    g.globalAlpha = 1;
    // Labels last. Every tank keeps its label: one that would sit on another moves up, sideways or down with a thin line back to its tank.
    if (view.labels === 'none') return;
    font(g, labelFont, 600);
    const items = drawn.map((d, i) => {
      const win = view.abilities ? windowAt(d.p.wins, t) : null, fx = win && ABILITY_FX[win.kind], base = view.labels === 'player' ? (d.p.me ? view.you : d.p.name) : d.p.tank, text = base + (fx ? ` · ${fx.short}` : ''), tw = g.measureText(text).width;
      return { id: i, x: d.x + d.size + 3, y: d.y + 3.5 - labelFont, w: tw + 4, h: labelFont + 3, pri: d.p.me ? 1e6 : d.p.name === view.focus ? 9e5 : 1000 - i, key: d.p.name, text, tw, fx, base };
    });
    const placed = layoutLabels(items, { gap: 1, bounds: [2, 2, v.w - 2, v.h - 2] }).map(l => ({ l, it: items[l.id] })).sort((a, b) => a.it.pri - b.it.pri);
    for (const { l, it } of placed) {
      const d = drawn[it.id];
      if (l.moved) { const bx = clamp(d.x, l.x, l.x + it.w), by = clamp(d.y, l.y, l.y + it.h); line(g, [bx, by], [d.x, d.y], '#fff', 1, .5); }
      g.globalAlpha = d.faded ? .6 : 1; g.lineWidth = 2.8; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeText(it.text, l.x + 2, l.y + labelFont);
      g.fillStyle = v.pictured ? '#fff' : C.ink; g.fillText(it.text, l.x + 2, l.y + labelFont);
      if (it.fx) { const sw = g.measureText(it.fx.short).width; g.fillStyle = it.fx.color; g.fillText(it.fx.short, l.x + 2 + it.tw - sw, l.y + labelFont); }
      g.globalAlpha = 1;
    }
  }
  const chosenHit = h => view.who === 'all' || (view.who === 'me' ? h.victim === me?.name : teamSide(h.team) === view.who && h.victim !== me?.name || (view.who === 'ally' && h.victim === me?.name));
  // The summary layers. Each mark grows in over a moment after it happens instead of popping up.
  const easeIn = (since, over) => { const q = clamp(since / over, 0, 1); return q * q * (3 - 2 * q); };
  const FADE = 0.9, FIGHT_FADE = 2.4;
  const settling = t => view.layer === 'fights' ? r.fights.some(f => t >= f.start && t < Math.max(f.end, f.start + FIGHT_FADE)) : view.layer === 'damage' ? hits.some(h => t >= h.t && t < h.t + FADE) || m.deaths.some(d => t >= d.t && t < d.t + FADE) : false;
  function drawStatic(g, v, t) {
    if (view.layer === 'damage') {
      const shown = hits.filter(h => h.t <= t && h.x != null && chosenHit(h));
      drawHeat({ ...v, g }, shown.map(h => [h.x, h.y, h.amount * easeIn(t - h.t, FADE)]), 1600);
      for (const h of shown) {
        const [x, y] = v.at(h.x, h.y), c = h.victim === me?.name ? C.me : C[teamSide(h.team)], src = h.src && PB.get(h.src), a = easeIn(t - h.t, FADE);
        const from = h.shot ? (h.shot.shooter && pos(h.shot.shooter, h.shot.t)) : src && pos(src, h.t);
        if (view.shots && from) line(g, v.at(from.x, from.y), [x, y], c, h.sure ? 2 : 1, (h.sure ? .8 : .35) * a);
        g.globalAlpha = a; dot(g, x, y, Math.min(9, 3 + Math.sqrt(h.amount) / 5) * (0.4 + 0.6 * a), c); g.globalAlpha = 1; mark({ px: x, py: y, h });
      }
      for (const d of m.deaths) if (d.t <= t && d.x != null) { const a = easeIn(t - d.t, FADE); g.globalAlpha = a; cross(g, ...v.at(d.x, d.y), 4 + 3 * a, '#fff'); g.globalAlpha = 1; }
    } else if (view.layer === 'contact') {
      drawHeat({ ...v, g }, r.contacts.filter(c => c[0] <= t).map(c => [c[1], c[2], easeIn(t - c[0], 3)]), 1800);
    } else if (view.layer === 'fights') {
      for (const f of r.fights.filter(f => f.start <= t)) {
        const [x, y] = v.at(f.x, f.y), c = f.killed > f.lost ? C.ally : f.lost > f.killed ? C.enemy : C.soft;
        // Fades in, then grows to its full size (all the damage traded) over the length of the fight.
        const a = easeIn(t - f.start, FIGHT_FADE), grown = easeIn(t - f.start, Math.max(FIGHT_FADE, f.end - f.start)), rad = 10 + Math.sqrt(f.taken + f.dealt) / 6 * (0.25 + 0.75 * grown);
        g.beginPath(); g.arc(x, y, rad * (0.6 + 0.4 * a), 0, 7); g.fillStyle = c; g.globalAlpha = .28 * a; g.fill(); g.lineWidth = 2; g.strokeStyle = c; g.globalAlpha = a; g.stroke(); g.globalAlpha = 1;
        if (t < f.end) ring(g, x, y, rad + 3 + 5 * ((t - f.start) * .5 % 1), c, 1.3, .5 * a * (1 - (t - f.start) * .5 % 1));   // still going
        if (a > .3) mark({ px: x, py: y, f });
      }
    }
  }
  // ---------- Wins vs losses: where your team stood in your other games on this map and side ----------
  const WON = '#34d399', LOST = '#f472b6', hist = { data: null, asked: false, at: null, now: null };
  const histBox = el('section', { class: 'mv-hist', hidden: true, 'aria-label': 'This match next to your wins and losses' });
  const askHistory = () => {
    if (hist.asked) return; hist.asked = true; histBox.replaceChildren(note('Looking through your other games…'));
    get('/api/position-history', { match: m.match_id }).then(d => { hist.data = d; buildHistory(); heatKey = null; render(); }).catch(() => { hist.asked = false; histBox.replaceChildren(note('Could not load your other games. Switch to another view and back to try again.')); });
  };
  const historyNow = t => { const key = Math.floor(t); if (hist.at !== key) { hist.at = key; hist.now = around(hist.data.games, t); } return hist.now; };
  const placeOf = (p, t) => { const at = hist.data?.enough && p.side !== 'enemy' && !(p.died != null && t >= p.died) ? where(p, t) : null; return at ? placeAt(historyNow(t), at.x / 100, at.y / 100) : null; };
  const HGRID = 56, histHeat = el('canvas', { width: HGRID, height: HGRID }), rgbWon = [52, 211, 153], rgbLost = [244, 114, 182];
  function drawHistory(g, v, t) {
    askHistory();
    if (hist.data?.enough && m.fit) {
      const past = historyNow(t), size = m.fit.size / 100, x0 = -m.fit.x * size, y0 = -m.fit.y * size, q = histHeat.getContext('2d'), img = q.createImageData(HGRID, HGRID), cells = [];
      let most = 0; for (let j = 0; j < HGRID; j++) for (let i = 0; i < HGRID; i++) { const p = placeAt(past, x0 + (i + .5) / HGRID * size, y0 + (j + .5) / HGRID * size); cells.push(p); most = Math.max(most, p.win, p.loss); }
      cells.forEach((p, k) => { const c = p.tilt > 0 ? rgbWon : rgbLost, seen = p.wins + p.losses; img.data.set([...c, seen < 2 ? 0 : 215 * Math.min(1, Math.abs(p.tilt) * 1.25) * Math.sqrt(Math.max(p.win, p.loss) / (most || 1))], k * 4); });
      q.putImageData(img, 0, 0);
      const [ax, ay] = v.at(x0 * 100, y0 * 100), [bx, by] = v.at((x0 + size) * 100, (y0 + size) * 100);
      g.save(); g.fillStyle = 'rgba(8,12,15,.42)'; g.fillRect(ax, ay, bx - ax, by - ay); g.imageSmoothingEnabled = true; g.drawImage(histHeat, ax, ay, bx - ax, by - ay); g.restore();
    }
    drawTanks(g, v, t);
    if (hist.data?.enough) for (const p of P) { const a = placeOf(p, t), at = a && where(p, t), kind = a && verdict(a); if (!a || kind === 'few') continue; const [x, y] = v.at(at.x, at.y); ring(g, x, y, 17 * clamp(v.w / 900, .9, 1.35), kind === 'win' ? WON : kind === 'loss' ? LOST : '#fff', 3, kind === 'both' ? .55 : 1); }
  }
  let histRows = null, histCursor = null;
  const SHAPE = [['alive', 'Tanks alive', '', 'How many of your team are still in the match'], ['gap', 'To the nearest teammate', ' m', 'Average distance from each tank to its closest teammate'], ['spread', 'Team spread', ' m', 'Average distance from the middle of the team'], ['moved', 'Moved up from the start', ' m', 'How far the middle of the team is from where it began']];
  function buildHistory() {
    const d = hist.data; if (!d) return histBox.replaceChildren(note('Your own games on this map are needed for this view.'));
    const count = `${d.wins} ${d.wins === 1 ? 'win' : 'wins'} and ${d.losses} ${d.losses === 1 ? 'loss' : 'losses'}`;
    if (!d.enough) return histBox.replaceChildren(note(`You have ${count} on ${d.map} from this side, besides this match. The comparison needs at least ${d.least} of each.`));
    histRows = SHAPE.map(([key, text, unit, help]) => { const dots = [WON, LOST, C.ink].map((c, i) => el('i', { class: i === 2 ? 'now' : '', style: `--c:${c}` })), vals = [0, 1, 2].map(() => el('span', { class: 'num' })); return { key, unit, dots, vals, node: el('div', { class: 'mv-hist-row', title: help }, el('span', {}, text), el('div', { class: 'mv-hist-track' }, dots), vals) }; });
    const line = tiltLine(d.own, d.games, end), bar = el('div', { class: 'mv-hist-line', role: 'slider', tabindex: 0, 'aria-label': 'Your team\'s spots through the match, against wins and losses', 'aria-valuemin': 0, 'aria-valuemax': Math.round(end) },
      line.map(([t, v]) => el('i', { style: `left:${(t - 5) / end * 100}%;width:${Math.min(10, end - t + 5) / end * 100}%;${v == null ? '' : `--h:${Math.min(1, Math.abs(v) * 1.5) * 50}%;--c:${v > 0 ? WON : LOST}`}`, class: v == null ? 'none' : v > 0 ? 'up' : 'down' })), histCursor = el('b'));
    bar.addEventListener('click', e => { const b = bar.getBoundingClientRect(); seek((e.clientX - b.left) / b.width * end); });
    bar.addEventListener('keydown', e => { const by = { ArrowRight: 5, ArrowLeft: -5 }[e.key]; if (by) { e.preventDefault(); seek(now + by); } });
    histBox.replaceChildren(el('div', { class: 'mv-hist-head' }, el('b', {}, 'This match next to your other games'), el('small', {}, `${count} on ${d.map}, same side. This match isn't counted.`)),
      el('div', { class: 'mv-hist-row head' }, el('span', {}, 'Right now'), el('span'), el('span', { style: `color:${WON}` }, 'Wins'), el('span', { style: `color:${LOST}` }, 'Losses'), el('span', {}, 'You')), ...histRows.map(q => q.node),
      el('div', { class: 'mv-hist-cap' }, 'Your team\'s spots over the match: up is like your wins, down is like your losses. Click to jump.'), bar,
      note('Wins and losses are the middle game of each. This shows what was different, not what decided it: checked on 107 past games, where a team stood did not predict who won. Use it to find moments worth a second look.'));
  }
  const updateHistory = t => {
    histBox.hidden = view.layer !== 'history'; if (histBox.hidden || !hist.data?.enough || !histRows) return;
    if (histCursor) { histCursor.style.left = `${end ? t / end * 100 : 0}%`; histCursor.parentNode.setAttribute('aria-valuenow', Math.round(t)); histCursor.parentNode.setAttribute('aria-valuetext', clock(t)); }
    const key = Math.floor(t); if (hist.rowsAt === key) return; hist.rowsAt = key;
    const past = hist.data.games.map(q => ({ won: q.won, s: shape(q.tracks, t) })), mine = shape(hist.data.own, t);
    for (const q of histRows) {
      const vals = [middle(past.filter(x => x.won).map(x => x.s[q.key])), middle(past.filter(x => !x.won).map(x => x.s[q.key])), mine[q.key]], most = q.key === 'alive' ? 8 : Math.max(1, ...vals.filter(v => v != null)) * 1.15;
      vals.forEach((v, i) => { q.vals[i].textContent = v == null ? '–' : `${Math.round(v)}${q.unit}`; q.dots[i].hidden = v == null; q.dots[i].style.left = `${(v ?? 0) / most * 100}%`; });
    }
  };
  // Interactive 3D Isometric camera state (yaw/tilt/zoom + vertical exaggeration).
  const isoCam = { ...ISO_DEFAULT };
  const isoMoved = () => Math.abs(isoCam.yaw - ISO_DEFAULT.yaw) > 0.5 || Math.abs(isoCam.tilt - ISO_DEFAULT.tilt) > 0.5 || Math.abs(isoCam.zoom - 1) > 0.01 || isoCam.panX || isoCam.panY;
  const resetIso = () => { view.follow = null; Object.assign(isoCam, { ...ISO_DEFAULT, zScale: isoCam.zScale }); updateZoomUI(); render(); };
  const zoomIso = f => { isoCam.zoom = clamp(isoCam.zoom * f, 0.7, 14); busyIso(180); updateZoomUI(); render(); };
  let isoTerrain = null, isoMeshesStarted = false, isoReady = Promise.resolve(), landReady = Promise.resolve();   // isoReady: every tank model has loaded
  const isoMeshes = new Map();
  const ensureIsoMeshes = () => {
    if (isoMeshesStarted) return isoMeshes;
    isoMeshesStarted = true;
    const seen = new Set(), loading = [];
    isoReady = new Promise(done => queueMicrotask(() => Promise.allSettled(loading).then(done)));
    for (const p of P) {
      if (!p.tank || seen.has(p.tank)) continue;
      seen.add(p.tank);
      loading.push((SHAPESHIFTERS.has(p.code) ? loadForms(p.code) : loadArmorModel(p.tank)).then(mesh => {
        if (!mesh) return;
        isoMeshes.set(p.tank, mesh);
        if (p.code) isoMeshes.set(p.code, mesh);
        if (view.layer === 'iso') render();
      }));
    }
    return isoMeshes;
  };
  if (m.fit) requestIdleCallback(() => { warmOutlines(); warmRenderer('replay'); setTimeout(() => requestIdleCallback(() => renderer('replay')), 700); }, { timeout: 3000 });
  const ensureIso = () => { if (!isoTerrain && m.fit) { isoTerrain = buildIsoTerrain(elev, m.fit, image, m.map); landReady = isoTerrain?.ready ?? landReady; landReady.then(() => { if (view.layer === 'iso') render(); }); } ensureIsoMeshes(); return isoTerrain; };
  // The clock on a clip, and who the pictures in it belong to.
  // Both teams' progress on the other's base, top middle, while there is any. 100% ends the match.
  const capture = captureLines(tel, P.find(p => p.side !== 'enemy')?.team);
  function drawCapture(g, v, t, stamp) {   // between the Action cam's two places in a clip, beside the compass on the page
    if (!capture) return;
    const sides = [[OURS, captureAt(capture.ours, t), C.ally, capture.ours], ['Enemy team', captureAt(capture.theirs, t), C.enemy, capture.theirs]]; if (!sides.some(q => q[1] > 0)) return;
    const W = Math.min(330, stamp ? v.w - 2 * (236 * clamp(v.w / 760, .62, 1.4) + 16) : v.w - 66), x = stamp ? (v.w - W) / 2 : 56, y = stamp ? 38 : 8, half = W / 2 - 14; g.save(); g.globalAlpha = 1;
    g.fillStyle = 'rgba(8,12,15,.82)'; g.beginPath(); g.roundRect(x, y, W, 33, 7); g.fill();
    sides.forEach(([label, share, c, line], i) => {
      const l = x + 9 + i * (half + 10), up = share > captureAt(line, t - 2.5), text = `${share}%`; font(g, 12, 800); const wide = g.measureText(text).width;
      g.textAlign = 'right'; g.fillStyle = share ? '#fff' : 'rgba(255,255,255,.45)'; g.fillText(text, l + half, y + 15);
      g.textAlign = 'left'; font(g, 10.5, 600); g.fillStyle = share ? '#dbe4e2' : 'rgba(255,255,255,.45)'; let name = share >= 100 ? 'Base captured' : label; while (name.length > 3 && g.measureText(name).width > half - wide - 6) name = `${name.slice(0, -2)}…`; g.fillText(name, l, y + 15);
      g.fillStyle = 'rgba(255,255,255,.16)'; g.beginPath(); g.roundRect(l, y + 21, half, 5, 2.5); g.fill();
      if (share) { g.fillStyle = c; g.globalAlpha = up ? .8 + .2 * Math.sin(t * 6) : .85; g.beginPath(); g.roundRect(l, y + 21, Math.max(5, half * share / 100), 5, 2.5); g.fill(); g.globalAlpha = 1; }
    });
    g.textAlign = 'left'; g.restore();
  }
  function clipStamp(g, v, t, note) {
    g.textAlign = 'left'; font(g, 14, 600); const label = `${clock(t)}  ${m.map ?? ''}${note ? ` · ${note}` : ''}`, w = g.measureText(label).width + 20, x = (v.w - w) / 2;   // the corners hold the compass, the Action cam, the tips and the credit
    g.fillStyle = 'rgba(8,12,15,.78)'; g.beginPath(); g.roundRect(x, 8, w, 25, 7); g.fill(); g.fillStyle = '#fff'; g.fillText(label, x + 10, 25.5);
    const credit = 'Tyr © Stoke Games · made with Tyr Up Stats, a fan app'; font(g, 10, 500); const cw = g.measureText(credit).width + 12;
    g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(v.w - cw - 6, v.h - 22, cw, 16); g.fillStyle = 'rgba(255,255,255,.72)'; g.fillText(credit, v.w - cw, v.h - 10.5);
  }
  // One frame on any canvas: the page's (with zoom/pan or 3D iso), or an export's.
  function drawFrame(g, v, t, { hover = false, stamp = false, note = '', layer = view.layer, only = null, film = false } = {}) {
    collecting = hover;
    if (layer === 'iso') {
      drawIsoFrame({ g, w: v.w, h: v.h, ratio: v.ratio, terrain: ensureIso(), cam: v.isoCam ?? isoCam, t, P: view.hidden.size ? P.filter(p => !view.hidden.has(p.name)) : P, shots, abilities, colors: C, pos: where, orientAt, hpAt, energyOf: (p, t) => { const e = energyAt(p, t); return [e, castsHeld(e, p.en?.max, costAt(p, t))]; }, inWindow, view, mark, spotColor: SPOT, focus: view.focus, mines, missiles, burns, gloms, blasts, zones: view.zones ? (tel.zone_sites ?? []).map(z => ({ ...z, color: ZONE[z.kind]?.[0] ?? '#fff', now: zoneAt(z, zoneUses, tel.zone_captures, t) })) : [], only, interacting: isoBusy && !stamp, full: stamp, film, silhouettes, meshes: isoMeshes });
      g.setTransform(v.ratio, 0, 0, v.ratio, 0, 0); drawCapture(g, v, t, stamp);
      if (stamp) { clipStamp(g, v, t, note); }
      return;
    }
    const z = v.z ?? 1, ox = v.ox ?? 0, oy = v.oy ?? 0;
    g.setTransform(v.ratio, 0, 0, v.ratio, 0, 0); g.clearRect(0, 0, v.w, v.h); if (stamp) { g.fillStyle = '#0b1114'; g.fillRect(0, 0, v.w, v.h); }
    const whole = [v.w / 2 - (v.w * z) / 2 + ox, v.h / 2 - (v.h * z) / 2 + oy, v.w * z, v.h * z]; g.imageSmoothingQuality = 'high';
    if (z > 1.2 && v.pictured && image.sharp) {   // close up the finer picture itself is drawn, with the squares over it
      const f = m.fit, [x, y] = v.at(-f.x * f.size, -f.y * f.size), side = f.size * v.k, q = image.sharp.width / side, l = Math.max(0, x), u = Math.max(0, y), r = Math.min(v.w, x + side), b = Math.min(v.h, y + side);
      if (r > l && b > u) { g.globalAlpha = SHARP; g.drawImage(image.sharp, (l - x) * q, (u - y) * q, (r - l) * q, (b - u) * q, l, u, r - l, b - u); g.globalAlpha = 1; }
      if (v.shade) { const [c, x0, y0, sw, sh] = v.shade; g.drawImage(c, whole[0] + x0 * z, whole[1] + y0 * z, sw * z, sh * z); }
      // The squares' lines stay thin at any zoom. A clip this close goes without: one line each way looks like a stray cross.
      if (!stamp) { g.save(); drawSquares({ g, k: v.k, at: v.at }, m.fit, Math.max(10, Math.min(13, v.w / 70)), family); g.restore(); }
    } else g.drawImage(v.base, ...whole);
    if (layer === 'replay') {
      if (view.depth) drawDepthMap(g, v);
      if (view.zones) drawZones(g, v, t);
      if (view.spotting) drawSpotting(g, v, t);
      if (view.spotLines) drawSpotters(g, v, t);
      if (view.aimLines) drawAimLines(g, v, t);
      if (view.marks) drawMarks(g, v, t);
      if (view.abilities) drawAbilities(g, v, t);
      if (view.shots) drawShots(g, v, t, only);
      if (view.crits && critList.length) drawCrits(g, v, t);
      if (film) filmLook(g, true);
      drawTanks(g, v, t);
      if (view.zones) drawTaking(g, v, t);
      if (view.abilities) drawGloms(g, v, t);
      for (const b of blasts) if (t >= b.t && t <= b.t + BLAST.seconds) { const [x, y] = v.at(b.x, b.y); drawBlast(g, x, y, Math.max(b.kind === 'death' ? 24 : 14, b.r * v.k), t - b.t, { seed: b.t }); }
    } else if (layer === 'history') drawHistory(g, v, t);
    else drawStatic(g, v, t);
    if (layer === 'replay') drawCapture(g, v, t, stamp);
    if (stamp) { clipStamp(g, v, t, note); }
  }
  const render = () => {
    if (!V) rebuild(); if (!V) return;
    aimFollow(now); clampCam();
    const t = now, zv = camView(V);
    time.textContent = `${clock(t)} / ${clock(end)}`; time.title = matchLeft(t) != null ? `The in-game timer reads ${clock(matchLeft(t))} left` : 'Time into the replay'; slider.value = t; updateFights(t); updateSide(t);
    updateActionCam(t); updateReplayTip(t); updateHistory(t);
    if (view.layer !== 'replay' && view.layer !== 'iso' && view.layer !== 'history') { const key = `${view.layer}|${view.who}|${view.shots}|${settling(t) ? t.toFixed(2) : Math.floor(t * (view.layer === 'contact' ? 4 : 1))}|${V.w}|${cam.z.toFixed(2)}|${Math.round(cam.ox)}|${Math.round(cam.oy)}`; if (key === heatKey) { if (pinned) positionPopup(zv); return; } heatKey = key; }
    spots = []; const t0 = performance.now(); drawFrame(ctx, zv, t, { hover: true }); collecting = false;
    frameMs = frameMs ? frameMs * .85 + (performance.now() - t0) * .15 : performance.now() - t0; canvas.dataset.frameMs = frameMs.toFixed(1);   // how long drawing a frame takes, averaged
    if (pinned) { refreshCard(t); positionPopup(zv); }
  };
  const seek = t => { now = clamp(t, 0, end); render(); };

  // Hovering a tank answers "what is it doing right now?" and nothing else; clicking it opens the rest, in groups.
  const plain = (cls, text) => { const x = el('span', { class: cls }); x.textContent = text; return x; };   // player names are never parsed as markup
  const chip = (text, tone, title) => el('span', { class: `mv-chip ${tone ?? ''}`, title }, text);
  const tankNow = (p, t) => {
    const dead = p.died != null && t >= p.died, ab = dead ? null : abilityNow(p, t), en = dead ? null : energyAt(p, t), out = [];
    if (dead) return [chip(`Destroyed at ${clock(p.died)}`, 'bad')];
    for (const q of outAt(p.out, t)) out.push(chip(`${MODULES[q.kind].word} ${q.est ? '~' : ''}${Math.ceil(q.t1 - t)} s`, 'bad', MODULES[q.kind].text));
    if (p.line && inWindow(p.line.spotted, t)) out.push(chip('Spotted', 'warn'));
    if (ab) out.push(chip(ab.text, 'on')); else if (p.ability && en != null && p.en?.cost) { const c = castsHeld(en, p.en.max, costAt(p, t)); out.push(chip(c.now ? `${p.ability} ready${c.now > 1 ? ` ×${c.now}` : ''}` : `${p.ability} ${Math.floor(en / c.step * 100)}%`, c.now ? 'good' : '')); }
    const place = view.layer === 'history' ? placeOf(p, t) : null; if (place) out.push(chip(`Spot used in ${place.wins} of ${hist.data.wins} wins, ${place.losses} of ${hist.data.losses} losses`, verdict(place) === 'win' ? 'good' : '', 'Games with one of your team within 40 m of here, 12 seconds either side of now'));
    if (where(p, t)?.held) out.push(chip('Out of sight', '', 'This is the last place the replay gave'));
    return out;
  };
  // Built once per card; update(t) changes only the numbers, so the picture doesn't reload and the buttons stay clickable during playback.
  const tankCard = (p, extra) => {
    const bar = el('i'), hp = el('b', { class: 'num' }), chips = el('div', { class: 'mv-chips' });
    const node = el('div', { class: 'mv-tc' },
      el('div', { class: 'mv-tc-head' }, p.vid ? picture('vehicles', p.vid, p.tank) : null, el('div', { class: 'mv-tc-who' }, plain('mv-tc-name', `${p.me ? YOU : p.name}${p.clan ? ` [${p.clan}]` : ''}`), el('small', {}, `${p.tank} · ${p.tclass}`)), el('span', { class: `mv-tc-side ${p.side}` }, p.me ? YOU === 'You' ? 'You' : 'Recorder' : p.side === 'enemy' ? 'Enemy' : 'Ally'), extra ?? null),
      el('div', { class: 'mv-tc-hp' }, el('div', { class: 'mv-hp' }, bar), hp, p.maxHp ? el('small', { class: 'num' }, `/ ${num(p.maxHp)}`) : null), chips);
    return { node, update: t => {
      const left = hpAt(p, t), dead = p.died != null && t >= p.died;
      bar.style.width = `${dead || left == null || !p.maxHp ? 0 : clamp(left / p.maxHp, 0, 1) * 100}%`; hp.textContent = dead ? '0' : num(left); chips.replaceChildren(...tankNow(p, t));
    } };
  };
  let tipCard = null;
  const tankTip = (p, t) => {
    if (tipCard?.p !== p) { const foot = el('div', { class: 'mv-tc-foot' }); tipCard = { p, foot, ...tankCard(p) }; tipCard.node.append(foot); }
    tipCard.update(t); tipCard.foot.textContent = view.follow === p.name ? 'Click for build and stats' : 'Click for build and stats · double-click to follow'; return tipCard.node;
  };
  const partsOf = (kind, names) => names.map(name => { const found = Object.values(catalog?.[kind] ?? {}).find(x => x.name === name); return el('span', { class: 'mv-part', title: found?.text ?? '' }, picture(kind, found?.id, name), name); });
  const group = (title, ...kids) => kids.flat().some(Boolean) ? el('div', { class: 'mv-tc-group' }, el('div', { class: 'eyebrow' }, title), ...kids) : null;
  // Where it is looking and who sees it, for the open card.
  const tankFacts = (p, t) => {
    const facts = [], ori = orientAt(p, t), dead = p.died != null && t >= p.died, mine = P.find(q => q.me), my = mine && mine !== p ? orientAt(mine, t) : null, fact = (k, v) => facts.push(el('dt', {}, k), el('dd', {}, v));
    if (!dead) {
      const lock = aimTarget(p, t), seen = spotText(p, t), here = where(p, t), at = mine && mine !== p ? where(mine, t) : null;
      if (lock) fact('Aiming at', plain('', `${nm(lock.target.name)} (${lock.target.tank}), ${lock.distM} m`));
      if (seen) fact('Seen by', plain('', seen.replace(/^Spotted by |^Likely |^Spotted, /, '')));
      if (here && at) fact(YOU === 'You' ? 'From you' : `From ${YOU}`, `${Math.round(Math.hypot(here.x - at.x, here.y - at.y) / 100)} m${ori?.z != null && my?.z != null && Math.abs(ori.z - my.z) >= 1 ? `, ${Math.abs(Math.round(ori.z - my.z))} m ${ori.z > my.z ? 'higher' : 'lower'}` : ''}`);
      if (ori) fact('Facing', `${compass(ori.hull)}${ori.turret != null && angDiff(ori.hull, ori.turret) > 20 ? `, gun ${compass(ori.turret)}` : ''}${ori.exact ? '' : ' (estimated)'}`);
    }
    return facts;
  };
  // The part that stays the same: what it did in the match and what it is built like.
  const tankFixed = p => {
    const spots = spotting?.players?.[p.name]?.spots, cell = (k, v) => el('div', {}, el('b', { class: 'num' }, num(v)), el('small', {}, k)), spent = p.points.filter(x => x.points);
    const stat = Object.entries(p.bld ?? {}).filter(([k, [now, base]]) => STAT[k] && base && Math.abs((now - base) / base) >= .005).map(([k, [now, base]]) => { const d = (now - base) / base, better = (d > 0) !== (STAT[k][1] === 1); return el('span', { class: `mv-chip ${better ? 'good' : 'bad'}`, title: `${round1(base)} → ${round1(now)}` }, `${STAT[k][0]} ${d > 0 ? '+' : '−'}${Math.abs(Math.round(d * 100))}%`); });
    return [el('div', { class: 'mv-tc-nums' }, cell('dealt', p.damage), cell('taken', p.damage_taken), cell('kills', p.kills), cell('blocked', p.blocked), cell('assist', p.assist), spots != null ? cell('spotted (est.)', spots) : null),
      group('Components', p.components.length ? el('div', { class: 'mv-parts' }, partsOf('components', p.components), p.hidden_slots ? el('span', { class: 'mv-part unknown', title: `The replay names ${p.components.length} of 3 components. ${m.hidden_components.join(', ')} never show up for anyone in the replays checked, so it is most likely one of those. The slot could also be empty.` }, `${p.hidden_slots} not shown: likely ${m.hidden_components.join(', ').replace(/, ([^,]+)$/, ' or $1')}`) : null) : el('small', { class: 'few' }, 'Not in the replay')),
      group('Keystone and shells', p.keystone || p.shells.length ? el('div', { class: 'mv-parts' }, p.keystone ? el('span', { class: 'mv-part key' }, p.keystone) : null, partsOf('ammo', p.shells)) : null),
      group('Talent points', spent.length ? el('div', { class: 'mv-parts' }, spent.map(x => el('span', { class: 'mv-part' }, x.name, el('b', { class: 'num' }, `${x.points}/${x.max}`)))) : null),
      group('Against the tank\'s base', stat.length ? el('div', { class: 'mv-chips' }, stat) : null)];
  };
  const fightText = f => [`${clock(f.start)} to ${clock(f.end)}${f.square ? ` in ${f.square}` : ''}`, `Your team lost ${f.lost} and killed ${f.killed}`, `Damage taken ${num(f.taken)}, dealt ${num(f.dealt)}`];
  const shotText = s => {
    const lbl = s.outcome === 'hit' ? 'HIT' : s.outcome === 'deflect' ? 'BOUNCED' : 'MISS';
    const imp = s.impact;
    const impLine = imp
      ? `${s.outcome === 'deflect' ? 'Bounced off' : 'Hit'}: ${imp.label} · ${imp.plateAngle}° (${imp.angleWord})${imp.vert ? `, ${imp.vert}` : ''}${imp.exactHull ? '' : ' (est. facing)'}`
      : null;
    const traj = [
      s.dist_m != null ? `${s.dist_m} m` : null,
      s.speed0 != null ? `${s.speed0} m/s` : null,
      s.pitch0 != null ? `pitch ${s.pitch0}°` : null,
      s.z0 != null && s.z1 != null ? `Δz ${s.z0 >= s.z1 ? '+' : ''}${((s.z0 - s.z1) / 100).toFixed(1)} m` : null,
    ].filter(Boolean).join(' · ');
    return [`${lbl} · ${s.ammo ?? 'Shell'} at ${clock(s.end)}`,
      s.shooter ? `${s.exact ? 'Fired by' : 'Likely'} ${s.shooter.me ? 'you' : `${s.shooter.name} (${s.shooter.tank})`}` : 'Shooter not in replay',
      traj || null,
      impLine,
      s.outcomeNote].filter(Boolean);
  };
  const hitZone3d = shot => {
    const imp = shot.impact, outcome = shot.outcome;
    if (!imp) return null;
    const c = shotModel(shot, { width: 190, height: 150 });
    c.style.flex = 'none'; c.style.width = '190px'; c.title = `${imp.label} (${outcome === 'deflect' ? 'bounced' : 'penetrated'}) against ${penWords(shot)}. Green goes through, yellow is 50-50, red bounces. Drag to turn.`;
    return c;
  };
  const hitZoneSvg = (imp, outcome) => {
    if (!imp) return null;
    const col = outcome === 'deflect' ? '#fbbf24' : '#f87171';
    const isTurret = imp.part === 'turret';
    const hi = z => !isTurret && imp.zone === z ? col : 'rgba(148,163,184,0.22)';
    const trCol = imp.trackHit || imp.part === 'lower' ? col : 'rgba(148,163,184,0.32)';
    const turFill = isTurret ? col : 'rgba(15,23,42,0.85)';
    return svg('svg', { viewBox: '0 0 88 104', class: 'mv-hitzone', role: 'img', 'aria-label': `Estimated impact on ${imp.label}` },
      svg('text', { x: 44, y: 11, 'text-anchor': 'middle', class: 'mv-hz-lbl' }, isTurret ? 'TURRET' : 'FRONT'),
      svg('rect', { x: 22, y: 20, width: 8, height: 64, rx: 3, fill: trCol }),
      svg('rect', { x: 58, y: 20, width: 8, height: 64, rx: 3, fill: trCol }),
      svg('polygon', { points: '30,22 58,22 54,36 34,36', fill: hi('Front') }),
      svg('polygon', { points: '30,82 58,82 54,68 34,68', fill: hi('Rear') }),
      svg('polygon', { points: '30,22 34,36 34,68 30,82', fill: hi('Left side') }),
      svg('polygon', { points: '58,22 54,36 54,68 58,82', fill: hi('Right side') }),
      svg('circle', { cx: 44, cy: 52, r: 9, fill: turFill, stroke: '#e2e8f0', 'stroke-width': 1.5 }),
      svg('line', { x1: 44, y1: 52, x2: 44, y2: 18, stroke: '#e2e8f0', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
      svg('text', { x: 44, y: 98, 'text-anchor': 'middle', class: 'mv-hz-lbl' }, `${imp.label} · ${imp.plateAngle}°`));
  };
  const abilityText = a => {
    const durLine = a.dur != null
      ? `${a.exactEnd ? 'Lasted' : 'Est. duration'} ${a.dur} s (until ${clock(a.end)})${a.extraPts ? ` · base ${a.baseDur} s + ${a.extraPts} pt${a.extraPts > 1 ? 's' : ''} Repulsor Duration` : a.baseDur && !a.exactEnd ? ' from GameData' : ''}`
      : a.kind === 'glom' ? `${a.on ? `Stuck to ${a.on.me ? YOU.toLowerCase() : a.on.tank}` : 'Stuck to the ground'}${a.popped ? `, set off at ${clock(a.end)}` : ', never set off'}` : ['ramp', 'wall', 'bush', 'burn'].includes(a.kind) ? 'Stood until the end of the replay' : 'End not in the replay';
    return [`${KIND[a.kind] ?? a.kind} at ${clock(a.t)}`,
      a.owner ? `${a.likely ? 'Likely ' : ''}${a.owner.me ? 'yours' : `${a.owner.name} (${a.owner.tank})`}` : 'Whose isn\'t in the replay',
      durLine,
      a.keystoneNote,
      a.kind === 'bubble' ? 'Where and when are exact; the size was measured in the game\'s sandbox (the replay doesn\'t record it)' : a.kind === 'smoke' ? a.yaw == null ? 'The replay gives where it stands and how long it lasts, not which way it faces' : 'Where it stands, which way it faces and how long it lasts are exact; its length is an estimate' : a.kind === 'ramp' ? `Where it stands and which way it launches are exact; its size is an estimate` : a.kind === 'wall' ? 'Where it stands and which way it runs are exact; its size is measured from walls placed side by side' : a.kind === 'mortar' ? 'Where the bomb was first seen; its flight isn\'t in the replay' : a.kind === 'mines' ? 'Where it was dropped. When it went off isn\'t in the replay, so it shows for up to 90 s (estimated)' : null].filter(Boolean);
  };
  const describeHit = hit => {
    if (hit.tank) return { kind: 'tank', tank: hit.tank };
    if (hit.shot) return { kind: 'shot', badge: hit.shot.outcome.toUpperCase(), title: `${hit.shot.ammo ?? 'Shell'} · ${clock(hit.shot.end)}`, lines: shotText(hit.shot).slice(1), wx: hit.shot.x1, wy: hit.shot.y1, shot: hit.shot };
    if (hit.ability) return { kind: 'ability', badge: KIND[hit.ability.kind] ?? hit.ability.kind, title: `${KIND[hit.ability.kind] ?? hit.ability.kind} · ${clock(hit.ability.t)}`, lines: abilityText(hit.ability).slice(1), wx: hit.ability.x, wy: hit.ability.y };
    if (hit.f) return { kind: 'fight', badge: 'Fight', title: `${clock(hit.f.start)}–${clock(hit.f.end)}`, lines: fightText(hit.f).slice(1), wx: hit.f.x, wy: hit.f.y };
    const h = hit.h, victim = byName.get(h.victim), src = h.src;
    return { kind: 'hit', badge: `−${num(h.amount)} HP`, title: `${h.victim === me?.name ? YOU : h.victim} (${victim?.tank ?? '?'})`, lines: [`At ${clock(h.t)}${h.square ? ` in ${h.square}` : ''}`, src ? `${byWord(h)[0].toUpperCase() + byWord(h).slice(1)} ${src === me?.name ? 'you' : src} (${PB.get(src)?.tank ?? '?'})${h.range && !h.shot ? `, ${Math.round(h.range / 100)} m away` : ''}` : 'No enemy in sight was close enough to name a source'], wx: h.x, wy: h.y };
  };
  const closePopup = () => { pinned = null; popup.hidden = true; };
  const positionPopup = zv => {
    if (!pinned) return;
    let sx, sy;
    if (view.layer === 'iso') {   // the 3D view places things itself: use where it last drew this one
      const s = spots.find(q => pinned.tank ? q.tank === pinned.tank : pinned.shot ? q.shot === pinned.shot : false); if (!s) return;
      sx = s.px; sy = s.py;
    } else {
      const at = pinned.tank ? where(pinned.tank, now) : { x: pinned.wx, y: pinned.wy };
      if (!at || at.x == null) return;
      [sx, sy] = zv.at(at.x, at.y);
    }
    const pw = popup.offsetWidth || 290, ph = popup.offsetHeight || 140;
    if (pinned.tank) {
      const room = zv.w - pw - 16; if (view.follow === pinned.tank.name) pinned.left = false; else if (pinned.left == null) pinned.left = sx > zv.w / 2; else if (pinned.left ? sx < pw + 16 && sx < room : sx > room && sx > pw + 16) pinned.left = !pinned.left;
      popup.style.left = `${pinned.left ? 8 : Math.max(8, zv.w - pw - 8)}px`; popup.style.top = '8px'; return;
    }
    const left = clamp(sx + 14, 8, Math.max(8, zv.w - pw - 8));
    const top = clamp(sy - 16, 8, Math.max(8, zv.h - ph - 8));
    popup.style.left = `${left}px`; popup.style.top = `${top}px`;
  };
  const refreshCard = t => {
    if (!pinned?.tank) return; const p = pinned.tank, on = view.follow === p.name, key = `${Math.round(t * 4)}${on}`; if (pinned.liveAt === key) return; pinned.liveAt = key;   // four times a second is plenty to read
    pinned.card.update(t); pinned.facts.replaceChildren(...tankFacts(p, t)); pinned.lock.textContent = on ? 'Stop following' : 'Follow this tank';
  };
  const openPopup = hit => {
    pinned = describeHit(hit); popup.classList.toggle('tank', !!pinned.tank);
    if (pinned.tank) {
      const p = pinned.tank;
      pinned.card = tankCard(p, el('button', { class: 'mv-pop-x', type: 'button', 'aria-label': 'Close', onclick: () => { closePopup(); render(); } }, '×'));
      pinned.facts = el('dl', { class: 'mv-facts' }); pinned.lock = el('button', { class: 'act small main', type: 'button', onclick: () => setFollow(view.follow === p.name ? null : p.name) });
      popup.replaceChildren(pinned.card.node, pinned.facts, el('div', { class: 'mv-pop-acts' }, pinned.lock), ...tankFixed(p).filter(Boolean));
      popup.hidden = false; hideTip(); if (V) { refreshCard(now); positionPopup(camView(V)); }
      return;
    }
    const closeBtn = el('button', { class: 'mv-pop-x', type: 'button', 'aria-label': 'Close popup', onclick: closePopup }, '×');
    popup.replaceChildren(
      el('div', { class: 'mv-pop-head' }, el('span', { class: `mv-pop-badge ${pinned.kind} ${pinned.badge.toLowerCase()}` }, pinned.badge), el('b', {}, pinned.title), closeBtn),
      pinned.shot?.impact ? el('div', { class: 'mv-pop-hz' }, (localStorage.getItem('tyr.hz2d') === '1' ? hitZoneSvg(pinned.shot.impact, pinned.shot.outcome) : hitZone3d(pinned.shot)), el('div', { class: 'mv-pop-body' }, pinned.lines.map(l => el('div', {}, l))))
        : el('div', { class: 'mv-pop-body' }, pinned.lines.map(l => el('div', {}, l))));
    popup.hidden = false;
    if (V) positionPopup(camView(V));
  };
  // Wheel zoom toward cursor, drag to pan, double-click to zoom/reset, click to open popup.
  let drag = null;
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    if (view.layer === 'iso') {
      zoomIso(e.deltaY < 0 ? 1.16 : 1 / 1.16);
      return;
    }
    const box = canvas.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.28 : 1 / 1.28, e.clientX - box.left, e.clientY - box.top);
  }, { passive: false });
  canvas.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    if (view.layer === 'iso') {
      drag = { x: e.clientX, y: e.clientY, yaw: isoCam.yaw, tilt: isoCam.tilt, px: isoCam.panX, py: isoCam.panY, pan: e.shiftKey, iso: true, moved: false };
      canvas.style.cursor = 'grabbing';
      return;
    }
    drag = { x: e.clientX, y: e.clientY, ox: cam.ox, oy: cam.oy, moved: false };
    if (cam.z > 1.001) canvas.style.cursor = 'grabbing';
  });
  const onWinMove = e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (drag.iso && drag.moved) {
      if (drag.pan) { view.follow = null; isoCam.panX = drag.px + dx; isoCam.panY = drag.py + dy; }
      else { isoCam.yaw = drag.yaw + dx * 0.45; isoCam.tilt = clamp(drag.tilt + dy * 0.32, 16, 80); }
      busyIso(160); updateZoomUI(); render();
      return;
    }
    if (drag.moved && cam.z > 1.001) { view.follow = null; cam.ox = drag.ox + dx; cam.oy = drag.oy + dy; clampCam(); heatKey = null; render(); }
  };
  const onWinUp = () => { if (drag) { setTimeout(() => { drag = null; }, 0); if (view.layer === 'iso' || cam.z > 1.001) canvas.style.cursor = 'grab'; } };
  window.addEventListener('mousemove', onWinMove);
  window.addEventListener('mouseup', onWinUp);
  canvas.addEventListener('dblclick', e => {
    const on = hitAt(canvas, spots, e, 14);
    if (on?.tank) { closePopup(); return setFollow(on.tank.name); }
    if (view.layer === 'iso') {
      resetIso(); return;
    }
    const box = canvas.getBoundingClientRect();
    if (cam.z > 1.05) resetZoom(); else zoomAt(2.4, e.clientX - box.left, e.clientY - box.top);
  });
  zoomInBtn.addEventListener('click', () => {
    if (view.layer === 'iso') return zoomIso(1.25);
    zoomAt(1.35);
  });
  zoomOutBtn.addEventListener('click', () => {
    if (view.layer === 'iso') return zoomIso(1 / 1.25);
    zoomAt(1 / 1.35);
  });
  zoomResetBtn.addEventListener('click', () => {
    if (view.layer === 'iso') return resetIso();
    resetZoom();
  });
  canvas.addEventListener('mousemove', e => {
    if (drag?.moved) return hideTip();
    const hit = hitAt(canvas, spots, e, 12);
    canvas.style.cursor = hit ? 'pointer' : (view.layer === 'iso' || cam.z > 1.001 ? 'grab' : 'default');
    if (!hit) return hideTip();
    if (hit.tank) return pinned?.tank === hit.tank ? hideTip() : showTip(e, tankTip(hit.tank, now));
    if (hit.shot) return showTip(e, shotText(hit.shot));
    if (hit.ability) return showTip(e, abilityText(hit.ability));
    if (hit.f) return showTip(e, fightText(hit.f));
    const h = hit.h, victim = byName.get(h.victim), src = h.src;
    showTip(e, [`${h.victim === me?.name ? YOU : h.victim} (${victim?.tank ?? '?'}) lost ${num(h.amount)} health`, `At ${clock(h.t)}${h.square ? ` in ${h.square}` : ''}`,
      src ? `${byWord(h)[0].toUpperCase() + byWord(h).slice(1)} ${src === me?.name ? 'you' : src} (${PB.get(src)?.tank ?? '?'})${h.range && !h.shot ? `, ${Math.round(h.range / 100)} m away` : ''}` : 'No enemy in sight was close enough to name a source']);
  });
  canvas.addEventListener('mouseleave', hideTip);
  canvas.addEventListener('click', e => {
    if (drag?.moved) return;
    const hit = hitAt(canvas, spots, e, 14);
    if (!hit) { closePopup(); view.focus = null; heatKey = null; render(); return; }
    if (hit.tank) view.focus = hit.tank.name;
    openPopup(hit); heatKey = null; render();
  });

  // Playback, smooth: requestAnimationFrame moves the clock; Bullet cam speeds up between shots & slows on impacts.
  // Action cam shows the target tank's real 3D armor model rotated toward the incoming shell whenever a placed shot lands.
  // Replay tips show timestamped coaching popups for successes and failures during playback.
  const shotPrio = s => (me && s.targetTank === me.name ? 3 : me && s.by === me.name ? 2 : view.focus && (s.targetTank === view.focus || s.by === view.focus) ? 1.5 : 1);
  // Build a unified impact list: placed shells when present, plus damage-hit fallback for older matches without shell trajectories.
  const hitFallbackShots = (!shots.some(s => s.impact) ? hits.filter(h => h.impact && h.how !== 'missile').map(h => ({
    t: h.t - 0.15, end: h.t, outcome: 'hit', targetTank: h.victim, by: h.src ?? null,
    shooter: h.src ? PB.get(h.src) : null, ammo: 'Standard', dist_m: h.range ? Math.round(h.range / 100) : null,
    hit: h, impact: h.impact,
  })) : []);
  const placedShots = [...shots.filter(s => s.impact && s.targetTank && (s.outcome === 'hit' || s.outcome === 'deflect')), ...hitFallbackShots].sort((a, b) => a.end - b.end);
  const shotCamYaw = imp => {
    const rel = imp?.rel ?? 0;
    const off = rel >= 0 ? -20 : 20;
    return 180 + rel + off;   // armor3d: yaw=180 faces FRONT (+Y), yaw=270 faces RIGHT (+X), yaw=90 faces LEFT (-X), yaw=0 faces REAR (-Y)
  };
  const actionCamBtn = el('button', { class: 'act ghost small mv-toggle', type: 'button', 'aria-pressed': String(view.actionCam), title: 'Show a 3D armor Impact Cam when a shot lands' }, 'Action cam');
  actionCamBtn.classList.toggle('is-on', view.actionCam);
  let acamDismissed = null, acamRaf = 0;
  const acam = { shot: null, shownAt: -1, model: null, last: -1 };
  // What a shell met, for the armor model: where it struck, which way it came from, and the pen of the gun and shell that fired it.
  const shotModel = (s, opts) => {
    const imp = s.impact, tank = PB.get(s.targetTank)?.tank ?? null, rad = (imp.rel ?? 0) * Math.PI / 180, pen = s.shooter && catalog ? shellPen(catalog, s.shooter.code ?? s.shooter.tank, s.ammo ?? 'Standard') : {};
    return armorTank3d({ tank, compact: true, numbers: false, showLegend: false, allowFullscreen: false, label: tank ?? 'target', mode: 'plate',
      hilite: { part: imp.trackHit ? 'lower' : (imp.part || 'hull'), zone: imp.zone, outcome: s.outcome }, shotFrom: [Math.sin(rad), Math.cos(rad), imp.dz != null && s.dist_m ? clamp(imp.dz / s.dist_m, -0.6, 0.8) : 0.04], struckUp: imp.relH, struckAt: imp.spot,
      yaw: shotCamYaw(imp), pitch: clamp(imp.dz != null ? 18 + imp.dz * 0.9 : 22, 8, 52), pen: pen.pen ?? null, penLabel: pen.penLabel ?? '', ...opts });
  };
  const penWords = s => { const p = s.shooter && catalog ? shellPen(catalog, s.shooter.code ?? s.shooter.tank, s.ammo ?? 'Standard') : {}; return p.pen ? `${p.isHe ? 'HE, ' : ''}${p.pen} mm pen` : (s.ammo ?? 'Standard'); };
  // The armor check in a line: the plate, what the angle makes of it, and what that says about this shell. Geometry only, so a simulation.
  // The spot is estimated from the shell's end point, so where the armor and the replay disagree, the replay's result stands.
  const armorLine = (info, outcome) => {
    if (!info) return null;
    if (info.th <= 0) return 'Struck a part with no armor value';
    const odd = (info.verdict === 'blocked' || info.th >= 255) && outcome === 'hit' ? '. It went through, so it likely found a thinner spot nearby' : info.verdict === 'penetrates' && outcome === 'deflect' ? '. It bounced, so it likely met a steeper or thicker spot nearby' : '';
    if (info.th >= 255) return `Aimed at a plate nothing goes through${odd}`;
    const says = ({ blocked: 'red, bounces', '50-50': 'yellow, 50-50', penetrates: 'green, goes through' })[info.verdict];
    return `${info.th} mm plate at ${info.angle}° = ${info.mm} mm${says ? ` · ${says}` : ''}${odd}`;
  };
  // Shells that land on the same tank close together share one card: { target, shots, end, last }.
  const bursts = shotBursts(placedShots), burstPrio = b => Math.max(...b.shots.map(shotPrio));
  const burstModel = (b, opts) => {
    if (b.shots.length === 1) return shotModel(b.shots[0], opts);
    const tank = PB.get(b.target)?.tank ?? null, dirs = b.shots.map(s => { const imp = s.impact, rad = (imp.rel ?? 0) * Math.PI / 180; return { imp, x: Math.sin(rad), y: Math.cos(rad), s }; });
    const mean = Math.atan2(dirs.reduce((q, d) => q + d.x, 0), dirs.reduce((q, d) => q + d.y, 0) || 1e-6) * 180 / Math.PI;   // seen from the side most of them came from
    return armorTank3d({ tank, compact: true, numbers: false, showLegend: false, allowFullscreen: false, label: tank ?? 'target', mode: 'plate', yaw: shotCamYaw({ rel: mean }), pitch: 34,
      volley: dirs.map(({ imp, x, y, s }) => ({ hilite: { part: imp.trackHit ? 'lower' : (imp.part || 'hull'), zone: imp.zone, outcome: s.outcome }, shotFrom: [x, y, imp.dz != null && s.dist_m ? clamp(imp.dz / s.dist_m, -0.6, 0.8) : 0.04], struckUp: imp.relH, struckAt: imp.spot })), ...opts });
  };
  const burstTracer = (b, t) => b.shots.length === 1 ? tracerAt(b.shots[0], t) : { volley: b.shots.map(s => t < s.end - 0.18 ? null : tracerAt(s, t).progress) };
  const tracerKey = q => q.volley ? q.volley.map(p => p ?? -1).join() : String(q.progress);
  const outcomeWord = s => s.outcome === 'deflect' ? 'Bounced' : 'Went through';
  const ROWS = 6;   // as many shells as a card lists
  // Who else is being hit while this card is up, so it is clear the card isn't about them.
  const alsoHit = (b, among = bursts) => { const n = new Map(); for (const q of among) if (q !== b && q.target !== b.target && q.end <= b.last + 0.6 && q.last >= b.end - 0.6) n.set(q.target, (n.get(q.target) ?? 0) + q.shots.length); return n.size ? `Also under fire: ${[...n].map(([name, k]) => `${PB.get(name)?.tank ?? 'a tank'}${k > 1 ? ` ×${k}` : ''}`).join(', ')}` : null; };
  // Which burst to show at t. The one on screen stays at least 1.1 s, unless a more important one (on you) lands, so the card doesn't flicker.
  const pickShot = (t, cam, skip = null) => {
    let best = null, top = -1;
    for (const b of bursts) { if (b === skip || t < b.end - 0.18 || t > b.last + 2.8) continue; const score = burstPrio(b) * 10 - Math.max(0, t - b.last); if (score > top) { top = score; best = b; } }
    const cur = cam.shot; if (cur && cur !== skip && best && best !== cur && t >= cur.end - 0.18 && t <= cur.last + 2.8 && Math.abs(t - cam.shownAt) < 1.1 && burstPrio(best) <= burstPrio(cur)) best = cur;
    return best;
  };
  const tracerAt = (s, t) => ({ outcome: s.outcome, progress: 1 - Math.pow(1 - clamp((t - (s.end - 0.18)) / 0.65, 0.06, 1), 2) });   // eases in
  actionCamBtn.addEventListener('click', () => {
    view.actionCam = !view.actionCam; remember();
    actionCamBtn.setAttribute('aria-pressed', String(view.actionCam));
    actionCamBtn.classList.toggle('is-on', view.actionCam);
    if (!view.actionCam) { cancelAnimationFrame(acamRaf); actionCamEl.classList.remove('is-open'); actionCamEl.setAttribute('aria-hidden', 'true'); acam.shot = null; acam.model = null; }
    else updateActionCam(now);
  });
  function updateActionCam(t) {
    if (!view.actionCam || (view.layer !== 'replay' && view.layer !== 'iso')) { cancelAnimationFrame(acamRaf); actionCamEl.classList.remove('is-open'); actionCamEl.setAttribute('aria-hidden', 'true'); return; }
    const best = pickShot(t, acam, acamDismissed);
    if (!best) { cancelAnimationFrame(acamRaf); actionCamEl.classList.remove('is-open'); actionCamEl.setAttribute('aria-hidden', 'true'); acam.shot = null; acam.model = null; return; }
    const targetP = PB.get(best.target), tracer = burstTracer(best, t), key = tracerKey(tracer), many = best.shots.length > 1;
    if (best !== acam.shot) {
      acam.shot = best; acam.shownAt = t; acam.last = key;
      acam.model = burstModel(best, { width: 216, height: 152, tracer });
      const first = best.shots[0], imp = first.impact, shooterP = first.shooter, check = el('div', { class: 'mv-acam-check' }), also = alsoHit(best);
      if (!many) acam.model.ready.then(info => { check.textContent = armorLine(info, first.outcome) ?? ''; });
      const penText = penWords(first), badge = many ? 'hit' : first.outcome;
      acam.rows = many ? best.shots.slice(0, ROWS).map((s, n) => ({ s, row: el('div', { class: `mv-acam-row ${s.outcome}` }, el('i', {}, String(n + 1)), el('span', {}, s.shooter ? (s.shooter.me ? YOU : s.shooter.tank) : 'Unseen'), el('small', {}, outcomeWord(s)), el('b', { class: 'num' }, s.hit?.amount ? `−${num(s.hit.amount)}` : '')) })) : [];
      acam.total = many ? el('b', { class: 'num' }) : null;
      actionCamEl.replaceChildren(
        el('div', { class: 'mv-acam-head' },
          el('span', { class: `mv-pop-badge ${badge}` }, many ? `${best.shots.length} SHOTS` : first.outcome === 'deflect' ? 'BOUNCED' : 'PENETRATED'),
          el('b', {}, 'Action cam'),
          el('span', { class: 'num mv-acam-time' }, clock(best.end)),
          el('button', { class: 'mv-pop-x', type: 'button', 'aria-label': 'Dismiss Action Cam', onclick: () => { acamDismissed = best; actionCamEl.classList.remove('is-open'); actionCamEl.setAttribute('aria-hidden', 'true'); } }, '×')),
        el('div', { class: 'mv-acam-body' },
          acam.model,
          el('div', { class: 'mv-acam-meta' },
            el('div', { class: 'mv-acam-target' }, `${many ? 'On ' : ''}${targetP?.me ? YOU : (targetP?.name ?? '?')} · ${targetP?.tank ?? '?'}`, acam.total),
            many ? [acam.rows.map(q => q.row), best.shots.length > ROWS ? el('div', { class: 'mv-acam-sub' }, `and ${best.shots.length - ROWS} more`) : null] : [
              el('div', {}, `${imp.label} · ${imp.plateAngle}° (${imp.angleWord})`),
              el('div', { class: 'mv-acam-sub' }, shooterP ? `${shooterP.me ? YOU : shooterP.tank} → ${penText}` : penText), check,
              el('div', { class: 'mv-acam-sub' }, [first.hit?.amount ? `−${num(first.hit.amount)} HP` : null, first.dist_m != null ? `${first.dist_m} m` : null, imp.vert].filter(Boolean).join(' · ') || 'Estimated impact')],
            also ? el('div', { class: 'mv-acam-also' }, also) : null,
            el('button', { class: 'act ghost small mv-acam-btn', type: 'button', onclick: () => activate('armor') }, 'Open Armor tab →'))));
      actionCamEl.setAttribute('aria-hidden', 'false');
      cancelAnimationFrame(acamRaf);
      acamRaf = requestAnimationFrame(() => actionCamEl.classList.add('is-open'));
    } else if (key !== acam.last) {   // still once every shell has arrived; the model itself isn't redrawn
      acam.last = key; acam.model.setTracer(tracer);
    }
    if (many) {   // a row lights up as its shell lands, and the damage adds up
      let sum = 0; for (const s of best.shots) if (t >= s.end) sum += s.hit?.amount ?? 0;
      for (const q of acam.rows) q.row.classList.toggle('is-in', t >= q.s.end - 0.05); acam.total.textContent = sum ? ` −${num(sum)}` : '';
    }
  }

  // Build timestamped coaching moments (successes & failures) for this match.
  const replayTipsList = (() => {
    const out = [];
    const add = (t, tone, title, text) => {
      if (t == null || !isFinite(t)) return;
      out.push({ t: clamp(t, 0, end), tone, title, text });
    };
    // 1. Narrative items with timestamps (already written specifically for this match).
    for (const sec of m.narrative?.sections ?? []) {
      const kind = sec.kind === 'good' ? 'good' : sec.kind === 'bad' ? 'bad' : 'turn';
      for (const it of sec.items ?? []) {
        if (it.t != null && it.text) {
          add(it.t, kind, kind === 'good' ? 'Good play' : kind === 'bad' ? 'Fix this' : 'Turning point', it.text);
        }
      }
    }
    // 2. Your kills, bounced shots, penetrating shots taken, module breaks, and death.
    if (me) {
      for (const d of m.deaths) {
        if (d.killer === me.name) {
          const vic = PB.get(d.victim)?.tank ?? 'enemy';
          add(d.t, 'good', `Eliminated ${vic}`, 'Nice finish! Keep tracking reload timers and push the numbers advantage.');
        } else if (d.victim === me.name) {
          const kil = d.killer ? (PB.get(d.killer)?.tank ?? d.killer) : 'enemy fire';
          add(d.t, 'bad', `Destroyed by ${kil}`, 'Review the last 10 seconds: check whether you were angled toward them, out of cover, or isolated from your team.');
        }
      }
      let lastBounce = -10, lastPen = -10, lastBig = -10;
      for (const s of placedShots) {
        const imp = s.impact;
        if (s.targetTank === me.name && s.outcome === 'deflect' && s.end - lastBounce >= 4) {
          lastBounce = s.end;
          const by = s.shooter?.tank ?? 'enemy';
          add(s.end, 'good', `Bounced ${by} shell`, `Held on ${imp.label} at ${imp.plateAngle}°. Keep angling that plate when peeking.`);
        } else if (s.targetTank === me.name && s.outcome === 'hit' && s.end - lastPen >= 5) {
          lastPen = s.end;
          const by = s.shooter?.tank ?? 'enemy', dmg = s.hit?.amount ? `${num(s.hit.amount)} dmg` : 'hit';
          const angleTip = imp.zone === 'Rear' ? 'Avoid showing your rear — reverse into cover instead of turning away.'
            : (imp.zone === 'Left side' || imp.zone === 'Right side') ? 'Try angling your hull ~25–35° toward the threat to thicken side armor.'
            : imp.plateAngle < 18 ? 'You were nearly flat-on. Wiggle or angle your front plate slightly between shots.'
            : 'Use hard cover or cresting height so only your strongest turret face is exposed.';
          add(s.end, 'bad', `Penetrated (${dmg})`, `${by} hit your ${imp.label} (${imp.plateAngle}°). ${angleTip}`);
        } else if (s.by === me.name && s.outcome === 'hit' && (s.hit?.amount ?? 0) >= 220 && s.end - lastBig >= 5) {
          lastBig = s.end;
          const vic = PB.get(s.targetTank)?.tank ?? 'target';
          add(s.end, 'good', `Big hit (${num(s.hit.amount)}) on ${vic}`, `Connected on ${imp.label} at ${imp.plateAngle}°. Press shots when enemies show flat sides.`);
        }
      }
      for (const c of critList) {
        if (c.p.me) add(c.t, 'bad', `${CRIT[c.kind]} knocked out`, c.kind === 'track' ? 'Tracked in the open — keep repair timing and cover in mind.' : 'Module damaged — disengage briefly until it recovers.');
      }
    }
    out.sort((a, b) => a.t - b.t);
    // Keep moments spaced cleanly (drop exact duplicate timestamps).
    const dedup = [];
    for (const item of out) {
      if (dedup.length && Math.abs(item.t - dedup[dedup.length - 1].t) < 2.2 && item.tone === dedup[dedup.length - 1].tone) continue;
      dedup.push(item);
    }
    return dedup;
  })();

  const renderMomentTicks = () => {
    if (!end || !replayTipsList.length) { momentBar.hidden = true; return; }
    momentBar.hidden = !view.replayTips;
    momentBar.replaceChildren(...replayTipsList.map(ev => el('button', {
      type: 'button',
      class: `mv-mtick ${ev.tone}`,
      style: `left:${(ev.t / end * 100).toFixed(2)}%`,
      title: `${clock(ev.t)} · ${ev.title}`,
      onclick: () => seek(ev.t),
    })));
  };
  let tipDismissedAt = null, lastTipShown = null;
  const tipBadge = ev => ev.tone === 'good' ? 'SUCCESS' : ev.tone === 'bad' ? 'TIP / FIX' : 'MOMENT';
  const tipAt = t => replayTipsList.findLast(ev => ev.t <= t && t - ev.t <= 4.6) ?? null;
  function updateReplayTip(t) {
    if (!view.replayTips || (view.layer !== 'replay' && view.layer !== 'iso') || !replayTipsList.length) { tipToastEl.hidden = true; return; }
    const active = tipAt(t);
    if (!active || active === tipDismissedAt) { tipToastEl.hidden = true; return; }
    if (active !== lastTipShown) {
      lastTipShown = active;
      const badge = tipBadge(active);
      tipToastEl.className = `mv-tip-toast tone-${active.tone}`;
      tipToastEl.replaceChildren(
        el('div', { class: 'mv-tip-head' },
          el('span', { class: 'mv-tip-badge' }, badge),
          el('span', { class: 'num mv-tip-time' }, clock(active.t)),
          el('b', {}, active.title),
          el('button', { class: 'mv-pop-x', type: 'button', 'aria-label': 'Hide tip', onclick: () => { tipDismissedAt = active; tipToastEl.hidden = true; } }, '×')),
        el('p', {}, active.text));
    }
    tipToastEl.hidden = false;
  }

  const tipsBtn = el('button', { class: 'act ghost small mv-toggle', type: 'button', 'aria-pressed': String(view.replayTips), title: 'Show timestamped tips on successes & failures during playback' }, 'Tips');
  tipsBtn.classList.toggle('is-on', view.replayTips);
  const tipPrevBtn = el('button', { class: 'act ghost small mv-step', type: 'button', hidden: !view.replayTips, title: 'Jump to previous tip moment', onclick: () => { const prev = replayTipsList.findLast(ev => ev.t < now - 0.5); if (prev) { tipDismissedAt = null; seek(prev.t); } } }, '‹');
  const tipNextBtn = el('button', { class: 'act ghost small mv-step', type: 'button', hidden: !view.replayTips, title: 'Jump to next tip moment', onclick: () => { const nxt = replayTipsList.find(ev => ev.t > now + 0.5); if (nxt) { tipDismissedAt = null; seek(nxt.t); } } }, '›');
  tipsBtn.addEventListener('click', () => {
    view.replayTips = !view.replayTips; remember();
    tipsBtn.setAttribute('aria-pressed', String(view.replayTips));
    tipsBtn.classList.toggle('is-on', view.replayTips);
    tipPrevBtn.hidden = !view.replayTips || !replayTipsList.length;
    tipNextBtn.hidden = !view.replayTips || !replayTipsList.length;
    tipDismissedAt = null;
    renderMomentTicks();
    updateReplayTip(now);
  });
  tipPrevBtn.hidden = !view.replayTips || !replayTipsList.length;
  tipNextBtn.hidden = !view.replayTips || !replayTipsList.length;

  let bulletCam = false;
  const bulletBadge = el('span', { class: 'mv-bcam-state', hidden: true });
  const bulletBtn = el('button', { class: 'act ghost small mv-bcam', type: 'button', 'aria-pressed': 'false', title: 'Fast-forward between shots, slow down on shots & big hits' }, 'Bullet cam');
  bulletBtn.addEventListener('click', () => {
    bulletCam = !bulletCam;
    bulletBtn.setAttribute('aria-pressed', String(bulletCam));
    bulletBtn.classList.toggle('is-on', bulletCam);
    bulletBadge.hidden = !bulletCam;
    bulletBadge.textContent = '';
    if (bulletCam && !view.actionCam) { actionCamBtn.click(); }
  });
  const bulletSpeed = t => {
    const bigHit = shots.some(s => isBigShot(s) && t >= s.t - 0.15 && t <= s.end + 0.7) || hits.some(h => (h.amount >= highDmgCutoff || h.exact) && Math.abs(t - h.t) <= 0.6);
    if (bigHit) return [0.35, 'BIG HIT 0.35×', 'big'];
    const active = shots.some(s => t >= s.t - 0.1 && t <= s.end + 0.45) || hits.some(h => Math.abs(t - h.t) <= 0.35);
    if (active) return [0.65, 'Shot 0.65×', 'shot'];
    return [10, 'Fast 10×', 'fast'];
  };
  const play = el('button', { class: 'act main play', type: 'button', 'aria-pressed': 'false' }, 'Play');
  const stop = () => { cancelAnimationFrame(raf); raf = 0; play.textContent = 'Play'; play.setAttribute('aria-pressed', 'false'); bulletBadge.textContent = ''; };
  const tick = stamp => {
    const dt = Math.min(0.1, (stamp - lastFrame) / 1000); lastFrame = stamp;
    let spd = view.speed;
    if (bulletCam) {
      const [bs, label, cls] = bulletSpeed(now);
      spd = bs; bulletBadge.textContent = label; bulletBadge.className = `mv-bcam-state ${cls}`;
    }
    now = Math.min(end, now + dt * spd); render();
    if (now >= end) stop(); else raf = requestAnimationFrame(tick);
  };
  play.addEventListener('click', () => {
    if (raf) return stop(); if (now >= end) now = 0;
    if (view.skipOpening && now < 0.5 && opening) now = opening;
    play.textContent = 'Pause'; play.setAttribute('aria-pressed', 'true'); lastFrame = performance.now(); raf = requestAnimationFrame(tick);
  });
  slider.addEventListener('input', () => seek(+slider.value));
  // ---------- Fights on the timeline ----------
  const opening = openingEnds([...shots.map(s => s.t), ...r.hits.map(h => h.t), ...r.fights.map(f => f.start)]);
  const skipBtn = el('button', { class: 'act ghost small mv-skip', type: 'button', hidden: !opening, title: opening ? `Nothing happens before ${clock(opening)}. To always skip it, turn on "Skip the opening" under Layers.` : '', onclick: () => seek(opening) }, 'Skip opening');
  const lanes = fightLanes(r.fights.map(f => ({ ...f, end: Math.min(f.end, end) }))), lasts = f => f.end - f.start >= 60 ? clock(f.end - f.start) : `${Math.round(f.end - f.start)} s`, laneCount = Math.max(1, ...lanes.map(f => f.lane + 1));
  const ahead = f => f.killed > f.lost ? 'good' : f.lost > f.killed ? 'bad' : 'even';
  const fightWords = f => `${f.square ? `${f.square} · ` : ''}${clock(f.start)}–${clock(f.end)} (${lasts(f)}) · killed ${f.killed}, lost ${f.lost}`;
  const fightBar = el('div', { class: 'mv-fight-bar', style: `--lanes:${laneCount}`, hidden: !lanes.length }, lanes.map(f => el('button', { type: 'button', class: `mv-fight ${ahead(f)}`, style: `left:${(f.start / end * 100).toFixed(2)}%;width:${((f.end - f.start) / end * 100).toFixed(2)}%;--lane:${f.lane}`,
    title: `Fight ${f.n} · ${fightWords(f)}`, 'aria-label': `Go to fight ${f.n}, ${fightWords(f)}`, onclick: () => seek(Math.max(0, f.start - 2)) })));
  const fightLine = el('p', { class: 'mv-fight-line', hidden: !lanes.length }); let fightShown = null;
  const updateFights = t => {
    skipBtn.hidden = !opening || t >= opening - 1; if (!lanes.length) return;
    const on = lanes.filter(f => t >= f.start && t <= f.end), next = lanes.find(f => f.start > t), key = `${on.map(f => f.n)}|${on.length ? '' : next?.n}`; if (key === fightShown) return; fightShown = key;
    fightLine.textContent = on.length ? on.map(f => `Fight ${f.n} of ${lanes.length} · ${fightWords(f)}`).join('  |  ') : next ? `Next: fight ${next.n} of ${lanes.length} at ${clock(next.start)}, ${lasts(next)} long` : 'No more fights';
    fightLine.title = fightLine.textContent; fightLine.classList.toggle('is-on', on.length > 0); [...fightBar.children].forEach((b, i) => b.classList.toggle('is-on', on.includes(lanes[i])));
  };
  canvas.addEventListener('keydown', e => {
    if (e.key === ' ') { e.preventDefault(); play.click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seek(now + 5); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); seek(now - 5); }
    else if (e.key === 'Escape') closePopup();
    else if (e.key === '+' || e.key === '=') view.layer === 'iso' ? zoomIso(1.25) : zoomAt(1.3);
    else if (e.key === '-') view.layer === 'iso' ? zoomIso(1 / 1.25) : zoomAt(1 / 1.3);
    else if (e.key === '0') view.layer === 'iso' ? resetIso() : resetZoom();
  });
  let exporting = null;
  const cleanup = () => { stop(); dropGround(isoTerrain); clearTimeout(isoSettle); cancelAnimationFrame(acamRaf); document.removeEventListener('keydown', onDocKey); document.removeEventListener('click', onDocClick); document.removeEventListener('fullscreenchange', syncFsBtn); window.removeEventListener('mousemove', onWinMove); window.removeEventListener('mouseup', onWinUp); exporting?.cancel(); };
  if (navCtx?.own) navCtx.own(cleanup); else nav.cleanup = cleanup;

  const set = key => value => { view[key] = value; remember(); heatKey = null; if (key === 'layer') { if (value !== 'replay' && value !== 'iso' && now === 0) now = end; closePopup(); updateZoomUI(); redrawControls(); } render(); };
  const layers = [['replay', 'Tanks'], ['iso', '3D view'], ['damage', 'Damage'], ['contact', 'Where teams met'], ['fights', 'Fights'], ...(theirs || !me ? [] : [['history', 'Wins vs losses']])];
  const whose = [['all', 'Everyone'], ['me', YOU], ['ally', OURS], ['enemy', 'Enemies']];
  const help = el('p', { class: 'mv-help' }), controls = el('div', { class: 'mv-controls' }), keys = el('div', { class: 'mv-keys' });
  const swatch = (c, text, shape = 'dot') => el('span', { class: 'mv-key' }, el('i', { class: `mv-sw ${shape}`, style: `--c:${c}` }), text);
  const swatches = (list, text) => el('span', { class: 'mv-key' }, list.map(([c, shape]) => el('i', { class: `mv-sw ${shape ?? 'line'}`, style: `--c:${c}` })), text);
  // A contextual legend: always the three team colours, then only what is switched on, at most seven entries.
  const keyFor = () => {
    const team = [swatch(C.me, `${YOU} (white line)`), swatch(C.ally, OURS), swatch(C.enemy, 'Enemy')];
    if (view.layer === 'damage') return el('div', { class: 'legend mv-legend' }, ...team, swatch('#fff', 'Destroyed', 'x'), el('span', { class: 'mv-key dim' }, 'Bigger dot, bigger hit. A line runs to the shooter when known.'));
    if (view.layer === 'contact') return el('div', { class: 'legend mv-legend' }, el('span', { class: 'mv-key dim' }, 'Bright areas: tanks of both teams within 150 m of each other, counting only enemies the game showed you.'));
    if (view.layer === 'history') return el('div', { class: 'legend mv-legend' }, swatch(WON, 'Your tanks stood here more in wins'), swatch(LOST, 'More in losses'), swatch(C.ink, 'About the same in both', 'ring'), el('span', { class: 'mv-key dim' }, 'A ring shows what each teammate\'s spot is like right now. No ring: fewer than 3 games had a tank there.'));
    if (view.layer === 'fights') return el('div', { class: 'legend mv-legend' }, swatch(C.ally, 'Your team ahead'), swatch(C.enemy, 'Enemy ahead'), swatch(C.soft, 'Even'), el('span', { class: 'mv-key dim' }, 'Bigger circle, more damage.'));
    const extra = [];
    const iso = view.layer === 'iso';
    if (!iso && view.depth && elev) extra.push(el('span', { class: 'mv-key' }, `${Math.round(elev.z_min)} m`, el('i', { class: 'mv-ramp', style: `background:linear-gradient(90deg,${[0, .25, .5, .75, 1].map(depthCss).join(',')})` }), `${Math.round(elev.z_max)} m`));
    if (view.shots && shots.length) extra.push(swatches([['#f87171'], ['#fbbf24'], [C.soft]], 'Shell: hit, bounced, missed'));
    if (P.some(p => p.line?.spotted?.length)) extra.push(el('span', { class: 'mv-key', style: `color:${SPOT}` }, eyeIcon(), el('span', { style: 'color:var(--soft)' }, 'Seen by the enemy')));
    if (view.zones) extra.push(swatches(Object.values(ZONE).map(([c]) => [c, 'sq']), 'Heal, ammo, energy zones'));
    if (!iso && view.spotLines && spotting) extra.push(swatch(SPOT, 'Spotter line (dashed: guessed)', 'line'));
    if (!iso && view.aimLines) extra.push(swatch(C.ink, 'Gun aim', 'line'));
    if (!iso && view.spotting) extra.push(swatch(C.soft, 'Detection range', 'ring'));
    if (!iso && view.crits && critList.length) extra.push(swatch('#fb923c', 'Module broke'));
    return el('div', { class: 'legend mv-legend' }, ...team, ...extra.slice(0, 4));
  };

  // ---- The Layers popover: a button with aria-expanded; Esc or a click elsewhere closes it. Its contents are built when it opens. ----
  const layersBtn = el('button', { class: 'act ghost small mv-layers-btn', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'mv-layers-pop' }, 'Layers ▾');
  const layersPop = el('div', { class: 'mv-layers-pop', id: 'mv-layers-pop', role: 'group', 'aria-label': 'What the map shows', hidden: true });
  const layersWrap = el('div', { class: 'mv-layers' }, layersBtn, layersPop);
  const opt = (key, text, help, onTurn) => el('label', { class: 'mv-opt' }, el('input', { type: 'checkbox', checked: view[key], onchange: e => { view[key] = e.target.checked; remember(); heatKey = null; onTurn?.(); render(); keys.replaceChildren(keyFor()); } }), el('span', {}, el('b', {}, text), el('small', {}, help)));
  const labelPick = () => el('div', { class: 'mv-opt-row' }, el('span', { class: 'mv-opt-lbl' }, 'Labels'), segmented('Labels', [['tank', 'Tank'], ['player', 'Name'], ['none', 'None']], view.labels, v => { set('labels')(v); fillLayers(); }, { small: true }));
  const skipOpt = () => opening ? opt('skipOpening', 'Skip the opening', `Play starts at ${clock(opening)}, just before the first shot`) : null;
  const fillLayers = () => {
    const l = view.layer, kids = [];
    if (l === 'replay') kids.push(opt('shots', 'Shots and hits', 'Shell paths: red hit, amber bounced, grey missed'), opt('abilities', 'Abilities', 'Bubbles, smoke, bushes, mines, missiles, and each tank\'s ability'),
      critList.length ? opt('crits', 'Knocked-out modules', 'An icon on a tank whose tracks, gun, engine or ability is out, until it is repaired') : null, opt('zones', 'Zones', 'Heal, ammo and energy zones: being taken, or how long until they are back'),
      elev?.points?.length ? opt('depth', 'Depth map', 'Ground height from where tanks drove: blue low, amber high') : null,
      P.some(p => p.ori?.length) ? opt('aimLines', 'Aim lines', 'Where each turret points; solid when locked on an enemy') : null,
      spotting ? opt('spotLines', 'Spotter lines', 'From whoever spotted a tank (estimated)') : null, opt('spotting', 'Detection range', 'How far each tank can be noticed; dashed ring: vision'), opt('marks', 'Track marks', 'Where tanks drove in the last 14 seconds'), opt('trueSize', 'Tanks at true size', 'Zoomed out, tanks are drawn larger so you can see them; this turns that off'), skipOpt(), labelPick());
    else if (l === 'iso') kids.push(opt('shots', 'Shots', 'Bright tracers, hit flashes and bounce sparks'), opt('crits', 'Knocked-out modules', 'An icon on a tank whose tracks, gun, engine or ability is out, until it is repaired'), opt('abilities', 'Abilities', 'Bubble domes, smoke, mines, missiles, and each tank\'s ability'),
      opt('zones', 'Zones', 'Heal, ammo and energy zones: being taken, or how long until they are back'), opt('relief', 'Rocks and buildings', 'Found from the map picture; how tall they are is a guess'), opt('marks', 'Track marks', 'Where tanks drove in the last 14 seconds'), opt('trueSize', 'Tanks at true size', 'Zoomed out, tanks are drawn larger so you can see them; this turns that off'),
      el('label', { class: 'mv-opt mv-opt-range' }, el('span', {}, el('b', {}, 'Height exaggeration'), el('small', {}, 'Raise the hills to read valleys and ridges')),
        el('input', { type: 'range', min: 1, max: 4.5, step: 0.25, value: isoCam.zScale, 'aria-label': 'Height exaggeration', class: 'mv-height', oninput: e => { isoCam.zScale = +e.target.value; busyIso(200); render(); } })),
      skipOpt(), labelPick());
    else if (l === 'damage') kids.push(el('div', { class: 'mv-opt-row' }, el('span', { class: 'mv-opt-lbl' }, 'Whose damage'), segmented('Whose damage', whose, view.who, v => { set('who')(v); fillLayers(); }, { small: true })), opt('shots', 'Lines to the shooter', 'Solid lines are killing blows the replay names exactly'));
    layersPop.replaceChildren(...kids.filter(Boolean));
  };
  const setLayers = open => {
    layersBtn.setAttribute('aria-expanded', String(open)); layersPop.hidden = !open;
    if (open) { fillLayers(); layersPop.querySelector('input, button')?.focus(); } else layersPop.replaceChildren();
  };
  layersBtn.addEventListener('click', () => setLayers(layersPop.hidden));
  const onDocKey = e => { if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName ?? '') && canvas.offsetParent) { const name = view.follow ? null : view.focus ?? me?.name; if (view.follow || name) setFollow(name); return; } if (e.key === 'Escape' && !layersPop.hidden) { setLayers(false); layersBtn.focus(); } };
  const onDocClick = e => { if (!layersPop.hidden && !layersWrap.contains(e.target)) setLayers(false); };
  document.addEventListener('keydown', onDocKey); document.addEventListener('click', onDocClick);

  const hasLayers = () => ['replay', 'iso', 'damage'].includes(view.layer);
  const redrawControls = () => {
    const had = layerSeg.contains(document.activeElement);
    layerSeg.replaceChildren(segmented('Show', layers, view.layer, set('layer'), { small: true }));
    if (had) layerSeg.querySelector('[aria-checked=true]')?.focus();
    setLayers(false); layersWrap.hidden = !hasLayers();
    keys.replaceChildren(keyFor());
    help.textContent = view.layer === 'iso' ? 'Drag to turn the view, Shift+drag to move it, scroll to zoom, double-click to reset. Double-click a tank to follow it (F lets go).' : ['damage', 'contact', 'fights'].includes(view.layer) ? 'Scroll to zoom, drag to pan. Click a dot or circle for details.' : 'Scroll to zoom, drag to pan, double-click to reset. Click a tank, shot or ability for details; double-click a tank to follow it (F lets go).';
  };
  const speedBox = el('span', { class: 'mv-speed' });
  const speedPick = v => { view.speed = v; remember(); speedBox.replaceChildren(segmented('Playback speed', [1, 2, 4, 8, 16].map(s => [s, `${s}×`]), view.speed, speedPick, { small: true })); };
  speedPick(view.speed);
  const layerSeg = el('span', { class: 'mv-layerseg' });
  const drawBar = () => controls.replaceChildren(
    layerSeg,
    el('span', { class: 'mv-grow' }),
    el('span', { class: 'mv-ctl-group' }, bulletBadge, bulletBtn, actionCamBtn, tipsBtn, tipPrevBtn, tipNextBtn),
    el('span', { class: 'mv-ctl-group' }, layersWrap, zoomBox, exportBox));

  // ---------- Side bars: every tank's health now and when it took damage, and from whom ----------
  const eyeIcon = () => svg('svg', { viewBox: '0 0 24 24', class: 'mv-eye-ico', 'aria-hidden': 'true' }, svg('path', { d: 'M1.5 12S5.5 4.5 12 4.5 22.5 12 22.5 12 18.5 19.5 12 19.5 1.5 12 1.5 12z' }), svg('circle', { cx: 12, cy: 12, r: 3.6 }));
  const rowsFor = list => list.map(p => {
    // Energy gets its own bar, cut into one piece per cast; the pieces you can pay for light up.
    const enBar = el('i'), enPct = el('small', { class: 'num mv-enpct' }), cost = p.en?.max && p.en.cost ? p.en.cost / p.en.max : 0;
    const enBox = el('div', { class: 'mv-en' }, enBar, cost ? el('b', { class: 'mv-en-marks' }) : null), enRow = p.en?.max ? el('div', { class: 'mv-enrow', title: `Ability energy${cost ? `: each piece is one cast, room for ${castsHeld(1, p.en.max, p.en.cost).most}` : ''}` }, enBox, enPct) : null;
    const abil = el('span', { class: 'mv-abil', hidden: true }), idle = el('span', { class: 'mv-idle' }), mods = el('span', { class: 'mv-mods' });
    const bar = el('i'), hpText = el('small', { class: 'num' }), cursor = el('b', { class: 'mv-cursor' }), strip = el('canvas', { class: 'mv-strip', 'aria-hidden': 'true' });
    const eyeBadge = el('span', { class: 'mv-eye', hidden: true, title: 'Spotted by the other team right now' }, eyeIcon());
    const name = el('span', { class: 'mv-name' }); name.textContent = p.me ? YOU : p.name;
    const row = el('div', { class: `mv-row ${p.side}`, tabindex: 0, role: 'button', title: `${p.name} · ${p.tank}`,
      onclick: () => { if (view.follow) return setFollow(view.follow === p.name ? null : p.name); view.focus = view.focus === p.name ? null : p.name; heatKey = null; sideKey = -1; render(); },
      ondblclick: () => setFollow(p.name), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
    el('div', { class: 'mv-who' }, el('button', { class: 'mv-hide', type: 'button', title: 'Hide or show this player on the map', 'aria-label': `Hide ${p.name}`, onclick: e => { e.stopPropagation(); if (view.hidden.has(p.name)) view.hidden.delete(p.name); else view.hidden.add(p.name); row.classList.toggle('hidden', view.hidden.has(p.name)); showAllBtn.hidden = !view.hidden.size; heatKey = null; render(); } }, '◉'), el('i', { class: 'mv-sw dot', style: `--c:${color(p)}` }), name, el('small', {}, p.tank), eyeBadge, hpText), el('div', { class: 'mv-status' }, abil, idle, mods),
    el('div', { class: 'mv-bars' }, el('div', { class: 'mv-hp' }, bar), enRow ?? el('div', { class: 'mv-enrow none' })), el('div', { class: 'mv-track' }, strip, cursor));
    strip.addEventListener('mousemove', e => {
      const box = strip.getBoundingClientRect(), t = (e.clientX - box.left) / box.width * end;
      const near = hits.filter(h => h.victim === p.name && Math.abs(h.t - t) < end / 80);
      const cast = castTimes(p).filter(c => Math.abs(c - t) < end / 80), broke = critList.filter(c => c.p === p && Math.abs(c.t - t) < end / 80);
      if (cast.length || broke.length) return showTip(e, [`${p.me ? YOU : p.name} around ${clock(t)}`, ...cast.map(c => { const w = windowAt(p.wins, c + .3, null, .5); return `${clock(c)}: ${w ? ABILITY_FX[w.kind].label : p.ability ?? 'ability'} used${w && w.t1 - w.t0 > 3 ? ` for ${w.exact ? '' : 'about '}${Math.round(w.t1 - w.t0)} s` : ''}`; }), ...broke.map(c => `${clock(c.t)}: ${CRIT[c.kind]} knocked out`), ...near.map(h => `${clock(h.t)}: −${num(h.amount)}`)]);
      if (!near.length) return hideTip();
      showTip(e, [`${p.me ? YOU : p.name} took ${num(near.reduce((a, h) => a + h.amount, 0))} around ${clock(t)}`, ...near.map(h => `${clock(h.t)}: −${num(h.amount)} ${h.src ? `${byWord(h)} ${h.src === me?.name ? 'you' : `${h.src} (${PB.get(h.src)?.tank ?? '?'})`}` : 'source not seen'}`)]);
    });
    strip.addEventListener('mouseleave', hideTip);
    strip.addEventListener('click', e => { e.stopPropagation(); const box = strip.getBoundingClientRect(); seek((e.clientX - box.left) / box.width * end); });
    return { p, row, bar, enBar, enBox, enRow, enPct, cost, abil, idle, mods, modKey: '', hpText, cursor, strip, eye: eyeBadge };
  });
  const sideRows = [...rowsFor(P.filter(p => p.side !== 'enemy')), ...rowsFor(P.filter(p => p.side === 'enemy'))];
  const feed = el('ol', { class: 'mv-feed' });
  const topHit = Math.max(1, ...hits.map(x => x.amount));
  const hitsByVictim = new Map();
  for (const hh of hits) {
    if (!hitsByVictim.has(hh.victim)) hitsByVictim.set(hh.victim, []);
    hitsByVictim.get(hh.victim).push(hh);
  }
  const drawStrips = () => {
    for (const s of sideRows) {
      const w = s.strip.clientWidth, h = s.strip.clientHeight, ratio = devicePixelRatio || 1; if (!w || !end) continue;
      s.strip.width = w * ratio; s.strip.height = h * ratio; const g = s.strip.getContext('2d'); g.scale(ratio, ratio);
      g.fillStyle = 'rgba(127,127,127,.12)'; g.fillRect(0, 0, w, h);
      if (s.p.died != null) { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(s.p.died / end * w, 0, w, h); }
      // Top lane: abilities, as long as they lasted, with a tick at the cast. Bottom edge: a module out.
      const X = t => t / end * w, lane = 6;
      for (const q of s.p.wins ?? []) { g.fillStyle = ABILITY_FX[q.kind].color; g.globalAlpha = .55; g.fillRect(X(q.t0), 0, Math.max(3, X(q.t1) - X(q.t0)), lane); g.globalAlpha = 1; }
      for (const at of castTimes(s.p)) { const x = X(at), c = ABILITY_FX[windowAt(s.p.wins, at + .3, null, .5)?.kind]?.color ?? ENERGY; g.fillStyle = '#0b1114'; g.fillRect(x - 2, 0, 4, lane + 3); g.fillStyle = c; g.fillRect(x - 1, 0, 2, lane + 3); g.beginPath(); g.arc(x, lane / 2, 3, 0, 7); g.fill(); }
      for (const [kind, list] of Object.entries(s.p.out ?? {})) for (const [a, b] of list) { g.fillStyle = MODULES[kind]?.color ?? '#fb923c'; g.fillRect(X(a), h - 2.5, Math.max(2, X(b) - X(a)), 2.5); }
      for (const hh of hitsByVictim.get(s.p.name) ?? []) {
        const src = hh.src && PB.get(hh.src); g.fillStyle = src ? color(src) : C.soft;
        const room = h - lane - 4, bh = Math.max(3, room * Math.sqrt(hh.amount / topHit)); g.fillRect(X(hh.t) - 1, h - 3 - bh, 2.5, bh);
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
  spotStrip.addEventListener('click', e => jump(stripTime(e)));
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
      s.cursor.style.left = `${end ? t / end * 100 : 0}%`;
      const e = dead ? null : energyAt(s.p, t), held = castsHeld(e, s.p.en?.max, costAt(s.p, t));
      if (s.enBar && s.enRow) { s.enBar.style.width = `${(e ?? 0) * 100}%`; s.enBox.style.setProperty('--paid', held && e ? `${(100 * Math.min(1, held.paid / e)).toFixed(1)}%` : '0%'); if (held) s.enBox.style.setProperty('--step', `${(100 * held.step).toFixed(2)}%`); s.enRow.classList.toggle('ready', !!held?.now); s.enPct.textContent = e == null ? '' : `${Math.round(e * 100)}%`; }
      const ab = dead ? null : abilityNow(s.p, t); s.abil.hidden = !ab; if (ab) { s.abil.textContent = ab.text; s.abil.title = ab.title; s.abil.style.setProperty('--c', ab.color); } s.row.classList.toggle('casting', !!ab); s.row.style.setProperty('--ab', ab?.color ?? 'transparent');
      // With nothing running, say whether the ability could be used right now.
      const ready = !!held?.now, name = s.p.ability ?? 'Ability'; s.idle.hidden = !!ab || dead; s.idle.textContent = !held ? name : ready ? `${name} ready${held.now > 1 ? ` ×${held.now}` : ''}` : `${name} at ${Math.floor(100 * e / held.step)}%`; s.idle.classList.toggle('ready', ready);
      const broken = dead ? [] : outAt(s.p.out, t), mk = broken.map(q => `${q.kind}${Math.ceil(q.t1 - t)}`).join();
      if (mk !== s.modKey) { s.modKey = mk; s.mods.replaceChildren(...broken.map(q => { const el2 = el('span', { class: 'mv-mod', title: `${MODULES[q.kind].label} knocked out: ${MODULES[q.kind].text}${q.est ? ' (repair time estimated)' : ''}` }, moduleIcon(q.kind), `${MODULES[q.kind].word} ${q.est ? '~' : ''}${Math.ceil(q.t1 - t)}s`); el2.style.setProperty('--c', MODULES[q.kind].color); return el2; })); }
      const seen = !dead && !!inWindow(s.p.line?.spotted, t); s.eye.hidden = !seen; s.row.classList.toggle('spotted', seen);
      s.row.title = `${s.p.name} · ${s.p.tank}${dead ? ' · destroyed' : ''}${dead ? '' : (spotText(s.p, t) ?? (seen ? ' · spotted by the other team' : '')).replace(/^(?=\S)/, ' · ')}`;
    }
    if (capText) for (const [i, line] of [capture.ours, capture.theirs].entries()) { const n = captureAt(line, t), text = n >= 100 ? 'base captured' : `base ${n}%`; if (capText[i].textContent !== text) { capText[i].textContent = text; capText[i].classList.toggle('on', n > 0); } }
    spotCursor.style.left = `${end ? t / end * 100 : 0}%`;
    const recent = [];
    for (const h of hits) if (h.t <= t && t - h.t <= 12) recent.push([h.t, `${h.victim === me?.name ? YOU : h.victim} −${num(h.amount)}`, h.src ? `${h.how === 'missile' ? byWord(h) : byWord(h).replace('traced ', '').replace(' from', '')} ${h.src === me?.name ? 'you' : PB.get(h.src)?.tank ?? '?'}${h.unseen ? ', out of sight' : ''}` : 'unseen', PB.get(h.victim)]);
    for (const a of abilities) if (a.t <= t && t - a.t <= 12 && a.kind !== 'bush') recent.push([a.t, `${KIND[a.kind]}`, a.owner ? `${a.likely ? 'likely ' : ''}${a.owner.me ? 'you' : a.owner.tank}` : '', a.owner]);
    for (const d of m.deaths) if (d.t <= t && t - d.t <= 12) recent.push([d.t, `${d.victim === me?.name ? YOU : PB.get(d.victim)?.tank ?? d.victim} destroyed`, d.killer ? `by ${d.killer === me?.name ? 'you' : PB.get(d.killer)?.tank ?? '?'}` : '', PB.get(d.victim)]);
    if (view.crits) for (const c of critList) if (c.t <= t && t - c.t <= 12) recent.push([c.t, `${CRIT[c.kind]} knocked out`, c.p.me ? 'you' : c.p.tank, c.p]);
    recent.sort((a, b) => b[0] - a[0]);
    feed.replaceChildren(...recent.slice(0, 7).map(([at, what, why, who]) => { const li = el('li', {}, el('span', { class: 'num' }, clock(at)), el('i', { class: 'mv-sw dot', style: `--c:${who ? color(who) : C.soft}` })); const b = el('b'); b.textContent = what; li.append(b, el('small', {}, why)); return li; }),
      ...(recent.length ? [] : [el('li', { class: 'none' }, 'Nothing in the last 12 s')]));
  }
  const capText = capture && [el('span', { class: 'mv-cap', title: `${OURS} on the enemy base. 100% ends the match` }), el('span', { class: 'mv-cap', title: 'The enemy team on your base. 100% ends the match' })];
  const sidebar = el('aside', { class: 'mv-side', 'aria-label': 'Tanks: health and damage taken' },
    el('div', { class: 'mv-teams' },
      el('div', { class: 'mv-team' }, el('div', { class: 'eyebrow' }, OURS, capText?.[0]), sideRows.filter(s => s.p.side !== 'enemy').map(s => s.row)),
      el('div', { class: 'mv-team' }, el('div', { class: 'eyebrow' }, 'Enemy team', capText?.[1]), sideRows.filter(s => s.p.side === 'enemy').map(s => s.row))),
    el('div', { class: 'mv-feedbox' }, el('div', { class: 'eyebrow' }, 'Last 12 seconds'), feed));

  // ---------- Export a clip: WebM through WebCodecs (webm.js), or a small GIF ----------
  const clipTools = { end, map: m.map, fights: r.fights, getNow: () => now, seek: t => seek(t), getFollow: () => view.follow, players: P.filter(p => p.track.length).sort((a, b) => !!b.me - !!a.me || (a.side === 'enemy') - (b.side === 'enemy')).map(p => [p.name, `${p.me ? YOU : p.name} (${p.tank}${p.side === 'enemy' ? ', enemy' : ''})`]), start: job => { exporting = job; }, done: () => { exporting = null; },
    // camera: 'full' (the whole map), 'now' (what's on screen), or { follow: a player's name }.
    frame: async (w, h, ratio, camera, { action = false, tips = false, gif = false, film = false, labels = view.labels, near = 0, from = 0, to = end, fps = 30 } = {}) => {
      await image?.finer;
      const base = makeView(w, h, ratio), lockedLayer = view.layer, iso = lockedLayer === 'iso', name = camera.follow ?? (camera === 'now' ? view.follow : null);
      const zoomed = camera === 'now' || name, iso0 = zoomed ? { ...isoCam } : { ...ISO_DEFAULT, zScale: isoCam.zScale }, share = V ? base.k / V.k : 1;
      if (iso) { ensureIso(); await Promise.all([isoReady, landReady]); }
      else if (film && ensureIso()) {   // the shadows of buildings and rocks, on the flat map too
        await landReady; const g = base.base.getContext('2d'), c = el('canvas'), side = c.width = c.height = 2048, [x0, y0] = base.at(isoTerrain.x0, isoTerrain.y0), [x1, y1] = base.at(isoTerrain.x0 + isoTerrain.size, isoTerrain.y0 + isoTerrain.size);
        if (isoTerrain.relief) { paintShadows(c.getContext('2d'), side, isoTerrain, 2); base.shade = [c, x0, y0, x1 - x0, y1 - y0]; g.save(); g.setTransform(g.canvas.width / w, 0, 0, g.canvas.height / h, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(c, x0, y0, x1 - x0, y1 - y0); g.restore(); }
      }
      if (iso && V && zoomed) { const part = Math.min(w, h) / Math.min(V.w, V.h); iso0.panX *= part; iso0.panY *= part; }
      const fit = name && near === 'fight'; if (name) iso0.zoom = +near || followZoom(iso0.zoom);
      const still = !zoomed || cam.z <= 1.001 ? base : camView(base, { z: cam.z, ox: cam.ox * share, oy: cam.oy * share }), z = +near || followZoom(cam.z);
      // The whole fight: the followed tank, every enemy within 200 m of it and allies within 60 m, with room round the edge.
      let fightCam = null;
      if (fit && (!iso || isoTerrain)) {
        const flat = iso ? placeOn(isoTerrain, { ...iso0, zoom: 1, panX: 0, panY: 0 }, w, h) : (x, y) => base.at(x, y), step = .5, hero = PB.get(name), boxes = [];
        for (let u = from; u <= to + step; u += step) {
          const c = followPoint(name, u), near = P.filter(q => q !== hero && (q.died == null || u < q.died + 1.5)).map(q => [q, where(q, u)]).filter(([q, a]) => a && c && Math.hypot(a.x - c.x, a.y - c.y) < (q.side === hero.side ? 6000 : 20000)).map(([, a]) => a);
          const pts = (c ? [c, ...near] : [{ x: 0, y: 0 }]).map(a => flat(a.x, a.y)), xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
          boxes.push({ x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
        }
        const move = groupCamera(boxes, { width: w * .74, height: h * .62, step }), [ax, ay] = flat(0, 0), [bx, by] = iso ? placeOn(isoTerrain, { ...iso0, zoom: 2, panX: 0, panY: 0 }, w, h)(0, 0) : [2 * ax - w / 2, 2 * ay - h / 2], O = [2 * ax - bx, 2 * ay - by];
        fightCam = t => { const q = move((t - from) / step); return { zoom: q.zoom, panX: w / 2 - O[0] - q.zoom * (q.x - O[0]), panY: h * .53 - O[1] - q.zoom * (q.y - O[1]) }; };
      }
      // What the camera shows at time t: the same picture throughout, or one that keeps a tank in the middle.
      const viewAt = t => {
        if (fightCam) { const q = fightCam(t); return iso ? { ...base, isoCam: { ...iso0, ...q } } : camView(base, { z: q.zoom, ox: q.panX, oy: q.panY }); }
        const at = name && followPoint(name, t);
        if (!iso) return at ? camView(base, centred(base, z, at)) : still;
        return { ...base, isoCam: at && isoTerrain ? { ...iso0, ...panTo(isoTerrain, iso0, w, h, at.x, at.y, isoTerrain.sampleZ(at.x, at.y, levelOf(name, t))) } : iso0 };
      };
      const off = el('canvas', { width: Math.round(w * ratio), height: Math.round(h * ratio) });
      // Shells from tanks outside the picture are left out of a clip, except those the followed tank fired or was hit by.
      const inView = (x, y, t) => { const v = viewAt(clamp(t, from, to)), [px, py] = (iso && isoTerrain ? placeOn(isoTerrain, v.isoCam, w, h) : v.at)(x, y); return px > -8 && px < w + 8 && py > -8 && py < h + 8; };
      const kept = clipShots(shots.filter(s => s.end + TRACER.linger >= from && s.t <= to), name, inView), seen = (p, t) => { const at = pos(p, t); return !!at && inView(at.x, at.y, t); };
      // What is heard: the shells the clip shows, everything that blows up and the fires. Louder in the picture and for the tank it follows, and from its side.
      const soundOf = (kind, t, x, y, loud, mine) => { const v = viewAt(clamp(t, from, to)), [px, py] = (iso && isoTerrain ? placeOn(isoTerrain, v.isoCam, w, h) : v.at)(x, y), off = Math.max(0, -px / w, px / w - 1, -py / h, py / h - 1); return { t, kind, gain: loud * (mine ? 1 : .6) / (1 + off * 5), pan: clamp((px / w - .5) * 1.3, -.8, .8) }; };
      // How big a gun sounds, 0 to 1: the damage of its shell, from Ikarus (85) to Arbalest (400). The replay's own figure first, then GameData's.
      const heft = (p, ammo = null) => clamp(((p?.bld?.ShellDamage?.[0] ?? p?.stats?.ShellDamage ?? 240) * (catalog?.ammo?.[ammo]?.modifiers?.damage ?? 1) - 85) / 315, 0, 1);
      const heard = (kind, who, x, y, t, loud, weight = .5) => (!!name && who === name) || inView(x, y, t) ? [{ ...soundOf(kind, t, x, y, loud, !!name && who === name), weight, src: who ?? null }] : [];
      const byTank = (kind, p, t, loud, weight) => { const at = p && pos(p, t); return at ? heard(kind, p.name, at.x, at.y, t, loud, weight) : []; };
      // Guns the replay heard fire but whose shell it never followed (about 4 in 10). The cue comes about 0.1 s after the shell is first seen, at most 0.65 s.
      const lostFires = () => {
        const used = new Set(), all = [...shots, ...muzzles], out = [], cues = (tel.cues?.fires ?? []).filter(q => q[1]), left = [];
        const take = (t, fits) => { const s = all.filter(q => !used.has(q) && q.t - t > -.65 && q.t - t < .25 && fits(q)).sort((a, b) => Math.abs(a.t - t + .1) - Math.abs(b.t - t + .1))[0]; if (s) used.add(s); return s; };
        for (const [t, who] of cues) if (!take(t, s => s.by === who)) left.push([t, who]);
        for (const [t, who] of left) {
          const p = PB.get(who), at = p && pos(p, t); if (!at) continue;
          const behind = s => { if (s.by || s.x1 == null) return false; const dx = s.x0 - s.x1, dy = s.y0 - s.y1, l = Math.hypot(dx, dy) || 1, vx = at.x - s.x0, vy = at.y - s.y0, along = (vx * dx + vy * dy) / l; return along > -500 && along < 40000 && Math.abs(vx * dy - vy * dx) / l < Math.max(800, .04 * along); };
          if (!take(t, behind)) out.push({ t: t - .1, p });
        }
        // Shells of one burst can arrive in one message with one time: put them a reload within the clip apart.
        const next = new Map(); for (let i = out.length - 1; i >= 0; i--) { const q = out[i], after = next.get(q.p), gap = q.p.bld?.IntraClipReloadTime?.[0] ?? q.p.stats?.IntraClipReloadTime ?? 0; if (after != null && after - q.t < .05 && gap > 0 && gap < .5) q.t = after - gap; next.set(q.p, q.t); }
        return out;
      };
      const mineHits = (m.ability_impact?.mines ?? []).flatMap(e => e.events ?? []);   // estimated from the damage and the path driven
      // Damage no sound explains yet: rams, and shells the replay never followed. Left out: what a shell or a missile already plays, burning, and losses only the running totals show (up to 1.8 s late).
      const lostHits = () => {
        const claimed = new Set(shots.map(s => s.hit).filter(Boolean)), spare = new Set(shots.filter(s => s.outcome === 'hit' && !s.hit)), out = [];
        for (const h of hits) {
          if (h.shot || claimed.has(h) || h.unseen || mineHits.some(q => q.target === h.victim && Math.abs(q.t - h.t) <= .15)) continue;
          const v = PB.get(h.victim), at = v && (pos(v, h.t) ?? (h.x != null ? h : null)); if (!at) continue;
          if (h.how === 'ram') { out.push({ kind: 'ram', h, at }); continue; }
          const s = [...spare].find(q => q.targetTank === h.victim && Math.abs(q.end - h.t) <= .6); if (s) { spare.delete(s); continue; }
          if (blasts.some(b => b.kind === 'glom' && Math.abs(b.t - h.t) <= .6 && Math.hypot(b.x - at.x, b.y - at.y) < 2500)) continue;
          if (h.amount <= 40 && critList.some(c => c.kind === 'fire' && c.p === v && h.t - c.t > -.3 && h.t - c.t < 15)) continue;
          out.push({ kind: 'hit', h, at });
        }
        return out;
      };
      const PLACED = { bubble: ['bubble', .6], smoke: ['smoke', .6], ramp: ['ramp', .6], wall: ['wall', .6], spot_pulse: ['pulse', .5] };
      const CUES = { 'Blink': ['blink', .6], 'Bush': ['smoke', .3], 'BurnDrone.Launch': ['mortar', .6], 'SiegeMode.Windup': ['siege', .6], 'SiegeMode.Cancel': ['siege', .35], 'Drone.Launch': ['jet', .35], 'Drone.Arrival': ['pulse', .35], 'HealingShot.Load': ['heal', .5], 'Minefield.Cast': ['stick', .5], 'Ram': ['jet', .6],
        'Stealth.Windup': ['cloak', .6], 'Stealth.End': ['cloak', .35], 'Teleport.Cast': ['cloak', .4], 'Teleport.Depart': ['blink', .6], 'Teleport.Redirect.Cast': ['blink', .4], 'TurretRaise.Windup': ['raise', .6], 'TurretRaise.Lower': ['raise', .4], 'TurtleShell.Active': ['shell', .6], 'Sonar.Cast': ['pulse', .6], 'VTOL.Windup': ['raise', .4], 'VTOL.Thrust': ['jet', .7] };
      const sounds = () => [
        ...[...kept].flatMap((s, i) => { const mine = !!name && (s.shooter?.name === name || s.targetTank === name), weight = heft(s.shooter, s.ammo), src = s.by ?? `unseen ${i}`, end = s.ammo === 'Heal' && s.outcome === 'miss' ? 'heal' : { hit: 'hit', deflect: 'bounce' }[s.outcome] ?? 'miss';
          return [{ ...soundOf('shot', s.t, s.x0, s.y0, .55, mine), weight, src }, { ...soundOf(end, s.end, s.x1, s.y1, end === 'hit' ? .8 : end === 'miss' ? .35 : .6, mine), weight, src }]; }),
        ...muzzles.flatMap(s => heard('shot', s.by, s.x0, s.y0, s.t, .55, heft(s.shooter, s.ammo))),
        ...blasts.map(b => soundOf(b.kind, b.t, b.x, b.y, 1, true)), ...burns.map(b => soundOf('fire', b.t, b.x, b.y, .5, false)),
        ...lostFires().flatMap(q => byTank('shot', q.p, q.t, .55, heft(q.p))),
        ...lostHits().flatMap(({ kind, h, at }) => heard(kind, name && h.src === name ? name : h.victim, at.x, at.y, h.t, .8, kind === 'ram' ? .9 : heft(PB.get(h.src)))),
        ...mineHits.flatMap(q => byTank('mine', PB.get(q.target), q.t, .8)),
        ...missiles.flatMap(q => heard('missile', q.owner, q.x0, q.y0, q.t, .8)),
        ...gloms.flatMap(q => { const at = (q.on && PB.get(q.on) && pos(PB.get(q.on), q.t)) || q; return heard('stick', name && q.on === name ? name : q.owner, at.x, at.y, q.t, .8); }),
        ...abilities.filter(a => PLACED[a.kind] && a.x != null).flatMap(a => heard(PLACED[a.kind][0], a.owner?.name, a.x, a.y, a.t, PLACED[a.kind][1])),
        ...abilities.filter(a => a.kind === 'bush' && a.end != null).flatMap(a => heard('burn', a.owner?.name, a.x, a.y, a.end, .4)),
        ...[...cueEvents].flatMap(([who, list]) => list.filter(([, tag]) => CUES[tag]).flatMap(([t, tag]) => byTank(CUES[tag][0], PB.get(who), t, CUES[tag][1]))),
        ...P.filter(p => p.code === 'Seeker').flatMap(p => castsOf(p).flatMap(t => byTank('missile', p, t, .4, .2))),   // the snitch has no cue of its own, only the cast
        ...critList.filter(c => c.kind === 'fire').flatMap(c => byTank('burn', c.p, c.t, .6)),
        ...zoneUses.flatMap(u => heard(u.kind === 'heal' ? 'heal' : 'capture', null, u.x, u.y, u.t, .5)),
      ].filter(e => e.t >= from && e.t <= to && e.gain > .03);
      const only = { shot: s => kept.has(s), from: (src, victim, t) => src.name === name || victim === name || seen(src, t) };
      const shown = clipBursts(bursts, name, (who, t) => seen(PB.get(who), t)), clip = { shot: null, age: 0, frames: 0, left: false, model: null, info: null, bursts: shown }, nextShot = shotQueue(shown, burstPrio), g = off.getContext('2d', { willReadFrequently: !!gif, alpha: false }), extras = lockedLayer === 'replay' || lockedLayer === 'iso';
      return { off, sounds,
        // The armor model of a new shot has to be loaded before its first frame can be drawn.
        prepare: async t => {
          if (!action || !extras) return;
          const got = nextShot(t, clip.frames++ / fps), s = got?.shot ?? null; clip.age = got?.age ?? 0; if (s === clip.shot) return;
          clip.shot = s; clip.model = null; if (!s) return;
          // On whichever side has fewer tanks in the way while it's up.
          const crowd = [0, 0]; for (const u of [t, t + 2, t + 4]) { const v = viewAt(Math.min(u, to)), put = iso && isoTerrain ? placeOn(isoTerrain, v.isoCam, w, h) : v.at; for (const q of P) { const a = (q.died == null || u < q.died) && where(q, u); if (!a) continue; const [x, y] = put(a.x, a.y); if (y > 0 && y < h * .45) { if (x > 0 && x < w * .36) crowd[0]++; else if (x > w * .64 && x < w) crowd[1]++; } } }
          clip.left = crowd[0] < crowd[1];
          clip.model = burstModel(s, { width: 302, height: 213, tracer: clipTracer(clip) }); clip.info = await clip.model.ready;
        },
        draw: t => {
          const v = viewAt(t), shown = view.labels, you = view.you;
          view.labels = labels; view.you = me?.name ?? YOU;   // for this drawing only: the clip's own choice, and your name, as other people will watch it
          try { drawFrame(g, v, t, { stamp: true, layer: lockedLayer, only, film, note: name && !where(PB.get(name), t) ? `${PB.get(name).tank} is out of sight` : '' }); } finally { view.labels = shown; view.you = you; } g.setTransform(ratio, 0, 0, ratio, 0, 0);
          if (action && extras && clip.shot) clipActionCam(g, v, t, clip, labels);
          if (tips && extras) clipTip(g, v, tipAt(t));
        } };
    },
    can: () => view.layer === 'replay' || view.layer === 'iso', now: () => ({ bullet: bulletCam, action: view.actionCam, tips: view.replayTips }), labels: () => view.labels, pace: t => bulletSpeed(t)[0],
    scene: camera => (camera === 'full' ? view.layer : [view.layer, ...(view.layer === 'iso' ? [isoCam.zoom, isoCam.yaw, isoCam.tilt] : [cam.z]), ...(camera !== 'now' ? [] : view.layer === 'iso' ? [isoCam.panX, isoCam.panY] : [cam.ox, cam.oy])].map(n => (+n ? n.toFixed(1) : n)).join()) }, { button: exportBox, panel: exportSide } = exportPanel(clipTools);
  // The Action Cam and the tips as they look on the page, painted into a clip's frame.
  function panelBox(g, x, y, w, h, edge) { g.globalAlpha = .93; g.fillStyle = '#0d1418'; g.beginPath(); g.roundRect(x, y, w, h, 9); g.fill(); g.globalAlpha = 1; g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 1; g.stroke(); if (edge) { g.fillStyle = edge; g.beginPath(); g.roundRect(x, y, 4, h, [9, 0, 0, 9]); g.fill(); } }
  function wrapText(g, text, width, most) {
    const lines = ['']; for (const word of text.split(/\s+/)) { const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word; if (g.measureText(next).width <= width || !lines.at(-1)) lines[lines.length - 1] = next; else lines.push(word); }
    if (lines.length > most) { lines.length = most; let last = lines[most - 1]; while (last && g.measureText(`${last}…`).width > width) last = last.slice(0, -1); lines[most - 1] = `${last}…`; }
    return lines;
  }
  const clipTracer = clip => burstTracer(clip.shot, clip.shot.end - .18 + clip.age);
  function clipActionCam(g, v, t, clip, labels) {   // names only when the clip shows names
    const who = p => !p ? '?' : labels === 'player' ? `${p.name} · ${p.tank}` : p.tank, by = p => labels === 'player' && p.me ? p.name : p.tank;
    const burst = clip.shot, many = burst.shots.length > 1, s = burst.shots[0], imp = s.impact, target = PB.get(burst.target), at = burst.end - .18 + clip.age, also = alsoHit(burst, clip.bursts), k = clamp(v.w / 760, 0.62, 1.4), W = 236 * k, x = clip.left ? 10 : v.w - W - 10, y = clip.left ? 66 : 10, pad = 9 * k, ih = 152 * k, col = !many && s.outcome === 'deflect' ? '#fbbf24' : '#f87171';
    clip.model.setTracer(clipTracer(clip), true);
    const landed = burst.shots.filter(q => at >= q.end), sum = landed.reduce((q, x) => q + (x.hit?.amount ?? 0), 0);
    const lines = many ? [[`On ${who(target)}${sum ? ` −${num(sum)}` : ''}`, 700, '#f1f5f4'], ...burst.shots.slice(0, ROWS).map((q, n) => [`${n + 1}  ${q.shooter ? by(q.shooter) : 'Unseen'} · ${outcomeWord(q).toLowerCase()}${q.hit?.amount ? ` −${num(q.hit.amount)}` : ''}`, 600, at < q.end ? 'rgba(151,166,164,.25)' : q.outcome === 'deflect' ? '#fbbf24' : '#f87171']), [burst.shots.length > ROWS ? `and ${burst.shots.length - ROWS} more` : null, 500, '#97a6a4'], [also, 500, '#97a6a4']].filter(l => l[0]) : [[who(target), 700, '#f1f5f4'], [`${imp.label} · ${imp.plateAngle}° (${imp.angleWord})`, 500, '#c3cfcd'], [`${s.shooter ? `${by(s.shooter)}, ` : ''}${penWords(s)}`, 500, '#97a6a4'], [armorLine(clip.info, s.outcome), 500, '#97a6a4'], [[s.hit?.amount ? `−${num(s.hit.amount)} HP` : null, s.dist_m != null ? `${s.dist_m} m` : null].filter(Boolean).join(' · '), 700, col], [also, 500, '#97a6a4']].filter(l => l[0]);
    font(g, 11.5 * k); const rows = lines.flatMap(([text, weight, c]) => { font(g, 11.5 * k, weight); return wrapText(g, text, W - pad * 2, 4).map(q => [q, weight, c]); }), H = pad * 2 + 20 * k + ih + 6 + rows.length * 15 * k;
    panelBox(g, x, y, W, H); g.textAlign = 'left'; font(g, 10.5 * k, 800); const badge = many ? `${burst.shots.length} SHOTS` : s.outcome === 'deflect' ? 'BOUNCED' : 'PENETRATED', bw = g.measureText(badge).width + 10 * k;
    g.fillStyle = col; g.beginPath(); g.roundRect(x + pad, y + pad, bw, 16 * k, 8 * k); g.fill(); g.fillStyle = '#0b1114'; g.fillText(badge, x + pad + 5 * k, y + pad + 11.8 * k); font(g, 11.5 * k, 700); g.fillStyle = '#f1f5f4'; g.fillText('Action cam', x + pad + bw + 7 * k, y + pad + 12 * k);
    g.drawImage(clip.model.canvas, x + pad, y + pad + 20 * k, W - pad * 2, ih); rows.forEach(([q, weight, c], i) => { font(g, 11.5 * k, weight); g.fillStyle = c; g.fillText(q, x + pad, y + pad + 20 * k + ih + (i + 1) * 15 * k); });
  }
  function clipTip(g, v, tip) {
    if (!tip) return;
    const k = clamp(v.w / 760, 0.7, 1), W = Math.min(360 * k, v.w - 20), pad = 11 * k, tone = tip.tone === 'good' ? '#4ade80' : tip.tone === 'bad' ? '#f87171' : '#38bdf8';
    font(g, 12 * k); const lines = wrapText(g, tip.text, W - pad * 2, 4), H = pad * 2 + 16 * k + lines.length * 16 * k, x = 10, y = v.h - H - 10;
    panelBox(g, x, y, W, H, tone); g.textAlign = 'left'; font(g, 10 * k, 800); g.fillStyle = tone; const badge = tipBadge(tip); g.fillText(badge, x + pad, y + pad + 9 * k); const bw = g.measureText(badge).width; font(g, 12 * k, 700); g.fillStyle = '#f1f5f4'; g.fillText(wrapText(g, tip.title, W - pad * 2 - bw - 8, 1)[0], x + pad + bw + 8, y + pad + 10 * k);
    font(g, 12 * k); g.fillStyle = '#c3cfcd'; lines.forEach((q, i) => g.fillText(q, x + pad, y + pad + 16 * k + (i + 1) * 15 * k));
  }

  const won = m.result === 'win' ? true : m.result === 'loss' ? false : 'result' in m ? null : me && m.winning_team != null ? me.team === m.winning_team : null;
  const myDeath = me ? fell.get(me.name) : null, stopped = m.status === 'no_scoreboard';
  const leftLine = !theirs && stopped && myDeath ? `You left at ${clock(end)} after being destroyed at ${clock(myDeath.t)}; the replay stops when you leave, so the rest of the match${won == null ? ' and its result are' : ' is'} missing.`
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
    tip: x => [clock(x.t), `${OURS} has taken ${num(x.ours)}`, `The enemy has taken ${num(x.theirs)}`], label: 'Damage each team took, added up over the match' }) : null;
  const hp = me?.health ?? [], last = hp.at(-1), died = last && last[1] <= 0 ? last[0] : end;
  const healthChart = hp.length ? lineChart({ rows: hp.map(([t, v]) => ({ t, v })), x: x => x.t, xDomain: [0, end], xTicks: timeTicks(end),
    series: [{ get: x => x.v, cls: 'me', step: true, end: died, area: true }], y: { min: 0 }, height: 140, tip: x => [clock(x.t), `${num(x.v)} health`], label: `Your health, from ${hp[0][1]} to ${last[1]}` }) : null;

  const compText = list => {
    const c = { Light: 0, Medium: 0, Heavy: 0 };
    for (const p of list) if (c[p.tclass] != null) c[p.tclass]++;
    return `${c.Light}L-${c.Medium}M-${c.Heavy}H`;
  };
  const myComp = P.filter(p => p.side !== 'enemy'), foeComp = P.filter(p => p.side === 'enemy');
  const compLine = myComp.length && foeComp.length ? `Lineup: ${compText(myComp)} vs ${compText(foeComp)}.` : '';
  const head = artBehind(el('section', { class: 'card match-head mv-head' },
    el('div', { class: 'mh-title' },
      el('div', { class: 'mv-crumbs' }, el('button', { class: 'act ghost small', type: 'button', onclick: () => show('matches') }, '← All matches'),
        m.map ? el('button', { class: 'act ghost small', type: 'button', onclick: () => show('briefing', { map: m.map }) }, `${m.map} briefing`) : null,
        el('span', { class: 'eyebrow' }, `${day(m.started_at)} · ${clock(end)} long${m.mode ? ` · ${m.mode}` : ''}`)),
      el('h1', {}, m.map ?? 'Unknown map', ' ', won == null ? resultChip(null, stopped) : resultChip(won)),
      guestNote(m.guest, me?.name),
      el('p', { class: 'summary' }, me ? `${YOU} drove ${me.tank}. ` : '', compLine, m.warnings.length ? ` Check: ${m.warnings.join('; ')}.` : ''),
      leftLine || m.result_note ? el('p', { class: 'mv-left' }, leftLine ?? '', leftLine && m.result_note ? ' ' : '', m.result_note ?? '', resultSource) : null),
    you ? el('div', { class: 'tiles six' }, tile('Damage dealt', num(me.damage), me.damage == null ? 'not recorded' : null), tile('Kills', num(me.kills)),
      tile('Damage taken', num(me.damage_taken ?? you.taken), me.damage_taken == null && you.taken != null ? 'from your health' : null), tile(you.died ? 'Alive for' : 'Survived', clock(you.alive), you.died && you.killer ? `killed by ${you.killer_tank ?? you.killer}` : null, { tone: you.died ? null : 'good' }),
      tile('Driven', `${num(you.travelled_m)} m`), tile('Nearest teammate', you.ally_gap_m == null ? '–' : `${you.ally_gap_m} m`, 'on average')) : null), m.map);

  const viewer = el('section', { class: 'card mv-viewer' },
    replayHint(),
    m.fit?.approx ? note('This map is lined up from where tanks drove, not yet checked against the in-game minimap, so spots may be off by up to half a square.') : null,
    controls,
    el('div', { class: 'mv-body' },
      el('div', { class: 'mv-stage' }, el('div', { class: 'mv-mapwrap' }, canvas, popup, actionCamEl, tipToastEl, followChip),
        el('div', { class: 'mv-scrubber-wrap' }, el('div', { class: 'tools player' }, play, speedBox, el('div', { class: 'mv-slider-box' }, fightBar, slider, momentBar), time), el('div', { class: 'mv-fight-row', hidden: !lanes.length && !opening }, fightLine, skipBtn)), histBox),
      el('div', { class: 'mv-right' }, exportSide, sidebar)),
    el('div', { class: 'mv-foot' }, keys, help));

  // ---------- Sub-tabs ----------
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TABS = [['map', 'Map'], ['armor', 'Armor'], ['heat', 'Heatmaps'], ['summary', 'Summary'], ['board', 'Scoreboard and loadouts'], ['spot', 'Spotting and shots'], ['adv', 'Advanced']];
  const panels = {}, builders = {};
  const cardGrid = (...kids) => el('div', { class: 'mv-grid' }, kids.flat().filter(Boolean));
  const showOnMap = (layer, t) => { activate('map'); view.layer = layer; now = clamp(t, 0, end); heatKey = null; remember(); redrawControls(); updateZoomUI(); render(); canvas.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' }); };
  const jump = t => showOnMap('replay', t);
  const fightsCard = r.fights.length ? card({ eyebrow: 'Fights', title: r.fights.length === 1 ? '1 fight' : `${r.fights.length} fights`, summary: 'Stretches where tanks of both teams were close. Click one to see it on the map.', cls: 'mv-wide' },
    table([{ head: 'When', cell: f => `${clock(f.start)}–${clock(f.end)}` }, { head: 'Square', cell: f => f.square ?? '–' },
      { head: 'Outcome', cell: f => f.killed > f.lost ? el('span', { class: 'chip-result win' }, 'Ahead') : f.lost > f.killed ? el('span', { class: 'chip-result loss' }, 'Behind') : el('span', { class: 'chip-result unknown' }, 'Even') },
      { head: 'Lost', num: true, cell: f => f.lost }, { head: 'Killed', num: true, cell: f => f.killed }, { head: 'Taken', num: true, cell: f => num(f.taken) }, { head: 'Dealt', num: true, cell: f => num(f.dealt) }],
    r.fights, { dense: true, open: f => showOnMap('fights', f.end) })) : null;
  builders.map = () => [viewer];
  builders.armor = () => [cardGrid(armorCard(placedShots, me, P, catalog))];
  builders.heat = () => [cardGrid(matchHeatmapsCard(m, P, r, hits, image, C, teamSide, me))];
  builders.summary = () => [notes?.notes?.length ? card({ eyebrow: 'For you', title: 'Coach\'s notes on this match', cls: 'coach', summary: 'Written by AI when you asked. Every number comes from this match or your own record; what it means is an opinion.' }, coachNotes(notes.notes)) : null,
    narrativeCard(m.narrative, m, me, jump),
    cardGrid(adviceCard(r.advice), castingCard(m.casting, me?.tank, jump, { theirs, who: YOU }), theirs || m.narrative?.sections?.length ? null : r.lessons.length ? card({ eyebrow: 'Review', title: 'What happened' }, el('ul', { class: 'lessons' }, r.lessons.map(text => el('li', {}, text)))) : null,
      m.tips?.length ? card({ eyebrow: 'Tips', title: `Playing ${me?.tank ?? 'your tank'}`, cls: 'mv-wide mv-tips' }, el('ul', { class: 'lessons' }, m.tips.map(t => el('li', {}, t))), note(m.tips_source)) : null,
      damageChart ? card({ eyebrow: 'Damage', title: 'Damage taken over time' }, legend([['ally', OURS, 'line'], ['enemy', 'Enemy team', 'line']]), damageChart) : null,
      healthChart ? card({ eyebrow: 'Health', title: theirs ? `${YOU}'s health` : 'Your health', summary: last[1] <= 0 ? `${YOU} died at ${clock(died)}.` : stopped ? `Alive when the replay stopped at ${clock(end)}.` : `${YOU} made it to the end.` }, healthChart,
        tableView([{ head: 'Time', num: true, cell: x => clock(x.t) }, { head: 'Change', num: true, cell: x => (x.by > 0 ? '+' : '') + num(x.by) }, { head: 'Health', num: true, cell: x => num(x.v) }],
          hp.slice(1).map(([t, v], i) => ({ t, v, by: v - hp[i][1] })), 'Every change as a list')) : null,
      you?.taken_by.length ? card({ eyebrow: 'Damage taken', title: theirs ? `Who hurt ${YOU}` : 'Who hurt you', summary: 'By the likely source of each hit. "Unseen": no enemy the game showed you was in range.' },
        hbars(you.taken_by.map(([tank, v]) => ({ label: tank, value: v, text: `${num(v)} · ${pct(v / you.taken)}`, cls: 'enemy' }))),
        tableView([{ head: 'Time', num: true, cell: h => clock(h.t) }, { head: 'Lost', num: true, cell: h => num(h.amount) }, { head: 'Likely from', cell: h => h.src ? `${PB.get(h.src)?.tank ?? '?'}${h.how === 'ram' ? ' (ram)' : h.how === 'missile' ? ' (missile)' : h.exact ? ' (kill)' : h.sure ? '' : h.shot ? ' (traced shell)' : ' (likely)'}` : 'Unseen' },
          { head: 'Range', num: true, cell: h => h.range ? `${Math.round(h.range / 100)} m` : '–' }, { head: 'Square', cell: h => h.square ?? '–' }], hitsOnMe, 'Every hit as a list')) : null,
      m.breakdown ? card({ eyebrow: 'Breakdown', title: 'By square and phase' },
        m.breakdown.lines.length ? el('ul', { class: 'lessons' }, m.breakdown.lines.map(text => el('li', {}, text))) : null,
        el('div', { class: 'eyebrow sub' }, 'Thirds of the match'),
        hbars(m.breakdown.thirds.flatMap((x, i) => [{ label: `${['Opening', 'Middle', 'Last'][i]}: dealt`, value: x.dealt ?? 0, text: x.dealt == null ? '–' : est + num(x.dealt), cls: 'ally', tip: [`${['Opening', 'Middle', 'Last'][i]} third`, est ? `About ${num(x.dealt)} dealt, estimated from hits you likely made` : `${num(x.dealt)} dealt`] }, { label: `${['Opening', 'Middle', 'Last'][i]}: taken`, value: x.taken ?? 0, text: num(x.taken), cls: 'enemy' }])),
        m.breakdown.squares.length ? tableView([{ head: 'Square', cell: s => s.square }, { head: 'Time there', num: true, cell: s => clock(s.seconds) }, { head: est ? 'Likely dealt (≈)' : 'Dealt', num: true, cell: s => s.dealt == null ? '–' : est + num(s.dealt) }, { head: 'Taken', num: true, cell: s => num(s.taken) }], m.breakdown.squares, 'By square') : null,
        note(est ? '≈ marks estimates: damage dealt counts hits whose likely source was you, placed where you were when they landed. Damage taken comes from your own health.'
          : 'Damage dealt is scaled to your scoreboard total and placed where you were when your hits landed.')) : null,
      fightsCard)];
  builders.board = () => [cardGrid(loadoutCard(P, me, m), buildCard(m.loadout, me, catalog), effectiveBuildCard(P, me, catalog))];
  builders.spot = () => [cardGrid(spotBox ? card({ eyebrow: 'Spotting', title: 'Enemies spotted over time', cls: 'mv-wide' }, spotBox) : null, spottingCard(m, tel, me, end, jump),
    shotsCard(P, shots, me), trajectoryCard(m.shot_analysis), abilityImpactCard(m.ability_impact, me), verticalCard(P, hits, elev, me, orientAt, jump), matchActivationsCard(P, tel, me, jump))];
  builders.adv = () => [cardGrid(stateCard(P, tel, end, me), telemetryCard(tel, m.players, me, end), theirs ? null : winnersCard(m.match_id))];

  const tabBar = el('div', { class: 'mv-tabs', role: 'tablist', 'aria-label': 'Match sections' });
  const tabBtn = {};
  function activate(name, focus) {
    if (!panels[name]) return;
    if (name !== 'map' && raf) stop();   // do not keep animating a map nobody is looking at
    for (const [k] of TABS) {
      const on = k === name; tabBtn[k].setAttribute('aria-selected', String(on)); tabBtn[k].tabIndex = on ? 0 : -1; panels[k].hidden = !on;
      if (on && !panels[k].childNodes.length) panels[k].append(...builders[k]().filter(Boolean));
    }
    if (focus) tabBtn[name].focus();
    if (name === 'map') requestAnimationFrame(() => redraw(true));
    else if (name === 'spot') requestAnimationFrame(() => { drawSpotStrip(); spotCursor.style.left = `${end ? now / end * 100 : 0}%`; });
    else if (name !== 'map') hideTip();
  }
  for (const [k, text] of TABS) {
    tabBtn[k] = el('button', { class: 'mv-tab', type: 'button', role: 'tab', id: `mv-tab-${k}`, 'aria-controls': `mv-panel-${k}`, 'aria-selected': String(k === 'map'), tabindex: k === 'map' ? 0 : -1,
      onclick: () => activate(k),
      onkeydown: e => { const i = TABS.findIndex(t => t[0] === k), d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); activate(TABS[(i + d + TABS.length) % TABS.length][0], true); } else if (e.key === 'Home') { e.preventDefault(); activate(TABS[0][0], true); } else if (e.key === 'End') { e.preventDefault(); activate(TABS.at(-1)[0], true); } } }, text);
    panels[k] = el('div', { class: `mv-panel mv-panel-${k}`, role: 'tabpanel', id: `mv-panel-${k}`, 'aria-labelledby': `mv-tab-${k}`, hidden: k !== 'map' });
    tabBar.append(tabBtn[k]);
  }
  panels.map.append(viewer);

  const redraw = force => {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    const ratio = devicePixelRatio || 1;
    if (!force && V && V.w === w && V.h === h && V.ratio === ratio) return;   // a resize that changed nothing the map depends on
    rebuild(); drawStrips(); drawSpotStrip(); sideKey = -1; heatKey = null; render();
  };
  // Start where the tanks first move, not on an empty map.
  now = clamp(startAt ?? r.phase_start ?? Math.min(...P.filter(p => p.T.length).map(p => p.T[0]), end), 0, end);
  drawBar(); redrawControls(); updateZoomUI(); renderMomentTicks();
  const parts = [head, tabBar, el('div', { class: 'mv-panels' }, ...TABS.map(([k]) => panels[k])), () => redraw()];
  // For the highlight reel: draws this match without the page being open.
  parts.clip = { me: me?.name ?? null, end, frame: (layer, ...args) => { view.layer = layer; return clipTools.frame(...args); } };
  return parts;
}

// The export panel: choose any portion of the match (time slice + optional zoomed view), presets, format and quality.
function exportPanel({ end, map, fights = [], getNow, seek, getFollow, players, frame, start, done, can, now, labels, pace, scene }) {
  // What goes into the clip besides the map. Each box starts the way the viewer is set.
  const box = (key, text, help) => { const input = el('input', { type: 'checkbox', onchange: () => { box.touched = true; refresh(); } }); extra[key] = input; return el('label', { class: 'mv-exp-extra', title: help }, input, el('span', {}, el('b', {}, text), el('small', {}, help))); };
  const extra = {}, extras = el('div', { class: 'mv-export-row mv-exp-extras', role: 'group', 'aria-label': 'Include in the clip' },
    box('bullet', 'Bullet cam', 'Rushes between shots, slows down on hits'), box('action', 'Action cam', 'The armor model for each shot that lands'), box('tips', 'Tips', 'Coaching notes as they come up'), box('film', 'Film look', 'Building shadows, soft glow, richer color and darker edges'), box('sound', 'Sound', 'Shots, hits, bounces and explosions. Made by this app, not the game\'s own sounds'));
  extra.sound.checked = extra.film.checked = true;
  const from = el('input', { type: 'text', value: '0:00', size: 5, 'aria-label': 'Clip starts at (m:ss)' });
  const to = el('input', { type: 'text', value: clock(end), size: 5, 'aria-label': 'Clip ends at (m:ss)' });
  const pick = (label, options, value) => el('select', { 'aria-label': label }, options.map(([v, text]) => el('option', { value: v, selected: v === value }, text)));
  const area = el('select', { 'aria-label': 'Camera' }, el('option', { value: 'full' }, 'Whole map'), el('option', { value: 'now' }, 'What\'s on screen'),
    el('optgroup', { label: 'Follow a tank' }, players.map(([name, label]) => { const o = el('option', { value: `@${name}` }); o.textContent = `Follow ${label}`; return o; })));
  const names = pick('Names', [['tank', 'Tank names'], ['player', 'Player names'], ['none', 'No names']], labels());
  names.addEventListener('change', () => { names.touched = true; });
  const near = pick('Distance', [['fight', 'Whole fight'], ['0', 'As on screen'], ['5', 'Close'], ['8', 'Very close'], ['11', 'Right up close']], 'fight');
  const format = pick('Format', [['mp4', 'MP4 video'], ['webm', 'WebM video'], ['gif', 'GIF']], 'mp4'), able = new Map();
  // MP4 needs this PC's graphics card, at the size picked: without it the clip is a WebM. Asked once for each size.
  const mp4At = (h, rate) => { const { w } = dims(h), key = `${w}x${h}@${rate}`; let q = able.get(key); if (!q) { able.set(key, q = { yes: true }); q.ready = canMp4(w, h, rate).then(yes => { q.yes = yes; if (!yes) refresh(); }); } return q; };
  const settle = () => Promise.all([2160, 1440, 1080, 720, 540].flatMap(h => [mp4At(h, +fps.value).ready, mp4At(h, 30).ready]));
  const formatFor = (h = +scale.value, rate = +fps.value) => (format.value === 'mp4' && !mp4At(h, rate).yes ? 'webm' : format.value);
  const scale = pick('Resolution', [['720', '720p'], ['1080', '1080p'], ['1440', '1440p'], ['2160', '4K']], '1080');
  const shape = pick('Shape', [['1', 'Square'], [String(16 / 9), 'Wide 16:9']], '1');
  const fps = pick('Frames per second', [['10', '10 fps'], ['15', '15 fps'], ['30', '30 fps'], ['60', '60 fps']], '30');
  const quality = pick('Quality', [['0.05', 'Small file'], ['0.12', 'Good quality'], ['0.25', 'Best quality']], '0.12');
  const LIMITS = [['20', 'Discord, free (20 MB)'], ['50', 'Discord Nitro Basic (50 MB)'], ['100', 'Discord, boosted server (100 MB)'], ['1000', 'Discord Nitro (1 GB)'], ['0', 'No limit']], kept = localStorage.getItem('tyr-clip-limit');
  const limit = pick('Largest file', LIMITS, LIMITS.some(([v]) => v === kept) ? kept : '20');
  limit.addEventListener('change', () => localStorage.setItem('tyr-clip-limit', limit.value));
  const speed = pick('Playback speed', [['1', '1× (real time)'], ['2', '2×'], ['4', '4×'], ['8', '8×']], '4');
  const status = el('span', { class: 'note mv-export-status' });
  const go = el('button', { class: 'act main', type: 'button' }, 'Export');
  const rangeBar = el('div', { class: 'mv-exp-range', 'aria-hidden': 'true' }), rangeFill = el('i');
  rangeBar.append(rangeFill);
  const clipInfo = el('span', { class: 'mv-exp-info' });
  let lastFollow = null;
  // The clip is laid out on a page LAYOUT px high whatever the window is, then drawn with as many pixels as asked for.
  const LAYOUT = 760, even = n => Math.round(n / 2) * 2;
  const dims = (h = +scale.value) => { const w = even(h * +shape.value); return { w, h, cssW: w / h * LAYOUT, ratio: h / LAYOUT }; };
  const bitrate = () => { const { w, h } = dims(); return clamp(w * h * +fps.value * +quality.value, 1e6, 80e6); };
  // Every frame gets the same picture quality, so the size depends on how much moves. Bits per pixel at 1080p and 60 fps, measured on real clips; smaller pictures and
  // fewer frames a second need more for each pixel. That is only a first guess: `real` is how far off it is for this very clip, from samples of it (measure).
  const BITS = { webm: { '0.05': .096, '0.12': .12, '0.25': .185 }, mp4: { '0.05': .045, '0.12': .075, '0.25': .115 } }; let real = 1;
  const likely = (secs, height, rate = +fps.value, q = quality.value) => { const { w, h } = dims(height); return real * secs * w * h * rate * (BITS[formatFor(h, rate)] ?? BITS.webm)[q] * (2073600 / (w * h)) ** .4 * (60 / rate) ** .5 * (area.value === 'full' ? .8 : area.value[0] === '@' && near.value === 'fight' ? 1 : .5) * (extra.bullet.checked ? 1 : Number(speed.value) ** .4) / 8e6; };
  // The most the pictures may take, in bytes: the limit less the sound and a little to spare. How far below the quality asked for that is: 1 fits as it is.
  const room = secs => (+limit.value ? Math.max(1e5, +limit.value * 1e6 * .96 - (extra.sound.checked ? secs * 17500 : 0)) : Infinity);
  // What a clip is made at. When the limit is too small for what was picked, quality goes down to Good first, then 60 frames a second to 30, and only then the size: that order keeps the picture sharp longest.
  const plan = secs => {
    const picked = +fps.value, floor = +quality.value > .12 ? '0.12' : quality.value, over = (h, f, q) => likely(secs, h, f, q) * 1e6 / room(secs);
    const ways = [2160, 1440, 1080, 720, 540].filter(h => h <= +scale.value).flatMap(h => (picked > 30 ? [[h, picked], [h, 30]] : [[h, picked]])), [h, f] = ways.find(([h, f]) => over(h, f, floor) <= 2.2) ?? ways.at(-1);
    return { h, f, over: over(h, f), tight: over(h, f, floor) > 3 };
  };
  const sizeText = secs => { const { h, f, over, tight } = plan(secs), less = [h < +scale.value ? `${h}p` : null, f < +fps.value ? `${f} fps` : null].filter(Boolean).join(' and ');
    const mb = Math.max(1, Math.round(likely(secs, h, f)));
    return `${over <= 1 ? `roughly ${mb} MB${measured === clipKey() || !open ? '' : ' (measuring…)'}` : `kept under ${limit.value} MB, so quality is reduced (full quality takes roughly ${mb} MB)`}${less ? `, made at ${less} so it stays sharp` : ''}${tight ? '. That is tight: a shorter clip will look better' : ''}`; };
  const sizeNote = el('small', { class: 'note' });
  const setRange = (t0, t1) => {
    const a = clamp(t0, 0, end), b = clamp(t1, Math.min(end, a + 1), end);
    from.value = clock(a); to.value = clock(b);
    refresh();
  };
  // How far each frame moves the match on: a fixed step, or the Bullet cam's own pace.
  const stepAt = (t, rate) => (extra.bullet.checked ? pace(t) : +speed.value) / rate;
  const framesFor = (a, b, rate = +fps.value) => { let n = 1; for (let t = a; t < b && n < 40000; t += stepAt(t, rate)) n++; return n; };
  // A second after the last change, short samples of the clip are made the way it will be, to see how large it gets. The size shown until then is a guess.
  let measured = null, sceneAt = null, open = false, turn = 0, timer = {}, job = null, busy = false;   // busy: Export was pressed and waits for the size
  const sceneKey = () => [from.value, to.value, area.value, near.value, shape.value, names.value, extra.film.checked, extra.bullet.checked || speed.value, scene(area.value)].join('|'), clipKey = () => [sceneKey(), formatFor(), quality.value, fps.value].join('|');
  const measure = async () => {
    const key = clipKey(), mine = ++turn, a = clamp(parseClock(from.value) ?? 0, 0, end), b = clamp(parseClock(to.value) ?? 0, 0, end), rate = +fps.value, kind = formatFor(), h = Math.min(1080, +scale.value), stale = () => mine !== turn || !open;
    if (kind === 'gif' || !(b > a) || measured === key) return;
    try {
      const times = [a], count = framesFor(a, b); while (times.length < count) times.push(Math.min(b, times.at(-1) + stepAt(times.at(-1), rate)));
      const { w, cssW, ratio } = dims(h), made = await frame(cssW, LAYOUT, ratio, area.value[0] === '@' ? { follow: area.value.slice(1) } : area.value, { film: extra.film.checked, labels: names.value, near: area.value[0] === '@' ? near.value : 0, from: a, to: b, fps: rate });
      if (stale()) return; made.off.width = w; made.off.height = h;
      const bytes = await sampleSize({ canvas: made.off, fps: rate, format: kind, quantizer: QUANTIZER[kind][quality.value], total: times.length, draw: i => made.draw(times[i]), stale }); if (stale()) return;
      if (bytes) real *= bytes / 1e6 / likely(times.length / rate, h, rate);
    } catch { /* the guess stays */ }
    if (stale()) return; measured = key; refresh();
  };
  const refresh = () => {
    if (open && !job && !busy) { const key = clipKey(), s = sceneKey(); if (s !== sceneAt) { sceneAt = s; real = 1; } if (key !== measured && key !== timer.key) { turn++; clearTimeout(timer.id); timer = { key, id: setTimeout(() => measure().finally(() => { timer = {}; }), 1000) }; } }
    const follow = getFollow();   // locking on a tank picks it here too
    if (follow !== lastFollow) { if (follow) area.value = `@${follow}`; else if (area.value === `@${lastFollow}`) area.value = 'full'; lastFollow = follow; }
    const okay = can(); if (!box.touched) for (const [k, on] of Object.entries(now())) extra[k].checked = on;
    for (const k of ['action', 'tips']) extra[k].disabled = !okay;
    if (!names.touched) names.value = labels();
    near.disabled = area.value[0] !== '@'; near.title = near.disabled ? 'For clips that follow a tank' : '';
    speed.disabled = extra.bullet.checked; speed.title = extra.bullet.checked ? 'Bullet cam sets the speed' : '';
    if (format.value === 'gif' && +scale.value > 720) scale.value = '720';
    const { w, h } = dims(); sizeNote.textContent = `${w} × ${h} px${format.value !== 'gif' && formatFor() !== format.value ? ', as WebM: this PC can\'t make MP4 at this size' : ''}`;
    quality.disabled = limit.disabled = extra.sound.disabled = format.value === 'gif';
    if (format.value === 'gif' && +fps.value > 15) fps.value = '15';
    const t0 = parseClock(from.value), t1 = parseClock(to.value);
    if (t0 != null && t1 != null && t1 > t0 && t0 >= 0 && end > 0) {
      const a = clamp(t0, 0, end), b = clamp(t1, 0, end);
      rangeFill.style.left = `${(a / end) * 100}%`;
      rangeFill.style.width = `${Math.max(1.5, ((b - a) / end) * 100)}%`;
      const estFrames = framesFor(a, b), secs = estFrames / +fps.value;
      clipInfo.textContent = `Clip: ${clock(b - a)} (${clock(a)}–${clock(b)}) · plays for ${clock(secs)}${format.value === 'gif' ? ` (${estFrames} frames)` : ` · ${sizeText(secs)}`}`;
    } else {
      rangeFill.style.width = '0%';
      clipInfo.textContent = 'Enter a valid m:ss range.';
    }
  };
  for (const s of [format, scale, shape, quality, limit, fps, speed, area]) s.addEventListener('change', refresh);
  for (const inp of [from, to]) inp.addEventListener('input', refresh);
  // The name comes from the range that was exported (read when Export was pressed), never from what the boxes say later.
  const download = (blob, ext, a0, b0) => {
    const url = URL.createObjectURL(blob), a = el('a', { href: url, download: `tyr-${(map ?? 'match').replace(/\W+/g, '-').toLowerCase()}-${clock(a0).replace(':', 'm')}-${clock(b0).replace(':', 'm')}.${ext}` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  go.addEventListener('click', async () => {
    if (job) return job.cancel();
    const t0 = parseClock(from.value), t1 = parseClock(to.value);
    if (t0 == null || t1 == null || t1 <= t0 || t0 < 0) { status.textContent = 'Use m:ss times, with the end after the start.'; return; }
    if (format.value !== 'gif') { clearTimeout(timer.id); timer = {}; busy = go.disabled = true; status.textContent = 'Getting ready…'; await settle(); await measure(); busy = go.disabled = false; }
    const bullet = extra.bullet.checked, pick1 = +speed.value, stepOf = t => (bullet ? pace(t) : pick1) / rate, last = Math.min(t1, end), first = clamp(t0, 0, end), made0 = format.value === 'gif' ? { h: +scale.value, f: +fps.value } : plan(framesFor(first, last) / +fps.value), rate = made0.f;
    if (!(last > first)) { status.textContent = 'That range is past the end of the match.'; return; }
    const total = framesFor(first, last, rate), { w: outW, h: outH, cssW, ratio } = dims(made0.h), camera = area.value[0] === '@' ? { follow: area.value.slice(1) } : area.value;
    let cancelled = false; job = { cancel: () => { cancelled = true; } }; start(job); go.textContent = 'Cancel';
    const finish = text => { status.textContent = text; go.textContent = 'Export'; job = null; done(); };
    if (format.value === 'gif' && total > 900) return finish(`That is ${total} frames; pick a shorter range, a faster speed or fewer fps (900 at most).`);
    const size = likely(total / rate, outH, rate); if (format.value !== 'gif' && !+limit.value && size > 1000) return finish(`That could reach ${(size / 1000).toFixed(1)} GB. Pick a shorter range, a faster speed, a smaller size or lower quality (1 GB at most).`);
    status.textContent = 'Getting ready…';
    let made; try { made = await frame(cssW, LAYOUT, ratio, camera, { action: extra.action.checked, tips: extra.tips.checked, gif: format.value === 'gif', film: extra.film.checked, labels: names.value, near: area.value[0] === '@' ? near.value : 0, from: first, to: last, fps: rate }); } catch (err) { return finish(`Could not draw the clip: ${err.message}`); }
    const { off, draw, prepare, sounds } = made;
    if (format.value === 'gif') {
      const gif = gifWriter(off.width, off.height, 1000 / rate), g = off.getContext('2d', { willReadFrequently: true });
      for (let i = 0, t = first; t <= last + 1e-6; i++, t += stepOf(t)) {
        if (cancelled) return finish('Cancelled.');
        await prepare(t);
        draw(t); gif.add(g.getImageData(0, 0, off.width, off.height).data);
        if (i % 3 === 0) { status.textContent = `Encoding GIF… ${Math.round((t - first) / (last - first || 1) * 100)}%`; await new Promise(r => setTimeout(r, 0)); }
      }
      download(gif.done(), 'gif', first, last); return finish('GIF saved.');
    }
    // Every frame is drawn, then encoded with its own exact time. A slow frame makes the export take longer, never the video stutter.
    const most = +limit.value, kind = formatFor(outH, rate); let video;
    try {
      if (off.width !== outW || off.height !== outH) { off.width = outW; off.height = outH; }
      video = await videoWriter({ canvas: off, fps: rate, bitrate: bitrate(), format: kind, quantizer: QUANTIZER[kind][quality.value], limit: room(total / rate), total, guess: size * 1e6 });
      const began = performance.now(), times = []; let shown = began;
      for (let i = 0, t = first; i < total; i++, t = Math.min(last, t + stepOf(t))) {
        if (cancelled) { video.cancel(); return finish('Cancelled.'); }
        times.push(t); await prepare(t); draw(t); await video.add();
        const at = performance.now();
        if (at - shown > 60) { const left = (at - began) / (i + 1) * (total - i - 1) / 1000; shown = at; status.textContent = `Making the video… ${Math.floor((i + 1) / total * 100)}%${at - began > 2000 ? ` · about ${left < 60 ? `${Math.ceil(left)} s` : clock(left)} left` : ''}`; await new Promise(r => setTimeout(r)); }
      }
      status.textContent = 'Finishing…';
      const audio = extra.sound.checked ? await soundtrack(placeSounds(sounds(), times, rate), times.length / rate, kind).catch(() => null) : null;
      const file = await video.finish(audio); download(file, kind, first, last); finish(`Video saved: ${outW} × ${outH}, ${rate} fps, ${(file.size / 1e6).toFixed(1)} MB${most && file.size > most * 1e6 ? `, over the ${most} MB you picked: try a lower resolution or a shorter clip` : ''}${extra.sound.checked && !audio ? ', without sound: this PC can\'t encode it' : ''}.`);
    } catch (err) { video?.cancel(); finish(`Could not make the video: ${err.message}`); }
  });
  const nowBtn = input => el('button', { class: 'act ghost small', type: 'button', title: 'Use the moment on screen', onclick: () => { input.value = clock(getNow()); refresh(); } }, 'Now');
  const presetBtn = (text, fn) => el('button', { class: 'act ghost small', type: 'button', onclick: fn }, text);
  const fightPick = fights.length ? el('select', { 'aria-label': 'Export a fight' }, el('option', { value: '' }, 'A fight…'), fights.map((f, i) => el('option', { value: i }, `Fight ${i + 1}: ${clock(f.start)} to ${clock(f.end)}`))) : null;
  fightPick?.addEventListener('change', () => { const f = fights[fightPick.value]; if (f) { setRange(f.start, f.end); seek?.(f.start); } fightPick.value = ''; });
  const picks = (...list) => el('div', { class: 'mv-exp-picks' }, list.map(([text, pick, wide]) => el('div', { class: `mv-exp-pick${wide ? ' wide' : ''}` }, el('small', { 'aria-hidden': 'true' }, text), pick)));
  refresh();
  // The panel takes the team list's place beside the map (under it in a narrow window), so the map and the time slider stay in view.
  const panel = el('section', { class: 'mv-export-box', 'aria-label': 'Export a clip', hidden: true, onpointerenter: refresh, onfocusin: refresh },
    el('div', { class: 'mv-exp-head' }, el('h3', {}, 'Export a clip'), el('button', { class: 'act ghost small', type: 'button', onclick: () => show(false) }, 'Close')),
    el('div', { class: 'mv-export-row' }, presetBtn('30 s around now', () => setRange(getNow() - 15, getNow() + 15)), presetBtn('Last 30 s', () => setRange(end - 30, end)), presetBtn('Full match', () => setRange(0, end)), fightPick),
    el('div', { class: 'mv-export-row' }, el('label', {}, 'From', from), nowBtn(from), el('label', {}, 'to', to), nowBtn(to),
      presetBtn('Show start', () => { const t0 = parseClock(from.value); if (t0 != null) seek?.(clamp(t0, 0, end)); })),
    rangeBar,
    picks(['Camera', area, 'wide'], ['Distance', near], ['Speed', speed], ['Largest file', limit, 'wide']),
    el('details', { class: 'mv-exp-more' }, el('summary', {}, 'More options'),
      picks(['Resolution', scale], ['Frames', fps], ['Quality', quality], ['Shape', shape], ['Format', format], ['Names', names]), extras,
      el('p', { class: 'note' }, 'Whole fight keeps the enemies near the tank in frame; the other distances keep the tank in the middle. MP4 plays on phones and in most apps, and takes about half the space of WebM. GIFs are 720p and 900 frames at most, with no sound.')),
    el('div', { class: 'mv-exp-end' }, clipInfo, el('div', { class: 'mv-export-row' }, go, sizeNote), status));
  const button = el('button', { class: 'act mv-export', type: 'button', 'aria-expanded': 'false', onclick: () => show(panel.hidden) }, 'Export clip');
  const show = on => {
    open = on; if (!on) turn++; panel.hidden = !on; button.setAttribute('aria-expanded', String(on)); panel.parentElement?.classList.toggle('exporting', on); refresh();
    if (on) panel.scrollIntoView({ block: 'nearest' }); else button.focus();
  };
  return { button, panel };
}

// Each player's loadout next to what they did: per team, by damage dealt.
function loadoutCard(P, me, m) {
  const top = Math.max(1, ...P.map(p => p.damage ?? 0));
  const keystones = P.some(p => !p.me && p.keystone);
  const cols = [
    { head: 'Player', cell: p => { const s = el('span', { class: 'mv-name' }); s.textContent = p.me ? YOU : p.name; return el('span', {}, s, el('small', { class: 'few' }, ` ${p.tank}`)); } },
    ...(keystones ? [{ head: 'Keystone', cell: p => p.keystone ?? '–' }] : []),
    { head: 'Shells', cell: p => p.shells?.length ? p.shells.join(', ') : '–' },
    { head: 'Dealt', num: true, cell: p => el('span', { class: 'cellbar' }, el('i', { class: `f-${p.side}`, style: `width:${Math.max(2, (p.damage ?? 0) / top * 100)}%` }), el('span', {}, num(p.damage))) },
    { head: 'Taken', num: true, cell: p => num(p.damage_taken) },
    { head: 'Blocked', num: true, cell: p => num(p.blocked) },
    { head: 'Kills', num: true, cell: p => num(p.kills) },
    { head: 'Assist', num: true, cell: p => num(p.assist) },
    { head: 'Components', cell: p => p.components?.length ? `${p.components.join(', ')}${p.hidden_slots ? `, +${p.hidden_slots} not shown` : ''}` : '–' },
  ];
  const team = keep => table(cols, P.filter(keep).sort((a, b) => (b.damage ?? -1) - (a.damage ?? -1)), { dense: true, mark: p => p.me });
  const takeaway = loadoutTakeaway(P);
  return card({ eyebrow: 'Scoreboard', title: 'Scoreboard and loadouts', cls: 'mv-wide', summary: keystones ? 'Every player\'s keystone and shells from the replay, next to the damage they dealt and took. A keystone shows only when the game sent that talent.' : 'Every player\'s shells from the replay, next to the damage they dealt and took. This replay doesn\'t name other players\' keystones; yours is in Your build.' },
    el('div', { class: 'mv-two' }, el('div', {}, el('div', { class: 'eyebrow sub' }, OURS), team(p => p.side !== 'enemy')), el('div', {}, el('div', { class: 'eyebrow sub' }, 'Enemy team'), team(p => p.side === 'enemy'))),
    P.some(p => p.hidden_slots) ? note(`"Not shown" is a slot the replay doesn't name. ${m.hidden_components.join(', ')} never show up for anyone in the replays checked, so it is most likely one of those, but the slot could also be empty.`) : null,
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
  const depLabel = { bush: 'Bush', smoke: 'Smoke', bubble: 'Bubble', push: 'Bubble', mortar: 'Mortar', spot_pulse: 'Spot pulse', ramp: 'Ramp', wall: 'Wall' };
  const pingLabel = tag => tag.replace(/\./g, ' · ');
  const cues = tel.cues ?? {}, cueFires = new Map();
  for (const [, name] of cues.fires ?? []) if (name) cueFires.set(name, (cueFires.get(name) ?? 0) + 1);
  const compTriggers = cues.component_triggers ?? {};
  const blockedCount = (tel.blocked_events ?? []).length;
  const capture = captureLines(tel, allPlayers.find(p => p.side !== 'enemy')?.team), most = line => Math.min(100, Math.max(0, ...line.map(q => q[1])));
  const mods = e => {
    const bits = [];
    if (e.track_breaks) bits.push(`Track ${e.track_breaks}`);
    if (e.gun_breaks) bits.push(`Gun ${e.gun_breaks}`);
    if (e.fires) bits.push(`Fire ${e.fires}`);
    if (e.flips) bits.push(`Flip ${e.flips}`);
    return bits.length ? bits.join(', ') : '–';
  };
  const utilText = name => {
    const d = deploy[name], ct = compTriggers[name];
    const parts = [];
    if (d) parts.push(...Object.entries(d).map(([k, v]) => `${depLabel[k] ?? k} ${v}`));
    if (ct) parts.push(...Object.entries(ct).map(([k, v]) => `${k} ${v}×`));
    return parts.length ? parts.join(', ') : '–';
  };
  const dcSet = new Map(dcs.map(d => [d.player, d.t]));
  const rows = allPlayers.filter(p => pings[p.name] || events[p.name] || deploy[p.name] || dcSet.has(p.name) || cueFires.has(p.name) || compTriggers[p.name]);
  const summaryBits = [];
  if (myPing) summaryBits.push(`Your ping averaged ${Math.round(myPing.avg)} ms (${myPing.min}–${myPing.max} ms)`);
  if (disp) summaryBits.push(`Your dispersion avg ${disp.avg.toFixed(2)} (min ${disp.min.toFixed(2)})`);
  if (zones.length) summaryBits.push(`${zones.length} zone ${zones.length === 1 ? 'use' : 'uses'}`);
  if (callouts.length) summaryBits.push(`${callouts.length} ping ${callouts.length === 1 ? 'callout' : 'callouts'}`);
  if (blockedCount) summaryBits.push(`${blockedCount} blocked/bounced ${blockedCount === 1 ? 'shot' : 'shots'}`);
  if (capture && (most(capture.ours) || most(capture.theirs))) summaryBits.push(`base capture ${OURS} ${most(capture.ours)}%, enemy team ${most(capture.theirs)}%`);
  if (dcs.length) summaryBits.push(`${dcs.length} mid-match ${dcs.length === 1 ? 'disconnect' : 'disconnects'}`);
  const who = name => { const s = el('span'); s.textContent = name ?? ''; return s; };
  return card({ eyebrow: 'Telemetry', title: 'Ping, spotting and match events', cls: 'mv-wide', summary: summaryBits.join(' · ') || null },
    hpChart ? el('div', { class: 'tel-chart' }, el('div', { class: 'eyebrow sub' }, 'Team health pool'), legend([['ally', OURS, 'line'], ['enemy', 'Enemy team', 'line']]), hpChart) : null,
    (zones.length || callouts.length || dcs.length) ? el('div', { class: 'chips tel-events' },
      zones.map(z => el('span', { class: 'chip text', title: `Zone used at ${clock(z.t)}` }, `${zoneLabel[z.kind] ?? z.kind} zone · ${clock(z.t)}`)),
      callouts.slice(0, 12).map(c => el('span', { class: 'chip text', title: c.player ? `${c.player} at ${clock(c.t)}` : clock(c.t) }, `${pingLabel(c.tag)} · ${clock(c.t)}`)),
      dcs.map(d => el('span', { class: 'chip text tel-dc', title: `${d.player} disconnected while alive at ${clock(d.t)}` }, 'DC: ', who(d.player), ` · ${clock(d.t)}`))) : null,
    rows.length ? table([
      { head: 'Player', cell: p => {
        const tm = titles[p.name], tagText = tm?.mastery ? `L${tm.mastery}` : null;
        return el('span', {}, who(p.name), tel.clans?.[p.name] ? el('small', { class: 'few' }, ` [${tel.clans[p.name]}]`) : null, tagText ? el('small', { class: 'few', title: tm.title ?? 'Mastery' }, ` ${tagText}`) : null,
          dcSet.has(p.name) ? el('small', { class: 'few' }, ` left ${clock(dcSet.get(p.name))}`) : null);
      } },
      { head: 'Tank', cell: p => p.tank },
      { head: 'Ping', num: true, cell: p => pings[p.name] ? `${Math.round(pings[p.name].avg)} ms` : '–' },
      { head: 'Spotted', num: true, cell: p => { const e = events[p.name]; return !e ? '–' : `${clock(e.spotted_s)}${e.alive_s ? ` (${pct(e.spotted_s / e.alive_s)})` : ''}`; } },
      { head: '1st spot', num: true, cell: p => events[p.name]?.first_spotted_s != null ? clock(events[p.name].first_spotted_s) : '–' },
      { head: 'Shots', num: true, cell: p => cueFires.has(p.name) ? num(cueFires.get(p.name)) : events[p.name] ? num(events[p.name].reloads) : '–' },
      { head: 'Ability', num: true, cell: p => tel.energy?.[p.name] ? num(tel.energy[p.name].casts.length) : '–' },
      { head: 'Placed / triggers', cell: p => utilText(p.name) },
      { head: 'Modules', cell: p => events[p.name] ? mods(events[p.name]) : '–' },
    ], rows, { mark: p => p.me, dense: true }) : null,
    note('Ping comes from the replay\'s compressed ping (4 ms steps). Shots count exact firing cues (Vehicle.Fire, including yours) when available, otherwise reloads started. Ability uses are the times a tank\'s energy paid for one. Spotting and module breaks come from replicated tag changes; the game doesn\'t send your own the same way. Placed / triggers counts deployed abilities (an Ark bush use plants several) and component cue triggers.'));
}

// Your build in this match, as the replay shows it.
// Stats the replay reports for each tank, against the GameData base. Lower is better for these.
const STAT = { MaxHealth: ['Health', 0], MaxReverseSpeed: ['Reverse speed', 0], AccelerationTime: ['Acceleration time', 1], ReloadTime: ['Reload', 1], IntraClipReloadTime: ['Reload between shells', 1],
  AbilityCost: ['Ability cost', 1], ShellDamage: ['Shell damage', 0], ShellPenetration: ['Penetration', 0], HullTraverseSpeed: ['Hull traverse', 0], TurretTraverseSpeed: ['Turret traverse', 0],
  GunTraverseSpeed: ['Gun traverse', 0], ShellVelocity: ['Shell speed', 0], CamoPercentage: ['Camouflage', 0],
  BaseDispersionPenalty: ['Aiming spread', 1], DispersionReductionSpeed: ['Aim speed', 0], PreciseDispersionTime: ['Time to precision aim', 1], MovementDispersionPenalty: ['Spread from driving', 1],
  HullTraverseDispersionPenalty: ['Spread from turning the hull', 1], TurretTraverseDispersionPenalty: ['Spread from turning the turret', 1], FiringDispersionPenalty: ['Spread from firing', 1],
  GunMaxDepression: ['Gun depression', 0], ShellSwapTime: ['Shell swap', 1], SecondaryShells: ['Second shell type, starting count', 0], TertiaryShells: ['Third shell type, starting count', 0], MaxStrafingSpeed: ['Sideways speed', 0],
  AbilityCooldown: ['Ability cooldown', 1], InitialAbilityResource: ['Starting energy', 0], DamageDealtEnergy: ['Energy per damage dealt', 0], DamageTakenEnergy: ['Energy per damage taken', 0], BounceEnergy: ['Energy per bounce', 0],
  SpottingAssistEnergy: ['Energy per spotting assist', 0], TrackingAssistEnergy: ['Energy per tracking assist', 0] };
const round1 = v => v == null ? '–' : Number.isInteger(v) ? String(v) : String(Math.abs(v) < 1 ? +v.toPrecision(3) : Math.round(v * 100) / 100);
function effectiveBuildCard(P, me, catalog) {
  const list = P.filter(p => p.bld && Object.keys(p.bld).length);
  if (!list.length) return null;
  const first = list.find(p => p.me) ?? list.find(p => me && p.team === me.team) ?? list[0];
  const body = el('div', { class: 'mv-eff' }), pick = el('select', { 'aria-label': 'Tank', onchange: e => show(list.find(p => p.name === e.target.value)) });
  for (const p of list) pick.append(el('option', { value: p.name, selected: p === first }, `${p.me ? YOU : p.name} · ${p.tank}${p.me ? '' : p.team === me?.team ? ' (team)' : ' (enemy)'}`));
  const show = p => {
    const rows = Object.entries(p.bld).filter(([k, [now, base]]) => STAT[k] && (now || base)).map(([k, [now, base]]) => ({ k, now, base, d: base ? (now - base) / base : now ? 1 : 0 }));
    const changed = rows.filter(r => Math.abs(r.d) >= 0.005).length;
    body.replaceChildren(table([{ head: 'Stat', cell: r => STAT[r.k][0] }, { head: 'Base', num: true, cell: r => round1(r.base) }, { head: 'Effective', num: true, cell: r => round1(r.now) },
      { head: 'Change', num: true, cell: r => { if (Math.abs(r.d) < 0.005) return '–'; const better = (r.d > 0) !== (STAT[r.k][1] === 1); return el('span', { class: `mv-delta ${better ? 'up' : 'down'}` }, `${r.d > 0 ? '▲' : '▼'} ${r.base ? `${Math.abs(Math.round(r.d * 1000) / 10)}%` : `+${round1(r.now)}`}`); } }], rows, { dense: true }),
    p.points.some(x => x.points) ? el('div', { class: 'mv-tc-group' }, el('div', { class: 'eyebrow' }, 'Talent points'), el('div', { class: 'mv-parts' }, p.points.filter(x => x.points).map(x => el('span', { class: 'mv-part' }, x.name, el('b', { class: 'num' }, `${x.points}/${x.max}`)))), note('Worked out from the difference between base and effective stats, and only shown when exactly one answer fits. Talents that change none of these stats aren\'t listed.')) : '',
    note(`${changed ? `${changed} of ${rows.length} stats differ from the tank's base` : 'Every stat matches the tank\'s base'}. Values are as the replay sent them when the tank spawned (talents, components and shells included). Green is better for the tank, red worse.`));
  };
  show(first);
  return card({ eyebrow: 'Loadout', title: 'Effective build', summary: 'What each tank actually had in the match, against its GameData base.' }, el('div', { class: 'mv-eff-pick' }, pick), body);
}

// Per tank: time in each state while seen, gun and energy use. The replay sends enemy tags only while that tank is seen.
function stateCard(P, tel, end, me) {
  const rows = P.filter(p => p.rest?.seen > 5 || p.en || p.ammo);
  if (!rows.length) return null;
  const share = (p, k) => p.rest?.seen > 5 ? pct(p.rest[k] / p.rest.seen) : '–';
  const reloading = p => { if (!p.ammo?.reload?.length) return '–'; const stop = p.died ?? end; const span = Math.max(1, stop - (tel.clock?.t0 ?? 0)); return pct(Math.min(1, p.ammo.reload.reduce((a, [x, y]) => a + Math.max(0, Math.min(y, stop) - Math.max(x, 0)), 0) / span)); };
  const crits = tel.cue_log?.crits ?? {};
  const mark = p => p.me;
  const cols = [{ head: 'Player', cell: p => p.me ? YOU : p.name }, { head: 'Tank', cell: p => p.tank }, { head: 'Seen', num: true, cell: p => p.rest?.seen > 5 ? clock(p.rest.seen) : '–' },
    ...[['bush', 'Bush'], ['still', 'Still'], ['precise', 'Precision'], ['fast', 'Over 40 km/h'], ['air', 'Airborne']].map(([k, head]) => ({ head, num: true, cell: p => share(p, k) })),
    { head: 'Reloading', num: true, cell: reloading }, { head: 'Casts', num: true, cell: p => p.en ? p.en.casts.length : '–' },
    { head: 'Energy used', num: true, cell: p => p.en?.max ? pct(Math.min(1, p.en.spent / p.en.max)) : '–' }, { head: 'Modules broken', num: true, cell: p => tel.cue_log ? Object.values(crits[p.name] ?? {}).reduce((a, b) => a + b, 0) : '–' }];
  const mine = rows.filter(p => me && p.team === me.team), theirs = rows.filter(p => !me || p.team !== me.team);
  return card({ eyebrow: 'Replay states', title: 'Time in state, energy and guns', cls: 'mv-wide', summary: 'Share of the time each tank was seen. Energy used is the energy its casts spent, as a share of its maximum.' },
    table(cols, mine, { mark, dense: true }), theirs.length ? table(cols, theirs, { dense: true }) : null,
    note('Your team\'s tags arrive all match; an enemy shows only while seen, and a tank in a bush is not seen, so enemy bush time is a floor. Casts are inferred from drops in the ability energy bar.'));
}

function buildCard(l, me, catalog) {
  if (!l) return null;
  // Talent keys come without the tank; the catalog keys them by codename, so find it by name.
  const tank = catalog && Object.entries(catalog.tanks ?? {}).find(([, v]) => v.name === me?.tank)?.[0];
  const icon = (kind, key, name) => !catalog ? null : kind === 'talents' ? (tank ? picture('talents', catalog.talents[`${tank}.${key}`]?.id, name) : null) : picture(kind, catalog[kind]?.[key]?.id, name);
  const chips = (kind, list) => el('div', { class: 'chips' }, list.map(x => el('span', { class: 'chip' }, icon(kind, x.key, x.name), x.name)));
  const row = (label, body) => el('div', { class: 'build-row' }, el('div', { class: 'eyebrow' }, label), body);
  const b = l.matched_build;
  return card({ eyebrow: 'Loadout', title: YOU === 'You' ? 'Your build' : `${YOU}'s build`, summary: YOU !== 'You' ? null : b ? `Matches your saved build ${b.name}.` : 'Not a saved build. Save it from Tyr\'s loadout screen to track how it does.' },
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
  const group = (p, i) => i && sorted[i - 1].team === p.team ? null : me ? (p.team === me.team ? OURS : 'Enemy team') : `Team ${p.team === 0 ? 'A' : 'B'}`;
  const badge = () => el('span', { class: 'mv-est', title: 'Matched on time and amount; the replay does not state it' }, 'estimated');
  const capped = (items, make, cap, what) => {
    const box = el('div'); let all = false;
    const draw = () => box.replaceChildren(el('ol', { class: 'mv-chain' }, (all ? items : items.slice(0, cap)).map(make)),
      ...(items.length > cap ? [el('button', { class: 'act ghost small', type: 'button', onclick: () => { all = !all; draw(); } }, all ? `Show first ${cap}` : `Show all ${items.length} ${what}`)] : []));
    draw(); return box;
  };
  const row = (t, kids, key) => el('li', { class: 'mv-chain-row', tabindex: 0, title: 'Jump to this moment on the map', onclick: () => jump(Math.max(0, t - 2)),
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(Math.max(0, t - 2)); } } }, el('span', { class: 'num' }, clock(t)), el('span', { class: 'mv-chain-text' }, kids), badge());
  const mi = me && info(me);
  const tiles = mi ? el('div', { class: 'tiles mv-spottiles' }, tile('Your spotting assist', num(me.assist), 'from the scoreboard'), tile('Enemies you spotted', num(mi.spots), 'estimated'),
    tile('Hits you set up', num(mi.assisted_hits), mi.assisted_damage != null ? `${num(mi.assisted_damage)} damage, estimated` : null), tile('Time you were spotted', 'not in replay', 'the recorder has no timeline')) : null;
  const hasZoneAssist = sorted.some(p => (info(p)?.zone_assist ?? 0) > 0);
  const table1 = table([
    { head: 'Player', cell: p => el('span', {}, text(p.me ? YOU : p.name), tel?.clans?.[p.name] ? el('small', { class: 'few' }, ` [${tel.clans[p.name]}]`) : null, el('small', { class: 'few' }, ` ${p.tank}`), blind.has(p.name) ? el('small', { class: 'few', title: 'No tag data for this player, so their spotting is unknown' }, ' no data') : null) },
    { head: 'Spotting assist', num: true, cell: p => num(p.assist) },
    { head: 'Time spotted', num: true, cell: p => { const i = info(p); return i?.spotted_s != null ? `${clock(i.spotted_s)}${i.spotted_count != null ? ` (${i.spotted_count}×)` : ''}` : p.me ? 'not in replay' : '–'; } },
    { head: 'Enemies spotted (est.)', num: true, cell: p => num(info(p)?.spots) },
    { head: 'Assist: spot bonus (est.)', num: true, cell: p => num(info(p)?.spot_bonus) },
    ...(hasZoneAssist ? [{ head: 'Assist: zone capture (est.)', num: true, cell: p => num(info(p)?.zone_assist) }] : []),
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
  el('p', { class: 'mv-takeaway' }, 'How to read this: the game keeps one assist number (AssistDamage). This page splits it into a flat spotting bonus (paid when an enemy becomes spotted), a flat 200 bonus for capturing a supply zone, and a share of the damage your allies deal to a target you had spotted. The links between names are matched on time and amount, so they are estimates, not something the replay states. The recorder\'s own spotted state is not in the replay.'));
}

// Elevation & vertical separation analysis derived from (x, y, z) positions at each hit.
function verticalCard(P, hits, elev, me, orientAt, jump) {
  const byName = new Map(P.map(p => [p.name, p]));
  const rows = [];
  for (const h of hits) {
    if (!h.src || !h.victim) continue;
    const src = byName.get(h.src), vic = byName.get(h.victim);
    if (!src || !vic) continue;
    const sz = orientAt(src, h.t)?.z, vz = orientAt(vic, h.t)?.z;
    if (sz == null || vz == null) continue;
    rows.push({ h, src, vic, dz: +(sz - vz).toFixed(1) });
  }
  if (!elev?.points?.length && !rows.length) return null;
  const mine = me ? rows.filter(x => x.src.name === me.name) : [];
  const high = mine.filter(x => x.dz > 2).length, level = mine.filter(x => Math.abs(x.dz) <= 2).length, low = mine.filter(x => x.dz < -2).length;
  const avgDz = mine.length ? mine.reduce((a, x) => a + x.dz, 0) / mine.length : null;
  const big = rows.length ? rows.reduce((a, b) => Math.abs(b.dz) > Math.abs(a.dz) ? b : a) : null;
  const summary = elev ? `Map elevation spanned ${Math.round(elev.z_min)} m to ${Math.round(elev.z_max)} m (${Math.round(elev.z_max - elev.z_min)} m relief).` : 'Vertical separation measured from tank altitudes at each hit.';
  return card({ eyebrow: '3D elevation', title: 'Vertical separation', summary },
    el('div', { class: 'tiles' },
      elev ? tile('Vertical span', `${Math.round(elev.z_max - elev.z_min)} m`, `${Math.round(elev.z_min)}–${Math.round(elev.z_max)} m`) : null,
      tile('Your avg Δz (dealt)', avgDz != null ? `${avgDz >= 0 ? '+' : ''}${avgDz.toFixed(1)} m` : '–', mine.length ? `from ${mine.length} hits` : 'no hits w/ Z'),
      tile('High / level / low', mine.length ? `${high} / ${level} / ${low}` : '–', 'hits >+2 m, ±2 m, <−2 m'),
      big ? tile('Biggest Δz hit', `${big.dz >= 0 ? '+' : ''}${big.dz.toFixed(1)} m`, `${big.src.tank} → ${big.vic.tank} at ${clock(big.h.t)}`) : null),
    mine.length ? hbars([
      { label: 'High ground (>+2 m)', value: high, text: `${high} (${pct(high / mine.length)})`, cls: 'ally' },
      { label: 'Level (±2 m)', value: level, text: `${level} (${pct(level / mine.length)})`, cls: 'me' },
      { label: 'Low ground (<−2 m)', value: low, text: `${low} (${pct(low / mine.length)})`, cls: 'enemy' },
    ]) : null,
    note('Toggle "Depth map" on the replay viewer to shade terrain elevation directly from tank positions driven in this match. Negative Δz means firing uphill; positive means firing downhill.'));
}

function armorCard(shots, me, P, catalog) {
  if (!shots.some(s => s.impact)) return card({ eyebrow: 'Armor', title: 'Where shots landed', cls: 'mv-wide' }, el('p', { class: 'few' }, 'No shells with a placed impact in this match.'));
  return card({ eyebrow: 'Armor · real GLB plates', title: 'Where shots landed', cls: 'mv-wide',
    summary: 'The real armor model of the tank that was shot, shaded by plate thickness (mm) or vs. shooter penetration (HE = 45 mm). Click any shot in the list to inspect its exact incoming angle.' }, matchArmor3d(shots, me, P, catalog));
}
// 3D armor model for this match: true mm colors by default, shell penetration check (HE = 45 mm), and clickable shot inspector.
function matchArmor3d(shots, me, P, catalog) {
  const byName = new Map(P.map(p => [p.name, p]));
  const tankOf = name => byName.get(name)?.tank ?? null;
  const sets = [['all', 'Everyone', () => true], ['onme', 'Shots on you', s => me && s.targetTank === me.name], ['byme', 'Your shots', s => me && s.by === me.name]];
  const modes = [['plate', 'Armor mm'], ['imp', 'Impacts'], ['hit', 'Pens'], ['bounce', 'Bounces']];
  let pick = me ? 'onme' : 'all', tank = null, shadeMode = 'plate', shooterCode = '', shellName = 'Standard', selectedShot = null;
  const holder = el('div', { class: 'mv-armor3d-wrap' });
  const draw = () => {
    const f = sets.find(x => x[0] === pick)[2];
    let all = shots.filter(s => s.impact && s.targetTank && (s.outcome === 'hit' || s.outcome === 'deflect') && f(s));
    if (!all.length && pick === 'onme') {
      const any = shots.filter(s => s.impact && s.targetTank && (s.outcome === 'hit' || s.outcome === 'deflect'));
      if (any.length) { pick = 'all'; all = any; }
    }
    const counts = new Map(); for (const s of all) counts.set(s.targetTank, (counts.get(s.targetTank) ?? 0) + 1);
    const tanks = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
    if (!tanks.includes(tank)) { tank = tanks.includes(me?.name) && pick !== 'byme' ? me.name : tanks[0] ?? null; selectedShot = null; }
    const mine = all.filter(s => s.targetTank === tank);
    const cells = new Map(), dots = [];
    for (const s of mine) {
      const part = s.impact.trackHit ? 'lower' : (s.impact.part || 'hull'), k = `${part}|${s.impact.zone}`;
      const c = cells.get(k) ?? cells.set(k, { part, zone: s.impact.zone, hits: 0, bounces: 0 }).get(k);
      if (s.outcome === 'hit') c.hits++; else c.bounces++;
      dots.push({ part, zone: s.impact.zone, outcome: s.outcome });
    }
    const penInfo = shooterCode && catalog ? shellPen(catalog, shooterCode, shellName) : selectedShot?.shooter && catalog ? shellPen(catalog, selectedShot.shooter.code ?? selectedShot.shooter.tank, selectedShot.ammo ?? 'Standard') : {};
    const shooterChoices = catalog?.tanks ? Object.entries(catalog.tanks).filter(([, t]) => t.stats?.ShellPenetration).sort((a, b) => a[1].name.localeCompare(b[1].name)) : [];
    const shellChoices = catalog?.ammo ? Object.values(catalog.ammo).filter(a => a.selectable && a.modifiers).map(a => a.name) : ['Standard'];
    if (!shellChoices.includes('Standard')) shellChoices.unshift('Standard');
    const selImp = selectedShot?.impact;
    const selRelRad = ((selImp?.rel ?? 0) * Math.PI) / 180;
    const viewer3d = mine.length ? armorTank3d({
      tank: tankOf(tank), cells: [...cells.values()], dots, mode: shadeMode,
      label: tankOf(tank) ?? tank, width: 580, height: 420,
      hilite: selImp ? { part: selImp.trackHit ? 'lower' : (selImp.part || 'hull'), zone: selImp.zone } : null,
      yaw: selImp ? (180 + (selImp.rel ?? 0) + ((selImp.rel ?? 0) >= 0 ? -20 : 20)) : 145,
      pitch: selImp ? clamp(18 + (selImp.dz ?? 0) * 0.9, 8, 52) : 24,
      pen: penInfo.pen ?? null, penLabel: penInfo.penLabel ?? '',
      shotFrom: selImp ? [Math.sin(selRelRad), Math.cos(selRelRad), selImp.dz != null && selectedShot.dist_m ? clamp(selImp.dz / selectedShot.dist_m, -0.6, 0.8) : 0.04] : null, struckUp: selImp?.relH ?? null, struckAt: selImp?.spot ?? null,
      tracer: selImp ? { outcome: selectedShot.outcome, progress: 1 } : null,
    }) : null;
    const shotRows = mine.slice().sort((a, b) => a.end - b.end);
    holder.replaceChildren(
      el('div', { class: 'armor-controls' },
        segmented('Shells', sets.filter(x => me || x[0] === 'all').map(x => [x[0], x[1]]), pick, k => { pick = k; draw(); }, { small: true }),
        tanks.length > 1 ? el('select', { 'aria-label': 'Tank', onchange: e => { tank = e.target.value; selectedShot = null; draw(); } }, tanks.map(t => el('option', { value: t, selected: t === tank }, `${t === me?.name ? YOU : t} (${tankOf(t) ?? '?'}) · ${counts.get(t)} shells`))) : null,
        segmented('Shade', modes, shadeMode, k => { shadeMode = k; draw(); }, { small: true }),
        shooterChoices.length ? el('span', { class: 'armor-pen' },
          el('select', { 'aria-label': 'Check penetration against', onchange: e => { shooterCode = e.target.value; selectedShot = null; draw(); } },
            el('option', { value: '' }, 'Check pen: off'),
            shooterChoices.map(([code, t]) => el('option', { value: code, selected: code === shooterCode }, `${t.name} · ${t.stats.ShellPenetration} mm`))),
          shooterCode ? el('select', { 'aria-label': 'Shell', onchange: e => { shellName = e.target.value; draw(); } },
            shellChoices.map(n => el('option', { value: n, selected: n === shellName }, /high\s*explosive/i.test(n) ? `${n} (45 mm pen)` : n))) : null) : null),
      mine.length ? el('div', { class: 'mv-armor-grid' },
        el('div', { class: 'mv-armor3d' },
          viewer3d,
          el('div', { class: 'armor-key' },
            shadeMode === 'plate' && !penInfo.pen ? el('span', {}, 'Thin', el('i', { class: 'armor-ramp' }), 'Thick (mm)') : null,
            el('span', {}, el('i', { style: 'background:#f87171' }), 'penetrated'),
            el('span', {}, el('i', { style: 'background:#fbbf24' }), 'bounced'),
            el('span', { class: 'dim' }, 'Hover any plate for exact mm · drag to turn · scroll to zoom'))),
        el('div', { class: 'mv-armor-list' },
          el('div', { class: 'eyebrow sub' }, `Placed shells (${shotRows.length}) — click to inspect`),
          el('div', { class: 'mv-armor-shots' }, shotRows.map(s => {
            const active = s === selectedShot;
            const shP = s.shooter ? `${s.shooter.me ? YOU : s.shooter.tank}` : '?';
            const shPen = s.shooter && catalog ? shellPen(catalog, s.shooter.code ?? s.shooter.tank, s.ammo ?? 'Standard') : {};
            return el('button', {
              type: 'button',
              class: `mv-ashot ${s.outcome}${active ? ' is-on' : ''}`,
              onclick: () => { selectedShot = active ? null : s; draw(); },
            },
              el('span', { class: 'num' }, clock(s.end)),
              el('span', { class: `mv-pop-badge ${s.outcome}` }, s.outcome === 'deflect' ? 'BOUNCE' : 'PEN'),
              el('b', {}, s.impact.label),
              el('small', {}, `${shP} · ${shPen.isHe ? 'HE 50mm' : (s.ammo ?? 'Std')} · ${s.impact.plateAngle}°${s.hit?.amount ? ` · −${num(s.hit.amount)}` : ''}`));
          })))) : el('p', { class: 'few' }, 'No placed shells in this group.'));
  };
  draw();
  return holder;
}

// Per-match heatmaps (Time spent, Deaths, Damage taken, Damage dealt, Teams met) on this match's map.
function matchHeatmapsCard(m, P, r, hits, image, C, teamSide, me) {
  let layer = 'time', who = 'all';
  const routes = P.map(p => p.track.map(q => [q[1], q[2]]));
  const allPoints = [...routes.flat(), ...m.deaths.filter(d => d.x != null).map(d => [d.x, d.y])];
  const canvas = el('canvas', { class: 'mv-hm-canvas', role: 'img', 'aria-label': `Match heatmap for ${m.map ?? 'map'}` });
  const keyBox = el('div', { class: 'armor-key' });
  const renderHm = () => {
    const p = plot(canvas, allPoints, m.fit, image, { w: 680, h: 680, ratio: Math.min(2, devicePixelRatio || 1) });
    drawRoutes(p, routes.filter((_, i) => who === 'all' || P[i].side === who));
    const keepP = pl => !pl ? false : who === 'all' || pl.side === who;
    const byName = new Map(P.map(x => [x.name, x]));
    if (layer === 'time') {
      const pts = [];
      for (const pl of P) if (keepP(pl)) for (const q of pl.track) pts.push([q[1], q[2], 1]);
      drawHeat(p, pts, 1500);
      keyBox.replaceChildren(el('span', { class: 'dim' }, 'Brighter spots show where the selected tanks spent the most time during this match.'));
    } else if (layer === 'deaths') {
      const ds = m.deaths.filter(d => d.x != null && keepP(byName.get(d.victim)));
      drawHeat(p, ds.map(d => [d.x, d.y, 1]), 2200);
      if (p.pictured) drawSquares(p, m.fit);
      for (const d of ds) { const [x, y] = p.at(d.x, d.y); const pl = byName.get(d.victim); if (pl?.me) dot(p.g, x, y, 7, C.me); else cross(p.g, x, y, 5.5, pl ? C[pl.side] : '#fff'); }
      keyBox.replaceChildren(el('span', { class: 'dim' }, `${ds.length} death${ds.length === 1 ? '' : 's'} shown on ${m.map ?? 'this map'}.`));
    } else if (layer === 'taken') {
      const hs = hits.filter(h => h.x != null && keepP(byName.get(h.victim)));
      drawHeat(p, hs.map(h => [h.x, h.y, h.amount]), 1600);
      if (p.pictured) drawSquares(p, m.fit);
      for (const h of hs) { const [x, y] = p.at(h.x, h.y); const pl = byName.get(h.victim); dot(p.g, x, y, 3 + Math.min(5, h.amount / 180), pl ? C[pl.side] : C.enemy); }
      keyBox.replaceChildren(el('span', { class: 'dim' }, `${hs.length} hit${hs.length === 1 ? '' : 's'} taken shown, weighted by damage.`));
    } else if (layer === 'dealt') {
      const hs = hits.filter(h => h.src && keepP(byName.get(h.src)));
      const pts = hs.map(h => {
        const sp = h.fromXY ?? null;
        return sp ? [sp[0], sp[1], h.amount] : h.x != null ? [h.x, h.y, h.amount] : null;
      }).filter(Boolean);
      drawHeat(p, pts, 1600);
      if (p.pictured) drawSquares(p, m.fit);
      for (const [x, y, amt] of pts) { const [px, py] = p.at(x, y); dot(p.g, px, py, 3 + Math.min(5, amt / 180), C.ally); }
      keyBox.replaceChildren(el('span', { class: 'dim' }, `${pts.length} traced damage event${pts.length === 1 ? '' : 's'} shown.`));
    } else if (layer === 'met') {
      drawHeat(p, (r.contacts ?? []).map(c => [c[1], c[2], 1]), 1800);
      if (p.pictured) drawSquares(p, m.fit);
      keyBox.replaceChildren(el('span', { class: 'dim' }, 'Areas where opposing tanks came within 150 m of each other in this match.'));
    }
    if (p.pictured && layer === 'time') drawSquares(p, m.fit);
    void teamSide; void me;
  };
  const node = card({ eyebrow: 'This match · map heatmaps', title: `${m.map ?? 'Map'} heatmaps`, cls: 'mv-wide',
    summary: 'Density heatmaps built strictly from this single match\'s replay.' },
    el('div', { class: 'armor-controls' },
      segmented('Layer', [['time', 'Time spent'], ['deaths', 'Deaths'], ['taken', 'Damage taken'], ['dealt', 'Damage dealt'], ['met', 'Teams met']], layer, v => { layer = v; renderHm(); }, { small: true }),
      layer !== 'met' ? segmented('Whose', [['all', 'Everyone'], ['me', YOU], ['ally', OURS], ['enemy', 'Enemies']], who, v => { who = v; renderHm(); }, { small: true }) : null),
    el('div', { class: 'mv-hm-wrap' }, canvas, keyBox));
  requestAnimationFrame(renderHm);
  return node;
}

// Separate shot accuracy & incoming non-connecting fire. Clean scoreboard stats stay untouched.
function shotsCard(P, shots, me) {
  if (!shots.length) return null;
  const stats = new Map(P.map(p => [p.name, { p, fired: 0, hits: 0, deflected: 0, missed: 0, inMissed: 0, inDeflected: 0 }]));
  for (const s of shots) {
    if (s.by && stats.has(s.by)) {
      const e = stats.get(s.by); e.fired++;
      if (s.outcome === 'hit') e.hits++; else if (s.outcome === 'deflect') e.deflected++; else e.missed++;
    }
    if (s.targetTank && stats.has(s.targetTank)) {
      const t = stats.get(s.targetTank);
      if (s.outcome === 'deflect') t.inDeflected++; else if (s.outcome === 'miss') t.inMissed++;
    }
  }
  const rows = [...stats.values()].filter(x => x.fired || x.inMissed || x.inDeflected)
    .sort((a, b) => (b.fired + b.inMissed + b.inDeflected) - (a.fired + a.inMissed + a.inDeflected));
  if (!rows.length) return null;
  const nm = p => p.me ? YOU : p.name;
  // Individual armor panel breakdown (Turret front/side/rear, Hull front/side/rear, Tracks / lower) from 3D height, turret/hull angle & track cues.
  const zoneMap = new Map();
  for (const s of shots) {
    if (!s.impact) continue;
    const key = s.impact.trackHit ? 'Tracks' : (s.impact.panel ?? s.impact.zone);
    if (!zoneMap.has(key)) zoneMap.set(key, { zone: key, hits: 0, bounces: 0, mineHits: 0, mineBounces: 0 });
    const z = zoneMap.get(key);
    const onMe = me && s.targetTank === me.name;
    if (s.outcome === 'hit') { z.hits++; if (onMe) z.mineHits++; }
    else if (s.outcome === 'deflect') { z.bounces++; if (onMe) z.mineBounces++; }
  }
  const zoneRows = [...zoneMap.values()].filter(z => z.hits || z.bounces).sort((a, b) => (b.hits + b.bounces) - (a.hits + a.bounces));
  return card({ eyebrow: 'Estimated, kept apart from the scoreboard', title: 'Shots fired and incoming fire', cls: 'mv-wide',
    summary: `Based on ${shots.length} shells the server sent to your game (${shots.filter(s => s.outcome === 'hit').length} hit, ${shots.filter(s => s.outcome === 'deflect').length} deflected/blocked, ${shots.filter(s => s.outcome === 'miss').length} missed). Your scoreboard numbers are not changed by any of this.` },
    table([
      { head: 'Player', cell: x => el('span', {}, nm(x.p), el('small', { class: 'few' }, ` ${x.p.tank}`)) },
      { head: 'Fired', num: true, cell: x => num(x.fired) },
      { head: 'Connected', num: true, cell: x => num(x.hits) },
      { head: 'Deflected out', num: true, cell: x => num(x.deflected) },
      { head: 'Missed out', num: true, cell: x => num(x.missed) },
      { head: 'Incoming deflected', num: true, cell: x => num(x.inDeflected) },
      { head: 'Incoming missed near', num: true, cell: x => num(x.inMissed) },
    ], rows, { mark: x => x.p.me, dense: true }),
    zoneRows.length ? [
      el('div', { class: 'eyebrow sub' }, 'Where shots hit vs. bounced (by armor panel: 3D impact height + turret/hull angle + track cues)'),
      table([
        { head: 'Armor panel', cell: z => z.zone },
        { head: 'Hits (all)', num: true, cell: z => num(z.hits) },
        { head: 'Bounced (all)', num: true, cell: z => num(z.bounces) },
        { head: 'Bounce rate', num: true, cell: z => pct(z.bounces / Math.max(1, z.hits + z.bounces)) },
        { head: 'Hits on you', num: true, cell: z => num(z.mineHits) },
        { head: 'Bounced off you', num: true, cell: z => num(z.mineBounces) },
      ], zoneRows, { dense: true }),
    ] : null,
    note('Turret vs. Hull vs. Tracks/lower is estimated from the shell\'s 3D impact height above the tank origin (using turret angle for turret hits and hull angle for hull hits); Track cues confirm exact track strikes. Replays don\'t store exact armor-plate IDs, so treat this as directional armor feedback.'));
}

function trajectoryCard(sa) {
  if (!sa?.total) return null;
  const ov = sa.overall ?? {};
  const cols = [
    { head: 'Group', cell: r => r.label },
    { head: 'Fired', num: true, cell: r => num(r.fired) },
    { head: 'Hit', num: true, cell: r => `${num(r.hits)} (${pct(r.hit_rate)})` },
    { head: 'Bounced', num: true, cell: r => `${num(r.bounces)}${r.bounce_on_target != null ? ` (${pct(r.bounce_on_target)})` : ''}` },
    { head: 'Missed', num: true, cell: r => num(r.misses) },
    { head: 'Avg range', num: true, cell: r => r.avg_dist_m != null ? `${r.avg_dist_m} m` : '–' },
    { head: 'Avg speed', num: true, cell: r => r.avg_speed != null ? `${r.avg_speed} m/s` : '–' },
  ];
  const extras = [
    sa.mines?.count ? `${sa.mines.count} Sentinel mines` : null,
    sa.missiles?.count ? `${sa.missiles.count} missiles${sa.missiles.ks27 ? ` (${sa.missiles.ks27} KS27)` : ''}` : null,
    sa.clip_stats?.clip_size ? `Clip ${sa.clip_stats.clip_size} (${sa.clip_stats.empty_reloads} empty / ${sa.clip_stats.early_reloads} early reloads)` : null,
  ].filter(Boolean);
  return card({ eyebrow: '3D trajectory · holistic view', title: 'Ballistics, elevation, angle & context', cls: 'mv-wide',
    summary: `${sa.has_3d}/${sa.total} shells include full 3D position, speed & pitch; ${sa.exact_blocked} bounces matched directly to their shell actor.` + (extras.length ? ` Also tracked: ${extras.join(' · ')}.` : '') },
    el('div', { class: 'tiles four' },
      tile('Hit rate', pct(ov.hit_rate), `${ov.hits ?? 0} of ${ov.fired ?? 0}`),
      tile('Bounce rate', ov.bounce_on_target != null ? pct(ov.bounce_on_target) : '–', `${ov.bounces ?? 0} blocked/stopped`),
      tile('Over/under misses', String(sa.over_miss_count ?? 0), '≥3 m vertical gap in 3D'),
      tile('Exact blocked', String(sa.exact_blocked ?? 0), 'shell-matched RPC')),
    sa.insights?.length ? el('ul', { class: 'lessons' }, sa.insights.map(t => el('li', {}, t))) : null,
    sa.by_part?.length ? [el('div', { class: 'eyebrow sub' }, 'Turret vs. Hull vs. Tracks'), table(cols, sa.by_part, { dense: true })] : null,
    sa.by_panel?.length ? [el('div', { class: 'eyebrow sub' }, 'By individual armor panel'), table(cols, sa.by_panel, { dense: true })] : null,
    sa.by_elevation?.length ? [el('div', { class: 'eyebrow sub' }, 'By elevation'), table(cols, sa.by_elevation, { dense: true })] : null,
    sa.by_angle?.length ? [el('div', { class: 'eyebrow sub' }, 'By armor plate angle'), table(cols, sa.by_angle, { dense: true })] : null,
    sa.by_ammo?.length ? [el('div', { class: 'eyebrow sub' }, 'By shell type'), table(cols, sa.by_ammo, { dense: true })] : null,
    (sa.by_spotted?.length || sa.by_ally?.length) ? el('div', { class: 'two', style: 'margin-top:12px' },
      sa.by_spotted?.length ? el('div', {}, el('h3', {}, 'Spotted vs. unspotted'), table(cols.slice(0, 5), sa.by_spotted, { dense: true })) : null,
      sa.by_ally?.length ? el('div', {}, el('h3', {}, 'Near teammate vs. isolated'), table(cols.slice(0, 5), sa.by_ally, { dense: true })) : null) : null,
    sa.panel_elev?.length ? tableView([
      { head: 'Armor part', cell: r => r.part }, { head: 'Elevation', cell: r => r.elev },
      { head: 'Fired', num: true, cell: r => num(r.fired) }, { head: 'Hit %', num: true, cell: r => pct(r.hit_rate) },
      { head: 'Bounce %', num: true, cell: r => r.bounce_on_target != null ? pct(r.bounce_on_target) : '–' },
    ], sa.panel_elev, 'Armor part × elevation matrix') : null,
    sa.elev_range?.length ? tableView([
      { head: 'Elevation', cell: r => r.elev }, { head: 'Range', cell: r => r.range },
      { head: 'Fired', num: true, cell: r => num(r.fired) }, { head: 'Hit %', num: true, cell: r => pct(r.hit_rate) },
      { head: 'Bounce %', num: true, cell: r => r.bounce_on_target != null ? pct(r.bounce_on_target) : '–' },
    ], sa.elev_range, 'Elevation × range matrix') : null,
    note('Combines 3D shell trajectories, exact shell-level block RPCs, hull orientation, spotted state, and teammate spacing.'));
}

// Signature tank abilities: Arbalest Siege Shot damage, Fortis Mines (estimated), Terrapin Armored Shell duration.
function abilityImpactCard(ab, me) {
  if (!ab) return null;
  const siege = ab.siege ?? [], mines = ab.mines ?? [], terrapin = ab.terrapin ?? [];
  if (!siege.length && !mines.length && !terrapin.length) return null;
  const nm = r => el('span', {}, r.me ? YOU : r.player, el('small', { class: 'few' }, ` ${r.tank}`));
  const summaryBits = [];
  if (siege.length) {
    const sh = siege.reduce((a, r) => a + r.shots, 0), dmg = siege.reduce((a, r) => a + r.total_damage, 0);
    summaryBits.push(`Arbalest Siege: ${num(sh)} shot${sh === 1 ? '' : 's'}, ${num(dmg)} dmg`);
  }
  if (mines.length) {
    const dep = mines.reduce((a, r) => a + r.deployed, 0), dmg = mines.reduce((a, r) => a + r.est_damage, 0);
    summaryBits.push(`Fortis Mines: ${num(dep)} deployed, ~${num(dmg)} est. dmg`);
  }
  if (terrapin.length) {
    const casts = terrapin.reduce((a, r) => a + r.casts, 0), sec = terrapin.reduce((a, r) => a + (r.total_active_s ?? 0), 0);
    summaryBits.push(`Terrapin Shell: ${num(casts)} cast${casts === 1 ? '' : 's'}, ${sec.toFixed(1)} s active`);
  }
  const siegeEvents = siege.flatMap(r => (r.events ?? []).map(ev => ({ ...ev, by: r.me ? YOU : r.player })));
  const mineEvents = mines.flatMap(r => (r.events ?? []).map(ev => ({ ...ev, by: r.me ? YOU : r.player })));
  const terEvents = terrapin.flatMap(r => (r.casts_detail ?? []).map(ev => ({ ...ev, by: r.me ? YOU : r.player })));
  return card({ eyebrow: 'Signature abilities', title: 'Ability damage & duration', cls: 'mv-wide', summary: summaryBits.join(' · ') },
    siege.length ? [
      el('div', { class: 'eyebrow sub' }, 'Arbalest — Siege Shot'),
      table([
        { head: 'Player', cell: nm },
        { head: 'Windups', num: true, cell: r => num(r.windups) },
        { head: 'Boosts', num: true, cell: r => num(r.boosts) },
        { head: 'Cancels', num: true, cell: r => num(r.cancels) },
        { head: 'Shots', num: true, cell: r => num(r.shots) },
        { head: 'H / B / M', num: true, cell: r => `${num(r.hits)} / ${num(r.bounces)} / ${num(r.misses)}` },
        { head: 'Total dmg', num: true, cell: r => num(r.total_damage) },
        { head: 'Max hit', num: true, cell: r => r.max_hit ? num(r.max_hit) : '–' },
        { head: 'Avg dmg', num: true, cell: r => r.avg_damage != null ? num(r.avg_damage) : '–' },
        { head: 'Avg range', num: true, cell: r => r.avg_dist_m != null ? `${r.avg_dist_m} m` : '–' },
      ], siege, { mark: r => r.me, dense: true }),
      siegeEvents.length ? tableView([
        { head: 'Time', num: true, cell: ev => clock(ev.t) },
        { head: 'Shooter', cell: ev => ev.by },
        { head: 'Target', cell: ev => ev.target ? (me && ev.target === me.name ? YOU : ev.target) : '–' },
        { head: 'Result', cell: ev => ev.outcome === 'deflect' ? 'Bounced' : ev.outcome === 'hit' ? 'Hit' : 'Miss' },
        { head: 'Damage', num: true, cell: ev => ev.damage ? num(ev.damage) : '–' },
        { head: 'Siege bonus', num: true, cell: ev => `+${ev.bonus}%` },
        { head: 'Range', num: true, cell: ev => ev.dist_m != null ? `${ev.dist_m} m` : '–' },
        { head: 'Panel', cell: ev => ev.panel ?? '–' },
      ], siegeEvents.sort((a, b) => a.t - b.t), 'Each Siege shot') : null,
    ] : null,
    mines.length ? [
      el('div', { class: 'eyebrow sub' }, 'Fortis — Mines (estimated)'),
      table([
        { head: 'Player', cell: nm },
        { head: 'Casts', num: true, cell: r => num(r.casts) },
        { head: 'Deployed', num: true, cell: r => num(r.deployed) },
        { head: 'Est. hits', num: true, cell: r => num(r.est_hits) },
        { head: 'Track breaks', num: true, cell: r => num(r.track_breaks) },
        { head: 'Est. dmg', num: true, cell: r => num(r.est_damage) },
      ], mines, { mark: r => r.me, dense: true }),
      mineEvents.length ? tableView([
        { head: 'Time', num: true, cell: ev => clock(ev.t) },
        { head: 'Owner', cell: ev => ev.by },
        { head: 'Target', cell: ev => ev.target ? (me && ev.target === me.name ? YOU : ev.target) : '–' },
        { head: 'Est. dmg', num: true, cell: ev => num(ev.damage) },
        { head: 'Track break', cell: ev => ev.track_break ? 'Yes' : 'No' },
        { head: 'Dist.', num: true, cell: ev => ev.dist_m != null ? `${ev.dist_m} m` : '–' },
      ], mineEvents.sort((a, b) => a.t - b.t), 'Estimated mine hits') : null,
    ] : null,
    terrapin.length ? [
      el('div', { class: 'eyebrow sub' }, 'Terrapin — Armored Shell'),
      table([
        { head: 'Player', cell: nm },
        { head: 'Casts', num: true, cell: r => num(r.casts) },
        { head: 'Total active', num: true, cell: r => `${(r.total_active_s ?? 0).toFixed(1)} s` },
        { head: 'Avg duration', num: true, cell: r => r.avg_duration_s != null ? `${r.avg_duration_s.toFixed(1)} s` : '–' },
        { head: 'Full / broken', num: true, cell: r => `${num(r.full_timer)} / ${num(r.broken_early)}` },
        { head: 'HP lost active', num: true, cell: r => num(r.damage_taken_active) },
        { head: 'Hits taken active', num: true, cell: r => num(r.hits_taken_active) },
      ], terrapin, { mark: r => r.me, dense: true }),
      terEvents.length ? tableView([
        { head: 'Start', num: true, cell: ev => clock(ev.t) },
        { head: 'End', num: true, cell: ev => ev.end != null ? clock(ev.end) : '–' },
        { head: 'Player', cell: ev => ev.by },
        { head: 'Duration', num: true, cell: ev => ev.duration_s != null ? `${ev.duration_s.toFixed(1)} s` : '–' },
        { head: 'Outcome', cell: ev => ev.broken_early === true ? 'Broken early' : ev.broken_early === false ? 'Full timer' : 'Match ended' },
        { head: 'HP lost', num: true, cell: ev => num(ev.damage_taken) },
        { head: 'Hits', num: true, cell: ev => num(ev.hits_taken) },
      ], terEvents.sort((a, b) => a.t - b.t), 'Each Armored Shell cast') : null,
    ] : null,
    note('Arbalest Siege shots and Terrapin Armored Shell active-to-cooldown durations come directly from replay cues and tags. Fortis mine hits are estimated by matching unmatched enemy damage within 12 m of an armed mine (replays do not log a separate detonation event).'));
}

// When a player used their ability: the moments their energy paid for it. Cooldowns only where energy is unknown: some tanks'
// start when the ability ends, and Ikarus and Kestrel get one as the match starts.
const castsOf = p => p.en?.casts ?? p.line?.abilities ?? [];

// Component triggers that land at the same moment (one cast can fire several) become one row.
function groupComponents(events) {
  const out = [];
  for (const e of events ?? []) {
    const last = out[out.length - 1];
    if (last && e.t - last.t < 0.35) { if (!last.names.includes(e.component)) last.names.push(e.component); if (e.end != null) last.end = Math.max(last.end ?? 0, e.end); }
    else out.push({ t: e.t, end: e.end ?? null, names: [e.component], how: e.how });
  }
  return out;
}

// Separate per-match category: abilities & components activated across both teams.
function matchActivationsCard(P, tel, me, jump) {
  const cues = tel?.cues ?? {}, compTrig = cues.component_triggers ?? {};
  const byName = new Map(P.map(p => [p.name, p]));
  const rows = new Map(P.map(p => [p.name, { p, abilities: 0, comps: 0, compList: [] }]));
  const compCounts = new Map(), abCounts = new Map();
  const bump = (map, k, side) => {
    const e = map.get(k) ?? { name: k, total: 0, you: 0, ally: 0, enemy: 0 };
    e.total++; if (side === 'me') e.you++; else if (side === 'enemy') e.enemy++; else e.ally++; map.set(k, e);
  };
  let allyAb = 0, enemyAb = 0, allyComp = 0, enemyComp = 0, meComp = 0;
  const ownEvents = me ? tel?.component_events?.[me.name] : null, haveEvents = !!tel?.component_events, groups = groupComponents(ownEvents);
  for (const [who, cmap] of Object.entries(compTrig)) {
    const p = byName.get(who), row = rows.get(who);
    for (const [k, v] of Object.entries(cmap)) {
      if (!v) continue;
      if (row) { row.comps += v; row.compList.push(`${k} ×${v}`); }
      const side = p?.me ? 'me' : p?.side === 'enemy' ? 'enemy' : 'ally';
      if (side === 'me') meComp += v; else if (side === 'enemy') enemyComp += v; else allyComp += v;
      for (let i = 0; i < v; i++) bump(compCounts, k, side);
    }
  }
  for (const p of P) {
    const row = rows.get(p.name); row.abilities = p.en ? p.en.casts.length : null;
    if (!row.abilities) continue;
    if (p.side === 'enemy') enemyAb += row.abilities; else allyAb += row.abilities;
    for (let i = 0; i < row.abilities; i++) bump(abCounts, `${p.tank}: ${p.ability ?? 'Ability'}`, p.me ? 'me' : p.side);
  }
  if (!allyAb && !enemyAb && !allyComp && !enemyComp && !meComp && !groups.length) return null;
  const activeRows = [...rows.values()].filter(x => x.abilities || x.comps)
    .sort((a, b) => (a.p.side === 'enemy' ? 1 : 0) - (b.p.side === 'enemy' ? 1 : 0) || (b.abilities + b.comps) - (a.abilities + a.comps));
  const bars = [...[...compCounts.values()].map(x => ({ ...x, kind: 'Component' })), ...[...abCounts.values()].map(x => ({ ...x, kind: 'Ability' }))]
    .sort((a, b) => b.total - a.total);
  return card({ eyebrow: 'Separate · both teams', title: 'Component & ability activations', cls: 'mv-wide',
    summary: `Ability casts: ${allyAb} on your team, ${enemyAb} on the enemy team. Components: ${meComp} for you (exact), ${allyComp} for teammates and ${enemyComp} for the enemy (only when the game shows a cue or tag, so not a full count). Kept separate from clean scoreboard stats.` },
  bars.length ? hbars(bars.slice(0, 10).map(x => ({
    label: `${x.name} (${x.kind})`, value: x.total,
    text: `${x.total} (${x.you} you · ${x.ally} team · ${x.enemy} enemy)`,
    cls: x.ally + x.you >= x.enemy ? 'ally' : 'enemy',
  }))) : null,
  activeRows.length ? table([
    { head: 'Player', cell: x => el('span', {}, x.p.me ? YOU : x.p.name, el('small', { class: 'few' }, ` ${x.p.tank}`)) },
    { head: 'Team', cell: x => x.p.side === 'enemy' ? 'Enemy' : 'Yours' },
    { head: 'Component source', cell: x => x.p.me ? 'Exact (your tank\'s effects)' : 'Cue or tag only' },
    { head: 'Ability casts', num: true, cell: x => x.abilities == null ? '–' : num(x.abilities) },
    { head: 'Component triggers', num: true, cell: x => num(x.comps) },
    { head: 'Triggered components', cell: x => x.compList.join(', ') || '–' },
  ], activeRows, { mark: x => x.p.me, dense: true }) : null,
  groups.length ? el('div', { class: 'mv-comptl' },
    el('h4', {}, 'Your component timeline'),
    el('ol', { class: 'mv-chain' }, groups.map(gp => {
      const dur = gp.end != null && gp.end > gp.t ? gp.end - gp.t : null, go = () => jump?.(Math.max(0, gp.t - 2));
      return el('li', { class: 'mv-chain-row', tabindex: 0, title: 'Jump to this moment on the map', onclick: go, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
        el('span', { class: 'num' }, clock(gp.t)), el('span', { class: 'mv-chain-text' }, gp.names.join(' + ')),
        dur != null ? el('span', { class: 'mv-compbar', title: `Effect lasted ${dur.toFixed(1)} s` }, el('i', { style: `width:${Math.round(clamp(dur / 30, .06, 1) * 100)}%` }), el('small', { class: 'num' }, `${dur.toFixed(1)} s`)) : null);
    }))) : null,
  haveEvents ? null : note('Reprocess this replay to see exact component timings.'),
  note('Your own components are read exactly from your tank\'s active effects. Other players\' components only show when the game sends a visible cue or tag. Always-on stat components (for example EnergyExpander) have no trigger to show.'));
}

// The plain-English match report: the headline, the key numbers pulled out, then short sections.
const richText = text => {   // numbers and times in bold, as nodes (never markup)
  const out = [];
  String(text ?? '').split(/((?<![A-Za-z\d])\d[\d,.]*(?::\d\d)?(?:%|\s?(?:km\/h|m|s)(?![A-Za-z]))?)/).forEach((part, i) => { if (!part) return; if (i % 2) { const b = el('b', { class: 'mv-n' }); b.textContent = part; out.push(b); } else out.push(part); });
  return out;
};
const chunkSentences = (text, per = 2) => {
  const sentences = String(text ?? '').split(/(?<=[.!?])\s+(?=[A-Z(])/), out = [];
  for (let i = 0; i < sentences.length; i += per) out.push(sentences.slice(i, i + per).join(' '));
  return out;
};
function narrativeCard(n, m, me, jump) {
  if (!n?.sections?.length) return null;
  const kindOf = title => {
    const t = title.toLowerCase();
    if (t.includes('good')) return 'good';
    if (t.includes('mistake') || t.includes('bad')) return 'bad';
    if (t.includes('turning')) return 'turn';
    if (t.includes('improve')) return 'tips';
    return 'prose';
  };
  // The scoreboard totals for both teams, as paired bars.
  const mine = me?.team ?? 0, sum = (team, k) => m.players.filter(p => p.team === team).reduce((a, p) => a + (p[k] ?? 0), 0);
  const versus = [['Damage', 'damage'], ['Kills', 'kills'], ['Blocked', 'blocked'], ['Spotting assist', 'assist']].map(([label, k]) => ({ label, a: sum(mine, k), b: sum(1 - mine, k) })).filter(x => x.a || x.b);
  const strip = versus.length ? el('div', { class: 'mv-versus', role: 'list', 'aria-label': 'Team totals' }, versus.map(x => {
    const tot = x.a + x.b || 1, left = el('b', { class: 'num' }, num(x.a)), right = el('b', { class: 'num' }, num(x.b));
    return el('div', { class: 'mv-vs', role: 'listitem' }, el('div', { class: 'eyebrow' }, x.label), el('div', { class: 'mv-vs-n' }, left, right),
      el('div', { class: 'mv-vs-bar', 'aria-hidden': 'true' }, el('i', { class: 'ally', style: `width:${x.a / tot * 100}%` }), el('i', { class: 'enemy', style: `width:${x.b / tot * 100}%` })));
  })) : null;
  const more = (items, make, cap) => {
    const box = el('div'); let all = false;
    const draw = () => box.replaceChildren(el('ul', { class: 'mv-nar-list' }, (all ? items : items.slice(0, cap)).map(make)),
      ...(items.length > cap ? [el('button', { class: 'act ghost small', type: 'button', onclick: () => { all = !all; draw(); } }, all ? 'Show fewer' : `Show ${items.length - cap} more`)] : []));
    draw(); return box;
  };
  const block = sec => {
    const kind = kindOf(sec.title);
    if (!(sec.paragraphs?.length || sec.items?.length || sec.tips?.length)) return null;
    const head = el('h3', { class: 'mv-nar-h' }, sec.title);
    if (kind === 'prose') return el('div', { class: 'mv-nar-sec' }, head, ...sec.paragraphs.flatMap(p => chunkSentences(p).map(c => el('p', { class: 'mv-nar-p' }, ...richText(c)))));
    if (kind === 'tips') return el('div', { class: 'mv-nar-sec mv-nar-tips' }, head, el('ul', { class: 'lessons' }, sec.tips.map(tp => el('li', {}, ...richText(tp)))));
    if (!sec.items?.length) return sec.paragraphs?.length ? el('div', { class: 'mv-nar-sec' }, head, ...sec.paragraphs.flatMap(p => chunkSentences(p).map(c => el('p', { class: 'mv-nar-p' }, ...richText(c))))) : null;
    return el('div', { class: `mv-nar-sec mv-nar-${kind}` }, head, more(sec.items, it => {
      const tag = it.t ?? it.who ?? '', isMe = it.who === YOU, at = it.t ? parseClock(it.t) : null;
      const chip = tag ? (at != null ? el('button', { class: `mv-nar-tag ${kind}`, type: 'button', title: 'Show this on the map', onclick: () => jump(Math.max(0, at - 3)) }, tag) : el('span', { class: `mv-nar-tag ${kind}${isMe ? ' me' : ''}` }, tag)) : null;
      return el('li', { class: isMe ? 'is-me' : null }, chip, el('span', { class: 'mv-nar-txt' }, ...richText(it.text)));
    }, 4));
  };
  const blocks = n.sections.map(block).filter(Boolean), tipsBlock = blocks.filter(b => b.classList.contains('mv-nar-tips')), rest = blocks.filter(b => !b.classList.contains('mv-nar-tips'));
  return card({ eyebrow: 'Match report', title: n.headline, cls: 'mv-wide mv-narrative' }, strip, el('div', { class: 'mv-nar-grid' }, ...rest), ...tipsBlock,
    note('Written automatically from this match\'s recorded events, scoreboard, elevation, spotting and lineup data. Nothing is guessed when a field is missing.'));
}
