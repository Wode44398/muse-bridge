// 归属判定的纯函数（attrib.mjs）：表格测试。decide / canStamp / readiness / inferFrom。
// 新模型（12-06 复核三）：「确定」只来自内容哈希对得上的即时回执；轮末回执、没带哈希的即时回执都只是参考。
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, canStamp, readiness, inferFrom, QUIET_MS, CHURN_MAX_MS, WAIT_CAP_MS, COVER_SLACK_MS } from './attrib.mjs';

const I = (agent, sid, at, hash, extra = {}) => ({ agent, sid, at, via: agent === 'user' ? 'save' : 'hook', ...(hash !== undefined ? { hash } : {}), ...extra });
const TOOL = (agent, sid, at, hash) => ({ agent, sid, at, via: 'tool', ...(hash !== undefined ? { hash } : {}) });
const T = (agent, sid, at) => ({ agent, sid, at, via: 'turn' });
const pick = (d) => ({ by: d.by, session: d.session, sure: d.sure, pinned: d.pinned, ...(d.candidates ? { candidates: [...d.candidates].sort() } : {}), ...(d.contested ? { contested: [...d.contested].sort() } : {}) });

const DECIDE = [
  // 1 哈希钉住：唯一的「确定」
  ['1 有名有姓的即时回执钉住', { H: 'h', lastAt: 10, instant: [I('claude', 'c', 9, 'h')], turn: [T('agy', 'g', 50)] },
    { by: 'claude', session: 'claude:c', sure: true, pinned: true, contested: ['agy:g'] }],
  ['1 别家扩展的 tool 回执钉住（agy）', { H: 'h', lastAt: 10, instant: [TOOL('agy', 'g', 10, 'h')], turn: [], claimed: 'claude', prevClaimed: 'claude' },
    { by: 'agy', session: 'agy:g', sure: true, pinned: true }],
  ['1 多条钉住取最晚', { H: 'h', lastAt: 10, instant: [I('claude', 'c', 9, 'h'), I('user', null, 12, 'h')], turn: [] },
    { by: 'user', session: null, sure: true, pinned: true, contested: ['claude:c'] }],
  ['1 删除：即时回执那一刻文件不在（hash null）钉住删除', { H: null, lastAt: 10, instant: [I('user', null, 10, null)], turn: [] },
    { by: 'user', session: null, sure: true, pinned: true }],
  // 2
  ['2 认不出的即时回执钉住，压过覆盖时刻的轮末回执', { H: 'h', lastAt: 10, instant: [I(null, null, 10, 'h', { via: 'op' })], turn: [T('agy', 'g', 20)] },
    { by: null, session: null, sure: false, pinned: false, contested: ['agy:g'] }],
  // 3 参考回执：一律不确定
  ['3 恰好一个会话的轮末回执覆盖 → 那一家、不确定', { H: 'h', lastAt: 10, instant: [], turn: [T('agy', 'g', 20)], claimed: 'claude', prevClaimed: 'claude' },
    { by: 'agy', session: 'agy:g', sure: false, pinned: false }],
  ['3 一个会话 + 别的候选 → 候选列上', { H: 'h', lastAt: 10, instant: [], turn: [T('agy', 'g', 20)], cands: ['agy:g', 'codex:x'], claimed: '', prevClaimed: '' },
    { by: 'agy', session: 'agy:g', sure: false, pinned: false, candidates: ['agy:g', 'codex:x'] }],
  ['3 没带哈希的即时回执（迟到投递）覆盖 → 参考，不确定', { H: 'h', lastAt: 10, instant: [TOOL('codex', 'x', 10)], turn: [] },
    { by: 'codex', session: 'codex:x', sure: false, pinned: false }],
  ['3 带哈希、没对上的会话排除：只进 contested，剩下的参考定 by', { H: 'h2', lastAt: 10, instant: [I('claude', 'c', 5, 'h1')], turn: [T('agy', 'g', 20)], claimed: '', prevClaimed: '' },
    { by: 'agy', session: 'agy:g', sure: false, pinned: false, contested: ['claude:c'] }],
  ['3 排除的会话即使也给了覆盖的轮末回执也不当参考；候选只剩它自己 → 退回它、不确定', { H: 'h2', lastAt: 10, instant: [I('claude', 'c', 5, 'h1')], turn: [T('claude', 'c', 20)], cands: ['claude:c'], claimed: 'codex', prevClaimed: 'codex' },
    { by: 'claude', session: 'claude:c', sure: false, pinned: false }],   // 排除之后一个候选都不剩 → 退回它来推断
  ['3 自称是别家、这一段新写的 → by 取自称', { H: 'h', lastAt: 10, instant: [], turn: [T('agy', 'g', 20)], claimed: 'codex', prevClaimed: 'agy', cands: ['codex:x'] },
    { by: 'codex', session: null, sure: false, pinned: false, candidates: ['agy:g', 'codex:x'] }],
  ['3 自称是外部名字、新写的 → by 空', { H: 'h', lastAt: 10, instant: [], turn: [T('codex', 'x', 20)], claimed: 'kimi', prevClaimed: 'codex' },
    { by: null, session: null, sure: false, pinned: false, candidates: ['codex:x'] }],
  ['3 上一版自称不知道（重启后）→ 当作新写的', { H: 'h', lastAt: 10, instant: [], turn: [T('agy', 'g', 20)], claimed: 'claude', prevClaimed: undefined },
    { by: 'claude', session: null, sure: false, pinned: false, candidates: ['agy:g'] }],
  ['3 两个会话的轮末都覆盖、自称在其中', { H: 'h', lastAt: 10, instant: [], turn: [T('agy', 'g', 20), T('codex', 'x', 30)], claimed: 'codex', prevClaimed: 'agy' },
    { by: 'codex', session: 'codex:x', sure: false, pinned: false, candidates: ['agy:g', 'codex:x'] }],
  ['3 两个会话的轮末都覆盖、自称不在其中', { H: 'h', lastAt: 10, instant: [], turn: [T('agy', 'g', 20), T('codex', 'x', 30)], claimed: 'claude', prevClaimed: 'claude' },
    { by: null, session: null, sure: false, pinned: false, candidates: ['agy:g', 'codex:x'] }],
  ['3 收工早于最后一次变化（超过余量）的不算覆盖 → 推断', { H: 'h', lastAt: 10_000, instant: [], turn: [T('agy', 'g', 10_000 - COVER_SLACK_MS - 1)], cands: ['codex:x'] },
    { by: 'codex', session: 'codex:x', sure: false, pinned: false, contested: ['agy:g'] }],
  // 4
  ['4 没有回执、候选一个', { H: 'h', lastAt: 10, instant: [], turn: [], cands: ['dimensio:d'] }, { by: 'dimensio', session: 'dimensio:d', sure: false, pinned: false }],
  ['4 没有回执、候选两个', { H: 'h', lastAt: 10, instant: [], turn: [], cands: ['a:1', 'b:2'] }, { by: null, session: null, sure: false, pinned: false, candidates: ['a:1', 'b:2'] }],
  ['4 没有回执、没候选 → 外部', { H: 'h', lastAt: 10, instant: [], turn: [], cands: [] }, { by: null, session: null, sure: false, pinned: false }],
  ['4 同一家先用工具写、再自己用命令行改，空间里只有它：退回被排除的会话 → 那一家、不确定', { H: 'h2', lastAt: 10, instant: [TOOL('agy', 'g', 5, 'h1')], turn: [], cands: [] },
    { by: 'agy', session: 'agy:g', sure: false, pinned: false }],
  ['4 两个被排除的会话、没有别的候选 → 都列成候选', { H: 'h3', lastAt: 10, instant: [I('claude', 'c', 5, 'h1'), TOOL('agy', 'g', 6, 'h2')], turn: [], cands: [] },
    { by: null, session: null, sure: false, pinned: false, candidates: ['agy:g', 'claude:c'] }],
  ['4 被排除的会话不当候选（Claude 写了一版、codex 命令行改在最后）', { H: 'h2', lastAt: 10, instant: [I('claude', 'c', 5, 'h1')], turn: [], cands: ['claude:c', 'codex:x'] },
    { by: 'codex', session: 'codex:x', sure: false, pinned: false, contested: ['claude:c'] }],
];
for (const [name, m, want] of DECIDE) test(`decide：${name}`, () => assert.deepEqual(pick(decide(m)), want));

