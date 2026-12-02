import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, access } from 'node:fs/promises';
import { createCanvasDocuments } from '../electron/canvas-documents.mjs';
import { parseCanvasFile } from '../server/canvas-formats.mjs';

const value=()=>({format:'manager-canvas',canvas:{version:2,id:'synthetic-export',title:'合成画布',viewport:{x:12,y:-5,zoom:.8},nodes:[{id:'synthetic-text',type:'text',title:'引用文字',x:1,y:2,width:340,height:240,text:'全部为人工合成\n第二行'}],edges:[]}});
async function fixture(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'owb-canvas-documents-'));
  const calls=[],owner={isDestroyed:()=>false};let choice={canceled:true,filePath:''};
  const dialog={showSaveDialog:async(...args)=>{calls.push(args);return choice;}};
  const documents=createCanvasDocuments({dialog,getWindow:()=>owner});
  t.after(async()=>{await documents.close();if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-canvas-documents-'))throw Error('Unexpected document test cleanup path');await rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100});});
  return{directory,calls,owner,dialog,documents,choose:value=>{choice=value;}};
}

test('native canvas export uses exact title, safe default name and JSON filter; cancel writes nothing',async t=>{
  const f=await fixture(t);assert.deepEqual(await f.documents.exportCanvas({value:value(),name:'合成:画布/未命名'}),{canceled:true});
  assert.equal(f.calls[0][0],f.owner);assert.deepEqual(f.calls[0][1],{title:'导出当前画布',defaultPath:'合成_画布_未命名.json',filters:[{name:'画布文件',extensions:['json']}]});assert.deepEqual(await readdir(f.directory),[]);
});

test('authorized export atomically replaces an existing JSON and preserves all wrapper fields plus trailing LF',async t=>{
  const f=await fixture(t),filename=path.join(f.directory,'合成导出.json');await writeFile(filename,'synthetic old document');f.choose({canceled:false,filePath:filename});
  const input=value();input.compatibility={version:1,legacyBoards:[{canvasId:input.canvas.id,synthetic:true}]};
  assert.deepEqual(await f.documents.exportCanvas({value:input,name:'合成画布'}),{saved:true});const bytes=await readFile(filename);
  assert.equal(bytes.toString('utf8'),JSON.stringify(input,null,2)+'\n');assert.equal(bytes.at(-1),10);assert.deepEqual(JSON.parse(bytes),input);assert.deepEqual(parseCanvasFile(bytes).canvases,[input.canvas]);assert.deepEqual(await readdir(f.directory),['合成导出.json']);
});

test('export captures the wrapper before the async dialog; later edits cannot alter the authorized document',async t=>{
  const f=await fixture(t),filename=path.join(f.directory,'snapshot.json'),input=value(),before=structuredClone(input);let answer;
  f.dialog.showSaveDialog=()=>new Promise(resolve=>{answer=resolve;});const pending=f.documents.exportCanvas({value:input,name:'CON'});
  while(!answer)await new Promise(resolve=>setImmediate(resolve));input.canvas.nodes[0].text='later synthetic edit';answer({canceled:false,filePath:filename});
  assert.deepEqual(await pending,{saved:true});assert.deepEqual(JSON.parse(await readFile(filename,'utf8')),before);
});

test('UTF-8 size over 32 MiB and invalid wrappers fail before opening a dialog',async t=>{
  const f=await fixture(t),large=value();large.canvas.nodes[0].text='中'.repeat(Math.ceil(32*1024*1024/3));
  await assert.rejects(f.documents.exportCanvas({value:large,name:'large'}),{code:'CANVAS_DOCUMENT_LIMIT',status:413});
  for(const invalid of [null,{},'not a wrapper',{format:'manager-canvas',canvas:[]}])await assert.rejects(f.documents.exportCanvas({value:invalid}),{code:'CANVAS_DOCUMENT_INPUT'});
  const cyclic=value();cyclic.canvas.cyclic=cyclic;await assert.rejects(f.documents.exportCanvas({value:cyclic}),{code:'CANVAS_DOCUMENT_INPUT'});assert.equal(f.calls.length,0);assert.deepEqual(await readdir(f.directory),[]);
});

test('closing resolves a pending dialog as canceled; late acceptance never writes and new calls stay canceled',async t=>{
  const f=await fixture(t),filename=path.join(f.directory,'must-not-exist.json');let answer;
  f.dialog.showSaveDialog=()=>new Promise(resolve=>{answer=resolve;});const pending=f.documents.exportCanvas({value:value(),name:'关闭后'});
  while(!answer)await new Promise(resolve=>setImmediate(resolve));await f.documents.close();assert.deepEqual(await pending,{canceled:true});
  answer({canceled:false,filePath:filename});await new Promise(resolve=>setImmediate(resolve));await assert.rejects(access(filename),{code:'ENOENT'});assert.deepEqual(await f.documents.exportCanvas({value:value()}),{canceled:true});
});

test('relative, wrong extension, missing parent and directory targets never replace an existing file',async t=>{
  const f=await fixture(t),existing=path.join(f.directory,'safe.json');await writeFile(existing,'keep synthetic original');const folder=path.join(f.directory,'folder.json');await mkdir(folder);
  for(const filename of ['relative.json',path.join(f.directory,'wrong.txt'),path.join(f.directory,'missing','new.json'),folder]){f.choose({canceled:false,filePath:filename});await assert.rejects(f.documents.exportCanvas({value:value()}));assert.equal(await readFile(existing,'utf8'),'keep synthetic original');assert.equal((await readdir(f.directory)).some(name=>name.startsWith('.owb-canvas-')),false);}
});

test('destroyed or absent owner uses the one-argument dialog overload, and dialog failures propagate without writes',async t=>{
  const f=await fixture(t);f.owner.isDestroyed=()=>true;await f.documents.exportCanvas({value:value(),name:'AUX'});assert.equal(f.calls[0].length,1);assert.equal(f.calls[0][0].defaultPath,'画布-AUX.json');
  f.dialog.showSaveDialog=async()=>{throw Error('synthetic native error');};await assert.rejects(f.documents.exportCanvas({value:value()}),/synthetic native error/);assert.deepEqual(await readdir(f.directory),[]);
});
