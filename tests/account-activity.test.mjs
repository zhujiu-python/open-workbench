import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {createAccountActivity} from '../electron/account-activity.mjs';

function fixture(original=true){
  const wc=new EventEmitter(),calls=[];let value=original,destroyed=false;
  wc.isDestroyed=()=>destroyed;wc.getBackgroundThrottling=()=>{assert.equal(destroyed,false);return value;};
  wc.setBackgroundThrottling=next=>{assert.equal(destroyed,false);calls.push(next);value=next;};
  return{wc,calls,get value(){return value;},destroy(){destroyed=true;wc.emit('destroyed');}};
}

test('account activity shares a lease, restores only after the final release and releases idempotently',()=>{
  const service=createAccountActivity(),f=fixture(),a=service.acquire(f.wc),b=service.acquire(f.wc);
  assert.equal(a.webContents,f.wc);assert.equal(f.value,false);assert.deepEqual(f.calls,[false]);assert.equal(f.wc.listenerCount('destroyed'),1);
  assert.deepEqual(a.release(),{released:true,restored:false});assert.equal(f.value,false);assert.equal(a.release().released,false);
  assert.deepEqual(b.release(),{released:true,restored:true});assert.equal(f.value,true);assert.deepEqual(f.calls,[false,true]);assert.equal(f.wc.listenerCount('destroyed'),0);
  assert.equal(b.release().released,false);service.close();assert.deepEqual(f.calls,[false,true]);
});

test('account activity preserves original false and isolates each WebContents',()=>{
  const service=createAccountActivity(),a=fixture(true),b=fixture(false),la=service.acquire(a.wc),lb=service.acquire(b.wc);
  la.release();assert.equal(a.value,true);assert.equal(b.value,false);lb.release();assert.equal(b.value,false);assert.deepEqual(b.calls,[false,false]);service.close();
});

test('closing restores every live lease without waiting for its callers; later releases do nothing',()=>{
  const service=createAccountActivity(),a=fixture(),b=fixture(false),leases=[service.acquire(a.wc),service.acquire(a.wc),service.acquire(b.wc)];
  service.close();assert.equal(a.value,true);assert.equal(b.value,false);assert.equal(a.wc.listenerCount('destroyed'),0);
  for(const lease of leases)assert.equal(lease.release().released,false);service.close();assert.deepEqual(a.calls,[false,true]);assert.throws(()=>service.acquire(a.wc),{code:'ACCOUNT_ACTIVITY_CLOSED'});
});

test('destroyed contents are forgotten without calling native getters or setters again',()=>{
  const service=createAccountActivity(),f=fixture(),lease=service.acquire(f.wc);f.destroy();assert.equal(f.wc.listenerCount('destroyed'),0);
  assert.doesNotThrow(()=>lease.release());assert.doesNotThrow(()=>service.close());assert.deepEqual(f.calls,[false]);
  const other=createAccountActivity();assert.throws(()=>other.acquire(f.wc),{code:'ACCOUNT_ACTIVITY_UNAVAILABLE'});other.close();
});

test('invalid or throwing native reads do not change settings or leave an activity record',()=>{
  for(const read of [()=>undefined,()=>{throw Error('synthetic diagnostic');}]){
    const service=createAccountActivity(),f=fixture();f.wc.getBackgroundThrottling=read;
    assert.throws(()=>service.acquire(f.wc),{code:'ACCOUNT_ACTIVITY_UNAVAILABLE'});assert.deepEqual(f.calls,[]);assert.equal(f.wc.listenerCount('destroyed'),0);service.close();
  }
  const service=createAccountActivity();assert.throws(()=>service.acquire(null),{code:'ACCOUNT_ACTIVITY_UNAVAILABLE'});service.close();
});

test('a failed disable attempts to restore the original and does not poison a later lease',()=>{
  const service=createAccountActivity(),f=fixture(),native=f.wc.setBackgroundThrottling;let once=true;
  f.wc.setBackgroundThrottling=value=>{native(value);if(value===false&&once){once=false;throw Error('synthetic failed setter');}};
  assert.throws(()=>service.acquire(f.wc),{code:'ACCOUNT_ACTIVITY_UNAVAILABLE'});assert.equal(f.value,true);assert.equal(f.wc.listenerCount('destroyed'),0);
  service.acquire(f.wc).release();assert.equal(f.value,true);service.close();
});

test('a failed final restoration stays available for close to retry without repeating release',()=>{
  const service=createAccountActivity(),f=fixture(),native=f.wc.setBackgroundThrottling,lease=service.acquire(f.wc);let fail=true;
  f.wc.setBackgroundThrottling=value=>{if(value&&fail){fail=false;throw Error('synthetic restore failure');}native(value);};
  assert.throws(()=>lease.release(),{code:'ACCOUNT_ACTIVITY_RESTORE'});assert.equal(f.value,false);assert.equal(lease.release().released,false);
  service.close();assert.equal(f.value,true);assert.equal(f.wc.listenerCount('destroyed'),0);
});

