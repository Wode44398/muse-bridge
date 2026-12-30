// 管会话（dimensio 版）：看一个会话能改什么、改设置、停下、生命周期操作（改名 / 归档 / 删除 / 压缩 / 回退 / 替它答卡）、读最近几条消息。
// 和 bridge 内核 src/runtime/session-family/manage.mjs 同一组动词、同一套规矩：
//   · 这边的会话（dimensio）在这里执行；bridge 那边的（Claude、Codex、Antigravity…）经 bridge 的 /agent/family/manage 交给那边的内核，
//     结果文案也由那边渲染好带回来——同一个工具对两边的会话说的话一样；
//   · 会让用户吃亏的两类先要用户点头：设置往「更宽」走（Setting.loosens 从严到宽）、不可撤回的操作（删除）。这边的目标由调用方给的
//     confirm 去问（工具里弹问答卡）；bridge 那边的目标由那边的内核判要不要问，要问时回 confirm: { question, detail }，这边弹卡、
//     用户同意了再带 confirmed: true 重发一次；
//   · bridge 经 /api/family/manage 来管这边的会话时（family-routes.ts），确认已在 bridge 那边做过，这里只执行（inboundManage）。
// 能管谁：发起会话认得出的任意会话——它这棵树里的、有过往来的（ListSessions 里有），dimensio:<id> 或裸 id 点名的这台 dimensio 上的会话，
// 以及 bridge 那边能认的写法（<agent>:<id>、call_…、grp_…，由那边的内核认）。
import { visibleMessages } from "./agent/state.ts";
import type { Msg } from "./agent/turn.ts";
import { defaultEffort, modelSpec, providerSpec } from "./catalog.ts";
import { agentLabel, isBridgeSide } from "./collab-config.ts";
import { getConfig } from "./config.ts";
import { isQuickPath } from "./quick.ts";
import {
  answerAsk,
  awayApproves,
  compactSession,
  deleteSession,
  emitGlobal,
  getOrLoadSession,
  getSession,
  noteListChanged,
  resolvePermission,
  resolvePlan,
  rewindSession,
  rewindTargetForTurns,
  setSessionAccess,
  setSessionAway,
  setSessionMode,
  stopSession,
  type Session,
} from "./session.ts";
import {
  agentOf,
  bridgeReachable,
  configureSession,
  familyBridge,
  familyLink,
  relationOf,
  resolveTarget,
  titleOf,
  workspaceOf,
} from "./session-family.ts";
import { isArchived, setArchived } from "./sessmgmt/archive.ts";
import { forgetSession as forgetSessMgmt } from "./sessmgmt/store.ts";
import { renameSession } from "./sessmgmt/titles.ts";
import { loadSession } from "./store.ts";
import { accessLock, tenantMode } from "./tenant.ts";

const ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const AGENT_PREFIX_RE = /^([a-z][a-z0-9-]{1,15}):(.+)$/;
const clip = (s: unknown, n: number): string => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n) + "…" : t; };
const isDefault = (v: unknown): boolean => v === null || (typeof v === "string" && /^\s*default\s*$/i.test(v));

export type Setting = {
  key: string;
  label: string;
  value: string | boolean | null | undefined;
  choices?: { id: string; label?: string; note?: string }[];
  type?: "choice" | "bool" | "text";
  when?: "live" | "next" | "idle";
  loosens?: (string | boolean)[];
  // null（"default"）落到的值：判「放宽」时拿它和现值比（不知道落到哪 = 按放宽算）
  default?: string | boolean | null;
  note?: string;
};
export type Pending = { id: string; kind: "approval" | "question" | "plan" | "other"; title: string; detail?: string; answerWith: string };
export type ActionDesc = { name: string; desc: string; irreversible: boolean; idle: boolean };
type Fail = { ok: false; code: string; reason: string };
type ActionOk = { ok: true; text: string };
type Patch = Record<string, string | boolean | null>;

// ── 设置 ─────────────────────────────────────────────────────────────────────
// 权限模式从严到宽：只读与计划都不许写，计划多一个「交计划待批准」的出口；自主按规则放行；全权什么都不问
const MODE_ORDER = ["read-only", "plan", "auto", "bypass"];
const MODE_LABEL: Record<string, string> = { auto: "自主", "read-only": "只读", plan: "计划", bypass: "全权" };
const ACCESS_LABEL: Record<string, string> = { workspace: "仅工作空间", full: "整机" };

// 回默认时各项落到的值（全局配置；访问范围被锁时就是锁定值）——configureLocal 照这个改，settings 照这个报 default
function defaultsOf(): { permission_mode: string; access: string; away: boolean } {
  const g = getConfig();
  return { permission_mode: g.permissionMode, access: accessLock() ?? (g.access === "full" ? "full" : "workspace"), away: false };
}

async function loaded(sid: string): Promise<Session | undefined> {
  if (!ID_RE.test(String(sid ?? ""))) return undefined;
  return getOrLoadSession(sid);
}

