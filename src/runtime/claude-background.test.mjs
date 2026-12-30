// Claude 会话的后台标记：存取、列表怎么分、改标记只认自己的会话、收尾不通知。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'claude-bg-'));
const claude = path.join(root, 'claude'), data = path.join(root, 'data'), vault = path.join(root, 'vault'), users = path.join(root, 'users');
for (const d of [claude, data, vault, users]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { BRIDGE_DATA_ROOT: data, BRIDGE_USERS_ROOT: users, VAULT_PATH: vault, CLAUDE_CONFIG_DIR: claude });

const gen = await import('./gen.mjs');
const { leaveBackground, setClaudeBackground, splitBackground } = await import('./claude-background.mjs');
const { contextFor } = await import('./identity.mjs');
const { noticeRunEnd, recentNotices, _resetNotices } = await import('./notices.mjs');
const { sessionQuestions } = await import('./questions.mjs');
const { setClaudeSettings } = await import('./claude-settings.mjs');
const { busTap } = await import('./bus.mjs');
const { registerOverviewRoutes } = await import('../routes/overview.mjs');
test.after(() => { rmSync(root, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 100).unref(); });

gen.initSessionStores(data);
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const stored = () => JSON.parse(readFileSync(path.join(data, 'background-sessions.json'), 'utf8'));
/** 在某个工作目录名下放一条会话文件 */
function transcript({ cwd, configDir }, id) {
  const dir = path.join(configDir || claude, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: '你好' } }) + '\n');
}

test('标记落盘，重启后还在；除名只在真有时返回 true', () => {
  const id = uuid(1);
  gen.markBackgroundSession(id);
  gen.markBackgroundSession(id);
  gen.markBackgroundSession('');
  assert.deepEqual(stored(), [id]);
  gen.backgroundSessions.clear();
  gen.initSessionStores(data);
  assert.equal(gen.isBackgroundSession(id), true);
  assert.equal(gen.clearBackgroundSession(id), true);
  assert.equal(gen.clearBackgroundSession(id), false);
  assert.deepEqual(stored(), []);
});

test('标得再多也不淘汰：最早开的那条不会自己跳回列表', () => {
  const ids = Array.from({ length: 2050 }, (_, i) => uuid(5000 + i));
  for (const id of ids) gen.markBackgroundSession(id);
  assert.equal(ids.every((id) => gen.isBackgroundSession(id)), true);
  for (const id of ids) gen.backgroundSessions.delete(id);
});

test('分列表：后台的单独一份，等人处理的留在主列表', () => {
  const rows = [1, 2, 3, 4].map((n) => ({ id: uuid(10 + n) }));
  gen.markBackgroundSession(rows[1].id);
  gen.markBackgroundSession(rows[2].id);
  const r = splitBackground(null, rows, (id) => id === rows[2].id);
  assert.deepEqual(r.shown.map((x) => x.id), [rows[0], rows[2], rows[3]].map((x) => x.id));
  assert.deepEqual(r.background.map((x) => x.id), [rows[1].id]);
});

test('改标记只认自己的会话：别人的、不存在的都是 null，标记不动', () => {
  const admin = contextFor({ kind: 'admin' });
  const member = contextFor({ kind: 'user', user: 'u-bg', name: 'bo', tier: 'pro', agents: ['claude'] });
  const mine = uuid(21), theirs = uuid(22);
  transcript(admin, mine);
  transcript(member, theirs);
  gen.markBackgroundSession(mine);
  gen.markBackgroundSession(theirs);
  assert.equal(setClaudeBackground(member, mine, false), null);
  leaveBackground(member, mine);
  assert.equal(gen.isBackgroundSession(mine), true, '成员动不了管理员的');
  assert.equal(setClaudeBackground(admin, uuid(99), true), null, '不存在的不能先占上');
  assert.equal(gen.isBackgroundSession(uuid(99)), false);
  assert.equal(setClaudeBackground(member, theirs, false), false);
  assert.equal(gen.isBackgroundSession(theirs), false);
  leaveBackground(admin, mine);
  assert.equal(gen.isBackgroundSession(mine), false);
});

