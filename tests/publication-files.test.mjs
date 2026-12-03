import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { collectPublicationFiles, copyPublicationFiles } from '../scripts/publication-files.mjs';

async function fixture(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'owb-publication-test-'));
  const root = path.join(parent, 'source');
  t.after(async () => { assert.equal(path.dirname(parent), path.resolve(os.tmpdir())); await rm(parent, { recursive: true, force: true }); });
  async function file(relative, text = 'synthetic-only') { const filename = path.join(root, relative); await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, text); }
  for (const relative of ['electron/main.mjs', 'server/index.mjs', 'public/desktop.html', 'scripts/entry.mjs', 'tests/fixtures/sample.html', 'package.json', 'package-lock.json', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', '.gitignore', '启动桌面版.cmd']) await file(relative);
  return { parent, root, file };
}

test('public source excludes local research and credentials while preserving executable tests, notices and authorized community image', async t => {
  const { root, parent, file } = await fixture(t);
  const reviewedImages = ['account-workspace.png', 'infinite-canvas.png', 'project-overview-bilingual.png', 'project-overview.png', 'qq-group.jpg'];
  await file('README.en.md', '# English project guide');
  for (const relative of ['docs/USER_GUIDE.md', 'docs/licenses/upstream-MIT.txt', ...reviewedImages.map(name => 'docs/assets/' + name), 'docs/sources/private-offsets.md', 'docs/original-main-events.json', 'docs/other-observation.md', 'docs/assets/private-reference.png', 'public/.hallmark/shots/private.png', 'electron/.env.local', 'server/cookies.json', 'server/private.key', 'tests/test-results/private.json']) await file(relative);
  const files = await collectPublicationFiles(root);
  for (const relative of ['tests/fixtures/sample.html', 'docs/USER_GUIDE.md', 'docs/licenses/upstream-MIT.txt', ...reviewedImages.map(name => 'docs/assets/' + name)]) assert.ok(files.includes(relative), relative);
  const applicationFiles = await collectPublicationFiles(root, { kind: 'application' });
  assert.ok(files.includes('README.en.md'));
  assert.ok(applicationFiles.includes('README.en.md'));
  for (const name of reviewedImages) assert.ok(applicationFiles.includes('docs/assets/' + name), name);
  assert.ok(!applicationFiles.includes('docs/assets/private-reference.png'));
  for (const relative of ['docs/sources/private-offsets.md', 'docs/original-main-events.json', 'docs/other-observation.md', 'docs/assets/private-reference.png', 'public/.hallmark/shots/private.png', 'electron/.env.local', 'server/cookies.json', 'server/private.key', 'tests/test-results/private.json']) assert.ok(!files.includes(relative), relative);
  const destination = path.join(parent, 'publication');
  assert.deepEqual(await copyPublicationFiles(root, destination), files);
  assert.equal(await readFile(path.join(destination, 'tests/fixtures/sample.html'), 'utf8'), 'synthetic-only');
  assert.deepEqual((await readdir(path.join(destination, 'docs/assets'))).sort(), reviewedImages);
});

test('clean checkout can build the application whitelist without private research or optional user documentation', async t => {
  const { root } = await fixture(t);
  const files = await collectPublicationFiles(root, { kind: 'application' });
  assert.deepEqual(files, ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'electron/main.mjs', 'package.json', 'public/desktop.html', 'server/index.mjs']);
});

test('secret-handling source modules survive publication and import while secret data files remain private', async t => {
  const { root, parent, file } = await fixture(t);
  await file('electron/secrets.mjs', 'export const encryptionModule = "synthetic-module";');
  await file('electron/secret.js', '// synthetic source module');
  for (const relative of ['electron/secrets.json', 'server/secret.yaml', 'server/secrets.production.toml']) await file(relative, 'synthetic-private-data');
  for (const kind of ['source', 'application']) {
    const destination = path.join(parent, 'published-' + kind);
    const files = await copyPublicationFiles(root, destination, { kind });
    assert.ok(files.includes('electron/secrets.mjs'));
    assert.ok(files.includes('electron/secret.js'));
    for (const relative of ['electron/secrets.json', 'server/secret.yaml', 'server/secrets.production.toml']) assert.ok(!files.includes(relative), relative);
    assert.equal((await import(pathToFileURL(path.join(destination, 'electron/secrets.mjs')).href)).encryptionModule, 'synthetic-module');
  }
});

test('publication rejects a linked source directory instead of walking out of the checkout', async t => {
  const { parent, root } = await fixture(t);
  const external = path.join(parent, 'external'); await mkdir(external);
  await writeFile(path.join(external, 'private.json'), 'synthetic-private');
  const link = path.join(root, 'public', 'linked');
  await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(collectPublicationFiles(root), /Publication rejects symbolic links/);
});
