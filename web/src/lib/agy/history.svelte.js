// 会话历史的分页：打开时只取最近一页，更早的按需往前翻。
// 这里管「已加载到哪一条」、尾页落地、往前翻页，以及屏幕内容对应的服务端指纹；对话本身仍在 store.svelte.js 的 agy.messages 里。

import { t, tr } from '../i18n.js';
import { agyApi, AGY_PAGE_SIZE } from './api.js';
import { normalizeHistoryMessages } from './logic.js';
import { agyMessagesSignature, mergeTail } from './history-logic.js';

export const agyHistory = $state({
  sid: '',
  start: 0,        // 已加载的第一条在整条会话里的下标；0 = 全在这里了
  total: 0,
  headKey: '',     // start 那条的身份，往前翻页时交给服务端核对
  loading: false,
  error: '',
  showFrom: null,  // 跳转到更早的一条时，对话区至少要从哪个下标画起
});

// 没载入那一段的活动概要（用过工具的消息，不含正文与输出），给活动面板用；要用时才取
export const agyOutline = $state({ loading: false, error: '' });
let olderSteps = $state.raw([]);
let outlineAsk = null;   // 最近一次取的是 [0, before)；换成新对象即作废在途的那次
function dropOutline() {
  outlineAsk = null;
  Object.assign(agyOutline, { loading: false, error: '' });
}

// 由 store 注入，免得两个模块互相引用
let agy = null;
let refetchTail = async () => {};
export function bindAgyHistory(deps) {
  agy = deps.agy;
  refetchTail = deps.refetchTail;
}

// 换会话、清空对话时加一：在途的那一页回来后作废
let viewId = 0;
let inflight = null;

export function resetAgyHistory() {
  viewId++;
  inflight = null;
  dropOutline();
  olderSteps = [];
  Object.assign(agyHistory, { sid: '', start: 0, total: 0, headKey: '', loading: false, error: '', showFrom: null });
}

// 屏幕上这份对话对应服务端的哪个指纹（fp）：对账时带上，没变服务端只回几十字节。
// 连同当时的消息签名一起记——之后屏幕内容变过（跑了一轮、插了话），这份指纹就不作数，对账时拿全量来比。
// 不能用本机缓存里的 fp：侧栏空闲预取会悄悄把缓存更到最新，屏幕却还是旧的。
let viewFp = { sid: '', fp: '', sig: '' };
export function noteViewFp(sid, fp) {
  viewFp = { sid: sid || '', fp: fp || '', sig: fp ? agyMessagesSignature(agy.messages) : '' };
}
export function currentViewFp(sid) {
  if (!viewFp.fp || viewFp.sid !== sid) return '';
  return viewFp.sig === agyMessagesSignature(agy.messages) ? viewFp.fp : '';
}

/**
 * 详情（或本机缓存里的那份）落到屏幕上：先与已翻出来的更早消息合并，再和现有内容比签名，相同就不换数组。
 *   replace = 不比签名直接换；alone = 不合并，只用这一页
 * 旧服务端不带 start / total：整条会话都在 messages 里。
 */
export function landAgyHistory(sid, detail, { replace = false, alone = false } = {}) {
  const start = Number.isInteger(detail.start) ? detail.start : 0;
  const tail = normalizeHistoryMessages(detail.messages || [], sid, start);
  const list = agyHistory.sid === sid && !alone ? mergeTail(agy.messages, tail, start) : tail;
  const kept = list.length > tail.length;
  if (replace || agyMessagesSignature(list) !== agyMessagesSignature(agy.messages)) agy.messages = list;
  else list.forEach((m, k) => { agy.messages[k].hi = m.hi; });
  // 起点换了一条：更早那段可能也变过，概要重取；取回之前先用着旧的
  if (!kept && (start !== agyHistory.start || (detail.headKey || '') !== agyHistory.headKey)) dropOutline();
  Object.assign(agyHistory, {
    sid,
    start: kept ? list[0].hi : start,
    total: Number.isInteger(detail.total) ? detail.total : start + tail.length,
    headKey: kept ? agyHistory.headKey : (detail.headKey || ''),
    error: '',
  });
}

