// Antigravity 接共用记忆（协作第 5 期 M3）：挂载说明只在协作空间里多一段、不进工具指纹；空间外挂载说明 / 指纹 / 附加目录逐字不变；
// 开轮建记忆目录；记忆目录在工作目录外时并进附加目录（实际交给 agy 的挂载参数）；轮末扫 fs 事件交给 noteWrites
// （真轮与被动轮，只补报没即时报过的）与即时回执（工具完成那一刻，via tool）；假 ACP 的写文件剧本（[MEM_WRITE:…]、[MEM_CLAIM:…]）
// → 台账 by agy / via tool / sure，写错的署名被改正；别人随后改过的不算 agy 的；历史重放不报。
// 环境照 collab-write.test.mjs：假 agy + 隔离数据根；记忆内核不开 fs.watch（Windows 下删被监听的目录会卡死进程），拆目录前先收尾。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.resolve(HERE, 'testing', 'fake-acp-agent.mjs');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-collab-mem-'));
const dataRoot = path.join(tmp, 'data');
const usersRoot = path.join(tmp, 'users');
const vaultDir = path.join(tmp, 'vault');
const plainDir = path.join(vaultDir, 'plain');
const spaceDir = path.join(vaultDir, 'space');
const subDir = path.join(spaceDir, 'sub');
const otherSpace = path.join(vaultDir, 'claude-only');
const agyHome = path.join(tmp, 'agy-home');
const stateFile = path.join(tmp, 'fake-acp-state.json');
for (const d of [path.join(dataRoot, 'agy'), usersRoot, plainDir, subDir, otherSpace, path.join(tmp, 'claude-config'), path.join(agyHome, '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true });
const MASTER = 'agy-collab-mem-master-token-1234567890';
writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({ port: 18995, token: MASTER, vaultPath: vaultDir, usersRoot, features: { multiUser: true } }, null, 2));
process.env.BRIDGE_DATA_ROOT = dataRoot;
process.env.BRIDGE_USERS_ROOT = usersRoot;
process.env.VAULT_PATH = vaultDir;
process.env.AGY_HOME_DIR = agyHome;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'studio,codex,dimensio';
process.env.AGY_BIN = FAKE_AGENT;
process.env.AGY_NO_WARMUP = '1';
process.env.FAKE_ACP_STATE_FILE = stateFile;

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { makeIdentify, contextFor } = await import('@bridge/core/runtime/identity.mjs');
const users = await import('@bridge/core/users.mjs');
const { setCollabSpace } = await import('@bridge/core/collab/service.mjs');
const { readSpaces } = await import('@bridge/core/collab/spaces.mjs');
const M = await import('@bridge/core/collab/memory/index.mjs');
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('./acp/index.mjs');
const { buildAgySessionTooling } = await import('./mcp/config.mjs');
const { runAgyPassiveEndHooks } = await import('./turn-hooks.mjs');
const { agyMemoryMount, noteAgyTurnWrites, noteAgyToolWrite, fsPathsOf } = await import('./collab-memory.mjs');
const { _putMonitorForTest } = await import('./subagent-monitor.mjs');
const { noteSessionMeta } = await import('./sessions.mjs');

const testClient = new AcpClient({ daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd'), logFile: null, env: { ...process.env, FAKE_ACP_STATE_FILE: stateFile, AGY_HOME_DIR: agyHome } });
setAcpClientForTest(testClient);
const auth = createAuth(MASTER, false, { isAdminSession: (t, g) => users.isAdminSession(t, g), isUserSession: (t) => !!users.getSession(t) });
const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
const router = createRouter();
registerChatRoutes(router, { authOk: auth.authOk, identify });
registerModuleRoutes(router, { authOk: auth.authOk, identify });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();
const BASE = `http://127.0.0.1:${server.address().port}`;
const HEADERS = { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json', connection: 'close' };
// 管理员 ctx 带临时 configDir：不带的话 Claude 标题链会去扫本机真的 Claude Desktop 目录，进程退不出去
const ctx = { ...contextFor({ kind: 'admin' }), configDir: path.join(tmp, 'claude-config') };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 记忆内核：不开 fs.watch、没有 Claude 自己的记忆目录（→ 空间里的 memory/）、在跑表为空、会话都已收工；时钟可往前拨
let offset = 0;
M._setMemoryDeps({ claudeResolve: () => null, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '', now: () => Date.now() + offset });
const settle = async () => { offset += 5000; await M._tickJournal(); };

async function agyChat(message, { cwd = vaultDir, sessionId } = {}) {
  const res = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ agent: 'agy', message, cwd, ...(sessionId ? { sessionId } : {}) }) });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let sid = '';
  const frames = [];
  const done = (async () => {
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (!data) continue;
        try { const f = JSON.parse(data); frames.push(f); if (f.type === 'session' && f.sessionId) sid = f.sessionId; } catch {}
      }
    }
  })();
  await done;
  return { sid, frames };
}

