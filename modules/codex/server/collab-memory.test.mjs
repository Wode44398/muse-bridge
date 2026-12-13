// Codex 接上共用记忆（协作第 5 期 M4）：开场段（thread-setup 末尾）、每轮 bridge.memory、开工建目录、轮末写入回执
//（file_change 的增删改移、退到 fs 事件、认领的续跑轮）、记忆目录在工作目录外时并进 workspaceWrite 的可写根；
// 以及协作空间外一律不变（developerInstructions、additionalContext、sandboxPolicy、轮末行为）。
// 不起真 app-server：发消息那条路给本机实例的 runTurn 打桩，认领那条路用只有 adoptTurn 的假对象。记忆内核关掉监听、用假时钟；
// 拆临时目录前先等内核的活跑完（_tickJournal / flushLedgersNow / _resetMemory），免得 Windows 下被监听的目录删掉后事件连发。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, unlinkSync, readFileSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-collab-mem-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
mkdirSync(process.env.BRIDGE_DATA_ROOT, { recursive: true });
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const { _setRegistryFileForTest } = await import('./pool/accounts.mjs');
_setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));
const { _setPluginStoreFile, readSpaces, _clearSpacesCache } = await import('@bridge/core/collab/spaces.mjs');
_setPluginStoreFile(path.join(tmp, 'no-plugin-store.json'));
const { setCollabSpace } = await import('@bridge/core/collab/service.mjs');
const M = await import('@bridge/core/collab/memory/index.mjs');
const { codexMemorySection, codexMemoryTurnNote, codexMemoryRoots, memoryWritesOf } = await import('./collab-memory.mjs');
const { threadSetup } = await import('./agents/codex/thread-setup.mjs');
const tools = await import('./tools/index.mjs');
const hub = await import('./tools/hub.mjs');
const { CodexAppServer, withWritableRoots, stripOurRoots } = await import('./runtime/turn.mjs');
const { getAppServer } = await import('./runtime/instances.mjs');
const { runCodexChat } = await import('./agents/codex.mjs');
const { installAdopter, rememberOwner, forgetOwner } = await import('./agents/codex/adopt.mjs');
const { findGenBySession } = await import('@bridge/core/runtime/gen.mjs');
const { streamCallbacks } = await import('./agents/codex/stream.mjs');
const { codexGenKey } = await import('./agents/codex/gen.mjs');

let clock = Date.parse('2026-12-06T00:00:00Z');
M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
const later = async () => { clock += 5000; await M._tickJournal(); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

after(async () => {
  hub._clearHubCacheForTest();
  try { await M._tickJournal(); } catch {}
  try { M.flushLedgersNow(); } catch {}
  await M._resetMemory();   // 记忆内核的测试钩子：重置后旁路任务作废、监听默认关着；等它在途的活跑完再删临时目录
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
});

const ctx = {
  kind: 'admin', key: 'mem-codex', user: null, sandbox: false, shell: false, agents: ['claude', 'agy', 'codex', 'dimensio'], allowCodex: true,
  cwd: tmp, configDir: path.join(tmp, 'claude-config'), dataDir: path.join(tmp, 'data'), uploads: path.join(tmp, 'up'),
  codexHist: path.join(tmp, 'hist'), codexProjects: path.join(tmp, 'codex-projects.json'), claudeProjects: path.join(tmp, 'claude-projects.json'),
};
mkdirSync(ctx.dataDir, { recursive: true });
const P = path.join(tmp, 'ws');            // 协作空间（记忆目录 = P/memory）
const SUB = path.join(P, 'sub');           // 空间里的子目录：记忆目录在它之外
const OUT = path.join(tmp, 'plain');       // 协作空间外
for (const d of [P, SUB, OUT]) mkdirSync(d, { recursive: true });
const MEM = path.join(P, 'memory');
const T1 = '01a20999-0000-7000-8000-00000000dd01';
const T2 = '01a20999-0000-7000-8000-00000000dd02';

const gen = (over = {}) => ({ agent: 'codex', sessionId: T1, cwd: P, events: [], startedAt: 1, done: false, ...over });
const change = (changes, status = 'completed') => ({ type: 'tool', tool: { kind: 'file_change', id: 'c' + Math.random(), status, changes } });
const fakeServer = { addThreadCleanup() {} };

// 「改动前」的样子：协作空间外与空间里同一个身份比——空间里只在末尾多一段，空间外一个字都不多
let outsideInstructions = '';

test('协作空间外：开场段、每轮那一片、可写根都是空的；threadSetup 的说明里没有记忆段', async () => {
  assert.equal(codexMemorySection(ctx, OUT), '');
  assert.equal(codexMemoryTurnNote(ctx, gen({ cwd: OUT })), '');
  assert.deepEqual(codexMemoryRoots(ctx, OUT), []);
  const t = await threadSetup(ctx, { cwd: OUT, server: fakeServer, resume: false });
  outsideInstructions = t.params.developerInstructions || '';
  assert.doesNotMatch(outsideInstructions, /共用记忆/);
  const c = tools.turnContext(ctx, gen({ cwd: OUT }), hub.TOOLING);
  assert.equal(c?.['bridge.memory'], undefined);
  assert.equal(tools.turnContext(ctx, gen({ cwd: OUT }), null), null, '老形态线程照旧 null');
});

test('协作空间外：轮末改了 memory/*.md 也不记（内核只收已钉住记忆目录里的）', async () => {
  const p = path.join(OUT, 'memory', 'x.md');
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, '---\nname: x\n---\n');
  tools.turnEnded(ctx, gen({ cwd: OUT, events: [change([{ path: p, kind: { type: 'add' }, diff: '' }])] }), { text: '', status: 'completed' });
  assert.equal(M.changesSince(ctx, OUT), null);
});

