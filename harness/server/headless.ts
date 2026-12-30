import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { killTree } from "./tools/bash.ts";
import { helperEnv } from "./helper-proc.ts";
import { desktopHostInfo } from "./desktop-host.ts";
import { tenantMode } from "./tenant.ts";

// Headless screenshot via a system Chromium browser's built-in one-shot
// --screenshot flag. No puppeteer/CDP dependency — we launch the browser, let it
// render the page (virtual-time-budget gives client-side JS time to run), and it
// writes a PNG we read back. This is the "eyes" for the visual-verify channel:
// a non-multimodal agent can't see a page, so we screenshot it here and hand the
// image to a multimodal model (see vision.ts) for a text verdict.

// Prefer Chrome, fall back to Edge (both ship Chromium and support --screenshot).
const CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  // Linux（发行版包 / 官方 Chrome / snap）与 macOS
  "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
  "/snap/bin/chromium", "/usr/bin/microsoft-edge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export function findBrowser(): string | undefined {
  if (process.env.HEADLESS_BROWSER && existsSync(process.env.HEADLESS_BROWSER)) {
    return process.env.HEADLESS_BROWSER;
  }
  return CANDIDATES.find((p) => existsSync(p));
}

// ── 这台机器上有没有浏览器可用（D5，移植自 Muse Bridge）────────────────────────────────────────────
// Browser / ReadPage / Eval / Network 背后有三种后端：本机 Chromium 系浏览器（cdp.ts 拉起的无头浏览器）、桌面壳交来的
// 浏览器宿主（desktop-host.ts，壳里的 WebContentsView）；extension（旧的 dimensio Edge 扩展）已下线，恒为 false——
// 用户自己的浏览器改走 DeviceBrowser（Web Bridge）。任何一个在就照常提供；一个都没有（例如没装浏览器的 Linux VPS）就不注册这四个工具，system 与 playbook
// 里的浏览器段也不写——否则模型会反复调 Browser、每次都「起不来」，白耗轮次。
//
// 判定时机：工具集与 system 在会话建起来时（新建 / 从盘上恢复 / 换型号重建，session.ts 的 buildState）现算一次，此后这个
// 会话不变——每轮重算会让工具清单与 system 前缀跟着变，提示词缓存整段失效。所以这里不缓存结论：桌面壳的宿主晚注册上来
// （60 秒心跳）、扩展后连上、刚装好浏览器，下一个新会话就有。探测本身都便宜：几次 existsSync、读一个小 json、看内存里的
// 连接——绝不为了判断去真启动一次浏览器。
//
// 「装着但起不来」只看文件在不在判断不出来（Ubuntu 的 chromium 是 snap 空壳；没有可用沙箱时 Chrome 报 No usable sandbox
// 直接退出）：cdp.ts 真启动时浏览器进程没开调试端口就退了，就记一笔（按可执行文件路径 + 大小 / 修改时间认，10 分钟过期），
// 这段时间里新会话不算它。等调试端口超时不记——机器忙也会超时。
//
// DIMENSIO_BROWSER：部署方的强制开关。off = 当作这台机器没有浏览器（不管探到什么）；on = 一律当作有；不设 = 自动探测。

export type BrowserBackend = "local" | "desktop" | "extension";

export interface BrowserProbe {
  override: boolean | null; // DIMENSIO_BROWSER
  localBrowser: string | undefined; // findBrowser()
  localFailed: boolean; // 本机浏览器最近真启动过、没开调试端口就退了
  desktopHost: boolean; // 桌面壳登记了浏览器宿主
  extension: boolean; // 有用户的浏览器经扩展连着（租户实例不算：Browser(edge) 在那里是关的）
}

export function browserOverride(raw = process.env.DIMENSIO_BROWSER): boolean | null {
  const v = String(raw ?? "").trim().toLowerCase();
  if (["off", "0", "false", "no", "none"].includes(v)) return false;
  if (["on", "1", "true", "yes"].includes(v)) return true;
  return null;
}

// 纯函数：给定探测结果，哪几种后端可用（单测直接喂）
export function browserBackendsFrom(p: Omit<BrowserProbe, "override">): BrowserBackend[] {
  const out: BrowserBackend[] = [];
  if (p.localBrowser && !p.localFailed) out.push("local");
  if (p.desktopHost) out.push("desktop");
  if (p.extension) out.push("extension");
  return out;
}

export function judgeBrowserAvailable(p: BrowserProbe): boolean {
  return p.override ?? browserBackendsFrom(p).length > 0;
}

function probeBrowser(): BrowserProbe {
  const localBrowser = findBrowser();
  return {
    override: browserOverride(),
    localBrowser,
    localFailed: localBrowser ? browserLaunchFailedRecently(localBrowser) : false,
    desktopHost: desktopHostInfo() !== null,
    // 旧的 dimensio Edge 扩展已下线：用户的浏览器走 DeviceBrowser（Web Bridge，在他自己的电脑上），不算这台服务器的后端
    extension: false,
  };
}

export function browserBackends(): BrowserBackend[] {
  return browserBackendsFrom(probeBrowser());
}

