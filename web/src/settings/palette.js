// 命令面板用的入口：把清单变成面板里的条目。哪一页、哪一行、叫什么、什么时候出现，都和设置页是同一份。
//   { id, sec（在哪一页，显示用）, secId（新地址，「打开对应设置页」去那里）, label, keys（只拿来匹配的词）,
//     ctl: 'toggle' 开关 | 'seg' 两三个互斥值（回车轮换）| 'pick' 多个值（回车进下一步选）| 'go' 只能跳过去,
//     options?: [[值, 名字]…], get(), set(v)（没写成就抛错）, text()（当前值的名字）, ask(v)（改成这个值要不要先问：{ title, body, yes } 或 null） }
//
// 就地能改的只有标了 standalone 的几个适配层（本机偏好、通知、Claude Code 注册表），其余的页只给跳转。
// 桌面的快速提问小窗也带着它：不引适配层登记表和外壳，否则整套设置都会编进那扇窗。单测看着这条界线。
import { agentOn, me } from '../lib/state.svelte.js';
import { errorKind, withTimeout } from '../lib/adminUserChange.js';
import { recall } from '../lib/lastKnown.js';
import { collabDenied, collabOn } from '../lib/collab/hub.svelte.js';
import { homeSys } from '../lib/wallpaper.svelte.js';
import { t, tr } from '../lib/i18n.js';
import general from './adapters/general.svelte.js';
import notify from './adapters/notify.svelte.js';
import look from './adapters/look.svelte.js';
import home from './adapters/home.svelte.js';
import claude from './adapters/claude.svelte.js';
import claudeLocal from './adapters/claudeLocal.svelte.js';
import { complain } from './complain.js';
import { splitRef } from './core/refs.js';
import { holds, readCell } from './core/when.js';
import { resolvePage, text } from './core/resolve.js';
import { pageState } from './core/target.js';
import { leave } from './guard.js';
import { CAN, here, probeKey } from './here.svelte.js';
import { GROUPS, PAGES } from './manifest/index.js';
import KW from './manifest/kw/index.js';
import OLD from './manifest/old.js';

/** @typedef {import('./manifest/types').Adapter} Adapter */

/** @type {Record<string, Adapter>} */
const ADAPTERS = Object.fromEntries([general, notify, look, home, claude, claudeLocal].map((a) => [a.id, a]));
const adapterOf = (ref) => ADAPTERS[splitRef(ref)[0]];
const cellOf = (ref, at) => adapterOf(ref)?.cell(splitRef(ref)[1], at);

/** 这里不发请求去问：上次问到过「没有」的不列，没问过的照列，点过去以后由设置页自己判断 */
const cx = /** @type {import('./manifest/types').Cx} */ ({
  __proto__: here,
  agent: (id) => (me.kind === 'none' ? id === 'claude' : agentOn(id)),
  probe: (id) => (id === 'collab' ? collabOn() || !collabDenied() : CAN[id]() && recall(probeKey(id)) !== false),
  read: (ref, at) => readCell(cellOf(ref, at)),
  failed: () => false,
});
const byId = new Map(PAGES.map((p) => [p.id, p]));
/** @type {import('./core/resolve.js').Env} */
const env = {
  cx, old: OLD, page: (id) => byId.get(id),
  describe: (ref) => { const a = adapterOf(ref); return a ? a.describe?.(splitRef(ref)[1]) : { load: 'idle' }; },
  visible: (ref) => { const a = adapterOf(ref); return a ? a.visible?.(splitRef(ref)[1]) ?? true : undefined; },
  absent: (ref, at) => cellOf(ref, at) === null,
};

const refOf = (r) => (r.type === 'reg' ? `${r.from}.${r.key}` : r.bind);
const mine = (r) => ['toggle', 'choice', 'reg'].includes(r.type) && !!ADAPTERS[splitRef(refOf(r))[0]] && r.palette !== false;
/** 有能就地改的行的页。本机的排前面：一句话改设置按次序找，「通知」「深色」这类词先对上它们 */
const ROWS = PAGES.filter((p) => !p.arg && p.sections.some((s) => s.save !== 'form' && s.rows.some(mine)))
  .sort((a, b) => Number(b.group === 'device') - Number(a.group === 'device'));

const GROUP = new Map(GROUPS.map((g) => [g.id, g]));
const titles = (page) => { const out = []; for (let p = page; p; p = byId.get(p.parent || '')) out.unshift(text(p.title, cx)); return out; };
const still = { get: () => null, set: async () => {}, text: () => '', ask: () => null };

