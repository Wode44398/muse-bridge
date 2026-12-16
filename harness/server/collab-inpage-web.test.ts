// 分页里的工作组（全 agent 协作第二批）· dimensio 这一侧：纯逻辑（web/src/lib/collab-inpage.ts）与接入点的读源码断言。
// 宿主端口在 web/src/lib/collab-host.svelte.ts；共用组件与数据层在 bridge 的 web/src/components/collab/inpage、web/src/lib/collab。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { familyBlockRows, feedEntries, inTurns, startedTarget, stripBootNote, type OutTarget } from "../web/src/lib/collab-inpage.ts";
import { feedUnits } from "../web/src/lib/feed-units.ts";
import { nestSessions, type FamilyState } from "../web/src/lib/session-family.ts";
import type { FeedUnit } from "../web/src/lib/feed-units.ts";
import type { Item, ToolItem } from "../web/src/lib/timeline-types.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => fs.readFileSync(path.join(here, "../web/src", rel), "utf8");

// ── 侧栏：块与父子缩进 ───────────────────────────────────────────────────────────────
const label = (r: ReturnType<typeof familyBlockRows<{ id: string }>>[number]) =>
  "gid" in r ? `[${r.gid}]` : `${"·".repeat(r.depth)}${r.s ? r.s.id : `${r.foreign.agent}:${r.foreign.id}`}`;

test("侧栏：没有块（没有宿主 / 不是协作空间）时与原来的 nestSessions 一行不差", () => {
  const fam: FamilyState = {
    links: { c1: { parent: "p", title: "c1", name: "c1", at: 1 }, cl: { parent: "p", title: "Claude kid", name: "cl", at: 2, agent: "claude" } },
    inbox: {},
    working: [],
  };
  const rows = ["p", "c1", "x"].map((id) => ({ id }));
  assert.deepEqual(familyBlockRows(rows, fam, null), nestSessions(rows, fam));
});

test("侧栏：锚点原位换成块（深度 0）；块里那几条名下不在组里的子会话平铺、不挂在块下面；已进块的 bridge 子会话不补行；top 排最前", () => {
  const fam: FamilyState = {
    links: {
      // 规划者 plan 本身是 boss 开出来的：块不缩进到 boss 下面
      plan: { parent: "boss", title: "plan", name: "plan", at: 1 },
      side: { parent: "plan", title: "side", name: "side", at: 2 }, // plan 名下、不在组里的 dimensio 子会话：顶层、在它自己的位置
      gk: { parent: "side", title: "gk", name: "gk", at: 3 }, // side 自己的子会话：照旧挂在 side 下
      mem: { parent: "plan", title: "mem", name: "mem", at: 4 }, // 组里的 dimensio 成员（收进块，Sidebar 已摘掉）
      cl: { parent: "plan", title: "Claude 组员", name: "cl", at: 5, agent: "claude" }, // 进了块：不补行
      ag: { parent: "plan", title: "Antigravity 旧子会话", name: "ag", at: 6, agent: "agy" }, // 锚点名下、不在组里：平铺在块后面
      cx2: { parent: "mem", title: "Codex 旁支", name: "cx2", at: 7, agent: "codex" }, // 收进块的会话名下、不在组里：同样平铺
      far: { parent: "mem", title: "别处的块", name: "far", at: 8, agent: "claude" }, // 在一个组里、但那个块这一页没画：照样平铺
      kid: { parent: "boss", title: "Claude 的子会话", name: "kid", at: 9, agent: "claude" }, // 跟块无关：照旧缩进挂在 boss 下
    },
    inbox: {},
    working: [],
  };
  const rows = ["boss", "plan", "side", "gk", "solo"].map((id) => ({ id }));
  const blocks = { anchors: new Map([["plan", "grp_00000001"]]), hidden: new Set(["mem"]), top: ["grp_00000002"] };
  // 只认这一页画出来了的块：far 所在的 grp_00000009 不在这一页的摆法里
  const shown = new Set(["grp_00000001", "grp_00000002"]);
  const where: Record<string, string> = { "claude:cl": "grp_00000001", "dimensio:mem": "grp_00000001", "claude:far": "grp_00000009" };
  const gidOf = (agent: string, id: string) => (shown.has(where[`${agent}:${id}`]) ? where[`${agent}:${id}`] : null);
  assert.deepEqual(familyBlockRows(rows, fam, blocks, gidOf).map(label), [
    "[grp_00000002]",
    "boss",
    "·claude:kid",
    "[grp_00000001]",
    "agy:ag",
    "codex:cx2",
    "claude:far",
    "side",
    "·gk",
    "solo",
  ]);
  // 块不在这个项目里（锚点在别的项目）：收进块的会话名下的 bridge 子会话排在项目末尾
  const other = familyBlockRows([{ id: "solo" }], fam, { anchors: new Map(), hidden: new Set(["mem"]), top: [] }, gidOf).map(label);
  assert.deepEqual(other, ["solo", "codex:cx2", "claude:far"]);
});

