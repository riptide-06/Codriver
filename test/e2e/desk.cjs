// A pretend work app: a budget sheet with a typo, a message box and a Send button. It logs every real click and key.
const { app, BrowserWindow, ipcMain } = require('electron');
const { appendFileSync } = require('node:fs');
const log = process.env.DESK_LOG;
app.whenReady().then(() => {
  const w = new BrowserWindow({ x: 60, y: 40, width: 1160, height: 640, title: 'Fall budget', webPreferences: { nodeIntegration: true, contextIsolation: false } });
  w.loadFile(require('node:path').join(__dirname, 'desk.html'));
  w.webContents.on('page-title-updated', (e, t) => w.setTitle(t));
  ipcMain.on('did', (_e, d) => appendFileSync(log, JSON.stringify({ at: Date.now(), ...d }) + '\n'));
  ipcMain.on('title', (_e, t) => w.setTitle(t));
});
