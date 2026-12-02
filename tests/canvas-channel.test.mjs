import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { createCanvasChannel } from '../server/canvas-channel.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=';
const coords = requestId => ({ canvasId: 'synthetic-canvas', nodeId: 'synthetic-node', requestId });
const request = (requestId, extra = {}) => ({ ...coords(requestId), kind: 'text', prompt: '本机合成提示词', references: [], ...extra });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label, milliseconds = 4000) {
  const start = Date.now();
  while (Date.now() - start < milliseconds) { const result = await predicate(); if (result) return result; await delay(10); }
  throw new Error(`Timed out: ${label}`);
}
async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'owb-canvas-channel-'));
  const calls = [], saved = [], references = [], settings = { behavior: 'normal', allowReferences: true, saveFails: false }, key = randomBytes(32);
  const seal = async plain => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]); };
  const unseal = async bytes => { const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12)); decipher.setAuthTag(bytes.subarray(12,28)); return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'); };
  const service = createServer(async (incoming, outgoing) => {
    const parts = []; for await (const part of incoming) parts.push(part);
    const body = Buffer.concat(parts).toString('utf8');
    const call = { path: incoming.url, contentType: incoming.headers['content-type'], authenticated: incoming.headers.authorization === 'Bearer synthetic-secret-key', body };
    calls.push(call);
    if (settings.behavior === 'hold') return;
    if (settings.behavior === 'disconnect') { incoming.socket.destroy(); return; }
    if (settings.behavior === '500' || settings.behavior === '401') { outgoing.writeHead(Number(settings.behavior), { 'Content-Type': 'application/json' }); outgoing.end(JSON.stringify({ error: 'synthetic-secret-key must never appear in status' })); return; }
    if (settings.behavior === 'invalid-json') { outgoing.writeHead(200, { 'Content-Type': 'application/json' }); outgoing.end('synthetic-secret-key is not JSON'); return; }
    if (settings.behavior === 'partial-body') { outgoing.writeHead(200, { 'Content-Type': 'application/json' }); outgoing.write('{"choices":['); return; }
    outgoing.writeHead(200, { 'Content-Type': 'application/json' });
    if (incoming.url === '/v1/chat/completions') {
      const payload = JSON.parse(body);
      outgoing.end(JSON.stringify({ choices: Array.from({ length: payload.n }, (_, index) => ({ message: { content: `合成文本${index + 1}` } })) }));
    } else if (settings.behavior === 'result-url') outgoing.end(JSON.stringify({ data: [{ url: 'https://synthetic.invalid/image.png' }] }));
    else if (settings.behavior === 'invalid-image') outgoing.end(JSON.stringify({ data: [{ b64_json: 'bm90LWFuLWltYWdl' }] }));
    else {
      const n = call.contentType?.includes('json') ? JSON.parse(body).n : Number(/name="n"\r\n\r\n(\d+)/.exec(body)?.[1] || 1);
      outgoing.end(JSON.stringify({ data: Array.from({ length: n }, () => ({ b64_json: png })) }));
    }
  });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${service.address().port}`, jobsFile = path.join(dataDir, 'canvas-channel-tasks.json');
  const parameters = {
    dataDir, seal, unseal,
    resolveReference: async ref => { references.push(ref); if (!settings.allowReferences) throw Error('private host path and synthetic-secret-key'); return { dataUrl: `data:image/png;base64,${png}`, mime: 'image/png' }; },
    saveResult: async image => { if (settings.saveFails) throw Error('private asset path and synthetic-secret-key'); saved.push(image); return { url: `/media/synthetic-${image.index}`, preview: '', resourceId: `synthetic-asset-${image.index}` }; },
    fetchRequest: async (url, init) => {
      const disk = JSON.parse(await readFile(jobsFile, 'utf8'));
      assert.ok(disk.jobs.some(job => job.status === 'running' && job.submittedAt), 'POST must follow persisted submission marker');
      return fetch(url, init);
    },
    ...options,
  };
  let channel = await createCanvasChannel(parameters);
  t.after(async () => {
    await channel.close(); service.closeAllConnections(); await new Promise(resolve => service.close(resolve));
    if (path.dirname(path.resolve(dataDir)) !== path.resolve(os.tmpdir()) || !path.basename(dataDir).startsWith('owb-canvas-channel-')) throw Error('Unexpected fixture cleanup path');
    await rm(dataDir, { recursive: true, force: true });
  });
  return {
    get channel() { return channel; }, dataDir, jobsFile, base, calls, saved, references, settings, parameters,
    configure: () => channel.save({ url: `${base}/`, apiKey: 'synthetic-secret-key', imageModel: 'synthetic-image-model', textModel: 'synthetic-text-model' }),
    async reopen(overrides = {}) { await channel.close(); channel = await createCanvasChannel({ ...parameters, ...overrides }); return channel; },
    async result(input) { return until(async () => { const job = await channel.status(input); return ['succeeded', 'failed', 'unknown', 'cancelled'].includes(job.status) && job; }, 'terminal task'); },
  };
}

test('channel context, encrypted configuration and URL/model/key rules', async t => {
  const f = await fixture(t);
  assert.deepEqual(f.channel.context(), { url: '', imageModel: '', textModel: '', configured: false });
  await assert.rejects(f.channel.save({ url: f.base, apiKey: '', imageModel: '', textModel: '' }), /Key/);
  for (const url of ['http://example.invalid', 'file:///tmp/config', 'https://u:p@example.invalid', `${f.base}?secret=1`, `${f.base}#hash`]) await assert.rejects(f.channel.save({ url, apiKey: 'synthetic-key' }), /渠道地址/);
  const context = await f.configure();
  assert.deepEqual(context, { url: `${f.base}/v1`, imageModel: 'synthetic-image-model', textModel: 'synthetic-text-model', configured: true });
  assert.equal('apiKey' in context, false);
  const before = JSON.parse(await readFile(path.join(f.dataDir, 'canvas-channel.json'), 'utf8'));
  await f.channel.save({ url: `${f.base}/v1/`, apiKey: '', imageModel: 'new-image', textModel: 'new-text' });
  assert.equal(JSON.parse(await readFile(path.join(f.dataDir, 'canvas-channel.json'), 'utf8')).sealedKey, before.sealedKey);
  await assert.rejects(f.channel.save({ url: `${f.base}/other`, apiKey: '', imageModel: '', textModel: '' }), /重新填写密钥/);
  await assert.rejects(f.channel.submit(request('model-mismatch', { channelModel: 'old-model' })), /重新选择模型/);
  const disk = await readFile(path.join(f.dataDir, 'canvas-channel.json'), 'utf8');
  assert.ok(!disk.includes('synthetic-secret-key'));
  await f.reopen(); assert.equal(f.channel.context().textModel, 'new-text');
  assert.equal(f.calls.length, 0);
});

