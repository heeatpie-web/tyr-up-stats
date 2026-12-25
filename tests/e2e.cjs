// Drives the real desktop app: node tests/e2e.cjs [path to a packaged exe]
// Works on a copy of data/tyr.db in a temporary folder; E2E_FRESH=1 starts with no data at all, as somebody new does. Set E2E_SHOTS to save screenshots.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..'), packaged = process.argv[2];
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tyr-e2e-')), data = path.join(home, 'data'), shots = process.env.E2E_SHOTS;
const python = code => execFileSync('python', ['-c', code], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } }).trim();

let app;

async function main() {
  fs.mkdirSync(data);
  if (!process.env.E2E_FRESH && fs.existsSync(path.join(ROOT, 'data/tyr.db'))) python(`import sqlite3; sqlite3.connect('data/tyr.db').backup(sqlite3.connect(r'${path.join(data, 'tyr.db')}'))`);
  if (fs.existsSync(path.join(data, 'tyr.db'))) python(`import sqlite3; d = sqlite3.connect(r'${path.join(data, 'tyr.db')}'); d.execute("DELETE FROM settings WHERE key='seen_version'"); d.commit()`);
  fs.writeFileSync(path.join(home, 'desktop.json'), JSON.stringify({ dataDir: data, autoUpdate: false, trayNoticeShown: true }));
  const codes = python("from tyr_tracker import builds, gamedata as g; t=g.catalog()['trees']['Slow']['nodes']; print(builds.make_code('Slow','E2E build',['VulnBreaker','CoreAmp'],['Standard','HighExplosive'],{t[0]['talent']:1}))");

  // An empty Tyr folder: with the real one, a "new user" got this PC's matches, and imports slowed every page.
  const tyr = path.join(home, 'local'); fs.mkdirSync(path.join(tyr, 'Tyr', 'Saved', 'Demos'), { recursive: true }); fs.mkdirSync(path.join(tyr, 'Tyr', 'Saved', 'Logs'));
  const launch = () => _electron.launch({ executablePath: packaged, args: [...(packaged ? [] : [ROOT]), `--user-data-dir=${home}`], cwd: ROOT, env: { ...process.env, TYR_UP_STATS_OFFLINE: '1', LOCALAPPDATA: tyr } });
  app = await launch(); let page = await app.firstWindow();
  const problems = [], step = text => console.log('ok', text);
  const watch = () => { page.on('pageerror', e => { problems.push(e.message); console.error('page error:', e.message); }); page.on('console', m => { if (m.type() === 'error') { problems.push(m.text()); console.error('console error:', m.text()); } }); page.on('dialog', d => d.accept()); };
  watch();
  const open = async (view, text) => { await page.click(`nav [data-view=${view}]`); await page.waitForSelector(`main:has-text("${text}")`); };
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

  await page.waitForSelector('main section');
  const played = await page.evaluate(async () => { const s = await (await fetch('/api/settings')).json(); return s.people.length > 0; });
  if (played) {   // the news of an update, once
    await page.waitForSelector('#news[open]'); await shot('news');
    assert.match(await page.textContent('#news'), new RegExp(require('../package.json').version.replaceAll('.', '\\.')));
    await page.click('#news button:has-text("Got it")'); await page.reload(); await page.waitForSelector('main section'); await page.waitForTimeout(700);
    assert.equal(await page.isVisible('#news'), false, 'the news must not come back');
    step('news of an update is shown once');
  }
  if (!played) {   // somebody new: told what to do, on both pages they are likely to look at, and no page breaks
    for (const view of ['record', 'matches']) { await open(view, 'Watch your first replay'); assert.equal(await page.isVisible('#notice'), false, 'one message at a time'); assert.equal(await page.isVisible('text=Replays are missing'), false); }
    for (const view of ['briefing', 'meta', 'insights', 'armor']) { await page.click(`nav [data-view=${view}]`); await page.waitForSelector(`main[data-view=${view}]:not([aria-busy])`); assert.equal(await page.isVisible('text=That didn\'t load'), false, `${view} must open with no matches`); }
    await page.click('nav [data-view=record]'); await page.waitForSelector('main[data-view=record]:not([aria-busy])'); step('a new user is shown how to start');
    await open('builds', 'Add builds from codes'); await page.fill('textarea', codes); await page.click('button:has-text("Add builds")'); await page.waitForSelector('.build:has-text("E2E build")');
    await page.click('button:has-text("I\'m using this")'); await page.waitForSelector('#toast:has-text("first match")'); step('a new user can save a build, and is told when it starts to count');
    await open('settings', 'No players yet'); await app.close(); return;
  }
  await shot('record');
  for (const [view, text] of [['deaths', 'Where you die'], ['builds', 'Add builds from codes'], ['people', 'Enemy tanks'], ['matches', 'Replays'], ['settings', 'Active player']]) {
    await open(view, text);
    await page.waitForTimeout(300);
    await shot(view);
  }
  step('every page opens');
  if (played) {   // the one-page summary, from the Briefing's session card
    await page.click('nav [data-view=briefing]'); await page.click('.session-card button:has-text("One-page summary")');
    await page.waitForSelector('.sum-head h1'); await page.waitForFunction(() => !document.querySelector('main [aria-busy]')); await shot('summary');
    step('the session summary opens');
  }

  const all = +(await page.evaluate(async () => (await (await fetch('/api/overview')).json()).every));
  if (all) {
    await page.click('nav [data-view=record]');
    await page.waitForSelector('select[aria-label=Map]');
    await page.selectOption('select[aria-label=Map]', { index: 1 });
    await page.waitForFunction(n => !document.querySelector('main .tools')?.textContent.includes(`${n} of ${n} `), all);
    step('filters narrow the record');
    await page.click('nav [data-view=matches]');
    await page.waitForFunction(n => document.querySelectorAll('tbody tr:not(.group-row)').length === n, all);  // session headers aren't matches
    step('filters stay off the matches page');
    const replay = page.locator('tr.link').first();
    if (await replay.count()) { await replay.click(); await page.waitForSelector('canvas'); await page.click('button.play'); await page.waitForTimeout(1000); await page.click('button.play[aria-pressed=true]'); assert.notEqual(await page.inputValue('input[type=range]'), '0'); await shot('match'); step('match playback moves'); }
  }

  if (all && await page.evaluate(async () => (await (await fetch('/api/overview')).json()).death_maps.length)) {
    await page.click('nav [data-view=deaths]'); await page.waitForSelector('[role=radiogroup][aria-label=Show]');
    const choose = (group, value) => page.click(`[role=radiogroup][aria-label=${group}] [data-value=${value}]`);
    for (const map of await page.locator('select[aria-label=Map] option').evaluateAll(l => l.map(o => o.value))) {
      await page.selectOption('select[aria-label=Map]', map); await page.waitForSelector(`canvas[aria-label^="${map}:"]`);
      for (const [layer, who] of [['deaths', 'me'], ['deaths', 'all'], ['time', 'me'], ['time', 'enemy']]) {
        await choose('Show', layer); await page.waitForSelector(`[aria-label=Show] [data-value=${layer}][aria-checked=true]`);
        await choose('Whose', who); await page.waitForSelector(`[aria-label=Whose] [data-value=${who}][aria-checked=true]`); await page.waitForTimeout(150); await shot(`heat-${map}-${layer}-${who}`);
      }
      await choose('Show', 'deaths'); await page.waitForSelector('[aria-label=Show] [data-value=deaths][aria-checked=true]');
      await choose('Whose', 'me'); await page.waitForSelector('[aria-label=Whose] [data-value=me][aria-checked=true]');
    }
    step('heatmaps draw for every map');
  }

  // The dashboard's damage tile opens the damage page, and a match there shows what was behind it.
  await page.click('nav [data-view=record]'); await page.waitForSelector('#view[data-view=record]');
  if (await page.locator('.kpis .tile').count()) {
    await page.locator('.kpis .tile').first().click(); await page.waitForSelector('#view[data-view=damage]');
    if (await page.locator('.dmg-picked').count()) await page.waitForSelector('.dmg-picked .dmg-fact');
    step('damage per match opens the damage page');
  }
  // Armor filters: wins and losses never add up to more than every match.
  await page.click('nav [data-view=armor]'); await page.waitForSelector('#view[data-view=armor]');
  if (await page.locator('[aria-label=Result]').count()) {
    const count = async () => parseInt(await page.textContent('.filterbar .count'), 10), every = await count(), sides = [];
    for (const side of ['win', 'loss']) { await page.click(`[aria-label=Result] [data-value=${side}]`); await page.waitForSelector(`[aria-label=Result] [data-value=${side}][aria-checked=true]`); sides.push(await count()); }
    assert.ok(sides[0] + sides[1] <= every, `${sides} of ${every}`);
    await page.click('button:has-text("Clear all")'); await page.waitForFunction(n => parseInt(document.querySelector('.filterbar .count').textContent, 10) === n, every);
    step('armor filters by result');
    // Full screen is the one permission the page may use; the rest stay refused.
    await page.locator('.armor3d-box button').first().click(); await page.waitForFunction(() => !!document.fullscreenElement);
    await page.evaluate(() => document.exitFullscreen()); await page.waitForFunction(() => !document.fullscreenElement);
    assert.notEqual(await page.evaluate(async () => (await navigator.permissions.query({ name: 'geolocation' })).state), 'granted');
    step('full screen works and other permissions stay refused');
  }

  await open('builds', 'Add builds from codes');
  await page.fill('textarea', 'not a code'); await page.click('button:has-text("Add builds")');
  await page.waitForSelector('#toast:has-text("No build code found")');
  await page.fill('textarea', `look at this ${codes}`); await page.click('button:has-text("Add builds")');
  await page.waitForSelector('.build:has-text("E2E build")');
  const build = page.locator('.build', { hasText: 'E2E build' }).first();
  await build.getByText('I\'m using this').click();
  await page.waitForSelector('.build button:has-text("In use")');
  // A stand-in, so the test never reads or replaces what the user has copied.
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.copied = text; }; });
  await page.locator('.build', { hasText: 'E2E build' }).first().getByText('Copy code').click();
  await page.waitForSelector('#toast:has-text("Code copied")');
  assert.equal(await app.evaluate(() => globalThis.copied), codes);
  await page.locator('.build', { hasText: 'E2E build' }).first().getByText('Edit a copy').click();
  await page.waitForSelector('.tree .node'); await shot('edit');
  await page.locator('.node button:has-text("+"):not([disabled])').first().click();
  await page.click('button:has-text("Back to builds")');
  await page.locator('.build', { hasText: 'E2E build' }).first().getByText('Delete').click();
  await page.waitForFunction(() => !document.querySelector('main').textContent.includes('E2E build'));
  step('builds import, mark, copy, edit and delete');

  await open('settings', 'Active player');
  for (const theme of ['midnight', 'ember', 'contrast', 'paper']) {
    await page.click(`.themes [data-theme=${theme}]`);
    await page.waitForSelector(`.themes [data-theme=${theme}][aria-pressed=true]`);
    assert.equal(await page.getAttribute('html', 'data-theme'), theme);
    await page.click('nav [data-view=record]'); await page.waitForTimeout(400); await shot(`theme-${theme}`);
    await open('settings', 'Active player');
  }
  const others = await page.locator('select[aria-label="Active player"] option').evaluateAll(list => list.map(o => o.value));
  if (others.length > 1) {
    const mine = await page.inputValue('select[aria-label="Active player"]'), name = await page.textContent('#who');
    await page.selectOption('select[aria-label="Active player"]', others.find(v => v !== mine));
    await page.waitForFunction(n => document.querySelector('#who').textContent !== n, name);
    await open('settings', 'Active player');
    await page.selectOption('select[aria-label="Active player"]', mine);
    await page.waitForFunction(n => document.querySelector('#who').textContent === n, name);
    await open('settings', 'Active player');
    assert.ok((await page.textContent('select[aria-label="Active player"]')).includes(`(${all} games)`), 'player list and record disagree');
    step('active player switches and switches back');
  }
  await open('settings', 'Keep running when closed');
  await page.click('button:has-text("Check for updates")');
  await page.waitForTimeout(500);
  step('themes and settings');

  // Again a stand-in clipboard: on by default, then off, then on again.
  assert.equal(await page.isChecked('label:has-text("Save builds I export") input'), true, 'export pick-up must start on');
  await page.click('label:has-text("Save builds I export") input');
  await page.waitForFunction(() => window.tyrDesktop.get().then(s => !s.pickUpBuilds));
  await app.evaluate(({ clipboard }, code) => { globalThis.reads = 0; clipboard.readText = async () => { globalThis.reads++; return code; }; }, codes);
  await page.waitForTimeout(1500);
  assert.equal(await app.evaluate(() => globalThis.reads), 0, 'clipboard read while the option is off');
  await app.evaluate(({ clipboard }) => { clipboard.readText = async () => 'my secret text'; });
  await page.click('label:has-text("Save builds I export") input');
  await page.waitForTimeout(1500);
  await app.evaluate(({ clipboard }, code) => { clipboard.readText = async () => code; }, codes.replace(/.$/, ''));
  await page.waitForSelector('#toast:has-text("be read")');
  await app.evaluate(({ clipboard }, code) => { clipboard.readText = async () => `${code}\r\n`; }, python("from tyr_tracker import builds, gamedata as g; t=g.catalog()['trees']['Slow']['nodes']; print(builds.make_code('Slow','Exported build',['CoreAmp'],['Standard','HighExplosive'],{t[0]['talent']:1}))"));
  await page.waitForSelector('#toast:has-text("Saved the build you exported")');
  await open('builds', 'Exported build');
  assert.ok(await page.isVisible('.build:has-text("Exported build") button:has-text("In use")'), 'an exported build must become the build in use');
  step('exported builds are picked up only when the option is on');

  await open('settings', 'Read my build from the HUD');
  const hudBox = 'label:has-text("Read my build from the HUD") input';
  assert.equal(await page.isChecked(hudBox), true, 'HUD reading must start on');
  await page.click(hudBox);
  await page.waitForFunction(() => window.tyrDesktop.get().then(s => !s.readHud));
  await page.click(hudBox);
  assert.equal((await page.evaluate(() => window.tyrDesktop.get())).readHud, true);
  const slots = [['ammo', 'HighExplosive'], ['ammo', 'Mobility'], ['components', 'RedirectorGear'], ['components', 'AdaptiveHardening'], ['components', 'KineticAbsorber']]
    .map(([kind, key]) => ({ kind, scores: [[key, 0.9], ['Standard', 0.4]] }));
  assert.equal(await page.evaluate(async body => (await fetch('/api/hud', { method: 'POST', headers: { 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify(body) })).status, { at: Date.now(), slots }), 200);
  assert.equal(await page.evaluate(async () => (await fetch('/api/hud', { method: 'POST', headers: { 'X-Tyr-Up-Stats': '1' }, body: '{"at":1,"slots":[]}' })).status), 400);
  problems.splice(problems.findIndex(p => p.includes('400 (Bad Request)')), 1); // that refusal was on purpose
  await open('builds', 'Add builds from codes');
  const sourceButtons = page.locator('[aria-label="Where builds came from"] button');
  if (await sourceButtons.count()) {
    const second = sourceButtons.nth(1), wanted = +(await second.textContent()).match(/\((\d+)\)/)[1];
    await second.click();
    await page.waitForSelector('[aria-label="Where builds came from"] button:nth-child(2)[aria-pressed=true]');
    assert.equal(await page.locator('.build').count(), wanted, 'source filter shows the wrong number of builds');
    await sourceButtons.nth(0).click();
  }
  step('HUD reading starts off, switches, and the backend keeps only valid reads');

  await page.click('#ideas');
  await page.fill('#feedback-text', 'E2E feedback: the heatmap could show kills too.');
  await page.click('#feedback button[value=save]');
  await page.waitForSelector('#toast:has-text("Claude will read it")');
  const sent = fs.readdirSync(path.join(data, 'feedback'));
  assert.equal(sent.length, 1);
  const message = fs.readFileSync(path.join(data, 'feedback', sent[0], 'message.md'), 'utf8');
  assert.ok(message.includes('E2E feedback') && message.includes('Page: Builds'), message);
  assert.ok(fs.statSync(path.join(data, 'feedback', sent[0], 'screenshot.png')).size > 10_000, 'screenshot missing');
  await page.click('#ideas');
  await page.click('#feedback button[value=cancel]');
  assert.equal(fs.readdirSync(path.join(data, 'feedback')).length, 1, 'cancel must not save');
  step('feedback saves the message and a picture of the app');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await new Promise(done => setTimeout(done, 800));
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);
  // A match arriving while the window is closed still plays the tune.
  const tune = path.join(home, 'sound', 'chime.wav');
  python(`import sqlite3; d=sqlite3.connect(r'${path.join(data, 'tyr.db')}'); d.execute("INSERT INTO replays (sha256, archive_path) VALUES ('e2e','e2e')"); d.execute("INSERT INTO matches (match_id, replay_sha256, status, warnings) VALUES ('e2e-match','e2e','complete','[]')"); d.commit()`);
  for (let i = 0; i < 40 && !fs.existsSync(tune); i++) await new Promise(done => setTimeout(done, 250));
  assert.ok(fs.existsSync(tune), 'no match-end tune while the window was closed');
  step('a match imported while the window is closed plays the tune');
  const reopened = app.waitForEvent('window');
  await app.evaluate(({ app: a }) => a.emit('second-instance'));
  page = await reopened; watch();
  await page.waitForSelector('main section');
  assert.equal(await page.getAttribute('html', 'data-theme'), 'paper');
  step('closing keeps it running, opening again brings it back with the saved theme');

  await page.evaluate(() => localStorage.setItem('e2e', 'kept'));
  const home0 = new URL(page.url()).port;
  await app.close(); app = await launch(); page = await app.firstWindow(); watch(); await page.waitForSelector('main section');
  const port = new URL(page.url()).port;
  if (home0 === '47853') {   // another copy of the app may hold the usual address
    assert.equal(port, home0, 'the page moved to another address');
    assert.equal(await page.evaluate(() => localStorage.getItem('e2e')), 'kept');
    step('what the page remembers survives a restart');
  } else console.log('skipped: another copy of the app has the usual address');
  await app.close();
  await new Promise(done => setTimeout(done, 1500));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  step('quitting stops the backend');
  assert.deepEqual(problems, []);
  step('no errors in the page');
}
main().then(() => { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }, async error => { console.error(error); await Promise.race([app?.close().catch(() => {}), new Promise(done => setTimeout(done, 5000))]); console.error('left for inspection:', home); process.exit(1); });
