import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {createContext,runInContext} from 'node:vm';
import {parseAccountFile,encodeOriginalBackup,normalizeCookies} from '../server/account-formats.mjs';
import {canonicalStorageCodec,originalStorageCodec,createSessionData} from '../electron/session-data.mjs';

const account={id:randomUUID(),platform:'doubao',url:'https://www.doubao.com/chat/'};
const oauth='https://oauth.synthetic.invalid';
const cookie={name:'oauth_fixture',value:'synthetic-only-value',domain:'.oauth.synthetic.invalid',path:'/',secure:true,httpOnly:true,hostOnly:false,session:true};
const entries=[{origin:oauth,items:{fixture:'synthetic-only-storage'}}];
const full=(version=3)=>({format:'doubao-manager-backup',version,accounts:[account],sessions:{[account.id]:{cookies:[cookie],localStorage:entries}},...(version===3?{fingerprints:{}}:{})});

test('Only explicit original v2/v3 full files produce wholePartition, and full export preserves OAuth data',()=>{
  for(const version of [2,3]){const parsed=parseAccountFile(full(version));assert.equal(parsed.wholePartition,true);assert.equal(parsed.sessions[account.id].cookies[0].domain,cookie.domain);assert.deepEqual(parsed.sessions[account.id].localStorage,entries);assert.equal(parseAccountFile(encodeOriginalBackup(parsed)).wholePartition,true);}
  assert.throws(()=>parseAccountFile([cookie],{platform:'doubao',wholePartition:true}),/域/);
  assert.throws(()=>parseAccountFile({format:'fangyue-cookie-export',schemaVersion:1,instanceKind:'doubao',cookies:[cookie]},{wholePartition:true}),/域/);
  assert.throws(()=>parseAccountFile([{...account,cookies:[cookie],wholePartition:true}],{wholePartition:true}),/域/);
  assert.equal(parseAccountFile('sessionid=synthetic-only',{platform:'doubao',wholePartition:true}).wholePartition,undefined);
});

test('Whole-partition cookies and storage keep validation of syntax, credentials, size, duplicates and prefixes',()=>{
  assert.throws(()=>normalizeCookies([cookie],account),/域/);assert.equal(normalizeCookies([cookie],account,{wholePartition:true}).length,1);
  assert.throws(()=>originalStorageCodec.decode(entries,account),/平台/);assert.equal(originalStorageCodec.decode(entries,account,{wholePartition:true})[0].origin,oauth);
  assert.throws(()=>normalizeCookies([cookie],account,{wholePartition:'true'}),/布尔/);
  for(const domain of ['..invalid.test','bad domain.test','-bad.test','bad.test/other','u@bad.test'])assert.throws(()=>normalizeCookies([{...cookie,domain}],account,{wholePartition:true}));
  assert.throws(()=>normalizeCookies([{...cookie,name:'__Host-fixture',hostOnly:false}],account,{wholePartition:true}));
  for(const origin of ['file:///C:/fixture','https://u:p@oauth.synthetic.invalid','https://oauth.synthetic.invalid/path',' https://oauth.synthetic.invalid','javascript:alert(1)'])assert.throws(()=>originalStorageCodec.decode([{origin,items:{fixture:'synthetic'}}],account,{wholePartition:true}));
  assert.throws(()=>originalStorageCodec.decode([entries[0],entries[0]],account,{wholePartition:true}),/重复/);
  assert.throws(()=>originalStorageCodec.decode([{origin:oauth,items:{fixture:'x'.repeat(1024*1024+1)}}],account,{wholePartition:true}));
  assert.throws(()=>canonicalStorageCodec.decode([],account,{wholePartition:'true'}),/布尔/);
});

async function fixture(t,{id=account.id}={}){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-whole-partition-'));let views=[],manager;const partitions=new Map();
  const session={defaultSession:{},fromPartition:key=>{if(!partitions.has(key)){let jar=[];partitions.set(key,{cookies:{get:async query=>structuredClone(query?.name?jar.filter(c=>c.name===query.name):jar),set:async c=>{const u=new URL(c.url);jar.push({...c,domain:c.domain||u.hostname,hostOnly:!c.domain,session:c.expirationDate===undefined});},flushStore:async()=>{}},clearStorageData:async()=>{jar=[];},flushStorageData:()=>{},clearCache:async()=>{}});}return partitions.get(key);}};
  const options={session,viewsForAccount:()=>views,dataDir,storageCodec:originalStorageCodec};manager=createSessionData(options);
  t.after(async()=>{await manager.close();await rm(dataDir,{recursive:true,force:true});});
  const a={...account,id};const ses=session.fromPartition('persist:owb-account-'+id);
  function view(origin=oauth,owner=ses){const values=new Map();const context=createContext({location:{origin},localStorage:{get length(){return values.size;},key:i=>[...values.keys()][i],getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),clear:()=>values.clear()}});const wc=new EventEmitter();Object.assign(wc,{session:owner,isDestroyed:()=>false,getURL:()=>origin+'/',executeJavaScript:async code=>structuredClone(runInContext(code,context))});return{wc,values};}
  return{a,ses,session,partitions,dataDir,get manager(){return manager;},view,views:v=>{views=v;},async reopen(){await manager.close();manager=createSessionData(options);},async disk(){return JSON.parse(await readFile(path.join(dataDir,'pending-session-data.json'),'utf8'));}};
}

