import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {dolaProfileSegment as profileSegment} from './account-paths.mjs';
import {DOLA_CHAT_URL,loginFault,checkLoginSignal,loginOrigin,normalizeDolaLoginCookies,findDolaBrowser,browserArguments,waitForBrowserExit,waitForOwnedProfileRelease,collectDolaBrowserSession} from './dola-browser-login-transport.mjs';

const ID=/^[A-Za-z0-9_-]{1,100}$/;
const PUBLIC_CODES=new Set(['DOLA_LOGIN_ARGUMENTS','DOLA_LOGIN_ACCOUNT_SCOPE','DOLA_LOGIN_CANCELLED','DOLA_LOGIN_BROWSER_MISSING','DOLA_LOGIN_BROWSER_FAILED','DOLA_LOGIN_USER_TIMEOUT','DOLA_LOGIN_PROFILE_UNSAFE','DOLA_LOGIN_PROFILE_BUSY','DOLA_LOGIN_PROFILE_UNKNOWN','DOLA_LOGIN_PROXY','DOLA_LOGIN_RECEIVE_FAILED','DOLA_LOGIN_RECEIVE_TIMEOUT','DOLA_LOGIN_NOT_AUTHENTICATED','DOLA_LOGIN_COOKIE_INVALID','DOLA_LOGIN_RESULT_MISMATCH','DOLA_LOGIN_WRITE_FAILED','DOLA_LOGIN_NOT_PERSISTED','DOLA_LOGIN_RESTORE_FAILED','DOLA_LOGIN_RESTORE_PREPARE_FAILED']);
const clone=value=>structuredClone(value);
const safeId=value=>{if(typeof value!=='string'||!ID.test(value))throw loginFault('DOLA_LOGIN_ARGUMENTS','账号或登录操作标识无效。');return value;};
const same=(left,right)=>process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
const cookieKey=cookie=>JSON.stringify([cookie.domain,cookie.path,cookie.name]);
const matches=(expected,actual)=>expected.length===actual.length&&expected.every(cookie=>actual.some(other=>cookieKey(cookie)===cookieKey(other)&&['value','secure','httpOnly','hostOnly','sameSite'].every(key=>cookie[key]===other[key])&&(cookie.expirationDate===undefined&&other.expirationDate===undefined||Math.abs(cookie.expirationDate-other.expirationDate)<1)));
async function readIdentityBounded(action,signal){
 const timeout=new AbortController(),combined=AbortSignal.any([signal??new AbortController().signal,timeout.signal]),timer=setTimeout(()=>timeout.abort(),20000);
 // Loading a page can update cookies even without business actions. The owner
 // must acknowledge stopped/closed network activity before rollback may begin;
 // racing an abandoned callback against cancellation would permit late writes.
 try{const value=await action(combined);checkLoginSignal(signal);if(timeout.signal.aborted)throw loginFault('DOLA_LOGIN_RECEIVE_TIMEOUT','本账号登录身份核验超时。');return value;}
 catch(error){checkLoginSignal(signal);if(timeout.signal.aborted)throw loginFault('DOLA_LOGIN_RECEIVE_TIMEOUT','本账号登录身份核验超时。');throw error;}
 finally{clearTimeout(timer);}
}
async function futureRealpath(value){let current=path.resolve(value);const missing=[];for(;;){try{return path.join(await realpath(current),...missing.reverse());}catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;const parent=path.dirname(current);if(parent===current)throw error;missing.push(path.basename(current));current=parent;}}}

/** Replaces only cookies matching this account's Dola chat URL. Captured identity
 * and cookie values stay in main-process memory; rollback ignores cancellation. */
