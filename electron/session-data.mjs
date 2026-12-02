import path from 'node:path';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {normalizeCookies,normalizeStorageOrigin} from '../server/account-formats.mjs';

const object=(value,label)=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(`${label}必须为对象。`);return value;};
const copy=value=>structuredClone(value);
const checkedId=account=>{if(!account||!/^[a-zA-Z0-9_-]{1,100}$/.test(account.id))throw new Error('账号标识无效。');return account.id;};
const webContents=view=>view?.webContents??view?.view?.webContents??view;
const alive=wc=>wc&&typeof wc.isDestroyed==='function'&&!wc.isDestroyed();
const UUID_V4=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
function scope(wholePartition=false){if(typeof wholePartition!=='boolean')throw new Error('全分区选项必须为布尔值。');return{wholePartition};}
const originFor=(account,value,options)=>normalizeStorageOrigin(value,account,options);

/** This internal canonical shape is an adapter contract, not evidence of the original backup schema. */
export const canonicalStorageCodec={
  decode(entries,account,{wholePartition=false}={}){const options=scope(wholePartition);if(!Array.isArray(entries)||entries.length>1000)throw new Error('localStorage条目必须为最多1000个来源的数组。');const origins=new Set();let bytes=0;
    return entries.map(entry=>{object(entry,'localStorage来源');const origin=originFor(account,entry.origin,options);if(origins.has(origin))throw new Error('localStorage来源重复。');origins.add(origin);if(!Array.isArray(entry.items)||entry.items.length>10000)throw new Error('localStorage键值列表无效。');const keys=new Set();const items=entry.items.map(item=>{object(item,'localStorage键值');if(typeof item.key!=='string'||typeof item.value!=='string'||item.key.length>100000||item.value.length>1024*1024||keys.has(item.key))throw new Error('localStorage键值无效或重复。');keys.add(item.key);bytes+=Buffer.byteLength(item.key+item.value,'utf8');if(bytes>8*1024*1024)throw new Error('localStorage总量超过8 MB。');return{key:item.key,value:item.value};});return{origin,items};});},
  encode:entries=>copy(entries),
};

/** Static original renderer protocol: items is a string dictionary; pending files remain canonical arrays. */
export const originalStorageCodec={
  decode(entries,account,options){
    if(!Array.isArray(entries)||entries.length>1000)throw new Error('原版localStorage必须为最多1000个来源的数组。');
    const canonical=entries.map(entry=>{
      object(entry,'原版localStorage来源');const items=object(entry.items,'原版localStorage键值对象');
      if(![Object.prototype,null].includes(Object.getPrototypeOf(items)))throw new Error('原版localStorage键值必须为普通对象。');
      if(Object.getOwnPropertySymbols(items).length)throw new Error('原版localStorage不支持符号键。');
      const descriptors=Object.getOwnPropertyDescriptors(items);
      for(const descriptor of Object.values(descriptors))if(!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)throw new Error('原版localStorage键值对象包含不支持的属性。');
      return{origin:entry.origin,items:Object.entries(items).map(([key,value])=>({key,value}))};
    });
    return canonicalStorageCodec.decode(canonical,account,options);
  },
  encode(entries,account,options){return canonicalStorageCodec.decode(entries,account,options).map(entry=>({origin:entry.origin,items:Object.fromEntries(entry.items.map(({key,value})=>[key,value]))}));},
};

function cookieDetails(cookie){const host=cookie.domain.replace(/^\./,'');return{url:`${cookie.secure?'https':'http'}://${host}${cookie.path}`,name:cookie.name,value:cookie.value,path:cookie.path,secure:cookie.secure,httpOnly:cookie.httpOnly,...(!cookie.hostOnly?{domain:cookie.domain}:{}),...(cookie.sameSite?{sameSite:cookie.sameSite}:{}),...(cookie.expirationDate===undefined?{}:{expirationDate:cookie.expirationDate})};}
function equivalent(cookie,observed){return observed&&cookie.name===observed.name&&cookie.value===observed.value&&cookie.domain.replace(/^\./,'')===observed.domain.replace(/^\./,'')&&cookie.path===observed.path&&cookie.secure===observed.secure&&cookie.httpOnly===observed.httpOnly&&cookie.hostOnly===observed.hostOnly&&(cookie.expirationDate===undefined?observed.session:Math.abs(cookie.expirationDate-observed.expirationDate)<1)&&(cookie.sameSite===undefined||cookie.sameSite===observed.sameSite);}

