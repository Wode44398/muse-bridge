// 会话协作内核·开会话（从 runtime/session-family.mjs 拆出，纯搬动）：
// Claude 派 Claude 子会话（spawnChild / spawnChildNow / spawnAway）、通用口 openSessionFor、别家开 Claude（spawnFromAgent /
// claudeForForeign）、开别家的会话（openForeign → driver.spawn）。
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

// 新子会话的会话 id：默认随机。演出台（src/stage/）在演出实例里换成按剧本派生的固定 id——子会话的 id 会出现在画面上
// （侧栏行、完成通知头像按它取色），同一份剧本每次录都要一样。info = { parentSid, toolUseId, title }；回空就照常随机。
let childIdSource = null;
export function _setChildIdSource(fn) { childIdSource = typeof fn === 'function' ? fn : null; }
function newChildId(info) {
  if (childIdSource) { try { const id = childIdSource(info); if (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) return id; } catch { /* 没给就随机 */ } }
  return randomUUID();
}
import { busPublish } from '../bus.mjs';
import { sessionPaths } from '../paths.mjs';
import { inBackground } from '../background-session.mjs';
import { clearBackgroundSession, markBackgroundSession } from '../gen.mjs';
import { claudeSetting } from '../claude-settings.mjs';
import * as claudeProjects from '../../claude-projects.mjs';
import { createSessionWorktree } from '../../claude-worktrees.mjs';
import { writable, driverAvailable, labelOf } from '../../collab/drivers.mjs';
import { resolveAutoFor } from '../../collab/models.mjs';
import { newCall, updateCall, callById } from '../../collab/calls.mjs';
import { messageBlock, envelopeNonce } from './envelopes.mjs';
import { cutChildWorktree, dropChildWorktree } from './worktree.mjs';
import { resolveProject, projectChoices } from './projects.mjs';
import { isProjectSession, noteThreadStarted } from '../project-mode.mjs';
import { chatPrefsFor, setChatPrefsPreset } from '../chat-prefs.mjs';
import { sessionRecord } from '../claude-prompt.mjs';
import { idc, START_WAIT_MS, PARENT_AGENT_RE, K, replayFor, enabled, childLaunching } from './state.mjs';
import { idReOf, familyLink, reserveName, releaseName, uniqueName, addLink, removeLink, driverFor, ownInboxOf, isThenable } from './links.mjs';
import { titleOf } from './status.mjs';
import { notifyChildState, noteToOwn } from './turn.mjs';
import { push, bump, noteForeignStarted, scheduleWake } from './wake.mjs';
import { spawnBodyFor, applySpawnEffort, startTurn } from './launch.mjs';
import { limitsFor, depthOf, depthIn, spawnLimit } from './limits.mjs';
import { groupBrief } from './group-hooks.mjs';

// 派生子会话。ctx = 父会话这一轮的 ctx（cwd 即父会话的工作目录；worktree = 父会话所在的 worktree）。
// useWorktree（只对 fresh；官方语义）：true = 自己的 worktree；false = 共用父会话的目录；省略 = 父会话在 worktree 里就开自己的，
// 否则共用。fork 不收它：父会话在 worktree 里 → 新 worktree（从父分支末端切）；普通目录 → 共用目录。
// 失败返回 { ok:false, code, reason, userReason? }：code ∈ children（子会话数到上限）/ live（同时在跑的到上限）/ worktree / fork / start；
// reason 是写给模型的，userReason（有的话）是卡片上给用户看的——卡片一律取 userReason || reason。
// effort：开的这一轮单独定的推理强度（项目对话的协调者按活的难易给，session-tools start_session）；不给 = 按 spawnBodyFor（父会话的档位）；
// null = 清档（auto:<档> 没定档位，按落到的模型默认，见 applySpawnEffort）
// 子会话第一条消息的正文：背景、任务，再接上 files 参数读出来的全文（mcp/session-tools.mjs，已拼成 <document> 块）
function briefText(background, prompt, attach) {
  return [
    background ? '【背景】\n' + background : '',
    '【任务】\n' + prompt,
    attach ? '【附带的文件】（父会话放进来的全文，已经读好了，不用再去读）\n' + attach : '',
  ].filter(Boolean).join('\n\n');
}

// 后台会话派出的会话也在后台：父行不在列表里，子会话单独冒出一行、做完又弹通知，就成了打扰。没有后台会话的那几家恒为否。
function fromBackground(ctx, agent, sid) {
  try { return agent === 'claude' ? inBackground(ctx, sid) : driverFor(agent)?.inBackground?.(ctx, sid) === true; } catch { return false; }
}

