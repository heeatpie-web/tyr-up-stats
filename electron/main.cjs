// Desktop shell: window, tray, startup and updates. All stats live in the Python
// backend, which this starts as a child process and shows in the window.
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, screen, session, shell, utilityProcess } = require('electron');
const { execFile, spawn } = require('node:child_process');
const hud = require('./hudreader.cjs');
const chime = require('./chime.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.join(__dirname, '..');
const ICON = path.join(__dirname, 'icon.ico');
const UPDATE_EVERY = 4 * 60 * 60 * 1000;
// Looks for the HUD every 30 s until it finds it, then rests: a loadout can't change
// mid-match, so one good read every few minutes is plenty.
const HUD_LOOK = 30 * 1000, HUD_REST = 4 * 60 * 1000, HUD_IDLE = 2 * 60 * 1000;
const DEFAULTS = { startWithWindows: false, keepRunning: true, autoUpdate: true, pickUpBuilds: true, readHud: true, dataDir: null, trayNoticeShown: false };

let window, tray, backend, port, quitting = false, restarts = 0;
let update = { state: 'idle' };

const configPath = () => path.join(app.getPath('userData'), 'desktop.json');
let config = { ...DEFAULTS };
function loadConfig() {
  try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; } catch { /* first run, or damaged: use defaults */ }
  // From 0.3.8 the build in use is worked out automatically, so both are switched on once
  // for older installs. Turning either off afterwards is kept.
  if (!config.autoBuildOn) saveConfig({ pickUpBuilds: true, readHud: true, autoBuildOn: true });
}
function saveConfig(changes) {
  config = { ...config, ...changes };
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath() + '.new', JSON.stringify(config, null, 2));
  fs.renameSync(configPath() + '.new', configPath());
}
const dataDir = () => config.dataDir || (app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(ROOT, 'data'));

function log(text) {
  const file = path.join(app.getPath('userData'), 'desktop.log');
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 500_000) fs.renameSync(file, file + '.old');
    fs.appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
  } catch { /* logging must never break the app */ }
}

// Resolves once the backend answers. The backend quits by itself when its stdin closes.
function startBackend() {
  const args = ['--data', dataDir(), 'serve'];
  const [command, ...before] = app.isPackaged ? [path.join(process.resourcesPath, 'backend', 'tyr-backend.exe')] : [process.env.TYR_PYTHON || 'python', '-m', 'tyr_tracker'];
  return new Promise((resolve, reject) => {
    const child = backend = spawn(command, [...before, ...args], { cwd: app.isPackaged ? path.dirname(command) : ROOT, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
    const timer = setTimeout(() => { child.stdin.end(); reject(new Error('The stats service took too long to start.')); }, 30_000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.stdin.on('error', () => {});
    child.stderr.on('data', text => log(`backend: ${String(text).trim()}`));
    readline.createInterface({ input: child.stdout }).on('line', line => {
      try { port = JSON.parse(line).port; clearTimeout(timer); resolve(); } catch { log(`backend: ${line}`); }
    });
    child.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`The stats service stopped (${code}).`));  // ignored if it had already started
      if (child.expected || quitting) return;
      log(`backend stopped with ${code}`);
      if (port && restarts++ < 3) setTimeout(() => restart().catch(fail), 1000);
      else if (port) fail(new Error('The stats service keeps stopping.'));
    });
    setTimeout(() => { if (backend === child) restarts = 0; }, 5 * 60_000).unref();
  });
}
function stopBackend() {
  const child = backend;
  if (!child || child.exitCode !== null) return Promise.resolve();
  child.expected = true;
  return new Promise(done => {
    const timer = setTimeout(() => { child.kill(); done(); }, 4000);
    child.once('exit', () => { clearTimeout(timer); done(); });
    child.stdin.end();
  });
}
const address = () => `http://127.0.0.1:${port}/`;
async function restart() {
  await stopBackend();
  await startBackend();
  if (window) await window.loadURL(address());
}
function fail(error) {
  log(`failed: ${error.message}`);
  dialog.showErrorBox('Tyr Up Stats can\'t start', `${error.message}\n\nDetails are in ${path.join(app.getPath('userData'), 'desktop.log')}`);
  quitting = true;
  app.quit();
}

