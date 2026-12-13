// i18n-ignore-file
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildView } from './view.js';
import { parseNL, looksLikeSentence } from './nl.js';

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const MIN = 60_000, DAY = 86400_000;
const ses = (id, agent, title, st = 'idle', ago = 60 * MIN, more = {}) => ({ id, agent, title, project: 'bridge', mtime: NOW - ago, archived: false, st, need: st === 'need' ? { kind: 'approve', what: 'git push' } : null, act: null, ...more });
const SESSIONS = [
  ses('c1', 'claude', '命令面板重做', 'run', MIN),
  ses('c2', 'claude', '月尘壁纸夜间闪烁排查', 'need', 6 * MIN),
  ses('c3', 'claude', '设置页重做方案', 'idle', 2 * 60 * MIN),
  ses('x1', 'codex', '打包脚本加 --dry-run', 'run', 3 * MIN),
  ses('a1', 'agy', '壁纸参考图整理', 'idle', DAY + 2 * 60 * MIN),
  ses('d1', 'dimensio', '旧的财报图表', 'idle', 9 * DAY, { archived: true }),
];
const SETTINGS = [
  { id: 'theme', sec: '外观', label: '明暗', keys: 'dark light 深色', ctl: 'seg', options: [['light', '浅色'], ['dark', '深色']], get: () => 'dark', set() {}, text: () => '深色' },
  { id: 'wallpaper', sec: '外观', label: '壁纸', keys: 'wallpaper', ctl: 'pick', options: [['moondust', '月尘']], get: () => 'moondust', set() {}, text: () => '月尘' },
  { id: 'notify', sec: '通知', label: '接收通知', keys: 'notification 通知', ctl: 'toggle', get: () => true, set() {}, text: () => '开启' },
];
const COMMANDS = [{ id: 'routine.create', group: '定时任务', label: '新建定时任务', keys: 'routine cron', params: [{ id: 'when', label: '时间', free: true, options: () => [{ id: 'd', label: '每天 09:00' }] }] }];
const L = {
  group: new Proxy({}, { get: (_, k) => String(k) }), more: (n) => `more ${n}`, agentSessions: (a) => a, routineSub: () => '', none: 'none', searching: 'searching', idleHint: {},
};
const S = (over = {}) => ({
  model: {}, q: '', scope: 'all', flow: null, sys: false, pageAgent: '', ctx: null, ctxItems: [], nl: null, expanded: {}, now: NOW, canAsk: true,
  sessions: SESSIONS, remote: null, files: { rows: [], recent: [], q: '' }, settings: SETTINGS, commands: COMMANDS, pages: [{ id: 'claude', label: 'Claude Code', keys: 'cc' }],
  routines: [{ id: 'r1', name: '每日汇总', enabled: true, nextRun: NOW + 3600_000 }], manual: { chapters: [], hits: [], q: '' },
  searching: { ses: false, file: false }, useScore: () => 0, L, ...over,
});
const ids = (v, gid) => (v.groups.find((g) => g.id === gid)?.items || []).map((it) => it.key);

test('没有输入：待处理、运行中、即将触发、最近；已归档的不出现', () => {
  const v = buildView(S());
  assert.deepEqual(v.groups.map((g) => g.id), ['todo', 'run', 'next', 'recent']);
  assert.deepEqual(ids(v, 'todo'), ['ses:claude:c2']);
  assert.deepEqual(ids(v, 'run'), ['ses:claude:c1', 'ses:codex:x1']);
  assert.ok(!JSON.stringify(v).includes('d1'));
});

test('在某一家的分页里呼出：它的会话排在前面', () => {
  const v = buildView(S({ pageAgent: 'codex' }));
  assert.equal(ids(v, 'run')[0], 'ses:codex:x1');
});

test('拼音首字母跨类别命中；待处理的那条被提成最佳匹配', () => {
  const v = buildView(S({ q: 'bz' }));
  assert.equal(v.groups[0].id, 'top');
  assert.equal(v.groups[0].items[0].key, 'ses:claude:c2');
  assert.ok(ids(v, 'ses').includes('ses:agy:a1'));
  assert.ok(ids(v, 'set').includes('set:wallpaper'));
  assert.ok(!ids(v, 'ses').includes('ses:claude:c1'), '「命令面板重做」里「板重」跨了两个词，不算命中');
  assert.equal(v.groups.at(-1).id, 'ask');
});

test('会话范围：第一个词是 agent 名时当筛选；已归档的单列', () => {
  const v = buildView(S({ scope: 'ses', q: 'codex' }));
  assert.deepEqual(ids(v, 'ses'), ['ses:codex:x1']);
  const w = buildView(S({ scope: 'ses', q: '财报' }));
  assert.deepEqual(ids(w, 'ses-arch'), ['ses:dimensio:d1']);
});