test('开空间 → 钉住 <空间>/memory；这个空间里的 Codex 线程开工时在旁路建目录与骨架', async () => {
  setCollabSpace(ctx, { path: P, on: true });
  for (let i = 0; i < 100 && !readSpaces(ctx)[0]?.memorySource; i++) await wait(20);
  _clearSpacesCache();
  assert.ok(M.memoryForSync(ctx, P, 'codex'), '记忆目录已钉住');
  assert.equal(existsSync(path.join(MEM, 'MEMORY.md')), false);
  tools.turnStarted(ctx, gen({ sessionId: null }));
  assert.equal(existsSync(path.join(MEM, 'MEMORY.md')), false, '不在开轮的同步路径上建');
  for (let i = 0; i < 50 && !existsSync(path.join(MEM, 'MEMORY.md')); i++) await wait(10);
  assert.ok(existsSync(path.join(MEM, 'MEMORY.md')));
  await M._tickJournal();
});

test('开场段：thread-setup 的 developerInstructions 末尾拼规矩 + 索引快照，其余与空间外逐字相同', async () => {
  const sec = codexMemorySection(ctx, P);
  assert.match(sec, /【共用记忆】/);
  assert.match(sec, /你是 codex/);
  assert.match(sec, /记忆索引快照/);
  assert.doesNotMatch(sec, /mcp__/);
  const t = await threadSetup(ctx, { cwd: P, server: fakeServer, resume: false });
  const di = t.params.developerInstructions;
  assert.ok(di.endsWith(sec), '记忆段在最末');
  // 去掉记忆段之后，和空间外同一身份的那份比：中间的协作说明是空间里才有的，按段比较前缀
  assert.ok(di.startsWith(outsideInstructions.split('\n\n')[0]), '前面的部分照旧');
  // resume 时同样给（进程重启后首次 resume 重给一次说明）
  const r = await threadSetup(ctx, { cwd: P, server: fakeServer, tooling: hub.TOOLING, resume: true });
  assert.ok(r.params.developerInstructions.endsWith(sec));
});

test('开场段：只改写规矩，索引快照是用户的记忆原文、照原样给（AskUserQuestion、Read/Write/Edit、mcp__ 都不改）', async () => {
  const idx = '# 记忆索引\n\n- [确认流程](confirm.md) — 删除前用 AskUserQuestion 确认；改文件用 Read/Write/Edit；调 mcp__bridge__call\n';
  writeFileSync(path.join(MEM, 'MEMORY.md'), idx);
  const sec = codexMemorySection(ctx, P);
  assert.ok(sec.includes('删除前用 AskUserQuestion 确认；改文件用 Read/Write/Edit；调 mcp__bridge__call'), sec.slice(-400));
  const brief = M.memoryBrief(ctx, { agent: 'codex', cwd: P });
  const head = '\n\n【记忆索引快照（会话开始时的 MEMORY.md）】\n';
  assert.ok(brief.includes(head) && sec.includes(head), '结构同 memoryBrief：规矩 + 标题 + 快照');
  assert.equal(sec.slice(sec.indexOf(head)), brief.slice(brief.indexOf(head)), '快照那一半逐字相同');
});

