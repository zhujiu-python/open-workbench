import {spawn} from 'node:child_process';
import {access,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),directory=await mkdtemp(path.join(os.tmpdir(),'owb-proxy-native-')),resultFile=path.join(directory,'result.json');
const source=`
import {app,BrowserWindow,session,safeStorage} from 'electron';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {createAccountProxyRuntime} from ${JSON.stringify(pathToFileURL(path.join(root,'electron/proxy-runtime.mjs')).href)};
const dir=${JSON.stringify(directory)},out=${JSON.stringify(resultFile)};app.setPath('userData',dir+'/profile');app.on('window-all-closed',()=>{});
const servers=[],sockets=new Set(),windows=new Map(),checks=[];let runtime;const hops=[];
async function read(socket,count){return new Promise((resolve,reject)=>{const clean=()=>{socket.off('readable',ready);socket.off('error',fail);socket.off('close',ended);};const fail=e=>{clean();reject(e);};const ended=()=>fail(new Error('synthetic upstream closed'));const ready=()=>{const b=socket.read(count);if(b){clean();resolve(b);}else if(socket.destroyed)ended();};socket.on('readable',ready).once('error',fail).once('close',ended);ready();});}
function tracked(socket){sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));return socket;}
async function serve(server,port){servers.push(server);await new Promise(resolve=>server.listen(port??0,'127.0.0.1',resolve));return server.address().port;}
async function socks(socket){tracked(socket);const first=await read(socket,2),methods=await read(socket,first[1]);assert.equal(first[0],5);assert.ok(methods.includes(2));socket.write(Buffer.from([5,2]));assert.equal((await read(socket,1))[0],1);const user=(await read(socket,(await read(socket,1))[0])).toString(),pass=(await read(socket,(await read(socket,1))[0])).toString();if(user!=='synthetic-user'||pass!=='synthetic-password'){socket.end(Buffer.from([1,1]));return;}socket.write(Buffer.from([1,0]));const header=await read(socket,4);assert.deepEqual([...header.subarray(0,3)],[5,1,0]);let host;if(header[3]===1)host=[...await read(socket,4)].join('.');else if(header[3]===3)host=(await read(socket,(await read(socket,1))[0])).toString();else throw new Error('only local IPv4 fixture supported');const port=(await read(socket,2)).readUInt16BE(0);assert.equal(host,'127.0.0.1');hops.push({type:'main',host,port});const remote=tracked(net.createConnection({host,port}));socket.once('close',()=>remote.destroy());await once(remote,'connect');socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));socket.pipe(remote);remote.pipe(socket);remote.once('close',()=>socket.destroy());}
async function parent(socket){tracked(socket);let header='';while(!header.endsWith('\\r\\n\\r\\n')){assert.ok(header.length<16384);header+=(await read(socket,1)).toString('latin1');}assert.ok(header.includes('Proxy-Authorization: Basic '+Buffer.from('parent-user:parent-password').toString('base64')));const match=/^CONNECT (127\\.0\\.0\\.1):(\\d+) HTTP\\/1\\.1/.exec(header);assert.ok(match);hops.push({type:'parent',host:match[1],port:Number(match[2])});const remote=tracked(net.createConnection({host:match[1],port:Number(match[2])}));socket.once('close',()=>remote.destroy());await once(remote,'connect');socket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');socket.pipe(remote);remote.pipe(socket);remote.once('close',()=>socket.destroy());}
const ready=async window=>{if(window.webContents.isLoading())await once(window.webContents,'did-finish-load');};
app.whenReady().then(async()=>{
try{
 const restarting=process.env.OWB_PROXY_PHASE==='restart';let ports=restarting?JSON.parse(await readFile(dir+'/ports.json','utf8')):{};
 ports.site=await serve(http.createServer((req,res)=>{if(req.url.startsWith('/ip')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ip:'192.0.2.123'}));}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>native proxy fixture</title><p>synthetic local</p>');}}),ports.site);
 ports.main=await serve(net.createServer(socket=>{void socks(socket).catch(()=>socket.destroy());}),ports.main);ports.parent=await serve(net.createServer(socket=>{void parent(socket).catch(()=>socket.destroy());}),ports.parent);if(!restarting)await writeFile(dir+'/ports.json',JSON.stringify(ports));
 const origin='http://127.0.0.1:'+ports.site;const accounts=[{id:'synthetic_a',name:'A',proxy:'',url:origin},{id:'synthetic_b',name:'B',proxy:'',url:origin}];const sa=session.fromPartition('persist:owb-account-synthetic_a'),sb=session.fromPartition('persist:owb-account-synthetic_b');
 for(const account of accounts){const window=new BrowserWindow({show:false,webPreferences:{session:account.id==='synthetic_a'?sa:sb,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});windows.set(account.id,window);}
 const parameters={dataDir:dir+'/state',safeStorage,session,getAccounts:()=>accounts,getViews:id=>{const window=windows.get(id);return window&&!window.isDestroyed()?[window.webContents]:[];},confirmChange:async()=>true,testEndpoints:[{service:'local-synthetic',url:origin+'/ip',json:true}]};
 runtime=await createAccountProxyRuntime(parameters);for(const account of accounts)await runtime.ensureAccount(account,account.id==='synthetic_a'?sa:sb);for(const window of windows.values())await window.loadURL(origin+'/page');
 if(!restarting){
   await sa.cookies.set({url:origin,name:'fixture',value:'synthetic-A',expirationDate:Date.now()/1000+3600});await sb.cookies.set({url:origin,name:'fixture',value:'synthetic-B',expirationDate:Date.now()/1000+3600});
   const[p]=await runtime.save({name:'合成认证代理',lines:'127.0.0.1:'+ports.main+':synthetic-user:synthetic-password',parent:'http://parent-user:parent-password@127.0.0.1:'+ports.parent});
   const tested=await runtime.test([p.id]);assert.equal(tested[0].ok,true);assert.equal(tested[0].ip,'192.0.2.123');assert.ok(hops.some(h=>h.type==='parent'));assert.ok(hops.some(h=>h.type==='main'));
   const bytes=await readFile(dir+'/state/proxy-pool.json','utf8');assert.ok(!bytes.includes('synthetic-password'));assert.ok(!bytes.includes('parent-password'));checks.push('actual Electron OS encryption persists no plaintext credentials; authenticated HTTP parent and SOCKS main reach local-only exit fixture');
   const bBefore=await sb.resolveProxy(origin);const preview=await runtime.preview({accountIds:['synthetic_a'],proxyIds:[p.id],capacity:1});const applied=await runtime.apply(preview.token);assert.equal(applied.applied,1);assert.equal(runtime.status(preview.token).done,true);assert.equal(await sb.resolveProxy(origin),bBefore);await ready(windows.get('synthetic_a'));checks.push('confirmed account apply retests the exit, changes only selected session and refreshes its native view');
 }else checks.push('fresh Electron process decrypts saved native credentials and restores the existing account binding');
 assert.match(await sa.resolveProxy(origin),/^SOCKS5 127\\.0\\.0\\.1:/);assert.equal(await sb.resolveProxy(origin),'DIRECT');
 await sa.closeAllConnections();const before=hops.filter(h=>h.type==='main').length;const response=await sa.fetch(origin+'/ip?native-account');assert.equal((await response.json()).ip,'192.0.2.123');assert.ok(hops.filter(h=>h.type==='main').length>before);const directBefore=hops.filter(h=>h.type==='main').length;assert.equal((await(await sb.fetch(origin+'/ip?unselected')).json()).ip,'192.0.2.123');assert.equal(hops.filter(h=>h.type==='main').length,directBefore);checks.push('native session.fetch honors local SOCKS relay with loopback bypass disabled; unselected account remains on system network');
 assert.equal((await sa.cookies.get({name:'fixture'}))[0].value,'synthetic-A');assert.equal((await sb.cookies.get({name:'fixture'}))[0].value,'synthetic-B');checks.push('proxy application and process restart retain separate native account cookie jars');
 await runtime.releaseAccount('synthetic_a');await assert.rejects(sa.fetch(origin+'/ip?released'));assert.equal((await(await sb.fetch(origin+'/ip?still-open')).json()).ip,'192.0.2.123');await runtime.ensureAccount(accounts[0],sa);assert.equal((await(await sa.fetch(origin+'/ip?resumed')).json()).ip,'192.0.2.123');checks.push('releasing a bound account blocks its actual requests until its configured proxy is restored');
 await sa.cookies.flushStore();await sb.cookies.flushStore();await runtime.close();runtime=null;
 if(restarting){
   const cryptoDenied=new Proxy(safeStorage,{get(target,key){if(key==='decryptStringAsync')return async()=>{throw new Error('controlled native decryption denial');};if(key==='decryptString')return()=>{throw new Error('controlled native decryption denial');};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
   runtime=await createAccountProxyRuntime({...parameters,safeStorage:cryptoDenied});await assert.rejects(runtime.ensureAccount(accounts[0],sa),/不会改用直连/);await assert.rejects(sa.fetch(origin+'/ip?denied'));await runtime.ensureAccount(accounts[1],sb);assert.equal((await(await sb.fetch(origin+'/ip?unselected-after-denial')).json()).ip,'192.0.2.123');checks.push('controlled decrypt failure leaves bound native account fail-closed while an unselected account remains usable');
 }
 await writeFile(out,JSON.stringify({ok:true,checks},null,2));
}catch(error){await writeFile(out,JSON.stringify({ok:false,checks,error:error.stack},null,2));}
finally{await runtime?.close().catch(()=>{});for(const window of windows.values())if(!window.isDestroyed())window.destroy();for(const socket of sockets)socket.destroy();for(const server of servers){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}app.exit(0);}
});
`;
try{
  await writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',main:'main.mjs'}));await writeFile(path.join(directory,'main.mjs'),source);const executable=process.env.OWB_ELECTRON??path.join(root,'node_modules','electron','dist','electron.exe');await access(executable);const checks=[];
  for(const phase of ['initial','restart']){
    const env={...process.env,OWB_PROXY_PHASE:phase};delete env.ELECTRON_RUN_AS_NODE;const child=spawn(executable,[directory,'--disable-gpu','--no-first-run'],{windowsHide:true,env,stdio:['ignore','pipe','pipe']});let diagnostics='';child.stdout.on('data',x=>diagnostics+=x);child.stderr.on('data',x=>diagnostics+=x);let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill();},45000);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);if(timedOut||code!==0)throw new Error(`代理native烟测${phase}未正常结束: ${diagnostics.slice(-2000)}`);const result=JSON.parse(await readFile(resultFile,'utf8'));if(!result.ok)throw new Error(`${phase}: ${result.error}`);checks.push(...result.checks);await rm(resultFile);
  }
  console.log(JSON.stringify({ok:true,checks,coverage:'Official hidden Electron, actual OS safeStorage, synthetic localhost authenticated chain, native session.fetch and request guards, two-process restart. No external exit endpoint was contacted.'},null,2));
}finally{const absolute=path.resolve(directory);if(path.dirname(absolute)!==path.resolve(os.tmpdir())||!path.basename(absolute).startsWith('owb-proxy-native-'))throw new Error('拒绝清理非本次代理烟测目录。');await rm(absolute,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
