export function imageMime(bytes){
  if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'image/png';
  if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return'image/jpeg';
  if(bytes.length>=6&&/^GIF8[79]a$/.test(bytes.subarray(0,6).toString('ascii')))return'image/gif';
  if(bytes.length>=12&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')return'image/webp';
  if(bytes.length>=16&&bytes.subarray(4,8).toString()==='ftyp'&&/avif|avis/.test(bytes.subarray(8,32).toString('ascii')))return'image/avif';
  if(bytes.length>=14&&bytes.subarray(0,2).toString()==='BM')return'image/bmp';
  throw Object.assign(new Error('素材不是受支持的图片文件。'),{status:400});
}

/** Fetch an image without inheriting model credentials, bounded before decoding. */
export async function fetchMediaBytes(url,{signal,limit=20*1024*1024,fetchRequest=fetch,accept='image/*'}={}){
  let target;
  try{target=new URL(url);}catch{throw Object.assign(new Error('图片地址无效。'),{status:400});}
  if(!['http:','https:'].includes(target.protocol)||target.username||target.password)throw Object.assign(new Error('图片地址无效。'),{status:400});
  const timeout=AbortSignal.timeout(30000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
  const response=await fetchRequest(target.href,{signal:combined,redirect:'error',credentials:'omit',headers:{Accept:accept}});
  if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw Object.assign(new Error('图片下载未成功。'),{status:400});}
  if(Number(response.headers.get('content-length')||0)>limit){await response.body.cancel().catch(()=>{});throw Object.assign(new Error('图片超过大小限制。'),{status:413});}
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const result=await reader.read();if(result.done)break;size+=result.value.byteLength;if(size>limit)throw Object.assign(new Error('图片超过大小限制。'),{status:413});chunks.push(Buffer.from(result.value));}}
  finally{await reader.cancel().catch(()=>{});}
  return{bytes:Buffer.concat(chunks)};
}

export async function fetchImage(url,options){const value=await fetchMediaBytes(url,options);return{...value,mime:imageMime(value.bytes)};}
