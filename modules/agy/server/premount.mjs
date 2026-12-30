// 预挂载：用户点开一个没挂着的会话时，趁他看历史、打字，在后台先把它挂上。
//
// 为什么：打开会话走磁盘快读（disk-history.mjs），不起 worker，所以很快；代价是发第一句时才 session/resume——
// --process-per-session 下要现起 worker、问 Google 控制面、预热 MCP，2–4 秒全落在首字前面。挪到「刚点开」时做，
// 人读完、打完字往往已经挂好了。没用上的 worker 和跑完一轮后的一样，由空闲上限（acp/client.mjs）按最久未用收掉。
//
// 触发点：GET /api/agy/active?session=<id>——前端只有真点开会话（或切回前台）时才带 session 问这一句，
// 侧栏的空闲预取不走它。防抖：快速翻会话时只挂最后停下来的那个。
// 挂载参数与发消息时同口径（agents/agy/work-dir.mjs + buildAgySessionTooling）；对不上时那一轮会按自己的参数重挂。

import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { acpFor } from './acp/index.mjs';
import { getSessionMeta, isSessionDeleted } from './sessions.mjs';
import { loadAgySettings } from './settings.mjs';
import { buildAgySessionTooling } from './mcp/config.mjs';
import { resolveAgyPrompt } from './prompt/turn.mjs';
import { readDiskSessionHistory } from './disk-history.mjs';
import { agyGenKey } from './presence.mjs';
import { resolveContinueTarget, collectExtraDirs, turnWorkDir } from './agents/agy/work-dir.mjs';

const DEBOUNCE_MS = 1200;
const timers = new Map();   // ctx.key → { sid, timer }

export function premountEnabled() {
  return process.env.AGY_PREMOUNT !== '0';
}

/** 点开了会话 sessionId：防抖后在后台挂上它（同一身份只留最后一个） */
export function scheduleAgyPremount(ctx, sessionId, { delayMs = DEBOUNCE_MS } = {}) {
  const id = String(sessionId || '').trim();
  if (!premountEnabled() || !ctx || !id) return;
  const key = ctx.key || 'admin';
  const prev = timers.get(key);
  if (prev) {
    if (prev.sid === id) return;
    clearTimeout(prev.timer);
  }
  const timer = setTimeout(() => {
    if (timers.get(key)?.timer === timer) timers.delete(key);
    premountAgySession(ctx, id).catch((err) => {
      if (process.env.BRIDGE_AGY_UPSTREAM_DEBUG === '1') console.log(`[agy] 预挂载 ${id} 没成：${err?.message || err}`);
    });
  }, delayMs);
  timer.unref?.();
  timers.set(key, { sid: id, timer });
}

/** 挂上了回 true；不需要 / 不能挂（在跑、已挂着、删了、没磁盘记录、目录不可用……）回 false */
export async function premountAgySession(ctx, sessionId) {
  const id = String(sessionId || '').trim();
  if (!id || isSessionDeleted(ctx?.agyDir, id)) return false;
  const live = findGenBySession(agyGenKey(ctx?.key || 'admin'), id);
  if (live && !live.done) return false;

  let client;
  try { client = acpFor(ctx, id); } catch { return false; }
  if (client.hasActiveTurn(id) || client.getMountedSnapshot(id) || client.isSpareSession?.(id)) return false;
  // 只借已经在跑的常驻进程：进程停着（被停用、正在退出）时不为一次预挂载把它拉起来
  if (!client.proc && !client.starting) return false;

  const settings = loadAgySettings(ctx.agyDir);
  const savedMeta = getSessionMeta(ctx.agyDir, id);
  const target = await resolveContinueTarget(ctx, id, { settings, savedMeta });
  if (target.error) return false;
  const extra = collectExtraDirs(ctx, { settings, savedMeta, isNew: false });
  if (extra.error) return false;
  const workDir = turnWorkDir(ctx, { savedMeta, cwd: target.workDir, settings });

  // 打开会话时详情接口若直接回了「没变」（指纹短路），内存里还没有这份历史：照它的做法从磁盘种进去。
  // 没有磁盘记录的会话发消息时会走 session/load，这里挂了也白挂，不挂。
  let desiredConfig = { ...(savedMeta?.config || {}) };
  if (!client.getCachedHistory(id)) {
    if (!client.dataDir) return false;
    const disk = readDiskSessionHistory(client.dataDir, id);
    if (!disk.ok) return false;
    desiredConfig = {
      ...desiredConfig,
      ...(desiredConfig.model ? {} : (disk.model ? { model: disk.model } : {})),
      ...(desiredConfig.thought_level ? {} : (disk.thoughtLevel ? { thought_level: disk.thoughtLevel } : {})),
    };
    client.seedHistory(id, disk.updates, { diskStamp: disk.stamp, rawUsage: disk.rawUsage });
  }

  const prompt = await resolveAgyPrompt(ctx, { record: savedMeta?.promptPreset, cwd: workDir, additionalDirectories: extra.dirs });
  const { mcpServers, systemPromptAppend, toolingSig, additionalDirectories: mountDirs } = buildAgySessionTooling({
    ctx, settings, cwd: workDir, additionalDirectories: extra.dirs, prompt,
  });
  // 工具清单变了就趁现在（没人在等）换进程，免得真发消息时再换
  client.noteTooling(toolingSig);
  const snap = await client.premountSession(id, {
    cwd: workDir,
    mcpServers,
    systemPromptAppend,
    additionalDirectories: mountDirs || extra.dirs,
    desiredConfig,
  });
  return !!snap;
}

export function _resetPremountForTest() {
  for (const { timer } of timers.values()) clearTimeout(timer);
  timers.clear();
}
