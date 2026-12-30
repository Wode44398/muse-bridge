// 给 bridge 的跨 agent 协作在跑表回报会话状态（bridge 方案「全agent协作」第 2 期 4.6）：开工、收工、等人、标题、最近一步。
// bridge 那边（src/plugins/agent-mcp.mjs → modules/dimensio/server/runtime/collab-live.mjs）按账号缓存，四家并成一张在跑表。
//
// 每条回报带递增的 seq（nextCollabSeq），bridge 据此丢掉乱序晚到的旧回报。
// 四个挂点，都只做 O(1) 的记账、绝不抛错：
//   collabTurnStart(session, message, kind) —— run.ts 开跑处（notifyBridge turn.start 旁边）：建一条追踪、立即回报
//   collabTurnEnd(session, info)           —— run.ts 收尾、noteSessionStatus 之前：记下这一轮的结局（完成 / 出错 / 被停），随收工那条一起报
//   collabStatus(session)                  —— events.ts noteSessionStatus（在跑 / 等人变了才会走到）：立即回报；收工时回报并删掉追踪
//   collabStep(session, ev)                —— events.ts fanout：记最近一步（同类的「思考中」「生成回复」只在换类时记），每会话每秒最多回报一次
// 走 bridge-events.ts 的同一条通道（同机实例凭据、3 秒时限、失败吞掉）；独立跑的 dimensio 没有通道，什么都不发。
//
// 全 agent 协作前端落地方案（bridge 12-06）加的几样，都是载荷里的新字段，老 bridge 不认就忽略：
//   step.act / step.obj   S2 结构化活动：act ∈ shell | edit | read | search | view | plan | other，obj = 命令 / 文件名 / 检索词（toolStepMeta）
//   waiting.obj / .tool   S3 待批准的命令或路径原文（权限闸的 subject）与工具名；提问、计划不带
//   outcome / result      S5 收工那条（phase "end"）带这一轮的结局：done / error / stopped 与回答开头或报错（bridge 据此进「最近结局」）
import type { Session } from "./session/types.ts";
import { sendBridgeEvent } from "./bridge-events.ts";

export type CollabStepKind = "think" | "tool" | "write" | "wait";
export type CollabAct = "shell" | "edit" | "read" | "search" | "view" | "plan" | "other";
export interface CollabStep {
  kind: CollabStepKind;
  text: string;
  at: number;
  act?: CollabAct;
  obj?: string;
}
export interface CollabWaiting {
  kind: "permission" | "question" | "plan";
  text: string;
  obj?: string;
  tool?: string;
  id?: string; // 卡片编号：bridge 靠它分辨「换了一张卡」（两张卡的文字可能一样）
  userOnly?: true; // 只能用户本人答的卡（征求同意）：转述给别的会话时不写内容
}
export type CollabOutcome = "done" | "error" | "stopped";
interface Track {
  startedAt: number;
  userText: string;
  source: "routine" | "wake" | null;
  step: CollabStep | null;
  subagents: number;
  timer: ReturnType<typeof setTimeout> | null;
  lastSent: number;
  end: { outcome: CollabOutcome; result: string } | null;
}

const STEP_MIN_MS = 1000;
const tracks = new Map<string, Track>();
type Sender = (event: string, payload: Record<string, unknown>) => boolean;
let sender: Sender = sendBridgeEvent;

/** 测试用：换掉发送函数（null = 复原）。 */
export function _setCollabSender(fn: Sender | null): void {
  sender = fn ?? sendBridgeEvent;
}
export function _resetCollab(): void {
  for (const t of tracks.values()) if (t.timer) clearTimeout(t.timer);
  tracks.clear();
}

const clip = (s: unknown, n: number): string => {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
};