test("侧栏：协作空间里在组里的会话（grouped，组详情没到、块画不出来时）不缩进；名下与它自己的 bridge 子会话不补叶子行；不在组里的照旧", () => {
  const fam: FamilyState = {
    links: {
      mem: { parent: "plan", title: "mem", name: "mem", at: 1 }, // 组员，块没画出来
      side: { parent: "plan", title: "side", name: "side", at: 2 }, // 规划者名下、不在组里：父会话在组里，也不缩进
      cl: { parent: "plan", title: "Claude 组员", name: "cl", at: 3, agent: "claude" }, // bridge 组员：不补叶子
      kid: { parent: "x", title: "kid", name: "kid", at: 4 }, // 不在组里的一家子：照旧
      ag: { parent: "x", title: "Antigravity 子会话", name: "ag", at: 5, agent: "agy" },
    },
    inbox: {},
    working: [],
  };
  const rows = ["plan", "mem", "side", "x", "kid"].map((id) => ({ id }));
  const grouped = (agent: string, id: string) => (agent === "dimensio" && (id === "plan" || id === "mem")) || (agent === "claude" && id === "cl");
  const blocks = { anchors: new Map<string, string>(), hidden: new Set<string>(), top: [] };
  assert.deepEqual(familyBlockRows(rows, fam, blocks, () => null, grouped).map(label), ["plan", "mem", "side", "x", "·kid", "·agy:ag"]);
});

// ── 对话：派出卡 ─────────────────────────────────────────────────────────────────────
const tool = (id: string, name: string, extra: Partial<ToolItem> = {}): ToolItem =>
  ({ kind: "tool", id, name, args: {}, status: "ok", ...extra }) as ToolItem;

test("派出卡：开成了的 StartSession 才算，目标同工具行原来的会话链接；在跑的（台账 working）给提示", () => {
  const fam: FamilyState = { links: { kid: { parent: "me", title: "Kid", name: "kid" } }, inbox: {}, working: ["cl1"] };
  assert.deepEqual(startedTarget(tool("t1", "StartSession", { family: { child: "kid", title: "Kid" } }), "me", fam), {
    agent: "dimensio",
    sessionId: "kid",
    title: "Kid",
    hint: { busy: false, pending: false },
  });
  assert.deepEqual(startedTarget(tool("t2", "StartSession", { family: { child: "cl1", title: "Review", agent: "claude" } }), "me", fam), {
    agent: "claude",
    sessionId: "cl1",
    title: "Review",
    hint: { busy: true, pending: false },
  });
  assert.equal(startedTarget(tool("t3", "StartSession", { status: "running" }), "me", fam), null, "还没开出来：照旧是工具行");
  assert.equal(startedTarget(tool("t4", "StartSession", { status: "fail", family: { child: "kid" } }), "me", fam), null);
  assert.equal(startedTarget(tool("t5", "SendMessage", { family: { target: "kid" } }), "me", fam), null, "发消息仍是工具行");
  assert.equal(startedTarget({ kind: "notice", text: "x" } as Item, "me", fam), null);
});

// ── 对话：条目 ───────────────────────────────────────────────────────────────────────
const one = (key: string, item: Item): FeedUnit => ({ g: false, key, item });
const user = (k: string, text = "hi"): FeedUnit => one(k, { kind: "user", text });
const sess = (k: string, text: string, turn = true): FeedUnit => one(k, { kind: "session", text, turn });
const say = (k: string): FeedUnit => one(k, { kind: "text", text: "ok" } as Item);
const started = (k: string, child: string): FeedUnit => one(k, tool(k, "StartSession", { family: { child, title: child } }));
const outOf = (it: Item) => startedTarget(it, "me", { links: {}, inbox: {}, working: [] });
const keys = (list: ReturnType<typeof feedEntries>) =>
  list.map((e) => ("u" in e ? e.key : "out" in e ? `${e.key}=${e.out.map((r: OutTarget) => r.sessionId).join("+")}` : `${e.key}#${e.sent.length}`));

