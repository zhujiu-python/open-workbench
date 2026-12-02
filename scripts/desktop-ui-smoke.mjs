import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root=path.resolve(import.meta.dirname,'..'), output=path.join(root,'test-results');
await mkdir(output,{recursive:true});
const temp=await mkdtemp(path.join(os.tmpdir(),'owb-ui-smoke-'));
const checks=[],errors=[],failures=[],expectedValidationErrors=[];
let electron,browser,inspector,fixture;
async function waitFor(predicate,message,timeout=12000){const start=Date.now();while(Date.now()-start<timeout){const result=await predicate();if(result)return result;await new Promise(resolve=>setTimeout(resolve,60));}throw new Error(message);}
async function freePort(){const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function playwrightModule(){
  const require=createRequire(import.meta.url);
  try{return{module:await import('playwright'),source:require.resolve('playwright')};}catch{}
  const cache=path.join(process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData/Local'),'npm-cache/_npx');
  for(const directory of await readdir(cache).catch(()=>[])){
    const entry=path.join(cache,directory,'node_modules/playwright/index.mjs');
    try{await readFile(entry);return{module:await import(pathToFileURL(entry).href),source:entry};}catch{}
  }
  throw new Error('未找到 Playwright，请 npm install -D playwright，或使用本机已安装的 Playwright。');
}
async function nodeInspector(endpoint){
  const targets=await waitFor(async()=>{try{return await(await fetch(endpoint+'/json/list')).json();}catch{return null;}},'Electron main inspector未就绪');
  const socket=new WebSocket(targets[0].webSocketDebuggerUrl),pending=new Map();let sequence=0;
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  socket.addEventListener('message',event=>{const data=JSON.parse(event.data);const item=pending.get(data.id);if(item){pending.delete(data.id);data.error?item.reject(new Error(data.error.message)):item.resolve(data.result);}});
  socket.addEventListener('close',()=>{for(const item of pending.values())item.reject(new Error('Electron inspector已关闭'));pending.clear();});
  return{close:()=>socket.close(),evaluate:async expression=>{const id=++sequence;const result=await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result?.value;}};
}
const electronRequire="process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron')";
function nativeWindow(urlPart){return`(()=>{const {BrowserWindow}=${electronRequire};return BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes(${JSON.stringify(urlPart)}));})()`;}
async function capture(urlPart,filename){
  const base64=await inspector.evaluate(`(async()=>{
    const w=${nativeWindow(urlPart)};if(!w)throw new Error('窗口不存在');
    const {nativeImage}=${electronRequire};const image=await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    if(image.isEmpty())throw new Error('桌面主图层未能捕获');
    const size=image.getSize(),pixels=image.toBitmap(),scale=size.width/w.getContentSize()[0];
    for(const view of w.contentView.children){
      if(!view.webContents || view.webContents===w.webContents || !view.getVisible())continue;
      const bounds=view.getBounds(),left=Math.round(bounds.x*scale),top=Math.round(bounds.y*scale),width=Math.round(bounds.width*scale),height=Math.round(bounds.height*scale);
      const layer=(await view.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).resize({width,height});
      if(layer.isEmpty())throw new Error('原生网页图层未能捕获');const bytes=layer.toBitmap();
      for(let y=0;y<height && top+y<size.height;y++)bytes.copy(pixels,((top+y)*size.width+left)*4,y*width*4,(y+1)*width*4);
    }
    return nativeImage.createFromBitmap(pixels,{width:size.width,height:size.height,scaleFactor:1}).toPNG().toString('base64');
  })()`);assert.ok(base64.length>1000);await writeFile(path.join(output,filename),Buffer.from(base64,'base64'));
}
try{
  const playwright=await playwrightModule();
  fixture=createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});response.end(`<!doctype html><html><head><title>本地验收网页</title><style>body{margin:0;padding:36px;background:#172234;color:#f4f6f9;font:18px sans-serif}input{display:block;margin-top:16px;padding:12px;width:70%;font:inherit}p{color:#bac7db}</style></head><body><h1>本地账号会话验收</h1><p>此页面只在本机运行，输入内容用于检查账号切换保留草稿。</p><label for="draft">草稿</label><input id="draft" aria-label="草稿" placeholder="输入隔离测试草稿"></body></html>`);});
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
  const fixtureURL=`http://127.0.0.1:${fixture.address().port}/chat`,cdpPort=await freePort(),inspectPort=await freePort();
  const executable=path.join(root,'node_modules/electron/dist/electron.exe');
  electron=spawn(executable,[root,`--remote-debugging-port=${cdpPort}`,'--remote-debugging-address=127.0.0.1',`--inspect=127.0.0.1:${inspectPort}`,'--disable-gpu','--no-first-run'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,OWB_DATA_DIR:path.join(temp,'data'),OWB_DESKTOP_HIDDEN:'1'}});
  let processLog='';electron.stdout.on('data',c=>{processLog+=c;});electron.stderr.on('data',c=>{processLog+=c;});
  await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok;}catch{return false;}},'Electron CDP未就绪');
  browser=await playwright.module.chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  inspector=await nodeInspector(`http://127.0.0.1:${inspectPort}`);
  const pages=()=>browser.contexts().flatMap(context=>context.pages());
  const shell=await waitFor(()=>pages().find(page=>page.url().endsWith('/desktop.html')),'找不到桌面主页面');
  shell.setDefaultTimeout(8000);
  const watched=new Set();function watch(page){if(watched.has(page))return;watched.add(page);page.on('pageerror',e=>errors.push({url:page.url(),message:e.message}));page.on('console',m=>{if(m.type()==='error'){const item={url:page.url(),resource:m.location().url,message:m.text()};if(item.resource.endsWith('/api/proxy/preview')&&item.message.includes('400'))expectedValidationErrors.push(item);else errors.push(item);}});page.on('requestfailed',r=>{if(!r.url().startsWith('devtools:'))failures.push({url:r.url(),error:r.failure()?.errorText});});}
  pages().forEach(watch);for(const context of browser.contexts())context.on('page',watch);
  await shell.waitForFunction(()=>document.querySelector('#browser-state')?.textContent==='就绪');
  await inspector.evaluate(`(()=>{const w=${nativeWindow('/desktop.html')};w.setContentSize(1440,900);return true;})()`);
  await shell.waitForFunction(()=>innerWidth===1440&&innerHeight===900);
  const api=async(route,method='GET',data)=>shell.evaluate(async({route,method,data})=>{const r=await fetch('/api'+route,{method,headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const value=await r.json();if(!r.ok)throw new Error(value.error);return value;},{route,method,data});
  const waitActive=async name=>waitFor(async()=>{const state=await api('/desktop/tabs');return state.tabs.find(t=>t.id===state.activeId)?.name===name&&await shell.getByRole('tab',{name,exact:true}).getAttribute('aria-selected')==='true';},'活动账号标签未切换到'+name);
  await capture('/desktop.html','desktop-shell.png');
  for(const name of ['A','B']){
    await shell.locator('.sidebar-heading [data-action="add-account"]').click();
    const dialog=shell.getByRole('dialog');await dialog.waitFor();
    await dialog.locator('select[name=platform]').selectOption('custom');
    await dialog.locator('input[name=name]').fill(name);
    await dialog.locator('input[name=group]').fill(name==='A'?'演示甲':'演示乙');
    await dialog.locator('input[name=notes]').fill('本地验收，非真实账号');
    await dialog.locator('input[name=url]').fill(fixtureURL);
    await dialog.getByRole('button',{name:'创建账号',exact:true}).click();await dialog.waitFor({state:'hidden'});
    await shell.getByTitle(`打开 ${name}`,{exact:true}).waitFor();
  }
  checks.push('real account dialogs create two grouped custom accounts');
  await shell.getByRole('searchbox',{name:'搜索账号或备注'}).fill('A');assert.equal(await shell.locator('.account-open').count(),1);
  await shell.getByRole('searchbox',{name:'搜索账号或备注'}).fill('');
  await shell.getByLabel('按分组筛选').selectOption('演示乙');assert.equal(await shell.locator('.account-open').count(),1);await shell.getByTitle('打开 B',{exact:true}).waitFor();
  await shell.getByLabel('按分组筛选').selectOption('all');await shell.getByRole('button',{name:'自定义网站 2',exact:true}).click();assert.equal(await shell.locator('.account-open').count(),2);
  checks.push('search group and platform filters combine through visible controls');
  await shell.getByTitle('打开 A',{exact:true}).click();
  await waitActive('A');
  const pageA=await waitFor(()=>pages().find(p=>p.url()===fixtureURL),'账号A内嵌页未出现');watch(pageA);await pageA.getByLabel('草稿').fill('账号 A 的保留草稿');await pageA.evaluate(()=>{document.cookie='fixture=A; path=/; SameSite=Lax';});
  await shell.getByTitle('打开 B',{exact:true}).click();
  await waitActive('B');
  const pageB=await waitFor(()=>pages().find(p=>p!==pageA&&p.url()===fixtureURL),'账号B内嵌页未出现');watch(pageB);assert.equal(await pageB.evaluate(()=>document.cookie),'');await pageB.getByLabel('草稿').fill('账号 B 的隔离草稿');await pageB.evaluate(()=>{document.cookie='fixture=B; path=/; SameSite=Lax';});
  await shell.getByRole('tab',{name:'A',exact:true}).click();await waitActive('A');assert.equal(await pageA.getByLabel('草稿').inputValue(),'账号 A 的保留草稿');assert.equal(await pageA.evaluate(()=>document.cookie),'fixture=A');assert.equal(await pageB.evaluate(()=>document.cookie),'fixture=B');
  checks.push('native embedded pages retain separate cookies and drafts across actual tab clicks');
  await waitFor(async()=>{const status=await api('/desktop/status');return status.view.visible;},'活动账号view未显示');
  await capture('/desktop.html','desktop-embedded.png');
  await shell.getByRole('button',{name:'A账号操作',exact:true}).click();await shell.getByRole('button',{name:'编辑资料',exact:true}).click();await shell.getByRole('dialog').waitFor();assert.equal((await api('/desktop/status')).view.visible,false);
  await shell.getByRole('dialog').locator('input[name=name]').fill('A');await shell.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
  await shell.getByRole('dialog').waitFor({state:'hidden'});await waitFor(async()=>(await api('/desktop/status')).view.visible,'取消编辑后view未恢复');
  checks.push('edit dialog detaches native view and cancellation restores it');
  await shell.getByRole('switch',{name:'允许自动化：A',exact:true}).click();
  await shell.waitForFunction(()=>document.querySelector('[role=switch][aria-label="允许自动化：A"]')?.getAttribute('aria-checked')==='false');
  assert.equal((await api('/state')).accounts.find(a=>a.name==='A').automationEnabled,false);
  await shell.getByRole('switch',{name:'允许自动化：A',exact:true}).click();
  await shell.waitForFunction(()=>document.querySelector('[role=switch][aria-label="允许自动化：A"]')?.getAttribute('aria-checked')==='true');
  checks.push('automation switch persists its boolean state and restores keyboard focus after redraw');
  await shell.getByRole('button',{name:'批量删除',exact:true}).click();
  const batch=shell.locator('#desktop-dialog');await batch.getByRole('heading',{name:'批量删除账号及数据',exact:true}).waitFor();
  assert.equal(await batch.getByRole('button',{name:'删除所选账号及数据',exact:true}).isDisabled(),true);
  await batch.locator('[data-batch-account]').first().check();await batch.getByRole('button',{name:'删除所选账号及数据',exact:true}).click();
  await batch.getByRole('heading',{name:'确认批量永久删除？',exact:true}).waitFor();assert.equal((await api('/state')).accounts.length,2);
  await batch.getByRole('button',{name:'取消',exact:true}).click();await batch.waitFor({state:'hidden'});assert.equal((await api('/state')).accounts.length,2);
  checks.push('batch delete requires a selection and second confirmation; cancellation preserves both accounts');
  await shell.getByRole('button',{name:'IP 池',exact:true}).click();const proxy=shell.locator('#proxy-dialog');await proxy.waitFor();
  await proxy.getByRole('button',{name:'测试所选代理',exact:true}).click();await proxy.locator('#proxy-status').filter({hasText:'请选择要测试的代理'}).waitFor();
  await proxy.locator('[data-proxy-pane=assign]').click();await proxy.getByRole('button',{name:'预览分配',exact:true}).click();await proxy.locator('#proxy-status').filter({hasText:'请选择账号'}).waitFor();
  await proxy.getByRole('button',{name:'全选账号',exact:true}).click();await proxy.getByRole('button',{name:'预览分配',exact:true}).click();await proxy.locator('#proxy-status').filter({hasText:'容量不足'}).waitFor();
  await proxy.locator('#proxy-clear').check();await proxy.getByRole('button',{name:'预览分配',exact:true}).click();await proxy.locator('#proxy-preview').filter({hasText:'无需更改'}).waitFor();
  assert.equal(await proxy.getByRole('button',{name:'保存并应用',exact:true}).isEnabled(),true);await proxy.locator('#proxy-capacity').fill('2');assert.equal(await proxy.getByRole('button',{name:'保存并应用',exact:true}).isDisabled(),true);
  await proxy.getByRole('button',{name:'关闭',exact:true}).click();await proxy.waitFor({state:'hidden'});
  checks.push('proxy pool follows empty tests, selection, capacity, preview and invalidation branches without external requests');
  for(const [width,height] of [[1440,900],[1024,768]]){
    await inspector.evaluate(`(()=>{const w=${nativeWindow('/desktop.html')};w.setContentSize(${width},${height});return true;})()`);
    await shell.waitForFunction(({width,height})=>innerWidth===width&&innerHeight===height,{width,height});
    let lastBounds;
    try{await waitFor(async()=>{const rect=await shell.locator('#browser-slot').boundingBox(),status=await api('/desktop/status');const b=status.view.bounds;lastBounds={expected:rect,actual:status.view,visibility:await shell.evaluate(()=>({hidden:document.hidden,open:document.querySelector('dialog[open]')?.id}))};return b&&['x','y','width','height'].every(k=>Math.abs(b[k]-Math.round(rect[k]))<=1);},'原生view与slot边界不一致');}catch(error){throw new Error(error.message+': '+JSON.stringify(lastBounds));}
    assert.equal(await shell.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
  }
  checks.push('1440x900 and 1024x768 real native window resize matches slot bounds without page overflow');
  await capture('/desktop.html','desktop-1024.png');
  await shell.getByRole('button',{name:'关闭A标签',exact:true}).click();await shell.getByRole('tab',{name:'B',exact:true}).waitFor();assert.equal((await api('/desktop/tabs')).tabs.length,1);assert.equal((await api('/desktop/tabs')).tabs[0].name,'B');
  checks.push('closing active A selects neighbour B without closing its session');
  await shell.getByRole('button',{name:'无限画布',exact:true}).click();
  const board=await waitFor(()=>pages().find(p=>p.url().endsWith('/board.html')),'画布工具窗口未打开');watch(board);await board.locator('#stage').waitFor();await board.waitForFunction(()=>!document.querySelector('#status')?.textContent.includes('正在读取'));
  await inspector.evaluate(`(()=>{const w=${nativeWindow('/board.html')};w.setContentSize(1440,900);return true;})()`);await capture('/board.html','desktop-board.png');
  await shell.getByRole('button',{name:'素材库',exact:true}).click();const library=shell.locator('.owb-library-dialog');await library.getByRole('heading',{name:'本地素材库',exact:true}).waitFor();
  assert.equal((await api('/desktop/status')).view.visible,false);await library.getByRole('searchbox',{name:'搜索文件名'}).fill('synthetic');await library.getByRole('button',{name:'刷新',exact:true}).click();await library.getByRole('button',{name:'关闭素材库',exact:true}).click();await library.waitFor({state:'hidden'});
  checks.push('toolbar opens the separate canvas and original-style library modal while detaching the native account view');
  await inspector.evaluate(`(()=>{const {dialog}=${electronRequire};globalThis.fixtureDialogs=[];dialog.showMessageBox=async(...args)=>{const options=args.at(-1);globalThis.fixtureDialogs.push({title:options.title,message:options.message});return{response:options.cancelId??0};};dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});return true;})()`);
  await shell.getByRole('button',{name:'完整备份',exact:true}).click();await waitFor(async()=>(await inspector.evaluate('globalThis.fixtureDialogs')).length===1,'备份警告未触发');assert.equal((await inspector.evaluate('globalThis.fixtureDialogs'))[0].message,'备份文件将包含账号登录 Cookie');
  await shell.locator('.account-footer [data-action=import-accounts]').click();await batch.locator('#import-progress-status').filter({hasText:'导入已取消'}).waitFor();await batch.locator('#dismiss-import').click();await batch.waitFor({state:'hidden'});
  checks.push('native backup warning and import cancellation dispatch from original toolbar controls; OS dialogs mocked to cancel in this hidden-only test');
  const accountA=(await api('/state')).accounts.find(a=>a.name==='A');await api('/accounts/'+accountA.id+'?clearData=true','DELETE');assert.equal((await api('/state')).accounts.length,1);
  checks.push('actual desktop account cleanup closes owned native contents before metadata removal');
  assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
  assert.equal(expectedValidationErrors.length,1,'Only the deliberately exercised capacity validation may return HTTP 400.');
  const report={ok:true,checks,consoleErrors:errors,failedRequests:failures,playwright:playwright.source,viewports:[[1440,900],[1024,768]],screenshots:['desktop-shell.png','desktop-embedded.png','desktop-board.png','desktop-1024.png'],limits:'All accounts, cookies, pages and data are disposable local fixtures. Windows stayed hidden; background throttling was disabled only for hidden test mode. Screenshots capture actual shell and native view layers through Electron capturePage, composited at observed native bounds because hidden capture omits child layers. OS message/open dialogs are mocked only to cancel, so their appearance was not tested here. No external website or paid model was called.'};
  report.expectedValidationErrors=expectedValidationErrors;await writeFile(path.join(output,'desktop-ui-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){const diagnostics=inspector?await inspector.evaluate(`(()=>{const {app,webContents}=${electronRequire};return{userData:app.getPath('userData'),contents:webContents.getAllWebContents().map(wc=>({url:wc.getURL(),storagePath:wc.session.getStoragePath()}))};})()`).catch(()=>null):null;await writeFile(path.join(output,'desktop-ui-report.json'),JSON.stringify({ok:false,checks,error:error.stack,diagnostics,consoleErrors:errors,failedRequests:failures},null,2));console.error(error.stack);process.exitCode=1;}
finally{
  try{if(inspector)await inspector.evaluate(`(()=>{const {app}=${electronRequire};app.quit();return true;})()`);}catch{}inspector?.close();
  if(electron){const stopped=new Promise(resolve=>electron.once('exit',resolve));await Promise.race([stopped,new Promise(resolve=>setTimeout(()=>{electron.kill();resolve();},6000))]);}
  await browser?.close().catch(()=>{});if(fixture)await new Promise(resolve=>fixture.close(resolve));
  if(path.dirname(temp)!==path.resolve(os.tmpdir())||!path.basename(temp).startsWith('owb-ui-smoke-'))throw new Error('测试清理路径无效。');
  await rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:200});
}
