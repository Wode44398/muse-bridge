// 工作组的生命周期（协作第 4 期，设计文档第 1.4、1.5 节与第 14 节的决定）：
//
//   createGroup(ctx, input, deps)     主页「＋新目标」：建记录、以用户身份开规划者会话（首条 = 目标）
//   updateGroup(ctx, id, patch, by)   用户改目标 / 严格模式 / 归档
//   handover(ctx, id, to, deps)       接任：把组员的父链接改挂到接任者名下（内核 reparentChildren），以用户身份告诉接任者
//   sessionGone(ctx, sid, agent, children)   forgetSession 的钩子（内核在改写链接之前调）：规划者被删 → 组空着等接任；
//                                     中间层组员被删 → 它的子会话改挂到它的父会话下面（协作空间里，第 14 节 #3）
// 本模块不判来源：界面和 bridge 操作（12-13 起含会话里调的）都走这里。
// 出错抛带 status 的 Error（400 / 403 / 404 / 409 / 501）；sessionGone 不抛。

import { spaceFor, collabPolicy } from '../spaces.mjs';
import { getDriver, driverAvailable, labelOf } from '../drivers.mjs';
import { samePath } from '../paths.mjs';
import { recordById, upsertRecord, dropBareRecord, pushHistory, refOf, newGroupId, GROUP_RE, LIMITS } from './store.mjs';
import { groupById, groupOfSession, groupRaw, kernelOf, invalidateGroups } from './derive.mjs';
import { boardBlock } from './board.mjs';
import { isProjectPlanner } from './project.mjs';
import { pendingSame, openPending, awaitClaim, dropPending } from './pending.mjs';
import { haltInbox } from '../../runtime/session-family/wake.mjs';
import { neutralizeExternal } from '../../runtime/session-family/envelopes.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const REF_RE = /^([a-z][a-z0-9-]{1,15}):([A-Za-z0-9_-]{8,100})$/;
const EXISTS_MS = 5000;
// 内核 reparentChildren 的失败原因里属于「参数不对」的（其余如「接任者那一家的收件箱在它自己那边」按 409）
const BAD_ARGS = new Set(['原父会话无效', '接任者会话 ID 无效']);

// —— 缺省依赖（都可由调用方注入；测试注入假的）——
async function defaultCallOp(ctx, name, args, env) {
  const { callOp } = await import('../../agent-api/registry.mjs');
  return callOp(ctx, name, args, env);
}
async function defaultEnv(ctx) {
  const { identityOfCtx } = await import('../../runtime/identity.mjs');
  return { via: 'http', origin: '', identity: identityOfCtx(ctx) };
}
// 这一家对这个文件夹的项目：驱动项目表里路径相同的那个的 id；没有时 Claude 按路径登记一个（第 14 节 #17：chat.send 的 Claude 新会话
// 只认项目 id），别家直接给路径（agy 的 chat.send 收文件夹绝对路径）
async function defaultProjectFor(ctx, agent, dir) {
  const d = getDriver(agent);
  let list = [];
  try { list = typeof d?.projects === 'function' ? await d.projects(ctx) : []; } catch { list = []; }
  const hit = (Array.isArray(list) ? list : []).find((p) => p && !p.temp && samePath(p.path, dir));
  if (hit && hit.id) return String(hit.id);
  if (agent === 'claude') {
    const cp = await import('../../claude-projects.mjs');
    if (!ctx.claudeProjects) throw fail(403, '这个身份没有 Claude 项目表');
    const p = cp.createProject(ctx.claudeProjects, cp.identityCtx(ctx), { path: dir });
    return String(p.id);
  }
  return dir;
}

function bootText(id, goal, strict) {
  // 首条不加前缀：会话的占位标题取首条开头（通知横幅、头像首字、会话列表都用它），说明放在后面那句里
  return `${neutralizeExternal(goal)}\n\n（bridge：上面是用户在主页开的一个工作目标，工作组 ${id}。你是这个组的规划者：先用 bridge 操作 collab.board_set 写下计划，再把活派给合适的 agent；组员的汇报会自动回到你这里。${strict ? '这个组开着严格模式：你只派活、不动手。' : ''}）`;
}

