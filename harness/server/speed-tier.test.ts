// 速度档（Standard / Fast / Ultrafast，2026-12-12）：规则、目录透传、OpenAI 协议的型号后缀、子 agent 按自己的型号判。
// 官方 Claude 的 Fast（speed:"fast" + beta 头）在 fast-mode.test.ts；配置读写在 speed-tier-config.test.ts。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { effectiveSpeed, normSpeed, speedModelId, tiersOf } from "./speed-tier.ts";
import { modelSpeeds, modelSpec, providerSpec } from "./catalog.ts";
import { createAdapter } from "./providers/registry.ts";
import { setCustomSecretsForTests } from "./custom-providers.ts";
import type { Turn } from "./agent/turn.ts";

// 这个文件自己的自定义服务目录（不碰别的测试文件共用的那份）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-speed-tier-"));
const savedDir = process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR;
process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR = dir;
setCustomSecretsForTests({ readSecrets: () => ({}), writeSecrets: () => {} });
test.after(() => {
  process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR = savedDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

// bridge 模型中心发布的官方 OpenAI 服务（地址是本机网关，上游 api.openai.com）：型号规格带 speeds
const OPENAI = "custom-5eed0a01";
const ANTH = "custom-5eed0a02";
const spec = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id, enabled: true, kind: "chat", contextWindow: 400_000, maxOutput: 128_000, vision: true, ...extra });
function writePlugin() {
  const f = path.join(dir, "plugin-providers.json");
  fs.writeFileSync(
    f,
    JSON.stringify({
      v: 2,
      providers: [
        {
          id: OPENAI,
          name: "OpenAI",
          baseUrl: "http://127.0.0.1:9/gw/openai",
          protocol: "openai",
          authStyle: "bearer",
          headers: [],
          upstream: "api.openai.com",
          models: ["gpt-6.2-astra", "gpt-6.3-astra", "gpt-6.3-astra-healthcare", "gpt-odd"],
          modelSpecs: [
            spec("gpt-6.2-astra", { speeds: ["fast", "ultrafast"] }),
            spec("gpt-6.3-astra", { speeds: ["fast"] }),
            spec("gpt-6.3-astra-healthcare"),
            // 坏值丢掉：只收 fast / ultrafast，按档序排、去重
            spec("gpt-odd", { speeds: ["ultrafast", "turbo", "fast", "fast"] }),
          ],
          defaultModel: "gpt-6.3-astra",
          createdAt: 0,
          plugin: { id: "model-hub", name: "模型中心" },
          apiKey: "FAKE-hub-key",
        },
        {
          // 别的协议带了 speeds 也不认（网关只在 OpenAI 那条路上认后缀）
          id: ANTH,
          name: "Anthropic API",
          baseUrl: "http://127.0.0.1:9/gw/anthropic",
          protocol: "anthropic",
          authStyle: "x-api-key",
          headers: [],
          upstream: "api.anthropic.com",
          models: ["claude-opus-5-5", "claude-sonnet-5-5"],
          modelSpecs: [spec("claude-opus-5-5", { speeds: ["fast", "ultrafast"] }), spec("claude-sonnet-5-5")],
          defaultModel: "claude-opus-5-5",
          createdAt: 0,
          plugin: { id: "model-hub", name: "模型中心" },
          apiKey: "FAKE-hub-key",
        },
      ],
    }),
  );
  // mtime 精度不够时同一毫秒写两次会被缓存挡住：手动推后
  const t = new Date(Date.now() + Math.floor(Math.random() * 100_000));
  fs.utimesSync(f, t, t);
}
test.beforeEach(writePlugin);

test("规则：往下就近、没有速度档就是 Standard；旧的 fast: true 读成 Fast；只有生效档不是 Standard 才拼后缀", () => {
  assert.deepEqual(tiersOf([]), []);
  assert.deepEqual(tiersOf(["fast"]), ["standard", "fast"]);
  assert.deepEqual(tiersOf(["ultrafast", "fast"]), ["standard", "fast", "ultrafast"]);
  assert.equal(effectiveSpeed("ultrafast", ["fast"]), "fast");
  assert.equal(effectiveSpeed("ultrafast", ["fast", "ultrafast"]), "ultrafast");
  assert.equal(effectiveSpeed("fast", ["fast", "ultrafast"]), "fast");
  assert.equal(effectiveSpeed("fast", []), "standard");
  assert.equal(effectiveSpeed("ultrafast", undefined), "standard");
  assert.equal(normSpeed("ultrafast"), "ultrafast");
  assert.equal(normSpeed(undefined, true), "fast");
  assert.equal(normSpeed("turbo"), "standard");
  assert.equal(speedModelId("gpt-6.2-astra", "ultrafast"), "gpt-6.2-astra@ultrafast");
  assert.equal(speedModelId("gpt-6.2-astra", "standard"), "gpt-6.2-astra");
});