export async function receiveDolaBrowserLogin({account,attemptId,result,accountSession,verifyRestoredSession,signal,testOrigin,onRestored,beforeRestore,onCommit}={}){
 safeId(account?.id);safeId(attemptId);
 if(result?.accountId!==account.id||result.attemptId!==attemptId||result.identity?.authenticated!==true||!/^[0-9]*[1-9][0-9]*$/.test(String(result.identity.userId))||typeof verifyRestoredSession!=='function'||typeof accountSession?.cookies?.get!=='function')throw loginFault('DOLA_LOGIN_RESULT_MISMATCH','本次登录结果归属未确认，原会话未替换。');
 const next=normalizeDolaLoginCookies(result.cookies,{testOrigin}),origin=loginOrigin(testOrigin),chatURL=testOrigin?origin+'/chat/':DOLA_CHAT_URL;
 const read=async()=>normalizeDolaLoginCookies(await accountSession.cookies.get({url:chatURL}),{allowEmpty:true,testOrigin});
 const cookieURL=cookie=>(testOrigin?origin:`https://${cookie.domain.replace(/^\./,'')}`)+cookie.path;
 const clear=async()=>{for(const cookie of await read())await accountSession.cookies.remove(cookieURL(cookie),cookie.name);};
 const write=async cookies=>{for(const cookie of cookies){const details={url:cookieURL(cookie),name:cookie.name,value:cookie.value,path:cookie.path,secure:cookie.secure,httpOnly:cookie.httpOnly,sameSite:cookie.sameSite,...(cookie.hostOnly?{}:{domain:cookie.domain}),...(cookie.expirationDate===undefined?{}:{expirationDate:cookie.expirationDate})};await accountSession.cookies.set(details);}};
 if(beforeRestore!==undefined&&typeof beforeRestore!=='function')throw loginFault('DOLA_LOGIN_RESTORE_PREPARE_FAILED','缺少可确认的旧页面停止步骤。');
 let lease,outcome='unchanged',completed,raised;
 try{
  checkLoginSignal(signal);
  if(beforeRestore){try{lease=await beforeRestore({account,accountSession,signal});}catch{checkLoginSignal(signal);throw loginFault('DOLA_LOGIN_RESTORE_PREPARE_FAILED','旧账号页面尚未确认停止，未读取或替换 Cookie。');}if(typeof lease?.release!=='function')throw loginFault('DOLA_LOGIN_RESTORE_PREPARE_FAILED','旧账号页面未返回可确认的恢复租约。');}
  checkLoginSignal(signal);const previous=await read();checkLoginSignal(signal);let mutated=false;
  try{
   mutated=true;await clear();checkLoginSignal(signal);await write(next);checkLoginSignal(signal);if(!matches(next,await read()))throw loginFault('DOLA_LOGIN_WRITE_FAILED','登录会话写入读回校验失败。');
   for(let pass=0;pass<2;pass++){checkLoginSignal(signal);const identity=await readIdentityBounded(verificationSignal=>verifyRestoredSession({account,accountSession,signal:verificationSignal}),signal);checkLoginSignal(signal);if(identity?.authenticated!==true||String(identity.userId)!==String(result.identity.userId))throw loginFault('DOLA_LOGIN_NOT_PERSISTED','本账号页面的登录身份没有保持一致。');await accountSession.cookies.flushStore();}
   checkLoginSignal(signal);outcome='restored';completed={restored:true,cookieCount:next.length};try{onCommit?.();}catch{completed.warning='会话已写入，但完成通知没有得到确认。';}return completed;
  }catch(cause){
   const failure=cause?.code?.startsWith('DOLA_LOGIN_')?cause:loginFault('DOLA_LOGIN_WRITE_FAILED','新会话接收失败，原会话已恢复。');
   if(mutated)try{await clear();await write(previous);if(!matches(previous,await read()))throw Error();await accountSession.cookies.flushStore();outcome='rolled-back';}catch{outcome='rollback-failed';throw loginFault('DOLA_LOGIN_RESTORE_FAILED','新会话接收失败且原会话回滚未通过，请保留本机现场。');}
   try{await onRestored?.({account,accountSession});}catch{failure.releaseWarning=true;}throw failure;
  }
 }catch(error){raised=error;throw error;}
 finally{
  if(typeof lease?.release==='function')try{await lease.release({outcome});}catch{if(completed)completed.warning='会话已写入，但原账号页面尚未恢复显示。';else if(raised)raised.releaseWarning=true;}
 }
}

