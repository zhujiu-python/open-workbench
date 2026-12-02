import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createDoubaoDownloadResolver,buildDoubaoDownloadRequest,parseDoubaoCreationId,parseDoubaoVideoNodeId,parseDoubaoDownloadUrl} from '../electron/doubao-download-resolver.mjs';

const success={homepage:{code:0,data:{children:[{id:'creation-synthetic',name:'我的创作'}]}},node:{data:{children:[{key:'synthetic-vid',id:'node-synthetic'}]}},download:{data:{download_infos:[{main_url:'https://media.invalid/synthetic.mp4?token=synthetic'}]}}};
const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
async function fixture(t,{timeoutMs=1000,maxJsonBytes=2048,verifyOwner=()=>true,respond}={}){
 const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-doubao-resolver-'))),calls=[],entered=gate();let executions=0,aborted=0;
 const server=http.createServer(async(req,res)=>{
  let text='';for await(const chunk of req)text+=chunk;const url=new URL(req.url,'http://localhost');const stage=url.pathname.split('/').at(-1),key={homepage:'homepage',node_info:'node',get_download_info:'download'}[stage];
  calls.push({path:url.pathname,query:Object.fromEntries(url.searchParams),body:JSON.parse(text),sdk:req.headers['x-synthetic-sdk']});entered.resolve();res.on('close',()=>{if(!res.writableEnded)aborted++;});
  if(respond)return respond({key,req,res,calls});res.setHeader('Content-Type','application/json');res.end(JSON.stringify(success[key]));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const account={id:'synthetic_a',platform:'doubao'},owner={href:origin+'/chat/synthetic'},location=new URL(owner.href),context=vm.createContext({URL,TextDecoder,Uint8Array,AbortController,setTimeout,clearTimeout,location,
  fetch:(url,options)=>{const target=new URL(url,origin);assert.equal(target.origin,origin);return fetch(target,{...options,headers:{...options.headers,'X-Synthetic-SDK':'active'}});},
 });vm.runInContext('window=globalThis',context);
 const wc=new EventEmitter();Object.assign(wc,{getURL:()=>location.href,isDestroyed:()=>false,session:{getStoragePath:()=>path.join(directory,'Partitions','owb-account-'+account.id)},executeJavaScript:async source=>{executions++;return structuredClone(await vm.runInContext(source,context));}});
 const resolver=createDoubaoDownloadResolver({dataDir:directory,testOrigins:[origin],verifyOwner,timeoutMs,maxJsonBytes});
 t.after(async()=>{await resolver.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-doubao-resolver-/);await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:50});});
 return{directory,account,owner,wc,location,calls,entered,resolver,executions:()=>executions,aborted:()=>aborted,input:{account,owner,webContents:wc,videoId:'synthetic-vid'}};
}

test('Doubao protocol literals: fixed three requests and strict unique typed response parsing',()=>{
 const q='?aid=497858&device_platform=web&samantha_web=1&use-olympus-account=1&version_code=20800&pkg_type=release_version';
 assert.deepEqual(buildDoubaoDownloadRequest('homepage'),{url:'/samantha/aispace/homepage'+q,method:'POST',body:{}});
 assert.deepEqual(buildDoubaoDownloadRequest('node',{creationId:'c'}),{url:'/samantha/aispace/node_info'+q,method:'POST',body:{node_id:'c',need_full_path:true,size:50,sort_param:{need_sort_config:true,sort_order:1,sort_type:0}}});
 assert.deepEqual(buildDoubaoDownloadRequest('download',{nodeId:'n'}),{url:'/samantha/aispace/get_download_info'+q,method:'POST',body:{requests:[{node_id:'n'}]}});
 assert.equal(parseDoubaoCreationId(success.homepage),'creation-synthetic');assert.equal(parseDoubaoVideoNodeId({data:{children:[{key:123,id:'number-key-node'}]}},'123'),'number-key-node');assert.equal(parseDoubaoDownloadUrl(success.download),'https://media.invalid/synthetic.mp4?token=synthetic');
 for(const payload of [{data:{children:[]}},{data:{children:[{id:'a',name:'我的创作'},{id:'b',name:'我的创作'}]}}])assert.throws(()=>parseDoubaoCreationId(payload),/未找到|多个匹配/);
 assert.throws(()=>parseDoubaoVideoNodeId({data:{children:Array.from({length:51},(_,i)=>({key:String(i),id:String(i)}))}},'50'),{code:'DOUBAO_DOWNLOAD_RESPONSE'});
 assert.throws(()=>parseDoubaoVideoNodeId({data:{children:[{key:'synthetic-vid',id:'a'},{key:'synthetic-vid',id:'b'}]}},'synthetic-vid'),{code:'DOUBAO_DOWNLOAD_AMBIGUOUS'});
 for(const url of ['http://media.invalid/a.mp4','https://user:pass@media.invalid/a.mp4','javascript:alert(1)','https://media.invalid/'+ 'x'.repeat(8192)])assert.throws(()=>parseDoubaoDownloadUrl({data:{download_infos:[{main_url:url}]}}),{code:'DOUBAO_DOWNLOAD_RESPONSE'});
 assert.throws(()=>parseDoubaoCreationId({code:1,message:'synthetic private identity',data:success.homepage.data}),{code:'DOUBAO_DOWNLOAD_API'});
});

