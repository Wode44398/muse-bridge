// POST /api/chat — dispatches to the per-agent runner based on `agent`.
// POST /api/answer — the AskUserQuestion bridge (Claude branch).
// Claude 的入参夹紧（模型白名单、附件路径守卫）在这里做；其余 agent（vertex / antigravity / codex）
// 属于功能扩展，准入在这里判，入参夹紧在扩展自己的 chat 钩子里（见 modules/registry.mjs）。

import { readBody } from '../runtime/body.mjs';
import { filterAttachmentPaths } from '../runtime/attachment-guard.mjs';
import { deviceById } from '../runtime/device-registry.mjs';
import { handleAnswer } from '../runtime/questions.mjs';
import { handlePhoneResult } from '../runtime/phone-bridge.mjs';
import { deviceIdFromReq, modelFromUA } from '../runtime/phone-control.mjs';
import { describeOrigin, notePhoneClient } from '../runtime/client-origins.mjs';
import { runClaudeChat } from '../agents/claude.mjs';
import * as claudeProjects from '../claude-projects.mjs';
import { createSessionWorktree } from '../claude-worktrees.mjs';
import { claudeSetting } from '../runtime/claude-settings.mjs';
import { CLAUDE_MODELS, CLAUDE_EFFORTS, splitUltracode } from '../config/capabilities.mjs';
import { isCustomModelId, customEffortOk, customOwner } from '../runtime/claude-providers.mjs';
// 官方型号 + 自定义 API 的 custom:<服务>:<模型>（存在与否、谁能用由 runClaudeChat 判，给人话报错）
const claudeModelOk = (m) => CLAUDE_MODELS.has(m) || isCustomModelId(m);
import { AGENT_BY_ID, agentOfChat } from '../config/agents.mjs';
import { GEMINI_RETIRED } from './gemini-retired.mjs';
import { moduleChat } from '../modules/registry.mjs';
import { billingUser, quotaBlock } from '../runtime/quota.mjs';
import { noteTurnStart } from '../users.mjs';
import { writeSseHeaders, sseWrite } from '../runtime/sse.mjs';
import { UPLOADS, MODEL } from '../config/index.mjs';
import { contextFor, replayHeadersOf, INTERNAL_IDENTITY } from '../runtime/identity.mjs';
import { backgroundFor, userSpoke } from '../runtime/background-session.mjs';
import { leaveBackground } from '../runtime/claude-background.mjs';
import { crossLane } from '../runtime/principal.mjs';
import { findExternalHolder, canTakeOver, releaseExternalHolder } from '../runtime/external-holder.mjs';
import { findGenBySession } from '../runtime/gen.mjs';
import { setQueueReplayer, fakeRequest, fakeResponse, listQueue, enqueue, enqueueFront, peekItem, removeItem, moveItem, clearQueue, drain as drainQueue } from '../runtime/claude-queue.mjs';
import { getLimitResume, setLimitAutoContinue } from '../runtime/limit-resume.mjs';
import { FAMILY_REQ } from '../runtime/session-family.mjs';
import { projectSourceNote } from './project-mode.mjs';
import { isLegacyBlank, isModeShape, modeFor } from '../runtime/claude-modes.mjs';
import { registerPermissionRoutes } from '../runtime/permissions.mjs';
import { supersedeOffer } from '../runtime/session-proposals.mjs';
import { startTurnTiming, markTurn, handedTurn } from '../runtime/turn-timing.mjs';
import { normSpeed } from '../runtime/speed-tier.mjs';

// 内部字段 pluginOrigin（插件应用页面开的会话，plugins/page-chat.mjs）：只认带进程内身份标记（INTERNAL_IDENTITY）的请求、
// 只对新会话。清洗：插件 id / 应用 id 照命名规则，标签一行、≤60 字。不合格 = 不打标。
export function pluginOriginFor(req, parsed, { sessionId } = {}) {
  if (sessionId || !req || !req[INTERNAL_IDENTITY]) return null;
  const o = parsed && parsed.pluginOrigin;
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const plugin = String(o.plugin || '');
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(plugin)) return null;
  const app = /^[a-z][a-z0-9-]{0,31}$/.test(String(o.app || '')) ? String(o.app) : null;
  return { plugin, app, label: String(o.label || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) };
}

// 内部字段 viaAgent（别的 agent 经 bridge 操作 chat.send 发来的这一轮，agent-api/ops/chat.mjs 按调用方 env.instance 带上）：
// 同 pluginOrigin 只认进程内请求，网络上来的 body 写了也不认。值只认几个 agent id；插件事件 turn.start / turn.end 的 via、
// 插件消息改写与提示的 turn.via 据此知道「这条不是用户本人发的」。排队消息重放不经内部请求，不带 via。
const VIA_AGENTS = ['agy', 'dimensio', 'codex'];
// bridge 里的某个会话经 bridge 操作（mcp__bridge__call 的 chat.send）发来的请求：不是真人。只认进程内请求（INTERNAL_IDENTITY），
// 客户端 JSON 里带了也不算（伪造不了）。
export function viaSessionFor(req, parsed) {
  return !!(req && req[INTERNAL_IDENTITY] && parsed && parsed.viaSession === true);
}
export function viaAgentFor(req, parsed) {
  if (!req || !req[INTERNAL_IDENTITY]) return '';
  const v = parsed && parsed.viaAgent;
  return VIA_AGENTS.includes(v) ? v : '';
}

