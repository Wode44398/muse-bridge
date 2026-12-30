// Antigravity 会话列表、过滤排序、历史恢复、隐藏与收藏。
// agy acp 没有物理删除会话接口：「隐藏」在本地侧车表标 hidden；「彻底删除」（session-purge.mjs）删掉 agy 的文件后
// 在侧车表留一条 deleted 墓碑——agy 进程没退出前 session/list 可能还列着它，所有列表 / 详情 / 搜索都靠墓碑挡掉。
// session/list 返回全量会话且 cwd 混有 URL 编码与守护进程默认目录，在此统一解码、去伪、按项目过滤并按时间降序排列。

import path from 'node:path';
import { readJson, writeJson } from '@bridge/core/jsonfile.mjs';
import { normalizeAgyPath, foldAgyPath } from './paths.mjs';
import { reconstructHistoryMessages, extractConfigSummary } from './events.mjs';
import { loadAgySettings } from './settings.mjs';
import { findProjectByPath, getProject, authorizeProjectPath } from './projects.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { backgroundOn } from '@bridge/core/runtime/background-session.mjs';
import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { acpPrimary, acpFor } from './acp/index.mjs';
import { settleData } from './member/records.mjs';
import { runningLane } from './member/running.mjs';
import { buildAgySessionTooling } from './mcp/config.mjs';
import { resolveAgyPrompt } from './prompt/turn.mjs';
import { readToolOutputs, applyToolOutputs } from './tool-outputs.mjs';
import { collectDeliverableAttachments } from './deliverables.mjs';
import { sessionBrainDir } from './background.mjs';
import { hasProtectedSubagents } from './subagents.mjs';
import {
  armSubagentMonitor,
  getPassiveBackgroundGen,
  markSessionTranscriptSynced,
  noteSessionOwner,
  syncDiskTailIntoHistory,
} from './subagent-monitor.mjs';
import { extractRecentSessionDirs } from './recent-dirs.mjs';
import { isStandaloneCwd, outsideProjectIds, officialScratchDir } from './standalone.mjs';
import { isAgySpareSession, sweepSpareLeftovers } from './spare-ids.mjs';
import {
  resolveEffectiveContextUsage,
  getAgyContextLimits,
  linesOpened,
  peekAgyContextLimits,
  warmAgyContextLimits,
} from './context-limits.mjs';
import { applyUserMedia } from './user-media.mjs';
import { stripPluginNotes } from './plugin-note.mjs';
import {
  getDiskHistoryStamp,
  readDiskSessionHistory,
  computeAgyDetailFingerprint,
} from './disk-history.mjs';

export { extractRecentSessionDirs };

const LIST_CACHE_TTL_MS = 5_000;
// 每个 agy 进程各一份列表缓存：主机一个进程、每个成员各一个，会话库互不相通。
// 共用一份的话，两个人前后脚取列表时，后一个会拿到前一个的会话（标题、目录、id）。
let listGen = 0;
const listCaches = new WeakMap();   // AcpClient -> { gen, at, raw, inflight }
function listCacheOf(client) {
  let c = listCaches.get(client);
  if (!c) { c = { gen: -1, at: 0, raw: null, inflight: null }; listCaches.set(client, c); }
  if (c.gen !== listGen) { c.gen = listGen; c.at = 0; c.raw = null; c.inflight = null; }
  return c;
}

function metaFile(agyDir) {
  return path.join(agyDir, 'sessions-meta.json');
}

function readMetaStore(agyDir) {
  if (!agyDir) return { sessions: {} };
  const data = readJson(metaFile(agyDir), { sessions: {} });
  return {
    sessions: data && typeof data.sessions === 'object' && !Array.isArray(data.sessions)
      ? data.sessions
      : {},
  };
}

function writeMetaStore(agyDir, store) {
  if (!agyDir) return;
  writeJson(metaFile(agyDir), store, 2);
}

// 用代数作废在途的 session/list 请求，避免失效前发出的慢请求回包后把陈旧快照写回缓存
export function invalidateSessionsCache() {
  listGen++;
}

// 零 RPC 查当前进程最近一次 session/list 内存缓存里的单条摘要（供详情快读兜底标题与 cwd）
function peekCachedSessionEntry(client, sessionId) {
  const c = client ? listCaches.get(client) : null;
  if (!c || !Array.isArray(c.raw)) return null;
  return c.raw.find((x) => x && x.sessionId === sessionId) || null;
}

// 回复正文里的交付物链接 → 这条消息的成品附件卡
function attachDeliverables(messages, { workDir = '', additionalDirectories = [], uploads, artifactDir = '' } = {}) {
  for (const m of (Array.isArray(messages) ? messages : [])) {
    if (m?.role !== 'assistant' || !m.text) continue;
    const atts = collectDeliverableAttachments(m.text, { workDir, additionalDirectories, uploads, artifactDir });
    if (atts.length) m.attachments = atts;
  }
}

export function getSessionMeta(agyDir, sessionId) {
  if (!agyDir || !sessionId) return null;
  const store = readMetaStore(agyDir);
  return store.sessions[String(sessionId)] || null;
}

/**
 * 会话对外显示的标题（侧车表里的三样按这个次序）：用户改的名字（customTitle）> 派活时起的标题（familyTitle，
 * 被别的会话派活开出来的会话才有，见 noteSessionMeta）> agy 自己起的（title）。都没有回 ''。
 * 列表、详情、协作驱动的 title() 与在跑表都走它；另有现取的标题（session/list、回放、挂载快照）的地方，把它们排在 familyTitle 之后。
 */
export function sessionTitleOf(meta) {
  if (!meta || typeof meta !== 'object') return '';
  return String(meta.customTitle || meta.familyTitle || meta.title || '');
}

// 整张会话元数据表（读一次盘）：一次要查好几个会话的调用方（协作在跑表的一次汇总，collab.mjs）先拿它再逐个查，
// 不必每个会话各读一遍文件。只读，别改返回的对象。
export function readSessionMetaMap(agyDir) {
  return readMetaStore(agyDir).sessions;
}

export function isSessionDeleted(agyDir, sessionId) {
  return !!getSessionMeta(agyDir, sessionId)?.deleted;
}

// 彻底删除后只留墓碑：别的字段（标题、cwd、审批记录……）一并丢掉，不可恢复
export function markSessionDeleted(agyDir, sessionId) {
  if (!agyDir || !sessionId) return false;
  const store = readMetaStore(agyDir);
  store.sessions[String(sessionId)] = { deleted: true, deletedAt: new Date().toISOString() };
  writeMetaStore(agyDir, store);
  invalidateSessionsCache();
  return true;
}

// 收藏不动 updatedAt：收藏一下不该把会话顶到列表最前面
export function setSessionFavorite(agyDir, sessionId, favorite) {
  if (!agyDir || !sessionId) return null;
  const id = String(sessionId);
  const store = readMetaStore(agyDir);
  const prev = store.sessions[id] || {};
  if (prev.deleted) return null;
  const next = { ...prev };
  if (favorite) next.favorite = true;
  else delete next.favorite;
  store.sessions[id] = next;
  writeMetaStore(agyDir, store);
  invalidateSessionsCache();
  return next;
}

