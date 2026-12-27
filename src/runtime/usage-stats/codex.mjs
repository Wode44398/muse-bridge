// Codex：各 CODEX_HOME（本机号、号池各号、hub、删号留下的 orphans）下 sessions/ 与 archived_sessions/ 里的
// rollout-*.jsonl（旧的被 Codex 压成 .jsonl.zst）。目录由 Codex 扩展经注册表的 usage 钩子给（核心不认号池）。
//
// 去重与口径（对本机 142 份真实 rollout 逐份核过）：
// - 跨号迁移会按文件名把 rollout 复制到另一个 home（pool/migrate.mjs），同名只读 mtime 最新的那份（它是超集）；
// - 新版 CLI 每次模型回复写一行 token_usage_record（带 response_id，按它去重；只认 thread_id 是本线程的）；
//   压缩摘要那次请求只有这种记录，token_count 事件里没有；
// - 老版本只有 event_msg/token_count：info.last_token_usage 是这一次请求，但同一次请求常连发两条（total 不变）；
//   规则：两条 token_count 之间出现过 token_usage_record 的，这条由记录代表、不再算；total_token_usage 没变的是重复，不算；
// - 分叉出来的子线程（session_meta.forked_from_id）开头会把父线程的历史连同 token_count 原样抄一遍，时间戳都挤在
//   建线程那一刻：建线程 2 秒内、且还没有 token_usage_record 时的 token_count 当抄来的，不算；
// - OpenAI 的 input_tokens 含缓存命中（cached_input_tokens）与缓存写入（cache_write_input_tokens，实测恒 0），减掉才是未缓存输入；
//   output_tokens 已含 reasoning_output_tokens（total_tokens = input + output）；万一某条 total 里另算了推理，就把推理并进输出；
// - 模型取这条之前最近的 turn_context.model；
// - 会话：session_meta.source 是 { subagent: … }（子线程、guardian 审查）的不算，其余在第一条用量的小时计 1。
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { readTail } from './tail.mjs';
import { forEachLine, forEachLineZstd } from '../jsonl-lines.mjs';
import { cellBook, hourOf, nonNeg } from './cells.mjs';

const ROLLOUT_RE = /^rollout-.+\.jsonl(\.zst)?$/;
const FORK_REPLAY_MS = 2000;
const WANT = ['"token_usage_record"', '"token_count"', '"turn_context"', '"session_meta"'];

export const codexSource = {
  id: 'codex',
  version: 1,
  async list(desc) {
    const found = [];
    const walk = async (dir, depth) => {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 4) await walk(p, depth + 1);
        else if (e.isFile() && ROLLOUT_RE.test(e.name)) found.push(p);
      }
    };
    for (const root of desc.roots || []) {
      await walk(path.join(root, 'sessions'), 0);
      await walk(path.join(root, 'archived_sessions'), 0);
    }
    // 同名（含压缩与否）只留 mtime 最新的
    const best = new Map();
    for (const file of found) {
      let st;
      try { st = await stat(file); } catch { continue; }
      const key = path.basename(file).replace(/\.zst$/, '');
      const cur = best.get(key);
      if (!cur || st.mtimeMs > cur.st.mtimeMs) best.set(key, { file, st });
    }
    return [...best.values()];
  },
  summarize: (file, cand, state) => summarizeCodex(file, state, cand.side),
};

const isSubagentSource = (src) => !!src && typeof src === 'object' && 'subagent' in src;

// 一次请求的用量 → [未缓存输入, 缓存读, 缓存写, 输出]
function convert(u) {
  const input = nonNeg(u?.input_tokens);
  const cached = nonNeg(u?.cached_input_tokens);
  const cacheWrite = nonNeg(u?.cache_write_input_tokens);
  let output = nonNeg(u?.output_tokens);
  const reasoning = nonNeg(u?.reasoning_output_tokens);
  if (reasoning && nonNeg(u?.total_tokens) === input + output + reasoning) output += reasoning;
  return [Math.max(0, input - cached - cacheWrite), cached, cacheWrite, output];
}
const isZero = (u) => !nonNeg(u?.input_tokens) && !nonNeg(u?.output_tokens);

// side(会话, 型号, 毫秒)：见 claude.mjs
export async function summarizeCodex(file, state, side = null) {
  const data = state?.data || {};
  const book = cellBook();
  for (const c of data.sum?.c || []) book.add(...c);
  if (data.sum?.s) book.start(...data.sum.s);
  let { ownId = null, sub = false, forked = false, metaMs = null, model = null,
    recordSinceCount = false, sawRecord = false, prevTotal = null } = data;
  const turnModel = new Map(data.turnModel);
  const responses = new Set(data.responses);
  const add = (hour, m, u, at) => {
    const [i, cr, cw, o] = convert(u);
    const who = side && ownId ? side(ownId, '', Date.parse(at)) : '';
    book.add(hour, m, i, cr, cw, o, 1, who);
    if (!sub) book.start(hour, m, who);
  };
  const reader = file.endsWith('.zst') ? forEachLineZstd : forEachLine;
  const visit = (text) => {
    if (!WANT.some((w) => text.includes(w))) return;
    let r;
    try { r = JSON.parse(text); } catch { return; }
    const p = r?.payload;
    if (!p || typeof p !== 'object') return;
    if (r.type === 'session_meta') {
      // 分叉线程里会再抄一份父线程的 session_meta：只认第一份（本线程）
      if (ownId) return;
      ownId = p.id || p.session_id || null;
      sub = isSubagentSource(p.source);
      forked = !!p.forked_from_id;
      metaMs = Date.parse(p.timestamp || r.timestamp);
      return;
    }
    if (r.type === 'turn_context') {
      if (p.model) { model = String(p.model); if (p.turn_id) turnModel.set(p.turn_id, model); }
      return;
    }
    if (r.type === 'token_usage_record') {
      if (ownId && p.thread_id && p.thread_id !== ownId) return;
      if (p.response_id) { if (responses.has(p.response_id)) return; responses.add(p.response_id); }
      recordSinceCount = true;
      sawRecord = true;
      const hour = hourOf(r.timestamp);
      if (hour == null || !p.usage) return;
      add(hour, (p.turn_id && turnModel.get(p.turn_id)) || model || 'unknown', p.usage, r.timestamp);
      return;
    }
    if (r.type === 'event_msg' && p.type === 'token_count') {
      const info = p.info;
      if (!info) return;
      const total = nonNeg(info.total_token_usage?.total_tokens);
      const covered = recordSinceCount;
      recordSinceCount = false;
      const changed = prevTotal === null || total !== prevTotal;
      prevTotal = total;
      if (covered || !changed || isZero(info.last_token_usage)) return;
      const ms = Date.parse(r.timestamp);
      if (forked && !sawRecord && ms - metaMs < FORK_REPLAY_MS) return;
      const hour = hourOf(ms);
      if (hour == null) return;
      add(hour, model || 'unknown', info.last_token_usage, r.timestamp);
    }
  };
  if (state) await readTail(file, state, visit);
  else await reader(file, visit);
  const sum = book.done();
  if (state) state.data = { ownId, sub, forked, metaMs, model, recordSinceCount, sawRecord, prevTotal,
    turnModel: [...turnModel], responses: [...responses], sum };
  return sum;
}
