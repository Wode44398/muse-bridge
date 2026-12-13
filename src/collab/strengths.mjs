// 「谁擅长什么」表：每家 agent 一句「适合派什么活」，进协作说明、start_session 的 agent 参数说明、harness 的协作配置。
//
// 取值优先级（hintOf）：用户改的（<dataDir>/collab-agents.json，按账号）‖ 驱动自带的 hint ‖ DEFAULT_HINTS ‖ ''。
// 文件：{ v: 1, hints: { <agent id>: string } }——只存用户改过的那几家；改成 null = 回默认。放法同 collab-spaces.json。
// 本模块不判来源：界面和 bridge 操作 collab.agents_set（12-13 起会话里也能调）都走这里。
// 改了特长会进协作说明（Claude 预热签名、agy 挂载说明、Codex 新线程说明），相关会话各冷起 / 重挂一次，属于预期。

import path from 'node:path';
import { existsSync, statSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { readJson } from '../jsonfile.mjs';
import { getDriver, labelOf } from './drivers.mjs';

export const AGENTS_FILE = 'collab-agents.json';
export const HINT_MAX = 120;
const AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;

// 默认一句（维护者 12-05 原话；dimensio 那句等维护者给，先用设计文档第 14 节 #15 的占位）
export const DEFAULT_HINTS = Object.freeze({
  claude: '解读需求、宏观规划、前端与审美',
  agy: '原生多模态（看图、看视频、听音频）、文笔、世界知识、和人沟通',
  codex: '严谨：代码审查、后端与接口设计（偶尔过度防御，交代清楚边界）',
  dimensio: 'bridge 自带的 agent，模型由用户自己配（可以是本机模型）；适合派什么看它当前用的模型',
});

const fileOf = (ctx) => (ctx && ctx.dataDir ? path.join(ctx.dataDir, AGENTS_FILE) : '');
const fail = (status, message) => Object.assign(new Error(message), { status });
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// 按文件 mtime（加大小）缓存：协作说明每轮都可能问一次
const cache = new Map();   // file → { mtimeMs, size, hints }
function readFile(file) {
  if (!file || !existsSync(file)) return {};
  let st = null;
  try { st = statSync(file); } catch { st = null; }
  const hit = st && cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.hints;
  const raw = readJson(file, null);
  const hints = {};
  const src = raw && raw.hints && typeof raw.hints === 'object' && !Array.isArray(raw.hints) ? raw.hints : {};
  for (const [k, v] of Object.entries(src)) {
    const t = clean(v).slice(0, HINT_MAX);
    if (AGENT_RE.test(k) && t) hints[k] = t;
  }
  if (st) cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, hints });
  return hints;
}

// 原子写（tmp + rename），写失败要抛出来：共用的 writeJson 只记日志、吞掉错误，磁盘满 / 没权限时 setHints 不能照样回成功
function writeFileStrict(file, obj) {
  const tmp = file + '.tmp';
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(obj, null, 2));
    renameSync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw fail(500, `擅长表没能保存：${e?.code || e?.message || e}`);
  }
}

/** 用户改过的那几家：{ <agent>: string }（副本）。出错回 {}。 */
export function readHints(ctx) {
  try { return { ...readFile(fileOf(ctx)) }; } catch (e) { console.warn('[collab] 读擅长表出错：', e?.message || e); return {}; }
}

/** 这一家的特长一句（见文件头的优先级）。拿不到 ''，不抛。 */
export function hintOf(ctx, agent) {
  if (!agent) return '';
  try {
    const own = readFile(fileOf(ctx))[agent];
    if (own) return own;
  } catch {}
  try {
    const d = getDriver(agent);
    const h = d && typeof d.hint === 'string' ? clean(d.hint).slice(0, HINT_MAX) : '';
    if (h) return h;
  } catch {}
  return DEFAULT_HINTS[agent] || '';
}

/** 这一句是哪来的：'user' | 'driver' | 'default' | ''。 */
export function hintSource(ctx, agent) {
  if (!agent) return '';
  try { if (readFile(fileOf(ctx))[agent]) return 'user'; } catch {}
  try { const d = getDriver(agent); if (d && typeof d.hint === 'string' && clean(d.hint)) return 'driver'; } catch {}
  return DEFAULT_HINTS[agent] ? 'default' : '';
}

/**
 * 改特长：patch = { <agent>: string | null }（null 或空串 = 回默认）。agent id 不合法、不是字符串、超过 HINT_MAX → 400。
 * 返回 { changed, hints: 改后用户改过的那几家 }。写盘失败抛 500。
 */
export function setHints(ctx, patch = {}) {
  const file = fileOf(ctx);
  if (!file) throw fail(403, '这个身份没有数据目录');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail(400, 'hints 要是对象：{ <agent id>: 一句话 | null }');
  const next = { ...readFile(file) };
  let changed = false;
  for (const [k, v] of Object.entries(patch)) {
    if (!AGENT_RE.test(k)) throw fail(400, `agent id 不对：${String(k).slice(0, 40)}`);
    if (v === null || v === undefined || (typeof v === 'string' && !clean(v))) {
      if (k in next) { delete next[k]; changed = true; }
      continue;
    }
    if (typeof v !== 'string') throw fail(400, `${k} 的特长要是一句话（字符串）或 null`);
    const t = clean(v);
    if (t.length > HINT_MAX) throw fail(400, `${k} 的特长最多 ${HINT_MAX} 字`);
    if (next[k] !== t) { next[k] = t; changed = true; }
  }
  if (changed) {
    cache.delete(file);
    writeFileStrict(file, { v: 1, hints: next });
    cache.delete(file);
  }
  return { changed, hints: { ...next } };
}

/** 给总览 / 操作用：drivers（collabDrivers(ctx) 的结果）→ [{ id, label, hint, hintBy }]。 */
export function agentHints(ctx, drivers = []) {
  return (Array.isArray(drivers) ? drivers : []).map((d) => ({
    id: d.agent, label: String(d.label || labelOf(d.agent)), hint: hintOf(ctx, d.agent), hintBy: hintSource(ctx, d.agent) || 'default',
  }));
}

export function _resetHints() { cache.clear(); }
