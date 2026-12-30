// 会话协作内核·管会话：认目标、看会话（状态 / 能改的设置 / 能做的操作 / 在等人的卡）、改设置、停下、生命周期操作。
// 四家的会话工具（src/mcp/session-tools/verbs.mjs；dimensio 的 harness 工具经 /agent/family/manage）和 bridge 操作
// sessions.manage / chat.configure 共用这一份。各家只在协作驱动里实现 settings / configure / actions / pending（约定见 collab/drivers.mjs）。
//
// 能管谁：发起方认得出的任意会话——会话树、调用号、工作组、协作空间，以及账号下任意会话的 <agent>:<id>。界面上用户能对一个会话做的，
// agent 都能做。会让用户吃亏的两类先要用户点头：设置值往「更宽」走（setting.loosens 给出从严到宽的顺序）、不可撤回的操作
//（action.irreversible）。点头由调用方给的 confirm(question, detail) 去问：会话工具弹问答卡；Codex / Antigravity 的卡在工具中枢的
// 审批层已经弹过；外部 HTTP 调用方就是用户本人。
import { driverAvailable, labelOf } from '../../collab/drivers.mjs';
import { resolveAutoFor, tierOf } from '../../collab/models.mjs';
import { claudeDriver } from '../../collab/claude-driver.mjs';
import { familyLink, resolveTargetEx, directTarget, driverFor, relationOf } from './links.mjs';
import { inFamily, sessionGone } from './gone.mjs';
import { stateOf, titleOf } from './status.mjs';
import { MULTICAST_RE } from './group-hooks.mjs';
import { haltInbox } from './wake.mjs';
import { cancelAutoResume } from '../auto-resume.mjs';
import { USER_ONLY_CODE, USER_ONLY_WAITING } from '../user-only.mjs';
import { _inbox } from './state.mjs';

// 标准操作（名字与说明只在这里写一份；驱动实现其中几样，另可声明自己的专有操作并带 desc）
export const ACTIONS = Object.freeze({
  rename: '改标题（title；空串 = 回到自动标题）',
  archive: '归档（从侧栏收起，能恢复）',
  unarchive: '取消归档',
  delete: '删除',
  compact: '压缩上下文（只在空闲时）',
  fork: '分叉出一个新会话（turns = 先往回退几轮再分叉，不给 = 从最新处）',
  rewind: '对话往回退 turns 轮（只退对话，不动文件）',
  answer: '替它回答在等的提问或审批（id；decision 或 answers）',
});
// 老写法：这几项原来是 configure_session / chat.configure 的顶层参数，照收，并进 settings
const LEGACY_KEYS = ['ultracode', 'speed', 'permission_mode', 'output_style'];
const STATE_TXT = { working: '正在跑', background: '本体说完了、后台还在跑', idle: '空闲', gone: '已不存在' };

const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const isDefault = (v) => v === null || (typeof v === 'string' && /^\s*default\s*$/i.test(v));
const withTimeout = (p, ms) => Promise.race([Promise.resolve(p), new Promise((r) => setTimeout(() => r(undefined), ms))]);

// 显示名：驱动自己报的优先（测试顶替的驱动、扩展驱动），否则按登记表
const labelFor = (agent, d) => (d && d.label) || labelOf(agent);

/** 一家的驱动；Claude 不看 ctx.agents（能开出它就能管它），别家要这个身份能用。拿不到 null。 */
export function driverOf(ctx, agent) {
  const a = agent || 'claude';
  const d = driverFor(a) || (a === 'claude' ? claudeDriver : null);
  if (!d) return null;
  if (a !== 'claude' && !driverAvailable(ctx, d)) return null;
  return d;
}

// 那一家还有没有这个会话：true / false；没答上来、超时、出错都是 undefined（没有结论，不能当成没了）
async function existsIn(ctx, d, sid) {
  try { return typeof d.exists === 'function' ? await withTimeout(d.exists(ctx, sid), 5000) : undefined; } catch { return undefined; }
}
// exists 的 false 也可能是登记表读坏、项目被移除：那一家还留着它的痕迹就不算删了（清掉的父子关系找不回来）
async function tracesIn(ctx, d, sid) {
  if (typeof d.traces !== 'function') return false;
  try { return (await withTimeout(d.traces(ctx, sid), 5000)) !== false; } catch { return true; }
}
// 会话树里留着、那一家确实没有了的
const goneInTree = async (ctx, d, agent, sid) => inFamily(ctx, sid, agent) && (await existsIn(ctx, d, sid)) === false && !(await tracesIn(ctx, d, sid));

