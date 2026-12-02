import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasChannelClient, CanvasAPIError } from '../public/board-channel.js';

const coords = { canvasId: 'synthetic-canvas', nodeId: 'synthetic-node', requestId: 'synthetic-request' };
const response = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value });

test('board channel: public configuration filters secrets and empty key only preserves the same URL', async () => {
  const calls = []; const client = createCanvasChannelClient({ fetch: async (url, options) => { calls.push({ url, ...options }); if (options.method === 'POST' && JSON.parse(options.body).url !== 'https://synthetic.invalid/v1' && !JSON.parse(options.body).apiKey) return response({ error: '更换服务地址时请重新填写 API Key。' }, 400); return response({ url: 'https://synthetic.invalid/v1', imageModel: 'synthetic-image', textModel: 'synthetic-text', configured: true, apiKey: 'never-return-this', encryptedKey: 'never-return-this-either' }); } });
  const view = await client.getChannel(); assert.deepEqual(Object.keys(view).sort(), ['configured', 'imageModel', 'textModel', 'url']); assert.equal(JSON.stringify(view).includes('never-return'), false);
  await client.saveChannel({ ...view, apiKey: '' }); assert.equal(JSON.parse(calls[1].body).apiKey, '');
  await assert.rejects(client.saveChannel({ ...view, url: 'https://another-synthetic.invalid/v1', apiKey: '' }), error => error instanceof CanvasAPIError && error.status === 400 && error.definitive);
  assert.equal(calls.length, 3);
});

test('board channel: one explicit submit, transport ambiguity becomes unknown, queries never resubmit', async () => {
  const calls = []; let first = true;
  const client = createCanvasChannelClient({ fetch: async (url, options) => { calls.push({ url, ...options }); if (first) { first = false; throw Error('synthetic transport interruption'); } return response({ taskId: 'synthetic-job', status: 'queued' }); } });
  const result = await client.generationAdapter.submit({ ...coords, kind: 'text', prompt: 'Synthetic only.', apiKey: 'must-not-be-forwarded' });
  assert.equal(result.status, 'unknown'); assert.equal(result.uncertain, true); assert.equal(result.taskId, ''); assert.equal(calls.length, 1); assert.equal(JSON.parse(calls[0].body).apiKey, undefined);
  const recovered = await client.generationAdapter.status({ ...coords, kind: 'text' }); assert.equal(recovered.taskId, 'synthetic-job'); assert.equal(recovered.status, 'queued'); assert.equal(calls.length, 2); assert.equal(calls[1].method, 'GET'); assert.match(calls[1].url, /by-request\?/); assert.ok(calls[1].url.includes('requestId=synthetic-request')); assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});

test('board channel: only explicit 400/409 submission rejection is definitive', async () => {
  for (const status of [400, 409]) { const client = createCanvasChannelClient({ fetch: async () => response({ error: 'Synthetic definite rejection' }, status) }); await assert.rejects(client.generationAdapter.submit({ ...coords, kind: 'video' }), error => error.definitive && error.status === status); }
  for (const status of [404, 500, 503]) { const client = createCanvasChannelClient({ fetch: async () => response({ error: 'Synthetic unavailable response' }, status) }); assert.equal((await client.generationAdapter.submit({ ...coords, kind: 'image' })).status, 'unknown'); }
});

test('board channel: successful submission and status only expose result data and use coordinate queries', async () => {
  const calls = []; const client = createCanvasChannelClient({ fetch: async (url, options) => { calls.push({ url, ...options }); return response({ id: 'job/with space', status: options.method === 'POST' ? 'queued' : 'succeeded', apiKey: 'not-exposed', results: [{ type: 'image', source: { url: 'file:///C:/synthetic-only/result.png', resourceId: 'synthetic-asset' }, hiddenKey: 'not-exposed' }] }); } });
  const queued = await client.generationAdapter.submit({ ...coords, kind: 'image', prompt: 'synthetic', channelModel: 'model' }); assert.equal(queued.taskId, 'job/with space');
  const done = await client.generationAdapter.status({ ...coords, taskId: queued.taskId, kind: 'image' }); assert.equal(done.status, 'succeeded'); assert.equal(done.results[0].source.resourceId, 'synthetic-asset'); assert.equal(JSON.stringify(done).includes('not-exposed'), false); assert.match(calls[1].url, /job%2Fwith%20space\?/); assert.equal(calls[1].method, 'GET');
});

test('board channel: cancellation resolves an unknown task id without creating any new generation', async () => {
  const calls = []; const client = createCanvasChannelClient({ fetch: async (url, options) => { calls.push({ url, ...options }); return response(options.method === 'GET' ? { taskId: 'found-job', status: 'running' } : { status: 'cancelled' }); } });
  const result = await client.generationAdapter.cancel(coords); assert.equal(result.stoppedReceiving, true); assert.equal(result.taskId, 'found-job'); assert.equal(calls[0].method, 'GET'); assert.match(calls[1].url, /found-job\/cancel$/); assert.deepEqual(JSON.parse(calls[1].body), coords); assert.equal(calls.some(c => c.url === '/api/canvas/generations'), false);
});

test('board channel: unknown cancellation stays unresolved and invalid coordinates cause no network call', async () => {
  let count = 0; const client = createCanvasChannelClient({ fetch: async () => { count++; return response({ error: 'Unknown fixture request' }, 404); } }); await assert.rejects(client.generationAdapter.cancel(coords), /尚未找到/); assert.equal(count, 1); await assert.rejects(client.generationAdapter.submit({ ...coords, requestId: '' }), error => error.definitive); assert.equal(count, 1);
});
