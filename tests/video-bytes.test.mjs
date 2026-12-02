import test from 'node:test';
import assert from 'node:assert/strict';
import {videoMime,fetchVideo} from '../server/video-bytes.mjs';
const box=(name,payload)=>{const head=Buffer.alloc(8);head.writeUInt32BE(payload.length+8);head.write(name,4);return Buffer.concat([head,payload]);};
function mp4(handler='vide',brand='isom'){
 const hdlr=Buffer.alloc(20);hdlr.write(handler,8);
 return Buffer.concat([box('ftyp',Buffer.from(brand+'\0\0\0\0isommp42','binary')),box('moov',box('trak',box('mdia',box('hdlr',hdlr))))]);
}
test('Generated video must include an actual ISO-BMFF video track, rather than an AVIF, M4A or audio-only MP4',()=>{
 assert.equal(videoMime(mp4()),'video/mp4');
 for(const bytes of [mp4('soun'),mp4('vide','avif'),mp4('soun','M4A '),Buffer.from('0000ftypavif000000000000')])assert.throws(()=>videoMime(bytes),/不是可识别/);
});
test('WebM requires its declared document type and a video track, rather than an audio-only container',()=>{
 const element=(id,content)=>Buffer.concat([Buffer.from(id,'hex'),Buffer.from([0x80|content.length]),content]);
 const webm=type=>Buffer.concat([element('1a45dfa3',element('4282',Buffer.from('webm'))),element('18538067',element('1654ae6b',element('ae',element('83',Buffer.from([type])))))]);
 assert.equal(videoMime(webm(1)),'video/webm');assert.throws(()=>videoMime(webm(2)),/不是可识别/);
});
test('Video download rejects oversized/invalid bytes, cancels readers and carries abort without leaking credentials',async()=>{
 let cancelled=false;const controller=new AbortController();let seen;
 const bytes=mp4();const result=await fetchVideo('https://cdn.invalid/result.mp4',{signal:controller.signal,fetchRequest:async(url,options)=>{seen=options;return new Response(bytes);}});
 assert.equal(result.mime,'video/mp4');assert.equal(seen.redirect,'error');assert.equal(seen.headers.Authorization,undefined);
 await assert.rejects(fetchVideo('https://cdn.invalid/large.mp4',{limit:10,fetchRequest:async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{'content-length':'100'}})}),e=>e.status===413);assert.equal(cancelled,true);
 await assert.rejects(fetchVideo('file:///private.mp4'),/地址无效/);
 await assert.rejects(fetchVideo('http://external.invalid/private.mp4'),/地址无效/);
});
