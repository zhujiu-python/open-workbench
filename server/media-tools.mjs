import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const MAX_BYTES = 50 * 1024 * 1024;
const LICENSE_NOTE = '使用本机安装的 FFmpeg；本项目不附带其二进制。许可证以所选 FFmpeg 构建为准，启用 GPL 的构建需遵守相应 GPL 条款。导出会重编码并移除全部原声。';
function failure(message, status = 400) { return Object.assign(new Error(message), { status }); }
function cancelled() { return failure('本地导出已取消。', 409); }

/** Independent, bounded FFmpeg adapter. Remote URLs are never passed to FFmpeg. */
export function createMediaTools({ store, saveUpload, dataDir }) {
  const executable = process.env.OWB_FFMPEG || 'ffmpeg';
  const uploadRoot = path.resolve(dataDir, 'uploads');
  const tempRoot = path.resolve(os.tmpdir());
  const jobs = new Map();
  let active = null;
  let starting = false;
  let closing = false;
  let capability;

  // Spawn argument arrays bypass the command shell; retain only bounded diagnostics.
  function command(args, { cwd, timeout = 120000, job } = {}) {
    return new Promise((resolve, reject) => {
      if (job?.cancelled || closing) return reject(cancelled());
      const child = spawn(executable, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      let timedOut = false;
      const collect = chunk => { text = (text + chunk.toString()).slice(-12000); };
      child.stdout.on('data', collect); child.stderr.on('data', collect);
      if (job) job.child = child;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
      child.once('error', error => { clearTimeout(timer); if (job?.child === child) job.child = null; reject(failure(error.code === 'ENOENT' ? '未找到 FFmpeg，请安装并加入 PATH，或设置 OWB_FFMPEG 为可执行文件路径。' : 'FFmpeg 无法启动：' + error.message, 503)); });
      child.once('close', code => {
        clearTimeout(timer); if (job?.child === child) job.child = null;
        if (job?.cancelled || closing) reject(cancelled());
        else if (timedOut) reject(failure('FFmpeg 处理超时，已停止本地进程。', 504));
        else if (code !== 0) reject(failure('FFmpeg 处理失败：' + text.trim().slice(-1500), 422));
        else resolve(text);
      });
    });
  }

  async function status() {
    if (!capability) capability = command(['-version'], { timeout: 5000 }).then(text => ({ available: true, version: text.split(/\r?\n/)[0], licenseNote: LICENSE_NOTE })).catch(error => { capability = null; return { available: false, version: '', licenseNote: LICENSE_NOTE, error: error.message }; });
    return structuredClone(await capability);
  }
  function view(job) { return structuredClone(job.public); }
  function update(job, patch) { Object.assign(job.public, patch, { updatedAt: new Date().toISOString() }); }
  function getJob(id) { const job = jobs.get(id); if (!job) throw failure('本地导出任务不存在。', 404); return view(job); }
  function ensureActive(job) { if (job.cancelled || closing) throw cancelled(); }

  async function validate(projectId, options) {
    if (![720, 1080].includes(options.height) || ![24, 30].includes(options.fps)) throw failure('导出参数仅支持 720/1080 高度与 24/30 fps。');
    const state = store.snapshot ? store.snapshot() : structuredClone(store.state);
    const project = state.projects.find(item => item.id === projectId);
    if (!project) throw failure('项目不存在。', 404);
    const shots = project.shots.filter(shot => ['image', 'video'].includes(shot.kind));
    if (!shots.length) throw failure('项目中没有图片或视频分镜可导出。');
    if (shots.length > 20) throw failure('一次最多导出 20 个图片或视频分镜。');
    let duration = 0;
    const root = await realpath(uploadRoot);
    const inputs = [];
    for (let index = 0; index < shots.length; index++) {
      const shot = shots[index]; const label = `分镜“${shot.title || index + 1}”`;
      if (!Number.isFinite(shot.duration) || shot.duration < 0.1 || shot.duration > 300) throw failure(label + '时长需为 0.1—300 秒。');
      duration += shot.duration;
      if (duration > 300) throw failure('导出总时长最多 300 秒。');
      const match = typeof shot.result === 'string' && /^\/media\/([A-Za-z0-9_-]{1,100})$/.exec(shot.result);
      if (!match) throw failure(label + '需要已入库的本地图片或视频结果；缺失结果、外部链接与文字结果不能拼接，请先导入文件。');
      const asset = state.assets.find(item => item.id === match[1]);
      if (!asset?.storageFilename || asset.type !== shot.kind) throw failure(label + '对应的本地素材不存在或类型不匹配。');
      if (path.basename(asset.storageFilename) !== asset.storageFilename || /[\\/]/.test(asset.storageFilename)) throw failure('素材文件名无效。');
      let filename;
      try { filename = await realpath(path.join(uploadRoot, asset.storageFilename)); } catch { throw failure(label + '的素材文件不存在。'); }
      const relative = path.relative(root, filename);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw failure(label + '的素材不在本地上传目录。');
      const metadata = await stat(filename);
      if (!metadata.isFile() || !metadata.size || metadata.size > MAX_BYTES) throw failure(label + '的素材必须为不超过 50 MB 的本地文件。');
      inputs.push({ filename, kind: shot.kind, duration: shot.duration });
    }
    return { name: project.name || '未命名项目', inputs, duration, skippedShots: project.shots.length - shots.length };
  }

  // Cleanup only accepts a directory created by our own mkdtemp call in this process.
  async function clean(job) {
    if (!job.directory) return;
    const target = path.resolve(job.directory);
    if (path.dirname(target) !== tempRoot || !path.basename(target).startsWith('owb-render-')) throw new Error('拒绝清理非工作台临时目录。');
    await rm(target, { recursive: true, force: true, maxRetries: 3 });
    job.directory = null;
  }
  async function execute(job, specification, options) {
    const deadline = setTimeout(() => { job.timedOut = true; job.cancelled = true; job.child?.kill('SIGKILL'); }, 10 * 60 * 1000);
    try {
      job.directory = await mkdtemp(path.join(tempRoot, 'owb-render-'));
      const width = options.height * 16 / 9;
      const segments = [];
      for (let index = 0; index < specification.inputs.length; index++) {
        ensureActive(job);
        const input = specification.inputs[index];
        const suffix = path.extname(input.filename).toLowerCase();
        const source = `input-${String(index).padStart(3, '0')}${/^\.[a-z0-9]{1,8}$/.test(suffix) ? suffix : '.bin'}`;
        const segment = `segment-${String(index).padStart(3, '0')}.mp4`;
        await copyFile(input.filename, path.join(job.directory, source));
        ensureActive(job);
        update(job, { phase: 'normalizing', currentShot: index + 1, message: `正在处理分镜 ${index + 1}/${specification.inputs.length}` });
        const filter = `scale=${width}:${options.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${options.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${options.fps},tpad=stop_mode=clone:stop_duration=${input.duration},trim=duration=${input.duration},setpts=PTS-STARTPTS`;
        await command(['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', ...(input.kind === 'image' ? ['-loop', '1', '-framerate', String(options.fps)] : []), '-i', source, '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', filter, '-t', String(input.duration), '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-video_track_timescale', String(options.fps * 1000), '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', segment], { cwd: job.directory, job });
        if ((await stat(path.join(job.directory, segment))).size > MAX_BYTES) throw failure('单段编码结果超过 50 MB，请缩短分镜时长。', 413);
        segments.push(segment);
      }
      ensureActive(job); update(job, { phase: 'joining', message: '正在按分镜顺序拼接成片' });
      await writeFile(path.join(job.directory, 'list.ffconcat'), 'ffconcat version 1.0\n' + segments.map(segment => `file '${segment}'\n`).join(''), 'ascii');
      await command(['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-f', 'concat', '-safe', '1', '-i', 'list.ffconcat', '-map', '0:v:0', '-an', '-c', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', 'result.mp4'], { cwd: job.directory, job });
      ensureActive(job);
      const output = path.join(job.directory, 'result.mp4');
      const { size } = await stat(output);
      if (!size || size > MAX_BYTES) throw failure('成片超过 50 MB 入库上限，请减少分镜或总时长。', 413);
      update(job, { phase: 'saving', message: '正在保存成片到素材库' });
      const bytes = await readFile(output); ensureActive(job);
      // Once this write begins, cancelling is refused so a successful asset is never reported cancelled.
      job.committing = true;
      const asset = await saveUpload({ name: `${specification.name}-成片-${options.height}p.mp4`, mime: 'video/mp4', base64: bytes.toString('base64'), projectId: job.public.projectId });
      update(job, { status: 'completed', phase: 'completed', message: '静音成片已保存到素材库', asset, url: asset.url, size });
    } catch (error) {
      update(job, { status: job.cancelled && !job.timedOut ? 'cancelled' : 'failed', phase: 'finished', error: job.timedOut ? '导出超过 10 分钟，已停止本地进程。' : error.message, message: job.cancelled && !job.timedOut ? '导出已取消' : '导出失败' });
    } finally {
      clearTimeout(deadline);
      try { await clean(job); } catch { update(job, { cleanupWarning: '临时文件清理失败，请在系统临时目录检查 owb-render 目录。' }); }
      if (active === job) active = null;
    }
  }

  async function render(projectId, options = {}) {
    if (closing) throw failure('工作台正在退出。', 409);
    if (active || starting) throw failure('已有本地导出任务正在运行，请完成或取消后再试。', 409);
    starting = true;
    try {
      const normalized = { height: options.height ?? 720, fps: options.fps ?? 24 };
      const specification = await validate(projectId, normalized);
      const available = await status(); if (!available.available) throw failure(available.error, 503);
      if (closing) throw failure('工作台正在退出。', 409);
      const date = new Date().toISOString();
      const job = { directory: null, child: null, cancelled: false, timedOut: false, committing: false, public: { id: randomUUID(), projectId, status: 'running', phase: 'starting', height: normalized.height, fps: normalized.fps, duration: specification.duration, shotCount: specification.inputs.length, skippedShots: specification.skippedShots, currentShot: 0, createdAt: date, updatedAt: date, message: '准备本地静音成片导出' } };
      if (jobs.size >= 100) { const stale = [...jobs.entries()].find(([, item]) => item !== active); if (stale) jobs.delete(stale[0]); }
      jobs.set(job.public.id, job); active = job; job.promise = execute(job, specification, normalized);
      return view(job);
    } finally { starting = false; }
  }
  function cancel(id) {
    const job = jobs.get(id); if (!job) throw failure('本地导出任务不存在。', 404);
    if (job.public.status !== 'running') return view(job);
    if (job.committing) throw failure('成片正在入库，请等待保存完成。', 409);
    job.cancelled = true; update(job, { message: '正在取消并清理临时文件' }); job.child?.kill('SIGKILL'); return view(job);
  }
  async function close() { closing = true; if (active) { if (!active.committing) { active.cancelled = true; active.child?.kill('SIGKILL'); } await active.promise; } }
  return { status, render, getJob, cancel, close };
}
