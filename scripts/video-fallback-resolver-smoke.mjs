import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, realpath, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'owb-fallback-native-')));
const profile = path.join(directory, 'profile');
async function command(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '';
    child.stdout.on('data', part => { output += part; });
    child.stderr.on('data', part => { output += part; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(output) : reject(Error(output || 'Fixture command failed')));
  });
}

async function nativeSmoke({directory, profile, output}) {
  const checks = [], requests = [], blocked = [], windows = [], sessions = [], resolvers = [], openResponses = new Set();
  const networkTrace = [], certificateChecks = [], protocolHits = [], proxyKinds = [];
  let server, base, result, held;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (read, label) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) { if (await read()) return; await pause(10); }
    throw Error('Fixture deadline: ' + label);
  };
  try {
    assert.equal(process.versions.electron, '45.6.0');
    const cert = await readFile(path.join(directory, 'cert.pem'));
    const key = await readFile(path.join(directory, 'key.pem'));
    const certificatePin = new X509Certificate(cert).fingerprint256;
    const finalURL = 'https://synthetic.invalid/native.mp4';
    const seed = Buffer.alloc(40, 37), salt = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');
    const material = createHash('sha512').update(createHash('sha512').update(seed.subarray(0, 32)).digest()).update(salt).digest();
    const cipher = createCipheriv('aes-128-cbc', material.subarray(0, 16), material.subarray(16, 32));
    const encrypted = Buffer.concat([Buffer.from([0xa8, 0, 1, 0]), cipher.update(finalURL), cipher.final()]).toString('base64');
    const payload = mode => ({video_info: {data: {
      ...(mode === 'idless' ? {} : {vid: mode === 'mismatch' ? 'other-video' : 'fixture-video'}),
      ...(mode === 'encrypted' ? {key_seed: seed.toString('base64')} : {}),
      video_list: [{main_url: Buffer.from('https://synthetic.invalid/low.mp4').toString('base64'), width: 640, height: 360, bitrate: 5000},
        {main_url: mode === 'encrypted' ? encrypted : Buffer.from(finalURL).toString('base64'), width: 1280, height: 720, bitrate: 1000}],
    }}});
    server = createHttpsServer({cert, key}, (req, res) => {
      const url = new URL(req.url, base);
      requests.push({path: url.pathname, mode: url.searchParams.get('mode'), cookie: req.headers.cookie || ''});
      openResponses.add(res); res.once('close', () => openResponses.delete(res));
      assert.equal(url.hostname, 'owb-fallback.dola.com');
      assert.equal(url.searchParams.get('codec_type'), '8');
      assert.equal(url.searchParams.get('logo_type'), 'unwatermarked');
      assert.ok(req.url.includes('signature=synthetic%20signature'));
      const mode = url.searchParams.get('mode');
      if (mode === 'redirect') {
        res.writeHead(302, {Location: base + '/video/fplay/followed?mode=followed'}); res.end(); return;
      }
      if (mode === 'downgrade') {
        res.writeHead(302, {Location: 'http://127.0.0.1:9/must-not-follow'}); res.end(); return;
      }
      if (['cancel', 'timeout', 'close', 'navigation', 'stale'].includes(mode)) { held = {res, mode}; return; }
      res.setHeader('Content-Type', mode === 'html' ? 'text/html' : 'application/json');
      res.end(mode === 'html' ? 'synthetic-private' : JSON.stringify(payload(mode)));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'https://owb-fallback.dola.com:' + server.address().port;
    const createView = async id => {
      const ses = session.fromPartition('persist:owb-account-' + id); sessions.push(ses);
      proxyKinds.push({account: id, kind: (await ses.resolveProxy(base)).split(/[ ;]/, 1)[0]});
      // Only the disposable fixture sessions are made direct. Production keeps
      // the account's configured network route; no system proxy is changed.
      await ses.setProxy({mode: 'direct'});
      assert.equal(await ses.resolveProxy(base), 'DIRECT');
      ses.setCertificateVerifyProc((request, callback) => {
        let fingerprint = '';
        try { fingerprint = new X509Certificate(request.certificate.data).fingerprint256; } catch {}
        certificateChecks.push({host: request.hostname, matched: fingerprint === certificatePin});
        callback(request.hostname === 'owb-fallback.dola.com' && fingerprint === certificatePin ? 0 : -2);
      });
      ses.webRequest.onBeforeRequest((details, callback) => {
        const url = new URL(details.url);
        const allowed = url.origin === base && url.pathname.startsWith('/video/fplay/') ||
          url.origin === 'https://www.doubao.com' && url.pathname === '/chat/fixture-' + id;
        networkTrace.push({stage: 'before', account: id, host: url.hostname, path: url.pathname, allowed});
        if (!allowed) blocked.push({scheme: url.protocol, host: url.hostname, path: url.pathname});
        callback({cancel: !allowed});
      });
      ses.webRequest.onErrorOccurred(details => {
        const url = new URL(details.url);
        networkTrace.push({stage: 'error', account: id, host: url.hostname, path: url.pathname, error: details.error});
      });
      await ses.cookies.set({url: base, name: 'synthetic_owner', value: id, secure: true, httpOnly: true, sameSite: 'no_restriction', path: '/'});
      const win = new BrowserWindow({show: false, width: 960, height: 760, webPreferences: {
        session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      }}); windows.push(win);
      const view = {id, ses, win, wc: win.webContents};
      await loadSource(view);
      return view;
    };
    const loadSource = async view => {
      await view.ses.protocol.handle('https', request => {
        const target = new URL(request.url); protocolHits.push({host: target.hostname, path: target.pathname});
        if (request.url !== 'https://www.doubao.com/chat/fixture-' + view.id) return new Response('Not allowed', {status: 403});
        return new Response('<!doctype html><meta charset="utf-8"><title>Owned fallback fixture</title><main><h1>合成播放信息核验</h1><div id="message" data-message-id="fixture-message" data-video-id="fixture-video"></div><p>Hidden, local TLS only.</p></main>',
          {headers: {'Content-Type': 'text/html; charset=utf-8'}});
      });
      try { await view.win.loadURL('https://www.doubao.com/chat/fixture-' + view.id); }
      finally { await view.ses.protocol.unhandle('https'); }
    };
    const a = await createView('a'), b = await createView('b');
    const records = new Map([[a.wc, a], [b.wc, b]]);
    let ownerChecks = 0;
    const verifyOwner = async ({account, webContents, owner, videoId, fallbackApi}) => {
      ownerChecks++;
      if (records.get(webContents)?.id !== account.id) return false;
      const current = await webContents.executeJavaScript(`(()=>{const e=document.querySelector('#message');return e?{messageId:e.dataset.messageId,videoId:e.dataset.videoId,fallbackApi:e.dataset.fallback}:null})()`);
      return current?.messageId === owner.resultMessageId && current.videoId === videoId && current.fallbackApi === fallbackApi;
    };
    const create = options => { const resolver = createVideoFallbackResolver({dataDir: profile, verifyOwner, timeoutMs: 2000, ...options}); resolvers.push(resolver); return resolver; };
    const input = async (view, mode, idless = false) => {
      const fallbackApi = base + '/video/fplay/fixture?mode=' + mode + '&signature=synthetic%20signature&codec_type=9&logo_type=preview';
      await view.wc.executeJavaScript(`(()=>{const e=document.querySelector('#message');e.dataset.messageId='fixture-message';e.dataset.videoId=${JSON.stringify(idless ? '' : 'fixture-video')};e.dataset.fallback=${JSON.stringify(fallbackApi)}})()`);
      return {account: {id: view.id, platform: 'doubao'}, webContents: view.wc,
        owner: {href: view.wc.getURL(), resultMessageId: 'fixture-message'}, videoId: idless ? '' : 'fixture-video', fallbackApi};
    };
    const resolver = create();
    assert.equal(requests.length, 0);
    let item = await input(a, 'success'), resolved = await resolver.resolve(item);
    assert.equal(resolved.url, finalURL); assert.equal(resolved.visualWatermarkVerified, false);
    assert.equal(requests.at(-1).cookie, 'synthetic_owner=a'); assert.equal(ownerChecks, 2);
    assert.deepEqual(await a.wc.executeJavaScript('[typeof require,typeof process]'), ['undefined', 'undefined']);
    assert.ok(windows.every(win => !win.isVisible()));
    checks.push('real Electron 45.6.0 hidden sandboxed owned page; resolver creation is inert and default Session.fetch sends only its own synthetic Cookie to real loopback TLS');
    resolved = await resolver.resolve(await input(b, 'success'));
    assert.equal(resolved.url, finalURL); assert.equal(requests.at(-1).cookie, 'synthetic_owner=b');
    assert.equal((await a.ses.cookies.get({url: base}))[0].value, 'a');
    checks.push('second real persistent partition sends a distinct synthetic Cookie; no cross-account jar mutation');
    assert.equal((await resolver.resolve(await input(a, 'encrypted'))).url, finalURL);
    assert.equal((await resolver.resolve(await input(a, 'idless', true))).source.videoId, '');
    checks.push('real JSON response uses imported URL codec for qAAB plus response key_seed; exact owner may approve an ID-less card');
    item = await input(b, 'success'); let before = requests.length;
    await assert.rejects(resolver.resolve({...item, account: {id: 'a', platform: 'doubao'}}), {code: 'VIDEO_FALLBACK_OWNER'});
    item = await input(a, 'success');
    await a.wc.executeJavaScript(`document.querySelector('#message').dataset.messageId='other-message'`);
    await assert.rejects(resolver.resolve(item), {code: 'VIDEO_FALLBACK_OWNER'});
    assert.equal(requests.length, before);
    checks.push('wrong account WebContents and stale exact message are rejected before any request');
    for (const mode of ['redirect', 'downgrade', 'html', 'mismatch']) {
      before = requests.length; const blockedBefore = blocked.length;
      await assert.rejects(resolver.resolve(await input(a, mode)), error => {
        assert.ok(['VIDEO_FALLBACK_NETWORK', 'VIDEO_FALLBACK_REDIRECT', 'VIDEO_FALLBACK_RESPONSE', 'VIDEO_FALLBACK_MISMATCH'].includes(error.code));
        assert.ok(!error.message.includes('synthetic-private')); return true;
      });
      assert.equal(requests.length, before + 1); assert.equal(blocked.length, blockedBefore);
    }
    assert.equal(requests.some(request => request.path.endsWith('/followed')), false);
    checks.push('real HTTPS 302 and HTTP downgrade are not followed; HTML and mismatched response IDs fail without response diagnostics');
    before = requests.length; item = await input(a, 'stale');
    const stale = resolver.resolve(item), staleRejected = assert.rejects(stale, {code: 'VIDEO_FALLBACK_OWNER'});
    await until(() => held?.mode === 'stale', 'stale metadata request');
    await a.wc.executeJavaScript(`document.querySelector('#message').dataset.messageId='recycled-message'`);
    held.res.setHeader('Content-Type', 'application/json'); held.res.end(JSON.stringify(payload('stale')));
    await staleRejected; assert.equal(requests.length, before + 1);
    checks.push('message reuse while a response is pending fails the second live owner check and publishes no URL');
    for (const mode of ['cancel', 'timeout', 'close', 'navigation']) {
      held = null; item = await input(a, mode); before = requests.length;
      const reader = create({timeoutMs: mode === 'timeout' ? 250 : 2000}), controller = new AbortController();
      const pending = reader.resolve({...item, signal: controller.signal});
      const rejected = assert.rejects(pending, {code: mode === 'timeout' ? 'VIDEO_FALLBACK_TIMEOUT' : mode === 'navigation' ? 'VIDEO_FALLBACK_OWNER' : 'VIDEO_FALLBACK_CANCELLED'});
      await until(() => held?.mode === mode, mode + ' pending TLS');
      const response = held.res;
      if (mode === 'cancel') controller.abort(Error('synthetic-private'));
      if (mode === 'close') await reader.close();
      if (mode === 'navigation') await a.win.loadURL('about:blank');
      await rejected;
      await until(() => response.destroyed, mode + ' real TLS request abort');
      assert.equal(requests.length, before + 1);
      if (mode === 'navigation') await loadSource(a);
    }
    checks.push('external cancel, timeout, service close and real main-frame navigation abort a single actual TLS read, without retry or success');
    assert.equal(blocked.length, 0, JSON.stringify(blocked));
    assert.ok(certificateChecks.every(item => item.host === 'owb-fallback.dola.com' && item.matched));
    result = {ok: true, electron: process.versions.electron, hidden: true, checks,
      metadataRequests: requests.length, accounts: 2, blockedRequests: blocked.length,
      transport: 'default owned Session.fetch; real loopback TLS with isolated process DNS allowlist, TEMP Session DIRECT and exact certificate pin',
      coverage: 'Synthetic metadata and Cookies only; no original app, shared profile, external network, real media, generation, authentication or payment.'};
  } catch (error) { result = {ok: false, checks, error: error.stack, diagnostics: {
    requests: requests.length, networkTrace, certificateChecks, protocolHits, proxyKinds,
    resolverRule: app.commandLine.getSwitchValue('host-resolver-rules'),
  }}; }
  finally {
    await Promise.allSettled(resolvers.map(resolver => resolver.close()));
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    for (const response of openResponses) response.destroy();
    for (const ses of sessions) { ses.setCertificateVerifyProc(null); await ses.closeAllConnections(); }
    if (server) await new Promise(resolve => server.close(resolve));
    await writeFile(path.join(directory, 'result.json'), JSON.stringify(result));
    app.exit(result.ok ? 0 : 1);
  }
}

try {
  await mkdir(profile);
  const python = `import sys,datetime\nfrom cryptography import x509\nfrom cryptography.x509.oid import NameOID\nfrom cryptography.hazmat.primitives import hashes,serialization\nfrom cryptography.hazmat.primitives.asymmetric import rsa\nkey=rsa.generate_private_key(public_exponent=65537,key_size=2048)\nname=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'OWB local fallback fixture')])\nnow=datetime.datetime.now(datetime.timezone.utc)\ncert=x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5)).not_valid_after(now+datetime.timedelta(days=1)).add_extension(x509.SubjectAlternativeName([x509.DNSName('owb-fallback.dola.com')]),critical=False).sign(key,hashes.SHA256())\nopen(sys.argv[1],'wb').write(cert.public_bytes(serialization.Encoding.PEM))\nopen(sys.argv[2],'wb').write(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))\n`;
  await command('python', ['-c', python, path.join(directory, 'cert.pem'), path.join(directory, 'key.pem')]);
  const imports = `import {app,BrowserWindow,session} from 'electron';import assert from 'node:assert/strict';import {readFile,writeFile} from 'node:fs/promises';import path from 'node:path';import {createServer as createHttpsServer} from 'node:https';import {X509Certificate,createHash,createCipheriv} from 'node:crypto';import {createVideoFallbackResolver} from ${JSON.stringify(pathToFileURL(path.join(root, 'electron/video-fallback-resolver.mjs')).href)};`;
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({type: 'module', main: 'main.mjs'}));
  await writeFile(path.join(directory, 'main.mjs'), imports + '\n' + nativeSmoke.toString() + `\napp.setPath('userData',${JSON.stringify(profile)});app.commandLine.appendSwitch('no-proxy-server');app.commandLine.appendSwitch('host-resolver-rules','MAP owb-fallback.dola.com 127.0.0.1, MAP * ~NOTFOUND');app.on('window-all-closed',()=>{});app.whenReady().then(()=>nativeSmoke(${JSON.stringify({directory, profile, output: path.join(root, 'test-results')})}));`);
  const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.env.OWB_ELECTRON || path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    [directory, '--disable-gpu', '--no-first-run', '--disable-background-networking'], {shell: false, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe']});
  let log = '', expired = false;
  child.stdout.on('data', part => { log = (log + part).slice(-6000); });
  child.stderr.on('data', part => { log = (log + part).slice(-6000); });
  const timer = setTimeout(() => { expired = true; child.kill(); }, 45000);
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  clearTimeout(timer);
  const result = JSON.parse(await readFile(path.join(directory, 'result.json'), 'utf8').catch(() => JSON.stringify({ok: false, error: log})));
  await mkdir(path.join(root, 'test-results'), {recursive: true});
  await writeFile(path.join(root, 'test-results/video-fallback-resolver-native.json'), JSON.stringify({...result, runner: {expired, exitCode}}, null, 2) + '\n');
  assert.equal(expired, false, log); assert.equal(exitCode, 0, result.error || log); assert.equal(result.ok, true, result.error);
  console.log(JSON.stringify(result, null, 2));
} finally {
  assert.equal(path.dirname(directory), await realpath(os.tmpdir()));
  assert.match(path.basename(directory), /^owb-fallback-native-/);
  await rm(directory, {recursive: true, force: true, maxRetries: 6, retryDelay: 150});
}
