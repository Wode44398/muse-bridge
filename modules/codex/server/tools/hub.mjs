// 工具中枢（方案第五·五节）：把 Claude 分页那套进程内 MCP 以 Codex 动态工具的形式下发、在 item/tool/call 里执行。
//
// 不另写工具：按归属轮（Codex 的 gen）现场实例化 Claude 同款进程内 MCP（@bridge/core/mcp/*-tools.mjs、扩展的 moduleClaudeMcp、
// 插件工具），经 InMemoryTransport 调用——行为、参数表、与侧边工作区共用的池键都和 Claude 那边一样。
// 和 agy 的中枢不同：不起 stdio 代理子进程，没有单次调用时长上限、没有清单 token 预算，清单整份原样给（Codex 自己按命名空间呈现）。
//
// 命名：一组一个命名空间——bridge 组叫 bridge（manual / call），其余 bridge_<Claude 的服务键>（bridge_browser.browser、
// bridge_media.generate_image、bridge_device.act…），组内工具名与参数表原样。mcp__* 是 Codex 保留的命名空间。
//
// 冻结：清单在 thread/start 时定死（resume、fork 都沿用），所以下发的是这个身份在这台服务器上可能用到的全集；
// 开关、在线、设备有无都在每次调用时现判（available / callable），用不了回一句原因，不靠改清单。
//
// 组的写法（groups/ 下一组一个文件，这里只登记）：
//   key（Claude 的服务键）/ description（命名空间说明）/ available(ctx) / build({ ctx, getGen, cwd }) → 进程内 MCP（.instance）；
//   build 另收 callId（这次调用的条目号）与 turnOver（派它的那一轮一结束就触发，不管怎么结束的）；verbatim：结果是别的模型写的话，不改口；timeoutMs：单次调用的上限。
//   可选 callable(ctx, gen, tool, args) → '' 或调不了的原因；readOnly(ctx, gen, tool) → 组自己声明的只读（插件工具）；
//   mustAsk(ctx, gen, tool, args) → 真值时这次调用一定先问用户（不给「始终允许」，策略 never 也问）：true = 协作空间的「先问我」，
//                                   'consent' = 要用户本人同意的调用（这张卡只许用户答，agent 列不出也答不了，见 pending-cards.mjs）。
//   cardDetail?(tool, args) → { detail, fields }   用户同意卡上的摘要：要紧的字段排最前（原始参数里可以塞别的键把它挤出截断范围）。

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as approvals from '../approvals/index.mjs';
import { genEmit } from '@bridge/core/runtime/gen.mjs';
import { hubAutoAllow } from './approval.mjs';
import { codexWording, rewordResult, namespaceOf } from './wording.mjs';
import { instructionParts } from './prompt.mjs';
import { buildTurnContext } from './context.mjs';
import { runTurnStart, runTurnEnd, runUserTurn } from './turn-hooks.mjs';
import { relayTurn } from './deliver.mjs';
import { BASIC_GROUPS } from './groups/basic.mjs';
import { moduleGroups } from './groups/modules.mjs';
import { SESSIONS_GROUP } from './groups/sessions.mjs';
import { PHONE_FILES_GROUP, PHONE_CONTROL_GROUP } from './groups/phone.mjs';
import { PR_GROUP } from './groups/pr.mjs';
import { PROJECT_GROUP } from './groups/project.mjs';
import { PLUGINS_GROUP } from './groups/plugins.mjs';
import { AGENTS_GROUP } from './groups/agents.mjs';

/** sidecar 里记的工具形态：线程建时带了中枢的动态工具。 */
export const TOOLING = 'hub1';
// 同上，另带外部子智能体的工具（groups/agents.mjs）：没有它的老线程，调用策略不能指派模型中心的型号
const WITH_AGENTS = 'hub2';
export const isHub = (form) => form === TOOLING || form === WITH_AGENTS;
export const hasExtAgents = (form) => form === WITH_AGENTS;

export const HUB_GROUPS = Object.freeze([
  ...BASIC_GROUPS, SESSIONS_GROUP, PHONE_FILES_GROUP, PHONE_CONTROL_GROUP, PR_GROUP, PROJECT_GROUP, PLUGINS_GROUP, AGENTS_GROUP,
]);
const STATIC_KEYS = new Set(HUB_GROUPS.map((g) => g.key));

