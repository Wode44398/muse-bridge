// 会话协作的前端纯逻辑（服务端 server/session-family.ts；不碰 DOM / Svelte，服务端测试可以直接 import）：
//  · parseSessionText：harness 片段里认出服务端拼的信封（格式与 bridge 的 web/src/lib/sessionFamily.svelte.js 相同）——
//      <session-message from name title relation [agent call] [kind="brief"] nonce>正文</session-message>   别的会话发来的话 / 父会话派的任务
//      <side-sessions-event> … <note from name title status [agent call] [driver="user"] [receipt="1"] nonce>开头 400 字</note> … </side-sessions-event>
//          子会话汇报；带 receipt="1" 的是回执（你发给 bridge 那边会话的消息，对方这一轮处理完了），服务端单独拼一块
//      <session-hint>…</session-hint>   只给模型看，界面上不显示
//      <group-board group rev>…</group-board>   bridge 工作组的看板摘要（规划者被唤醒时接在整包末尾），只给模型看，界面上不显示
//    agent / call 只在发信方是 bridge 那边的一家时带（claude / agy / codex）；不带 = dimensio 自己的会话
//  · nestSessions：侧栏一个项目里的会话按父子关系排好（子会话紧跟在父会话下面、缩进），dimensio 会话开出去的 bridge 那边的子会话补一行
//  · toolSessionTarget：StartSession / SendMessage / ReadSession 的工具行要链到哪个会话
//  · agentOf / agentName：四家 agent 的归属与名称（同 bridge 的 web/src/lib/collab/agents.js）
export type BridgeAgent = "claude" | "agy" | "codex";
export type FamilyAgent = "dimensio" | BridgeAgent;

const BRIDGE_AGENTS: readonly string[] = ["claude", "agy", "codex"];
/** bridge 那边的三家之一（这个会话不在 dimensio 里，由 bridge 的那一家分页打开）。 */
export const isBridgeAgent = (v: unknown): v is BridgeAgent => typeof v === "string" && BRIDGE_AGENTS.includes(v);
/** 信封 / 台账 / 事件里的 agent 值 → 四家之一：认 claude / agy / codex，其余（含不带）回落 dimensio。 */
export const agentOf = (v: unknown): FamilyAgent => (isBridgeAgent(v) ? v : "dimensio");
const NAMES: Record<FamilyAgent, string> = { claude: "Claude", agy: "Antigravity", codex: "Codex", dimensio: "dimensio" };
/** 专名，不翻译、不进词条。 */
export const agentName = (a: FamilyAgent): string => NAMES[a] ?? a;

export interface FamilyLinkView {
  parent: string;
  parentTitle?: string;
  title: string;
  name: string;
  kind?: "fresh" | "fork";
  at?: number;
  agent?: string; // 这个子会话是 bridge 那边哪一家的（dimensio 会话开出去的）；dimensio 自己的不写
  parentAgent?: string; // 父会话是 bridge 那边哪一家的（它开过来的 dimensio 子会话）
  call?: string;
  projectName?: string;
  thread?: boolean; // 项目对话开出来的讨论串
}
export interface FamilyState {
  links: Record<string, FamilyLinkView>;
  inbox: Record<string, number>;
  working: string[];
}

// call / driver / receipt 只在信封上带了才有（dimensio ⇄ dimensio 的卡逐字段同原来）
export interface SessionNote {
  from: string;
  agent: FamilyAgent;
  name: string;
  title: string;
  status: string;
  call?: string;
  driver?: "user";
  receipt?: true;
  text: string;
}
export type SessionPart =
  | { kind: "message"; from: string; agent: FamilyAgent; name: string; title: string; relation: string; brief: boolean; call?: string; body: string }
  | { kind: "event"; receipt: boolean; notes: SessionNote[] } // receipt：这一块全是回执
  | { kind: "board"; group: string; rev: number; body: string }; // 看板摘要：界面上不显示，排在最后

const ATTR_RE = /([\w-]+)="([^"]*)"/g;
function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(ATTR_RE)) out[m[1]] = m[2];
  return out;
}
const CALL_RE = /^call_[0-9a-f]{8}$/;
const callOpt = (v: string | undefined): { call?: string } => (v && CALL_RE.test(v) ? { call: v } : {});

export function hasSessionEnvelope(text: string): boolean {
  return /<(session-message|side-sessions-event|group-board)\b/.test(text);
}

