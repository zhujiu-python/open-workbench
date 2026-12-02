import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWorkbenchServer } from '../server/index.mjs';

async function fixture(t, options={}) {
  const directory=await mkdtemp(path.join(os.tmpdir(),'open-workbench-test-'));
  const app=await createWorkbenchServer({dataDir:directory,port:0,...options});
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  const call=async(method,pathname,data,extra={})=>{const response=await fetch(app.url+pathname,{method,headers:{...(data!==undefined?{'content-type':'application/json'}:{}),...extra},...(data!==undefined?{body:JSON.stringify(data)}:{})});const content=await response.text();let result;try{result=JSON.parse(content);}catch{result=content;}return{status:response.status,data:result,headers:response.headers};};
  return{app,directory,call};
}
async function waitFor(get,predicate) {const deadline=Date.now()+5000;while(Date.now()<deadline){const value=await get();if(predicate(value))return value;await new Promise(resolve=>setTimeout(resolve,15));}throw new Error('状态等待超时');}

test('HTTP: project, canvas, reorder, manual workflow, exports and restart persistence',async t=>{
  const {app,directory,call}=await fixture(t);
  assert.equal((await call('GET','/api/health')).data.ok,true);
  const project=(await call('POST','/api/projects',{name:'测试项目',description:'本地隔离数据'})).data;
  const first=(await call('POST',`/api/projects/${project.id}/shots`,{title:'车站',prompt:'暮色车站',kind:'image',duration:8})).data;
  const second=(await call('POST',`/api/projects/${project.id}/shots`,{title:'重逢',prompt:'两人相遇',kind:'text',duration:5})).data;
  const updated=await call('PATCH',`/api/projects/${project.id}`,{shots:[second.id,first.id],canvas:{positions:{[first.id]:{x:100,y:150},[second.id]:{x:500,y:150}},edges:[{from:first.id,to:second.id}],viewport:{x:0,y:10,zoom:1.2}}});
  assert.equal(updated.status,200);assert.deepEqual(updated.data.shots.map(s=>s.id),[second.id,first.id]);
  const tasks=await call('POST','/api/tasks/batch',{projectId:project.id,mode:'manual'});assert.equal(tasks.status,201);assert.equal(tasks.data.tasks.length,2);
  const task=tasks.data.tasks[0];assert.equal(task.status,'pending');
  assert.equal((await call('POST',`/api/tasks/${task.id}/complete`,{result:'提前登记'})).status,409);
  assert.equal((await call('POST',`/api/tasks/${task.id}/run`,{})).data.status,'awaiting');
  assert.equal((await call('POST',`/api/tasks/${task.id}/complete`,{result:'本地测试结果'})).data.status,'completed');
  let state=(await call('GET','/api/state')).data;
  assert.equal(state.projects[0].shots[0].result,'本地测试结果');assert.equal(state.assets[0].text,'本地测试结果');
  const srt=await call('GET',`/api/projects/${project.id}/export?format=srt`);assert.match(srt.data,/00:00:00,000 --> 00:00:05,000\n重逢/);assert.match(srt.data,/00:00:05,000 --> 00:00:13,000\n车站/);
  const md=await call('GET',`/api/projects/${project.id}/export?format=markdown`);assert.match(md.data,/# 测试项目/);
  await app.close();
  const reopened=await createWorkbenchServer({dataDir:directory,port:0});t.after(()=>reopened.close());
  state=await(await fetch(reopened.url+'/api/state')).json();assert.equal(state.projects[0].canvas.positions[first.id].x,100);assert.equal(state.tasks[0].status,'completed');
});

test('HTTP: validation, local boundary and desktop hook',async t=>{
  const opened=[];const {call,app}=await fixture(t,{desktop:{openAccount:async a=>{opened.push(a);return{opened:true};},status:()=>({available:true}),revealData:()=>({ok:true})}});
  assert.equal((await call('POST','/api/projects',{name:''})).status,400);
  assert.equal((await call('POST','/api/accounts',{name:'恶意地址',platform:'custom',url:'javascript:alert(1)'})).status,400);
  assert.equal((await call('POST','/api/accounts',{name:'坏代理',proxy:'http://user:pass@localhost:8080'})).status,400);
  assert.equal((await call('POST','/api/projects',{name:'跨站'},{Origin:'https://example.com'})).status,403);
  assert.equal((await call('GET','/api/state',undefined,{Origin:'null'})).status,403);
  const foreignHost=await new Promise((resolve,reject)=>{http.get(app.url+'/api/state',{headers:{Host:'evil.example'}},response=>{response.resume();response.on('end',()=>resolve(response.statusCode));}).on('error',reject);});
  assert.equal(foreignHost,403);
  const account=(await call('POST','/api/accounts',{name:'独立会话',platform:'doubao'})).data;
  assert.equal(account.group,'');assert.equal((await call('PATCH',`/api/accounts/${account.id}`,{group:'创作一组'})).data.group,'创作一组');assert.equal((await call('PATCH',`/api/accounts/${account.id}`,{group:'超'.repeat(81)})).status,400);
  assert.equal((await call('POST',`/api/accounts/${account.id}/open`,{})).data.opened,true);assert.equal(opened[0].id,account.id);
  assert.equal((await call('GET','/api/desktop/status')).data.available,true);
  assert.equal((await call('POST','/api/desktop/reveal-data',{})).data.ok,true);
});

test('HTTP: backup attachment roundtrip, conflict remapping and redacted keys',async t=>{
  const {directory,call}=await fixture(t);
  const project=(await call('POST','/api/projects',{name:'备份工程'})).data;
  const provider=(await call('POST','/api/providers',{name:'测试服务',baseUrl:'http://127.0.0.1:9/v1',model:'test',kind:'text',apiKey:'local-fixture-secret'})).data;
  assert.equal(provider.apiKey,'');assert.equal(provider.hasKey,true);
  const shot=(await call('POST',`/api/projects/${project.id}/shots`,{title:'备份镜头',prompt:'测试'})).data;
  await call('PATCH',`/api/projects/${project.id}`,{canvas:{positions:{[shot.id]:{x:1,y:2}},edges:[],viewport:{x:0,y:0,zoom:1}}});
  const upload=await call('POST','/api/assets/upload',{name:'fixture.txt',mime:'text/plain',base64:Buffer.from('原始测试附件').toString('base64'),projectId:project.id});assert.equal(upload.status,201);assert.equal(upload.data.storageFilename,undefined);
  assert.equal((await call('GET',upload.data.url)).data,'原始测试附件');
  assert.equal((await call('POST','/api/assets/upload',{name:'bad',mime:'text/plain',base64:'????'})).status,400);
  const exported=await call('GET','/api/export');assert.ok(!JSON.stringify(exported.data).includes('local-fixture-secret'));assert.ok(exported.data.assets[0].file.base64);
  const imported=await call('POST','/api/import',{data:exported.data});assert.equal(imported.status,200);assert.equal(imported.data.imported.projects,1);
  const state=(await call('GET','/api/state')).data;assert.equal(state.projects.length,2);assert.notEqual(state.projects[0].id,state.projects[1].id);assert.notEqual(state.projects[0].shots[0].id,state.projects[1].shots[0].id);assert.ok(state.projects[1].canvas.positions[state.projects[1].shots[0].id]);
  assert.equal((await call('GET',state.assets[1].url)).data,'原始测试附件');
  const disk=JSON.parse(await readFile(path.join(directory,'workbench.json'),'utf8'));assert.equal(disk.providers[0].apiKey,'local-fixture-secret');assert.equal(disk.providers[1].apiKey,'');
  const before=state.projects.length;const invalid=structuredClone(exported.data);invalid.projects[0].name='';assert.equal((await call('POST','/api/import',{data:invalid})).status,400);assert.equal((await call('GET','/api/state')).data.projects.length,before);
  const orphan=(await call('POST','/api/tasks',{prompt:'关联服务可删除',kind:'text',mode:'api',providerId:provider.id})).data;
  await call('DELETE',`/api/providers/${provider.id}`);
  const withOrphan=(await call('GET','/api/export')).data;
  assert.equal(withOrphan.tasks.find(t=>t.id===orphan.id).status,'failed');
  assert.equal((await call('POST','/api/import',{data:withOrphan})).status,200);
});

test('Local fake OpenAI contract: explicit start, text/image responses, failure and cancellation',async t=>{
  const requests=[];let pending;
  const fake=http.createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);const data=JSON.parse(Buffer.concat(chunks));requests.push({url:req.url,data,authorization:req.headers.authorization});if(data.model==='slow'){pending=res;return;}if(data.model==='error'){res.writeHead(429);return res.end('rate limited');}res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url.endsWith('images/generations')?{data:[{url:'https://example.com/local-test.png'}]}:{choices:[{message:{content:'假服务契约结果'}}]}));});
  await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));t.after(()=>{pending?.end('{}');fake.closeAllConnections();return new Promise(resolve=>fake.close(resolve));});
  const {call}=await fixture(t);const baseUrl=`http://127.0.0.1:${fake.address().port}/v1`;
  const providers=[];for(const [model,kind]of[['text','text'],['image','image'],['error','text'],['slow','text']])providers.push((await call('POST','/api/providers',{name:model,model,kind,baseUrl,apiKey:'fake-secret'})).data);
  const create=async provider=>(await call('POST','/api/tasks',{prompt:'隔离契约测试',kind:provider.kind,mode:'api',providerId:provider.id})).data;
  const task=await create(providers[0]);assert.equal(requests.length,0);
  await call('POST',`/api/tasks/${task.id}/run`,{});
  let state=await waitFor(async()=>(await call('GET','/api/state')).data,s=>s.tasks.find(t=>t.id===task.id).status==='completed');assert.equal(state.tasks[0].result,'假服务契约结果');assert.equal(requests[0].url,'/v1/chat/completions');assert.equal(requests[0].authorization,'Bearer fake-secret');
  const image=await create(providers[1]);await call('POST',`/api/tasks/${image.id}/run`,{});state=await waitFor(async()=>(await call('GET','/api/state')).data,s=>s.tasks.find(t=>t.id===image.id).status==='completed');assert.equal(state.assets.find(a=>a.url==='https://example.com/local-test.png').type,'image');
  const bad=await create(providers[2]);await call('POST',`/api/tasks/${bad.id}/run`,{});state=await waitFor(async()=>(await call('GET','/api/state')).data,s=>s.tasks.find(t=>t.id===bad.id).status==='failed');assert.match(state.tasks.find(t=>t.id===bad.id).error,/429/);
  const requestCount=requests.length;
  const retried=await call('POST',`/api/tasks/${bad.id}/retry`,{});assert.equal(retried.status,200);assert.equal(retried.data.status,'pending');assert.equal(retried.data.attempts,1);assert.equal(retried.data.error,'');
  await new Promise(resolve=>setTimeout(resolve,50));assert.equal(requests.length,requestCount);assert.equal((await call('GET','/api/state')).data.tasks.find(t=>t.id===bad.id).status,'pending');
  await call('POST',`/api/tasks/${bad.id}/run`,{});state=await waitFor(async()=>(await call('GET','/api/state')).data,s=>s.tasks.find(t=>t.id===bad.id).status==='failed');assert.equal(requests.length,requestCount+1);assert.equal(state.tasks.find(t=>t.id===bad.id).attempts,2);
  const slow=await create(providers[3]);await call('POST',`/api/tasks/${slow.id}/run`,{});await waitFor(()=>Promise.resolve(requests),r=>r.some(x=>x.data.model==='slow'));assert.equal((await call('DELETE',`/api/tasks/${slow.id}`)).status,409);await call('POST',`/api/tasks/${slow.id}/cancel`,{});pending.end(JSON.stringify({choices:[{message:{content:'迟到结果'}}]}));await new Promise(resolve=>setTimeout(resolve,30));state=(await call('GET','/api/state')).data;assert.equal(state.tasks.find(t=>t.id===slow.id).status,'cancelled');assert.ok(!state.assets.some(a=>a.text==='迟到结果'));
});

