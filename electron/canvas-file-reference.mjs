import {fileURLToPath} from 'node:url';
import {lstat,readFile} from 'node:fs/promises';
import {imageMime} from '../server/image-bytes.mjs';

export async function readApprovedCanvasImage({url,dialog,getWindow,signal}={}){
  const parsed=new URL(url);
  if(parsed.protocol!=='file:'||parsed.hostname&&parsed.hostname!=='localhost'||parsed.username||parsed.password)throw new Error('请先通过上传资产导入此本地图片。');
  if(signal?.aborted)throw new Error('参考图上传已取消。');
  const filename=fileURLToPath(parsed),options={type:'question',title:'上传本地参考图',message:'将把此图片发送至已配置的模型渠道。',detail:filename,buttons:['取消','允许本次上传'],defaultId:0,cancelId:0};
  const window=getWindow?.(),choice=window?await dialog.showMessageBox(window,options):await dialog.showMessageBox(options);
  if(choice.response!==1||signal?.aborted)throw new Error('本地参考图上传未获确认。');
  const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>20*1024*1024)throw new Error('本地参考图无效或超过20 MB。');
  const bytes=await readFile(filename);if(bytes.length>20*1024*1024)throw new Error('本地参考图超过20 MB。');
  return{base64:bytes.toString('base64'),mime:imageMime(bytes)};
}
