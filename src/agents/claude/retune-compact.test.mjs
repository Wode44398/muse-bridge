// 自动压缩点当场换（retune.mjs retuneCompact / drifted / 设置变更推给活着的 CLI）、换窗与取用量撞上（context-usage.mjs）、用量归一对 'env' 来源的认法。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'bridge-retune-compact-'));
process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '150000';   // 当作 bridge 是从会话里的命令拉起来的
await import('../../config/index.mjs');
const { retuneCompact, retuneRun, drifted, trackCompactRun, dropCompactRun } = await import('./retune.mjs');
const { readContextUsage } = await import('./context-usage.mjs');
const { compactPlan, normalizeContextUsage } = await import('../../runtime/ctx-usage.mjs');
const { setClaudeSettings } = await import('../../runtime/claude-settings.mjs');

const OPUS = 'claude-opus-5-5[1m]';
let seq = 0;
function fakeRun({ frac, model = 'claude-opus-5-5', plan = {}, key = 'u' + ++seq } = {}) {
  const sent = [];
  const modelFor = (m) => (m === 'claude-haiku-4-5' ? m : m + '[1m]');
  return {
    sent, runModel: model, runEffort: { effort: 'high', ultra: false },
    compact: compactPlan(frac, modelFor(model)),   // 起进程时注的窗口
    plan: { snap: null, custom: null, modelFor, ctx: { key, dataDir: mkdtempSync(path.join(process.env.BRIDGE_DATA_ROOT, 'u-')) }, sdkSettings: {}, ...plan },
    q: { applyFlagSettings: async (o) => { sent.push(o); } },
  };
}
const win = (n) => ({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(n) } });
const tick = () => new Promise((r) => setImmediate(r));
const set = (run, compactFrac) => setClaudeSettings(run.plan.ctx, { compactFrac });
const deferred = () => { let ok, no; const p = new Promise((a, b) => { ok = a; no = b; }); return { p, ok, no }; };

