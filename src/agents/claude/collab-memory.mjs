// Claude 接上协作空间的共用记忆（协作第 5 期 M2，设计第 2.1 节；第 15 节为准）。
//
// 前提同记忆内核：这个会话的工作目录在某个协作空间里、Claude 参与这个空间、空间的记忆目录已经钉住（memoryForSync 有值），
// 并且不是净室轮、不是快照访客。不满足时 claudeMemoryPlan 回 OFF：没有 settings、没有规矩段、不挂钩子、不加目录——
// 协作空间外的 sdkSettings / appendText / 钩子表 / 预热签名与改动前逐字相同。
//
//   claudeMemoryPlan(ctx, { cwd, snap, clean, member })   一次算好：{ on, info, settings, brief, addDirs, fenceRoots, autoOff }
//       member    这个会话是别的会话派出来的子会话（组员）：brief 换成组员版指针（memoryRules 的 member:true）
//       settings  { autoMemoryDirectory: info.dir }：并进 sdkSettings（flag 层，压过用户的 local / project / user 设置，又不写任何用户文件）
//       brief     记忆规矩段（collab/memory 的 memoryBrief，只随记忆目录变）；用户关了自动记忆时传 autoLoaded:false，
//                 第一条规矩换成「开工先读 MEMORY.md」（D4：不强开）
//       addDirs   记忆目录在工作目录之外、而且不是沙箱身份：交给 additionalDirectories
//       fenceRoots 沙箱身份（成员）的记忆目录在工作目录之外、又在他自己的边界（homeRoot）里：交给 Claude 的工具围栏当这一轮的额外根，
//                 并补进成员那一支的 additionalDirectories（让 CLI 自己也认）。边界外的一律不给（不扩大权限）
//   startClaudeMemory(ctx, info)                  开工时建目录与骨架 MEMORY.md、开监听（旁路做，不拖慢开轮；出错不影响这一轮）
//   memoryReceiptHooks({ ctx, sessionId, origin }) PostToolUse 的写入回执：Write / Edit / MultiEdit / NotebookEdit 没报错时把路径交给 noteWrites
//       （noteWrites 自己只收落在记忆目录里的 .md）。同步做完、绝不抛、不改工具结果。
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { memoryForSync, ensureMemoryDir, dirOutside, memoryBrief, noteWrites } from '../../collab/memory/index.mjs';
import { gitInfo, within } from '../../collab/paths.mjs';
import { claudeConfigDir } from '../../runtime/memory-graph.mjs';

export const OFF = Object.freeze({ on: false, info: null, settings: Object.freeze({}), brief: '', addDirs: Object.freeze([]), fenceRoots: Object.freeze([]), autoOff: false });
export const RECEIPT_MATCHER = 'Write|Edit|MultiEdit|NotebookEdit';

// —— 用户关了 Claude 的自动记忆（D4）——
// CLI 的判法（api-config-stubs：autoMemoryEnabled 与 CLAUDE_CODE_DISABLE_AUTO_MEMORY）：环境变量为真 → 关；
// 否则合并后的 settings 里 autoMemoryEnabled === false → 关。设置按 local → project（工作目录与 git 主仓库根各看一遍）→ user 取第一个写了的；
// 沙箱身份的 settingSources 是 []（CLI 不读这些文件），只看环境变量。按目录缓存 10 秒（开轮的热路径上，只在协作空间里才走到）。
const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const offCache = new Map();   // key|cwd → { at, off }
const OFF_TTL_MS = 10_000;
export function autoMemoryOff(ctx, cwd, env = process.env) {
  if (env && truthy(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY)) return true;
  if (!ctx || ctx.sandbox) return false;
  const k = `${ctx.key || ''}|${cwd || ''}`;
  const hit = offCache.get(k);
  if (hit && Date.now() - hit.at < OFF_TTL_MS) return hit.off;
  let off = false;
  try {
    const abs = path.resolve(String(cwd || ctx.cwd || '.'));
    let root = '';
    try { const g = gitInfo(abs); root = g ? g.main : ''; } catch { root = ''; }
    const roots = root && path.resolve(root) !== abs ? [abs, root] : [abs];
    const files = [
      ...roots.map((r) => path.join(r, '.claude', 'settings.local.json')),
      ...roots.map((r) => path.join(r, '.claude', 'settings.json')),
      path.join(claudeConfigDir(ctx), 'settings.json'),
    ];
    for (const f of files) {
      const j = readJson(f);
      if (j && typeof j.autoMemoryEnabled === 'boolean') { off = j.autoMemoryEnabled === false; break; }
    }
  } catch { off = false; }
  offCache.delete(k);
  offCache.set(k, { at: Date.now(), off });
  while (offCache.size > 500) offCache.delete(offCache.keys().next().value);
  return off;
}

