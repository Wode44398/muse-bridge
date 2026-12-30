// 工作组的四个内核钩子：协作空间外一律「什么都不做」（addenda ''、target null、brief 原 background、gone 不写盘）；
// 协作空间里各自生效；内核还没有 setGroupHooks 时登记是空操作、模块照样能加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-hooks-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const F = await import('../runtime/session-family.mjs');
const C = await import('./calls.mjs');
const S = await import('./spaces.mjs');
const { _setTitleResolver } = await import('./claude-driver.mjs');
const G = await import('./groups.mjs');

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setTitleResolver(async () => '规划者');
const space = path.join(tmp, 'work', 'space');
const outside = path.join(tmp, 'work', 'outside');
for (const d of [space, outside]) mkdirSync(d, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: space, agents: ['claude'], configDir: path.join(tmp, 'cfg') };
const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const Q = 'bbbbbbbb-0000-4000-8000-000000000001';
const Q1 = 'bbbbbbbb-0000-4000-8000-000000000002';
function spawnLink(parent, child, ws) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid: child, title: '子' }, brief: { title: '子', text: 't' }, ws, state: 'running' });
  F.addLink(ctx, child, { parent, title: '子', kind: 'fresh', call: c.id });
  G.invalidateGroups(ctx);
}
const H = G.groupHooks;
const groupsFile = () => path.join(ctx.dataDir, G.GROUPS_FILE);

test('导入时登记钩子：内核还没有 setGroupHooks 就是空操作（不抛、回 false）；有就登进去', () => {
  assert.equal(typeof F.setGroupHooks === 'function', G.registerGroupHooks());
  let got = null;
  G._setKernelForTest({ setGroupHooks: (h) => { got = h; return true; } });
  try { assert.equal(G.registerGroupHooks(), true); assert.equal(got, H); } finally { G._setKernelForTest(null); }
  assert.deepEqual(Object.keys(H).sort(), ['addenda', 'attached', 'brief', 'gone', 'leaving', 'memberGroup', 'members', 'paused', 'settled', 'target']);
});

test('协作空间外（一个协作空间都没有）：四个钩子什么都不做', () => {
  spawnLink(P, C1, space);
  assert.equal(H.addenda(ctx, 'claude', P), '');
  const g = G.idForPlanner(ctx, 'claude', P);
  assert.equal(H.target(ctx, g), null, '不成组：解析不到（不能把 grp_ 原样还给内核）');
  assert.equal(H.brief(ctx, { agent: 'claude', sid: P }, '原背景'), '原背景');
  assert.equal(H.brief(ctx, { agent: 'claude', sid: P }, undefined), undefined, '原样返回（连 undefined 也是）');
  H.gone(ctx, P, 'claude', F.childrenOf(ctx, P));
  assert.ok(!existsSync(groupsFile()), 'gone 不写盘');
});

test('协作空间外（有协作空间、但这个会话不在里面）：同样什么都不做', () => {
  S.setSpace(ctx, { path: space, on: true });
  spawnLink(Q, Q1, outside);
  assert.equal(H.addenda(ctx, 'claude', Q), '');
  assert.equal(H.target(ctx, 'grp_00000000'), null, '没有这个组：null');
  assert.equal(H.target(ctx, 'claude:' + Q), null, '不是 grp_ 写法：null');
  assert.equal(H.brief(ctx, { agent: 'claude', sid: Q, cwd: outside }, 'bg'), 'bg');
  H.gone(ctx, Q, 'claude', F.childrenOf(ctx, Q));
  assert.ok(!existsSync(groupsFile()), 'gone 不写盘');
});

test('协作空间里：addenda 给规划者摘要块、target 换成规划者、brief 加组头、gone 让组空着', () => {
  const id = G.idForPlanner(ctx, 'claude', P);
  assert.match(H.addenda(ctx, 'claude', P), /^<group-board /);
  assert.equal(H.addenda(ctx, 'claude', C1), '', '组员不给');
  assert.equal(H.target(ctx, id), 'claude:' + P);
  assert.match(H.brief(ctx, { agent: 'claude', sid: P }, 'bg'), /^【工作组】[\s\S]*\n\nbg$/);
  H.gone(ctx, P, 'claude', F.childrenOf(ctx, P));
  assert.ok(existsSync(groupsFile()) || G.groupRecordById(ctx, id));
  assert.equal(G.groupById(ctx, id).planner.vacant, true);
  assert.deepEqual(H.target(ctx, id), { vacant: true }, '规划者空缺');
});

test('钩子里出错：按不在组里处理、不抛', () => {
  G._setKernelForTest({ snapshot: () => { throw new Error('boom'); }, familyLink: () => { throw new Error('boom'); } });
  try {
    assert.equal(H.addenda(ctx, 'claude', P), '');
    assert.equal(H.target(ctx, 'grp_12345678'), null);
    assert.equal(H.brief(ctx, { agent: 'claude', sid: 'dddddddd-0000-4000-8000-000000000001' }, 'bg'), 'bg');
    assert.doesNotThrow(() => H.gone(ctx, 'dddddddd-0000-4000-8000-000000000001', 'claude', []));
  } finally { G._setKernelForTest(null); }
});
