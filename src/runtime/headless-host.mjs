// 无头浏览器的「按人共享宿主」（2026-10-26）：同一个人（主机身份 / 成员账号）的所有工作空间共用一个
// 无头 Edge 进程和一个持久配置档，登录态跨会话、跨工作空间、跨 bridge 重启都在——对齐 Claude 桌面端
// 内置浏览器「一个持久 profile、所有会话共用」的做法。以前每次启动都是 mkdtemp 的临时 profile，闲置
// 15 分钟回收后登录全没了（没有桌面壳的部署：手机远程、Docker、成员账号，全是这条路）。
//
// 为什么共享进程而不是每个工作空间各起一个：Chromium 一个 user-data-dir 同时只能被一个进程打开，第二个
// 进程会把参数转交给第一个然后退出。所以每个配置档一个宿主进程，各工作空间的 CdpSession 以 external 方式
// 附着、只拥有自己 Target.createTarget 出来的标签（与桌面壳 attachDesktop 同一套 ownedTargets 语义）。
//
// 生命周期：引用计数，最后一个会话释放就优雅退出（Browser.close，让 Cookie 落盘——直接杀进程会丢最近
// 几十秒写的登录态）。bridge 崩溃留下的孤儿宿主占着配置档：下次启动前读配置档里的 DevToolsActivePort，
// 还在应答就先让它 Browser.close，联系不上而配置档还被占着就按目录收掉，再起新的。

import { lstatSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { browserVersion as version, portFile, readPortFile, sameBrowser, startBrowser } from './cdp/browser-proc.mjs';
import { reapProfile } from './cdp/profile-reaper.mjs';
import { delay } from './cdp/shared.mjs';

const hosts = new Map();   // 配置档绝对路径 → 宿主
// 配置档绝对路径 → 旧宿主还没收干净的善后。收尾会按配置档目录收进程，同一个目录的新宿主必须等它做完再起，否则刚起来就被一起收走
const closings = new Map();

// 成员的配置档：浏览器要在他自己的沙箱里起。由服务端登记（claude-browser.mjs）——这个文件随 cdp.mjs 被桌面客户端直接加载，
// 那边没有服务端的配置，不能在这里引沙箱模块。fn({ dir, browserPath, args }) → null（照常起）或 { child, port, release }，release 在浏览器没了之后叫一次。
let boxedLaunch = null;
export function setBoxedLaunch(fn) { boxedLaunch = typeof fn === 'function' ? fn : null; }

// 经浏览器级端点发 Browser.close：Chromium 自己把 Cookie / 本地存储落盘后整树退出。
function browserClose(wsUrl, ms = 3000) {
  return new Promise((resolve) => {
    let ws;
    const done = () => { try { ws?.close(); } catch {} resolve(); };
    const t = setTimeout(done, ms);
    try {
      ws = new WebSocket(wsUrl);
      ws.addEventListener('open', () => { try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch {} });
      ws.addEventListener('close', () => { clearTimeout(t); resolve(); });
      ws.addEventListener('error', () => { clearTimeout(t); done(); });
    } catch { clearTimeout(t); resolve(); }
  });
}

// 有没有浏览器占着这个配置档：Chromium 开着配置档时留一个锁文件，正常退出就没了。崩溃后留下的空锁也算占着，多查一次进程而已。
// 是符号链接、指向的又不是真文件，所以不能用 existsSync。
function profileLocked(dir) {
  try { lstatSync(path.join(dir, process.platform === 'win32' ? 'lockfile' : 'SingletonLock')); return true; } catch { return false; }
}

// 上一代 bridge 留下、还占着这个配置档的宿主：请它体面退出，等端口不再应答；请不动的按配置档收掉。
async function evictOrphan(dir, browserPath, reap = reapProfile) {
  const at = readPortFile(dir);
  const v = at && await version(at.port);
  let left = false;
  // 端口号可能早被别的浏览器（用户自己那个也算）用走了：对得上文件里的标识才请它退出，没有标识就当认不出
  if (v && at.wsPath && sameBrowser(v, at)) {
    await browserClose(v.webSocketDebuggerUrl);
    for (let i = 0; i < 40 && !left; i++) { left = !(await version(at.port, 500)); if (!left) await delay(150); }
  }
  // 自己退出的可能还在写 Cookie，不许硬收。查进程要大半秒，没人占着就不查
  if (!left && profileLocked(dir) && await reap(dir, browserPath)) {
    // 收掉到文件真正放开还有一会儿，机器忙时更久；锁没了才算。别的系统上硬收不会带走锁，只等一下
    for (let i = 0; i < 20 && (!i || (process.platform === 'win32' && profileLocked(dir))); i++) await delay(150);
  }
  try { rmSync(portFile(dir), { force: true }); } catch { /* 下面等新文件时会覆盖 */ }
}

async function launchHost(dir, { browserPath, args, deps }) {
  const box = boxedLaunch ? await boxedLaunch({ dir, browserPath, args }) : null;
  if (!box) { mkdirSync(dir, { recursive: true }); await evictOrphan(dir, browserPath, deps?.reap); }
  const proc = await startBrowser({ browserPath, args: [...args, `--user-data-dir=${dir}`, 'about:blank'], dir, boxed: box, deps });
  return { dir, proc, port: proc.port, cdpBase: proc.cdpBase, refs: 0, closing: null, get dead() { return !proc.alive; } };
}

function closeHost(host) {
  if (!host.closing) {
    if (hosts.get(host.dir)?.host === host) hosts.delete(host.dir);
    host.closing = host.proc.close().finally(() => { if (closings.get(host.dir) === host.closing) closings.delete(host.dir); });
    closings.set(host.dir, host.closing);
  }
  return host.closing;
}

/**
 * 取（必要时启动）某个配置档的共享宿主，引用计数 +1。
 * opts = { browserPath, args }：args 是不含 --user-data-dir 与起始页的无头参数（cdp.mjs headlessArgs）；deps 只给测试换。
 * 返回 { cdpBase, port, dir, alive, release() }；release() 返回宿主真正退出（若因此退出）的 Promise。
 */
export async function acquireHeadlessHost(dir, opts) {
  const key = path.resolve(dir);
  let entry = hosts.get(key);
  if (entry?.host?.dead) { void closeHost(entry.host); entry = null; }
  if (!entry) {
    entry = { host: null, launching: null };
    entry.launching = (async () => { await closings.get(key); return launchHost(key, opts); })();
    hosts.set(key, entry);
    try {
      entry.host = await entry.launching;
    } catch (e) {
      if (hosts.get(key) === entry) hosts.delete(key);
      throw e;
    } finally { entry.launching = null; }
    entry.host.proc.onExit(() => { if (hosts.get(key) === entry) hosts.delete(key); });
  } else if (entry.launching) {
    await entry.launching;
  }
  const host = entry.host;
  host.refs++;
  let released = false;
  return {
    cdpBase: host.cdpBase,
    port: host.port,
    dir: key,
    get alive() { return !host.dead && !host.closing; },
    release() {
      if (released) return Promise.resolve();
      released = true;
      host.refs = Math.max(0, host.refs - 1);
      if (host.refs > 0) return Promise.resolve();
      return closeHost(host);
    },
  };
}

/** 某个目录下（例如要删的成员目录）所有宿主都退出后才 resolve；cap 毫秒封顶。 */
export async function hostsUnderClosed(root, cap = 8000) {
  const base = path.resolve(root).toLowerCase();
  const under = (map) => [...map.entries()].filter(([dir]) => dir.toLowerCase().startsWith(base)).map(([, x]) => x);
  const waits = [
    ...under(closings),
    ...under(hosts).map((e) => (e.host ? closeHost(e.host) : e.launching?.then((h) => closeHost(h), () => {}))),
  ];
  await Promise.race([Promise.allSettled(waits), delay(cap)]);
}

/** 进程退出时：同步能做的只有杀进程（exit 事件里不能等），优雅关闭留给下次启动的孤儿驱逐。 */
export function killAllHostsSync() {
  for (const e of hosts.values()) { try { e.host?.proc.killSync(); } catch {} }
  hosts.clear();
}

export const _hosts = hosts;   // 单测用