after(async () => {
  try { await M._tickJournal(); } catch {}
  try { M.flushLedgersNow(); } catch {}
  await M._resetMemory();
  shutdownAgy();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
  // 同 hub-groups.test.mjs：users/_system 下的账号库句柄还开着，整个删会卡住进程，只清里面的东西
  try {
    for (const top of readdirSync(tmp)) {
      const full = path.join(tmp, top);
      if (top !== 'users') { rmSync(full, { recursive: true, force: true }); continue; }
      for (const e of readdirSync(full)) {
        const f = path.join(full, e);
        if (e === '_system') { for (const sub of readdirSync(f)) rmSync(path.join(f, sub), { recursive: true, force: true }); } else rmSync(f, { recursive: true, force: true });
      }
    }
  } catch {}
});

const memDir = path.join(spaceDir, 'memory');
const extra = [path.join(vaultDir, 'extra')];
let baseline = null;

test('协作空间外：挂载说明、工具指纹、附加目录与没有协作空间时逐字相同', async () => {
  baseline = buildAgySessionTooling({ ctx, settings: {}, cwd: plainDir, additionalDirectories: extra });
  assert.equal(baseline.additionalDirectories, extra, '空间外原样返回传进来的那个数组');
  assert.doesNotMatch(baseline.systemPromptAppend, /共用记忆/);
  // 开一个协作空间（别的文件夹）之后，空间外的会话仍然一字不差
  setCollabSpace(ctx, { path: spaceDir, on: true, askFirst: false });
  for (let i = 0; i < 50 && !readSpaces(ctx).find((s) => s.memorySource); i++) await sleep(20);
  const after1 = buildAgySessionTooling({ ctx, settings: {}, cwd: plainDir, additionalDirectories: extra });
  assert.equal(after1.systemPromptAppend, baseline.systemPromptAppend);
  assert.equal(after1.toolingSig, baseline.toolingSig);
  assert.equal(after1.additionalDirectories, extra);
  assert.deepEqual(agyMemoryMount(ctx, plainDir, extra), { brief: '', dirs: extra });
  // 空间外的会话轮末：回执一概不收
  assert.equal(noteAgyTurnWrites(ctx, { sessionId: randomUUID(), events: [{ type: 'fs', path: path.join(plainDir, 'memory', 'x.md') }] }), 0);
});

test('协作空间里：只挂载 / 只看历史不建记忆目录（快照说还没有索引），真开一轮才建；挂载说明多一段规矩 + 索引快照；不进工具指纹；记忆目录在工作目录外时并进附加目录', async () => {
  // 挂载（开轮、改配置时的挂载、查看历史的回落三处都只经 buildAgySessionTooling）：拼记忆段，但不建目录
  const mountOnly = buildAgySessionTooling({ ctx, settings: {}, cwd: spaceDir, additionalDirectories: extra });
  buildAgySessionTooling({ ctx, settings: {}, cwd: subDir, additionalDirectories: extra });
  assert.equal(existsSync(memDir), false, '只挂载不建 memory/');
  assert.match(mountOnly.systemPromptAppend, /【共用记忆】/);
  assert.match(mountOnly.systemPromptAppend, /还没有 MEMORY\.md/);
  // 真开一轮（runAgyChat）：建目录与骨架
  const turn = await agyChat('开工', { cwd: spaceDir });
  assert.ok(turn.sid);
  assert.ok(existsSync(path.join(memDir, 'MEMORY.md')), '开轮时建了目录与骨架 MEMORY.md');
  const inSpace = buildAgySessionTooling({ ctx, settings: {}, cwd: spaceDir, additionalDirectories: extra });
  assert.match(inSpace.systemPromptAppend, /【共用记忆】/);
  assert.match(inSpace.systemPromptAppend, /记忆索引快照/);
  assert.ok(inSpace.systemPromptAppend.includes(memDir));
  assert.equal(inSpace.toolingSig, baseline.toolingSig, '记忆说明不进工具指纹');
  // 记忆目录就在工作目录里：附加目录原样
  assert.equal(inSpace.additionalDirectories, extra);
  // 工作目录是空间的子目录、记忆目录在它外面：并进附加目录（新数组，原数组不动），说明里也列出来
  const inSub = buildAgySessionTooling({ ctx, settings: {}, cwd: subDir, additionalDirectories: extra });
  assert.deepEqual(inSub.additionalDirectories, [...extra, memDir]);
  assert.deepEqual(extra, [path.join(vaultDir, 'extra')]);
  assert.match(inSub.systemPromptAppend, /已授权附加工作目录/);
  assert.ok(inSub.systemPromptAppend.includes(`\`${memDir}\``) || inSub.systemPromptAppend.includes(memDir));
  assert.equal(inSub.toolingSig, baseline.toolingSig);
  // 已经在附加目录里的不重复加
  assert.deepEqual(agyMemoryMount(ctx, subDir, [memDir]).dirs, [memDir]);
  // 不要求挂了会话协作组：关掉会话协作组照样有记忆段
  const noSessions = buildAgySessionTooling({ ctx, settings: { bridgeTools: { sessions: false } }, cwd: spaceDir });
  assert.match(noSessions.systemPromptAppend, /【共用记忆】/);
});

