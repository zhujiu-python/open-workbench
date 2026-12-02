import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { withOwnedInputFocus } from '../electron/input-focus.mjs';

function fixture() {
  const client = new EventEmitter(), commands = [];
  let attached = false, destroyed = false, detaches = 0;
  Object.assign(client, {
    isAttached: () => attached,
    attach: () => { if (attached) throw Error('already attached'); attached = true; },
    detach: () => { attached = false; detaches++; client.emit('detach', {}, 'manual'); },
    sendCommand: async (method, data) => { commands.push([method, data]); return {}; },
  });
  return { wc: { debugger: client, isDestroyed: () => destroyed }, client, commands,
    get detaches() { return detaches; },
    replace() { attached = false; client.emit('detach', {}, 'replaced'); attached = true; },
    destroy() { destroyed = true; attached = false; client.emit('detach', {}, 'target_closed'); },
  };
}
const context = target => ({ webContents: target.wc, deadline: Date.now() + 1000 });

test('owned input lease resets focus on success and preserves the caller input methods', async () => {
  const target = fixture(), nativeInput = () => {};
  target.wc.sendInputEvent = nativeInput;
  assert.equal(await withOwnedInputFocus(context(target), async received => {
    assert.equal(received.webContents.sendInputEvent, nativeInput);
    assert.equal(received.webContents.debugger.isAttached(), true);
    assert.equal(received.signal.aborted, false);
    return 'done';
  }), 'done');
  assert.deepEqual(target.commands, [['Emulation.setFocusEmulationEnabled', { enabled: true }], ['Emulation.setFocusEmulationEnabled', { enabled: false }]]);
  assert.equal(target.detaches, 1); assert.equal(target.client.isAttached(), false); assert.equal(target.client.listenerCount('detach'), 0);
});

test('existing debugger is refused without sending any command or detaching it', async () => {
  const target = fixture(); target.client.attach();
  await assert.rejects(withOwnedInputFocus(context(target), () => assert.fail('must not execute')), { code: 'VIDEO_INPUT_BUSY' });
  assert.equal(target.detaches, 0); assert.equal(target.client.isAttached(), true); assert.deepEqual(target.commands, []);
});

test('driver error still resets only the owned connection', async () => {
  const target = fixture(), cause = Error('synthetic driver failure');
  await assert.rejects(withOwnedInputFocus(context(target), () => { throw cause; }), error => error === cause);
  assert.equal(target.detaches, 1); assert.equal(target.commands.at(-1)[1].enabled, false);
  assert.equal(await withOwnedInputFocus(context(target), () => 2), 2);
});

test('external replacement is never reset or detached by old lease cleanup', async () => {
  const target = fixture();
  await assert.rejects(withOwnedInputFocus(context(target), () => {
    target.replace();
    return new Promise(resolve => setTimeout(resolve, 10));
  }), { code: 'VIDEO_INPUT_DETACHED' });
  assert.equal(target.detaches, 0); assert.equal(target.client.isAttached(), true); assert.equal(target.commands.length, 1);
});

test('a connection attached during reset is not detached by old lease cleanup', async () => {
  const target = fixture(), send = target.client.sendCommand;
  target.client.sendCommand = async (method, data) => { const result = await send(method, data); if (!data.enabled) target.replace(); return result; };
  assert.equal(await withOwnedInputFocus(context(target), () => 7), 7);
  assert.equal(target.detaches, 0); assert.equal(target.client.isAttached(), true); assert.equal(target.commands.length, 2);
});

test('abort detaches owned input and reserves a still-pending driver against overlap', async () => {
  const target = fixture(), abort = new AbortController(); let finish;
  const pending = withOwnedInputFocus({ ...context(target), signal: abort.signal }, () => new Promise(resolve => { finish = resolve; }));
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  abort.abort();
  await assert.rejects(pending, { code: 'VIDEO_INPUT_ABORTED' });
  assert.equal(target.detaches, 1);
  await assert.rejects(withOwnedInputFocus(context(target), () => 1), { code: 'VIDEO_INPUT_BUSY' });
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(await withOwnedInputFocus(context(target), () => 2), 2);
});

test('setup timeout discards its own focus and does not enter the driver', async () => {
  const target = fixture();
  target.client.sendCommand = async (method, data) => { target.commands.push([method, data]); if (data.enabled) return new Promise(() => {}); return {}; };
  await assert.rejects(withOwnedInputFocus({ ...context(target), deadline: Date.now() + 25 }, () => assert.fail('must not execute')), { code: 'VIDEO_INPUT_TIMEOUT' });
  assert.equal(target.detaches, 1); assert.equal(target.commands.at(-1)[1].enabled, false);
});

test('pre-abort and expired deadline never attach, target destruction does not detach another connection', async () => {
  const target = fixture(), abort = new AbortController(); abort.abort();
  await assert.rejects(withOwnedInputFocus({ ...context(target), signal: abort.signal }, () => 1), { code: 'VIDEO_INPUT_ABORTED' });
  await assert.rejects(withOwnedInputFocus({ ...context(target), deadline: Date.now() - 1 }, () => 1), { code: 'VIDEO_INPUT_ABORTED' });
  await assert.rejects(withOwnedInputFocus({ ...context(target), deadline: 'invalid-date' }, () => 1), { code: 'VIDEO_INPUT_ABORTED' });
  assert.deepEqual(target.commands, []);
  await assert.rejects(withOwnedInputFocus(context(target), () => { target.destroy(); return new Promise(resolve => setTimeout(resolve, 10)); }), { code: 'VIDEO_INPUT_DETACHED' });
  assert.equal(target.detaches, 0);
});