const NS_RE = /^bridge(?:_[A-Za-z0-9_-]{1,40})?$/;
/** 这个命名空间归不归中枢管（bridge 或 bridge_*）。 */
export const isHubNamespace = (ns) => typeof ns === 'string' && NS_RE.test(ns);

/** 这个身份眼下的全部组（内置 + 扩展给的），不看开关。 */
export function allGroups(ctx) {
  return [...HUB_GROUPS, ...moduleGroups(ctx).filter((g) => !STATIC_KEYS.has(g.key))];
}

const isOn = (group, ctx) => { try { return !!group.available(ctx); } catch { return false; } };

/** 这个身份眼下能用的组。 */
export function enabledGroups(ctx) {
  return allGroups(ctx).filter((g) => isOn(g, ctx));
}

function groupOfNamespace(ctx, ns) {
  return allGroups(ctx).find((g) => namespaceOf(g.key) === ns) || null;
}

/** 这个身份的新会话用不用中枢（登录身份都用；BRIDGE_CODEX_HUB=0 退回老的两个 stdio MCP）。 */
export function enabledFor(ctx) {
  if (process.env.BRIDGE_CODEX_HUB === '0') return false;
  return ctx?.kind === 'admin' || ctx?.kind === 'user';
}

async function withClient(sdkServer, fn) {
  if (!sdkServer || !sdkServer.instance) throw new Error('这一组的工具服务没建起来');
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await sdkServer.instance.connect(serverT);
  const client = new Client({ name: 'codex-hub', version: '1.0.0' });
  try {
    await client.connect(clientT);
    return await fn(client);
  } finally {
    try { await client.close(); } catch {}
    try { await sdkServer.instance.close(); } catch {}
  }
}

// 清单缓存：参数表是静态的；bridge.call 的说明里列了操作目录（插件开关会改），只缓存一分钟
const LIST_TTL_MS = 60_000;
const listCache = new Map();   // `${ctx.key}|${group.key}` → { at, tools }
async function listGroupTools(group, ctx, cwd) {
  const ck = `${ctx.key}|${group.key}`;
  const hit = listCache.get(ck);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.tools;
  const tools = await withClient(group.build({ ctx, getGen: () => null, cwd }), async (c) => (await c.listTools()).tools || []);
  listCache.set(ck, { at: Date.now(), tools });
  return tools;
}

// 参数表：去掉顶层 $schema（Responses 的函数参数不需要），说明文字过一遍改口
function cleanSchema(schema) {
  const walk = (o) => {
    if (Array.isArray(o)) return o.map(walk);
    if (!o || typeof o !== 'object') return o;
    const r = {};
    for (const [k, v] of Object.entries(o)) {
      if (k === 'description' && typeof v === 'string') r[k] = codexWording(v);
      else if (k === 'properties' && v && typeof v === 'object') r[k] = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, walk(pv)]));
      else r[k] = walk(v);
    }
    return r;
  };
  const { $schema, ...rest } = schema && typeof schema === 'object' ? schema : {};
  const out = walk(rest);
  if (!out.type) out.type = 'object';
  if (out.type === 'object' && !out.properties) out.properties = {};
  return out;
}

/** 一组的动态工具（命名空间形状）；这组一个工具都没有返回 null。 */
export async function namespaceSpec(group, ctx, cwd) {
  const tools = await listGroupTools(group, ctx, cwd);
  if (!tools.length) return null;
  return {
    type: 'namespace',
    name: namespaceOf(group.key),
    description: group.description || group.key,
    tools: tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: codexWording(t.description || t.name),
      inputSchema: cleanSchema(t.inputSchema),
    })),
  };
}

/** 新线程的动态工具与说明（parts：[段名, 文字]，见 prompt.mjs）。viaHub：跑在模型中心的线程自己就派得了模型中心的型号，不带那一组。 */
export async function threadSpec(ctx, { cwd = '', viaHub = false } = {}) {
  const dynamicTools = [];
  const keys = [];
  for (const group of enabledGroups(ctx)) {
    if (viaHub && group === AGENTS_GROUP) continue;
    try {
      const spec = await namespaceSpec(group, ctx, cwd || ctx?.cwd || '');
      if (!spec) continue;
      dynamicTools.push(spec);
      keys.push(group.key);
    } catch (e) {
      console.error(`[codex-hub] 列出 ${group.key} 组工具失败：`, e?.message || e);
    }
  }
  const parts = instructionParts(ctx, keys, { cwd: cwd || ctx?.cwd || '' });
  return { dynamicTools, parts, instructions: parts.map(([, text]) => text).join('\n'), tooling: keys.includes(AGENTS_GROUP.key) ? WITH_AGENTS : TOOLING };
}