test('协作空间里但 agy 不参与（空间的 agents 名单没有它）：和空间外一样', async () => {
  setCollabSpace(ctx, { path: otherSpace, on: true, agents: ['claude'] });
  await sleep(50);
  const t = buildAgySessionTooling({ ctx, settings: {}, cwd: otherSpace, additionalDirectories: extra });
  assert.doesNotMatch(t.systemPromptAppend, /共用记忆/);
  assert.equal(t.additionalDirectories, extra);
  assert.equal(t.toolingSig, baseline.toolingSig);
});

test('轮末回执：只交 fs 事件的路径（去重）；origin 按这一轮是谁发起的；被动轮同样记、来源 auto', async () => {
  const a = path.join(memDir, 'unit-a.md');
  const b = path.join(memDir, 'unit-b.md');
  writeFileSync(a, '---\nname: unit-a\ndescription: 甲\nmetadata:\n  type: project\n  last_edited_by: agy\n---\n正文\n');
  writeFileSync(b, '---\nname: unit-b\ndescription: 乙\nmetadata:\n  type: project\n  last_edited_by: agy\n---\n正文\n');
  const gen = { sessionId: randomUUID(), events: [{ type: 'text', text: 'x' }, { type: 'fs', path: a }, { type: 'fs', path: a }, { type: 'fs', path: path.join(plainDir, 'x.md') }] };
  assert.deepEqual(fsPathsOf(gen), [a, path.join(plainDir, 'x.md')]);
  // 记忆目录外的路径内核不收；收下的只有 a
  assert.equal(noteAgyTurnWrites(ctx, gen), 1);
  // 内核发起的轮（gen.family 是收件箱唤醒）= session
  const c = path.join(memDir, 'unit-c.md');
  writeFileSync(c, '---\nname: unit-c\ndescription: 丙\nmetadata:\n  type: project\n  last_edited_by: agy\n---\n正文\n');
  assert.equal(noteAgyTurnWrites(ctx, { sessionId: randomUUID(), family: { origin: { kind: 'inbox', from: ['x'] } }, events: [{ type: 'fs', path: c }] }), 1);
  // 被动轮（后台监视挂的，真实形状：createPassiveGen 造出来的——没有 family、只有 backgroundWake）收尾：经 onAgyPassiveEnd 同样记，来源 auto
  const psid = randomUUID();
  const m = _putMonitorForTest(ctx, psid, { client: { historyUpdates: new Map(), mountedSessions: new Map(), cancelSession() {}, hasActiveTurn: () => false, dataDir: '' } });
  let passive;
  try {
    passive = m.createPassive();
    assert.equal(passive.family, undefined);
    assert.equal(passive.backgroundWake, true);
    passive.events.push({ type: 'fs', path: b });
    m.mon.passiveText = '后台做完了';
    m.closePassive({ status: 'completed', notify: false });
  } finally { m.drop(); }
  await settle();
  const edits = M.memoryEdits(ctx, memDir);
  // 轮末回执只是参考（内核新规则下永远不确定），这里不钉 sure
  assert.deepEqual([edits['unit-a.md']?.by, edits['unit-a.md']?.via, edits['unit-a.md']?.session], ['agy', 'turn', `agy:${gen.sessionId}`]);
  assert.deepEqual([edits['unit-b.md']?.by, edits['unit-b.md']?.session], ['agy', `agy:${psid}`]);
  const log = (await M.memoryLog(ctx, spaceDir, { limit: 20 })).entries;
  assert.equal(log.find((e) => e.file === 'unit-a.md')?.origin, 'user', '没有 gen.family = 用户自己的轮');
  assert.equal(log.find((e) => e.file === 'unit-c.md')?.origin, 'session', '内核发起的轮 = session');
  assert.equal(log.find((e) => e.file === 'unit-b.md')?.origin, 'auto', '后台监视挂的被动轮 = 自动续跑');
  // 出错不抛
  assert.equal(noteAgyTurnWrites(null, gen), 0);
  assert.equal(noteAgyTurnWrites(ctx, { sessionId: 'x', events: null }), 0);
});

