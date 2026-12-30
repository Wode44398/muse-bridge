// 设置 › Codex 的纯文案与格式化（无 DOM / Svelte 依赖，桌面 / 手机设置与单测共用）。
// 选项名照 Codex 官方桌面版「设置 › 配置」的中文说法（批准策略 / 沙盒设置 / 网页搜索 / 输出详细程度 / 推理摘要）。

import { accountKey, collapseLocalLogin } from '../accountDisplay.js';
import { t } from '../i18n.js';

// —— 新对话的批准策略与沙盒（按身份：管理员三档全有；成员只有「按请求 / 不受信任」与「只读 / 工作空间写入」）——
const APPROVAL = {
  never: () => ({ label: t('从不请求审批'), desc: t('命令与文件更改均无需审批') }),
  'on-request': () => ({ label: t('按请求'), desc: t('超出沙盒范围或提升权限前请求审批') }),
  untrusted: () => ({ label: t('不受信任'), desc: t('除常见只读命令外，所有命令执行前均需审批') }),
};
const SANDBOX = {
  'read-only': () => ({ label: t('只读'), desc: t('仅可读取文件，不可修改') }),
  'workspace-write': () => ({ label: t('工作空间写入'), desc: t('仅可修改项目文件夹内的文件') }),
  'danger-full-access': () => ({ label: t('完整访问权限'), desc: t('不使用沙盒，可修改电脑上的任何内容') }),
};

/** @param {string[]} [allowed] 这一档允许的值（来自 /api/codex/settings 的 choices）；不给 = 全部 */
export function approvalOptions(allowed) {
  return Object.keys(APPROVAL).filter((v) => !allowed || allowed.includes(v)).map((value) => ({ value, ...APPROVAL[value]() }));
}
export function sandboxOptions(allowed) {
  return Object.keys(SANDBOX).filter((v) => !allowed || allowed.includes(v)).map((value) => ({ value, ...SANDBOX[value]() }));
}
export const approvalLabel = (v) => (APPROVAL[v] ? APPROVAL[v]().label : String(v || '—'));
export const sandboxLabel = (v) => (SANDBOX[v] ? SANDBOX[v]().label : String(v || '—'));

// —— 新对话的 Codex 行为（空值 = 跟随 Codex 自己的默认）——
export function webSearchOptions() {
  return [
    { value: '', label: t('默认') },
    { value: 'live', label: t('实时'), desc: t('每次实时检索网页，结果最新') },
    { value: 'cached', label: t('缓存'), desc: t('检索 OpenAI 维护的网页缓存，速度更快') },
    { value: 'indexed', label: t('索引'), desc: t('仅检索已建立索引的网页') },
    { value: 'disabled', label: t('禁用') },
  ];
}
export function verbosityOptions() {
  return [
    { value: '', label: t('模型默认') },
    { value: 'low', label: t('低') },
    { value: 'medium', label: t('中') },
    { value: 'high', label: t('高') },
  ];
}
// 推理摘要：Codex 默认就是「自动」，所以「自动」就是不覆盖（存空值）
export function summaryOptions() {
  return [
    { value: '', label: t('自动') },
    { value: 'concise', label: t('简洁') },
    { value: 'detailed', label: t('详细') },
    { value: 'none', label: t('无') },
  ];
}
export const summaryValue = (v) => (v === 'auto' ? '' : String(v || ''));
export const optionLabel = (opts, v) => (opts.find((o) => o.value === (v ?? ''))?.label ?? String(v ?? ''));

// —— 运行 ——
export function idleOptions() {
  return [
    { value: 15, label: t('{n} 分钟', { n: 15 }) },
    { value: 30, label: t('{n} 分钟', { n: 30 }) },
    { value: 60, label: t('1 小时') },
    { value: 120, label: t('{n} 小时', { n: 2 }) },
    { value: 240, label: t('{n} 小时', { n: 4 }) },
    { value: 0, label: t('从不') },
  ];
}
export function maxRunsOptions() {
  return [1, 2, 3, 4, 5].map((n) => ({ value: n, label: t('{n} 轮', { n }) }));
}