/** 这个会话能改的设置与现值（Setting 的形状同 bridge 的 collab/drivers.mjs）。会话不在 / 还没开跑过回 null。 */
export async function sessionSettings(sid: string): Promise<Setting[] | null> {
  const s = await loaded(sid);
  const cfg = s?.cfg;
  if (!s || !cfg) return null;
  let models: { id: string; label?: string }[] = [];
  try { models = providerSpec(cfg.provider).models.map((m) => ({ id: m.id, label: m.label })); } catch { models = []; }
  const efforts = modelSpec(cfg.provider, cfg.model)?.efforts ?? [];
  const modes = MODE_ORDER.filter((m) => m !== "bypass" || !tenantMode());
  const lock = accessLock();
  const accesses = lock ? [lock] : ["workspace", "full"];
  const dflt = defaultsOf();
  let effortDefault: string | null = null;
  try { effortDefault = defaultEffort(cfg.provider, cfg.model); } catch { effortDefault = null; }
  return [
    { key: "model", label: "模型", value: cfg.model, default: getConfig().model, ...(models.length ? { choices: models } : {}), when: "next", note: `同一厂商（${cfg.provider}）的型号，或 auto:<档>（子 agent 调用策略给会话开了时）；在跑的这一轮照旧` },
    { key: "effort", label: "推理强度", value: cfg.thinking, default: effortDefault, ...(efforts.length ? { choices: efforts.map((id) => ({ id })) } : {}), when: "next", note: "按型号收到最近的一档" },
    { key: "permission_mode", label: "权限模式", value: cfg.permissionMode, default: dflt.permission_mode, choices: modes.map((id) => ({ id, label: MODE_LABEL[id] })), when: "live", loosens: modes },
    { key: "access", label: "访问范围", value: cfg.access ?? "workspace", default: dflt.access, choices: accesses.map((id) => ({ id, label: ACCESS_LABEL[id] })), when: "live", loosens: ["workspace", "full"], ...(lock ? { note: `这台 dimensio 锁定为${ACCESS_LABEL[lock]}` } : {}) },
    // 偏好「离开模式下的批准请求 = 默认同意」时，开离开模式等于替用户批掉之后的审批卡：算放宽
    awayApproves()
      ? { key: "away", label: "离开模式", value: cfg.away === true, default: false, type: "bool", when: "live", loosens: [false, true], note: "开着时提问按合理假设继续、要批准的调用按设置直接同意；用户在那个会话里发话就自动关" }
      : { key: "away", label: "离开模式", value: cfg.away === true, default: false, type: "bool", when: "live", note: "开着时提问按合理假设继续、要批准的调用直接拒绝；用户在那个会话里发话就自动关" },
  ];
}

// 请求 → patch（键 → 值；"default" / null = 回默认）。同 bridge 内核的 patchOf
export function patchOf(req: { settings?: unknown; model?: unknown; effort?: unknown }): Patch {
  const raw: Record<string, unknown> = {};
  const s = req.settings && typeof req.settings === "object" && !Array.isArray(req.settings) ? (req.settings as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(s)) if (v !== undefined) raw[k] = v;
  if (req.model !== undefined) raw.model = req.model;
  if (req.effort !== undefined) raw.effort = req.effort;
  const out: Patch = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) continue;
    if (isDefault(v)) { out[k] = null; continue; }
    if (typeof v === "string") { const t = v.trim(); out[k] = t ? t.slice(0, 200) : k === "model" || k === "effort" ? null : ""; continue; }
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

const choiceLabel = (s: Setting | undefined, v: unknown): string => {
  if (v === null || v === undefined || v === "") return "默认";
  if (typeof v === "boolean") return v ? "开启" : "关闭";
  const c = s?.choices?.find((x) => x.id === v);
  return c?.label && c.label !== v ? `${c.label}（${String(v)}）` : String(v);
};
// 往「更宽」走：两个值都在顺序表里、新值排在后面（当前值不在表里时按第二档算起点，同 bridge 内核）。
// 回默认（null）按它落到的值（Setting.default）比：不比的话只读的会话写一个 "default" 就回到了全局的「自主」，不经用户点头；
// 落到哪不知道、或落到的值不在顺序表里，按放宽算
export function loosening(s: Setting | undefined, want: unknown): boolean {
  if (!s?.loosens?.length || want === undefined) return false;
  const reset = want === null;
  if (reset) {
    if (s.default === undefined || s.default === null) return true;
    want = s.default;
  }
  const at = (x: unknown) => s.loosens!.findIndex((y) => y === x || String(y) === String(x));
  const wi = at(want);
  if (wi < 0) return reset;
  let ci = at(s.value);
  if (ci < 0) ci = Math.min(1, s.loosens.length - 1);
  return wi > ci;
}

/** 按设置表校验 patch：{ ok, settings } 或 { ok:false, reason }（什么都没改）。model / effort 的取值交给 configureSession 认（清单可能不全）。 */
async function checkPatch(sid: string, patch: Patch): Promise<{ ok: true; settings: Setting[] } | Fail> {
  const settings = await sessionSettings(sid);
  if (!settings) return { ok: false, code: "not_found", reason: "这个 dimensio 会话不在了（或还没开跑过）" };
  if (!Object.keys(patch).length) return { ok: false, code: "bad_args", reason: "没有要改的：给 model、effort 或 settings 里至少一项（只给 to 是查看它能改什么）。" };
  const byKey = new Map(settings.map((s) => [s.key, s]));
  const unknown = Object.keys(patch).filter((k) => !byKey.has(k));
  if (unknown.length) return { ok: false, code: "bad_args", reason: `dimensio 会话没有这些设置：${unknown.join("、")}。能改的：${settings.map((s) => s.key).join("、")}。什么都没改。` };
  for (const [k, v] of Object.entries(patch)) {
    const s = byKey.get(k)!;
    if (k === "model" || k === "effort" || v === null) continue;
    if (s.type === "bool" && typeof v !== "boolean") return { ok: false, code: "bad_args", reason: `${k} 要写 true 或 false。什么都没改。` };
    if (s.type !== "bool" && s.choices?.length && !s.choices.some((c) => c.id === v)) {
      return { ok: false, code: "bad_args", reason: `${k} 没有「${clip(v, 60)}」这一项，可选：${s.choices.map((c) => c.id).join(" / ")}。什么都没改。` };
    }
  }
  return { ok: true, settings };
}

export type ConfigureOk = { ok: true; applied: "live" | "next"; changed: Record<string, string | boolean | null>; note: string; settings: Setting[] };
/**
 * 改一个 dimensio 会话的设置（不问用户：bridge 来的已在那边问过，本机工具在 configureGated 里先问）。
 * model / effort 落在会话配置快照上（configureSession：在跑的这一轮照旧）；permission_mode / access / away 当场生效。
 * applied：在跑、而且只动了当场生效的那几项 = "live"；其余 "next"。
 */
