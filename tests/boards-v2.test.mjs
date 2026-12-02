import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBoardStore } from '../server/boards.mjs';
import { parseCanvasFile, validateOriginalWorkspace } from '../server/canvas-formats.mjs';
const text = (id = '非UUID文本') => ({ id, type: 'text', title: '合成文本', x: 20, y: 50, width: 340, height: 240, text: '本地合成提示词', fontSize: 14 });
const config = { platform: 'doubao', model: 'seedance2.5', duration: 30, ratio: '9:16', prompt: '@{非UUID文本}', accountId: '', mode: 'video', channelModel: 'synthetic', count: 1, quality: 'auto', imageRatio: '1:1', reasoning: 'none', imageCount: 4, textCount: 2, resolution: '1080p', generationMode: 'canvas' };
const job = { requestId: 'synthetic-request', taskId: 'synthetic-task', phase: 'succeeded', resultNodeId: 'result' };
async function setup(t, before) { const dir = await mkdtemp(path.join(os.tmpdir(), 'owb-original-boards-')); if (before) await writeFile(path.join(dir, 'boards.json'), JSON.stringify(before)); const store = await createBoardStore(dir); t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); }); return { dir, store }; }

test('boards v2: canonical fields and arbitrary original IDs survive save, export, and restart', async t => {
  const { dir, store } = await setup(t);
  const image = { id: 'image-local', type: 'image', title: '合成引用', x: 450, y: 50, width: 4000, height: 100, source: { url: 'file:///C:/synthetic-not-read/a.png', preview: '', resourceId: 'synthetic-resource' }, generation: { ...config, mode: 'image', model: 'seedance2.0fast', duration: 15, resolution: undefined }, job };
  delete image.generation.resolution;
  const data = { version: 2, title: '原契约', nodes: [text(), image, { id: 'config', type: 'config', title: '配置', x: 0, y: 400, width: 340, height: 240, config, job }, { id: 'account', type: 'account', title: '账号', x: 0, y: 700, width: 340, height: 150, accountId: 'synthetic-account' }, { id: 'group', type: 'group', title: '组', x: 0, y: 0, width: 900, height: 400, members: ['非UUID文本', 'image-local'] }], edges: [{ id: 'edge arbitrary', from: '非UUID文本', to: 'config' }] };
  const created = await store.create(data); assert.deepEqual(created.nodes, data.nodes); assert.deepEqual(created.edges, data.edges);
  const exported = store.exportFile(created.id); assert.equal(exported.format, 'manager-canvas'); assert.deepEqual(parseCanvasFile(exported).canvases[0].nodes, data.nodes);
  await store.close(); const reopened = await createBoardStore(dir); t.after(() => reopened.close()); assert.deepEqual(reopened.get(created.id).nodes, data.nodes); assert.deepEqual(reopened.get(created.id).edges, data.edges);
  const disk = JSON.parse(await readFile(path.join(dir, 'boards.json'), 'utf8')); assert.equal(disk.version, 2); assert.ok(Array.isArray(disk.canvases)); assert.equal(disk.boards, undefined);
});

test('boards v2: workspace assets, folders, appearance, active selection, and collision maps roundtrip', async t => {
  const { store } = await setup(t); const first = store.list()[0];
  await store.updateWorkspace({ assets: [{ ...text('asset-text'), folderId: 'folder' }], folders: [{ id: 'folder', title: '自有合成文件夹' }], appearance: { theme: 'light', grid: 'dots' } });
  const exported = store.exportWorkspace(); assert.equal(exported.activeId, first.id); assert.deepEqual(exported.folders, [{ id: 'folder', title: '自有合成文件夹' }]);
  assert.equal(validateOriginalWorkspace(exported).assets[0].text, '本地合成提示词');
  const imported = await store.importFile(JSON.stringify(exported)); assert.equal(imported.canvases.length, 1); assert.notEqual(imported.activeId, first.id); assert.ok(imported.idMappings.some(item => item.kind === 'canvas' && item.from === first.id));
  const current = store.getWorkspace(); assert.equal(current.assets.length, 1); assert.equal(current.folders.length, 1); assert.deepEqual(current.appearance, exported.appearance); assert.equal(current.activeId, imported.activeId);
});

