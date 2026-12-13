// node --test web/src/components/settings/collab/core.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMIT_KEYS, cleanSpaces, limitKeys, effectiveLimits, limitChanged, anyLimitChanged, limitOptions, limitsWith, inRange,
  availableAgents, agentOn, agentsWith, lastAgent, spaceBody, offBody, hintBody, hintDirty, HINT_MAX,
  spaceRows, rowOf, memoryView, errorKind, tailPath, midPath, baseName, samePath,
  parsePid, pidSpace, pidLimit, touchStack, deskLoc, parseDeskSub, PID_LIST, PID_HINTS,
} from './core.js';

// 服务端 S4 的真实形状（src/collab/spaces.mjs 的 DEFAULT_LIMITS / LIMIT_RANGE）
const DEFAULTS = { maxLive: 6, maxChildren: 8, maxStreak: 6, maxDepth: 3 };
const RANGE = { maxLive: [1, 12], maxChildren: [1, 20], maxStreak: [1, 20], maxDepth: [1, 5] };
const SPACES = cleanSpaces({ spaces: [], defaults: DEFAULTS, range: RANGE });

test('cleanSpaces：认得的四项都留下，规整每条登记', () => {
  const r = cleanSpaces({
    spaces: [{ path: 'D:\\a', key: 'd:/a', since: 5, askFirst: true, agents: ['claude', '', 3], memoryDir: 'D:\\a\\memory', memorySource: 'workspace', limits: { maxLive: 3 } },
      { path: '' }, null, { path: 'E:\\b', limits: [1] }],
    defaults: DEFAULTS, range: RANGE,
  });
  assert.deepEqual(r.defaults, DEFAULTS);
  assert.deepEqual(r.range, RANGE);
  assert.equal(r.spaces.length, 2);
  assert.deepEqual(r.spaces[0], { path: 'D:\\a', key: 'd:/a', since: 5, askFirst: true, debug: false, agents: ['claude'], memoryDir: 'D:\\a\\memory', memorySource: 'workspace', limits: { maxLive: 3 } });
  assert.deepEqual(r.spaces[1], { path: 'E:\\b', key: '', since: 0, askFirst: false, debug: false, agents: null, memoryDir: '', memorySource: '', limits: null });
});

test('cleanSpaces：默认值不在范围里、范围坏了的那一项不画；没有回包时什么都没有', () => {
  const r = cleanSpaces({ defaults: { ...DEFAULTS, maxDepth: 9, maxStreak: 2 }, range: { ...RANGE, maxStreak: [5, 1], extra: [1, 2] } });
  assert.deepEqual(limitKeys(r.defaults, r.range), ['maxLive', 'maxChildren']);
  const none = cleanSpaces(null);
  assert.deepEqual(none, { spaces: [], defaults: {}, range: {} });
  assert.deepEqual(limitKeys(none.defaults, none.range), []);
});

test('effectiveLimits：存着的叠在默认值上，越界的、不认识的不算', () => {
  assert.deepEqual(effectiveLimits(null, DEFAULTS, RANGE), DEFAULTS);
  assert.deepEqual(effectiveLimits({ maxLive: 10, maxDepth: 1 }, DEFAULTS, RANGE), { maxLive: 10, maxChildren: 8, maxStreak: 6, maxDepth: 1 });
  assert.deepEqual(effectiveLimits({ maxLive: 99, maxChildren: 2.5, maxStreak: '7', bogus: 1 }, DEFAULTS, RANGE), DEFAULTS);
  assert.deepEqual(Object.keys(effectiveLimits({}, SPACES.defaults, SPACES.range)), LIMIT_KEYS);
});

test('limitChanged / anyLimitChanged：存着一个和默认值相同的数不算改过', () => {
  assert.equal(limitChanged({ maxLive: 6 }, 'maxLive', DEFAULTS, RANGE), false);
  assert.equal(limitChanged({ maxLive: 7 }, 'maxLive', DEFAULTS, RANGE), true);
  assert.equal(limitChanged({ maxLive: 70 }, 'maxLive', DEFAULTS, RANGE), false);
  assert.equal(limitChanged(null, 'maxLive', DEFAULTS, RANGE), false);
  assert.equal(anyLimitChanged({ maxLive: 6, maxDepth: 3 }, DEFAULTS, RANGE), false);
  assert.equal(anyLimitChanged({ maxDepth: 2 }, DEFAULTS, RANGE), true);
});

