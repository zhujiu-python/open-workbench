import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, unlink } from 'node:fs/promises';

const formats = new Map([
  ['.png', ['image', 'image/png']], ['.jpg', ['image', 'image/jpeg']], ['.jpeg', ['image', 'image/jpeg']],
  ['.webp', ['image', 'image/webp']], ['.gif', ['image', 'image/gif']], ['.avif', ['image', 'image/avif']],
  ['.bmp', ['image', 'image/bmp']], ['.mp4', ['video', 'video/mp4']], ['.webm', ['video', 'video/webm']],
  ['.mov', ['video', 'video/quicktime']], ['.m4v', ['video', 'video/x-m4v']], ['.mkv', ['video', 'video/x-matroska']],
  ['.mp3', ['audio', 'audio/mpeg']], ['.wav', ['audio', 'audio/wav']], ['.m4a', ['audio', 'audio/mp4']],
  ['.ogg', ['audio', 'audio/ogg']], ['.aac', ['audio', 'audio/aac']], ['.flac', ['audio', 'audio/flac']], ['.pdf', ['document', 'application/pdf']],
  ['.txt', ['document', 'text/plain']], ['.json', ['document', 'application/json']],
]);
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const unavailable = () => new Error('文件已变更或不在当前目录，请刷新素材库。');

/** Node-only directory adapter. The renderer receives opaque IDs, never file paths. */
export function createDownloadLibrary({ initialDirectory, dialog, shell, getWindow = () => undefined, onDirectoryChanged } = {}) {
  if (typeof initialDirectory !== 'string' || !path.isAbsolute(initialDirectory)) throw new TypeError('素材库需要明确的绝对目录。');
  let directory = path.resolve(initialDirectory), closed = false, rootIdentity = '', rootPath = '';
  let queue = Promise.resolve();
  const entries = new Map(), byName = new Map();
  const assertOpen = () => { if (closed) throw new Error('素材库已关闭。'); };
  const run = fn => {
    const operation = queue.then(() => { assertOpen(); return fn(); });
    queue = operation.catch(() => {});
    return operation;
  };
  const clearEntries = () => { entries.clear(); byName.clear(); };

  async function inspectDirectory(candidate, create = false) {
    if (create) await mkdir(candidate, { recursive: true });
    const stat = await lstat(candidate);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('素材库目录必须是普通目录。');
    const canonical = await realpath(candidate);
    assertOpen();
    return { canonical, identity: identity(stat) };
  }

  async function currentRoot() {
    const root = await inspectDirectory(directory, true);
    if (rootIdentity && (root.identity !== rootIdentity || !samePath(root.canonical, rootPath))) {
      clearEntries();
      throw new Error('素材库目录已变更，请重新选择目录。');
    }
    rootIdentity = root.identity; rootPath = root.canonical;
    return root;
  }

  async function listFiles(query = '') {
    const root = await currentRoot(), found = new Set(), files = [];
    for (const item of await readdir(root.canonical, { withFileTypes: true })) {
      if (!item.isFile() || item.isSymbolicLink()) continue;
      const filename = path.join(root.canonical, item.name);
      try {
        const stat = await lstat(filename);
        if (!stat.isFile() || stat.isSymbolicLink() || !samePath(path.dirname(await realpath(filename)), root.canonical)) continue;
        found.add(item.name);
        const prior = byName.get(item.name), stamp = identity(stat);
        let entry = prior && entries.get(prior);
        if (!entry || entry.identity !== stamp) {
          if (prior) entries.delete(prior);
          entry = { id: randomUUID(), name: item.name, identity: stamp, rootIdentity: root.identity };
          entries.set(entry.id, entry); byName.set(item.name, entry.id);
        }
        const [type, mime] = formats.get(path.extname(item.name).toLowerCase()) || ['other', 'application/octet-stream'];
        files.push({ id: entry.id, name: item.name, size: stat.size, modifiedAt: stat.mtime.toISOString(), type, mime });
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
    }
    for (const [name, id] of byName) if (!found.has(name)) { byName.delete(name); entries.delete(id); }
    const needle = String(query ?? '').trim().toLowerCase();
    const matched = files.filter(file => file.name.toLowerCase().includes(needle)).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    assertOpen();
    return { directory, files: matched, count: matched.length };
  }

  async function resolveFile(id) {
    assertOpen();
    const entry = typeof id === 'string' && entries.get(id);
    if (!entry) throw unavailable();
    const root = await currentRoot();
    if (entry.rootIdentity !== root.identity) throw unavailable();
    const filename = path.join(root.canonical, entry.name);
    try {
      const stat = await lstat(filename), canonical = await realpath(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || identity(stat) !== entry.identity || !samePath(path.dirname(canonical), root.canonical)) throw unavailable();
      const again = await inspectDirectory(directory);
      if (again.identity !== root.identity || !samePath(again.canonical, root.canonical)) throw unavailable();
      assertOpen();
      return { filename: canonical, mime: formats.get(path.extname(entry.name).toLowerCase())?.[1] || 'application/octet-stream', size: stat.size };
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw unavailable();
      throw error;
    }
  }

  async function invokeDialog(method, options) {
    if (typeof dialog?.[method] !== 'function') throw new Error('当前环境不支持原生文件对话框。');
    const window = getWindow();
    return window ? dialog[method](window, options) : dialog[method](options);
  }

  async function openPath(filename) {
    if (typeof shell?.openPath !== 'function') throw new Error('当前环境不支持打开文件。');
    const message = await shell.openPath(filename);
    if (message) throw new Error(String(message));
    return { ok: true };
  }

  return {
    list: query => run(() => listFiles(query)),
    chooseDirectory: () => run(async () => {
      const result = await invokeDialog('showOpenDialog', { title: '选择下载文件夹', defaultPath: directory, properties: ['openDirectory', 'createDirectory'] });
      assertOpen();
      if (result.canceled || !result.filePaths?.length) return { canceled: true };
      const selected = path.resolve(result.filePaths[0]);
      const root = await inspectDirectory(selected);
      await onDirectoryChanged?.(selected);
      assertOpen();
      directory = selected; rootPath = root.canonical; rootIdentity = root.identity; clearEntries();
      return listFiles();
    }),
    openFolder: () => run(async () => openPath((await currentRoot()).canonical)),
    open: id => run(async () => openPath((await resolveFile(id)).filename)),
    reveal: id => run(async () => {
      const { filename } = await resolveFile(id);
      if (typeof shell?.showItemInFolder !== 'function') throw new Error('当前环境不支持定位文件。');
      shell.showItemInFolder(filename); return { ok: true };
    }),
    resolve: id => run(() => resolveFile(id)),
    remove: id => run(async () => {
      await resolveFile(id);
      const entry = entries.get(id);
      const result = await invokeDialog('showMessageBox', { type: 'warning', title: '豆包管理器', message: `确定永久删除“${entry.name}”吗？`, buttons: ['确定', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      assertOpen();
      if (result.response !== 0) return { canceled: true };
      const { filename } = await resolveFile(id);
      await unlink(filename);
      entries.delete(id); byName.delete(entry.name);
      return { ok: true };
    }),
    close() { closed = true; clearEntries(); },
  };
}
