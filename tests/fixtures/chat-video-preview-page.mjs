import {chatFollowupPage} from './chat-followup-page.mjs';

export function chatVideoPreviewPage({origin,scenario='ready'}={}){
 return chatFollowupPage({origin})+`<script>
 const previewCase=${JSON.stringify(scenario)};
 window.syntheticPreview={enters:0,clicks:0,getters:0};
 const cardData=id=>({messageId:id,vid:'synthetic-owned-vid',isSuccess:true,isLoading:false,isError:false,videoType:'mp4',videoModel:JSON.stringify({model:'seedance2.0fast'})});
 window.makePreviewCard=(id=ids.video)=>{
  const message=addSyntheticMessage('assistant',id,'本机合成视频封面'),container=document.createElement('div'),card=document.createElement('div');container.className='preview-props';card.className='block-video-fixture';card.textContent='仅用于本机的合成封面';card.style.cssText='width:320px;height:180px;background:#ccd;display:grid;place-items:center';container.append(card);message.append(container);let data=cardData(id);
  if(previewCase==='foreign-message')data.messageId=ids.other;
  if(previewCase==='loading')data.isLoading=true;
  if(previewCase==='error')data.isError=true;
  if(previewCase==='not-success')data.isSuccess=false;
  let props={children:{props:{video:data}}};
  if(previewCase==='multiple-vids')props={children:[{props:{video:data}},{props:{video:{...data,vid:'synthetic-other-vid'}}}]};
  if(previewCase==='getter-children'){props={};Object.defineProperty(props,'children',{get(){syntheticPreview.getters++;return{props:{video:data}};}});}
  if(previewCase==='getter-video'){props={children:{props:{}}};Object.defineProperty(props.children.props,'video',{get(){syntheticPreview.getters++;return data;}});}
  if(previewCase==='getter-vid')Object.defineProperty(data,'vid',{get(){syntheticPreview.getters++;return'synthetic-getter-vid';}});
  if(previewCase==='getter-status')Object.defineProperty(data,'isLoading',{get(){syntheticPreview.getters++;return false;}});
  if(previewCase==='status-object')data.isError={toJSON(){syntheticPreview.getters++;return false;}};
  if(previewCase==='depth'){for(let i=0;i<8;i++)props={children:{props}};}
  if(previewCase==='budget')props={children:Array.from({length:1200},(_,i)=>({props:i?{}:{video:data}}))};
  if(previewCase==='getter-props')Object.defineProperty(container,'__reactProps$preview',{get(){syntheticPreview.getters++;return props;}});
  else if(previewCase!=='missing-props'&&previewCase!=='ancestor-boundary')container.__reactProps$preview=props;
  if(previewCase==='ancestor-boundary')message.parentElement.__reactProps$outside={children:{props:{video:data}}};
  if(previewCase==='multiple-cards'){const other=card.cloneNode(true);other.className='block-video-second';container.append(other);}
  card.addEventListener('click',()=>syntheticPreview.clicks++);
  card.addEventListener('pointerenter',()=>{syntheticPreview.enters++;if(previewCase==='timeout'||previewCase==='portal-only')return;const video=document.createElement('video');video.src=(previewCase==='http-inline'?origin:'https://preview-fixture.invalid')+'/result.mp4';video.style.cssText='width:240px;height:130px';card.replaceChildren(video);});
  window.previewMetadata=container;window.previewCard=card;return message;
 };
 window.addPreviewPortal=()=>{const video=document.createElement('video');video.src='https://preview-fixture.invalid/portal-decoy.mp4';video.style.cssText='position:fixed;right:0;top:0;width:80px;height:45px';document.body.append(video);};
 if(previewCase==='baseline')window.makePreviewCard();
 window.publishPreview=key=>{window.__owbChatVideoScopes[key].submitted=true;document.querySelector('textarea').value='';history.pushState({},'', '/chat/'+ids.conversation+'?fixture=preview');addSyntheticMessage('user',ids.user,(previewCase==='wrong-user'?'foreign ': '')+'生成视频：'+prompt+'，16:9，15s，720p');if(previewCase==='baseline'){const previous=document.querySelector('[data-message-id="'+ids.video+'"]');document.querySelector('#messages').append(previous.parentElement);}else window.makePreviewCard();if(previewCase==='offscreen')window.previewCard.parentElement.style.marginTop='1200px';window.addPreviewPortal();};
 </script>`;
}
