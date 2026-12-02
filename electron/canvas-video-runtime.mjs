import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,lstat,readFile,writeFile,rename,unlink,realpath} from 'node:fs/promises';
import {accountPoolKey,taskAccountCooldown,orderTaskAccounts,failureTaskCooldown,dailyAccountMarker,normalizeTaskCooldown} from './account-task-policy.mjs';

const now=()=>new Date().toISOString();
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fault=(code,message,status=409)=>Object.assign(new Error(message),{code,status});
const unknownMessage='网页提交结果尚未确认；仅可查询原任务，不会再次发送。';
const preparationMessage='网页准备动作结果尚未确认；保留本次记录，不会自动新建画布或发送。';
const preparationFailureMessages=Object.freeze({
 VIDEO_PARAMETERS:'网页模型、时长、比例或提示词未能回读确认，尚未提交生成。',
 VIDEO_INPUT_BUSY:'账号网页已有输入或调试操作，请结束后再试；尚未提交生成。',
 VIDEO_INPUT_UNAVAILABLE:'账号网页输入不可用，请重新打开账号页面；尚未提交生成。',
 VIDEO_INPUT_TIMEOUT:'网页输入操作等待超时，尚未提交生成。',
 VIDEO_INPUT_ABORTED:'网页输入已取消或超过期限，尚未提交生成。',
 VIDEO_INPUT_DETACHED:'网页输入连接已断开，尚未提交生成。',
 VIDEO_COMMAND_TIMEOUT:'网页准备或参数核对等待超时，尚未提交生成。',
 VIDEO_DOM_UNCONFIRMED:'网页控件未确认，尚未提交生成。',
 VIDEO_PREPARATION:'画布入口、草稿或准备回执未确认，尚未提交生成。',
 VIDEO_BLOCKED:'网页要求人工处理登录、验证或使用权限，尚未提交生成。'
});
// Exact local phrases only: CHAT_VIDEO_BLOCKED can also wrap a remote DOM
// exception, so its code alone never makes arbitrary renderer text publishable.
const chatPreparationMessages=new Set([
 ...['聊天输入框','聊天输入区','视频参数入口','视频模型入口','模型菜单','视频参数菜单','视频模式入口','指定模型选项','指定比例','指定清晰度','时长滑条','参考图上传控件','发送按钮'].map(name=>name+'无法唯一识别，尚未提交生成。'),
 '目标控件尚不可用，尚未提交生成。',
 '参数入口缺少可核对的面板标识，尚未提交生成。',
 '参数菜单不属于当前输入框，尚未提交生成。',
 '没有找到可读秒数的时长区域。','不能读取时长滑条的实际秒数。',
 '输入框已有其他草稿，请先处理后再提交。',
 '网页已有待处理文件，尚未上传本次参考图。',
 '输入页、模型或提示词已变化，尚未提交生成。',
 '网页参数回读不符，尚未提交生成。',
 '参考图上传完成状态无法核对，尚未提交生成。',
 '网页控件未就绪或回读不符，尚未提交生成。',
 '网页时长范围不支持本次请求，尚未提交生成。',
 '时长滑条未选中指定秒数，尚未提交生成。',
 '页面需要人工处理验证。','页面需要用户自行登录。',
 '页面要求付费确认，自动流程已停止。','页面显示访问限制，自动流程已停止。',
 '页面要求用户自行确认素材授权。','页面要求人工确认生成参数，自动流程已停止。',
 '页面请求更换或降级模型，自动流程已停止。',
 '该账号页面正在处理另一个任务。','该聊天页面正在处理其他任务。',
 '当前聊天含有过多旧记录或附件，请先打开独立空聊天。',
 '参考图尚未全部批准。','批准参考图的数据格式无效。',
 '本次参考图总量超过网页驱动安全传输上限。',
 '页面已离开允许的聊天地址。','账号不在对应平台的聊天页面。',
 '账号网页已关闭。','任务已超过提交期限。',
 '账号网页操作未确认；不会重复发送。'
]);
function preparationFailureMessage(error){
 if(error?.code==='CHAT_VIDEO_BLOCKED')return typeof error.message==='string'&&chatPreparationMessages.has(error.message)?error.message:'网页控件未确认，尚未提交生成。';
 return Object.hasOwn(preparationFailureMessages,error?.code)?preparationFailureMessages[error.code]:'网页准备或参数核对未通过，尚未提交生成。';
}
const cooldownMarkerWarning='账号冷却已保存，但账号列表标记未能同步。';
const preparationStages=new Set(['new-work','create-canvas','new-video']);
const uncertainPreparation=job=>Boolean(job.preparationIntent&&!job.preparationIntent.confirmedAt);
const states=new Set(['queued','preparing','running','succeeded','failed','unknown','cancelled']);
const modelLabels={'seedance2.0fast':'Seedance 2.0 Fast','seedance2.0mini':'Seedance 2.0 Mini','seedance2.5':'Seedance 2.5','seedance2.5-flash':'Seedance 2.5 Flash'};
const limits={jobs:500,bytes:32*1024*1024,referenceBytes:20*1024*1024};
function text(value,max,required=false){if(typeof value!=='string'||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)||required&&!value.trim())throw fault('VIDEO_INPUT','画布视频输入无效。',400);return value;}
function coords(value){if(!value||typeof value!=='object'||Array.isArray(value))throw fault('VIDEO_INPUT','画布任务标识无效。',400);return Object.fromEntries(['canvasId','nodeId','requestId'].map(k=>[k,text(value[k],80,true)]));}
function normalize(raw){
 const result={...coords(raw),platform:raw.platform,model:raw.model,duration:raw.duration,ratio:raw.ratio,generationMode:raw.generationMode??'chat',accountId:text(raw.accountId??'',200),prompt:text(raw.prompt,10000,true).replace(/\r\n?/g,'\n').trim()};
 if(!['doubao','dola'].includes(result.platform)||!['seedance2.0fast','seedance2.0mini','dreamina-seedance2.5','seedance2.5','seedance2.5-flash'].includes(result.model)||!['chat','canvas'].includes(result.generationMode)||!['16:9','9:16'].includes(result.ratio)||![5,10,15,30].includes(result.duration))throw fault('VIDEO_INPUT','视频平台、模型或参数无效。',400);
 if(result.model==='dreamina-seedance2.5'&&result.platform!=='dola'||['seedance2.5','seedance2.5-flash'].includes(result.model)&&result.platform!=='doubao'||result.generationMode==='canvas'&&result.platform!=='doubao'||result.duration===30&&!['dreamina-seedance2.5','seedance2.5','seedance2.5-flash'].includes(result.model))throw fault('VIDEO_INPUT','所选平台、模型、模式或时长组合不受支持。',400);
 if(raw.resolution!==undefined){if(result.platform!=='doubao'||result.model!=='seedance2.5'||!['720p','1080p'].includes(raw.resolution))throw fault('VIDEO_INPUT','所选模型不支持此分辨率。',400);result.resolution=raw.resolution;}
 const references=raw.references??[];if(!Array.isArray(references)||references.length>9)throw fault('VIDEO_INPUT','参考图最多9张。',400);result.references=references.map(ref=>{if(!ref||typeof ref!=='object'||Array.isArray(ref))throw fault('VIDEO_INPUT','参考图资料无效。',400);return Object.fromEntries(['url','preview','resourceId'].filter(k=>ref[k]!==undefined).map(k=>[k,text(ref[k],k==='resourceId'?200:8192)]));});return result;
}
function ownerData(owner){if(!owner||typeof owner!=='object'||Array.isArray(owner))throw fault('VIDEO_OWNER','网页未返回可确认的任务归属。');let encoded;try{encoded=JSON.stringify(owner);}catch{throw fault('VIDEO_OWNER','网页任务归属无效。');}if(encoded.length>16384)throw fault('VIDEO_OWNER','网页任务归属超过限制。');text(owner.key,500,true);const cloned=JSON.parse(encoded);if(Object.keys(cloned).some(k=>['__proto__','constructor','prototype'].includes(k)))throw fault('VIDEO_OWNER','网页任务归属结构无效。');return cloned;}
function sourceData(value){const result=typeof value==='string'?{url:value}:value?.resultUrl?{url:value.resultUrl}:value;if(!result||typeof result!=='object')throw fault('VIDEO_SAVE','视频素材尚未确认入库。');return{url:text(result.url,8192,true),preview:text(result.preview??'',8192),resourceId:text(result.resourceId??'',200)};}
function referenceData(value,index){if(!value||typeof value!=='object')throw fault('VIDEO_REFERENCE','参考图未获批准。');const url=value.dataUrl??(value.base64&&value.mime?'data:'+value.mime+';base64,'+value.base64:'');const match=/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);if(!match||value.mime!==match[1]||match[2].length%4||match[2].length>Math.ceil(limits.referenceBytes/3)*4)throw fault('VIDEO_REFERENCE','参考图格式或大小无效。');const bytes=Buffer.from(match[2],'base64');if(bytes.length>limits.referenceBytes||bytes.toString('base64')!==match[2])throw fault('VIDEO_REFERENCE','参考图格式或大小无效。');return{dataUrl:url,mime:match[1],name:'reference-'+(index+1)+'.'+({'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'}[match[1]])};}
function localOrigins(raw){if(!Array.isArray(raw)||raw.length>20)throw fault('VIDEO_SETUP','本地测试来源无效。',400);return raw.map(value=>{let url;try{url=new URL(value);}catch{throw fault('VIDEO_SETUP','本地测试来源无效。',400);}if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password)throw fault('VIDEO_SETUP','测试来源只能为本机。',400);return url.origin;});}
async function futureRealpath(value){let candidate=path.resolve(value);const missing=[];for(;;){try{return path.join(await realpath(candidate),...missing.reverse());}catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;const parent=path.dirname(candidate);if(parent===candidate)throw error;missing.push(path.basename(candidate));candidate=parent;}}}
function abortError(){return fault('VIDEO_ABORT','已停止本地网页跟踪。');}
function delay(ms,signal){return new Promise((resolve,reject)=>{if(signal.aborted)return reject(abortError());const stop=()=>{clearTimeout(timer);reject(abortError());};const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);signal.addEventListener('abort',stop,{once:true});});}

