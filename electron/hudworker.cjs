// Runs the HUD match away from the window's process, so a big screen never
// freezes the app. Gets { id, bitmap, width, height, icons }, answers { id, slots }.
const hud = require('./hudreader.cjs');

process.parentPort.on('message', ({ data }) => {
  const { id, crops, bitmap, width, height, icons } = data;
  try {
    const slots = crops
      ? hud.readCrops(crops, width, height, icons)
      : hud.read(hud.grey(new Uint8Array(bitmap), width, height), width, height, icons);
    process.parentPort.postMessage({ id, slots });
  } catch (error) {
    process.parentPort.postMessage({ id, error: error.message });
  }
});
