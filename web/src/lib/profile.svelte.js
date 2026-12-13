// 个人资料：显示名与头像（服务端 runtime/profiles.mjs，经 /api/auth 下发、/api/me/profile 修改）。
// 界面上凡是「这个人叫什么 / 长什么样」都从这里取，别再各处自己拼 me.user || 'Admin'。
import { me, applyMe } from './state.svelte.js';
import { api } from './api.js';
import { rememberCurrent } from './account.js';

/** 界面上显示的名字：显示名 > 登录名 > 主机写 Admin。 */
export function shownName(m = me) {
  if (!m || m.kind === 'none') return '';
  return m.name || m.user || (m.kind === 'admin' ? 'Admin' : '');
}

/** 字母头像用的那一个字（中文取第一个字，拉丁字母大写）。 */
export function initialOf(name) {
  const ch = [...String(name || '').trim()][0] || '?';
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
}

/**
 * 改资料：patch 里出现的字段才改（name: '' = 退回登录名，avatar: null = 移除）。
 * 成功后当场更新 me 与本机快照、账号保险箱里这个号的条目；失败抛错，e.body.error 是给人看的原因。
 */
export async function saveProfile(patch) {
  const r = await api.post('/api/me/profile', patch);
  applyMe({ ...$state.snapshot(me), name: r?.name || null, avatar: r?.avatar || null });
  rememberCurrent();
  return r;
}
