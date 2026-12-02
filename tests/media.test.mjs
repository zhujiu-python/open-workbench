import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.mjs';
import { createMediaTools } from '../server/media-tools.mjs';

function run(executable, args, cwd) {
  return new Promise((resolve, reject) => { const child = spawn(executable, args, { cwd, shell: false, windowsHide: true }); let output = ''; child.stdout.on('data', chunk => output += chunk); child.stderr.on('data', chunk => output += chunk); child.once('error', reject); child.once('close', code => code === 0 ? resolve(output) : reject(new Error(output))); });
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'owb-media-test-')); const uploads = path.join(directory, 'uploads'); await mkdir(uploads);
  const store = await new Store(directory).initialize();
  const saveUpload = async input => { const id = 'rendered'; const filename = `${id}.mp4`; await writeFile(path.join(uploads, filename), Buffer.from(input.base64, 'base64')); const asset = { id, type: 'video', name: input.name, mime: input.mime, storageFilename: filename, url: `/media/${id}`, projectId: input.projectId }; await store.update(state => state.assets.push(asset)); return asset; };
  const tools = createMediaTools({ store, saveUpload, dataDir: directory });
  t.after(async () => { await tools.close(); await rm(directory, { recursive: true, force: true }); });
  return { directory, uploads, store, tools };
}
async function done(tools, id) { const deadline = Date.now() + 60000; while (Date.now() < deadline) { const job = tools.getJob(id); if (job.status !== 'running') return job; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('本地媒体任务未在 60 秒内完成'); }

test('media: real FFmpeg normalizes a still and a shorter clip, joins silently and saves an asset', { timeout: 90000 }, async t => {
  const { tools, uploads, store } = await fixture(t); const status = await tools.status(); assert.equal(status.available, true, status.error); assert.match(status.version, /ffmpeg version/);
  const ffmpeg = process.env.OWB_FFMPEG || 'ffmpeg';
  await run(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120', '-frames:v', '1', '-threads', '1', 'red.png'], uploads);
  await run(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=128x192:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '0.25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-threads', '1', 'blue.mp4'], uploads);
  await store.update(state => { state.assets.push({ id: 'red', type: 'image', storageFilename: 'red.png' }, { id: 'blue', type: 'video', storageFilename: 'blue.mp4' }); state.projects.push({ id: 'film', name: '合成测试', shots: [{ id: 'one', title: '红色图片', kind: 'image', result: '/media/red', duration: 0.5 }, { id: 'two', title: '蓝色视频', kind: 'video', result: '/media/blue', duration: 0.5 }] }); });
  const started = await tools.render('film', { height: 720, fps: 24 }); assert.equal(started.status, 'running');
  const result = await done(tools, started.id); assert.equal(result.status, 'completed', result.error); assert.equal(result.url, '/media/rendered'); assert.equal(store.state.assets.at(-1).projectId, 'film');
  const raw = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path.join(uploads, 'rendered.mp4')]); const probe = JSON.parse(raw);
  assert.equal(probe.streams.length, 1); assert.equal(probe.streams[0].codec_type, 'video'); assert.equal(probe.streams[0].width, 1280); assert.equal(probe.streams[0].height, 720); assert.equal(probe.streams[0].r_frame_rate, '24/1'); assert.ok(Math.abs(Number(probe.format.duration) - 1) < 0.12, probe.format.duration); assert.ok((await readFile(path.join(uploads, 'rendered.mp4'))).length > 0);
  t.diagnostic(`FFmpeg: ${status.version}; output: 1280x720, 24 fps, ${probe.format.duration}s, one video stream, no audio`);
});

test('media: rejects external or missing results and enforces limits before rendering', async t => {
  const { tools, store } = await fixture(t);
  await store.update(state => state.projects.push({ id: 'external', shots: [{ title: '外链', kind: 'video', result: 'https://example.invalid/never-fetch.mp4', duration: 5 }] }, { id: 'missing', shots: [{ kind: 'image', result: '', duration: 5 }] }, { id: 'long', shots: [{ kind: 'video', result: '/media/nope', duration: 301 }] }));
  await assert.rejects(tools.render('external'), /本地图片或视频结果/); await assert.rejects(tools.render('missing'), /本地图片或视频结果/); await assert.rejects(tools.render('long'), /0.1—300/); await assert.rejects(tools.render('external', { height: 999, fps: 24 }), /720\/1080/);
});

test('media: cancellation stops a local job without creating a result asset', { timeout: 30000 }, async t => {
  const { tools, uploads, store } = await fixture(t);
  await run(process.env.OWB_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=160x120', '-frames:v', '1', '-threads', '1', 'green.png'], uploads);
  await store.update(state => { state.assets.push({ id: 'green', type: 'image', storageFilename: 'green.png' }); state.projects.push({ id: 'cancel', name: '取消测试', shots: [{ kind: 'image', result: '/media/green', duration: 30 }] }); });
  const job = await tools.render('cancel', { height: 1080, fps: 30 }); await assert.rejects(tools.render('cancel'), /已有本地导出任务/);
  const deadline = Date.now() + 5000;
  while (tools.getJob(job.id).currentShot < 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(tools.getJob(job.id).status, 'running'); assert.equal(tools.getJob(job.id).currentShot, 1); tools.cancel(job.id);
  const result = await done(tools, job.id); assert.equal(result.status, 'cancelled'); assert.equal(store.state.assets.length, 1); assert.equal(result.asset, undefined);
  await tools.close(); assert.ok((await readFile(path.join(uploads, 'green.png'))).length > 0, '清理不能删除用户素材');
});
