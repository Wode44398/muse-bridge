// Claude 接上共用记忆（collab-memory.mjs，协作第 5 期 M2）：claudeMemoryPlan 的开关条件与各项产出、用户关了自动记忆的判定与改口、
// 开工建目录、写入回执钩子交给 noteWrites 的内容。用真的协作空间登记 + 记忆内核，在临时数据目录里跑；监听关掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'claude-collab-memory-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;

const S = await import('../../collab/spaces.mjs');
const M = await import('../../collab/memory/index.mjs');
const J = await import('../../collab/memory/journal.mjs');
const CM = await import('./collab-memory.mjs');

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
M._setMemoryDeps({ watch: false });
test.after(async () => {
  try { await M._tickJournal(); } catch {}
  try { M.flushLedgersNow(); } catch {}
  await M._resetMemory();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});

const space = path.join(tmp, 'work', 'space');
const outside = path.join(tmp, 'work', 'outside');
const memDir = path.join(tmp, 'shared-memory');   // 钉在空间目录之外
const cfg = path.join(tmp, 'cfg');
for (const d of [space, outside, cfg]) mkdirSync(d, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: space, configDir: cfg, agents: ['claude'], sandbox: false };
const member = { kind: 'user', key: 'u:dora', user: 'dora', dataDir: path.join(tmp, 'data'), cwd: space, configDir: cfg, agents: ['claude'], sandbox: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('空间外、记忆目录没钉住、净室、快照：OFF（没有 settings、规矩段、附加目录）', () => {
  CM._resetClaudeMemory();
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: outside }), CM.OFF);
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: space }), CM.OFF, '还没有协作空间');
  S.setSpace(ctx, { path: space, on: true, memoryDir: memDir });
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: outside }), CM.OFF);
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: space, snap: { token: 't' } }), CM.OFF);
  assert.equal(CM.claudeMemoryPlan({ ...ctx, snap: { token: 't' } }, { cwd: space }), CM.OFF);
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: space, clean: { tools: [] } }), CM.OFF);
  assert.deepEqual(CM.OFF.settings, {});
  assert.equal(CM.OFF.brief, '');
});

test('协作空间里、目录钉住：flag 层 autoMemoryDirectory、规矩段（= memoryBrief）、目录在工作目录外时管理员补附加目录（沙箱不补）', () => {
  CM._resetClaudeMemory();
  const p = CM.claudeMemoryPlan(ctx, { cwd: space, env: {} });
  assert.equal(p.on, true);
  assert.deepEqual(p.settings, { autoMemoryDirectory: path.resolve(memDir) });
  assert.equal(p.brief, M.memoryBrief(ctx, { agent: 'claude', cwd: space }));
  assert.match(p.brief, /^【共用记忆】这个协作空间的长期记忆在 /);
  assert.deepEqual(p.addDirs, [path.resolve(memDir)]);
  assert.equal(p.autoOff, false);
  // 成员（沙箱）：记忆目录在这一轮工作目录外、又拿不到额外根（没有 homeRoot）→ 围栏进不去，按没有共用记忆（第 5 期审查）
  assert.equal(CM.claudeMemoryPlan(member, { cwd: space, env: {} }), CM.OFF, '沙箱拿不到额外根：OFF');
  // 记忆目录就在工作目录里：照常（不需要额外根，也不补附加目录）
  const innerDir = path.join(space, 'mem-inner');
  S.setSpace(ctx, { path: space, on: true, memoryDir: innerDir });
  const m = CM.claudeMemoryPlan(member, { cwd: space, env: {} });
  assert.equal(m.on, true);
  assert.deepEqual(m.settings, { autoMemoryDirectory: path.resolve(innerDir) });
  assert.deepEqual(m.addDirs, [], '管理员那一支的附加目录不给成员');
  assert.deepEqual(m.fenceRoots, [], '目录在工作目录里：不需要额外根');
  S.setSpace(ctx, { path: space, on: true, memoryDir: memDir });
  // 子目录也归这个空间
  const sub = path.join(space, 'sub');
  mkdirSync(sub, { recursive: true });
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: sub, env: {} }).on, true);
});

