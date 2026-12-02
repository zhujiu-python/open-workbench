import path from 'node:path';
import {constants} from 'node:fs';
import {mkdir,mkdtemp,lstat,realpath,open,writeFile,readdir,rm} from 'node:fs/promises';
import {videoMime} from '../server/video-bytes.mjs';

const LIMIT=100*1024*1024;
const EXTENSIONS={'video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov','video/x-m4v':'.m4v'};
const MESSAGES={SETUP:'生成视频本机处理服务未配置。',INPUT:'生成视频文件无效或超过 100 MB。',CLOSED:'生成视频本机处理服务已关闭。',CANCELLED:'Dola 视频本机处理已取消，已写入的下载原片和已产生文件保留在本机。',WORKSPACE:'Dola 视频私有暂存目录不可用，未发布处理结果。',PROCESS:'Dola 视频本机处理未完成，已保留下载原片。',OUTPUT:'Dola 视频处理成品未通过核对，已保留下载原片和已产生文件。'};
const ownedErrors=new WeakSet();
function failure(kind){const error=Object.assign(new Error(MESSAGES[kind]),{code:'GENERATED_VIDEO_'+kind});ownedErrors.add(error);return error;}
const canonical=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const identical=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const sameFile=(a,b)=>identical(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs;
function localPath(value){return typeof value==='string'&&path.isAbsolute(value)&&!value.includes('\0')&&!/^[/\\]{2}/.test(value);}
function actualMime(bytes,mime){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>LIMIT||!Object.hasOwn(EXTENSIONS,mime))throw failure('INPUT');
 let actual;try{actual=videoMime(bytes,{extension:EXTENSIONS[mime]});}catch{throw failure('INPUT');}
 if(actual!==mime)throw failure('INPUT');return actual;
}
function sourceMarker(value){
 try{
  const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return'';
  const values=url.searchParams.getAll('logo_type');
  if(values.length===1&&values[0]==='unwatermarked'&&url.search.slice(1).split('&').includes('logo_type=unwatermarked'))return'logo_type=unwatermarked';
  if(url.pathname.split('/').includes('unwatermarked'))return'pathname:unwatermarked';
 }catch{}
 return'';
}
function unchanged(bytes,mime,method,marker=''){
 const result=Object.freeze({cleaned:false,retained:false}),released=Promise.resolve(result);
 return{bytes,mime,processing:{method,...(marker?{sourceMarker:marker}:{}),visualWatermarkVerified:false},release:()=>released};
}

