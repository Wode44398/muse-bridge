// 提前把线程备好：用户还在打字，Codex 已经把建线程那一串准备做完，发出去就直接开跑。
// 为什么：线程刚建 / 刚载进进程时，Codex 才做插件同步、连 Responses WebSocket、startup_prewarm，第一轮要等它们做完——
// 12-06 实测（「只回复两个字」）：新线程第一轮首字在慢代理节点上约 16s、正常节点约 4s，同一线程续聊约 1.3s。
//   老会话（preloadThread）：按发消息同一份参数载进进程（threads/ops.mjs 的 ensureLoaded），之后发消息就是续聊。
//   新对话（prewarmNewThread / takeSpare）：按「身份 + 号 + 项目目录」备一条空线程，发第一句时接手（agents/codex.mjs）。
// 没发过言的线程 Codex 不落盘（不进线程列表、进程重启就没了），所以备着不用也不留垃圾；10 分钟没接手就删掉。

import path from 'node:path';
import * as pool from '../../pool/index.mjs';
import * as approvals from '../../approvals/index.mjs';
import { clampTurn, modelsFor, cachedModels } from '../../models/catalog.mjs';
import { behaviorSettings, effectiveSettings } from '../../settings.mjs';
import { compactLimitFor } from '../../compact.mjs';
import { resolveHubModel } from '../../hub/provider.mjs';
import { threadSetup } from './thread-setup.mjs';
import { presetBody, threadPreset } from '../../prompt/turn.mjs';
import { bodyKey } from '../../prompt/body-key.mjs';
import { onPromptPresets } from '../../prompt/store.mjs';
import { CODEX_MODEL_DEFAULT, CODEX_EFFORT_DEFAULT } from '@bridge/core/config/capabilities.mjs';

const TTL_MS = 10 * 60_000;
// key -> { server, accountId, at, job: Promise<{ threadId, tooling } | null> }
const spares = new Map();

// 预设也算进键里：说明写在线程开头，备好之后换不了
const keyOf = (ctxKey, accountId, cwd, use) => [ctxKey || 'admin', accountId, path.resolve(cwd).toLowerCase(), use ? use.preset.id + '@' + (use.preset.at || 0) : ''].join('\u0000');
const fresh = (e) => Date.now() - e.at < TTL_MS;

// 不要了的备用线程：还空着（没被接手开跑）就从进程里删掉
function discard(e) {
  e.job.then((r) => {
    if (!r || !e.server.loadedThreads.has(r.threadId) || e.server.turns.has(r.threadId)) return;
    e.server.deleteThread(r.threadId).catch(() => { e.server.loadedThreads.delete(r.threadId); });
  }).catch(() => {});
}

export function invalidateSpares(accountId) {
  for (const [key, entry] of spares) {
    if (accountId && entry.accountId !== accountId) continue;
    spares.delete(key);
    discard(entry);
  }
}

// 改过预设、换过文件夹指派：备好的线程带的是旧内容
onPromptPresets(() => invalidateSpares());

let sweeper = null;
function startSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    for (const [k, e] of spares) if (!fresh(e)) { spares.delete(k); discard(e); }
    if (!spares.size) { clearInterval(sweeper); sweeper = null; }
  }, 60_000);
  sweeper.unref?.();
}

/**
 * 新对话：备一条空线程。参数与发第一句时一致（选号、夹模型、审批 / 沙箱档、工具与指令），
 * 之后发消息只在 turn/start 上换模型 / 强度 / 档位，线程本身不用重建。
 * 模型中心的模型不备（它走另一个进程、模型在 hubRoute 里另夹）。
 * @returns {Promise<{ threadId?:string, reused?:boolean, skipped?:string }>}
 */
export async function prewarmNewThread(ctx, { cwd, model = null, approval = null, sandbox = null, account = null, promptPreset = null } = {}) {
  const wantModel = model || CODEX_MODEL_DEFAULT;
  if (resolveHubModel(wantModel, ctx)) return { skipped: 'hub' };
  const route = await pool.serverForTurn(ctx, { accountId: account, sessionId: null, model: wantModel, peek: true });
  const key = keyOf(ctx?.key, route.key, cwd, threadPreset(ctx, { requested: promptPreset, cwd }));
  const old = spares.get(key);
  if (old && fresh(old) && old.server === route.server) {
    const r = await old.job;
    if (r && route.server.loadedThreads.has(r.threadId) && spares.get(key) === old) return { threadId: r.threadId, reused: true };
  }
  if (old && spares.get(key) === old) { spares.delete(key); discard(old); }

  const eff = effectiveSettings(ctx);
  const policy = approvals.resolvePolicy(ctx, { approval: approval || eff.approvalPolicy, sandbox: sandbox || eff.sandbox });
  const entry = { server: route.server, accountId: route.key, at: Date.now(), job: null };
  entry.job = (async () => {
    await route.server.ensureStarted();
    // 夹模型同发消息：目录还没拉到就限时拉一次
    if (!cachedModels(route.key)) {
      await Promise.race([modelsFor(route.key).catch(() => {}), new Promise((r) => setTimeout(r, 8000).unref?.())]);
    }
    const { model: m } = clampTurn(route.key, { model: wantModel, effort: CODEX_EFFORT_DEFAULT, serviceTier: null });
    const setup = await threadSetup(ctx, { cwd, server: route.server, tooling: null, resume: false, viaHub: false, model: m, promptPreset });
    const threadId = await route.server.loadThread(null, { cwd, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, model: m, thread: setup });
    return { threadId, tooling: setup.tooling, body: setup.preset?.key ?? null, compact: setup.compactLimit ?? null };
  })().catch((e) => {
    console.log('[codex] 新对话的备用线程没建成：', e?.message || e);
    if (spares.get(key) === entry) spares.delete(key);
    return null;
  });
  spares.set(key, entry);
  startSweeper();
  const r = await entry.job;
  return r ? { threadId: r.threadId } : { skipped: 'failed' };
}

/**
 * 发新对话第一句时接手备用线程（同身份、同号同进程、同项目目录、还空着）。没有合适的返回 null，照常新建。
 * 交出去的线程先占着进程（holds）：它没落过盘，开跑之前进程要是被换掉就再也找不回来。轮一开始就 release()。
 * 还在建的会等它建完（thread/start 本身只要两三百毫秒，Codex 的预热在它自己后台接着做）。
 */
export async function takeSpare(ctx, { accountId, server, cwd, model = null, promptPreset = null }) {
  const use = threadPreset(ctx, { requested: promptPreset, cwd });
  const key = keyOf(ctx?.key, accountId, cwd, use);
  const e = spares.get(key);
  if (!e) return null;
  spares.delete(key);
  const r = await e.job.catch(() => null);
  if (!r) return null;
  // 正文与压缩线随型号变，打字时又换了型号、挪了压缩点：空线程没落过盘，卸下就载不回来，只能不要
  const stale = (!!use && r.body !== bodyKey(presetBody(use, { model, home: server.home }).text))
    || r.compact !== compactLimitFor(behaviorSettings().compactFrac, model, { home: server.home });
  if (stale || e.server !== server || !fresh(e) || !server.loadedThreads.has(r.threadId) || server.turns.has(r.threadId)) { discard(e); return null; }
  const mark = { supersede() {} };
  server.holds?.set(r.threadId, mark);
  return { ...r, release: () => { if (server.holds?.get(r.threadId) === mark) server.holds.delete(r.threadId); } };
}

export function _resetSparesForTest() { spares.clear(); if (sweeper) { clearInterval(sweeper); sweeper = null; } }
