// Routines: scheduled, unattended Claude / dimensio runs. Persistence + next-run math only;
// the scheduler loop + execution live in runtime/routines-runner.mjs.
//
// Multi-user: every function takes the OWNER's data dir (admin -> ROOT; user ->
// their .bridge), so each account has its own routines.json. Schedules use friendly
// presets in the server's LOCAL timezone (China time), plus a custom 5-field cron
// (cron.mjs, at most once per hour — same rule as the official desktop app).
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { writeJson } from './jsonfile.mjs';
import { normSchedule, computeNextRun } from './routine-schedule.mjs';

export { normSchedule, computeNextRun };

const SESSION_MODES = new Set(['new', 'continue']);
// 引擎：claude（重放 /api/chat）| dimensio（11-14 起，经 dimensio 扩展的 familyCall 在属主自己的 dimensio 实例里开会话跑，
// 见 runtime/routines-runner.mjs）。vertex 是 11-04 下线的 Gemini 残留，读到时停用。
export const ENGINES = new Set(['claude', 'dimensio']);
const engineOf = (v) => (v === 'dimensio' ? 'dimensio' : 'claude');
export const RUNS_KEPT = 30;   // 每条任务留最近多少次运行记录
const fileIn = (dir) => path.join(dir, 'routines.json');

// Gemini 对话 2026-11-04 下线：残留的 Gemini 引擎任务（agent 'vertex'）读到时停用并写明原因，不删（维护者：数据别动）
export const GEMINI_ROUTINE_NOTE = 'Gemini 对话已下线，这条用 Gemini 跑的定时任务已停用；要接着用，请编辑它改用 Claude。';
function retireGemini(list) {
  let changed = false;
  for (const r of list) {
    if (!r || r.agent !== 'vertex' || r.retired === 'gemini') continue;
    Object.assign(r, { enabled: false, nextRun: null, retired: 'gemini', lastStatus: 'error', lastPreview: GEMINI_ROUTINE_NOTE });
    changed = true;
  }
  return changed;
}
function load(dir) {
  const f = fileIn(dir);
  if (!existsSync(f)) return [];
  let list;
  try { const v = JSON.parse(readFileSync(f, 'utf8')); list = Array.isArray(v) ? v : []; } catch { return []; }
  if (retireGemini(list)) { try { persist(dir, list); } catch {} }
  return list;
}
function persist(dir, list) {
  writeJson(fileIn(dir), list, 2); // atomic; ensures dir; pretty-printed
}

// 引擎之外的设置（Code 侧字段；worktree / branch / fast / shape 只有 Claude 用，dimensio 用 cwd、权限模式（= 它的运行档位）、
// 会话方式、通知）。路由层已按身份与引擎校验过 cwd / 权限模式，这里只管形状。
function settingsFields(input, base = {}) {
  const out = {};
  if ('description' in input) out.description = String(input.description || '').trim().slice(0, 300);
  if ('cwd' in input) out.cwd = input.cwd ? String(input.cwd) : null;
  if ('worktree' in input) out.worktree = input.worktree === true;
  if ('branch' in input) out.branch = input.branch ? String(input.branch).slice(0, 200) : null;
  if ('permissionMode' in input) out.permissionMode = input.permissionMode ? String(input.permissionMode) : null;
  if ('fast' in input) out.fast = input.fast === true;
  // 速度档（12-12）：'fast' | 'ultrafast'（Standard 不存，老任务只有 fast 布尔）；fast 跟着它走，老读法不变
  if ('speed' in input) {
    const sp = input.speed === 'fast' || input.speed === 'ultrafast' ? input.speed : null;
    out.speed = sp;
    out.fast = !!sp;
  }
  if ('sessionMode' in input) out.sessionMode = SESSION_MODES.has(input.sessionMode) ? input.sessionMode : 'new';
  if ('notify' in input) out.notify = input.notify === true;
  if ('shape' in input) out.shape = input.shape === 'project' ? 'project' : null;   // 以项目对话运行（runtime/project-mode.mjs）
  // 换了工作文件夹 / worktree 开关 / 项目形态 / 改回每次新会话：接着用的那个会话作废，下次重新开
  if (('cwd' in out && out.cwd !== (base.cwd || null)) || out.sessionMode === 'new' || ('worktree' in out && out.worktree !== !!base.worktree) || ('shape' in out && out.shape !== (base.shape || null))) out.threadSessionId = null;
  return out;
}

