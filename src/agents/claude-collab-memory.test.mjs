// 全 agent 协作第 5 期 M2（Claude 接上共用记忆）：跑真的 runClaudeChat 与 runHeadlessTurn（假 SDK），钉住——
//   · 不变性：协作空间外，settings 里没有 autoMemoryDirectory、append 里没有记忆段、PostToolUse 没有回执钩子、附加目录不变、
//     预热签名的段里没有 collabMemory；无头轮的 settings / 钩子同样；
//   · 协作空间里（记忆目录钉在工作目录之外）：settings 带 autoMemoryDirectory、append 在协作说明之后多一段规矩、
//     PostToolUse 末尾挂回执钩子（写入记成 claude / via hook / 来源 user）、管理员的附加目录补上记忆目录、开工建了骨架 MEMORY.md；
//     无头轮同样（来源记成 routine）。
//
// 本文件不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好（同 claude-stable-prompt.test.mjs）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-collab-memory-')));
const dirs = {
  tmp,
  data: path.join(tmp, 'data'),
  vault: path.join(tmp, 'vault'),
  users: path.join(tmp, 'users'),
  claude: path.join(tmp, 'claude'),
  home: path.join(tmp, 'home'),
};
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
});

const { makeChatHarness } = await import('./testing/chat-harness.mjs');
const { frames, closing, CONTROL, chatArgs } = await import('./testing/chat-kit.mjs');
const { setSpace, _setPluginStoreFile, _clearSpacesCache } = await import('../collab/spaces.mjs');
const M = await import('../collab/memory/index.mjs');
const J = await import('../collab/memory/journal.mjs');
const { _resetClaudeMemory } = await import('./claude/collab-memory.mjs');
const { warmRuns } = await import('./claude/warm.mjs');
const { contextFor } = await import('../runtime/identity.mjs');
const { runHeadlessTurn, _setHeadlessQueryForTest } = await import('../runtime/headless-turn.mjs');

_setPluginStoreFile(path.join(tmp, 'no-plugin-store.json'));
M._setMemoryDeps({ watch: false });
const memDir = path.join(tmp, 'shared-memory');   // 钉在 vault（工作目录）之外
const RECEIPT = 'Write|Edit|MultiEdit|NotebookEdit';