test('inRange：两头都含，只认整数', () => {
  assert.equal(inRange(1, [1, 5]), true);
  assert.equal(inRange(5, [1, 5]), true);
  assert.equal(inRange(0, [1, 5]), false);
  assert.equal(inRange(6, [1, 5]), false);
  assert.equal(inRange(2.5, [1, 5]), false);
  assert.equal(inRange('3', [1, 5]), false);
  assert.equal(inRange(3, null), false);
});

test('limitOptions：下限到上限逐个，标出默认值', () => {
  const o = limitOptions('maxDepth', DEFAULTS, RANGE);
  assert.deepEqual(o.map((x) => x.value), [1, 2, 3, 4, 5]);
  assert.deepEqual(o.filter((x) => x.isDefault).map((x) => x.value), [3]);
  assert.equal(limitOptions('maxChildren', DEFAULTS, RANGE).length, 20);
  assert.deepEqual(limitOptions('nope', DEFAULTS, RANGE), []);
});

test('limitsWith：改一项 → 整份 limits，只留和默认值不同的', () => {
  assert.deepEqual(limitsWith(null, 'maxLive', 9, DEFAULTS, RANGE), { ok: true, limits: { maxLive: 9 } });
  // 别的项原样带上（请求体是整份替换，漏带就被服务端清掉）
  assert.deepEqual(limitsWith({ maxDepth: 2 }, 'maxLive', 9, DEFAULTS, RANGE), { ok: true, limits: { maxDepth: 2, maxLive: 9 } });
  // 选回默认值 = 这一项恢复默认；一项不剩 = null
  assert.deepEqual(limitsWith({ maxLive: 9 }, 'maxLive', 6, DEFAULTS, RANGE), { ok: true, limits: null });
  assert.deepEqual(limitsWith({ maxLive: 9, maxDepth: 2 }, 'maxLive', null, DEFAULTS, RANGE), { ok: true, limits: { maxDepth: 2 } });
  // 存着的坏值、等于默认值的值顺手清掉
  assert.deepEqual(limitsWith({ maxLive: 99, maxStreak: 6, bogus: 3 }, 'maxDepth', 4, DEFAULTS, RANGE), { ok: true, limits: { maxDepth: 4 } });
});

test('limitsWith：越界、不是整数、不认识的项不发请求', () => {
  assert.deepEqual(limitsWith(null, 'maxLive', 13, DEFAULTS, RANGE), { ok: false, reason: 'range' });
  assert.deepEqual(limitsWith(null, 'maxLive', 0, DEFAULTS, RANGE), { ok: false, reason: 'range' });
  assert.deepEqual(limitsWith(null, 'maxLive', 2.5, DEFAULTS, RANGE), { ok: false, reason: 'range' });
  assert.deepEqual(limitsWith(null, 'bogus', 2, DEFAULTS, RANGE), { ok: false, reason: 'range' });
  // 没拿到范围（老服务端）：一项都不能改
  assert.deepEqual(limitsWith(null, 'maxLive', 2, {}, {}), { ok: false, reason: 'range' });
});

test('availableAgents：按四家的固定顺序，不认识的排后面、去重', () => {
  assert.deepEqual(availableAgents([{ id: 'dimensio' }, { id: 'agy' }, { id: 'claude' }, { id: 'codex' }]), ['claude', 'codex', 'agy', 'dimensio']);
  assert.deepEqual(availableAgents([{ id: 'zeta' }, { id: 'agy' }, { id: 'agy' }, null, { id: '' }]), ['agy', 'zeta']);
  assert.deepEqual(availableAgents(null), []);
});

