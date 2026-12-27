// 进沙箱的成员的一轮，从开跑到收尾：会话交接到这个账号的进程上、官方程序说「用不了」时认出来、打开了开关就换到自己的下一个接着做、
// 记下花的是他自己的。编排在 agents/agy.mjs；别的身份没有这一层。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { noteSource, setActiveOwn } from '@bridge/core/runtime/member-accounts.mjs';
import { noteTurnUsage } from '@bridge/core/runtime/audit-log.mjs';
import { groupOfModel } from '../pool/router.mjs';
import { readSubagentTreeFresh } from '../subagents.mjs';
import { AGY_MOVED_PROMPT } from '../wake-prompt.mjs';
import { clearCooling, cooling, markCooling, noteQuota } from './limits.mjs';
import { pickAgy, sayWhy } from './pick.mjs';
import { AGENT, agyData, seatOf } from './seats.mjs';
import { notePlan, parseUsage } from './usage.mjs';

const HOPS = 8, AUTH_HOLD_MS = 30 * 60_000, LIMIT_HOLD_MS = 30 * 60_000, SOON_MS = 60_000;

// 撞限额、登录失效时，官方程序不报错：这一轮照常结束，原因当成一句回复发出来，「\n⚠ <原因>\n」单独一条
const NOTICE = /^\s*⚠ ([\s\S]+?)\s*$/;
const VERIFY = /verification required|VALIDATION_REQUIRED|verify your account/i;
const AUTH = /authentication required|invalid_grant|expired or revoked|invalid authentication credentials|UNAUTHENTICATED|not signed in|API key not valid|API_KEY_INVALID|API key expired|reported as leaked/i;
const GONE = /violation of (?:the )?Terms of Service|service has been disabled in this account/i;
const LIMIT = /exhausted your (?:capacity|quota)|quota (?:has been |is )?(?:reached|exhausted|exceeded)|exceeded your current quota|quota will reset|RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED/i;
/** 官方程序说的这句是不是账号的事：'gone' 被 Google 停用 | 'verify' 要去 Google 验证 | 'auth' 登录、Key 失效 | 'limit' 用量到顶 | ''。 */
export const reasonOf = (text) => (GONE.test(text) ? 'gone' : VERIFY.test(text) ? 'verify' : AUTH.test(text) ? 'auth' : LIMIT.test(text) ? 'limit' : '');
/** 「reset after 3h0m0s」「retry in 41.9s」→ 毫秒；没写回 0。 */
export function waitOf(text) {
  const m = /(?:after|in) ((?:\d+(?:\.\d+)?[dhms]\s*)+)/i.exec(String(text || ''));
  const unit = { d: 86400e3, h: 3600e3, m: 60e3, s: 1e3 };
  return m ? [...m[1].matchAll(/(\d+(?:\.\d+)?)([dhms])/gi)].reduce((n, [, v, u]) => n + Number(v) * unit[u.toLowerCase()], 0) : 0;
}

/**
 * 他换过账号、会话却还开在原来那个账号的进程上（at）时，先弄清楚那边后台还有没有活：有才留在那边，没有就换过去（tenants.mjs seatFor）。
 * 会话库在他的沙箱里读，要等一下；没换过账号的不用等。
 */
export async function settleSeat(ctx, sid, { model = '', at }) {
  const p = sid && boxed(ctx) ? pickAgy(ctx, { model }) : null;
  if (p?.side === 'own' && at().some((id) => id !== p.accountId)) await readSubagentTreeFresh(agyData(p.member), sid);
}

const WHERE = '设置 › Antigravity › 账号';
const SAY = {
  limit: '此账号的用量已达上限。',
  auth: { google: `此账号的登录已失效，请在${WHERE}中重新登录。`, apikey: `API Key 无效或已停用，请在${WHERE}中更换。` },
  verify: 'Google 要求验证此账号。请在浏览器中登录 Google 完成验证后重试。',
  gone: 'Google 已停用此账号的 Antigravity 服务。',
};

/**
 * @param {{ model?: string, clientOf: (seat) => any, claim: (client, sid) => Promise<void>, send: (o) => void, onMove?: (client) => void }} o
 *   clientOf 这个座位的进程；claim 把会话接到这个进程上（别的座位上的关掉、忘掉）；onMove 会话换到了另一个进程上
 */
