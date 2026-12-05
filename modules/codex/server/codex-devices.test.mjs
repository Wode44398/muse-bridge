// 老会话（sidecar 没有工具形态标记）resume 时挂设备工具（bridge_local_pc）的条件：只给管理员会话、设备通道开着才挂；
// 给 MCP 子进程的 env 只有内部设备接口的本机地址与主机密钥（内部接口操作的是管理员名下的设备，主机密钥不能进别人的会话）。
// 新会话不再挂 stdio MCP：设备走工具中枢的 bridge_device 动态工具（tools/hub.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';

import { CodexAppServer } from './codex.mjs';
import { threadTooling } from './tools/index.mjs';
import { PORT } from '@bridge/core/config/index.mjs';
import { ensureHostSecret } from '@bridge/core/runtime/host-secret.mjs';
import { CORE_REGISTER_URL } from '@bridge/core/modules/core-resolve.mjs';

// 跑一轮（App Server 打桩），拿 thread/start|resume 的参数。extensions = 管理员会话；resume = 老会话续聊（老的 stdio MCP 注入，见 tools/legacy-mcp.mjs）
async function threadParams({ extensions, resume = true }) {
  const server = new CodexAppServer();
  const ctx = { kind: extensions ? 'admin' : 'user', shell: false, key: extensions ? 'admin' : 'u:x' };
  const thread = await threadTooling(ctx, { cwd: process.cwd(), server, tooling: null, resume });
  let captured = null;
  server.ensureStarted = async () => {};
  server.request = async (method, params) => {
    if (method === 'thread/start' || method === 'thread/resume') { captured = params; return { thread: { id: 'device-thread' } }; }
    assert.equal(method, 'turn/start');
    setImmediate(() => server._handleNotification('turn/completed', {
      threadId: params.threadId, turnId: 'device-turn', turn: { status: 'completed' },
    }));
    return { turn: { id: 'device-turn' } };
  };
  try {
    const r = await server.runTurn({ message: 'hi', thread, ...(resume ? { threadId: 'device-thread' } : {}) });
    assert.equal(r.status, 'completed');
    assert.ok(captured, '应发过 thread/start 或 thread/resume');
    return captured;
  } finally { server.shutdown(); }
}

test('老会话 · 管理员 + 设备通道开着：挂 bridge_local_pc，env 只有内部接口地址与主机密钥', async () => {
  delete process.env.BRIDGE_DEVICES;
  const p = await threadParams({ extensions: true });
  const mcp = p.config?.mcp_servers?.bridge_local_pc;
  assert.ok(mcp, '应挂上 bridge_local_pc');
  assert.equal(mcp.command, process.execPath);
  assert.deepEqual(mcp.args.slice(0, 2), ['--import', CORE_REGISTER_URL]);
  assert.match(mcp.args[2], /codex-local-pc-server\.mjs$/);
  assert.deepEqual(mcp.env, { BRIDGE_DEVICE_API: `http://127.0.0.1:${PORT}`, BRIDGE_DEVICE_SECRET: ensureHostSecret() });
  assert.ok(mcp.env.BRIDGE_DEVICE_SECRET.length >= 20);
  assert.match(p.developerInstructions, /bridge_local_pc MCP tools operate the user's registered computers/);
});

test('非管理员会话不挂：内部接口操作的是管理员的设备', async () => {
  const p = await threadParams({ extensions: false });
  assert.equal(p.config?.mcp_servers?.bridge_local_pc, undefined);
  assert.doesNotMatch(p.developerInstructions || '', /bridge_local_pc/);
});

test('设备通道关着（BRIDGE_DEVICES=0）：管理员也不挂', async () => {
  process.env.BRIDGE_DEVICES = '0';
  try {
    const p = await threadParams({ extensions: true });
    assert.equal(p.config?.mcp_servers?.bridge_local_pc, undefined);
    assert.doesNotMatch(p.developerInstructions || '', /bridge_local_pc/);
  } finally { delete process.env.BRIDGE_DEVICES; }
});

test('新会话（管理员）：不挂老的 stdio MCP，设备走中枢的 bridge_device 动态工具', async () => {
  delete process.env.BRIDGE_DEVICES;
  const p = await threadParams({ extensions: true, resume: false });
  assert.equal(p.config?.mcp_servers?.bridge_local_pc, undefined);
  assert.equal(p.config?.mcp_servers?.bridge_browser, undefined);
  const ns = (p.dynamicTools || []).map((t) => t.name);
  assert.ok(ns.includes('bridge'), JSON.stringify(ns));
  assert.ok(ns.includes('bridge_device'), JSON.stringify(ns));
  assert.match(p.developerInstructions, /bridge_device\./);
});
