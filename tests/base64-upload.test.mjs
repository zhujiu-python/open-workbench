import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,readFile,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createWorkbenchServer} from '../server/index.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
 const temporaryRoot=await realpath(os.tmpdir()),directory=await realpath(await mkdtemp(path.join(temporaryRoot,'owb-base64-upload-')));let app=await createWorkbenchServer({dataDir:directory,port:0});
 t.after(async()=>{await app.close();assert.equal(path.dirname(directory),temporaryRoot);assert.match(path.basename(directory),/^owb-base64-upload-/);await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:50})});
 const call=async(data)=>{const response=await fetch(app.url+'/api/assets/upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'synthetic-binary.bin',mime:'application/octet-stream',...data})});return{status:response.status,value:await response.json()}};
 return{directory,get app(){return app},call,async restart(){await app.close();app=await createWorkbenchServer({dataDir:directory,port:0});}};
}

test('HTTP large base64 upload stores all 12194638 synthetic bytes and survives restart without regex stack overflow',{timeout:15000},async t=>{
 const f=await fixture(t),bytes=Buffer.alloc(12194638);for(let index=0;index<bytes.length;index++)bytes[index]=(index*29+7)&255;
 const encoded=bytes.toString('base64');assert.equal(encoded.length,16259520);assert.ok(bytes.length>10*1024*1024);
 const uploaded=await f.call({base64:encoded});assert.equal(uploaded.status,201,JSON.stringify(uploaded.value));assert.equal(uploaded.value.size,bytes.length);assert.equal(uploaded.value.type,'file');assert.equal(uploaded.value.storageFilename,undefined);
 const state=JSON.parse(await readFile(f.app.store.file,'utf8')),internal=state.assets.find(asset=>asset.id===uploaded.value.id);assert.ok(internal);assert.equal(internal.size,bytes.length);
 const stored=await readFile(path.join(f.directory,'uploads',internal.storageFilename));assert.equal(stored.length,bytes.length);assert.equal(hash(stored),hash(bytes));assert.equal(stored.equals(bytes),true);
 const response=await fetch(f.app.url+uploaded.value.url);assert.equal(response.status,200);assert.equal(response.headers.get('content-length'),String(bytes.length));assert.equal(hash(Buffer.from(await response.arrayBuffer())),hash(bytes));
 await f.restart();const restarted=f.app.store.snapshot().assets.find(asset=>asset.id===uploaded.value.id);assert.equal(restarted.size,bytes.length);
 const range=await fetch(f.app.url+uploaded.value.url,{headers:{Range:'bytes=-1024'}});assert.equal(range.status,206);assert.equal(Buffer.from(await range.arrayBuffer()).equals(bytes.subarray(-1024)),true);
});

test('HTTP base64 rejects invalid alphabet, padding and types without changing files or metadata',async t=>{
 const f=await fixture(t),before=await readFile(f.app.store.file),uploads=await readdir(path.join(f.directory,'uploads'));
 const values=['',' \t\r\n','A','AAA','AAAAA','A===','====','=AAA','AA=A','A=AA','AA==AAAA','AAAA=AAA','AAA===','AA==\nAAAA','AA$=','AA_=','-AAA','AA中=','AA\0=',null,7,{},[],undefined];
 for(const base64 of values){const result=await f.call({base64});assert.equal(result.status,400,JSON.stringify(base64)+': '+JSON.stringify(result.value));assert.equal(typeof result.value.error,'string');assert.ok(!result.value.error.includes('RangeError'));}
 assert.equal((await readFile(f.app.store.file)).equals(before),true);assert.deepEqual(await readdir(path.join(f.directory,'uploads')),uploads);assert.deepEqual(f.app.store.snapshot().assets,[]);
});

test('HTTP base64 retains prior whitespace trimming and acceptance of noncanonical discarded padding bits',async t=>{
 const f=await fixture(t);
 for(const source of ['AA==','AAA=','AAAA','AB==','AAB=',' \tAA==\r\n','\uFEFFAA== ']){
  const result=await f.call({base64:source});assert.equal(result.status,201,source+': '+JSON.stringify(result.value));const media=await fetch(f.app.url+result.value.url);assert.equal(media.status,200);assert.equal(Buffer.from(await media.arrayBuffer()).equals(Buffer.from(source.trim(),'base64')),true);
 }
 assert.equal(f.app.store.snapshot().assets.length,7);
});
