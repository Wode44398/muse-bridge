// 生成任务执行器（方案 §3.3）：创作页、旧 /api/vertex/* 转接、Claude 的媒体工具、agent 接口都从这里走。
//
// 任务跑在服务端，跟页面无关：切页面、锁屏、断网都不丢，回来按 GET /api/studio/jobs 对账。
// 进度走总线（busPublish(owner)），主题 studio.job，载荷平铺：{ type, id, kind, key, state, progress?, elapsed, eta?, result?, error?, note? }。
// 每个人保留没结束的全部 + 最近结束的 300 条（<owner 目录>/jobs.json，防抖落盘），怎么裁、怎么翻页在 jobs/history.mjs。
// 带幂等键的同一个请求发几遍都是原来那个任务（jobs/idempotency.mjs），不会再提交一次。
//
// 受理与开跑是两回事：startJob 查身份与参数、看上限（jobs/limits.mjs），有空位立即开跑，没有就拒绝；管理员开了等待队列的进队列；
// 有任务结束、取消或上限调高时 pump 按先后补位（jobs/queue.mjs），开跑前用 jobs/prepare.mjs 的 reopen 复查一遍。
// 排过队的任务有两条铁律，都是为了不重复下单：
//   · 「已开跑」先落盘再请求上游。记不下来就不请求——否则重启后盘上还写着在排队，会再提交一次；
//   · 「已结束」落盘以后才退次数。记不下来先欠着——否则重启后它又接着跑，等于白送一次。
// 同一个数据根上有第二个服务进程时，没结束的任务各归各的（job.by），请求上游前还要占下提交权（jobs/instance.mjs）。
//
// 继续查询：异步任务提交成功后经 checkpoint 记下上游任务号与现场（不含 Key），只存在任务记录里、不出公开形状。
// 有现场的任务出了错都标 resumable，可以 resumeJob 只查结果不重新提交，除非上游明说失败或查无此任务——
// 钱已经花了，查询、下载、入库哪一步没成都不能把现场丢掉；服务重启时有现场的自动接着查，
// 没有现场的（同步出结果的接口、旧记录）照旧标「服务重启，任务中断」；还在排队的没提交过，保持原 id 接着排。
//
// 取消尽力而为：没发出去的直接停；Veo / Omni 这类发出去就收不回的（publisher LRO 没有 cancel）标「已放弃（仍可能计费）」，
// 结果到了也不要。额度：用管理员共享的服务（花的是管理员的钱）计成员的媒体额度，视频单算；自己的 Key 不计。

import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import * as media from '@bridge/core/vertex-media.mjs';
import { ID_RE } from '@bridge/core/jsonfile.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { chargeUsage, refundUsage } from '@bridge/core/runtime/quota.mjs';
import { mimeType } from '@bridge/core/runtime/http-file.mjs';
import { studioOwnerDir, effectiveStudioSettings, onStudioSettingsChange, STUDIO_DIR } from '@bridge/core/runtime/studio-settings.mjs';
import { ownerKey } from '@bridge/core/runtime/identity.mjs';
import { ranByAdmin } from '@bridge/core/runtime/principal.mjs';
import { listUsers } from '@bridge/core/users.mjs';
import { GEMINI_API_KEY } from '@bridge/core/config/index.mjs';
import { assertPublicUrl } from '@bridge/core/runtime/public-net.mjs';
import { dispatcherFor } from './net.mjs';
import { studioOwner, closedReason, providerSecret, usableProviders, isMemberOwner, HOST_OWNER, modelKey } from './providers.mjs';
import { resolveAny, resolveUnlisted, defaultFor, etaFor } from './catalog.mjs';
import { normalizeWithOver } from './model-config/overlay.mjs';
import { recipeSavedAfter } from './model-config/store.mjs';
import { adapterForCard, dialectResumers, withTrace } from './adapters/index.mjs';
import { upstreamDone } from './adapters/http.mjs';
import { resumeRecipe } from './recipe/run.mjs';
import { NO_BASEURL, KINDS } from './presets.mjs';
import { assetKindOf, autoSave, publicAsset, deleteAsset } from './assets.mjs';
import { outputDims, svgDims, wavPeaks, ensurePeaks, ensureVideoMeta } from './media-probe.mjs';
import { logCall } from './log.mjs';
import { markUsed, noteRejected, clearRejected } from './discovery/store.mjs';
import { detectRejected, rejectedLine } from './cards/rejected.mjs';
import { applyImageThread } from './jobs/image-thread.mjs';
import { ROLES, bad, notFound, ownerCtx, unitsOf, applyEditDefaults, checkInputs, generationFlags, prepare, reopen } from './jobs/prepare.mjs';
import { limitsOf, capacityOf, admission } from './jobs/limits.mjs';
import { pick, specOf, validSpec } from './jobs/queue.mjs';
import { quotaErr, unavailable, corrupted, idemConflict } from './jobs/errors.mjs';
import { readRecords, writeRecords, sigOf, pause } from './jobs/store.mjs';
import { self, gone, setStandby, onBeat, claimSubmit, releaseSubmit, claimedSubmit, homeOf, _resetInstanceForTests } from './jobs/instance.mjs';
import { pinInputs, dropPins, sweepPins } from './jobs/pins.mjs';
import { songSignature } from './jobs/signature.mjs';
import { checkKey, bodyHash, findByKey } from './jobs/idempotency.mjs';
import { FINAL, sweep, recentOf, pageOf } from './jobs/history.mjs';
export { loadThread } from './jobs/image-thread.mjs';
export { songSignature };
export { uploadFile, inputFlagsOf, unitsOf, applyEditDefaults, checkInputs } from './jobs/prepare.mjs';

// 继续查询的现场按 via 取：配方一种，其余是方言名。不在这里的方言（一次请求直接出结果的）不记现场，重启照旧中断
const RESUMERS = { recipe: resumeRecipe, ...dialectResumers() };
const RESUME_HINT = '；上游可能仍在生成，可以继续查询（只查结果，不重新提交）';
const DONE_HINT = '；上游已完成，但没有取到可用的结果，可以继续查询以重新取回（不重新提交）';
const SAVE_HINT = '；结果尚未保存，可以继续查询以重新取回（不重新提交）';
const MOVED_HINT = '；此服务的接口地址在提交后更改过，改回原地址后可以继续查询';
const HINTS = [RESUME_HINT, DONE_HINT, SAVE_HINT, MOVED_HINT];
let pollHook = {};   // 单测：{ pollMs, pollTimeoutMs }

