// 成员侧用例的公共环境（../member/*.test.mjs）：一份临时数据根、一个假的 OpenAI、两个成员和一个服务账号。真沙箱只有 Linux 上有，
// 这里只换掉「在沙箱里起进程」那一步，门、选号、迁移、记账都是真的。引它之前别引核心：数据根在这里定。
import { after } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

export const root = mkdtempSync(path.join(os.tmpdir(), 'codex-member-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), CODEX_HOME: path.join(root, 'local-codex'), BRIDGE_MODULES_SKIP: 'agy,studio,dimensio' });
process.env.CODEX_BIN ||= process.env.BRIDGE_CODEX_IT === '1' ? '' : process.execPath;   // 装没装只看这个文件在不在；真程序那份用例用本机找得到的
for (const k of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'OPENAI_API_KEY']) delete process.env[k];
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), outboundProxy: 'off', features: { multiUser: true }, defaultsVersion: 2, memberBox: { enabled: true, agents: ['codex'] } }));

/** 假的 OpenAI：记下每个请求带的凭据与头，按 answer.with 回（可以是 Promise：先不回，把那一轮拖住）。 */
export const seen = [], answer = { with: null };
const event = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
export const sse = (text = '好', tokens = 110) => {
  const item = { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
  return [{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } }, { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text }, { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_1', status: 'completed', usage: { input_tokens: tokens - 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: tokens } } }].map(event).join('');
};
const openai = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = { url: req.url, method: req.method, headers: req.headers, token: String(req.headers.authorization || '').slice(7), workspace: req.headers['chatgpt-account-id'], body: Buffer.concat(chunks) };
  seen.push(r);
  const out = await answer.with?.(r) || {};
  if (out.hang) return;
  res.writeHead(out.status || 200, { 'content-type': out.status >= 400 || req.method === 'GET' ? 'application/json' : 'text/event-stream', 'openai-organization': 'org-HOST', ...out.headers });
  res.end(out.body || (req.method === 'GET' ? '{"models":[]}' : sse()));
});
await new Promise((r) => openai.listen(0, '127.0.0.1', r));
export const UP = 'http://127.0.0.1:' + openai.address().port;

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
export const users = await import('@bridge/core/users.mjs');
export const box = await import('@bridge/core/runtime/member-box.mjs');
export const own = await import('@bridge/core/runtime/member-accounts.mjs');
export const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
export const { config } = await import('@bridge/core/config/index.mjs');
export const pool = await import('../pool/accounts.mjs');
export const limits = await import('../pool/limits.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { _closeDoorForTest } = await import('@bridge/core/runtime/member-box/door.mjs');
const hosts = await import('../pool/hosts.mjs');
const { HUB_ID, hubThreadRoute } = await import('../hub/provider.mjs');
(await import('../pool/index.mjs')).registerVirtualAccount(HUB_ID, hubThreadRoute);   // 正式运行时由 index.mjs 登记
const { runCodexChat } = await import('../agents/codex.mjs');
export const creds = await import('../member/creds.mjs');
export const launch = await import('../member/launch.mjs');
export const seats = await import('../member/seats.mjs');
export const login = await import('../member/login.mjs');
const door = await import('../member/door.mjs');
const { _setExecForTest } = await import('../member/purge.mjs');
const { _setHubLauncherForTest } = await import('../hub/provider.mjs');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims) => `${b64({ alg: 'none' })}.${b64(claims)}.${b64('sig')}`;
/** 某个人的 ChatGPT 登录文件（全是编的）。 */
export const loginDoc = (who, { exp = 4102444800, at = '2026-12-23T00:00:00Z', plan = 'plus' } = {}) => ({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: {
  id_token: jwt({ email: who + '@example.test', 'https://api.openai.com/auth': { chatgpt_user_id: 'user-' + who, chatgpt_account_id: 'ws-' + who, chatgpt_plan_type: plan } }),
  access_token: jwt({ who, exp }), refresh_token: 'refresh-' + who, account_id: 'ws-' + who }, last_refresh: at });
export const whoOf = (token) => { try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).who || '占位'; } catch { return token; } };

