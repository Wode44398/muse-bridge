// 连接器的「在 bridge 里批准」：两类请求共用一张台账（只存内存，按身份 key 隔离）。
//   login：授权页上没有 bridge 登录态时，请用户到已登录的 bridge 里确认这次连接。用户要在 bridge 里输入授权页上显示的 6 位数字——
//          只是点「允许」的话，别人发起的授权（钓鱼链接）推到用户手机上，一个顺手就把电脑交出去了；要输入数字，就只有正看着那一页的人批得了。
//   tool： 会改东西的工具调用（跑命令、写文件、动桌面……）先在 bridge 里点允许才执行；可以选「一段时间内同类都允许」，免得多步任务次次点。
// 下行两路：账号总线 {type:'connector.pending'}（在线的界面重拉列表、弹卡），notices（手机后台服务弹系统通知，App 在前台时由卡片自己提示）。

import { randomBytes, randomInt } from 'node:crypto';
import { busPublish } from '../runtime/bus.mjs';
import { postNotice } from '../runtime/notices.mjs';

export const LOGIN_TTL_MS = 10 * 60 * 1000;
export const TOOL_WAIT_MS = 110 * 1000;
const MAX_PENDING_PER_OWNER = 20;
const MAX_LOGIN_PER_OWNER = 3;
const MAX_CODE_TRIES = 5;

const items = new Map();      // id → item
const windows = new Map();    // `${grantId}|${key}` → until（「一段时间内同类都允许」）
const waiters = new Map();    // id → Set<resolve>

const newId = () => randomBytes(9).toString('base64url');
const now = () => Date.now();

function publish(owner) { try { busPublish(owner, { type: 'connector.pending' }); } catch {} }
function notice(owner, title, body) {
  try { postNotice(owner, { kind: 'permission', sub: 'connector', sessionId: null, title, body }); } catch {}
}

function sweep(t = now()) {
  for (const [id, it] of items) {
    if (it.status === 'pending' && it.expiresAt <= t) settle(it, 'expired');
    if (it.status !== 'pending' && t - (it.settledAt || 0) > 10 * 60 * 1000) items.delete(id);
  }
  for (const [k, until] of windows) if (until <= t) windows.delete(k);
}

function settle(it, status, decision = null) {
  if (it.status !== 'pending') return false;
  it.status = status;
  it.settledAt = now();
  if (decision) it.decision = decision;
  for (const r of waiters.get(it.id) || []) { try { r(status); } catch {} }
  waiters.delete(it.id);
  publish(it.owner);
  return true;
}

// 给界面的样子：不带 login 的 6 位数字
export function publicItem(it) {
  const base = { id: it.id, kind: it.kind, status: it.status, createdAt: it.createdAt, expiresAt: it.expiresAt };
  if (it.kind === 'login') {
    return { ...base, client: { ...it.client }, scopes: [...it.scopes], fullAllowed: !!it.fullAllowed, triesLeft: Math.max(0, MAX_CODE_TRIES - (it.tries || 0)) };
  }
  return { ...base, grantId: it.grantId, client: it.client, tool: it.tool, title: it.title, summary: it.summary, detail: it.detail || '', windowMin: it.windowMin || 0, windowKey: it.windowKey || '' };
}

export function pendingFor(owner) {
  sweep();
  return [...items.values()].filter((it) => it.owner === owner && it.status === 'pending').sort((a, b) => a.createdAt - b.createdAt).map(publicItem);
}
export function getItem(id) { sweep(); return items.get(String(id || '')) || null; }

// ── login ──────────────────────────────────────────────────────────────────
/**
 * 授权页发起「在 bridge 里确认」。返回 { item, code }（code = 授权页上显示、用户要在 bridge 里输入的 6 位数字）。
 * client：{ name, host, verified, manual, bind, redirectHost, loopbackOnly }（manual = 用户手动登记的客户端，bind = 允许后固定跳回地址）；scopes：客户端请求的范围；fullAllowed：这个身份能不能给完全访问。
 */
