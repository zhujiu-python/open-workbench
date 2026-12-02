// Independently implemented adapter for the public playback-info data contract.
// Protocol reference: ihmily/doubao-nomark, commit
// 0307a98fb529fa0feed53a5944218515831978dd (MIT, 2026 Hmily).
// Full notice: docs/licenses/doubao-nomark-MIT.txt. No foreign script is executed.
import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {decodeVideoMainUrl} from './video-url-codec.mjs';

const domains = Object.freeze(['snssdk.com', 'douyinvod.com', 'dola.com', 'byteintlapi.com']);
const messages = Object.freeze({
  INPUT: '视频播放解析参数无效。',
  OWNER: '当前视频所属账号或消息已无法确认，已停止解析。',
  URL: '当前视频的播放接口地址不受支持。',
  RESPONSE: '视频播放接口返回格式无效或超过大小限制。',
  API: '视频播放接口未接受请求。',
  LOGIN: '视频播放接口需要登录或当前账号没有访问权限。',
  MISMATCH: '视频播放接口返回了另一条视频，已停止解析。',
  DECODE: '视频播放地址无法解码，未使用其它视频替代。',
  REDIRECT: '视频播放接口发生跳转，已停止解析。',
  NETWORK: '视频播放信息读取未完成，请检查原账号网页网络。',
  CANCELLED: '已停止视频播放信息读取。',
  TIMEOUT: '视频播放信息读取超时，未自动重试。',
  CLOSED: '视频播放解析服务已关闭。',
});
const ownErrors = new WeakSet();
function failure(kind) {
  const error = Object.assign(new Error(messages[kind]), {code: 'VIDEO_FALLBACK_' + kind});
  ownErrors.add(error);
  return error;
}
function object(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)));
}
function identifier(value, {empty = false, kind = 'INPUT'} = {}) {
  if (Number.isSafeInteger(value) && value >= 0) value = String(value);
  if (typeof value !== 'string' || value.length > 200 || (!empty && !value) || /[\s\x00-\x1f\x7f]/u.test(value)) throw failure(kind);
  return value;
}
function httpsURL(value, kind) {
  try {
    if (typeof value !== 'string' || !value || value.length > 8192 || /[\\\x00-\x20\x7f]/.test(value)) throw Error();
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) throw Error();
    return parsed;
  } catch { throw failure(kind); }
}

export const VIDEO_FALLBACK_PROTOCOL = Object.freeze({
  method: 'video-fallback-api', domains, pathPrefix: '/video/fplay/',
  maxJsonBytes: 2 * 1024 * 1024, visualWatermarkVerified: false,
});

// Preserve every untouched query pair byte-for-byte: a signed URL may distinguish
// %20 from + or depend on duplicate query fields. Only the two known options move.
export function buildVideoFallbackUrl(fallbackApi) {
  const url = httpsURL(fallbackApi, 'URL');
  if (!domains.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ||
      !url.pathname.startsWith('/video/fplay/')) throw failure('URL');
  const pairs = url.search ? url.search.slice(1).split('&') : [];
  const kept = pairs.filter(pair => {
    let name;
    try { name = decodeURIComponent(pair.split('=', 1)[0].replace(/\+/g, ' ')); }
    catch { throw failure('URL'); }
    return name !== 'codec_type' && name !== 'logo_type';
  });
  url.search = [...kept, 'codec_type=8', 'logo_type=unwatermarked'].join('&');
  url.hash = '';
  return url.href;
}

function apiStatus(value) {
  if (!object(value)) throw failure('RESPONSE');
  for (const name of ['code', 'status_code']) {
    if (Object.hasOwn(value, name) && ![0, '0'].includes(value[name])) throw failure('API');
  }
}
function number(value) {
  if (!['number', 'string'].includes(typeof value) || value === '') return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}
function dimensions(entry) {
  const width = number(entry.vwidth || entry.width), height = number(entry.vheight || entry.height);
  return {width, height, area: width * height, bitrate: number(entry.bitrate || entry.real_bitrate)};
}

