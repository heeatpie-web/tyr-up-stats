// Checks that a packaged app finds, downloads and verifies a newer version.
// Usage: node tests/update.cjs <old unpacked exe> <folder with the newer installer and latest.yml>
// Both must be built with a generic publish address of http://127.0.0.1:47655.
// The app is stopped without quitting, so the update is never installed here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const [exe, feed] = process.argv.slice(2);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tyr-update-'));
fs.writeFileSync(path.join(home, 'desktop.json'), JSON.stringify({ dataDir: path.join(home, 'data'), autoUpdate: false, trayNoticeShown: true }));
let damaged = true;
const server = http.createServer((request, reply) => {
  const file = path.join(feed, path.basename(decodeURIComponent(new URL(request.url, 'http://x').pathname)));
  if (!fs.existsSync(file)) { reply.writeHead(404).end(); return; }
  if (file.endsWith('.exe') && damaged) { reply.writeHead(200, { 'Content-Length': 9 }).end('not an exe'.slice(0, 9)); return; }
  const size = fs.statSync(file).size, range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
  const [start, end] = range ? [+range[1], Math.min(+range[2], size - 1)] : [0, size - 1];
  reply.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
  fs.createReadStream(file, { start, end }).pipe(reply);
});

(async () => {
  await new Promise(done => server.listen(47655, '127.0.0.1', done));
  const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${home}`] });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('main section');
    const check = async want => {
      await page.click('nav [data-view=settings]');
      await page.click('button:has-text("Check for updates")');
      await page.waitForFunction(async text => (await window.tyrDesktop.get()).update.state === text, want, { timeout: 120_000, polling: 500 });
    };
    await check('failed');
    console.log('ok a damaged download is refused');
    damaged = false;
    await check('ready');
    await page.waitForSelector('main:has-text("installs when you quit")');
    console.log('ok the newer version downloads, passes its checksum and is ready:', await page.evaluate(async () => (await window.tyrDesktop.get()).update.version));
    assert.equal(await page.locator('main', { hasText: '0.2.1' }).count(), 1);
  } finally {
    app.process().kill();
    server.close(); server.closeAllConnections();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
