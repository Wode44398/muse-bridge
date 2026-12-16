// 分页里的工作组（全 agent 协作第二批）· dimensio 这一侧的纯逻辑（不碰 DOM / Svelte，服务端测试 server/collab-inpage-web.test.ts 直接测）。
// 宿主端口与它交进来的东西见 collab-host.svelte.ts；怎么摆块、谁在哪个组的判断都在宿主的共用层，这里只做 dimensio 自己的那一半：
//   · familyBlockRows：侧栏一个项目里，宿主摆好的块（锚点、排在最前的组）与 dimensio 自己的父子缩进怎么并
//   · startedTarget：对话里一条开成了的 StartSession 工具 → 派出卡的一行（目标就是工具行上原来那条可点的会话链接）
//   · inTurns：以转来卡开头的各轮（成员这一侧，回答之后的「已回报」要它）
//   · feedEntries：对话的显示单元里插进派出卡与「已回报」
//   · stripBootNote：用户气泡里摘掉主页「＋新目标」补给模型的那一句
import { isBridgeAgent, nestSessions, toolSessionTarget, type FamilyState, type NestedRow } from "./session-family.ts";
import type { FeedUnit } from "./feed-units.ts";
import type { Item } from "./timeline-types.ts";

// ── 侧栏 ───────────────────────────────────────────────────────────────────────────
/**
 * 宿主给这个项目摆的块（planPage 的那一项）：anchors = 会话 id → 组 id（那一行原位换成块），hidden = 收进块的其余会话
 *（调用方已经从 rows 里摘掉），top = 排在项目最前的组。
 */
export interface RowBlocks {
  anchors: Map<string, string>;
  hidden: Set<string>;
  top: string[];
}
type ForeignRow = Extract<NestedRow<never>, { foreign: object }>;
export type BlockRow<T> = NestedRow<T> | { key: string; depth: 0; gid: string; s?: undefined; foreign?: undefined };

/**
 * 一个项目里的会话行（已摘掉进了块的那几条，照侧栏顺序）→ 要画的行：块 + dimensio 自己的父子缩进。
 * blocks 为 null（没有宿主、不是协作空间、正在搜索）时就是原来的 nestSessions，一行不差。
 * gidOf(agent, 会话 id) = 这条会话所在的、【这一页画出来了的】块（这一页摆法的 anchors / top 里的组）；不在回 null。
 *   · 块落在锚点那条会话的位置，深度恒为 0（头行的标志对着项目图标那一列，不缩进到别的会话下面）；
 *   · 块是一棵调用树：挂在它下面的东西看起来就是组员。所以锚点、收进块的会话名下不在组里的子会话——dimensio 自己的、
 *     bridge 那三家的（.foreign）一样——都不缩进挂在块下面，照顶层行：dimensio 的落在列表里它自己的位置，
 *     bridge 的（不在 dimensio 的会话列表里）紧跟在那个块后面（块不在这个项目里的，排在项目末尾）；
 *   · bridge 那三家的子会话已经画进这一页的块里的，不再补那一行；
 *   · top 里的组排在最前。
 * grouped(agent, 会话 id) = 这条会话在不在某个工作组里（不管块画没画出来，宿主的 inGroup：以会话列表自带的组信息为准）。
 * 协作空间里不出现父子会话树（维护者 12-15）：在组里的会话、父会话在组里的会话都不缩进；在组里的会话名下、父会话在组里的
 * bridge 子会话都不补叶子行——组里的父子关系由块来画，块画不出来时（组详情暂缺、规划者空缺）宁可平铺也不退回成树。
 */
