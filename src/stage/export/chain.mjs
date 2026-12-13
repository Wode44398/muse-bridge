// 读一份 CLI transcript，按主链挑出要导出的记录（文件顺序）。
// 规则与历史重建（routes/sessions/history-parse.mjs）一致：从最后一条 user / assistant 往回走 parentUuid 得到主链；
// 同一次回复（同 message.id）落在链外的其余 assistant 记录、以及链外那几条回填主链上工具调用的 tool_result，一并收回。
// 这里不 import history-parse：导出跑在本机正式数据上，那边的模块一载入就会碰数据根。

import fs from 'node:fs';

export function readRecords(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 写了一半的行 */ }
  }
  return out;
}

export function mainChain(records) {
  const byUuid = new Map();
  let leaf = null;
  for (const r of records) {
    if (r.isSidechain || !r.uuid) continue;
    byUuid.set(r.uuid, r);
    if (r.type === 'user' || r.type === 'assistant') leaf = r;
  }
  const inc = new Set();
  for (let r = leaf; r && !inc.has(r.uuid); r = r.parentUuid ? byUuid.get(r.parentUuid) : (r.logicalParentUuid ? byUuid.get(r.logicalParentUuid) : null)) inc.add(r.uuid);
  const replies = new Set();
  const toolUses = new Set();
  const out = [];
  for (const r of records) {
    if (r.isSidechain) continue;
    const ua = r.type === 'user' || r.type === 'assistant';
    if (!ua) { if (!r.parentUuid || inc.has(r.parentUuid) || !r.uuid) out.push(r); continue; }
    const content = r.message && Array.isArray(r.message.content) ? r.message.content : [];
    let take = inc.has(r.uuid);
    if (!take && r.type === 'assistant' && r.message && replies.has(r.message.id)) take = true;
    if (!take && r.type === 'user' && content.some((b) => b && b.type === 'tool_result' && toolUses.has(b.tool_use_id))) take = true;
    if (!take) continue;
    if (r.type === 'assistant' && r.message && r.message.id) replies.add(r.message.id);
    for (const b of content) if (b && b.type === 'tool_use' && b.id) toolUses.add(b.id);
    out.push(r);
  }
  return out;
}
