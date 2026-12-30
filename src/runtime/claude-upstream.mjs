// 号池「会话中无缝换号」：本机上游代理（可选，号池智能路由的子开关，默认关）。
//
// Claude Code 的每一步（每次调模型）都是一个独立、无状态的 /v1/messages 请求，带着完整对话历史；
// 服务端不把会话绑在账号上。所以只要让 CLI 的模型请求先经过 bridge，就能【每个请求】现选号、
// 现换 Authorization——换号落在两次模型请求之间（上一个工具已跑完、结果已进 transcript），
// 正在跑的会话不停、不重发、也不用等前端补一句「接着做」（无人值守同样成立）。
//
//   · 发出前：当前号对本请求的模型已用满 / 快满（account-router.leaveIfBlocked）→ 先换号；
//   · 被拒时：429 且额度被拒（unified-status=rejected / credits_required）或 401 → noteLimitHit
//     记冷却、换号，用新号原样重发同一个请求。429 在开始流式输出之前就回来，CLI 什么都看不到；
//     已经在流的请求即使中途跨过额度线也会正常跑完（额度只在请求准入时判）。
//   · 每个响应头里的 anthropic-ratelimit-unified-* 按【实际服务的号】记进 status.mjs 分槽，
//     不用另发探针就有逐请求的实时余量。
//
// 智能分派（号池策略 'smart'，account-router/）也走这个代理，而且不再看全局激活号：CLI 每个请求都带
// X-Claude-Code-Session-Id（子 agent 另带 x-claude-code-agent-id），代理按「会话 / 子 agent / 模型家族」认出是哪个任务，
// 问 account-router.dispatchPick 这个任务该用哪个号。响应流顺路读出 usage（message_start / message_delta 里的 token 数），
// 记到任务这一段的用量和计量里——分派靠它估「一段多大」和「这个号 1% 是多少」。
//
// CLI 侧怎么接（claude-account.claudeEngineEnv 经 engineUpstream() 注入）：
//   ANTHROPIC_BASE_URL=http://127.0.0.1:<端口>/<随机键>
//   _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1 —— CLI 自带的开关（2.1.299 实测）：把这个地址当官方 API，
//     细粒度工具流式、工具搜索等 52 处「是否官方地址」的判断照常放行。少数仍按真实地址判的边角功能
//    （Remote Control、提示缓存保活）在这条路上是关的，bridge 用不到。
//   CLAUDE_CODE_OAUTH_TOKEN 固定成号池里第一个有 token 的号——推理请求的 token 反正由代理换掉，
//     固定下来停放的 CLI 才不会因为换号判「启动参数变了」被迫冷起；CLI 直连官方的旁路请求
//    （OAuth 接口、遥测）用它即可。管理员的会话所在的号做过完整登录时，再由 claude-side-login.mjs 换成那一份。
// 走过 ANTHROPIC_UNIX_SOCKET（claude ssh 的通道）：Windows 上 CLI 连不上命名管道，且会关掉 bootstrap，弃用。
//
// 代理只监听 127.0.0.1、路径带随机键；一旦起来就常驻到进程退出——停放 / 在跑的 CLI 的 env 里
// 写死了这个地址，中途关掉它们就断了。开关关掉后 engineUpstream() 回 null，新起的 CLI 回到直连；
// 还挂在代理上的旧 CLI 照常转发（沿用 CLI 自己的凭证，不再自动换号）。
//
// 第二个用途（2026-10-30）：官方订阅会话的子 agent 用第三方模型。动态工作流的 agent(prompt, { model:'mimo-v2.6-flash' })
// 会把模型名原样写进 body.model；直连 api.anthropic.com 时这只会 404。会话的身份能用自定义 API、这一轮开着动态工作流、
// 也有可派的第三方模型时，CLI 走这个代理并在地址里带一段 /r/<令牌>（claude-providers-proxy 的 owner 令牌，HMAC 派生，
// 成员拼不出别人的）：body.model 是第三方模型名（claude-* 与别名一律不算）→ 整个请求转给自定义 API 代理，
// 那边按该服务的 Key / 协议 / 档位表处理（子 agent 选的 output_config.effort 照常换算）；订阅 OAuth 凭证在这一跳就剥掉，
// 绝不发给第三方。其余请求照旧去 Anthropic。无缝换号没开时代理不换号，原样沿用 CLI 自己的 Authorization。

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { plainDispatcher } from './net-proxy.mjs';
import { activeAccountId, accountFrozen, accountIdForToken, listAccounts, listAccountsWithTokens, setEngineUpstream } from './claude-account.mjs';
import { HOST_OWNER, isCustomModelId, resolveSubagentModel } from './claude-providers.mjs';
import { isAutoModel, resolveAuto, applyAutoTarget } from './model-ratings.mjs';
import { providersProxyBase, ownerOfRouteToken } from './claude-providers-proxy.mjs';
import { checkSubagentTarget, isClaudeName } from './subagent-target.mjs';
import { envModels, isEnvModel } from './claude-model-env.mjs';
import { Transform } from 'node:stream';
import { seamlessActive, proxyRouting, leaveIfBlocked, noteLimitHit, onRouterSettings, dispatchPick, dispatchBound, dispatchSessionAccount, dispatchPreviewAccount, dispatchBegin, dispatchEnd, dispatchUsage, dispatchReadings, dispatchLimitHit } from './account-router.mjs';
import { loginToken, bucket } from './account-usage.mjs';
import { registerDoor } from './member-box.mjs';
import { familyOf } from './account-router/buckets.mjs';
import { ownerKey, plainKey } from './principal.mjs';
import { lentBlock, noteDoor, sharedHeld } from './member-accounts/lease.mjs';
import { placeholderKind } from './member-accounts/placeholder.mjs';
import { cutMeter } from './claude-usage-cut.mjs';
import { applyProbedLimits, noteFiveHourPresence, noteUpgradePaths, accountStatus } from './status.mjs';

