import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { parseCanvasFile, validateOriginalCanvas, validateOriginalWorkspace, encodeOriginalCanvas, encodeOriginalWorkspace } from './canvas-formats.mjs';

const copy = value => structuredClone(value);
const blank = (id = randomUUID(), title = '无限画布 1') => ({ version: 2, id, title, viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], edges: [] });
const empty = () => { const canvas = blank(); return { version: 2, activeId: canvas.id, canvases: [canvas], assets: [], folders: [], appearance: { theme: 'dark', grid: 'lines' } }; };
const baseConfig = () => ({ platform: 'doubao', model: 'seedance2.0fast', duration: 15, ratio: '16:9', prompt: '', accountId: '' });
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function object(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) fail('画布数据必须为对象。'); return value; }
const legacyKeys = ['content', 'url', 'providerId', 'taskId'];
function isLegacy(value) {
  object(value);
  if (value.version !== undefined && ![1, 2].includes(value.version)) fail('不支持此画布数据版本。');
  if ((value.nodes !== undefined && !Array.isArray(value.nodes)) || (value.edges !== undefined && !Array.isArray(value.edges))) fail('画布节点与连线必须为数组。');
  return value.version !== 2 || (value.nodes || []).some(node => { object(node); return legacyKeys.some(key => Object.hasOwn(node, key)); }) || (value.edges || []).some(edge => { object(edge); return !edge.id; });
}

/** Explicit migration: the complete candidate record is kept alongside the v2 data. */
function migrate(value, mediaBaseURL) {
  const raw = object(value); const changes = [];
  const result = { ...blank(raw.id, raw.title || '未命名画布'), ...raw, version: 2 };
  result.viewport = { x: 0, y: 0, zoom: 1, ...raw.viewport };
  if (result.viewport.zoom > 3) { result.viewport.zoom = 3; changes.push('旧版大于300%的视口缩放已映射为300%，原值保留在兼容记录。'); }
  result.nodes = (raw.nodes || []).map(item => {
    const node = { id: item.id, type: item.type, title: item.title || '未命名节点', x: item.x ?? 0, y: item.y ?? 0, width: item.width ?? 340, height: item.height ?? (item.type === 'account' ? 150 : 240) };
    if (node.height < 100) { node.height = 100; changes.push('旧版小于100px的节点高度已映射为100px，原值保留。'); }
    if (item.type === 'text') { node.text = item.text ?? item.content ?? ''; if (item.fontSize !== undefined) node.fontSize = item.fontSize; }
    else if (['image', 'video', 'audio'].includes(item.type)) {
      node.source = item.source ? copy(item.source) : item.url ? { url: item.url.startsWith('/media/') ? new URL(item.url, mediaBaseURL).href : item.url, preview: '', resourceId: item.url.startsWith('/media/') ? item.url.slice(7) : '' } : null;
      if (item.url?.startsWith('/media/')) changes.push('本地相对素材地址已按本机服务地址解释；未复制或读取素材文件。');
      if (item.generation) node.generation = copy(item.generation);
      if (item.job) node.job = copy(item.job);
    } else if (item.type === 'config') { node.config = item.config ? copy(item.config) : { ...baseConfig(), prompt: item.content || '', accountId: item.accountId || '' }; if (item.job) node.job = copy(item.job); }
    else if (item.type === 'account') node.accountId = item.accountId || '';
    else if (item.type === 'group') node.members = copy(item.members || []);
    return node;
  });
  result.edges = (raw.edges || []).map(edge => ({ id: edge.id || randomUUID(), from: edge.from, to: edge.to }));
  const canvas = validateOriginalCanvas(result);
  return { canvas, record: { canvasId: canvas.id, sourceFormat: 'open-workbench-board-v1', migratedAt: new Date().toISOString(), original: copy(raw), changes: [...new Set(changes)], note: '旧providerId/taskId及媒体说明等字段保留于original；未假装已接入原版生成队列。' } };
}

export function validateBoard(value, { mediaBaseURL = 'http://127.0.0.1:4318' } = {}) { return isLegacy(value) ? migrate(value, mediaBaseURL).canvas : validateOriginalCanvas(value); }

