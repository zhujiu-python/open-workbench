import {randomUUID} from 'node:crypto';
import {parseAccountFile} from './account-formats.mjs';
import {account as normalizeAccount} from './domain.mjs';
import {originalStorageCodec} from '../electron/session-data.mjs';

const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value);
const clone=value=>structuredClone(value);
const canceled=()=>Object.assign(new Error('导入已取消。'),{code:'IMPORT_CANCELLED'});
const failure=(code,message)=>Object.assign(new Error(message),{code});
const checkAbort=signal=>{if(signal.aborted)throw canceled();};
function chooseUntilCanceled(choose,signal){
  if(signal.aborted)return Promise.reject(canceled());
  return new Promise((resolve,reject)=>{const abort=()=>reject(canceled());signal.addEventListener('abort',abort,{once:true});Promise.resolve().then(()=>{checkAbort(signal);return choose();}).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}
function fingerprint(value){if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||typeof value.seed!=='string'||!/^[a-f0-9]{64}$/i.test(value.seed)||typeof value.createdAt!=='string'||!Number.isFinite(Date.parse(value.createdAt)))throw failure('IMPORT_FINGERPRINT','指纹格式不支持。');return{version:1,seed:value.seed,createdAt:value.createdAt};}
const SAFE_FAILURES={selecting:'文件选择未完成。',parsing:'账号文件校验未通过，未发布任何账号。',restoring:'账号会话恢复未完成，未发布任何账号。',verifying:'账号登录未获得明确验证，未发布任何账号。',identities:'浏览器身份资料保存未完成，未发布任何账号。',publishing:'账号资料保存未完成，未发布任何账号。'};

/** Native source payloads remain inside the main process; only counts and new IDs leave this coordinator. */
export function createAccountTransfer({store,desktop}={}){
  if(typeof store?.update!=='function'||typeof desktop?.chooseAccountImportFiles!=='function')throw new Error('账号导入需要本地存储与原生文件选择器。');
  const operations=new Map();let active='',closed=false,closePromise;
  function id(value){if(!validId(value))throw Object.assign(new Error('导入操作标识无效。'),{status:400});return value;}
  const status=operationId=>{id(operationId);const entry=operations.get(operationId);return entry?clone(entry.public):{operationId,stage:'unknown',done:true,published:false,canceled:false,error:'导入记录不存在。'};};
  function cancel(operationId){id(operationId);const entry=operations.get(operationId);if(!entry)return status(operationId);if(closed||entry.public.done||entry.committing)return{...status(operationId),cancelAccepted:false};entry.controller.abort();entry.public.stage='canceling';return{...status(operationId),cancelAccepted:true};}
  function run(operationId){id(operationId);if(closed)throw Object.assign(failure('IMPORT_CLOSED','账号导入已关闭，不能创建或重新执行导入。'),{status:409});const existing=operations.get(operationId);if(existing)return existing.promise;if(active)throw Object.assign(new Error('已有账号导入操作正在进行。'),{status:409});
    if(operations.size>=100){const old=[...operations].find(([,value])=>value.public.done);if(old)operations.delete(old[0]);}
    const entry={controller:new AbortController(),committing:false,public:{operationId,stage:'selecting',done:false,published:false,canceled:false,fileCount:0,total:0,processed:0,restoredSessions:0,verified:0,fullBackup:false,warning:'',error:''}};operations.set(operationId,entry);active=operationId;
    entry.promise=(async()=>{
      const{signal}=entry.controller;const prepared=[],attempted=[];let identityAttempted=false,published=false,stage='selecting';const update=(next,patch={})=>{stage=next;entry.public.stage=next;Object.assign(entry.public,patch);};
      const result=(ok,isCanceled=false)=>({ok,imported:published?prepared.length:0,fullBackup:entry.public.fullBackup,restoredSessions:published?entry.public.restoredSessions:0,published,canceled:isCanceled,importedIds:published?prepared.map(item=>item.account.id):[],...(entry.public.error?{error:entry.public.error}:{}),...(entry.public.warning?{warning:entry.public.warning}:{})});
      try{
        // Native file dialogs cannot necessarily be programmatically dismissed. They have no
        // import writes: abort ends this operation and discards a late chooser result.
        // All hooks that can create partitions/identities remain fully awaited below.
        const choice=await chooseUntilCanceled(()=>desktop.chooseAccountImportFiles({signal}),signal);if(choice?.canceled)throw canceled();checkAbort(signal);
        if(!Array.isArray(choice?.files)||!choice.files.length||choice.files.length>100)throw failure('IMPORT_FILES','文件选择无效。');update('parsing',{fileCount:choice.files.length});let bytes=0;const identityMap={};let allFull=true;
        for(const file of choice.files){checkAbort(signal);if(typeof file?.text!=='string'||typeof file.name!=='string')throw failure('IMPORT_FILES','文件内容无效。');bytes+=Buffer.byteLength(file.text,'utf8');if(bytes>32*1024*1024)throw failure('IMPORT_SIZE','账号文件总量过大。');
          const parsed=parseAccountFile(file.text,{platform:file.platform??choice.platform});const full=parsed.format==='doubao-manager-backup'&&[2,3].includes(parsed.version);allFull&&=full;
          for(const source of parsed.accounts){if(prepared.length>=2000)throw failure('IMPORT_LIMIT','本次账号总数超过2000。');const account=normalizeAccount({...source,notes:source.notes??source.remark??''});account.id=randomUUID();if(source.createdAt!==undefined){if(typeof source.createdAt!=='string'||!Number.isFinite(Date.parse(source.createdAt)))throw failure('IMPORT_DATE','账号创建时间无效。');account.createdAt=source.createdAt;}
            const wholePartition=full&&parsed.wholePartition===true,snapshot=parsed.sessions[source.sourceId];if(snapshot){originalStorageCodec.decode(snapshot.localStorage??[],account,{wholePartition});if(typeof desktop.restoreOriginalAccountSession!=='function'||typeof desktop.prepareAccountRemoval!=='function')throw failure('IMPORT_CAPABILITY','缺少原生会话恢复与补偿能力。');}
            const requiresVerification=Boolean(!full&&snapshot?.cookies?.length);if(requiresVerification&&typeof desktop.verifyImportedAccount!=='function')throw failure('IMPORT_CAPABILITY','缺少明确登录验证能力。');
            if(Object.hasOwn(parsed.fingerprints,source.sourceId)){identityMap[account.id]=fingerprint(parsed.fingerprints[source.sourceId]);if(typeof desktop.importAccountIdentities!=='function'||typeof desktop.removeAccountIdentities!=='function')throw failure('IMPORT_CAPABILITY','缺少身份资料事务能力。');}
            prepared.push({account,snapshot:snapshot?clone(snapshot):null,requiresVerification,wholePartition});
          }
        }
        update('parsing',{total:prepared.length,fullBackup:allFull});checkAbort(signal);
        await store.update(async state=>{
          checkAbort(signal);if(!Array.isArray(state.accounts))throw failure('IMPORT_STORE','账号存储无效。');const used=new Set(state.accounts.map(a=>a.id));if(prepared.some(item=>used.has(item.account.id)))throw failure('IMPORT_COLLISION','账号标识冲突。');
          if(Object.keys(identityMap).length){update('identities');identityAttempted=true;await desktop.importAccountIdentities(identityMap);checkAbort(signal);}
          for(const item of prepared){checkAbort(signal);
            if(item.snapshot){update('restoring');attempted.push(item.account);const restored=await desktop.restoreOriginalAccountSession(item.account,item.snapshot,{signal,wholePartition:item.wholePartition});if(restored?.restored!==true)throw failure('IMPORT_RESTORE','会话恢复没有明确成功。');entry.public.restoredSessions++;checkAbort(signal);}
            if(item.requiresVerification){update('verifying');const verified=await desktop.verifyImportedAccount(item.account,{signal});checkAbort(signal);if(verified?.verified!==true)throw failure('IMPORT_NOT_VERIFIED','没有明确登录正证据。');entry.public.verified++;}
            entry.public.processed++;
          }
          checkAbort(signal);update('publishing');entry.committing=true;state.accounts.push(...prepared.map(item=>clone(item.account)));
        });
        published=true;entry.public.published=true;checkAbort(signal);update('completed',{done:true});return result(true);
      }catch(cause){const failedStage=stage,isCanceled=signal.aborted||cause?.code==='IMPORT_CANCELLED';entry.committing=false;const cleanupFailures=[];
        // Once Store's atomic publication has begun it must finish. A shutdown that
        // crossed that boundary retracts only this operation's newly generated IDs,
        // then clears their native data. Never delete native data while its metadata
        // could still remain published after a failed retraction.
        if(published&&isCanceled){update('compensating');try{const importedIds=new Set(prepared.map(item=>item.account.id));await store.update(state=>{if(!Array.isArray(state.accounts))throw failure('IMPORT_STORE','账号存储无效。');state.accounts=state.accounts.filter(account=>!importedIds.has(account.id));});published=false;entry.public.published=false;}catch{cleanupFailures.push('publication');}}
        if(!published&&(attempted.length||identityAttempted)){
          update('compensating');for(const account of [...attempted].reverse())try{const cleaned=await desktop.prepareAccountRemoval(account,{clearData:true});if(cleaned?.cleared!==true||cleaned?.error)cleanupFailures.push('session');}catch{cleanupFailures.push('session');}
          if(identityAttempted)try{await desktop.removeAccountIdentities(prepared.map(item=>item.account.id));}catch{cleanupFailures.push('identity');}
        }
        entry.public.published=published;entry.public.canceled=isCanceled&&!published;
        entry.public.error=published?'关闭时新增账号资料未能撤回，账号及会话已保留。':isCanceled?'':SAFE_FAILURES[failedStage]??'账号导入未完成，未发布任何账号。';
        if(cleanupFailures.length)entry.public.warning=published?'部分新增账号资料未能撤回，关联会话及身份资料已保留，请在本机检查。':'本次账号资料未发布，但部分新建会话或身份资料尚未清理完成，请在本机检查后重试。';
        update(isCanceled&&!published?'canceled':'failed',{done:true,...(!published?{restoredSessions:0}:{})});return result(false,isCanceled&&!published);
      }finally{entry.committing=false;if(active===operationId)active='';}
    })();return entry.promise;
  }
  function close(){
    if(closePromise)return closePromise;closed=true;
    const stopping=[...operations.values()].filter(entry=>!entry.public.done);
    for(const entry of stopping){entry.controller.abort();entry.public.stage='canceling';}
    closePromise=(async()=>{await Promise.resolve();await Promise.allSettled(stopping.map(entry=>entry.promise));const incomplete=stopping.filter(entry=>!entry.public.done||entry.public.published||entry.public.warning);if(incomplete.length)throw Object.assign(new AggregateError(incomplete.map(()=>failure('IMPORT_CLOSE_INCOMPLETE','部分导入资料的退出回滚尚未完成。')),'账号导入退出清理未全部完成，请检查本机导入状态。'),{code:'IMPORT_CLOSE_INCOMPLETE'});})();return closePromise;
  }
  return{run,status,cancel,close};
}
