import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.join(HERE, 'testing', 'fake-acp-agent.mjs');

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-bypass-'));
const projectDir = path.join(tmp, 'proj');
const stateFile = path.join(tmp, 'state.json');
const noAutoFile = path.join(tmp, 'no-auto.flag');
mkdirSync(projectDir, { recursive: true });

process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'data');
process.env.AGY_BIN = FAKE_AGENT;
process.env.FAKE_ACP_STATE_FILE = stateFile;
process.env.FAKE_ACP_NO_AUTO_FILE = noAutoFile;

const { AcpClient } = await import('./acp/client.mjs');
const { decorateModeOptions, decorateModes, pickAllowOption, toAcpMode, bypassBaseCandidates } = await import('./acp/bypass.mjs');
const { extractConfigSummary } = await import('./events.mjs');

const client = new AcpClient({
  daemonCwd: path.join(tmp, 'daemon'),
  logFile: null,
  env: { ...process.env, FAKE_ACP_STATE_FILE: stateFile, FAKE_ACP_NO_AUTO_FILE: noAutoFile },
});

after(() => {
  client.shutdown();
  rmSync(tmp, { recursive: true, force: true });
});

const MODE_OPT = {
  id: 'mode', category: 'mode', type: 'select', currentValue: 'auto',
  options: [{ value: 'default' }, { value: 'auto' }, { value: 'plan' }],
};

test('bypass 纯函数：补选项幂等、按放行状态改写当前值、挑允许项', () => {
  const on = decorateModeOptions([MODE_OPT], true);
  assert.equal(on[0].currentValue, 'bypass');
  assert.deepEqual(on[0].options.map((o) => o.value), ['default', 'auto', 'plan', 'bypass']);
  assert.deepEqual(decorateModeOptions(on, true), on, '重复改写结果不变');
  assert.equal(decorateModeOptions(on, false)[0].currentValue, 'auto', '关掉放行后还原成 auto');
  assert.equal(decorateModeOptions([{ ...MODE_OPT, currentValue: 'plan' }], true)[0].currentValue, 'plan');
  // auto 按账号灰度：没有 auto 的号照样有放行这一项，垫底模式退到 accept-edits / default
  const noAuto = { ...MODE_OPT, currentValue: 'default', options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'plan' }] };
  const noAutoOn = decorateModeOptions([noAuto], true);
  assert.equal(noAutoOn[0].currentValue, 'bypass', '没有 auto 也显示放行');
  assert.deepEqual(noAutoOn[0].options.map((o) => o.value), ['default', 'accept-edits', 'plan', 'bypass']);
  assert.equal(decorateModeOptions(noAutoOn, false)[0].currentValue, 'accept-edits', '关掉放行还原成实际有的垫底模式');
  assert.deepEqual(bypassBaseCandidates([noAuto]), ['accept-edits', 'default']);
  assert.deepEqual(bypassBaseCandidates([MODE_OPT]), ['auto', 'default']);
  assert.equal(toAcpMode('bypass', [noAuto]), 'accept-edits');
  assert.equal(decorateModes({ currentModeId: 'auto' }, true).currentModeId, 'bypass');
  assert.equal(decorateModes({ currentModeId: 'default' }, true).currentModeId, 'bypass');
  assert.equal(decorateModes({ currentModeId: 'plan' }, true).currentModeId, 'plan');
  assert.equal(toAcpMode('bypass'), 'auto');
  assert.equal(toAcpMode('plan'), 'plan');
  assert.equal(pickAllowOption([
    { optionId: 'deny', kind: 'reject_once' },
    { optionId: 'always', kind: 'allow_always' },
    { optionId: 'once', kind: 'allow_once' },
  ]).optionId, 'once');
  assert.equal(pickAllowOption([{ optionId: 'deny', kind: 'reject_once' }]), null);
});

test('AcpClient：完全放行会话自动允许审批、对外显示 bypass、换回默认后恢复逐次审批', async () => {
  const snap = await client.createSession({ cwd: projectDir, desiredConfig: { mode: 'bypass' } });
  const sid = snap.sessionId;
  assert.equal(client.isBypass(sid), true);
  assert.equal(extractConfigSummary(snap.configOptions, snap.modes).mode, 'bypass', '快照对外显示 bypass');

  const resolved = [];
  const turn1 = await client.runPrompt({
    sessionId: sid,
    cwd: projectDir,
    promptBlocks: [{ type: 'text', text: '跑个命令 [PERM]' }],
    onPermission: () => assert.fail('放行模式不应弹审批'),
    onPermissionResolved: (r) => resolved.push(r),
  });
  assert.equal(turn1.status, 'completed');
  assert.match(turn1.text, /\/auto /, 'agy 实际跑在 auto');
  assert.match(turn1.text, /perm=allow/);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].auto, true);
  assert.equal(resolved[0].optionId, 'allow');

  const out = await client.setConfigOption(sid, 'mode', 'default', { cwd: projectDir });
  assert.equal(out.mode, 'default');
  assert.equal(client.isBypass(sid), false);

  let asked = 0;
  const turn2 = await client.runPrompt({
    sessionId: sid,
    cwd: projectDir,
    promptBlocks: [{ type: 'text', text: '再跑一次 [PERM]' }],
    onPermission: (p) => { asked += 1; setTimeout(() => client.answerPermission(p.requestId, { optionId: 'deny' }), 10); },
  });
  assert.equal(asked, 1, '默认模式恢复逐次审批');
  assert.match(turn2.text, /\/default /);
  assert.match(turn2.text, /perm=deny/);

  const back = await client.setConfigOption(sid, 'mode', 'bypass', { cwd: projectDir });
  assert.equal(back.mode, 'bypass');
  assert.equal(client.isBypass(sid), true);
});

