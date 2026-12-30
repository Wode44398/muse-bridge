// agy 官方正文与工具清单的来源：在一次性的数据目录里开一个会话、发一句话，把它要发给 Google 的请求在本机接住。
// 生成请求由本机应答，不向 Google 发消息；其余控制请求照常转发——正文与工具清单随服务端对这个账号的开关变，
// 全用假应答截到的和真发出去的对不上。正文与模型、模式无关，所以每版程序只存一份。
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { captureDirs, createOfficialCache } from '@bridge/core/runtime/prompt-presets/official.mjs';
import { roughTokens } from '@bridge/core/runtime/prompt-presets/context.mjs';
import { agyDataDir, killProcessTree, spawnAgyProcess } from '../acp/binary.mjs';
import { FALLBACK_TOOLS, agentFileText } from './agent-file.mjs';

export const MODEL_KEY = 'Antigravity';
const CAPTURE_MS = 40_000;
const dirs = captureDirs('bridge-agy-official-');

/** 随环境变的三段（技能、规则、环境信息）不进缓存：截取时用的是临时目录，用的时候由 native-context 按当前会话补 */
const DYNAMIC = /^<(skills|user_rules|user_information)>\n[\s\S]*?^<\/\1>\n*/gm;
export const staticText = (text) => String(text).replaceAll('\r\n', '\n').replace(DYNAMIC, '').trim();
/** 官方这次列出的内置技能（文件夹名）：目录里有二十来个，列出哪些由服务端决定 */
export const builtinSkills = (text) => [...String(text).matchAll(/^- .*?[\\/]builtin[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md\)/gm)].map((m) => m[1]);

