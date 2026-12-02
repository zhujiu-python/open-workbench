import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import {
  CanvasFormatError,
  parseCanvasFile,
  encodeOriginalCanvas,
  encodeOriginalWorkspace,
  validateOriginalCanvas,
  validateOriginalWorkspace,
} from '../server/canvas-formats.mjs';

// These literal records are synthetic. No fixture contains a real account,
// channel, user file, generated result, or credential from the reference app.
const IMAGE_CONFIG = {
  platform: 'doubao', model: 'seedance2.0fast', duration: 15, ratio: '16:9',
  prompt: '@{text-local} painted in blue', accountId: '', mode: 'image',
  channelModel: 'fixture-image-model', count: 4, quality: 'high',
  imageRatio: '9:16', reasoning: 'auto', imageCount: 4, textCount: 1,
};
const VIDEO_CONFIG = {
  platform: 'doubao', model: 'seedance2.5', duration: 30, ratio: '9:16',
  prompt: 'Synthetic camera move', accountId: 'fixture-account', mode: 'video',
  channelModel: '', count: 1, quality: 'auto', imageRatio: '1:1',
  reasoning: 'auto', resolution: '1080p', generationMode: 'canvas',
};
const JOB = { requestId: 'fixture-request', taskId: 'fixture-task', phase: 'succeeded', resultNodeId: 'image-local' };
const CANVAS_LITERAL = {
  version: 2, id: 'canvas-local', title: '合成文件兼容画布',
  viewport: { x: -12.5, y: 40, zoom: 0.75 },
  nodes: [
    { id: 'text-local', type: 'text', title: '合成文本', x: 0, y: 20, width: 340, height: 240, text: 'A local synthetic prompt.', fontSize: 14 },
    { id: 'image-local', type: 'image', title: '合成图片', x: 420, y: 20, width: 340, height: 240, source: { url: 'file:///C:/synthetic-unread/fixture.png', preview: '', resourceId: 'fixture-image' }, generation: IMAGE_CONFIG, job: JOB },
    { id: 'video-local', type: 'video', title: '合成视频', x: 840, y: 20, width: 340, height: 240, source: { url: 'https://media.invalid/fixture.mp4', preview: 'https://media.invalid/preview.png', resourceId: 'fixture-video' }, generation: VIDEO_CONFIG, job: { ...JOB, resultNodeId: 'video-local' } },
    { id: 'audio-local', type: 'audio', title: '合成音频', x: 0, y: 320, width: 340, height: 150, source: { url: 'https://media.invalid/fixture.wav', preview: '', resourceId: '' } },
    { id: 'config-local', type: 'config', title: '合成配置', x: 420, y: 320, width: 340, height: 240, config: VIDEO_CONFIG, job: JOB },
    { id: 'account-local', type: 'account', title: '合成账号引用', x: 840, y: 320, width: 340, height: 150, accountId: 'fixture-account' },
    { id: 'group-local', type: 'group', title: '合成组', x: -24, y: -26, width: 808, height: 310, members: ['text-local', 'image-local'] },
  ],
  edges: [
    { id: 'edge-text-image', from: 'text-local', to: 'image-local' },
    { id: 'edge-account-config', from: 'account-local', to: 'config-local' },
    { id: 'edge-text-config', from: 'text-local', to: 'config-local' },
  ],
};

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
freeze(CANVAS_LITERAL);
const canvas = () => structuredClone(CANVAS_LITERAL);
const textNode = (id, fields = {}) => ({ id, type: 'text', title: 'Synthetic text', x: 0, y: 0, width: 340, height: 240, text: 'fixture', ...fields });
const smallCanvas = (fields = {}) => ({ version: 2, id: 'synthetic', title: 'Synthetic', viewport: { x: 0, y: 0, zoom: 1 }, nodes: [textNode('n1'), textNode('n2')], edges: [], ...fields });
const configCanvas = (config = {}, type = 'config') => smallCanvas({ nodes: [{ id: 'config', type, title: 'Synthetic config', x: 0, y: 0, width: 340, height: 240, ...(type === 'config' ? { config: { platform: 'doubao', model: 'seedance2.0fast', duration: 15, ratio: '16:9', ...config } } : { source: null, generation: { platform: 'doubao', model: 'seedance2.0fast', duration: 15, ratio: '16:9', ...config } }) }] });
const workspace = () => ({
  version: 2, activeId: 'canvas-local', canvases: [canvas()],
  assets: [
    { ...textNode('asset-text'), folderId: 'folder-local' },
    { id: 'asset-image', type: 'image', title: 'Synthetic asset', x: 0, y: 0, width: 340, height: 240, source: { url: 'file:///C:/synthetic-unread/asset.png', preview: '', resourceId: '' } },
  ],
  folders: [{ id: 'folder-local', title: 'Synthetic folder' }],
  appearance: { theme: 'light', grid: 'dots' },
});

