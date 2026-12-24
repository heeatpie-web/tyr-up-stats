// Desktop shell: window, tray, startup and updates. All stats live in the Python
// backend, which this starts as a child process and shows in the window.
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, screen, session, shell, utilityProcess } = require('electron');
const { execFile, spawn } = require('node:child_process');
const hud = require('./hudreader.cjs');
const chime = require('./chime.cjs');
const tyrWindow = require('./tyrwindow.cjs');
// Loaded on first use: the OCR runtime is large and most sessions never need it.
let paddleModule = null;
const paddle = { read: image => (paddleModule ??= require('./paddleocr.cjs')).read(image) };
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.join(__dirname, '..');
const ICON = path.join(__dirname, 'icon.ico');
const UPDATE_EVERY = 4 * 60 * 60 * 1000;
// A loadout can't change mid-match, so one good read every few minutes is plenty.
const HUD_LOOK = 45 * 1000, HUD_REST = 6 * 60 * 1000, HUD_IDLE = 2 * 60 * 1000;
const DEFAULTS = { startWithWindows: false, keepRunning: true, autoUpdate: true, pickUpBuilds: true, readHud: true, dataDir: null, trayNoticeShown: false };

let window, tray, backend, port, token, quitting = false, restarts = 0;
let update = { state: 'idle' };

const configPath = () => path.join(app.getPath('userData'), 'desktop.json');
let config = { ...DEFAULTS };
// Kept in the desktop settings file, so a restart doesn't wipe the evidence.
const hudStatus = { reads: 0, last_read_at: null, last_attempt_at: null, last_result: null };  // loadConfig fills in the saved one

