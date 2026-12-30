// 真进程集成测：临时 CODEX_HOME + 假 Responses 接口 + 真 app-server，走发消息的整条路。
// 滑块改了压缩点，老对话下一条就按新线压缩、改回默认就不压；新对话的预计占用和真发出去的量对得上。
// BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/compact.it.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'codex-compact-it-')));
const home = path.join(tmp, 'home'), work = path.join(tmp, 'work'), data = path.join(tmp, 'data');
for (const d of [home, work, data]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { CODEX_HOME: home, BRIDGE_DATA_ROOT: data, MOCK_API_KEY: 'mock-dummy-key', BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1' });
const { codexInstalled } = await import('./runtime/binary.mjs');
const { mockText, startMockResponses, writeMockConfig } = await import('./testing/mock-responses.mjs');
const { getAppServer } = await import('./runtime/instances.mjs');
const { setPoolSettings, _setRegistryFileForTest } = await import('./pool/accounts.mjs');
const { runCodexChat } = await import('./agents/codex.mjs');
const { prewarmNewThread } = await import('./agents/codex/spare.mjs');
const { modelsFor } = await import('./models/catalog.mjs');
const { codexDraftContext } = await import('./draft-context.mjs');
const { roughTokens } = await import('@bridge/core/runtime/prompt-presets/context.mjs');
const skip = process.env.BRIDGE_CODEX_IT !== '1' ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）' : (!codexInstalled() ? '找不到 codex 程序' : false);

const M = 'gpt-compact', notified = path.join(tmp, 'notified.txt');
const ctx = {
  kind: 'admin', key: 'compact-it', user: null, sandbox: false, shell: false, agents: ['codex'], allowCodex: true, cwd: work,
  configDir: path.join(tmp, 'claude'), dataDir: data, uploads: path.join(tmp, 'up'), codexHist: path.join(tmp, 'hist'),
  codexProjects: path.join(tmp, 'codex-projects.json'), claudeProjects: path.join(tmp, 'claude-projects.json'),
};
const TOKENS = 120_000;   // 每次调用报的输入量
let mock, server;
test.before(async () => {
  if (skip) return;
  _setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));
  mock = await startMockResponses({ script: () => ({ items: [mockText('好')], usage: { input_tokens: TOKENS, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: TOKENS + 10 } }) });
  writeMockConfig(home, { baseUrl: mock.baseUrl, model: M });
  const file = path.join(home, 'model_catalog.json');
  writeFileSync(file, JSON.stringify({ models: [{
    slug: M, display_name: M, description: '', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium', description: '' }],
    shell_type: 'shell_command', visibility: 'list', supported_in_api: true, priority: 1, base_instructions: 'You are Codex. '.repeat(300),
    supports_reasoning_summaries: false, support_verbosity: false, truncation_policy: { mode: 'tokens', limit: 10000 },
    supports_parallel_tool_calls: false, context_window: 200_000, effective_context_window_percent: 95, experimental_supported_tools: [],
  }] }));
  // 用户配的通知程序：每完成一轮 Codex 就叫它一次
  const script = path.join(tmp, 'notify.mjs');
  writeFileSync(script, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(notified)}, process.argv.at(-1) + '\\n');`);
  const cfg = path.join(home, 'config.toml');
  writeFileSync(cfg, `notify = [${JSON.stringify(process.execPath)}, ${JSON.stringify(script)}]\nmodel_catalog_json = '${file}'\n` + readFileSync(cfg, 'utf8'));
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

async function say(message, sid = null) {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, writeHead() {}, end() { res.writableEnded = true; }, write(chunk) { for (const l of String(chunk).split('\n')) if (l.startsWith('data: ')) res.events.push(JSON.parse(l.slice(6))); } });
  const n = mock.posts().length;
  await runCodexChat({}, res, { message, sessionId: sid, codexModel: M, codexEffort: 'medium', codexProject: { id: 'p1', name: '项目', path: work }, attachments: [], attachmentMeta: [], ctx });
  const posts = mock.posts().slice(n).map((r) => r.body), mine = posts.findIndex((b) => JSON.stringify(b.input.at(-1)).includes(message) || JSON.stringify(b.input).includes(message));
  return { sid: sid || res.events.find((e) => e.type === 'session')?.sessionId, calls: posts.length, body: posts[mine], errors: res.events.filter((e) => e.type === 'error') };
}

test('预计占用：没聊过按全文与工具清单估，和真发出去的差不出两成；聊过一次用实测', { skip, timeout: 90_000 }, async () => {
  // 卡没打开时只要个大概：不开临时线程
  const asked = [], request = server.request;
  server.request = function (method, ...rest) { asked.push(method); return request.call(this, method, ...rest); };
  const peek = await codexDraftContext(ctx, { cwd: work, model: M, peek: true });
  server.request = request;
  assert.ok(!asked.includes('thread/start') && !asked.includes('turn/start'), asked.join());
  assert.ok(peek.context.used > 5000 && !peek.pending);
  let guess;
  for (let i = 0; i < 20; i++) { guess = await codexDraftContext(ctx, { cwd: work, model: M }); if (!guess.pending) break; await new Promise((r) => setTimeout(r, 500)); }
  assert.deepEqual([guess.pending, guess.context.measured, guess.context.total, guess.context.compactAt, guess.canTune], [false, false, 190_000, 180_000, true]);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(existsSync(notified), false, '截全文的临时线程不该叫用户的通知程序');
  const { body } = await say('甲');
  const real = roughTokens(body.instructions) + roughTokens(JSON.stringify(body.tools)) + body.input.flatMap((m) => m.content || []).reduce((n, c) => n + roughTokens(c.text), 0);
  assert.ok(Math.abs(guess.context.used - real) < real * 0.2, `估 ${guess.context.used}，实际约 ${real}`);
  const next = await codexDraftContext(ctx, { cwd: work, model: M });
  assert.deepEqual([next.context.measured, next.context.used], [true, TOKENS - roughTokens('甲')]);
});

test('压缩点：老对话下一条按新线压，改回默认不压；备着的空线程按旧线建的不接', { skip, timeout: 120_000 }, async () => {
  const { sid } = await say('一');
  assert.equal((await say('二', sid)).calls, 1, '12 万没到默认的 18 万');
  const spare = await prewarmNewThread(ctx, { cwd: work, model: M });
  setPoolSettings({ behavior: { compactFrac: 0.25 } });   // 19 万的四分之一不到下限，按 10 万
  const cut = await say('三', sid);
  assert.deepEqual([cut.calls, cut.errors.length], [2, 0], '先压缩再回答');
  const fresh = await say('四');
  assert.ok(fresh.sid && fresh.sid !== spare.threadId);
  assert.equal((await say('五', fresh.sid)).calls, 2);
  setPoolSettings({ behavior: { compactFrac: null } });
  assert.equal((await say('六', fresh.sid)).calls, 1);
});
