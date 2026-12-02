import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createBrowserIdentityRuntime} from '../electron/browser-identity-runtime.mjs';

const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
function fakeSession(){const entries=new Map();let id=0;const control={failRegistration:false,failHeader:false,failUnregister:false,registered:0};const ses={control,ua:'original-agent',headers:null,registerPreloadScript:script=>{control.registered++;if(control.failRegistration)throw new Error('controlled registration failure');const result='synthetic-'+(++id);entries.set(result,{...script,id:result});return result;},getPreloadScripts:()=>[...entries.values()],unregisterPreloadScript:registration=>{if(control.failUnregister)throw new Error('controlled cleanup denial');entries.delete(registration);},setUserAgent:value=>{ses.ua=value;},getUserAgent:()=>ses.ua,webRequest:{onBeforeSendHeaders:(filter,callback)=>{if(control.failHeader){control.failHeader=false;throw new Error('controlled header failure');}ses.headers=filter===null?null:callback;}}};return ses;}
async function directory(t){const dir=await mkdtemp(path.join(os.tmpdir(),'owb-identity-runtime-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}

test('Identity registration: close awaits an install not yet registered and rejects all later ensure operations',async t=>{
  const dir=await directory(t),entered=gate(),release=gate(),ses=fakeSession();const runtime=createBrowserIdentityRuntime({dataDir:dir,ensureIdentity:async()=>{entered.resolve();await release.promise;return{seed:'0'.repeat(64)};}});
  const pending=runtime.ensureAccount({id:'synthetic_a'},ses);await entered.promise;let closed=false;const closing=runtime.close().then(()=>{closed=true;});await new Promise(resolve=>setTimeout(resolve,15));assert.equal(closed,false);await assert.rejects(runtime.ensureAccount({id:'synthetic_b'},fakeSession()),/关闭/);release.resolve();await assert.rejects(pending,/关闭/);await closing;assert.equal(closed,true);assert.equal(ses.control.registered,0);assert.equal(ses.getPreloadScripts().length,0);
});

test('Identity registration: failed native registration is never cached as success; sessions cannot cross account owners',async t=>{
  const dir=await directory(t),ses=fakeSession();let calls=0;const runtime=createBrowserIdentityRuntime({dataDir:dir,chromeVersion:'150.2.3.4',ensureIdentity:async()=>{calls++;return{seed:'0'.repeat(64)};}});t.after(()=>runtime.close());ses.control.failRegistration=true;await assert.rejects(runtime.ensureAccount({id:'synthetic_a'},ses),/未能注册/);assert.equal(ses.getPreloadScripts().length,0);ses.control.failRegistration=false;const profile=await runtime.ensureAccount({id:'synthetic_a'},ses);assert.equal(ses.getPreloadScripts().length,1);const count=ses.control.registered;await runtime.ensureAccount({id:'synthetic_a'},ses);assert.equal(ses.control.registered,count);await assert.rejects(runtime.ensureAccount({id:'synthetic_b'},ses),/跨账号/);assert.equal(calls,3);
  const source=await readFile(ses.getPreloadScripts()[0].filePath,'utf8');assert.match(source,/contextBridge\.executeInMainWorld/);assert.ok(!source.includes('0'.repeat(64)));let headers;ses.headers({requestHeaders:{'user-agent':'wrong','SEC-CH-UA':'wrong','accept-language':'wrong',Unrelated:'preserved'}},value=>headers=value.requestHeaders);assert.equal(Object.keys(headers).filter(key=>key.toLowerCase()==='user-agent').length,1);assert.equal(headers['User-Agent'],profile.userAgent);assert.equal(headers['sec-ch-ua'],profile.headers['sec-ch-ua']);assert.equal(headers.Unrelated,'preserved');
});

test('Identity registration: failed profile replacement retains prior registration and headers; cleanup failure is reported',async t=>{
  const dir=await directory(t),ses=fakeSession();let seed='0'.repeat(64);const runtime=createBrowserIdentityRuntime({dataDir:dir,ensureIdentity:async()=>({seed})});const first=await runtime.ensureAccount({id:'synthetic_a'},ses);const registration=ses.getPreloadScripts()[0].id;seed='1'.repeat(64);ses.control.failHeader=true;await assert.rejects(runtime.ensureAccount({id:'synthetic_a'},ses),/未能注册/);assert.deepEqual(ses.getPreloadScripts().map(value=>value.id),[registration]);assert.equal(ses.ua,first.userAgent);assert.ok(await runtime.ensureAccount({id:'synthetic_a'},ses));assert.equal(ses.getPreloadScripts().length,1);assert.notEqual(ses.getPreloadScripts()[0].id,registration);ses.control.failUnregister=true;await assert.rejects(runtime.close(),/清理未完成/);ses.control.failUnregister=false;for(const entry of ses.getPreloadScripts())ses.unregisterPreloadScript(entry.id);
});
