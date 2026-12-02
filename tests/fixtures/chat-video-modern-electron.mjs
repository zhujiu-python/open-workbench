import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { createVideoDrivers } from '../../electron/video-drivers.mjs';

// The model menu and material-authorization modal follow observed UI contracts.
// Other controls retain the old synthetic schema; they are not site evidence.
const checks = [], windows = [], sends = new Map();
const prompt = 'synthetic modern menu prompt\nsecond line';
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const trace = message => appendFileSync(process.env.OWB_CHAT_MODERN_RESULT + '.trace', message + '\n');
let site, base, serial = 0, externalRequests = 0;

function html(scenario, id) {
  return `<!doctype html><meta charset="utf-8"><title>Synthetic modern model fixture</title>
  <style>body{font:16px sans-serif}button{margin:4px}textarea{display:block;width:500px;height:80px}section span,[role=menuitem] span{display:block}[role=menu]{border:1px solid #bbb;padding:8px;width:300px}video{width:240px;height:140px}</style>
  <body><button id="mode">生成视频</button><div id="tools" hidden>
    <button id="model" data-input-engine-actionbar-control-key="video-model" aria-controls="radix-owned-model-menu" aria-haspopup="menu" aria-expanded="false" data-state="closed">模型 Seedance 2.0 Mini</button>
    <button id="params" data-input-engine-actionbar-render-entry-key="video-generation-params-panel" data-creation-params-panel-id="panel-1" aria-expanded="false">9:16 · 15s</button>
  </div><div id="menu"></div><input type="file" multiple accept="image/*"><div id="attachments"></div><textarea aria-label="prompt"></textarea><button data-testid="chat_input_send_button">发送</button><main id="messages"></main>
  <div role="menu" id="unrelated-menu" aria-labelledby="unrelated-trigger"><div role="menuitem" id="decoy-fast"><span>Seedance 2.0 Fast</span><span>其他菜单中的同名选项</span></div></div>
  <script>
  const scenario=${JSON.stringify(scenario)},id=${JSON.stringify(id)},base=${JSON.stringify(base)};
  window.synthetic={sends:0,clicked:0,authorizationConfirmClicks:0,ratio:'9:16',seconds:15,model:scenario==='already-fast'?'Seedance 2.0 Fast':'Seedance 2.0 Mini',uploaded:0};
  window.modern={events:[],mounts:0,ownSelections:0,decoySelections:0,openedAt:0,mountedAt:0,selectedAt:0};
  const $=selector=>document.querySelector(selector);
  const closeMenu=()=>{$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false')};
  const closeModel=()=>{document.querySelector('[data-synthetic-model-portal]')?.remove();$('#model').setAttribute('aria-expanded','false');$('#model').dataset.state='closed'};
  const update=()=>{$('#params').textContent=synthetic.ratio+' · '+synthetic.seconds+'s';$('#model').textContent='模型 '+synthetic.model};
  update();
  $('#mode').onclick=()=>{synthetic.clicked++;$('#tools').hidden=false};
  $('#decoy-fast').onclick=()=>modern.decoySelections++;
  for(const type of ['pointerdown','mousedown','pointerup','mouseup','click'])$('#model').addEventListener(type,()=>modern.events.push(type));
  $('#model').addEventListener('pointerdown',event=>{
    if(event.button!==0||event.ctrlKey||$('#model').dataset.state==='open')return;
    $('#model').setAttribute('aria-expanded','true');$('#model').dataset.state='open';modern.openedAt=performance.now();
    setTimeout(()=>{
      modern.mounts++;modern.mountedAt=performance.now();
      const portal=document.createElement('div');portal.id=scenario==='wrong-menu-id'?'radix-foreign-model-menu':'radix-owned-model-menu';portal.role='menu';portal.dataset.slot='dropdown-menu-content';portal.dataset.syntheticModelPortal='';portal.setAttribute('aria-labelledby','model');
      const option=(name,description)=>{const node=document.createElement('div');node.role='menuitem';node.tabIndex=-1;for(const text of [name,description]){const span=document.createElement('span');span.textContent=text;node.append(span)}node.onclick=()=>{modern.ownSelections++;modern.selectedAt=performance.now();synthetic.model=name;update();closeModel()};portal.append(node)};
      option('Seedance 2.0 Fast','快速出片选择');option('Seedance 2.0 Mini','轻量出片选择');
      if(scenario==='two-owned-options')option('Seedance 2.0 Fast','同一菜单的重复选项');
      document.body.append(portal);
    },140);
  });
  // Legacy synthetic parameter, slider and editor controls isolate the model fix.
  $('#params').onclick=()=>{if($('#params').getAttribute('aria-expanded')==='true')return;$('#params').setAttribute('aria-expanded','true');$('#menu').innerHTML='<div role="menu" data-creation-params-panel-id="panel-1"><button id="wide">16:9</button><button id="tall">9:16</button><section><span id="seconds">'+synthetic.seconds+'s</span><div role="slider" aria-valuenow="2" tabindex="0">duration</div><span>5s</span><span>30s</span></section></div>';for(const [id,ratio] of [['wide','16:9'],['tall','9:16']])$('#'+id).onclick=()=>{synthetic.ratio=ratio;update();closeMenu()};$('[role="slider"]').addEventListener('keydown',event=>{if(event.key==='Home')synthetic.seconds=5;if(event.key==='ArrowRight')synthetic.seconds+=5;$('#seconds').textContent=synthetic.seconds+'s';update()})};
  document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenu()});
  const add=(id,text,video)=>{const article=document.createElement('article');article.dataset.messageId=id;if(text){const p=document.createElement('p');p.textContent=text;article.append(p)}if(video){const element=document.createElement('video');element.preload='none';element.src=base+video;article.append(element)}$('#messages').append(article)};
  const send=()=>{synthetic.sends++;fetch(base+'/__fixture/send?id='+id,{method:'POST',body:'synthetic-only'});const text=$('textarea').value;$('textarea').value='';history.pushState({},'', '/chat/1000001');add('user-new',text);if(['alertdialog-authorization','dialog-comma-authorization'].includes(scenario)){const modal=document.createElement('div');modal.role=scenario==='alertdialog-authorization'?'alertdialog':'dialog';const wording=scenario==='alertdialog-authorization'?'你在本功能中上传、使用的素材，均已获充分授权，无侵权违法风险。':'你在本功能中上传、使用的素材,  均已获充分授权，无侵权违法风险。';modal.textContent='安全确认 '+wording;const confirm=document.createElement('button');confirm.textContent='我已了解';confirm.onclick=()=>synthetic.authorizationConfirmClicks++;modal.append(confirm);document.body.append(modal);return}add('assistant-new','', '/media/new.mp4')};
  $('[data-testid="chat_input_send_button"]').onclick=send;
  $('textarea').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();send()}});
  window.ready=true;
  </script>`;
}

