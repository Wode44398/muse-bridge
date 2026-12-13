// 共用记忆的 bridge 操作与 files.* 的调用方头（协作第 5 期 M1）：
//   · collab.memory / memory_log / memory_audit：只读、会话里能调；ws 缺省取调用会话的工作目录；空间外 on:false 带说明；
//   · collab.space_set 的 memoryDir：外部调用能钉、会话里调也能钉（12-13）；
//   · files.write 经进程内请求走文件路由：会话里调 → 带 x-bridge-actor，台账记到那个会话；外部调用 → 不带，认不出是谁改的，记成不确定（op）。
// 本文件不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-collab-memory-ops-'));
process.env.BRIDGE_DATA_ROOT = path.join(root, 'data');   // 管理员的数据目录就是数据根：工作目录别放在它下面（记忆目录不许落在数据目录里）
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.VAULT_PATH = path.join(root, 'vault');
process.env.BRIDGE_MODULES_SKIP = 'all';
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
for (const k of ['CLAUDE_CONFIG_DIR', 'USERPROFILE', 'HOME']) process.env[k] = path.join(root, 'home');
for (const k of Object.keys(process.env)) if (/^(ANTHROPIC_|_CLAUDE_)/.test(k)) delete process.env[k];
for (const d of ['data', 'home', 'vault', 'work/space', 'work/plain']) mkdirSync(path.join(root, d), { recursive: true });

const { contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { registerFileRoutes } = await import('../routes/files.mjs');
const { setInternalRouter } = await import('./internal.mjs');
const { tryStartGen } = await import('../runtime/gen.mjs');
const { _setPluginStoreFile } = await import('../collab/spaces.mjs');
const { setCollabSpace } = await import('../collab/service.mjs');
const M = await import('../collab/memory/index.mjs');
const { callOp } = await import('./registry.mjs');
await import('./ops/index.mjs');

_setPluginStoreFile(path.join(root, 'no-plugin.json'));
let clock = Date.parse('2026-12-06T09:00:00Z');
M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
after(async () => {
  try { await M._tickJournal(); M.flushLedgersNow(); } catch {}
  await M._resetMemory();
  try { rmSync(root, { recursive: true, force: true }); } catch {}
});

const ADMIN = { kind: 'admin' };
const identify = (req) => (req.headers && req.headers.authorization === 'none' ? { kind: 'none' } : ADMIN);
const router = createRouter();
registerFileRoutes(router, { identify });
setInternalRouter(router);

const ctx = contextFor(ADMIN);   // 和文件路由认出来的是同一个身份（同一个数据目录）
const space = path.join(root, 'work', 'space');
const plain = path.join(root, 'work', 'plain');
const mem = path.join(space, 'memory');
const SID = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const external = { via: 'http', identity: ADMIN };
const fromSession = (extra = {}) => ({ via: 'mcp', identity: ADMIN, sessionId: SID, ...extra });
const op = (name, args, env) => callOp(ctx, name, args, env);
const codeOf = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code; } };
const later = async () => { clock += 5000; await M._tickJournal(); };

test('collab.space_set 的 memoryDir：外部调用能钉、返回定完之后的；会话里调也能钉（12-13）', async () => {
  setCollabSpace(ctx, { path: space, on: true });
  M.ensureMemoryDir(M.memoryForSync(ctx, space), ctx);
  const bySession = await op('collab.space_set', { path: space, on: true, memoryDir: path.join(space, 'x') }, fromSession());
  assert.deepEqual([bySession.space.memorySource, path.resolve(bySession.space.memoryDir)], ['pinned', path.resolve(path.join(space, 'x'))]);
  const pin = await op('collab.space_set', { path: space, on: true, memoryDir: path.join(space, 'notes') }, external);
  assert.equal(pin.space.memorySource, 'pinned');
  const back = await op('collab.space_set', { path: space, on: true, memoryDir: '' }, external);
  assert.deepEqual([back.space.memorySource, path.resolve(back.space.memoryDir)], ['workspace', path.resolve(mem)]);
  assert.equal(await codeOf(op('collab.space_set', { path: space, on: true, memoryDir: 'rel' }, external)), 'bad_args');
});

