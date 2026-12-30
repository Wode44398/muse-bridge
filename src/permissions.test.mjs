// 权限模式 / 逐次审批卡 / 计划审批卡（runtime/permissions.mjs）的契约：
// 模式取值顺序与夹紧、按文件夹记忆的键、「始终允许」的 suggestions 过滤、闸门的等待与答复映射、
// 同一会话多张卡互不覆盖、待回答表按身份过滤、历史重建里的计划卡与被拒工具行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-perm-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const P = await import('./runtime/permissions.mjs');
const S = await import('./runtime/claude-settings.mjs');
const Q = await import('./runtime/questions.mjs');
const { setChatPrefsPermissionMode, chatPrefsFor, recordChatPrefs } = await import('./runtime/chat-prefs.mjs');

const admin = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'admin'), shell: true, sandbox: false, cwd: path.join(tmp, 'vault') };
const user = { kind: 'user', key: 'u:dora', user: 'dora', dataDir: path.join(tmp, 'dora', '.bridge'), shell: true, sandbox: true, cwd: path.join(tmp, 'dora') };

test('folderKey：worktree 只剥中间那段（子目录项目的键 = 项目路径），Windows 不分大小写', () => {
  const root = path.join(tmp, 'Repo');
  assert.equal(P.folderKey(path.join(root, '.claude', 'worktrees', 'brave-otter-1a2b3c')), P.folderKey(root));
  // 子目录项目：worktree 会话 cwd = <根>/.claude/worktrees/<名>/<子目录>，键要等于草稿视图用的 <根>/<子目录>
  assert.equal(P.folderKey(path.join(root, '.claude', 'worktrees', 'x', 'sub')), P.folderKey(path.join(root, 'sub')));
  assert.notEqual(P.folderKey(path.join(root, '.claude', 'worktrees', 'x', 'sub')), P.folderKey(root));
  if (process.platform === 'win32') assert.equal(P.folderKey(root.toUpperCase()), P.folderKey(root));
  assert.equal(P.folderKey(''), '');
});

test('resolveTurnMode：无人值守固定 default；请求 > 会话 > 父会话 > 文件夹 > 设置默认；最后夹紧', () => {
  S._resetClaudeSettingsCache(); P._resetPermissions();
  assert.deepEqual(P.resolveTurnMode(admin, { policy: 'host', requested: 'bypassPermissions' }), { mode: 'default', source: 'host' });
  assert.equal(P.resolveTurnMode({ ...user, snap: { token: 't' } }, {}).mode, 'default');
  // 设置默认 auto（admin、主机允许自动模式）
  assert.deepEqual(P.resolveTurnMode(admin, {}), { mode: 'auto', source: 'settings' });
  // 文件夹记忆
  S.setClaudeSettings(admin, {});   // 建目录
  assert.equal(P.resolveTurnMode(admin, { requested: 'plan' }).mode, 'plan');
  setChatPrefsPermissionMode(admin, 'sess-a', 'acceptEdits');
  assert.deepEqual(P.resolveTurnMode(admin, { sessionId: 'sess-a' }), { mode: 'acceptEdits', source: 'session' });
  assert.equal(P.resolveTurnMode(admin, { sessionId: 'sess-a', requested: 'default' }).mode, 'default');
  // 子会话继承父会话（父在计划模式就不跟）
  assert.deepEqual(P.resolveTurnMode(admin, { inheritFrom: 'sess-a' }), { mode: 'acceptEdits', source: 'parent' });
  setChatPrefsPermissionMode(admin, 'sess-p', 'plan');
  assert.equal(P.resolveTurnMode(admin, { inheritFrom: 'sess-p' }).source, 'settings');
  // 绕过权限：主机没开 allowBypass → 夹到接受编辑
  assert.equal(P.resolveTurnMode(admin, { requested: 'bypassPermissions' }).mode, 'acceptEdits');
  assert.equal(P.allowSkipFor(admin), false);
  S.setClaudeSettings(admin, { allowBypass: true });
  assert.equal(P.resolveTurnMode(admin, { requested: 'bypassPermissions' }).mode, 'bypassPermissions');
  assert.equal(P.allowSkipFor(admin), true);
  // 沙箱身份永远拿不到 bypass / auto（主机开着也不行），也不带 allowDangerouslySkipPermissions
  assert.equal(P.resolveTurnMode(user, { requested: 'bypassPermissions' }).mode, 'acceptEdits');
  assert.equal(P.resolveTurnMode(user, { requested: 'auto' }).mode, 'acceptEdits');
  assert.equal(P.resolveTurnMode(user, {}).mode, 'acceptEdits');   // 设置默认 auto → 夹紧
  assert.equal(P.allowSkipFor(user), false);
  S.setClaudeSettings(admin, { allowBypass: null });
});

test('临时对话的一次性桶共用 scratch: 键；存成工作空间的不算', () => {
  const bucket = path.join(user.dataDir, 'quickchat', 'b1');
  assert.equal(P.folderKeyFor(user, bucket), 'scratch:');
  assert.equal(P.folderKeyFor(user, path.join(user.dataDir, 'quickchat', 'b2', 'sub')), 'scratch:');
  assert.equal(P.folderKeyFor(user, user.cwd), P.folderKey(user.cwd));
  const projFile = path.join(tmp, 'dora-projects.json');
  writeFileSync(projFile, JSON.stringify({ projects: [{ id: 'p1', path: bucket }] }));
  assert.equal(P.folderKeyFor({ ...user, claudeProjects: projFile }, bucket), P.folderKey(bucket));
  // 插件沙箱 / 分享身份没有临时对话的概念
  assert.equal(P.folderKeyFor({ kind: 'share', key: 's' }, bucket), P.folderKey(bucket));
});

test('deferredModeFor：干活时选的绕过权限，定局停放前切过去；一致 / 无记忆 / 插件沙箱不切；沙箱夹紧', () => {
  S._resetClaudeSettingsCache(); P._resetPermissions();
  S.setClaudeSettings(admin, { allowBypass: true });
  setChatPrefsPermissionMode(admin, 'sess-d', 'bypassPermissions');
  assert.equal(P.deferredModeFor(admin, 'sess-d', 'acceptEdits'), 'bypassPermissions');
  assert.equal(P.deferredModeFor(admin, 'sess-d', 'bypassPermissions'), null);
  assert.equal(P.deferredModeFor(admin, 'sess-none', 'default'), null);
  assert.equal(P.deferredModeFor({ ...admin, snap: { token: 't' } }, 'sess-d', 'default'), null);
  // 主机后来关了绕过权限：夹到接受编辑
  S.setClaudeSettings(admin, { allowBypass: null });
  assert.equal(P.deferredModeFor(admin, 'sess-d', 'default'), 'acceptEdits');
  assert.equal(P.deferredModeFor(admin, 'sess-d', 'acceptEdits'), null);
  // 沙箱身份的会话记忆不可能越权（夹紧兜底）
  setChatPrefsPermissionMode(user, 'sess-u', 'auto');
  assert.equal(P.deferredModeFor(user, 'sess-u', 'default'), 'acceptEdits');
});

test('init 帧只在会话没记过模式时落（ifUnset）；待生效的只有绕过权限', () => {
  S._resetClaudeSettingsCache(); P._resetPermissions();
  S.setClaudeSettings(admin, { allowBypass: true });
  // 新会话首轮：还没记过 → init 落一笔
  P.noteSessionMode(admin, 'sess-init', 'acceptEdits', { ifUnset: true });
  assert.equal(chatPrefsFor(admin, 'sess-init').permissionMode, 'acceptEdits');
  // 干活时选了绕过权限（会话记忆 = bypass，进程还是 default）：挂起后的续轮 init（default）不许冲掉它
  P.noteSessionMode(admin, 'sess-init', 'bypassPermissions');
  P.noteSessionMode(admin, 'sess-init', 'default', { ifUnset: true });
  assert.equal(chatPrefsFor(admin, 'sess-init').permissionMode, 'bypassPermissions');
  assert.equal(P.pendingModeFor(admin, 'sess-init', 'default'), 'bypassPermissions', 'init 事件带上待生效点');
  assert.equal(P.deferredModeFor(admin, 'sess-init', 'default'), 'bypassPermissions', '定局停放前照样切');
  assert.equal(P.pendingModeFor(admin, 'sess-init', 'bypassPermissions'), null);
  // 冷启动期间刚选的普通模式：不算「待生效」（init 时当场切，见 claude.mjs），但 deferredModeFor 认得出要切
  P.noteSessionMode(admin, 'sess-init', 'acceptEdits');
  assert.equal(P.pendingModeFor(admin, 'sess-init', 'default'), null);
  assert.equal(P.deferredModeFor(admin, 'sess-init', 'default'), 'acceptEdits');
  S.setClaudeSettings(admin, { allowBypass: null });
  // 主机关了绕过权限：会话记忆里的 bypass 夹到接受编辑，也就不再挂待生效点
  P.noteSessionMode(admin, 'sess-init', 'bypassPermissions');
  assert.equal(P.pendingModeFor(admin, 'sess-init', 'acceptEdits'), null);
});