function showWindow() {
  if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; }
  window = new BrowserWindow({
    width: 1440, height: 960, minWidth: 720, minHeight: 520, icon: ICON, title: 'Tyr Up Stats', backgroundColor: '#0b1113', show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.once('ready-to-show', () => window?.show());
  // The window only ever shows our own page.
  window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(address())) event.preventDefault(); });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('render-process-gone', (_event, details) => { log(`page stopped: ${details.reason}`); if (!quitting) window?.loadURL(address()); });
  window.on('close', event => {
    if (quitting || !config.keepRunning) return;
    event.preventDefault();
    window.destroy();  // frees the page's memory; the importer keeps running
    if (!config.trayNoticeShown) {
      tray?.displayBalloon({ title: 'Tyr Up Stats is still running', content: 'It keeps importing matches from the tray. Right-click its icon to quit.', iconType: 'info' });
      saveConfig({ trayNoticeShown: true });
    }
  });
  window.on('closed', () => { window = null; });
  window.loadURL(address()).catch(error => log(`page: ${error.message}`));
}

function makeTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Tyr Up Stats');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Tyr Up Stats', click: showWindow },
    { label: 'Check for updates', click: () => checkForUpdate() },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

function setUpdate(next) {
  update = next;
  log(`update: ${next.state}${next.message ? ` ${next.message}` : ''}`);
  window?.webContents.send('update', update);
}
let updater;
function prepareUpdater() {
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => setUpdate({ state: 'checking' }));
  updater.on('update-not-available', () => setUpdate({ state: 'current' }));
  updater.on('update-available', info => setUpdate({ state: 'loading', version: info.version }));
  updater.on('update-downloaded', info => setUpdate({ state: 'ready', version: info.version }));
  updater.on('error', error => setUpdate({ state: 'failed', message: error.message.split('\n')[0] }));
}
async function checkForUpdate() {
  if (!updater) return setUpdate({ state: 'off' });
  if (update.state === 'loading' || update.state === 'ready') return setUpdate(update);
  try { await updater.checkForUpdates(); } catch { /* the error event reports it */ }
}

function applyStartup() {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.startWithWindows, args: ['--hidden'] });
}

