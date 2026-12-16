// 号池「冻结」的前端口径（Claude 订阅号池、Antigravity、Codex 三个号池共用）：时长选项、状态文案、走着的钟。
// 服务端口径见 src/runtime/pool-freeze.mjs：账号视图带 { frozen, frozenAt, frozenUntil }，frozenUntil 0 = 直到手动解冻。
// 到点解冻是服务端读的时候现算的，前端也按同一个钟现算：界面开着时到点就自己变回没冻结，不用等下一次拉列表。
import { t, tc, locale } from './i18n.js';

/** 冻多久：ms 0 = 直到手动解冻。（「5 小时」「7 天」在别处是额度窗口的叫法，英文另有译法，这里用语境键） */
export const FREEZE_CHOICES = () => [
  { ms: 3600_000, label: tc('冻结时长', '1 小时') },
  { ms: 5 * 3600_000, label: tc('冻结时长', '5 小时') },
  { ms: 86400_000, label: tc('冻结时长', '1 天') },
  { ms: 7 * 86400_000, label: tc('冻结时长', '7 天') },
  { ms: 0, label: tc('冻结时长', '手动解冻') },
];

// 走着的钟：有界面在看冻结状态时每 20 秒走一格（解冻时刻精确到分钟，够用）；没人看就停
export const freezeClock = $state({ now: Date.now() });
let watchers = 0;
let timer = null;
/** 组件里 $effect(() => watchFreezeClock()) —— 挂上时开钟，卸载时停。 */
export function watchFreezeClock() {
  watchers++;
  freezeClock.now = Date.now();
  if (!timer) timer = setInterval(() => { freezeClock.now = Date.now(); }, 20_000);
  return () => {
    watchers = Math.max(0, watchers - 1);
    if (!watchers && timer) { clearInterval(timer); timer = null; }
  };
}

/** 这个号此刻是否冻结着（老服务端不带 frozen = 没冻结）。 */
export const isFrozenNow = (acc, now = freezeClock.now) => !!acc?.frozen && (!acc.frozenUntil || acc.frozenUntil > now);

const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const sameDay = (a, b) => { const x = new Date(a), y = new Date(b); return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate(); };

/** 什么时候解冻：「45 分钟后解冻」「18:30 解冻」「明天 09:00 解冻」「12月10日 09:00 解冻」；until 0 =「直到手动解冻」。 */
export function thawText(until, now = freezeClock.now) {
  if (!until) return t('直到手动解冻');
  const d = until - now;
  if (d <= 0) return t('即将解冻');
  if (d < 3600_000) return t('{n} 分钟后解冻', { n: Math.max(1, Math.ceil(d / 60000)) });
  if (sameDay(until, now)) return t('{time} 解冻', { time: hhmm(until) });
  if (sameDay(until, now + 86400_000)) return t('明天 {time} 解冻', { time: hhmm(until) });
  // 日期与时刻交给 Intl 按界面语言排（中文「12月10日 09:00」，英文「Dec 10」「3:04 PM」），不手工拼月日
  const loc = locale(), x = new Date(until);
  const date = new Intl.DateTimeFormat(loc, { month: loc === 'en-US' ? 'short' : 'long', day: 'numeric' }).format(x);
  const time = loc === 'en-US' ? new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit' }).format(x) : hhmm(until);
  return t('{date} {time} 解冻', { date, time });
}

/** 短状态（列表行里用）：「已冻结 · 18:30 解冻」/「已冻结」。 */
export function frozenShort(acc, now = freezeClock.now) {
  if (!isFrozenNow(acc, now)) return '';
  return acc.frozenUntil ? t('已冻结 · {when}', { when: thawText(acc.frozenUntil, now) }) : t('已冻结');
}

/** 当初选的是哪一档（按冻结时长对回预设，差一分钟以内算同一档）：用来给选项打勾；对不上回 null。 */
export function chosenChoice(acc) {
  if (!acc?.frozen) return null;
  if (!acc.frozenUntil) return 0;
  const span = acc.frozenUntil - (acc.frozenAt || 0);
  const hit = FREEZE_CHOICES().find((c) => c.ms && Math.abs(c.ms - span) < 60_000);
  return hit ? hit.ms : null;
}

/** 选了这一档会什么时候解冻（预览）。 */
export const previewThaw = (ms, now = freezeClock.now) => thawText(ms ? now + ms : 0, now);

/** 雪花线稿（24×24，描边）：六根从中心往外的枝 + 每根枝外段一对朝外张开的杈。每段单独一条路径、杈从枝上的根往外画——逐笔画出来时各段同时从根上长。 */
export const SNOWFLAKE = {
  arms: ['M12 12V2.8', 'M12 12l7.97-4.6', 'M12 12l7.97 4.6', 'M12 12v9.2', 'M12 12l-7.97 4.6', 'M12 12L4.03 7.4'],
  twigs: ['M12 7L14.5 4.4M12 7L9.5 4.4', 'M7.67 9.5L6.67 6.03M7.67 9.5L4.17 10.37', 'M7.67 14.5L4.17 13.63M7.67 14.5L6.67 17.97', 'M12 17L9.5 19.6M12 17L14.5 19.6', 'M16.33 14.5L17.33 17.97M16.33 14.5L19.83 13.63', 'M16.33 9.5L19.83 10.37M16.33 9.5L17.33 6.03'],
};
