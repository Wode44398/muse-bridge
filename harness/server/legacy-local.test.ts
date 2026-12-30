// 本机模型搬进 bridge 插件（2026-12-04）：dimensio 不再内置 local 这一家，插件登记的服务带 takeover:"local"、型号带
// local / loaded / aliases（plugin-providers.json）。这里锁住：旧会话的 local/<型号> 接到插件服务上（id、再别名、再默认型号）、
// 没有插件接管时报那一句、规格透传、插件服务的请求头、按插件的档位表发思考参数。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LOCAL_PLUGIN_ID, LOCAL_PLUGIN_MODELS, writeLocalPlugin } from "./test-harness/local-plugin.ts";
import { isLegacyLocal, LEGACY_LOCAL_MESSAGE, legacyThinking, resolveLegacyProvider, takeoverProvider } from "./legacy-local.ts";
import { allProviders, canonicalModelId, CATALOG, modelSpec, providerSpec } from "./catalog.ts";
import { createAdapter } from "./providers/registry.ts";
import { migrateLegacyLocal, buildState } from "./session/build-state.ts";
import { setCustomSecretsForTests } from "./custom-providers.ts";
import type { PersistedConfig } from "./store.ts";
import type { Turn } from "./agent/turn.ts";

// 这个文件自己的自定义服务目录（不碰别的测试文件共用的那份）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-legacy-local-"));
const saved = process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR;
process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR = dir;
setCustomSecretsForTests({ readSecrets: () => ({}), writeSecrets: () => {} });
test.after(() => {
  process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});
const noPlugin = () => fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify({ v: 2, providers: [] }) + "\n");
test.beforeEach(() => writeLocalPlugin(dir));

const cfgOf = (model: string, thinking: PersistedConfig["thinking"] = "medium"): PersistedConfig =>
  ({ provider: "local", model, baseUrl: "http://127.0.0.1:8081/v1", thinking, permissionMode: "auto", workspace: dir, access: "workspace" }) as unknown as PersistedConfig;

test("内置目录里没有本机这一家了；插件那张卡在目录里，带 takeover", () => {
  assert.equal(CATALOG.some((p) => (p.id as string) === "local"), false);
  assert.equal(takeoverProvider()?.id, LOCAL_PLUGIN_ID);
  assert.ok(allProviders().some((p) => p.id === LOCAL_PLUGIN_ID));
});

test("旧会话 local/strata-orca → 插件服务的 strata-flash-iq3s；local/qwen3.8-27b → 同名型号；认不出的型号 → 默认型号", () => {
  assert.deepEqual(resolveLegacyProvider("local", "strata-orca"), { provider: LOCAL_PLUGIN_ID, model: "strata-flash-iq3s" });
  assert.deepEqual(resolveLegacyProvider("local", "qwen3.8-27b"), { provider: LOCAL_PLUGIN_ID, model: "qwen3.8-27b" });
  assert.deepEqual(resolveLegacyProvider("local", "strata-orca-iq3xxs"), { provider: LOCAL_PLUGIN_ID, model: "strata-orca-iq3xxs" });
  assert.deepEqual(resolveLegacyProvider("local", "gone-model"), { provider: LOCAL_PLUGIN_ID, model: "qwen3.8-27b" });
  // 不是 local 的原样
  assert.deepEqual(resolveLegacyProvider("kimi", "k3"), { provider: "kimi", model: "k3" });
});

test("没有插件接管：原样返回，modelSpec 查不到；插件服务没带 takeover 也不算接管", () => {
  noPlugin();
  assert.deepEqual(resolveLegacyProvider("local", "strata-orca"), { provider: "local", model: "strata-orca" });
  assert.equal(modelSpec("local" as never, "qwen3.8-27b"), undefined);
  writeLocalPlugin(dir, { takeover: false });
  assert.equal(takeoverProvider(), undefined);
  assert.ok(isLegacyLocal(resolveLegacyProvider("local", "qwen3.8-27b").provider));
});