const STAMP = [
  ['pinned 可以改别人的自称', { sure: true, by: 'claude', pinned: true }, true],
  ['pinned 的 tool 回执（dimensio）', { sure: true, by: 'dimensio', pinned: true }, true],
  ['确定却没钉住（不该出现）→ 不盖', { sure: true, by: 'agy', pinned: false }, false],
  ['不确定 → 不盖', { sure: false, by: 'agy', pinned: false }, false],
  ['用户 → 不盖', { sure: true, by: 'user', pinned: true }, false],
  ['认不出是谁 → 不盖', { sure: false, by: null, pinned: false }, false],
];
for (const [name, dec, want] of STAMP) test(`canStamp：${name}`, () => assert.equal(canStamp(dec, { claimed: 'x', prevClaimed: 'y' }), want));

const busyOf = (...refs) => (r) => refs.includes(r);
const P = (o) => ({ firstAt: 0, lastAt: 0, instant: [], turn: [], waitFor: [], ...o });
const READY = [
  ['2 秒内又变了 → 不定', P({ lastAt: 1000 }), 1000 + QUIET_MS - 1, busyOf(), { ready: false, why: 'quiet' }],
  ['没人要等 → 定', P({}), QUIET_MS, busyOf(), { ready: true }],
  ['连续变超过 2 分钟只越过静默期', P({ firstAt: 0, lastAt: CHURN_MAX_MS + 5 }), CHURN_MAX_MS + 10, busyOf(), { ready: true }],
  ['连续变超过 2 分钟、但还有人在干活 → 照样等', P({ firstAt: 0, lastAt: CHURN_MAX_MS + 5, waitFor: ['codex:x'] }), CHURN_MAX_MS + 10, busyOf('codex:x'), { ready: false, why: 'busy', waitingFor: ['codex:x'] }],
  ['有轮末回执的会话还在干活 → 等', P({ turn: [T('agy', 'g', 0)] }), 5000, busyOf('agy:g'), { ready: false, why: 'busy', waitingFor: ['agy:g'] }],
  ['变化那一刻在跑、没给回执的候选还在干活 → 等', P({ waitFor: ['codex:x'] }), 5000, busyOf('codex:x'), { ready: false, why: 'busy', waitingFor: ['codex:x'] }],
  ['被有名有姓的即时回执钉住：只等它自己', P({ instant: [I('claude', 'c', 0, 'h')], waitFor: ['codex:x'] }), 5000, busyOf('codex:x'), { ready: true }],
  ['被有名有姓的即时回执钉住：它自己还在干活 → 等', P({ instant: [I('claude', 'c', 0, 'h')] }), 5000, busyOf('claude:c'), { ready: false, why: 'busy', waitingFor: ['claude:c'] }],
  ['被用户钉住：谁都不等', P({ instant: [I('user', null, 0, 'h')], waitFor: ['codex:x'] }), 5000, busyOf('codex:x'), { ready: true }],
  ['没带哈希的即时回执不算钉住 → 等所有人', P({ instant: [TOOL('agy', 'g', 0)], waitFor: ['codex:x'] }), 5000, busyOf('codex:x'), { ready: false, why: 'busy', waitingFor: ['codex:x'] }],
  ['即时回执之后文件又变了 → 不算钉住，等所有人', P({ instant: [I('claude', 'c', 0, 'h')], lastAt: 5000, waitFor: ['codex:x'] }), 9000, busyOf('codex:x'), { ready: false, why: 'busy', waitingFor: ['codex:x'] }],
  ['上限 30 分钟（没回执也是 30 分钟）：到了就定，capped 只作记录', P({ waitFor: ['codex:x'] }), WAIT_CAP_MS, busyOf('codex:x'), { ready: true, capped: true }],
  ['上限到了、在干活的是给过回执的 → 一样定', P({ turn: [T('agy', 'g', 0)], waitFor: ['agy:g'] }), WAIT_CAP_MS, busyOf('agy:g'), { ready: true, capped: true }],
];
for (const [name, p, now, busy, want] of READY) test(`readiness：${name}`, () => assert.deepEqual(readiness(p, now, busy), want));

test('inferFrom：去重、:new 不当会话 id', () => {
  assert.deepEqual(inferFrom(['agy:g', 'agy:g']), { by: 'agy', session: 'agy:g', via: 'watch', sure: false });
  assert.deepEqual(inferFrom(['claude:new']), { by: 'claude', session: null, via: 'watch', sure: false });
});
