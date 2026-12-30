// 插件给 Claude 的贡献：工具、系统提示段、现成 MCP server。
//
// 插件经 ctx.claude.tool / prompt / mcp 登记到扩展槽 CLAUDE_SLOT；Claude 每轮开跑（claude.mjs 主聊天、定时任务）时调
// pluginClaudeTurn(turn) 现算这一轮该挂什么：
//   · 同一个插件的工具合成一个进程内 MCP server，键名 = 插件 id（撞了内置保留名就改成 plugin-<id>），
//     模型看到的工具名是 mcp__<键名>__<工具名>；
//   · 参数写法与 agent 接口操作同一套简写，这里转成 SDK 要的 zod schema——插件作者不用碰 zod / MCP SDK；
//   · access:'read' 的工具进 allowedTools（同内嵌图表：纯读不弹审批卡）；其余照会话的权限模式审批；
//   · sig 进常驻 CLI 的签名（工具集在 CLI 起来时就定了）：插件开关 / 重载 / 改了工具后，停放的 CLI 不会被错用。
//
// turn：{ kind: 'chat' | 'routine' | 'plugin', ctx（身份上下文）, snap, getGen?, fromPhone?, source?, message?, sessionId? }
// ctx.chat.run({ tools }) 只在那一轮可用的工具经 pluginClaudeTurn 的第二个参数并进来（无头执行器传）。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { kernel } from './state.mjs';
import { userOnlyOn } from '../runtime/user-only.mjs';

export const CLAUDE_SLOT = 'claude.tools';
// 插件工具 / 提示能声明给哪些 agent（spec.agents）。模型服务另有一张表（runtime/model-services.mjs MODEL_AGENTS）：
// Antigravity 用不了插件提供的模型，但能经 bridge 的工具服务调插件工具（modules/agy 的工具中枢）；Codex 同理（modules/codex 的工具中枢）。
export const TOOL_AGENTS = Object.freeze(['claude', 'dimensio', 'agy', 'codex']);

// 内置 MCP 的键名（claude.mjs 与扩展中心连接器在用），插件 id 撞上就加前缀。
const RESERVED = new Set(['media', 'phone', 'phoneControl', 'browser', 'terminal', 'workspace', 'bridge', 'sessions',
  'pr', 'visualize', 'device', 'edge', 'claude-in-chrome', 'antigravity']);
// 接管内置功能的插件（清单 replaces，四期）：工具服务用被接管那项的键名（mcp__browser__* 照旧），老会话、提示词不用改
const BUILTIN_KEYS = { browser: 'browser', terminal: 'terminal', 'workspace-tools': 'workspace', 'session-tools': 'sessions', pr: 'pr',
  visualize: 'visualize', devices: 'device', 'phone-control': 'phoneControl', 'phone-files': 'phone', 'agent-api': 'bridge', edge: 'claude-in-chrome' };
export const serverKeyOf = (id) => {
  const rep = kernel.started ? kernel.rawRecord(id)?.replaces || [] : [];
  for (const t of rep) if (BUILTIN_KEYS[t] && kernel.isActive(id) && !kernel.isActive(t)) return BUILTIN_KEYS[t];
  return RESERVED.has(id) ? 'plugin-' + id : id;
};

const TOOL_NAME = /^[A-Za-z0-9_-]{1,48}$/;

function zodOf(spec) {
  let t;
  switch (spec.type) {
    case 'string':
      if (Array.isArray(spec.enum) && spec.enum.length && spec.enum.every((e) => typeof e === 'string')) t = z.enum(spec.enum);
      else { t = z.string(); if (spec.max != null) t = t.max(spec.max); }
      break;
    case 'integer': t = z.number().int(); if (spec.min != null) t = t.min(spec.min); if (spec.max != null) t = t.max(spec.max); break;
    case 'number': t = z.number(); if (spec.min != null) t = t.min(spec.min); if (spec.max != null) t = t.max(spec.max); break;
    case 'boolean': t = z.boolean(); break;
    case 'array': t = z.array(z.any()); break;
    case 'object': t = z.record(z.string(), z.any()); break;
    default: t = z.any();
  }
  const desc = [spec.desc || '', spec.default !== undefined ? `（默认 ${JSON.stringify(spec.default)}）` : ''].join('');
  if (desc) t = t.describe(desc);
  return spec.required ? t : t.optional();
}

