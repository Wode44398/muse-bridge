// 执行者单实例锁。锁文件里记 PID 和进程创建时间：Windows 会复用 PID，只看 PID 活着会把别人的进程当成上一个执行者。
import { openSync, writeSync, closeSync, readFileSync, unlinkSync, statSync } from 'node:fs';

// 锁里没记创建时间（当时没查到）：只能看时间，超过执行者寿命还在就当陈旧
const NO_START_TIME_STALE_MS = 12 * 3600e3;
// 锁文件刚建、内容还没写进去的窗口：这么短的时间内读到空当成正在写，不当陈旧
const BEING_WRITTEN_MS = 10000;

// info：锁文件内容；seen：现在去看那个 PID 看到的 { alive, startTime }
export function lockIsStale(info, seen, now = Date.now()) {
  if (!info || !Number(info.pid)) return true;
  if (!seen.alive) return true;
  if (!info.startTime) return !info.since || now - new Date(info.since).getTime() > NO_START_TIME_STALE_MS;
  // 活着但读不到它现在的创建时间（权限、查询失败）：宁可当它还在，别抢
  if (!seen.startTime) return false;
  return Math.abs(new Date(info.startTime).getTime() - new Date(seen.startTime).getTime()) > 1500;
}

const readRaw = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const parse = (raw) => { try { return JSON.parse(raw); } catch { return null; } };
const ageMs = (file, now) => { try { return now - statSync(file).mtimeMs; } catch { return Infinity; } };
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function createExclusive(file, obj) {
  let fd;
  try { fd = openSync(file, 'wx'); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  try { writeSync(fd, JSON.stringify(obj)); } finally { closeSync(fd); }
  return true;
}

// proc：{ pid, startTime(pid) → ISO 串或 null, alive(pid) → bool }，测试里换成假的
export function createLock(file, proc, { now = () => new Date() } = {}) {
  const takeover = file + '.takeover';
  const self = () => ({ pid: proc.pid, startTime: proc.startTime(proc.pid), since: now().toISOString() });
  const observe = (info) => {
    const alive = !!info && proc.alive(Number(info.pid));
    return { alive, startTime: alive ? proc.startTime(Number(info.pid)) : null };
  };
  let mine = null;

  function holder() {
    const info = parse(readRaw(file));
    if (!info) return null;
    return lockIsStale(info, observe(info), now().getTime()) ? null : info;
  }

  function acquire() {
    const me = self();
    for (let i = 0; i < 8; i++) {
      if (createExclusive(file, me)) { mine = me; return { ok: true }; }
      const raw = readRaw(file);
      if (raw === null) continue;          // 刚被放掉，再抢一次
      const info = parse(raw);
      if (!info && ageMs(file, now().getTime()) < BEING_WRITTEN_MS) { pause(100); continue; }
      if (info && !lockIsStale(info, observe(info), now().getTime())) return { ok: false, holder: info };
      // 陈旧锁只能由拿到「接管」小锁的那一个删：两个执行者同时看到陈旧锁、各删一次，会把对方刚建的新锁删掉
      if (!createExclusive(takeover, me)) {
        if (ageMs(takeover, now().getTime()) > 30000) { try { unlinkSync(takeover); } catch {} }
        pause(100);
        continue;
      }
      try {
        // 删之前再读一次原文：和刚才判成陈旧的那份逐字一样才删
        if (readRaw(file) === raw) { try { unlinkSync(file); } catch {} }
      } finally { try { unlinkSync(takeover); } catch {} }
    }
    return { ok: false, holder: parse(readRaw(file)) };
  }

  function release() {
    if (!mine) return;
    const info = parse(readRaw(file));
    if (info && Number(info.pid) === Number(mine.pid) && info.startTime === mine.startTime) { try { unlinkSync(file); } catch {} }
    mine = null;
  }

  return { acquire, release, holder, file };
}