const UPSTREAM = String(process.env.BRIDGE_CLAUDE_UPSTREAM || 'https://api.anthropic.com').replace(/\/+$/, '');
const DEBUG = process.env.BRIDGE_UPSTREAM_DEBUG === '1';   // 逐请求打一行：用的哪个号、回了什么
const MAX_SWITCHES = 3;  // 同一个请求最多换几次号重发（防全员用尽时来回打转；noteLimitHit 无号可换也会停）

// 不往上游转的请求头：逐跳头、长度（body 原样重发由 fetch 重算）、编码（让 fetch 自己协商并解压）、鉴权（现换）。
const DROP_REQ = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'transfer-encoding',
  'te', 'trailer', 'upgrade', 'content-length', 'accept-encoding', 'authorization', 'x-api-key']);
// fetch 已解压，原始的编码与长度头不能再回给 CLI。
const DROP_RES = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length']);

// 响应头里的桶缩写 → status.mjs 的桶名（同 rate_limit_event.unifiedWindows 的键）。
const BUCKETS = { '5h': 'five_hour', '7d': 'seven_day', '7d_oi': 'seven_day_overage_included', '7d_opus': 'seven_day_opus', '7d_sonnet': 'seven_day_sonnet' };

export const upstreamEvents = new EventEmitter();   // 'switch' (entry) —— 在跑的轮据此给发起端弹「已换号」
upstreamEvents.setMaxListeners(0);

let server = null;
let baseUrl = '', keepUrl = '';
let starting = null;
let lastServed = '';   // 最近一个请求实际用的号（CLI 的 rate_limit_event 据此记账）
const servedBySid = new Map();   // 会话 -> 它最近一个请求实际用的号（智能分派下各会话各用各的号）
function noteServed(sid, acct) {
  lastServed = acct;
  if (!sid) return;
  servedBySid.delete(sid);
  servedBySid.set(sid, acct);
  if (servedBySid.size > 500) servedBySid.delete(servedBySid.keys().next().value);
}

const tokenOf = (id) => { const a = listAccountsWithTokens().find((x) => x.id === id); return a ? (a.token || loginToken()) : ''; };

// 记下这次响应带的逐桶余量，记到实际服务的号名下。
function noteHeaders(headers, acct) {
  const h = (k) => headers.get('anthropic-ratelimit-unified-' + k);
  const out = {};
  for (const [abbr, name] of Object.entries(BUCKETS)) { const b = bucket(h, abbr); if (b) out[name] = b; }
  if (Object.keys(out).length) { applyProbedLimits(out, acct); dispatchReadings(acct, out); }
  noteFiveHourPresence(acct, !!out.five_hour, !!out.seven_day);   // 只有周桶 = 没有 5 小时限额（部分 Ultra）
  noteUpgradePaths(acct, h('upgrade-paths'));   // 额度吃紧时才带：不含 upgrade_plan = 已是最高档（Ultra）
}

