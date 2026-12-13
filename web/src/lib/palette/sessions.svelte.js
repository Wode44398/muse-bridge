// 四家 agent 的会话，并成一张表：{ id, agent, title, project, mtime（毫秒）, archived, st, need, act, snippet? }。
//
// 列表：各家自己的列表接口，面板呼出时拉（半分钟内不重拉）。那一页没进过也拉得到——页面自己的 store 要等页面挂上才有数据。
// 状态：全站常驻的协作总览（lib/collab/hub）——四家所有在跑的会话和半小时内的结局都在里面，不只协作空间里的。
// 正文搜索：Claude 用它的全文索引（/api/claude/search），dimensio 用它自己的搜索接口；Codex、Antigravity 只按标题。
import { api } from '../api.js';
import { screenOn } from '../state.svelte.js';
import { library, titleFor } from '../library.svelte.js';
import { collabView } from '../collab/hub.svelte.js';
import { screenOf, AGENT_ORDER } from '../collab/agents.js';
import { getCachedSessions } from '../cache.js';

const FRESH_MS = 30_000;
const ms = (v) => { if (typeof v === 'string') { const d = Date.parse(v); return Number.isFinite(d) ? d : 0; } const n = Number(v) || 0; return n > 0 && n < 1e11 ? n * 1000 : n; };

export const sess = $state({
  claude: [], codex: [], agy: [], dimensio: [],
  loadedAt: 0, loading: false,
  remote: null,     // 正文搜索的结果：{ q, rows }（rows 同上面的形状，多 snippet）
  searching: false,
});

const on = (agent) => screenOn(screenOf(agent));

async function loadClaude() {
  let rows = null, projects = [];
  try {
    const [s, p] = await Promise.all([api.sessions(), api.claudeProjects().catch(() => null)]);
    rows = Array.isArray(s?.sessions) ? s.sessions : [];
    projects = Array.isArray(p?.projects) ? p.projects : [];
  } catch {
    try { rows = (await getCachedSessions()) || []; } catch { rows = []; }
  }
  const pname = new Map(projects.map((p) => [p.id, p.name || '']));
  return rows.filter((r) => r && r.id).map((r) => ({
    id: r.id, agent: 'claude', rawTitle: r.title || '', project: pname.get(r.projectId) || '', projectId: r.projectId || null,
    mtime: ms(r.mtime), archived: !!r.archived,
  }));
}
async function loadCodex() {
  const r = await api.get('/api/codex/sessions');
  return (r?.sessions || []).filter((x) => x && x.id).map((x) => ({
    id: x.id, agent: 'codex', rawTitle: x.title || '', project: x.projectName || '', mtime: ms(x.mtime), archived: !!x.archived,
  }));
}
async function loadAgy() {
  const r = await api.get('/api/agy/sessions');
  return (r?.sessions || []).filter((x) => x && x.sessionId).map((x) => ({
    id: x.sessionId, agent: 'agy', rawTitle: x.customTitle || x.title || x.familyTitle || '', project: x.projectName || '',
    mtime: ms(x.updatedMs || x.updatedAt), archived: !!x.hidden,
  }));
}
const tail = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
async function loadDimensio() {
  const r = await api.get('/api/harness/api/sessions?offset=0&limit=80');
  return (Array.isArray(r) ? r : r?.items || []).filter((x) => x && x.id).map((x) => ({
    id: x.id, agent: 'dimensio', rawTitle: x.title || '', project: tail(x.workspace), mtime: ms(x.updatedAt), archived: false,
  }));
}
const LOADERS = { claude: loadClaude, codex: loadCodex, agy: loadAgy, dimensio: loadDimensio };

let inflight = null;
/** 拉四家的列表（对这个身份没开的那一家不问）。force = 不管新旧都重拉。 */
export function loadSessions({ force = false } = {}) {
  if (inflight) return inflight;
  if (!force && sess.loadedAt && Date.now() - sess.loadedAt < FRESH_MS) return Promise.resolve();
  sess.loading = true;
  inflight = Promise.all(AGENT_ORDER.map(async (a) => {
    if (!on(a)) { sess[a] = []; return; }
    try { sess[a] = await LOADERS[a](); } catch { /* 这一家此刻问不到：留着上一次的 */ }
  })).finally(() => { sess.loadedAt = Date.now(); sess.loading = false; inflight = null; });
  return inflight;
}

