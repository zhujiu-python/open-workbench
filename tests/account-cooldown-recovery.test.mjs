import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {createWorkbenchServer} from '../server/index.mjs';
import {createCanvasVideoRuntime} from '../electron/canvas-video-runtime.mjs';

const pause=()=>new Promise(resolve=>setTimeout(resolve,5));
const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const coords=job=>({canvasId:job.canvasId,nodeId:job.nodeId,requestId:job.requestId,taskId:job.id});
const warning='账号冷却已保存，但账号列表标记未能同步。';

async function fixture(t){
 const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-cooldown-recovery-')));
 let web,video,desktop,rejectUpdates=true,beforeUpdate,counts,startup;
 const start=async()=>{
  web=undefined;video=undefined;counts={prepare:0,submit:0,read:0,view:0,guard:0,marker:0};
  let accountReader;
  const getAccounts=()=>web?.store.snapshot().accounts??[];
  desktop={
   async configureAccountStateUpdates(handler,{getAccounts:readAccounts}={}){
    // Reproduce main.mjs: the owning workbench variable is still unassigned.
    assert.deepEqual(getAccounts(),[]);assert.equal(typeof readAccounts,'function');accountReader=readAccounts;
    video=await createCanvasVideoRuntime({dataDir:directory,getAccounts,
     onAccountCooldown:async marker=>{counts.marker++;await beforeUpdate?.(marker);if(rejectUpdates)throw Error('synthetic private hook detail must not leak');return handler(marker);},
     driver:{supports:()=>true,prepare:async()=>{counts.prepare++;return{key:'synthetic-owned-node'};},preflight:async()=>({ready:true}),submit:async()=>{counts.submit++;},read:async p=>{counts.read++;return{ownerKey:p.owner.key,state:'failed',failureCode:'QUOTA_EXHAUSTED'};}},
     acquireOwnedAccountView:async account=>{counts.view++;return{getURL:()=> 'https://www.doubao.com/chat/synthetic',session:{getStoragePath:()=>path.join(directory,'Partitions','owb-account-'+account.id)},executeJavaScript:async()=>assert.fail('No fixture may execute a webpage')};},
     withAccountGuard:async(_account,operation)=>{counts.guard++;return operation();},saveResult:async()=>assert.fail('No fixture produces media'),pollIntervalMs:10,timeoutMs:1000,commandTimeoutMs:100,
    });
    startup=await video.reconcileAccountCooldowns({getAccounts:accountReader});return startup;
   },
   reconcileAccountCooldowns:()=>video.reconcileAccountCooldowns({getAccounts:accountReader}),
   canvasVideoAction:(action,input)=>video[action](input),
   closeCanvasVideo:()=>video.close(),
  };
  web=await createWorkbenchServer({dataDir:directory,port:0,desktop});return startup;
 };
 const call=async(route,method='GET',body)=>{const response=await fetch(web.url+'/api'+route,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});assert.equal(response.ok,true,route);return response.json();};
 const close=async()=>{await web?.close();};
 t.after(async()=>{await close();assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-cooldown-recovery-/);await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
 await start();
 const account=async name=>call('/accounts','POST',{platform:'doubao',name});
 const fail=async account=>{
  const job=await video.submit({canvasId:'synthetic-board',nodeId:'synthetic-node',requestId:'synthetic-request',platform:'doubao',generationMode:'canvas',model:'seedance2.5',duration:5,ratio:'16:9',prompt:'Synthetic local fixture',accountId:account.id});
  for(let attempt=0;attempt<200;attempt++){const value=video.peek(coords(job));if(value.status==='failed')return value;await pause();}assert.fail('Synthetic typed failure did not finish');
 };
 return{directory,start,close,call,account,fail,web:()=>web,video:()=>video,desktop:()=>desktop,counts:()=>counts,startup:()=>startup,setReject:value=>{rejectUpdates=value;},setBeforeUpdate:value=>{beforeUpdate=value;}};
}

function assertNoExecution(counts){for(const key of ['prepare','submit','read','view','guard'])assert.equal(counts[key],0,key+' must remain zero during metadata recovery');}