test('每轮 bridge.memory：空间里给（≤600 字）、第一次只报目录；别家改了之后下一轮列出来；老形态线程也给', async () => {
  const g = gen({ sessionId: T2 });
  const c1 = tools.turnContext(ctx, g, hub.TOOLING);
  const v1 = c1['bridge.memory'].value;
  assert.match(v1, /共用记忆在/);
  assert.doesNotMatch(v1, /自你上一轮以来/);
  assert.ok(v1.length <= 600);
  writeFileSync(path.join(MEM, 'a.md'), '---\nname: a\ndescription: 甲\nmetadata:\n  type: project\n---\n正文\n');
  assert.equal(M.noteWrites(ctx, { agent: 'agy', sid: 'g1', files: [path.join(MEM, 'a.md')], via: 'turn', at: clock }), 1);
  await later();
  const v2 = tools.turnContext(ctx, g, hub.TOOLING)['bridge.memory'].value;
  assert.match(v2, /自你上一轮以来：a\.md（Antigravity/);
  const legacy = tools.turnContext(ctx, gen({ sessionId: T2 }), null);
  assert.deepEqual(Object.keys(legacy), ['bridge.memory']);
  assert.equal(legacy['bridge.memory'].kind, 'application');
});

test('每轮 bridge.memory：别家改的文件名原样列出（不过措辞改写）', async () => {
  const g = gen({ sessionId: '01a20999-0000-7000-8000-00000000dd09' });
  tools.turnContext(ctx, g, hub.TOOLING);
  const f = path.join(MEM, 'AskUserQuestion-Read-Write.md');
  writeFileSync(f, '---\nname: AskUserQuestion-Read-Write\ndescription: 名字里带工具名\nmetadata:\n  type: reference\n---\n');
  M.noteWrites(ctx, { agent: 'agy', sid: 'g2', files: [f], via: 'turn', at: clock });
  await later();
  assert.match(tools.turnContext(ctx, g, hub.TOOLING)['bridge.memory'].value, /AskUserQuestion-Read-Write\.md/);
});

test('memoryWritesOf：增 → create、改 → modify、删 → delete、移 → 旧路径 delete + 新路径 create；没完成的不算；没有条目退到 fs 事件', () => {
  const g = gen({
    events: [
      change([{ path: 'memory/new.md', kind: { type: 'add' }, diff: '' }]),
      change([{ path: path.join(MEM, 'edit.md'), kind: { type: 'update', move_path: null }, diff: '' }]),
      change([{ path: path.join(MEM, 'gone.md'), kind: { type: 'delete' }, diff: '' }]),
      change([{ path: path.join(MEM, 'old.md'), kind: { type: 'update', move_path: path.join(MEM, 'renamed.md') }, diff: '' }]),
      change([{ path: path.join(MEM, 'half.md'), kind: { type: 'add' } }], 'inProgress'),
      { type: 'fs', path: path.join(MEM, 'ignored.md') },
    ],
  });
  assert.deepEqual(memoryWritesOf(g), [
    { path: path.join(MEM, 'new.md'), op: 'create' },
    { path: path.join(MEM, 'edit.md'), op: 'modify' },
    { path: path.join(MEM, 'gone.md'), op: 'delete' },
    { path: path.join(MEM, 'old.md'), op: 'delete' },
    { path: path.join(MEM, 'renamed.md'), op: 'create' },
  ]);
  assert.deepEqual(memoryWritesOf(gen({ events: [{ type: 'fs', path: path.join(MEM, 'f.md') }] })), [{ path: path.join(MEM, 'f.md') }]);
  assert.deepEqual(memoryWritesOf(gen({ events: null })), []);
});