// This function is pure: it never fetches the decoded URL or another quality.
export function parseVideoFallbackResponse(payload, {videoId = ''} = {}) {
  const expected = identifier(videoId, {empty: true});
  apiStatus(payload);
  const nested = object(payload.data) ? payload.data : null;
  const info = payload.video_info ?? nested?.video_info ?? payload;
  if (!object(info)) throw failure('RESPONSE');
  apiStatus(info);
  const data = info.data ?? info;
  if (!object(data)) throw failure('RESPONSE');
  apiStatus(data);
  let candidates;
  if (data.video_list === undefined || data.video_list === null) candidates = [data];
  else if (Array.isArray(data.video_list)) candidates = data.video_list;
  else if (object(data.video_list)) candidates = Object.values(data.video_list);
  else throw failure('RESPONSE');
  if (candidates.length > 256 || candidates.some(entry => !object(entry))) throw failure('RESPONSE');

  // Check every recognized identity, including wrappers and all quality records.
  // An ID-less response is permitted only by the resolver's exact owner callback.
  const identities = new Set();
  for (const record of [payload, nested, info, data, ...candidates].filter(Boolean)) {
    for (const key of ['vid', 'video_id']) if (Object.hasOwn(record, key) && record[key] !== '') {
      const id = identifier(record[key], {kind: 'RESPONSE'});
      if (expected && id !== expected) throw failure('MISMATCH');
      identities.add(id);
    }
  }
  if (identities.size > 1) throw failure('MISMATCH');
  const entries = candidates.filter(entry => typeof (entry.main_url || entry.play_url) === 'string');
  if (!entries.length) throw failure('RESPONSE');
  let selected = entries[0];
  for (const entry of entries.slice(1)) {
    const a = dimensions(entry), b = dimensions(selected);
    if (a.area > b.area || a.area === b.area && a.bitrate > b.bitrate) selected = entry;
  }
  const token = selected.main_url || selected.play_url;
  const keySeed = data.key_seed || info.key_seed || payload.key_seed || '';
  if (typeof keySeed !== 'string' || keySeed.length > 4096 || token.length > 32768) throw failure('RESPONSE');
  const decoded = decodeVideoMainUrl(token, keySeed);
  if (!decoded) throw failure('DECODE');
  const url = httpsURL(decoded, 'DECODE').href;
  const quality = dimensions(selected);
  return {url, videoId: expected || [...identities][0] || '', width: quality.width,
    height: quality.height, bitrate: quality.bitrate};
}

async function futureRealpath(value) {
  let current = path.resolve(value);
  const suffix = [];
  for (;;) {
    try { return path.join(await realpath(current), ...suffix.reverse()); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}
function abortable(promise, signal, reason, onAbort) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const settle = (fn, value) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', stop);
      fn(value);
    };
    const stop = () => { try { onAbort?.(); } catch {} settle(reject, reason()); };
    Promise.resolve(promise).then(value => settle(resolve, value), error => settle(reject, error));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, {once: true});
  });
}

