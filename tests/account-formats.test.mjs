import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseAccountFile,encodeOriginalBackup,normalizeCookies} from '../server/account-formats.mjs';

const now=1900000000;
const account={id:'synthetic-one',platform:'doubao',name:'合成账号',group:'测试组',notes:'所有值均为虚构',url:'https://www.doubao.com/chat/'};
const cookie={name:'sessionid',value:'synthetic_cookie_value_only',domain:'.doubao.com',path:'/',secure:true,httpOnly:true,hostOnly:false,session:true};
const backup=(version=3)=>({format:'doubao-manager-backup',version,accounts:[{...account}],sessions:{[account.id]:{cookies:[{...cookie}],localStorage:[{origin:'https://www.doubao.com',items:[{key:'synthetic-key',value:'synthetic-storage'}]}]}},...(version===3?{fingerprints:{[account.id]:{schemaVersion:1,seed:'ab'.repeat(32),accountId:account.id,navigator:{platform:'Win32'},screen:{width:1920,height:1080}}}}:{})});

test('Original v2/v3 backup normalization preserves IDs, groups, sessions, storage and fingerprint records',()=>{
  for(const version of [2,3]){const raw=backup(version);const normalized=parseAccountFile('\uFEFF'+JSON.stringify(raw),{now});assert.equal(normalized.version,version);assert.equal(normalized.accounts[0].sourceId,account.id);assert.equal(normalized.accounts[0].group,'测试组');assert.deepEqual(normalized.sessions[account.id].localStorage,raw.sessions[account.id].localStorage);assert.deepEqual(normalized.fingerprints,raw.fingerprints??{});assert.deepEqual(raw,backup(version),'纯parser不修改输入');}
  const normalized=parseAccountFile(backup(),{now});const encoded=encodeOriginalBackup(normalized,{now});assert.equal(encoded.format,'doubao-manager-backup');assert.equal(encoded.version,3);assert.equal(encoded.accounts[0].id,account.id);assert.equal(encoded.accounts[0].sourceId,undefined);assert.deepEqual(parseAccountFile(encoded,{now}),normalized);assert.equal(typeof encodeOriginalBackup(normalized,{now,asString:true}),'string');
});

test('Fangyue schema1 and cookie JSON normalize Electron metadata without claiming a login',()=>{
  const fang={format:'fangyue-cookie-export',schemaVersion:1,instanceKind:'doubao',instanceName:'虚构实例',cookies:[{name:'sessionid',value:'synthetic_value',domain:'.doubao.com',path:'/',isSecure:true,isHttpOnly:true,isSession:false,expiresUtc:'2033-05-18T03:33:20.000Z',sameSite:'None'}]};
  const parsed=parseAccountFile(fang,{now});const actual=parsed.sessions['fangyue-cookie-export'].cookies[0];assert.equal(actual.secure,true);assert.equal(actual.httpOnly,true);assert.equal(actual.session,false);assert.equal(actual.expirationDate,2000000000);assert.equal(actual.sameSite,'no_restriction');assert.equal(parsed.accounts[0].name,'虚构实例');assert.equal(parsed.authenticated,undefined);
  const dola={format:'fangyue-cookie-export',schemaVersion:1,instanceKind:'dola',cookies:[{name:'sessionid',value:'synthetic-dola',domain:'.dola.com',isSession:true,isSecure:false,isHttpOnly:false},{name:'msToken',value:'synthetic-ms',domain:'.dola.com',isSession:true,isSecure:false,isHttpOnly:false}]};const repaired=parseAccountFile(dola,{now});const items=repaired.sessions['fangyue-cookie-export'].cookies;assert.equal(items[0].httpOnly,true);assert.equal(items[0].secure,false);assert.equal(items[1].domain,'www.dola.com');assert.equal(items[1].hostOnly,true);
  assert.equal(parseAccountFile([{...cookie}],{platform:'doubao',now}).format,'cookie-json');assert.throws(()=>parseAccountFile(fang,{platform:'dola',now}),/平台/);assert.throws(()=>parseAccountFile({...fang,schemaVersion:2},{now}),/schemaVersion/);
});