test("条目：没有可插的东西时就是显示单元逐个照搬（key 不变）", () => {
  const units = [user("i:0"), say("i:1"), one("i:2", tool("r", "Read"))];
  const list = feedEntries(units, outOf);
  assert.deepEqual(list.map((e) => e.key), ["i:0", "i:1", "i:2"]);
  assert.ok(list.every((e, k) => "u" in e && e.u === units[k]));
});

test("条目：紧挨着的单行派出并成一张卡，key 是第一次调用的 id", () => {
  const units = [user("i:0"), started("t1", "k1"), started("t2", "k2"), say("i:3"), started("t9", "k5")];
  assert.deepEqual(keys(feedEntries(units, outOf)), ["i:0", "out:t1=k1+k2", "i:3", "out:t9=k5"]);
});

test("条目：开成了的派出不进工具组、不收进折叠（keep）——后面的工具陆续到、这一轮收尾，卡的 key 与位置都不变", () => {
  const keep = (it: Item) => Boolean(outOf(it));
  const go = tool("s1", "StartSession", { family: { child: "k1", title: "k1" } });
  const ask = { kind: "user", text: "做吧" } as Item;
  const done = { kind: "text", text: "好了", run: { durationMs: 1, waitedMs: 0 } } as Item;
  const shape = (tl: Item[], running: boolean) =>
    keys(feedEntries(feedUnits(tl, running, {}, true, keep), outOf)).map((k) => k.replace(/^g:.*$/, "组").replace(/^f:.*$/, "折"));
  // 刚开出来：一张卡
  assert.deepEqual(shape([ask, tool("r0", "Read"), go], true), ["i:0", "i:1", "out:s1=k1"]);
  // 后面又来两次工具：它们自己成组，卡不并进组、key 不变
  const more = [ask, tool("r0", "Read"), go, tool("r1", "Read"), tool("r2", "Grep")];
  assert.deepEqual(shape(more, true), ["i:0", "i:1", "out:s1=k1", "组"]);
  const grouped = feedUnits(more, true, {}, true, keep).filter((u) => u.g);
  assert.ok(grouped.every((u) => u.g && !u.items.includes(go)), "并进卡的那条不在工具组里");
  // 这一轮做完、下一轮开始：过程收进折叠，卡仍在原位、key 不变
  assert.deepEqual(shape([...more, done, ask, { kind: "text", text: "嗯" } as Item], false), ["i:0", "折", "out:s1=k1", "i:5", "i:6", "i:7"]);
  // 不传 keep（独立运行）：与原来一样，StartSession 照旧进组
  assert.ok(feedUnits(more, true, {}, true).some((u) => u.g && u.items.includes(go)));
});

test("轮：以转来卡开头的轮（第一条、会话间唤醒开的）才列；「已回报」接在这一轮最后一个单元之后", () => {
  const units = [
    sess("i:0", "IN:claude:p1", false), // 整段的第一条（派来的任务）
    say("i:1"),
    user("i:2"), // 用户自己开的一轮：不列
    say("i:3"),
    sess("i:4", "IN:claude:p1"), // 会话间唤醒的一轮
    sess("i:5", "IN:agy:a1", false), // 跑着时插进来的：不是轮的开头
    say("i:6"),
    sess("i:7", "BACK"), // 回报唤醒的一轮：没有转来卡，不列
    say("i:8"),
  ];
  const insOf = (text: string) => {
    const m = /^IN:(\w+):(\w+)$/.exec(text);
    return m ? [{ from: { agent: m[1], sessionId: m[2] } }] : [];
  };
  const turns = inTurns(units, insOf);
  assert.deepEqual(
    turns.map((x) => [x.start, x.end, x.refs.map((r) => r.from.sessionId).join()]),
    [
      [0, 1, "p1"],
      [4, 6, "p1"],
    ],
  );
  // 轮中途先来一行提示、再插进来一条消息（turn: false）：仍在这一轮里，「已回报」不插到轮中间
  const mid = [sess("i:0", "IN:claude:p1"), one("i:1", { kind: "notice", text: "提示" }), sess("i:2", "IN:agy:a1", false), say("i:3")];
  assert.deepEqual(inTurns(mid, insOf).map((x) => [x.start, x.end]), [[0, 3]]);
  const sent = new Map(turns.map((x) => [x.end, ["已回报"]]));
  assert.deepEqual(keys(feedEntries(units, outOf, sent)), ["i:0", "i:1", "sent:i:1#1", "i:2", "i:3", "i:4", "i:5", "i:6", "sent:i:6#1", "i:7", "i:8"]);
  // 这一轮最后是一张单行派出卡：卡先落定，「已回报」在它后面
  const tail = [sess("i:0", "IN:claude:p1"), started("i:1", "k1")];
  assert.deepEqual(keys(feedEntries(tail, outOf, new Map([[1, ["x"]]]))), ["i:0", "out:i:1=k1", "sent:i:1#1"]);
});