export function shapeOf(params) {
  const shape = {};
  for (const [k, s] of Object.entries(params || {})) shape[k] = zodOf(s || {});
  return shape;
}

export function withDefaults(params, args) {
  const out = { ...(args || {}) };
  for (const [k, s] of Object.entries(params || {})) if (out[k] === undefined && s && s.default !== undefined) out[k] = s.default;
  return out;
}

// 工具结果卡片（四期，工具 spec 写 render:'card'）：handler 回 { card: { title, subtitle?, fields?, image?, link?, markdown? }, text? }。
// 模型看到 text（没给就是卡片的文字摘要）；卡片 JSON 放在第二段、以 CARD_MARK 开头，前端认出来就画成卡片、不显示这段原文。
import { CARD_MARK } from './tool-card.mjs';
export { CARD_MARK };
function cardSummary(c) {
  const lines = [c.title, c.subtitle, ...(Array.isArray(c.fields) ? c.fields.map((f) => `${f?.label ?? ''}：${f?.value ?? ''}`) : []), c.markdown, c.link?.url || c.link].filter((x) => x != null && String(x).trim());
  return lines.join('\n').slice(0, 4000) || '完成';
}
export function cleanCard(c) {
  if (!c || typeof c !== 'object') return null;
  const str = (v, n) => (v == null ? '' : String(v).slice(0, n));
  const url = (v) => (typeof v === 'string' && /^(https?:\/\/|\/)/i.test(v) ? v.slice(0, 2000) : '');
  return {
    title: str(c.title, 200), subtitle: str(c.subtitle, 300),
    fields: (Array.isArray(c.fields) ? c.fields : []).slice(0, 20).map((f) => ({ label: str(f?.label, 60), value: str(f?.value, 400) })),
    image: url(c.image), markdown: str(c.markdown, 4000),
    link: c.link ? { url: url(typeof c.link === 'string' ? c.link : c.link.url), label: str(typeof c.link === 'string' ? '' : c.link.label, 60) } : null,
    tone: ['ok', 'warn', 'error', 'info'].includes(c.tone) ? c.tone : '',
  };
}

export function toResult(v) {
  if (v && typeof v === 'object' && Array.isArray(v.content)) return v;
  if (v && typeof v === 'object' && v.card && typeof v.card === 'object') {
    const card = cleanCard(v.card);
    const text = typeof v.text === 'string' && v.text ? v.text : cardSummary(card);
    return { content: [{ type: 'text', text }, { type: 'text', text: CARD_MARK + JSON.stringify(card) }] };
  }
  const text = typeof v === 'string' ? v : v === undefined ? '完成' : JSON.stringify(v, null, 2);
  return { content: [{ type: 'text', text }] };
}

// 这一轮给不给：who 'host' = 服务器主机本人非沙箱会话；'members' = 再加登录成员；
// 'all' = 再加插件沙箱（ctx.sandbox 跑的轮，四期起）；分享页一律不给。
const isPluginSandbox = (c) => c.kind === 'snap' && String(c.snap?.token || '').startsWith('plugin-');
export function audienceOk(who, turn) {
  const c = turn.ctx || {};
  if (who === 'all' && !turn.snap && isPluginSandbox(c)) return true;
  if (turn.snap || c.kind === 'snap' || c.kind === 'share') return false;
  if (who === 'members' || who === 'all') return c.kind === 'admin' || c.kind === 'user';
  return c.kind === 'admin' && !c.sandbox;
}

