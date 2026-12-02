import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createVideoDrivers } from '../../electron/video-drivers.mjs';

const checks=[],windows=[],prompt='Synthetic approved material prompt',name='reference-1.jpg';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=';
const declaration='你在本功能中上传、使用的素材，均已获充分授权，无侵权违法风险。违反前述承诺或存在不当使用本功能等违反《豆包使用规范》的行为，致使他人权益受损的，相关责任需由你自行承担。';
const trace=text=>appendFileSync(process.env.OWB_AUTHORIZATION_RESULT+'.trace',text+'\n');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let site,base,serial=0,externalRequests=0,sendRequests=0;

function html(scenario,platform){return `<!doctype html><meta charset="utf-8"><title>Synthetic material authorization</title>
<style>body{font:16px sans-serif}textarea{display:block;width:500px;height:80px}button{margin:4px}section span{display:block}[role=alertdialog],[role=dialog]{position:fixed;left:100px;top:80px;width:600px;background:white;border:1px solid black;padding:20px;z-index:10}.reference{width:80px;height:60px}</style><body>
<div id="input-engine-container"><button id="model">模型 ${platform==='dola'?'Dreamina Seedance 2.5':'Seedance 2.0 Fast'}</button><button id="params" data-input-engine-actionbar-render-entry-key="video-generation-params-panel" data-creation-params-panel-id="panel-1" aria-expanded="false">16:9 · 5s</button><div id="menu"></div><input type="file" multiple accept="image/*"><div id="attachments"></div><textarea aria-label="prompt"></textarea><button data-testid="chat_input_send_button">发送</button></div><button id="decoy-confirm">确认</button><main id="messages"></main>
<script>
const scenario=${JSON.stringify(scenario)},declaration=${JSON.stringify(declaration)},prompt=${JSON.stringify(prompt)},fileName=${JSON.stringify(name)};
window.synthetic={sends:0,acks:0,cancelClicks:0,decoyAcks:0,modalShown:false};const $=selector=>document.querySelector(selector);
$('#decoy-confirm').onclick=()=>synthetic.decoyAcks++;
$('input[type=file]').onchange=event=>{$('#attachments').replaceChildren();for(const file of event.target.files){const card=document.createElement('div');card.className='reference';card.dataset.uploadStatus='success';card.dataset.fileName=file.name;card.textContent=file.name;$('#attachments').append(card)}};
$('#params').onclick=()=>{if($('#params').getAttribute('aria-expanded')==='true')return;$('#params').setAttribute('aria-expanded','true');$('#menu').innerHTML='<div role="menu" data-creation-params-panel-id="panel-1"><button id="wide">16:9</button><section><span>5s</span><div role="slider" tabindex="0">duration</div><span>5s</span><span>30s</span></section></div>';$('#wide').onclick=()=>{$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false')}};
document.addEventListener('keydown',event=>{if(event.key==='Escape'){$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false')}});
window.accepted=()=>{for(const dialog of document.querySelectorAll('[role=alertdialog],[role=dialog]'))dialog.remove();$('#input-engine-container').removeAttribute('aria-hidden');$('#input-engine-container').style.filter='';$('textarea').value='';if(scenario!=='normal-no-dialog-same-page')history.pushState({},'', '/chat/1000001');const user=document.createElement('article');user.dataset.messageId='synthetic-user';user.textContent=prompt;$('#messages').append(user)};
window.showAuthorization=()=>{
 synthetic.modalShown=true;const dialog=document.createElement('div');dialog.role=scenario==='ordinary-dialog'?'dialog':'alertdialog';dialog.setAttribute('aria-modal','true');const title=document.createElement('h2');title.textContent='安全确认';const body=document.createElement('p');body.textContent=declaration+(scenario==='changed-declaration'?'附加未观察声明。':'');const confirm=document.createElement('button');confirm.textContent='确认';confirm.onclick=()=>{synthetic.acks++;if(scenario!=='ack-unknown')setTimeout(accepted,60)};dialog.append(title,body);if(scenario==='valid-authorization-with-cancel'){const cancel=document.createElement('button');cancel.textContent='取消';cancel.onclick=()=>synthetic.cancelClicks++;dialog.append(cancel)}dialog.append(confirm);document.body.append(dialog);
 $('#input-engine-container').setAttribute('aria-hidden','true');$('#input-engine-container').style.filter='blur(4px)';
 if(scenario==='duplicate-confirm')dialog.append(confirm.cloneNode(true));
 if(scenario==='multiple-dialogs')document.body.append(dialog.cloneNode(true));
 if(scenario==='payment'){const modal=document.createElement('div');modal.role='dialog';modal.textContent='支付确认：本次将消耗付费额度';document.body.append(modal)}
 if(scenario==='captcha'){const captcha=document.createElement('div');captcha.dataset.testid='captcha';captcha.style.cssText='width:100px;height:60px';dialog.append(captcha)}
 if(scenario==='login'){const login=document.createElement('button');login.textContent='登录';dialog.append(login)}
 const key=window.__owbChatVideoActiveScope,binding=window.__owbChatVideoScopes?.[key];
 if(scenario==='wrong-scope')window.__owbChatVideoActiveScope='foreign-task';
 if(scenario==='wrong-token')binding.token='foreign-token';
 if(scenario==='wrong-epoch')binding.materialSubmission.documentEpoch--;
 if(scenario==='changed-model')$('#model').textContent='模型 Seedance 2.0 Mini';
 if(scenario==='changed-params')$('#params').textContent='9:16 · 5s';
 if(scenario==='changed-prompt')$('textarea').value='another draft';
 if(scenario==='changed-reference')$('.reference').dataset.fileName='another-reference.jpg';
 if(scenario==='replaced-reference')$('.reference').replaceWith($('.reference').cloneNode(true));
};
const send=()=>{synthetic.sends++;fetch('/__fixture/send',{method:'POST'});if(scenario.startsWith('normal-no-dialog')){accepted();return;}setTimeout(showAuthorization,scenario==='cancel-late'?500:scenario==='deadline-late'?700:100)};
$('[data-testid=chat_input_send_button]').onclick=send;$('textarea').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();send()}});
window.ready=true;
</script>`;}