function loadConfig() {
  try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; } catch { /* first run, or damaged: use defaults */ }
  // From 0.3.8 the build in use is worked out automatically, so both are switched on once
  // for older installs. Turning either off afterwards is kept.
  if (!config.autoBuildOn) saveConfig({ pickUpBuilds: true, readHud: true, autoBuildOn: true });
  Object.assign(hudStatus, config.hudStatus ?? {});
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
      let found;
      try { found = JSON.parse(line); } catch { log(`backend: ${line}`); return; }
      ({ port, token } = found); clearTimeout(timer);
      // The page sends the backend's key as a cookie; other programs on this PC don't have it.
      session.defaultSession.cookies.set({ url: address(), name: 'tyr_token', value: token, httpOnly: true, sameSite: 'strict' })
        .then(resolve, error => { log(`cookie: ${error.message}`); resolve(); });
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
// Calls to our own backend from here carry its key.
const api = (url, options = {}) => fetch(url, { ...options, headers: { ...(options.headers ?? {}), 'X-Tyr-Token': token } });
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
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged },
  });
  window.once('ready-to-show', () => window?.show());
  // The window only ever shows our own page.
  window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(address())) event.preventDefault(); });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-redirect', (event, url) => { if (!url.startsWith(address())) event.preventDefault(); });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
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
  updater.autoDownload = !!config.autoUpdate;
  updater.autoInstallOnAppQuit = !!config.autoUpdate;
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
  let code;
  try { code = (await clipboard.readText()).trim(); } catch { return; }  // another program can hold the clipboard; the next look is a second away
  if (code === lastCode || code.length > 10_000 || !/^TYR01_[\w=-]+$/.test(code)) return;
  lastCode = code;
  try {
    const answer = await api(`${address()}api/builds/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify({ text: code, source: 'Exported from Tyr' }) });
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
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
const tyrRunning = () => new Promise(done => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', 'IMAGENAME eq TyrClient-Win64-Shipping.exe', '/NH', '/FO', 'CSV'],
  { windowsHide: true }, (error, out) => done(!error && /TyrClient-Win64-Shipping/i.test(out))));
async function iconsFor(width, height) {
  const sizes = hud.boxes(width, height), key = `${width}x${height}`;
  if (icons.has(key)) return icons.get(key);
  const catRes = await api(`${address()}api/catalog`);
  if (!catRes.ok) throw new Error(`catalog HTTP ${catRes.status}`);
  const catalog = await catRes.json(), made = { ammo: {}, components: {} };
  for (const kind of Object.keys(made)) {
    const size = sizes.find(box => box.kind === kind).size;
    for (const [name, item] of Object.entries(catalog[kind])) {
      const answer = await api(`${address()}img/${kind}/${item.id}.png`);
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
function match(crops, width, height, icons) {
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
    matcher.postMessage({ id, crops, width, height, icons });
  });
}

// One HUD read of Tyr's own drawing area (it often runs in a window). Returns true when
// the HUD was found and the read was kept.
// What the last tries found, for Settings: reads kept, and why the last one failed.
async function readHud() {
  hudStatus.last_attempt_at = Date.now();
  const kept = await readHudOnce();
  hudStatus.last_result = kept === true ? 'read' : kept;
  if (kept === true) { hudStatus.reads++; hudStatus.last_read_at = Date.now(); }
  saveConfig({ hudStatus: { ...hudStatus } });
  if (kept !== true) log(`hud: ${kept}`);
  return kept === true;
}
async function readHudOnce() {
  const shot = await captureTyr();
  if (typeof shot === 'string') return shot;
  const { width, height } = shot.getSize();
  const crops = hud.cropRegions(shot.toBitmap(), width, height);
  const slots = await match(crops, width, height, await iconsFor(width, height));
  if (!slots) return 'No loadout HUD found on screen';
  const hudRes = await api(`${address()}api/hud`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tyr-Up-Stats': '1' }, body: JSON.stringify({ at: Date.now(), slots }) });
  if (!hudRes.ok) return `Could not save HUD read (HTTP ${hudRes.status})`;
  return true;
}
// A picture of Tyr's drawing area, or why there isn't one.
async function captureTyr() {
  const rect = await tyrWindow.clientRect();
  if (!rect) return 'Tyr has no window open';
  if (!rect.front) return 'Tyr was not the window in front';
  if (!hud.fits(rect.width, rect.height)) return `Tyr's window is ${rect.width}×${rect.height}, a shape the reader doesn't know`;
  const display = screen.getAllDisplays().map(d => {
    const phys = typeof screen.dipToScreenRect === 'function' ? screen.dipToScreenRect(null, d.bounds)
      : { x: Math.round(d.bounds.x * d.scaleFactor), y: Math.round(d.bounds.y * d.scaleFactor), width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    return { d, x: phys.x, y: phys.y, width: phys.width, height: phys.height };
  })
    .find(s => rect.x >= s.x && rect.y >= s.y && rect.x + rect.width <= s.x + s.width + 2 && rect.y + rect.height <= s.y + s.height + 2);
  if (!display) return 'Tyr spans more than one screen';
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: display.width, height: display.height } });
  const full = (sources.find(s => s.display_id === String(display.d.id)) ?? sources[0])?.thumbnail;
  if (!full || full.isEmpty()) return 'The screen capture came back empty';
  const area = { x: rect.x - display.x, y: rect.y - display.y, width: Math.min(rect.width, display.width - (rect.x - display.x)), height: Math.min(rect.height, display.height - (rect.y - display.y)) };
  return full.crop(area);
}

// Tyr's Battles page lists your last 20 results, including matches you left after being
// destroyed (the replay and log stop then, so the result is otherwise unknown). While
// the log says that page is open, look every few seconds (you may scroll), read its
// text with PaddleOCR (Windows' own OCR as a fallback) and send the lines to the backend, which ties rows to
// matches (battles_ocr.py). Only text leaves this function; the picture isn't kept.
const BATTLES_SCREEN = /^WBP_BattleHistory_C/, BATTLES_EVERY = 10_000, BATTLES_MOST = 20;
const OCR_SCRIPT = fs.readFileSync(path.join(__dirname, 'ocr.ps1'), 'utf8');
let battlesLooks = 0, battlesLast = null, battlesBusy = false, battlesUntil = 0;
// The page's refresh button opens a minute in which the Battles page is read even if the
// log doesn't say it's open (a patch may rename it). Not in a match: the picture changes
// every frame there, so it would be read every few seconds for nothing.
function readBattlesSoon() { battlesUntil = Date.now() + 60_000; battlesLooks = 0; battlesLast = null; }
const battlesStatus = { reads: 0, saved: 0, last_at: null, last_result: null };
function ocr(file) {
  const command = `& { ${OCR_SCRIPT} } -Path '${file.replaceAll("'", "''")}' -Scale 3`;
  return new Promise((resolve, reject) => execFile(tyrWindow.POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (error, out) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(String(out).trim() || '[]')); } catch (e) { reject(e); }
    }));
}
async function readBattles() {
  const shot = await captureTyr();
  if (typeof shot === 'string') return shot;
  const raw = shot.toBitmap(), sample = require('node:crypto').createHash('sha1').update(raw).digest('hex');
  if (battlesLast === sample) return 'unchanged';
  battlesLast = sample;
  let lines;
  try { lines = await paddle.read(shot); }  // PaddleOCR models, as in the Wildgate tracker
  catch (error) {  // models missing or the runtime failed: fall back to Windows' own OCR
    log(`battles: PaddleOCR failed (${error.message}); using Windows OCR`);
    const file = path.join(os.tmpdir(), `tyr-up-stats-battles-${process.pid}.png`);
    await fs.promises.writeFile(file, shot.toPNG());
    try { lines = await ocr(file); } finally { fs.promises.rm(file, { force: true }).catch(() => {}); }
  }
  const res = await api(`${address()}api/battles-ocr`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tyr-Up-Stats': '1' },
    body: JSON.stringify({ lines: lines.slice(0, 500), width: shot.getSize().width, at: Date.now() }) });
  if (!res.ok) throw new Error(`battles-ocr HTTP ${res.status}`);
  const answer = await res.json();
  battlesStatus.reads++; battlesStatus.saved += answer.saved ?? 0; battlesStatus.last_at = Date.now();
  battlesStatus.last_result = `${answer.rows ?? 0} rows read, ${answer.saved ?? 0} matched`;
  log(`battles: ${battlesStatus.last_result}`);
  return true;
}
// A past match's scoreboard (opened by clicking a Battles row): the log names the match,
// so its result is tied to it exactly. A few tries each, since it may still be drawing.
const scoreboardTries = new Map();
async function readScoreboard(matchId) {
  const shot = await captureTyr();
  if (typeof shot === 'string') return shot;
  let lines;
  try { lines = await paddle.read(shot); }
  catch (error) {
    log(`scoreboard: PaddleOCR failed (${error.message}); using Windows OCR`);
    const file = path.join(os.tmpdir(), `tyr-up-stats-scoreboard-${process.pid}.png`);
    await fs.promises.writeFile(file, shot.toPNG());
    try { lines = await ocr(file); } finally { fs.promises.rm(file, { force: true }).catch(() => {}); }
  }
  const res = await api(`${address()}api/scoreboard-ocr`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tyr-Up-Stats': '1' },
    body: JSON.stringify({ match_id: matchId, lines: lines.slice(0, 500) }) });
  if (!res.ok) throw new Error(`scoreboard-ocr HTTP ${res.status}`);
  const answer = await res.json();
  log(`scoreboard: ${matchId.slice(0, 8)} ${answer.result ?? 'no result read'}`);
  return answer.result ? true : 'no result read';
}
async function battlesLoop() {
  try {
    tyrLog.read();
    const shown = tyrLog.scoreboardMatch;
    if (shown && config.readHud && port && !battlesBusy && !reading && (scoreboardTries.get(shown) ?? 0) < 3) {
      battlesBusy = true;
      try { scoreboardTries.set(shown, (await readScoreboard(shown)) === true ? 99 : (scoreboardTries.get(shown) ?? 0) + 1); }
      catch (error) { scoreboardTries.set(shown, (scoreboardTries.get(shown) ?? 0) + 1); log(`scoreboard: ${error.message}`); }
      finally { battlesBusy = false; }
    }
    const open = (tyrLog.screen != null && BATTLES_SCREEN.test(tyrLog.screen)) || (Date.now() < battlesUntil && !tyrLog.inMatch());
    if (!open) { battlesLooks = 0; battlesLast = null; }
    else if (config.readHud && port && !battlesBusy && !reading && battlesLooks < BATTLES_MOST) {
      battlesBusy = true; battlesLooks++;
      try { const r = await readBattles(); if (r !== true && r !== 'unchanged') log(`battles: ${r}`); } finally { battlesBusy = false; }
    }
  } catch (error) { log(`battles: ${error.message}`); }
  setTimeout(battlesLoop, BATTLES_EVERY);
}

