/** Independent scene graph editor. Only canvas layout is saved here; shots stay owned by the app. */
export function mountCanvas(container, { project, onSave, onEditShot, onCreateShot }) {
  const shots = Array.isArray(project.shots) ? project.shots : [];
  const ids = new Set(shots.map(shot => shot.id));
  const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
  const clampZoom = value => Math.min(2, Math.max(0.25, value));
  const clone = value => JSON.parse(JSON.stringify(value));
  const source = project.canvas || {};
  let state = {
    positions: Object.fromEntries(shots.map((shot, index) => [shot.id, {
      x: finite(source.positions?.[shot.id]?.x, (index % 3) * 310),
      y: finite(source.positions?.[shot.id]?.y, Math.floor(index / 3) * 290),
    }])),
    edges: [],
    viewport: { x: finite(source.viewport?.x, 40), y: finite(source.viewport?.y, 40), zoom: clampZoom(finite(source.viewport?.zoom, 1)) },
  };
  // Malformed references are excluded without touching the original project object.
  for (const edge of Array.isArray(source.edges) ? source.edges : []) {
    if (ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to && !state.edges.some(item => item.from === edge.from && item.to === edge.to) && !wouldCycle(edge.from, edge.to)) state.edges.push({ from: edge.from, to: edge.to });
  }
  let selected = new Set();
  let multiple = false;
  let disposed = false;
  let dirty = false;
  let generation = 0;
  let saving = false;
  let saveAgain = false;
  let saveTimer;
  let drag = null;
  const undo = [];
  const redo = [];
  const controller = new AbortController();
  const listen = (target, event, fn, options = {}) => target.addEventListener(event, fn, { ...options, signal: controller.signal });
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const root = make('section', 'scene-canvas');
  root.setAttribute('aria-label', '分镜创作画布');
  const toolbar = make('div', 'scene-canvas-toolbar');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '画布操作');
  const button = (text, action, label = text) => {
    const element = make('button', 'scene-canvas-button', text);
    element.type = 'button';
    element.setAttribute('aria-label', label);
    listen(element, 'click', action);
    toolbar.append(element);
    return element;
  };
  const createButton = button('新建分镜', () => onCreateShot?.());
  createButton.classList.add('scene-canvas-primary');
  const multiselectButton = button('多选', () => { multiple = !multiple; multiselectButton.setAttribute('aria-pressed', String(multiple)); });
  multiselectButton.setAttribute('aria-pressed', 'false');
  const connectButton = button('连接所选', connect, '连接按顺序选择的两个分镜');
  const disconnectButton = button('移除连线', disconnect, '移除两个所选分镜之间的连线');
  button('按顺序排列', arrange);
  const undoButton = button('撤销', () => historyStep(undo, redo));
  const redoButton = button('重做', () => historyStep(redo, undo));
  const saveButton = button('保存画布', () => persist(true));
  const stage = make('div', 'scene-canvas-stage');
  stage.tabIndex = 0;
  stage.setAttribute('aria-label', '画布区域；拖动空白平移，滚轮缩放，点击分镜选择，开启多选后可连接两个分镜');
  const world = make('div', 'scene-canvas-world');
  const ns = 'http://www.w3.org/2000/svg';
  const lines = document.createElementNS(ns, 'svg');
  lines.classList.add('scene-canvas-lines');
  lines.setAttribute('aria-hidden', 'true');
  const markerId = 'canvas-arrow-' + Math.random().toString(36).slice(2);
  const defs = document.createElementNS(ns, 'defs');
  const marker = document.createElementNS(ns, 'marker');
  for (const [key, value] of Object.entries({ id: markerId, viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' })) marker.setAttribute(key, value);
  const arrow = document.createElementNS(ns, 'path');
  arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
  marker.append(arrow); defs.append(marker); lines.append(defs); world.append(lines);
  const cards = new Map();
  shots.forEach((shot, index) => {
    const card = make('article', 'scene-canvas-node');
    card.tabIndex = 0;
    card.setAttribute('aria-label', `分镜 ${index + 1}：${shot.title || '未命名'}；按空格选择，方向键移动`);
    const handle = make('div', 'scene-canvas-node-handle');
    handle.append(make('span', 'scene-canvas-node-number', String(index + 1).padStart(2, '0')), make('h3', '', (shot.title || '未命名分镜').replace(/^\s*\d+[.、_\s-]+/, '')));
    const detail = make('div', 'scene-canvas-node-body');
    detail.append(make('span', 'scene-canvas-node-kind', `${({image:'图片',video:'视频',text:'文本'})[shot.kind] || '文本'}${shot.duration ? ' / ' + shot.duration + ' 秒' : ''}`));
    detail.append(make('p', 'scene-canvas-node-prompt', shot.prompt || '尚未填写提示词'));
    if (shot.result) {
      const result = make('p', 'scene-canvas-node-result');
      result.append(make('strong', '', '已有结果'), make('span', '', typeof shot.result === 'string' ? shot.result : JSON.stringify(shot.result)));
      detail.append(result);
    } else detail.append(make('p', 'scene-canvas-node-empty', '尚无生成结果'));
    const edit = make('button', 'scene-canvas-button scene-canvas-edit', '编辑分镜');
    edit.type = 'button';
    edit.setAttribute('aria-label', `编辑分镜 ${index + 1}：${shot.title || '未命名'}`);
    listen(edit, 'click', event => { event.stopPropagation(); onEditShot?.(shot.id); });
    detail.append(edit); card.append(handle, detail); world.append(card); cards.set(shot.id, card);
    listen(card, 'click', event => { if (!event.target.closest('button') && !card.dataset.dragged) select(shot.id, event.shiftKey || event.ctrlKey || event.metaKey); });
    listen(handle, 'pointerdown', event => startDrag(event, shot.id));
    listen(card, 'keydown', event => {
      if (event.target !== card) return;
      if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); select(shot.id, event.shiftKey || event.ctrlKey || event.metaKey); }
      const deltas = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (deltas[event.key]) {
        event.preventDefault(); const before = clone(state); const [x, y] = deltas[event.key]; const distance = event.shiftKey ? 1 : 10;
        state.positions[shot.id].x += x * distance; state.positions[shot.id].y += y * distance; commit(before); render();
      }
    });
  });
  const empty = make('div', 'scene-canvas-empty');
  empty.append(make('h3', '', '把故事放到画布上'), make('p', '', '先创建分镜，再拖动节点组织画面与创作顺序。'));
  empty.hidden = shots.length > 0;
  stage.append(world, empty);
  const footer = make('div', 'scene-canvas-footer');
  const hint = make('span', 'scene-canvas-hint', '拖动空白平移，滚轮缩放，开启多选连接分镜');
  const zoomTools = make('div', 'scene-canvas-zoom');
  const zoomButton = (text, label, action) => {
    const item = make('button', 'scene-canvas-button', text); item.type = 'button'; item.setAttribute('aria-label', label); listen(item, 'click', action); zoomTools.append(item);
  };
  zoomButton('−', '缩小画布', () => zoomBy(1 / 1.2));
  const zoomLabel = make('span', 'scene-canvas-zoom-label'); zoomTools.append(zoomLabel);
  zoomButton('＋', '放大画布', () => zoomBy(1.2));
  zoomButton('适应视图', '将所有分镜适应画布视图', fit);
  const status = make('span', 'scene-canvas-status', '画布就绪');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  footer.append(hint, zoomTools, status); root.append(toolbar, stage, footer); container.replaceChildren(root);

  function announce(text, error = false) { if (disposed) return; status.textContent = text; status.classList.toggle('scene-canvas-error', error); }
  function wouldCycle(from, to) {
    const pending = [to]; const seen = new Set();
    while (pending.length) { const id = pending.pop(); if (id === from) return true; if (seen.has(id)) continue; seen.add(id); for (const edge of state.edges) if (edge.from === id) pending.push(edge.to); }
    return false;
  }
  function commit(before) {
    if (JSON.stringify(before) === JSON.stringify(state)) return;
    undo.push(before); if (undo.length > 50) undo.shift(); redo.length = 0; changed();
  }
  function changed() {
    generation += 1; dirty = true; updateTools(); announce('有更改，等待保存');
    clearTimeout(saveTimer); saveTimer = setTimeout(() => persist(), 750);
  }
  async function persist(manual = false) {
    clearTimeout(saveTimer);
    if (saving) { saveAgain = true; return; }
    if (!dirty && !manual) return;
    const snapshot = clone(state); const version = generation;
    saving = true; saveButton.disabled = true; announce('正在保存画布…');
    try {
      await onSave(snapshot);
      if (generation === version) { dirty = false; announce('画布已保存'); }
      else { saveAgain = true; announce('正在保存后续更改…'); }
    } catch (error) { dirty = true; saveAgain = false; announce('保存失败，本地更改仍保留：' + (error?.message || '请重试'), true); }
    finally { saving = false; if (!disposed) saveButton.disabled = false; if (saveAgain) { saveAgain = false; persist(); } }
  }
  function historyStep(from, to) { if (!from.length) return; to.push(clone(state)); state = from.pop(); changed(); render(); }
  function select(id, modifier = false) {
    if (multiple || modifier) { if (selected.has(id)) selected.delete(id); else selected.add(id); }
    else selected = new Set([id]);
    updateTools(); announce(selected.size === 2 ? '已选择两个分镜，连线方向按选择顺序' : `已选择 ${selected.size} 个分镜`);
  }
  function updateTools() {
    const pair = [...selected]; connectButton.disabled = pair.length !== 2;
    disconnectButton.disabled = pair.length !== 2 || !state.edges.some(edge => pair.includes(edge.from) && pair.includes(edge.to));
    undoButton.disabled = !undo.length; redoButton.disabled = !redo.length;
    for (const [id, card] of cards) { card.classList.toggle('is-selected', selected.has(id)); card.setAttribute('aria-description', selected.has(id) ? '已选择' : '未选择'); }
  }
  function connect() {
    const [from, to] = [...selected]; if (!from || !to || from === to) return;
    if (state.edges.some(edge => edge.from === from && edge.to === to)) { announce('这两个分镜已经连接'); return; }
    if (wouldCycle(from, to)) { announce('无法连接：分镜连线不能形成循环', true); return; }
    const before = clone(state); state.edges.push({ from, to }); commit(before); render();
  }
  function disconnect() {
    const pair = [...selected]; const before = clone(state);
    state.edges = state.edges.filter(edge => !(pair.includes(edge.from) && pair.includes(edge.to))); commit(before); render();
  }
  function arrange() {
    const before = clone(state); shots.forEach((shot, index) => { state.positions[shot.id] = { x: (index % 3) * 310, y: Math.floor(index / 3) * 290 }; });
    fit(false); commit(before); render();
  }
  function render() {
    const viewport = state.viewport; world.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
    zoomLabel.textContent = Math.round(viewport.zoom * 100) + '%';
    for (const [id, card] of cards) { const pos = state.positions[id]; card.style.transform = `translate(${pos.x}px, ${pos.y}px)`; }
    lines.querySelectorAll('.scene-canvas-edge').forEach(line => line.remove());
    for (const edge of state.edges) {
      const start = state.positions[edge.from]; const end = state.positions[edge.to];
      const startX = start.x + 260; const startY = start.y + 100; const endX = end.x; const endY = end.y + 100;
      const bend = Math.max(60, Math.abs(endX - startX) * 0.5);
      const path = document.createElementNS(ns, 'path'); path.classList.add('scene-canvas-edge');
      path.setAttribute('d', `M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX} ${endY}`);
      path.setAttribute('marker-end', `url(#${markerId})`); lines.append(path);
    }
    updateTools();
  }
  function zoomAt(factor, x, y) {
    const viewport = state.viewport; const next = clampZoom(viewport.zoom * factor); const scale = next / viewport.zoom;
    viewport.x = x - (x - viewport.x) * scale; viewport.y = y - (y - viewport.y) * scale; viewport.zoom = next;
  }
  function zoomBy(factor) { const before = clone(state); zoomAt(factor, stage.clientWidth / 2, stage.clientHeight / 2); commit(before); render(); }
  function fit(record = true) {
    if (!shots.length) return;
    const before = clone(state); const positions = Object.values(state.positions);
    const left = Math.min(...positions.map(pos => pos.x)); const top = Math.min(...positions.map(pos => pos.y));
    const right = Math.max(...positions.map(pos => pos.x + 260)); const bottom = Math.max(...positions.map(pos => pos.y + 250));
    const zoom = clampZoom(Math.min(1, (stage.clientWidth - 48) / Math.max(260, right - left), (stage.clientHeight - 48) / Math.max(250, bottom - top)));
    state.viewport = { zoom, x: (stage.clientWidth - (right - left) * zoom) / 2 - left * zoom, y: (stage.clientHeight - (bottom - top) * zoom) / 2 - top * zoom };
    if (record) commit(before); render();
  }
  function startDrag(event, id = null) {
    if (event.button !== 0 || drag || (id && event.target.closest('button'))) return;
    event.preventDefault();
    const target = event.currentTarget; target.setPointerCapture(event.pointerId);
    drag = { id, pointerId: event.pointerId, target, x: event.clientX, y: event.clientY, before: clone(state), moved: false };
    root.classList.add('is-dragging');
  }
  listen(stage, 'pointerdown', event => { if (!event.target.closest('.scene-canvas-node') && event.target !== empty && !empty.contains(event.target)) startDrag(event); });
  listen(root, 'pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x; const dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.id) {
      if (drag.moved && !selected.has(drag.id)) { selected = new Set([drag.id]); updateTools(); }
      const moving = selected.has(drag.id) ? [...selected] : [drag.id];
      for (const id of moving) { const original = drag.before.positions[id]; state.positions[id] = { x: original.x + dx / state.viewport.zoom, y: original.y + dy / state.viewport.zoom }; }
    } else { state.viewport.x = drag.before.viewport.x + dx; state.viewport.y = drag.before.viewport.y + dy; }
    render();
  });
  const endDrag = event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const previous = drag; drag = null; root.classList.remove('is-dragging');
    if (previous.target.hasPointerCapture(event.pointerId)) previous.target.releasePointerCapture(event.pointerId);
    if (previous.moved) { if (previous.id) { const card = cards.get(previous.id); card.dataset.dragged = 'true'; setTimeout(() => { delete card.dataset.dragged; }, 0); } commit(previous.before); }
  };
  listen(root, 'pointerup', endDrag); listen(root, 'pointercancel', endDrag);
  listen(stage, 'wheel', event => {
    event.preventDefault(); const rect = stage.getBoundingClientRect(); zoomAt(Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top); changed(); render();
  }, { passive: false });
  listen(root, 'keydown', event => {
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === 's') { event.preventDefault(); persist(true); }
    if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); historyStep(event.shiftKey ? redo : undo, event.shiftKey ? undo : redo); }
    if (modifier && event.key.toLowerCase() === 'y') { event.preventDefault(); historyStep(redo, undo); }
    if (event.key === 'Escape') { selected.clear(); updateTools(); announce('已取消选择'); }
  });
  render();
  // A view switch drains the last snapshot through the same serial save queue.
  return function cleanup() { clearTimeout(saveTimer); if (dirty) persist(); disposed = true; controller.abort(); container.replaceChildren(); };
}