test('bridge 启动时去掉继承来的压缩窗口变量', () => {
  assert.equal(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
});

test('retuneCompact：窗口没变不发；变了走 env；换了模型按新模型的窗口重算', async () => {
  const run = fakeRun({ frac: 0.15 });
  set(run, 0.15);
  assert.equal(await retuneCompact(run), true);
  assert.equal(run.sent.length, 0);
  set(run, null);
  await retuneCompact(run);
  assert.deepEqual(run.sent, [win(compactPlan(undefined, OPUS).window)]);
  assert.equal(run.compact.auto, true);   // 默认注的整窗：归一时不当成用户设过
  run.sent.length = 0;
  run.runModel = 'claude-haiku-4-5';
  await retuneCompact(run);
  assert.deepEqual(run.sent, [win(compactPlan(undefined, 'claude-haiku-4-5').window)]);
});

test('retuneCompact：flag 层的 env 整个替换，插件带的那份要并上；自定义模型按它自己的窗口算', async () => {
  const run = fakeRun({ frac: 0.15, plan: { sdkSettings: { env: { PLUGIN_X: '1' } } } });
  set(run, 0.5);
  await retuneCompact(run);
  assert.equal(run.sent[0].env.PLUGIN_X, '1');
  assert.equal(run.sent[0].env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, String(compactPlan(0.5, OPUS).window));
  const custom = fakeRun({ frac: 0.15, model: 'custom:p-abcdef12:b', plan: { custom: { model: { contextWindow: 400_000 } } } });
  await retuneCompact(custom);
  assert.deepEqual(custom.sent, [win(400_000)]);
});

test('retuneCompact：失败不抛、不记成已生效，下次照样重发', async () => {
  const run = fakeRun({ frac: 0.15 });
  const ok = run.q.applyFlagSettings;
  run.q.applyFlagSettings = async () => { throw new Error('boom'); };
  assert.equal(await retuneCompact(run), false);
  assert.equal(run.compact.auto, false);   // 不知道是哪个窗口：上报的数不能当成模型的默认
  assert.equal(drifted(run, {}), true);
  run.q.applyFlagSettings = ok;
  assert.equal(await retuneCompact(run), true);
  assert.deepEqual(run.sent, [win(compactPlan(undefined, OPUS).window)]);
  assert.equal(drifted(run, {}), false);
});

test('retuneCompact：同一进程排队发，在途时又改了的以最后一次设置为准', async () => {
  const run = fakeRun({ frac: 0.15 });
  const ok = run.q.applyFlagSettings, d = deferred();
  run.q.applyFlagSettings = (o) => { run.sent.push(o); return d.p; };
  set(run, 0.5);
  const first = retuneCompact(run);
  await tick();
  set(run, 0.3);
  const second = retuneCompact(run);
  await tick();
  assert.equal(run.sent.length, 1);        // 第一个没回，第二个不发
  run.q.applyFlagSettings = ok;
  d.no(new Error('late'));
  assert.equal(await first, false);
  assert.equal(await second, true);
  assert.deepEqual(run.sent[1], win(compactPlan(0.3, OPUS).window));
  assert.deepEqual(run.compact, compactPlan(0.3, OPUS));
});

test('取用量与换窗撞上：在途时换过的那份丢掉重取，默认窗口的记号跟着实际算它的那个窗口', async () => {
  const run = fakeRun({ frac: 0.15 });
  const d = deferred(); let n = 0;
  run.q.getContextUsage = () => (++n === 1 ? d.p : Promise.resolve({ n }));
  const got = readContextUsage(run);       // 发请求时还是 183k 那个窗口
  await tick();
  await retuneCompact(run);                // 设置已是默认：换成整窗
  d.ok({ n: 1 });
  assert.deepEqual(await got, { raw: { n: 2 }, autoWindow: true });
  // 没撞上：一次就回；用户设过的窗口不当默认
  const still = fakeRun({ frac: 0.15 });
  still.q.getContextUsage = async () => ({ n: 'x' });
  assert.deepEqual(await readContextUsage(still), { raw: { n: 'x' }, autoWindow: false });
  // 换窗正在途：等它落定再问
  const busy = fakeRun({ frac: 0.15 }), hold = deferred(); let asked = 0;
  busy.q.applyFlagSettings = () => hold.p;
  busy.q.getContextUsage = async () => { asked++; return {}; };
  retuneCompact(busy);
  const later = readContextUsage(busy);
  await tick();
  assert.equal(asked, 0);
  hold.ok();
  assert.equal((await later).autoWindow, true);
  assert.equal(asked, 1);
});

// 假 CLI：真有「眼下的模型 / 窗口」，按到达顺序处理控制请求；gate(name) 返回的 promise 不放行就不回
function fakeCli(run, gate = () => null) {
  const cli = { model: run.plan.modelFor(run.runModel), win: run.compact.window };
  run.q = {
    setModel: async (m) => { cli.model = m; await gate('model'); },
    applyFlagSettings: async (o) => { if (o.env) cli.win = +o.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; await gate(o.env ? 'win' : 'effort'); },
    getContextUsage: async () => ({ model: cli.model, maxTokens: cli.win, rawMaxTokens: cli.win, totalTokens: 1000, categories: [], autocompactSource: 'env', autoCompactThreshold: cli.win - 33_000, isAutoCompactEnabled: true }),
  };
  return cli;
}
const native = (m) => compactPlan(undefined, m).window;

test('换到窗口更大的模型途中取用量：旧模型的窗口不记成新模型的', async () => {
  for (const when of ['before', 'after']) {   // 用量在 setModel 之前 / 之后发起
    const run = fakeRun({ model: 'claude-haiku-4-5' });
    const effort = deferred(), usage = deferred();
    const cli = fakeCli(run, (n) => (n === 'effort' ? effort.p : null));
    const real = run.q.getContextUsage;
    let first = true;
    run.q.getContextUsage = async () => { if (first) { first = false; if (when === 'before') await usage.p; } return real(); };
    let got = when === 'before' ? readContextUsage(run) : null;
    const done = retuneRun(run, 'claude-opus-5-5', { effort: 'high' }).then(() => retuneCompact(run));
    await tick(); await tick();
    assert.equal(cli.model, OPUS); assert.equal(cli.win, 200_000);   // 模型换了、窗口还没跟上
    if (when === 'before') usage.ok(); else got = readContextUsage(run);
    const mid = await got;
    normalizeContextUsage(mid.raw, OPUS, { autoWindow: mid.autoWindow });
    assert.equal(native(OPUS), 1_000_000, when);
    effort.ok(); await done;
    assert.equal(cli.win, 1_000_000);
    const end = await readContextUsage(run);
    assert.equal(end.autoWindow, true);
  }
});

test('换模型超时后才成功：补记成已换、窗口按新模型重对；没回之前再要旧模型也照样发', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = fakeRun({ model: 'claude-haiku-4-5' });
  const slow = deferred();
  let hold = true;
  const cli = fakeCli(run, (n) => (n === 'model' && hold ? slow.p : null));
  const p = retuneRun(run, 'claude-opus-5-5', { effort: 'high' });
  await tick(); t.mock.timers.tick(10_000);
  assert.equal((await p).ok, false);
  await retuneCompact(run);
  assert.equal(run.runModel, 'claude-haiku-4-5');
  assert.equal(drifted(run, { model: 'claude-haiku-4-5' }), true);   // 进程里可能已经是另一个：要旧的也得发
  assert.equal((await readContextUsage(run)).autoWindow, false);
  slow.ok(); await tick(); await run.compactQ;
  assert.equal(run.runModel, 'claude-opus-5-5');
  assert.equal(cli.win, 1_000_000);
  assert.equal(run.compact.auto, true);
  // 又超时，这回没等到回音就换回去：迟到的那条不算数
  const slow2 = deferred(); hold = true;
  const set0 = run.q.setModel;
  run.q.setModel = async (m) => { cli.model = m; await slow2.p; };
  const p2 = retuneRun(run, 'claude-haiku-4-5', null);
  await tick(); t.mock.timers.tick(10_000); await p2;
  hold = false; run.q.setModel = set0;
  await retuneRun(run, 'claude-opus-5-5', null);
  assert.equal(cli.model, OPUS);
  slow2.ok(); await tick();
  assert.equal(run.runModel, 'claude-opus-5-5');
});

