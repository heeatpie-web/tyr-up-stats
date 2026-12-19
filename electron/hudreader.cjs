'use strict';
// Which extra shells and components are on Tyr's HUD, read from one screenshot.
//
// Tyr never says which build you play, and replays leave your own build out. The HUD
// shows its shells and components as icons, so comparing those few small boxes with
// the game's own icons tells which saved build is in use. Nothing else on the screen
// is looked at, and no picture is kept.
//
// Positions were measured on a 16:9 screen. They are in units where the screen is 770
// high, measured from the middle of the screen across and from the top down.
const HEIGHT = 770;
const BOXES = [
  { kind: 'ammo', x: -133, y: 717.5, size: 27 },
  { kind: 'ammo', x: -85, y: 717.5, size: 27 },
  { kind: 'components', x: 139, y: 711.5, size: 19 },
  { kind: 'components', x: 166, y: 711.5, size: 19 },
  { kind: 'components', x: 193, y: 711.5, size: 19 },
];
const KEEP = 8; // best guesses kept per box
const SEEN = 0.6; // a shell box scoring below this means the HUD isn't showing
// The colour behind HUD icons, for icons with transparent parts.
const BACK = { r: 62, g: 70, b: 104 };

// Measured at 16:9; Tyr keeps the HUD's size by height, so 16:10 to 16:9 windows work too.
const fits = (width, height) => width >= 960 && width / height > 1.55 && width / height < 1.8;

/** Grey levels from Electron's BGRA bitmap, weighted like the usual luma formula. */
function grey(bitmap, width, height) {
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = 0.114 * bitmap[p] + 0.587 * bitmap[p + 1] + 0.299 * bitmap[p + 2];
  return out;
}

/** An icon with transparency, laid on the HUD's background and turned grey. */
function icon(bitmap, size) {
  const out = new Float32Array(size * size);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = bitmap[p + 3] / 255;
    out[i] = 0.114 * (bitmap[p] * a + BACK.b * (1 - a)) + 0.587 * (bitmap[p + 1] * a + BACK.g * (1 - a)) + 0.299 * (bitmap[p + 2] * a + BACK.r * (1 - a));
  }
  return out;
}

/** Where each box is on a screen of this size, in pixels, and how big its icon is. */
function boxes(width, height) {
  const scale = height / HEIGHT;
  return BOXES.map(box => {
    const size = Math.round(box.size * scale), slack = Math.max(3, Math.round(size * 0.12));
    return { kind: box.kind, size, slack,
      left: Math.round(width / 2 + box.x * scale - size / 2) - slack, top: Math.round(box.y * scale - size / 2) - slack };
  });
}

/** How well a template matches anywhere near the middle of a region: the best
 *  normalised correlation, from -1 to 1. */
function likeness(screen, width, box, template) {
  const n = box.size, area = n * n, span = 2 * box.slack + 1;
  let mean = 0;
  for (let i = 0; i < area; i++) mean += template[i];
  mean /= area;
  let spread = 0;
  const t = new Float32Array(area);
  for (let i = 0; i < area; i++) { t[i] = template[i] - mean; spread += t[i] * t[i]; }
  if (spread === 0) return 0;
  let best = -1;
  for (let dy = 0; dy < span; dy++) for (let dx = 0; dx < span; dx++) {
    let sum = 0, square = 0, cross = 0;
    for (let y = 0; y < n; y++) {
      let at = (box.top + dy + y) * width + box.left + dx;
      for (let x = 0; x < n; x++, at++) {
        const v = screen[at];
        sum += v; square += v * v; cross += v * t[y * n + x];
      }
    }
    const varied = square - sum * sum / area;
    if (varied > 0) best = Math.max(best, cross / Math.sqrt(varied * spread));
  }
  return best;
}

/**
 * Read the HUD. `screen` is grey, `icons[kind][key]` grey icons already sized for each
 * box (see `boxes`). Returns null when the HUD isn't showing, else one entry per box
 * with its best guesses, best first.
 */
function read(screen, width, height, icons) {
  if (!fits(width, height)) return null;
  const slots = boxes(width, height).map(box => {
    const scores = Object.entries(icons[box.kind] ?? {}).map(([key, template]) => [key, likeness(screen, width, box, template)]);
    scores.sort((a, b) => b[1] - a[1]);
    return { kind: box.kind, scores: scores.slice(0, KEEP).map(([key, score]) => [key, Math.round(score * 1000) / 1000]) };
  });
  const shown = slots.filter(slot => slot.kind === 'ammo').every(slot => (slot.scores[0]?.[1] ?? 0) >= SEEN);
  return shown ? slots : null;
}

/** Copy only the 5 small padded HUD boxes out of a full BGRA bitmap so IPC/greyscale
 *  work touches ~50 KB instead of a full 1440p/4K frame. */
function cropRegions(bitmap, width, height) {
  return boxes(width, height).map(box => {
    const span = box.size + 2 * box.slack;
    const data = new Uint8Array(span * span * 4);
    for (let y = 0; y < span; y++) {
      const sy = box.top + y;
      if (sy < 0 || sy >= height) continue;
      for (let x = 0; x < span; x++) {
        const sx = box.left + x;
        if (sx < 0 || sx >= width) continue;
        const src = (sy * width + sx) * 4, dst = (y * span + x) * 4;
        data[dst] = bitmap[src];
        data[dst + 1] = bitmap[src + 1];
        data[dst + 2] = bitmap[src + 2];
        data[dst + 3] = bitmap[src + 3];
      }
    }
    return { box: { ...box, left: 0, top: 0 }, data, size: span };
  });
}

/** Match pre-cropped HUD boxes produced by cropRegions(). */
function readCrops(crops, width, height, icons) {
  if (!fits(width, height)) return null;
  const slots = crops.map(({ box, data, size }) => {
    const patch = grey(new Uint8Array(data), size, size);
    const scores = Object.entries(icons[box.kind] ?? {}).map(([key, template]) => [key, likeness(patch, size, box, template)]);
    scores.sort((a, b) => b[1] - a[1]);
    return { kind: box.kind, scores: scores.slice(0, KEEP).map(([key, score]) => [key, Math.round(score * 1000) / 1000]) };
  });
  const shown = slots.filter(slot => slot.kind === 'ammo').every(slot => (slot.scores[0]?.[1] ?? 0) >= SEEN);
  return shown ? slots : null;
}

module.exports = { boxes, cropRegions, fits, grey, icon, likeness, read, readCrops, BACK };
