import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {mkdtemp, realpath, mkdir, rm, symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {buildVideoFallbackUrl, parseVideoFallbackResponse, createVideoFallbackResolver} from '../electron/video-fallback-resolver.mjs';

const page = 'https://www.doubao.com/chat/synthetic-only';
const api = 'https://media.dola.com/video/fplay/v1/?signature=synthetic%20signature&same=1&same=2';
const output = 'https://synthetic.invalid/video.mp4?token=synthetic';
const payload = () => ({video_info: {data: {vid: 'fixture-video', video_list: {
  low: {main_url: Buffer.from('https://synthetic.invalid/low.mp4').toString('base64'), width: 640, height: 360, bitrate: 9000},
  full: {main_url: Buffer.from(output).toString('base64'), vwidth: 1280, vheight: 720, bitrate: 1000},
  sameSize: {play_url: output, width: 1280, height: 720, real_bitrate: 2000},
}}}});
const code = suffix => ({code: 'VIDEO_FALLBACK_' + suffix});
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function gate() { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve}; }

async function fixture(t, {verifyOwner = () => true, respond, timeoutMs = 1000, maxJsonBytes = 2048, fetchMetadata} = {}) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'owb-fallback-node-')));
  const calls = [], entered = gate();
  let aborted = 0;
  await mkdir(path.join(directory, 'Partitions', 'owb-account-a'), {recursive: true});
  const server = http.createServer(async (req, res) => {
    calls.push({url: req.url, cookie: req.headers.cookie});
    entered.resolve();
    res.on('close', () => { if (!res.writableEnded) aborted++; });
    if (respond) return respond({req, res});
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = {getStoragePath: () => path.join(directory, 'Partitions', 'owb-account-a'),
    fetch: async function (url, options) {
      assert.equal(this, session);
      assert.equal(options.credentials, 'include');
      assert.equal(options.redirect, 'error');
      assert.equal(options.method, 'GET');
      assert.equal(url, buildVideoFallbackUrl(api));
      // Explicit local fixture transport. It never contacts the named host.
      const response = await fetch(origin + '/metadata', {...options, headers: {...options.headers, Cookie: 'synthetic=a'}});
      // Preserve the logical URL in this explicitly mapped transport double.
      // Production still rejects a real response arriving from another URL.
      Object.defineProperty(response, 'url', {value: url});
      return response;
    }};
  const wc = Object.assign(new EventEmitter(), {id: 1, session, mainFrame: {url: page},
    getURL: () => page, isDestroyed: () => false});
  const input = {account: {id: 'a', platform: 'doubao'}, webContents: wc,
    owner: {href: page, resultMessageId: 'fixture-message'}, videoId: 'fixture-video', fallbackApi: api};
  const resolver = createVideoFallbackResolver({dataDir: directory, verifyOwner, timeoutMs, maxJsonBytes, fetchMetadata});
  t.after(async () => {
    await resolver.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(directory), await realpath(os.tmpdir()));
    assert.match(path.basename(directory), /^owb-fallback-node-/);
    await rm(directory, {recursive: true, force: true, maxRetries: 4, retryDelay: 50});
  });
  return {directory, calls, input, wc, session, resolver, entered, aborted: () => aborted};
}

test('Fallback URL keeps signed query bytes and duplicates while limiting HTTPS host/path', () => {
  assert.equal(buildVideoFallbackUrl(api + '&codec_type=99&logo_type=preview'),
    api + '&codec_type=8&logo_type=unwatermarked');
  assert.equal(buildVideoFallbackUrl('https://snssdk.com/video/fplay/a?codec%5Ftype=1&logo_type=x&a=%2f%2B&empty='),
    'https://snssdk.com/video/fplay/a?a=%2f%2B&empty=&codec_type=8&logo_type=unwatermarked');
  for (const value of ['http://media.dola.com/video/fplay/a', 'https://user:pass@media.dola.com/video/fplay/a',
    'https://dola.com.attacker.invalid/video/fplay/a', 'https://evil-dola.com/video/fplay/a',
    'https://dola.com/not-fplay/a', 'https://dola.com/video/fplay/../escape',
    'https://dola.com/video/fplay/a?bad%=x', 'https://dola.com/video/fplay/' + 'x'.repeat(8192)]) {
    assert.throws(() => buildVideoFallbackUrl(value), code('URL'));
  }
});

test('Pure parser handles three envelopes, dict/array qualities, area then bitrate and bounded provenance', () => {
  for (const value of [payload(), {data: payload()}, payload().video_info.data]) {
    const result = parseVideoFallbackResponse(value, {videoId: 'fixture-video'});
    assert.deepEqual(result, {url: output, videoId: 'fixture-video', width: 1280, height: 720, bitrate: 2000});
  }
  assert.equal(parseVideoFallbackResponse({video_list: [{main_url: output, width: '1280', height: '720'}]}).url, output);
  assert.equal(parseVideoFallbackResponse({play_url: output}).videoId, '');
});

