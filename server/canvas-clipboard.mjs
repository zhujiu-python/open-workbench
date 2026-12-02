import {validateOriginalCanvas} from './canvas-formats.mjs';
export function normalizeCanvasClipboard(text) {
  if(typeof text!=='string'||text.length>2*1024*1024)throw Object.assign(new Error('剪贴板文本无效或过大。'),{status:400});
  let parsed;try{parsed=JSON.parse(text);}catch{return{text};}
  if(parsed?.format!=='manager-canvas-selection')return{text};
  const canvas=validateOriginalCanvas({id:'clipboard',version:2,title:'剪贴板',viewport:{x:0,y:0,zoom:1},nodes:parsed.nodes,edges:parsed.edges});
  return{selection:{format:'manager-canvas-selection',nodes:canvas.nodes,edges:canvas.edges}};
}
