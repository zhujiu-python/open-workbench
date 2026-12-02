import { app, BrowserWindow, dialog } from 'electron';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createWorkbenchServer } from '../server/index.mjs';
import { createDesktopManager, protectWorkspace, securePreferences } from './runtime.mjs';

app.setName('Open Workbench');
const dataDir = path.resolve(process.env.OWB_DATA_DIR || path.join(app.getPath('appData'), 'OpenWorkbench'));
mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);
let workbench;
let desktop;
let mainWindow;
let shuttingDown = false;
let quitChecking = false;
const showWindows = process.env.OWB_DESKTOP_HIDDEN !== '1';
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } });
  app.whenReady().then(async () => {
    await mkdir(dataDir, { recursive: true });
    let savedDownloadDirectory;
    try{const saved=JSON.parse(await readFile(path.join(dataDir,'workbench.json'),'utf8'));if(typeof saved.settings?.downloadDirectory==='string'&&path.isAbsolute(saved.settings.downloadDirectory))savedDownloadDirectory=saved.settings.downloadDirectory;}catch(error){if(error.code!=='ENOENT')throw error;}
    desktop = createDesktopManager({ dataDir, showWindows, onRestartRequest:()=>{if(!showWindows)return{scheduled:false,requiresRestart:true};setTimeout(()=>{app.relaunch();app.quit();},150);return{scheduled:true};},downloadDirectory:savedDownloadDirectory||(showWindows?path.join(app.getPath('downloads'),'豆包管理器'):path.join(dataDir,'downloads')),onDownloadDirectoryChanged:directory=>workbench.store.update(state=>{state.settings.downloadDirectory=directory;}), getAccounts:()=>workbench?.store.snapshot().accounts??[], onDownload: async ({ filePath, name, mime }) => {
      if ((await stat(filePath)).size > 100 * 1024 * 1024) throw new Error('文件超过 100 MB，请在下载目录查看。');
      const response = await fetch(`${workbench.url}/api/assets/upload`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mime: mime || 'application/octet-stream', base64: (await readFile(filePath)).toString('base64'),origin:'account-download' }),
      });
      if (!response.ok) throw new Error((await response.json()).error || '素材入库失败。');
    } });
    await desktop.ready();
    workbench = await createWorkbenchServer({ dataDir, desktop, host: '127.0.0.1', port: 0 });
    mainWindow = new BrowserWindow({
      width: 1440, height: 900, minWidth: 1000, minHeight: 680,
      title: '豆包管理器 · 开源重构版', icon:path.resolve(import.meta.dirname,'../public/icon.ico'), frame: false, autoHideMenuBar: true, show: false,
      webPreferences: securePreferences({ backgroundThrottling: showWindows }),
    });
    protectWorkspace(mainWindow, new URL(workbench.url).origin, { showWindows });
    desktop.bindWorkspace(mainWindow,new URL(workbench.url).origin);
    mainWindow.once('ready-to-show', () => { if (showWindows) mainWindow.show(); });
    mainWindow.on('closed', () => { mainWindow = null; if (!shuttingDown) app.quit(); });
    await mainWindow.loadURL(`${workbench.url}/desktop.html`);
  }).catch(error => {
    dialog.showErrorBox('工作台启动失败', error.message);
    app.quit();
  });
  app.on('window-all-closed', () => { if (!shuttingDown) app.quit(); });
  app.on('before-quit', event => {
    if (shuttingDown) return;
    event.preventDefault();
    if(quitChecking)return;quitChecking=true;
    Promise.resolve().then(async () => {
      if(desktop&&!await desktop.prepareShutdown()){quitChecking=false;return false;}
      shuttingDown=true;
      if(mainWindow&&!mainWindow.isDestroyed())mainWindow.destroy();
      try { await workbench?.close(); } finally { await desktop?.close(); }
      return true;
    }).then(done=>{if(done)app.quit();}).catch(error=>{console.error('退出清理未完成：',error.message);if(shuttingDown)app.quit();else quitChecking=false;});
  });
}