// 后台标记（background-session.mjs）：同样不动 updatedAt。没有记录的会话不凭空建一条
export function setSessionBackground(agyDir, sessionId, on) {
  if (!agyDir || !sessionId) return null;
  const id = String(sessionId);
  const store = readMetaStore(agyDir);
  const prev = store.sessions[id];
  if (!prev || prev.deleted) return null;
  const next = { ...prev };
  if (on) next.background = true;
  else delete next.background;
  store.sessions[id] = next;
  writeMetaStore(agyDir, store);
  invalidateSessionsCache();
  return next;
}

function mergeExtraDirs(prevDirs = [], nextDirs) {
  if (!Array.isArray(nextDirs)) return Array.isArray(prevDirs) ? prevDirs : [];
  const seen = new Set();
  const out = [];
  for (const raw of [...(Array.isArray(prevDirs) ? prevDirs : []), ...nextDirs]) {
    const norm = normalizeAgyPath(raw);
    if (!norm) continue;
    const key = foldAgyPath(norm);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

// 判断路径是否为桥接层为常驻守护进程创建的占位目录（含跨实例/临时目录残留），避免把 daemon-cwd 误当真实项目
export function isDaemonPseudoCwd(rawPath, daemonCwd = '', platform = process.platform) {
  const norm = rawPath ? normalizeAgyPath(rawPath, platform) : '';
  if (!norm) return false;
  if (daemonCwd && foldAgyPath(norm, platform) === foldAgyPath(daemonCwd, platform)) return true;
  // 测试实例的数据根不一定叫 agy（如 agy-fix1-verify-xxx\daemon-cwd），按目录名 daemon-cwd 一律认作占位目录
  return /(?:^|[\\/])daemon-cwd(?:[\\/]|$)/i.test(norm);
}

export function noteSessionMeta(agyDir, sessionId, patch = {}) {
  if (!agyDir || !sessionId) return null;
  const id = String(sessionId);
  const store = readMetaStore(agyDir);
  const prev = store.sessions[id] || {};
  // 删掉的会话不许被迟到的标题 / 收尾记录写活
  if (prev.deleted) return null;
  const mergedDirs = mergeExtraDirs(prev.additionalDirectories, patch.additionalDirectories);
  const cleanCwd = patch.cwd && !isDaemonPseudoCwd(patch.cwd)
    ? normalizeAgyPath(patch.cwd)
    : '';
  const prevInterrupted = Array.isArray(prev.interruptedTurns) ? prev.interruptedTurns : [];
  const nextInterrupted = patch.appendInterruptedTurn
    ? [...prevInterrupted, {
      prompt: String(patch.appendInterruptedTurn.prompt || '').trim().slice(0, 2000),
      partialText: String(patch.appendInterruptedTurn.partialText || '').trim().slice(0, 4000),
      at: patch.appendInterruptedTurn.at || new Date().toISOString(),
    }].slice(-40)
    : prevInterrupted;
  const prevUserMedia = Array.isArray(prev.userMedia) ? prev.userMedia : [];
  const nextUserMedia = patch.appendUserMedia && Array.isArray(patch.appendUserMedia.images) && patch.appendUserMedia.images.length
    ? [...prevUserMedia, {
      prompt: String(patch.appendUserMedia.prompt || '').trim().slice(0, 400),
      images: patch.appendUserMedia.images.slice(0, 20).map((img) => ({
        path: String(img.path || '').slice(0, 1000),
        name: String(img.name || '').slice(0, 200),
        ...(img.mimeType ? { mimeType: String(img.mimeType).slice(0, 80) } : {}),
        ...(Number.isFinite(Number(img.size)) ? { size: Number(img.size) } : {}),
      })).filter((img) => img.path),
      at: patch.appendUserMedia.at || new Date().toISOString(),
    }].filter((item) => item.images.length > 0).slice(-40)
    : prevUserMedia;
  // familyTitle（前端第二批 S2）= 派活时起的标题：被别的会话派活开出来的会话，协作驱动 spawn 拿到会话 id 时记一次（collab.mjs）。
  // 显示次序 customTitle > familyTitle > agy 自己起的（sessionTitleOf）；它不占 customTitle 那一格——那一格是用户改名，
  // 占了改名框会预填派活标题，用户清掉名字也回不到派活标题。
  // 有 familyTitle 时 title 也固定成它，agy 之后每轮自己起的标题不再写进来：本扩展里还有几处读「customTitle || title」
  //（通知标题 presence.mjs、会话工具里的调用方标题 mcp/groups/sessions.mjs、设备上「谁在操作」的提示 mcp/hub.mjs、改名接口的返回），
  // 这样它们不用逐处改就是同一个次序。agy 自己起的那个仍在它自己的会话库里（session/list 的 title），这里不另存。
  const familyTitle = patch.familyTitle !== undefined
    ? String(patch.familyTitle || '').replace(/\s+/g, ' ').trim().slice(0, 240)
    : String(prev.familyTitle || '');
  const next = {
    ...prev,
    ...(cleanCwd ? { cwd: cleanCwd } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId || null } : {}),
    ...(mergedDirs.length ? { additionalDirectories: mergedDirs } : {}),
    ...(familyTitle ? { familyTitle, title: familyTitle } : (patch.title ? { title: String(patch.title).slice(0, 240) } : {})),
    ...(patch.customTitle !== undefined ? { customTitle: String(patch.customTitle || '').trim().slice(0, 240) } : {}),
    ...(typeof patch.hidden === 'boolean' ? { hidden: patch.hidden } : {}),
    ...(patch.promptPreset ? { promptPreset: patch.promptPreset } : {}),
    ...(patch.background === true ? { background: true } : {}),
    // 插件开的会话（plugin-origin.mjs）
    ...(patch.origin?.kind === 'plugin'
      ? { origin: { kind: 'plugin', plugin: String(patch.origin.plugin || '').slice(0, 80), label: String(patch.origin.label || '').slice(0, 60), attended: patch.origin.attended === true } }
      : {}),
    ...(patch.config && typeof patch.config === 'object'
      ? { config: { ...(prev.config || {}), ...patch.config } }
      : {}),
    ...(patch.toolApprovals && typeof patch.toolApprovals === 'object'
      ? { toolApprovals: { ...(prev.toolApprovals || {}), ...patch.toolApprovals } }
      : {}),
    ...(patch.toolApprovalNotes && typeof patch.toolApprovalNotes === 'object'
      ? { toolApprovalNotes: { ...(prev.toolApprovalNotes || {}), ...patch.toolApprovalNotes } }
      : {}),
    ...(nextInterrupted.length ? { interruptedTurns: nextInterrupted } : {}),
    ...(nextUserMedia.length ? { userMedia: nextUserMedia } : {}),
    ...(patch.lastTurnStatus ? { lastTurnStatus: patch.lastTurnStatus } : {}),
    ...(patch.lastTurnStats && typeof patch.lastTurnStats === 'object' ? { lastTurnStats: patch.lastTurnStats } : {}),
    updatedAt: patch.updatedAt || new Date().toISOString(),
  };
  if (next.cwd && isDaemonPseudoCwd(next.cwd)) delete next.cwd;
  if (!familyTitle) delete next.familyTitle;
  const o = patch.appendOwnTurn, cut = (s, n) => String(s || '').trim().slice(0, n);
  if (o) next.ownTurns = [...(prev.ownTurns || []), { ...o, prompt: cut(o.prompt, 2000), text: cut(o.text, 200), at: Date.now() }].slice(-20);
  store.sessions[id] = next;
  writeMetaStore(agyDir, store);
  invalidateSessionsCache();
  return next;
}

// 工作目录整体挪了（核心 collab/move.mjs 经协作驱动的 pathMoved 调）：侧车表里每个会话的 cwd 与附加目录交给 map(dir) → 新路径 | null（null = 不动）。
// 一次落盘、不动 updatedAt（挪目录不算会话有动静，列表顺序不变）；彻底删掉的墓碑不碰。返回改了几个会话。
export function rebaseSessionDirs(agyDir, map) {
  if (!agyDir || typeof map !== 'function') return 0;
  const store = readMetaStore(agyDir);
  let n = 0;
  for (const [id, meta] of Object.entries(store.sessions)) {
    if (!meta || typeof meta !== 'object' || meta.deleted) continue;
    let hit = false;
    const next = { ...meta };
    const cwd = meta.cwd ? map(meta.cwd) : null;
    if (cwd && cwd !== meta.cwd) { next.cwd = normalizeAgyPath(cwd); hit = true; }
    if (Array.isArray(meta.additionalDirectories)) {
      const dirs = meta.additionalDirectories.map((d) => (typeof d === 'string' && map(d)) || d);
      if (dirs.some((d, i) => d !== meta.additionalDirectories[i])) { next.additionalDirectories = [...new Set(dirs)]; hit = true; }
    }
    if (!hit) continue;
    store.sessions[id] = next;
    n++;
  }
  if (n) { writeMetaStore(agyDir, store); invalidateSessionsCache(); }
  return n;
}

export function rememberSessionConfig(agyDir, sessionId, configPatch = {}, extra = {}) {
  const clean = {};
  for (const k of ['model', 'thought_level', 'mode']) {
    if (typeof configPatch[k] === 'string' && configPatch[k]) clean[k] = configPatch[k];
  }
  return noteSessionMeta(agyDir, sessionId, { ...extra, config: clean });
}

export function hideSession(agyDir, sessionId) {
  if (!sessionId) return false;
  noteSessionMeta(agyDir, sessionId, { hidden: true });
  return true;
}

// 批量隐藏一批会话：一次落盘、跳过已彻底删除的墓碑，保留原 updatedAt 以便恢复后顺序不乱。
export function hideSessions(agyDir, sessionIds) {
  if (!agyDir || !Array.isArray(sessionIds)) return [];
  const seen = new Set();
  const ids = [];
  for (const raw of sessionIds) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (!ids.length) return [];
  const store = readMetaStore(agyDir);
  const now = new Date().toISOString();
  const hidden = [];
  for (const id of ids) {
    const prev = store.sessions[id] || {};
    if (prev.deleted) continue;
    store.sessions[id] = { ...prev, hidden: true, updatedAt: prev.updatedAt || now };
    hidden.push(id);
  }
  if (hidden.length > 0) {
    writeMetaStore(agyDir, store);
    invalidateSessionsCache();
  }
  return hidden;
}

export function restoreSession(agyDir, sessionId) {
  if (!sessionId) return false;
  noteSessionMeta(agyDir, sessionId, { hidden: false });
  return true;
}

export function countHiddenSessions(agyDir) {
  if (!agyDir) return 0;
  const store = readMetaStore(agyDir);
  let count = 0;
  for (const meta of Object.values(store.sessions)) {
    if (meta && meta.hidden && !meta.deleted) count++;
  }
  return count;
}

export function restoreAllHiddenSessions(agyDir) {
  if (!agyDir) return 0;
  const store = readMetaStore(agyDir);
  let restored = 0;
  for (const meta of Object.values(store.sessions)) {
    if (meta && meta.hidden && !meta.deleted) {
      meta.hidden = false;
      restored++;
    }
  }
  if (restored > 0) {
    writeMetaStore(agyDir, store);
    invalidateSessionsCache();
  }
  return restored;
}

export function renameSession(agyDir, sessionId, customTitle) {
  if (!sessionId) return null;
  return noteSessionMeta(agyDir, sessionId, { customTitle: String(customTitle ?? '') });
}

function toTimestampMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const t = Date.parse(String(val || ''));
  return Number.isFinite(t) ? t : 0;
}

