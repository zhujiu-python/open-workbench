import { randomUUID } from 'node:crypto';

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const fail = (message, status = 400) => { throw new HttpError(status, message); };
export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export function object(value, label = '请求') { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}必须是对象。`); return value; }
export function text(value, label, max = 20000, required = false) {
  if (value === undefined) { if (required) fail(`请填写${label}。`); return ''; }
  if (typeof value !== 'string' || value.length > max) fail(`${label}必须为不超过 ${max} 字的文本。`);
  if (required && !value.trim()) fail(`请填写${label}。`);
  return value.trim();
}
export function choice(value, values, fallback) { const result = value ?? fallback; if (!values.includes(result)) fail(`无效选项：${String(result).slice(0,80)}`); return result; }
export function integer(value, label, min, max, fallback) { const n = value ?? fallback; if (!Number.isInteger(n) || n < min || n > max) fail(`${label}必须是 ${min}–${max} 的整数。`); return n; }
export function url(value, required = true) {
  const raw = text(value, '网址', 4096, required);
  if (!raw) return '';
  let parsed; try { parsed = new URL(raw); } catch { fail('网址格式不正确。'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) fail('仅支持不带用户名密码的 HTTP(S) 网址。');
  return parsed.href;
}
export function assetUrl(value) { if (typeof value === 'string' && /^\/media\/[a-zA-Z0-9-]+$/.test(value)) return value; return url(value, false); }
export function find(list, key, label = '记录') { const result = list.find(x => x.id === key); if (!result) fail(`${label}不存在。`, 404); return result; }
export const stamp = (record) => ({ id: id(), ...record, createdAt: now(), updatedAt: now() });
export function project(data) { object(data); return stamp({ name: text(data.name, '项目名称', 160, true), description: text(data.description, '项目说明', 20000), shots: [] }); }
export function shot(data) { object(data); return stamp({ title: text(data.title ?? '未命名分镜', '分镜标题', 200, true), prompt: text(data.prompt, '提示词', 100000), negativePrompt: text(data.negativePrompt, '负面提示词', 20000), kind: choice(data.kind, ['text', 'image', 'video'], 'image'), duration: integer(data.duration, '时长', 1, 3600, 5), status: 'draft', result: '' }); }
export function account(data) {
  object(data);
  const platform = choice(data.platform, ['doubao','jimeng','qianwen','kimi','dola','lovart','oiioii','custom','chatgpt'], 'doubao');
  const defaults = {doubao:'https://www.doubao.com/chat/',jimeng:'https://jimeng.jianying.com/ai-tool/home',qianwen:'https://www.qianwen.com/',kimi:'https://www.kimi.com/',dola:'https://www.dola.com/chat/',lovart:'https://www.lovart.ai/zh/home',oiioii:'https://www.oiioii.ai/home',chatgpt:'https://chatgpt.com/'};
  if(data.automationEnabled!==undefined&&typeof data.automationEnabled!=='boolean')fail('自动任务开关必须为布尔值。');
  return stamp({name:text(data.name,'会话名称',160),platform,url:url(data.url||defaults[platform]),notes:text(data.notes,'备注',20000),proxy:proxy(data.proxy),group:text(data.group,'会话分组',80),automationEnabled:data.automationEnabled??true});
}
export function proxy(value) { const raw = text(value, '代理', 1000); if (!raw) return ''; let parsed; try { parsed = new URL(raw); } catch { fail('代理格式应为 http://主机:端口 或 socks5://主机:端口。'); } if (!['http:', 'https:', 'socks5:'].includes(parsed.protocol) || parsed.username || parsed.password || !parsed.port || (parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) fail('代理仅支持无账号密码的 HTTP(S)/SOCKS5 主机与端口。'); return parsed.href.replace(/\/$/, ''); }
export function prompt(data) { object(data); return stamp({ name: text(data.name, '模板名称', 160, true), category: text(data.category ?? '通用', '分类', 80), content: text(data.content, '提示词', 100000, true), negativePrompt: text(data.negativePrompt, '负面提示词', 20000) }); }
export function provider(data) { object(data); const baseUrl = url(data.baseUrl).replace(/\/$/, ''); const parsed = new URL(baseUrl); if(parsed.search || parsed.hash) fail('模型服务地址不能含查询参数或锚点。'); return stamp({ name: text(data.name, '服务名称', 160, true), baseUrl, model: text(data.model, '模型名称', 200, true), kind: choice(data.kind, ['text', 'image', 'video'], 'text'), apiKey: text(data.apiKey, 'API Key', 4096), videoSeconds: choice(data.videoSeconds,[4,8,12],4),videoSize: choice(data.videoSize,['720x1280','1280x720'],'1280x720') }); }
export function asset(data) { object(data); return stamp({ name: text(data.name, '素材名称', 240, true), type: choice(data.type, ['image', 'video', 'text', 'audio', 'file'], 'text'), url: assetUrl(data.url), text: text(data.text, '素材内容', 1000000), projectId: text(data.projectId, '项目标识', 100), tags: tags(data.tags),...(data.origin===undefined?{}:{origin:choice(data.origin,['canvas-local','canvas-generation','library-import','account-download'])}) }); }
export function tags(value) { if (value === undefined) return []; if (!Array.isArray(value) || value.length > 30) fail('标签必须为不超过 30 项的数组。'); return value.map(x => text(x, '标签', 80, true)); }
export function task(data, state) {
  object(data);
  const projectId = text(data.projectId, '项目标识', 100); const shotId = text(data.shotId, '分镜标识', 100);
  const owner = projectId ? find(state.projects, projectId, '项目') : undefined;
  const source = shotId ? find(owner?.shots ?? [], shotId, '分镜') : undefined;
  const mode = choice(data.mode, ['manual', 'api'], 'manual'); const kind = choice(data.kind ?? source?.kind, ['image', 'video', 'text'], 'image');
  const providerId = text(data.providerId, '服务标识', 100); const accountId = text(data.accountId, '会话标识', 100);
  if (providerId) find(state.providers, providerId, '模型服务'); if (accountId) find(state.accounts, accountId, '会话');
  if (mode === 'api') { const p = find(state.providers, providerId, '模型服务'); if (p.kind !== kind) fail('任务类型与模型服务不匹配。'); }
  const videoProvider=state.providers.find(p=>p.id===providerId);
  return stamp({ projectId, shotId, prompt: text(data.prompt ?? source?.prompt, '任务提示词', 100000, true), negativePrompt: text(data.negativePrompt ?? source?.negativePrompt, '负面提示词', 20000), kind, mode, providerId, accountId, status: 'pending', result: '', error: '', attempts: 0,...(kind==='video'?{videoSeconds:choice(data.videoSeconds,[4,8,12],videoProvider?.videoSeconds??4),videoSize:choice(data.videoSize,['720x1280','1280x720'],videoProvider?.videoSize??'1280x720')}:{} ) });
}
export function publicState(state) { return { ...state, providers: state.providers.map(({ apiKey, ...p }) => ({ ...p, apiKey: '', hasKey: Boolean(apiKey) })) }; }
export function subtitle(project) {
  let position = 0;
  const time = seconds => `${String(Math.floor(seconds/3600)).padStart(2,'0')}:${String(Math.floor(seconds/60)%60).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')},000`;
  return project.shots.map((s,i) => { const start = position; position += s.duration; return `${i+1}\n${time(start)} --> ${time(position)}\n${s.title}\n`; }).join('\n');
}
