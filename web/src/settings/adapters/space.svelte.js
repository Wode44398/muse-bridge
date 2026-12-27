// 适配层 · 某一个协作空间：参与的 agent、派发前确认、上限、记忆目录、关闭。at.arg 是工作空间的键（多半是路径，里面可能有 #、冒号、中文）。
// 登记、写队列与旧外壳共用一份（components/settings/collab/store.svelte.js）。改动一律交给写队列：参与名单与上限是整份替换，
// 每一发轮到时才按上一发落定的登记算请求体，所以连着拨两家不会互相盖掉。
import { untrack } from 'svelte';
import { requestGoal } from '../../components/collab/goalRequest.svelte.js';
import { collabAgents, collabRows, collabSet as C, limitText, loadMemory, memOf, memorySourceName, mountCollabSettings, sendSpace } from '../../components/settings/collab/store.svelte.js';
import { LIMIT_KEYS, UNLIMITED, agentOn, anyLimitChanged, lastAgent, limitChanged, limitKeys, limitOptions, memoryView, rowOf } from '../../components/settings/collab/core.js';
import { hub } from '../../lib/collab/hub.svelte.js';
import { hasNativePickDirectory, nativePickDirectory } from '../../lib/nativeDesktop.js';
import { t } from '../../lib/i18n.js';
import { leave } from '../guard.js';
import { pickServerFolder } from '../state/pick-folder.js';
import { ready } from './cell.js';
import { cell, markOf, nameOf, readSpaces, spacesLoad, whyOf } from './collab.svelte.js';

