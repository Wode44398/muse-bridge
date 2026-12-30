// 常驻 app-server 实例表与模块级入口（readUsage / warmup / shutdown / deleteThread / runTurn）。
// 放在 client.mjs、turn.mjs 之外，是为了让工厂能 new CodexAppServer 而不形成循环引用。
// 现在只用默认实例 'local'（本机 ~/.codex，与桌面版共用）；号池按账号 id 另建实例。

import { normalizeRateLimits } from '../codex-usage.mjs';
import { messageOf } from './client.mjs';
import { CodexAppServer } from './turn.mjs';

export const LOCAL_ID = 'local';
const instances = new Map();

/**
 * 取实例，没有就按 options 建一个。options 只在新建时生效：{ home, inherit, env, label, onServerRequest, onNotification }。
 * @returns {CodexAppServer}
 */
export function getAppServer(id = LOCAL_ID, options = {}) {
  let server = instances.get(id);
  if (!server || server.retired) {
    const after = server?.stopping || server?.after || null;   // 正在停的作废了，但号还在用（刚停用又启用、刚冻结又解冻）：换一个新的接着
    server = new CodexAppServer({ label: id === LOCAL_ID ? '本机' : id, ...options, id });
    server.after = after;
    instances.set(id, server);
  }
  return server;
}

export function listAppServers() {
  return [...instances.values()];
}

/** 停掉并移出实例表；有轮在跑且要求优雅停止时不动，返回 false。 */
export async function removeAppServer(id, { graceful = true } = {}) {
  const server = instances.get(id);
  if (!server) return true;
  let stopped = false;
  // 停的时候出错的也已经作废：留在表里，这个号以后每次都会拿到它
  try { stopped = await server.stop({ graceful, retire: true }); }
  finally { if ((stopped || server.retired) && instances.get(id) === server) instances.delete(id); }
  return stopped;
}

/** 同步摘下某个实例（下一次 getAppServer 就按新参数起一个新的），旧进程在后台优雅停掉。只在它空闲时用。 */
export function retireAppServer(id) {
  const server = instances.get(id);
  if (!server) return false;
  instances.delete(id);
  server.stop({ graceful: true }).catch(() => {});
  return true;
}

// 额度：60 秒软缓存。进程没在跑就不为了读额度去拉起它——回上次的缓存（标 stale），没有缓存就说明没在跑。
let usageSnapshot = null;
let usagePending = null;
export async function readUsage() {
  if (usageSnapshot && Date.now() - usageSnapshot.updatedAt < 60_000) return usageSnapshot;
  const server = getAppServer(LOCAL_ID);
  if (!server.proc && !server.starting) {
    return usageSnapshot
      ? { ...usageSnapshot, stale: true }
      : { available: false, buckets: [], updatedAt: null, reason: 'not-running' };
  }
  if (!usagePending) usagePending = server.request('account/rateLimits/read', {}, 15_000)
    .then((data) => (usageSnapshot = normalizeRateLimits(data)))
    .catch(() => ({ ...(usageSnapshot || { available: false, buckets: [], updatedAt: null }), stale: true }))
    .finally(() => { usagePending = null; });
  return usagePending;
}

/** Start and initialize the resident App Server before the first user message. */
export async function warmup() {
  const server = getAppServer(LOCAL_ID);
  await server.ensureStarted();
  return { pid: server.proc?.pid || null };
}

/** Used by bridge shutdown and focused integration tests. */
export function shutdown() {
  for (const server of instances.values()) server.shutdown();
}

/** Delete the persisted Codex rollout when the bridge conversation is deleted. */
export async function deleteThread(threadId) {
  return getAppServer(LOCAL_ID).deleteThread(threadId);
}

/**
 * Run one Codex turn on the resident App Server.
 * @returns {Promise<{ text:string, threadId:string|null, isError:boolean, errorMsg?:string, usage?:object }>}
 */
export async function runTurn(options = {}) {
  try {
    return await getAppServer(LOCAL_ID).runTurn(options);
  } catch (error) {
    return {
      text: '',
      threadId: options.threadId || null,
      status: 'failed',
      isError: true,
      errorMsg: messageOf(error, 'Codex App Server 调用失败'),
      usage: null,
    };
  }
}

// bridge 退出时不留孤儿：同步杀掉每个实例的整棵进程树（含它拉起的 MCP 服务器）。
// 非 Windows 上子进程是 detached 起的，收不到终端的 Ctrl+C，只能靠这里。
function killAll() {
  for (const server of instances.values()) {
    try { server.killSync(); } catch {}
  }
}
process.once('exit', killAll);
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(sig, function onSignal() {
    killAll();
    // 别的模块（lifelog）会接着 process.exit；只有我们自己在听时才替它退出，免得吞掉默认的终止行为
    if (process.listenerCount(sig) <= 1) process.exit(code);
  });
}
