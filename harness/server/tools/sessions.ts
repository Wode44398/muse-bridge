// 会话协作的四件工具：StartSession / SendMessage / ListSessions / ReadSession（运行时在 ../session-family.ts）。
// 另有管会话的三件：ConfigureSession（改设置，不停不重开）、StopSession（停下它这一轮；项目对话的协调者另有一版讲「讨论串」的说明）、
// ManageSession（会话全貌、改名 / 归档 / 删除 / 压缩 / 回退 / 替它答卡），执行在 ../session-manage.ts。它们追加在工具表末尾（registry.ts），
// 不动前面工具清单的前缀。
// 语义对齐 bridge 里 Claude 的 mcp__sessions__start_session / send_message / list_sessions / read_session（src/mcp/session-tools.mjs），
// 档位（偏好 collab.newSessionPolicy）三种：
//   ask（默认）：user_asked 直接开；offer（用户提了件与手头无关的事）/ own_initiative（自己发现值得单开的后续）弹一张问答卡问用户，
//        选了「新会话 / 开始」才开——dimensio 没有 Claude 那套提议卡台账，卡就是 AskUserQuestion 的同一张卡（会挂住这一轮）；
//   direct：offer / own_initiative 也不问直接开（每条用户消息之后的自动名额 AUTO_MAX 默认不限；超了 / 同时在跑到上限退回问卡）；
//   onRequest：只有 user_asked。
// 工具说明按建会话时的档位写（def 是 getter，buildState 取一次定下，之后这个会话的工具表不再变）；执行时现读档位。
// 不是用户在这里发起的轮（会话间唤醒 / 派生 / 重启续跑 / 目标续跑）：ask / onRequest 档不开新会话（官方 “doesn't start sessions on turns it continues by itself”）；
// direct 档（12-13）和用户在场的轮一视同仁（规划者被汇报叫醒后照常派活），只是没人能答卡：该退回问卡时照实回一句、不挂卡。
import type { PermissionView, Tool, ToolContext, ToolRunResult } from "./types.ts";
import { fail, ok } from "./types.ts";
import type { JsonObjectSchema } from "../agent/turn.ts";
import { prefValue } from "../prefs.ts";
import {
  AUTO_MAX,
  agentOf,
  autoStartCount,
  bridgeFamilyAvailable,
  configureChild,
  coordinatorMaySpawn,
  familyLink,
  nobodyHere,
  noteAutoStart,
  projectChoices,
  readReport,
  relatedSessions,
  resolveTarget,
  sendMessage,
  sessionSpace,
  spawnChild,
  spawnLimit,
  stopChild,
  type SpawnArgs,
  type SpawnResult,
} from "../session-family.ts";
import { askFirstCard, askFirstDetail, ASK_FIRST_DECLINED, ASK_START_PREFIX, confirmCard } from "./ask-first.ts";
import { manageFrom, OLD_BRIDGE, type Confirm, type ManageOutcome } from "../session-manage.ts";
import { agentEnum, agentLabel, bridgeAgents, collabConfig, isBridgeSide, spaceOf } from "../collab-config.ts";
import { isProjectSession, projectState, updateProject } from "../project-mode.ts";
import { noteListChanged } from "../session.ts";
import { EFFORT_ORDER } from "../catalog.ts";

const MIN_BACKGROUND = 80; // fresh 的 background 下限（官方同款）
const MAX_BRIEF = 32_000;
type Policy = "ask" | "direct" | "onRequest";
const policyNow = (): Policy => {
  const v = prefValue<string>("collab.newSessionPolicy");
  return v === "direct" || v === "onRequest" ? v : "ask";
};

// ── 说明 ─────────────────────────────────────────────────────────────────────
const HEAD = `Start a separate session for a piece of work while you stay with the user — a real session the user can open from the sidebar (nested under this one), talk to and stop.
When it ends a turn, none of your other sessions is still working and you are idle, you are continued with a <side-sessions-event> quoting the first 400 characters of its latest reply — so never poll or wait for it: tell the user it is handed off and end your turn (or carry on with other work).`;

// 函数而不是常量：本模块与 session-family.ts → session.ts → tools/registry.ts 成环，模块顶层不能碰那边导出的 AUTO_MAX
const initiationText = (policy: Policy): string => ({
  ask: `\`initiation\` says whose task it is:
- "user_asked": the user told you in words to run this separately / in parallel / in the background ("开个会话做…", "另开一个对话去…", "并行做这几件事") → it starts now.
- "offer": the user's latest message asks for a task that does not belong to what this session is doing → the user gets a card "New session / Do it here" and this call waits for the answer; give the full prompt + background so it can start right away. If they pick "here", do it here.
- "own_initiative": real follow-up work you noticed yourself that the user has not asked for (an out-of-scope fix, the next step your answer recommends) → the user gets a card "Start / Not now" with your tldr; nothing runs unless they start it. At most one per turn, never the same thing twice, never what you are about to do anyway.
A task the user's message tells you to do is never "own_initiative". Quick things (a question, a read, one edit, a few tool calls) stay here.`,
  direct: `The user's setting is "start directly": no cards — the user has already said yes to new sessions, so a task that belongs in its own session starts there at once instead of being done here. \`initiation\` says whose task it is:
- "user_asked": the user told you in words to run this separately / in parallel / in the background.
- "offer": the user's latest message asks for a task that does not belong to what this session is doing → do NOT do it here: start it now, tell the user in one sentence, and end the turn.
- "own_initiative": real follow-up work you noticed yourself that is worth its own session → it starts now too; one call per independent piece, never what you are about to do anyway.
${Number.isFinite(AUTO_MAX) ? `At most ${AUTO_MAX} sessions start this way after each user message; beyond that, or when too many sessions are running, the user is asked with a card.` : "When too many sessions are running, the user is asked with a card instead."} A task the user's message tells you to do is never "own_initiative". Quick things stay here.`,
  onRequest: `The user's setting allows a new session only when they ask for one: call this only when the user told you in words to run something separately / in parallel / in the background (\`initiation\` "user_asked"). Never propose sessions yourself — mention a follow-up in one sentence of your reply instead.`,
})[policy];

