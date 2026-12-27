// 成员管理页的判断逻辑（无界面、无网络，单测见 adminUserChange.test.js）：
// 名单读到哪一步、一次改权限到底生效没有。界面只显示服务器确认过的值，拿不准时如实标出来——
// 管理员以为已经收回的权限其实还在，比多等一下严重得多。

// —— 名单视图 ——
// usersAt = 最近一次读成功的时刻（0 = 从没读到过）；usersErr = 最近一次读失败的原因（成功即清空）。
// 「暂无账号」只在真的读到了空名单时才成立。
export function usersView({ count = 0, usersAt = 0, usersErr = null } = {}) {
  const stale = !!(usersAt && usersErr);
  if (!usersAt) return { view: usersErr ? 'failed' : 'loading', stale };
  return { view: count ? 'list' : 'empty', stale };
}

// —— 错误分类 ——
const timeoutError = () => Object.assign(new Error('timeout'), { code: 'timeout' });
// 200，但回来的不是接口的 JSON（代理页、登录页）
export const invalidResponse = () => Object.assign(new Error('bad response'), { code: 'invalid' });
// 服务器给的原因；网关错误页是整段 HTML，不拿来给人看
export function errorText(e) {
  const b = e?.body;
  const s = typeof b === 'string' ? b : b?.error;
  return s && !/^\s*</.test(s) ? String(s) : String(e?.message || e || '');
}
export function errorKind(e) {
  if (e?.code) return e.code;   // 'timeout' | 'invalid'
  if (e?.rejected || e?.status) return 'http';
  return e?.name === 'TypeError' ? 'network' : 'other';
}
// 服务器明确答了「不行」（4xx，或 200 里带 error）才算没生效。没拿到回应、网关错误、5xx、回来的不是接口的 JSON，
// 都可能是写进去之后才断的，只能重读一次再下结论。
export function isUncertain(e) {
  if (e?.rejected) return false;
  return !(e?.status >= 400 && e.status < 500);
}

// fetch 自己不会超时。到点先不等了，请求本身不掐：掐掉也拦不住服务器处理。
export function withTimeout(promise, ms) {
  if (!ms) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError()), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// —— 读的先后 ——
// 名单有好几处在读，回来的先后不等于发出的先后；而写入之前发出的读，带回来的可能是旧值。
//   wrote()     写操作有了结果：此前发出的读一律作废
//   verdict(n)  第 n 次读回来了：'apply' 采用 | 'newer' 已有更新的数据在用 | 'outdated' 写入前发出的，要重读
export function createReadGate() {
  let issued = 0, floor = 0, applied = 0;
  return {
    issue: () => ++issued,
    latest: (n) => n === issued,
    wrote() { floor = issued; },
    verdict: (n) => (n <= floor ? 'outdated' : n < applied ? 'newer' : 'apply'),
    applied(n) { applied = Math.max(applied, n); },
  };
}

// —— 逐项标记 —— { [账号 id]: { [项]: 'saving' | 'waiting' | 'unverified' } }
export function withMark(marks, id, item, value) {
  const { [item]: _old, ...rest } = marks[id] || {};
  const next = value ? { ...rest, [item]: value } : rest;
  const { [id]: _user, ...others } = marks;
  return Object.keys(next).length ? { ...others, [id]: next } : others;
}
// 重新读到名单 = 屏幕上的值都核实过了；请求还没有结果的（saving / waiting）不动
export function verifiedMarks(marks) {
  let out = marks;
  for (const [id, items] of Object.entries(marks)) for (const [item, v] of Object.entries(items)) if (v === 'unverified') out = withMark(out, id, item, '');
  return out;
}
// 这个人身上最该告诉管理员的一种状态；prefix 只看某一组（'agents:'）
export function markOf(marks, id, prefix = '') {
  const vals = Object.entries(marks[id] || {}).filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
  return ['waiting', 'unverified', 'saving'].find((v) => vals.includes(v)) || '';
}

// 同一个键上的操作一次只许一个，后到的直接丢弃（返回 undefined）。整份名单一起提交的接口要从核实旧值起就占住：
// 等核实时标记还是「尚未核实」，这时连点两项，两次都拿着写入前的名单，后到的会把先到的盖掉。
export function createSlots() {
  const held = new Set();
  return async (key, fn) => {
    if (held.has(key)) return undefined;
    held.add(key);
    try { return await fn(); } finally { held.delete(key); }
  };
}

// —— 改一项权限 ——
//   send()     发请求；reread() 重读名单，resolve true = 屏幕上已是写入之后的数据
//   apply(r)   服务器确认后把新值写进名单；holds() 当前名单里这项是不是想要的样子
//   mark(v)    'saving' | 'waiting' | 'unverified' | ''
//   onLate(res) 返回 waiting 之后，请求终于有了结果
//   recheckMs  连接断了但服务器可能还在处理：读到旧值时隔这么久再读一次才下结论
// 返回 { outcome, r?, error? }：
//   saved 已生效 | rejected 服务器拒绝 | reverted 重读后确认没生效 | unverified 重读也失败，不知道生效没有
//   | waiting 到点了请求还没回来：读到的旧值说明不了什么，它随时可能生效，此时说「未生效」是错的
export async function runUserChange({ send, reread, apply, holds, mark, onLate, timeoutMs = 30000, recheckMs = 3000 }) {
  async function ask() {
    try {
      const r = await send();
      if (r?.error) return { error: Object.assign(new Error(r.error), { rejected: true }) };
      return r && typeof r === 'object' ? { r } : { error: invalidResponse() };
    } catch (error) { return { error }; }
  }
  async function conclude({ r, error }) {
    if (!error) { apply(r); mark(''); reread(); return { outcome: 'saved', r }; }
    if (!isUncertain(error)) { mark(''); reread(); return { outcome: 'rejected', error }; }
    let ok = await reread();
    if (ok && !holds() && recheckMs) { await new Promise((done) => setTimeout(done, recheckMs)); ok = await reread(); }
    mark(ok ? '' : 'unverified');
    return { outcome: !ok ? 'unverified' : holds() ? 'saved' : 'reverted', error };
  }
  mark('saving');
  const asked = ask();
  let answer;
  try { answer = await withTimeout(asked, timeoutMs); }
  catch (error) {
    if (await reread() && holds()) { mark(''); asked.then(() => reread()); return { outcome: 'saved', error }; }
    mark('waiting');
    asked.then(conclude).then((res) => onLate?.(res));
    return { outcome: 'waiting', error };
  }
  return conclude(answer);
}
