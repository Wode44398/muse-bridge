// 速度档的全局配置（2026-12-12，config.fast 布尔 → config.speed 三档）：读旧配置 fast: true 当 Fast、写回只写 speed 并清掉旧字段、
// 补丁只收三个档名。config.ts 在载入时读盘，所以这个文件先把运行配置指到自己的临时文件、再动态载入（不能用静态 import）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-speed-config-"));
const file = path.join(dir, "runtime-config.json");
fs.writeFileSync(file, JSON.stringify({ v: 1, fast: true, access: "workspace" }) + "\n");
const savedFile = process.env.DIMENSIO_CONFIG_FILE;
process.env.DIMENSIO_CONFIG_FILE = file;
test.after(() => {
  process.env.DIMENSIO_CONFIG_FILE = savedFile;
  fs.rmSync(dir, { recursive: true, force: true });
});

const cfg = await import("./config.ts");

test("旧配置只有 fast: true：读成想要 Fast", () => {
  assert.equal(cfg.getConfig().speed, "fast");
  assert.equal("fast" in cfg.getConfig(), false);
});

test("补丁只收 standard / fast / ultrafast", () => {
  assert.equal(cfg.resolveConfig(cfg.getConfig(), { speed: "ultrafast" }).speed, "ultrafast");
  assert.throws(() => cfg.resolveConfig(cfg.getConfig(), { speed: "turbo" as never }), /speed must be/);
  // 同一个补丁里新旧都带：以 speed 为准
  assert.equal(cfg.resolveConfig(cfg.getConfig(), { speed: "ultrafast", fast: false } as never).speed, "ultrafast");
});

test("写回：盘上记 speed，旧的 fast 字段清掉；想要的档换到别的型号也不清", async () => {
  cfg.setConfig({ speed: "ultrafast" });
  await cfg.configWritesSettled();
  const disk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(disk.speed, "ultrafast");
  assert.equal("fast" in disk, false);
  assert.equal(disk.access, "workspace", "别的字段原样留着");
  // 换型号（这家目录里没有速度档的型号）不动记住的档
  const p = cfg.getConfig().provider;
  cfg.setConfig({ model: cfg.getConfig().model, provider: p });
  assert.equal(cfg.getConfig().speed, "ultrafast");
});