export async function configureLocal(sid: string, patch: Patch): Promise<ConfigureOk | Fail> {
  const chk = await checkPatch(sid, patch);
  if (!chk.ok) return chk;
  const s = (await loaded(sid))!;
  const changed: Record<string, string | boolean | null> = {};
  const notes: string[] = [];
  if ("model" in patch || "effort" in patch) {
    const want = {
      ...("model" in patch ? { model: patch.model === null ? null : String(patch.model) } : {}),
      ...("effort" in patch ? { effort: patch.effort === null ? null : String(patch.effort) } : {}),
    };
    const r = await configureSession(sid, want);
    if (!r.ok) return { ok: false, code: "bad_args", reason: r.reason };
    if ("model" in patch) changed.model = r.model;
    changed.effort = r.effort;
    if (r.note) notes.push(r.note);
  }
  const g = defaultsOf();
  if ("permission_mode" in patch) {
    const mode = patch.permission_mode ?? g.permission_mode;
    const r = setSessionMode(s, mode);
    if (!r.ok) return { ok: false, code: "failed", reason: `权限模式没改成：${r.error ?? "原因不明"}${Object.keys(changed).length ? `（${Object.keys(changed).join("、")} 已改）` : ""}` };
    changed.permission_mode = String(mode);
  }
  if ("access" in patch) {
    const access = patch.access ?? g.access;
    const r = setSessionAccess(s, access);
    if (!r.ok) return { ok: false, code: "failed", reason: `访问范围没改成：${r.error ?? "原因不明"}${Object.keys(changed).length ? `（${Object.keys(changed).join("、")} 已改）` : ""}` };
    changed.access = String(access);
    if (s.cfg?.permissionMode === "bypass") notes.push("全权档期间访问范围不起作用，切出全权后按新的算");
  }
  if ("away" in patch) {
    const away = patch.away === null ? false : patch.away === true;
    const r = setSessionAway(s, away);
    if (!r.ok) return { ok: false, code: "failed", reason: `离开模式没改成：${r.error ?? "原因不明"}` };
    changed.away = away;
  }
  const slow = "model" in patch || "effort" in patch;
  return { ok: true, applied: s.running && !slow ? "live" : "next", changed, note: notes.join("；"), settings: (await sessionSettings(sid)) ?? chk.settings };
}

// ── 在等人回答的卡 ────────────────────────────────────────────────────────────
// 取值同 bridge 会话工具 manage_session 的写法（src/mcp/session-tools/verbs.mjs），另收几个常见同义词
const ANSWER_ASK = 'answers：每个问题一项，写选项名或自己的回答，或 {selected:[…], custom:"…"}（只有一个问题时也可以直接写一个字符串）';
const ANSWER_PERMISSION = 'decision："once"（允许这一次）/ "always"（本会话都允许）/ "deny"（拒绝，feedback 写原因）';
const ANSWER_PLAN = 'decision："accept"（批准，它切到自主模式接着做）/ "reject" 或 "revise"（退回，feedback 写要改什么）';

// 同 bridge 核心 src/runtime/user-only.mjs 的 USER_ONLY_WAITING
const USER_ONLY_WAITING = "有一张卡只能用户本人在界面上答，请提醒用户打开该会话处理。";
/** 有没有只能用户本人答的卡在等：pendingOf 不列它们，只据此说一句，不带内容与编号。 */
export const userOnlyPending = (sid: string): boolean =>
  [...(getSession(sid)?.pendingAsks.values() ?? [])].some((p) => (p.questions ?? []).some((q) => q.userOnly));

/** 这个会话此刻在等人回答的卡（只有在内存里、在跑的会话才会有）。 */
export function pendingOf(sid: string): Pending[] {
  const s = getSession(sid);
  if (!s) return [];
  const out: Pending[] = [];
  for (const [id, p] of s.pendingAsks) {
    const qs = p.questions ?? [];
    if (qs.some((q) => q.userOnly)) continue; // 征求同意的卡只给用户本人答
    out.push({
      id, kind: "question",
      title: clip(qs.map((q) => q.question).join(" / ") || "提问", 300),
      detail: clip(qs.map((q) => `${q.header || q.question}：${(q.options ?? []).map((o) => o.label).join(" / ")}${q.multiSelect ? "（可多选）" : ""}`).join("；"), 600),
      answerWith: ANSWER_ASK,
    });
  }
  for (const [id, p] of s.pendingPermissions) {
    out.push({ id, kind: "approval", title: clip(`${p.tool}：${p.subject}`, 300), ...(p.why ? { detail: clip(p.why, 300) } : {}), answerWith: p.noSession ? ANSWER_PERMISSION.replace(' / "always"（本会话都允许）', "") : ANSWER_PERMISSION });
  }
  for (const [id, p] of s.pendingPlans) out.push({ id, kind: "plan", title: "计划待批准", detail: clip(p.plan, 600), answerWith: ANSWER_PLAN });
  return out;
}

