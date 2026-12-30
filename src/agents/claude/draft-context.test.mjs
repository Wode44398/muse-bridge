// 新对话的预计占用：预热进程与新会话的第一份明细记成基准，和真要开的新对话对得上键；没有基准时按预设估。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'claude-draft-'));
const dirs = Object.fromEntries(['data', 'vault', 'cfg', 'proj'].map((d) => [d, path.join(tmp, d)]));
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
Object.assign(process.env, { BRIDGE_DATA_ROOT: dirs.data, VAULT_PATH: dirs.vault, CLAUDE_CONFIG_DIR: dirs.cfg, BRIDGE_NO_ROUTINES: '1' });
const { baseOf, draftKeyOf, measureSpare, usageSink } = await import('./context-usage.mjs');
const { claudeDraftContext } = await import('./draft-context.mjs');
const { planTurn } = await import('./plan.mjs');
const { draftBase, _resetDraftContextForTest } = await import('../../runtime/draft-context.mjs');
const { getContextUsage } = await import('../../runtime/ctx-usage.mjs');
const { createPreset, updatePreset } = await import('../../runtime/claude-prompt/store.mjs');
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const ctx = { kind: 'admin', key: 'draft-test', user: null, sandbox: false, shell: true, configDir: dirs.cfg, dataDir: dirs.data, cwd: dirs.proj, uploads: dirs.data, claudeProjects: path.join(dirs.data, 'claude-projects.json'), allowClaude: true, agents: ['claude'] };
const M = 'claude-opus-5-6';
const cat = (name, tokens, kind) => ({ name, tokens, kind });
const raw = (messages) => ({ model: M, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, totalTokens: 30_000 + messages, isAutoCompactEnabled: true, autoCompactThreshold: 967_000, autocompactSource: 'settings',
  categories: [cat('System prompt', 11_000, 'used'), cat('System tools', 18_000, 'used'), cat('Skills', 1000, 'used'), cat('MCP tools (deferred)', 50_000, 'deferred'), cat('Messages', messages, 'used'), cat('Autocompact buffer', 33_000, 'buffer'), cat('Free space', 900_000, 'free')] });
const runOf = async (o = {}, usage = raw(0)) => {
  const plan = await planTurn(null, null, { message: '', attachments: [], ctx, prewarm: true, model: M, ...o });
  assert.ok(plan, '预热应能算出启动参数');
  return { plan, runModel: M, compact: { window: 1_000_000, auto: true }, q: { getContextUsage: async () => usage }, send() {} };
};

test('没有实测：系统提示词按预设估，条上照样有窗口与默认压缩点', async () => {
  _resetDraftContextForTest();
  writeFileSync(path.join(dirs.proj, 'CLAUDE.md'), '项目规矩。'.repeat(200));
  const u = await claudeDraftContext(ctx, { model: M });
  assert.deepEqual([u.draft, u.measured, u.max, u.autocompact.threshold], [true, false, 1_000_000, 967_000]);
  assert.ok(u.categories.find((c) => c.name === 'Memory files').tokens > 500, 'CLAUDE.md 算在里面');
  assert.equal(u.total, u.categories.filter((c) => c.kind === 'used').reduce((n, c) => n + c.tokens, 0));
  const p = createPreset(ctx, { name: '校对' });
  updatePreset(ctx, p.id, { body: 'rewrite', text: '你是校对员。', tools: 'read', md: 'none', mem: 'none' });
  const small = await claudeDraftContext(ctx, { model: M, promptPreset: p.id });
  assert.ok(small.total < 5000 && small.total < u.total, `换成短的自写预设应小得多：${small.total}`);
  const bare = await claudeDraftContext(ctx, { model: M, promptPreset: 'blank' });
  assert.ok(!bare.categories.some((c) => c.name === 'System tools'), '空白预设没有工具');
});

test('预热进程量过：同样条件的新对话直接用实测；几小时内不重复量；换预设、换型号不沿用', async () => {
  _resetDraftContextForTest();
  const run = await runOf();
  await measureSpare(run);
  const u = await claudeDraftContext(ctx, { model: M });
  assert.deepEqual([u.measured, u.total], [true, 30_000]);
  assert.ok(u.categories.some((c) => c.name === 'MCP tools (deferred)') && !u.categories.some((c) => c.name === 'Messages'));
  let asked = 0;
  await measureSpare({ ...run, q: { getContextUsage: async () => { asked++; return raw(0); } } });
  assert.equal(asked, 0);
  assert.equal((await claudeDraftContext(ctx, { model: M, promptPreset: 'blank' })).measured, false);
  assert.equal((await claudeDraftContext(ctx, { model: 'claude-sonnet-5-6' })).measured, false);
  assert.equal((await claudeDraftContext({ ...ctx, cwd: dirs.vault }, { model: M })).measured, false);
});

test('会话的第一份明细记成基准（去掉对话内容），之后的不再记：聊开以后工具会陆续占进来', async () => {
  _resetDraftContextForTest();
  const run = await runOf();
  usageSink(run, 'sid-1')({ raw: raw(400), autoWindow: true });
  assert.equal(draftBase(draftKeyOf(run)).total, 30_000);
  const later = raw(9000);
  later.categories[1].tokens = 40_000;
  usageSink(run, 'sid-1')({ raw: later, autoWindow: true });
  assert.equal(draftBase(draftKeyOf(run)).total, 30_000);
  assert.equal(getContextUsage(ctx.key, 'sid-1').total, 39_000);
});

test('和用户自己开的新对话不一样的轮不记：续聊、worktree、子会话、项目对话、代发、插件沙箱', async () => {
  const run = await runOf();
  assert.ok(draftKeyOf(run));
  for (const o of [{ sessionId: 'old' }, { ctx: { ...ctx, cwd: path.join(dirs.proj, '.claude', 'worktrees', 'x') } }, { ownLink: {} }, { projectShape: true }, { family: {} }, { pageChat: true }, { snap: {} }, { clean: {}, presetRef: '' }]) assert.equal(draftKeyOf({ ...run, plan: { ...run.plan, ...o } }), '', JSON.stringify(o));
  assert.equal(baseOf({ model: M, categories: [], autocompact: { enabled: false } }).on, false);
});

test('插件的运行模式要到发消息才知道带什么：只给窗口大小', async () => {
  const u = await claudeDraftContext(ctx, { model: M, shape: 'mode:some-plugin/one' });
  assert.deepEqual([u.unknown, u.total, u.max], [true, 0, 1_000_000]);
});
