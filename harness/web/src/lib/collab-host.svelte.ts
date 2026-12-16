// 分页里的工作组（全 agent 协作第二批）· 宿主端口：嵌在 bridge 里时，bridge 的 components/HarnessPage.svelte 把四个分页
// 共用的组件与数据层里 dimensio 要用的几个函数经 setCollabHost 交进来（同一个文档、同一个运行时、同一个 Svelte，
// 不复制、不经 /api/harness、不另过鉴权）；卸载时交 null。先例：workspace-collab.svelte.ts 的 setWorkspaceHost。
//
// 挂载点（每一处都先看 collabHost.h，没给 = 独立运行，界面照原来的画法、逐字不变）：
//   侧栏      shell/Sidebar.svelte（项目行右侧的 SpaceBadge；交给 FamilyList 的行先按 planPage + arrangeRows 摆块）、
//             shell/FamilyList.svelte（锚点那一行换成 SideGroups；已进块的 bridge 子会话行不再画）
//   对话      feed/SessionCard.svelte（信封 → 往来卡）、feed/Feed.svelte（开成了的 StartSession → 派出卡；
//             成员这一侧，以转来卡开头的一轮在回答之后加「已回报」）
//   输入框    composer/Composer.svelte（底行的 CollabChip 与挂在 .anchor 上的 CollabPop）
//   项目菜单  shell/sidebar/ProjectMenu.svelte（「设为 / 取消 / 加入协作空间」：状态与动作由宿主给，菜单项是 dimensio 自己的 MenuItem）
// 怎么摆、谁在哪个组、这个文件夹是不是协作空间，判断全在宿主的共用层；这里只把 dimensio 自己的会话 id、项目 id 与路径、
// 信封原文交过去。纯逻辑（块与父子缩进怎么并、对话里的派出卡与「已回报」落在哪）在 collab-inpage.ts。
//
// 类型写松（Component<any>、unknown）：不引主前端的类型，harness 的类型检查范围不用动。
import type { Component } from "svelte";
import { app } from "./state.svelte.ts";
import { resolveMode } from "./theme.ts";

