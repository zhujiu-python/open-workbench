// Independently implemented protocol adapter. The referenced third-party source
// is evidence for request/response fields, not code included in this module.
import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

const query='aid=497858&device_platform=web&samantha_web=1&use-olympus-account=1&version_code=20800&pkg_type=release_version';
const paths=Object.freeze({homepage:'/samantha/aispace/homepage',node:'/samantha/aispace/node_info',message:'/samantha/aispace/message_node_info',download:'/samantha/aispace/get_download_info'});
const messages={INPUT:'视频下载解析参数无效。',OWNER:'原视频所属账号或网页已无法确认，已停止解析。',AMBIGUOUS:'视频下载记录存在多个匹配，已停止解析。',NOT_FOUND:'当前返回的创作记录内未找到唯一匹配，未猜测或翻页。',RESPONSE:'视频下载接口返回格式无效或超过大小限制。',API:'视频下载接口未接受请求，请先在原网页核对状态。',LOGIN:'视频下载接口需要登录或当前账号没有访问权限。',NETWORK:'视频下载地址解析未完成，请检查原账号网页网络。',CANCELLED:'已停止视频下载地址解析。',TIMEOUT:'视频下载地址解析超时，未自动重试。',CLOSED:'视频下载解析服务已关闭。'};
const ownFailures=new WeakSet();
function failure(code){const error=Object.assign(new Error(messages[code]),{code:'DOUBAO_DOWNLOAD_'+code});ownFailures.add(error);return error;}
function object(value){return Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null));}
function identifier(value){if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)value=String(value);if(typeof value!=='string'||value.length<1||value.length>200||/[\s\x00-\x1f\x7f]/u.test(value))throw failure('INPUT');return value;}
function data(payload){
 if(!object(payload))throw failure('RESPONSE');
 for(const key of ['code','status_code'])if(Object.hasOwn(payload,key)&&![0,'0'].includes(payload[key]))throw failure('API');
 if(!Object.hasOwn(payload,'data')||!object(payload.data))throw failure('RESPONSE');return payload.data;
}
function children(payload,max){const value=data(payload).children;if(!Array.isArray(value)||value.length>max||value.some(item=>!object(item)))throw failure('RESPONSE');return value;}
function unique(values){if(values.length>1)throw failure('AMBIGUOUS');if(values.length!==1)throw failure('NOT_FOUND');return values[0];}
function responseId(value){try{return identifier(value);}catch{throw failure('RESPONSE');}}

