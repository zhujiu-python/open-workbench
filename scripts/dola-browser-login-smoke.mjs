import {spawn} from 'node:child_process';
import {mkdtemp,readFile,realpath,rm,writeFile,mkdir,unlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const root=path.resolve(import.meta.dirname,'..'),directory=await mkdtemp(path.join(os.tmpdir(),'owb-dola-login-native-'));
try{
 const checks=[];let limits='';
 for(const filename of ['native-dola-browser-login.mjs','native-dola-browser-login-scope.mjs']){
  const env={...process.env,OWB_DOLA_LOGIN_DIR:directory};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(process.env.OWB_ELECTRON||path.join(root,'node_modules/electron/dist/electron.exe'),[path.join(root,'tests',filename),'--disable-gpu','--no-first-run'],{windowsHide:true,shell:false,env,stdio:['ignore','pipe','pipe']});let output='',expired=false;child.stdout.on('data',part=>output=(output+part).slice(-8000));child.stderr.on('data',part=>output=(output+part).slice(-8000));const timer=setTimeout(()=>{expired=true;child.kill();},20000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);
  if(expired||code!==0){let pending='';try{pending=await readFile(path.join(directory,'result.json'),'utf8')+' cleanupStage='+await readFile(path.join(directory,'cleanup-stage.txt'),'utf8');}catch{}throw Error(filename+' did not exit normally: '+output+' '+pending);}
  const result=JSON.parse(await readFile(path.join(directory,'result.json'),'utf8'));if(!result.ok)throw Error(JSON.stringify(result,null,2));checks.push(...result.checks);if(result.limits)limits=result.limits;await unlink(path.join(directory,'result.json'));
 }
 const result={ok:true,checks,limits};await mkdir(path.join(root,'test-results'),{recursive:true});await writeFile(path.join(root,'test-results/dola-browser-login-native.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{const actual=await realpath(directory);if(path.dirname(actual)!==await realpath(os.tmpdir())||!path.basename(actual).startsWith('owb-dola-login-native-'))throw Error('Refusing cleanup outside this fixture.');await rm(actual,{recursive:true,force:true,maxRetries:5,retryDelay:80});}

