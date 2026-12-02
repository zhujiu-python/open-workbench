import {createProxyDialog} from './desktop-proxy.js';
import {createLibraryDialog} from './desktop-library.js';
const $ = (selector, root=document) => root.querySelector(selector);
const esc = (value='') => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const platforms = {doubao:'豆包',jimeng:'即梦',qianwen:'千问',kimi:'Kimi',dola:'Dola',lovart:'Lovart',oiioii:'OiiOii',custom:'自定义网站'};
const defaults = {doubao:'https://www.doubao.com/chat/',jimeng:'https://jimeng.jianying.com/ai-tool/home',qianwen:'https://www.qianwen.com/',kimi:'https://www.kimi.com/',dola:'https://www.dola.com/chat/',lovart:'https://www.lovart.ai/zh/home',oiioii:'https://www.oiioii.ai/home',custom:''};
const platformLabel = id=>platforms[id]||({chatgpt:'ChatGPT'})[id]||id;
const avatar = id=>({doubao:'豆',jimeng:'梦',qianwen:'千',kimi:'K',dola:'D',lovart:'L',oiioii:'O',custom:'自'})[id]||platformLabel(id).slice(0,1);
let state={accounts:[],settings:{}}, tabs={tabs:[],activeId:null}, platform='all', group='all', query='', selecting=false, menuAccount=null;
const selection=new Set();
const automationPending=new Map();
const seenBrowserLoginMessages=new Set();
const seenNativeNotices=new Set();
let lastTabs='', lastAccountState='', viewHidden=false, closing=false;
const dialog=$('#desktop-dialog');
const noticeRegion=$('#desktop-notice');
function syncNoticeHost(){const host=document.querySelector('dialog[open]')||document.body;if(noticeRegion.parentElement!==host)host.append(noticeRegion);}
new MutationObserver(syncNoticeHost).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
const proxyDialog=createProxyDialog({api,getAccounts:()=>state.accounts,hideView,showView:async()=>{viewHidden=false;scheduleBounds();},onChanged:async()=>{await refresh();await pollTabs();}});
const libraryDialog=createLibraryDialog({api,hideView,showView:async()=>{viewHidden=false;scheduleBounds();}});

