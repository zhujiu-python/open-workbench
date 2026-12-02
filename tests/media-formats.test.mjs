import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {audioMime} from '../server/audio-bytes.mjs';
import {videoMime} from '../server/video-bytes.mjs';
import {createCanvasMedia} from '../electron/canvas-media.mjs';

async function temporary(t){const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-media-formats-')));t.after(async()=>{assert.equal(path.dirname(dir),await realpath(os.tmpdir()));assert.match(path.basename(dir),/^owb-media-formats-/);await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});});return dir;}
async function generate(target,arguments_){await new Promise((resolve,reject)=>{const child=spawn(process.env.OWB_FFMPEG??'ffmpeg',['-nostdin','-v','error',...arguments_,'-threads','1',target],{windowsHide:true,stdio:['ignore','ignore','pipe']});let errors='';child.stderr.on('data',part=>errors+=part);child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error(errors)));});return readFile(target);}
const box=(name,payload)=>{const head=Buffer.alloc(8);head.writeUInt32BE(payload.length+8);head.write(name,4);return Buffer.concat([head,payload]);};
function iso(handlers,brand){return Buffer.concat([box('ftyp',Buffer.from(brand+'\0\0\0\0isom','binary')),box('moov',Buffer.concat(handlers.map(handler=>{const h=Buffer.alloc(20);h.write(handler,8);return box('trak',box('mdia',box('hdlr',h)));})))]);}

test('Media formats: actual local FFmpeg produces six recognized audio containers and MOV/M4V video originals',{timeout:30000},async t=>{
 const dir=await temporary(t),audio=[['mp3','audio/mpeg',['-c:a','libmp3lame']],['wav','audio/wav',['-c:a','pcm_s16le']],['ogg','audio/ogg',['-c:a','libvorbis']],['m4a','audio/mp4',['-c:a','aac']],['aac','audio/aac',['-c:a','aac','-f','adts']],['flac','audio/flac',['-c:a','flac']]];
 for(const[extension,mime,args]of audio){const bytes=await generate(path.join(dir,'synthetic.'+extension),['-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','0.25',...args]);assert.equal(audioMime(bytes),mime,extension);assert.throws(()=>videoMime(bytes),/不是可识别/);assert.throws(()=>audioMime(bytes.subarray(0,Math.min(25,bytes.length))),/不是可识别/);}
 const opus=await generate(path.join(dir,'opus.ogg'),['-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','0.25','-c:a','libopus','-f','ogg']);assert.equal(audioMime(opus),'audio/ogg');
 for(const[extension,format,mime]of [['mov','mov','video/quicktime'],['m4v','ipod','video/x-m4v']]){const bytes=await generate(path.join(dir,'synthetic.'+extension),['-f','lavfi','-i','color=c=blue:s=64x64:r=24','-t','0.25','-c:v','libx264','-pix_fmt','yuv420p','-f',format]);assert.equal(videoMime(bytes),mime);assert.throws(()=>audioMime(bytes),/不是可识别/);let options;const target=path.join(dir,'saved.'+extension),media=createCanvasMedia({dialog:{showSaveDialog:async value=>{options=value;return{filePath:target};}}});t.after(()=>media.close());assert.equal((await media.save({bytes,mime,name:'synthetic.'+extension})).saved,true);assert.equal(options.defaultPath,'synthetic.'+extension);assert.deepEqual(options.filters,[{name:'视频原文件',extensions:[extension]}]);assert.deepEqual(await readFile(target),bytes);}
});

test('Media formats: audio cannot be inferred from extension-like text, a lone tag or a video track',()=>{
 for(const bytes of [Buffer.from('a.mp3 a.wav a.ogg a.m4a a.aac a.flac'),Buffer.from('ID3\x04\0\0\0\0\0\0','binary'),Buffer.from('fLaC'+''.padEnd(80,'0')),Buffer.from('OggS'+''.padEnd(80,'0')),Buffer.from('RIFF'+''.padEnd(80,'0')),iso(['vide'],'M4A '),iso(['soun','vide'],'isom')])assert.throws(()=>audioMime(bytes),/不是可识别/);
 assert.equal(audioMime(iso(['soun'],'M4A ')),'audio/mp4');assert.throws(()=>audioMime(Buffer.concat([iso(['soun'],'M4A '),Buffer.from([0,0,0,99,109,100,97,116])])),/不是可识别/);assert.throws(()=>audioMime('not a buffer'),/Buffer/);assert.throws(()=>audioMime(Buffer.alloc(100*1024*1024+1)),e=>e.status===413);
});

test('Media formats: genuine video tracks distinguish QuickTime/M4V and reject malformed ISO or audio-only containers',()=>{
 assert.equal(videoMime(iso(['vide'],'qt  ')),'video/quicktime');assert.equal(videoMime(iso(['vide'],'M4V ')),'video/x-m4v');assert.equal(videoMime(iso(['vide'],'isom'),{extension:'.m4v'}),'video/x-m4v');assert.equal(videoMime(iso(['vide'],'isom')),'video/mp4');for(const bytes of [iso(['soun'],'qt  '),iso(['soun'],'M4V '),Buffer.concat([iso(['vide'],'qt  '),Buffer.from([1])]),iso(['vide'],'qt  ').subarray(0,-1)])assert.throws(()=>videoMime(bytes),/不是可识别/);
});
