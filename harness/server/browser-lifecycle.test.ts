// S8（#54）+ #64：真起本机的 Chrome / Edge。
//
// 修前：共享浏览器以 --no-sandbox 启动（整棵进程树都没有 Chromium 沙箱）；关闭只 child.kill()，
// 在 Edge 会「自我重启」的环境里（env 带 __COMPAT_LAYER，会话的 Git Bash 就带）spawn 到的只是
// 个早退的启动壳——启动要么直接报「browser exited before opening a debug port」，要么起来了
// 关不掉，每次都漏一整棵无头 Edge + profile。
//
// 只在 Windows 上跑（按 profile 指纹查进程用的是 Win32_Process）；没装浏览器就跳过。
// 用例自己兜底收尸：先取证（关闭后还剩哪些进程、profile 目录在不在），再把剩的杀干净，最后断言。

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import cp, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { CdpSession, closeAllBrowserSessions } from "./cdp.ts";
import { acquireHost } from "./cdp/pool.ts";
import { findBrowser, screenshot } from "./headless.ts";

const WIN = process.platform === "win32";
const EDGE = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].find((p) => fs.existsSync(p));

interface Proc {
  pid: number;
  cmd: string;
}

// 命令行里带着这个 profile 目录的全部 chrome/msedge 进程。
function profileProcesses(profileDir: string): Proc[] {
  const script =
    "$d = $env:S8_PROFILE; " +
    "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | " +
    "Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($d, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | " +
    "ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, S8_PROFILE: profileDir },
  });
  return String(r.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => /^(\d+)\t(.*)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => ({ pid: Number(m[1]), cmd: m[2] }));
}

const tmpOf = (s: CdpSession) => (s as unknown as { tmp: string }).tmp;

async function lifecycle(): Promise<void> {
  const s = new CdpSession();
  let tmp = "";
  let failure: unknown = null;
  try {
    await s.launch("about:blank");
    tmp = tmpOf(s);
    await s.navigate("data:text/html,<title>s8-sandboxed</title><p>ok</p>");
    assert.equal(await s.title(), "s8-sandboxed", "页面照常渲染");
    const procs = profileProcesses(path.join(tmp, "profile"));
    assert.ok(procs.length >= 2, `浏览器主进程 + 至少一个子进程（实得 ${procs.length}）`);
    const bare = procs.filter((p) => /--no-sandbox\b/.test(p.cmd));
    assert.deepEqual(bare.map((p) => p.pid), [], "这个 profile 的进程一个都不许带 --no-sandbox");
  } catch (e) {
    failure = e;
  }
  tmp ||= tmpOf(s);
  await s.close();
  const profile = path.join(tmp, "profile");
  const leftover = tmp ? profileProcesses(profile) : [];
  const dirLeft = Boolean(tmp) && fs.existsSync(tmp);
  // 命中的就是这个 profile 的全部进程，逐个结束；#77：不带 /T（会顺着悬空的父 PID 杀到不相干的进程）。
  for (const p of leftover) spawnSync("taskkill", ["/PID", String(p.pid), "/F"], { windowsHide: true });
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (failure) throw failure;
  assert.deepEqual(leftover.map((p) => p.pid), [], "close() 之后这个 profile 的进程一个都不许剩");
  assert.equal(dirLeft, false, "close() 之后 profile 目录应已删掉");
}

test(
  "S8：共享浏览器不带 --no-sandbox 照常渲染；#64：close() 之后进程与 profile 都收干净",
  { skip: !WIN || !findBrowser() ? "需要 Windows + 本机 Chrome/Edge" : false, timeout: 120_000 },
  async () => {
    await lifecycle();
  },
);

test(
  "#64：Edge 在带 __COMPAT_LAYER 的环境里（会自我重启）也能起、能用、关干净",
  { skip: !WIN || !EDGE ? "需要 Windows + Edge" : false, timeout: 120_000 },
  async () => {
    const saved = { browser: process.env.HEADLESS_BROWSER, compat: process.env.__COMPAT_LAYER };
    process.env.HEADLESS_BROWSER = EDGE!;
    process.env.__COMPAT_LAYER = "DetectorsAppHealth";
    try {
      await lifecycle();
    } finally {
      if (saved.browser === undefined) delete process.env.HEADLESS_BROWSER;
      else process.env.HEADLESS_BROWSER = saved.browser;
      if (saved.compat === undefined) delete process.env.__COMPAT_LAYER;
      else process.env.__COMPAT_LAYER = saved.compat;
    }
  },
);

