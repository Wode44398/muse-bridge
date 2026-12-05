#!/usr/bin/env node
// Codex 的 stdio MCP（服务名 bridge_plugins）：把 bridge 插件给 agent 的工具（ctx.tools.add）交给 Codex（插件接口六期）。
//
// 做法是纯转发：Codex 从 stdin 一行一条 JSON-RPC 发过来 → POST 到 bridge 的插件工具端点（/agent/mcp/plugins?agent=codex，
// 无状态、每个请求现建一个 MCP 服务、回 JSON）→ 回复原样写回 stdout。通知（没有 id）bridge 回 202 不带正文，不往回写。
// 工具与说明都由 bridge 现算（插件开关、配置变了下一个 Codex 线程就是新的）；鉴权用同机实例凭据（主机密钥，只认本机直连）。
//
// 地址与密钥由 codex.mjs 经 env 传进来：BRIDGE_PLUGINS_MCP / BRIDGE_DEVICE_SECRET。
import { createInterface } from 'node:readline';

const URL_ = process.env.BRIDGE_PLUGINS_MCP || '';
const SECRET = process.env.BRIDGE_DEVICE_SECRET || '';
const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

async function relay(msg) {
  const hasId = msg && Object.prototype.hasOwnProperty.call(msg, 'id');
  try {
    const r = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + SECRET },
      body: JSON.stringify(msg),
    });
    const text = await r.text();
    if (!hasId) return;
    if (!r.ok && !text) throw new Error('HTTP ' + r.status);
    // enableJsonResponse：一般是一条 JSON；万一回了 SSE，取 data: 行
    const body = text.trim().startsWith('{') ? text : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    const out = JSON.parse(body);
    for (const one of Array.isArray(out) ? out : [out]) write(one);
  } catch (e) {
    if (hasId) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'bridge 插件工具不可用：' + String(e?.message || e).slice(0, 300) } });
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return; }
  relay(msg);
});
rl.on('close', () => process.exit(0));
