import test from 'node:test';
import assert from 'node:assert/strict';
import { consentText, effective, givenPages, grantable, hot, inviteView, mergeOwn, pageWhy, policyPatch, quotaText, shutBy, spent, tagOf, turns, usedText, withPage } from './membersView.js';
import { createDrafts } from './proxyDrafts.js';

const lim = { dayTurns: 100, weekTurns: 500, dayCostUsd: 20 };
const user = (o = {}) => ({ id: 'river-ab12', name: 'river', tier: 'user', agents: ['claude'], quotaNow: { limits: lim, today: { turns: 34, costUsd: 4.2 }, week: { turns: 212, costUsd: 26.4 } }, ...o });
const AG = [{ id: 'claude', multiUser: true, enabled: true }, { id: 'codex', multiUser: true, fullTrust: true, enabled: true }, { id: 'dimensio', multiUser: true, enabled: false }, { id: 'x', multiUser: false, enabled: true }];

test('个人额度整份提交：没改的几格带着，清空的去掉，0 是对他不限，全空交 null', () => {
  assert.deepEqual(mergeOwn({ dayTurns: 100, weekTurns: 500 }, { dayTurns: 150 }), { dayTurns: 150, weekTurns: 500 });
  assert.deepEqual(mergeOwn({ dayTurns: 100, weekTurns: 500 }, { dayTurns: null, dayCostUsd: 0 }), { weekTurns: 500, dayCostUsd: 0 });
  assert.equal(mergeOwn({ dayTurns: 100 }, { dayTurns: null }), null);
  assert.equal(mergeOwn(null, {}), null);
});

test('默认额度只交改过的几格：整份替换的 quota 以服务器此刻的为底，别的键没改就不带', () => {
  const now = { quota: { dayTurns: 100, weekTurns: 400 }, maxUserTurns: 8, timezone: 'Asia/Shanghai' };
  assert.deepEqual(policyPatch(now, { dayTurns: 150 }), { quota: { dayTurns: 150, weekTurns: 400 } });
  assert.deepEqual(policyPatch(now, { maxUserTurns: null }), { maxUserTurns: 0 });
  assert.deepEqual(policyPatch(now, { timezone: 'UTC', weekTurns: null }), { quota: { dayTurns: 100 }, timezone: 'UTC' });
  assert.deepEqual(now.quota, { dayTurns: 100, weekTurns: 400 }, '不改传进来的那份');
});

test('分页名单：一次换一项，别的都带着；给不了的说得出原因', () => {
  assert.deepEqual(withPage(['claude', 'studio'], 'codex', true), ['claude', 'studio', 'codex']);
  assert.deepEqual(withPage(['claude', 'studio'], 'claude', false), ['studio']);
  assert.deepEqual(withPage(['claude'], 'claude', true), ['claude']);
  assert.equal(grantable(AG[1], user()), false); assert.equal(grantable(AG[1], user({ tier: 'pro' })), true);
  assert.deepEqual(AG.map((a) => pageWhy(a, user())), ['', '仅限完全信任', '已全局关闭', '尚不支持多用户']);
  const shut = { id: 'codex', multiUser: true, enabled: true, boxClosed: true };
  assert.deepEqual([grantable(shut, user({ tier: 'pro' })), pageWhy(shut, user({ tier: 'pro' }))], [false, '尚未在成员沙箱中开放']);
  assert.equal(pageWhy({ id: 'dimensio', multiUser: true, enabled: false, runnable: false, note: '未安装「dimensio」扩展' }, user()), '未安装「dimensio」扩展');
  assert.deepEqual(effective(user({ agents: ['claude', 'codex', 'dimensio', 'gone'] }), AG), ['claude']);
  assert.deepEqual(effective(user({ agents: ['claude', 'gone'] }), []), ['claude', 'gone'], '状态表还没到时照名单写');
});

test('新建成员先勾上服务器默认给的：开着沙箱才给的那几家不给服务账号；老服务器不说，就是人人都有的两家', () => {
  const ag = [{ id: 'claude', given: 'all' }, { id: 'codex', given: 'box' }, { id: 'studio', given: 'all' }, { id: 'agy', given: 'box' }, { id: 'dimensio', given: '' }];
  assert.deepEqual([givenPages(ag, false), givenPages(ag, true)], [['claude', 'codex', 'studio', 'agy'], ['claude', 'studio']]);
  const win = [{ id: 'claude', given: 'service' }, { id: 'studio', given: 'service' }, { id: 'codex', given: '' }];
  assert.deepEqual([givenPages(win, false), givenPages(win, true)], [[], ['claude', 'studio']], 'Windows 服务器：成员一家都不先勾，服务账号照旧两家');
  assert.deepEqual([givenPages(AG, false), givenPages([], false)], [['claude', 'studio'], ['claude', 'studio']]);
});

