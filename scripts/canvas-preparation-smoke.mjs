import {spawn} from 'node:child_process';
import {mkdtemp,readFile,realpath,rm,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const root=path.resolve(import.meta.dirname,'..'),directory=await mkdtemp(path.join(os.tmpdir(),'owb-canvas-preparation-')),checks=[];
try{
 for(const phase of ['initial','restart']){
  const env={...process.env,OWB_CANVAS_PREPARATION_DIR:directory,OWB_CANVAS_PREPARATION_PHASE:phase};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist/electron.exe'),[path.join(root,'tests/native-canvas-preparation.mjs'),'--disable-gpu','--no-first-run'],{windowsHide:true,shell:false,env,stdio:['ignore','pipe','pipe']});let diagnostics='',expired=false;child.stdout.on('data',part=>diagnostics=(diagnostics+part).slice(-8000));child.stderr.on('data',part=>diagnostics=(diagnostics+part).slice(-8000));const timer=setTimeout(()=>{expired=true;child.kill();},45000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);if(expired||code!==0)throw Error('Hidden preparation fixture failed: '+diagnostics);const result=JSON.parse(await readFile(path.join(directory,'result-'+phase+'.json'),'utf8'));if(!result.ok)throw Error(JSON.stringify(result,null,2));checks.push(...result.checks);
 }
 const result={ok:true,checks,coverage:'Two official hidden Electron processes, 1440x900 and 390x844 localhost synthetic normal DOM. No original script/EXE, real website, real account or model API is loaded.'};await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/canvas-preparation-native.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{const actual=await realpath(directory),tempRoot=await realpath(os.tmpdir());if(path.dirname(actual)!==tempRoot||!path.basename(actual).startsWith('owb-canvas-preparation-'))throw Error('Refusing cleanup outside this fixture.');await rm(actual,{recursive:true,force:true,maxRetries:5,retryDelay:80});}