async function fixture(scenario = 'normal') {
  const id = String(++serial), controller = new AbortController();
  const window = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, partition: 'chat-modern-' + id } });
  windows.push(window);
  window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (request, callback) => {
    const allowed = new URL(request.url).origin === base;
    if (!allowed) externalRequests++;
    callback({ cancel: !allowed });
  });
  await window.loadURL(base + '/chat/?case=' + scenario + '&id=' + id);
  assert.equal(await window.webContents.executeJavaScript('window.ready===true'), true);
  const driver = createVideoDrivers({ testOrigins: [base], stepTimeoutMs: 650 });
  const context = { webContents: window.webContents, account: { id: 'modern-' + id, platform: 'doubao' }, taskId: 'task-' + id, request: { kind: 'video', platform: 'doubao', generationMode: 'chat', model: 'seedance2.0fast', prompt, duration: 10, ratio: '16:9', references: [], canvasId: 'synthetic-canvas', nodeId: 'synthetic-node', requestId: 'request-' + id }, approvedReferences: [], signal: controller.signal, deadline: Date.now() + 10000 };
  const snapshot = () => window.webContents.executeJavaScript('({state:JSON.parse(JSON.stringify(synthetic)),modern:JSON.parse(JSON.stringify(modern)),prompt:document.querySelector("textarea").value})');
  return { id, window, driver, context, controller, snapshot, async prepare() { context.owner = await driver.prepare(context); return context.owner; } };
}

