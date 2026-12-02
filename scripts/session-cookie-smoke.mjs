import {spawn} from 'node:child_process';
import {access,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),directory=await mkdtemp(path.join(os.tmpdir(),'owb-session-cookie-native-')),resultFile=path.join(directory,'result.json');
const source=`
import {app,BrowserWindow,session,safeStorage} from 'electron';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile,writeFile,access} from 'node:fs/promises';
import {createSessionCookiePersistence} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/session-cookie-persistence.mjs')).href)};
const dir=${JSON.stringify(directory)},out=${JSON.stringify(resultFile)},dataDir=dir+'/profile',phase=process.env.OWB_COOKIE_PHASE;app.setPath('userData',dataDir);app.on('window-all-closed',()=>{});
const checks=[],windows=[],errors=[];let ledger,server;const ids=['cookie_a','cookie_b'],accounts=ids.map(id=>({id}));
const seal=async plain=>{assert.notEqual(safeStorage.getSelectedStorageBackend?.(),'basic_text');const available=typeof safeStorage.isAsyncEncryptionAvailable==='function'?await safeStorage.isAsyncEncryptionAvailable():safeStorage.isEncryptionAvailable();assert.equal(available,true);const value=typeof safeStorage.encryptStringAsync==='function'?await safeStorage.encryptStringAsync(plain):safeStorage.encryptString(plain);const bytes=Buffer.isBuffer(value)?value:value.result;assert.ok(Buffer.isBuffer(bytes));return bytes;};
const unseal=async bytes=>{const value=typeof safeStorage.decryptStringAsync==='function'?await safeStorage.decryptStringAsync(bytes):safeStorage.decryptString(bytes);return typeof value==='string'?value:value.result;};
const factory=extra=>createSessionCookiePersistence({dataDir,seal,unseal,onError:value=>errors.push(value),...extra});
const shape=c=>({name:c.name,value:c.value,domain:c.domain,path:c.path,secure:c.secure,httpOnly:c.httpOnly,hostOnly:c.hostOnly,session:c.session,sameSite:c.sameSite,...(Object.hasOwn(c,'expirationDate')?{expirationDate:c.expirationDate}:{})});
const sessionCookie=async(ses,name='sessionid')=>(await ses.cookies.get({name}))[0];
const checkSession=c=>{assert.equal(c.session,true);assert.equal(Object.hasOwn(c,'expirationDate'),false);};
app.whenReady().then(async()=>{try{
 const sessions=ids.map(id=>session.fromPartition('persist:owb-account-'+id));for(const ses of sessions)await ses.setProxy({mode:'direct'});const[a,b]=sessions;
 server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>synthetic local session cookie fixture</title><p>local only</p>');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 if(phase==='initial'){
  ledger=await factory();for(let i=0;i<2;i++)await ledger.ensureAccount(accounts[i],sessions[i]);
  for(const [index,ses]of sessions.entries())await ses.cookies.set({url:'http://localhost/',name:'sessionid',value:index===0?'synthetic-session-A':'synthetic-session-B',path:'/',secure:false,httpOnly:true,sameSite:'lax'});
  await a.cookies.set({url:'https://localhost/',name:'__Host-synthetic',value:'synthetic-secure-session',path:'/',secure:true,httpOnly:true,sameSite:'strict'});
  await a.cookies.set({url:'http://localhost/',name:'persistent-control',value:'synthetic-persistent-control',path:'/',secure:false,httpOnly:false,sameSite:'lax',expirationDate:Date.now()/1000+3600});
  await writeFile(dir+'/expected.json',JSON.stringify({a:(await a.cookies.get({})).map(shape),b:(await b.cookies.get({})).map(shape)}));for(const id of ids)await ledger.flushAccount(id);
  for(const[id,secret]of [['cookie_a','synthetic-session-A'],['cookie_b','synthetic-session-B']]){const bytes=await readFile(dataDir+'/session-cookies/'+id+'.json','utf8');assert.ok(!bytes.includes(secret));assert.ok(!bytes.includes('sessionid'));assert.deepEqual(Object.keys(JSON.parse(bytes)).sort(),['savedAt','sealed','version']);}
  checks.push('actual Windows OS encryption stores only encrypted session-cookie ledgers; persistent control is excluded');
 }else{
  assert.equal(await sessionCookie(a),undefined);assert.equal(await sessionCookie(b),undefined);assert.ok(await sessionCookie(a,'persistent-control'));const expected=JSON.parse(await readFile(dir+'/expected.json','utf8'));
  if(phase==='restart'){
   const before=(await a.cookies.get({})).map(shape),denied=await factory({unseal:async()=>{throw new Error('controlled private decryption denial');}});await assert.rejects(denied.ensureAccount(accounts[0],a),error=>error.code==='SESSION_COOKIE_DECRYPT');assert.deepEqual((await a.cookies.get({})).map(shape),before);await denied.close();assert.deepEqual(errors,[{code:'SESSION_COOKIE_DECRYPT'}]);checks.push('native decryption denial rejects restoration and preserves the native cookie jar without leaking diagnostics');
  }
  ledger=await factory();const ra=await ledger.ensureAccount(accounts[0],a),rb=await ledger.ensureAccount(accounts[1],b);
  if(phase==='restart'){
   assert.equal(ra.restored,2);assert.equal(rb.restored,1);assert.deepEqual((await a.cookies.get({})).map(shape).sort((a,b)=>a.name.localeCompare(b.name)),expected.a.sort((a,b)=>a.name.localeCompare(b.name)));assert.deepEqual((await b.cookies.get({})).map(shape),expected.b);checkSession(await sessionCookie(a));checkSession(await sessionCookie(b));checkSession(await sessionCookie(a,'__Host-synthetic'));checks.push('fresh Electron process restores separate same-name session cookies with exact attributes and no expiration; persistent control is unchanged');
   await a.cookies.remove('http://localhost/','sessionid');await ledger.flushAccount('cookie_a');await ledger.forgetAccount('cookie_b',{clearData:false});await access(dataDir+'/session-cookies/cookie_b.json');checks.push('native explicit logout is flushed and keep-data detaches while retaining its encrypted ledger');
  }else if(phase==='logout-restart'){
   assert.equal(ra.restored,1);assert.equal(rb.restored,1);assert.equal(await sessionCookie(a),undefined);assert.equal((await sessionCookie(b)).value,'synthetic-session-B');checkSession(await sessionCookie(a,'__Host-synthetic'));await ledger.forgetAccount('cookie_b',{clearData:true});await assert.rejects(access(dataDir+'/session-cookies/cookie_b.json'),error=>error.code==='ENOENT');await b.cookies.remove('http://localhost/','sessionid');checks.push('another fresh process does not revive logged-out cookie; keep-data account restores, and clear-data deletes only its own ledger');
  }else{
   assert.equal(ra.restored,1);assert.equal(rb.restored,0);assert.equal(await sessionCookie(a),undefined);assert.equal(await sessionCookie(b),undefined);await assert.rejects(access(dataDir+'/session-cookies/cookie_b.json'),error=>error.code==='ENOENT');checks.push('final fresh process retains the other account secure session cookie and cannot revive cleared or logged-out cookies');
  }
 }
 await assert.rejects(ledger.ensureAccount({id:'default_rejected'},session.defaultSession),error=>error.code==='SESSION_COOKIE_SCOPE');await assert.rejects(ledger.ensureAccount({id:'cookie_b'},a),error=>error.code==='SESSION_COOKIE_SCOPE');
 for(const ses of sessions){const window=new BrowserWindow({show:false,webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true}});windows.push(window);await window.loadURL(origin+'/local-only-page');}
 for(const ses of sessions)await ses.cookies.flushStore();await ledger.close();ledger=null;await writeFile(out,JSON.stringify({ok:true,checks},null,2));
 }catch(error){await writeFile(out,JSON.stringify({ok:false,checks,error:error.stack},null,2));}finally{await ledger?.close().catch(()=>{});for(const window of windows)if(!window.isDestroyed())window.destroy();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}app.exit(0);}});
`;
try{
 await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),source);const executable=process.env.OWB_ELECTRON??path.join(root,'node_modules','electron','dist','electron.exe');await access(executable);const checks=[];
 for(const phase of ['initial','restart','logout-restart','clear-restart']){const env={...process.env,OWB_COOKIE_PHASE:phase};delete env.ELECTRON_RUN_AS_NODE;const child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,env,stdio:['ignore','pipe','pipe']});let diagnostics='',timedOut=false;child.stdout.on('data',v=>diagnostics+=v);child.stderr.on('data',v=>diagnostics+=v);const timer=setTimeout(()=>{timedOut=true;child.kill();},45000);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);if(timedOut||code!==0)throw new Error('会话 Cookie native '+phase+'未正常结束：'+diagnostics.slice(-2000));const result=JSON.parse(await readFile(resultFile,'utf8'));if(!result.ok)throw new Error(phase+': '+result.error);checks.push(...result.checks);await rm(resultFile);}
 console.log(JSON.stringify({ok:true,checks,coverage:'Official hidden Electron, Windows safeStorage OS encryption, four fresh processes, isolated synthetic localhost cookies, no external network or generation requests. Session expiration and security attributes are unchanged.'},null,2));
}finally{const absolute=path.resolve(directory);if(path.dirname(absolute)!==path.resolve(os.tmpdir())||!path.basename(absolute).startsWith('owb-session-cookie-native-'))throw new Error('拒绝清理非本次会话 Cookie 烟测目录。');await rm(absolute,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