test('agentsWith：拨一家 → 请求体里的 agents；全开回 null', () => {
  const all = ['claude', 'codex', 'agy'];
  assert.equal(agentOn(null, 'agy'), true);
  assert.equal(agentOn(['claude'], 'agy'), false);
  assert.deepEqual(agentsWith(null, all, 'codex', false), { ok: true, agents: ['claude', 'agy'] });
  assert.deepEqual(agentsWith(['claude', 'agy'], all, 'codex', true), { ok: true, agents: null });
  assert.deepEqual(agentsWith(['agy'], all, 'claude', true), { ok: true, agents: ['claude', 'agy'] });
  // 登记里有、但这个身份已经不能用的那一家不带进去
  assert.deepEqual(agentsWith(['claude', 'dimensio'], all, 'codex', true), { ok: true, agents: ['claude', 'codex'] });
  // 最后一家不能关
  assert.deepEqual(agentsWith(['agy'], all, 'agy', false), { ok: false, reason: 'last' });
  assert.equal(lastAgent(['agy'], all, 'agy'), true);
  assert.equal(lastAgent(null, all, 'agy'), false);
  assert.deepEqual(agentsWith(null, all, 'dimensio', true), { ok: false, reason: 'unknown' });
});

test('spaceBody / offBody：只带这一次改的那几项', () => {
  assert.deepEqual(spaceBody('D:\\a', { askFirst: true }), { path: 'D:\\a', on: true, askFirst: true });
  assert.deepEqual(spaceBody('D:\\a', { limits: null }), { path: 'D:\\a', on: true, limits: null });
  assert.deepEqual(spaceBody('D:\\a', { memoryDir: '' }), { path: 'D:\\a', on: true, memoryDir: '' });
  assert.deepEqual(spaceBody('D:\\a', { agents: ['claude'], askFirst: undefined }), { path: 'D:\\a', on: true, agents: ['claude'] });
  assert.deepEqual(spaceBody('D:\\a'), { path: 'D:\\a', on: true });
  assert.deepEqual(offBody('D:\\a'), { path: 'D:\\a', on: false });
});

test('hintBody / hintDirty：空 = 恢复默认，超长不发', () => {
  assert.deepEqual(hintBody('codex', '  代码审查\n 与接口  '), { ok: true, hints: { codex: '代码审查 与接口' } });
  assert.deepEqual(hintBody('codex', '   '), { ok: true, hints: { codex: null } });
  assert.deepEqual(hintBody('codex', 'x'.repeat(HINT_MAX)), { ok: true, hints: { codex: 'x'.repeat(HINT_MAX) } });
  assert.deepEqual(hintBody('codex', 'x'.repeat(HINT_MAX + 1)), { ok: false, reason: 'long' });
  assert.equal(hintDirty('a  b', 'a b'), false);
  assert.equal(hintDirty('a b c', 'a b'), true);
});

test('spaceRows：先看登记、没拿到登记时看总览；临时对话不列；登记里多出来的排在后面', () => {
  const ws = [
    { key: 'd:/a', path: 'D:\\a', name: 'A', collab: { since: 1 } },
    { key: 'd:/b', path: 'D:\\b', name: '', collab: null },
    { key: 'tmp', path: 'C:\\tmp', name: '临时对话', temp: true, collab: null },   // i18n-ignore 测试数据
    { key: 'd:/c', path: 'D:\\c', name: 'C', collab: { since: 2 } },
  ];
  const early = spaceRows(ws, null);
  assert.deepEqual(early.on.map((r) => r.key), ['d:/a', 'd:/c']);
  assert.deepEqual(early.off.map((r) => [r.key, r.name]), [['d:/b', 'b']]);
  // 登记还没拿到：总览里的 collab 先顶上（上限没有）
  assert.deepEqual(early.on[0].entry, { path: 'D:\\a', key: 'd:/a', since: 1, askFirst: false, debug: false, agents: null, memoryDir: '', memorySource: '', limits: null, partial: true });
  const ov = spaceRows([{ key: 'k', path: 'K:\\k', collab: { since: 3, askFirst: true, agents: ['agy'], memory: { dir: 'K:\\k\\memory', source: 'workspace' } } }], null);
  assert.deepEqual([ov.on[0].entry.askFirst, ov.on[0].entry.agents, ov.on[0].entry.memoryDir, ov.on[0].entry.memorySource], [true, ['agy'], 'K:\\k\\memory', 'workspace']);
  assert.equal(early.off[0].entry, null);
  // 登记说 c 已经关了、b 刚开（总览还没重拉）、e 只在登记里
  const reg = cleanSpaces({ spaces: [{ path: 'D:\\A', key: '' }, { path: 'D:\\b', key: 'd:/b' }, { path: 'E:\\e', key: 'e:/e' }], defaults: DEFAULTS, range: RANGE }).spaces;
  const rows = spaceRows(ws, reg);
  assert.deepEqual(rows.on.map((r) => r.key), ['d:/a', 'd:/b', 'e:/e']);
  assert.deepEqual(rows.off.map((r) => r.key), ['d:/c']);
  assert.equal(rows.on[0].entry.path, 'D:\\A');
  assert.equal(rows.on[2].name, 'e');
  assert.equal(rowOf(rows, 'd:/c').on, false);
  assert.equal(rowOf(rows, 'e:\\e').key, 'e:/e');
  assert.equal(rowOf(rows, 'zzz'), null);
});