/** Caller-owned manual login flow. Nothing launches until an explicit start(). */
export async function createDolaBrowserLogin({dataDir,sessionForAccount,verifyRestoredSession,withAccountGuard,prepareAccountNetwork,findBrowser=findDolaBrowser,spawnBrowser=spawn,waitForProfileRelease=waitForOwnedProfileRelease,collectSession=collectDolaBrowserSession,onRestored,beforeRestore,testOrigin,timeoutMs=300000}={}){
 if(typeof dataDir!=='string'||!path.isAbsolute(dataDir)||[sessionForAccount,verifyRestoredSession,withAccountGuard,prepareAccountNetwork,findBrowser,spawnBrowser,waitForProfileRelease,collectSession].some(fn=>typeof fn!=='function')||beforeRestore!==undefined&&typeof beforeRestore!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<20||timeoutMs>600000)throw loginFault('DOLA_LOGIN_SETUP','独立浏览器登录依赖或超时配置无效。');
 const origin=loginOrigin(testOrigin),chatURL=testOrigin?origin+'/chat/':DOLA_CHAT_URL;await mkdir(dataDir,{recursive:true});const root=await realpath(dataDir),profileRoot=path.join(root,'external-oauth');await mkdir(profileRoot,{recursive:true});if((await lstat(profileRoot)).isSymbolicLink()||!same(await realpath(profileRoot),profileRoot))throw loginFault('DOLA_LOGIN_PROFILE_UNSAFE','独立登录目录被重定向，已拒绝使用。');
 const operations=new Map(),activeAccounts=new Map();let closed=false,closing;
 async function profileFor(accountId){safeId(accountId);const profileDirectory=path.join(profileRoot,profileSegment(accountId));await mkdir(profileDirectory,{recursive:true});const metadata=await lstat(profileDirectory);if(!metadata.isDirectory()||metadata.isSymbolicLink()||!same(await realpath(profileDirectory),profileDirectory))throw loginFault('DOLA_LOGIN_PROFILE_UNSAFE','本账号独立登录目录不安全。');return profileDirectory;}
 async function ownedSession(account){const ses=await sessionForAccount(account),storage=ses?.getStoragePath?.();if(typeof storage!=='string'||!storage||!same(await futureRealpath(storage),path.join(root,'Partitions','owb-account-'+account.id)))throw loginFault('DOLA_LOGIN_ACCOUNT_SCOPE','拒绝使用默认或其他账号的浏览器会话。');return ses;}
 const status=attemptId=>{safeId(attemptId);return clone(operations.get(attemptId)?.public??{attemptId,phase:'unknown',done:true,ok:false});};
 function cancel(attemptId){safeId(attemptId);const entry=operations.get(attemptId);if(!entry||entry.public.done||entry.committed)return{...status(attemptId),cancelAccepted:false};entry.controller.abort();entry.public.phase='canceling';return{...status(attemptId),cancelAccepted:true};}
 function start(account,{attemptId=randomUUID(),signal,onProgress=()=>{}}={}){
  safeId(account?.id);safeId(attemptId);if(account.platform!=='dola')throw loginFault('DOLA_LOGIN_ARGUMENTS','该登录流程仅适用于 Dola 账号。');account={...account};if(closed)throw loginFault('DOLA_LOGIN_CLOSED','独立浏览器登录已关闭。');const prior=operations.get(attemptId);if(prior){if(prior.public.accountId!==account.id)throw loginFault('DOLA_LOGIN_RESULT_MISMATCH','登录操作不属于当前账号。');return prior.promise;}if(activeAccounts.has(account.id))throw loginFault('DOLA_LOGIN_IN_PROGRESS','本账号已有独立浏览器登录正在进行。');
  if(signal!==undefined&&(!signal||typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))throw loginFault('DOLA_LOGIN_ARGUMENTS','登录取消信号无效。');
  if(operations.size>=100){const completed=[...operations].find(([,entry])=>entry.public.done);if(completed)operations.delete(completed[0]);else throw loginFault('DOLA_LOGIN_LIMIT','当前独立登录操作过多。');}
  const controller=new AbortController(),abort=()=>controller.abort(),entry={controller,committed:false,profilePending:false,public:{attemptId,accountId:account.id,phase:'preparing',done:false,ok:false,canceled:false}};operations.set(attemptId,entry);activeAccounts.set(account.id,attemptId);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  const update=(phase,extra={})=>{Object.assign(entry.public,{phase,...extra});try{onProgress(status(attemptId));}catch{}};
  entry.promise=Promise.resolve().then(()=>withAccountGuard(account,async()=>{
   checkLoginSignal(controller.signal);const accountSession=await ownedSession(account),network=await prepareAccountNetwork(account);checkLoginSignal(controller.signal);if(!network||typeof network.bound!=='boolean'||typeof network.proxyServer!=='string'||network.bound&&!network.proxyServer)throw loginFault('DOLA_LOGIN_PROXY','账号网络尚未确认，不会回退为直接连接。');const proxyServer=network.proxyServer;browserArguments('',chatURL,proxyServer);
   const browser=await findBrowser();if(!browser||!['edge','chrome'].includes(browser.family)||typeof browser.executablePath!=='string'||!path.isAbsolute(browser.executablePath))throw loginFault('DOLA_LOGIN_BROWSER_MISSING','未找到受支持的独立浏览器。');const profileDirectory=await profileFor(account.id);await waitForProfileRelease(profileDirectory,{signal:controller.signal});for(const previous of operations.values())if(previous.public.accountId===account.id&&previous.profilePending){previous.profilePending=false;previous.public.cleanupPending=false;delete previous.public.warning;}checkLoginSignal(controller.signal);
   const child=spawnBrowser(browser.executablePath,browserArguments(profileDirectory,chatURL,proxyServer),{shell:false,stdio:'ignore',windowsHide:false});update('waiting-for-user',{browserFamily:browser.family});try{await waitForBrowserExit(child,{signal:controller.signal,timeoutMs});}finally{try{await waitForProfileRelease(profileDirectory,{});}catch{entry.profilePending=true;throw loginFault('DOLA_LOGIN_PROFILE_BUSY','本账号登录目录仍被占用，未接收新会话。');}}
   checkLoginSignal(controller.signal);update('receiving-session');let captured;try{captured=await collectSession({profileDirectory,browser,proxyServer,signal:controller.signal,spawnBrowser,waitForProfileRelease,testOrigin});}catch(error){if(error.code==='DOLA_LOGIN_PROFILE_BUSY'||error.code==='DOLA_LOGIN_PROFILE_UNKNOWN')entry.profilePending=true;throw error;}
   checkLoginSignal(controller.signal);update('restoring-session');const received=await receiveDolaBrowserLogin({account,attemptId,result:{...captured,accountId:captured?.accountId??account.id,attemptId:captured?.attemptId??attemptId},accountSession,verifyRestoredSession,signal:controller.signal,testOrigin,onRestored,beforeRestore,onCommit:()=>{entry.committed=true;}});entry.committed=true;const warning=received.warning?{warning:received.warning}:{};update('completed',{done:true,ok:true,restored:true,cookieCount:received.cookieCount,...warning});return{ok:true,accountId:account.id,attemptId,browserFamily:browser.family,restored:true,cookieCount:received.cookieCount,...warning};
  })).catch(error=>{const canceled=controller.signal.aborted&&error?.code!=='DOLA_LOGIN_RESTORE_FAILED'&&!entry.profilePending;const code=PUBLIC_CODES.has(error?.code)?error.code:'DOLA_LOGIN_FAILED';update(canceled?'canceled':'failed',{done:true,ok:false,canceled,error:code,message:canceled?'本次浏览器登录已取消。':code==='DOLA_LOGIN_RESTORE_FAILED'?'新会话接收失败且原会话回滚未通过，请保留本机现场。':'独立浏览器登录未完成，未确认新会话。',...(error?.releaseWarning?{warning:'原会话已处理，但账号页面尚未恢复显示。'}:{}),...(entry.profilePending?{cleanupPending:true,warning:'独立登录浏览器尚未确认退出，请关闭本账号的登录窗口后重试。'}:{})});throw loginFault(code,entry.public.message);}).finally(()=>{signal?.removeEventListener('abort',abort);if(activeAccounts.get(account.id)===attemptId)activeAccounts.delete(account.id);});return entry.promise;
 }
 function close(){if(closing)return closing;closed=true;const stopping=[...operations.values()].filter(entry=>!entry.public.done);for(const entry of stopping)entry.controller.abort();closing=Promise.allSettled(stopping.map(entry=>entry.promise)).then(()=>{if([...operations.values()].some(entry=>entry.profilePending))throw loginFault('DOLA_LOGIN_PROFILE_BUSY','部分独立登录浏览器尚未确认退出。');});return closing;}
 return{start,status,cancel,close,profileDirectory:accountId=>path.join(profileRoot,profileSegment(safeId(accountId)))};
}
