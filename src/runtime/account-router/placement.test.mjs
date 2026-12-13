// 智能分派的打分（placement.mjs）：维护者点名的两条（Fable 任务去 Fable 剩得多的号、Opus 任务优先去 Fable 已用完的号），
// 以及长活挑装得下的号、并行分开、快重置的先用、缓存热的留原号、全都快满时的退路。
import test from 'node:test';
import assert from 'node:assert/strict';
import { rankAccounts, reasonFor } from './placement.mjs';

const NOW = Date.parse('2026-11-16T12:00:00Z');
const H = 3600_000;
// 速率（百分点 / MW）：5 小时桶 10、周桶 1.5、Fable 周限额 3；Fable 每 MW 贵 1.6 倍
const rate = (_a, k, f) => ({ five_hour: 10, seven_day: 1.5, seven_day_overage_included: 3 }[k] || 1.5) * (f === 'fable' ? 1.6 : 1);
const acct = (id, idx, limits, blocked = {}) => ({
  id, idx, plan: 'max5x', soft: false,
  blocked: { fable: false, opus: false, sonnet: false, haiku: false, ...blocked },
  limits: Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, typeof v === 'number' ? { pct: v, resetsAt: NOW + 3 * 86400_000 } : v])),
});
const task = (family, est, extra = {}) => ({ family, est, rebuild: 0, warm: false, current: '', parent: '', ...extra });
const rank = (accounts, t, others = []) => rankAccounts({ accounts, task: t, others, rate, now: NOW });

test('Opus 任务优先放到 Fable 已用完的号上，给 Fable 任务留共用额度', () => {
  const accounts = [
    acct('y', 0, { five_hour: 30, seven_day: 50, seven_day_overage_included: 20 }),
    acct('x', 1, { five_hour: 30, seven_day: 50, seven_day_overage_included: 100 }, { fable: true }),
  ];
  const rows = rank(accounts, task('opus', 1));
  assert.equal(rows[0].id, 'x');
  assert.equal(reasonFor(rows, task('opus', 1)), 'keep_fable');
});

test('11-23 实况：Fable 被自己的周限额卡住时，Opus 照样优先去 Fable 已爆的号（不被均衡 / 快重置拉回）', () => {
  // acctA：Fable 58%、周 30%、5 小时 13% 三分钟后重置；acctC：Fable 100% 被拒（2.5 天后恢复）、周 72%、5 小时 0%
  const acctA = acct('acctA', 0, { five_hour: { pct: 13, resetsAt: NOW + 3 * 60_000 }, seven_day: { pct: 30, resetsAt: NOW + 6 * 86400_000 }, seven_day_overage_included: { pct: 58, resetsAt: NOW + 6 * 86400_000 } });
  const acctC = acct('acctC', 1, { five_hour: { pct: 0, resetsAt: NOW + 3 * H }, seven_day: { pct: 72, resetsAt: NOW + 60 * H }, seven_day_overage_included: { pct: 100, status: 'rejected', resetsAt: NOW + 60 * H } }, { fable: true });
  acctC.until = { fable: NOW + 60 * H };
  const t = task('opus', 1.9);
  const rows = rank([acctA, acctC], t);
  assert.equal(rows[0].id, 'acctC');
  assert.equal(reasonFor(rows, t), 'keep_fable');
  // Fable 任务当然不去 acctC
  assert.deepEqual(rank([acctA, acctC], task('fable', 1)).map((r) => r.id), ['acctA']);
});

test('Fable 马上就恢复的号，「用别人用不了的额度」加分随之变小', () => {
  const y = acct('y', 0, { five_hour: 10, seven_day: 30, seven_day_overage_included: 40 });
  const x = acct('x', 1, { five_hour: 10, seven_day: 30, seven_day_overage_included: 100 }, { fable: true });
  x.until = { fable: NOW + 20 * 60_000 };
  const rows = rank([y, x], task('opus', 1));
  const xr = rows.find((r) => r.id === 'x');
  assert.ok(xr.parts.free > 0 && xr.parts.free < 0.1);
});

test('5 小时窗口几分钟内就重置：不算「快重置先用」', () => {
  const accounts = [
    acct('soon', 0, { five_hour: { pct: 10, resetsAt: NOW + 3 * 60_000 }, seven_day: 40 }),
    acct('other', 1, { five_hour: 10, seven_day: 40 }),
  ];
  const rows = rank(accounts, task('opus', 1));
  const u = (id) => rows.find((r) => r.id === id).parts.urgency;
  assert.ok(Math.abs(u('soon') - u('other')) < 1e-9);
});

