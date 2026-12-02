// Explicitly invoked native integration check; all cookies/storage are synthetic.
import {spawn} from 'node:child_process';
import {access,mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temporary=await mkdtemp(path.join(os.tmpdir(),'owb-whole-native-'));
const resultPath=path.join(temporary,'result.json');
const moduleURL=name=>JSON.stringify(pathToFileURL(path.join(root,name)).href);
const source=`
import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createSessionData,originalStorageCodec} from ${moduleURL('electron/session-data.mjs')};
import {parseAccountFile,encodeOriginalBackup} from ${moduleURL('server/account-formats.mjs')};
app.setPath('userData',${JSON.stringify(path.join(temporary,'profile'))});
app.on('window-all-closed',()=>{});
const root=${JSON.stringify(temporary)},resultPath=${JSON.stringify(resultPath)};
const windows=new Map(),checks=[];let server,manager;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const jar=id=>session.fromPartition('persist:owb-account-'+id);
const owned=id=>{const w=windows.get(id);return w&&!w.isDestroyed()?[w.webContents]:[];};
const cookieValue=async ses=>(await ses.cookies.get({name:'oauth_fixture'}))[0]?.value;
async function page(account,url,{apply=false}={}){const w=new BrowserWindow({show:false,width:600,height:400,webPreferences:{session:jar(account.id),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}});windows.set(account.id,w);if(apply)manager.attachView(account,w.webContents);await w.loadURL(url);return w.webContents;}
async function seed(ses,url,value){await ses.cookies.set({url,name:'oauth_fixture',value,path:'/',httpOnly:true,sameSite:'lax',expirationDate:Date.now()/1000+3600});await ses.cookies.flushStore();}
app.whenReady().then(async()=>{try{
 const restart=process.env.OWB_WHOLE_PHASE==='restart';let fixture=restart?JSON.parse(await readFile(root+'/fixture.json','utf8')):null;
 server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>Synthetic OAuth origin</title><p>No remote platform.</p>');});await new Promise(resolve=>server.listen(fixture?.port??0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 manager=createSessionData({session,viewsForAccount:owned,dataDir:root+'/metadata'});
 if(!restart){
   const source={id:randomUUID(),platform:'doubao',url:'https://www.doubao.com/chat/'},target={...source,id:randomUUID()},sibling={...source,id:randomUUID()};
   const sourceView=await page(source,origin),siblingView=await page(sibling,origin);await seed(jar(source.id),origin,'synthetic-source');await seed(jar(sibling.id),origin,'synthetic-sibling');await seed(session.defaultSession,origin,'synthetic-default');
   await sourceView.executeJavaScript('localStorage.setItem("oauth_fixture","synthetic-source-storage");localStorage.setItem("__proto__","literal-key-value")');await siblingView.executeJavaScript('localStorage.setItem("oauth_fixture","synthetic-sibling-storage")');
   await assert.rejects(manager.exportSession(source),/平台/);
   const snapshot=await manager.exportSession(source,{wholePartition:true});assert.equal(snapshot.cookies.length,1);assert.equal(snapshot.localStorage[0].origin,origin);checks.push('full export includes a third-party HTTP origin from an owned hidden account view, without prior full restore');
   const original=encodeOriginalBackup({accounts:[source],sessions:{[source.id]:{cookies:snapshot.cookies,localStorage:originalStorageCodec.encode(snapshot.localStorage,source,{wholePartition:true})}},fingerprints:{}});const parsed=parseAccountFile(JSON.stringify(original));assert.equal(parsed.wholePartition,true);
   const incoming=parsed.sessions[source.id];const restored=await manager.restoreSession(target,{...incoming,localStorage:originalStorageCodec.decode(incoming.localStorage,target,{wholePartition:true})},{wholePartition:true,mergeStorage:true});assert.equal(restored.restored,true);assert.deepEqual(restored.pendingOrigins,[origin]);assert.equal(await cookieValue(jar(target.id)),'synthetic-source');checks.push('original full backup parser and strict codec restore OAuth cookie only into a fresh UUID partition');
   await assert.rejects(manager.applyPending(target,siblingView),/不属于/);assert.equal(await siblingView.executeJavaScript('localStorage.getItem("oauth_fixture")'),'synthetic-sibling-storage');assert.equal(await cookieValue(session.defaultSession),'synthetic-default');assert.equal(await cookieValue(jar(sibling.id)),'synthetic-sibling');checks.push('foreign owned-session mismatch is rejected, sibling and default cookie jars and sibling localStorage stay unchanged');
   const pending=JSON.parse(await readFile(root+'/metadata/pending-session-data.json','utf8'));assert.equal(pending.accounts[target.id].wholePartition,true);assert.equal(pending.accounts[target.id].storage[0].origin,origin);fixture={port:server.address().port,source,target,sibling};await writeFile(root+'/fixture.json',JSON.stringify(fixture));checks.push('pending canonical storage persists wholePartition and the exact OAuth origin without navigating the new account');
 }else{
   const targetView=await page(fixture.target,origin,{apply:true});const deadline=Date.now()+5000;while(Date.now()<deadline&&await targetView.executeJavaScript('localStorage.getItem("oauth_fixture")')!=='synthetic-source-storage')await pause(25);
   assert.equal(await targetView.executeJavaScript('localStorage.getItem("oauth_fixture")'),'synthetic-source-storage');assert.equal(await targetView.executeJavaScript('localStorage.getItem("__proto__")'),'literal-key-value');assert.equal(await cookieValue(jar(fixture.target.id)),'synthetic-source');checks.push('a separate Electron process loads persisted full scope, restores pending OAuth localStorage, and keeps the imported cookie');
   const sibling=await page(fixture.sibling,origin);assert.equal(await sibling.executeJavaScript('localStorage.getItem("oauth_fixture")'),'synthetic-sibling-storage');assert.equal(await cookieValue(jar(fixture.sibling.id)),'synthetic-sibling');assert.equal(await cookieValue(session.defaultSession),'synthetic-default');checks.push('restart leaves default and sibling sessions unchanged');
   const exported=await manager.exportSession(fixture.target,{wholePartition:true});assert.equal(exported.localStorage[0].origin,origin);assert.equal(exported.cookies[0].value,'synthetic-source');await assert.rejects(manager.exportSession(fixture.target),/平台/);const pending=JSON.parse(await readFile(root+'/metadata/pending-session-data.json','utf8'));assert.equal(pending.accounts[fixture.target.id].storage.length,0);assert.equal(pending.accounts[fixture.target.id].wholePartition,true);checks.push('full export remains explicit and regular export remains strict; successfully applied pending entries are removed');
 }
 for(const w of windows.values()){await w.webContents.session.cookies.flushStore();w.webContents.session.flushStorageData();}await manager.close();await pause(100);await writeFile(resultPath,JSON.stringify({ok:true,phase:process.env.OWB_WHOLE_PHASE,checks}));
}catch(error){await writeFile(resultPath,JSON.stringify({ok:false,checks,error:error.stack}));}finally{await manager?.close().catch(()=>{});for(const w of windows.values())if(!w.isDestroyed())w.destroy();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}app.exit(0);}});
`;

try{
  await writeFile(path.join(temporary,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(temporary,'main.mjs'),source);
  const executable=process.env.OWB_ELECTRON??path.join(root,'node_modules/electron/dist/electron.exe');await access(executable);const checks=[];
  for(const phase of ['initial','restart']){
    const env={...process.env,OWB_WHOLE_PHASE:phase};delete env.ELECTRON_RUN_AS_NODE;
    const child=spawn(executable,[temporary,'--disable-gpu','--no-first-run'],{windowsHide:true,env,stdio:['ignore','pipe','pipe']});let diagnostics='';child.stdout.on('data',s=>diagnostics+=s);child.stderr.on('data',s=>diagnostics+=s);const timer=setTimeout(()=>child.kill(),20000);
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);if(code!==0)throw new Error('Synthetic native process exited '+code+': '+diagnostics.slice(-1500));
    const result=JSON.parse(await readFile(resultPath,'utf8'));if(!result.ok)throw new Error(phase+': '+result.error);checks.push(...result.checks);await rm(resultPath);
  }
  const report={ok:true,checks,scope:'Official installed hidden Electron, two separate processes, synthetic OAuth HTTP origin, three fresh UUID account partitions and isolated default session; no original user data or external platform calls.'};
  await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/session-whole-partition-native.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{
  const resolved=path.resolve(temporary);if(path.dirname(resolved)!==path.resolve(os.tmpdir())||!path.basename(resolved).startsWith('owb-whole-native-'))throw new Error('Refused cleanup outside this synthetic TEMP fixture.');await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:120});
}