// 浏览器工具（Browser / ReadPage / Eval / Network）注册不注册，见上
export function browserAvailable(): boolean {
  return judgeBrowserAvailable(probeBrowser());
}

const LAUNCH_FAIL_TTL_MS = 10 * 60_000;
const launchFailures = new Map<string, { sig: string; at: number }>();

function exeSignature(exe: string): string {
  try {
    const s = statSync(exe);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "";
  }
}

export function noteBrowserLaunchFailure(exe: string, now = Date.now()): void {
  launchFailures.set(exe, { sig: exeSignature(exe), at: now });
}

export function clearBrowserLaunchFailure(exe: string): void {
  launchFailures.delete(exe);
}

// 过期、或者可执行文件换了（重装 / 升级 / 换成真包）就不算
export function browserLaunchFailedRecently(exe: string, now = Date.now()): boolean {
  const f = launchFailures.get(exe);
  if (!f) return false;
  if (now - f.at > LAUNCH_FAIL_TTL_MS || f.sig !== exeSignature(exe)) {
    launchFailures.delete(exe);
    return false;
  }
  return true;
}

// Edge 自我重启的另一道闸：触发它的不只 __COMPAT_LAYER。Edge 自己的参数、没有公开文档，别的浏览器忽略；所以只当减少重启的手段，
// 真重启了照样要接得住（cdp.ts processAlive、下面的 runBrowser）。
export const NO_RELAUNCH_ARG = "--edge-skip-compat-layer-relaunch";

// 浏览器专用 env：helperEnv（不带凭据，S7）之上再去掉 __COMPAT_LAYER。Edge 看到它（会话里的
// Git Bash 就带着）会「自我重启」：spawn 拿到的 pid 约 1 秒内退出，真浏览器成了孤儿，
// child.kill / taskkill /T 都够不着（#64，2026-09-23 实测）；截图路径还会因此提前收场。
export function browserEnv(): NodeJS.ProcessEnv {
  const env = helperEnv();
  for (const name of Object.keys(env)) if (name.toUpperCase() === "__COMPAT_LAYER") delete env[name];
  return env;
}

// #64 兜底：按 profile 目录收掉还活着的浏览器进程（早退的启动壳留下的真身、残留的子进程）。
// 命中的就是这个 profile 的全部进程（主进程和各子进程命令行里都带 --user-data-dir），逐个结束即可——
// #77：不再 taskkill /T，它会顺着悬空的父 PID 杀到不相干的进程。
// 只认 --user-data-dir 的完整取值：按子串找会把 browser-profile-2、profile 里的子目录这些别人的浏览器一起收掉。
// 三种写法都见过："--user-data-dir=C:\a b"、--user-data-dir="C:\a"（Edge 自我重启后）、不带引号；重复给出时以最后一个为准。
function reapScript(browser: string): string {
  const names = [...new Set(["chrome.exe", "msedge.exe", path.basename(browser).toLowerCase()])]
    .filter((n) => /^[\w.-]+\.exe$/i.test(n));
  return `$d = $env:DIMENSIO_REAP_PROFILE
$rx = '"--user-data-dir=([^"]+)"|--user-data-dir="([^"]+)"|--user-data-dir=([^\\s"]+)'
$n = 0
foreach ($p in @(Get-CimInstance Win32_Process -Filter "${names.map((n) => `Name='${n}'`).join(" OR ")}")) {
  $m = [regex]::Matches([string]$p.CommandLine, $rx)
  if ($m.Count -eq 0) { continue }
  $g = $m[$m.Count - 1].Groups
  $v = ($g[1].Value + $g[2].Value + $g[3].Value).Replace('/', '\\').TrimEnd('\\')
  if (-not [string]::Equals($v, $d, [StringComparison]::OrdinalIgnoreCase)) { continue }
  $n++
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
$n`;
}

// ps 给出的一行命令行（引号已经没了）里，浏览器用的配置档是不是恰好是 dir。
export function usesProfile(commandLine: string, dir: string): boolean {
  const key = "--user-data-dir=";
  const i = commandLine.lastIndexOf(` ${key}`);
  if (i < 0) return false;
  const rest = commandLine.slice(i + 1 + key.length);
  // 目录名里可能有空格：后面要么结束，要么接着下一个参数或起始页，否则是一个更长的目录名
  return rest.startsWith(dir) && /^\/?(\s+(-|[a-z]+:)|\s*$)/i.test(rest.slice(dir.length));
}

// 目录说不清（空、相对路径、盘根）就一个都不收
function reapTarget(profileDir: string): string {
  if (!profileDir || !path.isAbsolute(profileDir)) return "";
  const full = path.resolve(profileDir);
  return full === path.parse(full).root ? "" : full;
}

// 进程退出路径专用的同步版本（exit 处理器里等不了异步）。返回命中的进程数；失败算 0，永不抛。
export function reapProfileProcessesSync(profileDir: string, browser = ""): number {
  const dir = reapTarget(profileDir);
  if (process.platform !== "win32" || !dir) return 0;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", reapScript(browser)], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000,
    env: { ...helperEnv(), DIMENSIO_REAP_PROFILE: dir },
  });
  return r.status === 0 ? Number(String(r.stdout ?? "").trim().split(/\s+/).pop()) || 0 : 0;
}