// 答提问：answers 是数组（每个问题一项：字符串、字符串数组，或 { selected, custom }）、对象（键 = 问题的 header 或问句），
// 或一个字符串（只有一个问题时）。和选项名对得上的算选了那一项，对不上的按「其他」自己写的回答
function askAnswers(questions: { header: string; question: string; multiSelect: boolean; options: { label: string }[] }[], raw: unknown): { selected: string[]; custom: boolean }[] | null {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? questions.map((q) => (raw as Record<string, unknown>)[q.header] ?? (raw as Record<string, unknown>)[q.question])
      : typeof raw === "string" && questions.length === 1 ? [raw] : [];
  if (!list.some((x) => x !== undefined && x !== null && x !== "")) return null;
  return questions.map((q, i) => {
    const v = list[i];
    // { selected:[选项名…], custom:"自己写的" }：自己写了就按「其他」，否则按选的那几项
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const o = v as { selected?: unknown; custom?: unknown };
      const custom = typeof o.custom === "string" ? o.custom.trim() : "";
      if (custom) return { selected: [custom], custom: true };
      const sel = (Array.isArray(o.selected) ? o.selected : []).map((x) => String(x).trim()).filter(Boolean);
      const known = sel.map((x) => q.options.find((op) => op.label.trim().toLowerCase() === x.toLowerCase())?.label).filter((x): x is string => Boolean(x));
      return known.length === sel.length && known.length ? { selected: q.multiSelect ? known : known.slice(0, 1), custom: false } : { selected: sel.length ? [sel.join("；")] : [], custom: sel.length > 0 };
    }
    const one = (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map((x) => String(x));
    const vals = (q.multiSelect ? one.flatMap((x) => x.split("|")) : one).map((x) => x.trim()).filter(Boolean);
    const labels = new Map(q.options.map((o) => [o.label.trim().toLowerCase(), o.label]));
    const picked = vals.map((x) => labels.get(x.toLowerCase())).filter((x): x is string => Boolean(x));
    if (picked.length === vals.length && picked.length) return { selected: q.multiSelect ? picked : picked.slice(0, 1), custom: false };
    return { selected: vals.length ? [vals.join("；")] : [], custom: vals.length > 0 };
  });
}

function answerCard(sid: string, args: Record<string, unknown>): ActionOk | Fail {
  const s = getSession(sid);
  const id = String(args.id ?? "").trim();
  if (!s) return { ok: false, code: "not_found", reason: "这个 dimensio 会话现在没有在等人回答的卡。" };
  // 要点名：替它答卡等于替用户做决定，不按「只有一张」猜（同 bridge 内核）
  if (!id) {
    const all = pendingOf(sid);
    if (!all.length && userOnlyPending(sid)) return { ok: false, code: "refused", reason: `这个 dimensio 会话：${USER_ONLY_WAITING}` };
    if (!all.length) return { ok: false, code: "not_found", reason: "这个 dimensio 会话现在没有在等人回答的卡。" };
    return { ok: false, code: "bad_args", reason: `answer 要给 id：在等的卡有 ${all.map((p) => `${p.id}（${clip(p.title, 40)}）`).join("、")}。` };
  }
  const decision = String(args.decision ?? "").trim().toLowerCase();
  const feedback = typeof args.feedback === "string" && args.feedback.trim() ? args.feedback.trim().slice(0, 2000) : undefined;
  const ask = s.pendingAsks.get(id);
  if (ask?.questions.some((q) => q.userOnly)) return { ok: false, code: "refused", reason: "这张卡只能用户本人在界面上答。" };
  if (ask) {
    const answers = askAnswers(ask.questions, args.answers ?? (decision ? args.decision : undefined));
    if (!answers) return { ok: false, code: "bad_args", reason: `这是一张提问卡：${ANSWER_ASK}。` };
    if (!answerAsk(s, id, answers)) return { ok: false, code: "not_found", reason: "那张卡已经答过或撤掉了。" };
    return { ok: true, text: "已替它回答提问，它会接着跑。" };
  }
  const perm = s.pendingPermissions.get(id);
  if (perm) {
    const d = ["once", "allow"].includes(decision) ? "once" : ["always", "session"].includes(decision) ? "session" : ["deny", "reject"].includes(decision) ? "deny" : "";
    if (!d) return { ok: false, code: "bad_args", reason: `这是一张审批卡：${ANSWER_PERMISSION}。` };
    if (!resolvePermission(s, id, d, feedback)) return { ok: false, code: "not_found", reason: "那张卡已经答过或撤掉了。" };
    return { ok: true, text: d === "deny" ? "已替它拒绝这次调用，它会换个办法或收尾。" : d === "session" ? "已替它批准（本会话都允许），它会接着跑。" : "已替它批准这一次，它会接着跑。" };
  }
  if (s.pendingPlans.has(id)) {
    const yes = ["accept", "approve", "approved", "allow", "once", "yes"].includes(decision);
    const no = ["reject", "rejected", "revise", "deny", "no"].includes(decision);
    if (!yes && !no) return { ok: false, code: "bad_args", reason: `这是一张计划卡：${ANSWER_PLAN}。` };
    if (!resolvePlan(s, id, yes, feedback)) return { ok: false, code: "not_found", reason: "那张卡已经答过或撤掉了。" };
    return { ok: true, text: yes ? "已替它批准计划，它切到自主模式接着做。" : "已退回计划，它会按意见改。" };
  }
  return { ok: false, code: "not_found", reason: `没有 id 为 ${clip(id, 60)} 的卡（已经答过，或写错了）。` };
}

// ── 读消息 ───────────────────────────────────────────────────────────────────
const textOf = (m: Msg): string =>
  (m.role === "user" && typeof m.displayText === "string" ? m.displayText : m.content.map((b) => (b.t === "text" ? b.text : "")).join("")).trim();

/** 最近 limit 条看得见的消息（只要文字；工具调用、工具结果、内部消息不算）。 */
export async function readMessages(sid: string, limit: number, maxEach = 6000): Promise<{ title: string; running: boolean; messages: { role: string; text: string }[] } | null> {
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit) || 1)));
  const live = getSession(sid);
  let messages: Msg[] | undefined = live?.state?.messages;
  if (!messages) {
    try { messages = ID_RE.test(sid) ? (await loadSession(sid))?.messages : undefined; } catch { messages = undefined; }
  }
  if (!messages) return null;
  const out: { role: string; text: string }[] = [];
  const vis = visibleMessages(messages);
  for (let i = vis.length - 1; i >= 0 && out.length < n; i--) {
    const t = textOf(vis[i]);
    if (t) out.push({ role: vis[i].role, text: t.slice(0, maxEach) });
  }
  return { title: await titleOf(sid), running: Boolean(live?.running), messages: out.reverse() };
}