/** 宿主交进来的东西（bridge 的 components/HarnessPage.svelte 组装；各项的含义见主前端那边的源码头注）。 */
export interface CollabHost {
  // —— 共用组件（web/src/components/collab/inpage/） ——
  /** 侧栏里一处位置上的工作组块：{ agent, gids, selected, dark, onopen, onmenu } */
  SideGroups: Component<any>;
  /** 文件夹行右侧「和谁共用」与收起时的计数：{ agent, space, counts, dark, expanded?, ontoggle? }（给了 ontoggle 点标志 = 展开 / 收起） */
  SpaceBadge: Component<any>;
  /** 输入框上的协作芯片：{ agent, sessionId, space, open, dark, ontoggle, bind:el } */
  CollabChip: Component<any>;
  /** 芯片点开的那张卡：{ anchor, agent, sessionId, space, dark, onopen, onclose } */
  CollabPop: Component<any>;
  /** 会话行尾「属于别处的工作组」的标记（别的协作空间派到这里来的成员；不是就不产生节点）：{ agent, sessionId, dark, onopen }。可缺（旧宿主） */
  AwayTag?: Component<any>;
  /** 往来卡的宿主包装层（HostRelayCards.svelte）：{ text | item, agent, sessionId, dark, md, onopen, onmenu, rest } */
  RelayCards: Component<any>;
  // —— 数据层（web/src/lib/collab/pages.svelte.js、calls.svelte.js、relayCore.js） ——
  /** 声明「有地方在用页内视图」（usePages）：挂载时调，回注销函数 */
  use(): () => void;
  /** 一个文件夹落在哪个协作空间（不是协作空间、这一家不参与、功能没开回 null）：folder = { id?, path? } */
  spaceOf(agent: string, folder: { id?: string; path?: string }): unknown;
  /** 一页的侧栏怎么摆：folders = 全部文件夹 [{ id?, path?, ids }]，回等长数组 [{ space, anchors, hidden, top }] */
  planPage(agent: string, folders: { id?: string; path?: string; ids: string[] }[]): CollabPlan[];
  /** 照摆法把一个文件夹的会话排成要画的东西（块算一行）：[{ kind: 'group', gid, key, row } | { kind: 'row', key, row }] */
  arrangeRows<T>(plan: CollabPlan | null | undefined, rows: T[], idOf?: (r: T) => string): ArrangedRow<T>[];
  /** 这条会话所在的、成块的工作组（视图里的组对象）；不在回 null */
  groupOf(agent: string, sessionId: string): unknown;
  /**
   * 把这一页手上的会话列表登记给宿主（回注销函数）：bridge 反代给 dimensio 的会话列表在组里的会话上挂了 collab（组号、角色、组摘要），
   * 宿主照它垫底排块——组表没到 / 取失败时协作空间里也是块，不退回成父子会话树。get 要响应式地读。可缺（旧宿主）。
   */
  seedSource?(agent: string, get: () => unknown[], idOf?: (s: any) => string): () => void;
  /** 这条会话在不在某个工作组里（不管块画没画出来）：协作空间里在组里的会话不缩进、不挂 bridge 子会话。可缺（旧宿主）。 */
  inGroup?(agent: string, sessionId: string): boolean;
  /** 一段文字里的信封 → 往来卡的条目：{ items, rest, relayed, ci } */
  relayItems(text: string, opts?: { host?: string; source?: unknown }): { items: RelayItem[]; rest: string; relayed: boolean; ci: boolean };
  /** 派出卡的条目（没有可画的行回 null） */
  outItem(rows: OutRow[]): RelayItem | null;
  /** 以转来卡开头的各轮，哪几轮的结果已经交回去了（与 turns 等长，没交回为 null） */
  reportsForTurns(turns: TurnRef[], calls: unknown[]): (unknown | null)[];
  /** reportsForTurns 的一项 → 「已回报」那一行的条目；null 进 null 出 */
  sentItem(r: unknown): RelayItem | null;
  /**
   * 项目菜单里的协作空间开关（web/src/lib/collab/spaceSwitch.svelte.js）。可缺（旧宿主）——缺了菜单里不出这一项。
   * spaceSwitch：这个文件夹此刻的状态（响应式；这套功能没开、文件夹没有目录回 null）；
   * runSpaceSwitch：点下去（取消之前的确认框由宿主弹），回 { ok, cancelled?, error? }——error 是给用户看的一句话。
   */
  spaceSwitch?(agent: string, folder: { id?: string; path?: string; name?: string }): SpaceSwitch | null;
  runSpaceSwitch?(agent: string, folder: { id?: string; path?: string; name?: string }): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  /**
   * 工作组块里别家（不是 dimensio）的那一行怎么拖（web/src/lib/sessionRef.svelte.js 的 foreignRowDnd，宿主替它定好鼠标 / 手指）：
   * 只当拖源，拖进任何一家的输入栏 = 引用那段对话。target = 块交来的 { agent, sessionId, title }，回值原样交还给块（形状见
   * GroupBlock.svelte 的 dnd 注释）；回 null = 这一行不能拖。可缺（旧宿主）——缺了别家的行不能拖。
   */
  foreignRowDnd?(target: { agent: string; sessionId: string; title?: string }): unknown;
  /** 盯一条会话的调用台账（回注销函数）/ 读它 */
  useCalls(agent: string, sessionId: string): () => void;
  callsOf(agent: string, sessionId: string): unknown[];
}

/** 协作空间开关的状态：off = 还不是协作空间；on = 是、这一家参与；out = 是、但参与名单里没有这一家。own 为假 = 协作空间是它的上级目录。 */
export interface SpaceSwitch {
  state: "off" | "on" | "out";
  path: string;
  name: string;
  folder: string;
  own: boolean;
  busy: boolean;
}

export interface CollabPlan {
  space: unknown;
  anchors: Map<string, string>;
  hidden: Set<string>;
  top: string[];
}
export type ArrangedRow<T> = { kind: "group"; gid: string; key: string; row: T | null } | { kind: "row"; key: string; row: T };
export interface OutRow {
  agent: string;
  sessionId: string;
  title: string;
  hint?: { busy: boolean; pending: boolean };
}
// 往来卡的条目（relayCore.js 的形状；这边只读 k 与转来卡的来源、调用号）
export interface RelayItem {
  k: "out" | "in" | "back" | "sent";
  from?: { agent: string; sessionId: string; title?: string };
  call?: string;
  [key: string]: unknown;
}
export interface TurnRef {
  from: { agent: string; sessionId: string };
  call?: string;
}

let host = $state.raw<CollabHost | null>(null);

/** 宿主端口（响应式）：collabHost.h 为 null = 没有宿主（独立运行），所有接入点照原来的画法。 */
export const collabHost = {
  get h(): CollabHost | null {
    return host;
  },
};

/** 宿主挂载时交进来、卸载时交 null。 */
export function setCollabHost(h: CollabHost | null): void {
  host = h;
}

// 共用组件的深浅跟 dimensio 自己的外观档（跟系统 / 浅 / 深）走：「跟系统」时还要盯系统的切换
const sys = $state({ dark: typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)").matches : false });
if (typeof matchMedia === "function") {
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", (e) => (sys.dark = e.matches));
}
/** 交给共用组件的 dark（响应式）。 */
export function collabDark(): boolean {
  const a = app.appearance;
  return a === "auto" ? sys.dark : resolveMode(a) === "dark";
}