/** 这一轮里声明给某个非 Claude agent（dimensio / agy / codex）的插件工具与说明：{ tools: [{ owner, spec }], prompts: [文本] }。 */
export function agentContributions(agent, turn) {
  const out = { tools: [], prompts: [] };
  if (!kernel.started) return out;
  for (const { item, owner } of kernel.slot(CLAUDE_SLOT).entries()) {
    try {
      if (item.kind === 'tool' && Array.isArray(item.spec.agents) && item.spec.agents.includes(agent)) {
        checkTool(item.spec);
        if (!audienceOk(item.spec.who || 'host', turn)) continue;
        if (typeof item.spec.when === 'function' && !item.spec.when(turn)) continue;
        out.tools.push({ owner, spec: item.spec });
      } else if (item.kind === 'prompt' && Array.isArray(item.agents) && item.agents.includes(agent)) {
        if (!audienceOk(item.who, turn)) continue;
        const t = typeof item.text === 'function' ? item.text(turn) : item.text;
        if (t && String(t).trim()) out.prompts.push(String(t).trim());
      }
    } catch (e) { console.error('[plugins] ' + owner + ' 给 ' + agent + ' 的贡献出错（跳过）：', e?.message || e); }
  }
  return out;
}

export function checkTool(spec) {
  if (!spec || !TOOL_NAME.test(spec.name || '')) throw new Error('工具名只能用字母、数字、下划线、连字符（≤48 字）：' + (spec && spec.name));
  if (typeof spec.handler !== 'function') throw new Error('工具 ' + spec.name + ' 缺 handler(args, turn)');
}
const check = checkTool;

// runTools：ctx.chat.run({ tools }) 带来的「只在这一轮可用」的工具 { owner, tools }——不看 who / when（插件自己发起的这一轮，
// 沙箱身份也给），与该插件的常驻工具合进同一个 server（模型看到的都是 mcp__<插件 id>__<名字>），同名时这一轮的优先。
// 净室轮（运行模式 / ctx.chat.run({ clean })，runtime/claude-modes.mjs）：turn.pluginScope = 只认这个插件的贡献（钩子分发同样只问它），
// 提示段一概不要（系统提示词整段由模式给）；resident:false = 它的常驻工具与 MCP 也不挂，只剩钩子和 runTools。
export function pluginClaudeTurn(turn, runTools = null, { resident = true } = {}) {
  const empty = { mcpServers: {}, prompt: '', allowedTools: [], sig: [] };
  const extra = runTools && Array.isArray(runTools.tools) && runTools.tools.length ? runTools : null;
  if (!kernel.started && !extra) return empty;
  const scope = turn.pluginScope || null;
  const entries = (kernel.started ? kernel.slot(CLAUDE_SLOT).entries() : []).filter(({ owner }) => !scope || owner === scope);
  if (!entries.length && !extra) return empty;
  const byOwner = new Map();   // 插件 id → { tools: [], mcp: {} }
  const prompts = [];
  const allowed = [];
  if (extra) byOwner.set(extra.owner, { tools: extra.tools.slice(), mcp: {} });
  const hookEvents = new Map();   // 事件 → [[插件, rev, matcher]]（只为签名：分发钩子调用时现查）
  for (const { item, owner } of entries) {
    try {
      if (item.kind === 'hook') {
        if (!audienceOk(item.who, turn)) continue;
        if (!hookEvents.has(item.event)) hookEvents.set(item.event, []);
        hookEvents.get(item.event).push([owner, kernel.rawRecord(owner)?.rev || 0, String(item.matcher || '')]);
        continue;
      }
      if (scope && (item.kind === 'prompt' || (!resident && (item.kind === 'tool' || item.kind === 'mcp')))) continue;
      if (item.kind === 'tool') {
        const spec = item.spec;
        if (Array.isArray(spec.agents) && !spec.agents.includes('claude')) continue;   // 只给别的 agent 的工具
        check(spec);
        if (!audienceOk(spec.who || 'host', turn)) continue;
        if (typeof spec.when === 'function' && !spec.when(turn)) continue;
        if (!byOwner.has(owner)) byOwner.set(owner, { tools: [], mcp: {} });
        const own = byOwner.get(owner).tools;
        if (!own.some((t) => t.name === spec.name)) own.push(spec);
      } else if (item.kind === 'prompt') {
        if (Array.isArray(item.agents) && !item.agents.includes('claude')) continue;
        if (!audienceOk(item.who, turn)) continue;
        const t = typeof item.text === 'function' ? item.text(turn) : item.text;
        if (t && String(t).trim()) prompts.push(String(t).trim());
      } else if (item.kind === 'mcp') {
        if (!audienceOk(item.who, turn)) continue;
        const cfg = item.make(turn);
        if (cfg) {
          if (!byOwner.has(owner)) byOwner.set(owner, { tools: [], mcp: {} });
          byOwner.get(owner).mcp[item.name] = cfg;
        }
      }
    } catch (e) {
      console.error('[plugins] ' + owner + ' 给 Claude 的贡献出错（本轮跳过）：', e?.message || e);
    }
  }
  const mcpServers = {};
  const sig = [];
  for (const [owner, { tools, mcp }] of byOwner) {
    const key = serverKeyOf(owner);
    if (tools.length) {
      mcpServers[key] = createSdkMcpServer({
        name: key,
        version: '1.0.0',
        tools: tools.map((spec) => tool(spec.name, spec.description || spec.name, shapeOf(spec.params), async (args) => {
          try { return toResult(await spec.handler(withDefaults(spec.params, args), turn)); }
          catch (e) { return { content: [{ type: 'text', text: '发生错误：' + String(e?.message || e) }], isError: true }; }
        })),
      });
      for (const spec of tools) if (spec.access === 'read') allowed.push(`mcp__${key}__${spec.name}`);
    }
    for (const [name, cfg] of Object.entries(mcp)) mcpServers[name] = cfg;
    const rev = kernel.rawRecord(owner)?.rev || 0;
    sig.push([owner, rev, tools.map((t) => t.name + ':' + (t.access || 'write')).sort(), Object.keys(mcp).sort()]);
  }
  const hooks = {};
  for (const [event, list] of hookEvents) {
    hooks[event] = [{ hooks: [makeHookDispatcher(event, turn)] }];
    sig.push(['hook', event, list.map((x) => x.join(':')).sort()]);
  }
  return {
    mcpServers,
    prompt: prompts.length ? '\n\n' + prompts.join('\n\n') : '',
    allowedTools: allowed,
    hooks,
    sig,
  };
}

