import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createCanvasClipboard} from '../electron/canvas-clipboard.mjs';
import {normalizeCanvasClipboard} from '../server/canvas-clipboard.mjs';
import {createWorkbenchServer} from '../server/index.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY5sAAAAASUVORK5CYII=','base64');
const node=(id,text)=>({id,type:'text',title:id,text,x:10,y:20,width:340,height:240});
test('Canvas clipboard native adapter only reads after an explicit call, prefers images, preserves text and bounds native data',async()=>{
 let calls=0,text='  synthetic\n',image=false;const api=createCanvasClipboard({clipboard:{readImage(){calls++;return{isEmpty:()=>!image,getSize:()=>({width:1,height:1}),toPNG:()=>png};},readText(){calls++;return text;},writeText(value){calls++;text=value;}}});
 assert.equal(calls,0);assert.deepEqual(await api.read(),{text:'  synthetic\n'});assert.deepEqual(await api.write('exact\n'),{copied:true});assert.equal(text,'exact\n');
 image=true;assert.deepEqual(await api.read(),{image:{mime:'image/png',base64:png.toString('base64')}});await assert.rejects(api.write('x'.repeat(2*1024*1024+1)),/超过/);
 let encoded=false;const large=createCanvasClipboard({clipboard:{readImage:()=>({isEmpty:()=>false,getSize:()=>({width:100000,height:100000}),toPNG:()=>{encoded=true;return png;}}),readText:()=>'',writeText:()=>{}}});await assert.rejects(large.read(),/尺寸/);assert.equal(encoded,false);
});
test('Electron 45 async ClipboardItem reads are awaited and a delayed native write cannot report early success',async()=>{
 let items=[{types:['text/plain'],getType:async()=>new Blob(['exact async\n'])}],finish;
 const api=createCanvasClipboard({clipboard:{read:async()=>items,writeText:()=>new Promise(resolve=>{finish=resolve;})}});
 assert.deepEqual(await api.read(),{text:'exact async\n'});items=[{types:['image/png'],getType:async()=>new Blob([png],{type:'image/png'})}];assert.equal((await api.read()).image.base64,png.toString('base64'));
 let complete=false;const writing=api.write('synthetic').then(()=>{complete=true;});await Promise.resolve();assert.equal(complete,false);finish();await writing;assert.equal(complete,true);
});
test('Canvas clipboard original selection normalizes all IDs/edges without trusting malformed graphs; ordinary text remains literal',()=>{
 const source={format:'manager-canvas-selection',nodes:[node('one','a'),node('two','b'),{id:'group',type:'group',title:'组',x:0,y:0,width:400,height:400,members:['one','two']}],edges:[{id:'edge',from:'one',to:'two'}]};
 const actual=normalizeCanvasClipboard(JSON.stringify(source)).selection;assert.deepEqual(actual.nodes.map(value=>value.id),['one','two','group']);assert.equal(actual.edges[0].to,'two');source.nodes[0].text='changed';assert.equal(actual.nodes[0].text,'a');
 assert.deepEqual(normalizeCanvasClipboard('literal\ntext'),{text:'literal\ntext'});assert.deepEqual(normalizeCanvasClipboard('{"ordinary":"json"}'),{text:'{"ordinary":"json"}'});
 assert.throws(()=>normalizeCanvasClipboard(JSON.stringify({...source,edges:[{id:'bad',from:'one',to:'one'}]})));assert.throws(()=>normalizeCanvasClipboard(JSON.stringify({...source,nodes:[source.nodes[0],source.nodes[0]]})));
});
test('Canvas clipboard HTTP uses injected native data, validates before mutation and turns only a pasted image into an owned asset',async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'owb-canvas-clipboard-'));let payload={text:''},written;
 const app=await createWorkbenchServer({dataDir:directory,port:0,desktop:{readCanvasClipboard:()=>payload,writeCanvasClipboard:text=>{written=text;return{copied:true};}}});t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
 const call=async(action,data={})=>{const response=await fetch(app.url+'/api/canvas/clipboard/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});return{status:response.status,data:await response.json()};};
 await call('write',{text:'synthetic shared clipboard'});assert.equal(written,'synthetic shared clipboard');assert.deepEqual((await call('read')).data,{text:''});
 const before=await readFile(path.join(directory,'workbench.json'),'utf8');payload={text:JSON.stringify({format:'manager-canvas-selection',nodes:[node('one','a')],edges:[{id:'bad',from:'one',to:'missing'}]})};assert.equal((await call('read')).status,400);assert.equal(await readFile(path.join(directory,'workbench.json'),'utf8'),before);
 payload={image:{mime:'image/png',base64:png.toString('base64')}};const pasted=await call('read');assert.equal(pasted.status,200);assert.equal(pasted.data.asset.origin,'canvas-local');assert.match(pasted.data.asset.source.url,/^file:/);assert.deepEqual(Buffer.from(await(await fetch(app.url+'/media/'+pasted.data.asset.id)).arrayBuffer()),png);
});
