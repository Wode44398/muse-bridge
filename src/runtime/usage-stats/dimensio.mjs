// dimensio：harness 每个会话一份记录 <会话目录>/<id>.json，里面的 usage 是用量账本（harness/server/usage-ledger.ts）：
// 厂商|型号|任务 → { input, output, cacheRead, cacheWrite, calls }，子 agent、工作流、压缩、记忆沉淀的请求都记进所属会话。
// 会话目录由 dimensio 扩展经 usage 钩子给（管理员实例的位置要按它的 .env / 数据目录推）。
//
// 时间：账本行原本不带时间。harness 现在给每行加了逐小时分桶 hours: { <UTC 纪元小时>: [input, output, cacheRead, cacheWrite, calls] }；
// 分桶之前记下的那部分（行合计减各桶之和）没有时间，落在会话 updatedAt 的那个小时（sources.dimensio 里报有多少次请求是这样估的）。
// 会话消息不带时间戳；traces/<id>.jsonl 的 usage 事件有时间但不带型号、超 4 MB 就轮转丢旧的，不拿来分摊。
//
// 口径：各适配器报的 input 都是整段提示——Anthropic 是 input_tokens + 缓存读 + 缓存写，OpenAI 兼容是 prompt_tokens（含 cached_tokens），
// Gemini 是 promptTokenCount（含 cachedContentTokenCount）——所以未缓存输入 = input − cacheRead − cacheWrite；
// output：OpenAI 兼容的 completion_tokens 含推理，Gemini 已把 thoughtsTokenCount 加进去，Anthropic 的 output_tokens 含思考。
// 会话：有用量的会话在最早一个分桶的小时计 1；带旧账的按 createdAt。
// 谁的：成员实例在每行记着 src（own = 他自己填的 Key，shared = 服务器提供的），以前的行没有。
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { cellBook, hourOf, nonNeg } from './cells.mjs';

const ID_FILE_RE = /^[A-Za-z0-9-]{1,64}\.json$/;
const MAX_RECORD_BYTES = 256 * 1024 * 1024;

export const dimensioSource = {
  id: 'dimensio',
  version: 1,
  async list(desc) {
    const dir = desc.sessionsDir;
    if (!dir) return [];
    let names;
    try { names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && ID_FILE_RE.test(e.name)).map((e) => e.name); } catch { return []; }
    const files = names.map(n => ({ file: path.join(dir, n) }));
    const pending = path.join(dir, '.usage-pending');
    try {
      for (const entry of await readdir(pending, { withFileTypes: true })) {
        if (entry.isFile() && ID_FILE_RE.test(entry.name))
          files.push({ file: path.join(pending, entry.name), receipt: true });
      }
    } catch { /* 没有待确认记录 */ }
    return files;
  },
  async summarize(file) {
    const st = await stat(file);
    if (st.size > MAX_RECORD_BYTES) return null;
    let rec;
    try { rec = JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
    return summarizeDimensioRecord(rec);
  },
};

const SIDE = Object.freeze({ own: 'o', shared: 's' });
const unCached = (input, cacheRead, cacheWrite) => Math.max(0, input - cacheRead - cacheWrite);

export function summarizeDimensioRecord(rec) {
  const ledger = rec && typeof rec === 'object' ? rec.usage : null;
  if (!ledger || typeof ledger !== 'object') return null;
  const book = cellBook();
  const fallbackHour = hourOf(rec.updatedAt) ?? hourOf(rec.createdAt);
  let approxCalls = 0;
  let firstMain = null, firstAny = null;
  for (const row of Object.values(ledger)) {
    if (!row || typeof row !== 'object' || typeof row.model !== 'string') continue;
    const model = row.model, side = SIDE[row.src] || '';
    const left = [nonNeg(row.input), nonNeg(row.output), nonNeg(row.cacheRead), nonNeg(row.cacheWrite), nonNeg(row.calls)];
    const hours = row.hours && typeof row.hours === 'object' ? row.hours : {};
    for (const [h, v] of Object.entries(hours)) {
      const hour = Number(h);
      if (!Number.isInteger(hour) || hour <= 0 || !Array.isArray(v)) continue;
      const b = [0, 1, 2, 3, 4].map((i) => nonNeg(v[i]));
      book.add(hour, model, unCached(b[0], b[2], b[3]), b[2], b[3], b[1], b[4], side);
      book.start(hour, model, side);
      for (let i = 0; i < 5; i++) left[i] = Math.max(0, left[i] - b[i]);
    }
    if ((left[0] || left[1] || left[4]) && fallbackHour != null) {
      book.add(fallbackHour, model, unCached(left[0], left[2], left[3]), left[2], left[3], left[1], left[4], side);
      approxCalls += left[4];
      if (row.task === 'main' && !firstMain) firstMain = model;
      if (!firstAny) firstAny = model;
    }
  }
  const sum = book.done();
  if (!sum) return null;
  // 有旧账（分桶之前的请求）时最早的分桶不是会话起点，按 createdAt
  if (approxCalls || !sum.s) {
    const h = hourOf(rec.createdAt) ?? fallbackHour;
    sum.s = h != null ? [h, sum.s && !approxCalls ? sum.s[1] : (firstMain || firstAny)] : sum.s;
  }
  if (approxCalls) sum.approx = approxCalls;
  return sum;
}