/** Process only a driver-confirmed Dola chat result; never discover or download a URL here. */
export function createGeneratedVideoProcessing({dataDir,processVideo}={}){
 if(!localPath(dataDir)||typeof processVideo!=='function')throw failure('SETUP');
 let closed=false,closing;const active=new Set(),cleanups=new Set();
 const check=job=>{if(closed||job.signal.aborted)throw failure('CANCELLED');};
 async function workspaceRoot(){
  await mkdir(dataDir,{recursive:true,mode:0o700});const base=await realpath(dataDir),root=path.join(base,'generated-video-processing');
  try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const info=await lstat(root),resolved=await realpath(root);
  if(!info.isDirectory()||info.isSymbolicLink()||canonical(resolved)!==canonical(root))throw failure('WORKSPACE');
  return{path:resolved,identity:info};
 }
 async function verifyDirectory(job){
  const root=await lstat(job.root.path),directory=await lstat(job.directory);
  if(!root.isDirectory()||root.isSymbolicLink()||!identical(root,job.root.identity)||!directory.isDirectory()||directory.isSymbolicLink()||!identical(directory,job.directoryIdentity)||canonical(await realpath(job.directory))!==canonical(job.directory)||canonical(path.dirname(job.directory))!==canonical(job.root.path))throw failure('OUTPUT');
 }
 async function readOutput(job,filename){
  check(job);await verifyDirectory(job);
  if(!localPath(filename)||canonical(path.dirname(path.resolve(filename)))!==canonical(job.directory)||canonical(filename)===canonical(job.inputPath))throw failure('OUTPUT');
  const before=await lstat(filename);if(!before.isFile()||before.isSymbolicLink()||!before.size||before.size>LIMIT||canonical(await realpath(filename))!==canonical(filename))throw failure('OUTPUT');
  const handle=await open(filename,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
   const initial=await handle.stat();if(!sameFile(before,initial))throw failure('OUTPUT');
   let size=0;const chunks=[],buffer=Buffer.alloc(1024*1024);
   for(;;){check(job);const value=await handle.read(buffer,0,buffer.length,null);if(!value.bytesRead)break;size+=value.bytesRead;if(size>LIMIT)throw failure('OUTPUT');chunks.push(Buffer.from(buffer.subarray(0,value.bytesRead)));}
   if(size!==initial.size||!sameFile(initial,await handle.stat())||!sameFile(initial,await lstat(filename)))throw failure('OUTPUT');
   check(job);return{bytes:Buffer.concat(chunks,size),identity:initial};
  }finally{await handle.close();}
 }
 function releaseFor(job){
  let released;
  return({committed=false}={})=>{
   if(released)return released;
   released=Promise.resolve().then(async()=>{
    if(committed!==true||job.signal.aborted)return{cleaned:false,retained:true};
    try{
     await verifyDirectory(job);
     const entries=await readdir(job.directory);if(entries.some(name=>![path.basename(job.inputPath),path.basename(job.outputPath)].includes(name)))throw failure('OUTPUT');
     for(const[filename,identity]of [[job.inputPath,job.inputIdentity],[job.outputPath,job.outputIdentity]]){const current=await lstat(filename);if(!current.isFile()||current.isSymbolicLink()||!sameFile(current,identity))throw failure('OUTPUT');}
     if(job.signal.aborted)return{cleaned:false,retained:true};
     await rm(job.directory,{recursive:true,force:false,maxRetries:4,retryDelay:50});return{cleaned:true,retained:false};
    }catch{return{cleaned:false,retained:true,warning:'视频已入库，但本次私有暂存目录未能完全清理。'};}
   });
   cleanups.add(released);void released.finally(()=>cleanups.delete(released));return released;
  };
 }
 async function execute(job,input){
  check(job);let mime=actualMime(input.bytes,input.mime);
  if(input.account?.platform!=='dola'||input.generationMode!=='chat')return unchanged(input.bytes,mime,'passthrough');
  const marker=sourceMarker(input.url);if(marker)return unchanged(input.bytes,mime,'source-marker',marker);
  // Keep our own byte copy before the first asynchronous filesystem operation.
  const bytes=Buffer.from(input.bytes);check(job);
  try{
   job.root=await workspaceRoot();check(job);
   job.directory=await mkdtemp(path.join(job.root.path,'run-'));job.directoryIdentity=await lstat(job.directory);check(job);
   job.inputPath=path.join(job.directory,'input'+EXTENSIONS[mime]);await writeFile(job.inputPath,bytes,{flag:'wx',mode:0o600});job.inputIdentity=await lstat(job.inputPath);check(job);
  }catch(error){if(ownedErrors.has(error))throw error;throw failure(job.signal.aborted||closed?'CANCELLED':'WORKSPACE');}
  let output;
  try{output=await processVideo({inputPath:job.inputPath,outputDirectory:job.directory,position:'bottom-right',widthPercent:17,heightPercent:10,signal:job.signal});}
  catch{throw failure(job.signal.aborted||closed?'CANCELLED':'PROCESS');}
  try{
   check(job);if(!output||typeof output!=='object'||typeof output.outputPath!=='string')throw failure('OUTPUT');
   const result=await readOutput(job,output.outputPath);job.outputPath=path.resolve(output.outputPath);job.outputIdentity=result.identity;
   try{mime=videoMime(result.bytes,{extension:path.extname(job.outputPath)});}catch{throw failure('OUTPUT');}
   if(output.mime!==undefined&&output.mime!==mime)throw failure('OUTPUT');check(job);
   return{bytes:result.bytes,mime,processing:{method:'ffmpeg-delogo',position:'bottom-right',widthPercent:17,heightPercent:10,visualWatermarkVerified:false},release:releaseFor(job)};
  }catch(error){if(ownedErrors.has(error))throw error;throw failure(job.signal.aborted||closed?'CANCELLED':'OUTPUT');}
 }
 function prepare(input={}){
  if(closed)return Promise.reject(failure('CLOSED'));
  if(!input||typeof input!=='object'||Array.isArray(input)||input.signal!==undefined&&!(input.signal instanceof AbortSignal))return Promise.reject(failure('INPUT'));
  const controller=new AbortController(),job={controller,signal:input.signal?AbortSignal.any([input.signal,controller.signal]):controller.signal,promise:null};
  job.promise=Promise.resolve().then(()=>execute(job,input)).finally(()=>active.delete(job));active.add(job);return job.promise;
 }
 function close(){if(closing)return closing;closed=true;for(const job of active)job.controller.abort();closing=(async()=>{await Promise.allSettled([...active].map(job=>job.promise));await Promise.allSettled([...cleanups]);})();return closing;}
 return{prepare,close};
}