// byUser：用户本人在卡片上点开的，父会话在后台也按普通会话开
export async function spawnChild(ctx, parentSid, { title, prompt, background = '', context = 'fresh', model, effort, name, worktree, useWorktree, branchName, lastUserUuid, task, toolUseId, auto, project, agent, mode = '', attach = '', report, byUser = false }) {
  // 项目对话开出来的讨论串记进每日计数
  const counted = (r) => { if (r && r.ok && isProjectSession(ctx, parentSid)) noteThreadStarted(ctx); return r; };
  // 跨 agent（11-03 起 dimensio，12-05 起任意有写侧的一家）：开成那一家的会话（project 是那一家的项目名 / id / 路径，原样交过去）。
  // 这条老口（session-tools / 卡片）的调用方还认不了 pending：等驱动的最终结果（onSession / onFail，最多约 2 分钟），
  // 绝不把 id:null 当成功交出去；超时按没开成回，它要是随后开起来照样登记、出现在 list_sessions 里
  if (agent && agent !== 'claude') {
    return counted(await openForeign(ctx, { agent: 'claude', sid: parentSid, cwd: ctx.cwd || '' }, agent, { title, prompt, background, model, effort, name, project, task, toolUseId, auto, report }, { waitFinal: true }));
  }
  background = groupBrief(ctx, { agent: 'claude', sid: parentSid, cwd: ctx.cwd }, background, context === 'fork');   // 第 4 期组头（开别家的在 openForeign 里加）
  const lim = spawnLimit(ctx, parentSid);
  if (lim) return { ok: false, ...lim };
  const ck = K(ctx.key, parentSid);
  bump(childLaunching, ck, 1);   // 占一个子会话名额，直到记进父子表（或没开成）
  // 调用台账：Claude ⇄ Claude 也记（只记，不改行为；不在协作空间的往来不带回执）
  let call = null;
  try { call = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parentSid }, to: { agent: 'claude', sid: null, title, name }, brief: { title, text: briefText(background, prompt, '') }, ws: ctx.cwd || '', receipt: false }); } catch {}
  try {
    const r = await spawnChildNow(ctx, parentSid, { title, prompt, background, context, model, effort, name, worktree, useWorktree, branchName, lastUserUuid, task, toolUseId, auto, project, mode, attach, report, byUser, call: call && call.id });
    if (call) { try { if (r && r.ok) markCallStarted(ctx, call.id, { sid: r.id, title: r.title, name: r.name }); else updateCall(ctx, call.id, { state: 'failed', result: (r && r.reason) || '' }); } catch {} }
    return counted(r);
  } finally { bump(childLaunching, ck, -1); }
}
// start_session 的 mode（mcp/session-tools/modes.mjs）：预设走 promptPreset，插件的运行模式走形态
function applyMode(body, mode) {
  if (!body || !mode) return;
  if (mode.startsWith('preset:')) body.promptPreset = mode.slice(7); else body.shape = mode;
}

