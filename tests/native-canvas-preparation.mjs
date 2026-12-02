// Run only through scripts/canvas-preparation-smoke.mjs: official hidden Electron,
// owned TEMP profile and localhost synthetic DOM. No external account is loaded.
import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {readFile,writeFile,realpath} from 'node:fs/promises';
import {createCanvasVideoRuntime,createDoubaoCanvasDriver} from '../electron/canvas-video-runtime.mjs';
import {canvasPreparationPage} from './fixtures/canvas-preparation-page.mjs';

const directory=path.resolve(process.env.OWB_CANVAS_PREPARATION_DIR??''),phase=process.env.OWB_CANVAS_PREPARATION_PHASE;
if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-canvas-preparation-'))throw Error('Native preparation needs its launcher-owned TEMP directory.');
const dataDir=path.join(directory,'profile');app.setPath('userData',dataDir);app.on('window-all-closed',()=>{});
let runtime,server,window;const checks=[],events=[],errors=[];let acquire=0;
const account={id:'synthetic_preparation',name:'Synthetic local account',platform:'doubao',automationEnabled:true};
const request=name=>({canvasId:'synthetic-board',nodeId:name,requestId:'preparation-'+name,accountId:account.id,platform:'doubao',model:'seedance2.5',duration:5,ratio:'16:9',generationMode:'canvas',prompt:'Synthetic normal creation '+name});
const coordinates=job=>({canvasId:job.canvasId,nodeId:job.nodeId,requestId:job.requestId,taskId:job.id});
app.whenReady().then(async()=>{try{
 const journal=()=>readFile(path.join(dataDir,'canvas-video-tasks.json'),'utf8').then(JSON.parse);
 server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://127.0.0.1');if(url.pathname==='/event'){
  let raw='';for await(const chunk of req)raw+=chunk;const event=JSON.parse(raw),record=(await journal()).jobs.find(job=>job.nodeId===event.scenario);assert.ok(record);
  if(['new-work','create-canvas','new-video'].includes(event.action)){assert.equal(record.preparationIntent.stage,event.action);assert.ok(record.preparationIntent.startedAt);assert.equal(record.preparationIntent.confirmedAt,undefined);}
  if(event.action==='submit'){assert.ok(record.submittedAt);assert.equal(record.status,'running');assert.ok(record.owner);}
  events.push(event);if(event.scenario==='cancel'&&event.action==='create-canvas')await runtime.cancel(coordinates(record));res.setHeader('Content-Type','application/json');res.end('{}');return;
 }res.setHeader('Content-Type','text/html; charset=utf-8');res.end(canvasPreparationPage(url.searchParams.get('case')??'new'));}catch(error){errors.push(error.stack);res.statusCode=500;res.end('synthetic contract failed');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port,ses=session.fromPartition('persist:owb-account-'+account.id);await ses.setProxy({mode:'direct'});
 window=new BrowserWindow({show:false,width:1440,height:900,webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true}});
 const driver=createDoubaoCanvasDriver({testOrigins:[origin]});for(const method of ['prepare','preflight','submit','read']){const fn=driver[method];driver[method]=async parameters=>{try{return await fn(parameters);}catch(error){errors.push({method,action:error.action,code:error.code});throw error;}};}
 runtime=await createCanvasVideoRuntime({dataDir:await realpath(dataDir),driver,getAccounts:()=>[account],testOrigins:[origin],pollIntervalMs:25,timeoutMs:6000,commandTimeoutMs:3000,preparationTimeoutMs:1800,acquireOwnedAccountView:async()=>{acquire++;return window.webContents;},withAccountGuard:async(_account,fn)=>fn(),saveResult:async()=>{throw Error('No generation result is requested by this preparation fixture.');}});
 const wait=async(job,status)=>{for(let n=0;n<400;n++){const current=runtime.peek(coordinates(job));if(current.status===status)return current;if(['failed','unknown','cancelled'].includes(current.status)&&current.status!==status)throw Error('Expected '+status+' got '+JSON.stringify(current)+' '+JSON.stringify(errors));await new Promise(resolve=>setTimeout(resolve,15));}throw Error('Timed out '+status+' '+JSON.stringify(errors));};
 if(phase==='restart'){
  const job=JSON.parse(await readFile(path.join(directory,'uncertain.json'),'utf8'));assert.equal((await runtime.status(coordinates(job))).preparationUncertain,true);assert.equal((await runtime.submit(request('uncertain'))).id,job.id);assert.equal(acquire,0);assert.equal(events.length,0);await assert.rejects(runtime.submit(request('must-not-rebuild')),error=>error.code==='VIDEO_ACCOUNT');await runtime.cancel(coordinates(job));checks.push('fresh native process does not acquire a view, prepare, click or rebuild an unconfirmed persisted canvas action');
 }else{
  for(const name of ['new','direct','empty','pending']){
   window.setSize(name==='direct'?390:1440,name==='direct'?844:900);await window.loadURL(origin+'/?case='+name);const job=await runtime.submit(request(name));await wait(job,'running');for(let n=0;n<200&&!events.some(event=>event.scenario===name&&event.action==='submit');n++)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(events.filter(event=>event.scenario===name&&event.action==='submit').length,1);const creation=events.filter(event=>event.scenario===name&&['new-work','create-canvas','new-video'].includes(event.action)).map(event=>event.action);assert.deepEqual(creation,name==='pending'?[]:name==='empty'?['new-video']:['new-work','create-canvas','new-video']);assert.equal((await runtime.submit(request(name))).id,job.id);await runtime.cancel(coordinates(job));checks.push(name+': observed ordinary UI selectors, one durable-marked creation per stage and one generation dispatch; no synthetic acceptance flag');
  }
  for(const name of ['protected','ambiguous','existing','pending-draft','interference']){
   window.setSize(1440,900);await window.loadURL(origin+'/?case='+name);const job=await runtime.submit(request(name));await wait(job,'failed');assert.equal(events.some(event=>event.scenario===name&&['create-canvas','new-video','submit'].includes(event.action)),false);if(name==='protected')assert.equal(await window.webContents.executeJavaScript('document.querySelector("textarea").value'),'Existing ordinary input draft');if(name==='pending-draft')assert.equal(await window.webContents.executeJavaScript('document.querySelector("textarea").value'),'Existing native node draft');checks.push(name+': ambiguous/existing/draft state is preserved without creating or sending');
  }
  await window.loadURL(origin+'/?case=cancel');const canceled=await runtime.submit(request('cancel'));await wait(canceled,'cancelled');await new Promise(resolve=>setTimeout(resolve,120));assert.equal(events.filter(event=>event.scenario==='cancel'&&event.action==='create-canvas').length,1);assert.equal(events.some(event=>event.scenario==='cancel'&&['new-video','submit'].includes(event.action)),false);checks.push('cancel during new-canvas creation accepts no late card/node continuation and never sends');
  await window.loadURL(origin+'/?case=uncertain');const unknown=await runtime.submit(request('uncertain')),state=await wait(unknown,'unknown');assert.equal(state.preparationUncertain,true);assert.equal(state.alreadySubmitted,false);assert.equal(events.filter(event=>event.scenario==='uncertain'&&event.action==='new-video').length,1);assert.equal(events.some(event=>event.scenario==='uncertain'&&event.action==='submit'),false);await assert.rejects(runtime.submit(request('must-not-rebuild')),error=>error.code==='VIDEO_ACCOUNT');assert.throws(()=>runtime.validateAccountChanges([account.id]),/账号有/);assert.equal((await runtime.submit(request('uncertain'))).id,unknown.id);await writeFile(path.join(directory,'uncertain.json'),JSON.stringify(unknown));checks.push('unconfirmed node creation times out unknown, reserves its account and never replays the click');
 }
 assert.equal(errors.filter(error=>typeof error==='string').length,0,JSON.stringify(errors));await runtime.close();runtime=null;await writeFile(path.join(directory,'result-'+phase+'.json'),JSON.stringify({ok:true,checks},null,2));
 }catch(error){const dom=window&&!window.isDestroyed()?await window.webContents.executeJavaScript('({text:document.body.innerText,query:document.querySelector("textarea")?.value,preparation:window.__owbCanvasPreparation?{stage:window.__owbCanvasPreparation.stage,expectedQuery:window.__owbCanvasPreparation.expectedQuery}:null})').catch(()=>null):null;await writeFile(path.join(directory,'result-'+phase+'.json'),JSON.stringify({ok:false,checks,error:error.stack,errors,events,dom},null,2));}
 finally{await runtime?.close().catch(()=>{});if(window&&!window.isDestroyed())window.destroy();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}app.exit(0);}
});
