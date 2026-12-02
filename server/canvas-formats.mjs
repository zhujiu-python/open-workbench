/**
 * Independent codec for the documented manager-canvas v2 data contract.
 * This module has no filesystem, network, app-state or execution capability.
 * A source URL remains data: parsing does not import or preview its resource.
 */

export const FORMAT_LIMITS = Object.freeze({ bytes: 32 * 1024 * 1024, canvases: 30, nodes: 1000, edges: 3000, assets: 500, folders: 100, text: 10000 });
const MEDIA_TYPES = new Set(['image', 'video', 'audio']);
const MODELS = new Set(['seedance2.0fast', 'seedance2.0mini', 'dreamina-seedance2.5', 'seedance2.5', 'seedance2.5-flash']);
const encoder = new TextEncoder();

export class CanvasFormatError extends Error {
  constructor(message, path = '$') {
    super(`${path}: ${message}`);
    this.name = 'CanvasFormatError';
    this.code = 'INVALID_CANVAS_FILE';
    this.status = 400;
    this.path = path;
  }
}

function fail(path, message) { throw new CanvasFormatError(message, path); }
function record(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, '必须为对象。');
  return value;
}
function context() { return { bytes: 0 }; }
function string(value, max, path, ctx) {
  if (typeof value !== 'string' || value.length > max) fail(path, `必须为不超过 ${max} 字符的文本。`);
  ctx.bytes += encoder.encode(value).byteLength;
  if (ctx.bytes > FORMAT_LIMITS.bytes) fail(path, '画布文件超过 32 MiB 限制。');
  return value;
}
function identifier(value, path, ctx) {
  const result = string(value, 80, path, ctx);
  if (!result) fail(path, '标识不能为空。');
  return result;
}
function number(value, path, min = -1e12, max = 1e12) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(path, '数值超出有效范围。');
  return value;
}
function choice(value, values, path) {
  if (!values.includes(value)) fail(path, '选项无效。');
  return value;
}
function array(value, max, path, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(path, `数组数量须为 ${min}–${max}。`);
  return value;
}
function url(value, path, ctx, allowEmpty = false) {
  if (allowEmpty && value === '') return '';
  string(value, 8192, path, ctx);
  let parsed;
  try { parsed = new URL(value); } catch { fail(path, '素材地址无效。'); }
  if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) fail(path, '素材地址仅支持 HTTP、HTTPS 或 file 协议。');
  // Preserve the literal spelling, including local file URLs. Never dereference it.
  return value;
}
function source(value, path, ctx) {
  record(value, path);
  return { url: url(value.url, `${path}.url`, ctx), preview: url(value.preview || '', `${path}.preview`, ctx, true), resourceId: string(value.resourceId || '', 200, `${path}.resourceId`, ctx) };
}
function job(value, path, ctx) {
  record(value, path);
  return { requestId: string(value.requestId, 80, `${path}.requestId`, ctx), taskId: string(value.taskId || '', 80, `${path}.taskId`, ctx), phase: string(value.phase || '', 30, `${path}.phase`, ctx), resultNodeId: string(value.resultNodeId || '', 80, `${path}.resultNodeId`, ctx), ...(value.message===undefined?{}:{message:string(value.message,1000,`${path}.message`,ctx)}) };
}

