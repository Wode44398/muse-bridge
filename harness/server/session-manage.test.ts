// 管会话（session-manage.ts）：bridge 经 /api/family/manage 来管这边的会话（inboundManage，确认在 bridge 那边做过）、会话工具
// ConfigureSession / ManageSession / StopSession / ReadSession 管这边与 bridge 那边的会话（放宽、删除先弹卡；bridge 那边要点头时回 confirm，
// 这边弹卡后带 confirmed:true 重发）。会话用生产路径建（真 buildState），跑的那一轮把适配器换成脚本（同 session-family-control.test.ts）。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach, beforeEach, type TestContext } from "node:test";
import { setConfig } from "./config.ts";
import { createSession, dropSession, getSession, startRun, type Session } from "./session.ts";
import { registerAsk, registerPermission, registerPlan } from "./session/interactions.ts";
import { say, scripted } from "./test-harness/scripted-adapter.ts";
import { reloadPrefs } from "./prefs.ts";
import { configureSessionTool, manageSessionTool, readSessionTool, stopChildSessionTool } from "./tools/sessions.ts";
import { _resetCollabConfig, setCollabConfig } from "./collab-config.ts";
import { confirmCard } from "./tools/ask-first.ts";
import type { AskQuestionSpec, AskResolution, ToolContext } from "./tools/types.ts";
import { _resetFamily, addLink, familyBridge, flushFamily } from "./session-family.ts";
import { inboundManage, manageTarget, patchOf, pendingOf, readMessages } from "./session-manage.ts";
import { isArchived } from "./sessmgmt/archive.ts";
import { loadSession } from "./store.ts";

const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-session-manage-"));
const prevConfig = process.env.DIMENSIO_CONFIG_FILE;
process.env.DIMENSIO_CONFIG_FILE = path.join(ownRoot, "runtime-config.json");
reloadPrefs();
const prevApi = process.env.BRIDGE_PLUGIN_API;
const prevSecret = process.env.BRIDGE_PLUGIN_SECRET;
after(() => {
  process.env.DIMENSIO_CONFIG_FILE = prevConfig;
  process.env.BRIDGE_PLUGIN_API = prevApi;
  process.env.BRIDGE_PLUGIN_SECRET = prevSecret;
  try { fs.rmSync(ownRoot, { recursive: true, force: true }); } catch { /* 留给 test-global 的清扫 */ }
});

let P = "";
const realCall = familyBridge.call;
let calls: { op: string; body: Record<string, unknown> }[] = [];
let answer: (op: string, body: Record<string, unknown>) => Record<string, unknown> = () => ({ ok: true });
const made: Session[] = [];

beforeEach(() => {
  _resetFamily();
  P = randomUUID();
  process.env.BRIDGE_PLUGIN_API = "http://127.0.0.1:9";
  process.env.BRIDGE_PLUGIN_SECRET = "FAKE-bridge-secret-for-tests";
  calls = [];
  answer = () => ({ ok: true });
  familyBridge.call = async (op, body) => {
    calls.push({ op, body });
    return answer(op, body);
  };
});
afterEach(async () => {
  for (const s of made.splice(0)) {
    s.abort?.abort();
    await s.runPromise?.catch(() => {});
    dropSession(s.id);
  }
  familyBridge.call = realCall;
  await flushFamily();
});

