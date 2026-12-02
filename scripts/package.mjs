import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { packager } from '@electron/packager';
import { copyPublicationFiles } from './publication-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function verifiedElectronZip(version) {
  const filename = `electron-v${version}-win32-x64.zip`;
  const checksums = JSON.parse(await readFile(path.join(root,'node_modules/electron/checksums.json'),'utf8'));
  const cache = process.env.OWB_ELECTRON_ZIP_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData/Local'),'electron/Cache');
  async function search(directory, depth) {
    const entries = await readdir(directory,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    for(const entry of entries) {
      if(entry.isFile() && entry.name === filename) {
        const checksum = createHash('sha256').update(await readFile(path.join(directory,filename))).digest('hex');
        if(checksum !== checksums[filename]) throw new Error('缓存中的 Electron ZIP 校验失败。');
        return directory;
      }
      if(depth>0 && entry.isDirectory()) { const found=await search(path.join(directory,entry.name),depth-1); if(found)return found; }
    }
  }
  return search(cache,2);
}
const staging = await mkdtemp(path.join(os.tmpdir(), 'owb-package-'));
try {
  await copyPublicationFiles(root, staging, { kind: 'application' });
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  await writeFile(path.join(staging, 'package.json'), JSON.stringify({
    name: manifest.name, version: manifest.version, description: manifest.description,
    type: 'module', main: 'electron/main.mjs', license: manifest.license,
  }, null, 2));
  const output = await packager({
  dir: staging, out: path.join(root, 'dist'), name: 'OpenWorkbench',
  executableName: 'OpenWorkbench', platform: 'win32', arch: 'x64',
  icon:path.join(root,'public','icon.ico'),
  overwrite: true, asar: true, prune: true,
  electronVersion: manifest.devDependencies.electron.replace(/^[~^]/, ''),
  electronZipDir: await verifiedElectronZip(manifest.devDependencies.electron.replace(/^[~^]/, '')),
  win32metadata: { CompanyName: 'Open Workbench contributors', FileDescription: '开源 AI 工作台', ProductName: 'Open Workbench' },
});
  for (const destination of output) console.log(destination);
} finally {
  if (path.dirname(staging) !== path.resolve(os.tmpdir()) || !path.basename(staging).startsWith('owb-package-')) throw new Error('拒绝清理意外暂存路径。');
  await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