// ── 操作 ─────────────────────────────────────────────────────────────────────
// 说明同 bridge 内核 manage.mjs 的 ACTIONS（这边实现了的几样）
type LocalAction = { desc: string; irreversible?: boolean; idle?: boolean; run: (sid: string, args: Record<string, unknown>) => Promise<ActionOk | Fail> };
export const LOCAL_ACTIONS: Record<string, LocalAction> = {
  rename: {
    desc: "改标题（title；不能为空）",
    async run(sid, args) {
      const r = await renameSession(sid, args.title);
      if (!r.ok || !r.title) return { ok: false, code: "bad_args", reason: r.error === "标题不能为空" ? "title 不能为空：dimensio 不支持回到自动标题。" : r.error ?? "更新失败" };
      emitGlobal({ e: "session_title", id: sid, title: r.title, at: Date.now() });
      noteListChanged("sessions");
      return { ok: true, text: `已改名为「${r.title}」。` };
    },
  },
  archive: {
    desc: "归档（从侧栏收起，能恢复）",
    async run(sid) {
      if (isArchived(sid)) return { ok: true, text: "它本来就在归档里。" };
      const r = setArchived([sid], true, "user", { quick: (id) => isQuickPath(getSession(id)?.cfg?.workspace) });
      if (!r.changed.length) return { ok: false, code: "busy", reason: "它正在跑、在等人回答，或有排队的消息（快照对话也不归档），这会儿归档不了。" };
      return { ok: true, text: "已归档（侧栏的归档里能找回）。" };
    },
  },
  unarchive: {
    desc: "取消归档",
    async run(sid) {
      if (!isArchived(sid)) return { ok: true, text: "它不在归档里。" };
      setArchived([sid], false);
      return { ok: true, text: "已取消归档。" };
    },
  },
  delete: {
    desc: "删除",
    irreversible: true,
    async run(sid) {
      const { deleted } = await deleteSession(sid);
      forgetSessMgmt(sid);
      noteListChanged("sessions");
      return deleted ? { ok: true, text: "已删除（它在跑的轮、后台命令与预览服务一并停掉了）。" } : { ok: false, code: "not_found", reason: "没有这个会话（可能已经删掉了）。" };
    },
  },
  compact: {
    desc: "压缩上下文（只在空闲时）",
    idle: true,
    async run(sid) {
      const r = await compactSession(sid);
      if (!r.ok) return { ok: false, code: r.code === "running" ? "busy" : r.code ?? "failed", reason: r.code === "empty" ? "上下文还很短，没有可压缩的。" : r.error ?? "没压成" };
      return { ok: true, text: `已压缩上下文${r.before && r.after ? `（约 ${r.before} → ${r.after} tokens）` : ""}。` };
    },
  },
  rewind: {
    desc: "对话往回退 turns 轮（只退对话，不动文件）",
    idle: true,
    async run(sid, args) {
      const turns = Number(args.turns);
      if (!Number.isInteger(turns) || turns < 1) return { ok: false, code: "bad_args", reason: "turns 要给一个正整数：往回退几轮。" };
      const live = getSession(sid);
      let messages: Msg[] | undefined = live?.state?.messages;
      if (!messages) { try { messages = (await loadSession(sid))?.messages; } catch { messages = undefined; } }
      if (!messages) return { ok: false, code: "not_found", reason: "这个会话读不出来。" };
      const target = rewindTargetForTurns(messages, turns);
      if (!target) return { ok: false, code: "bad_args", reason: `对话里没有 ${turns} 轮可退（更早的可能已压缩进摘要）。` };
      const r = await rewindSession(sid, target);
      if (!r.ok) return { ok: false, code: r.code === "running" ? "busy" : r.code ?? "failed", reason: r.error ?? "没退成" };
      const files = r.changedFiles?.length ? `那之后改过的文件保持现状：${r.changedFiles.slice(0, 10).join("、")}${r.changedFiles.length > 10 ? ` 等 ${r.changedFiles.length} 个` : ""}。` : "文件没动。";
      return { ok: true, text: `已把对话往回退 ${turns} 轮（退前的现场拍了检查点，dimensio 页面里能撤销）。${files}` };
    },
  },
  answer: {
    desc: "替它回答在等的提问或审批（id；decision 或 answers）",
    async run(sid, args) { return answerCard(sid, args); },
  },
};
export const localActions = (): ActionDesc[] =>
  Object.entries(LOCAL_ACTIONS).map(([name, a]) => ({ name, desc: a.desc, irreversible: a.irreversible === true, idle: a.idle === true }));
export const API_HINT = "排队消息、目标、检查点回滚、逐文件撤销等：经 bridge 操作 api.call 调 /api/harness/api/sessions/<会话 id>/… 下的接口（api.routes 列出全部），或在 dimensio 页面里操作。";

async function sessionExists(sid: string): Promise<boolean> {
  if (!ID_RE.test(String(sid ?? ""))) return false;
  if (getSession(sid)) return true;
  try { return Boolean(await loadSession(sid)); } catch { return false; }
}

// ── bridge 来管这边的会话（/api/family/manage，确认已在 bridge 那边做过）─────────────
/**
 * action：settings / configure { patch } / pending / read { limit } / LOCAL_ACTIONS 里的操作。
 * 回 { ok:true, … } 或 { ok:false, code, reason }。idle 的操作在跑时直接拒（bridge 内核也拦，这里兜一层）。
 */
