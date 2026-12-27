// 自动跟上 Codex 新版本，新模型自己出现在选择器里。
//
// 为什么：OpenAI 按客户端版本下发 Codex 的模型目录，新模型带最低客户端版本（2026-12-12 实测 gpt-6.3-astra 要 ≥0.177.0；
// 本机商店版桌面应用 26.1201 带的是 0.174.0，model/list 里就没有它）。bridge 的选择器本来就照 model/list 列模型，
// 缺的只是程序跟不上——这里补上：启动 2 分钟后、之后每 6 小时查一次官方最新稳定版，比本机正在用的新就让下载器
// 下载、校验、装好（核心 runtime/codex-cli.mjs），选程序处（binary.mjs）按版本号取最新的那份；
// 再把还在跑旧程序的 app-server 换掉：空闲的当场换，有轮在跑的等它跑完（每分钟看一次），
// 换完重拉这个号的模型目录——目录变了会经总线推 codex.models，界面自己刷新。全部换完再清掉旧版本目录。
//
// 出站代理变了走同一套换法：Codex 的 HTTP 会读 Windows 系统代理，Responses WebSocket 只认起进程那一刻的环境变量。
// 进程若在代理就绪前起来，每个新会话都要等 WebSocket 直连反复超时、近两分钟才退回 HTTP。

import { existsSync } from 'node:fs';
import path from 'node:path';
import { forgetResolvedCodex, locateCodex, resolveCodex } from './binary.mjs';
import { isMethodNotFound } from './client.mjs';
import { listAppServers } from './instances.mjs';
import { egressNow } from './env.mjs';
import { activeFlows } from '../pool/login.mjs';
import { cachedModels, modelsFor } from '../models/catalog.mjs';
import { onOutboundChange } from '@bridge/core/runtime/net-proxy.mjs';

const FIRST_DELAY_MS = 2 * 60_000;
const EVERY_MS = 6 * 3600_000;
const RECYCLE_EVERY_MS = 60_000;
// 代理时通时断时别跟着反复重启：同一个进程因出口变化而换，两次至少隔这么久
const EGRESS_GAP_MS = 5 * 60_000;

let cli = null;
let isEnabled = () => true;
let checking = null;
let recycleTimer = null;
let started = false;
let pruneDue = false;   // 刚装好新版：旧程序的进程要换，全换完清旧版本
let offEgress = null;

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
      pruneDue = true;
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

// 等着这个进程办完的事：在跑的轮（含没人认领的）、等用户答的提问、没回的请求、进行中的设备码登录（它停了验证码就作废）
function occupied(s) {
  return !!(s.turns?.size || s.runningThreads?.size || s.holds?.size || s.serverRequests?.size || s.pending?.size || s.starting || s.stopping)
    || activeFlows().some((f) => f.accountId === s.id);
}

// 轮结束后还开着的后台命令（开发服务器之类）会跟着进程一起没。旧版 Codex 没有这个接口：当没有；
// 问不出来的（超时之类）当有，下次再问
async function hasBackgroundTerminals(s) {
  for (const threadId of [...(s.loadedThreads || [])]) {
    try {
      const r = await s.request('thread/backgroundTerminals/list', { threadId }, 10_000);
      if (r?.data?.length) return true;
    } catch (e) {
      if (isMethodNotFound(e)) return false;
      if (!/thread not found/i.test(e?.message || '')) return true;
    }
  }
  return false;
}

// 程序此刻找得到没有：桌面版更新途中会短暂找不到，这时停掉还能用的进程就起不来了
function programReady(file, current) {
  if (path.isAbsolute(file)) return existsSync(file);
  return !path.isAbsolute(current || '');   // 只剩 PATH 里的名字，而它是从具体路径起的：那份程序不见了
}

async function swap(s, { oldBin }) {
  // 只因出口变化才换的，等得起；程序升级照旧不等后台命令
  if (!oldBin && await hasBackgroundTerminals(s)) return;
  // 刚才问的工夫里可能来了新活，或者出口又变回去了
  if (occupied(s) || (!oldBin && s.egress === egressNow())) return;
  const wasReady = !!s.ready;
  if (!oldBin) {
    s._egressSwapAt = Date.now();
    console.log(`[codex] 出站代理变了，${s.label || s.id} 换新进程`);
  }
  const ok = await s.stop({ graceful: true });
  // 成员沙箱里的不替他起：下一次用到自然是新程序。停的工夫里被移出实例表的也不起，起了没人管得到
  if (!ok || !wasReady || s.seat || !listAppServers().includes(s)) return;
  await s.ensureStarted();
  // 只重拉本来就有目录的（号池的号）；模型中心那个进程不走这张目录
  if (cachedModels(s.id)) await modelsFor(s.id, { force: true });
}

// 把跑着旧程序、或带着旧代理出口的进程换掉
function recycleTick() {
  const want = resolveCodex().file;
  const egress = egressNow();
  let stale = 0;
  for (const s of listAppServers()) {
    // 只有我们装好新版才算升级；桌面版自己换了路径不算，按出口变化那套稳妥的换法走
    const oldBin = pruneDue && s.binFile && s.binFile !== want;
    const oldEgress = typeof s.egress === 'string' && s.egress !== egress;
    if (!s.proc || !(oldBin || oldEgress)) continue;
    stale++;
    if (s._swapping || occupied(s)) continue;
    if (!programReady(want, s.binFile)) { forgetResolvedCodex(); continue; }   // 下次重新找
    if (!oldBin && Date.now() - (s._egressSwapAt || 0) < EGRESS_GAP_MS) continue;
    s._swapping = true;
    swap(s, { oldBin })
      .catch((e) => console.warn(`[codex] ${s.label || s.id} 换新进程失败：`, e?.message || e))
      .finally(() => { s._swapping = false; });
  }
  if (!stale) {
    clearInterval(recycleTimer);
    recycleTimer = null;
    if (!pruneDue) return;
    pruneDue = false;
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

/** 扩展启动时调一次（要在预热之前）：出站代理变了，把带着旧出口的进程换掉。 */
export function watchEgress() {
  offEgress ||= onOutboundChange(() => recycleSoon());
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
  cli = null; isEnabled = () => true; checking = null; started = false; pruneDue = false;
  offEgress?.(); offEgress = null;
  if (recycleTimer) { clearInterval(recycleTimer); recycleTimer = null; }
}
export { recycleTick as _recycleTickForTest };
