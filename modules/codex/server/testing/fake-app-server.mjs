// 假的 `codex app-server`：只讲 JSON-RPC，不碰模型与 ~/.codex。给 client.mjs 的单测用真进程跑
// 握手、服务端请求往返、崩溃重启、优雅停止，不依赖本机装没装 Codex。
//
// 环境变量：FAKE_LOG=<文件>  每条收到的消息追加一行 JSON；FAKE_IGNORE_EOF=1  stdin 关了也不退出（测强杀）。
// 测试专用方法：test/crash（立即退出 3）、test/serverRequest {method, params}（向客户端发服务端请求，
// 把客户端的回复原样作为结果）、test/missing（回 -32601）、test/pid（回自己的 pid）。

import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const log = process.env.FAKE_LOG || '';
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
let nextServerId = 0;
const waiting = new Map(); // 服务端请求 id -> 原请求 id

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (log) { try { appendFileSync(log, JSON.stringify(msg) + '\n'); } catch {} }
  if (msg.id != null && !msg.method) {
    const origin = waiting.get(msg.id);
    if (origin == null) return;
    waiting.delete(msg.id);
    send({ id: origin, result: { reply: msg } });
    send({ method: 'serverRequest/resolved', params: { requestId: msg.id } });
    return;
  }
  if (msg.id == null) return;
  switch (msg.method) {
    case 'initialize':
      send({ id: msg.id, result: { userAgent: 'fake/0.0.0', platformFamily: 'test' } });
      break;
    case 'test/crash':
      process.exit(3);
      break;
    case 'test/pid':
      send({ id: msg.id, result: { pid: process.pid } });
      break;
    case 'test/missing':
      send({ id: msg.id, error: { code: -32601, message: 'method not found: test/missing' } });
      break;
    case 'test/serverRequest': {
      const id = nextServerId++;
      waiting.set(id, msg.id);
      send({ id, method: msg.params?.method, params: msg.params?.params || {} });
      break;
    }
    default:
      send({ id: msg.id, result: {} });
  }
});

if (process.env.FAKE_IGNORE_EOF === '1') setInterval(() => {}, 60_000);
else rl.on('close', () => process.exit(0));
