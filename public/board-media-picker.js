// The canvas picker lists collected/imported resources and the download library.
// Canvas folder assets are intentionally not a source of this dialog.
export function createBoardMediaPicker({ api, getAssets, onSelect, onImportFiles }) {
  const modal=document.querySelector('#media-picker'), list=modal.querySelector('[data-media-list]'), status=modal.querySelector('[data-media-status]');
  let epoch=0, filter='', busy=false;
  const names={image:'图片',video:'视频',audio:'音频'};
  const supported=new Set(['image/png','image/jpeg','image/webp','image/gif','image/avif','image/bmp','video/mp4','video/webm','video/quicktime','video/x-m4v','audio/mpeg','audio/wav','audio/ogg','audio/mp4','audio/aac','audio/flac']);
  const sameMedia=value=>{try{const url=new URL(value,location.origin);return url.origin===location.origin&&/^\/(?:media\/|api\/library\/content\/)/.test(url.pathname)?url.href:'';}catch{return'';}};
  const close=()=>{epoch++;if(modal.open)modal.close();};
  modal.querySelector('[data-media-close]').addEventListener('click',close);
  modal.addEventListener('cancel',()=>{epoch++;});
  modal.querySelector('[data-media-import]').addEventListener('click',()=>{if(!busy)onImportFiles({type:filter});});
  async function open({type=''}={}) {
    const token=++epoch;filter=type;busy=false;list.replaceChildren();status.textContent='正在读取素材…';
    if(!modal.open)modal.showModal();
    const loaded=await Promise.allSettled([getAssets(),api('/library')]);
    if(token!==epoch||!modal.open)return;
    const items=[];
    if(loaded[0].status==='fulfilled')for(const asset of loaded[0].value||[]){
      if(['canvas-local','canvas-generation','library-import'].includes(asset.origin))continue;
      const kind=asset.type||asset.mime?.split('/')[0];
      if(names[kind]&&(!filter||filter===kind))items.push({kind,name:asset.name||asset.title||names[kind],asset,url:sameMedia(asset.url)});
    }
    if(loaded[1].status==='fulfilled')for(const file of loaded[1].value.files||[]){
      if(file.mime&&!supported.has(file.mime))continue;
      const kind=file.type||file.mime?.split('/')[0];
      if(names[kind]&&(!filter||filter===kind))items.push({kind,name:file.name,downloadId:file.id,url:'/api/library/content/'+encodeURIComponent(file.id)});
    }
    const errors=loaded.filter(value=>value.status==='rejected').map(value=>value.reason?.message||'素材暂不可读');
    status.textContent=errors.length?errors.join('；'):items.length?'':'暂无匹配素材，请导入本地素材。';
    for(const item of items){
      const button=document.createElement('button');button.type='button';button.className='media-picker-item';
      if(item.kind==='image'&&item.url){const img=document.createElement('img');img.src=item.url;img.alt='';button.append(img);}
      const title=document.createElement('span');title.textContent=item.name;button.append(title);
      const label=document.createElement('small');label.textContent=names[item.kind];button.append(label);
      button.addEventListener('click',async()=>{
        if(busy||token!==epoch)return;busy=true;status.textContent='正在导入素材…';
        try {
          let asset=item.asset;
          if(item.downloadId){const result=await api('/library/import','POST',{id:item.downloadId});asset=result.asset||result;}
          if(token!==epoch||!modal.open)return;
          await onSelect(asset,{isCurrent:()=>token===epoch&&modal.open});
          if(token===epoch)close();
        }catch(error){if(token===epoch)status.textContent=error.message;}
        finally{if(token===epoch)busy=false;}
      });
      list.append(button);
    }
  }
  return {open,close,get isOpen(){return modal.open;}};
}