test('memoryView：定下来 / 待判定 / 冲突 / 越界', () => {
  const base = { path: 'D:\\a', memoryDir: 'D:\\a\\memory', memorySource: 'workspace' };
  assert.deepEqual(memoryView(base), { state: 'ok', dir: 'D:\\a\\memory', source: 'workspace', pinned: false });
  assert.deepEqual(memoryView({ ...base, memorySource: 'pinned' }).pinned, true);
  assert.equal(memoryView({ ...base, memoryDir: '', memorySource: '' }).state, 'pending');
  // 旧插件导进来的：目录有、来源还没补判
  assert.equal(memoryView({ ...base, memorySource: '' }).state, 'pending');
  // 记忆接口已经判出来了，登记还没写回
  assert.deepEqual(memoryView({ ...base, memoryDir: '', memorySource: '' }, { on: true, dir: 'C:\\m', source: 'claude-memory' }), { state: 'ok', dir: 'C:\\m', source: 'claude-memory', pinned: false });
  assert.deepEqual(memoryView({ ...base, memoryDir: '', memorySource: 'conflict' }), { state: 'conflict', dir: '', source: 'conflict', pinned: false });
  assert.equal(memoryView({ ...base, memorySource: '' }, { on: false, reason: 'conflict' }).state, 'conflict');
  const b = memoryView({ ...base, memorySource: 'pinned' }, { on: false, reason: 'boundary' });
  assert.equal(b.state, 'boundary');
  assert.equal(b.dir, 'D:\\a\\memory');
  assert.equal(b.pinned, true);
  assert.equal(memoryView(null).state, 'pending');
});

test('errorKind：服务端的拒绝归成界面上的几类', () => {
  const E = (status, error) => Object.assign(new Error('HTTP ' + status), { status, body: { error } });
  assert.equal(errorKind(E(403, 'memoryDir 必须在你的工作空间里')), 'outside');
  assert.equal(errorKind(E(403, '项目路径必须位于你的工作空间内')), 'outside');
  assert.equal(errorKind(E(403, 'memoryDir 不能放在 .bridge 系统目录里')), 'system');
  assert.equal(errorKind(E(403, 'memoryDir 不能放在数据目录里')), 'data');
  assert.equal(errorKind(E(400, 'memoryDir 不能是盘根')), 'root');
  assert.equal(errorKind(E(400, 'memoryDir 不能是网络路径（UNC / WSL）')), 'network');
  assert.equal(errorKind(E(400, 'memoryDir 不能是协作空间本身或它的上级目录（那样整片 .md 都会被当成记忆）')), 'self');
  assert.equal(errorKind(E(400, 'memoryDir 不能是家目录、你的整个工作空间或它们的上级目录')), 'broad');
  assert.equal(errorKind(E(404, '路径不存在')), 'missing');
  assert.equal(errorKind(E(400, '请选择文件夹')), 'notdir');
  assert.equal(errorKind(E(400, 'limits.maxLive 要是 1–12 的整数')), 'range');
  assert.equal(errorKind(E(400, 'codex 的特长最多 120 字')), 'long');
  assert.equal(errorKind(E(400, '协作空间数量已达上限')), 'full');
  assert.equal(errorKind(E(403, '快照访客不能使用协作')), 'denied');
  assert.equal(errorKind(E(500, '协作空间没能保存：EPERM')), 'server');
  assert.equal(errorKind(E(400, '别的')), 'other');
  assert.equal(errorKind(new Error('Failed to fetch')), 'offline');
  assert.equal(errorKind(Object.assign(new Error('x'), { status: 403, body: 'memoryDir 必须在你的工作空间里' })), 'outside');
});