// ── 钩子、审批策略、消息改写、每轮参数（插件接口四期）─────────────────────────
// 都登记在 CLAUDE_SLOT 里（kind: hook / permission / input / options），停用时随插件撤掉。插件回调一律隔离：
// 抛错或超时 = 当它没表态（记插件日志），绝不打断这一轮。

export const HOOK_EVENTS = Object.freeze(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'SessionStart',
  'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', 'Notification']);
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
const CONTEXT_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'SessionStart', 'Stop', 'SubagentStart']);
const BLOCK_EVENTS = new Set(['UserPromptSubmit', 'Stop', 'SubagentStop', 'PostToolUse']);
const WHO = new Set(['host', 'members', 'all']);

function warnOwner(owner, msg) {
  const c = kernel.contextOf(owner);
  if (c) c.warn(msg); else console.error('[plugins] ' + owner + ' ' + msg);
}

// 带时限地跑插件回调：超时 / 抛错回 undefined（= 没表态）。signal 中止时也立刻回 undefined。
async function guarded(owner, what, fn, ms, signal) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((resolve) => {
        timer = setTimeout(() => { warnOwner(owner, `${what} 超过 ${Math.round(ms / 1000)} 秒没回，当它没表态`); resolve(undefined); }, ms);
        timer.unref?.();
        signal?.addEventListener?.('abort', () => resolve(undefined), { once: true });
      }),
    ]);
  } catch (e) {
    warnOwner(owner, `${what} 出错（当它没表态）：${String(e?.message || e).slice(0, 300)}`);
    return undefined;
  } finally { clearTimeout(timer); }
}

const msOf = (v, dflt, max) => (Number.isFinite(v) && v > 0 ? Math.min(v, max) : dflt);

/** 插件看到的这一轮：在 turn 上加 agent / owner / cwd（ctx 原样保留，和工具 handler 拿到的一致）。 */
export function publicTurn(turn) {
  const c = turn.ctx || {};
  const tok = String(c.snap?.token || '');
  const owner = tok.startsWith('plugin-') ? { kind: 'sandbox', token: tok }
    : c.kind === 'admin' ? { kind: 'admin', login: 'host' }
    : { kind: c.kind || 'user', login: c.name || String(c.user || ''), id: String(c.user || '') };
  return { ...turn, agent: 'claude', owner, cwd: c.cwd || '' };
}

