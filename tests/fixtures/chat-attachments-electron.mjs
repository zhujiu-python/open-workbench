import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createVideoDrivers } from '../../electron/video-drivers.mjs';

const checks=[],windows=[],prompt='Synthetic modern attachment prompt',name='reference-1.jpg';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=';
const trace=text=>appendFileSync(process.env.OWB_ATTACHMENT_RESULT+'.trace',text+'\n');
let site,base,serial=0,externalRequests=0,sendRequests=0;

function html(scenario){return `<!doctype html><meta charset="utf-8"><title>Synthetic attachment fixture</title>
<style>body{font:16px sans-serif}textarea{display:block;width:500px;height:80px}button{margin:4px}section span{display:block}[data-testid=attachment-image-card]{display:inline-block;width:100px;height:100px}img{width:64px;height:64px}</style><body>
<input id="foreign-input" type="file"><div id="foreign-card"></div>
<div id="input-engine-container"><button id="model">模型 Seedance 2.0 Fast</button><button id="params" data-input-engine-actionbar-render-entry-key="video-generation-params-panel" data-creation-params-panel-id="panel-1" aria-expanded="false">16:9 · 5s</button><div id="menu"></div><input id="owned-input" type="file" multiple accept="image/*"><div id="attachment-host"></div><textarea aria-label="prompt"></textarea><button data-testid="chat_input_send_button">发送</button></div>
<script>
const scenario=${JSON.stringify(scenario)},fileName=${JSON.stringify(name)};
window.synthetic={sends:0,ownedUploads:0,foreignUploads:0,getterCalls:0};
const $=selector=>document.querySelector(selector),normal=()=>({fileName,status:'Normal',uploadPercent:100,fileKey:'synthetic-owned-key'});
const previewURL=URL.createObjectURL(new Blob([Uint8Array.from(atob(${JSON.stringify(png)}),char=>char.charCodeAt(0))],{type:'image/png'}));
window.mount=()=>{
 $('#attachment-host').replaceChildren();
 const host=document.createElement('div'),outer=document.createElement('div'),inner=document.createElement('div'),card=document.createElement('div'),image=document.createElement('img');
 card.dataset.testid='attachment-image-card';image.alt=fileName;image.src=previewURL;card.append(image);inner.append(card);outer.append(inner);host.append(outer);$('#attachment-host').append(host);
 let state=normal();
 if(scenario==='preexisting-uploading'||scenario==='uploading-preview')state={fileName,status:'Uploading',uploadPercent:0,fileKey:'',imageList:[{url:previewURL}]};
 if(scenario==='lowercase-normal')state.status='nOrMaL';
 if(scenario==='missing-key')state.fileKey='';
 if(scenario==='low-percent')state.uploadPercent=99;
 if(scenario==='dimension-ready'){delete state.status;state.imageWidth=64;state.imageHeight=64;}
 if(scenario==='unknown-status-dimensions'){state.status='Decoded';state.imageWidth=64;state.imageHeight=64;}
 if(scenario==='ordinary-dimensions'){delete state.status;state.width=64;state.height=64;}
 if(scenario==='no-dimensions'){delete state.status;}
 if(['failed','error','cancelled','aborted','uploading-complete'].includes(scenario)){state.status={failed:'Failed',error:'Error',cancelled:'Cancelled',aborted:'Aborted','uploading-complete':'Uploading'}[scenario];state.imageWidth=64;state.imageHeight=64;}
 if(scenario==='mismatched-name')state.fileName='another-file.jpg';
 if(scenario==='explicit-name'){card.dataset.fileName=fileName;image.alt='misleading-preview.jpg';}
 if(scenario==='duplicate-cards'){const duplicate=card.cloneNode(true);inner.append(duplicate);}
 const props={children:{props:{attachmentStates:[state]}}};
 if(scenario==='duplicate-state')props.children.props.attachmentStates.push({...state});
 if(scenario==='conflicting-state')props.children.props.attachmentStates.push({...state,status:'Uploading',uploadPercent:0,fileKey:''});
 if(scenario==='over-budget')props.children.props.attachmentStates=Array.from({length:1001},(_,index)=>index?{...state,fileName:'unrelated-'+index+'.jpg'}:state);
 if(scenario==='getter'){delete props.children.props.attachmentStates;Object.defineProperty(props.children.props,'attachmentStates',{get(){synthetic.getterCalls++;return[state]}});}
 if(scenario==='deep-only'){delete props.children.props.attachmentStates;let deep={attachmentStates:[state]};for(let index=0;index<8;index++)deep={children:deep};props.children=deep;}
 if(scenario==='foreign-root'){document.body.__reactProps$foreign=props;}
 else if(scenario==='fiber-only'){host.__reactFiber$fixture={memoizedProps:props};}
 else host.__reactProps$fixture=props;
 if(scenario==='ancestor-conflict')$('#input-engine-container').__reactProps$fixture={attachmentStates:[{...state,status:'Uploading',uploadPercent:0,fileKey:''}]};
 if(scenario.startsWith('current-')){
  const input=$('#input-engine-container'),container={current:null};
  const oldState={...normal(),status:'Uploading',uploadPercent:85,fileKey:''},currentState={...normal(),imageWidth:784,imageHeight:1168};
  // The DOM props are deliberately stale. The test graph separately describes
  // which rendered branch is committed; alternate success alone is insufficient.
  host.__reactProps$fixture={children:{props:{attachmentStates:[{...oldState,uploadPercent:0}]}}};
  const fiber=(tag,stateNode,memoizedProps={})=>({tag,stateNode,memoizedProps,return:null,child:null,sibling:null});
  const branch=entry=>{
   const root=fiber(3,container),body=fiber(5,document.body),outside=fiber(5,$('#foreign-card')),inputFiber=fiber(5,input),hostFiber=fiber(5,host),outerFiber=fiber(5,outer),component=fiber(0,null,{attachmentStates:[entry]}),innerFiber=fiber(5,inner),cardFiber=fiber(5,card);
   const chain=[root,body,inputFiber,hostFiber,outerFiber,component,innerFiber,cardFiber];for(let index=1;index<chain.length;index++){chain[index-1].child=chain[index];chain[index].return=chain[index-1]}
   body.child=outside;outside.return=body;outside.sibling=inputFiber;
   Object.defineProperty(body,'memoizedProps',{get(){synthetic.getterCalls++;throw Error('outside input props must not be read')}});
   Object.defineProperty(outside,'memoizedProps',{get(){synthetic.getterCalls++;throw Error('pruned sibling props must not be read')}});
   return{root,body,outside,input:inputFiber,host:hostFiber,outer:outerFiber,component,inner:innerFiber,card:cardFiber};
  };
  const previous=branch(oldState),committed=branch(currentState);
  for(const key of Object.keys(previous)){previous[key].alternate=committed[key];committed[key].alternate=previous[key]}
  input.__reactFiber$fixture=previous.input;card.__reactFiber$fixture=previous.card;container.current=committed.root;
  if(scenario==='current-pointer-ready'){Object.assign(oldState,normal(),{imageWidth:784,imageHeight:1168});Object.assign(currentState,{status:'Uploading',uploadPercent:85,fileKey:''});container.current=previous.root;state=oldState;}
  else state=currentState;
  if(scenario==='current-uploading-old-ready'){Object.assign(oldState,normal(),{imageWidth:784,imageHeight:1168});Object.assign(currentState,{status:'Uploading',uploadPercent:85,fileKey:''});}
  if(scenario==='current-policy-checking')currentState.status='PolicyChecking';
  if(scenario==='current-policy-blocked')currentState.status='PolicyBlocked';
  if(scenario==='current-retry')currentState.status='Retry';
  if(scenario==='current-no-current')container.current=null;
  if(scenario==='current-foreign-root')container.current=fiber(3,{current:committed.root});
  if(scenario==='current-unpaired-input')previous.input.alternate=fiber(5,input);
  if(scenario==='current-two-dom-pointers')input.__reactFiber$second=previous.input;
  if(scenario==='current-two-inputs'){const duplicate=fiber(5,input);committed.input.sibling=duplicate;duplicate.return=committed.body;}
  if(scenario==='current-two-cards'){const duplicate=fiber(5,card);committed.card.sibling=duplicate;duplicate.return=committed.inner;}
  if(scenario==='current-return-cycle')previous.input.return=previous.input;
  if(scenario==='current-child-cycle')committed.inner.child=committed.inner;
  if(scenario==='current-return-limit'){let next=previous.root;for(let index=0;index<514;index++)next={tag:0,return:next};previous.input.return=next;}
  if(scenario==='current-budget'){let next=committed.input;for(let index=0;index<10001;index++)next={tag:0,stateNode:null,child:next,sibling:null};committed.body.child=next;}
  if(scenario==='current-getter-root')Object.defineProperty(container,'current',{get(){synthetic.getterCalls++;return committed.root}});
  if(scenario==='current-getter-return')Object.defineProperty(previous.input,'return',{get(){synthetic.getterCalls++;return previous.body}});
  if(scenario==='current-getter-props')Object.defineProperty(committed.component,'memoizedProps',{get(){synthetic.getterCalls++;return{attachmentStates:[currentState]}}});
  if(scenario==='current-conflicting-states')committed.component.memoizedProps.attachmentStates.push({...currentState,status:'Uploading',uploadPercent:85,fileKey:''});
  if(scenario==='current-ancestor-conflict')committed.input.memoizedProps={attachmentStates:[{...currentState,status:'Uploading',uploadPercent:0,fileKey:''}]};
  if(scenario==='current-sibling-only'){committed.component.memoizedProps={};const sibling=fiber(5,$('#foreign-card'),{attachmentStates:[currentState]});committed.component.sibling=sibling;sibling.return=committed.outer;}
  if(scenario==='current-missing-card')committed.inner.child=null;
  if(!['current-alternate-ready','current-pointer-ready','current-uploading-old-ready'].includes(scenario))host.__reactProps$fixture={attachmentStates:[normal()]};
 }
 window.attachmentState=state;window.attachmentCard=card;
};
$('#owned-input').onchange=()=>{synthetic.ownedUploads++;window.mount()};$('#foreign-input').onchange=()=>synthetic.foreignUploads++;
$('#params').onclick=()=>{if($('#params').getAttribute('aria-expanded')==='true')return;$('#params').setAttribute('aria-expanded','true');$('#menu').innerHTML='<div role="menu" data-creation-params-panel-id="panel-1"><button id="wide">16:9</button><section><span>5s</span><div role="slider" tabindex="0">duration</div><span>5s</span><span>30s</span></section></div>';$('#wide').onclick=()=>{$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false')}};
document.addEventListener('keydown',event=>{if(event.key==='Escape'){$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false')}});
$('[data-testid="chat_input_send_button"]').onclick=()=>{synthetic.sends++;fetch('/__fixture/send',{method:'POST'})};
if(scenario==='preexisting-uploading')window.mount();
window.ready=true;
</script>`;}

