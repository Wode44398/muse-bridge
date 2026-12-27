import test from 'node:test';
import assert from 'node:assert/strict';
import { accessState, certText, halves, hostOf, isPrivate, lastMs, outText, outages, programText, quarters, shareState, stripOf, upText } from './networkView.js';
import { historyBar } from '../../lib/publicLinesView.js';

const Q = 900_000, now = 1000 * Q + 120_000, monitor = { bucketMs: Q, now, since: now - 40 * 3600_000 };
/** i：第几格，95 是此刻 */
const cell = (i, up, down = 0, unknown = 0, ms = 20) => ({ t: (1000 - 95 + i) * Q, up, down, unknown, ms });

test('一天分成 96 格：没有记录、说不准的都空着，不当成断开', () => {
  const q = quarters([cell(0, 15), cell(1, 0, 15), cell(2, 8, 7), cell(3, 0, 0, 15), cell(95, 2)], monitor);
  assert.equal(q.length, 96);
  assert.deepEqual([q[0], q[1], q[2], q[3], q[4], q[95]], ['up', 'down', 'mixed', '', '', 'up']);
  assert.deepEqual(quarters(undefined, monitor).filter(Boolean), []);
});

test('半小时一块：其中一刻钟断过就算断过；两刻钟都没有记录才是没有记录', () => {
  const { gaps, blank } = halves(quarters([cell(0, 15), cell(1, 0, 15), cell(2, 15), cell(4, 8, 7), cell(94, 15), cell(95, 1)], monitor));
  assert.deepEqual([...gaps], [0, 2]);
  assert.equal(blank.has(1), false);   // 只记到前一刻钟，也是有记录
  assert.equal(blank.size, 48 - 4);
  assert.deepEqual(stripOf(new Set([1]), new Set([3])), { 1: 'err', 3: 'none' });
});

test('中断：挨着的几段并成一段，新的在前', () => {
  const bar = historyBar([cell(0, 0, 15), cell(1, 15), cell(4, 8, 7), cell(5, 0, 15), cell(6, 0, 7, 8), cell(7, 15)], monitor), at = (i) => (1000 - 95 + i) * Q;
  assert.deepEqual(outages(bar.segments), [{ from: at(4), to: at(7) }, { from: at(0), to: at(1) }]);
  assert.equal(quarters([cell(6, 0, 7, 8)], monitor)[6], 'mixed');
});

test('正常的比例只舍不入，没有记录时不写', () => {
  assert.equal(upText([cell(0, 1439, 1)], monitor), '正常 99.9%');
  assert.equal(upText([], monitor), '');
});

test('断着的线路用断之前量到的延迟；从来没量到过没有数', () => {
  assert.equal(lastMs([cell(0, 15, 0, 0, 40), cell(1, 15, 0, 0, 52), cell(2, 0, 15, 0, 0)]), 52);
  assert.equal(lastMs([cell(2, 0, 15, 0, 0)]), null);
  assert.equal(lastMs(undefined), null);
});

test('证书：两周以内提醒，到期了标红，没查过不写', () => {
  assert.deepEqual([60, 13, 0, -1].map((daysLeft) => certText({ daysLeft }).tone), ['', 'warn', 'warn', 'err']);
  assert.deepEqual(certText(null), { text: '', tone: '' });
});

test('公网访问：别的程序管着的不写成未开启', () => {
  assert.equal(accessState({ mode: 'off', status: 'stopped', managedBy: { label: '某服务', locked: true } }).text, '外部托管');
  assert.deepEqual(['running', 'starting', 'error', 'stopped'].map((status) => accessState({ mode: 'token', status }).text), ['已连通', '启动中', '异常', '未开启']);
  assert.equal(programText({ cloudflared: { downloading: true, progress: 42 } }), '正在下载 42%');
  assert.equal(programText({ cloudflared: { available: true, version: '2026.9.3' } }), 'cloudflared 2026.9.3');
});

test('出站：只有自动检测过又没通过才算不通；代理里的用户名和密码不露出来', () => {
  assert.deepEqual(outText({ mode: 'auto', proxy: '', checkedAt: 1, verified: false }).tone, 'bad');
  assert.equal(outText({ mode: 'pinned', proxy: 'http://user:secret@127.0.0.1:7897', checkedAt: 1 }).sub, 'http://127.0.0.1:7897 · 由 config.json 指定');
  assert.deepEqual([outText({ mode: 'pinned', proxy: 'http://a', checkedAt: 1 }).tone, outText({ mode: 'off', proxy: '', checkedAt: 0 }).text, outText({ mode: 'init', proxy: '', checkedAt: 0 }).text], ['', '直连', '尚未检测']);
  assert.equal(outText({ mode: 'auto', proxy: 'http://127.0.0.1:7897', checkedAt: 1, verified: true }).tone, 'ok');
});

test('本机、内网的地址认得出；域名和公网地址不算', () => {
  for (const o of ['http://127.0.0.1:8787', 'http://localhost', 'http://192.168.1.20:8787', 'http://10.0.0.2', 'http://172.20.0.3', 'http://100.101.1.1', 'http://[::1]:8787']) assert.equal(isPrivate(o), true, o);
  for (const o of ['https://bridge.example.com', 'http://172.32.0.1', 'http://192.0.2.20', '']) assert.equal(isPrivate(o), false, o);
  assert.equal(hostOf('https://home.example.com:28443'), 'home.example.com:28443');
});

test('分享链接：到期、次数用完都打不开', () => {
  assert.deepEqual([shareState({ expiresAt: 5 }, 6), shareState({ expiresAt: 9, maxDownloads: 2, downloads: 2 }, 6), shareState({ expiresAt: 9, maxDownloads: 2, downloads: 1 }, 6), shareState({}, 6)], ['expired', 'spent', '', '']);
});
