import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyAccountLogin} from '../electron/login-verification.mjs';

function fixture(platform='dola'){
  let listener=null;const observations=[];const dom={allowed:true,origin:platform==='dola'?'https://www.dola.com':'https://www.doubao.com',ready:true,hasInput:true,loginVisible:false,regionBlocked:false,paymentBlocked:false,captcha:false,identity:'unknown'};let cookies=[{name:'sessionid',value:'synthetic-login-fixture',expirationDate:Date.now()/1000+3600}];
  const session={cookies:{get:async filter=>{observations.push(['cookie-scope',filter.url]);return cookies;}},webRequest:{onCompleted:(filter,callback)=>{observations.push(filter===null?'unbind':'bind');listener=callback??null;}}};
  const view={id:42,session,isDestroyed:()=>false,executeJavaScript:async()=>({...dom})};const account={id:'synthetic-verification',platform};
  const emit=(patch={})=>listener?.({webContentsId:42,url:'https://www.dola.com/alice/profile/self',statusCode:200,responseHeaders:{'X-TT-AGW-LOGIN':['1']},...patch});
  const verify=(options={})=>verifyAccountLogin({account,view,accountSession:session,timeoutMs:500,...options});
  return{dom,session,view,account,observations,emit,verify,setCookies:value=>{cookies=value;},get listener(){return listener;}};
}

test('Login observer mock boundary: Dola requires scoped 200/login=1 plus valid cookie, visible input and stable page',async()=>{
  const f=fixture();const result=await f.verify({load:async()=>f.emit()});assert.deepEqual(result,{verified:true,status:'verified',reason:'first-party-positive-evidence'});assert.equal(f.listener,null);assert.equal(f.observations.filter(v=>v==='bind').length,1);assert.equal(f.observations.at(-1),'unbind');assert.ok(!JSON.stringify(result).includes('synthetic-login-fixture'));
});

test('Login observer mock boundary: foreign origin/path/webContents, non-200 or missing login header never become positive evidence',async()=>{
  const cases=[{url:'https://dola.com.evil.test/alice/profile/self'},{url:'http://www.dola.com/alice/profile/self'},{url:'https://www.dola.com/unknown/path'},{webContentsId:99},{statusCode:201},{responseHeaders:{}},{responseHeaders:{'x-tt-agw-login':['1','1']}}];
  for(const patch of cases){const f=fixture();const result=await f.verify({timeoutMs:80,load:async()=>f.emit(patch)});assert.equal(result.verified,false);assert.equal(f.listener,null);}
});

test('Login observer mock boundary: explicit logged-out header and visible challenge/region/payment/login block success',async()=>{
  const negative=fixture();assert.equal((await negative.verify({load:async()=>negative.emit({statusCode:403,responseHeaders:{'x-tt-agw-login':['0']}})})).status,'logged-out');
  for(const [property,reason]of[['captcha','captcha-required'],['regionBlocked','region-restricted'],['paymentBlocked','payment-required'],['loginVisible','login-visible-or-guest']]){const f=fixture();f.dom[property]=true;const result=await f.verify({load:async()=>f.emit()});assert.equal(result.verified,false);assert.equal(result.reason,reason);}
});

test('Login observer mock boundary: no cookie, expired cookie or missing input fail despite positive response header',async()=>{
  for(const kind of ['cookie','expired','input']){const f=fixture();if(kind==='cookie')f.setCookies([]);if(kind==='expired')f.setCookies([{name:'sessionid',value:'synthetic-expired',expirationDate:1}]);if(kind==='input')f.dom.hasInput=false;assert.equal((await f.verify({timeoutMs:90,load:async()=>f.emit()})).verified,false);}
});

test('Login observer mock boundary: Doubao uses independently observed router identity, rejects guest and never returns identity values',async()=>{
  const f=fixture('doubao');f.dom.identity='confirmed';const result=await f.verify();assert.equal(result.verified,true);assert.equal(f.observations.includes('bind'),false);assert.deepEqual(Object.keys(result).sort(),['reason','status','verified']);
  const guest=fixture('doubao');guest.dom.identity='logged-out';assert.equal((await guest.verify()).verified,false);const unknown=fixture('doubao');assert.equal((await unknown.verify({timeoutMs:70})).verified,false);
});

test('Login observer mock boundary: cancellation/load failure detach observer; session mismatch and nonlocal test override are rejected',async()=>{
  const f=fixture(),controller=new AbortController();controller.abort();assert.equal((await f.verify({signal:controller.signal})).status,'cancelled');assert.equal(f.listener,null);
  assert.equal((await f.verify({load:async()=>{throw new Error('synthetic payload should not leave observer');}})).verified,false);assert.equal(f.listener,null);
  await assert.rejects(f.verify({accountSession:{}}),/不属于/);await assert.rejects(f.verify({testOrigins:['https://example.com']}),/本机/);
  assert.equal((await verifyAccountLogin({account:{platform:'custom'}})).status,'unsupported');
});
