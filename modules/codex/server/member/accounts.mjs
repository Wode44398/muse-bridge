// 成员自己的 Codex 账号：登录的 ChatGPT 账号，或自己的 OpenAI API Key。设置页的接口在核心（routes/own-accounts.mjs），这里登记这一家怎么做；
// 停用、删除、移除、服主改开关时怎么收也在这里。
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { boxed, onBoxState } from '@bridge/core/runtime/member-box.mjs';
import { addOwn, ownAccount, ownAccounts, ownEvents, registerOwnAdapter, removeOwn, replaceOwnSecret } from '@bridge/core/runtime/member-accounts.mjs';
import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { onPolicyChange } from '@bridge/core/runtime/policy.mjs';
import { ownerKey } from '@bridge/core/runtime/principal.mjs';
import { listUsers } from '@bridge/core/users.mjs';
import { codexGenKey, stopGen } from '../agents/codex/gen.mjs';
import { clearCooldown, forgetLimits } from '../pool/limits.mjs';
import { checkApiKey } from '../pool/login.mjs';
import { cancelAllLogins, cancelLogin, loginStatus, startLogin } from './login.mjs';
import { kindGate, paysSelf } from './pick.mjs';
import { AGENT, dropSeats, seatHome, seatOf, seatOrphans, seatServer } from './seats.mjs';
import { codexStep, codexView } from './view.mjs';

const LOGOUT_MS = 15_000;
const say = (message, status = 400) => Object.assign(new Error(message), { status, say: true });
async function keyOf(raw) {
  const key = String(raw || '').trim();
  if (!/^sk-[\w-]{10,}$/.test(key)) throw say('API Key 格式不正确');
  try { await checkApiKey(key); } catch (e) { throw say(e?.status === 400 ? 'API Key 无效或没有权限' : '无法验证 API Key，请稍后重试'); }
  return key;
}

/** 停下符合条件的轮并说明原因。match(座位) */
function stopTurns(member, match, text) {
  for (const g of getLiveGens(codexGenKey(ownerKey('user', member)))) if (g.codexLane?.seat && match(g.codexLane.seat)) stopGen(g, text);
}
/** 停轮要一点时间收尾（把原因写进对话）：进程晚一步再停。 */
const dropLater = (match) => { setTimeout(() => { dropSeats(match).catch(() => {}); }, 1500).unref?.(); };

// 账号移除以后，会话记录与生成的图片留在他自己的目录里：会话还能换到别的账号接着聊；别的（配置、缓存、会话库）删掉
function stashHome(member, id) {
  const home = seatHome(member, id);
  if (!existsSync(home)) return;
  for (const sub of ['sessions', 'archived_sessions', 'generated_images']) {
    const from = path.join(home, sub), to = path.join(seatOrphans(member, id), sub);
    if (!existsSync(from)) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    if (existsSync(to)) { cpSync(from, to, { recursive: true }); rmSync(from, { recursive: true, force: true }); } else renameSync(from, to);
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** 移除：ChatGPT 账号先让官方程序登出（吊销令牌），登不出去也照删。 */
async function remove(member, id) {
  const a = ownAccount(member, AGENT, id);
  if (!a) return { error: '未找到该账号' };
  stopTurns(member, (s) => s.key === id, '此账号已移除。');
  const seat = seatOf({ kind: 'user', user: member }, id);
  if (seat?.chatgpt && !a.broken) await Promise.race([seatServer(seat).request('account/logout', {}, 10_000).catch(() => {}), new Promise((r) => setTimeout(r, LOGOUT_MS).unref?.())]);
  await dropSeats((s) => s.key === id);
  const r = removeOwn(member, AGENT, id);
  if (r.ok) { forgetLimits(id); try { stashHome(member, id); } catch (e) { console.error('[codex] 移除账号后目录没收拾干净：', e?.code || e?.name || 'Error'); } }
  return r;
}

registerOwnAdapter(AGENT, {
  grants: ['ownChatgpt', 'ownKeys', 'hostChatgpt'],
  open: (ctx) => ['chatgpt', 'apikey'].some((k) => kindGate(ctx, k).ok),
  gate: codexStep,
  using: (ctx) => paysSelf(ctx),
  view: (ctx) => codexView(ctx, loginStatus(ctx.user)),
  add: async (member, b) => { const apiKey = await keyOf(b.token); return addOwn(member, AGENT, { label: b.label || 'API Key', kind: 'apikey', secret: { apiKey } }); },
  replace: async (member, id, b) => {
    const a = ownAccount(member, AGENT, id);
    if (!a || a.kind !== 'apikey') return { error: a ? 'ChatGPT 账号请重新登录' : '未找到该账号' };
    const r = replaceOwnSecret(member, AGENT, id, { apiKey: await keyOf(b.token) });
    if (!r.error) { clearCooldown(id); await dropSeats((s) => s.key === id); }
    return r;
  },
  activated: (_member, id) => clearCooldown(id),
  remove,
  // 凭据已经没了（关沙箱时一并删的）：还拿着它的进程一个不留
  released: (ctx) => dropSeats((s) => s.member === ctx.user && s.own && !ownAccount(s.member, AGENT, s.accountId)),
  login: { start: startLogin, submit: () => ({ error: '无需提交授权码' }), cancel: cancelLogin },
});
// 冻结着的账号空闲时把进程也停掉，解冻后用到再起
ownEvents.on('change', ({ member, agent }) => {
  if (agent !== AGENT) return;
  const frozen = new Set(ownAccounts(member, AGENT).filter((a) => a.frozen).map((a) => a.id));
  if (frozen.size) dropSeats((s) => s.member === member && frozen.has(s.accountId) && !seatServer(s).turns.size && !seatServer(s).holds?.size).catch(() => {});
});

export const LOST = {
  ownChatgpt: '管理员已停用「登录自己的 ChatGPT 账号」，本轮已停止。可在设置 › Codex › 账号中改用服务器账号。',
  ownKeys: '管理员已停用成员自己的 API Key，本轮已停止。可在设置 › Codex › 账号中改用服务器账号。',
  hostChatgpt: '管理员已停止向成员提供服务器的 ChatGPT 订阅，本轮已停止。',
};
onPolicyChange((now, was) => {
  const off = (k) => was.member[k] && !now.member[k];
  if (off('ownChatgpt')) cancelAllLogins();
  const members = new Set(listUsers().filter((u) => !u.service).map((u) => u.id));   // 服务账号是服主自己的程序，不归这几个开关管
  for (const [grant, hit] of [['ownChatgpt', (s) => s.own && s.chatgpt], ['ownKeys', (s) => s.own && !s.chatgpt], ['hostChatgpt', (s) => !s.own && s.chatgpt]]) {
    if (!off(grant)) continue;
    const match = (s) => members.has(s.member) && hit(s);
    for (const id of members) stopTurns(id, match, LOST[grant]);
    dropLater(match);
  }
});
onBoxState((s) => { if (s.state !== 'ready') cancelAllLogins(); });

/** 停用、删除成员：他名下的进程全停，没走完的登录作废。凭据由核心删（member-accounts/lifecycle.mjs）。 */
export async function endMember(member) {
  if (!boxed(member)) return;
  cancelLogin(member);
  await dropSeats((s) => s.member === member);
}