const tail = (bridge: boolean) => `- prompt: the brief — the task, the files or area, what "done" looks like (file paths and identifiers in backticks).
- context "fresh" (default): the new session sees only your prompt + background, so background is required (at least ${MIN_BACKGROUND} characters: overall goal, decisions so far, constraints, how this piece fits). "fork": it starts from a copy of this conversation (up to the user's latest message) + your prompt.
- project ("fresh" only): run it in another of the user's projects — its folder — instead of this session's folder. Name or id from ListSessions. It is still your child session: its report comes back the same way and SendMessage works.${bridge ? agentLine() : ""}
- model: optionally a cheaper model id of the same provider for mechanical or read-only work.
- The session works in this same folder unless project says otherwise — say which files are its own if you keep editing here.
Later instructions go through SendMessage, never a new session for the same task.`;

// agent 参数那一行：拿到过 bridge 的协作配置就按配置列每一家（标签 + 适合派什么活）；拿不到照第 3 期之前只说 Claude
const CLAUDE_LINE = `
- agent: "dimensio" (default) or "claude" — "claude" opens it as a Claude session in bridge (Claude Code with its own tools and the user's Claude subscription; "fresh" only, project = one of the user's Claude projects). Use it when the user asks for Claude, or the piece needs something only Claude has. Reports, SendMessage and ReadSession work the same.`;
function agentLine(): string {
  if (!collabConfig()) return CLAUDE_LINE;
  const list = bridgeAgents();
  if (!list.length) return "";
  const each = list.map((a) => `"${a.id}" = ${a.label}${a.hint ? ` (${a.hint})` : a.id === "claude" ? " (Claude Code with its own tools and the user's Claude subscription)" : ""}`).join("; ");
  return `
- agent: "dimensio" (default) or another agent in bridge — ${each}. A non-dimensio agent opens it as that agent's session in bridge ("fresh" only, project = one of that agent's projects); the user finds it in that agent's page. Use one when the user asks for it, or the piece needs something only it has. For such a session model is that agent's own model id, or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" to pick by difficulty without knowing its ids — bridge resolves it for that agent (its dispatch ladder, or its default model with a matching effort; never fails). Reports, SendMessage and ReadSession work the same.`;
}

function startSchema(policy: Policy, bridge: boolean): JsonObjectSchema {
  const props: Record<string, unknown> = {
    initiation: {
      type: "string",
      enum: policy === "onRequest" ? ["user_asked"] : ["user_asked", "offer", "own_initiative"],
      description: policy === "onRequest" ? 'Always "user_asked".' : 'Who wants this session: "user_asked", "offer" or "own_initiative" (see the tool description).',
    },
    title: { type: "string", description: "Under 60 characters; names the task. Shown in the sidebar and on the card." },
    prompt: { type: "string", description: "The brief: the task, the files or area, what done looks like." },
    background: { type: "string", description: `Required with context "fresh" (at least ${MIN_BACKGROUND} characters): overall goal, decisions and constraints so far — for someone who has not seen this conversation.` },
    context: { type: "string", enum: ["fresh", "fork"], description: '"fresh" (default) or "fork".' },
    project: { type: "string", description: '"fresh" only: another of the user\'s projects (name or id from ListSessions). Omit to stay in this folder.' },
    model: { type: "string", description: "Optional model id (same provider) for this session. Omit to inherit." },
    name: { type: "string", description: 'Optional short handle ([a-z0-9-], ≤24), e.g. "api-tests". Derived from the title when omitted.' },
  };
  if (policy !== "onRequest") props.tldr = { type: "string", description: '"own_initiative" only: one line shown on the card — why you suggest it now. No file paths or code.' };
  if (bridge) {
    const ids = agentEnum();
    if (ids.length > 1) props.agent = { type: "string", enum: ids, description: collabConfig() ? `"dimensio" (default) or another agent in bridge: ${ids.filter((x) => x !== "dimensio").map((x) => `"${x}" (${agentLabel(x)})`).join(", ")}.` : '"dimensio" (default) or "claude" — a Claude session in bridge.' };
  }
  return { type: "object", properties: props, required: ["initiation", "title", "prompt"], additionalProperties: false } as JsonObjectSchema;
}

// ── 结果文本 ─────────────────────────────────────────────────────────────────
function startedText(r: Extract<SpawnResult, { ok: true }>): string {
  const where = isBridgeSide(r.agent)
    ? ` It is ${r.agent === "claude" ? "a Claude" : `an ${agentLabel(r.agent)}`} session in bridge — the user finds it in the ${agentLabel(r.agent)} page's sidebar; it cannot see this conversation or your uncommitted state, only your brief.`
    : r.project
      ? ` It works in the project "${r.project.name}" (${r.project.path}) and cannot see your files; in the sidebar it is listed under that project.`
      : " It works in this same folder.";
  return `Started the session "${r.title}" (id: ${r.id}, name: ${r.name}); it is working in the background and the user can open it from the sidebar.${where} When it ends its turn you get a <side-sessions-event> automatically — do not poll or wait: tell the user in a sentence that it is handed off, then end your turn (or carry on with other work here). Further instructions: SendMessage(to: "${r.name}").${r.note ? ` Note: ${r.note}` : ""}`;
}

