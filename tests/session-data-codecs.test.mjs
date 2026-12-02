import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {createContext,runInContext} from 'node:vm';
import {canonicalStorageCodec,originalStorageCodec,createSessionData} from '../electron/session-data.mjs';

const account={id:'synthetic_codec_account',platform:'doubao',url:'https://www.doubao.com/chat/'};
const origin='https://www.doubao.com';
const pairs=[{key:'fixture',value:'synthetic-value'},{key:'__proto__',value:'literal-proto-key'},{key:'constructor',value:'literal-constructor-key'},{key:'',value:''}];

test('Original static renderer storage dictionary converts explicitly to internal arrays and preserves literal keys',()=>{
  const record={origin,items:Object.fromEntries(pairs.map(p=>[p.key,p.value]))};const decoded=originalStorageCodec.decode([record],account);
  assert.deepEqual(decoded,[{origin,items:pairs}]);assert.deepEqual(originalStorageCodec.encode(decoded,account),[record]);assert.equal(Object.hasOwn(record.items,'__proto__'),true);assert.equal(Object.getPrototypeOf(record.items),Object.prototype);
  assert.throws(()=>originalStorageCodec.decode([{origin,items:pairs}],account),/对象/);assert.throws(()=>canonicalStorageCodec.decode([record],account),/列表/);
  assert.deepEqual(canonicalStorageCodec.decode(decoded,account),decoded);
});

test('Both storage boundary codecs validate origin, duplicates, type, size and reject executable properties',()=>{
  const record={origin,items:{fixture:'synthetic'}};
  for(const bad of [[record,record],[{...record,origin:'https://evildoubao.com'}],[{...record,origin:'https://www.doubao.com/path'}],[{...record,items:null}],[{...record,items:{fixture:7}}],[{...record,items:{fixture:null}}],[{...record,items:{fixture:'x'.repeat(1024*1024+1)}}]])assert.throws(()=>originalStorageCodec.decode(bad,account));
  assert.throws(()=>canonicalStorageCodec.decode([{origin,items:[{key:'same',value:'a'},{key:'same',value:'b'}]}],account),/重复/);
  let accessed=false;const getter={};Object.defineProperty(getter,'fixture',{enumerable:true,get(){accessed=true;return'synthetic';}});assert.throws(()=>originalStorageCodec.decode([{origin,items:getter}],account),/属性/);assert.equal(accessed,false);
  assert.throws(()=>originalStorageCodec.decode([{origin,items:new Map([['fixture','synthetic']])}],account),/普通对象/);
});

test('Original codec manager persists canonical pending data, reopens, then applies using the internal boundary',async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-codec-test-'));let manager;
  t.after(async()=>{await manager?.close();await rm(dataDir,{recursive:true,force:true});});
  // Deterministic adapter test; native Chromium persistence is tested by scripts/session-data-smoke.mjs.
  const ses={cookies:{get:async()=>[],set:async()=>{},flushStore:async()=>{}},clearStorageData:async()=>{},flushStorageData:()=>{},clearCache:async()=>{}};
  const session={fromPartition:partition=>{assert.equal(partition,'persist:owb-account-'+account.id);return ses;}};
  let views=[];manager=createSessionData({session,viewsForAccount:()=>views,dataDir,storageCodec:originalStorageCodec});
  const restored=await manager.restoreSession(account,{cookies:[],localStorage:[{origin,items:Object.fromEntries(pairs.map(p=>[p.key,p.value]))}]});assert.equal(restored.storageRestored,0);assert.deepEqual(restored.pendingOrigins,[origin]);
  const disk=JSON.parse(await readFile(path.join(dataDir,'pending-session-data.json'),'utf8'));assert.ok(Array.isArray(disk.accounts[account.id].storage[0].items),'persisted pending data must not take external dictionary shape');
  await manager.close();manager=createSessionData({session,viewsForAccount:()=>views,dataDir,storageCodec:originalStorageCodec});
  const storage=new Map([['old','prior-value']]);const context=createContext({location:{origin},localStorage:{get length(){return storage.size;},key:index=>[...storage.keys()][index],getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),clear:()=>storage.clear()}});
  const view=new EventEmitter();Object.assign(view,{session:ses,isDestroyed:()=>false,getURL:()=>origin+'/',executeJavaScript:async script=>structuredClone(runInContext(script,context))});views=[view];
  const applied=await manager.applyPending(account,view);assert.equal(applied.applied,true);assert.deepEqual([...storage.entries()],pairs.map(p=>[p.key,p.value]));
  const exported=await manager.exportSession(account);assert.deepEqual(exported.localStorage,[{origin,items:Object.fromEntries(pairs.map(p=>[p.key,p.value]))}]);assert.equal((await manager.applyPending(account,view)).applied,false);
  const after=JSON.parse(await readFile(path.join(dataDir,'pending-session-data.json'),'utf8'));assert.deepEqual(after.accounts[account.id].storage,[]);
});

