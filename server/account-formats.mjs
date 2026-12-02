/** Independent format codec. Parsing never changes files, browser sessions or login state. */
const LIMITS={bytes:16*1024*1024,accounts:2000,cookies:5000,storage:10000,string:1024*1024};
const COOKIE_NAME=/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const CONTROL=/[\u0000-\u0020\u007f]/;
const AUTH_HTTP_ONLY=new Set('passport_csrf_token_wap_state odin_tt passport_auth_status passport_auth_status_ss passport_mfa_token d_ticket sid_guard uid_tt uid_tt_ss sid_tt sessionid sessionid_ss has_biz_token sid_ucp_v1 ssid_ucp_v1 store-idc store-country-code store-country-code-src'.split(' '));
const DOLA_SECURE=new Set('passport_csrf_token passport_csrf_token_wap_state passport_auth_status_ss passport_mfa_token uid_tt_ss sessionid_ss sid_ucp_v1 ssid_ucp_v1'.split(' '));
const DEFAULT_URLS={doubao:'https://www.doubao.com/chat/',jimeng:'https://jimeng.jianying.com/ai-tool/home',qianwen:'https://www.qianwen.com/',kimi:'https://www.kimi.com/',dola:'https://www.dola.com/chat/',lovart:'https://www.lovart.ai/zh/home',oiioii:'https://www.oiioii.ai/home',chatgpt:'https://chatgpt.com/'};
const own=(value,key)=>Object.hasOwn(value,key);
function invalid(message){throw Object.assign(new Error(message),{status:400});}
function object(value,label){if(!value||typeof value!=='object'||Array.isArray(value))invalid(`${label}必须为对象。`);return value;}
function string(value,label,max=LIMITS.string,fallback=''){const result=value??fallback;if(typeof result!=='string'||result.length>max||result.includes('\u0000'))invalid(`${label}不是有效文本或超过限制。`);return result;}
function clone(value,depth=0,budget={items:0},literalStorage=false){if(depth>15||++budget.items>100000)invalid('文件嵌套过深或字段过多。');if(value===null||typeof value==='boolean')return value;if(typeof value==='string')return string(value,'字段');if(typeof value==='number'){if(!Number.isFinite(value))invalid('字段数值无效。');return value;}if(Array.isArray(value))return value.map(x=>clone(x,depth+1,budget,literalStorage));object(value,'字段');return Object.fromEntries(Object.entries(value).map(([key,item])=>{if(!literalStorage&&['__proto__','prototype','constructor'].includes(key))invalid('文件包含不允许的属性。');return[key,clone(item,depth+1,budget,literalStorage||key==='localStorage')];}));}
function uri(value,label){let parsed;try{parsed=new URL(value);}catch{invalid(`${label}无效。`);}if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)invalid(`${label}仅支持无凭据 HTTP(S) 地址。`);return parsed;}
function platform(value,fallback){const result=string(value,'平台',40,fallback).trim().toLowerCase();if(!/^[a-z][a-z0-9_-]{0,39}$/.test(result))invalid('平台无效，请指定导入平台。');return result;}
function sourceId(value,index){const result=string(value,'来源账号标识',160,`import-account-${index+1}`);if(!result||CONTROL.test(result)||['__proto__','constructor','prototype'].includes(result))invalid('来源账号标识无效。');return result;}
function booleanAliases(cookie,a,b,fallback=false){for(const key of [a,b])if(own(cookie,key)&&typeof cookie[key]!=='boolean')invalid(`Cookie ${key} 必须为布尔值。`);if(own(cookie,a)&&own(cookie,b)&&cookie[a]!==cookie[b])invalid(`Cookie ${a}/${b} 属性冲突。`);return cookie[a]??cookie[b]??fallback;}
function allowedHost(host,account){const base=account.platform==='doubao'?'doubao.com':account.platform==='dola'?'dola.com':new URL(account.url).hostname.toLowerCase();return host===base||host.endsWith(`.${base}`);}
/** Whole-partition is a data scope, never permission to navigate or read a URL. */
export function normalizeStorageOrigin(value,account,{wholePartition=false}={}){
  if(typeof wholePartition!=='boolean')invalid('全分区选项必须为布尔值。');
  if(typeof value!=='string'||!value||value.length>4096||CONTROL.test(value))invalid('localStorage来源无效。');
  const parsed=uri(value,'localStorage来源');
  if(parsed.pathname!=='/'||parsed.search||parsed.hash)invalid('localStorage来源必须是纯HTTP(S) origin。');
  if(!wholePartition&&!allowedHost(parsed.hostname.toLowerCase(),account))invalid('localStorage来源不属于该账号平台。');
  return parsed.origin;
}
function sidExpiration(cookies){const value=cookies.find(c=>c.name==='sid_guard')?.value;if(!value)return undefined;try{const fields=decodeURIComponent(value).split('|');const issued=Number(fields[1]),life=Number(fields[2]);return Number.isFinite(issued)&&issued>0&&Number.isFinite(life)&&life>0&&life<=31622400?issued+life:undefined;}catch{return undefined;}}