test('four text results use chat-completion JSON and persistent idempotency with ownership', async t => {
  const f = await fixture(t); await f.configure();
  const input = request('text-four', { count: 4, reasoning: 'high', channelModel: 'synthetic-text-model' });
  const copies = await Promise.all(Array.from({ length: 8 }, () => f.channel.submit(input)));
  assert.ok(copies.every(job => job.id === copies[0].id)); assert.equal(copies[0].status, 'queued');
  const job = await f.result({ ...coords('text-four'), taskId: copies[0].id });
  assert.equal(job.status, 'succeeded'); assert.equal(job.results.length, 4); assert.equal(job.progress, 100); assert.equal(job.alreadySubmitted, true);
  assert.deepEqual(job.results[0], { type: 'text', text: '合成文本1' });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/v1/chat/completions'); assert.equal(f.calls[0].authenticated, true);
  const payload = JSON.parse(f.calls[0].body);
  assert.deepEqual(payload, { model: 'synthetic-text-model', messages: [{ role: 'user', content: [{ type: 'text', text: '本机合成提示词' }] }], n: 4, stream: false, reasoning_effort: 'high' });
  await assert.rejects(f.channel.submit({ ...input, prompt: 'changed' }), error => error.status === 409);
  await assert.rejects(f.channel.status({ ...coords('text-four'), canvasId: 'other', taskId: job.id }), /不属于/);
  await assert.rejects(f.channel.cancel({ ...coords('text-four'), nodeId: 'other', taskId: job.id }), /不属于/);
  await f.reopen();
  assert.equal((await f.channel.submit(input)).status, 'succeeded'); assert.equal(f.calls.length, 1);
  assert.ok(!JSON.stringify(await f.channel.status(coords('text-four'))).includes('synthetic-secret-key'));
  for (const file of await readdir(f.dataDir)) assert.ok(!(await readFile(path.join(f.dataDir, file), 'utf8')).includes('synthetic-secret-key'));
});

