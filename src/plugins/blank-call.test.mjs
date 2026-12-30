// 内置插件「空白调用」：在目录里、设置能存；工具把文件按顺序放进干净的上下文，可点名预设当背景。不真起 Claude（ctx.chat 换假执行器）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-blank-call-'));
Object.assign(process.env, { BRIDGE_DATA_ROOT: tmp, BRIDGE_PLUGINS_STATE: path.join(tmp, 'plugins.json'), BRIDGE_PLUGINS_DIR: path.join(tmp, 'plugins'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude') });

const { kernel } = await import('./state.mjs');
const { installMixins } = await import('./host.mjs');
const { CATALOG } = await import('./catalog.mjs').then((m) => ({ CATALOG: m.CATALOG || m.catalog || m.default || Object.values(m).find(Array.isArray) }));
const CT = await import('./claude-tools.mjs');
const chat = await import('./chat.mjs');
const P = await import('../runtime/claude-prompt.mjs');

installMixins();
kernel.provide('router', { on: () => () => {}, use: () => () => {}, prefix: () => () => {}, has: () => false });
const HOST = { kind: 'admin', sandbox: false, cwd: tmp, key: 'admin', dataDir: path.join(tmp, 'host') };
mkdirSync(HOST.dataDir, { recursive: true });

test.before(async () => { await kernel.register(CATALOG.find((d) => d.id === 'blank-call')); await kernel.start(); });
test.after(async () => { await kernel.stop(); chat._setTestRunner(null); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const turn = (over = {}) => ({ kind: 'chat', ctx: HOST, snap: null, sessionId: 's1', cwd: tmp, ...over });
async function call(args) {
  const { mcpServers } = CT.pluginClaudeTurn(turn());
  const srv = mcpServers[CT.serverKeyOf('blank-call')];
  const tool = srv.instance._registeredTools.run;
  const r = await (tool.handler || tool.callback)(args, {});
  return { text: r.content.map((c) => c.text).join(''), isError: !!r.isError };
}

test('默认停用；开了之后设置按表单校验', async () => {
  assert.equal(CT.pluginClaudeTurn(turn())?.mcpServers?.[CT.serverKeyOf('blank-call')], undefined);
  await kernel.setConfig('blank-call', { callPrompt: '默认那段', callParallel: 2, callDailyUsd: 5 });
  await kernel.setEnabled('blank-call', true);
  assert.equal(kernel.isActive('blank-call'), true);
  assert.equal(kernel.configOf('blank-call').callParallel, 2);
});

test('文件全文 + 任务说明；系统提示词：默认那段 / 自己给的 / 点名预设', async () => {
  const seen = [];
  chat._setTestRunner(async (_ctx, o) => { seen.push(o); return { sessionId: 's' + seen.length, text: '答案', answer: '答案', isError: false, files: [] }; });
  writeFileSync(path.join(tmp, 'a.txt'), '甲章');
  writeFileSync(path.join(tmp, 'b.txt'), '乙章');
  let r = await call({ message: '找伏笔', files: ['b.txt', 'a.txt'] });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /答案/);
  const sent = JSON.stringify(seen[0]);
  assert.ok(sent.indexOf('乙章') < sent.indexOf('甲章') && sent.indexOf('甲章') < sent.indexOf('找伏笔'));
  assert.match(sent, /默认那段/);
  const p = P.createPreset(HOST, { name: '编辑', from: 'blank' });
  P.updatePreset(HOST, p.id, { text: '你是编辑' });
  r = await call({ message: 'x', preset: '编辑', out: 'out/r.md' });
  assert.match(JSON.stringify(seen[1]), /你是编辑/);
  assert.doesNotMatch(JSON.stringify(seen[1]), /默认那段/);
  assert.equal(readFileSync(path.join(tmp, 'out', 'r.md'), 'utf8'), '答案');
  const n = seen.length;
  assert.equal((await call({ message: 'x', preset: '没有' })).isError, true);
  assert.equal((await call({ message: 'x', files: ['缺.txt'] })).isError, true);
  assert.equal(seen.length, n, '放不进去就不调用');
});
