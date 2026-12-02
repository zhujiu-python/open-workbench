import test from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProxyPool} from '../server/proxy-pool.mjs';

async function fixture(t){const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-proxy-pool-'));const key=randomBytes(32);let accounts=Array.from({length:5},(_,i)=>({id:`synthetic-${i}`,name:`合成账号${i}`}));
  const seal=async value=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);};
  const unseal=async value=>{const decipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12));decipher.setAuthTag(value.subarray(12,28));return Buffer.concat([decipher.update(value.subarray(28)),decipher.final()]).toString('utf8');};
  let pool=await createProxyPool({dataDir,getAccounts:()=>accounts,seal,unseal});t.after(async()=>{await pool.close();await rm(dataDir,{recursive:true,force:true});});
  return{get pool(){return pool;},get accounts(){return accounts;},setAccounts:value=>{accounts=value;},file:path.join(dataDir,'proxy-pool.json'),dataDir,seal,unseal,async reopen(overrides={}){await pool.close();pool=await createProxyPool({dataDir,getAccounts:()=>accounts,seal,unseal,...overrides});return pool;}};
}

test('Proxy pool: credentials are encrypted, list is non-secret, duplicate batch/save failure leaves prior bytes',async t=>{
  const f=await fixture(t);const added=await f.pool.save({name:'合成池',lines:'127.0.0.1:1080:synthetic-user:synthetic-password\n[::1]:1081',parent:'http://127.0.0.1:8080'});assert.equal(added.length,2);
  const disk=await readFile(f.file,'utf8');assert.ok(!disk.includes('synthetic-user'));assert.ok(!disk.includes('synthetic-password'));assert.ok(!disk.includes('127.0.0.1:8080'));assert.ok(JSON.parse(disk).proxies.every(p=>p.sealed));
  const listed=await f.pool.list();assert.equal(listed.proxies[0].address,'127.0.0.1:1080');assert.equal(listed.proxies[0].hasAuth,true);assert.equal(listed.proxies[0].proxy,undefined);assert.ok(!JSON.stringify(listed).includes('synthetic-password'));
  assert.deepEqual(await f.pool.credentials(added[0].id),{proxy:'127.0.0.1:1080:synthetic-user:synthetic-password',parent:'http://127.0.0.1:8080'});
  await f.reopen();assert.equal((await f.pool.credentials(added[0].id)).proxy,'127.0.0.1:1080:synthetic-user:synthetic-password');
  const before=await readFile(f.file,'utf8');await assert.rejects(f.pool.save({lines:'127.0.0.1:1081\nsocks5://127.0.0.1:1081'}),/重复/);assert.equal(await readFile(f.file,'utf8'),before);
  await assert.rejects(f.pool.save({lines:'127.0.0.1:2\nnot-a-proxy'}));assert.equal(await readFile(f.file,'utf8'),before);
  await f.reopen({seal:async()=>{throw new Error('controlled crypto unavailability');}});await assert.rejects(f.pool.save({lines:'127.0.0.1:3'}),/加密/);assert.equal(await readFile(f.file,'utf8'),before);
});

test('Proxy pool: failed tests retain last success but prevent new bindings; same exit IP shares capacity',async t=>{
  const f=await fixture(t);const[p1,p2,p3]=await f.pool.save({lines:'127.0.0.1:1080\n127.0.0.1:1081\n127.0.0.1:1082'});
  await f.pool.recordTest(p1.id,{ip:'192.0.2.10',elapsedMs:10});await f.pool.recordTest(p2.id,{ip:'192.0.2.10',elapsedMs:20});await f.pool.recordTest(p3.id,{ip:'192.0.2.20',elapsedMs:30});
  const before=(await f.pool.list()).proxies.find(p=>p.id===p1.id);await f.pool.recordFailure(p1.id,[{code:'PROXY_AUTH_REJECTED',service:'synthetic'}]);const failed=(await f.pool.list()).proxies.find(p=>p.id===p1.id);assert.equal(failed.exitIp,before.exitIp);assert.equal(failed.testedAt,before.testedAt);assert.equal(failed.elapsedMs,10);assert.ok(failed.testError);assert.ok(failed.failedAt);
  await assert.rejects(f.pool.plan({accountIds:['synthetic-0'],proxyIds:[p1.id],capacity:1}),/测试通过/);
  await f.pool.recordTest(p1.id,{ip:'192.0.2.10',elapsedMs:11});await assert.rejects(f.pool.plan({accountIds:['synthetic-0','synthetic-1'],proxyIds:[p1.id,p2.id],capacity:1}),/容量不足/);
  const plan=await f.pool.plan({accountIds:['synthetic-0','synthetic-1'],proxyIds:[p1.id,p2.id,p3.id],capacity:1});assert.deepEqual(plan.changes.map(c=>c.proxyId),[p1.id,p3.id]);await f.pool.commit(plan);assert.equal(await f.pool.binding('synthetic-1'),p3.id);
  await assert.rejects(f.pool.save({id:p1.id,lines:'127.0.0.1:1084'}),/绑定/);await assert.rejects(f.pool.remove(p1.id),/绑定/);
  await f.pool.recordFailure(p1.id,[]);const keep=await f.pool.plan({accountIds:['synthetic-0'],proxyIds:[],capacity:1});assert.deepEqual(keep.changes,[]);await f.pool.commit(keep);assert.equal(await f.pool.binding('synthetic-0'),p1.id);
});