/** Original sources are protocol evidence only; no original code or license/bridge is loaded. */
export const CANVAS_VIDEO_FACTS=Object.freeze({
 source:'win-unpacked/resources/canvas-bridge/bridge/doubao-canvas.js',sha256:'559850d791b912f8b7a8aa59b33d9ee863642ae8500770caf1fa355ce31e74f9',
 evidence:'static source, not a live platform generation',scope:'observed normal Doubao work/cloud/skill/canvas/video-node flow or already opened unique pending video node',
 pendingResource:'video:<nativeNodeId>',input:'canvas-generator:<nativeCanvasId>:<nativeNodeId>',state:'data-canvas-generation-state',version:'data-canvas-generation-version',
 limitations:['No page reload, unknown-action replay, promotion dismissal or unobserved entry fallback.','Folded parameter menus are not guessed.','Chat/Dola require a separately supported driver.','No CAPTCHA, login, region, subscription or payment interaction.']
});

/** Async local journal and account lifecycle coordinator; submit returns before any browser operation. */
export async function createCanvasVideoRuntime({dataDir,getAccounts,getActiveAccountId=()=>'',onAccountCooldown,acquireOwnedAccountView,resolveReference,saveResult,withAccountGuard,driver,testOrigins=[],pollIntervalMs=1000,timeoutMs=600000,commandTimeoutMs=10000,preparationTimeoutMs=commandTimeoutMs}={}){
 if(typeof dataDir!=='string'||!path.isAbsolute(dataDir)||[getAccounts,acquireOwnedAccountView,saveResult,withAccountGuard].some(value=>typeof value!=='function')||!Number.isInteger(pollIntervalMs)||pollIntervalMs<10||pollIntervalMs>60000||!Number.isInteger(timeoutMs)||timeoutMs<10||timeoutMs>36000000||!Number.isInteger(commandTimeoutMs)||commandTimeoutMs<10||commandTimeoutMs>60000||!Number.isInteger(preparationTimeoutMs)||preparationTimeoutMs<10||preparationTimeoutMs>180000)throw fault('VIDEO_SETUP','桌面视频需要明确的账号、网页、素材和账号保护依赖。',400);
 const allowedTests=localOrigins(testOrigins),directory=path.resolve(dataDir),filename=path.join(directory,'canvas-video-tasks.json');await mkdir(directory,{recursive:true});const canonicalRoot=await realpath(directory);driver??=createDoubaoCanvasDriver({testOrigins:allowedTests});if(['supports','prepare','preflight','submit','read'].some(k=>typeof driver[k]!=='function'))throw fault('VIDEO_SETUP','视频网页驱动接口不完整。',400);
 if(typeof getActiveAccountId!=='function'||onAccountCooldown!==undefined&&typeof onAccountCooldown!=='function')throw fault('VIDEO_SETUP','账号池回调配置无效。',400);
 let jobs=[],policy={rotationIndexes:{},cooldowns:[]},serial=Promise.resolve(),closed=false,closing,cooldownSyncPersistenceWarning='';const active=new Map(),scheduled=new Map(),accountTails=new Map(),querying=new Map(),unsyncedCooldownAccounts=new Set();
 async function atomic(value,nextPolicy=policy){const bytes=JSON.stringify({version:1,jobs:value,...nextPolicy});if(Buffer.byteLength(bytes)>limits.bytes)throw fault('VIDEO_LIMIT','视频任务记录已达大小限制。');const temporary=filename+'.'+randomUUID()+'.tmp';try{await writeFile(temporary,bytes,{flag:'wx',mode:0o600});await rename(temporary,filename);}catch{throw fault('VIDEO_DISK','视频任务记录未安全保存，未继续网页动作。',500);}finally{await unlink(temporary).catch(()=>{});}}
 const serially=fn=>{const result=serial.then(fn);serial=result.catch(()=>{});return result;};
 const publicJob=job=>structuredClone({id:job.id,taskId:job.id,...coords(job),kind:'video',status:job.status==='preparing'?'queued':job.status,stage:job.stage??'',progress:job.status==='succeeded'?100:job.status==='running'?55:0,message:job.message??'',alreadySubmitted:Boolean(job.submittedAt),uncertain:job.status==='unknown',preparationUncertain:job.status==='unknown'&&uncertainPreparation(job),accountId:job.accountId,results:job.results??[],...(job.policyWarning?{warning:job.policyWarning}:{}),resultUrl:job.results?.[0]?.source?.url??'',...(job.owner?.conversationId?{conversationId:job.owner.conversationId}:{}),createdAt:job.createdAt,updatedAt:job.updatedAt});
 const change=(id,fn)=>serially(async()=>{const next=structuredClone(jobs),job=next.find(item=>item.id===id);if(!job)throw fault('VIDEO_MISSING','视频任务不存在。',404);if(fn(job)===false)return publicJob(job);job.updatedAt=now();await atomic(next);jobs=next;return publicJob(job);});
 const get=id=>jobs.find(job=>job.id===id);
 try{const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>limits.bytes)throw Error();const parsed=JSON.parse(await readFile(filename,'utf8'));if(parsed.version!==1||!Array.isArray(parsed.jobs)||parsed.jobs.length>limits.jobs)throw Error();const seenIds=new Set(),seenScopes=new Set();for(const job of parsed.jobs){const request=normalize(job.request);if(!/^[0-9a-f-]{36}$/i.test(job.id)||seenIds.has(job.id)||seenScopes.has(job.scope)||job.scope!==digest(coords(request))||job.payloadHash!==digest(request)||!states.has(job.status)||typeof job.accountId!=='string'||!job.accountId||JSON.stringify(coords(job))!==JSON.stringify(coords(request)))throw Error();if(request.accountId&&job.accountId!==request.accountId)throw Error();if(job.selectionRotationIndex!==undefined&&(!Number.isSafeInteger(job.selectionRotationIndex)||job.selectionRotationIndex<0))throw Error();if(job.selectionSource!==undefined&&!['explicit','manager-active','round-robin'].includes(job.selectionSource))throw Error();if(job.owner)ownerData(job.owner);if(job.preparationIntent&&(!preparationStages.has(job.preparationIntent.stage)||!Number.isFinite(Date.parse(job.preparationIntent.startedAt))||job.preparationIntent.confirmedAt&&!Number.isFinite(Date.parse(job.preparationIntent.confirmedAt))))throw Error();if(job.results){if(!Array.isArray(job.results)||job.results.length>1||job.results.some(r=>r.type!=='video'))throw Error();for(const result of job.results)sourceData(result.source);}seenIds.add(job.id);seenScopes.add(job.scope);}jobs=parsed.jobs;const indexes=parsed.rotationIndexes??{};if(!indexes||typeof indexes!=='object'||Array.isArray(indexes)||Object.entries(indexes).some(([key,value])=>!['doubao:chat','doubao:canvas','dola:chat'].includes(key)||!Number.isSafeInteger(value)||value<0))throw Error();const cooldowns=parsed.cooldowns??[];if(!Array.isArray(cooldowns)||cooldowns.length>4000)throw Error();policy={rotationIndexes:{...indexes},cooldowns:cooldowns.map(normalizeTaskCooldown)};if(new Set(policy.cooldowns.map(item=>item.accountId+':'+item.scope)).size!==policy.cooldowns.length)throw Error();for(const old of jobs)if(!old.request.accountId&&!(accountPoolKey(old.request)in indexes))policy.rotationIndexes[accountPoolKey(old.request)]=(policy.rotationIndexes[accountPoolKey(old.request)]??0)+1;}catch(error){if(error.code!=='ENOENT')throw fault('VIDEO_DISK','视频任务记录无效，原文件已保留。',500);}
 for(const job of jobs){const validDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));if(!validDate(job.createdAt)||!validDate(job.updatedAt)||job.submittedAt&&(!validDate(job.submittedAt)||!job.owner)||job.status==='succeeded'&&(!job.submittedAt||job.results?.length!==1)||job.results?.length&&job.status!=='succeeded')throw fault('VIDEO_DISK','视频任务状态与提交记录不一致，原文件已保留。',500);}
 let recovered=false;for(const job of jobs)if(['queued','preparing','running'].includes(job.status)){job.status='unknown';job.stage='interrupted';job.message=job.submittedAt?unknownMessage:uncertainPreparation(job)?preparationMessage:unknownMessage;job.updatedAt=now();recovered=true;}if(recovered)await atomic(jobs);
 function lookup(input){const coordinate=coords(input),scope=digest(coordinate),job=input.taskId?jobs.find(j=>j.id===input.taskId):jobs.find(j=>j.scope===scope);if(!job||job.scope!==scope)throw fault('VIDEO_MISSING','任务不属于当前画布节点或请求。',404);return job;}
 function accountFor(job){const accounts=getAccounts();if(!Array.isArray(accounts))throw fault('VIDEO_ACCOUNT','账号列表不可用。');const account=accounts.find(value=>value.id===job.accountId&&value.platform===job.request.platform);if(!account)throw fault('VIDEO_ACCOUNT','原任务账号已不存在，不能切换账号查询。');return account;}
 function availableAccounts(request,{ignoreJobId='',excluded=[],activeAccountId='',rotationIndex=0}={}){
  const accounts=getAccounts();if(!Array.isArray(accounts))throw fault('VIDEO_ACCOUNT','账号列表不可用。');
  const selected=request.accountId?accounts.find(account=>account.id===request.accountId):null;
  if(request.accountId&&(!selected||selected.platform!==request.platform))throw fault('VIDEO_ACCOUNT','指定账号不存在或平台不匹配。');
  if(selected?.automationEnabled===false)throw fault('VIDEO_ACCOUNT','指定账号已禁止自动调用。');
  const selectedCooldown=selected&&taskAccountCooldown(selected,request,policy.cooldowns);
  if(selectedCooldown)throw fault('VIDEO_ACCOUNT_COOLDOWN','指定账号正在冷却（'+selectedCooldown.reason+'），请等待截止时间后再运行。');
  const candidates=accounts.filter(account=>account.platform===request.platform&&account.automationEnabled!==false&&!excluded.includes(account.id)&&!taskAccountCooldown(account,request,policy.cooldowns)&&!jobs.some(job=>job.id!==ignoreJobId&&job.accountId===account.id&&job.status==='unknown'&&(job.submittedAt||uncertainPreparation(job))));
  const ordered=orderTaskAccounts({accounts:candidates,requestedAccountId:request.accountId,activeAccountId,rotationIndex});
  const idle=ordered.accounts.filter(account=>!jobs.some(job=>job.id!==ignoreJobId&&job.accountId===account.id&&['queued','preparing','running'].includes(job.status)));
  return{...ordered,accounts:idle.length?idle:ordered.accounts};
 }
 async function recordFailureCooldown(id,evidence,signal){
  if(closed||signal?.aborted)return;const job=get(id);if(!job||['cancelled','succeeded'].includes(job.status))return;const record=failureTaskCooldown(job.accountId,job.request,evidence);if(!record)return;
  let saved;await serially(async()=>{if(closed||signal?.aborted)return;const next=structuredClone(policy),entries=next.cooldowns.filter(item=>item.until>Date.now()),previous=entries.find(item=>item.accountId===record.accountId&&item.scope===record.scope);const oldDaily=previous&&dailyAccountMarker(previous.accountId,previous),newDaily=dailyAccountMarker(record.accountId,record);if(previous&&(oldDaily&&!newDaily||Boolean(oldDaily)===Boolean(newDaily)&&previous.until>=record.until)){saved=previous;return;}next.cooldowns=entries.filter(item=>item.accountId!==record.accountId||item.scope!==record.scope);next.cooldowns.push(record);if(next.cooldowns.length>4000)throw fault('VIDEO_LIMIT','账号冷却记录过多。');await atomic(jobs,next);policy=next;saved=record;});
  if(saved?.scope==='account'&&dailyAccountMarker(saved.accountId,saved))await synchronizeAccountCooldowns(getAccounts,new Set([saved.accountId]));
 }
 // This journal-only operation shares the write queue with new cooldowns, so an
 // older startup snapshot cannot overwrite a newer reason or deadline. Its
 // reader is explicitly supplied at boot because main's workbench variable is
 // not assigned until createWorkbenchServer returns.
 function synchronizeAccountCooldowns(readAccounts,onlyIds){return serially(async()=>{
  if(closed)return{ok:false,synced:0,skipped:0,failed:0,warning:'视频运行时已关闭。'};
  cooldownSyncPersistenceWarning='';
  let synced=0,skipped=0,failed=0;const processed=new Set(onlyIds??[...unsyncedCooldownAccounts,...jobs.filter(job=>job.policyWarning===cooldownMarkerWarning).map(job=>job.accountId)]);
  for(const record of policy.cooldowns){
   if(onlyIds&&!onlyIds.has(record.accountId))continue;processed.add(record.accountId);
   const marker=record.scope==='account'&&record.until>Date.now()?dailyAccountMarker(record.accountId,record):null;
   if(!marker){skipped++;if(record.scope==='account')unsyncedCooldownAccounts.delete(record.accountId);continue;}
   try{
    const accounts=readAccounts();if(!Array.isArray(accounts))throw Error('account list unavailable');
    const account=accounts.find(value=>value.id===record.accountId);
    if(!account){skipped++;unsyncedCooldownAccounts.delete(record.accountId);continue;}
    const existing=account.cooldownMarker;
    if(existing&&['accountId','until','reason','label'].every(key=>existing[key]===marker[key])){skipped++;unsyncedCooldownAccounts.delete(record.accountId);continue;}
    if(typeof onAccountCooldown!=='function')throw Error('marker hook unavailable');
    const result=await onAccountCooldown(marker);
    if(result?.saved===false){if(result.expired&&record.until<=Date.now()){skipped++;unsyncedCooldownAccounts.delete(record.accountId);continue;}throw Error('marker not saved');}
    synced++;unsyncedCooldownAccounts.delete(record.accountId);
   }catch{
    // Deletion can win the metadata queue after the initial lookup. Never
    // recreate it, and do not report a deleted account as a sync failure.
    let deleted=false;try{const accounts=readAccounts();deleted=Array.isArray(accounts)&&!accounts.some(value=>value.id===record.accountId);}catch{}
    if(deleted){skipped++;unsyncedCooldownAccounts.delete(record.accountId);}else{failed++;unsyncedCooldownAccounts.add(record.accountId);}
   }
  }
  if(!onlyIds){const futureIds=new Set(policy.cooldowns.filter(record=>record.scope==='account'&&record.until>Date.now()&&dailyAccountMarker(record.accountId,record)).map(record=>record.accountId));for(const id of unsyncedCooldownAccounts)if(!futureIds.has(id))unsyncedCooldownAccounts.delete(id);}
  const next=structuredClone(jobs);let changed=false;
  for(const job of next)if(processed.has(job.accountId)){
   if(unsyncedCooldownAccounts.has(job.accountId)){if(!job.policyWarning){job.policyWarning=cooldownMarkerWarning;changed=true;}}
   else if(job.policyWarning===cooldownMarkerWarning){delete job.policyWarning;changed=true;}
  }
  if(changed)try{await atomic(next);jobs=next;}catch{cooldownSyncPersistenceWarning='账号冷却同步提示未能保存；原任务记录已保留，可重试。';}
  return{ok:unsyncedCooldownAccounts.size===0&&!cooldownSyncPersistenceWarning,synced,skipped,failed,warning:unsyncedCooldownAccounts.size?cooldownMarkerWarning:cooldownSyncPersistenceWarning};
 });}
 function reconcileAccountCooldowns({getAccounts:readAccounts=getAccounts}={}){if(typeof readAccounts!=='function')throw fault('VIDEO_SETUP','账号状态读取服务配置无效。',400);return synchronizeAccountCooldowns(readAccounts);}
 async function viewFor(account){
  const lease=await acquireOwnedAccountView(account),releaseOwned=lease?.release;let releasePromise;
  // Ownership checks can fail before the caller receives this lease. Both that
  // failure path and the successful caller share one idempotent native release.
  const release=typeof releaseOwned==='function'?()=>releasePromise??=Promise.resolve().then(()=>releaseOwned.call(lease)):null;
  try{
   const wc=lease?.webContents??lease;
   if(!wc||typeof wc.executeJavaScript!=='function'||typeof wc.getURL!=='function'||typeof wc.session?.getStoragePath!=='function')throw fault('VIDEO_VIEW','没有可核对的账号网页。');
   const nativePath=wc.session.getStoragePath();if(typeof nativePath!=='string'||!nativePath)throw fault('VIDEO_VIEW','拒绝默认或非持久网页会话。');
   const actual=await futureRealpath(nativePath),expected=path.join(canonicalRoot,'Partitions','owb-account-'+account.id),canonical=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
   if(!/^[A-Za-z0-9_-]{1,100}$/.test(account.id)||canonical(actual)!==canonical(expected))throw fault('VIDEO_VIEW','网页会话不属于选中账号。');
   validateView(wc,account);return{webContents:wc,release};
  }catch(error){
   try{await release?.();}catch(releaseError){throw Object.assign(new AggregateError([error,releaseError],error?.message??'账号网页校验失败，且租约释放未确认。',{cause:error}),{code:error?.code,status:error?.status});}
   throw error;
  }
 }
 function validateView(wc,account){if(wc.isDestroyed?.())throw fault('VIDEO_VIEW','账号网页已关闭。');let url;try{url=new URL(wc.getURL());}catch{throw fault('VIDEO_VIEW','账号网页地址无法确认。');}const hosts=account.platform==='doubao'?['www.doubao.com','doubao.com']:['www.dola.com','dola.com'];if(url.username||url.password||!(url.protocol==='https:'&&hosts.includes(url.hostname)||allowedTests.includes(url.origin)))throw fault('VIDEO_VIEW','账号网页已离开所属第一方来源。');}
 async function invoke(method,parameters){if(parameters.signal.aborted)throw abortError();validateView(parameters.webContents,parameters.account);const allowance=method==='prepare'?preparationTimeoutMs:commandTimeoutMs,deadline=Date.now()+allowance,operation=new AbortController(),signal=AbortSignal.any([parameters.signal,operation.signal]);let timer;try{return await Promise.race([Promise.resolve().then(()=>driver[method]({...parameters,signal,deadline})),new Promise((_,reject)=>{timer=setTimeout(()=>{reject(fault('VIDEO_COMMAND_TIMEOUT','网页动作未确认。'));operation.abort();},allowance);})]);}finally{clearTimeout(timer);}}
 const allowedUpdate=job=>!closed&&!['cancelled','succeeded','failed'].includes(job.status);
 const resultFailureMessage=error=>/^GENERATED_VIDEO_[A-Z_]{1,40}$/.test(error?.code||'')&&typeof error.message==='string'?error.message.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,500):unknownMessage;
 function confirmationOwner(job,observation,parameters){
  const owner=ownerData(observation.owner??job.owner),previous=job.owner;
  if(job.request.platform!=='doubao'||job.request.generationMode!=='chat'||typeof driver.followup!=='function'||!job.submittedAt||parameters.taskId!==job.id||parameters.account.id!==job.accountId||typeof observation.confirmationMessageId!=='string'||!/^\d{8,20}$/.test(observation.confirmationMessageId))throw fault('VIDEO_SCOPE','原任务的参数确认来源无法核对。');
  if(owner.key!==previous.key||owner.accountId!==job.accountId||owner.taskId!==job.id||owner.platform!=='doubao'||typeof owner.documentToken!=='string'||!owner.documentToken||!Number.isFinite(owner.documentEpoch)||!['accountId','taskId','platform','documentToken','documentEpoch'].every(key=>owner[key]===previous[key]))throw fault('VIDEO_SCOPE','参数确认不属于原账号网页任务。');
  if(typeof owner.conversationId!=='string'||!/^\d{1,200}$/.test(owner.conversationId)||typeof owner.userMessageId!=='string'||!/^\d{8,20}$/.test(owner.userMessageId)||previous.conversationId&&previous.conversationId!==owner.conversationId||previous.userMessageId&&previous.userMessageId!==owner.userMessageId||observation.conversationId&&observation.conversationId!==owner.conversationId)throw fault('VIDEO_SCOPE','参数确认缺少原会话和用户消息归属。');
  let url;try{url=new URL(owner.conversationUrl);}catch{throw fault('VIDEO_SCOPE','参数确认的原会话地址无效。');}
  if(url.protocol!=='https:'||!['www.doubao.com','doubao.com'].includes(url.hostname)||url.username||url.password||url.port||url.pathname!=='/chat/'+owner.conversationId||parameters.webContents.getURL()!==owner.conversationUrl)throw fault('VIDEO_SCOPE','参数确认已离开原会话。');
  return owner;
 }
 async function observe(id,parameters){const current=get(id),observation=await invoke('read',{...parameters,owner:current.owner});if(!observation||observation.ownerKey!==current.owner?.key||observation.state==='scope-changed')throw fault('VIDEO_SCOPE','原网页任务归属已变化，停止跟踪并保留记录。');if(observation.state==='confirmation-required')confirmationOwner(current,observation,parameters);if(observation.owner){const next=ownerData(observation.owner);if(next.key!==current.owner.key)throw fault('VIDEO_SCOPE','网页返回其他任务结果。');await change(id,job=>{if(!allowedUpdate(job))return false;
   // A renderer read can add receipt evidence, but can never erase or replace
   // this journal's dispatch intent, even after a timeout or process restart.
   const intent=job.owner.followupIntent;
   job.owner=ownerData({...next,...(Object.hasOwn(job.owner,'followupIntent')?{followupIntent:intent&&typeof intent==='object'&&!Array.isArray(intent)?{...next.followupIntent,...intent}:intent}:{})});
  });}if(observation.conversationId)await change(id,job=>{if(!allowedUpdate(job))return false;job.owner.conversationId=text(observation.conversationId,200,true);});
  if(observation.state==='confirmation-required'){
   let followupOwner;await change(id,job=>{
    if(parameters.signal.aborted||!allowedUpdate(job))return false;
    if(Object.hasOwn(job.owner,'followupIntent')){job.status='unknown';job.stage='confirmation-unconfirmed';job.message=unknownMessage;return;}
    job.owner=ownerData({...job.owner,followupIntent:{messageId:observation.confirmationMessageId,startedAt:now()}});
    job.status='running';job.stage='confirm-parameters';job.message='';followupOwner=job.owner;
   });
   if(!followupOwner||parameters.signal.aborted||!allowedUpdate(get(id)))return true;
   try{
    const receipt=await invoke('followup',{...parameters,owner:followupOwner});
    if(receipt?.clicked!==true)throw fault('VIDEO_RESULT','参数确认发送回执尚未确认。');
    await change(id,job=>{
     if(parameters.signal.aborted||!allowedUpdate(job))return false;
     const intent=job.owner.followupIntent;if(intent?.messageId!==followupOwner.followupIntent.messageId||intent?.startedAt!==followupOwner.followupIntent.startedAt)throw fault('VIDEO_SCOPE','参数确认意图已变化。');
     job.owner=ownerData({...job.owner,followupIntent:{...intent,clickedAt:now()}});job.status='running';job.stage='generation';job.message='';
    });
    return false;
   }catch{
    await change(id,job=>{if(parameters.signal.aborted||!allowedUpdate(job))return false;job.status='unknown';job.stage='confirmation-unconfirmed';job.message=unknownMessage;});return true;
   }
  }
  if(observation.state==='succeeded'){let url;try{url=new URL(observation.videoUrl);}catch{throw fault('VIDEO_RESULT','网页未给出有效视频结果地址。');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>8192)throw fault('VIDEO_RESULT','视频结果地址无效。');if(parameters.signal.aborted||!allowedUpdate(get(id)))return;const source=sourceData(await saveResult({url:url.href,type:'video',account:parameters.account,generationMode:current.request.generationMode,taskId:id,...coords(current),signal:parameters.signal}));if(parameters.signal.aborted)return;await change(id,job=>{if(!allowedUpdate(job))return false;job.results=[{type:'video',source}];job.status='succeeded';job.stage='complete';job.message='';});return true;}
  if(observation.state==='failed'||observation.state==='blocked'){if(observation.state==='failed')await recordFailureCooldown(id,observation,parameters.signal);await change(id,job=>{if(!allowedUpdate(job))return false;job.status=observation.state==='failed'?'failed':'unknown';job.stage=observation.state==='failed'?'remote-failed':'blocked';job.message=observation.state==='failed'?'原网页任务显示失败；不会自动重新生成。':(typeof observation.reason==='string'&&observation.reason.trim()?observation.reason.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,200):'网页需要人工处理登录、验证、地区或使用权限；已停止自动操作。');});return true;}
  if(!['waiting','running'].includes(observation.state))throw fault('VIDEO_RESULT','网页任务状态无法确认。');await change(id,job=>{if(!allowedUpdate(job))return false;if(observation.state==='running'){job.status='running';job.stage='generation';job.message='';}});return false;
 }
 async function execute(id,controller){
  let lease,parameters;const attempted=new Set();
  try{
   if(closed||controller.signal.aborted||get(id)?.status!=='queued')return;
   for(;;){
    const job=get(id);if(closed||controller.signal.aborted||job.status!=='queued')return;
    const selection=availableAccounts(job.request,{ignoreJobId:id,excluded:[...attempted],activeAccountId:job.managerActiveAccountId??'',rotationIndex:job.selectionRotationIndex??0}),account=selection.accounts.find(item=>item.id===job.accountId&&!attempted.has(item.id))??selection.accounts[0];
    if(!account)throw fault('VIDEO_ACCOUNT_BUSY','所有匹配账号暂不可用，尚未开始网页操作。');
    if(account.id!==job.accountId)await change(id,current=>{if(current.status!=='queued'||current.owner||current.preparationIntent||current.submittedAt)throw fault('VIDEO_SCOPE','任务已经开始网页准备，不能切换账号。');current.accountId=account.id;});
    let entered=false;
    try{
     await withAccountGuard(account,async()=>{
      entered=true;if(closed||controller.signal.aborted)return;
      const currentAccount=accountFor(get(id));if(currentAccount.automationEnabled===false)throw fault('VIDEO_ACCOUNT','账号已禁止自动调用。');const cooldown=taskAccountCooldown(currentAccount,job.request,policy.cooldowns);if(cooldown)throw fault('VIDEO_ACCOUNT_COOLDOWN','账号正在冷却（'+cooldown.reason+'），尚未开始网页操作。');
      await change(id,current=>{if(current.status!=='queued')return false;current.status='preparing';current.stage='prepare';});if(get(id)?.status!=='preparing'||closed||controller.signal.aborted)return;
      lease=await viewFor(currentAccount);
      parameters={...lease,account:currentAccount,request:job.request,taskId:id,signal:controller.signal,markPreparation:async(stage,confirmed=false)=>{if(!preparationStages.has(stage)||controller.signal.aborted||closed)throw abortError();await change(id,current=>{if(current.status!=='preparing'||controller.signal.aborted||closed)throw abortError();if(confirmed){if(current.preparationIntent?.stage!==stage)throw fault('VIDEO_PREPARATION','网页准备回执不属于当前动作。');current.preparationIntent.confirmedAt=now();}else{if(uncertainPreparation(current))throw fault('VIDEO_PREPARATION','原网页准备动作尚未确认，拒绝重试。');current.preparationIntent={stage,startedAt:now()};}current.stage='prepare-'+stage;});}};
      const references=[];for(let index=0;index<job.request.references.length;index++){if(typeof resolveReference!=='function')throw fault('VIDEO_REFERENCE','未配置已批准参考图解析器。');references.push(referenceData(await resolveReference(job.request.references[index],{account:currentAccount,taskId:id,signal:controller.signal}),index));}parameters.approvedReferences=references;
      const owner=ownerData(await invoke('prepare',parameters));parameters.owner=owner;await change(id,current=>{if(current.status!=='preparing'||controller.signal.aborted)return false;current.owner=owner;});if(controller.signal.aborted||closed)return;
      const checked=await invoke('preflight',parameters);if(checked?.ready!==true)throw fault('VIDEO_PARAMETERS','网页参数或提示词无法确认，尚未发送。');if(checked.owner){parameters.owner=ownerData(checked.owner);if(parameters.owner.key!==owner.key)throw fault('VIDEO_SCOPE','网页作用域在发送前发生变化。');}if(controller.signal.aborted||closed)return;
      const marked=await change(id,current=>{if(current.status!=='preparing'||controller.signal.aborted||closed)return false;current.owner=parameters.owner;current.submittedAt=now();current.status='running';current.stage='dispatch';});if(!marked.alreadySubmitted||controller.signal.aborted||closed)return;
      await invoke('submit',parameters);const expires=Date.now()+timeoutMs;while(!closed&&!controller.signal.aborted){if(await observe(id,parameters))return;if(Date.now()>=expires)throw fault('VIDEO_TIMEOUT','网页生成等待超时，保留原任务查询。');await delay(pollIntervalMs,controller.signal);}
     });
     return;
    }catch(error){
     // A rejected lifecycle lock has never called our callback: no account view,
     // DOM program, creation intent or send has started. Only this boundary may
     // choose another account, and only for an automatically selected request.
     const current=get(id),busy=error?.status===409&&(!error.code||['ACCOUNT_BUSY','VIDEO_ACCOUNT_BUSY','ACCOUNT_OPERATION_BUSY'].includes(error.code))&&!entered&&!job.request.accountId&&current.status==='queued'&&!current.owner&&!current.preparationIntent&&!current.submittedAt;
     if(!busy||closed||controller.signal.aborted)throw error;attempted.add(account.id);
    }
   }
  }catch(error){
   if(!closed&&!controller.signal.aborted){await recordFailureCooldown(id,error,controller.signal).catch(()=>{});await change(id,job=>{if(['cancelled','succeeded','failed'].includes(job.status))return false;job.status=job.submittedAt||uncertainPreparation(job)?'unknown':'failed';job.stage=job.submittedAt||uncertainPreparation(job)?'unconfirmed':'blocked';job.message=job.submittedAt?resultFailureMessage(error):uncertainPreparation(job)?preparationMessage:error?.code==='VIDEO_ACCOUNT_BUSY'?'所有匹配账号暂被占用，尚未开始网页操作。':error?.code==='VIDEO_ACCOUNT_COOLDOWN'?error.message:preparationFailureMessage(error);}).catch(()=>{});}
  }finally{try{if(parameters&&typeof driver.release==='function')await driver.release({...parameters,owner:get(id)?.owner});}catch{}try{await lease?.release?.();}catch{}}
 }
 function launch(job){const controller=new AbortController();active.set(job.id,{controller});const prior=accountTails.get(job.accountId)??Promise.resolve();const promise=prior.catch(()=>{}).then(()=>execute(job.id,controller));accountTails.set(job.accountId,promise);scheduled.set(job.id,promise);void promise.finally(()=>{active.delete(job.id);scheduled.delete(job.id);if(accountTails.get(job.accountId)===promise)accountTails.delete(job.accountId);}).catch(()=>{});}
 async function context(input={}){const source=getAccounts();if(!Array.isArray(source))throw fault('VIDEO_ACCOUNT','账号列表不可用。');const request={platform:input?.platform,generationMode:input?.generationMode??'chat'},accounts=source.filter(account=>['doubao','dola'].includes(account.platform)&&(!request.platform||account.platform===request.platform)&&account.automationEnabled!==false&&!taskAccountCooldown(account,{...request,platform:request.platform??account.platform},policy.cooldowns)).map(account=>({id:account.id,name:account.name,platform:account.platform,group:account.group??''}));return{accounts,ready:!closed&&accounts.length>0,...(unsyncedCooldownAccounts.size||cooldownSyncPersistenceWarning?{warning:unsyncedCooldownAccounts.size?cooldownMarkerWarning:cooldownSyncPersistenceWarning}:{}),capabilities:await driver.context?.()??{},message:closed?'视频运行时已关闭。':accounts.length?'网页驱动能力以已确认的页面协议为准；尚未进行真实平台生成验收。':'没有已启用且不在冷却中的视频账号。'};}
 async function submit(input){const request=normalize(input),scope=digest(coords(request)),payloadHash=digest(request);return serially(async()=>{
  if(closed)throw fault('VIDEO_CLOSED','视频运行时已关闭。');const existing=jobs.find(job=>job.scope===scope);if(existing){if(existing.payloadHash!==payloadHash)throw fault('VIDEO_CONFLICT','相同请求标识的内容已改变，拒绝重复生成。');return publicJob(existing);}if(jobs.length>=limits.jobs)throw fault('VIDEO_LIMIT','视频任务记录已达500条，请先保留结果再整理。');
  const supported=await driver.supports(request);if(supported!==true&&supported?.supported!==true)throw fault('VIDEO_UNSUPPORTED','当前网页驱动尚未确认该平台或模式的正常操作协议。');
  const pool=accountPoolKey(request),rotationIndex=policy.rotationIndexes[pool]??0,managerActiveAccountId=String(getActiveAccountId()??''),selection=availableAccounts(request,{activeAccountId:managerActiveAccountId,rotationIndex}),account=selection.accounts[0];if(!account)throw fault('VIDEO_ACCOUNT','没有匹配、已启用且不在冷却中的账号。');
  const job={id:randomUUID(),...coords(request),scope,payloadHash,request,accountId:account.id,selectionSource:selection.selectionSource,managerActiveAccountId,selectionRotationIndex:rotationIndex,status:'queued',stage:'queued',createdAt:now(),updatedAt:now(),results:[]},nextPolicy=structuredClone(policy);if(!request.accountId)nextPolicy.rotationIndexes[pool]=rotationIndex<Number.MAX_SAFE_INTEGER?rotationIndex+1:0;
  await atomic([...jobs,job],nextPolicy);jobs=[...jobs,job];policy=nextPolicy;setImmediate(()=>{if(!closed)launch(job);});return publicJob(job);
 });}
 async function status(input){const job=lookup(input);if(!closed&&!active.has(job.id)&&job.submittedAt&&job.owner&&['unknown','running'].includes(job.status)){if(!querying.has(job.id)){const controller=new AbortController();const promise=(async()=>{let lease;try{const account=accountFor(job);await withAccountGuard(account,async()=>{if(closed||controller.signal.aborted)return;lease=await viewFor(account);await observe(job.id,{...lease,account,request:job.request,taskId:job.id,owner:job.owner,signal:controller.signal,approvedReferences:[]});});}catch(error){if(!closed&&!controller.signal.aborted)await change(job.id,j=>{if(!allowedUpdate(j))return false;j.status='unknown';j.message=resultFailureMessage(error);j.stage='query-unconfirmed';});}finally{await lease?.release?.();}})();querying.set(job.id,{promise,controller});void promise.finally(()=>querying.delete(job.id)).catch(()=>{});}await querying.get(job.id)?.promise;}return publicJob(get(job.id));}
 async function cancel(input){if(closed)throw fault('VIDEO_CLOSED','视频运行时已关闭。');const job=lookup(input);if(job.status==='succeeded'||job.status==='failed')return{cancelled:false,alreadySubmitted:Boolean(job.submittedAt),remoteCancelled:false};active.get(job.id)?.controller.abort();querying.get(job.id)?.controller.abort();const updated=await change(job.id,j=>{if(j.status==='succeeded'||j.status==='failed')return false;j.status='cancelled';j.stage='cancelled';j.message=j.submittedAt?'已停止本地跟踪，远端生成可能仍在进行。':'已在发送前取消。';});return{cancelled:updated.status==='cancelled',alreadySubmitted:updated.alreadySubmitted,remoteCancelled:false};}
 function validateAccountChanges(ids){if(!Array.isArray(ids))throw fault('VIDEO_ACCOUNT','账号选择无效。',400);const blocked=jobs.filter(j=>ids.includes(j.accountId)&&(['queued','preparing','running'].includes(j.status)||j.status==='unknown'&&(j.submittedAt||uncertainPreparation(j))));if(blocked.length)throw fault('VIDEO_ACCOUNT_BUSY','账号有正在生成或结果未确认的视频任务，请先核对或停止本地跟踪。');return true;}
 function close(){if(closing)return closing;closed=true;for(const item of active.values())item.controller.abort();for(const item of querying.values())item.controller.abort();closing=(async()=>{await Promise.allSettled([...scheduled.values(),...[...querying.values()].map(v=>v.promise)]);await serially(async()=>{const next=structuredClone(jobs);let changed=false;for(const job of next)if(['queued','preparing','running'].includes(job.status)){job.status='unknown';job.stage='interrupted';job.message=job.submittedAt?unknownMessage:uncertainPreparation(job)?preparationMessage:unknownMessage;job.updatedAt=now();changed=true;}if(changed){await atomic(next);jobs=next;}});})();return closing;}
 return{context,submit,status,peek:input=>publicJob(lookup(input)),cancel,reconcileAccountCooldowns,validateAccountChanges,close};
}

