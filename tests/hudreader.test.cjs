// Run with: node tests/hudreader.test.cjs
// Uses made-up icons laid on a made-up screen, so no game picture is stored here.
const assert = require('node:assert/strict');
const hud = require('../electron/hudreader.cjs');

function pattern(seed, size) {
  // A blocky pattern, different for each seed, like a simple icon.
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const cell = Math.floor(x / (size / 4)) + 4 * Math.floor(y / (size / 4));
    out[y * size + x] = ((seed * 7919 + cell * 104729) % 97) > 48 ? 230 : 40;
  }
  return out;
}

const width = 2560, height = 1440, boxes = hud.boxes(width, height);
const keys = { ammo: ['Standard', 'HighExplosive', 'Mobility', 'Spotting'], components: ['A', 'B', 'C', 'D', 'E', 'F'] };
const icons = { ammo: {}, components: {} };
let seed = 1;
for (const kind of Object.keys(keys)) {
  const size = boxes.find(b => b.kind === kind).size;
  for (const key of keys[kind]) icons[kind][key] = pattern(seed++, size);
}

function screenWith(parts, shift = 0) {
  const screen = new Float32Array(width * height).fill(30);
  for (let i = 0; i < 5; i++) for (let p = 0; p < screen.length; p += 97) screen[p] = 60; // some texture
  boxes.forEach((box, i) => {
    const t = icons[box.kind][parts[i]], n = box.size;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
      screen[(box.top + box.slack + shift + y) * width + box.left + box.slack + shift + x] = t[y * n + x];
  });
  return screen;
}

const parts = ['HighExplosive', 'Mobility', 'C', 'A', 'F'];
for (const shift of [0, 2, -2]) {
  const slots = hud.read(screenWith(parts, shift), width, height, icons);
  assert.ok(slots, `HUD found when shifted ${shift}px`);
  assert.deepEqual(slots.map(s => s.scores[0][0]), parts, `right icons when shifted ${shift}px`);
  assert.ok(slots.every(s => s.scores[0][1] > 0.99 && s.scores[1][1] < 0.9));
}
assert.equal(hud.read(new Float32Array(width * height).fill(30), width, height, icons), null, 'no HUD on a blank screen');
assert.equal(hud.read(screenWith(parts), width, 1600, icons), null, 'other screen shapes are skipped');

const bgra = new Uint8Array([10, 20, 30, 255, 10, 20, 30, 0]);
const grey = hud.icon(bgra, 1);
assert.ok(Math.abs(grey[0] - (0.114 * 10 + 0.587 * 20 + 0.299 * 30)) < 1e-4);
assert.ok(Math.abs(hud.icon(bgra.subarray(4), 1)[0] - (0.114 * hud.BACK.b + 0.587 * hud.BACK.g + 0.299 * hud.BACK.r)) < 1e-4);

// cropRegions + readCrops must match read() identically while copying only the 5 boxes.
const fullGrey = screenWith(parts, 0);
const fullBgra = new Uint8Array(width * height * 4);
for (let i = 0; i < fullGrey.length; i++) {
  const v = fullGrey[i], p = i * 4;
  fullBgra[p] = v; fullBgra[p + 1] = v; fullBgra[p + 2] = v; fullBgra[p + 3] = 255;
}
const crops = hud.cropRegions(fullBgra, width, height);
assert.equal(crops.length, 5);
assert.deepEqual(hud.readCrops(crops, width, height, icons), hud.read(fullGrey, width, height, icons));
console.log('ok hud reader');