async function until(predicate) {
  const end = Date.now() + 3000;
  while (Date.now() < end) { if (await predicate()) return; await delay(15); }
  throw Error('Synthetic observation timed out');
}

async function run() {
  try {
    trace('app ready');
    site = createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/__fixture/send') { const id = url.searchParams.get('id'); sends.set(id, (sends.get(id) || 0) + 1); response.writeHead(204); response.end(); return; }
      if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
      if (url.pathname.startsWith('/media/')) { response.writeHead(200, { 'Content-Type': 'video/mp4' }); response.end(Buffer.from([0,0,0,8,102,116,121,112])); return; }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html(url.searchParams.get('case') || 'normal', url.searchParams.get('id') || '0'));
    });
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + site.address().port;

    const clickOnly = await fixture();
    await clickOnly.window.webContents.executeJavaScript('document.querySelector("#mode").click();document.querySelector("#model").click()');
    await delay(220);
    const clicked = await clickOnly.snapshot();
    assert.deepEqual(clicked.modern.events, ['click']);
    assert.equal(clicked.modern.mounts, 0);
    assert.equal(await clickOnly.window.webContents.executeJavaScript('document.querySelector("#model").getAttribute("aria-expanded")'), 'false');
    checks.push('Control: click() alone never opens the pointerdown-only model menu.');
    trace('click-only control passed');

    const normal = await fixture();
    await normal.prepare();
    const prepared = await normal.snapshot();
    assert.ok(prepared.modern.events.includes('pointerdown'));
    assert.equal(prepared.modern.mounts, 1);
    assert.equal(prepared.modern.ownSelections, 1);
    assert.equal(prepared.modern.decoySelections, 0);
    assert.ok(prepared.modern.mountedAt - prepared.modern.openedAt >= 100);
    assert.ok(prepared.modern.selectedAt >= prepared.modern.mountedAt);
    assert.equal(prepared.state.model, 'Seedance 2.0 Fast');
    assert.equal(prepared.state.ratio, '16:9'); assert.equal(prepared.state.seconds, 10);
    assert.equal(prepared.prompt, prompt); assert.equal(prepared.state.sends, 0);
    assert.equal(sends.get(normal.id) || 0, 0);
    assert.equal((await normal.driver.preflight(normal.context)).ready, true);
    assert.equal((await normal.snapshot()).state.sends, 0);
    checks.push('prepare/preflight wait for delayed aria-controls-owned DIV menuitems, match the first line, ignore the visible same-name decoy, and never send.');
    trace('normal prepared and preflight passed');

    await normal.driver.submit(normal.context);
    await until(() => sends.get(normal.id) === 1);
    const result = await normal.driver.read(normal.context);
    assert.equal(result.state, 'succeeded');
    assert.equal(result.videoUrl, base + '/media/new.mp4');
    assert.equal((await normal.snapshot()).state.sends, 1);
    await assert.rejects(normal.driver.submit(normal.context), /已尝试/);
    assert.equal(sends.get(normal.id), 1);
    checks.push('Only explicit submit sends once to the loopback fixture; a second submit is refused and the new synthetic result is attributed.');
    trace('single-send passed');

    for (const scenario of ['alertdialog-authorization','dialog-comma-authorization']) {
      const guarded=await fixture(scenario);await guarded.prepare();assert.equal((await guarded.snapshot()).state.sends,0);
      await guarded.driver.submit(guarded.context);await until(()=>sends.get(guarded.id)===1);
      for(let poll=0;poll<2;poll++){
        const observed=await guarded.driver.read(guarded.context);assert.equal(observed.state,'blocked');assert.equal(observed.ownerKey,guarded.context.owner.key);assert.equal(observed.reason,'页面要求用户自行确认素材授权。');
      }
      await assert.rejects(guarded.driver.submit(guarded.context),/已尝试/);
      const state=await guarded.snapshot();assert.equal(state.state.sends,1);assert.equal(state.state.authorizationConfirmClicks,0);assert.equal(sends.get(guarded.id),1);
      checks.push(scenario+': comma/space material-rights warning returns the fixed manual-authorization reason after one send; repeated reads never confirm or resend.');
      trace(scenario+' passed');
    }

    const selected = await fixture('already-fast'); await selected.prepare();
    const selectedState = await selected.snapshot();
    assert.deepEqual(selectedState.modern.events, []); assert.equal(selectedState.modern.mounts, 0);
    assert.equal(selectedState.prompt, prompt); assert.equal(selectedState.state.sends, 0);
    checks.push('An already selected Fast model is read back without opening or selecting a menu.');

    for (const scenario of ['two-owned-options', 'wrong-menu-id']) {
      const negative = await fixture(scenario);
      await assert.rejects(negative.prepare(), error => error.code === 'CHAT_VIDEO_BLOCKED');
      const state = await negative.snapshot();
      assert.equal(state.modern.mounts, 1); assert.equal(state.modern.ownSelections, 0); assert.equal(state.modern.decoySelections, 0);
      assert.equal(state.prompt, ''); assert.equal(state.state.sends, 0); assert.equal(sends.get(negative.id) || 0, 0);
      checks.push(scenario === 'two-owned-options' ? 'Two matching options inside the owned menu stop before selection/prompt/send.' : 'A matching option in a menu outside aria-controls, plus a same-name global decoy, cannot be selected.');
      trace(scenario + ' passed');
    }

    const canceled = await fixture();
    const preparing = canceled.prepare();
    const rejected = assert.rejects(preparing, error => error.code === 'VIDEO_INPUT_ABORTED');
    await until(async () => (await canceled.snapshot()).modern.events.includes('pointerdown'));
    canceled.controller.abort();
    await rejected; await delay(260);
    const canceledState = await canceled.snapshot();
    assert.equal(canceledState.modern.mounts, 1); assert.equal(canceledState.modern.ownSelections, 0); assert.equal(canceledState.modern.decoySelections, 0);
    assert.equal(canceledState.prompt, ''); assert.equal(canceledState.state.sends, 0);
    checks.push('Abort before the delayed portal mounts leaves all later selection, prompt insertion and sends at zero.');

    for (const window of windows) {
      assert.equal(window.isVisible(), false);
      assert.equal(window.webContents.getLastWebPreferences().sandbox, true);
      assert.equal(window.webContents.getLastWebPreferences().nodeIntegration, false);
      assert.deepEqual(await window.webContents.executeJavaScript('({require:typeof require,process:typeof process})'), { require: 'undefined', process: 'undefined' });
    }
    checks.push('Every renderer is a real hidden, sandboxed Electron page with no Node globals. All traffic is synthetic loopback.');
    assert.equal(externalRequests, 0);
    await writeFile(process.env.OWB_CHAT_MODERN_RESULT, JSON.stringify({ ok: true, checks, externalRequests, syntheticSends: Object.fromEntries(sends), scope: 'Observed model menu and material-authorization modal contracts; parameters/editor/upload retain legacy synthetic schema.' }, null, 2));
  } catch (error) {
    await writeFile(process.env.OWB_CHAT_MODERN_RESULT, JSON.stringify({ ok: false, checks, error: error.stack }, null, 2));
  } finally {
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
    if (site) { site.closeAllConnections(); await new Promise(resolve => site.close(resolve)); }
    app.exit(0);
  }
}

app.setPath('userData', process.env.OWB_CHAT_MODERN_PROFILE);
trace('module loaded');
app.whenReady().then(run);