test("用户气泡：摘掉主页「＋新目标」补给模型的那一句（同主前端 envelope.js 的 stripBootNote）；别的括号不动", () => {
  const goal = "给主页加协作通览";
  const note = "\n\n（bridge：上面是用户在主页开的一个工作目标，工作组 grp_0123abcd。你是这个组的规划者：先拆成几项，再派给合适的会话。）";
  assert.equal(stripBootNote(goal + note), goal);
  assert.equal(stripBootNote(goal + note + "\n"), goal);
  assert.equal(stripBootNote(goal), goal);
  // 不在末尾、组号不对、不是空一行起头的：都是用户自己写的，不动
  assert.equal(stripBootNote(goal + note + "\n\n后面还有话"), goal + note + "\n\n后面还有话");
  assert.equal(stripBootNote(goal + note.replace("grp_0123abcd", "grp_xyz")), goal + note.replace("grp_0123abcd", "grp_xyz"));
  assert.equal(stripBootNote(goal + note.slice(2)), goal + note.slice(2));
  // 用户气泡的显示与复制都过它
  const um = src("components/feed/UserMessage.svelte");
  assert.match(um, /const shownText = \$derived\(stripBootNote\(item\.text\)\);/);
  assert.match(um, /writeText\(shownText\)/);
  assert.doesNotMatch(um, /writeText\(item\.text\)/);
});

