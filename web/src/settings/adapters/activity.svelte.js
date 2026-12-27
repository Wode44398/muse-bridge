// 适配层 · 活动：进行中的对话、会话、定时任务、媒体。后三样按人看，看别人的每读一次都会记进对方的访问记录，所以只在画面用到时才读，不轮询。
import { api } from '../../lib/api.js';
import { errorText } from '../../lib/adminUserChange.js';
import { loadUsers, liveGens, sa, userMediaUrl } from '../../lib/serverAdmin.svelte.js';
import { me, ui } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { active, overview } from '../state/server.svelte.js';
import { clockText, splitKey, uptimeText } from '../state/serverView.js';
import { createSource, poll, readAll } from '../state/source.svelte.js';
import { uid } from '../state/membersView.js';
import { reasonOf } from '../state/reason.js';
import { ready, refused } from './cell.js';

let who = $state('admin'), kind = $state('image'), now = $state(Date.now());
export const person = () => who;
export const mediaKind = () => kind;
export const KINDS = [{ value: 'image', label: t('图片') }, { value: 'video', label: t('视频') }, { value: 'audio', label: t('语音') }, { value: 'music', label: t('音乐') }];
/** 名单里的一个人；管理员自己不在名单里 @param {string} id */
const userOf = (id) => sa.users.find((u) => uid(u) === id);
export const nameOf = (id) => (id === 'admin' ? t('管理员') : userOf(id)?.name || id);
/** 他允许了管理员什么。自己的都行；名单还没到时当作不允许，不先画出来再撤掉 @param {string} id */
export const allowed = (id) => (id === 'admin' ? { view: true, assist: true } : userOf(id)?.adminAccess || {});

/* —— 按人的三样，一人一份 —— */

/** @type {Map<string, ReturnType<typeof createSource>>} */
const store = new Map();
// 多半是画的时候头一次要：Svelte 不把算式里现造的状态当依赖，数据到了那一处不会重算。造好以后动一下这个数，让它再算一遍
let born = $state(0);
const need = (v, k) => { if (!Array.isArray(v?.[k])) throw new Error('invalid'); return v; };   // 代理页、登录页也是 200，不能当成没有
const q = encodeURIComponent;
/** 别人的数据：回 401、403、404 是他收回了允许、或者人已经删了，不能当成「服务器没有这一项」画成空的 */
const theirs = (p) => p.catch((e) => {
  if (e?.body?.code === 'consent') return { sessions: [], routines: [], media: [], denied: tr(e.body.error) };
  throw [401, 403, 404].includes(e?.status) ? new Error(errorText(e)) : e;
});
/** @param {'sessions' | 'routines' | 'media'} what @param {string} id */
export function of(what, id) {
  const k = [what, id, what === 'media' ? kind : ''].join('|'), at = kind;
  let s = store.get(k);
  void born;
  if (!s) {
    const own = id === 'admin';
    store.set(k, (s = createSource(what === 'sessions' ? () => (own ? api.get('/api/sessions') : theirs(api.get('/api/admin/user/sessions?name=' + q(id)))).then((v) => need(v, 'sessions'))
      : what === 'routines' ? () => (own ? api.get('/api/routines') : theirs(api.get('/api/admin/user/routines?name=' + q(id)))).then((v) => need(v, 'routines'))
      : () => (own ? api.get(`/api/vertex/${at}s`) : theirs(api.get(`/api/admin/user/media?name=${q(id)}&kind=${at}`))).then((v) => need(v, 'media')))));
    queueMicrotask(() => { born++; });
  }
  return /** @type {ReturnType<typeof createSource>} */ (s);
}
/** 画着的那几份：刷新、断线恢复时一起重读 @type {Set<{ read: (force?: boolean) => Promise<boolean> }>} */
const shown = new Set();
/** 面板在场时登记并读一次，回收尾函数 @param {{ read: (force?: boolean) => Promise<boolean> }} s */
export function show(s) { shown.add(s); s.read(); return () => shown.delete(s); }
export const mediaUrl = (id, m) => userMediaUrl(id, m);

