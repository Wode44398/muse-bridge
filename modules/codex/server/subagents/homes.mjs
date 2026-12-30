// 线程换过账号时，换走之前派出的子智能体留在原账号的目录里（pool/migrate.mjs 只搬线程自己的记录）。
// 这里找出这个线程待过的其他账号，读列表和转录时一并去那边找。

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { listAccounts } from '../pool/accounts.mjs';
import { THREAD_RE, homeOf, hubHome, orphansRoot } from '../pool/homes.mjs';
import * as pool from '../pool/index.mjs';
import { seatOf, seatRoots } from '../member/seats.mjs';
import { HUB_ID } from '../hub/provider.mjs';

const pad = (n) => String(n).padStart(2, '0');

/**
 * 线程记录所在的日期目录（线程号是 UUIDv7，前 48 位就是建立时刻）。记录按当地日期分目录，时区可能变过，前后各多看一天。
 * 只看这三天，不遍历整个 sessions：列表会反复读。
 */
export function dayDirs(threadId) {
  if (!THREAD_RE.test(String(threadId || ''))) return [];
  const at = parseInt(String(threadId).replace(/-/g, '').slice(0, 12), 16);
  return [-1, 0, 1].map((d) => {
    const day = new Date(at + d * 86400_000);
    return path.join(String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));
  });
}

function hasRollout(home, threadId, days) {
  const mark = `-${String(threadId).toLowerCase()}.jsonl`;
  return days.some((day) => {
    try { return readdirSync(path.join(home, 'sessions', day)).some((f) => f.toLowerCase().includes(mark)); } catch { return false; }
  });
}

/** 这个身份的会话记录可能在哪：[{ id: 账号, homes }]。 */
function places(ctx) {
  const member = boxed(ctx);
  if (!member) {
    const list = listAccounts().map((a) => ({ id: a.id, homes: [homeOf(a), path.join(orphansRoot(), a.id)] }));
    return [...list, { id: HUB_ID, homes: [hubHome(), path.join(orphansRoot(), HUB_ID)] }];
  }
  // 进沙箱的成员每个号一个目录，目录名就是号：他自己的号、服主共享的号、模型中心都在这里。目录他自己建得了，认得出的号才往下读盘
  const byId = new Map();
  for (const root of seatRoots(member)) {
    let names = [];
    try { names = readdirSync(root); } catch {}
    for (const id of names) if (id === HUB_ID || seatOf(ctx, id)) byId.set(id, [...(byId.get(id) || []), path.join(root, id)]);
  }
  return [...byId].map(([id, homes]) => ({ id, homes }));
}

// 名册会隔几秒读一次，线程换号却很少：待过哪些号记一会儿
const KEEP_MS = 60_000;
const KEEP_MAX = 200;
const seen = new Map();

function pastAccounts(ctx, { sessionId, accountId }) {
  const key = [ctx.key, sessionId, accountId].join('|');
  const hit = seen.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.ids;
  const days = dayDirs(sessionId);
  const ids = !days.length ? [] : places(ctx).filter((p) => p.id !== accountId && p.homes.some((h) => h && hasRollout(h, sessionId, days))).map((p) => p.id);
  seen.delete(key);
  seen.set(key, { at: Date.now(), ids });
  if (seen.size > KEEP_MAX) seen.delete(seen.keys().next().value);
  return ids;
}

/** 这个线程待过的其他账号的路由（不含当前的；已移除、不再共享的号没有路由）。 */
export function pastRoutes(ctx, thread) {
  return pastAccounts(ctx, thread).map((id) => {
    try { return pool.serverForThread(ctx, { accountId: id }); } catch { return null; }
  }).filter((r) => r?.server);
}