async function spawnChildNow(ctx, parentSid, { title, prompt, background, context, model, effort, name, worktree, useWorktree, branchName, lastUserUuid, task, toolUseId, auto, project, mode, attach, report, byUser, call }) {
  const fork = context === 'fork';
  // 开到别的项目（project = resolveProject 的结果）；就是父会话所在的项目就当没给，照常走下面
  if (project && project.id && !fork && claudeProjects.locateSessionProject(ctx.claudeProjects, idc(ctx), parentSid)?.id !== project.id) {
    return spawnAway(ctx, parentSid, project, { title, prompt, background, model, effort, name, useWorktree, branchName, task, toolUseId, auto, mode, attach, report, byUser, call });
  }
  const parentWt = ctx.worktree && ctx.worktree.cwd ? ctx.worktree : null;
  const wantWt = fork ? !!parentWt : (typeof useWorktree === 'boolean' ? useWorktree : !!parentWt);
  let wt = null, startBase = null;
  if (wantWt) {
    const c = await cutChildWorktree(ctx, parentSid, { fork, parentWt, hint: branchName || name || title });
    if (!c.ok) return c;
    wt = c.wt; startBase = c.startBase;
  }
  let child = fork ? randomUUID() : newChildId({ parentSid, toolUseId, title });
  if (fork) {
    try {
      const { forkSession } = await import('@anthropic-ai/claude-agent-sdk');
      const r = await forkSession(parentSid, { dir: ctx.cwd, title, ...(lastUserUuid ? { upToMessageId: lastUserUuid } : {}) });
      child = r.sessionId;
      // 接着同一段对话往下走，提示词预设也得是同一套（工具收窄的尤其：对话里没有那些工具）
      const rec = sessionRecord(ctx, chatPrefsFor(ctx, parentSid));
      if (rec) setChatPrefsPreset(ctx, child, rec);
      // 分叉出来的 transcript 落在父会话的目录里；子会话要在新 worktree 里续（transcript 目录按 cwd 取），搬过去
      if (wt) {
        const from = sessionPaths(child, ctx.cwd, ctx.configDir), to = sessionPaths(child, wt.cwd, ctx.configDir);
        if (!from || !to || !existsSync(from.file)) throw new Error('找不到分叉出来的对话记录');
        mkdirSync(to.dir, { recursive: true });
        renameSync(from.file, to.file);
        if (existsSync(from.subdir)) { try { renameSync(from.subdir, to.subdir); } catch {} }
      }
    } catch (e) { await dropChildWorktree(ctx, wt); return { ok: false, code: 'fork', reason: '分叉当前对话失败：' + (e && e.message) }; }
  }
  const parentTitle = await titleOf(ctx, parentSid);
  const link = addLink(ctx, child, { parent: parentSid, parentTitle, title, name, kind: fork ? 'fork' : 'fresh', shared: !wt, ...(wt ? { branch: wt.branch } : {}), task, toolUseId, auto, call, report });
  // id 已定、还没开跑：这时记上，侧栏才不会先冒出一行。没开成就撤掉；只是等超时了的（late）还会开起来，留着
  const quiet = !byUser && fromBackground(ctx, 'claude', parentSid);
  if (quiet) markBackgroundSession(child);
  const parentLink = familyLink(ctx, parentSid);
  const text = briefText(background && !fork ? background : '', prompt, attach);
  // 子会话的第一条消息 = 父会话派来的任务说明（前端画成「来自父会话的任务」卡）；身份与汇报规则在它的 appendText 里（childNudge）
  const message = messageBlock({ from: parentSid, fromName: parentLink?.name || '', fromTitle: parentTitle, relation: 'parent', brief: true, text });
  const rp = replayFor(ctx);
  const body = rp ? spawnBodyFor(ctx, parentSid, rp) : null;
  if (body && model) body.model = model;
  applySpawnEffort(body, effort);
  if (!fork) applyMode(body, mode);
  const r = await startTurn(ctx, child, {
    message,
    body,
    isNew: !fork,
    whole: true,   // 首条是内核拼的信封（任务说明、背景不设上限，附带文件另有上限），不再按 MAX_MSG + 附件截（审查 K3）
    family: {
      origin: { kind: 'spawn', from: [parentSid] }, ...(fork ? {} : { newSessionId: child }), ...(call ? { calls: [call] } : {}),
      cwd: wt ? wt.cwd : ctx.cwd,
      worktree: wt ? { name: wt.name, branch: wt.branch, root: wt.root, projectId: wt.projectId } : (worktree || null),
    },
  });
  if (!r.ok) { removeLink(ctx, child); if (quiet && !r.late) clearBackgroundSession(child); await dropChildWorktree(ctx, wt); return { ok: false, code: r.code || 'start', reason: r.reason }; }
  busPublish(ctx.key, { type: 'family', sessionId: parentSid, child, title: link.title, ...linkEventExtras(link) });
  return { ok: true, id: child, name: link.name, title: link.title, ...(wt ? { worktree: { branch: wt.branch, cwd: wt.cwd }, startBase } : {}) };
}