/**
 * v2 is the main data contract. compatibility is an explicit, non-executing
 * extension that retains old candidate records and migration history.
 */
export async function createBoardStore(dataDir, { mediaBaseURL = 'http://127.0.0.1:4318' } = {}) {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, 'boards.json'); let workspace = empty(); let compatibility = { version: 1, legacyBoards: [], migrations: [] }; let chain = Promise.resolve();
  async function atomic(payload) { const temporary = file + '.' + randomUUID() + '.tmp'; try { await writeFile(temporary, JSON.stringify(payload, null, 2), { flag: 'wx', mode: 0o600 }); await rename(temporary, file); } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); } }
  try {
    const source = await readFile(file, 'utf8'); const raw = JSON.parse(source);
    if (raw.version === 1 && Array.isArray(raw.boards)) {
      const migrated = raw.boards.map(item => migrate(item, mediaBaseURL));
      const canvases = migrated.map(item => item.canvas); if (!canvases.length) canvases.push(blank());
      workspace = validateOriginalWorkspace({ version: 2, activeId: canvases[0].id, canvases, assets: [], folders: [], appearance: raw.boards[0]?.appearance || { theme: 'dark', grid: 'lines' } });
      const backupName = 'boards.legacy-' + Date.now() + '-' + randomUUID() + '.json';
      compatibility.legacyBoards = migrated.map(item => item.record); compatibility.migrations.push({ sourceFormat: 'candidate-store-v1', backupName, migratedAt: new Date().toISOString(), note: '原文件完整备份；原候选字段另保留于legacyBoards.original。' });
      await writeFile(path.join(dataDir, backupName), source, { flag: 'wx', mode: 0o600 }); await atomic({ ...workspace, compatibility });
    } else { workspace = validateOriginalWorkspace(raw); if (raw.compatibility?.version === 1 && Array.isArray(raw.compatibility.legacyBoards) && Array.isArray(raw.compatibility.migrations)) compatibility = copy(raw.compatibility); }
  } catch (error) { if (error.code !== 'ENOENT') throw new Error('无法读取画布数据，原文件已保留：' + error.message); await atomic({ ...workspace, compatibility }); }
  const decorate = (canvas, current = workspace, compat = compatibility) => ({ ...copy(canvas), appearance: copy(current.appearance), compatibility: copy(compat.legacyBoards.filter(item => item.canvasId === canvas.id)) });
  function get(id) { const canvas = workspace.canvases.find(item => item.id === id); if (!canvas) fail('画布不存在。', 404); return decorate(canvas); }
  function save(mutator) {
    const pending = chain.then(async () => { const next = copy(workspace); const compat = copy(compatibility); const result = await mutator(next, compat); const normalized = validateOriginalWorkspace(next); await atomic({ ...normalized, compatibility: compat }); workspace = normalized; compatibility = compat; return copy(result); });
    chain = pending.catch(() => {}); return pending;
  }
  function incoming(raw, compat) { if (!isLegacy(raw)) return validateOriginalCanvas(raw); const migrated = migrate(raw, mediaBaseURL); compat.legacyBoards.push(migrated.record); return migrated.canvas; }
  return {
    list: () => workspace.canvases.map(item => decorate(item)), get,
    getWorkspace: () => ({ ...copy(workspace), compatibility: copy(compatibility) }),
    create: data => save((next, compat) => {
      object(data || {}); if (next.canvases.length >= 30) fail('画布数量已达30个。');
      const id = randomUUID(); const name = data?.title || '无限画布 ' + (next.canvases.length + 1);
      const canvas = incoming({ ...blank(id, name), ...data, id, version: data?.version ?? ((data?.nodes || []).some(node => legacyKeys.some(key => Object.hasOwn(node, key))) ? 1 : 2) }, compat);
      next.canvases.push(canvas); next.activeId = id; if (data?.appearance) next.appearance = data.appearance; return decorate(canvas, next, compat);
    }),
    update: (id, data) => save((next, compat) => {
      object(data); const index = next.canvases.findIndex(item => item.id === id); if (index < 0) fail('画布不存在。', 404);
      const canvas = incoming({ ...next.canvases[index], ...data, id }, compat); next.canvases[index] = canvas; next.activeId = id; if (data.appearance) next.appearance = data.appearance; return decorate(canvas, next, compat);
    }),
    remove: id => save((next, compat) => { const index = next.canvases.findIndex(item => item.id === id); if (index < 0) fail('画布不存在。', 404); next.canvases.splice(index, 1); if (!next.canvases.length) next.canvases.push(blank()); if (next.activeId === id) next.activeId = next.canvases[0].id; return { ok: true, activeId: next.activeId }; }),
    updateWorkspace: data => save(next => { object(data); for (const key of ['assets', 'folders', 'appearance', 'activeId']) if (Object.hasOwn(data, key)) next[key] = copy(data[key]); return { ...validateOriginalWorkspace(next) }; }),
    importFile: async input => {
      // Validate the complete incoming document before joining the write queue.
      const parsed = parseCanvasFile(input); let raw = input;
      if (typeof raw === 'string' || raw instanceof Uint8Array) raw = JSON.parse((typeof raw === 'string' ? raw : new TextDecoder().decode(raw)).replace(/^\uFEFF/, ''));
      if (raw.compatibility !== undefined && (!raw.compatibility || !Array.isArray(raw.compatibility.legacyBoards))) fail('兼容扩展结构无效，未导入。');
      return save((next, compat) => {
        const idMappings = []; const folderMap = new Map();
        const allocate = (kind, id, used) => { if (!used.has(id)) { used.add(id); return id; } const replacement = randomUUID(); used.add(replacement); idMappings.push({ kind, from: id, to: replacement }); return replacement; };
        next.folders ||= []; const folderIds = new Set(next.folders.map(item => item.id));
        for (const folder of parsed.folders || []) { const same = next.folders.find(item => item.id === folder.id && item.title === folder.title); const id = same ? folder.id : allocate('folder', folder.id, folderIds); folderMap.set(folder.id, id); if (!same) next.folders.push({ ...folder, id }); }
        const assetIds = new Set(next.assets.map(item => item.id));
        for (const asset of parsed.assets) { const item = { ...asset, ...(asset.folderId ? { folderId: folderMap.get(asset.folderId) } : {}) }; if (next.assets.some(existing => JSON.stringify(existing) === JSON.stringify(item))) continue; item.id = allocate('asset', item.id, assetIds); next.assets.push(item); }
        const canvasIds = new Set(next.canvases.map(item => item.id)); const imported = []; const canvasMap = new Map();
        for (const canvas of parsed.canvases) { const id = allocate('canvas', canvas.id, canvasIds); canvasMap.set(canvas.id, id); imported.push({ ...canvas, id }); }
        next.canvases.push(...imported); next.activeId = canvasMap.get(parsed.activeId) || imported[0].id; if (parsed.format === 'workspace') next.appearance = parsed.appearance;
        for (const entry of raw?.compatibility?.legacyBoards || []) if (canvasMap.has(entry.canvasId)) compat.legacyBoards.push({ ...copy(entry), canvasId: canvasMap.get(entry.canvasId) });
        return { format: parsed.format, version: 2, canvases: imported.map(item => decorate(item, next, compat)), activeId: next.activeId, idMappings, loadingRestrictions: parsed.loadingRestrictions };
      });
    },
    exportFile: (id, { asString = false } = {}) => { const item = workspace.canvases.find(canvas => canvas.id === id); if (!item) fail('画布不存在。', 404); const result = encodeOriginalCanvas(item); const records = compatibility.legacyBoards.filter(entry => entry.canvasId === id); if (records.length) result.compatibility = { version: 1, legacyBoards: copy(records) }; return asString ? JSON.stringify(result, null, 2) + '\n' : result; },
    exportWorkspace: ({ asString = false } = {}) => { const result = encodeOriginalWorkspace(workspace); if (compatibility.legacyBoards.length || compatibility.migrations.length) result.compatibility = copy(compatibility); return asString ? JSON.stringify(result, null, 2) + '\n' : result; },
    close: () => chain,
  };
}
