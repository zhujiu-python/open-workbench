import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';

const LIMITS = { jobs: 500, references: 9, referenceBytes: 20 * 1024 * 1024, imageBytes: 100 * 1024 * 1024, responseBytes: 150 * 1024 * 1024 };
const terminal = new Set(['succeeded', 'failed', 'unknown', 'cancelled']);
const timestamp = () => new Date().toISOString();
const hash = value => createHash('sha256').update(value).digest('hex');
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const unknownMessage = '渠道返回结果未确认，请检查渠道生成记录；本节点不会重复提交。';
const interruptedMessage = '上次请求结果未确认，请检查渠道记录；不会自动重发。';

function string(value, label, max, required = false) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) || (required && !value.trim())) throw error(`${label}无效。`);
  return value;
}
function coordinates(value) {
  if (!value || typeof value !== 'object') throw error('画布任务标识无效。');
  return Object.fromEntries(['canvasId', 'nodeId', 'requestId'].map(key => [key, string(value[key], '画布任务标识', 80, true)]));
}
const scopeFor = coords => hash(JSON.stringify([coords.canvasId, coords.nodeId, coords.requestId]));
function normalizeUrl(raw) {
  let parsed;
  try { parsed = new URL(string(raw, '渠道地址', 4096, true).trim()); } catch { throw error('渠道地址需为 HTTPS 或本机服务。'); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !(parsed.protocol === 'https:' || parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) throw error('渠道地址需为 HTTPS 或本机服务。');
  parsed.pathname = parsed.pathname.replace(/\/+$/, '').replace(/(?:\/v1)?$/, '/v1');
  return parsed.href.replace(/\/$/, '');
}
function selected(value, allowed, fallback, label) {
  const result = value ?? fallback;
  if (!allowed.includes(result)) throw error(`${label}无效。`);
  return result;
}
function count(value) {
  if (!Number.isInteger(value) || value < 1 || value > 4) throw error('生成数量须为1至4的整数。');
  return value;
}
function normalizeRequest(input) {
  const coords = coordinates(input), kind = selected(input.kind ?? input.mode, ['text', 'image'], undefined, '生成模式');
  const prompt = string(input.prompt, '提示词', 10000, true);
  const references = input.references ?? [];
  if (!Array.isArray(references) || references.length > LIMITS.references) throw error('参考图最多9张。');
  const normalized = {
    ...coords, kind, prompt,
    channelModel: string(input.channelModel ?? '', '渠道模型', 200),
    count: count(input.count ?? input[kind === 'image' ? 'imageCount' : 'textCount'] ?? 1),
    quality: selected(input.quality, ['auto', 'low', 'medium', 'high'], 'auto', '图片质量'),
    imageRatio: selected(input.imageRatio ?? (kind === 'image' ? input.ratio : undefined), ['1:1', '16:9', '9:16'], '1:1', '图片比例'),
    reasoning: selected(input.reasoning, ['auto', 'none', 'low', 'medium', 'high'], 'auto', '思考强度'),
    references: references.map(ref => {
      if (!ref || typeof ref !== 'object' || Array.isArray(ref)) throw error('参考图资料无效。');
      return Object.fromEntries(['url', 'preview', 'resourceId'].filter(key => ref[key] !== undefined).map(key => [key, string(ref[key], '参考图资料', key === 'resourceId' ? 200 : 8192)]));
    }),
  };
  // Preserve bounded board configuration in the idempotency identity, never forward arbitrary fields.
  for (const key of ['providerId', 'platform', 'model', 'accountId', 'ratio', 'resolution', 'generationMode']) if (input[key] !== undefined) normalized[key] = string(input[key], '生成配置', 200);
  for (const key of ['imageCount', 'textCount']) if (input[key] !== undefined) normalized[key] = count(input[key]);
  if (input.duration !== undefined) {
    if (!Number.isInteger(input.duration) || input.duration < 1 || input.duration > 3600) throw error('生成配置无效。');
    normalized.duration = input.duration;
  }
  return normalized;
}
function publicJob(job) {
  return structuredClone({ id: job.id, taskId: job.id, canvasId: job.canvasId, nodeId: job.nodeId, requestId: job.requestId, kind: job.request.kind, status: job.status, progress: job.status === 'succeeded' ? 100 : 0, message: job.message || '', results: job.results || [], alreadySubmitted: Boolean(job.submittedAt), createdAt: job.createdAt, updatedAt: job.updatedAt });
}
function decodeImage(base64, max = LIMITS.imageBytes) {
  if (typeof base64 !== 'string' || !base64.length || base64.length > Math.ceil(max / 3) * 4 || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw error('图片结果无效。');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > max || bytes.toString('base64') !== base64) throw error('图片结果无效。');
  const mime = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png' : bytes[0] === 255 && bytes[1] === 216 ? 'image/jpeg' : bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP' ? 'image/webp' : '';
  if (!mime) throw error('图片结果无效。');
  return { bytes, mime };
}
function approvedReference(value) {
  if (!value || typeof value.dataUrl !== 'string' || value.dataUrl.length > Math.ceil(LIMITS.referenceBytes / 3) * 4 + 100) throw error('参考图未获准或格式无效。');
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]*={0,2})$/.exec(value.dataUrl);
  if (!match || value.mime !== match[1] || !match[2] || match[2].length % 4) throw error('参考图未获准或格式无效。');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > LIMITS.referenceBytes || bytes.toString('base64') !== match[2]) throw error('参考图未获准或格式无效。');
  return { dataUrl: value.dataUrl, mime: value.mime, bytes };
}
function resultUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw error('图片结果地址无效。'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.href.length > 8192) throw error('图片结果地址无效。');
  return parsed.href;
}
function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(error('操作已中止。'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(error('操作已中止。'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
async function jsonResponse(response, signal) {
  const declared = Number(response.headers?.get('content-length'));
  if (declared > LIMITS.responseBytes) throw error('渠道结果过大。');
  if (!response.body?.getReader) return abortable(response.json(), signal);
  const reader = response.body.getReader(), parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > LIMITS.responseBytes) throw error('渠道结果过大。');
      parts.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function createCanvasChannel({ dataDir, seal, unseal, resolveReference, saveResult, fetchRequest = globalThis.fetch, timeoutMs = 600000, allowLocalResultSources = false } = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || typeof seal !== 'function' || typeof unseal !== 'function' || typeof fetchRequest !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) throw error('画布渠道需要数据目录、加密器和请求器。');
  const directory = path.resolve(dataDir), configFile = path.join(directory, 'canvas-channel.json'), jobsFile = path.join(directory, 'canvas-channel-tasks.json');
  await mkdir(directory, { recursive: true });
  let config = null, jobs = [], serial = Promise.resolve(), closed = false, closing;
  const active = new Map(), scheduled = new Map();
  const run = fn => {
    const pending = serial.then(() => { if (closed) throw error('画布渠道已关闭。'); return fn(); });
    serial = pending.catch(() => {});
    return pending;
  };
  async function load(file, fallback) {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (cause) { if (cause.code === 'ENOENT') return fallback; throw error('画布渠道数据读取失败，原数据已保留。', 500); }
  }
  async function atomic(file, value) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await rename(temporary, file); }
    catch { throw error('画布渠道数据保存失败，原数据已保留。', 500); }
    finally { await unlink(temporary).catch(() => {}); }
  }
  async function update(id, change) {
    return run(async () => {
      const next = structuredClone(jobs), job = next.find(item => item.id === id);
      if (!job) throw error('画布任务不存在。', 404);
      if (change(job) === false) return publicJob(job);
      job.updatedAt = timestamp();
      await atomic(jobsFile, { version: 1, jobs: next }); jobs = next;
      return publicJob(job);
    });
  }
  const rawConfig = await load(configFile, null), rawJobs = await load(jobsFile, { version: 1, jobs: [] });
  if (rawConfig) {
    try {
      if (rawConfig.version !== 1 || normalizeUrl(rawConfig.url) !== rawConfig.url || typeof rawConfig.sealedKey !== 'string' || !rawConfig.sealedKey || Buffer.from(rawConfig.sealedKey, 'base64').toString('base64') !== rawConfig.sealedKey) throw Error();
      string(rawConfig.imageModel, '图片模型', 200); string(rawConfig.textModel, '文本模型', 200);
      config = rawConfig;
    } catch { throw error('画布渠道配置无效，原数据已保留。', 500); }
  }
  if (rawJobs?.version !== 1 || !Array.isArray(rawJobs.jobs) || rawJobs.jobs.length > LIMITS.jobs) throw error('画布渠道任务记录无效，原数据已保留。', 500);
  const ids = new Set(), scopes = new Set();
  for (const job of rawJobs.jobs) {
    try {
      const coords = coordinates(job), normalized = normalizeRequest(job.request);
      if (typeof job.id !== 'string' || !/^channel-[0-9a-f-]{36}$/.test(job.id) || ids.has(job.id) || scopes.has(job.scope) || scopeFor(coords) !== job.scope || JSON.stringify(coords) !== JSON.stringify(coordinates(normalized)) || hash(JSON.stringify(normalized)) !== job.payloadHash || !['queued', 'running', ...terminal].includes(job.status)) throw Error();
      ids.add(job.id); scopes.add(job.scope);
      if (!job.channel || normalizeUrl(job.channel.url) !== job.channel.url || typeof job.channel.sealedKey !== 'string' || !job.channel.sealedKey || !job.channel.model) throw Error();
      if (job.results && (!Array.isArray(job.results) || job.results.length > 4)) throw Error();
    } catch { throw error('画布渠道任务记录无效，原数据已保留。', 500); }
  }
  jobs = rawJobs.jobs;
  let recovered = false;
  for (const job of jobs) if (['queued', 'running'].includes(job.status)) { job.status = 'unknown'; job.message = interruptedMessage; job.updatedAt = timestamp(); recovered = true; }
  if (recovered) await atomic(jobsFile, { version: 1, jobs });

  function context() { return config ? { url: config.url, imageModel: config.imageModel, textModel: config.textModel, configured: Boolean(config.sealedKey) } : { url: '', imageModel: '', textModel: '', configured: false }; }
  function owned(input) {
    const coords = coordinates(input), scope = scopeFor(coords);
    const job = input.taskId ? jobs.find(item => item.id === input.taskId) : jobs.find(item => item.scope === scope);
    if (!job || job.scope !== scope) throw error('该任务不属于当前画布节点。', 404);
    return job;
  }
  async function execute(id) {
    if (closed) return;
    const original = jobs.find(item => item.id === id);
    if (!original || original.status !== 'queued') return;
    const controller = new AbortController();
    active.set(id, { controller });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    let sent = false;
    try {
      const job = structuredClone(original), request = job.request, signal = controller.signal;
      let key;
      try { key = await abortable(unseal(Buffer.from(job.channel.sealedKey, 'base64')), signal); }
      catch { throw error('系统密钥解密不可用，请重新配置渠道。'); }
      if (typeof key !== 'string' || !key.trim() || key.length > 4096 || /[\r\n]/.test(key)) throw error('系统密钥解密不可用，请重新配置渠道。');
      const references = [];
      for (const ref of request.references) {
        if (typeof resolveReference !== 'function') throw error('参考图尚未获准。');
        try { references.push(approvedReference(await abortable(resolveReference(structuredClone(ref), { signal }), signal))); }
        catch { throw error('参考图未获准或格式无效。'); }
      }
      const headers = { Authorization: `Bearer ${key}` };
      let endpoint, body;
      if (request.kind === 'text') {
        endpoint = '/chat/completions'; headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ model: job.channel.model, messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt }, ...references.map(ref => ({ type: 'image_url', image_url: { url: ref.dataUrl } }))] }], n: request.count, stream: false, ...(request.reasoning !== 'auto' ? { reasoning_effort: request.reasoning } : {}) });
      } else {
        const payload = { model: job.channel.model, prompt: request.prompt, n: request.count, size: { '1:1': '1024x1024', '16:9': '1536x1024', '9:16': '1024x1536' }[request.imageRatio], quality: request.quality };
        if (references.length) {
          endpoint = '/images/edits'; body = new FormData();
          for (const [name, value] of Object.entries(payload)) body.append(name, String(value));
          for (const [index, reference] of references.entries()) body.append('image[]', new Blob([reference.bytes], { type: reference.mime }), `reference-${index + 1}.${reference.mime === 'image/jpeg' ? 'jpg' : reference.mime.split('/')[1]}`);
        } else { endpoint = '/images/generations'; headers['Content-Type'] = 'application/json'; body = JSON.stringify(payload); }
      }
      if (controller.signal.aborted || closed) return;
      const marked = await update(id, current => {
        if (current.status !== 'queued' || controller.signal.aborted) return false;
        current.status = 'running'; current.submittedAt = timestamp(); current.message = '';
      });
      if (marked.status !== 'running' || controller.signal.aborted || closed) return;
      sent = true;
      const response = await abortable(fetchRequest(job.channel.url + endpoint, { method: 'POST', headers, body, signal, redirect: 'error' }), signal);
      if (!response || typeof response.ok !== 'boolean' || !Number.isInteger(response.status) || response.status < 100 || response.status > 599) throw error('渠道响应无效。');
      if (!response.ok) {
        await update(id, current => { if (current.status === 'cancelled') return false; current.status = response.status >= 500 ? 'unknown' : 'failed'; current.message = `渠道请求失败（HTTP ${Number(response.status)}），请检查渠道设置${current.status === 'unknown' ? '及生成记录，勿重复提交' : ''}。`; });
        return;
      }
      const result = await jsonResponse(response, signal);
      const results = [];
      if (request.kind === 'text') {
        if (!Array.isArray(result?.choices) || result.choices.length < 1 || result.choices.length > 4) throw error('文本结果无效。');
        for (const choice of result.choices) results.push({ type: 'text', text: string(choice?.message?.content, '文本结果', 10000, true) });
      } else {
        if (!Array.isArray(result?.data) || result.data.length < 1 || result.data.length > 4 || typeof saveResult !== 'function') throw error('图片结果无效。');
        for (const [index, image] of result.data.entries()) {
          if (signal.aborted || closed || jobs.find(item => item.id === id)?.status === 'cancelled') return;
          const input = { type: 'image', canvasId: job.canvasId, nodeId: job.nodeId, requestId: job.requestId, taskId: id, index, signal };
          if (image && typeof image.b64_json === 'string') { const decoded = decodeImage(image.b64_json); input.base64 = image.b64_json; input.mime = decoded.mime; }
          else input.url = resultUrl(image?.url);
          const source = await abortable(saveResult(input), signal);
          if (!source || typeof source.url !== 'string' || !source.url || /^(?:javascript|data):/i.test(source.url) || /^file:/i.test(source.url)&&(!allowLocalResultSources||!source.resourceId) || typeof source.resourceId !== 'string' || source.resourceId.length > 200 || typeof (source.preview ?? '') !== 'string') throw error('图片入库结果无效。');
          results.push({ type: 'image', source: { url: source.url, preview: source.preview ?? '', resourceId: source.resourceId } });
        }
      }
      if (signal.aborted || closed) return;
      await update(id, current => { if (current.status === 'cancelled') return false; current.status = 'succeeded'; current.message = ''; current.results = results; });
    } catch {
      if (!closed) await update(id, current => {
        if (current.status === 'cancelled') return false;
        current.status = sent || current.submittedAt ? 'unknown' : 'failed';
        current.message = current.status === 'unknown' ? unknownMessage : '渠道提交前校验失败，请检查密钥、参考图和渠道设置。';
      }).catch(() => {});
    } finally { clearTimeout(timer); active.delete(id); }
  }
  function schedule(id) {
    const handle = setImmediate(() => { scheduled.delete(id); void execute(id); });
    scheduled.set(id, handle);
  }
  return {
    context,
    save: input => run(async () => {
      const url = normalizeUrl(input?.url), imageModel = string(input?.imageModel ?? '', '图片模型', 200).trim(), textModel = string(input?.textModel ?? '', '文本模型', 200).trim();
      if (/[\r\n]/.test(imageModel + textModel)) throw error('模型名称无效。');
      const entered = input?.apiKey === undefined ? '' : string(input.apiKey, 'API Key', 4096).trim();
      if (/[\r\n]/.test(entered) || !entered && !config?.sealedKey) throw error('请填写 API Key。');
      if (!entered && config.url !== url) throw error('更换渠道地址时请重新填写密钥。');
      let sealedKey = config?.sealedKey;
      if (entered) {
        let encrypted;
        try { encrypted = await seal(entered); } catch { throw error('系统不能安全加密渠道密钥，未保存。'); }
        if (!(Buffer.isBuffer(encrypted) || typeof encrypted === 'string') || !encrypted.length || encrypted.length > 65536) throw error('系统未返回有效密文，未保存。');
        sealedKey = Buffer.from(encrypted).toString('base64');
      }
      const next = { version: 1, url, imageModel, textModel, sealedKey };
      await atomic(configFile, next); config = next;
      return context();
    }),
    submit: input => run(async () => {
      const request = normalizeRequest(input), scope = scopeFor(request), payloadHash = hash(JSON.stringify(request));
      const previous = jobs.find(job => job.scope === scope);
      if (previous) { if (previous.payloadHash !== payloadHash) throw error('同一请求标识的生成内容已更改，请创建新的请求标识。', 409); return publicJob(previous); }
      if (!config?.sealedKey || !config[`${request.kind}Model`]) throw error('请先配置对应的模型渠道。');
      if (request.kind === 'image' && typeof saveResult !== 'function') throw error('图片素材入库尚未配置。');
      const model = config[`${request.kind}Model`];
      if (request.channelModel && request.channelModel !== model) throw error('模型渠道已更改，请重新选择模型。', 409);
      if (jobs.length >= LIMITS.jobs) throw error('画布渠道任务数量已达500条上限。', 409);
      const createdAt = timestamp(), id = `channel-${randomUUID()}`;
      const job = { id, scope, payloadHash, ...coordinates(request), request, channel: { url: config.url, model, sealedKey: config.sealedKey }, status: 'queued', results: [], message: '', createdAt, updatedAt: createdAt };
      const next = [...jobs, job];
      await atomic(jobsFile, { version: 1, jobs: next }); jobs = next;
      schedule(id);
      return publicJob(job);
    }),
    status: input => run(() => publicJob(owned(input))),
    cancel: input => run(async () => {
      const job = owned(input);
      if (terminal.has(job.status) && job.status !== 'unknown') return { ...publicJob(job), cancelled: job.status === 'cancelled', remoteCancelled: false };
      const next = structuredClone(jobs), target = next.find(item => item.id === job.id);
      target.status = 'cancelled'; target.message = '已停止接收本节点生成结果；不代表远端任务已撤销。'; target.updatedAt = timestamp();
      await atomic(jobsFile, { version: 1, jobs: next }); jobs = next;
      const handle = scheduled.get(job.id); if (handle) { clearImmediate(handle); scheduled.delete(job.id); }
      active.get(job.id)?.controller.abort();
      return { ...publicJob(target), cancelled: true, remoteCancelled: false };
    }),
    close() {
      if (closing) return closing;
      // Stop new POSTs before waiting for persistence; never replay pending work on reopen.
      closed = true;
      for (const handle of scheduled.values()) clearImmediate(handle);
      scheduled.clear();
      for (const entry of active.values()) entry.controller.abort();
      closing = (async () => {
        await serial;
        const next = structuredClone(jobs); let changed = false;
        for (const job of next) if (['queued', 'running'].includes(job.status)) { job.status = 'unknown'; job.message = interruptedMessage; job.updatedAt = timestamp(); changed = true; }
        if (changed) { await atomic(jobsFile, { version: 1, jobs: next }); jobs = next; }
      })();
      return closing;
    },
  };
}