function rejectsFormat(fn) {
  assert.throws(fn, error => error instanceof CanvasFormatError && error.code === 'INVALID_CANVAS_FILE' && typeof error.path === 'string');
}

test('canvas formats: literal all-type fixture survives wrapper, bare, bytes, and JSON roundtrips', () => {
  const expected = canvas();
  const wrapper = encodeOriginalCanvas(CANVAS_LITERAL);
  assert.deepEqual(wrapper, { format: 'manager-canvas', canvas: expected });
  assert.notEqual(wrapper.canvas, CANVAS_LITERAL);
  for (const input of [wrapper, JSON.stringify(wrapper), Buffer.from(JSON.stringify(wrapper)), new TextEncoder().encode(JSON.stringify(wrapper))]) {
    const result = parseCanvasFile(input);
    assert.equal(result.format, 'manager-canvas');
    assert.equal(result.version, 2);
    assert.deepEqual(result.canvases, [expected]);
    assert.deepEqual(result.assets, []);
    assert.deepEqual(result.appearance, { theme: 'dark', grid: 'lines' });
    assert.ok(Array.isArray(result.loadingRestrictions));
  }
  const bare = parseCanvasFile(CANVAS_LITERAL, { format: 'canvas' });
  assert.equal(bare.format, 'canvas');
  assert.deepEqual(bare.canvases[0], expected);
  const encoded = encodeOriginalCanvas(expected, { asString: true });
  assert.equal(typeof encoded, 'string');
  assert.deepEqual(JSON.parse(encoded), wrapper);
  assert.deepEqual(validateOriginalCanvas(CANVAS_LITERAL), expected);
});

test('canvas formats: workspace preserves assets, folders, active canvas, and appearance', () => {
  const fixture = workspace();
  const before = structuredClone(fixture);
  const result = parseCanvasFile(fixture, { format: 'workspace' });
  assert.equal(result.format, 'workspace');
  assert.deepEqual(result.canvases, fixture.canvases);
  assert.deepEqual(result.assets, fixture.assets);
  assert.deepEqual(result.folders, fixture.folders);
  assert.deepEqual(result.appearance, fixture.appearance);
  assert.deepEqual(encodeOriginalWorkspace(fixture), before);
  assert.deepEqual(JSON.parse(encodeOriginalWorkspace(fixture, { asString: true })), before);
  assert.deepEqual(validateOriginalWorkspace(fixture), before);
  assert.deepEqual(fixture, before);
  const noFolders = { version: 2, activeId: 'synthetic', canvases: [smallCanvas()], assets: [] };
  const normalized = validateOriginalWorkspace(noFolders);
  assert.equal(Object.hasOwn(normalized, 'folders'), false);
  assert.deepEqual(normalized.appearance, { theme: 'dark', grid: 'lines' });
});

