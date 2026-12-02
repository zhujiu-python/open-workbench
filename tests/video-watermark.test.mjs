import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createVideoWatermarkProcessor} from '../electron/video-watermark.mjs';

const ffmpeg=process.env.OWB_FFMPEG||'ffmpeg',ffprobe=process.env.OWB_FFPROBE||'ffprobe';
async function command(executable,args){return new Promise((resolve,reject)=>{const child=spawn(executable,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});const chunks=[];let error='';child.stdout.on('data',part=>chunks.push(part));child.stderr.on('data',part=>error=(error+part).slice(-16000));child.once('error',reject);child.once('close',code=>code===0?resolve(Buffer.concat(chunks)):reject(new Error(error||'工具退出 '+code)));});}
async function temporary(t){const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-watermark-')));t.after(async()=>{assert.equal(path.dirname(root),await realpath(os.tmpdir()));assert.match(path.basename(root),/^owb-watermark-/);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});return root;}
async function fixture(t,{duration=1.2,audio=true}={}){const root=await temporary(t),source=path.join(root,'合成带角标.mp4');const draw='drawbox=x=8:y=8:w=30:h=8:color=white:t=fill,drawbox=x=iw-38:y=8:w=30:h=8:color=white:t=fill,drawbox=x=8:y=ih-16:w=30:h=8:color=white:t=fill,drawbox=x=iw-38:y=ih-16:w=30:h=8:color=white:t=fill';await command(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',`color=c=blue:s=320x180:r=25:d=${duration}`,...(audio?['-f','lavfi','-i',`sine=frequency=440:sample_rate=48000:duration=${duration}`]:[]),'-vf',draw,'-c:v','libx264','-threads','1','-crf','18','-pix_fmt','yuv420p',...(audio?['-c:a','aac','-b:a','96k']:[]),'-movflags','+faststart',source]);return{root,source,bytes:await readFile(source)};}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function rgb(filename){return command(ffmpeg,['-nostdin','-v','error','-i',filename,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);}
function pixel(bytes,x,y){return[...bytes.subarray((y*320+x)*3,(y*320+x)*3+3)];}
async function audioBytes(filename){return command(ffmpeg,['-nostdin','-v','error','-i',filename,'-map','0:a:0','-c','copy','-f','adts','pipe:1']);}
const noStaging=async root=>assert.equal((await readdir(root)).some(name=>name.startsWith('.owb-watermark-')),false);

test('Watermark contract: real local FFmpeg changes the selected corner, preserves source/size/duration and AAC packets',{timeout:30000},async t=>{
 const{root,source,bytes}=await fixture(t),before=await rgb(source),originalAudio=await audioBytes(source);const processor=createVideoWatermarkProcessor();t.after(()=>processor.close());
 const corners={'top-left':[20,12],'top-right':[294,12],'bottom-left':[20,168],'bottom-right':[294,168]};
 for(const[position,[x,y]]of Object.entries(corners)){
  const progress=[],result=await processor.process({inputPath:source,outputDirectory:root,position,widthPercent:20,heightPercent:12,onProgress:value=>progress.push(value)});
  assert.equal(result.mime,'video/mp4');assert.equal(result.algorithm,'ffmpeg-delogo');assert.equal(result.sourceRetained,true);assert.equal(result.width,320);assert.equal(result.height,180);assert.equal(result.audioTracks,1);assert.equal(result.audioMode,'copy');assert.ok(Math.abs(result.durationSeconds-1.2)<0.1);assert.equal(path.dirname(result.outputPath),root);
  assert.equal(progress[0],0);assert.equal(progress.at(-1),100);assert.ok(progress.every((value,index)=>Number.isInteger(value)&&value>=0&&value<=100&&(!index||value>=progress[index-1])));
  await command(ffmpeg,['-nostdin','-v','error','-i',result.outputPath,'-f','null','-']);const after=await rgb(result.outputPath),original=pixel(before,x,y),processed=pixel(after,x,y);assert.ok(original[0]>200&&original[1]>200&&original[2]>200,position+' synthetic white marker');assert.ok(processed[2]>180&&processed[0]<60&&processed[1]<60,position+' reconstructed blue region');
  for(const[other,[otherX,otherY]]of Object.entries(corners))if(other!==position){const untouched=pixel(after,otherX,otherY);assert.ok(untouched.every(value=>value>200),other+' unselected marker retained');}
  assert.equal(sha(await audioBytes(result.outputPath)),sha(originalAudio));assert.equal(sha(await readFile(source)),sha(bytes));await noStaging(root);
 }
 assert.equal((await readdir(root)).filter(name=>name.includes('-去水印')).length,4);
});

test('Watermark files: exclusive numbered output preserves an occupied target, no audio is invented',{timeout:15000},async t=>{
 const{root,source,bytes}=await fixture(t,{audio:false}),occupied=path.join(root,'合成带角标-去水印.mp4');await writeFile(occupied,'existing unrelated target');const processor=createVideoWatermarkProcessor();t.after(()=>processor.close());
 const result=await processor.process({inputPath:source,outputDirectory:root});assert.equal(result.filename,'合成带角标-去水印 (2).mp4');assert.equal(await readFile(occupied,'utf8'),'existing unrelated target');assert.equal(result.audioTracks,0);assert.deepEqual(await readFile(source),bytes);await noStaging(root);
});

test('Watermark audio: actual MKV PCM audio is retained as AAC when MP4 needs transcoding',{timeout:15000},async t=>{
 const{root,source}=await fixture(t),mkv=path.join(root,'synthetic-pcm.mkv');await command(ffmpeg,['-nostdin','-v','error','-i',source,'-c:v','copy','-c:a','pcm_s16le',mkv]);const original=await readFile(mkv),processor=createVideoWatermarkProcessor();t.after(()=>processor.close());const result=await processor.process({inputPath:mkv,outputDirectory:root});assert.equal(result.audioMode,'aac');assert.equal(result.audioTracks,1);const metadata=JSON.parse((await command(ffprobe,['-v','error','-show_streams','-of','json',result.outputPath])).toString());assert.equal(metadata.streams.find(stream=>stream.codec_type==='audio').codec_name,'aac');await command(ffmpeg,['-nostdin','-v','error','-i',result.outputPath,'-f','null','-']);assert.deepEqual(await readFile(mkv),original);await noStaging(root);
});

test('Watermark validation: reject malformed ranges, nonlocal paths, nonvideo and missing directories without publishing',{timeout:15000},async t=>{
 const{root,source}=await fixture(t),processor=createVideoWatermarkProcessor();t.after(()=>processor.close());const base={inputPath:source,outputDirectory:root};
 for(const patch of [{position:'center'},{widthPercent:4},{widthPercent:46},{heightPercent:2},{heightPercent:36},{widthPercent:'17'},{heightPercent:NaN}])await assert.rejects(processor.process({...base,...patch}),error=>error.code==='WATERMARK_REGION');
 for(const patch of [{inputPath:'https://example.invalid/video.mp4'},{inputPath:'\\\\server\\share\\video.mp4'},{inputPath:'relative.mp4'},{outputDirectory:'file:///tmp/output'},{outputDirectory:path.join(root,'not-created')}])await assert.rejects(processor.process({...base,...patch}));
 await writeFile(path.join(root,'text.mp4'),'not a video');await assert.rejects(processor.process({...base,inputPath:path.join(root,'text.mp4')}),error=>['WATERMARK_PROCESS','WATERMARK_VIDEO'].includes(error.code));
 await assert.rejects(processor.process({...base,outputDirectory:source}),error=>error.code==='WATERMARK_PATH');await assert.rejects(processor.process({...base,signal:null}),error=>error.code==='WATERMARK_INPUT');await noStaging(root);assert.equal((await readdir(root)).some(name=>name.includes('-去水印')),false);
});

test('Watermark cancellation: actual running FFmpeg abort and close wait for cleanup, then refuse new work',{timeout:20000},async t=>{
 const{root,source,bytes}=await fixture(t,{duration:8}),processor=createVideoWatermarkProcessor(),controller=new AbortController();t.after(()=>processor.close());let abortedRunning=false;
 const first=processor.process({inputPath:source,outputDirectory:root,signal:controller.signal,onProgress:value=>{if(value>10&&value<100&&!abortedRunning){abortedRunning=true;controller.abort();}}});
 await assert.rejects(processor.process({inputPath:source,outputDirectory:root}),error=>error.code==='WATERMARK_BUSY');await assert.rejects(first,error=>error.code==='WATERMARK_CANCELLED');assert.equal(abortedRunning,true);await noStaging(root);
 let stopping,closedRunning=false;const second=processor.process({inputPath:source,outputDirectory:root,onProgress:value=>{if(value>10&&value<100&&!closedRunning){closedRunning=true;stopping=processor.close();}}});await assert.rejects(second,error=>error.code==='WATERMARK_CANCELLED');await stopping;assert.equal(closedRunning,true);await noStaging(root);assert.deepEqual(await readFile(source),bytes);assert.equal((await readdir(root)).some(name=>name.includes('-去水印')),false);await assert.rejects(processor.process({inputPath:source,outputDirectory:root}),error=>error.code==='WATERMARK_CLOSED');assert.equal(processor.close(),stopping);
});

test('Watermark failure: tool exit, missing executable and real process timeout leave no final output',{timeout:20000},async t=>{
 const{root,source,bytes}=await fixture(t),base={inputPath:source,outputDirectory:root};
 for(const[options,code]of [[{ffmpeg:ffprobe},'WATERMARK_PROCESS'],[{ffmpeg:path.join(root,'missing-ffmpeg.exe')},'WATERMARK_TOOL'],[{timeoutMs:20},'WATERMARK_TIMEOUT']]){
  const processor=createVideoWatermarkProcessor(options);t.after(()=>processor.close());await assert.rejects(processor.process(base),error=>error.code===code);await processor.close();await noStaging(root);assert.equal((await readdir(root)).some(name=>name.includes('-去水印')),false);assert.deepEqual(await readFile(source),bytes);
 }
});

test('Watermark close: immediate shutdown and shutdown from first progress await the registered operation',{timeout:15000},async t=>{
 const{root,source}=await fixture(t),base={inputPath:source,outputDirectory:root};
 for(const fromProgress of [false,true]){const processor=createVideoWatermarkProcessor();let closing;const running=processor.process({...base,onProgress:value=>{if(fromProgress&&value===0)closing=processor.close();}});if(!fromProgress)closing=processor.close();await assert.rejects(running,error=>error.code==='WATERMARK_CANCELLED');await closing;await noStaging(root);assert.equal((await readdir(root)).some(name=>name.includes('-去水印')),false);}
});
