// 成员实例上他自己填的 Key（多用户 bridge 的成员，DIMENSIO_TENANT=1）：
//   · 服主停用「成员使用自己的 API Key」：Key 取不出来、已经开着的会话下一次请求就停、菜单里不列、只剩看和删；重新启用原样恢复。
//     服务器提供的不受影响；开关只有 bridge 自己推得进来。
//   · 每笔用量记明花的是谁的。
//   · 他自己填的地址：检查时是公网、连接那一刻变成内网的，照样连不上。
// Key 走假的存储，上游是本地 HTTP 桩。
import assert from "node:assert/strict";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { providerSpec } from "./catalog.ts";
import { hasKey, resolveKey, setConfig, setProviderKey } from "./config.ts";
import { addCustomProvider, customProviderKey, fetchModels, draftConn, ownCredential, setCustomSecretsForTests } from "./custom-providers.ts";
import { registerFamilyRoutes } from "./family-routes.ts";
import { createAdapter } from "./providers/registry.ts";
import { registerSettingsRoutes } from "./routes/settings.ts";
import { ownKeysClosed, setOwnKeysOpen } from "./tenant.ts";
import { addUsage, sanitizeLedger, type UsageLedger } from "./usage-ledger.ts";
import type { Turn } from "./agent/turn.ts";

const saved = { ...process.env };
process.env.DIMENSIO_TENANT = "1";
process.env.DIMENSIO_TENANT_PRIVATE_ENDPOINTS = "1"; // 桩在本机；要看把关的那条自己收紧
setCustomSecretsForTests({ readSecrets: () => ({}), writeSecrets: () => {} });

const hits: string[] = [];
const upstream = http.createServer((req, res) => {
  hits.push(String(req.headers.authorization ?? ""));
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const port = (upstream.address() as AddressInfo).port;

const app = express();
app.use(express.json());
registerSettingsRoutes(app);
registerFamilyRoutes(app);
const srv = await new Promise<http.Server>((r) => {
  const s = app.listen(0, "127.0.0.1", () => r(s));
});
const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}${p}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: (await res.json()) as any };
};
test.after(() => {
  for (const k of ["DIMENSIO_TENANT", "DIMENSIO_TENANT_PRIVATE_ENDPOINTS", "DIMENSIO_OWN_KEYS"]) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  upstream.close();
  srv.close();
});

const model = { id: "chat-1", enabled: true, kind: "chat" };
async function drain(adapter: ReturnType<typeof createAdapter>) {
  const turn: Turn = { system: "s", messages: [{ role: "user", content: [{ t: "text", text: "hi" }] }], tools: [], budget: { maxOutputTokens: 100, thinking: "off" } };
  const out: any[] = [];
  for await (const ev of adapter.stream(turn)) out.push(ev);
  return out;
}
// 保存时会真发一条验 Key，不算进后面数的请求里
const add = async (name: string, host = `127.0.0.1:${port}`) => {
  const { provider } = await addCustomProvider({ name, baseUrl: `http://${host}/v1`, apiKey: "sk-FAKE-mine", models: [model] });
  hits.length = 0;
  return provider;
};

test("服主停用：自己的 Key 取不出来，开着的会话下一次请求就停；不列进菜单，只剩看和删；重新启用恢复", async () => {
  const mine = await add("我的");
  setProviderKey("kimi", "sk-FAKE-kimi");
  const live = createAdapter({ provider: mine.id as any, apiKey: customProviderKey(mine.id)!, model: "chat-1" });
  await drain(live);
  assert.deepEqual(hits.splice(0), ["Bearer sk-FAKE-mine"]);

  // 浏览器经反代进来的请求没有那个头：成员自己打不开也关不掉
  assert.equal((await call("POST", "/api/family/own-keys", { open: false })).status, 403);
  assert.equal(ownKeysClosed(), false);
  assert.equal((await call("POST", "/api/family/own-keys", { open: false }, { "x-dimensio-family-call": "1" })).status, 200);

  assert.equal(customProviderKey(mine.id), undefined);
  assert.equal(resolveKey("kimi"), undefined);
  assert.equal(hasKey("kimi"), false);
  assert.equal(providerSpec(mine.id).custom?.hidden, true);
  await assert.rejects(() => drain(live), /管理员已停用成员自己的 API Key/);
  assert.deepEqual(hits, []);
  assert.throws(() => setProviderKey("kimi", "sk-FAKE-new"), /已停用/);
  assert.throws(() => setConfig({ provider: "kimi", apiKey: "sk-FAKE-new" } as any), /已停用/);
  for (const p of ["", "/models", "/detect", "/probe", "/test", "/guess", `/${mine.id}`]) {
    const r = await call("POST", "/api/custom-providers" + p, { draft: { id: mine.id } });
    assert.deepEqual([r.status, r.body.error], [403, "管理员已停用成员自己的 API Key"], p);
  }
  const view = await call("GET", "/api/custom-providers/" + mine.id);
  assert.deepEqual([view.status, view.body.hasKey, view.body.keyTail, JSON.stringify(view.body).includes("sk-FAKE")], [200, true, "mine", false]);

  setOwnKeysOpen(true);
  assert.equal(customProviderKey(mine.id), "sk-FAKE-mine");
  assert.equal(resolveKey("kimi"), "sk-FAKE-kimi");
  assert.equal(providerSpec(mine.id).custom?.hidden, undefined);
  await drain(live);
  assert.deepEqual(hits.splice(0), ["Bearer sk-FAKE-mine"]);

  setOwnKeysOpen(false);
  assert.equal((await call("POST", `/api/custom-providers/${mine.id}/delete`)).status, 200, "停用期间能删");
  setOwnKeysOpen(true);
});

