import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {copyFile,link,lstat,mkdtemp,open,realpath,rm,stat} from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES=100*1024*1024;
const POSITIONS=new Set(['bottom-right','bottom-left','top-right','top-left']);
const COPY_AUDIO=new Set(['aac','mp3','alac','ac3','eac3']);
const COPY_FALLBACK=new Set(['ENOTSUP','EOPNOTSUPP','ENOSYS','EPERM','EXDEV']);
const fault=(code,message)=>Object.assign(new Error(message),{code});
const aborted=()=>fault('WATERMARK_CANCELLED','本机视频处理已取消，未发布成品。');
const finite=value=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):null;
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs;

function localPath(value){
  if(typeof value!=='string'||!value||value.includes('\0')||!path.isAbsolute(value)||/^[/\\]{2}/.test(value))throw fault('WATERMARK_PATH','请选择本机普通视频文件和本机输出目录。');
  return path.resolve(value);
}
function filenameStem(value){return(path.basename(value,path.extname(value)).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/g,'').trim().slice(0,100)||'视频').replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i,'_$1');}
function regionFor(width,height,position,widthPercent,heightPercent){
  // delogo needs a surrounding pixel on every edge for interpolation. Keep that
  // one-pixel border instead of claiming to reconstruct pixels outside the frame.
  const w=Math.max(2,Math.min(width-3,Math.round(width*widthPercent/100))),h=Math.max(2,Math.min(height-3,Math.round(height*heightPercent/100)));
  return{x:position.endsWith('left')?1:width-w-1,y:position.startsWith('top')?1:height-h-1,width:w,height:h,position,widthPercent,heightPercent};
}

/** Original implementation choice: local FFmpeg delogo interpolation, not the
 * original application's unknown watermark algorithm or an official resolver. */
