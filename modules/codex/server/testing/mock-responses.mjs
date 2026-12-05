// 假的 OpenAI Responses 接口：真 app-server 的集成测用它代替模型，不花额度、不需要登录。
// Codex 走 Responses 流式协议（SSE，每条 data 带 type）。script(body, n, rec) 决定第 n 次 POST 怎么回：
//   返回 { items:[...], textDeltas?:[...], chunkDelayMs?, delayMs?, status?, error?, usage?, json? }
//   items 是最终输出项（message / function_call / reasoning / custom_tool_call …），原样放进 output_item.done。
//   不给 script（或返回空）就回一条「mock reply <n>」。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rid = () => Math.random().toString(36).slice(2, 8);

export function mockText(text, id) {
  return { type: 'message', id: id || `msg_${rid()}`, role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
}
/** namespace：动态工具的命名空间（Responses 里命名空间工具的调用带 namespace 字段，name 是组内工具名）。 */
export function mockFunctionCall(name, args, callId, { namespace } = {}) {
  const call_id = callId || `call_${rid()}`;
  return { type: 'function_call', id: `fc_${call_id}`, call_id, name, ...(namespace ? { namespace } : {}), arguments: typeof args === 'string' ? args : JSON.stringify(args) };
}
export function mockCustomToolCall(name, input, callId) {
  const call_id = callId || `call_${rid()}`;
  return { type: 'custom_tool_call', id: `ctc_${call_id}`, call_id, name, input };
}
export function mockReasoning(summary, encrypted) {
  return { type: 'reasoning', id: `rs_${rid()}`, summary: summary ? [{ type: 'summary_text', text: summary }] : [], ...(encrypted ? { encrypted_content: encrypted } : {}) };
}

/** 请求体里某个工具的定义（function 工具按 name 找）。 */
export function toolDefinition(body, name) {
  return (Array.isArray(body?.tools) ? body.tools : []).find((tool) => tool?.name === name) || null;
}

/** Codex 回给模型的函数调用结果（下一次请求的 input 里）。 */
export function functionOutputs(body) {
  return (Array.isArray(body?.input) ? body.input : []).filter((item) => item?.type === 'function_call_output');
}

export async function startMockResponses({ script = null, logFile = null } = {}) {
  const requests = [];
  let n = 0;
  const sockets = new Set();
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const rec = { n, method: req.method, url: req.url, body, at: Date.now() };
    requests.push(rec);
    if (logFile) fs.appendFileSync(logFile, JSON.stringify(rec) + '\n');

    if (req.method === 'GET' && /\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model', owned_by: 'mock' }] }));
      return;
    }
    if (req.method !== 'POST') { res.writeHead(404); res.end(); return; }
    const idx = n++;
    let plan;
    try { plan = script ? await script(body, idx, rec) : null; } catch (e) { plan = { status: 500, error: String(e?.message || e) }; }
    plan = plan || { items: [mockText(`mock reply ${idx}`)] };
    if (plan.delayMs) await sleep(plan.delayMs);
    if (plan.status && plan.status !== 200) {
      res.writeHead(plan.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: plan.error || 'mock error', type: plan.errorType || 'server_error', code: plan.errorCode || null } }));
      return;
    }
    if (plan.json) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(plan.json));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const respId = `resp_mock_${idx}`;
    const ev = (obj) => res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`);
    ev({ type: 'response.created', response: { id: respId, status: 'in_progress' } });
    const items = plan.items || [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      ev({ type: 'response.output_item.added', output_index: i, item: { ...item, ...(item.type === 'message' ? { content: [] } : {}) } });
      if (item.type === 'message') {
        const full = item.content?.map((c) => c.text || '').join('') || '';
        const deltas = plan.textDeltas && i === items.findIndex((x) => x.type === 'message') ? plan.textDeltas : [full];
        for (const d of deltas) {
          if (plan.chunkDelayMs) await sleep(plan.chunkDelayMs);
          if (res.destroyed) return;
          ev({ type: 'response.output_text.delta', item_id: item.id, output_index: i, content_index: 0, delta: d });
        }
      }
      if (item.type === 'reasoning' && item.summary?.length) {
        ev({ type: 'response.reasoning_summary_part.added', item_id: item.id, output_index: i, summary_index: 0 });
        ev({ type: 'response.reasoning_summary_text.delta', item_id: item.id, output_index: i, summary_index: 0, delta: item.summary[0].text });
      }
      ev({ type: 'response.output_item.done', output_index: i, item });
    }
    const usage = plan.usage || { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 110 };
    ev({ type: 'response.completed', response: { id: respId, status: 'completed', usage } });
    res.end();
  });
  srv.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  const port = srv.address().port;
  return {
    port,
    requests,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    /** 只算模型调用（POST），不算 /models 之类。 */
    posts: () => requests.filter((r) => r.method === 'POST'),
    setScript(fn) { script = fn; },
    close: () => new Promise((r) => {
      for (const socket of sockets) socket.destroy();
      srv.close(() => r());
    }),
  };
}

/**
 * 写一个指向假接口的 config.toml（模型提供方 mock，Responses 协议，不重试）。extra 原样追加（TOML 文本）。
 * 关掉 apps 与插件市场：否则 app-server 会去连 ChatGPT 的应用目录、往新 home 里 clone 几十 MB 的插件仓库，
 * 测试既慢又依赖外网。
 */
export function writeMockConfig(home, { baseUrl, model = 'mock-model', extra = '' } = {}) {
  fs.mkdirSync(home, { recursive: true });
  const toml = [
    `model = "${model}"`,
    'model_provider = "mock"',
    `chatgpt_base_url = "${baseUrl}"`,
    '',
    '[features]',
    'apps = false',
    'plugins = false',
    'remote_plugin = false',
    'plugin_discovery_prefetch = false',
    '',
    '[model_providers.mock]',
    'name = "Mock"',
    `base_url = "${baseUrl}"`,
    'wire_api = "responses"',
    'env_key = "MOCK_API_KEY"',
    'supports_websockets = false',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    'stream_idle_timeout_ms = 60000',
    '',
    extra,
  ].join('\n');
  const file = path.join(home, 'config.toml');
  fs.writeFileSync(file, toml);
  return file;
}

export const MOCK_ENV = Object.freeze({ MOCK_API_KEY: 'mock-dummy-key' });
