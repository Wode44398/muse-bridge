// 全 agent 协作第 3 期 S5d（Claude 这一家接入协作内核）：跑真的 runClaudeChat（假 SDK，见 testing/fake-claude-sdk.mjs），钉住：
//   · 协作说明（collab/instructions.mjs collabBrief）只在协作空间里进 appendText，空间外一字不加；
//   · 「先问我」：协作空间开着 askFirst 时，start_session（真会开的那种）、send_message、mcp__bridge__call 的 chat.send 都弹审批卡、
//     不给「始终允许」，批准按 tool_use_id 记账（工具里的兜底据此不再问）；宿主策略（无人值守）的轮直接拒；
//     会话工具里别的工具、空间外、askFirst 关着时照旧免审；
//   · 用户插手标记：真人经 /api/chat priority:next 插话成功，那一轮记 gen.userTouched；别的 agent 经 chat.send 代发的不算。
//
// 本文件不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好（同 claude-stable-prompt.test.mjs）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-collab-')));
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
const TA = await import('../runtime/tool-approvals.mjs');
const { registerChatRoutes } = await import('../routes/chat.mjs');
const { INTERNAL_IDENTITY } = await import('../runtime/identity.mjs');
const { warmRuns } = await import('./claude/warm.mjs');
const { joinParts } = await import('./claude/append-parts.mjs');

// 旧协作插件的存储指到一个不存在的文件：别把本机真的协作文件夹导进来
_setPluginStoreFile(path.join(tmp, 'no-plugin-store.json'));

const harness = makeChatHarness({ dirs });
test.after(() => {
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const SDK = (name) => ({ mcpServer: { name, source: 'sdk' } });
const ALWAYS = (tool) => [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: tool }] }];
const START = 'mcp__sessions__start_session';
const BRIEF = { initiation: 'user_asked', title: '跑测试', prompt: '跑一遍 `npm test`，把失败的列出来', background: 'x'.repeat(90) };

// 一轮：记下 append，按 steps 依次问 canUseTool（card: true 的不 await、停在 'card' 等驱动方作答），收尾后停在 user#2
function oneTurn(h, ctx, sid, steps, seen) {
  const f = frames(sid, { cwd: ctx.cwd });
  return h.script(async function* (io) {
    await io.user();
    seen.append = io.options.systemPrompt && io.options.systemPrompt.append;
    yield f.init(io);
    seen.results = [];
    for (const s of steps) {
      const p = io.canUseTool(s.tool, s.input, { toolUseID: s.id, ...SDK(s.server), ...(s.sugg ? { suggestions: ALWAYS(s.tool) } : {}) });
      seen.results.push(await (s.card ? io.wait('card', p) : p));
    }
    yield* closing(io, f, '好。');
    await io.user();
  }, CONTROL);
}

