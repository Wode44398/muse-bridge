import test from 'node:test';
import assert from 'node:assert/strict';
import { alignBackground, loadBackgroundRows, findSessionRow, filterBackgroundRows, withoutBackground } from './background-list.js';

const row = (sessionId, more = {}) => ({ sessionId, title: sessionId, ...more });
const bg = (sessionId) => row(sessionId, { background: true });
const state = (o = {}) => ({ sessions: [], backgroundSessions: [], backgroundCount: 0, backgroundOpen: false, ...o });
function apiOf(rows, { old = false, fail = false } = {}) {
  const calls = [];
  return { calls, listSessions: async (q) => { calls.push(q); if (fail) throw new Error('断网'); return old ? { sessions: [row('普通')] } : { sessions: rows, backgroundCount: rows.length }; } };
}

test('收起时只记数量，不多发请求；展开后跟着主列表一起刷新', async () => {
  const api = apiOf([bg('b1')]);
  const agy = state();
  await alignBackground(agy, api, { sessions: [], backgroundCount: 1 });
  assert.equal(agy.backgroundCount, 1);
  assert.equal(api.calls.length, 0);
  agy.backgroundOpen = true;
  await alignBackground(agy, api, { sessions: [], backgroundCount: 1 });
  assert.deepEqual(api.calls, [{ background: true }]);
  assert.deepEqual(agy.backgroundSessions.map((s) => s.sessionId), ['b1']);
});

test('正开着或在跑的后台会话不留在主列表；刚新建、服务端还没收录的照留，取列表期间新插的行也不丢', async () => {
  const agy = state({ sessions: [row('b1'), row('new'), row('a')] });
  const api = apiOf([bg('b1')]);
  const ask = api.listSessions;
  api.listSessions = async (q) => { agy.sessions = [row('later'), ...agy.sessions]; return ask(q); };
  await alignBackground(agy, api, { sessions: [row('a')], backgroundCount: 1 });
  assert.deepEqual(agy.sessions.map((s) => s.sessionId), ['later', 'new', 'a']);
});

test('等人处理的后台会话由服务端放回主列表，对齐时不撤', async () => {
  const agy = state({ sessions: [bg('w')], backgroundSessions: [bg('w')] });
  await alignBackground(agy, apiOf([bg('w'), bg('b1')]), { sessions: [bg('w')], backgroundCount: 2 });
  assert.deepEqual(agy.sessions.map((s) => s.sessionId), ['w']);
});

test('没有后台会话、老服务端、取不到时都不影响主列表', async () => {
  const api = apiOf([]);
  const agy = state({ sessions: [row('x')], backgroundSessions: [bg('b1')], backgroundCount: 1, backgroundOpen: true });
  await alignBackground(agy, api, { sessions: [] });
  assert.equal(api.calls.length, 0);
  assert.deepEqual([agy.sessions.length, agy.backgroundSessions, agy.backgroundCount], [1, [], 0]);
  const old = state();
  await loadBackgroundRows(old, apiOf([], { old: true }));
  assert.deepEqual([old.backgroundSessions, old.backgroundCount], [[], 0]);
  const off = state({ sessions: [row('x')], backgroundOpen: true });
  await alignBackground(off, apiOf([], { fail: true }), { sessions: [], backgroundCount: 1 });
  assert.deepEqual([off.sessions.length, off.backgroundCount], [1, 1]);
});

test('取消后台：移到主列表、数量减一；临时回到主列表的那条原位去掉标记', () => {
  const agy = state({ sessions: [row('a')], backgroundSessions: [bg('b1'), bg('b2')], backgroundCount: 2 });
  const next = withoutBackground(agy, 'b1');
  assert.deepEqual(next.sessions, [row('b1'), row('a')]);
  assert.deepEqual(next.backgroundSessions, [bg('b2')]);
  assert.equal(next.backgroundCount, 1);
  const waiting = withoutBackground(state({ sessions: [row('a'), bg('w')], backgroundCount: 3 }), 'w');
  assert.deepEqual(waiting.sessions, [row('a'), row('w')]);
  assert.equal(waiting.backgroundCount, 3);
  assert.equal(withoutBackground(agy, 'a'), null);
});

test('按 id 找行两份都看；搜索按标题和文件夹过滤', () => {
  const agy = state({ sessions: [row('a')], backgroundSessions: [bg('b1')] });
  assert.equal(findSessionRow(agy, 'b1').background, true);
  assert.equal(findSessionRow(agy, 'zz'), null);
  const rows = [row('1', { title: '群聊 Bot' }), row('2', { cwd: 'D:/work/bot' }), row('3')];
  assert.deepEqual(filterBackgroundRows(rows, ' BOT ').map((s) => s.sessionId), ['1', '2']);
  assert.equal(filterBackgroundRows(rows, ''), rows);
});