// 子会话开在别的项目里：cwd = 那个项目的目录（useWorktree:true 时从那个项目当前分支切一个 worktree）。
// 父子关系照常登记——汇报、send_message、read_session 都按会话 id 走，跟项目无关；侧栏里它列在那个项目下面。
async function spawnAway(ctx, parentSid, project, { title, prompt, background, model, effort, name, useWorktree, branchName, task, toolUseId, auto, mode, attach, report, byUser, call }) {
  let wt = null;
  if (useWorktree === true) {
    try {
      wt = await createSessionWorktree(ctx.claudeProjects, { id: project.id, path: project.path }, { hint: branchName || name || title, prefix: claudeSetting(ctx, 'branchPrefix'), baseRef: claudeSetting(ctx, 'worktreeBaseRef') });
    } catch (e) { return { ok: false, code: 'worktree', reason: `在项目「${project.name}」里开 worktree 失败：${(e && e.message) || e}；不带 use_worktree 就直接在那个项目目录里干活`, userReason: `项目「${project.name}」没法单独开工作树` }; }
  }
  const child = newChildId({ parentSid, toolUseId, title });
  const parentTitle = await titleOf(ctx, parentSid);
  const link = addLink(ctx, child, { parent: parentSid, parentTitle, title, name, kind: 'fresh', projectId: project.id, projectName: project.name, ...(wt ? { branch: wt.branch } : {}), task, toolUseId, auto, call, report });
  // id 已定、还没开跑：这时记上，侧栏才不会先冒出一行。没开成就撤掉；只是等超时了的（late）还会开起来，留着
  const quiet = !byUser && fromBackground(ctx, 'claude', parentSid);
  if (quiet) markBackgroundSession(child);
  const parentLink = familyLink(ctx, parentSid);
  const text = briefText(background, prompt, attach);
  const message = messageBlock({ from: parentSid, fromName: parentLink?.name || '', fromTitle: parentTitle, relation: 'parent', brief: true, text });
  const rp = replayFor(ctx);
  const body = rp ? spawnBodyFor(ctx, parentSid, rp) : null;
  if (body && model) body.model = model;
  applySpawnEffort(body, effort);
  applyMode(body, mode);
  const r = await startTurn(ctx, child, {
    message, body, isNew: true,
    whole: true,
    family: {
      origin: { kind: 'spawn', from: [parentSid] }, newSessionId: child, ...(call ? { calls: [call] } : {}),
      cwd: wt ? wt.cwd : project.path, projectId: project.id,
      worktree: wt ? { name: wt.name, branch: wt.branch, root: wt.root, projectId: project.id } : null,
    },
  });
  if (!r.ok) { removeLink(ctx, child); if (quiet && !r.late) clearBackgroundSession(child); await dropChildWorktree({ ...ctx, cwd: project.path }, wt); return { ok: false, code: r.code || 'start', reason: r.reason }; }
  busPublish(ctx.key, { type: 'family', sessionId: parentSid, child, title: link.title, ...linkEventExtras(link) });
  return { ok: true, id: child, name: link.name, title: link.title, project: { id: project.id, name: project.name, path: project.path }, ...(wt ? { worktree: { branch: wt.branch, cwd: wt.cwd }, startBase: { from: wt.base, missing: 0 } } : {}) };
}

// 总线 family 事件随带的「这条是怎么开出来的」（前端复原「已开始」卡用，同 session-tools 的 family_link 帧）：toolUseId / auto / task，链接上有才带
const linkEventExtras = (l) => (l ? { ...(l.toolUseId ? { toolUseId: l.toolUseId } : {}), ...(l.auto === true ? { auto: true } : {}), ...(l.task ? { task: l.task } : {}) } : {});

/**
 * 通用口：发起方 caller = { agent, sid, cwd, title?, name? } 开一个会话。req = { agent: 目标那一家（缺省 claude）, title, prompt,
 * background, project, name, model, effort, task?, toolUseId?, auto? }；identity = 调用方认好的身份（开 Claude 会话时没记到真人请求就用它现拼重放头）。
 *   · Claude 开 Claude：原来的 spawnChild（ctx 应是父会话这一轮的 ctx；caller.cwd 给了就覆写 ctx.cwd）；
 *   · 别家开 Claude：原来 spawnFromAgent 的函数体（链接仍在开轮之前登记，子会话首轮的 childNudge 要读到它）；
 *   · 开别家：openForeign（driver.spawn）。返回 { ok, id, pending?, callId, agent, name, title, project?, note? } / { ok:false, code, reason }。
 * caller.depth（可选）：发起会话在对方那边看来的层数（harness 报来的，1–64），和这边算的取大；req.waitFinal：不回 pending，等最终结果（同老口）。
 */
export async function openSessionFor(ctx, identity, caller = {}, req = {}) {
  const target = req.agent || 'claude';
  const callerAgent = caller.agent || 'claude';
  if (!PARENT_AGENT_RE.test(String(target))) return { ok: false, code: 'bad', reason: 'agent 不对' };
  if (target === 'claude') {
    if (callerAgent === 'claude') {
      const pctx = caller.cwd ? { ...ctx, cwd: caller.cwd } : ctx;
      const { agent: _a, ...rest } = req;
      return spawnChild(pctx, caller.sid, rest);
    }
    return claudeForForeign(ctx, identity, {
      agent: callerAgent, parent: caller.sid, parentTitle: caller.title || '', parentName: caller.name || '', cwd: caller.cwd || '',
      title: req.title, prompt: req.prompt, background: req.background || '', project: req.project, name: req.name, model: req.model, effort: req.effort,
      parentDepth: depthIn(caller.depth), toolUseId: req.toolUseId, report: req.report,
    });
  }
  return openForeign(ctx, { agent: callerAgent, sid: caller.sid, cwd: caller.cwd || '', title: caller.title, name: caller.name, depth: depthIn(caller.depth) }, target, req, { ackMs: req.ackMs, waitFinal: req.waitFinal === true });
}

/**
 * 同机别的 agent 的会话开一个 Claude 子会话（老名；dimensio 的 spawnFromForeign 与 Antigravity / Codex 的会话工具用）。
 * agent = 父会话属于哪个 agent；cwd = 不指定项目时子会话的工作目录（Antigravity：父会话的目录；dimensio：默认项目）。
 * model 可选（调用方已校验过是 Claude 认的模型 id）；effort 可选。
 */
