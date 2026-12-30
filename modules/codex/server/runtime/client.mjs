// AppServerClient：一个 `codex app-server` 进程一条 stdio JSON-RPC 连接——起进程、握手、请求、
// 通知与服务端请求分发、崩溃退避、优雅停止。一轮对话怎么映射在 turn.mjs。
//
// 握手：initialize -> initialized；之后 thread/start | thread/resume、turn/start -> item/* -> turn/completed。
// 服务端请求（同时带 id 与 method 的消息）必须回一次 result 或 error，否则那一轮会一直挂着。

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';
import { forgetResolvedCodex, resolveCodex, spawnAppServer } from './binary.mjs';
import { buildChildEnv, egressNow } from './env.mjs';

export const METHOD_NOT_FOUND = -32601;
const CLIENT_INFO = { name: 'claude_bridge', title: 'Bridge', version: '1.0.0' };
// experimentalApi 打开 thread/queue/list、collaborationMode 等接口；退订的三种通知 bridge 用不上，只会刷屏。
// 不声明 requestAttestation：声明了服务端就会发 attestation/generate，而 bridge 没有可给的证明。
export const CLIENT_CAPABILITIES = Object.freeze({
  experimentalApi: true,
  optOutNotificationMethods: ['turn/moderationMetadata', 'app/list/updated', 'remoteControl/status/changed'],
});

const MAX_FAILURES = 5;
const BACKOFF_MAX_MS = 60_000;
// 退避剩余时间不长就让请求等着，长了直接报错，免得界面干等一分钟。
const BACKOFF_WAIT_MS = 5_000;
// 起来后这么快就退出也算一次启动失败（配置坏、登录态坏时常见），否则崩溃循环永远退避不起来。
const STABLE_AFTER_MS = 10_000;
const GRACEFUL_STOP_MS = 8_000;

export function messageOf(error, fallback = 'Codex App Server 错误') {
  if (typeof error === 'string' && error) return error;
  return error?.message || error?.error?.message || fallback;
}

/** 请求被拒时带上 JSON-RPC 错误码；-32601 表示这个 Codex 版本没有该方法，调用方据此降级。 */
export function isMethodNotFound(error) {
  return error?.code === METHOD_NOT_FOUND;
}

export function backoffDelay(failures) {
  if (failures <= 0) return 0;
  return Math.min(BACKOFF_MAX_MS, 1000 * 2 ** (failures - 1));
}

const V1_DENIED = { denied: { rejection: 'Bridge declined this request: no one is available to approve it.' } };

/**
 * 没有处理器接手时的安全默认：审批一律拒绝、提问空答、动态工具报不支持，保证 Codex 不会卡在等回复上。
 * @returns {{ result: any } | { error: { code:number, message:string } }}
 */
export function defaultServerResponse(method) {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { result: { decision: 'decline' } };
    case 'item/permissions/requestApproval':
      return { result: { permissions: {}, scope: 'turn' } };
    case 'item/tool/requestUserInput':
      return { result: { answers: {} } };
    case 'mcpServer/elicitation/request':
      return { result: { action: 'decline' } };
    case 'item/tool/call':
      return { result: { contentItems: [{ type: 'inputText', text: 'not supported' }], success: false } };
    case 'currentTime/read':
      return { result: { currentTimeAt: Math.floor(Date.now() / 1000) } };
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { result: { decision: V1_DENIED } };
    case 'account/chatgptAuthTokens/refresh':
      return { error: { code: -32000, message: 'Bridge does not manage ChatGPT tokens for this client' } };
    case 'attestation/generate':
      return { error: { code: -32000, message: 'Bridge cannot provide attestation' } };
    default:
      return { error: { code: METHOD_NOT_FOUND, message: `Bridge does not support ${method || 'this request'}` } };
  }
}

const isReply = (value) => !!value && typeof value === 'object'
  && (Object.hasOwn(value, 'result') || (Object.hasOwn(value, 'error') && value.error));

