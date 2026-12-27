// 成员侧用例的公共环境（../member/*.test.mjs）：一份临时数据根、一个假的 Google、两个成员和一个服务账号。真沙箱只有 Linux 上有，
// 这里只换掉「在沙箱里起进程」那一步，选号、交接会话、存登录、记账都是真的。引它之前别引核心：数据根在这里定。
import { after } from 'node:test';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

export const root = mkdtempSync(path.join(os.tmpdir(), 'agy-member-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), AGY_HOME_DIR: path.join(root, 'host-home'), AGY_APP_DATA_DIR: path.join(root, 'host-home', '.gemini', 'antigravity-cli'), BRIDGE_MODULES_SKIP: 'codex,studio,dimensio', AGY_NO_WARMUP: '1', AGY_PREMOUNT: '0', AGY_SPARE_SESSION: '0', BRIDGE_CLAUDE_IN_CHROME: '0' });
process.env.AGY_BIN ||= process.env.BRIDGE_AGY_IT === '1' ? '' : process.execPath;   // 装没装只看这个文件在不在；真程序那份用例用本机找得到的
for (const k of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'GEMINI_API_KEY']) delete process.env[k];
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), outboundProxy: 'off', features: { multiUser: true }, defaultsVersion: 2, memberBox: { enabled: true, agents: ['agy'] } }));

