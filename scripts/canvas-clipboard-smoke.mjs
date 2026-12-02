import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root=path.resolve(import.meta.dirname,'..');
const directory=await mkdtemp(path.join(os.tmpdir(),'owb-native-clipboard-'));
const resultFile=path.join(directory,'result.json'),adapterPath=path.join(root,'electron/canvas-clipboard.mjs');
let child;

// Serialized into a disposable Electron app. No system clipboard object is imported.
async function nativeSmoke(resultFile){
  const checks=[];let report;
  try{
    assert.match(process.versions.electron,/^45\./);
    assert.equal(BrowserWindow.getAllWindows().length,0);
    const original=nativeImage.createFromBitmap(Buffer.from([
      0,0,255,255, 0,255,0,255,
      255,0,0,255, 255,255,255,255,
    ]),{width:2,height:2});
    assert.equal(original.isEmpty(),false);const png=original.toPNG();assert.ok(Buffer.isBuffer(png));
    const text='isolated modern ClipboardItem\n合成第二行';
    const mixed=new ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'}),'image/png':new Blob([new Uint8Array(png)],{type:'image/png'})});
    assert.ok(mixed instanceof ClipboardItem);assert.deepEqual(mixed.types,['text/plain','image/png']);
    const textBlob=await mixed.getType('text/plain'),pngBlob=await mixed.getType('image/png');
    assert.ok(textBlob instanceof Blob);assert.ok(pngBlob instanceof Blob);assert.equal(await textBlob.text(),text);assert.deepEqual(Buffer.from(await pngBlob.arrayBuffer()),png);await assert.rejects(mixed.getType('text/html'));
    checks.push('real Electron ClipboardItem constructor/types/getType return actual text and PNG Blobs; absent MIME rejects');

    let items=[mixed],readGate,writeGate,stored='initial fake text';
    const calls={read:0,writeText:0,legacy:0};
    const fake={
      read(){calls.read++;if(readGate)return new Promise(resolve=>{readGate.resolve=resolve;});return Promise.resolve(items);},
      writeText(value){calls.writeText++;return new Promise(resolve=>{writeGate=()=>{stored=value;resolve();};});},
      readImage(){calls.legacy++;throw Error('Modern native smoke must not enter the legacy path');},
      readText(){calls.legacy++;throw Error('Modern native smoke must not enter the legacy path');},
    };
    const adapter=createCanvasClipboard({clipboard:fake,nativeImage});assert.deepEqual(calls,{read:0,writeText:0,legacy:0});
    const image=(await adapter.read()).image;assert.equal(image.mime,'image/png');const encoded=Buffer.from(image.base64,'base64');assert.deepEqual(encoded.subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
    const decoded=nativeImage.createFromBuffer(encoded);assert.equal(decoded.isEmpty(),false);assert.deepEqual(decoded.getSize(),{width:2,height:2});assert.deepEqual(decoded.toBitmap(),original.toBitmap());
    checks.push('injected modern read prefers PNG over the earlier text type and uses real nativeImage decode/toPNG with identical 2x2 pixels');

    items=[new ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'})})];assert.deepEqual(await adapter.read(),{text});
    readGate={};let readComplete=false;const delayedRead=adapter.read().then(value=>{readComplete=true;return value;});await Promise.resolve();assert.equal(readComplete,false);readGate.resolve(items);assert.deepEqual(await delayedRead,{text});readGate=null;
    items=[];assert.deepEqual(await adapter.read(),{text:''});checks.push('real text-only ClipboardItem preserves complete multiline text; asynchronous fake read is awaited and empty items stay empty');

    const jpeg=original.toJPEG(80);items=[new ClipboardItem({'image/jpeg':new Blob([new Uint8Array(jpeg)],{type:'image/jpeg'})})];const fromJpeg=(await adapter.read()).image;assert.equal(fromJpeg.mime,'image/png');const decodedJpeg=nativeImage.createFromBuffer(Buffer.from(fromJpeg.base64,'base64'));assert.equal(decodedJpeg.isEmpty(),false);assert.deepEqual(decodedJpeg.getSize(),{width:2,height:2});
    items=[new ClipboardItem({'image/png':new Blob(['invalid synthetic image bytes'],{type:'image/png'})})];await assert.rejects(adapter.read(),/图片无效/);checks.push('real JPEG ClipboardItem normalizes through nativeImage to PNG; invalid image bytes are rejected');

    let writeComplete=false;const writing=adapter.write(text).then(value=>{writeComplete=true;return value;});await Promise.resolve();assert.equal(calls.writeText,1);assert.equal(writeComplete,false);assert.equal(stored,'initial fake text');writeGate();assert.deepEqual(await writing,{copied:true});assert.equal(stored,text);
    await assert.rejects(adapter.write('x'.repeat(2*1024*1024+1)),/超过/);assert.equal(calls.writeText,1);assert.equal(calls.legacy,0);checks.push('adapter waits for the asynchronous injected writeText before reporting copied; over-limit text never reaches the fake write');
    assert.deepEqual(calls,{read:6,writeText:1,legacy:0});assert.equal(BrowserWindow.getAllWindows().length,0);checks.push('only six explicit fake reads and one fake write occur; zero legacy calls, no BrowserWindow and no Electron system clipboard import');
    report={ok:true,electronVersion:process.versions.electron,syntheticOnly:true,systemClipboard:'not imported or called',windowsCreated:0,checks,calls,pngBytes:png.length};
  }catch(error){report={ok:false,checks,error:error.stack};}
  await writeFile(resultFile,JSON.stringify(report,null,2)+'\n');app.exit(0);
}

try{
  // The adapter is dependency-injected; ensure this smoke cannot gain a hidden
  // direct import of Electron's clipboard through a future adapter edit.
  const adapterSource=await readFile(adapterPath,'utf8');
  assert.doesNotMatch(adapterSource,/(?:from\s*|import\s*\(|require\s*\()\s*['"]electron['"]/);
  const source=`import {app,ClipboardItem,nativeImage,BrowserWindow} from 'electron';import assert from 'node:assert/strict';import {writeFile} from 'node:fs/promises';import {createCanvasClipboard} from ${JSON.stringify(pathToFileURL(adapterPath).href)};\n${nativeSmoke.toString()}\napp.setPath('userData',${JSON.stringify(path.join(directory,'profile'))});app.commandLine.appendSwitch('disable-background-networking');app.whenReady().then(()=>nativeSmoke(${JSON.stringify(resultFile)}));`;
  await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),source);
  const executable=process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,env,stdio:['ignore','pipe','pipe']});let diagnostics='',timedOut=false;
  child.stdout.on('data',value=>diagnostics+=value);child.stderr.on('data',value=>diagnostics+=value);const timer=setTimeout(()=>{timedOut=true;child.kill();},20000);
  const code=await new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject);});clearTimeout(timer);
  assert.equal(timedOut,false,'Isolated clipboard smoke timed out: '+diagnostics.slice(-1200));assert.equal(code,0,'Isolated Electron exit: '+diagnostics.slice(-1200));
  const result=JSON.parse(await readFile(resultFile,'utf8'));await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/canvas-clipboard-smoke.json'),JSON.stringify(result,null,2)+'\n');assert.equal(result.ok,true,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{
  if(child?.exitCode===null)child.kill();
  if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-native-clipboard-'))throw Error('Unexpected clipboard smoke cleanup path');
  await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
