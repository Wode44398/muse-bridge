// 全 agent 协作第 4 期 G4（Claude 这边的工作组接入）：跑真的 runClaudeChat（假 SDK），钉住——
//   · 不变性：协作空间外（就算有别家能派、驱动没填 hint），appendText 里没有工作组段、start_session 的 agent 参数说明不带默认特长、
//     预热签名里 sessionTargets 的特长仍是驱动的（空）、PreToolUse 钩子表里没有严格钩子、项目对话的协调者白名单里没有 mcp__bridge__call；
//   · 协作空间里：工作组段进 appendText、特长取 hintOf（参数说明与签名同一份）、挂上严格钩子（组开了严格就拦 Write、放 Read）、
//     项目对话的白名单补 mcp__bridge__call、开着「先问我」时项目说明不再说「用户已经同意由你直接开」。
//
// 本文件不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好（同 claude-stable-prompt.test.mjs）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-collab-groups-')));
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
const { registerCollabDriver } = await import('../collab/drivers.mjs');
const { DEFAULT_HINTS } = await import('../collab/strengths.mjs');
const { warmRuns } = await import('./claude/warm.mjs');
const F = await import('../runtime/session-family.mjs');
const C = await import('../collab/calls.mjs');
const G = await import('../collab/groups.mjs');

_setPluginStoreFile(path.join(tmp, 'no-plugin-store.json'));
// 一家别的 agent（驱动没填 hint）：spawnTargets 里有它，start_session 就多一个 agent 参数
registerCollabDriver({
  agent: 'agy', label: 'Antigravity', live: () => [], projects: () => [], available: () => true,
  caps: { steer: true, stop: true }, state: () => 'idle', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
});

const harness = makeChatHarness({ dirs });
test.after(() => {
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const h16 = (v) => createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 16);
const agentDesc = (o) => {
  const t = o.mcpServers && o.mcpServers.sessions && o.mcpServers.sessions.instance._registeredTools.start_session;
  const sh = t && (t.inputSchema.def?.shape || t.inputSchema.shape);
  return sh && sh.agent ? sh.agent.description : '';
};
const preCount = (o) => (o.hooks && o.hooks.PreToolUse ? o.hooks.PreToolUse.length : 0);
const coordTools = (o) => String((o.env && o.env.CLAUDE_CODE_COORDINATOR_EXTRA_TOOLS) || '').split(',').filter(Boolean);

// 一轮：记下启动参数里要比的几样，可选地在开跑后做点事（during），收尾后停放，取停放条目的签名摘要
async function oneTurn(name, { project = false, during = null } = {}) {
  const seen = {};
  await harness.run(name, async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      await io.user();
      const o = io.options;
      Object.assign(seen, { append: o.systemPrompt.append, agentDesc: agentDesc(o), pre: preCount(o), coord: coordTools(o) });
      yield f.init(io);
      if (during) seen.during = await during(io, ctx, sid);
      yield* closing(io, f, '好。');
      await io.user();
    }, CONTROL);
    const extra = project ? { shape: 'project', chatPrefs: { model: 'claude-opus-4-8', effort: 'high', ultracode: false, fast: false, shape: 'project' } } : { sessionId: sid };
    const call = h.chat(chatArgs(ctx, '你好', extra));
    await h.at(cli, 'user#2');
    const parked = warmRuns.get(ctx.key + '|' + sid);
    seen.digest = parked ? parked.digest : null;
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  return seen;
}