test('即时回执：fs 帧那一刻报（via tool），报过的路径轮末不再补报（Windows 上不分大小写）；没有会话 id 的不报', async () => {
  const d = path.join(memDir, 'unit-d.md');
  const e = path.join(memDir, 'unit-e.md');
  writeFileSync(d, '---\nname: unit-d\ndescription: 丁\nmetadata:\n  type: project\n  last_edited_by: agy\n---\n正文\n');
  writeFileSync(e, '---\nname: unit-e\ndescription: 戊\nmetadata:\n  type: project\n  last_edited_by: agy\n---\n正文\n');
  const gen = { sessionId: randomUUID(), events: [] };
  assert.equal(noteAgyToolWrite(ctx, gen, d), 1);
  assert.equal(noteAgyToolWrite(ctx, { events: [] }, d), 0, '没有会话 id 不报');
  assert.equal(noteAgyToolWrite(null, gen, d), 0, '出错不抛');
  // 轮末：d 报过了（大小写不同也算），只补 e
  const dVariant = process.platform === 'win32' ? d.toUpperCase() : d;
  gen.events.push({ type: 'fs', path: dVariant }, { type: 'fs', path: e });
  assert.equal(noteAgyTurnWrites(ctx, gen), 1);
  await settle();
  const edits = M.memoryEdits(ctx, memDir);
  assert.deepEqual([edits['unit-d.md']?.by, edits['unit-d.md']?.via, edits['unit-d.md']?.sure, edits['unit-d.md']?.session], ['agy', 'tool', true, `agy:${gen.sessionId}`]);
  assert.deepEqual([edits['unit-e.md']?.by, edits['unit-e.md']?.via], ['agy', 'turn']);
});

test('假 ACP 写文件剧本（端到端 M9 的管线）：真写盘 + kind:edit 带 diff → 即时回执，台账 by agy / via tool / sure；新写成 claude 的署名被改正成 agy；记忆目录随挂载参数交给 agy', async () => {
  const fileA = path.join(memDir, 'agy-note.md');
  const r = await agyChat(`[MEM_WRITE:${fileA}] [MEM_BODY:agy 记下的事] 记一条`, { cwd: subDir });
  assert.ok(r.sid);
  assert.ok(r.frames.some((f) => f.type === 'fs' && path.resolve(f.path).toLowerCase() === path.resolve(fileA).toLowerCase()), '轮里有 fs 事件');
  assert.match(readFileSync(fileA, 'utf8'), /last_edited_by: agy/);
  // 这次挂载实际交给 agy 的附加目录里有记忆目录（工作目录是 sub，记忆目录在它外面）；挂载说明里有记忆段
  const known = testClient.knownSessions.get(r.sid);
  assert.ok(known && known.additionalDirectories.some((d) => path.resolve(d).toLowerCase() === path.resolve(memDir).toLowerCase()), JSON.stringify(known?.additionalDirectories));
  assert.match(known.systemPromptAppend, /【共用记忆】/);
  await sleep(50);
  await settle();
  const e1 = M.memoryEdits(ctx, memDir)['agy-note.md'];
  assert.deepEqual([e1?.by, e1?.via, e1?.sure, e1?.session], ['agy', 'tool', true, `agy:${r.sid}`]);

  // 变体：新建的一篇 frontmatter 里写成 claude → 即时回执带着写完那一刻的内容哈希，最终内容的哈希对得上 = 确定是 agy 写的，
  // 所以署名又会被改正成 agy（上一轮只有轮末回执、没有哈希钉住时是「不确定、不动」）
  const fileB = path.join(memDir, 'claimed-wrong.md');
  const r2 = await agyChat(`[MEM_WRITE:${fileB}] [MEM_CLAIM:claude] 记一条`, { cwd: spaceDir });
  assert.match(readFileSync(fileB, 'utf8'), /last_edited_by: claude/);
  await sleep(50);
  await settle();
  const e2 = M.memoryEdits(ctx, memDir)['claimed-wrong.md'];
  assert.deepEqual([e2?.by, e2?.via, e2?.sure, e2?.session], ['agy', 'tool', true, `agy:${r2.sid}`]);
  const logB = (await M.memoryLog(ctx, spaceDir, { file: 'claimed-wrong.md', limit: 5 })).entries;
  assert.ok(logB.some((e) => e.by === 'agy' && e.sure && e.claimed === 'claude'), JSON.stringify(logB));
  for (let i = 0; i < 50 && /last_edited_by: claude/.test(readFileSync(fileB, 'utf8')); i++) await sleep(20);
  assert.match(readFileSync(fileB, 'utf8'), /last_edited_by: agy/, '署名被改正');
});

