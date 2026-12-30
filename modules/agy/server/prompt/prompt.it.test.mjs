// 真的 agy 程序 + 假的 Google 接口（BRIDGE_AGY_IT=1 才跑，不花额度、不联网）：默认预设发出去的请求与不带预设时相同；
// 截取官方正文；微调、自写、空白三种正文真的替换掉官方正文；换进程续聊后正文不变、追加段换新。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-preset-it-')));
const at = (...p) => path.join(root, ...p);
const gemini = at('.gemini'), home = at('home'), project = at('proj'), agents = path.join(gemini, 'config', 'agents');
Object.assign(process.env, { BRIDGE_DATA_ROOT: at('data'), BRIDGE_USERS_ROOT: at('users'), VAULT_PATH: at('vault'), AGY_NO_UPSTREAM: '1', AGY_NO_WARMUP: '1', AGY_APP_DATA_DIR: path.join(gemini, 'antigravity-cli') });
for (const d of ['data', 'users', 'vault', 'proj/.git', 'home/AppData/Roaming', 'home/AppData/Local', 'home/tmp', '.gemini/antigravity-cli', '.gemini/config']) mkdirSync(at(d), { recursive: true });
writeFileSync(path.join(project, 'AGENTS.md'), '项目规矩甲');

const { agyInstalled } = await import('../acp/binary.mjs');
const skip = process.env.BRIDGE_AGY_IT === '1' && agyInstalled() ? false : '要 BRIDGE_AGY_IT=1 和本机的 Antigravity 程序';
const { AcpClient, setAcpClientForTest } = await import('../acp/index.mjs');
const { createAgentSlot } = await import('./agent-file.mjs');
const { captureOfficial, officialFor } = await import('./official.mjs');
const { resolveAgyPrompt } = await import('./turn.mjs');
const { agyPromptParts, joinPromptParts } = await import('../settings.mjs');
const store = await import('./store.mjs');

const login = (dir) => writeFileSync(path.join(dir, 'antigravity-oauth-token'), JSON.stringify({ token: { access_token: 'ya29.x', token_type: 'Bearer', refresh_token: 'refresh-x', expiry: new Date(Date.now() + 3600e3).toISOString() }, auth_method: 'consumer' }));
login(path.join(gemini, 'antigravity-cli'));