export function createVideoWatermarkProcessor({ffmpeg=globalThis.process.env.OWB_FFMPEG||'ffmpeg',ffprobe=globalThis.process.env.OWB_FFPROBE||'ffprobe',timeoutMs=600000}={}){
  if(typeof ffmpeg!=='string'||!ffmpeg||typeof ffprobe!=='string'||!ffprobe||!Number.isInteger(timeoutMs)||timeoutMs<20||timeoutMs>600000)throw fault('WATERMARK_SETUP','本机视频工具配置无效。');
  let closed=false,closePromise;const jobs=new Set();
  const check=job=>{if(closed||job.controller.signal.aborted)throw aborted();};
  function progress(job,value){if(job.controller.signal.aborted||closed)return;const next=Math.max(job.progress,Math.min(100,Math.round(value)));if(next===job.progress&&job.started)return;job.started=true;job.progress=next;try{job.onProgress?.(next);}catch{/* UI callbacks cannot accept or reject file publication. */}}
  function command(job,executable,args,{cwd,timeout=15000,onLine}={}){
    check(job);
    return new Promise((resolve,reject)=>{
      const child=spawn(executable,args,{cwd,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});job.child=child;
      let stdout='',stderr='',lineBuffer='',spawnError,timedOut=false;
      const stop=()=>{child.kill('SIGKILL');};
      const timer=setTimeout(()=>{timedOut=true;stop();},timeout);
      job.controller.signal.addEventListener('abort',stop,{once:true});
      child.stdout.on('data',chunk=>{stdout=(stdout+chunk.toString()).slice(-1024*1024);if(onLine){lineBuffer+=chunk.toString();let at;while((at=lineBuffer.indexOf('\n'))>=0){const line=lineBuffer.slice(0,at).trim();lineBuffer=lineBuffer.slice(at+1);onLine(line);}if(lineBuffer.length>8192)lineBuffer='';}});
      child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-16000);});
      child.once('error',error=>{spawnError=error;});
      child.once('close',code=>{
        clearTimeout(timer);job.controller.signal.removeEventListener('abort',stop);if(job.child===child)job.child=null;
        if(closed||job.controller.signal.aborted)reject(aborted());
        else if(timedOut)reject(fault('WATERMARK_TIMEOUT','本机视频处理超时，已停止工具进程。'));
        else if(spawnError)reject(fault('WATERMARK_TOOL',spawnError.code==='ENOENT'?'未找到本机 FFmpeg/FFprobe，请安装或配置工具路径。':'本机视频工具无法启动。'));
        else if(code!==0)reject(fault('WATERMARK_PROCESS','本机视频工具处理失败，未发布成品。'));
        else resolve({stdout,stderr});
      });
      if(job.controller.signal.aborted||closed)stop();
    });
  }
  async function probe(job,filename,cwd){
    const result=await command(job,ffprobe,['-v','error','-max_alloc',String(MAX_BYTES),'-protocol_whitelist','file,pipe','-probesize','5242880','-analyzeduration','5000000','-show_entries','stream=index,codec_type,codec_name,width,height,duration,avg_frame_rate:format=format_name,duration','-of','json',filename],{cwd});
    let data;try{data=JSON.parse(result.stdout);}catch{throw fault('WATERMARK_VIDEO','视频元数据无法识别。');}
    const video=data.streams?.find(stream=>stream.codec_type==='video'),audio=(data.streams??[]).filter(stream=>stream.codec_type==='audio');
    const duration=finite(video?.duration)??finite(data.format?.duration),width=video?.width,height=video?.height;
    if(!video||!Number.isInteger(width)||!Number.isInteger(height)||width<16||height<16||width>8192||height>8192||!duration||duration>3600||typeof data.format?.format_name!=='string'||!data.format.format_name.split(',').some(format=>['mov','mp4','matroska','webm'].includes(format)))throw fault('WATERMARK_VIDEO','需要可识别的视频文件（最长 1 小时、尺寸 16–8192 像素）。');
    const ratio=String(video.avg_frame_rate??'').split('/').map(Number),fps=ratio.length===2&&ratio[1]?ratio[0]/ratio[1]:0;
    return{width,height,duration,audio,fps};
  }
  async function snapshot(job,source,destination){
    const before=await lstat(source);if(!before.isFile()||before.isSymbolicLink()||!before.size||before.size>MAX_BYTES)throw fault('WATERMARK_SOURCE','视频必须为不超过 100 MB 的本机普通文件。');
    const reader=await open(source,constants.O_RDONLY|(constants.O_NOFOLLOW??0));let writer;
    try{
      const opened=await reader.stat();if(!sameFile(before,opened))throw fault('WATERMARK_SOURCE_CHANGED','视频文件在读取前已改变。');
      writer=await open(destination,'wx',0o600);const buffer=Buffer.alloc(1024*1024);let total=0;
      for(;;){check(job);const{bytesRead}=await reader.read(buffer,0,buffer.length,null);if(!bytesRead)break;total+=bytesRead;if(total>MAX_BYTES)throw fault('WATERMARK_SOURCE','视频超过 100 MB。');let written=0;while(written<bytesRead){const result=await writer.write(buffer,written,bytesRead-written,null);if(!result.bytesWritten)throw fault('WATERMARK_IO','视频暂存失败。');written+=result.bytesWritten;}}
      if(total!==opened.size||!sameFile(opened,await reader.stat()))throw fault('WATERMARK_SOURCE_CHANGED','视频文件在读取期间已改变。');
    }finally{await writer?.close();await reader.close();}
  }
  async function publish(job,temp,directory,stem){
    for(let number=1;number<=1000;number++){
      check(job);const filename=stem+'-去水印'+(number===1?'':` (${number})`)+'.mp4',target=path.join(directory,filename);
      try{
        try{await link(temp,target);}catch(error){if(!COPY_FALLBACK.has(error.code))throw error;await copyFile(temp,target,constants.COPYFILE_EXCL);}
        // Publication is the commit boundary: a successful exclusive write is
        // reported saved, even if cancellation arrives immediately afterwards.
        job.published=true;return{outputPath:target,filename};
      }catch(error){if(error.code==='EEXIST')continue;throw fault('WATERMARK_SAVE','处理完成，但成品无法独占保存；已有文件未被覆盖。');}
    }
    throw fault('WATERMARK_SAVE','同名成品过多，请选择其他输出目录。');
  }
  async function execute(job,options){
    const{position='bottom-right',widthPercent=17,heightPercent=10}=options;
    if(!POSITIONS.has(position)||!Number.isFinite(widthPercent)||widthPercent<5||widthPercent>45||!Number.isFinite(heightPercent)||heightPercent<3||heightPercent>35)throw fault('WATERMARK_REGION','区域必须为四角之一，宽度 5–45%，高度 3–35%。');
    const source=localPath(options.inputPath),selectedDirectory=localPath(options.outputDirectory);let workspace,completed;
    try{
      check(job);progress(job,0);check(job);
      const sourceEntry=await lstat(source),directoryEntry=await lstat(selectedDirectory);if(!sourceEntry.isFile()||sourceEntry.isSymbolicLink()||!directoryEntry.isDirectory()||directoryEntry.isSymbolicLink())throw fault('WATERMARK_PATH','请选择本机普通视频文件和现有输出目录。');
      const directory=localPath(await realpath(selectedDirectory)),resolvedSource=localPath(await realpath(source));check(job);
      workspace=await mkdtemp(path.join(directory,'.owb-watermark-'));const input=path.join(workspace,'input.bin'),output=path.join(workspace,'output.mp4');
      await snapshot(job,resolvedSource,input);check(job);const metadata=await probe(job,'input.bin',workspace);check(job);progress(job,5);check(job);
      const region=regionFor(metadata.width,metadata.height,position,widthPercent,heightPercent),audioMode=metadata.audio.every(stream=>COPY_AUDIO.has(stream.codec_name))?'copy':'aac';
      const filter=`delogo=x=${region.x}:y=${region.y}:w=${region.width}:h=${region.height}:show=0`;
      progress(job,10);check(job);
      await command(job,ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-max_alloc',String(MAX_BYTES),'-protocol_whitelist','file,pipe','-noautorotate','-i','input.bin','-map','0:v:0','-map','0:a?','-sn','-dn','-vf',filter,'-filter_threads','1','-c:v','libx264','-threads','2','-preset','veryfast','-crf','18','-pix_fmt',metadata.width%2||metadata.height%2?'yuv444p':'yuv420p','-c:a',audioMode,...(audioMode==='aac'?['-b:a','192k']:[]),'-map_metadata','0','-map_chapters','-1','-movflags','+faststart','-fs',String(MAX_BYTES),'-progress','pipe:1','-stats_period','0.1','-nostats','-f','mp4','output.mp4'],{cwd:workspace,timeout:timeoutMs,onLine:line=>{const match=/^out_time_us=(\d+)$/.exec(line);if(match)progress(job,10+85*Number(match[1])/1000000/metadata.duration);}});
      check(job);progress(job,96);check(job);const bytes=(await stat(output)).size;if(!bytes||bytes>MAX_BYTES)throw fault('WATERMARK_OUTPUT','成品为空或超过 100 MB，未发布。');
      const result=await probe(job,'output.mp4',workspace);check(job);
      const tolerance=Math.max(0.25,metadata.fps>0?3/metadata.fps:0);
      if(result.width!==metadata.width||result.height!==metadata.height||Math.abs(result.duration-metadata.duration)>tolerance||result.audio.length!==metadata.audio.length)throw fault('WATERMARK_OUTPUT','成品的尺寸、时长或音轨未通过核对，未发布。');
      const saved=await publish(job,output,directory,filenameStem(source));progress(job,100);
      return completed={...saved,mime:'video/mp4',width:result.width,height:result.height,durationSeconds:result.duration,audioTracks:result.audio.length,audioMode,region,algorithm:'ffmpeg-delogo',sourceRetained:true,size:bytes};
    }catch(error){if(error?.code?.startsWith('WATERMARK_'))throw error;if(closed||job.controller.signal.aborted)throw aborted();throw fault('WATERMARK_IO','本机视频文件读取或写入失败，未发布成品。');}
    finally{if(workspace)try{await rm(workspace,{recursive:true,force:true,maxRetries:4,retryDelay:50});}catch{if(completed)completed.cleanupWarning='成品已保存，但本次隐藏暂存目录未能完全清理。';else throw fault('WATERMARK_CLEANUP','本次处理未发布成品，但隐藏暂存目录未能完全清理。');}}
  }
  function run(options={}){
    if(closed)return Promise.reject(fault('WATERMARK_CLOSED','视频处理器已关闭。'));if(jobs.size)return Promise.reject(fault('WATERMARK_BUSY','已有本机视频正在处理，请稍后重试。'));
    if(!options||typeof options!=='object'||Array.isArray(options)||options.signal!==undefined&&(!options.signal||typeof options.signal.addEventListener!=='function'||typeof options.signal.removeEventListener!=='function'||typeof options.signal.aborted!=='boolean'))return Promise.reject(fault('WATERMARK_INPUT','视频处理参数无效。'));
    const job={controller:new AbortController(),child:null,progress:0,started:false,onProgress:typeof options.onProgress==='function'?options.onProgress:null,published:false};const abort=()=>job.controller.abort();
    options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();jobs.add(job);
    // Register the promise before executing callbacks, so close() from even the
    // first progress notification awaits this operation's final cleanup.
    job.promise=Promise.resolve().then(()=>execute(job,options)).finally(()=>{options.signal?.removeEventListener('abort',abort);jobs.delete(job);});return job.promise;
  }
  function close(){if(closePromise)return closePromise;closed=true;const stopping=[...jobs];for(const job of stopping)job.controller.abort();closePromise=Promise.allSettled(stopping.map(job=>job.promise)).then(()=>{});return closePromise;}
  return{process:run,close};
}
