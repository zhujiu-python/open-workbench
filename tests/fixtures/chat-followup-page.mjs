export const FOLLOWUP_IDS={user:'81000000000000001',confirmation:'81000000000000002',reply:'81000000000000003',video:'81000000000000004',other:'81000000000000005',conversation:'83000000000000001'};
export const FOLLOWUP_PROMPT='只用于本机合成参数确认测试\n镜头缓慢移动';

/** Independent local UI fixture; no platform scripts or account data. */
export function chatFollowupPage({origin,scenario='wrapped',restore=false}={}){
 return `<!doctype html><meta charset="utf-8"><title>合成视频参数确认</title>
 <style>body{font:16px sans-serif}button{margin:4px}textarea{display:block;width:600px;height:80px}section span{display:block}video{width:240px;height:140px}[data-testid=message_content]{margin:12px;padding:8px;border:1px solid #bbb}</style>
 <div id="input-engine-container" data-input-engine-container><button id="mode">生成视频</button><div id="tools" hidden><button id="model" data-input-engine-actionbar-control-key="video-model">模型 Seedance 2.0 Fast</button><button id="params" data-input-engine-actionbar-render-entry-key="video-generation-params-panel" data-creation-params-panel-id="owned-params" aria-expanded="false">16:9 · 720p · 15s</button></div><input type="file" multiple><textarea aria-label="合成输入框"></textarea><button id="send" data-testid="chat_input_send_button">发送</button></div><div id="menu"></div><main id="messages"></main>
 <script>
 const origin=${JSON.stringify(origin)},scenario=${JSON.stringify(scenario)},ids=${JSON.stringify(FOLLOWUP_IDS)},prompt=${JSON.stringify(FOLLOWUP_PROMPT)},restore=${JSON.stringify(restore)};
 const $=selector=>document.querySelector(selector);
 window.synthetic={sendClicks:0,initialSends:0,confirmationSends:0,foreignSends:0,sentTexts:[],ratio:'16:9',seconds:15,resolution:'720p'};
 const wrapped=()=> '生成视频：'+prompt+'，16:9，15s，720p';
 const confirmation=()=> '使用 Seedance 2.0 Fast。时长：15 秒。画幅16:9，清晰度720p。确认后我再开始生成视频。';
 const add=(role,id,text,{streaming=false,video=''}={})=>{const outer=document.createElement('section');outer.dataset.messageRole=role;const message=document.createElement('div');message.dataset.testid='message_content';message.dataset.messageId=id;const content=document.createElement('div');content.dataset.testid='message_text_content';content.dataset.streaming=String(streaming);content.textContent=text;message.append(content);if(video){const media=document.createElement('video');media.src=origin+video;message.append(media)}outer.append(message);$('#messages').append(outer);return message;};
 window.addSyntheticMessage=add;
 window.addSyntheticVideo=()=>add('assistant',ids.video,'合成视频已就绪',{video:'/media/result.mp4'});
 const initialText=()=>scenario==='raw'?prompt:scenario==='wrong-wrapper'?wrapped().replace('，16:9，','，9:16，'):scenario==='wrong-wrapper-resolution'?wrapped().replace('，720p','，1080p'):wrapped();
 const responseText=()=>scenario==='wrong-model'?confirmation().replace('2.0 Fast','2.0 Mini'):scenario==='wrong-duration'?confirmation().replace('15 秒','10 秒'):scenario==='wrong-ratio'?confirmation().replace('16:9','9:16'):scenario==='contradictory-ratio'?confirmation()+'也可能采用9:16。':scenario==='refusal'?confirmation()+'当前内容无法生成，请先修改。':scenario==='dual-model'?confirmation()+'备选模型 Seedance 2.0 Mini。':scenario==='dual-duration'?confirmation()+'备选时长：10 秒。':confirmation();
 const addConversation=()=>{
  if(scenario==='assistant-echo'){add('assistant',ids.user,wrapped());add('assistant',ids.confirmation,confirmation());return;}
  add('user',ids.user,initialText());
  if(scenario==='duplicate-user')add('user',ids.other,initialText());
  if(scenario==='foreign-baseline'){const old=document.querySelector('[data-message-id="'+ids.confirmation+'"]');$('#messages').append(old.parentElement);return;}
  add('assistant',ids.confirmation,responseText(),{streaming:scenario==='streaming'});
  if(scenario==='multiple-confirmations')add('assistant',ids.other,confirmation());
 };
 const closeMenu=()=>{$('#menu').replaceChildren();$('#params').setAttribute('aria-expanded','false');};
 const update=()=>{$('#params').textContent=synthetic.ratio+' · '+synthetic.resolution+' · '+synthetic.seconds+'s';};
 $('#mode').onclick=()=>{$('#tools').hidden=false;};
 $('#params').onclick=()=>{if($('#params').getAttribute('aria-expanded')==='true')return;$('#params').setAttribute('aria-expanded','true');$('#menu').innerHTML='<div role="menu" data-creation-params-panel-id="owned-params"><button id="ratio">16:9</button><button id="resolution">720p</button><section><span id="seconds">'+synthetic.seconds+'s</span><div role="slider" tabindex="0">duration</div><span>5s</span><span>30s</span></section></div>';$('#ratio').onclick=()=>{synthetic.ratio='16:9';update();closeMenu();};$('#resolution').onclick=()=>{synthetic.resolution='720p';update();};$('[role=slider]').onkeydown=event=>{if(event.key==='Home')synthetic.seconds=5;if(event.key==='ArrowRight')synthetic.seconds+=5;$('#seconds').textContent=synthetic.seconds+'s';update();};};
 document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenu();});
 $('#send').onclick=()=>{synthetic.sendClicks++;const value=$('textarea').value;synthetic.sentTexts.push(value);$('textarea').value='';if(value==='确认'){synthetic.confirmationSends++;add('user',ids.reply,'确认');return;}synthetic.initialSends++;history.pushState({},'', '/chat/'+ids.conversation+'?fixture=owned');addConversation();};
 if(scenario==='foreign-baseline')add('assistant',ids.confirmation,confirmation());
 if(restore){history.replaceState({},'', '/chat/'+ids.conversation+'?fixture=owned');add('user',ids.user,wrapped());add('assistant',ids.confirmation,confirmation());add('user',ids.reply,'确认');window.addSyntheticVideo();}
 window.ready=true;
 </script>`;
}
