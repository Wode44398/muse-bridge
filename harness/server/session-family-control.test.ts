// 会话协作 · 父会话管自己开的子会话：ConfigureSession 换模型 / 推理强度（不停不重开）、普通会话也有的 StopSession。
// 本机的 dimensio 子会话落在会话配置快照上（session/switches.ts setSessionModel：空闲当场重建、在跑时下一轮起）；bridge 那边的经
// familyBridge.call("configure" | "stop")（bridge 的 /agent/family/*，那边内核 configureFor / stopFor）。bridge 来改这边会话走 inboundConfigure。
// 会话用生产路径建（真 buildState），跑的那一轮把适配器换成脚本（同 session-model.test.ts）。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach, beforeEach, type TestContext } from "node:test";
import { getConfig, setConfig } from "./config.ts";
import { createSession, dropSession, startRun, type Session } from "./session.ts";
import { say, scripted } from "./test-harness/scripted-adapter.ts";
import { reloadPrefs } from "./prefs.ts";
import { COORDINATOR_SESSION_TOOLS, configureSessionTool, stopChildSessionTool, stopSessionTool } from "./tools/sessions.ts";
import { toolMap } from "./tools/registry.ts";
import { coordinatorToolTable } from "./tools/project.ts";
import { DEFERRED_FAMILIES } from "./agent/deferred-tools.ts";
import type { ToolContext } from "./tools/types.ts";
import {
  _resetFamily,
  addLink,
  configureChild,
  configureSession,
  familyBridge,
  familyPromptSection,
  flushFamily,
  inboundConfigure,
  stopChild,
} from "./session-family.ts";

const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-family-control-"));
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

// 父会话（只用它的 id：父子关系看台账）。台账落盘、_resetFamily 之后会从盘上读回来，每条测试换一个父会话，name 才不撞上一条的
let P = "";
const OTHER = "d1d1d1d1-0000-4000-8000-0000000000a2";
const AGY = "a9a9a9a9-0000-4000-8000-0000000000c1";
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

// 生产路径建一条在 DeepSeek V4.1 Flash（low 档）上跑过一轮的会话；假 key 只为让它建得起来，模型换成脚本
async function startedSession(t: TestContext): Promise<Session> {
  t.mock.method(console, "log", () => {});
  const root = fs.mkdtempSync(path.join(ownRoot, "ws-"));
  setConfig({ provider: "openai", model: "deepseek-flash", thinking: "low", apiKey: "DUMMY-family-control-key", workspace: root, permissionMode: "auto", access: "workspace" });
  const s = createSession();
  made.push(s);
  const run = startRun(s, "你好");
  s.state!.adapter = scripted(t).next(say("你好！"));
  await run.done;
  return s;
}
// 名字全台账唯一（撞了自动加后缀）：用 addLink 回的那个
function kidOf(s: Session, parent = P): string {
  return addLink(s.id, { parent, parentTitle: "parent", title: "Kid task", name: "kid", kind: "fresh" }).name;
}
const toolCtx = (ownerId: string) => ({ ownerId }) as unknown as ToolContext;
const text = (r: { content?: { t: string; text?: string }[] }) => (r.content ?? []).map((b) => b.text ?? "").join("");

