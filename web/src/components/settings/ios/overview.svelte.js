// 设置总览（iOS 外壳）：「分页」卡片网格、刚装好时的待办、成员自己的额度、功能扩展装没装。
// 每个分页只用一句状态（「看」），卡片、宽屏左列、分页头图读的是同一句；能做的事（登录、安装、去接服务）在分页页里的待办卡上。
import { untrack } from 'svelte';
import { me } from '../../../lib/state.svelte.js';
import { api } from '../../../lib/api.js';
import { t, tr } from '../../../lib/i18n.js';
import { ags, agentById, accLabel, smartRouting, poolResetIn, usageTone, visibleClaudeAccounts } from '../../../lib/agentSettings.svelte.js';
import { fetchMyUsage } from '../../../lib/me.js';
import { canOwnAccount, quotaLimit, quotaLimitText, usesOwnAccount, usesOwnKey } from '../../../lib/quotaLimit.js';
import { cp } from '../../../lib/claudeProviders.svelte.js';
import { lastPrefs } from '../../../lib/chatPrefs.js';
import { recall, remember } from '../../../lib/lastKnown.js';

// 分页的页面号：Media Studio 一直是 'studio'，其余 'ag-<id>'
export const pagePid = (id) => (id === 'studio' ? 'studio' : 'ag-' + id);
const NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio', studio: 'Media Studio' };
export const pageName = (id, a) => a?.label || NAMES[id] || id;

