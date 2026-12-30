// 给 bridge 的跨 agent 协作在跑表回报（bridge-collab.ts）：开工立即报、等人变了报、最近一步每会话每秒最多一次、收工报 running:false。
// 发送函数换成假的，不连 bridge。
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { _resetCollab, _setCollabSender, collabPayload, collabStatus, collabStep, collabTurnEnd, collabTurnStart, collabWaiting, nextCollabSeq, toolStepMeta, toolStepText } from "./bridge-collab.ts";
import type { Session } from "./session/types.ts";

const sent: Record<string, unknown>[] = [];
_setCollabSender((event, payload) => {
  assert.equal(event, "session.state");
  sent.push(payload);
  return true;
});
afterEach(() => {
  _resetCollab();
  sent.length = 0;
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeSession(id: string): Session {
  return {
    id,
    title: "查一下数据",
    running: true,
    cfg: { provider: "openai", model: "fake-model", thinking: "off", permissionMode: "auto", workspace: "E:/w/data", access: "workspace" },
    runClock: { startedAt: 1234, pausedMs: 0, pausedSince: null },
    pendingAsks: new Map(),
    pendingPermissions: new Map(),
    pendingPlans: new Map(),
  } as unknown as Session;
}

test("开工立即报（带开头那句、目录、型号、来源）；没开工的会话 status 不报", () => {
  const s = fakeSession("s1");
  collabStatus(s);
  assert.equal(sent.length, 0, "开跑那一下由 turnStart 报");
  const t0 = Date.now();
  collabTurnStart(s, "帮我  查一下\n数据", "routine");
  assert.equal(sent.length, 1);
  const p = sent[0];
  assert.equal(p.sessionId, "s1");
  assert.equal(p.running, true);
  assert.equal(p.phase, "start");
  assert.equal(p.userText, "帮我 查一下 数据");
  assert.equal(p.cwd, "E:/w/data");
  assert.equal(p.model, "fake-model");
  assert.ok((p.startedAt as number) >= t0, "开跑时刻是这一轮的，不是 runClock 里上一轮的 1234");
  assert.equal(p.source, "routine");
  assert.equal(p.waiting, null);
});

test("等人：权限卡优先，其次提问、计划；收工报 running:false 并删掉追踪", () => {
  const s = fakeSession("s2");
  collabTurnStart(s, "x", "chat");
  // 只有计划：措辞中性（主页通览「待批准」后面那一句）
  s.pendingPlans.set("pl1", {} as never);
  assert.deepEqual(collabWaiting(s), { kind: "plan", text: "计划待批准", id: "pl1" });
  s.pendingPlans.clear();
  s.pendingAsks.set("a1", { resolve: () => {}, questions: [{ header: "选", question: "用哪个方案？", multiSelect: false, options: [] }] });
  assert.deepEqual(collabWaiting(s), { kind: "question", text: "用哪个方案？", id: "a1" });
  s.pendingPermissions.set("p1", { resolve: () => {}, tool: "Bash", subject: "rm  -rf x", since: 1, sessionRules: [], why: "删除文件" });
  // S3：权限卡另带要批的对象（权限闸的 subject，空白压成一个空格）与工具名
  assert.deepEqual(collabWaiting(s), { kind: "permission", text: "Bash：删除文件", obj: "rm -rf x", tool: "Bash", id: "p1" });
  collabStatus(s);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].waiting, { kind: "permission", text: "Bash：删除文件", obj: "rm -rf x", tool: "Bash", id: "p1" });
  s.running = false;
  collabStatus(s);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].running, false);
  assert.equal(sent[2].phase, "end");
  assert.ok(!("outcome" in sent[2]), "没经 collabTurnEnd 记过结局：收工那条不带 outcome / result");
  collabStatus(s);
  assert.equal(sent.length, 3, "收过工的不再报");
});

