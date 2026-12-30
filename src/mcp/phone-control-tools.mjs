// 「手机操控」MCP——给 Claude 的 Tier 2/3 工具（v2，09-25 翻修）。
//
// 相对 v1 的根本变化：
//   · 【多设备】同一账号可有多台手机开着操控。每个工具都可带 device；不带时按「本轮已选定 → 发起这轮对话的
//     那台 → 唯一在线那台」挑，多台又判断不了就报错让模型指定。本轮一旦选定就锁住（读屏在 A、点按跑到 B 的
//     事故不再可能），换台必须显式传 device。
//   · 【一个动作一轮】动作类工具默认在手机侧等界面稳定（无障碍事件静默）后直接带回新画面（元素清单 +
//     带编号框的截图），不用再 wait→screen 来回。
//   · 【如实】输入回读核对、提交是否生效、画面是否变化都由手机回报，这里原样转述——不再「已输入并提交」
//     而实际没提交。
//   · phone_devices = 就绪自检；phone_confirm = 子 agent 也能向用户确认高危动作。
//
//   · 【会话互斥（11-08）】每条命令带 owner（会话 id，主线程与子 agent 共用）：别的会话正在动这台手机时
//     动作被通道拒绝并报出对方；编号表被别人的读屏刷过时按编号点也会被拒（runtime/phone-control.mjs）。
//   · 动作缺省 observe:'auto'（只对报了 api>=3 的手机；旧 apk 仍按 both）：元素读得全时只回清单，截图按需附。
//   · 手机开着按应用授权时动作会以 APP_AUTH: 报错：先问用户（外壳卡片，外壳没开就在聊天里），允许了原命令重发一次。
//
// 实现分在同名目录：format（回包排版）、confirm（确认与按应用授权）、more-actions（批量 / 等条件 / 拖动 / 缩放 / 元素动作）、
// prompts（工具名单与提示词）。这里编排工具清单。
// makePhoneControlMcp({genKey, getGen, originDevice, owner}) 把工具绑定到一个 caller（只下发到这个人自己的手机）。

import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { requestPhoneControl, resolveDevice, listDevices, deviceLabel, deviceHandle } from '../runtime/phone-control.mjs';
import { getCurrentGen, genEmit } from '../runtime/gen.mjs';
import { learnApp, formatPlaybook, linkAppPkg } from '../runtime/phone-playbook.mjs';
import { obsContent, hasObservation, actionNotes, fmtReadiness } from './phone-control-tools/format.mjs';
import { confirmDanger, authorizeApp, parseAppAuth, agentName } from './phone-control-tools/confirm.mjs';
import { moreActionTools, normExpect } from './phone-control-tools/more-actions.mjs';

export { fmtObservation, fmtReadiness, fmtDeviceInfo } from './phone-control-tools/format.mjs';
export { PHONE_TOOL_NAMES, phoneOperatorAgent, PHONE_CONTROL_NUDGE } from './phone-control-tools/prompts.mjs';

const txt = (s) => ({ content: [{ type: 'text', text: s }] });
const nrm = (s) => String(s == null ? '' : s).trim().toLowerCase();
const errText = (e) => txt('手机操控失败：' + String(e?.message ?? e).slice(0, 400));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOO_OLD = '这台手机的 app 版本太旧，请更新';

// 把一张截图(base64)【内嵌到用户的聊天流】——data: URI，不走 /api/vertex/media（离线壳跨源取图会坏）。
function showShotToUser(resolveGen, b64) {
  try {
    const gen = resolveGen();
    if (!gen || gen.done || !b64) return false;
    const id = 'shot-' + randomBytes(6).toString('hex');
    genEmit(gen, { type: 'gen_media_start', id, kind: 'image' });
    genEmit(gen, { type: 'gen_media', id, kind: 'image', prompt: '手机截图', dataUrl: 'data:image/jpeg;base64,' + b64 });
    return true;
  } catch { return false; }
}

// 租约被别的会话撞上时给对方看的一句话：这一轮用户说了什么（去掉注入的标签块）+ 会话 id 前 8 位。
function turnBrief(gen) {
  let t = gen && gen.userText;
  if (Array.isArray(t)) t = t.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join(' ');
  t = String(t || '').replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 24 ? t.slice(0, 24) + '…' : t;
}
// 新 apk 的打开类动作自己会等前台切换（回包带 foreground）：认出来之后就不再先查一次前台（按 设备@app 版本记）。
const OPEN_WAITS = new Set();

