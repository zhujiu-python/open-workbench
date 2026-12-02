import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createWorkbenchServer } from '../server/index.mjs';

const root=path.resolve(import.meta.dirname,'..');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY5sAAAAASUVORK5CYII=','base64');
const config={mode:'image',platform:'doubao',model:'seedance2.0fast',duration:15,ratio:'16:9',prompt:'合成待复制配置',accountId:'',channelModel:'',count:1,quality:'auto',imageRatio:'1:1',reasoning:'auto'};
const shape=board=>({id:board.id,nodes:board.nodes,edges:board.edges});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn){for(let n=0;n<150;n++){const result=await fn();if(result)return result;await delay(20);}throw Error('Synthetic clipboard callback did not arrive');}

/** Native clipboard is an in-memory fake. No system clipboard is read or written. */
export async function runBoardClipboardUiTests(browser,{outputDirectory=path.join(root,'test-results')}={}){
  await mkdir(outputDirectory,{recursive:true});const results=[];
  for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844}]){
    const directory=await mkdtemp(path.join(os.tmpdir(),'owb-board-clipboard-ui-'));let web,context,native={text:''},holdNext=false,held,failNativeWrite=false;
    const checks=[],issues=[],errors=[],consoleErrors=[],responses=[],calls={read:0,write:0};
    const desktop={libraryAction:async()=>({directory:'synthetic',files:[],count:0}),
      writeCanvasClipboard:async text=>{assert.equal(typeof text,'string');calls.write++;if(failNativeWrite)throw Object.assign(Error('Synthetic native clipboard write failure'),{status:409});native={text};return{copied:true};},
      readCanvasClipboard:async()=>{calls.read++;const value=structuredClone(native);if(holdNext){holdNext=false;return new Promise(resolve=>{held={resolve,value};});}return value;},
    };
    try{
      web=await createWorkbenchServer({dataDir:directory,desktop,port:0});
      const api=async(route,method='GET',data)=>{const response=await fetch(web.url+'/api'+route,{method,...(data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
      const originalNodes=[
        {id:'text-a',type:'text',title:'合成文字A',text:'仅测试剪贴板 A',x:100,y:160,width:180,height:120},
        {id:'text-b',type:'text',title:'合成文字B',text:'仅测试剪贴板 B',x:340,y:210,width:180,height:160},
        {id:'synthetic-group',type:'group',title:'合成组',x:76,y:114,width:468,height:280,members:['text-a','text-b']},
        {id:'synthetic-config',type:'config',title:'合成配置',x:650,y:160,width:340,height:240,config,job:{requestId:'synthetic-finished',taskId:'channel-synthetic-finished',phase:'succeeded',resultNodeId:'text-a'}},
      ];
      const a=await api('/boards','POST',{version:2,title:'剪贴板A',nodes:originalNodes,edges:[{id:'group-source-edge',from:'synthetic-group',to:'synthetic-config'}]});
      const b=await api('/boards','POST',{version:2,title:'剪贴板B',nodes:[],edges:[]}),c=await api('/boards','POST',{version:2,title:'剪贴板C',nodes:[],edges:[]});
      await api('/board-workspace','PATCH',{folders:[{id:'clipboard-folder',title:'剪贴板合成文件夹'}]});
      context=await browser.newContext({viewport,reducedMotion:'reduce'});const page=await context.newPage();page.setDefaultTimeout(5000);
      await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{window.unexpectedBrowserClipboard=(window.unexpectedBrowserClipboard||0)+1;throw Error('Native clipboard fake must handle this action');},readText:async()=>{window.unexpectedBrowserClipboard=(window.unexpectedBrowserClipboard||0)+1;throw Error('No real clipboard reads in test');}}}));
      await context.route('**/*',route=>new URL(route.request().url()).origin===web.url?route.continue():route.abort());
      page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')consoleErrors.push({text:message.text(),url:message.location().url});});page.on('response',response=>{if(response.status()>=400)responses.push({status:response.status(),url:response.url()});});
      page.on('dialog',dialog=>dialog.dismiss());
      await page.goto(web.url+'/board.html?id='+a.id);await page.waitForFunction(id=>window.openWorkbenchCanvas?.snapshot()?.id===id,a.id);if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();assert.equal(calls.read,0);assert.equal(calls.write,0);
      const snapshot=()=>page.evaluate(()=>window.openWorkbenchCanvas.snapshot());
      const settled=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
      async function shortcut(key){await page.locator('#stage').focus();await page.keyboard.press('Control+'+key);}
      async function switchTo(target){await page.locator('#menu-button').click();if(!await page.locator('#board-menu details').evaluate(node=>node.open))await page.locator('#board-menu summary').click();await page.locator('#canvas-list').getByRole('button',{name:target.title,exact:true}).click();await page.waitForFunction(id=>window.openWorkbenchCanvas.snapshot().id===id,target.id);}
      async function paste(){const response=page.waitForResponse(value=>value.url().endsWith('/api/canvas/clipboard/read')&&value.request().method()==='POST');await shortcut('v');const value=await response;await value.finished();await settled();return value;}
      async function startHeld(value){native=structuredClone(value);holdNext=true;held=undefined;const response=page.waitForResponse(reply=>reply.url().endsWith('/api/canvas/clipboard/read')&&reply.request().method()==='POST');await shortcut('v');await until(()=>held);return{response,release:()=>held.resolve(held.value)};}
      async function safeLate(before,label){await settled();const after=shape(await snapshot());if(JSON.stringify(after)!==JSON.stringify(shape(before))){issues.push({scenario:label,message:'Late clipboard read changed canvas nodes/edges after cancellation or navigation'});await shortcut('z');assert.deepEqual(shape(await snapshot()),shape(before),'Synthetic late effect must remain undoable');return false;}return true;}

      await shortcut('a');const write=page.waitForResponse(reply=>reply.url().endsWith('/api/canvas/clipboard/write')&&reply.request().method()==='POST');await shortcut('c');assert.equal((await write).status(),200);assert.equal(calls.write,1);const copied=JSON.parse(native.text);assert.equal(copied.format,'manager-canvas-selection');assert.equal(copied.nodes.length,4);assert.deepEqual(copied.edges,[{id:'group-source-edge',from:'synthetic-group',to:'synthetic-config'}]);
      await switchTo(b);assert.equal((await paste()).status(),200);await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.length===4);
      const pasted=await snapshot(),byTitle=new Map(pasted.nodes.map(node=>[node.title,node]));assert.ok(pasted.nodes.every(node=>!originalNodes.some(old=>old.id===node.id)));assert.ok(pasted.nodes.every(node=>!Object.hasOwn(node,'job')));
      assert.deepEqual(byTitle.get('合成组').members,[byTitle.get('合成文字A').id,byTitle.get('合成文字B').id]);assert.equal(pasted.edges.length,1);assert.notEqual(pasted.edges[0].id,'group-source-edge');assert.equal(pasted.edges[0].from,byTitle.get('合成组').id);assert.equal(pasted.edges[0].to,byTitle.get('合成配置').id);
      checks.push('A copy -> B Ctrl+V uses fake native clipboard, remaps every node/group/edge ID and strips terminal jobs');

      native={text:'外部纯文本合成\n第二行保持完整'};assert.equal((await paste()).status(),200);await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.length===5);assert.equal((await snapshot()).nodes.at(-1).text,native.text);checks.push('external plain text becomes an exact multiline text node');
      for(const [name,value,status]of [
        ['empty',{text:''},200],['native canceled',{canceled:true},200],
        ['malformed selection',{text:JSON.stringify({format:'manager-canvas-selection',nodes:[originalNodes[0]],edges:[{id:'bad',from:'text-a',to:'missing'}]})},400],
        ['overlong external text',{text:'x'.repeat(10001)},200],
      ]){const before=await snapshot();native=value;assert.equal((await paste()).status(),status);assert.deepEqual(shape(await snapshot()),shape(before));}
      checks.push('empty/canceled clipboard, malformed selection and overlong text preserve the old canvas without cache fallback');

      let before=await snapshot(),pending=await startHeld({text:'Escape 后不得粘贴'});await page.keyboard.press('Escape');pending.release();await(await pending.response).finished();if(await safeLate(before,'Escape cancellation'))checks.push('Escape cancels a pending read before its late response can change the canvas');
      pending=await startHeld({text:'切到C后不得粘贴'});await switchTo(c);const cleanC=await snapshot();pending.release();await(await pending.response).finished();await settled();assert.deepEqual(shape(await snapshot()),shape(cleanC));assert.equal((await snapshot()).nodes.length,0);await switchTo(b);assert.deepEqual(shape(await snapshot()),shape(before));
      checks.push('late B read cannot add content to C or alter persisted B after switching');
      before=await snapshot();pending=await startHeld({text:'B-C-B之后旧读取不得复活'});await switchTo(c);await switchTo(b);pending.release();await(await pending.response).finished();if(await safeLate(before,'B-C-B navigation epoch'))checks.push('returning to the same canvas does not resurrect a read from an earlier canvas visit');

      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();await page.getByRole('button',{name:'资产',exact:true}).click();await page.getByRole('button',{name:'资产文件夹 剪贴板合成文件夹',exact:true}).click();if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      const beforeImage=(await snapshot()).nodes.length;native={image:{mime:'image/png',base64:png.toString('base64')}};assert.equal((await paste()).status(),200);await page.waitForFunction(n=>window.openWorkbenchCanvas.snapshot().nodes.length===n+1,beforeImage);
      const image=(await snapshot()).nodes.at(-1);assert.equal(image.type,'image');assert.ok(image.source.resourceId);assert.match(image.source.url,/^file:/);await page.waitForFunction(id=>window.openWorkbenchCanvas.workspace().assets.some(asset=>asset.folderId==='clipboard-folder'&&asset.source?.resourceId===id),image.source.resourceId);
      const state=await api('/state'),asset=state.assets.find(item=>item.id===image.source.resourceId);assert.equal(asset.origin,'canvas-local');assert.equal(asset.mime,'image/png');assert.deepEqual(Buffer.from(await(await fetch(web.url+asset.url)).arrayBuffer()),png);
      let preview=true;try{await page.locator('[data-node="'+image.id+'"] img').waitFor({state:'visible',timeout:4000});assert.equal(await page.locator('[data-node="'+image.id+'"] img').evaluate(node=>node.complete&&node.naturalWidth>0),true);}catch{preview=false;issues.push({scenario:'PNG preview',message:'Canonical clipboard image node did not render an image after import'});}
      checks.push('fake PNG is a canonical canvas-local asset plus image node stored in the current folder'+(preview?' with a visible preview':''));
      const staleText='旧的假系统文本不应在复制失败后粘贴',beforeFallback=(await snapshot()).nodes.length,readCount=calls.read;native={text:staleText};failNativeWrite=true;
      const failedWrite=page.waitForResponse(response=>response.url().endsWith('/api/canvas/clipboard/write')&&response.request().method()==='POST');await shortcut('c');assert.equal((await failedWrite).status(),409);await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('已复制到本窗口'));
      await shortcut('v');await page.waitForFunction(count=>window.openWorkbenchCanvas.snapshot().nodes.length===count+1,beforeFallback);const fallback=(await snapshot()).nodes.at(-1);assert.equal(fallback.type,'image');assert.equal(fallback.source.resourceId,image.source.resourceId);assert.notEqual(fallback.id,image.id);assert.equal((await snapshot()).nodes.some(node=>node.text===staleText),false);assert.equal(calls.read,readCount);assert.equal(native.text,staleText);
      checks.push('native and fake browser copy failures preserve local selection cache; paste uses it without reading stale fake system text');
      await page.screenshot({path:path.join(outputDirectory,'board-clipboard-'+viewport.width+'.png')});
      assert.equal(calls.read,10);assert.equal(calls.write,2);assert.equal(await page.evaluate(()=>window.unexpectedBrowserClipboard||0),1);assert.deepEqual(errors,[]);assert.ok(responses.every(response=>response.status===400&&response.url.endsWith('/api/canvas/clipboard/read')||response.status===409&&response.url.endsWith('/api/canvas/clipboard/write')),JSON.stringify(responses));
      assert.ok(consoleErrors.every(value=>value.url.endsWith('/api/canvas/clipboard/read')&&/400/.test(value.text)||value.url.endsWith('/api/canvas/clipboard/write')&&/409/.test(value.text)),JSON.stringify(consoleErrors));
      results.push({viewport,checks,issues,calls,errors,expectedRejectedReads:responses.filter(response=>response.status===400).length,expectedRejectedWrites:responses.filter(response=>response.status===409).length,fakeBrowserWriteFailures:1});
    }finally{if(held)held.resolve({text:''});await context?.close();await web?.close();if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-board-clipboard-ui-'))throw Error('Unexpected clipboard fixture cleanup path');await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100});}
  }
  const report={syntheticOnly:true,nativeClipboard:'fake only',realServer:true,results};await writeFile(path.join(outputDirectory,'board-clipboard-ui-results.json'),JSON.stringify(report,null,2)+'\n');assert.ok(results.every(result=>result.issues.length===0),JSON.stringify(report,null,2));return report;
}
test('board clipboard cross-canvas/group/plain text/image and stale reads at 1440/1024/390',{skip:process.env.OWB_BOARD_CLIPBOARD_UI!=='1'?'Run with OWB_BOARD_CLIPBOARD_UI=1':false,timeout:90000},async()=>{
  let playwright;try{playwright=await import('playwright');}catch{for(const directory of await readdir(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx')).catch(()=>[])){try{playwright=await import(pathToFileURL(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx',directory,'node_modules/playwright/index.mjs')).href);break;}catch{}}}
  if(!playwright)throw Error('未找到Playwright。');const browser=await playwright.chromium.launch({headless:true});try{console.log(JSON.stringify(await runBoardClipboardUiTests(browser),null,2));}finally{await browser.close();}
});
