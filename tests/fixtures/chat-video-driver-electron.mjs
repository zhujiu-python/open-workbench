import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { createChatVideoDriver } from '../../electron/chat-video-driver.mjs';

const checks = [], windows = [];
const trace = text => appendFileSync(process.env.OWB_CHAT_TEST_RESULT+'.trace', text+'\n');
let site, base, scenario = 'normal', activePlatform = 'dola', serial = 0;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=';
const prompt = 'synthetic exact prompt\nsecond line';
function html(pathname) {
  return `<!doctype html><meta charset="utf-8"><style>body{font:16px sans-serif}button{margin:4px}textarea{display:block;width:500px;height:80px}video{width:240px;height:140px}section span{display:block}</style><body><button id="mode">動画を作成</button><div id="tools" hidden><button id="model">モデル 2.5</button><button id="params" data-input-engine-actionbar-render-entry-key="video-generation-params-panel" data-creation-params-panel-id="panel-1" aria-expanded="false">9:16 · 15s</button></div><div id="menu"></div><input type="file" multiple accept="image/*"><div id="attachments"></div><textarea aria-label="prompt"></textarea><button data-testid="chat_input_send_button">发送</button><main id="messages"></main><script>
 const scenario=${JSON.stringify(scenario)}, platform=${JSON.stringify(activePlatform)}, restore=${JSON.stringify(pathname === '/chat/1000001')};
 window.synthetic={sends:0,clicked:0,ratio:'9:16',seconds:15,model:'2.5',uploaded:0};
 const $=selector=>document.querySelector(selector), closeMenu=()=>{$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false')};
 const update=()=>{$('#params').textContent=synthetic.ratio+' · '+synthetic.seconds+'s';$('#model').textContent='モデル '+synthetic.model};
 const add=(id,text,video)=>{const article=document.createElement('article');article.dataset.messageId=id;if(text){const p=document.createElement('p');p.textContent=text;article.append(p)}if(video){const element=document.createElement('video');element.src=${JSON.stringify(base)}+video;article.append(element)}$('#messages').append(article)};
 $('#mode').onclick=()=>{synthetic.clicked++;$('#tools').hidden=false};
 $('#model').onclick=()=>{$('#menu').innerHTML='<div role="listbox">'+(platform==='dola'?'<button id="fast">Dreamina Seedance 2.0高速</button>':'<button id="doubaoFast">Seedance 2.0 Fast</button>')+'<button id="model25">Dreamina Seedance 2.5</button></div>';if($('#fast'))$('#fast').onclick=()=>{synthetic.model='2.0高速';update();closeMenu()};$('#model25').onclick=()=>{synthetic.model='2.5';update();closeMenu()};if($('#doubaoFast'))$('#doubaoFast').onclick=()=>{synthetic.model='Seedance 2.0 Fast';update();closeMenu()}};
 $('#params').onclick=()=>{if($('#params').getAttribute('aria-expanded')==='true')return;$('#params').setAttribute('aria-expanded','true');$('#menu').innerHTML='<div role="menu" data-creation-params-panel-id="'+(scenario==='wrong-menu'?'other-panel':'panel-1')+'"><button id="wide">16:9</button><button id="tall">9:16</button><section><span id="seconds">'+synthetic.seconds+'s</span><div role="slider" aria-valuenow="2" tabindex="0">duration</div><span>5s</span><span>30s</span></section></div>';for(const [id,ratio] of [['wide','16:9'],['tall','9:16']])$('#'+id).onclick=()=>{if(scenario!=='mismatch')synthetic.ratio=ratio;update();closeMenu()};$('[role="slider"]').addEventListener('keydown',event=>{if(event.key==='Home')synthetic.seconds=5;if(event.key==='ArrowRight')synthetic.seconds+=5;$('#seconds').textContent=synthetic.seconds+'s';update()})};
 document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenu()});
 $('input[type="file"]').onchange=event=>{synthetic.uploaded=event.target.files.length;$('#attachments').replaceChildren();for(const file of event.target.files){const node=document.createElement('div');node.dataset.uploadStatus=scenario==='upload-pending'?'uploading':'success';node.dataset.fileName=file.name;node.textContent=file.name;$('#attachments').append(node)}};
 const send=()=>{synthetic.sends++;const text=$('textarea').value;$('textarea').value='';if(scenario==='unknown')return;if(scenario!=='same-conversation')history.pushState({},'', '/chat/1000001');add('user-new',text);if(scenario==='paid-after'){$('body').insertAdjacentHTML('beforeend','<div role="dialog">本次将消耗付费额度。是否继续生成？<button id="paid">确认生成</button></div>');$('#paid').onclick=()=>synthetic.clicked++;return}if(['old-mutated','old-anonymous'].includes(scenario)){$('video').src=${JSON.stringify(base)}+'/media/new.mp4';$('#messages').append($('video').closest('article'));return}if(scenario==='old-only')return;add('assistant-new','', '/media/new.mp4');if(scenario==='multi-result')add('assistant-another','', '/media/another.mp4')};
 $('[data-testid="chat_input_send_button"]').onclick=send;$('textarea').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();send()}});
 if(scenario==='formatter')$('textarea').addEventListener('input',()=>{$('textarea').value=$('textarea').value.replaceAll('\\n',' ')});
 if(scenario==='draft')$('textarea').value='different existing draft';
 if(scenario==='duplicate-editor')$('body').insertAdjacentHTML('beforeend','<textarea>second editor</textarea>');
 if(scenario==='duplicate-send')$('body').insertAdjacentHTML('beforeend','<button data-testid="chat_input_send_button">发送</button>');
 if(scenario==='challenge')$('body').insertAdjacentHTML('beforeend','<div role="dialog">安全验证：请输入验证码<button>继续</button></div>');
 if(scenario==='login')$('body').insertAdjacentHTML('beforeend','<button>登录</button>');
 if(scenario==='payment')$('body').insertAdjacentHTML('beforeend','<div role="dialog">付费额度是否继续？<button>确认</button></div>');
 if(['old-only','old-mutated','old-anonymous','same-conversation'].includes(scenario))add('assistant-old','old result', '/media/old.mp4');
 if(scenario==='old-anonymous')$('article').removeAttribute('data-message-id');
 if(restore){$('#messages').replaceChildren();add('user-new',${JSON.stringify(prompt)});add('assistant-new','', '/media/new.mp4')}
 window.ready=true;
 </script>`;
}
async function fixture(value = 'normal', platform = 'dola') {
  scenario = value;
  activePlatform = platform;
  const window = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, partition: `chat-driver-${++serial}` } });
  windows.push(window);
  await window.loadURL(base + (value === 'same-conversation' ? '/chat/9000000' : '/chat'));
  await window.webContents.executeJavaScript('window.ready===true');
  const driver = createChatVideoDriver({ testOrigins: [base], stepTimeoutMs: 350 });
  const controller = new AbortController();
  const context = { webContents: window.webContents, account: { id: 'synthetic', platform }, request: { kind: 'video', platform, generationMode: 'chat', model: 'seedance2.0fast', prompt, duration: 10, ratio: '16:9', references: [], canvasId: 'canvas', nodeId: 'node', requestId: 'request-'+serial }, taskId: 'task-'+serial, signal: controller.signal, deadline: Date.now()+15000, approvedReferences: [] };
  const snapshot = () => window.webContents.executeJavaScript('JSON.parse(JSON.stringify(window.synthetic))');
  return { window, driver, context, controller, snapshot, async prepare() { context.owner = await driver.prepare(context); return context.owner; }, async send() { await driver.preflight(context); await driver.submit(context); } };
}
async function run(){try {
  trace('app ready');
  site = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if(pathname.startsWith('/media/')){response.writeHead(200,{'Content-Type':'video/mp4'});response.end(Buffer.from([0,0,0,8,102,116,121,112]));return;}
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});response.end(html(pathname));
  });
  await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+site.address().port;
  const normal=await fixture();trace('normal fixture loaded');await normal.prepare();trace('normal prepared');
  assert.equal((await normal.snapshot()).sends,0);assert.equal(await normal.window.webContents.executeJavaScript('document.querySelector("textarea").value'),prompt);
  assert.ok(JSON.stringify(normal.context.owner).length<16000);assert.equal('prompt' in normal.context.owner,false);
  await normal.send();await new Promise(resolve=>setTimeout(resolve,50));
  const result=await normal.driver.read(normal.context);assert.equal(result.state,'succeeded');assert.equal(result.ownerKey,normal.context.owner.key);assert.equal(result.conversationId,'1000001');assert.equal(result.videoUrl,base+'/media/new.mp4');
  assert.equal((await normal.snapshot()).sends,1);await assert.rejects(normal.driver.submit(normal.context),/已尝试/);assert.equal((await normal.snapshot()).sends,1);
  checks.push('Dola: exact multiline prompt, actual native slider seconds, ratio/model readback, one Enter, attributed new conversation/video');
  normal.context.owner=JSON.parse(JSON.stringify(result.owner));
  const restarted=createChatVideoDriver({testOrigins:[base],stepTimeoutMs:350});
  await normal.window.loadURL(base+'/chat/1000001');
  assert.equal((await restarted.read(normal.context)).state,'succeeded');assert.equal((await normal.snapshot()).sends,0);
  await normal.window.loadURL(base+'/chat/1000002');assert.equal((await restarted.read(normal.context)).state,'waiting');assert.equal(new URL(normal.window.webContents.getURL()).pathname,'/chat/1000001');assert.equal((await restarted.read(normal.context)).state,'succeeded');
  checks.push('persisted owner survives renderer/driver restart; readonly recorded conversation navigation never sends');
  await normal.window.webContents.executeJavaScript('window.__owbChatVideoActiveScope="other-task";history.pushState({},"","/chat/2000001")');
  assert.equal((await restarted.read(normal.context)).state,'scope-changed');assert.equal(new URL(normal.window.webContents.getURL()).pathname,'/chat/2000001');
  await restarted.release(normal.context);assert.equal(await normal.window.webContents.executeJavaScript('window.__owbChatVideoActiveScope'),'other-task');
  assert.equal((await restarted.read({...normal.context,account:{id:'other-account',platform:'dola'}})).state,'scope-changed');
  checks.push('another active task and wrong account cannot be queried or navigate the current page');
  const doubao=await fixture('normal','doubao');await doubao.prepare();await doubao.send();assert.equal((await doubao.driver.read(doubao.context)).state,'succeeded');assert.equal((await doubao.snapshot()).sends,1);
  checks.push('Doubao shared-component candidate: unique DOM controls and one exact send button');
  for(const value of ['old-only','old-mutated','old-anonymous']){const f=await fixture(value);await f.prepare();await f.send();await new Promise(resolve=>setTimeout(resolve,40));assert.notEqual((await f.driver.read(f.context)).state,'succeeded',value);assert.equal((await f.snapshot()).sends,1)}
  checks.push('old videos, old message URL changes, and reordered anonymous old video nodes never qualify');
  const same=await fixture('same-conversation');await same.prepare();await same.send();await new Promise(resolve=>setTimeout(resolve,40));const sameResult=await same.driver.read(same.context);assert.equal(sameResult.state,'succeeded');assert.equal(sameResult.conversationId,'9000000');
  checks.push('same conversation requires newly identified user and assistant messages');
  const unrecorded=await fixture();await unrecorded.prepare();await unrecorded.send();await new Promise(resolve=>setTimeout(resolve,40));await unrecorded.window.loadURL(base+'/chat/1000001');assert.equal((await unrecorded.driver.read(unrecorded.context)).state,'scope-changed');assert.equal((await unrecorded.snapshot()).sends,0);
  checks.push('reload before conversation ownership is recorded cannot accept an unrelated apparent result');
  const multiple=await fixture('multi-result');await multiple.prepare();await multiple.send();await new Promise(resolve=>setTimeout(resolve,40));assert.equal((await multiple.driver.read(multiple.context)).state,'blocked');assert.equal((await multiple.snapshot()).sends,1);
  checks.push('multiple new videos stay blocked instead of choosing an arbitrary first result');
  for(const value of ['challenge','login','payment','wrong-menu','mismatch','draft','duplicate-editor','formatter']){const f=await fixture(value);await assert.rejects(f.prepare(),undefined,value);assert.equal((await f.snapshot()).sends,0,value)}
  checks.push('challenge/login/payment/wrong panel/summary mismatch/draft/duplicate editor/changed prompt all stop before send');
  const mutated=await fixture();await mutated.prepare();await mutated.window.webContents.executeJavaScript('document.querySelector("#model").textContent="モデル 2.5"');await assert.rejects(mutated.driver.preflight(mutated.context),/变化|不符/);assert.equal((await mutated.snapshot()).sends,0);
  checks.push('last preflight rejects model changed after preparation');
  const duplicate=await fixture('duplicate-send','doubao');await duplicate.prepare();await assert.rejects(duplicate.driver.submit(duplicate.context),/无法唯一/);assert.equal((await duplicate.snapshot()).sends,0);
  checks.push('ambiguous send button causes no click');
  const unknown=await fixture('unknown');await unknown.prepare();await unknown.send();await new Promise(resolve=>setTimeout(resolve,40));assert.equal((await unknown.driver.read(unknown.context)).state,'waiting');await assert.rejects(unknown.driver.submit(unknown.context),/已尝试/);assert.equal((await unknown.snapshot()).sends,1);
  checks.push('unacknowledged submission is queried without a second Enter');
  const paid=await fixture('paid-after');await paid.prepare();await paid.send();await new Promise(resolve=>setTimeout(resolve,40));assert.equal((await paid.driver.read(paid.context)).state,'blocked');assert.equal((await paid.snapshot()).sends,1);
  checks.push('post-submit paid confirmation is blocked without confirmation or resend');
  const refs=await fixture();refs.context.request.references=[{resourceId:'synthetic'}];refs.context.approvedReferences=[{dataUrl:'data:image/png;base64,'+png,mime:'image/png',name:'synthetic.png'}];await refs.prepare();assert.equal((await refs.snapshot()).uploaded,1);await refs.send();assert.equal((await refs.driver.read(refs.context)).state,'succeeded');
  const pending=await fixture('upload-pending');pending.context.request.references=refs.context.request.references;pending.context.approvedReferences=refs.context.approvedReferences;await assert.rejects(pending.prepare());assert.equal((await pending.snapshot()).sends,0);
  checks.push('only approved reference data reaches unique file input; pending upload never sends');
  const aborted=await fixture();await aborted.prepare();aborted.controller.abort();await assert.rejects(aborted.driver.submit(aborted.context),/中止/);assert.equal((await aborted.snapshot()).sends,0);
  const expired=await fixture();await expired.prepare();expired.context.deadline=Date.now()-1;await assert.rejects(expired.driver.submit(expired.context),/期限/);assert.equal((await expired.snapshot()).sends,0);
  checks.push('abort and deadline stop the final submit');
  assert.equal(normal.window.isVisible(),false);assert.equal(normal.window.webContents.getLastWebPreferences().nodeIntegration,false);assert.equal(normal.window.webContents.getLastWebPreferences().sandbox,true);
  checks.push('all fixture account renderers remain hidden and sandboxed with no Node');
  await writeFile(process.env.OWB_CHAT_TEST_RESULT,JSON.stringify({ok:true,checks},null,2));
}catch(error){await writeFile(process.env.OWB_CHAT_TEST_RESULT,JSON.stringify({ok:false,checks,error:error.stack},null,2));}
finally{for(const window of windows)if(!window.isDestroyed())window.destroy();if(site){site.closeAllConnections();await new Promise(resolve=>site.close(resolve));}app.exit(0);}}
app.setPath('userData', process.env.OWB_CHAT_TEST_PROFILE);
trace('module loaded');
app.whenReady().then(run);