// —— 号池 ——
const LOCAL_LABEL = '本机账号'; // i18n-ignore 服务端给本机账号的默认名，用来认出来再翻
export function accLabel(acc) {
  const label = String(acc?.label || acc?.id || '');
  return label === LOCAL_LABEL ? t('本机账号') : label;
}
/** 进沙箱的成员：名单里有服务器的账号也有他自己的，写明是谁的。别的身份不写 */
export const whoseLabel = (pool, acc) => (!pool?.boxed || !acc ? '' : acc.own ? t('自己的账号') : t('服务器账号'));
export function kindLabel(kind) {
  return ({ local: t('本机'), chatgpt: 'ChatGPT', apikey: t('API Key') })[kind] || '';
}
// 套餐名照 ChatGPT 官方叫法；Team 已改名 Business
export function planLabel(plan) {
  const p = String(plan || '').toLowerCase();
  if (!p) return '';
  if (p === 'free') return t('免费版');
  const known = { go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro', team: 'Business', business: 'Business', enterprise: 'Enterprise', edu: 'Edu', education: 'Edu' };
  return known[p] || p.replace(/(^|[_-])(\w)/g, (_, s, c) => (s ? ' ' : '') + c.toUpperCase());
}
export function hostStateText(host) {
  return ({
    ready: t('运行中'), starting: t('启动中'), stopped: t('未运行'), stopping: t('正在停止'),
    backoff: t('启动失败，将稍后重试'), error: t('失败'),
  })[host?.state] || '';
}
export function flowStateText(state) {
  return ({
    pending: t('等待在浏览器中输入验证码…'), finishing: t('已登录，正在读取账号信息…'), done: t('登录成功'),
    failed: t('登录失败'), cancelled: t('已取消'), expired: t('验证码已过期'), duplicate: t('该账号已在账号池中'),
  })[state] || '';
}

/** 过滤掉未登录的本机账号空壳；手动添加的号未登录仍保留，方便重新登录或删除。 */
export function visibleCodexAccounts(accounts, activeId) {
  const list = (Array.isArray(accounts) ? accounts : []).filter((a) => !(a?.kind === 'local' && a.loggedIn === false && !a.pending));
  const local = list.find((a) => a?.kind === 'local' && !a.pending);
  return collapseLocalLogin(list, local, (a) => {
    if (a.kind !== 'chatgpt' || a.pending || a.loggedIn === false) return false;
    // 同一邮箱可加入不同工作区。服务端能核对工作区 ID 时以核对结果为准。
    const email = accountKey(local.email);
    if (email && a.email && accountKey(a.email) !== email) return false;
    if (typeof a.sameAsLocal === 'boolean') return a.sameAsLocal;
    return !!email && accountKey(a.email) === email &&
      accountKey(a.workspaceName) === accountKey(local.workspaceName) &&
      (!local.plan || !a.plan || accountKey(local.plan) === accountKey(a.plan));
  }, activeId);
}

/** 额度窗口的名字（windowDurationMins）：5 小时、每周、30 天…… */
export function windowName(mins, id = '') {
  const n = Number(mins) || 0;
  if (!n) return id === 'secondary' ? t('每周') : id === 'primary' ? t('5 小时') : t('额度');
  if (n === 10080) return t('每周');
  if (n % 1440 === 0) return t('{n} 天', { n: n / 1440 });
  if (n % 60 === 0) return t('{n} 小时', { n: n / 60 });
  return t('{n} 分钟', { n });
}
export function usageTone(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 'ok';
  return n >= 100 ? 'red' : n >= 80 ? 'amber' : 'ok';
}
export function hhmm(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
/** Codex 给的重置时间是 Unix 秒。 */
export function resetText(seconds, now = Date.now()) {
  const ms = (Number(seconds) || 0) * 1000;
  const diff = ms - now;
  if (!ms || diff <= 0) return '';
  if (diff < 60 * 60_000) return t('{n} 分钟后重置', { n: Math.max(1, Math.round(diff / 60_000)) });
  if (diff < 24 * 3600_000) return t('{time} 重置', { time: hhmm(ms) });
  const d = new Date(ms);
  return t('{m} 月 {d} 日重置', { m: d.getMonth() + 1, d: d.getDate() });
}
/** 这个号的登录失效了（跑一轮时被拒过）：和额度用尽一样先让选号绕开一会儿，但等不来恢复，要重新登录。 */
export const loginLost = (cooling, now = Date.now()) => cooling?.reason === 'auth' && Number(cooling.until) > now;

/** 冷却中（撞线后等窗口重置）：until 是毫秒。 */
export function coolingText(cooling, now = Date.now()) {
  const until = Number(cooling?.until) || 0;
  if (until <= now) return '';
  if (loginLost(cooling, now)) return t('登录已失效');
  return until - now < 24 * 3600_000 ? t('已达用量上限，将于 {time} 恢复', { time: hhmm(until) }) : t('已达用量上限');
}

/** 一个号的额度窗口（展平成一行行，给用量条用）：[{ key, name, usedPercent, resetsAt }] */
export function usageRows(limits) {
  const out = [];
  const buckets = Array.isArray(limits?.buckets) ? limits.buckets : [];
  for (const b of buckets) {
    for (const w of b.windows || []) {
      if (w.usedPercent == null) continue;
      const name = (buckets.length > 1 && b.id !== 'codex' ? b.name + ' · ' : '') + windowName(w.durationMins, w.id);
      out.push({ key: b.id + ':' + w.id, name, usedPercent: w.usedPercent, resetsAt: w.resetsAt });
    }
  }
  return out;
}

export function routeStrategies() {
  return [
    { value: 'smart', label: t('智能分派'), desc: t('按各账号剩余额度与重置时间为新对话分配账号') },
    { value: 'fill', label: t('用尽后切换'), desc: t('持续使用当前账号，达到用量上限后切换到下一个') },
    { value: 'primary', label: t('按顺序优先'), desc: t('优先使用列表中靠前的账号') },
  ];
}
