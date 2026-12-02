import test from 'node:test';
import assert from 'node:assert/strict';
import {orderTaskAccounts,taskAccountCooldown,failureTaskCooldown,dailyAccountMarker,nextAccountMidnight} from '../electron/account-task-policy.mjs';

test('Account order literal protocol: explicit only, missing explicit empty, manager preference, then rotation',()=>{
 const accounts=[{id:'a'},{id:'b'},{id:'c'}],ids=result=>result.accounts.map(account=>account.id);
 assert.deepEqual(ids(orderTaskAccounts({accounts,requestedAccountId:'b',activeAccountId:'c',rotationIndex:2})),['b']);
 assert.deepEqual(orderTaskAccounts({accounts,requestedAccountId:'missing'}),{accounts:[],preferredAccountId:'missing',selectionSource:'explicit-missing',missingRequestedAccount:true});
 const manager=orderTaskAccounts({accounts,activeAccountId:'b',rotationIndex:2});assert.deepEqual(ids(manager),['b','a','c']);assert.equal(manager.selectionSource,'manager-active');
 assert.deepEqual(ids(orderTaskAccounts({accounts,rotationIndex:-1})),['b','c','a']);assert.deepEqual(ids(orderTaskAccounts({accounts,rotationIndex:'5'})),['c','a','b']);assert.deepEqual(ids(orderTaskAccounts({accounts})),['a','b','c']);assert.deepEqual(accounts.map(account=>account.id),['a','b','c']);
});

test('Cooldown literal protocol: system-local midnight, only typed daily labels and separate canvas deadline',()=>{
 const instant=new Date(2026,11,2,23,59,30).getTime(),midnight=new Date(2026,11,3,0,0,0).getTime(),request={platform:'doubao',generationMode:'canvas'};
 assert.equal(nextAccountMidnight(instant),midnight);
 for(const[reason,label]of [['QUOTA_EXHAUSTED','额度用尽'],['NON_GENERATION_RESPONSE','无用账号 可删除']]){const record=failureTaskCooldown('a',request,{failureCode:reason},instant);assert.equal(record.until,midnight);assert.deepEqual(dailyAccountMarker('a',record),{accountId:'a',until:midnight,reason,label});}
 assert.equal(failureTaskCooldown('a',request,{message:'quota exhausted QUOTA_EXHAUSTED'},instant),null);
 assert.equal(failureTaskCooldown('a',request,{code:'PAGE_ERROR'},instant),null);assert.equal(failureTaskCooldown('a',request,{code:'PAGE_ERROR',safeToRotate:true},instant).until,instant+300000);assert.equal(failureTaskCooldown('a',request,{code:'AUTH_REQUIRED'},instant).until,instant+900000);
 assert.equal(failureTaskCooldown('a',request,{code:'CANVAS_QUOTA_EXHAUSTED'},instant),null);assert.equal(failureTaskCooldown('a',request,{code:'CANVAS_QUOTA_EXHAUSTED',cooldownUntil:instant+4000},instant).scope,'doubao-canvas');
});

test('Cooldown task scope: PAGE_ERROR is ignored only for Doubao canvas; explicit canvas quota does not disable chat or depend on model',()=>{
 const now=100000,account={id:'a'},regular={accountId:'a',scope:'account',until:now+1000,reason:'PAGE_ERROR'},canvas={accountId:'a',scope:'doubao-canvas',until:now+2000,reason:'CANVAS_QUOTA_EXHAUSTED'};
 assert.equal(taskAccountCooldown(account,{platform:'doubao',generationMode:'chat'},[regular,canvas],now),regular);
 assert.equal(taskAccountCooldown(account,{platform:'doubao',generationMode:'canvas',model:'seedance2.5'},[regular,canvas],now),canvas);assert.equal(taskAccountCooldown(account,{platform:'doubao',generationMode:'canvas',model:'seedance2.0mini'},[regular,canvas],now),canvas);
 assert.equal(taskAccountCooldown(account,{platform:'doubao',generationMode:'canvas'},[regular],now),null);
 const auth={...regular,reason:'AUTH_REQUIRED'};assert.equal(taskAccountCooldown(account,{platform:'doubao',generationMode:'canvas'},[auth,canvas],now),auth);
 const metadata={...account,cooldownMarker:{accountId:'a',until:now+3000,reason:'QUOTA_EXHAUSTED',label:'额度用尽'}};assert.equal(taskAccountCooldown(metadata,{platform:'doubao',generationMode:'canvas'},[canvas],now).reason,'QUOTA_EXHAUSTED');assert.equal(taskAccountCooldown(metadata,{},[],now+4000),null);
 assert.equal(taskAccountCooldown(metadata,{platform:'doubao',generationMode:'canvas'},[{...regular,until:now+10000}],now).reason,'QUOTA_EXHAUSTED');
});
