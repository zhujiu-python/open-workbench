const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=(q,root=document)=>root.querySelector(q);
const all=(q,root=document)=>[...root.querySelectorAll(q)];

export function createProxyDialog({api,getAccounts,hideView,showView,onChanged}={}){
  const dialog=document.createElement('dialog');dialog.id='proxy-dialog';dialog.setAttribute('aria-labelledby','proxy-title');document.body.append(dialog);
  let pool,accounts=[],single='',pane='pool',editing='',token='',busy=false,shown=false;
  let chosenAccounts=new Set(),chosenProxies=new Set();
  function status(message,error=false){const node=$('#proxy-status',dialog);if(node){node.textContent=message;node.classList.toggle('danger',error);}}
  function updateApply(){
    const apply=$('[data-proxy-action=apply]',dialog),hint=$('#proxy-apply-hint',dialog);if(apply)apply.disabled=busy||!token;if(!hint)return;
    hint.hidden=busy||Boolean(token);
    const failed=!$('#proxy-clear',dialog).checked&&pool?.proxies.some(proxy=>chosenProxies.has(proxy.id)&&proxy.testError);
    hint.textContent=failed?'所选代理最近测试失败，请到 IP 池重新测试，再预览分配。':'请先预览分配。新增或更换绑定时，只能选择测试通过的代理。';
  }
  function invalidate(){token='';const preview=$('#proxy-preview',dialog);if(preview)preview.textContent='';updateApply();}
  function resetEditor(){editing='';$('#proxy-editor',dialog).reset();$('#proxy-lines',dialog).classList.remove('show-secrets');$('#proxy-parent',dialog).type='password';$('#proxy-editor-label',dialog).textContent='添加代理，每行一个：host:port 或 host:port:username:password';$('#proxy-save',dialog).textContent='添加到 IP 池';}
  function testSummary(proxy){
    const previous=proxy.testedAt?`${proxy.exitIp} · ${new Date(proxy.testedAt).toLocaleString()}${proxy.elapsedMs===undefined?'':' · '+proxy.elapsedMs+' ms'}`:'';
    return proxy.testError?`失败${proxy.failedAt?' · '+new Date(proxy.failedAt).toLocaleString():''}\n${proxy.testError}${previous?'\n上次成功 '+previous:''}`:previous||'未测试';
  }
  function renderRows(){
    $('#proxy-rows',dialog).innerHTML=pool.proxies.map(proxy=>`<tr><td><label><input type="checkbox" data-pool-proxy="${esc(proxy.id)}" aria-label="选择 ${esc(proxy.name)}" ${chosenProxies.has(proxy.id)?'checked':''}></label></td><td>${esc(proxy.name+'\n'+proxy.address+(proxy.hasAuth?'（认证）':'')+(proxy.locked?' · 无法解密':''))}</td><td>${esc(testSummary(proxy))}</td><td>${proxy.boundCount}</td><td><button type="button" data-proxy-action="test-one" data-id="${esc(proxy.id)}">测试</button><button type="button" data-proxy-action="edit" data-id="${esc(proxy.id)}">编辑</button><button type="button" data-proxy-action="remove" data-id="${esc(proxy.id)}">删除</button></td></tr>`).join('');
    $('#proxy-account-rows',dialog).innerHTML=accounts.filter(account=>!single||account.id===single).map(account=>`<label><input type="checkbox" data-assign-account="${esc(account.id)}" ${chosenAccounts.has(account.id)?'checked':''}><span>${esc(account.name)}${account.group?' ['+esc(account.group)+']':''} · ${esc(pool.proxies.find(p=>p.id===pool.bindings[account.id])?.name||'系统网络')}</span></label>`).join('');
    $('#proxy-assign-rows',dialog).innerHTML=pool.proxies.map(proxy=>`<label><input type="checkbox" data-assign-proxy="${esc(proxy.id)}" ${chosenProxies.has(proxy.id)?'checked':''}><span>${esc(proxy.name)} · ${esc(proxy.testError||proxy.exitIp||'未测试')} · 已绑定 ${proxy.boundCount}</span></label>`).join('');
  }
  function switchPane(next){pane=next;$('#proxy-pool-pane',dialog).hidden=pane!=='pool';$('#proxy-assign-pane',dialog).hidden=pane!=='assign';all('[data-proxy-pane]',dialog).forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.proxyPane===pane)));$('#proxy-title',dialog).textContent=pane==='pool'?'IP 池':single?'账号代理设置':'批量设置代理';updateApply();}
  async function reload(){pool=await api('/proxy/list');chosenProxies=new Set([...chosenProxies].filter(id=>pool.proxies.some(proxy=>proxy.id===id)));renderRows();}
  async function operation(fn){if(busy)return;busy=true;const controls=all('button,input,textarea,select',dialog),disabled=controls.map(node=>node.disabled);controls.forEach(node=>node.disabled=true);updateApply();try{await fn();}catch(error){status(error.message,true);await reload().catch(()=>{});}finally{controls.forEach((node,index)=>node.disabled=disabled[index]);busy=false;if(shown){$('#proxy-close',dialog).disabled=false;all('button,input,textarea,select',dialog).forEach(node=>{if(!controls.includes(node))node.disabled=false;});updateApply();}}}
  async function close(){if(busy)return;shown=false;dialog.close();dialog.innerHTML='';pool=null;token='';editing='';chosenAccounts.clear();chosenProxies.clear();await showView();}
  async function open(next='pool',accountId=''){
    if(shown||busy)return;await hideView();
    try{
      accounts=getAccounts();single=accountId;chosenAccounts=new Set(single?[single]:[]);chosenProxies=new Set();editing='';token='';pool=await api('/proxy/list');
      if(single&&pool.bindings[single])chosenProxies.add(pool.bindings[single]);
      dialog.innerHTML=`<section><div class="dialog-title"><h2 id="proxy-title">IP 池</h2><button id="proxy-close" type="button" aria-label="关闭">×</button></div><div class="dialog-body"><div class="proxy-tabs"><button data-proxy-pane="pool" type="button">IP 池</button><button data-proxy-pane="assign" type="button">账号代理分配</button></div><div id="proxy-pool-pane"><p>独立代理使用 SOCKS5；本机中转可选 HTTP / SOCKS5。代理资料加密保存在本机。</p><div class="proxy-scroll"><table class="proxy-table"><thead><tr><th>选择</th><th>名称 / 地址</th><th>出口 IP / 测试时间</th><th>绑定</th><th>操作</th></tr></thead><tbody id="proxy-rows"></tbody></table></div><button type="button" data-proxy-action="test">测试所选代理</button><form id="proxy-editor" class="proxy-editor"><label><span>名称（可选）</span><input id="proxy-name" maxlength="60"></label><label><span id="proxy-editor-label">添加代理，每行一个：host:port 或 host:port:username:password</span><textarea id="proxy-lines" class="proxy-secret" rows="3" autocomplete="off" spellcheck="false"></textarea></label><label class="proxy-check"><input id="proxy-show" type="checkbox"><span>显示代理资料</span></label><label><span>本机中转（可选）</span><input id="proxy-parent" type="password" placeholder="http://127.0.0.1:端口 或 socks5://127.0.0.1:端口" autocomplete="off"></label><div class="proxy-tabs"><button class="primary" type="submit" id="proxy-save">添加到 IP 池</button><button type="button" data-proxy-action="reset">清空编辑</button></div></form></div><div id="proxy-assign-pane" hidden><p>共用 IP 只共用网络出口，各账号登录状态独立。固定出口代理才能保证 IP 持续不变。</p><label><span>每个 IP 最多绑定的账号数量（包含已有绑定）</span><input id="proxy-capacity" type="number" min="1" step="1" value="${pool.capacity||1}"></label><div class="proxy-tabs"><label class="proxy-check"><input id="proxy-replace" type="checkbox" ${single?'checked':''}><span>重新分配所选账号（默认保留已有绑定）</span></label><label class="proxy-check"><input id="proxy-clear" type="checkbox"><span>关闭所选账号独立代理，恢复系统网络</span></label></div><div class="proxy-columns"><div><button type="button" data-proxy-action="select-all">全选账号</button><div id="proxy-account-rows" class="proxy-choices"></div></div><div><p>按以下顺序使用所选代理（请先在 IP 池测试）</p><div id="proxy-assign-rows" class="proxy-choices"></div></div></div><div class="proxy-tabs"><button type="button" data-proxy-action="preview">预览分配</button><button type="button" class="primary" data-proxy-action="apply" disabled>保存并应用</button></div><p id="proxy-apply-hint">代理测试通过后，请先预览分配。</p><pre id="proxy-preview" class="proxy-preview"></pre></div><p id="proxy-status" role="status" aria-live="polite"></p></div></section>`;
      renderRows();switchPane(next);shown=true;dialog.showModal();
      $('#proxy-close',dialog).onclick=()=>void close();
      $('#proxy-editor',dialog).onsubmit=event=>{event.preventDefault();void operation(async()=>{invalidate();await api('/proxy/save','POST',{...(editing?{id:editing}:{}),name:$('#proxy-name',dialog).value,lines:$('#proxy-lines',dialog).value,parent:$('#proxy-parent',dialog).value});resetEditor();await reload();status('代理已保存');});};
    }catch(error){await showView();throw error;}
  }
  dialog.addEventListener('cancel',event=>{event.preventDefault();void close();});
  dialog.addEventListener('input',event=>{if(event.target.id!=='proxy-show')invalidate();});
  dialog.addEventListener('change',event=>{
    const input=event.target;
    if(input.id==='proxy-show'){$('#proxy-lines',dialog).classList.toggle('show-secrets',input.checked);$('#proxy-parent',dialog).type=input.checked?'text':'password';return;}
    if(input.dataset.poolProxy||input.dataset.assignProxy){const id=input.dataset.poolProxy||input.dataset.assignProxy;if(input.checked)chosenProxies.add(id);else chosenProxies.delete(id);renderRows();}
    if(input.dataset.assignAccount){if(input.checked)chosenAccounts.add(input.dataset.assignAccount);else chosenAccounts.delete(input.dataset.assignAccount);}
    invalidate();
  });
  dialog.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||button.disabled)return;
    if(button.dataset.proxyPane){switchPane(button.dataset.proxyPane);return;}
    const action=button.dataset.proxyAction;if(!action)return;
    if(action==='reset'){resetEditor();return;}
    if(action==='select-all'){const visible=accounts.filter(account=>!single||account.id===single),clear=visible.every(account=>chosenAccounts.has(account.id));for(const account of visible){if(clear)chosenAccounts.delete(account.id);else chosenAccounts.add(account.id);}renderRows();invalidate();return;}
    void operation(async()=>{
      if(action==='edit'){
        const row=pool.proxies.find(proxy=>proxy.id===button.dataset.id);if(row.boundCount)throw new Error('代理仍有账号绑定，请先解除绑定再编辑');
        const credentials=await api('/proxy/credentials/'+encodeURIComponent(row.id));editing=row.id;$('#proxy-name',dialog).value=row.name;$('#proxy-lines',dialog).value=credentials.proxy;$('#proxy-parent',dialog).value=credentials.parent;$('#proxy-editor-label',dialog).textContent='编辑代理（保存后需重新测试）';$('#proxy-save',dialog).textContent='保存代理';return;
      }
      if(action==='remove'){invalidate();await api('/proxy/remove','POST',{id:button.dataset.id});resetEditor();await reload();status('代理已移除');return;}
      if(action==='test'||action==='test-one'){
        invalidate();const ids=action==='test-one'?[button.dataset.id]:pool.proxies.filter(proxy=>chosenProxies.has(proxy.id)).map(proxy=>proxy.id);if(!ids.length)throw new Error('请选择要测试的代理');status('正在测试代理出口…');const results=await api('/proxy/test','POST',{ids});await reload();status(results.map(result=>`${pool.proxies.find(proxy=>proxy.id===result.id)?.name||'代理'}：${result.ok?result.ip+' · '+result.elapsedMs+' ms':result.message}`).join('\n'),results.some(result=>!result.ok));return;
      }
      if(action==='preview'){
        invalidate();const accountIds=accounts.filter(account=>chosenAccounts.has(account.id)).map(account=>account.id);if(!accountIds.length)throw new Error('请选择账号');
        const result=await api('/proxy/preview','POST',{accountIds,proxyIds:pool.proxies.filter(proxy=>chosenProxies.has(proxy.id)).map(proxy=>proxy.id),capacity:Number($('#proxy-capacity',dialog).value),replace:$('#proxy-replace',dialog).checked,clear:$('#proxy-clear',dialog).checked});
        token=result.token;$('#proxy-preview',dialog).textContent=result.changes.length?result.changes.map(change=>`${change.name}：${pool.proxies.find(proxy=>proxy.id===change.previous)?.name||'系统网络'} → ${pool.proxies.find(proxy=>proxy.id===change.proxyId)?.name||'系统网络'}`).join('\n'):'账号网络无需更改，仅保存数量设置。';status('分配预览已生成');return;
      }
      if(action==='apply'){
        const applying=token;if(!applying)throw new Error('请先预览分配');token='';
        const timer=setInterval(()=>{void api('/proxy/status/'+encodeURIComponent(applying)).then(value=>{const messages={confirm:'等待确认…',retest:'正在复测代理出口…',switch:'正在切换账号网络并保存…'};if(messages[value.stage])status(messages[value.stage]);}).catch(()=>{});},500);
        try{const result=await api('/proxy/apply','POST',{token:applying});status(result.canceled?'已取消，账号网络保持原样。':result.applied?`已应用到 ${result.applied} 个账号，相关页面已刷新。`:'数量设置已保存。');await reload();await onChanged?.();}finally{clearInterval(timer);}return;
      }
    });
  });
  return{open,close};
}
