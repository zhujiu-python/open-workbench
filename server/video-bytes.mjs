const failure=(message,status=400)=>Object.assign(new Error(message),{status});
export function videoMime(bytes,{extension=''}={}) {
  if(!Buffer.isBuffer(bytes)||!bytes.length)throw failure('请提供非空视频 Buffer。');
  if(bytes.length>100*1024*1024)throw failure('视频超过100 MB。',413);
  if(bytes.length>=16&&bytes.subarray(4,8).toString('ascii')==='ftyp'){
    const major=bytes.subarray(8,12).toString('ascii');let videoTrack=false,boxes=0,valid=bytes.readUInt32BE(0)>=16;
    function walk(start,end,trail=[]){
      let offset=start;for(;offset+8<=end;){
        if(++boxes>50000)throw failure('视频文件结构超过限制。');
        let size=bytes.readUInt32BE(offset),header=8;const type=bytes.subarray(offset+4,offset+8).toString('ascii');
        if(size===1){if(offset+16>end){valid=false;return;}const large=bytes.readBigUInt64BE(offset+8);if(large>BigInt(Number.MAX_SAFE_INTEGER)){valid=false;return;}size=Number(large);header=16;}
        else if(size===0)size=end-offset;
        if(size<header||offset+size>end){valid=false;return;}
        if(type==='hdlr'&&trail.join('/')==='moov/trak/mdia'&&size>=header+12&&bytes.subarray(offset+header+8,offset+header+12).toString('ascii')==='vide')videoTrack=true;
        if(['moov','trak','mdia'].includes(type)&&trail.length<3)walk(offset+header,offset+size,[...trail,type]);
        offset+=size;
      }
      if(offset!==end)valid=false;
    }
    if(/^(?:isom|iso[2-9]|mp4[12]|avc1|dash|MSNV|M4V |qt  )$/.test(major)){walk(0,bytes.length);if(valid&&videoTrack)return major==='qt  '?'video/quicktime':major==='M4V '||String(extension).toLowerCase()==='.m4v'?'video/x-m4v':'video/mp4';}
  }
  if(bytes.length>=4&&bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))){
    let doctype='',videoTrack=false,elements=0;
    function vint(offset,end,id=false){
      if(offset>=end||!bytes[offset])return null;let length=1,mask=0x80;while(!(bytes[offset]&mask)){length++;mask>>=1;}
      if(length>(id?4:8)||offset+length>end)return null;
      let value=BigInt(id?bytes[offset]:bytes[offset]&(mask-1)),unknown=!id&&(bytes[offset]&(mask-1))===mask-1;
      for(let i=1;i<length;i++){value=value*256n+BigInt(bytes[offset+i]);unknown&&=bytes[offset+i]===255;}
      return{length,value,unknown};
    }
    function ebml(start,end,trail=[]){
      for(let offset=start;offset<end;){
        if(++elements>50000)throw failure('视频文件结构超过限制。');
        const id=vint(offset,end,true);if(!id)return;const size=vint(offset+id.length,end);if(!size||!size.unknown&&size.value>BigInt(Number.MAX_SAFE_INTEGER))return;
        const content=offset+id.length+size.length,finish=size.unknown?end:content+Number(size.value);if(finish>end)return;const tag=Number(id.value);
        if(tag===0x4282&&trail.join('/')===String(0x1a45dfa3))doctype=bytes.subarray(content,finish).toString('ascii');
        if(tag===0x83&&trail.join('/')===[0x18538067,0x1654ae6b,0xae].join('/')&&finish-content===1&&bytes[content]===1)videoTrack=true;
        if([0x1a45dfa3,0x18538067,0x1654ae6b,0xae].includes(tag)&&trail.length<3)ebml(content,finish,[...trail,tag]);
        offset=finish;
      }
    }
    ebml(0,bytes.length);if(doctype==='webm'&&videoTrack)return 'video/webm';
  }
  throw failure('生成结果不是可识别的 MP4、WebM、MOV 或 M4V 视频。');
}

/** The supplied desktop fetch owns the selected account's network and cookies. */
export async function fetchVideo(url,{signal,limit=100*1024*1024,fetchRequest=fetch}={}) {
  let target;try{target=new URL(url);}catch{throw failure('视频地址无效。');}
  if(target.username||target.password||!(target.protocol==='https:'||target.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(target.hostname)))throw failure('视频地址无效。');
  const timeout=AbortSignal.timeout(60000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
  const response=await fetchRequest(target.href,{signal:combined,redirect:'error',headers:{Accept:'video/mp4,video/webm,video/quicktime,video/x-m4v'}});
  if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw failure('视频下载未成功。');}
  if(Number(response.headers.get('content-length')||0)>limit){await response.body.cancel().catch(()=>{});throw failure('视频超过100 MB。',413);}
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.byteLength;if(size>limit)throw failure('视频超过100 MB。',413);chunks.push(Buffer.from(value.value));}}
  finally{await reader.cancel().catch(()=>{});}
  const bytes=Buffer.concat(chunks);return{bytes,mime:videoMime(bytes,{extension:target.pathname.slice(target.pathname.lastIndexOf('.')).toLowerCase()})};
}
