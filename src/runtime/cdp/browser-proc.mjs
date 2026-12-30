// 一个自己拉起的无头浏览器进程：启动、判活、关闭、收尸。临时配置档（cdp.mjs）与共享宿主（headless-host.mjs）共用。
//
// spawn 到的进程不一定就是浏览器：Edge 会「自我重启」，启动器约几十毫秒后以 code 0 退出，真正的浏览器是它另起的一个进程。
// 所以 code 0 不算失败，继续等调试端口，等到了就接管；接管之后「浏览器还在不在」看浏览器级的调试连接，不看子进程。
// 收尸只认命令行里 --user-data-dir 的完整取值——这台机器上还开着用户自己的浏览器，绝不按进程名或父进程号收。
// 随 cdp.mjs 被桌面客户端按路径加载：只用 Node 内置能力与相对路径。

import { spawn as nodeSpawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { reapProfile, reapProfileSync } from './profile-reaper.mjs';
import { delay } from './shared.mjs';

const START_MS = 15_000;
// 启动器正常退出后再等端口多久：真浏览器通常不到一秒就写出端口；参数被转交给另一个浏览器时端口永远不会来，不必等满启动时限
const RELAUNCH_GRACE_MS = 8_000;
// 体面退出（Cookie 落盘）最多等多久，过了就硬收
const CLOSE_GRACE_MS = 6_000;

/** 传给浏览器的环境：去掉 __COMPAT_LAYER（不分大小写）——Edge 见到它就会自我重启。 */
export function browserEnv(base = process.env) {
  const env = { ...base };
  for (const k of Object.keys(env)) if (k.toUpperCase() === '__COMPAT_LAYER') delete env[k];
  return env;
}

export const portFile = (dir) => path.join(dir, 'DevToolsActivePort');

/**
 * 读浏览器写在配置档里的调试端口：{ port, wsPath }，还没写好返回 null。
 * 浏览器正在写的那一瞬间，Windows 上读会撞共享冲突，或者只读到半截（63907 只写出 639）：端口那一行以换行收尾才算数。
 */
export function readPortFile(dir, read = (f) => readFileSync(f, 'utf8')) {
  let text;
  try { text = String(read(portFile(dir))); } catch { return null; }
  const lines = text.split('\n');
  if (lines.length < 2) return null;
  const port = Number(lines[0].trim());
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) return null;
  return { port, wsPath: lines[1].trim() };
}

/** /json/version；没应答返回 null。 */
export async function browserVersion(port, ms = 1500) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(ms) });
    const v = r.ok ? await r.json() : null;
    return v?.webSocketDebuggerUrl ? v : null;
  } catch { return null; }
}

const wsPathOf = (v) => { try { return new URL(v.webSocketDebuggerUrl).pathname; } catch { return ''; } };

/** 应答的是不是写下端口文件的那个浏览器：文件可能是上一代留下的，端口号早被别的浏览器用走了。 */
export const sameBrowser = (v, at) => !at.wsPath || wsPathOf(v) === at.wsPath;

/** 删临时配置档：进程退干净之前文件还锁着，隔一会儿再试；删不掉就算了，永不抛。 */
export async function removeProfileDir(dir) {
  for (let i = 0; i < 10; i++) {
    try { await rm(dir, { recursive: true, force: true }); return; } catch { await delay(200); }
  }
}

const live = new Set();   // 还没确认退出的（含启动途中、关闭途中）

/** 进程退出处理器里用：同步收掉全部还活着的浏览器。 */
export function killAllBrowsersSync() {
  for (const p of [...live]) p.killSync();
}

const pidGone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e?.code === 'ESRCH'; } };

const DEPS = {
  spawn: nodeSpawn,
  readPort: readPortFile,
  version: browserVersion,
  openSocket: (url) => new WebSocket(url),
  sleep: delay,
  reap: reapProfile,
  reapSync: reapProfileSync,
  kill: (pid) => process.kill(pid, 'SIGKILL'),
  pidGone,
};

/**
 * 用法：new BrowserProc(options)，再 await start()。start 失败时先收干净再抛；start 途中也可以 close()。
 * options：browserPath、args（完整参数，含 --user-data-dir=<dir>）、dir；
 *   tmp = 随浏览器一起删掉的临时根目录（持久配置档不给）；
 *   boxed = { child, port, release }：进程已经由沙箱起好、端口由我们指定，release 在浏览器没了之后叫一次；
 *   timeoutMs / graceMs / deps 只给测试换。
 */
export class BrowserProc {
  port = 0;
  cdpBase = '';
  pid = 0;            // 真浏览器的进程号（问浏览器自己要的）；沙箱里的不问，那是它自己命名空间里的号
  adopted = false;    // 启动器已经退出，浏览器是另一个进程
  child = null;
  #o; #d;
  #ws = null;
  #wsPath = '';       // 浏览器自己的标识，重连时靠它认出端口已经换了主人
  #nextId = 1;
  #started = false;
  #exit = null;       // 子进程的 { code, signal }
  #spawnError = null;
  #lost = false;      // 已知浏览器没了，正在收残留
  #gone = false;
  #closing = null;
  #checking = null;
  #fns = [];

