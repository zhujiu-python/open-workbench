import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createAccountCleanup } from '../electron/account-data-cleanup.mjs';
import { dolaProfileSegment } from '../electron/account-paths.mjs';

const equalPath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
async function exists(file) { try { await fs.lstat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function windowsExclusiveLock(t, file) {
  // CreateFileW dwShareMode=0 is the real Windows equivalent of FileShare.None.
  // This helper only opens the supplied synthetic TEMP file; it has no UI.
  const physical = await fs.realpath(file), temporary = await fs.realpath(os.tmpdir()), relative = path.relative(temporary, physical);
  assert.match(relative.split(path.sep)[0], /^owb-cleanup-owned-/); assert.equal(path.isAbsolute(relative), false); assert.equal(relative.startsWith('..'), false);
  const script = `import ctypes,sys\nfrom ctypes import wintypes\nk=ctypes.WinDLL('kernel32',use_last_error=True)\nk.CreateFileW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]\nk.CreateFileW.restype=wintypes.HANDLE\nk.CloseHandle.argtypes=[wintypes.HANDLE]\nh=k.CreateFileW(sys.argv[1],0xC0000000,0,None,3,0x80,None)\nif h==ctypes.c_void_p(-1).value: raise ctypes.WinError(ctypes.get_last_error())\ntry:\n print('LOCKED',flush=True)\n sys.stdin.readline()\nfinally:\n k.CloseHandle(h)\n`;
  const child = spawn('python', ['-u', '-c', script, file], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'); exited.catch(() => {}); let stdout = '', stderr = '', released = false;
  child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
  const release = async () => {
    if (released) return; released = true;
    child.stdin.end('release\n'); let timer;
    const [code] = await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => { child.kill(); reject(Error('Synthetic lock did not close')); }, 5000); })]).finally(() => clearTimeout(timer));
    assert.equal(code, 0, 'Synthetic lock process: ' + stderr);
  };
  t.after(release);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(Error('Synthetic lock helper not ready: ' + stderr)); }, 10000);
      const ready = () => { if (stdout.includes('LOCKED')) { cleanup(); resolve(); } };
      const failed = cause => { cleanup(); reject(cause); };
      const earlyExit = code => { cleanup(); reject(Error('Synthetic lock exited before readiness: ' + code + ' ' + stderr)); };
      const cleanup = () => { clearTimeout(timer); child.stdout.removeListener('data', ready); child.removeListener('error', failed); child.removeListener('exit', earlyExit); };
      child.stdout.on('data', ready); child.once('error', failed); child.once('exit', earlyExit); ready();
    });
  } catch (cause) { await release().catch(() => {}); throw cause; }
  return { release };
}
async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'owb-cleanup-owned-'));
  const dataDir = path.join(parent, 'candidate-data'); const outside = path.join(parent, 'synthetic-outside');
  await fs.mkdir(dataDir); await fs.mkdir(outside); const cleanup = createAccountCleanup({ dataDir });
  t.after(async () => { await cleanup.close(); const resolved = path.resolve(parent); assert.ok(path.basename(resolved).startsWith('owb-cleanup-owned-')); assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(resolved, { recursive: true, force: true }); });
  async function account(id, { external = false } = {}) { const partition = path.join(dataDir, 'Partitions', 'owb-account-' + id), preload = path.join(dataDir, 'identity-preloads', id + '.cjs'), externalProfile = path.join(dataDir, 'external-oauth', dolaProfileSegment(id)); await fs.mkdir(path.join(partition, 'Cache', 'nested'), { recursive: true }); await fs.writeFile(path.join(partition, 'Cache', 'nested', 'fixture.bin'), 'synthetic only'); await fs.mkdir(path.dirname(preload), { recursive: true }); await fs.writeFile(preload, '// synthetic preload'); if (external) { await fs.mkdir(path.join(externalProfile, 'Default', 'Cache'), { recursive: true }); await fs.writeFile(path.join(externalProfile, 'Default', 'Cache', 'fixture.bin'), 'synthetic external profile'); } return { partition, preload, externalProfile }; }
  return { parent, dataDir, outside, cleanup, account };
}