// 生产路径建一条跑过 turns 轮的会话（自主模式、仅工作空间）；假 key 只为让它建得起来，模型换成脚本
async function startedSession(t: TestContext, turns = 1): Promise<Session> {
  t.mock.method(console, "log", () => {});
  const root = fs.mkdtempSync(path.join(ownRoot, "ws-"));
  setConfig({ provider: "openai", model: "deepseek-flash", thinking: "low", apiKey: "DUMMY-session-manage-key", workspace: root, permissionMode: "auto", access: "workspace" });
  const s = createSession();
  made.push(s);
  for (let i = 1; i <= turns; i++) {
    const run = startRun(s, `第 ${i} 问`);
    s.state!.adapter = scripted(t).next(say(`第 ${i} 答`));
    await run.done;
  }
  return s;
}
const kidOf = (s: Session, parent = P): string => addLink(s.id, { parent, parentTitle: "parent", title: "Kid task", name: "kid", kind: "fresh" }).name;
const text = (r: { content?: { t: string; text?: string }[] }) => (r.content ?? []).map((b) => b.text ?? "").join("");
// 工具上下文：askUser 按给的选项答（记下问了什么）；不给 = 没人能答
function toolCtx(ownerId: string, pick?: string): ToolContext & { asked: AskQuestionSpec[][] } {
  const asked: AskQuestionSpec[][] = [];
  const ctx = {
    ownerId,
    asked,
    ...(pick !== undefined
      ? { askUser: async (qs: AskQuestionSpec[]): Promise<AskResolution> => { asked.push(qs); return { cancelled: false, answers: [{ header: qs[0].header, selected: [pick], custom: false }] }; } }
      : {}),
  };
  return ctx as unknown as ToolContext & { asked: AskQuestionSpec[][] };
}