// —— 存储（按 owner）——
const jobs = new Map();       // id → 任务（内部对象，带 owner / ac / 回调）
const recent = new Map();     // owner → [id…]（新的在前）
const loaded = new Set();
const fileOf = (owner) => path.join(studioOwnerDir(owner), 'jobs.json');
const mine = (owner) => (recent.get(owner) || []).map((id) => jobs.get(id)).filter(Boolean);
// 归别的服务进程管的：只显示，不派发、不改动、不占本进程的名额
const elsewhere = (j) => !FINAL.has(j.state) && j.by !== self();
// 在跑 = 已派发还没结束（含 setImmediate 之前那一瞬间、含继续查询的）；等待 = 受理了还没派发，旧的在前
const runningOf = (owner) => mine(owner).filter((j) => j.dispatched && !FINAL.has(j.state));
const waitingOf = (owner) => mine(owner).filter((j) => !j.dispatched && j.state === 'queued' && !elsewhere(j)).reverse();
const loadOf = (owner) => ({ running: runningOf(owner), waiting: waitingOf(owner), limits: limitsOf(owner) });

// 盘上的记录并进内存。平时只在载入时读一次；文件被别的服务进程写过才会再读，写回前不并就会盖掉它的任务
const sigs = new Map();   // owner → 上次读写后文件的样子
function absorb(owner, tries) {
  const file = fileOf(owner), sig = sigOf(file);
  if (sig === sigs.get(owner)) return;
  const known = recent.get(owner) || [], fresh = [];
  for (const j of readRecords(file, tries)) {
    if (!j || !ID_RE.test(String(j.id || ''))) continue;
    const { queue, ...rec } = j, cur = jobs.get(j.id);
    rec.owner = owner;
    if (!canResume(rec)) delete rec.resumable;   // 旧记录 / 现场丢了的不出「继续查询」
    if (!cur) { jobs.set(rec.id, rec); fresh.push(rec.id); }
    else if (cur.owner === owner && newerOnDisk(cur, rec)) { for (const k of Object.keys(cur)) delete cur[k]; Object.assign(cur, rec); }
  }
  // 首次载入照盘上的次序（同一毫秒受理的也分得出先后）
  recent.set(owner, known.length && fresh.length ? [...fresh, ...known].sort((x, y) => jobs.get(y).createdAt - jobs.get(x).createdAt) : [...known, ...fresh]);
  sigs.set(owner, sig);
}
function newerOnDisk(cur, rec) {
  if (!FINAL.has(cur.state) && !elsewhere(cur)) return false;   // 本进程正在管的，以内存为准
  if (!FINAL.has(rec.state)) return rec.by !== self();
  return !FINAL.has(cur.state) || (rec.finishedAt || 0) > (cur.finishedAt || 0);
}

function loadOwner(owner) {
  if (loaded.has(owner)) { try { absorb(owner, 1); } catch {} return; }
  absorb(owner);   // 读不出来、内容损坏都抛：当成空的会重复下单（jobs/store.mjs）
  loaded.add(owner);
  sweepPins(owner, (id) => jobs.has(id));
  if (restoreInputs(owner, recent.get(owner))) persist(owner);
  takeOver(owner);
}
// 原来那个服务进程不在了，它没结束的任务由本进程接手：有上游任务号的接着查，排队的接着排，其余报中断
function takeOver(owner) {
  const again = [], orphans = [];
  let dirty = false, home = null;
  for (const job of mine(owner)) {
    if (!elsewhere(job) || !gone(job.by)) continue;
    dirty = true;
    job.by = self();
    // 先看有没有上游任务号：有就只能接着查，哪怕盘上写的是排队（继续查询开跑前的那一瞬间也是 queued）。
    // 占过提交权的可能已经请求过上游，只是没来得及记下「已开跑」，不能再提交；
    // 数据目录对不上的（复制出来的一份、还原的备份），原来那边可能正在提交它，也不能
    const waiting = !canResume(job) && job.state === 'queued' && validSpec(job.spec) && !claimedSubmit(job.id);
    const moved = waiting && job.spec.home !== (home ??= homeOf() || 'unknown');
    if (waiting && !moved) {
      arm(job);
      if (job.source === 'claude') orphans.push(job); else job.waited = true;
    } else {
      delete job.spec; delete job.charge;
      Object.assign(job, { state: 'error', finishedAt: Date.now(), error: moved ? '数据目录已移动或复制，为避免重复计费，排队任务未开始' : '服务重启，任务中断' });
      dropPins(job);
      if (canResume(job)) { job.error += RESUME_HINT; job.resumable = true; again.push(job); }
    }
  }
  if (!dirty) return;
  // Claude 的工具调用随进程没了，没人等这个结果，接着跑只会白花钱
  for (const job of orphans) { finish(job, { state: 'canceled', note: '服务重启，等待结果的对话已结束' }); dropPins(job); }
  // 先接上再落盘：落盘时会裁继续查询的现场，还标着出错的会被当成旧的裁掉
  if (again.length) autoResume(owner, again);
  persistNow(owner);
  schedulePump(owner);
}
onBeat(() => { for (const o of [...loaded]) { try { absorb(o, 1); } catch {} takeOver(o); } });
const arm = (job) => { job.ac = new AbortController(); job.done = new Promise((resolve) => { job._resolve = resolve; }); };
// 作品记录以前不带素材，只有任务记录里有，而任务过期就没了：趁还在，抄进作品侧车
function restoreInputs(owner, ids) {
  const todo = ids.map((id) => jobs.get(id)).filter((j) => j.inputs?.length && j.result?.some((a) => a?.id && !a.inputs));
  if (!todo.length) return false;
  let dir = null;
  try { dir = ownerCtx(owner)?.media; } catch {}
  if (!dir) return false;
  for (const j of todo) for (const a of j.result) {
    if (!a?.id || a.inputs) continue;
    a.inputs = j.inputs;
    try { const rec = media.get(a.id, dir); if (rec && !rec.inputs) media.updateMeta(a.id, { inputs: j.inputs }, dir); }
    catch (e) { console.error('[studio] 补写作品素材失败：', a.id, (e && e.message) || e); }
  }
  return true;
}
const canResume = (j) => !!(j && j.resume && RESUMERS[j.resume.via]);