test('后台会话完成、出错都不通知，提问照常；转回普通后恢复', () => {
  _resetNotices();
  const sid = uuid(31), ctx = { key: 'admin' }, done = [{ type: 'done', result: 'ok' }];
  gen.markBackgroundSession(sid);
  noticeRunEnd(ctx, { sessionId: sid, events: done });
  noticeRunEnd(ctx, { sessionId: sid, events: [{ type: 'done', result: 'boom', isError: true }] });
  assert.equal(recentNotices('admin').length, 0);
  sessionQuestions.set(sid, { qid: 'q-bg', kind: 'permission', ownerKey: 'admin', questions: [{ question: '允许写文件？' }], ts: 1 });
  assert.deepEqual(recentNotices('admin').map((n) => n.kind), ['permission']);
  sessionQuestions.delete(sid);
  gen.clearBackgroundSession(sid);
  noticeRunEnd(ctx, { sessionId: sid, events: done });
  assert.ok(recentNotices('admin').some((n) => n.kind === 'done' && n.sessionId === sid));
});

test('用户关闭了后台会话：不分列表、照常通知、标不上只能取消；标记不清，重新打开就恢复；拨动时推一帧让各端重拉', () => {
  _resetNotices();
  const seen = [];
  busTap((key, e) => { if (e.type === 'session.background') seen.push([key, e]); });
  const admin = contextFor({ kind: 'admin' });
  const bg = uuid(41), plain = uuid(42), left = uuid(43), never = () => false;
  for (const id of [bg, plain, left]) transcript(admin, id);
  gen.markBackgroundSession(bg); gen.markBackgroundSession(left);
  const rows = [bg, plain].map((id) => ({ id }));
  const end = (sessionId) => noticeRunEnd(admin, { sessionId, events: [{ type: 'done', result: 'ok' }] });

  setClaudeSettings(admin, { backgroundSessions: false });
  try {
    assert.deepEqual(splitBackground(admin, rows, never), { shown: rows, background: [] });
    end(bg);
    assert.deepEqual(recentNotices('admin').map((n) => [n.kind, n.sessionId]), [['done', bg]]);
    assert.equal(setClaudeBackground(admin, plain, true), false);
    assert.equal(gen.isBackgroundSession(plain), false, '标不上，免得打开开关时它突然从列表里消失');
    const g = { sessionId: bg, done: false, events: [], subscribers: new Set(), abort: new AbortController() };
    gen.tryStartGen('admin', g);
    const handlers = {};
    registerOverviewRoutes({ on: (m, p, fn) => { handlers[p] = fn; } }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
    let body = '';
    handlers['/api/active']({ headers: {}, url: '/api/active' }, { writeHead() {}, end(s) { body = s; } }, new URL('http://x/api/active'));
    g.done = true;
    assert.deepEqual(JSON.parse(body).runs.map((r) => [r.sessionId, 'background' in r]), [[bg, false]], '手机照常为它拉起常驻通知');
    leaveBackground(admin, left);
    assert.deepEqual([gen.isBackgroundSession(left), gen.isBackgroundSession(bg)], [false, true], '用户发过话的照样转为普通会话，其余标记留着');
  } finally { setClaudeSettings(admin, { backgroundSessions: true }); }

  assert.deepEqual(splitBackground(admin, rows, never).background, [{ id: bg }]);
  _resetNotices();
  end(bg);
  assert.equal(recentNotices('admin').length, 0);
  setClaudeSettings(admin, { autoContinueOnLimit: false });
  assert.deepEqual(seen.filter(([, e]) => e.all).map(([key, e]) => [key, e.sessionId]), [['admin', undefined], ['admin', undefined]], '关、开各一次，改别的设置不推');
  gen.clearBackgroundSession(bg);
});
