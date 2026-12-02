import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
let count = 0;
async function check(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'data', 'test-results', '.git'].includes(item.name)) continue;
    const file = path.join(dir, item.name);
    if (item.isDirectory()) await check(file);
    else if (/\.(mjs|js|cjs)$/.test(file)) {
      const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (result.status) { process.stderr.write(result.stderr); process.exitCode = 1; }
      count++;
    } else if (item.name === 'package.json') JSON.parse(await readFile(file, 'utf8'));
  }
}
await check(root);
console.log(`Checked ${count} JavaScript files and package JSON.`);
