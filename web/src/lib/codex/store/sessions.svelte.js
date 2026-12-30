// 线程与项目：列表、打开旧线程（还原工作记录）、新线程、项目、线程操作、‹ › 前后翻。

import { tr, t } from '../../i18n.js';
import { codexApi } from '../api.js';
import { joinTurns, mergeHistory, replayed } from '../turns.js';
import { codex, NEW, threadOf, blankThread, sessionMeta } from './state.svelte.js';
import { restoreSelection, loadUsage } from './catalog.svelte.js';
import { prewarm } from './warm.js';
import { codexPresets } from '../promptPresets.svelte.js';
import { attachIfLive } from './run.svelte.js';   // 互相引用：只在调用时取，加载顺序无碍
import { catchUp, requestSync } from './sync.js';
import { noticeSessionSeen } from '../../notices.svelte.js';

export const errText = (e, fallback) => tr(e?.body?.error || e?.body?.message || (typeof e?.body === 'string' ? e.body : '') || e?.message) || fallback || t('操作失败');

export async function refreshSessions() {
  try {
    const [s, p] = await Promise.all([codexApi.sessions(), codexApi.projects()]);
    codex.sessions = (s?.sessions || []).filter((x) => !x.archived);
    codex.projects = p?.projects || [];
    codex.host = p?.host || codex.host;
    codex.listError = '';
    catchUp();
  } catch (e) {
    codex.listError = errText(e, t('无法读取对话列表'));
  }
}

export function selectProject(id) {
  codex.projectId = id || '';
}

export async function createProjectAt(dir) {
  const r = await codexApi.createProject(dir);
  await refreshSessions();
  if (r?.project?.id) selectProject(r.project.id);
  return r?.project || null;
}

/* ---------------- 项目操作（侧栏项目行的菜单、拖放排序） ---------------- */

// 接口回来的项目表直接换上（带着各项目的分支）；当前选中的项目不在了就重新落定
function applyProjects(r) {
  if (Array.isArray(r?.projects)) codex.projects = r.projects;
  if (codex.projectId && !codex.projects.some((p) => p.id === codex.projectId)) {
    codex.projectId = '';
  }
}

/** 改项目的显示名（只改侧栏里的名字，文件夹不动）；留空 = 恢复成文件夹名。先上屏，失败退回并抛出。 */
export async function renameProject(id, name) {
  const next = String(name ?? '').trim().slice(0, 80);
  const prev = codex.projects;
  if (next) codex.projects = prev.map((p) => (p.id === id ? { ...p, name: next } : p));
  try { applyProjects(await codexApi.renameProject(id, next)); }
  catch (e) { codex.projects = prev; throw e; }
}

/** 把项目从侧栏移除（文件夹与线程记录都不动；它名下的线程按原来的项目名归成一组）。 */
export async function removeProject(id) {
  applyProjects(await codexApi.deleteProject(id));
}

/** 拖放排序：ids = 排好的项目 id（全部）。先上屏，失败退回并抛出。 */
export async function reorderProjects(ids) {
  const prev = codex.projects;
  const byId = new Map(prev.map((p) => [p.id, p]));
  const next = ids.map((id) => byId.get(id)).filter(Boolean);
  if (next.length !== prev.length) return;
  codex.projects = next;
  try { applyProjects(await codexApi.orderProjects(ids)); }
  catch (e) { codex.projects = prev; throw e; }
}

/**
 * 归档一批线程（项目菜单的「归档全部线程」）：在跑、在等批准的跳过。回 { done, skipped, failed }（都是条数）。
 * 一条条来（服务端每条都要问 Codex 进程），并发 3。
 */
export async function archiveThreads(ids, isBusy = () => false) {
  const todo = [], out = { done: 0, skipped: 0, failed: 0 };
  for (const id of ids) { if (isBusy(id)) out.skipped++; else todo.push(id); }
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const id = todo[i++];
      try { await codexApi.op('archive', id); out.done++; codex.sessions = codex.sessions.filter((s) => s.id !== id); if (codex.sessionId === id) newThread(); }
      catch { out.failed++; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, worker));
  return out;
}

/* ---------------- 打开 / 新建 ---------------- */

function pushHistory(id) {
  codex.returnView = null; codex.jump = null;
  if (codex.history[codex.histAt] === id) return;
  codex.history = [...codex.history.slice(0, codex.histAt + 1), id].slice(-50);
  codex.histAt = codex.history.length - 1;
}

