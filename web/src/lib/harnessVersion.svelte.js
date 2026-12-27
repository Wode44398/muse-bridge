// 设置 › 各分页 › 运行组件：这个 agent 在用哪个版本、官方最新是哪版、在这里更新（服务端 /api/harness/<agent>，
// 见 src/runtime/harness-version/）。手机 / 网页那套（components/settings/ios/HarnessVersion.svelte）与桌面那套
//（desktop/settings/HarnessVersion.svelte）共用这一份：状态、查新版、更新、撤回、文案都在这里，两边组件只管画。
// 只给主机管理员（接口 403 / 404 → 整块不出现）。
import { api } from './api.js';
import { uiConfirm } from './dialogs.js';
import { t, tr } from './i18n.js';

const STALE_MS = 6 * 3600_000;     // 上次查新版超过这么久，打开设置时顺手再查一次
const stores = {};

/** 某个 agent 的运行组件状态（同一 agent 全页共用一份）。挂载时 watch()，卸载时调它返回的函数。 */
export function harnessOf(agent) {
  if (stores[agent]) return stores[agent];
  const s = $state({ st: null, gone: false, lost: false, busy: '', err: '' });
  let timer = null;
  let watchers = 0;
  let autoChecked = false;

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!watchers || !s.st) return;
    const ph = s.st.job?.phase;
    if (ph === 'installing') timer = setTimeout(load, 2500);
    else if (ph === 'waiting') timer = setTimeout(load, 8000);
  }

  async function load() {
    try {
      s.st = await api.get(`/api/harness/${agent}`);
      s.gone = false; s.lost = false;
    } catch (e) {
      // 不是管理员 / 老服务端没有这个接口 / 扩展没装：整块不出现
      if (e?.status === 401 || e?.status === 403 || e?.status === 404) { s.gone = true; s.st = null; } else s.lost = true;
    }
    schedule();
    if (!autoChecked && s.st && !s.busy && (!s.st.checkedAt || Date.now() - s.st.checkedAt > STALE_MS)) {
      autoChecked = true;
      check({ quiet: true });
    }
  }

  async function check({ quiet = false } = {}) {
    if (s.busy) return;
    s.busy = 'check';
    if (!quiet) s.err = '';
    try { s.st = await api.post(`/api/harness/${agent}/check`, {}); }
    catch (e) { if (!quiet) s.err = errText(e, t('检查更新失败')); }
    finally { s.busy = ''; schedule(); }
  }

  /** sure：已经在别处问过了（新设置外壳就地问） */
  async function update({ sure = false } = {}) {
    const st = s.st;
    if (s.busy || !st?.latest) return;
    const ok = sure || await uiConfirm(t('更新 {name} 到 {v}？', { name: st.name, v: st.latest }), {
      detail: confirmDetail(st),
      okLabel: t('更新'),
    });
    if (!ok) return;
    s.busy = 'update';
    s.err = '';
    try {
      const r = await api.post(`/api/harness/${agent}/update`, {});
      if (r?.status) s.st = r.status;
    } catch (e) { s.err = errText(e, t('更新失败')); }
    finally { s.busy = ''; schedule(); }
  }

  async function cancel() {
    if (s.busy) return;
    s.busy = 'cancel';
    s.err = '';
    try {
      const r = await api.post(`/api/harness/${agent}/cancel`, {});
      if (r?.status) s.st = r.status;
    } catch (e) { s.err = errText(e, t('撤回更新失败')); }
    finally { s.busy = ''; schedule(); }
  }

  function watch() {
    watchers++;
    load();
    return () => {
      watchers = Math.max(0, watchers - 1);
      if (!watchers) { clearTimeout(timer); timer = null; }
    };
  }

  stores[agent] = {
    get st() { return s.st; },
    get gone() { return s.gone; },
    get lost() { return s.lost; },
    get busy() { return s.busy; },
    get err() { return s.err; },
    watch, load, check, update, cancel,
  };
  return stores[agent];
}

function errText(e, fallback) {
  const b = e?.body;
  const m = (b && typeof b === 'object' ? b.error : typeof b === 'string' ? b : '') || '';
  return m ? tr(m) : fallback;
}

export function confirmDetail(st) {
  if (st.agent === 'claude') return t('下载新版并校验兼容性；通过后，在所有对话结束时停止服务并安装（约 30 秒），安装后再次校验，未通过时自动回退到 {v}。', { v: st.parts?.[0]?.version || st.current || '' });
  if (st.agent === 'codex') return t('下载并校验官方发行包；空闲的 Codex 进程立即切换到新版，进行中的对话在本轮结束后切换。');
  if (st.agent === 'agy') return t('运行 agy update 安装新版；各 Antigravity 进程空闲时重启到新版，已打开的会话自动重新挂载。');
  if (st.agent === 'dimensio') return t('dimensio 随 Bridge 服务器更新，服务器将在所有对话结束后重启。');
  return '';
}