test('TXT handles BOM, blank lines, CR/LF, cookie prefixes, equals and whole-file rejection',()=>{
  const text='\uFEFFCookie: sessionid=synthetic-one; synthetic=a=b==\r\n\r\nsessionid_ss=synthetic-two\n';const parsed=parseAccountFile(text,{platform:'doubao',now});assert.equal(parsed.format,'txt');assert.deepEqual(parsed.accounts.map(a=>a.sourceId),['doubao-txt-line-1','doubao-txt-line-3']);assert.equal(parsed.sessions['doubao-txt-line-1'].cookies[1].value,'a=b==');assert.equal(parsed.sessions['doubao-txt-line-1'].cookies[0].httpOnly,true);
  assert.equal(parseAccountFile('sessionid=synthetic-one\rsessionid=synthetic-two',{platform:'doubao',now}).accounts.length,2);
  for(const invalid of ['sessionid=synthetic\nsessionid=second;broken','sessionid=synthetic;sessionid=duplicate','synthetic=missing-session','sessionid=has space'])assert.throws(()=>parseAccountFile(invalid,{platform:'doubao',now}),/TXT第/);
});

test('CSV honors quoted commas, embedded newline and escaped quotes with explicit header semantics',()=>{
  const csv='\uFEFFid,platform,name,group,notes,cookie\r\nsynthetic-csv,doubao,"姓名,示例",合成组,"第一行\n第二行 ""引号""",sessionid=synthetic-csv-value\r\n';const parsed=parseAccountFile(csv,{now});assert.equal(parsed.accounts[0].name,'姓名,示例');assert.equal(parsed.accounts[0].notes,'第一行\n第二行 "引号"');assert.equal(parsed.accounts[0].sourceId,'synthetic-csv');assert.equal(parsed.sessions['synthetic-csv'].cookies[0].value,'synthetic-csv-value');
  assert.equal(parseAccountFile('名称,平台,分组\n虚构,doubao,组一',{now}).accounts[0].group,'组一');
  for(const bad of ['name,platform\n"未闭合,doubao','name,platform\n"闭合"extra,doubao','name,platform\n多,列,值','name,name\n重复,列'])assert.throws(()=>parseAccountFile(bad,{format:'csv',now}),/CSV/);
});

test('Strict cookies reject domain, sameSite, session, expiry, duplicate and prefix conflicts',()=>{
  const reject=patch=>assert.throws(()=>normalizeCookies([{...cookie,...patch}],account,{now}));
  for(const patch of [{domain:'.evildoubao.com'},{domain:'.doubao.com.evil.test'},{domain:'..doubao.com'},{domain:'-bad.doubao.com'},{sameSite:'invalid'},{sameSite:'none',secure:false},{isSecure:false},{session:true,expirationDate:2000000000},{session:false},{expirationDate:now-1,session:false},{expirationDate:2000000000001,session:false},{value:'has\nnewline'},{value:null},{value:undefined},{path:'/bad path'},{name:'__Secure-fixture',secure:false},{name:'__Host-fixture',hostOnly:false}])reject(patch);
  assert.throws(()=>normalizeCookies([cookie,{...cookie,domain:'doubao.com',hostOnly:true}],account,{now}),/重复/);
  assert.equal(normalizeCookies([cookie,{...cookie,path:'/other'}],account,{now}).length,2);
  const localhost={platform:'custom',url:'http://localhost:3000'};assert.equal(normalizeCookies([{...cookie,domain:'localhost',hostOnly:true,secure:false}],localhost,{now})[0].domain,'localhost');
  assert.throws(()=>normalizeCookies([{...cookie,domain:'localhost',hostOnly:true}],account,{now}),/域/);
});

test('Account arrays/objects preserve semantic fields; reject foreign references, duplicates, unsupported versions and limits',()=>{
  assert.equal(parseAccountFile([{...account,status:'synthetic-status',customField:{label:'保留'}}],{now}).accounts[0].customField.label,'保留');assert.equal(parseAccountFile({accounts:[account]},{now}).accounts[0].sourceId,account.id);assert.equal(parseAccountFile(account,{now}).accounts.length,1);
  assert.throws(()=>parseAccountFile([{...account},{...account}],{now}),/重复/);assert.throws(()=>parseAccountFile({...backup(),sessions:{missing:{cookies:[]}}},{now}),/不存在/);assert.throws(()=>parseAccountFile({...backup(),version:4},{now}),/version/);assert.throws(()=>parseAccountFile({...backup(),fingerprints:{missing:{schemaVersion:1}}},{now}),/不存在/);assert.throws(()=>parseAccountFile({...backup(),fingerprints:{[account.id]:{schemaVersion:2}}},{now}),/schemaVersion/);
  assert.throws(()=>parseAccountFile(Buffer.from([0xff,0xfe]),{now}),/UTF-8/);assert.throws(()=>parseAccountFile('x'.repeat(16*1024*1024+1),{now}),/16 MB/);assert.throws(()=>parseAccountFile(Array.from({length:2001},(_,i)=>({...account,id:`a${i}`})),{now}),/2000/);assert.throws(()=>parseAccountFile('{"accounts":[],"__proto__":{}}',{now}));
});

