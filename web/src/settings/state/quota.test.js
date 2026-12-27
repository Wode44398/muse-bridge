// node --test web/src/settings/state/quota.test.js —— 号池还剩多少：限额缺一样、谁先刷新，都要算对。
import test from 'node:test';
import assert from 'node:assert/strict';
import { agyAccounts, ahead, claudeAccount, codexAccounts, pooled, soon, timesOf } from './quota.js';

const now = 1.8e12, H = 3600e3, win = (hours) => (used, h = null) => ({ used, resetAt: h === null ? null : now + h * H, dur: hours * H }), five = win(5), week = win(168);
const near = (a, b, e = .006) => assert.ok(typeof a === 'number' && Math.abs(a - b) < e, `${a} ≠ ${b}`);

test('没有 5 小时限额：只看周额度，剩得多不受限，快见底才往下掉', () => { near(soon([week(.4, 60)], now), 1); near(soon([week(.95, 60)], now, 3.5), .175); assert.equal(soon([week(1, 60)], now), 0); });
test('周额度比 5 小时更早刷新：听周额度的，刷新后的时间算进来', () => { near(soon([five(.4, 3), week(1, 1)], now), .8); near(ahead([five(.4, 3), week(1, 1)], now), 1 - 1 / 24); });
test('5 小时用光：看多久后刷新；长期不受它影响', () => { near(soon([five(1, 4), week(.3, 90)], now), .2); near(soon([five(1, .5), week(.3, 90)], now), .9); near(ahead([five(1, 4), week(.3, 90)], now), .7); });
test('5 小时还有、周额度见底：听周额度的', () => near(soon([five(0, 4), week(.98, 60)], now), .14));
test('越过刷新那一刻不会突然一跳；刷新时刻不知道就按此刻的剩余', () => {
  const at = (t) => [soon([five(.9, t)], now), ahead([week(.9, t)], now)];
  for (const v of at(.001)) near(v, 1, .002); assert.deepEqual(at(-1), [1, 1]); near(ahead([week(.9, 24.01)], now), ahead([week(.9, 23.99)], now), .001); near(ahead([week(.9)], now), .1); near(soon([five(.9)], now), .1);
});
test('号池按倍数加权；没读到、用不了的不算；同一个账号登记两遍只算一次；一个都没读到是 null，不是 0', () => {
  const ultra = { times: [10, 20], pots: [[week(0, 60)]] }, pro = { times: [1, 1], pots: [[five(1, 5), week(1, 60)]] }, all = pooled([ultra, pro], now); near(all.long, 10 / 11); near(all.short, 20 / 21);
  assert.deepEqual(pooled([{ times: [1, 1], pots: [[]] }, { ...pro, out: true }], now), { long: null, short: null }); assert.deepEqual(pooled([], now), { long: null, short: null });
  assert.deepEqual(pooled([{ ...pro, key: 'x' }, { ...pro, key: 'x' }, ultra], now), pooled([pro, ultra], now));
});
test('Claude：Ultra 一周只有 Pro 的 10 倍、5 小时是 20 倍，一周只等于 3.5 个 5 小时满额', () => {
  assert.deepEqual([timesOf('claude', 'ultra', true), timesOf('claude', 'ultra', false), timesOf('claude', '', true)], [10, 20, 1]);
  const only = pooled([claudeAccount({ plan: 'ultra', five_hour: null, no_five_hour: true, seven_day: { pct: 95, resetsAt: now + 60 * H } })], now); near(only.long, .05); near(only.short, .175);
  const low = pooled([claudeAccount({ plan: 'pro', five_hour: { pct: 0, resetsAt: 0 }, seven_day: { pct: 95, resetsAt: now + 60 * H } })], now); near(low.short, .35);
});
test('只读到 5 小时、没读到每周：长期是不知道，不是满', () => { assert.equal(ahead([five(.2, 3)], now), null); assert.deepEqual(pooled([claudeAccount({ plan: 'pro', five_hour: { pct: 50, resetsAt: 0 } })], now), { long: null, short: .5 }); });
const lim = (...w) => ({ buckets: [{ id: 'codex', windows: w.map(([usedPercent, durationMins, h]) => ({ usedPercent, durationMins, resetsAt: h === undefined ? null : (now + h * H) / 1000 })) }] });
test('Codex：刷新时刻是秒；只有周额度也算得出；没登录、停用的不算', () => {
  const row = (o) => ({ id: '1', kind: 'chatgpt', email: 'a@example.org', plan: 'prolite', loggedIn: true, limits: lim([67, 10080, 61]), ...o }), of = (...l) => pooled(codexAccounts(l), now);
  const x = of(row({}), row({ id: '3', loggedIn: false }), row({ id: '4', disabled: true })); near(x.long, .33); near(x.short, 1); near(of(row({ limits: lim([100, 300, 4], [10, 10080]) })).short, .2);
});
test('Codex：本机与号池里同一个账号只算一次，取读得到的那条；同一个邮箱的两个工作区是两个账号', () => {
  const used = lim([100, 10080, 61]), full = lim([0, 10080, 61]), none = { buckets: [] }, a = (o) => ({ kind: 'chatgpt', email: 'a@example.org', plan: 'team', workspaceName: null, loggedIn: true, ...o }), of = (...l) => pooled(codexAccounts(l), now).long;
  near(of(a({ id: 'local', kind: 'local', limits: none }), a({ id: 'c', sameAsLocal: true, limits: used }), a({ id: 'd', sameAsLocal: false, limits: full })), .5); near(of(a({ id: 'local', kind: 'local', plan: '', limits: used }), a({ id: 'c', sameAsLocal: true, limits: used }), a({ id: 'd', sameAsLocal: false, limits: full })), .5);
  near(of(a({ id: 'c', limits: used }), a({ id: 'd', limits: full })), .5); near(of(a({ id: 'local', kind: 'local', workspaceName: 'W', limits: used }), a({ id: 'c', workspaceName: 'w', limits: used }), a({ id: 'd', workspaceName: 'V', limits: full })), .5);
});
test('Antigravity：两组额度各算各的；免费号没有 5 小时；用不了的不算；本机与号池里同一个账号只算一次', () => {
  const b = (usedPct, h = null) => ({ usedPct, resetAt: h === null ? null : now + h * H }), ultra = { plan: 'ultra', gemini_weekly: b(40, 60), gemini_5h: b(0), tp_weekly: b(0), tp_5h: b(0) }, free = { plan: 'free', gemini_weekly: b(100, 60), gemini_5h: null, tp_5h: null, tp_weekly: null }, spent = { ...ultra, gemini_weekly: b(100, 60), tp_weekly: b(100, 60) };
  const of = (list, usage, blocks) => pooled(agyAccounts(list.map((a) => (typeof a === 'string' ? { id: a, source: 'oauth', email: a + '@example.org' } : a)), usage, blocks), now), base = of(['f', 'u'], { f: free, u: ultra }); near(base.long, (20 * .8) / 20.2); near(base.short, 20 / 20.2);
  assert.deepEqual(of(['f', 'u', 'x'], { f: free, u: ultra, x: { ...spent, denied: true } }), base); assert.deepEqual(of(['f', 'u', 'x'], { f: free, u: ultra, x: spent }, { x: { gemini: { type: 'auth', until: now + H } } }), base);
  assert.notDeepEqual(of(['f', 'u', 'x'], { f: free, u: ultra, x: spent }, { x: { gemini: { type: 'gemini_5h', until: now + H } } }), base, '只是用光了的照算');
  near(of([{ id: 'l', source: 'local' }, 's', 'u'], { l: { ...spent, email: 'S@example.org' }, s: spent, u: { ...ultra, gemini_weekly: b(0) } }).long, .5);
});
