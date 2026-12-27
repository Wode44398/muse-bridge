import test from 'node:test';
import assert from 'node:assert/strict';
import { apkText, autostartOf, clockText, crashItems, logPlace, machineParts, netDown, pair, placeText, quotaParts, resetNote, restartWay, runNote, splitKey, todoOf, uptimeText, whenText } from './serverView.js';

const GB = 2 ** 30;

test('运行时长只写最大的两档；一轮的用时补零', () => {
  assert.deepEqual([12, 600, 7200, 7260, 86400 * 6 + 4 * 3600 + 50, 86400 * 2].map(uptimeText), ['不到 1 分钟', '10 分钟', '2 小时', '2 小时 1 分钟', '6 天 4 小时', '2 天']);
  assert.equal(uptimeText(undefined), '');
  assert.deepEqual([9, 136, 3729].map(clockText), ['0:09', '2:16', '1:02:09']);
});

test('时刻：今天、昨天、更早、跨年', () => {
  const now = new Date(2026, 11, 22, 0, 10).getTime(), at = (...x) => new Date(...x).getTime();
  assert.equal(whenText(at(2026, 11, 22, 0, 5), { now }), '今天 00:05');
  assert.equal(whenText(at(2026, 11, 21, 23, 50), { now }), '昨天 23:50');
  assert.equal(whenText(at(2026, 11, 18, 9, 10), { now }), '12-18 09:10');
  assert.equal(whenText(at(2027, 5, 30), { now, day: true }), '2027-06-30');
  assert.equal(whenText(0), '');
});

test('用了多少和一共多少同一个单位，由后者定；不清楚的不当成 0', () => {
  assert.deepEqual(pair(4.3 * GB, 6 * GB), { used: 4.3, cap: 6, unit: 'GB' });
  assert.deepEqual(pair(300 * 2 ** 20, 512 * 2 ** 20), { used: 300, cap: 512, unit: 'MB' });
  assert.deepEqual(pair(null, 6 * GB), { used: null, cap: 6, unit: 'GB' });
});

test('整机三孔：处理器读不到时没有占用，只写核数；连一共多少都没有的不画', () => {
  const s = { memTotal: 24 * GB, memFree: 14.9 * GB, cpus: 20, cpuPercent: 31, disk: { total: 640 * GB, free: 168 * GB } };
  assert.deepEqual(machineParts(s).map((p) => [p.id, Math.round(p.u * 100), p.text]), [['mem', 38, '9.1 / 24 GB'], ['cpu', 31, '6.2 / 20 核'], ['sto', 74, '472 / 640 GB']]);
  const old = machineParts({ ...s, cpuPercent: undefined, disk: null });   // 旧服务器没有这一项，盘也读不到
  assert.deepEqual(old.map((p) => [p.id, p.u === null, p.text]), [['mem', false, '9.1 / 24 GB'], ['cpu', true, '20 核']]);
  assert.deepEqual(machineParts(null), []);
});

test('托管的三孔是配额：过期的数据撤掉占用，没设上限的只写用了多少，一次没收到就没有', () => {
  const f = { quota: { cpu: 4, memoryMiB: 6144, storageMiB: 0 }, usage: { cpuPercent: 150, memoryBytes: 4.3 * GB, storageBytes: 83 * GB }, stale: false };
  assert.deepEqual(quotaParts(f).map((p) => [p.id, p.u === null ? null : Math.round(p.u * 100), p.text]), [['mem', 72, '4.3 / 6 GB'], ['cpu', 38, '1.5 / 4 核'], ['sto', null, '83 GB']]);
  assert.deepEqual(quotaParts({ ...f, stale: true }).map((p) => [p.u, p.text]), [[null, '6 GB'], [null, '4 核'], [null, '']]);
  assert.deepEqual(quotaParts({ quota: null, usage: null, stale: true }), []);
});

