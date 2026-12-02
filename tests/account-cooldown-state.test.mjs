import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createWorkbenchServer} from '../server/index.mjs';

test('native quota markers persist, survive ordinary edits/restart, and cannot be replaced by renderer account requests',async t=>{
 const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-account-cooldown-')));let nativeUpdate,web;
 const desktop={configureAccountStateUpdates:handler=>{nativeUpdate=handler;}};
 const call=async(route,method='GET',body)=>{const r=await fetch(web.url+'/api'+route,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});assert.equal(r.ok,true);return r.json();};
 t.after(async()=>{await web?.close();assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-account-cooldown-/);await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
 web=await createWorkbenchServer({dataDir:directory,port:0,desktop});
 const account=await call('/accounts','POST',{platform:'dola',name:'Synthetic quota account',cooldownMarker:{until:1,reason:'injected'}});assert.equal(account.cooldownMarker,undefined);
 const until=Date.now()+3600000,marker={accountId:account.id,until,reason:'QUOTA_EXHAUSTED',label:'额度用尽'};
 await nativeUpdate({...marker,label:'untrusted label is not stored'});assert.deepEqual((await call('/state')).accounts[0].cooldownMarker,marker);
 const edited=await call('/accounts/'+account.id,'PATCH',{name:'Edited quota account',cooldownMarker:null});assert.deepEqual(edited.cooldownMarker,marker);
 await call('/accounts/'+account.id+'/automation','POST',{enabled:true});assert.deepEqual((await call('/state')).accounts[0].cooldownMarker,marker);
 const filename=path.join(directory,'workbench.json'),before=await readFile(filename,'utf8');
 for(const invalid of [{...marker,reason:'PAGE_ERROR'},{...marker,until:Infinity},{...marker,until:Date.now()+49*3600000}])await assert.rejects(nativeUpdate(invalid));
 assert.deepEqual(await nativeUpdate({...marker,until:Date.now()-1}),{saved:false,expired:true});assert.equal(await readFile(filename,'utf8'),before);
 await web.close();web=await createWorkbenchServer({dataDir:directory,port:0,desktop});assert.deepEqual((await call('/state')).accounts[0].cooldownMarker,marker);
});
