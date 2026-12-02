import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createWorkbenchServer } from '../server/index.mjs';

const root=path.resolve(import.meta.dirname,'..');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY5sAAAAASUVORK5CYII=','base64');
const config={platform:'doubao',model:'seedance2.0fast',duration:15,ratio:'16:9',prompt:'',accountId:''};
const text=(id,x=40,y=100)=>({id,type:'text',title:id,text:'合成 '+id,x,y,width:180,height:140,fontSize:13});
const near=(a,b)=>assert.ok(Math.abs(a-b)<.001,`${a} differs from ${b}`);

export async function runBoardInputUiTests(browser,{outputDirectory=path.join(root,'test-results')}={}){
  await mkdir(outputDirectory,{recursive:true});const results=[];
  for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844}]){
    const directory=await mkdtemp(path.join(os.tmpdir(),'owb-board-input-'));let web,context,page;
    const errors=[],failed=[],dialogs=[],checks=[];
    try{
      const fixture=path.join(directory,'fixture.png');await writeFile(fixture,png);
      const files=[{id:'i',name:'下载图片.png',type:'image',mime:'image/png',size:png.length},{id:'v',name:'下载视频.mp4',type:'video',mime:'video/mp4',size:12},{id:'a',name:'下载音频.wav',type:'audio',mime:'audio/wav',size:44}];
      web=await createWorkbenchServer({dataDir:directory,port:0,desktop:{libraryAction:async()=>({directory,files,count:files.length}),resolveLibraryFile:async id=>{assert.equal(id,'i');return{filename:fixture,mime:'image/png',size:png.length};}}});
      context=await browser.newContext({viewport,reducedMotion:'reduce'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===web.url?route.continue():route.abort());
      async function load(nodes,edges=[]){
        await page?.close();
        const response=await fetch(web.url+'/api/boards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:2,title:'输入合成验证',viewport:{x:0,y:0,zoom:1},nodes,edges})});assert.equal(response.ok,true);const board=await response.json();
        page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});page.on('requestfailed',request=>failed.push(request.url()));page.on('dialog',dialog=>{dialogs.push(dialog.message());void dialog.accept();});
        await page.goto(web.url+'/board.html?id='+board.id);await page.waitForFunction(id=>window.openWorkbenchCanvas?.snapshot()?.id===id,board.id);
        if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
        if(nodes.length)await page.getByRole('button',{name:'重置视图',exact:true}).click();return board;
      }
      const snapshot=()=>page.evaluate(()=>window.openWorkbenchCanvas.snapshot());
      const selected=()=>page.locator('.board-node.selected').evaluateAll(elements=>elements.map(element=>element.dataset.node).sort());
      const head=id=>page.locator(`[data-node="${id}"] .node-head`);
      async function clickHead(id,modifier){if(modifier)await page.keyboard.down(modifier);try{await head(id).click({position:{x:12,y:12}});}finally{if(modifier)await page.keyboard.up(modifier);}}
      const settled=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await load([text('A'),text('B',300)]);
      await clickHead('A');await clickHead('B','Control');assert.deepEqual(await selected(),['A','B']);await clickHead('A','Control');assert.deepEqual(await selected(),['B']);await clickHead('A','Meta');assert.deepEqual(await selected(),['A','B']);await clickHead('B','Meta');assert.deepEqual(await selected(),['A']);checks.push('Canvas Ctrl and Meta both add and toggle an already selected node off');
      await clickHead('B','Control');await clickHead('A');assert.deepEqual(await selected(),['A','B']);const beforeToggle=await snapshot(),toggleBox=await head('A').boundingBox();await page.keyboard.down('Control');await page.mouse.move(toggleBox.x+12,toggleBox.y+12);await page.mouse.down();assert.deepEqual(await selected(),['B']);await page.mouse.move(toggleBox.x+32,toggleBox.y+22,{steps:4});await page.mouse.up();await page.keyboard.up('Control');const afterToggle=await snapshot();assert.deepEqual(afterToggle.nodes.find(n=>n.id==='A'),beforeToggle.nodes.find(n=>n.id==='A'));assert.notDeepEqual(afterToggle.nodes.find(n=>n.id==='B'),beforeToggle.nodes.find(n=>n.id==='B'));await page.keyboard.press('Control+z');checks.push('Plain click retains an existing multi-selection; Ctrl header drag deselects immediately and moves only the remaining selection');
      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      const row=id=>page.locator(`[data-action="focus-node"][data-id="${id}"]`);
      await row('A').click();const viewportBefore=(await snapshot()).viewport;await row('B').click({modifiers:['Control']});assert.deepEqual(await selected(),['A','B']);await row('A').click({modifiers:['Meta']});assert.deepEqual(await selected(),['B']);assert.deepEqual((await snapshot()).viewport,viewportBefore);checks.push('Sidebar Ctrl and Meta toggle selection without recentering the viewport');

      await load([text('A')]);await clickHead('A');
      async function pan(button,space){const before=await snapshot(),box=await head('A').boundingBox();await page.locator('#stage').focus();if(space)await page.keyboard.down('Space');await page.mouse.move(box.x+12,box.y+12);await page.mouse.down({button});await page.mouse.move(box.x+47,box.y+37,{steps:5});await page.mouse.up({button});if(space)await page.keyboard.up('Space');await settled();const after=await snapshot();assert.deepEqual(after.nodes,before.nodes);near(after.viewport.x-before.viewport.x,35);near(after.viewport.y-before.viewport.y,25);assert.deepEqual(await selected(),['A']);}
      await pan('left',true);await pan('middle',false);await page.screenshot({path:path.join(outputDirectory,'board-input-pan-'+viewport.width+'.png')});checks.push('Space+left drag and middle drag over a node pan by the pointer delta without moving it or clearing selection');

      await load([{id:'C',type:'config',title:'配置',x:20,y:100,width:340,height:240,config}]);
      const handle=await page.locator('[data-node="C"] [data-resize]').boundingBox();await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();await page.mouse.move(handle.x-200,handle.y-160,{steps:5});await page.mouse.up();await settled();const resized=(await snapshot()).nodes[0];assert.equal(resized.width,340);assert.equal(resized.height,240);checks.push('A configuration card cannot be resized below 340×240');
      await load([text('A'),{id:'C',type:'config',title:'配置',x:320,y:100,width:340,height:240,config}]);await clickHead('A');await page.locator('[data-node="C"] [data-model-node]').click();assert.deepEqual(await selected(),['C']);await page.keyboard.press('Escape');checks.push('Clicking a card control selects its owning configuration card before the native control handles input');

      await load([text('A'),text('B',400)],[{id:'edge',from:'A',to:'B'}]);
      const beforeDelete=await snapshot(),dialogCount=dialogs.length;await clickHead('A');await page.locator('#stage').focus();await page.keyboard.press('Delete');assert.equal((await snapshot()).nodes.length,1);assert.equal(dialogs.length,dialogCount);await page.keyboard.press('Control+z');assert.deepEqual((await snapshot()).nodes,beforeDelete.nodes);
      const edge=await page.locator('[data-edge="edge"]').boundingBox();await page.mouse.click(edge.x+edge.width/2,edge.y+edge.height/2);await page.keyboard.press('Backspace');assert.equal((await snapshot()).edges.length,0);assert.equal(dialogs.length,dialogCount);await page.keyboard.press('Control+z');assert.deepEqual((await snapshot()).edges,beforeDelete.edges);checks.push('Delete nodes and Backspace selected edges apply immediately and undo restores them, without confirmation');
      await page.getByRole('button',{name:'清空画布',exact:true}).click();assert.equal(dialogs.length,dialogCount+1);assert.match(dialogs.at(-1),/清空画布/);await page.keyboard.press('Control+z');assert.equal((await snapshot()).nodes.length,2);checks.push('Clear canvas retains its separate confirmation and remains undoable');

      await load([{id:'I',type:'image',title:'图片',x:20,y:100,width:340,height:240,source:null,generation:{...config,mode:'image',channelModel:'',count:1,quality:'auto',imageRatio:'1:1',reasoning:'auto'}}]);
      await clickHead('I');await page.locator('#selection-tools [data-action="edit"]').click();await page.locator('#composer-prompt').fill('Escape 合成草稿');await page.keyboard.press('Escape');assert.equal(await page.locator('#composer').isVisible(),false);assert.deepEqual(await selected(),[]);assert.equal((await snapshot()).nodes[0].generation.prompt,'Escape 合成草稿');
      await load([text('A')]);await page.locator('[data-node="A"] .node-body').dblclick();await page.locator('[data-text-node="A"]').fill('已修改合成文本');await page.keyboard.press('Escape');assert.equal(await page.locator('[data-text-node="A"]').getAttribute('readonly'),'');assert.deepEqual(await selected(),[]);await page.locator('#stage').focus();await page.keyboard.press('Control+z');assert.equal((await snapshot()).nodes[0].text,'合成 A');checks.push('Escape while editing composer or inline text closes editing, clears selection, and preserves an undoable edit');
      await page.locator('[data-node="A"] .node-body').dblclick();const zoomBefore=(await snapshot()).viewport.zoom,textarea=await page.locator('[data-text-node="A"]').boundingBox();await page.mouse.move(textarea.x+30,textarea.y+30);await page.keyboard.down('Control');await page.mouse.wheel(0,-80);await page.keyboard.up('Control');await page.waitForFunction(zoom=>window.openWorkbenchCanvas.snapshot().viewport.zoom>zoom,zoomBefore);await page.keyboard.press('Escape');checks.push('Ctrl+wheel over an editing textarea zooms the canvas instead of being swallowed by the text editor');

      await load([]);const drop=await page.locator('#stage').evaluate((stage,bytes)=>{const r=stage.getBoundingClientRect(),position={x:Math.min(200,r.width-30),y:180},data=new DataTransfer();data.items.add(new File([new Uint8Array(bytes)],'落点图片.png',{type:'image/png'}));data.items.add(new File(['落点文本'],'落点文本.txt',{type:'text/plain'}));stage.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,clientX:r.left+position.x,clientY:r.top+position.y,dataTransfer:data}));return position;},[...png]);
      try{await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.length===2,null,{timeout:15000});await page.waitForFunction(()=>window.openWorkbenchCanvas.workspace().assets.length>=2,null,{timeout:15000});}catch(error){console.log(JSON.stringify({viewport,status:await page.locator('#status').textContent(),snapshot:await snapshot(),errors,failed}));throw error;}const dropped=await snapshot();near(dropped.nodes[0].x,drop.x-170);near(dropped.nodes[0].y,drop.y-120);near(dropped.nodes[1].x,drop.x+40-170);near(dropped.nodes[1].y,drop.y+40-120);assert.deepEqual(dropped.viewport,{x:0,y:0,zoom:1});checks.push('File drop centers the first node at the actual world position, offsets subsequent files by 40px, and retains the viewport');

      for(const type of ['image','video','audio']){
        await load([{id:'M',type,title:'待替换'+type,x:20,y:100,width:340,height:240,source:null,...(type==='audio'?{}:{generation:{...config,mode:type}})}]);await clickHead('M');await page.locator('#selection-tools [data-action="upload-node"]').click();const picker=page.locator('#media-picker');await picker.locator('.media-picker-item').waitFor();assert.equal(await picker.locator('.media-picker-item').count(),1);assert.ok((await picker.locator('.media-picker-item').innerText()).includes(type==='image'?'下载图片':type==='video'?'下载视频':'下载音频'));const chooser=page.waitForEvent('filechooser');await picker.getByRole('button',{name:'导入本地素材',exact:true}).click();const input=await chooser;assert.equal(await input.element().getAttribute('accept'),type+'/*');await input.setFiles([]);await picker.locator('[data-media-close]').click();
      }
      await page.screenshot({path:path.join(outputDirectory,'board-input-final-'+viewport.width+'.png')});checks.push('Replacing image/video/audio shows only that media type and sets the matching native file input accept filter');
      const dimensions=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));assert.ok(dimensions.scroll<=dimensions.client+1);assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);checks.push('No page overflow, Console errors, runtime exceptions or external requests');results.push({viewport,checks,dialogs,errors,failed});
    }finally{await context?.close();await web?.close();if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-board-input-'))throw Error('Unexpected input fixture cleanup');await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100});}
  }
  const report={syntheticOnly:true,realServer:true,headless:true,systemClipboardUntouched:true,results};await writeFile(path.join(outputDirectory,'board-input-ui-results.json'),JSON.stringify(report,null,2)+'\n');return report;
}

test('original canvas keyboard, pointer and media input flows at 1440/1024/390',{skip:process.env.OWB_BOARD_INPUT_UI!=='1'?'Run with OWB_BOARD_INPUT_UI=1':false,timeout:120000},async()=>{
  let playwright;try{playwright=await import('playwright');}catch{for(const directory of await readdir(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx')).catch(()=>[])){try{playwright=await import(pathToFileURL(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx',directory,'node_modules/playwright/index.mjs')).href);break;}catch{}}}
  if(!playwright)throw Error('未找到Playwright。');const browser=await playwright.chromium.launch({headless:true});try{console.log(JSON.stringify(await runBoardInputUiTests(browser),null,2));}finally{await browser.close();}
});