test('account cleanup: exact owned partition, preload and hashed external profile are removed without touching siblings', async t => {
  const f = await fixture(t); const a = await f.account('account-a', { external: true }); const b = await f.account('account-b', { external: true }); const sentinel = path.join(f.outside, 'keep.txt'); await fs.writeFile(sentinel, 'outside sentinel'); const unknownProfile = path.join(f.dataDir, 'external-oauth', 'unknown-profile'); await fs.mkdir(unknownProfile); await fs.writeFile(path.join(unknownProfile, 'keep.txt'), 'unknown profile retained');
  const physicalRoot = await fs.realpath(f.dataDir), owned = await Promise.all([a.partition, a.preload, a.externalProfile].map(value => fs.realpath(value)));
  const original = fs.rm; const calls = []; fs.rm = async (target, options) => { calls.push({ target, options }); assert.ok(target.startsWith(physicalRoot + path.sep)); assert.ok(owned.some(value => equalPath(target, value))); assert.equal(await fs.realpath(path.dirname(target)), path.dirname(target)); return original(target, options); }; t.after(() => { fs.rm = original; });
  const result = await f.cleanup.remove('account-a', a.partition); fs.rm = original;
  assert.deepEqual(result, { removed: true, restartRequired: false, pendingCleanup: false }); assert.equal(calls.length, 3); assert.equal(calls[0].options.maxRetries, 2); assert.equal(calls[2].options.maxRetries, 2); for (const value of [a.partition, a.preload, a.externalProfile]) assert.equal(await exists(value), false); for (const value of [b.partition, b.preload, b.externalProfile]) assert.equal(await exists(value), true); assert.equal(await fs.readFile(path.join(unknownProfile, 'keep.txt'), 'utf8'), 'unknown profile retained'); assert.equal(await fs.readFile(sentinel, 'utf8'), 'outside sentinel'); assert.deepEqual(await f.cleanup.pending(), []);
});

test('account cleanup: native preflight checks all owned targets without deleting or queuing any data',async t=>{
 const f=await fixture(t),a=await f.account('preflight-only',{external:true});const original=fs.rm;let calls=0;
 fs.rm=async(...args)=>{calls++;return original(...args);};try{assert.deepEqual(await f.cleanup.preflight('preflight-only',a.partition),{ok:true});}finally{fs.rm=original;}
 assert.equal(calls,0);for(const value of [a.partition,a.preload,a.externalProfile])assert.equal(await exists(value),true);assert.deepEqual(await f.cleanup.pending(),[]);
 await fs.writeFile(path.join(a.externalProfile,'Default','Cache','later.txt'),'still present');assert.equal(await fs.readFile(path.join(a.externalProfile,'Default','Cache','later.txt'),'utf8'),'still present');
});

test('account cleanup: mismatched storage paths and unsafe identifiers never reach rm', async t => {
  const f = await fixture(t); const a = await f.account('a'); const b = await f.account('b'); let count = 0; const original = fs.rm; fs.rm = async (...args) => { count++; return original(...args); }; t.after(() => { fs.rm = original; });
  for (const target of [f.outside, b.partition, path.dirname(a.partition), path.join(a.partition, 'Cache'), '../relative']) await assert.rejects(f.cleanup.remove('a', target), error => error.code === 'INVALID_STORAGE_PATH');
  for (const id of ['', '../a', 'a/b', 'a\\b', 'CON', 'NUL', 'x'.repeat(101)]) await assert.rejects(f.cleanup.remove(id), error => error.code === 'INVALID_ACCOUNT_ID');
  fs.rm = original; assert.equal(count, 0); assert.equal(await exists(a.partition), true); assert.equal(await exists(b.partition), true);
});

test('account cleanup: old accounts without any external profile directory remain compatible', async t => {
  const f = await fixture(t), a = await f.account('legacy');
  assert.equal(await exists(path.join(f.dataDir, 'external-oauth')), false);
  assert.deepEqual(await f.cleanup.remove('legacy'), { removed: true, restartRequired: false, pendingCleanup: false });
  assert.equal(await exists(a.partition), false); assert.equal(await exists(a.preload), false); assert.equal(await exists(path.join(f.dataDir, 'external-oauth')), false);
});

