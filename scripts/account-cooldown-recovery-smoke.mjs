import {spawn} from 'node:child_process';
import {mkdtemp,realpath,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {emptyState} from '../server/store.mjs';

const root=path.resolve(import.meta.dirname,'..'),directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-cooldown-native-'))),profile=path.join(directory,'profile');
try{
 await mkdir(profile);const until=Date.now()+3600000,state=emptyState(),stamp=new Date().toISOString();
 for(const id of ['quota','text','short'])state.accounts.push({id:'synthetic_cooldown_'+id,platform:'doubao',name:'Synthetic '+id,url:'https://www.doubao.com/chat/',notes:'',group:'',proxy:'',automationEnabled:true,createdAt:stamp,updatedAt:stamp});
 const journal={version:1,jobs:[],rotationIndexes:{'doubao:canvas':17},cooldowns:[
  {accountId:state.accounts[0].id,scope:'account',until,reason:'QUOTA_EXHAUSTED'},
  {accountId:state.accounts[1].id,scope:'account',until,reason:'NON_GENERATION_RESPONSE'},
  {accountId:state.accounts[2].id,scope:'account',until,reason:'AUTH_REQUIRED'},
 ]};
 await writeFile(path.join(profile,'workbench.json'),JSON.stringify(state));await writeFile(path.join(profile,'canvas-video-tasks.json'),JSON.stringify(journal));
 const source=`
import {app,BrowserWindow,webContents} from 'electron';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createDesktopManager} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/runtime.mjs')).href)};
import {createWorkbenchServer} from ${JSON.stringify(pathToFileURL(path.join(root,'server/index.mjs')).href)};
const profile=${JSON.stringify(profile)},out=${JSON.stringify(path.join(directory,'result.json'))};app.setPath('userData',profile);app.on('window-all-closed',()=>{});let desktop,web,created=0;const checks=[];app.on('web-contents-created',()=>{created++;});
app.whenReady().then(async()=>{let result;try{
 const bytes=await readFile(profile+'/canvas-video-tasks.json','utf8'),prior=JSON.parse(await readFile(profile+'/workbench.json','utf8'));
 desktop=createDesktopManager({dataDir:profile,showWindows:false,getAccounts:()=>web?.store.snapshot().accounts??[]});await desktop.ready();
 web=await createWorkbenchServer({dataDir:profile,port:0,desktop});
 const response=await fetch(web.url+'/api/state');assert.equal(response.status,200);const state=await response.json();assert.equal(state.accounts.length,3);
 const expected=[['QUOTA_EXHAUSTED','额度用尽'],['NON_GENERATION_RESPONSE','无用账号 可删除']];
 for(let i=0;i<2;i++){const account=state.accounts[i];assert.deepEqual(account.cooldownMarker,{accountId:account.id,until:${JSON.stringify(until)},reason:expected[i][0],label:expected[i][1]});if(process.env.OWB_COOLDOWN_PHASE==='restart')assert.equal(account.updatedAt,prior.accounts[i].updatedAt);}
 assert.equal(state.accounts[2].cooldownMarker,undefined);checks.push('real runtime/server startup uses the initialized store before the main workbench variable is assigned; only future daily markers are restored');
 const sync=await desktop.reconcileAccountCooldowns();assert.equal(sync.ok,true);assert.equal(sync.synced,0);assert.equal(sync.failed,0);assert.equal(await readFile(profile+'/canvas-video-tasks.json','utf8'),bytes);checks.push('explicit native retry is idempotent, preserves journal bytes and does not change the rotation cursor');
 const tabs=await desktop.tabs();assert.equal(tabs.tabs.length,0);assert.deepEqual(tabs.notices,[]);assert.equal(created,0);assert.equal(BrowserWindow.getAllWindows().length,0);assert.equal(webContents.getAllWebContents().length,0);checks.push('no warning, window, account webpage, DOM operation, task submission or recovery query is created');
 await web.close();web=undefined;await desktop.close();desktop=undefined;result={ok:true,checks};
}catch(error){result={ok:false,checks,error:error.stack};}finally{await web?.close().catch(()=>{});await desktop?.close().catch(()=>{});await writeFile(out,JSON.stringify(result));app.exit(0);}});
`;
 await writeFile(path.join(directory,'main.mjs'),source);await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));const checks=[];
 for(const phase of ['initial','restart']){
  const env={...process.env,OWB_COOLDOWN_PHASE:phase};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist/electron.exe'),[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,shell:false,env,stdio:['ignore','pipe','pipe']});let diagnostics='',expired=false;child.stdout.on('data',part=>diagnostics=(diagnostics+part).slice(-4000));child.stderr.on('data',part=>diagnostics=(diagnostics+part).slice(-4000));
  const timer=setTimeout(()=>{expired=true;child.kill();},30000),code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);if(expired||code!==0)throw Error('Native cooldown recovery did not finish: '+diagnostics);
  const result=JSON.parse(await readFile(path.join(directory,'result.json'),'utf8'));if(!result.ok)throw Error(result.error);checks.push(...result.checks.map(value=>phase+': '+value));
 }
 const result={ok:true,checks,coverage:'Two official isolated Electron processes, real desktop runtime and localhost HTTP server, synthetic account metadata/journal only. No account view, original application, external website, real cookie or generation.'};await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/account-cooldown-recovery-native.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{const temp=await realpath(os.tmpdir());if(path.dirname(directory)!==temp||!path.basename(directory).startsWith('owb-cooldown-native-'))throw Error('Refusing cleanup outside this native fixture.');await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:80});}
