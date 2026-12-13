// 回放台的夹具整场走一遍（web/scripts/collab-qa/fixtures.mjs → 真的协作 store）：每一拍的视图都自洽；
// 剧本按「服务端同一拍带上工作组」与「老服务端两条推送」两种方式回放，动效事件一样、成员不会先当成散会话闪一下；
// 剧本收尾时看过规划者的结果、回主页后发出已读。夹具改坏了、或数据层与夹具对不上，这里先红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHub } from '../../../scripts/collab-qa/harness.mjs';
import { SCENES } from '../../../scripts/collab-qa/fixtures.mjs';
import { toCommands, rebase } from '../../../scripts/collab-qa/player.mjs';
import { KEY, T0, ref } from '../../../scripts/collab-qa/make.mjs';

const ST = new Set(['run', 'need', 'bg', 'done', 'seen', 'err', 'idle']);
const GLYPHS = new Set(['shell', 'edit', 'read', 'search', 'view', 'plan', 'wait', '']);

function checkView(v, where) {
  const seen = new Set();
  for (const sp of v.spaces) {
    assert.ok(sp.id && typeof sp.name === 'string' && sp.name, `${where}：工作空间有名字`);
    for (const gid of sp.groups) {
      const G = v.groups[gid];
      assert.ok(G, `${where}：组 ${gid} 在`);
      assert.equal(G.ws, sp.id);
      for (const sid of [G.planner, ...G.members]) { assert.ok(v.sess[sid], `${where}：行 ${sid} 在`); assert.ok(!seen.has(sid), `${where}：${sid} 只出现一次`); seen.add(sid); }
      assert.equal(v.sess[G.planner].role, 'planner');
      for (const m of G.members) assert.deepEqual([v.sess[m].role, v.sess[m].calledBy, v.sess[m].group], ['member', G.planner, gid]);
    }
    for (const sid of sp.loose) { assert.ok(v.sess[sid], `${where}：散会话 ${sid} 在`); assert.ok(!seen.has(sid)); seen.add(sid); assert.equal(v.sess[sid].role, null); }
    assert.equal(sp.stats.total, sp.groups.reduce((n, g) => n + 1 + v.groups[g].members.length, 0) + sp.loose.length);
  }
  assert.equal(seen.size, v.count, `${where}：每一行都挂在某个工作空间下`);
  for (const s of Object.values(v.sess)) {
    assert.ok(ST.has(s.st), `${where}：${s.id} 的状态 ${s.st}`);
    assert.equal(typeof s.title, 'string');
    if (s.st === 'need') assert.ok(s.need && ['permission', 'question', 'vacant'].includes(s.need.kind));
    if (s.step) { assert.ok(GLYPHS.has(s.step.k), `${where}：${s.id} 的活动类型 ${s.step.k}`); assert.equal(typeof s.step.t, 'string'); }
    assert.doesNotMatch(s.title + (s.step ? s.step.t : ''), /在想|在写回答|session-message|自动转来/, `${where}：口语与信封原文不上界面`);
  }
}

async function runScene(t, name) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
  const h = await loadHub();
  t.after(h.dispose);
  const looseEver = new Set(), fx = [];
  let clock = 0;
  const advance = async (to) => { while (clock < to) { const d = Math.min(50, to - clock); t.mock.timers.tick(d); clock += d; await h.settle(1); note(); } };
  const note = () => { for (const sp of h.view().spaces) for (const sid of sp.loose) looseEver.add(sid); fx.push(...h.fx.splice(0)); };
  const steps = SCENES[name].steps;
  for (const s of steps) {
    await advance(s.at);
    if (s.overview) h.api.ctl.overview = s.overview;
    if (s.hello) h.emit({ type: 'hello', collabV: s.hello });
    if (s.ev) h.emit(s.ev);
    if (s.viewed) h.m.noteViewed(s.viewed);
    if (s.ui) Object.assign(h.state.ui, s.ui);
    await h.settle();
    note();
    checkView(h.view(), `${name} @${s.at}`);
  }
  await advance((steps.at(-1)?.at || 0) + 4000);
  checkView(h.view(), `${name} 收尾`);
  return { h, looseEver, fx };
}

