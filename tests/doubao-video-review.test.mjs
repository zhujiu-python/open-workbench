import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createDoubaoOriginalVideo} from '../electron/doubao-original-video.mjs';
import {createChatVideoDriver} from '../electron/chat-video-driver.mjs';

const gate=()=>{let resolve;return{promise:new Promise(done=>resolve=done),resolve:()=>resolve()};};
function initialIdentity(timeout=1000){
 const entered=gate(),account={id:'synthetic',platform:'doubao'},wc={isDestroyed:()=>false,executeJavaScript:()=>{entered.resolve();return new Promise(()=>{});}};
 const resolver=createDoubaoOriginalVideo({dataDir:path.resolve(os.tmpdir(),'owb-review-unused'),getOwner:()=>account,identityTimeoutMs:timeout});
 return{entered,resolver,input:{account,webContents:wc,owner:{resultMessageId:'synthetic-result',href:'https://www.doubao.com/chat/100001'},videoUrl:'https://synthetic-cdn.invalid/result.mp4'}};
}
test('Original resolver abort settles even when the first owned executeJavaScript never responds',{timeout:2000},async()=>{
 const f=initialIdentity(),controller=new AbortController();try{const pending=f.resolver.resolve({...f.input,signal:controller.signal}),rejected=assert.rejects(pending,{code:'DOUBAO_DOWNLOAD_CANCELLED'});await f.entered.promise;controller.abort();await rejected;}finally{await f.resolver.close();}
});
test('Original resolver close cancels and waits for initial identity work without a late success',{timeout:2000},async()=>{
 const f=initialIdentity();const pending=f.resolver.resolve(f.input),rejected=assert.rejects(pending,{code:'DOUBAO_DOWNLOAD_CANCELLED'});await f.entered.promise;const closing=f.resolver.close();assert.equal(f.resolver.close(),closing);await closing;await rejected;await assert.rejects(f.resolver.resolve(f.input),{code:'DOUBAO_DOWNLOAD_CLOSED'});
});
test('Original resolver bounds a stalled initial identity independently of webpage command timeout',{timeout:2000},async()=>{
 const f=initialIdentity(25);try{await assert.rejects(f.resolver.resolve(f.input),{code:'DOUBAO_DOWNLOAD_TIMEOUT'});}finally{await f.resolver.close();}
});

async function preparedChat(resolveOriginalVideo){
 const base='https://www.doubao.com/chat/',prompt='Synthetic review prompt';let href=base;
 let observed={state:'running',href:base+'100001',conversationId:'100001',userMessageId:'synthetic-user',videos:[{url:'https://synthetic-cdn.invalid/result.mp4',messageId:'synthetic-result'}]};
 const wc={getURL:()=>href,isDestroyed:()=>false,loadURL:async value=>{href=value;},sendInputEvent:()=>{},executeJavaScript:async script=>{
  const value=JSON.parse(script.slice(script.lastIndexOf(')(')+2,-1));
  switch(value.action){case'active-scope':return{key:''};case'snapshot':return{href:base,conversationId:'',documentEpoch:1,media:[],messageIds:[],attachments:[]};case'mode':case'model':case'params-menu':return{ready:true};case'slider-focus':return{seconds:5,minimum:5,maximum:15};case'params-read':return{expanded:false,modelMatches:true,duration:5,ratio:'16:9'};case'editor-focus':return{current:prompt};case'editor-read':return{matches:true};case'read':return observed;default:return{ready:true};}
 }};
 const driver=createChatVideoDriver({resolveOriginalVideo}),context={account:{id:'synthetic',platform:'doubao'},taskId:'synthetic-task',request:{kind:'video',generationMode:'chat',platform:'doubao',model:'seedance2.0fast',duration:5,ratio:'16:9',prompt,canvasId:'synthetic-canvas',nodeId:'synthetic-node',requestId:'synthetic-request',references:[]},webContents:wc,approvedReferences:[],signal:new AbortController().signal,deadline:Date.now()+10000};
 context.owner=await driver.prepare(context);
 return{driver,context,observe:value=>{observed={...observed,...value};},atConversation:()=>{href=base+'100001';}};
}
test('Different result messages sharing one playback URL remain ambiguous before original resolution',async()=>{
 let calls=0;const f=await preparedChat(async()=>{calls++;return{url:'https://synthetic-cdn.invalid/original.mp4'};});
 f.observe({videos:[{url:'https://synthetic-cdn.invalid/shared.mp4',messageId:'result-one'},{url:'https://synthetic-cdn.invalid/shared.mp4',messageId:'result-two'}]});
 const result=await f.driver.read(f.context);assert.equal(result.state,'blocked');assert.match(result.reason,/多个/);assert.equal(calls,0);assert.equal(result.owner.resultMessageId,undefined);
});
test('An original-resolution failure retains the precise result lock for readonly driver restart',async()=>{
 const f=await preparedChat(async()=>{throw Object.assign(Error('Synthetic metadata unavailable'),{code:'DOUBAO_DOWNLOAD_OWNER'});});
 const blocked=await f.driver.read(f.context);assert.equal(blocked.state,'blocked');assert.equal(blocked.owner.resultMessageId,'synthetic-result');assert.equal(blocked.owner.conversationId,'100001');assert.equal(blocked.reason,'Synthetic metadata unavailable');
 f.context.owner=JSON.parse(JSON.stringify(blocked.owner));f.atConversation();let calls=0;
 const restart=createChatVideoDriver({resolveOriginalVideo:async input=>{calls++;assert.equal(input.owner.resultMessageId,'synthetic-result');return{url:'https://synthetic-cdn.invalid/original.mp4',source:{videoId:'synthetic-vid'}};}});
 f.observe({videos:[{url:'https://synthetic-cdn.invalid/foreign.mp4',messageId:'foreign-result'}]});assert.notEqual((await restart.read(f.context)).state,'succeeded');assert.equal(calls,0);
 f.observe({videos:[{url:'https://synthetic-cdn.invalid/result.mp4',messageId:'synthetic-result'}]});const recovered=await restart.read(f.context);assert.equal(recovered.state,'succeeded');assert.equal(recovered.owner.resultVideoId,'synthetic-vid');assert.equal(calls,1);
});
