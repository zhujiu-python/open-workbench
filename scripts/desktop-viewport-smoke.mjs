import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,realpath,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';

const root=path.resolve(import.meta.dirname,'..');
const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-viewport-')));
const profile=path.join(directory,'profile'),resultFile=path.join(directory,'result.json');
const output=path.join(root,'test-results');
await mkdir(profile);await mkdir(output,{recursive:true});

// Serialized only into our own disposable hidden Electron process.
async function run({profile,resultFile,screenshot}){
  const checks=[],syncs=[],sessions=new Set();let web,foreign,desktop,workspace,result,external=0,guestLoads=0;
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function until(read,label){const end=Date.now()+5000;while(Date.now()<end){if(await read())return;await pause(15);}throw Error(label+' timed out');}
  const shell=`<!doctype html><meta charset="utf-8"><title>Owned synthetic viewport shell</title><body><p>Isolated shell</p><script>
    window.hookMode='hidden';window.syncCalls=0;window.layout={x:180,y:75,width:640,height:420};
    window.owbDesktopSyncView=async()=>{window.syncCalls++;if(window.hookMode==='noop')return;const input={visible:window.hookMode==='visible'};if(input.visible)input.bounds=window.layout;const r=await fetch('/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});if(!r.ok)throw Error('fixture sync failed');return r.json()};
  </script>`;
  const page='<!doctype html><meta charset="utf-8"><title>Synthetic account viewport</title><style>body{margin:24px;font:18px Arial;background:#edf2f6;color:#182338}button{display:block;margin-top:24px;padding:12px 18px}p{max-width:500px}</style><h1>Account viewport</h1><p>This local fixture has no authentication, external resources or generation controls.</p><button id="control">Readable control</button>';
  try{
    assert.equal(process.versions.electron,'45.6.0');
    web=createServer(async(request,response)=>{
      if(request.url==='/sync'){
        try{let body='';for await(const part of request){body+=part;if(body.length>2048)throw Error('fixture input too large');}const input=JSON.parse(body);syncs.push(input);const value=desktop.setView(input);response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify(value));}
        catch(error){response.writeHead(500);response.end(error.message);}return;
      }
      if(request.url?.startsWith('/account'))guestLoads++;
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});response.end(request.url?.startsWith('/account')?page:shell);
    });
    await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+web.address().port;
    foreign=createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/html'});response.end('<script>window.foreignCalls=0;window.owbDesktopSyncView=async()=>{window.foreignCalls++}</script>Foreign local fixture');});
    await new Promise(resolve=>foreign.listen(0,'127.0.0.1',resolve));
    const foreignOrigin='http://127.0.0.1:'+foreign.address().port;
    const hookSession=ses=>{
      sessions.add(ses);ses.webRequest.onBeforeRequest((request,callback)=>{let allowed=false;try{allowed=[origin,foreignOrigin].includes(new URL(request.url).origin);}catch{}if(!allowed)external++;callback({cancel:!allowed});});
    };
    app.on('session-created',hookSession);
    const accounts=[{id:'viewport_a',platform:'custom',name:'Synthetic viewport A',url:origin+'/account/a'},{id:'viewport_b',platform:'custom',name:'Synthetic viewport B',url:origin+'/account/b'}];
    desktop=createDesktopManager({dataDir:profile,showWindows:false,getAccounts:()=>accounts});await desktop.ready();
    workspace=new BrowserWindow({show:false,width:1440,height:900,webPreferences:securePreferences({backgroundThrottling:false})});
    desktop.bindWorkspace(workspace,origin);await workspace.loadURL(origin+'/shell');
    await until(()=>syncs.length>0,'real did-finish-load hook');
    assert.equal(workspace.isVisible(),false);
    await desktop.openAccount(accounts[0]);
    const a=desktop.getView(accounts[0].id),initialBounds=a.getBounds();
    const measure=await a.webContents.executeJavaScript('(()=>{const r=document.getElementById("control").getBoundingClientRect();return{width:innerWidth,height:innerHeight,controlWidth:r.width,controlHeight:r.height,node:typeof require}})()');
    assert.ok(measure.width>0&&measure.height>0&&measure.controlWidth>0&&measure.controlHeight>0);
    assert.equal(measure.node,'undefined');assert.equal(a.getVisible(),false);assert.equal(workspace.contentView.children.includes(a),false);
    const size=workspace.getContentSize();assert.deepEqual(initialBounds,{x:0,y:0,width:size[0],height:size[1]});
    checks.push('real first hidden account navigation has a nonzero native/DOM viewport and readable controls before any renderer bounds; no attach, display or Node access');

    for(const event of ['show','restore','focus']){
      const before=syncs.length;workspace.emit(event);await until(()=>syncs.length>before,event+' shell hook');
      assert.equal(syncs.at(-1).visible,false);assert.equal(a.getVisible(),false);assert.equal(workspace.contentView.children.includes(a),false);assert.equal(workspace.isVisible(),false);
    }
    checks.push('show/restore/focus handlers request the Promise shell hook; events emitted on a real hidden BrowserWindow preserve renderer visible:false without showing or activating an OS window');

    const exact={x:180,y:75,width:640,height:420};
    desktop.setView({visible:false,bounds:exact});await desktop.openAccount(accounts[1]);
    const b=desktop.getView(accounts[1].id);assert.deepEqual(b.getBounds(),exact);assert.equal(b.getVisible(),false);
    desktop.actionTab(accounts[0].id,'activate');assert.equal(a.getVisible(),false);
    assert.deepEqual(desktop.setView({visible:true,bounds:exact}),{visible:true,bounds:exact});assert.deepEqual(a.getBounds(),exact);
    assert.equal(a.getVisible(),true);assert.ok(workspace.contentView.children.includes(a));assert.equal(workspace.isVisible(),false);
    checks.push('a later hidden account reuses known valid bounds; ordinary setView attaches only the active view with its exact renderer rectangle');

    desktop.setView({visible:false});
    const beforeModal=syncs.length;workspace.emit('restore');await until(()=>syncs.length>beforeModal,'modal restore hook');
    assert.equal(a.getVisible(),false);assert.equal(workspace.contentView.children.includes(a),false);
    const [width]=workspace.getContentSize();assert.deepEqual(desktop.setView({visible:true,bounds:{x:width,y:0,width:1,height:1}}),{visible:false,bounds:null});
    await workspace.webContents.executeJavaScript('window.hookMode="visible"');
    const beforeRecovery=syncs.length;workspace.emit('restore');await until(()=>syncs.length>beforeRecovery&&a.getVisible(),'null bounds recovery');
    assert.deepEqual(a.getBounds(),exact);assert.ok(workspace.contentView.children.includes(a));assert.equal(guestLoads,2);
    checks.push('modal hiding remains authoritative; after native bounds become null, only a fresh renderer hook restores exact bounds without navigating either account');

    await workspace.webContents.executeJavaScript('window.hookMode="noop"');
    const previous=workspace.getContentSize(),right=previous[0]-exact.x-exact.width,bottom=previous[1]-exact.y-exact.height,beforeResize=await workspace.webContents.executeJavaScript('window.syncCalls');
    workspace.setContentSize(1024,768);
    await until(async()=>await workspace.webContents.executeJavaScript('window.syncCalls')>beforeResize,'real native resize hook');
    assert.deepEqual(a.getBounds(),{x:exact.x,y:exact.y,width:1024-exact.x-right,height:768-exact.y-bottom});
    desktop.setView({visible:true,bounds:exact});assert.deepEqual(a.getBounds(),exact);
    const image=await workspace.webContents.capturePage(undefined,{stayHidden:true,stayAwake:false});assert.ok(!image.isEmpty());await writeFile(screenshot,image.toPNG());assert.equal(workspace.isVisible(),false);
    checks.push('actual native resize preserves the recorded insets and requests remeasurement; explicit setView remains exact; shell capturePage stays hidden');

    const beforeLoad=syncs.length;await workspace.loadURL(origin+'/shell?reload');await until(()=>syncs.length>beforeLoad,'reload hook');
    assert.equal(a.getVisible(),false);assert.equal(workspace.contentView.children.includes(a),false);assert.equal(guestLoads,2);
    await workspace.webContents.executeJavaScript('delete window.owbDesktopSyncView');workspace.emit('focus');await pause(60);assert.equal(a.getVisible(),false);
    await workspace.loadURL(foreignOrigin+'/foreign');workspace.emit('show');workspace.emit('restore');workspace.emit('focus');await pause(60);
    assert.equal(await workspace.webContents.executeJavaScript('window.foreignCalls'),0);assert.equal(a.getVisible(),false);assert.equal(workspace.isVisible(),false);
    checks.push('real shell reload resynchronizes while keeping the modal hidden; absent hooks and a different loopback origin are not invoked and cannot force a view visible');
    assert.equal(external,0);
    result={ok:true,electron:process.versions.electron,hidden:true,checks,initialBounds,initialViewport:measure,shellHookRequests:syncs.length,accountNavigations:guestLoads,externalRequests:external,
      boundaries:['show/restore/focus listeners were triggered with EventEmitter.emit on a real hidden window; no OS minimize/restore or desktop focus action was performed','all webpages and data belong to the local disposable fixture; no original program, real account or model was opened']};
  }catch(error){result={ok:false,checks,error:error.stack};}
  finally{
    await desktop?.close().catch(error=>{result={...result,ok:false,cleanup:error.stack};});
    if(workspace&&!workspace.isDestroyed())workspace.destroy();
    for(const ses of sessions)await ses.closeAllConnections();
    for(const server of [web,foreign])if(server)await new Promise(resolve=>server.close(resolve));
    await writeFile(resultFile,JSON.stringify(result,null,2));app.exit(result.ok?0:1);
  }
}

