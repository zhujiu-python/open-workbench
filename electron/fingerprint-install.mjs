/** Runs in the remote page's main world. It exposes no Node or host API. */
export function installBrowserIdentity(profile){
  if(!profile||profile.schemaVersion!==1)return false;
  const define=(prototype,key,value)=>{if(!prototype)return;const old=Object.getOwnPropertyDescriptor(prototype,key);try{Object.defineProperty(prototype,key,{configurable:true,enumerable:old?.enumerable??true,get:()=>value});}catch{}};
  const replace=(prototype,key,wrap)=>{const original=prototype?.[key];if(typeof original!=='function')return;try{Object.defineProperty(prototype,key,{configurable:true,writable:true,value:wrap(original)});}catch{}};
  const nav=globalThis.Navigator?.prototype;
  for(const[key,value]of Object.entries(profile.navigator))define(nav,key,value);
  for(const[key,value]of Object.entries({userAgent:profile.userAgent,appVersion:profile.appVersion,language:profile.languages[0],languages:Object.freeze([...profile.languages])}))define(nav,key,value);
  for(const[key,value]of Object.entries(profile.screen))if(key!=='devicePixelRatio')define(globalThis.Screen?.prototype,key,value);
  define(globalThis,'devicePixelRatio',profile.screen.devicePixelRatio);
  const data=profile.userAgentData;
  if(data){
    const low=()=>({brands:data.brands.map(item=>({...item})),mobile:data.mobile,platform:data.platform});
    const high={...data,getHighEntropyValues:async keys=>{if(!Array.isArray(keys))throw new TypeError('Expected a list of hints');const result=low();for(const key of keys)if(Object.hasOwn(data,key))result[key]=structuredClone(data[key]);return result;},toJSON:low};
    define(nav,'userAgentData',Object.freeze(high));
  }
  const DateTimeFormat=Intl.DateTimeFormat;
  const formatted=function(locales,options){return new DateTimeFormat(locales,{...options,timeZone:options?.timeZone??profile.timezone});};
  Object.setPrototypeOf(formatted,DateTimeFormat);formatted.prototype=DateTimeFormat.prototype;
  try{Object.defineProperty(Intl,'DateTimeFormat',{configurable:true,writable:true,value:formatted});}catch{}
  replace(Date.prototype,'getTimezoneOffset',()=>function(){return Number.isNaN(this.getTime())?NaN:profile.timezoneOffset;});
  for(const prototype of [globalThis.WebGLRenderingContext?.prototype,globalThis.WebGL2RenderingContext?.prototype])replace(prototype,'getParameter',original=>function(parameter){if(parameter===37445)return profile.webgl.vendor;if(parameter===37446)return profile.webgl.renderer;return original.apply(this,arguments);});
  const tint=image=>{if(!image?.width||!image.height)return image;const x=profile.canvas.xSalt%image.width,y=profile.canvas.ySalt%image.height,index=(y*image.width+x)*4+profile.canvas.channel;image.data[index]=Math.min(255,Math.max(0,image.data[index]+profile.canvas.delta));return image;};
  const contextPrototype=globalThis.CanvasRenderingContext2D?.prototype;
  const getPixels=contextPrototype?.getImageData;
  if(getPixels)replace(contextPrototype,'getImageData',original=>function(){return tint(original.apply(this,arguments));});
  const cloneCanvas=canvas=>{if(!canvas.width||!canvas.height||!getPixels)return canvas;try{const copy=document.createElement('canvas');copy.width=canvas.width;copy.height=canvas.height;const context=copy.getContext('2d');context.drawImage(canvas,0,0);const pixels=getPixels.call(context,0,0,copy.width,copy.height);context.putImageData(tint(pixels),0,0);return copy;}catch{return canvas;}};
  for(const method of ['toDataURL','toBlob'])replace(globalThis.HTMLCanvasElement?.prototype,method,original=>function(){return original.apply(cloneCanvas(this),arguments);});
  const perturb=(values,byte=false)=>{if(values?.length){const index=profile.audio.indexSalt%values.length;values[index]=byte?Math.min(255,Math.max(0,values[index]+Math.sign(profile.audio.delta))):values[index]+profile.audio.delta;}return values;};
  const perturbed=new WeakSet();replace(globalThis.AudioBuffer?.prototype,'getChannelData',original=>function(){const values=original.apply(this,arguments);if(!perturbed.has(values)){perturb(values);perturbed.add(values);}return values;});
  for(const method of ['getFloatFrequencyData','getFloatTimeDomainData','getByteFrequencyData'])replace(globalThis.AnalyserNode?.prototype,method,original=>function(values){const result=original.apply(this,arguments);perturb(values,method==='getByteFrequencyData');return result;});
  return true;
}