  constructor({ tmp = '', boxed = null, timeoutMs = START_MS, graceMs = RELAUNCH_GRACE_MS, deps = {}, ...rest }) {
    this.#o = { ...rest, tmp, boxed, timeoutMs, graceMs };
    this.#d = { ...DEPS, ...deps };
  }

  get #childRunning() { return Boolean(this.child) && !this.#exit && !this.#spawnError; }
  get #linked() { return this.#ws?.readyState === 1; }
  get alive() { return !this.#lost && !this.#gone && !this.#closing && (this.#childRunning || this.#linked); }

  /** 浏览器确实没了时叫一次；已经没了就当场叫。 */
  onExit(fn) { if (this.#gone) fn(); else this.#fns.push(fn); }

  #die() {
    if (this.#gone) return;
    this.#gone = true;
    live.delete(this);
    try { this.#ws?.close(); } catch {}
    this.#ws = null;
    const release = this.#o.boxed?.release;
    for (const fn of [...(release ? [release] : []), ...this.#fns.splice(0)]) { try { fn(); } catch (e) { console.warn('[browser-proc] onExit:', e?.message || e); } }
  }

  async start() {
    try { await this.#launch(); } catch (e) { await this.#abandon(); throw e; }
    return this;
  }

  async #launch() {
    const { browserPath, args, dir, boxed, timeoutMs, graceMs } = this.#o;
    live.add(this);
    this.child = boxed ? boxed.child : this.#d.spawn(browserPath, args, { stdio: 'ignore', windowsHide: true, env: browserEnv() });
    // spawn 失败是异步的 'error' 事件，没人听会打死整个进程；进程起来之后的 'error'（kill 失败之类）不代表它没了
    this.child.on('error', (e) => { if (!this.child.pid) this.#spawnError = e; });
    this.child.on('exit', (code, signal) => this.#onChildExit(code, signal));
    if (this.child.exitCode != null || this.child.signalCode != null) this.#onChildExit(this.child.exitCode, this.child.signalCode);

    let deadline = Date.now() + timeoutMs, waived = false, v = null;
    while (Date.now() < deadline) {
      this.#assertStarting();
      if (this.#exit && !waived) { waived = true; deadline = Math.min(deadline, Date.now() + graceMs); }
      // 沙箱里的：端口是我们指定的，配置档里的端口文件一眼都不看——那是成员自己能写的文件，写上别人的端口就把我们引过去了
      const at = boxed ? { port: boxed.port, wsPath: '' } : this.#d.readPort(dir);
      const got = at && await this.#d.version(at.port, 800);
      if (got && sameBrowser(got, at)) { v = got; this.port = at.port; this.#wsPath = wsPathOf(got); break; }
      await this.#d.sleep(100);
    }
    this.#assertStarting();
    if (!v) throw new Error(this.#exit ? '浏览器进程在暴露调试端口前已退出（退出码 0，配置档可能被另一个浏览器占用）' : '等待浏览器调试端口超时');
    this.cdpBase = `http://127.0.0.1:${this.port}`;
    try { await this.#connect(); } catch (e) { if (!this.#childRunning) throw e; }
    this.#assertStarting();
    if (!this.pid && !boxed && this.#childRunning) this.pid = this.child.pid || 0;
    this.adopted = Boolean(this.#exit);
    this.#started = true;
    // 端口刚到手、连接又断了：按「连接没了」重新核对，别把已经没了的浏览器交出去
    if (this.adopted && !this.#linked) { await this.#recheck(); if (this.#gone) throw new Error('浏览器启动后随即退出了'); }
  }

  #assertStarting() {
    if (this.#closing || this.#gone) throw new Error('浏览器在启动途中被关闭');
    if (this.#spawnError) throw new Error('浏览器启动失败：' + (this.#spawnError.message || this.#spawnError), { cause: this.#spawnError });
    const x = this.#exit;
    if (x && x.code !== 0) throw new Error(`浏览器进程在暴露调试端口前已退出（${x.signal ? '信号 ' + x.signal : '退出码 ' + x.code}）`);
  }

  // 启动失败的出口：先收干净再把错误抛出去
  async #abandon() {
    if (this.#closing) return this.#closing;
    if (this.#childRunning) { try { this.child.kill('SIGKILL'); } catch {} }
    if (!this.#o.boxed) await this.#d.reap(this.#o.dir, this.#o.browserPath);
    if (this.#o.tmp) await removeProfileDir(this.#o.tmp);
    this.#die();
  }

  #onChildExit(code, signal) {
    if (this.#exit) return;
    this.#exit = { code, signal };
    if (!this.#started || this.#gone || this.#closing) return;
    if (code !== 0) { void this.#check(() => this.#bury()); return; }
    // 端口先到、启动器后退：从此改看连接；连接也断了就是真的退出了
    this.adopted = true;
    if (!this.#linked) void this.#recheck();
  }

  // 浏览器级连接：一直留着，接管之后它就是「浏览器还在」的凭据
  async #connect() {
    const ws = this.#d.openSocket(`ws://127.0.0.1:${this.port}${this.#wsPath}`);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('连接浏览器调试端口超时')); }, 3000);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('连接浏览器调试端口失败')); });
      ws.addEventListener('close', () => { clearTimeout(t); reject(new Error('浏览器调试连接断开')); });
    });
    if (this.#gone) { try { ws.close(); } catch {} return; }
    this.#ws = ws;
    ws.addEventListener('close', () => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      if (this.#started && !this.#gone && !this.#closing) void this.#recheck();
    });
    if (this.pid || this.#o.boxed) return;
    const r = await this.#ask('SystemInfo.getProcessInfo').catch(() => null);
    const id = Number(r?.processInfo?.find?.((p) => p.type === 'browser')?.id);
    if (Number.isInteger(id) && id > 0 && id !== process.pid) this.pid = id;
  }

  // 端口上应答的还是不是当初那个浏览器
  async #answers(ms) {
    const v = await this.#d.version(this.port, ms);
    return Boolean(v) && wsPathOf(v) === this.#wsPath;
  }

  #ask(method, ms = 2000) {
    const ws = this.#ws, id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const done = (fn, x) => { clearTimeout(t); ws.removeEventListener('message', onMessage); ws.removeEventListener('close', onClose); fn(x); };
      const onClose = () => done(reject, new Error('浏览器调试连接断开'));
      const onMessage = (ev) => {
        let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
        if (m.id === id) done(m.error ? reject : resolve, m.error ? new Error(m.error.message) : m.result);
      };
      const t = setTimeout(() => done(reject, new Error(method + ' 超时')), ms);
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose);
      ws.send(JSON.stringify({ id, method }));
    });
  }

  // 核对与善后同一时间只做一份，close() 会等它
  #check(work) {
    this.#checking ||= work().finally(() => { this.#checking = null; });
    return this.#checking;
  }

  // 连接断了：再问一次版本接口。还应答就重连；不应答、子进程又早退了，才算浏览器没了
  #recheck() {
    return this.#check(async () => {
      for (let i = 0; i < 3; i++) {
        const there = await this.#answers(1500);
        if (this.#gone || this.#closing) return;
        if (!there) break;
        try { await this.#connect(); return; } catch { await this.#d.sleep(200); }
      }
      if (!this.#childRunning) await this.#bury();
    });
  }

  // 根进程没了，子进程可能还挂着：先收干净，再宣布退出。宣布之后同一个配置档随时会有新的浏览器，不许再按目录收
  async #bury() {
    if (this.#gone || this.#closing) return;
    this.#lost = true;
    if (!this.#o.boxed) await this.#d.reap(this.#o.dir, this.#o.browserPath);
    if (!this.#closing) this.#die();
  }

  async #until(cond, ms) {
    const deadline = Date.now() + ms;
    while (!cond()) {
      if (Date.now() >= deadline) return false;
      await this.#d.sleep(50);
    }
    return true;
  }

  /** 体面退出，退不掉就硬收；幂等，永不抛。返回时进程与临时目录都已收干净（尽力）。 */
  close() {
    this.#closing ||= (async () => {
      await this.#checking;
      if (!this.#gone && !this.#lost && !this.#linked && this.port && await this.#answers(800)) await this.#connect().catch(() => {});
      let clean = false;
      if (this.#linked) {
        // 先让浏览器自己退出，Cookie 与本地存储才落得了盘
        try { this.#ws.send(JSON.stringify({ id: this.#nextId++, method: 'Browser.close' })); } catch {}
        clean = await this.#until(() => !this.#childRunning && !this.#linked, CLOSE_GRACE_MS);
      }
      if (this.#childRunning) {
        try { this.child.kill('SIGKILL'); } catch {}
        await this.#until(() => !this.#childRunning, 1000);
      }
      const { boxed, dir, browserPath, tmp } = this.#o;
      if (!boxed && !this.#gone && (this.adopted || !clean)) {
        // 连接先断、进程后退：等它把数据写完再收
        if (clean && this.pid) await this.#until(() => this.#d.pidGone(this.pid), 3000);
        await this.#d.reap(dir, browserPath);
      }
      if (tmp) await removeProfileDir(tmp);
    })().catch((e) => console.warn('[browser-proc] close:', e?.message || e)).finally(() => this.#die());
    return this.#closing;
  }

  /** 进程退出处理器里用：同步、不等。 */
  killSync() {
    if (this.#gone) return;
    const { boxed, dir, browserPath, tmp } = this.#o;
    try {
      if (this.#childRunning) this.child.kill('SIGKILL');
      else if (!boxed) {
        // 连接还在，进程号就还是它的；连接断了号可能已经给了别人，改按配置档收
        if (this.#linked && this.pid) this.#d.kill(this.pid);
        else if (this.#exit) this.#d.reapSync(dir, browserPath);
      }
    } catch { /* 已经退了 */ }
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* 还锁着，留给收尸脚本 */ } }
    this.#die();
  }
}

/** 起一个浏览器并等到调试端口能用，参数同 BrowserProc。 */
export const startBrowser = (options) => new BrowserProc(options).start();
