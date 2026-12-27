// 成员额度的一句话：账户卡与 Claude 卡片共用同一个判断。不放进 me.js：那边经 api.js 引到 runes 状态，单测里加载不了。
import { t } from './i18n.js';

// 顺序同服务端准入（src/runtime/quota.mjs quotaBlock）：几项同时到上限时，这里说的与发消息被拒时说的是同一项
const CAPS = [
  { key: 'dayTurns', win: 'today', field: 'turns' },
  { key: 'dayCostUsd', win: 'today', field: 'costUsd' },
  { key: 'weekTurns', win: 'week', field: 'turns' },
  { key: 'weekCostUsd', win: 'week', field: 'costUsd' },
];

/**
 * 当前真正生效的那项限制：{ key, blocked, left }；没有任何上限（含管理员）返回 null。u = /api/me/usage 的返回。
 * 同单位的两项按剩余量比——只看比例会在今日剩 2 轮、近 7 日剩 10 轮时报出 10 轮；轮次与费用单位不同，才按剩余比例比。
 */
export function quotaLimit(u) {
  if (!u || u.unlimited) return null;
  const rows = CAPS.filter((c) => u.limits?.[c.key] > 0).map((c) => {
    const cap = u.limits[c.key];
    const used = u[c.win]?.[c.field] || 0;
    return { key: c.key, field: c.field, blocked: used >= cap, left: Math.max(0, cap - used), share: (cap - used) / cap };
  });
  if (!rows.length) return null;
  const least = (field) => rows.filter((r) => r.field === field).sort((a, b) => a.left - b.left)[0];
  const hit = rows.find((r) => r.blocked)
    || [least('turns'), least('costUsd')].filter(Boolean).sort((a, b) => a.share - b.share)[0];
  return { key: hit.key, blocked: hit.blocked, left: hit.left };
}

/** 当前选的是不是成员自己接的模型服务：这种轮花自己的 Key，服务端准入不查额度（src/agents/claude/admit.mjs），额度用尽也照常能发。 */
export const usesOwnKey = (model, models) => String(model || '').startsWith('custom:') && !!(models || []).find((m) => m.id === model && !m.managed);

/** 下一条消息用的是他自己登录的账号（服务端定的，u 同上）：同样不受额度限制 */
export const usesOwnAccount = (u, agent) => !!u?.own?.using?.includes(agent);
/** 这个分页他能不能登录自己的账号 */
export const canOwnAccount = (u, agent) => !!u?.own?.can?.includes(agent);

/** quotaLimit 的结果写成界面上的一句；null → ''。 */
export function quotaLimitText(q) {
  if (!q) return '';
  // 不足一美分也还能发消息，别显示成 $0.00
  const v = '$' + Math.max(0.01, q.left).toFixed(2);
  switch (q.key) {
    case 'dayTurns': return q.blocked ? t('已达单日轮次上限') : t('今日剩余 {n} 轮', { n: q.left });
    case 'dayCostUsd': return q.blocked ? t('已达单日费用上限') : t('今日剩余额度 {v}', { v });
    case 'weekTurns': return q.blocked ? t('已达近 7 日轮次上限') : t('近 7 日剩余 {n} 轮', { n: q.left });
    default: return q.blocked ? t('已达近 7 日费用上限') : t('近 7 日剩余额度 {v}', { v });
  }
}