test('不变性：协作空间外（有别家能派、驱动没填 hint）—— 没有工作组段、参数说明与签名里的特长仍是驱动的（空）、不挂严格钩子', async () => {
  _clearSpacesCache();
  const out = await oneTurn('g4-outside');
  assert.ok(!out.append.includes('【跨 agent 协作】') && !out.append.includes('工作组'));
  assert.match(out.agentDesc, /"agy" = Antigravity\. /, '参数说明里 agy 后面不带特长');
  assert.ok(!out.agentDesc.includes(DEFAULT_HINTS.agy));
  assert.equal(out.digest.sessionTargets, h16([['agy', 'Antigravity', '']]), '签名里的特长仍是驱动的 hint（空）——和改动前同一个摘要');
  // 同一套条件下进空间：多一个 PreToolUse 钩子（严格钩子）、特长换成 hintOf
  const admin = (await import('../runtime/identity.mjs')).contextFor({ kind: 'admin' });   // 同 h.ctx() 的管理员（工作目录 = vault）
  setSpace(admin, { path: dirs.vault, on: true });
  const inside = await oneTurn('g4-inside');
  assert.equal(inside.pre, out.pre + 1, '协作空间里多挂严格钩子，空间外不挂');
  assert.match(inside.append, /- 工作组：这个文件夹里按目标分组/);
  assert.match(inside.append, /经 mcp__bridge__call 调。/);
  assert.ok(inside.append.includes(`Antigravity（agent:"agy"：${DEFAULT_HINTS.agy}）`));
  assert.ok(inside.agentDesc.includes(`"agy" = Antigravity (${DEFAULT_HINTS.agy.slice(0, 80)})`));
  assert.equal(inside.digest.sessionTargets, h16([['agy', 'Antigravity', DEFAULT_HINTS.agy]]));
  setSpace(admin, { path: dirs.vault, on: false });
});

test('协作空间里：组开了严格，钩子拦 Write、放 Read（拒绝文案带组号）；关了就放行', async () => {
  const admin = (await import('../runtime/identity.mjs')).contextFor({ kind: 'admin' });
  _clearSpacesCache();
  setSpace(admin, { path: dirs.vault, on: true });
  const kid = 'cccccccc-0000-4000-8000-0000000000f1';
  const out = await oneTurn('g4-strict', {
    during: async (io, ctx, sid) => {
      // 这个会话派过一次活 → 成组（规划者是它）；用户把组拨成严格
      const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid }, to: { agent: 'claude', sid: kid }, brief: { title: 't', text: 't' }, ws: ctx.cwd, state: 'running' });
      F.addLink(ctx, kid, { parent: sid, title: '组员', kind: 'fresh', call: c.id });
      G.invalidateGroups(ctx);
      const id = G.groupOfSession(ctx, 'claude', sid).id;
      G.updateGroup(ctx, id, { strict: true });
      const decide = async (tool_name) => (await io.hook('PreToolUse', { tool_name, tool_input: {}, session_id: sid, tool_use_id: 'tu-' + tool_name }))
        .map((r) => r && r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision).filter(Boolean);
      const write = await io.hook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: 'a', content: 'b' }, session_id: sid, tool_use_id: 'tu-w' });
      const r = { id, write, read: await decide('Read'), task: await decide('Task') };
      G.updateGroup(ctx, id, { strict: false });
      r.after = await decide('Write');
      return r;
    },
  });
  const deny = out.during.write.find((x) => x && x.hookSpecificOutput && x.hookSpecificOutput.permissionDecision === 'deny');
  assert.ok(deny, '严格时 Write 被拒');
  assert.match(deny.hookSpecificOutput.permissionDecisionReason, new RegExp(`严格模式：你是工作组 ${out.during.id} 的规划者`));
  assert.deepEqual(out.during.read, []);
  assert.deepEqual(out.during.task, ['deny'], '子 agent 一并拒');
  assert.deepEqual(out.during.after, [], '关掉严格就放行');
  setSpace(admin, { path: dirs.vault, on: false });
});

test('项目对话：空间外白名单没有 mcp__bridge__call、项目说明照旧；协作空间里补上它，开着「先问我」时「直接开」那一句改口', async () => {
  const admin = (await import('../runtime/identity.mjs')).contextFor({ kind: 'admin' });
  _clearSpacesCache();
  const outside = await oneTurn('g4-project-outside', { project: true });
  assert.ok(outside.coord.length > 0, '协调者模式开着');
  assert.ok(!outside.coord.includes('mcp__bridge__call'));
  assert.match(outside.append, /项目里用户已经同意由你直接开/);
  setSpace(admin, { path: dirs.vault, on: true, askFirst: true });
  const inside = await oneTurn('g4-project-inside', { project: true });
  assert.deepEqual(inside.coord, [...outside.coord, 'mcp__bridge__call']);
  assert.match(inside.append, /开讨论串由用户在卡上确认（这个文件夹开着「先问我」）/);
  assert.doesNotMatch(inside.append, /项目里用户已经同意由你直接开/);
  assert.equal(inside.pre, outside.pre + 1, '协作空间里的项目对话也挂严格钩子（只管 bridge 操作）');
  setSpace(admin, { path: dirs.vault, on: false });
});
