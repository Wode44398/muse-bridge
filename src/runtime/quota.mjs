// 额度（三端拆分 P4；开源路线 S2-6「号池不被一个人吃光」）：注册用户受「每天 / 最近 7 天」的轮数与花费上限约束，
// 另有每天的媒体 / 视频次数；全服注册用户合计、每个成员各自同时在跑的轮数也可以设上限。
// 默认额度在策略（runtime/policy.mjs，控制台「额度与注册」），个人覆盖在账号上（users.setQuota）。
//
// 算谁的账（billingUser；不等于 ctx.scope——scope 是数据和池归谁，见 principal.mjs）：
//   · 注册用户的轮 → 他本人（管理员代他发的也算他的：数据落他的目录、记他的账，「是谁发的」在 ctx.actor）；
//   · 管理员自己、插件沙箱 → 不记、不限（插件沙箱的用量由 plugins/chat.mjs 记在插件自己的账本里）。
// 服务账号（QQ 机器人这类管理员自己的程序）不吃默认额度，只有单独给它设的才算；成员的高消耗功能开关也不管它。
// 统一闸门：Claude 对话（agents/claude.mjs）、定时任务与「立即运行」（runtime/routines-runner.mjs）、Gemini 对话
//（routes/chat.mjs 扩展 agent 分支）、媒体生成（vertex 扩展的生成端点与 Claude 的媒体工具）。
// 管理员代聊（routes/admin.mjs /api/admin/user/chat）的轮同样查被代的人的额度、记他的账，Claude 与 Gemini 一个口径；
// 只是那一轮不按成员的高消耗功能开关管（memberRules），媒体的按次计数也不记（admitUsage）。
import { getPolicy, LIMIT_KEYS } from './policy.mjs';
import { getUser, usageWindow, noteUsageEvent, refundUsageEvent } from '../users.mjs';

// 这个人实际生效的额度：默认打底（服务账号没有默认），个人覆盖里写了的键覆盖（0 = 这一项对他不限）。
export function limitsFor(name) {
  const rec = getUser(name);
  const out = rec && rec.service === true ? {} : { ...getPolicy().quota };
  const own = rec?.quota;
  if (own && typeof own === 'object') {
    for (const k of LIMIT_KEYS) {
      if (!(k in own)) continue;
      const v = Number(own[k]);
      if (v > 0) out[k] = v; else delete out[k];
    }
  }
  return out;
}

export function quotaState(name) {
  const { today, week } = usageWindow(name);
  return { limits: limitsFor(name), today, week, timezone: getPolicy().timezone, features: memberFeaturesFor(name) };
}

const money = (v) => '$' + (Math.round(v * 100) / 100).toFixed(2);
const TAIL = '如需更多额度，请联系管理员。';

// 开跑前查一次：超了返回 { title, message }（直接给人看），没超返回 null。
export function quotaBlock(name) {
  const { limits: l, today, week } = quotaState(name);
  if (l.dayTurns && today.turns >= l.dayTurns) {
    return { title: '今日额度已用尽', message: `今日已运行 ${today.turns} 轮，单日上限 ${l.dayTurns} 轮，次日 0 点恢复。${TAIL}` };
  }
  if (l.dayCostUsd && today.costUsd >= l.dayCostUsd) {
    return { title: '今日额度已用尽', message: `今日已用 ${money(today.costUsd)}，单日上限 ${money(l.dayCostUsd)}，次日 0 点恢复。${TAIL}` };
  }
  if (l.weekTurns && week.turns >= l.weekTurns) {
    return { title: '近 7 日额度已用尽', message: `近 7 日已运行 ${week.turns} 轮，上限 ${l.weekTurns} 轮；最早一日的用量移出 7 日窗口后逐步恢复。${TAIL}` };
  }
  if (l.weekCostUsd && week.costUsd >= l.weekCostUsd) {
    return { title: '近 7 日额度已用尽', message: `近 7 日已用 ${money(week.costUsd)}，上限 ${money(l.weekCostUsd)}；最早一日的用量移出 7 日窗口后逐步恢复。${TAIL}` };
  }
  return null;
}

// ---- 成员的高消耗功能 ----
const ALL_ON = Object.freeze({ fast: true, ultracode: true, ctx1m: true, media: true, video: true });
// 某个账号名能用哪些（服务账号 / 不存在的名字按全开算——后者只会出现在管理员视角）
export function memberFeaturesFor(name) {
  const rec = name ? getUser(name) : null;
  if (!rec || rec.service === true) return { ...ALL_ON };
  return { ...getPolicy().member };
}

// 这一轮按成员规则管不管：注册用户自己发起的（不是服务账号、不是管理员代发）。
const isMemberTurn = (ctx) => !!ctx && ctx.kind === 'user' && !!ctx.user && ctx.service !== true && ctx.actor !== 'admin';