/** 此刻在等人什么：权限卡优先（它卡着工具），其次提问、计划。权限卡另带要批的对象（subject：命令 / 路径 / 网址）与工具名。 */
export function collabWaiting(s: Session): CollabWaiting | null {
  for (const [id, p] of s.pendingPermissions) {
    const obj = clip(p.subject, 120);
    const tool = clip(p.tool, 120);
    return { kind: "permission", text: clip(p.why ? `${p.tool}：${p.why}` : p.tool, 200), ...(obj ? { obj } : {}), ...(tool ? { tool } : {}), id };
  }
  for (const [id, p] of s.pendingAsks) {
    const q = p.payload?.[0] ?? p.questions?.[0];
    const userOnly = (p.questions ?? []).some((x) => x.userOnly);
    return { kind: "question", text: clip(q?.question || q?.header || "", 200), ...(userOnly ? { userOnly } : {}), id };
  }
  // 只进在跑表 / 界面（主页通览「待批准」后面那一句），措辞中性（同 bridge 核心 claude-driver.mjs 的 need.text）
  for (const id of s.pendingPlans.keys()) return { kind: "plan", text: "计划待批准", id };
  return null;
}

// 工具调用的一句话：工具名 + 最能说明它在干什么的那个参数（路径 / 命令 / 查询…），不带正文
const HINT_KEYS = ["path", "file_path", "file", "command", "cmd", "pattern", "query", "url", "description", "name"];
export function toolStepText(name: string, args: Record<string, unknown> | undefined): string {
  const a = args && typeof args === "object" ? args : {};
  for (const k of HINT_KEYS) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) return clip(`${name}：${v}`, 120);
  }
  return clip(name, 120);
}

// 结构化活动（S2）：按工具名归类，拿不准的归 other。映射表：
//   Bash、DeviceShell、Terminal（action run）                  → shell（obj = 命令）
//   Edit、Write、ProjectMemoryWrite、ProjectMemoryDelete        → edit（obj = 文件名）
//   Read                                                       → 图片 / 音视频 view，其余 read（obj = 文件名）
//   ReadPage、WebFetch                                         → read（obj = 网址）；ProjectMemoryRead → read（obj = 文件名）
//   Grep、Glob                                                 → search（obj = 模式）；WebSearch、Recall、ProjectKnowledge（action search）
//                                                                → search（obj = 查询，Recall 没写查询取条目 id）；ProjectKnowledge 的其它动作 → other
//   TodoWrite、ExitPlanMode、UpdateGoal、SubmitResult           → plan
//   会话协作：StartSession → plan（obj = 标题）；SendMessage → plan（obj = 发给谁：只留派生时起的名字，parent / 会话 id / 调用号 /
//            grp_… / <agent>:<id> 这类内部写法不显示——界面上那一行就只写这一类活动的名称）；ReadSession → read（obj 同上）；
//            ListSessions → read（obj 空）；BridgeCall 的 op collab.board_set → plan（obj 空）。StopSession、MarkResolved 照旧 other
//   ToolSearch（装载推迟的工具说明，内部动作）                   → 不记（回 null：最近一步保持上一步）
//   其余（Agent、Workflow、Browser、Device*、Mcp*、Terminal 的其它动作、别的 BridgeCall 操作…） → other（obj = 工具名）
const SHELL_TOOLS = new Set(["Bash", "DeviceShell"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "ProjectMemoryWrite", "ProjectMemoryDelete"]);
const READ_URL_TOOLS = new Set(["ReadPage", "WebFetch"]);
const READ_TOOLS = new Set(["ProjectMemoryRead"]);
const SKIP_TOOLS = new Set(["ToolSearch"]);
const PATTERN_TOOLS = new Set(["Grep", "Glob"]);
const QUERY_TOOLS = new Set(["WebSearch", "Recall", "ProjectKnowledge"]);
const PLAN_TOOLS = new Set(["TodoWrite", "ExitPlanMode", "UpdateGoal", "SubmitResult"]);
const MEDIA_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?|heic|avif|mp4|mov|webm|mkv|avi|mp3|wav|m4a|ogg|flac)$/i;
const str = (a: Record<string, unknown>, keys: string[]): string => {
  for (const k of keys) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
};
const baseName = (p: string): string => {
  const v = String(p ?? "").trim().replace(/[\\/]+$/, "");
  const i = Math.max(v.lastIndexOf("/"), v.lastIndexOf("\\"));
  return i >= 0 ? v.slice(i + 1) : v;
};
const PATH_KEYS = ["path", "file_path", "file", "name"];
// 同 bridge 核心 src/collab/step.mjs 的 targetObj（两边各一份，改一处记得改另一处）
const TARGET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
// 占位名 s-<会话 id 开头 6 位>（session-family.ts uniqueName）与会话 id 的开头一截：看着是 id，不显示
const TARGET_ID_LIKE_RE = /^(?:s-[0-9a-f]{6}(?:-\d+)?|[0-9a-f]{8}[0-9a-f-]*)$/;
export function targetObj(to: unknown): string {
  const v = typeof to === "string" ? to.trim() : "";
  return v && v !== "parent" && TARGET_NAME_RE.test(v) && !TARGET_ID_LIKE_RE.test(v) ? v : "";
}
export function toolStepMeta(name: string, args: Record<string, unknown> | undefined): { act: CollabAct; obj: string } | null {
  const a = args && typeof args === "object" ? args : {};
  const n = String(name ?? "");
  const out = (act: CollabAct, obj: string) => ({ act, obj: clip(obj, 120) });
  if (SKIP_TOOLS.has(n)) return null;
  if (n === "StartSession") return out("plan", str(a, ["title"]));
  if (n === "SendMessage") return out("plan", targetObj(a.to));
  if (n === "ReadSession") return out("read", targetObj(a.to));
  if (n === "ListSessions") return out("read", "");
  if (n === "BridgeCall" && a.op === "collab.board_set") return out("plan", "");
  if (SHELL_TOOLS.has(n)) return out("shell", str(a, ["command", "cmd"]));
  if (n === "Terminal" && a.action === "run") return out("shell", str(a, ["command"]));
  if (EDIT_TOOLS.has(n)) return out("edit", baseName(str(a, PATH_KEYS)));
  if (n === "Read") {
    const p = str(a, ["path", "file_path", "file"]);
    return out(MEDIA_RE.test(p.trim()) ? "view" : "read", baseName(p));
  }
  if (READ_URL_TOOLS.has(n)) return out("read", str(a, ["url"]));
  if (READ_TOOLS.has(n)) return out("read", baseName(str(a, PATH_KEYS)));
  if (PATTERN_TOOLS.has(n)) return out("search", str(a, ["pattern", "query"]));
  if (n === "ProjectKnowledge" && a.action !== "search") return out("other", n);
  if (QUERY_TOOLS.has(n)) return out("search", str(a, ["query", "id"]));
  if (PLAN_TOOLS.has(n)) return out("plan", "");
  return out("other", n);
}