// 处理器返回裸结果（比如直接回 {decision:'accept'}）会被当成「不接手」落到安全默认，审批悄悄变拒绝；
// 这种写法错误只能靠日志发现，每种方法提示一次。
const warnedShapes = new Set();
function warnNotReply(method, value) {
  if (value === undefined || value === null || warnedShapes.has(method)) return;
  warnedShapes.add(method);
  console.warn(`[codex] ${method} 的处理器返回值不是 {result} 或 {error}，已交给下一级处理：`, value);
}

// 子进程连同它拉起的 MCP 服务器一起结束。Windows 只认 taskkill /T；其余平台进程以 detached 起，杀整组。
function killTree(proc, { sync = false } = {}) {
  const pid = proc?.pid;
  if (!pid) return Promise.resolve();
  if (process.platform === 'win32') {
    const args = ['/PID', String(pid), '/T', '/F'];
    if (sync) {
      try { spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 5_000 }); } catch {}
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let killer;
      try { killer = spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' }); } catch { resolve(); return; }
      const timer = setTimeout(() => { try { killer.kill(); } catch {} resolve(); }, 5_000);
      timer.unref?.();
      killer.once('error', () => { clearTimeout(timer); resolve(); });
      killer.once('close', () => { clearTimeout(timer); resolve(); });
    });
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch {} }
  return Promise.resolve();
}

const delay = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

export class AppServerClient {
  /**
   * @param {object} [options]
   * @param {string} [options.id]     实例 id（号池里就是账号 id）；默认 'local'
   * @param {string|null} [options.home] CODEX_HOME；null = 沿用环境里的或默认 ~/.codex
   * @param {'local'|'pool'} [options.inherit] 子进程环境怎么继承，见 env.mjs
   * @param {Record<string,string>} [options.env] 额外环境变量，最后覆盖
   * @param {string} [options.label]
   * @param {(req:{id:any, method:string, params:object}, client:AppServerClient) => ({result:any}|{error:object}|undefined|Promise<any>)} [options.onServerRequest]
   *   进程级服务端请求处理器（线程处理器之后、安全默认之前）；返回 undefined 表示不接手
   * @param {(method:string, params:object) => void} [options.onNotification] 不带 threadId 的通知
   * @param {object} [options.seat]   成员沙箱里的进程：哪个成员在哪个号上（member/seats.mjs）；别的实例没有
   * @param {() => Promise<import('node:child_process').ChildProcess>} [options.launch] 换掉起进程那一步（进沙箱）
   * @param {(id:string) => Promise<boolean>} [options.vouch] 它报上来的新线程号收不收（成员沙箱里的进程才有：它说的不能全信）
   */
  constructor({ id = 'local', home = null, inherit = 'local', env = null, label = '', onServerRequest = null, onNotification = null, stableAfterMs = STABLE_AFTER_MS, seat = null, launch = null, vouch = null } = {}) {
    this.id = id;
    this.home = home || null;
    this.inherit = inherit;
    this.envExtra = env;
    this.label = label || id;
    this.seat = seat;
    this.launch = launch;
    this.vouch = vouch;
    this.onServerRequest = onServerRequest;
    this.proc = null;
    this.reader = null;
    this.ready = false;
    this.starting = null;
    this.stopping = null;
    this.nextId = 1;
    this.pending = new Map();
    this.turns = new Map(); // threadId -> active bridge turn
    // threadId -> { supersede() }：Codex 的轮已停下、bridge 还在等用户答提问（agents/codex/ask-wait.mjs）。线程仍算占着
    this.holds = new Map();
    this.loadedThreads = new Set();
    // 此刻有轮在跑的线程，按 Codex 自己的通知记：没人认领的轮（目标续跑、子 agent）不在 turns 里，换进程前也得等它们
    this.runningThreads = new Set();
    this.stderrTail = [];
    this.serverRequests = new Map(); // 本连接上还没回复的服务端请求
    this.threadRequestHandlers = new Map();
    this.threadSubscribers = new Map();
    this.processSubscribers = new Set();
    if (onNotification) this.processSubscribers.add(onNotification);
    this.accountEvents = new Map(); // account/* 最近一次推送
    this.failures = 0;
    this.nextStartAt = 0;
    this.lastError = null;
    this.readyAt = 0;
    this.stableAfterMs = stableAfterMs;
    this.stableTimer = null;
    this.expectedExit = null;
    this.retired = false;   // 移出实例表了：手里还拿着它的，不能再把进程起回来
    this.after = null;      // 接替一个正在停的实例：等它停完才起，两个进程不能同时开着一个目录
  }

