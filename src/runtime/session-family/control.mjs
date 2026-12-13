// 会话协作内核·管自己开的子会话（12-13）：改运行设置（configureFor）、停下它这一轮（stopFor）。
// 四家的会话工具共用这两个口（Claude 的 mcp__sessions__configure_session / stop_session，Codex / Antigravity / dimensio 各自的同名工具）。
//
// 只认发起方自己开的子会话（父子表里 parent === 发起方）：兄弟、父会话、有过往来的会话都不归它管——
// 改设置 / 停下是父会话对自己派出去的活的管理，不是会话之间的消息。
// 目标是哪一家就交给哪一家的协作驱动：configure?(ctx, sid, opts) / stop?(ctx, sid)（collab/drivers.mjs 的约定）。
// Claude 的在核心里（collab/claude-driver.mjs → runtime/session-config.mjs）；没实现 configure 的那家照实说「这里改不了」。
import { findGenBySession } from '../gen.mjs';
import { driverAvailable, labelOf } from '../../collab/drivers.mjs';
import { resolveAutoFor, tierOf, claudeAutoPick } from '../../collab/models.mjs';
import { CAPABILITIES } from '../../config/capabilities.mjs';
import { familyLink, resolveTargetEx, driverFor } from './links.mjs';
import { claudeConfigure } from '../session-config.mjs';

// Claude 子会话直接走核心（不看驱动登记、不看 ctx.agents：发起方能开出它，就能管它）。auto:<档> 按 Claude 的子 agent 调用策略落
//（同 collab/claude-driver.mjs 的 autoTier）；没开调用策略时思考档按难度在官方五档里取
const CLAUDE = {
  agent: 'claude',
  configure: claudeConfigure,
  autoTier: (ctx, tier) => claudeAutoPick(ctx, 'auto:' + tier),
  models: () => ({ efforts: CAPABILITIES.claude.efforts.map((e) => ({ id: e.id, label: e.name })) }),
};
const clean = (v) => (typeof v === 'string' ? v.trim() : v);

/** 发起方自己开的子会话：{ id, agent, title, name } 或 { err }。caller = { agent, sid, cwd }。 */
export function ownChild(ctx, caller = {}, to) {
  const me = caller.sid;
  const v = String(to ?? '').trim();
  if (!me) return { err: '当前会话还没有 id。' };
  if (!v) return { err: 'to 要给：子会话的 id 或 name（list_sessions 里有）。' };
  let r = null;
  try { r = resolveTargetEx(ctx, me, v, { agent: caller.agent || 'claude', cwd: caller.cwd !== undefined ? caller.cwd : ctx.cwd || '' }); } catch { r = null; }
  const id = r && r.sid;
  const link = id ? familyLink(ctx, id) : null;
  if (!link || link.parent !== me) return { err: `找不到你开的子会话「${v}」——只能管你自己开的子会话，用 list_sessions 看 id 和 name。` };
  return { id, agent: link.agent || 'claude', title: link.title || id.slice(0, 8), name: link.name || '' };
}

/**
 * 改自己开的子会话的运行设置。req = { to, model?, effort?, ultracode?, speed? }：
 *   model / effort 是目标那一家自己的写法；model 写 auto:<档>（top / hard / normal / light）按那一家的阶梯落（同开会话）；
 *   给 null 或 '' = 回到默认；ultracode / speed 只有 Claude 会话有。
 * 返回 { ok:true, target, agent, title, name, applied: 'live' | 'next', model, effort, note } / { ok:false, reason, target? }。
 * applied = 'live'：它正在跑，这一轮剩下的部分已经换了；'next'：它下一轮开跑时生效。
 */
export async function configureFor(ctx, caller = {}, req = {}) {
  const t = ownChild(ctx, caller, req.to);
  if (t.err) return { ok: false, reason: t.err };
  const r = await configureSession(ctx, t.agent, t.id, req, { title: t.title });
  return r.ok ? { ...r, title: t.title, name: t.name } : r;
}

/**
 * 不看父子关系、直接改这个身份的某个会话（bridge 操作 chat.configure：界面上能改的会话它都能改，包括调用方自己）。
 * agent = 那个会话是哪一家的；其余同 configureFor。返回 { ok:true, target, agent, applied, model, effort, note } / { ok:false, code?, reason }。
 * code：unsupported（那一家还不支持 / 没开）、bad_args（写法认不出 / 没有要改的）。
 */
