/** Chromium ClientRequest adapter. Electron fetch(manual) cancels at redirects,
 * so redirects are validated synchronously on the native request instead. */
export function createSessionVideoFetch({request,maxBytes=100*1024*1024}={}){
 if(typeof request!=='function')throw new Error('原生视频请求服务不可用。');
 return(accountSession,url,options={})=>new Promise((resolve,reject)=>{
  let target;try{target=new URL(url);if(target.protocol!=='https:'||target.username||target.password)throw Error();}catch{return reject(new Error('视频来源必须是 HTTPS。'));}
  if(options.signal?.aborted)return reject(options.signal.reason??new Error('视频下载已停止。'));
  let client,bodyController,ended=false,resolved=false,received=0,redirects=0;
  const cleanup=()=>options.signal?.removeEventListener('abort',abort);
  const fail=error=>{if(ended)return;ended=true;cleanup();if(resolved)bodyController?.error(error);else reject(error);try{client?.abort();}catch{}};
  const abort=()=>fail(options.signal?.reason??new Error('视频下载已停止。'));
  try{
   client=request({url:target.href,method:'GET',session:accountSession,useSessionCookies:true,credentials:'include',redirect:'manual',headers:options.headers??{}});
   options.signal?.addEventListener('abort',abort,{once:true});
   client.on('error',fail);client.on('abort',()=>{if(!ended)fail(new Error('视频下载已停止。'));});
   client.on('redirect',(_status,method,next)=>{
    try{const parsed=new URL(next);if(++redirects>5||method!=='GET'||parsed.protocol!=='https:'||parsed.username||parsed.password)throw Error();client.followRedirect();}catch{fail(new Error('视频跳转无效或次数过多。'));}
   });
   client.on('response',incoming=>{
    if(ended)return;const length=Number(incoming.headers?.['content-length']?.[0]??0);if(length>maxBytes)return fail(new Error('视频超过100 MB。'));
    const headers=new Headers();for(const[name,values]of Object.entries(incoming.headers??{}))for(const value of Array.isArray(values)?values:[values])headers.append(name,String(value));
    const body=new ReadableStream({
     start(controller){bodyController=controller;
      // Electron requires end/error listeners before data listeners.
      incoming.on('end',()=>{if(ended)return;ended=true;cleanup();controller.close();});
      incoming.on('error',fail);incoming.on('aborted',()=>fail(new Error('视频响应已中断。')));
      incoming.on('data',chunk=>{if(ended)return;received+=chunk.byteLength;if(received>maxBytes)return fail(new Error('视频超过100 MB。'));controller.enqueue(new Uint8Array(chunk.buffer,chunk.byteOffset,chunk.byteLength));});
     },
     cancel(){if(ended)return;ended=true;cleanup();try{client.abort();}catch{}},
    });
    try{const response=new Response(body,{status:incoming.statusCode,statusText:incoming.statusMessage||'',headers});resolved=true;resolve(response);}catch(error){fail(error);}
   });
   client.end();
  }catch(error){fail(error);}
 });
}
