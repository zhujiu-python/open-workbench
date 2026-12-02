import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtemp, realpath, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'owb-dola-result-')));
const profile = path.join(directory, 'profile');
const fixture = await readFile(path.join(root, 'tests/fixtures/chat-video-driver-electron.mjs'), 'utf8');
const start = fixture.indexOf('function html(pathname) {'), end = fixture.indexOf('\nasync function fixture(', start);
assert.ok(start >= 0 && end > start);
const pageFactory = fixture.slice(start, end); // Our own synthetic page, never original code.

async function nativeSmoke({directory, profile, phase, pageFactory}) {
  const checks = [], modes = new Map(), hooked = new WeakSet(), sessions = new Set(), responses = new Set();
  const protocolErrors = [], processing = [], processingFailures = [], httpCalls = [], measurements = [], prompt = 'synthetic exact prompt\nsecond line';
  const countsFile = path.join(directory, 'counts.json'), descriptorFile = path.join(directory, 'descriptor.json');
  const counts = JSON.parse(await readFile(countsFile, 'utf8'));
  const raw = await readFile(path.join(directory, 'raw.mp4')), long = await readFile(path.join(directory, 'long.mp4'));
  // Keep the real MP4 box tree/video handler intact so production videoMime
  // accepts it, but replace only our fixture's compressed media payload. This
  // exercises the real processor/FFmpeg failure, not an earlier sniff rejection.
  const damaged = Buffer.from(raw);
  let damagedPayload = false;
  for (let offset = 0; offset + 8 <= damaged.length;) {
    const size = damaged.readUInt32BE(offset), type = damaged.subarray(offset + 4, offset + 8).toString('ascii');
    assert.ok(size >= 8 && offset + size <= damaged.length);
    if (type === 'mdat') { damaged.fill(0, offset + 8, offset + size); damagedPayload = true; }
    offset += size;
  }
  assert.equal(damagedPayload, true);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const trace = value => appendFileSync(path.join(directory, phase + '.trace'), value + '\n');
  const pause = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const countsSave = () => countWrites = countWrites.then(() => writeFile(countsFile, JSON.stringify(counts)));
  let desktop, web, workspace, tls, mediaOrigin, mediaHandlers, result, countWrites = Promise.resolve(), blocked = 0;
  const cert = await readFile(path.join(directory, 'cert.pem')), key = await readFile(path.join(directory, 'key.pem'));
  const pin = new X509Certificate(cert).fingerprint256;
  const accountId = ses => path.basename(ses.getStoragePath?.() || '').replace(/^owb-account-/, '');
  async function until(fn, label, timeout = 20000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const result = await fn(); if (result) return result; await pause(); }
    throw Error(label + ' deadline; protocol=' + JSON.stringify(protocolErrors));
  }
  async function files(directory) {
    const found = [];
    for (const item of await readdir(directory, {withFileTypes: true}).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))) {
      const file = path.join(directory, item.name);
      if (item.isSymbolicLink()) throw Error('Unexpected fixture symlink');
      if (item.isDirectory()) found.push(...await files(file));
      else if (item.isFile()) found.push(file);
    }
    return found;
  }
  const retainedRoot = path.join(profile, 'generated-video-processing');
  async function retained(bytes) {
    const expected = hash(bytes);
    for (const filename of await files(retainedRoot)) if (path.basename(filename).startsWith('input.') && hash(await readFile(filename)) === expected) return filename;
    return '';
  }
  const invokeTool = (tool, args) => {
    const result = spawnSync(tool, args, {windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
    assert.equal(result.status, 0, result.stderr); return result.stdout;
  };
  function mediaProbe(filename) {
    const probe = JSON.parse(invokeTool(process.env.OWB_FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', filename]));
    const video = probe.streams.find(stream => stream.codec_type === 'video'), audio = probe.streams.filter(stream => stream.codec_type === 'audio');
    assert.equal(video.width, 320); assert.equal(video.height, 180); assert.equal(audio.length, 1);
    return {width: video.width, height: video.height, duration: Number(probe.format.duration), audioTracks: audio.length};
  }
  function cornerMean(filename) {
    const frame = spawnSync(process.env.OWB_FFMPEG || 'ffmpeg', ['-v', 'error', '-i', filename, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], {windowsHide: true, maxBuffer: 2 * 1024 * 1024});
    assert.equal(frame.status, 0, String(frame.stderr)); let sum = 0, count = 0;
    for (let y = 166; y < 174; y++) for (let x = 300; x < 312; x++) for (let c = 0; c < 3; c++) { sum += frame.stdout[(y * 320 + x) * 3 + c]; count++; }
    return sum / count;
  }
  function makePage(pathname, config) {
    const make = new Function('base', 'scenario', 'activePlatform', 'prompt', 'pathname', pageFactory + '\nreturn html(pathname);');
    let text = make(mediaOrigin, config.scenario || 'normal', 'dola', prompt, pathname);
    const mediaPath = config.name === 'cancel' ? '/cancel.mp4' : config.name === 'failure' ? '/failure.mp4' : '/raw.mp4';
    const suffix = '?request=' + encodeURIComponent(config.requestId) + (config.name === 'marker' ? '&logo_type=unwatermarked' : '');
    text = text.replace("const element=document.createElement('video');element.src=", "const element=document.createElement('video');element.preload='none';element.src=");
    text = text.replaceAll('/media/new.mp4', mediaPath + suffix).replaceAll('/media/old.mp4', '/decoy.mp4' + suffix);
    text = text.replace('synthetic.sends++;', 'synthetic.sends++;void fetch("/__owb-result/submit",{method:"POST",body:JSON.stringify({requestId:window.smokeRequestId})});');
    text = text.replace('<script>', '<script>document.cookie=' + JSON.stringify('owb_dola_result=' + config.accountId + ';Domain=.dola.com;Path=/;SameSite=None;Secure') + ';');
    return text;
  }
  function hook(ses) {
    if (hooked.has(ses) || !ses.getStoragePath?.()?.includes('owb-account-')) return;
    hooked.add(ses); sessions.add(ses);
    ses.setCertificateVerifyProc((request, callback) => {
      let fingerprint = ''; try { fingerprint = new X509Certificate(request.certificate.data).fingerprint256; } catch {}
      callback(request.hostname === 'owb-dola-result.dola.com' && fingerprint === pin ? 0 : -2);
    });
    ses.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      const allowed = url.origin === mediaOrigin || url.origin === 'https://www.dola.com' && (url.pathname.startsWith('/chat') || url.pathname === '/__owb-result/submit' || url.pathname === '/favicon.ico');
      if (!allowed) blocked++;
      callback({cancel: !allowed});
    });
    ses.protocol.handle('https', async request => {
      try {
        const url = new URL(request.url), id = accountId(ses), config = modes.get(id) || {name: 'idle', requestId: 'idle', accountId: id};
        if (url.origin === mediaOrigin) {
          await ses.setProxy({mode: 'direct'});
          return ses.fetch(request, {bypassCustomProtocolHandlers: true, credentials: 'include', redirect: 'error'});
        }
        if (url.hostname === 'www.dola.com' && url.pathname === '/__owb-result/submit') {
          const data = JSON.parse(await request.text()), journal = JSON.parse(await readFile(path.join(profile, 'canvas-video-tasks.json'), 'utf8'));
          const job = journal.jobs.find(job => job.requestId === data.requestId);
          assert.ok(job.submittedAt); assert.equal(job.accountId, id); assert.equal(job.status, 'running');
          counts.submits[data.requestId] = (counts.submits[data.requestId] || 0) + 1; await countsSave();
          return new Response('{}', {headers: {'Content-Type': 'application/json'}});
        }
        if (url.hostname === 'www.dola.com' && url.pathname.startsWith('/chat')) {
          (counts.loads[config.requestId] ??= []).push(url.pathname); await countsSave();
          return new Response(makePage(url.pathname, config), {headers: {'Content-Type': 'text/html; charset=utf-8'}});
        }
        if (url.hostname === 'www.dola.com' && url.pathname === '/favicon.ico') return new Response(null, {status: 204});
        blocked++; return new Response('Synthetic HTTPS route blocked', {status: 403});
      } catch (error) { protocolErrors.push(error.stack); return new Response('Fixture contract error', {status: 500}); }
    });
  }
  const call = async (route, method = 'GET', body) => {
    httpCalls.push({method, route: route.split('?')[0]});
    const response = await fetch(web.url + '/api' + route, {method, ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})});
    return {status: response.status, value: await response.json()};
  };
  const coords = input => Object.fromEntries(['canvasId', 'nodeId', 'requestId'].map(key => [key, input[key]]));
  const statusRoute = input => '/canvas/generations/by-request?' + new URLSearchParams(coords(input));
  const assets = async () => (await call('/state')).value.assets;
  const stored = async input => JSON.parse(await readFile(path.join(profile, 'canvas-video-tasks.json'), 'utf8')).jobs.find(job => job.requestId === input.requestId);
  async function fresh(account, name, requestId, scenario = 'normal') {
    modes.set(account.id, {name, requestId, scenario, accountId: account.id});
    await desktop.openAccount(account); const wc = desktop.getView(account.id).webContents;
    await wc.loadURL('https://www.dola.com/chat/'); await wc.executeJavaScript('window.smokeRequestId=' + JSON.stringify(requestId) + ';window.ready===true');
    assert.equal(await wc.executeJavaScript('typeof require'), 'undefined'); return wc;
  }
  async function complete(input) {
    return until(async () => {
      const job = await stored(input);
      if (['unknown', 'failed', 'cancelled'].includes(job.status)) throw Error('Unexpected job terminal ' + JSON.stringify({status: job.status, stage: job.stage, message: job.message}));
      return job.status === 'succeeded' && job;
    }, 'generation completion');
  }
  try {
    assert.equal(process.versions.electron, '45.6.0');
    tls = createHttpsServer({cert, key}, async (req, res) => {
      const url = new URL(req.url, mediaOrigin), requestId = url.searchParams.get('request');
      responses.add(res); res.once('close', () => responses.delete(res));
      try {
        const config = [...modes.values()].find(mode => mode.requestId === requestId);
        assert.ok(config, 'media must belong to a known synthetic request');
        assert.equal(req.headers.cookie, 'owb_dola_result=' + config.accountId);
        const value = counts.media[requestId] ??= {requests: 0, accountIds: []}; value.requests++; value.accountIds.push(config.accountId); await countsSave();
        const bytes = url.pathname === '/failure.mp4' ? damaged : url.pathname === '/cancel.mp4' ? long : raw;
        res.writeHead(200, {'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length)}); res.end(bytes);
      } catch (error) { protocolErrors.push(error.stack); res.writeHead(500); res.end(); }
    });
    await new Promise(resolve => tls.listen(0, '127.0.0.1', resolve));
    mediaOrigin = 'https://owb-dola-result.dola.com:' + tls.address().port;
    app.on('session-created', hook);
    dialog.showMessageBox = async () => { throw Error('Fixture must not request dialogs'); };
    desktop = createDesktopManager({dataDir: profile, showWindows: false, getAccounts: () => web?.store.snapshot().accounts ?? []});
    const originalConfigure = desktop.configureCanvasVideoMedia;
    desktop.configureCanvasVideoMedia = handlers => { mediaHandlers = handlers; return originalConfigure(handlers); };
    const originalPrepare = desktop.prepareGeneratedVideo;
    desktop.prepareGeneratedVideo = async input => {
      try {
        const result = await originalPrepare(input);
        processing.push({platform: input.account.platform, generationMode: input.generationMode, ...result.processing});
        return result;
      } catch (error) { processingFailures.push({code: error.code, message: error.message}); throw error; }
    };
    await desktop.ready(); web = await createWorkbenchServer({dataDir: profile, desktop, port: 0});
    workspace = new BrowserWindow({show: false, width: 1440, height: 900, webPreferences: securePreferences()});
    await workspace.loadURL(web.url + '/api/health'); desktop.bindWorkspace(workspace, web.url);
    desktop.setView({visible: true, bounds: {x: 268, y: 100, width: 1100, height: 720}});
    if (phase === 'initial') {
      const a = (await call('/accounts', 'POST', {platform: 'dola', name: 'Synthetic Dola result A'})).value;
      const b = (await call('/accounts', 'POST', {platform: 'dola', name: 'Synthetic Dola result B'})).value;
      const names = ['ordinary', 'marker', 'failure', 'cancel', 'restart'];
      const board = (await call('/boards', 'POST', {version: 2, title: 'Synthetic Dola processing', nodes: names.map((id, i) => ({id, type: 'config', title: id, x: i * 350, y: 0, width: 340, height: 240, config: {mode: 'video', platform: 'dola', model: 'seedance2.0fast', generationMode: 'chat', duration: 10, ratio: '16:9', prompt, accountId: a.id}})), edges: []})).value;
      const request = (name, account = a) => ({canvasId: board.id, nodeId: name, requestId: 'dola-processing-' + name, kind: 'video', platform: 'dola', model: 'seedance2.0fast', generationMode: 'chat', duration: 10, ratio: '16:9', prompt, accountId: account.id, references: []});
      const ordinary = request('ordinary'), wc = await fresh(a, 'ordinary', ordinary.requestId);
      assert.equal((await call('/canvas/generations', 'POST', ordinary)).status, 202);
      const done = await complete(ordinary), ordinaryFile = fileURLToPath(done.results[0].source.url), bytes = await readFile(ordinaryFile);
      assert.notDeepEqual(bytes, raw); const beforeProbe = mediaProbe(path.join(directory, 'raw.mp4')), afterProbe = mediaProbe(ordinaryFile);
      assert.ok(Math.abs(beforeProbe.duration - afterProbe.duration) < 0.2);
      const sourceCornerMean = cornerMean(path.join(directory, 'raw.mp4')), processedCornerMean = cornerMean(ordinaryFile);
      assert.ok(sourceCornerMean > 200); assert.ok(processedCornerMean < 160);
      measurements.push({...afterProbe, sourceBytes: raw.length, outputBytes: bytes.length, sourceCornerMean, processedCornerMean});
      assert.equal(processing.at(-1).method, 'ffmpeg-delogo'); assert.equal(processing.at(-1).widthPercent, 17); assert.equal(processing.at(-1).heightPercent, 10);
      assert.equal(processing.at(-1).visualWatermarkVerified, false);
      assert.equal((await assets()).find(asset => asset.id === done.results[0].source.resourceId).mime, 'video/mp4');
      assert.equal(await wc.executeJavaScript('window.synthetic.sends'), 1);
      assert.equal((await call('/canvas/generations', 'POST', ordinary)).value.taskId, done.id);
      assert.equal((await files(retainedRoot)).length, 0);
      checks.push('production HTTP -> one durable native Dola send -> owned Session Cookie over real TLS -> actual FFmpeg 17/10 delogo -> canonical saveUpload asset; bytes/corner change and 320x180 duration/audio remain valid'); trace(checks.at(-1));
      const marker = request('marker', b); await fresh(b, 'marker', marker.requestId);
      await call('/canvas/generations', 'POST', marker); const marked = await complete(marker);
      assert.deepEqual(await readFile(fileURLToPath(marked.results[0].source.url)), raw);
      assert.equal(processing.at(-1).method, 'source-marker'); assert.equal((await files(retainedRoot)).length, 0);
      assert.deepEqual([...new Set(counts.media[ordinary.requestId].accountIds)], [a.id]);
      assert.deepEqual([...new Set(counts.media[marker.requestId].accountIds)], [b.id]);
      checks.push('exact logo_type=unwatermarked bypass preserves original bytes in a second real Session; no local run directory or cross-account Cookie use'); trace(checks.at(-1));
      const doubao = (await call('/accounts', 'POST', {platform: 'doubao', name: 'Synthetic canvas boundary'})).value;
      const canvasRequest = 'dola-processing-canvas-boundary'; modes.set(doubao.id, {name: 'canvas-boundary', requestId: canvasRequest, accountId: doubao.id});
      const ownSession = session.fromPartition('persist:owb-account-' + doubao.id); hook(ownSession);
      await ownSession.cookies.set({url: mediaOrigin, name: 'owb_dola_result', value: doubao.id, domain: '.dola.com', secure: true, sameSite: 'no_restriction', path: '/'});
      const processCount = processing.length;
      const canvas = await mediaHandlers.saveResult({url: mediaOrigin + '/raw.mp4?request=' + canvasRequest, account: doubao, generationMode: 'canvas', requestId: canvasRequest, signal: new AbortController().signal});
      assert.deepEqual(await readFile(fileURLToPath(canvas.url)), raw); assert.equal(processing.length, processCount);
      checks.push('internal production saveResult callback for Doubao canvas never calls Dola processing and saves identical bytes; this boundary assertion is not a canvas-generation UI test'); trace(checks.at(-1));
      const failure = request('failure'); await fresh(a, 'failure', failure.requestId);
      const beforeFailure = (await assets()).length; const failedTask = (await call('/canvas/generations', 'POST', failure)).value;
      const failed = await until(async () => { const value = await stored(failure); return value.status === 'unknown' && value.stage === 'unconfirmed' && value; }, 'actual FFprobe failure');
      assert.match(failed.message, /本机处理|原片/); assert.equal((await assets()).length, beforeFailure);
      const retainedFailure = await retained(damaged); assert.ok(retainedFailure);
      await call('/canvas/generations/' + failedTask.taskId + '/cancel', 'POST', coords(failure));
      assert.equal(processingFailures.at(-1).code, 'GENERATED_VIDEO_PROCESS');
      checks.push('real MP4 box structure with corrupted compressed media reaches the actual processor/FFmpeg failure, publishes no asset and retains exact downloaded input before tracking is cancelled'); trace(checks.at(-1));
      const cancel = request('cancel'); await fresh(a, 'cancel', cancel.requestId);
      const beforeCancel = (await assets()).length, cancelTask = (await call('/canvas/generations', 'POST', cancel)).value;
      await until(async () => (await files(retainedRoot)).some(file => path.basename(file) === 'output.mp4'), 'actual FFmpeg in-flight temporary output');
      assert.equal((await stored(cancel)).status, 'running');
      assert.equal((await call('/canvas/generations/' + cancelTask.taskId + '/cancel', 'POST', coords(cancel))).value.cancelled, true);
      await until(async () => (await stored(cancel)).status === 'cancelled', 'cancel terminal');
      await pause(300); assert.equal((await assets()).length, beforeCancel);
      const retainedCancel = await retained(long); assert.ok(retainedCancel);
      checks.push('HTTP cancel after actual FFmpeg output begins stops reception, publishes no asset and keeps the exact downloaded original'); trace(checks.at(-1));
      const restart = request('restart'); await fresh(a, 'restart', restart.requestId, 'old-only');
      await call('/canvas/generations', 'POST', restart);
      await until(async () => { const value = await stored(restart); return value.status === 'running' && value.owner?.conversationId === '1000001'; }, 'persisted pending conversation');
      assert.equal(counts.submits[restart.requestId], 1); assert.equal(counts.media[restart.requestId], undefined);
      await writeFile(descriptorFile, JSON.stringify({a, b, ordinary, marker, failure, cancel, restart, retained: [retainedFailure, retainedCancel].map(file => ({relative: path.relative(profile, file), hash: file === retainedFailure ? hash(damaged) : hash(long)})), ordinaryHash: hash(bytes), rawHash: hash(raw)}));
      checks.push('one send and exact pending Dola conversation are durably recorded before stopping the first process, without receiving a result'); trace(checks.at(-1));
    } else {
      const descriptor = JSON.parse(await readFile(descriptorFile, 'utf8')), before = structuredClone(counts.submits);
      modes.set(descriptor.a.id, {name: 'restart', requestId: descriptor.restart.requestId, scenario: 'normal', accountId: descriptor.a.id});
      assert.equal(desktop.tabs().tabs.length, 0);
      assert.equal((await stored(descriptor.restart)).status, 'unknown');
      assert.equal(desktop.tabs().tabs.length, 0); assert.deepEqual(counts.submits, before);
      // Passive status may first navigate to the recorded conversation and
      // return unknown/waiting. Continue status reads only; never POST again.
      const recovered = await until(async () => {
        const value = (await call(statusRoute(descriptor.restart))).value;
        if (['failed', 'cancelled'].includes(value.status) || value.status === 'unknown' && value.stage === 'blocked') throw Error('Restart status failed: ' + JSON.stringify(value));
        return value.status === 'succeeded' && value;
      }, 'passive restarted conversation completion');
      assert.deepEqual(counts.submits, before);
      assert.equal(await desktop.getView(descriptor.a.id).webContents.executeJavaScript('window.synthetic.sends'), 0);
      const loaded = counts.loads[descriptor.restart.requestId].filter(value => value === '/chat/1000001'); assert.equal(loaded.length, 1);
      const final = fileURLToPath(recovered.results[0].source.url); assert.notDeepEqual(await readFile(final), raw); mediaProbe(final);
      for (const item of descriptor.retained) assert.equal(hash(await readFile(path.join(profile, item.relative))), item.hash);
      assert.equal((await stored(descriptor.cancel)).status, 'cancelled'); assert.equal((await stored(descriptor.failure)).status, 'cancelled');
      assert.equal((await assets()).length, 4);
      assert.ok(httpCalls.length > 0 && httpCalls.every(call => call.method === 'GET'));
      checks.push('second real process queries only the persisted Dola conversation, performs no new Enter, processes and publishes one result, and preserves failure/cancel originals across restart'); trace(checks.at(-1));
    }
    assert.equal(hash(await readFile(path.join(directory, 'raw.mp4'))), hash(raw));
    assert.equal(hash(await readFile(path.join(directory, 'long.mp4'))), hash(long));
    assert.ok(Object.values(counts.submits).every(value => value === 1));
    assert.equal(blocked, 0); assert.deepEqual(protocolErrors, []); assert.equal(workspace.isVisible(), false);
    result = {ok: true, checks, electron: process.versions.electron, hidden: true, submits: counts.submits,
      media: Object.fromEntries(Object.entries(counts.media).map(([key, value]) => [key, {requests: value.requests, ownedAccounts: new Set(value.accountIds).size}])),
      assetCount: (await assets()).length, processing, measurements, failureCodes: processingFailures.map(value => value.code),
      httpMethods: [...new Set(httpCalls.map(value => value.method))], blockedExternal: blocked};
  } catch (error) { result = {ok: false, checks, error: error.stack, protocolErrors, processingFailures}; }
  finally {
    await web?.close().catch(error => { result = {...result, ok: false, cleanup: error.stack}; });
    await desktop?.close().catch(error => { result = {...result, ok: false, cleanup: error.stack}; });
    if (workspace && !workspace.isDestroyed()) workspace.destroy();
    for (const response of responses) response.destroy();
    for (const ses of sessions) { ses.setCertificateVerifyProc(null); await ses.closeAllConnections(); }
    if (tls) await new Promise(resolve => tls.close(resolve));
    await countWrites; await writeFile(path.join(directory, phase + '.json'), JSON.stringify(result));
    app.exit(result.ok ? 0 : 1);
  }
}

async function command(executable, args) {
  const result = spawnSync(executable, args, {windowsHide: true, encoding: 'utf8', maxBuffer: 3 * 1024 * 1024});
  assert.equal(result.status, 0, result.stderr || result.error?.message); return result.stdout;
}
try {
  await mkdir(profile);
  for (const [name, seconds] of [['raw', 1.2], ['long', 180]]) await command(process.env.OWB_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(seconds), '-vf', 'drawbox=x=300:y=166:w=12:h=8:color=white:t=fill', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-shortest', '-movflags', '+faststart', path.join(directory, name + '.mp4')]);
  const python = `import sys,datetime\nfrom cryptography import x509\nfrom cryptography.x509.oid import NameOID\nfrom cryptography.hazmat.primitives import hashes,serialization\nfrom cryptography.hazmat.primitives.asymmetric import rsa\nkey=rsa.generate_private_key(public_exponent=65537,key_size=2048)\nname=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'OWB local Dola result fixture')])\nnow=datetime.datetime.now(datetime.timezone.utc)\ncert=x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5)).not_valid_after(now+datetime.timedelta(days=1)).add_extension(x509.SubjectAlternativeName([x509.DNSName('owb-dola-result.dola.com')]),critical=False).sign(key,hashes.SHA256())\nopen(sys.argv[1],'wb').write(cert.public_bytes(serialization.Encoding.PEM))\nopen(sys.argv[2],'wb').write(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))\n`;
  await command('python', ['-c', python, path.join(directory, 'cert.pem'), path.join(directory, 'key.pem')]);
  await writeFile(path.join(directory, 'counts.json'), JSON.stringify({submits: {}, media: {}, loads: {}}));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({type: 'module', main: 'main.mjs'}));
  const imports = `import {app,BrowserWindow,session,dialog} from 'electron';import assert from 'node:assert/strict';import path from 'node:path';import {readFile,writeFile,readdir} from 'node:fs/promises';import {appendFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';import {createHash,X509Certificate} from 'node:crypto';import {spawnSync} from 'node:child_process';import {createServer as createHttpsServer} from 'node:https';import {createDesktopManager,securePreferences} from ${JSON.stringify(pathToFileURL(path.join(root, 'electron/runtime.mjs')).href)};import {createWorkbenchServer} from ${JSON.stringify(pathToFileURL(path.join(root, 'server/index.mjs')).href)};`;
  const results = [];
  for (const phase of ['initial', 'restart']) {
    const main = imports + '\n' + nativeSmoke.toString() + `\napp.setPath('userData',${JSON.stringify(profile)});app.commandLine.appendSwitch('no-proxy-server');app.commandLine.appendSwitch('host-resolver-rules','MAP owb-dola-result.dola.com 127.0.0.1, EXCLUDE 127.0.0.1, MAP * ~NOTFOUND');app.on('window-all-closed',()=>{});app.whenReady().then(()=>nativeSmoke(${JSON.stringify({directory, profile, phase, pageFactory})}));`;
    await writeFile(path.join(directory, 'main.mjs'), main); await command(process.execPath, ['--check', path.join(directory, 'main.mjs')]);
    const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(process.env.OWB_ELECTRON || path.join(root, 'node_modules/electron/dist/electron.exe'), [directory, '--disable-gpu', '--no-first-run', '--disable-background-networking'], {windowsHide: true, shell: false, env, stdio: ['ignore', 'pipe', 'pipe']});
    let log = '', expired = false;
    child.stdout.on('data', part => { log = (log + part).slice(-6000); }); child.stderr.on('data', part => { log = (log + part).slice(-6000); });
    const timer = setTimeout(() => { expired = true; child.kill(); }, 60000);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); }); clearTimeout(timer);
    const trace = await readFile(path.join(directory, phase + '.trace'), 'utf8').catch(() => '');
    const value = JSON.parse(await readFile(path.join(directory, phase + '.json'), 'utf8').catch(() => JSON.stringify({ok: false, error: log})));
    await mkdir(path.join(root, 'test-results'), {recursive: true});
    await writeFile(path.join(root, 'test-results/dola-result-processing-last.json'), JSON.stringify({phase, ...value, runner: {expired, exitCode: code}, trace}, null, 2));
    await writeFile(path.join(root, 'test-results/dola-result-processing-' + phase + '.json'), JSON.stringify({phase, ...value, runner: {expired, exitCode: code}, trace}, null, 2));
    assert.equal(expired, false, trace + log); assert.equal(code, 0, JSON.stringify(value)); assert.equal(value.ok, true, value.error);
    results.push({phase, ...value, runner: {expired, exitCode: code}});
  }
  const report = {ok: true, date: '2026-12-03', node: process.version, syntheticOnly: true, results,
    fixtureSHA256: createHash('sha256').update(await readFile(path.join(directory, 'raw.mp4'))).digest('hex'),
    coverage: 'Production hidden manager/HTTP/chat driver/owned Session -> real loopback TLS -> real FFmpeg -> saveUpload; two independent Electron processes; no original program, real platform, real Cookie, model request or algorithm-equivalence claim.'};
  await writeFile(path.join(root, 'test-results/dola-result-processing-native.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  assert.equal(path.dirname(directory), await realpath(os.tmpdir())); assert.match(path.basename(directory), /^owb-dola-result-/);
  await rm(directory, {recursive: true, force: true, maxRetries: 6, retryDelay: 150});
}
