// 共用面板里的开关接到设置唯一的写入口（write.svelte.js）：同一项连点、超过 30 秒、被拒绝、不知道写成没有，和清单里的行一个样。
// 面板只认这几样，不直接引设置里的东西；旧外壳不给 ops，面板照旧自己发请求。
import { blocked, recheck, retry, viewCell, write } from '../write.svelte.js';

/** @param {string} id 适配层 */
export const opsOf = (id) => ({
  /** 某一项现在的样子：on 画在开关上的，其余原样交给控件 @param {string} key @param {string} [item] */
  at(key, item = '') {
    const ref = `${id}.${key}`, at = { item }, c = viewCell(ref, at), going = c?.state === 'saving' || c?.state === 'waiting', why = blocked(ref, at);
    return { on: !!(going ? c?.next : c?.value), value: going ? c?.next : c?.value, state: !c || c.state === 'ok' ? '' : c.state === 'failed' ? 'rejected' : c.state, error: c?.error || '',
      disabled: !!why, stale: why === 'stale', onretry: () => retry(ref, at), onrecheck: () => recheck(ref, at) };
  },
  /** @param {string} key @param {string} item @param {unknown} next @param {import('../write.svelte.js').How} [how] */
  set: (key, item, next, how) => write(`${id}.${key}`, next, { item }, how),
});