/**
 * 认出要管的会话。caller = { agent, sid, cwd }；to = list_sessions 里的 id / name、parent、call_…、grp_…，或 <agent>:<会话 id>。
 * 返回 { id, agent, title, name, relation } 或 { err }。relation：child / parent / sibling / linked / other（按 <agent>:<id> 点名、和发起方没关系的）。
 */
export async function targetOf(ctx, caller = {}, to) {
  const me = caller.sid;
  const v = String(to ?? '').trim();
  if (!me) return { err: '当前会话还没有 id。' };
  if (!v) return { err: 'to 要给：会话的 id 或 name（list_sessions 里有），或者 <agent>:<会话 id>。' };
  if (MULTICAST_RE.test(v)) return { err: '「…:members」只用于发消息；管会话一次点名一个。' };
  let id = '', agent = '', direct = false;
  if (v === 'parent') {
    const l = familyLink(ctx, me);
    if (!l || !l.parent) return { err: '这个会话不是子会话，没有父会话。' };
    id = l.parent; agent = l.parentAgent || 'claude';
  } else {
    let r = null;
    try { r = resolveTargetEx(ctx, me, v, { agent: caller.agent || 'claude', cwd: caller.cwd !== undefined ? caller.cwd : ctx.cwd || '' }); } catch { r = null; }
    if (r && r.reason) return { err: r.reason };
    if (r && r.sid) { id = r.sid; agent = r.agent || 'claude'; }
    else {
      const dt = directTarget(ctx, me, v);
      if (!dt) return { err: `找不到会话「${clip(v, 80)}」：写 list_sessions 里的 id 或 name，或者 <agent>:<会话 id>（账号下任意会话，会话 id 可用 bridge 操作 sessions.list / sessions.search 查）。` };
      const d = driverOf(ctx, dt.agent);
      if (!d) return { err: `${labelOf(dt.agent)} 没开，管不了它的会话。` };
      const dl = labelFor(dt.agent, d);
      // 已经查不到、却还留在自己会话树里的照样认得：不然就没法把它移出去
      if ((await existsIn(ctx, d, dt.sid)) === false && !inFamily(ctx, dt.sid, dt.agent)) return { err: `${dl} 那边没有会话 ${dt.sid}（或不属于这个账号）。` };
      id = dt.sid; agent = dt.agent; direct = true;
    }
  }
  const l = familyLink(ctx, id);
  let title = l && l.title ? l.title : '';
  if (!title) { try { title = await titleOf(ctx, id, agent); } catch { title = ''; } }
  const rel = relationOf(ctx, me, id);
  return { id, agent, title: title || id.slice(0, 8), name: (l && l.name) || '', relation: direct && rel === 'linked' ? 'other' : rel };
}

// —— 看会话 ——

// 驱动没给 settings 时按 models 拼出模型与档位两项（当前值不知道）
function fallbackSettings(ctx, d) {
  let m = null;
  try { m = typeof d.models === 'function' ? d.models(ctx) : null; } catch { m = null; }
  const out = [];
  if (typeof d.configure !== 'function') return out;
  out.push({ key: 'model', label: '模型', value: undefined, ...(m && Array.isArray(m.models) ? { choices: m.models.map((x) => ({ id: x.id, label: x.label })) } : {}) });
  out.push({ key: 'effort', label: '推理强度', value: undefined, ...(m && Array.isArray(m.efforts) ? { choices: m.efforts.map((x) => ({ id: x.id, label: x.label })) } : {}) });
  return out;
}
async function settingsOf(ctx, d, sid) {
  if (typeof d.settings !== 'function') return fallbackSettings(ctx, d);
  const list = await d.settings(ctx, sid);
  return (Array.isArray(list) ? list : []).filter((s) => s && typeof s.key === 'string' && s.key);
}
/** 驱动实现了的操作：[{ name, desc, irreversible, idle }]（标准名按 ACTIONS 的顺序在前，专有的在后）。 */
export function actionsOf(d) {
  const table = (d && d.actions && typeof d.actions === 'object') ? d.actions : {};
  const norm = (name) => {
    const a = table[name];
    const run = typeof a === 'function' ? a : a && typeof a.run === 'function' ? a.run : null;
    if (!run) return null;
    const o = typeof a === 'object' ? a : {};
    return { name, desc: o.desc || ACTIONS[name] || name, irreversible: o.irreversible === true, idle: o.idle === true, run };
  };
  const std = Object.keys(ACTIONS).map(norm).filter(Boolean);
  const extra = Object.keys(table).filter((n) => !(n in ACTIONS)).map(norm).filter(Boolean);
  return [...std, ...extra];
}

