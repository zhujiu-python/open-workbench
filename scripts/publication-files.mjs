// Shared source/release whitelist. Unlisted local research is never published.
import path from 'node:path';
import { lstat, readdir, mkdir, copyFile } from 'node:fs/promises';

export const publicDocuments = Object.freeze([
  'USER_GUIDE.md', 'GETTING_STARTED.md', 'PROJECT_GUIDE.md', 'RELEASE_NOTES.md',
  'FAQ.md', 'PUBLICATION.md', 'WEB_REFERENCES.md',
]);
const excludedDirectories = new Set(['node_modules', 'dist', 'data', 'test-results', '.hallmark', '.git', 'evidence', 'win-unpacked', 'app_asar', 'Partitions']);
const excludedFile = name => /(?:evidence|^\.env(?:\.|$)|^secrets?(?:\.[^.]+)*\.(?:json|txt|ya?ml|toml|ini|conf|config|env)$|^cookies?\.(?:json|txt)$)/i.test(name)
  || /\.(?:asar|jsc|bin|exe|dll|pem|key|zip|7z|rar|log|bak|backup|sqlite3?|db)$/i.test(name);

async function exists(filename) {
  try { return await lstat(filename); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function collectPublicationFiles(root, { kind = 'source' } = {}) {
  if (!['source', 'application'].includes(kind)) throw new Error('Unknown publication kind.');
  root = path.resolve(root);
  const files = [];
  async function add(relative, optional = false) {
    const info = await exists(path.join(root, relative));
    if (!info) { if (optional) return; throw new Error(`Required publication file is missing: ${relative}`); }
    if (info.isSymbolicLink()) throw new Error(`Publication rejects symbolic links: ${relative}`);
    if (!info.isFile()) throw new Error(`Expected publication file: ${relative}`);
    files.push(relative.replaceAll(path.sep, '/'));
  }
  async function walk(relative, { optional = false, licensesOnly = false } = {}) {
    const info = await exists(path.join(root, relative));
    if (!info) { if (optional) return; throw new Error(`Required publication directory is missing: ${relative}`); }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Publication rejects linked/non-directory roots: ${relative}`);
    for (const item of await readdir(path.join(root, relative), { withFileTypes: true })) {
      if (excludedDirectories.has(item.name) || excludedFile(item.name)) continue;
      const next = path.join(relative, item.name);
      if (item.isSymbolicLink()) throw new Error(`Publication rejects symbolic links: ${next}`);
      if (item.isDirectory()) await walk(next, { licensesOnly });
      else if (item.isFile() && (!licensesOnly || /\.(?:md|txt)$/i.test(item.name))) await add(next);
    }
  }
  for (const directory of ['electron', 'server', 'public']) await walk(directory);
  for (const filename of ['package.json', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md']) await add(filename);
  await add('README.en.md', true);
  if (kind === 'source') {
    for (const directory of ['scripts', 'tests']) await walk(directory);
    for (const filename of ['package-lock.json', '.gitignore', '启动桌面版.cmd']) await add(filename);
    for (const filename of ['CONTRIBUTING.md', 'DESIGN.md']) await add(filename, true);
  }
  for (const filename of publicDocuments) await add(path.join('docs', filename), true);
  await walk(path.join('docs', 'licenses'), { optional: true, licensesOnly: true });
  for (const filename of ['qq-group.jpg', 'project-overview.png', 'project-overview-bilingual.png', 'account-workspace.png', 'infinite-canvas.png']) {
    await add(path.join('docs', 'assets', filename), true);
  }
  return files.sort();
}

export async function copyPublicationFiles(root, destination, options) {
  const files = await collectPublicationFiles(root, options);
  root = path.resolve(root); destination = path.resolve(destination);
  if (root === destination || root.startsWith(destination + path.sep) || destination.startsWith(root + path.sep)) throw new Error('Publication staging must be separate from the source tree.');
  for (const relative of files) {
    const target = path.join(destination, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, relative), target);
  }
  return files;
}