export async function inboundManage(sid: string, action: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (!(await sessionExists(sid))) return { ok: false, code: "not_found", reason: "这个 dimensio 会话不在了" };
  if (action === "settings") {
    const settings = await sessionSettings(sid);
    return settings ? { ok: true, settings } : { ok: false, code: "not_found", reason: "这个 dimensio 会话还没开跑过" };
  }
  if (action === "configure") {
    const patch = patchOf({ settings: args.patch });
    const r = await configureLocal(sid, patch);
    return r.ok ? { ok: true, applied: r.applied, changed: r.changed, note: r.note } : r;
  }
  if (action === "pending") return { ok: true, pending: pendingOf(sid), ...(userOnlyPending(sid) ? { userOnlyPending: true } : {}) };
  if (action === "read") {
    const r = await readMessages(sid, Number(args.limit) || 20);
    return r ? { ok: true, ...r } : { ok: false, code: "not_found", reason: "这个会话读不出来" };
  }
  const a = LOCAL_ACTIONS[action];
  if (!a) return { ok: false, code: "unsupported", reason: `dimensio 会话不支持「${clip(action, 40)}」` };
  if (a.idle && getSession(sid)?.running) return { ok: false, code: "busy", reason: `它正在跑，「${action}」只能在空闲时做` };
  return a.run(sid, args && typeof args === "object" ? args : {});
}

// ── 会话工具用：认目标、执行、出文案 ─────────────────────────────────────────────
export type Target =
  | { side: "local"; id: string; title: string; relation: string }
  | { side: "bridge"; to: string; agent: string; id?: string }
  | { err: string };

/** 发起会话 me 要管的目标。bridge 那边的只粗认（交给那边的内核细认）；认不出、这边又碰不到 bridge 时回 err。 */
export async function manageTarget(me: string, to: unknown): Promise<Target> {
  const v = String(to ?? "").trim();
  if (!me) return { err: "当前会话还没有 id。" };
  if (!v) return { err: "to 要给：会话的 id 或 name（ListSessions 里有），或者 <agent>:<会话 id>。" };
  if (/:members$/.test(v)) return { err: "「…:members」只用于发消息；管会话一次点名一个。" };
  const local = async (id: string): Promise<Target> => ({ side: "local", id, title: familyLink(id)?.title || (await titleOf(id)) || id.slice(0, 8), relation: id === me ? "self" : resolveTarget(me, id) === id ? relationOf(me, id) : "other" });
  const m = AGENT_PREFIX_RE.exec(v);
  if (m && m[1] === "dimensio") {
    if (await sessionExists(m[2])) return local(m[2]);
    return { err: `这台 dimensio 上没有会话 ${clip(m[2], 80)}。` };
  }
  const id = resolveTarget(me, v);
  if (id) {
    const agent = agentOf(id);
    if (isBridgeSide(agent)) return { side: "bridge", to: `${agent}:${id}`, agent, id };
    return local(id);
  }
  if (m && isBridgeSide(m[1])) return bridgeReachable() ? { side: "bridge", to: v, agent: m[1] } : { err: `「${clip(v, 80)}」是 bridge 里的 ${agentLabel(m[1])} 会话，这个 dimensio 不是 bridge 拉起的，碰不到。` };
  if (v === me || (await sessionExists(v))) return local(v);
  if (bridgeReachable()) return { side: "bridge", to: v, agent: m ? m[1] : "" };
  return { err: `找不到会话「${clip(v, 80)}」：写 ListSessions 里的 id 或 name，或者 dimensio:<会话 id>。` };
}

export type Confirm = (question: string, detail: string) => Promise<{ go: boolean; why?: string }>;
export type ManageOutcome = { ok: boolean; text: string; code?: string; target?: string; agent?: string; title?: string; declined?: boolean; wasRunning?: boolean };
const DECLINED = (why: string | undefined) => `没有做：这一步要用户在卡上同意，用户没有同意（${why || "没人回答"}）。在回复里说明想做什么、为什么，等用户决定。`;

// 结果文案（同 bridge 内核 manage.mjs 的 describeText / configureText / manageText，工具名用 dimensio 的）
const STATE_TXT: Record<string, string> = { working: "正在跑", idle: "空闲" };
const WHEN_TXT: Record<string, string> = { live: "在跑时当场生效", next: "下一轮生效", idle: "只在空闲时能改" };
const REL_TXT: Record<string, string> = { self: "就是当前会话", child: "你开的子会话", parent: "你的父会话", sibling: "同级会话", linked: "有过往来的会话", other: "和你没有往来的会话" };
function settingLine(s: Setting): string {
  const cur = s.value === undefined ? "（现在的值读不到）" : `现在：${choiceLabel(s, s.value)}`;
  const choices = s.choices?.length
    ? `；可选 ${s.choices.slice(0, 24).map((c) => (c.label && c.label !== c.id ? `${c.id}（${c.label}）` : c.id)).join(" / ")}${s.choices.length > 24 ? ` 等 ${s.choices.length} 项` : ""}`
    : s.type === "bool" ? "；true / false" : "";
  const extra = [s.when ? WHEN_TXT[s.when] ?? "" : "", s.loosens?.length ? "往宽里改要用户同意" : "", s.note ?? ""].filter(Boolean).join("，");
  return `- ${s.key}（${s.label || s.key}）${cur}${choices}${extra ? `；${extra}` : ""}`;
}
async function describeLocal(t: { id: string; title: string; relation: string }): Promise<string> {
  const settings = (await sessionSettings(t.id)) ?? [];
  const pending = pendingOf(t.id);
  const rel = REL_TXT[t.relation] ?? "";
  const state = getSession(t.id)?.running ? "working" : "idle";
  const lines = [`dimensio 会话「${t.title}」（id: ${t.id}${rel ? `，${rel}` : ""}），${STATE_TXT[state]}。`];
  if (settings.length) lines.push('能改的设置（ConfigureSession：model / effort 直接写，其余写进 settings，"default" = 回默认）：', ...settings.map(settingLine));
  else lines.push("它还没开跑过，没有能改的设置。");
  const acts = localActions().map((a) => `${a.name}（${a.desc}${a.irreversible ? "，撤不回，要用户同意" : ""}${a.idle ? "，只在空闲时" : ""}）`);
  lines.push(`能做的操作（ManageSession 的 action）：${acts.join("；")}。停下这一轮用 StopSession。`);
  if (pending.length) {
    lines.push('在等人回答的卡（ManageSession action:"answer" 替它答）：');
    for (const p of pending.slice(0, 10)) lines.push(`- ${p.id}：${p.kind}，${clip(p.title, 160)}${p.detail ? ` — ${clip(p.detail, 200)}` : ""}（${p.answerWith}）`);
  }
  if (userOnlyPending(t.id)) lines.push(USER_ONLY_WAITING);
  lines.push(`别的操作：${API_HINT}`);
  return lines.join("\n");
}

