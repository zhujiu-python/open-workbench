import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, readdir, lstat, realpath, rm, symlink, link, unlink, rename, utimes } from 'node:fs/promises';
import { createDownloadLibrary } from '../electron/download-library.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'owb-library-test-'));
  t.after(async () => {
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('owb-library-test-')) throw new Error('Unexpected fixture cleanup path');
    await rm(root, { recursive: true, force: true });
  });
  const directory = path.join(root, 'downloads'), next = path.join(root, 'next');
  await mkdir(directory); await mkdir(next);
  const calls = [], window = { fixtureWindow: true };
  const state = { openResult: { canceled: true, filePaths: [] }, messageResult: { response: 1 }, openError: '' };
  const dialog = {
    async showOpenDialog(...args) { calls.push(['choose', args]); return state.openResult; },
    async showMessageBox(...args) { calls.push(['confirm', args]); return state.messageResult; },
  };
  const shell = {
    async openPath(filename) { calls.push(['open', filename]); return state.openError; },
    showItemInFolder(filename) { calls.push(['reveal', filename]); },
  };
  const changed = [];
  const library = createDownloadLibrary({ initialDirectory: directory, dialog, shell, getWindow: () => window, onDirectoryChanged: async value => changed.push(value) });
  t.after(() => library.close());
  return { root, directory, next, state, calls, dialog, shell, window, changed, library };
}

test('lists direct ordinary files as metadata with stable opaque IDs and a name filter', async t => {
  const { library, directory } = await fixture(t);
  await writeFile(path.join(directory, '片段.MP4'), 'synthetic-video');
  await writeFile(path.join(directory, '资料.txt'), 'local-note');
  await mkdir(path.join(directory, 'nested')); await writeFile(path.join(directory, 'nested', 'hidden.png'), 'not-listed');
  await utimes(path.join(directory, '片段.MP4'), new Date('2026-01-02'), new Date('2026-01-02'));
  await utimes(path.join(directory, '资料.txt'), new Date('2026-01-01'), new Date('2026-01-01'));
  const result = await library.list();
  assert.equal(result.count, 2); assert.equal(result.directory, directory);
  assert.deepEqual(result.files.map(x => x.name), ['片段.MP4', '资料.txt']);
  assert.deepEqual(Object.keys(result.files[0]).sort(), ['id', 'mime', 'modifiedAt', 'name', 'size', 'type']);
  assert.equal(result.files[0].mime, 'video/mp4'); assert.equal(result.files[0].type, 'video');
  assert.equal(result.files[0].size, Buffer.byteLength('synthetic-video'));
  assert.match(result.files[0].id, /^[0-9a-f-]{36}$/); assert.ok(!result.files[0].id.includes('MP4'));
  const filtered = await library.list(' .mp4 ');
  assert.equal(filtered.count, 1); assert.equal(filtered.files[0].id, result.files[0].id);
  assert.equal((await library.list('missing')).count, 0);
  const resolved = await library.resolve(result.files[0].id);
  assert.equal(resolved.filename, await realpath(path.join(directory, '片段.MP4')));
  assert.deepEqual(Object.keys(resolved).sort(), ['filename', 'mime', 'size']);
});

test('rejects arbitrary paths, deleted files, and stale identities without invoking the shell', async t => {
  const { library, directory, calls } = await fixture(t);
  const filename = path.join(directory, 'old.txt'); await writeFile(filename, 'old');
  const id = (await library.list()).files[0].id;
  for (const invalid of ['../outside.txt', filename, 'file:///C:/outside.txt', '00000000-0000-4000-8000-000000000001', null, { id }]) {
    await assert.rejects(library.open(invalid), /刷新素材库/);
    await assert.rejects(library.resolve(invalid), /刷新素材库/);
  }
  await unlink(filename); await assert.rejects(library.resolve(id), /刷新素材库/);
  await writeFile(filename, 'replacement');
  await assert.rejects(library.resolve(id), /刷新素材库/);
  assert.equal(calls.length, 0);
});

test('never lists symlink files or follows a listed file replaced by a symlink', async t => {
  const { library, root, directory } = await fixture(t);
  const outside = path.join(root, 'outside.txt'), inside = path.join(directory, 'inside.txt');
  await writeFile(outside, 'outside-fixture'); await writeFile(inside, 'inside');
  try { await symlink(outside, path.join(directory, 'shortcut.txt'), 'file'); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip(`File symlink unavailable: ${error.code}`); return; } throw error; }
  const listed = await library.list(); assert.equal(listed.count, 1); const id = listed.files[0].id;
  await unlink(inside); await symlink(outside, inside, 'file');
  await assert.rejects(library.resolve(id), /刷新素材库/);
  assert.equal((await library.list()).count, 0);
  assert.equal(await readFile(outside, 'utf8'), 'outside-fixture');
});

test('directory choice cancels cleanly and changing directories invalidates old IDs', async t => {
  const { library, directory, next, state, changed, calls, window } = await fixture(t);
  await writeFile(path.join(directory, 'first.txt'), 'one'); await writeFile(path.join(next, 'second.txt'), 'two');
  const before = await library.list(), oldId = before.files[0].id;
  assert.deepEqual(await library.chooseDirectory(), { canceled: true });
  assert.equal((await library.list()).files[0].id, oldId); assert.equal(changed.length, 0);
  const options = calls[0][1]; assert.equal(options[0], window); assert.equal(options[1].title, '选择下载文件夹'); assert.deepEqual(options[1].properties, ['openDirectory', 'createDirectory']);
  state.openResult = { canceled: false, filePaths: [next] };
  const selected = await library.chooseDirectory();
  assert.equal(selected.directory, next); assert.equal(selected.files[0].name, 'second.txt');
  assert.deepEqual(changed, [next]); await assert.rejects(library.resolve(oldId), /刷新素材库/);
});

