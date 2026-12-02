import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {buildBrowserIdentity,createIdentitySeed,isIdentitySeed} from '../server/browser-identity.mjs';

test('browser identity: independent accounts receive stable seed-derived profiles and coherent Chromium headers',()=>{
  const seed='0'.repeat(64),profile=buildBrowserIdentity({seed,accountId:'synthetic-a',chromeVersion:'150.2.3.4'});
  assert.deepEqual(profile,buildBrowserIdentity({seed,accountId:'synthetic-a',chromeVersion:'150.2.3.4'}));
  assert.equal(profile.schemaVersion,1);assert.equal(profile.accountId,'synthetic-a');assert.equal(profile.chromeVersion,'150.2.3.4');assert.equal(profile.userAgent.includes('Electron'),false);assert.equal(profile.userAgentData.uaFullVersion,'150.2.3.4');assert.match(profile.headers['sec-ch-ua'],/Chromium.*150/);
  assert.notEqual(profile.id,buildBrowserIdentity({seed:'1'.repeat(64)}).id);
  const next=buildBrowserIdentity({seed,chromeVersion:'151.0.0.5'});assert.deepEqual(next.screen,profile.screen);assert.deepEqual(next.canvas,profile.canvas);assert.notEqual(next.userAgent,profile.userAgent);
  assert.ok(isIdentitySeed(createIdentitySeed()));for(const bad of ['',null,'0'.repeat(63),'g'.repeat(64)])assert.throws(()=>buildBrowserIdentity({seed:bad}));
});

const reference=path.resolve(import.meta.dirname,'../../逆向_豆包管理器/app_asar/src/browser-fingerprint.js');
test('browser identity: optional pure original oracle agrees for synthetic seeds and runtime versions',{skip:!existsSync(reference)?'Original pure data module is not distributed with the open source app.':false},()=>{
  // Only this pure crypto/data module is loaded; no main process, license, browser or bytecode.
  const original=createRequire(import.meta.url)(reference);
  for(const seed of ['0'.repeat(64),'1'.repeat(64),'abcdef0123456789'.repeat(4),'AB'.repeat(32)])for(const chromeVersion of ['','150.2.3.4','151.0']){
    const input={seed,accountId:'synthetic-oracle',chromeVersion};assert.deepEqual(buildBrowserIdentity(input),original.buildAccountFingerprint(input));
  }
});
