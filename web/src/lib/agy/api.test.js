// 打开会话默认只取末尾一页：这条参数丢了页面照样能用，只是每次都把整条会话拉回来，大会话会把页面撑崩
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dataUrl = (code) => 'data:text/javascript,' + encodeURIComponent(code);
const net = dataUrl('export const asked = []; export const api = { get: async (p) => { asked.push(p); return {}; }, post: async (p, b) => { asked.push([p, b]); return {}; } };');
const source = readFileSync(new URL('./api.js', import.meta.url), 'utf8');
const { agyApi, AGY_PAGE_SIZE } = await import(dataUrl(source.replace("'../api.js'", JSON.stringify(net))));
const { asked } = await import(net);

async function urlOf(call) {
  asked.length = 0;
  await call();
  assert.equal(asked.length, 1);
  return new URL(asked[0], 'http://x');
}

test('getSession 默认带 limit，传 0 才取整条', async () => {
  const u = await urlOf(() => agyApi.getSession('s/1', 'E:\\项目', 'agy2:abc.p80'));
  assert.equal(u.pathname, '/api/agy/session/s%2F1');
  assert.deepEqual(Object.fromEntries(u.searchParams), { cwd: 'E:\\项目', fp: 'agy2:abc.p80', limit: '80' });
  assert.equal(AGY_PAGE_SIZE, 80);
  assert.equal((await urlOf(() => agyApi.getSession('s1'))).search, '?limit=80');
  assert.equal((await urlOf(() => agyApi.getSession('s1', '', '', 0))).search, '');
});

test('答审批卡带上会话：编号各进程各数各的，丢了会答到别的会话那张同号卡上', async () => {
  asked.length = 0;
  await agyApi.answerPermission('3', 'allow', 'selected', 's1');
  await agyApi.answerPermission('3', 'allow');
  assert.deepEqual(asked, [
    ['/api/agy/permission', { requestId: '3', optionId: 'allow', outcome: 'selected', sessionId: 's1' }],
    ['/api/agy/permission', { requestId: '3', optionId: 'allow', outcome: 'selected' }],
  ]);
});

test('后台会话：列表带上参数，取消后台走单独的接口', async () => {
  assert.equal((await urlOf(() => agyApi.listSessions({ background: true }))).search, '?background=1');
  assert.equal((await urlOf(() => agyApi.listSessions())).search, '');
  asked.length = 0;
  await agyApi.backgroundSession('s1', false);
  assert.deepEqual(asked, [['/api/agy/session/background', { id: 's1', background: false }]]);
});

test('翻页：下标 0 照样带上，空参数不带', async () => {
  const u = await urlOf(() => agyApi.sessionPage({ id: 's1', cwd: '', before: 0, limit: AGY_PAGE_SIZE, at: 'u:1:a' }));
  assert.equal(u.pathname, '/api/agy/session-page');
  assert.deepEqual(Object.fromEntries(u.searchParams), { id: 's1', before: '0', limit: '80', at: 'u:1:a' });
});