// 纯函数：对 session/list 原始结果做路径解码、剔除回填的守护目录伪路径、合并本地元数据并按项目/搜索词过滤排序
export function filterAgySessionList(rawSessions = [], {
  metaMap = {},
  daemonCwd = '',
  cwd = '',
  projectId = '',
  projectsFile = '',
  query = '',
  includeHidden = false,
  // 后台会话：'' 不返回（只计数）；'only' 只返回它们；'include' 和普通会话一起返回。已归档的算归档，不算后台
  background = '',
  // 用户关闭了后台会话（设置 › 协作）：标记当没有，全部进主列表，也不给 backgroundCount
  allowBackground = true,
  // 正在等人处理的会话 id：后台会话停在审批或提问上时按普通会话返回，处理完再回去
  pendingIds = null,
  platform = process.platform,
  // 对话（不属于任何项目 / 文件夹，见 standalone.mjs）：官方客户端发起的按 id 认，bridge 发起的按工作目录认
  standaloneIds = null,
  isStandaloneDir = null,
} = {}) {
  let targetFoldedCwd = cwd ? foldAgyPath(cwd, platform) : '';
  if (!targetFoldedCwd && projectId && projectsFile) {
    const proj = getProject(projectsFile, projectId);
    if (proj?.path) targetFoldedCwd = foldAgyPath(proj.path, platform);
  }
  const q = String(query || '').trim().toLowerCase();

  const seen = new Set();
  const merged = [];
  let hiddenCount = 0;
  let backgroundCount = 0;

  const pushItem = (rawId, rawCwd, rawTitle, rawUpdatedAt) => {
    const id = String(rawId || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);

    const meta = metaMap[id] || {};
    if (meta.deleted) return;
    if (meta.hidden) hiddenCount++;
    if (meta.hidden && !includeHidden) return;
    const tagged = allowBackground && !!meta.background;
    const inBackground = tagged && !meta.hidden && !pendingIds?.has(id);
    if (inBackground) backgroundCount++;
    if (inBackground ? !background : background === 'only') return;

    const normFromMeta = meta.cwd && !isDaemonPseudoCwd(meta.cwd, daemonCwd, platform)
      ? normalizeAgyPath(meta.cwd, platform)
      : '';
    const normFromAgy = rawCwd && !isDaemonPseudoCwd(rawCwd, daemonCwd, platform)
      ? normalizeAgyPath(rawCwd, platform)
      : '';
    const resolvedCwd = normFromMeta || normFromAgy;

    // 用户改的名字 > 派活时起的标题 > agy 这会儿报的 > 侧车表里记的
    const title = String(meta.customTitle || meta.familyTitle || rawTitle || meta.title || '新对话').trim();
    const updatedAt = rawUpdatedAt || meta.updatedAt || '';
    const updatedMs = Math.max(toTimestampMs(rawUpdatedAt), toTimestampMs(meta.updatedAt));

    if (targetFoldedCwd) {
      if (!resolvedCwd || foldAgyPath(resolvedCwd, platform) !== targetFoldedCwd) return;
    }

    if (q) {
      const hay = `${title}\n${resolvedCwd}`.toLowerCase();
      if (!hay.includes(q)) return;
    }

    const standalone = Boolean((standaloneIds && standaloneIds.has(id)) || (resolvedCwd && isStandaloneDir && isStandaloneDir(resolvedCwd)));
    const matchedProj = (!standalone && !meta.projectId && resolvedCwd && projectsFile)
      ? findProjectByPath(projectsFile, resolvedCwd)
      : null;

    merged.push({
      sessionId: id,
      cwd: resolvedCwd,
      projectId: standalone ? null : (meta.projectId || matchedProj?.id || null),
      projectName: standalone ? '' : (matchedProj?.name || (resolvedCwd ? path.basename(resolvedCwd) || resolvedCwd : '')),
      ...(standalone ? { standalone: true } : {}),
      title,
      customTitle: meta.customTitle || '',
      // 被别的会话派活开出来的才带：前端据此在收到 agy 自己起的标题（title 事件）时不去改这一行
      ...(meta.familyTitle ? { familyTitle: meta.familyTitle } : {}),
      updatedAt: updatedMs ? new Date(updatedMs).toISOString() : String(updatedAt || ''),
      updatedMs,
      hidden: !!meta.hidden,
      ...(meta.favorite ? { favorite: true } : {}),
      ...(tagged ? { background: true } : {}),
      ...(meta.origin?.kind === 'plugin' ? { origin: 'plugin', originLabel: meta.origin.label || meta.origin.plugin } : {}),
      config: meta.config || null,
    });
  };

  for (const item of (Array.isArray(rawSessions) ? rawSessions : [])) {
    if (!item || typeof item !== 'object') continue;
    pushItem(item.sessionId, item.cwd, item.title, item.updatedAt);
  }

  // 本地已由 ACP 确认创建或恢复、尚未刷入 agy 摘要库的会话一并补入列表，防止新建对话瞬间在侧栏消失
  for (const [id, meta] of Object.entries(metaMap)) {
    if (!seen.has(id) && meta && !meta.deleted && (meta.cwd || meta.title || meta.customTitle || meta.familyTitle)) {
      pushItem(id, meta.cwd || '', meta.title || '新对话', meta.updatedAt || '');
    }
  }

  merged.sort((a, b) => b.updatedMs - a.updatedMs || a.sessionId.localeCompare(b.sessionId));
  return { sessions: merged, hiddenCount, ...(allowBackground ? { backgroundCount } : {}) };
}

