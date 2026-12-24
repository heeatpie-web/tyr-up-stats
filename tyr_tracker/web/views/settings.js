// Settings, grouped: player, look, sound, community, suggestions, performance, app, importing.
import { openNews } from '../news.js';
import { el, get, post, state, show, doing, toast, desktop, num, day, games, plural } from '../core.js';
import { card, empty, note } from '../ui.js';
import { replayWarning, replayNote } from './overview.js';

export const THEMES = [['slate', 'Slate'], ['midnight', 'Midnight'], ['ember', 'Ember'], ['contrast', 'High contrast'], ['paper', 'Paper (light)']];
export const updateText = u => ({
  off: 'Updates aren\'t set up for this copy yet.', checking: 'Checking…', current: 'You have the latest version.',
  loading: `Downloading version ${u?.version}…`, ready: `Version ${u?.version} installs when you quit.`, failed: 'Couldn\'t check for updates. Try again later.',
})[u?.state] ?? '';

const row = (title, text, control) => el('label', { class: 'row' }, el('span', {}, title, text ? el('small', {}, text) : null), control);
const toggle = (checked, change) => el('span', { class: 'switch' }, el('input', { type: 'checkbox', checked, onchange: doing(change) }), el('i', { 'aria-hidden': 'true' }));

export default async function settings() {
  const [s, h] = await Promise.all([get('/api/settings'), get('/api/health')]), app = await desktop?.get();
  const name = p => `${p.name ?? `Unknown (${p.steam_id.slice(-4)})`} (${games(p.games)})`;
  const group = (title, people) => people.length ? el('optgroup', { label: title }, people.map(p => el('option', { value: p.steam_id, selected: p.steam_id === s.me }, name(p)))) : null;
  const choose = doing(async e => {
    await post('/api/me', { steam_id: e.target.value });
    state.filter = { days: '', tank: '', map: '' }; state.heat.tank = ''; state.list = { result: 'all', map: '', tank: '' }; state.community = null;
    await show('record'); toast(`Now showing ${state.data.name ?? 'this player'}`);
  });
  const tick = (title, text, key) => row(title, text, toggle(app[key], e => desktop.set({ [key]: e.target.checked })));
  state.updateLabel = el('span', { class: 'note' }, updateText(app?.update));
  const setSound = async body => { const r = await post('/api/settings', body); state.sound = { sound: r.sound, volume: r.volume }; return r; };
  let lastVolume = s.volume > 0 ? s.volume : 60;
  const volLabel = el('span', { class: 'vol-value' }, `${s.volume}%`);
  const volSlider = el('input', { type: 'range', min: 0, max: 100, step: 5, value: s.volume, 'aria-label': 'Volume',
    oninput: e => { volLabel.textContent = `${e.target.value}%`; muteBtn.textContent = +e.target.value === 0 ? 'Unmute' : 'Mute'; },
    onchange: doing(async e => { const v = +e.target.value; if (v > 0) lastVolume = v; await setSound({ volume: v }); state.chime(false, true); }) });
  const muteBtn = el('button', { class: 'act', type: 'button', onclick: doing(async () => {
    const next = +volSlider.value === 0 ? lastVolume : 0;
    volSlider.value = next; volLabel.textContent = `${next}%`; muteBtn.textContent = next === 0 ? 'Unmute' : 'Mute';
    await setSound({ volume: next }); if (next > 0) state.chime(false, true);
  }) }, s.volume === 0 ? 'Unmute' : 'Mute');
  return [el('div', { class: 'settings' },
    el('div', { class: 'settings-index', role: 'navigation', 'aria-label': 'Settings sections' }, ['Player', 'Look', 'Sound', 'Community', 'Suggestions', 'Performance', desktop && 'App', 'Importing', 'About'].filter(Boolean)
      .map(t => el('a', { href: `#set-${t.toLowerCase()}`, onclick: e => { e.preventDefault(); document.getElementById(`set-${t.toLowerCase()}`)?.scrollIntoView({ block: 'start' }); } }, t))),
    el('div', { class: 'settings-body' },
      card({ eyebrow: 'Player', title: 'Active player', id: 'set-player', summary: 'All stats are for this player. Accounts that played on this PC have their full history. Anyone else only has the matches you shared that have a replay.' },
        s.people.length ? el('select', { 'aria-label': 'Active player', onchange: choose }, s.me ? null : el('option', { value: '', disabled: true, selected: true }, 'Choose a player'),
          group('Played on this PC', s.people.filter(p => p.local)), group('Seen in your matches', s.people.filter(p => !p.local)))
          : empty('No players yet.', 'They appear after the first imported match.')),
      card({ eyebrow: 'Look', title: 'Colors', id: 'set-look', summary: 'Every chart follows the theme.' }, el('div', { class: 'themes' }, THEMES.map(([key, title]) => el('button', { type: 'button', 'data-theme': key, 'aria-pressed': String(s.theme === key),
        onclick: doing(async () => { await post('/api/settings', { theme: key }); state.setTheme(key); await show('settings'); }) }, el('i'), el('span', {}, title))))),
      card({ eyebrow: 'Sound', title: 'Match sounds', id: 'set-sound', summary: 'A short tune when a match is imported: rising for a win, falling for a loss.' },
        row('Sound', null, el('select', { 'aria-label': 'Match sound', onchange: doing(async e => { await setSound({ sound: e.target.value }); state.chime(true); }) },
          [['chime', 'Chime'], ['soft', 'Soft'], ['off', 'Off']].map(([v, text]) => el('option', { value: v, selected: s.sound === v }, text)))),
        row('Volume', 'Adjusts both in-app and background match chimes.', el('span', { class: 'vol-control' }, volSlider, volLabel, muteBtn)),
        el('div', { class: 'tools' }, el('button', { class: 'act', type: 'button', onclick: () => state.chime(true, true) }, 'Try a win'), el('button', { class: 'act', type: 'button', onclick: () => state.chime(false, true) }, 'Try a loss'))),
      card({ eyebrow: 'Community', title: 'Community data', id: 'set-community', summary: 'Used by the Meta page and the "everyone" comparisons.' },
        row('Fetch community data', 'Fetch community data: tank win rates and popular builds from TyrStats, Steam patch notes and players online. Only public pages; nothing about you is sent.',
          toggle(s.community, async e => { await post('/api/settings', { community: e.target.checked }); state.community = null; toast(e.target.checked ? 'Community data on. It arrives in a few minutes.' : 'Community data off.'); }))),
      card({ eyebrow: 'Suggestions', title: 'Suggestions', id: 'set-suggestions', summary: 'How sure a pattern must be before the app suggests it.' },
        row('Games needed before suggesting a component', 'Higher is more reliable. Lower gives suggestions sooner.',
          el('input', { type: 'number', min: 1, max: 100, value: s.min_games, 'aria-label': 'Games needed', onchange: doing(async e => {
            const raw = Math.round(+e.target.value);
            if (!Number.isFinite(raw) || raw < 1) { e.target.value = s.min_games; return; }
            const r = await post('/api/settings', { min_games: Math.min(100, raw) }); e.target.value = r.min_games; s.min_games = r.min_games;
          }) }))),
      card({ eyebrow: 'Performance', title: 'Performance', id: 'set-performance', summary: 'Keep the app light while you play.' },
        row('Wait for Tyr to close before reading replays', 'New replays are still copied right away, so none is lost. Reading them takes a few seconds of CPU each, which this leaves for after you play.',
          toggle(s.pause_while_playing, e => post('/api/settings', { pause_while_playing: e.target.checked }))),
        row('Look for new matches every', 'Less often uses a little less of your PC between matches.',
          el('select', { 'aria-label': 'Look for new matches every', onchange: doing(e => post('/api/settings', { check_every: +e.target.value })) },
            [[10, '10 seconds'], [30, '30 seconds'], [60, 'minute'], [120, '2 minutes']].map(([v, text]) => el('option', { value: v, selected: s.check_every === v }, text))))),
      desktop ? card({ eyebrow: 'App', title: 'Desktop app', id: 'set-app', summary: 'How the app starts, runs and updates.' },
        tick('Start with Windows', 'Starts hidden in the tray, so no match is missed.', 'startWithWindows'),
        tick('Keep running when closed', 'Closing the window leaves the app importing in the tray.', 'keepRunning'),
        tick('Save builds I export', 'While on, checks the clipboard for Tyr build codes, so pressing Export in Tyr saves the build here and counts your next matches on that tank toward it. Anything else you copy is ignored.', 'pickUpBuilds'),
        tick('Read my build from the HUD', 'While Tyr is running, looks for the shell and component icons on your HUD until it finds them, then only now and then, since they don\'t change mid-match. Each match counts toward the saved build you really used. Only the icon names are kept, never a picture.', 'readHud'),
        tick('Update automatically', 'Downloads updates in the background and installs them when you quit.', 'autoUpdate'),
        el('div', { class: 'tools', style: 'margin:16px 0 0' }, el('button', { class: 'act', type: 'button', onclick: doing(() => desktop.openData()) }, 'Open data folder'),
          el('button', { class: 'act', type: 'button', onclick: doing(() => desktop.moveData()) }, 'Use another data folder'),
          el('button', { class: 'act', type: 'button', onclick: doing(() => desktop.checkForUpdate()) }, 'Check for updates'), state.updateLabel)) : null,
      importing(h, app),
      card({ eyebrow: 'About', title: 'About', id: 'set-about' },
        el('p', {}, `Tyr Up Stats ${s.version}. Game data version ${s.game_data ?? 'unknown'}.${state.data?.last_check ? ` Last looked for new matches ${day(state.data.last_check)}.` : ''}`),
        el('p', {}, 'Your stats stay on this PC.'),
        el('div', { class: 'tools' }, el('button', { class: 'act', type: 'button', onclick: () => openNews('0') }, 'What\'s new')),
        el('h3', {}, 'Credits and licences'),
        el('p', {}, 'Tyr, its map pictures, icons and tank models belong to Stoke Games, Inc. They come from Stoke Games\' public GameData files and are used under the Stoke Games Data and Assets License. This is a fan project: Stoke Games doesn\'t make, sponsor or endorse it.'),
        el('ul', { class: 'credits' }, [['Replay decoder', 'tyr-replay-tools by legomaster188, with parts of FortniteReplayDecompressor by Shiqan (MIT)'], ['Win rates and popular builds', 'TyrStats, uploaded by its community'], ['Community averages', '938 matches shared by other players (CC0)'],
          ['Talent points from replays', 'the idea of comparing base with real stats is PoPi\'s'], ['Reading your build from the screen', 'PaddleOCR (Apache 2.0) with ONNX Runtime (MIT)'], ['App', 'Electron and Python']].map(([what, who]) => el('li', {}, el('b', {}, what), ` ${who}`))),
        el('details', { class: 'notices', ontoggle: e => { const box = e.currentTarget.querySelector('pre'); if (e.currentTarget.open && !box.textContent) fetch('/notices.txt').then(r => r.ok ? r.text() : Promise.reject()).then(t => { box.textContent = t; }).catch(() => { box.textContent = 'Could not open the licences. They are in notices.txt, in the app\'s folder.'; }); } },
          el('summary', {}, 'Full licence texts'), el('pre', { tabindex: 0, 'aria-label': 'Licence texts' })))))];
}

