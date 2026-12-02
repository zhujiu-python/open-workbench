import { createHash, randomUUID } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const modelCatalog = {
  dola: {
    'seedance2.0fast': ['Dreamina Seedance 2.0高速', 'Seedance2.0Fast', 'Seedance 2.0 Fast', '2.0高速'],
    'dreamina-seedance2.5': ['Dreamina Seedance 2.5', 'Seedance 2.5', '2.5'],
  },
  doubao: {
    'seedance2.0fast': ['Seedance 2.0 Fast', '2.0 Fast'],
    'seedance2.0mini': ['Seedance 2.0 Mini', '2.0 Mini'],
    'seedance2.5': ['Seedance 2.5', '2.5'],
    'seedance2.5-flash': ['Seedance 2.5 Flash', '2.5 Flash'],
  },
};
const block = message => Object.assign(new Error(message), { code: 'CHAT_VIDEO_BLOCKED', blocked: true });
const normalizedText = value => String(value).replace(/\r\n?/g, '\n');
function configuration(request) {
  if (!request || request.kind && request.kind !== 'video' || request.generationMode === 'canvas') throw block('该驱动仅支持普通聊天的视频任务。');
  const platform = request.platform;
  const model = ({ seedance_v2: 'seedance2.0fast', 'seedance_v2.0': 'seedance2.0fast', 'seedance_v2.5': 'dreamina-seedance2.5' })[request.model] || request.model;
  const labels = modelCatalog[platform]?.[model];
  if (!labels) throw block('该平台或模型没有可核对的视频控件映射。');
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 10000 || ![5,10,15,30].includes(request.duration) || !['16:9','9:16'].includes(request.ratio)) throw block('视频提示词、时长或比例无效。');
  if (request.resolution && !['720p','1080p'].includes(request.resolution)) throw block('视频清晰度无效。');
  return { platform, model, labels, prompt: normalizedText(request.prompt), duration: request.duration, ratio: request.ratio, resolution: request.resolution || '' };
}
const fingerprint = config => digest(JSON.stringify({ ...config, labels: undefined }));
const keyFor = (context, config) => `chat-${digest(JSON.stringify([context.taskId, context.account.id, config.platform, context.request.canvasId, context.request.nodeId, context.request.requestId]))}`;

