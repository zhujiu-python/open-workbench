// Internal leases for WebContents whose ownership has already been verified by
// the desktop manager. This never shows, attaches, focuses or navigates a view.
const failure=code=>Object.assign(new Error(code==='CLOSED'?'账号网页活动服务已关闭。':code==='RESTORE'?'账号网页的原节流设置未能恢复。':'账号网页活动状态不可用。'),{code:'ACCOUNT_ACTIVITY_'+code});
const alive=contents=>{try{return contents&&!contents.isDestroyed();}catch{return false;}};

export function createAccountActivity(){
  const entries=new WeakMap(),active=new Set();let closed=false;
  function forget(entry){
    if(entry.done)return;entry.done=true;
    if(entries.get(entry.webContents)===entry)entries.delete(entry.webContents);
    active.delete(entry);entry.webContents.removeListener('destroyed',entry.destroyed);
  }
  function restore(entry){
    if(entry.done)return false;
    if(alive(entry.webContents)){
      try{entry.webContents.setBackgroundThrottling(entry.original);}
      catch{if(alive(entry.webContents))throw failure('RESTORE');}
    }
    const restored=alive(entry.webContents);forget(entry);return restored;
  }
  function acquire(webContents){
    if(closed)throw failure('CLOSED');
    if(!alive(webContents)||typeof webContents.getBackgroundThrottling!=='function'||typeof webContents.setBackgroundThrottling!=='function'||typeof webContents.once!=='function'||typeof webContents.removeListener!=='function')throw failure('UNAVAILABLE');
    let entry=entries.get(webContents);
    if(!entry){
      let original;try{original=webContents.getBackgroundThrottling();}catch{throw failure('UNAVAILABLE');}
      if(typeof original!=='boolean')throw failure('UNAVAILABLE');
      entry={webContents,original,count:0,done:false,destroyed:null};entry.destroyed=()=>forget(entry);
      entries.set(webContents,entry);active.add(entry);webContents.once('destroyed',entry.destroyed);
      try{webContents.setBackgroundThrottling(false);}
      catch{try{restore(entry);}catch{}throw failure('UNAVAILABLE');}
      if(!alive(webContents)||entry.done){forget(entry);throw failure('UNAVAILABLE');}
    }else if(entry.count===0){
      // A failed restoration can leave a zero-reference record for close to
      // retry. Reacquisition must reassert activity, not assume the old value.
      try{webContents.setBackgroundThrottling(false);}catch{throw failure('UNAVAILABLE');}
      if(!alive(webContents)||entry.done){forget(entry);throw failure('UNAVAILABLE');}
    }
    entry.count++;let released=false;
    return{webContents,release(){
      if(released||entry.done)return{released:false,restored:false};released=true;entry.count--;
      return{released:true,restored:entry.count===0?restore(entry):false};
    }};
  }
  function close(){
    closed=true;const errors=[];
    for(const entry of [...active])try{restore(entry);}catch(error){errors.push(error);}
    if(errors.length)throw new AggregateError(errors,'部分账号网页的原节流设置未能恢复。');
  }
  return{acquire,close};
}
