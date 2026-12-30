// 插件登记的 Claude 运行模式（ctx.claude.mode）与「净室启动」。
//
// 运行模式出现在输入框的档位菜单里（「项目」那一行下面），和项目对话一样只能在新对话里选、之后跟着会话走：
//   · 形态记在 chat-prefs 的 shape 上：'mode:<插件 id>/<模式 id>'（项目对话是 'project'）；
//   · 现在只有一种底座 base:'clean'（净室）：这一轮不用 Claude Code 的预设系统提示词，也不挂 bridge 的任何提示段、
//     内置工具、MCP、技能、Claude Code 插件、子 agent；CLI 自己往上下文里塞的 CLAUDE.md、自动记忆、附件提醒也关掉。
//     系统提示词整段由插件的 launch(turn) 给，内置工具按它给的清单（缺省一个都没有）。
//   · 去不掉的（抓包实测）：订阅鉴权要的计费块与一行身份声明、一段环境信息
//    （工作目录、平台、Shell、系统版本、「下载的文件当不可信数据」一段、模型、日期，以 system 角色消息发出）、
//     一段账号邮箱提醒，合计约 570 token。bare 模式（CLAUDE_CODE_SIMPLE）订阅号登不上，不能用。
//     Shell 一行能削掉「Bash tool also available」那半句（见 SHELL_TOOLS），整行去不掉。
//   · 留着的：沙箱围栏、停进程闸这些核心钩子（不占上下文）、各插件的审批策略、权限模式与审批卡；
//     模式所属插件自己的钩子照常生效，它自己的常驻工具要 launch 回 ownTools:true 才挂。别的插件的提示段、工具、
//     消息改写、每轮参数一概不进来。
//   · 插件停用后，用这个模式开的会话不再能发消息（报「运行模式不可用」），不会悄悄按普通会话跑。
//
// ctx.chat.run({ clean }) 是同一套净室参数的一次性版本（插件代跑，系统提示词 = run 的 prompt），见 headless-turn.mjs。

import { kernel } from '../plugins/state.mjs';
import { CLAUDE_SLOT, audienceOk, publicTurn } from '../plugins/claude-tools.mjs';
import { chatPrefsFor } from './chat-prefs.mjs';
import { cliCompatArgs } from './claude-cli.mjs';

export const MODE_SHAPE = /^mode:([a-z][a-z0-9-]{0,47})\/([a-z][a-z0-9-]{0,31})$/;
export const MODE_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const isModeShape = (s) => typeof s === 'string' && MODE_SHAPE.test(s);
export const modeShapeOf = (owner, id) => `mode:${owner}/${id}`;

// CLI 自己往上下文里塞东西的三个开关（抓包实测有效；CLI 改名的话这里会悄悄失效，底座变大是唯一症状）
export const CLEAN_ENV = Object.freeze({
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',     // 各级 CLAUDE.md
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',    // 自动记忆（MEMORY.md 索引）
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',    // 附件式提醒（改动的文件、待办提醒、延迟工具名单……）
  // Claude Code 自带的跨会话通道（session-peers.mjs）：不登记、不开收件管道——否则本机任何 Claude 会话都能 ListAgents 看到它、
  // SendMessage 往里塞一条 <cross-session-message>，净室的上下文就不干净了
  CLAUDE_CODE_HARBOR_KITE: '0',
});

// 环境信息里的 Shell 一行（CLI 2.1.321 抓包）：Windows 上 PowerShell 工具开着（GrowthBook 默认开）时写成
// 「PowerShell (primary); Bash tool also available for POSIX scripts — each takes its own syntax.」，
// 不管这一轮实际给没给工具——空白对话里模型就照着它说「我有 shell」。工具清单里没有命令行工具时把这个开关关掉，
// 这行退成「Shell: bash」（整行和那段「下载的文件放空目录、Python 用 -I」都是 CLI 写死的，env 关不掉；
// 只有 CLAUDE_CODE_SIMPLE 能关，而它不读 OAuth、订阅号登不上）。
const SHELL_TOOLS = ['Bash', 'PowerShell'];

const PROMPT_MAX = 600_000;    // 系统提示词上限（字）：够放一整套记忆库 + 设定集，再大就该拆
const TOOL_NAME = /^[A-Z][A-Za-z]{1,40}$/;   // 内置工具名（Read / Grep / WebSearch / AskUserQuestion …）；MCP 工具不在这里给
const ICON_MAX = 4000;