// 会话 -> 它的 CLI 自己带的凭据（每个请求的 Authorization 都是它，转发时才换掉）。claude-side-login.mjs 据此让一个会话始终带同一份。
const cliTokenBySid = new Map();
function noteCliToken(sid, token) {
  if (!sid || !token) return;
  cliTokenBySid.delete(sid);
  cliTokenBySid.set(sid, token);
  if (cliTokenBySid.size > 500) cliTokenBySid.delete(cliTokenBySid.keys().next().value);
}
export function sessionCliToken(sid) { return (sid && cliTokenBySid.get(sid)) || ''; }

// 429 是不是「额度被拒」（换号有用），而不是瞬时限流（CLI 自己退避重试就行）。
function quotaRejected(headers, text) {
  return headers.get('anthropic-ratelimit-unified-status') === 'rejected' || /credits_required/.test(text || '');
}
// 上游说「这份凭据、这个账号不行了」的几种原话（官方程序也按开头这几个字分类）
const DEAD = /^(OAuth (access )?token has (been revoked|expired)|OAuth access token is invalid|Invalid bearer token|Invalid authentication credentials|Credential is invalid|(Organization|Workspace) access has been revoked|This organization has been disabled|OAuth authentication is currently not allowed for this organization|OAuth token application has been deactivated|Account is no longer a member of the organization|Token lacks associated (organization|account))/i;
const errorText = (text) => { try { return String(JSON.parse(text).error.message || ''); } catch { return ''; } };
/**
 * 上游拒的是不是这个号本身：{ kind, resetsAt, type }；不关号的事（瞬时限流这些）回 null。
 * lent = 进沙箱的成员发来的：请求是他能随便拼的。少带一个头也会回 401，要上游明说凭据不行了才算；要另付费的功能也会回「要额外额度」，
 * 只有 Fable 的才说明是这个号没有
 */
function refusedAcct(up, text, lent, model) {
  const auth = lent ? (up.status === 401 || up.status === 403) && DEAD.test(errorText(text)) : up.status === 401;
  const kind = auth ? 'auth' : up.status === 429 && quotaRejected(up.headers, lent && familyOf(model) !== 'fable' ? '' : text) ? 'rate_limit' : '';
  return kind ? { kind, resetsAt: resetMs(up.headers), type: kind === 'auth' ? '' : (up.headers.get('anthropic-ratelimit-unified-representative-claim') || '') } : null;
}

function resetMs(headers) {
  const s = parseInt(headers.get('anthropic-ratelimit-unified-reset') || '', 10);
  return Number.isFinite(s) ? s * 1000 : 0;
}

// 请求体里给分派看的几样：思考档位高 / 这一轮带着 Workflow 工具（开了动态工作流或 Ultracode）——新任务没历史时按它估一段多大。
function hintOf(j) {
  if (!j || typeof j !== 'object') return '';
  if (Array.isArray(j.tools) && j.tools.some((t) => t && t.name === 'Workflow')) return 'wf';
  const e = String((j.output_config && j.output_config.effort) || '').toLowerCase();
  return e === 'high' || e === 'xhigh' || e === 'max' ? 'hi' : 'lo';
}

// 响应原样转给 CLI，顺路读出 usage：流式看 message_start（输入、缓存）与 message_delta（输出）两种事件行；非流式整段解析。
// 只认这两种事件行，正文增量一律跳过（不解析、不留存）。
// cut：半路断开时也报一次已经读到的（claude-usage-cut.mjs）。
function usageTap(contentType, done, { cut = false } = {}) {
  const sse = /event-stream/i.test(contentType || '');
  const dec = new TextDecoder();
  let buf = '', usage = null, size = 0, told = false;
  const meter = cut ? cutMeter() : null;
  const tell = () => { if (told) return; told = true; try { done(usage); } catch {} };
  const merge = (u) => { if (u && typeof u === 'object') usage = { ...(usage || {}), ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)) }; };
  const line = (l) => {
    meter?.line(l);
    if (!l.startsWith('data:') || !/"type":\s*"message_(start|delta)"/.test(l)) return;
    try { const j = JSON.parse(l.slice(5)); merge(j.type === 'message_start' ? j.message && j.message.usage : j.usage); } catch {}
  };
  return new Transform({
    transform(chunk, _enc, cb) {
      try {
        if (sse) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i).trimEnd()); buf = buf.slice(i + 1); }
          if (buf.length > 1 << 20) buf = '';   // 一行超过 1MB 的只会是正文增量，不要
        } else if ((size += chunk.length) <= 4 << 20) buf += dec.decode(chunk, { stream: true });
      } catch {}
      cb(null, chunk);
    },
    flush(cb) {
      try {
        if (sse) line(buf.trimEnd());
        else { const j = JSON.parse(buf); merge(j && j.usage); }
      } catch {}
      tell();
      cb();
    },
    destroy(err, cb) {
      if (meter && !told && usage) { usage = { ...usage, output_tokens: meter.output(usage.output_tokens) }; tell(); }
      cb(err);
    },
  });
}