test('Pro 号没有 Fable：Opus 任务优先去它，Fable 任务不会去它', () => {
  const accounts = [
    acct('max', 0, { five_hour: 20, seven_day: 40, seven_day_overage_included: 30 }),
    { ...acct('pro', 1, { five_hour: 20, seven_day: 40 }, { fable: true }), plan: 'pro' },
  ];
  assert.equal(rank(accounts, task('opus', 0.5))[0].id, 'pro');
  const fable = rank(accounts, task('fable', 0.5));
  assert.deepEqual(fable.map((r) => r.id), ['max']);
});

test('Fable 任务分给 Fable 剩得最多的号', () => {
  const accounts = [
    acct('low', 0, { five_hour: 5, seven_day: 40, seven_day_overage_included: 75 }),
    acct('high', 1, { five_hour: 5, seven_day: 40, seven_day_overage_included: 15 }),
  ];
  const t = task('fable', 0.3);
  const rows = rank(accounts, t);
  assert.equal(rows[0].id, 'high');
  assert.equal(reasonFor(rows, t), 'fable_room');
});

test('长活挑装得下这一段的号，哪怕另一个号排在前面', () => {
  const accounts = [
    acct('tight', 0, { five_hour: 60, seven_day: 30 }),   // 5 小时还剩 38 点 ≈ 3.8 MW
    acct('roomy', 1, { five_hour: 20, seven_day: 30 }),   // ≈ 7.8 MW
  ];
  const t = task('opus', 5);
  const rows = rank(accounts, t);
  assert.equal(rows[0].id, 'roomy');
  assert.equal(rows[0].fits, true);
  assert.equal(rows[1].fits, false);
  assert.equal(reasonFor(rows, t), 'fit_only');
});

test('原号装不下下一段：开跑前换号，重建缓存的量也算进新号要装下的量', () => {
  const accounts = [
    acct('cur', 0, { five_hour: 70, seven_day: 30 }),
    acct('next', 1, { five_hour: 10, seven_day: 30 }),
  ];
  const t = task('opus', 3, { current: 'cur', warm: true, rebuild: 0.4 });
  const rows = rank(accounts, t);
  assert.equal(rows[0].id, 'next');
  assert.equal(reasonFor(rows, t, 'cur'), 'refit');
});

test('并行的任务分到不同的号：别的任务预留的量先扣掉', () => {
  const accounts = [acct('a', 0, { five_hour: 10, seven_day: 30 }), acct('b', 1, { five_hour: 10, seven_day: 30 })];
  const first = rank(accounts, task('opus', 1));
  assert.equal(first[0].id, 'a');
  const second = rank(accounts, task('opus', 1), [{ acct: 'a', family: 'opus', rem: 1 }]);
  assert.equal(second[0].id, 'b');
  assert.equal(reasonFor(second, task('opus', 1)), 'spread');
});

test('额度快重置的号先用（过了重置点没用的就作废了）', () => {
  const accounts = [
    acct('later', 0, { five_hour: 10, seven_day: { pct: 60, resetsAt: NOW + 6 * 86400_000 } }),
    acct('soon', 1, { five_hour: 10, seven_day: { pct: 60, resetsAt: NOW + 10 * H } }),
  ];
  const rows = rank(accounts, task('opus', 0.5));
  assert.equal(rows[0].id, 'soon');
  assert.equal(reasonFor(rows, task('opus', 0.5)), 'expiring');
});

test('缓存还热、原号也装得下：留在原号，不为一点余量差去重建缓存', () => {
  const accounts = [acct('cur', 0, { five_hour: 40, seven_day: 50 }), acct('other', 1, { five_hour: 10, seven_day: 30 })];
  const rows = rank(accounts, task('opus', 1, { current: 'cur', warm: true, rebuild: 0.6 }));
  assert.equal(rows[0].id, 'cur');
});

test('5 小时窗口马上就重置：不算卡脖子，长活照样能放', () => {
  const accounts = [
    acct('refill', 0, { five_hour: { pct: 90, resetsAt: NOW + 10 * 60_000 }, seven_day: 20 }),
    acct('other', 1, { five_hour: 80, seven_day: 20 }),
  ];
  const rows = rank(accounts, task('opus', 4));
  assert.equal(rows[0].id, 'refill');
  assert.equal(rows[0].fits, true);
});