// 写法同 bridge 内核：回默认写成「自主（auto）（默认）」
const shownValue = (s: Setting, v: unknown): string => (v === null && s.default !== undefined && s.default !== null ? `${choiceLabel(s, s.default)}（默认）` : choiceLabel(s, v));

async function configureGated(t: { id: string; title: string; relation: string }, patch: Patch, confirm: Confirm): Promise<ManageOutcome> {
  const chk = await checkPatch(t.id, patch);
  if (!chk.ok) return { ok: false, code: chk.code, text: "没有改：" + chk.reason };
  const byKey = new Map(chk.settings.map((s) => [s.key, s]));
  const looser = Object.entries(patch).filter(([k, v]) => loosening(byKey.get(k), v));
  // 自己给自己放宽权限：卡上问的是「放宽它」，点头的人分不清这是在给正在问的这个会话松绑——一律不做，留给用户在页面上改
  if (looser.length && t.relation === "self") {
    return { ok: false, code: "refused", text: `没有改：当前会话不能放宽自己的${looser.map(([k]) => byKey.get(k)?.label || k).join("、")}。需要的话请用户在 dimensio 页面上改。` };
  }
  if (looser.length) {
    const what = looser.map(([k, v]) => { const s = byKey.get(k)!; return `${s.label || k}从「${choiceLabel(s, s.value)}」放宽到「${shownValue(s, v)}」`; }).join("，");
    const c = await confirm(`dimensio 请求把 dimensio 会话「${clip(t.title, 40)}」的${what}，是否允许？`, "放宽后它做更多事不再逐次询问");
    if (!c.go) return { ok: false, declined: true, code: "declined", text: `没有改：${what}要用户在卡上同意，用户没有同意（${c.why || "没人回答"}）。在回复里说明想放宽什么、为什么，等用户决定。` };
  }
  const r = await configureLocal(t.id, patch);
  if (!r.ok) return { ok: false, code: r.code, text: "没有改：" + r.reason };
  const sk = new Map(r.settings.map((s) => [s.key, s]));
  const parts = Object.entries(r.changed).map(([k, v]) => `${sk.get(k)?.label ?? k} ${choiceLabel(sk.get(k), v)}`);
  const when = r.applied === "live" ? "它正在跑，这一轮剩下的部分已经按新的跑。" : getSession(t.id)?.running ? "它正在跑：这一轮按原来的设置跑完，下一轮起用新的。" : "它下一轮开跑时生效。";
  return { ok: true, text: `已把 dimensio 会话「${t.title}」改成：${parts.join("、") || "（原样）"}。${when}${r.note ? " " + r.note : ""}` };
}

function stopLocal(me: string, t: { id: string; title: string }): ManageOutcome {
  if (t.id === me) return { ok: false, code: "bad_args", text: "没有停：不能停下当前会话自己；要收尾就直接结束这一轮。" };
  const running = Boolean(getSession(t.id)?.running);
  if (running) stopSession(t.id);
  return running
    ? { ok: true, wasRunning: true, text: `已停下 dimensio 会话「${t.title}」这一轮（它的后台命令与预览服务一并停掉）。已经改过的东西留在原处；要它接着做，用 SendMessage 给它发消息。` }
    : { ok: true, wasRunning: false, text: `dimensio 会话「${t.title}」现在没在跑，不用停。` };
}

async function actLocal(me: string, t: { id: string; title: string }, action: string, args: Record<string, unknown>, confirm: Confirm): Promise<ManageOutcome> {
  const a = LOCAL_ACTIONS[action];
  if (!a) return { ok: false, code: "unsupported", text: `没有做：dimensio 会话不支持「${clip(action, 40)}」。它能做的：info / ${Object.keys(LOCAL_ACTIONS).join(" / ")}；别的操作：${API_HINT}` };
  if (t.id === me && (action === "delete" || action === "archive" || action === "compact" || action === "rewind" || action === "answer")) return { ok: false, code: "bad_args", text: `没有做：「${action}」不能对当前会话自己做。` };
  const who = `dimensio 会话「${clip(t.title, 40)}」`;
  if (a.idle && getSession(t.id)?.running) return { ok: false, code: "busy", text: `没有做：${who}正在跑，「${action}」只能在空闲时做：先 StopSession，或等它这一轮结束。` };
  if (a.irreversible) {
    const c = await confirm(`dimensio 请求${a.desc.replace(/（.*$/, "")} ${who}，是否允许？`, "这一步做了就撤不回");
    if (!c.go) return { ok: false, declined: true, code: "declined", text: `没有做：「${action}」撤不回，要用户在卡上同意，用户没有同意（${c.why || "没人回答"}）。` };
  }
  // 替它选「本会话都允许」等于放宽它的权限：同 bridge 内核，先要用户点头
  if (action === "answer" && ["always", "session", "auto"].includes(String(args.decision ?? "").trim().toLowerCase())) {
    const c = await confirm(`dimensio 请求替 ${who}在审批卡上选「以后都允许」，是否允许？`, "之后同类调用不再逐次询问");
    if (!c.go) return { ok: false, declined: true, code: "declined", text: `没有做：「以后都允许」要用户在卡上同意，用户没有同意（${c.why || "没人回答"}）。` };
  }
  const r = await a.run(t.id, args);
  return r.ok ? { ok: true, text: r.text } : { ok: false, code: r.code, text: "没有做：" + r.reason };
}