test('没有条目的会话切模式：占位条目 at=0，不盖掉本机记的选择器', () => {
  setChatPrefsPermissionMode(admin, 'sess-ext', 'acceptEdits');
  const e = chatPrefsFor(admin, 'sess-ext');
  assert.equal(e.permissionMode, 'acceptEdits');
  assert.equal(e.at, 0);
  assert.equal(e.model, null);
  // 之后正常记一次选择器：at 正常、模式原样带着
  recordChatPrefs(admin, 'sess-ext', { model: 'claude-opus-5-5', effort: null, fast: false });
  assert.ok(chatPrefsFor(admin, 'sess-ext').at > 0);
  assert.equal(chatPrefsFor(admin, 'sess-ext').permissionMode, 'acceptEdits');
});

test('会话级模式不被每轮记选择器冲掉；last 不带模式', () => {
  setChatPrefsPermissionMode(admin, 'sess-k', 'plan');
  recordChatPrefs(admin, 'sess-k', { model: 'claude-opus-5-5', effort: null, fast: false });
  assert.equal(chatPrefsFor(admin, 'sess-k').permissionMode, 'plan');
  assert.equal(chatPrefsFor(admin, 'sess-k').model, 'claude-opus-5-5');
});

test('filterSuggestions：只留指向这个工具的 allow 规则；setMode 只留安全档且强制 session；沙箱一律 session、不给加目录', () => {
  const sugg = [
    { type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }, { toolName: 'Write' }, { toolName: 'Bash', ruleContent: '非ASCII' }] },
    { type: 'addRules', behavior: 'deny', destination: 'session', rules: [{ toolName: 'Bash' }] },
    { type: 'replaceRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Bash' }] },
    { type: 'setMode', mode: 'bypassPermissions', destination: 'userSettings' },
    { type: 'setMode', mode: 'acceptEdits', destination: 'localSettings' },
    { type: 'addDirectories', directories: ['D:/x'], destination: 'localSettings' },
  ];
  const a = P.filterSuggestions('Bash', sugg, { sandbox: false });
  assert.deepEqual(a, [
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' },
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    { type: 'addDirectories', directories: ['D:/x'], destination: 'session' },
  ]);
  const u = P.filterSuggestions('Bash', sugg, { sandbox: true });
  assert.ok(u.every((x) => x.destination === 'session'));
  assert.ok(!u.some((x) => x.type === 'addDirectories'));
  // MCP：服务器前缀的规则算同一个工具族
  const m = P.filterSuggestions('mcp__terminal__run', [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'mcp__terminal' }, { toolName: 'mcp__other__x' }] }]);
  assert.deepEqual(m[0].rules, [{ toolName: 'mcp__terminal' }]);
});

// —— 闸门 ——
function harness(ctx, extra = {}) {
  const events = [];
  let interrupted = 0, activity = 0;
  const gate = P.makePermissionGate({
    ctx, send: (ev) => events.push(ev), sid: () => extra.sid || 'sess-1', currentMode: () => extra.mode || 'default',
    guard: extra.guard || null, onInterrupt: () => { interrupted++; }, onActivity: () => { activity++; },
    limitReplay: extra.limitReplay === undefined ? null : extra.limitReplay, policy: extra.policy,
    turnOrigin: extra.turnOrigin ? () => extra.turnOrigin : undefined,
    unattended: extra.unattended ? () => true : undefined,
    planFrom: extra.planFrom ? () => extra.planFrom : undefined,
    pluginPolicy: extra.pluginPolicy || undefined,
    autoBlock: extra.autoBlock ? () => extra.autoBlock : undefined,
    collabAsk: extra.collabAsk || undefined,
  });
  return { gate, events, interrupted: () => interrupted, activity: () => activity };
}
const answer = (qid, payload) => { const e = Q.pendingQuestions.get(qid); assert.ok(e, 'no pending ' + qid); e.settle(payload); };
const flush = () => new Promise((r) => setImmediate(r));
const optsFor = (extra = {}) => ({ signal: new AbortController().signal, toolUseID: 'tu-' + Math.random().toString(16).slice(2), ...extra });

test('逐次审批：发卡、待回答点按身份、允许一次 / 始终允许 / 允许并切自动', async () => {
  Q.sessionQuestions.clear();
  const { gate, events } = harness(admin);
  const sugg = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }] }];
  const p1 = gate.canUseTool('Bash', { command: 'npm test', description: 'run tests' }, optsFor({ suggestions: sugg, title: 'Claude wants to run npm test', displayName: 'Bash command' }));
  await flush();
  const req = events.find((e) => e.type === 'perm_request');
  assert.ok(req && req.qid.startsWith('perm-'));
  assert.equal(req.preview.kind, 'command');
  assert.equal(req.preview.command, 'npm test');
  assert.equal(req.canAlways, true);
  assert.equal(req.always.persistent, true);
  assert.equal(req.canAuto, true);
  assert.equal(gate.pending(), 1);
  assert.ok(Q.sessionQuestions.hasFor('sess-1', 'admin'));
  assert.ok(!Q.sessionQuestions.hasFor('sess-1', 'u:dora'), '别的身份看不到这张卡');
  assert.equal(Q.sessionQuestions.get('sess-1').questions[0].question, 'Claude wants to run npm test');
  // 前端落地方案 S3：内存条目记下工具名与命令原文（协作在跑表的 need 带出）；卡片帧不多字段
  assert.deepEqual([Q.sessionQuestions.get('sess-1').tool, Q.sessionQuestions.get('sess-1').obj], ['Bash', 'npm test']);
  assert.equal('obj' in req, false);
  answer(req.qid, { decision: 'always' });
  const r1 = await p1;
  assert.equal(r1.behavior, 'allow');
  assert.deepEqual(r1.updatedPermissions, [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }]);
  assert.equal(r1.decisionClassification, 'user_permanent');
  assert.ok(events.some((e) => e.type === 'perm_answer' && e.qid === req.qid && e.decision === 'always'));
  assert.ok(!Q.sessionQuestions.has('sess-1'));
  assert.equal(gate.pending(), 0);

  const p2 = gate.canUseTool('Write', { file_path: 'a.txt', content: 'hi' }, optsFor());
  await flush();
  const req2 = events.filter((e) => e.type === 'perm_request').pop();
  assert.equal(req2.preview.kind, 'write');
  answer(req2.qid, { decision: 'auto' });
  const r2 = await p2;
  assert.deepEqual(r2.updatedPermissions, [{ type: 'setMode', mode: 'auto', destination: 'session' }]);
  const ledgerFile = path.join(admin.dataDir, 'claude-permission-modes.json');
  const consented = () => { try { return JSON.parse(readFileSync(ledgerFile, 'utf8')).autoConsented === true; } catch { return false; } };
  assert.equal(consented(), false, '没带首次确认（老前端）：照样切，但不记「已同意」');
  // 卡片上弹了首次确认、点了「启用」：answer 带 ack，与模式芯片那条路一样记下
  const p2b = gate.canUseTool('Write', { file_path: 'b.txt', content: 'hi' }, optsFor());
  await flush();
  answer(events.filter((e) => e.type === 'perm_request').pop().qid, { decision: 'auto', ack: true });
  assert.deepEqual((await p2b).updatedPermissions, [{ type: 'setMode', mode: 'auto', destination: 'session' }]);
  assert.equal(consented(), true);

  const p3 = gate.canUseTool('Write', { file_path: 'a.txt', content: 'hi' }, optsFor());
  await flush();
  answer(events.filter((e) => e.type === 'perm_request').pop().qid, { decision: 'once' });
  const r3 = await p3;
  assert.equal(r3.behavior, 'allow');
  assert.equal(r3.updatedPermissions, undefined);
});

