import net from 'node:net';
import {domainToASCII} from 'node:url';

const proxyError=(message,code='PROXY_CONNECTION')=>Object.assign(new Error(message),{code});
const bad=message=>{throw proxyError(message,'PROXY_CONFIG');};

/** Independent parser for SOCKS5 endpoints and optional loopback HTTP/SOCKS5 parents. */
export function parseProxy(value,isParent=false){
  if(typeof value!=='string')bad('代理地址必须为文本。');const input=value.trim();if(isParent&&!input)return null;
  if(!input||input.length>2048||/[\r\n\0]/.test(input))bad('代理地址格式无效。');
  let host,port,username='',password='',protocol='socks5';
  if(input.includes('://')){
    let parsed;try{parsed=new URL(input);}catch{bad('代理网址格式无效。');}
    protocol=parsed.protocol.slice(0,-1);if(!(isParent?['http','socks5']:['socks5']).includes(protocol)||!['','/'].includes(parsed.pathname)||parsed.search||parsed.hash)bad('独立代理只支持SOCKS5，本机中转支持HTTP/SOCKS5。');
    host=parsed.hostname;port=parsed.port||(protocol==='http'?'80':'1080');try{username=decodeURIComponent(parsed.username);password=decodeURIComponent(parsed.password);}catch{bad('代理认证编码无效。');}
  }else{
    const match=/^(\[[^\]]+\]|[^:]+):(\d+)(?::([^:]*):(.*))?$/.exec(input);if(!match)bad('请使用host:port或host:port:username:password。');[,host,port,username='',password='']=match;
  }
  host=host.replace(/^\[|\]$/g,'');if(/[\s/\\@?#\0]/.test(host))bad('代理主机无效。');
  if(!net.isIP(host))host=domainToASCII(host).toLowerCase();
  if(!host||host.length>253||!net.isIP(host)&&!host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)))bad('代理主机无效。');
  if(!/^\d+$/.test(String(port))||Number(port)<1||Number(port)>65535)bad('代理端口必须为1–65535。');
  if(Boolean(username)!==Boolean(password)||[username,password].some(s=>/[\r\n\0]/.test(s)||Buffer.byteLength(s)>255))bad('用户名与密码须同时填写且各不超过255字节。');
  if(isParent&&!['localhost','127.0.0.1','::1'].includes(host))bad('本机中转只接受localhost、127.0.0.1或[::1]。');
  if(net.isIPv6(host))host=new URL(`http://[${host}]/`).hostname.slice(1,-1).toLowerCase();
  return{host,port:Number(port),username,password,protocol};
}