/** 登记校验（host.mjs 调）。返回规范化后的 spec。 */
export function checkMode(id, spec) {
  if (!MODE_ID.test(String(id || ''))) throw new Error('运行模式 id 只能用小写字母、数字、连字符，小写字母开头（≤32 字）：' + id);
  if (!spec || typeof spec !== 'object') throw new Error('ctx.claude.mode 要第二个参数 { label, description, launch }');
  if (typeof spec.launch !== 'function') throw new Error('ctx.claude.mode 要 launch(turn) 函数');
  const base = spec.base == null ? 'clean' : spec.base;
  if (base !== 'clean') throw new Error("运行模式的 base 现在只有 'clean'（净室）");
  const label = String(spec.label || '').trim();
  if (!label || label.length > 20) throw new Error('运行模式要一个 ≤20 字的 label');
  const icon = typeof spec.icon === 'string' ? spec.icon.trim() : '';
  if (icon && (icon.length > ICON_MAX || !/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/.test(icon))) throw new Error('icon 只收 SVG 路径的 d 字符串（16×16 画布，线稿）');
  return {
    base, label,
    description: String(spec.description || '').trim().slice(0, 80),
    // 英文界面用的（第三方插件进不了 bridge 的字典；没给就照中文显示）
    labelEn: String(spec.labelEn || '').trim().slice(0, 40),
    descriptionEn: String(spec.descriptionEn || '').trim().slice(0, 120),
    icon,
    launch: spec.launch,
    timeout: spec.timeout,
  };
}

function entries() {
  if (!kernel.started) return [];
  return kernel.slot(CLAUDE_SLOT).entries().filter(({ item }) => item.kind === 'mode');
}

/** 某个形态对应的登记项（插件开着才有）：{ item, owner } | null */
export function modeEntry(shape) {
  const m = isModeShape(shape) ? MODE_SHAPE.exec(shape) : null;
  if (!m) return null;
  return entries().find(({ item, owner }) => owner === m[1] && item.id === m[2]) || null;
}

/**
 * blank-mode 插件的「空白」已并进系统提示词预设（runtime/claude-prompt.mjs 的内置预设 blank）。
 * 预设只给主机用，所以主机遇到这个旧形态一律当成那套预设，不管插件还开不开；成员照旧走插件。
 */
export const LEGACY_BLANK = 'mode:blank-mode/blank';
export const isLegacyBlank = (ctx, shape) => shape === LEGACY_BLANK && !!ctx && ctx.kind === 'admin' && !ctx.sandbox && !ctx.snap;

/** 这个身份在档位菜单里能看到的运行模式：[{ shape, label, description, labelEn?, descriptionEn?, icon, plugin }]。插件沙箱 / 分享页一律没有。 */
export function runModesFor(ctx) {
  if (!ctx || ctx.snap) return [];
  const out = [];
  for (const { item, owner } of entries()) {
    if (!audienceOk(item.who, { ctx, snap: null })) continue;
    const { label, description, labelEn, descriptionEn, icon } = item.spec;
    if (isLegacyBlank(ctx, modeShapeOf(owner, item.id))) continue;
    out.push({ shape: modeShapeOf(owner, item.id), label, description, ...(labelEn ? { labelEn } : {}), ...(descriptionEn ? { descriptionEn } : {}), icon, plugin: owner });
  }
  return out;
}

/** 形态对这个身份可用就给登记项，否则 null（插件停了、身份不够）。 */
export function modeFor(ctx, shape) {
  const e = modeEntry(shape);
  if (!e || !ctx || ctx.snap) return null;
  return audienceOk(e.item.who, { ctx, snap: null }) ? e : null;
}

/** 内置工具清单规范化：只收像内置工具名的字符串，去重；不是数组 = 一个都不给。 */
export function cleanTools(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((t) => typeof t === 'string' && TOOL_NAME.test(t)))];
}

