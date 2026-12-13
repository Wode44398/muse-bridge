// dimensio 的协作驱动（见核心 src/collab/drivers.mjs）：入口 index.mjs 导出 collab: { dimensio: dimensioCollabDriver }。
//
// 读侧：在跑的轮读 runtime/collab-live.mjs 按账号缓存的 harness 回报（live 里不发请求）；项目表问这个身份的 harness 实例
// GET /api/projects（实例没在跑不拉起它，回上一次问到的那份；harness 的项目 id = 路径哈希）。
//
// 写侧（协作第 3 期 S4，从核心 runtime/session-family.mjs 的 dimensio 特例搬来）：经 familyCall（routes/harness.mjs，
// 带令牌直连这个身份的 harness 实例的 /api/family/<op>）开会话、送消息、交汇报、报子会话开工收工。
// caps.ownInbox = true：dimensio 的收件箱、连续唤醒计数、外发箱都在 harness 那边（落盘、可靠投递），bridge 不替它攒——
// 汇报 / 回执经 note 交过去，「你的某个外部子会话开工 / 收工了」经 childState 交过去。
//
// 协作配置（S5c）：harness 要知道「bridge 那边能派给哪几家、哪些文件夹开着协作（先问我、上限、协作说明）」——dimensioCollabConfig(ctx)
// 算出来，harness 起来时经 /agent/family/config 拉（routes/family.mjs），这边在协作空间变了（总线 collab.space）、实例刚起来时推
// （familyCall 'config'）。推送顺带探出 harness 认不认第 3 期的回执与「用户插手」通报（回复带 collabV ≥ 2）：认得才送这两样，
// 老 harness 照旧不送（它会把它们当普通汇报、去唤醒父会话）。

import { dimensioRuns, dimensioSessionCwd, dimensioEndedAt, dimensioRecent } from './runtime/collab-live.mjs';
import { collabInstanceFor, familyCall as realFamilyCall, lastCtxFor, setInstanceUpHook } from './routes/harness.mjs';
import { readSpaces, collabPolicy, spaceFor, globalLimits } from '@bridge/core/collab/spaces.mjs';
import { collabBrief } from '@bridge/core/collab/instructions.mjs';
import { spawnTargets, labelOf } from '@bridge/core/collab/drivers.mjs';
import { hintOf } from '@bridge/core/collab/strengths.mjs';
import { memoryForSync, memoryRules, ensureMemoryDir } from '@bridge/core/collab/memory/index.mjs';
import { busTap } from '@bridge/core/runtime/bus.mjs';
import { policyFor } from '@bridge/core/runtime/dispatch-policy.mjs';

const lastProjects = new Map();   // ctx.key → [{ id, name, path, temp? }]
const ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
// 「在干活」记号（spawn 成功、/agent/family/state 报来的）只在 harness 的在跑回报跟上来之前顶用：以 collab-live 缓存为准——
// 缓存里在跑 = 在跑；缓存看到它在记号之后收工了 = 空闲；都没有时记号最多信 MARK_GRACE_MS（harness 中途重启留下的假占用就此过期）
const MARK_GRACE_MS = 2 * 60_000;
const working = new Map();             // key|dimensio 会话 id → 开工时刻（spawn 成功、/agent/family/state 报来的）
const infoCache = new Map();           // key|sid → { at, title, state, report }
const INFO_TTL_MS = 30_000;
const INFO_MAX = 500;
const MAX_MSG = 20_000;
const BOARD_MAX = 2000;   // 看板摘要块（内核拼好的 ≤ 1500 字，这里留余量截一刀；harness 那边同样只收 ≤ 2000）
// harness 给的失败码原样交给内核（会话工具按码给不同的说法）；其余一律 start
const PASS_CODES = new Set(['refused', 'project', 'children', 'live', 'quota', 'depth']);
const K = (key, sid) => key + '|' + sid;
// harness 认第 3 期的新条目（回执、安静通报）：S5c 起 harness/server/session-family.ts 认了。实际送不送还要看这个身份的实例
// 是不是新版（harnessKnowsV2：回复里带 collabV ≥ 2；老版本的实例照旧不送）
const HARNESS_COLLAB_V2 = true;
const V2_RECHECK_MS = 5 * 60_000;   // 探过、是老版本的：这么久之后再探
const harnessV = new Map();         // ctx.key → { v, at }（v = 回复里的 collabV；0 = 探过、不认）

