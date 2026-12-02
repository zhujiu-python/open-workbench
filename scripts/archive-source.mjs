import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readdir, readFile, rm, realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyPublicationFiles } from './publication-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const destination = path.resolve(root, 'dist');
const archive = path.resolve(destination, `OpenWorkbench-source-v${manifest.version}.zip`);
const staging = await mkdtemp(path.join(os.tmpdir(), 'owb-source-'));
const source = path.join(staging, 'OpenWorkbench');
const excludedNames = new Set(['node_modules', 'dist', 'data', 'test-results', '.hallmark', 'evidence', '.git']);
const excludedFile = name => /(?:evidence|^\.env(?:\.|$)|^secrets?(?:\.[^.]+)*\.(?:json|txt|ya?ml|toml|ini|conf|config|env)$|^cookies?\.(?:json|txt)$)/i.test(name) || /^original-.*(?:events|matrix).*\.json$/i.test(name) || /\.(?:asar|jsc|bin|exe|dll|pem|key)$/i.test(name);

async function filesUnder(directory) {
  const entries = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (item.isSymbolicLink()) throw new Error(`源码包不接受符号链接：${item.name}`);
    const target = path.join(directory, item.name);
    if (item.isDirectory()) entries.push(...await filesUnder(target));
    else entries.push(target);
  }
  return entries;
}

function powershell(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ${script}`], { windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { errors += chunk; });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve(output) : reject(new Error(errors || output)));
  });
}

try {
  if (path.dirname(archive) !== destination || path.dirname(destination) !== root || path.dirname(source) !== staging) throw new Error('源码压缩路径不符合预期。');
  await mkdir(source); await mkdir(destination, { recursive: true });
  await copyPublicationFiles(root, source, { kind: 'source' });
  const expected = (await filesUnder(source)).map(file => path.relative(staging, file).replaceAll(path.sep, '/')).sort();
  await powershell(`$ErrorActionPreference='Stop'; $stage=[IO.Path]::GetFullPath($env:OWB_SOURCE_STAGE); $zip=[IO.Path]::GetFullPath($env:OWB_SOURCE_ZIP); if($stage -ne $env:OWB_SOURCE_STAGE -or $zip -ne $env:OWB_SOURCE_ZIP){throw 'Unexpected resolved path'}; Compress-Archive -LiteralPath $stage -DestinationPath $zip -CompressionLevel Optimal -Force`, { OWB_SOURCE_STAGE: await realpath(source), OWB_SOURCE_ZIP: archive });
  const contents = JSON.parse(await powershell(`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip=[IO.Compression.ZipFile]::OpenRead($env:OWB_SOURCE_ZIP); $sha=[Security.Cryptography.SHA256]::Create(); try { @($zip.Entries | Where-Object {$_.Name -ne ''} | ForEach-Object {$stream=$_.Open(); try {$hash=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant()} finally {$stream.Dispose()}; [PSCustomObject]@{path=$_.FullName.Replace([char]92,[char]47);sha256=$hash}}) | ConvertTo-Json -Compress } finally {$sha.Dispose();$zip.Dispose()}`, { OWB_SOURCE_ZIP: archive }));
  const actual = contents.map(entry=>entry.path).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`ZIP 清单与源码白名单不一致。缺少：${expected.filter(x=>!actual.includes(x)).join(', ')}；多余：${actual.filter(x=>!expected.includes(x)).join(', ')}`);
  if (actual.some(name => name.split('/').some(part => excludedNames.has(part)) || excludedFile(path.basename(name)))) throw new Error('源码包出现禁止内容。');
  for(const entry of contents){
    const relative=entry.path.slice('OpenWorkbench/'.length);
    const stagedHash=createHash('sha256').update(await readFile(path.join(source,relative))).digest('hex');
    const currentHash=createHash('sha256').update(await readFile(path.join(root,relative))).digest('hex');
    if(entry.sha256!==stagedHash||entry.sha256!==currentHash)throw new Error(`ZIP字节与当前源码不一致：${relative}`);
  }
  console.log(JSON.stringify({ archive, files: actual.length, verified: true, byteVerified:true, entries: actual }, null, 2));
} finally {
  if (path.dirname(staging) !== path.resolve(os.tmpdir()) || !path.basename(staging).startsWith('owb-source-')) throw new Error('拒绝清理意外源码暂存路径。');
  await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