test('轮末写入回执：bridge 开的轮里 Codex 改的记忆 → 台账记 codex / turn / 这个线程；记忆目录外的、非 .md 的不收', async () => {
  const p = path.join(MEM, 'b.md');
  writeFileSync(p, '---\nname: b\ndescription: 乙\nmetadata:\n  type: project\n  last_edited_by: codex\n---\n正文\n');
  writeFileSync(path.join(MEM, 'note.txt'), 'x');
  const g = gen({ events: [change([{ path: p, kind: { type: 'add' }, diff: '' }, { path: path.join(MEM, 'note.txt'), kind: { type: 'add' } }, { path: path.join(P, 'README.md'), kind: { type: 'add' } }])] });
  tools.turnEnded(ctx, g, { text: 'ok', status: 'completed' });
  await later();
  const edits = M.memoryEdits(ctx, MEM);
  assert.equal(edits['b.md']?.by, 'codex');
  assert.equal(edits['b.md']?.session, 'codex:' + T1);
  assert.equal(edits['b.md']?.via, 'turn');
  assert.equal(edits['note.txt'], undefined);
});

test('轮末写入回执：认领的续跑轮（Codex 自己续跑）同样记', async (t) => {
  const tid = '01a20999-0000-7000-8000-00000000dd03';
  rememberOwner(tid, { ctx, histDir: ctx.codexHist, project: null, cwd: P, approvalPolicy: 'never', sandbox: 'workspace-write', accountId: 'local', home: P });
  t.after(() => forgetOwner(tid));
  const s = { adopted: [] };
  s.adoptTurn = (threadId, turnId, handlers) => { s.adopted.push(handlers); return new Promise((r) => { s.finish = r; }); };
  installAdopter(s);
  s.onUnsolicitedTurn(tid, { id: 'turn-a' });
  await wait(10);
  const p = path.join(MEM, 'c.md');
  writeFileSync(p, '---\nname: c\ndescription: 丙\nmetadata:\n  type: project\n---\n');
  s.adopted[0].onTool({ kind: 'file_change', id: 'fc1', status: 'completed', changes: [{ path: p, kind: { type: 'add' }, diff: '' }] });
  s.finish({ text: '续跑完成', status: 'completed', isError: false, errorMsg: '', usage: null });
  for (let i = 0; i < 100 && !findGenBySession(codexGenKey(ctx.key), tid)?.done; i++) await wait(10);
  await later();
  const e = M.memoryEdits(ctx, MEM)['c.md'];
  assert.equal(e?.by, 'codex');
  assert.equal(e?.session, 'codex:' + tid);
});

test('可写根：记忆目录在工作目录外（空间里的子目录）才给，就这一个目录；在工作目录里或空间外不给', () => {
  assert.deepEqual(codexMemoryRoots(ctx, P), []);
  assert.deepEqual(codexMemoryRoots(ctx, SUB).map((d) => path.resolve(d).toLowerCase()), [path.resolve(MEM).toLowerCase()]);
  assert.deepEqual(codexMemoryRoots(ctx, OUT), []);
});

