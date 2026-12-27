import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './pool/accounts.mjs';
import { cleanApproval, cleanBehavior, behaviorSettings, behaviorThreadParams, reasoningSummaryOf, effectiveSettings, INSTRUCTIONS_MAX } from './settings.mjs';
import { styleChoices, styleContext } from './settings/style.mjs';
import { updateMemory, memorySettings } from './settings/memory.mjs';
import { homeFeatures } from './approvals/index.mjs';

function freshRegistry(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-settings-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
}

test('行为设置：只留认识的键与合法值，空值回到跟随 Codex', () => {
  const b = cleanBehavior({ webSearch: 'live', reasoningSummary: 'bogus', verbosity: null, askUser: 'yes', networkAccess: true, extra: 1 });
  assert.deepEqual(b, { webSearch: 'live', verbosity: '', askUser: false, networkAccess: true });
  assert.equal(behaviorSettings().askWait, true, '提问后等待回答默认打开');
  assert.deepEqual(cleanBehavior({ askWait: false }), { askWait: false });
  assert.equal(cleanBehavior({ instructions: 'a\r\nb' }).instructions, 'a\nb');
  assert.equal(cleanBehavior({ instructions: 'x'.repeat(INSTRUCTIONS_MAX + 50) }).instructions.length, INSTRUCTIONS_MAX);
  assert.deepEqual(cleanBehavior(null), {});
});

test('行为设置 → 线程参数：只覆盖设了的项，默认允许提问', (t) => {
  freshRegistry(t);
  const d = behaviorThreadParams();
  // 推理摘要的「自动」真按 auto 下发（Codex 模型目录的默认是 none，不下发就一个字的思考都不回）
  assert.deepEqual(d.config, { model_reasoning_summary: 'auto' });
  assert.equal(reasoningSummaryOf(), 'auto');
  assert.equal(d.features.userInputInDefaultMode, true);
  assert.equal(d.instructions, '');
  accounts.setPoolSettings({ behavior: cleanBehavior({ webSearch: 'disabled', reasoningSummary: 'detailed', verbosity: 'low', networkAccess: true, askUser: false, instructions: '  用中文回答  ' }) });
  const p = behaviorThreadParams();
  assert.deepEqual(p.config, {
    web_search: 'disabled', model_reasoning_summary: 'detailed', model_verbosity: 'low',
    sandbox_workspace_write: { network_access: true },
  });
  assert.equal(p.features.userInputInDefaultMode, false);
  assert.deepEqual(homeFeatures(p.features), { default_mode_request_user_input: false });
  assert.equal(p.instructions, '用中文回答');
  // 再改一项不冲掉别的
  accounts.setPoolSettings({ behavior: cleanBehavior({ webSearch: '' }) });
  const s = behaviorSettings();
  assert.equal(s.webSearch, '');
  assert.equal(s.reasoningSummary, 'detailed');
});

test('审批默认档：只改一项不冲掉同一身份已存的另一项', (t) => {
  freshRegistry(t);
  accounts.setPoolSettings({ approval: cleanApproval({ admin: { approvalPolicy: 'on-request', sandbox: 'workspace-write' } }) });
  accounts.setPoolSettings({ approval: cleanApproval({ admin: { approvalPolicy: 'untrusted' } }) });
  const eff = effectiveSettings({ kind: 'admin' });
  assert.equal(eff.approvalPolicy, 'untrusted');
  assert.equal(eff.sandbox, 'workspace-write');
  // 成员的档夹到成员允许的范围：完全访问不收
  accounts.setPoolSettings({ approval: cleanApproval({ member: { approvalPolicy: 'never', sandbox: 'danger-full-access' } }) });
  const m = effectiveSettings({ kind: 'user' });
  assert.equal(m.approvalPolicy, 'on-request');
  assert.equal(m.sandbox, 'workspace-write');
});

test('风格按项保存和恢复默认，只接受白名单，不拼入未知值', (t) => {
  freshRegistry(t);
  assert.equal(styleContext(null, behaviorSettings()), null);
  for (const [key, values] of Object.entries(styleChoices)) {
    for (const value of values) {
      accounts.setPoolSettings({ behavior: cleanBehavior({ [key]: value }) });
      assert.ok(styleContext(null, behaviorSettings())['bridge.style'].value);
    }
    assert.deepEqual(cleanBehavior({ [key]: 'bogus' }), {});
    accounts.setPoolSettings({ behavior: cleanBehavior({ [key]: null }) });
    assert.equal(styleContext(null, behaviorSettings()), null);
  }
});

test('记忆设置不泄露其他配置，不接受任意键或隐式开关，识别上层覆盖', async () => {
  const server = { request: async method => method === 'config/read'
    ? { config: { features: { memories: true }, memories: { no_memories_if_mcp_or_web_search: true }, other: 'private' } }
    : { status: 'okOverridden' } };
  assert.deepEqual(await memorySettings(server), { enabled: true, allowTools: false });
  for (const patch of [{ enabled: 1 }, { other: true }, { enabled: true, allowTools: true }, null]) {
    await assert.rejects(updateMemory(server, patch), { status: 400 });
  }
  await assert.rejects(updateMemory(server, { enabled: false }), { status: 409 });
});