/** 一次回报的载荷（纯函数，测试直接看它）。 */
export function collabPayload(s: Session, t: Track | null): Record<string, unknown> {
  return {
    sessionId: s.id,
    running: !!s.running,
    title: clip(s.title, 120),
    userText: t ? t.userText : "",
    cwd: s.cfg?.workspace ?? "",
    model: s.cfg?.model ?? "",
    startedAt: t ? t.startedAt : 0,
    waiting: s.running ? collabWaiting(s) : null,
    step: t ? t.step : null,
    subagents: t ? t.subagents : 0,
    source: t ? t.source : null,
  };
}

// 回报序号：发送是并发、不等回复的，到达 bridge 的先后可能和发出的先后不一样。每条带一个递增的号，bridge 丢掉
// 比同一会话已记的号小的（collab-live.mjs）。进程内全局单调、且不小于当前毫秒时间——同一会话跨轮、跨 harness 重启都只增不减，
// 收工那条之后同一轮迟到的回报号更小、复活不了；下一轮开工的号更大、照常开始。
let lastSeq = 0;
export function nextCollabSeq(): number {
  lastSeq = Math.max(lastSeq + 1, Date.now());
  return lastSeq;
}

// extra：收工那条带的结局（outcome / result），其余回报不带
function send(s: Session, t: Track | null, phase: string, extra?: Record<string, unknown>): void {
  try {
    if (t) {
      t.lastSent = Date.now();
      if (t.timer) {
        clearTimeout(t.timer);
        t.timer = null;
      }
    }
    sender("session.state", { ...collabPayload(s, t), ...(extra ?? {}), phase, seq: nextCollabSeq() });
  } catch {
    /* 回报失败绝不影响这一轮 */
  }
}

