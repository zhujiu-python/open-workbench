import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createCanvasVideoRuntime,createDoubaoCanvasDriver,CANVAS_VIDEO_FACTS} from '../electron/canvas-video-runtime.mjs';

const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{resolve,promise};};
const request=(extra={})=>({canvasId:'board',nodeId:'video-node',requestId:'request-1',platform:'doubao',model:'seedance2.5',duration:5,ratio:'16:9',generationMode:'canvas',prompt:'Synthetic local scene',...extra});
const coordinate=job=>({canvasId:job.canvasId,nodeId:job.nodeId,requestId:job.requestId,taskId:job.id});
async function fixture(t,extra={}){const dataDir=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-video-runtime-test-')));t.after(()=>rm(dataDir,{recursive:true,force:true}));const counts={prepare:0,preflight:0,submit:0,read:0,save:0,opened:0,guard:0,guardActive:0,release:0};const accounts=[{id:'blocked',platform:'doubao',name:'Disabled',automationEnabled:false},{id:'wrong',platform:'dola',name:'Other platform'},{id:'a',platform:'doubao',name:'Synthetic A',automationEnabled:true}];const wc={getURL:()=> 'https://www.doubao.com/chat/synthetic',isDestroyed:()=>false,executeJavaScript:async()=>{},session:{getStoragePath:()=>path.join(dataDir,'Partitions','owb-account-a')}};
 const driver={supports:()=>true,context:()=>({synthetic:true}),prepare:async p=>{counts.prepare++;assert.equal(counts.guardActive,1);return{key:'synthetic-owner',href:p.webContents.getURL()};},preflight:async()=>{counts.preflight++;return{ready:true};},submit:async p=>{counts.submit++;const stored=JSON.parse(await readFile(path.join(dataDir,'canvas-video-tasks.json'),'utf8')).jobs.find(j=>j.id===p.taskId);assert.equal(stored.status,'running');assert.ok(stored.submittedAt);assert.equal(stored.owner.key,'synthetic-owner');},read:async p=>{counts.read++;return{ownerKey:p.owner.key,state:'succeeded',videoUrl:'https://video.invalid/synthetic.mp4'};},...extra.driver};
 const parameters={dataDir,getAccounts:()=>accounts,acquireOwnedAccountView:async()=>{counts.opened++;return{webContents:wc,release:()=>{counts.release++;}};},withAccountGuard:async(a,fn)=>{counts.guard++;counts.guardActive++;try{return await fn();}finally{counts.guardActive--; }},saveResult:async()=>{counts.save++;return{url:'file:///synthetic/owned.mp4',preview:'/media/local-preview',resourceId:'own-video'};},driver,pollIntervalMs:10,timeoutMs:150,commandTimeoutMs:100,...extra};parameters.driver=driver;const runtime=await createCanvasVideoRuntime(parameters);t.after(()=>runtime.close());return{dataDir,counts,accounts,wc,driver,parameters,runtime};}