test('都快满了：退一步只排除真用满的；全都用满返回空', () => {
  const a = { ...acct('a', 0, { five_hour: 99, seven_day: 30 }), soft: true };
  const b = { ...acct('b', 1, { five_hour: 100, seven_day: 30 }, { opus: true }), soft: true };
  const rows = rank([a, b], task('opus', 0.5));
  assert.deepEqual(rows.map((r) => r.id), ['a']);
  assert.equal(reasonFor(rows, task('opus', 0.5)), 'fallback');
  assert.deepEqual(rank([b], task('opus', 0.5)), []);
});

test('子 agent 跟主线程同号（同等条件下）', () => {
  const accounts = [acct('a', 0, { five_hour: 10, seven_day: 30 }), acct('b', 1, { five_hour: 10, seven_day: 30 })];
  const rows = rank(accounts, task('opus', 0.4, { parent: 'b' }));
  assert.equal(rows[0].id, 'b');
});

test('没人用 Fable 时不替它留额度', () => {
  const accounts = [
    acct('y', 0, { five_hour: 30, seven_day: 50, seven_day_overage_included: 20 }),
    acct('x', 1, { five_hour: 30, seven_day: 50, seven_day_overage_included: 100 }, { fable: true }),
  ];
  const rows = rankAccounts({ accounts, task: task('opus', 1), rate, now: NOW, demanded: () => false });
  assert.equal(rows[0].id, 'y');
});

test('12-04 实况：Fable 99%（快满、还没被拒）也算 Fable 用不上，周额度明天就重置的号先接 Opus', () => {
  // acctA：Fable 100% 被拒、周 68%，两天后一起重置；acctB：Fable 99%（allowed_warning）、周 81%，15 小时后一起重置
  const acctA = acct('acctA', 0, { five_hour: { pct: 10, resetsAt: NOW + 3.4 * H }, seven_day: { pct: 68, resetsAt: NOW + 50 * H }, seven_day_overage_included: { pct: 100, status: 'rejected', resetsAt: NOW + 50 * H } }, { fable: true });
  acctA.until = { fable: NOW + 50 * H };
  const acctB = acct('acctB', 1, { five_hour: { pct: 20, resetsAt: NOW + 4 * H }, seven_day: { pct: 81, resetsAt: NOW + 15 * H }, seven_day_overage_included: { pct: 99, resetsAt: NOW + 15 * H } });
  const t = task('opus', 1.2);
  const rows = rank([acctA, acctB], t);
  assert.equal(rows[0].id, 'acctB');
  assert.equal(reasonFor(rows, t), 'expiring');
  const hr = rows.find((r) => r.id === 'acctB'), ar = rows.find((r) => r.id === 'acctA');
  assert.ok(Math.abs(hr.parts.free - ar.parts.free) < 1e-9, '两个号的共用额度都只剩 Opus 用得上，「白给」分一样');
});

test('Fable 跟共用周额度一起重置：「用别人用不了的额度」不按 Fable 恢复得快打折；离重置不到半小时才按比例减', () => {
  const y = acct('y', 0, { five_hour: 10, seven_day: 30, seven_day_overage_included: 40 });
  const x = acct('x', 1, { five_hour: 10, seven_day: { pct: 60, resetsAt: NOW + 6 * H }, seven_day_overage_included: { pct: 100, resetsAt: NOW + 6 * H } }, { fable: true });
  x.until = { fable: NOW + 6 * H };
  assert.equal(rank([y, x], task('opus', 1)).find((r) => r.id === 'x').parts.free, 1.4);
  x.limits.seven_day.resetsAt = x.limits.seven_day_overage_included.resetsAt = x.until.fable = NOW + 15 * 60_000;
  const f = rank([y, x], task('opus', 1)).find((r) => r.id === 'x').parts.free;
  assert.ok(f > 0.6 && f < 0.8);
});

test('周额度快重置的号不被「均衡」往后排：剩得少但明天就满', () => {
  const accounts = [
    acct('later', 0, { five_hour: 10, seven_day: { pct: 50, resetsAt: NOW + 5 * 86400_000 } }),
    acct('soon', 1, { five_hour: 10, seven_day: { pct: 75, resetsAt: NOW + 14 * H } }),
  ];
  const rows = rank(accounts, task('opus', 0.8));
  assert.equal(rows[0].id, 'soon');
  assert.equal(reasonFor(rows, task('opus', 0.8)), 'expiring');
});

