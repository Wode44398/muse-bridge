// 「子 agent 调用策略」那一行（四家各一份）：on 是策略里的总开关，line 写生效的是哪一套、管哪几样，关着时是空串；state 同 line，关着时写「已关闭」。
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { t, tc } from '../../lib/i18n.js';

/** 各家怎么称呼派出去的那些；Codex 与 Antigravity 没有工作流这一项 */
const SUB = { codex: t('子智能体'), agy: t('子代理') };
/** 生效的那一套叫什么、开着哪几个范围；一个都没勾也照实说 @param {any} p 策略文件 @param {any} claude dimensio 跟随 Claude 时，那边生效的那一套；跟着谁写在上面开关那一行 @param {string} scope */
function line(p, claude, scope) {
  if (!p.enabled) return '';
  const s = p.follow ? claude : (p.strategies || []).find((x) => x.id === p.activeId) || p.strategies?.[0];
  const on = [!SUB[scope] && p.scope?.workflow && tc('调用范围', '工作流'), p.scope?.subagent && (SUB[scope] || tc('调用范围', '普通子 agent')), p.scope?.session && tc('调用范围', '发起新会话')].filter(Boolean);
  const named = !!s?.name && s.name !== '默认';   // i18n-ignore 迁移时自动建的那套存的就是这个名字，跟着界面语言走
  return (named ? s.name : t('默认')) + ' · ' + (on.length ? on.join(t('、')) : t('未选生效范围'));
}

/**
 * @param {string} id @param {ReturnType<typeof import('../../lib/dispatchPolicy.svelte.js').createDispatchStore>} store
 * @returns {import('../manifest/types').Adapter}
 */
export function dispatchRow(id, store) {
  const { dp } = store, scope = store.scope === 'claude' ? {} : { scope: store.scope };
  const load = () => ({ load: /** @type {const} */ (dp.policy ? (dp.err ? 'stale' : 'ready') : dp.err ? 'failed' : 'loading') });
  /** 跟随 Claude 的，和不能改的：只读一行，写明归谁 */
  const lock = () => (dp.policy?.follow ? { lock: { by: t('跟随 Claude 的策略'), go: { page: 'agents/dimensio/dispatch' } } }
    : dp.policy && dp.canEdit === false ? { lock: { by: t('当前身份仅可查看调用策略，无法修改。') } } : {});
  return {
    id,
    // Claude Code 那份：不是管理员、也不能跑命令的成员没有这一项，不去问。dimensio 那份能用它的人都看得到，只是不一定能改
    load: (force) => (me.kind === 'admin' || me.tier === 'pro' || store.scope === 'dimensio' ? store.loadDispatch({ force: !!force }) : Promise.resolve(true)),
    cell(key) {
      if (key === 'on') return { value: dp.policy ? !!dp.policy.enabled : undefined, state: 'ok', ...load(), ...lock() };
      if (key === 'follow') return { value: dp.policy ? dp.policy.follow === true : undefined, state: 'ok', ...load() };
      if (key === 'line') return { value: dp.policy ? line(dp.policy, dp.claude, store.scope) : undefined, state: 'ok', ...load() };
      if (key === 'state') { const text = dp.policy ? line(dp.policy, dp.claude, store.scope) || t('已关闭') : undefined; return { value: text, text, state: 'ok', ...load() }; }
      return undefined;
    },
    send: (_key, next) => api.post('/api/claude/dispatch/update', { patch: { enabled: next }, ...scope }),
    apply: (_key, _next, r) => store.adoptReply(r),
    reread: () => store.loadDispatch({ force: true }),
  };
}
