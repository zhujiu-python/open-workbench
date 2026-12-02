import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile,realpath,lstat,unlink} from 'node:fs/promises';
import {fetchVideo} from '../server/video-bytes.mjs';

export const DOLA_DOWNLOAD_CHANNEL='owb:dola-video-download';
export const DOLA_PROGRESS_CHANNEL='owb:dola-video-download-progress';
export function isDolaPage(value){try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&(url.hostname==='dola.com'||url.hostname.endsWith('.dola.com'));}catch{return false;}}
const fail=message=>new Error(message);
const mimeExtension={'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/x-m4v':'m4v'};
async function sessionResponse(accountSession,target,options){
 for(let count=0;count<6;count++){
  const response=await accountSession.fetch(target,{...options,redirect:'manual',credentials:'include'});
  if(![301,302,303,307,308].includes(response.status))return response;
  const location=response.headers.get('location');await response.body?.cancel().catch(()=>{});
  let next;try{next=new URL(location,target);if(!location||next.protocol!=='https:'||next.username||next.password)throw Error();}catch{throw fail('视频跳转地址无效。');}
  target=next.href;
 }
 throw fail('视频跳转次数过多。');
}
function requestValue(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||typeof raw.requestId!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(raw.requestId))throw fail('下载请求标识无效。');
 let url;try{url=new URL(raw.url);if(url.protocol!=='https:'||url.username||url.password||url.href.length>8192)throw Error();}catch{throw fail('请选择卡片中的 HTTPS 视频来源。');}
 if(raw.confirmedNoWatermark!==undefined&&typeof raw.confirmedNoWatermark!=='boolean')throw fail('视频来源标记无效。');
 if(raw.filename!==undefined&&(typeof raw.filename!=='string'||raw.filename.length>200))throw fail('视频名称无效。');
 const filename=(raw.filename||'Dola视频').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').slice(0,120)||'Dola视频';
 let backupUrl='';if(raw.backupUrl){try{const backup=new URL(raw.backupUrl);if(backup.protocol!=='https:'||backup.username||backup.password||backup.href.length>8192)throw Error();backupUrl=backup.href;}catch{throw fail('备用视频来源无效。');}}
 return{requestId:raw.requestId,url:url.href,backupUrl,filename,confirmedNoWatermark:raw.confirmedNoWatermark===true&&/unwatermarked/i.test(url.href)};
}