export async function configureSession(ctx, agent, sid, req = {}, { title = '' } = {}) {
  agent = agent || 'claude';
  const label = labelOf(agent);
  const d = agent === 'claude' ? CLAUDE : driverFor(agent);
  if (!d || typeof d.configure !== 'function' || (agent !== 'claude' && !driverAvailable(ctx, d))) {
    return { ok: false, code: 'unsupported', target: sid, reason: `${label} 会话${title ? `「${title}」` : ''}的设置这里改不了（${label} 没开，或还不支持）：告诉用户去 ${label} 页里那个会话的模型选择器里改。` };
  }
  const bad = (reason) => ({ ok: false, code: 'bad_args', target: sid, reason });
  const notes = [];
  const opts = {};
  const wantModel = req.model !== undefined;
  const wantEffort = req.effort !== undefined;
  let model = wantModel ? (clean(req.model) || null) : undefined;
  let effort = wantEffort ? (clean(req.effort) || null) : undefined;
  // auto:<档>：按那一家的阶梯落成具体模型与档位（没有阶梯 = 模型不动、档位按难度取）
  if (model && tierOf(model)) {
    const tier = tierOf(model);
    const au = resolveAutoFor(ctx, agent, { model, effort: effort || undefined }, d);
    const mode = au.auto && au.auto.mode;
    if (mode === 'native') model = au.model;   // 那一家自己解析 auto:<档>，原样交过去
    else {
      model = au.model;   // 阶梯落到的具体模型；没有阶梯 = undefined（模型不动）
      if (au.effort !== undefined) effort = au.effort;
    }
    if (mode === 'ladder' && au.note) notes.push(String(au.note));
    if (mode === 'default') notes.push(`${label} 没有配档位阶梯：auto:${tier} 只${effort ? `把思考档换成 ${effort}` : '动思考档'}，模型不动。`);
  }
  // 别家的写法按那一家的 normalize 认；认不出就照实报错（别悄悄什么都不改）。Claude 的由 session-config 校验
  if (agent !== 'claude' && typeof d.normalize === 'function' && (model || effort)) {
    let n = {};
    try { n = d.normalize(ctx, { model: model || undefined, effort: effort || undefined }) || {}; } catch { n = {}; }
    if (model && !n.model) return bad(`${label} 不认 model「${String(model).slice(0, 80)}」（collab.agents 列出它能用的）。什么都没改。`);
    if (effort && !n.effort) return bad(`${label} 不认 effort「${String(effort).slice(0, 40)}」（collab.agents 列出它的档位）。什么都没改。`);
    if (model) model = n.model;
    if (effort) effort = n.effort;
  }
  if (model !== undefined) opts.model = model;
  if (effort !== undefined) opts.effort = effort;
  if (agent === 'claude') {
    if (req.ultracode !== undefined) opts.ultracode = req.ultracode === true;
    if (req.speed !== undefined && req.speed !== null && req.speed !== '') opts.speed = String(req.speed);
  } else if (req.ultracode !== undefined || (req.speed !== undefined && req.speed !== null && req.speed !== '')) {
    notes.push(`ultracode / speed 只有 Claude 会话有，${label} 会话忽略。`);
  }
  if (!Object.keys(opts).length) return bad('没有要改的：给 model、effort' + (agent === 'claude' ? '、ultracode 或 speed' : '') + ' 至少一项。');
  let r;
  try { r = await d.configure(ctx, sid, opts); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
  if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'failed', target: sid, reason: (r && r.reason) || `${label} 没答应` };
  if (r.note) notes.push(String(r.note));
  return {
    ok: true, target: sid, agent,
    applied: r.applied === 'live' ? 'live' : 'next',
    model: r.model !== undefined ? r.model : opts.model, effort: r.effort !== undefined ? r.effort : opts.effort,
    ...(r.ultracode !== undefined ? { ultracode: r.ultracode } : {}), ...(r.speed !== undefined ? { speed: r.speed } : {}),
    note: notes.filter(Boolean).join(' '),
  };
}

/**
 * 停下自己开的子会话这一轮（同用户在那个会话里按停止）。返回 { ok:true, target, agent, title, wasRunning } / { ok:false, reason }。
 * Claude 会话：硬停（后台任务一起停）；别家：交给那一家驱动的 stop（caps.stop），不会停的照实说。
 */
export async function stopFor(ctx, caller = {}, req = {}) {
  const t = ownChild(ctx, caller, req.to);
  if (t.err) return { ok: false, reason: t.err };
  if (t.agent !== 'claude') {
    const label = labelOf(t.agent);
    const d = driverFor(t.agent);
    if (!d || !(d.caps && d.caps.stop) || typeof d.stop !== 'function' || !driverAvailable(ctx, d)) return { ok: false, target: t.id, reason: `「${t.title}」是 ${label} 的会话，这里停不了：告诉用户去 ${label} 页里停。` };
    let r;
    try { r = await d.stop(ctx, t.id); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
    if (!r || !r.ok) return { ok: false, target: t.id, reason: (r && r.reason) || `${label} 没答应` };
    return { ok: true, target: t.id, agent: t.agent, title: t.title, name: t.name, wasRunning: r.wasRunning !== false };
  }
  const g = findGenBySession(ctx.key, t.id);
  if (!g || g.done) return { ok: true, target: t.id, agent: 'claude', title: t.title, name: t.name, wasRunning: false };
  try { if (typeof g.hardStop === 'function') g.hardStop(); else g.abort.abort(); }
  catch (e) { return { ok: false, target: t.id, reason: String((e && e.message) || e) }; }
  return { ok: true, target: t.id, agent: 'claude', title: t.title, name: t.name, wasRunning: true };
}
