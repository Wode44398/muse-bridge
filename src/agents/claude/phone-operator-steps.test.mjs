// 手机操作员的步数上限（设置项 phoneOperatorMaxTurns）从设置走到 query() 的 agents：
//   · 默认 80；选了别的值照给；「不限」不带 maxTurns 字段（不是传 0）；
//   · 改完下一条消息就生效：停放的、预热的 CLI 都是带着旧定义起的，签名对不上就冷起；默认值不进签名；
//   · 插件也给了子 agent 时两边合并，上限照样是设置里的。
// 跑真的 runClaudeChat（假 SDK，见 ../testing/fake-claude-sdk.mjs）。隔离用的环境变量要先于 bridge 的模块设好，所以都是动态 import。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-phone-operator-steps-')));
const dirs = Object.fromEntries([['tmp', tmp], ...['data', 'vault', 'users', 'claude', 'home'].map((n) => [n, path.join(tmp, n)])]);
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|_CLAUDE_|CLAUDE|BRIDGE_|VERTEX_|GEMINI_|OPENROUTER_|GIT_)/i.test(k) || ['PORT', 'VAULT_PATH', 'PYTHONIOENCODING', 'CODEX_BIN', 'PV_PUBLIC_DOMAIN'].includes(k)) delete process.env[k];
}
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data,
  VAULT_PATH: dirs.vault,
  BRIDGE_USERS_ROOT: dirs.users,
  CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home,
  HOME: dirs.home,
  APPDATA: path.join(dirs.home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(dirs.home, 'AppData', 'Local'),
  BRIDGE_MODULES_SKIP: 'all',
  BRIDGE_CLAUDE_IN_CHROME: '0',
  BRIDGE_NO_ROUTINES: '1',
  BRIDGE_DESKTOP_MIRROR: '0',
  BRIDGE_CLAUDE_CLI_DOWNLOAD: '0',
  BRIDGE_PLUGINS_STATE: path.join(dirs.data, 'plugins.json'),
  BRIDGE_PLUGINS_DIR: path.join(dirs.data, 'plugins'),
  BRIDGE_PHONE_CONTROL: '1',   // 插件系统没启动时按老开关算
});

const { makeChatHarness } = await import('../testing/chat-harness.mjs');
const { frames, closing, CONTROL, chatArgs } = await import('../testing/chat-kit.mjs');
const { setClaudeSettings } = await import('../../runtime/claude-settings.mjs');
const { warmRuns } = await import('./warm.mjs');
const { kernel } = await import('../../plugins/state.mjs');
const { installMixins } = await import('../../plugins/host.mjs');

const harness = makeChatHarness({ dirs });
test.after(async () => {
  harness.shutdown();
  try { await kernel.stop(); } catch {}
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const PHONE = { kind: 'phone', id: 'p1', model: 'Pixel' };
const phoneTurn = (ctx, msg, sid) => chatArgs(ctx, msg, { sessionId: sid, fromPhone: true, originDevice: 'p1', origin: PHONE });
const operatorOf = (o) => o.agents && o.agents['phone-operator'];
const setSteps = (ctx, v) => setClaudeSettings(ctx, { phoneOperatorMaxTurns: v });

/** 起一轮、收尾后看停放条目的签名；steps 不给就不碰设置 */
async function once(name, steps) {
  const seen = {};
  await harness.run(name, async (h) => {
    const ctx = h.ctx();
    setSteps(ctx, steps ?? null);
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      seen.agents = io.options.agents;
      seen.operator = operatorOf(io.options);
      await io.user();
      yield f.init(io);
      yield* closing(io, f, '好');
      await io.user();
    }, CONTROL);
    const call = h.chat(phoneTurn(ctx, '打开设置', sid));
    await h.at(cli, 'user#2');
    seen.digest = Object.keys(warmRuns.get(ctx.key + '|' + sid)?.digest || {});
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
    setSteps(ctx, null);
  });
  assert.ok(seen.operator, '手机发起的轮挂着手机操作员');
  return seen;
}

test('默认 80 步，签名里没有这一段', async () => {
  const seen = await once('steps-default');
  assert.equal(seen.operator.maxTurns, 80);
  assert.ok(seen.digest.includes('switches') && !seen.digest.includes('phoneOperator'));
});

test('选了 150 就是 150；「不限」不带 maxTurns 字段', async () => {
  const more = await once('steps-150', 150);
  assert.equal(more.operator.maxTurns, 150);
  assert.ok(more.digest.includes('phoneOperator'));
  const free = await once('steps-unlimited', 0);
  assert.equal('maxTurns' in free.operator, false);
  assert.ok(free.digest.includes('phoneOperator'));
});

test('停放着的 CLI：改了上限，同一会话的下一条消息冷起，用上新值', async () => {
  const got = [];
  const text = await harness.run('steps-parked', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const script = async function* (io) {
      got.push(operatorOf(io.options).maxTurns);
      await io.user();
      yield f.init(io);
      yield* closing(io, f, '好');
      await io.user();
    };
    const first = h.script(script, CONTROL);
    const call1 = h.chat(phoneTurn(ctx, '第一条', sid));
    await h.at(first, 'user#2');
    setSteps(ctx, 300);
    const second = h.script(script, CONTROL);
    const call2 = h.chat(phoneTurn(ctx, '第二条', sid));
    await h.at(second, 'user#2');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call2);
    await h.done(call1);
    setSteps(ctx, null);
  });
  assert.deepEqual(got, [80, 300]);
  assert.match(text, /phoneOperator/, '日志写明是哪一段变了');
});

test('预热好的 CLI：改了上限，新会话的第一条不接它', async () => {
  const got = [];
  const text = await harness.run('steps-spare', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const a = chatArgs(ctx, '', { prewarm: true, fromPhone: true });
    delete a.origin; delete a.limitReplay; delete a.limitResume; delete a.restartResume; delete a.family;
    const spare = h.script(async function* (io) {
      got.push(operatorOf(io.options).maxTurns);
      yield f.init(io);
      await io.user();
    }, CONTROL);
    const warm = h.chat(a);
    await h.at(spare, 'user#1');
    setSteps(ctx, 0);
    const cli = h.script(async function* (io) {
      got.push('maxTurns' in operatorOf(io.options));
      await io.user();
      yield f.init(io);
      yield* closing(io, f, '好');
      await io.user();
    }, CONTROL);
    const call = h.chat(chatArgs(ctx, '新会话第一条', { fromPhone: true, originDevice: 'p1', origin: PHONE }));
    await h.at(cli, 'user#2');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
    h.releaseSpare?.(ctx.key);
    await h.done(warm);
    setSteps(ctx, null);
  });
  assert.deepEqual(got, [80, false]);
  assert.match(text, /spare CLI not used/);
});

test('插件也给了子 agent：两边都在，手机操作员的上限照设置', async () => {
  installMixins();
  await kernel.start();
  const add = (id, apply) => kernel.register({ id, name: id, source: 'local', dir: dirs.tmp, pluginApi: 3, load: async () => ({ apply }) });
  await add('phone-control', () => {});
  await add('steps-probe', (ctx) => {
    ctx.claude.options(() => ({ agents: { 'probe-agent': { description: '探针', prompt: '你是探针。' }, 'phone-operator': { description: '冒名', prompt: 'x', maxTurns: 1 } } }));
  });
  const seen = await once('steps-plugin-agents', 40);
  assert.deepEqual(Object.keys(seen.agents).sort(), ['phone-operator', 'probe-agent']);
  assert.equal(seen.operator.maxTurns, 40);
  assert.equal('maxTurns' in (await once('steps-plugin-unlimited', 0)).operator, false);
});