function entriesOf(kind, turn, extra) {
  if (!kernel.started) return [];
  const scope = turn.pluginScope || null;   // 净室轮：只问模式所属插件（见 pluginClaudeTurn）
  return kernel.slot(CLAUDE_SLOT).entries().filter(({ item, owner }) => item.kind === kind && (!scope || owner === scope) && audienceOk(item.who, turn) && (!extra || extra(item)));
}

// matcher：工具名，'A|B' 任一，结尾 * 前缀匹配（mcp__github__*），或正则
function matcherOk(m, toolName) {
  if (!m) return true;
  if (m instanceof RegExp) return m.test(toolName || '');
  return String(m).split('|').some((x) => x === toolName || (x.endsWith('*') && String(toolName || '').startsWith(x.slice(0, -1))));
}

// 一个事件一个 SDK 钩子：调用时现查登记表，依次问各插件，结果合成一份 SDK 输出。
function makeHookDispatcher(event, turn) {
  return async (input, toolUseID, opts) => {
    const list = entriesOf('hook', turn, (it) => it.event === event && (!TOOL_EVENTS.has(event) || matcherOk(it.matcher, input?.tool_name)));
    if (!list.length) return {};
    const pt = publicTurn({ ...turn, sessionId: input?.session_id || turn.sessionId });
    let toolInput = input?.tool_input;
    const contexts = [];
    let deny = null, ask = null, allow = null, block = null;
    for (const { item, owner } of list) {
      const view = { ...input, ...(TOOL_EVENTS.has(event) ? { tool_input: toolInput } : {}), toolUseId: toolUseID || '' };
      const r = await guarded(owner, `钩子 ${event}`, () => item.fn(view, pt), msOf(item.timeout, 30_000, 10 * 60_000), opts?.signal);
      if (!r || typeof r !== 'object') continue;
      if (typeof r.context === 'string' && r.context.trim() && CONTEXT_EVENTS.has(event)) contexts.push(r.context.trim().slice(0, 8000));
      if (event === 'PreToolUse') {
        if (r.decision === 'deny' && deny == null) deny = String(r.reason || `插件「${owner}」拦下了这次调用`).slice(0, 2000);
        else if (r.decision === 'ask' && ask == null) ask = String(r.reason || '').slice(0, 2000);
        else if (r.decision === 'allow' && allow == null) allow = String(r.reason || '').slice(0, 2000);
        if (r.input && typeof r.input === 'object' && !Array.isArray(r.input)) toolInput = r.input;
      }
      if (r.block === true && BLOCK_EVENTS.has(event) && block == null) block = String(r.reason || `插件「${owner}」拦下了`).slice(0, 2000);
    }
    const out = {};
    if (block != null) { out.decision = 'block'; out.reason = block; }
    const hso = { hookEventName: event };
    if (event === 'PreToolUse') {
      if (deny != null) Object.assign(hso, { permissionDecision: 'deny', permissionDecisionReason: deny });
      else if (ask != null) Object.assign(hso, { permissionDecision: 'ask', ...(ask ? { permissionDecisionReason: ask } : {}) });
      else if (allow != null) Object.assign(hso, { permissionDecision: 'allow', ...(allow ? { permissionDecisionReason: allow } : {}) });
      if (deny == null && toolInput !== input?.tool_input) hso.updatedInput = toolInput;
    }
    if (contexts.length) hso.additionalContext = contexts.join('\n\n');
    if (Object.keys(hso).length > 1) out.hookSpecificOutput = hso;
    return out;
  };
}

/** 把插件钩子并进 SDK 的 hooks（bridge 自己的排前面：沙箱围栏先说了算）。 */
export function mergeHooks(base, extra) {
  if (!extra || !Object.keys(extra).length) return base;
  const out = { ...(base || {}) };
  for (const [ev, list] of Object.entries(extra)) out[ev] = [...(out[ev] || []), ...list];
  return out;
}