// What the HUD reader has done: desktop.get().hud = {reads, last_read_at, last_attempt_at, last_result}.
function hudLine(app) {
  if (!app) return null;
  const hud = app.hud, time = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = ms => { const t = new Date(ms), today = new Date().toDateString() === t.toDateString(); return today ? time(ms) : `${day(ms)}`; };
  let text, tone = 'info';
  if (!app.readHud) text = 'Loadout reading is off. Turn on "Read my build from the HUD" above to count matches toward the build you really used.';
  else if (!hud) return null;
  else if (hud.reads && hud.last_read_at) text = `Loadout reading: ${plural(hud.reads, 'read')} since the app started, the last during your match at ${when(hud.last_read_at)}.`;
  else text = 'Waiting for your next match (reads only while you\'re in a match).';
  const tried = hud?.last_attempt_at && hud.last_result && hud.last_result !== 'read'
    ? `Last try at ${when(hud.last_attempt_at)}: ${String(hud.last_result).replace(/\.$/, '')}.` : null;
  if (tried && app.readHud) tone = 'warn';
  return el('div', { class: `finding tone-${tone} hud-status` }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, '◉'), el('p', {}, text, tried ? el('small', {}, tried) : null));
}

function importing(h, app) {
  const problems = [
    !h.tyr_folder && 'Tyr\'s replay folder wasn\'t found. Start Tyr once, and turn on replay saving in its settings if it\'s off.',
    h.waiting && `${h.waiting} copied ${h.waiting === 1 ? 'replay is' : 'replays are'} waiting to be read. That happens after Tyr closes if "Wait for Tyr to close" is on.`,
    h.failed.length && `${h.failed.length} ${h.failed.length === 1 ? 'replay' : 'replays'} couldn't be read. Usually a game patch changed the replay format; an app update fixes it.`,
    h.missing_copy > 0 && `${h.missing_copy} read ${h.missing_copy === 1 ? 'replay has' : 'replays have'} no copy in the data folder, so they can't be read again after an update.`,
  ].filter(Boolean);
  const line = (label, value) => el('tr', {}, el('td', {}, label), el('td', { class: 'num' }, value));
  return card({ eyebrow: 'Importing', title: 'Importing', id: 'set-importing', summary: problems.length ? 'Something needs a look.' : 'Working. Every replay Tyr saved has been copied and read.' },
    replayWarning(h), replayNote(h), hudLine(app),
    problems.length ? el('div', { class: 'findings' }, problems.map(text => el('div', { class: 'finding tone-warn' }, el('span', { class: 'glyph', 'aria-hidden': 'true' }, '!'), el('p', {}, text)))) : null,
    el('table', { class: 'dense' }, el('tbody', {},
      line('Replays in Tyr\'s folder now', h.tyr_folder ? `${num(h.in_game_folder)}${h.newest_in_game ? `, newest ${day(h.newest_in_game)}` : ''}` : 'folder not found'),
      line('Replays copied to the data folder', num(h.copied)), line('Read into matches', num(h.read)),
      line('Matches known only from Tyr\'s log', num(h.log_only)), h.recent ? line('Recent matches without a replay', `${h.recent_without_replay ?? 0} of ${h.recent}`) : null,
      line('Last looked', h.last_check ? day(h.last_check) : 'not yet'),
      h.backups ? line('Automatic backups', h.backups.count ? `${h.backups.count} saved (${(h.backups.total_bytes / 1048576).toFixed(1)} MB), latest ${day(h.backups.latest_at)}` : 'none yet') : null)),
    el('div', { class: 'tools', style: 'margin:12px 0 0' },
      el('button', { class: 'act', type: 'button', onclick: doing(async () => { const b = await post('/api/backup', {}); toast(b.name ? `Saved backup ${b.name}` : 'Backup skipped.'); await show('settings'); }) }, 'Back up database now')),
    h.failed.length ? el('details', { class: 'table-view' }, el('summary', {}, 'Replays that failed'),
      el('table', { class: 'dense' }, el('tbody', {}, h.failed.map(f => line(`${f.sha} · ${day(f.at)}`, f.error))))) : null,
    note('Tyr keeps only its newest replays, so this app copies each one as soon as it appears. Copies are what get read, and they stay in the data folder. Automatic backups run every 6 hours with tiered retention (4 recent, 7 daily, 4 weekly).'));
}