test('AcpClient：新会话同时补发 model / thought_level / mode=bypass 时不被中间 config_option_update 冲成 auto', async () => {
  const snap = await client.createSession({
    cwd: projectDir,
    desiredConfig: { model: 'gemini-4-hydrogen', thought_level: 'xhigh', mode: 'bypass' },
  });
  const sid = snap.sessionId;
  const summary = extractConfigSummary(snap.configOptions, snap.modes, snap.models);
  assert.equal(summary.model, 'gemini-4-hydrogen');
  assert.equal(summary.thoughtLevel, 'xhigh');
  assert.equal(summary.mode, 'bypass', '快照对外仍应为 bypass，而非被中间态冲掉后落成 auto');
  assert.equal(client.isBypass(sid), true, 'desiredConfig.mode 仍应保持 bypass');

  const resolved = [];
  const turn = await client.runPrompt({
    sessionId: sid,
    cwd: projectDir,
    promptBlocks: [{ type: 'text', text: '带模型切换建会话后跑命令 [PERM]' }],
    onPermission: () => assert.fail('放行模式不应弹审批'),
    onPermissionResolved: (r) => resolved.push(r),
  });
  assert.equal(turn.status, 'completed');
  assert.match(turn.text, /\/auto /, '底层 agy 实际跑在 auto');
  assert.match(turn.text, /perm=allow/);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].auto, true);
});

test('AcpClient：这个号没有 auto 模式时放行照样生效，agy 把模式推回 default 也不跳档', async () => {
  writeFileSync(noAutoFile, '1');
  try {
    const events = [];
    const off = client.onSessionEvent((e) => events.push(e));
    const snap = await client.createSession({ cwd: projectDir, desiredConfig: { mode: 'bypass' } });
    const sid = snap.sessionId;
    assert.equal(client.isBypass(sid), true);
    assert.equal(extractConfigSummary(snap.configOptions, snap.modes).mode, 'bypass', '没有 auto 的号也显示放行');
    assert.equal(client.agentModes.get(sid), 'accept-edits', 'agy 那头垫到 accept-edits');

    const resolved = [];
    const turn = await client.runPrompt({
      sessionId: sid,
      cwd: projectDir,
      desiredConfig: { mode: 'bypass' },
      promptBlocks: [{ type: 'text', text: '没有 auto 的号跑命令 [PERM]' }],
      onPermission: () => assert.fail('放行模式不应弹审批'),
      onPermissionResolved: (r) => resolved.push(r),
    });
    assert.equal(turn.status, 'completed');
    assert.match(turn.text, /perm=allow/);
    assert.equal(resolved[0].auto, true);

    // 切号 / 上游抖动：agy 自己把模式推回 default
    await client.request('session/set_config_option', { sessionId: sid, configId: 'mode', value: 'default' }, 5000);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(client.isBypass(sid), true, 'agy 推回 default 不算退出放行');
    assert.equal(extractConfigSummary(client.getMountedSnapshot(sid).configOptions).mode, 'bypass');
    const pushed = events.filter((e) => e.sessionId === sid && (e.type === 'config' || e.type === 'mode'));
    assert.ok(pushed.length > 0);
    for (const e of pushed) assert.equal(e.type === 'config' ? e.mode : e.modeId, 'bypass', '推给前端的一直是放行');

    // 模式列表过期（列表里有 auto、设了却被拒）：换下一个垫底模式，不报错
    rmSync(noAutoFile, { force: true });
    const snap2 = await client.createSession({ cwd: projectDir });
    writeFileSync(noAutoFile, '1');
    const out = await client.setConfigOption(snap2.sessionId, 'mode', 'bypass', { cwd: projectDir });
    assert.equal(out.mode, 'bypass');
    assert.equal(client.isBypass(snap2.sessionId), true);
    assert.equal(client.agentModes.get(snap2.sessionId), 'accept-edits');

    // 进计划模式才算离开放行
    await client.request('session/set_config_option', { sessionId: sid, configId: 'mode', value: 'plan' }, 5000);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(client.isBypass(sid), false);
    off();
  } finally {
    rmSync(noAutoFile, { force: true });
  }
});
