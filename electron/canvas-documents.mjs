import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, writeFile, rename, unlink } from 'node:fs/promises';

const LIMIT=32*1024*1024;
const fail=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
const canceled=()=>({canceled:true});
function safeName(value){
  let name=typeof value==='string'?value:'';
  name=Array.from(name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'_').trim()).slice(0,120).join('').replace(/[. ]+$/g,'');
  if(!name||/^\.*$/.test(name))name='画布';
  if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))name='画布-'+name;
  return name+'.json';
}
function localPath(value){
  if(typeof value!=='string'||!value||value.includes('\0')||!path.isAbsolute(value)||/^(?:\\\\|\/\/)/.test(value))throw fail('CANVAS_DOCUMENT_PATH','请选择本机 JSON 文件路径。');
  const filename=path.resolve(value);
  if(path.extname(filename).toLowerCase()!=='.json')throw fail('CANVAS_DOCUMENT_EXTENSION','请使用 .json 扩展名保存画布。');
  return filename;
}
async function existing(filename){try{return await lstat(filename);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

/** Main-process only. The HTTP layer supplies the already validated wrapper. */
export function createCanvasDocuments({dialog,getWindow=()=>undefined}={}){
  if(typeof dialog?.showSaveDialog!=='function'||typeof getWindow!=='function')throw fail('CANVAS_DOCUMENT_SETUP','原生画布导出对话框不可用。');
  let closed=false,closing;const stop=new AbortController(),operations=new Set();
  function ask(options){
    return new Promise((resolve,reject)=>{
      const abort=()=>resolve(null);stop.signal.addEventListener('abort',abort,{once:true});
      Promise.resolve().then(()=>{if(closed)return null;const owner=getWindow();return owner&&!owner.isDestroyed?.()?dialog.showSaveDialog(owner,options):dialog.showSaveDialog(options);}).then(resolve,reject).finally(()=>stop.signal.removeEventListener('abort',abort));
    });
  }
  async function exportFile(input){
    const value=input?.value;
    if(!value||value.format!=='manager-canvas'||!value.canvas||typeof value.canvas!=='object'||Array.isArray(value.canvas))throw fail('CANVAS_DOCUMENT_INPUT','请提供已验证的画布文件包装。');
    let serialized;try{serialized=JSON.stringify(value,null,2)+'\n';}catch{throw fail('CANVAS_DOCUMENT_INPUT','画布内容无法序列化。');}
    const bytes=Buffer.from(serialized,'utf8');if(bytes.length>LIMIT)throw fail('CANVAS_DOCUMENT_LIMIT','画布文件超过 32 MiB 限制。',413);
    const choice=await ask({title:'导出当前画布',defaultPath:safeName(input.name),filters:[{name:'画布文件',extensions:['json']}]});
    if(closed||!choice||choice.canceled||!choice.filePath)return canceled();
    const selected=localPath(choice.filePath);let temporary;
    try{
      const parent=await realpath(path.dirname(selected));
      if(!path.isAbsolute(parent)||/^(?:\\\\|\/\/)/.test(parent))throw fail('CANVAS_DOCUMENT_PATH','请选择本机 JSON 文件路径。');
      const target=path.join(parent,path.basename(selected)),before=await existing(target);
      if(before&&(!before.isFile()||before.isSymbolicLink()))throw fail('CANVAS_DOCUMENT_PATH','导出目标必须是普通文件。');
      if(closed)return canceled();
      temporary=path.join(parent,'.owb-canvas-'+randomUUID()+'.tmp');
      await writeFile(temporary,bytes,{flag:'wx',mode:0o600});
      if(closed)return canceled();
      const current=await existing(target);
      if(Boolean(before)!==Boolean(current)||before&&(!current.isFile()||current.isSymbolicLink()||!sameFile(before,current)))throw fail('CANVAS_DOCUMENT_CHANGED','导出目标已变化，请重新选择位置。');
      if(closed)return canceled();
      // Once this atomic commit begins, close waits for it to finish.
      await rename(temporary,target);temporary=null;return{saved:true};
    }catch(error){if(error.code?.startsWith('CANVAS_DOCUMENT_'))throw error;throw fail('CANVAS_DOCUMENT_WRITE','画布未能导出，原目标已保留。',500);}
    finally{if(temporary)await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw fail('CANVAS_DOCUMENT_CLEANUP','画布导出临时文件尚未清理完成。',500);});}
  }
  function exportCanvas(input){
    if(closed)return Promise.resolve(canceled());
    const operation=Promise.resolve().then(()=>closed?canceled():exportFile(input));operations.add(operation);void operation.finally(()=>operations.delete(operation)).catch(()=>{});return operation;
  }
  function close(){
    if(closing)return closing;closed=true;stop.abort();
    closing=Promise.allSettled([...operations]).then(results=>{const failures=results.filter(result=>result.status==='rejected'&&result.reason?.code==='CANVAS_DOCUMENT_CLEANUP');if(failures.length)throw new AggregateError(failures.map(result=>result.reason),'部分画布导出临时文件尚未清理完成。');});return closing;
  }
  return{exportCanvas,close};
}
