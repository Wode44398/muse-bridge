// 不发消息改会话设置（session-config.mjs）+ 同进程换模型 / 档位（agents/claude/retune.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'scfg-root-'));
const { planSessionConfig, configureClaudeSession, bindModelControl, _resetSessionConfig } = await import('./session-config.mjs');
const { recordChatPrefs, chatPrefsFor, setChatPrefsPermissionMode, lastChatPrefs } = await import('./chat-prefs.mjs');
const { retuneRun, canRetune } = await import('../agents/claude/retune.mjs');

const SID = 'cccccccc-0000-4000-8000-000000000001';
let n = 0;
const mkCtx = () => ({ kind: 'admin', key: 'scfg' + (++n), dataDir: mkdtempSync(path.join(tmpdir(), 'scfg-')) });

test('planSessionConfig：只带要改的键；认不出的模型 / 档位报错；旧写法 ultracode 拆开；速度档只收三个值', () => {
  const ctx = mkCtx();
  assert.deepEqual(planSessionConfig(ctx, SID, { effort: 'high' }).patch, { effort: 'high' });
  assert.deepEqual(planSessionConfig(ctx, SID, { model: 'claude-fable-5-2' }).patch, { model: 'claude-fable-5-2' });
  assert.deepEqual(planSessionConfig(ctx, SID, { model: null, effort: '' }).patch, { model: null, effort: null });
  assert.deepEqual(planSessionConfig(ctx, SID, { effort: 'ultracode' }).patch, { effort: 'xhigh', ultracode: true });
  assert.deepEqual(planSessionConfig(ctx, SID, { ultracode: false }).patch, { ultracode: false });
  assert.deepEqual(planSessionConfig(ctx, SID, { speed: 'fast' }).patch, { speed: 'fast' });
  assert.match(planSessionConfig(ctx, SID, { model: 'gpt-9' }).error, /不认得模型/);
  assert.match(planSessionConfig(ctx, SID, { effort: 'turbo' }).error, /推理强度/);
  assert.match(planSessionConfig(ctx, SID, { speed: 'warp' }).error, /speed/);
  assert.match(planSessionConfig(ctx, SID, {}).error, /没有要改的/);
});

test('configureClaudeSession：没在跑 → 记进选择器（at 刷新、last 不动、权限模式等会话级覆盖保住），下一轮生效', async () => {
  const ctx = mkCtx();
  recordChatPrefs(ctx, SID, { model: 'claude-opus-5-5', effort: 'high' });
  setChatPrefsPermissionMode(ctx, SID, 'acceptEdits');
  const before = chatPrefsFor(ctx, SID).at;
  const lastBefore = JSON.stringify(lastChatPrefs(ctx));
  await new Promise((r) => setTimeout(r, 5));
  const r = await configureClaudeSession(ctx, SID, { model: 'claude-fable-5-2', effort: 'xhigh' });
  assert.equal(r.ok, true);
  assert.equal(r.applied, 'next');
  const p = chatPrefsFor(ctx, SID);
  assert.equal(p.model, 'claude-fable-5-2');
  assert.equal(p.effort, 'xhigh');
  assert.equal(p.permissionMode, 'acceptEdits');
  assert.ok(p.at > before);
  assert.equal(JSON.stringify(lastChatPrefs(ctx)), lastBefore);
  // Ultracode / 速度档
  await configureClaudeSession(ctx, SID, { ultracode: true, speed: 'fast' });
  assert.equal(chatPrefsFor(ctx, SID).ultracode, true);
  assert.equal(chatPrefsFor(ctx, SID).fast, true);
  await configureClaudeSession(ctx, SID, { ultracode: false, speed: 'standard' });
  assert.equal(chatPrefsFor(ctx, SID).ultracode, undefined);
  assert.equal(chatPrefsFor(ctx, SID).fast, false);
  // 快照身份不给
  assert.equal((await configureClaudeSession({ ...ctx, snap: { token: 't' } }, SID, { effort: 'low' })).ok, false);
});

test('configureClaudeSession：在跑 → 经登记的换模型口当场换；自定义模型换不了的照实说下一轮', async () => {
  const ctx = mkCtx();
  _resetSessionConfig();
  const calls = [];
  let busy = true;
  const off = bindModelControl(ctx.key, SID, {
    busy: () => busy,
    canRetune: (m) => !String(m).startsWith('custom:'),
    retune: async (m, eo) => { calls.push([m, eo]); return { ok: true }; },
    prefs: () => {},
  });
  let r = await configureClaudeSession(ctx, SID, { model: 'claude-fable-5-2', effort: 'max' });
  assert.equal(r.applied, 'live');
  assert.deepEqual(calls.at(-1), ['claude-fable-5-2', { effort: 'max' }]);
  r = await configureClaudeSession(ctx, SID, { ultracode: true });
  assert.deepEqual(calls.at(-1), ['', { effort: 'max', settings: { ultracode: true, enableWorkflows: true } }]);
  // 速度档是启动参数：照记，结果里说下一轮
  r = await configureClaudeSession(ctx, SID, { speed: 'fast' });
  assert.match(r.notes.join(''), /速度档/);
  // 换到自定义模型：当场换不了
  const nBefore = calls.length;
  r = await configureClaudeSession(ctx, SID, { model: 'custom:p-abcdef12:m1' });
  assert.equal(r.applied, 'next');
  assert.equal(calls.length, nBefore);
  assert.match(r.notes.join(''), /自定义 API 模型/);
  // 没在跑（停放 / 挂起）：只记
  busy = false;
  r = await configureClaudeSession(ctx, SID, { effort: 'low' });
  assert.equal(r.applied, 'next');
  off();
});

test('retuneRun：换模型走 setModel、档位走 applyFlagSettings；没变不发；自定义模型不碰档位', async () => {
  const sent = [];
  const run = {
    runModel: 'claude-opus-5-5', runEffort: { effort: 'high', ultra: false },
    plan: { modelFor: (m) => m + '[1m]' },
    q: { setModel: async (m) => sent.push(['model', m]), applyFlagSettings: async (o) => sent.push(['flags', o]) },
  };
  let r = await retuneRun(run, '', { effort: 'high' });
  assert.equal(sent.length, 0);   // 没变
  r = await retuneRun(run, 'claude-fable-5-2', { effort: 'high' });
  assert.deepEqual(sent, [['model', 'claude-fable-5-2[1m]'], ['flags', { effortLevel: 'high', ultracode: false }]]);   // 换了模型档位要重下
  assert.equal(r.model, true);
  assert.equal(run.runModel, 'claude-fable-5-2');
  sent.length = 0;
  await retuneRun(run, '', { effort: 'max', settings: { ultracode: true } });
  assert.deepEqual(sent, [['flags', { effortLevel: 'max', ultracode: true, enableWorkflows: true }]]);
  assert.equal(canRetune(run, 'custom:p-abcdef12:b'), false);
  assert.equal(canRetune(run, 'claude-opus-5-5'), true);
  sent.length = 0;
  run.runModel = 'custom:p-abcdef12:b';
  await retuneRun(run, '', { effort: 'low' });
  assert.equal(sent.length, 0);
  // 控制请求失败：ok=false，不抛
  run.runModel = 'claude-opus-5-5';
  run.q.setModel = async () => { throw new Error('boom'); };
  r = await retuneRun(run, 'claude-fable-5-2', null);
  assert.equal(r.ok, false);
  assert.equal(run.runModel, 'claude-opus-5-5');
});