const ANSWER = 'data: ' + JSON.stringify({ response: { candidates: [{ content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }, traceId: 'bridge' }) + '\r\n\r\n';

/** 接在 agy 与上游代理之间：生成请求留下、当场应答（给这次临时会话登记权限的那种也不往外送），其余原样转发 */
async function interceptor(upstream) {
  const got = [];
  const base = new URL(upstream);
  const srv = http.createServer((req, res) => {
    if (!/generateContent|writeTrajectory/i.test(req.url)) {
      const out = http.request({ hostname: base.hostname, port: base.port, path: base.pathname.replace(/\/$/, '') + req.url, method: req.method, headers: { ...req.headers, host: base.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      out.on('error', () => { try { res.writeHead(502); } catch {} res.end(); });
      req.pipe(out);
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!/generateContent/i.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
      try { const { request } = JSON.parse(Buffer.concat(chunks)); if (request?.tools?.length) got.push(request); } catch {}
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(ANSWER);
    });
  });
  await new Promise((ok, no) => { srv.once('error', no); srv.listen(0, '127.0.0.1', ok); });
  return { got, url: `http://127.0.0.1:${srv.address().port}`, close() { srv.closeAllConnections?.(); srv.close(); } };
}

/** 只够截取用的 ACP 收发 */
function talk(proc) {
  let id = 0;
  let said = '';
  const pending = new Map();
  const fail = (e) => { for (const p of pending.values()) p.reject(e); pending.clear(); };
  proc.stderr?.resume();
  proc.stdin?.on('error', fail);
  proc.once('error', fail);
  proc.once('close', () => fail(new Error('agy 提前退出')));
  createInterface({ input: proc.stdout }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    const u = m.params?.update;
    if (u?.sessionUpdate === 'agent_message_chunk') said += u.content?.text || '';
    const p = m.method ? null : pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message || 'agy 报错')); else p.resolve(m.result);
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { request, fail, said: () => { const t = said; said = ''; return t; } };
}

/** 截取用的目录要能过登录：凭据在系统钥匙串里的不用管，在文件里的（自己的、或借号池的）放一份进去 */
async function lendLogin(dataDir) {
  const { FILE_STORE_ENV, TOKEN_FILE, installBorrowedLogin, loginState } = await import('../pool/borrow-login.mjs');
  const host = agyDataDir();
  const state = loginState(host);
  if (state === 'own') copyFileSync(path.join(host, TOKEN_FILE), path.join(dataDir, TOKEN_FILE));
  else if (state === 'borrowed') installBorrowedLogin(dataDir);
  return state === 'borrowed' ? FILE_STORE_ENV : {};
}

const systemOf = (r) => (r?.systemInstruction?.parts || []).map((p) => p.text || '').join('\n');
const toolsOf = (r) => (r?.tools || []).flatMap((t) => t.functionDeclarations || []).map((d) => d.name).filter((n) => n && !n.startsWith('mcp_'));

/** → { text, tools, builtins, toolTokens: 自带工具的声明约占多少 } | null。upstream / env / login 只给测试用。 */
export async function captureOfficial({ upstream, env = {}, login = lendLogin } = {}) {
  const to = upstream || await (await import('../pool/upstream.mjs')).ensureAgyUpstream('host');
  if (!to) return null;
  const root = dirs.make();
  const gemini = path.join(root, '.gemini');
  const data = path.join(gemini, 'antigravity-cli');
  const cwd = path.join(root, 'work');
  const name = 'bridge-capture';
  let proxy, proc, timer;
  try {
    for (const d of [data, cwd]) mkdirSync(d, { recursive: true });
    const extra = await login(data);
    proxy = await interceptor(to);
    const none = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
    proc = spawnAgyProcess(['acp', '--process-per-session', '--gemini-dir', gemini, '--agent', name, '--log-file', path.join(root, 'acp.log'), '--cloud_code_endpoint', proxy.url],
      { cwd, env: { ...process.env, NO_PROXY: none, no_proxy: none, ...extra, ...env } });
    const acp = talk(proc);
    timer = setTimeout(() => acp.fail(new Error('读取超时')), CAPTURE_MS);
    await acp.request('initialize', { protocolVersion: 1, clientInfo: { name: 'claude-bridge', version: '1.0.0' }, clientCapabilities: {} });
    const ask = async () => {
      const { sessionId } = await acp.request('session/new', { cwd, mcpServers: [] });
      const at = proxy.got.length;
      acp.said();
      await acp.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
      return { request: proxy.got[at] || null, said: acp.said() };
    };
    const { request } = await ask();
    const whole = systemOf(request);
    const text = staticText(whole);
    // 剩下的文字里还有临时目录：官方多了一段随环境变的内容，照用会把模型指到不存在的地方去
    if (!text || [root, root.replaceAll('\\', '/')].some((p) => text.includes(p))) return null;

    // 官方清单里有的工具不许在代理文件里点名（写了会话就建不起来）：照报错逐个去掉，直到能用
    let tools = toolsOf(request);
    const file = path.join(gemini, 'config', 'agents', name, 'agent.md');
    mkdirSync(path.dirname(file), { recursive: true });
    for (let left = tools.length; left > 0; left--) {
      writeFileSync(file, agentFileText(name, { text: 'x', tools }));
      const again = await ask();
      if (again.request) break;
      const bad = /tool "([^"]+)" not found/.exec(again.said)?.[1];
      if (!bad || !tools.includes(bad)) { tools = []; break; }
      tools = tools.filter((t) => t !== bad);
    }
    return { text, tools: tools.length ? tools : [...FALLBACK_TOOLS], builtins: builtinSkills(whole), toolTokens: roughTokens(JSON.stringify(request.tools || [])) };
  } finally {
    clearTimeout(timer);
    killProcessTree(proc);
    proxy?.close();
    try { rmSync(path.join(data, 'antigravity-oauth-token'), { force: true }); } catch {}
    dirs.drop(root);
  }
}

const cache = createOfficialCache({ label: 'agy-prompt', version: () => 'unknown', read: ({ capture = captureOfficial }) => capture(), modelKey: () => MODEL_KEY });
const fileOf = (ctx) => path.join(ctx.dataDir, 'agy-official-prompts.json');

async function versionNow() {
  const [{ getAgyCliVersion }, { getAcpClient }] = await Promise.all([import('../cli-ops.mjs'), import('../acp/index.mjs')]);
  return await getAgyCliVersion(getAcpClient()).catch(() => null) || 'unknown';
}
/** 这一版 agy 的官方正文：{ version, model, text, tools, builtins } | null */
export const officialFor = async (ctx, { version, ...opts } = {}) => cache.officialFor(fileOf(ctx), MODEL_KEY, { version: version || await versionNow(), ...opts });
export const anyOfficial = (ctx) => cache.anyOfficial(fileOf(ctx), MODEL_KEY);