test('Parser rejects mismatched IDs at every wrapper/quality and never falls back after a selected token fails', () => {
  for (const kind of ['root', 'wrapper', 'data', 'quality']) {
    const p = payload();
    if (kind === 'root') p.video_id = 'other';
    if (kind === 'wrapper') p.video_info.video_id = 'other';
    if (kind === 'data') p.video_info.data.vid = 'other';
    if (kind === 'quality') p.video_info.data.video_list.low.vid = 'other';
    assert.throws(() => parseVideoFallbackResponse(p, {videoId: 'fixture-video'}), code('MISMATCH'));
  }
  const p = payload(); p.video_info.data.video_list.sameSize.play_url = 'not-base64';
  assert.throws(() => parseVideoFallbackResponse(p), code('DECODE'));
  for (const url of ['http://synthetic.invalid/a.mp4', 'https://user:pass@synthetic.invalid/a', 'https://synthetic.invalid/' + 'x'.repeat(8192)]) {
    assert.throws(() => parseVideoFallbackResponse({main_url: url}), error => ['VIDEO_FALLBACK_DECODE', 'VIDEO_FALLBACK_RESPONSE'].includes(error.code));
  }
  assert.throws(() => parseVideoFallbackResponse({code: 7, message: 'synthetic-private', main_url: output}), code('API'));
});

test('Factory is inert; explicit resolve uses only its session and positive owner before/after the read', async t => {
  let checks = 0;
  const f = await fixture(t, {verifyOwner: input => {
    checks++; assert.equal(input.fallbackApi, api); assert.equal(input.owner.resultMessageId, 'fixture-message'); return true;
  }});
  assert.equal(f.calls.length, 0);
  const result = await f.resolver.resolve(f.input);
  assert.equal(checks, 2); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].cookie, 'synthetic=a');
  assert.equal(result.method, 'video-fallback-api'); assert.equal(result.visualWatermarkVerified, false);
  assert.deepEqual(result.source, {kind: 'fallback-api', videoId: 'fixture-video', codecType: 8,
    logoType: 'unwatermarked', width: 1280, height: 720, bitrate: 2000});
  assert.equal(JSON.stringify(result).includes('key_seed'), false);
  assert.equal(JSON.stringify(result).includes('synthetic%20signature'), false);
  assert.equal(f.wc.listenerCount('did-navigate'), 0);
});

test('Exact ownership may approve an ID-less card, but nonliteral approval cannot bypass guards', async t => {
  const f = await fixture(t, {respond: ({res}) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({main_url: output})); }});
  assert.equal((await f.resolver.resolve({...f.input, videoId: ''})).source.videoId, '');
  for (const decision of [false, undefined, {verified: true}]) {
    const reader = createVideoFallbackResolver({dataDir: f.directory, verifyOwner: () => decision,
      fetchMetadata: () => { throw Error('transport must not run'); }});
    await assert.rejects(reader.resolve(f.input), code('OWNER')); await reader.close();
  }
  assert.throws(() => createVideoFallbackResolver({dataDir: f.directory}), code('INPUT'));
});

test('Foreign/default session, wrong page/frame, callback error and unsafe fallback refuse before injected fetch', async t => {
  const f = await fixture(t);
  let fetched = 0;
  const reader = createVideoFallbackResolver({dataDir: f.directory, verifyOwner: () => true,
    fetchMetadata: () => { fetched++; throw Error('must not run'); }});
  for (const kind of ['foreign', 'default', 'page', 'frame', 'fallback']) {
    const wc = Object.assign(new EventEmitter(), f.wc, {session: {...f.session}, mainFrame: {...f.wc.mainFrame}});
    let owner = {...f.input.owner}, fallbackApi = api;
    if (kind === 'foreign') wc.session.getStoragePath = () => path.join(f.directory, 'Partitions', 'owb-account-b');
    if (kind === 'default') wc.session.getStoragePath = () => f.directory;
    if (kind === 'page') { owner.href = 'https://not-doubao.invalid/chat/a'; wc.getURL = () => owner.href; wc.mainFrame.url = owner.href; }
    if (kind === 'frame') wc.mainFrame.url = 'https://www.doubao.com/iframe';
    if (kind === 'fallback') fallbackApi = 'https://not-dola.invalid/video/fplay/a';
    await assert.rejects(reader.resolve({...f.input, webContents: wc, owner, fallbackApi}), code(kind === 'fallback' ? 'URL' : 'OWNER'));
  }
  assert.equal(fetched, 0); await reader.close();
  const rejected = createVideoFallbackResolver({dataDir: f.directory, verifyOwner: () => { throw Error('synthetic-private'); }});
  await assert.rejects(rejected.resolve(f.input), error => error.code === 'VIDEO_FALLBACK_OWNER' && !error.message.includes('synthetic-private'));
  await rejected.close();
});

