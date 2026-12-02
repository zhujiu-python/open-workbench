import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createWorkbenchServer} from '../server/index.mjs';

async function fixture(t,desktop){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-account-removal-'));const app=await createWorkbenchServer({dataDir,desktop,port:0});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(method,suffix,data)=>{const response=await fetch(app.url+suffix,{method,headers:data===undefined?{}:{'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});return{status:response.status,data:await response.json()};};
  const state=async()=>(await call('GET','/api/state')).data;
  const account=async name=>(await call('POST','/api/accounts',{name,platform:'custom',url:'http://localhost:4318/fixture'})).data;
  const task=async owner=>(await call('POST','/api/tasks',{prompt:'synthetic pending task, never run',kind:'text',mode:'manual',accountId:owner.id})).data;
  const bytes=()=>readFile(path.join(dataDir,'workbench.json'),'utf8');
  return{app,call,state,account,task,bytes};
}

test('Single account cleanup failure retains exact saved bytes, account metadata and task references',async t=>{
  const calls=[];const f=await fixture(t,{prepareAccountRemoval:async(account,options)=>{calls.push({id:account.id,options});throw new Error('controlled cleanup failure');}});
  const account=await f.account('synthetic failure'),task=await f.task(account);const before=await f.bytes();
  const response=await f.call('DELETE',`/api/accounts/${account.id}?clearData=true`);assert.equal(response.status,409);assert.match(response.data.error,/已保留/);assert.deepEqual(calls,[{id:account.id,options:{clearData:true}}]);assert.equal(await f.bytes(),before);
  const state=await f.state();assert.equal(state.accounts[0].id,account.id);assert.equal(state.tasks.find(x=>x.id===task.id).accountId,account.id);
});

test('Account removal keeps the native operation reservation until metadata is committed, including partial batches',async t=>{
 let f,reserved=0;const completed=[],scopes=[];
 f=await fixture(t,{
   withAccountChanges:async(ids,operation,options)=>{assert.equal(reserved,0);reserved++;scopes.push({ids:[...ids],partial:options?.skipBusy===true});try{const result=await operation();const current=(await f.state()).accounts;for(const id of result.removedIds??(result.ok?ids:[]))assert.equal(current.some(a=>a.id===id),false,'the native reservation must include the committed metadata');completed.push(true);return result;}finally{reserved--; }},
   prepareAccountRemoval:async account=>{assert.equal(reserved,1);assert.ok((await f.state()).accounts.some(a=>a.id===account.id));if(account.name==='synthetic busy')throw Error('account has an active video');return{cleared:true};},
 });
 const single=await f.account('synthetic single');assert.equal((await f.call('DELETE','/api/accounts/'+single.id+'?clearData=true')).status,200);
 const free=await f.account('synthetic free'),busy=await f.account('synthetic busy');
 const response=await f.call('POST','/api/accounts/delete-batch',{ids:[free.id,busy.id]});assert.equal(response.status,200);assert.deepEqual(response.data.removedIds,[free.id]);assert.deepEqual(response.data.failedIds,[busy.id]);
 assert.deepEqual(scopes,[{ids:[single.id],partial:false},{ids:[free.id,busy.id],partial:true}]);assert.equal(completed.length,2);assert.equal(reserved,0);
});

test('Single removal calls cleanup before metadata changes; default and explicit false retain browser data',async t=>{
  const calls=[];let f;f=await fixture(t,{prepareAccountRemoval:async(account,options)=>{assert.ok((await f.state()).accounts.some(x=>x.id===account.id),'metadata must remain while cleanup is in progress');calls.push({id:account.id,options});return options.clearData?{cleared:true}:{cleared:false,kept:true};}});
  for(const query of ['', '?clearData=false','?clearData=true']){
    const account=await f.account('synthetic '+query),task=await f.task(account);
    assert.equal((await f.call('DELETE',`/api/accounts/${account.id}${query}`)).status,200);const state=await f.state();assert.ok(!state.accounts.some(a=>a.id===account.id));assert.equal(state.tasks.find(x=>x.id===task.id).accountId,'');
  }
  assert.deepEqual(calls.map(x=>x.options),[{clearData:false},{clearData:false},{clearData:true}]);
});