export function createOverview(S) {
  // —— 功能扩展（只给管理员）：没装的分页也排进卡片，点进去就地安装；装完要重启服务端才生效 ——
  let mods = $state(recall('settings.modules') || null);
  let modBusy = $state('');
  let modErr = $state('');
  let restartAsk = $state(false);
  let restarting = $state(false);
  function loadModules() {
    if (me.kind !== 'admin') return;
    api.get('/api/modules').then((r) => { mods = r; remember('settings.modules', { modules: (r?.modules || []).map((m) => ({ id: m.id, label: m.label, installed: m.installed, pending: m.pending || null, remote: m.remote ? { action: m.remote.action, size: m.remote.size } : null })) }); })
      .catch(() => {});
  }
  loadModules();
  const modById = (id) => (mods?.modules || []).find((m) => m.id === id) || null;
  async function installModule(id) {
    if (modBusy) return;
    modBusy = id; modErr = '';
    try {
      const r = await api.post('/api/modules/install', { id });
      if (r?.overview) mods = r.overview;
      // 后台下载的：等它排进待生效，每 1.5 秒看一眼（最多两分钟）
      for (let i = 0; i < 80 && !modById(id)?.pending; i++) {
        await new Promise((res) => setTimeout(res, 1500));
        mods = await api.get('/api/modules');
        const j = modById(id)?.job;
        if (j?.phase === 'error') throw new Error(j.error || t('安装失败'));
      }
    } catch (e) { modErr = tr(e?.body?.error || e?.message) || t('安装失败'); }
    finally { modBusy = ''; }
  }
  async function restartServer() {
    restartAsk = false;
    if (restarting) return;
    restarting = true;
    try { await api.post('/api/admin/service/restart', { mode: 'idle' }); }
    catch (e) { modErr = tr(e?.body?.error || e?.message) || t('重启失败，请重试'); restarting = false; }
  }

  // —— 成员自己的额度（账户卡那一句、总览与 Claude 页的用量）——
  let mine = $state(null);
  if (me.kind === 'user') fetchMyUsage().then((r) => { mine = r; }).catch(() => {});
  const lim = $derived(mine?.limits || {});
  const quota = $derived(quotaLimit(mine));
  const quotaText = $derived(quotaLimitText(quota));
  const memberMeters = $derived.by(() => {
    if (!mine || mine.unlimited) return [];
    const row = (l, used, cap, r) => ({ l, v: String(used || 0), u: cap ? t('/ {n} 轮', { n: cap }) : t('轮'), p: cap ? (100 * (used || 0)) / cap : null, r,
      tone: cap && used >= cap ? 'red' : cap && used >= cap * 0.8 ? 'amber' : '' });
    return [row(t('今天'), mine.today?.turns, lim.dayTurns, t('每日 0:00 重置')), row(t('最近 7 天'), mine.week?.turns, lim.weekTurns, t('由管理员设定'))];
  });

  // —— 一个分页的一句状态 ——
  const clAccounts = $derived(visibleClaudeAccounts());
  const activeAcct = $derived(clAccounts.find((x) => x.active) || clAccounts[0] || null);
  function stateOf(id) {
    const m = modById(id);
    if (m && !m.installed && !m.builtin) return m.pending?.action === 'install' ? { t: t('重启后可用'), cls: 'need', why: 'restart' } : { t: t('未安装'), cls: 'off', why: 'install' };
    if (me.kind === 'none') return { t: t('登录后可用'), cls: '' };
    const a = agentById(id);
    if (!a) {
      // 成员：拿不到 /api/agents，只知道自己能用哪几个
      if (id === 'claude' && quota && !usesOwnAccount(mine, id) && !usesOwnKey(lastPrefs()?.model, cp.models)) return { t: quotaText, cls: quota.blocked ? 'need' : '' };
      return { t: t('可用'), cls: '' };
    }
    if (!a.runnable) return { t: t('不可用'), cls: 'off', detail: tr(a.note) || t('此服务器上不可用') };
    if (!a.switch) return { t: t('已关闭'), cls: 'off' };
    if (!a.authed) {
      if (id === 'dimensio') return { t: t('未配置模型服务'), cls: 'need', why: 'service' };
      if (id === 'studio') return { t: t('未配置媒体服务'), cls: 'need', why: 'service' };
      return { t: t('未登录'), cls: 'need', why: 'login' };
    }
    if (id === 'claude' && ags.poolOk && clAccounts.length) {
      if (clAccounts.length > 1 && smartRouting()) return { t: t('{n} 个账号 · 智能分派', { n: clAccounts.length }), cls: '' };
      const u = activeAcct ? ags.usage[activeAcct.id] : null;
      if (u?.seven_day) return { t: t('已登录 · 本周 {p}%', { p: Math.round(u.seven_day.pct) }), cls: '', ring: u.five_hour ? u.five_hour.pct : null };
      return { t: activeAcct ? accLabel(activeAcct.label) : t('已登录'), cls: '' };
    }
    return { t: id === 'dimensio' || id === 'studio' ? t('可用') : t('已登录'), cls: '' };
  }
  // 头图下面那一句：正常时同卡片；不可用时说原因
  const heroLine = (id) => { const s = stateOf(id); return s.detail || s.t; };

  // 卡片：服务器上的分页按主页顺序，没装的功能扩展排在后面
  const tiles = $derived.by(() => {
    const rows = S.ag.agentRows.map((a) => ({ id: a.id, name: pageName(a.id, a) }));
    if (me.kind === 'admin') {
      for (const m of mods?.modules || []) {
        if (m.installed || m.builtin || rows.some((r) => r.id === m.id)) continue;
        rows.push({ id: m.id, name: pageName(m.id, { label: m.label }) });
      }
    }
    return rows.map((r) => ({ ...r, pid: pagePid(r.id), st: stateOf(r.id) }));
  });
  // 待办：开着、装好了、还没登录 / 没接服务的分页（关掉的、没装的不算——没人说要用它们）
  const todo = $derived(me.kind === 'admin' ? tiles.filter((x) => x.st.cls === 'need') : []);

  // Claude 页的用量：管理员看在用的那个号，成员看自己的额度
  const claudeMeters = $derived.by(() => {
    if (me.kind === 'user') return memberMeters;
    if (!ags.poolOk || !activeAcct || (clAccounts.length > 1 && smartRouting())) return [];
    const u = ags.usage[activeAcct.id];
    if (!u || (u.error && !u.five_hour && !u.seven_day)) return [];
    const m = (l, b) => (b ? { l, v: String(Math.round(b.pct)), u: '%', p: b.pct, r: poolResetIn(b.resetsAt), tone: usageTone(b) === 'ok' ? '' : usageTone(b) } : null);
    return [u.no_five_hour ? null : m(t('5 小时'), u.five_hour), m(t('本周'), u.seven_day), m('Fable', u.fable)].filter(Boolean);
  });

  // 设置开着时扩展装好了 / 拨了开关：重拉一次
  let seen = JSON.stringify(me.agents);
  $effect(() => { const k = JSON.stringify(me.agents); if (k !== seen) { seen = k; untrack(loadModules); } });

  return {
    get tiles() { return tiles; }, get todo() { return todo; }, stateOf, heroLine,
    get mine() { return mine; }, canOwn: (id) => canOwnAccount(mine, id), get quotaText() { return quotaText; }, get memberMeters() { return memberMeters; }, get claudeMeters() { return claudeMeters; },
    modById, installModule, get modBusy() { return modBusy; }, get modErr() { return modErr; }, set modErr(v) { modErr = v; },
    get restartAsk() { return restartAsk; }, set restartAsk(v) { restartAsk = v; }, get restarting() { return restarting; }, restartServer,
  };
}
