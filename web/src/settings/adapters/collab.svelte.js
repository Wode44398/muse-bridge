// 适配层 · 协作：全局上限、各 agent 专长、有哪些协作空间。状态和写队列与旧外壳共用一份（components/settings/collab/store.svelte.js），
// 某一个协作空间的设置在 space.svelte.js。
import { agentName, isAgent } from '../../lib/collab/agents.js';
import { t } from '../../lib/i18n.js';
import { ui } from '../../lib/state.svelte.js';
import { collabRows, collabSet as C, collabSpaceCount, errMsg, limitText, loadHints, loadSpaces, mountCollabSettings, sendGlobalLimit, sendHint } from '../../components/settings/collab/store.svelte.js';
import { LIMIT_KEYS, anyLimitChanged, hintDirty, hintRows, limitChanged, limitKeys, limitOptions } from '../../components/settings/collab/core.js';
import { errorKind } from '../../lib/collab/spaceErrors.js';
import { ready } from './cell.js';

/** 登记读得怎么样；space.svelte.js 也用 @returns {import('../manifest/types').Cell['load']} */
export const spacesLoad = () => (C.spaces ? (C.loadErr || ui.offline ? 'stale' : 'ready') : C.loadErr ? 'failed' : 'loading');
const hintsLoad = () => (C.hints ? (C.hintsErr || ui.offline ? 'stale' : 'ready') : C.hintsErr ? 'failed' : 'loading');
export const cell = (load, value, more = {}) => (load === 'loading' || load === 'failed' ? { value: undefined, state: /** @type {const} */ ('ok'), load } : ready(value, { load, ...more }));
/** 根页、协作、协作空间同时要这一份时只取一次；写完以后要的是新的，不等在路上的那次 @param {() => Promise<boolean>} run */
function single(run) {
  let going = /** @type {Promise<boolean> | null} */ (null);
  return (force = false) => {
    if (going && !force) return going;
    const p = run().finally(() => { if (going === p) going = null; });
    return (going = p);
  };
}
export const readSpaces = single(() => loadSpaces().then(() => !C.loadErr));
const readHints = single(() => loadHints().then(() => !C.hintsErr));

/** 没写成的原因；space.svelte.js 也用。归不出类的只写状态码：行上已经有「保存失败」，不重复说一遍 */
export const whyOf = (e) => (e?.rejected ? e.message : ['server', 'other'].includes(errorKind(e)) ? t('服务器返回 {code}', { code: e.status }) : errMsg(e));

/** 分页的正式名字：Claude 在这里是一家 agent，写 Claude Code */
export const nameOf = (id) => (id === 'claude' ? 'Claude Code' : agentName(id));
export const markOf = (id) => /** @type {import('../manifest/types').AgentId | undefined} */ (isAgent(id) ? id : undefined);
const hint = (id) => (C.hints || []).find((a) => a.id === id);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'collab',
  load: async (force) => (await Promise.all([readSpaces(force), readHints(force)])).every(Boolean),
  open: () => mountCollabSettings(false),
  cell(key, at) {
    // 旧服务器没有登记接口、没有全局上限：那几行不出
    if (LIMIT_KEYS.includes(key)) {
      if (C.noApi || (C.spaces && !(C.hasGlobal && limitKeys(C.builtin, C.range).includes(key)))) return null;
      return cell(spacesLoad(), C.defaults[key], { changed: limitChanged(C.global, key, C.builtin, C.range),
        options: limitOptions(key, C.builtin, C.range).map((o) => ({ value: o.value, label: o.isDefault ? t('{n}（默认）', { n: limitText(o.value) }) : limitText(o.value) })) });
    }
    if (key === 'limitsChanged') return ready(anyLimitChanged(C.global, C.builtin, C.range));
    if (key === 'count') { const n = collabSpaceCount(); return ready(n, { text: n ? t('{n} 个协作空间', { n }) : '' }); }
    if (key === 'spaces') return C.noApi ? ready(collabSpaceCount()) : cell(spacesLoad(), C.spaces?.length);
    if (key === 'hints') return cell(hintsLoad(), C.hints?.length);
    if (key === 'hint') return cell(hintsLoad(), hint(at?.arg)?.hint ?? null, { changed: hint(at?.arg)?.hintBy === 'user' });
    if (key === 'hintExists') return cell(hintsLoad(), !!hint(at?.arg));
    if (key === 'hintName') return at?.arg ? ready(nameOf(at.arg)) : null;
    return undefined;
  },
  // 协作空间给搜索用：按名字找得到某一个；名单由面板 CollabSpaces 画
  items: (key) => (key === 'spaces' ? collabRows().on.map((r) => ({ id: r.key, title: r.name })) : hintRows(C.hints).map((a) => ({ id: a.id, title: nameOf(a.id), mark: markOf(a.id), sub: a.hint || t('未设置'), go: { page: 'shared/collab-hint', arg: a.id } }))),
  send: (key, next, at) => (key === 'hint' ? sendHint(at?.arg, String(next || '')) : sendGlobalLimit(key, Number(next))),
  reset: (key) => sendGlobalLimit(key, null),
  describe: (key) => (LIMIT_KEYS.includes(key) ? { type: 'choice', label: '', def: C.builtin[key] } : null),
  // 回包已经换进共用的状态里
  apply() {},
  reread: (key) => (key === 'hint' ? readHints(true) : readSpaces(true)),
  same: (key, now, next) => (key === 'hint' ? !hintDirty(now, next) : now === next),
  async act(key, at) {
    if (key === 'resetLimits') await sendGlobalLimit('', null);
    if (key === 'resetHint') await sendHint(at?.arg, '');
  },
  explain: whyOf,
};
