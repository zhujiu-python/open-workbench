import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,realpath,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {createWorkbenchServer} from '../server/index.mjs';

const root=path.resolve(import.meta.dirname,'..');
async function cachedPlaywright(){
 try{return await import('playwright');}catch{}
 const cache=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData/Local'),'npm-cache/_npx');
 for(const entry of await readdir(cache).catch(()=>[]))try{return await import(pathToFileURL(path.join(cache,entry,'node_modules/playwright/index.mjs')).href);}catch{}
 throw Error('未找到本机已缓存的 Playwright；本测试不安装依赖或下载浏览器。');
}
async function shown(page,id,{cooling,enabled}){
 await page.waitForFunction(({id,cooling,enabled})=>{const button=document.querySelector(`[data-open="${id}"]`),row=button?.closest('.account-entry'),toggle=document.querySelector(`[data-automation="${id}"]`);return Boolean(row&&row.classList.contains('unusable')===cooling&&Boolean(row.querySelector('.account-cooldown-marker'))===cooling&&toggle?.getAttribute('aria-checked')===String(enabled)&&!toggle.disabled);},{id,cooling,enabled},{timeout:14000});
}
export async function runAccountCooldownUiTests(browser,{outputDirectory=path.join(root,'test-results')}={}){
 await mkdir(outputDirectory,{recursive:true});const results=[];
 for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
  const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),'owb-account-cooldown-ui-'))),checks=[],errors=[],badResponses=[],unexpectedRequests=[];let web,context,nativeUpdate,cleaning=false;
  try{
   const desktop={configureAccountStateUpdates:handler=>{nativeUpdate=handler;},tabs:()=>({tabs:[],activeId:''}),setView:()=>({ok:true})};
   web=await createWorkbenchServer({dataDir:directory,port:0,desktop});
   const api=async(route,method='GET',body)=>{const response=await fetch(web.url+'/api'+route,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});assert.equal(response.ok,true,route);return response.json();};
   const quota=await api('/accounts','POST',{name:'合成额度账号：到期后恢复原自动调用设置',platform:'dola',url:web.url+'/synthetic-only',automationEnabled:true});
   const text=await api('/accounts','POST',{name:'合成文字账号',platform:'doubao',url:web.url+'/synthetic-only',automationEnabled:false});
   await api('/accounts','POST',{name:'合成可用账号',platform:'custom',url:web.url+'/synthetic-only',automationEnabled:true});
   const future=Date.now()+3600000;await nativeUpdate({accountId:quota.id,until:future,reason:'QUOTA_EXHAUSTED',label:'ignored noncanonical label'});await nativeUpdate({accountId:text.id,until:future,reason:'NON_GENERATION_RESPONSE'});
   context=await browser.newContext({viewport,reducedMotion:'reduce'});
   await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===web.url)return route.continue();unexpectedRequests.push(url.origin);return route.abort();});
   const page=await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',error=>{if(!cleaning)errors.push(error.message);});page.on('console',message=>{if(!cleaning&&message.type()==='error')errors.push(message.text());});page.on('response',response=>{if(!cleaning&&response.status()>=400)badResponses.push({path:new URL(response.url()).pathname,status:response.status()});});
   await page.goto(web.url+'/desktop.html');await page.getByRole('list',{name:'账号列表'}).waitFor();await page.waitForFunction(()=>document.querySelector('#browser-state')?.textContent==='就绪');assert.deepEqual(page.viewportSize(),viewport);
   // Inspect actual DOM before choosing locators and preserve semantics, not
   // project code or an injected replica of the account renderer.
   const initial=await page.locator('#accounts').evaluate(node=>({role:node.getAttribute('role'),rows:node.querySelectorAll('.account-entry').length,switches:node.querySelectorAll('[role="switch"]').length}));assert.deepEqual(initial,{role:'list',rows:3,switches:3});
   await shown(page,quota.id,{cooling:true,enabled:false});await shown(page,text.id,{cooling:true,enabled:false});
   const quotaRow=page.locator('.account-entry').filter({has:page.locator(`[data-open="${quota.id}"]`)}),textRow=page.locator('.account-entry').filter({has:page.locator(`[data-open="${text.id}"]`)});
   assert.equal(await quotaRow.locator('.account-cooldown-marker').textContent(),'（额度用尽）');assert.equal(await quotaRow.locator('.account-cooldown-marker').getAttribute('title'),'该账号今日额度已用尽，已冷却至次日');assert.equal(await textRow.locator('.account-cooldown-marker').textContent(),'（无用账号 可删除）');assert.equal(await textRow.locator('.account-cooldown-marker').getAttribute('title'),'该账号连续三次收到大段非生成文字，今日已冷却，可从账号菜单删除');checks.push('future daily markers use canonical labels/title, unusable row and effective-off switches without changing stored booleans');
   const layout=await page.evaluate(()=>({viewport:innerWidth,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,bodyWidth:document.body.getBoundingClientRect().width,minWidth:getComputedStyle(document.body).minWidth}));if(viewport.width===1440)assert.ok(layout.scrollWidth<=layout.clientWidth+1,'desktop horizontal overflow');else assert.ok(parseFloat(layout.minWidth)>=960,'390 test preserves desktop minimum-width boundary');
   const controls=await page.locator('.automation-switch').evaluateAll(buttons=>buttons.map(button=>{const rect=button.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);return{inViewport:rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight,hit:hit===button||button.contains(hit)};}));assert.ok(controls.every(control=>control.inViewport&&control.hit));checks.push('account controls remain visible and hit-testable; 390 is a cropped desktop-boundary check, not mobile support');
   const futureScreenshot=path.join(outputDirectory,'account-cooldown-future-'+viewport.width+'.png');await page.screenshot({path:futureScreenshot});
   const search=page.getByRole('searchbox',{name:'搜索账号或备注'});await search.fill('额度用尽');assert.equal(await page.locator('.account-entry').count(),1);assert.equal(await page.locator('.account-entry [data-open]').getAttribute('data-open'),quota.id);await search.fill('无用账号 可删除');assert.equal(await page.locator('.account-entry').count(),1);assert.equal(await page.locator('.account-entry [data-open]').getAttribute('data-open'),text.id);await search.fill('');checks.push('real search includes both active marker labels');
   const responsePromise=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/accounts/${quota.id}/automation`&&response.request().method()==='POST');await page.locator(`[data-automation="${quota.id}"]`).click();const changed=await responsePromise;assert.deepEqual(changed.request().postDataJSON(),{enabled:true});await changed.finished();await shown(page,quota.id,{cooling:true,enabled:false});const saved=(await api('/state')).accounts.find(account=>account.id===quota.id);assert.equal(saved.automationEnabled,true);assert.deepEqual(saved.cooldownMarker,{accountId:quota.id,until:future,reason:'QUOTA_EXHAUSTED',label:'额度用尽'});assert.ok(!/已启用|开启成功|已开启/.test(await page.locator('#desktop-notice').textContent()));checks.push('effective-off switch is clickable, retains native marker, stays visibly off and does not falsely claim enabled');
   // First expire only an already-disabled account, while quota remains future.
   // No account state changes after reload: this distinguishes displayedCooling
   // refresh from the unchanged displayedEnabled=false signature.
   const textExpiry=Date.now()+4000;await nativeUpdate({accountId:text.id,until:textExpiry,reason:'NON_GENERATION_RESPONSE'});await page.reload();await shown(page,text.id,{cooling:true,enabled:false});await shown(page,text.id,{cooling:false,enabled:false});assert.ok(Date.now()>=textExpiry);await shown(page,quota.id,{cooling:true,enabled:false});await search.fill('无用账号 可删除');assert.equal(await page.locator('.account-entry').count(),0);await search.fill('');assert.equal((await api('/state')).accounts.find(account=>account.id===text.id).automationEnabled,false);checks.push('real wall-clock expiry redraws an automation-disabled row and drops its label from search without enabling it');
   const quotaExpiry=Date.now()+4000;await nativeUpdate({accountId:quota.id,until:quotaExpiry,reason:'QUOTA_EXHAUSTED'});await page.reload();await shown(page,quota.id,{cooling:true,enabled:false});await shown(page,quota.id,{cooling:false,enabled:true});assert.ok(Date.now()>=quotaExpiry);await shown(page,text.id,{cooling:false,enabled:false});await search.fill('额度用尽');assert.equal(await page.locator('.account-entry').count(),0);await search.fill('');const state=await api('/state');assert.equal(state.accounts.find(account=>account.id===quota.id).automationEnabled,true);assert.equal(state.accounts.find(account=>account.id===text.id).automationEnabled,false);checks.push('real wall-clock quota expiry removes the marker and restores only the actual saved automation boolean');
   const expiredScreenshot=path.join(outputDirectory,'account-cooldown-expired-'+viewport.width+'.png');await page.screenshot({path:expiredScreenshot});assert.deepEqual(errors,[]);assert.deepEqual(badResponses,[]);assert.deepEqual(unexpectedRequests,[]);
   results.push({viewport,checks,layout,controls,futureScreenshot,expiredScreenshot,errors,badResponses,unexpectedRequests});
  }finally{cleaning=true;await context?.close();await web?.close();assert.equal(path.dirname(directory),await realpath(os.tmpdir()));assert.match(path.basename(directory),/^owb-account-cooldown-ui-/);await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:50});}
 }
 const report={syntheticOnly:true,realHttpServer:true,nativeMarkerHook:true,headless:true,independentBrowser:true,noExternalPageRequests:true,narrowViewport:'390×844 checks the desktop minimum-width boundary; it is not a mobile product claim',results};await writeFile(path.join(outputDirectory,'account-cooldown-ui-results.json'),JSON.stringify(report,null,2)+'\n');return report;
}
test('account cooldown UI labels, search, switch semantics and natural expiry at desktop and narrow desktop boundary',{skip:process.env.OWB_ACCOUNT_COOLDOWN_UI!=='1'?'Run with OWB_ACCOUNT_COOLDOWN_UI=1':false,timeout:120000},async()=>{const playwright=await cachedPlaywright(),browser=await playwright.chromium.launch({headless:true});try{console.log(JSON.stringify(await runAccountCooldownUiTests(browser),null,2));}finally{await browser.close();}});
