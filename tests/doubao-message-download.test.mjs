import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createDoubaoDownloadResolver,buildDoubaoDownloadRequest,parseDoubaoMessageNodeId,parseDoubaoDownloadUrl} from '../electron/doubao-download-resolver.mjs';
import {readOwnedDoubaoVideoIdentity} from '../electron/doubao-video-identity.mjs';

const mid='8123456789012345678',nid='9234567890123456789',messagePath='/samantha/aispace/message_node_info',downloadPath='/samantha/aispace/get_download_info';
const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
async function fixture(t,{respond,entries=()=>[],verifyOwner=()=>true}={}){
 const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-message-download-'))),calls=[],options=[],entered=gate();let sdkCalls=0,aborted=0;
 const site=http.createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;const url=new URL(req.url,'http://localhost'),body=JSON.parse(raw);calls.push({path:url.pathname,query:url.search,body,agw:req.headers['agw-js-conv'],sdk:req.headers['x-owned-sdk']});entered.resolve();res.on('close',()=>{if(!res.writableEnded)aborted++;});if(respond)return respond({req,res,calls,url,body});res.setHeader('Content-Type','application/json');res.end(JSON.stringify(url.pathname===messagePath?{code:0,data:{items:[{message_id:Number(mid),message_id_str:mid,node_id:Number(nid),node_id_str:nid}]}}:{code:0,data:{download_infos:[{main_url:'',mainUrl:'https://media.invalid/message.mp4'}]}}));});
 await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+site.address().port,location=new URL(origin+'/chat/synthetic?fixture=owned'),account={id:'synthetic_message',platform:'doubao'},owner={href:location.href,resultMessageId:mid};
 const context=vm.createContext({URL,TextDecoder,Uint8Array,AbortController,setTimeout,clearTimeout,location,performance:{getEntriesByType:type=>{assert.equal(type,'resource');return entries(origin);}},fetch:(url,input)=>{sdkCalls++;const target=new URL(url,origin);assert.equal(target.origin,origin);options.push({credentials:input.credentials,referrer:input.referrer,headers:input.headers});return fetch(target,{...input,headers:{...input.headers,'X-Owned-SDK':'retained'}});}});vm.runInContext('window=globalThis',context);
 const wc=new EventEmitter();Object.assign(wc,{getURL:()=>location.href,isDestroyed:()=>false,session:{getStoragePath:()=>path.join(directory,'Partitions','owb-account-'+account.id)},executeJavaScript:async source=>structuredClone(await vm.runInContext(source,context))});
 const resolver=createDoubaoDownloadResolver({dataDir:directory,testOrigins:[origin],verifyOwner,timeoutMs:1000});
 t.after(async()=>{await resolver.close();site.closeAllConnections();await new Promise(resolve=>site.close(resolve));assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-message-download-/);await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:50});});
 return{resolver,calls,options,origin,owner,wc,entered,sdkCalls:()=>sdkCalls,aborted:()=>aborted,input:{account,owner,webContents:wc,messageId:mid,videoId:''}};
}

