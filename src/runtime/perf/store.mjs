// 手机性能监控的记录（安卓 App 的 PerfWatch.java 传上来的 jsonl）：<数据根>/perf-log/<属主>/<设备>/<日期>.jsonl。
// 手机带着「从第几个字节起」来传，这里就写在那个位置：同一块传两遍还是同一份，不会重复。
import path from 'node:path';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, rmdirSync, statSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DATA_ROOT } from '../paths.mjs';

export const PERF_DIR = path.join(DATA_ROOT, 'perf-log');
// 前台连着用满 24 小时约 10 MB
const KEEP_DAYS = 30, MAX_DAY_BYTES = 12 << 20, MAX_DEVICES = 20, MAX_OWNER_BYTES = 200 << 20;
export const DAY_RE = /^\d{4}-\d\d-\d\d$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{6,64}$/;

/** 属主的目录名：主机管理员是 admin，其余一律取摘要——按「能当文件名的原样、不能的转码」来分，两个人可能撞到同一个目录 */
const ownerDir = (key) => (key === 'admin' ? 'admin' : 'o-' + createHash('sha256').update(String(key)).digest('hex').slice(0, 40));

export function createPerfStore({ dir = PERF_DIR, now = Date.now } = {}) {
  const home = (owner) => path.join(dir, ownerDir(owner));
  const days = (d) => { try { return readdirSync(d).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort(); } catch { return []; } };
  const sizeOf = (f) => { try { return statSync(f).size; } catch { return 0; } };

  /** 这个人所有手机一起清：过期的、超出总量的（从最老的起），连同清空了的手机目录 */
  function prune(h) {
    const limit = new Date(now() - KEEP_DAYS * 86400_000).toISOString().slice(0, 10);
    let ids = [];
    try { ids = readdirSync(h).filter((id) => DEVICE_RE.test(id)); } catch { return; }
    const all = ids.flatMap((id) => days(path.join(h, id)).map((f) => ({ f: path.join(h, id, f), day: f.slice(0, 10) }))).sort((a, b) => (a.day < b.day ? 1 : -1));
    let total = 0;
    for (const x of all) { total += sizeOf(x.f); if (x.day < limit || total > MAX_OWNER_BYTES) rmSync(x.f, { force: true }); }
    for (const id of ids) if (!days(path.join(h, id)).length) { try { rmdirSync(path.join(h, id)); } catch { /* 里面还有别的东西 */ } }
  }

  /** 所有人的都清一遍：不再上传的人，自己那边不会触发清理 */
  function pruneAll() {
    let l = [];
    try { l = readdirSync(dir); } catch { return; }
    for (const o of l) { prune(path.join(dir, o)); try { rmdirSync(path.join(dir, o)); } catch { /* 还有记录 */ } }
  }

  /** 写一块。回 { size } 或 { error, status, size }：409 = 位置对不上，手机从 size 接着传 */
  function write({ owner, device, day, at, data }) {
    if (!DEVICE_RE.test(device || '') || !DAY_RE.test(day || '') || !Number.isSafeInteger(at) || at < 0) return { error: 'bad args', status: 400 };
    // 手机的日期和这里差出两天以上：时钟不对，或者有人乱传，收下只会让清理规则失灵
    if (Date.parse(day) > now() + 2 * 86400_000 || Date.parse(day) < now() - KEEP_DAYS * 86400_000) return { error: 'day out of range', status: 422 };
    const h = home(owner), d = path.join(h, device), f = path.join(d, `${day}.jsonl`);
    const size = sizeOf(f);
    if (at > size) return { error: 'gap', status: 409, size };
    if (at + data.length > MAX_DAY_BYTES) return { error: 'too large', status: 413, size };
    if (!size) pruneAll();   // 每台手机每天只有一次
    if (!existsSync(d)) {
      if (existsSync(h) && readdirSync(h).length >= MAX_DEVICES) return { error: 'too many devices', status: 429 };
      mkdirSync(d, { recursive: true });
    }
    const fd = openSync(f, existsSync(f) ? 'r+' : 'w');
    try { for (let off = 0; off < data.length;) off += writeSync(fd, data, off, data.length - off, at + off); } finally { closeSync(fd); }
    return { size: Math.max(size, at + data.length) };
  }

  /** 这个人的手机：[{ device, days: [{ day, bytes }], at }]，最近有记录的在前 */
  function list(owner) {
    let ids = [];
    try { ids = readdirSync(home(owner)); } catch { /* 还没有 */ }
    return ids.filter((id) => DEVICE_RE.test(id)).map((device) => {
      const d = path.join(home(owner), device), fs = days(d);
      return { device, dir: d, days: fs.map((f) => ({ day: f.slice(0, 10), bytes: sizeOf(path.join(d, f)) })), at: fs.length ? statSync(path.join(d, fs.at(-1))).mtimeMs : 0 };
    }).filter((x) => x.days.length).sort((a, b) => b.at - a.at);
  }

  /** 这几天的文件，按时间先后 */
  const filesOf = (owner, device, wanted) => wanted.map((day) => path.join(home(owner), device, `${day}.jsonl`));

  return { write, list, filesOf, pruneAll };
}
let one = null;
export const perfStore = () => (one ||= createPerfStore());
