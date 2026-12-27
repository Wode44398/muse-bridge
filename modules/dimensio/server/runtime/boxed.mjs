// 成员的 dimensio 进程在他的沙箱里跑（核心 runtime/member-box）时，和直接在服务器上跑不一样的几处：
//
//   · 只挂程序本身、他自己的目录、给他用的技能；管理员的 .env、服务清单、密钥都看不到，环境变量从空的拼起；
//   · 模型：他能用的服务逐个写进一份只读清单，地址都是沙箱的门，不带任何 Key。服务器提供的由 models 这扇门代发：此刻还共享着、
//     额度够才放行，用了多少当场记；他自己模型中心里的走 hub 那扇门（核心 model-hub/members.mjs），进他那份网关；
//   · 往回找 bridge 办事（设备、终端、浏览器、协作、搜索）走 bridge 这扇门：只通给同机实例的那两类接口，凭据得是他本人的。
//
// 2026-12-23 在真沙箱里走通过（Ubuntu 24.04：测试成员加假模型，对话、跑命令、用量入账都正常；每个在用的成员约 135 MB），
// 开着沙箱时默认就给成员用（核心 config/agents.mjs BOXED_AGENTS）。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROGRAM_ROOT } from '@bridge/core/runtime/paths.mjs';
import { CORE_REGISTER_URL } from '@bridge/core/modules/core-resolve.mjs';
import { providerOf } from '@bridge/core/model-knowledge/brands.mjs';
import { anthropicUrl } from '@bridge/core/model-knowledge/knowledge.mjs';
import { boxCommand, doorUrl, inboundPort, memberRunDir, readyBox, registerDoor, releaseInbound, trackMemberProcess } from '@bridge/core/runtime/member-box.mjs';
import { allowCallback, callbackUrl } from '@bridge/core/runtime/member-box/callback.mjs';
import { whenNetDown } from '@bridge/core/runtime/member-box/net.mjs';
import { doorProxy } from '@bridge/core/runtime/member-box/door.mjs';
import { holdShared, lentBlock, sharedHeld } from '@bridge/core/runtime/member-accounts/lease.mjs';
import { noteLentTokens, tokenMeter } from '@bridge/core/runtime/member-accounts/meter.mjs';
import { modelServices, onModelServicesChange, onOwnModelServicesChange, ownModelServices, serviceHash } from '@bridge/core/runtime/model-services.mjs';
import { ownerKey, parseOwnerKey } from '@bridge/core/runtime/principal.mjs';
import { mintAgentDeviceToken } from '@bridge/core/runtime/agent-device-token.mjs';
import { PLUGIN_PROVIDERS_FILE, toHarnessProvider } from './plugin-providers.mjs';

const MAX_BODY = 96 << 20;   // 内联图片 / 长上下文，同模型中心网关
const PURPOSE = 'dimensio';

/* —— 模型清单 —— */

const cardId = (s) => 'custom-' + serviceHash(s.plugin, s.sid, 8);   // 同 toHarnessProvider
const lentServices = () => modelServices('dimensio').filter((s) => s.members);
/** 他在 dimensio 里看得到的全部服务：服务器共享的 + 他自己模型中心里的。只有名字、型号和门的地址。 */
export function boxedProviders(id) {
  const card = (s, url, more) => {
    const { upstream, ...p } = toHarnessProvider({ ...s, baseUrl: url, apiKey: 'door', authStyle: 'bearer', headers: [] });
    // 上游是哪一家要告诉它（缓存时长、参数写法按厂商认）；认不出的可能是管理员内网里的机器，不说
    return { ...p, shared: true, ...(upstream && providerOf('https://' + upstream) ? { upstream } : {}), ...more };
  };
  return { v: 2, providers: [
    ...lentServices().map((s) => card(s, doorUrl(id, 'models', '/' + cardId(s)))),
    // 网关地址是 /<键>/<服务>/<协议>：门认得出人，键去掉
    ...ownModelServices(ownerKey('user', id), 'dimensio').map((s) => card(s, doorUrl(id, 'hub', new URL(s.baseUrl).pathname.replace(/^\/[^/]+/, '')), { own: true })),
  ] };
}