test('shell open and reveal receive only revalidated listed files; failures propagate', async t => {
  const { library, directory, calls, state } = await fixture(t);
  const filename = path.join(directory, '图片.png'); await writeFile(filename, 'fake-png');
  const id = (await library.list()).files[0].id;
  assert.deepEqual(await library.open(id), { ok: true });
  assert.deepEqual(await library.reveal(id), { ok: true });
  assert.deepEqual(await library.openFolder(), { ok: true });
  assert.deepEqual(calls.map(x => [x[0], x[1]]), [['open', await realpath(filename)], ['reveal', await realpath(filename)], ['open', await realpath(directory)]]);
  state.openError = 'fixture shell failure'; await assert.rejects(library.open(id), /fixture shell failure/);
});

test('permanent removal defaults to cancel and deletes only after its exact native confirmation', async t => {
  const { library, directory, state, calls } = await fixture(t);
  const filename = path.join(directory, '合成文件.txt'); await writeFile(filename, 'synthetic-only');
  const id = (await library.list()).files[0].id;
  assert.deepEqual(await library.remove(id), { canceled: true }); assert.ok((await lstat(filename)).isFile());
  const options = calls.find(x => x[0] === 'confirm')[1][1];
  assert.equal(options.message, '确定永久删除“合成文件.txt”吗？'); assert.equal(options.title, '豆包管理器'); assert.deepEqual(options.buttons, ['确定','取消']); assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1);
  state.messageResult = { response: 0 }; assert.deepEqual(await library.remove(id), { ok: true });
  assert.equal((await library.list()).count, 0); await assert.rejects(library.resolve(id), /刷新素材库/);
});

test('revalidates after an outstanding delete confirmation and close cancels pending effects', async t => {
  const { root, directory, shell } = await fixture(t);
  const filename = path.join(directory, 'pending.txt'); await writeFile(filename, 'synthetic');
  let acknowledge, started;
  const began = new Promise(resolve => { started = resolve; });
  const library = createDownloadLibrary({ initialDirectory: directory, shell, dialog: { async showMessageBox() { started(); return new Promise(resolve => { acknowledge = resolve; }); } } });
  const id = (await library.list()).files[0].id, pending = library.remove(id);
  await began; library.close(); acknowledge({ response: 0 });
  await assert.rejects(pending, /素材库已关闭/); assert.equal(await readFile(filename, 'utf8'), 'synthetic');
  await assert.rejects(library.list(), /素材库已关闭/);
  assert.equal(path.dirname(directory), root);
});

test('a file replaced during the confirmation cannot be deleted using its old ID', async t => {
  const { root, directory, shell } = await fixture(t);
  const filename = path.join(directory, 'pending-replaced.txt');
  await writeFile(filename, 'original-synthetic');
  let acknowledge, started;
  const began = new Promise(resolve => { started = resolve; });
  const library = createDownloadLibrary({ initialDirectory: directory, shell, dialog: { async showMessageBox() { started(); return new Promise(resolve => { acknowledge = resolve; }); } } });
  t.after(() => library.close());
  const id = (await library.list()).files[0].id, pending = library.remove(id);
  await began;
  await rename(filename, path.join(root, 'preserved-original.txt'));
  await writeFile(filename, 'replacement-synthetic');
  acknowledge({ response: 0 });
  await assert.rejects(pending, /刷新素材库/);
  assert.equal(await readFile(filename, 'utf8'), 'replacement-synthetic');
  assert.equal(await readFile(path.join(root, 'preserved-original.txt'), 'utf8'), 'original-synthetic');
});

test('rejects a replaced directory and symbolic directory selection; hardlink unlink keeps the other name', async t => {
  const { library, directory, root, next, state } = await fixture(t);
  const outside = path.join(root, 'hardlink-source.txt'); await writeFile(outside, 'shared-fixture');
  await link(outside, path.join(directory, 'hardlink.txt'));
  const id = (await library.list()).files[0].id; state.messageResult = { response: 0 };
  await library.remove(id); assert.equal(await readFile(outside, 'utf8'), 'shared-fixture');
  await writeFile(path.join(directory, 'kept.txt'), 'kept'); const stale = (await library.list()).files[0].id;
  const moved = path.join(root, 'moved-downloads');
  assert.equal(path.dirname(moved), root); assert.equal(path.dirname(directory), root);
  await rename(directory, moved); await mkdir(directory);
  await assert.rejects(library.resolve(stale), /目录已变更/);
  const shortcut = path.join(root, 'directory-link');
  try { await symlink(next, shortcut, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.diagnostic(`Directory symlink unavailable: ${error.code}`); return; } throw error; }
  state.openResult = { canceled: false, filePaths: [shortcut] };
  await assert.rejects(library.chooseDirectory(), /普通目录/);
  assert.ok((await readdir(moved)).includes('kept.txt'));
});
