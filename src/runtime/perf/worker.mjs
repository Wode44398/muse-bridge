// 报告在单独的线程里算：几十 MB 的记录解析要一两秒、几百 MB 内存，放在主线程上，所有人的对话都会跟着停。
import { readFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { analyze } from './report.mjs';
import { createSource } from './source.mjs';

const MAX_BYTES = 40 << 20, TIMEOUT_MS = 60_000;

/** 要看哪几天。给了时刻就按时刻挑（手机的日期和 UTC 最多差一天，两头各放宽一天），不受 days 限制；没给就是最近几天 @param {string[]} all */
export function pickDays(all, { days = 3, from, to } = {}) {
  if (from == null && to == null) return all.slice(-days);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10), DAY = 86400_000;
  return all.filter((d) => (from == null || d >= day(from - DAY)) && (to == null || d <= day(to + DAY)));
}

/** 一次最多读这么多，从最近的一天往回数；回实际读的几天在 files 里从第几个起 */
export function fit(files, max = MAX_BYTES, sizeOf = (f) => statSync(f).size) {
  let i = files.length, total = 0;
  while (i > 0) { total += sizeOf(files[i - 1]); if (total > max && i < files.length) break; i--; }
  return i;
}

if (!isMainThread && workerData?.perf) {
  const { files, options } = workerData.perf, from = fit(files);
  const source = createSource();
  parentPort.postMessage({ skipped: from, report: analyze(files.slice(from).map((f) => readFileSync(f, 'utf8')), { ...options, codeAt: source.codeAt }) });
}

let line = Promise.resolve();
/** 一次只算一份，后来的排队 @returns {Promise<{ skipped: number, report: any }>} */
export function runReport(files, options) {
  const job = line.then(() => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { perf: { files, options } }, resourceLimits: { maxOldGenerationSizeMb: 768 } });
    const t = setTimeout(() => { w.terminate(); reject(new Error('分析超时')); }, TIMEOUT_MS);
    w.once('message', resolve); w.once('error', reject);
    w.once('exit', () => { clearTimeout(t); reject(new Error('分析中断')); });   // 已经有结果的话，这一句不起作用
  }));
  line = job.catch(() => {});
  return job;
}