test('生成台账的键拆得出哪一家、谁的', () => {
  assert.deepEqual(['admin', 'u:river-ab12', 'codex:admin', 'codex:u:river-ab12', 'agy:u:x'].map(splitKey), [
    { agent: 'claude', owner: 'admin' }, { agent: 'claude', owner: 'river-ab12' }, { agent: 'codex', owner: 'admin' }, { agent: 'codex', owner: 'river-ab12' }, { agent: 'agy', owner: 'x' }]);
});

// 五种部署各自的重启手段、说法、开机自动启动、日志在哪、装在哪
const DEPLOYS = [
  ['客户端托管', { s: { supervisor: 'desktop', platform: 'win32' }, ping: { scriptAvailable: false, remote: false }, client: true, admin: { unavailable: true } }, 'service', '由桌面客户端托管', { value: null, by: '随桌面客户端启动' }, '', 'Windows · 此电脑'],
  ['admin.ps1', { s: { supervisor: null, platform: 'win32' }, ping: { scriptAvailable: true, remote: true }, client: false, admin: { autostart: { server: true, tunnel: true } } }, 'script', '', { value: true, note: '', by: '需在服务器本机上更改' }, '', 'Windows'],
  ['systemd', { s: { supervisor: 'systemd', platform: 'linux' }, ping: { scriptAvailable: false, remote: true }, client: false, admin: { unavailable: true } }, 'service', '由 systemd 托管', { value: null, by: '由系统服务管理' }, 'journalctl -u bridge', 'Linux'],
  ['Docker', { s: { supervisor: 'docker', platform: 'linux' }, ping: { scriptAvailable: false, remote: true }, client: false, admin: { unavailable: true } }, 'service', '由 Docker 托管', { value: null, by: '由系统服务管理' }, 'docker compose logs', 'Docker'],
  ['没有守护进程', { s: { supervisor: null, platform: 'linux' }, ping: { scriptAvailable: false, remote: true }, client: false, admin: { unavailable: true } }, '', '请在服务器本机上重新启动', null, '', 'Linux'],
];
for (const [name, { s, ping, client, admin }, way, note, boot, log, where] of DEPLOYS) test(`部署方式：${name}`, () => {
  assert.equal(restartWay(s, ping, client), way);
  assert.equal(runNote(s, way), note);
  assert.deepEqual(autostartOf(admin, ping, s), boot);
  assert.equal(logPlace(s), log);
  assert.equal(placeText(s, !ping.remote), where);
});

test('开机自动启动：本机可改；只装了一半的算没开并写明；脚本出错是没读到，不是没开', () => {
  const ping = { scriptAvailable: true, remote: false };
  assert.deepEqual(autostartOf({ autostart: { server: true, tunnel: false } }, ping, {}), { value: false, note: '隧道未包含在内', by: '' });
  assert.deepEqual(autostartOf({ error: 'admin.ps1 failed (exit 1)' }, ping, {}), { value: undefined, failed: true });
});

test('等着重启时写进度，分得出重启和更新', () => {
  const s = (reason) => ({ supervisor: 'systemd', liveTurns: 2, restart: { pending: true, reason, live: 2 } });
  assert.equal(runNote(s('restart'), 'service'), '最长等待 30 分钟');
  assert.match(runNote(s('update'), 'service'), /^重启时将更新服务器/);
});

test('出站不通只在自动模式、探测过又没通过时才算', () => {
  assert.equal(netDown({ mode: 'auto', checkedAt: 1, verified: false }), true);
  for (const n of [{ mode: 'auto', checkedAt: 0, verified: false }, { mode: 'auto', checkedAt: 1, verified: true }, { mode: 'manual', checkedAt: 1, verified: false }, { mode: 'pinned', checkedAt: 1, verified: false }, { mode: 'off', checkedAt: 1, verified: false }, null]) assert.equal(netDown(n), false);
});