function configuration(value, path, ctx) {
  const raw = record(value || {}, path);
  const platform = choice(raw.platform, ['doubao', 'dola'], `${path}.platform`);
  const model = raw.model;
  if (!MODELS.has(model)) fail(`${path}.model`, '模型无效。');
  const duration = choice(raw.duration, [5, 10, 15, 30], `${path}.duration`);
  const ratio = choice(raw.ratio, ['16:9', '9:16'], `${path}.ratio`);
  if (model === 'dreamina-seedance2.5' && platform !== 'dola') fail(path, '该模型仅支持 Dola。');
  if (['seedance2.5', 'seedance2.5-flash'].includes(model) && platform !== 'doubao') fail(path, '该模型仅支持豆包。');
  if (duration === 30 && !((platform === 'dola' && model === 'dreamina-seedance2.5') || (platform === 'doubao' && ['seedance2.5', 'seedance2.5-flash'].includes(model)))) fail(`${path}.duration`, '30 秒仅支持对应平台的 Seedance 2.5。');
  const result = { platform, model, duration, ratio, prompt: string(raw.prompt || '', FORMAT_LIMITS.text, `${path}.prompt`, ctx), accountId: string(raw.accountId || '', 200, `${path}.accountId`, ctx) };
  if (raw.resolution !== undefined) {
    if (platform !== 'doubao' || model !== 'seedance2.5' || (raw.mode && raw.mode !== 'video')) fail(`${path}.resolution`, '仅豆包 Seedance 2.5 视频支持分辨率。');
    result.resolution = choice(raw.resolution, ['720p', '1080p'], `${path}.resolution`);
  }
  if (raw.generationMode !== undefined) {
    result.generationMode = choice(raw.generationMode, ['chat', 'canvas'], `${path}.generationMode`);
    if (result.generationMode === 'canvas' && platform !== 'doubao') fail(`${path}.generationMode`, '画布发布目标仅支持豆包。');
  }
  // The original v2 schema only serializes the following fields when mode exists.
  if (raw.mode !== undefined) {
    result.mode = choice(raw.mode, ['image', 'text', 'video'], `${path}.mode`);
    result.channelModel = string(raw.channelModel || '', 200, `${path}.channelModel`, ctx);
    result.count = number(raw.count ?? 1, `${path}.count`, 1, 4);
    if (!Number.isInteger(result.count)) fail(`${path}.count`, '次数必须是整数。');
    result.quality = choice(raw.quality || 'auto', ['auto', 'low', 'medium', 'high'], `${path}.quality`);
    result.imageRatio = choice(raw.imageRatio || '1:1', ['1:1', '16:9', '9:16'], `${path}.imageRatio`);
    result.reasoning = choice(raw.reasoning || 'auto', ['auto', 'none', 'low', 'medium', 'high'], `${path}.reasoning`);
    for (const key of ['imageCount', 'textCount']) if (raw[key] !== undefined) {
      if (!Number.isInteger(raw[key]) || raw[key] < 1 || raw[key] > 4) fail(`${path}.${key}`, '次数必须为 1–4 的整数。');
      result[key] = raw[key];
    }
  }
  return result;
}

function node(value, path, ctx) {
  const raw = record(value, path);
  const result = { id: identifier(raw.id, `${path}.id`, ctx), type: raw.type, title: string(raw.title, 120, `${path}.title`, ctx), x: number(raw.x, `${path}.x`), y: number(raw.y, `${path}.y`), width: number(raw.width, `${path}.width`, 120, 4000), height: number(raw.height, `${path}.height`, 100, 4000) };
  if (raw.type === 'text') {
    result.text = string(raw.text, FORMAT_LIMITS.text, `${path}.text`, ctx);
    if (raw.fontSize !== undefined) result.fontSize = number(raw.fontSize, `${path}.fontSize`, 12, 64);
  } else if (MEDIA_TYPES.has(raw.type)) {
    result.source = raw.source ? source(raw.source, `${path}.source`, ctx) : null;
    if (raw.generation && ['image', 'video'].includes(raw.type)) {
      result.generation = configuration(raw.generation, `${path}.generation`, ctx);
      if ((result.generation.mode || 'video') !== raw.type) fail(`${path}.generation.mode`, '节点与生成模式不匹配。');
      if (raw.job) result.job = job(raw.job, `${path}.job`, ctx);
    }
  } else if (raw.type === 'config') {
    result.config = configuration(raw.config, `${path}.config`, ctx);
    if (raw.job) result.job = job(raw.job, `${path}.job`, ctx);
  } else if (raw.type === 'account') {
    result.accountId = string(raw.accountId || '', 200, `${path}.accountId`, ctx);
  } else if (raw.type === 'group') {
    result.members = [...new Set(array(raw.members, FORMAT_LIMITS.nodes, `${path}.members`).map((id, i) => string(id, 80, `${path}.members[${i}]`, ctx)))];
  } else fail(`${path}.type`, '节点类型无效。');
  return result;
}