async function fixture(scenario){
 const id=String(++serial),window=new BrowserWindow({show:false,width:1200,height:800,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:'chat-attachments-'+id}});windows.push(window);
 window.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(request,callback)=>{const owned=new URL(request.url).origin===base;if(!owned)externalRequests++;callback({cancel:!owned});});
 await window.loadURL(base+'/chat/?case='+scenario);assert.equal(await window.webContents.executeJavaScript('window.ready===true'),true);
 const execute=window.webContents.executeJavaScript.bind(window.webContents),observed=[];
 window.webContents.executeJavaScript=async(script,...args)=>{const value=await execute(script,...args);if(/"action":"(?:snapshot|attachment-read)"/.test(script)&&Array.isArray(value?.attachments))observed.push(structuredClone(value.attachments));return value;};
 const driver=createVideoDrivers({testOrigins:[base],stepTimeoutMs:220}),controller=new AbortController();
 const context={webContents:window.webContents,account:{id:'attachment-'+id,platform:'doubao'},taskId:'task-'+id,request:{kind:'video',platform:'doubao',generationMode:'chat',model:'seedance2.0fast',prompt,duration:5,ratio:'16:9',references:[{resourceId:'synthetic-reference'}],canvasId:'synthetic-canvas',nodeId:'synthetic-node',requestId:'request-'+id},approvedReferences:[{name,mime:'image/png',dataUrl:'data:image/png;base64,'+png}],signal:controller.signal,deadline:Date.now()+10000};
 return{window,driver,context,observed,async prepare(){context.owner=await driver.prepare(context);return context.owner;},snapshot:()=>execute('({state:JSON.parse(JSON.stringify(synthetic)),prompt:document.querySelector("textarea").value,previewLoaded:Boolean(document.querySelector("#attachment-host img")?.complete&&document.querySelector("#attachment-host img")?.naturalWidth)})')};
}