let familyCall = realFamilyCall;
/** 测试用：顶替经扩展直连 harness 的那一层（null = 复原）。 */
export function _setFamilyCall(fn) { familyCall = typeof fn === 'function' ? fn : realFamilyCall; }
let instanceOf = collabInstanceFor;
/** 测试用：顶替「这个身份在跑的实例」（null = 复原）。 */
export function _setInstanceOf(fn) { instanceOf = typeof fn === 'function' ? fn : collabInstanceFor; }
/** 测试用：清掉写侧的内存状态。 */
export function _resetDimensioFamily() { working.clear(); infoCache.clear(); harnessV.clear(); for (const t of pushTimers.values()) clearTimeout(t); pushTimers.clear(); pushedMemory.clear(); ensuredDirs.clear(); }

/** 记下这个身份的实例报来的协作协议版本（familyCall 的回复、它来拉配置时）。 */
export function noteHarnessCollabV(key, v) {
  if (!key) return;
  const n = Number(v) || 0;
  harnessV.set(key, { v: n, at: Date.now() });
}
const knownV2 = (ctx) => (harnessV.get(ctx?.key)?.v || 0) >= 2;

// 直连 harness 的一层：回复里带 collabV 就记下（新 harness 的 /api/family/* 都带）
async function call(ctx, op, body, timeoutMs) {
  const r = await familyCall(ctx, op, body, timeoutMs);
  try { if (r && typeof r === 'object' && r.collabV !== undefined) noteHarnessCollabV(ctx.key, r.collabV); } catch {}
  return r;
}

// 这个身份的实例认不认回执 / 通报：知道是新版就认；不知道（bridge 刚起、实例刚换）就推一次配置顺带探。回 { v2: true } / { v2: false }
// （明确是老版本：过 V2_RECHECK_MS 再探）/ { v2: null, reason }（这次没探成——网络错、超时、实例没起来——不记结论，调用方稍后重试）。
// 「明确是老版本」只认 HTTP 404（routes/harness.mjs 的 familyCall 带出的结构化状态码）：老 harness 没有 /api/family/config——
// 对不认识的 /api/* 回 JSON 404 { error:'no such endpoint …' }（回复上的 httpStatus），更老的回 404 的非 JSON 页（抛错的 status）。
// 别的不带 collabV 的回复（新版的鉴权中间件 401 { error } 之类）和其余抛错（「连不上」、超时、「dimensio 没起来」、实例数到上限、
// 在搬数据…）都只算这次没探成，交给内核重试。
async function harnessKnowsV2(ctx) {
  if (knownV2(ctx)) return { v2: true };
  const h = harnessV.get(ctx.key);
  if (h && Date.now() - h.at < V2_RECHECK_MS) return { v2: false };
  let r;
  try { r = await pushConfig(ctx); }
  catch (e) {
    const msg = String((e && e.message) || e);
    if (e && e.status === 404) { noteHarnessCollabV(ctx.key, 0); return { v2: false }; }
    return { v2: null, reason: 'dimensio 那边暂时没答（' + msg + '），稍后再送' };
  }
  if (knownV2(ctx)) return { v2: true };
  if (r && typeof r === 'object' && r.collabV === undefined && r.httpStatus === 404) { noteHarnessCollabV(ctx.key, 0); return { v2: false }; }
  return { v2: null, reason: `dimensio 没给出协议版本（${r && r.httpStatus ? 'HTTP ' + r.httpStatus : '看不懂的回复'}），稍后再送` };
}

/**
 * 给 harness 的协作配置：{ v:2, settle:true, limits, agents:[{ id, label, hint }], spaces:[{ path, askFirst, limits, brief, memberBrief, memory? }] }。
 *   limits（12-13）：账号的全局上限（四项都给，0 = 不限）——harness 给不在协作空间里的会话用；老 harness 不认这个字段。
 *   settle：这个 bridge 认「只结案」（12-06，/agent/family/send 的 settle）——harness 看到它才发；老 bridge 不带，harness 就照旧不发
 *           （老 bridge 会把它当汇报 / 回执去唤醒对方）。加字段不动版本号（老 harness 只拷认识的字段）。
 *   agents：dimensio 能派活的 bridge 那边的几家（spawnTargets，不含 dimensio 自己）；
 *   spaces：dimensio 参与的协作空间（collabPolicy(…,'dimensio').on）；limits 是这个空间生效的四项（12-13 起：空间 ← 全局 ← 内置默认叠好，
 *           0 = 不限；以前只给空间里配了的项）；brief = collabBrief(ctx, { agent:'dimensio', cwd: 空间路径 })——说明文字只有这一个来源；
 *           memberBrief = 同一处的组员版（member:true，harness 给子会话用）；memory = { dir, rules, memberRules }。
 * 出错的那一部分给空的，不抛。
 */