/**
 * 主页「＋新目标」。input = { path, goal, agent = 'claude', model?, effort?, strict = false }。
 * deps = { callOp?(ctx, name, args, env), env?（缺省按 ctx 现拼用户身份）, projectFor?(ctx, agent, dir) }。
 * ① path 要在开着的协作空间里、agent 这个身份能用且参与这个空间；② 严格模式只有 Claude 规划者（409）；
 * ③ 以用户身份 chat.send 开规划者会话，首条 = 「<goal>」+ 空行 + 一句说明；④ 拿到会话 id 后写记录（goalBy:'user'）；
 * 先占位再开（pending.mjs）：拿不到会话 id（502）或 chat.send 抛错时不写记录，占位转「待认领」2 分钟，晚到的会话第一次写看板时认领；
 * 同一个目标还在开时重复点击等同一个结果，待认领时回 409。
 * 返回 { ok: true, group: GroupView | null, planner: { agent, sessionId, status } }。
 */
export async function createGroup(ctx, input = {}, deps = {}) {
  const path = String(input.path || '').trim();
  const goal = String(input.goal ?? '').trim();
  const agent = String(input.agent || 'claude');
  const strict = input.strict === true;
  if (!path) throw fail(400, 'path 要给协作空间的文件夹路径');
  if (!goal || goal.length > LIMITS.GOAL) throw fail(400, `goal 要 1–${LIMITS.GOAL} 字`);
  const sp = spaceFor(ctx, path);
  if (!sp) throw fail(400, '这个文件夹还没开协作：先把它设成协作空间');
  const d = getDriver(agent);
  if (!d || !driverAvailable(ctx, d)) throw fail(403, `${agent} 未启用，或你的账号没有使用权限`);
  if (!collabPolicy(ctx, path, agent).on) throw fail(403, `这个协作空间没让 ${labelOf(agent)} 参与`);
  if (strict && agent !== 'claude') throw fail(409, `${labelOf(agent)} 的严格模式还没做（本期只有 Claude 规划者能开）`);
  // 重复点击：同一个目标还在开就等同一个结果；上一次没拿到会话 id、还在等那条会话晚到认领的，回「正在创建」（pending.mjs）
  const same = pendingSame(ctx, { space: sp.path, agent, goal });
  if (same && same.state === 'opening' && same.promise) return same.promise;
  if (same) throw fail(409, `这个目标刚才已经在建了（工作组 ${same.id}），规划者会话可能晚一点才开出来、会自动认领成这个组的规划者：先到 ${labelOf(agent)} 分页看看，2 分钟后还没有再重建`);
  const id = newGroupId();
  const pend = openPending(ctx, { id, space: sp.path, goal, agent, strict });
  pend.promise = openPlanner(ctx, { id, sp, goal, agent, strict, input, deps });
  return pend.promise;
}

// 开规划者会话「明确没开成」的错误（参数不对、没权限、找不到、冲突、额度 / 并发上限、这家不支持）：不会有晚到的会话，
// 不占位、原样报错，用户改完马上能重试。其余（等满 90 秒、笼统的失败、没有状态码的异常）算「可能其实开出来了」，转成待认领。
const DEFINITE_CODES = new Set(['bad_args', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'quota', 'unavailable']);
function definiteFailure(e) {
  if (!e) return false;
  if (typeof e.code === 'string' && DEFINITE_CODES.has(e.code)) return true;
  const s = Number(e.status) || 0;
  return (s >= 400 && s < 500) || s === 501;
}

