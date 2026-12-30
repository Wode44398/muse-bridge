// 这次操作是不是「从某个会话里」调的（协作第 3 期整分支审查 G-核 K2）：
//   · 进程内工具：Claude 会话的 mcp__bridge__call（env.via === 'mcp'；首轮还没有会话 id 的新会话也是 'mcp'）、
//     agy / Codex 的工具中枢复用同一套工具（带 env.instance）；
//   · 同机实例凭据（dimensio 的 harness 等，http.mjs 给 env.instance）；
//   · 带了会话 id 的（env.sessionId）。
// 外部 HTTP 调用（用户自己的令牌 / agent 密钥：via 'http'、没有 instance）与插件（via 'plugin'）不算。
// 用途：给会话的精简视图、缺省值分流（collab.groups / board / board_set、collab.memory 等）、chat.send 走会话间信封。
// 12-13 起不再拿它拒绝操作：用户在界面里能做的，会话里调也能做（原来拦的协作空间开关 / 上限、「先问我」的卡、工作组建 / 改 / 接任、擅长表都放开了）。
//
// sessionCaller(ctx, env)：这次调用来自哪个会话（chat.send 走内核、collab.board_set 认角色都用它；第 4 期 G3 从 ops/chat-collab.mjs 挪来，
// 那边转导出）。

import { findGenBySession } from '../runtime/gen.mjs';
import { getDriver } from '../collab/drivers.mjs';

export function calledFromSession(env) {
  return !!env && (env.via === 'mcp' || !!env.instance || !!env.sessionId);
}

/**
 * 12-06 审查第 7 条：chat.send 在「认不出是哪个会话」时的去向（sessionCaller 回 null 时调；认得出的走内核信封，不经这里）。
 *
 *   来源                                         去向        说明
 *   Claude 会话（via 'mcp'、没有 instance）       'reject'    拿不到会话 id 正常走不到；走到了就拒（稍后重试），不回落成以用户身份原文发出
 *   agy（instance 'agy'，进程内工具中枢）         'reject'    工具调用绑在归属的那一轮上（找不到就 409、不执行），正常走不到；防御
 *   Codex（instance 'codex'，进程内工具中枢）     'reject'    同上（checkCaller 要求轮在、线程对得上）；防御
 *   dimensio（instance 'dimensio'，实例凭据）     'external'  没带 X-Bridge-Session 头：可能是不属于任何会话的正当发送（子 agent、工作流、
 *                                                            定时任务），不拒，但正文过 neutralizeExternal，不能原样带着伪造的信封进别的会话
 *   外部 HTTP（用户令牌 / agent 密钥）与插件       'external'  照发，正文过 neutralizeExternal（剥转发前缀、改写内核专用标签）
 *   主机密钥（instance 'host'）                   'as-is'     既定的信任对象
 *   内核自己拼的（env.kernelText：建组 / 接任）    'as-is'     接任那条带真的 <group-board>，不能改写
 */
const REJECT_INSTANCES = new Set(['agy', 'codex']);
export function unboundSendMode(env = {}) {
  if (!env) return 'as-is';
  if (env.kernelText === true) return 'as-is';
  if (env.instance) {
    if (REJECT_INSTANCES.has(env.instance)) return 'reject';
    if (env.instance === 'dimensio') return 'external';
    return 'as-is';
  }
  if (env.via === 'mcp') return 'reject';
  return 'external';
}

const SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
// 别家的会话经 bridge 操作来的：env.instance 是它的名字（进程内工具中枢 / 同机实例凭据）。不在表里的（'host' 等）不算会话
const SESSION_AGENTS = new Set(['agy', 'codex', 'dimensio']);
// gen 表的键：Claude 是身份 key，agy / Codex 各自加前缀（modules/agy presence.agyGenKey、modules/codex gen.codexGenKey）
export const genKeyOf = (agent, key) => (agent === 'claude' ? key : `${agent}:${key}`);
export const genOf = (ctx, agent, sid) => { try { return findGenBySession(genKeyOf(agent, ctx.key), sid); } catch { return null; } };

/**
 * 这次调用来自哪个会话：{ agent, sid, cwd, gen } 或 null（外部调用 / 认不出）。
 * 要有 env.sessionId（进程内工具带这一轮的会话；dimensio 经 X-Bridge-Session，http.mjs 只对实例凭据认）；
 * 那一家：没有 env.instance 是 Claude，instance 是 agy / codex / dimensio 就是那一家，别的（'host' 等）认不出。
 */
export function sessionCaller(ctx, env = {}) {
  const sid = String((env && env.sessionId) || '');
  if (!ctx || !ctx.dataDir || !SID_RE.test(sid)) return null;
  const agent = env.instance ? (SESSION_AGENTS.has(env.instance) ? env.instance : '') : 'claude';
  if (!agent) return null;
  const g = genOf(ctx, agent, sid);
  let cwd = '';
  try {
    if (agent === 'claude') cwd = (g && (g.collabCwd || g.cwd)) || '';
    else cwd = String(getDriver(agent)?.sessionCwd?.(ctx, sid) || (g && g.cwd) || '');
  } catch { cwd = ''; }
  return { agent, sid, cwd, gen: g && !g.done ? g : null };
}

/** 内部请求带上「出自哪个会话」的头（路由那边 runtime/identity.mjs requestActor 认）；认不出会话就不带。 */
export function actorHeaders(ctx, env) {
  let me = null;
  try { me = sessionCaller(ctx, env); } catch { me = null; }
  return me ? { 'x-bridge-actor': `${me.agent}:${me.sid}` } : {};
}