async function fixture(scenario,platform='doubao'){
 const id=String(++serial),window=new BrowserWindow({show:false,width:1200,height:800,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:'chat-authorization-'+id}});windows.push(window);
 window.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(request,callback)=>{const owned=new URL(request.url).origin===base;if(!owned)externalRequests++;callback({cancel:!owned})});
 await window.loadURL(base+'/chat/?case='+scenario+'&platform='+platform);assert.equal(await window.webContents.executeJavaScript('window.ready===true'),true);
 const driver=createVideoDrivers({testOrigins:[base],stepTimeoutMs:300}),controller=new AbortController();
 const context={webContents:window.webContents,account:{id:'authorization-'+id,platform},taskId:'task-'+id,request:{kind:'video',platform,generationMode:'chat',model:platform==='dola'?'dreamina-seedance2.5':'seedance2.0fast',prompt,duration:5,ratio:'16:9',references:[{resourceId:'synthetic-reference'}],canvasId:'synthetic-canvas',nodeId:'synthetic-node',requestId:'request-'+id},approvedReferences:[{name,mime:'image/png',dataUrl:'data:image/png;base64,'+png}],signal:controller.signal,deadline:Date.now()+10000};
 return{window,driver,context,controller,async prepare(){context.owner=await driver.prepare(context)},snapshot:()=>window.webContents.executeJavaScript('JSON.parse(JSON.stringify(synthetic))')};
}
async function until(predicate){const end=Date.now()+2500;while(Date.now()<end){if(await predicate())return;await delay(10)}throw Error('Synthetic observation timed out')}