export function spawnFromAgent(ctx, identity, { agent, parent, parentTitle = '', parentName = '', cwd = '', title, prompt, background = '', project, name, model, effort }) {
  return claudeForForeign(ctx, identity, { agent, parent, parentTitle, parentName, cwd, title, prompt, background, project, name, model, effort });
}
// toolUseId（可选）：发起方那一家这次工具调用的 id（拿得到才给），记进链接、随总线 family 事件带出，前端据此把「已开始」卡对上那次调用
async function claudeForForeign(ctx, identity, { agent, parent, parentTitle = '', parentName = '', cwd = '', title, prompt, background = '', project, name, model, effort, parentDepth = 0, toolUseId, report }) {
  if (!PARENT_AGENT_RE.test(String(agent || '')) || agent === 'claude') return { ok: false, code: 'bad', reason: 'agent 不对' };
  if (!enabled(ctx) || !idReOf(agent).test(String(parent || ''))) return { ok: false, code: 'bad', reason: 'parent 不对' };
  if (!String(title || '').trim() || !String(prompt || '').trim()) return { ok: false, code: 'bad', reason: '要有 title 和 prompt' };
  background = groupBrief(ctx, { agent, sid: parent }, background);   // 第 4 期组头
  // 跨 agent：按发起方的上限（协作空间里按空间配的）并加层数这道
  const lim = spawnLimit(ctx, parent, { agent: 'claude', parentAgent: agent, cwd, parentDepth });
  if (lim) return { ok: false, ...lim };
  // 对方报来的层数比这边算的大：新会话的层数记在它的链接上（之后沿链往下算层数时用）
  const ownDepth = depthOf(ctx, parent);
  const recDepth = depthIn(parentDepth) > ownDepth ? depthIn(parentDepth) + 1 : 0;
  let proj = null;
  if (project) {
    const pr = resolveProject(ctx, project);
    if (!pr.ok) return { ok: false, code: 'project', reason: pr.reason };
    proj = pr.project;
  } else if (!cwd) {
    const def = projectChoices(ctx).find((p) => p.def);
    const pr = def ? resolveProject(ctx, def.id) : null;
    if (pr && pr.ok) proj = pr.project;
  }
  const ck = K(ctx.key, parent);
  bump(childLaunching, ck, 1);
  let call = null;
  try {
    const child = randomUUID();
    const t = String(title).trim().slice(0, 60);
    const text = [background ? '【背景】\n' + background : '', '【任务】\n' + prompt].filter(Boolean).join('\n\n');
    try { call = newCall(ctx, { kind: 'spawn', from: { agent, sid: parent, title: parentTitle, name: parentName }, to: { agent: 'claude', sid: child, title: t, name: name || '' }, brief: { title: t, text }, ws: cwd || '', receipt: false }); } catch {}
    const link = addLink(ctx, child, { parent, parentTitle, title: t, name, kind: 'fresh', parentAgent: agent, ...(proj ? { projectId: proj.id, projectName: proj.name } : {}), ...(call ? { call: call.id } : {}), ...(recDepth ? { depth: recDepth } : {}), toolUseId, report });
    const quiet = fromBackground(ctx, agent, parent);
    if (quiet) markBackgroundSession(child);
    const nonce = envelopeNonce();
    const message = messageBlock({ from: parent, fromAgent: agent, fromName: parentName, fromTitle: parentTitle, relation: 'parent', brief: true, text, call: call && call.id }, nonce);
    if (call) updateCall(ctx, call.id, { nonces: [nonce], to: { name: link.name } });
    const rp = replayFor(ctx, identity);
    const body = (model || effort) && rp ? { ...spawnBodyFor(ctx, parent, rp), ...(model ? { model } : {}) } : undefined;
    if (body && effort) applySpawnEffort(body, effort);
    const r = await startTurn(ctx, child, {
      message, body, isNew: true, identity, whole: true,
      maxLive: limitsFor(ctx, parent, agent, cwd).maxLive,
      family: { origin: { kind: 'spawn', from: [parent] }, newSessionId: child, cwd: proj ? proj.path : (cwd || ctx.cwd), ...(proj ? { projectId: proj.id } : {}), worktree: null, ...(call ? { calls: [call.id] } : {}) },
    });
    if (!r.ok) {
      removeLink(ctx, child);
      if (quiet && !r.late) clearBackgroundSession(child);
      if (call) updateCall(ctx, call.id, { state: 'failed', result: r.reason || '' });
      return { ok: false, code: r.code || 'start', reason: r.reason };
    }
    if (call) markCallStarted(ctx, call.id, {});
    busPublish(ctx.key, { type: 'family', sessionId: child, child, title: link.title, agent: 'claude', ...linkEventExtras(link) });
    return { ok: true, id: child, name: link.name, title: link.title, ...(proj ? { project: { id: proj.id, name: proj.name, path: proj.path } } : {}), ...(call ? { callId: call.id } : {}), agent: 'claude' };
  } finally { bump(childLaunching, ck, -1); }
}