// 「先占位再开」（pending.mjs 文件头）：开规划者会话，拿到 id 才写组记录；失败时占位转成「待认领」，保留 2 分钟
async function openPlanner(ctx, { id, sp, goal, agent, strict, input, deps }) {
  const late = `如果那个 ${labelOf(agent)} 会话其实开出来了、只是晚了，它会在 2 分钟内第一次写看板时自动认领成这个组的规划者；没有就重建`;
  // 开会话的调用还没回（或回了个失败），那条会话却已经带着这个组 id 写过看板、认领成了规划者：组已经建成，按建成回，不再报「还没建」
  const claimedFirst = () => {
    const r = recordById(ctx, id);
    if (!r || !r.planner || !r.planner.sid) return null;
    dropPending(id);
    return { ok: true, group: groupById(ctx, id), planner: { agent: r.planner.agent, sessionId: r.planner.sid, status: '' } };
  };
  let res, sent = false;
  try {
    const callOp = deps.callOp || defaultCallOp;
    const env = deps.env || await defaultEnv(ctx);
    const project = await (deps.projectFor || defaultProjectFor)(ctx, agent, sp.path);
    const args = { agent, message: bootText(id, goal, strict), ...(project ? { project } : {}) };
    if (input.model) args.model = String(input.model);
    if (input.effort) args.effort = String(input.effort);
    sent = true;
    res = await callOp(ctx, 'chat.send', args, env);
  } catch (e) {
    const got = claimedFirst();
    if (got) return got;
    // 还没发出去就出错（取身份、定项目），或者开会话明确没开成：撤掉占位、原样报错（不接「可能晚到」那句，同一个目标马上可以重试）
    if (!sent || definiteFailure(e)) { dropPending(id); throw e; }
    // 等满 90 秒抛错：会话可能其实开出来了，只是 id 来晚了——留着占位等它认领，报错照原样往上抛（附一句说明）
    awaitClaim(id);
    try { if (e && typeof e.message === 'string') e.message += `（工作组还没建：${late}）`; } catch {}
    throw e;
  }
  const sid = res && typeof res.sessionId === 'string' ? res.sessionId : '';
  if (!sid) {
    const got = claimedFirst();
    if (got) return got;
    awaitClaim(id);
    throw fail(502, `${labelOf(agent)} 没回会话 id，工作组还没建（状态：${(res && res.status) || '未知'}）：${late}`);
  }
  // 拿到 id 之前那条会话已经先认领了（它写看板比 chat.send 回来还快）：记录已经在，照用
  const planner = { agent, sid };
  const rec = recordById(ctx, id) || upsertRecord(ctx, id, null, { space: sp.path, planner, roots: [planner], goal, goalBy: 'user', strict });
  dropPending(id);
  if (!rec) throw fail(500, '工作组保存失败');
  // 那条会话抢先认领时记录里的规划者就是它；以记录为准（一般就是这次开出来的这条）
  const who = rec.planner && rec.planner.sid ? rec.planner : planner;
  return { ok: true, group: groupById(ctx, id), planner: { agent: who.agent, sessionId: who.sid, status: (res && res.status) || '' } };
}

/**
 * 用户改组：patch = { goal?, strict?, archived? }。没有记录的（自动成组的）先建一条。
 * strict：规划者空缺 / 不是 Claude → 409；项目对话的组恒为严格，关不掉（409）。返回改后的 GroupView。
 */
export function updateGroup(ctx, id, patch = {}) {
  if (!GROUP_RE.test(String(id || ''))) throw fail(400, 'group 不对：形如 grp_xxxxxxxx');
  const G = groupRaw(ctx, id, { sync: true });
  if (!G) throw fail(404, `没有工作组 ${id}`);
  const p = patch && typeof patch === 'object' ? patch : {};
  const has = (k) => p[k] !== undefined && p[k] !== null;
  if (!['goal', 'strict', 'archived'].some(has)) throw fail(400, '要给 goal / strict / archived 里至少一项');
  if (has('goal') && (typeof p.goal !== 'string' || p.goal.trim().length > LIMITS.GOAL)) throw fail(400, `goal 最多 ${LIMITS.GOAL} 字`);
  if (has('strict') && typeof p.strict !== 'boolean') throw fail(400, 'strict 要是 true / false');
  if (has('archived') && typeof p.archived !== 'boolean') throw fail(400, 'archived 要是 true / false');
  const project = !!G.planner && isProjectPlanner(ctx, G.planner.agent, G.planner.sid);
  if (has('strict')) {
    if (project && p.strict === false) throw fail(409, '项目对话的组恒为严格模式（协调者只派活），关不掉');
    if (p.strict === true && !G.planner) throw fail(409, '这个组眼下没有规划者：先指定接任者');
    if (p.strict === true && G.planner.agent !== 'claude') throw fail(409, `${labelOf(G.planner.agent)} 的严格模式还没做（本期只有 Claude 规划者能开）`);
  }
  const create = recordById(ctx, id) ? null : { space: G.space, planner: G.planner, roots: G.roots };
  let halted = [];
  const next = upsertRecord(ctx, id, (r) => {
    if (has('goal') && p.goal.trim() !== r.goal) { pushHistory(r, 'user', 'goal', r.goal); r.goal = p.goal.trim(); r.goalBy = r.goal ? 'user' : ''; }
    if (has('strict') && p.strict !== r.strict) { pushHistory(r, 'user', 'strict', String(r.strict)); r.strict = p.strict; }
    if (has('archived') && p.archived !== r.archived) { pushHistory(r, 'user', 'archived', String(r.archived)); r.archived = p.archived; r.archivedAt = p.archived ? Date.now() : 0; }
    // 归档后界面上没有「继续」了，暂停随之解除；扣着的消息仍扣着，等有人再对那个会话说话
    if (has('archived') && p.archived && r.paused) { halted = r.paused.members; r.paused = null; }
  }, create);
  if (!next) throw fail(500, '工作组保存失败');
  for (const m of halted) haltInbox(ctx, m.sid);
  return groupById(ctx, id);
}

