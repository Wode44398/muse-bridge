// 用自己的还是服主的，自己的里头用哪一个：各家共用这一份规矩。
//   · 自己的一个用尽了换自己的下一个（可关）；
//   · 跨到另一边，只有他明确打开了那个开关才行；服主后来关了这项功能，也不替他换成服主的。
// 「用尽」怎么判各家不同，由调用方给：blockOf(账号) / blocked() 回 { type, until } 或 null。

/**
 * 自己的号里挑一个。block 有值 = 都用不了，回的是当前那个（照跑，由官方程序说清限额与恢复时间）；from 有值 = 不是当前那个了。
 * @param {any[]} list 能选的，按顺序（registry.mjs usableOwn）
 * @param {{ strategy: string, autoNext: boolean }} prefs
 */
export function chooseOwn(list, prefs, blockOf) {
  if (!list.length) return null;
  const cur = list.find((a) => a.active) || list[0];
  if (prefs.strategy === 'primary' && prefs.autoNext) {
    const a = list.find((x) => !blockOf(x));
    if (a) return { ...a, block: null, from: a.id === cur.id ? null : cur, why: blockOf(cur)?.type || 'primary_back' };
  }
  const block = blockOf(cur);
  if (!block || !prefs.autoNext) return { ...cur, block, from: null, why: '' };
  // 从当前这个往下找，到底了回到开头
  const i = list.indexOf(cur);
  const next = [...list.slice(i + 1), ...list.slice(0, i)].find((a) => !blockOf(a));
  return next ? { ...next, block: null, from: cur, why: block.type || 'limit' } : { ...cur, block, from: null, why: '' };
}

/** 没有能用的账号时，他自己能做什么：'add' 登录自己的 | 'fix' 去账号页处理已有的，或改回服主的 | '' 只能找管理员。 */
export const wayOut = ({ gate, mine, shared }) => (gate.ok ? (mine ? 'fix' : 'add') : shared ? 'fix' : '');

/** 照他的选择该用哪一边，不看此刻用不用得了。没选过：服主有就用服主的；服主一个都没配，就用自己的。别人代他发起的一律用服主的。 */
export const wantSide = ({ gate, prefs, own, shared }) => (gate.why === 'proxy' ? 'shared' : prefs.source || (shared || !own ? 'shared' : 'own'));

/**
 * @param {{ gate: { ok: boolean, why: string }, prefs: any, own: any, shared: boolean, blocked: () => ({ type: string } | null) }} o
 *   own = chooseOwn 的结果；shared = 服主那边给不给；blocked() = 服主那边此刻为什么用不了
 * @returns {{ side: 'own' | 'shared', moved: '' | 'own' | 'shared', why: string } | { side: 'none', why: 'closed' | 'own' | 'shared' }}
 *   moved = 从哪边换过来的，why = 为什么换（'frozen' 自己的全冻着）；没得用时 why = 缺的是哪一头
 */
export function pickSide({ gate, prefs, own, shared, blocked }) {
  const ready = !!own && !own.block, want = wantSide({ gate, prefs, own, shared });
  if (want === 'own') {
    // 服主后来关了这项功能：他选的是自己的，不能替他换成服主的
    if (!gate.ok) return { side: 'none', why: 'closed' };
    if (ready) return { side: 'own', moved: '', why: '' };
    if (prefs.ownToShared && shared && !blocked()) return { side: 'shared', moved: 'own', why: own ? own.block.type : 'frozen' };
    return own ? { side: 'own', moved: '', why: '' } : { side: 'none', why: 'own' };
  }
  if (prefs.sharedToOwn && ready) {
    const block = shared ? blocked() : { type: 'none' };
    if (block) return { side: 'own', moved: 'shared', why: block.type };
  }
  return shared ? { side: 'shared', moved: '', why: '' } : { side: 'none', why: 'shared' };
}
