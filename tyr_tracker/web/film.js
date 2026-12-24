// The "film look" of an exported clip: richer color, a soft glow round what is bright, and darker edges. Painted over the scene before any
// names go on it, so text stays sharp. Extra work for every frame, so only clips have it. The flat map is dark already and gets a lighter touch.
const sheets = new Map();
const sheet = (name, w, h) => { let c = sheets.get(name); if (!c) sheets.set(name, c = document.createElement('canvas')); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } const g = c.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; return [c, g]; };
export function filmLook(g, flat = false) {
  const src = g.canvas, W = src.width, H = src.height, w = Math.max(1, Math.round(W / 4)), h = Math.max(1, Math.round(H / 4)), k = H / 1080;
  const [copy, c] = sheet('copy', W, H); c.filter = 'none'; c.drawImage(src, 0, 0);
  const [glow, b] = sheet('glow', w, h); b.filter = `brightness(.72) contrast(2.4) blur(${(5 * k).toFixed(1)}px)`; b.drawImage(copy, 0, 0, w, h); b.filter = 'none';
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
  g.filter = flat ? 'brightness(1.16) saturate(1.2) contrast(1.04)' : 'brightness(1.07) saturate(1.24) contrast(1.1)'; g.drawImage(copy, 0, 0); g.filter = 'none';
  g.globalCompositeOperation = 'screen'; g.globalAlpha = 0.42; g.imageSmoothingQuality = 'high'; g.drawImage(glow, 0, 0, W, H);
  g.globalCompositeOperation = 'multiply'; g.globalAlpha = 1; const edge = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.hypot(W, H) * 0.56);
  edge.addColorStop(0, '#fff'); edge.addColorStop(1, flat ? '#c9cdd6' : '#7c8494'); g.fillStyle = edge; g.fillRect(0, 0, W, H); g.restore();
}
