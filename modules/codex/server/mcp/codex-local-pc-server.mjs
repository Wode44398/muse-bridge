#!/usr/bin/env node
// Codex 的 stdio MCP（服务名 bridge_local_pc）：操作用户登记的电脑（设备）。
//
// 以前经 Electron 壳在本机开的 loopback broker 操作「这台电脑」；现在桌面客户端是 bridge 的设备，这里经
// bridge 的内部接口（@bridge/core/runtime/device-client.mjs：主机密钥 + 本机直连）操作管理员名下的设备。
// 执行层与 Claude 的 mcp__device__* 是同一份（src/runtime/remote-control-desktop.mjs），结果排版共用
// src/mcp/desktop-format.mjs。服务名与 status / inspect / act 三个工具名不变：老 thread 历史里的调用照样对得上。
//
// 地址与密钥由 codex.mjs 经 env 传进来（BRIDGE_DEVICE_API / BRIDGE_DEVICE_SECRET）；权限档由设备自己硬拦。

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { desktopOp, deviceOp, listDevices } from '@bridge/core/runtime/device-client.mjs';
import { COORD_RULES, VERIFY_RULES, DELIVERY_RULES, DEVICE_BROWSER_DESC, BUILTIN_BROWSER, browserLines, desktopContent, desktopResult, desktopWaitMs, formatUia, formatWindows } from '@bridge/core/mcp/desktop-format.mjs';
import { BROWSER_ACTIONS, browserParams } from '@bridge/core/runtime/browser-actions.mjs';

const BY = 'codex';
const server = new McpServer({ name: 'bridge_local_pc', version: '2.0.0' });
const txt = (text) => ({ content: [{ type: 'text', text: String(text) }] });
const json = (v) => JSON.stringify(v, null, 2);
const failed = (e) => ({ content: [{ type: 'text', text: '设备操作失败：' + String(e?.message ?? e).slice(0, 900) }], isError: true });

// 动作清单同 Claude 的设备工具（src/mcp/device-tools.mjs）
const INSPECT_ACTIONS = ['active_window', 'windows', 'processes', 'displays', 'cursor', 'screenshot', 'zoom', 'uia_tree', 'wait_for_window'];
const ACT_ACTIONS = [
  'launch', 'focus_window', 'set_window', 'close_window',
  'move', 'click', 'double_click', 'triple_click', 'right_click', 'scroll', 'drag', 'type', 'key', 'uia_action', 'wait', 'batch',
];
const UIA_ACTIONS = ['focus', 'invoke', 'set_value', 'select', 'toggle', 'expand', 'collapse', 'scroll_into_view'];
const BATCH_ACTIONS = ['move', 'click', 'double_click', 'triple_click', 'right_click', 'scroll', 'drag', 'type', 'key', 'wait', 'screenshot', 'zoom', 'uia_action', 'focus_window', 'cursor', 'active_window'];
const DELIVERY = ['foreground', 'background'];
const SHOT_DESC = '坐标按哪张图：省略＝主截图；要点弹出层小图里的东西填它的编号（p1、p2…，来自最近一次按窗口的截图）';
const DELIVERY_DESC = '指针怎么投递：foreground＝真鼠标（会占用鼠标、把窗口提到前面）；background＝消息直接投给目标窗口（不动真鼠标、不换前台、被挡住也能点）。不写按这台电脑的设置。type / key 也可以填 background（要带 window，组合键不行）';

const deviceArg = z.string().optional().describe('目标设备 id 或名字（见 status）；只有一台在线时可省略');

