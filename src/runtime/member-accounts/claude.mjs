// 成员这一轮 Claude 用谁的账号。选号只有这一个入口（pickClaude），参数是成员身份：对话、无人值守、续聊、后台续跑、
// 会话间派发都经它重新取，拿不到别人的，也不会悄悄换边。
//
//   · 自己的：令牌以官方支持的环境变量交给他自己沙箱里的官方程序，直连 Anthropic；
//   · 服主提供的：沙箱里只有占位令牌，请求经门回到服务端由上游代理代签（claude-upstream.mjs）。
//   · 自己的一个用尽了换自己的下一个（可关）；要跨到另一边，只有他明确打开了那个开关才行，换了就在对话里说一声。
import { API_KEY_FROM_CONFIG } from '../../config/index.mjs';
import { activeAccountId, activeToken, hostApiKey, lendsSubscription, officialBase } from '../claude-account.mjs';
import { accountBlock, noteCooldown, noteLimitHit, poolAvailableAt, poolBlock, reasonText } from '../account-router.mjs';
import { familyOf, isShared } from '../account-router/buckets.mjs';
import { loginToken } from '../account-usage.mjs';
import { boxed } from '../member-box.mjs';
import { cloudClaude } from '../member-boundary.mjs';
import { ownGate } from './gate.mjs';
import { doorNote } from './lease.mjs';
import { parseOwnerKey, ranByAdmin } from '../principal.mjs';
import { billingUser, quotaBlock } from '../quota.mjs';
import { isCustomModelId } from '../claude-providers.mjs';
import { memberSid, sessionAccount } from '../claude-upstream.mjs';
import { PLAN_LABEL, accountStatus } from '../status.mjs';
import { ownKeysOpen } from '../own-keys.mjs';
import { ownAccount, ownAccounts, ownPrefs, setActiveOwn, usableOwn } from './registry.mjs';
import { chooseOwn, pickSide, wayOut } from './side.mjs';

const AGENT = 'claude';

/** 服主给这个成员用的那一份 Claude 认证。kind：'oauth' 订阅令牌 | 'key' API Key | 'bearer' 网关令牌；没有 → null。 */
export function sharedClaude(member) {
  const env = process.env, base = env.ANTHROPIC_BASE_URL || '', official = officialBase(base);
  // 云厂商那几种形态要在 CLI 进程里现签，没法由代理代签，进沙箱的成员用不了
  if (cloudClaude(env)) return null;
  const sub = lendsSubscription({ kind: 'user', user: member }), token = sub ? activeToken() : '';
  // 与 claudeEngineEnv 同一条规则：API Key 在环境里就用它，只有「config.json 里写的、而号池已经有令牌」时让位给订阅
  const key = sub ? env.ANTHROPIC_API_KEY : hostApiKey();
  if (key && !(token && API_KEY_FROM_CONFIG)) return { kind: 'key', secret: key, base, official };
  if (env.ANTHROPIC_AUTH_TOKEN) return { kind: 'bearer', secret: env.ANTHROPIC_AUTH_TOKEN, base, official };
  const oauth = sub ? token || loginToken() : '';
  return oauth ? { kind: 'oauth', secret: oauth, base: '', official: true } : null;
}
/** 这一轮花的是不是号池里的号：额度、冷却、换号只跟它们有关。服主给的是 API Key、网关令牌，或者成员用自己的，都不是。 */
export const usesPool = (pick) => !pick || (pick.side === 'shared' && pick.kind === 'oauth');
/** 这一轮用的那个号的额度读数。不走号池的没有读数，不能拿当前号的顶上。 */
export const pickStatus = (pick, acct) => (usesPool(pick) || pick.side === 'own' ? accountStatus(acct) : { limits: {}, updatedAt: 0, plan: null, noFiveHour: false });
const poolAcct = (auth) => (auth?.kind === 'oauth' ? activeAccountId() : '');

const REASON = { quota: '额度已用尽', none: '无可用账号', auth: '登录已失效', frozen: '均已冻结' };
/** 为什么换（给人看）。 */
export const sideReason = (type) => REASON[type] || reasonText(type);

