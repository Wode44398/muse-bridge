// 成员进沙箱时（核心 runtime/member-box）的「座位」：他在某个号上用哪个进程、哪个 CODEX_HOME。
// 别的身份没有座位，一切照旧：一个号一个进程、一个目录，大家共用。
//
//   自己的号      <他的目录>/.bridge/codex/homes/o-xxxx   进程、额度读数、模型目录都按这个号的 id 记，本来就只有他有
//   服主共享的号  <他的目录>/.bridge/codex/homes/<号>     每人各起一个，按「号@成员」记：他沙箱里的程序说什么都可能是编的，
//                                                        不能记到服主的号上；那边以门上看到的上游回应为准（door.mjs）
// 会话归属台账（ownership.mjs）里记的始终是号本身，不是座位。
import path from 'node:path';
import { boxed, memberRoot } from '@bridge/core/runtime/member-box.mjs';
import { ownAccount } from '@bridge/core/runtime/member-accounts.mjs';
import { getAccount } from '../pool/accounts.mjs';
import { THREAD_RE, homeOf, hostHasThread } from '../pool/homes.mjs';
import { wire } from '../pool/hosts.mjs';
import { isChatgpt } from '../pool/lend.mjs';
import { forgetCatalog, ownCatalog } from '../models/catalog.mjs';
import { threadKnown } from '../ownership.mjs';
import { getAppServer, listAppServers, removeAppServer } from '../runtime/instances.mjs';
import { launchSeat } from './launch.mjs';

export const AGENT = 'codex';
export const isOwnId = (id) => /^o-[0-9a-f]{16}$/.test(String(id || ''));
const under = (member, ...parts) => path.join(memberRoot(member), '.bridge', 'codex', ...parts);
export const seatHome = (member, accountId) => under(member, 'homes', accountId);
/** 会话记录迁走以后留的底，以及移除了的账号剩下的会话记录。 */
export const seatOrphans = (member, accountId) => under(member, 'orphans', accountId);
export const seatRoots = (member) => [under(member, 'homes'), under(member, 'orphans')];

/** @returns {null | { member, accountId, own, chatgpt, key, label, home, hostHome }} null = 不归这里管，或没有这个号（别人的号也算没有） */
export function seatOf(ctx, accountId) {
  const member = boxed(ctx), id = String(accountId || '');
  if (!member || !id) return null;
  if (isOwnId(id)) {
    const a = ownAccount(member, AGENT, id);
    return a && { member, accountId: id, own: true, chatgpt: a.kind !== 'apikey', key: id, label: a.label, home: seatHome(member, id), hostHome: '' };
  }
  const a = getAccount(id);
  return a && { member, accountId: id, own: false, chatgpt: isChatgpt(a), key: `${id}@${member}`, label: a.label || id, home: seatHome(member, id), hostHome: homeOf(a) };
}

/**
 * 沙箱里的程序说「新会话建好了，编号是这个」，收不收。它报什么都可以：报一个别人的，之后的事就全按那个人办了。
 * 台账里有的、服务器这边存着同号记录的（例如服主在桌面版里开的），都不是它刚建的；不完整的编号也不收。
 */
export const brandNew = async (id) => THREAD_RE.test(String(id || '')) && !threadKnown(id) && !await hostHasThread(id);

let launcher = launchSeat;
/** 测试用：换掉「在沙箱里起进程」那一步。 */
export function _setLauncherForTest(fn) { launcher = fn || launchSeat; }

/** 座位上的进程（不启动）。 */
export function seatServer(seat) {
  const server = getAppServer(seat.key, { home: seat.home, inherit: 'pool', label: seat.label, seat, vouch: brandNew, launch: () => launcher(seat) });
  ownCatalog(seat.key, seat.member);
  // 自己的号：账号推送（额度）照收，按这个号记，只有他看得到
  if (seat.own) wire(seat.key, server);
  return server;
}

/** 停掉并忘掉符合条件的座位（移除账号、停用成员、服主关了开关、不再共享）。 */
export async function dropSeats(match) {
  const all = listAppServers().filter((s) => s.seat && match(s.seat));
  await Promise.all(all.map(async (s) => { await removeAppServer(s.id, { graceful: false }); forgetCatalog(s.id); }));
  return all.length;
}
