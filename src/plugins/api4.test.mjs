// 插件接口四期第一批：事件订阅、Claude 钩子分发、审批策略、消息改写、每轮参数、给 dimensio 的工具 / 提示与 MCP 端点、
// ctx.net、ctx.oauth、模型请求中间件、工具结果卡片。不真起 Claude：直接调 pluginClaudeTurn 拿到的分发钩子与各个入口函数。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-api4-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_PLUGINS_STATE = path.join(tmp, 'plugins.json');
process.env.BRIDGE_PLUGINS_DIR = path.join(tmp, 'plugins');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const { kernel } = await import('./state.mjs');
const { installMixins } = await import('./host.mjs');
const CT = await import('./claude-tools.mjs');
const { emitBridgeEvent, EVENT_NAMES } = await import('./events.mjs');
const { dimensioContributions, registerAgentMcpRoute, AGENT_MCP_PATH } = await import('./agent-mcp.mjs');
const MS = await import('../runtime/model-services.mjs');
const { ensureHostSecret } = await import('../runtime/host-secret.mjs');
const { createRouter } = await import('../runtime/router.mjs');

installMixins();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 真路由器（MCP 端点与 OAuth 回调要真的收请求）
const router = createRouter();
kernel.provide('router', router);
let server, base;

let n = 0;
async function addPlugin(apply, extra = {}) {
  const id = 'v4-' + (++n);
  await kernel.register({ id, name: id, source: 'local', dir: tmp, pluginApi: 3, load: async () => ({ apply }), ...extra });
  return id;
}

const HOST = { kind: 'admin', sandbox: false, cwd: tmp, key: 'admin' };
const MEMBER = { kind: 'user', user: 'u1', name: 'alice', sandbox: true, cwd: tmp, key: 'u:u1' };
const SANDBOX = { kind: 'snap', sandbox: true, snap: { token: 'plugin-x-g1' }, cwd: tmp, key: 'c:plugin-x-g1' };
const turnOf = (ctx, extra = {}) => ({ kind: 'chat', ctx, snap: null, sessionId: 's1', ...extra });

test.before(async () => {
  await kernel.start();
  registerAgentMcpRoute(router);
  server = http.createServer((req, res) => router.dispatch(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();   // 测试收尾时别让它挂住进程
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { server?.closeAllConnections?.(); await new Promise((r) => server ? server.close(() => r()) : r()); await kernel.stop(); try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  // 兜底：起过 HTTP 服务器 + 真路由器的这份测试在 Windows 上收尾后偶尔不退（活跃资源列表是空的，查不出是谁），结果都已输出，直接退
  setTimeout(() => process.exit(process.exitCode || 0), 500);
});

test('能力名都登记了', async () => {
  let c;
  await addPlugin((ctx) => { c = ctx; });
  for (const f of ['events', 'claude.hook', 'claude.permission', 'claude.input', 'claude.options', 'tools.agents', 'net', 'oauth', 'models.middleware']) assert.equal(c.has(f), true, f);
});

test('事件：按名订阅与 *，payload 是副本，处理出错不影响别人；停用后不再收', async () => {
  const got = [];
  let c;
  const id = await addPlugin((ctx) => {
    c = ctx;
    ctx.events.on('turn.end', (p) => { p.mutated = true; got.push(['end', p]); });
    ctx.events.on('*', (p, name) => { got.push(['*', name]); });
    ctx.events.on('turn.start', () => { throw new Error('炸'); });
  });
  assert.throws(() => c.events.on('bad name', () => {}), /事件名/);
  const payload = { sessionId: 's1', result: 'hi' };
  emitBridgeEvent('turn.start', { a: 1 });
  emitBridgeEvent('turn.end', payload);
  await sleep(20);
  assert.equal(payload.mutated, undefined, '插件改的是副本');
  assert.deepEqual(got.filter((g) => g[0] === '*').map((g) => g[1]), ['turn.start', 'turn.end']);
  const end = got.find((g) => g[0] === 'end')[1];
  assert.equal(end.event, 'turn.end');
  assert.equal(end.result, 'hi');
  assert.ok(EVENT_NAMES.includes('model.request'));
  await kernel.setEnabled(id, false);
  got.length = 0;
  emitBridgeEvent('turn.end', payload);
  await sleep(20);
  assert.equal(got.length, 0);
});

test('钩子：PreToolUse 拦截 / 改参数 / matcher，context 拼接，who 过滤，挂了哪些事件进签名', async () => {
  const id = await addPlugin((ctx) => {
    ctx.claude.hook('PreToolUse', (input) => (String(input.tool_input?.command || '').includes('rm -rf') ? { decision: 'deny', reason: '危险命令' } : undefined), { matcher: 'Bash' });
    ctx.claude.hook('PreToolUse', (input) => ({ input: { ...input.tool_input, file_path: '/safe/' + input.tool_input.file_path }, context: '改了路径' }), { matcher: 'Write|Edit' });
    ctx.claude.hook('UserPromptSubmit', (input, turn) => ({ context: `今天是好日子 · ${turn.owner.login}` }));
    ctx.claude.hook('Stop', () => ({ block: true, reason: '再检查一遍' }), { who: 'members' });
  });
  assert.throws(() => kernel.contextOf(id).claude.hook('Nope', () => {}), /不认识/);

  const plug = CT.pluginClaudeTurn(turnOf(HOST));
  assert.deepEqual(Object.keys(plug.hooks).sort(), ['PreToolUse', 'Stop', 'UserPromptSubmit']);
  assert.ok(plug.sig.some((x) => x[0] === 'hook' && x[1] === 'PreToolUse'));
  const pre = plug.hooks.PreToolUse[0].hooks[0];

  const deny = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } }, 't1', {});
  assert.equal(deny.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(deny.hookSpecificOutput.permissionDecisionReason, '危险命令');

  const okBash = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }, 't2', {});
  assert.deepEqual(okBash, {});

  const w = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'a.txt' } }, 't3', {});
  assert.equal(w.hookSpecificOutput.updatedInput.file_path, '/safe/a.txt');
  assert.equal(w.hookSpecificOutput.additionalContext, '改了路径');

  const ups = await plug.hooks.UserPromptSubmit[0].hooks[0]({ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, '', {});
  assert.equal(ups.hookSpecificOutput.additionalContext, '今天是好日子 · host');

  const stop = await plug.hooks.Stop[0].hooks[0]({ hook_event_name: 'Stop' }, '', {});
  assert.equal(stop.decision, 'block');

  // 成员：host 的钩子不给，members 的给
  const pm = CT.pluginClaudeTurn(turnOf(MEMBER));
  assert.deepEqual(Object.keys(pm.hooks), ['Stop']);
  // 插件沙箱：什么都不给
  assert.deepEqual(Object.keys(CT.pluginClaudeTurn({ kind: 'chat', ctx: { kind: 'snap', snap: { token: 'abc' } }, snap: { token: 'abc' } }).hooks), []);
  await kernel.setEnabled(id, false);
});