test('组员（member:true，12-09）：规矩段换成组员版指针，settings 与附加目录不变（MEMORY.md 照旧只由 CLI 的自动记忆加载）', () => {
  CM._resetClaudeMemory();
  const top = CM.claudeMemoryPlan(ctx, { cwd: space, env: {} });
  const m = CM.claudeMemoryPlan(ctx, { cwd: space, env: {}, member: true });
  assert.equal(m.on, true);
  assert.deepEqual(m.settings, top.settings);
  assert.deepEqual(m.addDirs, top.addDirs);
  assert.equal(m.brief, M.memoryBrief(ctx, { agent: 'claude', cwd: space, member: true }));
  assert.match(m.brief, /你是组员/);
  assert.match(m.brief, /已自动在你的上下文里/);
  assert.ok(m.brief.length < top.brief.length * 0.6);
  assert.equal(CM.claudeMemoryPlan(ctx, { cwd: space, env: {} }).brief, top.brief, '不给 member 与原来逐字相同');
});

test('目录在工作目录之内：不补附加目录', () => {
  CM._resetClaudeMemory();
  const inner = path.join(space, 'memory');
  S.setSpace(ctx, { path: space, on: true, memoryDir: inner });
  assert.deepEqual(CM.claudeMemoryPlan(ctx, { cwd: space, env: {} }).addDirs, []);
  S.setSpace(ctx, { path: space, on: true, memoryDir: memDir });
});

test('用户关了自动记忆（D4，不强开）：环境变量或 settings 里 autoMemoryEnabled:false → 规矩第一条换成「开工先读 MEMORY.md」；flag 键照给', () => {
  CM._resetClaudeMemory();
  const on = CM.claudeMemoryPlan(ctx, { cwd: space, env: {} });
  const env = CM.claudeMemoryPlan(ctx, { cwd: space, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } });
  assert.equal(env.autoOff, true);
  assert.equal(env.brief, M.memoryBrief(ctx, { agent: 'claude', cwd: space, autoLoaded: false }));
  assert.equal(on.brief, M.memoryBrief(ctx, { agent: 'claude', cwd: space }), '开着时原样');
  assert.match(on.brief, /已自动在你的上下文里/);
  assert.doesNotMatch(env.brief, /已自动在你的上下文里/, '不再自相矛盾');
  assert.match(env.brief, /- 开工先读 MEMORY\.md（总索引）/);
  assert.doesNotMatch(env.brief, /快照/, 'Claude 不附快照');
  assert.deepEqual(env.settings, on.settings);
  // 项目里的 settings.local.json
  mkdirSync(path.join(space, '.claude'), { recursive: true });
  writeFileSync(path.join(space, '.claude', 'settings.local.json'), JSON.stringify({ autoMemoryEnabled: false }));
  CM._resetClaudeMemory();
  assert.equal(CM.autoMemoryOff(ctx, space, {}), true);
  // 本地写了 true 压过用户设置里的 false
  writeFileSync(path.join(space, '.claude', 'settings.local.json'), JSON.stringify({ autoMemoryEnabled: true }));
  writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ autoMemoryEnabled: false }));
  CM._resetClaudeMemory();
  assert.equal(CM.autoMemoryOff(ctx, space, {}), false);
  rmSync(path.join(space, '.claude'), { recursive: true, force: true });
  CM._resetClaudeMemory();
  assert.equal(CM.autoMemoryOff(ctx, space, {}), true, '用户设置里关了');
  // 沙箱身份 CLI 不读这些设置文件：只看环境变量
  assert.equal(CM.autoMemoryOff(member, space, {}), false);
  assert.equal(CM.autoMemoryOff(member, space, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: 'true' }), true);
  rmSync(path.join(cfg, 'settings.json'), { force: true });
  CM._resetClaudeMemory();
});

test('开工建目录：旁路建目录与骨架 MEMORY.md（不阻塞调用方），同一目录 10 分钟内不重复核', async () => {
  CM._resetClaudeMemory();
  const p = CM.claudeMemoryPlan(ctx, { cwd: space, env: {} });
  assert.equal(existsSync(memDir), false);
  CM.startClaudeMemory(ctx, p.info);
  assert.equal(existsSync(memDir), false, '当场不建，旁路建');
  await sleep(20);
  assert.equal(readFileSync(path.join(memDir, 'MEMORY.md'), 'utf8'), M.INDEX_SKELETON);
  rmSync(path.join(memDir, 'MEMORY.md'));
  CM.startClaudeMemory(ctx, p.info);
  await sleep(20);
  assert.equal(existsSync(path.join(memDir, 'MEMORY.md')), false, '10 分钟内不重复核');
  CM._resetClaudeMemory();
  CM.startClaudeMemory(ctx, p.info);
  await sleep(20);
  assert.equal(existsSync(path.join(memDir, 'MEMORY.md')), true);
});