/** @typedef {import('../manifest/types').At} At */
/** @typedef {import('../manifest/types').Cell} Cell */
const rowAt = (at) => (at?.arg ? rowOf(collabRows(), at.arg) : null);
/** 名单能信了没有：总览到了，或登记拿到了 */
const settled = () => hub.ready || C.spaces !== null;
/** 旧服务器没有登记接口：除了上限，总览里都有 */
const load = () => (C.noApi ? 'ready' : spacesLoad());
/** 登记里的一格。登记没到时先用总览里的顶上，不让整页先空着 @param {At | undefined} at @param {(entry: any, row: any) => unknown} pick @param {(entry: any, row: any) => Partial<Cell>} [more] @returns {Cell | null} */
function of(at, pick, more) {
  const row = rowAt(at), e = row?.entry;
  if (!e) return settled() ? null : cell('loading', undefined);
  const v = pick(e, row), l = load();
  return v === null ? null : { ...ready(v), load: l === 'loading' ? 'ready' : l, ...more?.(e, row) };
}
const follow = (k) => (C.hasGlobal ? t('跟随全局（{n}）', { n: limitText(C.defaults[k]) }) : t('{n}（默认）', { n: limitText(C.defaults[k]) }));
/** 上限没单独设过时的值。不用 null：正在保存时行上要照选项写出新的一项 */
const FOLLOW = 'global';
/** 和全局一样的那个数不单独列：存的时候它就等于跟随 */
const limits = (k) => [{ value: FOLLOW, label: follow(k) }, ...limitOptions(k, C.defaults, C.range).filter((o) => o.value !== C.defaults[k]).map((o) => ({ value: o.value, label: o.value === UNLIMITED ? t('不限') : String(o.value) }))];
const memory = (e, row) => memoryView(e, memOf(row.path));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'space',
  load: (force) => readSpaces(force),
  open(_cx, at) {
    // 目录越出边界只有记忆接口说得出来。只跟着路径走：登记每次重读都换一份新对象
    const path = $derived(rowAt(at)?.path || '');
    $effect(() => { if (path) untrack(() => loadMemory(path)); });
    return mountCollabSettings(false);
  },
  cell(key, at) {
    if (key === 'exists') { const row = rowAt(at); return row ? ready(row.on) : settled() ? ready(false) : cell('loading', undefined); }
    if (key === 'name') { const row = rowAt(at); return row ? ready(row.name) : cell('loading', undefined); }
    if (key === 'folder') return of(at, (_, r) => r.path, () => ({ text: '' }));
    if (key === 'folderText') return of(at, (_, r) => r.path);
    if (key === 'agents') return of(at, () => collabAgents().length);
    // 最后一家不能关：一家都不参与的协作空间没有意义
    if (key === 'agent') return of(at, (e) => agentOn(e.agents, at?.item), (e) => (lastAgent(e.agents, collabAgents(), at?.item) ? { lock: { by: t('至少保留一个 agent') } } : {}));
    if (key === 'ask') return of(at, (e) => !!e.askFirst);
    if (key === 'debug') return of(at, (e) => !!e.debug);
    if (LIMIT_KEYS.includes(key)) {
      if (C.noApi) return null;
      const row = rowAt(at), e = row?.entry;
      if (!e || e.partial) return row || !settled() ? cell(spacesLoad() === 'ready' ? 'loading' : spacesLoad(), undefined) : null;
      if (!limitKeys(C.defaults, C.range).includes(key)) return null;
      return cell(spacesLoad(), limitChanged(e.limits, key, C.defaults, C.range) ? e.limits[key] : FOLLOW, { options: limits(key) });
    }
    // 旧服务器没有全局上限：没单独设的用的是内置默认，不能写成「跟随全局」
    if (key === 'followed') return ready(C.hasGlobal);
    if (key === 'limitsChanged') { const e = rowAt(at)?.entry; return ready(!!e && !e.partial && anyLimitChanged(e.limits, C.defaults, C.range)); }
    if (key === 'memory') return of(at, (e, r) => memory(e, r).state, (e, r) => ({ ok: { text: '' }, pending: { text: t('待确定') }, conflict: { text: t('无法自动确定'), tone: /** @type {const} */ ('bad') }, boundary: { text: t('无法使用'), tone: /** @type {const} */ ('bad') } })[memory(e, r).state]);
    if (key === 'memoryText') return of(at, (e, r) => { const m = memory(e, r); return [m.dir, m.state === 'ok' ? memorySourceName(m.source) : ''].filter(Boolean).join(' · ') || null; });
    if (key === 'memoryWhy') return of(at, (e, r) => ({ conflict: t('默认位置已被其他文件占用，或项目设置指向协作空间以外的目录。请选择文件夹。'), boundary: t('该目录的实际位置在你的工作空间之外。请选择工作空间内的文件夹。') })[memory(e, r).state] || '');
    if (key === 'pinned') return of(at, (e, r) => memory(e, r).pinned);
    return undefined;
  },
  items(key, at) {
    const e = rowAt(at)?.entry, all = collabAgents();
    return key === 'agents' && e ? all.map((id) => ({ id, title: nameOf(id), mark: markOf(id), toggle: 'space.agent', tags: lastAgent(e.agents, all, id) ? [t('至少保留一个')] : [] })) : [];
  },
  send(key, next, at) {
    const row = rowAt(at);
    if (!row?.entry) return Promise.reject(Object.assign(new Error(t('此文件夹已不再是协作空间')), { rejected: true }));
    return sendSpace(row, key === 'agent' ? { type: 'agent', id: at?.item, on: !!next } : LIMIT_KEYS.includes(key) ? { type: 'limit', k: key, value: next === FOLLOW ? null : next } : { type: key, on: !!next });
  },
  // 回包已经由写队列换进登记里
  apply() {},
  reread: () => readSpaces(true),
  ask(key, _next, at) {
    if (key !== 'off') return null;
    return { title: t('关闭「{name}」的协作？', { name: rowAt(at)?.name || '' }), body: t('参与的 agent、上限与记忆目录的设置将一并清除，记忆文件保留。'), yes: t('关闭协作'), danger: true };
  },
  async act(key, at) {
    const row = rowAt(at);
    if (!row) return;
    if (key === 'resetLimits') await sendSpace(row, { type: 'limits' });
    if (key === 'memoryAuto') await sendSpace(row, { type: 'mem', dir: '' });
    if (key === 'memoryPick') {
      const from = row.entry?.memoryDir || row.path;
      const dir = hasNativePickDirectory() ? await nativePickDirectory(from) : await pickServerFolder({ title: t('选择记忆目录'), from, verb: t('选为记忆目录') });
      if (dir) await sendSpace(row, { type: 'mem', dir });
    }
    if (key === 'off') await sendSpace(row, { type: 'off' });
    // 表单在主页上，设置要先收起
    if (key === 'goal' && await leave('close')) requestGoal(row.key);
  },
  explain: whyOf,
};