export function normalizeCookies(raw,account,{now=Date.now()/1000,requireSession=false,repairDolaMetadata=false,wholePartition=false}={}){
  if(typeof wholePartition!=='boolean')invalid('全分区选项必须为布尔值。');
  if(!Array.isArray(raw)||raw.length>LIMITS.cookies)invalid('Cookie 列表无效或超过 5000 项。');
  const inferred=repairDolaMetadata?sidExpiration(raw):undefined;const identities=new Set();
  const cookies=raw.map((item,index)=>{
    object(item,`第 ${index+1} 项Cookie`);if(typeof item.name!=='string'||typeof item.value!=='string')invalid(`第 ${index+1} 项Cookie名称和值必须为文本。`);const name=string(item.name,'Cookie名称',1024);const value=string(item.value,'Cookie值',65536);if(!name||!COOKIE_NAME.test(name)||CONTROL.test(value)||/[;,]/.test(value))invalid(`第 ${index+1} 项Cookie名称或值无效。`);
    let domain=string(item.domain,'Cookie域',253).toLowerCase();const host=domain.replace(/^\./,'');
    if(!host||host.endsWith('.')||host.includes('..')||!host.split('.').every(label=>label.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))||!wholePartition&&!allowedHost(host,account))invalid(`第 ${index+1} 项Cookie域与平台不匹配。`);
    const path=string(item.path,'Cookie路径',4096,'/');if(!path.startsWith('/')||CONTROL.test(path)||/[?#]/.test(path))invalid('Cookie路径无效。');
    let secure=booleanAliases(item,'secure','isSecure');let httpOnly=booleanAliases(item,'httpOnly','isHttpOnly');let hostOnly=booleanAliases(item,'hostOnly','hostOnly',!domain.startsWith('.'));
    const explicitSession=own(item,'session')||own(item,'isSession');const session=booleanAliases(item,'session','isSession');let expirationDate;
    if(own(item,'expirationDate')){if(typeof item.expirationDate!=='number'||!Number.isFinite(item.expirationDate)||item.expirationDate>1e12)invalid('Cookie有效期必须使用有限的秒数。');if(item.expirationDate>0)expirationDate=item.expirationDate;}
    if(item.expiresUtc!==undefined&&item.expiresUtc!==''){const rawDate=string(item.expiresUtc,'Cookie有效期',100);const parsed=Date.parse(rawDate)/1000;if(!Number.isFinite(parsed)||expirationDate!==undefined&&expirationDate!==parsed)invalid('Cookie有效期无效或冲突。');expirationDate=parsed;}
    if(repairDolaMetadata){secure=DOLA_SECURE.has(name);httpOnly=AUTH_HTTP_ONLY.has(name);if(name==='msToken'&&host==='dola.com'){domain='www.dola.com';hostOnly=true;}expirationDate=inferred;}
    else if(session&&expirationDate!==undefined)invalid('Cookie会话与持久化有效期冲突。');
    if(explicitSession&&!session&&expirationDate===undefined&&!repairDolaMetadata)invalid('持久Cookie缺少有效期。');
    if(!wholePartition&&expirationDate!==undefined&&expirationDate<=now)invalid('Cookie已过期。');
    if(hostOnly&&domain.startsWith('.'))invalid('hostOnly Cookie不能使用点前缀域。');
    let sameSite;if(item.sameSite!==undefined){sameSite=string(item.sameSite,'sameSite',40).trim().toLowerCase().replaceAll('-','_');if(sameSite==='none')sameSite='no_restriction';if(!['unspecified','no_restriction','lax','strict'].includes(sameSite))invalid('Cookie sameSite无效。');}
    if(name.startsWith('__Secure-')&&!secure||name.startsWith('__Host-')&&(!secure||!hostOnly||path!=='/')||sameSite==='no_restriction'&&!secure)invalid('Cookie安全属性不完整。');
    const identity=JSON.stringify([name,domain.replace(/^\./,''),path]);if(identities.has(identity))invalid('Cookie名称、域和路径重复。');identities.add(identity);
    return{name,value,domain,path,secure,httpOnly,hostOnly,session:expirationDate===undefined,...(sameSite?{sameSite}:{}),...(expirationDate===undefined?{}:{expirationDate})};
  });
  if(requireSession&&!cookies.some(c=>['sessionid','sessionid_ss'].includes(c.name)&&c.value))invalid('缺少非空sessionid或sessionid_ss。');
  return cookies;
}

function normalizeAccount(raw,index,options){object(raw,'账号');const id=sourceId(raw.sourceId??raw.id,index);const kind=platform(raw.platform,options.platform??'doubao');const rawUrl=string(raw.url,'账号网址',4096,DEFAULT_URLS[kind]??'');if(!rawUrl)invalid('此平台需要明确的账号网址。');const url=uri(rawUrl,'账号网址').href;const clean=clone(raw);delete clean.cookies;delete clean.localStorage;return{...clean,id,sourceId:id,platform:kind,name:string(raw.name,'账号名称',160).trim(),group:string(raw.group,'账号分组',80),notes:string(raw.notes??raw.remark,'备注',20000),url};}
function normalizeSession(raw,account,options){object(raw,'会话');const localStorage=raw.localStorage??[];if(!Array.isArray(localStorage)||localStorage.length>LIMITS.storage)invalid('localStorage必须是有限数组。');for(const entry of localStorage){object(entry,'localStorage来源');normalizeStorageOrigin(entry.origin,account,options);}return{...clone(raw),cookies:normalizeCookies(raw.cookies??[],account,options),localStorage:clone(localStorage,0,{items:0},true)};}
function normalizeFingerprints(raw,ids){object(raw,'指纹映射');const out={};for(const[id,value]of Object.entries(raw)){if(!ids.has(id))invalid('指纹映射引用不存在的账号。');if(typeof value==='string'){if(!/^[a-f0-9]{64}$/i.test(value))invalid('指纹seed应为32字节十六进制。');out[id]=value;continue;}object(value,'指纹记录');if(value.schemaVersion!==undefined&&value.schemaVersion!==1)invalid('不支持的指纹schemaVersion。');for(const key of ['seed','fingerprintSeed'])if(value[key]!==undefined&&!/^[a-f0-9]{64}$/i.test(value[key]))invalid('指纹seed无效。');out[id]=clone(value);}return out;}
function normalizeBundle(rawAccounts,rawSessions,rawFingerprints,format,version,options){if(!Array.isArray(rawAccounts)||!rawAccounts.length||rawAccounts.length>LIMITS.accounts)invalid('账号列表不能为空且最多2000项。');const accounts=rawAccounts.map((a,i)=>normalizeAccount(a,i,options));const ids=new Set(accounts.map(a=>a.sourceId));if(ids.size!==accounts.length)invalid('账号来源标识重复。');object(rawSessions,'会话映射');for(const key of Object.keys(rawSessions))if(!ids.has(key))invalid('会话映射引用不存在的账号。');const sessions={};for(let i=0;i<accounts.length;i++){const account=accounts[i],source=rawAccounts[i];const data=rawSessions[account.sourceId]??(source.cookies?{cookies:source.cookies,localStorage:source.localStorage??[]}:undefined);if(data)sessions[account.sourceId]=normalizeSession(data,account,options);}return{accounts,sessions,fingerprints:normalizeFingerprints(rawFingerprints,ids),format,version,...(format==='doubao-manager-backup'&&options.wholePartition?{wholePartition:true}:{})};}

function cookieHeader(line,account,options){const pairs=line.trim().replace(/^Cookie\s*:\s*/i,'').split(';').map(x=>x.trim()).filter(Boolean);if(!pairs.length)invalid('Cookie行为空。');const seen=new Set();const raw=pairs.map(pair=>{const index=pair.indexOf('=');if(index<=0)invalid('Cookie行应为名称=值，以分号分隔。');const name=pair.slice(0,index).trim();if(seen.has(name))invalid('Cookie行名称重复。');seen.add(name);return{name,value:pair.slice(index+1).trim(),domain:`.${account.platform}.com`,path:'/',session:true,secure:account.platform==='doubao',httpOnly:AUTH_HTTP_ONLY.has(name)};});if(account.platform!=='doubao'&&account.platform!=='dola')invalid('TXT Cookie仅支持豆包或Dola。');if(account.platform==='doubao')for(const c of raw)if(c.name.startsWith('__Host-')){c.domain='www.doubao.com';c.hostOnly=true;}return normalizeCookies(raw,account,{...options,requireSession:true,repairDolaMetadata:account.platform==='dola'});}

export function parseCSV(input){const rows=[];let row=[],field='',quoted=false,closed=false;for(let i=0;i<input.length;i++){const c=input[i];if(quoted){if(c==='"'&&input[i+1]==='"'){field+='"';i++;}else if(c==='"'){quoted=false;closed=true;}else field+=c;continue;}if(c==='"'){if(field||closed)invalid('CSV引号位置错误。');quoted=true;continue;}if(c===','||c==='\n'||c==='\r'){row.push(field);field='';closed=false;if(c!==','){if(c==='\r'&&input[i+1]==='\n')i++;if(row.some(x=>x!==''))rows.push(row);row=[];}continue;}if(closed)invalid('CSV引号结束后只能出现分隔符。');field+=c;if(field.length>LIMITS.string)invalid('CSV字段过长。');}if(quoted)invalid('CSV引号未闭合。');if(field||row.length){row.push(field);if(row.some(x=>x!==''))rows.push(row);}if(!rows.length)invalid('CSV为空。');if(rows.length>LIMITS.accounts+1)invalid('CSV账号过多。');return rows;}
function fromCSV(text,options){const rows=parseCSV(text);const aliases={账号:'name',名称:'name',平台:'platform',分组:'group',备注:'notes',网址:'url',代理:'proxy',cookie:'cookie',cookies:'cookie',sourceid:'id',sourceId:'id'};const headers=rows.shift().map(h=>{const label=h.trim();return aliases[label]??label;});if(!headers.some(h=>['name','platform','cookie','id'].includes(h))||new Set(headers).size!==headers.length||headers.some(h=>!h||['__proto__','constructor','prototype'].includes(h)))invalid('CSV表头缺失或重复。');const accounts=[],sessions={};for(const [i,row]of rows.entries()){if(row.length!==headers.length)invalid(`CSV第${i+2}行列数不一致。`);const raw=Object.fromEntries(headers.map((h,n)=>[h,row[n]]));const cookie=raw.cookie;delete raw.cookie;if(raw.id==='')delete raw.id;if(raw.platform==='')delete raw.platform;if(raw.url==='')delete raw.url;const account=normalizeAccount(raw,i,options);accounts.push(account);if(cookie)sessions[account.id]={cookies:cookieHeader(cookie,account,options),localStorage:[]};}return normalizeBundle(accounts,sessions,{},'csv',0,options);}

export function parseAccountFile(input,options={}){
  const settings={...options,wholePartition:false,now:options.now??Date.now()/1000};if(!Number.isFinite(settings.now))invalid('校验时间必须为秒数。');
  let value=input;let mode=options.format??'auto';
  if(Buffer.isBuffer(input)){if(input.length>LIMITS.bytes)invalid('文件超过16 MB。');try{value=new TextDecoder('utf-8',{fatal:true}).decode(input);}catch{invalid('文件不是有效UTF-8。');}}
  if(typeof value==='string'){
    if(Buffer.byteLength(value,'utf8')>LIMITS.bytes)invalid('文件超过16 MB。');const text=value.replace(/^\uFEFF/,'');if(!text.trim())invalid('文件为空。');
    if(mode==='auto')mode=/^[\s]*[\[{]/.test(text)?'json':text.split(/\r\n|\r|\n/,1)[0].includes(',')?'csv':'txt';
    if(mode==='txt'){const accounts=[],sessions={};for(const [i,line]of text.split(/\r\n|\r|\n/).entries()){if(!line.trim())continue;const account=normalizeAccount({id:`${options.platform??'dola'}-txt-line-${i+1}`,platform:options.platform??'dola',name:''},accounts.length,settings);try{sessions[account.id]={cookies:cookieHeader(line,account,settings),localStorage:[]};}catch(error){invalid(`TXT第${i+1}行：${error.message}`);}accounts.push(account);}return normalizeBundle(accounts,sessions,{},'txt',2,settings);}
    if(mode==='csv')return fromCSV(text,settings);if(mode!=='json')invalid('导入格式无效。');try{value=JSON.parse(text);}catch{invalid('JSON格式错误。');}
  }else{if(mode!=='auto'&&mode!=='json')invalid('此格式要求文本输入。');value=clone(value);if(Buffer.byteLength(JSON.stringify(value),'utf8')>LIMITS.bytes)invalid('文件超过16 MB。');}
  if(value?.format==='fangyue-cookie-export'){
    if(value.schemaVersion!==1)invalid('不支持的fangyue schemaVersion。');const kind=platform(value.instanceKind);if(options.platform&&kind!==options.platform)invalid('导出平台与所选平台不一致。');
    const account={id:'fangyue-cookie-export',platform:kind,name:value.instanceName??''};const records=value.cookies;
    const repair=kind==='dola'&&Array.isArray(records)&&records.length>0&&records.every(c=>c?.isSession===true&&c.isSecure!==true&&c.isHttpOnly!==true&&!String(c.expiresUtc??'').trim()&&c.secure===undefined&&c.httpOnly===undefined&&c.expirationDate===undefined);
    return normalizeBundle([account],{[account.id]:{cookies:records,localStorage:[]}}, {},'fangyue-cookie-export',1,{...settings,requireSession:true,repairDolaMetadata:repair});
  }
  if(value?.format==='doubao-manager-backup'){
    if(![2,3].includes(value.version))invalid('仅支持原版备份version 2或3。');return normalizeBundle(value.accounts,value.sessions??{},value.version===3?value.fingerprints??{}:{},value.format,value.version,{...settings,wholePartition:true});
  }
  if(value?.format)invalid('未知账号文件格式。');
  const cookieArray=Array.isArray(value)&&value.some(x=>x&&own(x,'name')&&own(x,'value'));
  if(cookieArray||Array.isArray(value?.cookies)&&!value.platform&&!value.id){const account={id:options.sourceIdPrefix??'cookie-json',platform:options.platform??'doubao',name:value.instanceName??''};return normalizeBundle([account],{[account.id]:{cookies:cookieArray?value:value.cookies,localStorage:[]}}, {},'cookie-json',2,{...settings,requireSession:true});}
  const accounts=Array.isArray(value)?value:Array.isArray(value?.accounts)?value.accounts:value&&typeof value==='object'&&('platform'in value||'name'in value||'id'in value)?[value]:null;
  if(!accounts)invalid('JSON不包含可识别账号列表。');return normalizeBundle(accounts,{}, {},'json',0,settings);
}

export function encodeOriginalBackup(normalized,{asString=false,...options}={}){
  object(normalized,'规范账号数据');const result=normalizeBundle(normalized.accounts,normalized.sessions??{},normalized.fingerprints??{},'doubao-manager-backup',3,{...options,wholePartition:true,now:options.now??Date.now()/1000});
  const output={format:'doubao-manager-backup',version:3,accounts:result.accounts.map(a=>{const item={...a,id:a.sourceId};delete item.sourceId;return item;}),sessions:result.sessions,fingerprints:result.fingerprints};return asString?JSON.stringify(output,null,2):output;
}