function briefError(a: SpawnArgs): string {
  if (!a.prompt) return "prompt is required: the complete brief for the new session (the task, the files or area, what done looks like).";
  if (a.context === "fork" && a.project) return 'project only works with context "fresh": a fork carries this conversation and stays in this folder. To start it in another project use "fresh" and put what it needs to know in background.';
  if (a.context === "fork" && isBridgeSide(a.agent)) return `agent "${a.agent}" only works with context "fresh": a ${agentLabel(a.agent)} session cannot read this dimensio conversation. Use "fresh" and write what it needs into background.`;
  if (a.context !== "fork" && (a.background ?? "").length < MIN_BACKGROUND)
    return `With context "fresh" the new session cannot see this conversation, so background needs at least ${MIN_BACKGROUND} characters: the overall goal, decisions and constraints so far, where this piece fits. Add it, or use context "fork".`;
  if (a.prompt.length + (a.background ?? "").length > MAX_BRIEF) return `The brief plus background is too long (> ${MAX_BRIEF} characters): trim it — the new session reads files itself.`;
  return "";
}

const linkEvent = (ctx: ToolContext, parent: string, r: Extract<SpawnResult, { ok: true }>) => ({
  e: "family_link" as const,
  parent,
  child: r.id,
  title: r.title,
  name: r.name,
  agent: r.agent,
  ...(ctx.callId ? { toolId: ctx.callId } : {}),
});

async function start(ctx: ToolContext, sid: string, a: SpawnArgs): Promise<ToolRunResult> {
  const r = await spawnChild(sid, a);
  if (!r.ok) return fail("session not started", `Could not start the session: ${r.reason}`);
  return {
    ok: true,
    summary: `started session: ${r.title}`,
    outcome: isBridgeSide(r.agent) ? `已开出 ${agentLabel(r.agent)} 会话「${r.title}」` : `已创建子会话「${r.title}」`,
    content: [{ t: "text", text: startedText(r) }],
    meta: { family: { child: r.id, title: r.title, name: r.name, agent: r.agent } },
    events: [linkEvent(ctx, sid, r)],
  };
}

// 问用户（ask 档的 offer / own_initiative；direct 档超了自动名额也退到这里）。返回 true = 用户要开
async function askUser(ctx: ToolContext, a: SpawnArgs, initiation: string, tldr: string): Promise<{ go: boolean; why?: string }> {
  if (!ctx.askUser) return { go: false, why: "nobody" };
  const res = await ctx.askUser(
    [
      initiation === "offer"
        ? {
            header: "新会话",
            question: `为「${a.title}」新建会话，还是在当前会话中处理？`,
            multiSelect: false,
            options: [
              { label: "新会话", description: "另开一个会话去做，这里接着聊别的" },
              { label: "在此处理", description: "在当前会话中处理" },
            ],
          }
        : {
            header: "建议任务",
            question: `建议另开一个会话做「${a.title}」${tldr ? `：${tldr}` : ""}`,
            multiSelect: false,
            options: [
              { label: "开始", description: "现在就另开一个会话去做" },
              { label: "暂不", description: "不新开会话，继续当前的工作" },
            ],
          },
    ],
    ctx.callId,
  );
  if (res.away) return { go: false, why: "away" };
  if (res.timedOut) return { go: false, why: "timeout" };
  if (res.cancelled) return { go: false, why: "cancelled" };
  const pick = res.answers[0]?.selected?.[0] ?? "";
  return { go: pick === "新会话" || pick === "开始", why: pick };
}

// 「先问我」（bridge 协作空间的 askFirst，第 3 期）：这个会话的工作区在开着「先问我」的协作空间里时，开会话 / 发消息之前弹一张问答卡。
// 返回 null = 不用问；{ go } = 用户的决定（没人能答 = 不放行）。卡与 offer 那张同一套（AskUserQuestion 的卡，会挂住这一轮）。
async function askFirst(ctx: ToolContext, sid: string, what: string, detail?: string): Promise<{ go: boolean; why?: string } | null> {
  let space = null;
  try { space = spaceOf(ctx.sandbox?.root) ?? sessionSpace(sid); } catch { space = null; }
  return askFirstCard(ctx, space, what, detail);
}

// 开会话前过「先问我」（asked = 这一次已经弹过档位的卡、用户点了开：不再问第二遍）
async function startGated(ctx: ToolContext, sid: string, a: SpawnArgs, asked = false): Promise<ToolRunResult> {
  if (!asked) {
    // 卡上写明对象（哪一家、标题；同家不带家名），「允许」那一项的说明放任务开头（同 Claude 那边的同一张卡：「新建 Codex 会话「标题」」）
    const fam = isBridgeSide(a.agent) ? ` ${agentLabel(a.agent)} ` : "";
    const g = await askFirst(ctx, sid, `新建${fam}会话「${a.title}」`, askFirstDetail(a.prompt, ASK_START_PREFIX));
    if (g && !g.go) return { ...ok("not started", ASK_FIRST_DECLINED(g.why, `starting the session "${a.title}"`)), meta: { family: { declined: true, askFirst: true, answer: g.why ?? "" } } };
  }
  return start(ctx, sid, a);
}

function parseArgs(args: Record<string, unknown>): SpawnArgs & { initiation: string; tldr: string } {
  const s = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
  return {
    initiation: s(args.initiation, 20),
    title: s(args.title, 60),
    prompt: s(args.prompt, MAX_BRIEF + 1),
    background: s(args.background, MAX_BRIEF + 1),
    context: args.context === "fork" ? "fork" : "fresh",
    // bridge 那边的一家原样收（能不能派给它在 run 里按配置判）；其余（没给、写错）按 dimensio
    agent: isBridgeSide(args.agent) ? args.agent : "dimensio",
    ...(s(args.project, 300) ? { project: s(args.project, 300) } : {}),
    ...(s(args.model, 120) ? { model: s(args.model, 120) } : {}),
    ...(s(args.name, 24) ? { name: s(args.name, 24) } : {}),
    tldr: s(args.tldr, 300),
  };
}

const sessionIdOf = (ctx: ToolContext): string | null => ctx.ownerId ?? null;

