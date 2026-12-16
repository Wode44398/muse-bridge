// 记忆板（工作台「记忆」卡）的两个辅助接口，四个分页共用：
//   GET /api/memory/handbooks?ws=<工作目录>
//       这个工作目录里四家开工时自动读进上下文的手册（CLAUDE.md / AGENTS.md / GEMINI.md / GUIDE.md…）与各家的载入顺序
//       → { ws, books: [...], load: { claude, codex, agy, dimensio }, notes }（规则与形状见 runtime/handbooks.mjs）
//   GET /api/memory/search?dir=<记忆目录>&q=<词>
//       记忆目录里正文含这个词的篇（标题、钩子前端自己搜）→ { hits: [{ rel, snip }] }
// 目录一律经 authorizeProjectPath 圈定（admin 任意本地目录、成员限自己空间）：手册里身份读不了的目录（例如别人的配置目录）不列。
// 快照访客 403。

import os from 'node:os';
import path from 'node:path';
import { requireCtx } from '../runtime/identity.mjs';
import { authorizeProjectPath } from '../claude-projects.mjs';
import { claudeConfigDir, resolveMemoryDir, searchMemoryText } from '../runtime/memory-graph.mjs';
import { listHandbooks } from '../runtime/handbooks.mjs';
import { memoryFor } from '../collab/memory/index.mjs';
import { getModule } from '../modules/registry.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const fail = (res, e) => json(res, e?.status || 500, { error: e?.message || String(e) });

function memCtx(identify, req, res) {
  const ctx = requireCtx(identify, req, res);
  if (!ctx) return null;
  if (ctx.snap || ctx.kind === 'snap') { json(res, 403, { error: '快照访客无权查看记忆' }); return null; }
  return ctx;
}

async function collabDir(ctx, ws, agent) {
  try { const info = await memoryFor(ctx, ws, { agent }); return info?.dir ? { dir: info.dir } : null; }
  catch { return null; }
}

/** 这个身份、这个工作目录的手册查找参数（runtime/handbooks.mjs 的 deps）。 */
export async function handbookDeps(ctx, ws) {
  const canRead = (dir) => { try { authorizeProjectPath(ctx, dir); return true; } catch { return false; } };
  const deps = { canRead, memory: {} };
  if (ctx.allowClaude !== false) {
    deps.claude = { configDir: claudeConfigDir(ctx), sandbox: !!ctx.sandbox };
    // Claude 的 MEMORY.md：协作空间里是共用记忆目录（CLI 经 autoMemoryDirectory 自己加载），否则是它自己的自动记忆目录
    deps.memory.claude = (await collabDir(ctx, ws, 'claude')) || await resolveMemoryDir(ctx, ws).then((r) => ({ dir: r.dir }), () => null);
  }
  const codex = ctx.allowCodex ? getModule('codex') : null;
  if (codex?.handbookHome) { try { deps.codexHome = codex.handbookHome() || null; } catch { deps.codexHome = null; } }
  if (ctx.allowAgy && getModule('agy')) deps.agyHome = os.homedir();
  if (ctx.allowDimensio && getModule('dimensio')) deps.dimensio = { globalGuide: process.env.DIMENSIO_GLOBAL_GUIDE || path.join(os.homedir(), '.dimensio', 'GUIDE.md') };
  for (const a of ['codex', 'agy', 'dimensio']) {
    const m = await collabDir(ctx, ws, a);
    if (m) deps.memory[a] = m;
  }
  return deps;
}

export function registerMemoryBoardRoutes(router, { identify }) {
  router.on('GET', '/api/memory/handbooks', async (req, res, url) => {
    const ctx = memCtx(identify, req, res);
    if (!ctx) return;
    try {
      const ws = authorizeProjectPath(ctx, url.searchParams.get('ws'));
      json(res, 200, await listHandbooks(ws, await handbookDeps(ctx, ws)));
    } catch (e) { fail(res, e); }
  });

  router.on('GET', '/api/memory/search', async (req, res, url) => {
    const ctx = memCtx(identify, req, res);
    if (!ctx) return;
    try {
      const q = String(url.searchParams.get('q') || '').trim().slice(0, 200);
      if (!q) return json(res, 200, { hits: [] });
      const dir = authorizeProjectPath(ctx, url.searchParams.get('dir'));
      json(res, 200, { hits: await searchMemoryText(dir, q) });
    } catch (e) { fail(res, e); }
  });
}