async function fetchOlder(sid, again) {
  const { start, headKey } = agyHistory;
  if (agyHistory.sid !== sid || start <= 0) return again;   // 重取尾页后发现已经是整条会话，也算加载到了
  const my = viewId;
  // 只认会话与起点：翻页途中发消息、跑完一轮都不改变更早的内容，不该作废
  const current = () => my === viewId && agy.sessionId === sid && agyHistory.start === start && agyHistory.headKey === headKey;
  try {
    const page = await agyApi.sessionPage({ id: sid, cwd: agy.cwd || '', before: start, limit: AGY_PAGE_SIZE, at: headKey });
    if (!current()) return false;
    const older = normalizeHistoryMessages(page?.messages || [], sid, page?.start);
    if (!older.length || page.start + older.length !== start) throw new Error(t('加载更早的消息失败'));
    const fp = currentViewFp(sid);
    agy.messages = [...older, ...agy.messages];
    Object.assign(agyHistory, { start: page.start, total: page.total, headKey: page.headKey });
    if (fp) noteViewFp(sid, fp);
    return true;
  } catch (err) {
    if (!current()) return false;
    // 服务端的内容变过，手里这些的下标已经不作数。在跑时屏幕上有还没定稿的一轮，不能整列换掉，留给收尾时的对账
    if (err?.body?.code === 'history_changed' && !again && !agy.busy) {
      await refetchTail(sid);
      return my === viewId && agy.sessionId === sid ? fetchOlder(sid, true) : false;
    }
    agyHistory.error = tr(err?.body?.error || err?.message) || t('加载更早的消息失败');
    return false;
  }
}

/** 往前翻一页，接在已加载内容的前面。回是否翻到了内容。 */
export function loadOlderAgyMessages() {
  if (inflight) return inflight;
  if (!agy.sessionId || agyHistory.sid !== agy.sessionId || agyHistory.start <= 0) return Promise.resolve(false);
  const my = viewId;
  agyHistory.loading = true;
  agyHistory.error = '';
  inflight = fetchOlder(agy.sessionId, false).finally(() => {
    if (my !== viewId) return;
    inflight = null;
    agyHistory.loading = false;
  });
  return inflight;
}

/** 一直翻到绝对下标 index 那条已在列表里。 */
export async function loadAgyMessagesUntil(index) {
  while (agyHistory.start > index) if (!(await loadOlderAgyMessages())) return false;
  return true;
}

/** 取回一个工具被截掉的原文，就地换上。失败抛错。 */
export async function loadAgyToolFull(msg, tool) {
  const res = await agyApi.sessionTool({ id: agy.sessionId, cwd: agy.cwd || '', toolCallId: tool.toolCallId, ...(Number.isInteger(msg?.hi) ? { i: msg.hi } : {}) });
  const full = res.tool;
  if (full.args) tool.args = full.args;
  tool.output = full.output;
  tool.diffs = full.diffs;
  if (full.command) tool.command = full.command;
  delete tool.clipped;
  tool.whole = true;              // 界面据此不再按「默认只画前几百行」折叠
  tool.partial = !!res.partial;   // 特别长的服务端也只给一部分
  return res;
}

/** 没载入那一段的活动概要，形状同对话消息。往前翻页后已载入的部分自动让位。 */
export function agyOlderSteps() {
  return olderSteps.filter((m) => m.hi < agyHistory.start);
}

/** 取没载入那一段的活动概要；已经取过的不重复取，失败后不自动重试（again = 手动重试）。在 $effect 里调，起点变了会再查一次。 */
export async function ensureAgyOutline(again = false) {
  const { sid, start, headKey } = agyHistory;
  if (!sid || sid !== agy.sessionId || start <= 0) return;
  if (!again && outlineAsk && outlineAsk.before >= start) return outlineAsk.done;
  const ask = { before: start, headKey };
  outlineAsk = ask;
  Object.assign(agyOutline, { loading: true, error: '' });
  ask.done = agyApi.sessionOutline({ id: sid, cwd: agy.cwd || '', before: start }).then((res) => {
    if (outlineAsk !== ask) return;
    olderSteps = (res?.messages || []).flatMap((m) => normalizeHistoryMessages([m], sid, m.i));
  }, (err) => {
    if (outlineAsk !== ask) return;
    // 旧服务端没有这个接口（404 且不带 code）：只列已载入的
    if (err?.status === 404 && !err?.body?.code) return;
    agyOutline.error = tr(err?.body?.error || err?.message) || t('加载更早的活动失败');
  }).finally(() => { if (outlineAsk === ask) agyOutline.loading = false; });
  return ask.done;
}
