// 跨 agent 协作（第 2 期地基）的接口：
//   GET  /api/collab/overview  { rev, agents: [{ id, label, hint }], workspaces, runs, recent, groups }——按 ctx.key 隔离，只含这个身份能用的 agent；
//                              groups / hint 是第 4 期加的（只含 active 且没归档的组；协作空间外为 []）
//   POST /api/collab/space     { path, on, askFirst?, agents?, limits? }——开 / 关 / 改协作空间；路径过现有的路径授权（authorizeProjectPath）；
//                              limits = { maxLive?, maxChildren?, maxStreak?, maxDepth? }，null 回默认值（校验在 collab/spaces.mjs）
//   GET  /api/collab/spaces    （前端落地方案 S4）{ spaces: [{ path, key, since, askFirst, agents, memoryDir, memorySource, limits }], defaults, range, builtin, global }
//   POST /api/collab/limits    （12-13）{ limits }——全局上限，整份替换；null 回内置默认（全部不限）；0 = 不限
//   （第 3 期 S6）
//   GET  /api/collab/calls?session=&agent=&limit=   和这个会话有关的调用（发出的 dir:'out'、收到的 dir:'in'），精简视图带状态
//   GET  /api/collab/calls?id=call_xxxxxxxx         一条调用的全文（总线 collab.call 只带精简视图）
//   GET  /api/collab/family?agent=<id>               { links, inbox }：一端是这一家的父子关系与收件箱条数（agy / Codex 侧栏缩进用）
//   POST /api/collab/family/remove  { id }           把一个会话移出会话树（升到顶层；会话本身与它名下的不动）；不在自己树里 404
//   POST /api/collab/seen  { ref, at? } | { refs }    「看过了」（人 × 会话），最近结局的 unread 随之变 false
//   （第 4 期 G3，工作组；设计《全agent协作-第4期落地方案》第 8.2 节）
//   GET  /api/collab/groups?path=&archived=1        { groups }：全部组（含不 active 的），archived=1 连归档的一起
//   GET  /api/collab/board?group=grp_…              { group, board }：看板全文（含分工表、history、项目说明镜像）
//   POST /api/collab/board  { group, goal?, plan?, decide?, suggest?, resolveSuggestion?, ifRev? }   用户写（by:'user'）
//   POST /api/collab/group  { path, goal, agent?, model?, effort?, strict? }   「＋新目标」：建组、以这个用户的身份开规划者会话
//   POST /api/collab/group/set       { group, goal?, strict?, archived? }
//   POST /api/collab/group/pause     { group }                                 全组暂停
//   POST /api/collab/group/resume    { group, text?, notes? }                  全组继续
//   POST /api/collab/group/member    { group, session: '<agent>:<sid>', on, name? }   已有会话入组 / 退组
//   POST /api/collab/group/handover  { group, to: '<agent>:<sid>' }
//   GET  /api/collab/agents；POST /api/collab/agents { hints: { <agent>: string | null } }   擅长表
//   （第 5 期 M1，共用记忆）/api/collab/memory、/memory/log、/memory/audit 在 routes/collab-memory.mjs，由本文件一并登记；
//   POST /api/collab/space 多收 memoryDir（不给 = 不改；'' = 清空重新判定；绝对路径 = 钉住），返回的 space 是定完目录之后的样子
// 插件沙箱一律 403（分享身份 requireCtx 已 401）。变化经总线推：collab.runs（在跑表；「看过」也经它重推）、collab.space（登记变了，前端重拉总览）、
// collab.call（调用台账变了，精简视图）。
// 实现都在 src/collab/（service.mjs），给 agent 的操作 collab.* 走同一份。

import { requireCtx } from '../runtime/identity.mjs';
import { readBody } from '../runtime/body.mjs';
import {
  collabOverview, setCollabSpace, setCollabGlobalLimits, collabSpaces, collabCalls, collabFamily, markCollabSeen,
  collabGroups, collabBoard, collabBoardSet, collabGroupNew, collabGroupSet, collabHandover, collabAgents, collabAgentsSet,
  collabGroupPause, collabGroupResume, collabGroupMember,
} from '../collab/service.mjs';
import { removeFromTree } from '../runtime/session-family.mjs';
import { registerCollabMemoryRoutes } from './collab-memory.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

function collabCtx(identify, req, res) {
  const ctx = requireCtx(identify, req, res);
  if (!ctx) return null;
  if (ctx.snap || ctx.kind === 'snap') { json(res, 403, { error: '此身份无法使用协作' }); return null; }
  return ctx;
}