for (const name of ['idle', 'busy', 'needs', 'gallery', 'many']) {
  test(`场景 ${name}：视图自洽`, async (t) => {
    const { h, fx } = await runScene(t, name);
    assert.deepEqual(fx, [], '静态场景（首份快照）不发动效');
    if (name === 'idle') assert.deepEqual(h.view().spaces.map((s) => [s.name, s.live]), [['bridge build', false]]);
    if (name === 'many') assert.equal(h.view().spaces.length, 3, '有会话的那个，加上最近用过的两个空着的协作空间');
    if (name === 'gallery') {
      const sts = new Set(Object.values(h.view().sess).map((s) => s.st));
      assert.deepEqual([...sts].sort(), ['bg', 'done', 'err', 'idle', 'need', 'run', 'seen'], '七种状态都有');
    }
  });
}

const fxKey = (f) => [f.type, f.sid || f.from, f.type === 'spawn' ? f.from : f.to || ''].join('|');
let s1Fx = null;
for (const name of ['play', 'play-split']) {
  test(`场景 ${name}：成员从规划者那一行长出来，不先当散会话；看过规划者后回主页发已读，整组离开`, async (t) => {
    const { h, looseEver, fx } = await runScene(t, name);
    const members = [ref('codex', 'a1'), ref('agy', 'b1'), ref('dimensio', 'c1')];
    for (const m of [ref('claude', 'p1'), ...members]) assert.ok(!looseEver.has(m), `${m} 从没当过散会话`);
    const P = ref('claude', 'p1');
    assert.deepEqual(fx.filter((f) => f.type === 'spawn').map((f) => [f.sid, f.from]), [
      [P, 'dock:claude'], [members[0], 'row:' + P], [members[1], 'row:' + P], [members[2], 'row:' + P], [ref('codex', 'm9'), 'dock:codex'],
    ]);
    assert.deepEqual(fx.filter((f) => f.type === 'report').map((f) => f.from), [members[2], members[1], members[0]]);
    assert.deepEqual(fx.filter((f) => f.type === 'knock').map((f) => f.sid), [members[0], ref('codex', 'm9'), P]);
    const posts = h.api.calls.filter((c) => c.method === 'POST');
    assert.deepEqual(posts.map((c) => [c.path, c.body.refs.map((r) => r.ref)]), [['/api/collab/seen', [P]]]);
    assert.deepEqual(h.view().spaces.map((s) => [s.id, s.live]), [[KEY.bb, false], [KEY.mr, true]], '组离开后协作空间只剩名字；评分表那条没看过，还在');
    if (name === 'play') s1Fx = fx.map(fxKey); else assert.deepEqual(fx.map(fxKey), s1Fx, '两种推送方式演出来的动效一样');
  });
}

test('给调试口的指令序列：时刻整体平移到现在，版本号与会话 id 不动', () => {
  const now = T0 + 86_400_000;
  const cmds = toCommands(SCENES.play.steps, now);
  assert.ok(cmds.length > 15);
  const first = cmds.find((c) => c.feed && c.feed.runs.length);
  assert.equal(first.feed.runs[0].startedAt, now + first.at, '开工时刻跟着平移');
  assert.equal(first.feed.rev, 101);
  assert.equal(first.feed.runs[0].ref, ref('claude', 'p1'));
  assert.deepEqual(rebase({ at: 0, since: T0, ref: 'codex:new:' + T0, n: 5 }, 1000), { at: 0, since: T0 + 1000, ref: 'codex:new:' + (T0 + 1000), n: 5 });
  assert.ok(cmds.some((c) => c.ui && c.ui.screen === 'home'));
});