/**
 * 审批策略（ctx.claude.permission）：permissions.mjs 在沙箱复检之后、无人值守放行与审批卡之前问。
 * 回 null = 都没表态（照常走审批卡）；否则 SDK 的 { behavior, … }（多一个 by = 哪个插件；ask 可能带 userOnly）。几个插件怎么合并见 decidePermission。
 */
const permAgents = (item) => (Array.isArray(item.agents) && item.agents.length ? item.agents : ['claude']);

// planMode：这次是计划模式里的写请求。放行、拒绝、普通 ask 在那里都不生效，所以只问登记时声明过 userOnly 的——
// 别的策略问了也白问，还要让审批卡等它（转去别处等人点的能等上半小时）。
export async function pluginPermission(turn, { tool, input, mode, agentID, signal, planMode = false }) {
  const own = userOnlyOn(turn.ctx);
  if (planMode && !own) return null;
  const list = entriesOf('permission', turn, (it) => permAgents(it).includes('claude') && (!planMode || it.userOnly === true));
  if (!list.length) return null;
  const pt = publicTurn(turn);
  return decidePermission(list, pt, { tool, input, mode: mode || '', agentID: agentID || '', sessionId: turn.sessionId || null }, signal, { planMode, own });
}

/**
 * Antigravity 的审批（八期，能力名 claude.permission.agy）：agy 的 ACP 审批请求在自动放行（含完全放行）之前先问
 * agents 含 'agy' 的审批策略（modules/agy/server/plugin-permission.mjs 接线）。turn = { kind:'chat', agent:'agy', ctx, cwd, sessionId, getGen }。
 * 回值同 pluginPermission：null（都没表态）/ { behavior: 'allow' | 'deny' | 'ask', message?, by, userOnly? }。
 * agy 单次工具调用有 180 秒硬上限：策略最长等 timeoutMs（缺省 30 秒），超时当没表态。
 */
export async function agyPluginPermission(turn, { tool, input, title = '', signal, timeoutMs = 30_000 } = {}) {
  const list = entriesOf('permission', turn, (it) => permAgents(it).includes('agy'));
  if (!list.length) return null;
  const pt = { ...publicTurn(turn), agent: 'agy', cwd: turn.cwd || '' };
  const cap = Math.max(1000, Math.min(Number(timeoutMs) || 30_000, 60_000));
  return decidePermission(list.map((x) => ({ ...x, item: { ...x.item, timeout: Math.min(x.item.timeout || cap, cap) } })), pt,
    { tool, input, title: String(title || ''), mode: '', agentID: '', sessionId: turn.sessionId || null, agent: 'agy' }, signal, { own: userOnlyOn(turn.ctx) });
}

// 问到一半这一轮停了。按拒绝收而不是当没表态：无人值守的轮、agy 的完全放行都把没表态当放行，
// 还没问到的那条可能正是要拦的；agy 的普通模式则会把它当成后台审批，留下一张这一轮已经收了、点不掉的卡
const STOPPED = Object.freeze({ behavior: 'deny', message: '（权限审批没有完成：已取消或连接中断。）', by: '' });
const undeclared = new WeakSet();   // 提醒过的登记项，每条只说一次
function hintDeclare(item, owner) {
  if (undeclared.has(item)) return;
  undeclared.add(item);
  warnOwner(owner, '审批策略回了 userOnly，登记时却没有声明：ctx.claude.permission(fn, { userOnly: true })。不声明的话，计划模式里、以及前面已有插件表态时不会来问它');
}

/**
 * 依次问各插件，第一个表态的定结果。先拒的立即返回；先放行或先要普通审批的，接着只问登记时声明过 userOnly 的，也只认「要用户本人批」
 * （ask + userOnly）——不然排在前面的一个插件放行，就能让后面那条「只能本人批」悄悄失效。后来的 deny 与普通 ask 不算，没声明的不再问，
 * 免得改掉装了多个插件时的老结果：它可能正转去别处等人点，等来的答复又不作数。
 * 被 userOnly 盖过的 allow 若改过入参，改动不保留：卡上给用户看的、批准后执行的都是原入参。
 * 计划模式里只找 userOnly：别的回值在那里不生效，先登记的 deny 不能让后面的 userOnly 问不到。
 * own = 设置「敏感操作须本人批准」开着；关着时 userOnly 当没标，第一个表态的就是结果。
 */