const line = (host, more) => ({ origin: 'https://' + host, host, enabled: true, state: 'up', check: null, cert: null, ...more });
test('待处理：断开的排在前面；停用的线路不报断开；同一条线断了不说两遍', () => {
  const list = todoOf({
    overview: { service: { error: 'x' }, publicAccess: { available: true, status: 'error' }, agy: { running: false, stoppedAfterCrashes: true } },
    lines: { primary: line('a.example.com', { state: 'down' }), lines: [line('b.example.com', { cert: { daysLeft: 6 } }), line('c.example.com', { enabled: false, state: 'off', cert: { daysLeft: 1 } }), line('d.example.com', { cert: { daysLeft: 40 } })] },
    access: { trustPending: [{ id: 'x' }] }, update: { newer: true, latest: '9.1.0' }, net: { mode: 'auto', checkedAt: 1, verified: false },
  });
  assert.deepEqual(list.map((x) => [x.tone, x.text, x.go?.page]), [
    ['err', 'a.example.com 无法访问', 'server/network'], ['err', '服务器无法访问外部网络', 'server/network'], ['err', 'Antigravity 多次异常退出，已停止', 'server/activity'],
    ['warn', '无法读取服务器进程的状态', undefined], ['warn', 'b.example.com 证书 6 天后到期', 'server/network'], ['warn', '1 个账号的完全信任待确认', 'server/members'], ['warn', '服务器可更新至 9.1.0', 'server/dist'],
  ]);
});

test('待处理：平台接管了的只报状态、没有去处；都正常、什么都没读到时是空的', () => {
  const out = todoOf({ overview: { publicAccess: { status: 'error' } }, net: { mode: 'auto', checkedAt: 1 }, access: { trustPending: [{}] }, update: { newer: true, latest: '1' }, controlled: ['network', 'update', 'members'] });
  assert.deepEqual(out.map((x) => [x.text, x.go]), [['公网访问异常', undefined], ['服务器无法访问外部网络', undefined]]);
  assert.deepEqual(todoOf({}), []);
  assert.deepEqual(todoOf({ overview: { publicAccess: { status: 'error', available: false } } }), [], '公网访问模块不可用时不算异常');
});

test('安装包按发包的次序说来源；没有的写原因', () => {
  assert.deepEqual(apkText({ local: { code: 1003, source: 'cache' } }), { v: 1003, from: '发布页缓存', why: '' });
  assert.deepEqual(apkText({ local: null, mirror: { configured: true, usable: false, latest: null }, release: {} }), { v: '', from: '', why: '获取镜像清单失败' });
  assert.equal(apkText(undefined), null);
});

test('崩溃：时间、事件、栈顶几帧；报告读不出来的也列', () => {
  const [a, b] = crashItems([{ at: '2026-12-19T03:12:00Z', event: 'Allocation failed', message: 'x', stack: [' at f (a.js:1)', ' at g', ' at h'] }, { at: 'bad', event: '' }]);
  assert.equal(a.sub, 'Allocation failed · x · at f (a.js:1)');
  assert.deepEqual([b.title, b.sub], ['时间未知', '异常退出']);
});

test('崩溃的事件、原因、栈顶各截一段，长的不把后面的挤没', () => {
  const [x] = crashItems([{ at: '2026-12-19T08:12:00.000Z', event: 'e'.repeat(200), message: 'm'.repeat(300), stack: ['  at run (a.js:1:2)'] }]);
  assert.equal(x.sub, `${'e'.repeat(48)}… · ${'m'.repeat(64)}… · at run (a.js:1:2)`);
});

test('额度几时重置：按远近写钟点、星期几、日期', () => {
  const at = (...a) => new Date(...a).getTime(), now = at(2026, 11, 22, 12, 0), of = (ms) => resetNote(ms, now);
  assert.deepEqual([of(at(2026, 11, 22, 12, 20)), of(at(2026, 11, 23, 4, 0)), of(at(2026, 11, 25, 4, 0)), of(at(2027, 0, 1, 4, 0)), of(now), of(0)], ['20 分钟后重置', '04:00 重置', '周五 04:00 重置', '2027-01-01 重置', '', '']);
});