// 服主的刚拒过他：路由关着时号池不记冷却，这里替他记一笔。按「哪个号、哪一类型号」记：只满了 Opus 的不耽误 Sonnet，
// 服主换到别的号就不作数。`成员|号|类别` → { until, type }；登录失效与型号无关，类别记 *
const sharedDown = new Map();
const downKey = (member, acct, family) => `${member}|${acct || ''}|${family}`;
function sharedMark(member, model) {
  const acct = poolAcct(sharedClaude(member)), now = Date.now();
  for (const f of ['*', familyOf(model)]) {
    const m = sharedDown.get(downKey(member, acct, f));
    if (m && m.until > now) return m;
  }
  return null;
}
/** 服主的这个号又替他跑通了一个请求：之前记的作废。 */
export function sharedWorked({ member, acct, model }) {
  if (!sharedDown.size) return;
  for (const f of ['*', familyOf(model)]) sharedDown.delete(downKey(member, acct, f));
}
const sharedAcctBlock = (ctx, model) => sharedMark(ctx.user, model) || (sharedClaude(ctx.user)?.kind === 'oauth' ? poolBlock(model) : null);
const sharedBlockFor = (ctx, model) => (quotaBlock(ctx.user) ? { until: 0, type: 'quota' } : sharedAcctBlock(ctx, model));

/**
 * 选中的这一边此刻其实也用不了（两边都用尽了，或他关掉了「不可用时改用…」）：照跑，由官方程序说清，对话里不能说「已恢复」。
 * 花服主的轮这时已经过了额度闸、记过数，不再看额度。
 */
export function sideDown(ctx, pick, model) {
  if (pick.side !== 'own') return !!sharedAcctBlock(ctx, model);
  const a = usableOwn(pick.member, AGENT).find((x) => x.id === pick.acct);
  return !a || !!accountBlock(a.id, model, { soft: false, plan: a.plan });
}

const NO_OWN = { title: '自己的 Claude 账号均不可用', message: '在设置 › Claude Code › 账号中添加或解冻账号，或改用服务器账号。' };
const closed = (shared) => ({ title: '无法使用自己的 Claude 账号', message: shared ? '管理员已停用成员自带账号。可在设置 › Claude Code › 账号中改用服务器账号。' : '管理员已停用此项功能。' });
const FOREIGN = { title: '无法使用服务器的 Claude 账号', message: '当前项目或个人设置中指定了其他 Claude 凭据。请移除后重试。' };
const noShared = (ctx) => ({ title: '服务器未提供 Claude 账号', message: ranByAdmin(ctx) ? '管理员可在设置 › 服务器 › 成员 › 注册与默认额度中允许成员使用服务器的 Claude 订阅，或为服务器配置 Anthropic API Key。' : ownGate(ctx).ok ? '可在设置 › Claude Code › 账号中添加自己的账号，或改用模型服务中的模型。' : '请联系管理员，或改用模型服务中的模型。' });

/**
 * 这一轮用谁的。
 * @returns null = 不归这里管（不进沙箱的身份，照原来的路走）；否则
 *   { side: 'own' | 'shared', acct, label, moved: '' | 从哪边换过来的, reason, switched: null | { from, to, reason } }
 *   或 { side: 'none', title, message, go }，go = 他自己能做什么（side.mjs wayOut）。side 'shared' 另带 kind / official（sharedClaude）；不走号池的 acct 是 ''
 * peek = 只看会选到哪个，不改当前号（额度闸、界面展示用）。
 */