test('Invalid clearData and unavailable desktop cleanup reject before any metadata or task mutation',async t=>{
  const calls=[];const f=await fixture(t,{prepareAccountRemoval:async()=>{calls.push(true);return{cleared:true};}});const account=await f.account('synthetic query validation');await f.task(account);const before=await f.bytes();
  for(const query of ['yes','1','','TRUE','null']){assert.equal((await f.call('DELETE',`/api/accounts/${account.id}?clearData=${query}`)).status,400);assert.equal(await f.bytes(),before);}assert.deepEqual(calls,[]);
  const web=await fixture(t);const webAccount=await web.account('synthetic no desktop');const webBefore=await web.bytes();assert.equal((await web.call('DELETE',`/api/accounts/${webAccount.id}?clearData=true`)).status,409);assert.equal(await web.bytes(),webBefore);
});

test('Batch removal validates the entire selection before cleanup; empty, duplicate, malformed and missing IDs cause no writes',async t=>{
  const calls=[];const f=await fixture(t,{prepareAccountRemoval:async(account)=>{calls.push(account.id);return{cleared:true};}});const account=await f.account('synthetic selection');await f.task(account);const before=await f.bytes();
  const invalid=[{ids:[]},{ids:[account.id,account.id]},{ids:[null]},{ids:'not-an-array'},{ids:Array.from({length:2001},(_,i)=>`synthetic-${i}`)},{ids:[account.id,'missing-synthetic-id']}];
  for(const input of invalid){const response=await f.call('POST','/api/accounts/delete-batch',input);assert.equal(response.status,input.ids?.includes?.('missing-synthetic-id')?404:400);assert.equal(await f.bytes(),before);assert.deepEqual(calls,[]);}
});

test('Batch removal clears only successful accounts and retains failed/active account task references',async t=>{
  const calls=[];const f=await fixture(t,{prepareAccountRemoval:async(account,options)=>{calls.push({id:account.id,options});if(account.name==='returned-failure')return{cleared:false,error:'controlled failed clear',pendingCleanup:true};if(account.name==='thrown-failure')throw Object.assign(new Error('controlled failure'),{pendingCleanup:true});return{cleared:true};}});
  const owners=[];for(const name of ['success','returned-failure','thrown-failure','running-fixture','queued-fixture','unselected'])owners.push(await f.account(name));
  const tasks=[];for(const owner of owners)tasks.push(await f.task(owner));
  // Isolated task-state fixtures exercise deletion guards; no actual model task starts.
  await f.app.store.update(state=>{state.tasks.find(x=>x.id===tasks[3].id).status='running';state.tasks.find(x=>x.id===tasks[4].id).status='queued';});
  const response=await f.call('POST','/api/accounts/delete-batch',{ids:owners.slice(0,5).map(x=>x.id)});assert.equal(response.status,200);assert.equal(response.data.removedCount,1);assert.equal(response.data.failedCount,4);assert.deepEqual(response.data.removedIds,[owners[0].id]);assert.deepEqual(response.data.failedIds,owners.slice(1,5).map(x=>x.id));assert.equal(response.data.restartRequired,true);assert.ok(response.data.warning);
  assert.deepEqual(calls.map(x=>x.id),owners.slice(0,3).map(x=>x.id));assert.ok(calls.every(x=>x.options.clearData===true));
  const state=await f.state();assert.deepEqual(state.accounts.map(x=>x.id),owners.slice(1).map(x=>x.id));assert.equal(state.tasks.find(x=>x.id===tasks[0].id).accountId,'');for(let i=1;i<tasks.length;i++)assert.equal(state.tasks.find(x=>x.id===tasks[i].id).accountId,owners[i].id);
});