// 换掉环境与跳过参数，强制 Edge 走「自我重启」：不能指望每台机器、每个版本都认得那个参数。
async function relaunching(run: (dirs: string[], children: cp.ChildProcess[]) => Promise<void>): Promise<void> {
  const saved = { spawn: cp.spawn, browser: process.env.HEADLESS_BROWSER };
  const dirs: string[] = [];
  const children: cp.ChildProcess[] = [];
  cp.spawn = ((file: string, args: string[], o: cp.SpawnOptions) => {
    if (file !== EDGE) return saved.spawn(file, args, o);
    dirs.push(args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length));
    const env = { ...o.env, __COMPAT_LAYER: "DetectorsAppHealth" };
    const child = saved.spawn(file, args.filter((a) => a !== "--edge-skip-compat-layer-relaunch"), { ...o, env });
    children.push(child);
    return child;
  }) as typeof cp.spawn;
  syncBuiltinESMExports();
  process.env.HEADLESS_BROWSER = EDGE!;
  try {
    await run(dirs, children);
  } finally {
    cp.spawn = saved.spawn;
    syncBuiltinESMExports();
    if (saved.browser === undefined) delete process.env.HEADLESS_BROWSER;
    else process.env.HEADLESS_BROWSER = saved.browser;
    // 失败时也不留进程：只认这次的临时配置档
    for (const p of dirs.flatMap(profileProcesses)) spawnSync("taskkill", ["/PID", String(p.pid), "/F"], { windowsHide: true });
    for (const d of dirs) fs.rmSync(path.dirname(d), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test(
  "Edge 真的自我重启了：接管新进程，照样能用、关干净",
  { skip: !WIN || !EDGE ? "需要 Windows + Edge" : false, timeout: 120_000 },
  () =>
    relaunching(async (dirs, children) => {
      const s = new CdpSession();
      try {
        await s.launch("about:blank", { desktop: false });
        await s.navigate("data:text/html,<title>relaunched</title><p>ok</p>");
        assert.equal(await s.title(), "relaunched");
        assert.equal(children[0].exitCode, 0, "启动器确实先退了，浏览器是另一个进程");
        assert.deepEqual([s.alive, s.processAlive], [true, true]);
      } finally {
        await s.close();
      }
      assert.deepEqual(profileProcesses(dirs[0]), [], "关掉之后这个配置档的进程一个都不许剩");
      assert.equal(fs.existsSync(path.dirname(dirs[0])), false, "临时目录应已删掉");
    }),
);

test(
  "一次性截图遇上 Edge 自我重启：等新进程把图写完，再收干净",
  { skip: !WIN || !EDGE ? "需要 Windows + Edge" : false, timeout: 120_000 },
  () =>
    relaunching(async (dirs) => {
      const shot = await screenshot("data:text/html,<body style='background:teal'>ok", { width: 320, height: 240, settleMs: 300 });
      assert.equal(shot.png.subarray(1, 4).toString("latin1"), "PNG");
      assert.equal(shot.png.subarray(-8, -4).toString("latin1"), "IEND", "图是写完整的");
      assert.deepEqual(profileProcesses(dirs[0]), []);
      assert.equal(fs.existsSync(path.dirname(dirs[0])), false, "临时目录应已删掉");
    }),
);

test(
  "共享宿主启动途中进程要退出、Edge 又已经自我重启：另起的那个浏览器也当场收掉",
  { skip: !WIN || !EDGE ? "需要 Windows + Edge" : false, timeout: 120_000 },
  () =>
    relaunching(async (dirs, children) => {
      const opening = acquireHost("").then(() => null, (e: Error) => e);
      // 启动器一退就动手：这时真浏览器已经起来，会话还没接上它
      while (!children[0]) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => children[0].once("exit", r));
      closeAllBrowserSessions({ exiting: true });
      const left = profileProcesses(dirs[0]).map((p) => p.pid);
      assert.match(String((await opening)?.message), /closed while it was starting/);
      assert.deepEqual(left, [], "退出处理器跑完就一个都不许剩");
    }),
);