function readExact(socket,count){return new Promise((resolve,reject)=>{
  const cleanup=()=>{socket.off('readable',read);socket.off('error',failed);socket.off('end',ended);socket.off('close',ended);};
  const failed=error=>{cleanup();reject(error?.code?error:proxyError('代理连接失败。'));};const ended=()=>failed(proxyError('代理连接提前关闭。','PROXY_CLOSED'));
  const read=()=>{const data=socket.read(count);if(data!==null){cleanup();resolve(data);}else if(socket.destroyed||socket.readableEnded)ended();};
  socket.on('readable',read).once('error',failed).once('end',ended).once('close',ended);read();
});}
function addressBytes(host){
  if(net.isIPv4(host))return Buffer.from([1,...host.split('.').map(Number)]);
  if(net.isIPv6(host)){
    let canonical=new URL(`http://[${host}]/`).hostname.slice(1,-1);const [left,right]=canonical.split('::');const a=left?left.split(':'):[],b=right?right.split(':'):[];const parts=canonical.includes('::')?[...a,...Array(8-a.length-b.length).fill('0'),...b]:a;
    const bytes=Buffer.alloc(17);bytes[0]=4;for(let i=0;i<8;i++)bytes.writeUInt16BE(parseInt(parts[i],16),1+i*2);return bytes;
  }
  const encoded=Buffer.from(domainToASCII(host),'utf8');if(!encoded.length||encoded.length>255)bad('目标主机无效。');return Buffer.concat([Buffer.from([3,encoded.length]),encoded]);
}
async function readAddress(socket,type){
  if(type===1)return [...await readExact(socket,4)].join('.');
  if(type===3){const length=(await readExact(socket,1))[0];if(!length)throw proxyError('目标域名为空。');return(await readExact(socket,length)).toString('utf8');}
  if(type===4){const bytes=await readExact(socket,16);return Array.from({length:8},(_,i)=>bytes.readUInt16BE(i*2).toString(16)).join(':');}
  throw proxyError('不支持的SOCKS地址类型。','PROXY_TARGET');
}
function checkedTarget(host,port){if(typeof host!=='string'||!host||host.length>253||/[\s\0/\\@?#]/.test(host)||!Number.isInteger(port)||port<1||port>65535)bad('目标主机或端口无效。');return{host,port};}
async function socksHandshake(socket,proxy,host,port,observe=()=>{}){
  observe('negotiation');const method=proxy.username?2:0;socket.write(Buffer.from([5,1,method]));const selected=await readExact(socket,2);if(selected[0]!==5||selected[1]!==method)throw proxyError('SOCKS5认证协商失败。','PROXY_NEGOTIATION');
  if(method===2){observe('auth');const user=Buffer.from(proxy.username),pass=Buffer.from(proxy.password);socket.write(Buffer.concat([Buffer.from([1,user.length]),user,Buffer.from([pass.length]),pass]));const response=await readExact(socket,2);if(response[0]!==1||response[1]!==0)throw proxyError('代理用户名或密码被拒绝。','PROXY_AUTH_REJECTED');}
  observe('target');const ending=Buffer.alloc(2);ending.writeUInt16BE(port);socket.write(Buffer.concat([Buffer.from([5,1,0]),addressBytes(host),ending]));const response=await readExact(socket,4);if(response[0]!==5||response[1]!==0||response[2]!==0)throw proxyError('代理拒绝连接目标。','PROXY_TARGET');await readAddress(socket,response[3]);await readExact(socket,2);
}
async function httpConnect(socket,parent,main){
  const authority=`${net.isIPv6(main.host)?`[${main.host}]`:main.host}:${main.port}`;const auth=parent.username?`Proxy-Authorization: Basic ${Buffer.from(`${parent.username}:${parent.password}`).toString('base64')}\r\n`:'';
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth}\r\n`);let header='';
  while(!header.endsWith('\r\n\r\n')){if(header.length>=16384)throw proxyError('本机HTTP中转响应过长。','PROXY_PARENT');header+=(await readExact(socket,1)).toString('latin1');}
  if(!/^HTTP\/1\.[01] 200(?:\s|\r)/.test(header))throw proxyError('本机HTTP中转拒绝CONNECT。','PROXY_PARENT');
}

/** Connect only via configured upstream(s). A failed proxy never triggers a direct target connection. */
export async function connectThroughProxy(configuration,targetHost,targetPort,{timeoutMs=15000,signal,observe=()=>{}}={}){
  checkedTarget(targetHost,targetPort);if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>120000)bad('代理连接超时参数无效。');
  const main=parseProxy(configuration?.proxy),parent=parseProxy(configuration?.parent??'',true),endpoint=parent??main;
  if(signal?.aborted)throw proxyError('代理连接已取消。','PROXY_CANCELLED');
  const socket=net.createConnection({host:parent?.host==='localhost'?'127.0.0.1':endpoint.host,port:endpoint.port});socket.on('error',()=>{});
  const timer=setTimeout(()=>socket.destroy(proxyError('代理握手超时。','PROXY_TIMEOUT')),timeoutMs);const abort=()=>socket.destroy(proxyError('代理连接已取消。','PROXY_CANCELLED'));signal?.addEventListener('abort',abort,{once:true});socket.once('close',()=>signal?.removeEventListener('abort',abort));
  try{
    observe(parent?'parent':'tcp');await new Promise((resolve,reject)=>{const clean=()=>{socket.off('connect',ready);socket.off('error',failed);socket.off('close',closed);};const ready=()=>{clean();resolve();};const failed=error=>{clean();reject(error);};const closed=()=>failed(proxyError('代理TCP连接已关闭。','PROXY_CLOSED'));socket.once('connect',ready).once('error',failed).once('close',closed);});
    if(parent?.protocol==='socks5')await socksHandshake(socket,parent,main.host,main.port,()=>observe('parent'));
    else if(parent)await httpConnect(socket,parent,main);
    await socksHandshake(socket,main,targetHost,targetPort,observe);clearTimeout(timer);observe('connected');return socket;
  }catch(error){clearTimeout(timer);socket.destroy();throw error;}
}

/** Loopback-only unauthenticated local endpoint forwarding to the authenticated SOCKS5 configuration. */
export async function createProxyTunnel(configuration,{timeoutMs=15000,allowTarget,observe=()=>{}}={}){
  parseProxy(configuration?.proxy);parseProxy(configuration?.parent??'',true);if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>120000)bad('代理连接超时参数无效。');const sockets=new Set();let closing=false,closePromise;
  const track=socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));return socket;};
  const server=net.createServer(client=>{
    track(client);const controller=new AbortController();let upstream,selected=false,report=()=>{};const timer=setTimeout(()=>client.destroy(proxyError('本地SOCKS请求超时。','PROXY_TIMEOUT')),timeoutMs);
    client.once('close',()=>{clearTimeout(timer);controller.abort();upstream?.destroy();});
    void(async()=>{
      const greeting=await readExact(client,2);if(greeting[0]!==5||greeting[1]===0)throw proxyError('本地SOCKS请求无效。');const methods=await readExact(client,greeting[1]);if(!methods.includes(0)){client.end(Buffer.from([5,255]));return;}client.write(Buffer.from([5,0]));selected=true;
      const header=await readExact(client,4);if(header[0]!==5||header[1]!==1||header[2]!==0)throw proxyError('本地代理仅支持SOCKS5 TCP CONNECT。','PROXY_TARGET');const host=await readAddress(client,header[3]),port=(await readExact(client,2)).readUInt16BE(0);checkedTarget(host,port);if(allowTarget&&!await allowTarget(host,port))throw proxyError('该目标不在允许范围。','PROXY_TARGET');
      report=observe(host,port)??(()=>{});if(typeof report!=='function')report=()=>{};
      upstream=track(await connectThroughProxy(configuration,host,port,{timeoutMs,signal:controller.signal,observe:report}));if(closing||client.destroyed){upstream.destroy();return;}
      clearTimeout(timer);client.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));client.pipe(upstream);upstream.pipe(client);upstream.once('close',()=>client.destroy());
    })().catch(error=>{clearTimeout(timer);try{report('failed',error.code??'PROXY_CONNECTION');}catch{}upstream?.destroy();if(selected&&!client.destroyed){client.end(Buffer.from([5,1,0,1,0,0,0,0,0,0]));const shutdown=setTimeout(()=>client.destroy(),100);shutdown.unref();}else client.destroy();});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});server.on('error',()=>{for(const socket of sockets)socket.destroy();});const address=server.address();
  return{host:'127.0.0.1',port:address.port,proxyUrl:`socks5://127.0.0.1:${address.port}`,get activeSockets(){return sockets.size;},close(){if(closePromise)return closePromise;closing=true;for(const socket of sockets)socket.destroy();closePromise=new Promise(resolve=>server.close(resolve));return closePromise;}};
}
