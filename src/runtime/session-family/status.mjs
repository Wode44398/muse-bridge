// 会话协作内核·状态、标题与汇报（从 runtime/session-family.mjs 拆出，纯搬动）：
// stateOf / titleOf / lastReport / reportOf / linkedSessions（list_sessions 的数据）与几个会话文件的小查询。
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { findGenBySession } from '../gen.mjs';
import { getLibrary } from '../session-library.mjs';
import * as claudeProjects from '../../claude-projects.mjs';
import { transcriptTitles } from '../session-titles.mjs';
import { lineageFor } from '../desktop-lineage.mjs';
import { driverAvailable } from '../../collab/drivers.mjs';
import { callsOf, peersOf } from '../../collab/calls.mjs';
import { needsOf } from '../../collab/need.mjs';
import { idc, NOTE_CHARS, load, enabled } from './state.mjs';
import { familyLink, childrenOf, agentOf, driverFor, isThenable, inSpace, cwdOf } from './links.mjs';

// —— 状态与标题 ——
// 不导出（Claude 驱动按 gen 表自己判，见 collab/claude-driver.mjs）。
// 回 'working' | 'idle' | 'background'。'background'（集成修补 E1，只有别家的驱动会给）= 本体这一轮已经说完、后台（子代理 / 后台任务）
// 还在跑：数「子会话还在干活」时算进去（父会话等它真停下再被唤醒），但它不是能插话的在跑轮（投递按空闲处理）、也不占「同时在跑」的名额。
// hint = 调用方已经知道的那一家（<agent>:<id> 解析出来的、发起方自己报的）：从没往来过的会话 agentOf 会当成 Claude（集成修补 E2）
export function stateOf(ctx, sid, hint = '') {
  const a = hint || agentOf(ctx, sid);
  if (a !== 'claude') {
    const d = driverFor(a);
    if (!d || typeof d.state !== 'function') return 'idle';
    try { const v = d.state(ctx, sid); return v === 'working' ? 'working' : v === 'background' ? 'background' : 'idle'; } catch { return 'idle'; }
  }
  const g = findGenBySession(ctx.key, sid);
  if (g && !g.done) return 'working';
  return 'idle';
}

// 会话的名称（只作识别：进 <session-message title=…>、子会话提示「你是由会话「…」派生出来」、list_sessions）。
// 与侧栏同一条标题链（bridge 改名 → 派生名 → custom-title → Desktop 标题 → ai-title），但不落到「首条用户消息」：
// 那是用户的原话（可能带「这一轮别改任何文件」之类的指令），被当标题塞给另一个会话，对方会把它当约束。
// 拿不到就回空串，调用方用中性写法（会话 id 前 8 位）。
export async function titleOf(ctx, sid, hint = '') {
  const a = hint || agentOf(ctx, sid);
  if (a !== 'claude') {
    let t = '';
    try { const v = driverFor(a)?.title?.(ctx, sid); t = isThenable(v) ? '' : String(v || ''); } catch {}
    if (t) return t;
    const l = familyLink(ctx, sid);
    if (l && l.title) return l.title;
    const ref = Object.values(load(ctx).links).find((x) => x.parent === sid && x.parentTitle);
    if (ref) return ref.parentTitle;
    // 只在调用台账里出现过的（跨 agent 发过消息、没有父子关系）：用台账里记的名字
    try { const p = ledgerTitle(ctx, sid); if (p) return p; } catch {}
    return '';
  }
  const lib = getLibrary(ctx).titles || {};
  if (lib[sid]) return lib[sid];
  const l = familyLink(ctx, sid);
  if (l && l.title) return l.title;
  const p = claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid);
  if (!p) return '';
  try {
    const { trimTitle } = await import('../../routes/sessions.mjs');
    let st = { size: 0, mtime: 0 };
    try { const s = statSync(p.file); st = { size: s.size, mtime: s.mtimeMs }; } catch {}
    const tt = await transcriptTitles(p.file, st);
    let desk = '';
    try { desk = lineageFor(idc(ctx)).titles.get(sid) || ''; } catch {}
    for (const c of [tt.custom, desk, tt.ai]) { const v = c ? trimTitle(c) : ''; if (v) return v; }
  } catch {}
  return '';
}

// transcript 末尾最后一条带正文的 assistant 记录（= 它最近一轮的汇报）
export function lastReport(ctx, sid, max = 6000, hint = '') {
  const a = hint || agentOf(ctx, sid);
  if (a !== 'claude') {
    // 别家的：问驱动（同步拿得到才算；驱动的 report 是异步的回 ''，要等它的用 reportOf）
    try { const v = driverFor(a)?.report?.(ctx, sid, max); return isThenable(v) ? '' : String(v || '').slice(0, max); } catch { return ''; }
  }
  const p =claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid);
  if (!p) return '';
  try {
    const size = statSync(p.file).size;
    const len = Math.min(size, 1024 * 1024);
    const fd = openSync(p.file, 'r');
    const buf = Buffer.alloc(len);
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const s = lines[i];
      if (!s.includes('"assistant"')) continue;
      let o; try { o = JSON.parse(s); } catch { continue; }
      if (o.type !== 'assistant' || o.isSidechain) continue;
      const c = o.message && Array.isArray(o.message.content) ? o.message.content : [];
      const text = c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
      if (text) return text.slice(0, max);
    }
  } catch {}
  return '';
}

