import {setTimeout as pause} from 'node:timers/promises';

const DOLA_PATHS=new Set(['/alice/user/config/pull','/alice/profile/self','/alice/profile/self_brief','/im/chain/recent_conv']);
const ORIGINS={dola:['https://www.dola.com','https://dola.com'],doubao:['https://www.doubao.com']};
const output=(status,reason)=>({verified:status==='verified',status,reason});
function originsFor(platform,testOrigins){if(!ORIGINS[platform])return null;if(testOrigins===undefined)return ORIGINS[platform];if(!Array.isArray(testOrigins)||!testOrigins.length||testOrigins.length>4)throw new Error('合成本机来源配置无效。');return testOrigins.map(raw=>{const url=new URL(raw);if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.origin!==raw||url.username||url.password)throw new Error('测试来源仅允许明确的本机回环origin。');return url.origin;});}
function inspectionScript(origins,platform){return `(()=>{
  const allowed=${JSON.stringify(origins)};if(!allowed.includes(location.origin))return {allowed:false};
  const visible=element=>Boolean(element&&element.getClientRects().length&&getComputedStyle(element).visibility!=='hidden'&&getComputedStyle(element).display!=='none');
  const controls=[...document.querySelectorAll('button,a,[role="button"]')].filter(visible);
  const loginVisible=controls.some(element=>/^(?:登录|立即登录|log\\s?in|sign\\s?in)$/i.test(element.textContent.trim()));
  const hasInput=[...document.querySelectorAll('textarea,input:not([type="hidden"]):not([type="password"]),[contenteditable="true"],[role="textbox"]')].some(element=>visible(element)&&!element.disabled&&element.getAttribute('aria-disabled')!=='true');
  const text=(document.body?.innerText||'').slice(0,100000);
  const regionBlocked=/not available in (?:your|this) (?:country|region)|(?:地区|区域|国家).{0,12}(?:不支持|不可用|限制)|region.{0,20}(?:unavailable|unsupported)/i.test(text);
  const dialogs=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"],[role="alert"]')].filter(visible).map(element=>element.innerText||'').join('\\n');
  const paymentBlocked=/(?:subscription|payment|付费|订阅|余额|额度).{0,20}(?:required|必须|开通|不足|才能)/i.test(dialogs);
  const captcha=[...document.querySelectorAll('iframe[src*="captcha"],[id*="captcha"],[class*="captcha"],[data-testid*="captcha"]')].some(visible)||/verify you are human|人机验证|请输入验证码/i.test(dialogs);
  let identity='unknown';
  if(${JSON.stringify(platform)}==='doubao'){
    const info=window._ROUTER_DATA?.loaderData?.chat_layout?.chat_layout?.accountInfo;const data=info?.data;
    if(data&&typeof data==='object'){
      const identifier=String(data.user_id_str||data.user_id||'');
      if(info.message==='success'&&/^[0-9]*[1-9][0-9]*$/.test(identifier)&&data.is_visitor_account!==true)identity='confirmed';
      else if(data.is_visitor_account===true||data.user_id===0||data.user_id==='0')identity='logged-out';
    }
  }
  return{allowed:true,origin:location.origin,ready:document.readyState==='complete',hasInput,loginVisible,regionBlocked,paymentBlocked,captcha,identity};
})()`;}
async function bounded(action,timeoutMs,signal){return new Promise((resolve,reject)=>{const finish=(error,value)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};const abort=()=>finish(Object.assign(new Error('cancelled'),{code:'CANCELLED'}));const timer=setTimeout(()=>finish(Object.assign(new Error('timeout'),{code:'TIMEOUT'})),timeoutMs);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)return abort();Promise.resolve().then(action).then(value=>finish(null,value),error=>finish(error));});}

/** Independent read-only verifier. It never generates content, clicks login, or bypasses a challenge. */
export async function verifyAccountLogin({account,view,accountSession,signal,timeoutMs=90000,load,testOrigins,onProgress=()=>{}}={}){
  const origins=originsFor(account?.platform,testOrigins);if(!origins)return output('unsupported','unsupported-platform');
  const wc=view?.webContents??view;if(!wc||typeof wc.isDestroyed!=='function'||wc.isDestroyed()||wc.session!==accountSession)throw new Error('登录核验视图不属于指定账号会话。');
  if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw new Error('登录核验超时参数无效。');
  const deadline=Date.now()+timeoutMs;let positive=false,negative=false,observing=false,stable=0;
  const observer=details=>{try{const url=new URL(details.url);if(details.webContentsId!==wc.id||!origins.includes(url.origin)||!DOLA_PATHS.has(url.pathname.replace(/\/$/,'')))return;const entry=Object.entries(details.responseHeaders??{}).find(([key])=>key.toLowerCase()==='x-tt-agw-login');const raw=entry?.[1];const values=(Array.isArray(raw)?raw:[raw]).map(value=>String(value));if(values.includes('0'))negative=true;else if(values.length===1&&values[0]==='1'&&details.statusCode===200)positive=true;}catch{}};
  try{
    if(account.platform==='dola'){accountSession.webRequest.onCompleted({urls:origins.map(origin=>origin+'/*')},observer);observing=true;}
    if(signal?.aborted)return output('cancelled','cancelled');
    if(load)await bounded(load,Math.min(25000,timeoutMs),signal);
    while(Date.now()<deadline){
      if(signal?.aborted)return output('cancelled','cancelled');if(wc.isDestroyed())return output('unverified','view-closed');if(negative)return output('logged-out','first-party-logged-out');
      const remaining=Math.max(1,deadline-Date.now());let dom,cookies;
      try{dom=await bounded(()=>wc.executeJavaScript(inspectionScript(origins,account.platform)),Math.min(2000,remaining),signal);cookies=await bounded(()=>accountSession.cookies.get({url:(origins.includes(dom?.origin)?dom.origin:origins[0])+'/'}),Math.min(2000,Math.max(1,deadline-Date.now())),signal);}catch(cause){if(signal?.aborted)return output('cancelled','cancelled');await pause(Math.min(100,Math.max(1,deadline-Date.now())));continue;}
      if(!dom?.allowed){stable=0;await pause(Math.min(200,Math.max(1,deadline-Date.now())));continue;}
      if(dom.captcha)return output('blocked','captcha-required');if(dom.regionBlocked)return output('blocked','region-restricted');if(dom.paymentBlocked)return output('blocked','payment-required');if(dom.loginVisible||dom.identity==='logged-out')return output('logged-out','login-visible-or-guest');
      const now=Date.now()/1000,sessionCookie=cookies.some(cookie=>['sessionid','sessionid_ss'].includes(cookie.name)&&typeof cookie.value==='string'&&cookie.value.length>0&&(cookie.expirationDate===undefined||cookie.expirationDate>now));
      const evidence=account.platform==='dola'?positive:dom.identity==='confirmed';
      if(dom.ready&&dom.hasInput&&sessionCookie&&evidence){stable++;if(stable>=2)return output('verified','first-party-positive-evidence');}else stable=0;
      onProgress({stage:'verifying',status:'checking'});await pause(Math.min(200,Math.max(1,deadline-Date.now())),undefined,{signal}).catch(()=>{});
    }
    return output('unverified','positive-evidence-missing');
  }catch(cause){return output(signal?.aborted?'cancelled':'unverified',signal?.aborted?'cancelled':'page-load-or-inspection-failed');}
  finally{if(observing)accountSession.webRequest.onCompleted(null);}
}
