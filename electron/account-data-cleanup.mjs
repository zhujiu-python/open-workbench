import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dolaProfileSegment } from './account-paths.mjs';

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const RESERVED_ID = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const IO_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EIO', 'EMFILE', 'ENFILE', 'ENOENT', 'EROFS']);
const fold = value => process.platform === 'win32' ? value.toLowerCase() : value;
const same = (a, b) => fold(path.resolve(a)) === fold(path.resolve(b));
function error(code, message) { return Object.assign(new Error(message), { code }); }
function checkedId(id) { if (typeof id !== 'string' || !SAFE_ID.test(id) || RESERVED_ID.test(id)) throw error('INVALID_ACCOUNT_ID', '账号标识无效。'); return id; }
function within(root, target) { const relative = path.relative(fold(root), fold(target)); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); }
function unsafe(message) { throw error('UNSAFE_ACCOUNT_PATH', message); }

/**
 * Cleans candidate-owned paths only. Call retryPending() before creating any
 * Electron account sessions. The caller must close the account's webContents
 * and session usage before remove(); this module does not control Electron.
 */
export function createAccountCleanup({ dataDir } = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw error('INVALID_STORAGE_PATH', '缺少候选程序数据目录。');
  const configuredRoot = path.resolve(dataDir);
  let root, rootIdentity, pendingFile, initialized, closed = false, chain = Promise.resolve();
  let pendingItems = new Map();

  async function rootCheck() {
    const stat = await fs.lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== rootIdentity.dev || stat.ino !== rootIdentity.ino || !same(await fs.realpath(root), root)) unsafe('候选数据目录已被替换或重定向，拒绝清理。');
  }

  // Walk every existing ancestor without following a link. All deletion calls
  // use internally constructed canonical paths, never the supplied storagePath.
  async function inspectAncestors(target) {
    await rootCheck();
    if (!within(root, target) || same(root, target)) unsafe('清理目标不在候选数据目录内。');
    let current = root;
    for (const component of path.relative(root, target).split(path.sep)) {
      current = path.join(current, component);
      let stat;
      try { stat = await fs.lstat(current); } catch (cause) { if (cause.code === 'ENOENT') return null; throw cause; }
      if (stat.isSymbolicLink()) unsafe('清理路径包含符号链接或junction，拒绝跟随。');
      const physical = await fs.realpath(current);
      if (!within(root, physical) || !same(physical, current)) unsafe('清理路径被重定向，拒绝访问。');
    }
    return fs.lstat(target);
  }

  async function auditTree(target) {
    const stat = await inspectAncestors(target);
    if (!stat) return false;
    if (!stat.isDirectory()) unsafe('账号清理目标不是目录。');
    const queue = [{ directory: target, depth: 0 }]; let entries = 0;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const { directory, depth } = queue[cursor];
      if (depth > 128 || ++entries > 100000) unsafe('账号目录超出有限清理范围。');
      const checked = await inspectAncestors(directory);
      if (!checked?.isDirectory()) unsafe('清理期间目录结构发生变化。');
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const child = path.join(directory, entry.name); const childStat = await fs.lstat(child);
        if (++entries > 100000) unsafe('账号目录超出有限清理范围。');
        if (childStat.isSymbolicLink()) unsafe('账号目录包含符号链接或junction，拒绝清理。');
        const physical = await fs.realpath(child);
        if (!within(root, physical) || !within(target, physical) || !same(child, physical)) unsafe('账号目录包含越界路径，拒绝清理。');
        if (childStat.isDirectory()) queue.push({ directory: child, depth: depth + 1 });
        else if (!childStat.isFile()) unsafe('账号目录包含非普通文件，拒绝清理。');
      }
    }
    return true;
  }

  async function checkPendingFile() {
    const stat = await inspectAncestors(pendingFile);
    if (stat && (!stat.isFile() || stat.size > 2 * 1024 * 1024)) throw error('INVALID_PENDING_FILE', '待清理记录格式无效，原文件已保留。');
    return stat;
  }

  async function initialize() {
    await fs.mkdir(configuredRoot, { recursive: true });
    const configuredStat = await fs.lstat(configuredRoot);
    if (configuredStat.isSymbolicLink() || !configuredStat.isDirectory()) unsafe('候选数据目录不能是符号链接或junction。');
    root = await fs.realpath(configuredRoot); rootIdentity = await fs.lstat(root); pendingFile = path.join(root, 'pending-account-deletions.json');
    if (!await checkPendingFile()) return;
    try {
      const data = JSON.parse(await fs.readFile(pendingFile, 'utf8'));
      if (!data || data.version !== 1 || !Array.isArray(data.items) || data.items.length > 10000 || Object.keys(data).some(key => !['version', 'items'].includes(key))) throw Error('schema');
      const result = new Map();
      for (const item of data.items) {
        if (!item || typeof item !== 'object' || Object.keys(item).some(key => !['id', 'statusCode'].includes(key))) throw Error('schema');
        const id = checkedId(item.id);
        if (!IO_CODES.has(item.statusCode) && item.statusCode !== 'CLEANUP_FAILED') throw Error('schema');
        if (result.has(fold(id))) throw Error('duplicate');
        result.set(fold(id), { id, statusCode: item.statusCode });
      }
      pendingItems = result;
    } catch (cause) { throw error('INVALID_PENDING_FILE', '无法读取待清理记录，原文件已保留。'); }
  }

  async function persist() {
    await rootCheck(); await checkPendingFile();
    const temporary = path.join(root, 'pending-account-deletions.' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, JSON.stringify({ version: 1, items: [...pendingItems.values()] }, null, 2), { flag: 'wx', mode: 0o600 });
      await inspectAncestors(temporary); await checkPendingFile();
      await fs.rename(temporary, pendingFile);
    } finally {
      try { if (await inspectAncestors(temporary)) await fs.unlink(temporary); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    }
  }

  function schedule(fn) {
    if (closed) return Promise.reject(error('CLEANUP_CLOSED', '账号清理器已关闭。'));
    const operation = chain.then(async () => { await (initialized ||= initialize()); return fn(); });
    chain = operation.catch(() => {}); return operation;
  }

  async function ownedTargets(id, storagePath) {
    checkedId(id);
    const target = path.join(root, 'Partitions', 'owb-account-' + id);
    const configuredTarget = path.join(configuredRoot, 'Partitions', 'owb-account-' + id);
    if (storagePath !== undefined && (typeof storagePath !== 'string' || !path.isAbsolute(storagePath) || (!same(storagePath, target) && !same(storagePath, configuredTarget)))) throw error('INVALID_STORAGE_PATH', 'storagePath不等于本账号的候选分区目录。');
    const preload = path.join(root, 'identity-preloads', id + '.cjs');
    const externalProfile = path.join(root, 'external-oauth', dolaProfileSegment(id));
    // Shared by the native pre-clear check and the final deletion. The final
    // operation repeats it, so the preflight never substitutes for effect-time checks.
    const partitionExists = await auditTree(target);
    const preloadStat = await inspectAncestors(preload);
    if (preloadStat && !preloadStat.isFile()) unsafe('账号预加载目标不是普通文件。');
    const externalExists = await auditTree(externalProfile);
    return [
        { target, exists: partitionExists, recursive: true },
        { target: preload, exists: Boolean(preloadStat), recursive: false },
        { target: externalProfile, exists: externalExists, recursive: true },
    ];
  }

  async function removeOwned(id, storagePath) {
    try {
      const targets=await ownedTargets(id,storagePath);
      for (const item of targets) {
        if (!item.exists) continue;
        // Recheck canonical ancestry immediately before every rm. Windows locks
        // are ordinary queued I/O failures, never a reason to broaden access.
        await inspectAncestors(item.target);
        try { await fs.rm(item.target, { recursive: item.recursive, force: false, ...(item.recursive ? { maxRetries: 2, retryDelay: 75 } : {}) }); }
        catch (cause) { if (cause.code !== 'ENOENT' || await inspectAncestors(item.target)) throw cause; }
      }
      for (const item of targets) if (await inspectAncestors(item.target)) throw error('EBUSY', '账号目录在清理期间被重新创建。');
      pendingItems.delete(fold(id)); await persist();
      return { removed: true, restartRequired: false, pendingCleanup: false };
    } catch (cause) {
      if (['UNSAFE_ACCOUNT_PATH', 'INVALID_STORAGE_PATH', 'INVALID_ACCOUNT_ID', 'INVALID_PENDING_FILE'].includes(cause.code)) throw cause;
      const statusCode = IO_CODES.has(cause.code) ? cause.code : 'CLEANUP_FAILED';
      pendingItems.set(fold(id), { id, statusCode }); await persist();
      return { removed: false, restartRequired: true, pendingCleanup: true, statusCode };
    }
  }

  return {
    preflight:(accountId,storagePath)=>schedule(async()=>{await ownedTargets(accountId,storagePath);return{ok:true};}),
    remove: (accountId, storagePath) => schedule(() => removeOwned(accountId, storagePath)),
    retryPending: () => schedule(async () => { const results = []; for (const { id } of [...pendingItems.values()]) results.push({ id, ...await removeOwned(id) }); return { removed: results.every(item => item.removed), restartRequired: pendingItems.size > 0, pendingCleanup: pendingItems.size > 0, results }; }),
    pending: () => schedule(() => [...pendingItems.values()].map(item => ({ ...item }))),
    close: async () => { closed = true; await chain; },
  };
}
