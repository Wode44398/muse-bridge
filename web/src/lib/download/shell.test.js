import test from 'node:test';
import assert from 'node:assert/strict';
import { DownloadError, downloadErrorText, mustHandOver } from './index.js';

// nativeDesktop.js 在模块顶层取 window.BridgeDesktop，所以每种壳各载入一份
async function needs(bridgeDesktop, userAgent = 'Mozilla/5.0 Chrome/140.0') {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  if (bridgeDesktop) globalThis.window = { BridgeDesktop: bridgeDesktop };
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent }, configurable: true });
  try { return (await import('../nativeDesktop.js?case=' + Math.random())).shellNeedsPageDownload(); }
  finally { delete globalThis.window; Object.defineProperty(globalThis, 'navigator', own); }
}

test('没有下载看护的桌面壳由页面收取；有看护的、浏览器都不用', async () => {
  assert.equal(await needs({ app: { saveAs() {} } }), true);
  assert.equal(await needs({ app: { verifiedDownloads: 'yes' } }), true);   // 只认 true
  assert.equal(await needs({ app: { verifiedDownloads: true } }), false);
  assert.equal(await needs({ app: { verifiedDownloads: true } }, 'Chrome/140 Electron/40.1.0'), false);
  assert.equal(await needs(null, 'Mozilla/5.0 Chrome/140 Electron/40.1.0 Safari/537.36'), true);   // 没注入 BridgeDesktop 的第三方壳
  assert.equal(await needs(null), false);
});

test('每种失败都有可读的原因；分享页没有「登录」这种说法', () => {
  const say = (code, o, opt) => downloadErrorText(new DownloadError(code, o), opt);
  assert.equal(say('interrupted', { got: 41 * 1048576, total: 107 * 1048576 }), '连接中断，已接收 41.0 MB / 107.0 MB');
  assert.equal(say('interrupted'), '网络中断');
  assert.equal(say('http', { status: 409 }), '服务器返回 409');
  assert.match(say('auth', { status: 401 }), /重新登录/);
  assert.doesNotMatch(say('auth', { status: 401 }, { shared: true }), /登录/);
  for (const code of ['changed', 'missing', 'storage']) assert.doesNotMatch(say(code), /download/);
});

test('只有太大、说不出总长才改走系统下载', () => {
  assert.deepEqual(['too-large', 'unknown-length', 'interrupted', 'changed', 'auth', 'missing', 'http', 'storage'].filter((c) => mustHandOver(new DownloadError(c))), ['too-large', 'unknown-length']);
  assert.equal(mustHandOver(new Error('x')), false);
});