export function familyBlockRows<T extends { id: string }>(
  rows: T[],
  fam: FamilyState,
  blocks: RowBlocks | null,
  gidOf: (agent: string, id: string) => string | null = () => null,
  grouped: (agent: string, id: string) => boolean = () => false,
): BlockRow<T>[] {
  if (!blocks) return nestSessions(rows, fam);
  const links: FamilyState["links"] = {};
  const working = new Set(fam.working);
  const flat = new Map<string, { at: number; row: ForeignRow }[]>(); // 组 id（'' = 认不出块在哪）→ 平铺的 bridge 子会话
  for (const [id, l] of Object.entries(fam.links)) {
    if (blocks.anchors.has(id)) continue;
    if (isBridgeAgent(l.agent)) {
      if (gidOf(l.agent, id)) continue;
      if (grouped(l.agent, id) || grouped("dimensio", l.parent)) continue;
      const under = blocks.anchors.get(l.parent) ?? (blocks.hidden.has(l.parent) ? (gidOf("dimensio", l.parent) ?? "") : null);
      if (under !== null) {
        const row: ForeignRow = { key: `${l.agent}:${id}`, depth: 0, foreign: { id, agent: l.agent, title: l.title, working: working.has(id) } };
        (flat.get(under) ?? flat.set(under, []).get(under)!).push({ at: l.at ?? 0, row });
        continue;
      }
    } else if (blocks.anchors.has(l.parent) || grouped("dimensio", id) || grouped("dimensio", l.parent)) continue;
    links[id] = l;
  }
  const after = (gid: string) => (flat.get(gid) ?? []).sort((a, b) => a.at - b.at).map((x) => x.row);
  const out: BlockRow<T>[] = [];
  const done = new Set<string>();
  const block = (key: string, gid: string) => {
    out.push({ key, depth: 0, gid });
    out.push(...after(gid));
    done.add(gid);
  };
  for (const gid of blocks.top) block(`top:${gid}`, gid);
  for (const n of nestSessions(rows, { ...fam, links })) {
    const gid = n.s ? blocks.anchors.get(n.s.id) : undefined;
    if (gid) block(n.key, gid);
    else out.push(n);
  }
  for (const gid of flat.keys()) if (!done.has(gid)) out.push(...after(gid));
  return out;
}

// ── 对话：派出卡 ─────────────────────────────────────────────────────────────────────
export interface OutTarget {
  agent: string;
  sessionId: string;
  title: string;
  hint: { busy: boolean; pending: boolean };
}
/**
 * 开成了的 StartSession → 派出卡的一行；别的工具、还没开出来（没有子会话）、失败 / 被拒的回 null（照旧是工具行）。
 * 目标与工具行上原来那条可点的会话链接是同一个（toolSessionTarget）。hint = 页面自己知道的「在跑」（台账的 working），
 * 宿主那边视图与调用台账都对不上这条会话时才用它。
 */
export function startedTarget(item: Item, chatId: string | null, fam: FamilyState): OutTarget | null {
  if (item.kind !== "tool" || item.name !== "StartSession" || item.status === "fail" || item.status === "denied") return null;
  const ref = toolSessionTarget(item, chatId, fam);
  if (!ref) return null;
  return { agent: ref.agent, sessionId: ref.id, title: ref.title, hint: { busy: fam.working.includes(ref.id), pending: false } };
}

// ── 对话：轮 ─────────────────────────────────────────────────────────────────────────
export interface InRef {
  from: { agent: string; sessionId: string };
  call?: string;
}
type Single = Extract<FeedUnit, { g: false; f?: false; a?: false }>;
const single = (u: FeedUnit): u is Single => !u.g && !u.f && !u.a;
// 轮的开头：用户自己发的（插话不算）、会话间唤醒开的那一轮（同 feed-units 的分界：会话信封带 turn），以及整段的第一条
const turnStart = (u: FeedUnit, k: number) =>
  k === 0 || (single(u) && ((u.item.kind === "user" && !u.item.steer) || (u.item.kind === "session" && u.item.turn)));

/**
 * 以转来卡开头的各轮：[{ start, end, refs }]（start / end = 这一轮第一个、最后一个显示单元的位置；refs = 开头那条里每张转来卡的来源与调用号）。
 * insOf(信封原文) → 那段文字里的转来卡（宿主的 relayItems 换算）；没有转来卡的轮（用户开的、回报唤醒的）不列。
 */
