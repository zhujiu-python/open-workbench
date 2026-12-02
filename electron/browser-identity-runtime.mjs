import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {buildBrowserIdentity} from '../server/browser-identity.mjs';
import {installBrowserIdentity} from './fingerprint-install.mjs';

/** One account session receives one persisted seed, including child frame preloads. */
export function createBrowserIdentityRuntime({dataDir,ensureIdentity,chromeVersion=process.versions.chrome}={}){
  if(!dataDir||typeof ensureIdentity!=='function')throw new Error('浏览器身份运行时缺少数据目录或种子存储。');
  const registrations=new Map(),directory=path.join(dataDir,'identity-preloads');
  const operations=new WeakMap(),pendingOperations=new Set(),owners=new WeakMap();let closing=false,closePromise;
  const checkOpen=()=>{if(closing)throw new Error('浏览器身份运行时正在关闭。');};
  function headerHandler(profile){return(details,callback)=>{
    const custom={...profile.headers,'User-Agent':profile.userAgent,'Accept-Language':profile.acceptLanguage};
    const names=new Set(Object.keys(custom).map(key=>key.toLowerCase()));
    const preserved=Object.fromEntries(Object.entries(details.requestHeaders).filter(([key])=>!names.has(key.toLowerCase())));
    callback({requestHeaders:{...preserved,...custom}});
  };}
  async function install(account,session){
    checkOpen();
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(account.id))throw new Error('账号标识无效。');
    const identity=await ensureIdentity(account.id),profile=buildBrowserIdentity({seed:identity.seed,accountId:account.id,chromeVersion});
    checkOpen();
    let previous=registrations.get(session);
    if(previous&&typeof session.getPreloadScripts==='function'&&!session.getPreloadScripts().some(script=>script.id===previous.registration)){registrations.delete(session);previous=null;}
    const key=JSON.stringify(profile);if(previous?.key===key)return profile;
    if(typeof session.registerPreloadScript!=='function')throw new Error('当前浏览器不支持账号身份预加载。');
    await mkdir(directory,{recursive:true});checkOpen();const file=path.join(directory,account.id+'-'+randomUUID()+'.cjs');
    const source=`'use strict';\nconst {contextBridge}=require('electron');\nconst applied=contextBridge.executeInMainWorld({func:(${installBrowserIdentity.toString()}),args:[${JSON.stringify(profile)}]});\nif(applied!==true)throw new Error('Browser identity main-world installation failed');\n`;
    await writeFile(file,source,{mode:0o600,flag:'wx'});checkOpen();
    const originalUA=previous?.profile.userAgent??session.getUserAgent?.();let registration;const headers=headerHandler(profile);
    try{
      registration=session.registerPreloadScript({type:'frame',filePath:file});
      if(typeof registration!=='string'||!registration||typeof session.getPreloadScripts==='function'&&!session.getPreloadScripts().some(script=>script.id===registration))throw new Error('账号身份预加载注册未得到确认。');
      session.setUserAgent(profile.userAgent,profile.acceptLanguage);
      session.webRequest.onBeforeSendHeaders({urls:['http://*/*','https://*/*']},headers);
      if(previous)session.unregisterPreloadScript(previous.registration);
      registrations.set(session,{key,registration,profile,headers});return profile;
    }catch(error){
      if(registration)try{session.unregisterPreloadScript(registration);}catch{}
      if(originalUA)try{session.setUserAgent(originalUA,previous?.profile.acceptLanguage);}catch{}
      try{if(previous)session.webRequest.onBeforeSendHeaders({urls:['http://*/*','https://*/*']},previous.headers);else session.webRequest.onBeforeSendHeaders(null);}catch{}
      throw new Error('账号身份预加载未能注册，未报告身份应用成功。',{cause:error});
    }
  }
  function ensureAccount(account,session){
    if(closing)return Promise.reject(new Error('浏览器身份运行时正在关闭。'));
    if(!session||typeof session!=='object'||!account||!/^[a-zA-Z0-9_-]{1,100}$/.test(account.id))return Promise.reject(new Error('账号或会话无效。'));
    if(owners.has(session)&&owners.get(session)!==account.id)return Promise.reject(new Error('浏览器身份会话不能跨账号共用。'));
    owners.set(session,account.id);
    const pending=(operations.get(session)??Promise.resolve()).catch(()=>{}).then(()=>install(account,session));operations.set(session,pending);pendingOperations.add(pending);void pending.finally(()=>pendingOperations.delete(pending)).catch(()=>{});return pending;
  }
  function close(){if(closePromise)return closePromise;closing=true;closePromise=(async()=>{while(pendingOperations.size)await Promise.allSettled([...pendingOperations]);const failures=[];for(const[session,entry]of registrations){try{session.unregisterPreloadScript(entry.registration);session.webRequest.onBeforeSendHeaders(null);registrations.delete(session);}catch(error){failures.push(error);}}if(failures.length)throw new AggregateError(failures,'部分账号身份预加载清理未完成。');})();return closePromise;}
  return{ensureAccount,close};
}
