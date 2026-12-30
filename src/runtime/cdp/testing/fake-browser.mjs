// 测试用的假浏览器：子进程、端口文件、版本接口、浏览器级连接都由用例摆布，喂给 BrowserProc 的 deps。
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';

export const DIR = path.join(os.tmpdir(), 'bridge-proc-test', 'profile');
export const WS_PATH = '/devtools/browser/one';

class Child extends EventEmitter {
  pid = 4242; exitCode = null; signalCode = null; kills = 0;
  exit(code, signal = null) { this.exitCode = code; this.signalCode = signal; this.emit('exit', code, signal); }
  kill() { this.kills++; if (this.exitCode == null && this.signalCode == null) setImmediate(() => this.exit(null, 'SIGKILL')); return true; }
}

class Socket extends EventTarget {
  readyState = 0; sent = [];
  constructor(world) {
    super();
    this.world = world;
    world.sockets.push(this);
    setImmediate(() => { if (world.up) { this.readyState = 1; this.dispatchEvent(new Event('open')); } else { this.readyState = 3; this.dispatchEvent(new Event('error')); } });
  }
  send(text) {
    const { id, method } = JSON.parse(text);
    this.sent.push(method);
    if (method === 'SystemInfo.getProcessInfo') this.reply(id, { processInfo: [{ type: 'GPU', id: 9 }, { type: 'browser', id: 7777 }] });
    if (method === 'Browser.close') setImmediate(() => { this.world.quit(); this.close(); });
  }
  reply(id, result) { setImmediate(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) }))); }
  close() { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.dispatchEvent(new Event('close'))); }
}

// 一个假浏览器：port 出现之前读不到端口文件；up = 调试端口在不在应答
export function world(extra = {}) {
  const w = {
    child: new Child(), port: 0, up: false, wsPath: WS_PATH, sockets: [], reaped: [], killed: [], asked: [], exits: 0,
    quit() { w.up = false; if (w.child.exitCode == null && w.child.signalCode == null) w.child.exit(0); },
    listen(port = 5001) { w.port = port; w.up = true; },
  };
  w.deps = {
    spawn: () => w.child,
    readPort: () => (w.port ? { port: w.port, wsPath: WS_PATH } : null),
    version: async (port) => { w.asked.push(port); return w.up ? { webSocketDebuggerUrl: `ws://127.0.0.1:${port}${w.wsPath}` } : null; },
    openSocket: () => new Socket(w),
    reap: async (dir) => { w.reaped.push(dir); w.up = false; for (const s of w.sockets) s.close(); return 1; },
    reapSync: (dir) => { w.reaped.push(dir); return 1; },
    kill: (pid) => { w.killed.push(pid); },
    pidGone: () => true,
    ...extra,
  };
  w.options = { browserPath: 'msedge.exe', args: [], dir: DIR, timeoutMs: 3000, graceMs: 600, deps: w.deps };
  return w;
}