test('名单上的状态：停用、单人模式登录不了、待确认、额度用尽', () => {
  assert.equal(shutBy(user({ disabled: true }), true), 'off'); assert.equal(shutBy(user(), false), 'shut'); assert.equal(shutBy(user({ service: true }), false), ''); assert.equal(shutBy(user(), true), '');
  assert.deepEqual(tagOf(user({ trustPending: true, service: true })), { text: '待确认', tone: 'warn' });
  const full = user({ quotaNow: { limits: lim, today: { turns: 3, costUsd: 20 }, week: { turns: 3 } } });
  assert.equal(spent(full), true); assert.equal(tagOf(full).text, '额度已用尽'); assert.equal(spent(user()), false); assert.equal(spent({}), false);
  assert.deepEqual(turns(user()), { day: 34, dayMax: 100, week: 212, weekMax: 500 }); assert.equal(turns({}), null);
  assert.equal(hot(90, 100), true); assert.equal(hot(90, 0), false, '没有上限就没有几成');
  assert.equal(usedText(user(), 'today'), '34 轮 · $4.20 / $20.00'); assert.equal(usedText(user(), 'week'), '212 轮 · $26.40');
  assert.deepEqual([quotaText({ quota: {} }), quotaText({ service: true }), quotaText({})], ['已自定义', '不限', '沿用默认']);
  assert.equal(consentText({ adminAccess: { view: true, device: true } }), '查看对话内容、查看其电脑'); assert.equal(consentText({}), '仅标题、时间与用量');
});

test('邀请码：还能用的才给复制，没用过的都能作废；到期按日历日算', () => {
  const now = new Date(2026, 11, 22, 20, 0).getTime(), at = (...x) => new Date(...x).getTime(), base = { tier: 'user', created: at(2026, 11, 20, 9, 0) };
  assert.deepEqual(inviteView({ ...base, expiresAt: at(2026, 11, 22, 23, 0) }, { now }), { text: '今天到期', tone: 'warn', copy: true, drop: true, sub: '普通 · 12-20 创建' });
  assert.equal(inviteView({ ...base, expiresAt: at(2026, 11, 23, 1, 0) }, { now }).text, '1 天后到期');
  assert.deepEqual(inviteView({ ...base, used: true, usedBy: 'river' }, { now }), { text: 'river 已使用', tone: 'off', copy: false, drop: false, sub: '普通 · 12-20 创建' });
  const dead = inviteView({ ...base, expired: true, expiresAt: 1 }, { now }); assert.equal(dead.copy, false); assert.equal(dead.drop, true);
  assert.equal(inviteView({ ...base, expiresAt: at(2027, 0, 1) }, { now, closed: true }).text, '注册已关闭');
  const old = inviteView({ ...base, tier: 'pro', legacyFull: true }, { now }); assert.equal(old.text, '永不过期'); assert.equal(old.tone, 'warn'); assert.match(old.sub, /^完全信任 · 旧版/);
});

test('设置码写明只给谁用，不当成邀请码；关着注册照样能用', () => {
  const now = new Date(2026, 11, 22, 20, 0).getTime(), code = { tier: 'pro', setupFor: 'river-ab12', created: now, expiresAt: now + 6 * 86400_000 };
  const v = inviteView(code, { now, closed: true, who: 'river' }); assert.equal(v.sub, '仅供 river 设置密码 · 12-22 创建'); assert.equal(v.text, '6 天后到期'); assert.equal(v.copy, true);
  assert.match(inviteView(code, { now }).sub, /^仅供 river-ab12 设置密码/, '人不在名单里就写编号，不能退回成邀请码的样子');
});

test('代发的草稿不串人、不串会话；取出以后不再留着', () => {
  const d = createDrafts();
  d.put('甲', 's1', '给甲的'); d.put('乙', 's1', '给乙的'); d.put('甲', '', '新会话');
  assert.equal(d.take('乙', 's1'), '给乙的'); assert.equal(d.take('乙', 's1'), ''); assert.equal(d.take('乙', ''), '');
  assert.equal(d.take('甲', null), '新会话'); assert.equal(d.take('甲', 's1'), '给甲的');
  d.put('甲', 's1', '   '); assert.equal(d.has('甲', 's1'), false);
});