const expectSchema = z.object({
  window: z.string().optional().describe('应出现标题、进程名或类名含这段文字的窗口（标题随系统语言变，英文系统是 Save As / Notepad）；type/key 带了 window 时只认那个程序的和这次新开的窗口'),
  gone: z.string().optional().describe('标题、进程名或类名含这段文字的窗口应消失；type/key 带了 window 时只看那个程序的窗口'),
  focus: z.string().optional().describe('焦点控件的类型/名称/AutomationId 应含这段文字'),
  value: z.string().optional().describe('焦点输入框的内容应含这段文字（密码框不读）'),
  text: z.string().optional().describe('前台窗口的控件树里应出现这段文字（或某窗口标题含它）'),
  changed: z.boolean().optional().describe('true=画面/窗口/焦点应有变化；false=应没有变化'),
}).describe('结果预期：工具一直等到全部满足或 expect_timeout_ms 超时，不符合就报错');

const batchItem = z.object({
  action: z.enum(BATCH_ACTIONS),
  x: z.number().optional(), y: z.number().optional(),
  ref: z.number().int().optional(),
  button: z.enum(['left', 'right', 'middle']).optional(),
  amount: z.number().optional(),
  amount_x: z.number().optional(),
  to_x: z.number().optional(), to_y: z.number().optional(), to_ref: z.number().int().optional(),
  path: z.array(z.array(z.number()).length(2)).max(40).optional(),
  delivery: z.enum(DELIVERY).optional(),
  shot: z.string().optional(),
  text: z.string().optional(),
  keys: z.string().optional(),
  ms: z.number().optional(),
  region: z.array(z.number()).length(4).optional(),
  window: z.number().optional(),
  display: z.number().int().optional(),
  uiaAction: z.enum(UIA_ACTIONS).optional(),
  value: z.string().optional(),
  expect: expectSchema.optional(),
  expect_timeout_ms: z.number().optional(),
  verify: z.boolean().optional(),
}).describe('一步动作，字段同 act/inspect 的同名参数；带 expect 的步骤不符合时整批停下');

const TIER_LABEL = { control: '可观察并操作', observe: '只允许观察', off: '已关闭 agent 控制', workspace: '只开了命令与文件（老客户端，未开桌面控制）' };

// 每台在线、支持 Web Bridge 的电脑上连着哪些浏览器（并行现查，单台最多等 4 秒）
async function deviceBrowsers(devices) {
  const out = new Map();
  await Promise.all(devices.filter((d) => d.online && (d.client?.caps || []).includes('webbridge')).map(async (d) => {
    try { out.set(d.id, (await deviceOp('browsers', {}, { device: d.id, by: BY, timeoutMs: 4000 })).result); } catch (e) { out.set(d.id, { error: String(e?.message || e) }); }
  }));
  return out;
}

function describeDevices({ enabled, devices }, browsers = new Map()) {
  if (!enabled) return '这台 bridge 关掉了设备通道（config.json devices=false），现在不能操作任何电脑。';
  if (!devices.length) return '还没有登记任何设备。要让我操作一台电脑：在那台电脑上装 bridge 桌面客户端、用管理员账号登录（登录即自动登记）。';
  const lines = devices.map((d) => {
    const c = d.client || {};
    return [
      d.online ? '● 在线' : '○ 离线', d.name, `[${d.id}]`,
      c.os || d.platform || '', c.version ? 'v' + c.version : '',
      d.online ? (TIER_LABEL[c.tier] || '权限档未知') : (d.lastOfflineAt ? '最后在线 ' + String(d.lastOfflineAt).slice(0, 16).replace('T', ' ') + ' UTC' : ''),
      d.kind === 'assist' ? '远程协助' : '',
      d.sameMachine ? '与 bridge 同一台机器' : '',
    ].filter(Boolean).join('  ') + (d.online ? '\n' + browserLines(browsers.get(d.id), d).join('\n') : '');
  });
  const online = devices.filter((d) => d.online).length;
  let tail = '';
  if (online > 1) tail += '\n\n有多台在线：inspect / act 要用 device 参数指定一台。';
  if (!online) tail += '\n\n现在没有设备在线（桌面客户端没开，或在客户端里关掉了「允许 agent 操作这台电脑」）。';
  if (devices.some((d) => d.sameMachine)) tail += '\n「与 bridge 同一台机器」= 你的命令行与文件工具本来就作用在它上面；其余设备只能经 inspect / act 操作桌面。';
  return '可以操作的电脑（设备）：\n' + lines.join('\n') + tail;
}

