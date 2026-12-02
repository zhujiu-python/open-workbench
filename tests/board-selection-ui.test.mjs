import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createWorkbenchServer } from '../server/index.mjs';

const root=path.resolve(import.meta.dirname,'..');
const near=(a,b)=>assert.ok(Math.abs(a-b)<.00001,`${a} differs from ${b}`);
export async function runBoardSelectionUiTests(browser,{outputDirectory=path.join(root,'test-results')}={}){
  await mkdir(outputDirectory,{recursive:true});const results=[];
  for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844}]){
    const directory=await mkdtemp(path.join(os.tmpdir(),'owb-board-selection-'));let web,context;
    const checks=[],errors=[],failed=[];let nativeClipboard='';
    try{
      web=await createWorkbenchServer({dataDir:directory,port:0,desktop:{writeCanvasClipboard:async text=>{nativeClipboard=text;return{copied:true};},readCanvasClipboard:async()=>({text:nativeClipboard})}});
      const response=await fetch(web.url+'/api/boards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:2,title:'合成多选',nodes:[
        {id:'a',type:'text',title:'A',text:'合成 A',x:100,y:200,width:200,height:150,fontSize:13},
        {id:'b',type:'text',title:'B',text:'合成 B',x:350,y:310,width:160,height:190,fontSize:13},
        {id:'c',type:'text',title:'C',text:'合成 C',x:580,y:480,width:120,height:130,fontSize:13},
      ],edges:[]})});assert.equal(response.ok,true);const board=await response.json();
      context=await browser.newContext({viewport,reducedMotion:'reduce'});const page=await context.newPage();page.setDefaultTimeout(5000);
      await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.syntheticClipboard=value;}}}));
      await context.route('**/*',route=>new URL(route.request().url()).origin===web.url?route.continue():route.abort());
      page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});page.on('requestfailed',request=>failed.push(request.url()));page.on('dialog',dialog=>dialog.accept());
      await page.goto(web.url+'/board.html?id='+board.id);await page.waitForFunction(()=>window.openWorkbenchCanvas?.snapshot()?.nodes.length===3);
      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      await page.getByRole('button',{name:'重置视图',exact:true}).click();
      async function selectAll(){await page.locator('#stage').focus();await page.keyboard.press('Control+a');await page.locator('#arrangement-tools').waitFor({state:'visible'});}
      const geometry=()=>page.evaluate(()=>window.openWorkbenchCanvas.snapshot().nodes.map(({id,x,y,width,height,fontSize})=>({id,x,y,width,height,fontSize})));
      async function undo(before){await page.locator('#stage').focus();await page.keyboard.press('Control+z');assert.deepEqual(await geometry(),before);}
      await selectAll();assert.equal(await page.locator('#node-action-tools').isVisible(),false);assert.equal(await page.locator('#arrangement-tools select').count(),0);
      for(const [label,relation]of [
        ['左对齐',list=>list.forEach(n=>near(n.x,100))],['右对齐',list=>list.forEach(n=>near(n.x+n.width,700))],
        ['顶部对齐',list=>list.forEach(n=>near(n.y,200))],['底部对齐',list=>list.forEach(n=>near(n.y+n.height,610))],
        ['水平居中',list=>list.forEach(n=>near(n.x+n.width/2,400))],['垂直居中',list=>list.forEach(n=>near(n.y+n.height/2,405))],
      ]){
        const before=await geometry();await page.locator('#arrangement-tools').getByRole('button',{name:'对齐',exact:true}).click();const popup=page.getByRole('toolbar',{name:'对齐方式',exact:true});await popup.waitFor({state:'visible'});assert.equal(await popup.getByRole('button').count(),6);
        await popup.getByRole('button',{name:label,exact:true}).click();assert.equal(await popup.isVisible(),false);const after=await geometry();relation(after);assert.notDeepEqual(after,before);await undo(before);checks.push(label+' changes actual coordinates and undo restores every original field');
      }
      for(const [label,verify]of [
        ['宫格排列',list=>{for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++){const a=list[i],b=list[j];assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y);}}],
        ['水平排列',list=>{list.forEach(n=>near(n.y+n.height/2,list[0].y+list[0].height/2));const ordered=list.slice().sort((a,b)=>a.x-b.x);for(let i=1;i<ordered.length;i++)assert.ok(ordered[i].x>=ordered[i-1].x+ordered[i-1].width+31);} ],
        ['垂直排列',list=>{list.forEach(n=>near(n.x+n.width/2,list[0].x+list[0].width/2));const ordered=list.slice().sort((a,b)=>a.y-b.y);for(let i=1;i<ordered.length;i++)assert.ok(ordered[i].y>=ordered[i-1].y+ordered[i-1].height+31);} ],
        ['统一大小',list=>list.forEach(n=>{assert.equal(n.width,200);assert.equal(n.height,190);})],
      ]){const before=await geometry();await page.locator('#arrangement-tools').getByRole('button',{name:label,exact:true}).click();const after=await geometry();verify(after);assert.notDeepEqual(after,before);await undo(before);checks.push(label+' changes geometry through its independent button and is fully undoable');}
      const beforeFont=await geometry();await page.getByRole('combobox',{name:'文本字号',exact:true}).selectOption('20');assert.ok((await geometry()).every(node=>node.fontSize===20));await undo(beforeFont);assert.equal(await page.getByRole('combobox',{name:'文本字号',exact:true}).inputValue(),'13');checks.push('multi-selection font control changes all selected texts and undo restores both their sizes and the visible control');
      const more=page.getByRole('button',{name:'更多选中节点操作',exact:true}),menu=page.locator('#node-action-tools');
      await more.click();await menu.waitFor({state:'visible'});assert.equal(await page.locator('#arrangement-tools').isVisible(),true);assert.equal(await menu.getByRole('button').count(),4);
      await page.screenshot({path:path.join(outputDirectory,'board-selection-more-'+viewport.width+'.png')});
      await more.click();await menu.waitFor({state:'hidden'});await page.getByRole('button',{name:'对齐',exact:true}).click();await page.locator('#alignment-options').waitFor({state:'visible'});await more.click();await menu.waitFor({state:'visible'});assert.equal(await page.locator('#alignment-options').isVisible(),false);
      const clipboardWrite=page.waitForResponse(response=>response.url().endsWith('/api/canvas/clipboard/write')&&response.request().method()==='POST');await menu.getByRole('button',{name:'复制',exact:true}).click();await clipboardWrite;const copied=JSON.parse(nativeClipboard||await page.evaluate(()=>window.syntheticClipboard));assert.equal(copied.format,'manager-canvas-selection');assert.deepEqual(copied.nodes.map(node=>node.id),['a','b','c']);
      await menu.getByRole('button',{name:'加入我的资产',exact:true}).click();await page.waitForFunction(()=>window.openWorkbenchCanvas.workspace().assets.length===3);
      checks.push('more preserves the arrangement dock, toggles back, dismisses alignment, copies synthetic nodes and saves three assets');
      const beforeGroup=await geometry();await menu.getByRole('button',{name:'组合选中节点',exact:true}).click();await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.some(node=>node.type==='group'));
      assert.equal(await page.locator('#arrangement-tools').isVisible(),false);await page.getByRole('button',{name:'取消组合',exact:true}).waitFor();const group=await page.evaluate(()=>window.openWorkbenchCanvas.snapshot().nodes.find(node=>node.type==='group'));assert.deepEqual(group.members,['a','b','c']);await undo(beforeGroup);await selectAll();
      await more.click();await menu.getByRole('button',{name:'删除',exact:true}).click();await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.length===0);await undo(beforeGroup);await selectAll();checks.push('more group/delete really change only synthetic nodes, switch toolbar mode and undo restores the original geometry');
      await page.getByRole('button',{name:'对齐',exact:true}).click();await page.locator('#alignment-options').waitFor({state:'visible'});await page.screenshot({path:path.join(outputDirectory,'board-selection-align-'+viewport.width+'.png')});await page.locator('#stage').focus();await page.keyboard.press('Escape');assert.equal(await page.locator('#alignment-options').isVisible(),false);assert.equal(await page.locator('#selection-tools').isVisible(),false);
      const dimension=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));assert.ok(dimension.scroll<=dimension.client+1);assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);checks.push('Escape exits multi-selection menus; viewport has no page overflow or Console/runtime errors');results.push({viewport,checks,errors,failed});
    }finally{await context?.close();await web?.close();if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-board-selection-'))throw Error('Unexpected selection fixture cleanup');await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100});}
  }
  const report={syntheticOnly:true,realServer:true,results};await writeFile(path.join(outputDirectory,'board-selection-ui-results.json'),JSON.stringify(report,null,2)+'\n');return report;
}
test('board multi-selection controls change real geometry and undo at 1440/1024/390',{skip:process.env.OWB_BOARD_SELECTION_UI!=='1'?'Run with OWB_BOARD_SELECTION_UI=1':false,timeout:90000},async()=>{
  let playwright;try{playwright=await import('playwright');}catch{for(const directory of await readdir(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx')).catch(()=>[])){try{playwright=await import(pathToFileURL(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx',directory,'node_modules/playwright/index.mjs')).href);break;}catch{}}}
  if(!playwright)throw Error('未找到Playwright。');const browser=await playwright.chromium.launch({headless:true});try{console.log(JSON.stringify(await runBoardSelectionUiTests(browser),null,2));}finally{await browser.close();}
});