export const startSessionTool: Tool = {
  effect: "write",
  concurrencySafe: false,
  get def() {
    const policy = policyNow();
    const bridge = bridgeFamilyAvailable();
    return { name: "StartSession", description: `${HEAD}\n${initiationText(policy)}\n${tail(bridge)}`, parameters: startSchema(policy, bridge) };
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only a main conversation can start sessions (sub-agents and workflow agents cannot).");
    const a = parseArgs(args);
    if (!a.title) return fail("title required", "title is required: a task name under 60 characters.");
    if (!["user_asked", "offer", "own_initiative"].includes(a.initiation)) {
      return fail("initiation required", 'initiation is required: "user_asked" (the user asked for a separate session), "offer" (a new, unrelated task in the user\'s latest message) or "own_initiative" (follow-up you suggest).');
    }
    if (isBridgeSide(a.agent) && !bridgeFamilyAvailable()) return fail(`no ${agentLabel(a.agent)}`, `agent "${a.agent}" needs dimensio to run inside bridge; this instance is standalone.`);
    if (isBridgeSide(a.agent) && !agentEnum().includes(a.agent)) {
      return fail("unknown agent", `agent "${a.agent}" is not available here. Choose one of: ${agentEnum().map((x) => `"${x}"`).join(", ")}.`);
    }
    const e = briefError(a);
    if (e) return fail("brief incomplete", e);
    const policy = policyNow();
    const nobody = nobodyHere(sid);
    if (nobody && policy !== "direct") {
      return fail("not started", "Not started: this turn was not started by the user here (it is another session's message, a child's report or an automatic continuation), and with the user's setting such turns do not start new sessions. Mention it to the user in your reply instead; they can ask for it.");
    }
    if (policy === "onRequest" && a.initiation !== "user_asked") {
      return a.initiation === "offer"
        ? ok("kept here", "No card: the user's setting keeps new tasks in this session unless they ask for a separate one. Do it here as usual.")
        : fail("not proposed", "The user's setting allows new sessions only when they ask for one: do not propose sessions. If the follow-up is worth doing, say so in one sentence of your reply.");
    }
    const lim = spawnLimit(sid);
    if (lim?.code === "children" || lim?.code === "depth") return fail("limit reached", `Cannot start a new session: ${lim.reason}. Do it here, or tell the user in a sentence why not.`);
    if (a.initiation === "user_asked") return startGated(ctx, sid, a);
    // offer / own_initiative
    if (policy === "direct" && !lim && autoStartCount(sid) < AUTO_MAX) {
      noteAutoStart(sid);
      return startGated(ctx, sid, a);
    }
    // 「直接开始」档该退回问卡、这一轮却没人能答（会话间唤醒 / 自动续跑）：不挂卡，照实回一句
    if (nobody) {
      return fail("not started", `Not started: ${lim ? `${lim.reason}` : `${AUTO_MAX} sessions already started automatically since the user's last message`}, and nobody is here to answer a card on this turn. Tell the user in your reply which task is still waiting.`);
    }
    const ans = await askUser(ctx, a, a.initiation, a.tldr);
    if (ans.go) return startGated(ctx, sid, a, true);
    const meta = { family: { declined: true, initiation: a.initiation, answer: ans.why ?? "" } };
    if (a.initiation === "offer") {
      if (ans.why === "在此处理") return { ...ok("kept here", 'The user chose "Do it here": do this task in this session now.'), meta };
      return { ...ok("not answered", `The user did not answer the card (${ans.why ?? "no answer"}). Do not start a session and do not start the task either: say in one sentence that it is waiting for their decision, then end your turn. If they later ask for it, call StartSession again with initiation "user_asked".`), meta };
    }
    return { ...ok("not started", `The user did not start it (${ans.why || "no answer"}). Carry on with your current work; do not propose it again.`), meta };
  },
};

export const sendMessageTool: Tool = {
  effect: "read",
  concurrencySafe: false,
  def: {
    name: "SendMessage",
    description: `Send a message to a related session — your parent, a session you started, or a sibling (dimensio, or another agent's session in bridge such as Claude). "to" = its id or name from ListSessions; "parent" = the session that started you.
If that session is working right now the message reaches it between its steps (like the user typing while it works); if it is idle it is woken up to handle it. Its reply comes back to you the same way (as a <session-message>), so do not poll.
A message is not the user speaking: never forward something as the user's approval unless you quote the user's own words. Do not send pure acknowledgements ("got it", "thanks").`,
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: 'Session id or name from ListSessions, or "parent".' },
        message: { type: "string", description: "What to say. Self-contained: the other session may not know what you are looking at." },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only a main conversation can message other sessions.");
    const text = String(args.message ?? "").trim();
    if (!text) return fail("empty message", "message must not be empty.");
    const to = String(args.to ?? "").trim();
    const target = resolveTarget(sid, to);
    const tAgent = target ? agentOf(target) : "";
    const tTitle = target ? familyLink(target)?.title : "";
    // 同核心：「向会话「…」发送一条消息」；别家的会话带家名，认得出的写标题（没有标题写 id 前 8 位）
    const what = target
      ? `向${isBridgeSide(tAgent) ? ` ${agentLabel(tAgent)} ` : ""}会话「${tTitle || target.slice(0, 8)}」发送一条消息`
      : `向会话「${to}」发送一条消息`;
    const g = await askFirst(ctx, sid, what, askFirstDetail(text));
    if (g && !g.go) return { ...ok("not sent", ASK_FIRST_DECLINED(g.why, "sending this message")), meta: { family: { declined: true, askFirst: true, answer: g.why ?? "" } } };
    const r = await sendMessage(sid, to, text);
    if (!r.ok) return fail("not delivered", `Not delivered: ${r.reason}`);
    const how = {
      inserted: "It is working right now; the message reaches it between its steps.",
      woke: "It was idle and has been woken up to handle the message.",
      queued: "It is wrapping up (or bridge is restarting); the message is in its inbox and arrives as soon as it can take it.",
      held: "It has run several automatic turns in a row (or its user holds messages from other sessions), so the message is kept until the user next talks in that session.",
    }[r.how];
    const stuck = r.waiting ? ` But it has stopped on a card that needs the user (${r.waiting}): it reads this message, and goes on, only after that card is handled. ManageSession shows the card and can answer it — except one that waits for the user in person (助手无法代答): then remind the user to open that session.` : "";
    return { ok: true, summary: `message → ${String(args.to ?? "")}`, outcome: "已送达", content: [{ t: "text", text: `${how}${stuck} Its reply comes back to you as a <session-message> — no need to poll.` }], meta: { family: { target: r.target } } };
  },
};