test("规格透传：local / loaded / aliases 进 ModelSpec；旧 id 与旧厂商都查得到那一条（档位、上下文、菜单显示）", () => {
  const iq3s = modelSpec(LOCAL_PLUGIN_ID, "strata-flash-iq3s")!;
  assert.deepEqual([iq3s.local, iq3s.loaded, iq3s.aliases], [true, false, ["strata-orca"]]);
  assert.deepEqual(iq3s.efforts, ["off", "low", "medium", "xhigh"]);
  assert.equal(iq3s.defaultEffort, "medium");
  assert.equal(iq3s.ctx, 131_072);
  assert.equal(modelSpec(LOCAL_PLUGIN_ID, "qwen3.8-27b")!.loaded, true);
  // 旧 id 按别名查到同一条
  assert.equal(modelSpec(LOCAL_PLUGIN_ID, "strata-orca")?.id, "strata-flash-iq3s");
  assert.equal(canonicalModelId(LOCAL_PLUGIN_ID, "strata-orca"), "strata-flash-iq3s");
  // 旧厂商 local：providerSpec / modelSpec 都换到插件那张卡
  assert.equal(providerSpec("local" as never).id, LOCAL_PLUGIN_ID);
  assert.equal(modelSpec("local" as never, "strata-orca")?.id, "strata-flash-iq3s");
  assert.equal(canonicalModelId("local" as never, "strata-orca"), "strata-flash-iq3s");
  // 共用型号表把 qwen3.8-27b 认成百炼的 Qwen3.8（1M、顶层参数）：插件给全了，按插件的来
  assert.equal(modelSpec(LOCAL_PLUGIN_ID, "qwen3.8-27b")!.ctx, 131_072);
  assert.equal(modelSpec(LOCAL_PLUGIN_ID, "qwen3.8-27b")!.image, true);
  assert.equal(modelSpec(LOCAL_PLUGIN_ID, "qwen3.8-27b")!.video, undefined, "插件没写视频：不当它能收 video_url（百炼的 Qwen3.8 能，llama.cpp 不能）");
  assert.equal(modelSpec(LOCAL_PLUGIN_ID, "qwen3.8-27b")!.audio, undefined);
});

test("旧本机的档位口径：high / max 在有 xhigh 的插件型号上给 xhigh，别的原样", () => {
  const efforts = modelSpec(LOCAL_PLUGIN_ID, "qwen3.8-27b")!.efforts;
  assert.equal(legacyThinking("high", efforts), "xhigh");
  assert.equal(legacyThinking("max", efforts), "xhigh");
  assert.equal(legacyThinking("medium", efforts), "medium");
  assert.equal(legacyThinking("high", ["off", "low", "medium", "high"]), "high");
});

test("会话恢复 / 发消息：buildState 把 session.cfg 改写成插件那张卡（下次落盘即迁移），旧地址去掉，档位照旧本机口径", (t) => {
  t.mock.method(console, "log", () => {});
  const cfg = cfgOf("strata-orca", "high");
  const state = buildState(cfg);
  assert.deepEqual([cfg.provider, cfg.model, cfg.thinking], [LOCAL_PLUGIN_ID, "strata-flash-iq3s", "xhigh"]);
  assert.equal(cfg.baseUrl, undefined);
  assert.equal(state.adapter.id, LOCAL_PLUGIN_ID);
  assert.equal(state.adapter.model, "strata-flash-iq3s");
  assert.equal(state.adapter.capabilities.local, true, "主循环据此改等待口径");
  // 再迁移一次是空操作
  migrateLegacyLocal(cfg);
  assert.equal(cfg.provider, LOCAL_PLUGIN_ID);
});

test("没有插件接管时旧会话发消息：报那一句，会话配置不动", () => {
  noPlugin();
  const cfg = cfgOf("qwen3.8-27b");
  assert.throws(() => buildState(cfg), (e: Error) => e.message === LEGACY_LOCAL_MESSAGE);
  assert.equal(cfg.provider, "local");
  assert.equal(LEGACY_LOCAL_MESSAGE, "本机模型已改为插件。请在「设置 › 管理插件（旧版为『扩展 › 功能扩展』）」中安装并启用「本机模型」后重试。");
});

