import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, access, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

test('real hidden Electron exact task-bound Doubao material acknowledgement stays single-send', {timeout:60000}, async()=>{
 const root=path.resolve(import.meta.dirname,'..'),temporaryRoot=await realpath(os.tmpdir()),directory=await mkdtemp(path.join(temporaryRoot,'owb-chat-authorization-')),resultFile=path.join(directory,'result.json');let child;
 try{
  const executable=process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');await access(executable);await mkdir(path.join(directory,'profile'));await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),`import ${JSON.stringify(pathToFileURL(path.join(root,'tests/fixtures/chat-authorization-electron.mjs')).href)};`);
  const env={...process.env,OWB_AUTHORIZATION_RESULT:resultFile,OWB_AUTHORIZATION_PROFILE:path.join(directory,'profile')};delete env.ELECTRON_RUN_AS_NODE;child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env});let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',value=>{output=(output+value).slice(-12000)});let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill()},50000);let exit;try{exit=await new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject)})}finally{clearTimeout(timer)}const trace=await readFile(resultFile+'.trace','utf8').catch(()=>'no trace');assert.equal(timedOut,false,trace+' '+output);assert.equal(exit,0,trace+' '+output);
  const result=JSON.parse(await readFile(resultFile,'utf8'));await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/chat-authorization-results.json'),JSON.stringify(result,null,2)+'\n');assert.equal(result.ok,true,JSON.stringify(result,null,2));assert.ok(result.checks.length>=24);assert.equal(result.externalRequests,0);assert.equal(result.sendRequests,result.fixtureCount);console.log(JSON.stringify(result,null,2));
 }finally{if(child?.exitCode===null)child.kill();if(path.dirname(directory)!==temporaryRoot||!path.basename(directory).startsWith('owb-chat-authorization-'))throw Error('Unexpected fixture cleanup path');await rm(directory,{recursive:true,force:true,maxRetries:4,retryDelay:100})}
});