test('HTTP startup restores authoritative daily markers, retries hook failure, ignores expired/short/canvas/orphan records and never executes a task',async t=>{
 const f=await fixture(t),quota=await f.account('Synthetic quota'),text=await f.account('Synthetic non-generation'),expired=await f.account('Synthetic expired'),short=await f.account('Synthetic short'),canvas=await f.account('Synthetic canvas'),deleted=await f.account('Synthetic deleted');
 const failed=await f.fail(quota);assert.equal(failed.warning,warning);assert.equal(f.counts().submit,1);assert.equal((await f.call('/state')).accounts.find(a=>a.id===quota.id).cooldownMarker,undefined);
 await f.call('/accounts/'+deleted.id,'DELETE');await f.close();
 const filename=path.join(f.directory,'canvas-video-tasks.json'),journal=JSON.parse(await readFile(filename,'utf8')),future=Date.now()+3600000,originalMessage=journal.jobs[0].message;
 journal.cooldowns.push(
  {accountId:text.id,scope:'account',until:future,reason:'NON_GENERATION_RESPONSE'},
  {accountId:expired.id,scope:'account',until:Date.now()-1,reason:'QUOTA_EXHAUSTED'},
  {accountId:short.id,scope:'account',until:future,reason:'AUTH_REQUIRED'},
  {accountId:canvas.id,scope:'doubao-canvas',until:future,reason:'CANVAS_QUOTA_EXHAUSTED'},
  {accountId:deleted.id,scope:'account',until:future,reason:'QUOTA_EXHAUSTED'},
  // A separate canvas record must not clear a failed whole-account sync.
  {accountId:quota.id,scope:'doubao-canvas',until:future,reason:'CANVAS_QUOTA_EXHAUSTED'},
 );
 const unrelated=structuredClone(journal.jobs[0]);unrelated.id=randomUUID();unrelated.nodeId='other-node';unrelated.requestId='other-request';unrelated.request.nodeId=unrelated.nodeId;unrelated.request.requestId=unrelated.requestId;
 unrelated.scope=createHash('sha256').update(JSON.stringify({canvasId:unrelated.canvasId,nodeId:unrelated.nodeId,requestId:unrelated.requestId})).digest('hex');unrelated.payloadHash=createHash('sha256').update(JSON.stringify(unrelated.request)).digest('hex');unrelated.policyWarning='Synthetic unrelated task warning';journal.jobs.push(unrelated);
 await writeFile(filename,JSON.stringify(journal));const initialBytes=await readFile(filename,'utf8');
 const rejected=await f.start();assert.equal(rejected.ok,false);assert.equal(rejected.failed,2);assert.equal(rejected.warning,warning);assert.equal(f.counts().marker,2);assertNoExecution(f.counts());assert.equal(await readFile(filename,'utf8'),initialBytes);
 assert.equal((await f.call('/canvas/video-context')).warning,warning);assert.ok(!JSON.stringify(rejected).includes('private'));assert.equal((await f.call('/health')).ok,true);
 f.setReject(false);const recovered=await f.desktop().reconcileAccountCooldowns();assert.equal(recovered.ok,true);assert.equal(recovered.synced,2);assert.equal(recovered.failed,0);assert.equal(recovered.skipped,5);assertNoExecution(f.counts());
 const accounts=(await f.call('/state')).accounts;assert.equal(accounts.length,5);assert.equal(accounts.some(a=>a.id===deleted.id),false);
 const records=JSON.parse(await readFile(filename,'utf8'));assert.deepEqual(records.cooldowns,journal.cooldowns);assert.deepEqual(records.rotationIndexes,journal.rotationIndexes);assert.equal(records.jobs[0].status,'failed');assert.equal(records.jobs[0].message,originalMessage);assert.equal(records.jobs[0].policyWarning,undefined);assert.equal(records.jobs[1].policyWarning,'Synthetic unrelated task warning');assert.equal(records.jobs[1].message,unrelated.message);assert.equal(f.video().peek(coords(failed)).warning,undefined);assert.equal((await f.video().context()).warning,undefined);
 for(const [account,reason,label]of [[quota,'QUOTA_EXHAUSTED','额度用尽'],[text,'NON_GENERATION_RESPONSE','无用账号 可删除']])assert.deepEqual(accounts.find(a=>a.id===account.id).cooldownMarker,{accountId:account.id,until:journal.cooldowns.find(r=>r.accountId===account.id&&r.scope==='account').until,reason,label});
 for(const account of [expired,short,canvas])assert.equal(accounts.find(a=>a.id===account.id).cooldownMarker,undefined);
 const metadataBytes=await readFile(path.join(f.directory,'workbench.json'),'utf8'),journalBytes=await readFile(filename,'utf8'),markerCalls=f.counts().marker;
 assert.equal((await f.desktop().reconcileAccountCooldowns()).synced,0);assert.equal(f.counts().marker,markerCalls);assert.equal(await readFile(path.join(f.directory,'workbench.json'),'utf8'),metadataBytes);assert.equal(await readFile(filename,'utf8'),journalBytes);
 await f.close();await f.start();assertNoExecution(f.counts());assert.equal(f.counts().marker,0);assert.equal(f.startup().ok,true);assert.equal(await readFile(filename,'utf8'),journalBytes);
});

test('HTTP deletion winning a pending marker callback never revives its account or changes the original failed task',async t=>{
 const f=await fixture(t),account=await f.account('Synthetic deletion race'),failed=await f.fail(account),entered=gate(),release=gate();
 f.setReject(false);f.setBeforeUpdate(async()=>{entered.resolve();await release.promise;});
 const before={...f.counts()},operation=f.desktop().reconcileAccountCooldowns();await entered.promise;await f.call('/accounts/'+account.id,'DELETE');release.resolve();
 const result=await operation;assert.equal(result.ok,true);assert.equal(result.failed,0);assert.equal(result.synced,0);assert.equal(result.skipped,1);assert.equal((await f.call('/state')).accounts.length,0);
 const saved=JSON.parse(await readFile(path.join(f.directory,'canvas-video-tasks.json'),'utf8'));assert.equal(saved.cooldowns[0].accountId,account.id);assert.equal(saved.jobs[0].status,'failed');assert.equal(saved.jobs[0].message,failed.message);assert.equal(saved.jobs[0].policyWarning,undefined);
 for(const key of ['prepare','submit','read','view','guard'])assert.equal(f.counts()[key],before[key]);
});

test('closing waits for an in-flight journal-only synchronization and a closed runtime performs no later writes',async t=>{
 const f=await fixture(t),account=await f.account('Synthetic close'),failed=await f.fail(account),entered=gate(),release=gate();
 f.setReject(false);f.setBeforeUpdate(async()=>{entered.resolve();await release.promise;});const operation=f.desktop().reconcileAccountCooldowns();await entered.promise;
 let closed=false;const closing=f.close().then(()=>{closed=true;});await pause();assert.equal(closed,false);release.resolve();assert.equal((await operation).ok,true);await closing;
 const filename=path.join(f.directory,'canvas-video-tasks.json'),bytes=await readFile(filename,'utf8'),result=await f.desktop().reconcileAccountCooldowns();assert.equal(result.ok,false);assert.match(result.warning,/已关闭/);assert.equal(await readFile(filename,'utf8'),bytes);assert.equal(f.video().peek(coords(failed)).status,'failed');
});
