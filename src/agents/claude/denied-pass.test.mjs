import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { grantPass, takePass, ruleFor, addLocalAllowRule, makeDeniedPassHook, matchKeyOf } from './denied-pass.mjs';

test('通行证：同会话、同工具、同命令才认，一次就销；别的会话 / 别的命令不认；过期作废', () => {
  grantPass('admin', 's1', 'Bash', { command: 'git push -f', description: 'push' });
  assert.equal(takePass('admin', 's2', 'Bash', { command: 'git push -f' }), false, '别的会话');
  assert.equal(takePass('admin', 's1', 'Bash', { command: 'git push' }), false, '别的命令');
  assert.equal(takePass('admin', 's1', 'PowerShell', { command: 'git push -f' }), false, '别的工具');
  assert.equal(takePass('admin', 's1', 'Bash', { command: '  git push -f ', description: '换了说明也认' }), true);
  assert.equal(takePass('admin', 's1', 'Bash', { command: 'git push -f' }), false, '只放一次');
  const t0 = 1_000_000;
  grantPass('admin', 's1', 'Write', { file_path: 'C:/a.txt', content: 'x' }, t0);
  assert.equal(takePass('admin', 's1', 'Write', { file_path: 'C:/a.txt', content: 'y' }, t0 + 11 * 60_000), false, '10 分钟过期');
  assert.equal(matchKeyOf('mcp__x__y', { b: 1, a: 2 }), matchKeyOf('mcp__x__y', { a: 2, b: 1 }));
});

test('规则：命令原样、网页按域名、MCP 整个工具；多行 / 带括号 / 带通配的命令和别的工具不写', () => {
  assert.equal(ruleFor('Bash', { command: 'git push origin main' }), 'Bash(git push origin main)');
  assert.equal(ruleFor('PowerShell', { command: 'Get-ChildItem C:\temp' }), 'PowerShell(Get-ChildItem C:\temp)');
  assert.equal(ruleFor('WebFetch', { url: 'https://example.com/a?b=1' }), 'WebFetch(domain:example.com)');
  assert.equal(ruleFor('mcp__github__create_pr', {}), 'mcp__github__create_pr');
  assert.equal(ruleFor('Bash', { command: 'a\nb' }), null);
  assert.equal(ruleFor('Bash', { command: 'echo $(whoami)' }), null);
  assert.equal(ruleFor('Bash', { command: 'rm *.log' }), null);
  assert.equal(ruleFor('Write', { file_path: 'x' }), null);
});

test('写 settings.local.json：并进已有的、不重复；文件坏了不覆盖', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'denied-pass-'));
  mkdirSync(path.join(dir, '.claude'));
  const f = path.join(dir, '.claude', 'settings.local.json');
  writeFileSync(f, JSON.stringify({ autoMemoryEnabled: false, permissions: { allow: ['Read'] } }));
  assert.equal(addLocalAllowRule(dir, 'Bash(ls)').added, true);
  assert.equal(addLocalAllowRule(dir, 'Bash(ls)').added, false);
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  assert.deepEqual(doc.permissions.allow, ['Read', 'Bash(ls)']);
  assert.equal(doc.autoMemoryEnabled, false);
  writeFileSync(f, '{ broken');
  assert.throws(() => addLocalAllowRule(dir, 'Bash(pwd)'));
  assert.equal(readFileSync(f, 'utf8'), '{ broken');
  const fresh = mkdtempSync(path.join(os.tmpdir(), 'denied-pass-'));
  assert.equal(addLocalAllowRule(fresh, 'Bash(pwd)').added, true);
});

test('钩子：有通行证回 allow 并销掉；没有不表态', async () => {
  let sid = 's9';
  const hook = makeDeniedPassHook({ key: 'k', sid: () => sid });
  assert.deepEqual(await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } }), {});
  grantPass('k', 's9', 'Bash', { command: 'x' });
  const r = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } });
  assert.equal(r.hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } }), {});
});