/** 这一轮的成员限制：{ fast, ultracode, ctx1m, media, video, maxParallel }（maxParallel = Infinity 表示不限）。 */
export function memberRules(ctx) {
  if (isMemberTurn(ctx)) {
    const p = getPolicy();
    return { ...p.member, maxParallel: p.maxParallelPerUser > 0 ? p.maxParallelPerUser : Infinity };
  }
  return { ...ALL_ON, maxParallel: Infinity };
}

// 每个成员最多几条启用中的定时任务（开源路线 S2-6：定时任务无人值守，开多了等于给号池挂了一串自动烧钱的轮）。
// 策略 maxRoutinesPerUser（新部署推荐 10；老部署 0 = 不限）。
export function routineCapFor(ctx) {
  if (!isMemberTurn(ctx)) return Infinity;
  const n = getPolicy().maxRoutinesPerUser;
  return n > 0 ? n : Infinity;
}

// ---- 算谁的账 ----
/** 这一轮记到谁头上（账号 id，老账号 = 用户名），不记返回 null。 */
export function billingUser(ctx) {
  if (!ctx) return null;
  if (ctx.kind === 'user') return ctx.user || null;
  return null;
}

// ---- 对话轮以外的计数：媒体 / 视频 ----
const KIND = {
  media: { key: 'dayMedia', feature: 'media', label: '图片、语音和音乐', unit: '次' },
  video: { key: 'dayVideo', feature: 'video', label: '视频', unit: '条' },
};

/**
 * 某个账号现在能不能再用一次（kind：'media' | 'video'）。不能 → { title, message }；能 → null。
 * 成员功能开关关着（媒体 / 视频）也在这里拦。
 */
// n：这次要用几次（Media Studio 一次出多张图按张数计）；默认 1，行为同以前。
export function usageBlock(name, kind, n = 1) {
  const def = KIND[kind];
  if (!def || !name) return null;
  if (def.feature && !memberFeaturesFor(name)[def.feature]) {
    return { title: `未开放${def.label}生成`, message: `此服务器未向成员开放${def.label}生成。${TAIL}` };
  }
  const { limits: l, today } = quotaState(name);
  const cap = l[def.key];
  const used = today[kind] || 0;
  const want = Math.max(1, Math.floor(Number(n)) || 1);
  if (cap && used >= cap) {
    return { title: '今日额度已用尽', message: `今日已使用 ${used} ${def.unit}${def.label}，单日上限 ${cap} ${def.unit}，次日 0 点恢复。${TAIL}` };
  }
  if (cap && used + want > cap) {
    return { title: '今日剩余额度不足', message: `本次需要 ${want} ${def.unit}，今日剩余 ${cap - used} ${def.unit}${def.label}（单日上限 ${cap} ${def.unit}）。请减少数量，或在次日 0 点恢复后重试。${TAIL}` };
  }
  return null;
}

/** 开始用就记（同轮数「开跑即记」：并行发几次也绕不过去）。n = 记几次。 */
export function noteUsage(name, kind, n = 1) {
  if (!name || !KIND[kind]) return null;
  try { return noteUsageEvent(name, kind, n) || null; } catch { return null; }
}

/**
 * 一步到位：按身份查额度并记 n 次（默认 1）。返回 null = 放行（已记账）；{ title, message } = 拦下。
 * 管理员、插件沙箱（本来就没有媒体工具）、管理员代操作一律放行不记。
 */
export function admitUsage(ctx, kind, n = 1) {
  return chargeUsage(ctx, kind, n).block || null;
}

/**
 * 同 admitUsage，但把「扣了没有」说清楚：{ block } = 拦下；{ charge } = 放行，charge 是退额度用的凭据，没记账的是 null。
 * 要在没用上时退回次数的（Media Studio 的等待队列）只能照这份凭据退：放行不等于记过账，自己拼一份会退掉从没扣过的次数。
 */
export function chargeUsage(ctx, kind, n = 1) {
  if (!ctx || ctx.kind !== 'user' || !ctx.user || ctx.actor === 'admin') return { charge: null };
  const block = usageBlock(ctx.user, kind, n);
  if (block) return { block };
  return { charge: noteUsage(ctx.user, kind, n) };
}
/** 按 chargeUsage 的凭据退回次数。true = 退了；false = 没有可退的；null = 用量文件写不进、次数没变，可以拿同一份凭据再试。
 *  前两种凭据都该丢掉，这里不查重复。 */
export function refundUsage(charge) {
  if (!charge?.user || !KIND[charge.kind]) return false;
  try { return refundUsageEvent(charge.user, charge.kind, charge.n, charge.day); } catch { return null; }
}
