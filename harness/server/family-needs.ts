// 会话协作：dimensio 开的 dimensio 子会话停在待批准 / 提问 / 计划卡片上时，告诉派它的会话。
// 那一轮没有收尾、不会有汇报，派活方只看得到「正在干活」。父会话在 bridge 那边的由 bridge 核心通知（runtime/session-family/needs.mjs），这里不管。
//   familyNeedsChanged(session)   在跑 / 等人变了（session/events.ts noteSessionStatus）
//   needLineOf(session)           此刻在等什么的一行话；没在等回 ""
import { randomUUID } from "node:crypto";
import type { Session } from "./session/types.ts";
import { collabWaiting } from "./bridge-collab.ts";
import { waitingOf } from "./session/events.ts";
import { defuseEnvelopes, tellParentWaiting, withdrawWaiting } from "./session-family.ts";

// 卡片刚出来先等一会儿：用户多半就在旁边，当场批掉的不必惊动派活方（与 bridge 核心同一个数）
const HOLD_MS = 10_000;
let holdMs = HOLD_MS;
export function _setNeedHold(ms = HOLD_MS): void { holdMs = ms; }

interface Watch { cardId: string; told: boolean; timer: NodeJS.Timeout }
const watches = new Map<string, Watch>();

const LEAD = { permission: "等待批准", plan: "等待确认计划", question: "等待回答" } as const;
export function needLineOf(s: Session | undefined): string {
  const w = s?.running ? collabWaiting(s) : null;
  if (!w) return "";
  if (w.userOnly) return "等待用户本人处理（助手无法代答）"; // 与 bridge 核心 src/collab/need.mjs needLine 同一句
  const what = w.kind === "plan" ? "" : [w.text, w.obj && !w.text.includes(w.obj) ? w.obj : ""].filter(Boolean).join(" — ");
  return LEAD[w.kind] + (what ? `：${defuseEnvelopes(what)}` : "");
}

// 会话状态广播里顺带调的：这里出错不能连累那一轮
export function familyNeedsChanged(s: Session): void {
  try { track(s); } catch (e) { failed(e); }
}
const failed = (e: unknown): void => console.log(`[family] 子会话的待处理卡片没能告诉派它的会话：${(e as Error).message}`);

function track(s: Session): void {
  const cardId = (s.running && waitingOf(s)?.id) || "";
  const old = watches.get(s.id);
  if (old?.cardId === cardId) return;
  if (old) {
    clearTimeout(old.timer);
    watches.delete(s.id);
    if (old.told) withdrawWaiting(s.id);
  }
  if (!cardId) return;
  const w: Watch = {
    cardId,
    told: false,
    timer: setTimeout(() => {
      if (watches.get(s.id) !== w) return;
      w.told = true;
      try { tellParentWaiting(s, needLineOf(s), randomUUID()); } catch (e) { failed(e); }
    }, holdMs),
  };
  w.timer.unref?.();
  watches.set(s.id, w);
}

export function _resetNeeds(): void {
  for (const w of watches.values()) clearTimeout(w.timer);
  watches.clear();
}