function writeHead(res, up, { lent = false } = {}) {
  const out = {};
  // 服主的组织编号不转给成员
  up.headers.forEach((v, k) => { if (!DROP_RES.has(k) && !(lent && k === 'anthropic-organization-id')) out[k] = v; });
  res.writeHead(up.status, out);
}

function fail(res, status, message, type = 'api_error') {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

/**
 * 官方订阅会话里，这个模型名该不该转给第三方服务：回 { provider, model } 或 null（照旧去 Anthropic）。
 * claude-* 与 CLI 的别名一律不转——哪怕某个中转站也挂了同名的 Claude 型号，主循环和后台小任务也不能被拐去花别人的 Key。
 */
export function routedModel(name, owner) {
  if (!owner || typeof name !== 'string' || !name) return null;
  if (isClaudeName(name)) return null;
  return resolveSubagentModel(name, owner);
}

// 没点名的子 agent 会带着继承来的型号：服主接了自己的网关时，主循环与后台小任务的型号可以是任意名字，bridge 的注册表里没有。
// 环境变量与用户设置里配的、这个会话主循环用过的都算继承，不当成点错名。
const mainModels = new Map();   // 会话 id → Set(型号)，只记不是 Claude 名字的
function noteMainModel(sid, model) {
  if (!sid || !model || isClaudeName(model)) return;
  const set = mainModels.get(sid) || new Set();
  mainModels.delete(sid);
  mainModels.set(sid, set);
  if (set.size < 20) set.add(model);
  if (mainModels.size > 500) mainModels.delete(mainModels.keys().next().value);
}
const inherited = (sid, model, owner) => !!mainModels.get(sid)?.has(model) || isEnvModel(model, envModels(process.env), owner === HOST_OWNER);

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade']);

// 整个请求交给自定义 API 代理（同进程、127.0.0.1，用 http.request 直连，不吃全局出站代理）。
// 地址按会话的 owner 拼（不是服务的 owner）：成员用管理员共享的服务时也只拿得到自己的令牌，规则同 providerEngineEnv。
async function toProvider(req, res, hit, owner, path, body, signal) {
  const root = await providersProxyBase(owner);
  const target = new URL(`${root}/p/${hit.provider.id}/-/${encodeURIComponent(hit.model.id)}${path}`);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k) && v != null) headers[k] = Array.isArray(v) ? v.join(', ') : v;
  if (body.length) headers['content-length'] = String(body.length);
  if (DEBUG) console.log(`[claude-upstream] ${req.method} ${path.split('?')[0]} ${hit.model.id} → 第三方 ${hit.provider.name}`);
  await new Promise((resolve) => {
    const up = http.request(target, { method: req.method, headers }, (r) => {
      const out = {};
      for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k) && v != null) out[k] = v;
      res.writeHead(r.statusCode || 502, out);
      pipeline(r, res).catch(() => {}).finally(resolve);
    });
    up.on('error', (e) => { if (!signal.aborted) fail(res, 502, 'bridge 上游代理转不到自定义 API 代理：' + ((e && e.message) || e)); resolve(); });
    signal.addEventListener('abort', () => { up.destroy(); resolve(); }, { once: true });
    up.end(body.length ? body : undefined);
  });
}

// 成员的会话 id 与别人的分开记：这个头是他沙箱里的程序自己填的，写成别人的会话也只落在他自己名下，
// 碰不到别人的选号与额度记录。
export const memberSid = (member, sid) => (member && sid ? `u:${member}/${sid}` : sid || '');

// 门上（进沙箱的成员）能走的几条路。代签的只有模型请求本身：别的账号接口（资料、用量、会话）拿服主的令牌去问，等于把服主的账号信息给他
const DOOR_PATHS = /^\/(v1\/messages(\/count_tokens)?|api\/hello)(\?|$)/;
const SAY = { gone: '管理员未提供 Claude 账号', changed: '服务器的 Claude 账号已变更，请重试', foreign: '请求未携带服务器提供的凭据' };
/** 门不代签这个模型请求的原因（lease.mjs noteDoor），能代签回 null。 */
function whyNot(id, lent, headers, path) {
  if (!lent) return { why: 'gone' };
  const kind = placeholderKind(headers), block = kind === lent.kind && /^\/v1\/messages(\?|$)/.test(path) ? lentBlock(id) : null;
  return kind !== lent.kind ? { why: kind ? 'changed' : 'foreign' } : block && { why: 'quota', ...block };
}