test("目录：模型中心给的 speeds 原样进型号规格（只认 OpenAI 协议）；官方 Claude 的 fast 型号当成只有 Fast", () => {
  const speedsOf = (p: string) => (providerSpec(p as never).models as { id: string; speeds?: string[] }[]).map((m) => [m.id, m.speeds ?? null]);
  assert.deepEqual(speedsOf(OPENAI), [
    ["gpt-6.2-astra", ["fast", "ultrafast"]],
    ["gpt-6.3-astra", ["fast"]],
    ["gpt-6.3-astra-healthcare", null],
    ["gpt-odd", ["fast", "ultrafast"]],
  ]);
  assert.deepEqual(speedsOf(ANTH), [["claude-opus-5-5", null], ["claude-sonnet-5-5", null]], "Anthropic 协议不出 speeds");
  // 能选的档：模型中心的看 speeds；官方 Claude（内置目录、模型中心接的官方 Anthropic）看 fast 表
  assert.deepEqual(modelSpeeds(OPENAI as never, "gpt-6.2-astra"), ["fast", "ultrafast"]);
  assert.deepEqual(modelSpeeds("anthropic", "claude-opus-5-5"), ["fast"]);
  assert.deepEqual(modelSpeeds(ANTH as never, "claude-opus-5-5"), ["fast"]);
  assert.deepEqual(modelSpeeds("anthropic", "claude-sonnet-5-5"), []);
  assert.deepEqual(modelSpeeds(OPENAI as never, "gpt-6.3-astra-healthcare"), []);
  assert.deepEqual(modelSpeeds(OPENAI as never, "not-in-catalog"), []);
  assert.equal(modelSpec("anthropic", "claude-opus-5-5")?.speeds, undefined, "内置目录不改形状：官方 Claude 仍只标 fast");
});

// 截下适配器发出去的请求（不出网）
async function sent(cfg: Parameters<typeof createAdapter>[0]) {
  const original = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response("stub", { status: 599 });
  }) as typeof fetch;
  try {
    const a = createAdapter(cfg);
    const turn: Turn = { system: "s", messages: [{ role: "user", content: [{ t: "text", text: "hi" }] }], tools: [], budget: { maxOutputTokens: 1000, thinking: "off" } };
    for await (const _ of a.stream(turn)) {
      /* drain */
    }
  } finally {
    globalThis.fetch = original;
  }
  return bodies;
}
const modelSent = async (model: string, speed?: "standard" | "fast" | "ultrafast", role?: "sub") =>
  (await sent({ provider: OPENAI as never, model, apiKey: "FAKE-hub-key", ...(speed ? { speed: () => speed } : {}), ...(role ? { role } : {}) }))[0]?.model;

test("OpenAI 协议：生效档拼在型号名后面发给网关；没有速度档 / Standard / 没给设置都发原名", async () => {
  assert.equal(await modelSent("gpt-6.2-astra", "ultrafast"), "gpt-6.2-astra@ultrafast");
  assert.equal(await modelSent("gpt-6.2-astra", "fast"), "gpt-6.2-astra@fast");
  assert.equal(await modelSent("gpt-6.3-astra", "ultrafast"), "gpt-6.3-astra@fast", "只有 Fast 的型号：想要 Ultrafast 按 Fast 发");
  assert.equal(await modelSent("gpt-6.3-astra", "standard"), "gpt-6.3-astra");
  assert.equal(await modelSent("gpt-6.3-astra-healthcare", "ultrafast"), "gpt-6.3-astra-healthcare", "没有速度档：不发");
  assert.equal(await modelSent("gpt-6.3-astra"), "gpt-6.3-astra");
});

test("子 agent 换了型号：按那个型号自己的 speeds 判（同一份想要的档）", async () => {
  assert.equal(await modelSent("gpt-6.2-astra", "ultrafast", "sub"), "gpt-6.2-astra@ultrafast");
  assert.equal(await modelSent("gpt-6.3-astra", "ultrafast", "sub"), "gpt-6.3-astra@fast");
  assert.equal(await modelSent("gpt-6.3-astra-healthcare", "ultrafast", "sub"), "gpt-6.3-astra-healthcare");
});

test("设置现读：同一个适配器，换档后下一次请求就按新档发", async () => {
  let want: "standard" | "fast" | "ultrafast" = "ultrafast";
  const original = globalThis.fetch;
  const models: string[] = [];
  globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    models.push(JSON.parse(String(init?.body ?? "{}")).model);
    return new Response("stub", { status: 599 });
  }) as typeof fetch;
  try {
    const a = createAdapter({ provider: OPENAI as never, model: "gpt-6.2-astra", apiKey: "FAKE-hub-key", speed: () => want });
    const turn: Turn = { system: "s", messages: [{ role: "user", content: [{ t: "text", text: "hi" }] }], tools: [], budget: { maxOutputTokens: 1000, thinking: "off" } };
    for await (const _ of a.stream(turn)) void _;
    want = "standard";
    for await (const _ of a.stream(turn)) void _;
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(models[0], "gpt-6.2-astra@ultrafast");
  assert.equal(models.at(-1), "gpt-6.2-astra");
});

test("Anthropic 协议的模型中心服务：不拼后缀，官方 Opus 照旧 speed:\"fast\"", async () => {
  const [body] = await sent({ provider: ANTH as never, model: "claude-opus-5-5", apiKey: "FAKE-hub-key", speed: () => "ultrafast" });
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.speed, "fast");
});