function canvas(value, path, ctx) {
  const raw = record(value, path);
  if (raw.version !== 2) fail(`${path}.version`, '仅支持画布版本 2。');
  const id = identifier(raw.id, `${path}.id`, ctx);
  const title = string(raw.title, 120, `${path}.title`, ctx);
  if (!title.trim()) fail(`${path}.title`, '画布名称不能为空。');
  const viewport = record(raw.viewport, `${path}.viewport`);
  const normalizedViewport = { x: number(viewport.x, `${path}.viewport.x`), y: number(viewport.y, `${path}.viewport.y`), zoom: number(viewport.zoom, `${path}.viewport.zoom`, 0.1, 3) };
  const nodes = array(raw.nodes, FORMAT_LIMITS.nodes, `${path}.nodes`).map((item, i) => node(item, `${path}.nodes[${i}]`, ctx));
  const nodesById = new Map(nodes.map(item => [item.id, item]));
  if (nodesById.size !== nodes.length) fail(`${path}.nodes`, '节点标识重复。');
  for (const item of nodes) if (item.type === 'group') for (const member of item.members) {
    if (!nodesById.has(member) || nodesById.get(member).type === 'group') fail(`${path}.nodes`, '分组成员不存在或为嵌套组。');
  }
  const ids = new Set(); const pairs = new Set();
  const outgoing = new Map(nodes.map(item => [item.id, []]));
  const indegree = new Map(nodes.map(item => [item.id, 0]));
  const edges = array(raw.edges, FORMAT_LIMITS.edges, `${path}.edges`).map((item, i) => {
    const edgePath = `${path}.edges[${i}]`; record(item, edgePath);
    const result = { id: identifier(item.id, `${edgePath}.id`, ctx), from: string(item.from, 80, `${edgePath}.from`, ctx), to: string(item.to, 80, `${edgePath}.to`, ctx) };
    const key = JSON.stringify([result.from, result.to]);
    if (ids.has(result.id) || pairs.has(key)) fail(edgePath, '连线标识或端点重复。');
    if (result.from === result.to || !nodesById.has(result.from) || !nodesById.has(result.to)) fail(edgePath, '连线端点不存在或引用自身。');
    ids.add(result.id); pairs.add(key); outgoing.get(result.from).push(result.to); indegree.set(result.to, indegree.get(result.to) + 1);
    return result;
  });
  // Iterative topological validation avoids recursive stack limits on long DAGs.
  const queue = nodes.filter(item => indegree.get(item.id) === 0).map(item => item.id);
  for (let cursor = 0; cursor < queue.length; cursor++) for (const target of outgoing.get(queue[cursor])) {
    indegree.set(target, indegree.get(target) - 1); if (indegree.get(target) === 0) queue.push(target);
  }
  if (queue.length !== nodes.length) fail(`${path}.edges`, '节点不能形成循环引用。');
  return { version: 2, id, title, viewport: normalizedViewport, nodes, edges };
}

function appearance(value, path) {
  const raw = record(value || { theme: 'dark', grid: 'lines' }, path);
  return { theme: choice(raw.theme, ['dark', 'light'], `${path}.theme`), grid: choice(raw.grid, ['lines', 'dots', 'none'], `${path}.grid`) };
}

function workspace(value, path, ctx) {
  const raw = record(value, path);
  if (raw.version !== 2) fail(`${path}.version`, '仅支持工作区版本 2。');
  const canvases = array(raw.canvases, FORMAT_LIMITS.canvases, `${path}.canvases`, 1).map((item, i) => canvas(item, `${path}.canvases[${i}]`, ctx));
  const canvasIds = new Set(canvases.map(item => item.id));
  if (canvasIds.size !== canvases.length || !canvasIds.has(raw.activeId)) fail(`${path}.activeId`, '画布标识重复或当前画布不存在。');
  const folders = raw.folders === undefined ? undefined : array(raw.folders, FORMAT_LIMITS.folders, `${path}.folders`).map((item, i) => {
    const folderPath = `${path}.folders[${i}]`; record(item, folderPath);
    const result = { id: identifier(item.id, `${folderPath}.id`, ctx), title: string(item.title, 120, `${folderPath}.title`, ctx) };
    if (!result.title.trim()) fail(`${folderPath}.title`, '文件夹名称不能为空。');
    return result;
  });
  const folderIds = new Set((folders || []).map(item => item.id));
  if (folderIds.size !== (folders || []).length) fail(`${path}.folders`, '文件夹标识重复。');
  const assets = array(raw.assets, FORMAT_LIMITS.assets, `${path}.assets`).map((item, i) => {
    const assetPath = `${path}.assets[${i}]`; const result = node(item, assetPath, ctx);
    if (!['text', ...MEDIA_TYPES].includes(result.type)) fail(`${assetPath}.type`, '资产仅支持文本、图片、视频、音频。');
    if (item.folderId) {
      if (!folderIds.has(item.folderId)) fail(`${assetPath}.folderId`, '资产文件夹引用不存在。');
      result.folderId = string(item.folderId, 80, `${assetPath}.folderId`, ctx);
    }
    return result;
  });
  if (new Set(assets.map(item => item.id)).size !== assets.length) fail(`${path}.assets`, '资产标识重复。');
  return { version: 2, activeId: raw.activeId, canvases, assets, appearance: appearance(raw.appearance, `${path}.appearance`), ...(folders === undefined ? {} : { folders }) };
}

