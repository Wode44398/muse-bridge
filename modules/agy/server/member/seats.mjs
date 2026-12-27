// 进沙箱的成员（核心 runtime/member-box）的「座位」：他用自己的哪个账号。一个在用的账号一个 agy acp 进程，都在他自己的沙箱里。
// 没进沙箱的成员不归这里管：每人一个进程、用服务器的账号（tenants.mjs）。
//
// 会话不钉在账号上：agy 的会话存在这个人的数据目录里，登录只是进程的事，换个账号的进程照样续得上。所以几个座位共用一份数据目录，
// 一个会话同一时刻只在一个座位上开着（lane.mjs 交接）。
//
//   <他的目录>/.bridge/agy-data/                 沙箱里的 --gemini-dir；这一层与下面 antigravity-cli 那一层只有服务端写得了，他的程序换不掉
//     config/                                    agy 的全局配置
//     antigravity-cli/<KEEP 里的几样>/           会话、产物……留在硬盘上，逐个挂进沙箱
//   内存盘 <运行期目录>/m/<他>/agy/<账号>/        挂成沙箱里的 antigravity-cli 那一层：登录文件只在这里（creds.mjs）
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { boxed, memberRoot } from '@bridge/core/runtime/member-box.mjs';
import { ownAccount } from '@bridge/core/runtime/member-accounts.mjs';

export const AGENT = 'agy';
/** 数据目录里要留下来的几样。别的（索引、缓存、内置说明）每次起进程由它自己重建，放内存盘。 */
export const KEEP = Object.freeze(['brain', 'conversations', 'annotations', 'implicit', 'knowledge', 'media_cas', 'scratch', 'persistent_terminals', 'log']);

export const agyRoot = (member) => path.join(memberRoot(member), '.bridge', 'agy-data');
export const agyData = (member) => path.join(agyRoot(member), 'antigravity-cli');

/** 要挂进沙箱的目录先建齐。 */
export function prepareData(member) {
  for (const d of [path.join(agyRoot(member), 'config'), ...KEEP.map((k) => path.join(agyData(member), k))]) mkdirSync(d, { recursive: true, mode: 0o700 });
}

/** @returns {null | { member, accountId, kind: 'google' | 'apikey', label, slot }} null = 不归这里管，或没有这个账号（别人的也算没有） */
export function seatOf(ctx, accountId) {
  const member = boxed(ctx), a = member ? ownAccount(member, AGENT, String(accountId || '')) : null;
  return a && { member, accountId: a.id, kind: a.kind === 'apikey' ? 'apikey' : 'google', label: a.label, slot: a.id };
}
