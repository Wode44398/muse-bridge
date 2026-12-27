// 成员的「管理员可见性」（开源路线 S2-7 / N13）：服主默认只看得到会话标题、时间和用量；
// 看对话内容、代聊代答、看这台成员的电脑要成员自己在设置里允许，每次都留记录。
// 两套设置外壳共用：手机 / 网页的 iOS 风设置（Settings.svelte › 账户）、桌面壳设置（desktop/settings/AdminAccessSection.svelte）。
// 后端 src/routes/admin-access.mjs、src/runtime/admin-access.mjs。
import { api } from './api.js';
import { t } from './i18n.js';
import { busOn } from './bus.js';

/** { consents:{view,assist,device}, at, service, log:[{at,action,label,what,detail}] }；管理员回 { admin:true } */
export const fetchAdminAccess = () => api.get('/api/me/admin-access');

/** patch = { view?, assist?, device? }（布尔）。成功回 { ok, consents, at }。 */
export const saveAdminAccess = (patch) => api.post('/api/me/admin-access', patch);

/** 三项开关：键、标题、说明（界面文案在这里统一，两套外壳不各写一份）。 */
export function accessItems() {
  return [
    { key: 'view', title: t('允许查看对话内容'), sub: t('Claude 与 Gemini 的对话正文、生成的媒体、定时任务的提示词和结果') },
    { key: 'assist', title: t('允许代发消息与回答'), sub: t('管理员可在你的空间中代为发送消息、回答提问和处理审批，代发的消息以「【管理员代发】」开头。继续你本人的会话，还需开启「允许查看对话内容」。') },
    { key: 'device', title: t('允许查看你的电脑'), sub: t('管理员可对你登记的电脑截屏、读取系统信息或执行操作。') },
  ];
}

/** 设置页顶部的公示文字。 */
export const accessDisclosure = () => t('默认情况下，服务器管理员仅能查看你的会话标题、时间与用量。以上三项由你决定，管理员的每次查看或代为操作都会记录在下方。管理员仍可在技术上读取服务器中的文件，此处设置仅约束「服务器管理」的默认行为。');

// 访问记录的动作名（服务端也带了中文 label；这里按 action 再翻一次，界面切英文时用）
const ACTION = () => ({
  view_session: t('已查看你的 Claude 对话'),
  view_media: t('已查看你生成的媒体'),
  view_gemini: t('已查看你的 Gemini 对话'),
  view_routines: t('已查看你的定时任务内容'),
  chat: t('已在你的空间中代发消息'),
  answer: t('已代为回答提问或处理审批'),
  device: t('已查看或操作你的电脑'),
});
export function logLine(e) {
  const label = ACTION()[e.action] || e.label || e.action;
  const line = e.what ? `${label} · ${e.what}` : label;
  // 一分钟内连续的同一操作服务端合成一条（count；时间是最后一次）
  return Number(e.count) > 1 ? `${line} · ${t('连续 {n} 次', { n: Number(e.count) })}` : line;
}

/** 管理员刚做了什么（总线 admin.access 的 entry）→ 一句给成员看的提示。 */
export function adminAccessNotice(entry) {
  if (!entry || !entry.action) return '';
  return t('管理员{what}。可在「设置 › 账户」中查看访问记录。', { what: ACTION()[entry.action] || entry.label || entry.action });
}

// 管理员每次查看 / 代操作，服务端经总线推 admin.access（只推给被看的那个成员）：当场弹一句提示——成员界面上的可见提示，
// 不用等他自己去翻设置。两套设置外壳的访问记录用 onAdminAccess 跟着刷新。本模块由设置页静态 import，App 启动即挂上。
const accessListeners = new Set();
/** 订阅「管理员刚做了什么」；返回取消订阅（可直接当 $effect 的清理函数）。 */
export function onAdminAccess(fn) { accessListeners.add(fn); return () => { accessListeners.delete(fn); }; }
busOn((ev) => {
  if (!ev || ev.type !== 'admin.access') return;
  const text = adminAccessNotice(ev.entry);
  if (text) import('./toast.svelte.js').then((m) => m.showToast(text)).catch(() => {});
  for (const fn of accessListeners) { try { fn(ev.entry); } catch { /* 订阅方自己的错不影响提示 */ } }
});