/** resume 时重给的说明（动态工具不重给；按眼下能用的组拼，与冻结的清单可能略有出入）。 */
export function threadInstructionParts(ctx, { cwd = '' } = {}) {
  return instructionParts(ctx, enabledGroups(ctx).map((g) => g.key), { cwd: cwd || ctx?.cwd || '' });
}

// —— 结果转换 ——
const MAX_TEXT = 200_000;
/** MCP CallToolResult → Codex 的 { contentItems, success }：text→inputText，image→inputImage（data URL），其余转成文本。 */
export function toToolResponse(result, { verbatim = false } = {}) {
  const items = [];
  const r = (verbatim ? result : rewordResult(result)) || {};
  for (const c of Array.isArray(r.content) ? r.content : []) {
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'text') items.push({ type: 'inputText', text: String(c.text ?? '').slice(0, MAX_TEXT) });
    else if (c.type === 'image' && c.data) items.push({ type: 'inputImage', imageUrl: `data:${c.mimeType || 'image/png'};base64,${c.data}` });
    else if (c.type === 'resource' && c.resource) items.push({ type: 'inputText', text: typeof c.resource.text === 'string' ? c.resource.text.slice(0, MAX_TEXT) : `[资源] ${c.resource.uri || ''}` });
    else if (c.type === 'resource_link') items.push({ type: 'inputText', text: `[链接] ${c.name || ''} ${c.uri || ''}`.trim() });
    else if (c.type === 'audio') items.push({ type: 'inputText', text: '[音频内容，已省略]' });
    else items.push({ type: 'inputText', text: JSON.stringify(c).slice(0, 4000) });
  }
  if (!items.some((x) => x.type === 'inputText') && r.structuredContent) items.push({ type: 'inputText', text: JSON.stringify(r.structuredContent).slice(0, MAX_TEXT) });
  if (!items.length) items.push({ type: 'inputText', text: r.isError ? '（工具出错，无详细信息）' : '（完成，没有输出）' });
  return { contentItems: items, success: !r.isError };
}

const fail = (text) => ({ result: { contentItems: [{ type: 'inputText', text }], success: false } });

// 这一轮能不能调：必须是在跑、属本身份、就是这条线程（与这一轮）的那个 gen
export function checkCaller(ctx, gen, params) {
  if (!gen) return '这次工具调用对不上 bridge 这边在跑的一轮（可能这一轮已经结束），没有执行。';
  if (gen.ctxKey && ctx?.key && gen.ctxKey !== ctx.key) return '这次工具调用不属于当前身份，没有执行。';
  if (!params?.threadId || gen.sessionId !== params.threadId) return '这次工具调用来自别的会话，没有执行。';
  if (gen.done || gen.abort?.signal?.aborted) return '这一轮已经结束或被停止，没有执行。';
  if (params.turnId && gen.turnId && params.turnId !== gen.turnId) return '这次工具调用来自已经结束的一轮，没有执行。';
  return '';
}

function summarize(args) {
  try { const s = JSON.stringify(args ?? {}); return s.length > 600 ? s.slice(0, 600) + '…' : s; } catch { return ''; }
}

