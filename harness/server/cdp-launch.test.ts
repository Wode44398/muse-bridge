// #113（规划外，K10 全量测试时照出来）：无头浏览器启动的两处健壮性。
//
// 修前：① Chrome 正在写 DevToolsActivePort 的那一瞬间去读，Windows 上撞 EBUSY（共享冲突）就直接抛出、整次启动失败
// （09-25 eval-promise 就这样红了一次）；读到半截（只写出「639」）会被当成端口 639。② 启动中途失败时已经拉起的浏览器
// 没人收：harness 里多一个没人管的无头浏览器，测试进程攥着它的句柄退不掉——那次全量因此卡了二十分钟。
// 修后：读不了、读到半截都当「还没写好」接着等；浏览器池（getBrowser）启动失败时先把这一份 close 掉（收掉拉起的浏览器）再抛。
import assert from "node:assert/strict";
import cp from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CdpSession, closeAllBrowserSessions, getBrowser, readDevToolsPortFile } from "./cdp.ts";
import { retireOrphanProfile } from "./cdp/pool.ts";
import { browserLaunchFailedRecently, clearBrowserLaunchFailure, screenshot } from "./headless.ts";

const locked = (code: string) => (): string => {
  const e = new Error(`${code}: resource busy or locked, open 'DevToolsActivePort'`) as NodeJS.ErrnoException;
  e.code = code;
  throw e;
};

test("#113 读 DevToolsActivePort：共享冲突（EBUSY / EPERM）当作还没写好、不抛；端口那一行写完才算", () => {
  assert.equal(readDevToolsPortFile("f", locked("EBUSY")), null);
  assert.equal(readDevToolsPortFile("f", locked("EPERM")), null);
  assert.equal(readDevToolsPortFile("f", () => ""), null, "空文件");
  assert.equal(readDevToolsPortFile("f", () => "639"), null, "端口那一行还没写完");
  assert.equal(readDevToolsPortFile("f", () => "63907\n"), 63907);
  assert.equal(readDevToolsPortFile("f", () => "63907\n/devtools/browser/0b1c"), 63907);
  assert.equal(readDevToolsPortFile("f", () => "63907\r\n/devtools/browser/0b1c"), 63907, "CRLF");
  assert.equal(readDevToolsPortFile("f", () => "abc\n"), null);
  assert.equal(readDevToolsPortFile("f", () => "70000\n"), null, "不是合法端口");
});

test("#113 浏览器启动中途失败：先把这个会话 close 掉（收掉已经拉起的浏览器）再把错抛出去；下次调用重新启动", async () => {
  const proto = CdpSession.prototype as unknown as { launch: (url: string) => Promise<void>; close: () => Promise<void> };
  const launch = proto.launch;
  const close = proto.close;
  let launches = 0;
  let closed = 0;
  proto.launch = async function () {
    launches++;
    throw new Error("timed out waiting for the browser debug port (simulated)");
  };
  proto.close = async function () {
    closed++;
  };
  try {
    await assert.rejects(getBrowser(), /simulated/);
    assert.equal(closed, 1, "失败的那个会话被 close 了");
    await assert.rejects(getBrowser(), /simulated/);
    assert.equal(launches, 2, "没有卡在上一次失败的启动上");
    assert.equal(closed, 2);
  } finally {
    proto.launch = launch;
    proto.close = close;
  }
});

// ── Edge 自我重启：spawn 到的进程随即以 code 0 退出，真正的浏览器是它另起的一个进程 ──────────────────────

