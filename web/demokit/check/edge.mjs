// 无头 Edge + CDP（零依赖，Node 24 自带 WebSocket）。默认真 GPU（不加 swiftshader），WebGL / WebGPU / backdrop-filter 都按真机路径画。
// 收尸：用完按进程树整棵杀掉（taskkill /T），临时用户目录删掉；整个检测另有总时限，超时自己退出，不留孤儿浏览器。
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE_PATHS = [
  process.env.DEMOKIT_EDGE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchEdge({ headed = false } = {}) {
  const exe = EDGE_PATHS.find((p) => existsSync(p));
  if (!exe) throw new Error('找不到 Edge（可用环境变量 DEMOKIT_EDGE 指定 msedge.exe）');
  const profile = mkdtempSync(join(tmpdir(), 'demokit-edge-'));
  const args = [
    headed ? null : '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--mute-audio',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--hide-scrollbars', '--enable-unsafe-webgpu', '--allow-file-access-from-files', '--window-size=1400,1000', 'about:blank',
  ].filter(Boolean);
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: true });
  const kill = () => {
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
    for (let i = 0; i < 5; i++) { try { rmSync(profile, { recursive: true, force: true }); break; } catch { spawnSync('cmd', ['/c', 'ping -n 2 127.0.0.1 >nul'], { stdio: 'ignore', windowsHide: true }); } }
  };
  // 端口给 0，浏览器自己挑空端口写进 DevToolsActivePort：不和本机别的服务撞
  const portFile = join(profile, 'DevToolsActivePort');
  let line = null;
  for (let i = 0; i < 120 && !line; i++) {
    await sleep(125);
    try { const t = readFileSync(portFile, 'utf8').split('\n'); if (t[0] && t[1]) line = t; } catch {}
  }
  if (!line) { kill(); throw new Error('Edge 没有起来（15 秒内没写出调试端口）'); }
  const ws = new WebSocket(`ws://127.0.0.1:${line[0].trim()}${line[1].trim()}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('连不上 Edge 的调试端口')); });
  const cdp = new CDP(ws);
  // Node 的 WebSocket 不保活进程：等浏览器回话期间进程可能被判定无事可做直接退出
  const keep = setInterval(() => {}, 1000);
  return {
    pid: child.pid,
    newPage: (opts) => newPage(cdp, opts),
    async close() { clearInterval(keep); try { ws.close(); } catch {} kill(); },
  };
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.handlers = new Set();
    ws.onmessage = (e) => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : e.data.toString());
      if (m.id != null) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        m.error ? p.rej(new Error(`${p.method}: ${m.error.message}`)) : p.res(m.result);
      } else for (const h of this.handlers) h(m);
    };
  }
  send(method, params = {}, sessionId, timeout = 60000) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`${method} 超时（${timeout / 1000}s）`)); }, timeout);
      this.pending.set(id, { res, rej, timer, method });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
}

async function newPage(cdp, { w = 1081, h = 704, dpr = 1, mobile = false, inject = [] } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p, timeout) => cdp.send(m, p, sessionId, timeout);
  const logs = [];
  let loaded = null;
  const onMsg = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) logs.push(`${m.params.type}: ` + m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 400));
    else if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 600));
    else if (m.method === 'Page.loadEventFired' && loaded) loaded();
  };
  cdp.handlers.add(onMsg);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile });
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  for (const src of inject) await send('Page.addScriptToEvaluateOnNewDocument', { source: src });

  async function evaluate(expr, timeout = 60000) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, timeout);
    if (r.exceptionDetails) throw new Error('页面里出错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  return {
    send, evaluate, logs,
    async goto(url, { readyExpr = null, timeout = 45000 } = {}) {
      const done = new Promise((r) => { loaded = r; });
      await send('Page.navigate', { url });
      await Promise.race([done, sleep(timeout)]);
      loaded = null;
      if (readyExpr) {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          try { if (await evaluate(`!!(${readyExpr})`, 5000)) return true; } catch {}
          await sleep(150);
        }
        throw new Error('页面没有就绪：' + readyExpr);
      }
      return true;
    },
    // 截当前视口；截之前等浏览器真出两帧，保证刚拨过的这一帧已经画上屏
    async shot() {
      await evaluate('new Promise((r) => { const raf = (window.__demokitClock && window.__demokitClock.real.raf) || requestAnimationFrame; raf(() => raf(r)); })', 15000);
      const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, 30000);
      return Buffer.from(r.data, 'base64');
    },
    async close() { cdp.handlers.delete(onMsg); try { await cdp.send('Target.closeTarget', { targetId }); } catch {} },
  };
}