test('canvas formats: generation failure message survives export/reload with legacy jobs unchanged', () => {
  const fixture = canvas();
  fixture.nodes[2].job = { ...fixture.nodes[2].job, phase: 'failed', message: '指定模型选项无法唯一识别，尚未提交生成。' };
  const restored = parseCanvasFile(encodeOriginalCanvas(fixture, { asString: true })).canvases[0];
  assert.deepEqual(restored.nodes[2].job, fixture.nodes[2].job);
  assert.equal(Object.hasOwn(restored.nodes[1].job, 'message'), false);
  for (const message of [null, 5, {}, 'x'.repeat(1001)]) {
    const invalid = canvas();
    invalid.nodes[2].job.message = message;
    rejectsFormat(() => validateOriginalCanvas(invalid));
  }
});

test('canvas formats: validation creates detached known-field records and retains original text/source/job data', () => {
  const fixture = canvas();
  fixture.unknown = { arbitrary: 'discard' };
  fixture.nodes[0].unknown = 'discard';
  fixture.nodes[1].source.unknown = 'discard';
  fixture.nodes[4].config.unknown = 'discard';
  const before = structuredClone(fixture);
  const normalized = validateOriginalCanvas(fixture);
  assert.deepEqual(normalized, CANVAS_LITERAL);
  assert.deepEqual(fixture, before);
  normalized.nodes[0].text = 'changed output only';
  normalized.nodes[1].source.url = 'https://media.invalid/changed.png';
  normalized.nodes[4].job.phase = 'changed';
  assert.deepEqual(fixture, before);
  assert.equal(validateOriginalCanvas(configCanvas({ mode: 'text' })).nodes[0].config.count, 1);
  assert.equal(validateOriginalCanvas(configCanvas({ mode: 'text' })).nodes[0].config.reasoning, 'auto');
});

test('canvas formats: geometric limits and non-UUID reference IDs match original numeric bounds', () => {
  const edge = smallCanvas({ id: 'x'.repeat(80), title: 't'.repeat(120), viewport: { x: -1e12, y: 1e12, zoom: 0.1 }, nodes: [textNode('n'.repeat(80), { x: 1e12, y: -1e12, width: 120, height: 100, fontSize: 12, text: 't'.repeat(10000) })] });
  assert.equal(validateOriginalCanvas(edge).nodes[0].fontSize, 12);
  edge.viewport.zoom = 3;
  Object.assign(edge.nodes[0], { width: 4000, height: 4000, fontSize: 64 });
  assert.equal(validateOriginalCanvas(edge).viewport.zoom, 3);
  for (const patch of [{ x: Infinity }, { y: NaN }, { x: 1e12 + 1 }, { width: 119 }, { height: 99 }, { width: 4001 }, { height: 4001 }, { fontSize: 11 }, { fontSize: 65 }, { text: 't'.repeat(10001) }, { id: '' }, { id: 'n'.repeat(81) }]) {
    const invalid = smallCanvas(); Object.assign(invalid.nodes[0], patch); rejectsFormat(() => validateOriginalCanvas(invalid));
  }
  for (const zoom of [0.099, 3.001, Infinity, NaN]) rejectsFormat(() => validateOriginalCanvas(smallCanvas({ viewport: { x: 0, y: 0, zoom } })));
});

