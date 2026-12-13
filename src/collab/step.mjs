// 在跑表的「最近一步」：各家在自己出事件的热路径上记一笔（工具摘要 / 思考中 / 生成回复 / 在等）。
//
// 热路径纪律：这里只做 O(1) 的赋值，不 import 任何重模块；推送由协作内核（presence.mjs）登记的通知函数去抖限频。
// 记在 gen.collabStep 上（{ kind, text, at, act?, obj? }），驱动的 live(ctx) 原样带出。
// 同一类的「思考中」「生成回复」只在换类时记（流式增量一秒几十次，不必每次都动）；工具每次都记（摘要不同）。
// 任何异常都吞掉：在跑表出错绝不影响一轮对话。
//
// 结构化的活动（前端落地方案 S2）：recordStep 的第 5 个参数 meta = { act, obj }（可省；四家共用这一个形状）：
//   act ∈ STEP_ACTS：shell 运行命令 / edit 改文件 / read 读文件或网页 / search 检索 / view 看图或看屏幕 / plan 规划（待办、计划）/ other 别的工具
//   obj = 活动的对象：命令原文 / 文件名 / 检索词 / 网址（不带动词，≤120 字，空白压成一个空格）；没有就省
// act 认不出的按 other；meta 不给（或 act、obj 都没有）就不带这两个字段——前端据此回落到按 text 前缀粗分。
// text 仍照旧（「<工具名>：<摘要>」之类的一句），老前端只读它。

export const STEP_KINDS = new Set(['think', 'tool', 'write', 'wait']);
export const STEP_ACTS = new Set(['shell', 'edit', 'read', 'search', 'view', 'plan', 'other']);
const STEP_TEXT = { think: '思考中', write: '生成回复', wait: '在等' };
const MAX_TEXT = 120;
const MAX_OBJ = 120;

/** meta → { act?, obj? }（规整：act 认不出按 other、obj 压空白截 120 字）；什么都没有回 null。presence.mjs normRun 也用它。 */
export function stepMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  let obj = meta.obj == null ? '' : String(meta.obj).replace(/\s+/g, ' ').trim();
  if (obj.length > MAX_OBJ) obj = obj.slice(0, MAX_OBJ - 1) + '…';
  const hasAct = meta.act != null && meta.act !== '';
  if (!hasAct && !obj) return null;
  return { act: hasAct && STEP_ACTS.has(meta.act) ? meta.act : 'other', ...(obj ? { obj } : {}) };
}

// 会话协作工具的 to（发给谁 / 看谁）当活动的对象显示：只留派生时起的名字（[a-z0-9-]，≤ 24 字）。
// parent、会话 id（整个或开头一截）、调用号、grp_…、<agent>:<id> 是内部写法，界面上不显示——回 ''，那一行就只写这一类活动的名称。
// 占位名 s-<会话 id 开头 6 位>（标题里取不出名字时内核给的，session-family/links.mjs uniqueName）看着和 id 一样，也不显示。
// Claude、Antigravity、Codex 的活动映射共用；dimensio 的 harness 自带一份同样的（harness/server/bridge-collab.ts）。
const TARGET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const TARGET_ID_LIKE_RE = /^(?:s-[0-9a-f]{6}(?:-\d+)?|[0-9a-f]{8}[0-9a-f-]*)$/;
export function targetObj(to) {
  const s = typeof to === 'string' ? to.trim() : '';
  return s && s !== 'parent' && TARGET_NAME_RE.test(s) && !TARGET_ID_LIKE_RE.test(s) ? s : '';
}

let notify = null;   // (key) => void，presence.mjs 登记

/** 协作内核登记「某账号的 step 变了」的通知函数（每账号每秒最多推一次由它管）。 */
export function setStepNotifier(fn) { notify = typeof fn === 'function' ? fn : null; }

/**
 * 记一步。key = 这一轮所属身份的 ctx.key（不是 gen 表的键）；text 可省，按类给默认说法；
 * meta = { act, obj }（可省，见文件头）。
 */
export function recordStep(gen, kind, text, key, meta) {
  try {
    if (!gen || !STEP_KINDS.has(kind)) return;
    const prev = gen.collabStep;
    const m = meta ? stepMeta(meta) : null;
    if (prev && prev.kind === kind && kind !== 'tool' && !text && !m) return;
    let t = text == null || text === '' ? STEP_TEXT[kind] || '' : String(text);
    if (t.length > MAX_TEXT) t = t.slice(0, MAX_TEXT - 1) + '…';
    if (prev && prev.kind === kind && prev.text === t && (prev.act || '') === (m?.act || '') && (prev.obj || '') === (m?.obj || '')) return;
    gen.collabStep = { kind, text: t, at: Date.now(), ...(m || {}) };
    if (notify && key) notify(key);
  } catch {}
}

/** 不改 step、只说一声「这个账号的在跑表可能变了」（Claude 一轮转入后台悬停之类没有总线事件的变化）。 */
export function pokeCollab(key) {
  try { if (notify && key) notify(key); } catch {}
}
