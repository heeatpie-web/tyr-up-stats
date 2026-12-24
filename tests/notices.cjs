// The licences of everything the app ships, in tyr_tracker/web/notices.txt (Settings > About shows it).
// node tests/notices.cjs checks that the file is up to date; node tests/notices.cjs --write makes it again
// (needs npm install, the GameData submodule and Python).
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'tyr_tracker/web/notices.txt');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n').trim();
const packages = new Map();   // what the installer packs: the dependencies and everything they need
(function add(names) {
  for (const name of names) {
    if (packages.has(name)) continue;
    const dir = path.join(ROOT, 'node_modules', name), info = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const file = fs.readdirSync(dir).find(f => /^licen[cs]e(\.(md|txt))?$/i.test(f)); packages.set(name, { ...info, text: file && fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim() });
    add(Object.keys(info.dependencies ?? {}));
  }
})(Object.keys(JSON.parse(read('package.json')).dependencies));
const heading = p => `${p.name} ${p.version} (${p.license})`;
if (!process.argv.includes('--write')) {
  const have = fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n'), missing = [...packages.values()].map(heading).filter(h => !have.includes(h));
  if (!have.includes(read('vendor/tyr_replay/LICENSE'))) missing.push('the replay decoder\'s licence');
  const data = 'vendor/GameData/LICENSE'; if (fs.existsSync(path.join(ROOT, data)) && !have.includes(read(data))) missing.push('the GameData licence as it is now');
  if (missing.length) { console.error(`notices.txt is out of date. Run: node tests/notices.cjs --write\nMissing: ${missing.join(', ')}`); process.exit(1); }
  console.log('notices ok');
} else {
  const MIT = read('vendor/tyr_replay/LICENSE').split('\n---')[0].split('\n').slice(4).join('\n').trim();
  const holder = { 'onnxruntime-node': 'Copyright (c) Microsoft Corporation', 'onnxruntime-common': 'Copyright (c) Microsoft Corporation', 'lazy-val': 'Copyright (c) Vladimir Krivosheev' };
  const python = execFileSync('python', ['-c', "import sys;print(open(sys.base_prefix+'/LICENSE.txt',encoding='utf-8').read())"], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }).replace(/\r\n/g, '\n').trim();
  const parts = [
    ['Game data, map pictures, icons and tank models: Stoke Games', `From https://github.com/StokeGames/GameData, unmodified files, under the licence below. The loading-screen pictures are smaller copies (WebP, 1600 px), otherwise unchanged. The sharper maps (web/maps) are changed: Stoke Games' map pictures mixed with larger renders of the same maps shared by Dissy, a community member.\nTyr and Stoke Games are names of Stoke Games, Inc., used here only to say what this app is for.\nTyr Up Stats is a fan project. Stoke Games doesn't make, sponsor or endorse it.\n\n${read('vendor/GameData/LICENSE')}`],
    ['Replay decoder: tyr-replay-tools by legomaster188, with parts of FortniteReplayDecompressor by Shiqan', `From https://github.com/legomaster188/tyr-replay-tools, unmodified.\n\n${read('vendor/tyr_replay/LICENSE')}`],
    ['Text recognition models: PaddleOCR', `${read('models/paddleocr/NOTICE')}\n\n${fs.readFileSync(path.join(ROOT, 'node_modules/playwright-core/LICENSE'), 'utf8').replace(/\r\n/g, '\n').split('END OF TERMS AND CONDITIONS')[0].trimEnd()}

   END OF TERMS AND CONDITIONS`],
    ['Community averages from 938 shared matches (vendor/community)', `${read('vendor/community/LICENSE')}`],
    ['Python', python],
    ['Electron and Chromium', 'Their licences are LICENSE.electron.txt and LICENSES.chromium.html, in the folder the app is installed in.'],
    ...[...packages.values()].map(p => { if (!p.text && !holder[p.name]) throw new Error(`${p.name} has no licence file: add its copyright line`); return [heading(p), p.text ?? `MIT License\n\n${holder[p.name]}\n\n${MIT}`]; })];
  fs.writeFileSync(OUT, `Tyr Up Stats: licences and notices\n\nMade by tests/notices.cjs. What the app is built from, and the terms each part comes under.\n${parts.map(([h, t]) => `\n${'='.repeat(78)}\n${h}\n${'='.repeat(78)}\n\n${t}\n`).join('')}`);
  console.log(`wrote notices.txt: ${parts.length} parts, ${Math.round(fs.statSync(OUT).size / 1024)} KB`);
}