// opts.confirm：替换高危动作的确认闸（别的 agent 没有 Claude 的问答卡，自己弹确认）——
//   async ({ kind, deviceId, header, question, detail, refs, owner, ownerLabel, agent }) → 是否同意；
//   kind = 'send_sms' | 'call' | 'confirm'（按应用授权在聊天里问时也用 'confirm'，deviceId 为 null）。
// opts.toUser = false：截图不往聊天里发（别的 agent 的前端不认 gen_media 帧）。
// opts.agent：claude / codex / agy / connector，随每条命令下发（手机画哪一家的标志、按应用授权记在谁头上）。
export function buildPhoneControlTools(genKey, getGen, originDevice, owner, { confirm = null, toUser: shotToChat = true, agent = 'claude' } = {}) {
  // originDevice 可以是函数：停放的 CLI 跨轮复用，每次调用现取「这条消息发自哪台手机」
  const originOf = typeof originDevice === 'function' ? originDevice : () => originDevice;
  const resolveGen = () => (getGen && getGen()) || getCurrentGen(genKey);
  // owner = 会话 id（设备租约 / 编号归属认它）；拿不到时用本实例的随机 id，至少本实例内一致。
  const fallbackOwner = 'mcp-' + randomBytes(4).toString('hex');
  const ownerOf = () => { const o = typeof owner === 'function' ? owner() : owner; return o ? String(o) : fallbackOwner; };
  const ownerLabelOf = () => { const b = turnBrief(resolveGen()); const sid = ownerOf().slice(0, 8); return b ? '「' + b + '」（' + sid + '）' : sid; };
  const who = () => ({ owner: ownerOf(), ownerLabel: ownerLabelOf(), agent });
  // 本轮锁定的设备（buildPhoneControlTools 每次 query 重建 = 每轮一份；子 agent 与主线程共用同一 MCP 实例）。
  const st = { deviceId: null };
  const pick = (want) => {
    const r = resolveDevice(genKey, { want, sticky: st.deviceId, origin: originOf(), owner: ownerOf() });
    if (r.error) throw new Error(r.error);
    const switched = st.deviceId && st.deviceId !== r.device.id;
    st.deviceId = r.device.id;
    return { d: r.device, switched, via: r.via };
  };
  const askUser = (kind, deviceId, header, question, detail, refs) => (confirm
    ? confirm({ kind, deviceId, header, question, detail, refs, ...who() })
    : confirmDanger({ genKey, deviceId, resolveGen, refs, ...who() }, header, question, detail));
  const tagOf = (d) => '【' + (d.name || d.model || deviceHandle(d)) + '】';
  const apiOf = (d) => Number(d && d.api) || 2;
  // observe 没给：报了 api>=3 的手机按 auto（截图按需附），旧 apk 不认 auto，仍按 both
  const fillObserve = (d, args) => {
    if (!args || !Object.prototype.hasOwnProperty.call(args, 'observe')) return args;
    const o = args.observe == null ? (apiOf(d) >= 3 ? 'auto' : 'both') : (args.observe === 'auto' && apiOf(d) < 3 ? 'both' : args.observe);
    return { ...args, observe: o, withScreen: o !== 'none' };
  };
  // 按应用授权：手机以 APP_AUTH: 拒了 → 问用户 → 允许了重发一次（只重发一次：再被拒就照实交回模型）。
  // 重发时带 _appOk：用户可能是在聊天里点的允许（外壳没开），手机上没有这次放行的记录，靠它记到这个会话头上
  const sendAuthorized = async (d, op, args, timeoutMs) => {
    const send = (extra) => requestPhoneControl({ genKey, deviceId: d.id, op, args: extra ? { ...args, ...extra } : args, timeoutMs, ...who() });
    try { return await send(); } catch (e) {
      const app = parseAppAuth(e);
      if (!app) throw e;
      const ok = await authorizeApp({ genKey, deviceId: d.id, ...who(), askUser: (h, q, det) => askUser('confirm', null, h, q, det) }, app);
      if (!ok) throw new Error('用户没有允许操作〈' + app.label + '〉');
      return await send({ _appOk: app.pkg });
    }
  };
  // 发给选定设备；返回 {r, d, tag, note}。note 在换台时提醒「编号作废」、沿用上次那台时说明一句。
  // opt.minApi：只有新 apk 认的命令，旧 apk 直接报版本太旧、不下发。
  const run = async (op, args, timeoutMs, want, opt = {}) => {
    const { d, switched, via } = pick(want);
    if (opt.minApi && apiOf(d) < opt.minApi) throw new Error(TOO_OLD);
    const r = await sendAuthorized(d, op, fillObserve(d, args), timeoutMs);
    const note = switched ? '（已切换到 ' + deviceLabel(d) + '，之前那台的元素编号作废）'
      : via === 'last' ? '（多台在线，沿用本会话上次操作的 ' + deviceLabel(d) + '；不是这台就传 device 换）' : '';
    return { r, d, tag: tagOf(d), note };
  };
  // 打开类动作（open_url / open_settings / share）：旧 apk 发完 intent 立刻看画面，常常还是动作前的界面。
  // 先记下动作前的前台；回包前台没变就隔 700ms 补看一次（最多 4 次），还没变就在结果头部明说「以截图为准」。
  const openAction = async (msg, op, args, a) => {
    // 补看画面用的格式：screen 不认 auto
    const mode = a.observe && a.observe !== 'auto' ? a.observe : 'both';
    let fgBefore = null, d0 = null;
    try { d0 = pick(a.device).d; } catch { /* 交给下面的 run 报错 */ }
    const known = d0 && OPEN_WAITS.has(d0.id + '@' + d0.appCode);
    if (mode !== 'none' && !known) {
      try { const s = await run('status', {}, 10_000, a.device); fgBefore = (s.r && s.r.foreground) || null; } catch { /* 旧 apk 没有 status */ }
    }
    const pack = await run(op, { ...args, ...obsArgs(a) }, 30_000, a.device);
    let r = pack.r || {};
    let warn = '';
    if (typeof r.foreground === 'boolean') {
      OPEN_WAITS.add(pack.d.id + '@' + pack.d.appCode);
      if (r.foreground === false) warn = '⚠ 等了 ' + Math.round((r.waitMs || 0) / 100) / 10 + ' 秒前台还是' + (r.package ? ' ' + r.package : '没换') + '：目标页面可能被选择器或系统框挡住，或就在原 app 里打开，以截图为准';
    } else if (mode !== 'none' && hasObservation(r)) {
      const stuck = (x) => !x.package || x.package === '?' || (fgBefore && x.package === fgBefore);
      for (let i = 0; i < 4 && stuck(r); i++) {
        await sleep(700);
        try {
          const nx = await run('screen', { format: mode, grid: true, som: true, clean: false }, 30_000, a.device);
          if (nx.r && typeof nx.r === 'object') { r = { ...r, ...nx.r }; delete r.changed; }
        } catch { break; }
      }
      if (stuck(r)) warn = '⚠ 目标页面尚未到前台（前台' + (r.package && r.package !== '?' ? '还是 ' + r.package : '读不到') + '；可能被选择器或系统框挡住、还在加载，或就在原 app 里打开），以截图为准';
    }
    return actionResult(msg + (warn ? '——' + warn : ''), { ...pack, r });
  };
  // 经验带回：按包名每轮一次，防刷屏。
  const surfaced = new Set();
  const surfaceExp = (out, pkg) => {
    const key = nrm(pkg);
    if (!key || surfaced.has(key)) return;
    const exp = formatPlaybook(pkg);
    if (!exp) return;
    surfaced.add(key);
    out.content.push({ type: 'text', text: '📒 以前记下的这个 app 的经验（参考，坐标可能随机型/布局失效，以当前画面为准；失效就 phone_learn 更新）：\n' + exp });
  };
  // 动作类的共同参数：observe（没给时 run 按设备补 auto / both）、expect（等到条件再观察）。旧 apk 只认 withScreen（只回清单）。
  const obsArgs = (a) => { const ex = normExpect(a.expect); return { observe: a.observe || null, ...(ex ? { expect: ex } : {}) }; };
  const actionResult = (msg, pack) => {
    const { r, tag, note } = pack;
    const notes = actionNotes(r);
    const pre = msg + (notes ? '。' + notes : '') + (note ? ' ' + note : '');
    if (hasObservation(r)) { const out = obsContent(r, tag, pre); surfaceExp(out, r.package); return out; }
    return txt(tag + ' ' + pre + (r && r.changed === false ? '（⚠ 元素清单和动作前一样，可能没生效——网页、画布、视频的内容不在清单里，要确认请看截图）' : ''));
  };

  const device = z.string().optional().describe('操作哪台手机：phone_devices 列出的句柄或名字。只有一台在线、或本轮已选定时可省略');
  const observe = z.enum(['auto', 'both', 'elements', 'screenshot', 'none']).optional()
    .describe('做完后带回的画面：auto(默认) = 元素清单必带，元素读得全时只回清单、读不全或画面没变等情况才附截图；要图传 both（清单+编号截图）或调 phone_screen；elements / screenshot 只要其一；none = 连续快速动作时省流量');
  const expect = z.object({
    text: z.string().optional(), gone: z.string().optional(), package: z.string().optional(), timeoutMs: z.number().optional(),
  }).optional().describe('做完后等到条件成立再看画面（不按「界面静下来」判断）：text = 出现这段文字、gone = 这段文字消失、package = 前台包名含它；timeoutMs 缺省 5000、最多 15000。等加载、等跳转时用');

  return [
    // ———————————————————————— 设备与就绪自检 ————————————————————————
    {
      name: 'phone_devices',
      description: '列出开着「手机操控」的手机，以及每台现在能不能用：无障碍（读屏/点按）、截图、Bridge 输入法、是否亮屏解锁、前台 app，还有电量、存储、网络（问这些先用它，别切到设置页去读屏），以及是否正被别的会话操控。开始一个手机任务前、或操作失败想查原因时调用。标「本轮目标」的就是不传 device 时会操作的那台。不传 device 时依次取：本轮已选定的那台 → 发起这轮对话的那台手机 → 本会话上次操作的那台（结果里注明「沿用」）→ 唯一在线的那台；都对不上且多台在线时必须传 device，拿不准用户说的是哪台就先问。本轮选定后自动锁定，换台要显式传 device。',
      schema: {},
      handler: async () => {
        try {
          const on = listDevices(genKey);
          if (!on.length) return txt('没有手机开着操控。请让用户在手机 app 的 设置 › 让 agent 操作此手机 里打开（读屏/点按还需要授予无障碍）。');
          const me = ownerOf();
          const target = resolveDevice(genKey, { sticky: st.deviceId, origin: originOf(), owner: me });
          const rows = await Promise.all(on.map(async (d) => {
            let s = null;
            try { s = await requestPhoneControl({ genKey, deviceId: d.id, op: 'status', args: {}, timeoutMs: 10_000, ...who() }); }
            catch (e) { if (!/未知操作/.test(String(e?.message))) s = { error: String(e?.message || e) }; }
            const mark = target.device && target.device.id === d.id ? (d.id === originOf() ? '  ← 本轮目标（用户正在用它发消息）' : '  ← 本轮目标') : '';
            const busy = d.lease && d.lease.owner !== me
              ? '\n  ⚠ 正被另一个会话' + (d.lease.label ? '〈' + d.lease.label + '〉' : '') + '操控（' + Math.round(d.lease.agoMs / 1000) + ' 秒前有动作）——它做完或约 90 秒没动静前，这台的动作会被拦下'
              : '';
            const head = '「' + d.handle + '」' + d.label + mark + busy;
            if (s && s.error) return head + '\n  ✗ 查询失败：' + s.error;
            const old = d.api < 3 ? '\n  △ app 版本较旧：批量、等条件、拖动、缩放、元素动作用不了，动作后总是附截图（更新 app 后可用）' : '';
            return head + '\n' + fmtReadiness(s || (d.ready ? { ...d.ready } : null)) + old;
          }));
          const tail = target.error ? '\n\n' + target.error : '';
          return txt(rows.join('\n\n') + tail);
        } catch (e) { return errText(e); }
      },
    },

    // ———————————————————————— Tier 2：意图 / 系统 ————————————————————————
    {
      name: 'phone_open_app',
      description: '打开一个 app（中文名如 微信/淘宝/设置，或包名 com.tencent.mm；内置常用映射，其余按已安装应用名匹配）。会等它真的到前台、界面稳定后带回画面；到不了前台会如实说明。',
      schema: { app: z.string().describe('app 中文名或包名'), device, observe, expect },
      handler: async (a) => {
        try {
          const pack = await run('open_app', { app: a.app, ...obsArgs(a) }, 30_000, a.device);
          const r = pack.r || {};
          if (r.pkg) linkAppPkg(a.app, r.pkg);
          let msg = '已启动 ' + (r.label || a.app) + (r.pkg ? '（' + r.pkg + '）' : '');
          if (r.foreground === false) {
            msg += hasObservation(r) && (!r.package || r.package === '?')
              ? '——⚠ 读不到当前前台（可能被系统弹框盖住），没法确认它到没到前台，请看截图'
              : '——⚠ 等了 ' + Math.round((r.waitMs || 0) / 100) / 10 + ' 秒它还没到前台（被系统拦了后台启动 / 有别的界面盖着 / 还在加载），看下面的画面判断';
          }
          const out = actionResult(msg, pack);
          // open_app 知道 名字↔包名：按名字再兜一次经验（读屏按包名反查要求先登记过包名）。
          if (!(r.pkg && surfaced.has(nrm(r.pkg))) && !surfaced.has(nrm(a.app))) {
            const exp = formatPlaybook(a.app);
            if (exp) {
              surfaced.add(nrm(a.app)); if (r.pkg) surfaced.add(nrm(r.pkg));
              out.content.push({ type: 'text', text: '📒 以前记下的「' + (r.label || a.app) + '」经验（参考，坐标可能随机型/布局失效，以当前画面为准）：\n' + exp });
            }
          }
          return out;
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_open_url',
      description: '用默认浏览器/对应 app 打开网址（http/https，或 geo:、tel: 等 scheme）。',
      schema: { url: z.string().describe('要打开的 URL'), device, observe, expect },
      handler: async (a) => { try { return await openAction('已打开 ' + a.url, 'open_url', { url: a.url }, a); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_open_settings',
      description: '打开系统设置的某一页：wifi / bluetooth / battery / location / data / display / sound / app / apps / nfc / hotspot / accessibility / input（输入法）/ storage；留空=设置首页。',
      schema: { page: z.string().optional().describe('设置子页关键字，留空=首页'), device, observe, expect },
      handler: async (a) => { try { return await openAction('已打开设置' + (a.page ? '：' + a.page : ''), 'open_settings', { page: a.page || '' }, a); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_share',
      description: '通过系统「分享」把一段文字发出去；target=目标 app（如「微信」）则直达它的分享入口，不填弹系统选择器。只分享文字。',
      schema: { text: z.string().describe('要分享的文字'), target: z.string().optional().describe('目标 app（中文名或包名）'), device, observe, expect },
      handler: async (a) => { try { return await openAction('已发起分享' + (a.target ? '到 ' + a.target : '（系统选择器）'), 'share', { text: a.text, target: a.target || '' }, a); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_clipboard_set',
      description: '把文字写进手机剪贴板（会覆盖用户原来的剪贴板内容）。输入法注入不可用时，可配合长按输入框 →「粘贴」来输入。',
      schema: { text: z.string().describe('要复制的文字'), device },
      handler: async (a) => { try { const p = await run('clipboard_set', { text: a.text }, 15_000, a.device); return txt(p.tag + ' 已写入剪贴板（' + a.text.length + ' 字）' + p.note); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_clipboard_get',
      description: '读手机剪贴板的文字。安卓 10+ 限制后台读取，常常读到空——读不到就换别的办法，别当成剪贴板真是空的。',
      schema: { device },
      handler: async (a) => { try { const p = await run('clipboard_get', {}, 15_000, a.device); const t = p.r?.text || ''; return txt(p.tag + ' ' + (t ? '剪贴板内容：\n' + t : '（读到空——可能真是空的，也可能被系统限制了后台读取）')); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_notify',
      description: '在手机上弹一条通知（标题+正文），用于提醒用户某事做完了或需要他处理（比如解锁手机、自己完成付款）。',
      schema: { title: z.string(), text: z.string(), device },
      handler: async (a) => { try { const p = await run('notify', { title: a.title, text: a.text }, 15_000, a.device); return txt(p.tag + ' 已发通知：' + a.title); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_compose_sms',
      description: '打开短信 app 并预填收件人和内容，【不发送】，由用户自己按发送。安全，无需确认。',
      schema: { to: z.string(), body: z.string(), device },
      handler: async (a) => { try { const p = await run('compose_sms', { to: a.to, body: a.body }, 15_000, a.device); return txt(p.tag + ' 已打开短信编辑界面（预填给 ' + a.to + '，未发送）'); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_send_sms',
      description: '【高危·直接发出短信】调用时会自动弹确认卡片（手机的悬浮外壳上，没开就在聊天里），用户点确认才发；不必另外确认。用户取消就别硬来，可改用 phone_compose_sms。',
      schema: { to: z.string(), body: z.string(), device },
      handler: async (a) => {
        try {
          const { d } = pick(a.device);
          const ok = await askUser('send_sms', d.id, '发送短信', agentName(agent) + ' 请求用 ' + deviceLabel(d) + ' 给 ' + a.to + ' 发短信，是否允许？', '内容：' + a.body);
          if (!ok) return txt('已取消：用户没有确认发送这条短信。');
          await sendAuthorized(d, 'send_sms', { to: a.to, body: a.body }, 15_000);
          return txt(tagOf(d) + ' ✓ 已发出短信给 ' + a.to);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_dial',
      description: '打开拨号盘并预填号码，【不拨出】。安全，无需确认。',
      schema: { number: z.string(), device },
      handler: async (a) => { try { const p = await run('dial', { number: a.number }, 15_000, a.device); return txt(p.tag + ' 已打开拨号盘并预填 ' + a.number + '（未拨出）'); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_call',
      description: '【高危·直接拨打电话】调用时会自动弹确认卡片，用户确认才拨。用户取消就改用 phone_dial。',
      schema: { number: z.string(), device },
      handler: async (a) => {
        try {
          const { d } = pick(a.device);
          const ok = await askUser('call', d.id, '拨打电话', agentName(agent) + ' 请求用 ' + deviceLabel(d) + ' 拨打 ' + a.number + '，是否允许？', '将立即拨出。');
          if (!ok) return txt('已取消：用户没有确认拨打。');
          await sendAuthorized(d, 'call', { number: a.number }, 15_000);
          return txt(tagOf(d) + ' ✓ 已拨打 ' + a.number);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_vibrate',
      description: '让手机震动一下（默认 300ms）。',
      schema: { ms: z.number().optional(), device },
      handler: async (a) => { try { const p = await run('vibrate', { ms: Math.max(1, Math.min(a.ms ?? 300, 3000)) }, 15_000, a.device); return txt(p.tag + ' 已震动'); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_speak',
      description: '让手机用系统语音把一段文字读出来。',
      schema: { text: z.string(), device },
      handler: async (a) => { try { const p = await run('speak', { text: a.text }, 15_000, a.device); return txt(p.tag + ' 已朗读：' + a.text.slice(0, 40)); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_confirm',
      description: '在执行不可撤回的动作（发消息、下单、删除、改账号/安全设置…）之前向用户确认：优先在那台手机的外壳上弹「拒绝 / 允许」卡片，外壳没开就在聊天里弹选择卡。返回用户是否同意。refs 填这次确认涉及的元素编号（手机上的卡片会避开不压住它们）。子 agent 用它代替 AskUserQuestion。',
      schema: {
        question: z.string().describe('要问用户的话，写清对象和内容，如「给 张三 发送“今晚七点见”，是否允许？」'),
        detail: z.string().optional(),
        refs: z.array(z.number()).optional().describe('这次确认涉及的元素编号（最近一次画面里的）'),
        device,
      },
      handler: async (a) => {
        try {
          let deviceId = null;
          try { deviceId = pick(a.device).d.id; } catch { /* 没设备在线也能在聊天里问 */ }
          const refs = Array.isArray(a.refs) ? a.refs.filter((n) => Number.isInteger(n) && n >= 0).slice(0, 20) : [];
          const ok = await askUser('confirm', deviceId, '确认操作', a.question, a.detail || '', refs.length ? refs : undefined);
          return txt(ok ? '用户已确认，可以执行。' : '用户没有确认（拒绝或超时）——不要执行，按用户意思换做法或停下回报。');
        } catch (e) { return errText(e); }
      },
    },

    // ———————————————————————— Tier 3：无障碍（眼睛与手）————————————————————————
    {
      name: 'phone_screen',
      description: '看手机当前画面。默认 both：元素清单（编号/文字/能力/位置，覆盖所有窗口，上层弹窗在前）+ 截图（能读到元素时截图上画了同编号的框；读不到时画坐标网格）。elements / screenshot 只要其一。toUser:true 时把一张干净截图发到用户的聊天里（用户说「给我看看屏幕」时用）。',
      schema: {
        format: z.enum(['both', 'elements', 'screenshot']).optional().describe('默认 both'),
        toUser: z.boolean().optional().describe('true=把截图内嵌发到用户聊天里'),
        device,
      },
      handler: async (a) => {
        try {
          const f = a.format || 'both';
          const pack = await run('screen', { format: f, grid: !a.toUser, som: !a.toUser, clean: !!a.toUser }, 30_000, a.device);
          const r = pack.r || {};
          let pre = pack.note || '';
          if (a.toUser && shotToChat) pre += (r.screenshot && showShotToUser(resolveGen, r.screenshot)) ? '（这张截图已发到用户聊天里）' : '（没拿到截图，没能发给用户）';
          const out = obsContent(r, pack.tag, pre);
          surfaceExp(out, r.package);
          return out;
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_tap',
      description: '点一下。by=index（默认，用最近一次画面里的编号，最准；元素已经消失/变了会直接报错，不会点空）/ text（按可见文字找可点元素，有歧义会报错）/ coord（看截图估的 0~1 比例 x,y，读不到元素的界面用这个）。做完带回新画面（缺省 observe:auto：元素读得全时只回清单，要图传 observe:"both" 或调 phone_screen）。落点被浮层盖住时手机会改走元素自己的点击，结果里写明。',
      schema: {
        by: z.enum(['index', 'text', 'coord']).optional(),
        index: z.number().optional(), text: z.string().optional(),
        x: z.number().optional().describe('by=coord：0~1 屏幕比例（也接受像素）'), y: z.number().optional(),
        device, observe, expect,
      },
      handler: async (a) => {
        try {
          const by = a.by || (a.index != null ? 'index' : a.text ? 'text' : 'coord');
          const pack = await run('tap', { by, index: a.index, text: a.text, x: a.x, y: a.y, ...obsArgs(a) }, 30_000, a.device);
          return actionResult(pack.r?.target ? '点了 ' + pack.r.target : '已点按', pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_long_press',
      description: '长按（弹出粘贴菜单、多选、拖动前的按住等）。by=index / coord（0~1 比例）。做完带回新画面。',
      schema: { by: z.enum(['index', 'coord']).optional(), index: z.number().optional(), x: z.number().optional(), y: z.number().optional(), durationMs: z.number().optional().describe('默认 650'), device, observe, expect },
      handler: async (a) => {
        try {
          const by = a.by || (a.index != null ? 'index' : 'coord');
          const pack = await run('long_press', { by, index: a.index, x: a.x, y: a.y, durationMs: a.durationMs, ...obsArgs(a) }, 30_000, a.device);
          return actionResult(pack.r?.target ? '长按了 ' + pack.r.target : '已长按', pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_swipe',
      description: '从 (x1,y1) 划到 (x2,y2)，坐标用 0~1 屏幕比例（也接受像素）。翻页/滚列表优先用 phone_scroll。',
      schema: { x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number(), durationMs: z.number().optional().describe('默认 350'), device, observe, expect },
      handler: async (a) => {
        try { return actionResult('已划动', await run('swipe', { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, durationMs: a.durationMs || 350, ...obsArgs(a) }, 30_000, a.device)); }
        catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_scroll',
      description: '滚动一块区域。direction=down 看下面的内容 / up / left / right；index=要滚的那块（清单里标「可滚」的编号）——大屏左右两栏时一定要指定；不传就滚画面里最大的可滚区域。amount 0~1 默认 0.6。会如实报告画面有没有变（没变=到头了或没滚动）。',
      schema: { direction: z.enum(['up', 'down', 'left', 'right']), index: z.number().optional(), amount: z.number().optional(), device, observe, expect },
      handler: async (a) => {
        try {
          const pack = await run('scroll', { direction: a.direction, index: a.index, amount: a.amount ?? 0.6, ...obsArgs(a) }, 30_000, a.device);
          return actionResult('已滚动（' + a.direction + '）' + (pack.r?.region ? '：' + pack.r.region : ''), pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_input',
      description: '往输入框写文字（整串一次写入，不要去屏幕键盘上逐字点）。by=focused（默认，当前聚焦的输入框；没聚焦先点一下它）/ index（清单里的输入框编号）。clear 默认 true 覆盖原内容。submit=写完顺带按：search / send / go / done / next / enter。回报会写明：走的哪条路（Bridge 输入法 / 无障碍）、回读核对是否真写进去了、提交是否生效——没核实或没生效就不要当成功，换办法（点屏幕上的搜索/发送键；或 clipboard_set + 长按输入框 + 粘贴）。',
      schema: { text: z.string(), by: z.enum(['focused', 'index']).optional(), index: z.number().optional(), clear: z.boolean().optional(), submit: z.enum(['enter', 'search', 'send', 'go', 'done', 'next']).optional(), device, observe, expect },
      handler: async (a) => {
        try {
          const pack = await run('input', { text: a.text, by: a.by || (a.index != null ? 'index' : 'focused'), index: a.index, clear: a.clear !== false, submit: a.submit || '', ...obsArgs(a) }, 30_000, a.device);
          const r = pack.r || {};
          let msg;
          if (r.path) {
            const via = r.path === 'ime' ? 'Bridge 输入法' : '无障碍';
            const ver = r.verified === true ? '回读核对：已写入' : r.verified === false ? '⚠ 回读核对：输入框里没有这段文字' : '（这个界面读不到输入框内容，无法核对，请看截图确认）';
            msg = '经' + via + '写入「' + (a.text.length > 30 ? a.text.slice(0, 30) + '…' : a.text) + '」。' + ver;
            if (r.imeReason) msg += '。没用 Bridge 输入法的原因：' + r.imeReason;
            if (a.submit) msg += r.submitted ? '。已执行提交（' + a.submit + '）——看画面确认是否真的搜索/发送了' : '。⚠ 提交没有生效：' + (r.submitNote || '这个输入框不接受该动作') + '——请点屏幕上的对应按钮';
          } else {
            msg = '已输入（旧版 app 不回报核对结果——请看画面确认' + (a.submit ? '，提交可能没生效' : '') + '）';
          }
          return actionResult(msg, pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_key',
      description: '按系统键：back 返回 / home 桌面 / recents 最近任务 / notifications 下拉通知栏 / enter 对当前输入框按回车（经输入法或无障碍，不保证每个 app 都接受）。',
      schema: { key: z.enum(['back', 'home', 'recents', 'notifications', 'enter']), device, observe, expect },
      handler: async (a) => { try { return actionResult('已按 ' + a.key, await run('key', { key: a.key, ...obsArgs(a) }, 30_000, a.device)); } catch (e) { return errText(e); } },
    },
    {
      name: 'phone_wait',
      description: '干等一会儿（毫秒，默认 800，最多 10000），给还在加载的页面时间。动作类工具已经自带「等稳定再看」，一般用不上；等某段文字出现 / 消失用 phone_wait_for 或动作的 expect。',
      schema: { ms: z.number().optional() },
      handler: async (a) => { const ms = Math.min(Math.max(a.ms ?? 800, 0), 10000); await sleep(ms); return txt('已等待 ' + ms + 'ms'); },
    },
    ...moreActionTools({ run, actionResult, obsArgs, errText, txt, device, observe, expect }),

    // ———————————————————————— 经验库 ————————————————————————
    {
      name: 'phone_recall',
      description: '查以前为某个 app 记下的操作经验（特性、做法、坑）。phone_open_app 与读屏已会自动带回，一般不用单独调。',
      schema: { app: z.string().describe('app 中文名或包名') },
      handler: async (a) => {
        try { const t = formatPlaybook(a.app); return txt(t ? '「' + a.app + '」的经验（参考，以当前画面为准）：\n' + t : '还没有「' + a.app + '」的经验记录。'); }
        catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_learn',
      description: '记一条操作经验，下次操作同一个 app 时会自动带回（这台电脑上所有驾驶 Claude 共享）。只记非显然、下次能省事的：①app 特性（读不读得到元素、哪些页禁止截图、大屏是不是双栏）；②某类任务验证有效的做法（写语义步骤，如「顶部搜索→输入联系人名→点结果里的“联系人”栏」，不要写死坐标）；③踩到的坑。写明适用的布局（如「折叠屏展开双栏」「普通手机单栏」）。同一 app+task 再记会覆盖并累计验证次数。',
      schema: {
        app: z.string().describe('app 中文名或包名'),
        task: z.string().optional().describe('任务类型，如「发消息给某人」；留空=只记 app 级特性'),
        steps: z.string().optional().describe('验证有效的语义步骤'),
        gotchas: z.string().optional().describe('坑 / 注意点'),
        traits: z.union([z.string(), z.array(z.string())]).optional().describe('app 级特性'),
      },
      handler: async (a) => {
        try { learnApp({ app: a.app, task: a.task, steps: a.steps, gotchas: a.gotchas, traits: a.traits }); return txt('已记下「' + a.app + '」' + (a.task ? '·' + a.task : '') + ' 的经验。'); }
        catch (e) { return errText(e); }
      },
    },
  ];
}

// 绑定到一个 caller 的「手机操控」MCP。originDevice = 发起这轮对话的那台手机（从手机发起时才有；传函数则每次现取）。
// owner = 本会话的稳定标识（传函数则每次现取，如 () => gen.sessionId）：用于设备租约与编号归属，不传则每个实例自带一个随机标识。
export function makePhoneControlMcp({ genKey = 'admin', getGen, originDevice, owner } = {}) {
  return createSdkMcpServer({
    name: 'phoneControl',
    version: '2.0.0',
    tools: buildPhoneControlTools(genKey, getGen, originDevice, owner, { agent: 'claude' }).map((t) => tool(t.name, t.description, t.schema, t.handler)),
  });
}