export function goHistory(step) {
  const at = codex.histAt + step;
  if (at < 0 || at >= codex.history.length) return;
  codex.returnView = null; codex.jump = null;
  codex.histAt = at;
  const id = codex.history[at];
  if (id) openThread(id, { fromHistory: true });
  else newThread({ fromHistory: true });
}

export function newThread({ projectId, fromHistory = false } = {}) {
  codexPresets.resetPresetDraft();
  selectProject(projectId);
  const th = codex.threads[NEW];
  // 新线程那份里如果还挂着一轮没认领到 id 的在跑，别清掉它
  if (!th?.turns?.some((x) => x.live)) codex.threads[NEW] = blankThread('');
  codex.sessionId = '';
  codex.view = 'threads';
  if (!fromHistory) pushHistory('');
  loadUsage();
  prewarm();
}

export async function openThread(id, { fromHistory = false } = {}) {
  if (!id) return newThread();
  const th = threadOf(id);
  const meta = sessionMeta(id);
  if (meta) { th.title = meta.title || th.title; th.projectId = meta.projectId || th.projectId; th.workspacePath = meta.workspacePath || ''; th.accountId = meta.accountId || th.accountId; }
  codex.sessionId = id;
  codex.view = 'threads';
  if (codex.unread[id]) { const u = { ...codex.unread }; delete u[id]; codex.unread = u; }
  noticeSessionSeen(id, 'codex');
  if (!fromHistory) pushHistory(id);
  prewarm();
  // 在跑的轮已经在缓存里一路收着事件：别拿历史盖掉它；但如果这条线程之前是进页 resumeAll 接上的、还没读过历史前几轮，补读并插在当前轮前面
  restoreSelection(th);
  if (th.loaded) { loadUsage(); requestSync(0); return; }
  if (th.turns.some((x) => x.live)) {
    loadUsage();
    loadHistoryBeforeLive(id);
    return;
  }
  await loadThread(id);
}

/** 线程已被 resumeAll 提前接上了在跑的最后一轮、但还没载入前面的历史轮：把历史里已完成的轮补在当前轮之前，不动在跑那一轮。 */
async function loadHistoryBeforeLive(id) {
  const th = threadOf(id);
  if (th.loaded || th.loading) return;
  th.loading = true;
  try {
    const [s, h] = await Promise.all([
      codexApi.session(id),
      codexApi.turns(id).catch(() => null),
    ]);
    if (th.loaded) return;
    landBeforeLive(id, th, s, h);
  } catch {} finally {
    th.loading = false;
  }
}

/** 历史放到在跑的那一轮前面。没有在跑的轮返回 false。 */
function landBeforeLive(id, th, s, h) {
  const liveIdx = th.turns.findIndex((x) => x.live);
  if (liveIdx < 0) return false;
  const liveTurn = th.turns[liveIdx];
  const raw = Array.isArray(h?.turns) ? [...h.turns].reverse() : [];
  th.messages = s?.messages || [];
  const merged = keepRows(h, mergeHistory(raw, th.messages), th.turns);
  const past = merged.filter((entry) => entry.status !== 'exec' && !replayed(liveTurn, entry));
  if (past.length) th.turns = [...withUnsent(past, th.turns.slice(0, liveIdx)), ...th.turns.slice(liveIdx)];
  th.cursor = h?.nextCursor || null;
  th.projectId = s?.projectId || th.projectId;
  th.workspacePath = s?.workspacePath || '';
  th.accountId = s?.accountId || th.accountId;
  // 在跑的轮已经从 session 事件拿到本轮设置，历史只记到上轮结束。
  if (!th.last?.model) th.last = { ...s?.last, ...th.last };
  th.ctx ||= ctxOf(s?.contextUsage);
  th.loaded = true;
  if (codex.sessionId === id) { restoreSelection(th); loadUsage(); }
  return true;
}

// 没发出去的话只在这台设备上有，重读历史不能把它抹掉（输入框那时已经清空了）：按时间插回原来的位置。
// 历史里之后又有同样一句的（重试成功了、其实发到了、侧车里记着）不留。两边时钟可能差几秒；侧车退回来的轮没有时间，同文就算
const SKEW_MS = 10_000;
const sameSaid = (a, b) => a.text === b.text && (!!a.text || a.attachments.length === b.attachments.length);
function withUnsent(history, local) {
  const out = [...history];
  for (const x of local) {
    if (x.id || x.live || !(x.error || x.lost) || !(x.user?.text || x.user?.attachments?.length)) continue;
    if (history.some((y) => sameSaid(y.user, x.user) && (!y.startedAt || y.startedAt >= x.startedAt - SKEW_MS))) continue;
    const i = out.findIndex((y) => y.startedAt > x.startedAt);
    out.splice(i < 0 ? out.length : i, 0, x);
  }
  return out;
}