/** 写一项，等到有结果。没写成就抛错，值不动 @param {Adapter} a @param {string} key @param {unknown} v */
async function put(a, key, v) {
  if (a.leaves?.includes(key) && !(await leave('close'))) return;
  try {
    const r = await withTimeout(/** @type {any} */ (a.send)(key, v), 30_000);
    a.apply?.(key, v, r);
  } catch (e) {
    // 没有回音不等于没存：重读一次，读到的就是想要的值，算存好了
    if (errorKind(e) === 'timeout') {
      const read = await Promise.resolve(a.load(true)).catch(() => false);
      if (read && a.cell(key)?.value === v) return;
      if (!read) throw new Error(t('无法确认更改是否生效，请在设置页中查看'));
    }
    throw new Error((errorKind(e) === 'timeout' ? t('保存失败，已还原') : a.explain ? a.explain(e) : tr(/** @type {any} */ (e)?.body?.error || /** @type {any} */ (e)?.message || '')) || t('操作失败'));
  }
}

/** @param {any} row resolvePage() 给的一行 @param {{ sec: string, keys: string }} base */
function item(row, { sec, keys }) {
  const [id, key] = splitRef(row.bind), a = ADAPTERS[id], cell = () => a.cell(key);
  const o = { id: row.id, sec, secId: row.loc, label: String(row.label), keys };
  const go = { ...o, ctl: 'go', ...still };
  if (row.pending || row.palette === 'go') return go;
  const value = () => cell()?.value;
  const ask = (v) => {
    if (!row.confirm) return null;
    if (row.confirm !== 'ask') return row.confirm.on && !row.confirm.on.includes(v) ? null : { title: text(row.confirm.title, cx), body: text(row.confirm.body, cx), yes: text(row.confirm.yes, cx) };
    if (a.ask) return a.ask(key, v);
    // 标了要确认、又没有人给文案：宁可不改，也不能悄悄放行
    complain(`${row.bind} 要确认，但适配层没有 ask()`);   // i18n-ignore
    throw new Error(t('请在设置页中更改此项'));
  };
  if (row.type === 'toggle') {
    const get = () => !!value() !== !!row.invert;
    return { ...o, ctl: 'toggle', get, set: (v) => put(a, key, row.invert ? !v : !!v), text: () => (get() ? t('开启') : t('关闭')), ask: (v) => ask(row.invert ? !v : !!v) };
  }
  const options = (row.options || cell()?.options || []).filter((x) => !x.off).map((x) => [x.value, text(x.label, cx)]);
  if (options.length < 2) return go;
  return { ...o, ctl: options.length <= 3 ? 'seg' : 'pick', options, get: value, set: (v) => put(a, key, v), ask,
    text: () => options.find((x) => x[0] === value())?.[1] ?? cell()?.text ?? '' };
}

/** 壁纸在设置里是一块面板，清单只登记了跳转；面板里一直能直接换，照旧给 */
function wallpaper() {
  if (cx.single || cx.plugin('wallpapers') === false) return [];
  const slot = homeSys(), key = 'wall.' + slot, options = (look.cell(key)?.options || []).map((o) => [o.value, o.label || o.value]);
  if (options.length < 2) return [];
  const page = /** @type {any} */ (byId.get('device/look'));
  return [{ id: 'look.wall', sec: text(page.title, cx), secId: 'device/look@wallpaper', label: t('壁纸'), keys: KW['look.wall.' + slot] || '', ctl: 'pick', options,
    get: () => look.cell(key)?.value, set: (v) => put(look, key, v), text: () => look.cell(key)?.text || '', ask: () => null }];
}

function rows() {
  const out = [];
  for (const page of ROWS) {
    if (pageState(env, page) !== true) continue;
    const sec = titles(page).join(' › ');
    for (const s of resolvePage(env, { page: page.id }, { pending: true }).sections) {
      for (const r of s.rows) {
        if (!('bind' in r) || !ADAPTERS[splitRef(r.bind)[0]] || !['toggle', 'choice'].includes(r.type) || r.palette === false || r.save === 'form') continue;
        out.push(item(s.pending ? { ...r, pending: true } : r, { sec, keys: [s.title, KW[r.id] || '', splitRef(r.bind)[1]].filter(Boolean).join(' ') }));
      }
    }
    if (page.id === 'device/look') out.push(...wallpaper());
  }
  return out;
}

function pages() {
  return PAGES.filter((p) => !p.arg && !p.go && pageState(env, p) !== false).map((p) => {
    const up = titles(byId.get(p.parent || '')), g = GROUP.get(p.group);
    return { id: 'go.' + p.id, sec: [g && holds(g.when, cx) !== false ? text(g.title, cx) : '', ...up].filter(Boolean).join(' › ') || t('设置'), secId: p.id, label: text(p.title, cx), keys: KW[p.id] || '', ctl: 'go', ...still };
  });
}

/** 全部设置项（每次现算：可见性、选项、当前值都跟着身份和此刻的状态走） */
export const settingItems = () => (me.kind === 'none' ? [] : [...rows(), ...pages()]);

/** 呼出面板时调一次：Claude 那一组的值来自服务器，开机启动、接收通知在桌面客户端里另有一份 */
export function warmSettings() {
  if (me.kind === 'none') return;
  for (const a of [general, notify, ...(agentOn('claude') ? [claude] : [])]) Promise.resolve(a.load()).catch(() => {});
}