test("S5 结局：collabTurnEnd 记下的结局随收工那条一起报（done 带回答开头、error 带报错、被停不带正文）", () => {
  const s = fakeSession("s7");
  collabTurnStart(s, "x", "chat");
  collabTurnEnd(s, { kind: "done", aborted: false, answer: `结论：${"好".repeat(700)}` });
  s.running = false;
  collabStatus(s);
  const end = sent.at(-1)!;
  assert.equal(end.phase, "end");
  assert.equal(end.outcome, "done");
  assert.equal((end.result as string).length, 600, "回答开头截到 600 字");
  assert.ok((end.result as string).startsWith("结论："));
  s.running = true;
  collabTurnStart(s, "y", "chat");
  collabTurnEnd(s, { kind: "error", aborted: false, summary: "上游 429" });
  s.running = false;
  collabStatus(s);
  assert.deepEqual([sent.at(-1)!.outcome, sent.at(-1)!.result], ["error", "上游 429"]);
  s.running = true;
  collabTurnStart(s, "z", "chat");
  collabTurnEnd(s, { kind: "done", aborted: true, answer: "半截" });
  s.running = false;
  collabStatus(s);
  assert.deepEqual([sent.at(-1)!.outcome, sent.at(-1)!.result], ["stopped", ""], "被停下的（用户停 / 服务重启）");
  s.running = true;
  collabTurnStart(s, "w", "chat");
  collabTurnEnd(s, { kind: "aborted", aborted: false });
  s.running = false;
  collabStatus(s);
  assert.equal(sent.at(-1)!.outcome, "stopped");
  const n = sent.length;
  collabTurnEnd(fakeSession("never-started"), { kind: "done", aborted: false, answer: "x" });
  assert.equal(sent.length, n, "没追踪的会话不记也不报");
});

test("S2 结构化活动：toolStepMeta 映射表", () => {
  const m = toolStepMeta;
  assert.deepEqual(m("Bash", { command: "npm   test" }), { act: "shell", obj: "npm test" });
  assert.deepEqual(m("DeviceShell", { command: "dir" }), { act: "shell", obj: "dir" });
  assert.deepEqual(m("Terminal", { action: "run", command: "npm run dev" }), { act: "shell", obj: "npm run dev" });
  assert.deepEqual(m("Terminal", { action: "read" }), { act: "other", obj: "Terminal" });
  assert.deepEqual(m("Edit", { path: "src/a.ts", old_string: "a", new_string: "b" }), { act: "edit", obj: "a.ts" });
  assert.deepEqual(m("Write", { path: "E:\\w\\b.md", content: "x" }), { act: "edit", obj: "b.md" });
  assert.deepEqual(m("ProjectMemoryWrite", { name: "decisions.md", content: "x" }), { act: "edit", obj: "decisions.md" });
  assert.deepEqual(m("Read", { path: "docs/README.md" }), { act: "read", obj: "README.md" });
  assert.deepEqual(m("Read", { path: "shots/a.PNG" }), { act: "view", obj: "a.PNG" });
  assert.deepEqual(m("Read", { path: "clip.mp4" }), { act: "view", obj: "clip.mp4" });
  assert.deepEqual(m("WebFetch", { url: "https://x.dev/a" }), { act: "read", obj: "https://x.dev/a" });
  assert.deepEqual(m("ReadPage", { url: "https://y.dev" }), { act: "read", obj: "https://y.dev" });
  assert.deepEqual(m("Grep", { pattern: "TODO", path: "src" }), { act: "search", obj: "TODO" });
  assert.deepEqual(m("Glob", { pattern: "**/*.ts" }), { act: "search", obj: "**/*.ts" });
  assert.deepEqual(m("WebSearch", { query: "acp spec" }), { act: "search", obj: "acp spec" });
  assert.deepEqual(m("Recall", { query: "部署" }), { act: "search", obj: "部署" });
  assert.deepEqual(m("ProjectKnowledge", { action: "search", query: "路由" }), { act: "search", obj: "路由" });
  assert.deepEqual(m("ProjectKnowledge", { action: "summary" }), { act: "other", obj: "ProjectKnowledge" });
  for (const n of ["TodoWrite", "ExitPlanMode", "UpdateGoal", "SubmitResult"]) assert.deepEqual(m(n, {}), { act: "plan", obj: "" }, n);
  for (const n of ["Agent", "Workflow", "Browser", "McpCall", "mcp__x__y"]) assert.deepEqual(m(n, {}), { act: "other", obj: n }, n);
  assert.equal(m("Bash", { command: "y".repeat(300) })!.obj.length, 120);
  assert.deepEqual(m("Bash", undefined), { act: "shell", obj: "" });
});

