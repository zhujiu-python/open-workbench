import { find, fail, now, asset } from './domain.mjs';
import { runOpenAIVideo } from './adapters/openai-video.mjs';

export class TaskQueue {
  constructor(store, saveUpload, {videoPollIntervalMs=2000}={}) { this.store = store; this.saveUpload = saveUpload; this.videoPollIntervalMs=videoPollIntervalMs; this.active = new Map(); this.pumping = false; this.closed = false; }
  async action(taskId, action, data = {}) {
    const result = await this.store.update(state => {
      const task = find(state.tasks, taskId, '任务');
      if (action === 'cancel') {
        if (['completed', 'cancelled', 'failed'].includes(task.status)) fail('该任务已结束。', 409);
        task.status = 'cancelled'; task.error = '用户取消了任务；远端服务可能已经接收请求，请自行确认。';
      } else if (action === 'complete') {
        if (task.mode !== 'manual' || task.status !== 'awaiting') fail('只能登记等待处理的手动任务。', 409);
        if (typeof data.result !== 'string' || !data.result.trim() || data.result.length > 1000000) fail('请填写有效结果或素材网址（最多 100 万字）。');
        this.finish(state, task, data.result.trim());
      } else if (action === 'resume') {
        if(task.kind!=='video'||task.mode!=='api'||!task.remoteId)fail('此任务没有可恢复查询的远端视频标识。',409);
        if(!['failed','cancelled','pending'].includes(task.status))fail('该任务不能重复恢复查询。',409);
        if(this.active.has(taskId))fail('上一请求正在停止，请稍后恢复查询。',409);
        const provider=find(state.providers,task.providerId,'模型服务');
        if(provider.kind!=='video')fail('恢复查询需要视频模型服务。',409);
        if(task.remoteBaseUrl&&provider.baseUrl!==task.remoteBaseUrl)fail('模型服务地址已改变，请恢复原地址后查询原任务。',409);
        task.status='queued';task.error='';
      } else {
        if (action === 'run' && task.status !== 'pending') fail('任务已启动，请使用重试或取消。', 409);
        if (action === 'retry' && !['failed', 'cancelled'].includes(task.status)) fail('只能重试失败或取消的任务。', 409);
        if (this.active.has(taskId)) fail('上一请求正在停止，请稍后重试。', 409);
        if(task.kind==='video'&&task.mode==='api'&&(task.remoteId||task.remoteSubmissionStarted))fail(task.remoteId?'该视频已有远端任务，请使用恢复查询；不会重复创建。':'此前视频创建请求结果未知，请先在平台核对；为避免重复计费，禁止自动重发。',409);
        if (action === 'retry') task.status = 'pending';
        else {
          if (task.mode === 'api') { const provider = find(state.providers, task.providerId, '模型服务'); if (task.kind !== provider.kind) fail('模型服务与任务类型不匹配。'); task.status = 'queued'; }
          else task.status = 'awaiting';
          task.result = ''; task.attempts += 1;
        }
        task.error = '';
      }
      task.updatedAt = now();
      return task;
    });
    if (action === 'cancel') this.active.get(taskId)?.abort();
    if (action === 'run' || action === 'resume' || action === 'cancel') void this.pump();
    return result;
  }
  finish(state, task, result) {
    task.result = result; task.status = 'completed'; task.error = ''; task.updatedAt = now();
    const project = state.projects.find(p => p.id === task.projectId);
    const shot = project?.shots.find(s => s.id === task.shotId);
    if (shot) { shot.result = result; shot.status = 'completed'; shot.updatedAt = now(); project.updatedAt = now(); }
    let resultUrl = ''; try { const p = new URL(result); if (['https:', 'http:'].includes(p.protocol) && !p.username && !p.password) resultUrl = p.href; } catch {}
    if (/^\/media\/[a-zA-Z0-9-]+$/.test(result)) resultUrl = result;
    const existing = state.assets.find(a => a.url === resultUrl && resultUrl.startsWith('/media/'));
    if (existing) { existing.name = shot?.title || existing.name; existing.tags = [...new Set([...existing.tags, '任务结果'])]; existing.updatedAt = now(); }
    else state.assets.push(asset({ name: shot?.title || `任务结果 ${task.id.slice(0,8)}`, type: resultUrl ? task.kind : 'text', url: resultUrl, text: resultUrl ? '' : result, projectId: task.projectId, tags: ['任务结果'] }));
  }
  async pump() {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    try {
      while (!this.closed && this.active.size < this.store.state.settings.concurrency) {
        const pending = this.store.state.tasks.find(t => t.status === 'queued' && !this.active.has(t.id));
        if (!pending) break;
        const controller = new AbortController(); this.active.set(pending.id, controller);
        await this.store.update(state => { const current = find(state.tasks, pending.id); if (current.status === 'queued') { current.status = 'running'; current.updatedAt = now(); } });
        if (this.store.state.tasks.find(t => t.id === pending.id)?.status !== 'running') { this.active.delete(pending.id); continue; }
        void this.execute(pending.id, controller).finally(() => { this.active.delete(pending.id); void this.pump(); });
      }
    } finally { this.pumping = false; }
  }
  async execute(taskId, controller) {
    const task = structuredClone(find(this.store.state.tasks, taskId));
    const provider = this.store.state.providers.find(p => p.id === task.providerId);
    let timeout;
    try {
      if (!provider) throw new Error('模型服务已删除。');
      if(task.kind==='video'){
        timeout=setTimeout(()=>controller.abort(new Error('视频查询超时，请恢复查询原任务。')),30*60*1000);
        const result=await runOpenAIVideo({task,provider,signal:controller.signal,pollIntervalMs:this.videoPollIntervalMs,
          onSubmitting:()=>this.store.update(state=>{const current=find(state.tasks,taskId);if(current.status!=='running'||controller.signal.aborted)throw new Error('任务已停止。');current.remoteSubmissionStarted=true;current.remoteBaseUrl=provider.baseUrl;current.updatedAt=now();}),
          onMetadata:metadata=>this.store.update(state=>{const current=state.tasks.find(t=>t.id===taskId);if(current){Object.assign(current,metadata);current.updatedAt=now();}}),
          onResult:async data=>{if(controller.signal.aborted)throw new Error('已停止本地查询。');const result=await this.saveUpload(data);return result.url;}
        });
        await this.store.update(state=>{const current=state.tasks.find(t=>t.id===taskId);if(current?.status==='running'&&!controller.signal.aborted)this.finish(state,current,result);});
        return;
      }
      const base = provider.baseUrl.replace(/\/$/, '');
      const endpoint = `${base}/${task.kind === 'text' ? 'chat/completions' : 'images/generations'}`;
      timeout = setTimeout(() => controller.abort(new Error('请求超时（120 秒）；请确认平台结果后重试。')), 120000);
      const request = task.kind === 'text' ? { model: provider.model, messages: [{ role: 'user', content: task.prompt }], stream: false } : { model: provider.model, prompt: task.prompt, n: 1 };
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) }, body: JSON.stringify(request), signal: controller.signal, redirect: 'error' });
      if (!response.ok) throw new Error(`模型服务返回 HTTP ${response.status}。请检查地址、模型、密钥与余额。`);
      const chunks = []; let bytes = 0;
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 70*1024*1024) { controller.abort(); throw new Error('模型响应超过 70 MB，已停止接收。'); } chunks.push(chunk); }
      let payload; try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('模型服务未返回有效 JSON。'); }
      let result;
      if (task.kind === 'text') { const content = payload.choices?.[0]?.message?.content; result = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(x=>x.type==='text').map(x=>x.text).join('\n') : ''; }
      else if (typeof payload.data?.[0]?.url === 'string') { const parsed = new URL(payload.data[0].url); if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('模型返回了不支持的图片网址。'); result = parsed.href; }
      else if (typeof payload.data?.[0]?.b64_json === 'string') { if(controller.signal.aborted)throw new Error('请求已取消。'); const uploaded = await this.saveUpload({ name: `生成图片-${task.id.slice(0,8)}.png`, mime: 'image/png', base64: payload.data[0].b64_json, projectId: task.projectId }, false); result = uploaded.url; }
      if (!result || result.length > 1000000) throw new Error('模型响应缺少有效结果或结果过长。');
      await this.store.update(state => { const current = state.tasks.find(t => t.id === taskId); if (current?.status === 'running' && !controller.signal.aborted) this.finish(state, current, result); });
    } catch (error) {
      await this.store.update(state => { const current = state.tasks.find(t => t.id === taskId); if (current?.status === 'running') { current.status = 'failed'; current.error = controller.signal.aborted ? (current.remoteId?'本地查询中断或超时，远端任务可能仍在运行，请恢复查询原任务。':'请求中断或超时；远端可能已处理，请先在平台核对。') : String(error.message).replaceAll(provider?.apiKey || '\u0000', '[已隐藏]').slice(0,500); current.updatedAt = now(); } });
    } finally { clearTimeout(timeout); }
  }
  async close() { this.closed = true; for (const controller of this.active.values()) controller.abort(); while (this.active.size) await new Promise(resolve => setTimeout(resolve, 10)); await this.store.chain; }
}