export function parseSessionText(text: string): { parts: SessionPart[]; rest: string } {
  const parts: SessionPart[] = [];
  if (!hasSessionEnvelope(text)) return { parts, rest: text };
  let rest = text.replace(/<session-hint>[\s\S]*?<\/session-hint>/g, "");
  // 看板块先拆：它的正文是计划与决定，不往里解析（里面长得像信封的标签服务端已改写成 ‹）
  const boards: SessionPart[] = [];
  rest = rest.replace(/<group-board\b([^>]*)>([\s\S]*?)<\/group-board>/g, (_, a: string, body: string) => {
    const x = attrs(a);
    boards.push({ kind: "board", group: x.group ?? "", rev: Number(x.rev) || 0, body: body.trim() });
    return "";
  });
  rest = rest.replace(/<session-message\b([^>]*)>([\s\S]*?)<\/session-message>/g, (_, a: string, body: string) => {
    const x = attrs(a);
    parts.push({ kind: "message", from: x.from ?? "", agent: agentOf(x.agent), name: x.name ?? "", title: x.title ?? "", relation: x.relation || "linked", brief: x.kind === "brief", ...callOpt(x.call), body: body.trim() });
    return "";
  });
  rest = rest.replace(/<side-sessions-event>([\s\S]*?)<\/side-sessions-event>/g, (_, inner: string) => {
    const notes: SessionNote[] = [];
    for (const m of inner.matchAll(/<note\b([^>]*)>([\s\S]*?)<\/note>/g)) {
      const x = attrs(m[1]);
      notes.push({
        from: x.from ?? "",
        agent: agentOf(x.agent),
        name: x.name ?? "",
        title: x.title ?? "",
        status: x.status || "done",
        ...callOpt(x.call),
        ...(x.driver === "user" ? { driver: "user" as const } : {}),
        ...(x.receipt === "1" ? { receipt: true as const } : {}),
        text: m[2].trim(),
      });
    }
    // 一块里要么全是汇报、要么全是回执（服务端 eventBlock / receiptBlock 各拼各的）
    parts.push({ kind: "event", receipt: notes.length > 0 && notes.every((n) => n.receipt), notes });
    return "";
  });
  parts.push(...boards);
  return { parts, rest: rest.trim() };
}

// 任务说明里的「【背景】/【任务】」小标题拆成段落（父会话派任务时服务端这样拼；两边的 agent 同一格式）
export function briefSections(body: string): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  for (const m of body.matchAll(/【(背景|任务)】\s*([\s\S]*?)(?=【(?:背景|任务)】|$)/g)) out.push({ label: m[1], text: m[2].trim() }); // i18n-ignore：与服务端拼的小标题匹配
  return out.length ? out : [{ label: "", text: body }];
}

// ── 侧栏：父子缩进 ───────────────────────────────────────────────────────────
export type NestedRow<T> =
  | { key: string; depth: number; s: T; foreign?: undefined }
  | { key: string; depth: number; s?: undefined; foreign: { id: string; agent: BridgeAgent; title: string; working: boolean } };

// rows 是一个项目里的会话（已按侧栏顺序）；子会话跟在父会话下面（父会话不在这一组里的——开到别的项目、或父会话在 bridge 那边的——照常是顶层行）。
// 搜索过滤之后子会话命中、父会话没命中：子会话照旧顶层显示。
export function nestSessions<T extends { id: string }>(rows: T[], fam: FamilyState): NestedRow<T>[] {
  const ids = new Set(rows.map((r) => r.id));
  const kids = new Map<string, T[]>();
  const top: T[] = [];
  for (const r of rows) {
    const p = fam.links[r.id]?.parent;
    if (p && p !== r.id && ids.has(p)) (kids.get(p) ?? kids.set(p, []).get(p)!).push(r);
    else top.push(r);
  }
  // 父会话开出去的 bridge 那边的子会话（Claude / Antigravity / Codex，不在 dimensio 的会话列表里）：补一行，点开去那一家的分页
  const foreignKids = new Map<string, { id: string; agent: BridgeAgent; title: string; at: number }[]>();
  for (const [id, l] of Object.entries(fam.links)) {
    if (!isBridgeAgent(l.agent) || !ids.has(l.parent)) continue;
    (foreignKids.get(l.parent) ?? foreignKids.set(l.parent, []).get(l.parent)!).push({ id, agent: l.agent, title: l.title, at: l.at ?? 0 });
  }
  const working = new Set(fam.working);
  const out: NestedRow<T>[] = [];
  const seen = new Set<string>();
  const walk = (r: T, depth: number) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({ key: r.id, depth, s: r });
    // 子会话按派生先后（台账里的 at）排
    const ch = (kids.get(r.id) ?? []).slice().sort((a, b) => (fam.links[a.id]?.at ?? 0) - (fam.links[b.id]?.at ?? 0));
    for (const c of ch) walk(c, Math.min(depth + 1, 3));
    for (const c of (foreignKids.get(r.id) ?? []).sort((a, b) => a.at - b.at)) {
      out.push({ key: `${c.agent}:${c.id}`, depth: Math.min(depth + 1, 3), foreign: { id: c.id, agent: c.agent, title: c.title, working: working.has(c.id) } });
    }
  };
  for (const r of top) walk(r, 0);
  for (const r of rows) if (!seen.has(r.id)) walk(r, 0); // 环（不该有）也别丢行
  return out;
}