const withTimeout = (p, ms, what) => {
  let timer;
  return Promise.race([
    Promise.resolve().then(p),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(what + ' 超过 ' + Math.round(ms / 1000) + ' 秒没回')), ms); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * 调插件的 launch(turn)，得到这一轮的净室参数：{ shape, owner, label, systemPrompt, tools, ownTools }。
 * turn 同插件别的回调（publicTurn：kind / ctx / message / sessionId / owner / cwd），另带 mode = 形态。插件抛错 / 超时 → 抛出，调用方报错卡。
 */
export async function launchClean(entry, turn) {
  const { item, owner } = entry;
  const shape = modeShapeOf(owner, item.id);
  const ms = Number.isFinite(item.spec.timeout) && item.spec.timeout > 0 ? Math.min(item.spec.timeout, 60_000) : 15_000;
  const r = await withTimeout(() => item.spec.launch(publicTurn({ ...turn, mode: shape })), ms, '「' + item.spec.label + '」准备这一轮');
  const o = r && typeof r === 'object' ? r : {};
  const prompt = typeof o.systemPrompt === 'string' ? o.systemPrompt : '';
  if (prompt.length > PROMPT_MAX) throw new Error(`「${item.spec.label}」给的系统提示词有 ${prompt.length} 字，超过上限 ${PROMPT_MAX} 字`);
  return { shape, owner, label: item.spec.label, systemPrompt: prompt, tools: cleanTools(o.tools), ownTools: o.ownTools === true };
}

/**
 * 把一份照常拼好的 SDK query 参数改成净室版（主聊天 options.mjs 与无头执行器共用）。
 * clean = { systemPrompt, tools }；mcpServers / allowedTools = 允许留下的那几样（模式所属插件自己的工具、ctx.chat.run 的工具）。
 * 其余照旧：鉴权与模型、钩子、权限模式与审批、续聊、检查点、中止。
 */
export function cleanQueryOptions(opts, clean, { mcpServers = {}, allowedTools = [] } = {}) {
  const out = { ...opts };
  // 自定义提示词：CLI 不再拼 Claude Code 的预设段；snapshot:false 同主聊天（每轮现渲染，记忆改了下一轮就是新的）
  out.systemPrompt = { type: 'custom', prompt: clean.systemPrompt || '', snapshot: false };
  out.tools = cleanTools(clean.tools);
  out.mcpServers = { ...mcpServers };
  out.strictMcpConfig = true;          // 不读项目 .mcp.json、用户设置、插件里的 MCP
  out.settingSources = [];             // 不读用户 / 项目 / 本地 settings（模型、钩子、插件、技能都跟着不来）
  delete out.plugins;                  // 扩展中心的技能与 Claude Code 插件
  delete out.agents;                   // 子 agent 定义
  if (allowedTools.length) out.allowedTools = [...allowedTools]; else delete out.allowedTools;
  out.env = { ...(opts.env || {}), ...CLEAN_ENV };
  if (!out.tools.some((t) => SHELL_TOOLS.includes(t))) out.env.CLAUDE_CODE_USE_POWERSHELL_TOOL = '0';
  // 入站闸再关一道（flag 层压过用户设置）；原来的 settings 是 JSON 字面量，合进去
  let settings = {};
  try { settings = opts.settings ? JSON.parse(opts.settings) : {}; } catch {}
  out.settings = JSON.stringify({ ...settings, crossSessionInbound: 'refuse' });
  out.extraArgs = { 'no-chrome': null, ...cliCompatArgs() };
  return out;
}

/** 会话记着的运行模式形态（chat-prefs 的 shape）| null */
export function sessionModeShape(ctx, sid) {
  if (!ctx || !sid) return null;
  let s = null;
  try { s = chatPrefsFor(ctx, sid)?.shape; } catch {}
  return isModeShape(s) && !isLegacyBlank(ctx, s) ? s : null;
}

/**
 * 主聊天这一轮是不是运行模式（agents/claude/plan.mjs 调）：新会话看请求带来的形态（派生的子会话不收，定时任务开的收），
 * 续聊看会话记着的。→ null（普通一轮）| { clean }（净室参数）| { error: { title, message } }（模式没了 / 准备失败：报错卡，不悄悄按普通会话跑）。
 */
export async function resolveModeTurn(ctx, { sessionId, shape, family, message, source }) {
  // 新会话：用户在菜单里选的、定时任务开的，或父会话开子会话时点名的（start_session 的 mode）；别的服务端轮不认请求里的形态
  const s = sessionId ? sessionModeShape(ctx, sessionId)
    : isModeShape(shape) && !(family && family.origin && !['routine', 'spawn'].includes(family.origin.kind)) ? shape : null;
  if (!s || isLegacyBlank(ctx, s)) return null;
  const e = modeFor(ctx, s);
  if (!e) {
    const plugin = MODE_SHAPE.exec(s)[1];
    return { error: { title: '运行模式不可用', message: `此对话使用插件「${plugin}」的运行模式，该插件未启用或当前账号无权使用。请在「设置 › 管理插件（旧版为『扩展 › 功能扩展』）」中启用后重新发送，或新建对话。` } };
  }
  try {
    return { clean: await launchClean(e, { kind: 'chat', ctx, snap: null, message: message || '', sessionId: sessionId || null, source }) };
  } catch (err) {
    return { error: { title: '运行模式准备失败', message: String(err?.message || err).slice(0, 600) } };
  }
}