// 截下适配器发出去的请求（不出网）
async function sent(cfg: Parameters<typeof createAdapter>[0], thinking: Turn["budget"]["thinking"] = "medium") {
  const original = globalThis.fetch;
  let headers: Record<string, string> = {};
  let body: any = null;
  let url = "";
  globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
    url = String(u);
    headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    body = JSON.parse(String(init?.body ?? "{}"));
    return new Response("stub", { status: 599 });
  }) as typeof fetch;
  try {
    const a = createAdapter(cfg);
    const turn: Turn = { system: "s", messages: [{ role: "user", content: [{ t: "text", text: "hi" }] }], tools: [], budget: { maxOutputTokens: 1000, thinking } };
    for await (const _ of a.stream(turn)) { /* drain */ }
  } finally {
    globalThis.fetch = original;
  }
  return { headers, body, url };
}

test("请求头：插件提供的服务带 x-bridge-agent: dimensio，子 agent 另带 x-bridge-role: sub；档位按插件的档位表写进 chat_template_kwargs", async () => {
  writeLocalPlugin(dir, { baseUrl: "http://127.0.0.1:9/v1" });
  const main = await sent({ provider: LOCAL_PLUGIN_ID, model: "qwen3.8-27b", apiKey: "FAKE-local-models-key" }, "medium");
  assert.equal(main.url, "http://127.0.0.1:9/v1/chat/completions");
  assert.equal(main.headers["x-bridge-agent"], "dimensio");
  assert.equal(main.headers["x-bridge-role"], undefined);
  assert.equal(main.headers.authorization, "Bearer FAKE-local-models-key");
  assert.deepEqual(main.body.chat_template_kwargs, { reasoning_effort: "medium" });
  assert.equal("reasoning_effort" in main.body, false, "不走百炼的顶层写法");
  const off = await sent({ provider: LOCAL_PLUGIN_ID, model: "qwen3.8-27b", apiKey: "FAKE-local-models-key" }, "off");
  assert.deepEqual(off.body.chat_template_kwargs, { enable_thinking: false });
  const sub = await sent({ provider: LOCAL_PLUGIN_ID, model: "strata-flash-iq3s", apiKey: "FAKE-local-models-key", role: "sub" });
  assert.equal(sub.headers["x-bridge-agent"], "dimensio");
  assert.equal(sub.headers["x-bridge-role"], "sub");
});

test("请求头：用户自己加的服务（不是插件提供的）不带 x-bridge-agent", async () => {
  noPlugin();
  fs.writeFileSync(
    path.join(dir, "providers.json"),
    JSON.stringify({ v: 2, providers: [{ id: "custom-0000aaaa", name: "自己的", baseUrl: "http://127.0.0.1:9/v1", protocol: "openai", authStyle: "none", models: ["m"], modelSpecs: [{ id: "m", label: "m", enabled: true, kind: "chat" }], defaultModel: "m", createdAt: 1 }] }),
  );
  try {
    const own = await sent({ provider: "custom-0000aaaa", model: "m", apiKey: "none" });
    assert.equal(own.headers["x-bridge-agent"], undefined);
  } finally {
    fs.rmSync(path.join(dir, "providers.json"), { force: true });
  }
});

test("插件说 loaded:false 的本机型号规格里照样在（菜单与旧会话查得到），只是子 agent 阶梯跳过", () => {
  writeLocalPlugin(dir, { models: LOCAL_PLUGIN_MODELS.map((m) => ({ ...m, loaded: false })) });
  const spec = providerSpec(LOCAL_PLUGIN_ID);
  assert.deepEqual(spec.models.map((m) => [m.id, m.loaded]), LOCAL_PLUGIN_MODELS.map((m) => [m.id, false]));
});
