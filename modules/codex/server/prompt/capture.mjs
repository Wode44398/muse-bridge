// Codex 自己加在正文之外的几段（权限、环境、协作模式、技能清单…）没有接口能读到，只有真发一轮才拼出来。
// 办法：在用着的进程里开一条不落盘的临时线程，把模型地址指到本机的假接口，收下它发出来的请求就是原文。
// 不花额度、不进会话列表；线程没有主人，别处的认领逻辑也不会碰它。
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { roughTokens } from '@bridge/core/runtime/prompt-presets/context.mjs';
import { OFFICIAL_SWITCH } from './sections.mjs';

const WAIT_MS = 15_000;
const TTL_MS = 10 * 60_000;
const PROVIDER = 'bridge_preview';
// 正文与说明换成记号，只为看出它们排在哪
const BODY = '[[bridge:body]]', NOTES = '[[bridge:notes]]';

// 按开头的标签认；后三种没有开关，照样发给模型，预览里要看得到
const TAGS = [
  ['cxPermissions', /^<permissions/], ['cxEnvironment', /^<environment_context/], ['cxModes', /^<collaboration_mode/],
  ['cxApps', /^<apps_instructions/], ['cxSkills', /^<skills_instructions/],
  ['cxTools', /^<tools/], ['cxAgents', /^<multi_agent/], ['cxProject', /^# AGENTS\.md|^<user_instructions/],
];

/** 收一次请求就完的假模型接口 → { url, body: Promise<请求体>, close } */
async function sink() {
  let got;
  const body = new Promise((r) => { got = r; });
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    try { for await (const c of req) chunks.push(c); } catch { return; }
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    try { got(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { got(null); }
    const response = { id: 'resp_preview', object: 'response', status: 'completed', output: [], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(['response.created', 'response.completed'].map((type) => `event: ${type}\ndata: ${JSON.stringify({ type, response })}\n\n`).join(''));
  });
  await new Promise((ok, no) => { srv.once('error', no); srv.listen(0, '127.0.0.1', ok); });
  const close = () => { srv.close(); srv.closeAllConnections?.(); };
  return { url: `http://127.0.0.1:${srv.address().port}/v1`, body, close };
}

/** 请求体 → [{ id, text }]，先后就是发出去的先后；id 为 body / notes 的是占位 */
export function partsOf(body) {
  const out = [];
  const put = (text) => {
    const s = String(text || '').trim();
    if (!s) return;
    const id = s === BODY ? 'body' : s === NOTES ? 'notes' : TAGS.find(([, re]) => re.test(s))?.[0] || 'cxOther';
    out.push({ id, text: s });
  };
  put(body?.instructions);
  const input = Array.isArray(body?.input) ? body.input : [];
  // 最后一条是我们发的那句话
  for (const m of input.slice(0, -1)) if (m?.type === 'message') for (const c of Array.isArray(m.content) ? m.content : []) put(c?.text);
  return out;
}

/** 工具清单约占多少：新型号不放在 tools 里，而是 input 里的 additional_tools 项（代码模式） */
export const toolTokensOf = (body) => roughTokens(JSON.stringify(body?.tools || []))
  + (Array.isArray(body?.input) ? body.input : []).reduce((n, m) => n + (m?.type && m.type !== 'message' ? roughTokens(JSON.stringify(m)) : 0), 0);

async function capture(server, { cwd, model, thread, sandbox, approvalPolicy }) {
  const api = await sink();
  const empty = cwd ? null : mkdtempSync(path.join(os.tmpdir(), 'codex-preview-'));
  let threadId = null, timer;
  try {
    await server.ensureStarted();
    const { mcp_servers: mcp = {}, ...config } = { ...(thread.config || {}) };
    for (const key of Object.values(OFFICIAL_SWITCH)) delete config[key];
    // 外接的 MCP 服务一个也不用起：它们不影响这几段，起起来又慢
    const own = await server.request('config/read', { cwd: cwd || empty, includeLayers: false }, 5000).then((r) => r?.config?.mcp_servers || {}, () => ({}));
    for (const name of Object.keys(own)) if (!(name in mcp) && /^[\w-]+$/.test(name)) config[`mcp_servers.${name}.enabled`] = false;
    // 这一轮不是用户发的：别去叫用户配的通知程序与钩子
    config.notify = [];
    config.features = { ...(config.features || {}), hooks: false };
    config['model_providers.' + PROVIDER] = { name: 'Preview', base_url: api.url, wire_api: 'responses', supports_websockets: false, request_max_retries: 0, stream_max_retries: 0, requires_openai_auth: false };
    const { config: _c, developerInstructions: _d, baseInstructions: _b, ...rest } = thread;
    const r = await server.request('thread/start', {
      ...rest, cwd: cwd || empty, ...(model ? { model } : {}), sandbox, approvalPolicy, ephemeral: true, modelProvider: PROVIDER,
      baseInstructions: BODY, developerInstructions: NOTES, config,
    }, WAIT_MS);
    threadId = r?.thread?.id || null;
    if (!threadId) return null;
    await server.request('turn/start', { threadId, input: [{ type: 'text', text: '.' }] }, WAIT_MS);
    const body = await Promise.race([api.body, new Promise((ok) => { timer = setTimeout(() => ok(null), WAIT_MS); })]);
    // 没指定文件夹时借的是临时目录，路径不给人看
    return body && { parts: partsOf(body).map((p) => (empty ? { ...p, text: p.text.replaceAll(empty, '…') } : p)), toolTokens: toolTokensOf(body) };
  } finally {
    clearTimeout(timer);
    if (threadId) await server.request('thread/unsubscribe', { threadId }, 5000).catch(() => {});
    api.close();
    if (empty) try { rmSync(empty, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

const held = new Map();   // 键 → { at, job }

/**
 * 官方附加段 → { parts: [{ id, text }], toolTokens: 工具清单约占多少 } | null（没取到）。同一个号、型号、文件夹、权限档十分钟内只取一次；retry = 不用上次的。
 * thread：发新对话时会带的参数（threadSetup 的 params），其中的正文与说明换成记号。
 */
export async function officialParts(server, { key, cwd = null, model = null, thread = {}, sandbox, approvalPolicy, retry = false }) {
  const k = [key, cwd || '', model || '', sandbox, approvalPolicy].join('\u0000');
  for (const [x, e] of held) if (Date.now() - e.at > TTL_MS) held.delete(x);
  const old = held.get(k);
  if (old && !retry) return old.job;
  const e = { at: Date.now(), job: capture(server, { cwd, model, thread, sandbox, approvalPolicy }).catch((err) => { console.warn('[codex-prompt] 官方附加说明没取到：', err?.message || err); return null; }) };
  held.set(k, e);
  const got = await e.job;
  if (!got && held.get(k) === e) held.delete(k);
  return got;
}

export function _resetCaptureForTest() { held.clear(); }