async function storageFixture(t){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-storage-mode-'));const ses={cookies:{get:async()=>[],set:async()=>{},flushStore:async()=>{}},clearStorageData:async()=>{},flushStorageData:()=>{},clearCache:async()=>{}};const session={fromPartition:()=>ses};let views=[],manager;
  const options={session,viewsForAccount:()=>views,dataDir};manager=createSessionData(options);t.after(async()=>{await manager.close();await rm(dataDir,{recursive:true,force:true});});
  function view(at=origin,initial=[]){const values=new Map(initial);let deny=false,reloads=0;const context=createContext({location:{origin:at},localStorage:{get length(){return values.size;},key:index=>[...values.keys()][index],getItem:key=>values.get(key)??null,setItem:(key,value)=>{if(deny&&key==='denied')throw new Error('controlled storage quota');values.set(key,String(value));},clear:()=>values.clear()}});const wc=new EventEmitter();Object.assign(wc,{session:ses,isDestroyed:()=>false,getURL:()=>at+'/',executeJavaScript:async script=>structuredClone(runInContext(script,context)),reload:()=>{reloads++;queueMicrotask(()=>wc.emit('did-finish-load'));}});return{wc,values,setDenied:value=>{deny=value;},get reloads(){return reloads;}};}
  return{dataDir,get manager(){return manager;},views:value=>{views=value;},view,async reopen(){await manager.close();manager=createSessionData(options);},async disk(){return JSON.parse(await readFile(path.join(dataDir,'pending-session-data.json'),'utf8'));}};
}
async function until(predicate){const end=Date.now()+2000;while(Date.now()<end){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('storage operation did not finish');}

test('Storage modes: default replace removes unknown keys; explicit merge retains unknowns and overwrites matching keys',async t=>{
  const f=await storageFixture(t),view=f.view(origin,[['unknown','keep-only-on-merge'],['same','old']]);f.views([view.wc]);const snapshot={cookies:[],localStorage:[{origin,items:[{key:'same',value:'incoming'},{key:'added',value:'new'}]}]};
  await f.manager.restoreSession(account,snapshot,{mergeStorage:true});assert.deepEqual([...view.values],[['unknown','keep-only-on-merge'],['same','incoming'],['added','new']]);assert.equal((await f.disk()).accounts[account.id].storageMode,'merge');
  await f.manager.restoreSession(account,snapshot);assert.deepEqual([...view.values],[['same','incoming'],['added','new']]);assert.equal((await f.disk()).accounts[account.id].storageMode,'replace');
  await assert.rejects(f.manager.restoreSession(account,snapshot,{mergeStorage:'true'}),/布尔/);
});

test('Storage modes: failed merge replaces the old snapshot exactly and restores the previous pending mode',async t=>{
  const f=await storageFixture(t);const other='https://other.doubao.com';await f.manager.restoreSession(account,{cookies:[],localStorage:[{origin:other,items:[{key:'waiting',value:'unchanged'}]}]});const before=await f.disk();
  const view=f.view(origin,[['unknown','prior'],['same','old']]);view.setDenied(true);f.views([view.wc]);let failed;
  try{await f.manager.restoreSession(account,{cookies:[],localStorage:[{origin,items:[{key:'same',value:'new'},{key:'added',value:'transient'},{key:'denied',value:'failure'}]}]},{mergeStorage:true});}catch(error){failed=error;}
  assert.equal(failed?.compensated,true);assert.deepEqual([...view.values],[['unknown','prior'],['same','old']]);assert.deepEqual(await f.disk(),before);
});

test('Storage modes: merge pending survives reopen, keeps unmatched origins and reloads once only after success',async t=>{
  const f=await storageFixture(t),other='https://other.doubao.com';await f.manager.restoreSession(account,{cookies:[],localStorage:[{origin,items:[{key:'same',value:'new'},{key:'denied',value:'eventually'}]},{origin:other,items:[{key:'other',value:'pending'}]}]},{mergeStorage:true});await f.reopen();assert.equal((await f.disk()).accounts[account.id].storageMode,'merge');
  const unrelated=f.view('https://third.doubao.com',[['unrelated','stay']]);assert.equal((await f.manager.applyPending(account,unrelated.wc)).applied,false);assert.equal((await f.disk()).accounts[account.id].storage.length,2);
  const view=f.view(origin,[['unknown','preserved'],['same','old']]);view.setDenied(true);f.views([view.wc]);const detach=f.manager.attachView(account,view.wc);view.wc.emit('did-finish-load');await f.manager.close();assert.equal(view.reloads,0);assert.deepEqual([...view.values],[['unknown','preserved'],['same','old']]);assert.equal((await f.disk()).accounts[account.id].storage.length,2);
  view.setDenied(false);view.wc.emit('did-finish-load');await until(()=>view.reloads===1);await f.manager.close();await new Promise(resolve=>setTimeout(resolve,25));assert.equal(view.reloads,1);assert.equal(view.values.get('unknown'),'preserved');assert.equal(view.values.get('same'),'new');assert.equal(view.values.get('denied'),'eventually');const remaining=(await f.disk()).accounts[account.id].storage;assert.deepEqual(remaining,[{origin:other,items:[{key:'other',value:'pending'}]}]);detach();
});
