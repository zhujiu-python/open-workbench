import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {createWorkbenchServer} from '../server/index.mjs';

async function fixture(t,desktop){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'owb-desktop-api-'));
  let app=await createWorkbenchServer({dataDir,desktop,port:0});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(method,suffix,data)=>{
    const response=await fetch(app.url+suffix,{method,headers:data===undefined?{}:{'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});
    const raw=await response.text();let value;try{value=JSON.parse(raw);}catch{value=raw;}
    return{status:response.status,data:value,headers:response.headers};
  };
  return{dataDir,call,get url(){return app.url;},async restart(){await app.close();app=await createWorkbenchServer({dataDir,desktop,port:0});}};
}
async function run(executable,args,cwd){return new Promise((resolve,reject)=>{const child=spawn(executable,args,{cwd,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);child.once('error',reject);child.once('close',code=>code===0?resolve(output):reject(new Error(`${executable} exited ${code}: ${output}`)));});}

test('Desktop API: HTTP routes dispatch tabs, view, tools and downloads with object-body validation',async t=>{
  const calls=[];const desktop={
    status:async()=>({available:true,dataDirectory:'isolated-test-data'}),
    tabs:async()=>({tabs:[{id:'session-one',name:'独立会话',url:'https://example.com/',title:'本地mock',loading:false,canGoBack:true,canGoForward:false}],activeId:'session-one'}),
    actionTab:async(id,action)=>{calls.push(['tab',id,action]);return{ok:true,id,action};},
    setView:async data=>{calls.push(['view',data]);return{ok:true};},
    openTool:async tool=>{calls.push(['tool',tool]);return{ok:true};},
    revealDownloads:async()=>{calls.push(['downloads']);return{ok:true};},
    revealData:async()=>{calls.push(['data']);return{ok:true};},
  };
  const f=await fixture(t,desktop);assert.equal((await f.call('GET','/api/desktop/status')).data.available,true);
  const tabs=await f.call('GET','/api/desktop/tabs');assert.equal(tabs.status,200);assert.equal(tabs.data.activeId,'session-one');assert.equal(tabs.data.tabs[0].canGoBack,true);
  for(const action of ['activate','back','forward','reload','close'])assert.equal((await f.call('POST',`/api/desktop/tabs/session-one/${action}`,{})).status,200);
  const view={visible:true,bounds:{x:240,y:70,width:1100,height:800}};
  assert.equal((await f.call('POST','/api/desktop/view',view)).status,200);
  for(const tool of ['projects','assets','prompts','tasks','settings','help'])assert.equal((await f.call('POST',`/api/desktop/tools/${tool}`,{})).status,200);
  assert.equal((await f.call('POST','/api/desktop/downloads',{})).status,200);assert.equal((await f.call('POST','/api/desktop/reveal-data',{})).status,200);
  assert.deepEqual(calls.slice(0,5),['activate','back','forward','reload','close'].map(a=>['tab','session-one',a]));assert.deepEqual(calls[5],['view',view]);assert.deepEqual(calls.at(-2),['downloads']);assert.deepEqual(calls.at(-1),['data']);
  const count=calls.length;
  for(const data of [null,[],7,'invalid'])assert.equal((await f.call('POST','/api/desktop/view',data)).status,400);
  const invalid=await fetch(f.url+'/api/desktop/view',{method:'POST',headers:{'Content-Type':'application/json'},body:'{broken'});assert.equal(invalid.status,400);
  const wrongType=await fetch(f.url+'/api/desktop/view',{method:'POST',headers:{'Content-Type':'text/plain'},body:'{}'});assert.equal(wrongType.status,415);assert.equal(calls.length,count,'被拒绝请求不可到达桌面hook');
});

test('Desktop API: proxy pool saves atomically and grouped accounts roundtrip across restart',async t=>{
  const f=await fixture(t);const pool=[{id:'local-http',name:'本机HTTP',url:'http://127.0.0.1:8080'},{id:'local-socks',name:'本机SOCKS',url:'socks5://127.0.0.1:1080'}];
  assert.equal((await f.call('PATCH','/api/settings',{proxyPool:pool,concurrency:2})).status,200);
  const file=path.join(f.dataDir,'workbench.json');const before=await readFile(file,'utf8');
  for(const bad of [[{id:'ftp',name:'不支持',url:'ftp://127.0.0.1:21'}],[...pool,{...pool[0]}]]){
    assert.equal((await f.call('PATCH','/api/settings',{proxyPool:bad,concurrency:4})).status,400);assert.equal(await readFile(file,'utf8'),before,'无效代理不能部分更新并发或池数据');
  }
  const one=(await f.call('POST','/api/accounts',{name:'甲账号',group:'素材组',proxy:pool[0].url})).data;
  const two=(await f.call('POST','/api/accounts',{name:'乙账号',group:'创作组'})).data;
  assert.equal((await f.call('PATCH',`/api/accounts/${two.id}`,{group:'素材组',proxy:pool[1].url})).status,200);
  await f.restart();const state=(await f.call('GET','/api/state')).data;
  assert.deepEqual(state.settings.proxyPool,pool);assert.equal(state.settings.concurrency,2);
  assert.deepEqual(state.accounts.filter(a=>a.group==='素材组').map(a=>a.id),[one.id,two.id]);assert.equal(state.accounts.find(a=>a.id===two.id).proxy,pool[1].url);
  const exported=(await f.call('GET','/api/export')).data;assert.deepEqual(exported.accounts.map(a=>a.group),['素材组','素材组']);assert.deepEqual(exported.settings.proxyPool,pool);
});

test('Desktop API: independent boards CRUD persist and reject cyclic updates without changing disk',async t=>{
  const f=await fixture(t);const nodeA=randomUUID(),nodeB=randomUUID();
  const board=(await f.call('POST','/api/boards',{version:2,title:'桌面画布',nodes:[{id:nodeA,type:'text',title:'故事',text:'测试文本',x:20,y:30,width:340,height:240},{id:nodeB,type:'video',title:'镜头',source:null,x:400,y:30,width:340,height:240}],edges:[{id:'test-edge',from:nodeA,to:nodeB}],appearance:{theme:'dark',grid:'dots'}})).data;
  assert.ok(board.id);assert.equal((await f.call('GET','/api/boards')).data.length,2);
  assert.equal((await f.call('PATCH',`/api/boards/${board.id}`,{title:'已保存画布',viewport:{x:100,y:120,zoom:1.3}})).status,200);
  const before=await readFile(path.join(f.dataDir,'boards.json'),'utf8');
  const rejected=await f.call('PATCH',`/api/boards/${board.id}`,{title:'不应保存',edges:[{id:'a-b',from:nodeA,to:nodeB},{id:'b-a',from:nodeB,to:nodeA}]});assert.equal(rejected.status,400);assert.match(rejected.data.error,/循环/);assert.equal(await readFile(path.join(f.dataDir,'boards.json'),'utf8'),before);
  await f.restart();const saved=(await f.call('GET',`/api/boards/${board.id}`)).data;assert.equal(saved.title,'已保存画布');assert.equal(saved.viewport.zoom,1.3);assert.equal(saved.nodes[0].text,'测试文本');assert.deepEqual(saved.edges,[{id:'test-edge',from:nodeA,to:nodeB}]);
  const exported=await f.call('GET',`/api/boards/${board.id}/export`);assert.equal(exported.status,200);assert.equal(exported.data.format,'manager-canvas');
  const imported=await f.call('POST','/api/boards/import',{data:exported.data});assert.equal(imported.status,201);assert.equal(imported.data.canvases[0].nodes[0].text,'测试文本');assert.notEqual(imported.data.canvases[0].id,board.id,'同ID的原格式文件应作为独立画布导入');
  assert.equal((await f.call('DELETE',`/api/boards/${board.id}`)).status,200);assert.equal((await f.call('GET',`/api/boards/${board.id}`)).status,404);await f.restart();assert.equal((await f.call('GET','/api/board-workspace')).data.canvases.length,2);
});

test('Desktop API: real local FFmpeg renders a one-second uploaded still through HTTP and saves playable video asset',{timeout:60000},async t=>{
  const f=await fixture(t);const status=await f.call('GET','/api/media/status');assert.equal(status.status,200);assert.equal(status.data.available,true,status.data.error);assert.match(status.data.version,/ffmpeg version/);
  assert.equal((await f.call('GET','/api/state')).data.assets.length,0,'状态检查不应生成媒体');
  const image=path.join(f.dataDir,'isolated-still.png');await run(process.env.OWB_FFMPEG||'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=yellow:s=160x120','-frames:v','1','-threads','1',image]);
  const upload=await f.call('POST','/api/assets/upload',{name:'一秒测试图片',mime:'image/png',base64:(await readFile(image)).toString('base64')});assert.equal(upload.status,201);
  const project=(await f.call('POST','/api/projects',{name:'HTTP本地成片验收'})).data;
  assert.equal((await f.call('POST',`/api/projects/${project.id}/shots`,{title:'一秒图片',kind:'image',duration:1,result:upload.data.url,prompt:'本地测试'})).status,201);
  const started=await f.call('POST',`/api/projects/${project.id}/render`,{height:720,fps:24});assert.equal(started.status,202);assert.equal(started.data.duration,1);
  let finished;const deadline=Date.now()+45000;while(Date.now()<deadline){const current=await f.call('GET',`/api/media/jobs/${started.data.id}`);assert.equal(current.status,200);if(current.data.status!=='running'){finished=current.data;break;}await new Promise(resolve=>setTimeout(resolve,50));}
  assert.ok(finished,'45秒内应完成本地导出');assert.equal(finished.status,'completed',finished.error);assert.equal(finished.shotCount,1);assert.equal(finished.asset.type,'video');assert.equal(finished.asset.projectId,project.id);
  const state=(await f.call('GET','/api/state')).data;assert.equal(state.assets.length,2);assert.equal(state.assets.find(a=>a.id===finished.asset.id).url,finished.url);
  const video=await fetch(f.url+finished.url);assert.equal(video.status,200);assert.equal(video.headers.get('content-type'),'video/mp4');const bytes=Buffer.from(await video.arrayBuffer());assert.ok(bytes.length>1000);assert.equal(bytes.subarray(4,8).toString(),'ftyp');
  const output=path.join(f.dataDir,'isolated-rendered.mp4');await writeFile(output,bytes);const probe=JSON.parse(await run('ffprobe',['-v','error','-show_streams','-show_format','-of','json',output]));assert.equal(probe.streams.length,1);assert.equal(probe.streams[0].codec_type,'video');assert.equal(probe.streams[0].width,1280);assert.equal(probe.streams[0].height,720);assert.ok(Math.abs(Number(probe.format.duration)-1)<0.12);
  await f.restart();assert.equal((await f.call('GET','/api/state')).data.assets.find(a=>a.id===finished.asset.id).url,finished.url);assert.equal((await fetch(f.url+finished.url)).status,200);
  t.diagnostic(`${status.data.version}; actual HTTP export 1280x720, 24fps, ${probe.format.duration}s, silent video`);
});
