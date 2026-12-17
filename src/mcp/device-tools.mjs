// 设备工具 mcp__device__*：让跑在 bridge 上的 Claude 操作用户自己的电脑（桌面客户端）。
//
// 对标官方「云会话连接本机」：Claude 自己的 Read / Write / Bash 作用在 bridge 所在的机器上，
// 用户电脑上的事一律经这组工具——看屏幕、点任何桌面程序（UIA 语义优先，截图坐标兜底）、
// 带用户登录态的浏览器、本机命令与文件、在两台机器之间搬文件。
//
// 这组工具替代了原来的两套：mcp__localPc__*（经桌面壳 broker 操作同一台电脑）与
// mcp__remotePc__*（经中继操作已配对的客户端）。现在同机就是「不经公网的那台设备」，同一套工具。
//
// 目标设备：参数 device（id 或名字）> 会话连接的设备（输入框下方的设备芯片）> 恰好一台在线。
// 「这条消息发自哪台客户端」不进提示词，devices 工具现查（runtime/client-origins.mjs）；清单里也列出用过的安卓 App。
// 权限：设备服务按用户在客户端里选的档位硬拦（observe 只能看，control 才能动）；这里只做解析与提示。

import { z } from 'zod';
import path from 'node:path';
import os from 'node:os';
import { open, mkdir, stat as fsStat } from 'node:fs/promises';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { resolveDevice, deviceDispatch, ownDevices } from '../runtime/devices.mjs';
import { phoneClients, phoneHandle, phoneName, originLabel, messageOrigins } from '../runtime/client-origins.mjs';
import { isControlOnline } from '../runtime/phone-control.mjs';
import { listForwards, createForward, removeForward } from '../runtime/device-forward.mjs';
import { deliverRoots, deliverAnywhere } from '../runtime/deliverables.mjs';
import { withinRoot } from '../runtime/http-file.mjs';
import { VAULT } from '../config/index.mjs';
import { COORD_RULES, VERIFY_RULES, DELIVERY_RULES, DEVICE_BROWSER_DESC, BUILTIN_BROWSER, browserLines, desktopContent, desktopResult, desktopWaitMs, formatUia, formatWindows } from './desktop-format.mjs';
import { BROWSER_ACTIONS, browserParams } from '../runtime/browser-actions.mjs';
import { SAVE_TO_DESC, saveTarget, saveShots } from './save-shot.mjs';

const txt = (text) => ({ content: [{ type: 'text', text: String(text) }] });
const err = (e) => ({ content: [{ type: 'text', text: '设备操作失败：' + String(e?.message ?? e).slice(0, 600) }], isError: true });
const json = (v) => JSON.stringify(v, null, 2);

export const INSPECT_ACTIONS = ['active_window', 'windows', 'processes', 'displays', 'cursor', 'screenshot', 'zoom', 'uia_tree', 'wait_for_window'];
export const ACT_ACTIONS = [
  'launch', 'focus_window', 'set_window', 'close_window',
  'move', 'click', 'double_click', 'triple_click', 'right_click', 'scroll', 'drag', 'type', 'key', 'uia_action', 'wait', 'batch',
];
export const UIA_ACTIONS = ['focus', 'invoke', 'set_value', 'select', 'toggle', 'expand', 'collapse', 'scroll_into_view'];
const BATCH_ACTIONS = ['move', 'click', 'double_click', 'triple_click', 'right_click', 'scroll', 'drag', 'type', 'key', 'wait', 'screenshot', 'zoom', 'uia_action', 'focus_window', 'cursor', 'active_window'];
// 需要新版执行层的动作：老客户端会回「未知桌面动作」（zoom…batch 是 2026-10-20 坐标帧重做加的，drag 是 12-13 加的）
const NEW_DESKTOP_ACTIONS = new Set(['zoom', 'wait_for_window', 'triple_click', 'wait', 'batch', 'drag']);
const DELIVERY = ['foreground', 'background'];
const SHOT_DESC = '坐标按哪张图：省略＝主截图；要点弹出层小图里的东西填它的编号（p1、p2…，来自最近一次按窗口的截图）';
const DELIVERY_DESC = '指针怎么投递：foreground＝真鼠标（会占用鼠标、把窗口提到前面）；background＝消息直接投给目标窗口（不动真鼠标、不换前台、被挡住也能点）。不写按这台电脑的设置。type / key 也可以填 background（要带 window，组合键不行）';

