// The installed app as somebody else gets it: node tests/packaged.cjs "<path of Tyr Up Stats.exe>"
// Once as a new user and once on a copy of data/tyr.db, each with an empty Tyr folder, no Python or Git to be found, and a
// folder name with a space and an é. The packaged app refuses Playwright's own way in (electronFuses), so this uses the browser's debugging port.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..'), exe = process.argv[2], real = path.join(ROOT, 'data/tyr.db'), version = require('../package.json').version;
const pause = ms => new Promise(done => setTimeout(done, ms));

async function look(kind, port) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tyr packagé ')), data = path.join(home, 'data'), local = path.join(home, 'local');
  for (const folder of [data, path.join(local, 'Tyr/Saved/Demos'), path.join(local, 'Tyr/Saved/Logs')]) fs.mkdirSync(folder, { recursive: true });
  if (kind === 'your data') execFileSync('python', ['-c', 'import sqlite3, sys; sqlite3.connect(sys.argv[1]).backup(sqlite3.connect(sys.argv[2]))', real, path.join(data, 'tyr.db')]);
  fs.writeFileSync(path.join(home, 'desktop.json'), JSON.stringify({ dataDir: data, autoUpdate: false, trayNoticeShown: true }));
  const windows = process.env.SystemRoot, env = { ...process.env, TYR_UP_STATS_OFFLINE: '1', LOCALAPPDATA: local };
  for (const key of Object.keys(env)) if (/^(path|python.*|tyr_python|tyr_tracker_data|node_path)$/i.test(key)) delete env[key];
  env.Path = `${windows}\\System32;${windows}`;
  const app = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${home}`], { env, stdio: 'ignore' });
  let browser, passed = false;
  try {
    let page;
    for (let i = 0; i < 120 && !page; i++) {
      browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
      page = browser?.contexts()[0].pages().find(p => /^http/.test(p.url()));
      if (!page) await pause(500);
    }
    assert(page, 'the window never opened');
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(60000);
    await page.waitForSelector('main[data-view]:not([aria-busy])');
    if (kind === 'new user') await page.waitForSelector('main:has-text("Watch your first replay")');
    await page.evaluate(() => document.querySelector('#news')?.close());
    for (const view of await page.locator('nav [data-view]').evaluateAll(list => list.map(b => b.dataset.view))) {
      await page.click(`nav [data-view=${view}]`);
      await page.waitForSelector(`main[data-view=${view}]:not([aria-busy])`);
      const text = await page.textContent('main');
      assert(!text.includes('That didn\'t load'), `${view} is broken`);
      assert(!/\b(NaN|undefined)\b/.test(text), `${view} shows a missing value`);
    }
    if (kind === 'your data') { await page.click('nav [data-view=briefing]'); await page.waitForSelector('.card:has-text("How often abilities get used") table'); }
    const pictures = await page.evaluate(() => Promise.all(['minimap/core.png', 'maps/core.webp', 'lobby/core.webp'].map(async f => (await fetch(`/img/${f}`)).status)));
    assert.deepEqual(pictures, [200, 200, 200], 'pictures are missing');
    await page.click('nav [data-view=settings]'); await page.waitForSelector(`main:has-text("${version}")`);
    assert.deepEqual(errors, []);
    console.log(`ok ${kind}: every page opens, pictures are there, version ${version}`);
    passed = true;
  } finally {
    await browser?.close().catch(() => {});
    try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already closed */ }
    await pause(1500);
    if (passed) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); else console.error('left for inspection:', home);
  }
}

(async () => {
  assert(exe && fs.existsSync(exe), 'give the path of the installed exe');
  await look('new user', 9377);
  if (fs.existsSync(real)) await look('your data', 9378); else console.log('skipped: no data/tyr.db to copy');
})().then(() => process.exit(0), error => { console.error(error.message); process.exit(1); });