export function inTurns(units: FeedUnit[], insOf: (text: string) => InRef[]): { start: number; end: number; refs: InRef[] }[] {
  const starts: number[] = [];
  units.forEach((u, k) => {
    if (turnStart(u, k)) starts.push(k);
  });
  const out: { start: number; end: number; refs: InRef[] }[] = [];
  starts.forEach((s, i) => {
    const u = units[s];
    if (!single(u) || u.item.kind !== "session") return;
    const refs = insOf(u.item.text);
    if (!refs.length) return;
    out.push({ start: s, end: (i + 1 < starts.length ? starts[i + 1] : units.length) - 1, refs });
  });
  return out;
}

// ── 对话：显示单元里插进派出卡与「已回报」 ────────────────────────────────────────────
export type FeedEntry<S = unknown> = { key: string; u: FeedUnit } | { key: string; out: OutTarget[] } | { key: string; sent: S[] };

/**
 * 显示单元 → 要画的条目（照原来的先后）：
 *   · 开成了的 StartSession 换成派出卡；紧挨着的几条并成一张（卡里每一行一个会话）。它们不会在工具组、轮次折叠里——
 *     feedUnits 的 keep 把它们留成单独的一条（见 Feed.svelte），所以卡就落在那次工具调用原来的位置；
 *     卡的 key 是这张卡第一次工具调用的 id：后面的工具陆续到、这一轮做完收进折叠，卡都不重挂、不跳；
 *   · sentAfter：第几个单元之后接一行「已回报」（inTurns 的 end → 条目）。
 * 没有可插的东西时，结果就是 units 逐个照搬（key 不变）。
 */
export function feedEntries<S>(units: FeedUnit[], outOf: (item: Item) => OutTarget | null, sentAfter: Map<number, S[]> = new Map()): FeedEntry<S>[] {
  const out: FeedEntry<S>[] = [];
  let run: { key: string; rows: OutTarget[] } | null = null;
  const flush = () => {
    if (run) out.push({ key: run.key, out: run.rows });
    run = null;
  };
  units.forEach((u, k) => {
    const solo = single(u) ? outOf(u.item) : null;
    if (solo && single(u) && u.item.kind === "tool") {
      run ??= { key: `out:${u.item.id}`, rows: [] };
      run.rows.push(solo);
    } else {
      flush();
      out.push({ key: u.key, u });
    }
    const sent = sentAfter.get(k);
    if (sent && sent.length) {
      flush();
      out.push({ key: `sent:${u.key}`, sent });
    }
  });
  flush();
  return out;
}

// ── 用户气泡：主页「＋新目标」补给模型的那一句 ───────────────────────────────────────────
// 主页「＋新目标」开规划者会话时，服务端在用户写的目标后面另起一段补一句给模型的话（src/collab/groups/lifecycle.mjs 的 bootText）：
//   「（bridge：上面是用户在主页开的一个工作目标，工作组 grp_xxxxxxxx。你是这个组的规划者：……）」
// 那不是用户写的，用户气泡（显示与复制）里不照登，只留目标；发给服务端的原文不动。原文与正则同 bridge 的
// web/src/lib/collab/envelope.js 的 stripBootNote（改那边要同步这里）：认这一句的开头与它在末尾的位置，不在末尾的、用户自己写的括号都不动。
const BOOT_NOTE_HEAD = "（bridge：上面是用户在主页开的一个工作目标"; // i18n-ignore：协议里的原文
const BOOT_NOTE_RE = /\n\n（bridge：上面是用户在主页开的一个工作目标，工作组 grp_[0-9a-f]{8}。[^（）]*）\s*$/; // i18n-ignore
export function stripBootNote(text: string): string {
  const s = String(text ?? "");
  return s.includes(BOOT_NOTE_HEAD) ? s.replace(BOOT_NOTE_RE, "") : s;
}