/** Ordinary visible-card downloads only. There is no resolver API, login or generation call. */
export function createDolaDownloadCoordinator({getOwner,getDirectory,processVideo,withAccountGuard=(_ids,run)=>run(),onDownload,reveal=()=>{},notify=()=>{},fetchMedia=fetchVideo,fetchSessionResponse=sessionResponse}={}){
 if(typeof getOwner!=='function'||typeof getDirectory!=='function'||typeof processVideo!=='function')throw fail('Dola 视频下载服务未配置。');
 let closed=false,closing;const jobs=new Map(),operations=new Set();
 const send=(callback,value)=>{try{callback?.(value);}catch{}};
 function download({webContents,request,onProgress}={}){
  if(closed)return Promise.resolve({ok:false,canceled:true,message:'工作台正在退出。'});
  const account=getOwner(webContents);if(!account||!isDolaPage(webContents?.getURL?.()))throw fail('只能从本账号的 Dola 视频卡片下载。');
  const value=requestValue(request),key=account.id+'\0'+value.requestId,digest=createHash('sha256').update(JSON.stringify(value)).digest('hex'),existing=jobs.get(key);
  if(existing){if(existing.digest!==digest)throw fail('同一下载请求不能更换视频来源。');return existing.promise;}
  const controller=new AbortController(),progress=(label,extra={})=>send(onProgress,{requestId:value.requestId,label,...extra});
  const job={digest,controller,promise:null,done:false};
  job.promise=Promise.resolve().then(()=>withAccountGuard([account.id],async()=>{
   let downloaded,downloadIdentity,output;
   try{
    if(closed)throw fail('工作台正在退出。');
    // Capture this account's Session before a tab can close. No cookies/headers cross IPC.
    const accountSession=webContents.session;
    let media,confirmedNoWatermark=false;for(const url of [...new Set([value.url,value.backupUrl].filter(Boolean))]){try{progress(value.confirmedNoWatermark&&url===value.url?'下载无水印原片…':'下载视频…');media=await fetchMedia(url,{signal:controller.signal,fetchRequest:(target,options)=>fetchSessionResponse(accountSession,target,options)});confirmedNoWatermark=value.confirmedNoWatermark&&url===value.url&&/unwatermarked/i.test(url);break;}catch(error){if(controller.signal.aborted||closed||url===(value.backupUrl||value.url))throw error;}}if(!media)throw fail('视频来源不可用。');
    if(controller.signal.aborted||closed)throw fail('下载已停止。');
    const configured=getDirectory();if(typeof configured!=='string'||!path.isAbsolute(configured))throw fail('下载目录无效。');
    await mkdir(configured,{recursive:true});const directory=await realpath(configured),info=await lstat(directory);if(!info.isDirectory())throw fail('下载目录不可用。');
    const extension=mimeExtension[media.mime];if(!extension)throw fail('视频格式不受支持。');
    const stem=value.filename.replace(/\.(?:mp4|webm|mov|m4v)$/i,'');downloaded=path.join(directory,randomUUID()+'-'+stem+'.'+extension);
    await writeFile(downloaded,media.bytes,{flag:'wx',mode:0o600});downloadIdentity=await lstat(downloaded);
    if(controller.signal.aborted||closed)throw fail('处理已停止，下载原片已保留。');
    if(confirmedNoWatermark){output={outputPath:downloaded,filename:path.basename(downloaded),mime:media.mime};}
    else{
     progress('去水印中…');
     output=await processVideo({inputPath:downloaded,outputDirectory:directory,position:'bottom-right',widthPercent:17,heightPercent:10,signal:controller.signal});
     if(!output?.outputPath||!path.isAbsolute(output.outputPath)||path.dirname(await realpath(output.outputPath))!==directory||output.outputPath===downloaded)throw fail('本地处理没有生成独立成品，下载原片已保留。');
    }
    if(controller.signal.aborted||closed)throw fail('处理已停止，已下载文件保留。');
    const finalInfo=await lstat(output.outputPath);if(!finalInfo.isFile()||finalInfo.isSymbolicLink()||!finalInfo.size)throw fail('视频成品不可用。');
    let libraryWarning='';try{await onDownload?.({filePath:output.outputPath,name:output.filename||path.basename(output.outputPath),mime:output.mime||'video/mp4',accountId:account.id});}catch{libraryWarning='；文件已保存，素材入库未完成';}
    // Delete only our own intermediate after the final file exists. A changed source is retained.
    if(output.outputPath!==downloaded){const current=await lstat(downloaded).catch(()=>null);if(current&&current.dev===downloadIdentity.dev&&current.ino===downloadIdentity.ino&&current.size===downloadIdentity.size&&current.mtimeMs===downloadIdentity.mtimeMs)await unlink(downloaded).catch(()=>{libraryWarning+='；下载中间文件保留';});}
    try{await reveal(output.outputPath);}catch{libraryWarning+='；请从下载目录查看';}
    progress('下载完成',{done:true,ok:true});notify('Dola 视频已保存'+libraryWarning);return{ok:true,filename:path.basename(output.outputPath),message:'下载完成',...(libraryWarning?{warning:libraryWarning}:{} )};
   }catch(error){const canceled=controller.signal.aborted||closed,message=canceled?'已停止；已下载文件保留':downloaded?'下载原片已保留，本地处理未完成。请检查 FFmpeg 或下载目录。':'视频下载未完成，请检查卡片来源和账号网络。';progress(message,{done:true,ok:false});notify(message);return{ok:false,...(canceled?{canceled:true}:{}),message};}
  })).catch(()=>{const message='此账号正在执行其它操作，请稍后下载。';progress(message,{done:true,ok:false});return{ok:false,message};}).finally(()=>{job.done=true;operations.delete(job.promise);if(jobs.size>200)for(const[k,v]of jobs){if(v.done&&k!==key){jobs.delete(k);if(jobs.size<=100)break;}}});
  jobs.set(key,job);operations.add(job.promise);return job.promise;
 }
 function close(){if(closing)return closing;closed=true;for(const job of jobs.values())if(!job.done)job.controller.abort();closing=Promise.allSettled([...operations]).then(()=>{});return closing;}
 return{download,close};
}