function autoResume(owner, list) {
  let ctx = null;
  try { ctx = ownerCtx(owner); } catch {}
  if (!ctx) return;
  for (const job of list) {
    try { continueJob(job, ctx); } catch (e) { console.error('[studio] 重启后继续查询失败：', (e && e.message) || e); }
  }
}
const timers = new Map();     // owner → 下一次落盘
const owed = new Map();       // owner → 已结束、等终态落盘后要退的扣费凭据
function flush(owner) {
  clearTimeout(timers.get(owner)); timers.delete(owner);
  if (!loaded.has(owner)) return false;   // 账号已删（forgetOwner）：收尾的任务别把目录又写出来
  try { absorb(owner, 1); }
  // 读不出来就不写：盖掉的可能是别的进程刚记下的任务。内容坏了的照写，内存里的是好的
  catch (e) { if (!e?.corrupt) { later(owner, RETRY_MS); return false; } }
  trim(owner);
  const sig = writeRecords(fileOf(owner), mine(owner).map(storedJob));
  if (!sig) { later(owner, RETRY_MS); return false; }
  sigs.set(owner, sig);
  const due = owed.get(owner) || [];
  owed.delete(owner);
  for (const c of due) giveBack(owner, c);
  return true;
}
// 没写进去的固定隔一秒再试。不能越隔越久：这段时间里盘上还是旧样子，重启会把已取消的又跑起来、把刚拿到的上游任务号弄丢
const RETRY_MS = 1000;
/** 退次数。用量文件写不进时次数没有变化，凭据留着，隔几秒再退。 */
function giveBack(owner, charge) {
  if (refundUsage(charge) !== null) return;
  owed.set(owner, [...(owed.get(owner) || []), charge]);
  later(owner, 5000);
}
function later(owner, ms) {
  clearTimeout(timers.get(owner));
  timers.set(owner, setTimeout(() => flush(owner), ms));
  timers.get(owner).unref?.();
}
/** 不急的变动：攒半秒写一次。 */
const persist = (owner) => later(owner, 500);
/** 受理、拿到上游任务号、取消、结束：不能留在防抖窗口里，否则重启会丢任务或重复提交。回有没有写成。 */
function persistNow(owner) {
  for (let i = 1; ; i++) {
    if (flush(owner)) return true;
    if (i === 4 || !loaded.has(owner)) return false;
    pause(20);
  }
}
function trim(owner) {
  const { drop, stale } = sweep(mine(owner));
  for (const j of stale) {
    delete j.resume; delete j.resumable;
    const hint = HINTS.find((h) => j.error?.endsWith(h));
    if (hint) j.error = j.error.slice(0, -hint.length);
  }
  if (!drop.length) return;
  for (const j of drop) jobs.delete(j.id);
  recent.set(owner, recent.get(owner).filter((id) => jobs.has(id)));
}
const forget = (job) => { recent.set(job.owner, recent.get(job.owner).filter((id) => id !== job.id)); jobs.delete(job.id); };

// 没到过上游就结束的统一从这里收尾。扣过的次数先记成欠着，终态落盘以后才退（见文件头）
function finish(job, patch) {
  delete job.resume; delete job.resumable; delete job.spec; delete job.run; delete job.waited;
  if (job.charge) { owed.set(job.owner, [...(owed.get(job.owner) || []), job.charge]); delete job.charge; }
  Object.assign(job, patch, { finishedAt: Date.now() });
}
function close(job, patch) {
  finish(job, patch);
  persistNow(job.owner);
  conclude(job);
}
function conclude(job) {
  dropPins(job);
  emit(job);
  job._resolve?.(publicJob(job));
  schedulePump(job.owner);
}

// —— 派发 ——
const pumping = new Set();
function schedulePump(owner) {
  if (pumping.has(owner)) return;
  pumping.add(owner);
  queueMicrotask(() => { pumping.delete(owner); pump(owner); });
}
// 只看内存里已经有的：删号以后不能因为补位又把这个人的记录读回来
function pump(owner) {
  while (loaded.has(owner)) {
    const { waiting, running, limits } = loadOf(owner);
    const next = pick(waiting, running, limits);
    if (!next.length) return;
    for (const job of next) {
      let plan;
      try { plan = reopen(job); } catch (e) { close(job, { state: 'error', error: errText(e) }); continue; }
      dispatch(job, plan.ctx, plan);
    }
  }
}
function dispatch(job, ctx, plan) {
  job.dispatched = true;
  setImmediate(() => { execute(job, ctx, plan).catch(() => {}); });
}
onStudioSettingsChange(({ scope }) => { if (scope === 'host') for (const o of loaded) schedulePump(o); });

/** 还能再开几项、再排几项（按账号算，只含本人的任务）。 */
export function studioCapacity(owner) {
  loadOwner(owner);
  return capacityOf(loadOf(owner));
}

// 前面还有几个在等（全部种类一起数，从 1 起）；现算，不存
function queueOf(j) {
  if (j.dispatched || j.state !== 'queued') return null;
  const i = waitingOf(j.owner).indexOf(j);
  return i < 0 ? null : { position: i + 1 };
}
/** 给前端 / 总线的样子（§3.3 Job）。queue：在排队时 { position }，否则 null。 */
export function publicJob(j) {
  return {
    id: j.id, kind: j.kind, key: j.key, prompt: j.prompt, ...(j.negative ? { negative: j.negative } : {}),
    params: j.params, inputs: j.inputs, ...(j.thread ? { thread: j.thread } : {}), ...(j.parent ? { parent: j.parent } : {}),
    state: j.state, queue: queueOf(j), progress: j.progress || 0, elapsed: j.elapsed || 0, ...(j.eta != null ? { eta: j.eta } : {}),
    createdAt: j.createdAt, ...(j.startedAt ? { startedAt: j.startedAt } : {}), finishedAt: j.finishedAt || null,
    result: j.result || [], error: j.error || null, ...(j.note ? { note: j.note } : {}), source: j.source || 'studio',
    ...(j.providerName ? { providerName: j.providerName } : {}), ...(j.modelLabel ? { modelLabel: j.modelLabel } : {}),
    ...(j.uncancelable ? { uncancelable: true } : {}),
    ...(j.upstreamId ? { upstreamId: j.upstreamId } : {}), ...(j.resumable && FINAL.has(j.state) ? { resumable: true } : {}),
  };
}
// 落盘的样子：公开形状 + 不进事件、不回给前端与 agent 的几项：归哪个进程，幂等键，继续查询的现场，等待中的开跑所需与扣费凭据。
// 位置每次现算，不存。
function storedJob(j) {
  const { queue, ...rec } = publicJob(j);
  return {
    ...rec, ...(j.by && !FINAL.has(j.state) ? { by: j.by } : {}), ...(j.idem ? { idem: j.idem } : {}), ...(j.resume ? { resume: j.resume } : {}),
    ...(j.state === 'queued' && j.spec ? { spec: j.spec, ...(j.charge ? { charge: j.charge } : {}) } : {}),
  };
}

function emit(job, extra = {}) {
  const ev = {
    // 另一台设备可能从这里才看到任务。只在首尾带完整请求，避免重试时丢提示词和来源。
    ...(job.state === 'queued' || FINAL.has(job.state) ? publicJob(job) : { queue: null }),
    ...(job.uncancelable ? { uncancelable: true } : {}),
    // createdAt：别的设备 / agent 发起的任务，页面第一次是从这条事件里见到的，没有它墙上的计时会从 1970 年算起
    type: 'studio.job', id: job.id, kind: job.kind, key: job.key, state: job.state, progress: job.progress || 0, elapsed: job.elapsed || 0, createdAt: job.createdAt,
    // 进行中的事件不带完整记录：开跑时间和「不在排队了」要明说，否则页面一直留着排队时的样子
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.eta != null ? { eta: job.eta } : {}), ...(job.state === 'done' ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}),
    ...(job.note ? { note: job.note } : {}), ...(job.detail && job.state === 'running' ? { detail: job.detail } : {}),
    // resumable 每条都带：页面靠它决定失败卡上出不出「继续查询」，继续查询开跑后要能清掉
    ...(job.upstreamId ? { upstreamId: job.upstreamId } : {}), resumable: !!(job.resumable && FINAL.has(job.state)), ...extra,
  };
  try { busPublish(job.owner, ev); } catch {}
  try { job.onEvent?.(ev); } catch {}
}