/** Creation performs no network access. verifyOwner is deliberately mandatory. */
export function createVideoFallbackResolver({dataDir, verifyOwner, fetchMetadata,
  timeoutMs = 15000, maxJsonBytes = VIDEO_FALLBACK_PROTOCOL.maxJsonBytes} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || typeof verifyOwner !== 'function' ||
      fetchMetadata !== undefined && typeof fetchMetadata !== 'function' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 20 || timeoutMs > 60000 ||
      !Number.isInteger(maxJsonBytes) || maxJsonBytes < 256 || maxJsonBytes > VIDEO_FALLBACK_PROTOCOL.maxJsonBytes) throw failure('INPUT');
  const active = new Set();
  let closed = false, closing, canonicalRoot;
  const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

  async function run(input, operation) {
    if (!object(input.account) || !/^[A-Za-z0-9_-]{1,100}$/.test(input.account.id) || !object(input.owner) ||
        input.signal !== undefined && !(input.signal instanceof AbortSignal)) throw failure('INPUT');
    const account = Object.freeze({...input.account}), owner = Object.freeze({...input.owner});
    const videoId = identifier(input.videoId ?? '', {empty: true}), fallbackApi = input.fallbackApi;
    const target = buildVideoFallbackUrl(fallbackApi), sourcePage = httpsURL(owner.href, 'OWNER');
    if (!['www.doubao.com', 'doubao.com'].includes(sourcePage.hostname) || sourcePage.port ||
        !/^\/(?:chat|thread)(?:\/|$)/.test(sourcePage.pathname)) throw failure('OWNER');
    const wc = input.webContents;
    let accountSession;
    try { accountSession = wc?.session; } catch { throw failure('OWNER'); }
    if (!wc || typeof wc.getURL !== 'function' || typeof wc.isDestroyed !== 'function' ||
        typeof wc.on !== 'function' || typeof wc.removeListener !== 'function' ||
        typeof accountSession?.getStoragePath !== 'function' || typeof accountSession.fetch !== 'function') throw failure('OWNER');
    const signal = input.signal ? AbortSignal.any([input.signal, operation.controller.signal]) : operation.controller.signal;
    let timedOut = false, ownerChanged = false, reader, response;
    const reason = () => failure(ownerChanged ? 'OWNER' : timedOut ? 'TIMEOUT' : 'CANCELLED');
    const check = () => { if (signal.aborted) throw reason(); };
    const changed = () => { ownerChanged = true; operation.controller.abort(); };
    const navigation = (event, _url, _inPlace, main) => { if (event?.isMainFrame === true || main === true) changed(); };
    const timer = setTimeout(() => { timedOut = true; operation.controller.abort(); }, timeoutMs);
    wc.on('did-start-navigation', navigation);
    for (const event of ['did-navigate', 'destroyed', 'render-process-gone']) wc.on(event, changed);

    const baseOwner = async () => {
      check();
      try {
        if (wc.isDestroyed() || wc.session !== accountSession || wc.getURL() !== owner.href ||
            wc.mainFrame?.url !== owner.href) throw Error();
        const storage = accountSession.getStoragePath();
        if (typeof storage !== 'string' || !path.isAbsolute(storage)) throw Error();
        const root = await (canonicalRoot ??= futureRealpath(dataDir));
        const expected = path.join(root, 'Partitions', 'owb-account-' + account.id);
        if (canonical(await futureRealpath(storage)) !== canonical(expected)) throw Error();
      } catch { check(); throw failure('OWNER'); }
      check();
    };
    const verify = async () => {
      await baseOwner();
      let allowed;
      try {
        allowed = await abortable(Promise.resolve().then(() => verifyOwner({account, webContents: wc,
          owner, videoId, fallbackApi, signal})), signal, reason);
      } catch { check(); throw failure('OWNER'); }
      if (allowed !== true) throw failure('OWNER');
      await baseOwner();
    };
    try {
      check();
      await verify();
      check();
      const options = {method: 'GET', credentials: 'include', redirect: 'error',
        headers: {'Accept': 'application/json'}, signal};
      try {
        const pending = Promise.resolve().then(() => fetchMetadata ?
          fetchMetadata({account, webContents: wc, session: accountSession, owner, videoId, fallbackApi, url: target, options, signal}) :
          accountSession.fetch(target, options));
        // A non-cooperative injected transport may resolve after cancellation.
        pending.then(value => {
          if (signal.aborted) { try { void Promise.resolve(value?.body?.cancel()).catch(() => {}); } catch {} }
        }, () => {});
        response = await abortable(pending, signal, reason);
      } catch { check(); throw failure('NETWORK'); }
      check();
      if (response?.redirected || response?.status >= 300 && response?.status < 400 ||
          response?.url && response.url !== target) throw failure('REDIRECT');
      if ([401, 403].includes(response?.status)) throw failure('LOGIN');
      if (response?.status !== 200) throw failure('API');
      const contentType = response.headers?.get?.('content-type') ?? '';
      if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|\s*$)/i.test(contentType)) throw failure('RESPONSE');
      const declared = response.headers?.get?.('content-length');
      if (declared !== null && declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > maxJsonBytes)) throw failure('RESPONSE');
      reader = response.body?.getReader();
      if (!reader) throw failure('RESPONSE');
      const parts = [];
      let size = 0;
      for (;;) {
        const chunk = await abortable(reader.read(), signal, reason, () => { void reader.cancel().catch(() => {}); });
        check();
        if (chunk.done) break;
        if (!(chunk.value instanceof Uint8Array)) throw failure('RESPONSE');
        size += chunk.value.byteLength;
        if (size > maxJsonBytes) throw failure('RESPONSE');
        parts.push(Buffer.from(chunk.value));
      }
      await verify();
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(parts, size))); }
      catch { throw failure('RESPONSE'); }
      const result = parseVideoFallbackResponse(payload, {videoId});
      check();
      return {url: result.url, method: VIDEO_FALLBACK_PROTOCOL.method,
        source: {kind: 'fallback-api', videoId: result.videoId, codecType: 8, logoType: 'unwatermarked',
          width: result.width, height: result.height, bitrate: result.bitrate}, visualWatermarkVerified: false};
    } finally {
      clearTimeout(timer);
      // AbortSignal stops the native request. Do not make close() depend on an
      // injected stream's cancellation promise, which may never settle.
      if (reader) {
        try { void Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
        try { reader.releaseLock(); } catch {}
      } else { try { void Promise.resolve(response?.body?.cancel()).catch(() => {}); } catch {} }
      wc.removeListener('did-start-navigation', navigation);
      for (const event of ['did-navigate', 'destroyed', 'render-process-gone']) wc.removeListener(event, changed);
    }
  }
  function resolve(input) {
    if (closed) return Promise.reject(failure('CLOSED'));
    if (!object(input)) return Promise.reject(failure('INPUT'));
    const operation = {controller: new AbortController()};
    operation.promise = run(input, operation).catch(error => {
      if (ownErrors.has(error)) throw error;
      throw failure('NETWORK');
    }).finally(() => active.delete(operation));
    active.add(operation);
    return operation.promise;
  }
  function close() {
    if (closing) return closing;
    closed = true;
    for (const operation of active) operation.controller.abort();
    closing = Promise.allSettled([...active].map(operation => operation.promise)).then(() => {});
    return closing;
  }
  return {resolve, close};
}