export function validateOriginalCanvas(value) { return canvas(value, '$', context()); }
export function validateOriginalWorkspace(value) { return workspace(value, '$', context()); }

function decode(input) {
  if (typeof input === 'string' || input instanceof Uint8Array) {
    if ((typeof input === 'string' ? encoder.encode(input).byteLength : input.byteLength) > FORMAT_LIMITS.bytes) fail('$', '画布文件超过 32 MiB 限制。');
    let text;
    try { text = typeof input === 'string' ? input : new TextDecoder('utf-8', { fatal: true }).decode(input); } catch { fail('$', '画布文件必须为 UTF-8 文本。'); }
    try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch { fail('$', '画布文件不是有效 JSON。'); }
  }
  return record(input, '$');
}

/** Annotate resources for the consumer without altering an original URL's syntax. */
function loadingRestrictions(canvases, assets) {
  const result = [];
  function inspect(value, path) {
    if (!value) return;
    const parsed = new URL(value); const reasons = [];
    if (parsed.username || parsed.password) reasons.push('credentials-in-url');
    if (parsed.protocol === 'file:') reasons.push((parsed.hostname && parsed.hostname !== 'localhost') || /^\/{2}/.test(parsed.pathname) ? 'remote-file-url' : 'local-file-url');
    if (/[\u0000-\u0020\u007f]/.test(value)) reasons.push('control-or-space-in-url');
    if (reasons.length) result.push({ path, reason: reasons.join(','), requiresApproval: true, unsupportedForLoading: true });
  }
  function inspectNodes(nodes, path) { nodes.forEach((item, i) => { if (item.source) { inspect(item.source.url, `${path}[${i}].source.url`); inspect(item.source.preview, `${path}[${i}].source.preview`); } }); }
  canvases.forEach((item, i) => inspectNodes(item.nodes, `canvases[${i}].nodes`)); inspectNodes(assets, 'assets');
  return result;
}

/** Parse uploaded JSON as data only; all returned nodes have been validated. */
export function parseCanvasFile(input, { format = 'auto' } = {}) {
  choice(format, ['auto', 'manager-canvas', 'canvas', 'workspace'], '$.format');
  const raw = record(decode(input), '$');
  const detected = raw.format === 'manager-canvas' ? 'manager-canvas' : Object.hasOwn(raw, 'canvases') ? 'workspace' : 'canvas';
  if (format !== 'auto' && format !== detected) fail('$.format', '文件与指定格式不一致。');
  let normalized;
  if (detected === 'workspace') normalized = validateOriginalWorkspace(raw);
  else {
    const single = validateOriginalCanvas(detected === 'manager-canvas' ? raw.canvas : raw);
    normalized = { version: 2, activeId: single.id, canvases: [single], assets: [], appearance: { theme: 'dark', grid: 'lines' } };
  }
  return { format: detected, ...normalized, loadingRestrictions: loadingRestrictions(normalized.canvases, normalized.assets) };
}

function encode(value, asString) {
  const serialized = JSON.stringify(value, null, 2) + (asString ? '\n' : '');
  if (encoder.encode(serialized).byteLength > FORMAT_LIMITS.bytes) fail('$', '画布文件超过 32 MiB 限制。');
  return asString ? serialized : value;
}

/** Produce the original single-canvas wrapper without side effects or file access. */
export function encodeOriginalCanvas(value, { asString = false } = {}) {
  return encode({ format: 'manager-canvas', canvas: validateOriginalCanvas(value) }, asString);
}

/** Produce a bare v2 workspace, preserving assets, folders and active selection. */
export function encodeOriginalWorkspace(value, { asString = false } = {}) {
  return encode(validateOriginalWorkspace(value), asString);
}