/** Inject Electron's session namespace; viewsForAccount(id,account) supplies only known owned views. */
export function createSessionData({session,viewsForAccount=()=>[],dataDir,storageCodec=canonicalStorageCodec}={}){
  if(typeof session?.fromPartition!=='function'||!dataDir)throw new Error('需要明确的Electron session和数据目录。');
  const directory=path.resolve(dataDir),filename=path.join(directory,'pending-session-data.json');
  const operations=new Map(),knownOrigins=new Map(),attachments=new WeakMap();let pending={version:1,accounts:{}};let diskChain=Promise.resolve();
  const initialized=(async()=>{await mkdir(directory,{recursive:true});try{const raw=JSON.parse(await readFile(filename,'utf8'));if(raw.version!==1||!raw.accounts||typeof raw.accounts!=='object'||Array.isArray(raw.accounts))throw new Error('待处理会话记录结构无效。');for(const[id,record]of Object.entries(raw.accounts)){checkedId({id});if(record.storageMode!==undefined&&!['merge','replace'].includes(record.storageMode))throw new Error('待处理存储模式无效。');if(record.wholePartition!==undefined&&typeof record.wholePartition!=='boolean'||record.wholePartition&&!UUID_V4.test(id))throw new Error('待处理全分区模式无效。');}pending=raw;}catch(error){if(error.code!=='ENOENT')throw new Error('待处理会话文件无效，原文件已保留。');}})();
  const target=account=>{const ses=session.fromPartition(`persist:owb-account-${checkedId(account)}`,{cache:true});if(!ses||ses===session.defaultSession)throw new Error('拒绝访问默认浏览器会话。');return ses;};
  function views(account,ses){const raw=viewsForAccount(account.id,account);const list=(Array.isArray(raw)?raw:raw?[raw]:[]).map(webContents).filter(alive);for(const wc of list)if(wc.session!==ses)throw new Error('拒绝访问其他账号或默认浏览器会话。');return list;}
  function serial(account,action){const id=checkedId(account);const promise=(operations.get(id)??Promise.resolve()).catch(()=>{}).then(()=>initialized).then(action);operations.set(id,promise);void promise.finally(()=>{if(operations.get(id)===promise)operations.delete(id);}).catch(()=>{});return promise;}
  function persist(change){const task=diskChain.then(async()=>{await initialized;const next=copy(pending);change(next);const temp=`${filename}.${randomUUID()}.tmp`;await writeFile(temp,JSON.stringify(next,null,2),{mode:0o600});await rename(temp,filename);pending=next;});diskChain=task.catch(()=>{});return task;}
  async function storageRead(wc,origin){return wc.executeJavaScript(`(()=>{if(location.origin!==${JSON.stringify(origin)})throw new Error('会话来源已改变');return Array.from({length:localStorage.length},(_,i)=>{const key=localStorage.key(i);return {key,value:localStorage.getItem(key)}})})()`);}
  async function storageWrite(wc,entry,{merge=false}={}){return wc.executeJavaScript(`(()=>{if(location.origin!==${JSON.stringify(entry.origin)})throw new Error('会话来源已改变');const items=${JSON.stringify(entry.items)};${merge?'':'localStorage.clear();'}for(const item of items)localStorage.setItem(item.key,item.value);return Array.from({length:localStorage.length},(_,i)=>{const key=localStorage.key(i);return {key,value:localStorage.getItem(key)}})})()`);}
  const sorted=items=>JSON.stringify([...items].sort((a,b)=>a.key.localeCompare(b.key)));
  const expectedStorage=(before,incoming,merge)=>merge?[...new Map([...before,...incoming].map(item=>[item.key,item])).values()]:incoming;
  function pendingScope(account){return scope(pending.accounts[account.id]?.wholePartition??false);}
  function currentOrigin(wc,account,options=pendingScope(account)){try{return originFor(account,new URL(wc.getURL()).origin,options);}catch{return'';}}
  async function snapshotStorage(account,ses,options){const records=new Map();for(const entry of pending.accounts[account.id]?.storage??[])records.set(entry.origin,copy(entry));for(const wc of views(account,ses)){const origin=currentOrigin(wc,account,options);if(!origin)continue;records.set(origin,{origin,items:await storageRead(wc,origin)});if(!knownOrigins.has(account.id))knownOrigins.set(account.id,new Set());knownOrigins.get(account.id).add(origin);}return [...records.values()];}
  async function writeCookieJar(ses,cookies){await ses.clearStorageData({storages:['cookies']});for(const cookie of cookies){if(cookie.expirationDate!==undefined&&cookie.expirationDate<=Date.now()/1000)continue;await ses.cookies.set(cookieDetails(cookie));const seen=await ses.cookies.get({name:cookie.name});if(!seen.some(value=>equivalent(cookie,value))&&(cookie.expirationDate===undefined||cookie.expirationDate>Date.now()/1000))throw new Error('Cookie写入后校验未通过。');}await ses.cookies.flushStore();}

  async function exportSession(account,{wholePartition=false}={}){return serial(account,async()=>{const options=scope(wholePartition),ses=target(account);views(account,ses);await ses.cookies.flushStore();ses.flushStorageData();const cookies=await ses.cookies.get({});normalizeCookies(cookies,account,options);const storage=canonicalStorageCodec.decode(await snapshotStorage(account,ses,options),account,options);return{cookies:copy(cookies),localStorage:storageCodec.encode(storage,account,options)};});}

  async function restoreSession(account,snapshot,{mergeStorage=false,wholePartition=false}={}){return serial(account,async()=>{
    if(typeof mergeStorage!=='boolean')throw new Error('存储合并选项必须为布尔值。');const options=scope(wholePartition);if(wholePartition&&!UUID_V4.test(account.id))throw new Error('全分区导入只允许本次新建UUID账号。');object(snapshot,'会话快照');const cookies=normalizeCookies(snapshot.cookies??[],account,options);const storage=canonicalStorageCodec.decode(storageCodec.decode(snapshot.localStorage??[],account,options),account,options);const ses=target(account);const owned=views(account,ses);const oldCookies=await ses.cookies.get({});if(wholePartition&&(oldCookies.length||owned.length||Object.hasOwn(pending.accounts,account.id)))throw new Error('全分区导入只允许空分区中的新建账号。');const oldPending=copy(pending.accounts[account.id]?.storage??[]);const oldMode=pending.accounts[account.id]?.storageMode,oldWhole=pending.accounts[account.id]?.wholePartition;const changed=[];let cookieChanged=false;
    try{
      cookieChanged=true;await writeCookieJar(ses,cookies);
      const deferred=[];
      for(const entry of storage){const wc=owned.find(view=>currentOrigin(view,account,options)===entry.origin);if(!wc){deferred.push(entry);continue;}const old={origin:entry.origin,items:await storageRead(wc,entry.origin)};changed.push({wc,old});const result=await storageWrite(wc,entry,{merge:mergeStorage});if(sorted(result)!==sorted(expectedStorage(old.items,entry.items,mergeStorage)))throw new Error('localStorage写入后校验未通过。');}
      ses.flushStorageData();await persist(next=>{const record=next.accounts[account.id]??{};record.storage=deferred;record.storageMode=mergeStorage?'merge':'replace';if(wholePartition)record.wholePartition=true;else delete record.wholePartition;next.accounts[account.id]=record;});
      return{restored:true,cookieCount:(await ses.cookies.get({})).length,storageRestored:storage.length-deferred.length,pendingOrigins:deferred.map(e=>e.origin),loginVerified:false,fingerprintRestored:false};
    }catch(error){const rollback=[];for(const {wc,old}of changed.reverse())try{if(!alive(wc))throw new Error('视图已关闭');await storageWrite(wc,old);}catch{rollback.push('localStorage补偿失败');}
      if(cookieChanged)try{await writeCookieJar(ses,oldCookies);}catch{rollback.push('Cookie补偿失败');}
      try{await persist(next=>{const record=next.accounts[account.id]??{};record.storage=oldPending;if(oldMode===undefined)delete record.storageMode;else record.storageMode=oldMode;if(oldWhole===undefined)delete record.wholePartition;else record.wholePartition=oldWhole;next.accounts[account.id]=record;});}catch{rollback.push('待处理记录补偿失败');}
      throw Object.assign(new Error(rollback.length?'会话恢复失败，部分补偿未完成，请保留原备份并核对该账号。':'会话恢复失败，已补偿回原Cookie和可访问的存储。'),{cause:error,rollbackErrors:rollback,compensated:rollback.length===0});
    }
  });}

  async function applyPending(account,view){return serial(account,async()=>{const ses=target(account),wc=webContents(view);if(!alive(wc)||wc.session!==ses)throw new Error('待恢复视图不属于该账号。');const options=pendingScope(account),origin=currentOrigin(wc,account,options);if(!origin)return{applied:false};const record=pending.accounts[account.id],stored=record?.storage??[];const raw=stored.find(e=>e.origin===origin);if(!raw)return{applied:false};const [entry]=canonicalStorageCodec.decode([raw],account,options),merge=record.storageMode==='merge';const before={origin,items:await storageRead(wc,origin)};try{const actual=await storageWrite(wc,entry,{merge});if(sorted(actual)!==sorted(expectedStorage(before.items,entry.items,merge)))throw new Error('localStorage校验失败');ses.flushStorageData();await persist(next=>{next.accounts[account.id].storage=next.accounts[account.id].storage.filter(e=>e.origin!==origin);});return{applied:true,origin};}catch(error){await storageWrite(wc,before).catch(()=>{});throw new Error('待处理localStorage恢复失败，记录保留以便再次尝试。',{cause:error});}});}
  function attachView(account,view){const wc=webContents(view),ses=target(account);if(!alive(wc)||wc.session!==ses)throw new Error('视图不属于该账号。');if(attachments.has(wc))return attachments.get(wc);const listener=()=>{void applyPending(account,wc).then(result=>{if(result.applied&&alive(wc)&&currentOrigin(wc,account)===result.origin)wc.reload();}).catch(()=>{});};wc.on('did-finish-load',listener);const dispose=()=>{if(alive(wc))wc.removeListener('did-finish-load',listener);attachments.delete(wc);};attachments.set(wc,dispose);return dispose;}

  async function clearSession(account,{keepData=false}={}){return serial(account,async()=>{
    const ses=target(account),owned=views(account,ses),errors=[];
    for(const wc of owned)try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{wc.removeListener('destroyed',done);reject(new Error('页面关闭超时'));},3000);const done=()=>{clearTimeout(timer);resolve();};wc.once('destroyed',done);wc.close({waitForBeforeUnload:false});if(wc.isDestroyed()){wc.removeListener('destroyed',done);done();}});}catch{errors.push('账号页面未能关闭');}
    if(keepData)return{cleared:false,kept:true,closedViews:owned.length,...(errors.length?{error:errors.join('；')}: {})};
    if(!errors.length){for(const [name,operation]of [['flushStorageData',()=>ses.flushStorageData()],['clearStorageData',()=>ses.clearStorageData()],['clearCache',()=>ses.clearCache()],['clearAuthCache',()=>ses.clearAuthCache?.()],['flushCookies',()=>ses.cookies.flushStore()],['flushStorageData',()=>ses.flushStorageData()]])try{await operation();}catch{errors.push(`${name}未完成`);}}
    if(errors.length){let scheduled=false;try{await persist(next=>{const record=next.accounts[account.id]??{};record.cleanup={account:{id:account.id,platform:account.platform,url:account.url},requestedAt:new Date().toISOString(),lastError:errors.join('；')};next.accounts[account.id]=record;});scheduled=true;}catch{errors.push('待处理清理记录写入失败');}return{cleared:false,kept:false,error:errors.join('；'),pendingCleanup:scheduled};}
    await persist(next=>{delete next.accounts[account.id];});knownOrigins.delete(account.id);return{cleared:true,kept:false,closedViews:owned.length,pendingCleanup:false};
  });}
  async function pendingCleanup(){await initialized;await diskChain;return Object.values(pending.accounts).filter(r=>r.cleanup).map(r=>copy(r.cleanup));}
  async function retryPendingCleanup(){const records=await pendingCleanup();const results=[];for(const record of records)results.push({accountId:record.account.id,...await clearSession(record.account)});return results;}
  async function close(){await Promise.allSettled([...operations.values()]);await diskChain;}
  return{exportSession,restoreSession,clearSession,applyPending,attachView,pendingCleanup,retryPendingCleanup,close};
}