// This function runs only in the owned remote renderer. It has no Node or IPC access.
function pageOperation(input) {
  const { action, config, owner, allowedOrigins, value } = input;
  const compact = text => String(text || '').replace(/\s+/g, ' ').trim();
  const exact = text => String(text || '').replace(/\r\n?/g, '\n');
  const visible = node => { const box = node.getBoundingClientRect(), style = getComputedStyle(node); return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && !node.closest('[hidden],[aria-hidden="true"]'); };
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const buttons = (root = document) => all('button,[role="button"]', root).filter(visible);
  const label = node => compact(node.getAttribute('aria-label') || node.innerText || node.textContent);
  const one = (nodes, name) => { const unique = [...new Set(nodes)]; if (unique.length !== 1) throw Error(`${name}无法唯一识别，尚未提交生成。`); return unique[0]; };
  const enabled = node => !node.disabled && node.getAttribute('aria-disabled') !== 'true';
  const press = node => {
    if (!enabled(node)) throw Error('目标控件尚不可用，尚未提交生成。');
    if(node.getAttribute('aria-haspopup')==='menu'){
      node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,pointerId:1,isPrimary:true,pointerType:'mouse',button:0,buttons:1}));
      return;
    }
    node.click();
  };
  const href = location.href;
  if (!allowedOrigins.includes(location.origin) || !/^\/chat(?:\/|$)/.test(location.pathname)) return { blocked: '页面已离开允许的聊天地址。' };
  if (action !== 'read' && input.deadline && Date.now() >= input.deadline) return { blocked: '任务已超过提交期限。' };
  if (!['active-scope','read'].includes(action) && window.__owbChatVideoActiveScope && window.__owbChatVideoActiveScope !== input.scopeKey) return { blocked: '该账号页面正在处理另一个任务。' };
  const dialogs = all('[role="dialog"],[role="alertdialog"],dialog,[aria-modal="true"]').filter(visible);
  const modalText = dialogs.map(node => compact(node.innerText)).join('\n');
  const pageText = compact(document.body?.innerText || '');
  const challenge = all('iframe[src*="captcha"],iframe[title*="captcha" i],iframe[src*="verify"],[data-testid="captcha"],[data-testid="verify-dialog"]').some(visible) || /验证码|人机验证|安全验证|verify you are human|captcha|認証コード/i.test(modalText);
  const login = buttons().some(node => /^(登录|登入|Log in|Sign in|ログイン)$/i.test(label(node))) || /(?:请输入密码|登录以继续|sign in to continue)/i.test(modalText);
  const payment = /付费额度|是否.*(?:购买|付费|充值)|付款|支付确认|subscribe to continue|confirm payment|paid credits|upgrade your plan/i.test(modalText) || /(?:本次将消耗付费额度|免费额度已用完.*是否继续)/.test(pageText);
  const restricted = /not available in your (?:country|region)|当前地区暂不支持|所在地区无法使用|access denied/i.test(pageText);
  const authorization = /素材[，,\s]*均已获充分授权|确认.*肖像.*授权|portrait.*authori[sz]ation/i.test(modalText);
  const manualConfirm = buttons().some(node => /^(确认生成|确认授权|Confirm generation)$/i.test(label(node)));
  if(['material-authorization-probe','material-authorization-confirm'].includes(action)){
    const binding=owner&&window.__owbChatVideoScopes?.[owner.key],proof=binding?.materialSubmission;
    const bound=Boolean(config.platform==='doubao'&&owner?.key===input.scopeKey&&window.__owbChatVideoActiveScope===owner.key&&binding?.submitted===true&&binding.token===owner.documentToken&&proof?.requestHash===owner.requestHash&&proof?.documentEpoch===performance.timeOrigin);
    if(!dialogs.length)return{present:false,acknowledged:bound&&binding.materialAuthorizationAttempted===true,pageChanged:href!==owner?.href};
    const declined={present:true,eligible:false};
    if(!bound||href!==owner.href||challenge||login||payment||restricted||manualConfirm||dialogs.length!==1)return declined;
    const dialog=dialogs[0],declaration='你在本功能中上传、使用的素材，均已获充分授权，无侵权违法风险。违反前述承诺或存在不当使用本功能等违反《豆包使用规范》的行为，致使他人权益受损的，相关责任需由你自行承担。';
    // Match the whole observed declaration/title/button, not a general safety
    // heading or an arbitrary confirmation. Other dialogs remain manual.
    const fullText=String(dialog.innerText||'').replace(/\s+/g,'');
    if(dialog.getAttribute('role')!=='alertdialog'||!['安全确认'+declaration+'取消确认','安全确认'+declaration+'确认'].includes(fullText))return declined;
    const confirm=buttons(dialog).filter(node=>label(node)==='确认');if(confirm.length!==1||!enabled(confirm[0]))return declined;
    const names=owner.referenceNames,approved=value?.referenceNames;
    if(!Array.isArray(names)||names.length>9||new Set(names).size!==names.length||!Array.isArray(approved)||value.approvedReferenceCount!==names.length||value.requestReferenceCount!==names.length||approved.length!==names.length||approved.some((name,index)=>name!==names[index])||proof.referenceNames.length!==names.length||proof.referenceNames.some((name,index)=>name!==names[index]))return declined;
    if(!proof.root?.contains(proof.editor)||!document.contains(proof.editor)||!proof.root.contains(proof.model)||!proof.root.contains(proof.params)||label(proof.model)!==proof.modelLabel||compact(proof.params.innerText)!==proof.paramsText)return declined;
    const currentPrompt=exact(proof.editor.matches('textarea')?proof.editor.value:proof.editor.innerText);if(currentPrompt!==proof.prompt||currentPrompt!==config.prompt)return declined;
    const currentReferences=all('[data-testid="attachment-image-card"],[data-upload-status="success"],[data-status="uploaded"],[data-testid="attachment-preview"]',proof.root).filter(node=>node.matches('[data-testid="attachment-image-card"]')||!node.closest('[data-testid="attachment-image-card"]'));
    if(currentReferences.length!==names.length||currentReferences.length!==proof.referenceNodes.length||currentReferences.some((node,index)=>{const imageNames=[...new Set(all('img[alt]',node).map(image=>image.getAttribute('alt')).filter(Boolean))],name=node.getAttribute('data-file-name')||(node.matches('[data-testid="attachment-image-card"]')?(imageNames.length===1?imageNames[0]:''):node.getAttribute('title')||compact(node.innerText));return node!==proof.referenceNodes[index]||name!==names[index];}))return declined;
    if(action==='material-authorization-probe')return{present:true,eligible:true,attempted:binding.materialAuthorizationAttempted===true};
    if(binding.materialAuthorizationAttempted)return{present:true,eligible:false,attempted:true};
    binding.materialAuthorizationAttempted=true;press(confirm[0]);return{present:true,eligible:true,attempted:true};
  }
  if (challenge || login || payment || restricted || authorization || manualConfirm) return { blocked: challenge ? '页面需要人工处理验证。' : login ? '页面需要用户自行登录。' : payment ? '页面要求付费确认，自动流程已停止。' : restricted ? '页面显示访问限制，自动流程已停止。' : authorization ? '页面要求用户自行确认素材授权。' : '页面要求人工确认生成参数，自动流程已停止。' };
  if (/是否改用\s*Mini|是否.*降级|switch to.*Mini|已(?:自动)?(?:切换|改用).*Mini|已降级/i.test(pageText)) return { blocked: '页面请求更换或降级模型，自动流程已停止。' };
  const engineRoots=all('[data-input-engine-container],#input-engine-container').filter(visible);
  if(engineRoots.length>1)return{blocked:'聊天输入区无法唯一识别，尚未提交生成。'};
  const inputRoot=engineRoots[0]||document;
  const editors = all('textarea,[contenteditable="true"]',inputRoot).filter(node => visible(node) && enabled(node) && !node.closest('[role="dialog"],dialog'));
  const editor = () => one(editors, '聊天输入框');
  const editorValue = node => {const value=exact(node.matches('textarea')?node.value:node.innerText);return value.trim()?value:'';};
  const params = () => one(all('button[data-input-engine-actionbar-render-entry-key="video-generation-params-panel"],button[data-testid="creation-video-generation-params-panel"]').filter(visible), '视频参数入口');
  const modelTriggers = () => {
    const keyed=all('[data-input-engine-actionbar-control-key="video-model"]',inputRoot).filter(visible);
    return keyed.length?keyed:buttons(inputRoot).filter(node => /^(?:モデル|Model\b|模型)/i.test(label(node)) && !node.closest('[role="menu"],[role="listbox"]'));
  };
  const modelTrigger = () => one(modelTriggers(), '视频模型入口');
  const modelValue = () => label(modelTrigger()).replace(/^(?:モデル|Model|模型)\s*[:：]?\s*/i, '').trim();
  const modelMatches = () => config.labels.some(item => compact(item).toLowerCase() === compact(modelValue()).toLowerCase());
  const modelMenu=()=>{
    const trigger=modelTrigger(),ids=(trigger.getAttribute('aria-controls')||'').split(/\s+/).filter(Boolean);
    let candidates=ids.length?ids.map(id=>document.getElementById(id)).filter(node=>node&&visible(node)):all('[role="menu"],[role="listbox"],[data-slot="dropdown-menu-content"]').filter(visible);
    if(!ids.length&&trigger.id){const bound=candidates.filter(node=>(node.getAttribute('aria-labelledby')||'').split(/\s+/).includes(trigger.id));if(bound.length)candidates=bound;}
    return one(candidates,'模型菜单');
  };
  const modelOptions=()=>all('button,[role="button"],[role="menuitem"],[role="menuitemradio"],[role="option"],[data-radix-collection-item]',modelMenu()).filter(visible).filter(node=>config.labels.some(item=>compact(item).toLowerCase()===compact((node.getAttribute('aria-label')||node.innerText||node.textContent||'').split(/\r?\n/)[0]).toLowerCase()));
  const menu = () => {
    const trigger = params(), panelId = trigger.getAttribute('data-creation-params-panel-id');
    if (!panelId) throw Error('参数入口缺少可核对的面板标识，尚未提交生成。');
    const result = one(all('[role="menu"][data-creation-params-panel-id]').filter(visible), '视频参数菜单');
    if (result.getAttribute('data-creation-params-panel-id') !== panelId) throw Error('参数菜单不属于当前输入框，尚未提交生成。');
    return result;
  };
  const summary = () => {
    const text = compact(params().innerText), chunks = text.split('·').map(compact);
    const duration = /^(\d+)\s*(?:s|sec(?:onds?)?|秒)$/i.exec(chunks.at(-1));
    return { text, ratio: chunks[0].replace(/\s/g, ''), duration: duration ? Number(duration[1]) : null, resolution: /\b(720p|1080p)\b/i.exec(text)?.[1]?.toLowerCase() || '' };
  };
  const attachments = () => {
    const cards=all('[data-testid="attachment-image-card"]',inputRoot).filter(visible);
    const legacy=all('[data-upload-status="success"],[data-status="uploaded"],[data-testid="attachment-preview"]',inputRoot).filter(node=>visible(node)&&!node.closest('[data-testid="attachment-image-card"]')).map(node=>({name:node.getAttribute('data-file-name')||node.getAttribute('title')||compact(node.innerText),pending:node.getAttribute('aria-busy')==='true'||node.getAttribute('data-upload-status')==='uploading'||all('[role="progressbar"]',node).some(visible)}));
    if(!cards.length)return legacy;
    // A committed current path must be proved structurally before reading its
    // props. Stale DOM props or a successful alternate alone prove no upload.
    const own=(object,key)=>{if(!object||typeof object!=='object')return;const descriptor=Object.getOwnPropertyDescriptor(object,key);return descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:undefined;};
    const validName=value=>typeof value==='string'&&value.length>0&&value.length<=260&&!/[\x00-\x1f\x7f]/.test(value);
    const names=cards.map(card=>{const explicit=card.getAttribute('data-file-name');if(validName(explicit))return explicit;const imageNames=[...new Set(all('img[alt]',card).map(image=>image.getAttribute('alt')).filter(validName))];if(imageNames.length===1)return imageNames[0];return imageNames.length?'':validName(card.getAttribute('title'))?card.getAttribute('title'):'';});
    let budget=1000,exhausted=false;
    const spend=()=>{if(budget--<=0){exhausted=true;return false;}return true;};
    let structureBudget=10000,structureInvalid=false;
    const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
    const structural=(value,key)=>{if(!object(value))return;const descriptor=Object.getOwnPropertyDescriptor(value,key);if(descriptor&&!Object.hasOwn(descriptor,'value')){structureInvalid=true;return;}return descriptor?.value;};
    const structuralStep=()=>{if(structureBudget--<=0){structureInvalid=true;return false;}return true;};
    const findCurrentPath=(start,target)=>{
      const visited=new WeakSet(),stack=[{fiber:start,parent:null,sibling:false}],matches=[];
      while(stack.length&&!structureInvalid){
        const item=stack.pop(),fiber=item.fiber;if(!object(fiber)||visited.has(fiber)||!structuralStep()){structureInvalid=true;break;}visited.add(fiber);
        const sibling=structural(fiber,'sibling');if(item.sibling&&sibling!=null){if(!object(sibling)){structureInvalid=true;break;}stack.push({fiber:sibling,parent:item.parent,sibling:true});}
        const host=structural(fiber,'stateNode');if(host instanceof Element&&!host.contains(target))continue;
        const path={fiber,parent:item.parent};if(host===target)matches.push(path);
        const child=structural(fiber,'child');if(child!=null){if(!object(child)){structureInvalid=true;break;}stack.push({fiber:child,parent:path,sibling:true});}
      }
      if(structureInvalid||matches.length!==1)return null;
      const path=[];for(let step=matches[0];step;step=step.parent)path.push(step.fiber);return path.reverse();
    };
    const rootFiberKeys=Object.getOwnPropertyNames(inputRoot).filter(key=>key.startsWith('__reactFiber$'));
    let currentInput=null;
    if(rootFiberKeys.length){
      if(rootFiberKeys.length!==1)structureInvalid=true;
      const pointer=rootFiberKeys.length===1?structural(inputRoot,rootFiberKeys[0]):undefined,visited=new WeakSet();let root=pointer;
      if(!object(pointer)||structural(pointer,'stateNode')!==inputRoot)structureInvalid=true;
      for(let index=0;index<512&&!structureInvalid;index++){
        if(!object(root)||visited.has(root)||!structuralStep()){structureInvalid=true;break;}visited.add(root);
        if(structural(root,'tag')===3)break;
        root=structural(root,'return');
      }
      if(!object(root)||structural(root,'tag')!==3)structureInvalid=true;
      if(!structureInvalid){
        const state=structural(root,'stateNode'),current=structural(state,'current');
        if(!object(current)||structural(current,'tag')!==3||structural(current,'stateNode')!==state||current!==root&&current!==structural(root,'alternate'))structureInvalid=true;
        else{
          const path=findCurrentPath(current,inputRoot),candidate=path?.at(-1);
          if(!candidate||candidate!==pointer&&candidate!==structural(pointer,'alternate'))structureInvalid=true;
          else currentInput=candidate;
        }
      }
    }
    const readStates=card=>{
      const states=new Set(),seen=new Set(),queue=[];
      if(rootFiberKeys.length){
        if(structureInvalid||!currentInput)return [];
        const path=findCurrentPath(currentInput,card);if(!path){structureInvalid=true;return [];}
        // Never inspect props above inputRoot or on siblings/alternate branches.
        for(const fiber of path){const props=structural(fiber,'memoizedProps');if(object(props))queue.push({value:props,depth:0});}
      }else for(let node=card;node&&inputRoot.contains(node);node=node.parentElement){
        for(const key of Object.getOwnPropertyNames(node)){if(!spend())break;if(key.startsWith('__reactProps$')){const props=own(node,key);if(props&&typeof props==='object')queue.push({value:props,depth:0});}}
        if(node===inputRoot||exhausted)break;
      }
      while(queue.length&&!exhausted){
        const {value,depth}=queue.shift();if(depth>6||!value||typeof value!=='object'||seen.has(value))continue;if(!spend())break;seen.add(value);
        if(Array.isArray(value)){
          const length=own(value,'length');if(!Number.isSafeInteger(length)||length<0||length>1000){exhausted=true;break;}
          for(let index=0;index<length;index++){if(!spend())break;const child=own(value,String(index));if(child&&typeof child==='object')queue.push({value:child,depth:depth+1});}
          continue;
        }
        const entries=own(value,'attachmentStates');
        if(Array.isArray(entries)){
          const length=own(entries,'length');if(!Number.isSafeInteger(length)||length<0||length>1000){exhausted=true;break;}
          for(let index=0;index<length;index++){if(!spend())break;const state=own(entries,String(index));if(state&&typeof state==='object')states.add(state);}
        }
        for(const key of ['children','props']){const child=own(value,key);if(child&&typeof child==='object')queue.push({value:child,depth:depth+1});}
      }
      return [...states];
    };
    const modern=cards.map((card,index)=>{
      const name=names[index],states=readStates(card).filter(state=>own(state,'fileName')===name);
      let ready=false;
      if(name&&names.filter(value=>value===name).length===1&&states.length===1){
        const state=states[0],percent=own(state,'uploadPercent'),key=own(state,'fileKey'),status=own(state,'status'),normalized=typeof status==='string'?status.trim().toLowerCase():status;
        const dimensions=Number.isFinite(own(state,'imageWidth'))&&own(state,'imageWidth')>0&&Number.isFinite(own(state,'imageHeight'))&&own(state,'imageHeight')>0;
        const invalidStatus=status!==undefined&&typeof status!=='string'||typeof normalized==='string'&&/upload|pending|loading|processing|queued|wait|progress|fail|error|cancel|abort|reject|invalid|timeout|policy|retry/.test(normalized);
        ready=Number.isFinite(percent)&&percent>=100&&typeof key==='string'&&key.trim().length>0&&!invalidStatus&&(normalized==='normal'||dimensions);
      }
      return{name,pending:!ready||card.getAttribute('aria-busy')==='true'||all('[role="progressbar"]',card).some(visible)};
    });
    if(exhausted||structureInvalid)for(const item of modern)item.pending=true;
    return [...legacy,...modern];
  };
  const documentEpoch = performance.timeOrigin;
  const conversationId = /^\/chat\/(\d+)(?:\/|$)/.exec(location.pathname)?.[1] || '';
  const media = () => all('video').map(node => {
    const url = node.currentSrc || node.src || node.querySelector('source')?.src || '';
    const container = node.closest('[data-message-id],[data-message_id],[data-testid="message"],[data-testid="chat-message"],article,[role="article"]');
    return { url, messageId: container?.getAttribute('data-message-id') || container?.getAttribute('data-message_id') || container?.id || '', visible: visible(node), container: Boolean(container) };
  }).filter(item => /^https?:\/\//i.test(item.url));
  const messageNodes = () => all('[data-message-id],[data-message_id],[data-testid="message"],[data-testid="chat-message"],article,[role="article"]').filter(visible);
  const messageId = node => node.getAttribute('data-message-id') || node.getAttribute('data-message_id') || node.id || '';
  const snapshot = () => ({ href, conversationId, documentEpoch, media: media(), messageIds: messageNodes().map(messageId).filter(Boolean), attachments: attachments() });
  const matchesSubmittedPrompt = text => {
    const prompt=exact(config.prompt).trim(),variants=[prompt,...(config.platform==='doubao'?[`生成视频：${prompt}，${config.ratio}，${config.duration}s，${config.resolution||'720p'}`]:[])];
    return variants.some(value=>compact(text)===compact(value));
  };
  const submittedUserMessages = () => messageNodes().filter(node=>{
    if(node.contains(document.querySelector('textarea,[contenteditable="true"]')))return false;
    const role=node.closest('[data-message-role]')?.getAttribute('data-message-role');
    if(role&&role!=='user')return false;
    return matchesSubmittedPrompt(node.innerText)||all('p,[data-testid="message_text_content"]',node).some(part=>matchesSubmittedPrompt(part.innerText));
  }).filter(node=>!messageNodes().some(other=>other!==node&&node.contains(other)&&matchesSubmittedPrompt(other.innerText)));
  const currentConfirmation = user => {
    if(config.platform!=='doubao')return null;
    const nodes=messageNodes().filter(node=>node.closest('[data-message-role]')?.getAttribute('data-message-role')==='assistant'&&Boolean(user.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING)&&!owner.baselineMessageIds.includes(messageId(node)));
    const latest=nodes.at(-1);if(!latest)return null;
    const text=compact(latest.innerText);
    if(!text.includes('确认后我再开始生成视频'))return null;
    const uniquePrompt=nodes.filter(node=>compact(node.innerText).includes('确认后我再开始生成视频')).length===1;
    const content=latest.querySelector('[data-testid="message_text_content"]');
    const stable=content?.getAttribute('data-streaming')==='false';
    const seconds=new Set([...text.matchAll(/(?:^|[^\d])(\d+)\s*(?:秒|s\b)/gi)].map(match=>Number(match[1])));
    const duration=seconds.size===1&&seconds.has(config.duration)&&new RegExp('时长[：:\\s]*'+config.duration+'\\s*(?:秒|s)','i').test(text);
    const models=new Set((text.match(/Seedance\s*2\.(?:0\s*(?:Fast|Mini)|5(?:\s*Flash)?)/gi)||[]).map(value=>value.replace(/\s/g,'').toLowerCase()));
    const model=models.size===1&&models.has(config.labels[0].replace(/\s/g,'').toLowerCase());
    const ratio=text.replace(/\s/g,'').includes(config.ratio)&&!text.replace(/\s/g,'').includes(config.ratio==='16:9'?'9:16':'16:9');
    const refusal=/无法生成|不能生成|不支持生成|违规|侵权|未经授权|请(?:先)?(?:修改|更换|充值|购买)|付费|政策限制/.test(text);
    return{node:latest,id:messageId(latest),stable,matches:uniquePrompt&&stable&&text.length<=4000&&duration&&model&&ratio&&!refusal&&/^\d{8,20}$/.test(messageId(latest))};
  };
  const confirmationReplies=confirmation=>messageNodes().filter(node=>node.closest('[data-message-role]')?.getAttribute('data-message-role')==='user'&&compact(node.innerText)==='确认'&&!owner.baselineMessageIds.includes(messageId(node))&&Boolean(confirmation.node.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING));
  const previewCardFor=user=>{
    if(config.platform!=='doubao')return null;
    const selector='[data-message-id],[data-message_id],[data-testid="message"],[data-testid="chat-message"],article,[role="article"]';
    const roots=messageNodes().filter(node=>messageId(node)&&node.closest('[data-message-role]')?.getAttribute('data-message-role')==='assistant'&&!owner.baselineMessageIds.includes(messageId(node))&&Boolean(user.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING)&&(!owner.resultMessageId||messageId(node)===owner.resultMessageId));
    const cards=roots.flatMap(root=>all('div[class*="block-video-"]',root).filter(card=>visible(card)&&card.closest(selector)===root).map(card=>({card,root})));
    if(!cards.length)return null;
    if(cards.length!==1)return{blocked:'本次消息的视频封面无法唯一确认，未触发预览。'};
    const {card,root}=cards[0],id=messageId(root),records=[],visited=new WeakSet();let budget=1200,invalid=false,pending=false;
    const own=(object,key)=>{
      if(--budget<0){invalid=true;return undefined;}
      const descriptor=Object.getOwnPropertyDescriptor(object,key);if(!descriptor)return undefined;
      if(!Object.hasOwn(descriptor,'value')){invalid=true;return undefined;}return descriptor.value;
    };
    const walk=start=>{
      const stack=[{value:start,depth:0}];
      while(stack.length&&!invalid){
        const {value,depth}=stack.pop();if(!value||typeof value!=='object')continue;
        if(depth>6||--budget<0){invalid=true;break;}if(visited.has(value))continue;visited.add(value);
        if(Array.isArray(value)){const length=own(value,'length');if(!Number.isSafeInteger(length)||length<0||length>1200){invalid=true;break;}for(let index=0;index<length;index++)stack.push({value:own(value,String(index)),depth:depth+1});continue;}
        const video=own(value,'video');
        if(video!==undefined&&video!==null){
          if(typeof video!=='object'||Array.isArray(video)){invalid=true;break;}
          const data={};for(const key of ['messageId','vid','isSuccess','isLoading','isError','videoType','videoModel'])data[key]=own(video,key);
          if(data.messageId!==id||typeof data.vid!=='string'||!data.vid||data.vid.length>500||/[\x00-\x1f\x7f]/.test(data.vid)||['isLoading','isError'].some(key=>data[key]!==undefined&&data[key]!==null&&typeof data[key]!=='boolean')||data.videoType!==undefined&&(typeof data.videoType!=='string'||data.videoType.length>100)||data.videoModel!==undefined&&(typeof data.videoModel!=='string'||data.videoModel.length>16000)){invalid=true;break;}
          if(data.isSuccess!==true||data.isLoading===true||data.isError===true)pending=true;else records.push({vid:data.vid,signature:JSON.stringify(data)});
        }
        for(const key of ['children','props']){const child=own(value,key);if(child&&typeof child==='object')stack.push({value:child,depth:depth+1});}
      }
    };
    let reached=false;
    for(let node=card;node&&!invalid;node=node.parentElement){
      if(!root.contains(node)||--budget<0){invalid=true;break;}
      for(const key of Object.getOwnPropertyNames(node).filter(key=>key.startsWith('__reactProps$')))walk(own(node,key));
      if(node===root){reached=true;break;}
    }
    if(invalid||!reached)return{blocked:'本次消息的视频封面资料未通过核对，未触发预览。'};
    const unique=[...new Map(records.map(record=>[record.signature,record])).values()];
    if(pending||!unique.length)return{waiting:true};
    if(unique.length!==1)return{blocked:'本次消息包含多个未能区分的视频资料，未触发预览。'};
    return{card,root,messageId:id,vid:unique[0].vid,signature:unique[0].signature};
  };
  try {
    if (action === 'snapshot') return snapshot();
    if (action === 'active-scope') return { key: window.__owbChatVideoActiveScope || '' };
    if (action === 'mode') {
      if (all('button[data-input-engine-actionbar-render-entry-key="video-generation-params-panel"],button[data-testid="creation-video-generation-params-panel"]').filter(visible).length === 1 && modelTriggers().length === 1) return { ready: true };
      press(one(buttons().filter(node => ['動画を作成', 'Create video', '生成视频', '视频生成'].includes(label(node))), '视频模式入口'));
      return { ready: false };
    }
    if (action === 'model') { if (modelMatches()) return { ready: true };const trigger=modelTrigger();if(trigger.getAttribute('aria-expanded')!=='true'&&trigger.getAttribute('data-state')!=='open')press(trigger);return { ready: false }; }
    if (action === 'model-menu-read') return { ready:modelOptions().length===1 };
    if (action === 'model-option') {
      if(modelMatches())return{ok:true};
      press(one(modelOptions(), '指定模型选项'));
      return { ok: true };
    }
    if (action === 'model-read') return { matches: modelMatches(), model: modelValue() };
    if (action === 'params-open') { const trigger = params(); if (trigger.getAttribute('aria-expanded') !== 'true') press(trigger); return { ok: true }; }
    if (action === 'params-menu') { const target = menu(); return { ready: true, hasSlider: all('[role="slider"],input[type="range"]', target).filter(visible).length === 1 }; }
    if (action === 'ratio') { press(one(buttons(menu()).filter(node => label(node).replace(/\s/g, '') === config.ratio), '指定比例')); return { ok: true }; }
    if (action === 'resolution') { press(one(buttons(menu()).filter(node => label(node).toLowerCase() === config.resolution), '指定清晰度')); return { ok: true }; }
    if (action === 'slider-read' || action === 'slider-focus') {
      const slider = one(all('[role="slider"],input[type="range"]', menu()).filter(visible), '时长滑条');
      const section = slider.closest('section'); if (!section) throw Error('没有找到可读秒数的时长区域。');
      const numbers = section.innerText.split('\n').map(text => /^\s*(\d+)\s*(?:s|sec(?:onds?)?|秒)\s*$/i.exec(text)).filter(Boolean).map(match => Number(match[1]));
      if (!numbers.length) throw Error('不能读取时长滑条的实际秒数。');
      if (action === 'slider-focus') slider.focus();
      return { seconds: numbers[0], minimum: numbers.length >= 3 ? numbers.at(-2) : null, maximum: numbers.length >= 3 ? numbers.at(-1) : null };
    }
    if (action === 'params-read') return { ...summary(), expanded: params().getAttribute('aria-expanded') === 'true', modelMatches: modelMatches() };
    if (action === 'editor-focus') {
      const target = editor(), current = editorValue(target);
      if (current && current !== config.prompt) throw Error('输入框已有其他草稿，请先处理后再提交。');
      target.focus();
      if (target.matches('textarea')) target.setSelectionRange(0, target.value.length);
      else { const range = document.createRange(); range.selectNodeContents(target); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
      return { current };
    }
    if (action === 'editor-read') return { matches: editorValue(editor()) === config.prompt };
    if (action === 'upload') {
      const target = one(all('input[type="file"]',inputRoot), '参考图上传控件');
      if (target.files?.length) throw Error('网页已有待处理文件，尚未上传本次参考图。');
      const transfer = new DataTransfer();
      for (const reference of value) {
        const base64 = reference.dataUrl.slice(reference.dataUrl.indexOf(',') + 1), bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        transfer.items.add(new File([bytes], reference.name, { type: reference.mime }));
      }
      target.files = transfer.files; target.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    }
    if (action === 'attachment-read') return { attachments: attachments() };
    if (action === 'bind') {
      if (window.__owbChatVideoActiveScope && window.__owbChatVideoActiveScope !== owner.key) throw Error('该聊天页面正在处理其他任务。');
      const registry = window.__owbChatVideoScopes || (window.__owbChatVideoScopes = Object.create(null));
      registry[owner.key] = { token: owner.documentToken, submitted: false, baselineVideos: new WeakSet(all('video')), baselineContainers: new WeakSet(all('[data-message-id],[data-message_id],[data-testid="message"],[data-testid="chat-message"],article,[role="article"]')) };
      window.__owbChatVideoActiveScope = owner.key;
      return { ok: true };
    }
    if (action === 'preflight' || action === 'submit-click' || action === 'submit-focus') {
      const binding = window.__owbChatVideoScopes?.[owner.key];
      if (!binding || binding.token !== owner.documentToken || binding.submitted) throw Error('输入页已变化或本次发送已尝试，禁止再次发送。');
      if (href !== owner.href || documentEpoch !== owner.documentEpoch || !modelMatches() || editorValue(editor()) !== config.prompt) throw Error('输入页、模型或提示词已变化，尚未提交生成。');
      const current = summary();
      if (current.duration !== config.duration || current.ratio !== config.ratio || config.resolution && current.resolution !== config.resolution) throw Error('网页参数回读不符，尚未提交生成。');
      const files = attachments();
      if (files.length !== owner.referenceNames.length || files.some((file, index) => file.pending || file.name !== owner.referenceNames[index])) throw Error('参考图上传完成状态无法核对，尚未提交生成。');
      if (input.deadline && Date.now() >= input.deadline) throw Error('任务已超过提交期限。');
      if (action === 'preflight') return { ready: true };
      if(action==='submit-click')binding.materialSubmission={root:inputRoot,editor:editor(),model:modelTrigger(),params:params(),modelLabel:label(modelTrigger()),paramsText:current.text,prompt:config.prompt,requestHash:owner.requestHash,documentEpoch,referenceNames:files.map(file=>file.name),referenceNodes:all('[data-testid="attachment-image-card"],[data-upload-status="success"],[data-status="uploaded"],[data-testid="attachment-preview"]',inputRoot).filter(node=>node.matches('[data-testid="attachment-image-card"]')||!node.closest('[data-testid="attachment-image-card"]'))};
      binding.submitted = true;
      if (action === 'submit-focus') { editor().focus(); return { ready: true }; }
      const send = one(buttons().filter(node => node.matches('[data-testid="chat_input_send_button"]') || /^(发送|Send)$/i.test(label(node))), '发送按钮');
      press(send); return { clicked: true };
    }
    if(action==='video-preview-focus'){
      if(config.platform!=='doubao'||owner.key!==input.scopeKey||!owner.userMessageId||!owner.conversationId||conversationId!==owner.conversationId||href!==owner.conversationUrl||value?.href!==href||value.documentEpoch!==documentEpoch||value.messageId!==owner.resultMessageId)throw Error('原视频预览的会话归属已变化，未移动鼠标。');
      const binding=window.__owbChatVideoScopes?.[owner.key];if(binding&&(binding.token!==owner.documentToken||!binding.submitted))throw Error('原视频预览的任务标记已变化，未移动鼠标。');
      const users=submittedUserMessages().filter(node=>messageId(node)===owner.userMessageId&&!owner.baselineMessageIds.includes(messageId(node)));if(users.length!==1)throw Error('原始视频请求消息无法唯一核对，未触发预览。');
      const preview=previewCardFor(users[0]);if(!preview?.card||preview.messageId!==value.messageId||preview.vid!==value.vid||preview.signature!==value.signature)throw Error('视频封面资料已变化，未触发预览。');
      preview.card.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
      const box=preview.card.getBoundingClientRect(),x=Math.round(box.left+box.width/2),y=Math.round(box.top+box.height/2),hit=document.elementFromPoint(x,y);
      if(box.width<=0||box.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight||!hit||!preview.card.contains(hit))throw Error('视频封面不在可核对的网页视口中，未移动鼠标。');
      return{x,y,width:innerWidth,height:innerHeight,messageId:preview.messageId};
    }
    if(['followup-focus','followup-read','followup-click'].includes(action)){
      const binding=window.__owbChatVideoScopes?.[owner.key],intent=owner.followupIntent;
      if(config.platform!=='doubao'||!binding||binding.token!==owner.documentToken||!binding.submitted||documentEpoch!==owner.documentEpoch||!owner.conversationId||conversationId!==owner.conversationId||href!==owner.conversationUrl||!intent||!/^\d{8,20}$/.test(intent.messageId)||!Number.isFinite(Date.parse(intent.startedAt)))throw Error('原会话的参数确认归属无法核对，不会再次发送。');
      if(window.__owbChatVideoActiveScope&&window.__owbChatVideoActiveScope!==owner.key)throw Error('该账号页面正在处理另一个任务。');
      const users=submittedUserMessages().filter(node=>messageId(node)===owner.userMessageId);
      if(users.length!==1)throw Error('原始视频请求消息无法唯一核对，不会发送参数确认。');
      const confirmation=currentConfirmation(users[0]);
      if(!confirmation?.matches||confirmation.id!==intent.messageId||all('video').some(visible))throw Error('网页要求确认的参数与原任务不符，自动确认已停止。');
      if(confirmationReplies(confirmation).length)throw Error('原会话已有参数确认回执，不会重复发送。');
      const controls=modelTriggers(),parameterControls=all('button[data-input-engine-actionbar-render-entry-key="video-generation-params-panel"],button[data-testid="creation-video-generation-params-panel"]',inputRoot).filter(visible);
      if(controls.length||parameterControls.length){if(controls.length!==1||parameterControls.length!==1||!modelMatches())throw Error('网页确认期间的模型或参数已变化，不会发送。');const current=summary();if(current.duration!==config.duration||current.ratio!==config.ratio||config.resolution&&current.resolution!==config.resolution)throw Error('网页确认期间的模型或参数已变化，不会发送。');}
      const target=editor(),current=editorValue(target);
      if(action==='followup-focus'){
        if(binding.followupAttempted||current)throw Error('参数确认已尝试或输入框已有草稿，不会再次发送。');
        binding.followupAttempted=true;window.__owbChatVideoActiveScope=owner.key;target.focus();
        if(target.matches('textarea'))target.setSelectionRange(0,target.value.length);
        else{const range=document.createRange();range.selectNodeContents(target);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);}
        return{ready:true};
      }
      if(!binding.followupAttempted||binding.followupClicked)throw Error('参数确认已尝试，不会再次发送。');
      if(action==='followup-read')return{matches:current==='确认'};
      if(current!=='确认')throw Error('参数确认输入已变化，不会发送。');
      const send=one(buttons(inputRoot).filter(node=>node.matches('[data-testid="chat_input_send_button"]')||/^(发送|Send)$/i.test(label(node))),'发送按钮');
      if(!enabled(send))throw Error('目标控件尚不可用，尚未提交生成。');
      binding.followupClicked=true;press(send);return{clicked:true};
    }
    if (action === 'read') {
      const observed = snapshot();
      const userMessages = submittedUserMessages();
      const candidates = userMessages.filter(node => messageId(node) ? !owner.baselineMessageIds.includes(messageId(node)) : observed.conversationId && observed.conversationId !== owner.oldConversationId);
      if (candidates.length !== 1) return { ...observed, state: 'waiting', reason: '本次用户消息尚未唯一确认。' };
      const user = candidates[0], userId = messageId(user);
      const lease = window.__owbChatVideoScopes?.[owner.key];
      const sameDocument = lease?.token === owner.documentToken && lease.submitted && observed.documentEpoch === owner.documentEpoch;
      const newConversation = observed.conversationId && observed.conversationId !== owner.oldConversationId;
      const knownConversation = owner.conversationId && observed.conversationId === owner.conversationId;
      if (!sameDocument && !knownConversation) return { ...observed, state: 'scope-changed', reason: '页面恢复后缺少本次会话归属证明。' };
      if(owner.followupIntent){
        const anchors=messageNodes().filter(node=>messageId(node)===owner.followupIntent.messageId&&node.closest('[data-message-role]')?.getAttribute('data-message-role')==='assistant');
        if(anchors.length===1){const replies=messageNodes().filter(node=>node.closest('[data-message-role]')?.getAttribute('data-message-role')==='user'&&compact(node.innerText)==='确认'&&!owner.baselineMessageIds.includes(messageId(node))&&Boolean(anchors[0].compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING));if(replies.length===1)observed.followupUserMessageId=messageId(replies[0]);}
      }
      const videos = all('video').filter(visible).map(node => {
        const url = node.currentSrc || node.src || node.querySelector('source')?.src || '';
        const container = node.closest('[data-message-id],[data-message_id],[data-testid="message"],[data-testid="chat-message"],article,[role="article"]');
        const id = container && messageId(container);
        const follows = Boolean(user.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
        const wasPresent = lease?.baselineVideos?.has(node) || container && lease?.baselineContainers?.has(container);
        const ownedNewConversation = newConversation || knownConversation && observed.conversationId !== owner.oldConversationId;
        return { url, messageId: id || '', eligible: Boolean(container && follows && !wasPresent && (id ? !owner.baselineMessageIds.includes(id) : ownedNewConversation)) };
      }).filter(item => item.eligible && /^https?:\/\//i.test(item.url));
      const failures = messageNodes().filter(node => !owner.baselineMessageIds.includes(messageId(node)) && Boolean(user.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)).map(node => compact(node.innerText));
      if (failures.some(text => /生成失败|生成に失敗|generation failed/i.test(text))) return { ...observed, state: 'failed', reason: '本次会话显示视频生成失败。', userMessageId: userId };
      if(!videos.length){
        const preview=previewCardFor(user);
        if(preview?.blocked)return{...observed,state:'blocked',reason:preview.blocked,userMessageId:userId};
        if(preview?.card)return{...observed,state:'waiting',userMessageId:userId,previewMessageId:preview.messageId,previewVideoId:preview.vid,previewSignature:preview.signature};
        if(preview?.waiting)return{...observed,state:'waiting',userMessageId:userId};
        const confirmation=currentConfirmation(user);
        if(confirmation){
          if(!confirmation.stable)return{...observed,state:'waiting',userMessageId:userId};
          if(!confirmation.matches)return{...observed,state:'blocked',reason:'网页要求确认的参数与原任务不符，自动确认已停止。',userMessageId:userId};
          const replies=confirmationReplies(confirmation);
          if(replies.length>1)return{...observed,state:'blocked',reason:'参数确认回执无法唯一核对，不会重复发送。',userMessageId:userId};
          if(replies.length===1)return{...observed,state:'running',videos,userMessageId:userId,followupUserMessageId:messageId(replies[0]),followupAnchorMessageId:confirmation.id};
          if(!owner.followupIntent)return{...observed,state:'confirmation-required',confirmationMessageId:confirmation.id,userMessageId:userId};
          if(replies.length!==1)return{...observed,state:'waiting',userMessageId:userId,reason:'正在核对原会话的参数确认回执。'};
          return{...observed,state:'running',videos,userMessageId:userId,followupUserMessageId:messageId(replies[0])};
        }
      }
      return { ...observed, state: 'running', videos, userMessageId: userId };
    }
    throw Error('不支持的网页驱动操作。');
  } catch (cause) { return { blocked: String(cause.message).slice(0,200) }; }
}

export function createChatVideoDriver({ testOrigins = [], stepTimeoutMs = 5000,resolveOriginalVideo } = {}) {
  if(resolveOriginalVideo!==undefined&&typeof resolveOriginalVideo!=='function')throw block('视频原片解析服务无效。');
  if (!Array.isArray(testOrigins) || testOrigins.some(origin => { try { const url = new URL(origin); return url.origin !== origin || url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname); } catch { return true; } })) throw block('测试来源只允许明确的本机HTTP origin。');
  const attempted = new Set();
  const originsFor = platform => [...(platform === 'dola' ? ['https://www.dola.com','https://dola.com'] : ['https://www.doubao.com','https://doubao.com']), ...testOrigins];
  function check(context, config, { readonly = false } = {}) {
    const wc = context.webContents;
    if (typeof context.account?.id !== 'string' || !context.account.id || context.account.id.length > 200 || context.account.platform !== config.platform) throw block('账号与请求平台不匹配。');
    if (!wc || wc.isDestroyed?.() || typeof wc.executeJavaScript !== 'function' || typeof wc.getURL !== 'function') throw block('账号网页已关闭。');
    if (context.signal?.aborted) throw block('任务已中止。');
    const deadline = typeof context.deadline === 'string' ? Date.parse(context.deadline) : context.deadline;
    if (!readonly && deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) throw block('任务已超过提交期限。');
    let url; try { url = new URL(wc.getURL()); } catch { throw block('账号页面地址无效。'); }
    if (url.username || url.password || !originsFor(config.platform).includes(url.origin) || !/^\/chat(?:\/|$)/.test(url.pathname)) throw block('账号不在对应平台的聊天页面。');
    return { wc, deadline };
  }
  async function operation(context, config, action, extra = {}, readonly = false) {
    const { wc, deadline } = check(context, config, { readonly });
    const payload = { action, config, owner: context.owner, scopeKey: keyFor(context, config), allowedOrigins: originsFor(config.platform), deadline, ...extra };
    let result;
    try { result = await wc.executeJavaScript(`(${pageOperation.toString()})(${JSON.stringify(payload)})`, true); }
    catch { throw block('账号网页操作未确认；不会重复发送。'); }
    if (!result || result.blocked) throw block(result?.blocked || '网页状态无法核对。');
    return result;
  }
  async function waitFor(context, config, action, predicate, extra = {}) {
    const end = Date.now() + stepTimeoutMs;
    let last;
    do {
      try { last = await operation(context, config, action, extra); if (predicate(last)) return last; }
      catch (cause) { if (!/无法唯一识别|没有找到|不能读取/.test(cause.message)) throw cause; }
      await new Promise(resolve => setTimeout(resolve, 40));
    } while (Date.now() < end);
    throw block('网页控件未就绪或回读不符，尚未提交生成。');
  }
  async function key(context, config, keyCode) {
    const { wc } = check(context, config);
    wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode });
  }
  function validateOwner(context, config) {
    const owner = context.owner;
    if (!owner || owner.version !== 1 || owner.platform !== config.platform || owner.accountId !== context.account?.id || owner.taskId !== context.taskId || owner.requestHash !== fingerprint(config) || owner.key !== keyFor(context, config) || !Array.isArray(owner.baselineMediaHashes) || owner.baselineMediaHashes.length > 80 || owner.baselineMediaHashes.some(value => !/^[a-f0-9]{64}$/.test(value)) || !Array.isArray(owner.baselineMessageIds) || owner.baselineMessageIds.length > 80 || !Array.isArray(owner.referenceNames) || typeof owner.documentToken !== 'string' || !Number.isFinite(owner.documentEpoch)) throw block('任务网页归属资料不符。');
    return owner;
  }
  async function activateVideoPreview(context,config,owner,observed){
    if(typeof context.runWithInputFocus!=='function')return null;
    const controller=new AbortController(),signal=AbortSignal.any([context.signal,controller.signal].filter(value=>value instanceof AbortSignal));let expired=false,listener;
    const timer=setTimeout(()=>{expired=true;controller.abort(block('视频预览等待尚未完成。'));},2000);
    const aborted=new Promise((_,reject)=>{listener=()=>reject(signal.reason);signal.addEventListener('abort',listener,{once:true});if(signal.aborted)listener();});aborted.catch(()=>{});
    const wait=value=>Promise.race([value,aborted]);
    const pending=Promise.resolve().then(()=>context.runWithInputFocus(async parameters=>{
      if(parameters?.webContents!==context.webContents)throw block('视频预览网页归属已变化。');
      const scoped={...context,...parameters,owner,signal:AbortSignal.any([signal,parameters.signal].filter(value=>value instanceof AbortSignal))};validateOwner(scoped,config);check(scoped,config);
      const point=await wait(operation(scoped,config,'video-preview-focus',{value:{messageId:observed.previewMessageId,vid:observed.previewVideoId,signature:observed.previewSignature,href:observed.href,documentEpoch:observed.documentEpoch}}));
      check(scoped,config);
      if(!['x','y','width','height'].every(key=>Number.isFinite(point[key]))||point.x<0||point.y<0||point.x>=point.width||point.y>=point.height||point.messageId!==owner.resultMessageId)throw block('视频预览坐标无法核对。');
      scoped.webContents.sendInputEvent({type:'mouseMove',x:point.x,y:point.y});
      for(;;){
        check(scoped,config);const refreshed=await wait(operation(scoped,config,'read',{},true));check(scoped,config);
        if(refreshed.href!==observed.href||refreshed.documentEpoch!==observed.documentEpoch||refreshed.conversationId!==owner.conversationId||refreshed.userMessageId!==owner.userMessageId)throw block('视频预览期间的消息归属已变化。');
        if(['blocked','failed','scope-changed'].includes(refreshed.state))return refreshed;
        const inline=(refreshed.videos||[]).filter(video=>{try{const url=new URL(video.url);return video.messageId===owner.resultMessageId&&url.protocol==='https:'&&!url.username&&!url.password&&!owner.baselineMediaHashes.includes(digest(video.url));}catch{return false;}});
        if(inline.length)return{...refreshed,videos:inline};
        await wait(new Promise(resolve=>setTimeout(resolve,50)));
      }
    }));
    try{return await wait(pending);}
    catch(error){let cleanup;try{await Promise.race([pending.catch(()=>{}),new Promise(resolve=>{cleanup=setTimeout(resolve,550);})]);}finally{clearTimeout(cleanup);}if(expired&&!context.signal?.aborted)return null;throw error;}
    finally{clearTimeout(timer);signal.removeEventListener('abort',listener);}
  }
  return {
    supports(request) { try { configuration(request); return { supported: true }; } catch (cause) { return { supported: false, reason: cause.message }; } },
    context: () => ({ platforms: ['dola','doubao'], mode: 'chat', selectorsLiveVerified: false, normalUiOnly: true }),
    async prepare(context) {
      const config = configuration(context.request); check(context, config);
      const before = await operation(context, config, 'snapshot');
      if (before.media.length > 80 || before.messageIds.length > 80 || before.attachments.length) throw block('当前聊天含有过多旧记录或附件，请先打开独立空聊天。');
      const mode = await operation(context, config, 'mode');
      if (!mode.ready) await waitFor(context, config, 'model-read', result => typeof result.model === 'string');
      const currentModel = await operation(context, config, 'model');
      if (!currentModel.ready) { await waitFor(context,config,'model-menu-read',result=>result.ready);await operation(context, config, 'model-option'); await waitFor(context, config, 'model-read', result => result.matches); }
      await operation(context, config, 'params-open'); await waitFor(context, config, 'params-menu', result => result.ready);
      await operation(context, config, 'ratio');
      await operation(context, config, 'params-open'); await waitFor(context, config, 'params-menu', result => result.ready);
      if (config.resolution) await operation(context, config, 'resolution');
      let slider = await operation(context, config, 'slider-focus');
      if (slider.minimum !== null && (config.duration < slider.minimum || config.duration > slider.maximum)) throw block('网页时长范围不支持本次请求，尚未提交生成。');
      if (slider.seconds !== config.duration) {
        await key(context, config, 'Home'); const seen = new Set();
        for (let step = 0; step < 61; step++) {
          slider = await operation(context, config, 'slider-read');
          if (slider.seconds === config.duration) break;
          if (seen.has(slider.seconds) || slider.seconds > config.duration) throw block('时长滑条未选中指定秒数，尚未提交生成。');
          seen.add(slider.seconds); await key(context, config, 'Right');
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      }
      await key(context, config, 'Escape');
      await waitFor(context, config, 'params-read', result => !result.expanded && result.modelMatches && result.duration === config.duration && result.ratio === config.ratio && (!config.resolution || result.resolution === config.resolution));
      const approved = context.approvedReferences || [], names = [];
      if (!Array.isArray(approved) || approved.length > 9) throw block('参考图最多9张。');
      if (approved.length !== (context.request.references?.length || 0)) throw block('参考图尚未全部批准。');
      let total = 0;
      for (const [index, reference] of approved.entries()) {
        if (!reference || typeof reference.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(reference.dataUrl) || !reference.dataUrl.startsWith(`data:${reference.mime};base64,`) || reference.dataUrl.length > 28 * 1024 * 1024) throw block('批准参考图的数据格式无效。');
        total += reference.dataUrl.length;
        if (total > 64 * 1024 * 1024) throw block('本次参考图总量超过网页驱动安全传输上限。');
        names.push(typeof reference.name === 'string' && reference.name.length <= 160 && reference.name ? reference.name : `reference-${index + 1}.png`);
      }
      if (approved.length) {
        await operation(context, config, 'upload', { value: approved.map((ref, index) => ({ ...ref, name: names[index] })) });
        await waitFor(context, config, 'attachment-read', result => result.attachments.length === names.length && result.attachments.every((ref, index) => !ref.pending && ref.name === names[index]));
      }
      const focused = await operation(context, config, 'editor-focus');
      if (focused.current !== config.prompt) { await context.webContents.insertText(config.prompt); }
      await waitFor(context, config, 'editor-read', result => result.matches);
      const prepared = await operation(context, config, 'snapshot');
      const baselineMediaHashes = [...new Set([...before.media, ...prepared.media].map(item => digest(item.url)))];
      const baselineMessageIds = [...new Set([...before.messageIds, ...prepared.messageIds])];
      if (baselineMediaHashes.length > 80 || baselineMessageIds.length > 80) throw block('当前聊天旧记录超过可核对范围。');
      const owner = { version: 1, key: keyFor(context, config), accountId: context.account.id, taskId: context.taskId, platform: config.platform, requestHash: fingerprint(config), href: prepared.href, oldConversationId: prepared.conversationId, documentEpoch: prepared.documentEpoch, documentToken: randomUUID(), referenceNames: names, baselineMediaHashes, baselineMessageIds };
      if (Buffer.byteLength(JSON.stringify(owner), 'utf8') > 16000) throw block('任务网页归属资料超过上限。');
      await operation({ ...context, owner }, config, 'bind');
      return owner;
    },
    async preflight(context) { const config = configuration(context.request); validateOwner(context, config); return operation(context, config, 'preflight'); },
    async followup(context){
      const config=configuration(context.request);validateOwner(context,config);check(context,config);
      if(config.platform!=='doubao'||!context.owner.followupIntent||context.owner.referenceNames.length!==(context.request.references?.length||0))throw block('原会话的参数确认归属无法核对，不会再次发送。');
      await operation(context,config,'followup-focus');check(context,config);await context.webContents.insertText('确认');
      await waitFor(context,config,'followup-read',result=>result.matches);
      return operation(context,config,'followup-click');
    },
    async submit(context) {
      const config = configuration(context.request), owner = validateOwner(context, config); check(context, config);
      if (attempted.has(owner.key)) throw block('本次发送已尝试，禁止再次发送；请查询原任务。');
      attempted.add(owner.key);
      if (config.platform === 'dola') { await operation(context, config, 'submit-focus'); await key(context, config, 'Enter'); return { clicked: true }; }
      const submitted=await operation(context,config,'submit-click'),approved=context.approvedReferences;
      const authorizationValue={approvedReferenceCount:Array.isArray(approved)?approved.length:-1,requestReferenceCount:context.request.references?.length??0,referenceNames:Array.isArray(approved)?approved.map((reference,index)=>typeof reference.name==='string'&&reference.name.length<=160&&reference.name?reference.name:`reference-${index+1}.png`):[]};
      const requestedDeadline=typeof context.deadline==='string'?Date.parse(context.deadline):context.deadline,latest=requestedDeadline??Infinity,until=Math.min(Date.now()+1500,latest);
      while(Date.now()<until){
        const state=await operation(context,config,'material-authorization-probe',{value:authorizationValue});
        if(state.present){
          if(!state.eligible||state.attempted)return{...submitted,materialAuthorizationConfirmed:false};
          const attempt=await operation(context,config,'material-authorization-confirm',{value:authorizationValue});
          if(!attempt.attempted)return{...submitted,materialAuthorizationConfirmed:false};
          const acknowledgedBy=Math.min(Date.now()+Math.min(stepTimeoutMs,2000),latest);
          while(Date.now()<acknowledgedBy){
            const result=await operation(context,config,'material-authorization-probe',{value:authorizationValue});
            if(!result.present)return{...submitted,materialAuthorizationConfirmed:result.acknowledged===true};
            if(!result.eligible)return{...submitted,materialAuthorizationConfirmed:false};
            await new Promise(resolve=>setTimeout(resolve,40));
          }
          return{...submitted,materialAuthorizationConfirmed:false};
        }
        if(state.pageChanged)return{...submitted,materialAuthorizationConfirmed:false};
        await new Promise(resolve=>setTimeout(resolve,40));
      }
      return{...submitted,materialAuthorizationConfirmed:false};
    },
    async read(context) {
      const config = configuration(context.request);
      let owner;
      try { owner = validateOwner(context, config); check(context, config, { readonly: true }); }
      catch { return { ownerKey: context.owner?.key || '', state: 'scope-changed', reason: '账号页面或任务归属已变化。' }; }
      let observedOwner;
      try {
        const active = await operation(context, config, 'active-scope', {}, true);
        if (active.key && active.key !== owner.key) return { ownerKey: owner.key, state: 'scope-changed', reason: '该账号页面正在处理另一个任务，未导航。' };
        let current = new URL(context.webContents.getURL());
        if (owner.conversationId && current.origin + current.pathname !== new URL(owner.conversationUrl).origin + new URL(owner.conversationUrl).pathname) {
          const target = new URL(owner.conversationUrl);
          if (target.username || target.password || !originsFor(config.platform).includes(target.origin) || target.origin !== new URL(owner.href).origin || target.pathname !== `/chat/${owner.conversationId}`) return { ownerKey: owner.key, state: 'scope-changed' };
          await context.webContents.loadURL(target.href);
          return { ownerKey: owner.key, state: 'waiting', owner };
        }
        let observed = await operation(context, config, 'read', {}, true);
        if (owner.conversationId && observed.conversationId !== owner.conversationId) return { ownerKey: owner.key, state: 'scope-changed' };
        const next = { ...owner };observedOwner=next;
        if (observed.conversationId && observed.userMessageId !== undefined && ['running','failed','confirmation-required','waiting','blocked'].includes(observed.state)) { next.conversationId = observed.conversationId; next.conversationUrl = observed.href; }
        if (observed.userMessageId) next.userMessageId = observed.userMessageId;
        if(observed.followupUserMessageId&&(next.followupIntent||observed.followupAnchorMessageId))next.followupIntent={...(next.followupIntent||{messageId:observed.followupAnchorMessageId,startedAt:new Date().toISOString()}),receivedMessageId:observed.followupUserMessageId};
        if(observed.previewMessageId){
          if(next.resultMessageId&&next.resultMessageId!==observed.previewMessageId)return{ownerKey:owner.key,state:'waiting',owner:next};
          next.resultMessageId=observed.previewMessageId;
          const refreshed=await activateVideoPreview(context,config,next,observed);
          if(!refreshed)return{ownerKey:owner.key,state:'waiting',conversationId:next.conversationId||'',reason:'本次视频预览尚未就绪，保留原任务继续查询。',owner:next};
          observed=refreshed;check(context,config,{readonly:true});
        }
        const candidates = (observed.videos || []).filter(video => {
          let url; try { url = new URL(video.url); } catch { return false; }
          return ['https:','http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192 && !owner.baselineMediaHashes.includes(digest(video.url)) && (!next.resultMessageId || video.messageId === next.resultMessageId);
        });
        const unique = [...new Map(candidates.map(video => [JSON.stringify([video.messageId,video.url]), video])).values()];
        if (unique.length > 1) return { ownerKey: owner.key, state: 'blocked', reason: '本次会话出现多个未能区分的视频，需用户核对。', owner: next };
        if (unique.length === 1) {
          next.resultMessageId=unique[0].messageId;let videoUrl=unique[0].url;
          if(config.platform==='doubao'&&resolveOriginalVideo){
            const result=await resolveOriginalVideo({...context,owner:next,videoUrl});
            let original;try{original=new URL(result?.url);if(original.protocol!=='https:'||original.username||original.password||original.href.length>8192)throw Error();}catch{throw block('本次视频原片地址没有得到确认，未使用其他视频。');}
            videoUrl=original.href;next.resultDownload={method:String(result.method||'').slice(0,80),visualWatermarkVerified:result.visualWatermarkVerified===true};
            if(typeof result.source?.videoId==='string'&&result.source.videoId)next.resultVideoId=result.source.videoId;
          }
          return { ownerKey: owner.key, state: 'succeeded', videoUrl, conversationId: next.conversationId || '', owner: next };
        }
        return { ownerKey: owner.key, state: observed.state || 'waiting', conversationId: next.conversationId || '', reason: observed.reason,...(observed.confirmationMessageId?{confirmationMessageId:observed.confirmationMessageId}:{}), owner: next };
      } catch (cause) { return { ownerKey: owner.key, state: 'blocked',...(observedOwner?{owner:observedOwner}:{}), reason: cause.code === 'CHAT_VIDEO_BLOCKED'||/^(?:DOUBAO_DOWNLOAD_|VIDEO_FALLBACK_)/.test(cause.code||'') ? cause.message : '视频结果查询未确认。' }; }
    },
    async release(context) {
      // Only release our document marker; retain submission tombstones to forbid a second send.
      try { const config = configuration(context.request); const owner = validateOwner(context, config); const { wc } = check({ ...context, signal: undefined }, config, { readonly: true }); await wc.executeJavaScript(`if(window.__owbChatVideoActiveScope===${JSON.stringify(owner.key)})delete window.__owbChatVideoActiveScope;undefined;`); } catch {}
    },
  };
}
