// Claude：<配置目录>/projects/<项目>/*.jsonl 与子代理 <会话>/subagents/agent-*.jsonl（找文件同 code-stats.mjs）。
//
// 口径与 GET /api/claude/code-stats 一致（两边的同期合计应对得上）：
// - 一次回复在转录里按内容块拆成几行、每行带同一份 usage：按 message.id 去重、各字段取最大，记在第一行的那个小时；
// - input_tokens 只是未命中缓存的那截，缓存读 / 写在 cache_read_input_tokens / cache_creation_input_tokens，三者之和 = 整段提示；
// - output_tokens 已含思考；
// - <synthetic>（CLI 自己补的假回复）不算；主转录里的旁支（isSidechain）行不算，子代理文件里的照算；
// - 会话：主转录在第一条回复的那个小时计 1；子代理文件只算 token 不算会话。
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
  summarize: (file, cand, state) => summarizeClaude(file, cand.sub, state),
};

export const claudeDesc = (ctx) => ({ configDir: claudeConfigDirFor(ctx) });

export async function summarizeClaude(file, sub, state) {
  const data = state?.data || {};
  const replies = new Map(data.replies);   // message.id → { hour, model, u: [in, cr, cw, out] | null }
  const book = cellBook();
  const addReply = (hour, model, u) => {
    book.add(hour, model, u ? u[0] : 0, u ? u[1] : 0, u ? u[2] : 0, u ? u[3] : 0, 1);
    book.start(hour, model);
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
    const id = msg?.id;
    if (id == null) { (data.anonymous ??= []).push({ hour, model, u }); return; }
    const seen = replies.get(id);
    if (!seen) { replies.set(id, { hour, model, u }); return; }
    if (!u) return;
    if (!seen.u) { seen.u = u; return; }
    for (let i = 0; i < 4; i++) if (u[i] > seen.u[i]) seen.u[i] = u[i];
  };
  if (state) await readTail(file, state, visit);
  else await forEachLine(file, visit);
  data.replies = [...replies];
  for (const r of data.anonymous || []) addReply(r.hour, r.model, r.u);
  for (const r of replies.values()) addReply(r.hour, r.model, r.u);
  return book.done();
}
