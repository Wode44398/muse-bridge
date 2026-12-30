// 会话归属的凭据：「线程 id → 属主身份、所属号」台账，放在号池目录（<数据根>/codex/threads.json）。
// 成员的 sidecar 在他自己的工作空间里（<工作空间>/.bridge/codex-history/），他的 Codex 和终端都写得到——
// 光凭 sidecar 在不在判归属，放一个别人线程 id 的空文件就能读别人的历史、在别人的线程里开跑。
// 所以：sidecar 在（会话列表与历史渲染仍用它）且台账记的属主是本人，才算拥有；所属号也以台账为准。
// 翻修前的会话都是管理员的（那时 Codex 只给管理员），sidecar 在管理员的数据根下、成员写不到：台账里没有就按管理员补登。

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { ID_RE } from '@bridge/core/jsonfile.mjs';
import { readGuarded, writeGuarded } from './pool/guarded-json.mjs';
import * as codexHist from './codex-history.mjs';
import { LOCAL_ID, registryDir } from './pool/accounts.mjs';

let cache = null;
let cacheFile = '';
let broken = false;
const ledgerFile = () => path.join(registryDir(), 'threads.json');

// 台账读不出来（连备份）时不当空表用：那样成员的会话全变成「没有这个会话」，下一次登记还会把文件写成只剩一条。
// 这时只认管理员数据根下的老会话（同台账之前的规矩），不写盘
function load() {
  const f = ledgerFile();
  if (!cache || cacheFile !== f) {
    const r = readGuarded(f);
    broken = r.broken;
    const raw = r.data;
    cache = raw && raw.threads && typeof raw.threads === 'object' ? raw : { v: 1, threads: {} };
    cacheFile = f;
  }
  return cache;
}
function save() {
  if (broken) { console.error('[codex] 会话归属台账读不出来，这次登记只在内存里、没写盘（修好 threads.json 后重启）'); return; }
  try { mkdirSync(path.dirname(ledgerFile()), { recursive: true }); } catch {}
  writeGuarded(ledgerFile(), cache);
}

export function canImportThread(ctx, id) {
  const record = load().threads[id];
  return ctx.kind === 'admin' && !broken && (!record || (record.owner === ctx.key && record.accountId === 'local'));
}

/** 登记（建线程、分叉、无头开出的新线程时调）。已有别人的记录不覆盖，返回 false。 */
export function claimThread(ctx, id, accountId = null) {
  if (!ctx?.key || !ID_RE.test(String(id || ''))) return false;
  const t = load().threads;
  const cur = t[id];
  if (cur && cur.owner !== ctx.key) return false;
  t[id] = { ...(cur || {}), owner: ctx.key, accountId: accountId || cur?.accountId || null, at: cur?.at || Date.now() };
  save();
  return true;
}

/** 这个会话是不是调用者的。 */
export function ownsThread(ctx, id) {
  const sid = String(id || '');
  if (!ctx?.key || !ID_RE.test(sid) || !codexHist.owns(sid, ctx.codexHist)) return false;
  const rec = load().threads[sid];
  if (rec) return rec.owner === ctx.key;
  // 台账之前的老会话：只认管理员自己数据根下的（成员写不到那里）
  if (ctx.kind !== 'admin') return false;
  const meta = codexHist.readThreadMeta(sid, ctx.codexHist) || {};
  claimThread(ctx, sid, meta.accountId || null);
  return true;
}

/**
 * 归属查不到（ownsThread 回 false）时：能不能断定是删了。经 bridge 删的，台账与侧车两样都会清掉；
 * 台账读不出来、台账还记着是他的、侧车还在，任一样都说明只是此刻认不出。
 */
export function threadTraces(ctx, id) {
  const sid = String(id || '');
  const rec = load().threads[sid];
  return broken || rec?.owner === ctx.key || codexHist.owns(sid, ctx.codexHist);
}

/** 台账里有没有这个线程，不管是谁的。 */
export const threadKnown = (id) => Object.hasOwn(load().threads, String(id || ''));

/** 所属号（台账为准；没有记录 = null，调用方按本机账号算）。 */
export function threadAccount(id) {
  return load().threads[String(id || '')]?.accountId || null;
}

/** 换号后改所属号（台账与 sidecar 一起改）。 */
export function setThreadAccount(ctx, id, accountId) {
  const t = load().threads;
  if (t[id]) { t[id].accountId = accountId; t[id].movedAt = Date.now(); save(); }
  codexHist.updateThreadMeta(id, ctx?.codexHist, { accountId });
}

/** 这个会话是什么时候落到现在这个号上的（建会话或最近一次换号）；没有记录 = 0。 */
export function threadPlacedAt(id) {
  const rec = load().threads[String(id || '')];
  return Number(rec?.movedAt) || Number(rec?.at) || 0;
}

export function forgetThread(id) {
  const t = load().threads;
  if (t[id]) { delete t[id]; save(); }
}

export function _resetOwnershipForTest() { cache = null; cacheFile = ''; broken = false; }

/** 每个号上钉着多少线程（不分是谁的）：Map<accountId, 个数>。没记号的老会话算在本机账号上。 */
export function threadCounts() {
  const out = new Map();
  for (const rec of Object.values(load().threads)) { const id = rec?.accountId || LOCAL_ID; out.set(id, (out.get(id) || 0) + 1); }
  return out;
}

/** 某个身份名下的全部线程：[{ id, accountId }]（账号收尾时用）。 */
export function threadsOwnedBy(key) {
  const out = [];
  for (const [id, rec] of Object.entries(load().threads)) if (rec?.owner === key) out.push({ id, accountId: rec.accountId || null });
  return out;
}