const aliveAssets = new Set();   // 核对过还在的作品 id（每件只查一次盘）
// exists(id)：作品还在不在。给了就顺手清掉 result 里已被删的作品（升级前删的、经旧接口删的）
function view(owner, list, exists) {
  if (exists) {
    for (const j of list) for (const a of j.result || []) {
      if (!a?.id || aliveAssets.has(a.id)) continue;
      if (exists(a.id)) aliveAssets.add(a.id); else forgetResult(owner, a.id);
    }
  }
  return list.map(publicJob);
}
/** 没结束的全部 + 最近结束的 50 条；更早的用 pageJobs 翻。 */
export function listJobs(owner, { active = false, exists = null } = {}) {
  loadOwner(owner);
  trim(owner);
  const list = view(owner, recentOf(mine(owner)), exists);
  return active ? { active: list.filter((j) => !FINAL.has(j.state)), jobs: list } : { jobs: list };
}
/** 翻历史：{ limit, cursor, kind, state } → { items, cursor }（还有更早的才有 cursor）。 */
export function pageJobs(owner, query, { exists = null } = {}) {
  loadOwner(owner);
  trim(owner);
  const { items, cursor } = pageOf(mine(owner), query);
  return { items: view(owner, items, exists), cursor };
}
/** 作品删掉以后从这个人任务记录的 result 里拿掉：否则前端对账（切回前台 / 总线重连）把它当结果又并回作品流，成了「加载失败」的空格。 */
export function forgetResult(owner, assetId) {
  // 作品这时已经删了，任务记录读不出来不能报成删除失败；下次列任务时按作品在不在再清
  try { loadOwner(owner); } catch { return false; }
  aliveAssets.delete(assetId);
  let hit = false;
  for (const id of recent.get(owner) || []) {
    const j = jobs.get(id);
    if (!j?.result?.some((a) => a?.id === assetId)) continue;
    j.result = j.result.filter((a) => a?.id !== assetId);
    hit = true;
  }
  if (hit) persist(owner);
  return hit;
}
export function getJob(owner, id) {
  loadOwner(owner);
  const j = jobs.get(String(id));
  return j && j.owner === owner ? publicJob(j) : null;
}
/** 按幂等键找（没收到回执时用）；没受理过、或任务已经过期回 null。 */
export function getJobByKey(owner, key) {
  loadOwner(owner);
  const j = findByKey(mine(owner), checkKey(key));
  return j ? publicJob(j) : null;
}

