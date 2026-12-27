// 设置的唯一写入口：每一行、搜索结果、命令面板改一项都走 write()，点一个动作都走 act()。
// 适配层只管发请求；先问不问、同一项连点怎么办、有没有写成、行上画什么，全在这里。
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { uiConfirm } from '../lib/dialogs.js';
import { createSlots, errorText, runUserChange } from '../lib/adminUserChange.js';
import { showToast } from '../lib/toast.svelte.js';
import { ui } from '../lib/state.svelte.js';
import { t, tr } from '../lib/i18n.js';
import { adapterOf, cellOf, complain, isLocal, splitRef, viaServer } from './adapters/index.js';
import { leave } from './guard.js';
import { askHere } from './ask.svelte.js';
import { loadPending, pendingItems } from './restart.svelte.js';

/** @typedef {import('./manifest/types').At} At */
/** @typedef {import('./manifest/types').Cell} Cell */
/**
 * 行上写着的、和怎么写有关的几样。confirm 的文案由调用方先换成字符串。
 * @typedef {{ confirm?: 'ask' | { title: string, body?: string, yes: string, on?: unknown[] }, danger?: boolean, restart?: boolean, whole?: boolean }} How
 */

/** 正在写、没写成、不知道写成没有的，一项一条。没有记录就是没事 @type {SvelteMap<string, { state: Cell['state'], next: unknown, error?: string }>} */
const ops = new SvelteMap();
/** 这一项当初是怎么写的，重试照它来 @type {Map<string, { how: How, slot: string, reset: boolean }>} */
const jobs = new Map();
/** 保存中又改了：只记最后一次想要的 @type {Map<string, { next: unknown, send: () => Promise<object>, reset: boolean }>} */
const later = new Map();
const slots = createSlots();
const running = new SvelteSet();
/** 存成了、要等重启才生效的 */
const waits = new SvelteSet();
/** 没做成的动作 → 原因。行上没有旧值可以还原，写在行上；没有行的（弹层、节标题旁）用提示条说 @type {SvelteMap<string, string>} */
const broken = new SvelteMap();
const asking = new Set();

// 状态按 ref、arg、item 三段记：同一张列表里两台设备的开关各画各的，没写成的也只画在那一项上，重试改的还是它。
export const keyOf = (ref, at) => JSON.stringify([ref, at?.arg || '', at?.item || '']);
// 占位另算：整份名单一起提交的不分 item，后一次拿着旧名单会把前一次盖掉，所以同一份名单一次只许写一项
const slotOf = (ref, at, whole) => (whole ? JSON.stringify([ref, at?.arg || '']) : keyOf(ref, at));
export const same = (a, key, now, next) => (a.same ? a.same(key, now, next) : now === next || JSON.stringify(now) === JSON.stringify(next));

/** 一项现在的样子，叠上写操作的状态。界面一律用它，不直接问适配层 @param {string} ref @param {At} [at] */
export function viewCell(ref, at) {
  const c = cellOf(ref, at);
  const op = ops.get(keyOf(ref, at));
  return c && op ? { ...c, ...op } : c;
}
/** 改好了、等重启才生效 @param {string} ref @param {At} [at] */
export const waitsRestart = (ref, at) => waits.has(keyOf(ref, at)) && pendingItems().length > 0;
/** 整份名单一起提交的，有一项正在写：别的项先点不动 @param {string} ref @param {At} [at] */
export const wholeBusy = (ref, at) => running.has(slotOf(ref, at, true));

/** 为什么不能改：'' 可以改；lock 由别处接管；stale 断线或只有旧数据；empty 还没读到；none 没有这一项或此刻不出现 @param {string} ref @param {At} [at] */
export function blocked(ref, at) {
  const a = adapterOf(ref), c = cellOf(ref, at), key = splitRef(ref)[1];
  if (!a?.send || !c || a.visible?.(key) === false) return 'none';
  if (c.lock) return 'lock';
  if ((ui.offline && viaServer(a, key)) || (!isLocal(a, key) && (c.load === 'stale' || c.load === 'failed'))) return 'stale';
  return c.value === undefined ? 'empty' : '';
}

/** 要不要先问、答应了没有。即时提交的在 write() 里问，整表保存的由 draft.svelte.js 在提交前逐项问 @param {import('./manifest/types').Adapter} a @param {string} key @param {unknown} next @param {At | undefined} at @param {How} how */
export async function agreed(a, key, next, at, how) {
  const where = keyOf(`${a.id}.${key}`, at), spec = how.confirm;
  if (spec === 'ask') {
    // 注册表标了要确认、又没有人给文案：宁可不改，也不能悄悄放行
    if (!a.ask) { complain(`${a.id}.${key} 要确认，但适配层没有 ask()`); return false; }   // i18n-ignore
    const s = a.ask(key, next, at);
    if (!s) return true;
    return confirmBox(where, s.title, s.body, s.yes, !!s.danger || (next === undefined && !!how.danger));
  }
  if (!spec || (spec.on && !spec.on.includes(next))) return true;
  // 红底只给做完在这里撤不回来的：改一项随时能改回去，动作才算
  return confirmBox(where, spec.title, spec.body, spec.yes, next === undefined && !!how.danger);
}
/** 设置开着时就在那一行下面问（手机从底部升起）；没有外壳的地方（命令面板）用全局的确认框 */
const confirmBox = (where, title, detail, okLabel, danger) => askHere(where, { q: title, t: detail || '', yes: okLabel, red: danger }) || uiConfirm(title, { detail, okLabel, danger, type: danger ? 'warning' : 'question' });

