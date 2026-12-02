import path from 'node:path';
import net from 'node:net';
import {domainToASCII} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,lstat,realpath} from 'node:fs/promises';

const MAX_BYTES=8*1024*1024,MAX_FILE_BYTES=12*1024*1024;
const key=cookie=>JSON.stringify([cookie.name,cookie.domain.replace(/^\./,'').toLowerCase(),cookie.path]);
const hash=cookies=>createHash('sha256').update(JSON.stringify([...cookies].sort((a,b)=>key(a).localeCompare(key(b))))).digest('hex');
const checkedId=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(value)||['__proto__','prototype','constructor'].includes(value))throw failure('SESSION_COOKIE_ACCOUNT','账号标识无效。');return value;};
function failure(code,message){return Object.assign(new Error(message),{code});}
function validateCookies(raw){
  if(!Array.isArray(raw)||raw.length>5000)throw failure('SESSION_COOKIE_DATA','会话Cookie列表无效或超过数量限制。');const seen=new Set();let bytes=0;
  return raw.map(value=>{
    if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.name!=='string'||!value.name||value.name.length>1024||!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value.name)||typeof value.value!=='string'||Buffer.byteLength(value.value)>65536||/[\x00-\x1f\x7f]/.test(value.value))throw failure('SESSION_COOKIE_DATA','会话Cookie名称或值无效。');
    if(value.session!==true||Object.hasOwn(value,'expirationDate'))throw failure('SESSION_COOKIE_DATA','会话缓存不能包含持久Cookie或有效期。');
    if(typeof value.domain!=='string'||value.domain.length>253||value.domain.includes('..'))throw failure('SESSION_COOKIE_DATA','会话Cookie域无效。');const host=value.domain.replace(/^\./,'').toLowerCase();if(!host||!net.isIP(host)&&(host!==domainToASCII(host)||!host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))))throw failure('SESSION_COOKIE_DATA','会话Cookie域无效。');
    if(typeof value.path!=='string'||!value.path.startsWith('/')||value.path.length>4096||/[\r\n\0]/.test(value.path))throw failure('SESSION_COOKIE_DATA','会话Cookie路径无效。');
    if(['secure','httpOnly','hostOnly'].some(field=>typeof value[field]!=='boolean')||value.hostOnly&&value.domain.startsWith('.'))throw failure('SESSION_COOKIE_DATA','会话Cookie属性无效。');
    if(value.sameSite!==undefined&&!['unspecified','no_restriction','lax','strict'].includes(value.sameSite)||value.sameSite==='no_restriction'&&!value.secure||value.name.startsWith('__Secure-')&&!value.secure||value.name.startsWith('__Host-')&&(!value.secure||!value.hostOnly||value.path!=='/'))throw failure('SESSION_COOKIE_DATA','会话Cookie安全属性不完整。');
    const cookie={name:value.name,value:value.value,domain:value.domain,path:value.path,secure:value.secure,httpOnly:value.httpOnly,hostOnly:value.hostOnly,session:true,...(value.sameSite!==undefined?{sameSite:value.sameSite}:{})};const identity=key(cookie);if(seen.has(identity))throw failure('SESSION_COOKIE_DATA','会话Cookie条目重复。');seen.add(identity);bytes+=Buffer.byteLength(JSON.stringify(cookie));if(bytes>MAX_BYTES)throw failure('SESSION_COOKIE_LIMIT','会话Cookie缓存超过大小限制。');return cookie;
  });
}
function setDetails(cookie){const host=cookie.domain.replace(/^\./,'');return{url:`${cookie.secure?'https':'http'}://${net.isIPv6(host)?`[${host}]`:host}${cookie.path}`,name:cookie.name,value:cookie.value,path:cookie.path,secure:cookie.secure,httpOnly:cookie.httpOnly,...(!cookie.hostOnly?{domain:cookie.domain}:{}),...(cookie.sameSite!==undefined?{sameSite:cookie.sameSite}:{})};}

