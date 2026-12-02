import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(path.join(os.tmpdir(), 'owb-desktop-test-'));
const resultPath = path.join(temp, 'result.json');
const runtimePath = path.join(root, 'electron', 'runtime.mjs');
const productionSource = `
import { app } from 'electron';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import ${JSON.stringify(pathToFileURL(path.join(root,'electron','main.mjs')).href)};
let done = false;
app.on('browser-window-created', (_event, window) => window.webContents.once('did-finish-load', async () => {
 if(done) return; done = true;
 try {
   const origin = new URL(window.webContents.getURL()).origin;
   const shellResponse = await fetch(origin + '/desktop.html'); assert.equal(shellResponse.status,200,'desktop shell resource must exist');
   await shellResponse.text();
   for(const resource of ['/desktop.js','/desktop.css']) { const response=await fetch(origin+resource);assert.equal(response.status,200,'desktop shell dependency must exist: '+resource);await response.text(); }
   assert.equal(await window.webContents.executeJavaScript('document.title'),'豆包管理器 · 开源重构版','desktop shell title must match the reconstructed reference');
   const health = await (await fetch(origin + '/api/health')).json(); assert.equal(health.ok,true);
   const status = await (await fetch(origin + '/api/desktop/status')).json(); assert.equal(status.available,true);
   const tabState = await (await fetch(origin + '/api/desktop/tabs')).json();assert.ok(Array.isArray(tabState.tabs));
   await window.webContents.executeJavaScript('new Promise((resolve,reject)=>{const start=Date.now();function check(){if(document.querySelector("#browser-state")?.textContent==="就绪")return resolve(true);if(Date.now()-start>4000)return reject(new Error("Desktop renderer did not reach ready state"));setTimeout(check,30);}check();})');
   const before = await (await fetch(origin + '/api/state')).json();
   if(process.env.OWB_SMOKE_PHASE === 'production-initial') {
     const response = await fetch(origin + '/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'desktop restart fixture',description:'disposable smoke fixture'})});
     assert.equal(response.status,201);
     await response.json();
   } else assert.ok(before.projects.some(p=>p.name === 'desktop restart fixture'));
   const prefs=window.webContents.getLastWebPreferences(); assert.equal(prefs.sandbox,true); assert.equal(prefs.nodeIntegration,false);
   assert.equal(window.isVisible(),false);
   await writeFile(${JSON.stringify(resultPath)},JSON.stringify({ok:true,checks:[process.env.OWB_SMOKE_PHASE === 'production-initial' ? 'actual desktop entry starts HTTP and renders UI hidden' : 'actual desktop restart restores saved project']},null,2));
 } catch(error) { await writeFile(${JSON.stringify(resultPath)},JSON.stringify({ok:false,checks:[],error:error.stack},null,2)); }
 app.quit();
}));
`;
const source = `
import { app, BrowserWindow, session } from 'electron';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile, readFile } from 'node:fs/promises';
import { mkdirSync, appendFileSync } from 'node:fs';
import { createDesktopManager, protectWorkspace, securePreferences, isWebURL } from ${JSON.stringify(new URL(`file:///${runtimePath.replaceAll('\\', '/')}`).href)};
const trace = message => appendFileSync(${JSON.stringify(path.join(temp, 'trace.log'))},message+'\\n');
trace('main loaded');
mkdirSync(${JSON.stringify(path.join(temp, 'profile'))}, { recursive: true });
app.setPath('userData', ${JSON.stringify(path.join(temp, 'profile'))});
let desktop, web, mainWindow;
const checks = [];
async function runTest() {
try {
 trace('app ready');
 web = createServer((request, response) => {
   if(request.url === '/download') { response.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="fixture.txt"'}); response.end('local download fixture'); return; }
   response.setHeader('Content-Type','text/html; charset=utf-8'); response.end('<!doctype html><title>Local isolated fixture</title><p>fixture</p>');
 });
 await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
 const url = 'http://127.0.0.1:' + web.address().port;
 let finishDownload; const downloaded = new Promise(resolve=>finishDownload=resolve);
 desktop = createDesktopManager({ dataDir: ${JSON.stringify(path.join(temp, 'profile'))}, showWindows: false, onDownload:info=>finishDownload(info) });
 mainWindow = new BrowserWindow({show:false,width:1200,height:900,webPreferences:securePreferences()});
 await mainWindow.loadURL(url);desktop.bindWorkspace(mainWindow,new URL(url).origin);
 const a = {id:'account_a',name:'A',url}, b = {id:'account_b',name:'B',url};
 await desktop.openAccount(a); await desktop.openAccount(b);
 const wa = desktop.getView(a.id), wb = desktop.getView(b.id);
 if(process.env.OWB_SMOKE_PHASE !== 'reopen') {
   await wa.webContents.executeJavaScript('document.cookie = "fixture=A; path=/; SameSite=Lax; Max-Age=3600"');
   await wb.webContents.executeJavaScript('document.cookie = "fixture=B; path=/; SameSite=Lax; Max-Age=3600"');
 }
 assert.equal((await wa.webContents.session.cookies.get({name:'fixture'}))[0].value, 'A');
 assert.equal((await wb.webContents.session.cookies.get({name:'fixture'}))[0].value, 'B');
 assert.notEqual(wa.webContents.session, wb.webContents.session);
 assert.equal(BrowserWindow.getAllWindows().length,1);
 desktop.setView({visible:true,bounds:{x:250,y:100,width:800,height:600}});
 assert.ok(mainWindow.contentView.children.includes(wb));assert.ok(!mainWindow.contentView.children.includes(wa));
 desktop.actionTab(a.id,'activate');assert.ok(mainWindow.contentView.children.includes(wa));assert.ok(!mainWindow.contentView.children.includes(wb));
 desktop.setView({visible:false});assert.ok(!mainWindow.contentView.children.includes(wa));
 desktop.setView({visible:true,bounds:{x:250,y:100,width:800,height:600}});assert.equal(wa.getVisible(),true);
 checks.push('account views embed and switch inside one window; modal hide detaches native view');
 await wa.webContents.executeJavaScript('(()=>{const input=document.createElement("input");input.id="focus-fixture";input.value="retained draft";document.body.append(input);input.focus();input.setSelectionRange(2,5);})()');
 desktop.setView({visible:true,bounds:{x:250,y:100,width:780,height:590}});
 assert.deepEqual(await wa.webContents.executeJavaScript('({id:document.activeElement.id,value:document.activeElement.value,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd})'),{id:'focus-fixture',value:'retained draft',start:2,end:5});
 checks.push('updating active native bounds preserves DOM focus draft and text selection');
 const resized=new Promise(resolve=>mainWindow.once('resize',resolve));mainWindow.setContentSize(1180,860);await resized;
 assert.ok(mainWindow.contentView.children.includes(wa));
 const resizedBounds=wa.getBounds(),resizedSize=mainWindow.getContentSize();assert.ok(resizedBounds.x+resizedBounds.width<=resizedSize[0]);assert.ok(resizedBounds.y+resizedBounds.height<=resizedSize[1]);
 desktop.setView({visible:true,bounds:{x:250,y:100,width:99999,height:99999}});
 const clipped=wa.getBounds(),size=mainWindow.getContentSize();assert.ok(clipped.x+clipped.width<=size[0]);assert.ok(clipped.y+clipped.height<=size[1]);
 assert.ok(mainWindow.contentView.children.includes(wa));
 checks.push('window resize retains a safely clamped native view until updated renderer bounds arrive');
 checks.push('two accounts maintain separate cookies'); trace(checks.at(-1));
 if(process.env.OWB_SMOKE_PHASE === 'reopen') checks.push('new Electron process restores each persisted cookie jar');
 desktop.closeAccount(a.id); await desktop.openAccount(a);
 assert.equal((await desktop.getView(a.id).webContents.session.cookies.get({name:'fixture'}))[0].value, 'A');
 checks.push('closed tab reopen retains its account session'); trace(checks.at(-1));
 const again = await desktop.openAccount(a); assert.equal(again.reused,true);
 assert.equal(desktop.status().openAccounts.length,2);
 checks.push('reopening same account reuses its native view'); trace(checks.at(-1));
 const systemRoute=await desktop.getView(a.id).webContents.session.resolveProxy('https://example.invalid');
 await desktop.openAccount({...a,proxy:'socks5://127.0.0.1:9'});
 assert.match(await desktop.getView(a.id).webContents.session.resolveProxy('https://example.invalid'),/SOCKS5 127.0.0.1:\\d+/);
 await desktop.openAccount(a);
 assert.equal(await desktop.getView(a.id).webContents.session.resolveProxy('https://example.invalid'),systemRoute);
 checks.push('per-account proxy applies and resets'); trace(checks.at(-1));
 const prefs = wb.webContents.getLastWebPreferences();
 assert.equal(prefs.nodeIntegration,false); assert.equal(prefs.contextIsolation,true); assert.equal(prefs.sandbox,true); assert.equal(prefs.webSecurity,true);
 assert.equal(await wb.webContents.executeJavaScript('typeof require'), 'undefined');
 assert.equal(isWebURL('file:///C:/Windows/win.ini'),false); assert.equal(isWebURL('javascript:alert(1)'),false);
 checks.push('remote page has no Node access and non-web protocols are rejected'); trace(checks.at(-1));
 const childPromise = new Promise(resolve=>wb.webContents.once('did-create-window',resolve));
 await wb.webContents.executeJavaScript('window.open(' + JSON.stringify(url + '/oauth') + '); undefined');
 const child = await Promise.race([childPromise,new Promise((_,reject)=>setTimeout(()=>reject(new Error('OAuth popup timeout')),5000))]);
 assert.equal(child.webContents.session,wb.webContents.session);
 assert.equal(child.webContents.getLastWebPreferences().sandbox,true);
 checks.push('OAuth popup preserves the originating account session'); trace(checks.at(-1));
 wb.webContents.downloadURL(url + '/download');
 const savedDownload = await Promise.race([downloaded,new Promise((_,reject)=>setTimeout(()=>reject(new Error('download timeout')),5000))]);
 assert.equal(await readFile(savedDownload.filePath,'utf8'),'local download fixture');
 assert.equal(savedDownload.name,'fixture.txt');
 checks.push('native download saves complete local bytes'); trace(checks.at(-1));
 const c={id:'account_c',name:'C',url};await desktop.openAccount(c);
 desktop.actionTab(a.id,'activate');desktop.actionTab(a.id,'close');assert.equal(desktop.tabs().activeId,c.id);
 desktop.actionTab(c.id,'close');assert.equal(desktop.tabs().activeId,b.id);
 checks.push('closing active account tab chooses right neighbour then left neighbour');
 await desktop.openTool('assets');assert.ok(BrowserWindow.getAllWindows().some(w=>w.webContents.getURL()===url+'/index.html?tool=assets#/assets'));
 checks.push('tool window shares internal service while account view stays in main window');

 desktop.setView({visible:false});
 let viewer; const externalTargets=[];
 protectWorkspace(mainWindow, new URL(url).origin,{showWindows:false,openExternal:value=>externalTargets.push(value),onViewer:window=>{viewer=window;}}); await mainWindow.loadURL(url);
 assert.equal(mainWindow.webContents.getLastWebPreferences().nodeIntegration,false);
 assert.equal(mainWindow.webContents.getLastWebPreferences().contextIsolation,true);
 checks.push('workspace shell uses sandboxed isolated renderer'); trace(checks.at(-1));
 await mainWindow.webContents.executeJavaScript('window.open(' + JSON.stringify(url + '/media/fixture') + '); undefined');
 assert.ok(viewer);
 if(viewer.webContents.isLoading()) await new Promise(resolve=>viewer.webContents.once('did-finish-load',resolve));
 assert.equal(viewer.webContents.getURL(),url + '/media/fixture');
 assert.equal(viewer.webContents.getLastWebPreferences().nodeIntegration,false);
 assert.equal(viewer.webContents.getLastWebPreferences().sandbox,true);
 checks.push('local media opens in sandboxed viewer'); trace(checks.at(-1));
 await mainWindow.webContents.executeJavaScript('window.open("https://example.invalid/result"); undefined');
 assert.deepEqual(externalTargets,['https://example.invalid/result']);
 assert.equal(mainWindow.webContents.getURL(),url + '/');
 checks.push('external result routes to bounded external opener without replacing workspace'); trace(checks.at(-1));
 await writeFile(${JSON.stringify(resultPath)},JSON.stringify({ok:true,checks},null,2));
} catch(error) {
 await writeFile(${JSON.stringify(resultPath)},JSON.stringify({ok:false,checks,error:error.stack},null,2));
} finally {
 mainWindow?.destroy(); await desktop?.close(); if(web) await new Promise(resolve=>web.close(resolve)); app.exit(0);
}
}
app.whenReady().then(runTest);
`;

try {
  await writeFile(path.join(temp, 'package.json'), JSON.stringify({ type: 'module', main: 'smoke-main.mjs' }));
  await writeFile(path.join(temp, 'smoke-main.mjs'), source);
  let executable = process.env.OWB_ELECTRON;
  if (!executable) {
    const expected = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
    try { await access(expected); executable = expected; }
    catch { throw new Error('未找到官方 Electron 运行时，请先在项目目录执行 npm install，或通过 OWB_ELECTRON 指定兼容运行时。'); }
  }
  async function run(phase) {
  const child = spawn(executable, [temp, '--disable-gpu', '--no-first-run'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, OWB_SMOKE_PHASE: phase, OWB_DESKTOP_HIDDEN:'1', OWB_DATA_DIR:path.join(temp,'production-data') } });
  let stderr = '', stdout = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.on('data', chunk => { stdout += chunk; });
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 20000);
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  clearTimeout(timeout);
  if(timedOut) throw new Error(`桌面检查 ${phase} 未能在20秒内正常退出。${stdout.slice(-1200)} ${stderr.slice(-2000)}`);
  if(exitCode !== 0) throw new Error(`桌面检查 ${phase} 退出码 ${exitCode}。${stderr.slice(-2000)}`);
  let result;
  try { result = JSON.parse(await readFile(resultPath, 'utf8')); }
  catch { let trace = ''; try { trace = await readFile(path.join(temp,'trace.log'),'utf8'); } catch {} throw new Error(`桌面测试未生成结果。执行边界：${trace} ${stderr.slice(-2500)}`); }
  return result;
  }
  const first = await run('initial');
  if (!first.ok) { console.log(JSON.stringify(first,null,2)); process.exitCode=1; }
  else {
    await rm(resultPath,{force:true});
    const reopened = await run('reopen');
    const checks=[...first.checks,...reopened.checks];
    let final = reopened;
    if(final.ok) {
      await writeFile(path.join(temp,'smoke-main.mjs'),productionSource);
      for(const phase of ['production-initial','production-reopen']) {
        await rm(resultPath,{force:true});
        final = await run(phase); checks.push(...final.checks);
        if(!final.ok) break;
      }
    }
    console.log(JSON.stringify({ok:final.ok,checks:[...new Set(checks)],...(final.error?{error:final.error}:{})},null,2));
    if(!final.ok) process.exitCode=1;
  }
} finally {
  if (path.dirname(temp) !== path.resolve(os.tmpdir()) || !path.basename(temp).startsWith('owb-desktop-test-')) throw new Error('拒绝清理意外测试路径。');
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