test('Message request keeps original 18/19-digit strings while numeric compatibility fields are never identity evidence',()=>{
 for(const messageId of ['812345678901234567','8123456789012345678']){
  const request=buildDoubaoDownloadRequest('message',{messageId});assert.deepEqual(request,{url:messagePath,method:'POST',body:{message_ids:[Number(messageId)],message_ids_str:[messageId]}});
  assert.notEqual(String(request.body.message_ids[0]),messageId);assert.equal(JSON.parse(JSON.stringify(request.body)).message_ids_str[0],messageId);
  const nodeId=messageId==='812345678901234567'?'923456789012345678':nid;
  assert.equal(parseDoubaoMessageNodeId({data:{records:[{message_id:Number(messageId),message_id_str:messageId,node_id:Number(nodeId),node_id_str:nodeId}]}},messageId),nodeId);
  assert.equal(parseDoubaoMessageNodeId({data:{records:[{messageId:Number(messageId),messageIdStr:messageId,nodeId:Number(nodeId),nodeIdStr:nodeId}]}},messageId),nodeId);
 }
 for(const value of [12345678,'1234567','1'.repeat(21),'81234567a',' 81234567'])assert.throws(()=>buildDoubaoDownloadRequest('message',{messageId:value}),{code:'DOUBAO_DOWNLOAD_INPUT'});
 assert.throws(()=>parseDoubaoMessageNodeId({data:{message_id:Number(mid),node_id_str:nid}},mid),{code:'DOUBAO_DOWNLOAD_OWNER'});
 assert.throws(()=>parseDoubaoMessageNodeId({data:{message_id_str:mid,node_id:Number(nid)}},mid),{code:'DOUBAO_DOWNLOAD_RESPONSE'});
 assert.throws(()=>parseDoubaoMessageNodeId({data:{message_id:Number(mid),message_id_str:mid.slice(0,-1)+'9',node_id_str:nid}},mid),{code:'DOUBAO_DOWNLOAD_OWNER'});
 assert.throws(()=>parseDoubaoMessageNodeId({data:{message_id_str:mid,nodes:[{node_id_str:nid},{nodeIdStr:nid.slice(0,-1)+'8'}]}},mid),{code:'DOUBAO_DOWNLOAD_AMBIGUOUS'});
 for(const key of ['node_id','nodeId','node_id_str','nodeIdStr'])assert.equal(parseDoubaoMessageNodeId({data:{message_id_str:mid,[key]:'12345678'}},mid),'12345678');
 for(const invalid of ['1234567','x12345678','1'.repeat(21)])assert.throws(()=>parseDoubaoMessageNodeId({data:{message_id_str:mid,node_id_str:invalid}},mid),{code:'DOUBAO_DOWNLOAD_RESPONSE'});
 assert.equal(parseDoubaoMessageNodeId({data:{message_id_str:mid,node_id_str:nid,nodeIdStr:nid}},mid),nid);
 assert.throws(()=>parseDoubaoMessageNodeId({data:{message_id_str:mid,node_id:Number(nid)+4096,node_id_str:nid}},mid),{code:'DOUBAO_DOWNLOAD_RESPONSE'});
 assert.equal(parseDoubaoDownloadUrl({data:{download_infos:[{main_url:'',mainUrl:'https://media.invalid/alias.mp4'}]}}),'https://media.invalid/alias.mp4');
});

test('IDless message path uses exactly two owned page requests, exact node string and mainUrl alias',async t=>{
 let checked=0;const f=await fixture(t,{verifyOwner:input=>{checked++;assert.equal(input.messageId,mid);assert.equal(input.videoId,'');return true;}}),result=await f.resolver.resolve(f.input);
 assert.equal(checked,4);assert.equal(f.sdkCalls(),2);assert.deepEqual(f.calls.map(call=>call.path),[messagePath,downloadPath]);assert.deepEqual(f.calls[0].body,{message_ids:[Number(mid)],message_ids_str:[mid]});assert.deepEqual(f.calls[1].body,{requests:[{node_id:nid}]});assert.ok(f.calls.every(call=>call.agw==='str'&&call.sdk==='retained'&&call.query===''));
 assert.ok(f.options.every(value=>value.credentials==='include'&&value.referrer===f.owner.href));assert.equal(result.url,'https://media.invalid/message.mp4');assert.equal(result.source.messageId,mid);assert.equal(result.source.videoId,'');assert.equal(result.visualWatermarkVerified,false);
});

test('Observed query selection prefers exact path, then recent same-origin Samantha, then no query, without generating auth fields',async t=>{
 for(const mode of ['exact','samantha','empty']){
  const f=await fixture(t,{entries:origin=>mode==='exact'?[{name:origin+messagePath+'?observed=message%20exact&keep=%2F'},{name:origin+downloadPath+'?observed=download'},{name:origin+'/samantha/newer?observed=recent'},{name:'https://foreign.invalid'+messagePath+'?foreign=blocked'},{name:origin.replace('http://','http://user:pass@')+messagePath+'?credentials=blocked'}]:mode==='samantha'?[{name:origin+'/samantha/old?observed=old'},{name:origin+'/other?not=samantha'},{name:origin+'/samantha/recent?observed=latest'}]:[]});
  await f.resolver.resolve(f.input);assert.deepEqual(f.calls.map(value=>value.query),mode==='exact'?['?observed=message%20exact&keep=%2F','?observed=download']:mode==='samantha'?['?observed=latest','?observed=latest']:['','']);
 }
});

