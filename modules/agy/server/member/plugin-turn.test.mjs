// 插件用 chat.agy 以成员身份跑：开着沙箱的成员一定被拒，没开沙箱的成员看服主给不给用；被拒都说清怎么办、不起进程、不记额度。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { addLogin, box, ctxOf, reset, root, setPolicy, started } from '../testing/member-harness.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

process.env.BRIDGE_PLUGINS_STATE = path.join(root, 'plugins.json');
process.env.BRIDGE_PLUGINS_DIR = path.join(root, 'plugins');
const { kernel } = await import('@bridge/core/plugins/state.mjs');
const { installMixins } = await import('@bridge/core/plugins/host.mjs');
const { refusal, run: runTurn } = await import('../plugin-turn.mjs');
installMixins();
kernel.provide('router', { on: () => () => {}, use: () => () => {}, prefix: () => () => {}, has: () => false });
let api;
await kernel.register({ id: 'bot-plugin', name: 'bot-plugin', source: 'local', dir: root, pluginApi: 3, config: { who: { type: 'array', items: { type: 'user', grant: 'chat.agy' } } }, load: async () => ({ apply: (ctx) => { api = ctx; } }) });
await kernel.setConfig('bot-plugin', { who: ['alice', 'bot'] }, { confirmGrant: true });
await kernel.start?.();
const run = (as) => api.chat.run({ as, agent: 'agy', message: '你好' }).result;

beforeEach(async () => { box._forceBoxForTest(true); await reset(); });

test('沙箱开着：成员（自己的 Google 账号登着也一样）和服务账号都被拒，提示改选服务器主机', async () => {
  addLogin('alice', 'alice-google');
  for (const as of ['alice', 'bot']) {
    const r = await run(as);
    assert.equal(r.code, 'forbidden', JSON.stringify(r));
    assert.match(r.text, /沙箱.*改选服务器主机.*allowHost/s, as);
    assert.doesNotMatch(r.text, /改选服务账号/, as);
  }
  assert.equal(started.length, 0, '他的账号一次都没动');
  await assert.rejects(async () => run('bob'), /没有授权/, '没选过的成员当场抛');
});

test('没进沙箱的成员：服主没打开「向成员提供 Antigravity」就被拒，打开了放行；服务账号不受影响', () => {
  box._forceBoxForTest(false);
  setPolicy({ member: { hostAgy: false } });
  assert.match(Object.values(refusal(ctxOf('alice'))).join(), /向成员提供 Antigravity.*服务账号/s);
  assert.equal(refusal(ctxOf('bot')), null);
  setPolicy({ member: { hostAgy: true } });
  assert.equal(refusal(ctxOf('bob')), null);
  const text = Object.values(refusal(ctxOf('alice'))).join();
  assert.match(text, /未开通 Antigravity.*完全信任.*服务账号/s, '普通档');
});

test('成员身份只能附自己够得到的文件：主机上的、别的成员的都不行', async () => {
  box._forceBoxForTest(false);
  setPolicy({ member: { hostAgy: true } });
  const ctx = ctxOf('bob'), put = (dir) => { mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'x.txt'); writeFileSync(f, 'x'); return f; };
  // 附件过关之后就停下：这里只看附件这道关，不起进程
  const attach = async (file) => (await runTurn(ctx, { prompt: '看', attachments: [file], signal: AbortSignal.abort() })).text;
  assert.equal(await attach(put(ctx.uploads)), '已取消');
  assert.equal(await attach(put(ctx.cwd)), '已取消');
  for (const dir of [path.join(root, 'vault'), ctxOf('alice').uploads, ctxOf('alice').cwd]) assert.match(await attach(put(dir)), /附件不在该账号的文件夹内/, dir);
  assert.equal(started.length, 0);
});