test('four images use JSON generation and saveResult returns owned media sources', async t => {
  const f = await fixture(t); await f.configure();
  const input = request('image-four', { kind: 'image', imageCount: 4, imageRatio: '16:9', quality: 'high' });
  const queued = await f.channel.submit(input); assert.equal(queued.status, 'queued');
  const job = await f.result(coords('image-four'));
  assert.equal(job.status, 'succeeded'); assert.equal(job.results.length, 4); assert.equal(f.saved.length, 4);
  assert.deepEqual(JSON.parse(f.calls[0].body), { model: 'synthetic-image-model', prompt: '本机合成提示词', n: 4, size: '1536x1024', quality: 'high' });
  assert.equal(f.calls[0].path, '/v1/images/generations');
  assert.ok(f.saved.every((image, index) => image.mime === 'image/png' && image.base64 === png && image.taskId === queued.id && image.index === index));
  assert.deepEqual(job.results[0], { type: 'image', source: { url: '/media/synthetic-0', preview: '', resourceId: 'synthetic-asset-0' } });
  assert.ok(!JSON.stringify(job).includes('b64_json'));
});

test('approved references become multipart image[] edits or chat image_url; rejects unapproved refs before POST', async t => {
  const f = await fixture(t); await f.configure();
  const ref = { url: '/media/owned-synthetic', preview: '', resourceId: 'owned-synthetic' };
  await f.channel.submit(request('edit', { kind: 'image', count: 2, references: [ref], imageRatio: '9:16', quality: 'medium' }));
  assert.equal((await f.result(coords('edit'))).status, 'succeeded');
  assert.equal(f.calls[0].path, '/v1/images/edits'); assert.match(f.calls[0].contentType, /^multipart\/form-data; boundary=/);
  assert.match(f.calls[0].body, /name="image\[\]"; filename="reference-1.png"/); assert.match(f.calls[0].body, /name="size"\r\n\r\n1024x1536/); assert.match(f.calls[0].body, /name="n"\r\n\r\n2/);
  await f.channel.submit(request('text-reference', { references: [ref] }));
  assert.equal((await f.result(coords('text-reference'))).status, 'succeeded');
  assert.deepEqual(JSON.parse(f.calls[1].body).messages[0].content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } });
  assert.equal('reasoning_effort' in JSON.parse(f.calls[1].body), false);
  f.settings.allowReferences = false;
  await f.channel.submit(request('denied-reference', { references: [{ url: 'file:///never-read', resourceId: 'not-owned' }] }));
  const denied = await f.result(coords('denied-reference')); assert.equal(denied.status, 'failed'); assert.equal(denied.alreadySubmitted, false); assert.equal(f.calls.length, 2);
  assert.ok(!JSON.stringify(denied).includes('private host'));
  await assert.rejects(f.channel.submit(request('too-many', { references: Array.from({ length: 10 }, () => ref) })), /最多9/);
});

test('remote image URLs only reach the injected saver, never arbitrary local filesystem or fetch', async t => {
  const f = await fixture(t); await f.configure(); f.settings.behavior = 'result-url';
  await f.channel.submit(request('remote-result', { kind: 'image' }));
  const job = await f.result(coords('remote-result'));
  assert.equal(job.status, 'succeeded'); assert.equal(f.saved[0].url, 'https://synthetic.invalid/image.png'); assert.equal(f.calls.length, 1);
  assert.equal(job.results[0].source.url, '/media/synthetic-0');
});

test('HTTP errors, lost connection, malformed success and save failure never retry or leak response secrets', async t => {
  const f = await fixture(t); await f.configure();
  for (const [behavior, expected] of [['401','failed'], ['500','unknown'], ['disconnect','unknown'], ['invalid-json','unknown'], ['invalid-image','unknown']]) {
    f.settings.behavior = behavior;
    const input = request(`failure-${behavior}`, { kind: behavior === 'invalid-image' ? 'image' : 'text' });
    await f.channel.submit(input); const result = await f.result(coords(input.requestId));
    assert.equal(result.status, expected, behavior); assert.ok(!JSON.stringify(result).includes('synthetic-secret-key'));
    const before = f.calls.length; assert.equal((await f.channel.submit(input)).id, result.id); assert.equal(f.calls.length, before);
  }
  f.settings.behavior = 'normal'; f.settings.saveFails = true;
  await f.channel.submit(request('save-failure', { kind: 'image' }));
  assert.equal((await f.result(coords('save-failure'))).status, 'unknown');
  assert.equal(f.calls.length, 6);
});

test('queued submit returns before HTTP finishes and cancel only stops local reception', async t => {
  const f = await fixture(t); await f.configure(); f.settings.behavior = 'hold';
  const input = request('held');
  const job = await f.channel.submit(input); assert.equal(job.status, 'queued');
  await until(() => f.calls.length === 1, 'held POST');
  const cancelled = await f.channel.cancel({ ...coords('held'), taskId: job.id });
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.cancelled, true); assert.equal(cancelled.remoteCancelled, false); assert.equal(cancelled.alreadySubmitted, true);
  assert.equal((await f.channel.submit(input)).status, 'cancelled'); assert.equal(f.calls.length, 1);
  await f.reopen(); assert.equal((await f.channel.status(coords('held'))).status, 'cancelled');
});

