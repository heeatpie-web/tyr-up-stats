const { contextBridge, ipcRenderer } = require('electron');

// Electron adds its own text in front of error messages; show only ours.
const call = (name, ...args) => ipcRenderer.invoke(name, ...args).catch(error => {
  throw new Error(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
});

contextBridge.exposeInMainWorld('tyrDesktop', {
  get: () => call('get'),
  set: changes => call('set', changes),
  copy: text => call('copy', text),
  openData: () => call('open-data'),
  moveData: () => call('move-data'),
  checkForUpdate: () => call('check-update'),
  refresh: () => call('refresh'),
  chime: (won, style, volume) => call('chime', won, style, volume),
  feedbackPicture: () => call('feedback-picture'),
  feedback: (text, page) => call('feedback', text, page),
  onBuild: work => { ipcRenderer.on('build', (_event, text) => work(text)); },
  onMatch: work => { ipcRenderer.on('match', (_event, text) => work(text)); },
  onUpdate: work => { ipcRenderer.on('update', (_event, update) => work(update)); },
});
