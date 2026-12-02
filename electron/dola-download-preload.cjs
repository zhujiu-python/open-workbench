'use strict';

// Read only the selected, already-rendered message. No fetch, React mutation or private API.
function resolveDolaCardMedia({messageId='',fallbackUrl=''}={}){
 const normalize=value=>{try{let text=String(value||'').trim();if(!text||text.length>16384)return'';if(!/^https?:\/\//i.test(text)&&/^[a-zA-Z0-9+/=_-]+$/.test(text)){try{const decoded=atob(text.replace(/-/g,'+').replace(/_/g,'/'));if(/^https?:\/\//i.test(decoded))text=decoded;}catch{}}text=text.replace(/^http:\/\//i,'https://');const u=new URL(text,location.href);return u.protocol==='https:'&&!u.username&&!u.password&&u.href.length<=8192?u.href:'';}catch{return'';}};
 const direct=value=>{const u=normalize(value);return u&&!/\.(?:png|jpe?g|gif|webp|avif|svg)(?:[?#]|$)/i.test(u)&&(/\.(?:mp4|webm|mov|m4v)(?:[?#]|$)|mime_type=video|video\/|\/video|unwatermarked/i.test(u));};
 const messages=[...document.querySelectorAll('[data-message-id]')].filter(e=>/你的视频生成好了|视频(?:已经|已)生成(?:完成|好了)|视频生成完成/.test(e.textContent||''));
 const selected=messageId?messages.find(e=>e.getAttribute('data-message-id')===messageId):messages.at(-1),found=new Map(),seen=new WeakSet();let nodes=0;
 function collect(value,context){if(!direct(value))return;const url=normalize(value),score=(/unwatermarked/i.test(url)?100:0)+(/main_url/i.test(context)?60:/download_url/i.test(context)?45:/backup_url/i.test(context)?30:0)+20-(/fallback_api/i.test(context)?80:0);if(!found.has(url)||found.get(url)<score)found.set(url,score);}
 function visit(value,trail='',depth=0){
  if(++nodes>10000||depth>14||value==null)return;
  if(typeof value==='string'){if(/(?:url|uri)/i.test(trail))collect(value,trail);if(value.length<=1200000&&/^[\s]*[\[{]/.test(value)){try{visit(JSON.parse(value),trail,depth+1);}catch{}}return;}
  if(typeof value!=='object'||seen.has(value))return;seen.add(value);
  const msg=Object.getOwnPropertyDescriptor(value,'message_id')?.value??Object.getOwnPropertyDescriptor(value,'messageId')?.value;if(messageId&&typeof msg==='string'&&msg!==messageId)return;
  for(const key of Object.keys(value).slice(0,180)){const item=Object.getOwnPropertyDescriptor(value,key)?.value,context=trail+'.'+key;
   if(typeof item==='string'&&/(?:url|uri)/i.test(key))collect(item,context);
   if(item&&typeof item==='object'||typeof item==='string'&&(/(?:url|uri)/i.test(trail)||/^[\s]*[\[{]/.test(item)))visit(item,context,depth+1);
  }
 }
 if(selected)for(let element=selected,ancestors=0;element&&element!==document.documentElement&&ancestors++<40;element=element.parentElement){
  for(const key of Object.getOwnPropertyNames(element).filter(key=>/^__react(?:Fiber|Props)/.test(key))){
   let fiber=Object.getOwnPropertyDescriptor(element,key)?.value;
   for(let layer=0;fiber&&layer<60;layer++,fiber=Object.getOwnPropertyDescriptor(fiber,'return')?.value){
    visit(Object.getOwnPropertyDescriptor(fiber,'memoizedProps')?.value??Object.getOwnPropertyDescriptor(fiber,'pendingProps')?.value??fiber);
    const state=Object.getOwnPropertyDescriptor(fiber,'stateNode')?.value;if(state&&typeof state==='object')for(const prop of Object.getOwnPropertyNames(state).filter(name=>/^__reactProps/.test(name)))visit(Object.getOwnPropertyDescriptor(state,prop)?.value);
   }
  }
 }
 const ordered=[...found].sort((a,b)=>b[1]-a[1]),fallback=normalize(fallbackUrl),url=ordered[0]?.[0]||fallback;
 return{url,backupUrl:ordered.find(([value])=>value!==url)?.[0]||(fallback!==url?fallback:''),confirmedNoWatermark:Boolean(url&&/unwatermarked/i.test(url)),messageId:selected?.getAttribute('data-message-id')||messageId};
}

// Independent visible DOM integration; no main-world bridge or platform private endpoint.
function installDolaDownloads({window,document,submit,onProgress,resolveMedia}){
 let parsed;try{parsed=new URL(window.location.href);}catch{return null;}
 if(parsed.protocol!=='https:'||!(parsed.hostname==='dola.com'||parsed.hostname.endsWith('.dola.com')))return null;
 const records=new Map(),hosts=new WeakMap();let stopped=false,pending=0;
 const visible=element=>{if(!element.isConnected)return false;const box=element.getBoundingClientRect(),style=window.getComputedStyle(element);return box.width>=180&&box.height>=100&&style.display!=='none'&&style.visibility!=='hidden';};
 const source=video=>{if(!video)return'';for(const value of [video.currentSrc,video.src,...[...video.querySelectorAll('source')].map(item=>item.src),video.getAttribute('data-src')])try{if(!value)continue;const url=new URL(value,window.location.href);if(url.protocol==='https:'&&!url.username&&!url.password)return url.href;}catch{}return'';};
 const apply=value=>{const record=records.get(value?.requestId);if(!record||!record.button.isConnected||record.button.dataset.requestId!==value.requestId){if(value?.done)records.delete(value.requestId);return;}record.button.textContent=value.label||'下载中…';if(value.done){record.button.disabled=true;record.button.dataset.state=value.ok?'success':'error';window.clearTimeout(record.timer);record.timer=window.setTimeout(()=>{if(record.button.isConnected&&record.button.dataset.requestId===value.requestId){record.button.disabled=false;record.button.textContent='无水印下载';delete record.button.dataset.state;delete record.button.dataset.requestId;}records.delete(value.requestId);},value.ok?1800:3000);}};
 const unsubscribe=onProgress?.(apply);
 function scan(){if(stopped)return;for(const item of document.querySelectorAll('video,[class*="block-video"]')){
  if(!visible(item))continue;let host=item.matches('[class*="block-video"]')?item:item.closest('[class*="block-video"]');
  if(!host){const box=item.getBoundingClientRect();let node=item.parentElement;for(let i=0;node&&node!==document.body&&i<6;i++,node=node.parentElement){const r=node.getBoundingClientRect();if(r.width>=box.width*.9&&r.height>=box.height*.9){host=node;if(r.width<=box.width+80&&r.height<=box.height+100&&node.querySelectorAll('video').length===1)break;}}}
  if(!host)continue;const candidates=[...host.querySelectorAll('video')].filter(visible);if(candidates.length>1)continue;
  const identity=(host.closest('[data-message-id]')?.getAttribute('data-message-id')||'')+'|'+source(candidates[0]),cached=hosts.get(host);
  if(cached?.button.isConnected){if(cached.identity!==identity){cached.identity=identity;for(const[id,record]of records)if(record.button===cached.button)records.delete(id);cached.button.disabled=false;cached.button.textContent='无水印下载';delete cached.button.dataset.state;delete cached.button.dataset.requestId;}continue;}
  const button=document.createElement('button');button.type='button';button.className='owb-dola-no-watermark-download';button.textContent='无水印下载';button.title='解析并下载 Dola 官方无水印原片';button.setAttribute('aria-label','无水印下载');host.setAttribute('data-owb-dola-download-host','');hosts.set(host,{button,identity});host.append(button);
  button.addEventListener('click',async event=>{event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();if(!event.isTrusted||button.disabled)return;const current=[...host.querySelectorAll('video')].filter(visible);if(current.length>1)return;const fallbackUrl=source(current[0]),messageId=host.closest('[data-message-id]')?.getAttribute('data-message-id')||'';if(!fallbackUrl&&!messageId){button.textContent='未找到视频';window.setTimeout(()=>{if(button.isConnected&&!button.disabled)button.textContent='无水印下载';},2400);return;}const recordHost=hosts.get(host);if(recordHost)recordHost.identity=messageId+'|'+fallbackUrl;const requestId=window.crypto.randomUUID(),filename='Dola_无水印视频_'+new Date().toISOString().replace(/\D/g,'').slice(0,14)+'.mp4';button.disabled=true;button.textContent='下载中…';button.dataset.requestId=requestId;records.set(requestId,{button});try{const media=resolveMedia?await resolveMedia({messageId,fallbackUrl}):{url:fallbackUrl,confirmedNoWatermark:false};if(!media?.url){apply({requestId,label:'未找到视频',done:true,ok:false});return;}const result=await submit({requestId,url:media.url,backupUrl:media.backupUrl||'',filename,confirmedNoWatermark:media.confirmedNoWatermark===true});apply({requestId,label:result?.ok?'下载完成':'下载失败',done:true,ok:result?.ok===true});}catch{apply({requestId,label:'下载失败',done:true,ok:false});}},true);
 }}
 function schedule(){if(stopped||pending)return;pending=window.setTimeout(()=>{pending=0;scan();},180);}
 const observer=new window.MutationObserver(schedule);const start=()=>{if(!document.body||stopped)return;scan();observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['src','data-src','data-message-id','class','style','hidden']});};
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
 const interval=window.setInterval(scan,1200);window.addEventListener('resize',schedule);document.addEventListener('loadedmetadata',schedule,true);
 return{scan,close(){stopped=true;observer.disconnect();window.clearTimeout(pending);window.clearInterval(interval);unsubscribe?.();for(const record of records.values())window.clearTimeout(record.timer);records.clear();window.removeEventListener('resize',schedule);document.removeEventListener('loadedmetadata',schedule,true);}};
}
if(typeof module!=='undefined')module.exports={installDolaDownloads,resolveDolaCardMedia};
if(typeof window!=='undefined'&&typeof process!=='undefined'&&process.isMainFrame){
 const {ipcRenderer,contextBridge}=require('electron');
 if(/^https:\/\/(?:[^/]+\.)?dola\.com(?:\/|$)/i.test(location.href))document.addEventListener('click',event=>{
  if(!event.isTrusted)return;const control=event.target?.closest?.('button,a,[role="button"]');
  if(control&&/google|microsoft|outlook|hotmail|apple|facebook|微信|wechat|qq|微软|苹果/i.test((control.textContent||'')+' '+(control.getAttribute('aria-label')||'')))ipcRenderer.sendSync('owb:dola-auth-intent');
 },true);
 installDolaDownloads({window,document,resolveMedia:request=>contextBridge.executeInMainWorld({func:resolveDolaCardMedia,args:[request]}),submit:request=>ipcRenderer.invoke('owb:dola-video-download',request),onProgress:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('owb:dola-video-download-progress',listener);return()=>ipcRenderer.removeListener('owb:dola-video-download-progress',listener);}});
}