export function dimensioCollabConfig(ctx) {
  const agents = [];
  try {
    for (const d of spawnTargets(ctx)) {
      if (!d || d.agent === 'dimensio') continue;
      // 「适合派什么活」：用户改的 ‖ 驱动自带的 ‖ 核心默认（第 4 期 strengths.mjs）
      agents.push({ id: d.agent, label: String(d.label || labelOf(d.agent)), hint: String(hintOf(ctx, d.agent) || '') });
    }
  } catch {}
  const spaces = [];
  try {
    for (const s of readSpaces(ctx)) {
      const pol = collabPolicy(ctx, s.path, 'dimensio');
      if (!pol || !pol.on || !pol.space) continue;
      // 第 5 期：这个空间钉住了共用记忆目录就带上 memory { dir, rules }（规矩文本只有 bridge 一个来源；老 harness 只拷认识的字段）
      let memory = null;
      try {
        const info = memoryForSync(ctx, s.path, 'dimensio');
        // memberRules（12-09）：组员（被派出来的子会话）只拿的指针版规矩；老 harness 不认这个字段，照旧用 rules
        if (info && info.dir) memory = { dir: info.dir, rules: memoryRules('dimensio', info.dir), memberRules: memoryRules('dimensio', info.dir, { member: true }) };
      } catch { memory = null; }
      // memberBrief（12-09）：组员版协作说明（collabBrief 的 member:true），harness 给子会话用；老 harness 只拷认识的字段
      spaces.push({
        path: s.path, askFirst: pol.askFirst === true, limits: { ...pol.limits },
        brief: collabBrief(ctx, { agent: 'dimensio', cwd: s.path }), memberBrief: collabBrief(ctx, { agent: 'dimensio', cwd: s.path, member: true }),
        ...(memory ? { memory } : {}),
      });
    }
  } catch {}
  let limits = null;
  try { limits = globalLimits(ctx); } catch { limits = null; }
  return { v: 2, settle: true, ...(limits ? { limits } : {}), agents, spaces };
}

// 推过去的配置里有哪几个记忆目录（按账号）：dimensio 的会话开工时发现它的空间已经钉住了一个这里没有的目录，就再推一次
const pushedMemory = new Map();   // ctx.key → Set(dir)
/** 测试用：这个账号推过去（harness 收下了）的记忆目录。 */
export const _pushedMemoryOf = (key) => [...(pushedMemory.get(key) || [])];
const memoryDirsOf = (cfg) => new Set((cfg.spaces || []).map((s) => s.memory && s.memory.dir).filter(Boolean));

/** 把配置推给这个身份的实例（familyCall 'config'；实例没起会被拉起——调用方自己先看 collabInstanceFor）。回 harness 的回复。 */
export async function pushConfig(ctx) {
  const cfg = dimensioCollabConfig(ctx);
  const r = await call(ctx, 'config', cfg, 5000);
  // harness 收下了才记「这几个记忆目录推过了」：推失败（抛错、回 ok:false）不记，之后开工时照样补推
  try { if (r && r.ok === true) pushedMemory.set(ctx.key, memoryDirsOf(cfg)); } catch {}
  return r;
}

// 推送：协作空间变了（总线 collab.space）、实例刚起来（harness.mjs 的 ensure 钩子）。按账号去抖 300ms；只推给在跑的实例（不为推送拉起）。
// 用的 ctx 是这个账号最近一次用 dimensio 时的那份（harness.mjs lastCtxFor）；没见过就不推——harness 起来时会自己拉、5 分钟兜底一次。
const pushTimers = new Map();
export function schedulePush(key) {
  try {
    if (!key || pushTimers.has(key)) return;
    const t = setTimeout(() => {
      pushTimers.delete(key);
      const ctx = lastCtxFor(key);
      if (!ctx || !ctx.allowDimensio || !collabInstanceFor(ctx)) return;
      pushConfig(ctx).catch((e) => console.log('[dimensio] 协作配置没推过去：', (e && e.message) || e));
    }, 300);
    if (t.unref) t.unref();
    pushTimers.set(key, t);
  } catch {}
}
busTap((key, obj) => { if (obj && obj.type === 'collab.space') schedulePush(key); });
// 实例（重新）起来：先忘掉这个身份的版本结论（harness 可能刚被回滚成老版本、或从老版本升上来），再推一次配置重新探
export function onDimensioInstanceUp(key) { try { harnessV.delete(key); } catch {} schedulePush(key); }
setInstanceUpHook(onDimensioInstanceUp);