// keepKey：服主不向成员提供订阅时，他们的 CLI 只为派第三方子 agent 走这里，凭据用自己带来的 API Key，不选号。另用一把键，改地址也换不到号池去
async function handle(req, res, key, keepKey) {
  const url = req.url || '', k = [key, keepKey].find((x) => url.startsWith(`/${x}/`));
  if (!k) { res.writeHead(404); res.end(); return; }
  await relay(req, res, url.slice(k.length + 1), null, k === keepKey);
}

/**
 * 从门进来的（进沙箱的成员）。rest = '/shared/…' 用服主的、由这里代签；'/own/…' 用他自己的，凭据原样不动，
 * 只在他的子 agent 要派第三方模型时才走这里分拣。sharedAuth(成员) → 服主那份认证 { kind, secret, base }，onLent(用量) 记账（member-accounts 注册）。
 * 代签只换凭据：手里的占位凭据和服主那份不是同一种，就拒掉，由那一轮换个进程重来（placeholder.mjs）。回 403：CLI 见了当场收场，
 * 别的状态码它会改着请求头再试几次。
 */
let sharedAuth = () => null, onLent = () => {};
const sidOf = (req) => String(req.headers['x-claude-code-session-id'] || '').slice(0, 80);
export function setSharedAuth(auth, note) { sharedAuth = auth; onLent = note; }
async function fromDoor(req, res, { id, rest }) {
  const m = /^\/(own|shared)((?:\/r\/[0-9a-f]{32})?)(\/.*)$/s.exec(rest);
  if (!m || !DOOR_PATHS.test(m[3])) { fail(res, 404, 'not found'); return; }
  let lent = null;
  if (m[1] === 'shared') {
    if (!sharedHeld(id)) { fail(res, 403, '只有正在运行的对话可以使用服务器的 Claude 账号'); return; }
    lent = sharedAuth(id);
    const no = /^\/v1\/messages/.test(m[3]) ? whyNot(id, lent, req.headers, m[3]) : null;
    if (no) {
      noteDoor(id, sidOf(req), no);
      fail(res, 403, SAY[no.why] || `${no.title}：${no.message}`);
      return;
    }
    if (placeholderKind(req.headers) !== lent?.kind) lent = null;   // 连通性探测不带凭据：原样过去，不替它加
  }
  await relay(req, res, m[2] + m[3], { id, lent });
}
registerDoor('claude', fromDoor);