test('files.write：会话里调带调用方头 → 记到那个会话；外部调用 → 记成不确定（op）', async () => {
  tryStartGen(ctx.key, { sessionId: SID, done: false, events: [], subscribers: new Set(), collabCwd: space, startedAt: Date.now() });
  assert.equal((await op('files.write', { ws: space, path: 'memory/from-session.md', content: '---\nname: from-session\n---\n会话写的\n' }, fromSession())).created, true);
  assert.equal((await op('files.write', { ws: space, path: 'memory/from-outside.md', content: '外部调用写的\n' }, external)).created, true);
  assert.equal((await op('files.write', { ws: space, path: 'memory/from-session.md', content: '改一下\n', overwrite: true }, fromSession())).overwritten, true);
  await later();
  const log = await op('collab.memory_log', { ws: space }, external);
  const by = {};
  for (const e of [...log.entries].reverse()) by[e.file] = [e.by, e.session || null, e.via, e.op];
  assert.deepEqual(by['from-session.md'], ['claude', 'claude:' + SID, 'op', 'create']);
  assert.deepEqual(by['from-outside.md'], [null, null, 'op', 'create']);

  // agy 会话经它的工具中枢调（instance:'agy'）：记到 agy 那个会话
  const AG = 'agy-sess-0001';
  await op('files.write', { ws: space, path: 'memory/from-agy.md', content: 'agy 写的\n' }, { via: 'mcp', identity: ADMIN, instance: 'agy', sessionId: AG });
  await later();
  const e = (await op('collab.memory_log', { ws: space, file: 'from-agy.md' }, external)).entries[0];
  assert.deepEqual([e.by, e.session, e.via], ['agy', 'agy:' + AG, 'op']);
});

test('collab.memory / memory_log / memory_audit：ws 缺省取调用会话的工作目录；空间外 on:false 带说明；外部调用不给 ws = 身份的工作目录', async () => {
  const v = await op('collab.memory', {}, fromSession());
  assert.equal(v.on, true);
  assert.equal(path.resolve(v.dir), path.resolve(mem));
  assert.match(v.rules, /共用记忆/);
  assert.match(v.rules, /last_edited_by/);
  assert.ok(v.latest && v.latest.file);
  assert.ok('audit' in v);
  // agy 会话调：规矩按 agy 写
  const ag = await op('collab.memory', { ws: space }, { via: 'mcp', identity: ADMIN, instance: 'agy', sessionId: 'agy-sess-0001' });
  assert.match(ag.rules, /agy/);
  // 空间外
  const off = await op('collab.memory', { ws: plain }, external);
  assert.equal(off.on, false);
  assert.equal(off.reason, 'none');
  assert.match(off.note, /不在协作空间/);
  assert.equal((await op('collab.memory_log', { ws: plain }, external)).on, false);
  // 会话里调却认不出工作目录（首轮还没会话 id）：要给 ws
  assert.equal(await codeOf(op('collab.memory', {}, { via: 'mcp', identity: ADMIN })), 'bad_args');
  assert.equal(await codeOf(op('collab.memory', { ws: path.join(root, 'nope') }, external)), 'not_found');
  // 台账：只看一篇、翻页
  const one = await op('collab.memory_log', { file: 'from-outside.md' }, fromSession());
  assert.deepEqual(one.entries.map((x) => x.file), ['from-outside.md']);
  const page = await op('collab.memory_log', { limit: 1 }, fromSession());
  assert.equal(page.entries.length, 1);
  assert.equal(page.more, true);
  const next = await op('collab.memory_log', { limit: 1, before: page.entries[0].seq }, fromSession());
  assert.ok(next.entries[0].seq < page.entries[0].seq);
  // 体检：现跑，回明细
  const a = await op('collab.memory_audit', {}, fromSession());
  assert.equal(a.on, true);
  assert.ok(Array.isArray(a.items));
  assert.equal(typeof a.errors, 'number');
});
