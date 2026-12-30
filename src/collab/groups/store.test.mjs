// 组记录：落盘读回、按账号分开、规整与上限、历史、300 条裁剪、id 推法。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GROUPS_FILE, GROUP_RE, LIMITS, groupIdFor, newGroupId, records, recordById, upsertRecord, pushHistory, cleanRecord, storeRev,
  onGroupsChange, flushGroupsNow, _resetGroups, _reloadGroups,
} from './store.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-store-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const admin = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'admin') };
const bob = { kind: 'user', key: 'u:bob', dataDir: path.join(tmp, 'bob') };
const P = { agent: 'claude', sid: 'aaaaaaaa-0000-4000-8000-000000000001' };

test('id：由规划者 ref 推出来的稳定、形如 grp_<8hex>；随机的也合格式', () => {
  const a = groupIdFor('claude', P.sid);
  assert.match(a, GROUP_RE);
  assert.equal(a, groupIdFor('claude', P.sid));
  assert.notEqual(a, groupIdFor('agy', P.sid));
  assert.match(newGroupId(), GROUP_RE);
});

test('不给 create 就不建；建了落盘（400ms 合并写），读回一样；按账号分开', () => {
  const id = groupIdFor('claude', P.sid);
  assert.equal(upsertRecord(admin, id, () => {}), null);
  let seen = 0;
  const off = onGroupsChange((ctx, rec) => { if (ctx === admin && rec.id === id) seen++; });
  const r0 = storeRev(admin);
  const r = upsertRecord(admin, id, (d) => { d.goal = '给主页加协作通览'; d.goalBy = 'user'; }, { space: '/w/space', planner: P });
  off();
  assert.equal(seen, 1);
  assert.ok(storeRev(admin) > r0);
  assert.deepEqual(r.roots, [P], '没给锚点就是规划者');
  assert.equal(r.goal, '给主页加协作通览');
  assert.equal(r.board.rev, 0);
  flushGroupsNow();
  const file = path.join(admin.dataDir, GROUPS_FILE);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).groups.length, 1);
  _reloadGroups();
  assert.equal(recordById(admin, id).goal, '给主页加协作通览');
  assert.deepEqual(records(bob), []);
  assert.ok(!existsSync(path.join(bob.dataDir, GROUPS_FILE)));
});

test('规整：超长截断、坏字段丢掉、决定 30 条 / 建议各 20 条封顶、历史 30 条', () => {
  const r = cleanRecord({
    id: 'grp_0000000a', space: '/w', planner: { agent: 'Bad Agent', sid: 'x' }, roots: [{ agent: 'agy', sid: 'agy-sess-0001' }, { sid: 'short' }],
    goal: 'g'.repeat(LIMITS.GOAL + 1), goalBy: 'robot', strict: 'yes',
    board: {
      plan: 'p'.repeat(LIMITS.PLAN + 10),
      decisions: Array.from({ length: 40 }, (_, i) => ({ at: i, by: 'user', text: 'd' + i })),
      suggestions: Array.from({ length: 30 }, (_, i) => ({ id: 's' + i, at: i, by: 'claude:' + P.sid, text: 's', done: i % 2 === 0 })),
    },
    history: Array.from({ length: 40 }, (_, i) => ({ at: i, by: 'user', field: i % 2 ? 'plan' : 'bogus', before: 'x' })),
  });
  assert.equal(r.planner, null, 'agent 不对时按 claude 认，但 sid 不合格整个丢');
  assert.deepEqual(r.roots, [{ agent: 'agy', sid: 'agy-sess-0001' }]);
  assert.equal(r.goal.length, LIMITS.GOAL);
  assert.equal(r.goalBy, '');
  assert.equal(r.strict, false);
  assert.equal(r.board.plan.length, LIMITS.PLAN);
  assert.equal(r.board.decisions.length, LIMITS.DECISIONS);
  assert.equal(r.board.decisions[0].text, 'd10', '留最新的 30 条');
  assert.equal(r.board.suggestions.filter((s) => !s.done).length, 15);
  assert.equal(r.board.suggestions.filter((s) => s.done).length, 15);
  assert.equal(r.history.length, 20, '不认识的字段丢掉');
  assert.equal(cleanRecord({ id: 'nope' }), null);
});

test('pushHistory：before 截 200 字、30 条封顶', () => {
  const rec = { history: [] };
  for (let i = 0; i < 35; i++) pushHistory(rec, 'user', 'plan', 'x'.repeat(300));
  assert.equal(rec.history.length, LIMITS.HISTORY);
  assert.equal(rec.history[0].before.length, LIMITS.HISTORY_TEXT);
  pushHistory(rec, 'user', 'bogus', 'x');
  assert.equal(rec.history.length, LIMITS.HISTORY);
});

test('读入时：归档超过 90 天的丢掉；超过 300 条先丢归档的、再丢最久没动的', () => {
  _resetGroups();
  const ctx = { kind: 'admin', key: 'admin2', dataDir: path.join(tmp, 'admin2') };
  mkdirSync(ctx.dataDir, { recursive: true });
  const now = Date.now();
  const groups = [];
  groups.push({ id: 'grp_00000001', space: '/w', archived: true, archivedAt: now - 100 * 86400_000, updatedAt: now });
  groups.push({ id: 'grp_00000002', space: '/w', archived: true, archivedAt: now - 1000, updatedAt: now });
  for (let i = 0; i < 300; i++) groups.push({ id: 'grp_1' + String(i).padStart(7, '0'), space: '/w', updatedAt: now - i * 1000 });
  writeFileSync(path.join(ctx.dataDir, GROUPS_FILE), JSON.stringify({ v: 1, groups }));
  const list = records(ctx);
  assert.equal(list.length, LIMITS.RECORDS);
  assert.ok(!list.some((r) => r.id === 'grp_00000001'), '归档 90 天以上的读入就丢');
  assert.ok(!list.some((r) => r.id === 'grp_00000002'), '超了先丢归档的');
  assert.ok(list.some((r) => r.id === 'grp_10000000'));
});
