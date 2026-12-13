// 「上次打开的会话」与会话级选择器记忆（model/effort/speed）。

import { session, settings } from '../state.svelte.js';
import { storeSet } from '../store.js';
import { IS_CSNAP } from '../csnap.js';
import { IS_SOLO } from '../solo.js';
import { notePrefs, absorbServerPrefs, prefsFor, samePrefs } from '../chatPrefs.js';
import { normTier } from '../speedTier.js';

// 最近一次打开的会话 id（强持久：apk 杀后台冷启动也能找回）。session.id 的每个赋值点
// 都同步写入；boot 时 restoreOnBoot 用它把上次的对话自动加载回来。
// 快照模式不持久化：访客的快照会话不该污染同浏览器里主 app 的「上次会话」与本地缓存。
// 分屏那一格 / 拖出的独立窗口（?solo=）同理：它们开的会话不是主页面的「上次会话」。
export const LAST_KEY = 'bridge-last-session';
export function rememberSession(id) { if (IS_CSNAP || IS_SOLO) return; try { storeSet(LAST_KEY, id || null); } catch {} }

// —— 会话级选择器记忆（model/effort/speed）————————————————
// 打开会话 → 恢复该会话上次的选择；新对话 → 用最近一次的选择；每次发送/绑定新会话 id
// 时记一笔（本地立即 + 服务端 sidecar 随 /api/chat 落盘）。快照页整套跳过。
export function applyPrefs(p) {
  if (IS_CSNAP) return;
  settings.model = (p && p.model) || null;
  settings.effort = (p && p.effort) || null;
  settings.ultracode = !!(p && p.ultracode);
  // 速度档（12-12）：记的是「想要的档」，老记录的 fast: true 读成 'fast'（chatPrefs 的 norm 已规整，服务端推来的也走它）
  settings.speed = normTier(p && p.speed, !!(p && p.fast));
  // 选择的时刻跟着恢复：比它旧的「实际生效档」是上一轮的，不能盖住这次的选择。以前这里不动 effortAt
  //（刷新后恒为 0）——选 Max 发出一轮长任务，切回来 / 刷新后芯片却按 11 点那轮的 High 显示还挂点线
  settings.effortAt = (p && p.at) || 0;
}
export function notePrefsNow(id) {
  if (IS_CSNAP) return;
  notePrefs(id, { model: settings.model, effort: settings.effort, ultracode: settings.ultracode, speed: settings.speed });
}
// 选择器组件（ModelPicker/EffortPanel）改动时调：当前会话与「新对话默认」都立刻记住，
// 改完没发送就杀后台也不丢。
export function rememberCurrentPrefs() { notePrefsNow(session.id); }

// 服务端推来的会话选择（重挂直播的 attach 帧 / 总线 chat.prefs：别的设备刚在这个会话里发过消息）：并入本地，
// 正看着这个会话就把芯片换过去。一直在跑的会话不会重新 loadSession，以前芯片只能停在本机上次记的选择上——
// 12-09 别的设备已把会话切到 Opus，手机还显示 Fable；人照着芯片再发一条就真换回 Fable 了。
// 本机刚改过、还没被服务端确认的选择不会被旧值顶掉（见 absorbServerPrefs）。
// 换不换芯片看并入后的记忆和芯片眼下是不是一回事，而不是「本地这条变没变」：打开在跑的会话时 /api/session
// 可能先回来、在 busy 里只并入不换芯片，等 attach 帧再带来同一份时本地已经没变化了——以前芯片就一直停在旧选择上。
export function adoptServerPrefs(id, p) {
  if (IS_CSNAP || !id || !p) return;
  absorbServerPrefs(id, p);
  if (session.id !== id) return;
  const want = prefsFor(id);
  if (want && !samePrefs(want, { model: settings.model, effort: settings.effort, ultracode: settings.ultracode, speed: settings.speed })) applyPrefs(want);
}