server.tool('status',
  '列出可以操作的电脑（设备）：是否在线、权限档（只允许观察 / 可观察并操作）、客户端版本、是否与 bridge 同一台机器。操作前先调它。',
  {},
  async () => {
    try {
      const list = await listDevices();
      return txt(describeDevices(list, await deviceBrowsers(list.devices)));
    } catch (e) { return failed(e); }
  });

server.tool('inspect',
  '观察设备的 Windows 桌面，不会点击或修改任何东西。action: active_window/windows/processes/displays/cursor/screenshot/zoom/uia_tree/wait_for_window。' +
  '优先 uia_tree 读语义控件（每个元素带 ref）；读不到（自绘界面、部分 WebView）再 screenshot。' +
  '等弹窗或新窗口用 wait_for_window（query 写标题/进程名的一段，gone:true 等它消失），别自己轮询。' + COORD_RULES,
  {
    device: deviceArg,
    action: z.enum(INSPECT_ACTIONS),
    window: z.number().optional().describe('目标窗口 hwnd；uia_tree/screenshot 可用。省略=当前前台窗口（uia_tree）或主屏（screenshot）'),
    display: z.number().int().optional().describe('screenshot 的显示器序号；-1=全部显示器'),
    grid: z.boolean().optional().describe('screenshot 叠红色坐标网格（每 100 像素一条，标的就是点击要传的坐标）'),
    native: z.boolean().optional().describe('screenshot：true=按原始分辨率出图。默认按显示缩放折成逻辑像素（高分屏上省一半多的图片 token，坐标不受影响）；小字看不清时用 zoom 或这个'),
    region: z.array(z.number()).length(4).optional().describe('zoom：[x0, y0, x1, y1]，最近一张截图里的像素'),
    shot: z.string().optional().describe('zoom：' + SHOT_DESC),
    depth: z.number().int().min(0).max(12).optional().describe('uia_tree 深度，默认4'),
    max: z.number().int().min(1).max(1000).optional().describe('uia_tree/windows/processes 最大条目，默认250'),
    query: z.string().optional().describe('windows/processes 过滤词；wait_for_window 要等的窗口（标题/进程名/类名的一段）'),
    gone: z.boolean().optional().describe('wait_for_window：true=等它消失'),
    timeout_ms: z.number().optional().describe('wait_for_window 超时，默认 10000，最多 60000'),
  },
  async (a) => {
    try {
      const { device, ...args } = a;
      const { result } = await desktopOp(a.action, args, { device, by: BY });
      const q = String(a.query || '').toLowerCase();
      if (a.action === 'windows') {
        const rows = (result.windows || []).filter((w) => !q || `${w.title} ${w.process} ${w.path} ${w.className}`.toLowerCase().includes(q));
        return txt(formatWindows(rows.slice(0, a.max || 250)));
      }
      if (a.action === 'processes') {
        const rows = (result.processes || []).filter((p) => !q || `${p.name} ${p.title} ${p.path}`.toLowerCase().includes(q));
        return txt(json(rows.slice(0, a.max || 250)));
      }
      if (a.action === 'uia_tree') return txt(formatUia(result));
      if (a.action === 'active_window') return txt(result.window ? formatWindows([result.window]) : '没有前台窗口（可能在锁屏/安全桌面）。');
      if (a.action === 'displays') return txt('显示器：\n' + (result.displays || []).map((x) => `[${x.index}]${x.primary ? ' 主屏' : ''} ${x.w}×${x.h} @${x.x},${x.y}`).join('\n'));
      return { content: desktopContent(a.action, result) };   // screenshot / zoom / cursor / wait_for_window
    } catch (e) { return failed(e); }
  });