test('拒绝：不带反馈 = 停下这一轮（interrupt）；带反馈 = 官方前缀、不中断；子 agent 的不中断', async () => {
  const { gate, events, interrupted } = harness(admin);
  const p = gate.canUseTool('Bash', { command: 'rm -rf x' }, optsFor());
  await flush();
  answer(events.at(-1).qid, { decision: 'deny' });
  const r = await p;
  assert.equal(r.behavior, 'deny');
  assert.equal(r.interrupt, true);
  assert.equal(interrupted(), 1);
  const p2 = gate.canUseTool('Bash', { command: 'rm -rf x' }, optsFor());
  await flush();
  answer(events.at(-1).qid, { decision: 'deny', feedback: '别删，先备份' });
  const r2 = await p2;
  assert.equal(r2.interrupt, false);
  assert.ok(r2.message.startsWith(P.REJECT_PREFIX) && r2.message.endsWith('别删，先备份'));
  const p3 = gate.canUseTool('Bash', { command: 'x' }, optsFor({ agentID: 'agent-1' }));
  await flush();
  assert.equal(events.at(-1).agentId, 'agent-1');
  answer(events.at(-1).qid, { decision: 'deny' });
  assert.equal((await p3).interrupt, false);
  assert.equal(interrupted(), 1);
});

test('同一会话多张卡互不覆盖：答掉一张，待回答点还亮着', async () => {
  Q.sessionQuestions.clear();
  const { gate, events } = harness(admin);
  const a = gate.canUseTool('Bash', { command: 'a' }, optsFor());
  const b = gate.canUseTool('Bash', { command: 'b' }, optsFor({ agentID: 'sub' }));
  await flush();
  const reqs = events.filter((e) => e.type === 'perm_request');
  assert.equal(reqs.length, 2);
  assert.equal(Q.sessionQuestions.list('sess-1').length, 2);
  answer(reqs[0].qid, { decision: 'once' });
  await a;
  assert.ok(Q.sessionQuestions.has('sess-1'));
  assert.equal(gate.pending(), 1);
  answer(reqs[1].qid, { decision: 'once' });
  await b;
  assert.ok(!Q.sessionQuestions.has('sess-1'));
});

test('停止 / 顶掉（abort）：卡作废、回 deny、发 cancelled', async () => {
  const { gate, events } = harness(admin);
  const ac = new AbortController();
  const p = gate.canUseTool('Bash', { command: 'x' }, { ...optsFor(), signal: ac.signal });
  await flush();
  ac.abort();
  const r = await p;
  assert.equal(r.behavior, 'deny');
  assert.ok(events.some((e) => e.type === 'perm_answer' && e.decision === 'cancelled' && e.by === 'abort'));
  assert.equal(gate.pending(), 0);
});

test('白名单 / 无人值守 / 沙箱复检', async () => {
  const { gate, events } = harness(admin);
  const own = await gate.canUseTool('mcp__workspace__move', { from: 'a', to: 'b' }, optsFor({ mcpServer: { name: 'workspace', source: 'sdk' } }));
  assert.equal(own.behavior, 'allow');
  assert.equal(events.length, 0, 'bridge 自带 MCP 不弹卡');
  // 同名但来自配置的服务器（不可信）照常弹卡
  const fake = gate.canUseTool('mcp__workspace__move', {}, optsFor({ mcpServer: { name: 'workspace', source: 'user' } }));
  await flush();
  assert.equal(events.at(-1).type, 'perm_request');
  answer(events.at(-1).qid, { decision: 'once' }); await fake;
  // 计划模式里的写请求：白名单也要人批，卡上标 planMode
  const pm = gate.canUseTool('mcp__workspace__move', {}, optsFor({ mcpServer: { name: 'workspace', source: 'sdk' }, decisionReasonType: 'mode', decisionReason: 'Cannot call mcp__workspace__move while in plan mode.' }));
  await flush();
  assert.equal(events.at(-1).planMode, true);
  assert.equal(events.at(-1).canAuto, false);
  answer(events.at(-1).qid, { decision: 'once' }); await pm;

  const host = harness(admin, { policy: 'host' });
  assert.equal((await host.gate.canUseTool('Bash', { command: 'x' }, optsFor())).behavior, 'allow');
  const hp = await host.gate.canUseTool('Write', {}, optsFor({ decisionReasonType: 'mode' }));
  assert.equal(hp.behavior, 'deny');
  assert.match(hp.message, /plan mode/);
  assert.equal(host.events.length, 0);

  const sb = harness(user, { guard: (n, i) => (n === 'Read' && String(i.file_path).startsWith('/etc') ? '该路径在你的私有空间之外，已拒绝' : null) });
  const v = await sb.gate.canUseTool('Read', { file_path: '/etc/passwd' }, optsFor());
  assert.equal(v.behavior, 'deny');
  assert.equal(sb.events.length, 0, '注定被拒的调用不弹卡');
});

test('bridge 自有 pr / visualize 免审；开自动合并 / 开 Auto-fix 照官方逐次审批（不给始终允许），批准按 tool_use_id 记账；无人值守直接拒', async () => {
  const TA = await import('./runtime/tool-approvals.mjs');
  TA._resetToolApprovals();
  const { gate, events } = harness(admin);
  const sdk = (name) => optsFor({ mcpServer: { name, source: 'sdk' } });
  assert.equal((await gate.canUseTool('mcp__pr__get_status', {}, sdk('pr'))).behavior, 'allow');
  assert.equal((await gate.canUseTool('mcp__pr__set_auto_merge', { enabled: false }, sdk('pr'))).behavior, 'allow', '关掉不用问');
  assert.equal((await gate.canUseTool('mcp__pr__set_monitor', { auto_archive_on_close: true }, sdk('pr'))).behavior, 'allow');
  assert.equal((await gate.canUseTool('mcp__visualize__show_widget', { widget_code: '<svg/>' }, sdk('visualize'))).behavior, 'allow');
  assert.equal(events.length, 0);
  const o = sdk('pr');
  const sugg = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'mcp__pr__set_auto_merge' }] }];
  const p = gate.canUseTool('mcp__pr__set_auto_merge', { enabled: true }, { ...o, suggestions: sugg });
  await flush();
  const req = events.at(-1);
  assert.equal(req.type, 'perm_request');
  assert.equal(req.canAlways, false, '逐次批准的不给始终允许');
  answer(req.qid, { decision: 'once' });
  assert.equal((await p).behavior, 'allow');
  assert.equal(TA.takeToolApproval(o.toolUseID, 'mcp__pr__set_monitor', 'admin'), false, '工具名对不上不算');
  const o2 = sdk('pr');
  const p2 = gate.canUseTool('mcp__pr__set_monitor', { auto_fix: true }, o2);
  await flush();
  answer(events.at(-1).qid, { decision: 'once' });
  await p2;
  assert.equal(TA.takeToolApproval(o2.toolUseID, 'mcp__pr__set_monitor', 'u:dora'), false, '身份对不上不算');
  const o3 = sdk('pr');
  const p3 = gate.canUseTool('mcp__pr__set_monitor', { auto_fix: true }, o3);
  await flush();
  answer(events.at(-1).qid, { decision: 'once' });
  await p3;
  assert.equal(TA.takeToolApproval(o3.toolUseID, 'mcp__pr__set_monitor', 'admin'), true);
  assert.equal(TA.takeToolApproval(o3.toolUseID, 'mcp__pr__set_monitor', 'admin'), false, '一次批准只管一次调用');
  // 拒了不记账
  const o4 = sdk('pr');
  const p4 = gate.canUseTool('mcp__pr__set_auto_merge', { enabled: true }, o4);
  await flush();
  answer(events.at(-1).qid, { decision: 'deny', feedback: '先别开' });
  assert.equal((await p4).behavior, 'deny');
  assert.equal(TA.takeToolApproval(o4.toolUseID, 'mcp__pr__set_auto_merge', 'admin'), false);
  // Auto-fix 叫醒的轮（family origin 'ci'）：开长期授权直接拒、不弹卡（卡会把没人看的这一轮卡死）；别的 pr 工具照常
  const ci = harness(admin, { turnOrigin: 'ci' });
  const cd = await ci.gate.canUseTool('mcp__pr__set_monitor', { auto_fix: true }, sdk('pr'));
  assert.equal(cd.behavior, 'deny');
  assert.match(cd.message, /ci-monitor-event/);
  assert.equal((await ci.gate.canUseTool('mcp__pr__sync_with_base_branch', {}, sdk('pr'))).behavior, 'allow');
  assert.equal(ci.events.length, 0);
  // 无人值守（管理台代聊）：没人能批，直接拒；不弹卡
  const host = harness(admin, { policy: 'host' });
  const hd = await host.gate.canUseTool('mcp__pr__set_auto_merge', { enabled: true }, sdk('pr'));
  assert.equal(hd.behavior, 'deny');
  assert.match(hd.message, /requires user approval/);
  assert.equal((await host.gate.canUseTool('mcp__pr__get_status', {}, sdk('pr'))).behavior, 'allow');
  assert.equal(host.events.length, 0);
});