/** item/tool/call 处理器：不是中枢的调用返回 undefined，交给下一级（安全默认回错误）。 */
export function callHandler(ctx, getGen) {
  return async (req, client) => {
    if (req?.method !== 'item/tool/call') return undefined;
    const params = req.params || {};
    const ns = params.namespace;
    if (!isHubNamespace(ns)) return undefined;
    const tool = String(params.tool || '');
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const gen = getGen ? getGen() : null;
    const bad = checkCaller(ctx, gen, params);
    if (bad) return fail(bad);
    const group = groupOfNamespace(ctx, ns);
    if (!group) return fail(`没有 ${ns} 这组 bridge 工具。`);
    if (!isOn(group, ctx)) return fail(`${ns}.${tool} 现在用不了：对应的功能没开（在 设置 › 管理插件 或 Codex 的设置里关了），或这个身份没有这项能力。`);
    let why = '';
    try { why = group.callable ? String(group.callable(ctx, gen, tool, args) || '') : ''; } catch (e) { why = String(e?.message || e); }
    if (why) return fail(`${ns}.${tool} 现在用不了：${why}`);

    const signal = gen.abort?.signal || null;
    let declaredReadOnly = false;
    try { declaredReadOnly = !!group.readOnly?.(ctx, gen, tool); } catch {}
    // 「先问我」（协作空间的 askFirst，组自己判 mustAsk）：免卡的工具也弹卡，不给「始终允许」、不认以前的「始终允许」、
    // 会话策略 never 也照问。协作空间外 mustAsk 恒为假，老行为不变
    let ask = false;
    try { ask = typeof group.mustAsk === 'function' ? group.mustAsk(ctx, gen, tool, args) : false; } catch { ask = false; }
    const userOnly = ask === 'consent';
    const mustAsk = ask === true || userOnly;
    let card = null;
    if (userOnly && typeof group.cardDetail === 'function') { try { card = group.cardDetail(tool, args) || null; } catch { card = null; } }
    // 「始终允许」由审批桥按会话记（同一会话里同一个 命名空间.工具 以后不再弹卡）
    if (mustAsk || !hubAutoAllow(ns, tool, args, { declaredReadOnly })) {
      let verdict = 'deny';
      try {
        verdict = await approvals.askTool(ctx, { getGen: () => gen, send: (ev) => genEmit(gen, ev), signal }, {
          namespace: ns, tool, args, title: `${ns}.${tool}`, detail: card?.detail || summarize(args),
          ...(Array.isArray(card?.fields) ? { fields: card.fields } : {}),
          // 卡片随 Codex 了结这次调用一起收掉、那条工具行标成被拒（审批桥按这两个认）
          requestId: req.id, callId: params.callId || '',
          ...(mustAsk ? { strict: true } : {}),
          ...(userOnly ? { userOnly: true } : {}),
        });
      } catch { verdict = 'deny'; }
      if (verdict !== 'once' && verdict !== 'always') {
        return fail(verdict === 'cancelled' ? `${ns}.${tool} 没有执行：审批被取消（这一轮可能已停止）。` : `用户没有批准这次 ${ns}.${tool} 调用，没有执行。换个做法，或先在对话里问用户。`);
      }
    }

    try {
      const result = await withClient(group.build({ ctx, getGen: () => gen, cwd: gen.cwd || ctx?.cwd || '', callId: params.callId || '', turnOver: client?.turns?.get(params.threadId)?.over.signal || null }), (c) => c.callTool(
        { name: tool, arguments: args },
        undefined,
        // Codex 那头挂着不回不会超时：放宽到 2 小时，真正的上限由各工具自己掐；停止这一轮时随 signal 取消
        { timeout: group.timeoutMs || 2 * 60 * 60_000, resetTimeoutOnProgress: true, ...(signal ? { signal } : {}) },
      ));
      return { result: toToolResponse(result, { verbatim: group.verbatim }) };
    } catch (e) {
      if (signal?.aborted) return fail('这一轮已停止，工具调用已取消。');
      return fail(`${ns}.${tool} 出错：${codexWording(String(e?.message || e)).slice(0, 2000)}`);
    }
  };
}

/** 逐轮上下文（turn/start 的 additionalContext）。 */
export function turnContext(ctx, gen) {
  try { return buildTurnContext(ctx, gen, new Set(enabledGroups(ctx).map((g) => g.key))); } catch { return null; }
}

/** 一轮开跑 / 收尾：各组登记的钩子（会话协作、拉取请求、电脑连接）。 */
// relay：bridge 转来的消息开的轮，或 Codex 自己续跑、被认领的轮（gen.family.origin.kind === 'auto'）——都不算真人发话
export function turnStarted(ctx, gen) { runTurnStart(ctx, gen, { relay: relayTurn(gen) || gen?.family?.origin?.kind === 'auto' }); }
export function turnEnded(ctx, gen, info = {}) { runTurnEnd(ctx, gen, info); }
/** 认领的轮后来认出是用户排队的那条（D9）：补一次真人发话（只调登记了 onCodexUserTurn 的组）。 */
export function userTurn(ctx, gen) { runUserTurn(ctx, gen); }

export function _clearHubCacheForTest() { listCache.clear(); }
