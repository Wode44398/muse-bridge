// 子会话停在待批准 / 提问的卡片上：派它的会话要知道它在等什么，而不是一直以为它在干活。
// 两条路都走真会话：dimensio 派的 dimensio 子会话（本机通知），以及 bridge 那边的子会话（bridge 经 inboundDeliver 送来）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach, beforeEach, type TestContext } from "node:test";
import { attachSession } from "./test-harness/session-fixture.ts";
import { say, scripted, useTool, type ScriptedAdapter } from "./test-harness/scripted-adapter.ts";
import { answerAsk, startRun, type Session } from "./session.ts";
import { askUserQuestionTool } from "./tools/ask.ts";
import { SESSION_TOOLS } from "./tools/sessions.ts";
import { reloadPrefs } from "./prefs.ts";
import type { Turn } from "./agent/turn.ts";
import { setCollabConfig } from "./collab-config.ts";
import { collabWaiting } from "./bridge-collab.ts";
import { _setNeedHold, needLineOf } from "./family-needs.ts";
import { _inbox, _resetFamily, familyBridge, familyHooks, flushFamily, inboundDeliver, inboundGone, inboundState, relatedSessions, sendMessage, spawnChild } from "./session-family.ts";

const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-family-needs-"));
const prev = { config: process.env.DIMENSIO_CONFIG_FILE, api: process.env.BRIDGE_PLUGIN_API, secret: process.env.BRIDGE_PLUGIN_SECRET };
process.env.DIMENSIO_CONFIG_FILE = path.join(ownRoot, "runtime-config.json");
reloadPrefs();
after(() => {
  process.env.DIMENSIO_CONFIG_FILE = prev.config;
  process.env.BRIDGE_PLUGIN_API = prev.api;
  process.env.BRIDGE_PLUGIN_SECRET = prev.secret;
  try { fs.rmSync(ownRoot, { recursive: true, force: true }); } catch { /* 留给 test-global 的清扫 */ }
});

const BG = "Background for the child: the overall goal is to verify the cross-agent session plumbing end to end in tests.";
const HOLD = 60;
const created: Session[] = [];
const realCall = familyBridge.call;
let answer: (op: string, body: Record<string, unknown>) => Record<string, unknown> = () => ({ ok: true });

beforeEach(() => {
  _resetFamily();
  _setNeedHold(HOLD);
  process.env.BRIDGE_PLUGIN_API = "http://127.0.0.1:9";
  process.env.BRIDGE_PLUGIN_SECRET = "FAKE-bridge-secret-for-tests";
  answer = () => ({ ok: true });
  familyBridge.call = async (op, body) => answer(op, body);
  setCollabConfig({ v: 2, agents: [{ id: "claude", label: "Claude", hint: "" }], spaces: [] });
});
afterEach(async () => {
  for (const s of created.splice(0)) {
    s.abort?.abort();
    await s.runPromise?.catch(() => {});
  }
  familyHooks.createChild = undefined;
  familyBridge.call = realCall;
  _setNeedHold();
  await flushFamily();
});

function session(adapter: ScriptedAdapter, root: string): Session {
  const s = attachSession(adapter, root, { tools: [askUserQuestionTool, ...SESSION_TOOLS] });
  s.state!.ctx.ownerId = s.id;
  created.push(s);
  return s;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, what: string, ms = 20_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) assert.fail(`等不到：${what}`);
    await wait(20);
  }
}
const allText = (t: Turn) => t.messages.map((m) => m.content.map((b) => (b.t === "text" ? b.text : "")).join("")).join("\n");
const askPort = (id: string) => useTool(id, "AskUserQuestion", {
  questions: [{ question: "Which port should it use?", header: "Port", multiSelect: false, options: [{ label: "8080", description: "a" }, { label: "9090", description: "b" }] }],
});
const settle = (s: Session) => answerAsk(s, [...s.pendingAsks.keys()][0], [{ selected: ["8080"] }]);

// 父会话派出一个子会话，子会话第一步就停在提问卡上
async function stuckKid(t: TestContext) {
  const root = fs.mkdtempSync(path.join(ownRoot, "ws-"));
  const pa = scripted(t), ka = scripted(t);
  const dad = session(pa, root);
  let kid!: Session;
  familyHooks.createChild = () => (kid = session(ka, root));
  ka.next(askPort("q1"), say("kid done"));
  const r = await spawnChild(dad.id, { title: "Kid", prompt: "p", background: BG });
  assert.equal(r.ok, true, JSON.stringify(r));
  await waitFor(() => kid?.pendingAsks.size === 1, "子会话停在提问卡上");
  return { dad, pa, kid, ka };
}

