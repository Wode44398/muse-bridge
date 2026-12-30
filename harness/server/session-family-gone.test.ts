// 会话协作 · 一侧删了会话、另一侧的父子表跟着清：dimensio 的会话删了告诉 bridge（经外发箱，重启不丢），
// bridge 的会话删了由 /api/family/gone 告诉这边。bridge 那一层用假的 familyBridge.call 顶替。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test, { after, afterEach, beforeEach } from "node:test";
import express from "express";
import { attachSession } from "./test-harness/session-fixture.ts";
import { say, scripted } from "./test-harness/scripted-adapter.ts";
import { deleteSession, type Session } from "./session.ts";
import { sessionFilePath } from "./store.ts";
import { registerFamilyRoutes } from "./family-routes.ts";
import { sessionFamilyFile } from "./paths.ts";
import {
  _forceBridge,
  _inbox,
  _outbox,
  _resetFamily,
  familyBridge,
  familyHooks,
  familyLink,
  familyView,
  flushFamily,
  inboundDeliver,
  inboundSpawn,
  inboundState,
  spawnChild,
  startFamily,
} from "./session-family.ts";

const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-family-gone-"));
const saved = ["DIMENSIO_CONFIG_FILE", "BRIDGE_PLUGIN_API", "BRIDGE_PLUGIN_SECRET"].map((k) => [k, process.env[k]] as const);
process.env.DIMENSIO_CONFIG_FILE = path.join(ownRoot, "runtime-config.json");
const app = express();
app.use(express.json());
registerFamilyRoutes(app);
const srv = await new Promise<http.Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const post = async (body: unknown, headers: Record<string, string> = { "x-dimensio-family-call": "1" }) => {
  const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/family/gone`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const realCall = familyBridge.call;
after(() => {
  srv.close();
  for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { fs.rmSync(ownRoot, { recursive: true, force: true }); } catch { /* 留给 test-global 的清扫 */ }
});

const BG = "Background for the child: the overall goal is to verify that deleted sessions leave the family tree.";
const CLAUDE_PARENT = "c1aude00-0000-4000-8000-0000000000aa";
const CLAUDE_KID = "c1aude00-0000-4000-8000-000000000001";
const created: Session[] = [];
let calls: { op: string; body: Record<string, unknown> }[] = [];
let reach: (op: string) => Promise<Record<string, unknown>>;
const gones = () => calls.filter((c) => c.op === "gone").map((c) => c.body);

beforeEach(() => {
  _resetFamily();
  process.env.BRIDGE_PLUGIN_API = "http://127.0.0.1:9";
  process.env.BRIDGE_PLUGIN_SECRET = "FAKE-bridge-secret-for-tests";
  calls = [];
  reach = async (op) => (op === "spawn" ? { ok: true, id: CLAUDE_KID, name: "claude-side", title: "Ask" } : { ok: true });
  familyBridge.call = async (op, body) => {
    const r = await reach(op);
    calls.push({ op, body });
    return r;
  };
});
afterEach(async () => {
  for (const s of created.splice(0)) {
    s.abort?.abort();
    await s.runPromise?.catch(() => {});
    await deleteSession(s.id);
  }
  _forceBridge(false);
  familyHooks.createChild = undefined;
  await flushFamily();
  _resetFamily();
  fs.rmSync(sessionFamilyFile(), { force: true });
  familyBridge.call = realCall;
});

function session(adapter: ReturnType<typeof scripted>): Session {
  const s = attachSession(adapter, fs.mkdtempSync(path.join(ownRoot, "ws-")), {});
  s.state!.ctx.ownerId = s.id;
  created.push(s);
  return s;
}
async function waitFor(cond: () => boolean, what: string, ms = 20_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) assert.fail(`等不到：${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}
/** bridge 那边的 Claude 会话开过来的一个 dimensio 子会话，等它第一轮汇报发完。 */
async function kidOfClaude(t: test.TestContext, a = scripted(t)): Promise<Session> {
  a.next(say("DIM-RESULT"));
  let kid: Session | undefined;
  familyHooks.createChild = () => (kid = session(a));
  const sp = await inboundSpawn({ parent: CLAUDE_PARENT, parentTitle: "Claude parent", title: "Dim task", prompt: "Do it.", background: BG });
  assert.ok(sp.ok, JSON.stringify(sp));
  await waitFor(() => calls.some((c) => c.op === "send") && !kid!.running && !_outbox().length, "子会话第一轮汇报");
  return kid!;
}
async function parentOfClaude(t: test.TestContext): Promise<Session> {
  const p = session(scripted(t));
  const r = await spawnChild(p.id, { agent: "claude", title: "Ask", prompt: "Review it.", background: BG, initiation: "user_asked" } as Parameters<typeof spawnChild>[1]);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(familyLink(CLAUDE_KID)?.agent, "claude");
  return p;
}

test("删 dimensio 会话：父会话或子会话在 bridge 那边的告诉 bridge；只在这边有关系、没有关系的不发", async (t) => {
  const kid = await kidOfClaude(t);
  await deleteSession(kid.id);
  await waitFor(() => gones().length === 1, "作为子会话");
  assert.deepEqual(gones(), [{ id: kid.id }]);
  assert.equal(familyLink(kid.id), null);

  const parent = await parentOfClaude(t);
  await deleteSession(parent.id);
  await waitFor(() => gones().length === 2, "作为父会话");
  assert.deepEqual(gones()[1], { id: parent.id });
  assert.equal(familyLink(CLAUDE_KID), null);

  await deleteSession(session(scripted(t)).id);
  assert.equal(_outbox().length, 0);
  assert.equal(gones().length, 2);
});

test("删会话时 bridge 连不上：通知落盘，重启后重读仍在、接着发", async (t) => {
  const kid = await kidOfClaude(t);
  reach = async () => { throw new Error("连不上"); };
  await deleteSession(kid.id);
  await flushFamily();
  _resetFamily();
  assert.deepEqual(_outbox().map((o) => [o.op, o.body]), [["gone", { id: kid.id }]]);
  assert.equal(familyLink(kid.id), null);
  reach = async () => ({ ok: true });
  startFamily();
  await waitFor(() => gones().length === 1 && !_outbox().length, "重启后补发");
});

test("外发箱：一条状态正在发时又来了同会话的新状态，排在后面的删除通知不被误当成已发", async (t) => {
  const kid = await kidOfClaude(t);
  let release = () => {};
  reach = async (op) => { if (op === "state") await new Promise<void>((r) => { release = r; }); return { ok: true }; };
  // 再起一轮：开工状态卡在路上，期间删掉另一个会话、这一轮又收了工
  const a2 = scripted(t);
  a2.next(say("SECOND"));
  let kid2: Session | undefined;
  familyHooks.createChild = () => (kid2 = session(a2));
  calls = [];
  const sp = await inboundSpawn({ parent: CLAUDE_PARENT, title: "Second", prompt: "Do it.", background: BG });
  t.after(() => release()); // 中途失败也别把发送循环卡在那里
  assert.ok(sp.ok);
  await waitFor(() => _outbox()[0]?.op === "state", "开工状态在发");
  const inFlight = _outbox()[0];
  await deleteSession(kid.id);
  await waitFor(() => !kid2!.running && !_outbox().includes(inFlight), "收工状态顶掉了在发的那条");
  assert.ok(_outbox().some((o) => o.op === "gone"));
  reach = async () => ({ ok: true });
  release();
  await waitFor(() => !_outbox().length, "发完");
  assert.deepEqual(gones(), [{ id: kid.id }]);
});

test("会话记录没删掉（文件被占用）：会话还在，父子关系留着、不告诉 bridge；删成了再清", async (t) => {
  const kid = await kidOfClaude(t);
  const file = sessionFilePath(kid.id)!;
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file, { recursive: true }); // 用一个同名目录顶替：删不掉、也还在
  try {
    assert.equal((await deleteSession(kid.id)).deleted, false);
    assert.equal(familyLink(kid.id)?.parent, CLAUDE_PARENT);
    assert.equal(_outbox().length + gones().length, 0);
  } finally { fs.rmSync(file, { recursive: true, force: true }); }
  // 收尾那次落盘可能正等着这个文件名空出来，目录一撤它就把记录写回来：写回来了就再删一次
  for (let i = 0; i < 20 && familyLink(kid.id); i++) { await deleteSession(kid.id); await new Promise((r) => setTimeout(r, 50)); }
  await waitFor(() => gones().length === 1, "删成了才通知");
  assert.equal(familyLink(kid.id), null);
});