export const DOUBAO_DOWNLOAD_PROTOCOL=Object.freeze({method:'doubao-aispace-download-info',paths,query,version:'20800',maxNodeChildren:50,visualWatermarkVerified:false});
export function buildDoubaoDownloadRequest(stage,{creationId,nodeId,messageId}={}){
 if(!Object.hasOwn(paths,stage))throw failure('INPUT');let body={};
 if(stage==='node')body={node_id:identifier(creationId),need_full_path:true,size:50,sort_param:{need_sort_config:true,sort_order:1,sort_type:0}};
 if(stage==='download')body={requests:[{node_id:identifier(nodeId)}]};
 if(stage==='message'){if(typeof messageId!=='string'||!/^\d{8,20}$/.test(messageId))throw failure('INPUT');body={message_ids:[Number(messageId)],message_ids_str:[messageId]};}
 return{url:paths[stage]+(stage==='message'?'':'?'+query),method:'POST',body};
}
export function parseDoubaoCreationId(payload){return responseId(unique(children(payload,1000).filter(item=>item.name==='我的创作')).id);}
export function parseDoubaoVideoNodeId(payload,videoId){const id=identifier(videoId);return responseId(unique(children(payload,50).filter(item=>(typeof item.key==='string'||Number.isSafeInteger(item.key))&&String(item.key)===id)).id);}
export function parseDoubaoMessageNodeId(payload,messageId){
 if(typeof messageId!=='string'||!/^\d{8,20}$/.test(messageId))throw failure('INPUT');
 const found=new Set(),seen=new WeakSet();let visited=0;
 function visit(value,depth=0){if(value==null||typeof value!=='object')return;if(++visited>4000||depth>14)throw failure('RESPONSE');if(seen.has(value))return;seen.add(value);if(!Array.isArray(value)&&!object(value))throw failure('RESPONSE');
  const exactMessage=['message_id_str','messageIdStr'].filter(key=>Object.hasOwn(value,key));for(const key of exactMessage)if(value[key]!==messageId)throw failure('OWNER');
  for(const key of ['message_id','messageId'])if(Object.hasOwn(value,key)){const raw=value[key];if(typeof raw==='number'&&!Number.isSafeInteger(raw)){if(!exactMessage.length||raw!==Number(messageId))throw failure('OWNER');}else if(String(raw)!==messageId)throw failure('OWNER');}
  const exactNodes=['node_id_str','nodeIdStr'].filter(key=>Object.hasOwn(value,key)).map(key=>value[key]);for(const id of exactNodes)if(typeof id!=='string'||!/^\d{8,20}$/.test(id))throw failure('RESPONSE');
  const entries=Object.entries(value);if(entries.length>200)throw failure('RESPONSE');for(const[key,child]of entries){if(['node_id','nodeId','node_id_str','nodeIdStr'].includes(key)){if(typeof child==='number'&&!Number.isSafeInteger(child)){if(!exactNodes.some(id=>Number(id)===child))throw failure('RESPONSE');continue;}const id=typeof child==='string'?child:typeof child==='number'&&Number.isSafeInteger(child)?String(child):'';if(!/^\d{8,20}$/.test(id))throw failure('RESPONSE');found.add(id);if(found.size>1)throw failure('AMBIGUOUS');}else if(child&&typeof child==='object')visit(child,depth+1);}
 }
 visit(data(payload));return unique([...found]);
}
export function parseDoubaoDownloadUrl(payload){
 const infos=data(payload).download_infos;if(!Array.isArray(infos)||infos.length!==1||!object(infos[0]))throw failure(infos?.length>1?'AMBIGUOUS':'RESPONSE');
 const raw=infos[0].main_url||infos[0].mainUrl;let url;try{if(typeof raw!=='string'||raw.length>8192||/[\x00-\x20\x7f]/.test(raw))throw Error();url=new URL(raw);if(url.protocol!=='https:'||url.username||url.password)throw Error();}catch{throw failure('RESPONSE');}return url.href;
}
async function futureRealpath(value){let current=path.resolve(value);const suffix=[];for(;;){try{return path.join(await realpath(current),...suffix.reverse());}catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;const parent=path.dirname(current);if(parent===current)throw error;suffix.push(path.basename(current));current=parent;}}}
function testOrigins(values){if(!Array.isArray(values)||values.length>10)throw failure('INPUT');return values.map(value=>{let url;try{url=new URL(value);if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.origin!==value)throw Error();}catch{throw failure('INPUT');}return url.origin;});}

