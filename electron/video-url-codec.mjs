// Adapted independently for Node.js from the MIT-licensed URL format documented by
// ihmily/doubao-nomark, commit 0307a98fb529fa0feed53a5944218515831978dd.
// Copyright (c) 2026 Hmily. Full notice: docs/licenses/doubao-nomark-MIT.txt.
// Decoding a URL establishes no claim about the pixels or watermark in its video.
import {createHash,createDecipheriv} from 'node:crypto';
const salt=Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58','hex');
function url(value,ascii=false){
 if(typeof value!=='string'||value.length>8192)return'';
 const text=value.trim();if(!/^https?:\/\/[^/]/i.test(text)||/[\\\x00-\x20\x7f]/.test(text)||ascii&&/[^\x20-\x7e]/.test(text))return'';
 try{const parsed=new URL(text);return['http:','https:'].includes(parsed.protocol)&&parsed.hostname&&!parsed.username&&!parsed.password?parsed.href:'';}catch{return'';}
}
function base64(value,max){if(typeof value!=='string'||value.length>max)return null;const text=value.replace(/\s/g,'').replace(/-/g,'+').replace(/_/g,'/');if(!text||!/^[A-Za-z0-9+/]+={0,2}$/.test(text)||text.replace(/=+$/,'').length%4===1)return null;try{return Buffer.from(text,'base64');}catch{return null;}}
function plaintext(bytes){
 const variants=[bytes],padding=bytes.at(-1);
 if(padding>=1&&padding<=16&&bytes.length>=padding&&bytes.subarray(-padding).every(value=>value===padding))variants.unshift(bytes.subarray(0,-padding));
 for(const candidate of variants){if(candidate.some(value=>value<32||value>126))continue;const decoded=url(candidate.toString('latin1'),true);if(decoded)return decoded;}return'';
}
export function decodeVideoMainUrl(token,keySeed=''){
 if(typeof token!=='string'||token.length>32768)return'';
 token=token.trim();
 const direct=url(token);if(direct)return direct;
 const decoded=base64(token,32768);if(!decoded)return'';
 const encodedUrl=plaintext(decoded);if(encodedUrl)return encodedUrl;
 if(!token.startsWith('qAAB'))return'';
 const seed=base64(keySeed,4096);if(!seed?.length)return'';
 const first=createHash('sha512').update(seed.subarray(0,32)).digest();
 const material=createHash('sha512').update(first).update(salt).digest(),key=material.subarray(0,16),iv=material.subarray(16,32),attempts=[];
 if(decoded.length>=4&&decoded.subarray(0,4).equals(Buffer.from([0xa8,0,1,0])))attempts.push([decoded.subarray(4),key,iv],[decoded.subarray(4),iv,key]);
 if(decoded.length>36)attempts.push([decoded.subarray(36),key,decoded.subarray(20,36)],[decoded.subarray(36),key,iv]);
 for(const[encrypted,secret,vector]of attempts){if(!encrypted.length||encrypted.length%16)continue;try{const decipher=createDecipheriv('aes-128-cbc',secret,vector);decipher.setAutoPadding(false);const result=plaintext(Buffer.concat([decipher.update(encrypted),decipher.final()]));if(result)return result;}catch{}}
 return'';
}