/** 这一轮的记忆安排（见文件头）。绝不抛：出错按 OFF。 */
export function claudeMemoryPlan(ctx, { cwd, snap = null, clean = null, env = process.env, member = false } = {}) {
  try {
    if (!ctx || snap || ctx.snap || clean) return OFF;
    const dir = cwd !== undefined ? cwd : ctx.cwd;
    const info = memoryForSync(ctx, dir || '', 'claude');
    if (!info || !info.dir) return OFF;
    const outside = dirOutside(info, dir || '');
    const addDirs = !ctx.sandbox && outside ? [info.dir] : [];
    // 成员：只认落在他身份根（这一轮工作目录覆写前的 cwd = homeRoot）里的；记忆目录钉住时已按这道边界校验过，这里再核一次兜底
    const home = ctx.homeRoot || '';
    const fenceRoots = ctx.sandbox && outside && home && within(info.dir, home) ? [info.dir] : [];
    // 沙箱身份、记忆目录在这一轮工作目录之外、又拿不到额外根（典型：成员的无头轮开在协作空间的子目录里，没有 homeRoot）：
    // 围栏不让它读写记忆目录，给了 autoMemoryDirectory 与规矩段也只会撞墙——这一轮按没有共用记忆（不加 flag 键、不出规矩段、不挂回执钩子）
    if (ctx.sandbox && outside && !fenceRoots.length) return OFF;
    const autoOff = autoMemoryOff(ctx, dir, env);
    let brief = '';
    try { brief = memoryBrief(ctx, { agent: 'claude', cwd: dir || '', ...(autoOff ? { autoLoaded: false } : {}), ...(member ? { member: true } : {}) }) || ''; } catch { brief = ''; }
    return { on: true, info, settings: { autoMemoryDirectory: info.dir }, brief, addDirs, fenceRoots, autoOff };
  } catch (e) {
    console.warn('[claude] 算共用记忆出错，这一轮按协作空间外：', (e && e.message) || e);
    return OFF;
  }
}

// —— 开工时建目录 ——
// 同一个目录 10 分钟内只核一次（ensureMemoryDir 本身幂等，但要列一次目录）；旁路做，不拖住开轮与进程退出
const ensured = new Map();   // key|dir → at
const ENSURE_TTL_MS = 10 * 60_000;
export function startClaudeMemory(ctx, info) {
  try {
    if (!ctx || !info || !info.dir) return;
    const k = `${ctx.key || ''}|${info.dir}`;
    const at = ensured.get(k);
    if (at && Date.now() - at < ENSURE_TTL_MS) return;
    ensured.set(k, Date.now());
    while (ensured.size > 200) ensured.delete(ensured.keys().next().value);
    const t = setTimeout(() => {
      try { ensureMemoryDir(info, ctx); } catch (e) { console.warn('[claude] 建记忆目录出错：', (e && e.message) || e); }
    }, 0);
    t.unref?.();
  } catch {}
}

// —— 写入回执 ——
const isErr = (r) => !!(r && typeof r === 'object' && r.is_error);
/**
 * PostToolUse 钩子组（并进 hooks.PostToolUse 末尾）。sessionId() = 这一轮的会话 id（钩子入参没带时用）；
 * origin() = 'session'（这一轮是会话间发起的）| 'user' | 别的（无头轮按发起方式）。
 */
export function memoryReceiptHooks({ ctx, sessionId, origin, cwd } = {}) {
  const hook = async (input) => {
    try {
      const name = String((input && input.tool_name) || '');
      if (!/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) || isErr(input.tool_response)) return {};
      const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
      let p = String(ti.file_path || ti.notebook_path || '');
      if (!p) return {};
      if (!path.isAbsolute(p)) p = path.resolve(String(cwd || (ctx && ctx.cwd) || '.'), p);
      let sid = '';
      try { sid = String(input.session_id || (sessionId && sessionId()) || ''); } catch { sid = String(input.session_id || ''); }
      let org = '';
      try { org = origin ? String(origin() || '') : ''; } catch { org = ''; }
      noteWrites(ctx, {
        agent: 'claude', sid: sid || null, ...(input.agent_id ? { sub: String(input.agent_id) } : {}),
        files: [p], via: 'hook', ...(org ? { origin: org } : {}),
      });
    } catch {}
    return {};
  };
  return [{ matcher: RECEIPT_MATCHER, hooks: [hook] }];
}

export function _resetClaudeMemory() { offCache.clear(); ensured.clear(); }
