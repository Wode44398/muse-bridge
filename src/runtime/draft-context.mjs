// 新对话的预计占用：一句话没发之前，系统提示词、工具、记忆这些要占多少。三家分页（Claude / Codex / Antigravity）共用这份存档。
//
// 以实测为准：每家拿到真实用量时，把去掉对话内容后剩下的那部分按「文件夹 + 型号 + 提示词预设」记下来（noteDraftBase），
// 之后同样条件的新对话直接用它。没有实测的由各家自己按全文估，可以借同一身份最近一份（latestDraftBase）补上估不出来的项。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MAX = 60;   // 每个身份在每一家最多留这么多份，互不挤占
let file = '';
let timer = null;
const bases = new Map();   // key → { model, total, parts, on, at }

export function initDraftContext(root) {
  file = path.join(root, 'draft-context.json');
  bases.clear();
  if (!existsSync(file)) return;
  try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(file, 'utf8')) || {})) if (v && v.total > 0) bases.set(k, v); } catch {}
}

function persist() {
  if (!file) return;
  clearTimeout(timer);
  timer = setTimeout(() => { try { writeFileSync(file, JSON.stringify(Object.fromEntries(bases))); } catch {} }, 1000);
  timer.unref?.();
}

const owner = (agent, who) => `${agent}|${who || 'admin'}|`;
const folder = (dir) => { const p = dir ? path.resolve(String(dir)) : ''; return process.platform === 'win32' ? p.toLowerCase() : p; };

/** 存档键。preset 写成「id@改动时间」：改过内容的预设不沿用旧数 */
export function draftKey(agent, who, { cwd = '', model = '', preset = '' }) {
  return owner(agent, who) + createHash('sha256').update(JSON.stringify([folder(cwd), String(model || ''), String(preset || '')])).digest('hex').slice(0, 20);
}
export const presetRef = (p) => (p ? `${p.id}@${p.at || 0}` : '');

/** 记一份实测。parts = [{ name, tokens, kind }]（没有分项就不给）；total 不含对话内容；on = 开没开自动压缩。 */
export function noteDraftBase(key, { model = '', total, parts = [], on = true }) {
  const n = Math.round(Number(total) || 0);
  if (!key || n <= 0) return;
  bases.delete(key);
  bases.set(key, { model: String(model || ''), total: n, parts, on: on !== false, at: Date.now() });
  const mine = key.slice(0, key.lastIndexOf('|') + 1), same = [...bases.keys()].filter((k) => k.startsWith(mine));
  for (const k of same.slice(0, Math.max(0, same.length - MAX))) bases.delete(k);
  persist();
}
export const draftBase = (key) => bases.get(key) || null;

/** 这个身份在这一家最近记下的一份（ok 再筛一道）。 */
export function latestDraftBase(agent, who, ok = () => true) {
  const prefix = owner(agent, who);
  let hit = null;
  for (const [k, v] of bases) if (k.startsWith(prefix) && ok(v)) hit = v;   // 后记的排在后面
  return hit;
}

export function _resetDraftContextForTest() { bases.clear(); file = ''; clearTimeout(timer); }