test('Restart turns interrupted tasks into failed without automatic requests',async t=>{
  const {app,directory}=await fixture(t);await app.store.update(state=>{state.tasks.push({id:'interrupted',status:'running',mode:'api',prompt:'test'});});await app.close();const reopened=await createWorkbenchServer({dataDir:directory,port:0});t.after(()=>reopened.close());assert.equal(reopened.store.state.tasks[0].status,'failed');assert.match(reopened.store.state.tasks[0].error,/中断/);
});

test('Canvas rejects duplicate/cyclic edges atomically and new shots retain registered results',async t=>{
  const {call,directory}=await fixture(t);
  const project=(await call('POST','/api/projects',{name:'画布关系'})).data;
  const shots=[];
  for(const title of ['a','b','c'])shots.push((await call('POST',`/api/projects/${project.id}/shots`,{title,prompt:title,result:title==='a'?'已有结果':''})).data);
  assert.equal(shots[0].result,'已有结果');assert.equal(shots[0].status,'completed');assert.equal(shots[1].status,'draft');
  const graph={positions:{},edges:[{from:shots[0].id,to:shots[1].id},{from:shots[1].id,to:shots[2].id}],viewport:{x:0,y:0,zoom:1}};
  assert.equal((await call('PATCH',`/api/projects/${project.id}`,{canvas:graph})).status,200);
  const prior=await readFile(path.join(directory,'workbench.json'),'utf8');
  for(const edges of [[...graph.edges,graph.edges[0]],[...graph.edges,{from:shots[2].id,to:shots[0].id}]]){
    const rejected=await call('PATCH',`/api/projects/${project.id}`,{canvas:{...graph,edges}});
    assert.equal(rejected.status,400);assert.match(rejected.data.error,/重复|有向环/);
    assert.equal(await readFile(path.join(directory,'workbench.json'),'utf8'),prior);
  }
  assert.equal((await call('POST',`/api/projects/${project.id}/shots`,{title:'无效结果',result:7})).status,400);
  assert.equal((await call('GET','/api/state')).data.projects[0].shots.length,3);
});