  async ensureStarted() {
    if (this.after) { try { await this.after; } catch {} this.after = null; }
    // stop() 一开始就把 ready 置 false，停止窗口内来的请求在这里等旧进程退干净，再懒启动新的
    if (this.stopping) await this.stopping;
    // 已移出实例表的（删号、停用、冻结）：手里还拿着它的请求不能再把进程起回来——没人管得到这个进程，它还占着要删的目录
    if (this.retired) throw Object.assign(new Error('该账号的 Codex 进程已停止'), { code: 'CODEX_RETIRED' });
    if (this.ready && this.proc) return;
    if (this.starting) return this.starting;
    const wait = this.nextStartAt - Date.now();
    if (wait > BACKOFF_WAIT_MS) {
      const error = new Error(`Codex App Server 启动失败，${Math.ceil(wait / 1000)} 秒后重试：${this.lastError?.message || ''}`);
      error.code = 'CODEX_BACKOFF';
      throw error;
    }
    this.starting = (async () => {
      if (wait > 0) await delay(wait);
      try {
        await this._spawnAndInitialize();
      } catch (error) {
        this._recordFailure(error);
        throw error;
      }
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  _recordFailure(error) {
    this.failures += 1;
    this.nextStartAt = Date.now() + backoffDelay(this.failures);
    this.lastError = {
      message: messageOf(error),
      stderr: this.stderrTail.join('').trim().slice(-2000),
      at: new Date().toISOString(),
    };
  }

  /** 人工重试（例如修好配置或重新登录后）：清掉退避与 error 标记。 */
  resetBackoff() {
    this.failures = 0;
    this.nextStartAt = 0;
    this.lastError = null;
  }

  status() {
    let state = 'stopped';
    if (this.stopping) state = 'stopping';
    else if (this.ready && this.proc) state = 'ready';
    else if (this.starting) state = 'starting';
    else if (this.failures >= MAX_FAILURES) state = 'error';
    else if (this.failures > 0 && this.nextStartAt > Date.now()) state = 'backoff';
    return {
      id: this.id,
      label: this.label,
      home: this.home,
      state,
      pid: this.proc?.pid || null,
      failures: this.failures,
      lastError: this.lastError,
      nextStartAt: this.nextStartAt > Date.now() ? this.nextStartAt : null,
      readyAt: this.ready ? this.readyAt : null,
      activeTurns: this.turns.size,
      loadedThreads: this.loadedThreads.size,
      pendingServerRequests: this.serverRequests.size,
      version: this.version || null,
      binFile: this.proc ? this.binFile || null : null,
    };
  }

  async _spawnAndInitialize() {
    let proc;
    // 这个进程带着哪个代理出口起的：环境变量只在起的那一刻继承，出口变了要换进程（runtime/updater.mjs）。
    // 沙箱里的（launch）出口按连接现取，不用换
    this.egress = this.launch ? null : egressNow();
    try {
      if (this.home) mkdirSync(this.home, { recursive: true });
      proc = this.launch ? await this.launch() : spawnAppServer({
        // app-server 把启动目录下的 .codex 当项目级目录加载技能：用户主目录下那个就是真 ~/.codex，
        // 独立 home 的实例（号池、测试）从自己的 home 起，才不会读到本机账号的东西
        cwd: this.home || os.homedir(),
        env: buildChildEnv({ home: this.home, inherit: this.inherit, extra: this.envExtra }),
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      forgetResolvedCodex();
      throw new Error('Codex App Server 启动失败：' + messageOf(error));
    }

    this.proc = proc;
    // 这个进程跑的是哪份程序：Codex 程序有新版时（runtime/updater.mjs）按它判断要不要换
    this.binFile = resolveCodex().file;
    this.ready = false;
    this.readyAt = 0;
    this.stderrTail = [];
    this.loadedThreads.clear();
    this.reader = createInterface({ input: proc.stdout });
    this.reader.on('line', (line) => this._handleLine(line));
    proc.stdin?.once('error', (error) => this._handleExit(proc, 'Codex App Server stdin 错误：' + messageOf(error)));
    proc.stderr?.on('data', (data) => {
      this.stderrTail.push(String(data));
      if (this.stderrTail.length > 40) this.stderrTail.shift();
    });
    proc.once('error', (error) => this._handleExit(proc, 'Codex App Server 进程错误：' + messageOf(error)));
    proc.once('close', (code) => {
      const tail = this.stderrTail.join('').trim().slice(-700);
      const suffix = tail ? '：' + tail : '';
      this._handleExit(proc, `Codex App Server 已退出${code == null ? '' : `（${code}）`}${suffix}`);
    });

    try {
      const init = await this._requestRaw('initialize', { clientInfo: CLIENT_INFO, capabilities: CLIENT_CAPABILITIES }, 20_000);
      // userAgent 形如 「claude_bridge/0.171.0 (Windows 10.0.26200; x86_64) …」：斜杠后那段是这个进程的 Codex 版本（设置页显示）
      this.version = /^[^/\s]+\/(\S+)/.exec(String(init?.userAgent || ''))?.[1] || this.version || null;
      this._notify('initialized', {});
      this.ready = true;
      this.readyAt = Date.now();
      // 稳定跑满一段时间才算「连续失败」断了：零散的旧失败不能和新失败凑数进 error
      clearTimeout(this.stableTimer);
      this.stableTimer = setTimeout(() => {
        if (this.proc === proc && this.ready) this.resetBackoff();
      }, this.stableAfterMs);
      this.stableTimer.unref?.();
    } catch (error) {
      this.expectedExit = proc;
      try { proc.kill(); } catch {}
      if (this.proc === proc) this._handleExit(proc, 'Codex App Server 初始化失败');
      throw new Error('Codex App Server 初始化失败：' + messageOf(error));
    }
  }

  _handleExit(proc, reason) {
    if (this.proc !== proc) return;
    const expected = this.expectedExit === proc;
    const wasReady = this.ready;
    const uptime = this.readyAt ? Date.now() - this.readyAt : 0;
    clearTimeout(this.stableTimer);
    this.stableTimer = null;
    this.readyAt = 0;
    this.expectedExit = null;
    this.proc = null;
    this.ready = false;
    this.loadedThreads.clear();
    this.runningThreads.clear();
    this.serverRequests.clear();
    forgetResolvedCodex();
    try { this.reader?.close(); } catch {}
    this.reader = null;

    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    this.pending.clear();
    for (const turn of [...this.turns.values()]) turn.finish('failed', reason);
    this.turns.clear();

    // 启动阶段的失败由 ensureStarted 记账；这里只管跑起来之后的退出。计划内停止不记失败，
    // 但跑稳过的（包括停止前跑稳的）照样清零。
    if (uptime >= this.stableAfterMs) this.resetBackoff();
    else if (!expected && wasReady) this._recordFailure(new Error(reason));
  }

  _handleLine(line) {
    const raw = String(line || '').trim();
    if (!raw) return;
    let message;
    try { message = JSON.parse(raw); } catch { return; }

    if (message.id != null && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(message.error.message || JSON.stringify(message.error));
        error.code = message.error.code;
        error.data = message.error.data;
        error.method = pending.method;
        pending.reject(error);
      } else pending.resolve(message.result);
      return;
    }

    if (message.id != null && message.method) {
      this._handleServerRequest(message);
      return;
    }
    if (message.method) this._handleNotification(message.method, message.params || {});
  }

  /**
   * 给某线程挂服务端请求处理器：fn({id, method, params}, client) 返回 {result} / {error} / 二者之一的 Promise；
   * 返回 undefined 或抛错就落到下一级。同一线程可以挂多个，后挂的先问，再到进程级处理器、安全默认。
   * 返回值用来注销，只摘自己挂的那一个，别人的照旧。
   */
  setThreadRequestHandler(threadId, fn) {
    if (!threadId || typeof fn !== 'function') return () => {};
    const entry = { fn };
    let list = this.threadRequestHandlers.get(threadId);
    if (!list) this.threadRequestHandlers.set(threadId, (list = []));
    list.push(entry);
    return () => {
      const at = list.indexOf(entry);
      if (at >= 0) list.splice(at, 1);
      if (!list.length && this.threadRequestHandlers.get(threadId) === list) this.threadRequestHandlers.delete(threadId);
    };
  }

  /** 摘掉某线程上的 fn（不给 fn 就全摘）。 */
  clearThreadRequestHandler(threadId, fn) {
    const list = this.threadRequestHandlers.get(threadId);
    if (!list) return;
    if (fn) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].fn === fn) list.splice(i, 1);
    } else list.length = 0;
    if (!list.length) this.threadRequestHandlers.delete(threadId);
  }

  threadRequestHandlerCount(threadId) {
    return this.threadRequestHandlers.get(threadId)?.length || 0;
  }

  _handleServerRequest(message) {
    const { id, method } = message;
    const params = message.params || {};
    const proc = this.proc;
    this.serverRequests.set(id, { method, params, threadId: params.threadId || null, at: Date.now() });
    let replied = false;
    const reply = (out) => {
      if (replied) return;
      replied = true;
      // 服务端请求 id 每条连接从 0 重新数：进程重启后迟到的回复不能写给新连接
      if (this.proc !== proc) return;
      this.serverRequests.delete(id);
      try {
        if (out.error) this.respondError(id, out.error);
        else this.respond(id, out.result);
      } catch {}
    };
    const threadList = params.threadId ? this.threadRequestHandlers.get(params.threadId) : null;
    const handlers = threadList ? threadList.map((entry) => entry.fn).reverse() : [];
    if (this.onServerRequest) handlers.push(this.onServerRequest);
    const request = { id, method, params };

    const attempt = (index) => {
      if (index >= handlers.length) { reply(defaultServerResponse(method)); return; }
      let out;
      try { out = handlers[index](request, this); } catch { attempt(index + 1); return; }
      const settle = (value) => {
        if (isReply(value)) { reply(value); return; }
        warnNotReply(method, value);
        attempt(index + 1);
      };
      if (out && typeof out.then === 'function') out.then(settle, () => attempt(index + 1));
      else settle(out);
    };
    attempt(0);
  }

  respond(id, result) {
    this._send({ id, result: result ?? null });
  }

  /** error 是 {code, message, data?} 对象（不是分开的 code、message 参数）。 */
  respondError(id, error) {
    const code = Number.isInteger(error?.code) ? error.code : -32000;
    this._send({ id, error: { code, message: messageOf(error, 'Bridge rejected this request'), ...(error?.data !== undefined ? { data: error.data } : {}) } });
  }

  /** 订阅某线程的全部通知（包括 turn.mjs 已经映射过的那些）；返回取消函数。 */
  subscribeThread(threadId, fn) {
    if (!threadId || typeof fn !== 'function') return () => {};
    let set = this.threadSubscribers.get(threadId);
    if (!set) this.threadSubscribers.set(threadId, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (!set.size && this.threadSubscribers.get(threadId) === set) this.threadSubscribers.delete(threadId);
    };
  }

  /** 订阅不带 threadId 的通知（含 account/*）；返回取消函数。 */
  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    this.processSubscribers.add(fn);
    return () => this.processSubscribers.delete(fn);
  }