test('路径的小工具', () => {
  assert.equal(tailPath('D:\\Vault\\Claude\\bridge build\\web'), '…\\bridge build\\web');
  assert.equal(tailPath('D:\\a\\b'), 'D:\\a\\b');
  assert.equal(baseName('D:\\a\\proj\\'), 'proj');
  assert.equal(samePath('D:\\A\\', 'd:/a'), true);
  assert.equal(samePath('', ''), false);
});

test('页面键：手机 pid、外部直达、桌面子页', () => {
  assert.deepEqual(parsePid('collab'), { page: 'list', key: '', limit: '' });
  assert.deepEqual(parsePid('collab:hints'), { page: 'hints', key: '', limit: '' });
  assert.deepEqual(parsePid(pidSpace('d:/a:b')), { page: 'space', key: 'd:/a:b', limit: '' });
  assert.deepEqual(parsePid(pidLimit('maxDepth', 'd:/a:b')), { page: 'limit', key: 'd:/a:b', limit: 'maxDepth' });
  assert.equal(parsePid('collab:lim:nope:x'), null);
  assert.equal(parsePid('collab:sp:'), null);
  assert.equal(parsePid('general'), null);
  assert.deepEqual(touchStack('collab'), ['root', PID_LIST]);
  assert.deepEqual(touchStack('collab:hints'), ['root', PID_LIST, PID_HINTS]);
  assert.deepEqual(touchStack(pidSpace('k')), ['root', PID_LIST, 'collab:sp:k']);
  assert.deepEqual(touchStack(pidLimit('maxLive', 'k')), ['root', PID_LIST, 'collab:sp:k', 'collab:lim:maxLive:k']);
  assert.equal(touchStack('about'), null);
  assert.equal(deskLoc('collab'), 'collab');
  assert.equal(deskLoc('collab:hints'), 'collab#hints');
  assert.equal(deskLoc(pidSpace('d:/a#1')), 'collab#sp:d:/a#1');
  assert.equal(deskLoc(pidLimit('maxLive', 'k')), 'collab#sp:k');
  assert.equal(deskLoc('general'), '');
  assert.deepEqual(parseDeskSub(''), { page: 'list', key: '' });
  assert.deepEqual(parseDeskSub('hints'), { page: 'hints', key: '' });
  assert.deepEqual(parseDeskSub('sp:d:/a#1'), { page: 'space', key: 'd:/a#1' });
});

test('midPath：长路径省略中间、保留首尾，不超过上限', () => {
  const long = String.raw`C:\Users\someone\projects\a-very-long-workspace-name\sub`;
  assert.equal(midPath(long, 36), String.raw`C:\…\a-very-long-workspace-name\sub`);
  assert.equal(midPath(long, 60), long);
  assert.equal(midPath(long, 50), String.raw`C:\…\projects\a-very-long-workspace-name\sub`);
  // 连最后一段都放不下：最后一段自己从中间省略
  const deep = String.raw`C:\Users\someone\projects\an-extremely-long-folder-name-that-goes-on-and-on`;
  const m = midPath(deep, 30);
  assert.ok(m.length <= 30, m);
  assert.ok(m.startsWith(String.raw`C:\…\an-`), m);
  assert.ok(m.endsWith('-on'), m);
  // 正斜杠、根路径
  assert.equal(midPath('/home/someone/projects/a-very-long-workspace-name/sub', 40), '/home/…/a-very-long-workspace-name/sub');
  for (const max of [12, 20, 28, 36, 44]) assert.ok(midPath(long, max).length <= max, String(max));
  assert.equal(midPath('', 10), '');
});