test('canvas formats: graph validation rejects partial, duplicate, self, cyclic, and nested-group records', () => {
  const edge = { id: 'edge', from: 'n1', to: 'n2' };
  const invalids = [
    smallCanvas({ nodes: [textNode('n1'), textNode('n1')] }),
    smallCanvas({ edges: [{ ...edge, from: 'missing' }] }),
    smallCanvas({ edges: [{ ...edge, to: 'n1' }] }),
    smallCanvas({ edges: [edge, { ...edge, id: 'other' }] }),
    smallCanvas({ edges: [edge, { id: 'edge', from: 'n2', to: 'n1' }] }),
    smallCanvas({ edges: [edge, { id: 'reverse', from: 'n2', to: 'n1' }] }),
    smallCanvas({ nodes: [textNode('n1'), { ...textNode('group'), type: 'group', members: ['missing'] }] }),
    smallCanvas({ nodes: [{ ...textNode('group'), type: 'group', members: ['group'] }] }),
    smallCanvas({ nodes: [{ ...textNode('g1'), type: 'group', members: [] }, { ...textNode('g2'), type: 'group', members: ['g1'] }] }),
  ];
  invalids.forEach(value => rejectsFormat(() => validateOriginalCanvas(value)));
  // The original protocol permits shared non-group members and deduplicates a
  // group's members. Do not silently impose the candidate board's stricter rule.
  const shared = smallCanvas({ nodes: [textNode('n1'), { ...textNode('g1'), type: 'group', members: ['n1', 'n1'] }, { ...textNode('g2'), type: 'group', members: ['n1'] }] });
  assert.deepEqual(validateOriginalCanvas(shared).nodes[1].members, ['n1']);
  const nodes = Array.from({ length: 1000 }, (_, index) => textNode(`node-${index}`));
  const edges = nodes.slice(1).map((item, index) => ({ id: `edge-${index}`, from: nodes[index].id, to: item.id }));
  assert.equal(validateOriginalCanvas(smallCanvas({ nodes, edges })).nodes.length, 1000);
  rejectsFormat(() => validateOriginalCanvas(smallCanvas({ nodes: [...nodes, textNode('overflow')] })));
  rejectsFormat(() => validateOriginalCanvas(smallCanvas({ edges: Array.from({ length: 3001 }, (_, index) => ({ ...edge, id: `edge-${index}` })) })));
});

test('canvas formats: generation mode, platform, model, duration, and resolution combinations are enforced', () => {
  for (const config of [
    { platform: 'dola', model: 'dreamina-seedance2.5', duration: 30 },
    { model: 'seedance2.5', duration: 30, resolution: '720p' },
    { model: 'seedance2.5-flash', duration: 30 },
    { mode: 'image', count: 4, quality: 'high', imageRatio: '9:16', reasoning: 'none', imageCount: 1, textCount: 4 },
    { mode: 'text', count: 1, generationMode: 'chat' },
  ]) assert.ok(validateOriginalCanvas(configCanvas(config)));
  for (const config of [
    { platform: 'unknown' }, { model: 'unknown' }, { duration: 6 }, { ratio: '1:1' },
    { model: 'dreamina-seedance2.5' }, { platform: 'dola', model: 'seedance2.5' },
    { duration: 30 }, { resolution: '1080p' }, { model: 'seedance2.5-flash', resolution: '720p' },
    { model: 'seedance2.5', resolution: '4k' }, { model: 'seedance2.5', resolution: '720p', mode: 'image' },
    { platform: 'dola', generationMode: 'canvas' }, { generationMode: 'unknown' },
    { mode: 'unknown' }, { mode: 'text', count: 0 }, { mode: 'image', count: 5 }, { mode: 'image', count: 1.5 },
    { mode: 'image', quality: 'ultra' }, { mode: 'image', imageRatio: '4:3' }, { mode: 'text', reasoning: 'max' },
    { mode: 'text', imageCount: 0 }, { mode: 'text', textCount: 5 },
  ]) rejectsFormat(() => validateOriginalCanvas(configCanvas(config)));
  rejectsFormat(() => validateOriginalCanvas(configCanvas({ mode: 'text' }, 'image')));
  rejectsFormat(() => validateOriginalCanvas(configCanvas({ mode: 'image' }, 'video')));
  assert.equal(validateOriginalCanvas(configCanvas({ mode: 'image' }, 'image')).nodes[0].generation.mode, 'image');
  assert.equal(validateOriginalCanvas(configCanvas({}, 'video')).nodes[0].generation.mode, undefined);
});

