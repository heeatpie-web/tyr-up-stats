// The numbers behind "Wins vs losses": where your team stood in games you won and lost, at one time in the match.
// No page needed, so it is tested in Node. Positions are in metres.
const SPREAD = 28, NEAR = 40, WINDOW = 12;   // how far one tank's mark reaches (m), what counts as "here" (m), and how many seconds either side of now

// Every living tank's place within WINDOW of t, per game: [{ won, spots: [x, y, x, y, ...] }].
export function around(games, t, span = WINDOW) {
  return games.map(g => { const spots = []; for (const k of g.tracks) { let lo = 0, hi = k.length / 3; while (lo < hi) { const mid = (lo + hi) >> 1; if (k[mid * 3] < t - span) lo = mid + 1; else hi = mid; } for (let i = lo * 3; i < k.length && k[i] <= t + span; i += 3) spots.push(k[i + 1], k[i + 2]); } return { won: g.won, spots }; });
}
// How usual a place was: { win, loss } are shares of each side's tanks, so a team with more tanks alive doesn't count for more;
// wins and losses are how many different games had a tank here. tilt: -1 only in losses, 1 only in wins, 0 the same in both.
export function placeAt(now, x, y) {
  let win = 0, loss = 0, wins = 0, losses = 0, nWin = 0, nLoss = 0;
  for (const g of now) {
    let s = 0, here = false;
    for (let i = 0; i < g.spots.length; i += 2) { const d = (g.spots[i] - x) ** 2 + (g.spots[i + 1] - y) ** 2; if (d < SPREAD * SPREAD * 9) s += Math.exp(-d / (2 * SPREAD * SPREAD)); if (d < NEAR * NEAR) here = true; }
    if (g.won) { win += s; nWin += g.spots.length / 2; wins += here; } else { loss += s; nLoss += g.spots.length / 2; losses += here; }
  }
  win /= nWin || 1; loss /= nLoss || 1; const all = win + loss;
  return { win, loss, wins, losses, tilt: all > 0 ? (win - loss) / (all + 0.004) : 0 };
}
// Too few games to say anything, more usual in wins, more usual in losses, or seen in both.
export const verdict = p => p.wins + p.losses < 3 ? 'few' : p.tilt > 0.3 ? 'win' : p.tilt < -0.3 ? 'loss' : 'both';

// How a team was standing at t: tanks alive, metres to the nearest teammate, metres from the team's middle, and metres moved from the start.
export function shape(tracks, t) {
  const at = [], first = [];
  for (const k of tracks) { first.push([k[1], k[2]]); let best = null; for (let i = 0; i < k.length; i += 3) { if (k[i] > t + 3) break; if (Math.abs(k[i] - t) <= 3) best = [k[i + 1], k[i + 2]]; } if (best) at.push(best); }
  const mid = a => [a.reduce((s, p) => s + p[0], 0) / a.length, a.reduce((s, p) => s + p[1], 0) / a.length], far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (!at.length) return { alive: 0, gap: null, spread: null, moved: null };
  const c = mid(at), start = mid(first), mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  return { alive: at.length, gap: at.length > 1 ? mean(at.map((p, i) => Math.min(...at.filter((_, j) => j !== i).map(q => far(p, q))))) : null, spread: at.length > 1 ? mean(at.map(p => far(p, c))) : null, moved: far(c, start) };
}
export const middle = list => { const a = list.filter(v => v != null).sort((x, y) => x - y), n = a.length; return n < 3 ? null : n % 2 ? a[n >> 1] : (a[n / 2 - 1] + a[n / 2]) / 2; };
// The team's average tilt every `step` seconds, only from tanks standing where enough games had one.
export function tiltLine(own, games, end, step = 10) {
  const out = [];
  for (let t = step / 2; t < end; t += step) {
    const now = around(games, t), seen = around([{ won: true, tracks: own }], t, 1.5)[0].spots, all = [];
    for (let i = 0; i < seen.length; i += 2) { const p = placeAt(now, seen[i], seen[i + 1]); if (p.wins + p.losses >= 3) all.push(p.tilt); }
    out.push([t, all.length >= 2 ? all.reduce((a, b) => a + b, 0) / all.length : null]);
  }
  return out;
}
