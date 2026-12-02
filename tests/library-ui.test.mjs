import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/desktop-library.css"><style>:root{--test-bg:#090d15;--test-ink:#f5f7fb;--test-font:'Segoe UI',sans-serif}html,body{margin:0;padding:0;background:var(--test-bg);color:var(--test-ink);font-family:var(--test-font)}body{padding:24px;box-sizing:border-box}button{font:inherit}</style></head><body><button id="opener">素材库</button><script type="module">
import { createLibraryDialog } from '/desktop-library.js';
const file=(id,name,size,mime,type)=>({id,name,size,mime,type,modifiedAt:'2026-12-02T04:00:00.000Z'});
window.fixture={directory:'C:/Synthetic/Downloads',files:[file('fixture-video','合成片段.mp4',102400,'video/mp4','video'),file('fixture-image','合成图片.png',2048,'image/png','image'),file('fixture-text','<img src=x onerror=alert(1)>.txt',20,'text/plain','document'),file('fixture-long','很长的合成素材文件名用于检查窄窗口文字省略以及按钮不遮挡-完整文件名称.mp4',300,'video/mp4','video')],events:[],hidden:0,shown:0,removeCanceled:true,chooseCanceled:true,listError:false};
const snapshot=()=>({directory:fixture.directory,files:fixture.files.map(x=>({...x})),count:fixture.files.length});
window.dialog=createLibraryDialog({
 hideView:async()=>{fixture.hidden++}, showView:async()=>{fixture.shown++},
 api:async(route,method='GET',data)=>{
  fixture.events.push({route,method,data});
  if(route==='/library'){if(fixture.listError)throw Error('合成读取失败');if(fixture.holdList)return new Promise(resolve=>{window.releaseList=()=>{fixture.holdList=false;resolve(snapshot())}});return snapshot()}
  if(route==='/library/choose-directory'){
   if(fixture.holdChoice)return new Promise(resolve=>{window.releaseChoice=()=>resolve({directory:'C:/Synthetic/StaleChoice',files:[],count:0})});
   if(fixture.chooseCanceled)return {canceled:true};
   fixture.directory='C:/Synthetic/NewDownloads';return snapshot();
  }
  if(route==='/library/delete'){if(fixture.removeCanceled)return {canceled:true};fixture.files=fixture.files.filter(x=>x.id!==data.id);return {ok:true}}
  if(['/library/open','/library/reveal','/library/open-folder'].includes(route))return {ok:true};
  throw Error('Unexpected fixture API '+route);
 }
});
document.querySelector('#opener').addEventListener('click',()=>void dialog.open());
window.fixtureReady=true;
</script></body></html>`;

/** All browser actions target synthetic API data. No shell or native dialog is invoked. */
export async function runLibraryUiTests(browser, { outputDirectory = path.join(root, 'test-results') } = {}) {
  await mkdir(outputDirectory, { recursive: true });
  const service = createServer(async (request, response) => {
    try {
      const resource = request.url?.split('?')[0];
      if (resource === '/favicon.ico') { response.writeHead(204); response.end(); return; }
      if (resource === '/') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html); return; }
      const filename = new Map([['/desktop-library.js', 'desktop-library.js'], ['/desktop-library.css', 'desktop-library.css']]).get(resource);
      if (!filename) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'Content-Type': filename.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' });
      response.end(await readFile(path.join(root, 'public', filename)));
    } catch { response.writeHead(500); response.end('Synthetic fixture resource failure'); }
  });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${service.address().port}`, results = [];
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      const page = await context.newPage(), errors = [], failedRequests = [], badResponses = [], checks = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('requestfailed', request => failedRequests.push(request.url()));
      page.on('response', response => { if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`); });
      await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      try {
        await page.goto(base);
        await page.waitForFunction(() => window.fixtureReady === true);
        await page.getByRole('button', { name: '素材库', exact: true }).click();
        const modal = page.getByRole('dialog', { name: '本地素材库', exact: true });
        await modal.waitFor({ state: 'visible' });
        await page.waitForFunction(() => document.querySelectorAll('.owb-library-item').length === 4);
        const snapshot = await modal.ariaSnapshot();
        assert.ok(snapshot.includes('本地素材库') && snapshot.includes('打开文件夹'));
        assert.equal(await modal.locator('img').count(), 0, 'Filename must remain text');
        assert.deepEqual(await page.evaluate(() => [fixture.hidden, fixture.shown]), [1, 0]);
        checks.push('real dialog, safe filenames, native-view hide');

        const geometry = await page.evaluate(() => {
          const dialog = document.querySelector('dialog'), rect = dialog.getBoundingClientRect();
          const targets = [...dialog.querySelectorAll('button,input')].map(node => {
            const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return { name: node.getAttribute('aria-label') || node.textContent, width: r.width, height: r.height, hit: hit === node || node.contains(hit), left: r.left, right: r.right };
          });
          return { viewport: [innerWidth, innerHeight], scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width }, targets };
        });
        assert.deepEqual(geometry.viewport, [viewport.width, viewport.height]);
        assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, JSON.stringify(geometry));
        assert.ok(geometry.rect.left >= 0 && geometry.rect.right <= viewport.width && geometry.rect.bottom <= viewport.height && geometry.rect.top >= 0);
        assert.ok(geometry.targets.every(x => x.width > 0 && x.height > 0 && x.hit), JSON.stringify(geometry.targets));
        if (viewport.width === 1440) assert.equal(geometry.rect.width, 840);
        checks.push('viewport, no overflow, every control center hit');
        const screenshot = path.join(outputDirectory, `library-${viewport.width}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });

        const search = modal.getByRole('searchbox', { name: '搜索文件名' });
        await search.fill(' 不存在 ');
        await modal.getByText('没有匹配的文件', { exact: true }).waitFor();
        await modal.getByRole('button', { name: '刷新', exact: true }).click();
        assert.equal(await search.inputValue(), ' 不存在 ');
        await search.fill('MP4');
        assert.equal(await modal.locator('.owb-library-item').count(), 2);
        await search.fill('');
        checks.push('name search, query retained on refresh');

        const row = modal.locator('[data-file-id="fixture-video"]');
        await row.getByRole('button', { name: '打开 合成片段.mp4', exact: true }).click();
        await row.getByRole('button', { name: '定位 合成片段.mp4', exact: true }).click();
        await row.getByRole('button', { name: '删除 合成片段.mp4', exact: true }).click();
        assert.equal(await modal.locator('[data-file-id="fixture-video"]').count(), 1);
        await page.evaluate(() => { fixture.removeCanceled = false; });
        await row.getByRole('button', { name: '删除 合成片段.mp4', exact: true }).click();
        await page.waitForFunction(() => !document.querySelector('[data-file-id="fixture-video"]'));
        await modal.getByRole('button', { name: '打开文件夹', exact: true }).click();
        const actions = await page.evaluate(() => fixture.events.filter(x => ['/library/open', '/library/reveal', '/library/delete', '/library/open-folder'].includes(x.route)));
        assert.deepEqual(actions.map(x => x.route), ['/library/open', '/library/reveal', '/library/delete', '/library/delete', '/library/open-folder']);
        assert.ok(actions.slice(0, 4).every(x => x.data?.id === 'fixture-video' && Object.keys(x.data).length === 1));
        checks.push('open/reveal/delete cancel/confirmed/delete refresh/folder API');

        await modal.getByRole('button', { name: '更改目录', exact: true }).click();
        assert.equal(await modal.locator('[data-library-directory]').textContent(), 'C:/Synthetic/Downloads');
        await page.evaluate(() => { fixture.chooseCanceled = false; });
        await modal.getByRole('button', { name: '更改目录', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-library-directory]').textContent === 'C:/Synthetic/NewDownloads');
        checks.push('choose directory canceled/success');

        await page.evaluate(() => { fixture.listError = true; });
        await modal.getByRole('button', { name: '刷新', exact: true }).click();
        await modal.getByRole('alert').getByText('合成读取失败', { exact: true }).waitFor();
        await modal.getByText('读取失败，请刷新重试', { exact: true }).waitFor();
        await page.evaluate(() => { fixture.listError = false; fixture.files = []; });
        await modal.getByRole('button', { name: '刷新', exact: true }).click();
        await modal.getByText('下载目录中暂无素材', { exact: true }).waitFor();
        assert.equal(await modal.getByRole('alert').isVisible(), false);
        checks.push('read failure, retry, empty state');

        await page.evaluate(() => { fixture.holdList = true; void dialog.refresh(); });
        await modal.getByText('正在读取下载目录…', { exact: true }).waitFor();
        assert.equal(await modal.locator('.owb-library-list').getAttribute('aria-busy'), 'true');
        await page.evaluate(() => { window.releaseList(); });
        await modal.getByText('下载目录中暂无素材', { exact: true }).waitFor();
        assert.equal(await modal.locator('.owb-library-list').getAttribute('aria-busy'), 'false');
        checks.push('pending list loading state resolves');

        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => fixture.shown === 1);
        assert.equal(await page.getByRole('button', { name: '素材库', exact: true }).evaluate(node => document.activeElement === node), true);
        checks.push('Escape restores native view once and opener focus');

        await page.getByRole('button', { name: '素材库', exact: true }).click();
        await page.evaluate(() => { fixture.holdChoice = true; });
        await modal.getByRole('button', { name: '更改目录', exact: true }).click();
        await page.waitForFunction(() => typeof window.releaseChoice === 'function');
        assert.equal(await modal.getByRole('button', { name: '刷新', exact: true }).isDisabled(), true);
        await modal.getByRole('button', { name: '关闭素材库', exact: true }).click();
        await page.waitForFunction(() => fixture.shown === 2);
        await page.getByRole('button', { name: '素材库', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-library-directory]').textContent === 'C:/Synthetic/NewDownloads');
        await page.evaluate(() => { window.releaseChoice(); });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await modal.locator('[data-library-directory]').textContent(), 'C:/Synthetic/NewDownloads', 'Old chooser result must not overwrite reopened dialog');
        checks.push('busy close/reopen ignores stale directory response');
        await modal.getByRole('button', { name: '关闭素材库', exact: true }).click();
        await page.waitForFunction(() => fixture.shown === 3);
        assert.deepEqual(errors, []); assert.deepEqual(failedRequests, []); assert.deepEqual(badResponses, []);
        results.push({ viewport, checks, screenshot, errors, failedRequests, badResponses });
      } finally { await context.close(); }
    }
  } finally { await new Promise(resolve => service.close(resolve)); }
  const result = { syntheticOnly: true, base, results };
  await writeFile(path.join(outputDirectory, 'library-ui-results.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

// Optional local rerun; normal npm test remains independent of a browser installation.
test('library dialog browser flow at 1440×900 and 390×844', { skip: process.env.OWB_LIBRARY_UI !== '1' ? 'Run with OWB_LIBRARY_UI=1 or import runLibraryUiTests using Playwright MCP' : false }, async () => {
  let playwright;
  try { playwright = await import('playwright'); } catch {
    const cache = path.join(process.env.LOCALAPPDATA, 'npm-cache/_npx');
    for (const directory of await readdir(cache)) {
      try { playwright = await import(pathToFileURL(path.join(cache, directory, 'node_modules/playwright/index.mjs')).href); break; } catch {}
    }
  }
  if (!playwright) throw Error('未找到Playwright；可用Playwright MCP导入并运行runLibraryUiTests。');
  const browser = await playwright.chromium.launch({ headless: true });
  try { console.log(JSON.stringify(await runLibraryUiTests(browser), null, 2)); } finally { await browser.close(); }
});
