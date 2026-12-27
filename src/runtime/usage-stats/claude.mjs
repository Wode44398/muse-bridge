// Claude：<配置目录>/projects/<项目>/*.jsonl 与子代理 <会话>/subagents/agent-*.jsonl（找文件同 code-stats.mjs）。
//
// 口径与 GET /api/claude/code-stats 一致（两边的同期合计应对得上）：
// - 一次回复在转录里按内容块拆成几行、每行带同一份 usage：按 message.id 去重、各字段取最大，记在第一行的那个小时；
// - input_tokens 只是未命中缓存的那截，缓存读 / 写在 cache_read_input_tokens / cache_creation_input_tokens，三者之和 = 整段提示；
// - output_tokens 已含思考；
// - <synthetic>（CLI 自己补的假回复）不算；主转录里的旁支（isSidechain）行不算，子代理文件里的照算；
// - 会话：主转录在第一条回复的那个小时计 1；子代理文件只算 token 不算会话。
import path from 'node:path';
import { claudeConfigDirFor, findTranscripts, isSubagentPath } from '../code-stats.mjs';
import { readTail } from './tail.mjs';
import { forEachLine } from '../jsonl-lines.mjs';
import { cellBook, hourOf, nonNeg } from './cells.mjs';

const SYNTHETIC_MODEL = '<synthetic>';

export const claudeSource = {
  id: 'claude',
  version: 1,
  async list(desc) {
    const files = await findTranscripts(desc.configDir);
    return files.map((file) => ({ file, sub: isSubagentPath(file) }));
  },
  summarize: (file, cand, state) => summarizeClaude(file, cand.sub, state, cand.side),
};

export const claudeDesc = (ctx) => ({ configDir: claudeConfigDirFor(ctx) });

// 会话 id：主转录是文件名，子代理的在 <会话>/subagents/ 上面那一层
const sessionOf = (file, sub) => (sub ? path.basename(file.slice(0, file.lastIndexOf(path.sep + 'subagents' + path.sep))) : path.basename(file, '.jsonl'));

// side(会话, 型号, 毫秒) → 's' | 'o' | ''：这条花的是谁的（只有成员才给；型号只在子代理里有用，主线程按会话分段认）
export async function summarizeClaude(file, sub, state, side = null) {
  const data = state?.data || {};
  const replies = new Map(data.replies);   // message.id → { hour, model, u: [in, cr, cw, out] | null, o?: 谁的 }
  const sid = side ? sessionOf(file, sub) : '';
  const book = cellBook();
  const addReply = ({ hour, model, u, o = '' }) => {
    book.add(hour, model, u ? u[0] : 0, u ? u[1] : 0, u ? u[2] : 0, u ? u[3] : 0, 1, o);
    book.start(hour, model, o);
  };
  // 大部分行是工具结果、用户消息：不带 "assistant" 的行连 JSON.parse 都省掉（几 GB 转录的大头开销）
  const visit = (text) => {
    if (!text.includes('"assistant"')) return;
    let rec;
    try { rec = JSON.parse(text); } catch { return; }
    if (!rec || rec.type !== 'assistant' || rec.userType === 'ant') return;
    if (!sub && rec.isSidechain) return;
    const hour = hourOf(rec.timestamp);
    if (hour == null) return;
    const msg = rec.message;
    const model = String(msg?.model ?? 'unknown');
    if (model === SYNTHETIC_MODEL) return;
    const usage = msg?.usage;
    const u = usage ? [
      nonNeg(usage.input_tokens), nonNeg(usage.cache_read_input_tokens),
      nonNeg(usage.cache_creation_input_tokens), nonNeg(usage.output_tokens),
    ] : null;
    const o = side ? side(sid, sub ? model : '', Date.parse(rec.timestamp)) : '';
    const row = { hour, model, u, ...(o ? { o } : {}) };
    const id = msg?.id;
    if (id == null) { (data.anonymous ??= []).push(row); return; }
    const seen = replies.get(id);
    if (!seen) { replies.set(id, row); return; }
    if (!u) return;
    if (!seen.u) { seen.u = u; return; }
    for (let i = 0; i < 4; i++) if (u[i] > seen.u[i]) seen.u[i] = u[i];
  };
  if (state) await readTail(file, state, visit);
  else await forEachLine(file, visit);
  data.replies = [...replies];
  for (const r of data.anonymous || []) addReply(r);
  for (const r of replies.values()) addReply(r);
  return book.done();
}