test('account cleanup: hashed long profile identifiers use the shared exact formula', async t => {
  const f = await fixture(t), first = 'long_' + 'a'.repeat(80) + '_1', second = 'long_' + 'a'.repeat(80) + '_2';
  const a = await f.account(first, { external: true }), b = await f.account(second, { external: true });
  assert.notEqual(path.basename(a.externalProfile), path.basename(b.externalProfile));
  assert.equal((await f.cleanup.remove(first)).removed, true); assert.equal(await exists(a.externalProfile), false);
  for (const target of [b.partition, b.preload, b.externalProfile]) assert.equal(await exists(target), true);
});

test('account cleanup: an external profile parent junction rejects the entire batch before any rm', async t => {
  const f = await fixture(t), a = await f.account('external-parent'), profile = path.join(f.outside, dolaProfileSegment('external-parent'));
  await fs.mkdir(profile); const sentinel = path.join(profile, 'outside.txt'); await fs.writeFile(sentinel, 'outside external profile');
  try { await fs.symlink(f.outside, path.join(f.dataDir, 'external-oauth'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (cause) { if (['EPERM', 'EACCES'].includes(cause.code)) { t.skip('Synthetic directory link creation unavailable'); return; } throw cause; }
  const original = fs.rm; let calls = 0; fs.rm = async (...args) => { calls++; return original(...args); };
  try { await assert.rejects(f.cleanup.preflight('external-parent'), cause => cause.code === 'UNSAFE_ACCOUNT_PATH'); await assert.rejects(f.cleanup.remove('external-parent'), cause => cause.code === 'UNSAFE_ACCOUNT_PATH'); } finally { fs.rm = original; }
  assert.equal(calls, 0); assert.equal(await fs.readFile(sentinel, 'utf8'), 'outside external profile'); assert.equal(await fs.readFile(a.preload, 'utf8'), '// synthetic preload'); assert.equal(await fs.readFile(path.join(a.partition, 'Cache', 'nested', 'fixture.bin'), 'utf8'), 'synthetic only');
});

test('account cleanup: an external profile descendant junction preserves all three valid targets', async t => {
  const f = await fixture(t), a = await f.account('external-descendant', { external: true }), sentinel = path.join(f.outside, 'keep.txt'); await fs.writeFile(sentinel, 'outside retained');
  try { await fs.symlink(f.outside, path.join(a.externalProfile, 'Default', 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (cause) { if (['EPERM', 'EACCES'].includes(cause.code)) { t.skip('Synthetic directory link creation unavailable'); return; } throw cause; }
  const original = fs.rm; let calls = 0; fs.rm = async (...args) => { calls++; return original(...args); };
  try { await assert.rejects(f.cleanup.remove('external-descendant'), cause => cause.code === 'UNSAFE_ACCOUNT_PATH'); } finally { fs.rm = original; }
  assert.equal(calls, 0); for (const target of [a.partition, a.preload, a.externalProfile]) assert.equal(await exists(target), true);
  assert.equal(await fs.readFile(path.join(a.externalProfile, 'Default', 'Cache', 'fixture.bin'), 'utf8'), 'synthetic external profile'); assert.equal(await fs.readFile(sentinel, 'utf8'), 'outside retained');
});

test('account cleanup: an external profile file cannot cause partial partition/preload removal', async t => {
  const f = await fixture(t), a = await f.account('external-file'); await fs.mkdir(path.dirname(a.externalProfile)); await fs.writeFile(a.externalProfile, 'not a browser directory');
  await assert.rejects(f.cleanup.remove('external-file'), cause => cause.code === 'UNSAFE_ACCOUNT_PATH');
  assert.equal(await exists(a.partition), true); assert.equal(await exists(a.preload), true); assert.equal(await fs.readFile(a.externalProfile, 'utf8'), 'not a browser directory');
});

test('account cleanup: an injected lock is persisted as id/code only and retried on a fresh instance', async t => {
  const f = await fixture(t); const a = await f.account('locked', { external: true }); const physical = await fs.realpath(a.partition); const original = fs.rm;
  fs.rm = async (target, options) => { if (equalPath(target, physical)) throw Object.assign(new Error('synthetic lock; no path should be stored'), { code: 'EBUSY' }); return original(target, options); }; t.after(() => { fs.rm = original; });
  assert.deepEqual(await f.cleanup.remove('locked'), { removed: false, restartRequired: true, pendingCleanup: true, statusCode: 'EBUSY' }); fs.rm = original;
  const file = path.join(f.dataDir, 'pending-account-deletions.json'), raw = await fs.readFile(file, 'utf8'); const payload = JSON.parse(raw); assert.deepEqual(payload, { version: 1, items: [{ id: 'locked', statusCode: 'EBUSY' }] }); assert.equal(raw.includes(f.dataDir), false); assert.equal(raw.includes('synthetic lock'), false); assert.equal(await exists(a.preload), true); assert.equal(await exists(a.externalProfile), true);
  const fresh = createAccountCleanup({ dataDir: f.dataDir }); t.after(() => fresh.close()); const retried = await fresh.retryPending(); assert.equal(retried.removed, true); assert.equal(retried.pendingCleanup, false); assert.equal(await exists(a.partition), false); assert.equal(await exists(a.preload), false); assert.equal(await exists(a.externalProfile), false); assert.deepEqual(await fresh.pending(), []);
});

test('account cleanup: locked preload is queued even when its account partition was already removed', async t => {
  const f = await fixture(t); const a = await f.account('preload-lock'); const physical = await fs.realpath(a.preload); const original = fs.rm;
  fs.rm = async (target, options) => { if (equalPath(target, physical)) throw Object.assign(new Error('synthetic preload lock'), { code: 'EPERM' }); return original(target, options); }; t.after(() => { fs.rm = original; });
  const result = await f.cleanup.remove('preload-lock'); fs.rm = original; assert.equal(result.pendingCleanup, true); assert.equal(await exists(a.partition), false); assert.equal(await exists(a.preload), true); await f.cleanup.retryPending(); assert.equal(await exists(a.preload), false);
});

test('account cleanup: descendant and parent junction escapes are rejected without touching their target', async t => {
  const f = await fixture(t); const sentinel = path.join(f.outside, 'keep.txt'); await fs.writeFile(sentinel, 'synthetic outside'); const a = await f.account('junction'); const link = path.join(a.partition, 'outside-link');
  try { await fs.symlink(f.outside, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) { t.skip('This environment cannot create a synthetic junction.'); return; } throw error; }
  await assert.rejects(f.cleanup.remove('junction'), error => error.code === 'UNSAFE_ACCOUNT_PATH'); assert.equal(await fs.readFile(sentinel, 'utf8'), 'synthetic outside'); assert.equal(await exists(a.preload), true); assert.equal(await exists(a.partition), true);
  const secondData = path.join(f.parent, 'second-candidate'); await fs.mkdir(secondData); await fs.symlink(f.outside, path.join(secondData, 'Partitions'), process.platform === 'win32' ? 'junction' : 'dir'); const second = createAccountCleanup({ dataDir: secondData }); t.after(() => second.close()); await assert.rejects(second.remove('id'), error => error.code === 'UNSAFE_ACCOUNT_PATH'); assert.equal(await fs.readFile(sentinel, 'utf8'), 'synthetic outside');
});

test('account cleanup: malformed or path-bearing pending records remain byte-for-byte untouched', async t => {
  const f = await fixture(t); const file = path.join(f.dataDir, 'pending-account-deletions.json'); const contents = JSON.stringify({ version: 1, items: [{ id: '../outside', statusCode: 'EBUSY', storagePath: f.outside }] }); await fs.writeFile(file, contents); await assert.rejects(f.cleanup.retryPending(), error => error.code === 'INVALID_PENDING_FILE'); assert.equal(await fs.readFile(file, 'utf8'), contents);
});

test('account cleanup: corrupt JSON cannot trigger any deletion and is retained verbatim', async t => {
  const f = await fixture(t); const a = await f.account('still-present'); const file = path.join(f.dataDir, 'pending-account-deletions.json'); const contents = '{corrupt synthetic pending'; await fs.writeFile(file, contents); await assert.rejects(f.cleanup.remove('still-present'), error => error.code === 'INVALID_PENDING_FILE'); assert.equal(await fs.readFile(file, 'utf8'), contents); assert.equal(await exists(a.partition), true); assert.equal(await exists(a.preload), true);
});

test('account cleanup: a symlinked pending file is not followed', async t => {
  const f = await fixture(t); const outsideFile = path.join(f.outside, 'pending.json'); await fs.writeFile(outsideFile, '{synthetic-private-shape}');
  try { await fs.symlink(outsideFile, path.join(f.dataDir, 'pending-account-deletions.json'), 'file'); } catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) { t.skip('This environment cannot create a synthetic file symlink.'); return; } throw error; }
  await assert.rejects(f.cleanup.pending(), error => error.code === 'UNSAFE_ACCOUNT_PATH'); assert.equal(await fs.readFile(outsideFile, 'utf8'), '{synthetic-private-shape}');
});

test('account cleanup: a real Windows no-sharing lock survives bounded rm and clears after process exit', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const f = await fixture(t); const a = await f.account('real-lock'); const file = path.join(a.partition, 'locked.bin'); await fs.writeFile(file, 'synthetic locked file');
  const lock = await windowsExclusiveLock(t, file);
  try { const result = await f.cleanup.remove('real-lock'); assert.equal(result.removed, false); assert.equal(result.pendingCleanup, true); assert.equal(await exists(a.partition), true); assert.equal((await f.cleanup.pending())[0].id, 'real-lock'); } finally { await lock.release(); }
  const retried = await f.cleanup.retryPending(); assert.equal(retried.pendingCleanup, false); assert.equal(await exists(a.partition), false); assert.equal(await exists(a.preload), false);
});

test('account cleanup: real locked external profile queues only id/code and a fresh startup retries all owned targets', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const f = await fixture(t), a = await f.account('external-real-lock', { external: true }), b = await f.account('untouched-b', { external: true });
  const unknown = path.join(f.dataDir, 'external-oauth', 'unknown-other-profile'); await fs.mkdir(unknown); await fs.writeFile(path.join(unknown, 'keep.txt'), 'unknown unchanged');
  const lockedFile = path.join(a.externalProfile, 'Default', 'LOCK'); await fs.writeFile(lockedFile, 'only synthetic external lock'); const lock = await windowsExclusiveLock(t, lockedFile);
  try {
    const result = await f.cleanup.remove('external-real-lock'); assert.equal(result.removed, false); assert.equal(result.restartRequired, true); assert.equal(result.pendingCleanup, true); assert.equal(await exists(lockedFile), true);
    const raw = await fs.readFile(path.join(f.dataDir, 'pending-account-deletions.json'), 'utf8'), pending = JSON.parse(raw);
    assert.deepEqual(Object.keys(pending.items[0]).sort(), ['id', 'statusCode']); assert.equal(pending.items[0].id, 'external-real-lock'); assert.match(pending.items[0].statusCode, /^(EPERM|EACCES|EBUSY|ENOTEMPTY)$/); assert.equal(raw.includes(f.dataDir), false); assert.equal(raw.includes(a.externalProfile), false);
    for (const target of [b.partition, b.preload, b.externalProfile, unknown]) assert.equal(await exists(target), true);
  } finally { await lock.release(); }
  await f.cleanup.close(); const fresh = createAccountCleanup({ dataDir: f.dataDir });
  try { const retried = await fresh.retryPending(); assert.equal(retried.removed, true); assert.equal(retried.pendingCleanup, false); assert.deepEqual(await fresh.pending(), []); for (const target of [a.partition, a.preload, a.externalProfile]) assert.equal(await exists(target), false); } finally { await fresh.close(); }
  for (const target of [b.partition, b.preload, b.externalProfile]) assert.equal(await exists(target), true); assert.equal(await fs.readFile(path.join(unknown, 'keep.txt'), 'utf8'), 'unknown unchanged');
});
