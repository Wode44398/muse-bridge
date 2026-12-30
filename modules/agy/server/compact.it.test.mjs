// 真的 agy 程序 + 假的 Google 接口（BRIDGE_AGY_IT=1 才跑，不花额度、不联网）：默认放开到接近原生窗口；滑块改了压缩线，新会话按新线压缩，
// 老会话重挂之后也按新线；拖回默认就不压。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-compact-it-')));
const at = (...p) => path.join(root, ...p);
const gemini = at('.gemini'), home = at('home'), project = at('proj');
Object.assign(process.env, { BRIDGE_DATA_ROOT: at('data'), BRIDGE_USERS_ROOT: at('users'), VAULT_PATH: at('vault'), AGY_NO_UPSTREAM: '1', AGY_NO_WARMUP: '1', AGY_APP_DATA_DIR: path.join(gemini, 'antigravity-cli') });
for (const d of ['data', 'users', 'vault', 'proj/.git', 'home/AppData/Roaming', 'home/AppData/Local', 'home/tmp', '.gemini/antigravity-cli', '.gemini/config']) mkdirSync(at(d), { recursive: true });
const { agyInstalled } = await import('./acp/binary.mjs');
const skip = process.env.BRIDGE_AGY_IT === '1' && agyInstalled() ? false : '要 BRIDGE_AGY_IT=1 和本机的 Antigravity 程序';
const { AcpClient, setAcpClientForTest } = await import('./acp/index.mjs');
const { applyCompactLimits, _setCompactFracForTest } = await import('./compact.mjs');
writeFileSync(path.join(gemini, 'antigravity-cli', 'antigravity-oauth-token'), JSON.stringify({ token: { access_token: 'ya29.x', token_type: 'Bearer', refresh_token: 'refresh-x', expiry: new Date(Date.now() + 3600e3).toISOString() }, auth_method: 'consumer' }));

const checkpointer = JSON.stringify({ max_token_limit: '512000', token_threshold: '50000', max_output_tokens: '16384', enabled: true });
const REPLIES = {
  loadCodeAssist: { currentTier: { id: 'free-tier', name: 'Antigravity' }, cloudaicompanionProject: 'proj-fake', allowedTiers: [{ id: 'free-tier', isDefault: true }] },
  fetchUserInfo: { email: 'x@example.test', userSettings: {} }, listExperiments: { experimentIds: [], flags: [] },
  fetchAvailableModels: { models: { 'gemini-3.8-flash-high': { displayName: 'Gemini 3.8 Flash (High)', model: 'MODEL_PLACEHOLDER_M1001', supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536, modelProvider: 'MODEL_PROVIDER_GOOGLE', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', tokenizerType: 'LLAMA_WITH_SPECIAL', modelExperiments: { experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: { stringValue: checkpointer } } } } }, defaultAgentModelId: 'gemini-3.8-flash-high', agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-3.8-flash-high'] }] }] },
};
const got = [];
let tokens = 120_000;   // 每次调用报的占用
const google = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const what = /v1internal:(\w+)/.exec(req.url)?.[1];
  if (what !== 'streamGenerateContent') { res.writeHead(200, { 'content-type': 'application/json' }); const s = JSON.stringify(REPLIES[what] || {}); return res.end(what === 'fetchAvailableModels' ? applyCompactLimits(s) : s); }
  const { request } = JSON.parse(body);
  if (request?.tools?.length) got.push(JSON.stringify(request.contents.at(-1)));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify({ response: { candidates: [{ content: { role: 'model', parts: [{ text: '好' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: tokens, candidatesTokenCount: 2, totalTokenCount: tokens + 2 }, modelVersion: 'gemini-3.8-flash' }, traceId: 't' }) + '\r\n\r\n');
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
google.unref();
// 家目录换成空的、代理指到不通的地方：读不到本机的真登录，也一个字节都出不去
const keep = Object.fromEntries(['windir', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'SystemDrive', 'PATH', 'Path', 'SystemRoot'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const wall = { USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'), SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22', NO_PROXY: '127.0.0.1,localhost', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' };
let client;
after(async () => {
  client?.shutdown();
  google.closeAllConnections?.();
  await new Promise((r) => google.close(r));
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
});
/** 发一句 → { sid, compacted: 这一轮有没有先压缩 } */
async function say(sid, text) {
  const n = got.length;
  const r = await client.runPrompt({ sessionId: sid, cwd: project, promptBlocks: [{ type: 'text', text }] });
  assert.equal(r.isError, false, r.errorMsg);
  return { sid: r.sessionId, compacted: got.slice(n).some((s) => s.includes('<summary>')) };
}

test('真程序：压缩点改了，新会话立刻、老会话下一轮按新线压缩；回到默认就不压', { skip, timeout: 120_000 }, async () => {
  client = new AcpClient({ daemonCwd: project, logFile: at('acp.log'), poolLogin: false, env: { ...keep, ...wall }, extraArgs: ['--gemini-dir', gemini, '--cloud_code_endpoint', `http://127.0.0.1:${google.address().port}`] });
  setAcpClientForTest(client);
  _setCompactFracForTest(null);
  const old = await say(null, '甲');
  assert.equal((await say(old.sid, '乙')).compacted, false);
  _setCompactFracForTest(0.1);   // 91.75 万的一成不到下限，按 10 万
  client.noteCatalogChanged();
  assert.equal((await say(old.sid, '丙')).compacted, true, '老会话重挂后按 10 万压');
  const fresh = await say(null, '丁');
  assert.equal((await say(fresh.sid, '戊')).compacted, true);
  _setCompactFracForTest(null);
  client.noteCatalogChanged();
  assert.equal((await say(fresh.sid, '己')).compacted, false);
  tokens = 900_000;
  const long = await say(null, '庚');
  assert.equal((await say(long.sid, '辛')).compacted, false, '过了官方的 51.2 万也不压');
  tokens = 920_000;
  await say(long.sid, '壬');
  assert.equal((await say(long.sid, '癸')).compacted, true, '到放开后的 91.75 万才压');
});
