import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { allRollouts } from '../pool/homes.mjs';
import { joinsPrevious } from '../agents/codex/continue-text.mjs';

// 只读会话界面可见的完成事件。原始请求、模型推理和工具描述均不进索引。
const textOf = (items) => (Array.isArray(items) ? items : []).map(x => x?.text || '').join('\n').trim();
const testCommand = /(?:^|\s)(?:pytest|vitest|jest|mocha|go test|cargo test|gradlew?\S* test|(?:npm|pnpm|yarn|bun)(?: run)? test|node\b.*? --test|python\S* -m (?:pytest|unittest))\b/i;

function collect(turn, item, add) {
  const id = item.id;
  switch (item.type) {
    case 'UserMessage': {
      const text = textOf(item.content);
      if (turn.user === undefined) turn.user = text;
      else add({ kind: 'user', id, text });
      break;
    }
    case 'AgentMessage':
      add({ kind: 'assistant', id, text: textOf(item.content) });
      break;
    case 'CommandExecution': {
      const cmd = Array.isArray(item.command) ? item.command.join(' ') : String(item.command || '');
      const test = testCommand.test(cmd);
      add({ kind: 'tool', id, text: cmd + '\n' + (item.aggregated_output || ''), ...(test ? { test: cmd, exit: item.exit_code } : {}) });
      break;
    }
    case 'DynamicToolCall':
    case 'McpToolCall':
      add({ kind: 'tool', id, text: [item.namespace || item.server, item.tool, JSON.stringify(item.arguments), textOf(item.content_items || item.result?.content)].filter(Boolean).join('\n') });
      break;
    case 'FileChange':
      if (item.status !== 'completed') break;
      for (const [file, ch] of Object.entries(item.changes || {})) {
        const diff = ch.unified_diff ?? ch.content ?? '';
        add({ kind: 'code', file, id, type: ch.type, text: file + '\n' + diff });
      }
      break;
    case 'Extension':
      if (item.query) add({ kind: 'tool', id, text: String(item.query) });
      break;
  }
}

// 截图或视频可能令一行超过数百 MB。按字节流跳过超大行，不能用 readline 拼成一个字符串。
async function* records(file, result) {
  const input = createReadStream(file, { highWaterMark: 256 * 1024 });
  const stream = file.endsWith('.zst') ? input.pipe(zlib.createZstdDecompress()) : input;
  if (input !== stream) input.on('error', e => stream.destroy(e));
  let parts = [], size = 0;
  try {
    for await (const buf of stream) {
      let start = 0;
      while (start < buf.length) {
        const end = buf.indexOf(10, start);
        const part = buf.subarray(start, end < 0 ? buf.length : end);
        size += part.length;
        if (size <= 4 * 1024 * 1024) parts.push(part);
        else result.partial = true;
        if (end < 0) break;
        if (size && size <= 4 * 1024 * 1024) {
          const line = parts.length === 1 ? parts[0] : Buffer.concat(parts);
          if (/"type"\s*:\s*"(event_msg|turn_context)"/.test(line.toString('utf8', 0, 180))) {
            try { yield JSON.parse(line); } catch { result.partial = true; }
          }
        }
        start = end + 1;
        parts = []; size = 0;
      }
    }
  } finally { input.destroy(); }
}

export async function readRollout(file, sid) {
  const turns = new Map();
  const result = { turns, partial: false, size: 0 };
  for await (const { type, payload: p, timestamp } of records(file, result)) {
    if (!p || (p.thread_id && p.thread_id !== sid)) continue;
    if (type === 'event_msg' && p.type === 'thread_rolled_back') {
      for (const key of [...turns.keys()].slice(-Number(p.num_turns || 0))) turns.delete(key);
      continue;
    }
    if (!p.turn_id) continue;
    const turn = turns.get(p.turn_id) || { turnId: p.turn_id, entries: [], at: Date.parse(timestamp) || 0 };
    turns.set(p.turn_id, turn);
    if (type === 'turn_context') turn.model = p.model;
    if (p.type === 'task_complete' || p.type === 'turn_aborted') turn.at = Date.parse(timestamp) || turn.at;
    if (p.type !== 'item_completed' || !p.item) continue;
    collect(turn, p.item, entry => {
      if (!entry.text) return;
      if (entry.text.length > 512000 || result.size + entry.text.length > 12000000) {
        result.partial = true;
        entry.text = entry.text.slice(0, Math.max(0, Math.min(512000, 12000000 - result.size)));
      }
      if (!entry.text) return;
      result.size += entry.text.length;
      turn.entries.push(entry);
    });
  }
  // 提问的答复、没跑成接着跑的：和前一轮是同一轮，侧车里也只有一条
  let prev = null;
  for (const [id, turn] of turns) {
    if (prev && joinsPrevious(turn.user)) { prev.entries.push(...turn.entries); prev.at = turn.at; turns.delete(id); } else prev = turn;
  }
  return result;
}

// 缓存只在进程内，索引命中前仍由调用方核对身份、所属号和侧车。迁移后路径随账号变化。
const cache = new Map(), pending = new Map();
let size = 0;
export async function eventsFor(home, sid, directories = new Map()) {
  if (!home || !/^[a-f0-9-]{36}$/i.test(sid)) return null;
  if (!directories.has(home)) {
    const byId = new Map();
    for (const candidate of allRollouts(path.join(home,'sessions'))) {
      const id = candidate.match(/([0-9a-f-]{36})\.jsonl(?:\.zst)?$/i)?.[1];
      if (id && (!byId.has(id) || candidate.endsWith('.jsonl'))) byId.set(id,candidate);
    }
    directories.set(home,byId);
  }
  const file = directories.get(home).get(sid);
  if (!file) return null;
  const st = await stat(file);
  const key = [file, st.mtimeMs, st.size].join('|');
  if (cache.has(key)) return cache.get(key);
  if (!pending.has(key)) pending.set(key, readRollout(file, sid).then(r => {
    cache.set(key, r);
    size += r.size;
    while (size > 36000000 || cache.size > 256) {
      const first = cache.keys().next().value;
      size -= cache.get(first).size;
      cache.delete(first);
    }
    return r;
  }).finally(() => pending.delete(key)));
  return pending.get(key);
}
