const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Renderer console → log file (for headless verification and user bug reports)
let logStream = null;
function openLog() {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    logStream = fs.createWriteStream(path.join(dir, 'renderer.log'), { flags: 'a' });
    logStream.write(`\n==== boot ${new Date().toISOString()} ====\n`);
  } catch (_) { /* logging is best-effort */ }
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 960,
    minHeight: 540,
    backgroundColor: '#010914',
    autoHideMenuBar: true,
    fullscreen: false,
    title: 'SUBMARINE - 潜水艦作戦',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  win.loadFile(path.join(__dirname, '..', 'index.html'));

  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (logStream) logStream.write(`[${level}] ${message} (${sourceId}:${line})\n`);
  });

  // external links → default browser, never in-app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('closed', () => { win = null; });
}

ipcMain.handle('fullscreen:toggle', () => {
  if (!win) return false;
  win.setFullScreen(!win.isFullScreen());
  return win.isFullScreen();
});
ipcMain.handle('fullscreen:get', () => (win ? win.isFullScreen() : false));
ipcMain.handle('app:quit', () => app.quit());

app.whenReady().then(() => {
  openLog();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (logStream) logStream.end();
  app.quit();
});