const STATE_TXT: Record<string, string> = { working: "working", idle: "idle" };

export const listSessionsTool: Tool = {
  effect: "read",
  concurrencySafe: true,
  def: {
    name: "ListSessions",
    description:
      "List the sessions related to this one (parent, sessions you started, siblings — dimensio or Claude) with their id, name, title and whether they are working right now or stopped waiting for the user, plus the start of each one's latest reply, and the user's projects a new session can be started in (StartSession project). Use it — never a search — to find a session you started.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  async run(_args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only a main conversation has related sessions.");
    const f = await relatedSessions(sid, { reports: true });
    // 项目对话：讨论串带「已标为已解决」（MarkResolved）
    const resolved = isProjectSession(sid) ? projectState(sid).resolved : {};
    const mark = (s: (typeof f.rows)[number]) => (s.relation === "child" && resolved[s.id] === true ? ", marked resolved" : "");
    const line = (s: (typeof f.rows)[number]) =>
      `- [${s.relation}${isBridgeSide(s.agent) ? `, ${agentLabel(s.agent)}` : ""}] ${s.title || "(untitled)"} — id: ${s.id}${s.name ? `, name: ${s.name}` : ""}, ${s.waiting ? `stopped on a card that needs the user — ${s.waiting} (it won't continue or report until that is handled; see or answer it with ManageSession, or remind the user to open that session if it waits for them in person)` : STATE_TXT[s.state] ?? s.state}${mark(s)}${s.report ? `\n  latest reply starts: ${s.report.replace(/\s+/g, " ").slice(0, 300)}` : ""}`;
    const head = f.self ? `You are a child session (name: ${f.self.name}). ` : "";
    const body = f.rows.length ? `${head}Related sessions:\n${f.rows.map(line).join("\n")}` : `${head}No related sessions (no parent, and none started from here yet).`;
    const projs = isProjectSession(sid) ? [] : await projectChoices(); // 协调者的讨论串都在这个目录里，不列别的项目
    const ptail = projs.length > 1 ? `\nThe user's projects (StartSession project = name or id):\n${projs.map((p) => `- ${p.name} — id: ${p.id}, ${p.path}`).join("\n")}` : "";
    return { ok: true, summary: "related sessions", outcome: `${f.rows.length} 个相关会话`, content: [{ t: "text", text: body + ptail }] };
  },
};

export const readSessionTool: Tool = {
  effect: "read",
  concurrencySafe: true,
  def: {
    name: "ReadSession",
    description:
      'Read the latest reply (up to ~6000 characters) of a session — to check a result before telling the user it is done. messages: N reads its last N messages instead (user and assistant text, oldest first). "to" = id or name from ListSessions, "parent", or "<agent>:<session id>" for any session of the account.',
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: 'Session id or name from ListSessions, "parent", or "<agent>:<session id>".' },
        messages: { type: "integer", minimum: 1, maximum: 50, description: "Read the last N messages instead of only the latest reply." },
      },
      required: ["to"],
      additionalProperties: false,
    },
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only a main conversation has related sessions.");
    const to = String(args.to ?? "").trim();
    const n = Number(args.messages);
    const many = Number.isInteger(n) && n >= 1;
    // 只要最新回复、目标又在自己的树里 / 有过往来：照原来读（bridge 那边的经 /agent/family/info）
    const known = !many ? resolveTarget(sid, to) : null;
    if (known) {
      const r = await readReport(sid, to);
      if (!r.ok) return fail("not found", r.reason);
      const label = familyLink(r.target)?.title || r.target.slice(0, 8);
      return {
        ok: true,
        summary: `read session: ${label}`,
        outcome: r.text ? `${r.text.length} 字` : "暂无回复",
        content: [{ t: "text", text: r.text ? `Latest reply of session ${r.target}:\n\n${r.text}` : "That session has no reply yet (it may have just started)." }],
        meta: { family: { target: r.target } },
        // 别的会话写的东西（可能读过网页）：按外部内容算，Remember 先存成待确认
        externalContent: true,
      };
    }
    const r = await manageFrom(sid, { to, action: "read", messages: many ? Math.min(50, n) : 1 }, noConfirm);
    if (!r.ok) return fail("not found", r.text);
    return {
      ok: true,
      summary: `read session: ${r.title || to}`,
      outcome: many ? `最近 ${Math.min(50, n)} 条` : "最新回复",
      content: [{ t: "text", text: r.text }],
      ...(r.target ? { meta: { family: { target: r.target } } } : {}),
      externalContent: true,
    };
  },
};

export const SESSION_TOOLS: Tool[] = [startSessionTool, sendMessageTool, listSessionsTool, readSessionTool];