// 没人写过目标的组，显示的目标是规划者会话的标题（derive.displayGoal）。规划者一换（接任、被删），
// 显示的就成了别的会话的标题（比如原来某个组员自己那件子任务）——换之前趁还拿得到，把原来的标题记进 goal（goalBy 留空：
// 规划者之后仍然能改，显示时仍按「取自标题」截短）。
function titleOfSession(ctx, p) {
  if (!p) return '';
  try { const t = getDriver(p.agent)?.title?.(ctx, p.sid); return typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : ''; } catch { return ''; }
}
function keepShownGoal(rec, title) {
  if (rec && !rec.goal && title) rec.goal = title;
}

// 接任写记录失败时把改挂挪回去（审查 A9）。r = reparentChildren 的结果 { moved, adopted, detached }。返回挪不回的会话 id。
//   · 改挂过去的组员（moved 里不是 adopted 的）：原规划者还在 → 再改挂回它名下（收件箱一起搬回）；
//   · 按 orphans 重新挂上的（adopted，原规划者已被删）：没有能挂回去的地方，留在接任者下面，记为挪不回；
//   · 接任者自己被摘掉的父链接（detached）：按改挂前的链接原样补回。
function undoHandover(ctx, K, { r, fromSid, old, to, prevLink, oldTitle = '' }) {
  const left = [];
  const adopted = Array.isArray(r?.adopted) ? r.adopted : [];
  const moved = (Array.isArray(r?.moved) ? r.moved : []).filter((x) => !adopted.includes(x));
  if (moved.length) {
    if (old && old.sid === fromSid) {
      try {
        // 挂回去时用改挂前链接上记的父会话标题（复核：传空会把挪回的链接 parentTitle 清掉）
        const back = K.reparentChildren(ctx, to.sid, { agent: old.agent, sid: old.sid, title: oldTitle }, { ids: moved, moveInbox: true });
        if (back && back.ok === false) { left.push(...moved); console.warn('[collab] 接任回滚：组员没能挂回原规划者：', back.reason || ''); }
      } catch (e) { left.push(...moved); console.warn('[collab] 接任回滚：组员没能挂回原规划者：', e?.message || e); }
    } else left.push(...moved);
  }
  left.push(...adopted);
  if (r && r.detached && prevLink && prevLink.parent) {
    try {
      const { id: _id, ...link } = prevLink;
      K.addLink(ctx, to.sid, link);
    } catch (e) { left.push(to.sid); console.warn('[collab] 接任回滚：接任者原来的父链接没能补回：', e?.message || e); }
  }
  if (left.length) console.warn(`[collab] 接任回滚没做完：${left.length} 个会话留在接任者 ${to.agent}:${to.sid} 名下或没挂回：${left.join(', ')}`);
  return left;
}