test("inboundManage：settings 报五项（含 loosens 与现值）；configure 改权限模式 / 访问范围 / 离开模式当场生效、模型下一轮；认不出的键与取值什么都不改", async (t) => {
  const s = await startedSession(t);
  const st = await inboundManage(s.id, "settings");
  assert.equal(st.ok, true);
  const list = st.settings as { key: string; value: unknown; loosens?: string[]; when?: string; choices?: { id: string }[] }[];
  assert.deepEqual(list.map((x) => x.key), ["model", "effort", "permission_mode", "access", "away"]);
  const byKey = Object.fromEntries(list.map((x) => [x.key, x]));
  assert.deepEqual([byKey.model.value, byKey.permission_mode.value, byKey.access.value, byKey.away.value], ["deepseek-flash", "auto", "workspace", false]);
  assert.deepEqual(byKey.permission_mode.loosens, ["read-only", "plan", "auto", "bypass"]);
  assert.deepEqual(byKey.access.loosens, ["workspace", "full"]);
  assert.deepEqual([byKey.model.when, byKey.permission_mode.when], ["next", "live"]);
  assert.ok(byKey.model.choices?.some((c) => c.id === "deepseek-v4-pro"));

  const r = await inboundManage(s.id, "configure", { patch: { permission_mode: "read-only", access: "full", away: true } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.changed, { permission_mode: "read-only", access: "full", away: true });
  assert.equal(r.applied, "next", "空闲：下一轮起按新的");
  assert.deepEqual([s.cfg?.permissionMode, s.cfg?.access, s.cfg?.away], ["read-only", "full", true]);
  // null = 回默认（全局配置的权限模式 / 访问范围；离开模式关）
  const back = await inboundManage(s.id, "configure", { patch: { permission_mode: null, access: "default", away: null } });
  assert.equal(back.ok, true);
  assert.deepEqual([s.cfg?.permissionMode, s.cfg?.access, s.cfg?.away], ["auto", "workspace", false]);
  const m = await inboundManage(s.id, "configure", { patch: { model: "deepseek-v4-pro" } });
  assert.equal(m.ok, true);
  assert.equal((m.changed as Record<string, unknown>).model, "deepseek-v4-pro");
  assert.equal(s.cfg?.model, "deepseek-v4-pro");

  for (const bad of [{ speed: "fast" }, { permission_mode: "yolo" }, { away: "yes" }, { model: "glm-5.2" }]) {
    const x = await inboundManage(s.id, "configure", { patch: bad });
    assert.equal(x.ok, false, JSON.stringify(bad));
    assert.equal(x.code, "bad_args");
  }
  assert.deepEqual([s.cfg?.permissionMode, s.cfg?.model], ["auto", "deepseek-v4-pro"]);
  assert.equal((await inboundManage("d1d1d1d1-0000-4000-8000-0000000000ff", "settings")).code, "not_found");
  assert.equal((await inboundManage(s.id, "fork")).code, "unsupported");
  assert.deepEqual(patchOf({ settings: { away: false, x: { y: 1 }, BAD: 1 }, model: "default", effort: " " }), { away: false, model: null, effort: null });
});

test("inboundManage：在跑时 permission_mode 回 applied live；compact / rewind 在跑时拒", async (t) => {
  const s = await startedSession(t);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let entered = false;
  const run = startRun(s, "长活");
  s.state!.adapter = scripted(t).next(async function* () {
    entered = true;
    await gate;
    yield* say("好了");
  });
  for (let i = 0; !entered && i < 500; i++) await new Promise((res) => setTimeout(res, 10));
  const r = await inboundManage(s.id, "configure", { patch: { permission_mode: "read-only" } });
  assert.deepEqual([r.ok, r.applied], [true, "live"]);
  assert.equal((await inboundManage(s.id, "compact")).code, "busy");
  assert.equal((await inboundManage(s.id, "rewind", { turns: 1 })).code, "busy");
  release();
  await run.done;
});

test("inboundManage：pending 列出三种卡；answer 按卡的种类落定（allow = once，id 必须给，提问按选项名认；征求同意的卡不列、不让答）", async (t) => {
  const s = await startedSession(t);
  const ac = new AbortController();
  const q = registerAsk(s, [{ header: "颜色", question: "选哪个颜色？", multiSelect: false, options: [{ label: "红", description: "" }, { label: "蓝", description: "" }] }], ac.signal, "ask-1");
  const perm = registerPermission(s, { tool: "Bash", subject: "rm -rf build", sessionRules: ["Bash(rm -rf build)"] }, ac.signal);
  const plan = registerPlan(s, "先读后写", ac.signal);
  const p = pendingOf(s.id);
  assert.deepEqual(p.map((x) => x.kind).sort(), ["approval", "plan", "question"]);
  assert.equal(p.find((x) => x.kind === "question")!.title, "选哪个颜色？");
  assert.match(p.find((x) => x.kind === "approval")!.title, /Bash：rm -rf build/);
  const viaRoute = await inboundManage(s.id, "pending");
  assert.equal((viaRoute.pending as unknown[]).length, 3);
  assert.equal("userOnlyPending" in viaRoute, false);
  // 征求同意的卡（confirmCard）：不在清单里，点名也答不了
  const consent = registerAsk(s, [{ header: "操作确认", question: "dimensio 请求删除…，是否允许？", multiSelect: false, userOnly: true, options: [{ label: "允许", description: "" }, { label: "不允许", description: "" }] }], ac.signal, "consent-1");
  assert.equal(pendingOf(s.id).length, 3);
  const refused = await inboundManage(s.id, "answer", { id: "consent-1", answers: ["允许"] });
  assert.deepEqual([refused.ok, refused.code, refused.reason], [false, "refused", "这张卡只能用户本人在界面上答。"]);
  assert.ok(s.pendingAsks.has("consent-1"), "卡还挂着");
  // 只说有这么一张，不带内容与编号
  const marked = await inboundManage(s.id, "pending");
  assert.deepEqual([(marked.pending as unknown[]).length, marked.userOnlyPending], [3, true]);
  assert.doesNotMatch(JSON.stringify(marked), /consent-1|请求删除/);

  // bridge 那边关着「敏感操作须本人批准」：确认卡不再标，助手照普通提问列得出、答得了
  const asked: AskQuestionSpec[][] = [];
  const ctx = { askUser: async (qs: AskQuestionSpec[]) => { asked.push(qs); return { answers: [{ header: "", selected: ["允许"], custom: false }] }; } } as unknown as ToolContext;
  try {
    assert.equal((await confirmCard(ctx, "是否允许？")).go, true);
    setCollabConfig({ agents: [], spaces: [], userOnlyCards: false });
    await confirmCard(ctx, "是否允许？");
    setCollabConfig({ agents: [], spaces: [] }); // 老 bridge 不带这一项
    await confirmCard(ctx, "是否允许？");
  } finally {
    _resetCollabConfig();
  }
  assert.deepEqual(asked.map((q) => q[0].userOnly === true), [true, false, true]);

  // 三张在等：不给 id 拒
  assert.equal((await inboundManage(s.id, "answer", { decision: "once" })).code, "bad_args");
  const a1 = await inboundManage(s.id, "answer", { id: "ask-1", answers: [{ selected: ["蓝"] }] });
  assert.equal(a1.ok, true, JSON.stringify(a1));
  assert.deepEqual((await q).answers, [{ header: "颜色", selected: ["蓝"], custom: false }]);
  const permId = p.find((x) => x.kind === "approval")!.id;
  const bad = await inboundManage(s.id, "answer", { id: permId, decision: "maybe" });
  assert.equal(bad.code, "bad_args");
  assert.equal((await inboundManage(s.id, "answer", { id: permId, decision: "allow" })).ok, true);
  assert.equal((await perm).decision, "once");
  // 只剩计划卡：照样要给 id
  assert.equal((await inboundManage(s.id, "answer", { decision: "revise" })).code, "bad_args");
  const planId = p.find((x) => x.kind === "plan")!.id;
  const a3 = await inboundManage(s.id, "answer", { id: planId, decision: "revise", feedback: "再细一点" });
  assert.equal(a3.ok, true);
  const v = await plan;
  assert.deepEqual([v.approved, v.note], [false, "再细一点"]);
  // 只剩征求同意的卡：不说「没有在等的卡」，说清要用户去答
  const left = await inboundManage(s.id, "answer", { decision: "once" });
  assert.equal(left.code, "refused");
  assert.match(String(left.reason), /只能用户本人在界面上答，请提醒用户打开该会话处理/);
  ac.abort();
  assert.equal((await consent).cancelled, true);
  assert.equal((await inboundManage(s.id, "answer", { decision: "once" })).code, "not_found");
});

test("inboundManage：read 最近 N 条（只要文字）；rename / archive / unarchive；rewind 退掉最后 N 轮（文件不动）；delete 删掉会话", async (t) => {
  const s = await startedSession(t, 3);
  const r = await readMessages(s.id, 3);
  assert.deepEqual(r?.messages, [{ role: "assistant", text: "第 2 答" }, { role: "user", text: "第 3 问" }, { role: "assistant", text: "第 3 答" }]);
  const viaRoute = await inboundManage(s.id, "read", { limit: 1 });
  assert.deepEqual(viaRoute.messages, [{ role: "assistant", text: "第 3 答" }]);

  assert.equal((await inboundManage(s.id, "rename", { title: "  " })).code, "bad_args");
  const rn = await inboundManage(s.id, "rename", { title: "新标题" });
  assert.equal(rn.ok, true);
  assert.equal(s.title, "新标题");
  assert.equal((await inboundManage(s.id, "archive")).ok, true);
  assert.equal(isArchived(s.id), true);
  assert.equal((await inboundManage(s.id, "unarchive")).ok, true);
  assert.equal(isArchived(s.id), false);

  assert.equal((await inboundManage(s.id, "rewind", { turns: 0 })).code, "bad_args");
  assert.equal((await inboundManage(s.id, "rewind", { turns: 9 })).code, "bad_args");
  const rw = await inboundManage(s.id, "rewind", { turns: 2 });
  assert.equal(rw.ok, true, JSON.stringify(rw));
  const after1 = await readMessages(s.id, 10);
  assert.deepEqual(after1?.messages.map((m) => m.text), ["第 1 问", "第 1 答"]);

  const del = await inboundManage(s.id, "delete");
  assert.equal(del.ok, true, JSON.stringify(del));
  assert.equal(getSession(s.id), undefined);
  assert.equal(await loadSession(s.id), null);
  assert.equal((await inboundManage(s.id, "settings")).code, "not_found");
});

test("认目标：树里的名字、dimensio:<id> / 裸 id 点名这台的任意会话、自己；bridge 那边的交给 bridge；碰不到 bridge 时照实说", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  const other = await startedSession(t);
  assert.deepEqual(await manageTarget(P, kn), { side: "local", id: kid.id, title: "Kid task", relation: "child" });
  const o = await manageTarget(P, `dimensio:${other.id}`);
  assert.ok(!("err" in o) && o.side === "local" && o.id === other.id && o.relation === "other");
  const raw = await manageTarget(P, other.id);
  assert.ok(!("err" in raw) && raw.side === "local");
  const AGY = "a9a9a9a9-0000-4000-8000-0000000000c1";
  addLink(AGY, { parent: P, parentTitle: "parent", title: "Agy page", name: "agy-page", kind: "fresh", agent: "agy" });
  assert.deepEqual(await manageTarget(P, "agy-page"), { side: "bridge", to: `agy:${AGY}`, agent: "agy", id: AGY });
  assert.deepEqual(await manageTarget(P, "claude:cccccccc-0000-4000-8000-000000000001"), { side: "bridge", to: "claude:cccccccc-0000-4000-8000-000000000001", agent: "claude" });
  assert.deepEqual(await manageTarget(P, "call_abc123"), { side: "bridge", to: "call_abc123", agent: "" });
  assert.ok("err" in (await manageTarget(P, "x:members")));
  assert.ok("err" in (await manageTarget(P, "dimensio:d1d1d1d1-0000-4000-8000-0000000000ff")));
  delete process.env.BRIDGE_PLUGIN_API;
  assert.ok("err" in (await manageTarget(P, "call_abc123")));
  assert.ok("err" in (await manageTarget(P, "claude:cccccccc-0000-4000-8000-000000000001")));
});

