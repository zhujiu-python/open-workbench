import {createDoubaoDownloadResolver} from './doubao-download-resolver.mjs';
import {createVideoFallbackResolver} from './video-fallback-resolver.mjs';
import {readOwnedDoubaoVideoIdentity} from './doubao-video-identity.mjs';
const fault=(code,message)=>Object.assign(new Error(message),{code:'DOUBAO_DOWNLOAD_'+code});

/** Resolve only the already-confirmed result message of the current owned chat task. */
export function createDoubaoOriginalVideo({dataDir,getOwner,identityTimeoutMs=5000}={}){
 if(typeof getOwner!=='function'||!Number.isInteger(identityTimeoutMs)||identityTimeoutMs<20||identityTimeoutMs>30000)throw fault('INPUT','视频原片归属服务无效。');
 let closed=false,closing;const active=new Set();
 function boundedIdentity(work,signal){return new Promise((resolve,reject)=>{let settled=false,timer;const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);},abort=()=>finish(fault('CANCELLED','已停止视频原片解析。'));if(signal?.aborted)return abort();signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>finish(fault('TIMEOUT','视频结果资料读取超时，已停止原片解析。')),identityTimeoutMs);Promise.resolve().then(work).then(value=>finish(null,value),()=>finish(fault('OWNER','当前视频资料读取未确认，已停止原片解析。')));});}
 function accountStillOwned(account,wc){try{const current=getOwner(wc);return !closed&&current?.id===account.id&&current.platform==='doubao'&&!wc.isDestroyed();}catch{return false;}}
 async function identity({account,webContents,owner,videoId='',fallbackApi='',signal}){
  if(signal?.aborted)throw fault('CANCELLED','已停止视频原片解析。');
  if(!accountStillOwned(account,webContents))throw fault('OWNER','视频原片所属账号网页已变化，已停止解析。');
  const result=await boundedIdentity(()=>webContents.executeJavaScript('('+readOwnedDoubaoVideoIdentity.toString()+')('+JSON.stringify({messageId:owner.resultMessageId,videoUrl:owner.resultVideoUrl,expectedHref:owner.href,expectedVideoId:videoId||owner.resultVideoId||'',expectedFallbackApi:fallbackApi||owner.resultFallbackApi||'',allowMessageOnly:true})+')'),signal);
  if(signal?.aborted)throw fault('CANCELLED','已停止视频原片解析。');
  if(!accountStillOwned(account,webContents)||result?.ok!==true)throw fault('OWNER','当前结果消息缺少唯一原片资料，请核对网页；未取用其他视频。');
  return result;
 }
 const verifyOwner=async input=>{try{await identity(input);return true;}catch{return false;}};
 const aispace=createDoubaoDownloadResolver({dataDir,verifyOwner}),fallback=createVideoFallbackResolver({dataDir,verifyOwner});
 async function run({account,webContents,owner,videoUrl,signal}){
  if(closed)throw fault('CLOSED','视频原片解析服务已关闭。');
  if(!owner||!owner.resultMessageId)throw fault('OWNER','当前结果消息归属未确认，未解析其他视频。');
  const scoped={...owner,href:owner.conversationUrl||owner.href,resultVideoUrl:videoUrl};
  const selected=await identity({account,webContents,owner:scoped,signal});
  const bound={...scoped,resultVideoId:selected.videoId,resultFallbackApi:selected.fallbackApi};
  const messageId=/^\d{8,20}$/.test(selected.messageId)?selected.messageId:'';
  if(selected.videoId||messageId){
   try{return await aispace.resolve({account,webContents,owner:bound,videoId:selected.videoId,messageId,signal});}
   catch(error){if(!selected.fallbackApi||!['DOUBAO_DOWNLOAD_NOT_FOUND','DOUBAO_DOWNLOAD_RESPONSE'].includes(error.code))throw error;}
  }
  if(selected.fallbackApi)return fallback.resolve({account,webContents,owner:bound,videoId:selected.videoId,fallbackApi:selected.fallbackApi,signal});
  throw fault('NOT_FOUND','当前结果消息没有可核对的原片下载资料，未使用其他视频。');
 }
 function resolve(input){if(closed)return Promise.reject(fault('CLOSED','视频原片解析服务已关闭。'));const controller=new AbortController(),operation={controller,promise:null},signal=input?.signal?AbortSignal.any([input.signal,controller.signal]):controller.signal;operation.promise=Promise.resolve().then(()=>run({...input,signal})).finally(()=>active.delete(operation));active.add(operation);return operation.promise;}
 function close(){if(closing)return closing;closed=true;for(const operation of active)operation.controller.abort();closing=Promise.all([aispace.close(),fallback.close(),Promise.allSettled([...active].map(operation=>operation.promise))]).then(()=>{});return closing;}
 return{resolve,close};
}