test('canvas formats: workspace validates complete references, folder records, asset types, and collection limits', () => {
  const invalids = [];
  let value = workspace(); value.activeId = 'missing'; invalids.push(value);
  value = workspace(); value.canvases.push(canvas()); invalids.push(value);
  value = workspace(); value.assets[0].folderId = 'missing'; invalids.push(value);
  value = workspace(); value.folders.push({ ...value.folders[0] }); invalids.push(value);
  value = workspace(); value.folders[0].title = ' '; invalids.push(value);
  value = workspace(); value.assets.push({ ...value.assets[0] }); invalids.push(value);
  value = workspace(); value.assets = [canvas().nodes.find(node => node.type === 'config')]; invalids.push(value);
  value = workspace(); value.appearance = { theme: 'sepia', grid: 'dots' }; invalids.push(value);
  value = workspace(); value.appearance.grid = 'diagonal'; invalids.push(value);
  value = workspace(); value.canvases = []; invalids.push(value);
  invalids.forEach(item => rejectsFormat(() => validateOriginalWorkspace(item)));
  const maximum = {
    version: 2, activeId: 'canvas-0',
    canvases: Array.from({ length: 30 }, (_, index) => smallCanvas({ id: `canvas-${index}`, nodes: [] })),
    assets: Array.from({ length: 500 }, (_, index) => textNode(`asset-${index}`)),
    folders: Array.from({ length: 100 }, (_, index) => ({ id: `folder-${index}`, title: `Folder ${index}` })),
  };
  assert.equal(validateOriginalWorkspace(maximum).assets.length, 500);
  for (const [key, extra] of [['canvases', smallCanvas({ id: 'overflow' })], ['assets', textNode('overflow')], ['folders', { id: 'overflow', title: 'Overflow' }]]) {
    const overflow = structuredClone(maximum); overflow[key].push(extra); rejectsFormat(() => validateOriginalWorkspace(overflow));
  }
});

test('canvas formats: unsupported protocols fail while file/userinfo/UNC strings are retained with non-executing restrictions', () => {
  const withURL = url => smallCanvas({ nodes: [{ id: 'media', type: 'image', title: 'Synthetic media', x: 0, y: 0, width: 340, height: 240, source: { url, preview: '', resourceId: '' } }] });
  for (const url of ['javascript:alert(1)', 'data:image/png;base64,AA==', 'ftp://media.invalid/a.png', '/relative.png', 'not a URL']) rejectsFormat(() => parseCanvasFile(withURL(url)));
  for (const url of [
    'file:///C:/synthetic-unread/not-present.png',
    'file://fixture-host/synthetic/not-present.png',
    'https://fixture-user:fixture-password@media.invalid/not-present.png',
    'https://media.invalid/line\nbreak.png',
  ]) {
    const result = parseCanvasFile(withURL(url));
    assert.equal(result.canvases[0].nodes[0].source.url, url);
    assert.ok(result.loadingRestrictions.length > 0);
    for (const restriction of result.loadingRestrictions) {
      assert.equal(restriction.requiresApproval, true);
      assert.equal(restriction.unsupportedForLoading, true);
      assert.equal(typeof restriction.path, 'string');
      assert.equal(typeof restriction.reason, 'string');
    }
    const warningText = JSON.stringify(result.loadingRestrictions);
    assert.equal(warningText.includes(url), false);
    assert.equal(warningText.includes('fixture-password'), false);
    assert.deepEqual(validateOriginalCanvas(withURL(url)), withURL(url));
  }
});