test("工具（这边的会话）：ConfigureSession 只给 to 列设置、放宽权限先弹卡（不同意不改）；ManageSession info / rename、delete 先弹卡；StopSession 不能停自己", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  const info = await configureSessionTool.run({ to: kn }, toolCtx(P));
  assert.equal(info.ok, true);
  assert.match(text(info), /dimensio 会话「Kid task」（id: .*你开的子会话），空闲。/);
  assert.match(text(info), /- permission_mode（权限模式）现在：自主（auto）；可选 read-only（只读） \/ plan（计划） \/ auto（自主） \/ bypass（全权）；在跑时当场生效，往宽里改要用户同意/);
  assert.match(text(info), /能做的操作（ManageSession 的 action）：rename/);

  // 收紧不问
  const tight = toolCtx(P, "允许");
  const r1 = await configureSessionTool.run({ to: kn, settings: { permission_mode: "read-only" } }, tight);
  assert.equal(r1.ok, true, text(r1));
  assert.equal(tight.asked.length, 0);
  assert.equal(kid.cfg?.permissionMode, "read-only");
  // 放宽：问，不同意就不改
  const no = toolCtx(P, "不允许");
  const r2 = await configureSessionTool.run({ to: kn, settings: { permission_mode: "auto", away: true } }, no);
  assert.equal(no.asked.length, 1);
  assert.equal(no.asked[0][0].question, "dimensio 请求把 dimensio 会话「Kid task」的权限模式从「只读（read-only）」放宽到「自主（auto）」，是否允许？");
  assert.equal(r2.outcome, "用户未同意");
  assert.match(text(r2), /没有改：权限模式从「只读（read-only）」放宽到「自主（auto）」要用户在卡上同意/);
  assert.deepEqual([kid.cfg?.permissionMode, kid.cfg?.away === true], ["read-only", false]);
  // 没人能答 = 不放行
  const nobody = await configureSessionTool.run({ to: kn, settings: { access: "full" } }, toolCtx(P));
  assert.match(text(nobody), /没人回答|nobody/);
  assert.equal(kid.cfg?.access, "workspace");
  const yes = toolCtx(P, "允许");
  const r3 = await configureSessionTool.run({ to: kn, settings: { permission_mode: "auto", access: "full" } }, yes);
  assert.equal(r3.ok, true, text(r3));
  assert.deepEqual([kid.cfg?.permissionMode, kid.cfg?.access], ["auto", "full"]);
  assert.match(text(r3), /已把 dimensio 会话「Kid task」改成：权限模式 自主（auto）、访问范围 整机（full）。/);

  const mi = await manageSessionTool.run({ to: kn }, toolCtx(P));
  assert.equal(mi.outcome, "已读取会话信息");
  const rn = await manageSessionTool.run({ to: kn, action: "rename", title: "改过的名字" }, toolCtx(P));
  assert.equal(rn.ok, true, text(rn));
  assert.equal(rn.outcome, "已重命名 · 会话「Kid task」");
  assert.equal(kid.title, "改过的名字");
  const unsup = await manageSessionTool.run({ to: kn, action: "fork" }, toolCtx(P));
  assert.equal(unsup.ok, false);
  assert.match(text(unsup), /不支持「fork」/);

  const self = await stopChildSessionTool.run({ to: `dimensio:${kid.id}` }, toolCtx(kid.id));
  assert.equal(self.ok, false);
  assert.match(text(self), /不能停下当前会话自己/);

  const dno = toolCtx(P, "不允许");
  const d1 = await manageSessionTool.run({ to: kn, action: "delete" }, dno);
  assert.equal(dno.asked[0][0].question, "dimensio 请求删除 dimensio 会话「Kid task」，是否允许？");
  assert.equal(d1.outcome, "用户未同意");
  assert.ok(getSession(kid.id));
  const d2 = await manageSessionTool.run({ to: kn, action: "delete" }, toolCtx(P, "允许"));
  assert.equal(d2.ok, true, text(d2));
  assert.equal(getSession(kid.id), undefined);
  assert.equal(calls.length, 0, "这边的会话不经 bridge");
});