test('Proxy pool: preview covers accounts and pool revisions; commit rejects changed names, tests, tampering and replays',async t=>{
  const f=await fixture(t);const[p]=await f.pool.save({lines:'127.0.0.1:1080'});await f.pool.recordTest(p.id,{ip:'2001:db8::1',elapsedMs:1});const input={accountIds:['synthetic-0'],proxyIds:[p.id],capacity:2};
  let plan=await f.pool.plan(input);f.setAccounts(f.accounts.map((a,i)=>i? a:{...a,name:'renamed'}));await assert.rejects(f.pool.commit(plan),/变化/);assert.equal(await f.pool.binding('synthetic-0'),'');
  plan=await f.pool.plan(input);await f.pool.recordTest(p.id,{ip:'2001:db8::2',elapsedMs:2});await assert.rejects(f.pool.commit(plan),/变化/);
  plan=await f.pool.plan(input);const tampered=structuredClone(plan);tampered.changes[0].name='tampered';await assert.rejects(f.pool.commit(tampered),/预览/);
  await f.pool.commit(plan);await assert.rejects(f.pool.commit(plan),/变化/);assert.equal((await f.pool.configuration('synthetic-0')).id,p.id);
  const clear=await f.pool.plan({accountIds:['synthetic-0'],proxyIds:[],capacity:2,clear:true});assert.equal(clear.changes[0].proxyId,'');await f.pool.commit(clear);assert.equal(await f.pool.configuration('synthetic-0'),null);
});

test('Proxy pool: replacement and pruning are explicit, damaged crypto never silently becomes a direct binding',async t=>{
  const f=await fixture(t);const[p1,p2]=await f.pool.save({lines:'127.0.0.1:1080\n127.0.0.1:1081'});await f.pool.recordTest(p1.id,{ip:'192.0.2.1',elapsedMs:1});await f.pool.recordTest(p2.id,{ip:'192.0.2.2',elapsedMs:1});
  await f.pool.commit(await f.pool.plan({accountIds:['synthetic-0'],proxyIds:[p1.id],capacity:1}));const replaced=await f.pool.plan({accountIds:['synthetic-0'],proxyIds:[p2.id],capacity:1,replace:true});assert.equal(replaced.changes[0].previous,p1.id);await f.pool.commit(replaced);assert.equal(await f.pool.binding('synthetic-0'),p2.id);
  await f.reopen({unseal:async()=>{throw new Error('controlled different-key failure');}});const publicList=await f.pool.list();assert.ok(publicList.proxies.every(p=>p.locked));assert.equal(await f.pool.binding('synthetic-0'),p2.id);await assert.rejects(f.pool.configuration('synthetic-0'),/不会改用直连/);
  f.setAccounts(f.accounts.filter(a=>a.id!=='synthetic-0'));await f.pool.prune();assert.deepEqual(JSON.parse(await readFile(f.file,'utf8')).bindings,{});await f.pool.remove(p2.id);
  const invalid='{"version":1,"revision":0,"capacity":1,"proxies":[],"bindings":{"synthetic":"missing"}}';await writeFile(f.file,invalid);await assert.rejects(f.reopen(),/不会改用直连/);assert.equal(await readFile(f.file,'utf8'),invalid);
});

test('Proxy pool: 1000-row bound and async sealing are atomic even when accounts change mid-save',async t=>{
  const f=await fixture(t);await assert.rejects(f.pool.save({lines:Array.from({length:1001},(_,i)=>`127.0.0.1:${1000+i}`).join('\n')}),/1000/);
  await assert.rejects(f.pool.save({id:0,lines:'127.0.0.1:1080'}),/标识/);
  let changed=false;await f.reopen({seal:async value=>{if(!changed){changed=true;f.setAccounts(f.accounts.map((a,i)=>i?a:{...a,name:'changed-during-seal'}));}return f.seal(value);}});
  await assert.rejects(f.pool.save({lines:'127.0.0.1:1080'}),/账号选择已变化/);assert.equal((await f.pool.list()).proxies.length,0);
});

test('Proxy pool: exactly 1000 distinct endpoints can be encrypted and reopened as one batch',async t=>{
  const f=await fixture(t);const saved=await f.pool.save({lines:Array.from({length:1000},(_,i)=>`127.0.0.1:${1000+i}`).join('\n')});assert.equal(saved.length,1000);await f.reopen();assert.equal((await f.pool.list()).proxies.length,1000);
});