test('正文搜到的另列一组，标题已经命中的不重复', () => {
  const remote = { q: '壁纸', rows: [{ id: 'c2', agent: 'claude', title: '月尘壁纸夜间闪烁排查', snippet: '…壁纸…' }, { id: 'c3', agent: 'claude', title: '设置页重做方案', snippet: '外观里的壁纸并进来' }] };
  const v = buildView(S({ scope: 'ses', q: '壁纸', remote }));
  assert.deepEqual(ids(v, 'ses-body'), ['ses:claude:c3']);
  assert.equal(v.groups.find((g) => g.id === 'ses-body').items[0].snip, '外观里的壁纸并进来');
});

test('超过上限的收成「再显示 n 条」，展开后全列', () => {
  const many = Array.from({ length: 9 }, (_, i) => ses('m' + i, 'claude', '壁纸方案 ' + i));
  const v = buildView(S({ scope: 'ses', q: '壁纸方案', sessions: many }));
  assert.equal(v.groups[0].items.length, 9);
  assert.equal(v.groups[0].items.at(-1).kind, 'more');
  const w = buildView(S({ scope: 'ses', q: '壁纸方案', sessions: many, expanded: { ses: true } }));
  assert.equal(w.groups[0].items.length, 9);
  assert.ok(w.groups[0].items.every((it) => it.kind === 'session'));
});

test('没有任何命中：只剩「交给 agent」；连 agent 都没有时给一句提示', () => {
  const v = buildView(S({ q: 'zzzzqq' }));
  assert.deepEqual(v.groups.map((g) => g.id), ['ask']);
  const w = buildView(S({ q: 'zzzzqq', canAsk: false }));
  assert.equal(w.groups.length, 0);
  assert.equal(w.hint, 'none');
});

test('分步填参数：列表是这一步的选项，能直接打字的把打的字放在最前', () => {
  const flow = { cmd: COMMANDS[0], args: {}, shown: {}, step: 0 };
  assert.deepEqual(buildView(S({ flow })).groups[0].items.map((it) => it.title), ['每天 09:00']);
  assert.deepEqual(buildView(S({ flow, q: '工作日 8 点' })).groups[0].items.map((it) => it.title), ['工作日 8 点']);
});

// —— 一句话 → 操作 ——
const NL = {
  name: new Proxy({}, { get: (_, k) => String(k) }), arg: new Proxy({}, { get: (_, k) => String(k) }), when: new Proxy({}, { get: (_, k) => String(k) }),
  none: { running: 'none-running', session: 'none-session' }, agent: (a) => a, more: (n) => ` (${n})`, sep: ',', on: 'on', off: 'off',
};
const M = (over = {}) => {
  const calls = [];
  return { calls, sessions: SESSIONS, settingDefs: SETTINGS, NL, canRoutine: true, scheduleText: (s) => s.type + ' ' + s.hour, canSplit: () => true, canWindow: () => true, canArchive: () => true,
    stopAll: () => calls.push(['stopAll']), createRoutine: (a) => calls.push(['routine', a]), sessionAct: (s, act) => calls.push(['ses', s.id, act]), changeSetting: (d, v) => calls.push(['set', d.id, v]), ...over };
};

test('像不像一句指令', () => {
  assert.ok(looksLikeSentence('把昨天讲壁纸的会话分屏打开'));
  assert.ok(looksLikeSentence('关掉通知'));
  assert.ok(!looksLikeSentence('壁纸'));
  assert.ok(!looksLikeSentence('codex yuyin'));
});

test('找会话再做事：时间、agent、动作都认', () => {
  const m = M();
  const p = parseNL('把昨天讲壁纸的会话分屏打开', m, NOW);
  assert.equal(p.focus.id, 'a1', '昨天的只有 Antigravity 那一条');
  assert.deepEqual(p.steps.map((s) => s.name), ['find', 'split']);
  p.run();
  assert.deepEqual(m.calls, [['ses', 'a1', 'split']]);
  assert.equal(parseNL('打开讲财务的会话', M(), NOW).empty, true);
});

test('建定时任务：时间、由谁执行、内容拆开', () => {
  const m = M();
  const p = parseNL('每天早上九点让 claude 跑一遍测试', m, NOW);
  p.run();
  assert.deepEqual(m.calls[0][1], { schedule: { type: 'daily', hour: 9, minute: 0 }, agent: 'claude', prompt: '跑一遍测试' });
  assert.equal(parseNL('每天早上九点让 claude 跑一遍测试', M({ canRoutine: false }), NOW), null);
  // 点了执行不了定时任务的那一家：不替用户换人
  assert.equal(parseNL('每天早上九点让 codex 跑一遍测试', m, NOW), null);
});

test('改设置与批量停', () => {
  const m = M();
  parseNL('切到浅色', m, NOW).run();
  parseNL('关掉通知', m, NOW).run();
  const stop = parseNL('把正在跑的都停掉', m, NOW);
  assert.equal(stop.danger, true);
  stop.run();
  assert.deepEqual(m.calls, [['set', 'theme', 'light'], ['set', 'notify', false], ['stopAll']]);
});

test('认不出来的回 null（交给 agent）', () => {
  assert.equal(parseNL('帮我看看昨晚的构建为什么失败', M(), NOW), null);
});
