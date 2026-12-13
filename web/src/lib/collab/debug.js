// 全 agent 协作的调试口：端到端验证里用来注入不好造的状态（失败、后台、十几个成员……），不为它们烧模型额度。
//
// 开关：localStorage['bridge-collab-debug'] = '1'，刷新后生效。平时不装，window 上不多任何东西。
// 装上之后（window.__bridgeCollab）：
//   feed(ev)        当作总线事件喂进去：{ type: 'collab.runs', rev, runs, recent[, groups, groupsRev, wsInfo] }、
//                   { type: 'collab.groups', rev, groups }、{ type: 'hello', collabV } ……形状同服务端推的
//   load(overview)  整份换成一份总览（GET /api/collab/overview 的形状），不问服务端
//   freeze(on)      冻结：真的总线事件与重拉总览都不进来，只认 feed / load（注入的状态不会被下一次推送冲掉）
//   view()          当前视图（lib/collab/viewCore.js 的形状）
//   onFx(fn)        旁听动效事件
//   hub             store 本体；refresh()、markSeen(items)、noteViewed(sid) 同 hub.svelte.js 的导出
//   log(n = 20)     最近 n 条动效事件（装上调试口后一直在记）
export const DEBUG_KEY = 'bridge-collab-debug';

export function collabDebugOn() {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(DEBUG_KEY) === '1'; } catch { return false; }
}

/** hub 起来时调：开关开着才往 window 上挂。回装没装上。 */
export function installCollabDebug(api) {
  if (typeof window === 'undefined' || !collabDebugOn() || !api) return false;
  const fx = [];
  try { api.onFx((e) => { fx.push({ at: Date.now(), ...e }); if (fx.length > 200) fx.shift(); }); } catch {}
  window.__bridgeCollab = { ...api, log: (n = 20) => fx.slice(-n) };
  return true;
}
