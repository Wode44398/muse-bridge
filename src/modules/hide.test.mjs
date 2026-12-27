// BRIDGE_MODULES_HIDE：发行版不提供的扩展（Muse Bridge 不带媒体 / Codex）——扩展中心与 Agent 页都不列；没设时照旧。
// 老写法 vertex（2026-11-04 退役）等于它的接替者 studio。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'modules-hide-'));
after(() => { rmSync(root, { recursive: true, force: true }); });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), BRIDGE_AUDIENCE: 'self' });
process.env.BRIDGE_MODULES_HIDE = 'vertex, Codex';
process.env.BRIDGE_MODULES_SKIP = 'vertex,codex';   // 当作没装（隐藏只管没装的；装上了的照常列出）
const { moduleOffered } = await import('./registry.mjs');

test('声明不提供的扩展：没装就不列', () => {
  assert.equal(moduleOffered('studio'), false);   // HIDE 里写的是老 id vertex
  assert.equal(moduleOffered('codex'), false);
  assert.equal(moduleOffered('dimensio'), true, '没点名的照旧');
});

// 这份测试没开多用户，正好核对：安装脚本给只自己用的服务器也写了启用沙箱
test('没开多用户：沙箱存着启用也不算待重启', async () => {
  const { CONFIG_PATH } = await import('../config/index.mjs');
  const { accessState } = await import('../routes/admin-accounts.mjs');
  writeFileSync(CONFIG_PATH, JSON.stringify({ token: 'x'.repeat(32), defaultsVersion: 2, features: { multiUser: false }, memberBox: { enabled: true, agents: ['codex'] } }));
  const s = accessState();
  assert.deepEqual([s.multiUser, s.box.enabled, s.box.pendingRestart], [false, true, false]);
});

test('成员沙箱的开关也不列这一家', async () => {
  const { accessState } = await import('../routes/admin-accounts.mjs');
  assert.deepEqual(accessState().box.agents.map((a) => a.id), ['agy']);
});