test('空间外：appendText 里没有协作说明，会话工具照旧免审（不弹卡）', async () => {
  const seen = {};
  await harness.run('collab-outside', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const cli = oneTurn(h, ctx, sid, [
      { tool: START, input: BRIEF, id: 'toolu_o1', server: 'sessions' },
      { tool: 'mcp__sessions__send_message', input: { to: 'parent', message: 'hi' }, id: 'toolu_o2', server: 'sessions' },
    ], seen);
    const call = h.chat(chatArgs(ctx, '你好', { sessionId: sid }));
    await h.at(cli, 'user#2');
    seen.cards = h.events('sse', (e) => e.type === 'perm_request').length;
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.ok(seen.append && !seen.append.includes('【跨 agent 协作】'), '空间外不带协作说明');
  assert.equal(seen.cards, 0);
  for (const r of seen.results) assert.equal(r.behavior, 'allow');
});

// 预热签名不变（G-核 测试缺口）：没有别家能派时 warmParts 不带 sessionTargets；协作说明为空串时 appendText 与没有这一段逐字相同、
// 段摘要里也没有 collab——协作功能没用上的会话，停放的 CLI 签名与协作之前一致，不会白白冷起
test('预热签名：sessionTargets 为空不进 warmParts；collab 段为空串时 joinParts 结果不变、段摘要里没有它', async () => {
  const seen = {};
  await harness.run('collab-warm-sig', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const cli = oneTurn(h, ctx, sid, [], seen);
    const call = h.chat(chatArgs(ctx, '你好', { sessionId: sid }));
    await h.at(cli, 'user#2');
    const parked = warmRuns.get(ctx.key + '|' + sid);
    seen.digestKeys = parked ? Object.keys(parked.digest || {}) : null;
    seen.appendKeys = parked ? Object.keys(parked.appendDigest || {}) : null;
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.ok(Array.isArray(seen.digestKeys), '这一轮收尾后 CLI 停放着');
  assert.ok(seen.digestKeys.includes('switches') && seen.digestKeys.includes('append'));
  assert.equal(seen.digestKeys.includes('sessionTargets'), false, '没有别家能派：签名里没有 sessionTargets 这一段');
  assert.equal(seen.appendKeys.includes('collab'), false, '协作说明为空：段摘要里没有 collab');
  const parts = [['base', 'A'], ['sessions', 'B'], ['debug', 'C']];
  assert.equal(joinParts([parts[0], parts[1], ['collab', ''], parts[2]]), joinParts(parts), 'collab 段为空串时拼出来逐字相同');
});

test('协作空间 + 「先问我」：说明进 appendText；开会话 / 发消息 / chat.send 弹卡、不给始终允许、批准记账；其余会话工具照旧免审', async () => {
  const seen = {};
  let ctxRef = null;
  await harness.run('collab-ask', async (h) => {
    const ctx = h.ctx();
    ctxRef = ctx;
    _clearSpacesCache();
    setSpace(ctx, { path: ctx.cwd, on: true, askFirst: true });
    const sid = h.sid();
    const cli = oneTurn(h, ctx, sid, [
      { tool: 'mcp__sessions__list_sessions', input: {}, id: 'toolu_a0', server: 'sessions' },
      { tool: START, input: { initiation: 'offer', title: '只出卡' }, id: 'toolu_a1', server: 'sessions' },   // 先问我档的 offer 只出卡，不算「真开」
      { tool: START, input: BRIEF, id: 'toolu_a2', server: 'sessions', sugg: true, card: true },
      { tool: 'mcp__sessions__send_message', input: { to: 'parent', message: 'hi' }, id: 'toolu_a3', server: 'sessions', card: true },
      { tool: 'mcp__bridge__call', input: { op: 'chat.send', args: { message: 'hi' } }, id: 'toolu_a4', server: 'bridge', card: true },
    ], seen);
    const call = h.chat(chatArgs(ctx, '你好', { sessionId: sid }));
    for (const [i, decision] of [['a2', { decision: 'once' }], ['a3', { decision: 'once' }], ['a4', { decision: 'deny', feedback: '先别发' }]]) {
      await h.at(cli, 'card');
      const req = h.events('sse', (e) => e.type === 'perm_request').pop();
      seen[i] = req;
      await h.answer(decision, { qid: req.qid });
    }
    await h.at(cli, 'user#2');
    seen.cards = h.events('sse', (e) => e.type === 'perm_request').length;
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.match(seen.append, /【跨 agent 协作】/);
  assert.match(seen.append, /「先问我」开着/);
  assert.ok(seen.append.includes('mcp__sessions__start_session'));
  assert.equal(seen.cards, 3, '只有真开会话、发消息、chat.send 三次弹卡');
  assert.equal(seen.results[0].behavior, 'allow', 'list_sessions 照旧免审');
  assert.equal(seen.results[1].behavior, 'allow', '只出卡的 offer 不拦');
  assert.equal(seen.a2.tool, START);
  assert.equal(seen.a2.canAlways, false, '「先问我」不给始终允许');
  assert.equal(seen.results[2].behavior, 'allow');
  assert.equal(seen.results[2].updatedPermissions, undefined);
  assert.equal(seen.a3.tool, 'mcp__sessions__send_message');
  assert.equal(seen.results[3].behavior, 'allow');
  assert.equal(seen.a4.tool, 'mcp__bridge__call');
  assert.equal(seen.results[4].behavior, 'deny');
  // 批准按 tool_use_id 记账：工具里的兜底认到它就不再问
  assert.equal(TA.takeToolApproval('toolu_a2', START, ctxRef.key), true);
  assert.equal(TA.takeToolApproval('toolu_a3', 'mcp__sessions__send_message', ctxRef.key), true);
  setSpace(ctxRef, { path: ctxRef.cwd, on: false });
});

test('协作空间里「先问我」关着：说明照样进，开会话不弹卡；宿主策略的轮命中「先问我」直接拒、不弹卡', async () => {
  const seen = {}, host = {};
  let ctxRef = null;
  await harness.run('collab-noask', async (h) => {
    const ctx = h.ctx();
    ctxRef = ctx;
    _clearSpacesCache();
    setSpace(ctx, { path: ctx.cwd, on: true, askFirst: false });
    const sid = h.sid('A');
    const cli = oneTurn(h, ctx, sid, [{ tool: START, input: BRIEF, id: 'toolu_n1', server: 'sessions' }], seen);
    const call = h.chat(chatArgs(ctx, '你好', { sessionId: sid }));
    await h.at(cli, 'user#2');
    seen.cards = h.events('sse', (e) => e.type === 'perm_request').length;
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
    // 开着「先问我」、但这一轮是宿主策略（管理台代聊）：没人能批，直接拒
    setSpace(ctx, { path: ctx.cwd, on: true, askFirst: true });
    const sid2 = h.sid('B');
    const cli2 = oneTurn(h, ctx, sid2, [
      { tool: START, input: BRIEF, id: 'toolu_h1', server: 'sessions' },
      { tool: 'mcp__sessions__list_sessions', input: {}, id: 'toolu_h2', server: 'sessions' },
    ], host);
    const call2 = h.chat(chatArgs(ctx, '代聊', { sessionId: sid2, permissionPolicy: 'host' }));
    await h.at(cli2, 'user#2');
    host.cards = h.events('sse', (e) => e.type === 'perm_request').length;
    await h.releaseWarm(ctx.key, sid2);
    await h.done(call2);
  });
  assert.match(seen.append, /「先问我」关着/);
  assert.equal(seen.cards, 0);
  assert.equal(seen.results[0].behavior, 'allow');
  assert.equal(host.cards, 0);
  assert.equal(host.results[0].behavior, 'deny');
  assert.match(host.results[0].message, /requires user approval/);
  assert.equal(host.results[1].behavior, 'allow');
  setSpace(ctxRef, { path: ctxRef.cwd, on: false });
});

test('用户插手标记：真人经 /api/chat priority:next 插话成功记 gen.userTouched；别的 agent 经 chat.send 代发的不记', async () => {
  const routes = {};
  registerChatRoutes({ on: (method, p, fn) => { routes[method + ' ' + p] = fn; } }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  const post = (body, { internal = false } = {}) => new Promise((resolve) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method: 'POST', url: '/api/chat', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140' } });
    if (internal) req[INTERNAL_IDENTITY] = { kind: 'admin' };
    const out = { code: 0, body: '' };
    routes['POST /api/chat'](req, { writeHead(c) { out.code = c; return this; }, setHeader() {}, write() {}, end(b) { out.body = String(b || ''); resolve(out); } });
  });
  const seen = {};
  await harness.run('collab-user-touched', async (h) => {
    const ctx = h.ctx();
    for (const [label, internal, extra] of [['A', true, { viaAgent: 'agy' }], ['B', false, {}], ['C', true, { viaSession: true }], ['D', false, { viaSession: true }]]) {
      const sid = h.sid(label);
      const f = frames(sid, { cwd: ctx.cwd });
      const cli = h.script(async function* (io) {
        await io.user();
        yield f.init(io);
        await io.pause('mid');
        const s = await io.user();
        yield { type: 'command_lifecycle', command_uuid: s.uuid, state: 'started' };
        yield* f.say('好的。');
        yield { type: 'command_lifecycle', command_uuid: s.uuid, state: 'completed' };
        await io.hook('Stop', { effort: { level: 'high' }, background_tasks: [] });
        yield f.result({ result: '好的。', user_message_uuids: [s.uuid] });
        await io.user();
      }, CONTROL);
      const call = h.chat(chatArgs(ctx, '开始', { sessionId: sid }));
      await h.at(cli, 'mid');
      const r = await post({ message: '再加一条', sessionId: sid, priority: 'next', ...extra }, { internal });
      seen[label] = { code: r.code, steered: JSON.parse(r.body || '{}').steered, touched: h.gen(ctx.key, sid).userTouched === true };
      h.resume(cli, 'mid');
      await h.at(cli, 'user#3');
      await h.releaseWarm(ctx.key, sid);
      await h.done(call);
    }
  });
  assert.deepEqual(seen.A, { code: 200, steered: true, touched: false }, '别的 agent 代发的插话不算用户插手');
  assert.deepEqual(seen.B, { code: 200, steered: true, touched: true });
  assert.deepEqual(seen.C, { code: 200, steered: true, touched: false }, 'bridge 里的会话经 chat.send 插的话（包括给自己）不算用户插手');
  assert.deepEqual(seen.D, { code: 200, steered: true, touched: true }, '网络请求自带 viaSession 不认（伪造不了）');
});
