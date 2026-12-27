// /agent/family/manage 的执行（routes/family.mjs 鉴权、解析之后交到这里）：dimensio 会话管 bridge 这边的一个会话。
// 和 Claude / Codex / Antigravity 的会话工具调同一个内核（runtime/session-family/manage.mjs）：目标按 targetOf 认，确认、校验、结果文案都在内核，
// 这里只把 harness 的请求翻成内核的调用、把结果连同 dimensio 工具名渲染的 text 带回去（harness/server/session-manage.ts 原样给模型看）。
// 确认：内核要用户点头时调 opts.confirm(question, detail)。这条接口上没有能弹卡的人——请求没带 confirmed:true 就记下问句、答「没同意」，
// 回复里带 confirm:{ question, detail }；harness 在它那边弹卡（tools/ask-first.ts confirmCard），用户同意了带 confirmed:true 重发同一个请求。
import {
  describeFor, configureFor, stopFor, stopExtras, manageFor, targetOf, driverOf, describeText, configureText, manageText,
} from '@bridge/core/runtime/session-family.mjs';
import { labelOf } from '@bridge/core/collab/drivers.mjs';

// dimensio 那边看到的工具名（内核渲染「用哪个工具做」时用）
export const DIMENSIO_REFS = Object.freeze({ configure: 'ConfigureSession', stop: 'StopSession', manage: 'ManageSession' });
const str = (v, n) => String(v ?? '').slice(0, n);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const READ_MAX = 50;
const READ_EACH = 6000;

// 只收形状简单的值：键 [a-z0-9_]、值是字符串 / 布尔 / 数字 / null（"default" 由内核认）
function cleanSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 40)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) continue;
    if (v === null || typeof v === 'boolean' || typeof v === 'number') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 200);
  }
  return out;
}
// 一个问题的回答：字符串、字符串数组，或 { selected:[…], custom }（内核会话工具 manage_session 的写法）
function cleanAnswer(x) {
  if (Array.isArray(x)) return x.slice(0, 20).map((y) => str(y, 2000));
  if (x && typeof x === 'object') {
    return {
      ...(Array.isArray(x.selected) ? { selected: x.selected.slice(0, 20).map((y) => str(y, 2000)) } : {}),
      ...(typeof x.custom === 'string' ? { custom: x.custom.slice(0, 2000) } : {}),
    };
  }
  return str(x, 2000);
}
// 操作的参数：title / turns / id / decision / feedback 是标量，answers 是字符串数组或对象；别的键（驱动的专有操作）照收标量
function cleanArgs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 20)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(k) || k === 'to' || k === 'action') continue;
    if (v === null || typeof v === 'boolean' || typeof v === 'number') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 4000);
    else if (k === 'answers' && Array.isArray(v)) out[k] = v.slice(0, 20).map(cleanAnswer);
    else if (k === 'answers' && typeof v === 'object') out[k] = Object.fromEntries(Object.entries(v).slice(0, 20).map(([q, a]) => [str(q, 300), Array.isArray(a) ? a.slice(0, 20).map((y) => str(y, 2000)) : str(a, 2000)]));
  }
  return out;
}

const whoOf = (r, to) => `${labelOf((r && r.agent) || 'claude')} 会话「${(r && (r.title || r.target)) || to}」`;

function stopText(r, who) {
  if (!r || !r.ok) return '没有停：' + String((r && r.reason) || '原因不明');
  return r.wasRunning
    ? `已停下${who}这一轮。已经改过的东西留在原处；要它接着做，用 SendMessage 给它发消息。${stopExtras(r)}`
    : `${who}现在没在跑，不用停。`;
}