// member：{ id, lent } = 从门进来的是哪个成员、用的是不是服主那份认证（null = 他自己的，凭据原样过去）；不给 = 本机的 CLI（管理员、没进沙箱的成员）
async function relay(req, res, path, member = null, keep = false) {
  // /r/<令牌>：这个 CLI 的子 agent 可以派第三方模型（令牌认不出 = 拼的，一律 404）
  let owner = null;
  const rm = /^\/r\/([0-9a-f]{32})(\/.*)$/.exec(path);
  if (rm) {
    owner = ownerOfRouteToken(rm[1]);
    if (!owner || (member && plainKey(owner) !== ownerKey('user', member.id))) { res.writeHead(404); res.end(); return; }
    path = rm[2];
  }
  const chunks = [];
  try { for await (const c of req) chunks.push(c); } catch { return; }
  let body = Buffer.concat(chunks);
  const isMessages = req.method === 'POST' && /^\/v1\/messages(\?|$)/.test(path);
  const isCount = req.method === 'POST' && /^\/v1\/messages\/count_tokens(\?|$)/.test(path);
  let model = '', hint = '';
  if (isMessages || isCount) { try { const j = JSON.parse(body.toString('utf8')); model = String(j.model || ''); if (isMessages) hint = hintOf(j); } catch {} }
  const rawSid = sidOf(req);
  const sid = memberSid(member?.id, rawSid);
  const agent = String(req.headers['x-claude-code-agent-id'] || '');
  // 工作流 agent({ model:'auto:hard' })：按性价比阶梯换成这一档首选（model-ratings.mjs）——订阅的 Claude 就改写型号与档位照旧去 Anthropic，
  // 第三方就写成 custom:<服务>:<型号> 交给下面的 routedModel 转出去。只认带 /r/<令牌> 的 CLI（这一轮系统提示里才教了 auto 写法）。
  if (owner && (isMessages || isCount) && isAutoModel(model)) {
    const t = resolveAuto(model, owner, { official: true });
    if (!t) { fail(res, 400, `bridge：「${model}」这一档没有可用的模型`); return; }
    try {
      const j = applyAutoTarget(JSON.parse(body.toString('utf8')), isCount ? { ...t, effort: '' } : t);   // count_tokens 只换型号
      if (DEBUG) console.log(`[claude-upstream] ${model} → ${j.model}${t.effort ? ' · ' + t.effort : ''}`);
      body = Buffer.from(JSON.stringify(j));
      model = j.model;
    } catch { fail(res, 400, 'bridge：请求体不是 JSON'); return; }
  }

  // 子 agent 点名的型号用不了：当场报错。发给 Anthropic 只会换回一句 404，CLI 还可能据此改用主模型
  if (owner && (isMessages || isCount)) {
    if (!agent) noteMainModel(sid, model);
    const want = checkSubagentTarget(model, { owner, background: !agent || inherited(sid, model, owner) });
    if (!want.ok) { fail(res, 400, want.message, 'invalid_request_error'); return; }
  }

  // CLI 断开（用户停止 / 进程退出）就掐掉上游请求，别让它在后台继续烧额度。
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });

  const hit = owner && (isMessages || isCount) ? routedModel(model, owner) : null;
  if (hit) { await toProvider(req, res, hit, owner, path, body, ac.signal); return; }

  // 号池不经代理选号时（只为第三方子 agent 走这里）：不选号、不换号，沿用 CLI 自己的凭证
  // 从门进来、用服主的：CLI 手里只有占位凭据，不管号池开没开路由都由这里换。服主给的是 API Key 时与号池无关
  const lent = member?.lent || null, own = keep || (!!member && !lent);
  const pooled = !own && (!lent || lent.kind === 'oauth');
  const seam = pooled && proxyRouting();
  if (isMessages && seam) {
    noteCliToken(sid, String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    const sw = await leaveIfBlocked(model);   // 智能分派开着时它什么都不做（按任务选号在下面）
    if (sw) upstreamEvents.emit('switch', sw);
  }

  for (let switches = 0; ; ) {
    const cliTok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    // 智能分派：这个请求归哪个任务、该用哪个号；count_tokens 这类旁路跟会话主线程同号
    const picked = seam && isMessages ? dispatchPick({ sid, agent, model, hint }) : null;
    if (picked && picked.entry && picked.entry.kind !== 'place' && picked.entry.kind !== 'sub') upstreamEvents.emit('switch', { ...picked.entry, model, sid });
    const task = picked ? picked.task : null;
    const acct = !pooled ? '' : !seam ? (accountIdForToken(cliTok) || activeAccountId())
      : picked ? picked.acct : (dispatchBound(sid) || activeAccountId());
    const token = ((seam || (lent && pooled)) && tokenOf(acct)) || lent?.secret || '';
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k) && v != null) headers[k] = Array.isArray(v) ? v.join(', ') : v;
    // 只换凭据，CLI 带来的别的头一概不动；没有可换的就沿用 CLI 自己的
    if (token && lent?.kind === 'key') headers['x-api-key'] = token;
    else if (token) headers.authorization = 'Bearer ' + token;
    else for (const k of ['authorization', 'x-api-key']) if (req.headers[k]) headers[k] = req.headers[k];
    let up;
    dispatchBegin(task);
    try {
      // 走不带保温的那一层出口：这个代理只转发 CLI 自己发出的请求，bridge 不另发（保温心跳是 bridge 自己发的请求，不能挂在这条路上）；
      // 连接池的空闲保留照常生效。失败照旧回 502 让 CLI 自己重试。
      const plain = plainDispatcher();
      // 没换凭据的本机 CLI 带的是服主那个网关的凭据：还去那个网关，不能发给官方
      const gate = !token && !member && (req.headers['x-api-key'] || (cliTok && cliTok === process.env.ANTHROPIC_AUTH_TOKEN)) ? process.env.ANTHROPIC_BASE_URL : '';
      up = await fetch((lent?.base || gate || UPSTREAM).replace(/\/+$/, '') + path, { method: req.method, headers, body: body.length ? body : undefined, signal: ac.signal, redirect: 'manual', ...(plain ? { dispatcher: plain } : {}) });
    } catch (e) {
      dispatchEnd(task);
      if (!ac.signal.aborted) fail(res, 502, 'bridge 上游代理连不上 Anthropic：' + ((e && e.cause && e.cause.code) || (e && e.message) || e));
      return;
    }
    if (seam || (lent && acct)) noteServed(sid, acct);
    if (acct) noteHeaders(up.headers, acct);
    if (DEBUG) console.log(`[claude-upstream] ${req.method} ${path.split('?')[0]} ${model || '-'} via ${acct} → ${up.status}`);
    // 智能分派：被拒的号记冷却、这个任务的这一段算结束——开着无缝换号就当场换号重发（下一圈 dispatchPick 会给它换号），
    // 没开就把 429 交回 CLI，这一轮停下，由轮级重试重发 / 续跑
    if (task && isMessages && (up.status === 429 || up.status === 401) && seam) {
      const text = await up.text().catch(() => '');
      dispatchEnd(task);
      const no = refusedAcct(up, text, lent, model);
      if (no) {
        if (lent) noteDoor(member.id, rawSid, { acct, ...no });
        await noteLimitHit(acct, { ...no, model });
        dispatchLimitHit(task);
        if (seamlessActive() && switches < MAX_SWITCHES) { switches++; console.log(`[claude-upstream] ${up.status} on ${acct} → re-pick for ${sid.slice(0, 8)}`); continue; }
      }
      writeHead(res, up, { lent });
      res.end(text);
      return;
    }
    const retry = seamlessActive() && switches < MAX_SWITCHES && (up.status === 429 || up.status === 401);
    if (isMessages && pooled && (retry || (lent && (up.status === 429 || up.status === 401 || up.status === 403)))) {
      const text = await up.text().catch(() => '');
      dispatchEnd(task);
      const no = refusedAcct(up, text, lent, model);
      if (no && lent) noteDoor(member.id, rawSid, { acct, ...no });
      if (no && retry) {
        const sw = await noteLimitHit(acct, { ...no, model });
        if (sw && activeAccountId() !== acct) {
          console.log(`[claude-upstream] ${up.status} on ${sw.fromLabel} → retry on ${sw.toLabel}`);
          // already：并发的另一个请求刚替我们换过了——提示它已经发过，别弹两次。
          if (!sw.already) upstreamEvents.emit('switch', sw);
          switches++;
          continue;
        }
      }
      writeHead(res, up, { lent });
      res.end(text);
      return;
    }
    writeHead(res, up, { lent });
    if (!up.body) { dispatchEnd(task); res.end(); return; }
    try {
      if ((seam || lent) && isMessages && up.ok) await pipeline(Readable.fromWeb(up.body), usageTap(up.headers.get('content-type'), (u) => { if (seam) dispatchUsage(task, acct, model, u); if (lent) onLent({ member: member.id, sid: rawSid, acct, model, usage: u }); }, { cut: !!lent }), res);
      else await pipeline(Readable.fromWeb(up.body), res);
    } catch {}   // CLI 断开 / 上游断流：两头各自收尾
    dispatchEnd(task);
    return;
  }
}

