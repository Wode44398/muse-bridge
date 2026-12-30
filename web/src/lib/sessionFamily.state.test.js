// sessionFamily.svelte.js 的跨 agent 部分（12-06）：链接记下是哪一家、自动开的别家会话给「已开始」卡、
// 会话 id 晚到时由总线 family 事件补上、工具行目标的解析、侧栏用的 /api/collab/family 只在挂着时拉、
// 以及 Claude ⇄ Claude 的旧口子（childByTitle / resolveSessionRef）不被别家的链接带歪。
// 做法同 devices.state.test.js：用 svelte 编译器把真的模块编成客户端模块，依赖换成桩。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SV = {
  'svelte': pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href,
  'svelte/internal/client': pathToFileURL(join(svelteRoot, 'src', 'internal', 'client', 'index.js')).href,
  'svelte/internal/disclose-version': pathToFileURL(join(svelteRoot, 'src', 'internal', 'disclose-version.js')).href,
  'svelte/internal/flags/legacy': pathToFileURL(join(svelteRoot, 'src', 'internal', 'flags', 'legacy.js')).href,
};
const fixImports = (code) => code.replace(/from\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, s) => (SV[s] ? `from '${SV[s]}'` : m));

const STUBS = {
  'api.js': `export const calls = []; export const reply = { status: 0, links: [] };
    export const api = {
      async get(u) { calls.push(u); if (reply.status) { const e = new Error('HTTP ' + reply.status); e.status = reply.status; throw e; } return u.startsWith('/api/collab/family') ? { links: reply.links, inbox: {} } : { items: [] }; },
      async post() { return {}; }, async answer() { return {}; }, async stop() { return {}; } };`,
  'bus.js': `export const fns = []; export const busOn = (fn) => { fns.push(fn); return () => {}; };`,
  'state.svelte.js': `export const session = { id: 'P' }; export const ui = { screen: 'claude' }; export const screenOn = () => true;`,
  'permissions.svelte.js': `export const isProjectView = () => false;`,
  'i18n.js': `export const t = (s) => s;`,
};