test('钩子：超时与抛错当没表态，不拖垮这一轮', async () => {
  const id = await addPlugin((ctx) => {
    ctx.claude.hook('PostToolUse', () => { throw new Error('炸'); });
    ctx.claude.hook('PostToolUse', () => new Promise(() => {}), { timeout: 50 });
    ctx.claude.hook('PostToolUse', () => ({ context: '第三个照样说话' }));
  });
  const plug = CT.pluginClaudeTurn(turnOf(HOST));
  const r = await plug.hooks.PostToolUse[0].hooks[0]({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }, '', {});
  assert.equal(r.hookSpecificOutput.additionalContext, '第三个照样说话');
  await kernel.setEnabled(id, false);
});

test('审批策略：第一个表态的说了算；没表态回 null；who 过滤', async () => {
  const id = await addPlugin((ctx) => {
    ctx.claude.permission(({ tool }) => (tool === 'Read' ? undefined : undefined));
    ctx.claude.permission(({ tool, input }) => (tool === 'Bash' && /^git status/.test(input.command) ? 'allow' : tool === 'Bash' && /curl/.test(input.command) ? { deny: true, message: '别联网' } : undefined));
  });
  assert.equal((await CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: { command: 'git status' } })).behavior, 'allow');
  const d = await CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: { command: 'curl x' } });
  assert.equal(d.behavior, 'deny');
  assert.equal(d.message, '别联网');
  assert.equal(await CT.pluginPermission(turnOf(HOST), { tool: 'Write', input: {} }), null);
  assert.equal(await CT.pluginPermission(turnOf(MEMBER), { tool: 'Bash', input: { command: 'git status' } }), null, 'host 的策略不管成员');
  await kernel.setEnabled(id, false);
});

test('审批策略合并：第一个表态的定结果，之后只认「要用户本人批」；先拒的立即返回', async () => {
  const asked = [];
  let plan = [];
  const id = await addPlugin((ctx) => {
    for (const i of [0, 1, 2]) ctx.claude.permission(() => { asked.push(i); return plan[i]; }, { userOnly: true });
  });
  const run = async (...p) => { plan = p; asked.length = 0; return CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: { command: 'a' } }); };
  const uo = { ask: true, message: '本人来', userOnly: true };
  let r = await run('allow', uo);
  assert.deepEqual([r.behavior, r.userOnly, r.message], ['ask', true, '本人来'], '先放行也压不过 userOnly');
  r = await run('ask', undefined, uo);
  assert.deepEqual([r.behavior, r.userOnly], ['ask', true]);
  r = await run({ allow: true, input: { command: 'b' } }, 'ask', 'deny');
  assert.deepEqual([r.behavior, r.updatedInput], ['allow', { command: 'b' }], '后来的普通 ask 与 deny 不改结果');
  r = await run({ ask: true, message: '一' }, 'allow', 'deny');
  assert.deepEqual([r.behavior, r.message, 'userOnly' in r], ['ask', '一', false]);
  r = await run('deny', uo);
  assert.equal(r.behavior, 'deny');
  assert.deepEqual(asked, [0], '先拒就不再往下问');
  r = await run(uo, 'deny');
  assert.equal(r.userOnly, true);
  assert.deepEqual(asked, [0], '已经是最严的一档');
  r = await run({ behavior: 'allow', userOnly: true }, { deny: true, userOnly: true });
  assert.deepEqual([r.behavior, 'userOnly' in r], ['allow', false], 'userOnly 只配 ask');
  r = await run({ ask: true, userOnly: 'yes' });
  assert.equal('userOnly' in r, false, '只认布尔 true');
  assert.equal(await run(undefined, undefined, undefined), null);
  await kernel.setEnabled(id, false);
});

