// 真 app-server 集成测的脚手架：临时 CODEX_HOME + 指向假 Responses 接口的 config.toml + 一个 AppServerClient。
// 子进程环境走号池白名单（不带 bridge 自己的 OPENAI_API_KEY 等），绝不碰 ~/.codex。
// 收尾：杀掉自己起的进程树、关假接口、删临时目录；测试超时被丢下时由进程退出钩子兜底。

import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CodexAppServer } from '../runtime/turn.mjs';
import { startMockResponses, writeMockConfig, MOCK_ENV } from './mock-responses.mjs';

const live = new Set();
process.once('exit', () => {
  for (const h of live) {
    try { h.client.killSync(); } catch {}
    try { rmSync(h.root, { recursive: true, force: true }); } catch {}
  }
});

/**
 * @param {{ script?: Function, model?: string, extraToml?: string, env?: object, clientOptions?: object }} [options]
 * @returns {Promise<{ root:string, home:string, workDir:string, mock:any, client:CodexAppServer, cleanup:() => Promise<void> }>}
 */
export async function startHarness({ script = null, model = 'mock-model', extraToml = '', env = {}, clientOptions = {} } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-it-'));
  const home = path.join(root, 'home');
  const workDir = path.join(root, 'work');
  const mock = await startMockResponses({ script });
  writeMockConfig(home, { baseUrl: mock.baseUrl, model, extra: extraToml });
  mkdirSync(workDir, { recursive: true });
  const client = new CodexAppServer({
    id: 'it-' + path.basename(root),
    home,
    inherit: 'pool',
    env: { ...MOCK_ENV, ...env },
    ...clientOptions,
  });
  const harness = { root, home, workDir, mock, client };
  live.add(harness);
  harness.cleanup = async () => {
    try { client.killSync(); } catch {}
    try { await mock.close(); } catch {}
    // 刚杀掉的进程可能还占着 home 里的文件句柄（Windows），多试几次
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
    live.delete(harness);
  };
  return harness;
}

/** 等某线程上满足条件的下一条通知。 */
export function waitForThread(client, threadId, pred, timeoutMs = 60_000, what = 'notification') {
  return new Promise((resolve, reject) => {
    const off = client.subscribeThread(threadId, (method, params) => {
      if (pred(method, params)) { clearTimeout(timer); off(); resolve({ method, params }); }
    });
    const timer = setTimeout(() => { off(); reject(new Error(`等 ${what} 超时 ${timeoutMs}ms`)); }, timeoutMs);
    timer.unref?.();
  });
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** home 里插件市场 clone 留下的临时目录；配置关掉插件后应为空，用来防回退。 */
export function pluginCloneDirs(home) {
  try { return readdirSync(path.join(home, '.tmp')).filter((name) => name.startsWith('plugins-clone')); } catch { return []; }
}
