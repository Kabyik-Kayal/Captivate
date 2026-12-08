// Electron main process: a desktop shell around the Captivate showtime server.
import { app, BrowserWindow, dialog, ipcMain, screen, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkShowFile, startSession } from '../dist/app/session.js';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..');
const webRoot = join(appRoot, 'web');
const iconPath = join(appRoot, 'build', 'icon.png');

/** @type {import('../dist/app/session.js').Session | undefined} */
let session;
/** @type {BrowserWindow | undefined} */
let launcher;
const shows = new Set();

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (launcher) {
    if (launcher.isMinimized()) launcher.restore();
    launcher.focus();
  }
});

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
const stateDir = () => join(app.getPath('userData'), 'state');

function readSettings() {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }, null, 2));
}

/** The sample show ships inside the app; a user-chosen file is used as is. */
const samplePath = () => join(appRoot, 'shows', 'sample.cue.txt');

function guard(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!session || !url.startsWith(`http://localhost:${session.info.port}/`)) {
      if (!url.startsWith('file:')) e.preventDefault();
    }
  });
}

function createLauncher() {
  launcher = new BrowserWindow({
    width: 760,
    height: 780,
    minWidth: 560,
    minHeight: 560,
    title: 'Captivate',
    icon: iconPath,
    backgroundColor: '#0b0b0f',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  guard(launcher);
  void launcher.loadFile(join(here, 'launcher', 'index.html'));
  launcher.on('closed', () => {
    launcher = undefined;
    // Without the launcher there is no way to stop showtime: end it, which also closes its windows.
    void stopSession();
  });
}

async function stopSession() {
  for (const w of shows) w.close();
  shows.clear();
  const s = session;
  session = undefined;
  await s?.stop();
}

function openShowWindow(url, { projector }) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const external = displays.find((d) => d.id !== primary.id);
  const target = projector ? (external ?? primary) : primary;
  const win = new BrowserWindow({
    x: target.bounds.x + 40,
    y: target.bounds.y + 40,
    width: projector ? 1280 : 1200,
    height: projector ? 720 : 800,
    title: projector ? 'Captivate projector' : 'Captivate operator',
    icon: iconPath,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  guard(win);
  if (projector && external) win.setFullScreen(true);
  void win.loadURL(url);
  shows.add(win);
  win.on('closed', () => shows.delete(win));
  return win;
}

ipcMain.handle('settings:get', () => readSettings());

ipcMain.handle('show:pick', async () => {
  const r = await dialog.showOpenDialog(launcher, {
    title: 'Open a cue script',
    properties: ['openFile'],
    filters: [{ name: 'Cue scripts', extensions: ['txt', 'json'] }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? undefined : r.filePaths[0];
});

ipcMain.handle('show:sample', () => samplePath());

ipcMain.handle('show:check', (_e, file) => checkShowFile(String(file)));

ipcMain.handle('session:start', async (_e, file, opts) => {
  try {
    await stopSession();
    const fresh = opts?.fresh === true;
    session = await startSession({ file: String(file), webRoot, stateDir: stateDir(), port: 8080, resume: fresh ? 'fresh' : 'auto' });
    writeSettings({ lastShow: String(file) });
    return { ok: true, info: session.info };
  } catch (e) {
    // Port 8080 busy: let the OS choose one rather than fail the show.
    if (/EADDRINUSE/.test(String(e?.message))) {
      try {
        session = await startSession({ file: String(file), webRoot, stateDir: stateDir(), port: 0, resume: opts?.fresh ? 'fresh' : 'auto' });
        writeSettings({ lastShow: String(file) });
        return { ok: true, info: session.info };
      } catch (e2) {
        return { ok: false, error: String(e2?.message ?? e2) };
      }
    }
    return { ok: false, error: String(e?.message ?? e) };
  }
});

ipcMain.handle('session:stop', async () => {
  await stopSession();
});

ipcMain.handle('window:operator', () => {
  if (session) openShowWindow(session.info.operatorUrl, { projector: false });
});

ipcMain.handle('window:projector', () => {
  if (session) openShowWindow(session.info.projectorUrl, { projector: true });
});

ipcMain.handle('open:external', (_e, url) => {
  if (/^https?:\/\//.test(String(url))) void shell.openExternal(String(url));
});

app.whenReady().then(() => {
  if (!existsSync(webRoot)) {
    dialog.showErrorBox('Captivate', `Web files not found: ${webRoot}`);
    app.quit();
    return;
  }
  createLauncher();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createLauncher();
  });
});

app.on('window-all-closed', () => {
  void stopSession().finally(() => app.quit());
});

app.on('before-quit', () => {
  void session?.stop();
});
