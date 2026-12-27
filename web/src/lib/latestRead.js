// 同一份数据有几处在读时，只采用最后发出的那一次：先发的可能是写入之前的旧样子，晚到了会把刚写成的盖回去，画面一直停在错的值上。
// 被后一次顶掉的跟着后一次走：写完重读核对的人，等到的才是新的一份。
/** 代理页、登录页也是 200，但回来的是一段文字：算没读到，不能当成「没有」画成空的，更不能去读它的字段 @param {any} r */
export function answered(r) {
  if (typeof r === 'string') throw Object.assign(new Error('服务器响应无效'), { code: 'invalid' });   // i18n-ignore 显示处包 tr()
  return r;
}
const LONG = 30_000;
/**
 * 一次读取：30 秒没有回音算没读到，回来的是网页也算。同一时刻只许一次的读取都要套它：连接断了而两头都不知道时，
 * 那一次永远不结束，后面的全在等它，点重试、关掉再开都没有用。
 * @param {Promise<any>} p
 */
export const asked = (p) => new Promise((ok, no) => {
  const id = setTimeout(() => no(Object.assign(new Error('请求超时'), { code: 'timeout' })), LONG);   // i18n-ignore 显示处包 tr()
  p.then(answered).then(ok, no).finally(() => clearTimeout(id));
});
/**
 * bare：此刻屏幕上是不是什么都没有。是的话，后发的断了就用已经读到的那份；
 * 已经画着东西的（上次的快照、写成后的新值）不能用：先发的可能是写入之前的样子，会把刚写成的盖回去。
 * @returns {<T>(get: () => Promise<any>, put: (r: any) => T, fail: (e: any) => T, bare?: () => boolean) => Promise<T>}
 */
export function latestRead() {
  let last = /** @type {any} */ (null), seq = 0, taken = 0, kept = /** @type {{ n: number, r: any } | null} */ (null);
  return (get, put, fail, bare) => {
    const n = ++seq;
    const p = asked(get()).then((r) => {
      if (last === p) { taken = n; kept = null; return put(r); }
      if (n > Math.max(taken, kept?.n || 0)) kept = { n, r };
      return last;
    }).catch((e) => {
      if (last !== p) return last;
      const r = kept?.r; kept = null;
      if (r !== undefined && bare?.() && ![401, 403, 404].includes(e?.status)) try { return put(r); } catch {}
      return fail(e);
    });
    return (last = p);
  };
}
