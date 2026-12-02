import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { guardWindowClose, prepareBoardWindow } from '../electron/window-close-guard.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
class WindowFixture extends EventEmitter{
  destroyed=false;calls=0;accepted=0;blocked=0;
  isDestroyed(){return this.destroyed;}
  close(){this.calls++;const event={defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};this.emit('close',event);if(event.defaultPrevented)this.blocked++;else this.accepted++;}
  destroy(){if(this.destroyed)return;this.destroyed=true;this.emit('closed');}
}

test('native close waits for persistence and concurrent attempts request only one final close',async()=>{
  const window=new WindowFixture(),ready=deferred();let prepares=0;
  guardWindowClose(window,{prepare:()=>{prepares++;return ready.promise;}});
  window.close();window.close();window.close();await turn();assert.equal(prepares,1);assert.equal(window.accepted,0);assert.equal(window.blocked,3);
  ready.resolve(true);await turn();assert.equal(window.accepted,1,'Only one close may be accepted while the native closed event is still pending');window.destroy();assert.equal(window.listenerCount('close'),0);
});

test('explicit shutdown preparation shares the pending work without closing the window',async()=>{
  const window=new WindowFixture(),ready=deferred();let prepares=0,blocked=0;
  const guard=guardWindowClose(window,{prepare:()=>{prepares++;return ready.promise;},onBlocked:()=>blocked++});
  const values=[guard.prepare(),guard.prepare(),guard.prepare()];await turn();assert.equal(prepares,1);ready.resolve(false);assert.deepEqual(await Promise.all(values),[false,false,false]);assert.equal(blocked,1);assert.equal(window.calls,0);guard.dispose();
});

test('false and thrown preparation retain the window and a later explicit retry can close',async()=>{
  const window=new WindowFixture();let attempts=0,blocked=0;
  guardWindowClose(window,{prepare:()=>{attempts++;if(attempts===1)return false;if(attempts===2)throw Error('Synthetic persistence failure');return true;},onBlocked:()=>blocked++});
  window.close();await turn();assert.equal(window.accepted,0);window.close();await turn();assert.equal(window.accepted,0);assert.equal(blocked,2);window.close();await turn();assert.equal(window.accepted,1);assert.equal(attempts,3);window.destroy();
});

test('timed out preparation cannot close on late success; only a new user retry can close',async()=>{
  const window=new WindowFixture(),late=deferred(),blockedSignal=deferred();let prepares=0,blocked=0;
  guardWindowClose(window,{timeoutMs:20,prepare:()=>++prepares===1?late.promise:true,onBlocked:()=>{blocked++;blockedSignal.resolve();}});
  window.close();await blockedSignal.promise;assert.equal(blocked,1);assert.equal(window.accepted,0);late.resolve(true);await turn();await turn();assert.equal(window.accepted,0);assert.equal(window.calls,1);window.close();await turn();assert.equal(window.accepted,1);assert.equal(prepares,2);window.destroy();
});

test('external destruction disposes the guard and late success does not reclose',async()=>{
  const window=new WindowFixture(),late=deferred();let blocked=0;
  guardWindowClose(window,{prepare:()=>late.promise,onBlocked:()=>blocked++});window.close();await turn();window.destroy();late.resolve(true);await turn();assert.equal(window.calls,1);assert.equal(window.accepted,0);assert.equal(blocked,0);assert.equal(window.listenerCount('close'),0);assert.equal(window.listenerCount('closed'),0);
});

test('disposing during preparation leaves late completion without side effects',async()=>{
  const window=new WindowFixture(),late=deferred();let blocked=0;
  const guard=guardWindowClose(window,{prepare:()=>late.promise,onBlocked:()=>blocked++});window.close();await turn();guard.dispose();late.resolve(false);await turn();assert.equal(blocked,0);assert.equal(window.calls,1);assert.equal(window.listenerCount('close'),0);assert.equal(await guard.prepare(),true);
});

test('prepareBoardWindow calls only the owned renderer hook and requires boolean true',async()=>{
  const sources=[];let result=true;
  const window={isDestroyed:()=>false,webContents:{executeJavaScript:async source=>{sources.push(source);return result;}}};assert.equal(await prepareBoardWindow(window),true);result='true';assert.equal(await prepareBoardWindow(window),false);assert.ok(sources.every(source=>source.includes('window.owbBoardPrepareClose()')));window.isDestroyed=()=>true;assert.equal(await prepareBoardWindow(window),true);assert.equal(sources.length,2);
});

test('invalid persistence callback or timeout is rejected before installing listeners',()=>{
  const window=new WindowFixture();assert.throws(()=>guardWindowClose(window),/无效/);assert.throws(()=>guardWindowClose(window,{prepare:()=>true,timeoutMs:1}),/无效/);assert.equal(window.listenerCount('close'),0);
});
