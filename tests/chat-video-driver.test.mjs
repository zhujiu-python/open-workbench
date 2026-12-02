import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createChatVideoDriver } from '../electron/chat-video-driver.mjs';

test('chat video support requires an explicit mapped platform/model and safe test origin',()=>{
 const driver=createChatVideoDriver();
 const input={kind:'video',platform:'dola',generationMode:'chat',model:'dreamina-seedance2.5',prompt:'synthetic',duration:10,ratio:'16:9'};
 assert.equal(driver.supports(input).supported,true);assert.equal(driver.supports({...input,generationMode:'canvas'}).supported,false);assert.equal(driver.supports({...input,model:'invented-model'}).supported,false);assert.equal(driver.supports({...input,kind:'text'}).supported,false);
 assert.throws(()=>createChatVideoDriver({testOrigins:['http://external.invalid']}),/本机/);
 assert.equal(driver.context().selectorsLiveVerified,false);
});

test('real hidden Electron chat driver DOM positive/negative and restart fixtures',async()=>{
 const root=path.resolve(import.meta.dirname,'..'),directory=await mkdtemp(path.join(os.tmpdir(),'owb-chat-driver-')),resultFile=path.join(directory,'result.json');
 let child;
 try{
  const executable=process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);
  const main=pathToFileURL(path.join(root,'tests/fixtures/chat-video-driver-electron.mjs')).href;
  await mkdir(path.join(directory,'profile'));
  await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),`import ${JSON.stringify(main)};`);
  child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,OWB_CHAT_TEST_RESULT:resultFile,OWB_CHAT_TEST_PROFILE:path.join(directory,'profile')}});
  let output='';child.stderr.on('data',value=>{output+=value});child.stdout.on('data',value=>{output+=value});
  let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill()},45000);
  const exit=await new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject)});clearTimeout(timer);
  const trace=await readFile(resultFile+'.trace','utf8').catch(()=>'no trace');
  assert.equal(timedOut,false,'Hidden Electron fixture timed out: '+trace+' '+output.slice(-1000));assert.equal(exit,0,'Electron fixture exit: '+trace+' '+output.slice(-1000));
  const result=JSON.parse(await readFile(resultFile,'utf8'));assert.equal(result.ok,true,JSON.stringify(result,null,2));assert.ok(result.checks.length>=12);
  await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/chat-video-driver-results.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result,null,2));
 }finally{
  if(child?.exitCode===null)child.kill();
  if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('owb-chat-driver-'))throw Error('Unexpected cleanup path');
  await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100});
 }
});