// 有没有只能用户本人答的卡在等；驱动没有这个钩子、没问成都当没有
async function userOnlyWaiting(ctx, d, sid) {
  try { return typeof d.userOnlyPending === 'function' && (await d.userOnlyPending(ctx, sid)) === true; } catch { return false; }
}

/**
 * 一个会话的全貌：{ ok, id, agent, label, title, relation, state, settings, actions, pending, userOnlyPending?, apiHint } / { ok:false, reason }。
 * settings 的形状见 collab/drivers.mjs；actions 不带 run。
 */
export async function describeSession(ctx, agent, sid, { title = '', relation = '' } = {}) {
  agent = agent || 'claude';
  const d = driverOf(ctx, agent);
  const label = labelFor(agent, d);
  if (!d) return { ok: false, code: 'unsupported', target: sid, reason: `${label} 没开，看不了它的会话。` };
  if (await goneInTree(ctx, d, agent, sid)) return { ok: false, code: 'not_found', target: sid, reason: `${label} 中查不到此会话，它仍在会话树中；可用 delete 移出。` };
  let settings = [];
  try { settings = await settingsOf(ctx, d, sid); } catch (e) { settings = []; }
  let pending = [];
  try { pending = typeof d.pending === 'function' ? (await d.pending(ctx, sid)) || [] : []; } catch { pending = []; }
  const own = await userOnlyWaiting(ctx, d, sid);
  let t = title;
  if (!t) { try { t = await titleOf(ctx, sid, agent); } catch { t = ''; } }
  return {
    ok: true, id: sid, agent, label, title: t || sid.slice(0, 8), relation,
    state: stateOf(ctx, sid, agent),
    settings,
    actions: actionsOf(d).map(({ run, ...rest }) => rest),
    pending: Array.isArray(pending) ? pending : [],
    ...(own ? { userOnlyPending: true } : {}),
    apiHint: typeof d.apiHint === 'string' ? d.apiHint : '',
  };
}

// —— 改设置 ——

// 请求 → 要交给驱动的 patch（键 → 值；"default" / null = 回默认）。model / effort 字符串去空白，'' 也当回默认
function patchOf(req) {
  const raw = {};
  const s = req && req.settings && typeof req.settings === 'object' && !Array.isArray(req.settings) ? req.settings : {};
  for (const [k, v] of Object.entries(s)) if (v !== undefined) raw[k] = v;
  for (const k of LEGACY_KEYS) if (req && req[k] !== undefined) raw[k] = req[k];
  if (req && req.model !== undefined) raw.model = req.model;
  if (req && req.effort !== undefined) raw.effort = req.effort;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) continue;
    if (v === null) { out[k] = null; continue; }
    // "default"：模型 / 档位 = 回默认；别的键先留原词，等拿到设置表再定（有的家权限模式里真有一档叫 default）
    if (isDefault(v)) { out[k] = k === 'model' || k === 'effort' ? null : 'default'; continue; }
    if (typeof v === 'string') { const t = v.trim(); out[k] = t ? t.slice(0, 200) : (k === 'model' || k === 'effort' ? null : ''); continue; }
    if (typeof v === 'boolean' || typeof v === 'number') { out[k] = v; continue; }
  }
  return out;
}
const choiceLabel = (s, v) => {
  if (v === null || v === undefined || v === '') return '默认';
  if (typeof v === 'boolean') return v ? '开启' : '关闭';
  const c = Array.isArray(s?.choices) ? s.choices.find((x) => x.id === v) : null;
  return c && c.label && c.label !== v ? `${c.label}（${v}）` : String(v);
};
// 往「更宽」走吗。null = 回默认，按驱动报的 setting.default 算；落到哪一档说不清（没报默认值、不在顺序表里）按放宽算、先问；
// 现在是哪一档说不清时，只有改到最严那一档不用问
function loosening(s, want) {
  if (!s || !Array.isArray(s.loosens) || !s.loosens.length || want === undefined) return false;
  const order = s.loosens;
  const eff = (v) => (v === null || v === undefined ? s.default : v);
  const wi = order.indexOf(eff(want));
  if (wi < 0) return true;
  const ci = order.indexOf(eff(s.value));
  if (ci < 0) return wi > 0;
  return wi > ci;
}
const shownValue = (s, v) => (v === null || v === undefined ? (s.default !== undefined ? `${choiceLabel(s, s.default)}（默认）` : '默认') : choiceLabel(s, v));