/** 开跑：建追踪、立即回报。kind = 这一轮怎么来的（chat / resume / goal / event / routine）。 */
export function collabTurnStart(s: Session, message: string, kind: string): void {
  try {
    const prev = tracks.get(s.id);
    if (prev?.timer) clearTimeout(prev.timer);
    const t: Track = {
      // 这一轮真正的开跑时刻：run.ts 调这里时 runClock 还是上一轮的（它在后面才换新、且从不清空），不能取它
      startedAt: Date.now(),
      userText: clip(message, 200),
      source: kind === "routine" ? "routine" : kind === "resume" || kind === "goal" || kind === "event" ? "wake" : null,
      step: null,
      subagents: 0,
      timer: null,
      lastSent: 0,
      end: null,
    };
    tracks.set(s.id, t);
    send(s, t, "start");
  } catch {
    /* ignore */
  }
}

const RESULT_MAX = 600; // 收工那条带的回答开头 / 报错（bridge 那边再压成一行摘要，≤240 字）

/**
 * 这一轮怎么结束的（run.ts 收尾、noteSessionStatus 之前调）：记到追踪上，收工那条回报一起带过去（S5：bridge 的「最近结局」）。
 * stopped = 被停下（用户停、服务重启），不带正文；error 带报错；done 带这一轮最后一条可见回答的开头。没追踪的会话不记。
 */
export function collabTurnEnd(s: Session, info: { kind: string; aborted: boolean; summary?: string; answer?: string }): void {
  try {
    const t = tracks.get(s.id);
    if (!t) return;
    const outcome: CollabOutcome = info.aborted || info.kind === "aborted" ? "stopped" : info.kind === "error" ? "error" : "done";
    const raw = outcome === "error" ? info.summary : outcome === "done" ? info.answer : "";
    const v = String(raw ?? "").trim();
    t.end = { outcome, result: v.length > RESULT_MAX ? `${v.slice(0, RESULT_MAX - 1)}…` : v };
  } catch {
    /* ignore */
  }
}

/** 在跑 / 等人变了（noteSessionStatus 已去重）。收工：回报 running:false（带 collabTurnEnd 记下的结局）并删掉追踪。 */
export function collabStatus(s: Session): void {
  try {
    const t = tracks.get(s.id) ?? null;
    if (!t) return; // 开跑那一下 turnStart 还没建追踪：由它来报；没追踪的空闲会话不报
    if (!s.running) {
      if (t.timer) clearTimeout(t.timer);
      tracks.delete(s.id);
      send(s, null, "end", t.end ? { outcome: t.end.outcome, result: t.end.result } : undefined);
      return;
    }
    send(s, t, "status");
  } catch {
    /* ignore */
  }
}

function setStep(t: Track, kind: CollabStepKind, text: string, meta?: { act: CollabAct; obj: string }): boolean {
  if (t.step && t.step.kind === kind && t.step.text === text) return false;
  t.step = { kind, text, at: Date.now(), ...(meta ? { act: meta.act, obj: meta.obj } : {}) };
  return true;
}

/** fanout 里的每个事件：记最近一步、子 agent 数；变了就排一次回报（每会话每秒最多一次）。 */
export function collabStep(s: Session, ev: Record<string, unknown>): void {
  try {
    const t = tracks.get(s.id);
    if (!t) return;
    let changed = false;
    switch (ev.e) {
      case "thinking_delta":
        if (t.step?.kind !== "think") changed = setStep(t, "think", "思考中");
        break;
      case "text_delta":
        if (t.step?.kind !== "write") changed = setStep(t, "write", "生成回复");
        break;
      case "tool_start": {
        const name = String(ev.name ?? "");
        const args = ev.args as Record<string, unknown> | undefined;
        const meta = toolStepMeta(name, args);
        // 装载工具这类内部动作（toolStepMeta 回 null）不记成一步：最近一步保持上一步
        if (meta) changed = setStep(t, "tool", toolStepText(name, args), meta);
        break;
      }
      case "subagent_start":
        t.subagents++;
        changed = true;
        break;
      case "subagent_end":
        t.subagents = Math.max(0, t.subagents - 1);
        changed = true;
        break;
      default:
        return;
    }
    if (!changed || t.timer) return;
    const wait = Math.max(0, t.lastSent + STEP_MIN_MS - Date.now());
    t.timer = setTimeout(() => {
      t.timer = null;
      if (tracks.get(s.id) === t && s.running) send(s, t, "step");
    }, wait);
    t.timer.unref?.();
  } catch {
    /* ignore */
  }
}