test('A junction partition escape is rejected even when a verifier returns true', async t => {
  const f = await fixture(t);
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'owb-fallback-outside-')));
  t.after(() => rm(outside, {recursive: true, force: true}));
  const owned = path.join(f.directory, 'Partitions', 'owb-account-a');
  await rm(owned, {recursive: true});
  try { await symlink(outside, owned, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('Symlink creation is unavailable'); throw error; }
  await assert.rejects(f.resolver.resolve(f.input), code('OWNER'));
  assert.equal(f.calls.length, 0);
});

test('HTTP/status/redirect/content-type/UTF-8/size failures stay bounded and never echo payload diagnostics', async t => {
  for (const kind of ['login', 'status', 'redirect', 'type', 'utf8', 'json', 'size', 'declared']) {
    const f = await fixture(t, {maxJsonBytes: 512, respond: ({res}) => {
      res.setHeader('Content-Type', kind === 'type' ? 'text/html' : 'application/json');
      if (kind === 'login') res.statusCode = 403;
      if (kind === 'status') res.statusCode = 500;
      if (kind === 'redirect') { res.writeHead(302, {Location: '/must-not-follow'}); res.end(); return; }
      if (kind === 'declared') { res.setHeader('Content-Length', '9000'); res.flushHeaders(); return; }
      res.end(kind === 'size' ? 'x'.repeat(600) : kind === 'utf8' ? Buffer.from([0xc3, 0x28]) : kind === 'json' ? 'synthetic-private' : JSON.stringify({main_url: output}));
    }});
    await assert.rejects(f.resolver.resolve(f.input), error => {
      assert.ok(!error.message.includes('synthetic-private'));
      assert.ok(['VIDEO_FALLBACK_LOGIN', 'VIDEO_FALLBACK_API', 'VIDEO_FALLBACK_NETWORK', 'VIDEO_FALLBACK_REDIRECT', 'VIDEO_FALLBACK_RESPONSE'].includes(error.code));
      return true;
    });
    assert.equal(f.calls.length, 1);
  }
});

test('Owner invalidation during reading never publishes the decoded result', async t => {
  let count = 0;
  const f = await fixture(t, {verifyOwner: () => ++count === 1});
  await assert.rejects(f.resolver.resolve(f.input), code('OWNER'));
  assert.equal(f.calls.length, 1);
});

test('Pre-cancel, in-flight abort, timeout, navigation and close stop the single read and remove listeners', async t => {
  for (const mode of ['pre', 'cancel', 'timeout', 'navigation', 'close']) {
    const f = await fixture(t, {timeoutMs: mode === 'timeout' ? 100 : 1000, respond: () => {}});
    const controller = new AbortController();
    if (mode === 'pre') controller.abort(Error('synthetic-private'));
    const pending = f.resolver.resolve({...f.input, signal: controller.signal});
    const rejected = assert.rejects(pending, code(mode === 'timeout' ? 'TIMEOUT' : mode === 'navigation' ? 'OWNER' : 'CANCELLED'));
    if (mode !== 'pre') {
      await f.entered.promise;
      if (mode === 'cancel') controller.abort(Error('synthetic-private'));
      if (mode === 'navigation') f.wc.emit('did-start-navigation', {isMainFrame: true});
      if (mode === 'close') await f.resolver.close();
    }
    await rejected;
    for (let n = 0; n < 100 && mode !== 'pre' && !f.aborted(); n++) await wait(5);
    assert.equal(f.calls.length, mode === 'pre' ? 0 : 1);
    assert.equal(f.aborted(), mode === 'pre' ? 0 : 1);
    assert.equal(f.wc.listenerCount('did-navigate'), 0);
    if (mode === 'close') await assert.rejects(f.resolver.resolve(f.input), code('CLOSED'));
  }
});

test('A non-cooperative injected stream cannot make close wait forever or fake success', async t => {
  const f = await fixture(t);
  const entered = gate();
  const reader = createVideoFallbackResolver({dataDir: f.directory, verifyOwner: () => true,
    fetchMetadata: () => new Response(new ReadableStream({start() { entered.resolve(); }, cancel() { return new Promise(() => {}); }}),
      {headers: {'Content-Type': 'application/json'}})});
  const pending = reader.resolve(f.input), rejected = assert.rejects(pending, code('CANCELLED'));
  await entered.promise;
  await Promise.race([reader.close(), wait(1000).then(() => { throw Error('close blocked'); })]);
  await rejected;
});