/** 一个相关会话最近一条回复：别家的会话问它的驱动（可以是异步的），Claude 会话读 transcript（read_session 用）。 */
export async function reportOf(ctx, sid, max = 6000, hint = '') {
  const a = hint || agentOf(ctx, sid);
  if (a === 'claude') return lastReport(ctx, sid, max, 'claude');
  const d = driverFor(a);
  if (!d || typeof d.report !== 'function') return '';
  try { return String((await d.report(ctx, sid, max)) || '').slice(0, max); } catch { return ''; }
}
// 台账里记的这个会话的名字（只在调用往来里出现过的别家会话用）
function ledgerTitle(ctx, sid) {
  for (const c of callsOf(ctx, { sid })) {
    const e = c.to.sid === sid ? c.to : c.from;
    if (e.title) return e.title;
  }
  return '';
}

// 给外面看的状态只有 working / idle 两种（工具文案、前端都按这两种认）：后台还在跑的算 working，另带 background:true
export const rowState = (st) => (st === 'background' ? { state: 'working', background: true } : { state: st });

// 「相关会话」：给 list_sessions 工具与会话信息面板。
// 每一行都带 agent（12-05）；caps.ownInbox 的那家（dimensio）的标题 / 状态 / 最新回答批量问一次驱动的 info；
// linked = 和它有过调用往来、又不在父子兄弟里的会话（往来跨了 agent 或它在协作空间里才列）。
export async function linkedSessions(ctx, sid, { reports = false } = {}) {
  if (!enabled(ctx) || !sid) return { self: null, parent: null, children: [], siblings: [], linked: [] };
  const link = familyLink(ctx, sid);
  const row = async (id, relation) => {
    const l = familyLink(ctx, id);
    return {
      id, relation,
      name: l?.name || '',
      title: await titleOf(ctx, id),
      ...rowState(stateOf(ctx, id)),
      ...(relation === 'child' && l?.report === 'each' ? { each: true } : {}),   // 12-13：按「分开汇报」开的子会话
      ...(reports ? { report: lastReport(ctx, id, NOTE_CHARS) } : {}),
    };
  };
  const parent = link ? await row(link.parent, 'parent') : null;
  const children = await Promise.all(childrenOf(ctx, sid).map((c) => row(c.id, 'child')));
  const siblings = link ? await Promise.all(childrenOf(ctx, link.parent).filter((c) => c.id !== sid).map((c) => row(c.id, 'sibling'))) : [];
  // 有调用往来、又不在父子兄弟里的会话（跨 agent 发过消息的、协作空间里按 <agent>:<id> 找过的）
  const known = new Set([sid, ...(parent ? [parent.id] : []), ...children.map((r) => r.id), ...siblings.map((r) => r.id)]);
  const meAgent = agentOf(ctx, sid);
  let spaceOn = null;
  const extraWith = (a) => meAgent !== 'claude' || (a || 'claude') !== 'claude' || (spaceOn === null ? (spaceOn = inSpace(ctx, meAgent, cwdOf(ctx, meAgent, sid) || ctx.cwd || '')) : spaceOn);
  const linked = [];
  for (const p of peersOf(ctx, sid)) {
    if (known.has(p.sid) || !extraWith(p.agent) || linked.length >= 20) continue;
    known.add(p.sid);
    const r = await row(p.sid, 'linked');
    if (!r.title && p.title) r.title = p.title;
    if (!r.name && p.name) r.name = p.name;
    r.callId = p.callId;
    linked.push(r);
  }
  // 跨 agent：每一行标上是哪家的；别家的汇报是异步拿的补上；ownInbox 的那家批量问一次驱动的 info（问不到就用台账里记的）
  const all = [...(parent ? [parent] : []), ...children, ...siblings, ...linked];
  for (const r of all) r.agent = agentOf(ctx, r.id);
  const byAgent = new Map();
  for (const r of all) if (r.agent !== 'claude') { if (!byAgent.has(r.agent)) byAgent.set(r.agent, []); byAgent.get(r.agent).push(r); }
  for (const [a, rows] of byAgent) {
    const d = driverFor(a);
    if (!d) continue;
    if (typeof d.info === 'function') {
      if (!driverAvailable(ctx, d)) continue;
      let info = {};
      try { info = (await d.info(ctx, rows.map((x) => x.id))) || {}; } catch {}
      for (const r of rows) {
        const f = info[r.id];
        if (!f) continue;
        if (f.title) r.title = f.title;
        if (f.state === 'working' || f.state === 'idle') r.state = f.state;
        if (reports) r.report = String(f.report || '').slice(0, NOTE_CHARS);
      }
    } else if (reports) {
      for (const r of rows) if (!r.report) r.report = await reportOf(ctx, r.id, NOTE_CHARS);
    }
  }
  // 停在卡片上的那几行带上在等什么：它不会收尾，光写「正在干活」会让人一直等下去
  const cards = new Map();
  for (const r of all) {
    if (r.state !== 'working') continue;
    if (!cards.has(r.agent)) cards.set(r.agent, needsOf(ctx, r.agent));
    const need = cards.get(r.agent).get(r.id);
    if (need) r.need = need;
  }
  return { self: link ? { id: sid, name: link.name, title: link.title, ...(link.parentAgent ? { parentAgent: link.parentAgent } : {}) } : null, parent, children, siblings, linked };
}
/** 会话 transcript 的路径（项目概览读它最后一条 cost-state 算花费）；找不到返回 ''。 */
export function sessionFileOf(ctx, sid) { return claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid)?.file || ''; }
/** 会话最后一次改动的时间（transcript 的 mtime，项目概览算「空闲多久」）。 */
export function lastActiveOf(ctx, sid) {
  const p = claudeProjects.locateSessionPaths(ctx.claudeProjects, idc(ctx), sid);
  try { return p ? statSync(p.file).mtimeMs : 0; } catch { return 0; }
}
/** 会话标题（与 list_sessions / 信封同一条链；转成项目时用）。 */
export const sessionTitleOf = (ctx, sid, agent = '') => titleOf(ctx, sid, agent);