// ——— 显示用的文案与状态（两套外壳共用）———

const fmtAgo = (at) => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return t('刚刚');
  if (s < 3600) return t('{n} 分钟前', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} 小时前', { n: Math.floor(s / 3600) });
  return t('{n} 天前', { n: Math.floor(s / 86400) });
};

/** 程序从哪来（第一行的副标题）。 */
export function sourceText(st) {
  switch (st?.source) {
    case 'bridge': return t('由 Bridge 安装');
    case 'desktop': return t('随 Codex 桌面版');
    case 'custom': return t('自定义路径');
    case 'system': return t('本机安装');
    case 'server': return t('随 Bridge 服务器');
    default: return '';
  }
}

/** 第一行副标题：附带组件版本 + 来源。 */
export function currentSub(st) {
  const parts = (st?.parts || []).map((p) => `${p.label} ${p.version}`);
  const src = sourceText(st);
  return [...parts, src].filter(Boolean).join(' · ');
}

/** 「最新版本」那一行的状态图形：latest（已是最新）| newer（有新版）| busy（检查中）| bad（查不到）| none（没查过）。
 *  安装进度不在这里画，由下面的任务那一行（jobLine 的 kind）画，免得两行一起转。 */
export function statusKind(st, busy = '') {
  if (busy === 'check' || busy === 'update') return 'busy';
  if (st?.newer) return 'newer';
  if (st?.latest) return 'latest';
  if (st?.checkError) return 'bad';
  return 'none';
}

/** 「最新版本」那一行右侧的字：版本号；没查过 / 查不到为 —。 */
export function latestValue(st) { return st?.latest || '—'; }

/** 「最新版本」那一行的副标题：上次检查的时间，或查不到的原因。 */
export function latestSub(st, busy = '') {
  if (busy === 'check') return t('正在检查…');
  if (st?.checkError) return tr(st.checkError);
  const bits = [];
  if (st?.newer && st?.behind > 0) bits.push(t('落后 {n} 个版本', { n: st.behind }));
  else if (st?.latest && !st?.newer) bits.push(t('已是最新'));
  if (st?.latestParts?.length) bits.push(st.latestParts.map((p) => `${p.label} ${p.version}`).join(' · '));
  if (st?.checkedAt) bits.push(Date.now() - st.checkedAt < 60_000 ? t('刚刚检查过') : t('上次检查 {ago}', { ago: fmtAgo(st.checkedAt) }));
  return bits.join(' · ');
}

const STEP = () => ({ download: t('下载新版'), contract: t('校验兼容性'), schedule: t('安排安装'), npm: t('安装'), idle: t('等待空闲') });

/** 进行中或刚结束的更新：{ title, sub, kind } 或 null。 */
export function jobLine(st) {
  const j = st?.job;
  if (!j) return null;
  const v = j.version || '';
  switch (j.phase) {
    case 'installing': {
      const pct = j.progress?.total ? Math.min(100, Math.floor((j.progress.done / j.progress.total) * 100)) : null;
      const step = j.step ? STEP()[j.step] : '';
      return { kind: 'busy', title: v ? t('安装 {v}', { v }) : t('安装新版'), sub: [step, pct != null ? `${pct}%` : ''].filter(Boolean).join(' · ') };
    }
    case 'waiting':
      return { kind: 'wait', title: v ? t('{v} · 待空闲后生效', { v }) : t('待空闲后生效'), sub: j.live > 0 ? t('{n} 个对话进行中', { n: j.live }) : '' };
    case 'done':
      return j.message === 'latest'
        ? { kind: 'latest', title: t('已是最新'), sub: '' }
        : { kind: 'latest', title: t('已更新到 {v}', { v: v || st.current || '' }), sub: j.at ? fmtAgo(j.at) : '' };
    case 'failed': {
      const step = j.step ? STEP()[j.step] : '';
      const missing = Array.isArray(j.missing) && j.missing.length ? j.missing.slice(0, 3).join('；') : '';
      return { kind: 'bad', title: v ? t('{v} 安装失败', { v }) : t('更新失败'), sub: [step, missing || (j.message ? tr(j.message) : '')].filter(Boolean).join(' · ') };
    }
    case 'cancelled':
      return { kind: 'none', title: t('{v} 更新已撤回', { v }), sub: '' };
    default:
      return null;
  }
}

/** 能不能点「更新到 x」。 */
export function canUpdate(st, busy = '') {
  const ph = st?.job?.phase;
  return !!(st?.update?.can && st?.newer && st?.latest && !busy && ph !== 'installing' && ph !== 'waiting');
}

/** 能不能撤回（还在等空闲）。 */
export function canCancel(st, busy = '') {
  return !!(st?.update?.cancel && st?.job?.phase === 'waiting' && !busy);
}

/** 脚注：为什么不能在这里更新。 */
export function footText(st) {
  if (!st) return '';
  if (!st.update?.can && st.update?.how) return tr(st.update.how);
  return '';
}