export function openLane(ctx, gen, { client, seat, model = '', clientOf, claim, send, onMove }) {
  if (!boxed(ctx) || !seat) return null;
  let sid = gen.sessionId || '', held = null, tokens = 0;
  const group = groupOfModel(model);

  // 那句「用不了」不是模型说的：内存里的历史也不留它（官方的记录里本来就没有）
  function unsay() {
    const hist = held && sid ? client.historyUpdates.get(sid) : null, at = hist ? hist.findLastIndex((u) => u?.params?.update?.content?.text === held.text) : -1;
    if (at >= 0) hist.splice(at, 1);
  }

  async function judge(r) {
    const said = held ? held.said : r.isError ? String(r.errorMsg || '') : '', why = said && reasonOf(said);
    if (!why || r.status === 'interrupted') return '';
    if (why !== 'limit') { markCooling(seat.accountId, { until: Date.now() + AUTH_HOLD_MS, reason: why }); return why; }
    const usage = seat.kind === 'google' && sid ? parseUsage(await client.readUsage(sid).catch(() => '')) : null;
    if (usage) noteQuota(seat.accountId, usage);
    const mine = (usage || []).filter((b) => b.groupKey === group), dry = mine.filter((b) => b.usedPct >= 97);
    // 官方自己的读数说还有余量、或者一会儿就好：是模型一时拥堵，不是这个账号用尽了。读数没带数字的不算有余量
    if (mine.length && !dry.length && !mine.some((b) => b.unsure)) return '';
    const until = Math.max(0, ...dry.map((b) => b.resetAt || 0)) || Date.now() + (waitOf(said) || LIMIT_HOLD_MS);
    if (until - Date.now() < SOON_MS) return '';
    markCooling(seat.accountId, { group: seat.kind === 'google' ? group : '*', until, reason: 'limit' });
    return why;
  }
  // 打开了「用尽后切换到下一个」才有下一个；关着时选出来的还是它自己
  function next() {
    const p = pickAgy(ctx, { model });
    return p?.side === 'own' && !p.block && p.accountId !== seat.accountId ? { to: seatOf(ctx, p.accountId), p } : null;
  }

  const lane = {
    get seat() { return seat; },
    get client() { return client; },
    running: false,   // 这一轮还没跑完，进程上空着也算（running.mjs）
    base: null,       // 跑过一段以后才有：会话历史里从第几条起是这一轮的
    started(id) { sid = id; noteSource(ctx, { agent: AGENT, sid, side: 'own', ref: seat.accountId }); notePlan(seat, client.lastTier); },
    /** 官方程序说「用不了」的那一句先扣下，弄清楚了再说。回 true = 别往界面上发。 */
    hold(evt) {
      const m = evt.type === 'text' ? NOTICE.exec(evt.text) : null;
      if (!m || !reasonOf(m[1])) return false;
      held = { evt, text: evt.text, said: m[1] };
      return true;
    },
    /**
     * 跑完一轮。start(client, over) = 用这个进程跑一次（over 盖掉会话与提示），回 runPrompt 那种结果。
     */
    async run(start) {
      lane.running = true;
      try { return await turns(start); } finally { lane.running = false; }
    },
    /** 这一轮彻底完了（换过账号的也只收一次）。 */
    close() { if (tokens) noteTurnUsage(ctx, { own: true, tokens }); },
  };
  async function turns(start) {
    const moves = [], moved = (from, why) => {
      setActiveOwn(seat.member, AGENT, seat.accountId);
      moves.push({ to: seat.label, reason: why });
      send({ type: 'account_switch', own: true, from: from.id, to: seat.accountId, fromLabel: from.label, toLabel: seat.label, reason: why, sid, at: Date.now() });
    };
    // 当前账号还没恢复、首选的恢复了：这一轮一开始就换了
    const p = pickAgy(ctx, { model });
    if (p?.side === 'own' && p.from && p.accountId === seat.accountId) moved(p.from, p.reason);
    if (sid) await claim(client, sid);
    const once = async (over) => {
      held = null;
      const r = await start(client, over).catch((e) => ({ sessionId: sid || null, status: 'failed', isError: true, errorMsg: e?.message || String(e), text: '', usage: null }));
      lane.base ??= r.historyBase ?? null;
      tokens += Number(r.usage?.totalTokens) || 0;
      return r;
    };
    let r = await once({}), said = '';
    for (let hop = 0; ; hop++) {
      const why = await judge(r), clean = held ? { ...r, text: r.text.replace(held.text, ''), segText: String(r.segText || '').replace(held.text, '') } : r;
      if (!why) { if (held) send(held.evt); if (r.status === 'completed' && !held) clearCooling(seat.accountId, group); break; }
      said += clean.text;
      unsay();
      const way = hop < HOPS ? next() : null;
      if (!way) {
        const until = why === 'limit' ? cooling(seat.accountId, group)?.until || null : null;
        return { ...clean, text: said, status: 'failed', isError: true, said: true, errorMsg: SAY[why][seat.kind] || SAY[why], limit: { accountId: seat.accountId, kind: why, until }, moves };
      }
      const from = { id: seat.accountId, label: seat.label }, to = clientOf(way.to);
      if (sid) await claim(to, sid);
      [seat, client] = [way.to, to];
      onMove?.(client);
      if (sid) lane.started(sid);
      moved(from, sayWhy(why));
      if (said && !/\n\s*$/.test(said)) said += '\n\n';
      // 那句话已经在会话里了：再发一遍原文就成了两条，只请它接着做。连会话都没建起来的，才原样重发
      r = await once(sid ? { sessionId: sid, promptBlocks: [{ type: 'text', text: AGY_MOVED_PROMPT }] } : {});
    }
    // 跑着的时候换了账号的：排着的下一条要不要换过去，趁现在弄清楚
    await settleSeat(ctx, sid, { model, at: () => [seat.accountId] });
    return { ...r, text: said + (r.text || ''), moves };
  }
  gen.agyLane = lane;
  return lane;
}