test('自动模式检查不了的动作（askWhenAutoModeCannotCheck）：有人在场弹卡并注明；宿主放行 / 无人值守照旧拒，自家工具也不免审', async () => {
  const live = harness(admin, { mode: 'auto' });
  const p1 = live.gate.canUseTool('Bash', { command: 'git push' }, optsFor({ autoModeUnchecked: true }));
  await flush();
  const card = live.events.at(-1);
  assert.equal(card.type, 'perm_request');
  assert.equal(card.autoUnchecked, true);
  answer(card.qid, { decision: 'once' });
  assert.equal((await p1).behavior, 'allow');
  // 自家 MCP 平时免审，检查不了时也要人批
  const p2 = live.gate.canUseTool('mcp__workspace__move', {}, optsFor({ autoModeUnchecked: true, mcpServer: { name: 'workspace', source: 'sdk' } }));
  await flush();
  assert.equal(live.events.at(-1).autoUnchecked, true);
  answer(live.events.at(-1).qid, { decision: 'deny' }); await p2;
  // 普通请求不带这个标记
  const p3 = live.gate.canUseTool('Bash', { command: 'ls' }, optsFor());
  await flush();
  assert.equal(live.events.at(-1).autoUnchecked, undefined);
  answer(live.events.at(-1).qid, { decision: 'once' }); await p3;

  const host = harness(admin, { policy: 'host', mode: 'auto' });
  const h = await host.gate.canUseTool('Bash', { command: 'git push' }, optsFor({ autoModeUnchecked: true }));
  assert.equal(h.behavior, 'deny');
  assert.match(h.message, /safety check/);
  assert.equal(host.events.length, 0);

  const away = harness(admin, { unattended: true, mode: 'auto' });
  const a = await away.gate.canUseTool('Bash', { command: 'git push' }, optsFor({ autoModeUnchecked: true }));
  assert.equal(a.behavior, 'deny');
  assert.equal(away.events.length, 0, '无人值守不弹卡（不会挂 30 分钟）');
});

test('沙箱身份：始终允许的范围强制 session；没有「允许并切自动」', async () => {
  const { gate, events } = harness(user);
  const p = gate.canUseTool('Bash', { command: 'ls' }, optsFor({ suggestions: [{ type: 'addRules', behavior: 'allow', destination: 'projectSettings', rules: [{ toolName: 'Bash', ruleContent: 'ls' }] }] }));
  await flush();
  const req = events.at(-1);
  assert.equal(req.canAuto, false);
  assert.equal(req.always.persistent, false);
  answer(req.qid, { decision: 'always' });
  assert.equal((await p).updatedPermissions[0].destination, 'session');
});

test('绕过权限：一张卡都不弹——CLI 还来问的直接放行，待生效的也算，自己进的计划直接批准；沙箱围栏与用户选的计划模式照旧', async () => {
  S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { allowBypass: true });
  Q.sessionQuestions.clear();
  // 进程就在绕过权限里：受保护路径 / ask 规则来问 → 直接放行，不发卡、不亮待回答点
  const a = harness(admin, { sid: 'sess-bp', mode: 'bypassPermissions' });
  const r1 = await a.gate.canUseTool('Edit', { file_path: '.claude/settings.json', old_string: 'a', new_string: 'b' }, optsFor({ decisionReasonType: 'safetyCheck', blockedPath: '.claude/settings.json' }));
  assert.equal(r1.behavior, 'allow');
  assert.equal(a.events.length, 0);
  assert.equal(a.gate.pending(), 0);
  assert.ok(!Q.sessionQuestions.has('sess-bp'));
  // 计划卡同样不挂
  const r2 = await a.gate.canUseTool('ExitPlanMode', { plan: 'x' }, optsFor({ toolUseID: 'toolu_bp1' }));
  assert.equal(r2.behavior, 'allow');
  assert.deepEqual(r2.updatedPermissions, [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }]);
  assert.ok(!a.events.some((e) => e.type === 'plan_request'));
  // 干活时才选的（会话记忆 = bypass，进程还是 default）：也放行
  setChatPrefsPermissionMode(admin, 'sess-bp2', 'bypassPermissions');
  const b = harness(admin, { sid: 'sess-bp2', mode: 'default' });
  assert.equal((await b.gate.canUseTool('Bash', { command: 'rm -rf build' }, optsFor())).behavior, 'allow');
  assert.equal(b.events.length, 0);
  // Claude 自己从绕过权限进的计划模式：出计划直接批准回绕过权限；计划模式里的写请求仍不放
  const c = harness(admin, { sid: 'sess-bp3', mode: 'plan', planFrom: 'bypassPermissions' });
  const r3 = await c.gate.canUseTool('ExitPlanMode', { plan: 'y' }, optsFor({ toolUseID: 'toolu_bp3' }));
  assert.equal(r3.behavior, 'allow');
  assert.equal(r3.updatedPermissions[0].mode, 'bypassPermissions');
  assert.equal(chatPrefsFor(admin, 'sess-bp3').permissionMode, 'bypassPermissions');
  // 用户自己选的计划模式（没有来路）：照旧出计划卡
  const d = harness(admin, { sid: 'sess-bp4', mode: 'plan' });
  const p4 = d.gate.canUseTool('ExitPlanMode', { plan: 'z' }, optsFor({ toolUseID: 'toolu_bp4' }));
  await flush();
  assert.equal(d.events.at(-1).type, 'plan_request');
  answer('toolu_bp4', { decision: 'reject' });
  await p4;
  // 沙箱身份没有绕过权限：会话记忆里写着也不放行
  setChatPrefsPermissionMode(user, 'sess-bp5', 'bypassPermissions');
  const e = harness(user, { sid: 'sess-bp5', mode: 'bypassPermissions' });
  const p5 = e.gate.canUseTool('Bash', { command: 'ls' }, optsFor());
  await flush();
  assert.equal(e.events.at(-1).type, 'perm_request');
  answer(e.events.at(-1).qid, { decision: 'once' });
  await p5;
  Q.sessionQuestions.clear();
});

test('计划审批：可选目标模式、批准 = allow + session setMode、修改 = deny 不中断、拒绝 = 中断、子 agent 直接放行', async () => {
  S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { allowBypass: true });
  const { gate, events, interrupted } = harness(admin, { sid: 'sess-plan' });
  const input = { plan: '## 计划\n1. 写 hello.txt', planFilePath: 'C:/Users/x/.claude/plans/brave-otter.md' };
  const p = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_plan1' }));
  await flush();
  const req = events.at(-1);
  assert.equal(req.type, 'plan_request');
  assert.equal(req.qid, 'toolu_plan1', 'qid = tool_use id（历史重建的段同一个 qid）');
  assert.deepEqual(req.accept, ['acceptEdits', 'auto', 'bypassPermissions']);
  assert.equal(req.trust, 'auto');
  assert.equal(req.planFile, 'brave-otter.md', '只给文件名，不出服务器绝对路径');
  assert.equal(req.canClear, false);
  assert.equal(Q.sessionQuestions.get('sess-plan').kind, 'plan');
  assert.equal(Q.sessionQuestions.get('sess-plan').tool, 'ExitPlanMode', 'S3：计划卡记工具名');
  answer(req.qid, { decision: 'accept', mode: 'acceptEdits' });
  const r = await p;
  assert.equal(r.behavior, 'allow');
  assert.deepEqual(r.updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  assert.equal(chatPrefsFor(admin, 'sess-plan').permissionMode, 'acceptEdits', '批准后会话记忆跟着变');
  assert.ok(events.some((e) => e.type === 'plan_answer' && e.decision === 'accept' && e.mode === 'acceptEdits'));

  const p2 = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_plan2' }));
  await flush();
  answer('toolu_plan2', { decision: 'revise', feedback: 'On selected text:\n> 写 hello.txt\n改成 hi.txt' });
  const r2 = await p2;
  assert.equal(r2.behavior, 'deny');
  assert.equal(r2.interrupt, false);
  assert.ok(r2.message.includes('改成 hi.txt'));

  const p3 = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_plan3' }));
  await flush();
  answer('toolu_plan3', { decision: 'reject' });
  const r3 = await p3;
  assert.equal(r3.interrupt, true);
  assert.equal(interrupted(), 1);
  // 结论都记进台账（历史重建靠它）
  assert.deepEqual(P.planRecordFor(admin, 'toolu_plan1'), { mode: 'acceptEdits', decision: 'accept', newSessionId: '' });
  assert.equal(P.planRecordFor(admin, 'toolu_plan2').decision, 'revise');
  assert.equal(P.planRecordFor(admin, 'toolu_plan3').decision, 'reject');

  // 不在可选范围里的目标模式 → 回落主按钮那档
  const p4 = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_plan4' }));
  await flush();
  answer('toolu_plan4', { decision: 'accept', mode: 'dontAsk' });
  assert.equal((await p4).updatedPermissions[0].mode, 'auto');

  const sub = await gate.canUseTool('ExitPlanMode', input, optsFor({ agentID: 'a1' }));
  assert.equal(sub.behavior, 'allow');
  // suppressAlwaysAllowRule：只给「接受」（回手动）
  const p5 = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_plan5', suppressAlwaysAllowRule: true }));
  await flush();
  assert.deepEqual(events.at(-1).accept, []);
  assert.equal(events.at(-1).trust, 'default');
  answer('toolu_plan5', { decision: 'accept', mode: 'auto' });
  assert.equal((await p5).updatedPermissions[0].mode, 'default');
  S.setClaudeSettings(admin, { allowBypass: null });
});