test("用服务器配的那把 Key 的会话不受停用影响", async () => {
  const live = createAdapter({ provider: "openai" as any, apiKey: "sk-FAKE-server", model: "deepseek-v4-pro", baseUrl: `http://127.0.0.1:${port}/v1` });
  setOwnKeysOpen(false);
  try {
    await drain(live);
    assert.deepEqual(hits.splice(0), ["Bearer sk-FAKE-server"]);
  } finally {
    setOwnKeysOpen(true);
  }
});

test("用量分来源：同一家先用服务器的、后来换成自己的，记成两行；读回来还在", async () => {
  const mine = await add("记账");
  assert.deepEqual([ownCredential(mine.id), ownCredential("anthropic"), ownCredential("kimi")], [true, false, true]);
  // 看这次请求真带的是哪把，不看存没存过：先用服务器的建好、后来才填自己的，和停用以后退回服务器的，都算服务器的
  const own = (apiKey: string) => createAdapter({ provider: "kimi" as any, apiKey, model: "k3", baseUrl: `http://127.0.0.1:${port}/v1` }).own;
  assert.deepEqual([own("sk-FAKE-kimi"), own("sk-FAKE-server"), createAdapter({ provider: mine.id, apiKey: "sk-FAKE-mine", model: "chat-1" } as any).own], [true, undefined, true]);
  const ledger: UsageLedger = {};
  const row = { provider: "kimi", model: "k3", task: "main" as const, input: 10, output: 2, cacheRead: 0, cacheWrite: 0 };
  addUsage(ledger, { ...row, src: "shared" });
  addUsage(ledger, { ...row, src: "own" });
  addUsage(ledger, row);
  assert.deepEqual(Object.values(sanitizeLedger(JSON.parse(JSON.stringify(ledger)))).map((r) => [r.src, r.calls]), [["shared", 1], ["own", 1], [undefined, 1]]);
});

test("自己填的地址：检查时是公网、连接时变成内网，照样连不上；识别、测试那几个请求同样", async () => {
  const mine = await add("换址", `rebind.example:${port}`);
  delete process.env.DIMENSIO_TENANT_PRIVATE_ENDPOINTS;
  const was = { promise: dnsPromises.lookup, cb: dns.lookup };
  // 先查的那一次（dns/promises）给公网地址，真连时（dns.lookup）给本机
  (dnsPromises as any).lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  (dns as any).lookup = (_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }]);
  syncBuiltinESMExports();
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) delete process.env[k];
  try {
    await assert.rejects(() => drain(createAdapter({ provider: mine.id as any, apiKey: "sk-FAKE-mine", model: "chat-1" })), (e: any) => /EPRIVATEADDR/.test(String(e?.cause?.code)));
    await assert.rejects(() => fetchModels(draftConn({ id: mine.id }).conn, "sk-FAKE-mine"), /EPRIVATEADDR|无法连接/);
    assert.deepEqual(hits, [], "一个请求都没到内网");
  } finally {
    (dnsPromises as any).lookup = was.promise;
    (dns as any).lookup = was.cb;
    syncBuiltinESMExports();
    process.env.DIMENSIO_TENANT_PRIVATE_ENDPOINTS = "1";
  }
});
