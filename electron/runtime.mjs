import { BrowserWindow, WebContentsView, session, shell, dialog, safeStorage, clipboard, nativeImage,net } from 'electron';
import path from 'node:path';
import { mkdir,readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createSessionData, originalStorageCodec } from './session-data.mjs';
import { createAccountBackups } from './account-backups.mjs';
import { createAccountProxyRuntime } from './proxy-runtime.mjs';
import { createBrowserIdentityRuntime } from './browser-identity-runtime.mjs';
import { verifyAccountLogin } from './login-verification.mjs';
import { createDownloadLibrary } from './download-library.mjs';
import { createAccountCleanup } from './account-data-cleanup.mjs';
import { createSecretCodec } from './secrets.mjs';
import { readApprovedCanvasImage } from './canvas-file-reference.mjs';
import { createSessionCookiePersistence } from './session-cookie-persistence.mjs';
import { createCanvasVideoRuntime } from './canvas-video-runtime.mjs';
import { createVideoDrivers } from './video-drivers.mjs';
import { createCanvasMedia } from './canvas-media.mjs';
import { createCanvasDocuments } from './canvas-documents.mjs';
import { createCanvasClipboard } from './canvas-clipboard.mjs';
import { createVideoWatermarkProcessor } from './video-watermark.mjs';
import { createGeneratedVideoProcessing } from './generated-video-processing.mjs';
import { createDolaDownloadCoordinator,DOLA_DOWNLOAD_CHANNEL,DOLA_PROGRESS_CHANNEL,isDolaPage } from './dola-download.mjs';
import { createSessionVideoFetch } from './session-video-fetch.mjs';
import { guardWindowClose,prepareBoardWindow } from './window-close-guard.mjs';
import { createDolaBrowserLogin } from './dola-browser-login.mjs';
import { dolaIdentityExpression,DOLA_CHAT_URL } from './dola-browser-login-transport.mjs';
import { DOLA_AUTH_INTENT_CHANNEL,shouldOpenDolaBrowserLogin } from './dola-auth-popup.mjs';
import {createDoubaoOriginalVideo} from './doubao-original-video.mjs';
import {createAccountActivity} from './account-activity.mjs';

export function isWebURL(value) {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch { return false; }
}

export function accountPartition(id) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error('账号标识无效。');
  return `persist:owb-account-${id}`;
}

export const securePreferences = (extra = {}) => ({
  ...extra, nodeIntegration: false, nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false, contextIsolation: true,
  sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
  webviewTag: false,
});
const accountPreferences=extra=>({...securePreferences(extra),nodeIntegrationInSubFrames:true,preload:path.join(import.meta.dirname,'dola-download-preload.cjs')});

export function protectWorkspace(window, origin, { showWindows = true, openExternal = value => shell.openExternal(value), onViewer } = {}) {
  const check = (event, target) => {
    try { if (new URL(target).origin !== origin) event.preventDefault(); }
    catch { event.preventDefault(); }
  };
  window.webContents.on('will-navigate', check);
  window.webContents.on('will-redirect', check);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!isWebURL(url)) return { action: 'deny' };
    const target = new URL(url);
    if(target.username || target.password) return { action: 'deny' };
    if(target.origin === origin && /^\/media\/[a-zA-Z0-9_-]+$/.test(target.pathname)) {
      const viewer = new BrowserWindow({parent:window,width:1000,height:760,show:showWindows,autoHideMenuBar:true,title:'素材预览',webPreferences:securePreferences()});
      protectWorkspace(viewer,origin,{showWindows,openExternal,onViewer});
      onViewer?.(viewer);
      void viewer.loadURL(target.href).catch(() => { if(!viewer.isDestroyed())viewer.destroy(); });
    } else if(target.origin !== origin) {
      void Promise.resolve(openExternal(target.href)).catch(error => console.error('打开外部链接失败：',error.message));
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
}

