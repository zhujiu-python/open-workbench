import path from 'node:path';
import net from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,stat} from 'node:fs/promises';
import {parseProxy} from './proxy-transport.mjs';

const fail=message=>{throw Object.assign(new Error(message),{status:400});};
const clone=value=>structuredClone(value);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const text=(value,label,max=200)=>{if(typeof value!=='string'||value.length>max||/[\0\r\n]/.test(value))fail(`${label}无效。`);return value.trim();};
const stamp=()=>new Date().toISOString();
function capacity(value){if(!Number.isSafeInteger(value)||value<1||value>2000)fail('每个出口IP的账号数必须为1–2000的整数。');return value;}
function ip(value){if(typeof value!=='string'||!net.isIP(value))fail('出口IP无效。');return net.isIPv6(value)?new URL(`http://[${value}]/`).hostname.slice(1,-1).toLowerCase():value;}
function checkIds(value,label,{empty=false,max=2000}={}){if(!Array.isArray(value)||(!empty&&!value.length)||value.length>max||value.some(x=>!validId(x))||new Set(value).size!==value.length)fail(`${label}无效、重复或超过数量限制。`);return [...value];}
const normalizedConfig=config=>({proxy:parseProxy(config.proxy),parent:parseProxy(config.parent??'',true)});

/** Persistent encrypted proxy credentials plus a revision-bound, deterministic allocation planner. */
export async function createProxyPool({dataDir,getAccounts,seal,unseal}={}){
  if(!dataDir||typeof getAccounts!=='function'||typeof seal!=='function'||typeof unseal!=='function')throw new Error('代理池需要数据目录、账号读取器及异步加密/解密注入。');
  const directory=path.resolve(dataDir),filename=path.join(directory,'proxy-pool.json');await mkdir(directory,{recursive:true});
  let state={version:1,revision:0,capacity:1,proxies:[],bindings:{}};let chain=Promise.resolve(),closed=false;
  try{
    const info=await stat(filename);if(info.size>32*1024*1024)throw new Error('size');const raw=JSON.parse(await readFile(filename,'utf8'));
    if(raw?.version!==1||!Number.isSafeInteger(raw.revision)||raw.revision<0||!Array.isArray(raw.proxies)||raw.proxies.length>20000||!raw.bindings||typeof raw.bindings!=='object'||Array.isArray(raw.bindings))throw new Error('shape');capacity(raw.capacity);const ids=new Set();
    for(const record of raw.proxies){if(!validId(record?.id)||ids.has(record.id)||typeof record.name!=='string'||record.name.length>60||typeof record.sealed!=='string'||record.sealed.length>100000||!/^[a-f0-9]{64}$/.test(record.fingerprint))throw new Error('proxy');ids.add(record.id);if(!record.sealed||Buffer.from(record.sealed,'base64').toString('base64')!==record.sealed)throw new Error('sealed');if(record.exitIp)ip(record.exitIp);}
    for(const [accountId,proxyId]of Object.entries(raw.bindings))if(!validId(accountId)||!ids.has(proxyId))throw new Error('binding');state=raw;
  }catch(error){if(error.code!=='ENOENT')throw new Error('代理池文件无效或无法读取，原文件已保留；不会改用直连。');}
  async function accounts(){const records=await getAccounts();if(!Array.isArray(records)||records.length>20000||records.some(a=>!validId(a?.id)||typeof a.name!=='string')||new Set(records.map(a=>a.id)).size!==records.length)fail('账号列表已变化或无效。');return records.map(a=>({id:a.id,name:a.name}));}
  const current=(source,list)=>{const snapshot=clone(source),ids=new Set(list.map(a=>a.id));snapshot.bindings=Object.fromEntries(Object.entries(snapshot.bindings).filter(([id])=>ids.has(id)));return snapshot;};
  async function read(){if(closed)throw new Error('代理池已关闭。');await chain;const list=await accounts();return{snapshot:current(state,list),accounts:list};}
  async function persist(next){next.revision=state.revision+1;const temporary=`${filename}.${randomUUID()}.tmp`;try{await writeFile(temporary,JSON.stringify(next,null,2),{flag:'wx',mode:0o600});await rename(temporary,filename);state=next;}finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}}
  function mutate(action){if(closed)return Promise.reject(new Error('代理池已关闭。'));const result=chain.then(async()=>{const list=await accounts(),snapshot=current(state,list);const value=await action(snapshot,list);if(hash(list)!==hash(await accounts()))fail('账号选择已变化，请重试操作。');await persist(snapshot);return clone(value);});chain=result.catch(()=>{});return result;}
  function lookup(snapshot,id){const result=snapshot.proxies.find(p=>p.id===id);if(!result)fail('代理不存在。');return result;}
  const boundCount=(snapshot,id)=>Object.values(snapshot.bindings).filter(value=>value===id).length;
  async function reveal(record){try{const plain=await unseal(Buffer.from(record.sealed,'base64'));if(typeof plain!=='string'||plain.length>10000)throw new Error();const parsed=JSON.parse(plain);if(typeof parsed.proxy!=='string'||typeof parsed.parent!=='string')throw new Error();if(hash(normalizedConfig(parsed))!==record.fingerprint)throw new Error();return{proxy:parsed.proxy,parent:parsed.parent};}catch{throw new Error('代理资料无法解密，请先解除绑定再重新填写；不会改用直连。');}}
  async function publicRecord(record,snapshot){let address='资料无法解密',hasAuth=false,locked=false;try{const parsed=parseProxy((await reveal(record)).proxy);address=`${net.isIPv6(parsed.host)?`[${parsed.host}]`:parsed.host}:${parsed.port}`;hasAuth=Boolean(parsed.username);}catch{locked=true;}
    return{id:record.id,name:record.name,address,hasAuth,locked,boundCount:boundCount(snapshot,record.id),exitIp:record.exitIp??'',testedAt:record.testedAt??'',elapsedMs:record.elapsedMs,failedAt:record.testError?record.failedAt??'':'',testError:record.testError?'最近测试失败，请重新测试':''};}
  async function list(){const{snapshot}=await read();return{version:1,revision:snapshot.revision,capacity:snapshot.capacity,bindings:clone(snapshot.bindings),proxies:await Promise.all(snapshot.proxies.map(p=>publicRecord(p,snapshot)))};}
  function compute(snapshot,selectedAccounts,input){
    if(!input||typeof input!=='object'||Array.isArray(input))fail('分配参数无效。');const limit=capacity(input.capacity),accountIds=checkIds(input.accountIds,'所选账号'),proxyIds=checkIds(input.proxyIds,'所选代理',{empty:true,max:20000});
    if(input.replace!==undefined&&typeof input.replace!=='boolean'||input.clear!==undefined&&typeof input.clear!=='boolean')fail('分配选项必须为布尔值。');
    const replace=input.replace===true,clear=input.clear===true,chosen=new Set(accountIds);if(selectedAccounts.filter(a=>chosen.has(a.id)).length!==accountIds.length)fail('账号选择已变化，请重新选择。');
    const candidates=clear?[]:proxyIds.map(proxyId=>{const record=lookup(snapshot,proxyId);if(!record.exitIp||!record.testedAt||record.testError)fail('新增绑定必须选择最近测试通过的代理。');return record;});
    const eligible=selectedAccounts.filter(a=>chosen.has(a.id)&&(clear||replace||!snapshot.bindings[a.id]));const bindings={...snapshot.bindings};for(const account of eligible)delete bindings[account.id];
    const usage=new Map(),outlet=proxyId=>{const record=lookup(snapshot,proxyId);return record.exitIp?ip(record.exitIp):`untested:${proxyId}`;};
    for(const proxyId of Object.values(bindings)){const key=outlet(proxyId);usage.set(key,(usage.get(key)??0)+1);}if([...usage.values()].some(count=>count>limit))fail('已有绑定超过所设出口容量，请增加容量或解除绑定。');
    const changes=[];for(const account of eligible){let next='';if(!clear){const record=candidates.find(p=>(usage.get(outlet(p.id))??0)<limit);if(!record)fail('出口IP容量不足，请增加代理或调整每IP账号数量。');next=record.id;bindings[account.id]=next;usage.set(outlet(next),(usage.get(outlet(next))??0)+1);}const previous=snapshot.bindings[account.id]??'';if(previous!==next)changes.push({accountId:account.id,name:account.name,previous,proxyId:next});}
    const normalizedInput={accountIds,proxyIds,capacity:limit,replace,clear};return{revision:hash({pool:snapshot,accounts:selectedAccounts}),input:normalizedInput,changes,bindings};
  }
  async function plan(input){const{snapshot,accounts:list}=await read();const result=compute(snapshot,list,input);for(const proxyId of new Set(result.changes.map(c=>c.proxyId).filter(Boolean)))await reveal(lookup(snapshot,proxyId));return result;}
  async function commit(proposal){return mutate(async(snapshot,list)=>{
    if(!proposal||proposal.revision!==hash({pool:snapshot,accounts:list}))fail('代理池或账号选择已变化，请重新预览。');const expected=compute(snapshot,list,proposal.input);if(hash(expected)!==hash(proposal))fail('分配预览无效或已被修改。');
    for(const proxyId of new Set(expected.changes.map(c=>c.proxyId).filter(Boolean)))await reveal(lookup(snapshot,proxyId));snapshot.bindings=expected.bindings;snapshot.capacity=expected.input.capacity;return{applied:expected.changes.length,bindings:clone(snapshot.bindings),capacity:snapshot.capacity};
  });}
  async function save(input){return mutate(async snapshot=>{
    if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.lines!=='string'||input.lines.length>2*1024*1024)fail('代理输入无效。');const lines=input.lines.replace(/^\uFEFF/,'').split(/\r\n|\r|\n/).map(x=>x.trim()).filter(Boolean);if(!lines.length||lines.length>1000||input.id&&lines.length!==1)fail('每行一个代理，单批最多1000条；编辑只能一条。');
    const editing=input.id;if(editing!==undefined&&!validId(editing))fail('代理标识无效。');if(editing){lookup(snapshot,editing);if(boundCount(snapshot,editing))fail('代理仍有账号绑定，请先解除绑定再编辑。');}if(snapshot.proxies.length-(editing?1:0)+lines.length>20000)fail('代理池最多保存20000条。');const parent=input.parent===undefined?'':text(input.parent,'本机中转',2048);parseProxy(parent,true);
    const fingerprints=new Set(snapshot.proxies.filter(p=>p.id!==editing).map(p=>p.fingerprint));const parsed=lines.map(proxy=>{const configuration={proxy,parent},fingerprint=hash(normalizedConfig(configuration));if(fingerprints.has(fingerprint))fail('代理已存在或本批有重复条目。');fingerprints.add(fingerprint);return{configuration,fingerprint};});const additions=[];
    for(let i=0;i<parsed.length;i++){const{configuration,fingerprint}=parsed[i];let ciphertext;try{ciphertext=await seal(JSON.stringify(configuration));}catch{fail('系统不能安全加密代理资料，未保存。');}if(!Buffer.isBuffer(ciphertext)&&typeof ciphertext!=='string'||!ciphertext.length)fail('加密器未返回有效密文，未保存。');
      const name=input.name===undefined||!String(input.name).trim()?`代理 ${snapshot.proxies.length+i+1}`:text(input.name,'代理名称',60);additions.push({id:editing??randomUUID(),name,fingerprint,sealed:Buffer.from(ciphertext).toString('base64')});}
    snapshot.proxies=snapshot.proxies.filter(p=>p.id!==editing).concat(additions);return Promise.all(additions.map(p=>publicRecord(p,snapshot)));
  });}
  const remove=id=>mutate(snapshot=>{lookup(snapshot,id);if(boundCount(snapshot,id))fail('代理仍有账号绑定，请先解除绑定再删除。');snapshot.proxies=snapshot.proxies.filter(p=>p.id!==id);return{removed:true};});
  const recordTest=(id,result)=>mutate(snapshot=>{const record=lookup(snapshot,id);const exitIp=ip(result?.ip);if(!Number.isFinite(result.elapsedMs)||result.elapsedMs<0||result.elapsedMs>120000)fail('测试耗时无效。');Object.assign(record,{exitIp,elapsedMs:result.elapsedMs,testedAt:stamp()});delete record.testError;delete record.failedAt;delete record.testFailures;return{ok:true,ip:exitIp,elapsedMs:result.elapsedMs};});
  const recordFailure=(id,failures)=>mutate(snapshot=>{const record=lookup(snapshot,id);const raw=Array.isArray(failures)?failures:failures?.proxyTestFailures;record.testFailures=(Array.isArray(raw)?raw:[]).slice(0,20).map(item=>({code:typeof item?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(item.code)?item.code:'PROXY_CONNECTION',service:typeof item?.service==='string'&&/^[A-Za-z0-9_-]{0,40}$/.test(item.service)?item.service:''}));record.testError=true;record.failedAt=stamp();return{ok:false};});
  const credentials=async id=>{const{snapshot}=await read();return reveal(lookup(snapshot,id));};
  const binding=async accountId=>{const{snapshot}=await read();return snapshot.bindings[accountId]??'';};
  const configuration=async accountId=>{const{snapshot}=await read();const proxyId=snapshot.bindings[accountId];return proxyId?{id:proxyId,...await reveal(lookup(snapshot,proxyId))}:null;};
  const prune=()=>mutate(snapshot=>({bindings:clone(snapshot.bindings)}));
  return{list,save,remove,credentials,recordTest,recordFailure,plan,commit,binding,configuration,prune,async close(){closed=true;await chain;}};
}
