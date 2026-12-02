/** Keep asynchronous persistence ahead of the native close event. */
export function guardWindowClose(window,{prepare,timeoutMs=15000,onBlocked=()=>{}}={}){
 if(typeof prepare!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<10)throw new Error('窗口关闭保存器无效。');
 let allowedOnce=false,pending=null,closeAttempt=null,disposed=false;
 const alive=()=>!disposed&&!window.isDestroyed();
 async function check(){
  if(!alive())return true;if(pending)return pending;
  pending=(async()=>{let timer;try{return await Promise.race([Promise.resolve().then(prepare).then(value=>value===true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),timeoutMs);})]);}catch{return false;}finally{clearTimeout(timer);}})();
  try{const ok=await pending;if(!ok&&alive())try{onBlocked();}catch{}return ok;}finally{pending=null;}
 }
 const onClose=event=>{if(allowedOnce){allowedOnce=false;return;}event.preventDefault();if(closeAttempt)return;closeAttempt=check().then(ok=>{if(ok&&alive()){allowedOnce=true;try{window.close();}catch{allowedOnce=false;}}}).finally(()=>{closeAttempt=null;});};
 const dispose=()=>{if(disposed)return;disposed=true;window.removeListener('close',onClose);window.removeListener('closed',dispose);};
 window.on('close',onClose);window.once('closed',dispose);return{prepare:check,dispose};
}

export async function prepareBoardWindow(window){
 if(!window||window.isDestroyed())return true;
 return await window.webContents.executeJavaScript('typeof window.owbBoardPrepareClose === "function" ? window.owbBoardPrepareClose() : true')===true;
}
