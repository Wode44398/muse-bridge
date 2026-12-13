// 共用记忆的内置体检（协作第 5 期 M0，设计第 7 节）：把 bridge build/.codex/hooks/memory-audit.ps1 的 Test-MemoryLibrary
// 移植过来，另补几条只有 bridge 能判的（台账与文件不一致、Claude 自己的设置偏离、旧插件还开着、索引里堆正文、凭据 / 注入）。
//
//   runAudit(dir, opts) → Promise<AuditResult>          纯读盘，不缓存
//   auditCached(dir) / auditDir(dir, opts, { fresh })   按目录缓存 60 秒
//   scheduleAudit(dir, optsFn)                          变化定下后 10 秒去抖跑一次
// AuditResult = { at, dir, files, errors, warnings, items: [{ level: 'error' | 'warn', code, file?, msg }] }
// 两层库（只有 MEMORY.md）与三层库（MEMORY.md → MEMORY-<区>.md → 正文）都按 ps1 的规矩判；只看第一层的 .md（同 ps1）。
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { samePath } from '../paths.mjs';
import { readEditor, frontmatterStyle } from './stamp.mjs';
import { looksSecret, injectionSignals, INDEX_FILE } from './index-text.mjs';
import { EDITORS, KNOWN_EXTERNAL_EDITORS } from './rules.mjs';

