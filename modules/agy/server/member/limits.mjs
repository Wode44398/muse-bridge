// 成员自己的 Antigravity 账号：此刻用不用得了、还剩多少。都以官方程序说的为准（说错了也只影响他自己），只放内存，重启后用到再读。
// Gemini 与 Claude / GPT 两组模型的额度各算各的（pool/router.mjs groupOfModel），一组用尽不耽误另一组；登录失效与模型无关，组记 *。
const cool = new Map();     // 账号 → Map(组 → { until, reason: 'limit' | 'auth' | 'verify' | 'gone' })
const quotas = new Map();   // 账号 → { buckets, at, error }
const catalogs = new Map(); // 账号 → 官方程序最近一次报的模型清单（AcpClient.lastCatalog 那种）

const alive = (c) => (c && c.until > Date.now() ? c : null);
/** 这个账号在这一组模型上此刻为什么用不了；能用回 null。不给组 = 两组都用不了才算。 */
export function cooling(id, group = '') {
  const m = cool.get(id);
  if (!m) return null;
  if (alive(m.get('*'))) return m.get('*');
  if (group) return alive(m.get(group));
  const both = [alive(m.get('gemini')), alive(m.get('3p'))];
  return both.every(Boolean) ? both.sort((a, b) => a.until - b.until)[0] : null;
}
export function markCooling(id, { group = '*', until, reason = 'limit' }) {
  if (!cool.has(id)) cool.set(id, new Map());
  cool.get(id).set(group, { until, reason });
}
/** 不给组 = 整个账号重新算；给了组 = 这一组（和登录）好了，另一组用尽的照旧。 */
export function clearCooling(id, group = '') { if (!group) cool.delete(id); else for (const g of ['*', group]) cool.get(id)?.delete(g); }

export const quotaOf = (id) => quotas.get(id) || null;
export function noteQuota(id, buckets, error = null) { quotas.set(id, { buckets: buckets || quotas.get(id)?.buckets || [], at: Date.now(), error }); }
export const catalogOf = (id) => catalogs.get(id) || null;
export function noteCatalog(id, catalog) { if (catalog) catalogs.set(id, catalog); }
export function forgetAccount(id) { cool.delete(id); quotas.delete(id); catalogs.delete(id); }
export function _resetLimitsForTest() { cool.clear(); quotas.clear(); catalogs.clear(); }