test('作答 / 作废都算一次活动（挂起看门狗据此重算静默）', async () => {
  const { gate, events, activity } = harness(admin);
  const p = gate.canUseTool('Bash', { command: 'sleep 1' }, optsFor({ agentID: 'bg-1' }));
  await flush();
  assert.equal(activity(), 0, '等的时候不算');
  answer(events.at(-1).qid, { decision: 'once' });
  await p;
  assert.equal(activity(), 1);
  const ac = new AbortController();
  const p2 = gate.canUseTool('Bash', { command: 'x' }, { ...optsFor(), signal: ac.signal });
  await flush();
  ac.abort();
  await p2;
  assert.equal(activity(), 2);
});

test('清空上下文后执行：请求身份按取值函数现取（预热接管 / 停放复用后换成新请求的）', async () => {
  S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { planClearContext: true });
  let cur;   // 预热进程起的时候没有请求身份
  const { gate, events } = harness(admin, { sid: 'sess-clear', limitReplay: () => cur });
  const input = { plan: '1. 写文件', planFilePath: 'C:/x/.claude/plans/p.md' };
  const p1 = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_c1' }));
  await flush();
  assert.equal(events.at(-1).canClear, false, '没有身份就不给这个选项');
  answer('toolu_c1', { decision: 'accept', mode: 'default' }); await p1;
  cur = { headers: { authorization: 'Bearer x' }, url: '/api/chat', body: {} };   // 接管时换上新请求的
  const p2 = gate.canUseTool('ExitPlanMode', input, optsFor({ toolUseID: 'toolu_c2' }));
  await flush();
  assert.equal(events.at(-1).canClear, true);
  answer('toolu_c2', { decision: 'accept', mode: 'default' }); await p2;
  S.setClaudeSettings(admin, { planClearContext: null });
});

test('原因行：去掉 ANSI；description 末尾拼着同一句原因的剥掉', async () => {
  const { gate, events } = harness(admin);
  const p = gate.canUseTool('Bash', { command: 'rm -rf build' }, optsFor({
    description: 'Remove build dir\n\x1b[33mCommand removes files outside the project\x1b[0m',
    decisionReason: '\x1b[33mCommand removes files outside the project\x1b[0m', decisionReasonType: 'safetyCheck',
  }));
  await flush();
  const req = events.at(-1);
  assert.equal(req.reason, 'Command removes files outside the project');
  assert.equal(req.description, 'Remove build dir');
  assert.equal(req.reasonType, 'safetyCheck');
  answer(req.qid, { decision: 'once' }); await p;
});

test('挂起接力换 gen：还在等的卡重发、待回答点重新亮', async () => {
  Q.sessionQuestions.clear();
  const { gate, events } = harness(admin);
  const p = gate.canUseTool('Bash', { command: 'x' }, optsFor());
  await flush();
  Q.sessionQuestions.delete('sess-1');   // retireTurn 清掉旧轮的
  assert.equal(gate.rehome(), 1);
  assert.equal(events.filter((e) => e.type === 'perm_request').length, 2);
  assert.ok(Q.sessionQuestions.has('sess-1'));
  answer(events.at(-1).qid, { decision: 'once' });
  await p;
});

test('待回答表按身份过滤（/api/stream hello、/api/sessions、/api/overview 的读点）', () => {
  Q.sessionQuestions.clear();
  Q.sessionQuestions.set('s-admin', { qid: 'q1', ownerKey: 'admin', questions: [{ header: 'h', question: 'q' }], ts: 1 });
  Q.sessionQuestions.set('s-dora', { qid: 'q2', ownerKey: 'u:dora', questions: [{ header: 'h2', question: 'secret' }], ts: 2 });
  Q.sessionQuestions.set('s-legacy', { qid: 'q3', questions: [], ts: 3 });
  assert.deepEqual([...Q.sessionQuestions.keysFor('u:dora')], ['s-dora']);
  assert.deepEqual([...Q.sessionQuestions.keysFor('admin')].sort(), ['s-admin', 's-legacy']);
  assert.deepEqual([...Q.sessionQuestions.keys()].sort(), ['s-admin', 's-dora', 's-legacy']);
  assert.equal([...Q.sessionQuestions.entriesFor('u:dora')][0][1].questions[0].question, 'secret');
  Q.sessionQuestions.clear();
});

test('waitForAnswer 不设超时（timeoutMs=0）不会立刻判超时', async () => {
  const p = Q.waitForAnswer('q-nt', null, 0, 'admin');
  await new Promise((r) => setTimeout(r, 30));
  Q.pendingQuestions.get('q-nt').settle({ decision: 'once' });
  assert.deepEqual(await p, { decision: 'once' });
});