// 第 5 期：dimensio 的会话开工（总线 dimensio.run，live:true）——它所在协作空间的记忆目录钉住了：
//   · 这个目录在这个进程里还没建过就建（ensureMemoryDir：目录 + 骨架 MEMORY.md，之后开始监听）；
//   · 推过去的配置里还没有它（空间是开工时才旁路钉住的，那一刻没有总线信号）就再推一次配置。
// 旁听者要 O(1)：只排到下一拍做（unref 的定时器）；memoryForSync 是热路径口（只看空间条目，没钉住的它自己旁路补算，下一次开工时就有了）。
const ensuredDirs = new Set();   // ctx.key|dir
export function onDimensioRunStart(key, sid, ctx = lastCtxFor(key)) {
  try {
    if (!ctx || !ctx.allowDimensio) return;
    const cwd = dimensioSessionCwd(key, sid);
    if (!cwd) return;
    const info = memoryForSync(ctx, cwd, 'dimensio');
    if (!info || !info.dir) return;
    const k = key + '|' + info.dir;
    if (!ensuredDirs.has(k)) { ensuredDirs.add(k); ensureMemoryDir(info, ctx); }
    if (!pushedMemory.get(key)?.has(info.dir)) schedulePush(key);
  } catch {}
}
busTap((key, obj) => {
  if (!obj || obj.type !== 'dimensio.run' || obj.live !== true || !obj.sessionId) return;
  const sid = String(obj.sessionId);
  // 不挂住进程（unref）：测试进程收尾时排着的这一下不该拖住退出
  const t = setTimeout(() => onDimensioRunStart(key, sid), 0);
  if (t.unref) t.unref();
});

const available = (ctx) => !!(ctx && ctx.allowDimensio);
// normalize：bridge 这边拿不到 dimensio 实例里的模型清单（哪些厂商配了 Key 只有实例知道），只做形状校验——
// 型号 id 的写法（厂商的型号名、auto:<档>）；真正认不认由 harness 的入站 spawn 判，认不出按默认开、把原因经回复的 note 带回来。
// 档位按 harness 的 EFFORT_ORDER（harness/server/catalog.ts）
const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/;
const DIM_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const inSpace = (ctx, cwd) => { try { return !!spaceFor(ctx, cwd); } catch { return false; } };

function remember(ctx, sid, f) {
  if (!f || typeof f !== 'object') return;
  const k = K(ctx.key, sid);
  infoCache.delete(k);
  infoCache.set(k, { at: Date.now(), title: String(f.title || ''), state: f.state, report: String(f.report || '') });
  while (infoCache.size > INFO_MAX) infoCache.delete(infoCache.keys().next().value);
  if (f.state === 'idle') working.delete(k);
}
function cached(ctx, sid) {
  const c = infoCache.get(K(ctx?.key, sid));
  return c && Date.now() - c.at < INFO_TTL_MS ? c : null;
}

/** 缓存里的一条 → 在跑记录（原始形状，核心 presence.mjs normRun 再规整）。 */
export function dimensioCollabRun(rec) {
  return {
    sessionId: rec.sessionId,
    title: rec.title || '',
    userText: rec.userText || '',
    cwd: rec.cwd || '',
    startedAt: rec.startedAt || 0,
    state: 'running',
    // obj / tool：新 harness 报的要批的命令或路径原文、工具名（S3），老 harness 不带
    need: rec.waiting ? {
      kind: rec.waiting.kind === 'ask' ? 'question' : rec.waiting.kind, text: rec.waiting.text || '',
      ...(rec.waiting.obj ? { obj: rec.waiting.obj } : {}), ...(rec.waiting.tool ? { tool: rec.waiting.tool } : {}),
    } : null,
    step: rec.step || null,
    bg: 0,
    subagents: rec.subagents || 0,
    source: rec.source || null,
    model: rec.model || null,
  };
}

