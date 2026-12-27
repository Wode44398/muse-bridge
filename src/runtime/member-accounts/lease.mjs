// 服主的账号与共享服务凭什么给成员用，两条都在门上按请求查：
//   · 这个成员此刻真有一个 Claude 进程开着（sharedHeld）。门的地址就在他的环境变量里，终端里也拼得出来；没有这一条，
//     他不开对话也能拿它当免费接口用；
//   · 服主给他的额度还没用完（lentBlock）。
import { getLiveGens } from '../gen.mjs';
import { ownerKey } from '../principal.mjs';
import { quotaBlock } from '../quota.mjs';

const counter = () => {
  const live = new Map();   // 成员 → 几个
  return {
    has: (member) => live.has(member),
    /** 占一份，返回放手的函数。 */
    hold(member) {
      live.set(member, (live.get(member) || 0) + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const n = (live.get(member) || 1) - 1;
        if (n > 0) live.set(member, n); else live.delete(member);
      };
    },
  };
};
const processes = counter(), admitted = counter();

// 门上最近一次没给成的模型请求，那一轮收尾时拿来判断（claude.mjs claudeRefused / claudeLimitHit）。官方程序跑在成员的沙箱里，
// 它报的错只拿来给他自己看，也只有一句 403；为什么不给、服主的哪个号被上游拒了，以这里记的为准。
// 按「成员|会话」记：会话编号是他那边填的，写成别人的也只落在他自己名下
const noted = new Map();
/**
 * what 两种：{ why, title?, message? } 门自己拒的——'changed' 服主那份的种类变了 | 'gone' 服主不提供了 | 'foreign' 带的不是占位凭据 | 'quota' 额度用完；
 * { acct, kind, type, resetsAt } 上游拒了服主的这个号。
 */
export function noteDoor(member, sid, what) {
  const k = `${member}|${sid || ''}`;
  noted.delete(k); noted.set(k, { ...what, at: Date.now() });
  if (noted.size > 500) noted.delete(noted.keys().next().value);
}
/** since 之前记的不算：收轮以后才发出的请求没给成，不关下一轮的事。没有回 null。 */
export function doorNote(member, sid, since = 0) {
  const r = noted.get(`${member}|${sid || ''}`);
  return r && r.at >= since ? r : null;
}

export const holdShared = processes.hold;
export const sharedHeld = processes.has;

/** 不进 gen 表的轮（定时任务、插件）过了额度闸、跑起来时占一份，收尾时放手。 */
export const holdAdmitted = admitted.hold;
/**
 * 他再花服主一个请求行不行：额度用完了回 { title, message }，还能花回 null。
 * 开跑前过了额度闸的那一轮可以跑完，所以有这样的一轮在跑时不拦。别的都按此刻的余额算：用自己账号跑的轮里派给共享服务的子 agent、
 * 停放着的进程、终端里直接发的请求。
 */
export function lentBlock(member) {
  const block = quotaBlock(member);
  if (!block || admitted.has(member) || getLiveGens(ownerKey('user', member)).some((g) => g.billed)) return null;
  return block;
}