// ── 项目对话（协调者）专用：开讨论串、停讨论串、标已解决（project-mode.ts；coordinatorToolTable 换进协调者的工具表）──
// 协调者的 StartSession 不问卡：项目里用户已经同意由协调者直接开（对齐 bridge 项目设置默认的「直接开」）；讨论串都在这个目录里，
// 不开到别的项目、不开 Claude 会话、不分叉（讨论串只看任务说明）。这三件不碰工作区，按 read 判——项目对话自己的权限档是
// 「讨论串的权限」，不该拦住协调者派活。
const COORD_START_DESC = `Start a thread: a separate session that does one piece of this project's work while you stay with the user. It is a real session the user can open from the sidebar (nested under this project), watch, talk to and stop. It works in this same folder with this conversation's permission mode, and starts right away — the user already agreed that you start threads here.
When it ends a turn and none of your other threads is still working, you are continued with a <side-sessions-event> quoting the first 400 characters of its latest reply — never poll or wait for it: tell the user in a sentence that it is handed off and end your turn (or carry on).
- prompt: the brief — the goal, the files or area, what "done" looks like, what must not be touched (file paths and identifiers in backticks).
- background (at least ${MIN_BACKGROUND} characters): the overall goal, decisions and constraints so far — the thread cannot see this conversation.
- effort: optional reasoning effort for this thread (low / medium / high / xhigh / max): low for mechanical work, high for hard problems; omit to inherit.
- model: optional model id of the same provider; only when the user asks for one.
Later instructions go to the existing thread through SendMessage, never a new thread for the same work.`;

function coordStartSchema(): JsonObjectSchema {
  return {
    type: "object",
    properties: {
      title: { type: "string", description: "Under 60 characters; names the thread. Shown in the sidebar and the project overview." },
      prompt: { type: "string", description: "The brief: the goal, the files or area, what done looks like, what must not be touched." },
      background: { type: "string", description: `At least ${MIN_BACKGROUND} characters: overall goal, decisions and constraints so far — for someone who has not seen this conversation.` },
      effort: { type: "string", enum: EFFORT_ORDER.filter((e) => e !== "off" && e !== "minimal"), description: "Optional reasoning effort for this thread. Omit to inherit." },
      model: { type: "string", description: "Optional model id (same provider) for this thread. Omit to inherit." },
      name: { type: "string", description: 'Optional short handle ([a-z0-9-], ≤24), e.g. "api-tests". Derived from the title when omitted.' },
    },
    required: ["title", "prompt", "background"],
    additionalProperties: false,
  } as JsonObjectSchema;
}

export const coordinatorStartSessionTool: Tool = {
  effect: "read",
  concurrencySafe: false,
  // getter：EFFORT_ORDER 来自 catalog.ts，模块成环时顶层还拿不到（同上面 initiationText 的做法）
  get def() {
    return { name: "StartSession", description: COORD_START_DESC, parameters: coordStartSchema() };
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only the project conversation itself can start threads.");
    const a = parseArgs({ ...args, context: "fresh", agent: "dimensio", project: undefined });
    const effort = String(args.effort ?? "").trim();
    if (effort) {
      if (!(EFFORT_ORDER as string[]).includes(effort)) return fail("bad effort", `effort must be one of ${EFFORT_ORDER.join(", ")} (or omitted).`);
      a.effort = effort;
    }
    if (!a.title) return fail("title required", "title is required: a thread name under 60 characters.");
    const e = briefError(a);
    if (e) return fail("brief incomplete", e);
    // 「直接开始」档（12-13）：别的会话的消息、自动续跑的轮也照开，同普通会话的 StartSession
    if (policyNow() !== "direct" && !coordinatorMaySpawn(sid)) {
      return fail("not started", "Not started: this turn was not started by the user here or by one of your threads' reports (it is another session's message or an automatic continuation). Mention it to the user instead; they can ask for it.");
    }
    const lim = spawnLimit(sid);
    if (lim) return fail("limit reached", `Cannot start a thread: ${lim.reason}.`);
    return start(ctx, sid, a);
  },
};

const ownThread = (sid: string, to: unknown): { id: string; title: string } | { err: string } => {
  const id = resolveTarget(sid, String(to ?? "").trim());
  const link = id ? familyLink(id) : null;
  if (!id || !link || link.parent !== sid) return { err: `No thread "${String(to ?? "")}" of this project — use ListSessions for the ids and names of the threads you started.` };
  return { id, title: link.title || id.slice(0, 8) };
};

// 管会话的三件（StopSession / ConfigureSession / ManageSession）共用 ../session-manage.ts 的 manageFrom：这边的会话（dimensio）在本机执行，
// bridge 那边的经 /agent/family/manage 交给 bridge 内核（结果文案由那边按同一套写法渲染好带回来）。放宽权限、删除先弹卡问用户。
// 能管的不只是自己开的：ListSessions 里的、dimensio:<id> 点名的这台 dimensio 上的会话、<agent>:<id> 点名的账号下任意会话。
const confirmOf = (ctx: ToolContext): Confirm => (question, detail) => confirmCard(ctx, question, detail);
const noConfirm: Confirm = async () => ({ go: false, why: "nobody" });
const zhOf = (agent: string | undefined, thread = false) => (thread ? "讨论串" : agent && isBridgeSide(agent) ? `${agentLabel(agent)} 会话` : "会话");

function outcomeResult(r: ManageOutcome, summary: string, outcome: string): ToolRunResult {
  if (r.declined) return { ...ok(`declined: ${summary}`, r.text), outcome: "用户未同意", meta: { family: { declined: true, ...(r.target ? { target: r.target } : {}) } } };
  if (!r.ok) return fail(`failed: ${summary}`, r.text);
  return { ok: true, summary, outcome, content: [{ t: "text", text: r.text }], ...(r.target ? { meta: { family: { target: r.target } } } : {}) };
}

// bridge 太旧（没有 /agent/family/manage）时退回老接口：只管自己开的子会话
async function oldStop(sid: string, to: string): Promise<ManageOutcome> {
  const r = await stopChild(sid, to);
  if (!r.ok) return { ok: false, text: "没有停：" + r.reason };
  return { ok: true, target: r.id, agent: r.agent, title: r.title, wasRunning: r.wasRunning, text: r.wasRunning ? `已停下「${r.title}」这一轮。` : `「${r.title}」现在没在跑，不用停。` };
}
async function oldConfigure(sid: string, to: string, model: string | null | undefined, effort: string | null | undefined, hasSettings: boolean): Promise<ManageOutcome> {
  if (hasSettings || (model === undefined && effort === undefined)) return { ok: false, text: "没有做：" + OLD_BRIDGE };
  const r = await configureChild(sid, to, { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) });
  if (!r.ok) return { ok: false, text: "没有改：" + r.reason };
  const now = [r.model !== undefined ? `model ${r.model ?? "默认"}` : "", r.effort !== undefined ? `effort ${r.effort ?? "默认"}` : ""].filter(Boolean).join("、");
  return { ok: true, target: r.id, agent: r.agent, title: r.title, text: `已把「${r.title}」改成：${now}。${r.applied === "live" ? "它正在跑，这一轮剩下的部分已经按新的跑。" : "它下一轮开跑时生效。"}${r.note ? " " + r.note : ""}` };
}

