import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {parseProxy,createProxyTunnel,connectThroughProxy} from '../server/proxy-transport.mjs';

// Independent, local-only fixture parser: no production negotiation helper is used by these servers.
class Reader{
  constructor(socket){this.socket=socket;this.buffer=Buffer.alloc(0);this.waiters=[];this.ended=false;this.onData=chunk=>{this.buffer=Buffer.concat([this.buffer,chunk]);this.wake();};this.onEnd=()=>{this.ended=true;this.wake();};socket.on('data',this.onData).on('close',this.onEnd).on('error',this.onEnd);}
  wake(){for(const resolve of this.waiters.splice(0))resolve();}
  async read(size){while(this.buffer.length<size){if(this.ended)throw new Error('fixture connection ended');await new Promise(resolve=>this.waiters.push(resolve));}const data=this.buffer.subarray(0,size);this.buffer=this.buffer.subarray(size);return data;}
  release(){this.socket.pause();this.socket.off('data',this.onData).off('close',this.onEnd).off('error',this.onEnd);if(this.buffer.length)this.socket.unshift(this.buffer);}
}
async function address(reader,type){if(type===1)return[...await reader.read(4)].join('.');if(type===3)return(await reader.read((await reader.read(1))[0])).toString();if(type===4){const b=await reader.read(16);return Array.from({length:8},(_,i)=>b.readUInt16BE(i*2).toString(16)).join(':');}throw new Error('fixture unknown address');}
async function listen(t,handler){const sockets=new Set();const server=net.createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));void Promise.resolve(handler(socket)).catch(()=>socket.destroy());});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));});return{server,sockets,port:server.address().port};}
async function echo(t){let accepted=0;const service=await listen(t,socket=>{accepted++;socket.pipe(socket);});return{...service,get accepted(){return accepted;}};}
async function socks(t,{auth,stall=false}={}){const requests=[];const service=await listen(t,async socket=>{
  if(stall)return;const reader=new Reader(socket);const greeting=await reader.read(2);assert.equal(greeting[0],5);const methods=await reader.read(greeting[1]);const wanted=auth?2:0;if(!methods.includes(wanted)){socket.end(Buffer.from([5,255]));return;}socket.write(Buffer.from([5,wanted]));
  if(auth){assert.equal((await reader.read(1))[0],1);const user=(await reader.read((await reader.read(1))[0])).toString();const pass=(await reader.read((await reader.read(1))[0])).toString();if(user!==auth.user||pass!==auth.pass){socket.end(Buffer.from([1,1]));return;}socket.write(Buffer.from([1,0]));}
  const header=await reader.read(4);assert.deepEqual([...header.subarray(0,3)],[5,1,0]);const host=await address(reader,header[3]),port=(await reader.read(2)).readUInt16BE(0);requests.push({host,port});
  assert.ok(['127.0.0.1','localhost','0:0:0:0:0:0:0:1'].includes(host),'fixture refuses every external destination');
  const remote=net.createConnection({host:host==='localhost'?'127.0.0.1':host,port});remote.on('error',()=>socket.destroy());socket.once('close',()=>remote.destroy());await once(remote,'connect');socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));reader.release();socket.pipe(remote);remote.pipe(socket);remote.once('close',()=>socket.destroy());
 });return{...service,requests};}