test("子会话停在提问卡上：唤醒派它的会话，写明在等什么；列表与发消息的结果也写明；答完照常汇报", async (t: TestContext) => {
  const { dad, pa, kid } = await stuckKid(t);
  assert.equal(needLineOf(kid), "等待回答：Which port should it use?");
  let seen = "";
  pa.next((turn: Turn) => { seen = allText(turn); return say("noted"); });
  await waitFor(() => pa.callCount === 1 && !dad.running, "卡片通知唤醒父会话");
  assert.match(seen, new RegExp(`<note from="${kid.id}"[^>]*status="waiting"`));
  assert.match(seen, /等待回答：Which port should it use\?/);
  assert.match(seen, /ManageSession/);
  assert.doesNotMatch(seen, /have all stopped/);

  const row = (await relatedSessions(dad.id)).rows.find((x) => x.id === kid.id);
  assert.deepEqual([row?.state, row?.waiting], ["working", "等待回答：Which port should it use?"]);
  const sent = await sendMessage(dad.id, kid.id, "one more thing");
  assert.ok(sent.ok && sent.waiting === "等待回答：Which port should it use?");

  pa.next((turn: Turn) => { seen = allText(turn); return say("got it"); });
  assert.equal(settle(kid), true);
  await waitFor(() => pa.callCount === 2 && !dad.running, "最终汇报");
  assert.match(seen, /status="done"/);
  assert.equal(needLineOf(kid), "");
});

test("只能用户本人答的卡：转述时不写内容、不叫派活方代答；报给 bridge 的带标记", async (t: TestContext) => {
  _setNeedHold(60_000); // 这里不看通知本身，免得和下面的断言抢时间
  const { dad, pa, kid } = await stuckKid(t);
  pa.next(say("done"));
  [...kid.pendingAsks.values()][0].questions[0].userOnly = true;
  assert.equal(needLineOf(kid), "等待用户本人处理（助手无法代答）");
  assert.equal(collabWaiting(kid)?.userOnly, true);
  assert.equal((await relatedSessions(dad.id)).rows.find((x) => x.id === kid.id)?.waiting, "等待用户本人处理（助手无法代答）");
  assert.equal(settle(kid), true);
  await waitFor(() => pa.callCount === 1 && !dad.running, "最终汇报");
});

test("卡片刚出来就答掉：不通知；通知已经压在忙着的父会话收件箱里、卡片才处理掉：收回来", async (t: TestContext) => {
  _setNeedHold(400);
  const quick = await stuckKid(t);
  quick.pa.next(say("report read"));
  settle(quick.kid);
  await waitFor(() => quick.pa.callCount === 1 && !quick.dad.running, "正常汇报");
  await wait(500);
  assert.equal(quick.pa.callCount, 1, "只有汇报，没有卡片通知");

  _setNeedHold(HOLD);
  const slow = await stuckKid(t);
  slow.pa.next(askPort("d1"), say("dad done"), say("report read"));
  assert.ok(startRun(slow.dad, "user talks here").started);
  await waitFor(() => _inbox(slow.dad.id).some((i) => i.status === "waiting") && slow.dad.pendingAsks.size === 1, "父会话忙着：通知进收件箱");
  settle(slow.kid);
  await waitFor(() => !_inbox(slow.dad.id).some((i) => i.status === "waiting"), "过时的通知收回");
  await waitFor(() => !slow.kid.running, "子会话收工");
  settle(slow.dad);
  await waitFor(() => slow.pa.callCount === 3 && !slow.dad.running, "父会话收尾后只收到汇报");
});

test("用户自己在子会话里聊的那一轮停在卡片上：不通知派它的会话", async (t: TestContext) => {
  const { dad, pa, kid, ka } = await stuckKid(t);
  pa.next(say("noted"), say("report read"));
  await waitFor(() => pa.callCount === 1 && !dad.running, "第一张卡的通知");
  settle(kid);
  await waitFor(() => pa.callCount === 2 && !dad.running && !kid.running, "汇报");
  ka.next(askPort("q2"), say("bye"));
  assert.ok(startRun(kid, "the user asks something").started);
  await waitFor(() => kid.pendingAsks.size === 1, "第二张卡");
  await wait(HOLD * 4);
  assert.equal(pa.callCount, 2);
  assert.equal(_inbox(dad.id).some((i) => i.status === "waiting"), false);
  settle(kid);
  await waitFor(() => !kid.running, "用户那一轮收工");
});