// 这条请求的发起客户端（请求头 + JSON 体；排队消息重放时是当初那条的）。
export function clientOf(headers, parsed, url = '/api/chat') {
  const ua = String((headers && headers['user-agent']) || '');
  // 悬浮胶囊（原生 ClaudeStream）发起的轮带 source:'capsule'——记到 gen 并经 /api/active
  // 透出，手机网页端的镜像轮询据此不挂载（挂载预热/胶囊指令不该把 claude 分页拽进对话）。
  const source = parsed.source === 'capsule' ? 'capsule' : undefined;
  // 发起客户端是不是手机 App（离线 apk WebView / 原生胶囊）——决定要不要给 Claude 注入
  // 手机文件/手机操控能力（电脑网页端注了也用不了，Claude 只会误宣称能操作手机）。
  // 新前端显式带 client:'apk'|'web'（有原生桥=apk）；旧 apk 的本地 bundle 没这字段 →
  // 用 Android WebView UA 的 "; wv)" 标记兜底；原生胶囊轮（source:capsule）必是手机。
  // QQ bot / Routines / 管理台代聊都不带 client 且非 WebView UA → 一律按网页端处理。
  const fromPhone = parsed.client === 'apk' || source === 'capsule'
    || (parsed.client === undefined && /;\s?wv\)/.test(ua));
  // 发起这轮的是【哪一台】手机（同账号多台手机都开着操控时，手机操控默认操作它）：新 apk 的 WebView UA
  // 带 BridgeDevice/<id>、胶囊请求带 X-Bridge-Device 头；旧 apk 退到 UA 里的机型号。与操控长轮询同一套算法。
  const originDeviceId = fromPhone ? deviceIdFromReq({ url: url || '/api/chat', headers: headers || {} }) : 'legacy';
  const originDevice = originDeviceId === 'legacy' ? undefined : originDeviceId;
  // 发起这轮的【桌面客户端】（瘦客户端里的网页带上壳登记的设备 id）：新会话默认连它——对标官方
  // 「从这台电脑发起的云会话」。归属在 claude.mjs 里核对（只认本账号自己的设备）。
  const fromComputer = typeof parsed.fromComputer === 'string' && /^d-[0-9a-f]{6,24}$/.test(parsed.fromComputer) ? parsed.fromComputer : undefined;
  // 窄屏网页（手机浏览器）：内嵌图表按手机宽度出图（mcp/visualize.mjs vizPlatform）。
  const narrow = parsed.narrow === true;
  return { ua, source, fromPhone, originDevice, fromComputer, narrow };
}

// 插话也带上那条消息的客户端形态（agents/claude/turn-ledger.mjs 的 setTurnOrigin，插话只升不降）：手机文件工具、出图平台按它现判。
export const steerClient = (headers, parsed, url) => { const c = clientOf(headers || {}, parsed || {}, url); return { phone: c.fromPhone, narrow: c.narrow }; };

// 这条消息从哪台客户端发来（runtime/client-origins.mjs）：不进提示词，agent 要在用户本地做事时用 devices 工具现查。
// 桌面客户端只认这个身份自己、没吊销的设备；手机顺手记进手机名册（机型从 UA 抠）。
export function chatOrigin(ctx, { headers, body, url, family = null }) {
  const c = clientOf(headers || {}, body || {}, url);
  const d = c.fromComputer ? deviceById(c.fromComputer) : null;
  const computer = d && !d.revoked && (d.owner || 'admin') === ctx.key ? { id: d.id, name: d.name } : null;
  const phoneModel = c.fromPhone ? modelFromUA(c.ua) : '';
  if (c.fromPhone && c.originDevice) {
    const m = c.ua.match(/Android ([\d.]+)/);
    try { notePhoneClient(ctx.key, c.originDevice, { model: phoneModel, android: m ? m[1] : '' }); } catch {}
  }
  return describeOrigin({ headers: headers || {}, fromPhone: c.fromPhone, phoneId: c.originDevice || '', phoneModel, computer, capsule: c.source === 'capsule', narrow: c.narrow, family });
}

/** 这一轮能不能插话。刚登记在跑、插话口还没挂上的先等它挂上（或这一轮收尾）再答。 */
async function steerable(live) {
  if (live && !live.done && typeof live.steer !== 'function' && live.ready) await Promise.race([live.ready, live.settled]);
  return !!live && !live.done && typeof live.steer === 'function';
}