test('写入回执钩子：没报错的 Write / Edit / NotebookEdit 交给 noteWrites（agent claude、via hook、会话 id、子 agent、来源）；报错的不收；绝不抛、不改结果', async () => {
  const sid = 'aaaaaaaa-0000-4000-8000-0000000000m2';
  let origin = 'user';
  const [grp] = CM.memoryReceiptHooks({ ctx, cwd: space, sessionId: () => sid, origin: () => origin });
  assert.equal(grp.matcher, 'Write|Edit|MultiEdit|NotebookEdit');
  const hook = grp.hooks[0];
  const note = path.join(memDir, 'feedback_x.md');
  assert.deepEqual(await hook({ tool_name: 'Write', tool_input: { file_path: note, content: 'x' }, tool_response: {} }), {});
  origin = 'session';
  await hook({ tool_name: 'Edit', tool_input: { file_path: path.join(memDir, 'project_y.md') }, tool_response: {}, session_id: 'bbbbbbbb-0000-4000-8000-000000000001', agent_id: 'agent-7' });
  await hook({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(memDir, 'z.md') }, tool_response: {} });
  await hook({ tool_name: 'Write', tool_input: { file_path: path.join(memDir, 'bad.md') }, tool_response: { is_error: true } });
  await hook({ tool_name: 'Read', tool_input: { file_path: path.join(memDir, 'r.md') } });
  assert.deepEqual(await hook(null), {});
  assert.deepEqual(await CM.memoryReceiptHooks({ ctx: null })[0].hooks[0]({ tool_name: 'Write', tool_input: { file_path: note } }), {});
  const st = J._journalStates().find((s) => path.resolve(s.dir) === path.resolve(memDir));
  assert.ok(st, '记忆目录进了变更日志');
  const claim = (rel) => st.pending.get(rel)?.claims[0];
  assert.deepEqual(claim('feedback_x.md') && { agent: claim('feedback_x.md').agent, sid: claim('feedback_x.md').sid, via: claim('feedback_x.md').via, origin: claim('feedback_x.md').origin }, { agent: 'claude', sid, via: 'hook', origin: 'user' });
  const y = claim('project_y.md');
  assert.equal(y.sid, 'bbbbbbbb-0000-4000-8000-000000000001', '钩子入参带了会话 id 就用它');
  assert.equal(y.sub, 'agent-7');
  assert.equal(y.origin, 'session');
  assert.ok(claim('z.md'), 'NotebookEdit 用 notebook_path');
  assert.equal(st.pending.has('bad.md'), false, '报错的不收');
  assert.equal(st.pending.has('r.md'), false);
});