async function until(runtime,job,status){for(let n=0;n<100;n++){const value=await runtime.status(coordinate(job));if(value.status===status)return value;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('Expected task state '+status);}

test('Video preparation failure reports bounded local causes before any send',async t=>{
 const privateDiagnostic='untrusted DOM <textarea>synthetic-secret</textarea> https://private.invalid/?session=synthetic';
 const cases=[
  ['CHAT_VIDEO_BLOCKED','指定模型选项无法唯一识别，尚未提交生成。','指定模型选项无法唯一识别，尚未提交生成。'],
  ['CHAT_VIDEO_BLOCKED','没有找到可读秒数的时长区域。','没有找到可读秒数的时长区域。'],
  ['CHAT_VIDEO_BLOCKED','页面需要用户自行登录。','页面需要用户自行登录。'],
  ['VIDEO_PARAMETERS',privateDiagnostic,'网页模型、时长、比例或提示词未能回读确认，尚未提交生成。'],
  ['VIDEO_INPUT_BUSY',privateDiagnostic,'账号网页已有输入或调试操作，请结束后再试；尚未提交生成。'],
  ['VIDEO_INPUT_UNAVAILABLE',privateDiagnostic,'账号网页输入不可用，请重新打开账号页面；尚未提交生成。'],
  ['VIDEO_INPUT_TIMEOUT',privateDiagnostic,'网页输入操作等待超时，尚未提交生成。'],
  ['VIDEO_INPUT_ABORTED',privateDiagnostic,'网页输入已取消或超过期限，尚未提交生成。'],
  ['VIDEO_INPUT_DETACHED',privateDiagnostic,'网页输入连接已断开，尚未提交生成。'],
  ['VIDEO_COMMAND_TIMEOUT',privateDiagnostic,'网页准备或参数核对等待超时，尚未提交生成。']
 ];
 for(const [code,message,expected]of cases)await t.test(code+': '+expected,async t=>{
  const f=await fixture(t,{driver:{prepare:async()=>{f.counts.prepare++;throw Object.assign(new Error(message),{code});}}});
  const job=await f.runtime.submit(request()),failed=await until(f.runtime,job,'failed');
  assert.equal(failed.message,expected);assert.equal(failed.alreadySubmitted,false);assert.equal(failed.preparationUncertain,false);assert.deepEqual(failed.results,[]);
  assert.equal(f.counts.prepare,1);assert.equal(f.counts.preflight,0);assert.equal(f.counts.submit,0);assert.equal(f.counts.read,0);assert.equal(f.counts.save,0);
  const raw=await readFile(path.join(f.dataDir,'canvas-video-tasks.json'),'utf8');assert.ok(!raw.includes('synthetic-secret'));assert.ok(!raw.includes('private.invalid'));
  const stored=JSON.parse(raw).jobs[0];assert.equal(stored.status,'failed');assert.equal(stored.submittedAt,undefined);assert.equal(stored.owner,undefined);assert.equal(stored.message,expected);
  assert.equal((await f.runtime.submit(request())).id,job.id);assert.equal(f.counts.prepare,1);
 });
});

test('Video preparation failure never publishes raw upstream errors or unrecognized chat messages',async t=>{
 const generic='网页准备或参数核对未通过，尚未提交生成。',chatGeneric='网页控件未确认，尚未提交生成。';
 const cases=[
  [undefined,'untrusted synthetic-secret https://private.invalid/?cookie=synthetic',generic],
  ['UPSTREAM_FAILURE','指定模型选项无法唯一识别，尚未提交生成。',generic],
  ['__proto__','untrusted synthetic-secret',generic],
  ['CHAT_VIDEO_BLOCKED','untrusted DOMException synthetic-secret',chatGeneric],
  ['CHAT_VIDEO_BLOCKED','指定模型选项无法唯一识别，尚未提交生成。\nsynthetic-secret',chatGeneric],
  ['CHAT_VIDEO_BLOCKED','synthetic-secret无法唯一识别，尚未提交生成。',chatGeneric]
 ];
 for(const [code,message,expected]of cases)await t.test(String(code)+': '+message.slice(0,35),async t=>{
  const f=await fixture(t,{driver:{prepare:async()=>{throw Object.assign(new Error(message),{code});}}}),job=await f.runtime.submit(request());
  const failed=await until(f.runtime,job,'failed');assert.equal(failed.message,expected);assert.equal(failed.alreadySubmitted,false);assert.equal(f.counts.submit,0);assert.equal(f.counts.read,0);
  const raw=await readFile(path.join(f.dataDir,'canvas-video-tasks.json'),'utf8');assert.ok(!raw.includes('synthetic-secret'));assert.ok(!raw.includes('private.invalid'));
 });
});

test('Known preparation messages never override an unconfirmed creation or durable submission',async t=>{
 const message='指定模型选项无法唯一识别，尚未提交生成。';
 await t.test('unconfirmed creation remains unknown',async t=>{
  const f=await fixture(t,{driver:{prepare:async p=>{await p.markPreparation('create-canvas');throw Object.assign(new Error(message),{code:'CHAT_VIDEO_BLOCKED'});}}}),job=await f.runtime.submit(request());
  const result=await until(f.runtime,job,'unknown');assert.equal(result.preparationUncertain,true);assert.equal(result.alreadySubmitted,false);assert.match(result.message,/不会自动新建画布或发送/);assert.notEqual(result.message,message);assert.equal(f.counts.submit,0);
 });
 await t.test('durable submission remains unknown',async t=>{
  const f=await fixture(t,{driver:{submit:async()=>{f.counts.submit++;throw Object.assign(new Error(message),{code:'CHAT_VIDEO_BLOCKED'});},read:async p=>({ownerKey:p.owner.key,state:'waiting'})}}),job=await f.runtime.submit(request());
  const result=await until(f.runtime,job,'unknown');assert.equal(result.alreadySubmitted,true);assert.equal(result.preparationUncertain,false);assert.match(result.message,/网页提交结果尚未确认/);assert.notEqual(result.message,message);assert.equal(f.counts.submit,1);await f.runtime.cancel(coordinate(job));
 });
});

test('Video result processing preserves its local failure message during readonly recovery and never resends',async t=>{
 const received=[],message='本机视频处理未完成，下载原片已保留。';
 const saveResult=async input=>{received.push(input);throw Object.assign(new Error(message+'\n'),{code:'GENERATED_VIDEO_PROCESS'});};
 const f=await fixture(t,{saveResult}),job=await f.runtime.submit(request());
 const stopped=await until(f.runtime,job,'unknown');assert.equal(stopped.message,message+' ');assert.equal(f.counts.submit,1);assert.equal(received[0].generationMode,'canvas');assert.equal(received[0].account.id,'a');assert.deepEqual(stopped.results,[]);
 await f.runtime.close();let reads=0;
 const restored=await createCanvasVideoRuntime({...f.parameters,saveResult,driver:{...f.driver,prepare:async()=>{throw Error('must not prepare');},submit:async()=>{throw Error('must not resend');},read:async p=>{reads++;return{ownerKey:p.owner.key,state:'succeeded',videoUrl:'https://video.invalid/synthetic.mp4'};}}});t.after(()=>restored.close());
 const recovered=await restored.status(coordinate(job));assert.equal(recovered.status,'unknown');assert.equal(recovered.message,message+' ');assert.equal(reads,1);assert.equal(f.counts.submit,1);assert.deepEqual(recovered.results,[]);
});

test('Video desktop journal: queued return precedes DOM, stable request deduplicates, marker precedes one click and canonical source is returned',async t=>{
 const entered=gate(),release=gate(),f=await fixture(t,{driver:{prepare:async p=>{entered.resolve();await release.promise;return{key:'synthetic-owner',href:p.webContents.getURL()};}}});const job=await f.runtime.submit(request());assert.equal(job.status,'queued');assert.equal(job.accountId,'a');assert.equal(f.counts.submit,0);assert.equal(f.counts.opened,0);const stored=JSON.parse(await readFile(path.join(f.dataDir,'canvas-video-tasks.json'),'utf8'));assert.equal(stored.jobs[0].status,'queued');assert.equal((await f.runtime.submit(request())).id,job.id);await assert.rejects(f.runtime.submit(request({prompt:'changed'})),e=>e.code==='VIDEO_CONFLICT');await entered.promise;assert.throws(()=>f.runtime.validateAccountChanges(['a']),/账号有/);release.resolve();const completed=await until(f.runtime,job,'succeeded');assert.equal(f.counts.submit,1);assert.equal(f.counts.save,1);assert.deepEqual(completed.results,[{type:'video',source:{url:'file:///synthetic/owned.mp4',preview:'/media/local-preview',resourceId:'own-video'}}]);assert.equal(completed.alreadySubmitted,true);assert.ok(!JSON.stringify(completed).includes('Synthetic local scene'));await assert.rejects(f.runtime.status({...coordinate(job),nodeId:'foreign'}),e=>e.status===404);await f.runtime.close();assert.equal(f.counts.guardActive,0);assert.equal(f.counts.release,1);
});

test('Video desktop journal: ambiguous send is never repeated and restart status only reads the same persisted owner',async t=>{
 const f=await fixture(t,{driver:{submit:async()=>{f.counts.submit++;throw new Error('private diagnostic https://token.invalid/?secret=synthetic');},read:async p=>({ownerKey:p.owner.key,state:'waiting'})}});const job=await f.runtime.submit(request());const unknown=await until(f.runtime,job,'unknown');assert.equal(unknown.alreadySubmitted,true);assert.equal(f.counts.submit,1);assert.ok(!JSON.stringify(unknown).includes('secret'));assert.equal((await f.runtime.submit(request())).id,job.id);await f.runtime.close();let read=0;const restarted=await createCanvasVideoRuntime({...f.parameters,driver:{...f.driver,prepare:async()=>{throw new Error('must not prepare');},submit:async()=>{throw new Error('must not submit');},read:async p=>{read++;return{ownerKey:p.owner.key,state:'succeeded',videoUrl:'https://video.invalid/existing.mp4',owner:{...p.owner,conversationId:'existing-conversation'}};}}});t.after(()=>restarted.close());assert.equal(read,0);const recovered=await restarted.status(coordinate(job));assert.equal(recovered.status,'succeeded');assert.equal(recovered.conversationId,'existing-conversation');assert.equal(read,1);assert.equal(f.counts.submit,1);
});

test('Video desktop journal: cancellation before durable dispatch cannot send, including immediate queued cancellation',async t=>{
 const entered=gate(),release=gate(),f=await fixture(t,{driver:{preflight:async()=>{entered.resolve();await release.promise;return{ready:true};}}});const job=await f.runtime.submit(request());await entered.promise;assert.deepEqual(await f.runtime.cancel(coordinate(job)),{cancelled:true,alreadySubmitted:false,remoteCancelled:false});release.resolve();await new Promise(resolve=>setTimeout(resolve,10));assert.equal((await f.runtime.status(coordinate(job))).status,'cancelled');assert.equal(f.counts.submit,0);const immediate=await f.runtime.submit(request({requestId:'immediate'}));await f.runtime.cancel(coordinate(immediate));await f.runtime.close();assert.equal(f.counts.submit,0);assert.equal(f.counts.opened,1);
});

test('Video desktop journal: cancel during an outstanding result save never becomes succeeded and never claims remote cancellation',async t=>{
 const entered=gate(),release=gate(),f=await fixture(t,{saveResult:async()=>{entered.resolve();await release.promise;return{url:'file:///synthetic/late.mp4'};}});const job=await f.runtime.submit(request());await entered.promise;const canceled=await f.runtime.cancel(coordinate(job));assert.equal(canceled.alreadySubmitted,true);assert.equal(canceled.remoteCancelled,false);release.resolve();await f.runtime.close();const result=await f.runtime.status(coordinate(job));assert.equal(result.status,'cancelled');assert.deepEqual(result.results,[]);assert.equal(f.counts.submit,1);
});

test('Video desktop journal: parameter mismatch, disabled account, invalid reference and wrong partition stop before dispatch',async t=>{
 const f=await fixture(t,{driver:{preflight:async()=>({ready:false})}}),job=await f.runtime.submit(request());assert.equal((await until(f.runtime,job,'failed')).alreadySubmitted,false);assert.equal(f.counts.submit,0);await assert.rejects(f.runtime.submit(request({requestId:'disabled',accountId:'blocked'})),e=>e.code==='VIDEO_ACCOUNT');const invalid=await f.runtime.submit(request({requestId:'refs',references:[{resourceId:'unapproved'}]}));assert.equal((await until(f.runtime,invalid,'failed')).alreadySubmitted,false);assert.equal(f.counts.submit,0);f.wc.session.getStoragePath=()=>f.dataDir;const wrong=await f.runtime.submit(request({requestId:'wrong-partition'}));assert.equal((await until(f.runtime,wrong,'failed')).alreadySubmitted,false);assert.equal(f.counts.submit,0);await assert.rejects(f.runtime.submit(request({model:'dreamina-seedance2.5'})),e=>e.code==='VIDEO_INPUT');
});

test('Video owned-view lease: every validation failure awaits one release before leaving the account guard',async t=>{
 const nativeFailure=new Error('synthetic native getter failure');
 const cases=[
  ['invalid WC',f=>({})],
  ['WC getter throws',f=>({get executeJavaScript(){throw nativeFailure;}}),nativeFailure],
  ['default partition',f=>{f.wc.session.getStoragePath=()=>'';return f.wc;}],
  ['wrong partition',f=>{f.wc.session.getStoragePath=()=>f.dataDir;return f.wc;}],
  ['partition getter throws',f=>{f.wc.session.getStoragePath=()=>{throw nativeFailure;};return f.wc;},nativeFailure],
  ['path resolution fails',f=>{f.wc.session.getStoragePath=()=>String.fromCharCode(0);return f.wc;}],
  ['foreign URL',f=>{f.wc.getURL=()=> 'https://foreign.invalid/';return f.wc;}],
  ['invalid URL',f=>{f.wc.getURL=()=> 'not a URL';return f.wc;}],
  ['URL getter throws',f=>{f.wc.getURL=()=>{throw nativeFailure;};return f.wc;}],
  ['destroyed WC',f=>{f.wc.isDestroyed=()=>true;return f.wc;}]
 ];
 for(const [name,invalidView,expectedError]of cases)await t.test(name,async t=>{
  const releasing=gate(),releaseAllowed=gate(),observed=[];let candidate;
  t.after(()=>releaseAllowed.resolve());
  const f=await fixture(t,{
   acquireOwnedAccountView:async()=>{f.counts.opened++;return{webContents:candidate,release:async()=>{f.counts.release++;releasing.resolve();await releaseAllowed.promise;}};},
   withAccountGuard:async(account,fn)=>{f.counts.guardActive++;try{return await fn();}catch(error){observed.push(error);assert.equal(f.counts.release,1);throw error;}finally{f.counts.guardActive--;}}
  });
  candidate=invalidView(f);const job=await f.runtime.submit(request());
  let timer;try{await Promise.race([releasing.promise,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Validation did not release its acquired lease')),1000);})]);}finally{clearTimeout(timer);}
  assert.equal(f.runtime.peek(coordinate(job)).status,'queued');assert.equal(f.counts.guardActive,1);assert.equal(observed.length,0);
  releaseAllowed.resolve();const stopped=await until(f.runtime,job,'failed');await f.runtime.close();
  assert.equal(observed.length,1);if(expectedError)assert.equal(observed[0],expectedError);
  assert.equal(stopped.alreadySubmitted,false);assert.deepEqual(stopped.results,[]);
  assert.equal(f.counts.opened,1);assert.equal(f.counts.release,1);assert.equal(f.counts.guardActive,0);
  for(const action of ['prepare','preflight','submit','read','save'])assert.equal(f.counts[action],0,action);
 });
});

test('Video owned-view lease: release failure retains the original validation error and never releases twice',async t=>{
 const releaseFailure=new Error('synthetic lease restoration failed'),observed=[];
 const f=await fixture(t,{
  acquireOwnedAccountView:async()=>{f.counts.opened++;return{webContents:f.wc,release:async()=>{f.counts.release++;throw releaseFailure;}};},
  withAccountGuard:async(account,fn)=>{try{return await fn();}catch(error){observed.push(error);throw error;}}
 });
 f.wc.getURL=()=> 'https://foreign.invalid/';const job=await f.runtime.submit(request());
 const stopped=await until(f.runtime,job,'failed');await f.runtime.close();
 assert.equal(observed.length,1);const error=observed[0];assert.ok(error instanceof AggregateError);assert.equal(error.errors.length,2);
 assert.equal(error.errors[0].code,'VIDEO_VIEW');assert.equal(error.cause,error.errors[0]);assert.equal(error.code,'VIDEO_VIEW');
 assert.equal(error.message,error.errors[0].message);assert.equal(error.errors[1],releaseFailure);
 assert.equal(f.counts.release,1);assert.equal(f.counts.submit,0);assert.equal(stopped.alreadySubmitted,false);
});

test('Video owned-view lease: a validated view stays leased until close and releases once without sending',async t=>{
 let leasedRelease;const entered=gate(),allowPrepare=gate(),f=await fixture(t,{driver:{prepare:async p=>{f.counts.prepare++;leasedRelease=p.release;entered.resolve();await allowPrepare.promise;return{key:'synthetic-owner'};}}});
 const job=await f.runtime.submit(request());await entered.promise;
 assert.equal(f.counts.opened,1);assert.equal(f.counts.release,0);assert.equal(f.counts.submit,0);
 const closing=f.runtime.close();allowPrepare.resolve();await closing;await f.runtime.close();await leasedRelease();await leasedRelease();
 assert.equal(f.counts.release,1);assert.equal(f.counts.guardActive,0);assert.equal(f.counts.submit,0);assert.equal(f.counts.read,0);assert.equal(f.counts.save,0);
 assert.equal(f.runtime.peek(coordinate(job)).alreadySubmitted,false);
});

test('Video owned-view lease: readonly recovery releases a rejected view without another send',async t=>{
 const f=await fixture(t,{driver:{submit:async()=>{f.counts.submit++;throw new Error('synthetic uncertain send');},read:async p=>{f.counts.read++;return{ownerKey:p.owner.key,state:'waiting'};}}}),job=await f.runtime.submit(request());
 await until(f.runtime,job,'unknown');await f.runtime.close();const acquiredBefore=f.counts.opened,releasedBefore=f.counts.release,readsBefore=f.counts.read;assert.equal(releasedBefore,acquiredBefore);
 f.wc.getURL=()=> 'https://foreign.invalid/';
 const restored=await createCanvasVideoRuntime(f.parameters);t.after(()=>restored.close());
 const status=await restored.status(coordinate(job));await restored.close();
 assert.equal(status.status,'unknown');assert.equal(status.stage,'query-unconfirmed');assert.equal(status.alreadySubmitted,true);
 assert.equal(f.counts.opened,acquiredBefore+1);assert.equal(f.counts.release,releasedBefore+1);assert.equal(f.counts.submit,1);assert.equal(f.counts.read,readsBefore);assert.equal(f.counts.save,0);
});

test('Video desktop journal: scope mismatch and page block after send retain unknown; malformed data is preserved without DOM work',async t=>{
 const f=await fixture(t,{driver:{read:async()=>({ownerKey:'foreign-owner',state:'succeeded',videoUrl:'https://video.invalid/foreign.mp4'})}}),job=await f.runtime.submit(request());const unknown=await until(f.runtime,job,'unknown');assert.equal(unknown.alreadySubmitted,true);assert.equal(f.counts.save,0);assert.throws(()=>f.runtime.validateAccountChanges(['a']),/账号有/);await f.runtime.cancel(coordinate(job));assert.equal(f.runtime.validateAccountChanges(['a']),true);await f.runtime.close();const file=path.join(f.dataDir,'canvas-video-tasks.json');await writeFile(file,'{malformed');await assert.rejects(createCanvasVideoRuntime(f.parameters),e=>e.code==='VIDEO_DISK');assert.equal(await readFile(file,'utf8'),'{malformed');
});

test('Video desktop journal: a pending prepare interrupted by close/restart is query-only and never silently requeued',async t=>{
 const entered=gate(),release=gate(),f=await fixture(t,{driver:{prepare:async()=>{entered.resolve();await release.promise;return{key:'synthetic-owner'};}}});const job=await f.runtime.submit(request());await entered.promise;const closing=f.runtime.close();release.resolve();await closing;assert.equal(f.counts.submit,0);const restart=await createCanvasVideoRuntime(f.parameters);t.after(()=>restart.close());assert.equal((await restart.status(coordinate(job))).status,'unknown');assert.equal((await restart.submit(request())).id,job.id);await new Promise(resolve=>setTimeout(resolve,20));assert.equal(f.counts.opened,1);assert.equal(f.counts.submit,0);
});

test('Video default capability is explicit about observed canvas scope and rejects chat/Dola without an injected driver',async()=>{
 const driver=createDoubaoCanvasDriver();assert.equal(driver.supports(request()).supported,true);assert.equal(driver.supports(request({generationMode:'chat'})).supported,false);assert.equal(driver.supports(request({platform:'dola',model:'dreamina-seedance2.5',generationMode:'chat'})).supported,false);assert.equal(driver.context().doubao.requiresOpenPendingNode,false);assert.equal(driver.context().doubao.normalCreation,true);assert.equal(driver.context().doubao.liveVerified,false);assert.equal(CANVAS_VIDEO_FACTS.evidence,'static source, not a live platform generation');assert.throws(()=>createDoubaoCanvasDriver({testOrigins:['https://example.com']}),/本机/);
});

test('Canvas read treats only a confirmed pending failure as terminal without dispatching another action',async()=>{
 const driver=createDoubaoCanvasDriver(),owner={key:'synthetic-owned-node'};let scripts=0;
 for(const [value,expected] of [[{state:'pending',nodeFailed:true},'failed'],[{state:'pending',nodeFailed:false},'waiting'],[{state:'pending'},'waiting'],[{state:'running',nodeFailed:true},'running']]){
  const result=await driver.read({owner,request:request({references:[]}),taskId:'synthetic-task',signal:new AbortController().signal,deadline:Date.now()+1000,webContents:{executeJavaScript:async script=>{scripts++;assert.ok(script.includes('"read"'));return value;}}});
  assert.equal(result.state,expected);assert.equal(result.ownerKey,owner.key);
 }
 assert.equal(scripts,4);
});

test('Video unknown dispatch reserves its account until explicit local cancellation; preparation stays pollable',async t=>{
 const entered=gate(),release=gate(),f=await fixture(t,{driver:{prepare:async()=>{entered.resolve();await release.promise;return{key:'synthetic-owner'};},submit:async()=>{throw new Error('ambiguous send');},read:async p=>({ownerKey:p.owner.key,state:'waiting'})}});
 const job=await f.runtime.submit(request());await entered.promise;
 const preparing=await f.runtime.status(coordinate(job));assert.equal(preparing.status,'queued');assert.equal(preparing.stage,'prepare');
 release.resolve();await until(f.runtime,job,'unknown');
 await assert.rejects(f.runtime.submit(request({requestId:'second-send'})),error=>error.code==='VIDEO_ACCOUNT');
 await f.runtime.cancel(coordinate(job));const next=await f.runtime.submit(request({requestId:'after-cancel'}));assert.equal(next.status,'queued');
 await f.runtime.cancel(coordinate(next));
});

test('A timed out webpage preparation aborts its driver before an account can be reused',async t=>{
 let aborted=false;const f=await fixture(t,{commandTimeoutMs:30,driver:{prepare:p=>new Promise(resolve=>{p.signal.addEventListener('abort',()=>{aborted=true;resolve({key:'expired-owner'});},{once:true});})}});
 const job=await f.runtime.submit(request());const stopped=await until(f.runtime,job,'failed');
 assert.equal(stopped.alreadySubmitted,false);assert.equal(aborted,true);assert.equal(f.counts.preflight,0);assert.equal(f.counts.submit,0);
});

test('A durable but unconfirmed canvas creation is unknown, reserves its account and is never prepared again after restart',async t=>{
 const f=await fixture(t,{driver:{prepare:async p=>{f.counts.prepare++;await p.markPreparation('create-canvas');const job=JSON.parse(await readFile(path.join(f.dataDir,'canvas-video-tasks.json'),'utf8')).jobs.find(job=>job.id===p.taskId);assert.equal(job.preparationIntent.stage,'create-canvas');assert.ok(job.preparationIntent.startedAt);assert.equal(job.preparationIntent.confirmedAt,undefined);throw Error('controlled unknown create receipt');}}});
 const job=await f.runtime.submit(request()),unknown=await until(f.runtime,job,'unknown');assert.equal(unknown.alreadySubmitted,false);assert.equal(unknown.preparationUncertain,true);assert.match(unknown.message,/不会自动新建/);assert.equal(f.counts.submit,0);assert.throws(()=>f.runtime.validateAccountChanges(['a']),/账号有/);await assert.rejects(f.runtime.submit(request({requestId:'must-not-create-another'})),error=>error.code==='VIDEO_ACCOUNT');await f.runtime.close();
 const before={...f.counts},restarted=await createCanvasVideoRuntime(f.parameters);t.after(()=>restarted.close());assert.equal((await restarted.status(coordinate(job))).preparationUncertain,true);assert.equal((await restarted.submit(request())).id,job.id);assert.equal(f.counts.prepare,before.prepare);assert.equal(f.counts.opened,before.opened);await restarted.cancel(coordinate(job));assert.equal(restarted.validateAccountChanges(['a']),true);
});

test('Confirmed preparation receipts precede later dispatch and a normal parameter failure is not reported as an unknown click',async t=>{
 const f=await fixture(t,{driver:{prepare:async p=>{await p.markPreparation('new-work');await p.markPreparation('new-work',true);await p.markPreparation('create-canvas');await p.markPreparation('create-canvas',true);return{key:'synthetic-owner'};},preflight:async()=>({ready:false})}});const job=await f.runtime.submit(request());const failed=await until(f.runtime,job,'failed');assert.equal(failed.alreadySubmitted,false);assert.equal(failed.preparationUncertain,false);assert.equal(f.runtime.validateAccountChanges(['a']),true);assert.equal(f.counts.submit,0);
});

const chatConversation='71000000000000001',chatUserMessage='72000000000000001',chatConfirmation='73000000000000001';
const chatURL='https://www.doubao.com/chat/'+chatConversation;
const readJournal=async f=>JSON.parse(await readFile(path.join(f.dataDir,'canvas-video-tasks.json'),'utf8'));
const chatProof=p=>({key:'synthetic-owner',accountId:p.account.id,taskId:p.taskId,platform:p.account.platform,documentToken:'synthetic-document-token',documentEpoch:123,href:chatURL,conversationId:chatConversation,conversationUrl:chatURL,userMessageId:chatUserMessage});
const confirmation=p=>({ownerKey:p.owner.key,state:'confirmation-required',confirmationMessageId:chatConfirmation,conversationId:chatConversation,owner:{...p.owner}});
async function waitGate(value){let timer;try{await Promise.race([value.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic followup did not start')),1500);})]);}finally{clearTimeout(timer);}}
async function chatFixture(t,extra={}){
 const f=await fixture(t,{timeoutMs:1000,...extra});f.wc.getURL=()=>chatURL;
 f.driver.prepare=async p=>{f.counts.prepare++;assert.equal(f.counts.guardActive,1);return chatProof(p);};
 return f;
}

test('Chat parameter confirmation persists intent before one followup in the same submitted job',async t=>{
 const entered=gate(),release=gate(),f=await chatFixture(t);let followups=0,followed=false,originalSubmission;
 f.driver.read=async p=>{f.counts.read++;const {followupIntent,...withoutIntent}=p.owner;return followed?{ownerKey:p.owner.key,state:'succeeded',owner:withoutIntent,videoUrl:'https://video.invalid/after-confirmation.mp4'}:confirmation(p);};
 f.driver.followup=async p=>{
  followups++;assert.equal(f.counts.guardActive,1);const journal=await readJournal(f),stored=journal.jobs[0];
  assert.equal(journal.jobs.length,1);assert.equal(stored.id,p.taskId);assert.equal(stored.requestId,'request-1');assert.equal(stored.status,'running');assert.equal(stored.stage,'confirm-parameters');
  assert.ok(stored.submittedAt);originalSubmission=stored.submittedAt;assert.equal(stored.owner.followupIntent.messageId,chatConfirmation);assert.ok(Number.isFinite(Date.parse(stored.owner.followupIntent.startedAt)));assert.equal(stored.owner.followupIntent.clickedAt,undefined);assert.deepEqual(p.owner.followupIntent,stored.owner.followupIntent);
  entered.resolve();await release.promise;followed=true;return{clicked:true};
 };
 const input=request({generationMode:'chat'}),job=await f.runtime.submit(input);await waitGate(entered);
 assert.equal((await f.runtime.status(coordinate(job))).stage,'confirm-parameters');release.resolve();
 const done=await until(f.runtime,job,'succeeded'),stored=(await readJournal(f)).jobs[0];
 assert.equal(f.counts.submit,1);assert.equal(followups,1);assert.equal(f.counts.save,1);assert.equal(done.id,job.id);assert.equal(stored.submittedAt,originalSubmission);assert.equal(stored.owner.followupIntent.messageId,chatConfirmation);assert.ok(Number.isFinite(Date.parse(stored.owner.followupIntent.clickedAt)));
 assert.equal((await f.runtime.submit(input)).id,job.id);assert.equal((await readJournal(f)).jobs.length,1);assert.equal(followups,1);assert.equal('followupIntent' in done,false);
});

test('Unknown followup retains its intent and status/restart never dispatches it again',async t=>{
 const entered=gate(),late=gate(),f=await chatFixture(t,{commandTimeoutMs:35});let followups=0;
 f.driver.read=async p=>{f.counts.read++;const {followupIntent,...withoutIntent}=p.owner;return{...confirmation(p),owner:withoutIntent};};
 f.driver.followup=async()=>{followups++;entered.resolve();return late.promise;};
 const job=await f.runtime.submit(request({generationMode:'chat'}));await waitGate(entered);
 const unknown=await until(f.runtime,job,'unknown'),stored=(await readJournal(f)).jobs[0],intent=stored.owner.followupIntent,submittedAt=stored.submittedAt;
 assert.equal(unknown.alreadySubmitted,true);assert.equal(unknown.stage,'confirmation-unconfirmed');assert.equal(intent.messageId,chatConfirmation);assert.equal(intent.clickedAt,undefined);
 for(let i=0;i<3;i++)assert.equal((await f.runtime.status(coordinate(job))).status,'unknown');
 assert.equal(followups,1);assert.equal(f.counts.submit,1);await f.runtime.close();
 const restarted=await createCanvasVideoRuntime({...f.parameters,driver:{...f.driver,prepare:async()=>assert.fail('must not prepare again'),submit:async()=>assert.fail('must not resubmit'),followup:async()=>assert.fail('must not repeat uncertain confirmation')}});t.after(()=>restarted.close());
 const result=await restarted.status(coordinate(job));assert.equal(result.status,'unknown');assert.equal(result.id,job.id);assert.equal(followups,1);assert.equal(f.counts.submit,1);
 late.resolve({clicked:true});await new Promise(resolve=>setTimeout(resolve,10));
 const after=(await readJournal(f)).jobs[0];assert.deepEqual(after.owner.followupIntent,intent);assert.equal(after.submittedAt,submittedAt);assert.deepEqual(after.results,[]);
});

test('Repeated confirmation-required cannot erase a successful intent or cause a second followup',async t=>{
 const f=await chatFixture(t);let followups=0;
 f.driver.read=async p=>{const {followupIntent,...withoutIntent}=p.owner;return{...confirmation(p),owner:withoutIntent};};
 f.driver.followup=async()=>{followups++;return{clicked:true};};
 const job=await f.runtime.submit(request({generationMode:'chat'}));await until(f.runtime,job,'unknown');
 const first=(await readJournal(f)).jobs[0];assert.ok(first.owner.followupIntent.clickedAt);
 await f.runtime.status(coordinate(job));const second=(await readJournal(f)).jobs[0];
 assert.equal(followups,1);assert.equal(f.counts.submit,1);assert.equal(f.counts.save,0);assert.deepEqual(second.owner.followupIntent,first.owner.followupIntent);assert.equal(second.submittedAt,first.submittedAt);
});

test('An already present intent, including a malformed null intent, never becomes permission to send',async t=>{
 for(const intent of [null,{messageId:chatConfirmation,startedAt:'2026-12-03T00:00:00.000Z'}])await t.test(intent?'existing journal intent':'null marker',async t=>{
  const f=await chatFixture(t);let followups=0;f.driver.prepare=async p=>({...chatProof(p),followupIntent:intent});f.driver.read=confirmation;f.driver.followup=async()=>{followups++;return{clicked:true};};
  const job=await f.runtime.submit(request({generationMode:'chat'}));await until(f.runtime,job,'unknown');
  assert.equal(followups,0);assert.equal(f.counts.submit,1);assert.deepEqual((await readJournal(f)).jobs[0].owner.followupIntent,intent);
 });
});

test('Wrong platform, message or owner proof cannot invoke chat followup',async t=>{
 const cases=[
  ['canvas mode',{request:{generationMode:'canvas'}}],
  ['Dola platform',{dola:true}],
  ['no followup method',{noMethod:true}],
  ['short confirmation ID',{message:'123'}],
  ['oversized confirmation ID',{message:'7'.repeat(21)}],
  ['numeric confirmation ID',{message:73000000000000001}],
  ['foreign owner key',{owner:{key:'foreign'}}],
  ['foreign account',{owner:{accountId:'other'}}],
  ['foreign task',{owner:{taskId:'other'}}],
  ['changed document token',{owner:{documentToken:'other'}}],
  ['changed document epoch',{owner:{documentEpoch:456}}],
  ['changed user message',{owner:{userMessageId:'74000000000000001'}}],
  ['missing user message',{owner:{userMessageId:''}}],
  ['changed conversation',{owner:{conversationId:'75000000000000001'}}],
  ['foreign conversation URL',{owner:{conversationUrl:'https://www.doubao.com/chat/75000000000000001'}}]
 ];
 for(const [name,options]of cases)await t.test(name,async t=>{
  const f=await chatFixture(t);let followups=0;
  if(options.dola){f.accounts.find(a=>a.id==='a').platform='dola';f.wc.getURL=()=>chatURL.replace('doubao.com','dola.com');}
  f.driver.read=async p=>({...confirmation(p),...(Object.hasOwn(options,'message')?{confirmationMessageId:options.message}:{}),owner:{...p.owner,...options.owner}});
  f.driver.followup=options.noMethod?undefined:async()=>{followups++;return{clicked:true};};
  const job=await f.runtime.submit(request({generationMode:'chat',...(options.dola?{platform:'dola',model:'dreamina-seedance2.5',accountId:'a'}:{}),...options.request}));
  const result=await until(f.runtime,job,'unknown');assert.equal(followups,0);assert.equal(f.counts.submit,1);assert.equal(f.counts.save,0);assert.equal(result.alreadySubmitted,true);assert.equal(Object.hasOwn((await readJournal(f)).jobs[0].owner,'followupIntent'),false);
 });
});

test('Followup owner expansion respects the existing 16 KB bound before any confirmation send',async t=>{
 const f=await chatFixture(t);let followups=0;
 f.driver.prepare=async p=>{const owner=chatProof(p);owner.padding='x'.repeat(16360-JSON.stringify({...owner,padding:''}).length);assert.equal(JSON.stringify(owner).length,16360);return owner;};
 f.driver.read=confirmation;f.driver.followup=async()=>{followups++;return{clicked:true};};
 const job=await f.runtime.submit(request({generationMode:'chat'}));await until(f.runtime,job,'unknown');
 assert.equal(followups,0);assert.equal(f.counts.submit,1);assert.equal(Object.hasOwn((await readJournal(f)).jobs[0].owner,'followupIntent'),false);
});

test('Cancellation during followup never records a late clicked receipt or completed result',async t=>{
 const entered=gate(),late=gate(),f=await chatFixture(t);let followups=0;
 f.driver.read=confirmation;f.driver.followup=async()=>{followups++;entered.resolve();return late.promise;};
 const job=await f.runtime.submit(request({generationMode:'chat'}));await waitGate(entered);const before=(await readJournal(f)).jobs[0];
 const cancel=await f.runtime.cancel(coordinate(job));assert.equal(cancel.cancelled,true);assert.equal(cancel.alreadySubmitted,true);assert.equal(cancel.remoteCancelled,false);
 late.resolve({clicked:true});await f.runtime.close();const after=(await readJournal(f)).jobs[0];
 assert.equal(after.status,'cancelled');assert.equal(after.stage,'cancelled');assert.equal(after.owner.followupIntent.clickedAt,undefined);assert.equal(after.submittedAt,before.submittedAt);assert.equal(after.id,before.id);assert.equal(after.requestId,before.requestId);assert.deepEqual(after.results,[]);assert.equal(f.counts.submit,1);assert.equal(followups,1);assert.equal(f.counts.save,0);
});