test('Original storage dictionary keeps literal prototype-named keys as data while structural keys remain rejected',()=>{
  const value=backup();const items=Object.fromEntries([['__proto__','synthetic-prototype-value'],['constructor','synthetic-constructor-value'],['prototype','synthetic-own-value']]);
  value.sessions[account.id].localStorage=[{origin:'https://www.doubao.com',items}];
  for(const input of [value,JSON.stringify(value)]){
    const parsed=parseAccountFile(input,{now});const result=parsed.sessions[account.id].localStorage[0].items;
    assert.equal(Object.hasOwn(result,'__proto__'),true);assert.deepEqual(Object.entries(result),Object.entries(items));assert.equal(Object.getPrototypeOf(result),Object.prototype);
  }
  const bad=backup();Object.defineProperty(bad.accounts[0],'__proto__',{value:{polluted:true},enumerable:true});assert.throws(()=>parseAccountFile(bad,{now}),/不允许/);assert.equal({}.polluted,undefined);
});

const originalRoot=process.env.OWB_ORIGINAL_APP_ROOT??path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../逆向_豆包管理器/app_asar');
const originalParser=path.join(originalRoot,'src','account-import.js');
test('Independent contract: selected synthetic fixtures also pass the original pure account-import parser',{skip:existsSync(originalParser)?false:'Original proprietary parser is unavailable; the independent literal fixture tests still run.'},()=>{
  // Explicitly scoped to this dependency-free parser; no original main, bytenode, licensing or platform code is loaded.
  const original=createRequire(import.meta.url)(originalParser);
  const normalized=parseAccountFile(backup(),{now});const encoded=encodeOriginalBackup(normalized,{now});const observed=original.parseJsonAccountImport(encoded);assert.equal(observed.backupVersion,3);assert.equal(observed.sourceAccounts[0].id,account.id);assert.deepEqual(observed.sessionData,encoded.sessions);assert.deepEqual(observed.sourceFingerprints,encoded.fingerprints);
  const txt='sessionid=synthetic-contract; fixture=a=b';const reference=original.parseTextCookieImport(txt,{platform:'doubao'});const candidate=parseAccountFile(txt,{platform:'doubao',now});const actual=candidate.sessions[candidate.accounts[0].sourceId].cookies.map(({session,...c})=>c);assert.deepEqual(actual,reference.sessionData[reference.sourceAccounts[0].id].cookies);
  const cookieInput=[{...cookie}];const originalCookie=original.parseCookieJsonImport(cookieInput,{platform:'doubao'});assert.ok(originalCookie);assert.deepEqual(candidate.accounts.map(a=>a.platform),reference.sourceAccounts.map(a=>a.platform));
  const fang={format:'fangyue-cookie-export',schemaVersion:1,instanceKind:'dola',instanceName:'合成契约',cookies:[{name:'sessionid',value:'synthetic-reference',domain:'.dola.com',path:'/',isSession:true,isSecure:false,isHttpOnly:false},{name:'msToken',value:'synthetic-token',domain:'.dola.com',path:'/',isSession:true,isSecure:false,isHttpOnly:false}]};const fangReference=original.parseCookieJsonImport(fang,{platform:'dola'});const fangCandidate=parseAccountFile(fang,{now});assert.deepEqual(fangCandidate.sessions['fangyue-cookie-export'].cookies.map(({session,...c})=>c),fangReference.sessionData['cookie-json'].cookies);
  for(const bad of ['sessionid=synthetic;sessionid=duplicate','fixture=missing-session']){assert.throws(()=>original.parseTextCookieImport(bad,{platform:'doubao'}));assert.throws(()=>parseAccountFile(bad,{platform:'doubao',now}));}
});