export async function fetchRawSessionList(client, { refresh = false } = {}) {
  if (refresh) listGen++;
  const cache = listCacheOf(client);

  if (cache.raw && Date.now() - cache.at < LIST_CACHE_TTL_MS) return cache.raw;
  if (cache.inflight) return cache.inflight;

  const reqGen = listGen;
  const inflight = client.listSessions({ cwd: client.daemonCwd })
    .then((sessions) => {
      // 取的途中被作废过（代数变了）就不写回，免得慢请求把陈旧快照塞进缓存
      if (reqGen === listGen && listCaches.get(client) === cache && cache.gen === reqGen) {
        cache.at = Date.now();
        cache.raw = sessions;
      }
      return sessions;
    })
    .finally(() => {
      if (cache.inflight === inflight) cache.inflight = null;
    });

  cache.inflight = inflight;
  return inflight;
}

// 停在审批或提问上的会话
function awaitingUser(ctx) {
  const waiting = (g) => g.sessionId && (g.pendingPermission || g.pendingPermissions?.length || g.pendingQuestion);
  return new Set(getLiveGens(`agy:${ctx?.key || 'admin'}`).filter(waiting).map((g) => g.sessionId));
}

export async function listAgySessions(ctx, { cwd = '', projectId = '', query = '', includeHidden = false, background = '', refresh = false } = {}) {
  const member = boxed(ctx);
  await settleData(ctx);
  const client = acpPrimary(ctx);
  const store = readMetaStore(ctx?.agyDir);
  let rawSessions = [];
  let warning = '';
  try {
    // 进沙箱的成员：会话都是在这里开的，侧车表里全有，不为列个表就把进程拉起来（一个两百多 MB）
    if (!member || client.proc) rawSessions = await fetchRawSessionList(client, { refresh });
  } catch (err) {
    warning = err?.message || String(err);
  }
  // 新建页打字时预建、还没发第一句的会话（spare.mjs）不进列表
  sweepSpareLeftovers(ctx);
  rawSessions = rawSessions.filter((s) => !isAgySpareSession(ctx, s?.sessionId));

  const filtered = filterAgySessionList(rawSessions, {
    metaMap: store.sessions,
    daemonCwd: client.daemonCwd,
    cwd,
    projectId,
    projectsFile: ctx?.agyProjects || '',
    query,
    includeHidden,
    background,
    allowBackground: backgroundOn(ctx),
    pendingIds: awaitingUser(ctx),
    standaloneIds: outsideProjectIds(ctx),
    isStandaloneDir: (p) => isStandaloneCwd(ctx, p),
  });

  // 未带项目或搜索词过滤时，从全量可见会话提取最多 8 个真实存在的最近工作目录供工作空间弹窗一键选用
  const recentDirs = (!cwd && !projectId && !query)
    ? extractRecentSessionDirs(filtered.sessions.filter((s) => !s.standalone), {
      ctx,
      projectsFile: ctx?.agyProjects || '',
      isPseudoCwd: (p) => isDaemonPseudoCwd(p, client.daemonCwd),
      limit: 8,
    })
    : [];

  return {
    ...filtered,
    recentDirs,
    ...(warning ? { warning } : {}),
  };
}

