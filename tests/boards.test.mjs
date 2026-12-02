import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBoardStore } from '../server/boards.mjs';

async function setup(t) { const directory = await mkdtemp(path.join(os.tmpdir(), 'owb-boards-')); const store = await createBoardStore(directory); t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); }); return { directory, store }; }
const node = (type = 'text', fields = {}) => ({ id: randomUUID(), type, title: '节点', content: '独立画布内容', x: 20, y: 30, width: 300, height: 240, ...fields });

test('boards: independent store roundtrip, serial updates and immutable snapshots', async t => {
  const { directory, store } = await setup(t); const a = node(); const b = node('image', { url: '/media/local-image' });
  const board = await store.create({ title: '我的独立画布', nodes: [a, b], edges: [{ from: a.id, to: b.id }] }); assert.equal(board.appearance.theme, 'dark');
  await Promise.all([store.update(board.id, { title: '第一版' }), store.update(board.id, { title: '第二版' })]);
  const snapshot = store.get(board.id); snapshot.nodes.length = 0; assert.equal(store.get(board.id).nodes.length, 2);
  const reopened = await createBoardStore(directory); assert.equal(reopened.get(board.id).title, '第二版'); assert.equal(reopened.get(board.id).edges[0].to, b.id);
  await reopened.remove(board.id); assert.equal(reopened.list().length, 1); await reopened.close();
});
test('boards: invalid graph, duplicate ids and unsafe media are rejected without overwriting saved state', async t => {
  const { directory, store } = await setup(t); const a = node(); const b = node(); const board = await store.create({ nodes: [a, b] }); const before = await readFile(path.join(directory, 'boards.json'), 'utf8');
  await assert.rejects(store.update(board.id, { edges: [{ from: a.id, to: a.id }] }), /自身/);
  await assert.rejects(store.update(board.id, { edges: [{ from: a.id, to: b.id }, { from: b.id, to: a.id }] }), /循环/);
  await assert.rejects(store.update(board.id, { edges: [{ from: a.id, to: b.id }, { from: a.id, to: b.id }] }), /重复/);
  await assert.rejects(store.update(board.id, { nodes: [a, a] }), /重复/);
  await assert.rejects(store.update(board.id, { nodes: [node('image', { url: 'javascript:alert(1)' })] }), /HTTP/);
  await assert.rejects(store.update(board.id, { nodes: [node('group', { members: [randomUUID()] })] }), /不存在/);
  assert.equal(await readFile(path.join(directory, 'boards.json'), 'utf8'), before);
});
test('boards: group references are explicit and nested groups cannot recurse', async t => {
  const { store } = await setup(t); const a = node(); const group = node('group', { members: [a.id] }); const board = await store.create({ nodes: [a, group] }); assert.deepEqual(store.get(board.id).nodes[1].members, [a.id]);
  const nested = node('group', { members: [group.id] }); await assert.rejects(store.update(board.id, { nodes: [a, group, nested] }), /嵌套组/);
});
test('boards: corrupted disk data remains untouched and is reported', async t => { const { directory, store } = await setup(t); await store.close(); const payload = '{bad json'; await writeFile(path.join(directory, 'boards.json'), payload); await assert.rejects(createBoardStore(directory), /原文件已保留/); assert.equal(await readFile(path.join(directory, 'boards.json'), 'utf8'), payload); });
