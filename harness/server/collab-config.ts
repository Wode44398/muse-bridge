// 跨 agent 协作的配置缓存（bridge 协作第 3 期 S5c）：bridge 那边哪几家 agent 能派活、哪些文件夹开着协作（「先问我」、上限、协作说明）。
// 来源只有 bridge（modules/dimensio/server/collab.mjs 的 dimensioCollabConfig）：
//   · harness 起来时拉一次（POST /agent/family/config，session-family.ts 的 refreshCollabConfig），之后每 5 分钟兜底一次；
//   · bridge 那边协作空间变了、或者这个实例刚起来时推过来（POST /api/family/config，family-routes.ts）。
// 拉不到（独立跑的 dimensio、老 bridge 没有这个接口）时为 null：工具的 agent 枚举退回 ['dimensio','claude']，不认任何协作空间——
// 和第 3 期之前一模一样。协作说明（brief）由 bridge 用 collabBrief(ctx, { agent:'dimensio', cwd }) 渲染好，这里原样拼进系统提示，
// 说明文字只有 bridge 那一个来源。本模块是纯缓存与匹配，不发请求。
import os from "node:os";
import path from "node:path";

export const AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;
/** bridge 那边的一家（不是 dimensio 自己）。 */
export const isBridgeSide = (a: unknown): a is string => typeof a === "string" && a !== "dimensio" && AGENT_RE.test(a);

export interface CollabAgent {
  id: string;
  label: string;
  hint: string;
}
export interface CollabLimits {
  maxLive?: number;
  maxChildren?: number;
  maxStreak?: number;
  maxDepth?: number;
}
export interface CollabSpace {
  path: string;
  askFirst: boolean;
  limits: CollabLimits | null;
  brief: string;
  // 12-09：组员版协作说明（bridge collabBrief 的 member:true）——子会话（被派出来的组员）用它替 brief；老 bridge 不给（= 用 brief）
  memberBrief?: string;
  // 第 5 期：这个空间钉住的共用记忆目录与 bridge 渲染好的记忆规矩（collab-memory.ts 用；老 bridge 不给）。
  // memberRules（12-09）= 组员版规矩（只给指针）；老 bridge 不给
  memory?: { dir: string; rules: string; memberRules?: string };
}
export interface CollabConfig {
  agents: CollabAgent[];
  spaces: CollabSpace[];
  settle: boolean; // bridge 认「只结案」（session-family.ts settleReceipts）；老 bridge 不带 = false
  limits: CollabLimits | null; // 12-13：账号的全局上限（不在协作空间里的会话用；0 = 不限）；老 bridge 不带 = null
  userOnlyCards: boolean; // 设置「敏感操作须本人批准」；老 bridge 不带 = true
  at: number; // 收到的时刻
}

// 范围同 bridge 的 src/collab/spaces.mjs LIMIT_RANGE（越界的项丢掉，按 harness 自己的默认值）；12-13 起 0 = 不限
const LIMIT_RANGE: Record<keyof CollabLimits, [number, number]> = { maxLive: [1, 24], maxChildren: [1, 20], maxStreak: [1, 20], maxDepth: [1, 5] };
/** 配置里的一项上限 → 拿来比较的数：0 = 不限（Infinity）；正整数原样；没给 / 不合格用 fallback。 */
export const capOr = (v: number | undefined | null, fallback: number): number => (v === 0 ? Infinity : Number.isInteger(v) && (v as number) > 0 ? (v as number) : fallback);
export const DEFAULT_MAX_DEPTH = 3;
const FALLBACK_ENUM = ["dimensio", "claude"];

let cfg: CollabConfig | null = null;

function cleanLimits(v: unknown): CollabLimits | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: CollabLimits = {};
  for (const [k, [lo, hi]] of Object.entries(LIMIT_RANGE) as [keyof CollabLimits, [number, number]][]) {
    const n = (v as Record<string, unknown>)[k];
    if (n === 0 || (Number.isInteger(n) && (n as number) >= lo && (n as number) <= hi)) out[k] = n as number;
  }
  return Object.keys(out).length ? out : null;
}

// 共用记忆：dir 要是绝对路径，rules 截 4000 字（组员版 memberRules 截 2000，空的不留）；不合格当没给。
// 纵深校验（bridge 对管理员允许任意本地目录；沙箱要对这个目录放开读写）：盘根、家目录及其上级、空间目录的上级都不认，日志说一句为什么。
// 「是某个会话工作区的上级」要按会话判，在 collab-memory.ts collabMemoryOf 里
const foldP = (p: string): string => {
  const s = path.resolve(p);
  return process.platform === "win32" ? s.toLowerCase() : s;
};
const above = (dir: string, p: string): boolean => {
  // 用 path.relative 判（不手写前缀比较：盘根、大小写、末尾分隔符都容易错；同 sandbox.ts 的 isInside）
  const rel = path.relative(foldP(dir), foldP(p));
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};
export function unsafeMemoryDir(dir: string, spacePath: string): string {
  const abs = path.resolve(dir);
  if (path.parse(abs).root === abs || foldP(path.parse(abs).root) === foldP(abs)) return "它是盘根";
  const home = os.homedir();
  if (home && (foldP(home) === foldP(abs) || above(abs, home))) return "它是家目录或家目录的上级";
  if (spacePath && above(abs, spacePath)) return `它是协作空间 ${spacePath} 的上级目录`;
  return "";
}
// 不认可的记忆目录的日志：同一个目录、同一个原因只打一次（harness 每 5 分钟拉一次配置，不能每次都打）。collab-memory.ts 共用
const warned = new Set<string>();
export function warnOnce(key: string, msg: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  if (warned.size > 200) warned.delete(warned.values().next().value!);
  console.warn(msg);
}
/** 测试用：忘掉打过的日志。 */
export function _resetWarnOnce(): void {
  warned.clear();
}