// —— 成员在协作空间的子目录里干活：记忆目录当这一轮工具围栏的额外根（协作第 5 期 M2 补：fix/collab-m2-member）——
test('成员：记忆目录在工作目录外、在他自己的边界里 → 围栏多认它（读写放行），别处照拒；单根规则、系统数据与 .git 保护照旧；空间外与管理员不变', async () => {
  const { makeSandboxPreToolUse, sandboxFence } = await import('./sandbox.mjs');
  CM._resetClaudeMemory();
  const root = path.join(tmp, 'users', 'dora');
  const proj = path.join(root, 'proj');
  const mdir = path.join(root, 'memory');
  const away = path.join(tmp, 'users', 'dora-away');
  for (const d of [proj, mdir, away, path.join(root, '.bridge')]) mkdirSync(d, { recursive: true });
  const base = { kind: 'user', key: 'u:dora', user: 'dora', sandbox: true, shell: true, dataDir: path.join(root, '.bridge'), configDir: path.join(root, '.bridge', 'claude'), agents: ['claude'] };
  S.setSpace({ ...base, cwd: root }, { path: root, on: true, memoryDir: mdir });
  const sess = { ...base, cwd: proj, homeRoot: root };   // 这一轮在空间的子目录里（chat 路由覆写 cwd、homeRoot 留身份根）
  const p = CM.claudeMemoryPlan(sess, { cwd: proj, env: {} });
  assert.equal(p.on, true);
  assert.deepEqual(p.fenceRoots, [path.resolve(mdir)]);
  assert.deepEqual(p.addDirs, [], '管理员那一支的 addDirs 不给成员');
  const opts = { extraRoots: p.fenceRoots };
  const hook = makeSandboxPreToolUse(sess, opts);
  const plain = makeSandboxPreToolUse(sess);
  const dec = async (h, name, input) => { const r = await h({ tool_name: name, tool_input: input }); return r.hookSpecificOutput ? r.hookSpecificOutput.permissionDecision : 'pass'; };
  const note = path.join(mdir, 'feedback_x.md');
  assert.equal(await dec(plain, 'Write', { file_path: note, content: 'x' }), 'deny', '改之前：子目录里的成员写不进记忆目录');
  assert.equal(await dec(hook, 'Write', { file_path: note, content: 'x' }), 'pass');
  assert.equal(await dec(hook, 'Edit', { file_path: note, old_string: 'a', new_string: 'b' }), 'pass');
  assert.equal(await dec(hook, 'Read', { file_path: path.join(mdir, 'MEMORY.md') }), 'pass');
  assert.equal(await dec(hook, 'Glob', { pattern: '*.md', path: mdir }), 'pass');
  assert.equal(await dec(hook, 'Write', { file_path: path.join(proj, 'a.txt'), content: 'x' }), 'pass', '工作目录照旧');
  assert.equal(await dec(hook, 'Write', { file_path: path.join(away, 'x.md'), content: 'x' }), 'deny', '记忆目录之外且工作目录之外仍拒');
  assert.equal(await dec(hook, 'Read', { file_path: path.join(root, 'other.md') }), 'deny', '身份根里别的地方也不因此放开');
  // 命令行：只引用记忆目录的放行；一条命令同时引用工作目录与记忆目录仍按单根判（不放宽）
  assert.equal(await dec(hook, 'Bash', { command: `cat "${note}"` }), 'pass');
  assert.equal(await dec(hook, 'Bash', { command: `cp "${path.join(proj, 'a.txt')}" "${note}"` }), 'deny');
  // 系统数据写保护、没有命令行时的 .git 保护不看根，照样生效
  assert.equal(await dec(hook, 'Write', { file_path: path.join(root, '.bridge', 'routines.json'), content: '{}' }), 'deny');
  const noShell = { ...sess, shell: false };
  assert.equal(await dec(makeSandboxPreToolUse(noShell, opts), 'Write', { file_path: path.join(mdir, '.git', 'config'), content: 'x' }), 'deny');
  // canUseTool 复检用的同一个围栏
  assert.equal(sandboxFence(sess, 'Write', { file_path: note }, opts), null);
  assert.ok(sandboxFence(sess, 'Write', { file_path: note }));
  // 没有 homeRoot（典型：成员的无头轮开在空间子目录里）或者记忆目录不在身份根里：拿不到额外根 → 这一轮按没有共用记忆
  // （第 5 期审查：不加 flag 键、不出规矩段、不挂回执钩子——不然只会让 Claude 去撞围栏）
  assert.equal(CM.claudeMemoryPlan({ ...sess, homeRoot: undefined }, { cwd: proj, env: {} }), CM.OFF);
  assert.equal(CM.claudeMemoryPlan({ ...sess, homeRoot: away }, { cwd: proj, env: {} }), CM.OFF);
  // 这一轮就开在身份根（= 空间根）上：记忆目录在工作目录里，照常
  assert.equal(CM.claudeMemoryPlan({ ...base, cwd: root }, { cwd: root, env: {} }).on, true);
  // 不在协作空间里的成员会话：OFF、额外根为空，围栏与改动前逐字相同
  S.setSpace({ ...base, cwd: root }, { path: root, on: false });
  _clear();
  const off = CM.claudeMemoryPlan(sess, { cwd: proj, env: {} });
  assert.equal(off, CM.OFF);
  assert.deepEqual(off.fenceRoots, []);
  for (const [n, i] of [['Write', { file_path: note }], ['Read', { file_path: path.join(proj, 'a.txt') }], ['Bash', { command: 'ls ..' }]]) {
    assert.deepEqual(await makeSandboxPreToolUse(sess, {})({ tool_name: n, tool_input: i }), await plain({ tool_name: n, tool_input: i }), n);
  }
  // 管理员：额外根恒空
  assert.deepEqual(CM.claudeMemoryPlan(ctx, { cwd: space, env: {} }).fenceRoots, []);
});
function _clear() { try { S._clearSpacesCache(); } catch {} CM._resetClaudeMemory(); }