test("bridge 那边的子会话停在卡片上：bridge 送来的通知不要求有工作组，单独成块；编号不对的不收；相关会话带上 bridge 报的在等什么", async (t: TestContext) => {
  const a = scripted(t);
  const dim = session(a, fs.mkdtempSync(path.join(ownRoot, "ws-")));
  const ck = "c1aude00-0000-4000-8000-00000000b0a3";
  answer = (op) => op === "spawn" ? { ok: true, id: ck, name: "ck", title: "跑测试" }
    : op === "info" ? { ok: true, sessions: { [ck]: { title: "跑测试", state: "working", waiting: "等待批准：运行 npm test" } } }
    : op === "send" ? { ok: true, how: "inserted", waiting: "等待批准：运行 npm test" } : { ok: true };
  assert.ok((await spawnChild(dim.id, { title: "跑测试", prompt: "p", background: BG, agent: "claude" })).ok);
  assert.ok(inboundState({ sid: ck, working: true }));
  const note = { from: ck, to: dim.id, kind: "note" as const, status: "waiting" as const, text: "等待批准：运行 npm test" };
  assert.equal((await inboundDeliver({ ...note, waitId: "nope" })).ok, false);
  let seen = "";
  a.next((turn: Turn) => { seen = allText(turn); return say("noted"); });
  assert.ok((await inboundDeliver({ ...note, waitId: "aaaa0000-0000-4000-8000-00000000b0a3" })).ok);
  await waitFor(() => a.callCount === 1 && !dim.running, "通知唤醒");
  assert.match(seen, /status="waiting"[^>]*agent="claude"[^>]*>\n等待批准：运行 npm test/);
  assert.doesNotMatch(seen, /have all stopped|group="/);
  const row = (await relatedSessions(dim.id)).rows.find((x) => x.id === ck);
  assert.deepEqual([row?.state, row?.waiting], ["working", "等待批准：运行 npm test"], "通知不是收工，子会话仍在干活");
  const sent = await sendMessage(dim.id, ck, "hi");
  assert.ok(sent.ok && sent.waiting === "等待批准：运行 npm test");
});

test("bridge 那边的子会话：通知压在忙着的父会话收件箱里、卡片先处理掉了 → 收尾后不为它白跑一轮；还停着的照送", async (t: TestContext) => {
  const a = scripted(t);
  const dim = session(a, fs.mkdtempSync(path.join(ownRoot, "ws-")));
  const ck = "c1aude00-0000-4000-8000-00000000b0a4";
  let asked = 0;
  let waiting: string | undefined;
  answer = (op) => {
    if (op === "spawn") return { ok: true, id: ck, name: "ck", title: "跑测试" };
    if (op !== "info") return { ok: true };
    asked++;
    return { ok: true, sessions: { [ck]: { title: "跑测试", state: "working", ...(waiting ? { waiting } : {}) } } };
  };
  assert.ok((await spawnChild(dim.id, { title: "跑测试", prompt: "p", background: BG, agent: "claude" })).ok);
  assert.ok(inboundState({ sid: ck, working: true }));
  const note = { from: ck, to: dim.id, kind: "note" as const, status: "waiting" as const, text: "等待批准：运行 npm test" };
  const busyTurn = async (id: string, waitId: string) => {
    a.next(askPort(id), say("done"));
    assert.ok(startRun(dim, "user talks here").started);
    await waitFor(() => dim.pendingAsks.size === 1, "父会话忙着");
    assert.ok((await inboundDeliver({ ...note, waitId })).ok);
    await waitFor(() => _inbox(dim.id).some((i) => i.waitId === waitId), "通知进收件箱");
    settle(dim);
  };

  await busyTurn("d1", "aaaa0000-0000-4000-8000-00000000b0a4");
  await waitFor(() => !dim.running && asked > 0 && _inbox(dim.id).length === 0, "过时的通知去掉");
  await wait(300);
  assert.equal(a.callCount, 2, "只有用户那一轮，没有多跑");

  waiting = note.text;
  await busyTurn("d2", "aaaa0000-0000-4000-8000-00000000b0a5");
  a.next(say("noted"));
  await waitFor(() => a.callCount === 5 && !dim.running, "还停在卡片上：收尾后照送");
});

test("bridge 那边的子会话：通知压在忙着的父会话收件箱里、子会话在那边删掉了 → 收回来，收尾后不为它白跑一轮；汇报照留", async (t: TestContext) => {
  const a = scripted(t);
  const dim = session(a, fs.mkdtempSync(path.join(ownRoot, "ws-")));
  const ck = "c1aude00-0000-4000-8000-00000000b0a5";
  let asked = 0;
  answer = (op) => {
    if (op === "spawn") return { ok: true, id: ck, name: "ck", title: "跑测试" };
    if (op === "info") { asked++; return { ok: true, sessions: {} }; } // 删了的会话那边查不到，问不到的照送
    return { ok: true };
  };
  assert.ok((await spawnChild(dim.id, { title: "跑测试", prompt: "p", background: BG, agent: "claude" })).ok);
  assert.ok(inboundState({ sid: ck, working: true }));
  a.next(askPort("d9"), say("done"));
  assert.ok(startRun(dim, "user talks here").started);
  await waitFor(() => dim.pendingAsks.size === 1, "父会话忙着");
  const note = { from: ck, to: dim.id, kind: "note" as const, status: "waiting" as const, text: "等待批准：运行 npm test" };
  assert.ok((await inboundDeliver({ ...note, waitId: "aaaa0000-0000-4000-8000-00000000b0a5" })).ok);
  await waitFor(() => _inbox(dim.id).some((i) => i.status === "waiting"), "通知进收件箱");
  assert.equal(inboundGone(ck), true);
  assert.equal(_inbox(dim.id).length, 0);
  settle(dim);
  await waitFor(() => !dim.running, "父会话收工");
  await wait(1900); // 过了唤醒判定的时刻
  assert.deepEqual([a.callCount, dim.running, asked], [2, false, 0], "只有用户那一轮，没有多跑");
});