// 查询会话已确认的真实工作目录（本地元数据优先，其次为 session/list 中非守护目录的真实记录）
export async function resolveVerifiedSessionCwd(ctx, sessionId, client = acpPrimary(ctx)) {
  const meta = getSessionMeta(ctx?.agyDir, sessionId);
  if (meta?.cwd && !isDaemonPseudoCwd(meta.cwd, client.daemonCwd)) {
    return normalizeAgyPath(meta.cwd);
  }
  try {
    const rawList = await fetchRawSessionList(client);
    const found = rawList.find((x) => x && x.sessionId === sessionId);
    if (found?.cwd && !isDaemonPseudoCwd(found.cwd, client.daemonCwd)) {
      const norm = normalizeAgyPath(found.cwd);
      if (norm) return norm;
    }
  } catch {}
  return '';
}

function cancelUnfinishedToolsInMsg(msg, includeTrailingAborted = false) {
  let touched = false;
  const shouldCancel = (tool, isLast) => Boolean(
    tool && (
      tool.status === 'in_progress'
      || tool.status === 'pending'
      || (includeTrailingAborted && isLast && tool.status === 'failed' && !tool.output && tool.exitCode === undefined)
    )
  );
  if (Array.isArray(msg.tools)) {
    for (let i = 0; i < msg.tools.length; i++) {
      if (shouldCancel(msg.tools[i], i === msg.tools.length - 1)) {
        msg.tools[i].status = 'cancelled';
        touched = true;
      }
    }
  }
  if (Array.isArray(msg.blocks)) {
    const toolBlocks = msg.blocks.filter((b) => b?.type === 'tool' && b.tool);
    for (let i = 0; i < toolBlocks.length; i++) {
      if (shouldCancel(toolBlocks[i].tool, i === toolBlocks.length - 1)) {
        toolBlocks[i].tool.status = 'cancelled';
        touched = true;
      }
    }
  }
  return touched;
}

function isUnfinishedTool(tool) {
  return Boolean(tool && (tool.status === 'in_progress' || tool.status === 'pending'));
}

// 仅当未完结工具位于助手消息末尾（后面没有正文输出也没有其它已结束工具）时，才像中途被打断。
// 后台化命令（run_command / schedule 转入后台）在 ACP 回放中会保留 in_progress，但模型随后已接着输出正文或执行了后续步骤，
// 不能据此把正常结束的一轮误判成「已停止」。
function hasTrailingUnfinishedTool(msg) {
  if (!msg || msg.role !== 'assistant') return false;
  if (Array.isArray(msg.blocks) && msg.blocks.length > 0) {
    let lastUnfinishedIdx = -1;
    for (let i = 0; i < msg.blocks.length; i++) {
      const b = msg.blocks[i];
      if (b?.type === 'tool' && isUnfinishedTool(b.tool)) lastUnfinishedIdx = i;
    }
    if (lastUnfinishedIdx < 0) return false;
    for (let i = lastUnfinishedIdx + 1; i < msg.blocks.length; i++) {
      const b = msg.blocks[i];
      if (b?.type === 'text' && String(b.text || '').trim()) return false;
      if (b?.type === 'tool' && b.tool && !isUnfinishedTool(b.tool)) return false;
    }
    return true;
  }
  if (Array.isArray(msg.tools) && msg.tools.length > 0) {
    if (String(msg.text || '').trim()) return false;
    return isUnfinishedTool(msg.tools[msg.tools.length - 1]);
  }
  return false;
}

const ATTACHED_HEAD = '本轮附加文件路径：';

// 剥掉服务端在用户消息前拼的「本轮附加文件路径」清单，避免带图 / 带文件发送时
// 裸 prompt（lastTurnStats / interruptedTurns）与回放里的 user.text 对不上。
function stripAttachedPathsPrefix(raw) {
  const s = String(raw ?? '');
  if (!s.startsWith(ATTACHED_HEAD)) return s;
  const lines = s.slice(ATTACHED_HEAD.length).split('\n');
  if (lines[0].trim() !== '') return s;
  let i = 1;
  for (; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.startsWith('- ') || !line.slice(2).trim()) break;
  }
  if (i === 1) return s;
  return lines.slice(i).join('\n').replace(/^\n+/, '');
}

function userTextMatchesPrompt(rawMsgText, wantPrompt) {
  const full = String(rawMsgText || '').trim();
  if (full === wantPrompt) return true;
  return stripAttachedPathsPrefix(rawMsgText).trim() === wantPrompt;
}

/** 成员自己的账号的事（member/lane.mjs）：那一轮换到了哪个（moves），或用不了、没跑成的原因（error）。官方的记录里没有，从新到旧对回各自那一轮后面。 */
export function applyOwnTurnsMeta(messages = [], meta = {}) {
  const taken = new Set();
  for (const o of [...(meta?.ownTurns || [])].reverse()) {
    const more = { ...(o.error ? { status: 'error', error: o.error, limit: o.limit } : {}), ...(o.moves?.length ? { moves: o.moves } : {}) };
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role !== 'user' || taken.has(messages[i]) || !userTextMatchesPrompt(messages[i].text, o.prompt)) continue;
      const next = messages[i + 1]?.role === 'assistant' ? messages[i + 1] : null;
      // 同一句话可能重发过：没跑成的那次后面没有回答，跑成的对得上回答的开头
      if (o.text ? !String(next?.text || '').trim().startsWith(o.text) : next?.text) continue;
      taken.add(messages[i]);
      if (next) Object.assign(next, more); else messages.splice(i + 1, 0, { role: 'assistant', text: '', thinking: '', tools: [], blocks: [], ...more });
      break;
    }
  }
  return messages;
}

