// 系统提示词预设的存储，各产品一份文件（Claude、Codex、Antigravity 的预设互不相通）：{ rev, presets, assign }。
// rev 单调递增，前端据此丢弃乐观更新之后才到的旧快照（与 claude-settings.mjs 同一范式）。
//
// 内置两套（默认、空白）不落盘，改过才存改过的那份；恢复 = 把那份删掉。
// 默认预设没改过时，拼出来的提示词与没有预设这回事时逐字相同（各产品靠 isPlain 判断）。
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { readJson, writeJson } from '../../jsonfile.mjs';

export const BODIES = ['official', 'tweak', 'rewrite'];
export const LIMITS = Object.freeze({ presets: 40, name: 40, text: 400_000, append: 200_000, files: 50, path: 1024 });

export class PresetError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const str = (v, max, what) => {
  if (typeof v !== 'string') throw new PresetError(`${what}格式不正确`);
  const s = v.replace(/\r\n?/g, '\n');
  if (s.length > max) throw new PresetError(`${what}有 ${s.length} 字，超过上限 ${max} 字`);
  return s;
};
const oneOf = (v, list, what) => { if (!list.includes(v)) throw new PresetError(`${what}不可用：${String(v).slice(0, 40)}`); return v; };

/** 只有某一家才有的字段用它校验（Claude 的工具范围、CLAUDE.md 范围）。 */
export const oneOfField = (list, what) => (v) => oneOf(v, list, what);

const commonChecks = (sectionIds) => ({
  name: (v) => { const s = str(v, LIMITS.name, '名称').trim(); if (!s) throw new PresetError('请填写预设名称'); return s; },
  body: (v) => oneOf(v, BODIES, '正文来源'),
  text: (v) => str(v, LIMITS.text, '正文'),
  // 微调：改的时候对着哪一版官方正文、改成了什么。用的时候再合到当时的官方版上（tweak.mjs）
  tweak: (v) => {
    if (v == null) return null;
    const b = v.base || {};
    if (!b.version || !b.model || !b.text) throw new PresetError('微调缺少对照的官方正文');
    return { base: { version: String(b.version).slice(0, 40), model: String(b.model).slice(0, 120), text: str(b.text, LIMITS.text, '官方正文') }, text: str(v.text, LIMITS.text, '正文') };
  },
  append: (v) => str(v, LIMITS.append, '追加内容'),
  off: (v) => { if (!Array.isArray(v)) throw new PresetError('说明开关格式不正确'); return sectionIds.filter((id) => v.includes(id)); },
  files: (v) => {
    if (!Array.isArray(v)) throw new PresetError('附加文件格式不正确');
    const out = [...new Set(v.map((x) => str(x, LIMITS.path, '文件路径').trim()).filter(Boolean))];
    if (out.length > LIMITS.files) throw new PresetError(`附加文件最多 ${LIMITS.files} 个`);
    return out;
  },
});

/**
 * 建一家的预设存储。
 * @param {{ file:string, label:string, sectionIds:string[], factory:{ default:object, blank:object }, checks?:Record<string, (v:any)=>any> }} o
 *   file：数据目录下的文件名；label：日志前缀；factory：两套内置的出厂样子；checks：这一家多出来的字段
 */
