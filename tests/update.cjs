// Checks that a packaged app finds, downloads and verifies a newer version.
// Usage: node tests/update.cjs <old unpacked exe> <folder with the newer installer and latest.yml>
// Both must be built with a generic publish address of http://127.0.0.1:47655.
// The app is stopped without quitting, so the update is never installed here.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const [exe, feed] = process.argv.slice(2);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tyr-update-'));
fs.writeFileSync(path.join(home, 'desktop.json'), JSON.stringify({ dataDir: path.join(home, 'data'), autoUpdate: false, trayNoticeShown: true }));
let damaged = true, damagedSent = 0;
const server = http.createServer((request, reply) => {
  const file = path.join(feed, path.basename(decodeURIComponent(new URL(request.url, 'http://x').pathname)));
  if (!fs.existsSync(file)) { reply.writeHead(404).end(); return; }
  if (file.endsWith('.exe') && damaged) { damagedSent++; reply.writeHead(200, { 'Content-Length': 9 }).end('not an exe'.slice(0, 9)); return; }
  const size = fs.statSync(file).size, range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
  const [start, end] = range ? [+range[1], Math.min(+range[2], size - 1)] : [0, size - 1];
  reply.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
  fs.createReadStream(file, { start, end }).pipe(reply);
});

(async () => {
  await new Promise(done => server.listen(47655, '127.0.0.1', done));
  const app = await _electron.launch({ executablePath: exe, args: [`--user-data-dir=${home}`] });
  let pid;
  try {
    pid = await app.evaluate(() => process.pid);
    const page = await app.firstWindow();
    await page.waitForSelector('main section');
    const check = async want => {
      await page.click('nav [data-view=settings]');
      await page.click('button:has-text("Check for updates")');
      // Polled from here: waitForFunction would take the promise itself as a yes.
      const until = Date.now() + 120_000;
      let state;
      do {
        await new Promise(done => setTimeout(done, 300));
        state = await page.evaluate(async () => (await window.tyrDesktop.get()).update.state);
      } while (state !== want && !['failed', 'ready', 'current', 'off'].includes(state) && Date.now() < until);
      assert.equal(state, want);
    };
    await check('failed');
    assert.ok(damagedSent > 0, 'the damaged file was never requested');
    console.log('ok a damaged download is refused');
    damaged = false;
    await check('ready');
    await page.waitForSelector('main:has-text("installs when you quit")');
    console.log('ok the newer version downloads, passes its checksum and is ready:', await page.evaluate(async () => (await window.tyrDesktop.get()).update.version));
    assert.equal(await page.locator('main', { hasText: '0.2.1' }).count(), 1);
  } finally {
    // Playwright may hold a wrapper process, so end the app itself and its children.
    if (pid) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    server.close(); server.closeAllConnections();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