server.tool('act',
  '操作设备的 Windows 桌面：设备在「控制」档直接执行；「只观察」档下每个要动手的步骤会先在那台电脑上弹窗问用户（本会话允许 / 一直允许 / 拒绝），被拒就报错；「关闭」档时设备直接不在线。' +
  '优先 uia_action 或 click+ref（来自 inspect uia_tree）；像素坐标仅作兜底。' +
  'action: launch/focus_window/set_window/close_window/move/click/double_click/triple_click/right_click/scroll/drag/type/key/uia_action/wait/batch。' +
  'move 就是悬停；drag 从 x,y（或 ref）按住拖到 to_x,to_y（或 to_ref），path 给途经点可以画折线；scroll 的 amount 是竖向、amount_x 是横向；set_window 带 state 可以最大化 / 最小化 / 还原。' +
  COORD_RULES + ' ' + DELIVERY_RULES + ' type 直接输入 Unicode 文本（中文不受输入法影响、不占剪贴板）。' + VERIFY_RULES +
  ' 提速：能预判的连续步骤（点输入框→输入→回车→截图）用 batch 一次做完；单步可加 screenshot_after:true。' +
  '这是用户本人的真实电脑：只做被要求的事；发送消息、删除、下单、改安全设置、关闭含未保存内容的窗口前先向用户确认。',
  {
    device: deviceArg,
    action: z.enum(ACT_ACTIONS),
    file: z.string().optional().describe('launch 的 exe/文档/URL'),
    args: z.array(z.string()).optional().describe('launch 参数数组'),
    cwd: z.string().optional().describe('launch 工作目录'),
    window: z.number().optional().describe('窗口 hwnd（inspect 的 windows / active_window 给的）。focus_window/set_window/close_window 的目标；type/key 带上它会先确认并切到这个窗口，切不过去就不发——操作特定程序时建议总是带上'),
    x: z.number().optional().describe('最近一次 screenshot 图片里的像素；drag 的起点；set_window 时是窗口新位置（屏幕坐标）'),
    y: z.number().optional(),
    ref: z.number().int().optional().describe('uia_action 的目标；click/double_click/right_click/move/scroll/drag 传 ref 则作用在该控件中心（来自 uia_tree）'),
    to_x: z.number().optional().describe('drag 的终点（和起点同一张图里的像素）'),
    to_y: z.number().optional(),
    to_ref: z.number().int().optional().describe('drag 的终点：拖到这个控件的中心'),
    path: z.array(z.array(z.number()).length(2)).max(40).optional().describe('drag 的途经点 [[x,y],…]（起点之后、终点之前依次经过）：画折线、手写笔画用'),
    shot: z.string().optional().describe(SHOT_DESC),
    delivery: z.enum(DELIVERY).optional().describe(DELIVERY_DESC),
    w: z.number().optional().describe('set_window 宽'), h: z.number().optional().describe('set_window 高'),
    state: z.enum(['maximize', 'minimize', 'restore']).optional().describe('set_window：最大化 / 最小化 / 还原（给了它就不看 x,y,w,h）'),
    button: z.enum(['left', 'right', 'middle']).optional(),
    amount: z.number().optional().describe('scroll 竖向滚轮格数；正=上，负=下'),
    amount_x: z.number().optional().describe('scroll 横向滚轮格数；正=右，负=左'),
    text: z.string().optional().describe('type 输入的字面文本，\\n 会按回车、\\t 按 Tab。逐字发送，长文本较慢：几百字以上改用 uia_action set_value'),
    keys: z.string().optional().describe('key 组合键，如 Ctrl+S / Enter / Alt+F4 / Win+R'),
    uiaAction: z.enum(UIA_ACTIONS).optional().describe('uia_action 的子动作: focus/invoke/set_value/select/toggle/expand/collapse/scroll_into_view'),
    value: z.string().optional().describe('uia_action=set_value 的值'),
    ms: z.number().optional().describe('wait 的毫秒数，最多 10000'),
    actions: z.array(batchItem).max(30).optional().describe('batch：按顺序执行的动作列表，遇错即停。其中坐标都按调用前最近那张截图；批里截的图在批结束后才成为新基准'),
    screenshot_after: z.boolean().optional().describe('做完后截一张同目标的图一并返回（会先等界面稳定）'),
    settle_ms: z.number().optional().describe('screenshot_after 前额外等待的毫秒数'),
    expect: expectSchema.optional(),
    expect_timeout_ms: z.number().optional().describe('expect 最多等多久，默认 3000，最多 15000'),
    verify: z.boolean().optional().describe('false=跳过结果确认（更快，但点空了也看不出来）'),
  },
  async (a) => {
    try {
      const { device, ...args } = a;
      // 等多久：原档位（batch 120s、其余 45s）上按 type 的字数放宽
      const timeoutMs = desktopWaitMs(a.action, args, a.action === 'batch' ? 120_000 : 45_000);
      const { result } = await desktopOp(a.action, args, { device, by: BY, timeoutMs });
      // 执行层说没生效（窗口 / 元素已变）又没有结果确认可看：按失败交回。batch 的 ok:false 是「中途停下」，
      // 每一步的结果在 steps 里，交给 desktopResult 排版（它会标 isError）
      if (result && result.ok === false && !result.verify && a.action !== 'batch') {
        return { content: [{ type: 'text', text: `${a.action} 未生效（窗口/元素可能已变化，重新读 windows 或 uia_tree）` }], isError: true };
      }
      if (result.shotError || ['set_window', 'close_window'].includes(a.action)) return desktopResult(a.action, result);
      if (result && (result.landed || result.chars != null || result.keys || result.screenshot || result.verify || a.action === 'batch' || a.action === 'launch')) {
        return desktopResult(a.action, result);
      }
      return txt('已执行 ' + a.action + (result && result.window ? '：' + (result.window.title || result.window.hwnd) : ''));
    } catch (e) { return failed(e); }
  });

