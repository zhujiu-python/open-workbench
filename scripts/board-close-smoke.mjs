import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root=path.resolve(import.meta.dirname,'..');
const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-board-close-')));
const profile=path.join(directory,'profile'),output=path.join(root,'test-results');await mkdir(profile);await mkdir(output,{recursive:true});

// Serialized into a disposable launcher which imports the unmodified real main entry.
async function nativePhase({directory,profile,output,phase}){
  const checks=[],closeEvents=[],dialogs=[],trace=[];
  let main,board,origin,boardId,blockWrites=false,rejected=0,acceptedWrites=0,finishing=false,expectedTitle='',resultWritten=false;
  const boardsFile=path.join(profile,'boards.json');
  const log=value=>{trace.push(value);appendFileSync(path.join(directory,phase+'.trace'),value+'\n');};
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function until(fn,label,timeout=16000){const started=Date.now();while(Date.now()-started<timeout){const value=await fn();if(value)return value;await pause(30);}throw Error(label+' not reached');}
  const disk=()=>JSON.parse(readFileSync(boardsFile,'utf8'));
  const diskTitle=()=>disk().canvases.find(canvas=>canvas.id===boardId)?.title;
  async function call(route,method='GET',data){const response=await fetch(origin+'/api'+route,{method,...(data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});const value=await response.json();assert.equal(response.ok,true,JSON.stringify(value));return value;}
  const state=window=>window.webContents.executeJavaScript('({board:window.openWorkbenchCanvas?.snapshot(),status:document.querySelector("#status")?.textContent,draft:window.openWorkbenchCanvas?.snapshot()?.id?localStorage.getItem("owb-board-draft-"+window.openWorkbenchCanvas.snapshot().id):null})');
  async function screenshot(window,name){await window.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');const image=await window.webContents.capturePage();assert.ok(!image.isEmpty());await writeFile(path.join(output,name),image.toPNG());}
  function observeClose(window,target){window.on('close',event=>{closeEvents.push({target,prevented:event.defaultPrevented,title:diskTitle()});});}
  async function title(value){const edited=await board.webContents.executeJavaScript(`(()=>{const input=document.querySelector('#board-title');input.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));return{title:window.openWorkbenchCanvas.snapshot().title,editing:!input.readOnly};})()`);assert.equal(edited.title,value);assert.equal(edited.editing,true);}
  async function openBoard(){await call('/desktop/tools/boards','POST',{});const found=await until(()=>BrowserWindow.getAllWindows().find(window=>!window.isDestroyed()&&new URL(window.webContents.getURL()||'about:blank').pathname==='/board.html'),'real board window');await until(async()=>Boolean((await state(found)).board?.id===boardId),'board renderer ready');assert.equal(found.isVisible(),false);assert.equal(found.webContents.getLastWebPreferences().nodeIntegration,false);assert.equal(found.webContents.getLastWebPreferences().sandbox,true);observeClose(found,'board');return found;}
  function writeResult(value){writeFileSync(path.join(directory,phase+'.json'),JSON.stringify(value,null,2)+'\n');resultWritten=true;}
  // No unexpected dialog is allowed to become visible in this hidden, synthetic test.
  dialog.showErrorBox=(title,message)=>{dialogs.push({title,message});};
  dialog.showMessageBox=async()=>{dialogs.push({title:'unexpected message dialog'});return{response:0,checkboxChecked:false};};
  app.once('will-quit',()=>{
    try{
      assert.equal(finishing,true,'Production entry must quit only after the explicit final close/quit');assert.equal(diskTitle(),expectedTitle);assert.equal(BrowserWindow.getAllWindows().length,0);assert.deepEqual(dialogs,[]);
      checks.push('actual main before-quit cleanup reaches will-quit only after the latest board title is on disk and all owned windows are closed');
      writeResult({ok:true,phase,checks,electron:process.versions.electron,origin,boardId,title:expectedTitle,rejected,acceptedWrites,closeEvents,dialogs,trace,actualProductionEntry:true,hidden:true});
    }catch(error){writeResult({ok:false,phase,checks,error:error.stack,trace,closeEvents,dialogs});}
  });
  try{
    main=await until(()=>BrowserWindow.getAllWindows().find(window=>!window.isDestroyed()&&new URL(window.webContents.getURL()||'about:blank').pathname==='/desktop.html'),'actual production main window');
    origin=new URL(main.webContents.getURL()).origin;assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);assert.equal(main.isVisible(),false);assert.equal(app.getPath('userData'),profile);assert.match(process.versions.electron,/^45\./);
    await until(async()=>await main.webContents.executeJavaScript('document.querySelector("#browser-state")?.textContent==="就绪"'),'main renderer ready');
    const before=await call('/state');assert.equal(before.accounts.length,0,'Only a disposable profile with no accounts may be used');
    if(phase==='initial'){
      const created=await call('/boards','POST',{version:2,title:'native initial',nodes:[{id:'synthetic-text',type:'text',title:'合成文本',text:'temporary only',x:100,y:100,width:200,height:150,fontSize:13}],edges:[]});boardId=created.id;await writeFile(path.join(directory,'descriptor.json'),JSON.stringify({boardId}));
    }else boardId=JSON.parse(await readFile(path.join(directory,'descriptor.json'),'utf8')).boardId;
    await call('/board-workspace','PATCH',{activeId:boardId});board=await openBoard();observeClose(main,'main');
    const ownedSession=board.webContents.session;assert.equal(ownedSession,main.webContents.session);
    ownedSession.webRequest.onBeforeRequest({urls:[origin+'/*']},(details,callback)=>{
      const target=new URL(details.url),matches=target.origin===origin&&target.pathname==='/api/boards/'+encodeURIComponent(boardId)&&details.method==='PATCH';
      if(matches&&blockWrites){rejected++;callback({cancel:true});}else{if(matches)acceptedWrites++;callback({});}
    });
    checks.push('official Electron actual main creates the real internal server and hidden sandboxed board window in an empty temporary profile');log(checks.at(-1));
    if(phase==='initial'){
      const baseline=readFileSync(boardsFile);blockWrites=true;await title('native failed draft');await screenshot(board,'board-close-before-block.png');
      const firstRejected=rejected;board.close();await until(async()=>rejected>firstRejected&&(await state(board)).status.includes('保存失败'),'board close blocked');assert.equal(board.isDestroyed(),false);assert.deepEqual(readFileSync(boardsFile),baseline);const retained=await state(board);assert.equal(JSON.parse(retained.draft).board.title,'native failed draft');assert.ok(closeEvents.some(event=>event.target==='board'&&event.prevented===true));
      checks.push('real board.close is prevented after a local PATCH network failure; the complete draft remains and boards.json bytes stay unchanged');log(checks.at(-1));
      const mainRejected=rejected;main.close();await until(()=>rejected>mainRejected,'main close persistence rejection');await until(async()=>(await state(board)).status.includes('保存失败'),'main close remains blocked');assert.equal(main.isDestroyed(),false);assert.equal(board.isDestroyed(),false);assert.deepEqual(readFileSync(boardsFile),baseline);assert.ok(closeEvents.some(event=>event.target==='main'&&event.prevented===true));await screenshot(board,'board-close-blocked.png');
      checks.push('real main.close also remains open while its board cannot persist; no production data file is changed');log(checks.at(-1));
      blockWrites=false;const oldBoard=board,closed=new Promise(resolve=>oldBoard.once('closed',resolve));oldBoard.close();await closed;assert.equal(diskTitle(),'native failed draft');assert.ok(closeEvents.some(event=>event.target==='board'&&event.prevented===false&&event.title==='native failed draft'));
      checks.push('restoring only the local request allows one normal board.close; its accepted native close event observes the new title already on disk');log(checks.at(-1));
      board=await openBoard();assert.notEqual(board,oldBoard);const restored=await state(board);assert.equal(restored.board.title,'native failed draft');assert.equal(restored.draft,null);await screenshot(board,'board-close-reopened.png');
      checks.push('reopening the manager board tool restores the saved title in a fresh native window with no stale draft');log(checks.at(-1));
      expectedTitle='native main-close latest';await title(expectedTitle);finishing=true;main.once('closed',()=>{assert.equal(diskTitle(),expectedTitle);});main.close();
    }else{
      assert.equal((await state(board)).board.title,'native main-close latest');checks.push('a fresh official Electron process restores the title saved by the previous actual main.close');
      blockWrites=true;await title('native before-quit latest');const previousRejected=rejected;app.quit();await until(()=>rejected>previousRejected,'actual before-quit blocked');assert.equal(main.isDestroyed(),false);assert.equal(board.isDestroyed(),false);assert.equal(diskTitle(),'native main-close latest');assert.equal(JSON.parse((await state(board)).draft).board.title,'native before-quit latest');await screenshot(board,'board-close-quit-blocked.png');checks.push('actual main before-quit refuses app.quit on persistence failure and leaves both windows and the new draft intact');log(checks.at(-1));
      blockWrites=false;expectedTitle='native before-quit latest';finishing=true;app.quit();
    }
  }catch(error){log('FAILED '+error.message);if(!resultWritten)writeResult({ok:false,phase,checks,error:error.stack,trace,closeEvents,dialogs});app.exit(1);}
}

try{
  const executable=path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);
  const results=[];await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));
  for(const phase of ['initial','restart']){
    const imports=`import {app,BrowserWindow,dialog} from 'electron';import assert from 'node:assert/strict';import path from 'node:path';import {readFile,writeFile} from 'node:fs/promises';import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';import ${JSON.stringify(pathToFileURL(path.join(root,'electron/main.mjs')).href)};`;
    await writeFile(path.join(directory,'main.mjs'),imports+'\n'+nativePhase.toString()+`\napp.whenReady().then(()=>nativePhase(${JSON.stringify({directory,profile,output,phase})}));`);
    const child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,OWB_DATA_DIR:profile,OWB_DESKTOP_HIDDEN:'1'}});
    let logs='',timedOut=false;child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);const timer=setTimeout(()=>{timedOut=true;child.kill();},60000);const exitCode=await new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject);});clearTimeout(timer);
    const trace=await readFile(path.join(directory,phase+'.trace'),'utf8').catch(()=>'no trace');assert.equal(timedOut,false,phase+' timed out: '+trace+' '+logs.slice(-1800));
    const result=JSON.parse(await readFile(path.join(directory,phase+'.json'),'utf8'));await writeFile(path.join(output,'board-close-smoke-last.json'),JSON.stringify({phase,exitCode,...result,trace},null,2));assert.equal(exitCode,0,JSON.stringify(result)+' '+logs.slice(-1800));assert.equal(result.ok,true,JSON.stringify(result));await assert.rejects(fetch(result.origin+'/api/health',{signal:AbortSignal.timeout(1500)}));results.push(result);
  }
  const report={ok:true,syntheticOnly:true,officialElectron:true,actualProductionEntry:true,noSystemClipboard:true,results};await writeFile(path.join(output,'board-close-smoke.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{
  const tempRoot=await realpath(os.tmpdir());if(path.dirname(directory)!==tempRoot||!path.basename(directory).startsWith('owb-board-close-'))throw Error('Unexpected close smoke cleanup path');await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