// —— 状态：协作总览里的那一行 → 面板的口径 ——
// st：need 待用户处理 / run 运行中（后台任务仍在跑的也算）/ done 已完成未读 / err 失败未读 / idle 其余
const ST = { need: 'need', run: 'run', bg: 'run', done: 'done', err: 'err' };
function statusOf(row) {
  const st = ST[row.st] || 'idle';
  const k = row.need?.kind;
  const need = st === 'need' ? { kind: k === 'permission' ? 'approve' : k === 'question' ? 'question' : 'other', what: row.need?.text || '', mono: !!row.need?.mono } : null;
  const act = st === 'run' && row.step ? { kind: row.step.k || 'think', obj: row.step.t || '', mono: !!row.step.mono } : null;
  return { st, need, act, t0: row.t0 || 0 };
}

/** 四家合成一张表（响应式：列表、状态、Claude 的自定义标题变了都会重算）。 */
export function allSessions() {
  const view = collabView();
  const live = new Map();
  for (const row of Object.values(view.sess || {})) if (row && row.agent && row.sessionId) live.set(row.agent + ':' + row.sessionId, row);
  const out = [];
  const seen = new Set();
  library.titles;   // 读一下：Claude 的自定义标题变了也要重算
  for (const a of AGENT_ORDER) {
    for (const r of sess[a]) {
      const key = a + ':' + r.id;
      seen.add(key);
      const row = live.get(key);
      const title = (a === 'claude' ? titleFor(r.id, r.rawTitle) : r.rawTitle) || row?.title || '';
      out.push({ ...r, title, ...(row ? statusOf(row) : { st: 'idle', need: null, act: null, t0: 0 }), ...(row ? { mtime: Math.max(r.mtime, row.t0 || 0) } : {}) });
    }
  }
  // 总览里有、列表里还没有的（刚开的新会话）：补进来
  for (const [key, row] of live) {
    if (seen.has(key) || !on(row.agent)) continue;
    out.push({ id: row.sessionId, agent: row.agent, rawTitle: row.title || '', title: row.title || '', project: tail(row.cwd), mtime: row.t0 || Date.now(), archived: false, ...statusOf(row) });
  }
  return out;
}

// —— 正文搜索（停手之后才问）——
let seq = 0, timer = 0;
export function searchBodies(q, { delay = 260 } = {}) {
  clearTimeout(timer);
  const my = ++seq;
  const qq = String(q || '').trim();
  if (Array.from(qq).length < 2) { sess.remote = null; sess.searching = false; return; }
  sess.searching = true;
  timer = setTimeout(async () => {
    const jobs = [];
    if (on('claude')) jobs.push(api.get('/api/claude/search?q=' + encodeURIComponent(qq) + '&limit=20').then((d) => (d?.hits || []).filter((h) => h.match === 'text').map((h) => ({
      id: h.sessionId, agent: 'claude', title: h.title || '', project: h.project || '', mtime: ms(h.mtime), archived: !!h.archived, snippet: String(h.snippet || ''),
    }))).catch(() => []));
    if (on('dimensio')) jobs.push(api.get('/api/harness/api/sessions/search?q=' + encodeURIComponent(qq)).then((d) => (d?.items || []).map((h) => ({
      id: h.id, agent: 'dimensio', title: h.title || '', project: tail(h.workspace), mtime: ms(h.updatedAt), archived: false,
      snippet: h.snippet ? String(h.snippet.before || '') + String(h.snippet.match || '') + String(h.snippet.after || '') : '',
    })).filter((r) => r.snippet)).catch(() => []));
    const rows = (await Promise.all(jobs)).flat();
    if (my !== seq) return;
    sess.remote = { q: qq, rows };
    sess.searching = false;
  }, delay);
}
export function clearBodySearch() { clearTimeout(timer); seq++; sess.remote = null; sess.searching = false; }