async function api(path,method='GET',data) {
  const response=await fetch(`/api${path}`,{method,headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||`操作失败 (${response.status})`);
  return result;
}
function notice(message,type='info'){syncNoticeHost();const toast=document.createElement('div');toast.className='desktop-toast'+(type==='error'?' error':type==='ok'?' ok':'');toast.textContent=message;noticeRegion.append(toast);noticeRegion.hidden=false;setTimeout(()=>{toast.remove();noticeRegion.hidden=!noticeRegion.childElementCount;},3200);}
function active(){return tabs.tabs.find(t=>t.id===tabs.activeId);}
function groupOptions(){const groups=[...new Set(state.accounts.map(a=>a.group).filter(Boolean))];$('#group-filter').innerHTML='<option value="all">全部分组</option>'+groups.map(g=>`<option value="${esc(g)}" ${g===group?'selected':''}>${esc(g)}</option>`).join('');}
function renderAccounts(){
  const focus=document.activeElement;const focusKey=$('#accounts').contains(focus)?['data-open','data-more','data-automation'].find(key=>focus.hasAttribute(key)):null;const focusValue=focusKey?focus.getAttribute(focusKey):null;
  const counts={all:state.accounts.length};for(const a of state.accounts)counts[a.platform]=(counts[a.platform]||0)+1;
  $('#platform-filters').innerHTML=[['all','全部'],...Object.entries(platforms)].filter(([id])=>counts[id]||id==='all').map(([id,name])=>`<button data-platform="${id}" aria-pressed="${id===platform}">${name} ${counts[id]||0}</button>`).join('');
  const list=state.accounts.filter(a=>(platform==='all'||a.platform===platform)&&(group==='all'||a.group===group)&&`${a.name} ${a.notes} ${a.group} ${Number(a.cooldownMarker?.until||0)>Date.now()?a.cooldownMarker.label||'':''}`.toLowerCase().includes(query.toLowerCase()));
  $('#accounts').innerHTML=list.length?list.map(a=>{
    const cooling=Number(a.cooldownMarker?.until||0)>Date.now();
    const cooldownTitle=a.cooldownMarker?.reason==='QUOTA_EXHAUSTED'?'该账号今日额度已用尽，已冷却至次日':'该账号连续三次收到大段非生成文字，今日已冷却，可从账号菜单删除';
    const enabled=automationPending.has(a.id)?automationPending.get(a.id):a.automationEnabled!==false&&Number(a.cooldownMarker?.until||0)<=Date.now();
    return `<div class="account-entry ${a.id===tabs.activeId?'active':''} ${cooling?'unusable':''}" role="listitem"><button class="account-open" data-open="${a.id}" title="打开 ${esc(a.name)}"><span class="account-avatar" data-platform-icon="${esc(a.platform)}" aria-hidden="true">${esc(avatar(a.platform))}</span><span class="account-copy"><span class="account-name-line"><strong>${esc(a.name)}</strong>${cooling?`<span class="account-cooldown-marker" title="${cooldownTitle}">（${esc(a.cooldownMarker.label||'无用账号 可删除')}）</span>`:''}</span><small>${esc(platformLabel(a.platform))}${a.group?' / '+esc(a.group):''}${a.notes?' / '+esc(a.notes):''}</small></span></button><div class="automation-slot"><button class="automation-switch" type="button" role="switch" aria-checked="${enabled}" aria-disabled="${automationPending.has(a.id)}" ${automationPending.has(a.id)?'disabled':''} aria-label="允许自动化：${esc(a.name)}" title="${enabled?'启用':'禁止调用'}" data-automation="${a.id}"><span></span></button></div><button class="account-more" data-more="${a.id}" aria-label="${esc(a.name)}账号操作">⋮</button>${menuAccount===a.id?`<div class="account-popover"><button data-edit="${a.id}">编辑资料</button><button data-proxy-account="${a.id}">代理设置</button><button class="danger" data-remove-account="${a.id}">移除账号</button></div>`:''}</div>`;
  }).join(''):`<p class="sidebar-empty">${state.accounts.length?'没有匹配的账号':'添加账号后，在这里快捷切换。'}</p>`;
  $('#account-count').textContent=selecting?`已选 ${selection.size} / ${state.accounts.length}`:`${state.accounts.length} 个账号`;
  if(focusKey)$('#accounts').querySelector(`[${focusKey}="${CSS.escape(focusValue)}"]`)?.focus({preventScroll:true});
}
function renderTabs(){
  const signature=JSON.stringify(tabs);if(signature===lastTabs)return;lastTabs=signature;
  for(const item of [...(tabs.notices||[])].reverse()){if(typeof item?.id!=='string'||typeof item.message!=='string'||seenNativeNotices.has(item.id))continue;seenNativeNotices.add(item.id);if(seenNativeNotices.size>200)seenNativeNotices.delete(seenNativeNotices.values().next().value);notice(item.message,item.type==='error'?'error':item.type==='ok'?'ok':'info');}
  $('#account-tabs').innerHTML=tabs.tabs.length?tabs.tabs.map(t=>`<div class="account-tab ${t.id===tabs.activeId?'active':''}"><button role="tab" aria-selected="${t.id===tabs.activeId}" data-tab="${t.id}" title="${esc(t.title||t.name)}"><span class="tab-avatar" data-platform-icon="${esc(t.platform||state.accounts.find(a=>a.id===t.id)?.platform||'custom')}" aria-hidden="true">${esc(avatar(t.platform||state.accounts.find(a=>a.id===t.id)?.platform||'custom'))}</span><span class="tab-name">${esc(t.name)}</span></button><button class="tab-close" data-close-tab="${t.id}" aria-label="关闭${esc(t.name)}标签">×</button></div>`).join(''):'<span class="tab-placeholder">尚未打开账号</span>';
  const tab=active();$('#page-address').textContent=tab?.url||'请选择左侧账号开始工作';$('#page-address').title=tab?.url||'';
  const login=tabs.browserLogin;
  if(login?.done&&!seenBrowserLoginMessages.has(login.attemptId)){seenBrowserLoginMessages.add(login.attemptId);if(seenBrowserLoginMessages.size>200)seenBrowserLoginMessages.delete(seenBrowserLoginMessages.values().next().value);notice(login.message);}
  $('[data-action=back]').disabled=!tab?.canGoBack;$('[data-action=forward]').disabled=!tab?.canGoForward;
  document.querySelectorAll('[data-action=reload]').forEach(b=>{b.disabled=!tab;});
  $('#browser-welcome').hidden=Boolean(tab)||Boolean(login&&!login.done);$('#browser-error').hidden=!tab?.error;
  $('#browser-error-message').textContent=tab?.error||'';
  $('#browser-state').textContent=login&&!login.done?login.message:tab?.error?'页面未能加载':tab?.loading?'网页加载中…':'就绪';
  $('#active-account-hint').textContent=tab?`${tab.name} / 独立会话`:'未选择账号';
  renderAccounts();scheduleBounds();
}
async function refresh(){state=await api('/state');const signature=JSON.stringify(state.accounts.map(a=>({...a,displayedCooling:Number(a.cooldownMarker?.until||0)>Date.now(),displayedEnabled:a.automationEnabled!==false&&Number(a.cooldownMarker?.until||0)<=Date.now()})));if(signature!==lastAccountState){lastAccountState=signature;lastTabs='';groupOptions();renderAccounts();}}
async function pollTabs(){tabs=await api('/desktop/tabs');renderTabs();await flushBounds();}
let boundsFrame=0,boundsTimer=0,boundsRevision=0,boundsSettled=0,boundsRun=null;
const boundsWaiters=[];
function cancelBoundsSchedule(){if(boundsFrame)cancelAnimationFrame(boundsFrame);if(boundsTimer)clearTimeout(boundsTimer);boundsFrame=0;boundsTimer=0;}
function viewInput(){
  const rect=$('#browser-slot').getBoundingClientRect(),bounds={x:Math.round(rect.x),y:Math.round(rect.y),width:Math.round(rect.width),height:Math.round(rect.height)};
  // A hidden/minimized layout must not erase the native view's last usable viewport.
  if(bounds.x<0||bounds.y<0||bounds.width<1||bounds.height<1)return{visible:false};
  return{visible:!viewHidden&&!document.querySelector('dialog[open]')&&!document.hidden&&Boolean(active())&&!active()?.error,bounds};
}
async function drainBounds(){
  try{
    while(!closing&&boundsSettled<boundsRevision){
      const revision=boundsRevision;let result,error;
      try{result=await api('/desktop/view','POST',viewInput());}catch(e){error=e;if(!closing)$('#browser-state').textContent=e.message;}
      boundsSettled=revision;
      while(boundsWaiters[0]?.revision<=revision){const waiter=boundsWaiters.shift();if(error)waiter.reject(error);else waiter.resolve(result);}
    }
  }finally{boundsRun=null;if(closing)while(boundsWaiters.length)boundsWaiters.shift().resolve({visible:false});}
}
function flushBounds(){
  cancelBoundsSchedule();if(closing)return Promise.resolve({visible:false});
  const revision=++boundsRevision,pending=new Promise((resolve,reject)=>boundsWaiters.push({revision,resolve,reject}));
  if(!boundsRun)boundsRun=Promise.resolve().then(drainBounds);return pending;
}
function scheduleBounds(){
  if(closing||boundsFrame||boundsTimer)return;
  const send=()=>{cancelBoundsSchedule();void flushBounds().catch(()=>{});};
  boundsFrame=requestAnimationFrame(send);boundsTimer=setTimeout(send,80);
}
// Main-process show/restore/focus notifications call this local renderer hook.
// It re-reads modal/visibility intent and never forces a remote view visible.
window.owbDesktopSyncView=flushBounds;
new ResizeObserver(scheduleBounds).observe($('#browser-slot'));
window.addEventListener('resize',scheduleBounds);
for(const event of ['focus','pageshow'])window.addEventListener(event,()=>{void flushBounds().catch(()=>{});});
document.addEventListener('visibilitychange',()=>{void flushBounds().catch(()=>{});});
window.addEventListener('beforeunload',()=>{closing=true;cancelBoundsSchedule();});
async function hideView(){viewHidden=true;await flushBounds();}
function field(label,name,value='',{options,type='text',required=false,area=false,help='',disabled=false,placeholder=''}={}){return `<label><span>${esc(label)}</span>${options?`<select name="${name}" ${required?'required':''} ${disabled?'disabled':''}>${options.map(([v,t])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(t)}</option>`).join('')}</select>`:area?`<textarea name="${name}" rows="3">${esc(value)}</textarea>`:`<input name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required?'required':''} ${disabled?'disabled':''} maxlength="${name==='name'?60:name==='group'?40:name==='notes'?100:4096}">`}${help?`<small>${esc(help)}</small>`:''}</label>`;}
async function formDialog(title,body,onSubmit,{submit='保存',onDelete,deleteLabel='删除账号',eyebrow='',description='',confirm:isConfirm=false,wide=false,variant=''}={}){
  await hideView();
  if(dialog.contains(noticeRegion))document.body.append(noticeRegion);
  dialog.className=[isConfirm?'confirm-dialog':'',wide?'wide-dialog':'',variant].filter(Boolean).join(' ');
  dialog.innerHTML=`<form><div class="dialog-title">${isConfirm?'<div class="danger-icon">!</div>':''}<div>${eyebrow?`<span class="reference-eyebrow">${esc(eyebrow)}</span>`:''}<h2 id="desktop-dialog-title">${esc(title)}</h2>${description?`<p>${esc(description)}</p>`:''}</div>${isConfirm?'':'<button type="button" data-dismiss aria-label="关闭对话框">×</button>'}</div><div class="dialog-body">${body}</div><p class="dialog-error" role="alert" hidden></p><div class="dialog-footer">${onDelete?`<button type="button" class="danger" id="delete-record">${deleteLabel}</button>`:''}<span class="spacer"></span><button type="button" data-dismiss>取消</button>${submit?`<button type="submit" class="primary">${esc(submit)}</button>`:''}</div></form>`;
  let dirty=false,busy=false;const form=$('form',dialog);form.addEventListener('input',()=>{dirty=true;});
  const close=()=>{if(busy)return;dialog.close();viewHidden=false;scheduleBounds();};
  dialog.oncancel=e=>{e.preventDefault();close();};dialog.querySelectorAll('[data-dismiss]').forEach(b=>b.onclick=close);
  dialog.onmousedown=event=>{if(event.target!==dialog)return;const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)close();};
  const error=e=>{if(variant==='account-dialog'){notice(e.message,'error');return;}const node=$('.dialog-error',dialog);node.textContent=e.message;node.hidden=false;};
  form.onsubmit=async e=>{e.preventDefault();if(busy||!form.reportValidity())return;busy=true;const b=$('[type=submit]',form);if(!b){busy=false;return;}b.disabled=true;try{const result=await onSubmit(Object.fromEntries(new FormData(form)));dirty=false;if(dialog.contains(form)){dialog.close();viewHidden=false;await refresh();scheduleBounds();await result?.afterClose?.();await pollTabs();}}catch(e){if(dialog.contains(form))error(e);else notice(e.message);}finally{busy=false;b.disabled=false;}};
  if(onDelete)$('#delete-record',dialog).onclick=async()=>{if(!confirm('确定删除所选账号资料？此操作不可撤销；已有网站登录状态不会转移到其他账号。'))return;try{await onDelete();dirty=false;dialog.close();viewHidden=false;await refresh();await pollTabs();scheduleBounds();}catch(e){error(e);}};
  dialog.showModal();return form;
}
async function editAccount(id){
  menuAccount=null;renderAccounts();
  const a=state.accounts.find(a=>a.id===id);
  const form=await formDialog(a?'编辑账号':'添加账号',
    field('平台','platform',a?.platform||'doubao',{options:Object.entries(platforms),required:true,disabled:Boolean(a)})+
    field('账号名称','name',a?.name,{placeholder:'例如：主账号 / 客户 A'})+
    `<div class="dialog-row">${field('分组','group',a?.group,{placeholder:'例如：客户账号'})}${field('备注','notes',a?.notes,{placeholder:'用途说明'})}</div>`+
    `<div id="custom-url-field" ${a?.platform==='custom'?'':'hidden'}>${field('网站地址','url',a?.url||defaults.doubao,{type:'url',placeholder:'https://example.com'})}</div>`+
    '<div class="isolation-tip"><span aria-hidden="true">✓</span><p><strong>登录状态独立保存</strong><br>每个账号使用单独的浏览器会话，不会互相串号。</p></div>',
    async data=>{const record=await api(`/accounts${a?'/'+a.id:''}`,a?'PATCH':'POST',{...a,...data});if(!a)return{afterClose:()=>api(`/accounts/${record.id}/open`,'POST',{})};},
    {submit:a?'保存修改':'创建账号',eyebrow:a?'EDIT WORKSPACE':'NEW WORKSPACE',variant:'account-dialog'});
  $('[name=platform]',form).onchange=e=>{$('[name=url]',form).value=defaults[e.target.value]||'';$('#custom-url-field',form).hidden=e.target.value!=='custom';};
}
async function editAccountProxy(id){
  menuAccount=null;renderAccounts();if(!state.accounts.some(a=>a.id===id))return;await proxyDialog.open('assign',id);
}
async function removeAccount(id){
  menuAccount=null;renderAccounts();const a=state.accounts.find(a=>a.id===id);if(!a)return;
  const form=await formDialog('移除这个账号？',`<p>“${esc(a.name)}”将从账号列表中移除。请选择是否同时清除本机登录数据。</p><div class="delete-choice-list"><button type="button" data-remove-policy="keep"><strong>仅移除账号</strong><span>保留 Cookie、缓存、登录状态和账号指纹</span></button><button type="button" class="danger" data-remove-policy="clear"><strong>移除账号并清除数据</strong><span>清除该账号的本机登录状态与浏览器数据，无法恢复</span></button></div>`,async()=>{},{submit:null,confirm:true,variant:'reference-remove-dialog remove-choice-dialog'});
  form.querySelectorAll('[data-remove-policy]').forEach(button=>button.onclick=async()=>{
    const clear=button.dataset.removePolicy==='clear';dialog.close();
    await formDialog(clear?'确认永久清除账号数据？':'确认仅移除账号？',`<p>${clear?`将移除“${esc(a.name)}”并永久删除该账号的 Cookie、缓存、登录状态和账号指纹。此操作无法恢复。`:`将从列表移除“${esc(a.name)}”，但保留其 Cookie、缓存、登录状态和账号指纹。`}</p>`,async()=>{const result=await api(`/accounts/${id}?clearData=${clear}`,'DELETE');if(result.restartRequired){notice('正在重启以完成账号数据清理…');await api('/desktop/restart','POST',{});}},{submit:clear?'确认清除并移除':'确认仅移除',confirm:true,variant:'reference-remove-dialog final-remove-dialog'});
    $('.dialog-footer [type=submit]',dialog)?.classList.add('danger-action');
  });
}

async function batchDelete(){
  const chosen=new Set();
  const form=await formDialog('批量删除账号及数据',`<label class="batch-select-all"><input type="checkbox" id="batch-all"><span>全选所有账号</span></label><div class="batch-delete-list">${state.accounts.map(a=>`<label class="batch-delete-item"><input type="checkbox" data-batch-account="${a.id}"><span class="batch-delete-avatar" aria-hidden="true">${esc(avatar(a.platform))}</span><span class="batch-delete-info"><strong>${esc(a.name)}</strong><span>${[platformLabel(a.platform),a.group,a.notes].filter(Boolean).map(esc).join(' · ')}</span></span></label>`).join('')}</div><p id="batch-count">已选择 0 个账号</p>`,async()=>{
    const ids=[...chosen].filter(id=>state.accounts.some(a=>a.id===id));if(!ids.length)return;
    dialog.close();
    await formDialog('确认批量永久删除？',`<p>将永久删除所选 ${ids.length} 个账号的 Cookie、缓存、登录状态和账号指纹。此操作无法恢复。</p>`,async()=>{
      const result=await api('/accounts/delete-batch','POST',{ids});
      notice(result.failedCount?`已删除 ${result.removedCount} 个账号，${result.failedCount} 个未完成清理的账号已保留。`:`已删除 ${result.removedCount} 个账号及数据。`);
      if(result.restartRequired){notice('正在重启以完成账号数据清理…');await api('/desktop/restart','POST',{});}
    },{submit:'确认永久删除',confirm:true,variant:'reference-remove-dialog final-remove-dialog batch-final-dialog'});
    $('[type=submit]',dialog).classList.add('danger-action');
  },{submit:'删除所选账号及数据',eyebrow:'BATCH REMOVE',description:'请选择要永久删除的账号，未选账号不会受到影响。',variant:'batch-delete-dialog'});
  $('.dialog-footer',form).prepend($('#batch-count',form));
  const submit=$('[type=submit]',form),all=$('#batch-all',form);submit.classList.add('danger-action');submit.disabled=true;
  const update=()=>{submit.disabled=!chosen.size;$('#batch-count',form).textContent=`已选择 ${chosen.size} 个账号`;all.checked=Boolean(state.accounts.length)&&chosen.size===state.accounts.length;all.indeterminate=Boolean(chosen.size)&&!all.checked;};
  all.onchange=()=>{chosen.clear();form.querySelectorAll('[data-batch-account]').forEach(input=>{input.checked=all.checked;if(input.checked)chosen.add(input.dataset.batchAccount);});update();};
  form.querySelectorAll('[data-batch-account]').forEach(input=>input.onchange=()=>{if(input.checked)chosen.add(input.dataset.batchAccount);else chosen.delete(input.dataset.batchAccount);update();});
}

async function openTool(id){await api(`/desktop/tools/${id}`,'POST',{});}
async function tabAction(id,action){if(!id)return;await api(`/desktop/tabs/${id}/${action}`,'POST',{});await pollTabs();}
async function downloadBackup(){
  await hideView();
  try{const result=await api('/desktop/accounts/backup','POST',{});if(!result.canceled)notice(`已完整备份 ${result.exported} 个账号。`);}
  finally{viewHidden=false;scheduleBounds();}
}
async function importAccounts(){
  await hideView();const operationId=crypto.randomUUID();let running=true;
  dialog.className='import-dialog';dialog.innerHTML=`<section><div class="dialog-title"><h2 id="desktop-dialog-title">账号导入</h2><button type="button" id="close-import-top" aria-label="关闭" disabled>×</button></div><div class="dialog-body"><p id="import-progress-status" role="status" aria-live="polite">请选择导入文件</p><p id="import-progress-result"></p><p>通过 Cookie TXT / JSON 导入的账号在整批登录核验通过后才保存到列表。</p></div><div class="dialog-footer"><button type="button" id="cancel-import">取消导入</button><span class="spacer"></span><button type="button" id="dismiss-import" disabled>关闭</button><button type="button" class="primary" id="view-imported" disabled>查看导入账号</button></div></section>`;
  const close=()=>{if(running)return;dialog.close();viewHidden=false;scheduleBounds();};dialog.oncancel=event=>{event.preventDefault();close();};$('#close-import-top',dialog).onclick=close;$('#dismiss-import',dialog).onclick=close;
  $('#view-imported',dialog).onclick=()=>{platform='all';group='all';query='';$('#account-search').value='';groupOptions();renderAccounts();close();};
  $('#cancel-import',dialog).onclick=async()=>{try{const status=await api('/desktop/accounts/cancel-import','POST',{operationId});if(status.cancelAccepted===false)$('#import-progress-status',dialog).textContent='正在完成账号保存，请稍候。';else $('#import-progress-status',dialog).textContent='正在取消导入并清理本次会话…';}catch(error){notice(error.message);}};
  const stages={selecting:'请选择导入文件',parsing:'正在校验账号文件…',identities:'正在恢复浏览器身份…',restoring:'正在恢复账号登录状态…',verifying:'正在核验账号登录…',publishing:'正在保存已核验账号…',compensating:'正在清理本次未完成的导入…',canceling:'正在取消导入…'};
  dialog.showModal();
  const timer=setInterval(()=>{if(running)void api('/desktop/accounts/import/'+operationId).then(status=>{if(!running||!dialog.open)return;$('#import-progress-status',dialog).textContent=stages[status.stage]||'正在导入…';$('#import-progress-result',dialog).textContent=status.total?`已处理 ${status.processed} / ${status.total} 个账号` :'';}).catch(()=>{});},500);
  try{
    const result=await api('/desktop/accounts/import','POST',{operationId});
    $('#import-progress-status',dialog).textContent=result.canceled?'导入已取消':result.ok?'账号导入完成':'账号导入未完成';
    $('#import-progress-result',dialog).textContent=result.canceled?'已取消导入，未新增账号':result.ok?`已导入 ${result.imported} 个账号${result.restoredSessions?`，恢复 ${result.restoredSessions} 份登录状态`:''}。`:(result.error||'本次未保存账号。');
    if(result.warning)$('#import-progress-result',dialog).textContent+=' '+result.warning;
    $('#view-imported',dialog).disabled=!result.published;if(result.published)await refresh();
  }catch(error){$('#import-progress-status',dialog).textContent='账号导入未完成';$('#import-progress-result',dialog).textContent=error.message;}
  finally{running=false;clearInterval(timer);$('#cancel-import',dialog).disabled=true;$('#close-import-top',dialog).disabled=false;$('#dismiss-import',dialog).disabled=false;}
}
async function proxyPool(){
  const pool=state.settings.proxyPool||[];
  const form=await formDialog('代理池',`<p>保存常用代理，然后在“批量设置代理”中选择。不会自动轮换或测试外网。</p><div>${pool.length?pool.map(p=>`<div class="pool-row"><span>${esc(p.name)}<small>${esc(p.url)}</small></span><button type="button" data-remove-proxy="${p.id}">移除</button></div>`).join(''):'<p>暂无代理</p>'}</div>${field('新代理名称','name','')}${field('新代理地址','url','',{help:'例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080'})}`,async data=>{const next=[...pool];if(data.url.trim())next.push({id:crypto.randomUUID(),name:data.name.trim()||'未命名代理',url:data.url.trim()});await api('/settings','PATCH',{proxyPool:next});});
  form.querySelectorAll('[data-remove-proxy]').forEach(b=>b.onclick=async()=>{if(!confirm('移除这个代理配置？已有账号使用的代理地址不变。'))return;const next=pool.filter(p=>p.id!==b.dataset.removeProxy);await api('/settings','PATCH',{proxyPool:next});dialog.close();viewHidden=false;await refresh();await proxyPool();});
}
async function batchProxy(){
  const ids=selection.size?[...selection]:state.accounts.filter(a=>(platform==='all'||a.platform===platform)&&(group==='all'||a.group===group)&&`${a.name} ${a.notes}`.toLowerCase().includes(query.toLowerCase())).map(a=>a.id);
  if(!ids.length){notice('先添加账号，再设置代理。');return;}
  const options=[['','直连（清除代理）'],...(state.settings.proxyPool||[]).map(p=>[p.url,p.name]),['custom','手动填写']];
  const form=await formDialog('批量设置账号代理',`<p>将修改 ${ids.length} 个${selection.size?'已选择':'当前筛选'}账号。打开中的账号会在重新激活时应用新配置。</p>${field('代理','proxy','',{options})}<div id="custom-proxy-field" hidden>${field('手动代理地址','customProxy','')}</div>`,async data=>{const proxy=data.proxy==='custom'?data.customProxy:data.proxy;for(const id of ids)await api(`/accounts/${id}`,'PATCH',{proxy});notice(`已更新 ${ids.length} 个账号代理`);},{submit:'应用到这些账号'});
  $('[name=proxy]',form).onchange=e=>{$('#custom-proxy-field',form).hidden=e.target.value!=='custom';};
}
function parseCSV(text){const rows=[];let row=[],field='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}else if(!quoted&&(c===','||c==='\n')){row.push(field.replace(/\r$/,''));field='';if(c==='\n'){rows.push(row);row=[];}}else field+=c;}row.push(field.replace(/\r$/,''));if(row.some(Boolean))rows.push(row);if(quoted)throw new Error('CSV 引号未闭合。');const headers=rows.shift()?.map(x=>x.trim());if(!headers?.includes('name'))throw new Error('CSV 首行需要 name,platform,url,group,notes,proxy 字段。');return rows.filter(r=>r.some(Boolean)).map(row=>Object.fromEntries(headers.map((k,i)=>[k,row[i]||''])));}
$('#desktop-import').onchange=async e=>{
  const file=e.target.files[0];if(!file)return;
  try{
    if(file.size>70*1024*1024)throw new Error('文件超过 70 MB，请通过数据目录迁移。');
    const content=await file.text();let data;
    if(file.name.toLowerCase().endsWith('.csv'))data=parseCSV(content.replace(/^\uFEFF/,''));else data=JSON.parse(content);
    if(!confirm('导入这份账号资料或工作台备份？记录将追加，已有记录保留。'))return;
    if(data.format==='open-workbench'||(!Array.isArray(data)&&data.version===1&&data.projects))await api('/import','POST',{data});
    else{const list=Array.isArray(data)?data:data.accounts;if(!Array.isArray(list)||list.length>1000)throw new Error('需要最多 1000 项的账号数组，或本工作台备份。');let count=0;for(const item of list){await api('/accounts','POST',{name:item.name,platform:item.platform||'custom',url:item.url,group:item.group||'',notes:item.notes||item.remark||'',proxy:item.proxy||''});count++;}notice(`已导入 ${count} 个账号资料；请分别登录。`);}
    await refresh();notice('导入完成');
  }catch(e){notice(e.message);}finally{e.target.value='';viewHidden=false;scheduleBounds();}
};
const actions={
  'about':()=>formDialog('开源重构说明','<p>此程序是根据原版流程独立重构的本地版本。原厂授权、卡密和许可证仍归原程序；这里不伪装原厂授权状态。</p><p>当前还原仍在逐项验证中，可在源码 docs/RESTORATION_STATUS.md 查看未完成差异。</p>',async()=>{},{submit:'关闭'}),
  'add-account':()=>editAccount(), 'backup':downloadBackup,'proxy-pool':()=>proxyDialog.open('pool'),'batch-proxy':()=>proxyDialog.open('assign'),
  'batch-delete':batchDelete,
  'library':()=>libraryDialog.open(),
  'reload':()=>tabAction(tabs.activeId,'reload'),'back':()=>tabAction(tabs.activeId,'back'),'forward':()=>tabAction(tabs.activeId,'forward'),
  'data-directory':()=>api('/desktop/reveal-data','POST',{}),'downloads':()=>api('/desktop/downloads','POST',{}),
  'batch-select':()=>{selecting=!selecting;if(!selecting)selection.clear();renderAccounts();},
  'delete-selected':async()=>{
    if(!selection.size)return;
    await hideView();
    try{
      if(!confirm(`删除已选 ${selection.size} 个账号资料并关闭其标签？本机浏览器登录目录不会迁移或分配给其他账号，此操作不可撤销。`))return;
      let removed=0;
      for(const id of [...selection]){await api(`/desktop/tabs/${id}/close`,'POST',{});await api(`/accounts/${id}`,'DELETE');selection.delete(id);removed++;}
      notice(`已删除 ${removed} 个账号资料`);await refresh();await pollTabs();
    }finally{viewHidden=false;scheduleBounds();}
  },
  'import-accounts':importAccounts,
};
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b||b.disabled)return;
  try{
    b.disabled=true;
    if(b.dataset.action)await actions[b.dataset.action]?.();
    else if(b.dataset.tool)await openTool(b.dataset.tool);
    else if(b.dataset.window)await api(`/desktop/window/${b.dataset.window}`,'POST',{});
    else if(b.dataset.open){await api(`/accounts/${b.dataset.open}/open`,'POST',{});await pollTabs();}
    else if(b.dataset.edit)await editAccount(b.dataset.edit);
    else if(b.dataset.more){menuAccount=menuAccount===b.dataset.more?null:b.dataset.more;renderAccounts();}
    else if(b.dataset.automation){const id=b.dataset.automation,enabled=b.getAttribute('aria-checked')==='true';if(automationPending.has(id))return;automationPending.set(id,enabled);renderAccounts();try{const result=await api(`/accounts/${id}/automation`,'POST',{enabled:!enabled});await refresh();if(result.message)notice(result.message);}finally{automationPending.delete(id);renderAccounts();document.querySelector(`[data-automation="${id}"]`)?.focus({preventScroll:true});}}
    else if(b.dataset.proxyAccount)await editAccountProxy(b.dataset.proxyAccount);
    else if(b.dataset.removeAccount)await removeAccount(b.dataset.removeAccount);
    else if(b.dataset.tab)await tabAction(b.dataset.tab,'activate');
    else if(b.dataset.closeTab)await tabAction(b.dataset.closeTab,'close');
    else if(b.dataset.platform){platform=b.dataset.platform;renderAccounts();}
  }catch(e){notice(e.message);}finally{if(b.dataset.action==='back')b.disabled=!active()?.canGoBack;else if(b.dataset.action==='forward')b.disabled=!active()?.canGoForward;else if(b.dataset.action==='reload')b.disabled=!active();else b.disabled=false;}
});
document.addEventListener('pointerdown',e=>{if(menuAccount&&!e.target.closest('.account-entry')){menuAccount=null;renderAccounts();}});
document.addEventListener('change',e=>{if(e.target.dataset.select){if(e.target.checked)selection.add(e.target.dataset.select);else selection.delete(e.target.dataset.select);renderAccounts();}});
$('#account-search').oninput=e=>{query=e.target.value;renderAccounts();};$('#group-filter').onchange=e=>{group=e.target.value;renderAccounts();};
$('#desktop-import').addEventListener('cancel',()=>{viewHidden=false;scheduleBounds();});
try{await refresh();await pollTabs();$('#browser-state').textContent='就绪';}catch(e){$('#browser-state').textContent=e.message;notice('桌面服务未就绪，请从 OpenWorkbench.exe 启动。');}
setInterval(()=>{if(!dialog.open&&!closing)void pollTabs().catch(()=>{});},1000);
setInterval(()=>{if(!dialog.open&&!closing)void refresh().catch(()=>{});},5000);