// 调用「开起来了」：补上 to，状态只从 starting 往前走（极短的一轮可能已经在 closeCalls 里结案，别改回 running；
// 超时判过失败、随后又开起来的，改回 running）
function markCallStarted(ctx, id, to) {
  try {
    const c = callById(ctx, id);
    if (!c) return;
    const back = c.state === 'starting' || (c.state === 'failed' && !c.turns);
    updateCall(ctx, id, { to, ...(back ? { state: 'running' } : {}) });
  } catch {}
}

let PENDING_MAX_MS = 180_000;   // 回了 pending 之后最多等驱动这么久（onSession / onFail 都没来就判失败、放掉名额与名字）
let WAIT_FINAL_MS = 120_000;    // 老口（spawnChild）从开始到拿到最终结果最多等这么久
/** 测试用：换掉 pending 的超时与老口等最终结果的时限（null = 复原）。 */
export function _setOpenForeignTimes({ pendingMax = null, waitFinal = null } = {}) { PENDING_MAX_MS = pendingMax == null ? 180_000 : pendingMax; WAIT_FINAL_MS = waitFinal == null ? 120_000 : waitFinal; }

/**
 * 开一个别家的会话（落地方案 2.1 openForeign）：① 驱动可用 ② spawnLimit ③ 记调用 ④ 先占名字（进保留表）⑤ 拼首条信封（带 nonce / agent / call）
 * ⑥ driver.normalize ⑦ 占子会话名额 ⑧ driver.spawn（onSession 一拿到 id 就登记父子关系、补调用的 to.sid、发 family 总线）⑨ 返回。
 * ackMs：等驱动确认的时限（缺省 20 秒，拿不到 id 就回 pending，之后经 onSession 补登）。
 * 子会话名额与占的名字一直占到 onSession / onFail（或 PENDING_MAX_MS 超时判失败）。
 * waitFinal：老口用——回了 pending 也不交出去，等最终结果（从开始算最多 WAIT_FINAL_MS）；超时按没开成回，之后晚到的 onSession 照样登记。
 */