// Executes in the already-owned main-world page so its ordinary fetch/SDK
// wrapper remains in use. Only bounded JSON is returned to main; no headers,
// Cookie values, identities or response diagnostics leave the page.
async function fetchInPage(input){
 const allowed=new Set(input.origins),native=location.protocol==='https:'&&['www.doubao.com','doubao.com'].includes(location.hostname);
 if(location.href!==input.href||!/^\/chat(?:\/|$)/.test(location.pathname)||!native&&!allowed.has(location.origin))return{error:'OWNER'};
 let target=new URL(input.request.url,location.href);const expected=['/samantha/aispace/homepage','/samantha/aispace/node_info','/samantha/aispace/message_node_info','/samantha/aispace/get_download_info'];
 if(target.origin!==location.origin||!expected.includes(target.pathname)||input.request.method!=='POST')return{error:'OWNER'};
 if(input.request.observedQuery){const path=target.pathname;let samePath,samantha;try{for(const entry of [...performance.getEntriesByType('resource')].slice(-1000).reverse()){if(typeof entry.name!=='string'||entry.name.length>8192)continue;let url;try{url=new URL(entry.name);}catch{continue;}if(url.origin!==location.origin||url.username||url.password)continue;if(url.pathname===path){samePath=url;break;}if(!samantha&&url.pathname.startsWith('/samantha/'))samantha=url;}}catch{}target=samePath||samantha||new URL(path,location.origin);target.pathname=path;target.hash='';}
 const key=Symbol.for('open-workbench.doubaoDownloadRequests.v1');let pending=window[key];
 if(pending!==undefined&&!(pending instanceof Map))return{error:'OWNER'};
 if(!pending){pending=new Map();Object.defineProperty(window,key,{value:pending,configurable:true});}
 if(pending.has(input.token))return{error:'OWNER'};
 const controller=new AbortController();pending.set(input.token,controller);const timer=setTimeout(()=>controller.abort(),input.remainingMs);
 try{
  const response=await globalThis.fetch(target.pathname+target.search,{method:'POST',headers:{'Accept':'application/json','Content-Type':'application/json',...(input.request.observedQuery?{'agw-js-conv':'str'}:{})},body:JSON.stringify(input.request.body),credentials:'include',referrer:location.href,redirect:'error',signal:controller.signal});
  if(response.status===401||response.status===403)return{error:'LOGIN'};
  if(!response.ok)return{error:'API'};
  if(response.redirected||response.url&&new URL(response.url).origin!==location.origin)return{error:'OWNER'};
  if(Number(response.headers.get('content-length')||0)>input.maxBytes)return{error:'RESPONSE'};
  const reader=response.body?.getReader();if(!reader)return{error:'RESPONSE'};let length=0;const parts=[];
  for(;;){const result=await reader.read();if(result.done)break;length+=result.value.byteLength;if(length>input.maxBytes){await reader.cancel();return{error:'RESPONSE'};}parts.push(result.value);}
  const bytes=new Uint8Array(length);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
  if(location.href!==input.href)return{error:'OWNER'};
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return{error:'RESPONSE'};}return{text};
 }catch{return{error:controller.signal.aborted?'CANCELLED':'NETWORK'};}
 finally{clearTimeout(timer);pending.delete(input.token);}
}
function abortInPage(token){window[Symbol.for('open-workbench.doubaoDownloadRequests.v1')]?.get(token)?.abort();}
function abortable(promise,signal,onAbort,error){
 return new Promise((resolve,reject)=>{
  let done=false;const finish=(fn,value)=>{if(done)return;done=true;signal.removeEventListener('abort',stop);fn(value);};
  const stop=()=>{try{onAbort?.();}catch{}finish(reject,error());};
  Promise.resolve(promise).then(value=>finish(resolve,value),()=>finish(reject,failure('NETWORK')));
  if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
 });
}