test("S2 会话协作类：开会话 / 发消息 / 改看板 → plan，读 / 列会话 → read；ToolSearch 不记", async () => {
  const m = toolStepMeta;
  assert.deepEqual(m("StartSession", { initiation: "user_asked", title: "跑一遍测试", prompt: "…" }), { act: "plan", obj: "跑一遍测试" });
  assert.deepEqual(m("SendMessage", { to: "api-tests", message: "再看一下" }), { act: "plan", obj: "api-tests" });
  assert.deepEqual(m("SendMessage", { to: "agy:7f3c-1", message: "x" }), { act: "plan", obj: "" }, "<agent>:<id> 是内部写法，不当对象显示");
  assert.deepEqual(m("SendMessage", { to: "parent", message: "x" }), { act: "plan", obj: "" }, "parent 不显示");
  assert.deepEqual(m("ReadSession", { to: "parent" }), { act: "read", obj: "" });
  assert.deepEqual(m("ReadSession", { to: "call_0a1b2c3d" }), { act: "read", obj: "" }, "调用号不显示");
  assert.deepEqual(m("ReadSession", { to: "api-tests" }), { act: "read", obj: "api-tests" });
  assert.deepEqual(m("SendMessage", { to: 42 }), { act: "plan", obj: "" }, "不是字符串当没给");
  for (const to of ["1b55ec92", "1b55ec92-83b0", "s-1b55ec", "s-1b55ec-2"]) assert.deepEqual(m("SendMessage", { to }), { act: "plan", obj: "" }, `${to}：看着是 id，不显示`);
  for (const to of ["accept-codex", "s-review", "db"]) assert.deepEqual(m("SendMessage", { to }), { act: "plan", obj: to }, `${to}：真名字照常显示`);
  assert.deepEqual(m("ListSessions", {}), { act: "read", obj: "" });
  assert.deepEqual(m("BridgeCall", { op: "collab.board_set", args: { plan: "…" } }), { act: "plan", obj: "" });
  assert.deepEqual(m("BridgeCall", { op: "routines.list" }), { act: "other", obj: "BridgeCall" }, "别的 bridge 操作照旧");
  assert.deepEqual(m("StopSession", { to: "x" }), { act: "other", obj: "StopSession" }, "拿不准的不动");
  assert.equal(m("ToolSearch", { query: "select:Foo" }), null);
  // 走 collabStep：ToolSearch 不改最近一步
  const s = fakeSession("s9");
  collabTurnStart(s, "x", "chat");
  collabStep(s, { e: "tool_start", id: "t1", name: "StartSession", args: { title: "查数据" } });
  collabStep(s, { e: "tool_start", id: "t2", name: "ToolSearch", args: { query: "select:X" } });
  await sleep(1100);
  const st = sent.at(-1)!.step as { text: string; act: string; obj: string };
  assert.deepEqual([st.text, st.act, st.obj], ["StartSession", "plan", "查数据"]);
});