// 跨家开会话的自动名前缀（slug 只留 a-z0-9，前缀要短，给标题留位置）
const AGENT_SHORT = Object.freeze({ claude: 'claude', agy: 'agy', codex: 'codex', dimensio: 'dim' });
async function openForeign(ctx, caller, agent, req = {}, { ackMs, waitFinal = false } = {}) {
  const callerAgent = caller.agent || 'claude';
  const parentSid = caller.sid;
  const title = String(req.title || '').trim().slice(0, 60);
  const prompt = String(req.prompt || '').trim();
  const background = groupBrief(ctx, { agent: callerAgent, sid: parentSid, cwd: caller.cwd }, String(req.background || ''));   // 第 4 期组头
  if (!enabled(ctx) || !parentSid || !idReOf(callerAgent).test(String(parentSid))) return { ok: false, code: 'bad', reason: '发起方会话 id 不对' };
  if (!title || !prompt) return { ok: false, code: 'bad', reason: '要有 title 和 prompt' };
  const t0 = Date.now();
  // ① 这一家能不能当派活目标、这个身份能不能用
  const d = driverFor(agent);
  const label = labelOf(agent);
  if (!d || !writable(d) || !driverAvailable(ctx, d)) return { ok: false, code: 'unavailable', reason: `${label} 没开（或你的账号没有 ${label}），开不了 ${label} 会话` };
  // ② 上限（跨 agent：空间外是默认值，加层数）
  const lim = spawnLimit(ctx, parentSid, { agent, parentAgent: callerAgent, cwd: caller.cwd || '', parentDepth: caller.depth });
  if (lim) return { ok: false, ...lim };
  // 层数：父会话的层数取「这边算的」和「对方报来的」里大的；新会话 = 父 + 1（交给驱动，dimensio 原样转给 harness）。
  // 对方报来的更大时，新会话的层数记在它的链接上
  const ownDepth = depthOf(ctx, parentSid);
  const newDepth = Math.max(ownDepth, depthIn(caller.depth)) + 1;
  const recDepth = depthIn(caller.depth) > ownDepth ? newDepth : 0;
  const parentTitle = caller.title || await titleOf(ctx, parentSid, callerAgent);
  const parentName = caller.name || familyLink(ctx, parentSid)?.name || '';
  const text = briefText(background, prompt, '');
  // ③ 调用
  const call = newCall(ctx, { kind: 'spawn', from: { agent: callerAgent, sid: parentSid, title: parentTitle, name: parentName }, to: { agent, sid: null, title, name: req.name || '' }, brief: { title, text }, ws: caller.cwd || '', receipt: false, state: 'starting' });
  if (!call) return { ok: false, code: 'bad', reason: '记不下这次调用（这个身份没有数据目录）' };
  const callId = call.id;
  // ④ 先占好名字（会话 id 可能晚到）：进保留表，同标题的另一个 pending 拿不到同一个名字。
  // 没给 name 时自动名前面带上那一家（12-09 协作反馈第 6 条：两家标题开头相同，自动名成了 dimensio-personal-agent / -age-2，分不清是谁）
  const reserved = uniqueName(ctx, req.name || `${AGENT_SHORT[agent] || agent}-${title}`, callId.slice(5));
  reserveName(ctx.key, reserved);
  // ⑤ 首条信封
  const nonce = envelopeNonce();
  const envelope = messageBlock({ from: parentSid, fromAgent: callerAgent, toAgent: agent, fromName: parentName, fromTitle: parentTitle, relation: 'parent', brief: true, call: callId, text }, nonce);
  updateCall(ctx, callId, { nonces: [nonce], to: { name: reserved } });
  // ⑥ 模型 / 档位按目标那一家的口径认（12-09：model 写 auto:<档> 先按那一家的阶梯落，没有阶梯按它的默认模型开，见 collab/models.mjs）
  const au = resolveAutoFor(ctx, agent, { model: req.model, effort: req.effort }, d);
  let model = au.model, effort = au.effort, note = '';
  if (typeof d.normalize === 'function') {
    try { const n = d.normalize(ctx, { model, effort }) || {}; model = n.model; effort = n.effort; note = n.note ? String(n.note) : ''; } catch {}
  }
  if (au.note) note = note ? `${au.note} ${note}` : au.note;
  // ⑦ 占一个子会话名额：到登记进父子表（onSession）、确认没开成（onFail / 失败返回）或超时为止
  const ck = K(ctx.key, parentSid);
  bump(childLaunching, ck, 1);
  // phase：spawning（驱动还没回）→ pending（已经告诉调用方 pending）/ waiting（老口在等最终结果）/ gaveup（老口等超时、已回没开成）/ done
  let phase = 'spawning', linked = null, failed = false, released = false, timer = null;
  let settle = null;
  const final = new Promise((res) => { settle = res; });
  const release = () => {
    if (released) return;
    released = true;
    bump(childLaunching, ck, -1);
    releaseName(ctx.key, reserved);
    if (timer) { clearTimeout(timer); timer = null; }
  };
  const callerOwn = ownInboxOf(callerAgent);
  const link = (id, extra = {}) => {
    if (linked || !id || !idReOf(agent).test(String(id))) return linked;
    // 发起方那家的收件箱在自己那边（dimensio）、这边已经回了「没开成」：晚到的会话按取消处理——停掉它（尽力而为）、不登记、
    // 调用保持失败、名额与名字已经放掉（它那边不认这个会话，登记了汇报也送不过去，审查 S5）。发起方收件箱在内核这边的照旧补登
    if (callerOwn && (failed || phase === 'gaveup')) {
      try { const p = typeof d.stop === 'function' ? d.stop(ctx, String(id)) : null; if (isThenable(p)) p.catch(() => {}); } catch {}
      console.log(`[family] ${label} 会话 ${String(id).slice(0, 8)} 晚到（发起方已收到「没开成」）：取消`);
      return null;
    }
    linked = String(id);
    try {
      releaseName(ctx.key, reserved);   // 先放掉保留，addLink 才拿得到这个名字
      addLink(ctx, linked, {
        parent: parentSid, parentTitle, title: extra.title || title, name: extra.name || reserved, kind: 'fresh', agent,
        ...(callerAgent !== 'claude' ? { parentAgent: callerAgent } : {}), call: callId, task: req.task, toolUseId: req.toolUseId, auto: req.auto, report: req.report,
        ...(recDepth ? { depth: recDepth } : {}),
      });
      const l = familyLink(ctx, linked);
      markCallStarted(ctx, callId, { sid: linked, title: l?.title, name: l?.name });
      // E7：子会话首轮开工时可能还没有会话 id（Codex 新线程），那一下的 childState(true) 没送到父会话那家：登记时补一次（幂等）
      notifyChildState(ctx, l, linked, true);
      noteForeignStarted(ctx, agent, linked);
      busPublish(ctx.key, { type: 'family', sessionId: parentSid, child: linked, title: l?.title || title, agent, ...linkEventExtras(l) });
    } catch (e) { console.log('[family] 登记外部子会话出错：', e && e.message); }
    release();
    settle({ ok: true });
    return linked;
  };
  // 没开成（驱动的 onFail、pending 超时）：调用落成 failed、放掉名额与名字；已经告诉过调用方 pending 的，给它补一条汇报
  const fail = (reason) => {
    try {
      if (linked || failed) return;
      failed = true;
      updateCall(ctx, callId, { state: 'failed', result: String(reason || '') });
      release();
      settle({ ok: false, reason: String(reason || '') });
      if (phase !== 'pending') return;
      const item = { kind: 'note', from: callId, name: reserved, title, status: 'failed', text: `${label} 会话没开成：${String(reason || '原因不明').slice(0, 300)}`, quiet: false, at: Date.now(), fromAgent: agent, call: callId };
      if (ownInboxOf(callerAgent)) noteToOwn(ctx, callerAgent, parentSid, item);
      else { push(ctx, parentSid, item); scheduleWake(ctx, parentSid); }
    } catch (e) { console.log('[family] 外部子会话失败善后出错：', e && e.message); }
  };
  let r;
  try {
    r = await d.spawn(ctx, {
      callId, text: envelope, prompt, background, title, name: reserved, cwd: caller.cwd || '',
      project: req.project, model, effort, depth: newDepth,
      parent: { agent: callerAgent, sid: parentSid, title: parentTitle, name: parentName },
      family: { origin: { kind: 'spawn', from: [parentSid] }, calls: [callId] },
      quiet: fromBackground(ctx, callerAgent, parentSid),
      ackMs: Number(ackMs) > 0 ? Number(ackMs) : START_WAIT_MS,
      onSession: (id) => link(id),
      onFail: (reason) => fail(reason),
    });
  } catch (e) { r = { ok: false, code: 'start', reason: String((e && e.message) || e) }; }
  if (!r || !r.ok) {
    if (linked) removeLink(ctx, linked);
    failed = true;
    updateCall(ctx, callId, { state: r && r.code === 'refused' ? 'refused' : 'failed', result: (r && r.reason) || '' });
    release();
    return { ok: false, code: (r && r.code) || 'start', reason: (r && r.reason) || `${label} 没开成`, callId, agent };
  }
  if (r.id && !linked && !link(r.id, { title: r.title, name: r.name })) {
    failed = true;
    updateCall(ctx, callId, { state: 'failed', result: '会话 id 不对' });
    release();
    return { ok: false, code: 'start', reason: `${label} 没开成（回来的会话 id 不对）`, callId, agent };
  }
  const notes = [note, r.note ? String(r.note) : ''].filter(Boolean).join(' ');
  const okResult = () => {
    const l = linked ? familyLink(ctx, linked) : null;
    return {
      ok: true, id: linked || null, ...(linked ? {} : { pending: true }), callId, agent,
      name: l ? l.name : reserved, title: l ? l.title : (r.title || title),
      ...(r.project ? { project: r.project } : {}), ...(notes ? { note: notes } : {}),
    };
  };
  if (linked) { phase = 'done'; return okResult(); }
  if (failed) { phase = 'done'; return { ok: false, code: 'start', reason: `${label} 没开成`, callId, agent }; }
  // 驱动回了 pending：名额、名字一直占着，到 onSession / onFail；都不来就超时判失败
  timer = setTimeout(() => fail(`等了 ${Math.round(PENDING_MAX_MS / 1000)} 秒还没开起来`), PENDING_MAX_MS);
  if (timer.unref) timer.unref();
  if (!waitFinal) { phase = 'pending'; return okResult(); }
  phase = 'waiting';
  let wt = null;
  const left = Math.max(0, t0 + WAIT_FINAL_MS - Date.now());
  const fin = await Promise.race([final, new Promise((res) => { wt = setTimeout(() => res(null), left); if (wt.unref) wt.unref(); })]);
  if (wt) clearTimeout(wt);
  if (fin && fin.ok) { phase = 'done'; return okResult(); }
  if (fin) { phase = 'done'; return { ok: false, code: 'start', reason: `${label} 会话没开成：${fin.reason || '原因不明'}`, callId, agent }; }
  phase = 'gaveup';
  // 发起方那家的收件箱在自己那边（dimensio）：它这就当没开成了——调用落成失败、名额与名字现在就放掉，之后晚到的会话取消（见 link）
  if (callerOwn) { failed = true; updateCall(ctx, callId, { state: 'failed', result: '等最终结果超时' }); release(); }
  return { ok: false, code: 'start', reason: `${label} 会话等了 ${Math.round(WAIT_FINAL_MS / 1000)} 秒还没开起来，先按没开成算；它要是随后开起来，会出现在 list_sessions 里`, callId, agent };
}
