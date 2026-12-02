// Original implementation of statically observed account selection/cooldown
// contracts. No original bridge or opaque main-process code is loaded.
const DAILY_LABELS=Object.freeze({QUOTA_EXHAUSTED:'额度用尽',NON_GENERATION_RESPONSE:'无用账号 可删除'});
const SHORT_REASONS=new Set(['PAGE_ERROR','FRESH_CONVERSATION_NOT_EMPTY','BACKGROUND_INPUT_TIMEOUT','AUTH_REQUIRED']);
export const ACCOUNT_COOLDOWN_REASONS=Object.freeze(Object.keys(DAILY_LABELS));
export const accountPoolKey=request=>String(request.platform??request.target_platform??'')+':'+String(request.generationMode??request.generation_mode??'chat');
export function nextAccountMidnight(now=Date.now()){const date=new Date(now);if(!Number.isFinite(date.getTime()))throw Error('账号冷却时间无效。');date.setHours(24,0,0,0);return date.getTime();}
export function dailyAccountMarker(accountId,{until,reason}){return Object.hasOwn(DAILY_LABELS,reason)?{accountId,until:Math.trunc(until),reason,label:DAILY_LABELS[reason]}:null;}
export function normalizeTaskCooldown(record){
 if(!record||typeof record!=='object'||typeof record.accountId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(record.accountId)||!['account','doubao-canvas'].includes(record.scope)||!Number.isSafeInteger(record.until)||record.until<=0||!(record.scope==='doubao-canvas'?record.reason==='CANVAS_QUOTA_EXHAUSTED':Object.hasOwn(DAILY_LABELS,record.reason)||SHORT_REASONS.has(record.reason)))throw Error('任务账号冷却记录无效。');
 return{accountId:record.accountId,scope:record.scope,until:record.until,reason:record.reason};
}
export function taskAccountCooldown(account,request={},cooldowns=[],now=Date.now()){
 const regular=[];const marker=account?.cooldownMarker;
 if(marker&&(!marker.accountId||marker.accountId===account.id)&&Object.hasOwn(DAILY_LABELS,marker.reason)&&Number.isFinite(Number(marker.until))&&Number(marker.until)>now)regular.push({accountId:account.id,scope:'account',until:Math.trunc(Number(marker.until)),reason:marker.reason});
 for(const entry of cooldowns)if(entry.accountId===account.id&&entry.scope==='account'&&entry.until>now)regular.push(entry);
 regular.sort((a,b)=>Number(Object.hasOwn(DAILY_LABELS,b.reason))-Number(Object.hasOwn(DAILY_LABELS,a.reason))||b.until-a.until);const current=regular[0]??null;
 const canvas=(request.platform??request.target_platform)==='doubao'&&(request.generationMode??request.generation_mode)==='canvas';
 if(!canvas||current&&current.reason!=='PAGE_ERROR')return current;
 return cooldowns.find(entry=>entry.accountId===account.id&&entry.scope==='doubao-canvas'&&entry.reason==='CANVAS_QUOTA_EXHAUSTED'&&entry.until>now)??null;
}
export function orderTaskAccounts({accounts=[],requestedAccountId='',activeAccountId='',rotationIndex=0}={}){
 const source=Array.isArray(accounts)?[...accounts]:[],requested=String(requestedAccountId??'').trim(),active=String(activeAccountId??'').trim(),preferred=requested||active;
 const match=preferred?source.find(account=>String(account?.id??'')===preferred):null;
 if(requested&&!match)return{accounts:[],preferredAccountId:requested,selectionSource:'explicit-missing',missingRequestedAccount:true};
 if(match){const ordered=[match];if(!requested)for(const account of source)if(account!==match)ordered.push(account);return{accounts:ordered,preferredAccountId:String(match.id),selectionSource:requested?'explicit':'manager-active',missingRequestedAccount:false};}
 const numeric=Number(rotationIndex),start=source.length&&Number.isFinite(numeric)?Math.floor(Math.abs(numeric))%source.length:0,ordered=[];
 for(let index=0;index<source.length;index++)ordered.push(source[(index+start)%source.length]);
 return{accounts:ordered,preferredAccountId:'',selectionSource:'round-robin',missingRequestedAccount:false};
}
/** Only explicit typed failure evidence is accepted. This does not authorize a
 * retry, rotation of an existing task, or inference from arbitrary page text. */
export function failureTaskCooldown(accountId,request,evidence={},now=Date.now()){
 const reason=evidence.failureCode??evidence.code;if(typeof reason!=='string')return null;let until,scope='account';
 if(Object.hasOwn(DAILY_LABELS,reason))until=nextAccountMidnight(now);
 else if(reason==='AUTH_REQUIRED')until=now+900000;
 else if(SHORT_REASONS.has(reason)&&evidence.safeToRotate===true)until=now+300000;
 else if(reason==='CANVAS_QUOTA_EXHAUSTED'&&request.platform==='doubao'&&request.generationMode==='canvas'&&Number.isSafeInteger(evidence.cooldownUntil)&&evidence.cooldownUntil>now){scope='doubao-canvas';until=evidence.cooldownUntil;}
 else return null;
 return normalizeTaskCooldown({accountId,scope,until,reason});
}
