// 本机模型搬进 bridge 插件（2026-12-04）：上次的选择（runtime-config.json）里存着旧的 local/<型号>。bridge 启动时先把
// plugin-providers.json 写成空表（插件还没起来），dimensio 这时读配置认不出——同模型中心的服务一样记成待认领，插件一出现
// 就换成那张卡（旧 id 按别名认、档位照旧本机口径），之后写盘时 local 的旧偏好被换掉；没有插件时点名 local 报那一句。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LOCAL_PLUGIN_ID, writeLocalPlugin } from "./test-harness/local-plugin.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-legacy-config-"));
const savedDir = process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR;
process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR = dir;
const pluginFile = path.join(dir, "plugin-providers.json");
fs.writeFileSync(pluginFile, JSON.stringify({ v: 2, providers: [] }) + "\n");

const choiceFile = process.env.DIMENSIO_CONFIG_FILE!;
fs.writeFileSync(
  choiceFile,
  JSON.stringify({ v: 1, provider: "local", model: "strata-orca", thinking: "high", permissionMode: "auto", models: { local: { model: "strata-orca", thinking: "high" } } }),
);

const { getConfig, setConfig, resolveConfig, configWritesSettled } = await import("./config.ts");
const { setCustomSecretsForTests } = await import("./custom-providers.ts");
const { LEGACY_LOCAL_MESSAGE } = await import("./legacy-local.ts");
setCustomSecretsForTests({ readSecrets: () => ({}), writeSecrets: () => {} });

test.after(() => {
  process.env.DIMENSIO_CUSTOM_PROVIDERS_DIR = savedDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

test("插件还没起来：先用兜底厂商，盘上那份 local 的选择原样留着；点名 local 报那一句", async () => {
  assert.notEqual(getConfig().provider, "local");
  assert.throws(() => resolveConfig(getConfig(), { provider: "local" as never, model: "qwen3.8-27b" }), (e: Error) => e.message === LEGACY_LOCAL_MESSAGE);
  setConfig({ permissionMode: "plan" });
  await configWritesSettled();
  const disk = JSON.parse(fs.readFileSync(choiceFile, "utf8"));
  assert.deepEqual([disk.provider, disk.model, disk.thinking], ["local", "strata-orca", "high"]);
  assert.equal(disk.models.local?.model, "strata-orca", "还没认领的旧偏好也得留着");
});

test("插件一出现：换成那张卡上的 strata-flash-iq3s，旧的 high 照本机口径落到 xhigh", async () => {
  writeLocalPlugin(dir);
  const c = getConfig();
  assert.deepEqual([c.provider, c.model, c.thinking], [LOCAL_PLUGIN_ID, "strata-flash-iq3s", "xhigh"]);
  assert.equal(c.permissionMode, "plan", "期间改过的其它设置不丢");
  // 下一次写盘：local 的旧偏好换成那张卡的
  setConfig({ permissionMode: "auto" });
  await configWritesSettled();
  const disk = JSON.parse(fs.readFileSync(choiceFile, "utf8"));
  assert.equal(disk.provider, LOCAL_PLUGIN_ID);
  assert.equal(disk.models.local, undefined);
  assert.equal(disk.models[LOCAL_PLUGIN_ID]?.model, "strata-flash-iq3s");
});

test("设置 / 新会话快照点名 local（旧前端、评测脚本）：换成插件那张卡，旧 id 按别名认，地址不收", () => {
  const r = resolveConfig(getConfig(), { provider: "local" as never, model: "strata-orca", thinking: "max", baseUrl: "http://127.0.0.1:8081/v1" });
  assert.deepEqual([r.provider, r.model, r.thinking], [LOCAL_PLUGIN_ID, "strata-flash-iq3s", "xhigh"]);
  assert.notEqual(r.baseUrl, "http://127.0.0.1:8081/v1");
  const q = resolveConfig(getConfig(), { provider: "local" as never });
  assert.equal(q.provider, LOCAL_PLUGIN_ID);
});
