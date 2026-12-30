// 系统提示词预设的真进程集成测：临时 CODEX_HOME + 假 Responses 接口 + 真 app-server，走发消息的整条路。
// 看的是模型实际收到的请求：默认预设一个字不多、换正文下一条就生效、改回默认换得回来、预览和真正发出去的一致。
// BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/prompt/prompt.it.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'codex-prompt-it-')));
const home = path.join(tmp, 'home'), work = path.join(tmp, 'work'), data = path.join(tmp, 'data');
for (const d of [home, work, data]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { CODEX_HOME: home, BRIDGE_DATA_ROOT: data, MOCK_API_KEY: 'mock-dummy-key', BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1' });

const { codexInstalled } = await import('../runtime/binary.mjs');
const { startMockResponses, writeMockConfig } = await import('../testing/mock-responses.mjs');
const { getAppServer } = await import('../runtime/instances.mjs');
const { _setRegistryFileForTest } = await import('../pool/accounts.mjs');
const { runCodexChat } = await import('../agents/codex.mjs');
const { prewarmNewThread } = await import('../agents/codex/spare.mjs');
const { readThreadMeta, updateThreadMeta } = await import('../codex-history.mjs');
const { fork } = await import('../threads/ops.mjs');
const { modelsFor } = await import('../models/catalog.mjs');
const { createPreset, getPreset } = await import('./store.mjs');
const { previewPrompt } = await import('./preview.mjs');
const { partsOf } = await import('./capture.mjs');
const { renderBlocks } = await import('./sections.mjs');
const { threadSetup } = await import('../agents/codex/thread-setup.mjs');

const skip = process.env.BRIDGE_CODEX_IT !== '1'
  ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）'
  : (!codexInstalled() ? '找不到 codex 程序' : false);

const A = 'gpt-prompt-a', B = 'gpt-prompt-b';
const OFFICIAL = { [A]: 'You are Codex A. Be brief.\n\n# Style\nPlain words.', [B]: 'You are Codex B. Be thorough.\n\n# Style\nPlain words.' };
const ctx = {
  kind: 'admin', key: 'prompt-it', user: null, sandbox: false, shell: false, agents: ['codex'], allowCodex: true, cwd: work,
  configDir: path.join(tmp, 'claude'), dataDir: data, uploads: path.join(tmp, 'up'), codexHist: path.join(tmp, 'hist'),
  codexProjects: path.join(tmp, 'codex-projects.json'), claudeProjects: path.join(tmp, 'claude-projects.json'),
};
let mock, server;

test.before(async () => {
  if (skip) return;
  _setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));
  mock = await startMockResponses();
  writeMockConfig(home, { baseUrl: mock.baseUrl, model: A });
  const level = [{ effort: 'medium', description: '' }];
  const file = path.join(home, 'model_catalog.json');
  writeFileSync(file, JSON.stringify({ models: [A, B].map((slug, i) => ({
    slug, display_name: slug, description: '', default_reasoning_level: 'medium', supported_reasoning_levels: level,
    shell_type: 'shell_command', visibility: 'list', supported_in_api: true, priority: i + 1, base_instructions: OFFICIAL[slug],
    supports_reasoning_summaries: false, support_verbosity: false, truncation_policy: { mode: 'tokens', limit: 10000 },
    supports_parallel_tool_calls: false, context_window: 100000, experimental_supported_tools: [],
  })) }));
  const cfg = path.join(home, 'config.toml');
  const { readFileSync } = await import('node:fs');
  writeFileSync(cfg, `model_catalog_json = '${file}'\n` + readFileSync(cfg, 'utf8'));
  writeFileSync(path.join(work, 'AGENTS.md'), '项目规矩甲');
  server = getAppServer('local');
  await modelsFor('local');
});
test.after(async () => {
  try { server?.killSync(); } catch {}
  try { await mock?.close(); } catch {}
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

function fakeRes() {
  const res = new EventEmitter();
  res.events = []; res.writableEnded = false; res.writeHead = () => {};
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = () => { res.writableEnded = true; };
  return res;
}
/** 发一条消息 → { sid, body: 模型收到的请求, events } */
async function say(message, { sid = null, model = A, preset } = {}) {
  const res = fakeRes(), n = mock.posts().length;
  await runCodexChat({}, res, {
    message, sessionId: sid, codexModel: model, codexEffort: 'medium', codexPromptPreset: preset,
    codexProject: { id: 'p1', name: '项目', path: work }, attachments: [], attachmentMeta: [], ctx,
  });
  const posts = mock.posts().slice(n).map((r) => r.body).filter((b) => JSON.stringify(b.input).includes(message));
  assert.ok(posts.length, '模型应收到这条消息：' + JSON.stringify(res.events.filter((e) => e.type === 'error')));
  return { sid: sid || res.events.find((e) => e.type === 'session')?.sessionId, body: posts[0], events: res.events };
}
const texts = (body) => [body.instructions, ...body.input.filter((m) => m.type === 'message' && m.role !== 'assistant').flatMap((m) => m.content.map((c) => c.text))].filter(Boolean);
const has = (body, text) => texts(body).filter((t) => t.includes(text)).length;

test('默认预设：正文由 Codex 自己给，说明与不经过预设时逐字相同，会话上不记', { skip, timeout: 90_000 }, async () => {
  const { sid, body } = await say('默认的一句');
  assert.equal(texts(body).filter((t) => t === OFFICIAL[A]).length, 1);
  const plain = await threadSetup({ ...ctx, kind: 'other' }, { cwd: work, server, model: A });
  const mine = await threadSetup(ctx, { cwd: work, server, model: A });
  assert.equal(mine.params.baseInstructions, undefined);
  assert.equal(mine.params.developerInstructions, renderBlocks(mine.blocks));
  assert.ok(texts(body).includes(mine.params.developerInstructions) || !mine.params.developerInstructions);
  plain.onFailed?.(); mine.onFailed?.();
  const meta = readThreadMeta(sid, ctx.codexHist);
  assert.ok(!meta.promptPreset && !meta.promptBody);
});

test('预览与真正发出去的一致，关掉的段两边都没有', { skip, timeout: 90_000 }, async () => {
  const p = createPreset(ctx, { name: '自拟', body: 'rewrite', text: '你是校对员。', append: '末尾补一句。', off: ['cxPermissions', 'cxSkills'] });
  for (const id of ['default', p.id]) {
    const preset = getPreset(ctx, id);
    const v = await previewPrompt(ctx, { preset, cwd: work, model: A });
    assert.equal(v.partsMissing, false);
    assert.equal(v.missing, false);
    const { body } = await say('对照 ' + id, { preset: id });
    const sent = partsOf(body).map((x) => x.text).join('\n').replace(/\s+/g, '');
    let at = 0;
    for (const s of v.segs) {
      const i = sent.indexOf(s.text.replace(/\s+/g, ''), at);
      assert.ok(i >= 0, `${id} 的 ${s.id || s.kind} 应按预览的先后出现`);
      at = i + 1;
    }
    assert.equal(sent.length, v.segs.map((s) => s.text).join('').replace(/\s+/g, '').length, id + '：预览之外不该再有别的内容');
    const ids = v.segs.map((s) => s.id);
    assert.equal(ids.includes('cxPermissions'), id === 'default');
    assert.ok(ids.includes('cxEnvironment') && ids.includes('cxProject'));
  }
});

test('老对话换正文：下一条就用新的；改回默认、换型号也跟着换', { skip, timeout: 120_000 }, async () => {
  const one = createPreset(ctx, { name: '甲', body: 'rewrite', text: '正文甲。' }), two = createPreset(ctx, { name: '乙', body: 'rewrite', text: '正文乙。' });
  const { sid, body } = await say('第一句', { preset: one.id });
  assert.equal(has(body, '正文甲。'), 1);
  assert.equal(has(body, OFFICIAL[A]), 0);
  assert.equal(readThreadMeta(sid, ctx.codexHist).promptBody, 'custom');
  const use = (id) => updateThreadMeta(sid, ctx.codexHist, { promptPreset: id });
  const last = (b) => texts(b).filter((t) => ['正文甲。', '正文乙。', OFFICIAL[A], OFFICIAL[B]].includes(t)).at(-1);
  use(two.id);
  const second = await say('第二句', { sid });
  assert.equal(last(second.body), '正文乙。');
  assert.ok(!second.events.some((e) => e.type === 'error' || e.type === 'notice'), JSON.stringify(second.events.filter((e) => e.type === 'notice')));
  assert.ok(texts(second.body).some((t) => t.includes('第一句')), '前文还在');
  use(null);
  assert.equal(last((await say('第三句', { sid })).body), OFFICIAL[A]);
  assert.equal(last((await say('第四句', { sid, model: B })).body), OFFICIAL[B]);
});

test('分出来的会话沿用原来那套；备用线程按选的预设备', { skip, timeout: 90_000 }, async () => {
  const p = createPreset(ctx, { name: '丙', body: 'rewrite', text: '正文丙。' });
  const spare = await prewarmNewThread(ctx, { cwd: work, model: A, promptPreset: p.id });
  const plain = await say('不带预设的');
  assert.notEqual(plain.sid, spare.threadId);
  assert.equal(has(plain.body, '正文丙。'), 0);
  const { sid, body } = await say('带预设的', { preset: p.id });
  assert.equal(sid, spare.threadId, '应接手备好的线程');
  assert.equal(has(body, '正文丙。'), 1);
  const f = await fork(ctx, { session: sid });
  const id = f.sessionId || f.id || f.session;
  assert.equal(readThreadMeta(id, ctx.codexHist).promptPreset, p.id);
  assert.equal(has((await say('分叉后的一句', { sid: id })).body, '正文丙。'), 1);
});

test('预览开的临时线程不留会话文件，也不发给真的模型接口', { skip, timeout: 60_000 }, async () => {
  const files = () => readdirSync(path.join(home, 'sessions'), { recursive: true }).filter((f) => String(f).endsWith('.jsonl')).length;
  const n = files(), posts = mock.posts().length;
  const v = await previewPrompt(ctx, { preset: getPreset(ctx, 'default'), model: B, retry: true });
  assert.equal(v.partsMissing, false);
  assert.equal(v.cwd, null);
  const by = Object.fromEntries(v.sections.map((s) => [s.id, s]));
  assert.ok(by.cxEnvironment.varies && by.project.varies && !by.cxPermissions.varies);
  assert.ok(!v.segs.some((s) => s.id === 'project' || s.id === 'cxProject'));
  assert.ok(!JSON.stringify(v).includes('codex-preview-'), '借用的临时目录不给人看');
  assert.equal(files(), n);
  assert.equal(mock.posts().length, posts);
  assert.equal(readdirSync(os.tmpdir()).filter((f) => f.startsWith('codex-preview-')).length, 0);
});