/** 问过了才往下走。问的时候断线了、被接管了，也不许写 */
async function cleared(a, ref, key, next, at, how) {
  const slot = slotOf(ref, at, how.whole);
  if (blocked(ref, at) || asking.has(slot) || (how.whole && running.has(slot))) return false;
  asking.add(slot);
  try {
    if (!(await agreed(a, key, next, at, how))) return false;
    if (a.leaves?.includes(key) && !(await leave('close'))) return false;
  } finally { asking.delete(slot); }
  return !blocked(ref, at);
}

/**
 * 改一项。回真：已生效；回假：没改（被拦下、没答应、没写成、不知道成没成，原因在行上）；回 undefined：前一次还没有结果，记下了，等它完了接着改。
 * @param {string} ref @param {unknown} next @param {At} [at] @param {How} [how]
 */
export async function write(ref, next, at, how = {}) {
  const a = adapterOf(ref), key = splitRef(ref)[1], k = keyOf(ref, at);
  if (!a || !(await cleared(a, ref, key, next, at, how))) return false;
  if (isLocal(a, key)) {
    try { await a.send?.(key, next, at); ops.delete(k); return true; }
    catch (e) { jobs.set(k, { how, slot: k, reset: false }); ops.set(k, { state: 'failed', next, error: reason(a, e) }); return false; }
  }
  return change(a, ref, next, at, how, () => /** @type {any} */ (a.send)(key, next, at));
}

/** 恢复默认 @param {string} ref @param {At} [at] @param {How} [how] */
export async function reset(ref, at, how = {}) {
  const a = adapterOf(ref), key = splitRef(ref)[1];
  if (!a?.reset) return false;
  const d = a.describe?.(key), def = d && 'def' in d ? d.def : undefined;
  if (!(await cleared(a, ref, key, def, at, how))) return false;
  return change(a, ref, def, at, how, () => /** @type {any} */ (a.reset)(key, at), true);
}

/** @param {import('./manifest/types').Adapter} a @param {string} ref @param {unknown} next @param {At | undefined} at @param {How} how @param {() => Promise<object>} send @param {boolean} [isReset] 发的是「恢复默认」，不是写一个值 */
async function change(a, ref, next, at, how, send, isReset = false) {
  const key = splitRef(ref)[1], k = keyOf(ref, at), slot = slotOf(ref, at, how.whole);
  const now = () => cellOf(ref, at)?.value;
  if (running.has(slot)) {
    if (how.whole) return false;   // 整份名单：手上这份是旧的，不能记下来接着发
    later.set(k, { next, send, reset: isReset });
    ops.set(k, { state: 'saving', ...ops.get(k), next });
    return undefined;
  }
  // 恢复默认时值可能本来就和默认一样，只是单独存过一份：照发，存着的那份才会去掉
  if (!isReset && !ops.has(k) && same(a, key, now(), next)) return true;
  jobs.set(k, { how, slot, reset: isReset });
  running.add(slot);   // 占位和「有没有人接手 later」必须在同一刻改，否则正好这时来的一次会被两边都漏掉
  return slots(slot, async () => {
    let goal = next, go = send, wrote = false;
    try {
      if (how.whole && !(await settled(a, ref, key, at, slot, k, next))) return false;
      for (;;) {
        const got = await once(a, ref, key, k, goal, at, go);
        wrote ||= got === 'saved';
        const l = later.get(k);
        // 兜了一圈又回到现在的值，不必再发。上一次不知道写成没有的除外：服务器上可能已经是另一个值，得照最后一次想要的再写一遍
        const back = l && got !== 'unverified' && same(a, key, now(), l.next);
        later.delete(k);
        if (l && !back) { goal = l.next; go = l.send; jobs.set(k, { how, slot, reset: l.reset }); continue; }
        running.delete(slot);
        if (back) ops.delete(k);
        if (wrote && how.restart) { waits.add(k); loadPending().then(() => { if (!pendingItems().length) waits.clear(); }); }
        return back || got === 'saved';
      }
    } finally { running.delete(slot); }
  });
}