try{
  const screenshot=path.join(output,'desktop-viewport-native.png');
  const imports=`import {app,BrowserWindow} from 'electron';import assert from 'node:assert/strict';import {createServer} from 'node:http';import {writeFile} from 'node:fs/promises';import {createDesktopManager,securePreferences} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/runtime.mjs')).href)};`;
  const source=imports+'\n'+run.toString()+`\napp.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(()=>run(${JSON.stringify({profile,resultFile,screenshot})}));`;
  await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),source);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist/electron.exe'),[directory,'--disable-gpu','--no-first-run','--disable-background-networking'],{env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
  let log='',expired=false;for(const stream of [child.stdout,child.stderr])stream.on('data',part=>{log=(log+part).slice(-5000);});
  const timer=setTimeout(()=>{expired=true;child.kill();},45000);
  const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);
  const result=JSON.parse(await readFile(resultFile,'utf8').catch(()=>JSON.stringify({ok:false,error:log})));
  const report={...result,runner:{exitCode,expired},screenshot};await writeFile(path.join(output,'desktop-viewport-native.json'),JSON.stringify(report,null,2));
  assert.equal(expired,false,log);assert.equal(exitCode,0,JSON.stringify(report));assert.equal(result.ok,true,result.error);console.log(JSON.stringify(report,null,2));
}finally{
  assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-viewport-/);await rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:100});
}
