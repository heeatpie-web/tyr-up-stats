// What gets through armor, by the game's own rule. No page needed, so it is tested in Node (tests/armorsight.test.cjs).
// Fixed penetration overrides: High Explosive (HE) is 45 mm regardless of the tank's AP stat.
export const HE_PEN_MM = 45;
export function isHeShell(name) {
  return /\bhigh[\s_-]?explosive\b|^he$/i.test(String(name ?? '').trim());
}
export function shellPen(catalog, shooterCodeOrName, shellName = 'Standard') {
  if (!catalog?.tanks) return {};
  const entries = Object.entries(catalog.tanks);
  const found = catalog.tanks[shooterCodeOrName]
    ? [shooterCodeOrName, catalog.tanks[shooterCodeOrName]]
    : entries.find(([, t]) => (t.name ?? '').toLowerCase() === String(shooterCodeOrName ?? '').toLowerCase());
  const tankName = found?.[1]?.name ?? shooterCodeOrName ?? 'Shell';
  if (isHeShell(shellName)) {
    return { pen: HE_PEN_MM, penLabel: `${tankName} HE`, isHe: true };
  }
  const base = found?.[1]?.stats?.ShellPenetration;
  if (!base) return {};
  const shell = Object.values(catalog.ammo ?? {}).find(a => a.name === shellName || a.tag?.endsWith(`.${shellName}`));
  const mod = shell?.modifiers?.penetration ?? (shellName === 'Siege' ? 1.3 : 1);   // Arbalest's siege shot: 30% more damage and penetration
  return { pen: Math.round(base * mod), penLabel: `${tankName} ${shell?.name ?? shellName}`, isHe: false };
}

// How much armor a shell meets: a plate struck at a slant is thicker along the shell's path. `cos` is the cosine of the angle
// between the shell and the plate's normal. The game's rule: thinner than the shell's
// penetration always goes through (green), a little thicker is a coin toss (yellow, "50-50"), more than that always bounces (red). Where yellow
// ends isn't in the game's data: 1.25 times the penetration fits 16,000 recorded shells best.
export const effectiveMm = (th, cos) => th >= 255 || th <= 0 ? th : Math.round(th / Math.max(0.17, Math.abs(cos)));
export const EVEN_UP_TO = 1.25;
export const penVerdict = (mm, pen) => mm >= 255 ? 'impervious' : mm >= pen * EVEN_UP_TO ? 'blocked' : mm >= pen ? '50-50' : 'penetrates';

// Color a plate against an incoming shell's penetration (mm).
export function penRgb(th, pen, absorb = 0) {
  if (th === 255) return [139, 92, 246];      // impervious
  if (th <= 0) return [64, 76, 92];
  if (absorb === 1) return [71, 85, 105];     // spaced armor
  if (th >= pen * EVEN_UP_TO) return [220, 58, 58];
  if (th >= pen) return [250, 204, 21];
  return [52, 199, 89];
}