test('12-04 实况二：Haiku 后台小请求、同会话自己的任务不算「在跑的任务」，不把主线程以「分开并行」推走', () => {
  const acctA = acct('acctA', 0, { five_hour: { pct: 35, resetsAt: NOW + 28 * 60_000 }, seven_day: { pct: 70, resetsAt: NOW + 47 * H }, seven_day_overage_included: { pct: 100, status: 'rejected', resetsAt: NOW + 47 * H } }, { fable: true });
  acctA.until = { fable: NOW + 47 * H };
  const acctB = acct('acctB', 1, { five_hour: { pct: 5, resetsAt: NOW + 3.6 * H }, seven_day: { pct: 82, resetsAt: NOW + 12 * H }, seven_day_overage_included: { pct: 99, resetsAt: NOW + 12 * H } });
  const t = task('opus', 1.8, { sid: 'new' });
  const own = { acct: 'acctB', family: 'haiku', rem: 0.03, sub: false, sid: 'new' };
  const bg = { acct: 'acctB', family: 'haiku', rem: 0.03, sub: false, sid: 'old' };
  for (const others of [[own], [bg], [own, bg]]) {
    const rows = rank([acctA, acctB], t, others);
    assert.equal(rows[0].id, 'acctB');
    assert.equal(rows[0].parts.load, undefined);
  }
  // 同会话的子 agent 也不推开主线程；别的会话的 Opus 主线程照样算
  assert.equal(rank([acctA, acctB], t, [{ acct: 'acctB', family: 'opus', rem: 1, sub: true, sid: 'new' }])[0].parts.load, undefined);
  const busy = rank([acctA, acctB], t, [{ acct: 'acctB', family: 'opus', rem: 1, sub: false, sid: 'old' }, { acct: 'acctB', family: 'opus', rem: 1, sub: false, sid: 'old2' }]);
  assert.equal(busy[0].id, 'acctA');
  assert.equal(reasonFor(busy, t), 'spread');
});

test('12-11 实况：周额度 93%、Fable 86% 的号 4 小时后重置，Opus 和 Fable 都先用它（剩的就要作废了）', () => {
  // 真实读数与学到的速率（百分点 / MW）：Opus 周桶 0.13、Fable 周桶 0.43、Fable 周限额 1.0
  const realRate = (_a, k, f) => (k === 'five_hour' ? 2 : k === 'seven_day_overage_included' ? 1 : f === 'fable' ? 0.43 : 0.13);
  const sun = NOW + 63 * H, fri = NOW + 136 * H;
  const acctA = acct('acctA', 0, { five_hour: { pct: 2, resetsAt: NOW + 5 * H }, seven_day: { pct: 96, resetsAt: sun }, seven_day_overage_included: { pct: 100, status: 'rejected', resetsAt: sun } }, { fable: true });
  acctA.until = { fable: sun };
  const acctB = acct('acctB', 1, { five_hour: { pct: 0, resetsAt: NOW + 5 * H }, seven_day: { pct: 8, resetsAt: fri }, seven_day_overage_included: { pct: 14, resetsAt: fri } });
  const acctC = acct('acctC', 2, { five_hour: { pct: 0, resetsAt: NOW + 5 * H }, seven_day: { pct: 93, resetsAt: NOW + 4.2 * H }, seven_day_overage_included: { pct: 86, resetsAt: NOW + 4.2 * H } });
  const rankReal = (t) => rankAccounts({ accounts: [acctA, acctB, acctC], task: t, rate: realRate, now: NOW });
  for (const est of [1.1, 2.8]) {
    const opus = rankReal(task('opus', est));
    assert.equal(opus[0].id, 'acctC', `Opus ${est} MW`);
    assert.equal(reasonFor(opus, task('opus', est)), 'expiring');
    // 吃掉的共用额度 4 小时后就还回来了，「挤占 Fable」几乎不扣
    assert.ok(opus[0].parts.scarce > -0.2);
    const fable = rankReal(task('fable', est));
    assert.equal(fable[0].id, 'acctC', `Fable ${est} MW`);
    assert.equal(reasonFor(fable, task('fable', est)), 'expiring');
  }
  // 同样的余量，重置点挪到下周五：不再抢先，Fable 回到剩得最多的 acctB
  const later = { ...acctC, limits: { ...acctC.limits, seven_day: { pct: 93, resetsAt: fri }, seven_day_overage_included: { pct: 86, resetsAt: fri } } };
  assert.equal(rankAccounts({ accounts: [acctA, acctB, later], task: task('fable', 2.8), rate: realRate, now: NOW })[0].id, 'acctB');
});