test('Deleting optional account keeps API task usable; referenced local media cannot be deleted',async t=>{
  const {call}=await fixture(t);
  const account=(await call('POST','/api/accounts',{name:'可选会话'})).data;
  const provider=(await call('POST','/api/providers',{name:'本地契约配置',baseUrl:'http://127.0.0.1:9/v1',model:'test',kind:'text'})).data;
  const apiTask=(await call('POST','/api/tasks',{prompt:'仅保存，不调用',kind:'text',mode:'api',providerId:provider.id,accountId:account.id})).data;
  assert.equal((await call('DELETE',`/api/accounts/${account.id}`)).status,200);
  const pending=(await call('GET','/api/state')).data.tasks.find(t=>t.id===apiTask.id);assert.equal(pending.status,'pending');assert.equal(pending.accountId,'');assert.equal(pending.providerId,provider.id);
  const upload=(await call('POST','/api/assets/upload',{name:'result.txt',mime:'text/plain',base64:Buffer.from('保留结果').toString('base64')})).data;
  const project=(await call('POST','/api/projects',{name:'素材引用'})).data;
  const shot=(await call('POST',`/api/projects/${project.id}/shots`,{title:'结果镜头',prompt:'保留',result:upload.url})).data;
  const task=(await call('POST','/api/tasks',{projectId:project.id,shotId:shot.id,mode:'manual'})).data;
  await call('POST',`/api/tasks/${task.id}/run`,{});await call('POST',`/api/tasks/${task.id}/complete`,{result:upload.url});
  assert.equal((await call('DELETE',`/api/assets/${upload.id}`)).status,409);
  assert.equal((await call('GET',upload.url)).data,'保留结果');
  await call('PATCH',`/api/projects/${project.id}/shots/${shot.id}`,{result:''});
  assert.equal((await call('DELETE',`/api/assets/${upload.id}`)).status,409);
  await call('DELETE',`/api/tasks/${task.id}`);
  const alias=(await call('POST','/api/assets',{name:'共享素材引用',type:'file',url:upload.url})).data;
  assert.equal((await call('DELETE',`/api/assets/${upload.id}`)).status,409);
  await call('DELETE',`/api/assets/${alias.id}`);
  assert.equal((await call('DELETE',`/api/assets/${upload.id}`)).status,200);assert.equal((await call('GET',upload.url)).status,404);
});

