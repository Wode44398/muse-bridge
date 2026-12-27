// Antigravity（agy）：<agy 数据目录>/brain/<会话 id>/.system_generated/logs/transcript(_full).jsonl。
// 数据目录由 agy 扩展经 usage 钩子给：管理员 = CLI 与桌面版两份（~/.gemini/antigravity-cli、antigravity），成员 = 自己的租户目录。
//
// 口径（对本机 1220 个会话目录逐个核过）：
// - transcript.jsonl 与 transcript_full.jsonl 是同一串步骤的两种详略（用量字段逐步一致），只读一份：有简版读简版（小），否则读全版；
// - 每次模型调用一步：PLANNER_RESPONSE（规划回复）与 CHECKPOINT（压缩摘要），带 input_tokens / cache_read_tokens / output_tokens / created_at；
//   同一步偶尔原样写两行（step_index、时间、用量全同），按这几样去重；同一 step_index 时间不同的是重试，各算一次；
// - input_tokens 不含缓存命中（缓存读常常比它大好几倍）：直接当未缓存输入，三者里没有缓存写；output_tokens 当输出（agy 不单报思考）；
// - 老版本 agy 的步骤不带 model：沿用同一文件里前后最近一步的模型；整份都没有就去 agy 自己的会话库
//   <数据目录>/conversations/<id>.db 的 gen_metadata（每次生成一行，模型在 protobuf 第 19 号字段）取出现最多的那个；
//   库也读不到（没有 node:sqlite、库没了）才留空，交给列表阶段按 bridge 的会话侧车（sessions-meta.json 的 config.model）兜底，
//   子代理再退到父会话的；
// - 会话：别的会话 .system_generated/subagents/<id>.json 登记过的 id 是子代理，只算 token；其余在第一步的小时计 1。
// 同一个会话 id 出现在两个数据目录里时只读 mtime 新的那份。
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mapLimited } from '../code-stats.mjs';
import { readTail } from './tail.mjs';
import { forEachLine } from '../jsonl-lines.mjs';
import { cellBook, hourOf, nonNeg } from './cells.mjs';

const ID_RE = /^[0-9a-f-]{8,64}$/i;
const STEP_TYPES = new Set(['PLANNER_RESPONSE', 'CHECKPOINT']);

async function statFile(file) {
  try { const st = await stat(file); return st.isFile() && st.size > 0 ? st : null; } catch { return null; }
}

export const agySource = {
  id: 'agy',
  version: 1,
  async list(desc) {
    const parentOf = new Map();
    const best = new Map();
    for (const dataDir of desc.dataDirs || []) {
      const brain = path.join(dataDir, 'brain');
      let ids;
      try { ids = (await readdir(brain, { withFileTypes: true })).filter((e) => e.isDirectory() && ID_RE.test(e.name)).map((e) => e.name); } catch { continue; }
      await mapLimited(ids, 16, async (id) => {
        const sys = path.join(brain, id, '.system_generated');
        try {
          for (const n of await readdir(path.join(sys, 'subagents'))) if (n.endsWith('.json')) parentOf.set(n.slice(0, -5), id);
        } catch {}
        const logs = path.join(sys, 'logs');
        let file = path.join(logs, 'transcript.jsonl');
        let st = await statFile(file);
        if (!st) { file = path.join(logs, 'transcript_full.jsonl'); st = await statFile(file); }
        if (!st) return;
        const cur = best.get(id);
        if (!cur || st.mtimeMs > cur.st.mtimeMs) best.set(id, { file, st, id });
      });
    }
    const models = desc.models || {};
    const hintOf = (id) => {
      for (let cur = id, hops = 0; cur && hops < 8; cur = parentOf.get(cur), hops++) if (models[cur]) return String(models[cur]);
      return null;
    };
    return [...best.values()].map((c) => ({ ...c, sub: parentOf.has(c.id), model: hintOf(c.id), noDb: desc.noDb === true }));
  },
  summarize: (file, cand, state) => summarizeAgy(file, state, cand.side && ((model, ms) => cand.side(cand.id, model, ms)), cand.noDb),
};