async function run(){try{
 site=createServer((request,response)=>{const url=new URL(request.url,'http://localhost');if(url.pathname==='/__fixture/send'){sendRequests++;response.writeHead(204);response.end();return;}if(url.pathname==='/favicon.ico'){response.writeHead(204);response.end();return;}response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});response.end(html(url.searchParams.get('case')||'normal-no-dialog',url.searchParams.get('platform')||'doubao'))});await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+site.address().port;
 for(const scenario of ['normal-no-dialog','normal-no-dialog-same-page','valid-authorization','valid-authorization-with-cancel']){
  const f=await fixture(scenario);await f.prepare();assert.equal((await f.snapshot()).sends,0);const result=await f.driver.submit(f.context);const state=await f.snapshot();assert.equal(state.sends,1);assert.equal(state.acks,scenario.startsWith('valid-authorization')?1:0);assert.equal(state.cancelClicks,0);assert.equal(state.decoyAcks,0);assert.equal(result.materialAuthorizationConfirmed,scenario.startsWith('valid-authorization'));await assert.rejects(f.driver.submit(f.context),/已尝试/);assert.equal((await f.snapshot()).sends,1);checks.push(scenario+': one send, only the exact owned statement can acknowledge once, unrelated confirm untouched.');trace(scenario+' passed');
 }
 for(const scenario of ['changed-declaration','ordinary-dialog','duplicate-confirm','multiple-dialogs','payment','captcha','login','wrong-scope','wrong-token','wrong-epoch','changed-model','changed-params','changed-prompt','changed-reference','replaced-reference','approved-count']){
  const f=await fixture(scenario);await f.prepare();if(scenario==='approved-count')f.context.approvedReferences=[];await f.driver.submit(f.context).catch(error=>assert.ok(['CHAT_VIDEO_BLOCKED','VIDEO_INPUT_DETACHED'].includes(error.code),error.code));const state=await f.snapshot();assert.equal(state.sends,1,scenario);assert.equal(state.acks,0,scenario);assert.equal(state.decoyAcks,0);await assert.rejects(f.driver.submit(f.context),/已尝试/);assert.equal((await f.snapshot()).sends,1);checks.push(scenario+': no acknowledgement and no resubmission.');trace(scenario+' passed');
 }
 const unknown=await fixture('ack-unknown');await unknown.prepare();const uncertain=await unknown.driver.submit(unknown.context);assert.equal(uncertain.materialAuthorizationConfirmed,false);assert.equal((await unknown.snapshot()).acks,1);await assert.rejects(unknown.driver.submit(unknown.context),/已尝试/);assert.equal((await unknown.snapshot()).acks,1);assert.equal((await unknown.snapshot()).sends,1);checks.push('A confirmation without disappearance stays unconfirmed; neither confirmation nor send is retried.');
 const canceled=await fixture('cancel-late');await canceled.prepare();const pending=canceled.driver.submit(canceled.context);const rejected=assert.rejects(pending,error=>error.code==='VIDEO_INPUT_ABORTED');await until(async()=>(await canceled.snapshot()).sends===1);canceled.controller.abort();await rejected;await delay(600);assert.equal((await canceled.snapshot()).acks,0);assert.equal((await canceled.snapshot()).sends,1);checks.push('Cancel after one send prevents a later modal acknowledgement.');
 const expired=await fixture('deadline-late');await expired.prepare();expired.context.deadline=Date.now()+350;await assert.rejects(expired.driver.submit(expired.context),error=>['VIDEO_INPUT_TIMEOUT','CHAT_VIDEO_BLOCKED'].includes(error.code));await delay(800);assert.equal((await expired.snapshot()).acks,0);assert.equal((await expired.snapshot()).sends,1);checks.push('The existing submission deadline prevents acknowledgement of a late modal after one send.');
 const dola=await fixture('valid-authorization','dola');await dola.prepare();await dola.driver.submit(dola.context);await until(async()=>(await dola.snapshot()).modalShown);assert.equal((await dola.snapshot()).acks,0);assert.equal((await dola.snapshot()).sends,1);checks.push('The Dola path never auto-confirms a Doubao material statement.');
 for(const window of windows){assert.equal(window.isVisible(),false);assert.equal(window.webContents.getLastWebPreferences().sandbox,true);assert.deepEqual(await window.webContents.executeJavaScript('({require:typeof require,process:typeof process})'),{require:'undefined',process:'undefined'})}
 assert.equal(externalRequests,0);await until(()=>sendRequests===windows.length);await writeFile(process.env.OWB_AUTHORIZATION_RESULT,JSON.stringify({ok:true,checks,externalRequests,sendRequests,fixtureCount:windows.length,scope:'Synthetic hidden Electron only; no real platform/account/generation.'},null,2));
}catch(error){await writeFile(process.env.OWB_AUTHORIZATION_RESULT,JSON.stringify({ok:false,checks,error:error.stack},null,2));}
finally{for(const window of windows)if(!window.isDestroyed())window.destroy();if(site){site.closeAllConnections();await new Promise(resolve=>site.close(resolve))}app.exit(0)}}
app.setPath('userData',process.env.OWB_AUTHORIZATION_PROFILE);trace('module loaded');app.whenReady().then(run);