// ── 接入点：都在 collabHost.h 的判断之后（独立运行时界面与现在逐字相同） ────────────────────────
// 每个用到宿主组件的地方都是 {#if collabHost.h …}{@const H = collabHost.h}<H.X …/>：{@const} 必须是块的第一个孩子，
// 所以它前面最近的那个块标签就是它的块——要求那个块的条件以 collabHost.h 开头。
const MOUNTS: Record<string, string[]> = {
  "components/shell/Sidebar.svelte": ["SideGroups", "SpaceBadge"],
  "components/feed/SessionCard.svelte": ["RelayCards"],
  "components/feed/Feed.svelte": ["RelayCards"],
  "components/composer/Composer.svelte": ["CollabChip", "CollabPop"],
};
test("接入点：宿主的每个组件都挂在 collabHost.h 有值的分支里", () => {
  for (const [file, want] of Object.entries(MOUNTS)) {
    const s = src(file);
    const tpl = s.slice(s.lastIndexOf("</script>"));
    const uses = [...tpl.matchAll(/<H\.(\w+)/g)];
    assert.deepEqual([...new Set(uses.map((m) => m[1]))].sort(), [...want].sort(), `${file}：用到的宿主组件`);
    for (const m of uses) {
      const at = m.index ?? 0;
      const c = tpl.lastIndexOf("{@const H = collabHost.h}", at);
      assert.ok(c >= 0, `${file}：<H.${m[1]}> 前面没有 {@const H = collabHost.h}`);
      const before = tpl.slice(0, c);
      const block = [...before.matchAll(/\{(#if|:else if|:else|#each|#snippet|#key|#await)\b([^}]*)\}/g)].pop();
      assert.ok(block && /^(#if|:else if)$/.test(block[1]) && /^\s*collabHost\.h\b/.test(block[2]), `${file}：<H.${m[1]}> 所在的块不是 collabHost.h 的判断`);
    }
  }
  // FamilyList 不直接画宿主的组件：块经 Sidebar 给的片段画，只在 Sidebar 给了 blocks 与 group、宿主也在时才换算
  const fl = src("components/shell/FamilyList.svelte");
  assert.match(fl, /blocks && group && collabHost\.h\s*\?\s*familyBlockRows\(/);
  assert.doesNotMatch(fl, /<H\./);
  // Sidebar：没有宿主、不是协作空间的项目，交给 FamilyList 的就是原来的 sessionsFor(project)、blocks 为 null
  const sb = src("components/shell/Sidebar.svelte");
  // 搜索时不套摆法（结果照原来一条条列）；平时的摆法拿这个项目的全部会话算（不带搜索过滤）
  assert.match(sb, /if \(!h \|\| !plan \|\| !plan\.space \|\| q\) return \{ rows: sessionsFor\(project\), blocks: null \};/);
  assert.match(sb, /ids: sessionsFor\(p, false\)\.map\(\(s\) => s\.id\)/);
  assert.match(sb, /h\.arrangeRows\(plan, sessionsFor\(project, false\)\)/);
  // 不是协作空间的项目行不多出节点：标识外层的条件就判了空间
  assert.match(sb, /\{#if collabHost\.h && collabPlans\?\.\[i\]\?\.space && renaming !== pathKey\(project\.path\)\}\s*(<!--[\s\S]*?-->\s*)?\{@const H = collabHost\.h\}\s*<span class="pbadge">/);
  // Feed：没有宿主时条目就是 units 逐个照搬
  assert.match(src("components/feed/Feed.svelte"), /collabHost\.h \? feedEntries\(units, outOf, sentAfter\) : units\.map\(\(u\) => \(\{ key: u\.key, u \}\)\)/);
  // 宿主交进来的订阅函数（use = usePages、useCalls）只在 untrack / onMount 里调：它们调用时会读写宿主的状态，
  // 被 effect 追踪上就会自己把自己标脏、反复重跑（effect_update_depth_exceeded），或台账一变就注销再重订
  let subs = 0;
  for (const file of [...Object.keys(MOUNTS), "components/shell/FamilyList.svelte"]) {
    const s = src(file);
    for (const m of s.matchAll(/\b(\w+)\??\.(use|useCalls)\(/g)) {
      subs++;
      const head = s.slice(Math.max(0, m.index - 20), m.index);
      assert.match(head, /(untrack|onMount)\(\(\) => $/, `${file}：${m[1]}.${m[2]}(…) 没包在 untrack / onMount 里`);
    }
  }
  assert.equal(subs, 3, "Sidebar 与 Composer 各一处 use、Feed 一处 useCalls");
  // 脚本里碰宿主的地方都先判空
  for (const file of [...Object.keys(MOUNTS), "components/shell/FamilyList.svelte"]) {
    const s = src(file);
    const script = s.slice(0, s.indexOf("</script>"));
    for (const m of script.matchAll(/collabHost\.h(\??)\.(\w+)/g)) assert.equal(m[1], "?", `${file}：脚本里 collabHost.h.${m[2]} 没有判空`);
  }
});

test("宿主端口：harness 不直接引主前端的协作源码；侧栏「谁开的」不经宿主（独立运行时也有）", () => {
  const files = [
    "lib/collab-host.svelte.ts",
    "lib/collab-inpage.ts",
    ...Object.keys(MOUNTS),
    "components/shell/FamilyList.svelte",
    "components/shell/sidebar/SessionRow.svelte",
  ];
  for (const f of files) assert.doesNotMatch(src(f), /from ["'][^"']*web\/src\/(lib|components)\/collab/, `${f} 直接引了主前端的协作源码`);
  const row = src("components/shell/sidebar/SessionRow.svelte");
  assert.doesNotMatch(row, /collabHost/);
  assert.match(row, /isBridgeAgent\(l\.parentAgent\)/);
  assert.match(row, /t\("来自 \{agent\} ·「\{title\}」"/);
  // 端口的形状与宿主交进来的一一对上（宿主在 bridge 的 web/src/components/HarnessPage.svelte）
  const port = src("lib/collab-host.svelte.ts");
  const host = fs.readFileSync(path.join(here, "../../web/src/components/HarnessPage.svelte"), "utf8");
  const keysOf = /export interface CollabHost \{([\s\S]*?)\n\}/.exec(port)?.[1] ?? "";
  const names = [...keysOf.matchAll(/^\s{2}(\w+)(?:<\w+>)?[(:]/gm)].map((m) => m[1]).sort();
  assert.deepEqual(names, ["CollabChip", "CollabPop", "RelayCards", "SideGroups", "SpaceBadge", "arrangeRows", "callsOf", "groupOf", "outItem", "planPage", "relayItems", "reportsForTurns", "sentItem", "spaceOf", "use", "useCalls"]);
  const call = /setCollabHost\(\{([\s\S]*?)\}\);/.exec(host)?.[1] ?? "";
  for (const n of names) assert.match(call, new RegExp(`\\b${n}\\b`), `宿主没交 ${n}`);
  assert.match(host, /\$effect\(\(\) => \(\) => setCollabHost\(null\)\);/, "卸载时要撤掉");
});