test('agy 用工具写完之后别人随后又改了一次（模拟命令行改写）：不算 agy 写的、不确定，文件不被盖章', async () => {
  const fileC = path.join(memDir, 'overwritten.md');
  const r = await agyChat(`[MEM_WRITE:${fileC}] [MEM_CLAIM:codex] 记一条`, { cwd: spaceDir });
  assert.ok(r.sid);
  // 轮收尾之后、内核定下之前，别人改了正文（署名还是 codex 没动）：最终内容的哈希对不上 agy 写完那一刻的
  const other = '---\nname: overwritten\ndescription: 别人改过\nmetadata:\n  type: project\n  last_edited_by: codex\n---\n\n命令行改写的正文\n';
  writeFileSync(fileC, other);
  await sleep(50);
  await settle();
  const e = M.memoryEdits(ctx, memDir)['overwritten.md'];
  assert.ok(!(e?.by === 'agy' && e?.sure), JSON.stringify(e));
  await sleep(100);
  assert.equal(readFileSync(fileC, 'utf8'), other, '文件一个字节都没被改');
});

test('历史重放不产生回执：看历史（session/load 重放）时那几次改文件的更新不报', async () => {
  const fileD = path.join(memDir, 'replayed.md');
  const r = await agyChat(`[MEM_WRITE:${fileD}] 记一条`, { cwd: spaceDir });
  await sleep(50);
  await settle();
  const before = (await M.memoryLog(ctx, spaceDir, { file: 'replayed.md', limit: 50 })).entries.length;
  assert.ok(before >= 1);
  // 本进程忘掉这个会话的历史，再走「看历史」：没有磁盘文字记录时回落到 session/load 全量重放（假 agy 会把那次 edit 的更新再推一遍）
  testClient.historyUpdates.delete(r.sid);
  const { loadAgySessionDetail } = await import('./sessions.mjs');
  // 数一下重放里真有那次 edit 完成的更新（确认这条测的确实是「重放到了、但没报」）
  let replayedEdits = 0;
  const orig = testClient._handleNotification;
  testClient._handleNotification = function (method, params) {
    if (method === 'session/update' && params?.sessionId === r.sid && params?.update?.sessionUpdate === 'tool_call' && params?.update?.kind === 'edit') replayedEdits++;
    return orig.call(this, method, params);
  };
  let detail;
  try { detail = await loadAgySessionDetail(ctx, r.sid); } finally { testClient._handleNotification = orig; }
  assert.ok(Array.isArray(detail.messages));
  assert.ok(replayedEdits >= 1, '重放里有那次 edit');
  await sleep(50);
  await settle();
  const after2 = (await M.memoryLog(ctx, spaceDir, { file: 'replayed.md', limit: 50 })).entries;
  assert.equal(after2.length, before, JSON.stringify(after2));
});

test('被动轮开工也算「有轮开工」：这个空间还没有记忆目录时建好', async () => {
  const space3 = path.join(vaultDir, 'space3');
  mkdirSync(space3, { recursive: true });
  setCollabSpace(ctx, { path: space3, on: true });
  for (let i = 0; i < 50 && !readSpaces(ctx).find((s) => s.memorySource && path.resolve(s.path) === path.resolve(space3)); i++) await sleep(20);
  const mem3 = path.join(space3, 'memory');
  buildAgySessionTooling({ ctx, settings: {}, cwd: space3 });
  assert.equal(existsSync(mem3), false, '只挂载不建');
  const sid = randomUUID();
  noteSessionMeta(ctx.agyDir, sid, { cwd: space3 });
  const m = _putMonitorForTest(ctx, sid, { client: { historyUpdates: new Map(), mountedSessions: new Map(), cancelSession() {}, hasActiveTurn: () => false, dataDir: '' } });
  try {
    m.createPassive();
    assert.ok(existsSync(path.join(mem3, 'MEMORY.md')), '被动轮开工时建了骨架');
    m.closePassive({ status: 'completed', notify: false });
  } finally { m.drop(); }
});
