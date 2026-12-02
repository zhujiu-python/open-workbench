// Browser-only transport for the dedicated canvas channel and generation API.
// It never retries a submission. Only a deliberate renderer click may submit.
const COORDS = ['canvasId', 'nodeId', 'requestId'];
const INPUT_FIELDS = [...COORDS, 'kind', 'platform', 'model', 'duration', 'ratio', 'prompt', 'accountId', 'mode', 'channelModel', 'count', 'quality', 'imageRatio', 'reasoning', 'imageCount', 'textCount', 'resolution', 'generationMode', 'references'];
const PHASES = new Set(['queued', 'running', 'unknown', 'succeeded', 'failed', 'cancelled']);

export class CanvasAPIError extends Error {
  constructor(message, { status = 0, definitive = false } = {}) {
    super(message); this.name = 'CanvasAPIError'; this.status = status; this.definitive = definitive;
  }
}

function coordinates(value) {
  const result = {};
  for (const key of COORDS) {
    if (typeof value?.[key] !== 'string' || !value[key] || value[key].length > 80) throw new CanvasAPIError('画布请求标识无效。', { status: 400, definitive: true });
    result[key] = value[key];
  }
  return result;
}
function channelView(value) {
  return { url: typeof value?.url === 'string' ? value.url : '', imageModel: typeof value?.imageModel === 'string' ? value.imageModel : '', textModel: typeof value?.textModel === 'string' ? value.textModel : '', configured: value?.configured === true };
}
function jobView(value, kind) {
  const status = value?.status==='preparing'?'queued':PHASES.has(value?.status) ? value.status : 'unknown';
  const result = { taskId: typeof value?.taskId === 'string' ? value.taskId : typeof value?.id === 'string' ? value.id : '', status, uncertain: value?.uncertain === true || status === 'unknown' };
  if (typeof value?.message === 'string') result.message = value.message;
  const results = Array.isArray(value?.results) ? value.results : value?.resultUrl ? [{ type: kind, url: value.resultUrl }] : [];
  result.results = results.filter(item => item && typeof item === 'object').map(item => ({ type: item.type || kind, ...(typeof item.text === 'string' ? { text: item.text } : {}), ...(typeof item.url === 'string' ? { url: item.url } : {}), ...(item.source && typeof item.source === 'object' ? { source: { url: item.source.url, preview: item.source.preview || '', resourceId: item.source.resourceId || '' } } : {}) }));
  return result;
}

export function createCanvasChannelClient({ fetch: fetchImpl = globalThis.fetch, baseURL = '' } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('Canvas API requires fetch.');
  let latestChannel;
  const endpoint = route => baseURL ? new URL(route, baseURL).href : route;
  async function request(route, method = 'GET', data) {
    let response;
    try { response = await fetchImpl(endpoint(route), { method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) }); }
    catch { throw new CanvasAPIError('网络响应不明，请查询原请求，勿重新提交。'); }
    let payload;
    try { payload = await response.json(); }
    catch { throw new CanvasAPIError('服务响应无法确认，请查询原请求。', { status: response.status, definitive: [400, 409].includes(response.status) }); }
    if (!response.ok) throw new CanvasAPIError(typeof payload?.error === 'string' ? payload.error : '画布服务暂不可用。', { status: response.status, definitive: [400, 409].includes(response.status) });
    return payload;
  }
  async function getChannel() { latestChannel = channelView(await request('/api/canvas/channel')); return { ...latestChannel }; }
  async function saveChannel(value) {
    const payload = { url: value.url || '', imageModel: value.imageModel || '', textModel: value.textModel || '', apiKey: value.apiKey || '' };
    // The server compares normalized URLs before deciding whether an empty key
    // may be retained. This client neither caches nor reuses the saved key.
    latestChannel = channelView(await request('/api/canvas/channel', 'POST', payload)); return { ...latestChannel };
  }
  const generationAdapter = {
    async submit(input) {
      coordinates(input);
      const payload = Object.fromEntries(INPUT_FIELDS.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
      try { return jobView(await request('/api/canvas/generations', 'POST', payload), input.kind); }
      catch (error) {
        if (error.definitive) throw error;
        // A missing HTTP response cannot prove that the server did not accept it.
        return { taskId: '', status: 'unknown', uncertain: true, results: [] };
      }
    },
    async status(input) {
      const coords = coordinates(input), query = new URLSearchParams(coords).toString();
      const route = input.taskId ? '/api/canvas/generations/' + encodeURIComponent(input.taskId) + '?' + query : '/api/canvas/generations/by-request?' + query;
      try { return jobView(await request(route), input.kind); }
      catch { return { taskId: input.taskId || '', status: 'unknown', uncertain: true, results: [] }; }
    },
    async cancel(input) {
      const coords = coordinates(input); let taskId = input.taskId;
      if (!taskId) taskId = (await generationAdapter.status(input)).taskId;
      if (!taskId) throw new CanvasAPIError('尚未找到原请求，继续查询，请勿重新提交。');
      await request('/api/canvas/generations/' + encodeURIComponent(taskId) + '/cancel', 'POST', coords);
      return { taskId, status: 'cancelled', stoppedReceiving: true };
    },
  };
  return { getChannel, saveChannel, generationAdapter };
}