test("本机子会话：换模型 + 档位当场写进它的会话配置（空闲 = 立即重建），回 next；认不出的什么都不改；default 回到默认", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  const r = await configureChild(P, kn, { model: "deepseek-v4-pro", effort: "max" });
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.deepEqual([r.id, r.agent, r.applied, r.provider, r.model, r.effort], [kid.id, "dimensio", "next", "openai", "deepseek-v4-pro", "max"]);
  assert.equal(kid.cfg?.model, "deepseek-v4-pro");
  assert.equal(kid.cfg?.thinking, "max");
  assert.equal(kid.state!.adapter.model, "deepseek-v4-pro", "空闲：会话状态已按新型号重建");
  assert.equal(getConfig().model, "deepseek-flash", "会话级：全局不动");

  // 认不出：别家的型号、没有的档、auto:<档> 调用策略没开——都不改
  const bad1 = await configureChild(P, kn, { model: "glm-5.2" });
  assert.equal(bad1.ok, false);
  assert.match(bad1.ok ? "" : bad1.reason, /没有模型「glm-5\.2」/);
  const bad2 = await configureChild(P, kn, { effort: "ultra" });
  assert.match(bad2.ok ? "" : bad2.reason, /没有「ultra」这一档/);
  const bad3 = await configureChild(P, kn, { model: "auto:hard" });
  assert.match(bad3.ok ? "" : bad3.reason, /调用策略/);
  assert.deepEqual([kid.cfg?.model, kid.cfg?.thinking], ["deepseek-v4-pro", "max"]);

  // 档位按型号收到最近的一档（DeepSeek 没有 medium），并说一句
  const near = await configureChild(P, kid.id, { effort: "medium" });
  assert.equal(near.ok, true);
  if (near.ok) assert.match(near.note, /没有「medium」这一档/);

  // default：模型回到新会话的默认（全局配置），档位回到那个型号的默认档
  const back = await configureChild(P, kn, { model: null, effort: null });
  assert.equal(back.ok, true);
  assert.equal(kid.cfg?.model, "deepseek-flash");
  assert.ok(back.ok && back.effort && back.effort !== "max");

  // 只能管自己开的
  const notMine = await configureChild(OTHER, kn, { effort: "low" });
  assert.match(notMine.ok ? "" : notMine.reason, new RegExp(`找不到你开的子会话「${kn}」`));
  assert.equal(calls.length, 0, "本机子会话不经 bridge");
});

test("本机子会话在跑：先记进配置快照，这一轮照旧、下一轮开跑前按新的重建（running 带回去）", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const run = startRun(kid, "接着做");
  const old = kid.state!;
  old.adapter = scripted(t).next(async function* () {
    await gate;
    yield* say("做完这一轮");
  });
  const r = await configureChild(P, kn, { effort: "max" });
  assert.equal(r.ok, true);
  const s = await configureSession(kid.id, { effort: "max" });
  assert.ok(s.ok && s.running === true && s.applied === "next");
  assert.equal(kid.cfg?.thinking, "max", "快照已换");
  assert.equal(kid.state, old, "这一轮的会话状态不动");
  assert.equal(kid.modelRebindPending, true);
  release();
  await run.done;
  const next = startRun(kid, "下一轮");
  kid.state!.adapter = scripted(t).next(say("ok"));
  await next.done;
  assert.equal(kid.state!.budget.thinking, "max", "下一轮按新档跑");
});

test("bridge 来改这边的会话（/api/family/configure → inboundConfigure）：不看父子关系，id 不对 / 会话不在回原因", async (t) => {
  const s = await startedSession(t);
  const r = await inboundConfigure({ sid: s.id, model: "deepseek-v4-pro" });
  assert.equal(r.ok, true);
  assert.equal(s.cfg?.model, "deepseek-v4-pro");
  assert.equal((await inboundConfigure({ sid: "nope", effort: "low" })).ok, false);
  assert.equal((await inboundConfigure({ sid: "d1d1d1d1-0000-4000-8000-0000000000ff", effort: "low" })).ok, false);
  assert.equal((await inboundConfigure({ sid: s.id })).ok, false, "没有要改的");
});

test("bridge 那边的子会话：换设置、停下都经 bridge（带 from / to / cwd；null 原样带过去 = 回到默认），回复原样转给工具", async () => {
  addLink(AGY, { parent: P, parentTitle: "parent", title: "Agy page", name: "agy-page", kind: "fresh", agent: "agy" });
  answer = (op) => (op === "configure" ? { ok: true, applied: "live", model: "gemini-x", effort: "high", note: "N1" } : op === "stop" ? { ok: true, wasRunning: true } : { ok: true });
  const r = await configureChild(P, "agy-page", { model: null, effort: "high" });
  assert.deepEqual(calls.map((c) => c.op), ["configure"]);
  assert.deepEqual(calls[0].body, { from: P, to: AGY, model: null, effort: "high" });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual([r.agent, r.applied, r.model, r.effort, r.note], ["agy", "live", "gemini-x", "high", "N1"]);
  const st = await stopChild(P, "agy-page");
  assert.deepEqual(calls.at(-1), { op: "stop", body: { from: P, to: AGY } });
  assert.ok(st.ok && st.wasRunning && st.agent === "agy");
  // bridge 不答应：原因照转
  answer = () => ({ ok: false, error: "Antigravity 不认 effort「x」" });
  const no = await configureChild(P, AGY, { effort: "x" });
  assert.match(no.ok ? "" : no.reason, /不认 effort/);
  // 别人的子会话：不发请求
  calls = [];
  assert.equal((await stopChild(OTHER, AGY)).ok, false);
  assert.equal(calls.length, 0);
});

