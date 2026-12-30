// 账号数据（SYSTEM_DIR 下的 users.json、sessions.json、invites.json……）的读写。
//
// 为什么不用 jsonfile.mjs 的 readJson：它把「没有这个文件」和「文件在、但读不了 / 解析不了」都当成空表。
// 账号库是读 - 改 - 写：NAS 睡眠、磁盘出错、文件被手改坏时读到空表，下一次任何写入（有人登录、管理员改账号）
// 就把空表写回去，所有账号一起没了。所以这里分开处理：
//   · 文件不存在（且所在目录在）→ 空表，这是新部署；
//   · 文件在但读不了或解析失败 → 打 error 日志，返回上一次成功读到的内容（没有就是空表，只读），
//     并把这个文件标成「读坏了」，在下一次成功读取之前拒绝写回（writeStore 抛错）；
//   · 所在目录都不见了（网络盘掉线）也算读坏，不能当新部署——否则会在挂载点上另起一份空账号库。
// 写入一律「临时文件 + rename」原子替换。
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const state = new Map();   // 绝对路径 → { ok, text?: 上一次成功读到的原文, loggedAt? }
const LOG_EVERY_MS = 60_000;

export class StoreUnreadableError extends Error {
  constructor(file, cause) {
    super(`账号数据文件读取失败，已停止写入：${file}${cause ? '（' + cause + '）' : ''}`);
    this.name = 'StoreUnreadableError';
    this.file = file;
    this.status = 503;
  }
}

const keyOf = (file) => path.resolve(String(file));
const blank = (fallback) => (Array.isArray(fallback) ? [] : (fallback && typeof fallback === 'object' ? {} : fallback));
const dirExists = (dir) => { try { return statSync(dir).isDirectory(); } catch { return false; } };
const shapeOk = (v, fallback) => v !== null && typeof v === 'object'
  && (fallback == null || typeof fallback !== 'object' || Array.isArray(v) === Array.isArray(fallback));

function failed(key, fallback, reason) {
  const prev = state.get(key) || {};
  const now = Date.now();
  const next = { ok: false, text: prev.text, loggedAt: prev.loggedAt || 0, reason };
  // 认证每个请求都读：同一个文件一分钟最多记一行，免得刷屏
  if (prev.ok !== false || now - next.loggedAt >= LOG_EVERY_MS) {
    next.loggedAt = now;
    console.error(`[账号数据] 读取失败：${key}（${reason}）。在它能被正常读取之前不会写回这个文件${prev.text ? '，暂用上一次读到的内容' : ''}；请检查磁盘或挂载，或从备份恢复。`);
  }
  state.set(key, next);
  if (prev.text) { try { return JSON.parse(prev.text); } catch {} }
  return blank(fallback);
}

// fallback 决定空表的形状（{} 或 []）；内容的形状对不上也算读坏。
export function readStore(file, fallback = {}) {
  const key = keyOf(file);
  let text;
  try { text = readFileSync(key, 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT' && dirExists(path.dirname(key))) {
      state.set(key, { ok: true });
      return blank(fallback);
    }
    return failed(key, fallback, (e && (e.code || e.message)) || String(e));
  }
  let v;
  try { v = JSON.parse(text.replace(/^﻿/, '')); }
  catch (e) { return failed(key, fallback, 'JSON 解析失败：' + ((e && e.message) || e)); }
  if (!shapeOk(v, fallback)) return failed(key, fallback, '内容不是预期的结构');
  state.set(key, { ok: true, text });
  return v;
}

// 最近一次读取是否成功（没读过 = 未知，返回 null）。
export function storeReadOk(file) {
  const s = state.get(keyOf(file));
  return s ? s.ok : null;
}

// 写回前确认这份数据来自一次成功的读取；本进程还没读过这个文件，就先读一遍确认现有文件是好的。
export function writeStore(file, obj, space = 2) {
  const key = keyOf(file);
  if (!state.has(key)) readStore(key, Array.isArray(obj) ? [] : {});
  const s = state.get(key);
  if (!s || !s.ok) throw new StoreUnreadableError(key, s && s.reason);
  const text = JSON.stringify(obj, null, space || undefined);
  const tmp = `${key}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(key), { recursive: true });
    writeFileSync(tmp, text);
    renameSync(tmp, key);
    state.set(key, { ok: true, text });
    return true;
  } catch (err) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }); } catch {}
    // 磁盘满 / 权限 / 占用：原文件没被动过，保留日志让管理员看到（与 jsonfile.writeJson 的约定一致，不抛）
    console.error('[账号数据] 写入失败：', key, String((err && err.message) || err));
    return false;
  }
}

// 测试用：忘掉读取状态。
export function _resetStoreState() { state.clear(); }
