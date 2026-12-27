// 工具中枢 · 和 Claude 分页同一套进程内 MCP 的几组：bridge 手册与操作、侧边浏览器、共享终端、工作区协同、用户的电脑、内嵌图表。
// 工厂与参数照 src/agents/claude/options.mjs 的 buildQueryOptions；池键 = 这一轮的 cwd（+ 会话），和侧边工作区是同一个实例。
// available 照 Claude 页（agents/claude/plan.mjs）与 agy 的同名组：清单在建会话时冻结，所以这里只看「这个身份在这台服务器上
// 可能用到」，在线、设备有无这类随时会变的由工具每次调用时自己现查。

import { pluginOn } from '@bridge/core/plugins/state.mjs';
import { scopeOf, poolRef } from '@bridge/core/runtime/principal.mjs';
import { devicesEnabled, ownDevices } from '@bridge/core/runtime/devices.mjs';
import { agentDeviceLink, setAgentDeviceLink } from '@bridge/core/runtime/agent-device-links.mjs';
import { makeBridgeMcp } from '@bridge/core/mcp/bridge-tools.mjs';
import { makeBrowserMcp } from '@bridge/core/mcp/browser-tools.mjs';
import { makeTerminalMcp } from '@bridge/core/mcp/terminal-tools.mjs';
import { makeWorkspaceMcp } from '@bridge/core/mcp/workspace-tools.mjs';
import { makeDeviceMcp } from '@bridge/core/mcp/device-tools.mjs';
import { makeVisualizeMcp } from '@bridge/core/mcp/visualize.mjs';
import { makeSearchMcp } from '@bridge/core/mcp/search-tools.mjs';
import { callerCanUseSearch, codexSearchPolicy } from '@bridge/core/runtime/model-hub/search/index.mjs';
import { onCodexTurnStart, onCodexTurnEnd } from '../turn-hooks.mjs';
import { collabAskFirst } from '../collab-ask.mjs';

const loggedIn = (ctx) => ctx?.kind === 'admin' || ctx?.kind === 'user';

export const BRIDGE_GROUP = Object.freeze({
  key: 'bridge',
  description: 'bridge 本身（用户正在用的这个 app）：manual 查项目手册，call 调 bridge 的操作。',
  available: (ctx) => pluginOn('agent-api') && loggedIn(ctx),
  // instance:'codex'：按「同机 agent 实例」对待（不能改 Media Studio 放行、不能管 studio 服务，反馈记成经 Codex 诊断）
  build: ({ ctx, getGen }) => makeBridgeMcp({ ctx, getGen, instance: 'codex' }),
  // 协作空间的「先问我」：bridge.call 的 chat.send（给会话发消息 / 开会话）同样先弹卡、不给「始终允许」（见 ../collab-ask.mjs）
  mustAsk: (ctx, gen, t, args) => t === 'call' && args?.op === 'chat.send' && collabAskFirst(ctx, gen),
});

export const BROWSER_GROUP = Object.freeze({
  key: 'browser',
  description: '侧边浏览器：属于当前会话的真实浏览器，与侧边工作区「浏览器」卡片是同一个实例。',
  available: (ctx) => pluginOn('browser') && !!ctx?.shell,
  build: ({ ctx, getGen, cwd }) => makeBrowserMcp({
    getGen,
    ws: cwd,
    owner: scopeOf(ctx),
    getSession: () => getGen()?.sessionId || '',
    roots: ctx.sandbox ? [cwd, ctx.media, ctx.homeRoot].filter(Boolean) : null,
  }),
});

export const TERMINAL_GROUP = Object.freeze({
  key: 'terminal',
  description: '共享终端：侧边工作区「终端」卡片里那个 PTY，用户和你共用。',
  available: (ctx) => pluginOn('terminal') && !!ctx?.shell,
  build: ({ ctx, getGen, cwd }) => makeTerminalMcp({ getGen, ws: poolRef(ctx, cwd) }),
});

export const WORKSPACE_GROUP = Object.freeze({
  key: 'workspace',
  description: '工作区协同：看用户界面此刻在看什么、给他弹开文件预览、移动文件、截他看到的画面、取未保存的草稿。',
  available: (ctx) => pluginOn('workspace-tools') && loggedIn(ctx),
  build: ({ ctx, getGen, cwd }) => makeWorkspaceMcp({ getGen, ws: cwd, ctxKey: ctx.key }),
});

