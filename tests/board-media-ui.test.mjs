import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createWorkbenchServer } from '../server/index.mjs';
import { createCanvasDocuments } from '../electron/canvas-documents.mjs';
import { createCanvasMedia } from '../electron/canvas-media.mjs';
import { parseCanvasFile } from '../server/canvas-formats.mjs';

const root=path.resolve(import.meta.dirname,'..');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY5sAAAAASUVORK5CYII=','base64');

/** Real local server/channel, fake native dialog callbacks and a local model fixture. */
export async function runBoardMediaUiTests(browser,{outputDirectory=path.join(root,'test-results')}={}) {
  await mkdir(outputDirectory,{recursive:true});const results=[];
  for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844}]){
    const directory=await mkdtemp(path.join(os.tmpdir(),'owb-board-media-ui-'));
    let service,model,context,documents,media;
    const upstream=[],singleCalls=[],singleDialogs=[],downloads=[],errors=[],failed=[],badResponses=[],checks=[],exportCalls=[],mediaRequests=[],batchCalls=[],directoryCalls=[],batchReadAttempts=[],batchReadBytes=[];
    let singleMode='cancel',legacySingleCalls=0,cancelExport=true,batchMode='cancel',directoryReadBaseline=0;
    const batchDirectory=path.join(directory,'batch-exports');await mkdir(batchDirectory);
    const secret=randomBytes(32),fixtureFile=path.join(directory,'下载样本.png');await writeFile(fixtureFile,png);
    const secrets={seal:async value=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',secret,iv),encrypted=Buffer.concat([cipher.update(value),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);},unseal:async value=>{const decipher=createDecipheriv('aes-256-gcm',secret,value.subarray(0,12));decipher.setAuthTag(value.subarray(12,28));return Buffer.concat([decipher.update(value.subarray(28)),decipher.final()]).toString('utf8');}};
    try{
      model=createServer(async(request,response)=>{
        try{const chunks=[];for await(const part of request)chunks.push(part);const bytes=Buffer.concat(chunks);assert.equal(request.url,'/v1/images/edits');assert.ok(bytes.includes(png));const text=bytes.toString('utf8');assert.equal((text.match(/name="image\[\]"/g)||[]).length,1);assert.match(text,/name="n"\r\n\r\n4/);upstream.push({path:request.url,text});response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({data:Array.from({length:4},()=>({b64_json:png.toString('base64')}))}));}catch(error){response.writeHead(500,{'Content-Type':'application/json'});response.end(JSON.stringify({error:error.message}));}
      });
      await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
      documents=createCanvasDocuments({dialog:{showSaveDialog:async options=>{exportCalls.push(options);return cancelExport?{canceled:true,filePath:''}:{canceled:false,filePath:path.join(directory,'导出当前画布.json')};}}});
      media=createCanvasMedia({dialog:{showSaveDialog:async options=>{singleDialogs.push(options);assert.equal(options.title,'图片和视频另存为');assert.deepEqual(options.filters,[{name:'图片原文件',extensions:['png']}]);return singleMode==='cancel'?{canceled:true,filePath:''}:{canceled:false,filePath:path.join(directory,'另存合成.png')};},showOpenDialog:async options=>{directoryCalls.push(options);assert.equal(options.title,'选择目标文件夹');assert.deepEqual(options.properties,['openDirectory','createDirectory']);assert.equal(batchReadAttempts.length,directoryReadBaseline,'lazy readers must not run before the one directory choice');return batchMode==='cancel'?{canceled:true,filePaths:[]}:{canceled:false,filePaths:[batchDirectory]};}}});
      const desktop={secrets,exportCanvasDocument:input=>documents.exportCanvas(input),
        libraryAction:async action=>{assert.equal(action,'list');return{directory,files:downloads,count:downloads.length};},
        resolveLibraryFile:async id=>{assert.equal(id,'fixture-download');return{filename:fixtureFile,mime:'image/png',size:png.length};},
        saveCanvasMedia:async()=>{legacySingleCalls++;throw Error('Canvas UI must use the non-replacing items route for one image too');},
        saveCanvasMediaMany:async items=>{assert.ok(items.every(item=>typeof item.read==='function'&&!Object.hasOwn(item,'bytes')));if(items.length===1){singleCalls.push(singleMode);if(singleMode==='empty')return{ok:true,saved:[],failed:[]};return media.saveMany(items.map(item=>({...item,read:async()=>{if(singleMode==='failure')throw Error('Synthetic single reader failure');const value=await item.read();assert.deepEqual(value.bytes,png);assert.equal(value.mime,'image/png');return value;}})));}assert.equal(items.length,2);batchCalls.push(items.map(({id,name})=>({id,name})));return media.saveMany(items.map((item,index)=>({...item,read:async()=>{batchReadAttempts.push(item.id);if(batchMode==='partial'&&index===1)throw Error('Synthetic item read failure');const value=await item.read();assert.deepEqual(value.bytes,png);assert.equal(value.mime,'image/png');batchReadBytes.push(item.id);return value;}})));},
      };
      service=await createWorkbenchServer({dataDir:path.join(directory,'data'),desktop,port:0});
      const call=async(route,method='GET',data)=>{const response=await fetch(service.url+'/api'+route,{method,...(data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
      const workspace=await call('/board-workspace'),boardId=workspace.activeId;
      await call('/board-workspace','PATCH',{folders:[{id:'synthetic-folder',title:'合成文件夹'}],assets:[{id:'folder-only',type:'image',title:'仅画布文件夹.png',x:0,y:0,width:340,height:240,folderId:'synthetic-folder',source:{url:pathToFileURL(fixtureFile).href,preview:'',resourceId:''}}]});
      const otherBoard=await call('/boards','POST',{title:'第二张合成画布',version:2,nodes:[],edges:[]});
      await call('/board-workspace','PATCH',{activeId:boardId});
      context=await browser.newContext({viewport,reducedMotion:'reduce'});const page=await context.newPage();page.setDefaultTimeout(5000);
      page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});page.on('requestfailed',request=>failed.push(request.url()));page.on('response',response=>{if(response.status()>=400)badResponses.push(response.status()+' '+response.url());});page.on('download',()=>assert.fail('Media save must not use browser download'));
      page.on('request',request=>{if(request.url().endsWith('/api/canvas/media/save')&&request.method()==='POST')mediaRequests.push(request.postDataJSON());});
      await context.route('**/*',route=>new URL(route.request().url()).origin===service.url?route.continue():route.abort());
      await page.goto(service.url+'/board.html?id='+boardId);await page.waitForFunction(()=>window.openWorkbenchCanvas?.snapshot()?.id);
      await page.getByRole('button',{name:'资产',exact:true}).click();await page.getByRole('button',{name:'资产文件夹 合成文件夹',exact:true}).click();
      await page.locator('#asset-navigation').getByRole('button',{name:'添加',exact:true}).click();
      const picker=page.getByRole('dialog',{name:'选择素材',exact:true});await picker.waitFor({state:'visible'});await picker.getByText('暂无匹配素材，请导入本地素材。',{exact:true}).waitFor();
      assert.equal(await picker.getByText('仅画布文件夹.png',{exact:true}).count(),0);
      const pickerGeometry=await picker.boundingBox();assert.ok(pickerGeometry.x>=0&&pickerGeometry.x+pickerGeometry.width<=viewport.width);assert.ok(pickerGeometry.y>=0&&pickerGeometry.y+pickerGeometry.height<=viewport.height);
      if(viewport.width===1440)assert.equal(pickerGeometry.width,555);
      await page.screenshot({path:path.join(outputDirectory,'board-media-picker-'+viewport.width+'.png')});
      checks.push('asset add opens the original media modal; canvas-folder-only records do not leak into its source list');
      const chooser=page.waitForEvent('filechooser');await picker.getByRole('button',{name:'导入本地素材',exact:true}).click();await(await chooser).setFiles({name:'合成参考.png',mimeType:'image/png',buffer:png});
      await picker.waitFor({state:'hidden'});await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.length===1);
      const imageId=await page.evaluate(()=>window.openWorkbenchCanvas.snapshot().nodes[0].id);
      await page.waitForFunction(id=>window.openWorkbenchCanvas.workspace().assets.some(asset=>asset.source?.resourceId&&asset.folderId==='synthetic-folder'&&asset.title==='合成参考.png'),imageId);
      assert.equal((await call('/state')).assets.length,1);
      assert.equal((await call('/state')).assets[0].origin,'canvas-local');
      await page.locator('#asset-navigation').getByRole('button',{name:'添加',exact:true}).click();await picker.getByText('暂无匹配素材，请导入本地素材。',{exact:true}).waitFor();assert.equal(await picker.getByRole('button',{name:'合成参考.png 图片',exact:true}).count(),0);await picker.locator('[data-media-close]').click();
      checks.push('local chooser closes the modal, adds one node and saves its asset in the selected folder');
      await page.waitForFunction(id=>!localStorage.getItem('owb-board-draft-'+id),boardId);
      const imported=await page.evaluate(()=>window.openWorkbenchCanvas.snapshot()),image=imported.nodes[0];
      await call('/boards/'+boardId,'PATCH',{...imported,nodes:[...imported.nodes,{id:'synthetic-text',type:'text',title:'引用说明',text:'仅出现一次的合成说明',x:image.x-400,y:image.y,width:340,height:240}],edges:[{id:'synthetic-text-edge',from:'synthetic-text',to:imageId}]});
      await page.reload();await page.waitForFunction(()=>window.openWorkbenchCanvas?.snapshot()?.nodes.length===2);await page.locator('#sidebar-list [data-id="'+imageId+'"]').click();
      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      await page.locator('#selection-tools').getByRole('button',{name:'编辑',exact:true}).click();const composer=page.locator('#composer');await composer.waitFor({state:'visible'});
      assert.equal(await page.evaluate(()=>window.openWorkbenchCanvas.snapshot().nodes.length),2);
      await composer.getByRole('button',{name:'引用 合成参考.png 图片1',exact:true}).waitFor();
      assert.equal(await composer.getByRole('button',{name:'生成',exact:true}).isDisabled(),true);
      await composer.getByText('请先配置模型渠道',{exact:true}).waitFor();
      checks.push('existing source image edits the same node and automatically supplies itself as 图片1; unconfigured generation is disabled');
      await page.locator('.board-topbar').getByRole('button',{name:'配置',exact:true}).click();const channel=page.getByRole('dialog',{name:'模型渠道',exact:true});
      await channel.getByLabel('服务地址',{exact:true}).fill('http://127.0.0.1:'+model.address().port);await channel.getByLabel('API Key',{exact:true}).fill('synthetic-local-model-key');await channel.getByLabel('生图模型',{exact:true}).fill('image-fixture');await channel.getByLabel('文本模型',{exact:true}).fill('text-fixture');await channel.getByRole('button',{name:'保存',exact:true}).click();await channel.waitFor({state:'hidden'});
      await composer.getByRole('combobox',{name:'生图模型',exact:true}).selectOption('image-fixture');
      await composer.getByRole('button',{name:'引用 合成参考.png 图片1',exact:true}).click();
      await composer.getByRole('textbox',{name:'生成提示词',exact:true}).fill('重绘 @图片1，采用 @文本1。');
      await composer.getByRole('button',{name:'生成参数',exact:true}).click();const params=page.getByRole('dialog',{name:'生成参数',exact:true});await params.getByRole('combobox',{name:'张数',exact:true}).selectOption('4');await params.getByRole('combobox',{name:'质量',exact:true}).selectOption('high');await params.getByRole('button',{name:'关闭生成参数',exact:true}).click();await params.waitFor({state:'hidden'});
      const composerGeometry=await composer.boundingBox();assert.ok(composerGeometry.x>=0&&composerGeometry.x+composerGeometry.width<=viewport.width+1);assert.ok(composerGeometry.y>=0&&composerGeometry.y+composerGeometry.height<=viewport.height);
      const controls=await composer.locator('button,textarea,select').evaluateAll(nodes=>nodes.filter(node=>!node.hidden&&node.getBoundingClientRect().width).map(node=>{const box=node.getBoundingClientRect(),hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);return{name:node.getAttribute('aria-label')||node.textContent,hit:hit===node||node.contains(hit)}}));assert.ok(controls.every(control=>control.hit),JSON.stringify(controls));
      await page.screenshot({path:path.join(outputDirectory,'board-image-edit-'+viewport.width+'.png')});
      await composer.getByRole('button',{name:'生成',exact:true}).click();try{await page.waitForFunction(id=>window.openWorkbenchCanvas.snapshot().nodes.find(node=>node.id===id)?.job?.phase==='succeeded',imageId,{timeout:12000});}catch(error){throw Error(error.message+' '+JSON.stringify(await page.evaluate(()=>({board:window.openWorkbenchCanvas.snapshot(),status:document.querySelector('#status').textContent})))+' upstream '+JSON.stringify(upstream)+' network '+JSON.stringify({errors,failed,badResponses}));}
      const generated=await page.evaluate(()=>window.openWorkbenchCanvas.snapshot());assert.equal(generated.nodes.length,5);const original=generated.nodes.find(node=>node.id===imageId);assert.equal(original.job.resultNodeId,imageId);assert.ok(original.source.resourceId);assert.equal(upstream.length,1);assert.equal(upstream[0].text.includes('重绘 @图片1，采用 仅出现一次的合成说明。'),true);assert.equal(upstream[0].text.split('仅出现一次的合成说明').length-1,1);
      const assets=(await call('/state')).assets;assert.equal(assets.length,5);for(const node of generated.nodes.filter(node=>node.type==='image')){assert.ok(node.source?.resourceId);const response=await fetch(service.url+'/media/'+node.source.resourceId);assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);}
      checks.push('composer generation sends one self-image multipart edit with n=4 through the real server; first result replaces original and three new images are canonical assets');
      checks.push('stable @ references include the source image once and substitute linked text once without prepending it again');
      await composer.getByRole('button',{name:'关闭提示词编辑',exact:true}).click();
      const singleProtected=path.join(directory,'另存合成.png'),singleProtectedBytes=Buffer.from('Keep existing synthetic single media');await writeFile(singleProtected,singleProtectedBytes);
      async function singleSave(mode){singleMode=mode;const requestsBefore=mediaRequests.length;const reply=page.waitForResponse(response=>response.url().endsWith('/api/canvas/media/save')&&response.request().method()==='POST');await page.locator('#selection-tools').getByRole('button',{name:'选中图片和视频另存为',exact:true}).click();const response=await reply;assert.equal(response.status(),200);const value=await response.json();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));assert.equal(mediaRequests.length,requestsBefore+1);assert.equal(mediaRequests.at(-1).items.length,1);assert.equal(mediaRequests.at(-1).items[0].id,imageId);assert.equal(Object.hasOwn(mediaRequests.at(-1),'source'),false);assert.equal(legacySingleCalls,0);return value;}
      const canceledSingle=await singleSave('cancel');assert.equal(canceledSingle.canceled,true);assert.equal(canceledSingle.saved.length,0);assert.equal((await page.locator('#status').textContent()).includes('已另存媒体'),false);
      const savedSingle=await singleSave('success');assert.equal(savedSingle.saved.length,1);assert.equal(savedSingle.failed.length,0);assert.equal(savedSingle.saved[0].name,'另存合成 (2).png');assert.deepEqual(await readFile(savedSingle.saved[0].filePath),png);assert.deepEqual(await readFile(singleProtected),singleProtectedBytes);await page.getByRole('status').getByText('已另存媒体',{exact:true}).waitFor();
      const emptySingle=await singleSave('empty');assert.equal(emptySingle.saved.length,0);assert.equal(emptySingle.failed.length,0);assert.equal((await page.locator('#status').textContent()).includes('已另存媒体'),false);assert.equal(await page.locator('#status').getAttribute('class'),'error');
      const failedSingle=await singleSave('failure');assert.equal(failedSingle.saved.length,0);assert.equal(failedSingle.failed.length,1);assert.equal(await page.locator('#status').textContent(),'已另存 0 项，1 项失败。');assert.equal(await page.locator('#status').getAttribute('class'),'error');assert.deepEqual(await readFile(singleProtected),singleProtectedBytes);assert.equal(singleDialogs.length,2);assert.equal(directoryCalls.length,0);assert.deepEqual((await readdir(directory)).filter(name=>name.startsWith('另存合成')).sort(),['另存合成 (2).png','另存合成.png'].sort());
      await page.screenshot({path:path.join(outputDirectory,'board-media-single-'+viewport.width+'.png')});
      checks.push('one selected image uses items/saveMany with one SaveDialog, never replaces an existing target and writes identical numbered bytes; cancel, reader failure and empty saved arrays never report success');
      await page.getByRole('button',{name:'重置视图',exact:true}).click();
      const pair=generated.nodes.filter(node=>node.type==='image').slice(0,2);
      await page.locator('[data-node="'+pair[0].id+'"] .node-body').click();await page.locator('[data-node="'+pair[1].id+'"] .node-body').click({modifiers:['Control']});
      const protectedFile=path.join(batchDirectory,pair[0].title),protectedBytes=Buffer.from('Synthetic existing file must stay unchanged');await writeFile(protectedFile,protectedBytes);
      async function batchSave(mode){batchMode=mode;directoryReadBaseline=batchReadAttempts.length;const requestsBefore=mediaRequests.length,dialogsBefore=directoryCalls.length,batchesBefore=batchCalls.length;const reply=page.waitForResponse(response=>response.url().endsWith('/api/canvas/media/save')&&response.request().method()==='POST');await page.locator('#selection-tools').getByRole('button',{name:'选中图片和视频另存为',exact:true}).click();const response=await reply;assert.equal(response.status(),200);const value=await response.json();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));assert.equal(mediaRequests.length,requestsBefore+1);assert.equal(directoryCalls.length,dialogsBefore+1);assert.equal(batchCalls.length,batchesBefore+1);assert.equal(singleCalls.length,4);assert.equal(singleDialogs.length,2,'batch save must not open per-item single Save dialogs');const request=mediaRequests.at(-1);assert.equal(request.items.length,2);assert.deepEqual(request.items.map(item=>item.id),pair.map(node=>node.id));assert.equal(Object.hasOwn(request,'source'),false);return value;}
      const cancelledBatch=await batchSave('cancel');assert.equal(cancelledBatch.canceled,true);assert.equal(cancelledBatch.saved.length,0);assert.equal(batchReadAttempts.length,0);assert.deepEqual(await readdir(batchDirectory),[pair[0].title]);assert.equal((await page.locator('#status').textContent()).includes('已另存媒体'),false);
      const completeBatch=await batchSave('success');assert.equal(completeBatch.ok,true);assert.equal(completeBatch.saved.length,2);assert.equal(completeBatch.failed.length,0);assert.equal(batchReadAttempts.length,2);assert.equal(batchReadBytes.length,2);assert.equal(completeBatch.saved[0].name,path.parse(pair[0].title).name+' (2).png');for(const item of completeBatch.saved)assert.deepEqual(await readFile(item.filePath),png);assert.deepEqual(await readFile(protectedFile),protectedBytes);await page.getByRole('status').getByText('已另存媒体',{exact:true}).waitFor();
      const partialBatch=await batchSave('partial');assert.equal(partialBatch.ok,false);assert.equal(partialBatch.saved.length,1);assert.equal(partialBatch.failed.length,1);assert.equal(batchReadAttempts.length,4);assert.equal(batchReadBytes.length,3);assert.deepEqual(await readFile(partialBatch.saved[0].filePath),png);assert.deepEqual(await readFile(protectedFile),protectedBytes);assert.equal(await page.locator('#status').textContent(),'已另存 1 项，1 项失败。');assert.equal(await page.locator('#status').getAttribute('class'),'error');assert.equal((await readdir(batchDirectory)).some(name=>name.startsWith('.owb-media-')),false);
      await page.screenshot({path:path.join(outputDirectory,'board-media-batch-'+viewport.width+'.png')});
      checks.push('two selected images use one POST and one directory choice per attempt; cancel runs no readers, full save preserves collisions and bytes, partial failure never claims full success');
      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();await page.getByRole('button',{name:'画布',exact:true}).click();await page.locator('#sidebar-list [data-id="'+imageId+'"]').click();if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      assert.equal(assets.filter(asset=>asset.origin==='canvas-generation').length,4);
      await page.locator('#selection-tools').getByRole('button',{name:'上传',exact:true}).click();await picker.getByText('暂无匹配素材，请导入本地素材。',{exact:true}).waitFor();assert.equal(await picker.locator('.media-picker-item').count(),0);await picker.locator('[data-media-close]').click();
      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      downloads.push({id:'fixture-download',name:'下载样本.png',size:png.length,mime:'image/png',type:'image',modifiedAt:new Date().toISOString()});
      await page.getByRole('button',{name:'资产',exact:true}).click();await page.getByRole('button',{name:'资产文件夹 合成文件夹',exact:true}).click();await page.locator('#asset-navigation').getByRole('button',{name:'添加',exact:true}).click();await picker.getByRole('button',{name:'下载样本.png 图片',exact:true}).click();await picker.waitFor({state:'hidden'});await page.waitForFunction(()=>window.openWorkbenchCanvas.snapshot().nodes.length===6);
      assert.equal((await call('/state')).assets.length,6);
      checks.push('download library selection imports by opaque id via the real server, then adds a canonical asset and node');
      if(viewport.width===390)await page.locator('label[for="sidebar-collapse"]').click();
      await page.locator('#menu-button').click();
      let exportResponse=page.waitForResponse(response=>response.url().endsWith('/api/canvas/export')&&response.request().method()==='POST');
      await page.locator('#board-menu').getByRole('button',{name:'导出当前画布',exact:true}).click();assert.deepEqual(await(await exportResponse).json(),{canceled:true});assert.equal(exportCalls.length,1);assert.equal((await page.locator('#status').textContent()).includes('已导出当前画布'),false);
      cancelExport=false;exportResponse=page.waitForResponse(response=>response.url().endsWith('/api/canvas/export')&&response.request().method()==='POST');await page.locator('#board-menu').getByRole('button',{name:'导出当前画布',exact:true}).click();assert.deepEqual(await(await exportResponse).json(),{saved:true});await page.getByRole('status').getByText('已导出当前画布',{exact:true}).waitFor();
      const exported=await readFile(path.join(directory,'导出当前画布.json')),expected=await call('/boards/'+boardId+'/export');assert.equal(exported.at(-1),10);assert.deepEqual(JSON.parse(exported),expected);assert.deepEqual(parseCanvasFile(exported).canvases,[expected.canvas]);assert.equal(exportCalls.length,2);assert.equal(exportCalls[0].title,'导出当前画布');assert.deepEqual(exportCalls[0].filters,[{name:'画布文件',extensions:['json']}]);assert.equal(exportCalls[0].defaultPath,expected.canvas.title+'.json');await page.locator('#menu-button').click();
      checks.push('native canvas export cancel never reports success; confirmed real module writes unchanged manager-canvas wrapper and LF via atomic save');
      await page.locator('#menu-button').click();await page.locator('#board-menu summary').click();
      assert.equal(await page.locator('#canvas-list select').count(),0);assert.equal(await page.locator('#canvas-list button').count(),2);assert.equal(await page.locator('#board-menu details').getByRole('button',{name:'导入画布',exact:true}).count(),1);assert.equal(await page.locator('#board-menu details').getByRole('button',{name:'保存',exact:true}).count(),1);assert.equal(await page.getByRole('button',{name:'导出工作区',exact:true}).count(),0);
      await page.locator('#canvas-list').getByRole('button',{name:'第二张合成画布',exact:true}).click();await page.waitForFunction(id=>window.openWorkbenchCanvas.snapshot().id===id,otherBoard.id);
      const dimensions=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));assert.deepEqual([dimensions.width,dimensions.height],[viewport.width,viewport.height]);assert.ok(dimensions.scroll<=dimensions.client+1,JSON.stringify(dimensions));
      checks.push('switch menu uses canvas buttons with nested import/save, no extra workspace export; all viewport boundaries remain inside the page');
      assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);assert.deepEqual(badResponses,[]);
      results.push({viewport,checks,errors,failed,badResponses,mediaExports:{singleRequests:singleCalls.length,singleSaveDialogs:singleDialogs.length,legacySingleCalls,batchRequests:batchCalls.length,directoryChoices:directoryCalls.length,lazyReadAttempts:batchReadAttempts.length,successfulByteReads:batchReadBytes.length,partialFailures:partialBatch.failed.length}});
    }finally{
      await context?.close();await service?.close();await documents?.close();await media?.close();if(model)await new Promise(resolve=>model.close(resolve));
      if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-board-media-ui-'))throw Error('Unexpected board UI cleanup path');await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100});
    }
  }
  const report={syntheticOnly:true,realServer:true,results};await writeFile(path.join(outputDirectory,'board-media-ui-results.json'),JSON.stringify(report,null,2)+'\n');return report;
}

test('board media picker/edit/native-save UI on real local HTTP at 1440,1024,390',{skip:process.env.OWB_BOARD_MEDIA_UI!=='1'?'Run with OWB_BOARD_MEDIA_UI=1, or import runBoardMediaUiTests with Playwright MCP':false,timeout:90000},async()=>{
  let playwright;try{playwright=await import('playwright');}catch{const cache=path.join(process.env.LOCALAPPDATA,'npm-cache/_npx');for(const directory of await readdir(cache).catch(()=>[])){try{playwright=await import(pathToFileURL(path.join(cache,directory,'node_modules/playwright/index.mjs')).href);break;}catch{}}}
  if(!playwright)throw Error('未找到Playwright。');const browser=await playwright.chromium.launch({headless:true});try{console.log(JSON.stringify(await runBoardMediaUiTests(browser),null,2));}finally{await browser.close();}
});