// ACP 的 session/load 只回放消息与工具块，不下发 stopReason=cancelled；结合本地记录补齐中断标记与未完结工具的取消态
export function applyInterruptedMeta(messages = [], meta = {}) {
  const out = Array.isArray(messages) ? messages : [];
  const turns = Array.isArray(meta?.interruptedTurns) ? meta.interruptedTurns : [];
  const matchedAssistants = new Set();

  for (const it of turns) {
    const prompt = String(it?.prompt || '').trim();
    const partial = String(it?.partialText || '').trim();
    let hit = false;

    // 优先精确匹配（用户提问 + 已落盘的部分回复文本一致）
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i]?.role !== 'user' || !userTextMatchesPrompt(out[i].text, prompt)) continue;
      const next = out[i + 1];
      if (next?.role === 'assistant' && !matchedAssistants.has(next)) {
        if (!partial || String(next.text || '').trim() === partial) {
          next.status = 'interrupted';
          cancelUnfinishedToolsInMsg(next, true);
          matchedAssistants.add(next);
          hit = true;
          break;
        }
      } else if (i === out.length - 1) {
        const synth = {
          role: 'assistant',
          status: 'interrupted',
          text: partial,
          thinking: '',
          tools: [],
          blocks: partial ? [{ type: 'text', text: partial }] : [],
        };
        out.push(synth);
        matchedAssistants.add(synth);
        hit = true;
        break;
      }
    }

    // 部分回复在停止瞬间尚未刷盘导致文本略短于侧车记录时，匹配最近一轮同提问消息
    if (!hit && prompt) {
      for (let i = out.length - 1; i >= 0; i--) {
        if (out[i]?.role !== 'user' || !userTextMatchesPrompt(out[i].text, prompt)) continue;
        const next = out[i + 1];
        if (next?.role === 'assistant' && !matchedAssistants.has(next) && partial.startsWith(String(next.text || '').trim())) {
          next.status = 'interrupted';
          cancelUnfinishedToolsInMsg(next, true);
          matchedAssistants.add(next);
          break;
        }
      }
    }
  }

  // 兜底识别在 bridge 外部被打断 / 崩溃的轮次：只处理末尾悬空未完结的工具，跳过已确认 completed 的最新轮
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (m?.role !== 'assistant' || matchedAssistants.has(m)) continue;
    if (i === out.length - 1 && meta?.lastTurnStatus === 'completed') continue;
    if (hasTrailingUnfinishedTool(m) && cancelUnfinishedToolsInMsg(m)) {
      m.status = 'interrupted';
    }
  }

  if (meta?.lastTurnStatus === 'interrupted' && turns.length > 0) {
    const lastMsg = out[out.length - 1];
    if (!lastMsg || lastMsg.role !== 'assistant' || lastMsg.status !== 'interrupted') {
      const lastIt = turns[turns.length - 1];
      const p = String(lastIt?.prompt || '').trim();
      const partial = String(lastIt?.partialText || '').trim();
      if (lastMsg?.role !== 'user' || !userTextMatchesPrompt(lastMsg.text, p)) {
        if (p) out.push({ role: 'user', text: p, images: [], blocks: [{ type: 'text', text: p }] });
      }
      out.push({
        role: 'assistant',
        status: 'interrupted',
        text: partial,
        thinking: '',
        tools: [],
        blocks: partial ? [{ type: 'text', text: partial }] : [],
      });
    }
  }

  return out;
}

// 最后一轮的用时 / token 挂到最后一条助手消息上（消息底部状态栏用）。只在它前面那条用户消息
// 与记录时的提问对得上时才挂——这一轮要是在 agy 自己的界面里跑的，记录就是上一轮的，不能张冠李戴。
export function applyLastTurnStatsMeta(messages = [], meta = {}) {
  const st = meta?.lastTurnStats;
  if (!st || typeof st !== 'object' || !Array.isArray(messages) || messages.length < 2) return messages;
  const last = messages[messages.length - 1];
  const prev = messages[messages.length - 2];
  if (last?.role !== 'assistant' || prev?.role !== 'user') return messages;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const want = norm(st.prompt);
  const gotFull = norm(prev.text);
  const gotStripped = norm(stripAttachedPathsPrefix(prev.text));
  const matches = (got) => Boolean(want && got && (got.startsWith(want) || want.startsWith(got.slice(0, 200))));
  if (!matches(gotFull) && !matches(gotStripped)) return messages;
  last.stats = {
    ms: Number.isFinite(st.ms) ? st.ms : null,
    tokens: Number.isFinite(st.tokens) ? st.tokens : 0,
  };
  return messages;
}

export function applyToolApprovalsMeta(messages = [], meta = {}) {
  const approvals = meta?.toolApprovals;
  if (!approvals || typeof approvals !== 'object') return messages;
  const mark = (t) => {
    const state = t?.toolCallId && approvals[t.toolCallId];
    if (!state) return;
    t.approvalState = state;
    const note = state === 'denied' ? meta.toolApprovalNotes?.[t.toolCallId] : '';
    if (note) t.approvalNote = note;
  };
  for (const m of (Array.isArray(messages) ? messages : [])) {
    if (m?.role !== 'assistant') continue;
    for (const t of (m.tools || [])) mark(t);
    for (const b of (m.blocks || [])) if (b?.type === 'tool') mark(b.tool);
  }
  return messages;
}