// side(型号, 毫秒)：见 claude.mjs（会话 id 已经定好）。noDb = 不去翻会话库：进沙箱的成员，库在他写得到的目录里，不在服务进程里打开
export async function summarizeAgy(file, state, side = null, noDb = false) {
  const steps = state?.data.steps || [];
  const seen = new Set(state?.data.seen);
  const visit = (text) => {
    if (!text.includes('"PLANNER_RESPONSE"') && !text.includes('"CHECKPOINT"')) return;
    let r;
    try { r = JSON.parse(text); } catch { return; }
    if (!r || !STEP_TYPES.has(r.type)) return;
    const input = nonNeg(r.input_tokens), cacheRead = nonNeg(r.cache_read_tokens), output = nonNeg(r.output_tokens);
    const model = r.model ? String(r.model) : null;
    if (!input && !cacheRead && !output) { if (model) steps.push({ model, hour: null }); return; }
    const hour = hourOf(r.created_at);
    if (hour == null) return;
    const key = `${r.step_index}|${r.created_at}|${input}|${cacheRead}|${output}`;
    if (seen.has(key)) return;
    seen.add(key);
    const o = side ? side('', Date.parse(r.created_at)) : '';
    steps.push({ hour, model, input, cacheRead, output, ...(o ? { o } : {}) });
  };
  if (state) {
    await readTail(file, state, visit);
    state.data = { steps: steps.map(s => ({ ...s })), seen: [...seen] };
  } else await forEachLine(file, visit);
  // 没写模型的步骤：先找前面最近的，再找后面最近的
  let last = null;
  for (const s of steps) { if (s.model) last = s.model; else s.model = last; }
  last = null;
  for (let i = steps.length - 1; i >= 0; i--) { const s = steps[i]; if (s.model) last = s.model; else s.model = last; }
  if (!noDb && steps.some((s) => s.hour != null && !s.model)) {
    const m = conversationModel(file);
    if (m) for (const s of steps) s.model = m;
  }
  const book = cellBook();
  for (const s of steps) {
    if (s.hour == null) continue;
    book.add(s.hour, s.model, s.input, s.cacheRead, 0, s.output, 1, s.o);
    book.start(s.hour, s.model, s.o);
  }
  return book.done();
}

// ── 会话库兜底（只读打开、读完即关，不占 agy 的锁）──
let sqliteMod;
function openReadOnly(file) {
  if (sqliteMod === undefined) {
    try { sqliteMod = createRequire(import.meta.url)('node:sqlite'); } catch { sqliteMod = null; }
  }
  if (!sqliteMod?.DatabaseSync || !existsSync(file)) return null;
  return new sqliteMod.DatabaseSync(file, { readOnly: true });
}

// 一次生成的元数据里模型 id 的位置：字段 19、长度前缀（tag 0x9a 0x01 + 一字节长度）
function modelField(buf) {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] !== 0x9a || buf[i + 1] !== 0x01) continue;
    const len = buf[i + 2];
    if (len < 3 || len > 100 || i + 3 + len > buf.length) continue;
    const s = buf.subarray(i + 3, i + 3 + len).toString('latin1');
    if (/^[A-Za-z0-9][\w.\/-]+$/.test(s)) return s;
  }
  return null;
}

// 转录 <数据目录>/brain/<id>/.system_generated/logs/x.jsonl → <数据目录>/conversations/<id>.db 里出现最多的模型
export function conversationModel(transcriptFile) {
  const brainDir = path.dirname(path.dirname(path.dirname(transcriptFile)));
  const dbFile = path.join(path.dirname(path.dirname(brainDir)), 'conversations', path.basename(brainDir) + '.db');
  let db = null;
  try {
    db = openReadOnly(dbFile);
    if (!db) return null;
    const count = new Map();
    for (const r of db.prepare('SELECT data FROM gen_metadata').all()) {
      const m = r?.data ? modelField(Buffer.from(r.data)) : null;
      if (m) count.set(m, (count.get(m) || 0) + 1);
    }
    let best = null, n = 0;
    for (const [m, c] of count) if (c > n) { best = m; n = c; }
    return best;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}