test('boards v2: full validation rejects imports and updates without changing the saved file', async t => {
  const { dir, store } = await setup(t); const canvas = await store.create({ version: 2, title: '校验', nodes: [text('a'), text('b')], edges: [] }); const before = await readFile(path.join(dir, 'boards.json'), 'utf8');
  await assert.rejects(store.importFile({ format: 'manager-canvas', canvas: { ...canvas, edges: [{ id: 'x', from: 'a', to: 'b' }, { id: 'y', from: 'b', to: 'a' }] } }), /循环/);
  await assert.rejects(store.update(canvas.id, { nodes: [text('duplicate'), text('duplicate')] }), /重复/);
  await assert.rejects(store.updateWorkspace({ assets: [{ ...text('asset'), folderId: 'missing' }] }), /文件夹/);
  assert.equal(await readFile(path.join(dir, 'boards.json'), 'utf8'), before);
});

test('boards v2: legacy candidate data is explicitly migrated with complete backup and unrepresented fields retained', async t => {
  const legacy = { version: 1, boards: [{ id: 'legacy-board', title: '旧候选', nodes: [{ id: 'legacy-text', type: 'text', title: '文字', x: 1, y: 2, width: 300, height: 80, content: '完整保留的旧正文', url: '', providerId: 'synthetic-provider', taskId: 'synthetic-task', accountId: '', members: [] }, { id: 'legacy-image', type: 'image', title: '图片', x: 400, y: 2, width: 300, height: 240, content: '旧媒体说明', url: '/media/synthetic-image', providerId: '', accountId: '', members: [] }], edges: [{ from: 'legacy-text', to: 'legacy-image' }], viewport: { x: 40, y: 40, zoom: 4 }, appearance: { theme: 'dark', grid: 'lines' } }] };
  const { dir, store } = await setup(t, legacy); const canvas = store.get('legacy-board');
  assert.equal(canvas.nodes[0].text, legacy.boards[0].nodes[0].content); assert.equal(canvas.nodes[0].height, 100); assert.equal(canvas.viewport.zoom, 3); assert.equal(canvas.nodes[1].source.url, 'http://127.0.0.1:4318/media/synthetic-image'); assert.ok(canvas.edges[0].id);
  assert.deepEqual(canvas.compatibility[0].original, legacy.boards[0]); assert.ok(canvas.compatibility[0].note.includes('providerId/taskId'));
  const metadata = store.getWorkspace().compatibility; const backup = JSON.parse(await readFile(path.join(dir, metadata.migrations[0].backupName), 'utf8')); assert.deepEqual(backup, legacy);
  assert.deepEqual(store.exportFile('legacy-board').compatibility.legacyBoards[0].original, legacy.boards[0]);
  const imported = await store.importFile(store.exportFile('legacy-board')); assert.deepEqual(imported.canvases[0].compatibility[0].original, legacy.boards[0]);
});

test('boards v2: a legacy payload that cannot fit the original text bound is preserved without truncation', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'owb-unmigratable-')); t.after(() => rm(dir, { recursive: true, force: true })); const payload = { version: 1, boards: [{ id: 'legacy', title: '过长原文', nodes: [{ ...text('text'), text: undefined, content: 'x'.repeat(10001) }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }] }; const source = JSON.stringify(payload); await writeFile(path.join(dir, 'boards.json'), source);
  await assert.rejects(createBoardStore(dir), /原文件已保留/); assert.equal(await readFile(path.join(dir, 'boards.json'), 'utf8'), source); assert.deepEqual(await readdir(dir), ['boards.json']);
});

test('boards v2: creating is automatic and deleting the last canvas restores a valid empty workspace', async t => {
  const { store } = await setup(t); const initial = store.list()[0]; assert.equal(initial.title, '无限画布 1');
  const second = await store.create(); assert.equal(second.title, '无限画布 2'); await store.remove(second.id); await store.remove(initial.id); const remaining = store.list(); assert.equal(remaining.length, 1); assert.notEqual(remaining[0].id, initial.id); assert.equal(remaining[0].nodes.length, 0); assert.ok(validateOriginalWorkspace(store.exportWorkspace()));
});
