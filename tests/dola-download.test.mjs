import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,readdir,realpath,rm,stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createDolaDownloadCoordinator,isDolaPage} from '../electron/dola-download.mjs';
import {createVideoWatermarkProcessor} from '../electron/video-watermark.mjs';

// All bytes are generated locally; Session.fetch-shaped Responses exercise the
// production fetchVideo validator. No platform network or original app is used.
const ffmpeg=process.env.OWB_FFMPEG||'ffmpeg',ffprobe=process.env.OWB_FFPROBE||'ffprobe';
let directory,source,bytes;
async function command(exe,args){return new Promise((resolve,reject)=>{const child=spawn(exe,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});let error='';const out=[];child.stdout.on('data',part=>out.push(part));child.stderr.on('data',part=>error+=part);child.once('error',reject);child.once('close',code=>code===0?resolve(Buffer.concat(out)):reject(Error(error||'tool exit '+code)));});}
async function generate(filename,duration=0.6){await command(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',`color=c=blue:s=320x180:r=25:d=${duration}`,'-vf','drawbox=x=iw-35:y=ih-13:w=24:h=6:color=white:t=fill','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','+faststart',filename]);return readFile(filename);}
const videoResponse=buffer=>new Response(buffer,{headers:{'Content-Type':'video/mp4','Content-Length':String(buffer.length)}});
before(async()=>{directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-dola-unit-')));source=path.join(directory,'synthetic-source.mp4');bytes=await generate(source);});
after(async()=>{assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-dola-unit-/);await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
async function harness(t,options={}){
 const downloads=await mkdtemp(path.join(directory,'downloads-')),events=[],network=[],saved=[],revealed=[],owners=new Map();
 const processor=createVideoWatermarkProcessor(options.processorOptions),account={id:'account-A',platform:'dola'};
 const makeWC=(id=account.id,platform='dola')=>{const wc={getURL:()=> 'https://www.dola.com/chat/synthetic',session:{fetch:async(url,init)=>{network.push({id,url,credentials:init.credentials,redirect:init.redirect});return options.network?options.network(url,init,id):videoResponse(bytes);}}};owners.set(wc,{id,platform});return wc;};
 const wc=makeWC();let processCalls=0,input;
 const coordinator=createDolaDownloadCoordinator({getOwner:contents=>owners.get(contents),getDirectory:()=>downloads,
  withAccountGuard:options.guard||((_ids,run)=>run()),processVideo:async value=>{input=value.inputPath;processCalls++;return options.process?options.process(value,processor):processor.process(value);},
  onDownload:async value=>{assert.ok((await stat(value.filePath)).size>0);saved.push(value);await options.onDownload?.(value,{input,downloads});},reveal:async value=>{assert.ok((await stat(value)).size>0);revealed.push(value);},notify:value=>events.push({notice:value})});
 t.after(async()=>{await coordinator.close();await processor.close();});
 const request={requestId:'synthetic-request-001',url:'https://synthetic-cdn.invalid/video/plain.mp4',filename:'合成卡片.mp4'};
 return{coordinator,processor,downloads,events,network,saved,revealed,wc,makeWC,request,get processCalls(){return processCalls;},get input(){return input;},run:(patch={},contents=wc)=>coordinator.download({webContents:contents,request:{...request,...patch},onProgress:value=>{events.push(value);options.progress?.(value,coordinator);}})};
}
async function assertDecodable(filename){const data=JSON.parse((await command(ffprobe,['-v','error','-show_streams','-of','json',filename])).toString());assert.equal(data.streams.find(s=>s.codec_type==='video').width,320);assert.equal(data.streams.find(s=>s.codec_type==='video').height,180);await command(ffmpeg,['-nostdin','-v','error','-i',filename,'-f','null','-']);}

test('Dola official marker saves genuine MP4 unchanged and skips processing',{timeout:15000},async t=>{
 const h=await harness(t);await writeFile(path.join(h.downloads,'unrelated.txt'),'keep');
 const result=await h.run({url:'https://synthetic-cdn.invalid/video/main.mp4?logo_type=unwatermarked',confirmedNoWatermark:true});
 assert.equal(result.ok,true);assert.equal(h.processCalls,0);assert.equal(h.saved.length,1);assert.equal(h.saved[0].accountId,'account-A');assert.deepEqual(await readFile(h.saved[0].filePath),bytes);assert.deepEqual(h.revealed,[h.saved[0].filePath]);assert.equal(await readFile(path.join(h.downloads,'unrelated.txt'),'utf8'),'keep');assert.equal(h.network[0].credentials,'include');assert.equal(h.events.filter(e=>e.done&&e.ok).length,1);await assertDecodable(h.saved[0].filePath);
});

test('Dola ordinary file is really processed, then only its owned intermediate is removed',{timeout:15000},async t=>{
 let sawBoth=false;const h=await harness(t,{onDownload:async(value,{input})=>{assert.deepEqual(await readFile(input),bytes);assert.notEqual(input,value.filePath);sawBoth=true;}});const sentinel=path.join(h.downloads,'existing-user-file.mp4');await writeFile(sentinel,bytes);
 const result=await h.run({confirmedNoWatermark:true});assert.equal(result.ok,true);assert.equal(h.processCalls,1);assert.equal(sawBoth,true);await assert.rejects(stat(h.input),{code:'ENOENT'});assert.deepEqual(await readFile(sentinel),bytes);assert.deepEqual(await readFile(source),bytes);assert.notDeepEqual(await readFile(h.saved[0].filePath),bytes);await assertDecodable(h.saved[0].filePath);assert.equal((await readdir(h.downloads)).filter(n=>n.endsWith('.mp4')).length,2);assert.ok(h.events.some(e=>/去水印中|处理中/.test(e.label||'')));
});

test('Dola failed real FFmpeg tool retains original download and never announces success',{timeout:15000},async t=>{
 const h=await harness(t,{processorOptions:{ffmpeg:path.join(directory,'missing-ffmpeg.exe')}});const result=await h.run();assert.equal(result.ok,false);assert.deepEqual(await readFile(h.input),bytes);assert.equal(h.saved.length,0);assert.equal(h.revealed.length,0);assert.ok(h.events.some(e=>e.done&&e.ok===false));assert.equal(h.events.some(e=>e.done&&e.ok),false);assert.equal((await readdir(h.downloads)).filter(n=>n.endsWith('.mp4')).length,1);
});

test('Dola backup fallback cannot inherit the primary official marker',{timeout:15000},async t=>{
 const h=await harness(t,{network:url=>url.includes('unwatermarked')?new Response('unavailable',{status:503}):videoResponse(bytes)});const result=await h.run({url:'https://synthetic-cdn.invalid/video/unwatermarked.mp4',backupUrl:'https://synthetic-cdn.invalid/video/backup.mp4',confirmedNoWatermark:true});assert.equal(result.ok,true);assert.equal(h.network.length,2);assert.equal(h.processCalls,1);await assert.rejects(stat(h.input),{code:'ENOENT'});await assertDecodable(h.saved[0].filePath);
});

test('Dola request deduplication is per owner and rejects replacement payloads',{timeout:15000},async t=>{
 const h=await harness(t),patch={url:'https://synthetic-cdn.invalid/video/unwatermarked.mp4',confirmedNoWatermark:true},value={...h.request,...patch};
 const first=h.coordinator.download({webContents:h.wc,request:value}),second=h.coordinator.download({webContents:h.wc,request:value});assert.equal(first,second);assert.throws(()=>h.coordinator.download({webContents:h.wc,request:{...value,url:value.url+'?changed'}}),/更换/);assert.equal((await first).ok,true);assert.equal((await h.run(patch)).ok,true);assert.equal(h.saved.length,1);assert.equal(h.network.length,1);
 const other=h.makeWC('account-B');assert.equal((await h.run(patch,other)).ok,true);assert.equal(h.saved.length,2);assert.deepEqual(h.saved.map(v=>v.accountId),['account-A','account-B']);assert.notEqual(h.saved[0].filePath,h.saved[1].filePath);assert.deepEqual(h.network.map(v=>v.id),['account-A','account-B']);
});

test('Dola account guard refusal and invalid owners make no network or filesystem changes',async t=>{
 const guarded=[];const h=await harness(t,{guard:async(ids)=>{guarded.push(ids);throw Error('synthetic busy');}});assert.equal((await h.run()).ok,false);assert.deepEqual(guarded,[['account-A']]);assert.equal(h.network.length,0);assert.deepEqual(await readdir(h.downloads),[]);
 const unowned={getURL:()=> 'https://www.dola.com/chat',session:{fetch:()=>assert.fail('unowned Session must not fetch')}};assert.throws(()=>h.run({},unowned),/本账号/);const stale=h.makeWC('stale');stale.getURL=()=> 'https://example.invalid/chat';assert.throws(()=>h.run({},stale),/本账号/);
 for(const patch of [{url:'http://synthetic-cdn.invalid/video/plain.mp4'},{url:'https://name:password@synthetic-cdn.invalid/a.mp4'},{requestId:'x'},{backupUrl:'file:///C:/fake.mp4'}])assert.throws(()=>h.run(patch));
 assert.equal(isDolaPage('https://www.dola.com/chat'),true);assert.equal(isDolaPage('https://dola.com.evil.invalid'),false);assert.equal(h.network.length,0);
});

test('Dola domain action remains available to an owned custom account without sharing its Session',{timeout:15000},async t=>{
 const h=await harness(t),custom=h.makeWC('owned-custom','custom');const result=await h.run({url:'https://synthetic-cdn.invalid/video/unwatermarked.mp4',confirmedNoWatermark:true},custom);assert.equal(result.ok,true);assert.equal(h.processCalls,0);assert.equal(h.saved[0].accountId,'owned-custom');assert.equal(h.network[0].id,'owned-custom');assert.deepEqual(await readFile(h.saved[0].filePath),bytes);
});

test('Dola redirected HTTPS uses the same Session and validates real video bytes',{timeout:15000},async t=>{
 const h=await harness(t,{network:url=>url.endsWith('/redirect.mp4')?new Response(null,{status:302,headers:{location:'/video/plain.mp4'}}):videoResponse(bytes)});const result=await h.run({url:'https://synthetic-cdn.invalid/redirect.mp4'});assert.equal(result.ok,true);assert.equal(h.processCalls,1);assert.deepEqual(h.network.map(v=>new URL(v.url).pathname),['/redirect.mp4','/video/plain.mp4']);assert.ok(h.network.every(v=>v.id==='account-A'&&v.redirect==='manual'&&v.credentials==='include'));await assertDecodable(h.saved[0].filePath);
});

test('Dola HTTP downgrade and redirect loops fail without saved output',async t=>{
 for(const loop of [false,true]){const h=await harness(t,{network:()=>new Response(null,{status:302,headers:{location:loop?'https://synthetic-cdn.invalid/loop.mp4':'http://synthetic-cdn.invalid/plain.mp4'}})});const result=await h.run();assert.equal(result.ok,false);assert.equal(h.network.length,loop?6:1);assert.deepEqual(await readdir(h.downloads),[]);assert.equal(h.saved.length,0);assert.equal(h.processCalls,0);assert.equal(h.events.some(e=>e.done&&e.ok),false);}
});

test('Dola modified intermediate is retained even after a real successful processing pass',{timeout:15000},async t=>{
 const changed=Buffer.concat([bytes,Buffer.from('owned-test-change')]);const h=await harness(t,{process:async(options,processor)=>{const result=await processor.process(options);await writeFile(options.inputPath,changed);return result;}});assert.equal((await h.run()).ok,true);assert.deepEqual(await readFile(h.input),changed);assert.equal(h.saved.length,1);await assertDecodable(h.saved[0].filePath);
});

test('Dola close aborts a real active FFmpeg operation, retains raw file, and refuses later work',{timeout:25000},async t=>{
 const long=await generate(path.join(directory,'long-synthetic.mp4'),10);let closing,aborted=false,h;h=await harness(t,{network:()=>videoResponse(long),process:(options,processor)=>processor.process({...options,onProgress:value=>{if(value>10&&value<100&&!aborted){aborted=true;closing=h.coordinator.close();}}})});
 const result=await h.run();assert.equal(aborted,true);assert.equal(result.ok,false);assert.equal(result.canceled,true);await closing;assert.equal(h.coordinator.close(),closing);assert.deepEqual(await readFile(h.input),long);assert.equal(h.saved.length,0);assert.equal(h.revealed.length,0);assert.equal((await readdir(h.downloads)).some(n=>n.startsWith('.owb-watermark-')),false);assert.equal(h.events.some(e=>e.done&&e.ok),false);const later=await h.run({requestId:'synthetic-request-later'});assert.equal(later.canceled,true);
});
