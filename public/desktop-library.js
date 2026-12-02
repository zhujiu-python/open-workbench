const contentKeys = ['directory', 'files', 'count'];

export function createLibraryDialog({ api, hideView = async () => {}, showView = async () => {} } = {}) {
  if (typeof api !== 'function') throw new TypeError('素材库需要 API。');
  const element = document.createElement('dialog');
  element.className = 'owb-library-dialog';
  element.setAttribute('aria-labelledby', 'owb-library-title');
  element.innerHTML = `<header class="owb-library-title"><div><span class="owb-library-eyebrow">DOWNLOAD CENTER</span><h2 id="owb-library-title">本地素材库</h2><p data-library-directory></p></div><button type="button" data-library-close aria-label="关闭素材库">×</button></header>
    <div class="owb-library-toolbar"><label class="owb-library-search"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"></circle><path d="m16 16 4 4"></path></svg><input type="search" aria-label="搜索文件名" placeholder="搜索文件名"></label><button type="button" data-library-choose>更改目录</button><button type="button" data-library-refresh>刷新</button></div>
    <p class="owb-library-error" role="alert" hidden></p><ul class="owb-library-list" aria-label="下载素材" aria-busy="false"></ul>
    <footer class="owb-library-footer"><span data-library-summary>共 0 个文件</span><button type="button" class="owb-library-primary" data-library-folder>打开文件夹</button></footer>`;
  document.body.append(element);
  const $ = selector => element.querySelector(selector);
  const input = $('input'), list = $('.owb-library-list'), errorNode = $('.owb-library-error');
  let files = [], directory = '', loading = false, busy = false, generation = 0, loadId = 0, disposed = false;
  let opener, viewHidden = false, opening, restored = Promise.resolve();

  function showError(error) {
    errorNode.textContent = String(error?.message || error || '素材库操作失败。');
    errorNode.hidden = false;
  }
  function clearError() { errorNode.hidden = true; errorNode.textContent = ''; }
  function controls() {
    element.querySelectorAll('button:not([data-library-close]),input').forEach(node => { node.disabled = busy; });
    element.setAttribute('aria-busy', String(busy));
  }
  function formatSize(value) {
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  function render() {
    const needle = input.value.trim().toLowerCase();
    const visible = files.filter(file => file.name.toLowerCase().includes(needle));
    $('[data-library-directory]').textContent = directory;
    $('[data-library-summary]').textContent = `共 ${visible.length} 个文件`;
    list.setAttribute('aria-busy', String(loading));
    list.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement('li');
      empty.className = 'owb-library-empty';
      empty.textContent = loading ? '正在读取下载目录…' : !errorNode.hidden ? '读取失败，请刷新重试' : needle ? '没有匹配的文件' : '下载目录中暂无素材';
      list.append(empty);
    }
    for (const file of visible) {
      const row = document.createElement('li'); row.className = 'owb-library-item'; row.dataset.fileId = file.id;
      const icon = document.createElement('span'); icon.className = 'owb-library-icon'; icon.setAttribute('aria-hidden', 'true');
      icon.textContent = file.name.includes('.') ? file.name.split('.').at(-1).slice(0, 5).toUpperCase() : 'FILE';
      const info = document.createElement('div'); info.className = 'owb-library-info';
      const name = document.createElement('strong'); name.textContent = file.name; name.title = file.name;
      const detail = document.createElement('span');
      const date = new Date(file.modifiedAt);
      detail.textContent = `${formatSize(file.size)} · ${Number.isNaN(date.valueOf()) ? '未知时间' : date.toLocaleString('zh-CN')}`;
      info.append(name, detail);
      const actions = document.createElement('div'); actions.className = 'owb-library-actions';
      for (const [label, action] of [['打开', 'open'], ['定位', 'reveal'], ['删除', 'delete']]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
        button.setAttribute('aria-label', `${label} ${file.name}`); button.dataset.libraryAction = action;
        if (action === 'delete') button.className = 'owb-library-delete';
        button.addEventListener('click', () => void perform(async () => {
          const current = generation;
          const result = await api(`/library/${action}`, 'POST', { id: file.id });
          if (action === 'delete' && !result?.canceled && current === generation && element.open && !disposed) await refresh();
        }));
        actions.append(button);
      }
      row.append(icon, info, actions); list.append(row);
    }
    controls();
  }
  function accept(result) {
    if (!result || !contentKeys.every(key => key in result) || !Array.isArray(result.files) || typeof result.directory !== 'string') throw new Error('素材库返回数据格式不正确。');
    if (result.files.some(file => typeof file.id !== 'string' || typeof file.name !== 'string' || !Number.isFinite(file.size) || file.size < 0)) throw new Error('素材库文件信息不正确。');
    directory = result.directory; files = result.files;
  }
  async function refresh() {
    if (!element.open || disposed) return;
    const currentGeneration = generation, currentLoad = ++loadId;
    loading = true; clearError(); render();
    try {
      const result = await api('/library');
      if (!element.open || disposed || currentGeneration !== generation || currentLoad !== loadId) return;
      accept(result);
    } catch (error) {
      if (currentGeneration !== generation || currentLoad !== loadId || !element.open) return;
      files = []; showError(error);
    } finally {
      if (currentGeneration === generation && currentLoad === loadId && element.open) { loading = false; render(); }
    }
  }
  async function perform(action) {
    if (busy || !element.open || disposed) return;
    const current = generation;
    busy = true; clearError(); controls();
    try { await action(); } catch (error) { if (element.open && current === generation) showError(error); }
    finally { if (current === generation) { busy = false; controls(); } }
  }
  function finishClose() {
    generation++; loadId++; loading = false; busy = false;
    if (viewHidden) {
      viewHidden = false;
      restored = Promise.resolve().then(() => showView()).catch(showError);
    }
    if (opener?.isConnected && typeof opener.focus === 'function') opener.focus();
  }
  async function close() {
    if (element.open) { element.close(); finishClose(); }
    await restored;
  }
  element.addEventListener('close', () => { if (viewHidden) finishClose(); });
  element.addEventListener('cancel', event => { event.preventDefault(); void close(); });
  $('[data-library-close]').addEventListener('click', () => void close());
  input.addEventListener('input', render);
  $('[data-library-refresh]').addEventListener('click', () => void perform(refresh));
  $('[data-library-choose]').addEventListener('click', () => void perform(async () => {
    const current = generation;
    const result = await api('/library/choose-directory', 'POST', {});
    if (!result?.canceled && current === generation && element.open && !disposed) { ++loadId; accept(result); render(); }
  }));
  $('[data-library-folder]').addEventListener('click', () => void perform(() => api('/library/open-folder', 'POST', {})));

  return {
    element,
    get isOpen() { return element.open; },
    open() {
      if (disposed) return Promise.reject(new Error('素材库已销毁。'));
      if (opening) return opening;
      if (element.open) { input.focus(); return Promise.resolve(element); }
      opening = (async () => {
        opener = document.activeElement; generation++; files = []; directory = ''; input.value = ''; clearError();
        try { await hideView(); viewHidden = true; if (disposed) { finishClose(); return; } element.showModal(); input.focus(); await refresh(); return element; }
        catch (error) { viewHidden = true; finishClose(); throw error; }
        finally { opening = null; }
      })();
      return opening;
    },
    close,
    refresh,
    async destroy() { disposed = true; await close(); element.remove(); },
  };
}