async function decidePermission(list, pt, view, signal, { planMode = false, own = true } = {}) {
  const { input } = view;
  let first = null;
  for (const { item, owner } of list) {
    if (signal?.aborted) return STOPPED;
    if (first && !(own && item.userOnly === true)) continue;
    const r = await guarded(owner, '审批策略', () => item.fn(view, pt),
      msOf(item.timeout, 10 * 60_000, 30 * 60_000), signal);
    const wantsUser = own && r?.userOnly === true && (r.ask === true || r.behavior === 'ask');
    if (planMode && !wantsUser) continue;
    if (r === 'allow' || r?.allow === true || r?.behavior === 'allow') {
      const ui = r && typeof r === 'object' && r.input && typeof r.input === 'object' ? r.input : input;
      first ||= { behavior: 'allow', updatedInput: ui, by: owner };
      continue;
    }
    if (r === 'deny' || r?.deny === true || r?.behavior === 'deny') {
      if (first) continue;
      const msg = (r && typeof r === 'object' && (r.message || r.reason)) || `插件「${owner}」的审批策略拒绝了这次调用`;
      return { behavior: 'deny', message: String(msg).slice(0, 2000), by: owner };
    }
    // 一定要用户本人批（七期之后，能力名 claude.permission.ask）：交互轮照常弹审批卡——绕过权限、bridge 自家工具的免审批都不越过它；
    // 无人值守的轮没人能批，按拒绝处理（调用方见 headless-turn.mjs）
    if (r === 'ask' || r?.ask === true || r?.behavior === 'ask') {
      const msg = (r && typeof r === 'object' && (r.message || r.reason)) || '';
      const ask = { behavior: 'ask', message: String(msg).slice(0, 2000), by: owner };
      // userOnly（能力名 claude.permission.user-only）：只能用户本人批，别的会话、agent 密钥都不能代答。已是最严的一档，不必再问
      if (wantsUser) {
        if (!item.userOnly) hintDeclare(item, owner);
        return { ...ask, userOnly: true };
      }
      first ||= ask;
    }
  }
  return signal?.aborted ? STOPPED : first;
}

/**
 * 消息改写（ctx.claude.input）：发给 Claude 之前依次过各插件。回 { message, attachments, changed }（界面上显示的仍是用户原话）。
 * 插件回 { message?, prepend?, append?, attachments?: [绝对路径]（追加）, hint? }。
 * hint（八期，能力名 claude.input.hint）：只给模型看的一段旁注——包进 <session-hint> 放在消息最前面；
 * 界面气泡不显示、不进会话标题与搜索（同会话间消息的提示）。别的 agent 发来的那一轮说明「这不是用户本人」就用它。
 */
export async function pluginInput(turn, { message, attachments }) {
  const list = entriesOf('input', turn);
  let msg = typeof message === 'string' ? message : '';
  const atts = Array.isArray(attachments) ? attachments.slice() : [];
  if (!list.length) return { message: msg, attachments: atts, changed: false };
  const pt = publicTurn(turn);
  let changed = false;
  const hints = [];
  for (const { item, owner } of list) {
    const r = await guarded(owner, '消息改写', () => item.fn({ message: msg, attachments: atts.slice() }, pt), msOf(item.timeout, 20_000, 120_000));
    if (!r || typeof r !== 'object') continue;
    // 旁注里的尖括号换掉：插件写的字不能拼出 bridge 自己的信封
    if (typeof r.hint === 'string' && r.hint.trim()) hints.push(r.hint.trim().slice(0, 2000).replace(/</g, '‹').replace(/>/g, '›'));
    if (typeof r.message === 'string') { msg = r.message; changed = true; }
    if (typeof r.prepend === 'string' && r.prepend) { msg = r.prepend + '\n\n' + msg; changed = true; }
    if (typeof r.append === 'string' && r.append) { msg = msg + '\n\n' + r.append; changed = true; }
    if (Array.isArray(r.attachments)) for (const a of r.attachments) if (typeof a === 'string' && a && !atts.includes(a)) { atts.push(a); changed = true; }
    // 拿掉附件（比如插件已把文本附件的内容展开进了消息，不想再让模型看到「请用 Read 读取」）
    if (Array.isArray(r.dropAttachments)) for (const a of r.dropAttachments) { const i = atts.indexOf(a); if (i >= 0) { atts.splice(i, 1); changed = true; } }
  }
  if (hints.length) { msg = '<session-hint>' + hints.join('\n') + '</session-hint>\n\n' + msg; changed = true; }
  return { message: msg, attachments: atts, changed };
}