// This small DOM program is our own implementation of only the statically observed public attributes.
// Never load the original canvasPage, bridge bytecode, license or anti-verification routines.
async function canvasDom(action,input){
 const visible=e=>{if(!e||!e.isConnected)return false;const s=getComputedStyle(e),r=e.getBoundingClientRect();return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0'&&!e.closest('[hidden],[aria-hidden="true"]');};
 const all=(scope,selector)=>[...scope.querySelectorAll(selector)].filter(visible),one=items=>{if(items.length!==1)throw Error('VIDEO_DOM_UNCONFIRMED');return items[0];},words=e=>(e.innerText??e.textContent??'').trim();
 const blocked=()=>{if(/\/(?:login|signin|security\/region-restricted)(?:[/?#]|$)/i.test(location.pathname))return true;if(all(document,'iframe[src*="captcha"],iframe[src*="verifycenter"],[class*="captcha"],[class*="login-btn-header"]').length)return true;for(const node of all(document,'[role="dialog"],[role="alert"],[role="status"]'))if(/验证码|验证身份|验证中心|地区.*(?:限制|不可用)|订阅|升级|付费|支付|购买|captcha|verify you are|region.*restrict|subscription|upgrade|payment|ログイン/i.test(words(node)))return true;return all(document,'iframe').some(frame=>{try{return new URL(frame.src,location.href).pathname==='/member/subscription';}catch{return false;}});};
 if(blocked())return{blocked:true};if(Date.now()>input.deadline)throw Error('VIDEO_DOM_EXPIRED');
 const panel=one(all(document,'[data-testid="canvas_panel_container"][data-visible="true"]'));
 const resourceFor=(node,id)=>{const r=node.querySelector('[data-canvas-open-resource-id]');if(!r||r.getAttribute('data-canvas-open-resource-id')!=='video:'+id)throw Error('VIDEO_DOM_UNCONFIRMED');return r;};
 let owner=input.owner;
 if(action==='owner'){const node=one(all(panel,'.react-flow__node[data-id]')),nativeNodeId=node.getAttribute('data-id'),resource=resourceFor(node,nativeNodeId),editorRoot=one(all(panel,'[data-input-engine-input-id]').filter(e=>e.getAttribute('data-input-engine-input-id').endsWith(':'+nativeNodeId))),match=/^canvas-generator:([^:]+):(.+)$/.exec(editorRoot.getAttribute('data-input-engine-input-id'));if(!match||resource.getAttribute('data-canvas-generation-state')!=='pending'||editorRoot.dataset.owbVideoTask||all(editorRoot,'[data-kind="image"],[data-kind="video"]').length)throw Error('VIDEO_DOM_DRAFT');const edit=one(all(editorRoot,'textarea,[contenteditable="true"]'));if((edit.value??edit.innerText).trim())throw Error('VIDEO_DOM_DRAFT');return{href:location.href,nativeCanvasId:match[1],nativeNodeId,version:resource.getAttribute('data-canvas-generation-version'),key:JSON.stringify([location.href,match[1],nativeNodeId])};}
 if(!owner||location.href!==owner.href)return{scopeChanged:true};const node=one(all(panel,'.react-flow__node[data-id]').filter(n=>n.getAttribute('data-id')===owner.nativeNodeId)),resource=resourceFor(node,owner.nativeNodeId),roots=all(panel,'[data-input-engine-input-id]').filter(e=>e.getAttribute('data-input-engine-input-id')==='canvas-generator:'+owner.nativeCanvasId+':'+owner.nativeNodeId);const root=one(roots),version=resource.getAttribute('data-canvas-generation-version');
 if(action==='read'){
  if(owner.resultVersion&&version!==owner.resultVersion)return{scopeChanged:true};
  const state=resource.getAttribute('data-canvas-generation-state'),video=resource.querySelector('video'),url=video?.currentSrc||video?.getAttribute('src')||'';
  // A failed native node may retain pending. Match only its visible status and
  // exact retry control inside this owned resource; this action never clicks it.
  const nodeFailed=all(resource,'[data-canvas-dbd-theme][role="status"][aria-label="视频生成失败"]').some(status=>all(status,'button,[role="button"]').some(button=>words(button)==='重新生成'));
  return{ownerKey:owner.key,state,url,version,nodeFailed,mediaReady:Boolean(video&&video.readyState>=1&&Number.isFinite(video.duration)&&video.duration>0)};
 }
 if(resource.getAttribute('data-canvas-generation-state')!=='pending'||version!==owner.version||root.dataset.owbVideoTask&&root.dataset.owbVideoTask!==input.taskId)throw Error('VIDEO_DOM_DRAFT');
 const model=()=>one(all(root,'[data-input-engine-actionbar-control-key="video-model"]'));
 const params=()=>one(all(root,'[data-input-engine-actionbar-render-entry-key="creation-video-generation-params-panel"]'));
 const linkedMenu=control=>one(all(document,'[role="menu"],[role="listbox"]').filter(menu=>control.getAttribute('aria-controls')?menu.id===control.getAttribute('aria-controls'):control.id&&(menu.getAttribute('aria-labelledby')??'').split(/\s+/).includes(control.id)));
 const activate=element=>{if(element.disabled||element.getAttribute('aria-disabled')==='true'||element.getAttribute('data-disabled')==='true'||!visible(element))throw Error('VIDEO_DOM_DISABLED');const r=element.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);if(hit!==element&&!element.contains(hit))throw Error('VIDEO_DOM_COVERED');element.click();};
 if(action==='model'){const control=model();if(words(control).endsWith(input.label)&&control.getAttribute('aria-expanded')!=='true')return true;if(control.getAttribute('aria-expanded')!=='true'){activate(control);return false;}const menu=linkedMenu(control),option=one(all(menu,'[role="menuitem"],[role="option"]').filter(e=>words(e).split('\n')[0]===input.label));if(/升级|订阅|购买|upgrade|subscribe/i.test(words(option)))throw Error('VIDEO_DOM_PAID');activate(option);return false;}
 if(action==='open-params'){const control=params();if(control.getAttribute('aria-expanded')!=='true')activate(control);return true;}
 if(action==='close-params'){const control=params();if(control.getAttribute('aria-expanded')==='true')activate(control);return true;}
 if(action==='ratio'||action==='resolution'){const menu=linkedMenu(params()),value=action==='ratio'?input.request.ratio:input.request.resolution;activate(one(all(menu,'button,[role="button"]').filter(e=>words(e).toLowerCase()===value)));return true;}
 if(action==='duration'){const menu=linkedMenu(params()),slider=one(all(menu,'[role="slider"]')),section=slider.closest('section');if(!section)throw Error('VIDEO_DOM_DURATION');const labels=[...words(section).matchAll(/(?:^|\n)\s*(\d+)\s*(?:s|秒|sec(?:onds?)?)\s*(?=\n|$)/gi)].map(m=>Number(m[1]));if(!labels.length)throw Error('VIDEO_DOM_DURATION');slider.focus();return{seconds:labels[0]};}
 const editor=()=>one(all(root,'textarea,[contenteditable="true"]')),prompt=()=>String(editor().value??editor().innerText).replace(/\r\n?/g,'\n').trim();
 if(action==='upload'){const inputs=[...root.querySelectorAll('input[type="file"]')];if(inputs.length!==1||all(root,'[data-kind="image"]').length)throw Error('VIDEO_DOM_UPLOAD');const transfer=new DataTransfer();for(const ref of input.references){const bytes=Uint8Array.from(atob(ref.dataUrl.split(',')[1]),c=>c.charCodeAt(0));transfer.items.add(new File([bytes],ref.name,{type:ref.mime}));}inputs[0].files=transfer.files;inputs[0].dispatchEvent(new Event('change',{bubbles:true}));return true;}
 const attachments=()=>all(root,'[data-kind="image"]').map(element=>{const image=element.matches('img')?element:element.querySelector('img'),src=image?.currentSrc||image?.src||'';let remote=false;try{const u=new URL(src);remote=u.protocol==='https:'||input.testOrigins.includes(u.origin);}catch{}return{ready:Boolean(image?.complete&&image.naturalWidth>0&&remote&&!element.querySelector('[role="progressbar"],[aria-busy="true"]')&&!/上传中|上传失败/.test(words(element))),id:element.getAttribute('data-attachment-id')||src};});
 if(action==='attachments')return attachments();
 if(action==='fill'){if(prompt())throw Error('VIDEO_DOM_DRAFT');const edit=editor();edit.focus();if(edit.tagName==='TEXTAREA'){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(edit,input.request.prompt);edit.dispatchEvent(new Event('input',{bubbles:true}));}else if(!document.execCommand('insertText',false,input.request.prompt))throw Error('VIDEO_DOM_PROMPT');return prompt()===input.request.prompt;}
 if(action==='inspect'||action==='submit'){const summary=words(params()),refs=attachments(),button=one(all(root,'[data-testid="chat_input_send_button"]'));if(prompt()!==input.request.prompt||!words(model()).endsWith(input.label)||!summary.includes(input.request.ratio)||!new RegExp('(?:^|[·\\s])'+input.request.duration+'\\s*(?:s|秒)(?:$|[·\\s])').test(summary)||input.request.resolution&&!summary.toLowerCase().includes(input.request.resolution)||refs.length!==input.referenceCount||refs.some(ref=>!ref.ready)||owner.attachmentIds&&JSON.stringify(owner.attachmentIds)!==JSON.stringify(refs.map(r=>r.id))||button.disabled||button.getAttribute('aria-disabled')==='true')throw Error('VIDEO_DOM_PARAMETERS');if(action==='inspect')return{ready:true,attachmentIds:refs.map(r=>r.id)};if(root.dataset.owbVideoTask)throw Error('VIDEO_DOM_ALREADY_SUBMITTED');root.dataset.owbVideoTask=input.taskId;activate(button);return true;}
 throw Error('VIDEO_DOM_ACTION');
}

// Independently implemented normal UI preparation. The private in-page record is
// an invalidation guard, never evidence that the platform accepted an action.
function canvasPreparationDom(action,input){
 const visible=element=>{if(!element?.isConnected)return false;const rect=element.getBoundingClientRect(),style=getComputedStyle(element);return rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)>0&&!element.closest('[hidden],[aria-hidden="true"]');};
 const all=(scope,selector)=>[...scope.querySelectorAll(selector)].filter(visible),unique=items=>{if(items.length!==1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');return items[0];},words=element=>String(element?.innerText??element?.textContent??'').trim();
 const panels=()=>all(document,'[data-testid="canvas_panel_container"][data-visible="true"]');
 const blocked=()=>all(document,'iframe[src*="captcha"],iframe[src*="verifycenter"],[class*="captcha"],[class*="login-btn-header"]').length||all(document,'[role="dialog"],[role="alert"],[role="status"]').some(node=>/验证码|验证身份|地区.*(?:限制|不可用)|订阅|升级|付费|支付|购买|captcha|region.*restrict|subscription|upgrade|payment/i.test(words(node)));
 const property='__owbCanvasPreparation',old=window[property];
 if(action==='release'){if(old?.taskId===input.taskId){old.guard.abort();delete window[property];}return true;}
 if(Date.now()>input.deadline)throw Error('VIDEO_PREPARATION_EXPIRED');if(blocked())return{blocked:true};
 const editorFor=root=>unique(all(root,'textarea,[contenteditable="true"]'));
 const queryFor=editor=>{if(editor.tagName==='TEXTAREA')return editor.value.replace(/\r\n?/g,'\n').trim();const copy=editor.cloneNode(true);copy.querySelectorAll('.input-engine-search-inline-hint.ProseMirror-widget[contenteditable="false"][aria-hidden="true"]').forEach(node=>node.remove());return String(copy.textContent??'').trim();};
 const protectedMedia=root=>Boolean(root.querySelector('[data-kind="image"],[data-kind="video"],[data-kind="audio"],[data-canvas-reference-chip],.node-canvasReferenceChip'));
 const currentPrimary=()=>unique(all(document,'[data-input-engine-input-id="primary"]'));
 const primaryEmpty=()=>{const root=currentPrimary(),editor=editorFor(root);if(queryFor(editor)||protectedMedia(root))throw Error('VIDEO_PREPARATION_USER_DRAFT');return{root,editor};};
 const usable=element=>{if(!visible(element)||element.disabled||element.readOnly||element.getAttribute('aria-disabled')==='true'||element.getAttribute('data-disabled')==='true'||element.closest('[aria-busy="true"]'))throw Error('VIDEO_PREPARATION_DISABLED');const rect=element.getBoundingClientRect();if(rect.left<0||rect.top<0||rect.right>innerWidth||rect.bottom>innerHeight)throw Error('VIDEO_PREPARATION_OFFSCREEN');for(let node=element;node;node=node.parentElement)if(Number(getComputedStyle(node).opacity)<.99)throw Error('VIDEO_PREPARATION_NOT_PAINTED');const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);if(hit!==element&&!element.contains(hit))throw Error('VIDEO_PREPARATION_COVERED');};
 const activate=(element,menu=false)=>{usable(element);if(menu)element.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,button:0,buttons:1,pointerId:1,pointerType:'mouse',isPrimary:true}));else element.click();};
 const linkedMenus=trigger=>all(document,'[role="menu"],[role="listbox"]').filter(menu=>menu.getAttribute('data-state')!=='closed'&&(trigger.getAttribute('aria-controls')?menu.id===trigger.getAttribute('aria-controls'):trigger.id&&(menu.getAttribute('aria-labelledby')??'').split(/\s+/).includes(trigger.id)));
 if(action==='entry'){
  if(old)throw Error('VIDEO_PREPARATION_IN_PROGRESS');
  const found=panels();if(found.length>1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');
  if(found.length&&all(found[0],'.react-flow__node').length)return{route:'pending'};
  const primaries=all(document,'[data-input-engine-input-id="primary"]');
  if(primaries.length)primaryEmpty();else if(all(document,'[data-input-engine-input-id] textarea,[data-input-engine-input-id] [contenteditable="true"]').length)throw Error('VIDEO_PREPARATION_USER_DRAFT');
  if(all(document,'[role="dialog"],[aria-modal="true"]').length)throw Error('VIDEO_PREPARATION_MODAL');
  if(!found.length)usable(unique(all(document,'[data-testid="create_office_task_button"] [role="button"],button[data-testid="create_office_task_button"]')));
  const guard=new AbortController(),context={taskId:input.taskId,key:input.preparationKey,guard,href:location.href,timeOrigin:performance.timeOrigin,stage:found.length?'canvas-ready':'entry',root:null,panel:found[0]??null,expectedQuery:'',writing:false,invalid:false};
  for(const event of ['pointerdown','keydown','beforeinput','input'])document.addEventListener(event,event=>{if(event.isTrusted&&!context.writing)context.invalid=true;},{capture:true,signal:guard.signal});
  Object.defineProperty(window,property,{value:context,configurable:true});return{route:found.length?'empty-canvas':'new-work'};
 }
 const context=window[property];if(!context||context.taskId!==input.taskId||context.key!==input.preparationKey||context.invalid||context.timeOrigin!==performance.timeOrigin)throw Error('VIDEO_PREPARATION_SCOPE');
 const scopedPrimary=()=>{const root=currentPrimary();if(context.root&&root!==context.root)throw Error('VIDEO_PREPARATION_SCOPE');const editor=editorFor(root),query=queryFor(editor);if(protectedMedia(root)||query!==context.expectedQuery)throw Error('VIDEO_PREPARATION_USER_DRAFT');return{root,editor,query};};
 const workMode=()=>{const{root}=scopedPrimary(),button=unique(all(root,'[data-testid="chat_input_action_mode"]')),trigger=button.closest('[data-slot="dropdown-menu-trigger"]');if(!trigger||!root.contains(trigger))throw Error('VIDEO_PREPARATION_MODE');return{button,trigger,cloud:words(button)==='云电脑',menus:linkedMenus(trigger)};};
 const skillOptions=()=>{
  const{root,editor}=scopedPrimary(),isKey=value=>{try{const key=JSON.parse(value);return Array.isArray(key)&&key.length===2&&key[0]==='client-custom'&&key[1]==='create-canvas';}catch{return false;}};
  const keys=node=>['data-suggestion-key','data-skill-panel-item-id'].map(name=>node.getAttribute(name)).filter(Boolean);
  const legacy=all(document,'[data-testid="chat_input_suggestion_create-canvas"]').filter(node=>!node.closest('[data-input-engine-input-id]')||root.contains(node));
  const native=all(root,'button[data-suggestion-action="item"],button[data-skill-panel-action="item"]').filter(node=>keys(node).length&&keys(node).every(isKey)&&/^创建画布(?:\s|$)/.test(words(node)));
  const pickers=all(root,'[data-input-engine-suggestion-panel][data-state="active"]').filter(node=>node.closest('[data-input-engine-input-id]')===root),picker=pickers.length===1?pickers[0]:null,controls=editor.getAttribute('aria-controls');
  const popover=picker&&(!controls||controls.split(/\s+/).includes(picker.id))?all(picker,'[data-popover-option-index]').filter(node=>{const group=node.closest('[data-suggestion-group-key],[data-skill-panel-group-id]');return node.closest('[data-input-engine-suggestion-panel]')===picker&&group&&picker.contains(group)&&/^\d+$/.test(node.getAttribute('data-popover-option-index'))&&(keys(node).length?keys(node).every(isKey):words(node).replace(/\s+/g,'')==='创建画布在无限画布中自由创建图片与视频');}):[];
  let options=[...new Set([...legacy,...native,...popover])];if(options.length>1&&editor.getAttribute('aria-activedescendant')&&options.every(node=>picker?.contains(node))){const active=options.filter(node=>node.id===editor.getAttribute('aria-activedescendant'));if(active.length===1)options=active;}
  if(options.length>1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');
  return{root,editor,options,catalog:all(root,'[data-suggestion-group],[data-skill-panel-group-id],button[data-suggestion-action],[data-input-engine-suggestion-panel][data-state="active"] [data-suggestion-group-key]').length>0,inline:editor.hasAttribute('data-input-engine-search-inline-hint')||Boolean(editor.querySelector('.input-engine-search-inline-hint.ProseMirror-widget[contenteditable="false"][aria-hidden="true"]'))};
 };
 const emptyCanvas=()=>{const found=panels();if(found.length!==1)return null;const panel=found[0];if(context.panel&&context.panel!==panel)throw Error('VIDEO_PREPARATION_SCOPE');if(panel.querySelector('.react-flow__node'))throw Error('VIDEO_PREPARATION_EXISTING_NODES');context.panel=panel;return panel;};
 if(action==='new-work'){if(context.stage!=='entry'||panels().length)throw Error('VIDEO_PREPARATION_REPLAY');if(all(document,'[data-input-engine-input-id="primary"]').length)primaryEmpty();const button=unique(all(document,'[data-testid="create_office_task_button"] [role="button"],button[data-testid="create_office_task_button"]'));context.stage='new-work-dispatched';activate(button);return true;}
 if(action==='work-ready'){if(context.stage!=='new-work-dispatched')throw Error('VIDEO_PREPARATION_REPLAY');if(panels().length||all(document,'[data-testid="message-list"] [data-testid="receive_message"]').length)return false;let primary;try{primary=primaryEmpty();}catch{return false;}context.root=primary.root;context.href=location.href;context.stage='work-ready';return true;}
 if(action==='cloud-ready')return workMode().cloud;
 if(action==='open-mode'){const mode=workMode();if(mode.cloud)return true;if(context.stage!=='work-ready'||mode.menus.length||mode.trigger.getAttribute('aria-expanded')==='true')throw Error('VIDEO_PREPARATION_MODE');context.stage='mode-opened';activate(mode.trigger,true);return true;}
 if(action==='cloud-option'){const mode=workMode();if(mode.cloud)return true;const menu=unique(mode.menus),options=all(menu,'[role="menuitem"],[role="option"]').filter(node=>/工作任务[\s·]*云电脑/.test(words(node)));return options.length===1;}
 if(action==='select-cloud'){const mode=workMode();if(mode.cloud)return true;if(context.stage!=='mode-opened')throw Error('VIDEO_PREPARATION_REPLAY');const menu=unique(mode.menus),option=unique(all(menu,'[role="menuitem"],[role="option"]').filter(node=>/工作任务[\s·]*云电脑/.test(words(node))));context.stage='cloud-selected';activate(option);return true;}
 if(action==='skill-state'){const state=skillOptions();return{ready:state.options.length===1,catalog:state.catalog,query:queryFor(state.editor)};}
 if(action==='open-skills'){if(!workMode().cloud||!['work-ready','cloud-selected'].includes(context.stage))throw Error('VIDEO_PREPARATION_SCOPE');const state=skillOptions();context.stage='skills-opened';if(state.options.length||state.catalog)return true;const button=unique(all(state.root,'[data-testid="general-agent-skill-button"]'));activate(button);return true;}
 if(action==='search'){if(context.stage!=='skills-opened'||!workMode().cloud)throw Error('VIDEO_PREPARATION_REPLAY');const state=skillOptions();if(state.options.length)return true;if(!state.catalog||queryFor(state.editor)||all(document,'[data-testid="message-list"] [data-testid="receive_message"]').length)throw Error('VIDEO_PREPARATION_SEARCH');const value=state.inline?'创建画布':'/创建画布';usable(state.editor);context.stage='search-written';context.expectedQuery=value;context.writing=true;try{state.editor.focus();if(state.editor.tagName==='TEXTAREA'){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(state.editor,value);state.editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));}else if(!document.execCommand('insertText',false,value))throw Error('VIDEO_PREPARATION_SEARCH');}finally{context.writing=false;}if(queryFor(state.editor)!==value)throw Error('VIDEO_PREPARATION_SEARCH');return true;}
 if(action==='create-canvas'){if(!['skills-opened','search-written'].includes(context.stage)||!workMode().cloud)throw Error('VIDEO_PREPARATION_REPLAY');const option=unique(skillOptions().options);usable(option);context.stage='create-dispatched';context.baselineCards=new Set(all(document,'[data-testid="receive_message"] button'));if(option.tagName==='BUTTON')option.click();else option.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0}));return true;}
 if(action==='creation-state'){if(!['create-dispatched','card-opened','canvas-ready'].includes(context.stage))throw Error('VIDEO_PREPARATION_SCOPE');const panel=emptyCanvas();if(panel){context.stage='canvas-ready';return{panel:true,card:false};}const cards=all(document,'[data-testid="receive_message"] button').filter(node=>!context.baselineCards?.has(node)&&/^新画布\s*创建时间/.test(words(node)));if(cards.length>1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');return{panel:false,card:cards.length===1};}
 if(action==='open-card'){if(context.stage!=='create-dispatched'||panels().length)throw Error('VIDEO_PREPARATION_REPLAY');const card=unique(all(document,'[data-testid="receive_message"] button').filter(node=>!context.baselineCards?.has(node)&&/^新画布\s*创建时间/.test(words(node))));context.stage='card-opened';activate(card);return true;}
 if(action==='fullscreen'){const panel=emptyCanvas();if(!panel||context.stage!=='canvas-ready')throw Error('VIDEO_PREPARATION_SCOPE');const buttons=all(panel,'button[aria-label="全屏查看"]');if(buttons.length>1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');if(buttons.length)activate(buttons[0]);return true;}
 if(action==='video-ready'){const panel=emptyCanvas();if(!panel)return false;const buttons=all(panel,'[data-canvas-bottom-toolbar] button[aria-label="视频生成"]');if(buttons.length>1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');return buttons.length===1;}
 if(action==='new-video'){const panel=emptyCanvas();if(!panel||context.stage!=='canvas-ready')throw Error('VIDEO_PREPARATION_REPLAY');const button=unique(all(panel,'[data-canvas-bottom-toolbar] button[aria-label="视频生成"]'));context.stage='video-dispatched';activate(button);return true;}
 if(action==='node-ready'){if(context.stage!=='video-dispatched')throw Error('VIDEO_PREPARATION_SCOPE');const found=panels();if(found.length!==1||found[0]!==context.panel)throw Error('VIDEO_PREPARATION_SCOPE');const nodes=all(found[0],'.react-flow__node[data-id]');if(nodes.length>1)throw Error('VIDEO_PREPARATION_AMBIGUOUS');if(!nodes.length)return false;const id=nodes[0].getAttribute('data-id'),resource=nodes[0].querySelector('[data-canvas-open-resource-id]'),roots=all(found[0],'[data-input-engine-input-id]').filter(root=>new RegExp('^canvas-generator:[^:]+:'+id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$').test(root.getAttribute('data-input-engine-input-id')));if(!resource||resource.getAttribute('data-canvas-open-resource-id')!=='video:'+id||resource.getAttribute('data-canvas-generation-state')!=='pending'||roots.length!==1)return false;const root=roots[0];return all(root,'textarea,[contenteditable="true"]').length===1&&all(root,'[data-input-engine-actionbar-control-key="video-model"]').length===1&&all(root,'[data-input-engine-actionbar-render-entry-key="creation-video-generation-params-panel"]').length===1&&all(root,'[data-testid="chat_input_send_button"]').length===1;}
 throw Error('VIDEO_PREPARATION_ACTION');
}

/** Normal, source-observed creation steps plus conservative reuse of one empty pending node. */
export function createDoubaoCanvasDriver({testOrigins=[]}={}){
 const origins=localOrigins(testOrigins);
 async function call(action,p,extra={}){if(p.signal.aborted)throw abortError();const input={owner:p.owner,request:p.request,taskId:p.taskId,deadline:p.deadline,label:modelLabels[p.request.model],referenceCount:p.request.references.length,testOrigins:origins,...extra};let value;try{value=await p.webContents.executeJavaScript('('+canvasDom.toString()+')('+JSON.stringify(action)+','+JSON.stringify(input)+')',true);}catch{throw Object.assign(fault('VIDEO_DOM_UNCONFIRMED','网页控件未确认，已停止操作。'),{action});}if(value?.blocked)throw fault('VIDEO_BLOCKED','网页要求人工处理，已停止自动操作。');if(value?.scopeChanged)throw fault('VIDEO_SCOPE','网页任务归属已变化。');return value;}
 const wait=async(fn,p)=>{for(let index=0;index<30;index++){const result=await fn();if(result)return result;if(Date.now()>p.deadline||p.signal.aborted)throw fault('VIDEO_PARAMETERS','网页控件未确认。');await delay(50,p.signal);}throw fault('VIDEO_PARAMETERS','网页控件未确认。');};
 async function preparationCall(action,p){if(p.signal.aborted&&action!=='release')throw abortError();const input={taskId:p.taskId,preparationKey:p.preparationKey,deadline:p.deadline};let value;try{value=await p.webContents.executeJavaScript('('+canvasPreparationDom.toString()+')('+JSON.stringify(action)+','+JSON.stringify(input)+')',true);}catch{throw Object.assign(fault('VIDEO_PREPARATION','网页新建入口、草稿或操作回执未确认，已停止。'),{action});}if(value?.blocked)throw fault('VIDEO_BLOCKED','网页要求人工处理，已停止自动操作。');return value;}
 async function waitPreparation(fn,p){while(Date.now()<=p.deadline&&!p.signal.aborted){const value=await fn();if(value)return value;await delay(75,p.signal);}throw fault('VIDEO_PREPARATION','网页准备动作未确认，已停止等待。');}
 async function prepareNode(parameters){
  const p={...parameters,preparationKey:randomUUID()},entry=await preparationCall('entry',p);if(entry.route==='pending')return call('owner',p);
  const mark=async(stage,confirmed=false)=>{if(p.signal.aborted)throw abortError();if(typeof p.markPreparation!=='function')throw fault('VIDEO_PREPARATION','新建画布需要持久操作记录。');await p.markPreparation(stage,confirmed);if(p.signal.aborted||Date.now()>p.deadline)throw abortError();};
  try{
   if(entry.route==='new-work'){
    await mark('new-work');await preparationCall('new-work',p);await waitPreparation(()=>preparationCall('work-ready',p),p);await mark('new-work',true);
    if(!await preparationCall('cloud-ready',p)){await preparationCall('open-mode',p);await waitPreparation(()=>preparationCall('cloud-option',p),p);await preparationCall('select-cloud',p);await waitPreparation(()=>preparationCall('cloud-ready',p),p);}
    await preparationCall('open-skills',p);let state=await waitPreparation(async()=>{const value=await preparationCall('skill-state',p);return value.ready||value.catalog?value:false;},p);if(!state.ready){await preparationCall('search',p);await waitPreparation(async()=>(await preparationCall('skill-state',p)).ready,p);}
    await mark('create-canvas');await preparationCall('create-canvas',p);let cardOpened=false;await waitPreparation(async()=>{state=await preparationCall('creation-state',p);if(state.panel)return true;if(state.card&&!cardOpened){cardOpened=true;await preparationCall('open-card',p);}return false;},p);await mark('create-canvas',true);
   }
   await preparationCall('fullscreen',p);await waitPreparation(()=>preparationCall('video-ready',p),p);await mark('new-video');await preparationCall('new-video',p);await waitPreparation(()=>preparationCall('node-ready',p),p);const owner=await call('owner',p);await mark('new-video',true);return owner;
  }finally{try{await preparationCall('release',p);}catch{/* No UI retry or cleanup click is allowed. */}}
 }
 return{
  supports:request=>({supported:request.platform==='doubao'&&request.generationMode==='canvas',reason:'Observed normal work/cloud/create-canvas/video-node UI flow; ambiguous state stops without replay.'}),
  context:()=>({doubao:{models:Object.keys(modelLabels),durations:[5,10,15,30],ratios:['16:9','9:16'],resolutions:{'seedance2.5':['720p','1080p']},generationModes:['canvas'],requiresOpenPendingNode:false,normalCreation:true,liveVerified:false},dola:{generationModes:[],liveVerified:false}}),
  async prepare(p){const owner=ownerData(await prepareNode(p)),bound={...p,owner};await wait(()=>call('model',bound),bound);await call('open-params',bound);await call('ratio',bound);await call('open-params',bound);if(p.request.resolution){await call('resolution',bound);await call('open-params',bound);}let current=await call('duration',bound);if(current.seconds!==p.request.duration){p.webContents.sendInputEvent({type:'keyDown',keyCode:'Home'});p.webContents.sendInputEvent({type:'keyUp',keyCode:'Home'});const seen=new Set();for(let step=0;step<61;step++){current=await call('duration',bound);if(current.seconds===p.request.duration)break;if(seen.has(current.seconds)||current.seconds>p.request.duration)throw fault('VIDEO_PARAMETERS','所选时长无法从网页确认。');seen.add(current.seconds);p.webContents.sendInputEvent({type:'keyDown',keyCode:'Right'});p.webContents.sendInputEvent({type:'keyUp',keyCode:'Right'});await delay(20,p.signal);}if(current.seconds!==p.request.duration)throw fault('VIDEO_PARAMETERS','所选时长无法从网页确认。');}await call('close-params',bound);if(p.approvedReferences.length){await call('upload',bound,{references:p.approvedReferences});await wait(async()=>{const refs=await call('attachments',bound);return refs.length===p.approvedReferences.length&&refs.every(r=>r.ready);},bound);}if(!await call('fill',bound))throw fault('VIDEO_PARAMETERS','提示词写入后未读回确认。');const checked=await call('inspect',bound);return{...owner,attachmentIds:checked.attachmentIds};},
  async preflight(p){const result=await call('inspect',p);return{ready:result.ready===true};},
  async submit(p){return call('submit',p);},
  async read(p){try{const result=await call('read',p),state=String(result.state??'').toLowerCase();if(['generating','running','processing','loading','queued','submitted'].includes(state))return{ownerKey:p.owner.key,state:'running',owner:{...p.owner,resultVersion:result.version}};if(['success','succeeded','completed','done'].includes(state)&&/^https?:\/\//.test(result.url??''))return{ownerKey:p.owner.key,state:'succeeded',videoUrl:result.url,owner:{...p.owner,resultVersion:result.version}};if(['failed','failure','error','rejected'].includes(state)||state==='pending'&&result.nodeFailed===true)return{ownerKey:p.owner.key,state:'failed'};return{ownerKey:p.owner.key,state:'waiting'};}catch(error){if(error.code==='VIDEO_BLOCKED')return{ownerKey:p.owner.key,state:'blocked'};if(error.code==='VIDEO_SCOPE')return{ownerKey:p.owner.key,state:'scope-changed'};throw error;}},
 };
}