// ── 工具行链到的会话 ──────────────────────────────────────────────────────────
const SESSION_TOOLS = new Set(["StartSession", "SendMessage", "ReadSession", "StopSession", "MarkResolved", "ConfigureSession", "ManageSession"]);
export function isSessionTool(name: string): boolean {
  return SESSION_TOOLS.has(name);
}

// StartSession：开出来的那个（family_link 事件 / 历史里 tool_result.meta.family）；SendMessage / ReadSession：参数 to
//（id、name、"parent"，或 bridge 那边会话的 <agent>:<id>）按台账认。认不出来就不链；调用号（call_…）、工作组（grp_…）不是会话，不链。
const AGENT_REF_RE = /^([a-z][a-z0-9-]{1,15}):([A-Za-z0-9_-]{8,100})$/;
export function toolSessionTarget(
  item: { name: string; args?: Record<string, unknown>; family?: { child?: string; target?: string; title?: string; agent?: string } },
  currentId: string | null,
  fam: FamilyState,
): { id: string; agent: FamilyAgent; title: string } | null {
  const linkTitle = (id: string) => fam.links[id]?.title || "";
  // to 写成 <agent>:<id>（只认 bridge 那边的三家，同服务端 resolveTarget）：agent 作为台账认不出时的归属
  const raw = String(item.args?.to ?? "").trim();
  const ref = AGENT_REF_RE.exec(raw);
  const refAgent = ref && isBridgeAgent(ref[1]) ? ref[1] : null;
  const to = refAgent && ref ? ref[2] : raw;
  // 台账：链接上标着的 → 「某个 dimensio 会话的父会话是 bridge 那边的」→ to 上写的那一家 → dimensio
  const agentFor = (id: string): FamilyAgent => {
    const l = fam.links[id];
    if (isBridgeAgent(l?.agent)) return l.agent;
    if (!l) {
      const kid = Object.values(fam.links).find((x) => x.parent === id && isBridgeAgent(x.parentAgent));
      if (kid) return agentOf(kid.parentAgent);
      if (refAgent && id === to) return refAgent;
    }
    return "dimensio";
  };
  const hit = (id: string) => (id ? { id, agent: agentFor(id), title: linkTitle(id) || (item.family?.title ?? "") } : null);
  if (item.name === "StartSession") {
    const id = item.family?.child ?? "";
    if (!id) return null;
    const own = agentOf(item.family?.agent);
    return { id, agent: own !== "dimensio" ? own : agentFor(id), title: item.family?.title || linkTitle(id) };
  }
  if (!isSessionTool(item.name)) return null;
  if (item.family?.target) return hit(item.family.target);
  if (!to) return null;
  if (refAgent) return hit(to); // 显式写了是 bridge 那边哪一家的哪个会话：照它链（结果回来后 family.target 再校准）
  if (to === "parent") return currentId ? hit(fam.links[currentId]?.parent ?? "") : null;
  if (fam.links[to] || Object.values(fam.links).some((l) => l.parent === to)) return hit(to);
  const byName = Object.entries(fam.links).find(([, l]) => l.name === to);
  if (byName) return hit(byName[0]);
  if (to.length >= 8) {
    const byPrefix = Object.keys(fam.links).find((id) => id.startsWith(to));
    if (byPrefix) return hit(byPrefix);
  }
  return null;
}