// 两台机器之间搬文件：每块 4MB 原始字节（base64 后约 5.4MB，远低于设备回传上限 16MB）。
const CHUNK = 4 * 1024 * 1024;
const MAX_TRANSFER = 512 * 1024 * 1024;
const LEGACY_MAX = 10 * 1024 * 1024;   // 老执行器不认分块，只能一次读 / 写这么大
// files(read) 回给模型的文本上限：同 Read 工具的口径，长文件按行分段读
const READ_MAX_LINES = 2000;
const READ_MAX_CHARS = 200 * 1024;

export const expectSchema = z.object({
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

const deviceArg = z.string().optional().describe('目标设备 id 或名字；省略 = 会话连接的那台（输入框下方的设备芯片），没连接且只有一台在线时用那台');


const utc = (iso) => String(iso || '').slice(0, 16).replace('T', ' ') + ' UTC';

const TIER_LABEL = { control: '可观察并操作', observe: '只允许观察', off: '已关闭', workspace: '只开了命令与文件（老客户端，未开桌面控制）' };

// 提示词按 CLI 启动时定稿（停放的 CLI 跨轮复用），所以不写死「连的是哪台」——会话中途换了设备，
// 以 devices 工具现查为准。
// 只讲「什么时候想起这组工具」和安全边界；各工具的用法、坐标与结果核对规则写在各自的工具说明里
//（设备工具是延迟加载的，用到才进上下文），这里不再抄一遍（11-26 系统提示精简）。
export function deviceNudge() {
  return '\n\n【用户的电脑】你跑在 bridge 服务器上：Read/Write/Edit/Bash 作用在服务器，**不是**用户的电脑（除非 `devices` 把那台标成「与 bridge 同一台机器」）。' +
    '用户电脑上的事——看屏幕、点程序、读写他的文件、跑命令、用他已登录的浏览器、把他本机端口接过来——一律用 `mcp__device__*`，默认目标是会话连接的那台（输入框下方的设备芯片）。' +
    '用户说「我屏幕上 / 这台电脑 / 我这边」时先调 `devices` 看这条消息发自哪台客户端，再定操作哪台，拿不准就问。' +
    '这是用户本人的真实电脑：只做被要求的事；发消息、删除、下单、改安全设置、关闭含未保存内容的窗口前先用 AskUserQuestion 确认；遇到 UAC 提示、要输系统密码的界面、受保护内容或截图黑屏不要绕过，如实交还用户。屏幕锁着时真鼠标键盘送不进去，能走后台的（按窗口截图、uia_action、delivery:"background"）照常做，做不了的如实说。';
}

/**
 * @param {object} o
 * @param {object} o.ctx        调用者身份（设备归属按它）
 * @param {() => string} o.getLink  会话当前连接的设备 id（'' = 没连）——每次调用现取，芯片改了立刻生效
 * @param {(id:string) => void} [o.setLink]  agent 用 devices(use=…) 切换连接的设备
 * @param {() => string} [o.getSession]  会话 id（审计与设备侧「谁在操作」提示用）
 * @param {() => string} [o.getTitle]    会话标题（同上）
 * @param {() => object|null} [o.getOrigin]  当前这条用户消息的发送端（runtime/client-origins.mjs），每次调用现取
 * @param {string} [o.by]  哪个 agent 在操作（设备侧提示与审计里显示的名字，web-bridge AGENT_LABEL）：缺省 claude，Antigravity 传 agy
 */
export function makeDeviceMcp({ ctx, getLink = () => '', setLink = null, getSession = () => '', getTitle = () => '', getOrigin = () => null, by = 'claude' }) {
  const target = (want) => {
    const r = resolveDevice(ctx, { want: want || '', linked: getLink() || '' });
    if (r.error) throw new Error(r.error);
    return r.device;
  };
  const send = (d, op, args, timeoutMs, onChunk = null) => deviceDispatch(ctx, d.id, op, args, {
    timeoutMs, onChunk, by, session: getSession() || '', title: getTitle() || '',
  });
  const frameKey = () => by + ':' + (getSession() || 'new');
  const tierOf = (d) => d.client?.tier || '';
  const caps = (d) => new Set(d.client?.caps || []);

  const desktop = async (d, action, args) => {
    if (tierOf(d) === 'workspace') throw new Error(`设备「${d.name}」没开桌面控制（老客户端只开了命令与文件）——请对方更新客户端，或在托盘里勾选「允许远程桌面控制」。`);
    const slow = action === 'screenshot' || action === 'zoom' || action === 'uia_tree' || action === 'launch' || args.screenshot_after;
    const timeout = desktopWaitMs(action, args, action === 'batch' || action === 'wait_for_window' ? 120_000 : slow ? 30_000 : 20_000);
    try {
      return await send(d, 'desktop', { ...args, action, frameKey: frameKey() }, timeout);
    } catch (e) {
      if (NEW_DESKTOP_ACTIONS.has(action) && /未知桌面动作/.test(String(e?.message))) throw new Error(`设备「${d.name}」的客户端版本较旧，还不支持「${action}」——请对方更新客户端；眼下用单步 screenshot/click/type 代替。`);
      throw e;
    }
  };

  // 服务器一侧的路径：相对路径按会话工作目录；沙箱身份只能落在自己的空间里。
  const serverPath = (p) => {
    const abs = path.resolve(ctx.cwd || VAULT || os.homedir(), String(p || ''));
    if (!deliverAnywhere(ctx) && !deliverRoots(ctx, ctx.cwd, VAULT).filter(Boolean).some((r) => withinRoot(r, abs))) {
      throw new Error('服务器上的这个路径不在你的工作空间里：' + abs);
    }
    return abs;
  };

  const tools = [
    tool('devices',
      '列出用户的全部客户端：Windows 桌面客户端（这组工具能操作的电脑）与安卓 App（手机），各自的在线状态、权限档、客户端版本，' +
      '这个会话连接的是哪台电脑，以及【当前这条消息是从哪台客户端发来的】。要在用户本地做事（看他的屏幕、读写他的文件、操作他的手机）前先看这里。' +
      'history=N：再列出这个会话最近 N 条用户消息各自发自哪台。' +
      'use=设备 id 或名字：把这个会话改连到那台电脑（用户口头指定「用我的笔记本」时用）；use="none" 断开连接。',
      {
        use: z.string().optional().describe('把会话连接改到这台电脑（id 或名字）；"none" = 断开'),
        history: z.number().int().min(1).max(50).optional().describe('列出最近 N 条用户消息的发送端'),
      },
      async (a) => {
        try {
          const mine = ownDevices(ctx);
          if (a.use && setLink) {
            if (a.use === 'none') setLink('none');
            else {
              const hit = mine.find((d) => d.id === a.use || d.name === a.use || d.name.toLowerCase() === String(a.use).toLowerCase());
              if (!hit) return err(new Error(`找不到电脑「${a.use}」（手机不能连到会话，操作手机用 mcp__phoneControl__*）`));
              setLink(hit.id);
            }
          }
          const phones = phoneClients(ctx.key);
          const origin = getOrigin();
          const lookup = { desktop: (id) => mine.find((d) => d.id === id) || null, phone: (id) => phones.find((p) => p.id === id) || null };
          const out = ['这条消息发自：' + (origin ? originLabel(origin, lookup) : '未知（这一轮没有记到发送端）')];

          const linked = getLink();
          const browsers = await listDeviceBrowsers(mine);
          out.push('', '电脑（Windows 桌面客户端，这组 device 工具操作的就是它们）：');
          if (!mine.length) out.push('  还没有登记任何电脑。要让我操作你的电脑：在那台电脑上装 bridge 桌面客户端、用同一个账号登录（登录即自动登记）。');
          for (const d of mine) {
            const c = d.client || {};
            out.push('  ' + [
              d.online ? '● 在线' : '○ 离线', d.name, `[${d.id}]`,
              c.os || d.platform || '', c.version ? 'v' + c.version : '',
              d.online ? (TIER_LABEL[c.tier] || '') : (d.lastOfflineAt ? '最后在线 ' + utc(d.lastOfflineAt) : ''),
              d.sameMachine ? '与 bridge 同一台机器' : '',
              d.id === linked ? '← 本会话连接的设备' : '',
              origin && origin.kind === 'desktop' && origin.id === d.id ? '← 这条消息发自这台' : '',
            ].filter(Boolean).join('  '));
            if (d.online) out.push(...browserLines(browsers.get(d.id), d));
          }
          if (linked === 'none') out.push('  （这个会话设为不连接电脑。）');

          out.push('', '手机（安卓 App；device 工具操作不了手机——操作手机用 mcp__phoneControl__*，读写手机文件用 mcp__phone__*，这两组只在可用时才有）：');
          if (!phones.length) out.push('  还没有用过 bridge 安卓 App 的手机。');
          for (const p of phones) {
            out.push('  ' + [
              isControlOnline(ctx.key, p.id) ? '● 手机操控在线' : '○ 手机操控未连接',
              phoneName(p), `[${phoneHandle(p.id)}]`,
              p.name && p.model && p.name !== p.model ? p.model : '', p.android ? '安卓 ' + p.android : '', p.appCode ? 'App ' + p.appCode : '',
              p.lastSeenAt ? '最近在用 ' + utc(p.lastSeenAt) : '',
              origin && origin.kind === 'phone' && origin.id === p.id ? '← 这条消息发自这台' : '',
            ].filter(Boolean).join('  '));
          }

          if (a.history) {
            const sid = getSession();
            const rows = sid ? messageOrigins(ctx, sid, a.history) : [];
            out.push('', `最近 ${rows.length} 条用户消息的发送端（旧 → 新）：`);
            if (!rows.length) out.push(by && by !== 'claude' ? '  （这个分页的对话不记录每条消息的发送端；这条消息发自哪台看上面的「← 这条消息发自这台」）' : '  （还没有记录——这个功能上线之前的消息不记发送端）');
            for (const r of rows) out.push(`  ${utc(r.at)}  ${originLabel(r, lookup)}${r.text ? `  「${r.text}」` : ''}`);
          }
          return txt(out.join('\n'));
        } catch (e) { return err(e); }
      }),

    tool('inspect',
      '观察设备的 Windows 桌面。action: active_window/windows/processes/displays/cursor/screenshot/zoom/uia_tree/wait_for_window。' +
      (by === 'agy' ? 'uia_tree 默认精简分页，query 搜控件，root_ref 展开局部，compact:false 全量。' : '') +
      '优先 UIA 语义树，读不到再截图。不会点击或修改任何东西。' + COORD_RULES,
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
        max: z.number().int().min(1).max(1000).optional().describe('uia_tree/processes 最大条目，默认250'),
        query: z.string().optional().describe('uia_tree 按名称、值或 id 搜索；windows/processes 过滤词；wait_for_window 目标窗口'),
        control_type: z.string().optional().describe('uia_tree 控件类型，如 Button、ComboBox、ListItem'),
        actionable: z.boolean().optional().describe('uia_tree 仅启用的交互控件'),
        root_ref: z.number().int().positive().optional().describe('uia_tree 从上次的 ref 开始重读局部子树，depth 从这里算'),
        compact: z.boolean().optional().describe('uia_tree 精简并分页；false 返回完整树'),
        offset: z.number().int().min(0).optional().describe('精简结果跳过的匹配条数'),
        gone: z.boolean().optional().describe('wait_for_window：true=等它消失'),
        timeout_ms: z.number().optional().describe('wait_for_window 超时，默认 10000，最多 60000'),
      },
      async (a) => {
        try {
          const d = target(a.device);
          const { device, ...args } = a;
          const result = await desktop(d, a.action, args);
          const q = String(a.query || '').toLowerCase();
          if (a.action === 'windows') {
            const rows = (result.windows || []).filter((w) => !q || `${w.title} ${w.process} ${w.path} ${w.className}`.toLowerCase().includes(q));
            return txt(formatWindows(rows.slice(0, a.max || 250)));
          }
          if (a.action === 'processes') {
            const rows = (result.processes || []).filter((p) => !q || `${p.name} ${p.title} ${p.path}`.toLowerCase().includes(q));
            return txt(json(rows.slice(0, a.max || 250)));
          }
          if (a.action === 'uia_tree') return txt(formatUia(result, { ...a, compact: a.compact ?? by === 'agy' }));
          if (a.action === 'active_window') return txt(result.window ? formatWindows([result.window]) : '没有前台窗口（可能在锁屏/安全桌面）。');
          if (a.action === 'displays') return txt('显示器：\n' + (result.displays || []).map((x) => `[${x.index}]${x.primary ? ' 主屏' : ''} ${x.w}×${x.h} @${x.x},${x.y}`).join('\n'));
          if (['screenshot', 'zoom', 'cursor', 'wait_for_window'].includes(a.action)) return { content: desktopContent(a.action, result) };
          return txt(json(result));
        } catch (e) { return err(e); }
      }),

    tool('act',
      '操作设备的 Windows 桌面。优先 uia_action 或 click+ref（来自 uia_tree）；像素坐标仅作兜底。' +
      (by === 'agy' ? '点击和控件动作默认回读当前界面，readback:false 可关闭。' : '') +
      'action: launch/focus_window/set_window/close_window/move/click/double_click/triple_click/right_click/scroll/drag/type/key/uia_action/wait/batch。' +
      'move 就是悬停；drag 从 x,y（或 ref）按住拖到 to_x,to_y（或 to_ref），path 给途经点可以画折线；scroll 的 amount 是竖向、amount_x 是横向；set_window 带 state 可以最大化 / 最小化 / 还原。' +
      COORD_RULES + ' ' + DELIVERY_RULES + ' type 直接输入 Unicode 文本（中文不受输入法影响、不占剪贴板）。' + VERIFY_RULES,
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
        uiaAction: z.enum(UIA_ACTIONS).optional().describe('uia_action: focus/invoke/set_value/select/toggle/expand/collapse/scroll_into_view'),
        value: z.string().optional().describe('uia_action=set_value 的值'),
        ms: z.number().optional().describe('wait 的毫秒数，最多 10000'),
        actions: z.array(batchItem).max(30).optional().describe('batch：按顺序执行的动作列表，遇错即停。其中坐标都按调用前最近那张截图；批里截的图在批结束后才成为新基准'),
        screenshot_after: z.boolean().optional().describe('做完后截一张同目标的图一并返回（会先等界面稳定）'),
        readback: z.boolean().optional().describe('点击或 uia_action 后附焦点、下拉框与弹出选项摘要'),
        settle_ms: z.number().optional().describe('screenshot_after 前额外等待的毫秒数'),
        expect: expectSchema.optional(),
        expect_timeout_ms: z.number().optional().describe('expect 最多等多久，默认 3000，最多 15000'),
        verify: z.boolean().optional().describe('false=跳过结果确认（更快，但点空了也看不出来）'),
      },
      async (a) => {
        try {
          const d = target(a.device);
          const { device, ...args } = a;
          const result = await desktop(d, a.action, { ...args, readback: a.readback ?? by === 'agy' });
          // batch 中途停下时执行层也回 ok:false，但每一步的结果都在里面——交给 desktopResult 逐步排版标错，别吞成一句
          if (result && result.ok === false && !result.verify && a.action !== 'batch') return { content: [{ type: 'text', text: `${a.action} 未生效（窗口/元素可能已变化，重新读 windows 或 uia_tree）` }], isError: true };
          if (result && (result.landed || result.chars != null || result.keys || result.screenshot || result.shotError || result.verify || ['set_window', 'close_window', 'batch', 'launch'].includes(a.action))) return desktopResult(a.action, result);
          return txt('已执行 ' + a.action + (result && result.window ? '：' + (result.window.title || result.window.hwnd) : ''));
        } catch (e) { return err(e); }
      }),

    tool('browser', DEVICE_BROWSER_DESC,
      {
        device: deviceArg,
        browser: z.string().optional().describe('用哪个浏览器：不传 / "builtin" = 客户端内置浏览器；用户自己的浏览器填 browsers 列出的 id、名字或账号邮箱的一段（只连了一个时 "edge" / "chrome" 也行）。每次调用都要带'),
        ...browserParams(z),
        action: z.enum([...BROWSER_ACTIONS, 'browsers']).describe('浏览器动作；browsers = 列出这台电脑上能用的浏览器'),
        files: z.array(z.string()).optional().describe('upload：那台电脑上的文件绝对路径（服务器上的文件先 files(action:"push") 拷过去）'),
        save_to: z.string().optional().describe(SAVE_TO_DESC + '。存在服务器（bridge 这台）上，不是那台电脑上'),
      },
      async (a) => {
        try {
          const d = target(a.device);
          const { device, save_to, ...args } = a;
          // 截图从客户端回来后在服务器这头落盘；落点先验（沙箱身份只能落在自己的空间里），不合法就别白做动作
          let saveTo = null;
          const place = (p) => { try { return { path: serverPath(p) }; } catch (e) { return { error: String(e?.message || e) }; } };
          if (save_to != null) {
            saveTo = saveTarget(save_to, place);
            if (saveTo.error) throw new Error(saveTo.error);
          }
          const wantsUser = !BUILTIN_BROWSER.test(String(a.browser ?? ''));
          if (!caps(d).has('webbridge')) {
            if (a.action === 'browsers') return txt(`设备「${d.name}」的客户端版本较旧，只有内置浏览器（不传 browser 就是它）；要用用户自己的 Edge / Chrome，请对方更新桌面客户端。`);
            // 老客户端不认 browser 参数，会悄悄落到内置浏览器——宁可报错，别让 agent 以为在用户的浏览器里
            if (wantsUser) throw new Error(`设备「${d.name}」的客户端版本较旧，还不支持操作用户自己的浏览器（Web Bridge）——请对方更新桌面客户端；眼下只能用内置浏览器（不传 browser）。`);
          }
          const r = await send(d, 'browser', args, a.action === 'batch' || a.action === 'wait_for' ? 120_000 : 60_000);
          if (r && r.mcp && Array.isArray(r.mcp.content)) return saveTo ? saveShots(r.mcp, saveTo, place) : r.mcp;
          return txt(typeof r === 'string' ? r : json(r));
        } catch (e) { return err(e); }
      }),

    tool('shell',
      '在设备上执行一条命令（Windows=PowerShell，其余=bash），返回 stdout/stderr/退出码。需要设备开着 control 档。',
      {
        device: deviceArg,
        command: z.string().describe('要执行的命令'),
        cwd: z.string().optional().describe('工作目录（设备上的绝对路径）；默认用户主目录'),
        timeoutMs: z.number().optional().describe('超时毫秒，默认 120000，上限 300000'),
      },
      async (a) => {
        try {
          const d = target(a.device);
          const to = Math.min(300_000, Math.max(1000, Number(a.timeoutMs) || 120_000));
          const r = await send(d, 'shell', { command: a.command, cwd: a.cwd, timeoutMs: to }, to + 10_000);
          return txt(`退出码 ${r.exitCode}${r.clipped ? '（输出已截断）' : ''}\ncwd: ${r.cwd}\n\n[stdout]\n${r.stdout || '(空)'}\n\n[stderr]\n${r.stderr || '(空)'}`);
        } catch (e) { return err(e); }
      }),

    tool('files',
      '设备上的文件，以及两台机器之间搬文件。action: read/write/list/glob/grep/stat/mkdir/move/delete（作用在设备上）；' +
      'grep = 在 path（文件夹或文件）里按正则 pattern 搜文件内容，include 限定文件名（如 *.ts），自动跳过 node_modules/.git 与二进制；' +
      'read 可用 offset/limit 按行分段读（长文件不带范围时只回前 2000 行）；' +
      'pull = 把设备上的 path 拷到服务器（to，默认会话工作目录下同名文件）；push = 把服务器上的 from 拷到设备的 path。' +
      '大文件 pull/push 自动分块（上限 512MB）。',
      {
        device: deviceArg,
        action: z.enum(['read', 'write', 'list', 'glob', 'grep', 'stat', 'mkdir', 'move', 'delete', 'pull', 'push']),
        path: z.string().optional().describe('设备上的路径（绝对路径；read/write/list/grep/stat/mkdir/move/delete/pull/push）'),
        to: z.string().optional().describe('move：设备上的新路径；pull：服务器上的目标路径（相对 = 会话工作目录）'),
        from: z.string().optional().describe('push：服务器上的源文件（相对 = 会话工作目录）'),
        content: z.string().optional().describe('write 的内容'),
        encoding: z.enum(['utf8', 'base64']).optional().describe('read/write 编码，默认 utf8；二进制用 base64'),
        pattern: z.string().optional().describe('glob 的匹配式（如 **/*.mjs）；grep 时是要搜的正则'),
        cwd: z.string().optional().describe('glob 的基准目录'),
        include: z.string().optional().describe('grep：只搜文件名匹配这个通配的文件，如 *.ts 或 *.{js,mjs}'),
        ignore_case: z.boolean().optional().describe('grep：忽略大小写'),
        offset: z.number().int().optional().describe('read：从第几行开始（1 起）'),
        limit: z.number().int().optional().describe('read：读多少行'),
        recursive: z.boolean().optional().describe('delete 是否递归'),
      },
      async (a) => {
        try {
          const d = target(a.device);
          if (a.action === 'pull') return txt(await pull(d, a));
          if (a.action === 'push') return txt(await push(d, a));
          if (a.action === 'grep') return txt(await grep(d, a));
          const r = await send(d, 'fs.' + a.action, {
            path: a.path, to: a.to, content: a.content, encoding: a.encoding, pattern: a.pattern, cwd: a.cwd, recursive: a.recursive,
          }, 60_000);
          if (a.action === 'read') return txt(readText(r, a));
          if (a.action === 'write') return txt(`已写入 ${r.path}（${r.bytes} 字节）`);
          if (a.action === 'list') return txt(`${r.path}：\n` + (r.entries || []).map((e) => `${e.type === 'dir' ? '📁' : '📄'} ${e.name}${e.size != null && e.type !== 'dir' ? '  ' + e.size : ''}`).join('\n'));
          if (a.action === 'glob') return txt(`${r.matches.length} 个匹配（${r.pattern} @ ${r.cwd}）：\n` + r.matches.join('\n'));
          if (a.action === 'delete') return txt('已删除 ' + r.path + '（进了设备的回收站）');
          return txt(json(r));
        } catch (e) { return err(e); }
      }),

    tool('ports',
      '把设备上的本机端口接到服务器（端口转发）：他电脑上跑着的 dev server、本机模型的接口等。' +
      'open = 建转发并给出地址（local 是服务器上的地址，Bash/curl 与你的浏览器工具都能直接打开；用户在手机或别处看用 share 地址）；' +
      'list = 列出已有转发；close = 删掉（给 port 或 token）。只转设备的 127.0.0.1；WebSocket（热更新）暂不转，页面照常能用。',
      {
        device: deviceArg,
        action: z.enum(['open', 'list', 'close']),
        port: z.number().int().optional().describe('设备上的本机端口（open / close）'),
        label: z.string().optional().describe('备注，如「vite」「ollama」'),
        token: z.string().optional().describe('close：要删的那条转发的令牌'),
      },
      async (a) => {
        try {
          const show = (f) => `${f.deviceName || f.deviceId} 的 ${f.port} 端口${f.label ? `（${f.label}）` : ''}\n  · 服务器上访问：${f.urls.local}\n  · 分享给用户：${f.urls.preview || f.urls.path}`;
          if (a.action === 'list') {
            const list = listForwards(ctx);
            return txt(list.length ? '已有的端口转发：\n' + list.map(show).join('\n') : '还没有端口转发。');
          }
          if (a.action === 'close') {
            let tok = a.token || '';
            if (!tok && a.port) {
              const d = target(a.device);
              tok = (listForwards(ctx).find((f) => f.deviceId === d.id && f.port === a.port) || {}).token || '';
            }
            if (!tok) throw new Error('close 要给 token，或给 port（加 device）');
            const out = removeForward(ctx, tok);
            if (out.error) throw new Error(out.error);
            return txt('已删除这条端口转发，地址立即失效。');
          }
          if (!a.port) throw new Error('open 要给 port');
          const d = target(a.device);
          if (!caps(d).has('http')) throw new Error(`设备「${d.name}」的客户端版本较旧，还不支持端口转发——请对方更新客户端。`);
          const out = createForward(ctx, d.id, a.port, a.label || '');
          if (out.error) throw new Error(out.error);
          return txt((out.existed ? '这个端口已经接过了：\n' : '已接通：\n') + show(out.forward) +
            '\n设备上没有服务在监听时，访问会报「没有服务在监听」。设备在只看档时，第一次访问会在那台电脑上弹窗问用户。');
        } catch (e) { return err(e); }
      }),
  ];

  // 设备 → 服务器
  async function pull(d, a) {
    if (!a.path) throw new Error('pull 需要 path（设备上的文件）');
    const dest = serverPath(a.to || path.basename(String(a.path).replace(/[\\/]+$/, '')));
    await mkdir(path.dirname(dest), { recursive: true });
    const chunked = caps(d).has('fs.chunk');
    const fh = await open(dest, 'w');
    let offset = 0, size = -1;
    try {
      for (;;) {
        const r = await send(d, 'fs.read', chunked ? { path: a.path, encoding: 'base64', offset, length: CHUNK } : { path: a.path, encoding: 'base64' }, 120_000);
        const buf = Buffer.from(String(r.content || ''), 'base64');
        await fh.write(buf, 0, buf.length, offset);
        offset += buf.length;
        size = Number(r.size ?? r.bytes ?? offset);
        if (!chunked || r.eof || !buf.length || offset >= size) break;
        if (offset > MAX_TRANSFER) throw new Error(`文件超过 ${MAX_TRANSFER / 1048576}MB 上限`);
      }
    } finally { await fh.close(); }
    return `已从设备「${d.name}」拷到服务器：${dest}（${offset} 字节）`;
  }

  // 设备上搜文件内容（引用的文件夹按需读的主力）。老客户端没有 fs.grep：指路 shell 的 Select-String。
  async function grep(d, a) {
    if (!a.path) throw new Error('grep 需要 path（设备上的文件夹或文件）');
    if (!a.pattern) throw new Error('grep 需要 pattern（正则）');
    if (!caps(d).has('fs.grep')) {
      throw new Error(`设备「${d.name}」的客户端版本较旧，还不支持 grep——请对方更新客户端；眼下可用 shell：` +
        `Get-ChildItem -Path '<文件夹>' -Recurse -File -Include *.ts | Select-String -Pattern '<正则>' | Select-Object -First 200`);
    }
    const r = await send(d, 'fs.grep', { path: a.path, pattern: a.pattern, include: a.include, ignoreCase: !!a.ignore_case }, 90_000);
    const files = new Set((r.matches || []).map((m) => m.file)).size;
    const head = `${r.matches.length} 处匹配，${files} 个文件（/${r.pattern}/${r.ignoreCase ? 'i' : ''} @ ${r.path}，扫了 ${r.scanned} 个文件）`;
    const notes = [r.truncated && '匹配太多已截断，缩小 path 或 include 再搜', r.timedOut && '搜索超时只搜了一部分', r.skipped && `跳过 ${r.skipped} 个过大或二进制的文件`].filter(Boolean);
    return head + (notes.length ? '——' + notes.join('；') : '') + '：\n' + (r.matches || []).map((m) => `${m.file}:${m.line}: ${m.text}`).join('\n');
  }

  // read 的文本回显：带 offset/limit 按行切（带行号）；不带范围的长文件只回前 READ_MAX_LINES 行，提示怎么接着读。
  function readText(r, a) {
    const headOf = (extra) => `${r.path}（${r.bytes} 字节，${r.encoding}${extra}）：\n\n`;
    if (r.encoding !== 'utf8') return headOf('') + r.content;
    const ranged = a.offset != null || a.limit != null;
    const lines = String(r.content || '').split('\n');
    if (!ranged && lines.length <= READ_MAX_LINES && r.content.length <= READ_MAX_CHARS) return headOf('') + r.content;
    const from = Math.max(1, Number(a.offset) || 1);
    let slice = lines.slice(from - 1, from - 1 + Math.max(1, Math.min(READ_MAX_LINES, Number(a.limit) || READ_MAX_LINES)));
    let body = slice.map((l, i) => `${from + i}\t${l}`).join('\n');
    if (body.length > READ_MAX_CHARS) {   // 超长行把字数撑爆：截在最后一个整行处（一行都不完整就硬截）
      const cut = body.lastIndexOf('\n', READ_MAX_CHARS);
      body = body.slice(0, cut > 0 ? cut : READ_MAX_CHARS);
      slice = body.split('\n');
    }
    const to = from + slice.length - 1;
    const more = to < lines.length ? `；后面还有，用 offset:${to + 1} 接着读` : '';
    return headOf(`，共 ${lines.length} 行，这里是第 ${from}–${to} 行${more}`) + body;
  }

  // 服务器 → 设备
  async function push(d, a) {
    if (!a.from || !a.path) throw new Error('push 需要 from（服务器上的文件）和 path（设备上的目标路径）');
    const src = serverPath(a.from);
    const st = await fsStat(src);
    if (!st.isFile()) throw new Error('from 不是文件：' + src);
    if (st.size > MAX_TRANSFER) throw new Error(`文件超过 ${MAX_TRANSFER / 1048576}MB 上限`);
    const chunked = caps(d).has('fs.chunk');
    if (!chunked && st.size > LEGACY_MAX) throw new Error('对方客户端版本较旧，一次最多传 10MB——请对方更新客户端。');
    const fh = await open(src, 'r');
    let offset = 0;
    try {
      do {
        const len = Math.min(CHUNK, st.size - offset);
        const buf = Buffer.alloc(len);
        if (len) await fh.read(buf, 0, len, offset);
        await send(d, 'fs.write', { path: a.path, content: buf.toString('base64'), encoding: 'base64', ...(chunked ? { append: offset > 0 } : {}) }, 120_000);
        offset += len;
      } while (offset < st.size);
    } finally { await fh.close(); }
    return `已从服务器拷到设备「${d.name}」：${a.path}（${st.size} 字节）`;
  }

  // 每台在线、支持 Web Bridge 的电脑上连着哪些浏览器（并行现查，单台最多等 4 秒）
  async function listDeviceBrowsers(devices) {
    const out = new Map();
    await Promise.all(devices.filter((d) => d.online && caps(d).has('webbridge')).map(async (d) => {
      try { out.set(d.id, await send(d, 'browsers', {}, 4000)); } catch (e) { out.set(d.id, { error: String(e?.message || e) }); }
    }));
    return out;
  }

  return createSdkMcpServer({ name: 'device', version: '1.0.0', tools });
}