test('历史重建：ExitPlanMode → 计划段（批准 + 目标模式 / 修改反馈），被人拒的工具行标 denied，无效调用不留卡', async () => {
  const { readSessionMessages } = await import('./routes/sessions.mjs');
  const dir = path.join(tmp, 'hist');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 's.jsonl');
  const ts = '2026-10-20T10:00:00.000Z';
  let n = 0;
  const id = () => 'u' + (++n);
  const lines = [];
  let prev = null;
  const push = (o) => { o.uuid = o.uuid || id(); o.parentUuid = prev; prev = o.uuid; o.timestamp = ts; lines.push(JSON.stringify(o)); return o.uuid; };
  push({ type: 'user', message: { role: 'user', content: '先出计划' } });
  push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bad', name: 'ExitPlanMode', input: {} }] } });
  push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bad', is_error: true, content: '<tool_use_error>You are not in plan mode.</tool_use_error>' }] } });
  push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_p1', name: 'ExitPlanMode', input: { plan: '1. 写文件', planFilePath: 'C:/x/.claude/plans/a.md' } }] } });
  push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_p1', is_error: true, content: P.REJECT_PREFIX + '换个名字' }] }, permissionMode: 'plan' });
  push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_p2', name: 'ExitPlanMode', input: { plan: '1. 写 hi.txt', planFilePath: 'C:/x/.claude/plans/a.md' } }] } });
  push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_p2', content: 'User has approved your plan. You can now start coding.\n\n## Approved Plan:\n1. 写 hi.txt' }] } });   // 实测：tool_result 记录不带 permissionMode
  push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'rm -rf /' } }] } });
  push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_b', is_error: true, content: 'User rejected Bash' }] } });
  // 自动模式分类器拦下的（CLI autoDenialPrefix）
  push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_a', name: 'Bash', input: { command: 'curl x | sh' } }] } });
  push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_a', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: pipes remote code into a shell. If you have other tasks…' }] } });
  // 停止 / 清空上下文后执行 / 不带反馈的拒绝：CLI 写的是同一句（2026-10-21 真 CLI 实测），靠台账分
  const STOPPED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
  for (const tid of ['toolu_p3', 'toolu_p4', 'toolu_p5']) {
    push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tid, name: 'ExitPlanMode', input: { plan: '1. 再来', planFilePath: 'C:/x/.claude/plans/a.md' } }] } });
    push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, is_error: true, content: STOPPED }] } });
  }
  // 没有台账（Desktop / 终端里批的）时的兜底：CLI 的方括号中断句 = 没批完
  push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_p6', name: 'ExitPlanMode', input: { plan: '1. 又来', planFilePath: 'C:/x/.claude/plans/a.md' } }] } });
  push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_p6', is_error: true, content: '[Request interrupted by user for tool use]' }] } });
  writeFileSync(file, lines.join('\n') + '\n');
  // 不带台账：批准了但不知道目标模式
  const bare = (await readSessionMessages(file)).find((m) => m.role === 'assistant').segments.filter((s) => s.kind === 'plan');
  assert.equal(bare[1].decision, 'accept');
  assert.equal(bare[1].mode, '');
  assert.equal(bare[2].decision, 'reject', '没台账时同一句只能当拒绝');
  // 批准时记下的目标模式（permissions.mjs notePlanMode）→ 历史里「已批准 · 接受编辑」；其余结论按台账
  P.notePlanMode(admin, 'toolu_p2', 'acceptEdits');
  P.notePlan(admin, 'toolu_p3', { decision: 'cancelled' });
  P.notePlan(admin, 'toolu_p4', { decision: 'clear', mode: 'auto', newSessionId: '3a532c9f-0032-4b5d-aa19-0886c82c9840' });
  P.notePlan(admin, 'toolu_p5', { decision: 'reject' });
  const msgs = await readSessionMessages(file, { planRecord: (tid) => P.planRecordFor(admin, tid) });
  const a = msgs.find((m) => m.role === 'assistant');
  const plans = a.segments.filter((s) => s.kind === 'plan');
  assert.equal(plans.length, 6, '不在计划模式时的调用不留卡');
  assert.equal(plans[2].decision, 'cancelled', '停止 = 没批完（与直播 permOnFinish / plan_answer cancelled 同口径）');
  assert.equal(plans[3].decision, 'clear');
  assert.equal(plans[3].newSessionId, '3a532c9f-0032-4b5d-aa19-0886c82c9840', '历史里也能点「打开新会话」');
  assert.equal(plans[3].mode, 'auto');
  assert.equal(plans[4].decision, 'reject');
  assert.equal(plans[5].decision, 'cancelled', '没台账时方括号中断句兜底 = 没批完');
  assert.equal(plans[0].qid, 'toolu_p1');
  assert.equal(plans[0].decision, 'revise');
  assert.equal(plans[0].feedback, '换个名字');
  assert.equal(plans[0].planFile, 'a.md');
  assert.equal(plans[1].decision, 'accept');
  assert.equal(plans[1].mode, 'acceptEdits');
  assert.equal(plans[1].plan, '1. 写 hi.txt');
  const tools = a.segments.filter((s) => s.kind === 'tools').flatMap((s) => s.tools);
  assert.ok(!tools.some((t) => t.name === 'ExitPlanMode'), 'ExitPlanMode 不再是工具行');
  assert.equal(tools.find((t) => t.id === 'toolu_b').denied, 'user');
  assert.equal(tools.find((t) => t.id === 'toolu_a').denied, 'classifier');
});

test('stricterMode：切模式失败时，要的比眼下严就不能凑合跑', () => {
  assert.equal(P.stricterMode('default', 'bypassPermissions'), true);
  assert.equal(P.stricterMode('default', 'auto'), true);
  assert.equal(P.stricterMode('plan', 'default'), true);
  assert.equal(P.stricterMode('acceptEdits', 'default'), false);
  assert.equal(P.stricterMode('bypassPermissions', 'auto'), false);
  assert.equal(P.stricterMode('default', 'default'), false);
  assert.equal(P.stricterMode('default', undefined), true);   // 眼下的不知道：按最宽算
});

test('无人值守的轮（会话间 / Auto-fix / 自动续跑）：审批卡等 30 分钟没人答就拒掉并停下这一轮；真人的轮不设超时', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  Q.sessionQuestions.clear();
  const { gate, interrupted } = harness(admin, { unattended: true, sid: 'sess-un' });
  const p = gate.canUseTool('Bash', { command: 'git push' }, optsFor());
  await flush();
  assert.equal(gate.pending(), 1);
  t.mock.timers.tick(30 * 60_000 + 10);
  const r = await p;
  assert.equal(r.behavior, 'deny');
  assert.equal(r.interrupt, true);
  assert.equal(interrupted(), 1);
  assert.equal(gate.pending(), 0);
  // 真人的轮：同样的时长过去也还在等
  const h2 = harness(admin, { sid: 'sess-at' });
  const ac = new AbortController();
  const p2 = h2.gate.canUseTool('Bash', { command: 'git push' }, optsFor({ signal: ac.signal }));
  await flush();
  t.mock.timers.tick(60 * 60_000);
  await flush();
  assert.equal(h2.gate.pending(), 1);
  ac.abort();   // 收掉，别把待回答留给后面的用例
  assert.equal((await p2).interrupt, false);
  t.mock.timers.reset();
});

test('插件审批策略回 ask：绕过权限、bridge 自家只读工具都不越过它，照样弹卡；宿主策略（无人值守）直接拒', async () => {
  S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { allowBypass: true });
  Q.sessionQuestions.clear();
  const asked = [];
  const ask = async (name, input) => { asked.push(name); return { behavior: 'ask', message: '先问我' }; };
  // 绕过权限下：本来一张卡都不弹，插件要用户本人批 → 发卡，答了「允许一次」才放行
  const a = harness(admin, { sid: 'sess-ask1', mode: 'bypassPermissions', pluginPolicy: ask });
  const p1 = a.gate.canUseTool('mcp__bridge__call', { op: 'chat.send', args: { agent: 'agy', message: 'hi' } }, optsFor());
  await flush();
  const req = a.events.find((e) => e.type === 'perm_request');
  assert.ok(req, '绕过权限下也发了审批卡');
  answer(req.qid, { decision: 'once' });
  assert.equal((await p1).behavior, 'allow');
  // bridge 自家只读操作本来免审批：插件说 ask 也弹卡
  const b = harness(admin, { sid: 'sess-ask2', mode: 'default', pluginPolicy: ask });
  const p2 = b.gate.canUseTool('mcp__bridge__call', { op: 'sessions.list', args: {} }, optsFor());
  await flush();
  const req2 = b.events.find((e) => e.type === 'perm_request');
  assert.ok(req2);
  answer(req2.qid, { decision: 'deny' });
  assert.equal((await p2).behavior, 'deny');
  // 不表态：照旧（绕过权限直接放行）
  const c = harness(admin, { sid: 'sess-ask3', mode: 'bypassPermissions', pluginPolicy: async () => null });
  assert.equal((await c.gate.canUseTool('mcp__bridge__call', { op: 'chat.send', args: {} }, optsFor())).behavior, 'allow');
  assert.equal(c.events.length, 0);
  // 宿主策略：没人能批 → 拒
  const d = harness(admin, { sid: 'sess-ask4', policy: 'host', pluginPolicy: ask });
  const r4 = await d.gate.canUseTool('mcp__bridge__call', { op: 'chat.send', args: {} }, optsFor());
  assert.equal(r4.behavior, 'deny');
  assert.equal(d.events.length, 0);
  assert.equal(asked.length, 3);
});

// —— 只能用户本人答的审批（插件策略回 ask + userOnly）——
const uoAsk = async () => ({ behavior: 'ask', message: '涉及客户资料', by: 'guard-plugin', userOnly: true });
const RULES = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }] }];
const reqIn = (h) => h.events.find((e) => e.type === 'perm_request');

