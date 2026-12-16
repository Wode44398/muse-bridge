// 引用会话（把会话块拖进输入框）：前端的纯函数部分。不依赖 Svelte 与浏览器——Node 测试里直接跑，state.svelte.ts 用它们。
import type { SessionRefView } from "./timeline-types.ts";
import { t } from "./i18n.ts";

export const MAX_SESSION_REFS = 3; // 与服务端 session-refs.ts 的 MAX_REFS 同值

// 历史里消息上的 refs（形状不对的不要，最多 MAX_SESSION_REFS 个）
export function sessionRefsFrom(raw: unknown): SessionRefView[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is { id: string; title: string } => !!r && typeof r.id === "string" && !!r.id && typeof r.title === "string")
    .slice(0, MAX_SESSION_REFS)
    .map((r) => ({ id: r.id, title: r.title }));
}

// 往输入框的引用里加一个。引用自己、超过上限的不加，给一句话；重复的不加、不打扰。
// 没加时 list 原样返回（同一个数组），调用方据此判断。
export function withSessionRef(
  list: SessionRefView[],
  ref: SessionRefView,
  selfId: string | null | undefined,
): { list: SessionRefView[]; note?: string } {
  if (!ref.id) return { list };
  if (selfId && ref.id === selfId) return { list, note: t("无法引用当前对话") };
  if (list.some((r) => r.id === ref.id)) return { list };
  if (list.length >= MAX_SESSION_REFS) return { list, note: t("每条消息最多引用 {n} 个对话", { n: MAX_SESSION_REFS }) };
  return { list: [...list, ref] };
}

// 别家（或另一个窗口）引进来的对话：bridge 把那段对话整理成一份 Markdown 当附件挂进来，存盘名就是类型标记——
// <时间戳>-chatref-<agent>~<会话 id>--<标题>.md（bridge 的 src/runtime/chat-ref.mjs 定的格式；同名不覆盖时服务端会在标题后加序号）。
// 认得出就画成「引用对话」卡、点开去那一家打开；认不出回 null（普通文件卡）。
export type ChatRefAgent = "claude" | "codex" | "agy" | "dimensio";
const CHAT_REF_RE = /^\d+-chatref-(claude|codex|agy|dimensio)~([A-Za-z0-9_-]{1,80}?)--(.*)\.md$/;
export function chatRefOf(path: string): { agent: ChatRefAgent; id: string; title: string } | null {
  const name = String(path || "").split(/[\/]/).pop() ?? "";
  const m = CHAT_REF_RE.exec(name);
  return m ? { agent: m[1] as ChatRefAgent, id: m[2], title: m[3] ?? "" } : null;
}
