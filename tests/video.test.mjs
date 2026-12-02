import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createWorkbenchServer} from '../server/index.mjs';

async function fixture(t){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-video-test-'));const requests=[];const jobs=new Map();let count=0;
  const fake=http.createServer(async(req,res)=>{const chunks=[];for await(const c of req)chunks.push(c);const raw=Buffer.concat(chunks).toString('utf8');requests.push({method:req.method,url:req.url,raw,headers:req.headers});res.setHeader('Content-Type','application/json');
    if(req.method==='POST'&&req.url==='/v1/videos'){const job={id:`video-${++count}`,status:'queued',progress:0,gets:0};if(raw.includes('lose-id'))return res.end('{}');if(raw.includes('unknown-status'))job.status='unrecognized';if(raw.includes('content'))job.output='content';if(raw.includes('remote-fail'))job.fail=true;jobs.set(job.id,job);return res.end(JSON.stringify(job));}
    const match=req.url.match(/^\/v1\/videos\/([^/]+)(\/content)?$/);if(!match){res.writeHead(404);return res.end('{}');}const job=jobs.get(match[1]);if(!job){res.writeHead(404);return res.end('{}');}
    if(match[2]){res.setHeader('Content-Type','video/mp4');return res.end(Buffer.from('isolated-fake-video-bytes'));}
    job.gets++;if(job.complete){job.status='completed';job.progress=100;if(job.output!=='content')job.video_url='https://example.com/isolated-video.mp4';}else if(job.fail){job.status='failed';job.error={message:'独立假服务失败'};}else{job.status='in_progress';job.progress=25;}
    res.end(JSON.stringify(job));
  });await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));
  let app=await createWorkbenchServer({dataDir,port:0,videoPollIntervalMs:20});
  t.after(async()=>{await app.close();fake.closeAllConnections();await new Promise(resolve=>fake.close(resolve));await rm(dataDir,{recursive:true,force:true});});
  const call=async(method,suffix,data)=>{const r=await fetch(app.url+suffix,{method,headers:data===undefined?{}:{'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});const body=await r.text();let json;try{json=JSON.parse(body);}catch{json=body;}return{status:r.status,data:json};};
  const provider=(await call('POST','/api/providers',{name:'本地假视频服务',baseUrl:`http://127.0.0.1:${fake.address().port}/v1`,model:'contract-video',kind:'video',apiKey:'local-video-key',videoSeconds:8,videoSize:'720x1280'})).data;
  const state=async()=>(await call('GET','/api/state')).data;
  const wait=async(id,predicate)=>{const end=Date.now()+5000;while(Date.now()<end){const task=(await state()).tasks.find(x=>x.id===id);if(predicate(task))return task;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('视频状态等待超时');};
  const create=async(prompt='video')=>(await call('POST','/api/tasks',{prompt,kind:'video',mode:'api',providerId:provider.id})).data;
  return{call,state,wait,create,jobs,requests,provider,async restart(){await app.close();app=await createWorkbenchServer({dataDir,port:0,videoPollIntervalMs:20});}};
}

test('Video local contract: multipart create, persisted ID, binary content and no duplicate submission',async t=>{
  const f=await fixture(t);const task=await f.create('content');assert.equal(task.videoSeconds,8);assert.equal(task.videoSize,'720x1280');assert.equal(f.requests.length,0);
  assert.equal((await f.call('POST',`/api/tasks/${task.id}/run`,{})).status,200);
  const running=await f.wait(task.id,x=>Boolean(x.remoteId));assert.equal(running.remoteStatus,'queued');
  const post=f.requests.find(x=>x.method==='POST');assert.match(post.headers['content-type'],/^multipart\/form-data; boundary=/);assert.match(post.raw,/name="seconds"\r\n\r\n8/);assert.match(post.raw,/name="size"\r\n\r\n720x1280/);assert.equal(post.headers.authorization,'Bearer local-video-key');
  f.jobs.get(running.remoteId).complete=true;
  const finished=await f.wait(task.id,x=>x.status==='completed');assert.match(finished.result,/^\/media\//);assert.equal(finished.remoteStatus,'completed');
  assert.equal((await f.call('GET',finished.result)).data,'isolated-fake-video-bytes');assert.equal((await f.state()).assets.find(x=>x.url===finished.result).type,'video');
  assert.equal(f.requests.filter(x=>x.method==='POST').length,1);assert.equal((await f.call('POST',`/api/tasks/${task.id}/resume`,{})).status,409);
});

test('Video local contract: cancel stops polling; resume and restart only query known ID; backup retains ID',async t=>{
  const f=await fixture(t);const task=await f.create();await f.call('POST',`/api/tasks/${task.id}/run`,{});const running=await f.wait(task.id,x=>Boolean(x.remoteId));
  await f.call('POST',`/api/tasks/${task.id}/cancel`,{});await f.wait(task.id,x=>x.status==='cancelled');await new Promise(resolve=>setTimeout(resolve,40));
  const requests=f.requests.length;await new Promise(resolve=>setTimeout(resolve,60));assert.equal(f.requests.length,requests);assert.equal(f.requests.filter(x=>x.method==='DELETE').length,0);
  assert.equal((await f.call('POST',`/api/tasks/${task.id}/retry`,{})).status,409);assert.equal((await f.call('POST',`/api/tasks/${task.id}/run`,{})).status,409);
  assert.equal((await f.call('POST',`/api/tasks/${task.id}/resume`,{})).status,200);await f.wait(task.id,x=>x.status==='running');await f.restart();
  const recovered=await f.wait(task.id,x=>x.status==='failed');assert.equal(recovered.remoteId,running.remoteId);const before=f.requests.length;await new Promise(resolve=>setTimeout(resolve,60));assert.equal(f.requests.length,before);
  f.jobs.get(running.remoteId).complete=true;await f.call('POST',`/api/tasks/${task.id}/resume`,{});const result=await f.wait(task.id,x=>x.status==='completed');assert.equal(result.result,'https://example.com/isolated-video.mp4');assert.equal(result.attempts,1);assert.equal(f.requests.filter(x=>x.method==='POST').length,1);
  await f.call('DELETE',`/api/providers/${f.provider.id}`);const exported=(await f.call('GET','/api/export')).data;assert.equal(exported.tasks[0].remoteId,running.remoteId);assert.equal((await f.call('POST','/api/import',{data:exported})).status,200);const imported=(await f.state()).tasks.find(x=>x.id!==task.id);assert.equal(imported.remoteId,running.remoteId);assert.equal(imported.remoteStatus,'completed');assert.equal(imported.providerId,'');assert.equal((await f.call('POST',`/api/tasks/${imported.id}/run`,{})).status,409);assert.equal(f.requests.filter(x=>x.method==='POST').length,1);
});

test('Video local contract: unknown submission cannot retry; remote failure keeps ID for checking',async t=>{
  const f=await fixture(t);const unknown=await f.create('lose-id');await f.call('POST',`/api/tasks/${unknown.id}/run`,{});const failed=await f.wait(unknown.id,x=>x.status==='failed');assert.equal(failed.remoteSubmissionStarted,true);assert.equal((await f.call('POST',`/api/tasks/${unknown.id}/retry`,{})).status,409);assert.equal((await f.call('POST',`/api/tasks/${unknown.id}/resume`,{})).status,409);
  const remote=await f.create('remote-fail');await f.call('POST',`/api/tasks/${remote.id}/run`,{});const error=await f.wait(remote.id,x=>x.status==='failed');assert.ok(error.remoteId);assert.equal(error.remoteStatus,'failed');assert.match(error.error,/独立假服务失败/);
  const unexpected=await f.create('unknown-status');await f.call('POST',`/api/tasks/${unexpected.id}/run`,{});const stopped=await f.wait(unexpected.id,x=>x.status==='failed');assert.ok(stopped.remoteId);assert.equal(stopped.remoteStatus,'unrecognized');
  assert.equal(f.requests.filter(x=>x.method==='POST').length,3);
});