test('reacquiring a zero-reference restoration failure reasserts activity before reuse',()=>{
  const service=createAccountActivity(),f=fixture(),native=f.wc.setBackgroundThrottling,lease=service.acquire(f.wc);let fail=true;
  f.wc.setBackgroundThrottling=value=>{native(value);if(value&&fail){fail=false;throw Error('synthetic post-change failure');}};
  assert.throws(()=>lease.release(),{code:'ACCOUNT_ACTIVITY_RESTORE'});assert.equal(f.value,true);
  const next=service.acquire(f.wc);assert.equal(f.value,false);next.release();assert.equal(f.value,true);service.close();
});

async function nativeFixture({profile,resultFile}){
  const checks=[],sessions=new Set();let desktop,workspace,web,service,outcome,external=0;
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function until(fn,label){const deadline=Date.now()+6000;while(Date.now()<deadline){if(await fn())return;await pause(20);}throw Error(label+' not observed');}
  const snapshot=async wc=>({throttling:wc.getBackgroundThrottling(),visibility:await wc.executeJavaScript('document.visibilityState')});
  try{
    assert.equal(process.versions.electron,'45.6.0');
    web=createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});response.end('<p>Local hidden shell</p>');});await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+web.address().port;
    app.on('session-created',ses=>{
      sessions.add(ses);ses.webRequest.onBeforeRequest((request,callback)=>{const u=new URL(request.url),allowed=u.origin===origin||u.origin==='https://www.doubao.com'&&['/chat/','/favicon.ico'].includes(u.pathname);if(!allowed)external++;callback({cancel:!allowed});});
      ses.protocol.handle('https',request=>{
        if(request.url==='https://www.doubao.com/favicon.ico')return new Response(null,{status:204});
        if(request.url!=='https://www.doubao.com/chat/')return new Response('Fixture blocked',{status:403});
        // A mapped mode entry with deliberately absent model controls holds the
        // production prepare step for cancellation; there is no send control.
        return new Response('<!doctype html><meta charset="utf-8"><style>button{margin:20px;padding:12px}</style><button onclick="window.modeClicks++">生成视频</button><textarea></textarea><script>window.modeClicks=0;window.nativeVisibility=[];document.addEventListener("visibilitychange",()=>nativeVisibility.push(document.visibilityState));</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
      });
    });
    const accounts=[{id:'activity_a',platform:'doubao',name:'Synthetic activity A',url:'https://www.doubao.com/chat/'},{id:'activity_b',platform:'doubao',name:'Synthetic activity B',url:'https://www.doubao.com/chat/'}];
    desktop=createDesktopManager({dataDir:profile,showWindows:false,getAccounts:()=>accounts});await desktop.ready();
    workspace=new BrowserWindow({show:false,width:1200,height:900,webPreferences:securePreferences({backgroundThrottling:false})});await workspace.loadURL(origin);desktop.bindWorkspace(workspace,origin);
    await desktop.openAccount(accounts[0]);await desktop.openAccount(accounts[1]);
    const a=desktop.getView(accounts[0].id),b=desktop.getView(accounts[1].id),wc=a.webContents;
    assert.deepEqual(await snapshot(wc),{throttling:true,visibility:'hidden'});assert.equal(a.getVisible(),false);assert.equal(workspace.isVisible(),false);
    service=createAccountActivity();const first=service.acquire(wc),second=service.acquire(wc);
    await until(async()=>(await snapshot(wc)).visibility==='visible','leased Page Visibility');assert.equal(wc.getBackgroundThrottling(),false);assert.equal(b.webContents.getBackgroundThrottling(),true);assert.equal(a.getVisible(),false);assert.equal(workspace.contentView.children.includes(a),false);assert.equal(workspace.isVisible(),false);
    first.release();assert.equal(wc.getBackgroundThrottling(),false);second.release();await until(async()=>(await snapshot(wc)).visibility==='hidden','restored hidden Page Visibility');assert.equal(wc.getBackgroundThrottling(),true);
    checks.push('real owned hidden WebContentsView changes document visibility hidden -> visible only during a refcounted activity lease, then returns hidden without attaching/showing the window or touching another account');

    b.webContents.setBackgroundThrottling(false);const alreadyActive=service.acquire(b.webContents);alreadyActive.release();assert.equal(b.webContents.getBackgroundThrottling(),false);b.webContents.setBackgroundThrottling(true);
    const outstanding=service.acquire(wc);service.close();assert.equal(wc.getBackgroundThrottling(),true);assert.equal(outstanding.release().released,false);await until(async()=>(await snapshot(wc)).visibility==='hidden','close restoration');
    checks.push('real native original false is preserved; close restores a still-live outstanding lease and a late release is idempotent');

    const input={canvasId:'synthetic-board',nodeId:'synthetic-node',requestId:'synthetic-activity-request',kind:'video',platform:'doubao',model:'seedance2.5',generationMode:'chat',duration:5,ratio:'16:9',prompt:'Synthetic local activity fixture',references:[],accountId:accounts[0].id};
    const job=await desktop.canvasVideoAction('submit',input);
    await until(async()=>wc.getBackgroundThrottling()===false&&(await wc.executeJavaScript('window.modeClicks'))===1,'production video acquire lease and prepare');
    assert.equal(await wc.executeJavaScript('document.visibilityState'),'visible');assert.equal(b.webContents.getBackgroundThrottling(),true);assert.equal(a.getVisible(),false);assert.equal(workspace.isVisible(),false);
    const coords={canvasId:input.canvasId,nodeId:input.nodeId,requestId:input.requestId,taskId:job.id},cancel=await desktop.canvasVideoAction('cancel',coords);
    assert.equal(cancel.cancelled,true);assert.equal(cancel.alreadySubmitted,false);await desktop.closeCanvasVideo();
    await until(async()=>wc.getBackgroundThrottling()===true&&(await wc.executeJavaScript('document.visibilityState'))==='hidden','production video release restoration');
    const state=await desktop.canvasVideoAction('peek',coords);assert.equal(state.status,'cancelled');assert.equal(state.alreadySubmitted,false);assert.deepEqual(state.results,[]);assert.equal(wc.getURL(),accounts[0].url);
    checks.push('production manager video acquire uses the owned view activity lease; cancelled preparation restores its native setting and visibility with no send button, submission, navigation or result');
    assert.equal(external,0);outcome={ok:true,electron:process.versions.electron,hidden:true,checks,externalRequests:external,final:await snapshot(wc),scope:'Synthetic local own Session only; no original app, real account, model or global desktop input'};
  }catch(error){outcome={ok:false,checks,error:error.stack};}
  finally{
    try{service?.close();}catch(error){outcome={...outcome,ok:false,cleanup:error.stack};}
    await desktop?.close().catch(error=>{outcome={...outcome,ok:false,cleanup:error.stack};});if(workspace&&!workspace.isDestroyed())workspace.destroy();for(const ses of sessions)await ses.closeAllConnections();if(web)await new Promise(resolve=>web.close(resolve));await writeFile(resultFile,JSON.stringify(outcome,null,2));app.exit(outcome.ok?0:1);
  }
}

