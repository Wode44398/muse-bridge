// 成员自己的 Antigravity 账号：登录的 Google 账号，或自己的 Gemini API Key。设置页的接口在核心（routes/own-accounts.mjs），这里登记这一家怎么做；
// 停用、删除、移除、服主改开关时怎么收也在这里。
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { boxed, onBoxState } from '@bridge/core/runtime/member-box.mjs';
import { addOwn, ownAccount, ownAccounts, ownEvents, registerOwnAdapter, removeOwn, replaceOwnSecret } from '@bridge/core/runtime/member-accounts.mjs';
import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { getPolicy, onPolicyChange } from '@bridge/core/runtime/policy.mjs';
import { ownerKey } from '@bridge/core/runtime/principal.mjs';
import { listUsers } from '@bridge/core/users.mjs';
import { agyGenKey } from '../presence.mjs';
import { dropSeats, endTenantByKey, liveSeat } from '../tenants.mjs';
import { stopDbReaders } from './db.mjs';
import { logFile } from './launch.mjs';
import { clearCooling, forgetAccount } from './limits.mjs';
import { cancelAllLogins, cancelLogin, loginStatus, startLogin, submitCode, whenRenewed } from './login.mjs';
import { kindGate, pickAgy } from './pick.mjs';
import { AGENT } from './seats.mjs';
import { agyStep, agyView } from './view.mjs';

/** 只看形状，不替他去验：Key 只交给他沙箱里的官方程序用，对不对第一次用到就知道。 */
function keyOf(raw) {
  const key = String(raw || '').trim();
  if (!/^[A-Za-z0-9_.-]{20,200}$/.test(key)) throw Object.assign(new Error('API Key 格式不正确'), { status: 400, say: true });
  return key;
}

/** 停下他名下正在跑的轮并说明原因。match(座位)；没有座位的（没进沙箱）给的是 null。 */
export function stopTurns(member, match, text) {
  let n = 0;
  for (const g of getLiveGens(agyGenKey(ownerKey('user', member)))) if (match(g.agyLane?.seat || null)) { g.stopText = text; try { g.abort.abort(); n++; } catch {} }
  return n;
}
/** 停轮要一点时间收尾（把原因写进对话）：进程晚一步再停。这期间又开回来的就不停了。 */
const later = (grant, fn) => { setTimeout(() => { if (!getPolicy().member[grant]) fn(); }, 1500).unref?.(); };

function remove(member, id) {
  const a = ownAccount(member, AGENT, id);
  if (!a) return { error: '未找到该账号' };
  stopTurns(member, (s) => s?.accountId === id, '此账号已移除。');
  dropSeats((s) => s.accountId === id);
  const r = removeOwn(member, AGENT, id);
  if (!r.ok) return r;
  forgetAccount(id);
  // 会话留着，换别的账号还能接着聊；这个账号的运行日志删掉
  const log = logFile({ member, slot: id });
  try { for (const n of readdirSync(path.dirname(log))) if (n.startsWith(path.basename(log))) rmSync(path.join(path.dirname(log), n), { force: true }); } catch {}
  return r;
}

registerOwnAdapter(AGENT, {
  grants: ['ownGoogle', 'ownKeys', 'hostAgy'],
  open: (ctx) => ['google', 'apikey'].some((k) => kindGate(ctx, k).ok),
  gate: agyStep,
  using: (ctx) => pickAgy(ctx)?.side === 'own',
  view: (ctx, o) => agyView(ctx, loginStatus(ctx.user), o),
  add: (member, b) => addOwn(member, AGENT, { label: b.label || 'API Key', kind: 'apikey', secret: { apiKey: keyOf(b.token) } }),
  replace: (member, id, b) => {
    const a = ownAccount(member, AGENT, id);
    if (a?.kind !== 'apikey') return { error: a ? 'Google 账号请重新登录' : '未找到该账号' };
    const r = replaceOwnSecret(member, AGENT, id, { apiKey: keyOf(b.token) });
    if (!r.error) { clearCooling(id); dropSeats((s) => s.accountId === id); }
    return r;
  },
  activated: (_member, id) => clearCooling(id),
  remove,
  // 凭据已经没了（关沙箱时一并删的）：还拿着它的进程一个不留
  released: (ctx) => dropSeats((s) => s.member === ctx.user && !ownAccount(s.member, AGENT, s.accountId)),
  login: { start: startLogin, submit: submitCode, cancel: cancelLogin },
});
whenRenewed((id) => dropSeats((s) => s.accountId === id));
// 冻结着的账号空闲时把进程也停掉，解冻后用到再起
ownEvents.on('change', ({ member, agent }) => {
  if (agent !== AGENT) return;
  const frozen = new Set(ownAccounts(member, AGENT).filter((a) => a.frozen).map((a) => a.id));
  if (frozen.size) dropSeats((s) => frozen.has(s.accountId) && !liveSeat(member, s.accountId)?.turns.size);
});

export const LOST = {
  ownGoogle: '管理员已停用「登录自己的 Google 账号」，本轮已停止。',
  ownKeys: '管理员已停用成员自己的 API Key，本轮已停止。',
  hostAgy: '管理员已停止向成员提供服务器的 Antigravity 账号，本轮已停止。',
};
onPolicyChange((now, was) => {
  const off = (k) => was.member[k] && !now.member[k];
  if (off('ownGoogle')) cancelAllLogins();
  const members = listUsers().filter((u) => !u.service).map((u) => u.id);   // 服务账号是服主自己的程序，不归这几个开关管
  for (const [grant, kind] of [['ownGoogle', 'google'], ['ownKeys', 'apikey']]) {
    if (!off(grant)) continue;
    for (const id of members) stopTurns(id, (s) => s?.kind === kind, LOST[grant]);
    later(grant, () => dropSeats((s) => s.kind === kind));
  }
  // 没进沙箱的成员用的是服务器的账号：正跑着的停下，进程放掉
  if (off('hostAgy')) for (const id of members.filter((m) => !boxed(m))) { stopTurns(id, (s) => !s, LOST.hostAgy); later('hostAgy', () => endTenantByKey(ownerKey('user', id))); }
});
onBoxState((s) => { if (s.state !== 'ready') cancelAllLogins(); });

/** 停用、删除成员：没走完的登录作废，沙箱里的小进程停掉（agy 的进程由 tenants.mjs 收，凭据由核心删）。 */
export function endMember(member) { cancelLogin(member); stopDbReaders(member); }