test('审批策略 · 计划模式：只问声明过 userOnly 的，先拒的压不过「要用户本人批」；别的回值不算', async () => {
  const asked = [];
  let slow = 0;
  const plain = await addPlugin((ctx) => {
    ctx.claude.permission(async () => { asked.push('plain'); if (slow) await sleep(slow); return 'deny'; });
  });
  let first, second;
  const strict = await addPlugin((ctx) => {
    ctx.claude.permission(() => { asked.push('a'); return first; }, { userOnly: true });
    ctx.claude.permission(() => { asked.push('b'); return second; }, { userOnly: true });
  });
  const uo = { ask: true, message: '本人来', userOnly: true };
  const run = (planMode) => { asked.length = 0; return CT.pluginPermission(turnOf(HOST), { tool: 'Write', input: {}, planMode }); };
  for (const v of ['deny', 'allow', 'ask', undefined]) {
    first = v; second = uo;
    const r = await run(true);
    assert.deepEqual([r?.behavior, r?.userOnly, r?.message], ['ask', true, '本人来'], String(v));
    assert.deepEqual(asked, ['a', 'b'], '没声明的策略不问');
    second = undefined;
    assert.equal(await run(true), null, `${v} 在计划模式里不算表态`);
  }
  slow = 1500;
  await kernel.setEnabled(strict, false);
  const t0 = Date.now();
  assert.equal(await run(true), null);
  assert.ok(Date.now() - t0 < 500, '不等没声明的慢策略');
  assert.deepEqual(asked, []);
  slow = 0;
  assert.equal((await run(false)).behavior, 'deny', '平常模式照问');
  await kernel.setEnabled(plain, false);
});

test('审批策略 × Claude 一轮真接的闸门 × 计划模式：先登记的回 deny，后面的 userOnly 仍然生效，助手答不了；普通策略不拖慢出卡', async () => {
  const { armPermGate } = await import('../agents/claude/permission.mjs');
  const Q = await import('../runtime/questions.mjs');
  let hit = 0;
  let strictOn = true;
  const id = await addPlugin((ctx) => {
    ctx.claude.permission(async () => { hit++; await sleep(1500); return 'allow'; });
    ctx.claude.permission(() => 'deny', { userOnly: true });
    ctx.claude.permission(() => (strictOn ? { ask: true, message: '涉及客户资料', userOnly: true } : undefined), { userOnly: true });
  });
  const card = async () => {
    const events = [];
    const run = { plan: { ctx: HOST }, gen: { sessionId: 's-plan' }, runPermMode: 'plan', send: (e) => events.push(e) };
    armPermGate(run);
    const t0 = Date.now();
    const p = run.permGate.canUseTool('Write', { file_path: 'a.txt', content: 'x' }, { signal: new AbortController().signal, toolUseID: 'tu', decisionReason: 'plan mode', decisionReasonType: 'mode' });
    let req;
    while (!(req = events.find((e) => e.type === 'perm_request'))) { assert.ok(Date.now() - t0 < 1000, '卡没有及时出来'); await sleep(5); }
    const locked = Q.pendingQuestions.get(req.qid).userOnly === true;
    Q.pendingQuestions.get(req.qid).settle({ decision: 'once' });
    await p;
    return { req, locked };
  };
  let r = await card();
  assert.deepEqual([r.req.planMode, r.req.userOnly, r.req.canAlways, r.locked], [true, true, false, true]);
  strictOn = false;
  r = await card();
  assert.deepEqual([r.req.planMode, 'userOnly' in r.req, r.locked], [true, false, false]);
  assert.equal(hit, 0, '普通策略在计划模式里一次都不问');
  await kernel.setEnabled(id, false);
});

test('审批策略：前面已经表态，只接着问声明过 userOnly 的——没声明的（可能正转去别处等人点）不再等', async () => {
  const asked = [];
  let first, own;
  const reg = { agents: ['claude', 'agy'] };
  const id = await addPlugin((ctx) => {
    ctx.claude.permission(() => { asked.push('first'); return first; }, reg);
    ctx.claude.permission(() => { asked.push('slow'); return first ? new Promise(() => {}) : 'deny'; }, reg);
    ctx.claude.permission(() => { asked.push('own'); return own; }, { ...reg, userOnly: true });
  });
  const claude = () => CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: {} });
  const agy = () => CT.agyPluginPermission(turnOf(HOST), { tool: 'run_command', input: {} });
  for (const run of [claude, agy]) {
    for (const v of ['allow', 'ask']) {
      first = v; own = undefined; asked.length = 0;
      assert.equal((await run()).behavior, v);
      assert.deepEqual(asked, ['first', 'own']);
      own = { ask: true, userOnly: true };
      assert.equal((await run()).userOnly, true, '先表态的压不过「要用户本人批」');
    }
    first = undefined; asked.length = 0;
    assert.equal((await run()).behavior, 'deny');
    assert.deepEqual(asked, ['first', 'slow'], '前面没人表态时照旧逐个问');
  }
  await kernel.setEnabled(id, false);
});