export function registerCollabRoutes(router, { identify }) {
  router.on('GET', '/api/collab/overview', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    try { json(res, 200, await collabOverview(ctx)); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  router.on('POST', '/api/collab/space', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    let body;
    try { body = JSON.parse((await readBody(req, 64 * 1024)) || '{}'); } catch { return json(res, 400, { error: '请求体不是 JSON' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: '请求体要是对象' });
    try { json(res, 200, setCollabSpace(ctx, body)); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  // 12-13：全局上限（没单独设的空间、不在协作空间里的会话都按它）
  router.on('POST', '/api/collab/limits', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    let body;
    try { body = JSON.parse((await readBody(req, 16 * 1024)) || '{}'); } catch { return json(res, 400, { error: '请求体不是 JSON' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: '请求体要是对象' });
    try { json(res, 200, setCollabGlobalLimits(ctx, body)); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  // 前端落地方案 S4：协作空间的完整条目（设置页读上限与记忆目录的当前值）
  router.on('GET', '/api/collab/spaces', (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    try { json(res, 200, collabSpaces(ctx)); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  router.on('GET', '/api/collab/calls', (req, res, url) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const q = (url || new URL(req.url, 'http://x')).searchParams;
    try { json(res, 200, collabCalls(ctx, { id: q.get('id') || '', session: q.get('session') || '', agent: q.get('agent') || '', limit: q.get('limit') || '' })); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  router.on('GET', '/api/collab/family', (req, res, url) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const q = (url || new URL(req.url, 'http://x')).searchParams;
    try { json(res, 200, collabFamily(ctx, q.get('agent') || '')); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  // 用户在侧栏手动移出：不查会话还在不在（那一家的扩展可能已经停用，没处可查）
  router.on('POST', '/api/collab/family/remove', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res);
    if (!body) return;
    if (typeof body.id !== 'string' || !body.id) return json(res, 400, { error: '缺少会话 id' });
    try {
      if (!removeFromTree(ctx, body.id).ok) return json(res, 404, { error: '会话树中没有此会话' });
      json(res, 200, { ok: true });
    } catch (e) { fail(res, e); }
  });

  router.on('POST', '/api/collab/seen', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    let body;
    try { body = JSON.parse((await readBody(req, 64 * 1024)) || '{}'); } catch { return json(res, 400, { error: '请求体不是 JSON' }); }
    try { json(res, 200, markCollabSeen(ctx, body)); }
    catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });

  // —— 第 4 期 G3：工作组 ——
  const fail = (res, e) => json(res, e?.status || 500, { error: e?.message || String(e) });
  // 读 JSON 体：不是对象回 null（已经回过 400）
  // 目标按 UTF-16 长度校验，JSON 转义后每个代码单元最多占 6 字节。
  const goalBytes = 256 * 1024;
  async function bodyOf(req, res, maxBytes = 64 * 1024) {
    let body;
    try { body = JSON.parse((await readBody(req, maxBytes)) || '{}'); } catch { json(res, 400, { error: '请求体不是 JSON' }); return null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) { json(res, 400, { error: '请求体要是对象' }); return null; }
    return body;
  }
  // 以这个请求的身份调 bridge 操作（「＋新目标」开规划者会话、接任时告诉接任者）：和用户自己经 agent 接口调的一样
  const envOf = (req) => ({ via: 'http', origin: '', identity: identify(req) });

  router.on('GET', '/api/collab/groups', (req, res, url) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const q = (url || new URL(req.url, 'http://x')).searchParams;
    try { json(res, 200, collabGroups(ctx, { path: q.get('path') || '', archived: q.get('archived') === '1' || q.get('archived') === 'true' })); }
    catch (e) { fail(res, e); }
  });

  router.on('GET', '/api/collab/board', (req, res, url) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const q = (url || new URL(req.url, 'http://x')).searchParams;
    try { json(res, 200, collabBoard(ctx, q.get('group') || '')); }
    catch (e) { fail(res, e); }
  });

  router.on('POST', '/api/collab/board', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res, goalBytes);
    if (!body) return;
    try { json(res, 200, collabBoardSet(ctx, body, 'user')); }
    catch (e) { fail(res, e); }
  });

  router.on('POST', '/api/collab/group', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res, goalBytes);
    if (!body) return;
    try { json(res, 200, await collabGroupNew(ctx, body, envOf(req))); }
    catch (e) { fail(res, e); }
  });

  router.on('POST', '/api/collab/group/set', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res, goalBytes);
    if (!body) return;
    try { json(res, 200, collabGroupSet(ctx, body)); }
    catch (e) { fail(res, e); }
  });

  // 全组暂停 / 继续、已有会话入组 / 退组：界面上是用户本人
  const groupAct = (fn) => async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res);
    if (!body) return;
    try { json(res, 200, await fn(ctx, body, envOf(req))); }
    catch (e) { fail(res, e); }
  };
  router.on('POST', '/api/collab/group/pause', groupAct((ctx, body) => collabGroupPause(ctx, body, 'user')));
  router.on('POST', '/api/collab/group/resume', groupAct((ctx, body, env) => collabGroupResume(ctx, body, 'user', env)));
  router.on('POST', '/api/collab/group/member', groupAct((ctx, body) => collabGroupMember(ctx, body, 'user')));

  router.on('POST', '/api/collab/group/handover', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res);
    if (!body) return;
    try { json(res, 200, await collabHandover(ctx, body, envOf(req))); }
    catch (e) { fail(res, e); }
  });

  router.on('GET', '/api/collab/agents', (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    try { json(res, 200, collabAgents(ctx)); }
    catch (e) { fail(res, e); }
  });

  router.on('POST', '/api/collab/agents', async (req, res) => {
    const ctx = collabCtx(identify, req, res);
    if (!ctx) return;
    const body = await bodyOf(req, res);
    if (!body) return;
    try { json(res, 200, collabAgentsSet(ctx, body)); }
    catch (e) { fail(res, e); }
  });

  // 第 5 期 M1：共用记忆
  registerCollabMemoryRoutes(router, { identify });
}