type Exit = { exitCode: number | null; signalCode: string | null };
type Internals = {
  child: Exit | null;
  profileDir: string;
  ws: { readyState: number } | null;
  browserWs: { readyState: number } | null;
  readDevToolsPort: (timeoutMs?: number, graceMs?: number) => Promise<number>;
};
const inside = (s: CdpSession) => s as unknown as Internals;
const tempDir = (t: { after: (fn: () => void) => void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-launch-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("启动器以 code 0 退出后端口才写出来：接着等，等到就用", async (t) => {
  const dir = tempDir(t);
  const s = new CdpSession();
  Object.assign(inside(s), { profileDir: dir, child: { exitCode: 0, signalCode: null } });
  setTimeout(() => fs.writeFileSync(path.join(dir, "DevToolsActivePort"), "63907\n/devtools/browser/x"), 300);
  assert.equal(await inside(s).readDevToolsPort(), 63907);
});

test("启动器以 code 0 退出、端口一直不来：过了宽限就报错；非 0 退出或被信号结束不等", async (t) => {
  const s = new CdpSession();
  const wait = async (exit: Exit, graceMs?: number) => {
    Object.assign(inside(s), { profileDir: tempDir(t), child: exit });
    const t0 = Date.now();
    await assert.rejects(inside(s).readDevToolsPort(15_000, graceMs), /before opening a debug port/);
    return Date.now() - t0;
  };
  const waited = await wait({ exitCode: 0, signalCode: null }, 400);
  assert.ok(waited >= 350 && waited < 5000, `按宽限等（${waited}ms）`);
  assert.ok((await wait({ exitCode: 3, signalCode: null })) < 350);
  assert.ok((await wait({ exitCode: null, signalCode: "SIGKILL" })) < 350);
});

test("接管之后判活看浏览器级连接，不看已经退出的启动器", () => {
  const s = new CdpSession();
  Object.assign(inside(s), { child: { exitCode: 0, signalCode: null }, ws: { readyState: 1 }, browserWs: { readyState: 1 } });
  assert.deepEqual([s.alive, s.processAlive], [true, true]);
  inside(s).browserWs = null;
  assert.deepEqual([s.alive, s.processAlive], [false, false], "连接断了就是没了");
  Object.assign(inside(s), { child: { exitCode: 1, signalCode: null }, browserWs: { readyState: 1 } });
  assert.deepEqual([s.alive, s.processAlive], [false, false], "非 0 退出不是自我重启");
  Object.assign(inside(s), { child: { exitCode: null, signalCode: null }, browserWs: null });
  assert.deepEqual([s.alive, s.processAlive], [true, true], "没有重启的照旧看进程");
});

// 换掉 spawn：假的启动器过一会儿以指定的退出码退出。返回启动时用的临时根目录
async function launchWith(code: number, patch: Record<string, unknown>): Promise<{ error: Error | null; root: string; noted: boolean }> {
  const proto = CdpSession.prototype as unknown as Record<string, unknown>;
  const saved = { spawn: cp.spawn, browser: process.env.HEADLESS_BROWSER };
  let root = "";
  cp.spawn = ((_file: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null as number | null, signalCode: null, kill: () => true });
    root = path.dirname(args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length));
    setTimeout(() => {
      child.exitCode = code;
      child.emit("exit", code, null);
    }, 20);
    return child;
  }) as unknown as typeof cp.spawn;
  syncBuiltinESMExports();
  process.env.HEADLESS_BROWSER = process.execPath; // 只要是个存在的文件，不会真的执行
  const own = new Set(Object.keys(patch).filter((k) => Object.hasOwn(proto, k)));
  const before = Object.fromEntries([...own].map((k) => [k, proto[k]]));
  Object.assign(proto, patch);
  const s = new CdpSession();
  let error: Error | null = null;
  try {
    clearBrowserLaunchFailure(process.execPath);
    await s.launch("about:blank", { desktop: false });
  } catch (e) {
    error = e as Error;
  } finally {
    for (const k of Object.keys(patch)) if (own.has(k)) proto[k] = before[k]; else delete proto[k];
    cp.spawn = saved.spawn;
    syncBuiltinESMExports();
    if (saved.browser === undefined) delete process.env.HEADLESS_BROWSER;
    else process.env.HEADLESS_BROWSER = saved.browser;
  }
  const noted = browserLaunchFailedRecently(process.execPath);
  clearBrowserLaunchFailure(process.execPath);
  const left = fs.existsSync(root);
  if (!error) await s.close();
  fs.rmSync(root, { recursive: true, force: true });
  return { error, root: left ? root : "", noted };
}

const quickGrace = () => {
  const read = inside(new CdpSession()).readDevToolsPort;
  return { readDevToolsPort(this: CdpSession) { return read.call(this, 15_000, 200); } };
};

test("直接 launch 失败：先收干净再抛；只有真的起不来才记一笔", async () => {
  const crashed = await launchWith(3, {});
  assert.match(String(crashed.error?.message), /cannot start on this machine/);
  assert.equal(crashed.noted, true);
  assert.equal(crashed.root, "", "临时目录已删");
  const relaunched = await launchWith(0, quickGrace());
  assert.match(String(relaunched.error?.message), /before opening a debug port/);
  assert.doesNotMatch(String(relaunched.error?.message), /cannot start on this machine/);
  assert.equal(relaunched.noted, false, "code 0 多半是配置档被占用或机器忙，不能因此十分钟不给浏览器");
  assert.equal(relaunched.root, "", "临时目录已删");
});