export function askLogin({ owner, client, scopes, fullAllowed }) {
  sweep();
  const mine = [...items.values()].filter((x) => x.owner === owner && x.kind === 'login' && x.status === 'pending');
  if (mine.length >= MAX_LOGIN_PER_OWNER) {
    const e = new Error('这个账号已有好几条待确认的连接请求，先在 bridge 里处理掉再试'); e.status = 429; throw e;
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const it = {
    id: newId(), kind: 'login', owner, status: 'pending', createdAt: now(), expiresAt: now() + LOGIN_TTL_MS,
    client: {
      name: client.name || '', host: client.host || '', verified: !!client.verified, manual: !!client.manual, bind: !!client.bind,
      redirectHost: client.redirectHost || '', loopbackOnly: !!client.loopbackOnly,
    },
    scopes: (scopes || []).slice(0, 4), fullAllowed: !!fullAllowed, code, tries: 0,
  };
  items.set(it.id, it);
  publish(owner);
  notice(owner, 'Bridge 连接器', `${it.client.host || it.client.name || '一个客户端'}请求连接你的 bridge，在 bridge 里输入授权页上的 6 位数字确认`);
  return { item: it, code };
}

// ── tool ───────────────────────────────────────────────────────────────────
/** 这类调用在不在「一段时间内都允许」的窗口里。 */
export function windowOpen(grantId, key) {
  const until = windows.get(`${grantId}|${key}`);
  return !!until && until > now();
}

/**
 * 高危工具调用先在 bridge 里批。resolve 'allow' | 'deny' | 'expired' | 'cancelled'（signal 中止 = 对方断开或这一调用被取消）。
 * key = 「同类」的口径（工具名，bridge 操作再带操作名）；windowMin = 批准卡上「一段时间内同类都允许」给几分钟（0 = 不给）。
 */
export function askTool({ owner, grantId, client, tool, key, title, summary, detail = '', windowMin = 0, signal = null, timeoutMs = TOOL_WAIT_MS }) {
  sweep();
  if (windowOpen(grantId, key)) return Promise.resolve('allow');
  const mine = [...items.values()].filter((x) => x.owner === owner && x.status === 'pending');
  if (mine.length >= MAX_PENDING_PER_OWNER) return Promise.resolve('deny');
  const it = {
    id: newId(), kind: 'tool', owner, status: 'pending', createdAt: now(), expiresAt: now() + timeoutMs,
    grantId, client: String(client || '').slice(0, 120), tool, windowKey: key, title: String(title || tool).slice(0, 120),
    summary: String(summary || '').slice(0, 600), detail: String(detail || '').slice(0, 4000), windowMin: Math.max(0, Number(windowMin) || 0),
  };
  items.set(it.id, it);
  return new Promise((resolve) => {
    let timer = null;
    const done = (st) => { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); resolve(st === 'allowed' ? 'allow' : st === 'denied' ? 'deny' : st); };
    const onAbort = () => settle(it, 'cancelled');
    if (!waiters.has(it.id)) waiters.set(it.id, new Set());
    waiters.get(it.id).add(done);
    timer = setTimeout(() => settle(it, 'expired'), timeoutMs);
    timer.unref?.();
    if (signal) { if (signal.aborted) { settle(it, 'cancelled'); return; } signal.addEventListener('abort', onAbort, { once: true }); }
    publish(owner);
    notice(owner, it.client || 'Bridge 连接器', `${it.title}：${it.summary}`.slice(0, 200));
  });
}

// ── 裁决 ───────────────────────────────────────────────────────────────────
/**
 * 用户在 bridge 里处理一条。owner = 处理人的身份 key（只能处理自己名下的）。
 *   login：allow 时要带 code（授权页上的 6 位数字），可带 full（给不给完全访问，fullAllowed 才认）
 *   tool： allow 时可带 window:true（这段时间内同类都允许）
 * 返回 { ok:true, item } 或 { ok:false, error, status }。
 */
export function decide(owner, id, { allow = false, code = '', full = false, window = false } = {}) {
  sweep();
  const it = items.get(String(id || ''));
  if (!it || it.owner !== owner) return { ok: false, status: 404, error: '未找到该请求，或该请求已处理' };
  if (it.status !== 'pending') return { ok: false, status: 409, error: it.status === 'expired' ? '该请求已过期' : '该请求已处理' };
  if (!allow) { settle(it, 'denied', { at: now() }); return { ok: true, item: publicItem(it) }; }
  if (it.kind === 'login') {
    if (String(code || '').trim() !== it.code) {
      it.tries = (it.tries || 0) + 1;
      if (it.tries >= MAX_CODE_TRIES) { settle(it, 'denied', { at: now(), why: 'code' }); return { ok: false, status: 403, error: '输入错误次数过多，本次连接请求已失效。请返回授权页重新开始。' }; }
      publish(owner);
      return { ok: false, status: 403, error: `数字错误，还可尝试 ${MAX_CODE_TRIES - it.tries} 次。请输入授权页上显示的 6 位数字。` };
    }
    settle(it, 'allowed', { at: now(), full: !!full && it.fullAllowed && it.scopes.includes('full') });
    return { ok: true, item: publicItem(it) };
  }
  if (window && it.windowMin > 0) windows.set(`${it.grantId}|${it.windowKey}`, now() + it.windowMin * 60 * 1000);
  settle(it, 'allowed', { at: now(), window: !!window && it.windowMin > 0 });
  return { ok: true, item: publicItem(it) };
}

/** 授权页放弃等待（用户关了页 / 点了取消）。 */
export function cancelItem(id) {
  const it = items.get(String(id || ''));
  if (it) settle(it, 'cancelled');
}
/** 撤掉某条授权「一段时间内都允许」的窗口（吊销授权时）。 */
export function closeWindowsOf(grantId) {
  for (const k of windows.keys()) if (k.startsWith(grantId + '|')) windows.delete(k);
}
/** 某条授权现在开着的窗口：[{ key, until }]（设置页显示）。 */
export function windowsOf(grantId) {
  const t = now();
  return [...windows.entries()].filter(([k, u]) => k.startsWith(grantId + '|') && u > t).map(([k, u]) => ({ key: k.slice(grantId.length + 1), until: u }));
}

export function _resetApprovalsForTest() { items.clear(); windows.clear(); waiters.clear(); }
