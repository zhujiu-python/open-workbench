import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {createAccountProxyRuntime} from '../electron/proxy-runtime.mjs';

async function fixture(t,options={}){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-proxy-runtime-'));const key=randomBytes(32),sessions=new Map(),views=new Map(),calls=[];
  const controls={ip:'192.0.2.100',confirm:true,failFetch:false,failProxy:null,cryptoAvailable:true,backend:'dpapi',accounts:[{id:'synthetic_a',name:'A',proxy:''},{id:'synthetic_b',name:'B',proxy:''}]};
  const safeStorage={getSelectedStorageBackend:()=>controls.backend,isAsyncEncryptionAvailable:async()=>controls.cryptoAvailable,encryptStringAsync:async value=>{calls.push('async-encrypt');const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),data]);},decryptStringAsync:async bytes=>{calls.push('async-decrypt');const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return{result:Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'),shouldReEncrypt:false};},isEncryptionAvailable:()=>{throw new Error('legacy API must not be chosen');},encryptString:()=>{throw new Error('legacy API must not be chosen');}};
  const session={defaultSession:{default:true},fromPartition(partition){if(sessions.has(partition))return sessions.get(partition);const ses={partition,proxyCalls:[],closeCalls:0,clearCalls:0,guard:null,webRequest:{onBeforeRequest:(_filter,callback)=>{ses.guard=callback;}},setProxy:async config=>{ses.proxyCalls.push(config);if(controls.failProxy?.(partition,config))throw new Error('controlled setProxy failure');ses.config=config;},closeAllConnections:async()=>{ses.closeCalls++;},clearStorageData:async()=>{ses.clearCalls++;},fetch:async(_url,request)=>{assert.equal(ses.config.mode,'fixed_servers');assert.equal(ses.config.proxyBypassRules,'<-loopback>');assert.equal(request.credentials,'omit');assert.equal(request.redirect,'error');if(controls.failFetch)throw new Error('controlled isolated fetch failure');return new Response(JSON.stringify({ip:controls.ip}));}};sessions.set(partition,ses);return ses;}};
  for(const account of controls.accounts){const ses=session.fromPartition('persist:owb-account-'+account.id);views.set(account.id,[{session:ses,isDestroyed:()=>false,policies:[],reloadCount:0,setWebRTCIPHandlingPolicy(value){this.policies.push(value);},reload(){this.reloadCount++;}}]);}
  const parameters={dataDir,safeStorage,session,getAccounts:()=>controls.accounts,getViews:id=>views.get(id)??[],confirmChange:async()=>{calls.push('confirm');return controls.confirm;},testEndpoints:[{service:'synthetic',url:'http://127.0.0.1:9/fixture',json:true}],...options};
  let runtime=await createAccountProxyRuntime(parameters);t.after(async()=>{await runtime.close();await rm(dataDir,{recursive:true,force:true});});
  const guard=id=>{const ses=session.fromPartition('persist:owb-account-'+id);let decision;ses.guard?.({url:'http://localhost/fixture'},value=>decision=value);return decision;};
  const add=async()=>{const[value]=await runtime.save({lines:'127.0.0.1:9:synthetic-user:synthetic-password'});assert.equal((await runtime.test([value.id]))[0].ok,true);return value;};
  return{get runtime(){return runtime;},controls,sessions,views,calls,session,dataDir,guard,add,async reopen(){await runtime.close();runtime=await createAccountProxyRuntime(parameters);return runtime;}};
}

test('Proxy coordinator mock boundary: asynchronous OS crypto is preferred and basic_text cannot persist credentials',async t=>{
  const f=await fixture(t);const id=(await f.runtime.save({lines:'127.0.0.1:9:synthetic-user:synthetic-password'}))[0].id;assert.equal((await f.runtime.credentials(id)).proxy,'127.0.0.1:9:synthetic-user:synthetic-password');assert.ok(f.calls.includes('async-encrypt'));assert.ok(f.calls.includes('async-decrypt'));assert.ok(!(await readFile(path.join(f.dataDir,'proxy-pool.json'),'utf8')).includes('synthetic-password'));
  f.controls.backend='basic_text';await assert.rejects(f.runtime.save({lines:'127.0.0.1:10'}),/加密/);assert.equal((await f.runtime.list()).proxies.length,1);
});

test('Proxy coordinator mock boundary: cancellation is one-time and never changes account routes or bindings',async t=>{
  const f=await fixture(t),proxy=await f.add();f.controls.confirm=false;const preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});assert.equal((await f.runtime.apply(preview.token)).canceled,true);assert.deepEqual((await f.runtime.list()).bindings,{});assert.equal(f.runtime.status(preview.token).canceled,true);await assert.rejects(f.runtime.apply(preview.token),/失效/);assert.equal(f.session.fromPartition('persist:owb-account-synthetic_a').proxyCalls.length,0);
});