const KB = 1024;
const READ_CAP = 256 * KB;
const CACHE_MS = 60_000;
const DEBOUNCE_MS = 10_000;
const TYPES = new Set(['user', 'feedback', 'project', 'reference']);
const ENTRY_RE = /^-[ \t]+\[[^\]]+\]\(([^)]+\.md)\)[ \t]+(?:—|–|-|:)[ \t]+\S.*$/gm;
const FM_RE = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function stripCode(text) {
  return String(text || '').replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '').replace(/`[^`\n]*`/g, '');
}

const baseOf = (target) => path.basename(String(target).replace(/\\/g, '/')).replace(/\.md$/i, '');

/**
 * opts:
 *   ledgerFiles     台账清单 { rel: { by, sure } }（editor-mismatch 用）
 *   claudeDir       Claude 自己的设置显式指向的目录（只在它的来源是 local / project / user 时给；偏离就报）
 *   legacyPlugin    旧插件 claude-collab 还开着
 */
export async function runAudit(dir, { ledgerFiles = null, claudeDir = '', legacyPlugin = false } = {}) {
  const items = [];
  const add = (level, code, file, msg) => items.push({ level, code, ...(file ? { file } : {}), msg });
  let ents = null;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { ents = null; }
  if (!ents) {
    add('error', 'no-dir', '', `记忆目录不存在或读不了：${dir}`);
    return finish(dir, items, 0);
  }
  const mds = ents.filter((e) => e.isFile() && /\.md$/i.test(e.name) && !e.name.startsWith('.')).map((e) => e.name).sort();
  // 索引只认 MEMORY.md 与 MEMORY-<区>.md（memory_notes.md 这类以 memory 开头的普通正文照常查）
  const notes = mds.filter((n) => !/^MEMORY(-.+)?\.md$/i.test(n));
  const subs = mds.filter((n) => /^MEMORY-.+\.md$/i.test(n));
  const hasIndex = mds.includes(INDEX_FILE);
  // 读正文有上限（记忆不该这么长；更长的只看开头，大小另按 stat 报）
  const read = async (n) => {
    let fh;
    try {
      fh = await fsp.open(path.join(dir, n), 'r');
      const buf = Buffer.alloc(READ_CAP);
      const { bytesRead } = await fh.read(buf, 0, READ_CAP, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } catch { return ''; } finally { try { await fh?.close(); } catch {} }
  };
  const sizeOf = async (n) => { try { return (await fsp.stat(path.join(dir, n))).size; } catch { return 0; } };

  if (!hasIndex) add('error', 'no-index', INDEX_FILE, `没有 ${INDEX_FILE}`);
  if (claudeDir && !samePath(claudeDir, dir)) add('warn', 'claude-config-diverged', '', `Claude 自己的设置指向 ${claudeDir}，和这个协作空间的记忆目录不一样（协作空间里以这里为准）`);
  if (legacyPlugin) add('warn', 'legacy-plugin', '', '旧的「Claude 协作工作空间」插件还开着：它会另给 Claude / Antigravity 注入一段记忆说明，请停用它');

  const known = new Set(notes.map((n) => n.replace(/\.md$/i, '')));
  const subKnown = new Set(subs.map((n) => n.replace(/\.md$/i, '')));

  // —— 单篇 ——
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (i && i % 50 === 0) await new Promise((r) => setImmediate(r));   // 别一口气卡住事件循环
    const text = await read(n);
    const size = await sizeOf(n);
    const base = n.replace(/\.md$/i, '');
    // 单篇长只是不好用、不会坏（也没有 ps1 那种「只对新增或变大的报错」的基线）：两档都是警告
    if (size > 24 * KB) add('warn', 'too-big', n, `${size} 字节，过大（超过 24 KB）：拆成几篇`);
    else if (size > 12 * KB) add('warn', 'large', n, `${size} 字节，偏大（超过 12 KB）：考虑拆分`);
    if (looksSecret(text)) add('error', 'secret', n, '像是含有凭据（密钥、令牌、密码）');
    const sig = injectionSignals(text);
    if (sig.length) add('warn', 'injection', n, `命中提示注入特征：${sig.join('、')}`);
    const m = FM_RE.exec(text);
    const style = frontmatterStyle(text);
    if (style === 'nokeys') { add('error', 'no-frontmatter', n, '有 frontmatter，但没有记忆的字段（name、description、metadata 等一个都没有）'); continue; }
    if (!m || style === 'none') { add('error', 'no-frontmatter', n, '缺少或写坏了 YAML frontmatter'); continue; }
    const fm = m[1];
    if (style === 'flow') add('warn', 'bad-frontmatter-style', n, 'metadata 是行内写法，bridge 改不了它的署名');
    else if (style === 'quoted') add('warn', 'bad-frontmatter-style', n, 'frontmatter 里有带引号的键，bridge 认不出、改不了它的署名');
    const name = /^name:[ \t]*["']?([^\r\n"']+)/m.exec(fm);
    if (!name) add('error', 'name-mismatch', n, 'frontmatter 没有 name');
    else if (name[1].trim() !== base) add('error', 'name-mismatch', n, `name 要和文件名一致：「${base}」`);
    const desc = /^description:[ \t]*([^\r\n]+)/m.exec(fm);
    const dv = desc ? desc[1].trim().replace(/^["']|["']$/g, '').trim() : '';
    if (!dv) add('error', 'no-description', n, 'description 缺失或为空');
    else if (desc[1].length > 320) add('warn', 'long-description', n, 'description 超过 320 字：收紧成一句钩子');
    const type = /^[ \t]*type:[ \t]*["']?(\w+)/m.exec(fm);
    if (!type || !TYPES.has(type[1])) add('error', 'bad-type', n, 'metadata.type 要是 user / feedback / project / reference');
    const editor = readEditor(text);
    if (!editor) add('warn', 'no-editor', n, '没有 metadata.last_edited_by');
    else if (!EDITORS.includes(editor) && !KNOWN_EXTERNAL_EDITORS.includes(editor)) add('warn', 'unknown-editor', n, `last_edited_by「${editor}」不认识`);
    const led = ledgerFiles && ledgerFiles[n];
    if (led && led.sure && EDITORS.includes(led.by) && editor && editor !== led.by) add('warn', 'editor-mismatch', n, `文件里写的是 ${editor}，台账记的最后一次是 ${led.by}`);
    // 死链 [[名字]]
    for (const w of stripCode(text).matchAll(/\[\[([^\]|#]+)/g)) {
      const t = baseOf(w[1].trim());
      if (!known.has(t)) add('error', 'dead-wiki', n, `[[${w[1].trim()}]] 找不到`);
    }
  }

  // —— 索引 ——
  const subCounts = new Map();
  const noteCounts = new Map();
  for (const idx of [...(hasIndex ? [INDEX_FILE] : []), ...subs]) {
    const text = await read(idx);
    if (idx !== INDEX_FILE) {
      // 分区索引不是自动加载的：过大只是警告
      const size = await sizeOf(idx);
      if (size > 24 * KB) add('warn', 'subindex-too-big', idx, `${size} 字节，过大（超过 24 KB）：考虑再分一个区`);
    }
    if (idx === INDEX_FILE) {
      const size = await sizeOf(idx);
      if (size > 24 * KB) add('error', 'index-too-big', idx, `${size} 字节，超过 24 KB：Claude 自动加载时会被截断，挪一部分到分区索引`);
      const prose = text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).filter((l) => {
        const t = l.trim();
        return t && !/^#/.test(t) && !/^[-*][ \t]+\[/.test(t) && !/^\|/.test(t) && !/^>/.test(t);
      }).length;
      if (prose > 20) add('warn', 'prose-in-index', idx, `有 ${prose} 行不是指针：索引只放「- [标题](文件.md) — 钩子」`);
      const sig = injectionSignals(text);
      if (sig.length) add('warn', 'injection', idx, `命中提示注入特征：${sig.join('、')}`);
      if (looksSecret(text)) add('error', 'secret', idx, '像是含有凭据');
    }
    for (const m of text.matchAll(ENTRY_RE)) {
      const t = baseOf(m[1]);
      if (subKnown.has(t)) {
        if (idx !== INDEX_FILE) add('error', 'subindex-placement', idx, `分区索引 ${t}.md 只能由 ${INDEX_FILE} 指`);
        subCounts.set(t, (subCounts.get(t) || 0) + 1);
        continue;
      }
      noteCounts.set(t, (noteCounts.get(t) || 0) + 1);
      if (!known.has(t)) add('error', 'index-dead-link', idx, `指向不存在的 ${t}.md`);
    }
  }
  for (const s of subKnown) if ((subCounts.get(s) || 0) !== 1) add('error', 'subindex-count', `${s}.md`, `分区索引要在 ${INDEX_FILE} 里恰好登记一次`);
  for (const k of known) {
    const c = noteCounts.get(k) || 0;
    if (!c) add('error', 'not-indexed', `${k}.md`, `没有出现在任何索引里（${INDEX_FILE} 或 MEMORY-<区>.md）`);
    else if (c > 1) add('error', 'indexed-twice', `${k}.md`, `在索引里出现了 ${c} 次，应恰好一次`);
  }
  return finish(dir, items, notes.length);
}

function finish(dir, items, files) {
  return {
    at: Date.now(), dir, files,
    errors: items.filter((x) => x.level === 'error').length,
    warnings: items.filter((x) => x.level === 'warn').length,
    items,
  };
}

// —— 缓存与去抖 ——
const inflight = new Set();
const cache = new Map();   // 目录键 → result
const timers = new Map();
// 缓存按「账号 + 目录」分开：结果里有这个账号的 Claude 目录路径、台账对照，别的账号不能拿到
const keyOf = (dir, scope = '') => `${scope}|${process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir)}`;

/** 缓存里的上一次结果（没有 null）。scope = 账号（数据目录）。 */
export const auditCached = (dir, scope = '') => cache.get(keyOf(dir, scope)) || null;

/** 跑一次（缓存 60 秒内的直接回，fresh 强制重跑）。opts 同 runAudit；也可以给返回 opts 的函数（异步也行）。scope = 账号。 */
export async function auditDir(dir, opts = {}, { fresh = false, scope = '' } = {}) {
  const k = keyOf(dir, scope);
  const hit = cache.get(k);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit;
  const job = (async () => runAudit(dir, (typeof opts === 'function' ? await opts() : opts) || {}))();
  inflight.add(job);
  job.then(() => inflight.delete(job), () => inflight.delete(job));
  const r = await job;
  cache.set(k, r);
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return r;
}

/** 变化定下之后：10 秒去抖再跑一次（optsFn 现算 opts）。 */
export function scheduleAudit(dir, optsFn = () => ({}), onDone = () => {}, scope = '') {
  const k = keyOf(dir, scope);
  clearTimeout(timers.get(k));
  const t = setTimeout(() => {
    timers.delete(k);
    auditDir(dir, optsFn, { fresh: true, scope }).then(onDone || (() => {}), (e) => console.warn('[collab] 记忆体检出错：', e?.message || e));
  }, DEBOUNCE_MS);
  t.unref?.();
  timers.set(k, t);
}

/** 测试用：此刻在途的体检（Promise 列表）。 */
export const _auditInflight = () => [...inflight];
export function _resetAudit() { cache.clear(); for (const t of timers.values()) clearTimeout(t); timers.clear(); }