// —— 输出 → 扩展名；裸 PCM 包成 WAV ——
function extOf(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('svg')) return 'svg';   // image/svg+xml：别落到兜底的 png
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mp4') && m.startsWith('video')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('quicktime')) return 'mov';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav') || m.includes('wave')) return 'wav';
  if (m.includes('flac')) return 'flac';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('aac') || m.includes('mp4')) return 'm4a';
  return '';
}
export function pcmToWav(pcm, sampleRate = 24000, channels = 1, bits = 16) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * channels * bits / 8, 28); h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
// 有的服务出错也回 HTTP 200，正文是自己的错误码（{"code":404,…}），类型还可能标成媒体：整份能当 JSON 读的不会是媒体文件
function isJsonText(bytes, head) {
  if (!/^[{[]/.test(head) || bytes.length > 1_000_000) return false;
  try { JSON.parse(bytes.toString('utf8')); return true; } catch { return false; }
}
function normalizeOutput(o, kind) {
  let { bytes, mime } = o;
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes || []);
  if (!bytes.length) throw bad('服务返回了空文件', 502);
  // 部分下载地址失效后以 HTTP 200 返回错误页，不能当成图片或视频存进作品库。
  const head = bytes.subarray(0, 256).toString('utf8').trimStart();
  if (/^(?:text\/html|application\/(?:[\w.+-]+\+)?json)\b/i.test(mime || '') || /^(?:<!doctype\s+html|<html\b|\{\s*"(?:error|message|detail)"\s*:)/i.test(head) || isJsonText(bytes, head)) {
    throw bad('服务返回了错误页面或数据，未收到媒体文件', 502);
  }
  if (/audio\/(l16|pcm)/i.test(mime || '')) {
    const rate = parseInt((String(mime).match(/rate=(\d+)/) || [])[1], 10) || 24000;
    bytes = pcmToWav(bytes, rate); mime = 'audio/wav';
  }
  let ext = extOf(mime);
  if (!ext) ext = { image: 'png', video: 'mp4', speech: 'mp3', music: 'mp3' }[kind];
  return { bytes, mime, ext, ...(o.signature ? { signature: String(o.signature) } : {}) };
}
// 作品宽高、WAV 波形的解析在 media-probe.mjs（列表补侧车也用）；这里转出口给老调用方
export { outputDims, svgDims };

// 视频的宽高时长、非 WAV 音频的波形要子进程，不挡任务完成：存完后台补，补上了推 studio.asset.updated 让开着的页面就地补上
function backfill(owner, dir, rec) {
  const kind = rec.kind || 'video';
  let p = null;
  if (kind === 'video' && !(rec.width > 0 && rec.duration > 0)) p = ensureVideoMeta(dir, rec.id);
  else if ((kind === 'audio' || kind === 'music') && !(Array.isArray(rec.peaks) && rec.peaks.length)) p = ensurePeaks(dir, rec.id);
  if (!p) return;
  p.then((patch) => {
    if (patch && Object.keys(patch).length) busPublish(owner, { type: 'studio.asset.updated', id: rec.id, patch });
  }).catch(() => {});
}

// 共享服务出错时别把管理员的地址漏给成员（日志里照记原话）
const scrub = (msg) => String(msg || '').replace(/\bprojects\/[\w:.-]+/g, 'projects/（已隐去）').replace(/https?:\/\/[^\s'"）)]+/g, '（地址已隐去）').replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?\b/gi, (h) => (/\.(com|net|org|io|ai|cn|dev|app|run)\b/i.test(h) ? '（地址已隐去）' : h));
const errText = (e) => String((e && (e.message || e)) || '生成失败').slice(0, 600);

/** vertex 方言借的 Gemini key：同一主人的第一个启用的 Gemini API 服务；主机兜底 config 的 geminiApiKey。 */
function companionGeminiKey(provider) {
  for (const p of usableProviders(provider.owner)) {
    if (p.enabled && p.dialect === 'gemini' && p.owner === provider.owner) { const k = providerSecret(p).key; if (k) return k; }
  }
  return provider.owner === HOST_OWNER ? GEMINI_API_KEY : '';
}

/**
 * 建任务：有空位立即开跑，满了就拒绝（开了等待队列则排队）。body = { kind, key（'<服务>/<模型>' 或裸模型 id；不给用默认）, prompt, negative?, params?, inputs?, thread?, parent?, idempotencyKey? }
 * opts：{ queue（默认 true；false = 不排队，满了直接抛 busy），source（studio | legacy | claude | api | trial）, onEvent(ev)（旧接口 SSE / Claude 工具推进度）, autoSave（默认 source==='studio'）,
 *         trace（{ entries, secrets }：记下每一步的原始请求与响应，试跑用）, resolved（{ provider, entry, card }：跳过按键解析，试跑草稿用）,
 *         turns（旧 image-chat 显式带的续改轮次 [{ userText, imageId }]）, quota（默认 true）, extraMeta（并进侧车）}
 * 回 { job: 公开形状, done: Promise<公开形状>, replayed? }；回了就是已受理。replayed = 这个幂等键受理过，回的是原任务的现状（失败了也照回）。
 * 参数 / 素材不过关直接抛（带 status）；
 * 满了、额度用完、记录存不下抛的另带 code 与 accepted:false（jobs/errors.mjs）——没建任务、没扣次数、没请求上游。
 */
export function startJob(ctx, body, opts = {}) {
  const owner = studioOwner(ctx);
  if (!owner) throw bad('这个身份不能用 Media Studio', 403);
  // 生成（花钱）跟着 studio 这个 agent 的开关走（全局开关 ∩ 按人授权，管理员也一样，同以前的 Gemini 开关）；
  // 服务与设置的管理不受它管（关着时也能先配好再开）
  if (!ctx.allowStudio) throw bad('Media Studio 未启用，或你的账号没有使用权限', 403);
  const idemKey = checkKey(body?.idempotencyKey);
  try { loadOwner(owner); } catch (e) { throw e?.corrupt ? corrupted({ accepted: false }) : unavailable('任务记录读取失败'); }
  const idem = idemKey ? { key: idemKey, hash: bodyHash(body) } : null;
  // 受理过的先认出来，后面的检查都不做：重发时服务可能停了、名额可能满了，但那个任务早就受理了
  const known = idem && findByKey(mine(owner), idemKey);
  if (known) {
    if (known.idem.hash !== idem.hash) throw idemConflict();
    return { job: publicJob(known), done: (!FINAL.has(known.state) && known.done) || Promise.resolve(publicJob(known)), warnings: [], replayed: true };
  }
  const { kind, hit, prompt, negative, params, warnings, inputs, thread, ...ready } = prepare(ctx, body, opts);
  const { provider, entry, card } = hit;
  // 刚空出来的位置先给排着的
  pump(owner);
  const waits = admission({ ...loadOf(owner), kind, queue: opts.queue !== false }) === 'wait';
  // 接着改「最后一张」的，排队前就定下是哪张：等轮到时，前面排着的可能又往这一组里添了新图
  const parent = waits && kind === 'image' && thread && !opts.newThread && !ready.parent && !inputs.some((x) => x.role === 'edit' && x.asset)
    ? media.loadImageChat(thread, ctx.media)?.turns?.at(-1)?.imageId || null : ready.parent;

  // 额度：花的是管理员的钱（共享服务 / 主机服务）才计成员额度；按这次要出的张数 / 条数计（一次 10 张就是 10 次）
  let charge = null;
  if (opts.quota !== false && ctx.kind === 'user' && provider.owner !== owner) {
    const r = chargeUsage(ctx, kind === 'video' ? 'video' : 'media', unitsOf(card, params));
    if (r.block) throw quotaErr(r.block);
    charge = r.charge;
  }

  const job = {
    id: media.newId(), owner, by: self(), kind, key: modelKey(provider.id, entry.id), prompt, negative, params,
    inputs: inputs.map((x) => x.pub), thread, parent, state: 'queued', progress: 0, elapsed: 0, eta: etaFor(kind, card),
    createdAt: Date.now(), finishedAt: null, result: [], error: null, source: opts.source || 'studio',
    providerName: provider.name, modelLabel: entry.label && entry.label !== entry.id ? entry.label : (card.label || entry.id),
    onEvent: opts.onEvent, dispatched: !waits, ...(idem ? { idem } : {}), ...(charge ? { charge } : {}),
  };
  arm(job);
  if (waits) try { pinInputs(owner, job.id, inputs); } catch (e) { if (charge) giveBack(owner, charge); throw e; }
  // spec 只有排队的才有：没有它的 queued 记录重启后不会被当成可以接着跑的
  if (waits) Object.assign(job, { waited: true, run: { ctx, opts },
    spec: specOf({ autoSave: opts.autoSave ?? job.source === 'studio', home: homeOf(), lent: ranByAdmin(ctx), unlisted: !provider.models.some((m) => m.id === entry.id) }) });
  jobs.set(job.id, job);
  recent.get(owner).unshift(job.id);
  // 排队的、带幂等键的要先记在盘上才算受理：键没记下就开跑，重启后拿同一个键重发会再提交一次。
  // 别的记不下来也照跑（写盘的错已经进日志）
  const must = waits || !!idem;
  if (!(must ? persistNow(owner) : flush(owner)) && must) { forget(job); dropPins(job); if (charge) giveBack(owner, charge); throw unavailable(); }
  try { markUsed(owner, job.key); } catch {}   // 目录的「新」标记：本人用过就不再算新
  emit(job);
  if (!waits) dispatch(job, ctx, { provider, entry, card, inputs, opts });
  return { job: publicJob(job), done: job.done, warnings };
}
// 现场里记一笔提交时的接口地址，继续查询时比对。地址里可能夹着凭据，只存摘要
const addressOf = (provider) => createHash('sha256').update(String(provider.baseUrl || '')).digest('hex').slice(0, 16);

// resume：继续查询的现场（resumeJob）；给了就只查结果，不读素材、不提交
async function execute(job, ctx, { provider, entry, card, inputs = [], opts = {}, resume = null }) {
  // 取消可能发生在入队与 setImmediate 之间，不能重新启动已结算的任务。
  if (job.state !== 'queued' || job.ac.signal.aborted) return;
  const t0 = (resume && job.startedAt) || Date.now();   // 继续查询的从当初提交算起
  job.state = 'running'; job.startedAt = t0;
  // 这一步必须在请求上游之前。排过队的记不下来就到此为止；没排过队的盘上没有可以重新开跑的记录，照跑
  // （带幂等键的也一样：受理时已经连键一起记下，重启后报中断、按键查得到，不会再提交）
  if (job.waited) {
    let claim = '', noted = false;
    for (let i = 0; ; i++) {
      claim ||= claimSubmit(job.id);
      if (claim === 'taken') {
        delete job.charge;   // 次数算在提交它的那个进程头上，这里不能退
        return close(job, { state: 'error', error: '此任务可能已由另一个服务进程提交，本次未重复提交' });
      }
      noted = !!claim && flush(job.owner);
      if (noted || i === 3) break;
      await new Promise((r) => setTimeout(r, 100));
      if (job.state !== 'running') return;
    }
    if (!noted) {
      if (claim) releaseSubmit(job.id);
      return close(job, { state: 'error', error: '任务记录写入失败，任务未开始' });
    }
  } else if (!resume) flush(job.owner);
  // 从这里起可能到达上游，次数不再退
  delete job.spec; delete job.charge; delete job.run; delete job.waited;
  emit(job);
  const eta = etaFor(job.kind, card);
  let lastEmit = 0, realProgress = null;
  const tick = (info = {}) => {
    if (FINAL.has(job.state)) return;
    job.elapsed = Math.round((Date.now() - t0) / 1000);
    if (typeof info.progress === 'number') realProgress = Math.max(0, Math.min(0.99, info.progress));
    job.progress = realProgress ?? Math.min(0.95, job.elapsed / eta);
    job.eta = info.eta ?? Math.max(0, eta - job.elapsed);
    if (info.note) job.note = String(info.note).slice(0, 120);
    if (info.detail) job.detail = info.detail;   // 方言自己的细节进度（本机 Qwen 的第几步 / 第几张），只走事件不落盘
    if (Date.now() - lastEmit >= 1000) { lastEmit = Date.now(); emit(job); }
  };
  const ticker = setInterval(() => tick(), 2000);
  ticker.unref?.();
  const settle = () => { clearInterval(ticker); dropPins(job); persistNow(job.owner); job._resolve?.(publicJob(job)); schedulePump(job.owner); };
  const member = isMemberOwner(provider.owner);
  let received = false;   // 结果已经拿到手，只差存作品
  try {
    // 成员自己的服务：每次发请求前再查一遍是公网（保存时查过，DNS 可能变）；真正连接时 dispatcher 还会查
    if (member && !NO_BASEURL.has(provider.dialect) && provider.baseUrl) await assertPublicUrl(provider.baseUrl);
    if (job.ac.signal.aborted) return;
    const actx = {
      secret: providerSecret(provider), signal: job.ac.signal, progress: tick,
      submitted: () => { if (!FINAL.has(job.state)) { job.uncancelable = true; emit(job); } },
      // 提交成功：记下上游任务号与继续查询的现场（state 为空 = 存不下，只记任务号）
      checkpoint: ({ upstreamId, state } = {}) => {
        if (FINAL.has(job.state)) return;
        if (upstreamId) job.upstreamId = String(upstreamId).slice(0, 200);
        if (state) job.resume = { ...state, at: addressOf(provider) };
        job.uncancelable = true;
        persistNow(job.owner); emit(job);
      },
      devKey: provider.dialect === 'vertex' ? companionGeminiKey(provider) : undefined,
      dispatcher: dispatcherFor(provider, job.owner),
      ...pollHook,
    };
    const req = resume ? null : {
      kind: job.kind, model: entry.id, card, prompt: job.prompt, negative: job.negative, params: job.params,
      inputs: inputs.map((x) => ({ role: x.role, data: readFileSync(x.file), mime: mimeType(x.file, { fallback: 'application/octet-stream' }), name: x.name, asset: x.asset,
        ...(x.previousInteractionId ? { previousInteractionId: x.previousInteractionId } : {}),
        ...(x.role === 'song' ? { signature: songSignature(x.file) } : {}) })),
      thread: null,
    };
    if (req && job.kind === 'image' && !opts.newThread && (job.thread || opts.turns?.length)) {
      applyImageThread(req, ctx, job, opts.turns);
      checkInputs(card, req.inputs.map((x) => ({ role: x.role, size: x.data.length, file: x.name })));
    }
    const adapter = resume ? null : adapterForCard(provider, card);
    let out, attempt = 0;
    if (resume) out = await RESUMERS[resume.via](resume, provider, { ...actx, recipe: recipeSavedAfter(provider.owner, provider.id, entry.id, job.createdAt) });
    else for (;;) {
      if (job.ac.signal.aborted) return;
      try { out = opts.trace ? await withTrace(opts.trace, () => adapter.run(req, provider, actx)) : await adapter.run(req, provider, actx); break; }
      catch (e) {
        // 只重试「确定没被受理」的：429 限流（上游拒收、不计费）、连接都没建立（拒连 / DNS 失败）。5xx、超时、连接中途断开
        // 都可能是请求已经发出去、上游已经开跑——再发一次就是重复计费（2026-11-04 契约复核）
        const st = e && e.status;
        const notSent = st === 429 || (e?.code === 'network' && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/.test(String(e.detail || e.message || '')));
        const retryable = notSent && !job.uncancelable && !job.ac.signal.aborted;
        if (!retryable || attempt >= (provider.retries ?? 1)) throw e;
        attempt++;
        tick({ note: `重试第 ${attempt} 次` });
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    if (job.state === 'canceled') return;   // 已放弃：结果到了也不要
    const assets = Array.isArray(out?.assets) ? out.assets : [];
    if (!assets.length) throw bad('服务没有返回结果', 502);
    const settings = effectiveStudioSettings(job.owner);
    const wantSave = opts.autoSave ?? job.source === 'studio';
    const saved = [];
    const batchId = assets.length > 1 ? media.newId() : null;
    const outputs = assets.map((a) => normalizeOutput(a, job.kind));
    received = true;   // 空文件、错误网页在上一行就拦下了，不算拿到
    // 上次没存成的沿用原来的作品 id：留在盘上的本体会被盖掉，不会每查一次多一份没有记录的文件
    const ids = assets.map((_, i) => opts.presetIds?.[i] || resume?.ids?.[i] || media.newId());   // 旧接口 SSE 的 start 先报了作品 id
    const store = (a, i) => {
      const o = outputs[i];
      const id = ids[i];
      // 图片产出都量宽高（视频任务的尾帧图也是一张图，方案 §11）
      const dims = job.kind === 'image' || ['png', 'jpg', 'webp', 'gif', 'svg'].includes(o.ext) ? outputDims(o.bytes, o.ext) : null;
      const parents = [...new Set([job.parent, ...job.inputs.map((x) => x.asset)].filter(Boolean))];
      const meta = {
        kind: assetKindOf(job.kind), prompt: job.prompt, model: entry.id, provider: provider.id, providerName: provider.name, dialect: provider.dialect,
        params: job.params, parents, ...(job.inputs.length ? { inputs: job.inputs } : {}), jobId: job.id, source: job.source,
        // 用量页按它分「服务器账号 / 自己的账号」：花的是谁的，出图时就定下
        ...(isMemberOwner(job.owner) ? { paidBy: provider.owner === job.owner ? 'own' : 'shared' } : {}),
        ...(job.negative ? { negativePrompt: job.negative } : {}),
        // 续改沿用根作品的编号，旧 image-chat 的会话分组照旧。
        ...(job.thread ? { sessionId: job.thread } : {}),
        ...(batchId ? { batchId, batchIndex: i } : {}),
        ...(dims ? { width: dims[0], height: dims[1] } : {}),
        // WAV 的波形和时长纯 JS 现算（几毫秒），跟着结果一起出去；别的格式要 ffmpeg，存完再后台补
        ...(o.ext === 'wav' ? (wavPeaks(o.bytes) || {}) : {}),
        ...(a.meta || {}), ...(opts.extraMeta || {}),
        // Lyria 4 的编辑签名另存 <id>.sig（太大不进侧车），侧车只记 signed——前端据此出「接着改这首」
        ...(o.signature ? { signed: true } : {}),
      };
      let rec = media.save(id, o.bytes, o.ext, meta, ctx.media);
      if (o.signature && !media.saveSignature(id, o.signature, ctx.media)) { delete rec.signed; media.updateMeta(id, { signed: false }, ctx.media); }
      if (wantSave) { const ws = autoSave(ctx, rec, settings); if (ws) rec = { ...rec, wsPath: ws }; }
      saved.push(publicAsset(rec));
      backfill(job.owner, ctx.media, rec);
    };
    try { assets.forEach(store); }
    catch (e) {
      // 原话里有媒体目录的绝对路径，只进服务日志
      console.error('[studio] 作品保存失败：', job.id, (e && e.message) || e);
      // 之后会整批重新取回：已经存下的几件先拿掉，免得出现两份
      if (canResume(job)) {
        for (const a of saved) try { deleteAsset(ctx, a.id, { withFile: true }); } catch {}
        job.resume.ids = ids;
      }
      throw Object.assign(new Error('作品保存失败'), { code: 'save_failed', detail: e?.code || '' });
    }
    job.result = saved;
    delete job.resume; delete job.resumable;
    job.state = 'done'; job.progress = 1; job.finishedAt = Date.now(); job.elapsed = Math.round((job.finishedAt - t0) / 1000); job.eta = 0;
    logCall(provider, { kind: job.kind, model: entry.id, status: 'ok', ms: job.finishedAt - t0 });
    // 以前被这个服务拒收过的取值这次成了：解除标记（方案 §11.4）
    try { if (clearRejected(provider.owner, provider.id, entry.id, job.params)) busPublish(job.owner, { type: 'studio.catalog' }); } catch {}
    emit(job);
  } catch (e) {
    if (job.state === 'canceled') return;
    const aborted = job.ac.signal.aborted;
    job.state = aborted ? 'canceled' : 'error';
    job.error = aborted ? null : (provider.owner === job.owner ? errText(e) : scrub(errText(e)));
    // 上游点名拒收了某个取值（中转站不认 svg / gif 这类）：记下来，报错头一行写成人话，目录里那一项标出来
    if (!aborted) {
      try {
        const rj = detectRejected(card, job.params, e);
        if (rj) {
          job.error = rejectedLine(rj) + '\n' + job.error;
          if (noteRejected(provider.owner, provider.id, entry.id, rj.key, rj.value)) busPublish(job.owner, { type: 'studio.catalog' });
        }
      } catch {}
    }
    // 默认都能继续查询。只有上游明说失败、或说查无此任务，再查也不会有结果。
    // 接口地址换过的不能信这两种答复：拿旧任务号去问新地址，本来就查不到，改回去还能取
    const moved = !!resume?.at && resume.at !== addressOf(provider), final = e?.code === 'upstream_failed' || e?.code === 'upstream_missing';
    if (!aborted && canResume(job) && (moved || !final)) { job.resumable = true; job.error += moved && final ? MOVED_HINT : received ? SAVE_HINT : upstreamDone(job.ac.signal) ? DONE_HINT : RESUME_HINT; }
    else { delete job.resume; delete job.resumable; }
    job.finishedAt = Date.now(); job.elapsed = Math.round((job.finishedAt - t0) / 1000);
    logCall(provider, { kind: job.kind, model: entry.id, status: aborted ? 'canceled' : 'error', ms: job.finishedAt - t0, error: aborted ? undefined : errText(e) + ((e?.code === 'blocked' || e?.code === 'save_failed') && e.detail && !errText(e).includes(e.detail) ? `（${e.detail}）` : '') });
    emit(job);
  } finally {
    settle();
  }
}

/** 取消：没发出去的直接停；发出去收不回的标「已放弃（仍可能计费）」。排队的要先记下来才算取消，记不下来抛 503、任务照旧排着。 */
export function cancelJob(owner, id) {
  loadOwner(owner);
  const job = jobs.get(String(id));
  if (!job || job.owner !== owner) return null;
  if (FINAL.has(job.state)) return publicJob(job);
  if (elsewhere(job)) throw bad('此任务由另一个服务进程处理，无法在此取消', 409);
  const patch = { state: 'canceled', note: job.uncancelable ? '已放弃（仍可能计费）' : '已取消' };
  // 带着 spec 的，盘上那份重启后会接着跑：没记下就说「已取消」，之后又会提交、计费
  if (job.spec) {
    const before = { ...job };
    finish(job, patch);
    if (!persistNow(owner)) {
      owed.set(owner, (owed.get(owner) || []).filter((c) => c !== before.charge));
      delete job.note;
      Object.assign(job, before);
      throw bad('任务记录写入失败，任务未取消，请稍后重试', 503);
    }
    try { job.ac?.abort(); } catch {}
    conclude(job);
    return publicJob(job);
  }
  try { job.ac?.abort(); } catch {}
  close(job, patch);
  return publicJob(job);
}

/**
 * 不进任务表、不落媒体库，直接跑一次（桌面 Claude Code 的 stdio MCP 用：它是独立进程，作品写到它自己指定的路径）。
 * 身份固定是主机管理员（读主机的 Studio 服务与密钥）。回 { outputs: [{ bytes, mime, ext }], provider, entry }。
 */
// inputs：[{ role, file（绝对路径） }]——桌面 Claude Code 本来就能读整台机器，这里不套工作空间守卫；角色与张数照卡查。signal：调用方中断。
export async function runDirect({ kind, key, prompt = '', negative = '', params = {}, inputs = [], signal, onProgress } = {}) {
  if (!KINDS.includes(kind)) throw bad('kind 只能是 ' + KINDS.join(' / '));
  const hit = key ? resolveAny(key, kind, HOST_OWNER) : defaultFor(kind, HOST_OWNER);
  if (!hit) throw bad(key ? notFound(key) : '还没有能用的媒体服务：先在 设置 › Media Studio 里加一个', 404);
  const { provider, entry, card } = hit;
  const ins = (Array.isArray(inputs) ? inputs : []).map((x) => {
    if (!x || !ROLES.includes(x.role)) throw bad('素材的角色只能是 ' + ROLES.join(' / '));
    const file = String(x.file || '');
    let st;
    try { st = statSync(file); } catch { throw bad('素材文件不存在：' + file); }
    if (!st.isFile()) throw bad('素材不是文件：' + file);
    return { role: x.role, file, size: st.size, name: path.basename(file) };
  });
  checkInputs(card, ins);
  const raw = { ...(entry.defaults || {}), ...params };
  applyEditDefaults(card, raw, { inputs: ins });
  const flags = generationFlags(card, ins, null, params);
  const { params: norm, warnings } = normalizeWithOver(card, raw, flags, { only: Object.keys(params || {}) });
  const req = {
    kind, model: entry.id, card, prompt: String(prompt || '').trim(),
    negative: card.negative ? card.negative(negative) : String(negative || ''),
    params: norm,
    inputs: ins.map((x) => ({ role: x.role, data: readFileSync(x.file), mime: mimeType(x.file, { fallback: 'application/octet-stream' }), name: x.name, ...(x.role === 'song' ? { signature: songSignature(x.file) } : {}) })),
    thread: null,
  };
  const t0 = Date.now();
  const timeout = AbortSignal.timeout(20 * 60_000);
  const out = await adapterForCard(provider, card).run(req, provider, {
    secret: providerSecret(provider), signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    progress: () => onProgress?.(Math.round((Date.now() - t0) / 1000)), submitted: () => {},
    devKey: provider.dialect === 'vertex' ? companionGeminiKey(provider) : undefined,
  });
  return { outputs: (out?.assets || []).map((a) => normalizeOutput(a, kind)), provider, entry, warnings };
}

/**
 * 继续查询：已提交、因轮询超时 / 服务重启中断、记有上游任务号的任务，只轮询 + 取结果，不重新提交、不再计额度。
 * 可以暂时超过并发上限。回公开形状；任务不存在回 null；不能继续查询（旧记录、上游明说失败、还在跑）抛 409。Key 从服务现在的配置取。
 */
export function resumeJob(ctx, id) {
  const owner = studioOwner(ctx);
  if (!owner) throw bad('这个身份不能用 Media Studio', 403);
  if (!ctx.allowStudio) throw bad('Media Studio 未启用，或你的账号没有使用权限', 403);
  loadOwner(owner);
  const job = jobs.get(String(id));
  if (!job || job.owner !== owner) return null;
  if (!FINAL.has(job.state)) throw bad('任务还在进行中', 409);
  if (job.state !== 'error' || !job.resumable || !canResume(job)) throw bad('这个任务不能继续查询：没有上游任务的记录，或上游已明确失败', 409);
  // 不看并发上限，也不排队：只查结果、不下单，而上游的结果只留一小段时间，等前面排着的跑完就过期了
  continueJob(job, ctx);
  return publicJob(job);
}

// 把一个有现场的任务重新跑起来（只查结果）；解析不到服务直接抛，任务保持原样
function continueJob(job, ctx) {
  // 没有现场就去跑等于重新提交
  if (!canResume(job)) throw bad('这个任务不能继续查询：没有上游任务的记录', 409);
  // 按裸 id 发起、服务里没列的内置模型，也要认得回来
  const hit = resolveAny(job.key, job.kind, job.owner) || resolveUnlisted(job.key, job.owner, job.kind);
  if (!hit) throw bad(closedReason(job.key, job.owner) || notFound(job.key), 404);
  const { provider, entry, card } = hit;
  // 服务改成了别的协议：这个任务号在新地址上查不到，查了会被当成「查无此号」丢掉现场
  if (job.resume.via !== 'recipe' && job.resume.via !== provider.dialect) throw bad('这个服务的接口协议已更改，无法继续查询；改回原协议后可以再试', 409);
  Object.assign(job, { by: self(), state: 'queued', error: null, note: '继续查询上游结果', finishedAt: null, progress: 0, elapsed: 0, resumable: false, dispatched: true, uncancelable: true });
  arm(job);
  persist(job.owner);
  emit(job);
  dispatch(job, ctx, { provider, entry, card, resume: job.resume, opts: { autoSave: job.source === 'studio' } });
}

/** 服务启动时调：把主机与各成员有现场的未完成任务接着查、还在排队的接着排。成员按账号列表反查目录（目录名可能是 h- 哈希），
 *  不等本人打开创作页——上游结果多是有时效的签名地址，拖久了 poll 完成也下载不到。
 *  production = false（调试实例、桌面内嵌实例）：确认这份数据没有别的服务进程在管，过一会儿才接手。 */
export function resumeInterrupted({ production = true } = {}) {
  setStandby(!production);
  const owners = new Set([HOST_OWNER]);
  try { for (const u of listUsers()) if (u && u.id) owners.add(ownerKey('user', u.id)); } catch {}
  try {
    for (const d of readdirSync(path.join(STUDIO_DIR, 'users'), { withFileTypes: true })) {
      if (d.isDirectory() && /^[A-Za-z0-9_-]{1,64}$/.test(d.name) && !d.name.startsWith('h-')) owners.add('u:' + d.name);
    }
  } catch {}
  loadAll(owners);
}
let retry = null;
// 那一刻读不出来的隔几秒再试，直到读出来：没人打开创作页的话，排着的、已经计费的会一直停着
function loadAll(owners) {
  const left = [];
  for (const o of owners) {
    try { if (existsSync(fileOf(o))) loadOwner(o); }
    catch (e) { left.push(o); if (!e?.status) console.error('[studio] 读任务记录失败：', (e && e.message) || e); }
  }
  clearTimeout(retry);
  if (left.length) { retry = setTimeout(() => loadAll(left), 3000); retry.unref?.(); }
}

/** 删号：停掉这个人还在跑和排着的任务，记录从内存里去掉、不再写盘。先摘掉已载入的标记，收尾时就不会落盘也不会补位。 */
export function forgetOwner(owner) {
  loaded.delete(owner);
  clearTimeout(timers.get(owner));
  timers.delete(owner); owed.delete(owner); sigs.delete(owner);
  for (const [id, job] of jobs) {
    if (job.owner !== owner) continue;
    if (!FINAL.has(job.state)) {
      job.state = 'canceled'; job.finishedAt = Date.now();
      try { job.ac?.abort(); } catch {}
      emit(job);   // 托管平台靠结束事件判断忙闲，不发这几条会一直算在跑
      job._resolve?.(publicJob(job));
    }
    jobs.delete(id);
  }
  recent.delete(owner);
}

/** 单测等任务结束：回 resumeJob 之后的 done（公开形状）。 */
export const _jobDoneForTests = (id) => jobs.get(String(id))?.done;
export function _setJobPollForTests(h) { pollHook = h || {}; }
export function _resetJobsForTests() {
  for (const t of timers.values()) clearTimeout(t);
  clearTimeout(retry);
  for (const m of [jobs, recent, loaded, aliveAssets, timers, owed, sigs]) m.clear();
  _resetInstanceForTests();
}