  _handleNotification(method, params) {
    if (params.threadId) {
      if (method === 'turn/started') this.runningThreads.add(params.threadId);
      else if (method === 'turn/completed' || method === 'thread/closed' || method === 'thread/deleted') this.runningThreads.delete(params.threadId);
    }
    if (method === 'serverRequest/resolved' && params.requestId != null) this.serverRequests.delete(params.requestId);
    if (params.threadId) {
      this._onThreadNotification(method, params);
      for (const fn of [...(this.threadSubscribers.get(params.threadId) || [])]) {
        try { fn(method, params); } catch {}
      }
      return;
    }
    if (typeof method === 'string' && method.startsWith('account/')) {
      this.accountEvents.set(method, { params, at: Date.now() });
    }
    for (const fn of [...this.processSubscribers]) {
      try { fn(method, params); } catch {}
    }
  }

  // 一轮内事件的映射由子类做（turn.mjs）。
  _onThreadNotification() {}

  _send(message) {
    if (!this.proc?.stdin?.writable) throw new Error('Codex App Server 未运行');
    this.proc.stdin.write(JSON.stringify(message) + '\n', 'utf8');
  }

  _notify(method, params) {
    this._send({ method, params });
  }

  notify(method, params = {}) {
    this._notify(method, params);
  }