test('审批策略 × 设置里关着「敏感操作须本人批准」：不区分——userOnly 当普通 ask、第一个表态的定结果、计划模式不来问', async () => {
  const { setClaudeSettings } = await import('../runtime/claude-settings.mjs');
  const open = { ...HOST, dataDir: mkdtempSync(path.join(tmp, 'sw-')) };
  setClaudeSettings(open, { userOnlyCards: false });
  const asked = [];
  let plan = [];
  const id = await addPlugin((ctx) => {
    for (const i of [0, 1]) ctx.claude.permission(() => { asked.push(i); return plan[i]; }, { agents: ['claude', 'agy'], userOnly: true });
  });
  const uo = { ask: true, message: '本人来', userOnly: true };
  for (const run of [(x) => CT.pluginPermission(turnOf(open), { tool: 'Bash', input: {}, ...x }), () => CT.agyPluginPermission(turnOf(open), { tool: 'run_command', input: {} })]) {
    plan = [uo]; asked.length = 0;
    const r = await run();
    assert.deepEqual([r.behavior, r.message, 'userOnly' in r, asked], ['ask', '本人来', false, [0]]);
    plan = ['allow', uo];
    assert.equal((await run()).behavior, 'allow');
  }
  asked.length = 0;
  assert.equal(await CT.pluginPermission(turnOf(open), { tool: 'Bash', input: {}, planMode: true }), null);
  assert.deepEqual(asked, []);
  await kernel.setEnabled(id, false);
});

test('审批策略：没声明 userOnly 却回了它，平常模式照样生效并提醒一次作者；声明写错类型不算', async () => {
  const warned = [];
  const id = await addPlugin((ctx) => {
    ctx.warn = (m) => warned.push(m);
    ctx.claude.permission(() => ({ ask: true, userOnly: true }));
    ctx.claude.permission(() => ({ ask: true, userOnly: true }), { userOnly: 'yes' });
  });
  const old = console.error, oldWarn = console.warn;
  console.error = (...a) => warned.push(a.join(' ')); console.warn = (...a) => warned.push(a.join(' '));
  try {
    for (let i = 0; i < 3; i++) assert.equal((await CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: {} })).userOnly, true);
    assert.equal(await CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: {}, planMode: true }), null);
  } finally { console.error = old; console.warn = oldWarn; }
  assert.equal(warned.filter((m) => /userOnly: true/.test(m)).length, 1);
  await kernel.setEnabled(id, false);
});

test('审批策略：用户停止之后不再问后面的策略，按取消收', async () => {
  const asked = [];
  const ac = new AbortController();
  const id = await addPlugin((ctx) => {
    ctx.claude.permission(async () => { asked.push(1); await sleep(300); return 'allow'; });
    ctx.claude.permission(async () => { asked.push(2); await sleep(300); return 'allow'; });
  });
  setTimeout(() => ac.abort(), 30);
  const t0 = Date.now();
  const r = await CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: {}, signal: ac.signal });
  assert.ok(Date.now() - t0 < 250);
  assert.deepEqual(asked, [1]);
  assert.equal(r.behavior, 'deny');
  assert.equal((await CT.pluginPermission(turnOf(HOST), { tool: 'Bash', input: {}, signal: ac.signal })).behavior, 'deny');
  assert.deepEqual(asked, [1], '已经停了就一条都不问');
  await kernel.setEnabled(id, false);
});

test('消息改写：依次叠、附件追加；每轮参数：合并、坏 env 跳过、子 agent 校验', async () => {
  const id = await addPlugin((ctx) => {
    ctx.claude.input(({ message }) => ({ message: message.replace('机密', '***') }));
    ctx.claude.input(() => ({ prepend: '[来自插件]', attachments: ['/tmp/a.png'] }));
    ctx.claude.options(() => ({ model: 'claude-opus-5-5', env: { MY_FLAG: '1', ANTHROPIC_API_KEY: 'x', HTTPS_PROXY: 'y' }, append: '多说一句', agents: { reviewer: { description: '审代码', prompt: '你是审稿人' }, Bad: { description: 'x', prompt: 'y' } } }));
    ctx.claude.options(() => ({ effort: 'high', settings: { foo: 1 }, additionalDirectories: ['D:/kb'] }), { who: 'all' });
  });
  const r = await CT.pluginInput(turnOf(HOST), { message: '这是机密', attachments: ['/tmp/b.txt'] });
  assert.equal(r.message, '[来自插件]\n\n这是***');
  assert.deepEqual(r.attachments, ['/tmp/b.txt', '/tmp/a.png']);
  assert.equal(r.changed, true);

  const o = await CT.pluginOptions(turnOf(HOST));
  assert.equal(o.model, 'claude-opus-5-5');
  assert.equal(o.effort, 'high');
  assert.deepEqual(o.env, { MY_FLAG: '1' });
  assert.deepEqual(Object.keys(o.agents), ['reviewer']);
  assert.deepEqual(o.additionalDirectories, ['D:/kb']);
  assert.deepEqual(o.append, ['多说一句']);
  assert.deepEqual(o.settings, { foo: 1 });
  // 插件沙箱只拿到 who:'all' 的那份
  const os2 = await CT.pluginOptions(turnOf(SANDBOX));
  assert.equal(os2.model, undefined);
  assert.equal(os2.effort, 'high');
  await kernel.setEnabled(id, false);
});