test('real hidden Electron activity visibility and production video acquire/release', {timeout:45000},async()=>{
  const root=path.resolve(import.meta.dirname,'..'),directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-account-activity-'))),profile=path.join(directory,'profile'),resultFile=path.join(directory,'result.json');let child;
  try{
    await mkdir(profile);const imports=`import{app,BrowserWindow}from'electron';import assert from'node:assert/strict';import{createServer}from'node:http';import{writeFile}from'node:fs/promises';import{createDesktopManager,securePreferences}from ${JSON.stringify(pathToFileURL(path.join(root,'electron/runtime.mjs')).href)};import{createAccountActivity}from ${JSON.stringify(pathToFileURL(path.join(root,'electron/account-activity.mjs')).href)};`;
    await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),imports+'\n'+nativeFixture.toString()+`\napp.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(()=>nativeFixture(${JSON.stringify({profile,resultFile})}));`);
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;child=spawn(process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist/electron.exe'),[directory,'--disable-gpu','--no-first-run','--disable-background-networking'],{env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});let output='',expired=false;for(const stream of[child.stdout,child.stderr])stream.on('data',part=>{output=(output+part).slice(-5000);});
    const timer=setTimeout(()=>{expired=true;child.kill();},35000);let exitCode;try{exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});}finally{clearTimeout(timer);}
    const value=JSON.parse(await readFile(resultFile,'utf8').catch(()=>JSON.stringify({ok:false,error:output}))),report={...value,runner:{exitCode,expired}};await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/account-activity-native.json'),JSON.stringify(report,null,2));assert.equal(expired,false,output);assert.equal(exitCode,0,JSON.stringify(report));assert.equal(value.ok,true,value.error);assert.equal(value.checks.length,3);console.log(JSON.stringify(report,null,2));
  }finally{if(child?.exitCode===null)child.kill();assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-account-activity-/);await rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:100});}
});