/** 假的 Google：记下每次是谁来的，按 answer.with(请求) 回（可以是 Promise：先不回，把那一轮拖住）。 */
export const seen = [], answer = { with: null };
export const USAGE = (left = 75, tp = 60) => `### Quota\n- **Gemini Models**\n  - Weekly Limit: 40% (resets 2027-01-05 09:00 UTC)\n  - Five-Hour Limit: ${left}% (resets 2027-01-01 09:00 UTC)\n- **Claude and GPT models**\n  - Five-Hour Limit: ${tp}% (resets 2027-01-01 10:00 UTC)\n`;
const google = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const r = { kind: req.url.slice(1), ...JSON.parse(body) };
  seen.push(r);
  const out = await answer.with?.(r) ?? (r.kind === 'usage' ? { text: r.key ? '### Quota\nNot available for this account.\n' : USAGE() } : r.kind === 'chat' ? { text: '好' } : {});
  res.end(JSON.stringify(out));
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
export const UP = 'http://127.0.0.1:' + google.address().port;
/** 模型那边收到的几句话：谁的账号、说了什么 */
export const said = () => seen.filter((r) => r.kind === 'chat').map((r) => [r.who || r.key, r.text]);

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
export const users = await import('@bridge/core/users.mjs');
export const box = await import('@bridge/core/runtime/member-box.mjs');
export const own = await import('@bridge/core/runtime/member-accounts.mjs');
export const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
export const { config } = await import('@bridge/core/config/index.mjs');
export const limits = await import('../member/limits.mjs');
export const tenants = await import('../tenants.mjs');
export const creds = await import('../member/creds.mjs');
export const launch = await import('../member/launch.mjs');
export const login = await import('../member/login.mjs');
export const records = await import('../member/records.mjs');
export const seats = await import('../member/seats.mjs');
export const usage = await import('../member/usage.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { _closeDoorForTest } = await import('@bridge/core/runtime/member-box/door.mjs');
const { runAgyChat } = await import('../agents/agy.mjs');
const { registerAgyRoutes } = await import('../routes/agy.mjs');
const { registerOwnAccountRoutes } = await import('@bridge/core/routes/own-accounts.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');

/** 某个人的 Google 登录文件（全是编的）。 */
export const tokenDoc = (who, expiry = '2026-12-23T12:00:00Z') => JSON.stringify({ token: { access_token: 'ya29.' + who, refresh_token: '1//refresh-' + who, token_type: 'Bearer', expiry }, auth_method: 'consumer', id_token_email: who + '@example.test' });
const TOKEN = 'antigravity-oauth-token';

/** 起一个座位上的进程：run(seat, top) 回要起的程序、参数、环境。旧会话搬家、登录文件、占用登记都走正式的那几个函数。 */
const FAKE = fileURLToPath(new URL('./fake-member-agy.mjs', import.meta.url));
let program = (seat, top) => ({ file: process.execPath, args: [FAKE, 'acp'], env: { FAKE_TOP: top, FAKE_DATA: seat.temp ? '' : seats.agyData(seat.member) } });
export const useProgram = (fn) => { program = fn; };
/** 起过的进程：{ seat, child, env } */
export const started = [];
export const alive = () => started.filter((s) => s.child.exitCode === null && !s.child.killed).map((s) => s.seat.slot);
const base = () => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, FAKE_GOOGLE: UP });
function run(seat, { file, args, env = {} }, more = {}) {
  const child = spawn(file, args, { cwd: root, env: { ...base(), ...env, ...more }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  started.push({ seat, child, env: { ...env, ...more } });
  return child;
}
async function start(seat) {
  await records.adoptData(seat.member);
  seats.prepareData(seat.member);
  const { top, env } = creds.putLogin(seat), off = launch.occupy(seat), child = run(seat, program(seat, top), env);
  child.once('exit', off);
  return child;
}
const mem = (member, ...parts) => { const d = path.join(root, 'mem', member, ...parts); mkdirSync(d, { recursive: true }); return d; };
// 名单在打开沙箱之前勾好：这样勾的是没开沙箱时也给，和沙箱里默认就给的分得开
for (const [n, tier] of [['alice', 'user'], ['bob', 'pro'], ['bot', 'pro']]) { await users.createUser(n, 'pw-12345-' + n, tier); users.setAgents(n, ['claude', 'agy']); }
users.setService('bot', true);
box._forceBoxForTest(true);
await box.ensureDoor();
creds._setRunDirForTest(mem);
tenants._setLauncherForTest(start);
login._setLoginForTest({ launch: async (member, dir) => run({ member, slot: 'login' }, { file: process.execPath, args: [FAKE, 'acp', '--login', '--gemini-dir', path.join(dir, '.gemini')] }), dir: (member, id) => mem(member, 'agy-login', id) });

export const idOf = (n) => users.accountId(users.getUser(n));
export const ctxOf = (n, more = {}) => contextFor({ ...userIdentity(n), ...more });
export const memFile = (id, account, name = TOKEN) => path.join(root, 'mem', id, 'agy', account, name);
export const addLogin = (n, who, label = who) => own.addOwn(idOf(n), 'agy', { label, kind: 'google', secret: { files: { [TOKEN]: tokenDoc(who) } }, meta: { email: who + '@example.test' } }).id;
export const addKey = (n, key, label = 'Key') => own.addOwn(idOf(n), 'agy', { label, kind: 'apikey', secret: { apiKey: key } }).id;
export const prefer = (n, patch) => own.setOwnPrefs(idOf(n), 'agy', patch);
export async function quiet() {
  tenants.shutdownTenants();
  for (let i = 0; i < 100 && alive().length; i++) await new Promise((r) => setTimeout(r, 20));
  started.length = 0;
}
after(async () => { await quiet(); google.closeAllConnections(); google.close(); _closeDoorForTest(); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
/** 每条用例之前：没有进程、没有账号、开关全开。 */
export async function reset() {
  login.cancelAllLogins();
  await quiet();
  for (const n of ['alice', 'bob']) own.dropMember(idOf(n));
  limits._resetLimitsForTest(); usage._resetUsageForTest();
  rmSync(path.join(root, 'mem'), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  setPolicy({ member: { ownGoogle: true, ownKeys: true, hostAgy: true }, quota: { dayTurns: 1000 } });
  config.memberBox = { enabled: true, agents: ['agy'] };
  seen.length = 0; answer.with = null;
}

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, writeHead(code) { res.statusCode = code; }, setHeader() {}, flushHeaders() {}, end(text) { if (text) res.body = String(text); res.writableEnded = true; } });
  res.write = (chunk) => { for (const l of String(chunk).split('\n')) if (l.startsWith('data: ')) res.events.push(JSON.parse(l.slice(6))); return true; };
  return res;
}
const outcome = (res) => {
  const of = (type) => res.events.find((e) => e.type === type), err = of('error');
  return { res, sid: res.events.findLast((e) => e.sessionId)?.sessionId, text: of('done')?.result, error: err?.message || (res.body && JSON.parse(res.body).error), limit: err?.limit, switched: res.events.filter((e) => e.type === 'account_switch'), shown: res.events.filter((e) => e.type === 'text').map((e) => e.text).join('') };
};
/** 发一条消息，跑完回 { sid, text, error, limit, switched, shown, res }。 */
export async function chat(ctx, message, sessionId = null, more = {}) {
  const res = fakeRes();
  mkdirSync(ctx.cwd, { recursive: true });
  await runAgyChat({ headers: {} }, res, { message, sessionId, cwd: ctx.cwd, ctx, ...more });
  return outcome(res);
}
const routes = {};
let who = 'alice';
const table = { on: (methods, p, fn) => { for (const m of [methods].flat()) routes[m + ' ' + p] = fn; }, prefix: () => {} };
const door = { authOk: () => true, identify: () => (who === 'admin' ? { kind: 'admin' } : userIdentity(who)) };
registerAgyRoutes(table, door); registerOwnAccountRoutes(table, door); registerChatRoutes(table, door);
/** 以某个人的身份调一个接口，回 { status, ...正文 }。 */
export async function api(n, route, body) {
  who = n;
  const [method, target] = route.split(' '), url = new URL(target, 'http://x'), res = fakeRes();
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url: target, headers: {} });
  await routes[`${method} ${url.pathname}`](req, res, url);
  for (let i = 0; i < 200 && !res.writableEnded; i++) await new Promise((r) => setTimeout(r, 25));
  return { status: res.statusCode, ...(res.body ? JSON.parse(res.body) : {}), ...(res.events.length ? outcome(res) : {}) };
}
/** 从真的 /api/chat 进来：核心那道额度闸、代发都在前面。 */
export const post = (n, body) => api(n, 'POST /api/chat', { agent: 'agy', ...body });
/** 一棵目录里全部文件的内容。 */
export const every = (dir) => { try { return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n'); } catch { return ''; } };
export const memberDir = (id) => path.join(root, 'users', id);
export const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('等不到：' + fn); await new Promise((r) => setTimeout(r, 15)); } };
export { existsSync };