test("最近一步：思考中 / 生成回复只在换类时记；工具带参数提示与结构化活动；每会话每秒最多报一次；子 agent 数", async () => {
  const s = fakeSession("s3");
  collabTurnStart(s, "x", "chat");
  collabStep(s, { e: "thinking_delta", text: "a" });
  collabStep(s, { e: "thinking_delta", text: "b" });
  collabStep(s, { e: "tool_start", id: "t1", name: "Read", args: { path: "a.md" } });
  collabStep(s, { e: "subagent_start", id: "g1" });
  collabStep(s, { e: "usage" });
  await sleep(300);
  assert.equal(sent.length, 1, "一秒内（开工刚报过）不报");
  await sleep(900);
  assert.equal(sent.length, 2);
  assert.deepEqual([(sent[1].step as { kind: string }).kind, (sent[1].step as { text: string }).text], ["tool", "Read：a.md"]);
  assert.deepEqual([(sent[1].step as { act: string }).act, (sent[1].step as { obj: string }).obj], ["read", "a.md"]);
  assert.equal(sent[1].subagents, 1);
  assert.equal(sent[1].phase, "step");
  collabStep(s, { e: "text_delta", text: "x" });
  await sleep(1100);
  assert.deepEqual(sent.at(-1)!.step && { ...(sent.at(-1)!.step as object), at: 0 }, { kind: "write", text: "生成回复", at: 0 }, "思考 / 生成回复不带结构化活动");
});

test("思考那一步的默认文案是「思考中」", async () => {
  const s = fakeSession("s8");
  collabTurnStart(s, "x", "chat");
  collabStep(s, { e: "thinking_delta", text: "a" });
  await sleep(1100);
  assert.equal((sent.at(-1)!.step as { text: string }).text, "思考中");
});

test("工具一句话与载荷（没追踪时）", () => {
  assert.equal(toolStepText("Bash", { command: "npm test" }), "Bash：npm test");
  assert.equal(toolStepText("Think", {}), "Think");
  const p = collabPayload(fakeSession("s4"), null);
  assert.equal(p.userText, "");
  assert.equal(p.step, null);
});

test("同一会话连跑两轮：第二轮开工与之后的状态回报带的是第二轮的开跑时刻（run.ts 调 turnStart 时 runClock 还是上一轮的）", async () => {
  const s = fakeSession("s5");
  collabTurnStart(s, "第一轮", "chat");
  const first = sent[0].startedAt as number;
  s.running = false;
  collabStatus(s);
  // run.ts 的顺序：开跑时先调 turnStart，runClock 在后面才换新——此刻 runClock 仍是第一轮的
  s.runClock = { startedAt: first, pausedMs: 0, pausedSince: null };
  await sleep(15);
  s.running = true;
  const t1 = Date.now();
  collabTurnStart(s, "第二轮", "chat");
  const start2 = sent[sent.length - 1];
  assert.equal(start2.phase, "start");
  assert.ok((start2.startedAt as number) >= t1 && (start2.startedAt as number) > first, "第二轮开工报的是第二轮的时刻");
  s.pendingPlans.set("pl", {} as never);
  collabStatus(s);
  const status2 = sent[sent.length - 1];
  assert.equal(status2.phase, "status");
  assert.equal(status2.startedAt, start2.startedAt, "之后的状态回报沿用第二轮的开跑时刻");
});

test("回报序号：每条都带、严格递增、跨轮不回退、不小于当前毫秒时间", () => {
  const s = fakeSession("s6");
  collabTurnStart(s, "x", "chat");
  s.pendingPlans.set("pl", {} as never);
  collabStatus(s);
  s.running = false;
  collabStatus(s);
  s.running = true;
  s.pendingPlans.clear();
  collabTurnStart(s, "y", "chat");
  const seqs = sent.map((p) => p.seq as number);
  assert.equal(seqs.length, 4);
  for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1], "严格递增（含收工之后下一轮开工）");
  const before = Date.now();
  assert.ok(nextCollabSeq() >= before, "不小于当前毫秒时间：harness 重启后的号也比重启前的大");
});