const harness = makeChatHarness({ dirs });
test.after(async () => {
  _setHeadlessQueryForTest(null);
  try { await M._tickJournal(); } catch {}
  try { M.flushLedgersNow(); } catch {}
  await M._resetMemory();
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const settingsOf = (o) => { try { return typeof o.settings === 'string' ? JSON.parse(o.settings) : (o.settings || {}); } catch { return {}; } };
const postMatchers = (o) => (o.hooks && o.hooks.PostToolUse ? o.hooks.PostToolUse.map((g) => g.matcher || '') : []);

async function oneTurn(name, { project = false, during = null } = {}) {
  const seen = {};
  await harness.run(name, async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      await io.user();
      const o = io.options;
      Object.assign(seen, { append: o.systemPrompt.append, settings: settingsOf(o), post: postMatchers(o), dirs: o.additionalDirectories || [] });
      yield f.init(io);
      if (during) seen.during = await during(io, ctx, sid);
      yield* closing(io, f, '好。');
      await io.user();
    }, CONTROL);
    const extra = project ? { shape: 'project', chatPrefs: { model: 'claude-opus-4-8', effort: 'high', ultracode: false, fast: false, shape: 'project' } } : { sessionId: sid };
    const call = h.chat(chatArgs(ctx, '你好', extra));
    await h.at(cli, 'user#2');
    const parked = warmRuns.get(ctx.key + '|' + sid);
    seen.appendKeys = parked ? Object.keys(parked.appendDigest || {}) : null;
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  return seen;
}

// 无头轮：假 query 记下 options，吐 init + result 就收
async function headless(prompt = '定时任务') {
  let opts = null;
  _setHeadlessQueryForTest(({ options }) => {
    opts = options;
    const sid = 'cccccccc-0000-4000-8000-0000000000h1';
    const msgs = [{ type: 'system', subtype: 'init', session_id: sid }, { type: 'result', subtype: 'success', session_id: sid, result: '做完了', is_error: false, usage: {} }];
    return { async *[Symbol.asyncIterator]() { for (const m of msgs) yield m; }, stopTask: async () => {}, interrupt: async () => {} };
  });
  const r = await runHeadlessTurn(contextFor({ kind: 'admin' }), { prompt, turn: { kind: 'routine' }, label: 'test' });
  return { r, opts };
}

test('不变性：协作空间外——没有 autoMemoryDirectory、没有记忆段与 collabMemory 段摘要、没有回执钩子、附加目录不带记忆目录；无头轮同样', async () => {
  _clearSpacesCache();
  const out = await oneTurn('m2-outside');
  assert.equal('autoMemoryDirectory' in out.settings, false);
  assert.ok(!out.append.includes('【共用记忆】'));
  assert.ok(!out.post.includes(RECEIPT));
  assert.equal(out.appendKeys.includes('collabMemory'), false);
  assert.ok(!out.dirs.includes(memDir));
  const { opts } = await headless();
  assert.equal('autoMemoryDirectory' in settingsOf(opts), false);
  assert.ok(!postMatchers(opts).includes(RECEIPT));
  assert.ok(!(opts.additionalDirectories || []).includes(memDir));
});

test('协作空间里（目录钉在工作目录外）：settings 带 autoMemoryDirectory、规矩段排在协作说明之后、回执钩子挂在 PostToolUse 末尾并记成 claude、附加目录补上、开工建了骨架', async () => {
  const admin = contextFor({ kind: 'admin' });
  _clearSpacesCache(); _resetClaudeMemory();
  setSpace(admin, { path: dirs.vault, on: true, memoryDir: memDir });
  const note = path.join(memDir, 'feedback_m2.md');
  const out = await oneTurn('m2-inside', {
    during: async (io, ctx, sid) => {
      await io.hook('PostToolUse', { tool_name: 'Write', tool_input: { file_path: note, content: 'x' }, tool_response: {}, session_id: sid, tool_use_id: 'tu-m2' });
      return { sid };
    },
  });
  assert.equal(out.settings.autoMemoryDirectory, path.resolve(memDir));
  const ci = out.append.indexOf('【跨 agent 协作】');
  const mi = out.append.indexOf('【共用记忆】');
  assert.ok(ci >= 0 && mi > ci, '记忆段在协作说明之后');
  assert.ok(out.append.includes(M.memoryBrief(admin, { agent: 'claude', cwd: dirs.vault })));
  assert.equal(out.post.at(-1), RECEIPT, '回执钩子排在 PostToolUse 末尾');
  assert.ok(out.appendKeys.includes('collabMemory'));
  assert.ok(out.dirs.includes(path.resolve(memDir)), '管理员补上工作目录外的记忆目录');
  const st = J._journalStates().find((s) => path.resolve(s.dir) === path.resolve(memDir));
  const c = st && st.pending.get('feedback_m2.md')?.claims[0];
  assert.ok(c, '写入回执收下了');
  assert.deepEqual({ agent: c.agent, sid: c.sid, via: c.via, origin: c.origin }, { agent: 'claude', sid: out.during.sid, via: 'hook', origin: 'user' });
  for (let i = 0; i < 50 && !existsSync(path.join(memDir, 'MEMORY.md')); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(existsSync(path.join(memDir, 'MEMORY.md')), '开工时建了骨架索引');
  // 无头轮（定时任务）：同样改道、同样挂回执，来源记成 routine
  const { opts } = await headless();
  assert.equal(settingsOf(opts).autoMemoryDirectory, path.resolve(memDir));
  assert.equal(postMatchers(opts).at(-1), RECEIPT);
  assert.ok((opts.additionalDirectories || []).includes(path.resolve(memDir)));
  const hk = opts.hooks.PostToolUse.at(-1).hooks[0];
  await hk({ tool_name: 'Edit', tool_input: { file_path: path.join(memDir, 'project_h.md') }, tool_response: {} });
  const ch = st.pending.get('project_h.md')?.claims[0];
  assert.deepEqual({ agent: ch.agent, sid: ch.sid, origin: ch.origin }, { agent: 'claude', sid: 'cccccccc-0000-4000-8000-0000000000h1', origin: 'routine' });
  // 项目对话也一样有规矩段
  const proj = await oneTurn('m2-project', { project: true });
  assert.ok(proj.append.includes('【共用记忆】'));
  assert.equal(proj.settings.autoMemoryDirectory, path.resolve(memDir));
  setSpace(admin, { path: dirs.vault, on: false });
});

// —— 第 5 期审查：无头轮不在在跑表里，记忆内核靠 noteSessionWorking 知道它还在跑 ——
test('无头轮登记「在干活」：协作空间里开工报 true（新会话等 init 拿到 id、续跑一开工就报）、收尾报 false（成功 / 出错 / 中途换 id）；空间外不报', async () => {
  const { _setNoteSessionWorkingForTest } = await import('../runtime/headless-turn.mjs');
  const calls = [];
  _setNoteSessionWorkingForTest((ctx, ref, working, opts) => calls.push([ref, working, opts]));
  const admin = contextFor({ kind: 'admin' });
  const SID = 'dddddddd-0000-4000-8000-0000000000w1';
  // 剧本：每吐一帧之前记下此刻已经报过什么
  const script = (frames, { fail = false } = {}) => _setHeadlessQueryForTest(() => ({
    async *[Symbol.asyncIterator]() {
      for (const f of frames) { calls.push(['@' + (f.type === 'result' ? 'result' : f.subtype || f.type)]); yield f; }
      if (fail) throw new Error('CLI 半途死掉');
    },
    stopTask: async () => {}, interrupt: async () => {},
  }));
  const init = (sid) => ({ type: 'system', subtype: 'init', session_id: sid });
  const result = (sid) => ({ type: 'result', subtype: 'success', session_id: sid, result: '好', is_error: false, usage: {} });
  try {
    // 空间外：一次都不报
    _clearSpacesCache();
    script([init(SID), result(SID)]);
    await runHeadlessTurn(admin, { prompt: 'x', turn: { kind: 'routine' }, label: 't' });
    assert.deepEqual(calls.filter((c) => c.length === 3), []);
    calls.length = 0;
    setSpace(admin, { path: dirs.vault, on: true, memoryDir: memDir });
    // 新会话：init 拿到 id 才报 true，result 之后、返回之前报 false
    script([init(SID), result(SID)]);
    await runHeadlessTurn(admin, { prompt: 'x', turn: { kind: 'routine' }, label: 't' });
    // 第四个参数带这一轮的工作目录（第 5 期复核：内核拿它判在不在协作空间里，无头轮不在驱动的表里、问不到 sessionCwd）
    const at = { cwd: admin.cwd };
    assert.equal(path.resolve(admin.cwd), path.resolve(dirs.vault));
    assert.deepEqual(calls, [['@init'], ['claude:' + SID, true, at], ['@result'], ['claude:' + SID, false, at]]);
    calls.length = 0;
    // 续跑：一开工就报；中途 id 变了先撤旧的再报新的；出错也报 false
    const NEW = 'eeeeeeee-0000-4000-8000-0000000000w2';
    script([init(NEW)], { fail: true });
    const r = await runHeadlessTurn(admin, { prompt: 'x', resume: SID, turn: { kind: 'routine' }, label: 't' });
    assert.equal(r.isError, true);
    assert.deepEqual(calls, [['claude:' + SID, true, at], ['@init'], ['claude:' + SID, false, at], ['claude:' + NEW, true, at], ['claude:' + NEW, false, at]]);
  } finally {
    _setNoteSessionWorkingForTest(null);
    setSpace(admin, { path: dirs.vault, on: false });
  }
});

// —— 第 5 期审查：成员的无头轮开在协作空间的子目录里（没有 homeRoot，记忆目录在这一轮工作目录外、拿不到额外根）——
test('成员无头轮在空间子目录里、拿不到额外根：按没有共用记忆（无 flag 键、无规矩段、无回执钩子、不登记在干活）', async () => {
  const { _setNoteSessionWorkingForTest } = await import('../runtime/headless-turn.mjs');
  const calls = [];
  _setNoteSessionWorkingForTest((ctx, ref, working, opts) => calls.push([ref, working, opts]));
  _clearSpacesCache(); _resetClaudeMemory();
  const base = contextFor({ kind: 'user', user: 'dora' });
  const root = base.cwd;
  const proj = path.join(root, 'proj');
  const mdir = path.join(root, 'memory');
  mkdirSync(proj, { recursive: true });
  setSpace(base, { path: root, on: true, memoryDir: mdir });
  let opts = null;
  _setHeadlessQueryForTest(({ options }) => {
    opts = options;
    const sid = 'ffffffff-0000-4000-8000-0000000000m5';
    const msgs = [{ type: 'system', subtype: 'init', session_id: sid }, { type: 'result', subtype: 'success', session_id: sid, result: '好', is_error: false, usage: {} }];
    return { async *[Symbol.asyncIterator]() { for (const m of msgs) yield m; }, stopTask: async () => {}, interrupt: async () => {} };
  });
  try {
    assert.equal(base.sandbox, true, '成员是沙箱身份');
    await runHeadlessTurn({ ...base, cwd: proj }, { prompt: 'x', turn: { kind: 'routine' }, label: 't' });
    assert.equal('autoMemoryDirectory' in settingsOf(opts), false, '没有 flag 键');
    assert.ok(!String(opts.systemPrompt?.append ?? opts.appendSystemPrompt ?? '').includes('【共用记忆】'), '没有规矩段');
    assert.ok(!postMatchers(opts).includes(RECEIPT), '没有回执钩子');
    assert.ok(!(opts.additionalDirectories || []).includes(path.resolve(mdir)));
    assert.deepEqual(calls, [], '不登记在干活');
    // 对照：同一个成员开在空间根上（记忆目录在工作目录里）→ 照常有共用记忆
    await runHeadlessTurn(base, { prompt: 'x', turn: { kind: 'routine' }, label: 't' });
    assert.equal(settingsOf(opts).autoMemoryDirectory, path.resolve(mdir));
    assert.equal(postMatchers(opts).at(-1), RECEIPT);
    assert.deepEqual(calls.map((c) => [c[1], c[2]]), [[true, { cwd: root }], [false, { cwd: root }]], '带这一轮的工作目录');
  } finally {
    _setNoteSessionWorkingForTest(null);
    setSpace(base, { path: root, on: false });
  }
});