test("工具（bridge 那边的会话）：经 /agent/family/manage；那边要点头时回 confirm → 这边弹卡 → 同意后带 confirmed:true 重发；text 原样给模型", async () => {
  const AGY = "a9a9a9a9-0000-4000-8000-0000000000c2";
  addLink(AGY, { parent: P, parentTitle: "parent", title: "Agy page", name: "agy-page2", kind: "fresh", agent: "agy" });
  answer = (op, body) => {
    if (op !== "manage") return { ok: true };
    if (body.action === "configure" && body.confirmed !== true) return { ok: false, code: "declined", error: "x", confirm: { question: "dimensio 请求把 Antigravity 会话「Agy page」的权限模式从「default」放宽到「bypass」，是否允许？", detail: "放宽后它做更多事不再逐次询问" }, text: "要用户同意" };
    if (body.action === "configure") return { ok: true, agent: "agy", title: "Agy page", target: AGY, text: "已把Antigravity 会话「Agy page」改成：权限模式 bypass。" };
    if (body.action === "stop") return { ok: true, agent: "agy", title: "Agy page", target: AGY, wasRunning: false, text: "Antigravity 会话「Agy page」现在没在跑，不用停。" };
    if (body.action === "read") return { ok: true, agent: "agy", title: "Agy page", target: AGY, text: "最近 2 条" };
    return { ok: true, agent: "agy", title: "Agy page", target: AGY, text: `done ${String(body.action)}` };
  };
  const yes = toolCtx(P, "允许");
  const r = await configureSessionTool.run({ to: "agy-page2", settings: { permission_mode: "bypass" } }, yes);
  assert.equal(r.ok, true, text(r));
  assert.equal(text(r), "已把Antigravity 会话「Agy page」改成：权限模式 bypass。");
  assert.equal(r.outcome, "已改Antigravity 会话「Agy page」的设置");
  assert.equal(yes.asked[0][0].question, "dimensio 请求把 Antigravity 会话「Agy page」的权限模式从「default」放宽到「bypass」，是否允许？");
  assert.deepEqual(calls.map((c) => [c.op, c.body.action, c.body.confirmed]), [["manage", "configure", false], ["manage", "configure", true]]);
  assert.deepEqual([calls[0].body.from, calls[0].body.to, calls[0].body.settings], [P, `agy:${AGY}`, { permission_mode: "bypass" }]);
  // 不同意：不重发
  calls = [];
  const no = toolCtx(P, "不允许");
  const r2 = await configureSessionTool.run({ to: "agy-page2", settings: { permission_mode: "bypass" } }, no);
  assert.equal(r2.outcome, "用户未同意");
  assert.equal(calls.length, 1);
  // 停、读、操作
  const st = await stopChildSessionTool.run({ to: "agy-page2" }, toolCtx(P));
  assert.deepEqual([st.ok, st.outcome], [true, "未在运行"]);
  const rd = await readSessionTool.run({ to: "agy-page2", messages: 2 }, toolCtx(P));
  assert.equal(text(rd), "最近 2 条");
  assert.deepEqual(calls.at(-1)!.body.args, { limit: 2 });
  const an = await manageSessionTool.run({ to: "agy-page2", action: "answer", decision: "once" }, toolCtx(P));
  assert.equal(text(an), "done answer");
  assert.deepEqual(calls.at(-1)!.body.args, { decision: "once" });
});