// Tyr's log says when its match HUD opens, so the screen is only looked at in a match:
// first ~25 s in, again every 30 s until a read works, then every 4 minutes. If the log
// never names a screen (a patch changed it), falls back to looking every 30 s while Tyr runs.
const tyrLog = tyrWindow.logWatcher(path.join(process.env.LOCALAPPDATA || '', 'Tyr', 'Saved', 'Logs'));
let hudNext = 0, hudWasInMatch = false;
async function hudLoop() {
  try {
    tyrLog.read();
    const inMatch = tyrLog.inMatch(), known = tyrLog.screen !== null, now = Date.now();
    if (inMatch && !hudWasInMatch) hudNext = now + 25_000;
    hudWasInMatch = inMatch;
    if (config.readHud && port && !reading && now >= hudNext && (inMatch || (!known && await tyrRunning()))) {
      reading = true;
      try { hudNext = now + (await readHud() ? HUD_REST : HUD_LOOK); } finally { reading = false; }
    }
  } catch (error) { log(`hud: ${error.message}`); hudNext = Date.now() + HUD_IDLE; }
  setTimeout(hudLoop, 10_000);
}
// Watches for new matches here rather than in the page, so the tune plays and the
// result shows even while the window is closed or hidden behind a full-screen game.
let knownMatches = null, watchBusy = false;
async function watchMatches() {
  if (!port || watchBusy) return;
  watchBusy = true;
  try {
    const statusRes = await api(`${address()}api/status`);
    if (!statusRes.ok) return;
    const status = await statusRes.json();
    if (knownMatches !== null && status.matches > knownMatches) {
      const sRes = await api(`${address()}api/settings`);
      if (!sRes.ok) return;
      const l = status.latest, s = await sRes.json();
      const text = l ? `${l.won === true ? 'Win' : l.won === false ? 'Loss' : 'Match'} on ${l.map} with ${l.tank}${l.damage != null ? `: ${l.damage.toLocaleString()} damage, ${l.kills ?? 0} kills` : ''}${l.won == null ? ". Result unknown: click it on Tyr's Battles page and it is recorded" : ''}` : 'A new match was imported';
      chime.play(path.join(app.getPath('userData'), 'sound'), l?.won ?? null, s.sound, s.volume).then(played => { if (!played && s.sound !== 'off') log('sound: Windows could not play the tune'); }).catch(() => {});
      if (window) window.webContents.send('match', text);
      else {
        // The page shows this itself; with the window closed, the notice is the only place to say it.
        const tip = await api(`${address()}api/next-tip`).then(r => r.ok ? r.json() : null).then(found => found?.tip).catch(() => null);
        tray?.displayBalloon({ title: 'Tyr Up Stats', content: `${text}${tip ? `\nNext match: ${tip.do}. ${tip.why}` : ''}`.slice(0, 255), iconType: 'info' });
      }
    }
    knownMatches = status.matches;
  } catch (error) { log(`match watch: ${error.message}`); }
  finally { watchBusy = false; }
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
handle('get', () => ({ startWithWindows: config.startWithWindows, keepRunning: config.keepRunning, autoUpdate: config.autoUpdate, pickUpBuilds: config.pickUpBuilds, readHud: config.readHud, update, hud: hudStatus, battles: battlesStatus }));
handle('set', changes => {
  const allowed = Object.fromEntries(Object.entries(changes ?? {}).filter(([k, v]) => ['startWithWindows', 'keepRunning', 'autoUpdate', 'pickUpBuilds', 'readHud'].includes(k) && typeof v === 'boolean'));
  saveConfig(allowed);
  if ('startWithWindows' in allowed) applyStartup();
});
handle('copy', text => { if (typeof text === 'string' && text.length < 10_000) { lastCode = text.trim(); clipboard.writeText(text); } });
handle('open-data', async () => { const problem = await shell.openPath(dataDir()); if (problem) throw new Error(problem); });
handle('move-data', chooseData);
handle('check-update', checkForUpdate);
handle('refresh', () => { readBattlesSoon(); });
// The page's own sounds go through Windows too: Web Audio in the window was silent for some setups.
handle('chime', (won, style, volume) => chime.play(path.join(app.getPath('userData'), 'sound'),
  won === true || won === false ? won : null, ['chime', 'soft'].includes(style) ? style : 'chime',
  Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) : 60).then(played => { if (!played) log('sound: Windows could not play the tune'); return played; }));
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
  // Leave a trail if a process dies or the GPU resets, so a crash can be traced from desktop.log.
  app.on('render-process-gone', (_e, _wc, d) => log(`crash: window process gone (${d.reason}, code ${d.exitCode})`));
  app.on('child-process-gone', (_e, d) => log(`crash: ${d.type} process gone (${d.reason}, code ${d.exitCode})`));
  process.on('uncaughtException', err => log(`crash: uncaughtException: ${err?.stack ?? err}`));
  process.on('unhandledRejection', err => log(`crash: unhandledRejection: ${err?.stack ?? err}`));
  setInterval(() => { try { const m = process.memoryUsage().rss / 1048576; if (m > 1500) log(`memory: main process using ${Math.round(m)} MB`); } catch { /* ignore */ } }, 5 * 60_000).unref();
  app.whenReady().then(async () => {
    loadConfig();
    // Full screen is the one thing our own page may ask for; everything else (camera, location, notifications...) stays refused.
    const allowed = (contents, permission) => permission === 'fullscreen' && !!window && contents === window.webContents && contents.getURL().startsWith(address());
    session.defaultSession.setPermissionRequestHandler((contents, permission, answer) => answer(allowed(contents, permission)));
    session.defaultSession.setPermissionCheckHandler((contents, permission) => allowed(contents, permission));
    if (app.isPackaged) Menu.setApplicationMenu(null);
    await startBackend();
    makeTray();
    prepareUpdater();
    applyStartup();
    setInterval(pickUpBuild, 1000);
    setInterval(watchMatches, 5000);
    setTimeout(hudLoop, HUD_LOOK);
    setTimeout(battlesLoop, HUD_LOOK);
    if (!process.argv.includes('--hidden')) showWindow();
    if (updater) {
      const look = () => { if (config.autoUpdate) checkForUpdate(); };
      setTimeout(look, 10_000);
      setInterval(look, UPDATE_EVERY);
    }
  }).catch(fail);
}