server.tool('browser', DEVICE_BROWSER_DESC,
  {
    device: deviceArg,
    browser: z.string().optional().describe('用哪个浏览器：不传 / "builtin" = 客户端内置浏览器；用户自己的浏览器填 browsers 列出的 id、名字或账号邮箱的一段（只连了一个时 "edge" / "chrome" 也行）。每次调用都要带'),
    ...browserParams(z),
    action: z.enum([...BROWSER_ACTIONS, 'browsers']).describe('浏览器动作；browsers = 列出这台电脑上能用的浏览器'),
    files: z.array(z.string()).optional().describe('upload：那台电脑上的文件绝对路径'),
  },
  async (a) => {
    try {
      const { device, ...args } = a;
      // 老客户端不认 browser 参数，会悄悄落到内置浏览器——先看它报没报 webbridge 能力
      if (a.action === 'browsers' || !BUILTIN_BROWSER.test(String(a.browser ?? ''))) {
        const { devices } = await listDevices();
        const d = device ? devices.find((x) => x.id === device || x.name === device || String(x.name).toLowerCase() === String(device).toLowerCase())
          : (devices.filter((x) => x.online).length === 1 ? devices.find((x) => x.online) : null);
        if (d && !(d.client?.caps || []).includes('webbridge')) {
          if (a.action === 'browsers') return txt(`设备「${d.name}」的客户端版本较旧，只有内置浏览器（不传 browser 就是它）；要用用户自己的 Edge / Chrome，请对方更新桌面客户端。`);
          throw new Error(`设备「${d.name}」的客户端版本较旧，还不支持操作用户自己的浏览器（Web Bridge）——请对方更新桌面客户端；眼下只能用内置浏览器（不传 browser）。`);
        }
      }
      const slow = a.action === 'batch' || a.action === 'wait_for';
      const { result } = await deviceOp('browser', args, { device, by: BY, timeoutMs: slow ? 120_000 : 60_000 });
      if (result && result.mcp && Array.isArray(result.mcp.content)) return result.mcp;
      return txt(typeof result === 'string' ? result : json(result));
    } catch (e) { return failed(e); }
  });

await server.connect(new StdioServerTransport());