test("工具：ConfigureSession / 普通会话的 StopSession（结果文本给模型看）；工具表、协调者表、延迟族、系统提示里都有", async (t) => {
  const kid = await startedSession(t);
  const kn = kidOf(kid);
  const r = await configureSessionTool.run({ to: kn, model: "deepseek-v4-pro", effort: "default" }, toolCtx(P));
  assert.equal(r.ok, true, text(r));
  assert.match(text(r), /^已把 dimensio 会话「Kid task」改成：模型 [^、]*deepseek-v4-pro[^、]*、推理强度 \w+。它下一轮开跑时生效。/);
  assert.equal(kid.cfg?.model, "deepseek-v4-pro");
  // 只给 to：列出能改什么（不改）
  const none = await configureSessionTool.run({ to: kn }, toolCtx(P));
  assert.equal(none.ok, true);
  assert.match(text(none), /能改的设置（ConfigureSession/);
  // 不相干的会话写名字：这边认不出，交给 bridge 认（bridge 说找不到就照转）
  answer = (op) => (op === "manage" ? { ok: false, error: "找不到会话「kid」", text: "没有改：找不到会话「kid」" } : { ok: true });
  const notMine = await configureSessionTool.run({ to: kn, effort: "low" }, toolCtx(OTHER));
  assert.equal(notMine.ok, false);
  assert.match(text(notMine), /没有改：找不到会话/);
  answer = () => ({ ok: true });

  const idle = await stopChildSessionTool.run({ to: kn }, toolCtx(P));
  assert.match(text(idle), /dimensio 会话「Kid task」现在没在跑，不用停/);
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  let entered = false;
  const run = startRun(kid, "长活");
  kid.state!.adapter = scripted(t).next(async function* () {
    entered = true;
    await gate;
    yield* say("不该跑完");
  });
  // 等它真的进了模型调用再停（开跑前还有检查点等几步 await）
  for (let i = 0; !entered && i < 500; i++) await new Promise((res) => setTimeout(res, 10));
  assert.ok(entered && kid.running);
  const stopped = await stopChildSessionTool.run({ to: kn }, toolCtx(P));
  assert.equal(stopped.ok, true);
  assert.match(text(stopped), /已停下 dimensio 会话「Kid task」这一轮/);
  assert.equal(stopped.outcome, "已停下会话「Kid task」");
  release();
  await run.done;
  assert.equal(kid.running, false);

  // 普通会话的工具表末尾有这三件；协调者保留 ConfigureSession / ManageSession、StopSession 换成讲讨论串的那一版
  const names = [...toolMap().keys()];
  assert.deepEqual(names.slice(-3), ["ConfigureSession", "StopSession", "ManageSession"], "追加在工具表末尾（不动前缀）");
  const coord = coordinatorToolTable(toolMap(), COORDINATOR_SESSION_TOOLS);
  assert.equal(coord.get("ConfigureSession"), configureSessionTool);
  assert.equal(coord.get("StopSession"), stopSessionTool);
  assert.ok(coord.has("ManageSession"));
  assert.ok(DEFERRED_FAMILIES.some((f) => f.includes("StartSession") && f.includes("ConfigureSession") && f.includes("StopSession") && f.includes("ManageSession")));
  assert.match(familyPromptSection(undefined), /use ConfigureSession, to stop its turn use StopSession — no need to stop and restart it; ManageSession shows/);
});
