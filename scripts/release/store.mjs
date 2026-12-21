// 发版队列的状态目录（%TEMP%\bridge-release）：一条请求一个文件、一版一个文件、日志按版分开。
// 请求文件由登记方建、之后只由持锁的执行者改，所以不需要再给队列加锁；写入一律先写临时文件再改名，读的一方不会读到半截。
import { mkdirSync, writeFileSync, readFileSync, renameSync, readdirSync, appendFileSync, unlinkSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const pad = (n, w = 2) => String(n).padStart(w, '0');
export const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
export const localTime = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

export function writeJson(file, obj) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2));
  // 别的进程正好在读这个文件时，Windows 上改名会短暂报 EPERM / EBUSY
  for (let i = 0; ; i++) {
    try { renameSync(tmp, file); return; } catch (e) {
      if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { unlinkSync(tmp); } catch {} throw e; }
      sleepSync(50);
    }
  }
}

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

export function createStore(stateDir, { now = () => new Date() } = {}) {
  const dirs = { tickets: path.join(stateDir, 'tickets'), batches: path.join(stateDir, 'batches'), logs: path.join(stateDir, 'logs'), tmp: path.join(stateDir, 'tmp') };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const list = (dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dir, f))).filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));

  const executorLog = path.join(dirs.logs, 'executor.log');
  function log(line, batchId) {
    const l = `${localTime(now())} [${process.pid}] ${line}\n`;
    try { appendFileSync(executorLog, l); } catch {}
    if (batchId) { try { appendFileSync(path.join(dirs.logs, `${batchId}.log`), l); } catch {} }
  }

  return {
    dir: stateDir,
    dirs,
    lockFile: path.join(stateDir, 'executor.lock'),
    envFile: path.join(stateDir, 'executor-env.json'),
    executorLog,
    newId: (prefix) => `${prefix}${stamp(now())}-${randomBytes(2).toString('hex')}`,
    saveTicket: (t) => writeJson(path.join(dirs.tickets, `${t.id}.json`), t),
    getTicket: (id) => readJson(path.join(dirs.tickets, `${id}.json`)),
    listTickets: () => list(dirs.tickets),
    queued() { return list(dirs.tickets).filter((t) => t.state === 'queued'); },
    saveBatch(b) { b.updatedAt = now().toISOString(); writeJson(path.join(dirs.batches, `${b.id}.json`), b); },
    getBatch: (id) => (id ? readJson(path.join(dirs.batches, `${id}.json`)) : null),
    listBatches: () => list(dirs.batches),
    batchLog: (id) => path.join(dirs.logs, `${id}.log`),
    stepLog: (id, step) => path.join(dirs.logs, `${id}-${step}.log`),
    tmpFile: (name) => path.join(dirs.tmp, name),
    log,
    exists: (f) => existsSync(f),
  };
}

// 日志尾部（失败时给 status 看）：只取最后若干行，去掉空行
// 子进程有的按 UTF-8 写、有的按系统代码页（GBK）写：UTF-8 解出替换符就改按 GBK 解
export function tail(file, lines = 15) {
  let buf;
  try { buf = readFileSync(file); } catch { return ''; }
  let text = buf.toString('utf8');
  if (text.includes('\uFFFD')) { try { text = new TextDecoder('gbk').decode(buf); } catch {} }
  return text.split(/\r?\n/).filter((l) => l.trim()).slice(-lines).join('\n');
}