/** 整份名单里还有不知道写成没有的：手上这份可能是旧的，先重读，读不到就不发。重读成功之前，那几项一直是「尚未核实」，再点它也不变成「已还原」：服务器上可能已经写成了，下一次还得先重读 */
async function settled(a, ref, key, at, slot, k, next) {
  const open = () => [...ops].filter(([x, op]) => op.state === 'unverified' && jobs.get(x)?.slot === slot);
  const was = ops.get(k);
  if (!open().length) return true;
  ops.set(k, { state: 'saving', next });
  if (await rereadOf(a, key, at)) { for (const [x] of open()) ops.delete(x); return true; }
  ops.set(k, was?.state === 'unverified' ? was : { state: 'failed', next, error: t('名单中有尚未核实的更改，请先重新读取') });
  return false;
}
const rereadOf = (a, key, at) => Promise.resolve().then(() => (a.reread ? a.reread(key, at) : a.load(true))).catch(() => false);

/** 发一次，等到有结果。@returns {Promise<'saved' | 'failed' | 'unverified'>} */
async function once(a, ref, key, k, goal, at, send) {
  let done, broken = null;
  const late = new Promise((r) => { done = r; });
  const reread = () => rereadOf(a, key, at), holds = () => same(a, key, cellOf(ref, at)?.value, goal);
  let r = await runUserChange({
    send, reread, holds,
    // 服务器已经写成，是我们没看懂它的回答（旧服务器少给了字段）：不能抛出去，那样这一行会一直停在「正在保存」
    apply: (reply) => { try { a.apply?.(key, goal, reply, at); } catch (e) { broken = e; } },
    mark: (v) => { if (v) ops.set(k, { state: v, next: later.has(k) ? later.get(k)?.next : goal }); else ops.delete(k); },
    onLate: (x) => done(x),
  });
  if (r.outcome === 'waiting') r = await late;   // 占着不放：它随时可能生效，这时再发一次，先后就乱了
  if (r.outcome === 'saved' && broken) {
    complain(`${ref}：适配层的 apply() 出错：${broken?.message || broken}`);   // i18n-ignore
    ops.set(k, { state: 'saving', next: goal });
    const ok = await reread();
    ops.delete(k);
    r = { outcome: !ok ? 'unverified' : holds() ? 'saved' : 'reverted' };
    if (!ok) ops.set(k, { state: 'unverified', next: goal });
  }
  if (r.outcome === 'saved' || r.outcome === 'unverified') return r.outcome;
  ops.set(k, { state: 'failed', next: goal, error: r.error ? reason(a, r.error) : '' });
  return 'failed';
}
export const reason = (a, e) => (a.explain ? a.explain(e) : tr(errorText(e))) || t('操作失败');

/** 没写成的那一行点「重试」：当初发的是什么就再发什么，确认过的不再问一遍 @param {string} ref @param {At} [at] */
export function retry(ref, at) {
  const k = keyOf(ref, at), op = ops.get(k), job = jobs.get(k);
  if (!op) return;
  const how = { ...job?.how, confirm: undefined };
  if (job?.reset) reset(ref, at, how); else write(ref, op.next, at, how);
}
/** 「尚未核实」点「重新读取」：读到了，屏幕上的值就是准的 @param {string} ref @param {At} [at] */
export async function recheck(ref, at) {
  const a = adapterOf(ref), k = keyOf(ref, at), slot = jobs.get(k)?.slot;
  if (!a || !(await rereadOf(a, splitRef(ref)[1], at))) return;
  for (const [x, op] of ops) if (op.state === 'unverified' && (x === k || (slot && jobs.get(x)?.slot === slot))) ops.delete(x);
}
/** 关掉设置：上次没写成的不留到下次打开。还没有结果的、没核实的照留 */
export function forgetFailures() { for (const [k, op] of ops) if (op.state === 'failed') ops.delete(k); broken.clear(); }

/**
 * 点一个动作。没答应、正在做、失败了回 null。inline：点它的那一行自己写失败原因（broke()），不另出提示条。
 * @param {string} ref @param {At} [at] @param {How & { inline?: boolean }} [how] @returns {Promise<{ toast?: string, go?: import('./manifest/types').Loc } | null>}
 */
export async function act(ref, at, how = {}) {
  const a = adapterOf(ref), key = splitRef(ref)[1], k = keyOf(ref, at);
  if (!a?.act) { if (a) complain(`${ref}：适配层没有这个动作`); return null; }   // i18n-ignore
  if (asking.has(k) || ops.has(k)) return null;
  asking.add(k);
  try { if (!(await agreed(a, key, undefined, at, how))) return null; } finally { asking.delete(k); }
  broken.delete(k);
  ops.set(k, { state: 'saving', next: undefined });
  try {
    const r = (await a.act(key, at)) || {};
    if (r.toast) showToast(r.toast);
    if (how.restart) loadPending();
    return r;
  } catch (e) { if (how.inline) broken.set(k, reason(a, e)); else showToast(reason(a, e), 'err'); return null; } finally { ops.delete(k); }
}
/** 这个动作上一次没做成的原因 @param {string} ref @param {At} [at] */
export const broke = (ref, at) => broken.get(keyOf(ref, at)) || '';
/** 这个动作正在做 @param {string} ref @param {At} [at] */
export const acting = (ref, at) => ops.get(keyOf(ref, at))?.state === 'saving';