const dir = mkdtempSync(join(tmpdir(), 'session-family-state-test-'));
test.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
for (const [f, src] of Object.entries(STUBS)) writeFileSync(join(dir, f), src);
// 纯函数的子模块原样拷过去（相对路径不变）
for (const rel of ['sessionFamily/targets.js', 'sessionFamily/envelopes.js', 'collab/envelope.js', 'collab/agents.js']) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), readFileSync(join(here, rel), 'utf8'));
}
const { compileModule } = await import(pathToFileURL(join(svelteRoot, 'src', 'compiler', 'index.js')).href);
const out = compileModule(readFileSync(join(here, 'sessionFamily.svelte.js'), 'utf8'), { filename: 'sessionFamily.svelte.js', generate: 'client' }).js.code;
writeFileSync(join(dir, 'sessionFamily.svelte.js'), fixImports(out));
const m = await import(pathToFileURL(join(dir, 'sessionFamily.svelte.js')).href);
const apiStub = await import(pathToFileURL(join(dir, 'api.js')).href);
const busStub = await import(pathToFileURL(join(dir, 'bus.js')).href);
const emit = (ev) => { for (const fn of busStub.fns) fn(ev); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 侧栏的会话列表：只有 Claude 自己的会话
m.setSessionSource(() => [{ id: 'P', title: '父会话' }, { id: 'C1', title: '拆接口', spawnedBy: 'P' }]);

test('Claude ⇄ Claude：family_link 不带 agent，工具行照旧按标题 / name 在本页找到', () => {
  m.noteFamilyLink({ type: 'family_link', child: 'C2', title: '写测试', name: 'tests', parent: 'P', toolUseId: 'tu-c' });
  assert.equal(m.childByTitle('', '写测试'), 'C2');
  assert.equal(m.resolveSessionRef('P', 'tests'), 'C2');
  assert.deepEqual(m.sessionTarget('P', { title: '写测试' }), { agent: 'claude', id: 'C2' });
  assert.deepEqual(m.sessionTarget('P', { to: 'tests' }), { agent: 'claude', id: 'C2' });
  assert.deepEqual(m.sessionTarget('P', { title: '拆接口' }), { agent: 'claude', id: 'C1' });
  assert.equal(m.autoStartForTool('tu-c'), null);
});

test('自动开的别家会话：给「已开始」卡；Claude 的旧口子找不到它，新口子按调用号或带着 agent 找到', () => {
  m.noteFamilyLink({ type: 'family_link', child: 'agy-1', title: '录演示', name: 'demo', parent: 'P', agent: 'agy', auto: true, toolUseId: 'tu-a' });
  assert.deepEqual(m.autoStartForTool('tu-a'), { id: 'peer:tu-a', kind: 'peer', status: 'started', child: 'agy-1', title: '录演示', agent: 'agy', toolUseId: 'tu-a' });
  assert.equal(m.childByTitle('', '录演示'), '');
  assert.equal(m.resolveSessionRef('P', 'demo'), '');
  assert.deepEqual(m.sessionTarget('P', { title: '录演示' }, 'tu-a'), { agent: 'agy', id: 'agy-1' });
  assert.deepEqual(m.sessionTarget('P', { title: '录演示', agent: 'agy' }), { agent: 'agy', id: 'agy-1' });
  // 按标题回退只在同一家里找：没写 agent 的只认 Claude 的会话，写了别家只认那一家的
  assert.equal(m.sessionTarget('P', { title: '录演示' }), null);
  assert.equal(m.sessionTarget('P', { title: '录演示', agent: 'codex' }), null);
  assert.deepEqual(m.sessionTarget('P', { to: 'demo' }), { agent: 'agy', id: 'agy-1' });
  assert.equal(m.sessionTitle('agy-1'), '录演示');
});

test('会话 id 晚到：先显示「正在开始…」，总线 family 事件补上 id 后变「已开始」', () => {
  m.noteFamilyLink({ type: 'family_link', title: '审接口', name: '', parent: 'P', agent: 'codex', auto: true, toolUseId: 'tu-x' });
  assert.equal(m.autoStartForTool('tu-x').status, 'starting');
  emit({ type: 'family', sessionId: 'P', child: 'codex-1', title: '审接口', agent: 'codex' });
  const card = m.autoStartForTool('tu-x');
  assert.equal(card.status, 'started');
  assert.equal(card.child, 'codex-1');
  // 同一帧重放（attach）不会多出一条
  m.noteFamilyLink({ type: 'family_link', child: 'codex-1', title: '审接口', parent: 'P', agent: 'codex', auto: true, toolUseId: 'tu-x' });
  assert.equal(m.autoStartForTool('tu-x').child, 'codex-1');
});

test('竞态：总线事件先到、family_link 帧后到——帧上的调用号与 auto 并进同一条，卡照样出', () => {
  emit({ type: 'family', sessionId: 'R1', child: 'agy-r1', title: '先到', agent: 'agy' });
  assert.equal(m.autoStartForTool('tu-r1'), null);
  m.noteFamilyLink({ type: 'family_link', child: 'agy-r1', title: '先到', name: 'r1', parent: 'R1', agent: 'agy', auto: true, toolUseId: 'tu-r1' });
  const card = m.autoStartForTool('tu-r1');
  assert.equal(card && card.status, 'started');
  assert.equal(card.child, 'agy-r1');
  assert.deepEqual(m.sessionTarget('R1', { to: 'r1' }), { agent: 'agy', id: 'agy-r1' });
});

test('竞态：帧先到（id 还没有）、新服务端的总线事件带调用号——按调用号精确补', () => {
  m.noteFamilyLink({ type: 'family_link', title: '同名', parent: 'R2', agent: 'agy', auto: true, toolUseId: 'tu-a2' });
  m.noteFamilyLink({ type: 'family_link', title: '同名', parent: 'R2', agent: 'agy', auto: true, toolUseId: 'tu-b2' });
  emit({ type: 'family', sessionId: 'R2', child: 'agy-b2', title: '同名', agent: 'agy', toolUseId: 'tu-b2' });
  emit({ type: 'family', sessionId: 'R2', child: 'agy-a2', title: '同名', agent: 'agy', toolUseId: 'tu-a2' });
  assert.equal(m.autoStartForTool('tu-a2').child, 'agy-a2');
  assert.equal(m.autoStartForTool('tu-b2').child, 'agy-b2');
});

test('竞态：老服务端（总线事件不带调用号）、同一轮两条同标题——不猜，等帧补；帧到了各归各的', () => {
  m.noteFamilyLink({ type: 'family_link', title: '同名', parent: 'R3', agent: 'agy', auto: true, toolUseId: 'tu-a3' });
  m.noteFamilyLink({ type: 'family_link', title: '同名', parent: 'R3', agent: 'agy', auto: true, toolUseId: 'tu-b3' });
  emit({ type: 'family', sessionId: 'R3', child: 'agy-b3', title: '同名', agent: 'agy' });
  assert.equal(m.autoStartForTool('tu-a3').status, 'starting');
  assert.equal(m.autoStartForTool('tu-b3').status, 'starting');
  m.noteFamilyLink({ type: 'family_link', child: 'agy-b3', title: '同名', parent: 'R3', agent: 'agy', auto: true, toolUseId: 'tu-b3' });
  emit({ type: 'family', sessionId: 'R3', child: 'agy-a3', title: '同名', agent: 'agy' });
  assert.equal(m.autoStartForTool('tu-b3').child, 'agy-b3');
  assert.equal(m.autoStartForTool('tu-a3').child, 'agy-a3');
  m.noteFamilyLink({ type: 'family_link', child: 'agy-a3', title: '同名', parent: 'R3', agent: 'agy', auto: true, toolUseId: 'tu-a3' });
  assert.equal(m.autoStartForTool('tu-a3').child, 'agy-a3');
  assert.equal(m.autoStartForTool('tu-b3').child, 'agy-b3');
});

test('竞态：老服务端、只有一条同标题的 pending——按标题补上', () => {
  m.noteFamilyLink({ type: 'family_link', title: '独一份', parent: 'R4', agent: 'codex', auto: true, toolUseId: 'tu-r4' });
  emit({ type: 'family', sessionId: 'R4', child: 'codex-r4', title: '独一份', agent: 'codex' });
  assert.equal(m.autoStartForTool('tu-r4').child, 'codex-r4');
});

test('带卡片台账号的那种照旧走卡片（不另给「已开始」卡）', () => {
  m.noteFamilyLink({ type: 'family_link', child: 'C5', title: 'X', parent: 'P', auto: true, task: 'task_0000000a', toolUseId: 'tu-t' });
  assert.equal(m.autoStartForTool('tu-t'), null);
  assert.equal(m.collab.proposals.task_0000000a.status, 'started');
});

test('工具行目标：四家前缀可点、工作组与调用号只显示', () => {
  assert.deepEqual(m.sessionTarget('P', { to: 'agy:abc' }), { agent: 'agy', id: 'abc' });
  assert.deepEqual(m.sessionTarget('P', { to: 'dimensio:s9' }), { agent: 'dimensio', id: 's9' });
  assert.deepEqual(m.sessionTarget('P', { to: 'claude:C1' }), { agent: 'claude', id: 'C1' });
  assert.deepEqual(m.sessionTarget('P', { to: 'grp_0a1b2c3d' }), { group: 'grp_0a1b2c3d' });
  assert.deepEqual(m.sessionTarget('P', { to: 'call_0a1b2c3d' }), { call: 'call_0a1b2c3d' });
  assert.deepEqual(m.sessionTarget('C1', { to: 'parent' }), { agent: 'claude', id: 'P' });
  assert.equal(m.sessionTarget('P', { to: 'nobody' }), null);
  assert.equal(m.sessionTarget('P', null), null);
});

test('侧栏的别家父子关系：挂着时才拉；带 agent 的 family 事件去抖重拉；重开历史后工具行靠它找到别家会话', async () => {
  apiStub.reply.links = [{ id: 'agy-7', agent: 'agy', parent: 'P', parentAgent: 'claude', title: '旧任务', name: 'old', at: 1 }];
  const famCalls = () => apiStub.calls.filter((u) => u === '/api/collab/family?agent=claude').length;
  emit({ type: 'family', sessionId: 'P', child: 'agy-1', agent: 'agy' });
  await sleep(450);
  assert.equal(famCalls(), 0);                       // 没人挂着：不拉
  const off = m.usePeerFamily();
  await sleep(10);
  assert.equal(famCalls(), 1);
  assert.equal(m.peerFamily.links.length, 1);
  assert.deepEqual(m.peerFamily.links[0], { child: 'agy-7', parent: 'P', agent: 'agy', parentAgent: 'claude', title: '旧任务', name: 'old', at: 1 });
  assert.deepEqual(m.sessionTarget('P', { title: '旧任务', agent: 'agy' }), { agent: 'agy', id: 'agy-7' });
  assert.equal(m.sessionTarget('P', { title: '旧任务' }), null);   // 没写 agent：不退到别家
  assert.deepEqual(m.sessionTarget('P', { to: 'old' }), { agent: 'agy', id: 'agy-7' });
  emit({ type: 'family', sessionId: 'P', child: 'C9' });   // Claude ⇄ Claude 的派生：不带 agent，不重拉
  await sleep(450);
  assert.equal(famCalls(), 1);
  emit({ type: 'family', sessionId: 'P', child: 'agy-8', title: 'Y', agent: 'agy' });
  emit({ type: 'family', sessionId: 'P', child: 'agy-9', title: 'Z', agent: 'agy' });
  await sleep(450);
  assert.equal(famCalls(), 2);                       // 两条合成一次
  off();
  emit({ type: 'family', sessionId: 'P', child: 'agy-10', agent: 'agy' });
  await sleep(450);
  assert.equal(famCalls(), 2);                       // 撤了就不再拉
});

test('重开历史：本轮流里没有这条链接，从 /api/collab/family 的链接按调用号复原「已开始」卡；老服务端没带就退成工具行', async () => {
  apiStub.reply.links = [
    { id: 'agy-h1', agent: 'agy', parent: 'H', parentAgent: 'claude', title: '历史任务', name: 'h1', at: 2, toolUseId: 'tu-h1', auto: true },
    { id: 'agy-h2', agent: 'agy', parent: 'H', parentAgent: 'claude', title: '用户点名开的', name: 'h2', at: 3, toolUseId: 'tu-h2' },
    { id: 'agy-h3', agent: 'agy', parent: 'H', parentAgent: 'claude', title: '老服务端', name: 'h3', at: 4 },
  ];
  const off = m.usePeerFamily();
  await sleep(10);
  assert.deepEqual(m.autoStartForTool('tu-h1'), { id: 'peer:tu-h1', kind: 'peer', status: 'started', child: 'agy-h1', title: '历史任务', agent: 'agy', toolUseId: 'tu-h1' });
  assert.equal(m.autoStartForTool('tu-h2'), null);            // 不是自动开的：照旧是工具行，但工具行按调用号能点
  assert.deepEqual(m.sessionTarget('H', { title: '用户点名开的' }, 'tu-h2'), { agent: 'agy', id: 'agy-h2' });
  assert.equal(m.autoStartForTool('tu-h3'), null);
  off();
});

test('移出会话树的 family 事件（gone）：不当成新增的链接记进来，侧栏照样重拉；已有的派出卡不受影响', async () => {
  // 侧栏没有的一条：gone 不能把它变成一条「刚派生」的链接，更不能拿它去补正在等 id 的卡
  m.noteFamilyLink({ type: 'family_link', title: '等 id', parent: 'G', agent: 'codex', auto: true, toolUseId: 'tu-g' });
  emit({ type: 'family', sessionId: 'G', child: 'codex-gone', title: '等 id', agent: 'codex', gone: true });
  assert.equal(m.autoStartForTool('tu-g').status, 'starting');
  assert.equal(m.sessionTarget('G', { title: '等 id', agent: 'codex' }), null);
  // 开出来过的：派出卡是对话里的历史，会话移出后照样点得开
  emit({ type: 'family', sessionId: 'P', child: 'codex-1', title: '审接口', agent: 'codex', gone: true });
  assert.equal(m.autoStartForTool('tu-x').child, 'codex-1');
  // 侧栏那份以服务端为准：挂着时重拉，那一条不见了
  apiStub.reply.links = [{ id: 'codex-old', agent: 'codex', parent: 'P', parentAgent: 'claude', title: '残留', name: '', at: 1 }];
  const off = m.usePeerFamily();
  await sleep(10);
  assert.equal(m.peerFamily.links.length, 1);
  apiStub.reply.links = [];
  emit({ type: 'family', sessionId: 'P', child: 'codex-old', title: '残留', agent: 'codex', gone: true });
  await sleep(450);
  assert.equal(m.peerFamily.links.length, 0);
  // 移出动作自己也能当场重拉（事件流断着时不靠它）
  apiStub.reply.links = [{ id: 'codex-b', agent: 'codex', parent: 'P', parentAgent: 'claude', title: 'B', name: '', at: 1 }];
  await m.reloadPeerFamily();
  assert.equal(m.peerFamily.links.length, 1);
  off();
});

test('拉别家链接被拒（404 / 临时的 401）：先不问；下一次 hello 清掉、重新拉', async () => {
  apiStub.reply.status = 401;
  const off = m.usePeerFamily();
  await sleep(10);
  assert.equal(m.peerFamily.links.length, 0);
  const famCalls = () => apiStub.calls.filter((u) => u.startsWith('/api/collab/family')).length;
  const n = famCalls();
  apiStub.reply.status = 0;
  emit({ type: 'family', sessionId: 'P', child: 'agy-11', agent: 'agy' });
  await sleep(450);
  assert.equal(famCalls(), n);                                // 关着：family 事件不触发
  emit({ type: 'hello', runs: [] });
  await sleep(450);
  assert.equal(famCalls(), n + 1);                            // hello 之后恢复
  assert.ok(m.peerFamily.links.length > 0);
  off();
});
