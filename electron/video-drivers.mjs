import {createDoubaoCanvasDriver} from './canvas-video-runtime.mjs';
import {createChatVideoDriver} from './chat-video-driver.mjs';
import {withOwnedInputFocus} from './input-focus.mjs';

/** Select only the explicitly requested, independently implemented webpage flow. */
export function createVideoDrivers(options={}) {
  const canvas=createDoubaoCanvasDriver(options),chat=createChatVideoDriver(options);
  const select=request=>request.generationMode==='canvas'?canvas:chat;
  return {
    supports:request=>select(request).supports(request),
    context:async()=>({canvas:await canvas.context(),chat:await chat.context()}),
    ...Object.fromEntries(['prepare','preflight','submit','followup','read','release'].map(method=>[method,parameters=>{
      const run=parameters=>select(parameters.request)[method]?.(parameters);
      if(method==='read')return run({...parameters,runWithInputFocus:operation=>withOwnedInputFocus(parameters,operation)});
      return ['prepare','submit','followup'].includes(method)?withOwnedInputFocus(parameters,run):run(parameters);
    }])),
  };
}