  _requestRaw(method, params, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 请求超时`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this._send({ method, id, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async request(method, params, timeoutMs) {
    await this.ensureStarted();
    return this._requestRaw(method, params, timeoutMs);
  }

  /**
   * 停进程。graceful：有轮在跑就拒绝（返回 false）；否则关 stdin 等它自己退出，超时才连子进程一起杀。
   * 非 graceful：立即连子进程一起杀。停完下一次请求照常懒启动；retire = 停了就作废，不再启动（移出实例表用）。
   */
  async stop({ graceful = true, timeoutMs = GRACEFUL_STOP_MS, retire = false } = {}) {
    if (graceful && (this.turns.size || this.holds.size)) return false;
    if (this.stopping) { this.retired ||= retire; await this.stopping; return true; }
    if (this.starting) { try { await this.starting; } catch {} }
    if (graceful && (this.turns.size || this.holds.size)) return false;
    // 过了这一步一定会停。要赶在停之前标上：停止窗口里到的请求会等它停完再起新进程
    this.retired ||= retire;
    // 自己还没起、在等上一个停完的：也要等到那一个停完才算停了，否则接着来的第三个会和最早那个同时开着一个目录
    if (this.after) { try { await this.after; } catch {} this.after = null; }
    const proc = this.proc;
    if (!proc) return true;
    this.expectedExit = proc;
    // 从这一刻起不再往旧进程写新请求：ensureStarted 会等停完再起新进程
    this.ready = false;
    // 进程一停这些线程就不在了：停止窗口里来的消息要重新载线程，备用空线程也不能再交出去
    this.loadedThreads.clear();
    this.stopping = (async () => {
      const exited = new Promise((resolve) => {
        if (proc.exitCode != null || proc.signalCode != null) resolve();
        else proc.once('close', resolve);
      });
      let clean = false;
      if (graceful) {
        try { proc.stdin?.end(); } catch {}
        clean = await Promise.race([exited.then(() => true), delay(timeoutMs).then(() => false)]);
      }
      if (!clean) {
        await killTree(proc);
        await Promise.race([exited, delay(3_000)]);
      }
      this._handleExit(proc, 'Codex App Server 已停止');
    })().finally(() => { this.stopping = null; });
    await this.stopping;
    return true;
  }

  /** bridge 退出时用：同步杀掉整棵进程树，不等任何回调。 */
  killSync() {
    const proc = this.proc;
    if (!proc) return;
    this.expectedExit = proc;
    killTree(proc, { sync: true });
    this._handleExit(proc, 'Codex App Server 已关闭');
  }

  shutdown() {
    const proc = this.proc;
    if (!proc) return;
    this.expectedExit = proc;
    this._handleExit(proc, 'Codex App Server 已关闭');
    try { proc?.stdin?.end(); } catch {}
    try { proc?.kill(); } catch {}
  }
}
