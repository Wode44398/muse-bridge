// 自动模式安全检查的环境说明：主机管理员带 bridge 主机说明；注册用户只在主机开了「允许注册用户使用自动模式」时带，
// 且写的是成员的租户边界（不是「主人的电脑」）；快照访客、第三方模型一律不带。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-amrules-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const S = await import('../../runtime/claude-settings.mjs');
const { autoModeRules, autoModeNudge } = await import('./auto-mode-rules.mjs');

const admin = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'admin'), cwd: tmp, shell: true };
const member = { kind: 'user', key: 'u:dora', dataDir: path.join(tmp, 'dora'), cwd: path.join(tmp, 'users', 'dora'), shell: true, sandbox: true };

test('注册用户：开关关着不带；开了带成员边界、不带主人电脑说明', () => {
  assert.deepEqual(autoModeRules({ ctx: member }), {});
  assert.equal(autoModeNudge({ ctx: member }), '');
  S.setClaudeSettings(admin, { allowMemberAutoMode: true });
  const r = autoModeRules({ ctx: member, browserOn: true, deviceOn: true, termOn: true });
  const env = r.autoMode.environment.join('\n');
  assert.equal(r.autoMode.environment[0], '$defaults');
  assert.match(env, /Host containment \(multi-user bridge server\)/);
  assert.ok(env.includes(member.cwd));
  assert.doesNotMatch(env, /owner of this Windows PC/);
  assert.doesNotMatch(env, /User's computer/);   // 成员没有主人设备这类工具，说明也不给
  assert.ok(r.autoMode.allow.includes('$defaults'));
  assert.ok(autoModeNudge({ ctx: member }).length > 0);
  // 快照访客、第三方模型不带
  assert.deepEqual(autoModeRules({ ctx: { ...member, snap: true } }), {});
  assert.deepEqual(autoModeRules({ ctx: member, snap: true }), {});
  S.setClaudeSettings(admin, { allowMemberAutoMode: false });
});

test('主机管理员照旧带主机说明', () => {
  const r = autoModeRules({ ctx: admin });
  assert.match(r.autoMode.environment.join('\n'), /owner of this Windows PC/);
  assert.doesNotMatch(r.autoMode.environment.join('\n'), /multi-user bridge server/);
});