test('CLI honors OWB_DATA_DIR priority and WORKBENCH_DATA_DIR fallback',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'owb-cli-test-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const preferNew of [true,false]){
    const preferred=path.join(directory,preferNew?'preferred':'unused');const legacy=path.join(directory,preferNew?'legacy-ignored':'legacy-fallback');
    const child=spawn(process.execPath,[fileURLToPath(new URL('../server/index.mjs',import.meta.url))],{env:{...process.env,PORT:'0',OWB_DATA_DIR:preferNew?preferred:'',WORKBENCH_DATA_DIR:legacy},windowsHide:true,stdio:['ignore','pipe','pipe']});
    const exited=new Promise(resolve=>child.once('exit',resolve));t.after(()=>{if(child.exitCode===null)child.kill();});
    try{
      const url=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(new Error('CLI启动超时')),5000);child.on('error',error=>{clearTimeout(timer);reject(error);});child.stdout.on('data',chunk=>{output+=chunk;const match=output.match(/Open Workbench: (http:\/\/127\.0\.0\.1:\d+)/);if(match){clearTimeout(timer);resolve(match[1]);}});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`CLI提前退出 ${code}`));});});
      assert.equal((await(await fetch(url+'/api/health')).json()).ok,true);
      assert.equal(JSON.parse(await readFile(path.join(preferNew?preferred:legacy,'workbench.json'),'utf8')).version,1);
      await assert.rejects(readFile(path.join(preferNew?legacy:preferred,'workbench.json'),'utf8'),{code:'ENOENT'});
    }finally{child.kill();await exited;}
  }
});