const lists = new Map();   // 成员 → 清单所在的目录
function writeList(id) {
  const dir = lists.get(id), text = JSON.stringify(boxedProviders(id)), file = path.join(dir, PLUGIN_PROVIDERS_FILE);
  try { if (readFileSync(file, 'utf8') === text) return; } catch {}
  writeFileSync(file + '.tmp', text, { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
const refresh = (id) => { if (!lists.has(id)) return; if (!existsSync(lists.get(id))) { lists.delete(id); return; } try { writeList(id); } catch (e) { console.error('[dimensio] 成员的模型清单写不进去：', e?.message || e); } };
onModelServicesChange(() => { for (const id of lists.keys()) refresh(id); });
onOwnModelServicesChange((owner) => refresh(parseOwnerKey(owner)?.id));

/* —— 门 —— */

const refuse = (res, status, message) => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
};
async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('请求体过大'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}
// 点的是哪个型号：Gemini 写在路径里，另两种写在请求体里；模型中心的速度档后缀不算型号名
function modelAsked(route, body) {
  const g = /\/models\/([^/:?]+):/.exec(route);
  let name = '';
  try { name = g ? decodeURIComponent(g[1]) : String(JSON.parse(body).model || ''); } catch {}
  return name.replace(/@(?:fast|ultrafast)$/, '');
}
// 只有对话这几条路：别的接口（文件、批处理、账单……）拿着管理员的 Key 不该给他碰
const ROUTES = {
  openai: /^(?:\/v1)?\/chat\/completions$/, anthropic: /^(?:\/v1)?\/messages(?:\/count_tokens)?$/,
  gemini: /^(?:\/v1(?:beta)?)?\/models\/[^/]+:(?:generateContent|streamGenerateContent|countTokens)$/,
};
const AUTH = { 'x-api-key': (k) => ({ 'x-api-key': k }), goog: (k) => ({ 'x-goog-api-key': k }), bearer: (k) => ({ authorization: 'Bearer ' + k }), none: () => ({}) };
const PASS = ['accept', 'anthropic-version', 'anthropic-beta', 'x-bridge-role'];
const pick = (from, names) => Object.fromEntries(names.filter((k) => from[k]).map((k) => [k, from[k]]));
/** 给成员看的上游报错：管理员填的地址不给他看。 */
const scrub = (s, text) => {
  let out = String(text || '').slice(0, 20_000).replace(/https?:\/\/[^\s，。；、）)」"'\\]+/g, '…');
  for (const h of [s.upstream, (() => { try { return new URL(s.baseUrl).host; } catch { return ''; } })()]) if (h) out = out.split(h).join('…');
  return out;
};

async function lentModel(req, res, { id, rest }) {
  const m = /^\/(custom-[0-9a-f]{8})(\/[^?]*)(\?.*)?$/s.exec(rest), s = m && lentServices().find((x) => cardId(x) === m[1]);
  if (!s || req.method !== 'POST' || !ROUTES[s.protocol]?.test(m[2])) return refuse(res, 404, '此模型服务已停用，或不再向成员共享');
  if (!sharedHeld(id)) return refuse(res, 403, 'dimensio 运行时才能使用服务器的模型服务');
  const over = lentBlock(id);
  if (over) return refuse(res, 403, `${over.title}：${over.message}`);
  const body = await bodyOf(req), model = modelAsked(m[2], body);
  if (!s.models.some((x) => x.id === model)) return refuse(res, 403, `此服务未向成员提供「${model.slice(0, 80)}」`);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let up;
  try {
    // Anthropic 的地址有带 /v1 的，也有不带的
    up = await fetch((s.protocol === 'anthropic' ? anthropicUrl(s.baseUrl, m[2]) : s.baseUrl + m[2]) + (m[3] || ''), { method: 'POST', body, signal: ac.signal, redirect: 'manual', headers: {
      'content-type': 'application/json', ...pick(req.headers, PASS), 'x-bridge-agent': 'dimensio', ...Object.fromEntries(s.headers.map((h) => [h.name.toLowerCase(), h.value])), ...AUTH[s.authStyle](s.apiKey),
    } });
  } catch (e) {
    if (!ac.signal.aborted) refuse(res, 502, `无法连接模型服务（${e?.cause?.code || e?.name || '网络错误'}）`);
    return;
  }
  const type = up.headers.get('content-type') || 'application/json';
  if (!up.ok) { res.writeHead(up.status, { 'content-type': type, ...pick(Object.fromEntries(up.headers), ['retry-after']) }); res.end(scrub(s, await up.text().catch(() => ''))); return; }
  res.writeHead(up.status, { 'content-type': type });
  const meter = tokenMeter({ sse: type.includes('event-stream'), sent: body.length });
  try {
    for await (const c of up.body) {
      meter.feed(c);
      if (!res.write(c) && !res.destroyed) await new Promise((r) => { const go = () => { res.off('drain', go); res.off('close', go); r(); }; res.on('drain', go); res.on('close', go); });
      if (res.destroyed) break;
    }
    res.end();
  } catch { res.destroy(); } finally {
    // 半路断开的也算：已经花掉了。只问长度的不算
    if (!/count_?tokens$/i.test(m[2])) noteLentTokens({ member: id, sid: PURPOSE, tokens: meter.total() });
  }
}

registerDoor('models', lentModel);
allowCallback('dimensio', /^\/(?:agent|api\/internal)\//);

/* —— 进程 —— */

/** 起之前：建好他的网络，占一个里外同号的端口，把清单放好。回这次用的端口。 */
export async function openBoxed(id) {
  const net = await readyBox(id);
  const port = net ? inboundPort(net, PURPOSE) : 0;
  if (!port) throw new Error('成员沙箱没有可用的端口');
  lists.set(id, memberRunDir(id, PURPOSE));
  writeList(id);
  return port;
}

/** 沙箱里和外面不一样的那几个变量，盖在 tenantVars 上面。 */
export function boxedVars(id) {
  const api = callbackUrl(id), secret = mintAgentDeviceToken(id, 'dimensio');
  return {
    HARNESS_ENV_FILE: '/dev/null',                       // 各家厂商的 Key 在管理员的 .env 里：不给，服务器的模型一律从门走
    DIMENSIO_SHARED_PROVIDERS_DIR: lists.get(id),
    DIMENSIO_DENY_PATHS: '',                             // 别人的东西根本没挂进来
    DIMENSIO_OUTBOUND_PROXY: doorProxy(id) || 'off',
    BRIDGE_DEVICE_API: api, BRIDGE_DEVICE_SECRET: secret, BRIDGE_PLUGIN_API: api, BRIDGE_PLUGIN_SECRET: secret,
  };
}

/** 程序本身要挂的：只挂代码与依赖。harness 目录里还可能有管理员的 .env、会话、密钥，程序目录里可能有 config.json，都不挂。 */
export const programParts = (harnessDir) => [
  ...['server', 'node_modules', 'package.json', 'tools', 'web/dist'].map((p) => path.join(harnessDir, p)),
  ...['src', 'node_modules', 'package.json'].map((p) => path.join(PROGRAM_ROOT, p)),
].filter((p) => existsSync(p));

/** 他的技能：自己那棵目录整个可读（之后新装的也看得见），全服的逐个挂（清单里没有的是管理员自用的）。 */
export function skillParts(registries) {
  const out = [];
  for (const file of registries) {
    out.push(path.basename(file) === 'registry.json' ? path.dirname(file) : file);
    try { const v = JSON.parse(readFileSync(file, 'utf8')); for (const x of v.root ? v.items || [] : []) if (x?.dir) out.push(path.resolve(v.root, x.dir)); } catch {}
  }
  return out.filter((p) => existsSync(p));
}

export function spawnBoxed(id, { harnessDir, env, registries = [] }) {
  const c = boxCommand(id, process.execPath, ['--import', CORE_REGISTER_URL, 'server/index.ts'], { cwd: harnessDir, net: true, env, readable: [...programParts(harnessDir), ...skillParts(registries), lists.get(id)] });
  const child = spawn(c.file, c.args, { cwd: c.cwd, env: c.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const kill = () => { try { child.kill('SIGKILL'); } catch {} };
  const undo = [trackMemberProcess(id, kill, c.net), whenNetDown(c.net, kill), holdShared(id), () => releaseInbound(c.net, PURPOSE)];
  const off = () => { for (const fn of undo.splice(0)) fn?.(); };
  child.once('error', off);
  child.once('exit', off);
  return child;
}