export function registerChatRoutes(router, { authOk, identify }) {
  // 排队消息的内部重放（claude-queue.mjs）：一轮收尾后把合并好的排队消息当成一条新 POST 走本路由。
  // 成功的状态码在 SSE 头写出那一刻就定了（200 = 已开跑），不必等这一轮跑完；失败的等响应写完，带回正文进日志。
  // rq.family（会话派生 / 会话间消息，session-family.mjs）挂在假请求的对象属性上——客户端发来的 JSON 伪造不了它。
  // 回传 res：发起方要盯着这条流看它到底开跑了没有（SSE 头 200 之后也可能紧跟一个错误帧就收了）。
  setQueueReplayer((rq) => new Promise((resolve) => {
    const fr = fakeRequest(rq);
    if (rq.queuedAt) startTurnTiming(fr, rq.queuedAt);   // 排队重放：计时从入队算起，等上一轮的时间也记进去
    if (rq.family) fr[FAMILY_REQ] = rq.family;
    const fs = fakeResponse();
    const wh = fs.writeHead;
    fs.writeHead = (code, ...rest) => { wh(code, ...rest); if (code < 400) resolve({ status: code, res: fs }); return fs; };
    fs.on('close', () => resolve({ status: fs.statusCode, detail: (fs.chunks || []).join('') }));
    chatHandler(fr, fs).catch(() => resolve({ status: 500 }));
  }));

  // —— 排队消息管理：列出 / 删除 / 放回输入框（take）/ 排序 / 立即发送（promote）/ 全部清除 ——
  router.on('GET', '/api/claude/queue', (req, res, url) => {
    const id = identify(req);
    if (id.kind === 'none' || id.kind === 'share') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('unauthorized'); return; }
    const ctx = contextFor(id);
    const sid = String(url.searchParams.get('session') || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items: sid ? listQueue(ctx.key, sid) : [] }));
  });
  router.on('POST', '/api/claude/queue', async (req, res) => {
    const id = identify(req);
    if (id.kind === 'none' || id.kind === 'share') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('unauthorized'); return; }
    const ctx = contextFor(id);
    let b; try { b = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    const sid = String(b.session || '');
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!/^[0-9a-fA-F-]{8,}$/.test(sid)) return reply(400, { error: 'bad session' });
    const op = String(b.op || '');
    if (op === 'remove' || op === 'take') {
      const r = removeItem(ctx.key, sid, String(b.id || ''));
      return reply(200, { items: r.items, ...(op === 'take' ? { item: r.item } : {}) });
    }
    if (op === 'move') return reply(200, { items: moveItem(ctx.key, sid, String(b.id || ''), b.to) });
    if (op === 'clear') return reply(200, { items: clearQueue(ctx.key, sid) });
    if (op === 'promote') {
      // 立即发送（官方 promoteQueuedMessage）：这一轮还在跑 → 从队列取出、改成插话推进去，不打断；
      // 没在跑 → 直接把这一条发出去开新一轮。
      const itemId = String(b.id || '');
      const live = findGenBySession(ctx.key, sid);
      if (live && !live.done && crossLane(ctx, live)) return reply(200, { items: listQueue(ctx.key, sid), deferred: true });   // 代发的一轮里来的：不插，照旧排着
      const queued = !!peekItem(ctx.key, sid, itemId);
      if (await steerable(live)) {
        const it = peekItem(ctx.key, sid, itemId);
        // 先把附件读好再出队：读的时候这一轮可能收尾、别的设备也可能把它取走
        const pin = it && await live.steerPin?.(it.text, it.attachments);
        if (it && live.done) {
          // 发不出但它已经不在队列里 = 收尾时的自动发送先把它带走了，也算发出去了
          const ok = await drainQueue(ctx.key, sid, [itemId]) || !peekItem(ctx.key, sid, itemId);
          if (ok && userSpoke(req)) leaveBackground(ctx, sid);
          return reply(ok ? 200 : 409, { items: listQueue(ctx.key, sid), sent: ok });
        }
        const r = removeItem(ctx.key, sid, itemId);
        if (!r.raw) return reply(404, { error: '该排队消息已不存在', items: r.items });
        const uuid = live.steer({ message: r.raw.text, attachments: r.raw.attachments, pin, origin: chatOrigin(ctx, { headers: r.raw.headers, body: r.raw.body, url: r.raw.url }), client: steerClient(r.raw.headers, r.raw.body, r.raw.url) });
        // 用户在队列里点「立即发送」= 真人在这一轮中途插话：记下，派活方收到的汇报带 driver="user"（session-family 的 turnEndedCore）
        if (uuid) { live.userTouched = true; if (userSpoke(req)) leaveBackground(ctx, sid); return reply(200, { items: r.items, steered: true, uuid }); }
        // 插不进（这一轮恰好在收尾 / 挂起等后台任务）：放回队首，收尾后第一个发
        enqueueFront(ctx.key, sid, r.raw);
        return reply(200, { items: listQueue(ctx.key, sid), deferred: true });
      }
      // 等插话口的时候这一轮收了尾：收尾时的自动发送可能已经把它带走，那也算发出去了
      const ok = await drainQueue(ctx.key, sid, [itemId]) || (queued && !peekItem(ctx.key, sid, itemId));
      if (ok && userSpoke(req)) leaveBackground(ctx, sid);
      return reply(ok ? 200 : 409, { items: listQueue(ctx.key, sid), sent: ok });
    }
    return reply(400, { error: 'unknown op' });
  });

  // —— 撤回插话：Claude 读到之前把它从这一轮里抽回来，原文与附件交还输入栏（agents/claude.mjs 的 gen.unsteer）——
  router.on('POST', '/api/claude/unsteer', async (req, res) => {
    const id = identify(req);
    if (id.kind === 'none' || id.kind === 'share') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('unauthorized'); return; }
    const ctx = contextFor(id);
    let b; try { b = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const sid = String(b.session || '');
    const uuid = String(b.uuid || '');
    if (!/^[0-9a-fA-F-]{8,}$/.test(sid) || !/^[0-9a-fA-F-]{8,}$/.test(uuid)) return reply(400, { error: 'bad request' });
    const live = findGenBySession(ctx.key, sid);
    if (!live || typeof live.unsteer !== 'function') return reply(409, { ok: false, reason: 'read', error: 'Claude 已读取此消息' });
    const r = await live.unsteer(uuid);
    if (!r.ok) return reply(409, { ok: false, reason: r.reason, error: r.reason === 'unknown' ? '此插话已无法撤回' : 'Claude 已读取此消息' });
    return reply(200, r);
  });

  // —— 5 小时限额「重置后自动继续」（limit-resume.mjs）：卡片读状态 / 勾选框开关 ——
  router.on('GET', '/api/claude/limit-resume', (req, res, url) => {
    const id = identify(req);
    if (id.kind === 'none' || id.kind === 'share') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('unauthorized'); return; }
    const ctx = contextFor(id);
    const sid = String(url.searchParams.get('session') || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ state: sid ? getLimitResume(ctx.key, sid) : null }));
  });
  router.on('POST', '/api/claude/limit-resume', async (req, res) => {
    const id = identify(req);
    if (id.kind === 'none' || id.kind === 'share' || id.kind === 'snap') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('unauthorized'); return; }
    const ctx = contextFor(id);
    let b; try { b = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end('bad json'); return; }
    const sid = String(b.session || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ state: setLimitAutoContinue(ctx.key, sid, b.on === true) }));
  });

  // 权限模式：GET/POST /api/claude/permission-mode（会话中切模式 / 新会话草稿记文件夹默认，见 runtime/permissions.mjs）
  registerPermissionRoutes(router, { identify });

  router.on('POST', '/api/chat', (req, res) => chatHandler(req, res));
  // 新会话预热（claude.mjs 的 SPARE_MS）：「新对话」输入框获得焦点/开始打字时，前端带上与发送【完全相同】
  // 的选项（模型/effort/项目/开关…，只是没有 message）打这里。选项解析与 /api/chat 同一段代码，
  // 预热进程的启动参数才和随后那条真消息对得上。立即回 202，预热在后台进行；不适用的情形回 204。
  router.on('POST', '/api/chat/prewarm', (req, res) => chatHandler(req, res, { prewarm: true }));
  async function chatHandler(req, res, { prewarm = false } = {}) {
    if (!prewarm) startTurnTiming(req);
    const id = identify(req);
    // share = 公开只读分享身份：任何 agent 都不给（以前只拦 none，/w/ 链接的访客能在分享的文件夹里跑 Claude、还能写）。
    // snap = 插件沙箱：它的轮只走 runtime/headless-turn.mjs，主对话不收。
    if (id.kind === 'none' || id.kind === 'share' || id.kind === 'snap') {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('unauthorized');
      return;
    }
    const ctx = contextFor(id);

    let parsed;
    try {
      // 服务端自己发起的轮（会话派生 / 会话间消息，FAMILY_REQ 只挂在进程内的假请求上）：开子会话可以把附带文件的全文
      // 放进第一条消息（mcp/session-tools.mjs 的 files，最多 80 万字），1MB 装不下；网上来的请求照旧 1MB
      parsed = JSON.parse(await readBody(req, req[FAMILY_REQ] ? 16_000_000 : undefined));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('bad json');
      return;
    }
    markTurn(req, 'body');

    const message = prewarm ? '' : String(parsed.message ?? '').trim();
    const sessionId = parsed.sessionId ? String(parsed.sessionId) : undefined;
    // 预热只给主机 admin 的新会话 Claude 对话：续聊已有停放的 CLI；注册用户不预热（每个约 300MB）；
    // worktree 新会话要先切出新目录，cwd 事先不知道。
    if (prewarm && (sessionId || ctx.kind !== 'admin' || ctx.sandbox || parsed.worktree === true
      || (typeof parsed.agent === 'string' && ![null, 'claude'].includes(agentOfChat(parsed.agent))))) {
      res.writeHead(204);
      res.end();
      return;
    }
    // 悬浮胶囊（原生 ClaudeStream）发起的轮带 source:'capsule'——记到 gen 并经 /api/active
    // 透出，手机网页端的镜像轮询据此不挂载（挂载预热/胶囊指令不该把 claude 分页拽进对话）。
    const { source, fromPhone, originDevice, fromComputer, narrow } = clientOf(req.headers, parsed, req.url);
    // agent 准入统一看 ctx.agents（= ctx.allow*）：全局开关（设置「Agent」页）∩ 按人授权（控制台「用户」页）∩
    // 是否支持多用户（agy / codex 的工具调用在进程内部执行、绕过沙箱守卫，只给管理员）。
    const denied = (label) => {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: label + ' 未启用，或你的账号没有使用权限' }));
    };
    // Gemini 对话 2026-11-04 下线：老 apk 仍可能发 agent:'vertex'，同样显式 410（中文说明老 apk 直接显示）。
    if (parsed.agent === 'vertex' || parsed.agent === 'gemini') {
      res.writeHead(410, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: GEMINI_RETIRED }));
      return;
    }
    // 新分页走 agent:'agy'；对仍发 agent:'antigravity' 的请求显式回 410，避免静默回落进默认 Claude 分支。
    if (parsed.agent === 'antigravity') {
      res.writeHead(410, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Antigravity 已下线' }));
      return;
    }
    // 功能扩展的 agent（codex）：扩展没装 = 这个 agent 不可用，同样回 403。
    const extAgent = typeof parsed.agent === 'string' ? agentOfChat(parsed.agent) : null;   // 认不出的一律按 Claude（同旧行为）
    if (extAgent && extAgent !== 'claude') {
      const handler = moduleChat(parsed.agent);
      if (!handler || !ctx.agents.includes(extAgent)) return denied(AGENT_BY_ID[extAgent].label);
      // 附件守卫（attachment-guard.mjs）同 Claude 分支；扩展可追加自己的根（Codex / agy 的项目目录）。
      const attachments = (extraRoots = [], extraExact = []) => filterAttachmentPaths(parsed.attachments, {
        allowAnywhere: ctx.kind === 'admin',
        roots: [ctx.uploads, ctx.cwd, ...extraRoots],
        exactRoots: [ctx.cwd, ...extraExact],
      });
      // 额度（开源路线 S2-6，runtime/quota.mjs）：扩展 agent（Gemini）的对话轮和 Claude 同一道闸、同一个账本，开跑即记。
      // 这一轮花的是他自己的账号（由扩展说）：不占服主给他的额度
      const billTo = (message || (Array.isArray(parsed.attachments) && parsed.attachments.length)) && !handler.selfPaid?.(ctx, { sessionId, parsed }) ? billingUser(ctx) : null;
      if (billTo) {
        const block = quotaBlock(billTo);
        if (block) { writeSseHeaders(res); sseWrite(res, { type: 'error', kind: 'quota', title: block.title, message: block.message }); res.end(); return; }
        try { noteTurnStart(billTo); } catch {}
      }
      // client：这条消息从哪台客户端发来（扩展 agent 的设备工具 / 内嵌图表按它定默认设备与出图宽度）
      const client = {
        fromPhone: fromPhone === true, fromComputer: fromComputer || '', narrow: narrow === true,
        origin: chatOrigin(ctx, { headers: req.headers, body: parsed, url: req.url }),
      };
      parsed.background = backgroundFor(req, parsed, { sessionId, ctx });
      return handler(req, res, { parsed, message, sessionId, ctx, attachments, client, billed: !!billTo });
    }
    const model = claudeModelOk(parsed.model) ? parsed.model : (MODEL || undefined);
    // 自定义 API 的模型：推理强度是它自己的档位表（设置 › Claude › 模型服务，档位 id 自由起名），按那张表收
    const effortOk = (e) => CLAUDE_EFFORTS.has(e) || (isCustomModelId(model) && customEffortOk(model, e, customOwner(ctx)));
    // Ultracode 与档位独立（请求体 ultracode:true）；旧写法 effort:'ultracode' 拆成 xhigh + Ultracode
    const picked = splitUltracode(effortOk(parsed.effort) ? parsed.effort : undefined, parsed.ultracode);
    const effort = picked.effort;
    // Ultracode = 常驻动态工作流（Workflow 派一群子 agent，成本倍增器）：没有命令行的成员在 planTurn 里关掉
    const ultracode = picked.ultracode;
    // 速度档（12-12）：speed = 想要的档（'standard' | 'fast' | 'ultrafast'），老客户端只带 fast: true 当作 'fast'。
    // fast 留作「不是 Standard」给老的下游（sidecar、预热、插件）用；按型号算生效档在 planTurn
    const speed = normSpeed(parsed.speed, parsed.fast === true);
    const fast = speed !== 'standard';
    // 会话级选择器记忆：记「用户显式选了什么」而非 clamp 后的回落值——没选就存 null，
    // 恢复时选择器回到「默认」态，服务端默认将来变了也跟着走。
    // 新会话草稿里选的形态：项目对话，或插件登记的运行模式（runtime/claude-modes.mjs；这个身份用得了才收，用不了按普通对话）
    const draftShape = sessionId ? null : parsed.shape === 'project' ? 'project' : isModeShape(parsed.shape) && !isLegacyBlank(ctx, parsed.shape) && modeFor(ctx, parsed.shape) ? parsed.shape : null;
    const chatPrefs = {
      model: claudeModelOk(parsed.model) ? parsed.model : null,
      effort: effort || null,
      ultracode,
      fast,
      // 想要的速度档（不是 Standard 才带，老的 sidecar 形状不变）；fast 照旧记，老前端读它
      ...(speed !== 'standard' ? { speed } : {}),
      // 会话级输出风格（新会话在发第一条前从加号菜单选的；续聊的覆盖存在 chat-prefs 里，这里不带）。
      // 只收像风格名的字符串，claude-turn-settings 再按可选清单下发。带 sessionId 的一律不收：请求随带的风格
      // 优先级高于 chat-prefs 里的会话覆盖，限额续跑 / 排队重放的旧请求体会把用户后来改的覆盖悄悄撤回去。
      ...(!sessionId && typeof parsed.outputStyle === 'string' && /^[\w .()-]{1,80}$/.test(parsed.outputStyle) ? { outputStyle: parsed.outputStyle } : {}),
      // 新会话在输入框下方的设备芯片里选的设备（设备 id / 'none'）。同理只收新会话：续聊改设备走 /api/devices/link。
      ...(!sessionId && typeof parsed.computer === 'string' && /^(none|d-[0-9a-f]{6,24})$/.test(parsed.computer) ? { computer: parsed.computer } : {}),
      // 项目模式（运行档位 › 项目，runtime/project-mode.mjs）：新会话草稿里选的形态。同理只收新会话——续聊按 chat-prefs 记的形态。
      ...(draftShape ? { shape: draftShape } : {}),
    };
    // 新会话草稿里选的系统提示词预设（用量环面板）；续聊按会话记着的，改它走 /api/claude/prompt-presets/session
    const promptPreset = !sessionId && isLegacyBlank(ctx, parsed.shape) ? 'blank' : !sessionId && typeof parsed.promptPreset === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(parsed.promptPreset) ? parsed.promptPreset : undefined;
    const research = parsed.research === true; // 深度研究模式
    // 输入建议（官方 prompt suggestion）：新前端开着开关才带 suggest:true——老 apk 不带就不生成，
    // 免得白挂进程、白花额度去算一条没人看得见的建议。
    const suggest = parsed.suggest === true;
    // 号池智能路由的无缝重发：新前端带 autoRetry:true 表示「撞额度墙被自动换号时，我会自己重发这条」——
    // 服务端这才把失败那条从上下文里分叉掉。老 apk 不带：照旧报错，用户手动重试，上下文不动。
    const autoRetry = parsed.autoRetry === true;
    // 权限模式：新会话草稿里选的（续聊用会话自己的记忆，前端不带）。取值与夹紧在 runtime/permissions.mjs。
    // 只认新会话：限额自动续跑 / 会话唤醒会把首条请求的 body 原样重放、只补上 sessionId，草稿里选的模式（比如计划）
    // 不能跟着它压过会话自己的记忆。
    const permissionMode = !sessionId && typeof parsed.permissionMode === 'string' ? parsed.permissionMode.slice(0, 40) : undefined;
    // 项目对话（协调者）：新会话由请求带来，续聊由 runClaudeChat 按 chat-prefs 认。会话派生开出来的子会话不收（讨论串是普通会话）。
    // 定时任务开的新会话也能是项目对话（routines-runner 的 family origin 'routine'）；别的会话间重放照旧不收
    const fam0 = req[FAMILY_REQ] && req[FAMILY_REQ].origin;
    // 插件运行模式（'mode:…'）另外认会话派生：开子会话的 mode 参数写进首轮请求体（session-family.spawnChildNow），父会话的请求体从不带它
    const shape = draftShape && (!fam0 || fam0.kind === 'routine' || (fam0.kind === 'spawn' && isModeShape(draftShape))) ? draftShape : undefined;
    // 转成项目（普通对话档位菜单里的「转成项目」）：新项目对话以原会话为背景，首条消息前面附一张「原会话」卡（routes/project-mode.mjs）
    const fromNote = shape === 'project' && !prewarm && typeof parsed.fromSession === 'string' && /^[0-9a-fA-F-]{8,}$/.test(parsed.fromSession) ? await projectSourceNote(ctx, parsed.fromSession).catch(() => '') : '';
    // Claude 项目制（与 codex 同构，项目=工作空间路径=运行 cwd）：
    // 新会话按 claudeProjectId 选项目（缺省=「工作空间」默认项目，胶囊/旧客户端零改动）；
    // 续聊按 transcript 所在目录反查项目——会话的 cwd 一经建立不可改，忽略客户端传值。
    let claudeProject = null;
    if (sessionId) {
      claudeProject = claudeProjects.locateSessionProject(ctx.claudeProjects, ctx, sessionId);
    } else if (parsed.claudeProjectId) {
      claudeProject = claudeProjects.getProject(ctx.claudeProjects, ctx, String(parsed.claudeProjectId));
      if (!claudeProject) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: '项目不存在或无权访问' }));
        return;
      }
    }
    // 会话派生（服务端内部重放才有 family，见 session-family.mjs）：新开的子会话就在父会话的工作目录里跑
    //（同一个检出、同一个项目；父会话在 worktree 里就同一个 worktree）；start_session 带 project 时是那个项目的目录。
    // 路径照样过一遍授权。
    const family = req[FAMILY_REQ] && req[FAMILY_REQ].origin ? req[FAMILY_REQ] : null;
    if (family && !sessionId && family.cwd) {
      // 子会话开了自己的 worktree（start_session use_worktree）：带上 name / root / 所属项目，worktree 会话帧与工作台都完整
      const fw = family.worktree && family.worktree.branch ? family.worktree : null;
      const pid = (fw && fw.projectId) || family.projectId || '';
      claudeProject = { ...(pid ? { id: pid } : {}), path: family.cwd, ...(fw ? { worktree: { branch: fw.branch, ...(fw.name ? { name: fw.name } : {}), ...(fw.root ? { root: fw.root } : {}) } } : {}) };
    }
    if (claudeProject) {
      try { claudeProject = { ...claudeProject, path: claudeProjects.authorizeProjectPath(ctx, claudeProject.path) }; }
      catch (e) {
        res.writeHead(e?.status || 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e?.message || '项目路径不可用' }));
        return;
      }
    }
    // worktree 勾选框（输入栏分支胶囊右半）：新会话先从项目当前 HEAD 切一个 git worktree，
    // 整轮以它为 cwd（claude-worktrees.mjs）。只认新会话——续聊的 cwd 由 transcript 定死；
    // 临时对话的桶不给（一次性空桶不是仓库）。没选项目 = 默认工作空间。
    if (!sessionId && parsed.worktree === true) {
      let base = claudeProject;
      if (!base) {
        const def = claudeProjects.listProjects(ctx.claudeProjects, ctx)[0];
        try { base = def ? { ...def, path: claudeProjects.authorizeProjectPath(ctx, def.path) } : null; } catch { base = null; }
      }
      if (base && !base.quick) {
        try {
          // 分支前缀与起点跟设置走（Git 与拉取请求：branchPrefix / worktreeBaseRef）
          // worktreeFrom = 指定从哪个分支切（定时任务的「分支」设置）；没给就按设置的起点
          const from = typeof parsed.worktreeFrom === 'string' ? parsed.worktreeFrom.trim().slice(0, 200) : '';
          const wt = await createSessionWorktree(ctx.claudeProjects, base, { prefix: claudeSetting(ctx, 'branchPrefix'), baseRef: claudeSetting(ctx, 'worktreeBaseRef'), ...(from ? { startPoint: from } : {}) });
          claudeProject = { ...base, path: claudeProjects.authorizeProjectPath(ctx, wt.cwd), worktree: { name: wt.name, branch: wt.branch, root: wt.root } };
        } catch (e) {
          res.writeHead(e?.status || 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: e?.message || '创建 worktree 失败' }));
          return;
        }
      }
    }
    // 附件守卫（attachment-guard.mjs）：沙箱身份只收本人 uploads / 工作空间（cwd）/
    // 已授权项目内的路径；admin（桌面壳/主机本人）放行任意存在的绝对路径——
    // 桌面拖拽零拷贝引用（拖 20GB 目录进聊天不复制字节，agent 拿原路径按需读）。
    // 设备文件夹引用（device://，runtime/device-refs.mjs）只收这个身份自己、没吊销的设备。
    let claudeProjectRoots = [];
    if (ctx.kind !== 'admin' && ctx.claudeProjects) {
      try { claudeProjectRoots = claudeProjects.listProjects(ctx.claudeProjects, ctx).map((p) => p?.path).filter(Boolean); } catch {}
    }
    const claudeExact = [ctx.cwd, claudeProject?.path, ...claudeProjectRoots].filter(Boolean);
    const attachments = filterAttachmentPaths(parsed.attachments, {
      allowAnywhere: ctx.kind === 'admin',
      roots: [ctx.uploads, ...claudeExact],
      exactRoots: claudeExact,
      deviceRefOk: (id) => { const d = deviceById(id); return !!d && !d.revoked && d.owner === ctx.key; },
    });
    if (!message && !attachments.length && !prewarm) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('empty message');
      return;
    }

    if (!ctx.allowClaude) return denied('Claude');
    // 插话 / 稍后发送（官方 Code 页：Claude 工作中按回车 = 插话，Ctrl+Enter = 排队）。
    // 只在这个会话正有一轮在跑时生效。没在跑（恰好刚收尾）回 409 not_running，由前端改走普通发送——
    // 官方是宿主内直接落成普通发送；这里请求方按 JSON 收，不能半路换成直播流。
    if (sessionId && (parsed.priority === 'next' || parsed.priority === 'later')) {
      const live = findGenBySession(ctx.key, sessionId);
      const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      // 「新会话 / 在这里做」卡还在等、用户没点卡直接发了新消息：卡作废，工具调用照官方告诉 Claude 先处理这条新消息
      if (live && !live.done) supersedeOffer(live);
      // 管理员代发的不插进成员本人正在跑的那一轮（那一轮花得了他自己的 Key）：改成排在它后面，另按代发开一轮
      const later = parsed.priority === 'later' || (!!live && crossLane(ctx, live));
      if (!later && await steerable(live)) {
        const pin = await live.steerPin?.(message, attachments);
        const uuid = live.steer({ message, attachments, pin, origin: chatOrigin(ctx, { headers: req.headers, body: parsed, url: req.url }), client: steerClient(req.headers, parsed, req.url) });
        if (uuid) {
          // 真人在这一轮中途插话：记下（别的 agent 经 chat.send 代发的插话不算，见 viaAgentFor；bridge 里的会话经 chat.send
          // 给自己插的话也不算——agent-api 只在进程内请求上带 viaSession，见 viaSessionFor；内核自己的插话不走这里）
          if (!viaAgentFor(req, parsed) && !viaSessionFor(req, parsed)) live.userTouched = true;
          if (userSpoke(req, parsed)) leaveBackground(ctx, sessionId);
          handedTurn(req, sessionId, 'steer');
          return reply(200, { ok: true, steered: true, uuid });
        }
      }
      if (later && live && !live.done) {
        const headers = replayHeadersOf(req);
        try {
          const r = enqueue(ctx.key, sessionId, { message, attachments, body: parsed, headers, url: req.url });
          if (userSpoke(req, parsed)) leaveBackground(ctx, sessionId);
          return reply(200, { ok: true, queued: true, item: r.item, items: r.items });
        } catch (e) {
          return reply(e?.status || 400, { error: e?.message || '排队失败' });
        }
      }
      return reply(409, { code: 'not_running', error: '本轮已结束' });
    }
    // 单写者：这个会话正开在 Desktop / 终端 CLI 里（进程活着）就不 resume，免得 jsonl 分叉、
    // 这一轮在对方下一轮之后从历史里消失（external-holder.mjs）。
    // Desktop 只是开着（空闲）时可「接管」：前端带 takeoverHolder=<pid> 重发，这里核对后结束那个空闲进程再续聊。
    // 只给主机 admin（结束的是这台电脑上的进程）。
    if (sessionId) {
      let holder = findExternalHolder(sessionId);
      const mayTakeOver = ctx.kind === 'admin' && !ctx.sandbox;
      let takeoverFailed = false;
      if (holder && mayTakeOver && Number(parsed.takeoverHolder) === holder.pid && canTakeOver(holder)) {
        const r = await releaseExternalHolder(sessionId, holder.pid).catch(() => ({ ok: false }));
        holder = findExternalHolder(sessionId);
        takeoverFailed = !r.ok || !!holder;
      }
      if (holder) {
        const takeover = mayTakeOver && canTakeOver(holder);
        const error = takeoverFailed
          ? `未能结束 ${holder.label} 中的会话进程。请在 ${holder.label} 中关闭此会话后重试。`
          : takeover
            ? `此会话在 ${holder.label} 中处于打开状态（未在生成）。继续发送将结束 ${holder.label} 中的空闲会话进程；之后在 ${holder.label} 中发消息时会重新载入完整对话。`
            : holder.status === 'busy'
              ? `此会话正在 ${holder.label} 中生成回复，两端同时续聊会导致对话分叉。请待其完成并在 ${holder.label} 中关闭此会话后再返回继续。`
              : `此会话在 ${holder.label} 中处于打开状态，两端同时续聊会导致对话分叉。请先在 ${holder.label} 中关闭此会话（或退出），再返回继续。`;
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'held_elsewhere', holder, takeover, error }));
        return;
      }
    }
    // 用户本人在后台会话里接着聊：转为普通会话。会话之间派的、服务端替他续跑的都不算。
    if (sessionId && !family && userSpoke(req, parsed)) leaveBackground(ctx, sessionId);
    // 项目 cwd 生效方式：覆写 ctx.cwd 传入——runClaudeChat 的 query cwd / resume 清理 /
    // 沙箱围栏全部吃 ctx.cwd，一处覆写全链路一致。默认项目 path === ctx.cwd，等价原行为。
    // homeRoot 保留身份原本的文件根（覆写前的 cwd）：产物文件夹卡要靠它算「在文件页里的位置」。
    // worktree 会话另带 worktree:{cwd,branch}——session 帧透给前端，工作台当场切到 worktree。
    const claudeCtx = claudeProject
      ? { ...ctx, cwd: claudeProject.path, homeRoot: ctx.cwd, ...(claudeProject.id ? { projectId: claudeProject.id } : {}), ...(claudeProject.worktree ? { worktree: { cwd: claudeProject.path, branch: claudeProject.worktree.branch, ...(claudeProject.worktree.name ? { name: claudeProject.worktree.name, root: claudeProject.worktree.root } : {}) } } : {}) }
      : ctx;
    if (prewarm) {
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      runClaudeChat(req, null, {
        message: '', sessionId: undefined, model, effort, ultracode, fast, speed, chatPrefs, attachments: [], research, suggest, source, fromPhone, narrow, originDevice, fromComputer, autoRetry,
        ctx: claudeCtx, prewarm: true, permissionMode, shape, promptPreset,
      }).catch((e) => console.log('[claude] prewarm failed:', e && e.message));
      return;
    }
    // 5 小时限额重置后自动继续（limit-resume.mjs）：撞墙时要把这条请求原样留着，到点在服务端重放
    //（身份头同 claude-queue 的排队消息）。
    // limitResume = 这一轮本身就是自动续跑发的（重放时 body 带上），不当成「人接手了」。
    // restartResume = 服务意外重启后的自动继续（restart-resume.mjs）发的第几次：同样是没人在场的自动轮（不取消归档、
    // 不替用户开会话、不顶掉同会话正在跑的轮），次数随台账带到下一条命，连续续跑靠它封顶。
    // netResume 不留：它只对那一次续跑作数，别的续法拿这条请求重放时带着会被当成过期的
    const { netResume: netTry, ...replayBody } = parsed;
    const limitReplay = {
      headers: replayHeadersOf(req),
      url: req.url,
      body: replayBody,
    };
    const restartResume = !sessionId ? 0 : Math.max(0, Math.min(9, Number(parsed.restartResume) | 0));
    // netResume = 网络恢复后的自动继续（net-resume.mjs）发的第几次，待遇同 restartResume；封顶由它自己的清单管
    const netResume = !sessionId ? 0 : Math.max(0, Math.min(99, Number(netTry) | 0));
    // 插件应用页面开的会话（plugins/page-chat.mjs 经 internalRequest 代发）：只认带进程内身份标记的请求——
    // 网络上来的请求在 body 里写 pluginOrigin 一律忽略，冒充不了「某插件应用替你开的会话」（那会让插件页面能续聊它）。
    // 只对新会话生效：续聊沿用开会话时打的标。
    const pluginOrigin = pluginOriginFor(req, parsed, { sessionId });
    const viaAgent = viaAgentFor(req, parsed);
    return runClaudeChat(req, res, {
      message: fromNote ? fromNote + '\n\n' + message : message, sessionId, model, effort, ultracode, fast, speed, chatPrefs, attachments, research, suggest, source, fromPhone, narrow, originDevice, fromComputer, autoRetry,
      origin: chatOrigin(ctx, { headers: req.headers, body: parsed, url: req.url, family }),
      limitReplay, limitResume: parsed.limitResume === true || restartResume > 0 || netResume > 0, restartResume, netResume,
      ctx: claudeCtx,
      family,
      permissionMode, shape, promptPreset,
      ...(pluginOrigin ? { pluginOrigin } : {}),
      ...(backgroundFor(req, parsed, { sessionId, ctx }) ? { background: true } : {}),
      ...(viaAgent ? { viaAgent } : {}),
    });
  }

  router.on('POST', '/api/answer', (req, res) => handleAnswer(req, res, { identify }));
  // 档 2 手机文件桥：手机执行 phone_cmd 后回传结果（仿 /api/answer）。
  router.on('POST', '/api/phone-result', (req, res) => handlePhoneResult(req, res, { identify }));
}