test('工具 agents 与卡片：只给 dimensio 的不进 Claude；ctx.tools.add 两边都给；render card 结果带标记', async () => {
  const id = await addPlugin((ctx) => {
    ctx.claude.tool({ name: 'only_claude', handler: () => 'c' });
    ctx.claude.tool({ name: 'only_dim', agents: ['dimensio'], access: 'read', handler: () => 'd' });
    ctx.tools.add({ name: 'both', description: '查天气', params: { city: { type: 'string', required: true } }, handler: ({ city }, turn) => ({ card: { title: city + ' 晴', fields: [{ label: '温度', value: '23°' }], image: 'javascript:alert(1)' } }) });
    ctx.claude.prompt('给 dimensio 的说明', { agents: ['dimensio'] });
  });
  // 六期起 Codex 也收插件工具；不认识的 agent 名照旧拒
  assert.throws(() => kernel.contextOf(id).tools.add({ name: 'x', agents: ['gemini'], handler: () => 1 }), /不认识/);
  const plug = CT.pluginClaudeTurn(turnOf(HOST));
  const key = CT.serverKeyOf(id);
  assert.ok(plug.mcpServers[key]);
  assert.ok(!plug.prompt.includes('给 dimensio 的说明'));
  const dim = dimensioContributions(turnOf(HOST));
  assert.deepEqual(dim.tools.map((t) => t.spec.name).sort(), ['both', 'only_dim']);
  assert.deepEqual(dim.prompts, ['给 dimensio 的说明']);

  const res = CT.toResult({ card: { title: '上海 晴', fields: [{ label: '温度', value: '23°' }], image: 'javascript:alert(1)' } });
  assert.equal(res.content[0].text, '上海 晴\n温度：23°');
  assert.ok(res.content[1].text.startsWith(CT.CARD_MARK));
  assert.equal(JSON.parse(res.content[1].text.slice(CT.CARD_MARK.length)).image, '', '只收 http(s) 与站内地址');
  await kernel.setEnabled(id, false);
});

test('MCP 端点：实例凭据才认；列出 dimensio 工具并能调用（只读带 readOnlyHint）', async () => {
  const id = await addPlugin((ctx) => {
    ctx.tools.add({ name: 'weather', access: 'read', params: { city: { type: 'string', required: true } }, handler: ({ city }, turn) => `${city}:${turn.agent}:${turn.ctx.kind}` });
  });
  const call = (body, tok) => fetch(base + AGENT_MCP_PATH, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) });
  assert.equal((await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  const tok = ensureHostSecret();
  const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, tok);
  assert.equal(init.status, 200);
  const list = await (await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, tok)).json();
  const t = list.result.tools.find((x) => x.name === `${id.replace(/-/g, '_')}__weather`);
  assert.ok(t, JSON.stringify(list).slice(0, 300));
  assert.equal(t.annotations.readOnlyHint, true);
  const out = await (await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: t.name, arguments: { city: '杭州' } } }, tok)).json();
  assert.equal(out.result.content[0].text, '杭州:dimensio:admin');
  // dimensio 回合回报 → 插件事件
  const got = [];
  const id2 = await addPlugin((ctx) => { ctx.events.on('turn.end', (p) => got.push(p)); });
  const ev = await fetch(base + '/agent/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify({ event: 'turn.end', payload: { sessionId: 'd1', ok: true, agent: 'claude' } }) });
  assert.equal(ev.status, 200);
  await sleep(20);
  assert.equal(got[0].agent, 'dimensio', '来源不由回报方说了算');
  assert.equal(got[0].owner.kind, 'admin');
  await kernel.setEnabled(id, false);
  await kernel.setEnabled(id2, false);
});