async function httpParent(t,{auth,deny=false}={}){const requests=[];const service=await listen(t,async socket=>{
  const reader=new Reader(socket);let header='';while(!header.endsWith('\r\n\r\n')){assert.ok(header.length<16384);header+=(await reader.read(1)).toString('latin1');}requests.push(header);
  if(deny||auth&&!header.includes(`Proxy-Authorization: Basic ${Buffer.from(`${auth.user}:${auth.pass}`).toString('base64')}\r\n`)){socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');return;}
  const match=/^CONNECT (127\.0\.0\.1):(\d+) HTTP\/1\.1\r\n/.exec(header);assert.ok(match,'HTTP fixture accepts only a loopback CONNECT');const remote=net.createConnection({host:match[1],port:Number(match[2])});remote.on('error',()=>socket.destroy());socket.once('close',()=>remote.destroy());await once(remote,'connect');socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');reader.release();socket.pipe(remote);remote.pipe(socket);remote.once('close',()=>socket.destroy());
 });return{...service,requests};}
async function wait(predicate){const end=Date.now()+3000;while(Date.now()<end){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('fixture wait timed out');}
async function exchange(socket,value='synthetic-echo'){const response=once(socket,'data');socket.write(value);assert.equal((await response)[0].toString(),value);}

test('Proxy transport: strict independent endpoint parser supports raw auth, percent encoding, IPv6 and local parents',()=>{
  assert.deepEqual(parseProxy('proxy.example:1080:synthetic-user:synthetic:password'),{host:'proxy.example',port:1080,username:'synthetic-user',password:'synthetic:password',protocol:'socks5'});
  assert.equal(parseProxy('socks5://synthetic%40user:synthetic%3Apass@127.0.0.1:1080').username,'synthetic@user');assert.equal(parseProxy('[::1]:1080').host,'::1');assert.equal(parseProxy('http://localhost:8080',true).protocol,'http');assert.equal(parseProxy('',true),null);
  for(const input of ['http://127.0.0.1:80','socks4://127.0.0.1:1080','127.0.0.1:0','127.0.0.1:65536','proxy..example:1080','127.0.0.1:1080:user:','socks5://u:p@127.0.0.1:1080/path','127.0.0.1:1080\r\nInjected'])assert.throws(()=>parseProxy(input));
  for(const input of ['http://192.0.2.1:8080','socks5://example.com:1080','http://127.0.0.2:8080','https://localhost:8080'])assert.throws(()=>parseProxy(input,true));
});

test('Proxy transport: authenticated main SOCKS server reaches only local fixture through local relay',{timeout:10000},async t=>{
  const target=await echo(t),main=await socks(t,{auth:{user:'synthetic-user',pass:'synthetic-password'}});const stages=[];
  const relay=await createProxyTunnel({proxy:`127.0.0.1:${main.port}:synthetic-user:synthetic-password`},{allowTarget:(host,port)=>host==='127.0.0.1'&&port===target.port,observe:()=>stage=>stages.push(stage)});t.after(()=>relay.close());assert.equal(relay.host,'127.0.0.1');
  const socket=await connectThroughProxy({proxy:relay.proxyUrl},'127.0.0.1',target.port);t.after(()=>socket.destroy());await exchange(socket);assert.deepEqual(main.requests,[{host:'127.0.0.1',port:target.port}]);assert.ok(stages.includes('auth'));assert.ok(stages.includes('connected'));assert.equal(target.accepted,1);
  const closed=once(socket,'close');await relay.close();await closed;await wait(()=>relay.activeSockets===0);assert.equal(relay.activeSockets,0);
});

test('Proxy transport: local HTTP CONNECT parent authenticates before the main SOCKS authentication',{timeout:10000},async t=>{
  const target=await echo(t),main=await socks(t,{auth:{user:'main-user',pass:'main-password'}}),parent=await httpParent(t,{auth:{user:'parent-user',pass:'parent-password'}});
  const socket=await connectThroughProxy({proxy:`127.0.0.1:${main.port}:main-user:main-password`,parent:`http://parent-user:parent-password@127.0.0.1:${parent.port}`},'127.0.0.1',target.port);t.after(()=>socket.destroy());await exchange(socket,'http-parent-chain');assert.equal(parent.requests.length,1);assert.match(parent.requests[0],new RegExp(`^CONNECT 127\\.0\\.0\\.1:${main.port} HTTP/1\\.1`));assert.equal(main.requests[0].port,target.port);
});

test('Proxy transport: authenticated local SOCKS parent chains to authenticated main without a direct fallback',{timeout:10000},async t=>{
  const target=await echo(t),main=await socks(t,{auth:{user:'main-user',pass:'main-password'}}),parent=await socks(t,{auth:{user:'parent-user',pass:'parent-password'}});
  const socket=await connectThroughProxy({proxy:`127.0.0.1:${main.port}:main-user:main-password`,parent:`socks5://parent-user:parent-password@127.0.0.1:${parent.port}`},'127.0.0.1',target.port);t.after(()=>socket.destroy());await exchange(socket,'socks-parent-chain');assert.deepEqual(parent.requests,[{host:'127.0.0.1',port:main.port}]);assert.deepEqual(main.requests,[{host:'127.0.0.1',port:target.port}]);assert.equal(target.accepted,1);
});

test('Proxy transport: rejected credentials and denied parent never reach target and relay reports original error',{timeout:10000},async t=>{
  const target=await echo(t),main=await socks(t,{auth:{user:'synthetic-user',pass:'synthetic-password'}});
  await assert.rejects(connectThroughProxy({proxy:`127.0.0.1:${main.port}:synthetic-user:wrong-password`},'127.0.0.1',target.port),error=>error.code==='PROXY_AUTH_REJECTED');assert.equal(target.accepted,0);
  const reports=[];const relay=await createProxyTunnel({proxy:`127.0.0.1:${main.port}:synthetic-user:wrong-password`},{observe:()=>((stage,code)=>reports.push({stage,code}))});t.after(()=>relay.close());await assert.rejects(connectThroughProxy({proxy:relay.proxyUrl},'127.0.0.1',target.port));await wait(()=>relay.activeSockets===0);assert.ok(reports.some(r=>r.code==='PROXY_AUTH_REJECTED'));assert.equal(target.accepted,0);
  const parent=await httpParent(t,{deny:true});await assert.rejects(connectThroughProxy({proxy:`127.0.0.1:${main.port}`,parent:`http://127.0.0.1:${parent.port}`},'127.0.0.1',target.port),error=>error.code==='PROXY_PARENT');assert.equal(main.requests.length,0);assert.equal(target.accepted,0);
});

test('Proxy transport: handshake timeout, target restriction and incomplete clients are closed and release sockets',{timeout:10000},async t=>{
  const target=await echo(t),stalled=await socks(t,{stall:true});await assert.rejects(connectThroughProxy({proxy:`127.0.0.1:${stalled.port}`},'127.0.0.1',target.port,{timeoutMs:60}),error=>error.code==='PROXY_TIMEOUT');assert.equal(target.accepted,0);
  const main=await socks(t);const relay=await createProxyTunnel({proxy:`127.0.0.1:${main.port}`},{timeoutMs:70,allowTarget:()=>false});t.after(()=>relay.close());await assert.rejects(connectThroughProxy({proxy:relay.proxyUrl},'127.0.0.1',target.port));assert.equal(main.requests.length,0);
  const incomplete=net.createConnection({host:relay.host,port:relay.port});incomplete.on('error',()=>{});await once(incomplete,'connect');const ended=once(incomplete,'close');incomplete.write(Buffer.from([5]));await ended;await wait(()=>relay.activeSockets===0);assert.equal(target.accepted,0);
});
