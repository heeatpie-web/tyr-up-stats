'use strict';
// Text reading with PaddleOCR v5 models (Apache-2.0, see models/paddleocr/NOTICE) on
// onnxruntime, ported from the Wildgate tracker. Two small models: one finds text boxes
// in a picture, the other reads each box. Everything runs on this PC's CPU; nothing is
// sent anywhere. Images come in as Electron nativeImages, so no image library is needed.
const ort = require('onnxruntime-node');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { nativeImage } = require('electron');

// Few threads: this runs while Tyr is open and must not make the game stutter.
const THREADS = Math.max(1, Math.min(2, Math.floor(os.cpus().length / 4)));
const ROOTS = [process.resourcesPath && path.join(process.resourcesPath, 'models', 'paddleocr'),
  path.join(__dirname, '..', 'models', 'paddleocr')].filter(Boolean);
const find = (...parts) => ROOTS.map(root => path.join(root, ...parts)).find(file => fs.existsSync(file));

let det = null, rec = null, chars = null, starting = null;

async function ready() {
  if (det) return;
  starting ??= (async () => {
    const detFile = find('det.onnx'), recFile = find('v5_en', 'rec.onnx'), dictFile = find('v5_en', 'dict.txt');
    if (!detFile || !recFile || !dictFile) throw new Error('OCR models are missing');
    const options = { executionProviders: ['cpu'], intraOpNumThreads: THREADS, interOpNumThreads: 1 };
    const d = await ort.InferenceSession.create(detFile, options);
    const r = await ort.InferenceSession.create(recFile, options);
    const dict = fs.readFileSync(dictFile, 'utf8').trim().split(/\r?\n/);
    chars = ['', ...(dict[0] === '#' ? dict.slice(1) : dict), ' '];
    det = d; rec = r;
  })();
  try { await starting; } catch (error) { starting = null; throw error; }
}

// nativeImage bitmaps are BGRA.
function tensor(image, width, height, normalise) {
  const pixels = image.resize({ width, height, quality: 'best' }).toBitmap(), area = width * height;
  const data = new Float32Array(3 * area);
  for (let i = 0; i < area; i++) {
    const b = pixels[i * 4], g = pixels[i * 4 + 1], r = pixels[i * 4 + 2];
    [r, g, b].forEach((v, c) => { data[c * area + i] = normalise(v / 255, c); });
  }
  return new ort.Tensor('float32', data, [1, 3, height, width]);
}
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

// Text boxes from the detector's probability map, by joining neighbouring pixels.
function boxes(map, mapW, mapH, scaleX, scaleY, imageW, imageH, threshold = 0.3) {
  const seen = new Uint8Array(mapW * mapH), stack = new Int32Array(mapW * mapH), found = [];
  for (let start = 0; start < mapW * mapH; start++) {
    if (seen[start] || map[start] <= threshold) continue;
    let sp = 0, minX = mapW, minY = mapH, maxX = 0, maxY = 0, count = 0;
    stack[sp++] = start; seen[start] = 1;
    while (sp) {
      const i = stack[--sp], x = i % mapW, y = (i - x) / mapW;
      count++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (const n of [x > 0 ? i - 1 : -1, x + 1 < mapW ? i + 1 : -1, y > 0 ? i - mapW : -1, y + 1 < mapH ? i + mapW : -1]) {
        if (n >= 0 && !seen[n] && map[n] > threshold) { seen[n] = 1; stack[sp++] = n; }
      }
    }
    const w = maxX - minX + 1, h = maxY - minY + 1;
    if (count < 8 || w < 2 || h < 2) continue;
    const padX = Math.max(1, Math.round(w * 0.08)), padY = Math.max(2, Math.round(h * 0.6));
    const x0 = Math.max(0, Math.round((minX - padX) * scaleX)), y0 = Math.max(0, Math.round((minY - padY) * scaleY));
    const x1 = Math.min(imageW, Math.round((maxX + 1 + padX) * scaleX)), y1 = Math.min(imageH, Math.round((maxY + 1 + padY) * scaleY));
    if (x1 - x0 >= 6 && y1 - y0 >= 5) found.push({ x0, y0, x1, y1 });
  }
  return found.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

function decode(logits) {
  const [, steps, classes] = logits.dims, data = logits.data;
  let text = '', previous = 0, sure = 0, n = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0, top = -Infinity;
    for (let c = 0; c < classes; c++) if (data[t * classes + c] > top) { top = data[t * classes + c]; best = c; }
    if (best !== 0 && best !== previous && chars[best] != null) { text += chars[best]; sure += top; n++; }
    previous = best;
  }
  return { text: text.trim(), confidence: n ? Math.min(1, sure / n) : 0 };
}

/** Read all text in a nativeImage: [{text, x, y, w, h, confidence}] in its pixels. */
async function read(image) {
  await ready();
  const { width, height } = image.getSize();
  if (!width || !height) return [];
  // The detector wants sides that are multiples of 32; keep the picture's shape.
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const mapW = Math.max(32, Math.round(width * scale / 32) * 32), mapH = Math.max(32, Math.round(height * scale / 32) * 32);
  const out = await det.run({ [det.inputNames[0]]: tensor(image, mapW, mapH, (v, c) => (v - MEAN[c]) / STD[c]) });
  const map = out[det.outputNames[0]].data;
  const lines = [];
  for (const b of boxes(map, mapW, mapH, width / mapW, height / mapH, width, height)) {
    const crop = image.crop({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 });
    const recW = Math.min(1600, Math.max(32, Math.round((b.x1 - b.x0) / (b.y1 - b.y0) * 48 / 32) * 32));
    const result = await rec.run({ [rec.inputNames[0]]: tensor(crop, recW, 48, v => v - 0.5) });
    const { text, confidence } = decode(result[rec.outputNames[0]]);
    if (text) lines.push({ text, x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0, confidence });
  }
  return lines;
}

/** Same, for a PNG or JPEG file. */
const readFile = file => read(nativeImage.createFromPath(file));

module.exports = { read, readFile };