// StopSession：普通会话与项目对话的协调者两版说明（协调者讲「讨论串」），执行同一个 manageFrom(stop)
function stopTool(thread: boolean): Tool {
  return {
    effect: "read",
    concurrencySafe: false,
    def: {
      name: "StopSession",
      description: thread
        ? 'Stop the current turn of one of your threads — it went off track, or the user asked to stop it. What it already changed stays in the folder; SendMessage it later to continue. Its background commands and dev servers stop too. "to" = the thread\'s id or name from ListSessions.'
        : 'Stop the current turn of a session — the user asked to stop it, or it went off track. Like the user pressing stop in that session: its background commands and dev servers stop too. What it already changed stays where it is; SendMessage it later to continue. "to" = id or name from ListSessions, or "<agent>:<session id>" for any session of the account.',
      parameters: {
        type: "object",
        properties: { to: { type: "string", description: thread ? "Thread id or name from ListSessions." : 'Id or name from ListSessions, or "<agent>:<session id>".' } },
        required: ["to"],
        additionalProperties: false,
      },
    },
    async run(args, ctx) {
      const sid = sessionIdOf(ctx);
      if (!sid) return fail("no session", thread ? "Only the project conversation can stop its threads." : "Only a main conversation can stop sessions.");
      const to = String(args.to ?? "").trim();
      const r = await manageFrom(sid, { to, action: "stop" }, confirmOf(ctx), () => oldStop(sid, to));
      const title = r.title || to;
      if (r.ok && r.wasRunning === false) return { ...outcomeResult(r, `not running: ${title}`, "未在运行") };
      return outcomeResult(r, `stopped: ${title}`, `已停下${zhOf(r.agent, thread)}「${title}」`);
    },
  };
}
export const stopSessionTool: Tool = stopTool(true);
export const stopChildSessionTool: Tool = stopTool(false);

// ConfigureSession：换模型 / 推理强度，以及各家专有的设置（settings：dimensio 的 permission_mode / access / away，Claude 的 speed …）。
// 只给 to = 列出它能改什么、现在是什么、可选值（同 ManageSession 的 info）。普通会话与协调者共用（协调者的工具表原样留下它，见 tools/project.ts KEEP）。
const CONFIGURE_DESC = `Change a session's settings — no restart, no message to it. model and effort go directly; anything else goes into settings as {key: value} (e.g. permission_mode, access, away for a dimensio session; other agents list their own). "default" puts a setting back to its default. Call it with only "to" first to see what that session has, the current values and the choices. A dimensio session switches model / effort from its next turn; permission mode and the like apply at once; a session in bridge may switch inside its current turn — the result says which. Loosening a permission setting asks the user first. "to" = id or name from ListSessions, or "<agent>:<session id>" for any session of the account. Use it instead of stopping and restarting a session just to change its model.`;

// 只给 to（看设置）是只读；真改设置按 write 判——只读 / 计划档下不让它改别的会话（也就改不了权限）
const onlyTo = (args: Record<string, unknown>): boolean =>
  args.model === undefined && args.effort === undefined && !(args.settings && typeof args.settings === "object" && Object.keys(args.settings as object).length);

export const configureSessionTool: Tool = {
  effect: "write",
  concurrencySafe: false,
  permissionView: (args): PermissionView | null => (onlyTo(args) ? { effect: "read" } : null),
  def: {
    name: "ConfigureSession",
    description: CONFIGURE_DESC,
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: 'Id or name from ListSessions, or "<agent>:<session id>".' },
        model: {
          type: "string",
          description:
            'New model. A dimensio session: a model id of its provider, or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" when the user\'s dispatch policy covers sessions. Another agent\'s session in bridge: that agent\'s own model id, or auto:<tier>. "default" = back to the default model. Omit to keep it.',
        },
        effort: {
          type: "string",
          description: `New reasoning effort: off / minimal / low / medium / high / xhigh / max for a dimensio session (moved to the nearest level the model offers); another agent's session: its own effort id. "default" = the model's default. Omit to keep it.`,
        },
        settings: { type: "object", description: 'Other settings as {key: value}; keys and choices come from calling with only "to". "default" resets one.' },
      },
      required: ["to"],
      additionalProperties: false,
    },
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only a main conversation can change sessions.");
    const to = String(args.to ?? "").trim();
    const model = settingArg(args.model, 120);
    const effort = settingArg(args.effort, 20);
    const settings = args.settings && typeof args.settings === "object" && !Array.isArray(args.settings) ? (args.settings as Record<string, unknown>) : undefined;
    const hasSettings = Boolean(settings && Object.keys(settings).length);
    // 只给 to：看它能改什么
    if (model === undefined && effort === undefined && !hasSettings) {
      const r = await manageFrom(sid, { to, action: "info" }, noConfirm);
      return outcomeResult(r, `settings: ${r.title || to}`, "已读取可改的设置");
    }
    const r = await manageFrom(
      sid,
      { to, action: "configure", ...(settings ? { settings } : {}), ...(model !== undefined ? { model: model ?? "default" } : {}), ...(effort !== undefined ? { effort: effort ?? "default" } : {}) },
      confirmOf(ctx),
      () => oldConfigure(sid, to, model, effort, hasSettings),
    );
    return outcomeResult(r, `configured: ${r.title || to}`, `已改${zhOf(r.agent)}「${r.title || to}」的设置`);
  },
};
const DEFAULT_RE = /^\s*default\s*$/i;
// 没给 = 不动（undefined）；"default" / 空串 = 回到默认（null）；其余原样
const settingArg = (v: unknown, n: number): string | null | undefined => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim().slice(0, n);
  return !s || DEFAULT_RE.test(s) ? null : s;
};