/** Each account is one cached native view inside the main workspace. */
export function createDesktopManager({ dataDir, showWindows = true, onDownload, getAccounts=()=>[], downloadDirectory, onDownloadDirectoryChanged, onRestartRequest,dolaBrowserLoginFactory=createDolaBrowserLogin } = {}) {
  const records = new Map(), children = new Set(), tools = new Map(), configuredSessions = new Set(), notices = [],remoteOwners=new WeakMap(),toolCloseGuards=new Map();
  const accountGuards=new Set(),guardContext=new AsyncLocalStorage(),proxyPlans=new Map();let canvasMedia,accountStateUpdates,accountStateAccounts=getAccounts;
  const restoreLocks=new Set(),browserLoginStates=new Map(),authIntents=new WeakMap();let browserLoginService,managerClosePromise;
  async function guardAccounts(ids,fn,{skipBusy=false}={}) {
    const inherited=guardContext.getStore()??new Set(),requested=[...new Set(ids)].filter(id=>!inherited.has(id));
    if(closing||!skipBusy&&requested.some(id=>accountGuards.has(id)))throw Object.assign(new Error('账号正在执行生成或数据操作，请稍后重试。'),{status:409});
    const fresh=requested.filter(id=>!accountGuards.has(id));
    for(const id of fresh)accountGuards.add(id);
    try{return await guardContext.run(new Set([...inherited,...fresh]),fn);}finally{for(const id of fresh)accountGuards.delete(id);}
  }
  let closing = false, workspace, workspaceSize, origin = '', activeId = '', attachedId = '', visible = false, bounds = null, openIntent = 0;
  let downloadsDirectory = downloadDirectory||path.join(dataDir, 'downloads');
  const accountCleanup=createAccountCleanup({dataDir});
  const accountActivity=createAccountActivity();
  const secretCodec=createSecretCodec(safeStorage);
  const cookiePersistence=createSessionCookiePersistence({dataDir,seal:secretCodec.seal,unseal:secretCodec.unseal,onError:()=>notify('账号的会话状态未能可靠保存，请先导出完整备份并检查本机数据目录。','error')});
  const cleanupReady=accountCleanup.retryPending();
  const library=createDownloadLibrary({initialDirectory:downloadsDirectory,dialog,shell,getWindow:()=>workspace,onDirectoryChanged:async selected=>{await onDownloadDirectoryChanged?.(selected);downloadsDirectory=selected;}});
  const canvasOwner=()=>tools.get('boards')??workspace;
  const canvasMediaExport=createCanvasMedia({dialog,getWindow:canvasOwner});
  const canvasDocuments=createCanvasDocuments({dialog,getWindow:canvasOwner});
  const canvasClipboard=createCanvasClipboard({clipboard,nativeImage});
  const accountBackups=createAccountBackups({dataDir,dialog,getWindow:()=>workspace,exportSession:async account=>{await(await cookiePersistence).ensureAccount(account,session.fromPartition(accountPartition(account.id)));return sessionData.exportSession(account,{wholePartition:true});}});
  const browserIdentities=createBrowserIdentityRuntime({dataDir,ensureIdentity:async id=>(await accountBackups).ensureIdentity(id)});
  const notify = (message,type='info') => {if(typeof message!=='string'||!message.trim())return;notices.unshift({id:randomUUID(),message:message.slice(0,1000),type:['error','ok','info'].includes(type)?type:'info',at:new Date().toISOString()});notices.splice(20);};
  const noticeSnapshot=()=>notices.slice(0,20).map(({id,message,type,at})=>({id,message,type,at}));let lastCooldownNotice='';
  const alive = view => {try{const wc=view?.webContents;return Boolean(wc&&!wc.isDestroyed());}catch{return false;}};
  const ownedViews=id=>{
    const targetSession=session.fromPartition(accountPartition(id));const owned=[];const record=records.get(id);
    if(alive(record?.view))owned.push(record.view);
    for(const child of children)if(!child.isDestroyed()&&alive(child)&&child.webContents.session===targetSession)owned.push(child);
    return owned;
  };
  const watermark=createVideoWatermarkProcessor();
  const generatedVideoProcessing=createGeneratedVideoProcessing({dataDir,processVideo:options=>watermark.process(options)});
  const dolaStyle=readFile(path.resolve(import.meta.dirname,'../public/dola-download.css'),'utf8');
  const dolaDownloads=createDolaDownloadCoordinator({
    getOwner:wc=>getAccounts().find(account=>account.id===remoteOwners.get(wc)),
    getDirectory:()=>downloadsDirectory,withAccountGuard:guardAccounts,
    fetchSessionResponse:createSessionVideoFetch({request:options=>net.request(options)}),
    processVideo:options=>watermark.process(options),onDownload,reveal:filename=>shell.showItemInFolder(filename),notify,
  });
  const proxyRuntime=createAccountProxyRuntime({dataDir,safeStorage,session,getWindow:()=>workspace,getAccounts,getViews:ownedViews,partitionForAccount:accountPartition});
  const publicBrowserLogin=id=>{const value=browserLoginStates.get(id);return value?{attemptId:value.attemptId,phase:value.phase,done:value.done,ok:value.ok,message:value.message}:null;};
  async function verifyExternalLogin({accountSession,signal}){
    if(signal.aborted)throw signal.reason;
    const probe=new BrowserWindow({show:false,width:1000,height:760,webPreferences:securePreferences({session:accountSession,backgroundThrottling:false})});
    probe.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    const stop=()=>{if(!probe.isDestroyed()){try{probe.webContents.stop();}catch{}probe.destroy();}};
    signal.addEventListener('abort',stop,{once:true});
    try{
      await probe.loadURL(DOLA_CHAT_URL);const deadline=Date.now()+20000;
      while(!signal.aborted&&!probe.isDestroyed()&&Date.now()<deadline){
        const identity=await probe.webContents.executeJavaScript(dolaIdentityExpression());
        if(identity?.authenticated===true)return identity;
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      if(signal.aborted)throw signal.reason;return{authenticated:false,userId:''};
    }finally{signal.removeEventListener('abort',stop);stop();await accountSession.closeAllConnections();}
  }
  async function suspendForLogin({account,accountSession,signal}){
    if(signal.aborted)throw signal.reason;
    restoreLocks.add(account.id);const wasOpen=records.has(account.id),wasActive=activeId===account.id;
    try{
      const record=records.get(account.id);if(record)detach(record);
      await Promise.all(ownedViews(account.id).map(owner=>new Promise(resolve=>{const wc=owner.webContents;if(wc.isDestroyed())return resolve();wc.once('destroyed',resolve);if(owner instanceof BrowserWindow)owner.destroy();else wc.close({waitForBeforeUnload:false});})));
      await accountSession.closeAllConnections();
      if(ownedViews(account.id).length)throw new Error('旧账号页面尚未关闭。');
    }catch(error){restoreLocks.delete(account.id);throw error;}
    return{release:async({outcome})=>{
      if(outcome==='rollback-failed'){notify('登录状态接收未确认，账号页面已停用，请保留本机数据。','error');return;}
      restoreLocks.delete(account.id);
      if(wasOpen&&!closing&&browserLoginStates.get(account.id)?.keepTab!==false&&getAccounts().some(value=>value.id===account.id))await openAccount(account,{activate:wasActive&&activeId===account.id});
    }};
  }
  function getBrowserLoginService(){
    if(!browserLoginService)browserLoginService=Promise.resolve().then(()=>dolaBrowserLoginFactory({
      dataDir,withAccountGuard:(account,run)=>guardAccounts([account.id],run),
      sessionForAccount:async account=>{if(!getAccounts().some(value=>value.id===account.id&&value.platform==='dola'))throw new Error('登录账号已不存在。');const ses=session.fromPartition(accountPartition(account.id));await(await cookiePersistence).ensureAccount(account,ses);await browserIdentities.ensureAccount(account,ses);return ses;},
      prepareAccountNetwork:async account=>{const state=await(await proxyRuntime).ensureAccount(account,session.fromPartition(accountPartition(account.id)));return{bound:state.bound||Boolean(String(account.proxy||'').trim()),proxyServer:state.relayProxy||''};},
      beforeRestore:suspendForLogin,verifyRestoredSession:verifyExternalLogin,
    })).catch(error=>{browserLoginService=null;throw error;});
    return browserLoginService;
  }
  async function beginBrowserLogin(account){
    const previous=browserLoginStates.get(account.id);if(previous&&!previous.done)return;
    const entry={attemptId:randomUUID(),phase:'preparing',done:false,ok:false,message:'正在准备独立浏览器登录',keepTab:true};browserLoginStates.set(account.id,entry);
    const messages={'waiting-for-user':'请在独立浏览器登录 Dola，完成后关闭该浏览器','receiving-session':'正在接收本账号登录状态','restoring-session':'正在核验并恢复本账号登录状态'};
    try{
      const service=await getBrowserLoginService();if(closing||entry.keepTab===false||!getAccounts().some(value=>value.id===account.id))throw new Error('账号不可用。');
      const result=await service.start(account,{attemptId:entry.attemptId,onProgress:value=>{entry.phase=value.phase;entry.done=value.done===true;entry.ok=value.ok===true;entry.message=messages[value.phase]||(value.done?(value.ok?'Dola 登录状态已接收':value.message||'独立浏览器登录未完成'):'正在准备独立浏览器登录');}});
      entry.phase='completed';entry.done=true;entry.ok=true;entry.message=result.warning?'Dola 登录状态已接收，账号页面尚未恢复显示。':'Dola 登录状态已接收';
    }catch{if(!entry.done){entry.done=true;entry.ok=false;entry.phase='failed';entry.message='独立浏览器登录未完成，原会话未确认变更。';}}
  }
  const sessionData = createSessionData({
    session, dataDir,
    viewsForAccount:id=>{
      const targetSession=session.fromPartition(accountPartition(id));
      const owned=[];
      const record=records.get(id);
      if(alive(record?.view))owned.push(record.view);
      for(const child of children)if(!child.isDestroyed()&&child.webContents.session===targetSession)owned.push(child);
      return owned;
    },
  });
  const doubaoOriginal=createDoubaoOriginalVideo({dataDir,getOwner:wc=>{const id=remoteOwners.get(wc),account=getAccounts().find(value=>value.id===id&&value.platform==='doubao'),record=account&&records.get(id);return account&&alive(record?.view)&&record.view.webContents===wc&&wc.session===session.fromPartition(accountPartition(id))?account:null;}});
  const canvasVideo=createCanvasVideoRuntime({dataDir,getAccounts,getActiveAccountId:()=>activeId,onAccountCooldown:marker=>{if(!accountStateUpdates)throw new Error('账号状态写入服务尚未配置。');return accountStateUpdates(marker);},driver:createVideoDrivers({resolveOriginalVideo:input=>doubaoOriginal.resolve(input)}),preparationTimeoutMs:120000,
    acquireOwnedAccountView:async account=>{
      await openAccount(account);const record=records.get(account.id);
      if(closing||!alive(record?.view)||remoteOwners.get(record.view.webContents)!==account.id)throw new Error('视频任务的账号网页归属已变化。');
      return accountActivity.acquire(record.view.webContents);
    },
    withAccountGuard:(account,fn)=>guardAccounts([account.id],fn),
    resolveReference:(ref,options)=>{if(!canvasMedia)throw new Error('画布素材服务尚未就绪。');return canvasMedia.resolveReference(ref,options);},
    saveResult:result=>{if(!canvasMedia)throw new Error('画布素材服务尚未就绪。');return canvasMedia.saveResult(result);},
  });
  function detach(record) {
    if(record&&attachedId===record.account.id)attachedId='';
    if(!record || !workspace || workspace.isDestroyed() || !alive(record.view))return;
    workspace.contentView.removeChildView(record.view); record.view.setVisible(false);
  }
  function display() {
    const record=records.get(activeId);
    const next=visible && bounds && workspace && !workspace.isDestroyed() && alive(record?.view)?activeId:'';
    if(attachedId && attachedId!==next)detach(records.get(attachedId));
    if(!next)return;
    record.view.setBounds(bounds);
    if(attachedId!==next){workspace.contentView.addChildView(record.view);attachedId=next;}
    record.view.setVisible(true);
  }
  async function reconcileAccountCooldownMarkers(){
    const result=await(await canvasVideo).reconcileAccountCooldowns({getAccounts:accountStateAccounts});
    if(!closing){if(result.warning){if(result.warning!==lastCooldownNotice){notify(result.warning,'error');lastCooldownNotice=result.warning;}}else if(result.ok)lastCooldownNotice='';}
    return result;
  }
  function tabs() {
    return {tabs:[...records.values()].filter(record=>alive(record.view)).map(record=>({
      id:record.account.id,name:getAccounts().find(a=>a.id===record.account.id)?.name??record.account.name,platform:record.account.platform,url:record.view.webContents.getURL() || record.account.url,
      title:record.view.webContents.getTitle(),loading:record.view.webContents.isLoading(),
      canGoBack:record.view.webContents.navigationHistory.canGoBack(),canGoForward:record.view.webContents.navigationHistory.canGoForward(),
      error:record.error || '',
      browserLogin:publicBrowserLogin(record.account.id),
    })),activeId,browserLogin:publicBrowserLogin(activeId),notices:noticeSnapshot()};
  }
  function protectRemote(owner, accountSession, account) {
    const name=account.name;
    const wc=owner.webContents;
    remoteOwners.set(wc,account.id);
    wc.ipc.on(DOLA_AUTH_INTENT_CHANNEL,event=>{
      const frame=event.senderFrame,valid=event.sender===wc&&frame===wc.mainFrame&&account.platform==='dola'&&isDolaPage(frame?.url)&&isDolaPage(frame?.origin);
      if(valid)authIntents.set(wc,Date.now());event.returnValue=valid;
    });
    {
      wc.ipc.handle(DOLA_DOWNLOAD_CHANNEL,(event,request)=>{
        const frame=event.senderFrame;
        if(event.sender!==wc||frame!==wc.mainFrame||!isDolaPage(frame?.url)||!isDolaPage(frame?.origin))return{ok:false,message:'下载来源不是本账号的 Dola 主页面。'};
        try{return dolaDownloads.download({webContents:wc,request,onProgress:value=>{if(!wc.isDestroyed())wc.send(DOLA_PROGRESS_CHANNEL,value);}});}catch{return{ok:false,message:'视频卡片下载请求无效。'};}
      });
      wc.on('dom-ready',()=>{if(isDolaPage(wc.getURL()))void dolaStyle.then(css=>!wc.isDestroyed()&&wc.insertCSS(css)).catch(()=>notify('视频卡片下载按钮样式未加载。','error'));});
    }
    const guard=(event,target)=>{if(!isWebURL(target))event.preventDefault();};
    wc.on('will-navigate',guard); wc.on('will-redirect',guard); wc.on('will-attach-webview',event=>event.preventDefault());
    wc.setWindowOpenHandler(({url})=>{
      if(account.platform==='dola'&&Date.now()-(authIntents.get(wc)||0)<5000&&shouldOpenDolaBrowserLogin(wc.getURL(),url)){
        authIntents.delete(wc);void beginBrowserLogin(getAccounts().find(value=>value.id===account.id)||account);return{action:'deny'};
      }
      return !isWebURL(url)?{action:'deny'}:{action:'allow',overrideBrowserWindowOptions:{
      width:1000,height:760,show:showWindows,autoHideMenuBar:true,title:`${name} — 登录窗口`,
      webPreferences:accountPreferences({session:accountSession},account),
    }};});
    wc.on('did-create-window',child=>{children.add(child);protectRemote(child,accountSession,account);sessionData.attachView(account,child);child.on('closed',()=>children.delete(child));});
  }
  function configureSession(accountSession, account) {
    if(configuredSessions.has(accountSession))return; configuredSessions.add(accountSession);
    accountSession.setPermissionCheckHandler((_wc,permission)=>['clipboard-sanitized-write','fullscreen','media'].includes(permission));
    accountSession.setPermissionRequestHandler(async(wc,permission,callback,details)=>{
      if(['clipboard-sanitized-write','fullscreen'].includes(permission))return callback(true);
      if(permission!=='media' || !showWindows || closing)return callback(false);
      try {
        const owner=BrowserWindow.fromWebContents(wc) || workspace;
        const {response}=await dialog.showMessageBox(owner,{type:'question',title:'网站权限请求',message:'允许此网站使用摄像头或麦克风？',
          detail:`${new URL(details.requestingUrl || wc.getURL()).origin}\n只在需要语音或视频输入时允许。`,buttons:['拒绝','允许本次请求'],defaultId:0,cancelId:0});
        callback(response===1 && !closing);
      }catch{callback(false);}
    });
    accountSession.on('will-download',(_event,item)=>{
      const name=path.basename(item.getFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(-150) || 'download';
      const filePath=path.join(downloadsDirectory,`${randomUUID()}-${name}`);item.setSavePath(filePath);
      item.once('done',async(_event,state)=>{
        if(state!=='completed')return notify(`下载未完成：${name}（${state}）`,'error');
        try {if(onDownload)await onDownload({filePath,name,mime:item.getMimeType(),accountId:account.id});else notify(`已保存下载：${name}`,'ok');}
        catch{notify(`文件已保存，但未加入素材库：${name}。请打开下载目录检查文件。`,'error');}
      });
    });
  }
  async function openAccount(account,{activate=true}={}) {
    const intent=activate?++openIntent:openIntent;
    if(closing)throw new Error('工作台正在退出。');
    if(restoreLocks.has(account.id))throw new Error('该账号正在接收登录状态，或上次接收尚未确认，请稍后再打开。');
    if(!workspace || workspace.isDestroyed())throw new Error('桌面主窗口尚未就绪。');
    if(!isWebURL(account.url))throw new Error('账号网址只支持 http 或 https。');
    await mkdir(downloadsDirectory,{recursive:true});
    const partition=accountPartition(account.id), accountSession=session.fromPartition(partition,{cache:true});
    await(await cookiePersistence).ensureAccount(account,accountSession);
    await browserIdentities.ensureAccount(account,accountSession);
    configureSession(accountSession,account);
    await (await proxyRuntime).ensureAccount(account,accountSession);
    if(closing || !workspace || workspace.isDestroyed())throw new Error('桌面主窗口正在退出。');
    const existing=records.get(account.id);
    if(existing && alive(existing.view)){existing.account=account;if(activate&&intent===openIntent){activeId=account.id;display();if(visible&&bounds)existing.view.webContents.focus();}return{opened:true,reused:true,partition,embedded:true,...tabs()};}
    const view=new WebContentsView({webPreferences:accountPreferences({session:accountSession},account)});
    view.setVisible(false);
    // A hidden, not-yet-attached view still needs a real viewport before its
    // first navigation. The renderer alone decides its eventual shell inset.
    const [initialWidth,initialHeight]=workspace.getContentSize();
    view.setBounds(bounds&&bounds.width>0&&bounds.height>0?{...bounds}:{x:0,y:0,width:Math.max(1,initialWidth),height:Math.max(1,initialHeight)});
    const record={account:{...account},view,error:''};records.set(account.id,record);if(activate&&intent===openIntent)activeId=account.id;
    protectRemote(view,accountSession,account);
    sessionData.attachView(account,view);
    await(await proxyRuntime).ensureAccount(account,accountSession);
    view.webContents.on('did-start-loading',()=>{record.error='';});
    view.webContents.on('did-fail-load',(_event,code,description,_url,isMainFrame)=>{if(isMainFrame && code!==-3)record.error=`网页加载失败（${code}）：${description}`;});
    view.webContents.on('render-process-gone',(_event,details)=>{record.error=`网页进程已停止：${details.reason}，可重新加载。`;});
    display();
    try {await view.webContents.loadURL(account.url);}catch(error){record.error=`网页打开失败：${error.message}`;}
    return{opened:true,reused:false,partition,embedded:true,...tabs()};
  }
  function actionTab(id,action) {
    const record=records.get(id);if(!record||(action!=='close'&&!alive(record.view)))throw new Error('账号标签已关闭。');
    const wc=alive(record.view)?record.view.webContents:null;
    if(action==='close'){const login=browserLoginStates.get(id);if(login&&!login.done){login.keepTab=false;if(browserLoginService)void browserLoginService.then(service=>service.cancel(login.attemptId)).catch(()=>{});}}
    if(action==='activate'){openIntent++;activeId=id;display();if(visible&&bounds)wc.focus();}
    else if(action==='close'){
      const ids=[...records.keys()],index=ids.indexOf(id);detach(record);records.delete(id);if(wc&&!wc.isDestroyed())wc.close({waitForBeforeUnload:false});
      if(activeId===id)activeId=ids[index+1] || ids[index-1] || '';display();
    }else if(action==='back'){if(wc.navigationHistory.canGoBack())wc.navigationHistory.goBack();}
    else if(action==='forward'){if(wc.navigationHistory.canGoForward())wc.navigationHistory.goForward();}
    else if(action==='reload'){record.error='';wc.reload();}
    else throw new Error('不支持的标签操作。');
    return tabs();
  }
  function setView(input) {
    if(!input || typeof input.visible!=='boolean')throw new Error('视图可见状态无效。');
    visible=input.visible;
    if(input.bounds!==undefined){
      const b=input.bounds;
      if(!b || !['x','y','width','height'].every(k=>Number.isFinite(b[k])) || b.x<0 || b.y<0 || b.width<1 || b.height<1)throw new Error('视图边界无效。');
      if(!workspace || workspace.isDestroyed())throw new Error('桌面主窗口尚未就绪。');
      const [width,height]=workspace.getContentSize();
      workspaceSize=[width,height];
      bounds={x:Math.min(Math.round(b.x),width),y:Math.min(Math.round(b.y),height),width:Math.min(Math.round(b.width),Math.max(0,width-Math.round(b.x))),height:Math.min(Math.round(b.height),Math.max(0,height-Math.round(b.y)))};
      if(bounds.width<1 || bounds.height<1){bounds=null;visible=false;}
    }
    display();return{visible:Boolean(visible&&bounds),bounds};
  }
  function bindWorkspace(window, baseOrigin) {
    workspace=window;origin=baseOrigin;workspaceSize=window.getContentSize();
    guardWindowClose(window,{prepare:prepareShutdown});
    // Recovery only asks the owned shell to remeasure. Its modal/hide decision
    // remains authoritative; native events must not force the account visible.
    const requestViewSync=()=>{
      if(closing||workspace!==window||window.isDestroyed()||window.webContents.isDestroyed())return;
      try{if(new URL(window.webContents.getURL()).origin!==new URL(baseOrigin).origin)return;}catch{return;}
      void window.webContents.executeJavaScript('Promise.resolve().then(() => window.owbDesktopSyncView?.())').catch(()=>{});
    };
    for(const event of ['show','restore','focus'])window.on(event,requestViewSync);
    window.webContents.on('did-finish-load',requestViewSync);
    workspace.on('resize',()=>{
      const size=workspace.getContentSize();
      // A native resize can arrive after the renderer's matching bounds message.
      // Preserve the last inset until ResizeObserver reports a changed layout.
      if(bounds&&workspaceSize){
        const right=Math.max(0,workspaceSize[0]-bounds.x-bounds.width),bottom=Math.max(0,workspaceSize[1]-bounds.y-bounds.height);
        bounds={...bounds,width:Math.max(0,size[0]-bounds.x-right),height:Math.max(0,size[1]-bounds.y-bottom)};
        if(!bounds.width||!bounds.height)bounds=null;
      }
      workspaceSize=size;display();requestViewSync();
    });
    requestViewSync();
  }
  async function prepareShutdown(){
    for(const[tool,guard]of toolCloseGuards)if(!await guard.prepare()){
      const target=tools.get(tool);if(showWindows&&target&&!target.isDestroyed()){target.show();target.focus();}
      return false;
    }
    return true;
  }
  async function openTool(tool) {
    const routes={projects:'projects',assets:'assets',prompts:'prompts',tasks:'tasks',settings:'settings',help:'help',boards:'boards'};
    if(!Object.hasOwn(routes,tool) || !origin)throw new Error('工具入口无效。');
    const existing=tools.get(tool);if(existing && !existing.isDestroyed()){if(showWindows){existing.show();existing.focus();}return{opened:true,reused:true};}
    const window=new BrowserWindow({width:tool==='boards'?1440:1320,height:900,minWidth:tool==='boards'?960:760,minHeight:tool==='boards'?640:550,show:showWindows,autoHideMenuBar:true,title:tool==='boards'?'无限画布 · 豆包管理器 · 开源重构版':'开源 AI 工作台',icon:tool==='boards'?path.resolve(import.meta.dirname,'../public/icon.ico'):undefined,backgroundColor:tool==='boards'?'#171c24':undefined,webPreferences:securePreferences({backgroundThrottling:showWindows})});
    tools.set(tool,window);window.on('closed',()=>tools.delete(tool));protectWorkspace(window,origin,{showWindows});
    if(tool==='boards'){
      const guard=guardWindowClose(window,{prepare:()=>prepareBoardWindow(window)});toolCloseGuards.set(tool,guard);
      window.once('closed',()=>toolCloseGuards.delete(tool));
    }
    await window.loadURL(tool==='boards'?`${origin}/board.html`:`${origin}/index.html?tool=${tool}#/${routes[tool]}`);return{opened:true,reused:false};
  }
  return {
    ready:()=>Promise.all([cleanupReady,accountBackups,proxyRuntime,cookiePersistence,canvasVideo]),
    secrets:secretCodec,
    fetchChannel:(url,options)=>session.defaultSession.fetch(url,{...options,credentials:'omit'}),
    fetchAccountMedia:(url,options,{account})=>{
      if(!getAccounts().some(a=>a.id===account?.id&&a.platform===account.platform))throw new Error('素材所属账号已不存在。');
      return session.fromPartition(accountPartition(account.id)).fetch(url,{...options,credentials:options.credentials??'include'});
    },
    configureCanvasVideoMedia:handlers=>{if(canvasMedia)throw new Error('画布素材服务已配置。');canvasMedia=handlers;},
    prepareGeneratedVideo:async input=>{
      if(!getAccounts().some(account=>account.id===input?.account?.id&&account.platform===input.account.platform))throw new Error('视频结果所属账号已不存在。');
      const prepared=await generatedVideoProcessing.prepare(input);let warned=false;
      return{...prepared,release:async options=>{const result=await prepared.release(options);if(result?.warning&&!warned){warned=true;notify('视频已入库，处理中间文件未能完全清理，请保留本机资料。','error');}return result;}};
    },
    configureAccountStateUpdates:async(handler,{getAccounts:readAccounts=getAccounts}={})=>{if(accountStateUpdates||typeof handler!=='function'||typeof readAccounts!=='function')throw new Error('账号状态写入服务配置无效。');accountStateUpdates=handler;accountStateAccounts=readAccounts;return reconcileAccountCooldownMarkers();},
    reconcileAccountCooldowns:reconcileAccountCooldownMarkers,
    canvasVideoAction:async(action,input)=>{if(!['context','submit','status','peek','cancel'].includes(action))throw new Error('视频操作无效。');return(await canvasVideo)[action](input);},
    closeCanvasVideo:async()=>{await(await canvasVideo).close();},
    withAccountChanges:guardAccounts,
    prepareShutdown,
    readCanvasImageReference:(url,{signal}={})=>readApprovedCanvasImage({url,dialog,getWindow:canvasOwner,signal}),
    saveCanvasMedia:value=>canvasMediaExport.save(value),
    saveCanvasMediaMany:items=>canvasMediaExport.saveMany(items),
    readCanvasMediaFile:value=>canvasMediaExport.readFileURL(value),
    saveCanvasFileMedia:(url,name)=>canvasMediaExport.saveFileURL(url,name),
    exportCanvasDocument:value=>canvasDocuments.exportCanvas(value),
    readCanvasClipboard:()=>canvasClipboard.read(),
    writeCanvasClipboard:value=>canvasClipboard.write(value),
    openAccount, tabs, actionTab, setView, bindWorkspace, openTool,
    exportAccountSession:async account=>{await(await cookiePersistence).ensureAccount(account,session.fromPartition(accountPartition(account.id)));return sessionData.exportSession(account);},
    restoreAccountSession:async(account,snapshot)=>{await(await cookiePersistence).ensureAccount(account,session.fromPartition(accountPartition(account.id)));return sessionData.restoreSession(account,snapshot);},
    restoreOriginalAccountSession:async(account,snapshot,{wholePartition=false}={})=>{await(await cookiePersistence).ensureAccount(account,session.fromPartition(accountPartition(account.id)));return sessionData.restoreSession(account,{...snapshot,localStorage:originalStorageCodec.decode(snapshot.localStorage??[],account,{wholePartition})},{mergeStorage:true,wholePartition});},
    exportFullBackup:async accounts=>(await accountBackups).exportBackup(accounts),
    chooseAccountImportFiles:async options=>(await accountBackups).chooseImportFiles(options),
    verifyImportedAccount:async(account,{signal}={})=>{
      const accountSession=session.fromPartition(accountPartition(account.id),{cache:true});
      await(await cookiePersistence).ensureAccount(account,accountSession);
      await browserIdentities.ensureAccount(account,accountSession);await(await proxyRuntime).ensureAccount(account,accountSession);
      const window=new BrowserWindow({width:1100,height:820,show:false,autoHideMenuBar:true,title:'账号登录核验',webPreferences:accountPreferences({session:accountSession,backgroundThrottling:false})});
      children.add(window);window.on('closed',()=>children.delete(window));protectRemote(window,accountSession,account);const dispose=sessionData.attachView(account,window);
      try{return await verifyAccountLogin({account,view:window,accountSession,signal,load:()=>window.loadURL(account.url)});}
      finally{dispose();if(!window.isDestroyed())window.destroy();}
    },
    importAccountIdentities:async values=>(await accountBackups).importIdentities(values),
    removeAccountIdentities:async ids=>(await accountBackups).removeIdentities(ids),
    proxyAction:async(action,value)=>{
      const proxy=await proxyRuntime;
      if(!['list','credentials','save','remove','test','preview','apply','status'].includes(action))throw new Error('无效的代理操作。');
      if(action==='preview'){const plan=await proxy.preview(value);proxyPlans.clear();proxyPlans.set(plan.token,plan.changes.map(change=>change.accountId));return plan;}
      if(action==='apply'){
        const ids=proxyPlans.get(value);if(!ids)throw Object.assign(new Error('分配预览已失效，请重新预览。'),{status:409});
        return guardAccounts(ids,async()=>{(await canvasVideo).validateAccountChanges(ids);try{return await proxy.apply(value);}finally{proxyPlans.delete(value);}});
      }
      return proxy[action](value);
    },
    libraryAction:async(action,value)=>{
      if(!['list','chooseDirectory','openFolder','open','reveal','remove'].includes(action))throw new Error('无效的素材库操作。');
      return library[action](value);
    },
    resolveLibraryFile:id=>library.resolve(id),
    refreshAccountNetworks:async accounts=>{
      for(const account of accounts){const ses=session.fromPartition(accountPartition(account.id));await(await proxyRuntime).ensureAccount(account,ses);for(const view of ownedViews(account.id)){const wc=view.webContents??view;wc.reload();}}
    },
    prepareAccountRemoval:async(account,{clearData=false}={})=>guardAccounts([account.id],async()=>{
      (await canvasVideo).validateAccountChanges([account.id]);
      if(clearData){const ses=session.fromPartition(accountPartition(account.id));const storagePath=typeof ses.getStoragePath==='function'?ses.getStoragePath():ses.storagePath;await accountCleanup.preflight(account.id,storagePath||undefined);}
      const result=await sessionData.clearSession(account,{keepData:!clearData});
      if(result.error||(!result.cleared&&!result.kept))throw Object.assign(new Error(result.error||'账号数据处理未完成。'),{pendingCleanup:result.pendingCleanup,restartRequired:result.restartRequired});
      if(records.has(account.id))actionTab(account.id,'close');
      await (await proxyRuntime).releaseAccount(account.id);
      await(await cookiePersistence).forgetAccount(account.id,{clearData});
      if(clearData){
        await(await accountBackups).removeIdentities([account.id]);
        const ses=session.fromPartition(accountPartition(account.id));configuredSessions.delete(ses);
        const storagePath=typeof ses.getStoragePath==='function'?ses.getStoragePath():ses.storagePath;
        const cleanup=await accountCleanup.remove(account.id,storagePath||undefined);
        restoreLocks.delete(account.id);browserLoginStates.delete(account.id);
        return{...result,restartRequired:cleanup.restartRequired,pendingCleanup:cleanup.pendingCleanup};
      }
      restoreLocks.delete(account.id);browserLoginStates.delete(account.id);
      return result;
    }),
    restart:async()=>{if(!onRestartRequest)throw new Error('当前环境不能自动重启，请关闭后重新启动工作台。');return onRestartRequest();},
    windowAction:action=>{
      if(!workspace||workspace.isDestroyed())throw new Error('主窗口未就绪。');
      if(action==='minimize')workspace.minimize();
      else if(action==='maximize'){if(workspace.isMaximized())workspace.unmaximize();else workspace.maximize();}
      else if(action==='close')workspace.close();
      else if(action!=='state')throw new Error('窗口操作无效。');
      return{maximized:!workspace.isDestroyed()&&workspace.isMaximized()};
    },
    status:()=>({available:true,dataDirectory:dataDir,downloadDirectory:downloadsDirectory,openAccounts:[...records.keys()],notices:[...notices],embedded:true,view:{visible:Boolean(attachedId),bounds:attachedId?records.get(attachedId)?.view.getBounds():null},...tabs()}),
    revealData:async()=>{await mkdir(dataDir,{recursive:true});const error=await shell.openPath(dataDir);if(error)throw new Error(error);return{opened:true};},
    revealDownloads:async()=>{await mkdir(downloadsDirectory,{recursive:true});const error=await shell.openPath(downloadsDirectory);if(error)throw new Error(error);return{opened:true};},
    getView:id=>records.get(id)?.view,
    closeAccount:id=>{if(records.has(id))actionTab(id,'close');},
    async close(){
      if(managerClosePromise)return managerClosePromise;
      closing=true;
      managerClosePromise=(async()=>{
        const failures=[];const finish=async fn=>{try{await fn();}catch(error){failures.push(error);}};
        if(browserLoginService)await finish(async()=>{const service=await browserLoginService;await service.close();});
        await finish(()=>dolaDownloads.close());
        await finish(()=>generatedVideoProcessing.close());
        await finish(()=>doubaoOriginal.close());
        await finish(()=>watermark.close());
        await finish(async()=>await(await canvasVideo).close());
        await finish(()=>accountActivity.close());
        for(const record of records.values())await finish(()=>{detach(record);if(alive(record.view))record.view.webContents.close({waitForBeforeUnload:false});});
        for(const window of [...children,...tools.values()])await finish(()=>{if(!window.isDestroyed())window.destroy();});
        await finish(()=>sessionData.close());
        await finish(async()=>await(await cookiePersistence).close());
        await finish(()=>browserIdentities.close());
        await finish(async()=>await(await accountBackups).close());
        await finish(async()=>await(await proxyRuntime).close());
        await finish(()=>accountCleanup.close());
        await finish(()=>library.close());
        await finish(()=>canvasMediaExport.close());
        await finish(()=>canvasDocuments.close());
        for(const ses of configuredSessions)await finish(()=>ses.cookies.flushStore());
        records.clear();children.clear();tools.clear();activeId='';
        if(failures.length)throw new AggregateError(failures,'部分桌面组件退出清理未完成。');
      })();
      return managerClosePromise;
    },
  };
}