/** 历史接口没读到时 mergeHistory 退回侧车，只有问答：这台设备上已经有工作记录的那几轮用自己的。 */
const keepRows = (h, turns, local) => (h ? turns : turns.map((x) => (x.id && local.find((y) => y.id === x.id && !y.lost)) || x));

// 快速切回同一个线程时，旧请求即使最后返回，也不能覆盖新快照。
const historyLoads = new WeakMap();

export async function loadThread(id, { follow = true } = {}) {
  const th = threadOf(id);
  const request = {};
  historyLoads.set(th, request);
  const previous = th.last;
  th.loading = true;
  th.error = '';
  try {
    const [s, h] = await Promise.all([
      codexApi.session(id),
      codexApi.turns(id).catch(() => null),
    ]);
    if (historyLoads.get(th) !== request) return;
    // 等的这一会儿里这条线程自己开跑了（别的设备、续跑）：不拿历史盖，只补在它前面
    if (landBeforeLive(id, th, s, h)) return;
    const raw = Array.isArray(h?.turns) ? [...h.turns].reverse() : [];
    th.messages = s?.messages || [];
    th.turns = withUnsent(keepRows(h, mergeHistory(raw, th.messages), th.turns), th.turns);
    th.cursor = h?.nextCursor || null;
    th.projectId = s?.projectId || th.projectId;
    th.workspacePath = s?.workspacePath || '';
    th.accountId = s?.accountId || th.accountId;
    // 读取期间可能收到更新的会话配置。
    if (th.last === previous) th.last = s?.last || th.last;
    else if (!th.last?.model) th.last = { ...s?.last, ...th.last };
    th.ctx = ctxOf(s?.contextUsage);
    th.loaded = true;
    if (codex.sessionId === id) { restoreSelection(th); loadUsage(); }
    if (follow) attachIfLive(id);
  } catch (e) {
    if (historyLoads.get(th) === request) th.error = errText(e, t('无法打开对话'));
  } finally {
    if (historyLoads.get(th) === request) {
      historyLoads.delete(th);
      th.loading = false;
    }
  }
}

/** 往上翻：更早的轮。 */
export async function loadOlder(id) {
  const th = threadOf(id);
  if (!th.cursor || th.loading) return;
  th.loading = true;
  try {
    const h = await codexApi.turns(id, { cursor: th.cursor });
    const older = mergeHistory([...(h?.turns || [])].reverse(), th.messages || []);
    th.turns = joinTurns([...older, ...th.turns]);
    th.cursor = h?.nextCursor || null;
  } catch {} finally { th.loading = false; }
}

export function ctxOf(u) {
  if (!u) return null;
  const used = Number(u.usedTokens) || 0, total = Number(u.windowTokens) || 0;
  return { used, total, pct: total ? Math.min(100, (used / total) * 100) : Number(u.usedPercent) || 0 };
}

/* ---------------- 线程操作 ---------------- */

export async function renameThread(id, name) {
  const title = String(name || '').trim().slice(0, 200);
  if (!title) return;
  await codexApi.op('rename', id, { name: title });
  const th = threadOf(id);
  th.title = title;
  codex.sessions = codex.sessions.map((s) => (s.id === id ? { ...s, title } : s));
}

export async function archiveThread(id) {
  await codexApi.op('archive', id);
  codex.sessions = codex.sessions.filter((s) => s.id !== id);
  if (codex.sessionId === id) newThread();
}

export async function deleteThread(id) {
  const r = await codexApi.deleteSession(id);
  if (r && r.ok === false) throw Object.assign(new Error(r.error || ''), { body: r });
  codex.sessions = codex.sessions.filter((s) => s.id !== id);
  const next = { ...codex.threads };
  delete next[id];
  codex.threads = next;
  if (codex.sessionId === id) newThread();
}

/** 从某一轮分叉（不给 turnId = 整条）。成功后打开新线程。 */
export async function forkThread(id, turnId) {
  const r = await codexApi.op('fork', id, turnId ? { turnId } : {});
  await refreshSessions();
  if (r?.sessionId) await openThread(r.sessionId);
  return r?.sessionId || '';
}

export async function compactThread(id) {
  return codexApi.op('compact', id);
}