test('Proxy coordinator mock boundary: apply configures only selected account and closes every ephemeral test session',async t=>{
  const f=await fixture(t);for(const account of f.controls.accounts)await f.runtime.ensureAccount(account);const b=f.session.fromPartition('persist:owb-account-synthetic_b'),before=b.proxyCalls.length,proxy=await f.add();const preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});const result=await f.runtime.apply(preview.token);assert.equal(result.applied,1);assert.equal(f.runtime.status(preview.token).stage,'done');assert.equal((await f.runtime.list()).bindings.synthetic_a,proxy.id);
  assert.equal(b.proxyCalls.length,before);assert.equal(f.views.get('synthetic_a')[0].reloadCount,1);assert.equal(f.views.get('synthetic_b')[0].reloadCount,0);assert.deepEqual(f.guard('synthetic_a'),{});assert.deepEqual(f.guard('synthetic_b'),{});
  const a=f.session.fromPartition('persist:owb-account-synthetic_a');assert.match(a.config.proxyRules,/^socks5:\/\/127\.0\.0\.1:/);assert.equal(a.config.proxyBypassRules,'<-loopback>');assert.equal(f.views.get('synthetic_a')[0].policies.at(-1),'disable_non_proxied_udp');
  for(const[partition,ses]of f.sessions)if(partition.startsWith('proxy-test-')){assert.ok(ses.closeCalls>=2);assert.equal(ses.clearCalls,1);}
});

test('Proxy coordinator mock boundary: failed switching rolls back old route; failed compensation leaves only selected account blocked',async t=>{
  const f=await fixture(t);for(const account of f.controls.accounts)await f.runtime.ensureAccount(account);const proxy=await f.add();let once=true;f.controls.failProxy=(partition,config)=>{if(once&&partition.endsWith('synthetic_a')&&config.mode==='fixed_servers'){once=false;return true;}return false;};
  let preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});await assert.rejects(f.runtime.apply(preview.token),/配置失败/);assert.deepEqual((await f.runtime.list()).bindings,{});assert.equal(f.session.fromPartition('persist:owb-account-synthetic_a').config.mode,'system');assert.deepEqual(f.guard('synthetic_a'),{});assert.deepEqual(f.guard('synthetic_b'),{});
  f.controls.failProxy=partition=>partition.endsWith('synthetic_a');preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});await assert.rejects(f.runtime.apply(preview.token));assert.deepEqual(f.guard('synthetic_a'),{cancel:true});assert.deepEqual(f.guard('synthetic_b'),{});assert.deepEqual((await f.runtime.list()).bindings,{});
});

test('Proxy coordinator mock boundary: account revision and changed exit IP invalidate preview before account switching',async t=>{
  const f=await fixture(t),proxy=await f.add();let preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});f.controls.accounts[0].name='renamed';await assert.rejects(f.runtime.apply(preview.token),/变化/);assert.ok(!f.calls.includes('confirm'));
  preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});f.controls.ip='192.0.2.101';await assert.rejects(f.runtime.apply(preview.token),error=>error.code==='PROXY_EXIT_CHANGED');assert.equal(f.session.fromPartition('persist:owb-account-synthetic_a').proxyCalls.length,0);assert.deepEqual((await f.runtime.list()).bindings,{});assert.equal((await f.runtime.list()).proxies[0].exitIp,'192.0.2.101');
});

test('Proxy coordinator mock boundary: bound credential decryption failure never silently installs system/direct route',async t=>{
  const f=await fixture(t),proxy=await f.add();const preview=await f.runtime.preview({accountIds:['synthetic_a'],proxyIds:[proxy.id],capacity:1});await f.runtime.apply(preview.token);await f.reopen();const a=f.session.fromPartition('persist:owb-account-synthetic_a'),before=a.proxyCalls.length;f.controls.cryptoAvailable=false;await assert.rejects(f.runtime.ensureAccount(f.controls.accounts[0]),/不会改用直连/);assert.equal(a.proxyCalls.length,before);assert.deepEqual(f.guard('synthetic_a'),{cancel:true});assert.equal((await f.runtime.list()).bindings.synthetic_a,proxy.id);
});

test('Proxy coordinator mock boundary: explicit legacy HTTP and SOCKS routes are preserved while invalid legacy auth remains blocked',async t=>{
  const f=await fixture(t);const account=f.controls.accounts[0],ses=f.session.fromPartition('persist:owb-account-'+account.id);
  account.proxy='http://127.0.0.1:9';assert.equal((await f.runtime.ensureAccount(account)).bound,false);assert.equal(ses.config.proxyRules,'http://127.0.0.1:9');assert.equal(ses.config.mode,'fixed_servers');
  account.proxy='socks5://127.0.0.1:9';await f.runtime.ensureAccount(account);assert.match(ses.config.proxyRules,/^socks5:\/\/127\.0\.0\.1:/);assert.notEqual(ses.config.proxyRules,account.proxy);
  const before=ses.proxyCalls.length;account.proxy='http://synthetic-user:synthetic-password@127.0.0.1:9';await assert.rejects(f.runtime.ensureAccount(account),/旧版HTTP/);assert.equal(ses.proxyCalls.length,before);assert.deepEqual(f.guard(account.id),{cancel:true});
});
