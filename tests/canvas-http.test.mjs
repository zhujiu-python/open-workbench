import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {createWorkbenchServer} from '../server/index.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY5sAAAAASUVORK5CYII=','base64');
const pause=()=>new Promise(resolve=>setTimeout(resolve,15));

test('Canvas HTTP: original channel settings generate four images/texts, approve owned references, persist file sources and never repeat a request',{timeout:20000},async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'owb-canvas-http-')),key=randomBytes(32),requests=[];let workspace;
  const secrets={seal:async plain=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),encrypted=Buffer.concat([cipher.update(plain,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);},unseal:async bytes=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8');}};
  const upstream=http.createServer(async(request,response)=>{
    if(request.url==='/reference.png'){assert.equal(request.headers.authorization,undefined);response.writeHead(200,{'Content-Type':'image/png'});return response.end(png);}
    const chunks=[];for await(const part of request)chunks.push(part);const bytes=Buffer.concat(chunks);requests.push({path:request.url,type:request.headers['content-type'],authorization:request.headers.authorization,bytes});
    response.writeHead(200,{'Content-Type':'application/json'});
    if(request.url==='/v1/chat/completions'){const input=JSON.parse(bytes);return response.end(JSON.stringify({choices:Array.from({length:input.n},(_,index)=>({message:{content:'合成文本 '+(index+1)}}))}));}
    if(request.url==='/v1/images/generations'){const input=JSON.parse(bytes);return response.end(JSON.stringify({data:Array.from({length:input.n},()=>({b64_json:png.toString('base64')}))}));}
    assert.equal(request.url,'/v1/images/edits');assert.match(request.headers['content-type'],/^multipart\/form-data; boundary=/);assert.ok(bytes.includes(png));return response.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await workspace?.close();await new Promise(resolve=>upstream.close(resolve));await rm(directory,{recursive:true,force:true});});
  workspace=await createWorkbenchServer({dataDir:directory,port:0,desktop:{secrets}});
  const call=async(route,method='GET',body)=>{const response=await fetch(workspace.url+'/api'+route,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});return{status:response.status,value:await response.json()};};
  const origin='http://127.0.0.1:'+upstream.address().port,secret='synthetic-canvas-only-key';
  const saved=await call('/canvas/channel','POST',{url:origin,apiKey:secret,imageModel:'image-fixture',textModel:'text-fixture'});assert.equal(saved.status,200);assert.deepEqual(saved.value,{url:origin+'/v1',imageModel:'image-fixture',textModel:'text-fixture',configured:true});
  assert.equal(JSON.stringify((await call('/canvas/channel')).value).includes(secret),false);assert.equal((await readFile(path.join(directory,'canvas-channel.json'),'utf8')).includes(secret),false);
  const nodes=['image','text'].map((mode,index)=>({id:mode+'-fixture',type:'config',title:mode,x:index*400,y:20,width:340,height:240,config:{mode,platform:'doubao',model:'seedance2.0fast',duration:5,ratio:'16:9',prompt:'本机合成',accountId:''}}));
  const board=(await call('/boards','POST',{title:'HTTP合成画布',version:2,nodes,edges:[]})).value;
  const imageInput={canvasId:board.id,nodeId:nodes[0].id,requestId:'synthetic-image-four',kind:'image',prompt:'本机合成图片',count:4,channelModel:'image-fixture',imageRatio:'16:9'};
  const created=await call('/canvas/generations','POST',imageInput);assert.equal(created.status,202);const repeated=await call('/canvas/generations','POST',imageInput);assert.equal(repeated.value.taskId,created.value.taskId);
  async function finished(input){let result;for(let attempt=0;attempt<500;attempt++){result=await call('/canvas/generations/by-request?'+new URLSearchParams({canvasId:input.canvasId,nodeId:input.nodeId,requestId:input.requestId}));if(['succeeded','failed','unknown'].includes(result.value.status))return result.value;await pause();}throw new Error('合成渠道未完成');}
  const images=await finished(imageInput);assert.equal(images.status,'succeeded',images.message);assert.equal(images.results.length,4);assert.equal(requests.filter(r=>r.path==='/v1/images/generations').length,1);
  for(const result of images.results){assert.equal(result.type,'image');assert.match(result.source.url,/^file:/);const media=await fetch(workspace.url+'/media/'+result.source.resourceId);assert.equal(media.status,200);assert.deepEqual(Buffer.from(await media.arrayBuffer()),png);}
  const textInput={canvasId:board.id,nodeId:nodes[1].id,requestId:'synthetic-text-four',kind:'text',prompt:'本机合成文本',count:4,channelModel:'text-fixture',reasoning:'high'};await call('/canvas/generations','POST',textInput);const texts=await finished(textInput);assert.equal(texts.status,'succeeded');assert.deepEqual(texts.results.map(item=>item.text),['合成文本 1','合成文本 2','合成文本 3','合成文本 4']);
  const uploaded=(await call('/assets/upload','POST',{name:'本机参考.png',mime:'image/png',base64:png.toString('base64')})).value;
  const withReference={...imageInput,requestId:'synthetic-own-reference',count:1,references:[uploaded.source]};await call('/canvas/generations','POST',withReference);assert.equal((await finished(withReference)).status,'succeeded');
  const remoteReference={...imageInput,requestId:'synthetic-http-reference',count:1,references:[{url:origin+'/reference.png',preview:'',resourceId:''}]};await call('/canvas/generations','POST',remoteReference);assert.equal((await finished(remoteReference)).status,'succeeded');
  assert.ok(requests.every(request=>request.authorization==='Bearer '+secret));
  const source=images.results[0].source;const update=await call('/boards/'+board.id,'PATCH',{nodes:[...nodes,{id:'result-image',type:'image',title:'结果',x:10,y:400,width:340,height:240,source}],edges:[]});assert.equal(update.status,200);
  assert.match((await call('/boards/'+board.id+'/export')).value.canvas.nodes.find(node=>node.id==='result-image').source.url,/^file:/);
  assert.equal((await call('/canvas/generations/'+created.value.taskId+'?'+new URLSearchParams({canvasId:board.id,nodeId:'wrong-node',requestId:imageInput.requestId}))).status,404);
  const countBefore=requests.length;await workspace.close();workspace=await createWorkbenchServer({dataDir:directory,port:0,desktop:{secrets}});assert.equal((await finished(imageInput)).status,'succeeded');assert.equal(requests.length,countBefore);
});