// 返回命中的进程数；查询失败算 0，永不抛。
export function reapProfileProcesses(profileDir: string, browser = ""): Promise<number> {
  const dir = reapTarget(profileDir);
  if (!dir) return Promise.resolve(0);
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", reapScript(browser)],
        { windowsHide: true, timeout: 30_000, env: { ...helperEnv(), DIMENSIO_REAP_PROFILE: dir } },
        (err, stdout) => resolve(err ? 0 : Number(String(stdout).trim().split(/\s+/).pop()) || 0),
      );
      return;
    }
    execFile("ps", ["-eo", "pid=,args="], { timeout: 10_000 }, (err, stdout) => {
      if (err) return resolve(0);
      let n = 0;
      for (const line of String(stdout).split("\n")) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (!m || !usesProfile(m[2], dir)) continue;
        try {
          process.kill(Number(m[1]), "SIGKILL");
          n++;
        } catch {
          /* already gone */
        }
      }
      resolve(n);
    });
  });
}

export interface ShotOptions {
  width?: number;
  height?: number;
  // How long to let the page's JS run before capturing (ms). Client-rendered
  // apps need this; a static page ignores it.
  settleMs?: number;
  timeoutMs?: number;
  // 浏览器正常退出却还没有图时，在 settleMs 之外再等多久（只给测试换）
  graceMs?: number;
}

export interface ShotResult {
  png: Buffer;
  width: number;
  height: number;
  browser: string;
}

// Screenshot a URL, returning the raw PNG bytes. Throws with a clear message if
// no browser is found or the capture fails/times out.
export async function screenshot(url: string, opts: ShotOptions = {}): Promise<ShotResult> {
  const browser = findBrowser();
  if (!browser) {
    throw new Error(
      "No headless browser found. Install Chrome or Edge, or set HEADLESS_BROWSER to its path.",
    );
  }
  const width = opts.width ?? 1280;
  const height = opts.height ?? 900;
  const settleMs = opts.settleMs ?? 2500;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const graceMs = settleMs + (opts.graceMs ?? 8_000);

  const tmp = mkdtempSync(path.join(tmpdir(), "harness-shot-"));
  const outFile = path.join(tmp, "shot.png");
  // S8（#54）：不再 --no-sandbox——这个浏览器打开的是任意页面，Windows 普通用户跑 Chromium
  // 自己的沙箱不需要任何特权。
  const args = [
    "--headless",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    NO_RELAUNCH_ARG,
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--user-data-dir=${path.join(tmp, "profile")}`,
    `--window-size=${width},${height}`,
    `--virtual-time-budget=${settleMs}`,
    `--screenshot=${outFile}`,
    url,
  ];

  try {
    await runBrowser(browser, args, { timeoutMs, graceMs }, path.join(tmp, "profile"), outFile);
    if (!pngWritten(outFile)) {
      throw new Error("browser exited without writing a screenshot (page may have failed to load)");
    }
    return { png: readFileSync(outFile), width, height, browser: path.basename(browser) };
  } finally {
    // 进程退干净之前文件还锁着，隔一会儿再试；删不掉就算了
    await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}

// 图写完了没有：PNG 以 IEND 块收尾，只看文件在不在会读到半截
function pngWritten(file: string): boolean {
  try {
    return readFileSync(file).subarray(-8, -4).toString("latin1") === "IEND";
  } catch {
    return false;
  }
}

function runBrowser(
  browser: string,
  args: string[],
  { timeoutMs, graceMs }: { timeoutMs: number; graceMs: number },
  profileDir: string,
  outFile: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(browser, args, { stdio: "ignore", windowsHide: true, env: browserEnv() });
    // 浏览器是一整棵进程树（renderer / GPU / utility）——超时必须 killTree，
    // 否则一次卡住的截图会留下一窝无头浏览器进程接着烧 CPU。树外的（#64）按 profile 指纹收。
    let timedOut = false;
    let poll: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      clearInterval(poll);
      timedOut = true; // 收尸期间 child 的 exit 会先到——结局仍是「超时」
      killTree(child);
      void reapProfileProcesses(profileDir, browser).finally(() =>
        reject(new Error(`headless screenshot timed out after ${timeoutMs}ms`)),
      );
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      if (!timedOut) reject(e);
    });
    child.on("exit", (code) => {
      if (timedOut) return;
      if (code !== 0 || pngWritten(outFile)) {
        clearTimeout(timer);
        return resolve();
      }
      // 正常退出却没有图：退的只是启动器（Edge 自我重启），图由它另起的进程写。等写完，再按 profile 收掉那个进程。
      // 也可能就是没出图：过了宽限不再等，由调用方报「没写出图」
      const until = Date.now() + graceMs;
      poll = setInterval(() => {
        if (!pngWritten(outFile) && Date.now() < until) return;
        clearInterval(poll);
        clearTimeout(timer);
        void reapProfileProcesses(profileDir, browser).finally(resolve);
      }, 100);
    });
  });
}