test('Only an absent node with a provided VID enters legacy three-step lookup; foreign/ambiguous/API error never does',async t=>{
 for(const kind of ['missing','foreign','two','api']){
  const f=await fixture(t,{respond:({url,res})=>{let data;
   if(url.pathname===messagePath)data=kind==='missing'?{data:{}}:kind==='foreign'?{data:{message_id_str:mid.slice(0,-1)+'9',node_id_str:nid}}:kind==='two'?{data:{nodes:[{node_id:nid},{node_id:nid.slice(0,-1)+'8'}]}}:{code:7,message:'synthetic-private',data:{}};
   else if(url.pathname.endsWith('/homepage'))data={data:{children:[{name:'我的创作',id:'creation'}]}};
   else if(url.pathname.endsWith('/node_info'))data={data:{children:[{key:'legacy-vid',id:'legacy-node'}]}};
   else data={data:{download_infos:[{main_url:'https://media.invalid/legacy.mp4'}]}};res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));}});
  if(kind==='missing'){assert.equal((await f.resolver.resolve({...f.input,videoId:'legacy-vid'})).url,'https://media.invalid/legacy.mp4');assert.deepEqual(f.calls.map(call=>call.path),[messagePath,'/samantha/aispace/homepage','/samantha/aispace/node_info',downloadPath]);assert.equal(f.calls[0].query,'');assert.ok(f.calls.slice(1).every(call=>call.query.includes('aid=497858')));}
  else{await assert.rejects(f.resolver.resolve({...f.input,videoId:'legacy-vid'}),{code:'DOUBAO_DOWNLOAD_'+{foreign:'OWNER',two:'AMBIGUOUS',api:'API'}[kind]});assert.equal(f.calls.length,1);}
 }
 const absent=await fixture(t,{respond:({res})=>res.end('{"data":{}}')});await assert.rejects(absent.resolver.resolve(absent.input),{code:'DOUBAO_DOWNLOAD_NOT_FOUND'});assert.equal(absent.calls.length,1);
});

test('Wrong message owner and non-string message identifiers are rejected before fetch; cancel never advances past message lookup',async t=>{
 const wrong=await fixture(t);await assert.rejects(wrong.resolver.resolve({...wrong.input,owner:{...wrong.owner,resultMessageId:'8123456789012345679'}}),{code:'DOUBAO_DOWNLOAD_OWNER'});assert.equal(wrong.calls.length,0);
 for(const invalid of [12345678,null,{},['12345678']]){const number=await fixture(t);await assert.rejects(number.resolver.resolve({...number.input,messageId:invalid,owner:{...number.owner,resultMessageId:'12345678'}}),{code:'DOUBAO_DOWNLOAD_INPUT'});assert.equal(number.calls.length,0);}
 const f=await fixture(t,{respond:()=>{}}),controller=new AbortController(),pending=f.resolver.resolve({...f.input,signal:controller.signal}),rejected=assert.rejects(pending,{code:'DOUBAO_DOWNLOAD_CANCELLED'});await f.entered.promise;controller.abort(Error('synthetic-private'));await rejected;for(let n=0;n<50&&!f.aborted();n++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(f.aborted(),1);assert.deepEqual(f.calls.map(call=>call.path),[messagePath]);
});

function identityFixture(kind){
 const url='https://media.invalid/owned.mp4',href='https://www.doubao.com/chat/100001?fixture=owned',video={src:url,currentSrc:'',querySelector:()=>null,getBoundingClientRect:()=>({width:240,height:140})};
 const html={},body={parentElement:html},selected={parentElement:body,getAttribute:key=>key==='data-message-id'?mid:null,getBoundingClientRect:()=>({width:300,height:160}),querySelectorAll:selector=>selector==='video'?[video]:[],contains:node=>node===video};
 if(kind!=='dom-only')selected.__reactProps$fixture={message:{message_id:kind==='foreign'?mid.slice(0,-1)+'9':mid,content_block:[{content:{creation_block:{creations:[{video:{}}]}}}]}};
 if(kind==='snapshot')delete selected.__reactProps$fixture;
 const snapshot={getAttribute:()=>JSON.stringify({shareInfo:JSON.stringify({data:{message_snapshot:{message_list:[{message_id:mid,content_block:[{content:{creation_block:{creations:[{video:{}}]}}}]}]}}})}),textContent:''};
 const document={documentElement:html,querySelectorAll:selector=>selector==='[data-message-id],[data-message_id]'?kind==='duplicate'?[selected,{...selected}]:[selected]:kind==='snapshot'?[snapshot]:[]};
 const input={messageId:mid,videoUrl:url,expectedHref:href},context={URL,location:new URL(href),document,getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'}),atob};return{input,context};
}
test('Message-only identity needs positive exact React/snapshot metadata, a unique visible owner and explicit opt-in',()=>{
 for(const kind of ['normal','snapshot','dom-only','foreign','duplicate']){
  const f=identityFixture(kind),run=extra=>vm.runInNewContext('('+readOwnedDoubaoVideoIdentity.toString()+')('+JSON.stringify({...f.input,...extra})+')',f.context);
  assert.equal(run().ok,false,kind+' must not change the default VID requirement');const result=run({allowMessageOnly:true});assert.equal(result.ok,['normal','snapshot'].includes(kind),kind);if(result.ok){assert.equal(result.messageId,mid);assert.equal(result.videoId,'');assert.equal(run({allowMessageOnly:true,expectedVideoId:'previous-owned-vid'}).ok,false,'message-only recovery cannot discard an existing VID binding');}
 }
});
