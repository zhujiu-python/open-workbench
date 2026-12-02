import { mountCanvas } from './canvas.js';

const $ = (s, root = document) => root.querySelector(s);
const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ico = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${{
  projects:'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 4v16M8 10h13"/>',
  accounts:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  prompts:'<path d="M5 3h14v18H5zM9 7h6M9 11h6M9 15h4"/>',
  tasks:'<path d="m4 6 2 2 3-4m3 2h8M4 13h5m3 0h8M4 20h5m3 0h8"/>',
  assets:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="m9 3 1 3h4l1-3 3 2-1 3 2 3 3 1v3l-3 1-2 3 1 3-3 2-1-3h-4l-1 3-3-2 1-3-2-3-3-1v-3l3-1 2-3-1-3z"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9 8a3 3 0 0 1 6 0c0 3-3 2-3 5m0 3h.01"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m3 17 6-6 5 5 3-3 4 4"/><circle cx="16" cy="8" r="1"/>',
  video:'<rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  text:'<path d="M5 5h14M12 5v14M9 19h6"/>',
  upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  play:'<path d="m8 4 13 8-13 8z"/>',
}[name] || '<circle cx="12" cy="12" r="8"/>'}</svg>`;
const btn = (label, action, extra = '', cls = '') => `<button type="button" class="btn ${cls}" data-action="${action}" ${extra}>${label}</button>`;
const small = (label, action, extra = '') => btn(label, action, extra, 'quiet small');
const empty = (icon, title, text, action = '') => `<div class="empty"><span class="empty-icon">${ico(icon)}</span><h2>${esc(title)}</h2><p>${esc(text)}</p>${action}</div>`;
const kindName = {image:'图片',text:'文本',video:'视频',audio:'音频',file:'文件'};
const statusName = {queued:'待执行',pending:'待执行',running:'执行中',awaiting:'待录入结果',completed:'已完成',succeeded:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断',unknown:'待核对',draft:'草稿'};
const tabs = [['projects','创作项目'],['accounts','账号空间'],['prompts','提示词库'],['tasks','任务中心'],['assets','素材库'],['settings','模型与设置'],['help','使用说明']];
let state = null, route = {}, search = '', cleanupCanvas = null, messageTimer, lastFocus, busy = false;
let desktopStatus = {available:false};
let mediaStatus = {available:false};
let renderJob = null;
let shotView = sessionStorage.getItem('owb-shot-view') || 'table';
const selected = new Set();
let assetType = 'all', taskStatus = 'all';

async function api(url, method = 'GET', data) {
  const response = await fetch(`/api${url}`, { method, headers: data === undefined ? {} : {'Content-Type':'application/json'}, body: data === undefined ? undefined : JSON.stringify(data) });
  if (!response.ok) { const e = await response.json().catch(() => ({})); throw new Error(e.error || `请求失败 (${response.status})`); }
  return response.status === 204 ? null : response.json();
}
function notice(text, error = false) {
  clearTimeout(messageTimer); const box = $('#notice'); box.textContent = text; box.className = `notice${error ? ' error' : ''}`; box.hidden = false;
  messageTimer = setTimeout(() => { box.hidden = true; }, error ? 10000 : 4000);
}
function parseRoute() {
  const [path, query] = (location.hash.slice(1) || '/projects').split('?');
  const [, tab = 'projects', id] = path.split('/');
  route = {tab: tabs.some(t=>t[0]===tab) ? tab : 'projects', id, query: new URLSearchParams(query)};
  search = route.query.get('q') || '';
}
function navigate(tab, id = '') { location.hash = `/${tab}${id ? `/${id}` : ''}`; }
function currentProject() { return state?.projects.find(p=>p.id===route.id) || state?.projects[0]; }
async function refresh(renderPage = true) {
  state = await api('/state');
  $('#connection').textContent = '数据保存在本机';
  if (renderPage) render();
}
function header(title, subtitle, actions = '') {
  return `<div class="page-heading"><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div><div class="actions">${actions}</div></div>`;
}
function filterInput(placeholder) { return `<label class="search">${ico('search')}<span class="visually-hidden">${esc(placeholder)}</span><input type="search" id="search" value="${esc(search)}" placeholder="${esc(placeholder)}"></label>`; }
function badge(status) { return `<span class="badge ${['failed','interrupted'].includes(status) ? 'bad' : ['completed','succeeded'].includes(status) ? 'good' : ''}">${esc(statusName[status] || status)}</span>`; }
function date(s) { return s ? new Date(s).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '—'; }
function safeUrl(s) { try { const u = new URL(s, location.origin); return ['http:','https:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }
function resultMarkup(result, kind) {
  if (!result) return '<span class="muted">尚无结果</span>';
  const value = typeof result === 'string' ? result : JSON.stringify(result);
  const url = safeUrl(value);
  if (/^(https?:\/\/|\/media\/)/.test(value) && url) return `<a class="text-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看${esc(kindName[kind] || '')}结果</a>`;
  return `<span class="result-snippet">${esc(value.slice(0,130))}${value.length>130?'…':''}</span>`;
}
function render() {
  if (!state) return;
  cleanupCanvas?.(); cleanupCanvas = null;
  $('#navigation').innerHTML = tabs.map(([id,label])=>`<a href="#/${id}" ${route.tab===id?'aria-current="page"':''}>${ico(id)}<span>${label}</span>${id==='tasks' && state.tasks.some(t=>t.status==='running')?'<span class="nav-count">执行中</span>':''}</a>`).join('');
  const views = {projects:projectsView,accounts:accountsView,prompts:promptsView,tasks:tasksView,assets:assetsView,settings:settingsView,help:helpView};
  $('#main').innerHTML = views[route.tab]();
  if (route.tab==='projects' && currentProject() && shotView==='canvas') {
    const project = currentProject();
    cleanupCanvas = mountCanvas($('#canvas-host'), {project,onSave:async canvas=>{await api(`/projects/${project.id}`,'PATCH',{canvas}); await refresh(false);},onEditShot:id=>editShot(id),onCreateShot:()=>editShot()});
  }
  const input = $('#search');
  input?.addEventListener('input', () => {
    const start = input.selectionStart; search = input.value;
    const params = new URLSearchParams(location.hash.split('?')[1] || ''); if(search) params.set('q',search);else params.delete('q');
    history.replaceState(null,'',`${location.hash.split('?')[0]}${params.size?'?'+params:''}`);
    render(); $('#search')?.focus(); $('#search')?.setSelectionRange?.(start,start);
  });
}
function projectsView() {
  const project = currentProject();
  return header('创作项目','把想法拆成分镜，让每次生成都有来处。',btn(`${ico('plus')}新建项目`,'new-project','','primary')) +
  (!project ? `<div class="welcome"><div class="welcome-copy"><span class="large-mark" aria-hidden="true">${ico('projects')}</span><h2>从一个想法开始</h2><p>建立项目，写下分镜，再选择网页账号或模型接口完成创作。</p><div class="actions">${btn('创建第一个项目','new-project','','primary')}${btn('载入教学示例','seed-example','','quiet')}</div><p class="footnote">教学示例仅含文字，不会调用模型或消耗额度。</p></div><ol class="onboarding"><li><span>01</span><div><h3>组织故事</h3><p>分镜、提示词、时长集中编辑</p></div></li><li><span>02</span><div><h3>安排创作</h3><p>选择独立账号或自有模型接口</p></div></li><li><span>03</span><div><h3>归档结果</h3><p>保存素材，导出项目与字幕</p></div></li></ol></div>` :
  `<div class="workspace-layout"><aside class="project-list" aria-label="项目列表"><h2>我的项目 <span class="count">${state.projects.length}</span></h2>${state.projects.map(p=>`<a class="project-item ${p.id===project.id?'active':''}" href="#/projects/${p.id}"><strong>${esc(p.name)}</strong><span>${p.shots.length} 个分镜</span></a>`).join('')}</aside>
  <section class="project-workspace" aria-label="项目分镜"><div class="project-heading"><div><h2>${esc(project.name)}</h2><p>${esc(project.description || '为这个项目记录创作方向。')}</p></div><div class="actions">${small('编辑项目','edit-project')}${small('导出','export-project')}</div></div>
  <div class="project-meta"><span>${project.shots.length} 个分镜</span><span>${project.shots.reduce((n,s)=>n+Number(s.duration||0),0)} 秒计划时长</span><span>${project.shots.filter(s=>s.result).length} 个已有结果</span></div>
  <div class="toolbar"><div class="segmented" aria-label="分镜视图">${btn('分镜表','view-table',`aria-pressed="${shotView==='table'}"`,'quiet')}${btn('创作画布','view-canvas',`aria-pressed="${shotView==='canvas'}"`,'quiet')}</div><div class="actions">${small('合成成片','render-project')}${small('批量粘贴','paste-shots')}${small('加入任务','batch-tasks')}${btn(`${ico('plus')}添加分镜`,'new-shot','','primary')}</div></div>
  ${renderJob?`<div id="render-job">${renderJobMarkup()}</div>`:''}${shotView==='canvas' ? '<div id="canvas-host"></div>' : shotTable(project)}
  </section></div>`);
}
function shotTable(project) {
  const shots=project.shots.filter(s=>`${s.title} ${s.prompt}`.toLowerCase().includes(search.toLowerCase()));
  if(!project.shots.length) return empty('projects','还没有分镜','添加一个镜头，或把现有脚本按段落批量粘贴进来。',btn('添加第一个分镜','new-shot','','primary'));
  return `<div class="table-options">${filterInput('搜索分镜与提示词')}<span class="muted">已选 ${[...selected].filter(id=>project.shots.some(s=>s.id===id)).length} 项</span></div><div class="table-scroll" tabindex="0" role="region" aria-label="分镜表可横向滚动"><table class="shot-table"><thead><tr><th class="check-cell"><input type="checkbox" id="select-all" aria-label="全选当前分镜" ${shots.length&&shots.every(s=>selected.has(s.id))?'checked':''}></th><th>分镜 / 类型</th><th>画面与提示词</th><th>时长</th><th>结果</th><th>操作</th></tr></thead><tbody>${shots.map(s=>`<tr><td><input type="checkbox" data-select="${s.id}" aria-label="选择${esc(s.title)}" ${selected.has(s.id)?'checked':''}></td><td><button type="button" class="row-title" data-action="edit-shot" data-id="${s.id}">${esc(s.title)}</button><span class="type-label">${ico(s.kind)}${esc(kindName[s.kind])}</span></td><td><p class="prompt-preview">${esc(s.prompt)}</p>${s.negativePrompt?'<span class="muted">含反向提示词</span>':''}</td><td class="num">${s.duration || 0}s</td><td>${resultMarkup(s.result,s.kind)}</td><td><div class="row-actions">${small('编辑','edit-shot',`data-id="${s.id}"`)}${small('建任务','task-shot',`data-id="${s.id}"`)}</div></td></tr>`).join('')}</tbody></table>${!shots.length?empty('projects','没有匹配的分镜','试试其他关键词。'):''}</div>`;
}
function accountsView() {
  const items=state.accounts.filter(a=>`${a.name} ${a.platform} ${a.notes}`.toLowerCase().includes(search.toLowerCase()));
  return header('账号空间','每个桌面账号拥有独立的登录会话。',btn(`${ico('plus')}添加账号`,'new-account','','primary'))+
  `<div class="info-band">${ico('accounts')}<p>在主窗口左侧打开账号后手动登录，网站在同一个桌面内嵌显示，各账号登录状态独立保留。</p></div><div class="toolbar">${filterInput('搜索账号或平台')}<span class="muted">${state.accounts.length} 个账号</span></div>`+
  (!items.length?empty('accounts',state.accounts.length?'没有匹配的账号':'创建你的第一个账号空间','豆包、Dola、ChatGPT 或其他网站，都可以单独管理。',btn('添加账号','new-account','','primary')):
  `<div class="table-scroll"><table><thead><tr><th>账号</th><th>平台与地址</th><th>代理</th><th>操作</th></tr></thead><tbody>${items.map(a=>`<tr><td><strong>${esc(a.name)}</strong><p class="muted">${esc(a.notes||'暂无备注')}</p></td><td><span>${esc(({doubao:'豆包',dola:'Dola',chatgpt:'ChatGPT',custom:'自定义'})[a.platform]||a.platform)}</span><p class="url-text">${esc(a.url)}</p></td><td>${a.proxy?'已配置':'直连'}</td><td><div class="row-actions">${btn('打开空间','open-account',`data-id="${a.id}"`,'quiet')}${small('编辑','edit-account',`data-id="${a.id}"`)}</div></td></tr>`).join('')}</tbody></table></div>`);
}
function promptsView() {
  const items=state.prompts.filter(p=>`${p.name} ${p.category} ${p.content}`.toLowerCase().includes(search.toLowerCase()));
  return header('提示词库','积累可重复使用的风格、角色和镜头语言。',btn(`${ico('plus')}新建提示词`,'new-prompt','','primary'))+`<div class="toolbar">${filterInput('搜索提示词')}<span class="muted">${state.prompts.length} 条模板</span></div>`+
  (!items.length?empty('prompts','让好用的提示词留下来','保存正文和反向提示词，在编辑分镜时随时套用。',btn('新建提示词','new-prompt','','primary')):
  `<div class="prompt-list">${items.map(p=>`<article class="prompt-entry"><div class="prompt-entry-head"><div><span class="category">${esc(p.category||'通用')}</span><h2>${esc(p.name)}</h2></div><div class="actions">${small('复制','copy-prompt',`data-id="${p.id}"`)}${small('编辑','edit-prompt',`data-id="${p.id}"`)}</div></div><p>${esc(p.content)}</p>${p.negativePrompt?`<p class="negative"><strong>反向提示词</strong> ${esc(p.negativePrompt)}</p>`:''}</article>`).join('')}</div>`);
}
function tasksView() {
  const items=state.tasks.filter(t=>(taskStatus==='all'||t.status===taskStatus)&&`${t.prompt} ${t.error||''}`.toLowerCase().includes(search.toLowerCase()));
  return header('任务中心','检查提示词，主动执行，再把结果带回项目。',btn(`${ico('plus')}新建任务`,'new-task','','primary'))+
  `<div class="toolbar">${filterInput('搜索任务')}<label class="inline-field">状态<select id="task-status"><option value="all">全部</option>${['pending','queued','running','awaiting','completed','failed','cancelled','interrupted'].map(s=>`<option value="${s}" ${taskStatus===s?'selected':''}>${statusName[s]}</option>`).join('')}</select></label></div>`+
  (!items.length?empty('tasks','这里还没有任务','从项目分镜创建任务，或新建一条独立任务。',btn('新建任务','new-task','','primary')):
  `<div class="task-list">${items.slice().reverse().map(t=>`<article class="task-row"><div class="task-heading"><div><span class="type-label">${ico(t.kind)}${esc(kindName[t.kind])} / ${t.mode==='api'?'模型接口':'手动创作'}</span><h2>${esc(t.prompt.slice(0,65))}${t.prompt.length>65?'…':''}</h2></div>${badge(t.status)}</div><div class="task-details"><span>${esc(state.projects.find(p=>p.id===t.projectId)?.name || '独立任务')}</span><span>${date(t.createdAt)}</span>${t.providerId?`<span>${esc(state.providers.find(p=>p.id===t.providerId)?.name||'接口已移除')}</span>`:''}</div>${t.remoteSubmissionStarted&&!t.remoteId?'<p class="section-help">提交结果不明，请先在服务商核对；本机禁止重复提交这条任务。</p>':''}${t.error?`<p class="inline-error">${esc(t.error)}</p>`:''}${t.remoteId?`<p class="remote-job">远端任务 <code>${esc(t.remoteId)}</code> <span>${esc(t.remoteStatus||'待核对')}${Number.isFinite(t.remoteProgress)?' / '+t.remoteProgress+'%':''}</span></p>`:''}${t.result?`<div class="task-result">${resultMarkup(t.result,t.kind)}</div>`:''}<div class="row-actions">${t.remoteId&&!['completed','running','queued'].includes(t.status)?small('恢复查询','resume-task',`data-id="${t.id}"`):''}${['queued','pending'].includes(t.status)?btn(`${ico('play')}执行`,'run-task',`data-id="${t.id}"`,'quiet'):''}${!t.remoteId&&!t.remoteSubmissionStarted&&['failed','cancelled','interrupted','unknown'].includes(t.status)?small('重新入队','retry-task',`data-id="${t.id}"`):''}${['awaiting'].includes(t.status)?btn('录入结果','complete-task',`data-id="${t.id}"`,'primary'):''}${t.mode!=='api'?small('复制提示词','copy-task',`data-id="${t.id}"`):''}${t.mode!=='api'&&t.accountId?small('打开账号','open-account',`data-id="${t.accountId}"`):''}${['queued','running','awaiting','pending'].includes(t.status)?small('取消任务','cancel-task',`data-id="${t.id}"`):small('删除记录','delete-task',`data-id="${t.id}"`)}</div></article>`).join('')}</div>`);
}
function assetsView() {
  const items=state.assets.filter(a=>(assetType==='all'||a.type===assetType)&&`${a.name} ${(a.tags||[]).join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  return header('素材库','本地文件、生成结果和文字资料，统一归档。',small('添加链接 / 文字','new-asset')+btn(`${ico('upload')}导入文件`,'upload-asset','','primary'))+
  `<div class="toolbar">${filterInput('搜索素材或标签')}<label class="inline-field">类型<select id="asset-type"><option value="all">全部</option>${Object.entries(kindName).map(([k,v])=>`<option value="${k}" ${assetType===k?'selected':''}>${v}</option>`).join('')}</select></label></div>`+
  (!items.length?empty('assets','把创作资料放在这里','导入图片、视频、音频或文件，也可以保存文字和外部结果链接。',btn('导入文件','upload-asset','','primary')):
  `<div class="asset-grid">${items.map(a=>`<article class="asset-item"><div class="asset-preview">${a.type==='image'&&a.url?.startsWith('/media/')?`<img src="${esc(a.url)}" alt="${esc(a.name)}" loading="lazy">`:ico(a.type in kindName?a.type:'assets')}</div><div class="asset-content"><span class="type-label">${esc(kindName[a.type]||'文件')}</span><h2>${esc(a.name)}</h2>${a.text?`<p>${esc(a.text.slice(0,120))}</p>`:''}<p class="muted">${esc((a.tags||[]).join(' / ')||'未添加标签')}</p><div class="row-actions">${a.url&&safeUrl(a.url)?`<a class="btn quiet small" href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener noreferrer">打开文件</a>`:''}${small('编辑','edit-asset',`data-id="${a.id}"`)}</div></div></article>`).join('')}</div>`);
}
function settingsView() {
  return header('模型与设置','连接你自己的服务，按需调用。',btn(`${ico('plus')}添加模型接口`,'new-provider','','primary'))+
  `<section class="settings-section"><h2>模型接口</h2><p class="section-help">支持 OpenAI 兼容的文本、图片及异步视频接口。保存设置不会发起生成。</p>${!state.providers.length?empty('settings','尚未配置模型','可以先使用网页账号手动创作，稍后再添加模型接口。'):state.providers.map(p=>`<div class="provider-row"><div><h3>${esc(p.name)}</h3><p>${esc(kindName[p.kind])} / ${esc(p.model)}</p><p class="url-text">${esc(p.baseUrl)}</p></div><div class="actions"><span class="muted">${p.hasKey?'密钥已保存':'未设密钥'}</span>${small('编辑','edit-provider',`data-id="${p.id}"`)}</div></div>`).join('')}</section>
  <section class="settings-section"><h2>备份与迁移</h2><p class="section-help">JSON 备份包含项目、画布、提示词和任务记录。密钥与账号登录状态不会导出；附件合计不超过 50 MB 时会随备份内嵌；更大的素材库请备份整个数据目录。</p><div class="actions">${btn('导出工作台备份','backup','','quiet')}${btn('导入工作台备份','import-backup','','quiet')}</div></section>
  <section class="settings-section"><h2>本地服务</h2><dl class="definition-list"><div><dt>存储方式</dt><dd>本机 JSON 文件与素材目录</dd></div><div><dt>数据版本</dt><dd>v${state.version}</dd></div><div><dt>任务并发</dt><dd>${state.settings.concurrency || 1}</dd></div><div><dt>访问方式</dt><dd>仅本机回环地址</dd></div></dl><div class="actions">${btn('调整并发','edit-settings','','quiet')}${desktopStatus.available?btn('打开数据目录','reveal-data','','quiet'):''}</div><p class="section-help">接口任务执行前会要求确认。任务中断后需手动核对，不会自动重新提交。</p></section>`;
}
function helpView() {
  return header('使用说明','本地优先，数据与工作流由你掌握。')+`<div class="help-layout"><section><h2>一条完整的创作流程</h2><ol class="help-steps"><li><strong>新建项目与分镜</strong><p>填写镜头内容、类型和时长；也可按空行批量粘贴。创作画布支持拖动、连线与视图缩放。</p></li><li><strong>准备账号或接口</strong><p>桌面版的账号空间分别保存登录状态。模型接口支持 OpenAI 兼容文本与图片服务；视频可使用标准异步接口，也可通过网页手动交接。</p></li><li><strong>创建并执行任务</strong><p>在分镜表勾选镜头后加入任务，检查模式、接口与提示词。手动模式复制提示词到网站创作，再录入结果。</p></li><li><strong>归档与导出</strong><p>任务结果写回分镜并收进素材库。项目可导出 JSON、Markdown 与 SRT 字幕；工作台备份可导入到新安装。</p></li></ol></section><aside class="help-aside"><h2>运行与文件</h2><p>启动桌面：<code>npm start</code></p><p>开发检查：<code>npm run check</code></p><p>打包 Windows：<code>npm run package:win</code></p><h2>开源说明</h2><p>本项目新写代码采用 MIT 许可证。参考程序、解锁文件和原专有素材均不随本项目分发。</p><p>这是独立重构的 0.1 版。第三方网页自动批量生成、旧版 Cookie 迁移和私有桥接尚未接入。已支持标准异步视频接口与本地静音成片导出。</p></aside></div>`;
}

function field(label, name, value = '', opts = {}) {
  const id=`field-${name}`;
  const attrs=`name="${name}" id="${id}" ${opts.required?'required':''} ${opts.max?`maxlength="${opts.max}"`:''} ${opts.placeholder?`placeholder="${esc(opts.placeholder)}"`:''}`;
  const control=opts.options ? `<select ${attrs}>${opts.options.map(([v,t])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(t)}</option>`).join('')}</select>` : opts.area ? `<textarea ${attrs} rows="${opts.rows||4}">${esc(value)}</textarea>` : `<input ${attrs} type="${opts.type||'text'}" value="${esc(value)}" ${opts.min!==undefined?`min="${opts.min}"`:''} ${opts.numberMax!==undefined?`max="${opts.numberMax}"`:''} ${opts.step?`step="${opts.step}"`:''} ${opts.autocomplete?`autocomplete="${opts.autocomplete}"`:''}>`;
  return `<label class="field ${opts.wide?'wide':''}" for="${id}"><span>${esc(label)}${opts.required?' *':''}</span>${control}${opts.help?`<small>${esc(opts.help)}</small>`:''}</label>`;
}
function openDialog(title, body, submit, options = {}) {
  const dialog=$('#editor'); lastFocus=document.activeElement;
  dialog.innerHTML=`<form id="editor-form"><div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2><button type="button" class="icon-btn" id="dialog-close" aria-label="关闭">${ico('close')}</button></div><div class="form-body">${body}</div><p class="form-error" role="alert" hidden></p><div class="dialog-footer">${options.deleteAction?'<button type="button" class="btn danger quiet" id="dialog-delete">删除</button>':''}<span class="footer-spacer"></span><button type="button" class="btn quiet" id="dialog-cancel">取消</button><button type="submit" class="btn primary">${esc(options.submitLabel||'保存')}</button></div></form>`;
  let dirty=false, submitting=false;
  const form=$('#editor-form'); form.addEventListener('input',()=>{dirty=true;});
  function close() { if(submitting)return; if(dirty&&!confirm('有尚未保存的修改，确定放弃吗？'))return; dialog.close(); lastFocus?.focus(); }
  $('#dialog-cancel').onclick=close; $('#dialog-close').onclick=close; dialog.oncancel=e=>{e.preventDefault();close();};
  if(options.deleteAction) $('#dialog-delete').onclick=async()=>{if(!confirm(options.deleteMessage||'确定删除这条记录吗？此操作不可撤销。'))return; try{await options.deleteAction();dirty=false;dialog.close();await refresh();}catch(e){showError(e);}};
  function showError(e){const el=$('.form-error',dialog);el.textContent=e.message;el.hidden=false;}
  form.onsubmit=async e=>{e.preventDefault();if(submitting||!form.reportValidity())return;submitting=true;const button=$('button[type=submit]',form);button.disabled=true;button.setAttribute('aria-busy','true');try{await submit(Object.fromEntries(new FormData(form)));dirty=false;dialog.close();await refresh();lastFocus?.focus();}catch(e){showError(e);}finally{submitting=false;button.disabled=false;button.removeAttribute('aria-busy');}};
  dialog.showModal(); return form;
}
function editProject() {
  const p=route.tab==='projects'?currentProject():null;
  openDialog(p?'编辑项目':'新建项目',field('项目名称','name',p?.name,{required:true,max:120})+field('创作方向','description',p?.description,{area:true,max:4000,placeholder:'故事、角色、画风或制作要求'}),async data=>{const result=await api(p?`/projects/${p.id}`:'/projects',p?'PATCH':'POST',data);if(!p)navigate('projects',result.id||result.project?.id);},{deleteAction:p?()=>api(`/projects/${p.id}`,'DELETE'):null,deleteMessage:'删除项目及其分镜？已有素材与任务的关联处理以本地数据规则为准。'});
}
function editShot(id) {
  const p=currentProject();if(!p)return; const s=p.shots.find(s=>s.id===id);
  const body=`${state.prompts.length?`<label class="field wide"><span>套用提示词模板</span><select id="template-select"><option value="">选择模板（会替换正文）</option>${state.prompts.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`:''}<div class="form-grid">${field('分镜名称','title',s?.title||`镜头 ${p.shots.length+1}`,{required:true,max:120})}${field('内容类型','kind',s?.kind||'image',{options:[['image','图片'],['video','视频'],['text','文本']]})}${field('时长（秒）','duration',s?.duration??5,{type:'number',min:1,numberMax:3600,step:1})}</div>${field('提示词 / 画面内容','prompt',s?.prompt,{required:true,area:true,rows:6,max:50000})}${field('反向提示词','negativePrompt',s?.negativePrompt,{area:true,rows:2,max:10000})}${state.assets.some(a=>a.url)?`<label class="field"><span>采用已有素材</span><select id="shot-asset"><option value="">选择素材填入结果</option>${state.assets.filter(a=>a.url).map(a=>`<option value="${esc(a.url)}">${esc(a.name)}</option>`).join('')}</select></label>`:''}${field('结果文字或链接','result',s?.result,{area:true,rows:2,max:100000,help:'可直接录入已完成的文字、图片或视频链接。'})}`;
  const form=openDialog(s?'编辑分镜':'添加分镜',body,async data=>{data.duration=Number(data.duration);await api(`/projects/${p.id}/shots${s?'/'+s.id:''}`,s?'PATCH':'POST',data);},{deleteAction:s?()=>api(`/projects/${p.id}/shots/${s.id}`,'DELETE'):null});
  $('#shot-asset',form)?.addEventListener('change',e=>{if(e.target.value){$('[name=result]',form).value=e.target.value;form.dispatchEvent(new Event('input'));}});
  $('#template-select',form)?.addEventListener('change',e=>{const t=state.prompts.find(p=>p.id===e.target.value);if(t){$('[name=prompt]',form).value=t.content;$('[name=negativePrompt]',form).value=t.negativePrompt||'';form.dispatchEvent(new Event('input'));}});
}
function editAccount(id) {
  const a=state.accounts.find(a=>a.id===id);const defaults={doubao:'https://www.doubao.com/chat/',dola:'https://www.dola.com/',chatgpt:'https://chatgpt.com/',custom:''};
  const form=openDialog(a?'编辑账号空间':'添加账号空间',field('账号名称','name',a?.name,{required:true,max:120})+field('平台','platform',a?.platform||'doubao',{options:[['doubao','豆包'],['dola','Dola'],['chatgpt','ChatGPT'],['custom','自定义网站']]})+field('网站地址','url',a?.url||defaults.doubao,{required:true,type:'url'})+field('备注','notes',a?.notes,{area:true,rows:2})+field('代理地址（可选）','proxy',a?.proxy,{placeholder:'http://127.0.0.1:7890',help:'仅该桌面会话使用；支持 HTTP / SOCKS 代理。'}),data=>api(`/accounts${a?'/'+a.id:''}`,a?'PATCH':'POST',data),{deleteAction:a?()=>api(`/accounts/${a.id}`,'DELETE'):null});
  $('[name=platform]',form).onchange=e=>{$('[name=url]',form).value=defaults[e.target.value];};
}
function editPrompt(id) {const p=state.prompts.find(p=>p.id===id);openDialog(p?'编辑提示词':'新建提示词',field('模板名称','name',p?.name,{required:true,max:120})+field('分类','category',p?.category||'通用',{max:80})+field('提示词正文','content',p?.content,{area:true,rows:7,required:true,max:50000})+field('反向提示词','negativePrompt',p?.negativePrompt,{area:true,rows:2,max:10000}),data=>api(`/prompts${p?'/'+p.id:''}`,p?'PATCH':'POST',data),{deleteAction:p?()=>api(`/prompts/${p.id}`,'DELETE'):null});}
function editProvider(id) {
  const p=state.providers.find(p=>p.id===id);
  const form=openDialog(p?'编辑模型接口':'添加模型接口',
    field('接口名称','name',p?.name,{required:true,max:120})+
    field('接口类型','kind',p?.kind||'text',{options:[['text','文本 / chat completions'],['image','图片 / images generations'],['video','视频 / videos 异步任务']]})+
    field('基础地址','baseUrl',p?.baseUrl||'',{required:true,type:'url',placeholder:'https://api.example.com/v1',help:'填写服务商基础地址，通常以 /v1 结尾。'})+
    field('模型标识','model',p?.model,{required:true,placeholder:'服务商提供的模型名称'})+
    field('API 密钥','apiKey','',{type:'password',autocomplete:'new-password',help:p?.hasKey?'留空保留已有密钥。备份不包含密钥。':'密钥仅由本机服务保存，请自行保护数据目录。'})+
    `<div id="video-options" ${p?.kind==='video'?'':'hidden'}><div class="form-grid">${field('视频时长','videoSeconds',p?.videoSeconds||4,{options:[[4,'4 秒'],[8,'8 秒'],[12,'12 秒']]})}${field('视频尺寸','videoSize',p?.videoSize||'1280x720',{options:[['1280x720','横屏 1280 × 720'],['720x1280','竖屏 720 × 1280']]})}</div><p class="section-help">采用标准异步 /videos 协议。接口时长独立于分镜计划时长，请确认服务商支持。</p></div>`,
    data=>api(`/providers${p?'/'+p.id:''}`,p?'PATCH':'POST',{...data,videoSeconds:Number(data.videoSeconds)}),
    {deleteAction:p?()=>api(`/providers/${p.id}`,'DELETE'):null});
  $('[name=kind]',form).onchange=e=>{$('#video-options',form).hidden=e.target.value!=='video';};
}
function editAsset(id) {const a=state.assets.find(a=>a.id===id);openDialog(a?'编辑素材':'添加素材',field('素材名称','name',a?.name,{required:true,max:240})+field('类型','type',a?.type||'text',{options:Object.entries(kindName)})+field('链接','url',a?.url,{help:'使用 http(s) 链接，或保留已导入文件的 /media/ 地址。'})+field('文字内容','text',a?.text,{area:true,rows:5})+field('标签（逗号分隔）','tags',(a?.tags||[]).join(', '))+field('所属项目','projectId',a?.projectId||'',{options:[['','未归属项目'],...state.projects.map(p=>[p.id,p.name])]}),data=>api(`/assets${a?'/'+a.id:''}`,a?'PATCH':'POST',{...data,tags:data.tags.split(/[,，]/).map(s=>s.trim()).filter(Boolean)}),{deleteAction:a?()=>api(`/assets/${a.id}`,'DELETE'):null});}
function taskDialog(shotId, batch=false) {
  const p=currentProject(); const shot=p?.shots.find(s=>s.id===shotId); const ids=batch ? p.shots.filter(s=>!selected.size||selected.has(s.id)).map(s=>s.id) : [];
  if(batch&&!ids.length){notice('先添加分镜，再创建批量任务。',true);return;}
  const body=`${batch?`<p class="section-help">将为 ${ids.length} 个分镜创建任务。创建后不会自动执行。</p>`:field('提示词','prompt',shot?.prompt,{required:true,area:true,rows:5,max:50000})}${!batch?field('类型','kind',shot?.kind||'text',{options:[['text','文本'],['image','图片'],['video','视频']]}):''}${field('执行方式','mode','manual',{options:[['manual','网页手动创作'],['api','模型接口调用']]})}<div id="task-account-field">${field('使用账号','accountId','',{options:[['','不指定账号'],...state.accounts.map(a=>[a.id,a.name])]})}</div><div id="task-provider-field" hidden>${field('模型接口','providerId','',{options:[['','请选择接口'],...state.providers.map(p=>[p.id,`${p.name}（${kindName[p.kind]}）`])]})}</div><p class="section-help">接口模式支持文本、图片与异步视频，请选择匹配的模型接口。执行前会再次确认。</p>`;
  const form=openDialog(batch?'批量加入任务':'新建任务',body,async data=>{if(data.mode==='api'&&!data.providerId)throw new Error('请先配置并选择模型接口。');if(data.mode==='manual')delete data.providerId;else delete data.accountId;if(batch)await api('/tasks/batch','POST',{...data,projectId:p.id,shotIds:ids});else await api('/tasks','POST',{...data,...(shot?{projectId:p.id,shotId:shot.id}:{})});navigate('tasks');},{submitLabel:'加入任务'});
  $('[name=mode]',form).onchange=e=>{$('#task-account-field').hidden=e.target.value==='api';$('#task-provider-field').hidden=e.target.value!=='api';};
}
async function copy(text) {try{await navigator.clipboard.writeText(text);notice('已复制到剪贴板');}catch{openDialog('复制内容',field('内容','content',text,{area:true,rows:8}),async()=>{},{submitLabel:'关闭'});}}
async function download(url, name) {const response=await fetch(`/api${url}`);if(!response.ok)throw new Error('导出失败');const a=document.createElement('a');a.href=URL.createObjectURL(await response.blob());a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
async function runTask(id) {const task=state.tasks.find(t=>t.id===id);if(task.mode==='api'){const provider=state.providers.find(p=>p.id===task.providerId);if(!confirm(`将通过“${provider?.name||'配置接口'}”调用 ${provider?.model||'模型'}${task.kind==='video'?'（'+(task.videoSeconds||provider?.videoSeconds||4)+'秒 / '+(task.videoSize||provider?.videoSize||'1280x720')+'）':''}，可能消耗服务商额度。确认执行这一条任务吗？`))return;}await api(`/tasks/${id}/run`,'POST',{});await refresh();if(task.mode!=='api')notice('请复制提示词到网页完成创作，再录入结果。');}
async function seedExample() {if(!confirm('添加一个包含 3 个文字分镜的教学项目？不会调用模型。'))return;const p=await api('/projects','POST',{name:'雨后书店（教学示例）',description:'一支 15 秒的街角书店短片。示例仅含镜头文字，可自由修改。'});const id=p.id||p.project?.id;for(const s of [{title:'01 街角',prompt:'雨停后的街角，一家旧书店的暖光透过玻璃。镜头缓慢推近，地面倒映招牌。',kind:'image'},{title:'02 翻页',prompt:'靠窗书桌上，一只手翻开旧书。纸页边缘微卷，窗外的雨滴落在光里，近景。',kind:'video'},{title:'03 留白',prompt:'为这间雨后的旧书店写一句不超过二十字的片尾文案，语气平静，避免口号。',kind:'text'}])await api(`/projects/${id}/shots`,'POST',{...s,duration:5,negativePrompt:'水印、变形文字、过度锐化'});navigate('projects',id);await refresh();}

function renderJobMarkup() {
  if(!renderJob)return '';
  const active=['running','queued'].includes(renderJob.status);
  const result=renderJob.asset?.url||renderJob.url||renderJob.result?.url;
  return `<div class="render-job"><div><strong>本地成片导出</strong><p>${esc(({running:'正在合成，请保持工作台运行',queued:'等待本地合成',completed:'合成完成',failed:'合成失败',cancelled:'已取消'})[renderJob.status]||renderJob.status)}${renderJob.error?'：'+esc(renderJob.error):''}</p></div><div class="actions">${result&&safeUrl(result)?`<a class="btn quiet" href="${esc(safeUrl(result))}" target="_blank" rel="noopener noreferrer">打开成片</a>`:''}${active?small('取消合成','cancel-render'):''}</div></div>`;
}
function renderProject() {
  const project=currentProject();if(!project)return;
  openDialog('本地合成 MP4',
    `<p class="section-help">按分镜顺序合成图片与视频，使用每个分镜的计划时长。结果必须来自已导入的本地素材。统一横屏并静音，文字分镜不参与；原文件保留。</p>`+
    `<p class="section-help">${mediaStatus.available?'已检测到本机 FFmpeg。':'尚未检测到 FFmpeg，请安装后重启服务，或配置 OWB_FFMPEG 指向可执行文件。'}</p>`+
    field('输出高度','height',720,{options:[[720,'720p / 1280 × 720'],[1080,'1080p / 1920 × 1080']]})+
    field('帧率','fps',24,{options:[[24,'24 fps'],[30,'30 fps']]})+
    '<p class="section-help">一次最多 20 个图片/视频分镜，总时长不超过 300 秒。合成文件不超过 50 MB 时会保存到素材库。</p>',
    async data=>{renderJob=await api(`/projects/${project.id}/render`,'POST',{height:Number(data.height),fps:Number(data.fps)});},
    {submitLabel:'开始本地合成'});
}
setInterval(async()=>{
  if(!renderJob||!['running','queued'].includes(renderJob.status))return;
  try{
    renderJob=await api(`/media/jobs/${renderJob.id}`);
    if($('#render-job'))$('#render-job').innerHTML=renderJobMarkup();
    if(renderJob.status==='completed'){await refresh(false);notice('本地成片已归档至素材库');}
  }catch(e){notice(e.message,true);renderJob.status='failed';renderJob.error=e.message;}
},1500);

const handlers={
  'new-project':()=>{const prev=route;route={...route,tab:'new'};editProject();route=prev;},'edit-project':editProject,
  'new-shot':()=>editShot(),'edit-shot':id=>editShot(id),'new-account':()=>editAccount(),'edit-account':editAccount,
  'new-prompt':()=>editPrompt(),'edit-prompt':editPrompt,'copy-prompt':id=>copy(state.prompts.find(p=>p.id===id).content),
  'new-provider':()=>editProvider(),'edit-provider':editProvider,'new-asset':()=>editAsset(),'edit-asset':editAsset,
  'new-task':()=>taskDialog(),'task-shot':id=>taskDialog(id),'batch-tasks':()=>taskDialog(null,true),
  'view-table':()=>{shotView='table';sessionStorage.setItem('owb-shot-view',shotView);render();},
  'view-canvas':()=>{shotView='canvas';sessionStorage.setItem('owb-shot-view',shotView);render();},
  'open-account':async id=>{await api(`/accounts/${id}/open`,'POST',{});notice('已打开独立账号空间');},
  'run-task':runTask,'retry-task':async id=>{await api(`/tasks/${id}/retry`,'POST',{});await refresh();},
  'cancel-task':async id=>{if(confirm('取消这条任务？远端已接收的生成可能仍会继续，请在服务商处核对。')){await api(`/tasks/${id}/cancel`,'POST',{});await refresh();}},
  'delete-task':async id=>{if(confirm('删除这条任务记录？')){await api(`/tasks/${id}`,'DELETE');await refresh();}},
  'copy-task':id=>copy(state.tasks.find(t=>t.id===id).prompt),
  'complete-task':id=>openDialog('录入创作结果',field('结果文字或链接','result','',{area:true,rows:6,required:true,max:100000,help:'完成后写回关联分镜，并归档至素材库。'}),data=>api(`/tasks/${id}/complete`,'POST',data),{submitLabel:'完成并归档'}),
  'resume-task':async id=>{if(confirm('只查询已有远端任务，不会重新提交生成。是否恢复查询？')){await api(`/tasks/${id}/resume`,'POST',{});await refresh();}},
  'render-project':renderProject,
  'cancel-render':async()=>{if(renderJob){renderJob=await api(`/media/jobs/${renderJob.id}/cancel`,'POST',{});render();}},
  'upload-asset':()=>$('#asset-file').click(),
  'backup':()=>download('/export',`工作台备份-${new Date().toISOString().slice(0,10)}.json`),
  'import-backup':()=>$('#backup-file').click(),
  'seed-example':seedExample,
  'export-project':()=>{const p=currentProject();openDialog('导出项目',field('导出格式','format','markdown',{options:[['markdown','Markdown 创作脚本'],['json','JSON 完整项目'],['srt','SRT 分镜字幕']]}),data=>download(`/projects/${p.id}/export?format=${data.format}`,`${p.name.replace(/[<>:"/\\|?*]/g,'_')}.${{markdown:'md',json:'json',srt:'srt'}[data.format]}`),{submitLabel:'导出'});},
  'paste-shots':()=>{const p=currentProject();openDialog('批量粘贴分镜',field('分镜内容','text','',{area:true,rows:10,required:true,help:'用空行分隔镜头。每段第一行作为名称，其余为提示词；单行同时作为提示词。'})+field('类型','kind','image',{options:[['image','图片'],['video','视频'],['text','文本']]}),async data=>{const blocks=data.text.trim().split(/\r?\n\s*\r?\n/).filter(Boolean);if(blocks.length>100)throw new Error('一次最多导入 100 个分镜。');for(const block of blocks){const lines=block.trim().split(/\r?\n/);await api(`/projects/${p.id}/shots`,'POST',{title:lines[0].slice(0,120),prompt:lines.slice(1).join('\n')||lines[0],kind:data.kind,duration:5});}},{submitLabel:'导入分镜'});},
  'edit-settings':()=>openDialog('任务设置',field('最大同时执行任务数','concurrency',state.settings.concurrency||1,{type:'number',min:1,numberMax:4,step:1,help:'并发越高，接口消耗与限流风险越高。建议从 1 开始。'}),data=>api('/settings','PATCH',{concurrency:Number(data.concurrency)})),
  'reveal-data':async()=>api('/desktop/reveal-data','POST',{}),
};
document.addEventListener('click',async e=>{const button=e.target.closest('[data-action]');if(!button||button.disabled||busy)return;const handler=handlers[button.dataset.action];if(!handler)return;try{busy=true;button.setAttribute('aria-busy','true');await handler(button.dataset.id);}catch(err){notice(err.message,true);}finally{busy=false;button.removeAttribute('aria-busy');}});
document.addEventListener('change',e=>{
  if(e.target.matches('[data-select]')) {if(e.target.checked)selected.add(e.target.dataset.select);else selected.delete(e.target.dataset.select);render();}
  if(e.target.id==='select-all'){const p=currentProject();p.shots.filter(s=>`${s.title} ${s.prompt}`.toLowerCase().includes(search.toLowerCase())).forEach(s=>e.target.checked?selected.add(s.id):selected.delete(s.id));render();}
  if(e.target.id==='task-status'){taskStatus=e.target.value;render();}
  if(e.target.id==='asset-type'){assetType=e.target.value;render();}
});
$('#backup-file').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{if(file.size>70*1024*1024)throw new Error('备份超过 70 MB，请通过数据目录迁移。');const data=JSON.parse(await file.text());if(!confirm('导入这份备份？会追加数据，已有记录不会被覆盖。附件会一起恢复，密钥与登录状态需重新配置。'))return;await api('/import','POST',{data});await refresh();notice('备份已导入');}catch(e){notice(e.message,true);}finally{$('#backup-file').value='';}};
$('#asset-file').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{if(file.size>35*1024*1024)throw new Error('单文件上限为 35 MB。较大视频可添加文件链接。');const base64=await new Promise((res,rej)=>{const reader=new FileReader();reader.onload=()=>res(String(reader.result).split(',')[1]);reader.onerror=()=>rej(new Error('读取文件失败'));reader.readAsDataURL(file);});await api('/assets/upload','POST',{name:file.name,mime:file.type||'application/octet-stream',base64});navigate('assets');await refresh();notice('文件已导入本地素材库');}catch(e){notice(e.message,true);}finally{$('#asset-file').value='';}};
window.addEventListener('hashchange',()=>{selected.clear();parseRoute();render();});
window.addEventListener('unhandledrejection',e=>{notice(e.reason?.message||'操作未完成，请重试。',true);e.preventDefault();});
parseRoute();
try{desktopStatus=await api('/desktop/status');mediaStatus=await api('/media/status').catch(()=>({available:false}));await refresh();}catch(e){$('#connection').textContent='连接失败';$('#main').innerHTML=empty('help','本地服务暂不可用','请确认服务已启动，然后刷新页面。',btn('重新连接','reload','','primary'));handlers.reload=()=>location.reload();}
setInterval(async()=>{if(!state||$('#editor').open||document.activeElement?.matches('input,textarea,select')||!state.tasks.some(t=>['running','queued'].includes(t.status)))return;try{await refresh(route.tab==='tasks');}catch{/* A later user action reports connectivity errors. */}},2500);
