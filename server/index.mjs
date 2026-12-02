import http from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, mkdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from './store.mjs';
import * as d from './domain.mjs';
import { TaskQueue } from './queue.mjs';
import { createMediaTools } from './media-tools.mjs';
import { createBoardStore } from './boards.mjs';
import { createAccountTransfer } from './account-transfer.mjs';
import { createCanvasChannel } from './canvas-channel.mjs';
import { imageMime, fetchImage, fetchMediaBytes } from './image-bytes.mjs';
import { fetchVideo, videoMime } from './video-bytes.mjs';
import { audioMime } from './audio-bytes.mjs';
import { normalizeCanvasClipboard } from './canvas-clipboard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../public');
const MAX_UPLOAD = 100 * 1024 * 1024;
const MAX_BODY = 140 * 1024 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const FILE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif':'.avif','image/bmp':'.bmp','video/mp4': '.mp4', 'video/webm': '.webm','video/quicktime':'.mov','video/x-m4v':'.m4v', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/ogg': '.ogg','audio/mp4':'.m4a','audio/aac':'.aac','audio/flac':'.flac', 'text/plain': '.txt', 'application/json': '.json', 'application/octet-stream': '.bin' };

function json(response, value, status = 200) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); }
async function body(request) {
  if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) d.fail('请求需使用 application/json。', 415);
  if (Number(request.headers['content-length'] || 0) > MAX_BODY) d.fail('请求过大，单次最多 140 MB。', 413);
  const chunks = []; let total = 0;
  for await (const chunk of request) { total += chunk.length; if (total > MAX_BODY) d.fail('请求过大，单次最多 140 MB。', 413); chunks.push(chunk); }
  try { return d.object(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { if (error.status) throw error; d.fail('请求不是有效 JSON。'); }
}
function own(data, keys) { return Object.fromEntries(keys.filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]])); }
function normalUpdate(existing, patch, normalize, keys) { const clean = normalize({ ...existing, ...own(patch, keys) }); return { ...existing, ...own(clean, keys), updatedAt: d.now() }; }
function validateProject(state, projectId) { if (projectId) d.find(state.projects, projectId, '关联项目'); }
function canvas(value, shots) {
  d.object(value, '画布'); const positions = {}; const source = d.object(value.positions ?? {}, '画布位置');
  if (Object.keys(source).length > 5000) d.fail('画布节点过多。');
  const keys = new Set(shots.map(s=>s.id));
  for (const [key, point] of Object.entries(source)) { if (!keys.has(key)) continue; d.object(point); if (![point.x,point.y].every(x=>Number.isFinite(x) && Math.abs(x)<=100000)) d.fail('画布坐标无效。'); positions[key] = {x:point.x,y:point.y}; }
  const edges = value.edges ?? []; if (!Array.isArray(edges) || edges.length > 10000) d.fail('画布连接无效。');
  const seenEdges = new Set();
  const cleanEdges = edges.map(edge => {
    d.object(edge);
    if (!keys.has(edge.from) || !keys.has(edge.to) || edge.from === edge.to) d.fail('画布连接的分镜不存在或为自身。');
    const identity = `${edge.from}\u0000${edge.to}`;
    if (seenEdges.has(identity)) d.fail('画布中存在重复连接。');
    seenEdges.add(identity);
    return {from:edge.from,to:edge.to};
  });
  const outgoing = new Map([...keys].map(key=>[key,[]]));
  const incoming = new Map([...keys].map(key=>[key,0]));
  for (const edge of cleanEdges) { outgoing.get(edge.from).push(edge.to); incoming.set(edge.to,incoming.get(edge.to)+1); }
  const ready = [...keys].filter(key=>incoming.get(key)===0);
  let visited=0;
  for (let offset=0;offset<ready.length;offset++) { const key=ready[offset]; visited++; for(const to of outgoing.get(key)){incoming.set(to,incoming.get(to)-1);if(incoming.get(to)===0)ready.push(to);} }
  if (visited!==keys.size) d.fail('画布连接不能形成有向环。');
  const viewport = value.viewport ?? {x:0,y:0,zoom:1}; d.object(viewport); if (![viewport.x,viewport.y].every(x=>Number.isFinite(x)&&Math.abs(x)<=100000) || !Number.isFinite(viewport.zoom) || viewport.zoom<0.1 || viewport.zoom>4) d.fail('画布视口无效。');
  return {positions,edges:cleanEdges,viewport:{x:viewport.x,y:viewport.y,zoom:viewport.zoom}};
}
function base64(data) {
  const source = d.text(data, '文件内容', MAX_BODY, true), padding = source.indexOf('=');
  if (source.length % 4 || /[^A-Za-z0-9+/=]/.test(source) || padding !== -1 && (padding < source.length - 2 || !/^={1,2}$/.test(source.slice(padding)))) d.fail('文件 Base64 编码无效。');
  const bytes = Buffer.from(source,'base64'); if (!bytes.length || bytes.length>MAX_UPLOAD) d.fail('文件必须大于 0 字节且不超过 100 MB。',413); return bytes;
}
const mimeFor = (mime) => Object.hasOwn(FILE_TYPES,mime) ? mime : 'application/octet-stream';

async function streamMedia(request,response,filename,mime) {
  const info=await stat(filename);if(!info.isFile())d.fail('本地素材文件不存在。',404);
  let start=0,end=info.size-1,status=200;
  if(request.headers.range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
    if(!match||!match[1]&&!match[2]){response.writeHead(416,{'Content-Range':`bytes */${info.size}`});return response.end();}
    if(match[1]){start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),end):end;}else{const suffix=Number(match[2]);start=Math.max(0,info.size-suffix);}
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=info.size){response.writeHead(416,{'Content-Range':`bytes */${info.size}`});return response.end();}status=206;
  }
  const inline=/^(?:image\/(?:png|jpeg|webp|gif|avif|bmp)|video\/(?:mp4|webm|quicktime|x-m4v)|audio\/(?:mpeg|wav|ogg|mp4|aac|flac))$/.test(mime);
  response.writeHead(status,{'Content-Type':inline?mime:'application/octet-stream','X-Content-Type-Options':'nosniff','Content-Length':Math.max(0,end-start+1),'Accept-Ranges':'bytes',...(inline?{}:{'Content-Disposition':'attachment'}),...(status===206?{'Content-Range':`bytes ${start}-${end}/${info.size}`}:{})});
  if(request.method==='HEAD'||!info.size)return response.end();
  const stream=createReadStream(filename,{start,end});stream.on('error',()=>response.destroy());response.on('close',()=>stream.destroy());stream.pipe(response);
}