function cleanMemory(v: unknown, spacePath = ""): { dir: string; rules: string; memberRules?: string } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const m = v as { dir?: unknown; rules?: unknown; memberRules?: unknown };
  if (typeof m.dir !== "string" || !m.dir || !path.isAbsolute(m.dir)) return null;
  const why = unsafeMemoryDir(m.dir, spacePath);
  if (why) {
    warnOnce(`cfg|${path.resolve(m.dir)}|${why}`, `[collab-memory] 不用协作配置里的记忆目录 ${m.dir}：${why}，放开读写会盖住一大片`);
    return null;
  }
  const memberRules = typeof m.memberRules === "string" && m.memberRules.trim() ? m.memberRules.slice(0, 2000) : "";
  return { dir: path.resolve(m.dir), rules: String(m.rules ?? "").slice(0, 4000), ...(memberRules ? { memberRules } : {}) };
}

/** bridge 给的配置（拉回来的或推过来的）→ 规整后存下。形状不对回 false、缓存不动。 */
export function setCollabConfig(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const r = raw as { agents?: unknown; spaces?: unknown; settle?: unknown; limits?: unknown; userOnlyCards?: unknown };
  if (!Array.isArray(r.agents) || !Array.isArray(r.spaces)) return false;
  const agents: CollabAgent[] = [];
  for (const a of r.agents.slice(0, 12)) {
    const x = a as Partial<CollabAgent> | null;
    if (!x || !isBridgeSide(x.id) || agents.some((y) => y.id === x.id)) continue;
    agents.push({ id: x.id, label: String(x.label ?? x.id).slice(0, 40) || x.id, hint: String(x.hint ?? "").slice(0, 200) });
  }
  const spaces: CollabSpace[] = [];
  for (const s of r.spaces.slice(0, 200)) {
    const x = s as Partial<CollabSpace> | null;
    if (!x || typeof x.path !== "string" || !x.path || !path.isAbsolute(x.path)) continue;
    const mem = cleanMemory((x as { memory?: unknown }).memory, x.path);
    const memberBrief = typeof x.memberBrief === "string" && x.memberBrief.trim() ? x.memberBrief.slice(0, 3000) : "";
    spaces.push({ path: x.path, askFirst: x.askFirst === true, limits: cleanLimits(x.limits), brief: String(x.brief ?? "").slice(0, 6000), ...(memberBrief ? { memberBrief } : {}), ...(mem ? { memory: mem } : {}) });
  }
  cfg = { agents, spaces, settle: r.settle === true, limits: cleanLimits(r.limits), userOnlyCards: r.userOnlyCards !== false, at: Date.now() };
  return true;
}

/** 此刻的配置（null = 还没从 bridge 拿到过：独立跑、或 bridge 太旧）。 */
export const collabConfig = (): CollabConfig | null => cfg;

/** 要用户点头的确认卡是不是只能用户本人答（独立跑、bridge 太旧时是）。关着 = 助手也能代答。 */
export const userOnlyCards = (): boolean => cfg?.userOnlyCards !== false;

/** bridge 那边能派活的几家（不含 dimensio）。没配置时 []（调用方自己决定退回什么）。 */
export const bridgeAgents = (): CollabAgent[] => cfg?.agents ?? [];

/** StartSession 的 agent 枚举：配置里的几家；拉不到配置时退回 ['dimensio','claude']（第 3 期之前的样子）。 */
export function agentEnum(): string[] {
  if (!cfg) return [...FALLBACK_ENUM];
  return ["dimensio", ...cfg.agents.map((a) => a.id)];
}

const BUILTIN_LABEL: Record<string, string> = { claude: "Claude", agy: "Antigravity", codex: "Codex", dimensio: "dimensio" };
/** 一家的显示名：配置里的，没有就内置表，再没有就是 id。 */
export function agentLabel(id: string | undefined): string {
  if (!id) return "";
  return cfg?.agents.find((a) => a.id === id)?.label || BUILTIN_LABEL[id] || id;
}

const fold = (p: string): string => {
  let s = path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  if (process.platform === "win32" || /^[a-z]:/i.test(s)) s = s.toLowerCase();
  return s;
};

/**
 * 这个工作区归哪个协作空间：同目录优先，其次在它下面、路径最长的那个；不在任何空间里（或没有配置）回 null。
 * 比 bridge 的 spaceFor 简单：不把 worktree 归到主仓库（harness 不知道 bridge 那边的项目根）。
 */
export function spaceOf(workspace: string | undefined | null): CollabSpace | null {
  if (!cfg || !workspace || !cfg.spaces.length) return null;
  let w: string;
  try { w = fold(workspace); } catch { return null; }
  let best: CollabSpace | null = null;
  let bestLen = -1;
  for (const s of cfg.spaces) {
    let f: string;
    try { f = fold(s.path); } catch { continue; }
    if (w !== f && !w.startsWith(f + "/")) continue;
    const len = w === f ? Number.MAX_SAFE_INTEGER : f.length;
    if (len > bestLen) { best = s; bestLen = len; }
  }
  return best;
}

/** 测试用。 */
export function _resetCollabConfig(): void {
  cfg = null;
}
