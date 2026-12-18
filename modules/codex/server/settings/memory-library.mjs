// 原生合并进程会重写整个目录。只叠加它已发布的 Markdown，不共享 SQLite、锁文件或登录目录。
import { lstatSync, readFileSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { listAccounts, registryDir } from '../pool/accounts.mjs';
import { homeOf } from '../pool/homes.mjs';

export function memorySources() {
  const homes = new Map();
  for (const a of listAccounts()) {
    if (!a.pending) homes.set(path.resolve(homeOf(a)), a.id);
  }
  return homes;
}

const archive = () => path.join(registryDir(), 'memory-before-merge.json');
const maxFile = 2 * 1024 * 1024;
const regular = (file, dir = false) => {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return dir ? stat?.isDirectory() : stat?.isFile() && stat.size <= maxFile;
};

function published(home, folder) {
  const dir = path.join(home, folder);
  if (!regular(dir, true)) return [];
  const docs = [];
  for (const name of ['memory_summary.md', 'MEMORY.md', 'raw_memories.md']) {
    // 原始提取只在没有整理结果时兜底，避免把旧内容再次注入。
    if (name === 'raw_memories.md' && docs.length) break;
    const file = path.join(dir, name);
    if (!regular(file)) continue;
    const body = readFileSync(file, 'utf8').trim();
    if (body) docs.push({ name, body });
  }
  return docs;
}

export function mergeDocuments(docs) {
  const blocks = new Map();
  for (const { name, body } of docs) {
    for (const part of body.split(/\r?\n\s*\r?\n/)) {
      const text = part.trim();
      const key = text.replace(/\s+/g, ' ');
      if (key && !blocks.has(key)) blocks.set(key, { text, summary: name === 'memory_summary.md' });
    }
  }
  return [...blocks.values()];
}

export function library(homes = memorySources(), backup = true) {
  const docs = [];
  for (const [home, id] of homes) {
    for (const folder of ['memories_v2', 'memories']) {
      for (const doc of published(home, folder)) docs.push({ id, folder, ...doc });
    }
  }
  // 第一次有旧内容才保留合并前快照。它不参与召回，避免用户删除的记忆复活。
  if (backup && docs.length && !lstatSync(archive(), { throwIfNoEntry: false })) {
    mkdirSync(registryDir(), { recursive: true });
    try { writeFileSync(archive(), JSON.stringify(docs), { flag: 'wx', mode: 0o600 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return mergeDocuments(docs);
}

export function clearSnapshot() {
  try { unlinkSync(archive()); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// 控制模型请求体积。优先保留摘要和与本轮任务、当前目录相关的条目。
export function recall(blocks, cwd, message, limit = 8000) {
  const words = new Set((path.basename(cwd || '') + ' ' + String(message || '').slice(0, 1500))
    .toLowerCase().match(/[a-z0-9_.-]{3,}|[\u3400-\u9fff]{2,6}/g)?.slice(0, 64));
  const ranked = blocks.map(({ text, summary }, i) => {
    const lower = text.toLowerCase();
    let score = summary ? 4 : 0;
    for (const word of words) if (lower.includes(word)) score++;
    return { text, i, score };
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  const chosen = [];
  const hasSummary = blocks.some(b => b.summary);
  for (const block of ranked) {
    if (limit <= 0) break;
    if (!block.score && hasSummary) break;
    chosen.push({ ...block, text: block.text.slice(0, limit) });
    limit -= block.text.length + 2;
  }
  return chosen.sort((a, b) => a.i - b.i).map(b => b.text).join('\n\n');
}
