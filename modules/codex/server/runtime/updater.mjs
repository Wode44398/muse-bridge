// 自动跟上 Codex 新版本，新模型自己出现在选择器里。
//
// 为什么：OpenAI 按客户端版本下发 Codex 的模型目录，新模型带最低客户端版本（2026-12-12 实测 gpt-6.3-astra 要 ≥0.177.0；
// 本机商店版桌面应用 26.1201 带的是 0.174.0，model/list 里就没有它）。bridge 的选择器本来就照 model/list 列模型，
// 缺的只是程序跟不上——这里补上：启动 2 分钟后、之后每 6 小时查一次官方最新稳定版，比本机正在用的新就让下载器
// 下载、校验、装好（核心 runtime/codex-cli.mjs），选程序处（binary.mjs）按版本号取最新的那份；
// 再把还在跑旧程序的 app-server 换掉：空闲的当场换，有轮在跑的等它跑完（每分钟看一次），
// 换完重拉这个号的模型目录——目录变了会经总线推 codex.models，界面自己刷新。全部换完再清掉旧版本目录。

import { forgetResolvedCodex, locateCodex, resolveCodex } from './binary.mjs';
import { listAppServers } from './instances.mjs';
import { cachedModels, modelsFor } from '../models/catalog.mjs';

const FIRST_DELAY_MS = 2 * 60_000;
const EVERY_MS = 6 * 3600_000;
const RECYCLE_EVERY_MS = 60_000;

let cli = null;
let isEnabled = () => true;
let checking = null;
let recycleTimer = null;
let started = false;

/** 查一次、有新版就装并换进程。返回 { version, file } 或 null。manual：设置里手动点的（不看自动更新开关，失败抛给调用方）。 */
export function checkCodexUpdate({ manual = false } = {}) {
  if (!cli || typeof cli.updateCodexCli !== 'function' || (!manual && !isEnabled())) return Promise.resolve(null);
  if (checking) return checking;
  let failed = null;
  checking = (async () => {
    forgetResolvedCodex();
    const cur = locateCodex();
    // 正在用的就是下载器那份时它的版本下载器自己知道，这里只把别的程序（桌面版）的版本当门槛
    const r = await cli.updateCodexCli({ above: cur.appServerArgs ? null : cur.version || null, manual });
    if (r?.version) {
      forgetResolvedCodex();
      console.log(`[codex] Codex 程序有新版 ${r.version}，空闲的进程马上换，忙的等这一轮跑完`);
      recycleSoon();
    }
    return r || null;
  })().catch((e) => { console.warn('[codex] 检查 Codex 新版本失败：', e?.message || e); failed = e; return null; })
    .finally(() => { checking = null; });
  return manual ? checking.then((r) => { if (failed) throw failed; return r; }) : checking;
}

/** 设置 › Codex › 运行组件：在下载 / 安装中、还有几个进程跑着旧程序（在等这一轮跑完）。 */
export function codexUpdateProgress() {
  let stale = 0;
  try {
    const want = resolveCodex().file;
    for (const s of listAppServers()) if (s.proc && s.binFile && s.binFile !== want) stale++;
  } catch {}
  return { installing: !!checking, stale };
}

// 把跑着旧程序的进程换到 resolveCodex() 给的新程序上
function recycleTick() {
  const want = resolveCodex().file;
  let stale = 0;
  for (const s of listAppServers()) {
    if (!s.proc || !s.binFile || s.binFile === want) continue;
    stale++;
    if (s.turns?.size || s.starting || s.stopping || s._swapping) continue;
    const wasReady = !!s.ready;
    s._swapping = true;
    s.stop({ graceful: true })
      .then(async (ok) => {
        if (!ok || !wasReady) return;
        await s.ensureStarted();
        // 只重拉本来就有目录的（号池的号）；模型中心那个进程不走这张目录
        if (cachedModels(s.id)) await modelsFor(s.id, { force: true });
      })
      .catch((e) => console.warn(`[codex] ${s.label || s.id} 换新程序失败：`, e?.message || e))
      .finally(() => { s._swapping = false; });
  }
  if (!stale) {
    clearInterval(recycleTimer);
    recycleTimer = null;
    try { cli?.pruneCodexCli?.(listAppServers().filter((s) => s.proc).map((s) => s.binFile).concat(want)); } catch {}
  }
}

function recycleSoon() {
  recycleTick();
  if (!recycleTimer) {
    recycleTimer = setInterval(recycleTick, RECYCLE_EVERY_MS);
    recycleTimer.unref?.();
  }
}

/** 扩展启动时调一次。codexCli：核心下载器模块；enabled()：Codex 这个 agent 此刻开着没有。 */
export function startCodexAutoUpdate(codexCli, { enabled } = {}) {
  if (started || !codexCli) return;
  started = true;
  cli = codexCli;
  if (typeof enabled === 'function') isEnabled = enabled;
  setTimeout(checkCodexUpdate, FIRST_DELAY_MS).unref?.();
  setInterval(checkCodexUpdate, EVERY_MS).unref?.();
}

export function _resetUpdaterForTest() {
  cli = null; isEnabled = () => true; checking = null; started = false;
  if (recycleTimer) { clearInterval(recycleTimer); recycleTimer = null; }
}
export { recycleTick as _recycleTickForTest };