test('换模型被 CLI 拒绝：模型没变，不留「不明」；换了模型而档位没下成，下次重下', async () => {
  const run = fakeRun({ model: 'claude-haiku-4-5' });
  fakeCli(run);
  const set0 = run.q.setModel, flags0 = run.q.applyFlagSettings;
  run.q.setModel = async () => { throw new Error('no such model'); };
  assert.equal((await retuneRun(run, 'claude-opus-5-5', null)).model, false);
  await retuneCompact(run);
  assert.equal(run.runModel, 'claude-haiku-4-5');
  assert.equal(drifted(run, { model: 'claude-haiku-4-5', effortOpts: { effort: 'high' } }), false);
  assert.equal((await readContextUsage(run)).autoWindow, true);
  run.q.setModel = set0;
  run.q.applyFlagSettings = async () => { throw new Error('boom'); };
  await retuneRun(run, 'claude-opus-5-5', { effort: 'high' });
  run.q.applyFlagSettings = flags0;
  await retuneCompact(run);
  assert.equal(drifted(run, { model: 'claude-opus-5-5', effortOpts: { effort: 'high' } }), true);
  await retuneRun(run, 'claude-opus-5-5', { effort: 'high' });
  assert.equal(drifted(run, { model: 'claude-opus-5-5', effortOpts: { effort: 'high' } }), false);
});

test('drifted：模型 / 档位与请求不同、压缩点与设置不同才算；快照对话不看压缩点', () => {
  const want = { model: 'claude-opus-5-5', effortOpts: { effort: 'high' } };
  const run = fakeRun({ frac: 0.15 });
  set(run, 0.15);
  assert.equal(drifted(run, want), false);
  assert.equal(drifted(run, { ...want, model: 'claude-haiku-4-5' }), true);
  assert.equal(drifted(run, { ...want, effortOpts: { effort: 'max' } }), true);
  set(run, null);
  assert.equal(drifted(run, want), true);
  const snap = fakeRun({ frac: 0.15, plan: { snap: { id: 's' } } });
  assert.equal(drifted(snap, want), false);
});

test('起进程前读下的设置到登记时已经改过：登记当场补换；没改过不发', async () => {
  const late = fakeRun({ frac: 0.15 }), same = fakeRun();
  trackCompactRun(late); trackCompactRun(same);
  await tick();
  assert.deepEqual(late.sent, [win(compactPlan(undefined, OPUS).window)]);
  assert.equal(same.sent.length, 0);
  dropCompactRun(late); dropCompactRun(same);
});

test('改压缩点设置：只推给这个身份活着的 CLI；注销后、改别的设置时不推；快照对话不登记', async () => {
  const a = fakeRun(), b = fakeRun(), snap = fakeRun({ key: a.plan.ctx.key, plan: { snap: { id: 's' }, ctx: a.plan.ctx } });
  for (const r of [a, b, snap]) trackCompactRun(r);
  setClaudeSettings(a.plan.ctx, { compactFrac: 0.15 });
  await tick();
  assert.deepEqual(a.sent, [win(compactPlan(0.15, OPUS).window)]);
  assert.equal(b.sent.length + snap.sent.length, 0);
  setClaudeSettings(a.plan.ctx, { compactFrac: null });
  await tick();
  assert.deepEqual(a.sent[1], win(compactPlan(undefined, OPUS).window));
  setClaudeSettings(a.plan.ctx, { promptSuggestions: false });
  await tick();
  assert.equal(a.sent.length, 2);
  dropCompactRun(a);
  setClaudeSettings(a.plan.ctx, { compactFrac: 0.3 });
  await tick();
  assert.equal(a.sent.length, 2);
  dropCompactRun(b); dropCompactRun(snap);
});

test("normalizeContextUsage：来源 'env' 与 'settings' 同样对待——整窗当默认，用户设的当覆盖", () => {
  const raw = (source) => ({
    totalTokens: 50_000, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, percentage: 5, model: OPUS,
    categories: [{ name: 'Messages', tokens: 50_000 }], isAutoCompactEnabled: true, autoCompactThreshold: 967_000, autocompactSource: source,
  });
  for (const autoWindow of [true, false]) {
    const viaSettings = normalizeContextUsage(raw('settings'), OPUS, { autoWindow });
    const viaEnv = normalizeContextUsage(raw('env'), OPUS, { autoWindow });
    const strip = (u) => JSON.parse(JSON.stringify(u, (k, v) => (k === 'source' || k === 'at' || k === 'ts' ? undefined : v)));
    assert.deepEqual(strip(viaEnv), strip(viaSettings));
  }
  const auto = normalizeContextUsage(raw('env'), OPUS, { autoWindow: true });
  assert.match(JSON.stringify(auto), /"source":"default"/);
});
