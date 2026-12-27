// 根页、左栏、首页共用：这一刻看得见哪些页，一页在那里是什么样的一行。
import { recall, remember } from '../../lib/lastKnown.js';
import { t } from '../../lib/i18n.js';
import { cellOf } from '../adapters/index.js';
import { cx, env, manifest } from '../context.svelte.js';
import { text } from '../core/resolve.js';
import { pageState } from '../core/target.js';

// 条件还没定的页照上次的样子画：探针、名单要一两秒才回来，等到了再插进来会把下面整列推开
const LK = 'settings.root';
const last = new Set(recall(LK) || []);

/** @param {import('../manifest/types').Page} p */
export const shown = (p) => { const s = pageState(env, p); return s === undefined ? last.has(p.id) : s; };
/** 都定下来了才记：记半截会把没定的当成没有 */
export function rememberRoot() {
  const states = manifest.pages.filter((p) => !p.arg || p.arg.list).map((p) => [p.id, pageState(env, p)]);
  if (states.some(([, s]) => s === undefined)) return;
  last.clear();
  for (const [id, s] of states) if (s) last.add(String(id));
  remember(LK, [...last]);
}

const words = (ref) => { const c = ref && cellOf(ref); return !c || c.value == null || c.value === false ? '' : c.text ?? (c.value === true ? '' : String(c.value)); };

/** 一页 → NavRow 的属性。带参数又列得出来的（插件面板）一个对象一行 @param {import('../manifest/types').Page} p @returns {{ key: string, loc: import('../manifest/types').Loc, label: string, value: string, tag: string, count: number, dot: boolean, icon?: string, mark?: string }[]} */
export function rowsOf(p) {
  if (!shown(p)) return [];
  const todo = p.attention ? cellOf(p.attention)?.value : 0;   // 数字画成件数，真只画一个点
  const base = { icon: p.icon, mark: p.mark, tag: p.legacy ? t('旧版') : '' };
  const count = todo === true ? 0 : Number(todo) || 0, dot = todo === true;
  if (p.arg) return (p.arg.list ? env.items(p.arg.list) : []).map((it) => ({ ...base, key: `${p.id}:${it.id}`, loc: { page: p.id, arg: it.id }, label: it.title, value: it.value || '', count: 0, dot: false }));
  return [{ ...base, key: p.id, loc: { page: p.id }, label: text(p.title, cx), value: words(p.value), count, dot }];
}

/** 一组里排在根页上的那几页（子页不算） @param {import('../manifest/types').Group} group */
export const topPages = (group) => manifest.pages.filter((p) => p.group === group.id && !p.parent);
/** 左栏里没有的子页：带参数的（某台设备）列不出来，填一张表的（新建转发，id 以 -new 结尾）只从上一级进 @param {import('../manifest/types').Page | undefined} p */
export const unlisted = (p) => !!p && (!!p.arg || /-new$/.test(p.id));
/** 一页底下的子页：左栏进到这一页时就地展开 @param {import('../manifest/types').Page} p */
export const childPages = (p) => manifest.pages.filter((x) => x.parent === p.id && !unlisted(x));
/** 「服务器」一组收成一行，展开后是概况和它底下的几页 @param {import('../manifest/types').Group} group */
export const serverPages = (group) => topPages(group).flatMap((p) => [p, ...childPages(p)]);
/** 手机上「服务器」平时是一行，点进概况；概况还是旧版时，它底下的页没有别的地方进得去，先都列出来 @param {import('../manifest/types').Group} group */
export const phonePages = (group) => (group.collapse && topPages(group).every((p) => p.legacy) ? serverPages(group) : topPages(group));
