import path from 'node:path';
import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import {originalStorageCodec} from './session-data.mjs';

const WARNING='This file contains authentication cookies and browser identity seeds. Keep it private.';
const clone=value=>structuredClone(value);
const id=value=>{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(value))throw new Error('账号标识无效。');return value;};
function fingerprint(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||typeof value.seed!=='string'||!/^[a-f0-9]{64}$/i.test(value.seed)||typeof value.createdAt!=='string'||!Number.isFinite(Date.parse(value.createdAt)))throw new Error('浏览器指纹种子格式无效。');
  return{version:1,seed:value.seed,createdAt:value.createdAt};
}

/** Native-only transfer: authentication data never passes through an HTTP response. */
export async function createAccountBackups({dataDir,dialog,getWindow,exportSession,now=()=>new Date().toISOString()}={}){
  const directory=path.resolve(dataDir),identityFile=path.join(directory,'account-identities.json');
  let identities={},chain=Promise.resolve(),busy=false;
  try{const raw=JSON.parse(await readFile(identityFile,'utf8'));if(raw.version!==1||!raw.identities||typeof raw.identities!=='object'||Array.isArray(raw.identities))throw new Error();for(const[key,value]of Object.entries(raw.identities))identities[id(key)]=fingerprint(value);}catch(error){if(error.code!=='ENOENT')throw new Error('浏览器指纹记录无法读取，原文件已保留。');}
  async function writeIdentities(change){
    const task=chain.then(async()=>{const next=clone(identities);change(next);await mkdir(directory,{recursive:true});const temp=identityFile+'.'+randomUUID()+'.tmp';try{await writeFile(temp,JSON.stringify({version:1,identities:next},null,2),{flag:'wx',mode:0o600});await rename(temp,identityFile);identities=next;}finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}});chain=task.catch(()=>{});return task;
  }
  async function importIdentities(values){
    const checked=Object.fromEntries(Object.entries(values).map(([key,value])=>[id(key),fingerprint(value)]));
    await writeIdentities(next=>{Object.assign(next,checked);});
  }
  async function removeIdentities(ids){const keys=ids.map(id);await writeIdentities(next=>{for(const key of keys)delete next[key];});}
  async function ensureIdentity(accountId){
    id(accountId);await chain;if(identities[accountId])return clone(identities[accountId]);let result;
    await writeIdentities(next=>{result=next[accountId]??{version:1,seed:randomBytes(32).toString('hex'),createdAt:now()};Object.defineProperty(next,accountId,{value:result,writable:true,configurable:true,enumerable:true});});return clone(result);
  }
  async function build(accounts){
    if(!Array.isArray(accounts)||!accounts.length||accounts.length>2000)throw new Error('没有可备份的账号。');
    const sessions={},fingerprints={};const records=[];
    for(const account of accounts){
      id(account.id);const snapshot=await exportSession(account);
      // Native cookies have already been read from the account's owned partition.
      // Keep their Electron metadata, including third-party cookies in that partition.
      sessions[account.id]={cookies:clone(snapshot.cookies),localStorage:originalStorageCodec.encode(snapshot.localStorage,account)};
      const record={id:account.id,platform:account.platform,name:account.name,url:account.url,group:account.group||'',remark:account.notes??account.remark??'',createdAt:account.createdAt};
      if(Object.hasOwn(account,'automationEnabled'))record.automationEnabled=account.automationEnabled;
      records.push(record);fingerprints[account.id]=await ensureIdentity(account.id);
    }
    return{format:'doubao-manager-backup',version:3,exportedAt:now(),warning:WARNING,accounts:records,sessions,fingerprints};
  }
  async function exportBackup(accounts){
    if(busy)throw new Error('账号资料操作正在进行，请稍后再试。');busy=true;
    try{
      if(!accounts.length)throw new Error('没有可备份的账号。');
      const {response}=await dialog.showMessageBox(getWindow(),{type:'warning',title:'导出完整账号备份',message:'备份文件将包含账号登录 Cookie',detail:'任何获得该文件的人都可能使用其中的登录状态。请只保存在可信设备中，不要上传网盘或发送给他人。',buttons:['取消','继续导出'],defaultId:0,cancelId:0});
      if(response!==1)return{canceled:true};
      const result=await dialog.showSaveDialog(getWindow(),{title:'导出完整账号备份',defaultPath:`doubao-manager-backup-${now().replace(/[:.]/g,'-')}.json`,filters:[{name:'JSON 文件',extensions:['json']}],properties:['showOverwriteConfirmation']});
      if(result.canceled||!result.filePath)return{canceled:true};
      const payload=await build(accounts),filename=path.resolve(result.filePath),temp=filename+'.'+randomUUID()+'.tmp';
      try{await writeFile(temp,JSON.stringify(payload,null,2),{flag:'wx',mode:0o600});await rename(temp,filename);}finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
      return{ok:true,exported:accounts.length,filePath:filename};
    }finally{busy=false;}
  }
  async function chooseImportFiles({signal}={}){
    if(signal?.aborted)return{canceled:true};
    const choice=await dialog.showOpenDialog(getWindow(),{title:'导入账号',filters:[{name:'账号备份、Cookie 或表格',extensions:['json','csv','txt']}],properties:['openFile','multiSelections']});
    if(choice.canceled)return{canceled:true};
    if(!choice.filePaths?.length||choice.filePaths.length>100)throw new Error('每次请选择 1–100 个账号文件。');
    const files=[];let total=0;
    let needsPlatform=false;
    for(const filename of choice.filePaths){const bytes=await readFile(filename);total+=bytes.length;if(bytes.length>16*1024*1024||total>32*1024*1024)throw new Error('账号文件超出大小限制。');let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new Error('账号文件不是有效的 UTF-8 文本。');}files.push({name:path.basename(filename),text});
      if(path.extname(filename).toLowerCase()==='.txt')needsPlatform=true;
      else if(path.extname(filename).toLowerCase()==='.json')try{const raw=JSON.parse(text.replace(/^\uFEFF/,''));if(!raw.format&&(Array.isArray(raw)&&raw.some(item=>item&&Object.hasOwn(item,'name')&&Object.hasOwn(item,'value'))||!Array.isArray(raw)&&Array.isArray(raw.cookies)&&!raw.platform&&!raw.id))needsPlatform=true;}catch{}
    }
    if(signal?.aborted)return{canceled:true};
    if(needsPlatform){const picked=await dialog.showMessageBox(getWindow(),{type:'question',title:'Cookie 所属平台',message:'请选择这批 Cookie 对应的平台',buttons:['豆包','Dola','取消'],defaultId:0,cancelId:2});if(picked.response===2||signal?.aborted)return{canceled:true};return{files,platform:picked.response===0?'doubao':'dola'};}
    return{files};
  }
  return{build,exportBackup,chooseImportFiles,importIdentities,removeIdentities,ensureIdentity,identity:accountId=>clone(identities[id(accountId)]??null),async close(){await chain;}};
}