// On by default (it can be turned off). Only text that is exactly one Tyr build code is
// looked at further; anything else on the clipboard is dropped at once.
let lastCode = null;
async function pickUpBuild() {
  if (!config.pickUpBuilds || !port) return;
  const code = clipboard.readText().trim();
  if (code === lastCode || code.length > 10_000 || !/^TYR01_[\w=-]+$/.test(code)) return;
  lastCode = code;
  try {
    const answer = await fetch(`${address()}api/builds/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify({ text: code, source: 'Exported from Tyr' }) });
    const result = await answer.json(), text = result.added ? 'Saved the build you exported' : result.repeated ? 'You already have that build' : 'That build code couldn\'t be read';
    if (window) window.webContents.send('build', text);
    else tray?.displayBalloon({ title: 'Tyr Up Stats', content: text, iconType: 'info' });
  } catch (error) { lastCode = null; log(`build pickup: ${error.message}`); }
}

// On by default (it can be turned off). While Tyr is running, looks at five small boxes of
// its HUD (shell and component icons) every 30 seconds and sends only the names and
// scores of the icons found. No picture is kept or sent anywhere.
const icons = new Map(); // icon size -> grey icons, made once per screen size
let reading = false;
const tyrRunning = () => new Promise(done => execFile('tasklist', ['/FI', 'IMAGENAME eq TyrClient-Win64-Shipping.exe', '/NH', '/FO', 'CSV'],
  { windowsHide: true }, (error, out) => done(!error && /TyrClient-Win64-Shipping/i.test(out))));
async function iconsFor(width, height) {
  const sizes = hud.boxes(width, height), key = `${width}x${height}`;
  if (icons.has(key)) return icons.get(key);
  const catalog = await (await fetch(`${address()}api/catalog`)).json(), made = { ammo: {}, components: {} };
  for (const kind of Object.keys(made)) {
    const size = sizes.find(box => box.kind === kind).size;
    for (const [name, item] of Object.entries(catalog[kind])) {
      const answer = await fetch(`${address()}img/${kind}/${item.id}.png`);
      if (!answer.ok) continue;
      const image = nativeImage.createFromBuffer(Buffer.from(await answer.arrayBuffer())).resize({ width: size, height: size, quality: 'best' });
      made[kind][name] = hud.icon(image.toBitmap(), size);
    }
  }
  // Only keep a full set: if the backend wasn't ready, try again next time.
  if (Object.values(made).every(set => Object.keys(set).length)) icons.set(key, made);
  return made;
}
// The matching itself runs in its own process; one at a time, restarted if it dies.
let matcher = null, asked = 0;
const waiting = new Map();
function match(bitmap, width, height, icons) {
  if (!matcher) {
    matcher = utilityProcess.fork(path.join(__dirname, 'hudworker.cjs'), [], { serviceName: 'Tyr Up Stats HUD reader' });
    matcher.once('spawn', () => { try { os.setPriority(matcher.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* keeps normal priority */ } });
    matcher.on('message', ({ id, slots, error }) => { const done = waiting.get(id); waiting.delete(id); done?.(error ? Promise.reject(new Error(error)) : slots); });
    matcher.on('exit', () => { matcher = null; for (const done of waiting.values()) done(Promise.reject(new Error('HUD reader stopped'))); waiting.clear(); });
  }
  const id = ++asked;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('HUD reader took too long')); }, 20000);
    waiting.set(id, value => { clearTimeout(timer); Promise.resolve(value).then(resolve, reject); });
    matcher.postMessage({ id, bitmap, width, height, icons });
  });
}

// Returns how long to wait before the next look.
async function readHud() {
  if (!config.readHud || !port || reading) return HUD_IDLE;
  reading = true;
  try {
    if (!await tyrRunning()) return HUD_IDLE;
    const display = screen.getPrimaryDisplay();
    const size = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    if (!hud.fits(size.width, size.height)) return HUD_IDLE;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const shot = (sources.find(s => s.display_id === String(display.id)) ?? sources[0])?.thumbnail;
    if (!shot || shot.isEmpty()) return HUD_LOOK;
    const { width, height } = shot.getSize();
    const slots = await match(shot.toBitmap(), width, height, await iconsFor(width, height));
    if (!slots) return HUD_LOOK;  // not in a match right now
    await fetch(`${address()}api/hud`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify({ at: Date.now(), slots }) });
    return HUD_REST;
  } catch (error) { log(`hud: ${error.message}`); return HUD_IDLE; } finally { reading = false; }
}
async function hudLoop() {
  const wait = await readHud();
  setTimeout(hudLoop, wait ?? HUD_LOOK);
}

// Watches for new matches here rather than in the page, so the tune plays and the
// result shows even while the window is closed or hidden behind a full-screen game.
let knownMatches = null;
async function watchMatches() {
  if (!port) return;
  try {
    const status = await (await fetch(`${address()}api/status`)).json();
    if (knownMatches !== null && status.matches > knownMatches) {
      const l = status.latest, s = await (await fetch(`${address()}api/settings`)).json();
      const text = l ? `${l.won === true ? 'Win' : l.won === false ? 'Loss' : 'Match'} on ${l.map} with ${l.tank}${l.damage != null ? `: ${l.damage.toLocaleString()} damage, ${l.kills ?? 0} kills` : ''}` : 'A new match was imported';
      chime.play(path.join(app.getPath('userData'), 'sound'), l?.won ?? null, s.sound, s.volume).catch(() => {});
      if (window) window.webContents.send('match', text);
      else tray?.displayBalloon({ title: 'Tyr Up Stats', content: text, iconType: 'info' });
    }
    knownMatches = status.matches;
  } catch (error) { log(`match watch: ${error.message}`); }
}

async function chooseData() {
  const picked = await dialog.showOpenDialog(window, { title: 'Choose a data folder', properties: ['openDirectory', 'createDirectory'] });
  if (picked.canceled) return;
  const target = picked.filePaths[0], from = dataDir();
  if (path.resolve(target) === path.resolve(from)) return;
  const inside = path.relative(from, target);
  if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) throw new Error('Choose a folder that isn\'t inside the current data folder.');
  const existing = fs.existsSync(path.join(target, 'tyr.db'));
  const answer = await dialog.showMessageBox(window, {
    type: 'question', buttons: [existing ? 'Use this folder' : 'Copy my data there', 'Cancel'], cancelId: 1, defaultId: 0,
    message: existing ? 'This folder already has Tyr Up Stats data. Switch to it?' : 'Copy your data to this folder and use it from now on?',
    detail: `Your current data stays in ${from}.`,
  });
  if (answer.response !== 0) return;
  await stopBackend();
  try {
    if (!existing && fs.existsSync(from)) await fs.promises.cp(from, target, { recursive: true, force: false });
    saveConfig({ dataDir: target });
  } finally { await restart(); }
}

// Only our own page may use these.
function handle(name, work) {
  ipcMain.handle(name, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(address())) throw new Error('Not allowed');
    return work(...args);
  });
}
handle('get', () => ({ startWithWindows: config.startWithWindows, keepRunning: config.keepRunning, autoUpdate: config.autoUpdate, pickUpBuilds: config.pickUpBuilds, readHud: config.readHud, update }));
handle('set', changes => {
  const allowed = Object.fromEntries(Object.entries(changes ?? {}).filter(([k, v]) => ['startWithWindows', 'keepRunning', 'autoUpdate', 'pickUpBuilds', 'readHud'].includes(k) && typeof v === 'boolean'));
  saveConfig(allowed);
  if ('startWithWindows' in allowed) applyStartup();
});
handle('copy', text => { if (typeof text === 'string' && text.length < 10_000) { lastCode = text.trim(); clipboard.writeText(text); } });
handle('open-data', async () => { const problem = await shell.openPath(dataDir()); if (problem) throw new Error(problem); });
handle('move-data', chooseData);
handle('check-update', checkForUpdate);
// Feedback for Claude: the message and a picture of this window, in the data folder.
let feedbackPicture = null;
handle('feedback-picture', async () => { feedbackPicture = window ? (await window.webContents.capturePage()).toPNG() : null; });
handle('feedback', async (text, page) => {
  if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('Write something first.');
  const now = new Date(), stamp = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-');
  const folder = path.join(dataDir(), 'feedback', stamp);
  await fs.promises.mkdir(folder, { recursive: true });
  const where = typeof page === 'string' ? page.slice(0, 40) : '';
  await fs.promises.writeFile(path.join(folder, 'message.md'),
    `# Feedback ${stamp.replace('_', ' ')}\n\n- Page: ${where || 'unknown'}\n- App version: ${app.getVersion()}\n\n${text.trim()}\n`);
  if (feedbackPicture) await fs.promises.writeFile(path.join(folder, 'screenshot.png'), feedbackPicture);
  feedbackPicture = null;
  log(`feedback saved: ${stamp}`);
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('com.alixer.tyrupstats');
  app.on('second-instance', () => { if (port) showWindow(); });
  app.on('window-all-closed', () => { if (!config.keepRunning) { quitting = true; app.quit(); } });
  app.on('before-quit', () => { quitting = true; matcher?.kill(); });
  let stopped = false;
  app.on('will-quit', event => {
    if (stopped || !backend || backend.exitCode !== null) return;
    event.preventDefault();
    stopBackend().then(() => { stopped = true; app.quit(); });
  });
  app.whenReady().then(async () => {
    loadConfig();
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    await startBackend();
    makeTray();
    prepareUpdater();
    applyStartup();
    setInterval(pickUpBuild, 1000);
    setInterval(watchMatches, 5000);
    setTimeout(hudLoop, HUD_LOOK);
    if (!process.argv.includes('--hidden')) showWindow();
    if (updater) {
      const look = () => { if (config.autoUpdate) checkForUpdate(); };
      setTimeout(look, 10_000);
      setInterval(look, UPDATE_EVERY);
    }
  }).catch(fail);
}