/** 读最近 limit 条消息：{ ok, target, agent, title, relation, running, messages:[{ role, text }] } / { ok:false, reason }。 */
export async function readFor(ctx, caller, to, limit) {
  const t = await targetOf(ctx, caller, to);
  if (t.err) return { ok: false, reason: t.err };
  const d = driverOf(ctx, t.agent);
  if (!d || typeof d.read !== 'function') return { ok: false, agent: t.agent, reason: `${labelOf(t.agent)} 的会话这里读不了。` };
  const n = Math.max(1, Math.min(READ_MAX, Math.floor(Number(limit) || 1)));
  let out = null;
  try { out = await d.read(ctx, t.id, { limit: n }); } catch (e) { return { ok: false, agent: t.agent, reason: `${labelOf(t.agent)} 那边没答：${(e && e.message) || e}` }; }
  const messages = (Array.isArray(out && out.messages) ? out.messages : [])
    .map((m) => ({ role: m && m.role === 'assistant' ? 'assistant' : 'user', text: String((m && m.text) ?? '').trim().slice(0, READ_EACH) }))
    .filter((m) => m.text)
    .slice(-n);
  return { ok: true, target: t.id, agent: t.agent, title: (out && out.title) || t.title, name: t.name, relation: t.relation, running: !!(out && out.running), messages };
}
function readText(r, who) {
  if (!r || !r.ok) return '没读到：' + String((r && r.reason) || '原因不明');
  if (!r.messages.length) return `${who}还没有消息${r.running ? '（它正在跑第一轮）' : ''}。`;
  const head = `${who}最近 ${r.messages.length} 条消息${r.running ? '（它正在跑，最新的可能还没写完）' : ''}：`;
  return [head, ...r.messages.map((m) => `\n[${m.role}]\n${m.text}`)].join('\n');
}

/**
 * 执行一次 /agent/family/manage。b = { from, to, action, args?, settings?, model?, effort?, confirmed?, cwd? }。
 * 回内核的结构化结果加 text；失败 { ok:false, error, text, code?, confirm? }。
 */
export async function manageFromDimensio(ctx, b = {}) {
  const from = str(b.from, 100), to = str(b.to, 200).trim();
  if (!from || !to) return { ok: false, error: '要给 from（发起的 dimensio 会话）和 to（目标会话）', text: '没有做：要给目标会话。' };
  const caller = { agent: 'dimensio', sid: from, cwd: b.cwd ? str(b.cwd, 1000) : '' };
  const action = str(b.action, 40).trim() || 'info';
  let need = null;
  const opts = {
    who: 'dimensio',
    confirm: async (question, detail) => {
      if (b.confirmed === true) return true;
      need = { question: str(question, 500), detail: str(detail, 300) };
      return false;
    },
  };
  let r, text;
  if (action === 'info') {
    r = await describeFor(ctx, caller, { to });
    text = describeText(r, DIMENSIO_REFS);
  } else if (action === 'configure') {
    const req = { to };
    const settings = cleanSettings(b.settings);
    if (settings) req.settings = settings;
    // model / effort：没带 = 不动；null 或 '' = 回到默认；其余是目标那一家自己的写法（auto:<档> 由内核按那一家的阶梯落）
    for (const [k, n] of [['model', 120], ['effort', 20]]) if (has(b, k)) req[k] = b[k] === null || b[k] === '' ? null : str(b[k], n);
    r = await configureFor(ctx, caller, req, opts);
    text = configureText(r, whoOf(r, to));
  } else if (action === 'stop') {
    r = await stopFor(ctx, caller, { to });
    text = stopText(r, whoOf(r, to));
  } else if (action === 'read') {
    const a = b.args && typeof b.args === 'object' ? b.args : {};
    r = await readFor(ctx, caller, to, a.limit);
    text = readText(r, whoOf(r, to));
  } else {
    r = await manageFor(ctx, caller, { ...cleanArgs(b.args), to, action }, opts);
    text = manageText(r, whoOf(r, to), DIMENSIO_REFS);
  }
  if (!r || !r.ok) {
    // 卡在「要用户点头」上：问句交回 harness 去问，这次不算用户拒绝
    if (need && r && r.code === 'declined') return { ...r, ok: false, error: r.reason, confirm: need, text: `要用户同意：${need.question}` };
    return { ...(r || {}), ok: false, error: (r && r.reason) || '没做成', text };
  }
  return { ...r, text };
}