async function run(){try{
 site=createServer((request,response)=>{const url=new URL(request.url,'http://localhost');if(url.pathname==='/__fixture/send'){sendRequests++;response.writeHead(204);response.end();return;}if(url.pathname==='/favicon.ico'){response.writeHead(204);response.end();return;}response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});response.end(html(url.searchParams.get('case')||'normal'));});
 await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+site.address().port;trace('site ready');
 const existing=await fixture('preexisting-uploading');await existing.window.webContents.executeJavaScript('new Promise(resolve=>{const image=document.querySelector("#attachment-host img");if(image.complete)resolve();else image.onload=()=>resolve()})');
 await assert.rejects(existing.prepare(),/旧记录或附件/);assert.deepEqual(existing.observed[0],[{name,pending:true}]);assert.equal((await existing.snapshot()).previewLoaded,true);assert.equal((await existing.snapshot()).state.ownedUploads,0);assert.equal((await existing.snapshot()).state.sends,0);
 checks.push('Pre-existing Uploading/0/blob preview is pending and snapshot stops before a second upload or any send.');

 for(const scenario of ['normal','lowercase-normal','dimension-ready','unknown-status-dimensions','explicit-name','current-alternate-ready','current-pointer-ready']){
  const f=await fixture(scenario);await f.prepare();assert.equal((await f.driver.preflight(f.context)).ready,true);const state=await f.snapshot();assert.equal(state.prompt,prompt);assert.equal(state.state.ownedUploads,1);assert.equal(state.state.foreignUploads,0);assert.equal(state.state.sends,0);assert.equal(state.state.getterCalls,0);assert.deepEqual(f.observed.at(-1),[{name,pending:false}]);
  await f.window.webContents.executeJavaScript('attachmentState.status="Uploading";attachmentState.uploadPercent=0;attachmentState.fileKey=""');await assert.rejects(f.driver.preflight(f.context),/参考图上传完成状态/);assert.equal((await f.snapshot()).state.sends,0);
  checks.push(scenario+': exact unique card/state with percent100 + key prepares/preflights without sending; later Uploading state blocks preflight.');trace(scenario+' passed');
 }
 for(const scenario of ['uploading-preview','missing-key','low-percent','failed','error','cancelled','aborted','uploading-complete','ordinary-dimensions','no-dimensions','mismatched-name','duplicate-state','conflicting-state','duplicate-cards','ancestor-conflict','foreign-root','getter','fiber-only','deep-only','over-budget','current-uploading-old-ready','current-policy-checking','current-policy-blocked','current-retry','current-no-current','current-foreign-root','current-unpaired-input','current-two-dom-pointers','current-two-inputs','current-two-cards','current-return-cycle','current-child-cycle','current-return-limit','current-budget','current-getter-root','current-getter-return','current-getter-props','current-conflicting-states','current-ancestor-conflict','current-sibling-only','current-missing-card']){
  const f=await fixture(scenario);await assert.rejects(f.prepare(),error=>error.code==='CHAT_VIDEO_BLOCKED');const state=await f.snapshot();assert.equal(state.state.ownedUploads,1,scenario);assert.equal(state.state.foreignUploads,0);assert.equal(state.state.sends,0);assert.equal(state.state.getterCalls,0);assert.equal(state.prompt,'');assert.ok(f.observed.some(items=>items.length&&items.every(item=>item.pending===true)),scenario);
  checks.push(scenario+': no readiness, no prompt or send, no getter execution.');trace(scenario+' passed');
 }
 for(const window of windows){assert.equal(window.isVisible(),false);assert.equal(window.webContents.getLastWebPreferences().sandbox,true);assert.deepEqual(await window.webContents.executeJavaScript('({require:typeof require,process:typeof process})'),{require:'undefined',process:'undefined'});}
 assert.equal(sendRequests,0);assert.equal(externalRequests,0);
 await writeFile(process.env.OWB_ATTACHMENT_RESULT,JSON.stringify({ok:true,checks,sendRequests,externalRequests,scope:'Synthetic own Electron attachment-state observations only; legacy parameter/editor fixtures isolate this helper.'},null,2));
}catch(error){await writeFile(process.env.OWB_ATTACHMENT_RESULT,JSON.stringify({ok:false,checks,error:error.stack},null,2));}
finally{for(const window of windows)if(!window.isDestroyed())window.destroy();if(site){site.closeAllConnections();await new Promise(resolve=>site.close(resolve));}app.exit(0);}}
app.setPath('userData',process.env.OWB_ATTACHMENT_PROFILE);trace('module loaded');app.whenReady().then(run);