export function pickClaude(ctx, { model = '', peek = false } = {}) {
  const member = boxed(ctx);
  const shared = member || !lendsSubscription(ctx) ? sharedClaude(ctx.user) : null;
  const useShared = (moved = '', reason = '') => ({ side: 'shared', member, acct: poolAcct(shared), label: '', kind: shared.kind, official: shared.official, moved, reason, switched: null });
  // 不进沙箱的成员只有一件事归这里管：服主不向成员提供订阅时，有 API Key 就用它，没有就停下说明（云厂商那几种本来就不是订阅）
  if (!member) return lendsSubscription(ctx) || cloudClaude() ? null : shared ? useShared() : { side: 'none', go: '', ...noShared(ctx) };
  const gate = ownGate(ctx);
  const prefs = ownPrefs(member, AGENT);
  const own = gate.ok ? chooseOwn(usableOwn(member, AGENT), prefs, (a) => accountBlock(a.id, model, { soft: false, plan: a.plan })) : null;
  const useOwn = (moved = '', reason = '') => {
    let switched = null;
    if (own.from && !own.block) {
      if (!peek) setActiveOwn(member, AGENT, own.id);
      switched = { from: own.from.label, to: own.label, reason: reasonText(own.why) };
    }
    return { side: 'own', member, acct: own.id, label: own.label, moved, reason, switched };
  };
  const p = pickSide({ gate, prefs, own, shared: !!shared, blocked: () => sharedBlockFor(ctx, model) });
  if (p.side === 'none') return { side: 'none', go: wayOut({ gate, mine: ownAccounts(member, AGENT).length, shared: !!shared }), ...(p.why === 'closed' ? closed(shared) : p.why === 'own' ? NO_OWN : noShared(ctx)) };
  return (p.side === 'own' ? useOwn : useShared)(p.moved, p.moved && sideReason(p.why));
}

/** 开跑前的额度闸：只管花服主账号的轮。ownKey = 这一轮用的是他自己的第三方服务。超了返回 { title, message }。 */
export function claudeQuotaBlock(ctx, { model = '', ownKey = false } = {}) {
  const who = billingUser(ctx);
  if (!who || ownKey || pickClaude(ctx, { model, peek: true })?.side === 'own') return null;
  return quotaBlock(who);
}

/**
 * 一轮撞了限额 / 认证失败：记下是哪个号，算出接下来换到哪。
 * @param pick   这一轮的 pickClaude 结果（null = 老路，原样交给号池路由）
 * @param served 实际服务的号
 * @param info   { kind, type, resetsAt, model, sid, since }；since = 这一轮从什么时候开始
 * @returns 号池路由那种切换记录 { fromLabel, toLabel, reason }，自己的号另带 own: true，跨了边的另带 crossed；没得换 → null
 */
export async function claudeLimitHit(ctx, pick, served, info) {
  if (!pick || pick.side === 'none') return noteLimitHit(served, info);
  if (pick.side === 'own') {
    noteCooldown(pick.acct, info);
    const next = pickClaude(ctx, { model: info.model });
    if (next?.side === 'own' && next.acct !== pick.acct) return { fromLabel: pick.label, toLabel: next.label, reason: info.kind === 'auth' ? 'auth' : info.type || 'limit', own: true };
    // 服主那边也正用不了就停在这儿：换过去只会再撞一次
    if (next?.side === 'shared' && !sharedBlockFor(ctx, info.model)) return { fromLabel: '', toLabel: '', reason: info.kind === 'auth' ? 'auth' : info.type || 'limit', crossed: 'shared' };
    return null;
  }
  // 服主的号记不记冷却、换不换，只认门上看到的上游拒绝：官方程序跑在他的沙箱里，报什么都行。服主给的是 API Key 时跟号池里的号无关
  const hit = pick.member && usesPool(pick) ? doorNote(pick.member, info.sid, info.since) : null;
  const sw = hit?.acct ? await noteLimitHit(hit.acct, { ...info, ...hit, sid: memberSid(pick.member, info.sid) }) : null;
  if (sw) return sw;
  // 服主的没有别的号可换：路由关着时号池不记冷却，替这个成员记一笔，好让他打开了的「改用自己的」接得上
  sharedDown.set(downKey(ctx.user, served, info.kind === 'auth' || isShared(info.type) ? '*' : familyOf(info.model)), { until: info.resetsAt > Date.now() ? info.resetsAt : Date.now() + 15 * 60_000, type: info.kind === 'auth' ? 'auth' : info.type || 'limit' });
  const next = pickClaude(ctx, { model: info.model });
  return next?.side === 'own' ? { fromLabel: '', toLabel: next.label, reason: info.kind === 'auth' ? 'auth' : info.type || 'limit', crossed: 'own' } : null;
}

