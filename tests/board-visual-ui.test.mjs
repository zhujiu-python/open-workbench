import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkbenchServer } from '../server/index.mjs';

const root=path.resolve(import.meta.dirname,'..');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY5sAAAAASUVORK5CYII=','base64');

/** Original geometry facts, checked in our renderer with synthetic local media only. */
export async function runBoardVisualUiTests(browser,{outputDirectory=path.join(root,'test-results'),phase='current'}={}){
  await mkdir(outputDirectory,{recursive:true});
  const results=[],issues=[];
  for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844}]){
    const directory=await mkdtemp(path.join(os.tmpdir(),'owb-board-visual-'));
    let server,context;
    const checks=[],errors=[],failed=[],badResponses=[];
    const check=(name,run)=>{try{run();checks.push(name);}catch(error){issues.push({viewport,name,error:error.message});}};
    try{
      server=await createWorkbenchServer({dataDir:directory,port:0});
      const api=async(route,method='GET',body)=>{const response=await fetch(server.url+'/api'+route,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
      const asset=await api('/assets/upload','POST',{name:'合成参考.png',mime:'image/png',base64:png.toString('base64'),origin:'canvas-local'});
      const node=(id,type,x,extra={})=>({id,type,title:id==='T'?'合成说明 <b>':id==='I'?'合成参考.png':'图像生成',x,y:100,width:340,height:240,...extra});
      const config={mode:'image',platform:'doubao',model:'seedance2.0fast',duration:15,ratio:'16:9',prompt:'替换这里',count:3,quality:'auto',imageRatio:'1:1',reasoning:'auto'};
      const canvas=await api('/boards','POST',{version:2,title:'参考缩略图 · 同内容校准',nodes:[node('T','text',-380,{text:'仅本机合成内容'}),node('I','image',0,{source:asset.source}),node('C','config',420,{config})],edges:[{id:'text-ref',from:'T',to:'C'},{id:'image-ref',from:'I',to:'C'}]});
      context=await browser.newContext({viewport,reducedMotion:'reduce'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===server.url?route.continue():route.abort());
      const page=await context.newPage();page.setDefaultTimeout(6000);
      page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      page.on('requestfailed',request=>failed.push(request.url()));page.on('response',response=>{if(response.status()>=400)badResponses.push(response.status()+' '+response.url());});
      const open=async id=>{await page.goto(server.url+'/board.html?id='+id);await page.waitForFunction(id=>window.openWorkbenchCanvas?.snapshot()?.id===id,id);await page.locator('[data-action="focus-node"][data-id="C"]').click();if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();await page.locator('#selection-tools [data-action="configure-node"]').click();await page.locator('#composer').waitFor({state:'visible'});};
      await open(canvas.id);
      const geometry=()=>page.locator('#composer-references').evaluate(row=>({width:row.clientWidth,scrollWidth:row.scrollWidth,height:row.getBoundingClientRect().height,buttons:[...row.querySelectorAll('button')].map(button=>{const rect=button.getBoundingClientRect(),number=button.querySelector('.composer-reference-number');return{id:button.dataset.id,aria:button.getAttribute('aria-label'),title:button.title,width:rect.width,height:rect.height,top:rect.top,number:number?.textContent,numberHeight:number?.getBoundingClientRect().height};})}));
      const normal=await geometry();
      check('Reference tiles keep the original 48×48 size and a single horizontal row',()=>{assert.equal(normal.height,48);assert.ok(normal.buttons.every(button=>button.width===48&&button.height===48));assert.equal(new Set(normal.buttons.map(button=>button.top)).size,1);});
      check('Each reference has its own bottom number and full accessible title',()=>{assert.deepEqual(normal.buttons.slice(0,2).map(button=>[button.number,button.numberHeight]),[['文本1',14],['图片1',14]]);assert.equal(normal.buttons[1].aria,'引用 合成参考.png 图片1');assert.equal(normal.buttons[1].title,'合成参考.png · 图片1');});
      const image=await page.locator('#composer-references [data-id="I"] img').evaluateAll(images=>images.map(image=>({src:image.getAttribute('src'),alt:image.alt,loaded:image.complete&&image.naturalWidth>0,fit:getComputedStyle(image).objectFit})));
      check('The image tile loads its canonical local thumbnail; text remains escaped',()=>{assert.equal(image.length,1);assert.equal(image[0].src,asset.url);assert.equal(image[0].alt,'合成参考.png');assert.equal(image[0].loaded,true);assert.equal(image[0].fit,'cover');});
      assert.equal(await page.locator('#composer-references b').count(),0);
      const bounds=await page.locator('#composer').evaluate(element=>{const rect=element.getBoundingClientRect();return{x:rect.x,right:rect.right,bottom:rect.bottom,screenWidth:innerWidth,screenHeight:innerHeight,scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth};});
      check('Desktop and narrow boundary remain in the viewport without document overflow',()=>{assert.ok(bounds.scroll<=bounds.client+1);assert.ok(bounds.x>=0&&bounds.right<=bounds.screenWidth&&bounds.bottom<=bounds.screenHeight);});
      const screenshot=path.join(outputDirectory,`board-reference-visual-${phase}-${viewport.width}.png`);await page.screenshot({path:screenshot});
      const prompt=page.locator('#composer-prompt');await prompt.fill('左 替换 右');await prompt.evaluate(input=>{input.focus();input.setSelectionRange(2,4);});await page.locator('#composer-references [data-id="I"]').click();
      assert.equal(await prompt.inputValue(),'左 @图片1 右');assert.equal(await page.evaluate(()=>window.openWorkbenchCanvas.snapshot().nodes.find(node=>node.id==='C').config.prompt),'左 @{I} 右');checks.push('Clicking a thumbnail replaces only the selected text and retains stable reference IDs');
      const extra=Array.from({length:15},(_,i)=>node('R'+i,'text',-800-i*380,{title:'额外参考 '+i,text:'合成 '+i}));
      const long=await api('/boards','POST',{version:2,title:'单行参考滚动校准',nodes:[...extra,node('C','config',420,{config})],edges:extra.map((item,index)=>({id:'r'+index,from:item.id,to:'C'}))});
      await open(long.id);const overflowing=await geometry();
      check('Many references overflow horizontally instead of wrapping or shrinking',()=>{assert.ok(overflowing.scrollWidth>overflowing.width);assert.equal(overflowing.height,48);assert.ok(overflowing.buttons.every(button=>button.width===48&&button.height===48));assert.equal(new Set(overflowing.buttons.map(button=>button.top)).size,1);});
      await page.locator('#composer-references [data-id="R14"]').click();assert.match(await prompt.inputValue(),/@文本15/);assert.ok(await page.locator('#composer-references').evaluate(row=>row.scrollLeft>0),'Clicking the last reference must scroll its own row');
      await page.locator('[data-action="close-composer"]').click();
      const zoom=await page.locator('#zoom-slider').evaluate(slider=>({width:slider.getBoundingClientRect().width,height:slider.getBoundingClientRect().height,resetWidth:document.querySelector('#zoom-label').getBoundingClientRect().width}));
      check('Zoom slider and reset button use the original 70×20 and 30px dimensions',()=>{assert.deepEqual(zoom,{width:70,height:20,resetWidth:30});});
      await page.locator('#zoom-slider').fill('130');await page.locator('#zoom-slider').dispatchEvent('input');assert.equal(await page.evaluate(()=>window.openWorkbenchCanvas.snapshot().viewport.zoom),1.3);
      if(viewport.width===1440){
        await page.setViewportSize({width:1440,height:700});await open(canvas.id);
        const compact=await geometry(),size=await page.locator('#composer-prompt').evaluate(input=>({height:input.getBoundingClientRect().height,resize:getComputedStyle(input).resize}));
        check('At 720px or shorter, original compact references are 28px and prompt is fixed 56px',()=>{assert.equal(compact.height,28);assert.ok(compact.buttons.every(button=>button.width===28&&button.height===28));assert.deepEqual(size,{height:56,resize:'none'});});
        await page.screenshot({path:path.join(outputDirectory,`board-reference-compact-${phase}.png`)});
      }
      assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);assert.deepEqual(badResponses,[]);
      results.push({viewport,checks,normal,overflowing,zoom,screenshot,errors,failed,badResponses});
    }finally{
      await context?.close();await server?.close();
      assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('owb-board-visual-'));await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100});
    }
  }
  const report={syntheticOnly:true,headless:true,realServer:true,noExternalRequests:true,phase,results,issues};await writeFile(path.join(outputDirectory,`board-visual-ui-${phase}.json`),JSON.stringify(report,null,2)+'\n');
  assert.deepEqual(issues,[]);return report;
}

test('original reference thumbnail geometry and zoom controls at desktop and narrow widths',{skip:process.env.OWB_BOARD_VISUAL_UI!=='1'?'Run with OWB_BOARD_VISUAL_UI=1':false,timeout:120000},async()=>{
  let playwright;try{playwright=await import('playwright');}catch{for(const directory of await readdir(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx')).catch(()=>[])){try{playwright=await import(pathToFileURL(path.join(process.env.LOCALAPPDATA,'npm-cache/_npx',directory,'node_modules/playwright/index.mjs')).href);break;}catch{}}}
  assert.ok(playwright,'Playwright is required');const browser=await playwright.chromium.launch({headless:true});try{console.log(JSON.stringify(await runBoardVisualUiTests(browser,{phase:process.env.OWB_BOARD_VISUAL_PHASE||'current'}),null,2));}finally{await browser.close();}
});