/** 起一个座位上的进程：run(seat, env) 回要起的程序与参数。登录文件、配置、占用登记都走正式的那几个函数。 */
export const fakeEnv = {};
const FAKE = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
let program = () => ({ file: process.execPath, args: [FAKE] });
export const useProgram = (fn) => { program = fn; };
async function start(seat) {
  const auth = seat.login || seat.hub ? '' : creds.putAuth(seat, { plan: 'plus' }), off = seat.login ? () => {} : launch.occupy(seat);
  mkdirSync(seat.home, { recursive: true });
  writeFileSync(path.join(seat.home, 'config.toml'), launch.configOf(seat));
  const { file, args, env = {} } = program(seat, auth);
  const child = spawn(file, args, { cwd: seat.home, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, CODEX_HOME: seat.home, FAKE_AUTH: auth, FAKE_OPENAI: UP, ...seat.env, ...env, ...fakeEnv }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.once('exit', off);
  return child;
}
const mem = (member, ...parts) => { const d = path.join(root, 'mem', member, ...parts); mkdirSync(d, { recursive: true }); return d; };
// 名单在打开沙箱之前勾好：这样勾的是没开沙箱时也给，和沙箱里默认就给的分得开
for (const [n, tier] of [['alice', 'user'], ['bob', 'pro'], ['bot', 'pro']]) { await users.createUser(n, 'pw-12345-' + n, tier); users.setAgents(n, ['claude', 'codex']); }
users.setService('bot', true);
box._forceBoxForTest(true);
await box.ensureDoor();
creds._setRunDirForTest(mem);
seats._setLauncherForTest(start);
_setHubLauncherForTest(start);
_setExecForTest((_who, file, args, { timeout }, cb) => execFile(file, args, { timeout, windowsHide: true }, cb));
login._setLoginForTest({ launch: start, dir: (member, id) => mem(member, 'login', id) });
door._setUpstreamForTest(UP);
/** 主机那边的官方程序：只记下被叫去做什么；要它续期的话做 host.renew。host.of(号) = 那个进程 */
const machines = new Map();
export const host = { asked: [], renew: null, of: (id) => hosts.hostOf(id) };
hosts._setHostFactoryForTest((a) => machines.get(a.id) || machines.set(a.id, { id: a.id, ready: true, readyAt: 1, turns: new Map(), serverRequests: new Map(), loadedThreads: new Set(), subscribe() {}, async ensureStarted() {}, async request(m, p) { host.asked.push([a.id, m, p]); if (m === 'account/read' && p.refreshToken) host.renew?.(); return {}; } }).get(a.id));

export const idOf = (n) => users.accountId(users.getUser(n));
export const ctxOf = (n, more = {}) => contextFor({ ...userIdentity(n), ...more });
export const homeOf = (id) => path.join(root, 'codex', 'homes', id);
/** 服主号池里共享出来的一个号。 */
export function lend(id, auth, more = {}) {
  mkdirSync(homeOf(id), { recursive: true });
  writeFileSync(path.join(homeOf(id), 'auth.json'), JSON.stringify(auth));
  pool.upsertAccount({ id, label: '服主的 ' + id, home: homeOf(id), shared: true, ...more });
}
export const addLogin = (n, who, label = who) => own.addOwn(idOf(n), 'codex', { label, kind: 'chatgpt', secret: { auth: loginDoc(who) }, meta: { email: who + '@example.test', plan: 'plus', user: 'user-' + who, workspace: 'ws-' + who } }).id;
export const addKey = (n, key, label = 'Key') => own.addOwn(idOf(n), 'codex', { label, kind: 'apikey', secret: { apiKey: key } }).id;
export const prefer = (n, patch) => own.setOwnPrefs(idOf(n), 'codex', patch);
export const quiet = () => seats.dropSeats(() => true);
after(async () => { await quiet(); openai.closeAllConnections(); openai.close(); _closeDoorForTest(); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
/** 每条用例之前：没有进程、没有账号、开关全开。 */
export async function reset() {
  await quiet();
  for (const n of ['alice', 'bob']) own.dropMember(idOf(n));
  for (const a of pool.listAccounts()) if (a.id !== 'local') pool.removeAccount(a.id);
  limits._resetLimitsForTest();
  setPolicy({ member: { ownChatgpt: true, ownKeys: true, hostChatgpt: true }, quota: { dayTurns: 1000 } });
  config.memberBox = { enabled: true, agents: ['codex'] };
  machines.clear(); door._resetDoorForTest(); seen.length = 0; host.asked.length = 0; answer.with = null; host.renew = null;
  for (const k of Object.keys(fakeEnv)) delete fakeEnv[k];
}

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, writeHead(code) { res.statusCode = code; }, setHeader() {}, flushHeaders() {}, end(text) { if (text) res.body = String(text); res.writableEnded = true; } });
  res.write = (chunk) => { for (const l of String(chunk).split('\n')) if (l.startsWith('data: ')) res.events.push(JSON.parse(l.slice(6))); return true; };
  return res;
}
/** 发一条消息，跑完回 { sid, text, error, switched, res }。 */
export async function chat(ctx, message, sessionId = null, more = {}) {
  const res = fakeRes();
  mkdirSync(ctx.cwd, { recursive: true });
  await runCodexChat({ headers: {} }, res, { message, sessionId, codexProject: { id: 'p1', name: 'p', path: ctx.cwd }, attachments: [], attachmentMeta: [], ctx, ...more });
  const of = (type) => res.events.find((e) => e.type === type);
  return { res, sid: res.events.findLast((e) => e.sessionId)?.sessionId, text: of('done')?.result, error: of('error')?.message || (res.body && JSON.parse(res.body).error), switched: res.events.filter((e) => e.type === 'account-switch') };
}
/** 同上，但从真的 /api/chat 进来：核心那道额度闸、代发、停轮都在前面。 */
export async function post(n, body) {
  const routes = {}, res = fakeRes(), req = Readable.from([Buffer.from(JSON.stringify({ agent: 'codex', ...body }))]);
  (await import('@bridge/core/routes/chat.mjs')).registerChatRoutes({ on: (m, p, fn) => { routes[m + ' ' + p] = fn; } }, { authOk: () => true, identify: () => userIdentity(n) });
  Object.assign(req, { method: 'POST', url: '/api/chat', headers: {} });
  await routes['POST /api/chat'](req, res);
  return res.events.find((e) => e.type === 'done') || res.events.find((e) => e.type === 'error') || { type: 'json', ...JSON.parse(res.body || '{}') };
}
/** 一棵目录里全部文件的内容。 */
export const every = (dir) => { try { return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n'); } catch { return ''; } };
export const memberDir = (id) => path.join(root, 'users', id);