// 管理员代某人发的轮不挂那个人的电脑（同 Claude 页）
const deviceOk = (ctx) => devicesEnabled() && (ctx?.kind === 'admin' || (ctx?.kind === 'user' && ctx.actor !== 'admin'));
const ownsDevice = (ctx, id) => !!id && ownDevices(ctx).some((d) => d.id === id);
// 这个会话连哪台：记过的 > 从哪台桌面客户端发起的（同 Claude：从哪台电脑发起就连哪台，之后从手机接着聊也还是它）
export function codexDeviceLink(ctx, gen) {
  const sid = gen?.sessionId || '';
  const stored = sid ? agentDeviceLink(ctx, 'codex', sid) : null;
  if (stored) return stored;
  const o = gen?.turnOrigin;
  return o && o.kind === 'desktop' && ownsDevice(ctx, o.id) ? o.id : '';
}

export const DEVICE_GROUP = Object.freeze({
  key: 'device',
  description: '用户登记过的电脑（运行 bridge 客户端的 PC）：看屏幕、点按输入、驱动那台电脑上的浏览器、跑命令、读写文件、接端口。',
  available: (ctx) => deviceOk(ctx),
  callable: (ctx) => (ownDevices(ctx).length ? '' : '这个账号名下没有登记电脑：让用户在 设置 › 我的设备 里查看，或在那台电脑上打开 bridge 客户端'),
  build: ({ ctx, getGen, cwd }) => {
    const sid = () => getGen()?.sessionId || '';
    return makeDeviceMcp({
      ctx: { ...ctx, cwd: cwd || ctx.cwd },
      by: 'codex',
      getLink: () => codexDeviceLink(ctx, getGen()),
      setLink: (v) => { const s = sid(); if (s) setAgentDeviceLink(ctx, 'codex', s, v); },
      getSession: sid,
      getTitle: () => String(getGen()?.userText || '').slice(0, 60),
      getOrigin: () => getGen()?.turnOrigin || null,
    });
  },
});

// 第一次从某台桌面客户端发话（以前没连过）：连上这台，之后从手机接着聊也还是它。新会话开跑时还没有 id，收尾再记一次
function rememberLink(ctx, gen) {
  const sid = gen?.sessionId;
  if (!sid || !deviceOk(ctx) || agentDeviceLink(ctx, 'codex', sid)) return;
  const link = codexDeviceLink(ctx, gen);
  if (link) setAgentDeviceLink(ctx, 'codex', sid, link);
}
onCodexTurnStart(rememberLink);
onCodexTurnEnd(rememberLink);

export const VISUALIZE_GROUP = Object.freeze({
  key: 'visualize',
  description: '内嵌图表：先 read_me 读绘制规范，再 show_widget 把 SVG / HTML 画进对话。',
  // 只看图表插件；Claude 设置里的「对话内交互图表」管的是 Claude 分页
  available: (ctx) => pluginOn('visualize') && loggedIn(ctx),
  // 画图指南按这一轮的发起端给（手机 / 窄屏拿手机版：宽度不同，且手机 App 里不跑脚本）
  build: ({ getGen }) => makeVisualizeMcp({ platform: getGen?.()?.vizPlatform === 'mobile' ? 'mobile' : 'desktop' }),
});

export const SEARCH_GROUP = Object.freeze({
  key: 'search',
  description: '统一联网搜索：按模型中心配置的搜索源优先级、中英文路由与故障转移检索实时网页信息。',
  available: (ctx) => loggedIn(ctx),
  callable: (ctx) => {
    const kind = ctx?.kind || 'admin';
    if (!callerCanUseSearch(kind)) return '管理员未向成员共享统一搜索资源（设置 › 模型中心 › 搜索资源）';
    const pol = codexSearchPolicy({ viaHub: true, callerKind: kind });
    if (pol.scope === 'off') return '模型中心里已关闭 Codex 搜索接管';
    return '';
  },
  build: ({ ctx }) => makeSearchMcp({ ctx, agent: 'codex' }),
});

export const BASIC_GROUPS = Object.freeze([BRIDGE_GROUP, BROWSER_GROUP, TERMINAL_GROUP, WORKSPACE_GROUP, DEVICE_GROUP, VISUALIZE_GROUP, SEARCH_GROUP]);
