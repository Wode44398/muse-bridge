// Codex 的插件工具转发（bridge_plugins）：stdin 一行一条 JSON-RPC → POST 到端点 → 回复写回 stdout；通知不回；端点挂了回 JSON-RPC 错误。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./codex-plugins-server.mjs', import.meta.url));

test('转发请求、带上密钥、通知不回、端点出错时回 JSON-RPC 错误', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const m = JSON.parse(b);
      seen.push({ auth: req.headers.authorization, url: req.url, method: m.method });
      if (m.method === 'boom') { res.writeHead(500); res.end(); return; }
      if (!('id' in m)) { res.writeHead(202); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { echo: m.method } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/agent/mcp/plugins?agent=codex`;
  const p = spawn(process.execPath, [SCRIPT], { env: { ...process.env, BRIDGE_PLUGINS_MCP: url, BRIDGE_DEVICE_SECRET: 's3cret' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const out = [];
  let buf = '';
  p.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'boom' }) + '\n');
  const t0 = Date.now();
  while (out.length < 2 && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 20));
  p.stdin.end();
  await new Promise((r) => server.close(r));
  const byId = Object.fromEntries(out.map((m) => [m.id, m]));
  assert.deepEqual(byId[1].result, { echo: 'tools/list' });
  assert.equal(byId[2].error.code, -32603);
  assert.equal(out.length, 2);   // 通知没有回话
  assert.ok(seen.every((s) => s.auth === 'Bearer s3cret' && s.url === '/agent/mcp/plugins?agent=codex'));
  assert.deepEqual(seen.map((s) => s.method).sort(), ['boom', 'notifications/initialized', 'tools/list']);
});
