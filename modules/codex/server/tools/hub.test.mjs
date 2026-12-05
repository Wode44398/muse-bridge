// 工具中枢（tools/hub.mjs 与各组）：命名空间与清单、结果转换、认会话、免卡判定、改口、bridge_tool 事件映射、逐轮上下文、投递口。
// 不起真 app-server、不碰真浏览器 / 终端：要执行的只调 bridge.manual 和一个不存在的 bridge 操作。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-hub-'));
const work = path.join(tmp, 'work');
mkdirSync(work, { recursive: true });

const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
const { tryStartGen, genFinish, clearCurrentGenIfMatches } = await import('@bridge/core/runtime/gen.mjs');
const hub = await import('./hub.mjs');
const tools = await import('./index.mjs');
const { hubAutoAllow } = await import('./approval.mjs');
const { codexWording, namespaceOf } = await import('./wording.mjs');
const { deliverToCodex, RELAY_NOTE, _setRunnerForTest } = await import('./deliver.mjs');
const { toolEvent } = await import('../runtime/turn.mjs');
const { getAppServer } = await import('../runtime/instances.mjs');
const { codexGenKey } = await import('../agents/codex/gen.mjs');
const codexHist = await import('../codex-history.mjs');
const codexProjects = await import('../codex-projects.mjs');
const { allOps } = await import('@bridge/core/agent-api/registry.mjs');
const { pendingQuestions } = await import('@bridge/core/runtime/questions.mjs');
const { _resetToolGrants } = await import('../approvals/bridge.mjs');
// 号池注册表与会话归属台账放进临时目录（默认在数据根下）
const { _setRegistryFileForTest } = await import('../pool/accounts.mjs');
_setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));