test('Full restore writes only the fresh UUID partition; pending OAuth origin survives reopen and applies only there',async t=>{
  const f=await fixture(t);const other=f.session.fromPartition('persist:owb-account-'+randomUUID());await other.cookies.set({url:oauth,name:'sibling',value:'unchanged'});
  const snapshot={cookies:[cookie],localStorage:entries};const result=await f.manager.restoreSession(f.a,snapshot,{wholePartition:true,mergeStorage:true});assert.equal(result.restored,true);assert.deepEqual(result.pendingOrigins,[oauth]);assert.equal((await f.disk()).accounts[f.a.id].wholePartition,true);await f.reopen();
  const foreign=f.view(oauth,other);await assert.rejects(f.manager.applyPending(f.a,foreign.wc),/不属于/);assert.equal(foreign.values.size,0);
  const view=f.view();f.views([view.wc]);assert.equal((await f.manager.applyPending(f.a,view.wc)).applied,true);assert.equal(view.values.get('fixture'),'synthetic-only-storage');assert.equal((await other.cookies.get({}))[0].value,'unchanged');assert.equal((await f.disk()).accounts[f.a.id].storage.length,0);
  const exported=await f.manager.exportSession(f.a,{wholePartition:true});assert.equal(exported.cookies[0].domain,cookie.domain);assert.deepEqual(exported.localStorage,entries);await assert.rejects(f.manager.exportSession(f.a),/平台/);
});

test('Whole restore rejects existing targets, invalid mode and non-UUID ids before replacing any data',async t=>{
  const nonUUID=await fixture(t,{id:'legacy-account'});await assert.rejects(nonUUID.manager.restoreSession(nonUUID.a,{cookies:[],localStorage:entries},{wholePartition:true}),/UUID/);
  const existing=await fixture(t);await existing.ses.cookies.set({url:'https://www.doubao.com',name:'existing',value:'retain'});await assert.rejects(existing.manager.restoreSession(existing.a,{cookies:[cookie],localStorage:entries},{wholePartition:true}),/新建|空/);assert.equal((await existing.ses.cookies.get({}))[0].value,'retain');
  const owned=await fixture(t);owned.views([owned.view('https://www.doubao.com').wc]);await assert.rejects(owned.manager.restoreSession(owned.a,{cookies:[],localStorage:entries},{wholePartition:true}),/新建|空/);
  const invalid=await fixture(t);await assert.rejects(invalid.manager.restoreSession(invalid.a,{cookies:[],localStorage:[]},{wholePartition:'true'}),/布尔/);await assert.rejects(invalid.manager.restoreSession(invalid.a,{cookies:[cookie],localStorage:entries}),/域/);
});

test('Explicit full export includes OAuth in a newly used account, without requiring a previous full restore',async t=>{
  const f=await fixture(t);const view=f.view();view.values.set('fixture','synthetic-only-storage');f.views([view.wc]);const exported=await f.manager.exportSession(f.a,{wholePartition:true});assert.deepEqual(exported.localStorage,entries);assert.equal(f.partitions.size,1);assert.equal((await f.manager.applyPending(f.a,view.wc)).applied,false);
});

test('An aged full backup retains live cookies without reviving expired entries or rejecting the entire restore',async t=>{
 const f=await fixture(t),set=f.ses.cookies.set;
 f.ses.cookies.set=async value=>{if(value.expirationDate!==undefined&&value.expirationDate<=Date.now()/1000)return;return set(value);};
 const expired={...cookie,name:'expired_fixture',session:false,expirationDate:1};
 const aged=full();aged.sessions[account.id].cookies.push(expired);assert.equal(parseAccountFile(aged).sessions[account.id].cookies[1].expirationDate,1);
 assert.throws(()=>normalizeCookies([{...expired,domain:'.doubao.com'}],account),/过期/);
 const result=await f.manager.restoreSession(f.a,{cookies:[expired,cookie],localStorage:[]},{wholePartition:true});
 assert.equal(result.restored,true);assert.equal(result.cookieCount,1);assert.deepEqual((await f.ses.cookies.get({})).map(value=>value.name),[cookie.name]);
});

test('A failed whole restore rolls back cookies and never leaves the broader pending scope behind',async t=>{
  const f=await fixture(t),set=f.ses.cookies.set;f.ses.cookies.set=async value=>{if(value.name==='controlled_failure')throw Error('synthetic setter failure');return set(value);};
  await assert.rejects(f.manager.restoreSession(f.a,{cookies:[cookie,{...cookie,name:'controlled_failure'}],localStorage:entries},{wholePartition:true}),error=>error.compensated===true);
  assert.deepEqual(await f.ses.cookies.get({}),[]);assert.equal((await f.disk()).accounts[f.a.id].wholePartition,undefined);assert.equal((await f.manager.applyPending(f.a,f.view().wc)).applied,false);
});

test('Malformed persisted whole-partition scope is rejected and the original pending bytes stay intact',async t=>{
  const f=await fixture(t);await f.manager.restoreSession(f.a,{cookies:[],localStorage:[]});await f.manager.close();const file=path.join(f.dataDir,'pending-session-data.json'),raw=await f.disk();raw.accounts[f.a.id].wholePartition='true';const bytes=JSON.stringify(raw);await writeFile(file,bytes);await f.reopen();await assert.rejects(f.manager.exportSession(f.a),/原文件已保留/);assert.equal(await readFile(file,'utf8'),bytes);
});