const model = (id, displayName, n) => [id, { displayName, model: 'MODEL_PLACEHOLDER_M' + n, supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536, modelProvider: 'MODEL_PROVIDER_GOOGLE', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', tokenizerType: 'LLAMA_WITH_SPECIAL' }];
const REPLIES = {
  loadCodeAssist: { currentTier: { id: 'free-tier', name: 'Antigravity' }, cloudaicompanionProject: 'proj-fake', allowedTiers: [{ id: 'free-tier', isDefault: true }] },
  fetchUserInfo: { email: 'x@example.test', userSettings: {} },
  fetchAvailableModels: { models: Object.fromEntries([model('gemini-3.8-flash-high', 'Gemini 3.8 Flash (High)', 1001)]), defaultAgentModelId: 'gemini-3.8-flash-high', agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-3.8-flash-high'] }] }] },
  // 回空的话自定义代理那类功能全关
  listExperiments: { experimentIds: [], flags: ['agent', 'hooks', 'mcp', 'plugin', 'rule', 'skill', 'workflow'].map((k) => ({ name: 'enable-customization-kind-' + k, boolValue: true })) },
};
const got = [];
const google = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const what = /v1internal:(\w+)/.exec(req.url)?.[1];
  if (what !== 'streamGenerateContent') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(REPLIES[what] || {})); }
  const { request } = JSON.parse(body);
  if (request?.tools?.length) got.push(request);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify({ response: { candidates: [{ content: { role: 'model', parts: [{ text: '好' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 2, totalTokenCount: 102 }, modelVersion: 'gemini-3.8-flash' }, traceId: 't' }) + '\r\n\r\n');
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
google.unref();
const upstream = `http://127.0.0.1:${google.address().port}`;

// 家目录换成空的、代理指到不通的地方：读不到本机的真登录，也一个字节都出不去
const keep = Object.fromEntries(['windir', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'SystemDrive', 'PATH', 'Path', 'SystemRoot'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const wall = { USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'), SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22', NO_PROXY: '127.0.0.1,localhost', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' };

const clients = [];
function program(withSlot = true) {
  const c = new AcpClient({ daemonCwd: project, logFile: path.join(root, 'acp.log'), poolLogin: false, env: { ...keep, ...wall }, extraArgs: ['--gemini-dir', gemini, '--cloud_code_endpoint', upstream], agentSlot: withSlot ? createAgentSlot(agents, { root }) : null });
  clients.push(c);
  return c;
}
after(async () => {
  for (const c of clients) c.shutdown();
  google.closeAllConnections?.();
  await new Promise((r) => google.close(r));
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
});

const admin = { kind: 'admin', user: null, dataDir: at('data') };
const PARTS = agyPromptParts({}, { cwd: project });
/** 按预设发一句 → { sid, sys: 系统段全文, tools: 工具名 }；给 sid 就是续聊 */
async function say(client, preset, { sid, record } = {}) {
  const p = preset || record ? await resolveAgyPrompt(admin, { isNew: !sid, requested: preset, record, cwd: project }) : null;
  const n = got.length;
  const r = await client.runPrompt({ sessionId: sid, cwd: project, promptBlocks: [{ type: 'text', text: '你好' }], systemPromptAppend: p ? p.compose(PARTS) : joinPromptParts(PARTS), promptBody: p?.body || null });
  assert.equal(r.isError, false, r.errorMsg);
  const q = got[n];
  return { sid: r.sessionId, record: p?.record, sys: q.systemInstruction.parts.map((x) => x.text).join('\n'), tools: q.tools.flatMap((t) => t.functionDeclarations || []) };
}
const plain = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID');
const names = (r) => r.tools.map((t) => t.name).sort();
const make = (patch) => { const p = store.createPreset(admin, { name: '试' }); return store.updatePreset(admin, p.id, patch)?.id || p.id; };

test('真程序：默认预设不变；微调、自写、空白都换掉官方正文；换进程续聊正文不变、追加段换新', { skip, timeout: 180_000 }, async () => {
  const before = await say(program(false), null);
  const client = program();
  setAcpClientForTest(client);
  const dflt = await say(client, 'default');
  assert.equal(plain(dflt.sys), plain(before.sys));
  assert.deepEqual(dflt.tools, before.tools);

  const capture = () => captureOfficial({ upstream, env: wall, login: async (dir) => { login(dir); return {}; } });
  const off = await officialFor(admin, { capture });
  assert.ok(off.text.startsWith('<identity>') && before.sys.replaceAll('\r\n', '\n').includes(off.text.slice(0, 2000)));
  assert.ok(!/<(skills|user_rules|user_information)>/.test(off.text));

  const text = off.text.replace('<identity>\n', '<identity>\n微调暗号。');
  const tweak = await say(client, make({ body: 'tweak', tweak: { base: { version: off.version, model: off.model, text: off.text }, text } }));
  assert.ok(tweak.sys.includes('微调暗号。') && tweak.sys.includes('<guidelines>'));
  assert.ok(tweak.sys.includes('项目规矩甲') && tweak.sys.includes('<user_information>') && tweak.sys.includes('<skills>'), '随环境变的几段由 bridge 补上');
  assert.deepEqual(names(tweak), names(before).filter((t) => off.tools.includes(t)));

  const id = make({ body: 'rewrite', text: '自写暗号', append: '追加一' });
  const own = await say(client, id);
  assert.ok(own.sys.includes('自写暗号') && own.sys.includes('追加一') && !own.sys.includes('<guidelines>'));
  const blank = await say(client, 'blank');
  assert.ok(!/<guidelines>|<identity>|项目规矩甲/.test(blank.sys) && blank.sys.includes(project), blank.sys.slice(0, 500));

  store.updatePreset(admin, id, { text: '换过的正文', append: '追加二' });
  client.shutdown();
  const next = program();
  setAcpClientForTest(next);
  const again = await say(next, null, { sid: own.sid, record: own.record });
  assert.equal(again.sid, own.sid);
  assert.ok(again.sys.includes('自写暗号') && !again.sys.includes('换过的正文'));
  assert.ok(again.sys.includes('追加二') && !again.sys.includes('追加一'));
  assert.deepEqual(existsSync(agents) ? readdirSync(agents) : [], []);
});
