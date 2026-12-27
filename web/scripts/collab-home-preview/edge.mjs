// headed Edge + CDP 小工具（真 GPU：WebGL / WebGPU 都能截到）。Node 24 自带 WebSocket。
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openEdge(url, { w = 393, h = 852, dpr = 3, mobile = true, flags = [] } = {}) {
  const port = 9600 + Math.floor(Math.random() * 300);
  const profile = mkdtempSync(join(tmpdir(), 'edgecap-'));
  const child = spawn(EDGE, [
    `--app=${url}`, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars',
    '--disable-features=CalculateNativeWinOcclusion',   // 几个窗口叠着并行跑时，被盖住的那个不算隐藏（否则它不出帧）
    '--enable-unsafe-webgpu', '--allow-file-access-from-files',
    `--window-size=${Math.min(w, 1400) + 40},${Math.min(h, 1000) + 80}`, '--window-position=0,0', ...flags,
  ], { stdio: 'ignore' });
  let targets = null;
  for (let i = 0; i < 80 && !targets?.length; i++) {
    try { targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'); }
    catch { await sleep(250); }
  }
  const page = targets[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const logs = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method === 'Runtime.consoleAPICalled') logs.push(msg.params.type + ': ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
    else if (msg.method === 'Runtime.exceptionThrown') logs.push('EXC: ' + (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text));
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile });
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description; };
  const shot = async (opts = {}) => {
    const r = await send('Page.captureScreenshot', { format: opts.format || 'png', quality: opts.quality, captureBeyondViewport: false, clip: { x: 0, y: 0, width: w, height: h, scale: 1, ...(opts.clip || {}) } });
    return Buffer.from(r.result.data, 'base64');
  };
  const close = async () => { try { ws.close(); } catch {} try { child.kill(); } catch {} await sleep(300); try { process.kill(child.pid, 'SIGKILL'); } catch {} };
  return { send, evalJs, shot, close, logs, pid: child.pid };
}
