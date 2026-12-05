// Codex 浏览器令牌：线程建好后绑上线程 id，agent 的浏览器与工作区面板落在同一把池键上。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mintBrowserCap, bindBrowserCap, resolveBrowserCap, revokeBrowserCap } from './codex-browser-caps.mjs';
import { poolRef, poolKey, cleanSessionId, HOST_OWNER } from '@bridge/core/runtime/principal.mjs';

const fold = (p) => String(p).toLowerCase();

test('令牌先铸后绑：绑定前按工作空间共用那份，绑定后带上线程 id；吊销后不认', () => {
  const cap = mintBrowserCap('C:\proj');
  assert.equal(resolveBrowserCap(cap).session, undefined);
  bindBrowserCap(cap, '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000');
  assert.equal(resolveBrowserCap(cap).session, '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000');
  bindBrowserCap('no-such-cap', 'x');   // 不认识的令牌：不建记录
  assert.equal(resolveBrowserCap('no-such-cap'), null);
  revokeBrowserCap(cap);
  assert.equal(resolveBrowserCap(cap), null);
});

test('池键：agent 这边（主机属主 + 线程 id）与面板那边（管理员身份 + session=线程 id）是同一把', () => {
  const sid = cleanSessionId('0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000');
  const agent = poolKey(poolRef(HOST_OWNER, 'C:\Proj', sid), fold);
  const panel = poolKey(poolRef({ kind: 'admin', key: 'admin' }, 'C:\Proj', sid), fold);
  assert.equal(agent, panel);
  // 不带会话 = 整个工作空间共用那份，和带会话的不是同一把
  assert.notEqual(agent, poolKey('C:\Proj', fold));
});
