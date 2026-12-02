import {spawn} from 'node:child_process';
import {access,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temporary=await mkdtemp(path.join(os.tmpdir(),'owb-session-data-smoke-'));
const output=path.join(temporary,'result.json');
const source=`
import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {writeFile,readFile} from 'node:fs/promises';
import {createSessionData} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/session-data.mjs')).href)};
app.setPath('userData',${JSON.stringify(path.join(temporary,'profile'))});
app.on('window-all-closed',()=>{});
const root=${JSON.stringify(temporary)},out=${JSON.stringify(output)};
let web,other,manager;const windows=new Map(),checks=[];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const prefs=ses=>({session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true});
async function page(account,url){const ses=session.fromPartition('persist:owb-account-'+account.id);const window=new BrowserWindow({show:false,width:800,height:600,webPreferences:prefs(ses)});windows.set(account.id,window);await window.loadURL(url);return window.webContents;}
const viewList=id=>{const window=windows.get(id);return window&&!window.isDestroyed()&&!window.webContents.isDestroyed()?[window.webContents]:[];};
const value=async(ses,name='fixture')=>(await ses.cookies.get({name}))[0]?.value;
async function serve(port){const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>isolated synthetic fixture</title><p>local</p><script>sessionStorage.setItem("fixtureLoadCount",String(Number(sessionStorage.getItem("fixtureLoadCount")||0)+1));</script>');});await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));return server;}
app.whenReady().then(async()=>{
try{
 const restart=process.env.OWB_SESSION_PHASE==='restart';let ports;
 if(restart)ports=JSON.parse(await readFile(root+'/ports.json','utf8'));
 web=await serve(ports?.main??0);other=await serve(ports?.other??0);ports={main:web.address().port,other:other.address().port};
 if(!restart)await writeFile(root+'/ports.json',JSON.stringify(ports));
 const origin='http://127.0.0.1:'+ports.main,second='http://127.0.0.1:'+ports.other;
 const a={id:'synthetic_a',platform:'custom',url:origin},b={id:'synthetic_b',platform:'custom',url:origin};
 const sa=session.fromPartition('persist:owb-account-'+a.id),sb=session.fromPartition('persist:owb-account-'+b.id);
 manager=createSessionData({session,viewsForAccount:viewList,dataDir:root+'/session-metadata'});
 let wa=await page(a,origin),wb=await page(b,origin);
 if(restart){
   assert.equal(await value(sa),'synthetic-A');assert.equal(await value(sb),'synthetic-B');
   assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');assert.equal(await wb.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-B');
   checks.push('new Electron process preserves each account cookie jar and localStorage');
   const detach=manager.attachView(a,wa);await wa.loadURL(second);let loaded,loads;for(let i=0;i<200;i++){try{loaded=await wa.executeJavaScript('localStorage.getItem("fixture")');loads=await wa.executeJavaScript('Number(sessionStorage.getItem("fixtureLoadCount"))');}catch{}if(loaded==='pending-synthetic-A'&&loads===2&&!wa.isLoading())break;await pause(10);}assert.equal(loaded,'pending-synthetic-A');assert.equal(loads,2);assert.equal(await wa.executeJavaScript('localStorage.getItem("retained-second")'),'keep-across-merge');await pause(100);assert.equal(await wa.executeJavaScript('Number(sessionStorage.getItem("fixtureLoadCount"))'),2);detach();
   const pendingExport=await manager.exportSession(a);assert.equal(pendingExport.localStorage[0].origin,second);
   checks.push('merge-mode pending survives a new process, preserves unknown keys and reloads its matching origin exactly once without a loop');
   const cleaned=await manager.retryPendingCleanup();assert.equal(cleaned.length,1);assert.equal(cleaned[0].accountId,'synthetic_cleanup');assert.equal(cleaned[0].cleared,true);assert.equal((await manager.pendingCleanup()).length,0);
   checks.push('persisted cleanup failure is retried explicitly in the next process');
 }else{
   await wa.executeJavaScript('document.cookie="fixture=synthetic-A; path=/; SameSite=Lax; Max-Age=3600"; localStorage.setItem("fixture","synthetic-A")');
   await wb.executeJavaScript('document.cookie="fixture=synthetic-B; path=/; SameSite=Lax; Max-Age=3600"; localStorage.setItem("fixture","synthetic-B")');
   await session.defaultSession.cookies.set({url:origin,name:'fixture',value:'synthetic-default',expirationDate:Date.now()/1000+3600});
   const saved=await manager.exportSession(a);assert.equal(saved.cookies.find(c=>c.name==='fixture').value,'synthetic-A');assert.equal(saved.localStorage[0].items.find(x=>x.key==='fixture').value,'synthetic-A');
   assert.equal(await value(sb),'synthetic-B');assert.equal(await value(session.defaultSession),'synthetic-default');checks.push('exports only the selected native account partition; sibling and default remain separate');
   await assert.rejects(manager.restoreSession(a,{...saved,cookies:[...saved.cookies,{name:'bad',value:'synthetic',domain:'evil.test',path:'/'}]}),/域/);assert.equal(await value(sa),'synthetic-A');assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');checks.push('bad cookie anywhere fails whole-snapshot preflight before changing old data');
   let failOnce=true;const cookies={get:sa.cookies.get.bind(sa.cookies),flushStore:sa.cookies.flushStore.bind(sa.cookies),set:async details=>{if(details.name==='synthetic-reject'&&failOnce){failOnce=false;throw new Error('controlled native setter failure');}return sa.cookies.set(details);}};
   const shim={cookies,clearStorageData:sa.clearStorageData.bind(sa),flushStorageData:sa.flushStorageData.bind(sa),clearCache:sa.clearCache.bind(sa)};
   const faulty=createSessionData({session:{fromPartition:()=>shim},viewsForAccount:()=>[],dataDir:root+'/fault-metadata'});
   const replacement={name:'synthetic-first',value:'synthetic',domain:'127.0.0.1',hostOnly:true,path:'/',secure:false,httpOnly:false,session:true};
   let compensation;try{await faulty.restoreSession(a,{cookies:[replacement,{...replacement,name:'synthetic-reject'}],localStorage:[]});}catch(error){compensation=error;}
   assert.equal(compensation?.compensated,true);assert.equal(await value(sa),'synthetic-A');assert.equal(await value(sa,'synthetic-first'),undefined);await faulty.close();checks.push('controlled partial cookie setter failure compensates through the real native cookie jar');
   const extra=new BrowserWindow({show:false,webPreferences:prefs(sa)});await extra.loadURL(second);const otherWc=extra.webContents;await otherWc.executeJavaScript('localStorage.setItem("fixture","second-before")');let storageFault=true;
   const guarded={session:sa,isDestroyed:()=>otherWc.isDestroyed(),getURL:()=>otherWc.getURL(),executeJavaScript:async script=>{if(storageFault&&script.includes('localStorage.setItem')){storageFault=false;throw new Error('controlled localStorage write failure');}return otherWc.executeJavaScript(script);}};
   const partialStorage=createSessionData({session,viewsForAccount:()=>[wa,guarded],dataDir:root+'/storage-fault-metadata'});let storageCompensation;
   try{await partialStorage.restoreSession(a,{cookies:saved.cookies,localStorage:[{origin,items:[{key:'fixture',value:'temporary-change'},{key:'merge-transient',value:'must-be-removed'}]},{origin:second,items:[{key:'fixture',value:'should-fail'}]}]},{mergeStorage:true});}catch(error){storageCompensation=error;}
   assert.equal(storageCompensation?.compensated,true);assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');assert.equal(await wa.executeJavaScript('localStorage.getItem("merge-transient")'),null);assert.equal(await otherWc.executeJavaScript('localStorage.getItem("fixture")'),'second-before');assert.equal(await value(sa),'synthetic-A');await partialStorage.close();extra.destroy();checks.push('controlled second-origin merge failure replaces the prior native snapshot exactly and removes transient merged keys');
   const kept=await manager.clearSession(a,{keepData:true});assert.equal(kept.kept,true);assert.equal(kept.cleared,false);assert.equal(await value(sa),'synthetic-A');
   wa=await page(a,origin);assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');checks.push('keep-data closes owned views while retaining native cookies and storage');
   const cleared=await manager.clearSession(a);assert.equal(cleared.cleared,true);assert.equal(await value(sa),undefined);assert.equal(await value(sb),'synthetic-B');assert.equal(await value(session.defaultSession),'synthetic-default');
   wa=await page(a,origin);assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),null);
   const restored=await manager.restoreSession(a,saved);assert.equal(restored.restored,true);assert.equal(restored.loginVerified,false);assert.equal(restored.fingerprintRestored,false);assert.equal(await value(sa),'synthetic-A');assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');checks.push('native clear and verified restore recover selected cookies and same-origin localStorage without touching siblings');
   await wa.executeJavaScript('localStorage.setItem("retained-main","keep-me");localStorage.setItem("fixture","temporary-old")');await manager.restoreSession(a,{cookies:saved.cookies,localStorage:[{origin,items:[{key:'fixture',value:'synthetic-A'},{key:'added-by-merge',value:'new-value'}]}]},{mergeStorage:true});assert.equal(await wa.executeJavaScript('localStorage.getItem("retained-main")'),'keep-me');assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');assert.equal(await wa.executeJavaScript('localStorage.getItem("added-by-merge")'),'new-value');await manager.restoreSession(a,saved);assert.equal(await wa.executeJavaScript('localStorage.getItem("retained-main")'),null);assert.equal(await wa.executeJavaScript('localStorage.getItem("added-by-merge")'),null);checks.push('native explicit merge preserves unknown keys and overrides incoming keys; the unchanged default replace removes unknown keys');
   const cross=createSessionData({session,viewsForAccount:()=>[wb],dataDir:root+'/cross-metadata'});await assert.rejects(cross.exportSession(a),/其他账号/);await cross.close();checks.push('cross-account view injection is rejected before access');
   await wa.loadURL(second);await wa.executeJavaScript('localStorage.setItem("retained-second","keep-across-merge");localStorage.setItem("fixture","old-second")');await wa.loadURL(origin);await manager.restoreSession(a,{cookies:saved.cookies,localStorage:[{origin:second,items:[{key:'fixture',value:'pending-synthetic-A'}]}]},{mergeStorage:true});assert.equal(await wa.executeJavaScript('localStorage.getItem("fixture")'),'synthetic-A');assert.equal(JSON.parse(await readFile(root+'/session-metadata/pending-session-data.json','utf8')).accounts[a.id].storageMode,'merge');checks.push('unloaded origin is deferred with canonical data and explicit merge mode rather than navigating or writing another origin');
   const cleanup={id:'synthetic_cleanup',platform:'custom',url:origin};const sc=session.fromPartition('persist:owb-account-'+cleanup.id);await sc.cookies.set({url:origin,name:'fixture',value:'synthetic-cleanup',expirationDate:Date.now()/1000+3600});
   const failedSession={cookies:sc.cookies,clearStorageData:async()=>{throw new Error('controlled cleanup denial');},flushStorageData:sc.flushStorageData.bind(sc),clearCache:sc.clearCache.bind(sc)};
   const denied=createSessionData({session:{fromPartition:()=>failedSession},viewsForAccount:()=>[],dataDir:root+'/session-metadata'});const deniedResult=await denied.clearSession(cleanup);assert.equal(deniedResult.cleared,false);assert.equal(deniedResult.pendingCleanup,true);assert.equal(await value(sc),'synthetic-cleanup');await denied.close();checks.push('controlled clear failure preserves account deletion failure and writes pending cleanup for explicit retry');
 }
 await sa.cookies.flushStore();await sb.cookies.flushStore();sa.flushStorageData();sb.flushStorageData();await manager.close();await pause(100);
 await writeFile(out,JSON.stringify({ok:true,phase:process.env.OWB_SESSION_PHASE,checks},null,2));
}catch(error){await writeFile(out,JSON.stringify({ok:false,checks,error:error.stack},null,2));}
finally{await manager?.close().catch(()=>{});for(const window of windows.values())if(!window.isDestroyed())window.destroy();for(const server of [web,other])if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}app.exit(0);}
});
`;
try{
  await writeFile(path.join(temporary,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(temporary,'main.mjs'),source);
  const executable=process.env.OWB_ELECTRON??path.join(root,'node_modules','electron','dist','electron.exe');await access(executable);
  const all=[];
  for(const phase of ['initial','restart']){
    const env={...process.env,OWB_SESSION_PHASE:phase};delete env.ELECTRON_RUN_AS_NODE;
    const child=spawn(executable,[temporary,'--disable-gpu','--no-first-run'],{windowsHide:true,env,stdio:['ignore','pipe','pipe']});let diagnostics='';child.stdout.on('data',x=>diagnostics+=x);child.stderr.on('data',x=>diagnostics+=x);const timer=setTimeout(()=>child.kill(),30000);
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);if(code!==0)throw new Error(`Electron会话检查${phase}退出码${code}: ${diagnostics.slice(-2000)}`);
    const result=JSON.parse(await readFile(output,'utf8'));if(!result.ok)throw new Error(`${phase}: ${result.error}`);all.push(...result.checks);await rm(output);
  }
  console.log(JSON.stringify({ok:true,checks:all,coverage:'official hidden Electron; two synthetic account partitions; local HTTP fixtures; controlled setter and cleanup fault injection; new-process restart'},null,2));
}finally{
  const resolved=path.resolve(temporary);if(path.dirname(resolved)!==path.resolve(os.tmpdir())||!path.basename(resolved).startsWith('owb-session-data-smoke-'))throw new Error('拒绝清理非本次临时目录。');
  await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