test("启动器已经退出、浏览器级连接又连不上：没有判活的凭据，算启动失败并收掉", async () => {
  const noop = async () => {};
  const r = await launchWith(0, {
    async readDevToolsPort() { await new Promise((ok) => setTimeout(ok, 60)); return 1; },
    async waitPages() { return [{ id: "t", webSocketDebuggerUrl: "ws://x" }]; },
    connect: noop, enableDomains: noop, seedTabs() {},
    async connectBrowserSocket() { throw new Error("browser socket refused (simulated)"); },
  });
  assert.match(String(r.error?.message), /simulated/);
  assert.equal(r.root, "", "临时目录已删");
});

// 一个应答调试端口的假浏览器，标识是 /devtools/browser/MINE；驱逐时只有要发 Browser.close 才会连它的浏览器级端点
async function retireAgainst(t: { after: (fn: () => void) => void }, secondLine: string): Promise<{ asked: number; portFileLeft: boolean }> {
  const dir = tempDir(t);
  let asked = 0;
  const server = http.createServer((req, res) => {
    const { port } = server.address() as { port: number };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/MINE` }));
  });
  server.on("upgrade", (_req, socket) => {
    asked++;
    socket.destroy();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  const file = path.join(dir, "DevToolsActivePort");
  fs.writeFileSync(file, `${(server.address() as { port: number }).port}\n${secondLine}`);
  await retireOrphanProfile(dir, process.execPath);
  return { asked, portFileLeft: fs.existsSync(file) };
}

test("驱逐上次留下的浏览器：端口上应答的不是写下端口文件的那个，就不碰它", async (t) => {
  assert.deepEqual(await retireAgainst(t, "/devtools/browser/MINE"), { asked: 1, portFileLeft: false }, "是同一个：请它退出");
  assert.deepEqual(await retireAgainst(t, "/devtools/browser/OLD"), { asked: 0, portFileLeft: false }, "端口已经换了主人");
  assert.deepEqual(await retireAgainst(t, ""), { asked: 0, portFileLeft: false }, "没有标识，认不出是不是同一个");
});

test("进程退出时共享宿主还在启动：启动途中的那个浏览器当场收掉，之后也不再拉起", async () => {
  const proto = CdpSession.prototype as unknown as { killNow: () => void; launch: unknown };
  const { killNow, launch } = proto;
  const saved = cp.spawn;
  let killed = 0;
  let spawned = 0;
  let fail = (_: Error) => {};
  proto.launch = function (this: CdpSession, url: string, opts: { shared?: boolean }) {
    if (opts.shared) return (launch as (u: string, o: object) => Promise<void>).call(this, url, { ...opts, desktop: false });
    return new Promise<void>((_ok, no) => (fail = no));
  };
  proto.killNow = function (this: CdpSession) {
    killed++;
    killNow.call(this);
  };
  try {
    const opening = assert.rejects(getBrowser(), /simulated/);
    await new Promise((ok) => setTimeout(ok, 50));
    closeAllBrowserSessions({ exiting: true });
    assert.equal(killed, 1, "启动途中的宿主也要收");
    fail(new Error("simulated"));
    await opening;
    // 收的时候还没拉起进程（正在驱逐旧浏览器）：接下来也不许再拉起，那时已经没人收它了
    proto.launch = launch;
    cp.spawn = (() => {
      spawned++;
      throw new Error("spawned after exit");
    }) as unknown as typeof cp.spawn;
    syncBuiltinESMExports();
    const s = new CdpSession();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-launch-test-"));
    const late = assert.rejects(s.launch("about:blank", { profileDir: dir, desktop: false }), /closed while it was starting/);
    s.killNow();
    await late;
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(spawned, 0);
  } finally {
    proto.launch = launch;
    proto.killNow = killNow;
    cp.spawn = saved;
    syncBuiltinESMExports();
  }
});

test("一次性截图：正常退出却一直没有图，过了宽限就报「没写出图」，不等满超时", async () => {
  const saved = { spawn: cp.spawn, browser: process.env.HEADLESS_BROWSER };
  cp.spawn = (() => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null as number | null, signalCode: null, kill: () => true });
    setTimeout(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
    }, 20);
    return child;
  }) as unknown as typeof cp.spawn;
  syncBuiltinESMExports();
  process.env.HEADLESS_BROWSER = process.execPath;
  try {
    const t0 = Date.now();
    await assert.rejects(screenshot("about:blank", { settleMs: 100, graceMs: 300, timeoutMs: 20_000 }), /without writing a screenshot/);
    const ms = Date.now() - t0;
    assert.ok(ms >= 400 && ms < 15_000, `按宽限等（${ms}ms）`);
  } finally {
    cp.spawn = saved.spawn;
    syncBuiltinESMExports();
    if (saved.browser === undefined) delete process.env.HEADLESS_BROWSER;
    else process.env.HEADLESS_BROWSER = saved.browser;
  }
});