async function start() {
  const key = randomBytes(16).toString('hex'), keepKey = randomBytes(16).toString('hex');
  const srv = http.createServer((req, res) => {
    handle(req, res, key, keepKey).catch((e) => { console.error('[claude-upstream] request failed:', (e && e.message) || e); fail(res, 502, 'bridge 上游代理出错'); });
  });
  srv.requestTimeout = 0;           // 长思考的流式回答可以跑很久
  srv.keepAliveTimeout = 65_000;
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  srv.unref();
  server = srv;
  const root = `http://127.0.0.1:${srv.address().port}/`;
  baseUrl = root + key; keepUrl = root + keepKey;
  console.log(`[claude-upstream] listening on 127.0.0.1:${srv.address().port}`);
}

function ensure() {
  if (server || starting) return starting;
  starting = start().catch((e) => { console.error('[claude-upstream] start failed:', (e && e.message) || e); }).finally(() => { starting = null; });
  return starting;
}

// 启动时调一次：开关开着就把代理起好；之后开关一开就起（起了就不关，见文件头）。
export function initClaudeUpstream() {
  setEngineUpstream(engineUpstream);
  if (proxyRouting()) ensure();
  onRouterSettings(() => { if (proxyRouting()) ensure(); });
}

// claude-account.claudeEngineEnv 用：无缝换号生效、或这一轮要派第三方子 agent（route = providerRouteToken(owner)），
// 且代理已就绪 → { baseUrl, token? }，否则 null（直连，行为同以前）。只为第三方子 agent 走代理时不带 token
//（CLI 照旧用激活号，代理原样转发）。刚打开开关、代理还在起的那一轮照旧直连——要派第三方的轮先 await ensureClaudeUpstream()。
// keep = 不许动号池：成员手里是服主给的 API Key，只为派第三方子 agent 走这里。
export function engineUpstream({ route, keep = false } = {}) {
  const seam = proxyRouting() && !keep;
  if (!seam && !route) return null;
  if (!baseUrl) { ensure(); return null; }
  const url = (keep ? keepUrl : baseUrl) + (route ? `/r/${route}` : '');
  if (!seam) return { baseUrl: url };
  // 固定号挑第一个没冻结的：CLI 拿它直连的那几个账号接口（不过代理）也不该再动冻结的号
  const list = listAccountsWithTokens();
  const first = list.find((a) => a.token && !accountFrozen(a.id)) || list.find((a) => a.token);
  return { baseUrl: url, token: first ? first.token : '' };
}