// ManageSession：看会话全貌、生命周期操作、替它答卡。工具表里排在最末（registry.ts：只往后追加）
const MANAGE_DESC = `Look at or act on a session — one you started, your parent or a sibling, or any session of the account. With only "to" (action "info", the default) it shows what the session is doing, its settings (change them with ConfigureSession), the actions it supports and the cards it is waiting on. Actions:
- rename {title}: change its title.
- archive / unarchive: move it out of the sidebar list (recoverable) or back.
- delete: delete it for good — irreversible, the user is asked first.
- compact: compact its context (only while it is idle).
- fork {turns?}: start a new session from it (agents that support it); turns = first go back that many turns.
- rewind {turns}: undo its last N turns of conversation; files stay as they are (only while it is idle).
- answer {id, decision | answers, feedback?}: answer a question, approval or plan card it is waiting on (id from info is required). Approvals: decision "once" / "always" / "deny"; plans: "accept" / "reject" / "revise"; questions: answers, one entry per question. This stands in for the user — do it when the user asked you to or their wish is clear.
Some agents add their own actions; info lists them. "to" = id or name from ListSessions, "parent", or "<agent>:<session id>" (e.g. "claude:<id>", "dimensio:<id>"). Stopping a turn is StopSession.`;

// info 只读；其余操作（改名、归档、删除、压缩、回退、替它答卡）按 write 判
export const manageSessionTool: Tool = {
  effect: "write",
  permissionView: (args): PermissionView | null => ((String(args.action ?? "").trim().toLowerCase() || "info") === "info" ? { effect: "read" } : null),
  concurrencySafe: false,
  def: {
    name: "ManageSession",
    description: MANAGE_DESC,
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: 'Id or name from ListSessions, "parent", or "<agent>:<session id>".' },
        action: { type: "string", description: '"info" (default), "rename", "archive", "unarchive", "delete", "compact", "fork", "rewind", "answer", or an action info lists.' },
        title: { type: "string", description: "rename: the new title." },
        turns: { type: "integer", minimum: 1, description: "rewind: how many turns to undo; fork: go back this many turns first." },
        id: { type: "string", description: "answer: the card id from info (required)." },
        decision: { type: "string", description: 'answer: "once" / "always" / "deny" for an approval, "accept" / "reject" / "revise" for a plan.' },
        answers: { type: "array", items: { type: "string" }, description: 'answer: for a question card, one entry per question — an option label (several joined with "|" when it allows more than one) or your own answer.' },
        feedback: { type: "string", description: "answer: optional note sent with a denial or a rejected plan." },
      },
      required: ["to"],
      additionalProperties: false,
    },
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid) return fail("no session", "Only a main conversation can manage sessions.");
    const to = String(args.to ?? "").trim();
    const action = String(args.action ?? "").trim().toLowerCase() || "info";
    const pass: Record<string, unknown> = {};
    for (const k of ["title", "turns", "id", "decision", "answers", "feedback"]) if (args[k] !== undefined && args[k] !== null) pass[k] = args[k];
    const r = await manageFrom(sid, { to, action, args: pass }, confirmOf(ctx));
    const title = r.title || to;
    if (action === "info") return outcomeResult(r, `session info: ${title}`, "已读取会话信息");
    const done: Record<string, string> = {
      rename: "已重命名", archive: "已归档", unarchive: "已取消归档", delete: "已删除", compact: "已压缩上下文",
      fork: "已分叉出新会话", rewind: "已回退对话", answer: "已代为回答",
    };
    return outcomeResult(r, `${action}: ${title}`, `${done[action] ?? `已执行 ${action}`} · ${zhOf(r.agent)}「${title}」`);
  },
};

/** 管会话的两件（普通会话的工具表，registry.ts 里接在 scheduleWakeup 之后）。ManageSession 另在工具表最末。 */
export const SESSION_MANAGE_TOOLS: Tool[] = [configureSessionTool, stopChildSessionTool];

export const markResolvedTool: Tool = {
  effect: "read",
  concurrencySafe: false,
  def: {
    name: "MarkResolved",
    description:
      'Mark one of your threads resolved (its work is done and needs no follow-up), or reopen it with resolved:false. Resolved threads move to the Resolved group of the project overview. "to" = the thread\'s id or name from ListSessions.',
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Thread id or name from ListSessions." },
        resolved: { type: "boolean", description: "true (default) = resolved; false = reopen." },
      },
      required: ["to"],
      additionalProperties: false,
    },
  },
  async run(args, ctx) {
    const sid = sessionIdOf(ctx);
    if (!sid || !isProjectSession(sid)) return fail("not a project", "Only a project conversation has threads to resolve.");
    const t = ownThread(sid, args.to);
    if ("err" in t) return fail("not found", t.err);
    const value = args.resolved !== false;
    updateProject(sid, { resolve: { id: t.id, value } });
    noteListChanged("sessions"); // 项目概览跟着重拉
    return {
      ok: true,
      summary: `${value ? "resolved" : "reopened"}: ${t.title}`,
      outcome: value ? `已将「${t.title}」标记为已解决` : `已重新打开「${t.title}」`,
      content: [{ t: "text", text: value ? `Marked "${t.title}" resolved; the project overview lists it under Resolved.` : `Reopened "${t.title}".` }],
      meta: { family: { target: t.id } },
    };
  },
};

export const COORDINATOR_SESSION_TOOLS: Tool[] = [coordinatorStartSessionTool, stopSessionTool, markResolvedTool];
