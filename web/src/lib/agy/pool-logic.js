// Antigravity 多号池纯格式化与文案辅助函数（无 DOM / Svelte 依赖，供单测与桌面 / iOS 视图共用）。

import { accountKey, collapseLocalLogin } from '../accountDisplay.js';
import { t } from '../i18n.js';

const AUTO_LABEL_RE = /^(?:默认账号|账号 (\d+))$/; // i18n-ignore 匹配服务端默认命名

export function agyAccLabel(label) {
  const m = AUTO_LABEL_RE.exec(String(label || ''));
  if (!m) return String(label || '');
  return m[1] ? t('账号 {n}', { n: m[1] }) : t('默认账号');
}

/** 过滤掉未登录的本机默认账号空壳；localAuthed 未知（非 false）或已有真实额度桶时保留。 */
export function visibleAgyAccounts(accounts, localAuthed, usage = null) {
  const list = Array.isArray(accounts) ? accounts : [];
  const visible = localAuthed !== false ? list : list.filter((a) => {
    if (!(a?.source === 'local' && !a.hasToken)) return true;
    const u = usage?.[a.id];
    return !!(u && (u.gemini_5h || u.gemini_weekly || u.tp_5h || u.tp_weekly));
  });
  const local = visible.find((a) => a?.source === 'local');
  const emailOf = (a) => accountKey(a.email) || accountKey(usage?.[a.id]?.email);
  const email = local && emailOf(local);
  if (!email) return visible;
  return collapseLocalLogin(visible, local,
    (a) => a.source !== 'local' && emailOf(a) === email,
    visible.find((a) => a.active)?.id);
}

export function agyPlanPill(plan) {
  return ({ ultra: 'Ultra', pro: 'Pro', free: 'Free' })[String(plan || '').toLowerCase()] || '';
}

export function agyPlanChoices() {
  return [
    { value: '', label: t('自动') },
    { value: 'free', label: 'Free' },
    { value: 'pro', label: 'Pro' },
    { value: 'ultra', label: 'Ultra' },
  ];
}

export function agyUsageTone(bucket) {
  if (!bucket || typeof bucket.usedPct !== 'number') return 'ok';
  if (bucket.usedPct >= 100) return 'red';
  if (bucket.usedPct >= 80) return 'amber';
  return 'ok';
}

export function agyHhmm(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export function agyPoolResetIn(ms, now = Date.now()) {
  const diff = (Number(ms) || 0) - now;
  if (diff <= 0) return '';
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return t('{n} 分钟后重置', { n: Math.max(1, mins) });
  if (mins < 48 * 60) return t('{n} 小时后重置', { n: Math.round(mins / 60) });
  return t('{n} 天后重置', { n: Math.round(mins / 1440) });
}

export function agyPoolResetAt(ms, now = Date.now()) {
  const diff = (Number(ms) || 0) - now;
  if (diff <= 0) return '';
  if (diff < 60 * 60_000) return t('{n} 分钟后重置', { n: Math.max(1, Math.round(diff / 60_000)) });
  if (diff < 24 * 3600_000) return t('{time} 重置', { time: agyHhmm(ms) });
  const days = [t('周日'), t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六')];
  return t('{day} {time} 重置', { day: days[new Date(ms).getDay()], time: agyHhmm(ms) });
}

export function agyRouteStrategies() {
  return [
    { value: 'smart', label: t('智能分派') },
    { value: 'fill', label: t('用尽后切换') },
    { value: 'primary', label: t('回到首选账号') },
  ];
}

export function agyGroupLabel(group) {
  if (group === '3p') return 'Claude / GPT';
  if (group === 'gemini') return 'Gemini';
  return '';
}

export function agyWhyText(reason) {
  const map = {
    gemini_5h: () => t('Gemini 5 小时额度已用尽'),
    gemini_weekly: () => t('Gemini 每周额度已用尽'),
    tp_5h: () => t('Claude / GPT 5 小时额度已用尽'),
    tp_weekly: () => t('Claude / GPT 每周额度已用尽'),
    'near:gemini_5h': () => t('Gemini 5 小时额度即将用尽'),
    'near:gemini_weekly': () => t('Gemini 每周额度即将用尽'),
    'near:tp_5h': () => t('Claude / GPT 5 小时额度即将用尽'),
    'near:tp_weekly': () => t('Claude / GPT 每周额度即将用尽'),
    auth: () => t('Google 授权失效'),
    validation: () => t('账号需要验证'),
    capacity: () => t('模型容量紧张'),
    primary_back: () => t('首选账号额度已恢复'),
    spread: () => t('与运行中的任务分别使用不同账号'),
    expiring: () => t('此账号的额度即将重置，优先使用'),
    room: () => t('此账号剩余额度最多'),
    fallback: () => t('所有账号额度均接近用尽，已选择剩余最多的账号'),
    only: () => t('仅此账号可用'),
    frozen: () => t('原账号已被冻结'),
    limit: () => t('额度已用尽'),
  };
  return (map[reason] || map.limit)();
}

export function agyRouteLogTitle(entry) {
  if (!entry?.kind) return '';
  return entry.label || t('对话 {id}', { id: String(entry.sid || '').slice(0, 8) });
}

export function agyRouteLogSub(entry, labelOf) {
  const grp = agyGroupLabel(entry?.group);
  const to = labelOf(entry?.to, entry?.toLabel || '');
  const where = entry?.from ? `${labelOf(entry.from, entry.fromLabel || '')} → ${to}` : `→ ${to}`;
  return [grp, where, agyWhyText(entry?.reason)].filter(Boolean).join(' · ');
}

export function agySwitchToastText(ev) {
  const to = agyAccLabel(ev?.toLabel || ev?.to || '');
  const why = agyWhyText(ev?.reason);
  return t('已自动切换到「{to}」（{why}）', { to, why });
}