// _sandboxOverride / noteThreadSandbox 只读写这几张表：用一个最小的 this 调原型方法
function srv({ mode = 'workspace-write', actual = null, learned = null } = {}) {
  const s = {
    threadSandbox: new Map([[T1, mode]]), effectiveSandbox: new Map(learned ? [['workspace-write', learned]] : []),
    threadPolicies: new Map(actual ? [[T1, actual]] : []), threadExtraRoots: new Map(), threadAddedRoots: new Map(),
    _rememberAdded: CodexAppServer.prototype._rememberAdded,
  };
  s.override = (m, roots) => CodexAppServer.prototype._sandboxOverride.call(s, T1, m, roots);
  s.reload = (requested, act) => CodexAppServer.prototype.noteThreadSandbox.call(s, T1, requested, act);
  // 模拟一轮：算出要带的参数，turn/start 成功就 commit
  s.turn = (roots, m = 'workspace-write') => { const r = s.override(m, roots); r.commit(); return r.params; };
  return s;
}
const WW = { type: 'workspaceWrite', writableRoots: ['C:\\proj'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

test('sandboxPolicy：没有要并的可写根时与原来逐字相同（档没变不带、换档照原来的给）', () => {
  assert.deepEqual(srv({ actual: WW }).override('workspace-write', []).params, {});
  assert.deepEqual(srv({ actual: WW }).override('workspace-write', null).params, {});
  const sw = srv({ mode: 'read-only' }).override('danger-full-access', []);
  assert.deepEqual(sw.params, { sandboxPolicy: { type: 'dangerFullAccess' } });
});

test('sandboxPolicy：workspaceWrite 时把记忆目录并进 writableRoots（以线程的原始策略为底、其余字段原样、去重）；别的策略不动', () => {
  const s = srv({ actual: WW });
  const r = s.override('workspace-write', [MEM]);
  assert.deepEqual(r.params.sandboxPolicy, { ...WW, writableRoots: ['C:\\proj', path.resolve(MEM)] });
  r.commit();
  assert.equal(s.threadSandbox.get(T1), 'workspace-write', '记住的档位不变');
  assert.deepEqual(s.threadPolicies.get(T1), WW, '记的仍是原始策略，不含并进去的');
  assert.deepEqual(s.override('workspace-write', [MEM]).params, {}, '已经并过就不再带');
  if (process.platform === 'win32') assert.deepEqual(s.override('workspace-write', [MEM.toUpperCase()]).params, {}, 'Windows 上大小写不同算同一个目录');
  // 不知道线程实际的 workspaceWrite 策略：不带（退到审批卡），免得盖掉联网等设置
  assert.deepEqual(srv().override('workspace-write', [MEM]).params, {});
  // 线程是只读 / 完全访问：不动
  assert.deepEqual(srv({ mode: 'read-only' }).override('read-only', [MEM]).params, {});
  assert.deepEqual(srv({ mode: 'danger-full-access' }).override('danger-full-access', [MEM]).params, {});
  // 换到 workspace-write 且学到的实际策略是 workspaceWrite：并上；学到的是只读（这台机器没配沙箱）：不动
  const sw = srv({ mode: 'read-only', learned: WW }).override('workspace-write', [MEM]);
  assert.deepEqual(sw.params.sandboxPolicy.writableRoots, ['C:\\proj', path.resolve(MEM)]);
  const ro = { type: 'readOnly', networkAccess: false };
  assert.deepEqual(srv({ mode: 'read-only', learned: ro }).override('workspace-write', [MEM]).params, { sandboxPolicy: ro });
  assert.equal(withWritableRoots(ro, [MEM]), null);
  assert.equal(withWritableRoots(WW, ['relative/dir']), null, '只收绝对路径');
});

test('sandboxPolicy：记忆目录从甲改到乙 → 下一轮只并乙；没变化的轮不重复带；空间关掉 → 发一次原始策略收回', () => {
  const A = path.join(tmp, 'mem-a'), B = path.join(tmp, 'mem-b');
  const s = srv({ actual: WW });
  assert.deepEqual(s.turn([A]).sandboxPolicy.writableRoots, ['C:\\proj', path.resolve(A)]);
  assert.deepEqual(s.turn([A]), {}, '没变化不带');
  const p2 = s.turn([B]).sandboxPolicy;
  assert.deepEqual(p2.writableRoots, ['C:\\proj', path.resolve(B)], '甲不再留着');
  assert.equal(p2.networkAccess, true, '其余字段取原始策略的');
  assert.deepEqual(s.turn([B]), {});
  assert.deepEqual(s.turn([]), { sandboxPolicy: WW }, '空间关掉：发一次原始策略把乙收回');
  assert.deepEqual(s.turn([]), {}, '收回之后不再带');
  assert.deepEqual(s.turn(null), {});
});

test('sandboxPolicy：线程重新载入时以 Codex 新回的策略为原始策略，之前并过的不再算数', () => {
  const s = srv({ actual: WW });
  s.turn([MEM]);
  const WW2 = { ...WW, writableRoots: [], networkAccess: false };
  s.reload('workspace-write', WW2);
  assert.deepEqual(s.threadPolicies.get(T1), WW2);
  assert.deepEqual(s.turn([MEM]).sandboxPolicy, { ...WW2, writableRoots: [path.resolve(MEM)] }, '重新并一次，联网取新回的');
  // 重新载入成只读（这台机器没配沙箱）：不再并，也不发收回
  s.reload('workspace-write', { type: 'readOnly', networkAccess: false });
  assert.deepEqual(s.turn([MEM]), {});
  assert.deepEqual(s.turn([]), {});
});

test('sandboxPolicy：同一进程里重新载入、回包已经含着上次并过的目录 A → 原始策略里扣掉 A；空间关掉发一次不含 A 的；开着不重复发', () => {
  const A = path.join(tmp, 'mem-a');
  const s = srv({ actual: WW });
  s.turn([A]);
  // Codex 把我们每轮覆盖的策略算进了线程原来的策略：回包里带着 A（Windows 上大小写不同也认）
  const back = { ...WW, writableRoots: ['C:\\proj', process.platform === 'win32' ? path.resolve(A).toUpperCase() : path.resolve(A)] };
  s.reload('workspace-write', back);
  assert.deepEqual(s.threadPolicies.get(T1), WW, '记下的原始策略里没有 A');
  assert.deepEqual(s.turn([A]), {}, '空间还开着：A 本来就在，不重复发');
  assert.deepEqual(s.turn([]), { sandboxPolicy: WW }, '空间关掉：发一次不含 A 的策略收回');
  assert.deepEqual(s.turn([]), {});
  // 再开回来：并回 A，之后不重复发
  assert.deepEqual(s.turn([A]).sandboxPolicy.writableRoots, ['C:\\proj', path.resolve(A)]);
  assert.deepEqual(s.turn([A]), {});
});

test('sandboxPolicy：重新载入时只扣我们并过的目录，用户自己配的可写根留着；回包里没有我们的目录时原样记', () => {
  const A = path.join(tmp, 'mem-a');
  const user = path.join(tmp, 'user-root');
  const s = srv({ actual: WW });
  s.turn([A]);
  s.reload('workspace-write', { ...WW, writableRoots: ['C:\\proj', user, A] });
  assert.deepEqual(s.threadPolicies.get(T1).writableRoots, ['C:\\proj', user]);
  const plain = { ...WW, writableRoots: ['C:\\proj', user] };
  s.reload('workspace-write', plain);
  assert.equal(s.threadPolicies.get(T1), plain, '没有我们的目录：回包原样当原始策略');
  assert.deepEqual(s.turn([A]).sandboxPolicy.writableRoots, ['C:\\proj', user, path.resolve(A)], '回包里没有 A：并回一次');
  // 我们没并过任何目录的线程：回包原样
  assert.deepEqual(stripOurRoots(WW, undefined), { raw: WW, present: '' });
  assert.deepEqual(stripOurRoots(WW, new Set()), { raw: WW, present: '' });
});

test('sandboxPolicy：并过的目录记录有上界（每个线程最多 20 个）', () => {
  const s = srv({ actual: WW });
  for (let i = 0; i < 25; i++) s.turn([path.join(tmp, 'mem-' + i)]);
  assert.equal(s.threadAddedRoots.get(T1).size, 20);
  assert.ok(s.threadAddedRoots.get(T1).has(process.platform === 'win32' ? path.resolve(tmp, 'mem-24').toLowerCase() : path.resolve(tmp, 'mem-24')));
});

test('sandboxPolicy：换档时从原始策略出发，并过的跟着换档清掉；换到别的策略类型不并', () => {
  const s = srv({ mode: 'read-only', learned: WW });
  assert.deepEqual(s.turn([MEM]).sandboxPolicy.writableRoots, ['C:\\proj', path.resolve(MEM)]);
  assert.deepEqual(s.threadPolicies.get(T1), WW, '记原始的');
  assert.deepEqual(s.turn([MEM], 'read-only'), { sandboxPolicy: { type: 'readOnly' } });
  assert.deepEqual(s.turn([MEM], 'read-only'), {}, '只读档不并、不发');
  assert.deepEqual(s.turn([], 'read-only'), {});
});

test('发消息那条路：空间里的子目录开轮时 runTurn 收到 writableRoots=[记忆目录]；空间外不带这个参数', async (t) => {
  const server = getAppServer('local');
  const seen = [];
  server.ensureStarted = async () => {};
  server.runTurn = async (o) => { seen.push(o); return { text: 'ok', threadId: null, status: 'completed', isError: false, errorMsg: '', usage: null }; };
  t.after(() => { delete server.runTurn; delete server.ensureStarted; });
  for (const cwd of [SUB, OUT]) {
    await runCodexChat(null, null, {
      message: 'hi', sessionId: null, codexModel: 'gpt-test', codexEffort: 'medium',
      codexProject: { id: 'p-' + path.basename(cwd), name: 'x', path: cwd }, attachments: [], attachmentMeta: [], ctx: { ...ctx, key: 'mem-run-' + path.basename(cwd) },
    });
  }
  assert.deepEqual(seen[0].writableRoots.map((d) => path.resolve(d).toLowerCase()), [path.resolve(MEM).toLowerCase()]);
  assert.equal('writableRoots' in seen[1], false);
});

// —— 即时回执（改文件条目完成的那一刻，via:'tool'）——
// 走真的入口：stream.mjs 的 streamCallbacks（bridge 开的轮与认领的续跑轮共用），onTool 收到完成的 file_change 时调钩子
function liveTurn(sid, over = {}) {
  const g = gen({ sessionId: sid, ...over });
  const { callbacks } = streamCallbacks({ send: (ev) => g.events.push(ev), gen: g, cwd: P, artifacts: { noteTool() {} }, meta: {}, onThread() {}, ctx });
  return { g, tool: (t) => callbacks.onTool(t) };
}
const fc = (id, changes, status = 'completed') => ({ kind: 'file_change', id, status, changes });
const note = (name, by, body = '正文') => `---\nname: ${name}\ndescription: ${name} 的一句话\nmetadata:\n  type: project\n  last_edited_by: ${by}\n---\n${body}\n`;
const T5 = '01a20999-0000-7000-8000-00000000dd05';

test('即时回执：改文件条目完成 → 台账 by codex / via tool / 确定；轮末不再重复报', async () => {
  const f = path.join(MEM, 'i1.md');
  const { g, tool } = liveTurn(T5);
  writeFileSync(f, note('i1', 'codex'));
  tool(fc('fc-i1', [{ path: f, kind: { type: 'add' }, diff: '' }]));
  assert.ok(g.memoryReported?.size >= 1, '记下即时报过的路径');
  tools.turnEnded(ctx, g, { text: 'ok', status: 'completed' });
  await later();
  const e = M.memoryEdits(ctx, MEM)['i1.md'];
  assert.equal(e?.by, 'codex');
  assert.equal(e?.via, 'tool');
  assert.equal(e?.sure, true);
  assert.equal(e?.session, 'codex:' + T5);
});

test('即时回执：新建一篇把署名写成别家 → 被改正成 codex；改了正文没更新旧署名 → 也被改正', async () => {
  const f = path.join(MEM, 'i2.md');
  const a = liveTurn(T5);
  writeFileSync(f, note('i2', 'agy'));
  a.tool(fc('fc-i2', [{ path: f, kind: { type: 'add' }, diff: '' }]));
  await later();
  assert.match(readFileSync(f, 'utf8'), /last_edited_by: codex/);
  // 这篇先由 Claude 写下（署名 claude），Codex 改了正文、署名没动
  const f3 = path.join(MEM, 'i3.md');
  writeFileSync(f3, note('i3', 'claude', 'Claude 写的'));
  M.noteWrites(ctx, { agent: 'claude', sid: 'c1', files: [{ path: f3, op: 'create', at: clock }], via: 'hook' });
  await later();
  assert.equal(M.memoryEdits(ctx, MEM)['i3.md']?.by, 'claude');
  const b = liveTurn(T5);
  writeFileSync(f3, note('i3', 'claude', 'Codex 改过的正文'));
  b.tool(fc('fc-i3', [{ path: f3, kind: { type: 'update', move_path: null }, diff: '' }]));
  await later();
  assert.equal(M.memoryEdits(ctx, MEM)['i3.md']?.by, 'codex');
  assert.match(readFileSync(f3, 'utf8'), /last_edited_by: codex/);
});

test('即时回执：删除、改名各记成 codex', async () => {
  const del = path.join(MEM, 'i4.md');
  writeFileSync(del, note('i4', 'codex'));
  const a = liveTurn(T5);
  a.tool(fc('fc-i4a', [{ path: del, kind: { type: 'add' }, diff: '' }]));
  await later();
  unlinkSync(del);
  a.tool(fc('fc-i4d', [{ path: del, kind: { type: 'delete' }, diff: '' }]));
  await later();
  const d = (await M.memoryLog(ctx, P, { file: 'i4.md' })).entries[0];
  assert.deepEqual([d.op, d.by], ['delete', 'codex']);
  const from = path.join(MEM, 'i5.md'), to = path.join(MEM, 'i6.md');
  writeFileSync(from, note('i5', 'codex'));
  a.tool(fc('fc-i5a', [{ path: from, kind: { type: 'add' }, diff: '' }]));
  await later();
  renameSync(from, to);
  a.tool(fc('fc-i5m', [{ path: from, kind: { type: 'update', move_path: to }, diff: '' }]));
  await later();
  const r = (await M.memoryLog(ctx, P, { file: 'i6.md' })).entries[0];
  assert.equal(r.by, 'codex');
  assert.equal(r.op, 'rename', '旧路径 delete + 新路径 create，内核按同哈希并成改名');
});

test('即时回执：Codex 写完之后别人（命令行）又改了这篇 → 不记成 codex / 确定，文件不被盖章', async () => {
  const f = path.join(MEM, 'i7.md');
  const { tool } = liveTurn(T5);
  writeFileSync(f, note('i7', 'codex', 'Codex 写的'));
  tool(fc('fc-i7', [{ path: f, kind: { type: 'add' }, diff: '' }]));
  const later7 = note('i7', 'agy', '随后被命令行改写');
  writeFileSync(f, later7);
  await later();
  const e = M.memoryEdits(ctx, MEM)['i7.md'];
  assert.ok(!(e && e.by === 'codex' && e.sure), JSON.stringify(e));
  assert.equal(readFileSync(f, 'utf8'), later7, '文件一个字都没被改');
});

test('即时回执：被拒绝 / 失败 / 没完成的条目不报', async () => {
  const f = path.join(MEM, 'i8.md');
  writeFileSync(f, note('i8', 'codex'));
  const { g, tool } = liveTurn(T5);
  for (const st of ['declined', 'failed', 'inProgress']) tool(fc('fc-i8-' + st, [{ path: f, kind: { type: 'add' }, diff: '' }], st));
  assert.equal(g.memoryReported, undefined);
  await later();
  const e = M.memoryEdits(ctx, MEM)['i8.md'];
  assert.ok(!e || e.via !== 'tool', JSON.stringify(e));
});

test('即时回执：只认活的事件——不是在跑的那一轮的 item/completed（恢复线程时的历史、别的轮）到不了 onTool', () => {
  const seen = [];
  const live = { turnId: 'turn-live', onTool: (t) => seen.push(t), onNotification: null, registerMessage() {} };
  const fake = { turns: new Map([[T5, live]]), onUnsolicitedTurn: null };
  const item = { type: 'fileChange', id: 'h1', status: 'completed', changes: [{ path: path.join(MEM, 'h.md'), kind: { type: 'add' } }] };
  CodexAppServer.prototype._onThreadNotification.call(fake, 'item/completed', { threadId: T5, turnId: 'turn-old', item });
  CodexAppServer.prototype._onThreadNotification.call(fake, 'item/completed', { threadId: T1, turnId: 'turn-x', item });
  assert.equal(seen.length, 0, '别的轮、没在跑的线程都不映射');
  CodexAppServer.prototype._onThreadNotification.call(fake, 'item/completed', { threadId: T5, turnId: 'turn-live', item });
  assert.equal(seen.length, 1, '在跑的那一轮照常映射');
  // streamCallbacks 不给 ctx（没有身份的调用方）：不调钩子
  const g = gen({ sessionId: T5 });
  const { callbacks } = streamCallbacks({ send: (ev) => g.events.push(ev), gen: g, cwd: P, artifacts: { noteTool() {} }, meta: {}, onThread() {} });
  callbacks.onTool(fc('fc-noctx', [{ path: path.join(MEM, 'h.md'), kind: { type: 'add' } }]));
  assert.equal(g.memoryReported, undefined);
});

test('钩子里出错不影响这一轮：坏 gen、没有 dataDir 都静默', () => {
  assert.doesNotThrow(() => tools.turnEnded(ctx, { sessionId: T1, cwd: P, events: [{ type: 'tool', tool: { kind: 'file_change', status: 'completed', changes: [null, { path: 5 }] } }] }, {}));
  assert.doesNotThrow(() => tools.turnEnded({ key: 'x' }, gen(), {}));
  assert.doesNotThrow(() => tools.turnStarted({ key: 'x' }, gen()));
  try { unlinkSync(path.join(MEM, 'note.txt')); } catch {}
});
