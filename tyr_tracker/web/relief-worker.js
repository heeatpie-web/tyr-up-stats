// Reads the map picture off the page's own thread, so opening the 3D view never freezes.
import { readMap } from './relief.js';
onmessage = e => { const out = readMap(e.data); postMessage(out, [out.rgba.buffer]); };