export function createDoubaoDownloadResolver({dataDir,verifyOwner,testOrigins:origins=[],timeoutMs=15000,maxJsonBytes=2*1024*1024}={}){
 if(typeof dataDir!=='string'||!path.isAbsolute(dataDir)||verifyOwner!==undefined&&typeof verifyOwner!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<20||timeoutMs>60000||!Number.isInteger(maxJsonBytes)||maxJsonBytes<256||maxJsonBytes>4*1024*1024)throw failure('INPUT');
 const allowed=testOrigins(origins),active=new Set();let canonicalRoot,closed=false,closing;
 const canonical=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
 async function run({account,webContents:wc,owner,videoId,messageId='',signal:external},operation){
  if(!object(account)||account.platform!=='doubao'||!/^[A-Za-z0-9_-]{1,100}$/.test(account.id)||!object(owner)||typeof owner.href!=='string'||owner.href.length>8192||!wc||typeof wc.getURL!=='function'||typeof wc.executeJavaScript!=='function'||typeof wc.session?.getStoragePath!=='function'||external!==undefined&&!(external instanceof AbortSignal))throw failure('INPUT');
  if(typeof messageId!=='string')throw failure('INPUT');
  const mid=messageId?identifier(messageId):'',vid=videoId?identifier(videoId):'';if(mid&&!/^\d{8,20}$/.test(mid)||!mid&&!vid)throw failure('INPUT');
  if(mid&&owner.resultMessageId!==mid)throw failure('OWNER');
  const signal=external?AbortSignal.any([external,operation.controller.signal]):operation.controller.signal,deadline=Date.now()+timeoutMs;let timedOut=false,ownerChanged=false;
  const error=()=>failure(ownerChanged?'OWNER':timedOut?'TIMEOUT':'CANCELLED'),check=()=>{if(signal.aborted)throw error();};
  const timer=setTimeout(()=>{timedOut=true;operation.controller.abort();},timeoutMs);
  const changed=()=>{ownerChanged=true;operation.controller.abort();},navigation=(details,_url,_inPlace,isMainFrame)=>{if(details?.isMainFrame===true||isMainFrame===true)changed();};wc.on?.('did-start-navigation',navigation);wc.on?.('did-navigate',changed);wc.on?.('destroyed',changed);
  const verify=async()=>{
   check();let url,nativePath;
   try{if(wc.isDestroyed?.())throw Error();url=new URL(wc.getURL());nativePath=wc.session.getStoragePath();if(url.href!==owner.href||url.username||url.password||!/^\/chat(?:\/|$)/.test(url.pathname)||!(url.protocol==='https:'&&['www.doubao.com','doubao.com'].includes(url.hostname)||allowed.includes(url.origin))||typeof nativePath!=='string'||!path.isAbsolute(nativePath))throw Error();const expected=path.join(await(canonicalRoot??=futureRealpath(dataDir)),'Partitions','owb-account-'+account.id);if(canonical(await futureRealpath(nativePath))!==canonical(expected))throw Error();}catch{check();throw failure('OWNER');}
   if(verifyOwner){let confirmed;try{confirmed=await abortable(Promise.resolve().then(()=>verifyOwner({account,webContents:wc,owner,videoId:vid,messageId:mid,signal})),signal,null,error);}catch{check();throw failure('OWNER');}check();if(confirmed!==true)throw failure('OWNER');}
   check();
  };
  const request=async spec=>{
   await verify();check();const token=randomUUID(),input={href:owner.href,origins:allowed,request:spec,token,maxBytes:maxJsonBytes,remainingMs:Math.max(1,deadline-Date.now())};
   let response;
   try{response=await abortable(wc.executeJavaScript('('+fetchInPage.toString()+')('+JSON.stringify(input)+')'),signal,()=>{void Promise.resolve(wc.executeJavaScript('('+abortInPage.toString()+')('+JSON.stringify(token)+')')).catch(()=>{});},error);}catch(cause){check();if(ownFailures.has(cause))throw cause;throw failure('NETWORK');}
   check();await verify();check();
   if(!object(response))throw failure('RESPONSE');if(response.error){if(response.error==='CANCELLED'){if(Date.now()>=deadline)timedOut=true;throw error();}throw failure(Object.hasOwn(messages,response.error)?response.error:'RESPONSE');}
   if(typeof response.text!=='string'||Buffer.byteLength(response.text,'utf8')>maxJsonBytes)throw failure('RESPONSE');
   try{return JSON.parse(response.text);}catch{throw failure('RESPONSE');}
  };
  try{
   check();let nodeId='',byMessage=false;
   if(mid)try{nodeId=parseDoubaoMessageNodeId(await request({...buildDoubaoDownloadRequest('message',{messageId:mid}),observedQuery:true}),mid);byMessage=true;}catch(cause){if(cause.code!=='DOUBAO_DOWNLOAD_NOT_FOUND'||!vid)throw cause;}
   if(!nodeId){const creationId=parseDoubaoCreationId(await request(buildDoubaoDownloadRequest('homepage')));nodeId=parseDoubaoVideoNodeId(await request(buildDoubaoDownloadRequest('node',{creationId})),vid);}
   const url=parseDoubaoDownloadUrl(await request({...buildDoubaoDownloadRequest('download',{nodeId}),...(byMessage?{observedQuery:true}:{})}));check();
   return{url,method:DOUBAO_DOWNLOAD_PROTOCOL.method,source:{kind:'download-info',videoId:vid,...(byMessage?{messageId:mid}:{}),path:paths.download},visualWatermarkVerified:false};
  }finally{clearTimeout(timer);wc.removeListener?.('did-start-navigation',navigation);wc.removeListener?.('did-navigate',changed);wc.removeListener?.('destroyed',changed);}
 }
 function resolve(input){if(closed)return Promise.reject(failure('CLOSED'));if(!object(input))return Promise.reject(failure('INPUT'));const operation={controller:new AbortController()};operation.promise=run(input,operation).catch(cause=>{if(ownFailures.has(cause))throw cause;throw failure('NETWORK');}).finally(()=>active.delete(operation));active.add(operation);return operation.promise;}
 function close(){if(closing)return closing;closed=true;for(const operation of active)operation.controller.abort();closing=Promise.allSettled([...active].map(operation=>operation.promise)).then(()=>{});return closing;}
 return{resolve,close};
}