function withTimeout(p, ms) {
  return Promise.race([Promise.resolve(p), new Promise((res) => { const t = setTimeout(() => res(undefined), ms); t.unref?.(); })]);
}

/**
 * 接任（只有用户能发起）。to = '<agent>:<sid>'：同一协作空间里、这一家能用且参与这个空间的现存会话；本期不能是 dimensio；
 * 组开着严格（含项目对话）时接任者只能是 Claude；项目对话的组不能接任（项目说明、讨论串上限都挂在那条项目对话上）。
 * deps = { callOp?, env?, exists?(ctx, agent, sid) → true|false|undefined }。
 * 步骤：内核 reparentChildren 改挂（规划者在：它名下除接任者外的直属组员；规划者已删：按 orphans 重挂）→ 记录换规划者 →
 * 以用户身份给接任者发「你接任了…」+ 完整的看板摘要块。返回 { ok, group: GroupView, moved: [会话 id], notified }。
 */
export async function handover(ctx, id, to, deps = {}) {
  if (!GROUP_RE.test(String(id || ''))) throw fail(400, 'group 不对：形如 grp_xxxxxxxx');
  const m = REF_RE.exec(String(to || '').trim());
  if (!m) throw fail(400, 'to 要写成 <agent>:<会话 id>');
  const [, agent, sid] = m;
  const G = groupRaw(ctx, id, { sync: true });
  if (!G) throw fail(404, `没有工作组 ${id}`);
  if (G.planner && G.planner.agent === agent && G.planner.sid === sid) throw fail(400, '该会话已是本组的规划者');
  // 接任者已经属于别的组（那个组的规划者或组员）：不接（审查 A3：否则它记成这个组的规划者，父链接却还在别的组里）。
  // 本组组员、不在任何组里的会话照旧
  const elsewhere = groupOfSession(ctx, agent, sid, { sync: true });
  if (elsewhere && elsewhere.id !== id) throw fail(409, `${agent}:${sid} 已经是工作组 ${elsewhere.id} 的${elsewhere.role === 'planner' ? '规划者' : '组员'}：不能同时管这个组。换一个不在任何工作组里、自己也没派过活的会话来接任`);
  if (G.planner && isProjectPlanner(ctx, G.planner.agent, G.planner.sid)) throw fail(409, '项目对话的组不能接任：项目说明、讨论串的上限都挂在这条项目对话上，要换人就新开一条项目对话');
  if (agent === 'dimensio') throw fail(400, '本期接任者不能是 dimensio（harness 那边还没有改挂父子的协议）');
  const strict = !!(G.rec && G.rec.strict);
  if (strict && agent !== 'claude') throw fail(409, `这个组开着严格模式，而 ${labelOf(agent)} 的严格模式还没做：先关掉严格模式再交给它`);
  const d = getDriver(agent);
  if (!d || !driverAvailable(ctx, d)) throw fail(403, `${agent} 未启用，或你的账号没有使用权限`);
  const sp = spaceFor(ctx, G.space);
  if (!sp || (Array.isArray(sp.agents) && !sp.agents.includes(agent))) throw fail(403, `这个协作空间没让 ${labelOf(agent)} 参与`);
  const K = kernelOf();
  let dir = '';
  try { dir = String(K.dirOf(ctx, agent, sid) || ''); } catch { dir = ''; }
  const theirs = dir ? spaceFor(ctx, dir) : null;
  if (!theirs || !samePath(theirs.path, sp.path)) throw fail(400, '接任者必须是同一协作空间中的会话');
  const ex = deps.exists || ((c, a, s) => (typeof d.exists === 'function' ? d.exists(c, s) : undefined));
  let yes;
  try { yes = await withTimeout(ex(ctx, agent, sid), EXISTS_MS); } catch { throw fail(503, '确认不了那个会话还在不在，稍后再试'); }
  if (yes === false) throw fail(404, '没有这个会话（或者它不是你的）');
  if (!K.hasReparent()) throw fail(501, '内核还没有改挂父子的口（reparentChildren），接任暂时做不了');
  const cur = recordById(ctx, id);
  let title = '';
  try { const t = d.title?.(ctx, sid); title = typeof t === 'string' ? t : ''; } catch {}
  // fromSid：规划者在就是它；已被删就是被删的那个（记录的 formerPlanners 最后一条）——内核不收空的 fromSid，
  // 而且重新挂上的组员要记 prevParent = 原规划者（dimensio 组员仍往原规划者发汇报时，内核靠它改道）
  const fromSid = G.planner ? G.planner.sid : (cur && cur.formerPlanners.length ? cur.formerPlanners[cur.formerPlanners.length - 1].sid : '');
  if (!fromSid) throw fail(409, '这个组没有记下原规划者，没法把组员重新挂过去');
  // 内核要的孤儿形状是 { id, agent, title, name, call }（记录里存的是 sid）
  const orphans = G.planner ? undefined : (cur ? cur.orphans : []).map((o) => ({ id: o.sid, agent: o.agent, title: o.title, name: o.name, ...(o.call ? { call: o.call } : {}), ...(o.joined ? { joined: true } : {}), ...(o.report ? { report: o.report } : {}) }));
  let prevLink = null;   // 接任者自己原来的父链接（改挂会摘掉它；写记录失败时要挂回去）
  // 原规划者名下组员的链接上记的父会话标题（写记录失败、挂回去时照原样填回）
  let prevParentTitle = '';
  try { if (G.planner) prevParentTitle = String(((K.snapshot(ctx) || {}).links || []).find((l) => l && l.parent === G.planner.sid && l.parentTitle)?.parentTitle || ''); } catch { prevParentTitle = ''; }
  try { prevLink = K.familyLink(ctx, sid); } catch { prevLink = null; }
  let r;
  try { r = K.reparentChildren(ctx, fromSid, { agent, sid, title }, { except: [sid], moveInbox: true, ...(orphans ? { orphans } : {}) }); }
  catch (e) { throw fail(500, '改挂组员出错：' + (e?.message || e)); }
  if (r && r.ok === false) throw fail(BAD_ARGS.has(r.reason) ? 400 : 409, '没能接任：' + (r.reason || '内核没答应'));
  const moved = Array.isArray(r) ? r : Array.isArray(r?.moved) ? r.moved : [];
  const old = G.planner;
  const oldTitle = titleOfSession(ctx, old);
  const save = deps.saveRecord || upsertRecord;   // 测试可以换成会失败的
  let next = null, saveErr = null;
  try {
    next = save(ctx, id, (rec) => {
      keepShownGoal(rec, oldTitle);
      pushHistory(rec, 'user', 'planner', old ? refOf(old.agent, old.sid) : '');
      if (old) rec.formerPlanners.push({ ...old, until: Date.now() });
      rec.planner = { agent, sid };
      rec.roots = [{ agent, sid }];
      rec.orphans = [];
    }, cur ? null : { space: G.space, planner: G.planner, roots: G.roots });
  } catch (e) { saveErr = e; }
  if (!next) {
    // 改挂成功了、记录却没写成（审查 A9）：按改挂的结果把链接挪回去，挪不回的打日志并在报错里说清楚
    const left = undoHandover(ctx, K, { r, fromSid, old, to: { agent, sid }, prevLink, oldTitle: prevParentTitle });
    invalidateGroups(ctx);
    const why = saveErr ? (saveErr.message || String(saveErr)) : '写盘没成';
    throw fail(500, `接任没完成：组记录没能保存（${why}）。` + (left.length ? `改挂已部分挪回，这几个会话没挪回去、现在挂在 ${agent}:${sid} 下面：${left.join('、')}` : '组员的父链接与收件箱已经挪回原样'));
  }
  invalidateGroups(ctx);
  let notified = false;
  try {
    const prev = old ? `${labelOf(old.agent)} 会话 ${old.sid.slice(0, 8)}` : '原规划者已被删掉';
    const block = boardBlock(ctx, agent, sid, { force: true });
    const message = `【接任】你接任了工作组 ${id} 的规划者（前任：${prev}）。组员之后的汇报都会回到你这里；接任前已经收工、没人收到的结果在下面的分工表里。${block ? '\n\n' + block : ''}`;
    const callOp = deps.callOp || defaultCallOp;
    const env = deps.env || await defaultEnv(ctx);
    await callOp(ctx, 'chat.send', { agent, sessionId: sid, message }, env);
    notified = true;
  } catch (e) { console.warn('[collab] 告诉接任者没成：', e?.message || e); }
  return { ok: true, group: groupById(ctx, id), moved, notified };
}