/** 起好代理再返回（要派第三方子 agent 的轮在取 env 之前调，免得第一轮直连）。 */
export async function ensureClaudeUpstream() { await ensure(); return !!baseUrl; }

// 这个 env 是不是「代理逐请求选号」的走法（无缝换号 / 智能分派：一轮可能横跨几个号，额度事件记到实际服务的号名下）。
// 只为第三方子 agent 走代理的不算。
// 进沙箱的成员用服主的号：请求经门进来，同样由代理选号。
export function isUpstreamEnv(env) {
  const base = String((env && env.ANTHROPIC_BASE_URL) || '');
  return !!base && proxyRouting() && ((!!baseUrl && base.startsWith(baseUrl)) || /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{40}\/claude\/shared(\/|$)/.test(base));
}

// 最近一个推理请求实际用的号（一轮可能横跨几个号，额度事件记到它名下）。给了会话就按这个会话算——智能分派下各会话各用各的号。
/** 只按这个会话算，认不出回 ''（进沙箱的成员用它：绝不能退到别人最近用的号上）。 */
export const servedAccount = (sid) => (sid && servedBySid.get(sid)) || '';
export function lastServedAccount(sid) { return (sid && servedBySid.get(sid)) || lastServed; }

// 这个会话的额度实际花在哪个号上（用量弹层按它显示，而不是激活号）。代理逐请求选号时才有意义：
// 智能分派看任务台账里主线程绑的号（子 agent 可能被分到别的号，不算；重启后看落盘的绑定），
// 只开无缝换号就是这个会话最近一个请求用的号。不走代理 / 还没发过请求 → ''（调用方退回激活号）。
export function sessionAccount(sid) {
  if (!sid || !proxyRouting()) return '';
  return dispatchSessionAccount(sid) || servedBySid.get(sid) || '';
}

// 用量弹层的那一份（/api/status?session= 与流式 limits 帧共用）：这个会话实际在用的号的额度。
// fallback：认不出时退回的号（默认激活号；在跑的轮传本轮起跑时的号）。
// withLabel：带号名——只给管理员（号池是部署方的），号池里不止一个号才有意义；
// 代理开着却认不出这个会话的号时不报，智能分派下激活号只是兜底，报出来反而误导。
// model：输入框里现在选的模型（12-06 维护者：新对话也要直接显示「按这个模型会分到的号」）。智能分派下按会话 + 模型家族认号——
// 这个家族在本会话绑过号就是它，没绑过（新对话、刚换了模型）就预估一次落位（dispatch.preview，只读）；predicted 标出是预估。
// 自定义 API 模型不走号池，不预估。sid 可以空（新对话还没有会话 id）。
export function sessionLimitsView(sid, { fallback = '', withLabel = false, model = '' } = {}) {
  let known = '', predicted = false;
  const pv = model && !isCustomModelId(model) ? dispatchPreviewAccount(sid, model) : null;
  if (pv) { known = pv.acct; predicted = !pv.bound; }
  else if (sid) known = sessionAccount(sid);
  const account = known || fallback || activeAccountId();
  let label = '';
  if (withLabel && (known || !proxyRouting())) {
    const list = listAccounts();
    if (list.length >= 2) label = (list.find((a) => a.id === account) || {}).label || '';
  }
  return { sessionId: sid || '', account, ...(label ? { label } : {}), ...(predicted ? { predicted: true } : {}), ...(model ? { model } : {}), ...accountStatus(account) };
}
