// 预挂载与预建新会话（acp/client.mjs 的 premountSession / prepareSpareSession / createSession 认领）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-warm-'));
const projectDir = path.join(tmp, 'proj');
const otherDir = path.join(tmp, 'other');
mkdirSync(projectDir, { recursive: true });
mkdirSync(otherDir, { recursive: true });
const stateFile = path.join(tmp, 'state.json');

process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'data');
process.env.AGY_BIN = path.join(HERE, 'testing', 'fake-acp-agent.mjs');
process.env.FAKE_ACP_STATE_FILE = stateFile;

const { AcpClient, mountSigOf } = await import('./acp/client.mjs');

const client = new AcpClient({
  daemonCwd: path.join(tmp, 'daemon'),
  logFile: null,
  env: { ...process.env, FAKE_ACP_STATE_FILE: stateFile },
});
const calls = [];
const origRequest = client.request.bind(client);
client.request = (method, params, timeoutMs) => {
  calls.push({ method, sessionId: params?.sessionId || '' });
  return origRequest(method, params, timeoutMs);
};

after(() => {
  client.shutdown();
  rmSync(tmp, { recursive: true, force: true });
});

test('挂载指纹：工作目录 / MCP / 系统提示 / 附加目录任一不同就不同', () => {
  const base = { cwd: projectDir, mcpServers: [{ name: 'a', command: 'x', args: [], env: [] }], systemPromptAppend: 'S', additionalDirectories: [otherDir] };
  assert.equal(mountSigOf(base), mountSigOf({ ...base }));
  assert.notEqual(mountSigOf(base), mountSigOf({ ...base, cwd: otherDir }));
  assert.notEqual(mountSigOf(base), mountSigOf({ ...base, systemPromptAppend: 'T' }));
  assert.notEqual(mountSigOf(base), mountSigOf({ ...base, additionalDirectories: [] }));
  assert.notEqual(mountSigOf(base), mountSigOf({ ...base, mcpServers: [] }));
});

test('预建新会话：指纹一致时 createSession 直接拿走（不再 session/new），不一致另起；被拿走时回调、用不上可丢掉', async () => {
  const claimed = [];
  const spareId = await client.prepareSpareSession({ cwd: projectDir, systemPromptAppend: 'P', onClaim: (id) => claimed.push(id) });
  assert.ok(spareId);
  assert.equal(client.isSpareSession(spareId), true);
  assert.equal(client.spareAlive(spareId), true);

  // 指纹不同（换了目录）：不拿它
  calls.length = 0;
  const other = await client.createSession({ cwd: otherDir, systemPromptAppend: 'P' });
  assert.notEqual(other.sessionId, spareId);
  assert.equal(calls.filter((c) => c.method === 'session/new').length, 1);
  assert.equal(client.isSpareSession(spareId), true);

  // 指纹一致：直接拿走，期望的配置照样补发
  calls.length = 0;
  const snap = await client.createSession({ cwd: projectDir, systemPromptAppend: 'P', desiredConfig: { model: 'gemini-4-hydrogen' } });
  assert.equal(snap.sessionId, spareId);
  assert.equal(calls.filter((c) => c.method === 'session/new').length, 0, '拿走备用会话不再 session/new');
  assert.ok(calls.some((c) => c.method === 'session/set_config_option'), '期望的模型照样补发');
  assert.deepEqual(claimed, [spareId]);
  assert.equal(client.isSpareSession(spareId), false);

  const turn = await client.runPrompt({ cwd: projectDir, systemPromptAppend: 'P', promptBlocks: [{ type: 'text', text: '第一句' }] });
  assert.equal(turn.status, 'completed');
  assert.notEqual(turn.sessionId, spareId, '已被拿走的不会再被拿第二次');

  // 用不上：丢掉后不再挂着、不再是备用
  const s2 = await client.prepareSpareSession({ cwd: projectDir, systemPromptAppend: 'Q' });
  assert.equal(await client.discardSpare(s2), true);
  assert.equal(client.isSpareSession(s2), false);
  assert.equal(client.getMountedSnapshot(s2), null);
  assert.equal(await client.discardSpare(s2), false);
});

test('预建的会话不被空闲上限挤掉', async () => {
  const limited = new AcpClient({
    daemonCwd: path.join(tmp, 'daemon-lim'),
    logFile: null,
    maxIdleMountedSessions: 1,
    env: { ...process.env, FAKE_ACP_STATE_FILE: path.join(tmp, 'state-lim.json') },
  });
  try {
    const spareId = await limited.prepareSpareSession({ cwd: projectDir });
    await limited.createSession({ cwd: otherDir });
    await limited.createSession({ cwd: otherDir });
    await limited.createSession({ cwd: otherDir });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(limited.spareAlive(spareId), true);
  } finally {
    limited.shutdown();
  }
});

test('预挂载：挂上内存里有历史的会话；这一轮参数一致直接用，不一致先关掉按这一轮的重挂', async () => {
  const first = await client.runPrompt({ cwd: projectDir, systemPromptAppend: 'A', promptBlocks: [{ type: 'text', text: '沉淀一轮' }] });
  const sid = first.sessionId;
  await client.closeSession(sid);
  assert.equal(client.getMountedSnapshot(sid), null);

  // 没有历史的会话不挂（发消息时会走 session/load，挂了白挂）
  assert.equal(await client.premountSession('00000000-0000-0000-0000-000000000000', { cwd: projectDir }), null);

  const snap = await client.premountSession(sid, { cwd: projectDir, systemPromptAppend: 'A' });
  assert.equal(snap?.sessionId, sid);
  assert.ok(client.getMountedSnapshot(sid));
  assert.equal(await client.premountSession(sid, { cwd: projectDir, systemPromptAppend: 'A' }), null, '已挂着就不动');

  calls.length = 0;
  const t1 = await client.runPrompt({ sessionId: sid, cwd: projectDir, systemPromptAppend: 'A', promptBlocks: [{ type: 'text', text: '续聊' }] });
  assert.equal(t1.status, 'completed');
  assert.deepEqual(calls.filter((c) => /session\/(resume|close|load)/.test(c.method)), [], '参数一致：直接用预挂载的，不再 resume');

  await client.closeSession(sid);
  await client.premountSession(sid, { cwd: projectDir, systemPromptAppend: 'A' });
  calls.length = 0;
  const t2 = await client.runPrompt({ sessionId: sid, cwd: projectDir, systemPromptAppend: 'B', additionalDirectories: [otherDir], promptBlocks: [{ type: 'text', text: '带了别处的附件' }] });
  assert.equal(t2.status, 'completed');
  const seq = calls.filter((c) => /session\/(resume|close|load)/.test(c.method)).map((c) => c.method);
  assert.deepEqual(seq, ['session/close', 'session/resume'], '参数不一致：关掉按这一轮的重挂，和没预挂载时一样');
});
