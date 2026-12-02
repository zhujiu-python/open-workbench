import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,realpath,rm,access} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const root=path.resolve(import.meta.dirname,'..'),output=path.join(root,'test-results');
const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-dola-native-'))),profile=path.join(directory,'profile');
await mkdir(profile);await mkdir(output,{recursive:true});

// Serialized only into our disposable Electron app. It never loads the original
// application, changes the system clipboard, displays a window, or uses Sky.
async function nativeSmoke({directory,profile,output,probeOnly=false}){
 assert.equal(process.versions.electron,'45.6.0','Use the actual pinned Electron binary');
 const checks=[],requests=[],fetches=[],saved=[],revealed=[],errors=[],external=[];
 const media=await readFile(path.join(directory,'synthetic.mp4')),downloadDirectory=path.join(profile,'downloads');
 const accounts=[{id:'dola-smoke-a',name:'Synthetic A',platform:'dola',url:'https://www.dola.com/chat?case=official'},
  {id:'dola-smoke-b',name:'Synthetic B',platform:'dola',url:'https://www.dola.com/chat?case=official'},
  {id:'dola-smoke-custom',name:'Synthetic custom',platform:'custom',url:'https://synthetic-cdn.invalid/custom-chat'}];
 const hooked=new WeakSet(),sessionIds=new WeakMap(),protocolHandlers=new WeakMap(),realTLSSessions=new WeakSet(),ownedSessions=new Set();let manager,workspace,result,holdRelease,holdStarted=false,holdAbort=false,tlsServer,tlsBase;
 const certificate=await readFile(path.join(directory,'fixture-cert.pem')),privateKey=await readFile(path.join(directory,'fixture-key.pem')),certificatePin=new X509Certificate(certificate).fingerprint256.replace(/:/g,'').toLowerCase();
 const tlsRequests=[],tlsResponses=new Set();
 const nativeRequest=net.request.bind(net);net.request=options=>{const event={accountId:sessionIds.get(options.session),url:options.url,credentials:options.credentials,redirect:options.redirect,transport:'Chromium ClientRequest',redirects:[],responseStatuses:[]};fetches.push(event);const client=nativeRequest(options);client.on('redirect',(status,method,url)=>event.redirects.push({status,method,url}));client.on('response',response=>{event.status=response.statusCode;event.responseStatuses.push(response.statusCode);});client.on('error',error=>{event.error=error.message;});return client;};
 const trace=value=>appendFileSync(path.join(directory,'trace.txt'),value+'\n');
 const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 async function until(fn,label,timeout=14000){const start=Date.now();let latest;while(Date.now()-start<timeout){latest=await fn();if(latest)return latest;await delay(35);}throw Error(label+' timed out: '+JSON.stringify(latest));}
 const urlFor=(name,id)=>tlsBase+'/video/'+name+'-'+id+'.mp4';
 function html(scenario,id,iframe=false){
  const name=iframe?'iframe':scenario,src=urlFor(name,id),official=urlFor('original',id)+'?logo_type=unwatermarked';
  const props=scenario==='official'?{main_url:Buffer.from(official).toString('base64')}:
   scenario==='backup'?{main_url:Buffer.from(urlFor('unavailable',id)+'?logo_type=unwatermarked').toString('base64'),backup_url:urlFor('backup',id)}:
   scenario==='reuse'?{main_url:Buffer.from(urlFor('old',id)).toString('base64')}:{nothing:'no media in props'};
  const video=scenario==='official'?'':`<video preload="none" data-src="${src}" aria-label="本机合成视频"></video>`;
  return`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>:root{color-scheme:dark;font-family:Arial,sans-serif}*{box-sizing:border-box}body{margin:0;padding:24px;background:#171b23;color:#f1f3f6}h1{font-size:20px}p{font-size:14px}.block-video{width:min(500px,100%);aspect-ratio:16/9;background:#173e70;border:1px solid #414854;position:relative}video{display:block;width:100%;height:100%}iframe{width:280px;height:170px;border:1px solid #414854;margin-top:24px}</style></head><body><h1>Dola 下载隔离测试</h1><p>合成媒体，只由本机协议返回</p><section id="message" data-message-id="message-${name}"><p>你的视频生成好了</p><div class="block-video" id="card">${video}</div></section>${!iframe&&scenario==='official'?'<iframe src="/chat?case=plain&iframe=1" title="无主页面权限的子框架"></iframe>':''}<script>
  window.syntheticReady=false;window.trustedClicks=[];document.addEventListener('click',e=>window.trustedClicks.push(e.isTrusted),true);
  const message=document.getElementById('message');message.__reactFiber$synthetic={memoizedProps:{message_id:message.dataset.messageId,video_model:JSON.stringify({video:${JSON.stringify(props)}})},return:null};
  window.syntheticReady=true;
  </script></body></html>`;
 }
 function hook(ses){
  if(hooked.has(ses))return;hooked.add(ses);
  const id=path.basename(ses.getStoragePath?.()||'default').replace(/^owb-account-/,'');sessionIds.set(ses,id);
  if(id.startsWith('dola-smoke-')){ownedSessions.add(ses);ses.setCertificateVerifyProc((request,callback)=>{let fingerprint='';try{fingerprint=new X509Certificate(request.certificate.data).fingerprint256.replace(/:/g,'').toLowerCase();}catch{}callback(request.hostname==='127.0.0.1'&&fingerprint===certificatePin?0:-2);});}
  ses.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(details,callback)=>{const u=new URL(details.url),allowed=realTLSSessions.has(ses)?u.protocol==='https:'&&u.hostname==='127.0.0.1'&&u.origin===tlsBase:u.protocol==='https:'&&['www.dola.com','synthetic-cdn.invalid'].includes(u.hostname);if(!allowed)external.push({blocked:true,host:u.hostname,path:u.pathname});callback({cancel:!allowed});});
  const realFetch=ses.fetch.bind(ses);ses.fetch=(target,options)=>{const event={accountId:id,url:String(target),credentials:options?.credentials,redirect:options?.redirect};fetches.push(event);return realFetch(target,options).then(response=>{event.status=response.status;event.type=response.type;event.location=response.headers.get('location');return response;},error=>{event.error=String(error.message);throw error;});};
  ses.registerPreloadScript({type:'frame',filePath:path.join(directory,'probe.cjs')});
  const handler=async request=>{
   const u=new URL(request.url);requests.push({accountId:id,host:u.hostname,path:u.pathname});
   if(u.hostname==='www.dola.com'&&u.pathname==='/chat'||u.hostname==='synthetic-cdn.invalid'&&u.pathname==='/custom-chat')return new Response(html(u.searchParams.get('case')||(u.hostname==='synthetic-cdn.invalid'?'plain':'official'),id,u.searchParams.has('iframe')),{headers:{'Content-Type':'text/html; charset=utf-8'}});
   if(u.pathname==='/favicon.ico')return new Response(null,{status:204});
   if(u.hostname==='www.dola.com'&&u.pathname==='/favicon.ico')return new Response(null,{status:204});
   if(u.hostname==='synthetic-cdn.invalid'&&u.pathname.startsWith('/video/')){
    if(u.pathname.includes('/unavailable-')||u.pathname.includes('/failure-'))return new Response('Synthetic unavailable',{status:503});
    if(/^\/video\/redirect-dola-smoke-/.test(u.pathname))return new Response(null,{status:302,headers:{location:urlFor('redirect-final',id)}});
    if(/^\/video\/probe-redirect-/.test(u.pathname))return new Response(null,{status:302,headers:{location:'https://synthetic-cdn.invalid/video/probe-final-'+id+'.mp4'}});
    if(u.pathname.includes('/downgrade-'))return new Response(null,{status:302,headers:{location:'http://synthetic-cdn.invalid/video/not-allowed.mp4'}});
    if(u.pathname.includes('/loop-'))return new Response(null,{status:302,headers:{location:request.url}});
    if(u.pathname.includes('/hold-')){holdStarted=true;await new Promise(resolve=>{holdRelease=resolve;});return new Response(media,{headers:{'Content-Type':'video/mp4'}});}
    return new Response(media,{headers:{'Content-Type':'video/mp4','Content-Length':String(media.length)}});
   }
   external.push({host:u.hostname,path:u.pathname});return new Response('External network blocked by fixture',{status:403});
  };protocolHandlers.set(ses,handler);ses.protocol.handle('https',handler);
  ses.protocol.handle('http',request=>{external.push({scheme:'http',url:request.url});return new Response('HTTP blocked',{status:403});});
 }
 app.on('session-created',hook);hook(session.defaultSession);
 shell.showItemInFolder=filename=>{revealed.push(filename);};
 const originalOpen=shell.openExternal;shell.openExternal=async()=>{throw Error('External opening is forbidden in synthetic smoke');};
 async function page(account,scenario){
  const previous=manager.getView(account.id)?.webContents;if(previous&&realTLSSessions.has(previous.session)){realTLSSessions.delete(previous.session);await previous.session.protocol.handle('https',protocolHandlers.get(previous.session));}
  await manager.openAccount(account);const wc=manager.getView(account.id).webContents;wc.setBackgroundThrottling(false);
  wc.on('preload-error',(_event,_file,error)=>errors.push('preload: '+error.message));
  wc.on('console-message',(_event,details)=>{if(details.level==='error')errors.push(details.message);});
  await wc.loadURL('https://www.dola.com/chat?case='+scenario);await until(()=>wc.executeJavaScript('window.syntheticReady===true'),'fixture readiness');
  await until(()=>wc.executeJavaScript('Boolean(document.querySelector(".owb-dola-no-watermark-download"))'),'production button');
  for(const frame of wc.mainFrame.frames)await until(()=>frame.executeJavaScript('window.syntheticReady===true'),'fixture child frame readiness');
  assert.equal(workspace.isVisible(),false);return wc;
 }
 async function click(wc,{waitTerminal=true}={}){
  const before=saved.length;
  // A navigation's JS can be ready before Chromium commits the new hit-test
  // surface. Wait for its own hidden compositor frame, then focus only our WC.
  wc.focus();await until(async()=>{try{return !(await Promise.race([wc.capturePage(undefined,{stayHidden:true,stayAwake:true}),delay(1000).then(()=>{throw Error('capture frame deadline');})])).isEmpty();}catch(error){if(!/UnknownVizError|capture frame deadline/.test(String(error.message)))throw error;return false;}},'input compositor frame',5000);
  const box=await wc.executeJavaScript(`(()=>{const b=document.querySelector('.owb-dola-no-watermark-download');const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,enabled:!b.disabled,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b}})()`);
  assert.equal(box.enabled,true);assert.equal(box.hit,true,'real button must not be covered');
  if(!realTLSSessions.has(wc.session)){await wc.session.protocol.unhandle('https');realTLSSessions.add(wc.session);}
  const clicksBefore=await wc.executeJavaScript('window.trustedClicks.length');
  await withOwnedInputFocus({webContents:wc,deadline:Date.now()+5000},async()=>{assert.equal(await wc.executeJavaScript('document.hasFocus()'),true);wc.sendInputEvent({type:'mouseMove',x:Math.round(box.x),y:Math.round(box.y)});wc.sendInputEvent({type:'mouseDown',x:Math.round(box.x),y:Math.round(box.y),button:'left',clickCount:1});wc.sendInputEvent({type:'mouseUp',x:Math.round(box.x),y:Math.round(box.y),button:'left',clickCount:1});await until(()=>wc.executeJavaScript('window.trustedClicks.length>'+clicksBefore),'trusted input acknowledgement',3000);});
  if(!waitTerminal)return;
  try{await until(()=>wc.executeJavaScript(`(()=>{const b=document.querySelector('.owb-dola-no-watermark-download');return b.dataset.state==='success'||b.dataset.state==='error'?{state:b.dataset.state,text:b.textContent,trusted:window.trustedClicks.at(-1)}:false})()`),'download terminal');}catch(error){const diagnostic=await wc.executeJavaScript(`({url:location.href,clicks:window.trustedClicks,button:document.querySelector('.owb-dola-no-watermark-download')?.outerHTML,focused:document.activeElement?.outerHTML,progress:window.__dolaSmoke.progress()})`);throw Error(error.message+' '+JSON.stringify(diagnostic));}
  const terminal=await wc.executeJavaScript(`(()=>{const b=document.querySelector('.owb-dola-no-watermark-download');return{state:b.dataset.state,text:b.textContent,trusted:window.trustedClicks.at(-1)}})()`);assert.equal(terminal.trusted,true);assert.equal(workspace.isVisible(),false);return{...terminal,added:saved.slice(before)};
 }
 async function screenshot(wc,name,width,height){
  workspace.setContentSize(width,height);manager.setView({visible:true,bounds:{x:0,y:0,width,height}});await until(()=>wc.executeJavaScript(`innerWidth===${width}&&innerHeight===${height}`),'viewport size');
  const metrics=await wc.executeJavaScript(`(()=>{const b=document.querySelector('.owb-dola-no-watermark-download'),r=b.getBoundingClientRect(),h=b.parentElement.getBoundingClientRect(),s=getComputedStyle(b);return{viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,right:h.right-r.right,bottom:h.bottom-r.bottom,width:r.width,height:r.height,font:s.font,button:b.textContent,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b}})()`);
  assert.ok(metrics.overflow<=1);assert.equal(metrics.hit,true);assert.ok(Math.abs(metrics.right-13)<=2);assert.ok(Math.abs(metrics.bottom-13)<=2);assert.ok(metrics.width>=104);assert.equal(metrics.height,34);
  let image;await until(async()=>{try{image=await Promise.race([wc.capturePage(undefined,{stayHidden:true,stayAwake:true}),delay(1000).then(()=>{throw Error('capture frame deadline');})]);return !image.isEmpty();}catch(error){if(!/UnknownVizError|capture frame deadline/.test(String(error.message)))throw error;return false;}},'hidden compositor capture',5000);await writeFile(path.join(output,name),image.toPNG());assert.equal(workspace.isVisible(),false);return metrics;
 }
 async function decode(filename){const value=JSON.parse((await command(process.env.OWB_FFPROBE||'ffprobe',['-v','error','-show_streams','-show_format','-of','json',filename])).toString());assert.equal(value.streams[0].width,320);assert.equal(value.streams[0].height,180);assert.ok(Math.abs(Number(value.format.duration)-0.8)<0.1);return value;}
 async function redirectProbe(wc){
  const events=[],responses=[],before=requests.length;
  const observed=await new Promise(resolve=>{
   let finished=false,settleTimer;const client=nativeRequest({url:'https://synthetic-cdn.invalid/video/probe-redirect-'+accounts[0].id+'.mp4',method:'GET',session:wc.session,useSessionCookies:true,credentials:'include',redirect:'manual',headers:{Accept:'video/mp4'}});
   const finish=timedOut=>{if(finished)return;finished=true;clearTimeout(deadline);clearTimeout(settleTimer);client.abort();resolve({timedOut,events,responses});};
   const deadline=setTimeout(()=>finish(true),5000);
   client.on('redirect',(status,method,url)=>{events.push({event:'redirect',status,method,url});client.followRedirect();events.push({event:'followRedirect'});});
   client.on('response',incoming=>{const value={status:incoming.statusCode,statusMessage:incoming.statusMessage,location:incoming.headers.location??null,contentType:incoming.headers['content-type']??null,type:incoming.constructor?.name,bytes:0,first32Hex:''};responses.push(value);events.push({event:'response',response:responses.length-1,status:value.status});const chunks=[];
    incoming.on('end',()=>{const body=Buffer.concat(chunks);value.bytes=body.length;value.first32Hex=body.subarray(0,32).toString('hex');value.matchesSyntheticMp4=body.equals(media);events.push({event:'end',response:responses.indexOf(value),bytes:body.length});clearTimeout(settleTimer);settleTimer=setTimeout(()=>finish(false),500);});
    incoming.on('error',error=>events.push({event:'response-error',message:error.message}));incoming.on('data',chunk=>chunks.push(Buffer.from(chunk)));
   });
   client.on('error',error=>{events.push({event:'error',message:error.message});finish(false);});client.on('close',()=>events.push({event:'close'}));client.end();
  });
  const report={electron:process.versions.electron,syntheticOnly:true,transport:'direct same-session Chromium ClientRequest; no fetchVideo or processing',...observed,requests:requests.slice(before),syntheticBytes:media.length,syntheticFirst32Hex:media.subarray(0,32).toString('hex')};await writeFile(path.join(output,'dola-session-redirect-probe.json'),JSON.stringify(report,null,2));return report;
 }
 try{
  trace('real Electron '+process.versions.electron);
  tlsServer=createHttpsServer({key:privateKey,cert:certificate},(request,response)=>{const u=new URL(request.url,tlsBase||'https://127.0.0.1');tlsRequests.push({path:u.pathname});tlsResponses.add(response);response.once('close',()=>tlsResponses.delete(response));
   if(/^\/video\/redirect-dola-smoke-/.test(u.pathname)){response.writeHead(302,{Location:tlsBase+u.pathname.replace('/redirect-','/redirect-final-')});response.end();return;}
   if(u.pathname.includes('/downgrade-')){response.writeHead(302,{Location:'http://127.0.0.1:'+tlsServer.address().port+'/video/not-allowed.mp4'});response.end();return;}
   if(u.pathname.includes('/loop-')){response.writeHead(302,{Location:tlsBase+u.pathname});response.end();return;}
   if(u.pathname.includes('/unavailable-')||u.pathname.includes('/failure-')){response.writeHead(503);response.end('Synthetic unavailable');return;}
   if(u.pathname.includes('/hold-')){holdStarted=true;holdRelease=()=>response.end();return;}
   response.writeHead(200,{'Content-Type':'video/mp4','Content-Length':media.length});response.end(media);
  });await new Promise(resolve=>tlsServer.listen(0,'127.0.0.1',resolve));tlsBase='https://127.0.0.1:'+tlsServer.address().port;
  manager=createDesktopManager({dataDir:profile,showWindows:false,getAccounts:()=>accounts,downloadDirectory,onDownload:async value=>{assert.ok((await stat(value.filePath)).size>0);saved.push(value);}});await manager.ready();
  workspace=new BrowserWindow({show:false,width:1440,height:900,webPreferences:securePreferences({backgroundThrottling:false})});await workspace.loadURL('data:text/html,<body>Hidden owned workspace</body>');manager.bindWorkspace(workspace,'http://127.0.0.1:1');manager.setView({visible:true,bounds:{x:0,y:0,width:1440,height:900}});
  const a=accounts[0],b=accounts[1],wc=await page(a,'official');
  if(probeOnly){const probe=await redirectProbe(wc);result={ok:true,syntheticOnly:true,hidden:true,electron:process.versions.electron,probe};return;}
  assert.equal(await wc.executeJavaScript('typeof process'), 'undefined');assert.equal(await wc.executeJavaScript('typeof require'),'undefined');assert.equal(wc.getLastWebPreferences().sandbox,true);assert.equal(wc.getLastWebPreferences().nodeIntegration,false);
  await wc.session.cookies.set({url:'https://synthetic-cdn.invalid',name:'synthetic_owner',value:'A',secure:true});
  const desktopShot=await screenshot(wc,'dola-download-1440.png',1440,900);
  // Programmatic click is deliberately rejected; the later input is Chromium trusted.
  const before=saved.length;await wc.executeJavaScript(`document.querySelector('.owb-dola-no-watermark-download').click()`);await delay(100);assert.equal(saved.length,before);
  const official=await click(wc);assert.equal(official.state,'success');assert.equal(official.added.length,1);assert.deepEqual(await readFile(official.added[0].filePath),media);assert.equal(official.added[0].accountId,a.id);assert.match(path.basename(official.added[0].filePath),/Dola_无水印视频_\d{14}\.mp4$/);await decode(official.added[0].filePath);
  checks.push('real factory -> production Dola preload -> base64 React props with only messageId -> trusted click -> main-frame IPC -> same-session Chromium ClientRequest -> official unchanged file -> onDownload/reveal');trace(checks.at(-1));
  const iframe=await until(()=>wc.mainFrame.frames.find(frame=>frame.url.includes('iframe=1')),'real iframe');
  assert.equal(await iframe.executeJavaScript('typeof process'),'undefined');assert.equal(await iframe.executeJavaScript('document.querySelectorAll(".owb-dola-no-watermark-download").length'),0);
  const iframeResult=await iframe.executeJavaScript(`window.__dolaSmoke.invoke({requestId:'iframe-should-deny',url:'https://synthetic-cdn.invalid/video/iframe.mp4',confirmedNoWatermark:false})`);assert.equal(iframeResult.ok,false);assert.match(iframeResult.message,/主页面/);assert.equal(saved.length,1);
  checks.push('actual iframe has no production button, no Node, and its real invoke is rejected by main-frame/origin gate');trace(checks.at(-1));
  await page(a,'plain');const plain=await click(wc);assert.equal(plain.state,'success');assert.equal(plain.added.length,1);assert.notDeepEqual(await readFile(plain.added[0].filePath),media);await decode(plain.added[0].filePath);
  assert.equal((await readdir(downloadDirectory)).filter(name=>/\.mp4$/.test(name)).length,2,'ordinary intermediate removed after successful output');await until(async()=>{const progress=await wc.executeJavaScript('window.__dolaSmoke.progress()');return progress.some(v=>/去水印中|处理中/.test(v.label));},'real processing progress message',3000);
  checks.push('ordinary data-src MP4 uses real FFmpeg, publishes decodable same-size/duration result, reports processing, and removes only its intermediate');trace(checks.at(-1));
  const mobileShot=await screenshot(wc,'dola-download-390.png',390,844);
  workspace.setContentSize(1440,900);manager.setView({visible:true,bounds:{x:0,y:0,width:1440,height:900}});
  await page(a,'redirect');const redirectStart=fetches.length,redirected=await click(wc);assert.equal(redirected.state,'success');assert.equal(fetches.length-redirectStart,1);assert.ok(fetches.at(-1).redirects[0].url.includes('/redirect-final-'));assert.notDeepEqual(await readFile(redirected.added[0].filePath),media);await decode(redirected.added[0].filePath);checks.push('same-session native ClientRequest validates and follows an actual HTTPS redirect, then processes its ordinary destination');trace(checks.at(-1));
  for(const scenario of ['downgrade','loop']){await page(a,scenario);const before=saved.length,rejected=await click(wc);assert.equal(rejected.state,'error');assert.equal(saved.length,before);assert.equal(rejected.added.length,0);if(scenario==='downgrade')assert.equal(tlsRequests.some(v=>v.path==='/video/not-allowed.mp4'),false);else assert.equal(fetches.at(-1).redirects.length,6);}checks.push('actual native redirect gate refuses HTTP downgrade before following and aborts a redirect loop without publishing output');trace(checks.at(-1));
  await page(a,'reuse');const sameButton=await wc.executeJavaScript(`window.savedButton=document.querySelector('.owb-dola-no-watermark-download');const m=document.getElementById('message');m.dataset.messageId='message-reused-new';m.__reactFiber$synthetic={memoizedProps:{message_id:m.dataset.messageId,video:{main_url:btoa(${JSON.stringify(urlFor('fresh',a.id)+'?logo_type=unwatermarked')})}},return:null};const v=document.createElement('video');v.preload='none';v.setAttribute('data-src',${JSON.stringify(urlFor('fresh-preview',a.id))});document.querySelector('#card video').replaceWith(v);window.savedButton===document.querySelector('.owb-dola-no-watermark-download')`);assert.equal(sameButton,true);
  const prior=fetches.length,reuse=await click(wc);assert.equal(reuse.state,'success');assert.ok(fetches.slice(prior).every(item=>!item.url.includes('/old-')));assert.ok(fetches.slice(prior).some(item=>item.url.includes('/fresh-')));
  checks.push('reused card host keeps one button but resolves the current video/message props, never the replaced old URL');trace(checks.at(-1));
  await page(a,'backup');const backup=await click(wc);assert.equal(backup.state,'success');assert.notDeepEqual(await readFile(backup.added[0].filePath),media);await decode(backup.added[0].filePath);checks.push('marked primary failure falls back to ordinary backup and really processes it');trace(checks.at(-1));
  await page(a,'failure');const count=saved.length,failure=await click(wc);assert.equal(failure.state,'error');assert.equal(saved.length,count);assert.equal(failure.added.length,0);assert.ok((await wc.executeJavaScript('window.__dolaSmoke.progress()')).every(v=>!v.done||!v.ok));await screenshot(wc,'dola-download-failure.png',1440,900);
  checks.push('real HTTP failure ends error progress without onDownload, reveal or invented success');trace(checks.at(-1));
  const other=await page(b,'official');assert.notEqual(wc.session,other.session);await other.session.cookies.set({url:'https://synthetic-cdn.invalid',name:'synthetic_owner',value:'B',secure:true});assert.equal((await wc.session.cookies.get({name:'synthetic_owner'}))[0].value,'A');assert.equal((await other.session.cookies.get({name:'synthetic_owner'}))[0].value,'B');assert.equal((await session.defaultSession.cookies.get({name:'synthetic_owner'})).length,0);
  const otherDone=await click(other);assert.equal(otherDone.state,'success');assert.equal(otherDone.added[0].accountId,b.id);assert.ok(fetches.some(v=>v.accountId===b.id&&v.url.includes('/original-')));assert.ok(fetches.some(v=>v.accountId===a.id&&v.url.includes('/original-')));checks.push('independent persistent account partitions retain distinct synthetic cookies and each actual fetch/onDownload is attributed to its owner');trace(checks.at(-1));
  await manager.openAccount(accounts[2]);const custom=manager.getView(accounts[2].id).webContents;await until(()=>custom.executeJavaScript('window.syntheticReady===true'),'custom page');assert.equal(await custom.executeJavaScript('document.querySelectorAll(".owb-dola-no-watermark-download").length'),0);assert.equal(await custom.executeJavaScript('typeof require'),'undefined');checks.push('custom non-Dola page receives no Dola download UI and still has no Node access');trace(checks.at(-1));
  await page(accounts[2],'official');const customDola=await click(custom);assert.equal(customDola.state,'success');assert.equal(customDola.added[0].accountId,accounts[2].id);assert.deepEqual(await readFile(customDola.added[0].filePath),media);checks.push('owned custom account navigating to Dola receives the domain-based action and downloads in its own partition');trace(checks.at(-1));
  await page(a,'hold');await click(wc,{waitTerminal:false});await until(()=>holdStarted,'real pending Session.fetch');
  await assert.rejects(manager.prepareAccountRemoval(a),error=>error.status===409);
  const fetching=fetches.length;await wc.executeJavaScript(`(()=>{const m=document.getElementById('message');m.dataset.messageId='message-reused-while-pending';m.__reactFiber$synthetic={memoizedProps:{message_id:m.dataset.messageId,video:{main_url:btoa(${JSON.stringify(urlFor('new-during-hold',a.id)+'?logo_type=unwatermarked')})}},return:null};document.querySelector('#card video').setAttribute('data-src',${JSON.stringify(urlFor('new-preview',a.id))});})()`);
  await until(()=>wc.executeJavaScript(`!document.querySelector('.owb-dola-no-watermark-download').disabled`),'reused pending card reenabled');const busy=await click(wc);assert.equal(busy.state,'error');await until(async()=>{const values=await wc.executeJavaScript('window.__dolaSmoke.progress()');return values.some(value=>value.done&&!value.ok&&/账号/.test(value.label));},'account busy progress');assert.equal(fetches.length,fetching);checks.push('card recycled during an active request detaches old UI state; a new trusted click gets account-busy without a second media fetch');trace(checks.at(-1));
  const beforeClose=saved.length;const stopping=manager.close();await Promise.race([stopping,delay(6000).then(()=>{throw Error('manager close did not abort active native request');})]);holdAbort=true;holdRelease?.();assert.equal(saved.length,beforeClose);assert.equal(wc.isDestroyed(),true);checks.push('real pending download holds the account guard; manager.close aborts the native request and closes owned views without publishing success');trace(checks.at(-1));
  assert.equal(external.length,0);assert.equal(errors.length,0,JSON.stringify(errors));assert.equal(workspace.isVisible(),false);assert.ok(fetches.every(v=>v.credentials==='include'&&v.redirect==='manual'));
  result={ok:true,syntheticOnly:true,electron:process.versions.electron,hidden:true,checks,downloads:saved.length,reveals:revealed.length,fetchSessions:[...new Set(fetches.map(v=>v.accountId))],transport:'same-session Chromium ClientRequest with real loopback HTTPS',tlsCertificate:'per-account exact SHA256 pin only; no global certificate bypass',tlsRequests:tlsRequests.length,blockedExternal:external.length,consoleErrors:errors,viewports:[desktopShot,mobileShot],holdAbort,screenshots:['dola-download-1440.png','dola-download-390.png','dola-download-failure.png']};
 }catch(error){result={ok:false,electron:process.versions.electron,checks,error:error.stack,requests,fetches,consoleErrors:errors,external};}
 finally{
  holdRelease?.();trace('cleanup: manager');try{await manager?.close();}catch(error){result={...result,ok:false,cleanupError:error.stack};}trace('cleanup: windows');if(workspace&&!workspace.isDestroyed())workspace.destroy();for(const response of tlsResponses)response.destroy();for(const ses of ownedSessions){ses.setCertificateVerifyProc(null);await ses.closeAllConnections();if(!realTLSSessions.has(ses))await ses.protocol.unhandle('https');await ses.protocol.unhandle('http');}if(tlsServer)await new Promise(resolve=>tlsServer.close(resolve));shell.openExternal=originalOpen;trace('cleanup: done');
  writeFileSync(path.join(directory,'result.json'),JSON.stringify(result,null,2));trace('calling app.exit');app.exit(0);trace('app.exit returned');
 }
}

