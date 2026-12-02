import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'owb-canvas-desktop-')));
const output = path.join(root, 'test-results');
await mkdir(output, { recursive: true });
const fixtureSource = await readFile(path.join(root, 'tests/fixtures/chat-video-driver-electron.mjs'), 'utf8');
const start = fixtureSource.indexOf('function html(pathname) {'), end = fixtureSource.indexOf('\nasync function fixture(', start);
assert.ok(start >= 0 && end > start, 'The owned chat DOM fixture function must exist');
const pageFactory = fixtureSource.slice(start, end).trim();
const profile = path.join(directory, 'profile');
await mkdir(profile);

// This function is serialized into a disposable Electron entry, never the original app.
async function nativeSmoke({ directory, profile, phase, pageFactory }) {
  const checks = [], countsFile = path.join(directory, 'counts.json'), descriptorFile = path.join(directory, 'descriptor.json');
  const mp4 = await readFile(path.join(directory, 'synthetic.mp4'));
  const counts = JSON.parse(await readFile(countsFile, 'utf8'));
  const prompt = 'synthetic exact prompt\nsecond line';
  const cdn = 'https://synthetic-cdn.invalid';
  const mode = new Map(), hooked = new WeakSet();
  let desktop, web, workspace, outcome, dialogs = 0, blocked = 0;
  const trace = value => appendFileSync(path.join(directory, phase+'.trace'), value+'\n');
  const makePage = new Function('base','scenario','activePlatform','prompt','pathname', pageFactory+'\nreturn html(pathname);');
  const accountId = ses => path.basename(ses.getStoragePath?.() || '').replace(/^owb-account-/, '');
  const saveCounts = () => writeFile(countsFile, JSON.stringify(counts));
  function hook(ses) {
    if (hooked.has(ses)) return; hooked.add(ses);
    ses.protocol.handle('https', async request => {
      const target = new URL(request.url), id = accountId(ses);
      if (target.hostname === 'www.dola.com' && target.pathname === '/__owb-fixture/submit') {
        const value = JSON.parse(await request.text());
        const journal = JSON.parse(await readFile(path.join(profile,'canvas-video-tasks.json'),'utf8'));
        const job = journal.jobs.find(item => item.requestId === value.requestId);
        assert.ok(job?.submittedAt && job.status === 'running' && job.accountId === id, 'DOM send must follow the real durable owner marker');
        counts.submits[value.requestId] = (counts.submits[value.requestId] || 0) + 1;
        await saveCounts(); return new Response('{}', { headers: { 'Content-Type':'application/json' } });
      }
      if (target.hostname === 'www.dola.com' && target.pathname.startsWith('/chat')) {
        let text = makePage(cdn, mode.get(id) || 'normal', 'dola', prompt, target.pathname);
        // This fixture proves byte-preserving reception of a source-marked result.
        // Ordinary Dola processing has a separate real TLS/FFmpeg integration smoke.
        text = text.replace('+video;article.append(element)', '+video+(video.includes("?")?"&":"?")+"logo_type=unwatermarked";article.append(element)');
        text = text.replace('synthetic.sends++;', 'synthetic.sends++;void fetch("/__owb-fixture/submit",{method:"POST",body:JSON.stringify({requestId:window.smokeRequestId})});');
        return new Response(text, { headers: { 'Content-Type':'text/html; charset=utf-8' } });
      }
      if (target.hostname === 'www.dola.com' && target.pathname === '/favicon.ico') return new Response(null,{status:204});
      if (target.hostname === 'synthetic-cdn.invalid' && target.pathname.startsWith('/media/')) {
        assert.equal(target.searchParams.get('logo_type'),'unwatermarked');
        counts.media[id] = (counts.media[id] || 0) + 1; await saveCounts();
        return new Response(mp4, { headers: { 'Content-Type':'video/mp4','Content-Length':String(mp4.length) } });
      }
      // Synthetic proxy approval only reaches the account guard; no proxy transport is claimed.
      if (!ses.getStoragePath?.() && ['api.ipify.org','api.ip.sb','ip.3322.net','checkip.amazonaws.com'].includes(target.hostname)) return new Response(target.hostname === 'ip.3322.net' || target.hostname === 'checkip.amazonaws.com' ? '192.0.2.20' : '{"ip":"192.0.2.20"}',{headers:{'Content-Type':'application/json'}});
      blocked++; return new Response('Unexpected synthetic HTTPS request blocked', {status:403});
    });
  }
  app.on('session-created', hook); hook(session.defaultSession);
  dialog.showMessageBox = async () => { dialogs++; return {response:0,checkboxChecked:false}; };
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function until(fn, label, timeout = 16000) {
    const started = Date.now(); let latest;
    while (Date.now()-started < timeout) { latest = await fn(); if (latest) return latest; await pause(60); }
    throw Error(label+' not reached; '+JSON.stringify(latest));
  }
  async function call(route, method='GET', data) {
    const response = await fetch(web.url+'/api'+route,{method,...(data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
    return {status:response.status,value:await response.json()};
  }
  const coords = input => Object.fromEntries(['canvasId','nodeId','requestId'].map(key=>[key,input[key]]));
  const routeFor = input => '/canvas/generations/by-request?'+new URLSearchParams(coords(input));
  async function status(input, expected) {
    let last;
    return until(async()=>{last=await call(routeFor(input));assert.equal(last.status,200);if(last.value.status==='failed'){const wc=desktop.getView(last.value.accountId)?.webContents;const dom=wc?await wc.executeJavaScript('({state:window.synthetic,model:document.querySelector("#model")?.textContent,params:document.querySelector("#params")?.textContent,viewport:[innerWidth,innerHeight],focus:document.activeElement?.outerHTML?.slice(0,200)})'):{};await pause(200);const later=wc?await wc.executeJavaScript('window.synthetic'):{};throw Error('Unexpected failed task: '+JSON.stringify(last.value)+' DOM '+JSON.stringify(dom)+' later '+JSON.stringify(later));}return last.value.status===expected&&last.value;},'video '+expected);
  }
  async function adapter(method, input) {
    return workspace.webContents.executeJavaScript(`window.canvasSmokeClient.generationAdapter[${JSON.stringify(method)}](${JSON.stringify(input)})`);
  }
  async function freshPage(account, scenario, requestId) {
    mode.set(account.id,scenario); await desktop.openAccount(account);
    const wc=desktop.getView(account.id).webContents;
    await wc.loadURL('https://www.dola.com/chat');
    wc.focus();
    assert.ok(workspace.contentView.children.includes(desktop.getView(account.id)), 'selected native view is attached');
    assert.ok(desktop.getView(account.id).getVisible(), 'selected native view is visible within its hidden parent');
    const bounds=desktop.getView(account.id).getBounds();
    assert.ok(bounds.width>900 && bounds.height>600, 'native view has real positive bounds');
    await wc.executeJavaScript(`window.smokeRequestId=${JSON.stringify(requestId)};window.ready===true`);
    return wc;
  }
  async function mediaAssertions(job) {
    const source=job.results[0].source;
    assert.ok(source.resourceId); assert.equal(source.preview,''); assert.match(source.url,/^file:/);
    assert.deepEqual(await readFile(fileURLToPath(source.url)),mp4);
    const state=(await call('/state')).value,asset=state.assets.find(item=>item.id===source.resourceId);
    assert.equal(asset.type,'video');assert.equal(asset.mime,'video/mp4');assert.equal(asset.url,'/media/'+source.resourceId);
    const range=await fetch(web.url+'/media/'+source.resourceId,{headers:{Range:'bytes=4-11'}});
    assert.equal(range.status,206);assert.equal(range.headers.get('Content-Range'),'bytes 4-11/'+mp4.length);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()),mp4.subarray(4,12));
  }
  try {
    trace('ready');
    desktop=createDesktopManager({dataDir:profile,showWindows:false,getAccounts:()=>web?.store.state.accounts || []});
    await desktop.ready();
    web=await createWorkbenchServer({dataDir:profile,desktop,port:0});
    workspace=new BrowserWindow({show:false,width:1440,height:900,webPreferences:securePreferences()});
    desktop.bindWorkspace(workspace,web.url);await workspace.loadURL(web.url+'/board.html');
    await workspace.webContents.executeJavaScript('import("/board-channel.js").then(module=>{window.canvasSmokeClient=module.createCanvasChannelClient();return true})');
    desktop.setView({visible:true,bounds:{x:268,y:100,width:1100,height:720}});
    assert.equal(workspace.isVisible(),false);
    if(phase==='initial') {
      const a=(await call('/accounts','POST',{platform:'dola',name:'Synthetic full desktop A'})).value;
      const b=(await call('/accounts','POST',{platform:'dola',name:'Synthetic full desktop B'})).value;
      assert.ok(a.id && b.id);
      await desktop.openAccount(b);await desktop.openAccount(a);
      const wc=desktop.getView(a.id).webContents,other=desktop.getView(b.id).webContents;
      hook(wc.session);hook(other.session);
      await wc.session.cookies.set({url:'https://www.dola.com',name:'own_fixture',value:'A',secure:true,expirationDate:Date.now()/1000+3600});
      await other.session.cookies.set({url:'https://www.dola.com',name:'own_fixture',value:'B',secure:true,expirationDate:Date.now()/1000+3600});
      assert.notEqual(wc.session,other.session);
      assert.equal(path.resolve(wc.session.getStoragePath()).toLowerCase(),path.join(profile,'Partitions','owb-account-'+a.id).toLowerCase());
      assert.equal((await session.defaultSession.cookies.get({name:'own_fixture'})).length,0);
      assert.equal(wc.getLastWebPreferences().sandbox,true);assert.equal(wc.getLastWebPreferences().nodeIntegration,false);
      checks.push('real manager reuses the selected persistent account WebContentsView with isolated cookies and sandbox');trace(checks.at(-1));
      const nodes=['success','cancel','restart'].map((id,index)=>({id,type:'config',title:id,x:index*360,y:10,width:340,height:240,config:{mode:'video',platform:'dola',model:'seedance2.0fast',duration:10,ratio:'16:9',prompt,accountId:a.id,generationMode:'chat'}}));
      const board=(await call('/boards','POST',{version:2,title:'Synthetic desktop video',nodes,edges:[]})).value;
      assert.ok(board.id);
      const request=nodeId=>({canvasId:board.id,nodeId,requestId:'desktop-'+nodeId,kind:'video',platform:'dola',model:'seedance2.0fast',duration:10,ratio:'16:9',prompt,accountId:a.id,generationMode:'chat',references:[]});
      const success=request('success');await freshPage(a,'normal',success.requestId);
      const nativeInput=wc.sendInputEvent,nativeInsert=wc.insertText;
      wc.debugger.attach('1.3');
      try {await assert.rejects(withOwnedInputFocus({webContents:wc,deadline:Date.now()+1000},()=>assert.fail('existing client must be preserved')),{code:'VIDEO_INPUT_BUSY'});assert.equal(wc.debugger.isAttached(),true);}
      finally {wc.debugger.detach();}
      await assert.rejects(withOwnedInputFocus({webContents:wc,deadline:Date.now()+1000},()=>{throw Error('synthetic lease failure');}),/synthetic lease failure/);
      assert.equal(wc.debugger.isAttached(),false);
      checks.push('real hidden native view refuses existing debugger and cleans up its own lease after a driver exception');trace(checks.at(-1));
      const created=await adapter('submit',success);assert.equal(created.status,'queued');assert.ok(created.taskId);
      const done=await status(success,'succeeded');await until(()=>counts.submits[success.requestId]===1,'one real DOM send');
      assert.equal(desktop.getView(a.id).webContents,wc);assert.equal(await wc.executeJavaScript('window.synthetic.sends'),1);await mediaAssertions(done);
      assert.equal(wc.sendInputEvent,nativeInput);assert.equal(wc.insertText,nativeInsert);assert.equal(wc.debugger.isAttached(),false);assert.equal(workspace.isVisible(),false);
      await adapter('submit',success);assert.equal(counts.submits[success.requestId],1);
      checks.push('board HTTP adapter -> composite driver -> one native DOM send -> same-session download -> canonical asset and Range');trace(checks.at(-1));
      const savedProxy=await call('/proxy/save','POST',{name:'Synthetic guard fixture',lines:'127.0.0.1:9'});assert.equal(savedProxy.status,200);
      const tested=await call('/proxy/test','POST',{ids:[savedProxy.value[0].id]});assert.equal(tested.status,200);assert.equal(tested.value[0].ok,true);
      const plan=await call('/proxy/preview','POST',{accountIds:[a.id],proxyIds:[savedProxy.value[0].id],capacity:1,replace:true});assert.equal(plan.status,200);assert.equal(plan.value.changes.length,1);
      const cancelled=request('cancel');await freshPage(a,'old-only',cancelled.requestId);const cancelQueued=await adapter('submit',cancelled);
      await until(()=>counts.submits[cancelled.requestId]===1,'cancel fixture submitted');await status(cancelled,'running');
      const removal=await call('/accounts/'+a.id+'?clearData=true','DELETE');assert.equal(removal.status,409);assert.ok(web.store.state.accounts.some(item=>item.id===a.id));
      const proxy=await call('/proxy/apply','POST',{token:plan.value.token});assert.equal(proxy.status,409);assert.match(proxy.value.error,/执行|生成|账号/);assert.equal(dialogs,0);
      checks.push('running selected account cannot be removed or have its prepared proxy assignment applied; no native confirmation opened');trace(checks.at(-1));
      const cancel=await call('/canvas/generations/'+cancelQueued.taskId+'/cancel','POST',coords(cancelled));assert.equal(cancel.status,200);assert.equal(cancel.value.cancelled,true);assert.equal(cancel.value.remoteCancelled,false);
      await status(cancelled,'cancelled');await adapter('submit',cancelled);assert.equal(counts.submits[cancelled.requestId],1);
      checks.push('cancel stops local tracking and duplicate submit does not send again');trace(checks.at(-1));
      await pause(150);
      const restart=request('restart');await freshPage(a,'old-only',restart.requestId);await adapter('submit',restart);
      await until(async()=>{const job=(await call(routeFor(restart))).value;return job.status==='running'&&job.conversationId==='1000001';},'recorded recoverable conversation');
      assert.equal(counts.submits[restart.requestId],1);
      await writeFile(descriptorFile,JSON.stringify({a,b,success,cancelled,restart}));
      await wc.session.cookies.flushStore();await other.session.cookies.flushStore();
      checks.push('pending accepted conversation is journaled before orderly process shutdown');trace(checks.at(-1));
    } else {
      const descriptor=JSON.parse(await readFile(descriptorFile,'utf8')),before=structuredClone(counts.submits);
      const repeated=await adapter('submit',descriptor.restart);assert.equal(repeated.status,'unknown');assert.deepEqual(counts.submits,before);
      const recovered=await status(descriptor.restart,'succeeded');await mediaAssertions(recovered);
      assert.deepEqual(counts.submits,before);
      const wc=desktop.getView(descriptor.a.id).webContents;
      assert.equal((await wc.session.cookies.get({name:'own_fixture'}))[0].value,'A');
      assert.equal((await session.fromPartition(accountPartition(descriptor.b.id)).cookies.get({name:'own_fixture'}))[0].value,'B');
      assert.equal((await session.defaultSession.cookies.get({name:'own_fixture'})).length,0);
      assert.equal((await call(routeFor(descriptor.cancelled))).value.status,'cancelled');
      assert.equal((await call(routeFor(descriptor.success))).value.status,'succeeded');
      assert.equal(await wc.executeJavaScript('window.synthetic.sends'),0);
      checks.push('fresh Electron process restores cookies and queries the recorded conversation without prepare or a second send');
      checks.push('canonical video resources, successful/cancelled status and idempotency persist across processes');
    }
    assert.equal(blocked,0);assert.equal(dialogs,0);assert.ok(Object.values(counts.submits).every(value=>value===1));
    outcome={ok:true,checks,submits:counts.submits,mediaSessions:Object.keys(counts.media),blockedExternal:blocked};
  } catch(error) { outcome={ok:false,checks,error:error.stack}; }
  finally {
    try {
      const owned=desktop?.tabs().tabs.map(tab=>desktop.getView(tab.id).webContents)||[];
      await web?.close();await desktop?.close();
      if(web)assert.equal(web.server.listening,false);
      await until(()=>owned.every(wc=>wc.isDestroyed()),'owned account views closed',3000);
      checks.push('orderly shutdown closes the internal listener and all owned account WebContents');
    }catch(error){outcome={...outcome,ok:false,error:(outcome?.error||'')+'\nCleanup: '+error.stack};}
    if(workspace&&!workspace.isDestroyed())workspace.destroy();
    await writeFile(path.join(directory,phase+'.json'),JSON.stringify(outcome,null,2));app.exit(0);
  }
}

try {
  // A genuine local video fixture lets the production media validator and Range route run unchanged.
  await new Promise((resolve,reject)=>{
    const child=spawn(process.env.OWB_FFMPEG||'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=64x64:r=24','-t','0.25','-c:v','libx264','-pix_fmt','yuv420p','-threads','1',path.join(directory,'synthetic.mp4')],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let message='';child.stderr.on('data',part=>{message+=part});child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Synthetic FFmpeg fixture failed: '+message)));
  });
  await writeFile(path.join(directory,'counts.json'),JSON.stringify({submits:{},media:{}}));
  const imports=`import {app,BrowserWindow,session,dialog} from 'electron';import assert from 'node:assert/strict';import path from 'node:path';import {readFile,writeFile} from 'node:fs/promises';import {appendFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';import {createDesktopManager,securePreferences,accountPartition} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/runtime.mjs')).href)};import {createWorkbenchServer} from ${JSON.stringify(pathToFileURL(path.join(root,'server/index.mjs')).href)};import {withOwnedInputFocus} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/input-focus.mjs')).href)};`;
  await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));
  const executable=process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);
  const results=[];
  for(const phase of ['initial','reopen']){
    const source=imports+'\n'+nativeSmoke.toString()+`\napp.setPath('userData',${JSON.stringify(profile)});app.whenReady().then(()=>nativeSmoke(${JSON.stringify({directory,profile,phase,pageFactory})}));`;
    await writeFile(path.join(directory,'main.mjs'),source);
    const child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,OWB_DATA_DIR:profile,OWB_DESKTOP_HIDDEN:'1'}});
    let log='',timedOut=false;child.stdout.on('data',part=>{log+=part});child.stderr.on('data',part=>{log+=part});
    const timer=setTimeout(()=>{timedOut=true;child.kill()},60000);
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)});clearTimeout(timer);
    const trace=await readFile(path.join(directory,phase+'.trace'),'utf8').catch(()=>'no trace');
    assert.equal(timedOut,false,phase+' timed out: '+trace+' '+log.slice(-1200));assert.equal(code,0,phase+' exit: '+trace+' '+log.slice(-1200));
    const result=JSON.parse(await readFile(path.join(directory,phase+'.json'),'utf8'));await writeFile(path.join(output,'canvas-desktop-smoke-last.json'),JSON.stringify({phase,...result,trace},null,2));assert.equal(result.ok,true,JSON.stringify(result,null,2)+' '+trace);results.push({phase,...result});
  }
  const report={ok:true,syntheticOnly:true,officialElectron:true,results};
  await writeFile(path.join(output,'canvas-desktop-smoke.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
} finally {
  const tempRoot=await realpath(os.tmpdir());
  if(path.dirname(directory)!==tempRoot||!path.basename(directory).startsWith('owb-canvas-desktop-'))throw Error('Unexpected canvas smoke cleanup path');
  await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