/** 会话的标题：接口给没标题的填了占位，认出来再按界面语言写 */
export const titleOf = (s) => (!s?.title || ['无标题', '(无标题)'].includes(s.title) ? t('无标题') : s.title);   // i18n-ignore 与服务器的占位比对
/** 某段会话的地址：人和会话编号写在一起 @param {string} id @param {string} [sid] */
export const chatArg = (id, sid = '') => `${id}|${sid}`;
/** @param {string | undefined} arg */
export const readArg = (arg) => { const [id, sid = ''] = String(arg || '').split('|'); return { id, sid }; };

/* —— 进行中 —— */

const src = () => (active.value ? active : overview);
function gens() {
  const at = src().at;
  return liveGens(src().value?.gens).map((g) => {
    const { agent, owner } = splitKey(g.key);
    // 一轮认开始的时刻：确认期间它结束、同一会话又开了下一轮，就不再是同一项；刚起步的这时才拿到会话编号，还是同一项
    return { g, id: `${g.key}|${g.startedAt || g.sessionId || ''}`, agent, owner, since: at - (g.elapsedMs || 0) };
  }).sort((a, b) => b.since - a.since);
}
const agy = () => (active.value?.agy !== undefined ? active.value.agy : overview.value?.agy) || null;
/** 任务名只在各人的名单里：正看着的这一位先查，看过的别人也查；没看过的不为了一个名字去读，那会记进对方的访问记录 */
const routineName = (id) => { void of('routines', who).value; for (const [k, s] of store) if (k.startsWith('routines|')) { const r = (s.value?.routines || []).find((x) => x.id === id); if (r) return { name: r.name || t('未命名'), who: k.split('|')[1] }; } return null; };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'activity', local: (key) => key === 'who' || key === 'kind',
  load: async (force) => (me.kind === 'admin' ? (await Promise.all([Promise.all([active, overview, ...shown].map((s) => s.read(force))).then((r) => r.every(Boolean))])).every(Boolean) : true),
  open() {
    loadUsers().then((ok) => { if (ok && who !== 'admin' && !userOf(who)) who = 'admin'; });   // 上次看的那一位已经删了
    const stops = [poll(() => active.read(true), () => 4000), poll(() => overview.read(true), () => 15_000)];
    const id = setInterval(() => { if (!document.hidden && !ui.offline) now = Date.now(); }, 1000);
    return () => { clearInterval(id); for (const f of stops) f(); };
  },
  cell(key, at) {
    switch (key) {
      case 'who': return !sa.usersAt ? { value: undefined, state: 'ok', load: sa.usersErr ? 'failed' : 'loading' } : ready(who, { text: nameOf(who), options: ['admin', ...sa.users.map(uid)].map((id) => ({ value: id, label: nameOf(id) })) });
      case 'kind': return ready(kind);
      case 'live': return { value: src().value === undefined ? undefined : gens().length, state: 'ok', load: src().load };
      case 'agy': {
        if (src().value === undefined) return { value: undefined, state: 'ok', load: src().load };
        const a = agy();
        if (!a) return null;
        return { value: a.running ? 'on' : a.stoppedAfterCrashes ? 'crashed' : 'idle', state: 'ok', load: src().load, text: a.running ? t('运行中') : a.stoppedAfterCrashes ? t('已停止') : t('空闲'), ...(a.stoppedAfterCrashes && !a.running ? { tone: 'bad' } : {}) };
      }
      case 'agyNote': { const a = agy(); return ready(!a ? '' : a.running ? [a.pid ? `PID ${a.pid}` : '', uptimeText(a.uptimeSec), t('{live} 轮运行中 · {mounted} 个已挂载会话', { live: a.activeTurns || 0, mounted: a.mountedSessions || 0 })].filter(Boolean).join(' · ') : a.stoppedAfterCrashes ? t('连续异常退出后已停止，请在 Antigravity 分页或设置中手动重启。') : !a.installed ? t('此服务器未安装 agy CLI') : ''); }
      case 'running': return overview.cell((v) => (v.routinesRunning || []).length);
      case 'sessions': case 'routines': case 'media': {
        const s = of(key, who);
        if (key === 'media' && !allowed(who).view) return ready(0);   // 没允许看的不去读，由画面说明
        return { value: s.value === undefined ? undefined : (s.value?.[key] || []).length, state: 'ok', load: s.load };
      }
      case 'canChat': return ready(allowed(who).assist === true);
      case 'chatTitle': { const { id, sid } = readArg(at?.arg); return ready(!sid ? t('新会话') : titleOf((of('sessions', id).value?.sessions || []).find((s) => s.id === sid) || { title: t('会话') })); }
      case 'chatExists': { const { id } = readArg(at?.arg); return id === 'admin' ? ready(true) : !sa.usersAt ? { value: undefined, state: 'ok', load: sa.usersErr ? 'failed' : 'loading' } : ready(!!userOf(id)); }
      case 'chatId': return ready(readArg(at?.arg).sid.slice(0, 8));
      case 'chatWho': { const { id } = readArg(at?.arg); return ready(id, { text: id === 'admin' ? t('管理员本人') : nameOf(id) }); }
      default: return undefined;
    }
  },
  items(key) {
    if (key === 'running') return (overview.value?.routinesRunning || []).map((id) => { const r = routineName(id); return { id, title: r?.name || t('其他账号的定时任务'), sub: r ? nameOf(r.who) : id.slice(0, 8) }; });
    if (key !== 'live') return [];
    return gens().map(({ g, id, agent, owner, since }) => ({ id, mark: /** @type {any} */ (agent), title: g.hidden ? t('内容未授权查看') : (g.userText || '').replace(/\s+/g, ' ').trim() || t('未命名的对话'),
      sub: [nameOf(owner), (g.sessionId || '').slice(0, 8)].filter(Boolean).join(' · '), value: clockText(Math.max(0, now - since) / 1000), acts: [{ id: 'stop', label: t('中止'), act: 'activity.stop', busy: t('正在中止…'), confirm: 'ask', danger: true }] }));
  },
  async send(key, next) { if (key === 'who') who = String(next); if (key === 'kind') kind = String(next); return {}; },
  explain: (e) => reasonOf(e),
  ask(key) {
    if (key === 'stop') return { title: t('中止此对话？'), body: t('本轮将立即停止，未完成的内容不会继续生成；已执行的命令与文件改动不会撤销。'), yes: t('中止'), danger: true };
    if (key === 'killAgy') return { title: t('强制终止 Antigravity 常驻进程？'), body: t('所有成员运行中的 Antigravity 对话与子 agent 将立即中断，未完成的内容不会继续生成。下次使用 Antigravity 时进程将自动启动。'), yes: t('强制终止'), danger: true };
    return null;
  },
  async act(key, at) {
    if (key === 'newChat') return { go: { page: 'server/session', arg: chatArg(who) } };
    if (key === 'stop') {
      await active.read(true);
      const cur = gens().find((x) => x.id === at?.item);
      if (!cur) throw refused(t('对话状态已变化，未执行中止'));
      // 新对话刚起步时还没有编号。旧服务器不看 startedAt、只认人：发出去会把他别的对话一起停掉
      if (!cur.g.sessionId && gens().some((x) => x.id !== cur.id && x.g.key === cur.g.key)) throw refused(t('此对话正在启动，请稍后再中止'));
      try { const r = await api.post('/api/admin/stop', { key: cur.g.key, sessionId: cur.g.sessionId || undefined, startedAt: cur.g.startedAt || undefined }); if (r?.ok === false) throw refused(tr(r.error) || t('中止失败')); } finally { setTimeout(() => active.read(true), 350); }
      return { toast: t('已中止') };
    }
    if (key === 'killAgy') {
      try { const r = await api.post('/api/admin/agy/kill', {}); if (r?.ok === false) throw refused(tr(r.error) || t('终止失败')); } finally { setTimeout(() => readAll([active, overview], true), 300); }
      return { toast: t('已强制终止 Antigravity 常驻进程') };
    }
    return undefined;
  },
};