test("bridge 太旧（没有 /agent/family/manage）：StopSession / 只改 model·effort 的 ConfigureSession 退回老接口；别的照实说", async () => {
  const AGY = "a9a9a9a9-0000-4000-8000-0000000000c3";
  addLink(AGY, { parent: P, parentTitle: "parent", title: "Agy old", name: "agy-old", kind: "fresh", agent: "agy" });
  familyBridge.call = async (op, body) => {
    calls.push({ op, body });
    if (op === "manage") throw Object.assign(new Error("bridge 版本太旧，没有会话协作接口"), { permanent: true });
    if (op === "stop") return { ok: true, wasRunning: true };
    if (op === "configure") return { ok: true, applied: "live", effort: "high" };
    return { ok: true };
  };
  const st = await stopChildSessionTool.run({ to: "agy-old" }, toolCtx(P));
  assert.equal(st.ok, true, text(st));
  assert.deepEqual(calls.map((c) => c.op), ["manage", "stop"]);
  const cf = await configureSessionTool.run({ to: "agy-old", effort: "high" }, toolCtx(P));
  assert.equal(cf.ok, true, text(cf));
  assert.match(text(cf), /effort high/);
  const no = await configureSessionTool.run({ to: "agy-old", settings: { permission_mode: "auto" } }, toolCtx(P));
  assert.equal(no.ok, false);
  assert.match(text(no), /bridge 版本太旧/);
  const mg = await manageSessionTool.run({ to: "agy-old", action: "rename", title: "x" }, toolCtx(P));
  assert.match(text(mg), /bridge 版本太旧/);
});