/**
 * 改一个会话的设置（不发消息、不重开）。req = { model?, effort?, settings?: { 键: 值 }, ultracode? / speed? / permission_mode? / output_style?（老写法）}。
 * opts = { title, confirm(question, detail) → Promise<bool>, who（发起方的名字，进问句）}。
 * 返回 { ok:true, target, agent, applied: 'live' | 'next', changed: { 键: 值 }, model?, effort?, note } / { ok:false, code, reason }。
 */
export async function configureSession(ctx, agent, sid, req = {}, opts = {}) {
  agent = agent || 'claude';
  const title = opts.title || '';
  const d = driverOf(ctx, agent);
  const label = labelFor(agent, d);
  if (!d || typeof d.configure !== 'function') {
    return { ok: false, code: 'unsupported', target: sid, reason: `${label} 会话${title ? `「${title}」` : ''}的设置这里改不了（${label} 没开，或还不支持）。` };
  }
  const bad = (reason) => ({ ok: false, code: 'bad_args', target: sid, reason });
  const patch = patchOf(req);
  if (!Object.keys(patch).length) return bad('没有要改的：给 model、effort 或 settings 里至少一项（只给 to 是查看它能改什么）。');
  const notes = [];
  // auto:<档>：按那一家的阶梯落成具体模型与档位（没有阶梯 = 模型不动、档位按难度取）
  if (typeof patch.model === 'string' && tierOf(patch.model)) {
    const tier = tierOf(patch.model);
    const au = resolveAutoFor(ctx, agent, { model: patch.model, effort: patch.effort || undefined }, d);
    const mode = au.auto && au.auto.mode;
    if (au.model === undefined) delete patch.model; else patch.model = au.model;
    if (mode !== 'native' && au.effort !== undefined) patch.effort = au.effort;
    if (mode === 'ladder' && au.note) notes.push(String(au.note));
    if (mode === 'default') notes.push(`${label} 没有生效的档位阶梯：auto:${tier} 只${patch.effort ? `把推理强度换成 ${patch.effort}` : '动推理强度'}，模型不动。`);
  }
  // 别家的模型 / 档位写法按那一家的 normalize 认；认不出照实报错（别悄悄什么都不改）。Claude 的由它的 configure 校验
  if (agent !== 'claude' && typeof d.normalize === 'function' && (patch.model || patch.effort)) {
    let n = {};
    try { n = d.normalize(ctx, { model: patch.model || undefined, effort: patch.effort || undefined }) || {}; } catch { n = {}; }
    if (patch.model && !n.model) return bad(`${label} 不认 model「${clip(patch.model, 80)}」（只给 to 调一次 configure_session 看它能选的）。什么都没改。`);
    if (patch.effort && !n.effort) return bad(`${label} 不认 effort「${clip(patch.effort, 40)}」（只给 to 调一次 configure_session 看它能选的）。什么都没改。`);
    if (patch.model) patch.model = n.model;
    if (patch.effort) patch.effort = n.effort;
  }
  if (!Object.keys(patch).length) return bad('没有要改的。');
  // 按驱动报的设置表校验键与取值、判「放宽」。没有设置表的驱动只认模型与档位，别的键丢掉并说一声
  let settings = null;
  if (typeof d.settings === 'function') {
    // 读不到现值就不改：拿不准是不是在放宽，宁可不做
    try { settings = await settingsOf(ctx, d, sid); }
    catch (e) { return { ok: false, code: 'failed', target: sid, reason: `读不到 ${label} 会话现在的设置（${clip((e && e.message) || e, 120)}），什么都没改。` }; }
  } else {
    for (const [k, v] of Object.entries(patch)) if (v === 'default') patch[k] = null;
    const extra = Object.keys(patch).filter((k) => k !== 'model' && k !== 'effort');
    for (const k of extra) delete patch[k];
    if (extra.length) notes.push(`${label} 会话从这里只能改模型和推理强度，${extra.join('、')} 没有改。`);
    if (!Object.keys(patch).length) return bad(`${label} 会话从这里只能改模型和推理强度。`);
  }
  if (settings) {
    const byKey = new Map(settings.map((s) => [s.key, s]));
    for (const [k, v] of Object.entries(patch)) {
      if (v !== 'default') continue;
      const s = byKey.get(k);
      if (!(s && Array.isArray(s.choices) && s.choices.some((c) => c.id === 'default'))) patch[k] = null;
    }
    const unknown = Object.keys(patch).filter((k) => !byKey.has(k));
    if (unknown.length) return bad(`${label} 会话没有这些设置：${unknown.join('、')}。能改的：${settings.map((s) => s.key).join('、') || '（无）'}。什么都没改。`);
    for (const [k, v] of Object.entries(patch)) {
      const s = byKey.get(k);
      if (k === 'model' || k === 'effort' || v === null) continue;   // 模型清单可能不全（自定义模型），交给驱动认
      if (s.type === 'bool' && typeof v !== 'boolean') return bad(`${k} 要写 true 或 false。什么都没改。`);
      if (Array.isArray(s.choices) && s.choices.length && (s.type || 'choice') === 'choice' && !s.choices.some((c) => c.id === v)) {
        return bad(`${k} 没有「${clip(v, 60)}」这一项，可选：${s.choices.map((c) => c.id).join(' / ')}。什么都没改。`);
      }
    }
    const looser = Object.entries(patch).filter(([k, v]) => loosening(byKey.get(k), v));
    if (looser.length) {
      const what = looser.map(([k, v]) => { const s = byKey.get(k); return `${s.label || k}从「${shownValue(s, s.value)}」放宽到「${shownValue(s, v)}」`; }).join('，');
      const q = `${opts.who || 'agent'} 请求把 ${label} 会话「${clip(title || sid.slice(0, 8), 40)}」的${what}，是否允许？`;
      const ok = typeof opts.confirm === 'function' ? await opts.confirm(q, '放宽后它做更多事不再逐次询问') : false;
      if (!ok) return { ok: false, code: 'declined', target: sid, reason: `没有改：${what}要用户在卡上同意，用户没有同意（或没人回答）。在回复里说明想放宽什么、为什么，等用户决定。` };
    }
  }
  let r;
  try { r = await d.configure(ctx, sid, patch); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
  if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'failed', target: sid, reason: (r && r.reason) || `${label} 没答应` };
  if (r.note) notes.push(String(r.note));
  const changed = r.changed && typeof r.changed === 'object' ? r.changed : { ...patch, ...(r.model !== undefined ? { model: r.model } : {}), ...(r.effort !== undefined ? { effort: r.effort } : {}) };
  return {
    ok: true, target: sid, agent,
    applied: r.applied === 'live' ? 'live' : 'next',
    changed,
    ...(changed.model !== undefined ? { model: changed.model } : {}),
    ...(changed.effort !== undefined ? { effort: changed.effort } : {}),
    ...(changed.ultracode !== undefined ? { ultracode: changed.ultracode } : {}),
    ...(changed.speed !== undefined ? { speed: changed.speed } : {}),
    settings: settings || [],
    note: notes.filter(Boolean).join(' '),
  };
}

