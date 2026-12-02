import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,mkdir,readFile,writeFile,copyFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createWorkbenchServer} from '../server/index.mjs';
import {createCanvasVideoRuntime} from '../electron/canvas-video-runtime.mjs';
import {createGeneratedVideoProcessing} from '../electron/generated-video-processing.mjs';

const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const pause=()=>new Promise(resolve=>setTimeout(resolve,5));
async function until(predicate,label){const end=Date.now()+5000;while(Date.now()<end){if(await predicate())return;await pause();}assert.fail(label);}
function typedVideoFixture(){const box=(name,data)=>{const header=Buffer.alloc(8);header.writeUInt32BE(data.length+8);header.write(name,4);return Buffer.concat([header,data]);};const handler=Buffer.alloc(20);handler.write('vide',8);return Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0isom','binary')),box('moov',box('trak',box('mdia',box('hdlr',handler))))]);}

test('canceling before a queued asset metadata commit removes only its prewritten upload and retains private Dola originals',{timeout:15000},async t=>{
 const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-publication-cancel-'))),bytes=typedVideoFixture(),prepared=gate(),returnPrepared=gate(),storeEntered=gate(),releaseStore=gate();
 let web,video,media,processing,releaseOptions,releaseResult,submitted=0,downloaded=0,inputPath,outputPath;
 t.after(async()=>{returnPrepared.resolve();releaseStore.resolve();try{await web?.close();await processing?.close();}finally{assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-publication-cancel-/);await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:50});}});
 // File protocol is real; a copy isolates this publication boundary from the
 // independently tested FFmpeg algorithm. No webpage, model or external fetch.
 processing=createGeneratedVideoProcessing({dataDir:directory,processVideo:async options=>{inputPath=options.inputPath;outputPath=path.join(options.outputDirectory,'synthetic-output.mp4');await copyFile(inputPath,outputPath);return{outputPath,mime:'video/mp4'};}});
 const runtime=()=>video??=createCanvasVideoRuntime({dataDir:directory,getAccounts:()=>web.store.snapshot().accounts,
  driver:{supports:()=>true,prepare:async()=>({key:'synthetic-owned-result'}),preflight:async()=>({ready:true}),submit:async()=>{submitted++;},read:async p=>({ownerKey:p.owner.key,state:'succeeded',videoUrl:'https://synthetic.invalid/result.mp4'})},
  acquireOwnedAccountView:async account=>({getURL:()=> 'https://www.dola.com/chat/',isDestroyed:()=>false,session:{getStoragePath:()=>path.join(directory,'Partitions','owb-account-'+account.id)},executeJavaScript:async()=>assert.fail('No webpage may execute in this Node contract test')}),
  withAccountGuard:async(_account,operation)=>operation(),saveResult:input=>media.saveResult(input),pollIntervalMs:10,commandTimeoutMs:100,
 });
 const desktop={configureCanvasVideoMedia:handlers=>{media=handlers;},fetchAccountMedia:async()=>{downloaded++;return new Response(bytes,{headers:{'Content-Type':'video/mp4'}});},prepareGeneratedVideo:async input=>{const result=await processing.prepare(input);prepared.resolve();await returnPrepared.promise;return{...result,release:async options=>{releaseOptions=options;releaseResult=await result.release(options);return releaseResult;}};},canvasVideoAction:async(action,input)=>(await runtime())[action](input),closeCanvasVideo:async()=>{if(video)await(await video).close();}};
 web=await createWorkbenchServer({dataDir:directory,port:0,desktop});
 const call=async(route,method='GET',body)=>{const response=await fetch(web.url+'/api'+route,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});assert.equal(response.ok,true,route);return response.json();};
 const account=await call('/accounts','POST',{platform:'dola',name:'Synthetic publication fence'}),board=await call('/boards','POST',{version:2,title:'Synthetic publication fence',nodes:[{id:'result',type:'config',title:'result',x:0,y:0,width:340,height:240,config:{mode:'video',platform:'dola',model:'seedance2.0fast',generationMode:'chat',duration:5,ratio:'16:9',prompt:'Synthetic local fixture',accountId:account.id}}],edges:[]});
 const uploads=path.join(directory,'uploads'),unrelated=path.join(uploads,'unrelated-fixture.txt');await mkdir(uploads,{recursive:true});await writeFile(unrelated,'keep unrelated owned fixture');
 const input={canvasId:board.id,nodeId:'result',requestId:'queued-publication',kind:'video',platform:'dola',model:'seedance2.0fast',generationMode:'chat',duration:5,ratio:'16:9',prompt:'Synthetic local fixture',accountId:account.id},job=await call('/canvas/generations','POST',input);await prepared.promise;
 const blocking=web.store.update(async()=>{storeEntered.resolve();await releaseStore.promise;});await storeEntered.promise;const blockedTail=web.store.chain;returnPrepared.resolve();
 // A different tail proves saveUpload has joined the real Store queue; it
 // cannot run its mutator or publish metadata until the earlier gate releases.
 await until(async()=>web.store.chain!==blockedTail&&(await readdir(uploads)).filter(name=>name!=='unrelated-fixture.txt').length===1,'prewritten upload must be queued behind the metadata gate');
 const coords={canvasId:input.canvasId,nodeId:input.nodeId,requestId:input.requestId},cancelled=await call('/canvas/generations/'+job.taskId+'/cancel','POST',coords);assert.equal(cancelled.cancelled,true);assert.equal(web.store.snapshot().assets.length,0);releaseStore.resolve();await blocking;
 await until(()=>releaseResult!==undefined,'the rejected metadata write must release its prepared result');
 const result=(await runtime()).peek(coords);assert.equal(result.status,'cancelled');assert.equal(result.alreadySubmitted,true);assert.deepEqual(result.results,[]);assert.equal(submitted,1);assert.equal(downloaded,1);
 assert.equal((await call('/state')).assets.length,0);assert.deepEqual(releaseOptions,{committed:false});assert.deepEqual(releaseResult,{cleaned:false,retained:true});
 assert.deepEqual(await readdir(uploads),['unrelated-fixture.txt']);assert.equal(await readFile(unrelated,'utf8'),'keep unrelated owned fixture');assert.deepEqual(await readFile(inputPath),bytes);assert.deepEqual(await readFile(outputPath),bytes);
});
