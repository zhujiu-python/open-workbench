import net from 'node:net';
import {randomUUID,createHash} from 'node:crypto';
import {createProxyPool} from '../server/proxy-pool.mjs';
import {createProxyTunnel,parseProxy} from '../server/proxy-transport.mjs';

const DEFAULT_ENDPOINTS=[{service:'primary',url:'https://api.ipify.org?format=json',json:true},{service:'backup',url:'https://ip.3322.net/',json:false},{service:'ip-sb',url:'https://api.ip.sb/jsonip',json:true},{service:'aws',url:'https://checkip.amazonaws.com/',json:false}];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone=value=>structuredClone(value);
const webContents=value=>value?.webContents??value?.view?.webContents??value;
const alive=wc=>wc&&typeof wc.isDestroyed==='function'&&!wc.isDestroyed();
const error=(message,code='PROXY_SETUP')=>Object.assign(new Error(message),{code});
const canonicalIP=value=>net.isIPv6(value)?new URL(`http://[${value}]/`).hostname.slice(1,-1).toLowerCase():value;

/** Native account/session coordinator. All account requests start blocked until the configured route is ready. */
export async function createAccountProxyRuntime({dataDir,safeStorage,session,getWindow=()=>null,getAccounts,getViews=()=>[],partitionForAccount=id=>`persist:owb-account-${id}`,confirmChange,testEndpoints=DEFAULT_ENDPOINTS}={}){
  if(!safeStorage||typeof session?.fromPartition!=='function'||typeof getAccounts!=='function')throw error('代理运行时缺少明确的加密、会话或账号依赖。');
  if(!Array.isArray(testEndpoints)||!testEndpoints.length||testEndpoints.length>10)throw error('出口测试端点配置无效。');
  const endpoints=testEndpoints.map((item,index)=>{const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)throw error('出口测试端点地址无效。');return{url:url.href,json:item.json!==false,service:typeof item.service==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(item.service)?item.service:`endpoint-${index}`,host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||(url.protocol==='https:'?443:80))};});
  async function cryptoReady(){if(safeStorage.getSelectedStorageBackend?.()==='basic_text')throw error('当前系统只提供明文存储，拒绝保存代理凭据。','PROXY_CRYPTO');const available=typeof safeStorage.isAsyncEncryptionAvailable==='function'?await safeStorage.isAsyncEncryptionAvailable():typeof safeStorage.isEncryptionAvailable==='function'?safeStorage.isEncryptionAvailable():false;if(!available)throw error('当前系统不能安全加密代理凭据。','PROXY_CRYPTO');}
  const seal=async value=>{await cryptoReady();const encrypted=typeof safeStorage.encryptStringAsync==='function'?await safeStorage.encryptStringAsync(value):typeof safeStorage.encryptString==='function'?safeStorage.encryptString(value):undefined;const bytes=Buffer.isBuffer(encrypted)?encrypted:encrypted?.result;if(!Buffer.isBuffer(bytes))throw error('系统加密器没有返回有效密文。','PROXY_CRYPTO');return bytes;};
  const unseal=async bytes=>{await cryptoReady();const decoded=typeof safeStorage.decryptStringAsync==='function'?await safeStorage.decryptStringAsync(bytes):typeof safeStorage.decryptString==='function'?safeStorage.decryptString(bytes):undefined;const plain=typeof decoded==='string'?decoded:decoded?.result;if(typeof plain!=='string')throw error('系统解密器没有返回有效文本。','PROXY_CRYPTO');return plain;};
  const pool=await createProxyPool({dataDir,getAccounts,seal,unseal});const records=new Map(),tokens=new Map(),controllers=new Set();let busy=false,closing=false,busyTask=Promise.resolve();
  const assertOpen=()=>{if(closing)throw error('代理运行时正在退出。');};
  function exclusive(action){assertOpen();if(busy)throw error('代理或账号网络操作正在进行，请稍后重试。','PROXY_BUSY');busy=true;const task=Promise.resolve().then(action).finally(()=>{busy=false;});busyTask=task.catch(()=>{});return task;}
  function owned(record){const raw=getViews(record.account.id);const result=(Array.isArray(raw)?raw:raw?[raw]:[]).map(webContents).filter(alive);if(result.some(wc=>wc.session!==record.session))throw error('拒绝修改其他账号的网页网络。','PROXY_ACCOUNT_SCOPE');return result;}
  function accountSession(account,supplied){if(!account||!/^[A-Za-z0-9_-]{1,100}$/.test(account.id))throw error('账号标识无效。');const partition=partitionForAccount(account.id);if(typeof partition!=='string'||!partition||partition==='persist:')throw error('账号分区无效。');const expected=session.fromPartition(partition,{cache:true});if(expected===session.defaultSession||supplied&&supplied!==expected)throw error('拒绝使用默认会话或其他账号会话。','PROXY_ACCOUNT_SCOPE');return expected;}
  function track(account,supplied){const ses=accountSession(account,supplied);let record=records.get(account.id);if(record){if(record.session!==ses)throw error('账号会话已经变化。');record.account={...account};return record;}
    record={account:{...account},session:ses,blocked:true,ready:false,switching:false,relay:null,configuration:null,key:'',preparing:null};records.set(account.id,record);
    ses.webRequest.onBeforeRequest({urls:['<all_urls>']},(_details,callback)=>callback(record.blocked?{cancel:true}:{}));return record;
  }
  async function effective(account){const bound=await pool.configuration(account.id);if(bound)return{kind:'pool',...bound};const legacy=String(account.proxy??'').trim();if(!legacy)return null;
    if(legacy.startsWith('http://')){const parsed=new URL(legacy);if(parsed.username||parsed.password||!parsed.hostname||!['','/'].includes(parsed.pathname)||parsed.search||parsed.hash)throw error('旧版HTTP代理格式无效。','PROXY_CONFIG');return{kind:'legacy-http',proxy:legacy};}
    parseProxy(legacy);return{kind:'legacy-socks',proxy:legacy,parent:''};
  }
  function protectWebRTC(record,configuration=record.configuration){for(const wc of owned(record))wc.setWebRTCIPHandlingPolicy?.(configuration?'disable_non_proxied_udp':'default');}
  async function install(record,configuration){record.blocked=true;record.ready=false;let nextRelay;const previousRelay=record.relay;
    try{
      owned(record);await record.session.closeAllConnections();assertOpen();
      if(configuration?.kind==='legacy-http')await record.session.setProxy({mode:'fixed_servers',proxyRules:configuration.proxy,proxyBypassRules:'<-loopback>'});
      else if(configuration){nextRelay=await createProxyTunnel(configuration);await record.session.setProxy({mode:'fixed_servers',proxyRules:nextRelay.proxyUrl,proxyBypassRules:'<-loopback>'});}
      else await record.session.setProxy({mode:'system'});
      await record.session.closeAllConnections();assertOpen();protectWebRTC(record,configuration);record.relay=nextRelay??null;record.configuration=configuration?clone(configuration):null;record.key=digest(configuration);record.ready=true;await previousRelay?.close();
    }catch(cause){await nextRelay?.close().catch(()=>{});record.blocked=true;record.ready=false;throw error('账号代理配置失败，该账号网络已阻止。','PROXY_ACCOUNT_BLOCKED');}
  }
  async function ensureAccount(account,supplied){assertOpen();const record=track(account,supplied);if(record.switching)throw error('该账号网络正在切换，请稍后重试。','PROXY_BUSY');if(record.preparing)return record.preparing;
    const preparing=(async()=>{try{const config=await effective(account);if(!record.ready||record.key!==digest(config))await install(record,config);protectWebRTC(record);record.blocked=false;return{ok:true,bound:config?.kind==='pool',proxyId:config?.id??'',relayProxy:record.relay?.proxyUrl??config?.proxy??''};}catch(cause){record.blocked=true;record.ready=false;await record.relay?.close().catch(()=>{});record.relay=null;await record.session.closeAllConnections().catch(()=>{});throw cause;}})();record.preparing=preparing;
    try{return await preparing;}finally{if(record.preparing===preparing)record.preparing=null;}
  }
  async function queryProxy(configuration){assertOpen();const temporary=session.fromPartition(`proxy-test-${randomUUID()}`,{cache:false});if(temporary===session.defaultSession)throw error('出口测试不能使用默认会话。');const controller=new AbortController();controllers.add(controller);const start=Date.now(),deadline=start+15000;const timer=setTimeout(()=>controller.abort(),15000);let relay,current,phase='',tunnelCode='';const failures=[];
    try{
      relay=await createProxyTunnel(configuration,{allowTarget:(host,port)=>host===current?.host&&port===current?.port,observe:()=>((stage,code)=>{phase=stage;if(code)tunnelCode=code;})});
      await temporary.setProxy({mode:'fixed_servers',proxyRules:relay.proxyUrl,proxyBypassRules:'<-loopback>'});await temporary.closeAllConnections();
      for(let index=0;index<endpoints.length;index++){
        if(controller.signal.aborted)break;current=endpoints[index];phase='';tunnelCode='';const local=new AbortController();const propagate=()=>local.abort();controller.signal.addEventListener('abort',propagate,{once:true});const slice=Math.min(6000,Math.max(1,Math.ceil((deadline-Date.now())/(endpoints.length-index))));const timeout=setTimeout(()=>local.abort(),slice);let reader;
        try{
          const response=await temporary.fetch(current.url,{signal:local.signal,credentials:'omit',cache:'no-store',redirect:'error'});if(!response.ok||!response.body)throw error('出口查询返回无效状态。','QUERY_STATUS');reader=response.body.getReader();const chunks=[];let size=0;
          for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>2048)throw error('出口查询响应过长。','QUERY_INVALID');chunks.push(Buffer.from(chunk.value));}
          const raw=Buffer.concat(chunks).toString('utf8').trim();let value;try{value=current.json?JSON.parse(raw).ip:raw;}catch{throw error('出口查询内容无效。','QUERY_INVALID');}if(typeof value!=='string'||!net.isIP(value))throw error('出口查询未返回有效IP。','QUERY_INVALID');
          return{ip:canonicalIP(value),elapsedMs:Date.now()-start};
        }catch(cause){const code=tunnelCode==='PROXY_AUTH_REJECTED'?tunnelCode:local.signal.aborted?'QUERY_TIMEOUT':cause.code&&/^[A-Z0-9_]{1,80}$/.test(cause.code)?cause.code:phase==='parent'?'PROXY_PARENT':phase==='auth'?'PROXY_AUTH_INTERRUPTED':'QUERY_CONNECTION';failures.push({code,service:current.service});if(code==='PROXY_AUTH_REJECTED')break;}
        finally{clearTimeout(timeout);controller.signal.removeEventListener('abort',propagate);local.abort();await reader?.cancel().catch(()=>{});}
      }
      throw Object.assign(error('代理出口测试失败，请检查代理或本机中转。','PROXY_TEST_FAILED'),{proxyTestFailures:failures.length?failures:[{code:'QUERY_TIMEOUT',service:''}]});
    }finally{
      clearTimeout(timer);controller.abort();controllers.delete(controller);await relay?.close().catch(()=>{});await temporary.closeAllConnections().catch(()=>{});await temporary.clearStorageData().catch(()=>{});
    }
  }
  async function test(ids){return exclusive(async()=>{if(!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(id=>typeof id!=='string')||new Set(ids).size!==ids.length)throw error('请选择1–1000个不重复的代理。');const snapshot=await pool.list();if(ids.some(id=>!snapshot.proxies.some(p=>p.id===id)))throw error('所选代理已不存在。');tokens.clear();const results=[];
    for(const id of ids){try{const result=await queryProxy(await pool.credentials(id));await pool.recordTest(id,result);results.push({id,ok:true,...result});}catch(cause){if(closing)throw cause;await pool.recordFailure(id,cause.proxyTestFailures??[{code:'PROXY_SETUP',service:''}]);results.push({id,ok:false,message:'代理测试失败，请检查配置后重新测试。'});}}return results;});}
  async function preview(input){assertOpen();if(busy)throw error('代理资料正在更新，请稍后预览。','PROXY_BUSY');const plan=await pool.plan(input);const token=randomUUID();tokens.clear();tokens.set(token,{plan,createdAt:Date.now(),consumed:false,state:{token,stage:'preview',done:false}});return{token,changes:clone(plan.changes),capacity:plan.input.capacity};}
  const status=token=>{const record=tokens.get(token);return record?clone(record.state):{token,stage:'expired',done:true,error:'分配预览已失效。'};};
  async function confirm(changes){if(confirmChange)return Boolean(await confirmChange(changes.length,clone(changes)));const{dialog}=await import('electron');const options={type:'question',title:'应用账号代理',message:`将切换${changes.length}个账号的网络并刷新相关页面。`,buttons:['取消','应用'],defaultId:0,cancelId:0};const window=getWindow();const result=window&&!window.isDestroyed()?await dialog.showMessageBox(window,options):await dialog.showMessageBox(options);return result.response===1;}
  async function apply(token){return exclusive(async()=>{const entry=tokens.get(token);if(!entry||entry.consumed||Date.now()-entry.createdAt>600000)throw error('分配预览已失效，请重新预览。','PROXY_PREVIEW_EXPIRED');entry.consumed=true;const update=patch=>Object.assign(entry.state,patch);const original=entry.plan;const touched=[];let committed=false;
    const check=async()=>{assertOpen();if(Date.now()-entry.createdAt>600000||digest(await pool.plan(original.input))!==digest(original))throw error('代理池或账号选择已变化，请重新预览。','PROXY_PREVIEW_EXPIRED');};
    try{
      await check();if(!original.changes.length){const result=await pool.commit(original);update({stage:'done',done:true,applied:0});return result;}
      update({stage:'confirm'});if(!await confirm(original.changes)){update({stage:'done',done:true,canceled:true,applied:0});return{canceled:true};}await check();
      const destinations=[...new Set(original.changes.map(change=>change.proxyId).filter(Boolean))];if(destinations.length)update({stage:'retest'});
      for(const proxyId of destinations){const before=(await pool.list()).proxies.find(proxy=>proxy.id===proxyId);let result;try{result=await queryProxy(await pool.credentials(proxyId));}catch(cause){if(!closing)await pool.recordFailure(proxyId,cause.proxyTestFailures??[]);throw cause;}if(result.ip!==before.exitIp){await pool.recordTest(proxyId,result);throw error('代理出口IP已变化，请重新预览分配。','PROXY_EXIT_CHANGED');}}
      await check();update({stage:'switch'});const accounts=await getAccounts();
      for(const change of original.changes){const account=accounts.find(value=>value.id===change.accountId);if(!account)throw error('所选账号已不存在。');const record=track(account);if(record.preparing)await record.preparing.catch(()=>{});if(record.switching)throw error('账号网络正在切换。');let previous,readable=true;try{previous=record.ready?clone(record.configuration):await effective(account);}catch{readable=false;}record.switching=true;record.blocked=true;touched.push({record,previous,readable,change});}
      for(const item of touched){const config=item.change.proxyId?{kind:'pool',id:item.change.proxyId,...await pool.credentials(item.change.proxyId)}:null;
        // Clearing a pool binding means system network, independent of the legacy field.
        await install(item.record,item.change.proxyId?config:null);
      }
      await pool.commit(original);committed=true;let refreshed=0;for(const{record}of touched){record.blocked=false;for(const wc of owned(record))try{wc.reload();refreshed++;}catch{}}
      const result={applied:original.changes.length,refreshed};update({stage:'done',done:true,...result});return result;
    }catch(cause){if(!committed)for(const{record,previous,readable}of touched){try{if(!readable)throw new Error();await install(record,previous);record.blocked=false;}catch{record.blocked=true;record.ready=false;await record.relay?.close().catch(()=>{});record.relay=null;await record.session.closeAllConnections().catch(()=>{});}}
      update({stage:'failed',done:true,error:cause.code==='PROXY_EXIT_CHANGED'?cause.message:'代理切换未完成，请核对账号网络后重新预览。'});throw cause;
    }finally{for(const{record}of touched)record.switching=false;}
  });}
  async function releaseAccount(id){const record=records.get(id);if(!record)return;if(record.switching&&!closing)throw error('账号代理正在切换，暂不能关闭。','PROXY_BUSY');record.blocked=true;record.ready=false;if(record.preparing)await record.preparing.catch(()=>{});await record.relay?.close().catch(()=>{});record.relay=null;await record.session.closeAllConnections();}
  const save=input=>exclusive(async()=>{tokens.clear();return pool.save(input);});const remove=id=>exclusive(async()=>{tokens.clear();return pool.remove(id);});
  async function close(){if(closing)return;closing=true;for(const controller of controllers)controller.abort();await busyTask;for(const record of records.values()){record.blocked=true;record.switching=false;await releaseAccount(record.account.id).catch(()=>{});}tokens.clear();await pool.close();}
  return{list:()=>pool.list(),credentials:id=>pool.credentials(id),save,remove,test,preview,apply,status,ensureAccount,releaseAccount,close};
}