test('userOnly 审批卡：卡面与两张待答表都标上，不给「始终允许」「改用自动」；硬塞 always / auto 也只当允许一次', async () => {
  S._resetClaudeSettingsCache();
  Q.sessionQuestions.clear();
  for (const decision of ['once', 'always', 'auto']) {
    const sid = 'sess-uo-' + decision;
    const h = harness(admin, { sid, mode: 'default', pluginPolicy: uoAsk });
    const p = h.gate.canUseTool('Bash', { command: 'npm test' }, optsFor({ suggestions: RULES }));
    await flush();
    const req = reqIn(h);
    assert.deepEqual([req.userOnly, req.canAlways, req.canAuto, req.always?.items || [], req.note, req.by], [true, false, false, [], '涉及客户资料', 'guard-plugin']);
    assert.equal(Q.pendingQuestions.get(req.qid).userOnly, true);
    const entry = Q.sessionQuestions.get(sid);
    assert.deepEqual([entry.userOnly, entry.tool, entry.obj], [true, 'Bash', 'npm test']);
    answer(req.qid, { decision, ack: true });
    const r = await p;
    assert.equal(r.behavior, 'allow');
    assert.equal(r.updatedPermissions, undefined, decision + ' 不写规则、不换模式');
    assert.equal(h.events.find((e) => e.type === 'perm_answer').decision, 'once');
    assert.notEqual(chatPrefsFor(admin, sid)?.permissionMode, 'auto');
  }
});

test('userOnly 审批卡：会话还没有 id 时，待答条目自己带着标记', async () => {
  Q.sessionQuestions.clear();
  const events = [];
  const gate = P.makePermissionGate({ ctx: admin, send: (e) => events.push(e), sid: () => '', currentMode: () => 'default', pluginPolicy: uoAsk });
  const p = gate.canUseTool('Bash', { command: 'npm test' }, optsFor());
  await flush();
  const { qid } = events.find((e) => e.type === 'perm_request');
  assert.equal(Q.sessionQuestions.findByQid(qid), undefined);
  assert.equal(Q.pendingQuestions.get(qid).userOnly, true);
  answer(qid, { decision: 'deny' });
  assert.equal((await p).behavior, 'deny');
});

test('userOnly 审批：绕过权限、「先问我」、自家只读工具都越不过；宿主策略的轮直接拒；无人值守到点按拒绝', async (tc) => {
  S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { allowBypass: true });
  for (const [sid, tool, extra] of [['sess-uo-b1', 'Bash', { mode: 'bypassPermissions' }], ['sess-uo-b2', 'mcp__bridge__call', {}], ['sess-uo-b3', 'Bash', { collabAsk: () => true }]]) {
    const h = harness(admin, { sid, pluginPolicy: uoAsk, ...extra });
    const p = h.gate.canUseTool(tool, { command: 'x', op: 'sessions.list' }, optsFor({ suggestions: RULES }));
    await flush();
    assert.equal(reqIn(h)?.userOnly, true, sid);
    answer(reqIn(h).qid, { decision: 'once' });
    assert.equal((await p).behavior, 'allow');
  }
  const host = harness(admin, { sid: 'sess-uo-h', policy: 'host', pluginPolicy: uoAsk });
  assert.equal((await host.gate.canUseTool('Bash', { command: 'x' }, optsFor())).behavior, 'deny');
  assert.equal(host.events.length, 0);
  tc.mock.timers.enable({ apis: ['setTimeout'] });
  const lone = harness(admin, { sid: 'sess-uo-t', unattended: true, pluginPolicy: uoAsk });
  const p = lone.gate.canUseTool('Bash', { command: 'x' }, optsFor());
  await flush();
  assert.ok(reqIn(lone));
  tc.mock.timers.tick(30 * 60_000 + 1);
  const r = await p;
  assert.deepEqual([r.behavior, r.interrupt], ['deny', true]);
  S.setClaudeSettings(admin, { allowBypass: null });
});

test('计划模式：只有 userOnly 越得进来；插件的放行、拒绝与普通 ask 照旧不看', async () => {
  const planOpts = () => optsFor({ decisionReason: 'plan mode', decisionReasonType: 'mode' });
  const seen = [];
  const run = async (policy) => {
    const h = harness(admin, { sid: 'sess-uo-plan', mode: 'plan', pluginPolicy: async () => { seen.push(1); return policy; } });
    const p = h.gate.canUseTool('Write', { file_path: 'a.txt', content: 'x' }, planOpts());
    await flush();
    const req = reqIn(h);
    assert.ok(req, '计划模式的卡照出');
    answer(req.qid, { decision: 'once' });
    await p;
    return req;
  };
  for (const r of [null, { behavior: 'allow', updatedInput: {} }, { behavior: 'deny', message: '不行' }, { behavior: 'ask', message: '普通' }]) {
    const req = await run(r);
    assert.deepEqual([req.planMode, 'userOnly' in req, 'note' in req], [true, false, false]);
  }
  const uo = await run({ behavior: 'ask', message: '涉及客户资料', by: 'g', userOnly: true });
  assert.deepEqual([uo.planMode, uo.userOnly, uo.canAlways], [true, true, false]);
  assert.equal(seen.length, 5);
});

test('问策略期间用户停了：不再登记卡、不发「在等你」，按取消答复', async () => {
  Q.sessionQuestions.clear();
  for (const verdict of [null, { behavior: 'ask', message: 'x', by: 'g', userOnly: true }]) {
    const ac = new AbortController();
    const h = harness(admin, { sid: 'sess-uo-abort', mode: 'default', pluginPolicy: async () => { ac.abort(); return verdict; } });
    const r = await h.gate.canUseTool('Bash', { command: 'x' }, { ...optsFor(), signal: ac.signal });
    assert.deepEqual([r.behavior, r.interrupt], ['deny', false]);
    assert.equal(h.events.length, 0);
    assert.equal(Q.sessionQuestions.list('sess-uo-abort').length, 0);
  }
});

test('普通 ask 的卡一个字段都不多，「始终允许」照样给', async () => {
  const h = harness(admin, { sid: 'sess-uo-plain', mode: 'default', pluginPolicy: async () => ({ behavior: 'ask', message: '先问我', by: 'g' }) });
  const p = h.gate.canUseTool('Bash', { command: 'npm test' }, optsFor({ suggestions: RULES }));
  await flush();
  const req = reqIn(h);
  assert.deepEqual(['userOnly' in req, 'note' in req, 'by' in req, req.canAlways], [false, false, false, true]);
  assert.equal('userOnly' in Q.pendingQuestions.get(req.qid), false);
  answer(req.qid, { decision: 'always' });
  assert.ok((await p).updatedPermissions.length);
});

test('挂起接力重发 userOnly 卡：卡面与会话条目的标记都还在', async () => {
  Q.sessionQuestions.clear();
  const h = harness(admin, { sid: 'sess-uo-re', mode: 'default', pluginPolicy: uoAsk });
  const p = h.gate.canUseTool('Bash', { command: 'x' }, optsFor());
  await flush();
  const { qid } = reqIn(h);
  Q.sessionQuestions.delete('sess-uo-re');
  assert.equal(h.gate.rehome(), 1);
  const again = h.events.filter((e) => e.type === 'perm_request');
  assert.deepEqual([again.length, again[1].userOnly, again[1].note], [2, true, '涉及客户资料']);
  assert.equal(Q.sessionQuestions.findByQid(qid).userOnly, true);
  answer(qid, { decision: 'once' });
  await p;
});

