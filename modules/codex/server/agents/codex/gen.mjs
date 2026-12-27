// 一轮的缓冲（gen）：SSE 订阅、心跳、断线重连重放、结束后保留。
// 同一身份可以同时跑多个会话；同一会话同时只有一轮（tryStartGen 的 singleSession）。

import { writeSseHeaders, startMultiHeartbeat } from '@bridge/core/runtime/sse.mjs';
import {
  tryStartGen, clearCurrentGenIfMatches, genEmit, genSubscribe, genFinish,
} from '@bridge/core/runtime/gen.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { noticeCodexEnd } from './notices.mjs';
import { relayOfGen } from '../../tools/relay-text.mjs';
import { phoneSayTap } from '@bridge/core/runtime/phone-say.mjs';

export function codexGenKey(key = 'admin') { return `codex:${key}`; }

// 移动端切后台 / 换网络常常几分钟，完成的轮比 Claude 默认留得久一些，回来还能整轮重放
const KEEP_DONE_MS = 5 * 60_000;

/** 从外面停下一轮，收尾时说 text（不写成「任务已停止」）。 */
export function stopGen(gen, text) { gen.stopText ||= text; try { gen.abort.abort(); } catch {} }

/** 并发上限：管理员不限；成员每人 memberMaxRuns 轮（默认 1）。 */
export function runLimits(ctx, settings = {}) {
  if (ctx?.kind === 'admin') return {};
  const n = Number(settings.memberMaxRuns);
  return { maxPerKey: Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1 };
}

const REFUSED = {
  session: '这个会话已有任务正在执行，请等待完成或先停止',
  'per-key': '同时进行的 Codex 任务已达上限，请等其中一个完成',
  global: '服务器上同时进行的 Codex 任务已达上限，请稍后再试',
};

// 总线 codex.run：这个身份的所有设备都知道哪个 Codex 会话开跑 / 收尾了（包括 Codex 自己续跑的轮），据此亮在跑点、去 attach
// 会话协作转来的消息开的轮（前端落地方案 S8）：userText 换成信封正文的摘要（不再是截断的「转来」前缀 + 信封原文），
// 另带 relaySource = 结构化来源（sourceOfEnvelope 的结果；source 这个键已经是「chat / codex」那个字符串，不改它）。
// CI 事件之类不是会话信封的转来消息照旧。
export function publishRun(ctx, gen) {
  if (!ctx?.key) return;
  const relay = relayOfGen(gen);
  busPublish(ctx.key, {
    type: 'codex.run', sessionId: gen.sessionId || null, live: !gen.done, startedAt: gen.startedAt || 0,
    userText: relay && relay.digest ? relay.digest : String(gen.userText || '').slice(0, 200), source: gen.source || 'chat', accountId: gen.accountId || null,
    ...(relay ? { relaySource: relay.source } : {}),
  });
}

/**
 * 占一个 gen 槽并开 SSE。占不到回 409 并返回 null。
 * res 为 null = 没有发起请求的连接（认领 Codex 自己续跑的轮、会话协作转来的消息、自动修复叫醒）：不开 SSE，
 * 只进 gen 表，事件照常进缓冲，设备经 /api/codex/attach 整轮重放；占不到直接返回 null。
 * @param {{ sessionId:string|null, projectId:string|null, userText:string, accountId:string, limits?:object, source?:string }} o
 */
export function openCodexGen(req, res, ctx, { sessionId, projectId, userText, accountId, limits = {}, source = 'chat' }) {
  const key = codexGenKey(ctx?.key || 'admin');
  let settle;
  const gen = {
    agent: 'codex',
    sessionId: sessionId || null,
    projectId: projectId || null,
    accountId: accountId || null,
    userText,
    events: [],
    subscribers: new Set(),
    abort: new AbortController(),
    done: false,
    startedAt: Date.now(),
    source,
    settled: new Promise((resolve) => { settle = resolve; }),
  };
  const slot = tryStartGen(key, gen, { singleSession: true, ...limits });
  if (!slot.ok) {
    if (res) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: REFUSED[slot.reason] || REFUSED.session, reason: slot.reason }));
    }
    return null;
  }
  if (res) {
    writeSseHeaders(res);
    genSubscribe(gen, res);
  }
  const hb = startMultiHeartbeat(gen.subscribers);
  let announced = false;
  const announce = () => { if (!announced && gen.sessionId) { announced = true; publishRun(ctx, gen); } };
  announce();
  return {
    key,
    gen,
    // phoneSayTap：这一轮动过手机时把 Codex 说的话推到那台手机上，轮末放租约（核心 runtime/phone-say.mjs）
    send: (obj) => { genEmit(gen, obj); if (obj?.type === 'session') announce(); phoneSayTap(ctx?.key || 'admin', gen.sessionId, obj); },
    close: () => {
      clearInterval(hb);
      genFinish(gen);
      settle();
      publishRun(ctx, gen);
      try { noticeCodexEnd(ctx, gen); } catch (e) { console.log('[codex] 收尾通知没发出去：', e?.message || e); }
      setTimeout(() => { clearCurrentGenIfMatches(key, gen); }, KEEP_DONE_MS).unref?.();
    },
  };
}
