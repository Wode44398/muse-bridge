// 集成测用的极小 stdio MCP 服务器（由 app-server 按 config.toml 的 mcp_servers 拉起）：
//   plain    直接回一句文本——只用来触发 Codex 的 MCP 工具审批
//   ask      调用时反向发一个表单 elicitation，把客户端的回复原样写进工具结果
//   ask_url  同上，URL 模式
// stdin 关了就退；另有自杀计时，测试被丢下时不留孤儿进程。

import readline from 'node:readline';

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const pending = new Map();
let seq = 0;
setTimeout(() => process.exit(0), 5 * 60_000).unref();

const TOOLS = [
  { name: 'plain', description: 'Plain tool', inputSchema: { type: 'object', properties: { x: { type: 'string' } } } },
  { name: 'ask', description: 'Ask the user a form question via elicitation', inputSchema: { type: 'object', properties: {} } },
  { name: 'ask_url', description: 'Ask the user via url elicitation', inputSchema: { type: 'object', properties: {} } },
];
const FORM = {
  mode: 'form', message: 'Pick a color',
  requestedSchema: { type: 'object', properties: { color: { type: 'string', title: 'Color', enum: ['red', 'blue'] }, note: { type: 'string', title: 'Note' } }, required: ['color'] },
};
const URL_ASK = { mode: 'url', elicitationId: 'el-url-1', url: 'https://example.com/authorize?x=1', message: 'Open this URL to authorize' };

function elicit(params) {
  const id = 'elic-' + (++seq);
  send({ jsonrpc: '2.0', id, method: 'elicitation/create', params });
  return new Promise((resolve) => pending.set(id, resolve));
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('close', () => process.exit(0));
rl.on('line', async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && !m.method) {
    const resolve = pending.get(m.id);
    if (resolve) { pending.delete(m.id); resolve(m); }
    return;
  }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'elic-it', version: '0.0.1' } } });
    return;
  }
  if (m.method === 'tools/list') { send({ jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } }); return; }
  if (m.method === 'tools/call') {
    const name = m.params?.name;
    if (name === 'plain') { send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'plain ok' }] } }); return; }
    const reply = await elicit(name === 'ask_url' ? URL_ASK : FORM);
    send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'elicitation reply: ' + JSON.stringify(reply.result ?? reply.error) }] } });
    return;
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