// —— 第三方模型够不着自动模式（runtime/auto-mode-reach.mjs）——
test('第三方模型：要自动就按接受编辑跑，带回 wanted / autoBlock；会话记着的「自动」不动，停放前也不切进去', async () => {
  S._resetClaudeSettingsCache(); P._resetPermissions();
  const R = await import('./runtime/auto-mode-reach.mjs');
  // 只有官方接口（anthropic 协议 + api.anthropic.com，或经自家代理转官方）够得着
  assert.equal(R.autoBlockFor(null), '');
  assert.equal(R.autoBlockFor({ provider: { protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' } }), '');
  assert.equal(R.autoBlockFor({ provider: { protocol: 'anthropic', baseUrl: 'http://127.0.0.1:9000', upstream: 'api.anthropic.com' } }), '');
  assert.equal(R.autoBlockFor({ provider: { protocol: 'anthropic', baseUrl: 'https://api.moonshot.cn/anthropic' } }), R.AUTO_BLOCK_THIRD_PARTY);
  assert.equal(R.autoBlockFor({ provider: { protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' } }), R.AUTO_BLOCK_THIRD_PARTY);
  const block = R.AUTO_BLOCK_THIRD_PARTY;
  assert.deepEqual(P.resolveTurnMode(admin, { autoBlock: block }), { mode: 'acceptEdits', source: 'settings', wanted: 'auto', autoBlock: block });
  assert.deepEqual(P.resolveTurnMode(admin, {}), { mode: 'auto', source: 'settings' }, '官方模型照常自动');
  assert.deepEqual(P.resolveTurnMode(admin, { requested: 'default', autoBlock: block }), { mode: 'default', source: 'request' }, '不是自动的不动');
  setChatPrefsPermissionMode(admin, 'sess-3p', 'auto');
  assert.equal(P.resolveTurnMode(admin, { sessionId: 'sess-3p', autoBlock: block }).mode, 'acceptEdits');
  assert.equal(chatPrefsFor(admin, 'sess-3p').permissionMode, 'auto', '解析不改会话记忆');
  assert.equal(P.deferredModeFor(admin, 'sess-3p', 'acceptEdits', { autoBlock: block }), null, '停放前不把用不了的自动切进去');
  assert.equal(P.deferredModeFor(admin, 'sess-3p', 'default', { autoBlock: block }), 'acceptEdits');
  assert.equal(P.deferredModeFor(admin, 'sess-3p', 'acceptEdits'), 'auto', '换回官方模型的进程照常切回自动');
});

test('第三方模型：审批卡不给「切到自动」，计划卡的目标模式里没有自动', async () => {
  Q.sessionQuestions.clear(); S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { allowBypass: true });
  const { gate, events } = harness(admin, { sid: 'sess-3p-gate', autoBlock: 'third_party_model' });
  const p1 = gate.canUseTool('Bash', { command: 'ls' }, optsFor());
  await flush();
  assert.equal(events.at(-1).type, 'perm_request');
  assert.equal(events.at(-1).canAuto, false);
  answer(events.at(-1).qid, { decision: 'once' }); await p1;
  const p2 = gate.canUseTool('ExitPlanMode', { plan: 'x' }, optsFor({ toolUseID: 'toolu_3p_plan' }));
  await flush();
  const req = events.at(-1);
  assert.deepEqual(req.accept, ['acceptEdits', 'bypassPermissions']);
  assert.equal(req.trust, 'acceptEdits');
  // 老客户端照样点了「自动」：按主推的那档批
  answer(req.qid, { decision: 'accept', mode: 'auto' });
  const r = await p2;
  assert.deepEqual(r.updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
});

// —— 协作空间的「先问我」（全 agent 协作第 3 期 S5d；collabAsk 由 agents/claude/permission.mjs 传入 mcp/session-tools.mjs 的 collabAskHit）——
test('「先问我」命中：逐次弹卡、不给始终允许、批准按 tool_use_id 记账；自家工具免审 / 绕过权限 / 插件放行都不越过；宿主策略直接拒；没命中照旧；判断出错按不拦', async () => {
  const TA = await import('./runtime/tool-approvals.mjs');
  TA._resetToolApprovals();
  S._resetClaudeSettingsCache();
  S.setClaudeSettings(admin, { allowBypass: true });
  Q.sessionQuestions.clear();
  const START = 'mcp__sessions__start_session';
  const hit = (name) => name === START || name === 'mcp__sessions__send_message';
  const sdk = (name, extra = {}) => optsFor({ mcpServer: { name, source: 'sdk' }, ...extra });
  const sugg = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: START }] }];
  // 手动模式：本来免审的自家工具，命中就弹卡、不给始终允许；批准记账
  const a = harness(admin, { sid: 'sess-cf1', collabAsk: (n) => hit(n) });
  const o1 = sdk('sessions', { suggestions: sugg });
  const p1 = a.gate.canUseTool(START, { initiation: 'user_asked', title: 't', prompt: 'p' }, o1);
  await flush();
  const req = a.events.at(-1);
  assert.equal(req.type, 'perm_request');
  assert.equal(req.canAlways, false);
  answer(req.qid, { decision: 'always' });   // 老前端硬点「始终允许」：也只按这一次放行，不写规则
  const r1 = await p1;
  assert.equal(r1.behavior, 'allow');
  assert.equal(r1.updatedPermissions, undefined);
  assert.equal(TA.takeToolApproval(o1.toolUseID, START, 'admin'), true);
  // 没命中的会话工具照旧免审
  assert.equal((await a.gate.canUseTool('mcp__sessions__list_sessions', {}, sdk('sessions'))).behavior, 'allow');
  assert.equal(a.events.filter((e) => e.type === 'perm_request').length, 1);
  // 绕过权限：本来一张卡都不弹，命中照样弹
  const b = harness(admin, { sid: 'sess-cf2', mode: 'bypassPermissions', collabAsk: (n) => hit(n) });
  const p2 = b.gate.canUseTool('mcp__sessions__send_message', { to: 'x', message: 'y' }, sdk('sessions'));
  await flush();
  assert.equal(b.events.at(-1).type, 'perm_request');
  answer(b.events.at(-1).qid, { decision: 'deny', feedback: '先别发' });
  assert.equal((await p2).behavior, 'deny');
  assert.equal((await b.gate.canUseTool('Bash', { command: 'ls' }, optsFor())).behavior, 'allow', '没命中的照旧放行');
  // 插件放行不越过它
  const c = harness(admin, { sid: 'sess-cf3', collabAsk: (n) => hit(n), pluginPolicy: async () => ({ behavior: 'allow', updatedInput: {} }) });
  const p3 = c.gate.canUseTool(START, {}, sdk('sessions'));
  await flush();
  assert.equal(c.events.at(-1).type, 'perm_request');
  answer(c.events.at(-1).qid, { decision: 'once' });
  assert.equal((await p3).behavior, 'allow');
  // 宿主策略：没人能批，直接拒、不弹卡
  const d = harness(admin, { sid: 'sess-cf4', policy: 'host', collabAsk: (n) => hit(n) });
  const r4 = await d.gate.canUseTool(START, {}, sdk('sessions'));
  assert.equal(r4.behavior, 'deny');
  assert.match(r4.message, /requires user approval/);
  assert.equal(d.events.length, 0);
  // 空间外（collabAsk 回 false）与判断出错：照旧免审
  const e = harness(admin, { sid: 'sess-cf5', collabAsk: () => false });
  assert.equal((await e.gate.canUseTool(START, {}, sdk('sessions'))).behavior, 'allow');
  const f = harness(admin, { sid: 'sess-cf6', collabAsk: () => { throw new Error('坏了'); } });
  assert.equal((await f.gate.canUseTool(START, {}, sdk('sessions'))).behavior, 'allow');
  assert.equal(e.events.length + f.events.length, 0);
  S.setClaudeSettings(admin, { allowBypass: null });
});

test('「先问我」命中、无人值守的轮：卡等 30 分钟没人答就拒掉并停下这一轮', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  Q.sessionQuestions.clear();
  const { gate, interrupted } = harness(admin, { unattended: true, sid: 'sess-cf-un', collabAsk: () => true });
  const p = gate.canUseTool('mcp__sessions__send_message', { to: 'parent', message: 'x' }, optsFor({ mcpServer: { name: 'sessions', source: 'sdk' } }));
  await flush();
  assert.equal(gate.pending(), 1);
  t.mock.timers.tick(30 * 60_000 + 10);
  const r = await p;
  assert.equal(r.behavior, 'deny');
  assert.equal(r.interrupt, true);
  assert.equal(interrupted(), 1);
  t.mock.timers.reset();
});

test('needExtra（S3）：命令 / 路径 / 网址原文，会话间往来取对象；压空白截 120 字；认不出的只给 tool', () => {
  assert.deepEqual(P.needExtra('Bash', { command: 'npm   test\n--watch' }), { tool: 'Bash', obj: 'npm test --watch' });
  assert.deepEqual(P.needExtra('Edit', { file_path: 'C:/repo/a.js', old_string: 'x' }), { tool: 'Edit', obj: 'C:/repo/a.js' });
  assert.deepEqual(P.needExtra('WebFetch', { url: 'https://x.dev/a', prompt: 'p' }), { tool: 'WebFetch', obj: 'https://x.dev/a' });
  assert.deepEqual(P.needExtra('mcp__sessions__send_message', { to: 'abc123', message: 'hi' }), { tool: 'mcp__sessions__send_message', obj: 'abc123' });
  assert.deepEqual(P.needExtra('mcp__bridge__call', { op: 'chat.send', args: { agent: 'agy', message: 'x' } }), { tool: 'mcp__bridge__call', obj: 'chat.send → agy' });
  assert.deepEqual(P.needExtra('mcp__x__y', { n: 1 }), { tool: 'mcp__x__y' });
  assert.deepEqual(P.needExtra('Write', {}, { blockedPath: '/repo/.git/config' }), { tool: 'Write', obj: '/repo/.git/config' });
  assert.equal(P.needExtra('Bash', { command: 'x'.repeat(300) }).obj.length, 120);
});