/**
 * 这一轮是不是断在门上：门不再替他代签（为什么见 lease.mjs noteDoor），官方程序只报得出一句 403。不是服主的账号坏了，不能记到号池头上。
 * since = 这一轮从什么时候开始。
 * @returns null = 不是；否则 { kind, title, message, next }：next 是号池路由那种切换记录，有值就换个进程接着跑
 */
export function claudeRefused(ctx, pick, { sid, since = 0, model = '' }) {
  const no = pick?.side === 'shared' && pick.member ? doorNote(pick.member, sid, since) : null;
  if (!no?.why) return null;
  const kind = no.why === 'quota' ? 'quota' : 'auth', stop = ({ title, message }) => ({ kind, title, message, next: null });
  if (no.why === 'foreign') return stop(FOREIGN);
  const now = pickClaude(ctx, { model }), next = { fromLabel: '', toLabel: '', reason: kind === 'quota' ? 'quota' : 'none' };
  if (now.side === 'own') return { kind, next: { ...next, toLabel: now.label, crossed: 'own' } };
  if (kind === 'quota') return stop(no);
  if (now.side === 'none') return stop(now);
  return { ...stop({ title: '服务器的 Claude 账号已变更', message: '请重试此消息，或发送「继续」以恢复执行。' }), next: { ...next, changed: true } };
}

/** 自动续跑等到什么时候：他会用到的那几边里最早恢复的一个（毫秒；0 = 不适用，按撞墙那个号自己的重置点）。 */
export function claudeAvailableAt(model, key = '') {
  const who = parseOwnerKey(key);
  const member = who?.kind === 'user' ? boxed(who.id) : '';
  if (!member) return !who || lendsSubscription({ kind: who.kind, user: who.id }) ? poolAvailableAt(model) : 0;
  const prefs = ownPrefs(member, AGENT);
  const own = usableOwn(member, AGENT);
  const at = [];
  if (prefs.source === 'own' ? true : prefs.sharedToOwn) {
    for (const a of own) if (prefs.autoNext || a.active) at.push(accountBlock(a.id, model, { soft: false, plan: a.plan })?.until || Date.now());
  }
  // 他在服主那边的额度用完了，号池恢复了也轮不到他：不能算数，否则会一次次白试
  if ((prefs.source === 'own' ? prefs.ownToShared : true) && !quotaBlock(member)) { const t = Math.max((sharedClaude(member)?.kind === 'oauth' && poolAvailableAt(model)) || 0, sharedMark(member, model)?.until || 0); if (t) at.push(t); }
  const first = Math.min(...at);
  return Number.isFinite(first) ? first : 0;
}

/**
 * 他这个会话（或下一条消息）花的是谁的、那个号还剩多少：用量弹层与 /api/status 看它。
 * 自己的号带名字；服主的不带，也不说是哪一个。不归这里管的身份、自定义服务的模型 → null。
 * 没有能用的带 blocked：输入框上方据此直接引导他（title / message 与硬发一条时报的一样；key = 能不能改用自己填的 API Key）。
 */
export function memberLimitsView(ctx, sid = '', model = '') {
  if (isCustomModelId(model)) return null;
  const p = pickClaude(ctx, { model, peek: true });
  if (!p) return null;
  if (p.side === 'none') return { sessionId: sid, side: 'none', account: '', limits: {}, updatedAt: 0, plan: null, noFiveHour: false, blocked: { title: p.title, message: p.message, go: p.go, key: ownKeysOpen(ctx.key) } };
  if (p.side === 'own') {
    const a = ownAccount(p.member, AGENT, p.acct), st = accountStatus(p.acct);
    return { sessionId: sid, side: 'own', account: p.acct, label: p.label, ...st, plan: PLAN_LABEL[a?.plan] || st.plan };
  }
  return { sessionId: sid, side: 'shared', account: '', ...pickStatus(p, sessionAccount(memberSid(p.member, sid)) || p.acct) };
}
export function _resetClaudeSourceForTest() { sharedDown.clear(); }