test('Local HTTP three-step resolution retains the owned page fetch wrapper and checks owner before/after every response',async t=>{
 let verified=0;const f=await fixture(t,{verifyOwner:()=>{verified++;return true;}});assert.equal(f.executions(),0);assert.equal(f.calls.length,0);
 const result=await f.resolver.resolve(f.input);assert.equal(verified,6);assert.equal(f.calls.length,3);assert.ok(f.calls.every(call=>call.sdk==='active'));assert.deepEqual(f.calls.map(call=>call.body),[{}, {node_id:'creation-synthetic',need_full_path:true,size:50,sort_param:{need_sort_config:true,sort_order:1,sort_type:0}},{requests:[{node_id:'node-synthetic'}]}]);
 assert.deepEqual(result,{url:'https://media.invalid/synthetic.mp4?token=synthetic',method:'doubao-aispace-download-info',source:{kind:'download-info',videoId:'synthetic-vid',path:'/samantha/aispace/get_download_info'},visualWatermarkVerified:false});
 assert.ok(f.calls.every(call=>JSON.stringify(call.query)===JSON.stringify({aid:'497858',device_platform:'web',samantha_web:'1','use-olympus-account':'1',version_code:'20800',pkg_type:'release_version'})));assert.equal(f.wc.listenerCount('did-navigate'),0);assert.equal(f.wc.listenerCount('destroyed'),0);
});

test('Wrong page, wrong/default/foreign partition, nonliteral owner verification and pre-cancel stop before any request',async t=>{
 for(const kind of ['page','foreign','default','callback','callback-object','cancel']){
  const f=await fixture(t,{verifyOwner:()=>kind==='callback'?false:kind==='callback-object'?{verified:true}:true});
  if(kind==='page')f.location.href='https://example.invalid/chat/synthetic';if(kind==='foreign')f.wc.session.getStoragePath=()=>path.join(f.directory,'Partitions','owb-account-other');if(kind==='default')f.wc.session.getStoragePath=()=>f.directory;
  const controller=new AbortController();if(kind==='cancel')controller.abort();await assert.rejects(f.resolver.resolve({...f.input,signal:controller.signal}),{code:kind==='cancel'?'DOUBAO_DOWNLOAD_CANCELLED':'DOUBAO_DOWNLOAD_OWNER'});assert.equal(f.calls.length,0);assert.equal(f.executions(),0);
 }
});

test('Owner loss after a response, ambiguous creation and missing first-50 video stop without extra requests or guesses',async t=>{
 for(const kind of ['owner','ambiguous','missing']){
  let checks=0;const f=await fixture(t,{verifyOwner:()=>++checks!==2||kind!=='owner',respond:({key,res})=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(kind==='ambiguous'&&key==='homepage'?{data:{children:[{id:'a',name:'我的创作'},{id:'b',name:'我的创作'}]}}:kind==='missing'&&key==='node'?{data:{children:Array.from({length:50},(_,i)=>({key:'other-'+i,id:String(i)}))}}:success[key]));}});
  await assert.rejects(f.resolver.resolve(f.input),{code:{owner:'DOUBAO_DOWNLOAD_OWNER',ambiguous:'DOUBAO_DOWNLOAD_AMBIGUOUS',missing:'DOUBAO_DOWNLOAD_NOT_FOUND'}[kind]});assert.equal(f.calls.length,kind==='missing'?2:1);
 }
});

test('API/login/malformed/oversized responses are bounded static errors and never expose response diagnostics',async t=>{
 for(const kind of ['api','login','json','size']){
  const f=await fixture(t,{maxJsonBytes:256,respond:({res})=>{if(kind==='login')res.statusCode=401;res.setHeader('Content-Type','application/json');res.end(kind==='json'?'not JSON synthetic-private':kind==='size'?'x'.repeat(300):JSON.stringify({code:10,message:'synthetic-private',data:{}}));}});
  await assert.rejects(f.resolver.resolve(f.input),error=>{assert.equal(error.code,{api:'DOUBAO_DOWNLOAD_API',login:'DOUBAO_DOWNLOAD_LOGIN',json:'DOUBAO_DOWNLOAD_RESPONSE',size:'DOUBAO_DOWNLOAD_RESPONSE'}[kind]);assert.ok(!error.message.includes('synthetic-private'));return true;});assert.equal(f.calls.length,1);
 }
 const forged=await fixture(t);forged.wc.executeJavaScript=()=>{throw Object.assign(Error('synthetic-private'),{code:'DOUBAO_DOWNLOAD_RESPONSE'});};await assert.rejects(forged.resolver.resolve(forged.input),error=>{assert.equal(error.code,'DOUBAO_DOWNLOAD_NETWORK');assert.ok(!error.message.includes('synthetic-private'));return true;});assert.equal(forged.calls.length,0);
});

test('In-flight cancel, timeout, navigation and close abort the owned read without a second request or automatic retry',async t=>{
 for(const kind of ['cancel','timeout','navigation','close']){
  const f=await fixture(t,{timeoutMs:kind==='timeout'?80:1000,respond:()=>{}}),controller=new AbortController();const pending=f.resolver.resolve({...f.input,signal:controller.signal}),rejected=assert.rejects(pending,{code:kind==='timeout'?'DOUBAO_DOWNLOAD_TIMEOUT':kind==='navigation'?'DOUBAO_DOWNLOAD_OWNER':'DOUBAO_DOWNLOAD_CANCELLED'});await f.entered.promise;
  if(kind==='cancel')controller.abort();if(kind==='navigation')f.wc.emit('did-navigate');if(kind==='close')await f.resolver.close();await rejected;
  for(let attempt=0;attempt<50&&!f.aborted();attempt++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(f.calls.length,1);assert.equal(f.aborted(),1);assert.equal(f.wc.listenerCount('did-navigate'),0);if(kind==='close')await assert.rejects(f.resolver.resolve(f.input),{code:'DOUBAO_DOWNLOAD_CLOSED'});
 }
});
