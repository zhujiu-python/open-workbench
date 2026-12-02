/** Read only the visible result message; the caller serializes this function into its owned page. */
export function readOwnedDoubaoVideoIdentity({messageId,videoUrl,expectedHref,expectedVideoId='',expectedFallbackApi='',allowMessageOnly=false}={}){
 try{
  const current=new URL(location.href);
  if(current.protocol!=='https:'||!['www.doubao.com','doubao.com'].includes(current.hostname)||current.port||current.username||current.password||location.href!==expectedHref)return{ok:false,reason:'scope-changed'};
  if(typeof messageId!=='string'||!messageId||messageId.length>200||typeof videoUrl!=='string'||videoUrl.length>8192)return{ok:false,reason:'invalid-owner'};
  const media=new URL(videoUrl);if(media.protocol!=='https:'||media.username||media.password)return{ok:false,reason:'invalid-owner'};
  const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0';};
  const source=e=>e.currentSrc||e.src||e.querySelector('source')?.src||'';
  const candidates=[...document.querySelectorAll('[data-message-id],[data-message_id]')].filter(e=>(e.getAttribute('data-message-id')||e.getAttribute('data-message_id'))===messageId&&visible(e)&&[...e.querySelectorAll('video')].some(v=>visible(v)&&source(v)===videoUrl));
  const leaves=candidates.filter(e=>!candidates.some(other=>other!==e&&e.contains(other)));
  if(leaves.length!==1)return{ok:false,reason:leaves.length?'ambiguous-message':'message-not-found'};
  const selected=leaves[0],players=[...selected.querySelectorAll('video')].filter(v=>visible(v)&&source(v)===videoUrl),seen=Array.from({length:8},()=>new WeakSet()),ids=new Set(),fallbacks=new Set();let visited=0,truncated=false,conflict=false,matchedMessage=false,jsonBytes=0;
  if(players.length!==1)return{ok:false,reason:'ambiguous-video'};
  const own=(value,key)=>Object.getOwnPropertyDescriptor(value,key)?.value;
  const identifier=value=>typeof value==='string'?value:Number.isSafeInteger(value)?String(value):'';
  const fields=new Set(['children','props','message','messages','data','message_snapshot','messageSnapshot','message_list','messageList','content_block','contentBlock','content','creation_block','creationBlock','creations','video','videos','variants','video_model','videoModel','video_info','videoInfo','play_info','playInfo','video_list','videoList']);
  const modelFields=new Set(['video_model','videoModel','video_info','videoInfo','play_info','playInfo']);
  function playback(value){if(typeof value!=='string'||value.length>16384)return'';try{let text=value;if(!/^https?:\/\//i.test(text)&&/^[A-Za-z0-9+/_=-]+$/.test(text))text=atob(text.replace(/-/g,'+').replace(/_/g,'/'));const parsed=new URL(text);return['https:','http:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password?parsed.href.replace(/^http:/,'https:'):'';}catch{return'';}}
  function visit(value,owned=false,inVideo=false,depth=0,dictionary=false){
   if(value==null||typeof value!=='object')return;
   if(++visited>10000||depth>16){truncated=true;return;}
   const explicit=identifier(own(value,'message_id')??own(value,'messageId'));
   if(explicit){if(explicit!==messageId){if(owned)conflict=true;return;}owned=true;matchedMessage=true;}
   else if(identifier(own(value,'id'))===messageId&&(Array.isArray(own(value,'content_block'))||own(value,'content')||own(value,'role')==='assistant')){owned=true;matchedMessage=true;}
   const visitedInScope=seen[(owned?4:0)+(inVideo?2:0)+(dictionary?1:0)];if(visitedInScope.has(value))return;visitedInScope.add(value);
   if(owned&&inVideo){for(const key of ['play_url','playUrl']){const explicit=playback(own(value,key));if(explicit&&explicit!==videoUrl)conflict=true;}const id=own(value,'vid');if(typeof id==='string'&&/^[A-Za-z0-9_-]{3,256}$/.test(id))ids.add(id);const raw=own(value,'fallback_api');if(typeof raw==='string'&&raw.length<=8192)try{const api=new URL(raw);if(api.protocol==='https:'&&!api.username&&!api.password&&!api.port&&['.snssdk.com','.douyinvod.com','.dola.com','.byteintlapi.com'].some(suffix=>api.hostname.endsWith(suffix))&&api.pathname.startsWith('/video/fplay/'))fallbacks.add(api.href);}catch{}}
   const keys=Object.keys(value);if(keys.length>180){truncated=true;return;}
   for(const key of keys){
    // React owner/fiber links and application state are not video protocol data.
    // Quality entries under video_list are dictionaries; their different
    // main_url values are renditions, never conflicting player identities.
    if(!Array.isArray(value)&&!dictionary&&!fields.has(key)&&key!=='shareInfo')continue;
    const child=own(value,key);
    if(child&&typeof child==='object')visit(child,owned,inVideo||key==='video',depth+1,key==='video_list'||key==='videoList');
    else if(key==='shareInfo'&&typeof child==='string')readJSON(child,depth+1);
    else if(owned&&inVideo&&modelFields.has(key)&&typeof child==='string')readJSON(child,depth+1,true,true);
   }
  }
  function readJSON(raw,depth=0,owned=false,inVideo=false){if(raw.length>1200000||(jsonBytes+=raw.length)>2400000){truncated=true;return;}try{let data=JSON.parse(raw);for(let pass=0;typeof data==='string'&&pass<2;pass++){if((jsonBytes+=data.length)>2400000){truncated=true;return;}data=JSON.parse(data);}visit(data,owned,inVideo,depth);}catch{}}
  function propsAt(element,owned,inVideo=false){
   const keys=Object.getOwnPropertyNames(element),propsKeys=keys.filter(key=>key.startsWith('__reactProps$')),fiberKeys=keys.filter(key=>key.startsWith('__reactFiber$'));
   if(propsKeys.length>12||!propsKeys.length&&fiberKeys.length>12){truncated=true;return;}
   for(const key of propsKeys.length?propsKeys:fiberKeys){
    const data=own(element,key),props=propsKeys.length?data:own(data||{},'memoizedProps');
    if(props&&typeof props==='object'){if(inVideo){const explicit=playback(own(props,'src'));if(explicit&&explicit!==videoUrl)conflict=true;}visit(props,owned,inVideo);}
   }
  }
  // The visible player must belong to the one exact message. Inspect only its
  // DOM ancestry inside that message, including the actual block-video card.
  // Never climb React return/alternate or scan a page/application ancestor.
  propsAt(selected,false);
  const scoped=new Set();
  for(const player of players){let level=0;for(let element=player; element&&element!==selected; element=element.parentElement){if(++level>256){truncated=true;break;}if(!selected.contains(element))break;scoped.add(element);}}
  for(const element of scoped)propsAt(element,true,element===players[0]);
  // A known message wrapper may carry the same bound message props. Stop at
  // union_message; unrelated parent props are not candidates at all.
  for(let element=selected.parentElement,level=0;element&&element!==document.documentElement&&level++<12;element=element.parentElement){
   if(element.matches?.('[data-testid="union_message"],.union_message'))break;
   if(element.matches?.('[data-testid="message-block-container"],.message-block-container')){
    const foreign=[...element.querySelectorAll('[data-message-id],[data-message_id]')].some(node=>(node.getAttribute('data-message-id')||node.getAttribute('data-message_id'))!==messageId);
    if(!foreign)propsAt(element,false);
    break;
   }
  }
  // A share snapshot is usable only if its own message ID matches the visible result.
  // This is a fallback, not a second scan of global state after card success.
  if(ids.size===0&&fallbacks.size===0&&!truncated)for(const script of [...document.querySelectorAll('script[data-fn-args],script[type="application/json"]')].slice(0,30)){
   const raw=script.getAttribute('data-fn-args')||script.textContent||'';if(!raw.trim())continue;
   readJSON(raw);
  }
  if(truncated)return{ok:false,reason:'metadata-limit'};
  if(conflict)return{ok:false,reason:'metadata-conflict'};
  if(ids.size>1||fallbacks.size>1)return{ok:false,reason:'ambiguous-video'};
  if(!ids.size&&!fallbacks.size&&!(allowMessageOnly&&/^\d{8,20}$/.test(messageId)&&matchedMessage&&!expectedVideoId&&!expectedFallbackApi))return{ok:false,reason:'video-id-not-found'};
  const videoId=[...ids][0]||'',fallbackApi=[...fallbacks][0]||'';if(expectedVideoId&&videoId!==expectedVideoId||expectedFallbackApi&&fallbackApi!==expectedFallbackApi)return{ok:false,reason:'scope-changed'};
  return{ok:true,messageId,videoId,fallbackApi,href:location.href};
 }catch{return{ok:false,reason:'metadata-unavailable'};}
}