test("ReadSession：messages 读这边会话最近 N 条；不给照旧读最新回复", async (t) => {
  const kid = await startedSession(t, 2);
  const kn = kidOf(kid);
  const r = await readSessionTool.run({ to: kn, messages: 3 }, toolCtx(P));
  assert.equal(r.ok, true, text(r));
  assert.match(text(r), /dimensio 会话「Kid task」最近 3 条消息：\n\n\[assistant\]\n第 1 答\n\n\[user\]\n第 2 问\n\n\[assistant\]\n第 2 答/);
  const one = await readSessionTool.run({ to: kn }, toolCtx(P));
  assert.match(text(one), /Latest reply of session .*:\n\n第 2 答/);
});

test("回默认按它落到的值判放宽：只读的会话写 permission_mode \"default\"（全局是自主）要弹卡；settings 报 default", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  const st = await inboundManage(kid.id, "settings");
  const byKey = Object.fromEntries((st.settings as { key: string; default?: unknown }[]).map((x) => [x.key, x.default]));
  assert.deepEqual([byKey.permission_mode, byKey.access, byKey.away, byKey.model], ["auto", "workspace", false, "deepseek-flash"]);
  assert.equal(typeof byKey.effort, "string");
  await inboundManage(kid.id, "configure", { patch: { permission_mode: "read-only" } });
  const no = toolCtx(P, "不允许");
  const r = await configureSessionTool.run({ to: kn, settings: { permission_mode: "default" } }, no);
  assert.equal(no.asked.length, 1, "回默认 = 回到自主，算放宽");
  assert.match(no.asked[0][0].question, /权限模式从「只读（read-only）」放宽到「自主（auto）（默认）」/);
  assert.equal(no.asked[0][0].userOnly, true, "征求同意的卡只给用户本人答");
  assert.equal(r.outcome, "用户未同意");
  assert.equal(kid.cfg?.permissionMode, "read-only");
  // 收紧到默认不问：全权 → 默认（自主）
  kid.cfg = { ...kid.cfg!, permissionMode: "auto" };
  const quiet = toolCtx(P, "允许");
  await configureSessionTool.run({ to: kn, settings: { access: "default" } }, quiet);
  assert.equal(quiet.asked.length, 0);
});