export async function createWorkbenchServer({ dataDir = path.resolve(HERE,'../data'), desktop, host = '127.0.0.1', port = 4318, videoPollIntervalMs = 2000 } = {}) {
  if (!['127.0.0.1','localhost','::1'].includes(host)) throw new Error('工作台只允许绑定本机回环地址。');
  const store = await new Store(dataDir).initialize();
  await desktop?.configureAccountStateUpdates?.(async marker=>{
    d.object(marker,'账号冷却状态');
    const accountId=d.text(marker.accountId,'账号标识',100,true),labels={QUOTA_EXHAUSTED:'额度用尽',NON_GENERATION_RESPONSE:'无用账号 可删除'};
    if(!Object.hasOwn(labels,marker.reason)||!Number.isSafeInteger(marker.until)||marker.until<0||marker.until>Date.now()+48*60*60*1000)d.fail('账号冷却状态无效。');
    if(marker.until<=Date.now())return{saved:false,expired:true};
    return store.update(state=>{const account=d.find(state.accounts,accountId,'账号');account.cooldownMarker={accountId,until:marker.until,reason:marker.reason,label:labels[marker.reason]};account.updatedAt=d.now();return{saved:true};});
  },{getAccounts:()=>store.snapshot().accounts});
  const proxyPreviews=new Map();
  const accountTransfer=desktop?.chooseAccountImportFiles?createAccountTransfer({store,desktop}):null;
  const withAccountMutation=(ids,operation,options)=>ids.length&&desktop?.withAccountChanges?desktop.withAccountChanges(ids,operation,options):operation();
  const uploadDir = path.join(store.directory,'uploads'); await mkdir(uploadDir,{recursive:true});
  async function saveUpload(data,{signal}={}) {
    const check=()=>{if(signal?.aborted)throw Object.assign(new Error('已停止接收视频结果，未发布素材。'),{code:'GENERATED_VIDEO_CANCELLED'});};check();
    d.object(data); const bytes = base64(data.base64); const mime = mimeFor(d.text(data.mime || 'application/octet-stream','MIME类型',100));
    const item = d.asset({ name:data.name, type:mime.startsWith('image/')?'image':mime.startsWith('video/')?'video':mime.startsWith('audio/')?'audio':mime.startsWith('text/')?'text':'file', projectId:data.projectId,origin:data.origin });
    validateProject(store.state,item.projectId);
    item.storageFilename = `${item.id}${FILE_TYPES[mime]}`; item.mime = mime; item.size = bytes.length; item.url = `/media/${item.id}`;
    await writeFile(path.join(uploadDir,item.storageFilename),bytes,{mode:0o600});
    try { await store.update(state=>{check();return state.assets.push(item);}); } catch(error) { await unlink(path.join(uploadDir,item.storageFilename)).catch(()=>{}); throw error; }
    return publicAsset(item);
  }
  const queue = new TaskQueue(store,saveUpload,{videoPollIntervalMs});
  const media = createMediaTools({store,saveUpload,dataDir:store.directory});
  const boards = await createBoardStore(store.directory);
  const unavailableSecrets=async()=>{throw new Error('模型渠道密钥需要桌面系统加密支持。');};
  const resolveCanvasReference=async(ref,{signal,account}={})=>{
      const local=store.state.assets.find(asset=>asset.id===ref.resourceId&&asset.storageFilename);
      if(local){const bytes=await readFile(path.join(uploadDir,path.basename(local.storageFilename)));if(bytes.length>20*1024*1024)d.fail('参考图超过20 MB。');const mime=imageMime(bytes);return{dataUrl:`data:${mime};base64,${bytes.toString('base64')}`,mime};}
      if(ref.url?.startsWith('file:')){if(!desktop?.readCanvasImageReference)d.fail('本地参考图需要桌面确认。');const value=await desktop.readCanvasImageReference(ref.url,{signal});return{dataUrl:`data:${value.mime};base64,${value.base64}`,mime:value.mime};}
      const fetchRequest=account&&desktop?.fetchAccountMedia?(url,options)=>desktop.fetchAccountMedia(url,options,{account}):desktop?.fetchChannel??globalThis.fetch;
      const value=await fetchImage(ref.url,{signal,fetchRequest});return{dataUrl:`data:${value.mime};base64,${value.bytes.toString('base64')}`,mime:value.mime};
  };
  function canvasMediaSource(raw){const source=d.object(raw,'素材来源');return{resourceId:d.text(source.resourceId,'素材标识',200),url:d.text(source.url,'素材地址',8192)};}
  async function canvasExportBytes(source,name){
    const asset=store.state.assets.find(item=>item.id===source.resourceId&&item.storageFilename);
    if(!asset&&source.url.startsWith('file:')){if(!desktop?.readCanvasMediaFile)d.fail('本地素材读取需要桌面确认。',409);return desktop.readCanvasMediaFile(source.url);}
    let bytes;if(asset){const filename=path.join(uploadDir,path.basename(asset.storageFilename));if((await stat(filename)).size>MAX_UPLOAD)d.fail('素材超过100 MB。',413);bytes=await readFile(filename);}else bytes=(await fetchMediaBytes(source.url,{limit:MAX_UPLOAD,fetchRequest:desktop?.fetchChannel??globalThis.fetch,accept:'image/*,video/*'})).bytes;
    if(bytes.length>MAX_UPLOAD)d.fail('素材超过100 MB。',413);let mime;try{mime=imageMime(bytes);}catch{let extension=path.extname(asset?.storageFilename||'');if(!extension)try{extension=path.extname(new URL(source.url).pathname);}catch{}mime=videoMime(bytes,{extension});}return{bytes,mime,name};
  }
  const canvasChannel=await createCanvasChannel({dataDir:store.directory,seal:desktop?.secrets?.seal??unavailableSecrets,unseal:desktop?.secrets?.unseal??unavailableSecrets,fetchRequest:desktop?.fetchChannel??globalThis.fetch,allowLocalResultSources:true,
    resolveReference:resolveCanvasReference,
    saveResult:async result=>{
      const value=result.base64?{bytes:Buffer.from(result.base64,'base64')}:await fetchImage(result.url,{signal:result.signal,limit:MAX_UPLOAD,fetchRequest:desktop?.fetchChannel??globalThis.fetch});
      if(value.bytes.length>MAX_UPLOAD)d.fail('生成图片超过100 MB。');const mime=imageMime(value.bytes);
      const asset=await saveUpload({name:`生成图片-${result.requestId}-${result.index+1}`,mime,base64:value.bytes.toString('base64'),origin:'canvas-generation'});
      // The trusted media route remains valid across fresh launches via resourceId.
      return asset.source;
    },
  });
  desktop?.configureCanvasVideoMedia?.({resolveReference:resolveCanvasReference,saveResult:async result=>{
    if(!desktop.fetchAccountMedia)d.fail('视频素材下载需要所选账号的桌面会话。',409);
    const value=await fetchVideo(result.url,{signal:result.signal,limit:MAX_UPLOAD,fetchRequest:(url,options)=>desktop.fetchAccountMedia(url,options,{account:result.account})});
    if(result.signal?.aborted)throw new Error('已停止接收视频结果。');
    const needsProcessing=result.account?.platform==='dola'&&result.generationMode==='chat';
    if(needsProcessing&&typeof desktop.prepareGeneratedVideo!=='function')d.fail('Dola 生成结果的本地视频处理服务不可用，尚未发布素材。',409);
    const prepared=needsProcessing?await desktop.prepareGeneratedVideo({...value,url:result.url,account:result.account,generationMode:result.generationMode,signal:result.signal}):value;
    let committed=false;try{
      if(result.signal?.aborted)throw new Error('已停止接收视频结果。');
      const asset=await saveUpload({name:`生成视频-${result.requestId}`,mime:prepared.mime,base64:prepared.bytes.toString('base64'),origin:'canvas-generation'},{signal:result.signal});committed=true;return asset.source;
    }finally{await prepared.release?.({committed});}
  }});
  const generationLocks=new Map();
  async function ownedGeneration(input){
    try{return{kind:'channel',job:await canvasChannel.status(input)};}catch(error){if(error.status!==404)throw error;}
    if(desktop?.canvasVideoAction)return{kind:'video',job:await desktop.canvasVideoAction('peek',input)};
    d.fail('该任务不属于当前画布节点。',404);
  }
  async function submitGeneration(input){
    const scope=JSON.stringify(['canvasId','nodeId','requestId'].map(key=>input[key])),previous=generationLocks.get(scope)??Promise.resolve();
    const operation=previous.catch(()=>{}).then(async()=>{
      const kind=(input.kind??input.mode)==='video'?'video':'channel';let existing;
      try{existing=await ownedGeneration(input);}catch(error){if(error.status!==404)throw error;}
      if(existing&&existing.kind!==kind)d.fail('相同请求标识已用于另一种生成类型，请先查询原任务。',409);
      if(kind==='video'){if(!desktop?.canvasVideoAction)d.fail('视频生成需要桌面版本。',409);return desktop.canvasVideoAction('submit',input);}
      return canvasChannel.submit(input);
    });
    generationLocks.set(scope,operation);try{return await operation;}finally{if(generationLocks.get(scope)===operation)generationLocks.delete(scope);}
  }
  function publicAsset({storageFilename,...item}) { return storageFilename?{...item,source:{url:pathToFileURL(path.join(uploadDir,path.basename(storageFilename))).href,preview:'',resourceId:item.id}}:item; }
  function stateView() { const state = d.publicState(store.snapshot()); state.assets = state.assets.map(publicAsset); return state; }
  async function backup() {
    const data = stateView(); delete data.revision;
    data.exportedAt = d.now(); data.format = 'open-workbench';
    let total = 0;
    for (const item of data.assets) {
      const internal = store.state.assets.find(a=>a.id===item.id);
      if (internal.storageFilename) { const bytes=await readFile(path.join(uploadDir,path.basename(internal.storageFilename))); total+=bytes.length; if(total>MAX_UPLOAD) d.fail('备份附件合计超过 100 MB，请单独备份 data 目录。',413); item.file={mime:internal.mime,base64:bytes.toString('base64')}; }
    }
    return data;
  }
  async function importBackup(raw) {
    d.object(raw,'备份'); if (raw.version!==1 || (raw.format && raw.format!=='open-workbench')) d.fail('不支持的备份版本或格式。');
    for (const key of ['projects','accounts','prompts','providers','tasks','assets']) if (!Array.isArray(raw[key]) || raw[key].length>10000) d.fail(`备份的 ${key} 字段无效。`);
    const used = new Set(['projects','accounts','prompts','providers','tasks','assets'].flatMap(key=>store.state[key].flatMap(item=>[item.id,...(item.shots??[]).map(s=>s.id)])));
    const mapping = new Map(); const seen = new Set();
    function newId(old) { const input=d.text(old,'备份记录标识',100,true); if(seen.has(input))d.fail('备份中存在重复标识。'); seen.add(input); const result=used.has(input)||['__proto__','constructor','prototype'].includes(input)||!/^[a-zA-Z0-9_-]+$/.test(input)?d.id():input; used.add(result); mapping.set(input,result); return result; }
    const incoming = {projects:[],accounts:[],prompts:[],providers:[],tasks:[],assets:[]};
    for(const value of raw.projects) { const item=d.project(value); item.id=newId(value.id); if(!Array.isArray(value.shots)||value.shots.length>5000)d.fail('备份分镜无效。'); item.shots=value.shots.map(s=>{const shot=d.shot(s); shot.id=newId(s.id); shot.result=d.text(s.result,'分镜结果',1000000); shot.status=shot.result?'completed':'draft'; return shot;}); incoming.projects.push(item); }
    for(const [collection,normalizer] of [['accounts',d.account],['prompts',d.prompt],['providers',d.provider]]) for(const value of raw[collection]) { const item=normalizer({...value,...(collection==='providers'?{apiKey:''}:{})}); item.id=newId(value.id); incoming[collection].push(item); }
    const merged={...store.snapshot(),projects:[...store.state.projects,...incoming.projects],accounts:[...store.state.accounts,...incoming.accounts],providers:[...store.state.providers,...incoming.providers]};
    for(let i=0;i<raw.projects.length;i++) if(raw.projects[i].canvas) { const c=structuredClone(raw.projects[i].canvas); c.positions=Object.fromEntries(Object.entries(c.positions??{}).map(([k,v])=>[mapping.get(k)??k,v])); c.edges=(c.edges??[]).map(e=>({from:mapping.get(e.from)??e.from,to:mapping.get(e.to)??e.to})); incoming.projects[i].canvas=canvas(c,incoming.projects[i].shots); }
    for(const value of raw.tasks) {
      const mode=d.choice(value.mode,['manual','api'],'manual');
      const providerId=mapping.get(value.providerId)||value.providerId;
      const item=d.task({...value,mode:mode==='api'&&!providerId?'manual':mode,projectId:mapping.get(value.projectId)||value.projectId,shotId:mapping.get(value.shotId)||value.shotId,providerId,accountId:mapping.get(value.accountId)||value.accountId},merged);
      item.mode=mode;item.id=newId(value.id);item.status=d.choice(value.status,['pending','queued','running','awaiting','completed','cancelled','failed'],'pending');
      if(['running','queued'].includes(item.status)){item.status='failed';item.error='由备份恢复的运行任务不会自动重发，请确认平台结果后重试。';}
      else if(mode==='api'&&!providerId&&item.status==='pending'){item.status='failed';item.error='关联模型服务不存在，请重新建任务。';}
      else item.error=d.text(value.error,'任务错误',1000);
      item.result=d.text(value.result,'任务结果',1000000);incoming.tasks.push(item);
      if(item.kind==='video'){
        item.remoteId=d.text(value.remoteId,'远端视频标识',500);item.remoteStatus=d.text(value.remoteStatus,'远端视频状态',100);item.remoteSubmissionStarted=Boolean(value.remoteSubmissionStarted||item.remoteId);
        item.remoteBaseUrl=value.remoteBaseUrl?d.url(value.remoteBaseUrl).replace(/\/$/,''):'';
        if(Number.isFinite(value.remoteProgress))item.remoteProgress=Math.max(0,Math.min(100,value.remoteProgress));
      }
    }
    const staged=[];let fileBytes=0;
    for(const value of raw.assets) { const item=d.asset({...value,projectId:mapping.get(value.projectId)||value.projectId,url:value.file?'':value.url}); item.id=newId(value.id); validateProject(merged,item.projectId); if(value.file){d.object(value.file);const bytes=base64(value.file.base64);fileBytes+=bytes.length;if(fileBytes>MAX_UPLOAD)d.fail('备份附件合计超过100 MB。',413);item.mime=mimeFor(value.file.mime);item.storageFilename=`${item.id}${FILE_TYPES[item.mime]}`;item.size=bytes.length;item.url=`/media/${item.id}`;staged.push({item,bytes});} incoming.assets.push(item); }
    for(const item of incoming.assets) if(item.url.startsWith('/media/')) { const original=item.url.slice(7); if(mapping.has(original)) item.url=`/media/${mapping.get(original)}`; }
    for(const item of incoming.tasks) if(item.result.startsWith('/media/')&&mapping.has(item.result.slice(7)))item.result=`/media/${mapping.get(item.result.slice(7))}`;
    for(const p of incoming.projects)for(const s of p.shots)if(s.result.startsWith('/media/')&&mapping.has(s.result.slice(7)))s.result=`/media/${mapping.get(s.result.slice(7))}`;
    const written=[];
    try { for(const {item,bytes}of staged){const filename=path.join(uploadDir,item.storageFilename);await writeFile(filename,bytes,{flag:'wx',mode:0o600});written.push(filename);} await store.update(state=>{for(const key of Object.keys(incoming))state[key].push(...incoming[key]);}); }
    catch(error){await Promise.all(written.map(f=>unlink(f).catch(()=>{})));throw error;}
    return { imported:Object.fromEntries(Object.entries(incoming).map(([k,v])=>[k,v.length])) };
  }
  const server = http.createServer(async (request,response)=>{
    response.setHeader('X-Content-Type-Options','nosniff'); response.setHeader('Referrer-Policy','no-referrer'); response.setHeader('Cache-Control','no-store');
    response.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; media-src 'self' blob: https: http:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const currentPort=server.address()?.port;
      const hosts=new Set([`127.0.0.1:${currentPort}`,`localhost:${currentPort}`,`[::1]:${currentPort}`]);
      if(!hosts.has(request.headers.host)) d.fail('不允许的主机地址。',403);
      if(request.headers.origin) { let source;try{source=new URL(request.headers.origin);}catch{d.fail('不允许的来源。',403);}if(source.protocol!=='http:'||!hosts.has(source.host))d.fail('不允许跨站访问本机工作台。',403); }
      if(request.headers['sec-fetch-site']==='cross-site')d.fail('不允许跨站请求。',403);
      const target=new URL(request.url,`http://127.0.0.1:${currentPort}`); const segments=target.pathname.split('/').filter(Boolean).map(decodeURIComponent); const method=request.method;
      if(segments[0]==='api') {
        const [,collection,key,sub,subkey]=segments;
        if(method==='GET'&&collection==='health')return json(response,{ok:true,version:1});
        if(method==='GET'&&collection==='state')return json(response,stateView());
        if(collection==='canvas'){
          if(key==='channel'&&method==='GET')return json(response,canvasChannel.context());
          if(key==='channel'&&method==='POST')return json(response,await canvasChannel.save(await body(request)));
          if(key==='export'&&method==='POST'&&!sub){if(!desktop?.exportCanvasDocument)d.fail('画布原生导出需要桌面版本。',409);const data=await body(request),value=boards.exportFile(d.text(data.canvasId,'画布标识',80,true));return json(response,await desktop.exportCanvasDocument({value,name:value.canvas.title}));}
          if(key==='clipboard'&&sub==='write'&&method==='POST'){if(!desktop?.writeCanvasClipboard)d.fail('系统剪贴板需要桌面版本。',409);const data=await body(request);return json(response,await desktop.writeCanvasClipboard(data.text));}
          if(key==='clipboard'&&sub==='read'&&method==='POST'){
            await body(request);if(!desktop?.readCanvasClipboard)d.fail('系统剪贴板需要桌面版本。',409);const value=await desktop.readCanvasClipboard();
            if(value.image){const bytes=base64(value.image.base64),mime=imageMime(bytes);const asset=await saveUpload({name:'粘贴图片.png',mime,base64:bytes.toString('base64'),origin:'canvas-local'});return json(response,{asset});}
            return json(response,normalizeCanvasClipboard(value.text??''));
          }
          if(key==='media'&&sub==='save'&&method==='POST'){
            if(!desktop?.saveCanvasMedia)d.fail('图片和视频另存需要桌面版本。',409);
            const data=await body(request);
            if(data.items!==undefined){
              if(!desktop.saveCanvasMediaMany)d.fail('多选另存需要桌面版本。',409);
              if(!Array.isArray(data.items)||!data.items.length||data.items.length>1000)d.fail('请选择1至1000项图片或视频。');
              const ids=new Set(),items=data.items.map((raw,index)=>{d.object(raw,'素材');const id=d.text(raw.id??String(index),'节点标识',80,true);if(ids.has(id))d.fail('不能重复导出同一节点。');ids.add(id);const source=canvasMediaSource(raw.source),name=d.text(raw.name||'素材','素材名称',120),asset=store.state.assets.find(item=>item.id===source.resourceId&&item.storageFilename),url=asset?pathToFileURL(path.join(uploadDir,path.basename(asset.storageFilename))).href:source.url;return{id,name,url,read:()=>canvasExportBytes(source,name)};});
              return json(response,await desktop.saveCanvasMediaMany(items));
            }
            const source=canvasMediaSource(data.source),name=d.text(data.name||'素材','素材名称',160);
            const asset=store.state.assets.find(item=>item.id===source.resourceId&&item.storageFilename);
            if(!asset&&String(source.url??'').startsWith('file:')){if(!desktop.saveCanvasFileMedia)d.fail('本地素材另存需要桌面确认。',409);return json(response,await desktop.saveCanvasFileMedia(source.url,name));}
            return json(response,await desktop.saveCanvasMedia(await canvasExportBytes(source,name)));
          }
          if(key==='video-context'&&method==='GET'){if(!desktop?.canvasVideoAction)d.fail('视频生成需要桌面版本。',409);return json(response,await desktop.canvasVideoAction('context'));}
          if(key==='generations'&&method==='POST'&&!sub){const data=await body(request);const owner=boards.get(data.canvasId);d.find(owner.nodes,data.nodeId,'画布节点');return json(response,await submitGeneration(data),202);}
          if(key==='generations'&&method==='GET'&&sub){const coords=Object.fromEntries(['canvasId','nodeId','requestId'].map(key=>[key,target.searchParams.get(key)]));const input={...coords,...(sub==='by-request'?{}:{taskId:sub})},owned=await ownedGeneration(input);return json(response,owned.kind==='video'?await desktop.canvasVideoAction('status',input):owned.job);}
          if(key==='generations'&&method==='POST'&&sub&&subkey==='cancel'){const input={...await body(request),taskId:sub},owned=await ownedGeneration(input);return json(response,owned.kind==='video'?await desktop.canvasVideoAction('cancel',input):await canvasChannel.cancel(input));}
          d.fail('画布渠道接口不存在。',404);
        }
        if(collection==='library'){
          if(!desktop?.libraryAction)d.fail('本地素材库需要桌面版本。',409);
          try{
            if(method==='GET'&&!key)return json(response,await desktop.libraryAction('list'));
            if(method==='POST'&&key==='import'){
              const data=await body(request);if(!desktop.resolveLibraryFile)d.fail('素材导入需要桌面版本。',409);
              const id=d.text(data.id,'素材标识',200,true),file=await desktop.resolveLibraryFile(id);
              if(file.size>MAX_UPLOAD)d.fail('素材超过100 MB。',413);const bytes=await readFile(file.filename);
              await desktop.resolveLibraryFile(id);if(bytes.length>MAX_UPLOAD)d.fail('素材超过100 MB。',413);
              let mime;try{mime=imageMime(bytes);}catch{try{mime=videoMime(bytes,{extension:path.extname(file.filename)});}catch{mime=audioMime(bytes);}}
              return json(response,await saveUpload({name:path.basename(file.filename),mime,base64:bytes.toString('base64'),origin:'library-import'}),201);
            }
            if(['GET','HEAD'].includes(method)&&key==='content'&&sub){
              const file=await desktop.resolveLibraryFile(sub);let start=0,end=file.size-1,status=200;
              if(request.headers.range){
                const match=/^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
                if(!match||!match[1]&&!match[2]){response.writeHead(416,{'Content-Range':`bytes */${file.size}`});return response.end();}
                if(!match[1])start=Math.max(0,file.size-Number(match[2]));else start=Number(match[1]);
                if(match[1]&&match[2])end=Math.min(end,Number(match[2]));
                if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=file.size){response.writeHead(416,{'Content-Range':`bytes */${file.size}`});return response.end();}status=206;
              }
              const inline=/^(image|audio|video)\//.test(file.mime),headers={'Content-Type':inline?file.mime:'application/octet-stream','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','Content-Length':Math.max(0,end-start+1),...(inline?{}:{'Content-Disposition':'attachment'}),...(status===206?{'Content-Range':`bytes ${start}-${end}/${file.size}`}:{})};
              response.writeHead(status,headers);if(method==='HEAD'||!file.size)return response.end();const stream=createReadStream(file.filename,{start,end});stream.once('error',()=>response.destroy());return stream.pipe(response);
            }
            if(method==='POST'){
              const data=await body(request),actions={'choose-directory':'chooseDirectory','open-folder':'openFolder',open:'open',reveal:'reveal',delete:'remove'};
              if(Object.hasOwn(actions,key))return json(response,await desktop.libraryAction(actions[key],['open','reveal','delete'].includes(key)?d.text(data.id,'文件标识',200,true):undefined));
            }
          }catch(error){if(error.status)throw error;d.fail(error.message||'素材库操作未完成。');}
          d.fail('素材库接口不存在。',404);
        }
        if(collection==='proxy'){
          if(!desktop?.proxyAction)d.fail('账号代理池需要桌面版本。',409);
          try{
            if(method==='GET'&&key==='list')return json(response,await desktop.proxyAction('list'));
            if(method==='GET'&&key==='credentials'&&sub)return json(response,await desktop.proxyAction('credentials',sub));
            if(method==='GET'&&key==='status'&&sub)return json(response,await desktop.proxyAction('status',sub));
            if(method==='POST'){
              const data=await body(request);
              if(key==='save')return json(response,await desktop.proxyAction('save',data));
              if(key==='remove')return json(response,await desktop.proxyAction('remove',d.text(data.id,'代理标识',200,true))??{ok:true});
              if(key==='test')return json(response,await desktop.proxyAction('test',data.ids));
              if(key==='preview'){
                const preview=await desktop.proxyAction('preview',data);proxyPreviews.clear();proxyPreviews.set(preview.token,{input:structuredClone(data),at:Date.now()});return json(response,preview);
              }
              if(key==='apply'){
                const token=d.text(data.token,'分配预览',100,true),preview=proxyPreviews.get(token);proxyPreviews.delete(token);
                if(!preview||Date.now()-preview.at>600000)d.fail('分配预览已失效，请重新预览。');
                const result=await withAccountMutation(preview.input.accountIds,async()=>{const applied=await desktop.proxyAction('apply',token);
                if(!applied.canceled){
                  // A cleared pool binding must not revive an old plain proxy field.
                  const legacy=await store.update(state=>{const changed=[];for(const account of state.accounts)if(preview.input.accountIds.includes(account.id)&&account.proxy){account.proxy='';changed.push({...account});}return changed;});
                  if(legacy.length)await desktop.refreshAccountNetworks?.(legacy);
                }
                return applied;});
                return json(response,result);
              }
            }
          }catch(error){if(error.status)throw error;d.fail(error.message||'代理操作未完成。');}
          d.fail('代理接口不存在。',404);
        }
        if(collection==='desktop') {
          if(method==='GET'&&key==='status')return json(response,desktop?.status?await desktop.status():{available:false});
          if(method==='GET'&&key==='tabs'){if(!desktop?.tabs)d.fail('账号标签需要桌面版本。',409);return json(response,await desktop.tabs());}
          if(method==='GET'&&key==='accounts'&&sub==='import'&&subkey){if(!accountTransfer)d.fail('账号会话导入需要桌面版本。',409);return json(response,accountTransfer.status(subkey));}
          if(method==='POST'){
            const data=await body(request);
            if(key==='reveal-data'){if(!desktop?.revealData)d.fail('此功能需要桌面版本。',409);return json(response,await desktop.revealData()??{ok:true});}
            if(key==='downloads'){if(!desktop?.revealDownloads)d.fail('下载目录需要桌面版本。',409);return json(response,await desktop.revealDownloads());}
            if(key==='restart'){if(!desktop?.restart)d.fail('自动重启需要桌面版本。',409);return json(response,await desktop.restart());}
            if(key==='accounts'&&sub==='backup'){if(!desktop?.exportFullBackup)d.fail('完整登录备份需要桌面版本。',409);return json(response,await desktop.exportFullBackup(store.snapshot().accounts));}
            if(key==='accounts'&&sub==='import'){if(!accountTransfer)d.fail('账号会话导入需要桌面版本。',409);return json(response,await accountTransfer.run(data.operationId));}
            if(key==='accounts'&&sub==='cancel-import'){if(!accountTransfer)d.fail('账号会话导入需要桌面版本。',409);return json(response,accountTransfer.cancel(data.operationId));}
            if(key==='view'){if(!desktop?.setView)d.fail('内嵌网页需要桌面版本。',409);return json(response,await desktop.setView(data)??{ok:true});}
            if(key==='tabs'&&sub&&subkey){if(!desktop?.actionTab)d.fail('账号标签需要桌面版本。',409);return json(response,await desktop.actionTab(sub,subkey));}
            if(key==='tools'&&sub){if(!desktop?.openTool)d.fail('独立工具需要桌面版本。',409);return json(response,await desktop.openTool(sub)??{ok:true});}
            if(key==='window'&&sub){if(!desktop?.windowAction)d.fail('窗口操作需要桌面版本。',409);if(!['minimize','maximize','close','state'].includes(sub))d.fail('无效的窗口操作。');return json(response,await desktop.windowAction(sub)??{ok:true});}
          }
        }
        if(collection==='boards'){
          if(method==='GET'&&key==='export-workspace')return json(response,boards.exportWorkspace());
          if(method==='POST'&&key==='import'){const data=await body(request);return json(response,await boards.importFile(data.file??data.data),201);}
          if(method==='GET'&&key&&sub==='export')return json(response,boards.exportFile(key));
          if(method==='GET')return json(response,key?boards.get(key):boards.list());
          if(method==='POST'&&!key)return json(response,await boards.create(await body(request)),201);
          if(method==='PATCH'&&key)return json(response,await boards.update(key,await body(request)));
          if(method==='DELETE'&&key)return json(response,await boards.remove(key)??{ok:true});
        }
        if(collection==='board-workspace'){
          if(method==='GET')return json(response,boards.getWorkspace());
          if(method==='PATCH')return json(response,await boards.updateWorkspace(await body(request)));
        }
        if(collection==='media'){
          if(method==='GET'&&key==='status')return json(response,await media.status());
          if(method==='GET'&&key==='jobs'&&sub)return json(response,media.getJob(sub));
          if(method==='POST'&&key==='jobs'&&sub&&subkey==='cancel'){await body(request);return json(response,await media.cancel(sub));}
        }
        if(collection==='projects'&&key&&sub==='render'&&method==='POST')return json(response,await media.render(key,await body(request)),202);
        if(collection==='accounts'&&key==='delete-batch'&&method==='POST'){
          const data=await body(request);
          if(!Array.isArray(data.ids)||!data.ids.length||data.ids.length>2000||data.ids.some(id=>typeof id!=='string'||!id||id.length>100)||new Set(data.ids).size!==data.ids.length)d.fail('请选择 1–2000 个不重复的账号。');
          if(!desktop?.prepareAccountRemoval)d.fail('清除登录数据需要桌面版本。',409);
          return json(response,await withAccountMutation(data.ids,()=>store.update(async state=>{
            // Check the whole selection before closing any view or clearing a session.
            const selected=data.ids.map(id=>d.find(state.accounts,id,'账号'));
            const removedIds=[],failedIds=[];let restartRequired=false;
            for(const account of selected){
              if(state.tasks.some(task=>task.accountId===account.id&&['running','queued'].includes(task.status))){failedIds.push(account.id);continue;}
              try{
                const result=await desktop.prepareAccountRemoval(account,{clearData:true});
                if(result?.error||result?.cleared===false){failedIds.push(account.id);restartRequired ||= Boolean(result?.restartRequired||result?.pendingCleanup);continue;}
                restartRequired ||= Boolean(result?.restartRequired);
                removedIds.push(account.id);
              }catch(error){failedIds.push(account.id);restartRequired ||= Boolean(error.restartRequired||error.pendingCleanup);}
            }
            const removed=new Set(removedIds);state.accounts=state.accounts.filter(account=>!removed.has(account.id));
            for(const task of state.tasks)if(removed.has(task.accountId))task.accountId='';
            return{ok:true,removedCount:removedIds.length,failedCount:failedIds.length,removedIds,failedIds,restartRequired,warning:failedIds.length?'部分账号的数据清理未完成，这些账号已保留。':''};
          }),{skipBusy:true}));
        }
        if(method==='GET'&&collection==='export')return json(response,await backup());
        if(method==='POST'&&collection==='import') {const data=await body(request);return json(response,await importBackup(data.data));}
        if(method==='PATCH'&&collection==='settings') {const data=await body(request);return json(response,await store.update(state=>{
          if(Object.hasOwn(data,'concurrency'))state.settings.concurrency=d.integer(data.concurrency,'并发数',1,4,1);
          if(Object.hasOwn(data,'downloadDirectory'))state.settings.downloadDirectory=d.text(data.downloadDirectory,'下载目录',4096);
          if(Object.hasOwn(data,'proxyPool')){
            if(!Array.isArray(data.proxyPool)||data.proxyPool.length>100)d.fail('代理池最多 100 项。');
            const seen=new Set();state.settings.proxyPool=data.proxyPool.map(item=>{d.object(item);const id=d.text(item.id,'代理标识',100,true);if(seen.has(id))d.fail('代理池存在重复标识。');seen.add(id);const url=d.proxy(item.url);if(!url)d.fail('代理地址不能为空。');return{id,name:d.text(item.name,'代理名称',160,true),url};});
          }
          return state.settings;
        }));}
        if(collection==='projects') {
          if(method==='POST'&&!key) {const data=await body(request);return json(response,await store.update(state=>{const item=d.project(data);state.projects.push(item);return item;}),201);}
          if(key&&sub==='export'&&method==='GET') {const item=d.find(store.state.projects,key,'项目');const format=target.searchParams.get('format')||'json';if(format==='json')return json(response,item);if(!['markdown','srt'].includes(format))d.fail('导出格式不支持。');const content=format==='srt'?d.subtitle(item):`# ${item.name}\n\n${item.description}\n\n${item.shots.map((s,i)=>`## ${i+1}. ${s.title}\n\n类型：${s.kind}；时长：${s.duration} 秒\n\n${s.prompt}\n\n${s.negativePrompt?`负面提示词：${s.negativePrompt}\n\n`:''}${s.result?`结果：${s.result}\n`:''}`).join('\n')}`;response.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':`attachment; filename="project-${key}.${format==='srt'?'srt':'md'}"`});return response.end(content);}
          if(key&&sub==='shots') {
            const data=method==='DELETE'?{}:await body(request);
            return json(response,await store.update(state=>{const owner=d.find(state.projects,key,'项目');let result;if(method==='POST'&&!subkey){if(owner.shots.length>=5000)d.fail('单项目最多5000个分镜。');result=d.shot(data);if(Object.hasOwn(data,'result')){result.result=d.text(data.result,'结果',1000000);result.status=result.result?'completed':'draft';}owner.shots.push(result);} else {const item=d.find(owner.shots,subkey,'分镜');if(state.tasks.some(t=>t.shotId===item.id&&['running','queued'].includes(t.status)))d.fail('分镜存在运行任务，请先取消。',409);if(method==='PATCH'){result=normalUpdate(item,data,d.shot,['title','prompt','negativePrompt','kind','duration']);if(Object.hasOwn(data,'result')){result.result=d.text(data.result,'结果',1000000);result.status=result.result?'completed':'draft';}owner.shots[owner.shots.indexOf(item)]=result;}else if(method==='DELETE'){owner.shots=owner.shots.filter(s=>s.id!==subkey);if(owner.canvas){delete owner.canvas.positions[subkey];owner.canvas.edges=owner.canvas.edges.filter(e=>e.from!==subkey&&e.to!==subkey);}for(const t of state.tasks)if(t.shotId===subkey)t.shotId='';result={ok:true};}else d.fail('不支持的请求方法。',405);}owner.updatedAt=d.now();return result;}),method==='POST'?201:200);
          }
          if(key&&method==='PATCH') {const data=await body(request);return json(response,await store.update(state=>{const item=d.find(state.projects,key,'项目');if(Object.hasOwn(data,'name'))item.name=d.text(data.name,'项目名称',160,true);if(Object.hasOwn(data,'description'))item.description=d.text(data.description,'项目说明',20000);if(Object.hasOwn(data,'shots')){if(!Array.isArray(data.shots)||data.shots.length!==item.shots.length)d.fail('分镜重排必须包含全部原有分镜。');const ids=data.shots.map(s=>typeof s==='string'?s:s.id);if(new Set(ids).size!==ids.length)d.fail('重排分镜标识重复。');item.shots=ids.map(s=>d.find(item.shots,s,'分镜'));}if(Object.hasOwn(data,'canvas'))item.canvas=canvas(data.canvas,item.shots);item.updatedAt=d.now();return item;}));}
          if(key&&method==='DELETE')return json(response,await store.update(state=>{d.find(state.projects,key,'项目');if(state.tasks.some(t=>t.projectId===key&&['running','queued'].includes(t.status)))d.fail('项目中存在运行任务，请先取消。',409);state.projects=state.projects.filter(p=>p.id!==key);for(const item of [...state.assets,...state.tasks])if(item.projectId===key){item.projectId='';if('shotId'in item)item.shotId='';}return{ok:true};}));
        }
        const generic={accounts:{normalize:d.account,keys:['name','platform','url','notes','proxy','group','automationEnabled']},prompts:{normalize:d.prompt,keys:['name','category','content','negativePrompt']},providers:{normalize:d.provider,keys:['name','baseUrl','model','kind','apiKey','videoSeconds','videoSize']},assets:{normalize:d.asset,keys:['name','type','url','text','projectId','tags']}};
        if(Object.hasOwn(generic,collection)) {
          if(collection==='accounts'&&key&&sub==='automation'&&method==='POST'){
            const data=await body(request);if(typeof data.enabled!=='boolean')d.fail('enabled 必须是布尔值。');
            return json(response,await store.update(state=>{const account=d.find(state.accounts,key,'账号');account.automationEnabled=data.enabled;account.updatedAt=d.now();return{ok:true,enabled:account.automationEnabled};}));
          }
          if(collection==='accounts'&&key&&sub==='open'&&method==='POST'){await body(request);if(!desktop?.openAccount)d.fail('独立登录会话需要桌面版本，请使用 npm run desktop。',409);return json(response,await desktop.openAccount(d.find(store.state.accounts,key,'会话'))??{ok:true});}
          if(collection==='assets'&&key==='upload'&&method==='POST')return json(response,await saveUpload(await body(request)),201);
          const config=generic[collection];const clean=(item)=>collection==='providers'?{...item,apiKey:'',hasKey:Boolean(item.apiKey)}:collection==='assets'?publicAsset(item):item;
          if(method==='POST'&&!key){const data=await body(request);return json(response,clean(await store.update(state=>{const item=config.normalize(data);if(collection==='assets')validateProject(state,item.projectId);state[collection].push(item);return item;})),201);}
          if(method==='PATCH'&&key){const data=await body(request);return json(response,clean(await store.update(state=>{const old=d.find(state[collection],key);const patch={...data};if(collection==='providers'&&patch.apiKey==='')delete patch.apiKey;const item=normalUpdate(old,patch,config.normalize,config.keys);if(collection==='assets'){validateProject(state,item.projectId);if(old.storageFilename&&item.url!==old.url)d.fail('本地文件的素材网址不可修改。');}state[collection][state[collection].indexOf(old)]=item;return item;})));}
          if(method==='DELETE'&&key){let removed,cleanupOutcome;const result=await withAccountMutation(collection==='accounts'?[key]:[],()=>store.update(async state=>{removed=d.find(state[collection],key);if(collection==='assets'&&removed.storageFilename){const source=`/media/${removed.id}`;const referenced=state.projects.some(p=>p.shots.some(s=>s.result===source))||state.tasks.some(t=>t.result===source)||state.assets.some(a=>a.id!==key&&a.url===source);if(referenced)d.fail('本地素材仍被分镜、任务结果或其他素材引用，请先清除关联结果。',409);}if(['accounts','providers'].includes(collection)){const field=collection==='accounts'?'accountId':'providerId';if(state.tasks.some(t=>t[field]===key&&['running','queued'].includes(t.status)))d.fail('存在关联运行任务，请先取消。',409);for(const t of state.tasks)if(t[field]===key){t[field]='';if(collection==='providers'&&t.mode==='api'&&t.status==='pending'){t.status='failed';t.error='关联模型服务已删除。';}}}if(collection==='accounts'){
            const clear=target.searchParams.get('clearData');
            if(clear!==null&&!['true','false'].includes(clear))d.fail('clearData 必须是 true 或 false。');
            if(clear==='true'&&!desktop?.prepareAccountRemoval)d.fail('清除登录数据需要桌面版本。',409);
            if(desktop?.prepareAccountRemoval){try{cleanupOutcome=await desktop.prepareAccountRemoval(removed,{clearData:clear==='true'});}catch(error){d.fail(`账号资料已保留：${String(error.message).slice(0,300)}`,409);}}
          }
          state[collection]=state[collection].filter(item=>item.id!==key);return{ok:true,...(cleanupOutcome?.restartRequired?{restartRequired:true}:{})};}));if(removed.storageFilename)await unlink(path.join(uploadDir,path.basename(removed.storageFilename))).catch(()=>{});return json(response,result);}
        }
        if(collection==='tasks') {
          if(method==='POST'&&key==='batch'){const data=await body(request);return json(response,await store.update(state=>{const p=d.find(state.projects,data.projectId,'项目');if(data.shotIds!==undefined&&(!Array.isArray(data.shotIds)||new Set(data.shotIds).size!==data.shotIds.length))d.fail('分镜选择无效。');const selected=data.shotIds===undefined?p.shots:data.shotIds.map(s=>d.find(p.shots,s,'分镜'));if(!selected.length)d.fail('请先添加分镜。');const items=selected.map(s=>d.task({...data,shotId:s.id,prompt:s.prompt,kind:s.kind},state));state.tasks.push(...items);return{tasks:items};}),201);}
          if(method==='POST'&&!key){const data=await body(request);return json(response,await store.update(state=>{const item=d.task(data,state);state.tasks.push(item);return item;}),201);}
          if(method==='POST'&&key&&['run','cancel','retry','complete','resume'].includes(sub))return json(response,await queue.action(key,sub,await body(request)));
          if(method==='DELETE'&&key)return json(response,await store.update(state=>{const item=d.find(state.tasks,key,'任务');if(['running','queued'].includes(item.status))d.fail('请先取消运行中的任务。',409);state.tasks=state.tasks.filter(t=>t.id!==key);return{ok:true};}));
        }
        d.fail('接口不存在。',404);
      }
      if(method!=='GET'&&method!=='HEAD')d.fail('不支持的请求方法。',405);
      if(segments[0]==='media'&&segments.length===2){const item=d.find(store.state.assets,segments[1],'素材');if(!item.storageFilename)d.fail('本地素材文件不存在。',404);return await streamMedia(request,response,path.join(uploadDir,path.basename(item.storageFilename)),item.mime);}
      const relative=segments.length?segments.join('/'):'index.html';const filename=path.resolve(PUBLIC,relative);if(!filename.startsWith(PUBLIC+path.sep))d.fail('路径不允许。',403);const info=await stat(filename).catch(()=>null);if(!info?.isFile())d.fail('页面或资源不存在。',404);const bytes=await readFile(filename);response.writeHead(200,{'Content-Type':TYPES[path.extname(filename)]||'application/octet-stream','Content-Length':bytes.length});response.end(method==='HEAD'?undefined:bytes);
    }catch(error){if(response.headersSent){response.destroy();return;}json(response,{error:error.status?error.message:error.code==='ENOENT'?'文件不存在。':'操作失败，请检查本机数据目录与应用日志。'},error.status|| (error.code==='ENOENT'?404:500));}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  const url=`http://${host==='::1'?'[::1]':host}:${server.address().port}`;
  let closed=false;
  let closing;
  return { server,url,store,close(){if(closing)return closing;closed=true;const serverClosed=new Promise(resolve=>server.close(resolve));server.closeAllConnections();closing=(async()=>{const failures=[];for(const operation of [()=>accountTransfer?.close?.(),()=>desktop?.closeCanvasVideo?.(),()=>Promise.allSettled([queue.close(),media.close(),canvasChannel.close()]).then(results=>{for(const result of results)if(result.status==='rejected')failures.push(result.reason);}),()=>boards.close?.(),()=>serverClosed]){try{await operation();}catch(error){failures.push(error);}}if(failures.length)throw new AggregateError(failures,'工作台退出清理未全部完成。');})();return closing;} };
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const workspace=await createWorkbenchServer({dataDir:process.env.OWB_DATA_DIR||process.env.WORKBENCH_DATA_DIR||path.resolve(HERE,'../data'),port:Number(process.env.PORT||4318)});
  console.log(`Open Workbench: ${workspace.url}`);
  const stop=async()=>{await workspace.close();process.exit(0);};process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