/**
 * forgetSession 的钩子（内核在改写链接之前调，children = 它此刻的子会话 childrenOf 的结果）。不抛。
 *   · 不在协作空间里的任何组：什么都不做、不写盘；
 *   · 规划者：组记录 planner = null，它的直属组员记进 orphans 并成为锚点（forgetSession 随后删掉它们的链接，它们仍归这个组）；
 *   · 组员：它的子会话改挂到它的父会话下面（内核 reparentChildren；没有这个口时退回「把子会话记成锚点」）；
 *     它自己要是锚点（接任前的孤儿等），从锚点里拿掉、换成它的子会话。
 */
export function sessionGone(ctx, sid, agent, children = []) {
  try {
    if (!ctx || !sid) return;
    // 删会话不可逆：同步推（读盘回落的目录当场算，不吃「先当不在空间里」的那一下，复核 A7）
    const me = groupOfSession(ctx, agent || 'claude', sid, { sync: true });
    if (!me) return;
    const G = groupRaw(ctx, me.id, { sync: true });
    if (!G) return;
    const kids = (Array.isArray(children) ? children : []).filter((c) => c && c.id).map((c) => ({
      agent: c.agent || 'claude', sid: String(c.id), title: String(c.title || ''), name: String(c.name || ''), call: c.call || '', ...(c.joined ? { joined: true } : {}), ...(c.report ? { report: c.report } : {}),
    }));
    const K = kernelOf();
    const create = { space: G.space, planner: G.planner, roots: G.roots };
    if (me.role === 'planner') {
      const shown = titleOfSession(ctx, { agent: agent || 'claude', sid });
      upsertRecord(ctx, G.id, (r) => {
        keepShownGoal(r, shown);
        pushHistory(r, 'user', 'planner', refOf(agent || 'claude', sid));
        r.formerPlanners.push({ agent: agent || 'claude', sid, until: Date.now() });
        r.planner = null;
        r.orphans = kids;
        r.roots = [...r.roots.filter((x) => x.sid !== sid), ...kids.map((k) => ({ agent: k.agent, sid: k.sid }))];
      }, recordById(ctx, G.id) ? null : create);
      invalidateGroups(ctx);
      return;
    }
    const isAnchor = G.roots.some((x) => x.sid === sid);
    let link = null;
    try { link = K.familyLink(ctx, sid); } catch { link = null; }
    let movedUp = false;
    if (kids.length && link && link.parent && K.hasReparent()) {
      try {
        const r = K.reparentChildren(ctx, sid, { agent: link.parentAgent || 'claude', sid: link.parent, title: link.parentTitle || '' }, { moveInbox: true });
        if (r && r.ok === false) console.warn('[collab] 组员被删时没能把子会话改挂到它的父会话下（退回记成锚点）：', r.reason || '');
        else movedUp = true;
      } catch (e) { console.warn('[collab] 组员被删时改挂子会话出错（退回记成锚点）：', e?.message || e); }
    }
    if (isAnchor || (kids.length && !movedUp)) {
      upsertRecord(ctx, G.id, (r) => {
        const rest = r.roots.filter((x) => x.sid !== sid);
        const add = movedUp ? [] : kids.map((k) => ({ agent: k.agent, sid: k.sid }));
        r.roots = [...rest, ...add];
        r.orphans = r.orphans.filter((o) => o.sid !== sid);
        if (!r.planner && !movedUp) r.orphans.push(...kids);
      }, recordById(ctx, G.id) ? null : create);
    }
    // 它名下的也算组员，还归这个组；除它之外没有别的组员，组里就没人了
    if (!G.members.some((m) => m.sid !== sid)) dropBareRecord(ctx, G.id);
    invalidateGroups(ctx);
  } catch (e) { console.warn('[collab] 工作组处理删会话出错（按不在组里处理）：', e?.message || e); }
}
