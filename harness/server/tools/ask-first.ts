// 「先问我」（bridge 协作空间的 askFirst，第 3 期）：开会话、给别的会话发消息之前弹一张问答卡。三个入口同一口径——
// StartSession / SendMessage（tools/sessions.ts）、BridgeCall 调 chat.send（tools/bridgeapi.ts）：
//   · 空间开着「先问我」时每次都问：卡在工具自己里面弹（AskUserQuestion 的同一张卡），不走权限层——没有「本会话都允许」，
//     完全放行（bypass）档也照问；没人能答（无头、离开模式、超时）= 不放行；
//   · 空间外、没开「先问我」：不问，行为不变。
// 卡上给人看的文字（标题、问句、选项说明）用中性术语，逐字对齐 bridge 核心那张卡（src/mcp/session-tools.mjs 的 startQuestion、
// ASK_START_PREFIX / ASK_SEND_PREFIX / ASK_SKIP，主干 0a878a8c）：标题「派发确认」；问句「dimensio 请求<what>，是否允许？」——
// what 是「新建 <家> 会话「标题」」（同家不带家名）或「向 <家> 会话「…」发送一条消息」；「允许」的说明是「任务说明：」/「发送内容：」
// 加正文开头，「不允许」的说明是「跳过此步骤」。
// 它们只进卡片（以及 bridge 通览上「待回复」那一行），不进模型看到的文本；模型拿到的是选中的选项名（「允许」/「不允许」，
// 下面按它判、拒绝提示里原样带上，不改）和 ASK_FIRST_DECLINED 的英文说明。
// 本模块只依赖 collab-config.ts（不碰 session-family：bridgeapi 走工具表，引它会成环）。
import type { ToolContext } from "./types.ts";
import { userOnlyCards, type CollabSpace } from "../collab-config.ts";

// 同 bridge 核心 src/mcp/session-tools.mjs（两边要一起改）
export const ASK_SEND_PREFIX = "发送内容：";
export const ASK_START_PREFIX = "任务说明：";
export const ASK_SKIP = "跳过此步骤";

/**
 * space = 发起会话所在的协作空间（调用方按工作区查好）；what = 要做的事、写明对象（「向 Antigravity 会话「1a2b3c4d」发送一条消息」，问句是「dimensio 请求<what>，是否允许？」）；
 * detail = 要发的内容 / 交代的任务（askFirstDetail 截好的开头），放在「允许」那一项的说明里，没给就是「仅允许本次」。
 * 返回 null = 不用问；{ go } = 用户的决定。
 */
export async function askFirstCard(ctx: ToolContext, space: CollabSpace | null, what: string, detail?: string): Promise<{ go: boolean; why?: string } | null> {
  if (!space?.askFirst) return null;
  if (!ctx.askUser) return { go: false, why: "nobody" };
  const res = await ctx.askUser(
    [
      {
        header: "派发确认",
        question: `dimensio 请求${what}，是否允许？`,
        multiSelect: false,
        options: [
          { label: "允许", description: detail || "仅允许本次" },
          { label: "不允许", description: ASK_SKIP },
        ],
      },
    ],
    ctx.callId,
  );
  if (res.away) return { go: false, why: "away" };
  if (res.timedOut) return { go: false, why: "timeout" };
  if (res.cancelled) return { go: false, why: "cancelled" };
  const pick = res.answers[0]?.selected?.[0] ?? "";
  return { go: pick === "允许", why: pick };
}

/**
 * 管会话时要用户点头的那一步（放宽权限、不可撤回的删除）：不看协作空间，每次都问。question 是整句问句（bridge 内核拼好的，或
 * session-manage.ts 按同一口径拼的「dimensio 请求…，是否允许？」），detail 放在「允许」那一项的说明里。没人能答 = 不放行。
 */
export async function confirmCard(ctx: ToolContext, question: string, detail?: string): Promise<{ go: boolean; why?: string }> {
  if (!ctx.askUser) return { go: false, why: "nobody" };
  const res = await ctx.askUser(
    [
      {
        header: "操作确认",
        question,
        multiSelect: false,
        ...(userOnlyCards() ? { userOnly: true } : {}),
        options: [
          { label: "允许", description: detail || "仅允许本次" },
          { label: "不允许", description: ASK_SKIP },
        ],
      },
    ],
    ctx.callId,
  );
  if (res.away) return { go: false, why: "away" };
  if (res.timedOut) return { go: false, why: "timeout" };
  if (res.cancelled) return { go: false, why: "cancelled" };
  const pick = res.answers[0]?.selected?.[0] ?? "";
  return { go: pick === "允许", why: pick };
}

export const ASK_FIRST_DECLINED =(why: string | undefined, what: string): string =>
  `Not done: this folder is a collaboration space with "ask me first" on, and the user did not allow ${what} (${why || "no answer"}). Do not retry it on your own; tell the user in a sentence what you wanted to do, and carry on with the rest.`;

/**
 * 卡上「允许」那一项的说明：固定前缀（发消息「发送内容：」、开会话「任务说明：」，同核心）+ 正文开头 200 字，空白压成一个空格。
 * 前缀是固定的：正文由模型写，开头可以写成误导的话（「只是读一下」），前缀让用户看得出下面是要发出去的原文。正文为空 = 不给说明。
 */
export function askFirstDetail(text: unknown, prefix = ASK_SEND_PREFIX, max = 200): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return prefix + (t.length > max ? t.slice(0, max) + "…" : t);
}