export function list(dir) { return load(dir); }

// 探测休眠条件时只读，不触发旧任务迁移。不能把损坏的任务表当成没有任务。
// 返回启用中的任务各自的下次执行时刻；只能手动运行的任务没有时刻，为 null。
export function enabledRuns(dir) {
  let rows;
  try { rows = JSON.parse(readFileSync(fileIn(dir), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  if (!Array.isArray(rows) || rows.some((r) => typeof r?.enabled !== 'boolean')) throw new Error('定时任务状态不可用');
  return rows.filter((r) => r.enabled).map((r) => (Number.isFinite(r.nextRun) ? r.nextRun : null));
}

export function get(dir, id) { return load(dir).find((r) => r.id === id) || null; }

export function create(dir, input = {}) {
  const { name, prompt, schedule, enabled = true, agent, provider, model, effort, search } = input;
  const items = load(dir);
  const sched = normSchedule(schedule);
  const on = enabled !== false;
  const eng = engineOf(agent);
  const r = {
    id: randomUUID(),
    name: String(name || '').trim().slice(0, 120) || '未命名任务',
    description: '',
    prompt: String(prompt || ''),
    // Engine: Claude 或 dimensio（Gemini 引擎 2026-11-04 随 Gemini 对话下线）。model/effort are validated
    // in the route (Claude 按白名单；dimensio 只查形状，型号认不认由 dimensio 开会话时判); null = 用默认。
    // provider：dimensio 的厂商 id（Claude 恒 null）；effort 在 dimensio 那边是思考深度（thinking）。
    agent: eng,
    provider: eng === 'dimensio' && provider ? String(provider) : null,
    model: model ? String(model) : null,
    effort: effort ? String(effort) : null,
    search: !!search,
    // Code 侧：工作文件夹（null = 身份的默认工作空间）、每次开新 worktree（branch = 从哪个分支切，null = 按设置）、
    // 权限模式（null = 跟设置默认）、Fast、会话方式（new 每次新会话 / continue 接着上次那个会话）、跑完通知。
    cwd: null, worktree: false, branch: null, permissionMode: null, fast: false, sessionMode: 'new', notify: false, shape: null,
    schedule: sched,
    enabled: on,
    createdAt: Date.now(),
    lastRun: null,
    lastStatus: null,
    lastSessionId: null,
    lastPreview: null,
    runs: [],
    nextRun: on ? computeNextRun(sched) : null,
    ...settingsFields(input),
    threadSessionId: null,
    ...(input.lent === true ? { lent: true } : {}),   // 管理员代成员建的（内容是代发的）：到点也按代发跑，花不了他自己的 Key
  };
  items.push(r);
  persist(dir, items);
  return r;
}

export function update(dir, id, patch = {}) {
  const items = load(dir);
  const r = items.find((x) => x.id === id);
  if (!r) return null;
  if (patch.name != null) r.name = String(patch.name).trim().slice(0, 120) || r.name;
  if (patch.prompt != null) r.prompt = String(patch.prompt);
  if (patch.schedule != null) r.schedule = normSchedule(patch.schedule);
  if (patch.enabled != null) r.enabled = !!patch.enabled;
  // 残留的 Gemini 任务被编辑时（改引擎 / 重新启用）一并转成 Claude（或改选的 dimensio），停用标记去掉
  if (patch.agent != null || (patch.enabled === true && r.agent === 'vertex')) {
    const next = engineOf(patch.agent);
    if (next !== r.agent) {
      // 换了引擎：会话 id 是各引擎自己的——接着用的那个会话作废；只对另一个引擎有意义的设置清掉
      //（权限模式两边的取值不同：这次没一起给就回到默认）
      r.threadSessionId = null;
      if (!('permissionMode' in patch)) r.permissionMode = null;
      if (next === 'dimensio') { Object.assign(r, { worktree: false, branch: null, fast: false, shape: null }); delete r.speed; }
      else r.provider = null;
    }
    r.agent = next;
    delete r.retired;
  }
  // dimensio 换了厂商 / 型号：接着用的会话照样续（开跑时在那个会话里换，与输入框换型号同一条路），不作废
  if ('provider' in patch) r.provider = r.agent === 'dimensio' && patch.provider ? String(patch.provider) : null;
  if ('model' in patch) r.model = patch.model ? String(patch.model) : null;
  if ('effort' in patch) r.effort = patch.effort ? String(patch.effort) : null;
  if (patch.search != null) r.search = !!patch.search;
  if (patch.lent === true) r.lent = true; else if (patch.lent === false) delete r.lent;
  Object.assign(r, settingsFields(patch, r));
  // missedAt：服务端停着 / 睡着时错过的那次的计划时刻（启动时 reconcile 记下；界面在它晚于 lastRun 时标「已错过」）
  for (const k of ['lastRun', 'lastStatus', 'lastSessionId', 'lastPreview', 'nextRun', 'missedAt', 'threadSessionId']) {
    if (k in patch) r[k] = patch[k];
  }
  if ((patch.schedule != null || patch.enabled != null) && !('nextRun' in patch)) {
    r.nextRun = r.enabled ? computeNextRun(r.schedule) : null;
  }
  persist(dir, items);
  return r;
}

// 复制一份（官方 Duplicate）：设置全带上、名字加「副本」，默认停用，历史与会话不带。
export function duplicate(dir, id) {
  const src = get(dir, id);
  if (!src) return null;
  const { id: _i, runs: _r, lastRun: _a, lastStatus: _b, lastSessionId: _c, lastPreview: _d, missedAt: _e, threadSessionId: _f, nextRun: _g, createdAt: _h, ...rest } = src;
  return create(dir, { ...rest, name: (src.name + ' 副本').slice(0, 120), enabled: false });
}

// ---- 运行记录 ----
// run = { id, at, trigger: 'schedule' | 'manual', status: 'running' | 'ok' | 'error' | 'stopped' | 'skipped',
//         sessionId?, preview?, endedAt?, cost?, agent? }。最新的在前，留 RUNS_KEPT 条。
// agent：'dimensio' = 这次的会话在 dimensio 那边（界面据此深链到 dimensio 页；任务后来换了引擎，旧记录照样打开得对）。
export function startRun(dir, id, run) {
  const items = load(dir);
  const r = items.find((x) => x.id === id);
  if (!r) return null;
  const rec = { id: randomUUID().slice(0, 8), at: Date.now(), status: 'running', ...run };
  r.runs = [rec, ...(Array.isArray(r.runs) ? r.runs : [])].slice(0, RUNS_KEPT);
  // 老字段（agent 接口、管理台还在读）跟着最新一次走；跳过的那次不算「上次运行」
  if (rec.status !== 'skipped') { r.lastRun = rec.at; r.lastStatus = rec.status === 'stopped' ? 'error' : rec.status; if ('preview' in rec) r.lastPreview = rec.preview || ''; }
  persist(dir, items);
  return rec;
}

export function patchRun(dir, id, runId, patch) {
  const items = load(dir);
  const r = items.find((x) => x.id === id);
  if (!r) return null;
  const rec = (r.runs || []).find((x) => x.id === runId);
  if (!rec) return null;
  Object.assign(rec, patch);
  if (r.lastRun === rec.at) {
    if (patch.status) r.lastStatus = patch.status === 'stopped' ? 'error' : patch.status;
    if ('sessionId' in patch) r.lastSessionId = patch.sessionId || null;
    if ('preview' in patch) r.lastPreview = patch.preview || '';
  }
  persist(dir, items);
  return rec;
}

export function remove(dir, id) {
  const items = load(dir);
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return false;
  items.splice(i, 1);
  persist(dir, items);
  return true;
}

// Enabled routines whose next fire is due (within this owner's dir).
export function due(dir, now = Date.now()) {
  return load(dir).filter((r) => r.enabled && r.nextRun && r.nextRun <= now);
}
