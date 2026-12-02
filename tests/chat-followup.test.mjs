import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,access} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

test('real hidden Electron wrapped-message and one-shot same-conversation followup contract',{timeout:120000},async()=>{
 const root=path.resolve(import.meta.dirname,'..'),tempRoot=await realpath(os.tmpdir()),directory=await mkdtemp(path.join(tempRoot,'owb-chat-followup-')),resultFile=path.join(directory,'result.json');let child;
 try{
  const executable=process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);await mkdir(path.join(directory,'profile'));await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),'import '+JSON.stringify(pathToFileURL(path.join(root,'tests/fixtures/chat-followup-electron.mjs')).href)+';\n');
  child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,OWB_CHAT_FOLLOWUP_RESULT:resultFile,OWB_CHAT_FOLLOWUP_PROFILE:path.join(directory,'profile')}});let output='';child.stdout.on('data',part=>output=(output+part).slice(-20000));child.stderr.on('data',part=>output=(output+part).slice(-20000));let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill();},100000);const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);
  await mkdir(path.join(root,'test-results'),{recursive:true});for(const suffix of ['', '.trace']){const value=await readFile(resultFile+suffix,'utf8').catch(()=>null);if(value!==null)await writeFile(path.join(root,'test-results/chat-followup-'+(process.env.OWB_CHAT_FOLLOWUP_CASE?'filtered':'native')+(suffix||'.json')),value);}assert.equal(timedOut,false,output.slice(-2000));assert.equal(exit,0,output.slice(-2000));const result=JSON.parse(await readFile(resultFile,'utf8'));console.log(JSON.stringify(result,null,2));assert.equal(result.ok,true,JSON.stringify(result,null,2));assert.ok(result.checks.length>=(process.env.OWB_CHAT_FOLLOWUP_CASE?1:25));assert.equal(result.failures.length,0);
 }finally{if(child?.exitCode===null)child.kill();assert.equal(path.dirname(directory),tempRoot);assert.match(path.basename(directory),/^owb-chat-followup-/);await rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:100});}
});