test('timeout and restart preserve unknown submission state and never send a second POST', async t => {
  const f = await fixture(t, { timeoutMs: 300 }); await f.configure(); f.settings.behavior = 'hold';
  await f.channel.submit(request('timed-out'));
  const timedOut = await f.result(coords('timed-out')); assert.equal(timedOut.status, 'unknown'); assert.equal(f.calls.length, 1);
  await f.channel.submit(request('restart-running'));
  await until(() => f.calls.length === 2, 'second held POST');
  await f.reopen();
  assert.equal((await f.channel.status(coords('restart-running'))).status, 'unknown');
  assert.equal((await f.channel.submit(request('restart-running'))).status, 'unknown'); assert.equal(f.calls.length, 2);
  // Synthetic crash fixture: submitted but queued on disk must also be unknown on startup.
  await f.channel.close(); const disk = JSON.parse(await readFile(f.jobsFile, 'utf8'));
  disk.jobs.find(job => job.requestId === 'restart-running').status = 'queued';
  await writeFile(f.jobsFile, JSON.stringify(disk)); await f.reopen();
  assert.equal((await f.channel.status(coords('restart-running'))).status, 'unknown'); assert.equal(f.calls.length, 2);
});

test('pre-submit cancellation, crypto failure and unsupported modes cannot send HTTP', async t => {
  const f = await fixture(t); await f.configure();
  let releaseReference;
  await f.reopen({ resolveReference: async () => new Promise(resolve => { releaseReference = resolve; }) });
  await f.channel.submit(request('before-post', { references: [{ resourceId: 'owned-synthetic' }] }));
  await until(() => releaseReference, 'reference gate');
  const result = await f.channel.cancel(coords('before-post'));
  assert.equal(result.alreadySubmitted, false); releaseReference({ dataUrl: `data:image/png;base64,${png}`, mime: 'image/png' });
  await f.reopen({ unseal: async () => { throw Error('synthetic-secret-key must stay private'); } });
  await f.channel.submit(request('locked-key'));
  assert.equal((await f.result(coords('locked-key'))).status, 'failed');
  await assert.rejects(f.channel.submit(request('video', { kind: 'video' })), /生成模式/);
  await assert.rejects(f.channel.submit(request('invalid-count', { count: 5 })), /生成数量/);
  assert.equal(f.calls.length, 0);
});

test('truncated response timeout and concurrent close retain unknown without replay', async t => {
  const f = await fixture(t, { timeoutMs: 200 }); await f.configure(); f.settings.behavior = 'partial-body';
  await f.channel.submit(request('partial-stream'));
  assert.equal((await f.result(coords('partial-stream'))).status, 'unknown'); assert.equal(f.calls.length, 1);
  f.settings.behavior = 'hold'; await f.channel.submit(request('close-pending'));
  await until(() => f.calls.length === 2, 'held close POST');
  const first = f.channel.close(), second = f.channel.close(); assert.equal(first, second);
  await Promise.all([first, second]); await f.reopen();
  assert.equal((await f.channel.status(coords('close-pending'))).status, 'unknown'); assert.equal(f.calls.length, 2);
});

test('task capacity is bounded at 500 and corrupt files remain unchanged', async t => {
  const f = await fixture(t); await f.configure();
  await f.channel.submit(request('seed')); await f.result(coords('seed')); await f.channel.close();
  const seed = JSON.parse(await readFile(f.jobsFile, 'utf8')).jobs[0];
  const jobs = Array.from({ length: 500 }, (_, index) => {
    const job = structuredClone(seed); job.id = `channel-${randomUUID()}`; job.requestId = job.request.requestId = `capacity-${index}`;
    job.scope = createHash('sha256').update(JSON.stringify([job.canvasId, job.nodeId, job.requestId])).digest('hex');
    job.payloadHash = createHash('sha256').update(JSON.stringify(job.request)).digest('hex'); return job;
  });
  await writeFile(f.jobsFile, JSON.stringify({ version: 1, jobs })); await f.reopen();
  await assert.rejects(f.channel.submit(request('overflow')), /500/); assert.equal(f.calls.length, 1);
  await f.channel.close(); const damaged = '{"not-valid-json"'; await writeFile(f.jobsFile, damaged);
  await assert.rejects(createCanvasChannel(f.parameters), /原数据已保留/); assert.equal(await readFile(f.jobsFile, 'utf8'), damaged);
});
