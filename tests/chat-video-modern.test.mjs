import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, access, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

test('real hidden Electron modern model pointerdown/delayed owned menu regression', { timeout: 45000 }, async () => {
  const root = path.resolve(import.meta.dirname, '..'), temporaryRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temporaryRoot, 'owb-chat-modern-')), resultFile = path.join(directory, 'result.json');
  let child;
  try {
    const executable = process.env.OWB_ELECTRON || path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
    await access(executable);
    const fixture = pathToFileURL(path.join(root, 'tests/fixtures/chat-video-modern-electron.mjs')).href;
    await mkdir(path.join(directory, 'profile'));
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ type: 'module', main: 'main.mjs' }));
    await writeFile(path.join(directory, 'main.mjs'), `import ${JSON.stringify(fixture)};`);
    const env = { ...process.env, OWB_CHAT_MODERN_RESULT: resultFile, OWB_CHAT_MODERN_PROFILE: path.join(directory, 'profile') };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(executable, [directory, '--disable-gpu', '--no-first-run'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    let output = '';
    child.stderr.on('data', value => { output = (output + value).slice(-16000); });
    child.stdout.on('data', value => { output = (output + value).slice(-16000); });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 35000);
    let exit;
    try { exit = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); }); }
    finally { clearTimeout(timer); }
    const trace = await readFile(resultFile + '.trace', 'utf8').catch(() => 'no trace');
    assert.equal(timedOut, false, 'Hidden Electron fixture timed out: ' + trace + ' ' + output);
    assert.equal(exit, 0, 'Electron fixture exit: ' + trace + ' ' + output);
    const result = JSON.parse(await readFile(resultFile, 'utf8'));
    await mkdir(path.join(root, 'test-results'), { recursive: true });
    await writeFile(path.join(root, 'test-results/chat-video-modern-results.json'), JSON.stringify(result, null, 2) + '\n');
    assert.equal(result.ok, true, JSON.stringify(result, null, 2));
    assert.ok(result.checks.length >= 10);
    assert.equal(Object.values(result.syntheticSends).reduce((sum, count) => sum + count, 0), 3);
    assert.ok(Object.values(result.syntheticSends).every(count=>count===1));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    if (child?.exitCode === null) child.kill();
    if (path.dirname(directory) !== temporaryRoot || !path.basename(directory).startsWith('owb-chat-modern-')) throw Error('Unexpected fixture cleanup path');
    await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
