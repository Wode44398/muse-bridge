import { stat, unlink } from 'node:fs/promises';
import { mapLimited } from '../code-stats.mjs';
import { moduleUsageSources } from '../../modules/registry.mjs';
import { legacySummaries } from './memo.mjs';
import { openLedger, sourceKey } from './ledger.mjs';
import { parseRecord } from './tail.mjs';
import { claudeSource, claudeDesc } from './claude.mjs';
import { codexSource } from './codex.mjs';
import { agySource } from './agy.mjs';
import { dimensioSource } from './dimensio.mjs';
import { studioSource } from './studio.mjs';
import { sourceReader } from '../member-accounts/sources.mjs';

export const sources = [claudeSource, codexSource, agySource, dimensioSource, studioSource];

export async function describe(ctx, hooks) {
  return { ...(hooks ?? await moduleUsageSources(ctx)), claude: claudeDesc(ctx) };
}
// 成员的每条记录花的是谁的（服主提供的 / 他自己的）；管理员没有这个区分，回 null
const sideFor = (ctx, agent) => { const of = ctx.kind === 'user' ? sourceReader(ctx) : null; return of && ((sid, model, ms) => of(agent, sid, model, ms)); };

// 一条会话可能被归档、迁号、压缩或回退。短副本不能抹掉已结算的请求。
function retain(previous, current) {
  if (!previous || previous.m) return current || previous;
  if (!current) return previous;
  const totals = sum => sum.c.reduce((n, r) => n + r[6], 0);
  return totals(previous) > totals(current) ? previous : current;
}

async function collect(src, desc, ledger, old, restrict, receipts, side) {
  const t = Date.now();
  let read = 0, bytes = 0, failed = 0;
  const cands = await src.list(desc);
  const visited = new Set();
  await mapLimited(cands, src.id === 'claude' ? 10 : 6, async cand => {
    if (restrict && !restrict(cand)) return;
    const id = sourceKey(src.id, cand.file);
    if (visited.has(id)) return;
    visited.add(id);
    if (side) cand.side = side;
    try {
      const st = cand.st ??= await stat(cand.file);
      if (!st.isFile()) return;
      const existing = ledger.docs.get(id);
      const saved = old?.[src.id + '.' + src.version + '|' + cand.file];
      const prev = existing || saved;
      const doc = { m: st.mtimeMs, s: st.size, v: src.version, sub: !!cand.sub, model: cand.model || prev?.model || null };
      if (prev && (!existing || prev.v === src.version) && prev.m === doc.m && prev.s === doc.s) {
        if (!existing || prev.sub !== doc.sub || prev.model !== doc.model)
          ledger.set(id, { ...doc, sum: prev.sum }, existing ? ledger.cursor(id) : null);
        if (cand.receipt && prev.sum) receipts.push(cand.file);
        return;
      }
      const checkpoint = existing?.v === src.version ? ledger.cursor(id) : null;
      const parsed = await parseRecord(src, cand, checkpoint);
      ledger.set(id, { ...doc, sum: retain(prev?.sum, parsed.sum) }, parsed.cursor);
      if (cand.receipt && parsed.sum) receipts.push(cand.file);
      bytes += parsed.bytes;
      read++;
    } catch { failed++; }
  });
  return { ok: !failed, files: cands.length, read, bytes, ms: Date.now() - t, ...(failed ? { failed } : {}) };
}

export function records(ctx, ledger, statuses = {}) {
  const byAgent = new Map();
  const results = sources.map(src => {
    const enabled = ctx.agents?.includes(src.id);
    const items = [];
    if (enabled) byAgent.set(src.id, items);
    const status = enabled ? (statuses[src.id] || { ok: true }) : { ok: false, reason: '这个身份没有开 ' + src.id };
    return { src, items, status: { ...status } };
  });
  for (const [key, cand] of ledger.docs) {
    if (!cand.sum) continue;
    byAgent.get(key.split(':')[0])?.push({ cand, sum: cand.sum });
  }
  return results;
}

export async function synchronize(ctx, { hooks, only, restrict, onSources } = {}) {
  const desc = await describe(ctx, hooks);
  onSources?.(desc);
  const ledger = openLedger(ctx.dataDir);
  try {
    const old = ledger.initialized ? null : await legacySummaries(ctx.dataDir);
    const statuses = {}, receipts = [];
    await Promise.all(sources.map(async src => {
      if (!ctx.agents?.includes(src.id) || (only && !only.has(src.id))) return;
      const d = desc[src.id];
      if (!d || d.unavailable) {
        statuses[src.id] = { ok: false, reason: d?.unavailable || (Object.hasOwn(desc, src.id) ? '这个身份没有该来源的记录' : '扩展没装或没加载') };
        return;
      }
      try {
        statuses[src.id] = await collect(src, d, ledger, old, restrict, receipts, sideFor(ctx, src.id));
      } catch (e) { statuses[src.id] = { ok: false, reason: String(e?.message || e) }; }
    }));
    ledger.commit(!only && !restrict);
    for (const file of receipts) await unlink(file).catch(() => {});
    return { results: records(ctx, ledger, statuses), complete: ledger.initialized || !only };
  } finally { ledger.close(); }
}
