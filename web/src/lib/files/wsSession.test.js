// 文件页的现场接力（lib/files/wsSession.js）：
//   · 独立分页那一份（不带键）照旧：记下能读回，取过还在（两套外壳来回换都接得上）
//   · 工作区文件卡按挂载键各记一份：只给刚卸下又挂上的那一下用——取过即删、隔久了不算、键之间互不串
//   · 定位目标里的「顺手打开这个文件」每个挂载键只兑现一次；不带键的照旧每次都开
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveWsSession, takeWsSession, touchWsSession, clearWsSession, claimInitialOpen } from './wsSession.js';

test('独立分页那一份：记下能读回，取过仍在', () => {
  clearWsSession();
  saveWsSession({ abs: '/srv/ws/a', names: ['x.mp4'], top: 120 });
  assert.deepEqual(takeWsSession(), { abs: '/srv/ws/a', names: ['x.mp4'], top: 120, walked: 0 });
  assert.deepEqual(takeWsSession(), { abs: '/srv/ws/a', names: ['x.mp4'], top: 120, walked: 0 });
});

test('带键的现场：按键分开、取过即删，不碰独立分页那一份', () => {
  clearWsSession();
  saveWsSession({ abs: '/srv/ws/root' });
  saveWsSession({ abs: '/srv/ws/videos', names: [], top: 40 }, 'agy|/srv/ws|t3');
  saveWsSession({ abs: '/srv/ws/docs' }, 'claude|/srv/ws|ws');
  assert.equal(takeWsSession('codex|/srv/ws|t3'), null);
  assert.deepEqual(takeWsSession('agy|/srv/ws|t3'), { abs: '/srv/ws/videos', names: [], top: 40, walked: 0 });
  assert.equal(takeWsSession('agy|/srv/ws|t3'), null);
  assert.equal(takeWsSession('claude|/srv/ws|ws').abs, '/srv/ws/docs');
  assert.equal(takeWsSession().abs, '/srv/ws/root');
});

test('带键的现场只认刚卸下的：隔久了是关掉再开，回起点；卸载时 touch 一下就续上', (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  saveWsSession({ abs: '/srv/ws/videos' }, 'k-old');
  now += 60_000;
  assert.equal(takeWsSession('k-old'), null);

  saveWsSession({ abs: '/srv/ws/videos' }, 'k-touch');
  now += 60_000;
  touchWsSession('k-touch');        // 外壳卸载这一刻
  now += 200;
  assert.equal(takeWsSession('k-touch').abs, '/srv/ws/videos');
});

test('只开一次：同一个挂载键第二次不再开，换了定位目标（新键）照开；不带键每次都开', () => {
  assert.equal(claimInitialOpen('agy|/srv/ws|t7'), true);
  assert.equal(claimInitialOpen('agy|/srv/ws|t7'), false);
  assert.equal(claimInitialOpen('agy|/srv/ws|t8'), true);
  assert.equal(claimInitialOpen(''), true);
  assert.equal(claimInitialOpen(''), true);
});

test('人往里走了几层跟着现场一起记：重挂后返回键照样能退那几层', () => {
  saveWsSession({ abs: '/srv/ws/a/b', top: 0, walked: 2 }, 'claude|/srv/ws|ws');
  assert.equal(takeWsSession('claude|/srv/ws|ws').walked, 2);
  saveWsSession({ abs: '/srv/ws/a', walked: -3 }, 'k');
  assert.equal(takeWsSession('k').walked, 0, '负数当 0');
});
