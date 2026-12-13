// 面板的其余几个数据来源：定时任务、文件（按名字找 + 这台设备上最近从面板开过的）、手册、用量、常用度。
import { api } from '../api.js';
import { me, pluginOn, screenOn } from '../state.svelte.js';
import { rt, loadRoutines } from '../routines.svelte.js';
import { runOp } from './api.js';

// —— 定时任务 ——
export const routinesOn = () => me.kind !== 'none' && pluginOn('routines');
export function warmRoutines() { if (routinesOn()) loadRoutines(); }
export const routineList = () => (routinesOn() ? rt.items : []);

// —— 文件：服务端在工作空间里按名字递归找（操作 files.search）；最近的文件只有面板自己记的那几条 ——
export const files = $state({ q: '', rows: [], searching: false, recent: loadRecent() });
function loadRecent() { try { const a = JSON.parse(localStorage.getItem('bridge-palette-files') || '[]'); return Array.isArray(a) ? a.filter((x) => x && typeof x.rel === 'string').slice(0, 8) : []; } catch { return []; } }
/** 从面板里开过的文件记下来（下次没输入时列在「最近」里）。 */
export function noteFile(rel) {
  const now = Date.now();
  files.recent = [{ rel, at: now }, ...files.recent.filter((x) => x.rel !== rel)].slice(0, 8);
  try { localStorage.setItem('bridge-palette-files', JSON.stringify(files.recent)); } catch {}
}
let fseq = 0, ftimer = 0;
export function searchFiles(q, { delay = 220 } = {}) {
  clearTimeout(ftimer);
  const my = ++fseq;
  const qq = String(q || '').trim();
  // 按名字的子串找，所以只拿查询里最长的那一段去问（「设置 md」问「设置」），其余的词交给面板自己的匹配再筛
  const term = qq.split(/\s+/).sort((a, b) => b.length - a.length)[0] || '';
  if (Array.from(term).length < 2 || me.kind === 'none') { files.q = ''; files.rows = []; files.searching = false; return; }
  files.searching = true;
  ftimer = setTimeout(async () => {
    let rows = [];
    try { const d = await runOp('files.search', { q: term, limit: 40 }); rows = (d?.matches || []).filter((x) => x && x.path && x.type !== 'folder' && x.type !== 'dir' && !x.isDir).map((x) => ({ rel: String(x.path).replace(/\\/g, '/') })); } catch { rows = []; }
    if (my !== fseq) return;
    files.q = term; files.rows = rows; files.searching = false;
  }, delay);
}
export function clearFileSearch() { clearTimeout(ftimer); fseq++; files.q = ''; files.rows = []; files.searching = false; }

// —— 手册：项目自带的那一本（/agent/manual，agent 查的同一本）——
export const manual = $state({ chapters: [], q: '', hits: [], loaded: false });
export async function warmManual() {
  if (manual.loaded) return;
  manual.loaded = true;
  try { const d = await api.get('/agent/manual?format=json'); manual.chapters = Array.isArray(d?.chapters) ? d.chapters.map((c) => ({ id: c.id, title: c.title || c.id, summary: c.summary || '' })) : []; }
  catch { manual.loaded = false; }
}
let mseq = 0, mtimer = 0;
export function searchManual(q, { delay = 260 } = {}) {
  clearTimeout(mtimer);
  const my = ++mseq;
  const qq = String(q || '').trim();
  if (Array.from(qq).length < 2) { manual.q = ''; manual.hits = []; return; }
  mtimer = setTimeout(async () => {
    let hits = [];
    try { const d = await api.get('/agent/manual?format=json&limit=6&q=' + encodeURIComponent(qq)); hits = (d?.results || []).map((h, i) => ({ id: h.chapter + '#' + i, chapter: h.chapter, title: h.section || h.chapterTitle || h.chapter, sub: h.chapterTitle || '', markdown: String(h.markdown || '') })); } catch { hits = []; }
    if (my !== mseq) return;
    manual.q = qq; manual.hits = hits;
  }, delay);
}
/** 整章的正文（点开一章时取）。 */
export async function manualChapter(id) {
  try { const d = await api.get('/agent/manual/' + encodeURIComponent(id) + '?format=json'); return String(d?.markdown || ''); } catch { return ''; }
}

// —— 用量：各家的额度窗口，画成环。{ agent, label（窗口的叫法，由界面翻译）, pct, resetAt（毫秒） } ——
export const usage = $state({ rows: [], at: 0, loading: false });
const pct = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
export async function loadUsage() {
  if (usage.loading || (usage.at && Date.now() - usage.at < 30_000)) return;
  usage.loading = true;
  const rows = [];
  await Promise.all([
    screenOn('claude') && api.status().then((d) => {
      const L = d?.limits || {};
      if (L.five_hour && !d.noFiveHour) rows.push({ agent: 'claude', win: '5h', pct: pct(L.five_hour.pct), resetAt: L.five_hour.resetsAt || 0, order: 0 });
      if (L.seven_day) rows.push({ agent: 'claude', win: 'week', pct: pct(L.seven_day.pct), resetAt: L.seven_day.resetsAt || 0, order: 1 });
    }).catch(() => {}),
    screenOn('chatgpt') && api.get('/api/codex/usage').then((d) => {
      const w = d?.available !== false ? d?.buckets?.[0]?.windows || [] : [];
      for (const x of w) rows.push({ agent: 'codex', win: x.id === 'secondary' ? 'week' : '5h', pct: pct(x.usedPercent), resetAt: (Number(x.resetsAt) || 0) * 1000, order: x.id === 'secondary' ? 3 : 2 });
    }).catch(() => {}),
    screenOn('agy') && api.get('/api/agy/quota').then((d) => {
      const b = (d?.buckets || [])[0];
      if (b) rows.push({ agent: 'agy', win: 'quota', pct: pct(b.usedPct), resetAt: Number(b.resetAt) || 0, order: 4 });
    }).catch(() => {}),
  ].filter(Boolean));
  usage.rows = rows.sort((a, b) => a.order - b.order);
  usage.at = Date.now(); usage.loading = false;
}

// —— 常用度：从面板里执行过什么、最近一次是什么时候（只存这台设备）。排序时给常用的、刚用过的加一点分 ——
let uses = null;
function loadUses() { if (uses) return uses; try { uses = JSON.parse(localStorage.getItem('bridge-palette-uses') || '{}') || {}; } catch { uses = {}; } return uses; }
export function noteUse(key) {
  const u = loadUses();
  u[key] = { n: Math.min(99, (u[key]?.n || 0) + 1), at: Date.now() };
  const keys = Object.keys(u);
  if (keys.length > 300) for (const k of keys.sort((a, b) => u[a].at - u[b].at).slice(0, 100)) delete u[k];
  try { localStorage.setItem('bridge-palette-uses', JSON.stringify(u)); } catch {}
}
/** 这一条的常用分（0–40 上下）：用过几次取对数，再按多久没用衰减。 */
export function useScore(key, now = Date.now()) {
  const x = loadUses()[key];
  if (!x) return 0;
  return Math.log2(1 + x.n) * 8 * Math.exp(-(now - x.at) / (14 * 86400_000));
}
