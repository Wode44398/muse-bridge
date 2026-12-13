// 守卫探活：成员的 agy 进程里，工具调用守卫是不是真的在把关。
//
// 守卫靠 agy 的钩子机制生效（它每次调用工具前执行我们的脚本，脚本回来问 bridge）。这条链子断了的话——agy 升级后改了
// 钩子的加载位置或名字、钩子文件被别的同名配置顶掉、钩子进程起不来（agy 1.5.2x 起钩子失败 / 超时都当放行）——
// agy 不会报错，只是不再来问，成员的工具调用就没人管了。钩子自己出的错（连不上 bridge 等）不在此列：
// 它会写出拒绝结论（guard-hook.cjs），工具不执行，这里也就不会看到「执行完」。
// 所以反过来查：一轮里有工具真的执行完了，bridge 却一次都没被问过，就认定守卫没生效，
// 当场停掉这一轮和这个成员的进程，并且不再给他起（直到 bridge 重启；那时会重装守卫再试）。
//
// 不依赖别的模块：路由（记一次「被问过」）、对话主流程（盯工具事件）、进程管理（拒绝再起）都引它。

// 不拿来判守卫死活的内置工具：本身碰不到这台机器，而 agy 1.5.24 上报过 search_web 执行完、守卫却没被问到
//（是 agy 没问钩子还是钩子失败 / 超时被当放行，没有核实），算进来会把正常用搜索的成员误停用；
// 其余几样只是给用户看的进度 / 提问 / 收尾标记。
// read_url_content 不在此列：网页是从这台机器上抓的，守卫要拦回环与内网地址，它执行了却没被问过就是守卫失效。
// 判死活的仍是这里之外的全部工具（读写文件、跑命令、生图、子代理、MCP 工具……）：它们执行完了守卫却没被问过，照样当场熔断。
export const UNHOOKED_HARMLESS_TOOLS = new Set(['search_web', 'ask_question', 'update_focus', 'update_steps', 'task_boundary', 'finish']);

const hits = new Map();     // 身份键 -> 守卫被问过的次数
const broken = new Map();   // 身份键 -> 认定失效的说明

export const GUARD_BROKEN_MESSAGE = 'Antigravity 的工具调用守卫没有生效，为安全起见已停用你的 Antigravity。请联系管理员（多半是 Antigravity 升级后需要 bridge 跟着适配）。';

export function noteGuardHit(key) {
  const k = String(key || '');
  if (k) hits.set(k, (hits.get(k) || 0) + 1);
}
export const guardHits = (key) => hits.get(String(key || '')) || 0;
export const guardBroken = (key) => broken.get(String(key || '')) || '';
export function markGuardBroken(key, why = '') {
  const k = String(key || '');
  if (!k) return;
  broken.set(k, why || 'guard not answering');
  console.error(`[agy-guard] ${k} 的工具调用守卫没有生效（${why || '有工具执行完了，守卫却没被问过'}），已停用他的 Antigravity 进程`);
}

/**
 * 盯一轮的工具事件。返回 (evt) => boolean：true = 这一轮里有工具从「开始」走到了「执行完」，守卫却没被问过。
 * 只认这一轮里亲眼看着开始的调用（载入历史时回放的旧调用一上来就是完成态，不算）；
 * UNHOOKED_HARMLESS_TOOLS 里的不算，改为交给 onUnhooked(工具名)（守卫拦不到它们时，靠守卫拒绝来生效的策略也就落空了，调用方据此告警）；
 * 同一个人的另一轮此刻问过也算数（同一个进程、同一份钩子）。
 */
export function makeGuardWatch(key, { onUnhooked = null } = {}) {
  const base = guardHits(key);
  const started = new Set();
  // 调用 id -> 它在 UNHOOKED_HARMLESS_TOOLS 里的名字，或 false。更新帧未必带名字，所以记下见过的；任何一帧报出别的名字就永久按别的算，
  // 从头到尾没报过名字的也按别的算（宁可误停，不放过）
  const harmless = new Map();
  return (evt) => {
    if (!evt || (evt.type !== 'tool' && evt.type !== 'tool-update')) return false;
    const id = evt.tool?.toolCallId;
    if (!id) return false;
    const name = String(evt.tool.name || '').trim().toLowerCase();
    if (name) harmless.set(id, UNHOOKED_HARMLESS_TOOLS.has(name) && harmless.get(id) !== false ? name : false);
    const st = String(evt.tool.status || '');
    if (st === 'pending' || st === 'in_progress') { started.add(id); return false; }
    if (st !== 'completed' || !started.has(id) || guardHits(key) !== base) return false;
    const h = harmless.get(id);
    if (!h) return true;
    if (onUnhooked) { try { onUnhooked(h); } catch {} }
    return false;
  };
}

export function _resetGuardLivenessForTest() { hits.clear(); broken.clear(); }
