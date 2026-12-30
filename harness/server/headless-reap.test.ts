// 按配置档收进程：用 node 起的替身真跑一遍，只有 --user-data-dir 完整相等的才收——目录名只是前缀相同的是别人的浏览器。
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { reapProfileProcesses, reapProfileProcessesSync, usesProfile } from "./headless.ts";

const WIN = process.platform === "win32";
const root = path.join(os.tmpdir(), `harness reap ${process.pid}`);
const dir = path.join(root, "browser-profile");
const IDLE = "setInterval(()=>{},1000);setTimeout(()=>process.exit(),60000)";

// arg = 命令行里原样的那一段：引号怎么加由用例决定，Node 不再替我们加一遍
function dummy(arg: string): ChildProcess {
  return WIN
    ? spawn(process.execPath, ["-e", `"${IDLE}"`, "--", arg], {
        stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true, argv0: `"${process.execPath}"`,
      })
    : spawn(process.execPath, ["-e", IDLE, "--", arg.replaceAll('"', "")], { stdio: "ignore" });
}
const exited = (c: ChildProcess) => c.exitCode != null || c.signalCode != null;

const reapers: [string, typeof reapProfileProcesses | typeof reapProfileProcessesSync][] = [["异步", reapProfileProcesses]];
if (WIN) reapers.push(["同步", reapProfileProcessesSync]);
for (const [name, reap] of reapers) {
  test(`只收配置档目录完整相等的（${name}）`, { timeout: 60_000 }, async () => {
    const hit = [dummy(`"--user-data-dir=${dir}"`), dummy(`--user-data-dir="${dir}${path.sep}"`)];
    const miss = [
      dummy(`"--user-data-dir=${dir}-2"`),
      dummy(`"--user-data-dir=${path.join(dir, "x")}"`),
      dummy(`"--user-data-dir=${root}"`),
      dummy(`"--other=${dir}"`),
    ];
    const gone = hit.map((c) => new Promise((r) => c.once("exit", r)));
    try {
      await Promise.all([...hit, ...miss].map((c) => new Promise((r) => c.once("spawn", r))));
      assert.equal(await reap(dir, process.execPath), hit.length);
      await Promise.all(gone);
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(miss.map(exited), miss.map(() => false), "目录只是像，不能收");
    } finally {
      for (const c of [...hit, ...miss]) c.kill("SIGKILL");
    }
  });
}

test("目录说不清就什么都不收", async () => {
  for (const d of ["", "browser-profile", path.parse(process.cwd()).root]) {
    assert.equal(await reapProfileProcesses(d, process.execPath), 0);
    assert.equal(reapProfileProcessesSync(d, process.execPath), 0);
  }
});

test("没有引号的命令行：目录后面必须是结尾、下一个参数或起始页", () => {
  const d = "/data/a b/profile";
  const line = (rest: string) => `/opt/chrome --headless=new --user-data-dir=${d}${rest}`;
  for (const ok of ["", " ", "/", " --x", " about:blank", "/ https://example.com"]) assert.equal(usesProfile(line(ok), d), true, ok);
  for (const no of ["-2", "/sub", " 2 --x", "2"]) assert.equal(usesProfile(line(no), d), false, no);
  assert.equal(usesProfile(`/opt/chrome --user-data-dir=${d} --user-data-dir=/other`, d), false, "重复给出时以最后一个为准");
  assert.equal(usesProfile("/opt/chrome", d), false);
});