test("/api/family/gone：只认 bridge 自己发的；bridge 那边的子会话从这边的表里摘掉，父会话不再等它", async (t) => {
  const parent = await parentOfClaude(t);
  inboundState({ sid: CLAUDE_KID, working: true });
  assert.deepEqual(familyView().working, [CLAUDE_KID]);
  assert.equal((await post({ id: CLAUDE_KID, agent: "claude" }, {})).status, 403);
  assert.ok(familyLink(CLAUDE_KID), "没带那个头：不动");
  const r = await post({ id: CLAUDE_KID, agent: "claude" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, collabV: 3 });
  assert.equal(familyLink(CLAUDE_KID), null);
  assert.deepEqual(familyView().working, []);
  assert.equal((await post({ id: CLAUDE_KID, agent: "claude" })).body.ok, false, "再来一次：已经不在了");
  assert.equal(gones().length, 0, "bridge 告诉过来的不再发回去");
  assert.equal(parent.running, false);
});

test("/api/family/gone：dimensio 自己的会话一律不认，父子关系与收件箱都不动；写法不对的 id 不认", async (t) => {
  const kid = await kidOfClaude(t);
  const { setPrefs } = await import("./prefs.ts");
  await setPrefs({ "collab.inbound": "hold" });
  try {
    assert.equal((await inboundDeliver({ from: CLAUDE_PARENT, to: kid.id, kind: "message", text: "先放着" })).ok, true);
    const before = _inbox(kid.id).length;
    assert.ok(before > 0);
    for (const id of [kid.id, "constructor", "../bad", "", undefined]) assert.equal((await post({ id, agent: "claude" })).body.ok, false, String(id));
    assert.equal(familyLink(kid.id)?.parent, CLAUDE_PARENT);
    assert.equal(_inbox(kid.id).length, before);
  } finally { await setPrefs({ "collab.inbound": null }); }
});

test("/api/family/gone：删掉的是 bridge 那边的父会话时，这边的子会话留着原来的父子关系，之后的汇报照样送到 bridge（由那边改道给接任的）", async (t) => {
  const a = scripted(t);
  const kid = await kidOfClaude(t, a);
  assert.equal((await post({ id: CLAUDE_PARENT, agent: "claude" })).status, 200);
  assert.equal(familyLink(kid.id)?.parent, CLAUDE_PARENT);
  calls = [];
  a.next(say("AGAIN"));
  assert.equal((await inboundDeliver({ from: CLAUDE_PARENT, to: kid.id, kind: "message", text: "再做一件" })).ok, true);
  await waitFor(() => calls.some((c) => c.op === "send" && c.body.to === CLAUDE_PARENT && /AGAIN/.test(String(c.body.text))), "汇报照样发往 bridge");
});
