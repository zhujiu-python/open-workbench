const TEXT_LIMIT=2*1024*1024,IMAGE_LIMIT=100*1024*1024;
const fail=message=>Object.assign(new Error(message),{status:400});

/** Called only by an explicit copy/paste request from this app's canvas. */
export function createCanvasClipboard({clipboard,nativeImage}={}) {
  if(typeof clipboard?.writeText!=='function'||typeof clipboard?.read!=='function'&&['readImage','readText'].some(name=>typeof clipboard?.[name]!=='function'))throw new TypeError('需要本机剪贴板接口。');
  function encodeImage(image){
    const size=image.getSize();if(!Number.isSafeInteger(size.width)||!Number.isSafeInteger(size.height)||size.width<1||size.height<1||size.width*size.height>128*1024*1024)throw fail('剪贴板图片尺寸过大。');
    const bytes=image.toPNG();if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>IMAGE_LIMIT)throw fail('剪贴板图片超过100 MB。');
    return{image:{mime:'image/png',base64:bytes.toString('base64')}};
  }
  return {
    async read(){
      // Electron 45 removed readImage and made the clipboard interface async.
      if(typeof clipboard.read==='function'){
        const items=await clipboard.read();
        for(const item of items)for(const type of ['image/png','image/jpeg'])if(item.types.includes(type)){
          const blob=await item.getType(type);if(!blob.size||blob.size>IMAGE_LIMIT)throw fail('剪贴板图片超过100 MB。');
          const bytes=Buffer.from(await blob.arrayBuffer());if(bytes.length>IMAGE_LIMIT)throw fail('剪贴板图片超过100 MB。');
          if(nativeImage){const image=nativeImage.createFromBuffer(bytes);if(image.isEmpty())throw fail('剪贴板图片无效。');return encodeImage(image);}
          return{image:{mime:type,base64:bytes.toString('base64')}};
        }
        for(const item of items)if(item.types.includes('text/plain'))return{text:(await(await item.getType('text/plain')).text()).slice(0,TEXT_LIMIT)};
        return{text:''};
      }
      const image=await clipboard.readImage();if(!image.isEmpty())return encodeImage(image);
      return{text:(await clipboard.readText()).slice(0,TEXT_LIMIT)};
    },
    async write(text){if(typeof text!=='string'||text.length>TEXT_LIMIT)throw fail('剪贴板文本超过2 Mi字符。');await clipboard.writeText(text);return{copied:true};},
  };
}