/** Preserve session-cookie attributes in an OS-encrypted app ledger; never manufacture expiration dates. */
export async function createSessionCookiePersistence({dataDir,seal,unseal,onError=()=>{}}={}){
  if(!dataDir||typeof seal!=='function'||typeof unseal!=='function')throw failure('SESSION_COOKIE_SETUP','会话Cookie保存需要数据目录及系统加解密器。');
  const dataRoot=path.resolve(dataDir);await mkdir(dataRoot,{recursive:true});const canonicalRoot=await realpath(dataRoot),directory=path.join(dataRoot,'session-cookies');await mkdir(directory,{recursive:true});const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink())throw failure('SESSION_COOKIE_PATH','会话Cookie缓存目录不能为链接。');
  const records=new Map(),owners=new WeakMap(),chains=new Map(),jobs=new Set();let closing=false,closePromise;
  const report=code=>{try{onError({code});}catch{}};
  const filename=id=>{checkedId(id);const file=path.resolve(directory,id+'.json');if(path.dirname(file)!==path.resolve(directory))throw failure('SESSION_COOKIE_PATH','会话Cookie文件路径无效。');return file;};
  async function fileInfo(id){const file=filename(id);try{const value=await lstat(file);if(!value.isFile()||value.isSymbolicLink()||value.size>MAX_FILE_BYTES)throw failure('SESSION_COOKIE_FILE','会话Cookie缓存文件无效，原文件已保留。');return{file,info:value};}catch(error){if(error.code==='ENOENT')return null;throw error;}}
  async function futurePath(value){
    let current=path.resolve(value);const tail=[];
    for(;;){try{return path.join(await realpath(current),...tail);}catch(error){if(error.code!=='ENOENT')throw error;const parent=path.dirname(current);if(parent===current)throw error;tail.unshift(path.basename(current));current=parent;}}
  }
  async function owned(id,ses){
    if(!ses||typeof ses.getStoragePath!=='function'||typeof ses.cookies?.get!=='function')throw failure('SESSION_COOKIE_SCOPE','缺少可核对的账号原生会话。');
    const storagePath=ses.getStoragePath();if(typeof storagePath!=='string'||!storagePath)throw failure('SESSION_COOKIE_SCOPE','拒绝默认会话或非持久账号会话。');
    const actual=await futurePath(storagePath),expected=path.join(canonicalRoot,'Partitions','owb-account-'+id);
    const normalize=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
    if(normalize(actual)!==normalize(expected))throw failure('SESSION_COOKIE_SCOPE','会话数据路径不属于指定账号，拒绝访问默认或其他账号会话。');
    if(owners.has(ses)&&owners.get(ses)!==id)throw failure('SESSION_COOKIE_SCOPE','会话Cookie不能跨账号共用。');owners.set(ses,id);
  }
  function enqueue(id,action,{duringClose=false}={}){checkedId(id);if(closing&&!duringClose)return Promise.reject(failure('SESSION_COOKIE_CLOSED','会话Cookie保存器正在关闭。'));const task=(chains.get(id)??Promise.resolve()).catch(()=>{}).then(action);chains.set(id,task);jobs.add(task);void task.finally(()=>{jobs.delete(task);if(chains.get(id)===task)chains.delete(id);}).catch(()=>{});return task;}
  async function read(id){const entry=await fileInfo(id);if(!entry)return null;let envelope;
    try{envelope=JSON.parse(await readFile(entry.file,'utf8'));if(envelope.version!==1||typeof envelope.sealed!=='string'||!envelope.sealed||envelope.sealed.length>MAX_FILE_BYTES||Buffer.from(envelope.sealed,'base64').toString('base64')!==envelope.sealed||typeof envelope.savedAt!=='string'||!Number.isFinite(Date.parse(envelope.savedAt))||Object.keys(envelope).some(field=>!['version','sealed','savedAt'].includes(field)))throw new Error();}catch{throw failure('SESSION_COOKIE_FILE','会话Cookie缓存格式无效，原文件已保留。');}
    let plain;try{plain=await unseal(Buffer.from(envelope.sealed,'base64'));}catch{throw failure('SESSION_COOKIE_DECRYPT','会话Cookie缓存无法解密，原文件已保留，恢复未继续。');}
    try{if(typeof plain!=='string'||Buffer.byteLength(plain)>MAX_BYTES)throw new Error();const payload=JSON.parse(plain);if(payload.version!==1||payload.accountId!==id)throw new Error();return validateCookies(payload.cookies);}catch{throw failure('SESSION_COOKIE_DATA','解密后的会话Cookie缓存无效，恢复未继续。');}
  }
  async function snapshot(record){const all=await record.session.cookies.get({});if(!Array.isArray(all))throw failure('SESSION_COOKIE_NATIVE','无法读取原生Cookie列表。');return validateCookies(all.filter(cookie=>cookie.session===true&&!Object.hasOwn(cookie,'expirationDate')));}
  async function write(id,cookies){const payload=JSON.stringify({version:1,accountId:id,cookies});if(Buffer.byteLength(payload)>MAX_BYTES)throw failure('SESSION_COOKIE_LIMIT','会话Cookie缓存超过大小限制。');let sealed;try{sealed=await seal(payload);}catch{throw failure('SESSION_COOKIE_ENCRYPT','系统无法安全加密会话Cookie，未写入明文。');}if(!Buffer.isBuffer(sealed)&&typeof sealed!=='string'||!sealed.length)throw failure('SESSION_COOKIE_ENCRYPT','系统加密器未返回有效密文。');await fileInfo(id);const file=filename(id),temporary=file+'.'+randomUUID()+'.tmp';try{await writeFile(temporary,JSON.stringify({version:1,sealed:Buffer.from(sealed).toString('base64'),savedAt:new Date().toISOString()},null,2),{flag:'wx',mode:0o600});await rename(temporary,file);}finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}}
  function detach(record){record.attached=false;clearTimeout(record.timer);record.timer=null;record.session.cookies.removeListener('changed',record.listener);}
  async function flush(record,{force=false,detached=false}={}){
    if(records.get(record.id)!==record||!record.attached&&!detached)return{saved:false,count:0};clearTimeout(record.timer);record.timer=null;
    for(let attempt=0;attempt<20;attempt++){const generation=record.generation,cookies=await snapshot(record),fingerprint=hash(cookies);if(!force&&fingerprint===record.lastHash){if(generation!==record.generation)continue;record.dirty=false;return{saved:false,count:cookies.length};}await write(record.id,cookies);record.lastHash=fingerprint;if(generation===record.generation){record.dirty=false;return{saved:true,count:cookies.length};}record.dirty=true;}
    throw failure('SESSION_COOKIE_BUSY','会话Cookie持续变化，尚未保存稳定快照。');
  }
  function schedule(record){if(closing||!record.attached)return;record.generation++;record.dirty=true;clearTimeout(record.timer);record.timer=setTimeout(()=>{record.timer=null;void enqueue(record.id,()=>flush(record)).catch(error=>report(error.code??'SESSION_COOKIE_WRITE'));},120);record.timer.unref?.();}
  function ensureAccount(account,ses){const id=checkedId(account?.id);return enqueue(id,async()=>{await owned(id,ses);if(closing)throw failure('SESSION_COOKIE_CLOSED','会话Cookie保存器正在关闭。');const previous=records.get(id);if(previous){if(previous.session!==ses)throw failure('SESSION_COOKIE_SCOPE','该账号已连接其他会话对象。');if(!previous.attached){previous.attached=true;ses.cookies.on('changed',previous.listener);}await flush(previous,{force:previous.dirty});return{restored:0,attached:true};}
      let cached;try{cached=await read(id);}catch(error){report(error.code??'SESSION_COOKIE_READ');throw error;}if(closing)throw failure('SESSION_COOKIE_CLOSED','会话Cookie保存器正在关闭。');
      const native=await ses.cookies.get({});if(!Array.isArray(native))throw failure('SESSION_COOKIE_NATIVE','无法读取账号原生Cookie。');const occupied=new Set(native.map(key));let restored=0;
      for(const cookie of cached??[]){if(occupied.has(key(cookie)))continue;if(closing)throw failure('SESSION_COOKIE_CLOSED','会话Cookie保存器正在关闭。');await ses.cookies.set(setDetails(cookie));const values=await ses.cookies.get({name:cookie.name});const actual=values.find(value=>key(value)===key(cookie));if(!actual||actual.value!==cookie.value||actual.session!==true||Object.hasOwn(actual,'expirationDate')||actual.secure!==cookie.secure||actual.httpOnly!==cookie.httpOnly||actual.hostOnly!==cookie.hostOnly||cookie.sameSite!==undefined&&actual.sameSite!==cookie.sameSite)throw failure('SESSION_COOKIE_RESTORE','会话Cookie恢复属性校验失败。');occupied.add(key(cookie));restored++;}
      if(closing)throw failure('SESSION_COOKIE_CLOSED','会话Cookie保存器正在关闭。');const record={id,session:ses,attached:true,generation:0,dirty:false,timer:null,lastHash:hash(cached??[]),listener:null};record.listener=()=>schedule(record);ses.cookies.on('changed',record.listener);records.set(id,record);try{const current=await snapshot(record);if(hash(current)!==record.lastHash){record.dirty=true;await flush(record);}}catch(error){detach(record);records.delete(id);report(error.code??'SESSION_COOKIE_WRITE');throw error;}return{restored,attached:true};
    });}
  function flushAccount(id){checkedId(id);return enqueue(id,async()=>{const record=records.get(id);if(!record)throw failure('SESSION_COOKIE_ACCOUNT','账号会话尚未连接保存器。');return flush(record,{force:true});});}
  function forgetAccount(id,{clearData=false}={}){checkedId(id);if(typeof clearData!=='boolean')throw failure('SESSION_COOKIE_OPTION','清理选项必须为布尔值。');return enqueue(id,async()=>{const record=records.get(id);if(record)detach(record);if(clearData){await fileInfo(id);await unlink(filename(id)).catch(error=>{if(error.code!=='ENOENT')throw error;});records.delete(id);return{forgotten:true,cleared:true};}if(record){await flush(record,{force:true,detached:true});records.delete(id);}return{forgotten:true,cleared:false,kept:true};});}
  function close(){if(closePromise)return closePromise;closing=true;closePromise=(async()=>{const failures=[];for(const record of records.values())detach(record);while(jobs.size)await Promise.allSettled([...jobs]);for(const record of records.values())try{await flush(record,{force:record.dirty,detached:true});}catch(error){report(error.code??'SESSION_COOKIE_WRITE');failures.push(error);}records.clear();if(failures.length)throw new AggregateError(failures,'部分账号会话Cookie未安全保存。');})();return closePromise;}
  return{ensureAccount,flushAccount,forgetAccount,close};
}
