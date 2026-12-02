import {createHash,randomBytes} from 'node:crypto';

// Observed v1 seed-to-profile contract. This pure implementation has no browser or I/O access.
const displays=[
  [1920,1080,1040,1],[1536,864,824,1.25],[2560,1440,1400,1],
  [1707,960,920,1.5],[1600,900,860,1],[1440,900,860,1],[1366,768,728,1],
];
const devices=[
  [8,8,'NVIDIA','NVIDIA GeForce RTX 3060'],[12,8,'NVIDIA','NVIDIA GeForce RTX 4060'],
  [8,8,'Intel','Intel(R) UHD Graphics 770'],[16,8,'AMD','AMD Radeon RX 6600 XT'],[4,4,'Intel','Intel(R) Iris(R) Xe Graphics'],
];
export const createIdentitySeed=()=>randomBytes(32).toString('hex');
export const isIdentitySeed=value=>typeof value==='string'&&/^[a-f0-9]{64}$/i.test(value);
function version(value){const parts=String(value||'').match(/\d+(?:\.\d+){0,3}/)?.[0].split('.')||['150'];while(parts.length<4)parts.push('0');return parts.join('.');}
const digest=(seed,label)=>createHash('sha256').update(seed+'\0'+label).digest();

export function buildBrowserIdentity({seed,accountId='',chromeVersion=''}={}){
  if(!isIdentitySeed(seed))throw new TypeError('需要有效的32字节浏览器身份种子。');
  const chrome=version(chromeVersion),major=chrome.split('.')[0];
  const [width,height,availHeight,devicePixelRatio]=displays[digest(seed,'screen').readUInt32BE(0)%displays.length];
  const [hardwareConcurrency,deviceMemory,graphicsVendor,graphicsName]=devices[digest(seed,'device').readUInt32BE(0)%devices.length];
  const canvas=digest(seed,'canvas'),audio=digest(seed,'audio');
  const userAgent=`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  const brands=[{brand:'Not=A?Brand',version:'24'},{brand:'Chromium',version:major},{brand:'Google Chrome',version:major}];
  const fullVersionList=[{brand:'Not=A?Brand',version:'24.0.0.0'},{brand:'Chromium',version:chrome},{brand:'Google Chrome',version:chrome}];
  const serialize=values=>values.map(item=>`"${item.brand}";v="${item.version}"`).join(', ');
  return{
    schemaVersion:1,id:digest(seed,'profile-id').toString('hex').slice(0,20),accountId:String(accountId||''),browserFamily:'chrome',userAgent,appVersion:userAgent.slice('Mozilla/'.length),
    acceptLanguage:'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',languages:['zh-CN','zh','en-US','en'],
    navigator:{platform:'Win32',vendor:'Google Inc.',hardwareConcurrency,deviceMemory,maxTouchPoints:0,webdriver:false},
    screen:{width,height,availWidth:width,availHeight,availLeft:0,availTop:0,colorDepth:24,pixelDepth:24,devicePixelRatio},
    timezone:'Asia/Shanghai',timezoneOffset:-480,
    webgl:{vendor:`Google Inc. (${graphicsVendor})`,renderer:`ANGLE (${graphicsVendor}, ${graphicsName} Direct3D11 vs_5_0 ps_5_0, D3D11)`},
    canvas:{xSalt:canvas.readUInt16BE(0),ySalt:canvas.readUInt16BE(2),channel:canvas[4]%3,delta:canvas[5]%2===0?1:-1},
    audio:{indexSalt:audio.readUInt16BE(0),delta:(audio[2]%2===0?1:-1)*(1+audio[3]%5)*1e-7},
    userAgentData:{brands,fullVersionList,mobile:false,platform:'Windows',architecture:'x86',bitness:'64',model:'',platformVersion:'10.0.0',uaFullVersion:chrome,wow64:false},
    headers:{'sec-ch-ua':serialize(brands),'sec-ch-ua-mobile':'?0','sec-ch-ua-platform':'"Windows"','sec-ch-ua-full-version-list':serialize(fullVersionList)},chromeVersion:chrome,
  };
}