export const dimensioCollabDriver = {
  agent: 'dimensio',
  label: 'dimensio',
  live(ctx) {
    if (!ctx?.allowDimensio) return [];
    return dimensioRuns(ctx.key).map(dimensioCollabRun);
  },
  // 最近结局（前端落地方案 S5 的 dimensio 一半）：dimensio 的轮不走 bridge 的会话消息通知（它按自己的偏好经 /agent/events notify 提醒），
  // 核心的 collectRecent 从通知里拼不出它——由这里另给：[{ sessionId, title, cwd, at, outcome: 'done'|'error', text }]（30 分钟内，新的在前）。
  // 来源是 harness 收工那条回报带的结局（runtime/collab-live.mjs）；核心负责 ref / ws / unread 与「此刻在跑的不算」
  recent(ctx) {
    if (!ctx?.allowDimensio) return [];
    try { return dimensioRecent(ctx.key); } catch { return []; }
  },
  async projects(ctx) {
    if (!ctx?.allowDimensio) return [];
    const inst = collabInstanceFor(ctx);
    if (!inst) return lastProjects.get(ctx.key) || [];
    const r = await inst.request('GET', '/api/projects');
    if (!r.ok || !Array.isArray(r.json)) return lastProjects.get(ctx.key) || [];
    const list = r.json
      .filter((p) => p && typeof p.path === 'string' && p.path && !p.hidden)
      .map((p) => ({ id: String(p.id || ''), name: String(p.name || ''), path: p.path, ...(p.quick ? { temp: true } : {}) }));
    lastProjects.set(ctx.key, list);
    return list;
  },
  sessionCwd(ctx, sid) {
    return dimensioSessionCwd(ctx?.key, sid);
  },

  // —— 写侧 ——
  caps: { ownInbox: true, steer: true, stop: true, idRe: ID_RE },
  // 约定 ①：这一家确实有这个会话。问这个身份的 harness 实例的轻量接口 GET /api/sessions/:id/status（回 { exists }，不带对话正文）：
  //   true / false = 它说有 / 没有；
  //   undefined   = 实例没起，这次没有结论——照常往下走（投递时 familyCall 会把实例拉起来；会话真不在，harness 的 inboundDeliver
  //                 会回「这个 dimensio 会话不在了」）。这里不拉起实例（可能要 20 秒）；
  //   抛错        = 确认不了（503 会话文件读不了、连不上、超时、别的状态码）。
  // 没有 dimensio 的身份、id 写法不对 = 没有。
  async exists(ctx, sid) {
    if (!available(ctx)) return false;
    if (!ID_RE.test(String(sid || ''))) return false;
    const inst = instanceOf(ctx);
    if (!inst) return undefined;
    const r = await inst.request('GET', '/api/sessions/' + encodeURIComponent(String(sid)) + '/status', undefined, { timeoutMs: 5000 });
    if (r && r.ok && r.json && typeof r.json.exists === 'boolean') return r.json.exists;
    throw new Error(`dimensio 没答（${r && r.status ? 'HTTP ' + r.status : '连不上'}）`);
  },
  available,
  // 可选的模型与档位（collab.agents 用）：型号清单在 dimensio 实例里（哪些厂商配了 Key 只有实例知道），这里拿不到、省略；
  // 档位按 harness 的 EFFORT_ORDER
  models() {
    return { efforts: [...DIM_EFFORTS].map((id) => ({ id, label: id })) };
  },
  // auto:<档>：dimensio 自己的子 agent 调用策略（设置 › dimensio › 子 agent 调用策略）总开关与「发起新会话」范围开着时，
  // harness 的入站 spawn 自己按它换算（routeSessionModel）——原样交过去；没开就回 null，由内核按默认模型 + 按难度取的档位开
  autoTier(ctx) {
    try {
      const pol = policyFor(ctx, { scope: 'dimensio' });
      return pol && pol.enabled === true && pol.scope && pol.scope.session === true ? { native: true } : null;
    } catch { return null; }
  },
  // 同步：别家会话工具给的 model / effort 原样到这里（不再按 Claude 白名单过滤）。认不出写法的丢掉、在 note 里说一句；
  // 写法对的交给 harness（它按这个会话的厂商认型号，认不出按默认开，原因随 spawn 回复的 note 带回）
  normalize(ctx, { model, effort } = {}) {
    const out = {};
    const notes = [];
    try {
      const m = model == null ? '' : String(model).trim();
      if (m) { if (MODEL_SHAPE.test(m)) out.model = m; else notes.push(`dimensio 没认出模型「${m.slice(0, 60)}」，按默认模型开`); }
      const e = effort == null ? '' : String(effort).trim().toLowerCase();
      if (e) { if (DIM_EFFORTS.has(e)) out.effort = e; else notes.push(`dimensio 没有「${e.slice(0, 20)}」这一档推理强度，按默认档位开`); }
    } catch {}
    return { ...out, ...(notes.length ? { note: notes.join('；') } : {}) };
  },
  // 同步、不发请求：collab-live 缓存说在跑，或者「在干活」的记号还在 2 小时有效期内，任一成立就算在跑
  state(ctx, sid) {
    try {
      if (!ctx || !sid) return 'idle';
      if (dimensioRuns(ctx.key).some((r) => r && r.sessionId === sid)) return 'working';
      const at = working.get(K(ctx.key, sid));
      if (!at) return 'idle';
      if (dimensioEndedAt(ctx.key, sid) >= at) { working.delete(K(ctx.key, sid)); return 'idle'; }
      return Date.now() - at < MARK_GRACE_MS ? 'working' : 'idle';
    } catch { return 'idle'; }
  },
  // 同步：只回最近问到过的（info 的短缓存），拿不到 ''——内核再回落到父子台账里记的名字
  title(ctx, sid) {
    try { return cached(ctx, sid)?.title || ''; } catch { return ''; }
  },
  async info(ctx, ids) {
    if (!available(ctx) || !Array.isArray(ids) || !ids.length) return {};
    try {
      const r = await call(ctx, 'info', { ids: ids.slice(0, 20) }, 8000);
      const sessions = (r && r.sessions) || {};
      for (const [sid, f] of Object.entries(sessions)) remember(ctx, sid, f);
      return sessions;
    } catch { return {}; }
  },
  async report(ctx, sid, max = 6000) {
    if (!available(ctx)) return '';
    const s = await dimensioCollabDriver.info(ctx, [sid]);
    return String((s[sid] && s[sid].report) || '').slice(0, max);
  },
  async read(ctx, sid) {
    const s = await dimensioCollabDriver.info(ctx, [sid]);
    const f = s[sid] || {};
    return { title: String(f.title || ''), running: f.state === 'working', messages: f.report ? [{ role: 'assistant', text: String(f.report) }] : [] };
  },
  // 开会话：harness 自己拼信封（它那边的收件箱与提示词），所以交过去的是原始的 prompt / background，不是内核拼好的 text。
  // 时限 60 秒，和 ackMs 赛跑：ackMs 先到就回 pending，之后拿到 id 经 onSession 补登（没开成经 onFail 告诉内核）。
  async spawn(ctx, req = {}) {
    if (!available(ctx)) return { ok: false, code: 'unavailable', reason: 'dimensio 没开（或你的账号没有 dimensio），开不了 dimensio 会话' };
    const p = req.parent || {};
    const body = {
      parent: p.sid, parentTitle: p.title || '', parentName: p.name || '', title: req.title, prompt: req.prompt, background: req.background || '',
      ...(req.project ? { project: String(req.project) } : {}), ...(req.model ? { model: req.model } : {}), ...(req.name ? { name: req.name } : {}),
      ...(p.agent && p.agent !== 'claude' ? { parentAgent: p.agent } : {}),
      ...(req.effort ? { effort: req.effort } : {}),
      ...(req.callId ? { call: req.callId } : {}),
      // 新会话在 bridge 看来是第几层（内核给了才带；harness 记在链接上、和它自己算的取大，见 harness session-family.ts depthOf）
      ...(Number.isInteger(req.depth) && req.depth >= 2 && req.depth <= 64 ? { depth: req.depth } : {}),
      // 发起方的工作目录：只在它在协作空间里时给（harness 没给 project 时，它要是 dimensio 登记过的项目就开在那里）；空间外请求体同原来
      ...(req.cwd && inSpace(ctx, req.cwd) ? { cwd: String(req.cwd) } : {}),
    };
    const done = call(ctx, 'spawn', body, 60_000).then((r) => {
      if (!r || !r.ok || !ID_RE.test(String(r.id || ''))) return { ok: false, code: PASS_CODES.has(r && r.code) ? r.code : 'start', reason: (r && r.error) || 'dimensio 没开成' };
      working.set(K(ctx.key, r.id), Date.now());
      return {
        ok: true, id: r.id, title: r.title || '', name: r.name || '',
        // harness 认不出型号 / 档位时按默认开，原因带回来（S5c）；老 harness 不带
        ...(r.note ? { note: String(r.note).slice(0, 300) } : {}),
        ...(r.project && r.project.name ? { project: { id: String(r.project.id || ''), name: String(r.project.name), path: String(r.project.path || ''), dimensio: true } } : {}),
      };
    }, (e) => ({ ok: false, code: 'start', reason: 'dimensio 那边没答：' + ((e && e.message) || e) }));
    const ackMs = Number(req.ackMs) > 0 ? Number(req.ackMs) : 20_000;
    let timer = null;
    const tick = new Promise((res) => { timer = setTimeout(() => res(null), ackMs); if (timer.unref) timer.unref(); });
    const first = await Promise.race([done, tick]);
    clearTimeout(timer);
    if (first) return first;
    // 时限到了还没回：先回 pending，结果到了再补登 / 报失败
    done.then((r) => {
      try { if (r.ok) req.onSession?.(r.id); else req.onFail?.(r.reason); } catch {}
    });
    return { ok: true, id: null, pending: true };
  },
  // 送消息：原样交给 harness（它那边判在跑插话 / 空闲唤醒 / 先存着），回它给的 how
  async deliver(ctx, sid, text, opts = {}) {
    if (!available(ctx)) return { ok: false, reason: 'dimensio 没开（或你的账号没有 dimensio），送不到那个会话' };
    const from = Array.isArray(opts.from) ? opts.from[0] : opts.from;
    try {
      const r = await call(ctx, 'deliver', {
        from, fromName: opts.fromName || '', fromTitle: opts.fromTitle || '', to: sid, kind: 'message', text: String(text ?? '').slice(0, MAX_MSG),
        ...(opts.fromAgent && opts.fromAgent !== 'claude' ? { fromAgent: opts.fromAgent } : {}),
        ...(opts.call ? { call: opts.call } : {}), ...(opts.receipt ? { receipt: true } : {}),
      });
      if (r && r.ok) return { ok: true, how: ['inserted', 'woke', 'queued', 'held'].includes(r.how) ? r.how : 'queued' };
      return { ok: false, reason: (r && r.error) || 'dimensio 没收下' };
    } catch (e) { return { ok: false, reason: 'dimensio 那边没答：' + ((e && e.message) || e) }; }
  },
  // 汇报 / 回执交给它自己的收件箱（它那边落盘的收件箱接着管唤醒）。送不到（实例正在重启）抛出来，由内核按退避重试
  async note(ctx, sid, item = {}) {
    if (!available(ctx)) return { ok: false, reason: 'dimensio 没开' };
    // 回执与「用户自己在子会话里聊」的安静通报（notice）是第 3 期的新条目：只送给认得它们的 harness（S5c 起的版本；老版本会把它们
    // 当普通汇报、唤醒父会话），老版本照旧不送。父会话派的那轮被用户插过话（driver=user，但不是 notice）照常送
    // 这次探不成（网络错、超时、实例没起来）：不丢，交回内核按退避重试（noteToOwn 认 retry）
    if (item.receipt || item.notice) {
      if (!HARNESS_COLLAB_V2) return { ok: true, skipped: true };
      const k = await harnessKnowsV2(ctx);
      if (k.v2 === null) return { ok: false, retry: true, reason: k.reason };
      if (!k.v2) return { ok: true, skipped: true };
    }
    const r = await call(ctx, 'deliver', {
      from: item.from, fromName: item.name || '', fromTitle: item.title || '', to: sid, kind: 'note', status: item.status || 'done', text: String(item.text || ''),
      ...(item.fromAgent && item.fromAgent !== 'claude' ? { fromAgent: item.fromAgent } : {}),
      ...(item.call ? { call: item.call } : {}), ...(item.receipt ? { receipt: true } : {}), ...(item.driver === 'user' ? { driver: 'user' } : {}),
      ...(item.notice ? { notice: true } : {}),
      // 第 4 期：收信的是工作组的规划者时，内核把看板摘要块放在 item.board（withBoard）；harness 接在它唤醒整包的末尾。
      // 不升协议版本：老 harness 忽略不认识的字段（没有摘要而已）
      ...(typeof item.board === 'string' && item.board ? { board: item.board.slice(0, BOARD_MAX) } : {}),
    });
    if (r && r.ok === false) return { ok: false, reason: r.error || '' };
    return { ok: true };
  },
  // 父会话在 dimensio 那边的、bridge 这边的子会话开工 / 收工了（它等「子会话都停下」才被汇报唤醒）
  async childState(ctx, parentSid, childSid, isWorking) {
    if (!available(ctx)) return;
    await call(ctx, 'state', { sid: childSid, working: !!isWorking }, 8000);
  },
  // dimensio 经 /agent/family/state、汇报告诉这边：它的某个会话开工 / 收工了
  noteState(ctx, sid, isWorking) {
    if (!ctx || !sid) return;
    if (isWorking) working.set(K(ctx.key, sid), Date.now());
    else working.delete(K(ctx.key, sid));
  },
  // 改运行设置（12-13，内核 session-family/control.mjs 的 configureFor / configureSession：父会话的 configure_session、bridge 操作
  // chat.configure）：harness 的 /api/family/configure 落在那个会话的配置快照上，同 dimensio 输入框的型号菜单（harness
  // session/switches.ts setSessionModel）——空闲时当场重建，在跑时这一轮照旧、下一轮开跑前重建。harness 的适配器、工具表、预算都按型号
  // 建在会话状态上，一轮中途不换，所以恒回 'next'。model / effort 已经过 normalize 的形状校验，null = 回到默认；认不认（这个会话的厂商
  // 有没有这个型号、auto:<档> 的调用策略开没开）由 harness 判，认不出回原因、什么都不改。老 harness 没有这个接口（404）照实说。
  async configure(ctx, sid, opts = {}) {
    if (!available(ctx)) return { ok: false, reason: 'dimensio 没开（或你的账号没有 dimensio），改不了 dimensio 会话' };
    if (!ID_RE.test(String(sid || ''))) return { ok: false, reason: 'dimensio 会话 id 不对' };
    const val = (v, n) => (v === null || v === '' ? null : String(v).slice(0, n));
    const body = { sid };
    if (opts.model !== undefined) body.model = val(opts.model, 120);
    if (opts.effort !== undefined) body.effort = val(opts.effort, 20);
    if (!('model' in body) && !('effort' in body)) return { ok: false, reason: '没有要改的：给 model 或 effort 至少一项' };
    const OLD = '这个 dimensio 实例还没有改会话设置的接口（dimensio 重启到新版本后才有）：告诉用户去 dimensio 页里那个会话的模型选择器里改';
    let r;
    try { r = await call(ctx, 'configure', body, 15_000); }
    catch (e) { return { ok: false, reason: e && e.status === 404 ? OLD : 'dimensio 那边没答：' + ((e && e.message) || e) }; }
    if (!r || r.ok !== true) {
      if (r && r.collabV === undefined && r.httpStatus === 404) return { ok: false, reason: OLD };
      return { ok: false, reason: (r && r.error) || 'dimensio 没改' };
    }
    const notes = [];
    if (r.running === true) notes.push('那个 dimensio 会话正在跑：这一轮按原来的设置跑完，下一轮起用新的。');
    if (typeof r.note === 'string' && r.note) notes.push(r.note.slice(0, 300) + '。');
    return {
      ok: true, applied: 'next',
      // 模型只在要改时回（回到默认时回落到的那个）；档位总回——只换模型时它会按新型号收档
      ...(opts.model !== undefined && typeof r.model === 'string' ? { model: r.model } : {}),
      ...(typeof r.effort === 'string' ? { effort: r.effort } : {}),
      ...(notes.length ? { note: notes.join('') } : {}),
    };
  },
  // 停：新协议 /api/family/stop（harness 那边第 3 期 S5c 才加；之前回「停不了」）
  async stop(ctx, sid) {
    if (!available(ctx)) return { ok: false, wasRunning: false, reason: 'dimensio 没开' };
    try {
      const r = await call(ctx, 'stop', { sid }, 8000);
      if (r && r.ok) { working.delete(K(ctx.key, sid)); return { ok: true, wasRunning: r.wasRunning !== false }; }
      return { ok: false, wasRunning: false, reason: (r && r.error) || 'dimensio 没停' };
    } catch (e) { return { ok: false, wasRunning: false, reason: String((e && e.message) || e) }; }
  },
};