test("自己不能放宽自己的权限、不能替自己答卡；收紧自己照常；ConfigureSession / ManageSession 的写路径按 write 判", async (t) => {
  const s = await startedSession(t);
  await inboundManage(s.id, "configure", { patch: { permission_mode: "read-only" } });
  const ctx = toolCtx(s.id, "允许");
  for (const settings of [{ permission_mode: "auto" }, { permission_mode: "default" }, { access: "full" }]) {
    const r = await configureSessionTool.run({ to: `dimensio:${s.id}`, settings }, ctx);
    assert.equal(r.ok, false, JSON.stringify(settings));
    assert.match(text(r), /当前会话不能放宽自己的.*请用户在 dimensio 页面上改/);
  }
  assert.equal(ctx.asked.length, 0, "不弹卡");
  assert.deepEqual([s.cfg?.permissionMode, s.cfg?.access], ["read-only", "workspace"]);
  const ok = await configureSessionTool.run({ to: `dimensio:${s.id}`, effort: "low" }, ctx);
  assert.equal(ok.ok, true, text(ok));
  const ans = await manageSessionTool.run({ to: `dimensio:${s.id}`, action: "answer", id: "x", decision: "once" }, ctx);
  assert.match(text(ans), /「answer」不能对当前会话自己做/);

  const view = (tool: typeof configureSessionTool, args: Record<string, unknown>) => tool.permissionView?.(args)?.effect ?? tool.effect;
  assert.deepEqual([view(configureSessionTool, { to: "x" }), view(configureSessionTool, { to: "x", settings: { away: true } }), view(configureSessionTool, { to: "x", model: "m" })], ["read", "write", "write"]);
  assert.deepEqual([view(manageSessionTool, { to: "x" }), view(manageSessionTool, { to: "x", action: "info" }), view(manageSessionTool, { to: "x", action: "rename" })], ["read", "read", "write"]);
});

test("替别的会话选「本会话都允许」先弹卡（同 bridge 内核）；不同意不落定", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  const ac = new AbortController();
  const perm = registerPermission(kid, { tool: "Bash", subject: "npm test", sessionRules: ["Bash(npm test)"] }, ac.signal);
  const id = pendingOf(kid.id)[0].id;
  const no = toolCtx(P, "不允许");
  const r = await manageSessionTool.run({ to: kn, action: "answer", id, decision: "always" }, no);
  assert.equal(r.outcome, "用户未同意");
  assert.match(no.asked[0][0].question, /^dimensio 请求替 dimensio 会话「Kid task」在审批卡上选「以后都允许」，是否允许？$/);
  assert.ok(kid.pendingPermissions.has(id));
  const yes = await manageSessionTool.run({ to: kn, action: "answer", id, decision: "always" }, toolCtx(P, "允许"));
  assert.equal(yes.ok, true, text(yes));
  assert.equal((await perm).decision, "session");
  const noId = await manageSessionTool.run({ to: kn, action: "answer", decision: "once" }, toolCtx(P));
  assert.match(text(noId), /没有在等人回答的卡|answer 要给 id/);
});