// —— 停下 ——

/** 停下一个会话正在跑的这一轮（同用户在那里按停止）。返回 { ok:true, target, agent, wasRunning } / { ok:false, reason }。 */
export async function stopSession(ctx, agent, sid, { title = '' } = {}) {
  agent = agent || 'claude';
  const d = driverOf(ctx, agent);
  const label = labelFor(agent, d);
  if (!d || typeof d.stop !== 'function' || (agent !== 'claude' && !(d.caps && d.caps.stop))) {
    return { ok: false, target: sid, reason: `「${title || sid.slice(0, 8)}」是 ${label} 的会话，这里停不了：告诉用户去 ${label} 页里停。` };
  }
  // 先记下此刻挂着哪些后台任务：停下会把它们一起结束，回话里要说清
  let tasks = [];
  try { tasks = d.backgroundTasks?.(ctx, sid) || []; } catch {}
  if (agent === 'claude') cancelAutoResume(ctx.key, sid);   // 排着额度重置、重启、断网后自动继续的，停下就别再自己开跑
  let r;
  try { r = await d.stop(ctx, sid); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
  if (!r || !r.ok) return { ok: false, target: sid, reason: (r && r.reason) || `${label} 没答应` };
  haltInbox(ctx, sid);   // 本来就空闲、正等着被唤醒的也扣住
  const held = _inbox(ctx.key, sid).filter((i) => !i.quiet).length;
  return { ok: true, target: sid, agent, wasRunning: r.wasRunning !== false, ...(tasks.length ? { tasks } : {}), ...(held ? { held } : {}) };
}

// —— 生命周期操作 ——

/**
 * 对一个会话做一个操作。action：'info' 或驱动实现的那几样（标准名见 ACTIONS）。args 按操作给（title / turns / id / decision / answers / feedback …）。
 * opts = { title, relation, confirm, who }。返回：
 *   info → describeSession 的结果；
 *   其余 → { ok:true, target, agent, action, text?, id? } / { ok:false, code, reason, actions? }。
 */
export async function manageSession(ctx, agent, sid, action = 'info', args = {}, opts = {}) {
  agent = agent || 'claude';
  const name = String(action || 'info').trim() || 'info';
  if (name === 'info') return describeSession(ctx, agent, sid, { title: opts.title, relation: opts.relation });
  const d = driverOf(ctx, agent);
  const label = labelFor(agent, d);
  if (!d) return { ok: false, code: 'unsupported', target: sid, reason: `${label} 没开，管不了它的会话。` };
  const list = actionsOf(d);
  const a = list.find((x) => x.name === name);
  if (!a) {
    const can = list.map((x) => x.name);
    return { ok: false, code: 'unsupported', target: sid, actions: can, reason: `${label} 会话不支持「${clip(name, 40)}」。它能做的：info${can.length ? ' / ' + can.join(' / ') : ''}${d.apiHint ? `；别的操作：${d.apiHint}` : ''}。` };
  }
  const title = opts.title || '';
  const who = `${label} 会话「${clip(title || sid.slice(0, 8), 40)}」`;
  const busy = () => (a.idle && stateOf(ctx, sid, agent) === 'working'
    ? { ok: false, code: 'busy', target: sid, reason: `${who}正在跑，「${name}」只能在空闲时做：先 stop_session，或等它这一轮结束。` } : null);
  const b0 = busy();
  if (b0) return b0;
  // 那一家已经没有它、只剩会话树里这一条：没有东西可删，清掉树里的就算做成（不用点头）
  if (name === 'delete' && await goneInTree(ctx, d, agent, sid)) {
    sessionGone(ctx, sid, { agent });
    return { ok: true, target: sid, agent, action: name, text: `${label} 中查不到此会话，已从会话树中移除。` };
  }
  const input = { ...(args && typeof args === 'object' ? args : {}) };
  // 替它答卡：一定要点名是哪一张（不点名的话，等到真答时在等的可能已经换了一张）
  if (name === 'answer' && !String(input.id || '').trim()) {
    let list = [];
    try { list = typeof d.pending === 'function' ? (await d.pending(ctx, sid)) || [] : []; } catch { list = []; }
    if (!list.length) {
      if (await userOnlyWaiting(ctx, d, sid)) return { ok: false, code: USER_ONLY_CODE, target: sid, reason: `${who}：${USER_ONLY_WAITING}` };
      return { ok: false, code: 'not_found', target: sid, reason: `${who}现在没有在等人回答的卡。` };
    }
    return { ok: false, code: 'bad_args', target: sid, reason: `要给 id：${who}在等的卡：${list.map((p) => `${p.id}（${clip(p.title || p.kind || '', 40)}）`).join('、')}。` };
  }
  // 要用户点头的：撤不回的操作；替它把审批答成「以后都允许 / 切到自动模式」（等于放宽它以后的权限）
  const widen = name === 'answer' && /^(always|auto)$/i.test(String(input.decision || '').trim());
  if (a.irreversible || widen) {
    const q = widen
      ? `${opts.who || 'agent'} 请求替 ${who}在审批卡上选「${/^auto$/i.test(String(input.decision).trim()) ? '允许并切到自动模式' : '以后都允许'}」，是否允许？`
      : `${opts.who || 'agent'} 请求${a.desc.replace(/（.*$/, '')} ${who}，是否允许？`;
    const ok = typeof opts.confirm === 'function' ? await opts.confirm(q, widen ? '这会放宽它以后的权限' : '这一步做了就撤不回') : false;
    if (!ok) return { ok: false, code: 'declined', target: sid, reason: widen ? '没有做：把审批答成「以后都允许 / 切到自动模式」会放宽它以后的权限，要用户在卡上同意，用户没有同意（或没人回答）。可以只答 once 或 deny。' : `没有做：「${name}」撤不回，要用户在卡上同意，用户没有同意（或没人回答）。` };
    // 等用户点头那几分钟里它可能又跑起来了
    const b1 = busy();
    if (b1) return b1;
  }
  let r;
  try { r = await a.run(ctx, sid, input); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
  if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'failed', target: sid, reason: (r && r.reason) || `${label} 没答应` };
  // 会话没了：父子表、收件箱、调用台账一并清掉（各家的删除路由不一定都会清）
  if (name === 'delete') { try { sessionGone(ctx, sid, { agent }); } catch {} }
  return { ok: true, target: sid, agent, action: name, ...(r.text ? { text: String(r.text) } : {}), ...(r.id ? { id: String(r.id) } : {}) };
}

// —— 按发起方认目标的包装（会话工具与 dimensio 的 /agent/family/* 用）——

export async function describeFor(ctx, caller, { to } = {}) {
  const t = await targetOf(ctx, caller, to);
  if (t.err) return { ok: false, reason: t.err };
  return describeSession(ctx, t.agent, t.id, { title: t.title, relation: t.relation });
}
export async function configureFor(ctx, caller, req = {}, opts = {}) {
  const t = await targetOf(ctx, caller, req.to);
  if (t.err) return { ok: false, reason: t.err };
  const r = await configureSession(ctx, t.agent, t.id, req, { ...opts, title: t.title });
  return { ...r, title: t.title, name: t.name, relation: t.relation, ...(r.ok ? {} : { agent: t.agent }) };
}
/** 停下之后要让发起方知道的：结束了哪些后台任务、扣住了几条消息（四家的工具文案共用；没有就空串）。 */
export function stopExtras(r) {
  const out = [];
  if (r.tasks?.length) out.push(`一起结束的后台任务 ${r.tasks.length} 项：${r.tasks.slice(0, 5).join('、')}${r.tasks.length > 5 ? ' 等' : ''}。它交给别的程序或队列去跑的活不在此列，要停得另外去停。`);
  if (r.held) out.push(`扣住了还没处理的 ${r.held} 条消息 / 汇报，不会再把它叫醒；下次给它发消息时一起送到。`);
  return out.join('');
}
export async function stopFor(ctx, caller, req = {}) {
  const t = await targetOf(ctx, caller, req.to);
  if (t.err) return { ok: false, reason: t.err };
  const r = await stopSession(ctx, t.agent, t.id, { title: t.title });
  return { ...r, agent: t.agent, title: t.title, name: t.name, relation: t.relation };
}
export async function manageFor(ctx, caller, req = {}, opts = {}) {
  const t = await targetOf(ctx, caller, req.to);
  if (t.err) return { ok: false, reason: t.err };
  const { to, action, ...args } = req;
  const r = await manageSession(ctx, t.agent, t.id, action, args, { ...opts, title: t.title, relation: t.relation });
  return { ...r, agent: t.agent, title: t.title, name: t.name, relation: t.relation };
}

// —— 结果文案（四家共用；refs = 这一家看到的工具名，见 collab/instructions.mjs TOOLS）——

const WHEN_TXT = { live: '在跑时当场生效', next: '下一轮生效', idle: '只在空闲时能改' };
function settingLine(s) {
  const cur = s.value === undefined ? '（现在的值读不到）' : `现在：${choiceLabel(s, s.value)}`;
  const choices = Array.isArray(s.choices) && s.choices.length ? `；可选 ${s.choices.slice(0, 24).map((c) => (c.label && c.label !== c.id ? `${c.id}（${c.label}）` : c.id)).join(' / ')}${s.choices.length > 24 ? ` 等 ${s.choices.length} 项` : ''}` : s.type === 'bool' ? '；true / false' : '';
  const extra = [s.when ? WHEN_TXT[s.when] || '' : '', Array.isArray(s.loosens) && s.loosens.length ? '往宽里改要用户同意' : '', s.note || ''].filter(Boolean).join('，');
  return `- ${s.key}（${s.label || s.key}）${cur}${choices}${extra ? `；${extra}` : ''}`;
}
/** describeSession 的结果 → 给模型看的一段。 */
export function describeText(info, refs = {}) {
  if (!info || !info.ok) return '没看到：' + String((info && info.reason) || '原因不明');
  const cfg = refs.configure || 'configure_session';
  const mng = refs.manage || 'manage_session';
  const arg = refs.manageArg || 'action';   // 合并工具里（Antigravity 的 sessions）manage 自己的 action 叫 op
  const rel = { child: '你开的子会话', parent: '你的父会话', sibling: '同级会话', linked: '有过往来的会话', other: '和你没有往来的会话' }[info.relation] || '';
  const lines = [`${info.label} 会话「${info.title}」（id: ${info.id}${rel ? `，${rel}` : ''}），${STATE_TXT[info.state] || info.state}。`];
  if (info.settings.length) lines.push(`能改的设置（${cfg}：model / effort 直接写，其余写进 settings，"default" = 回默认）：`, ...info.settings.map(settingLine));
  else lines.push('这一家没有能从这里改的设置。');
  const acts = info.actions.map((a) => `${a.name}（${a.desc}${a.irreversible ? '，撤不回，要用户同意' : ''}${a.idle ? '，只在空闲时' : ''}）`);
  lines.push(`能做的操作（${mng} 的 ${arg}）：${acts.length ? acts.join('；') : '除了看信息没有别的'}。停下这一轮用 ${refs.stop || 'stop_session'}。`);
  if (info.pending.length) {
    lines.push(`在等人回答的卡（${mng} ${arg}:"answer" 替它答）：`);
    for (const p of info.pending.slice(0, 10)) lines.push(`- ${p.id}：${p.kind || 'other'}，${clip(p.title || '', 160)}${p.detail ? ` — ${clip(p.detail, 200)}` : ''}${p.answerWith ? `（${p.answerWith}）` : ''}`);
  }
  if (info.userOnlyPending) lines.push(USER_ONLY_WAITING);
  if (info.apiHint) lines.push(`别的操作：${info.apiHint}`);
  return lines.join('\n');
}
/** configureSession 的结果 → 一句话。 */
export function configureText(r, who, refs = {}) {
  if (!r || !r.ok) return '没有改：' + String((r && r.reason) || '原因不明');
  const byKey = new Map((r.settings || []).map((s) => [s.key, s]));
  const parts = Object.entries(r.changed || {}).map(([k, v]) => `${(byKey.get(k) || {}).label || k} ${choiceLabel(byKey.get(k), v)}`);
  const when = r.applied === 'live' ? '它正在跑，这一轮剩下的部分已经按新的跑。' : `它下一轮开跑时生效（被你的 ${refs.send || 'send_message'} 唤醒、或用户在那里发话时）。`;
  return `已把${who}改成：${parts.join('、') || '（原样）'}。${when}${r.note ? ' ' + r.note : ''}`;
}
/** manageSession 的结果（info 以外）→ 一句话。 */
export function manageText(r, who, refs = {}) {
  if (!r || !r.ok) return '没有做：' + String((r && r.reason) || '原因不明');
  if (r.text) return r.text;
  const done = {
    rename: `已给${who}改名。`, archive: `已归档${who}。`, unarchive: `已取消归档${who}。`, delete: `已删除${who}。`,
    compact: `已开始压缩${who}的上下文。`, rewind: `已把${who}的对话往回退。`, answer: `已替${who}回答，它会接着跑。`,
    fork: `已从${who}分叉出新会话${r.id ? `（id: ${r.id}）` : ''}。`,
  }[r.action];
  return done || `已对${who}做了「${r.action}」。`;
}
