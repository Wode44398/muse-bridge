// 新对话的预计占用：没聊过的估得出、随预设变；聊过一次用实测；不进项目的对话算在一处；成员没有滑块。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-draft-'));
for (const d of ['data', 'users', 'vault', 'proj', 'home', 'data/agy']) mkdirSync(path.join(tmp, d), { recursive: true });
Object.assign(process.env, { BRIDGE_DATA_ROOT: path.join(tmp, 'data'), BRIDGE_USERS_ROOT: path.join(tmp, 'users'), VAULT_PATH: path.join(tmp, 'vault'), USERPROFILE: path.join(tmp, 'home'), HOME: path.join(tmp, 'home'), AGY_NO_UPSTREAM: '1', AGY_NO_WARMUP: '1' });
const { agyDraftContext, noteDraftContext } = await import('./draft-context.mjs');
const { mintStandaloneDir } = await import('./standalone.mjs');
const { saveAgySettings } = await import('./settings.mjs');
test.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const proj = path.join(tmp, 'proj');
const ctx = { kind: 'admin', key: 'agy-draft', user: null, sandbox: false, cwd: path.join(tmp, 'vault'), dataDir: path.join(tmp, 'data'), agyDir: path.join(tmp, 'data', 'agy'), agyProjects: path.join(tmp, 'data', 'agy-projects.json'), allowAgy: true, agents: ['agy'] };

test('没聊过：按全文与工具估，窗口是这个型号的压缩线；空白预设小得多；项目规矩算在里面', async () => {
  const a = await agyDraftContext(ctx, { cwd: proj }, { model: 'gemini-4-neon', thoughtLevel: 'high' });
  assert.deepEqual([a.context.size, a.context.measured, a.compactFrac, a.canTune], [512_000, false, null, true], '没走代理：线没放开');
  delete process.env.AGY_NO_UPSTREAM;
  try { assert.equal((await agyDraftContext(ctx, { cwd: proj }, { model: 'gemini-4-neon' })).context.size, 786_432); } finally { process.env.AGY_NO_UPSTREAM = '1'; }
  assert.ok(a.context.used > 10_000 && a.context.used < 80_000, String(a.context.used));
  const blank = await agyDraftContext(ctx, { cwd: proj, promptPreset: 'blank' }, { model: 'gemini-4-neon' });
  assert.ok(blank.context.used < a.context.used);
  writeFileSync(path.join(proj, 'AGENTS.md'), '项目规矩。'.repeat(1000));
  const more = await agyDraftContext(ctx, { cwd: proj }, { model: 'gemini-4-neon' });
  assert.ok(more.context.used > a.context.used + 3000);
});

test('聊过一次用实测，减去用户那句话；换预设、换型号各算各的；太长的开头不记', async () => {
  const at = (o = {}) => agyDraftContext(ctx, { cwd: proj, ...o.parsed }, { model: o.model || 'gemini-4-neon', thoughtLevel: 'high' }).then((r) => r.context);
  noteDraftContext(ctx, { cwd: proj, model: 'gemini-4-neon', message: 'x'.repeat(200_000), used: 90_000 });
  assert.equal((await at()).measured, false);
  noteDraftContext(ctx, { cwd: proj, model: 'gemini-4-neon', message: '你好', used: 40_002 });
  assert.deepEqual([(await at()).measured, (await at()).used], [true, 40_000]);
  assert.equal((await at({ model: 'claude-opus-5-5' })).measured, false);
  assert.equal((await at({ parsed: { promptPreset: 'blank' } })).measured, false);
});

test('不进项目的对话每条一只新目录：上一条的实测下一条用得上', async () => {
  noteDraftContext(ctx, { cwd: mintStandaloneDir(ctx), model: 'gemini-4-neon', message: '', used: 33_000 });
  const r = await agyDraftContext(ctx, { agyStandalone: true }, { model: 'gemini-4-neon' });
  assert.deepEqual([r.context.measured, r.context.used], [true, 33_000]);
});

test('压缩点随设置给出；目标不存在照实报', async () => {
  saveAgySettings(ctx.agyDir, { compactFrac: 0.5 });
  assert.equal((await agyDraftContext(ctx, { cwd: proj }, {})).compactFrac, 0.5);
  await assert.rejects(agyDraftContext(ctx, { agyProjectId: 'nope' }, {}), (e) => e.status >= 400 && e.status < 500);
});
