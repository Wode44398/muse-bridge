// 删除会话：转录之外，整份清理途中被杀留下的临时文件（会话原文的副本）也一起删。
// 真路由器 + 真路由。本文件不能静态 import bridge 的运行时模块：环境变量要先于它们设好。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-delete-'));
const dirs = Object.fromEntries(['data', 'vault', 'users', 'claude', 'home'].map((k) => [k, path.join(tmp, k)]));
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data,
  VAULT_PATH: dirs.vault,
  BRIDGE_USERS_ROOT: dirs.users,
  CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home,
  HOME: dirs.home,
  BRIDGE_MODULES_SKIP: 'all',
  BRIDGE_NO_ROUTINES: '1',
  BRIDGE_DESKTOP_MIRROR: '0',
});

const { createRouter } = await import('../runtime/router.mjs');
const { registerSessionRoutes } = await import('./sessions.mjs');
const { sessionsDir } = await import('../runtime/paths.mjs');
const { contextFor } = await import('../runtime/identity.mjs');
const { addLink, familyLink } = await import('../runtime/session-family.mjs');
const { busTap } = await import('../runtime/bus.mjs');

const projDir = sessionsDir(dirs.vault, dirs.claude);
fs.mkdirSync(projDir, { recursive: true });
const put = (name) => fs.writeFileSync(path.join(projDir, name), '{"type":"user","uuid":"a","message":{"role":"user","content":"原文"}}\n');

const router = createRouter();
registerSessionRoutes(router, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const del = async (id) => (await fetch(`http://127.0.0.1:${server.address().port}/api/session/delete`, { method: 'POST', body: JSON.stringify({ id }) })).status;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const { pid: dead } = spawnSync(process.execPath, ['-e', '']);

test('原文的临时副本一份不留，写它的进程号还活着的也删；别的会话的不碰', async () => {
  const [a, b] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const other = [`${b}.jsonl`, `${b}.jsonl.${dead}.0011aabb.tmp`];
  for (const f of [`${a}.jsonl`, `${a}.jsonl.${dead}.0011aabb.tmp`, `${a}.jsonl.${process.ppid}.0011aabb.tmp`, `${a}.jsonl.tmp`, ...other]) put(f);
  assert.equal(await del(a), 200);
  assert.deepEqual(fs.readdirSync(projDir).sort(), other.sort());
});

test('临时文件删不掉：会话照样删成', async () => {
  const sid = '33333333-3333-4333-8333-333333333333';
  put(`${sid}.jsonl`);
  fs.mkdirSync(path.join(projDir, `${sid}.jsonl.${dead}.0011aabb.tmp`));   // 目录：不带 recursive 的删除会报错
  assert.equal(await del(sid), 200);
  assert.equal(fs.existsSync(path.join(projDir, `${sid}.jsonl`)), false);
});

test('会话树跟着清，侧栏收得到「没了」的事件', async () => {
  const [sid, parent, kid] = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'];
  const ctx = contextFor({ kind: 'admin' });
  put(`${sid}.jsonl`);
  addLink(ctx, sid, { parent, title: '子' });
  addLink(ctx, kid, { parent: sid, title: '孙' });
  const got = [];
  const off = busTap((key, ev) => { if (key === ctx.key && ev.type === 'family') got.push([ev.sessionId, ev.child, ev.agent, ev.gone]); });
  try { assert.equal(await del(sid), 200); } finally { off(); }
  assert.deepEqual([familyLink(ctx, sid), familyLink(ctx, kid)], [null, null]);
  assert.deepEqual(got, [[parent, sid, 'claude', true], [sid, kid, 'claude', true]]);
});

test('临时对话在回收站放满期限、对话记录真删了才移出会话树；恢复过、记录还在的留着', async () => {
  const quick = await import('../claude-quick.mjs');
  const { setClaudeSettings } = await import('../runtime/claude-settings.mjs');
  const ctx = contextFor({ kind: 'admin' });
  const DAY = 24 * 3600e3, now = Date.now(), past = now - 31 * DAY;
  const bucket = (sid) => {
    const b = quick.quickProject(ctx);
    const dir = sessionsDir(b.path, ctx.configDir);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sid}.jsonl`);
    fs.writeFileSync(file, '{"type":"user","message":{"role":"user","content":"问"}}\n');
    for (const p of [file, b.path]) fs.utimesSync(p, new Date(past - 31 * DAY), new Date(past - 31 * DAY));
    return { path: b.path, file };
  };
  const [lost, back, parent] = ['77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888', '99999999-9999-4999-8999-999999999999'];
  const a = bucket(lost), b = bucket(back);
  for (const id of [lost, back]) addLink(ctx, id, { parent, title: id.slice(0, 4) });
  assert.equal((await quick.pruneQuick(ctx, { now: past })).recycled, 2, '前提：31 天前进了回收站');
  fs.mkdirSync(b.path, { recursive: true });   // 恢复过：桶回到了列表里，回收站里那份还没清
  setClaudeSettings(ctx, { quickRetention: 'never' });   // 改清理方式 = 当场跑一轮
  for (let i = 0; i < 200 && (fs.existsSync(a.file) || familyLink(ctx, lost)); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(fs.existsSync(a.file), false);
  assert.equal(familyLink(ctx, lost), null);
  assert.ok(fs.existsSync(b.file));
  assert.ok(familyLink(ctx, back));
});