export async function loadAgySessionDetail(ctx, sessionId, { cwd = '', fp = '' } = {}) {
  const id = String(sessionId || '').trim();
  if (!id) throw Object.assign(new Error('缺少会话 id'), { status: 400 });
  const reqFp = String(fp || '').trim();

  // 桌面版建的会话交给桌面版存储进程载入（主进程载它只回放 0 条）；注册用户的会话在他自己的进程里
  await settleData(ctx);
  const client = acpFor(ctx, id);
  noteSessionOwner(ctx, client, id);
  const meta = getSessionMeta(ctx?.agyDir, id) || {};
  if (meta.deleted) throw Object.assign(new Error('该对话已删除'), { status: 404 });
  const settings = loadAgySettings(ctx?.agyDir);

  // 正在跑的会话（含后台自动唤醒的被动 gen）不能 session/load（会打断这一轮或杀子代理）：
  // 返回本进程记下的「这一轮之前」的历史，前端再挂实时流接上当前轮。
  // 进沙箱的成员这一轮已经跑过一段（在核对用量，或换了账号接着做）：从这一轮的开头截，不是从眼下这一段的开头
  const base = runningLane(ctx, id)?.base ?? null, onTurn = base != null || !!client.hasActiveTurn?.(id);
  const passiveGen = !onTurn ? getPassiveBackgroundGen(ctx?.key, id) : null;
  if (onTurn || passiveGen) {
    let before = (base != null ? client.historyUpdates?.get(id)?.slice(0, base) : client.getLiveHistory?.(id)) || null;
    if (!before && passiveGen) {
      const fullHist = client.historyUpdates?.get(id) || null;
      if (fullHist) {
        const base = Number.isInteger(passiveGen.historyBase) ? passiveGen.historyBase : fullHist.length;
        before = fullHist.slice(0, base);
      }
    }
    const history = reconstructHistoryMessages(before || [], process.platform, { split: !!boxed(ctx) });
    stripPluginNotes(history.messages, meta);
    applyInterruptedMeta(history.messages, { ...meta, lastTurnStatus: '' });
    applyOwnTurnsMeta(history.messages, meta);
    applyUserMedia(history.messages, {
      dataDir: client.dataDir,
      sessionId: id,
      meta,
      allowedRoots: [ctx?.uploads, meta.cwd || '', ...(Array.isArray(meta.additionalDirectories) ? meta.additionalDirectories : [])].filter(Boolean),
      live: true,
    });
    applyToolApprovalsMeta(history.messages, meta);
    applyToolOutputs(history.messages, readToolOutputs(ctx?.agyDir, id));
    // 前几轮交付的成品附件卡照样要有（以前只有下面「不在跑」那条路挂，正在跑的会话重开后前几轮的附件卡全没了）
    attachDeliverables(history.messages, {
      workDir: meta.cwd || '',
      additionalDirectories: Array.isArray(meta.additionalDirectories) ? meta.additionalDirectories : [],
      uploads: ctx?.uploads,
      artifactDir: sessionBrainDir(client.dataDir, id),
    });
    const snap = client.getMountedSnapshot?.(id) || null;
    const liveCfg = extractConfigSummary(snap?.configOptions || [], snap?.modes, snap?.models);
    const liveLimits = peekAgyContextLimits(client) || await getAgyContextLimits(client, { timeoutMs: 250 }).catch(() => null);
    const resolvedUsage = resolveEffectiveContextUsage(snap?.rawUsage || snap?.usage || history.usage, {
      model: liveCfg.model || meta.config?.model || '',
      thoughtLevel: liveCfg.thoughtLevel || meta.config?.thought_level || '',
      liveLimits,
      opened: linesOpened(client),
    }) || snap?.usage || history.usage || null;
    return {
      sessionId: id,
      live: true,
      ...(passiveGen ? { backgroundWake: true } : {}),
      historyComplete: !!before,
      cwd: meta.cwd || '',
      projectId: meta.projectId || null,
      title: sessionTitleOf(meta) || history.title || snap?.title || '新对话',
      customTitle: meta.customTitle || '',
      ...(meta.familyTitle ? { familyTitle: meta.familyTitle } : {}),
      messages: history.messages,
      usage: resolvedUsage,
      commands: snap?.commands?.length ? snap.commands : history.commands,
      configOptions: snap?.configOptions || [],
      modes: snap?.modes || null,
      models: snap?.models || null,
      tier: snap?.tier || null,
      ...liveCfg,
    };
  }

  // 列表只走主进程（session/list 缓存在它身上）：桌面版建的会话由另一个进程载入，标题与 cwd 要回主进程的缓存里找，
  // 不然没经 bridge 改过名的桌面版会话（官方客户端里发起的对话）一打开标题就成了「新对话」
  const primary = acpPrimary(ctx);
  const cachedListRow = peekCachedSessionEntry(client, id) || (primary !== client ? peekCachedSessionEntry(primary, id) : null);
  const cachedRowCwd = cachedListRow?.cwd && !isDaemonPseudoCwd(cachedListRow.cwd, client.daemonCwd)
    ? normalizeAgyPath(cachedListRow.cwd)
    : '';
  const metaCleanCwd = meta.cwd && !isDaemonPseudoCwd(meta.cwd, client.daemonCwd)
    ? normalizeAgyPath(meta.cwd)
    : '';

  // 已存 cwd 或列表缓存里的真实 cwd 优先（零 RPC）；两处都没有时再走 resolveVerifiedSessionCwd
  let verifiedCwd = metaCleanCwd || cachedRowCwd;
  if (!verifiedCwd) {
    verifiedCwd = await resolveVerifiedSessionCwd(ctx, id);
  }
  // 官方客户端里不选项目发起的对话没有工作区：续聊落在 agy 给它的 brain/<id>/scratch，别落到工作空间根
  if (!verifiedCwd) verifiedCwd = officialScratchDir(ctx, id);
  let rpcCwd = verifiedCwd;
  if (!rpcCwd && cwd) {
    try { rpcCwd = authorizeProjectPath(ctx, cwd); } catch {}
  }
  if (!rpcCwd) {
    rpcCwd = settings.defaultCwd || ctx?.cwd || process.cwd();
  }

  const desiredConfig = meta.config || {
    model: settings.defaultModel,
    thought_level: settings.defaultThoughtLevel,
    mode: settings.defaultMode,
  };

  const extraDirs = Array.isArray(meta.additionalDirectories) ? meta.additionalDirectories : [];
  const effectiveWorkDir = verifiedCwd || rpcCwd || '';

  // ── 快速路径 1 & 2：已挂载内存复读（不杀 worker） / 未挂载磁盘快读（不冷起 worker）──
  // 真实 agy 在 --process-per-session 下每次 session/load 都要现起 worker + 联网 Google 控制面 + 预热 MCP（4–8 秒）；
  // 这里优先复读内存或直接只读解析磁盘 transcript(_full).jsonl，将打开历史降到毫秒级，
  // 缺少磁盘记录或记录被截断时无缝回落到下面的 session/load。
  let snapshot = null;
  let updates = null;
  let preservedAlive = false;
  let fastSource = '';
  let fastStamp = '';
  let diskMetaModel = '';
  let diskMetaThought = '';
  let diskRawUsage = null;

  const diskInfo = client.dataDir ? getDiskHistoryStamp(client.dataDir, id) : null;
  const cachedMem = client.getCachedHistory?.(id) || null;
  const cachedTitleHint = sessionTitleOf(meta) || cachedListRow?.title || cachedMem?.snapshot?.title || '新对话';

  if (cachedMem && cachedMem.mounted && cachedMem.updates.length > 0) {
    // 已挂载空闲会话：先把可能由后台唤醒落盘的新步骤同步进内存，绝不 session/close 杀掉活跃 worker
    try { syncDiskTailIntoHistory(ctx?.key, client, id); } catch {}
    const freshMem = client.getCachedHistory?.(id) || cachedMem;
    const diskChangedExternally = Boolean(diskInfo && freshMem.diskStamp && freshMem.diskStamp !== diskInfo.stamp);

    if (diskChangedExternally) {
      const disk = readDiskSessionHistory(client.dataDir, id);
      // 仅当磁盘确实比内存包含更多更新（例如外部官方客户端新写了对话）时才用磁盘刷新，
      // 避免把本进程刚收到但尚未完全刷盘（或测试假 agent 仅写内存）的回复覆盖掉。
      if (disk.ok && disk.updates.length > freshMem.updates.length) {
        updates = disk.updates;
        diskMetaModel = disk.model;
        diskMetaThought = disk.thoughtLevel;
        diskRawUsage = disk.rawUsage;
        fastSource = 'mem+disk';
        fastStamp = disk.stamp;
        client.seedHistory?.(id, disk.updates, { diskStamp: disk.stamp, rawUsage: disk.rawUsage, force: true });
      }
    }

    if (!updates) {
      if (diskInfo) {
        client.noteHistoryDiskStamp?.(id, diskInfo.stamp);
      }
      updates = freshMem.updates;
      fastSource = 'mem';
      fastStamp = `${freshMem.updates.length}:${diskInfo?.stamp || ''}`;
    }

    snapshot = freshMem.snapshot || client.buildSyntheticSnapshot?.(id, desiredConfig) || null;
    if (snapshot) snapshot.lastActiveAt = Date.now();
    preservedAlive = true;

    const memFp = computeAgyDetailFingerprint({
      source: fastSource,
      sourceStamp: fastStamp,
      meta,
      cwd: effectiveWorkDir,
      title: cachedTitleHint,
      desiredConfig,
    });
    if (reqFp && reqFp === memFp) {
      return { sessionId: id, unchanged: true, fp: memFp };
    }
  } else if (diskInfo) {
    // 未挂载会话：先看 ?fp= 指纹短路（full transcript 无需读文件即可直接确认未变）
    const quickFp = diskInfo.isFull
      ? computeAgyDetailFingerprint({
        source: 'disk',
        sourceStamp: diskInfo.stamp,
        meta,
        cwd: effectiveWorkDir,
        title: cachedTitleHint,
        desiredConfig,
      })
      : '';
    if (reqFp && quickFp && reqFp === quickFp) {
      return { sessionId: id, unchanged: true, fp: quickFp };
    }

    const disk = readDiskSessionHistory(client.dataDir, id);
    if (disk.ok) {
      updates = disk.updates;
      diskMetaModel = disk.model;
      diskMetaThought = disk.thoughtLevel;
      diskRawUsage = disk.rawUsage;
      fastSource = 'disk';
      fastStamp = disk.stamp;

      const effectiveDesired = {
        ...desiredConfig,
        ...(meta.config?.model ? {} : (disk.model ? { model: disk.model } : {})),
        ...(meta.config?.thought_level ? {} : (disk.thoughtLevel ? { thought_level: disk.thoughtLevel } : {})),
      };
      snapshot = client.buildSyntheticSnapshot?.(id, effectiveDesired) || null;
      // 预热内存历史与会话记录：用户随后若发消息续聊，runPrompt 直接走 session/resume 而不用重跑 session/load
      client.seedHistory?.(id, disk.updates, { diskStamp: disk.stamp, rawUsage: disk.rawUsage });
      client.rememberSession?.(id, {
        cwd: verifiedCwd || '',
        forceCwd: !!verifiedCwd,
        additionalDirectories: extraDirs,
        desiredConfig: effectiveDesired,
      });
      preservedAlive = true;

      const diskFp = computeAgyDetailFingerprint({
        source: fastSource,
        sourceStamp: fastStamp,
        meta,
        cwd: effectiveWorkDir,
        title: cachedTitleHint,
        desiredConfig,
      });
      if (reqFp && reqFp === diskFp) {
        return { sessionId: id, unchanged: true, fp: diskFp };
      }
    }
  }

  // ── 回落路径：缺少可用磁盘记录（极老 .pb / 空会话 / 测试假 agent）→ 原生 session/load 全量回放 ──
  if (!updates) {
    const prompt = await resolveAgyPrompt(ctx, { record: meta?.promptPreset, cwd: effectiveWorkDir, additionalDirectories: extraDirs });
    const { mcpServers, systemPromptAppend: effectiveSystemPrompt, toolingSig, additionalDirectories: mountDirs } = buildAgySessionTooling({
      ctx, settings, cwd: effectiveWorkDir, additionalDirectories: extraDirs, prompt,
    });
    const loaded = await client.loadSessionWithReplay(id, {
      cwd: verifiedCwd,
      fallbackCwd: rpcCwd,
      forceCwd: !!verifiedCwd,
      mcpServers,
      // 协作空间的记忆目录在工作目录外时多一个（config.mjs buildAgySessionTooling）；空间外就是 extraDirs
      additionalDirectories: mountDirs || extraDirs,
      systemPromptAppend: effectiveSystemPrompt,
      desiredConfig,
      toolingSig,
    });
    snapshot = loaded.snapshot;
    updates = loaded.updates;
    preservedAlive = Boolean(loaded.preservedAlive);
    fastSource = 'acp';
    fastStamp = `${updates.length}:${diskInfo?.stamp || ''}`;
    if (diskInfo) client.noteHistoryDiskStamp?.(id, diskInfo.stamp);
  }

  const history = reconstructHistoryMessages(updates, process.platform, { split: !!boxed(ctx) });
  stripPluginNotes(history.messages, meta);
  applyInterruptedMeta(history.messages, meta);
  applyOwnTurnsMeta(history.messages, meta);
  applyUserMedia(history.messages, {
    dataDir: client.dataDir,
    sessionId: id,
    meta,
    allowedRoots: [ctx?.uploads, effectiveWorkDir, ...extraDirs].filter(Boolean),
    live: false,
  });
  applyToolApprovalsMeta(history.messages, meta);
  applyToolOutputs(history.messages, readToolOutputs(ctx?.agyDir, id));
  applyLastTurnStatsMeta(history.messages, meta);
  attachDeliverables(history.messages, {
    workDir: effectiveWorkDir, additionalDirectories: extraDirs, uploads: ctx?.uploads,
    artifactDir: sessionBrainDir(client.dataDir, id),
  });
  const title = meta.customTitle || meta.familyTitle || history.title || snapshot?.title || cachedListRow?.title || meta.title || '新对话';
  if (history.title && !meta.title) {
    noteSessionMeta(ctx?.agyDir, id, {
      ...(verifiedCwd ? { cwd: verifiedCwd } : {}),
      title: history.title,
    });
  }

  const cfgSummary = extractConfigSummary(snapshot?.configOptions || [], snapshot?.modes, snapshot?.models);
  const resolvedModel = cfgSummary.model || meta.config?.model || diskMetaModel || desiredConfig.model || null;
  const resolvedThought = cfgSummary.thoughtLevel || meta.config?.thought_level || diskMetaThought || desiredConfig.thought_level || null;
  const resolvedMode = cfgSummary.mode || meta.config?.mode || desiredConfig.mode || null;

  // 快读路径绝不阻塞等 400ms 探端口：已缓存则零等待读取，未缓存则用兜底上限表并后台异步预热
  const liveLimits = fastSource === 'acp'
    ? (peekAgyContextLimits(client) || await getAgyContextLimits(client, { timeoutMs: 400 }).catch(() => null))
    : (peekAgyContextLimits(client) || (warmAgyContextLimits(client), null));
  const rawUsage = history.usage || snapshot?.rawUsage || snapshot?.usage || diskRawUsage;
  const resolvedUsage = resolveEffectiveContextUsage(rawUsage, {
    model: resolvedModel || '',
    thoughtLevel: resolvedThought || '',
    liveLimits,
    opened: linesOpened(client),
  }) || snapshot?.usage || history.usage || null;

  // 仅当真正走了 session/load 全量回放时才对齐监视器基线；走内存 / 磁盘快读或 hasAliveBackground 短路时
  // 不覆盖已有监视器进度，免得吞掉后台唤醒新步。
  if (!preservedAlive) {
    markSessionTranscriptSynced(ctx?.key, client, id);
  }
  if (hasProtectedSubagents(client.dataDir, id)) {
    armSubagentMonitor(ctx, client, id, { pollNow: true });
  }

  const detailFp = computeAgyDetailFingerprint({
    source: fastSource,
    sourceStamp: fastStamp,
    meta,
    cwd: effectiveWorkDir,
    title: cachedTitleHint,
    desiredConfig,
  });

  return {
    sessionId: id,
    fp: detailFp,
    cwd: verifiedCwd || rpcCwd || '',
    projectId: meta.projectId || null,
    title,
    customTitle: meta.customTitle || '',
    ...(meta.familyTitle ? { familyTitle: meta.familyTitle } : {}),
    messages: history.messages,
    usage: resolvedUsage,
    commands: history.commands.length ? history.commands : (snapshot?.commands || []),
    configOptions: snapshot?.configOptions || [],
    modes: snapshot?.modes || null,
    models: snapshot?.models || null,
    tier: snapshot?.tier || null,
    model: resolvedModel,
    thoughtLevel: resolvedThought,
    mode: resolvedMode,
  };
}