after(() => { hub._clearHubCacheForTest(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const admin = { ...contextFor({ kind: 'admin' }), cwd: work, codexHist: path.join(tmp, 'hist'), codexProjects: path.join(tmp, 'projects.json') };
const member = { kind: 'user', key: 'u:hubtest', shell: false, sandbox: true, cwd: work, user: { id: 'hubtest' } };

const THREAD = '01a20999-0000-7000-8000-00000000aa01';
function fakeGen(over = {}) {
  return {
    agent: 'codex', sessionId: THREAD, turnId: 'turn-1', ctxKey: admin.key, cwd: work, approvalPolicy: 'never',
    events: [], subscribers: new Set(), abort: new AbortController(), done: false, startedAt: Date.now(), ...over,
  };
}
const call = (tool, args = {}, over = {}) => ({ id: 1, method: 'item/tool/call', params: { threadId: THREAD, turnId: 'turn-1', callId: 'c1', tool, arguments: args, ...over } });
const textOf = (r) => r.result.contentItems.filter((x) => x.type === 'inputText').map((x) => x.text).join('\n');

test('清单：一组一个命名空间（bridge / bridge_<组>），组内工具名原样，参数表是对象、没有 $schema', async () => {
  const spec = await hub.threadSpec(admin, { cwd: work });
  const byName = Object.fromEntries(spec.dynamicTools.map((n) => [n.name, n]));
  assert.ok(byName.bridge, '应有 bridge 组');
  assert.deepEqual(byName.bridge.tools.map((t) => t.name).sort(), ['call', 'manual']);
  assert.ok(byName.bridge_browser?.tools.some((t) => t.name === 'browser'));
  assert.ok(byName.bridge_workspace?.tools.some((t) => t.name === 'workspace'));
  for (const ns of spec.dynamicTools) {
    assert.equal(ns.type, 'namespace');
    assert.ok(hub.isHubNamespace(ns.name), ns.name);
    assert.doesNotMatch(ns.name, /^mcp__/);
    assert.ok(ns.description);
    for (const t of ns.tools) {
      assert.equal(t.type, 'function');
      assert.equal(t.inputSchema.type, 'object');
      assert.equal(t.inputSchema.$schema, undefined);
      assert.ok(t.description);
    }
  }
  // 中枢里有的组，Claude 的叫法一律改口
  const all = JSON.stringify(spec.dynamicTools);
  assert.doesNotMatch(all, /mcp__(bridge|browser|terminal|workspace|device|visualize|media|sessions|phone|phoneControl|pr|project)__/);
  assert.match(spec.instructions, /bridge\.manual/);
  assert.ok(spec.instructions.length < 8000, String(spec.instructions.length));
});

test('清单：成员（沙箱、没有 shell）拿不到浏览器 / 终端 / 会话协作 / 项目记忆', async () => {
  const keys = hub.enabledGroups(member).map((g) => g.key);
  for (const k of ['browser', 'terminal', 'sessions', 'project', 'pr']) assert.ok(!keys.includes(k), k);
  assert.ok(keys.includes('bridge'));
  assert.equal(hub.enabledFor(member), true);
  assert.equal(hub.enabledFor({ kind: 'snap' }), false);
});

test('结果转换：文字 / 图片（data URL）/ 错误 / 空 / 其他类型', () => {
  const ok = hub.toToolResponse({ content: [{ type: 'text', text: '用 mcp__bridge__call 调' }, { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }] });
  assert.equal(ok.success, true);
  assert.deepEqual(ok.contentItems[0], { type: 'inputText', text: '用 bridge.call 调' });
  assert.deepEqual(ok.contentItems[1], { type: 'inputImage', imageUrl: 'data:image/jpeg;base64,AAAA' });
  const bad = hub.toToolResponse({ content: [{ type: 'text', text: '坏了' }], isError: true });
  assert.equal(bad.success, false);
  assert.equal(hub.toToolResponse({ content: [] }).contentItems[0].type, 'inputText');
  assert.match(hub.toToolResponse({ content: [{ type: 'audio', data: 'x' }] }).contentItems[0].text, /音频/);
  assert.match(hub.toToolResponse({ content: [], structuredContent: { a: 1 } }).contentItems[0].text, /"a":1/);
});

test('处理器：只认 item/tool/call 且命名空间是 bridge / bridge_*，别的交给下一级', async () => {
  const h = hub.callHandler(admin, () => fakeGen());
  assert.equal(await h({ id: 1, method: 'item/commandExecution/requestApproval', params: {} }), undefined);
  assert.equal(await h(call('x', {}, { namespace: 'ns' })), undefined);
  assert.equal(await h(call('x', {}, { namespace: null })), undefined);
  assert.equal(await h(call('x', {}, { namespace: 'mcp__bridge' })), undefined);
});

test('认会话：别的线程、结束了的轮、别人的身份、已结束的 turn、没有 gen 一律拒', async () => {
  const cases = [
    [() => null, call('manual', {}, { namespace: 'bridge' }), /对不上/],
    [() => fakeGen(), call('manual', {}, { namespace: 'bridge', threadId: 'other-thread' }), /别的会话/],
    [() => fakeGen({ done: true }), call('manual', {}, { namespace: 'bridge' }), /已经结束/],
    [() => fakeGen({ ctxKey: 'u:someone' }), call('manual', {}, { namespace: 'bridge' }), /身份/],
    [() => fakeGen({ turnId: 'turn-2' }), call('manual', {}, { namespace: 'bridge' }), /已经结束的一轮/],
  ];
  for (const [getGen, req, re] of cases) {
    const r = await hub.callHandler(admin, getGen)(req);
    assert.equal(r.result.success, false);
    assert.match(textOf(r), re);
  }
  const unknown = await hub.callHandler(admin, () => fakeGen())(call('x', {}, { namespace: 'bridge_nosuch' }));
  assert.equal(unknown.result.success, false);
  assert.match(textOf(unknown), /没有 bridge_nosuch/);
});

test('执行：bridge.manual 免卡，结果回到 contentItems', async () => {
  const r = await hub.callHandler(admin, () => fakeGen({ approvalPolicy: 'on-request' }))(call('manual', {}, { namespace: 'bridge' }));
  assert.equal(r.result.success, true, textOf(r));
  assert.ok(textOf(r).length > 50);
});

test('精简目录：口语可查，完整列表保留危险标记并排除专用工具', async () => {
  const run = hub.callHandler(admin, () => fakeGen({ approvalPolicy: 'on-request' }));
  const manual = async (args) => {
    const r = await run(call('manual', args, { namespace: 'bridge' }));
    assert.equal(r.result.success, true);
    return textOf(r);
  };
  const ops = await manual({ topic: 'ops' });
  assert.match(ops, /routines\.delete（[^）]*⚠/);
  assert.doesNotMatch(ops, /studio\.generate|devices\.run/);
  assert.match(await manual({ q: '查额度' }), /`usage`/);
  assert.match(await manual({ q: '停定时任务' }), /`routines\.update`/);
  assert.match(await manual({ topic: 'routines.delete' }), /先征得用户同意/);
});

// 等这一轮的事件里出现审批卡，按 value 作答（同 approvals.test.mjs：直接了结待答表里那一条）
async function answerCard(gen, value, n = 1) {
  for (let i = 0; i < 200; i++) {
    const cards = gen.events.filter((e) => e.type === 'perm_request');
    if (cards.length >= n) {
      const card = cards[n - 1];
      pendingQuestions.get(card.qid).settle(value);
      return card;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('没等到审批卡');
}

test('审批：要问的工具在 on-request 下弹审批卡（qid 认 Codex 的请求 id、带 callId），拒绝 → success:false', async () => {
  _resetToolGrants();
  const gen = fakeGen({ approvalPolicy: 'on-request' });
  const pending = hub.callHandler(admin, () => gen)({ ...call('terminal', { action: 'status' }, { namespace: 'bridge_terminal', callId: 'call_t1' }), id: 7 });
  const card = await answerCard(gen, { decision: 'deny' });
  const r = await pending;
  assert.equal(card.qid, `codex:${THREAD}:7`);
  assert.equal(card.preview.kind, 'tool');
  assert.equal(card.preview.namespace, 'bridge_terminal');
  assert.equal(card.preview.tool, 'terminal');
  assert.equal(r.result.success, false);
  assert.match(textOf(r), /没有批准/);
  assert.ok(gen.events.some((e) => e.type === 'perm_answer' && e.qid === card.qid && e.decision === 'deny'));
});

test('审批：允许一次 → 执行；始终允许 → 同一会话里同一个工具不再弹卡；never 不弹卡', async () => {
  _resetToolGrants();
  const gen = fakeGen({ approvalPolicy: 'on-request' });
  const h = hub.callHandler(admin, () => gen);
  // 不存在的操作：过了审批就会真去调，操作层报错（说明没卡在审批上）
  const once = h(call('call', { op: 'no.such_op' }, { namespace: 'bridge' }));
  await answerCard(gen, { decision: 'once' }, 1);
  const r1 = await once;
  assert.equal(r1.result.success, false);
  assert.doesNotMatch(textOf(r1), /没有批准/);
  const always = h(call('call', { op: 'no.such_op' }, { namespace: 'bridge' }));
  await answerCard(gen, { decision: 'always' }, 2);
  await always;
  const r3 = await h(call('call', { op: 'no.such_op' }, { namespace: 'bridge' }));
  assert.doesNotMatch(textOf(r3), /没有批准/);
  assert.equal(gen.events.filter((e) => e.type === 'perm_request').length, 2, '始终允许之后不该再弹卡');
  const g2 = fakeGen({ approvalPolicy: 'never' });
  const ran = await hub.callHandler(admin, () => g2)(call('call', { op: 'no.such_op' }, { namespace: 'bridge' }));
  assert.doesNotMatch(textOf(ran), /没有批准/);
  assert.equal(g2.events.filter((e) => e.type === 'perm_request').length, 0);
  _resetToolGrants();
});

test('审批：卡片挂着时停止这一轮 → 取消，不执行', async () => {
  _resetToolGrants();
  const gen = fakeGen({ approvalPolicy: 'on-request' });
  const pending = hub.callHandler(admin, () => gen)(call('terminal', { action: 'status' }, { namespace: 'bridge_terminal' }));
  for (let i = 0; i < 200 && !gen.events.some((e) => e.type === 'perm_request'); i++) await new Promise((r) => setTimeout(r, 5));
  gen.abort.abort();
  const r = await pending;
  assert.equal(r.result.success, false);
  assert.match(textOf(r), /取消|停止/);
});

test('免卡判定：只看命名空间 + 工具（bridge.call 看操作的读写）', () => {
  const read = allOps().find((o) => o.access === 'read')?.name;
  const write = allOps().find((o) => o.access === 'write')?.name;
  assert.ok(read && write);
  const yes = [
    ['bridge', 'manual'], ['bridge', 'call', { op: read }], ['bridge', 'call', { op: 'feedback.harness' }],
    ['bridge_browser', 'browser'], ['bridge_workspace', 'workspace'], ['bridge_visualize', 'show_widget'],
    ['bridge_media', 'generate_image'], ['bridge_device', 'inspect'], ['bridge_device', 'devices'], ['bridge_device', 'browser'],
    ['bridge_sessions', 'start_session'], ['bridge_phone', 'phone_read'], ['bridge_phoneControl', 'phone_tap'],
    ['bridge_pr', 'set_auto_merge'], ['bridge_project', 'memory_write'],
  ];
  const no = [
    ['bridge', 'call', { op: write }], ['bridge', 'call', { op: 'no.such' }], ['bridge_terminal', 'terminal'],
    ['bridge_device', 'act'], ['bridge_device', 'shell'], ['bridge_device', 'files'], ['bridge_device', 'ports'],
    ['bridge_phone', 'phone_write'], ['bridge_phone', 'phone_delete'], ['bridge_phone', 'phone_pull'],
    ['bridge_plugins', 'demo_write'], ['bridge_nosuch', 'x'], ['', 'manual'],
  ];
  for (const [ns, t, a] of yes) assert.equal(hubAutoAllow(ns, t, a), true, `${ns}.${t}`);
  for (const [ns, t, a] of no) assert.equal(hubAutoAllow(ns, t, a), false, `${ns}.${t}`);
  assert.equal(hubAutoAllow('bridge_plugins', 'demo_read', {}, { declaredReadOnly: true }), true);
});

test('改口：mcp__<服务>__<工具> → bridge_<服务>.<工具>，Claude 专属说法换掉，中枢没有的服务不动', () => {
  assert.equal(namespaceOf('bridge'), 'bridge');
  assert.equal(namespaceOf('phoneControl'), 'bridge_phoneControl');
  assert.equal(codexWording('先 mcp__bridge__manual 再 mcp__bridge__call'), '先 bridge.manual 再 bridge.call');
  assert.equal(codexWording('用 mcp__device__* 操作'), '用 bridge_device.* 操作');
  assert.equal(codexWording('mcp__phoneControl__phone_tap'), 'bridge_phoneControl.phone_tap');
  assert.equal(codexWording('mcp__media__generate_image'), 'bridge_media.generate_image');
  assert.equal(codexWording('mcp__snapshot__close_snapshot'), 'mcp__snapshot__close_snapshot');
  assert.doesNotMatch(codexWording('删除前用 AskUserQuestion 确认'), /AskUserQuestion/);
  assert.doesNotMatch(codexWording('桌面端按 Ctrl+Shift+B 或点工作台的浏览器卡片，手机上点顶栏的眼睛键'), /Ctrl\+Shift\+B/);
  assert.equal(codexWording('prefer your own Bash tool'), 'prefer your own shell tool');
});

test('事件：bridge / bridge_* 的 dynamicToolCall → bridge_tool（摘要、不带 contentItems）；别的照旧 dynamic_tool', () => {
  const long = 'x'.repeat(2000);
  const ev = toolEvent({
    type: 'dynamicToolCall', id: 'c1', status: 'completed', namespace: 'bridge_browser', tool: 'browser',
    arguments: { action: 'navigate', url: long }, success: true, durationMs: 12,
    contentItems: [{ type: 'inputText', text: '打开了' }, { type: 'inputImage', imageUrl: 'data:image/png;base64,' + 'A'.repeat(5000) }],
  });
  assert.equal(ev.kind, 'bridge_tool');
  assert.equal(ev.namespace, 'bridge_browser');
  assert.equal(ev.tool, 'browser');
  assert.equal(ev.success, true);
  assert.equal(ev.contentItems, undefined);
  assert.ok(ev.args.url.length < 500);
  assert.equal(ev.text, '打开了\n[图片]');
  assert.equal(ev.images, 1);
  assert.equal(ev.durationMs, 12);
  const running = toolEvent({ type: 'dynamicToolCall', id: 'c2', status: 'inProgress', namespace: 'bridge', tool: 'manual', arguments: {} });
  assert.equal(running.kind, 'bridge_tool');
  assert.equal(running.success, null);
  assert.equal(running.text, undefined);
  const widget = toolEvent({ type: 'dynamicToolCall', id: 'c3', status: 'completed', namespace: 'bridge_visualize', tool: 'show_widget', arguments: { title: 't', widget_code: long }, success: true, contentItems: [] });
  assert.equal(widget.args.widget_code, long, 'show_widget 要整段代码才画得出来');
  assert.equal(toolEvent({ type: 'dynamicToolCall', id: 'd', status: 'completed', namespace: 'ns', tool: 'echo', contentItems: [] }).kind, 'dynamic_tool');
});

test('逐轮上下文：只给中枢的线程；发起端写进 bridge.origin', () => {
  const gen = fakeGen({ turnOrigin: { kind: 'phone', id: 'p-1', name: 'Pixel' } });
  assert.equal(tools.turnContext(admin, gen, null), null);
  const c = tools.turnContext(admin, gen, hub.TOOLING);
  assert.ok(c && c['bridge.origin']);
  assert.equal(c['bridge.origin'].kind, 'application');
  assert.match(c['bridge.origin'].value, /安卓 App/);
});

test('投递口：在跑就 turn/steer 插进当前这一轮；ifBusy=busy 不动；不是自己的会话报找不到', async (t) => {
  const project = codexProjects.createProject(admin.codexProjects, admin, { path: work });
  codexHist.ensureConversation(THREAD, admin.codexHist, { projectId: project.id, projectName: project.name, titleHint: '测试' });
  const key = codexGenKey(admin.key);
  const live = fakeGen();
  assert.equal(tryStartGen(key, live, { singleSession: true }).ok, true);
  const server = getAppServer('local');
  const sent = [];
  server.activeTurnId = () => 'turn-1';
  server.request = async (method, params) => { sent.push({ method, params }); return {}; };
  t.after(() => { delete server.activeTurnId; delete server.request; genFinish(live); clearCurrentGenIfMatches(key, live); });

  const r = await deliverToCodex(admin, THREAD, '子会话的汇报');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'turn/steer');
  assert.equal(sent[0].params.threadId, THREAD);
  assert.equal(sent[0].params.expectedTurnId, 'turn-1');
  assert.ok(sent[0].params.input[0].text.startsWith(RELAY_NOTE));
  assert.ok(live.events.some((e) => e.type === 'relay'));

  const busy = await deliverToCodex(admin, THREAD, 'CI 事件', { ifBusy: 'busy' });
  assert.equal(busy.ok, false);
  assert.equal(busy.busy, true);

  const gone = await deliverToCodex(admin, '01a20999-0000-7000-8000-0000000000ff', 'x');
  assert.equal(gone.ok, false);
  assert.equal(gone.gone, true);
});

test('投递口：空闲就无头开一轮（项目按 sidecar，模型沿用这个会话上一轮）', async (t) => {
  const IDLE = '01a20999-0000-7000-8000-00000000bb02';
  const project = codexProjects.createProject(admin.codexProjects, admin, { path: work });
  codexHist.ensureConversation(IDLE, admin.codexHist, { projectId: project.id, projectName: project.name, titleHint: '空闲' });
  const key = codexGenKey(admin.key);
  let opts = null;
  let g = null;
  const prev = fakeGen({ sessionId: IDLE, events: [{ type: 'session', sessionId: IDLE, model: 'gpt-prev', effort: 'high', serviceTier: null }] });
  tryStartGen(key, prev, { singleSession: true });
  genFinish(prev);
  _setRunnerForTest(async (o) => {
    opts = o;
    g = fakeGen({ sessionId: IDLE });
    tryStartGen(key, g, { singleSession: true });
  });
  t.after(() => { _setRunnerForTest(null); clearCurrentGenIfMatches(key, prev); if (g) { genFinish(g); clearCurrentGenIfMatches(key, g); } });
  const r = await deliverToCodex(admin, IDLE, '你好');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.how, 'woke');
  assert.equal(opts.sessionId, IDLE);
  assert.equal(opts.codexProject.id, project.id);
  assert.equal(opts.codexModel, 'gpt-prev');
  assert.equal(opts.codexEffort, 'high');
  assert.ok(opts.message.startsWith(RELAY_NOTE));
});