test('canvas formats: malformed, oversized, wrong-version, and forced-format input fail without echoing contents', () => {
  for (const input of [null, [], true, 4, '', '{', '{"fixture-secret":', { version: 1 }, { format: 'manager-canvas' }, { format: 'manager-canvas', canvas: { version: 999 } }, Buffer.from([0xc0, 0xaf])]) rejectsFormat(() => parseCanvasFile(input));
  rejectsFormat(() => parseCanvasFile(' '.repeat(32 * 1024 * 1024 + 1)));
  rejectsFormat(() => parseCanvasFile(canvas(), { format: 'workspace' }));
  rejectsFormat(() => parseCanvasFile(workspace(), { format: 'canvas' }));
  rejectsFormat(() => parseCanvasFile(canvas(), { format: 'unknown' }));
  assert.throws(() => parseCanvasFile('{"fixture-secret":'), error => !error.message.includes('fixture-secret'));
});

async function loadReferenceOracle(t) {
  // This is the already inspected UMD data model, loaded into a sandbox without
  // require, process, filesystem, DOM, or network APIs. It never starts the app.
  const sourceURL = new URL('../../逆向_豆包管理器/app_asar/renderer/canvas-model.js', import.meta.url);
  let source;
  try { source = await readFile(sourceURL, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') { t.skip('Reference pure-data model is absent; literal fixture tests still run.'); return null; } throw error; }
  // URL is a parser constructor; exposing it supplies no fetch/file capability.
  const sandbox = vm.createContext({ module: { exports: {} }, URL });
  new vm.Script(source, { filename: 'reference-canvas-model.js' }).runInContext(sandbox, { timeout: 1000 });
  const oracle = sandbox.module.exports;
  assert.equal(typeof oracle.validateCanvas, 'function');
  assert.equal(typeof oracle.validateWorkspace, 'function');
  return oracle;
}
const realmJSON = value => JSON.parse(JSON.stringify(value));

test('canvas formats: independent canonical results match optional original pure-data oracle on synthetic inputs', async t => {
  const oracle = await loadReferenceOracle(t); if (!oracle) return;
  const positiveCanvases = [canvas(), smallCanvas(), configCanvas({ mode: 'text' }), configCanvas({ platform: 'dola', model: 'dreamina-seedance2.5', duration: 30 }), configCanvas({ mode: 'image' }, 'image'), configCanvas({}, 'video')];
  const nullMedia = smallCanvas({ nodes: [{ ...textNode('audio'), type: 'audio', source: null }] }); positiveCanvases.push(nullMedia);
  const shared = smallCanvas({ nodes: [textNode('n1'), { ...textNode('g1'), type: 'group', members: ['n1', 'n1'] }, { ...textNode('g2'), type: 'group', members: ['n1'] }] }); positiveCanvases.push(shared);
  for (const value of positiveCanvases) assert.deepEqual(validateOriginalCanvas(value), realmJSON(oracle.validateCanvas(value)));
  for (const value of [workspace(), { version: 2, activeId: 'synthetic', canvases: [smallCanvas()], assets: [] }]) assert.deepEqual(validateOriginalWorkspace(value), realmJSON(oracle.validateWorkspace(value)));
  const invalidCanvases = [
    smallCanvas({ nodes: [textNode('n1'), textNode('n1')] }),
    smallCanvas({ edges: [{ id: 'self', from: 'n1', to: 'n1' }] }),
    smallCanvas({ edges: [{ id: 'a', from: 'n1', to: 'n2' }, { id: 'b', from: 'n2', to: 'n1' }] }),
    smallCanvas({ nodes: [textNode('n1', { width: 119 })] }),
    configCanvas({ duration: 30 }), configCanvas({ model: 'dreamina-seedance2.5' }), configCanvas({ mode: 'text', count: 5 }),
    configCanvas({ mode: 'text' }, 'image'),
  ];
  for (const value of invalidCanvases) { assert.throws(() => oracle.validateCanvas(value)); rejectsFormat(() => validateOriginalCanvas(value)); }
  const malformedWorkspace = workspace(); malformedWorkspace.assets[0].folderId = 'absent';
  assert.throws(() => oracle.validateWorkspace(malformedWorkspace));
  rejectsFormat(() => validateOriginalWorkspace(malformedWorkspace));
});