// bridge 那边：先不带 confirmed 发；那边的内核要用户点头时回 confirm: { question, detail }，这边弹卡，同意了带 confirmed: true 重发
async function viaBridge(me: string, t: { to: string; agent: string }, body: Record<string, unknown>, confirm: Confirm): Promise<ManageOutcome> {
  const cwd = workspaceOf(me);
  const send = (confirmed: boolean) => familyBridge.call("manage", { from: me, to: t.to, ...body, confirmed, ...(cwd ? { cwd } : {}) }, 60_000);
  let r = await send(false);
  const need = r.ok !== true && r.confirm && typeof r.confirm === "object" ? (r.confirm as { question?: unknown; detail?: unknown }) : null;
  if (need && typeof need.question === "string" && need.question) {
    const c = await confirm(need.question, typeof need.detail === "string" ? need.detail : "");
    if (!c.go) return { ok: false, declined: true, code: "declined", text: DECLINED(c.why), agent: t.agent };
    r = await send(true);
  }
  const ok = r.ok === true;
  const text = typeof r.text === "string" && r.text ? r.text : ok ? "已完成。" : "没有做：" + String(r.error ?? r.reason ?? "bridge 没答应");
  return {
    ok, text,
    ...(typeof r.code === "string" ? { code: r.code } : {}),
    ...(typeof r.target === "string" ? { target: r.target } : typeof r.id === "string" ? { target: r.id } : {}),
    agent: typeof r.agent === "string" ? r.agent : t.agent,
    ...(typeof r.title === "string" ? { title: r.title } : {}),
    ...(typeof r.wasRunning === "boolean" ? { wasRunning: r.wasRunning } : {}),
  };
}
// bridge 太旧、没有 /agent/family/manage（familyBridge.call 认 404 抛 permanent）
const oldBridge = (e: unknown): boolean => Boolean((e as { permanent?: boolean })?.permanent) && /版本太旧/.test(String((e as Error)?.message ?? ""));
export const OLD_BRIDGE = "bridge 版本太旧，还没有统一的管会话接口：这一步在那一家的页面里做，或等 bridge 更新。";

/**
 * 会话工具的入口：action = info / configure / stop / read / 其余操作。req 里 settings / model / effort 给 configure，messages 给 read，
 * 其余（title / turns / id / decision / answers / feedback）给操作。confirm 由工具弹问答卡。
 * fallback：bridge 太旧时 stop / configure 走老接口（调用方给，只管自己开的子会话）。
 */
export async function manageFrom(
  me: string,
  req: { to: unknown; action: string; settings?: unknown; model?: unknown; effort?: unknown; messages?: number; args?: Record<string, unknown> },
  confirm: Confirm,
  fallback?: () => Promise<ManageOutcome>,
): Promise<ManageOutcome> {
  const t = await manageTarget(me, req.to);
  if ("err" in t) return { ok: false, code: "not_found", text: "没找到：" + t.err };
  const action = req.action;
  if (t.side === "local") {
    const base = { target: t.id, agent: "dimensio", title: t.title };
    if (action === "info") {
      if (!(await sessionExists(t.id))) return { ...base, ok: false, code: "not_found", text: "没看到：这个 dimensio 会话不在了。" };
      return { ...base, ok: true, text: await describeLocal(t) };
    }
    if (action === "configure") return { ...base, ...(await configureGated(t, patchOf(req), confirm)) };
    if (action === "stop") return { ...base, ...stopLocal(me, t) };
    if (action === "read") {
      const r = await readMessages(t.id, req.messages ?? 1);
      if (!r) return { ...base, ok: false, code: "not_found", text: "没读到：这个会话读不出来。" };
      return { ...base, ok: true, text: renderMessages(`dimensio 会话「${t.title}」`, r.messages, r.running) };
    }
    return { ...base, ...(await actLocal(me, t, action, req.args ?? {}, confirm)) };
  }
  if (!bridgeReachable()) return { ok: false, code: "unsupported", text: `没有做：「${clip(req.to, 80)}」是 bridge 里的会话，这个 dimensio 不是 bridge 拉起的，碰不到。` };
  const body: Record<string, unknown> = { action };
  if (action === "configure") {
    if (req.settings && typeof req.settings === "object") body.settings = req.settings;
    if (req.model !== undefined) body.model = req.model;
    if (req.effort !== undefined) body.effort = req.effort;
  } else if (action === "read") body.args = { limit: req.messages ?? 1 };
  else if (req.args) body.args = req.args;
  try {
    return await viaBridge(me, t, body, confirm);
  } catch (e) {
    if (oldBridge(e) && fallback) return fallback();
    if (oldBridge(e)) return { ok: false, code: "unsupported", text: "没有做：" + OLD_BRIDGE };
    return { ok: false, code: "failed", text: `没有做：bridge 那边没答：${(e as Error).message}` };
  }
}

export function renderMessages(who: string, messages: { role: string; text: string }[], running: boolean): string {
  if (!messages.length) return `${who}还没有消息${running ? "（它正在跑第一轮）" : ""}。`;
  const head = `${who}最近 ${messages.length} 条消息${running ? "（它正在跑，最新的可能还没写完）" : ""}：`;
  return [head, ...messages.map((m) => `\n[${m.role === "assistant" ? "assistant" : "user"}]\n${m.text}`)].join("\n");
}
