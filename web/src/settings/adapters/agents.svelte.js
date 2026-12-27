// 适配层 · 分页名单：启用、装没装、差什么。五家共用，键的最后一段是哪一家：on.claude、need.codex、words.agy。
// 判断和首页的扇子同一份（state/arches.js 的 idleBay），两处不会各说各的。
import { api } from '../../lib/api.js';
import { me, pluginOn, ui } from '../../lib/state.svelte.js';
import { goto } from '../../lib/pageMorph.js';
import { t, tc, tr } from '../../lib/i18n.js';
import { agentById, ags, keep, loadAgents } from '../../lib/agentSettings.svelte.js';
import { idleBay } from '../state/arches.js';
import { leave } from '../guard.js';
import { loadPending } from '../restart.svelte.js';
import { installModule, loadModules, mods } from '../state/modules.svelte.js';
import { ready } from './cell.js';

const IDS = ['claude', 'codex', 'agy', 'dimensio', 'studio'];
const NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio', studio: 'Media Studio' };
let read = $state(false), lost = $state(false);
const load = () => ({ load: /** @type {const} */ (ags.agents ? (lost ? 'stale' : 'ready') : lost ? 'failed' : read ? 'ready' : 'loading') });

const modOf = (id) => mods.list.find((m) => m.id === id) || null;
/** 差什么才能用：install 没装、restart 装了待重启、login 没登录或没接服务、off 关着、dead 这台服务器上跑不了；没有就是空串 */
function needOf(id) {
  const m = modOf(id), a = agentById(id);
  if (m && !m.installed && !m.builtin) return m.pending ? 'restart' : 'install';
  if (!a) return '';
  return !a.runnable ? 'dead' : !a.switch ? 'off' : !a.authed ? 'login' : '';
}
/** 页名下面那一句 */
function wordsOf(id) {
  if (me.kind === 'none') return t('登录后可用');
  if (needOf(id) === 'dead') return tr(agentById(id)?.note) || t('此服务器上不可用');
  return idleBay(agentById(id), id, modOf(id))?.note || '';
}
/** 开着、装好了，还没登录或没接服务的，和装完待重启的。关掉的、没装的不算：没有人说要用它们 */
const undone = () => (me.kind === 'admin' ? IDS.filter((id) => ['login', 'restart'].includes(needOf(id))) : []);
const size = (id) => { const n = modOf(id)?.remote?.size; return n ? `${(n / 1048576).toFixed(0)} MB` : ''; };

// loadAgents() 自己记快照、分得清 404，但不说成败：有没有换上新的一份就看对象换没换
async function readList(afterWrite = false) {
  const was = ags.agents;
  await loadAgents({ afterWrite });
  read = true; lost = ags.agents === was;
  return !lost;
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'agents',
  async load() {
    if (me.kind !== 'admin') { read = true; return true; }
    loadModules();
    return readList();
  },
  reread: () => readList(true),
  cell(key) {
    if (key === 'setupTodo') return ready(undone().length, { text: '' });   // 个数写在标签里了，行尾不再写一遍
    if (key === 'routines') return ready(pluginOn('routines'));
    const [what, id] = key.split('.');
    if (IDS.includes(what)) return ready(wordsOf(what), load());
    if (!IDS.includes(id)) return undefined;
    // 名单只有管理员读得到。登录失效、换了人以后手上还留着上一份，开关不能跟着留
    if (what === 'on') { const a = me.kind === 'admin' ? agentById(id) : null; return a ? ready(!!(a.switch && a.runnable), load()) : null; }
    if (what === 'able') return ready(!!agentById(id)?.runnable, load());
    if (what === 'need') return ready(needOf(id), load());
    if (what === 'words') return ready(wordsOf(id), load());
    if (what === 'size') return ready(size(id));
    if (what === 'remote') return ready(!!modOf(id)?.remote?.action);
    return undefined;
  },
  send: (key, next) => api.post('/api/agents', { id: key.split('.')[1], enabled: next }),
  apply(_key, _next, r) { ags.agents = { ...ags.agents, agents: /** @type {any} */ (r).agents }; keep(); },
  ask(key, next) {
    const id = key.split('.')[1], a = agentById(id);
    if (!a || next || (ags.agents?.agents || []).filter((x) => x.enabled).length > 1 || !a.enabled) return null;
    return { title: t('停用 {name}？', { name: tr(a.label) || NAMES[id] }), body: t('这是最后一个已启用的 agent。关闭后，所有客户端都将没有可用的分页。'), yes: tc('开关', '关闭') };
  },
  async act(key) {
    if (key === 'nextSetup') { const id = undone()[0]; return id ? { go: { page: `agents/${id}` } } : undefined; }
    if (key === 'openRoutines') { if (!(await leave('close'))) return undefined; ui.settingsOpen = false; goto('claude'); ui.routinesOpen = true; return undefined; }
    const [what, id] = key.split('.');
    if (what === 'install') { await installModule(id); loadPending(); }
    return undefined;
  },
};