test('dimensio 的 notify 事件落到实例主人名下的推送（手机 App 轮询的 pushes）；空正文拒、没凭据 401', async () => {
  const { recentPushes } = await import('../runtime/push-notices.mjs');
  const post = (body, tok) => fetch(base + '/agent/events', { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post({ event: 'notify', payload: { message: 'x' } })).status, 401);
  const tok = ensureHostSecret();
  assert.equal((await post({ event: 'notify', payload: { message: '  ' } }, tok)).status, 400);
  const before = recentPushes('admin').length;
  const r = await post({ event: 'notify', payload: { title: 'dimensio · 在等你批准', message: '「修登录」在等你批准（Bash）', sessionId: 'dim-1' } }, tok);
  assert.equal(r.status, 200);
  const list = recentPushes('admin');
  assert.equal(list.length, before + 1);
  assert.equal(list.at(-1).message, '「修登录」在等你批准（Bash）');
  assert.equal(list.at(-1).sessionId, null, 'dimensio 的会话 id 不冒充 Claude 会话');
});

test('dimensio 的 session.state（协作在跑表）：只认 dimensio 实例；不进插件事件', async () => {
  const tok = ensureHostSecret();
  const post = (headers) => fetch(base + '/agent/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok, ...headers }, body: JSON.stringify({ event: 'session.state', payload: { sessionId: 'dim-9', running: true } }) });
  assert.equal((await post({})).status, 403, '没说自己是 dimensio 的不收');
  const r = await post({ 'x-bridge-agent': 'dimensio' });
  assert.equal(r.status, 200);
  assert.equal(typeof (await r.json()).ok, 'boolean');
});

test('dimensio 的 memory.write（共用记忆回执，第 5 期 M1）：只认 dimensio 实例；记到实例主人名下、只收协作记忆目录里的；格式不对 400', async () => {
  const M = await import('../collab/memory/index.mjs');
  const { contextFor } = await import('../runtime/identity.mjs');
  const { setCollabSpace } = await import('../collab/service.mjs');
  const { _setPluginStoreFile } = await import('../collab/spaces.mjs');
  const work = mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-api4-mem-'));   // 工作目录不放在数据根下（记忆目录不许落在数据目录里）
  let clock = Date.parse('2026-12-06T10:00:00Z');
  M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
  _setPluginStoreFile(path.join(work, 'no-plugin.json'));
  try {
    const actx = contextFor({ kind: 'admin' });
    const space = path.join(work, 'space');
    mkdirSync(space, { recursive: true });
    setCollabSpace(actx, { path: space, on: true });
    const info = M.memoryForSync(actx, space);
    M.ensureMemoryDir(info, actx);
    await new Promise((r) => setTimeout(r, 20));
    await M._tickJournal();   // 等这个目录的初始扫描做完
    writeFileSync(path.join(info.dir, 'dim.md'), '---\nname: dim\n---\ndimensio 写的\n');
    writeFileSync(path.join(info.dir, 'dim2.md'), '---\nname: dim2\n---\ndimensio 写的第二篇\n');
    const tok = ensureHostSecret();
    const post = (payload, headers = {}) => fetch(base + '/agent/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok, ...headers }, body: JSON.stringify({ event: 'memory.write', payload }) });
    const files = [path.join(info.dir, 'dim.md'), path.join(work, 'elsewhere.md')];
    assert.equal((await post({ sessionId: 'dim-sess-01', files })).status, 403, '没说自己是 dimensio 的不收');
    // 审查 R3：带这一轮的来源（user / session / auto）；不认识的值当没给
    const r = await post({ sessionId: 'dim-sess-01', files, origin: 'session' }, { 'x-bridge-agent': 'dimensio' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, noted: 1 }, '只收协作记忆目录里的那一篇');
    assert.equal((await post({ sessionId: 'dim-sess-02', files: [path.join(info.dir, 'dim2.md')], origin: 'evil' }, { 'x-bridge-agent': 'dimensio' })).status, 200);
    assert.equal((await post({ sessionId: 'dim-sess-01', files: [] }, { 'x-bridge-agent': 'dimensio' })).status, 400);
    assert.equal((await post({ sessionId: 'dim-sess-01', files: 'x' }, { 'x-bridge-agent': 'dimensio' })).status, 400);
    clock += 5000;
    await M._tickJournal();
    const e = (await M.memoryLog(actx, space, { file: 'dim.md' })).entries[0];
    assert.deepEqual([e.by, e.session, e.via, e.op, e.origin], ['dimensio', 'dimensio:dim-sess-01', 'event', 'create', 'session']);
    const e2 = (await M.memoryLog(actx, space, { file: 'dim2.md' })).entries[0];
    assert.equal(e2.by, 'dimensio');
    assert.equal(e2.origin, undefined, '不认识的来源当没给');
  } finally {
    try { await M._tickJournal(); M.flushLedgersNow(); } catch {}
    await M._resetMemory();
    try { rmSync(work, { recursive: true, force: true }); } catch {}
  }
});

test('memory.write 的形状（复核三）：轮末回执只收路径字符串；即时回执（live）另认 { path, at }，只取这两个字段、at 不合理丢掉字段；上限照旧', async () => {
  const { memoryWriteFiles } = await import('./agent-mcp.mjs');
  const now = Date.parse('2026-12-06T10:00:00Z');
  const a = path.join(os.tmpdir(), 'm', 'a.md');
  // 老形状：照旧；对象形状在轮末回执里一律不收（老 harness 不会发对象）
  assert.deepEqual(memoryWriteFiles({ files: [a, '', 5, { path: a, at: now }] }, now), { live: false, files: [a] });
  // 即时回执：at 原样透传；多余字段丢掉；不合理的 at（字符串、小数、早于 2020、比现在晚一分钟以上、NaN）丢掉字段、路径照收
  const bad = [String(now), now + 0.5, Date.UTC(2019, 11, 31), now + 61_000, NaN, -1, null];
  const r = memoryWriteFiles({ live: true, files: [{ path: a, at: now - 30, evil: 'x' }, ...bad.map((at) => ({ path: a, at })), a, { path: '' }, { at: now }, 'x'.repeat(1025)] }, now);
  assert.equal(r.live, true);
  assert.deepEqual(r.files, [{ path: a, at: now - 30 }, ...bad.map(() => ({ path: a })), a]);
  assert.deepEqual(memoryWriteFiles({ live: true, files: [{ path: a, at: now + 59_000 }] }, now).files, [{ path: a, at: now + 59_000 }], '一分钟内的时钟差照收');
  // live 只认 true
  assert.equal(memoryWriteFiles({ live: 'true', files: [{ path: a, at: now }] }, now).files.length, 0);
  // 上限：最多 200 项
  assert.equal(memoryWriteFiles({ live: true, files: Array.from({ length: 300 }, (_, i) => ({ path: a + i, at: now })) }, now).files.length, 200);
});

test('dimensio 的即时回执（memory.write live，复核三）：记成 via tool、内容哈希对得上就确定；老 bridge 形状（字符串）照旧 via event', async () => {
  const M = await import('../collab/memory/index.mjs');
  const { contextFor } = await import('../runtime/identity.mjs');
  const { setCollabSpace } = await import('../collab/service.mjs');
  const { _setPluginStoreFile } = await import('../collab/spaces.mjs');
  const work = mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-api4-live-'));
  let clock = Date.parse('2026-12-06T10:00:00Z');
  M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
  _setPluginStoreFile(path.join(work, 'no-plugin.json'));
  try {
    const actx = contextFor({ kind: 'admin' });
    const space = path.join(work, 'space');
    mkdirSync(space, { recursive: true });
    setCollabSpace(actx, { path: space, on: true });
    const info = M.memoryForSync(actx, space);
    M.ensureMemoryDir(info, actx);
    await new Promise((r) => setTimeout(r, 20));
    await M._tickJournal();
    const tok = ensureHostSecret();
    const post = (payload) => fetch(base + '/agent/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok, 'x-bridge-agent': 'dimensio' }, body: JSON.stringify({ event: 'memory.write', payload }) });
    const live = path.join(info.dir, 'live.md');
    const old = path.join(info.dir, 'old.md');
    writeFileSync(live, '---\nname: live\n---\n即时报的\n');
    const r = await post({ sessionId: 'dim-sess-live', files: [{ path: live, at: clock }, { path: path.join(work, 'elsewhere.md'), at: clock }], origin: 'user', live: true });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, noted: 1, live: true });
    writeFileSync(old, '---\nname: old\n---\n轮末报的\n');
    assert.equal((await post({ sessionId: 'dim-sess-old', files: [old] })).status, 200);
    // 即时回执里时刻不合理的那一项：路径照收，但降为参考（via event，不确定）——不能因为没有时刻反而按「现在」算、成了最可信的
    const loose = path.join(info.dir, 'loose.md');
    writeFileSync(loose, '---\nname: loose\n---\n时刻不合理的\n');
    const rl = await post({ sessionId: 'dim-sess-loose', files: [{ path: loose, at: 12 }], origin: 'user', live: true });
    assert.deepEqual(await rl.json(), { ok: true, noted: 1, live: true });
    // 即时回执里一个能用的路径都没有 → 400（harness 据此算没送到，轮末补报）
    assert.equal((await post({ sessionId: 'dim-sess-live', files: [{ path: '' }], live: true })).status, 400);
    clock += 5000;
    await M._tickJournal();
    const e = (await M.memoryLog(actx, space, { file: 'live.md' })).entries[0];
    assert.deepEqual([e.by, e.session, e.via, e.origin], ['dimensio', 'dimensio:dim-sess-live', 'tool', 'user']);
    assert.equal(e.sure, true, '哈希对得上：确定');
    const o = (await M.memoryLog(actx, space, { file: 'old.md' })).entries[0];
    assert.deepEqual([o.by, o.via], ['dimensio', 'event']);
    const l = (await M.memoryLog(actx, space, { file: 'loose.md' })).entries[0];
    assert.deepEqual([l.by, l.via, l.sure], ['dimensio', 'event', false], '时刻不合理的即时回执只当参考');
    // 轮末回执确不确定归内核定（这棵树上的旧规则下只有它一家报时也算确定，新规则下永远不确定）：这里只看来源
  } finally {
    try { await M._tickJournal(); M.flushLedgersNow(); } catch {}
    await M._resetMemory();
    try { rmSync(work, { recursive: true, force: true }); } catch {}
  }
});

test('ctx.net：proxy / fetch 时限', async () => {
  let c;
  await addPlugin((ctx) => { c = ctx; });
  assert.equal(typeof c.net.proxy(), 'string');
  const slow = http.createServer((req, res) => setTimeout(() => res.end('late'), 2000));
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  await assert.rejects(c.net.fetch('http://127.0.0.1:' + slow.address().port, { timeoutMs: 1000 }), /abort|timeout/i);
  slow.close();
});

test('ctx.oauth：start 跳转带 PKCE，callback 换令牌加密存，token 快过期自动刷新', async () => {
  const seen = [];
  const prov = http.createServer(async (req, res) => {
    let b = ''; for await (const ch of req) b += ch;
    const q = new URLSearchParams(b);
    seen.push(Object.fromEntries(q));
    res.setHeader('content-type', 'application/json');
    if (q.get('grant_type') === 'authorization_code') res.end(JSON.stringify({ access_token: 'A1', refresh_token: 'R1', expires_in: 30 }));
    else res.end(JSON.stringify({ access_token: 'A2', expires_in: 3600 }));
  });
  await new Promise((r) => prov.listen(0, '127.0.0.1', r));
  const pb = 'http://127.0.0.1:' + prov.address().port;
  let cl;
  const id = await addPlugin((ctx) => { cl = ctx.oauth.client('svc', { authorizeUrl: pb + '/auth', tokenUrl: pb + '/token', clientId: 'cid', scopes: ['a', 'b'], redirectOrigin: base }); });
  assert.equal(cl.status().connected, false);
  assert.equal(cl.redirectUri(), base + `/api/plugin-oauth/${id}/svc/callback`);
  const start = cl.startUrl(base);
  const r1 = await fetch(start, { redirect: 'manual' });
  assert.equal(r1.status, 302);
  const loc = new URL(r1.headers.get('location'));
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(loc.searchParams.get('scope'), 'a b');
  assert.equal((await fetch(start, { redirect: 'manual' })).status, 400, '启动链接只能用一次');
  const cb = await fetch(base + `/api/plugin-oauth/${id}/svc/callback?code=C1&state=` + loc.searchParams.get('state'));
  assert.equal(cb.status, 200);
  assert.equal(seen[0].code, 'C1');
  assert.ok(seen[0].code_verifier);
  assert.equal(cl.status().connected, true);
  // expires_in 30 秒 < 60 秒余量：取令牌时自动刷新
  assert.equal(await cl.token(), 'A2');
  assert.equal(seen[1].grant_type, 'refresh_token');
  assert.equal(seen[1].refresh_token, 'R1');
  cl.logout();
  assert.equal(cl.status().connected, false);
  prov.close();
  await kernel.setEnabled(id, false);
});

test('模型请求中间件：依次改、only own 只管自己的服务、出错不改', async () => {
  const id = await addPlugin((ctx) => {
    ctx.models.middleware(({ body }) => ({ ...body, temperature: 0.1 }));
    ctx.models.middleware(({ body }) => ({ ...body, mine: true }), { only: 'own' });
    ctx.models.middleware(() => { throw new Error('炸'); });
  });
  const out = await MS.applyModelMiddleware({ provider: { id: 'p-1', plugin: { id } }, model: { id: 'm' }, owner: 'admin', body: { a: 1 } });
  assert.deepEqual(out, { a: 1, temperature: 0.1, mine: true });
  const other = await MS.applyModelMiddleware({ provider: { id: 'p-2' }, model: { id: 'm' }, owner: 'admin', body: { a: 1 } });
  assert.deepEqual(other, { a: 1, temperature: 0.1 });
  await kernel.setEnabled(id, false);
  assert.equal(MS.hasModelMiddleware(), false, '停用后撤掉');
});

test('本机模型插件要的核心能力（12-04）：agents() 列上 codex、能力名、停用原因传到 onDispose', async () => {
  const { PLUGIN_FEATURES } = await import('./engines.mjs');
  for (const f of ['dispose.reason', 'models.codex', 'models.agentHeader', 'models.local', 'models.takeover']) assert.ok(PLUGIN_FEATURES.includes(f), f);
  let agents = null, has = null;
  const reasons = [];
  const id = await addPlugin((ctx) => {
    agents = ctx.models.agents();
    has = ctx.has('models.codex');
    ctx.onDispose((...args) => reasons.push(args.length ? 'arg' : ctx.disposeReason));
  });
  assert.deepEqual(agents.map((a) => a.id), ['claude', 'dimensio', 'codex', 'agy']);   // 9.73 起 Antigravity 也能接外接模型
  assert.equal(agents.find((a) => a.id === 'agy').label, 'Antigravity');
  assert.equal(agents.find((a) => a.id === 'codex').label, 'Codex');
  assert.equal(typeof agents.find((a) => a.id === 'codex').available, 'boolean');
  assert.equal(has, true);
  await kernel.setEnabled(id, false);
  assert.deepEqual(reasons, ['disable']);
});
