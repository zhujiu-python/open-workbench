import { setTimeout as pause } from 'node:timers/promises';

const MAX_JSON=1024*1024;
const MAX_VIDEO=50*1024*1024;
const headers = provider => provider.apiKey?{Authorization:`Bearer ${provider.apiKey}`} : {};
async function bytes(response,limit) { const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>limit){await response.body.cancel().catch(()=>{});throw new Error(`视频响应超过本地限制（${Math.floor(limit/1024/1024)} MB）。`);}chunks.push(chunk);}return Buffer.concat(chunks); }
async function json(response) { let value;try{value=JSON.parse((await bytes(response,MAX_JSON)).toString('utf8'));}catch(error){throw new Error(`视频服务未返回有效任务JSON：${error.message}`);}if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('视频任务响应格式无效。');return value; }
async function request(provider,suffix,signal,options={}) {const response=await fetch(`${provider.baseUrl.replace(/\/$/,'')}/videos${suffix}`,{...options,headers:{...headers(provider),...options.headers},signal,redirect:'error'});if(!response.ok)throw new Error(`视频服务返回 HTTP ${response.status}；保留远端任务标识，可核对后恢复查询。`);return response;}
function resultUrl(payload) { const candidate=payload.video_url??payload.url??payload.data?.video_url??payload.data?.url??payload.data?.[0]?.url;if(candidate===undefined)return'';if(typeof candidate!=='string')throw new Error('视频结果网址无效。');const parsed=new URL(candidate);if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error('视频服务返回了不支持的结果网址。');return parsed.href; }
function metadata(payload,expectedId) {const remoteId=payload.id??payload.data?.id;if(typeof remoteId!=='string'||!remoteId||remoteId.length>500)throw new Error('视频服务未返回有效任务标识；请在平台核对是否已创建，不能自动重试。');if(expectedId&&remoteId!==expectedId)throw new Error('视频查询响应的任务标识不匹配。');const rawStatus=payload.status??payload.data?.status;const remoteStatus=typeof rawStatus==='string'?rawStatus.slice(0,100):'unknown';const rawProgress=payload.progress??payload.data?.progress;return {remoteId,remoteStatus,...(Number.isFinite(rawProgress)?{remoteProgress:Math.max(0,Math.min(100,rawProgress))}:{})};}

export async function runOpenAIVideo({task,provider,signal,onMetadata,onSubmitting,onResult,pollIntervalMs=2000}) {
  let payload;
  if(task.remoteId) payload=await json(await request(provider,`/${encodeURIComponent(task.remoteId)}`,signal));
  else {
    await onSubmitting();
    const form=new FormData();form.set('model',provider.model);form.set('prompt',task.prompt);form.set('seconds',String(task.videoSeconds??provider.videoSeconds??4));form.set('size',task.videoSize??provider.videoSize??'1280x720');
    payload=await json(await request(provider,'',signal,{method:'POST',body:form}));
  }
  let remoteId=task.remoteId;
  for(;;){
    const meta=metadata(payload,remoteId);remoteId=meta.remoteId;await onMetadata(meta);
    if(signal.aborted)throw signal.reason??new Error('已停止本地查询。');
    if(!['queued','in_progress','completed','failed'].includes(meta.remoteStatus))throw new Error('视频服务返回未知状态；已保留远端标识，请在平台核对原任务。');
    if(meta.remoteStatus==='failed')throw new Error(`远端视频任务失败：${String(payload.error?.message??payload.data?.error?.message??'服务未提供原因').slice(0,300)}`);
    if(meta.remoteStatus==='completed'){
      const url=resultUrl(payload);if(url)return url;
      const response=await request(provider,`/${encodeURIComponent(remoteId)}/content`,signal);
      if((response.headers.get('content-type')??'').includes('json')){const value=await json(response);const link=resultUrl(value);if(!link)throw new Error('视频内容响应缺少有效网址。');return link;}
      const contentType=(response.headers.get('content-type')??'video/mp4').split(';')[0];if(!['video/mp4','video/webm','application/octet-stream'].includes(contentType))throw new Error('视频内容不是支持的MP4/WebM文件。');
      const video=await bytes(response,MAX_VIDEO);if(!video.length)throw new Error('视频内容为空。');if(signal.aborted)throw signal.reason??new Error('已停止本地查询。');
      return await onResult({name:`视频-${task.id.slice(0,8)}.${contentType==='video/webm'?'webm':'mp4'}`,mime:contentType==='application/octet-stream'?'video/mp4':contentType,base64:video.toString('base64'),projectId:task.projectId});
    }
    await pause(pollIntervalMs,undefined,{signal});
    payload=await json(await request(provider,`/${encodeURIComponent(remoteId)}`,signal));
  }
}