async function command(exe,args){return new Promise((resolve,reject)=>{const child=spawn(exe,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});const chunks=[];let error='';child.stdout.on('data',part=>chunks.push(part));child.stderr.on('data',part=>error+=part);child.once('error',reject);child.once('close',code=>code===0?resolve(Buffer.concat(chunks)):reject(Error(error||'tool exit '+code)));});}
try{
 const python=`import sys,datetime,ipaddress\nfrom cryptography import x509\nfrom cryptography.x509.oid import NameOID\nfrom cryptography.hazmat.primitives import hashes,serialization\nfrom cryptography.hazmat.primitives.asymmetric import rsa\nkey=rsa.generate_private_key(public_exponent=65537,key_size=2048)\nname=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'OWB synthetic loopback fixture')])\nnow=datetime.datetime.now(datetime.timezone.utc)\ncert=x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5)).not_valid_after(now+datetime.timedelta(days=1)).add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),critical=False).sign(key,hashes.SHA256())\nopen(sys.argv[1],'wb').write(cert.public_bytes(serialization.Encoding.PEM))\nopen(sys.argv[2],'wb').write(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))\n`;
 await command('python',['-c',python,path.join(directory,'fixture-cert.pem'),path.join(directory,'fixture-key.pem')]);
 await command(process.env.OWB_FFMPEG||'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=25:d=0.8','-vf','drawbox=x=iw-35:y=ih-13:w=24:h=6:color=white:t=fill','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','+faststart',path.join(directory,'synthetic.mp4')]);
 // Only this test app gets this probe. Production UI remains the real unmodified
 // preload; the probe forces an actual iframe invoke to test the host denial.
 await writeFile(path.join(directory,'probe.cjs'),`const{contextBridge,ipcRenderer}=require('electron');const values=[];ipcRenderer.on('owb:dola-video-download-progress',(_event,value)=>values.push(value));contextBridge.exposeInMainWorld('__dolaSmoke',{invoke:request=>ipcRenderer.invoke('owb:dola-video-download',request),progress:()=>values});`);
 const imports=`import {app,BrowserWindow,session,shell,net} from 'electron';import assert from 'node:assert/strict';import path from 'node:path';import{readFile,writeFile,readdir,stat}from'node:fs/promises';import{appendFileSync,writeFileSync}from'node:fs';import{spawn}from'node:child_process';import{createServer as createHttpsServer}from'node:https';import{X509Certificate}from'node:crypto';import{createDesktopManager,securePreferences}from ${JSON.stringify(pathToFileURL(path.join(root,'electron/runtime.mjs')).href)};import{withOwnedInputFocus}from ${JSON.stringify(pathToFileURL(path.join(root,'electron/input-focus.mjs')).href)};`;
 await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),imports+'\n'+command.toString()+'\n'+nativeSmoke.toString()+`\napp.setPath('userData',${JSON.stringify(profile)});app.whenReady().then(()=>nativeSmoke(${JSON.stringify({directory,profile,output,probeOnly:process.argv.includes('--redirect-probe')})})).catch(async error=>{await writeFile(${JSON.stringify(path.join(directory,'result.json'))},JSON.stringify({ok:false,error:error.stack}));app.exit(1);});`);
 const executable=process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);
 const child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,OWB_DATA_DIR:profile,OWB_DESKTOP_HIDDEN:'1'}});let log='',timedOut=false;child.stdout.on('data',part=>log+=part);child.stderr.on('data',part=>log+=part);const timer=setTimeout(()=>{timedOut=true;child.kill();},60000);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);
 const trace=await readFile(path.join(directory,'trace.txt'),'utf8').catch(()=>''),report=JSON.parse(await readFile(path.join(directory,'result.json'),'utf8').catch(()=>JSON.stringify({ok:false,error:'No result',trace,log:log.slice(-3000)})));await writeFile(path.join(output,process.argv.includes('--redirect-probe')?'dola-download-protocol-probe-run.json':'dola-download-smoke.json'),JSON.stringify({...report,runner:{timedOut,exitCode:code},trace},null,2)+'\n');assert.equal(timedOut,false,'hidden smoke timeout '+trace+' '+log.slice(-3000));assert.equal(code,0,'Electron exit '+code+' '+log.slice(-3000));assert.equal(report.ok,true,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{
 assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-dola-native-/);await rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:150});
}