export function createPresetStore({ file, label, sectionIds, factory: FACTORY, checks = {} }) {
  const CHECK = { ...commonChecks(sectionIds), ...checks };
  const PRESET_FIELDS = Object.keys(FACTORY.default);
  const BUILTIN_IDS = Object.keys(FACTORY);
  const factoryPreset = (id) => (FACTORY[id] ? structuredClone(FACTORY[id]) : null);

  const cache = new Map();
  const fileFor = (ctx) => path.join(ctx.dataDir, file);
  const listeners = new Set();
  function onPromptPresets(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  // 用户手写的正文只有这一份：文件坏了先挪到一边留着，再从空的开始；只是一时读不了（被占用）就不缓存、也不许写回去
  function readStore(file) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? {} : { unreadable: true }; }
    try { const o = JSON.parse(text); if (o && typeof o === 'object') return o; } catch {}
    const kept = file + '.corrupt-' + Date.now();
    try { renameSync(file, kept); } catch { return { unreadable: true }; }
    console.error(`[${label}] 预设文件已损坏，原文件留在`, kept);
    return {};
  }

  function load(ctx) {
    const file = fileFor(ctx);
    if (cache.has(file)) return cache.get(file);
    const raw = readStore(file);
    const presets = Object.create(null);
    for (const [id, p] of Object.entries(raw.presets && typeof raw.presets === 'object' ? raw.presets : {})) {
      const clean = { ...(factoryPreset(id) || factoryPreset('default')) };
      // 单项坏了只丢那一项，不让整套预设打不开
      for (const k of PRESET_FIELDS) if (p && k in p) { try { clean[k] = CHECK[k](p[k]); } catch {} }
      if (clean.body === 'tweak' && !clean.tweak) clean.body = 'official';
      presets[id] = { ...clean, at: Number(p?.at) || 0 };
    }
    const assign = Object.create(null);
    for (const [k, id] of Object.entries(raw.assign && typeof raw.assign === 'object' ? raw.assign : {})) if (typeof id?.preset === 'string') assign[k] = { preset: id.preset, path: String(id.path || k) };
    const d = { rev: Number.isFinite(raw.rev) ? raw.rev : 0, presets, assign, migrated: raw.migrated && typeof raw.migrated === 'object' ? raw.migrated : {} };
    if (raw.unreadable) return Object.defineProperty(d, 'unreadable', { value: true });
    cache.set(file, d);
    return d;
  }

  function commit(ctx, d) {
    if (d.unreadable) throw new PresetError('预设文件暂时无法读取，请稍后重试', 503);
    d.rev += 1;
    writeJson(fileFor(ctx), d);
    for (const fn of listeners) { try { fn(ctx); } catch {} }
  }

  const view = (d, id) => {
    const p = d.presets[id] || factoryPreset(id);
    if (!p) return null;
    return { id, builtin: !!FACTORY[id], changed: !!(FACTORY[id] && d.presets[id]), at: 0, ...p };
  };

  /** 最近一次改动写进磁盘了没有（writeJson 写不成只记日志）。 */
  const presetsSaved = (ctx) => readJson(fileFor(ctx), {}).rev === load(ctx).rev;

  /** 一套预设；没有给 null。 */
  const getPreset = (ctx, id) => (typeof id === 'string' ? view(load(ctx), id) : null);

  /** { rev, presets: 内置在前、自建按新建先后, assign: { 文件夹键: { preset, path } } } */
  function listPresets(ctx) {
    const d = load(ctx);
    const own = Object.keys(d.presets).filter((id) => !FACTORY[id]);
    return { rev: d.rev, presets: [...BUILTIN_IDS, ...own].map((id) => view(d, id)), assign: { ...d.assign } };
  }

  function checked(patch) {
    const out = {};
    for (const [k, v] of Object.entries(patch || {})) {
      if (!CHECK[k]) throw new PresetError(`没有这一项：${String(k).slice(0, 40)}`);
      out[k] = CHECK[k](v);
    }
    return out;
  }

  /** 还没保存的改动套上去看看（预览用），不落盘。 */
  function draftPreset(ctx, id, patch) {
    const cur = view(load(ctx), id);
    if (!cur) throw new PresetError('该预设已被删除', 404);
    const next = { ...cur, ...checked(patch) };
    if (next.body === 'tweak' && !next.tweak) throw new PresetError('微调缺少对照的官方正文');
    return next;
  }

  /** 新建：from = 照着哪一套起步（缺省默认）。 */
  function createPreset(ctx, { from = 'default', ...patch } = {}) {
    const d = load(ctx);
    if (Object.keys(d.presets).filter((id) => !FACTORY[id]).length >= LIMITS.presets) throw new PresetError(`最多保存 ${LIMITS.presets} 套预设`);
    const src = view(d, from);
    if (!src) throw new PresetError('作为起点的预设不存在', 404);
    const next = {};
    for (const k of PRESET_FIELDS) next[k] = src[k];
    Object.assign(next, checked(patch));
    let id;
    do { id = 'p-' + randomBytes(5).toString('hex'); } while (d.presets[id]);
    d.presets[id] = { ...structuredClone(next), at: Date.now() };
    commit(ctx, d);
    return view(d, id);
  }

  /** 改一套。baseAt：编辑页打开时那份的 at，对不上说明别处改过，409 交回最新的那份。 */
  function updatePreset(ctx, id, patch, { baseAt } = {}) {
    const d = load(ctx);
    const cur = view(d, id);
    if (!cur) throw new PresetError('该预设已被删除', 404);
    if (Number.isFinite(baseAt) && baseAt !== (cur.at || 0)) throw new PresetError('该预设已在别处修改', 409);
    const next = {};
    for (const k of PRESET_FIELDS) next[k] = cur[k];
    Object.assign(next, checked(patch));
    if (next.body === 'tweak' && !next.tweak) throw new PresetError('微调缺少对照的官方正文');
    d.presets[id] = { ...next, at: Math.max(Date.now(), (cur.at || 0) + 1) };
    commit(ctx, d);
    return view(d, id);
  }

  /** 自建的删掉；内置的恢复原样。 */
  function removePreset(ctx, id) {
    const d = load(ctx);
    if (!view(d, id)) throw new PresetError('该预设已被删除', 404);
    if (!d.presets[id]) return null;
    delete d.presets[id];
    if (!FACTORY[id]) for (const [k, a] of Object.entries(d.assign)) if (a.preset === id) delete d.assign[k];
    commit(ctx, d);
    return view(d, id);
  }

  /** 把一个文件夹指给某套预设；preset 为空或默认 = 取消指派。key 由调用方按 permissions.folderKey 算。 */
  function assignFolder(ctx, key, folder, preset) {
    const d = load(ctx);
    if (!key) throw new PresetError('缺少文件夹');
    if (preset && preset !== 'default') {
      if (!view(d, preset)) throw new PresetError('该预设已被删除', 404);
      d.assign[key] = { preset, path: String(folder || key).slice(0, LIMITS.path) };
    } else delete d.assign[key];
    commit(ctx, d);
  }
  const assignedPreset = (ctx, key) => { const d = load(ctx); const a = d.assign[key]; return a && view(d, a.preset) ? a.preset : null; };

  /** 一次性迁移的记号（migrate.mjs）：做过就不再做，哪怕用户后来把结果改掉了。 */
  const migrated = (ctx, what) => !!load(ctx).migrated[what];
  function markMigrated(ctx, what) { const d = load(ctx); d.migrated[what] = Date.now(); commit(ctx, d); }

  /** 与出厂的默认预设一样：这一轮完全不用管预设。 */
  const compared = PRESET_FIELDS.filter((k) => !['name', 'text', 'tweak', 'append'].includes(k));
  const shape = (p) => JSON.stringify(compared.map((k) => p[k]));
  function isPlain(p) {
    if (!p) return true;
    return !p.append.trim() && shape(p) === shape(FACTORY.default);
  }

  return {
    PRESET_FIELDS, BUILTIN_IDS, factoryPreset, onPromptPresets, presetsSaved, getPreset, listPresets, draftPreset,
    createPreset, updatePreset, removePreset, assignFolder, assignedPreset, migrated, markMigrated, isPlain,
  };
}