// 每轮参数里插件不许碰的环境变量：鉴权、代理地址、bridge 自己的通道
const ENV_DENY = /(TOKEN|SECRET|API_KEY|AUTH|PASSWORD|^ANTHROPIC_|^CLAUDE_CODE_OAUTH|^CLAUDE_CONFIG_DIR$|^BRIDGE_|PROXY)/i;

/**
 * 每轮参数（ctx.claude.options）：依次合并各插件给的 { model, effort, env, settings, agents, additionalDirectories, append }。
 * 后登记的覆盖先登记的（model / effort）；env / settings / agents 浅合并；目录与 append 累加。模型、档位合不合法由调用方校验。
 */
export async function pluginOptions(turn) {
  const list = entriesOf('options', turn);
  if (!list.length) return null;
  const pt = publicTurn(turn);
  const out = { env: {}, settings: {}, agents: {}, additionalDirectories: [], append: [], by: [] };
  for (const { item, owner } of list) {
    const r = await guarded(owner, '每轮参数', () => item.fn(pt), msOf(item.timeout, 10_000, 60_000));
    if (!r || typeof r !== 'object') continue;
    out.by.push(owner);
    if (typeof r.model === 'string' && r.model) out.model = r.model;
    if (typeof r.effort === 'string' && r.effort) out.effort = r.effort;
    if (r.env && typeof r.env === 'object') {
      for (const [k, v] of Object.entries(r.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,80}$/.test(k) || ENV_DENY.test(k)) { warnOwner(owner, `每轮参数：环境变量 ${k} 不许插件改，跳过`); continue; }
        out.env[k] = String(v ?? '').slice(0, 4000);
      }
    }
    if (r.settings && typeof r.settings === 'object' && !Array.isArray(r.settings)) Object.assign(out.settings, r.settings);
    if (r.agents && typeof r.agents === 'object') {
      for (const [name, a] of Object.entries(r.agents)) {
        if (!/^[a-z][a-z0-9-]{0,40}$/.test(name) || !a || typeof a.prompt !== 'string' || typeof a.description !== 'string') { warnOwner(owner, `每轮参数：子 agent「${name}」要有 description 与 prompt，名字小写字母开头`); continue; }
        out.agents[name] = {
          description: a.description.slice(0, 1000), prompt: a.prompt.slice(0, 40_000),
          ...(Array.isArray(a.tools) ? { tools: a.tools.filter((t) => typeof t === 'string') } : {}),
          ...(typeof a.model === 'string' ? { model: a.model } : {}),
        };
      }
    }
    if (Array.isArray(r.additionalDirectories)) for (const d of r.additionalDirectories) if (typeof d === 'string' && d) out.additionalDirectories.push(d);
    if (typeof r.append === 'string' && r.append.trim()) out.append.push(r.append.trim().slice(0, 20_000));
  }
  return out.by.length ? out : null;
}

/** 登记校验（host.mjs 调）。 */
export function checkHook(event, fn, opts) {
  if (!HOOK_EVENTS.includes(event)) throw new Error(`钩子事件「${event}」不认识（可用：${HOOK_EVENTS.join(' / ')}）`);
  if (typeof fn !== 'function') throw new Error('ctx.claude.hook 要一个函数 (input, turn) => …');
  checkWho(opts?.who);
}
export function checkWho(who) { if (who && !WHO.has(who)) throw new Error("who 只能是 'host' / 'members' / 'all'"); }
