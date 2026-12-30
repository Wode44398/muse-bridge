// 号池加号 / 重新登录 / 删号。
// ChatGPT 号走设备码（手机上也能完成）：bridge 起一个新 home 的进程 → account/login/start {type:'chatgptDeviceCode'}
// → 用户在任意浏览器打开 verificationUrl 输入 userCode → 推 account/login/completed。用户得先在 ChatGPT「设置 › 安全」里打开设备码登录。
// 同一进程第二次发起会顶掉第一次，所以每个号同一时刻只许一个流程。设备码没有过期字段，本地按 15 分钟算，到点取消。

import { randomUUID } from 'node:crypto';
import {
  LOCAL_ID, PLACEHOLDER_LABEL, adminLabel, getAccount, listAccounts, newAccountId, upsertAccount, noteAccountInfo, removeAccount, updateAccount,
} from './accounts.mjs';
import { createHome, homeOf, stashRollouts, removeHome } from './homes.mjs';
import { ensureHost, hostOf, dropHost, onAccountEvent, refreshAccountInfo } from './hosts.mjs';
import { clearCooldown } from './limits.mjs';

const FLOW_TTL_MS = 15 * 60_000;
const flows = new Map();       // flowId -> flow
const byAccount = new Map();   // accountId -> flowId
const listeners = new Set();

/** 登录流程状态变了：fn(publicFlow)。 */
export function onLoginChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

const err = (status, message, code) => Object.assign(new Error(message), { status, code });

export function publicFlow(f) {
  if (!f) return null;
  return {
    flowId: f.flowId, accountId: f.accountId, kind: f.kind, isNew: f.isNew, state: f.state,
    verificationUrl: f.verificationUrl || null, userCode: f.userCode || null,
    startedAt: f.startedAt, expiresAt: f.expiresAt, error: f.error || null,
  };
}
const emit = (f) => { const p = publicFlow(f); for (const fn of listeners) { try { fn(p); } catch {} } };

export function loginStatus(flowId) { return publicFlow(flows.get(flowId)); }
export function activeFlows() { return [...flows.values()].filter((f) => f.state === 'pending').map(publicFlow); }

onAccountEvent((id, method, params) => {
  if (method !== 'account/login/completed') return;
  const flow = flows.get(byAccount.get(id));
  if (!flow || flow.state !== 'pending') return;
  if (params.loginId && flow.loginId && params.loginId !== flow.loginId) return;
  // 我们自己取消 / 过期时，Codex 回的是「Login was not completed」：按取消 / 过期收，不显示成失败
  finish(flow, params.success === true, flow.cancelling || params.error || '').catch(() => {});
});

async function discardNew(flow) {
  if (!flow.isNew) return;
  const home = homeOf(getAccount(flow.accountId) || flow.accountId);
  try { await dropHost(flow.accountId, { force: true, forGood: true }); } catch {}
  removeAccount(flow.accountId);
  try { removeHome(home); } catch {}
}

async function finish(flow, success, error) {
  if (flow.state !== 'pending') return;
  // 成功分支要等账号信息：这段时间里状态先离开 pending，免得取消插进来删号、随后又登记出一条没有 home 的账号
  flow.state = 'finishing';
  clearTimeout(flow.timer);
  if (!success) {
    flow.state = error === 'cancelled' ? 'cancelled' : (error === 'expired' ? 'expired' : 'failed');
    flow.error = error && !['cancelled', 'expired'].includes(error) ? String(error).slice(0, 300) : null;
    await discardNew(flow);
    byAccount.delete(flow.accountId);
    emit(flow);
    return;
  }
  let info = null;
  try { info = await refreshAccountInfo(flow.accountId); } catch {}
  const dup = info?.chatgptAccountId
    ? listAccounts().find((a) => a.id !== flow.accountId && a.chatgptAccountId && a.chatgptAccountId === info.chatgptAccountId)
    : null;
  if (dup && flow.isNew) {
    // 同一个 ChatGPT 账号已在池里：新 home 登出并丢弃（不留两份凭据）
    try { await hostOf(flow.accountId)?.request('account/logout', {}, 15_000); } catch {}
    flow.state = 'duplicate';
    flow.error = `这个账号已在号池里（${adminLabel(dup)}）`;
    await discardNew(flow);
    byAccount.delete(flow.accountId);
    emit(flow);
    return;
  }
  upsertAccount({ id: flow.accountId, pending: false });
  noteAccountInfo(flow.accountId, { lastLoginAt: Date.now() });
  clearCooldown(flow.accountId);
  hostOf(flow.accountId)?.resetBackoff?.();
  flow.state = 'done';
  byAccount.delete(flow.accountId);
  emit(flow);
}

/**
 * 发起设备码登录。accountId 不给 = 加一个新号；给 = 在那个号自己的进程上重新登录。
 * @returns {Promise<object>} publicFlow
 */
export async function startDeviceLogin({ accountId = null, label = '' } = {}) {
  let id = accountId;
  let isNew = false;
  if (id) {
    const a = getAccount(id);
    if (!a) throw err(404, '账号不存在');
    if (a.kind === 'apikey') throw err(400, 'API key 账号不能用设备码登录');
  } else {
    id = newAccountId();
    isNew = true;
    const home = createHome(id, { kind: 'chatgpt' });
    upsertAccount({ id, label: String(label || '').trim().slice(0, 40) || PLACEHOLDER_LABEL, kind: 'chatgpt', home, pending: true });
  }
  if (byAccount.has(id)) throw err(409, '这个账号已有一个登录流程在进行', 'busy');
  const flow = { flowId: randomUUID(), accountId: id, kind: 'chatgpt', isNew, state: 'pending', startedAt: Date.now(), expiresAt: Date.now() + FLOW_TTL_MS };
  byAccount.set(id, flow.flowId);
  flows.set(flow.flowId, flow);
  try {
    const server = await ensureHost(id);
    const r = await server.request('account/login/start', { type: 'chatgptDeviceCode' }, 30_000);
    flow.loginId = r?.loginId || null;
    flow.verificationUrl = r?.verificationUrl || null;
    flow.userCode = r?.userCode || null;
    if (!flow.userCode) throw new Error('Codex 没有返回验证码');
  } catch (e) {
    flow.state = 'failed';
    flow.error = String(e?.message || e).slice(0, 300);
    await discardNew(flow);
    byAccount.delete(id);
    emit(flow);
    throw err(502, '发起登录失败：' + flow.error);
  }
  flow.timer = setTimeout(() => { cancelLogin(flow.flowId, 'expired').catch(() => {}); }, FLOW_TTL_MS);
  flow.timer.unref?.();
  pruneFlows();
  emit(flow);
  return publicFlow(flow);
}

export async function cancelLogin(flowId, why = 'cancelled') {
  const flow = flows.get(flowId);
  if (!flow) throw err(404, '没有这个登录流程');
  if (flow.state !== 'pending') return publicFlow(flow);
  flow.cancelling = why;
  if (flow.loginId) {
    try { await hostOf(flow.accountId)?.request('account/login/cancel', { loginId: flow.loginId }, 10_000); } catch {}
  }
  await finish(flow, false, why);
  return publicFlow(flow);
}

// 结束了的流程留一会儿给前端查结果，然后丢掉
function pruneFlows(now = Date.now()) {
  for (const [k, f] of flows) if (f.state !== 'pending' && now - f.startedAt > FLOW_TTL_MS * 2) flows.delete(k);
}

/** 校验 OpenAI API key（走 bridge 的出站代理：全局 fetch 已装好代理出口）。 */
export async function checkApiKey(apiKey, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl('https://api.openai.com/v1/models', { headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(15_000) });
  if (r.status === 401 || r.status === 403) throw err(400, 'API key 无效或没有权限');
  if (!r.ok) throw err(502, `校验 API key 失败（HTTP ${r.status}）`);
  return true;
}

/** 加一个 API key 号。key 只交给那个号的 app-server（写进它自己 home 的 auth.json），bridge 不存。 */
export async function addApiKeyAccount({ apiKey, label = '' } = {}, { fetchImpl } = {}) {
  const key = String(apiKey || '').trim();
  if (!/^sk-[\w-]{10,}$/.test(key)) throw err(400, 'API key 格式不对');
  await checkApiKey(key, { fetchImpl });
  const id = newAccountId();
  const home = createHome(id);
  upsertAccount({ id, label: String(label || '').trim().slice(0, 40) || 'API key', kind: 'apikey', home, pending: true });
  try {
    const server = await ensureHost(id);
    await server.request('account/login/start', { type: 'apiKey', apiKey: key }, 30_000);
    upsertAccount({ id, pending: false });
    noteAccountInfo(id, { lastLoginAt: Date.now(), authMode: 'apikey' });
    return getAccount(id);
  } catch (e) {
    try { await dropHost(id, { force: true, forGood: true }); } catch {}
    removeAccount(id);
    try { removeHome(home); } catch {}
    throw err(502, '登录失败：' + String(e?.message || e).slice(0, 300));
  }
}

/** 删号：登出（吊销令牌）→ 停进程 → 会话记录挪去 orphans → 删 home → 出注册表。本机账号不能删。 */
export async function deleteAccount(id) {
  if (id === LOCAL_ID) throw err(400, '本机账号不能删除（会把 Codex 桌面版一起登出），可以停用或取消共享');
  const a = getAccount(id);
  if (!a) throw err(404, '账号不存在');
  const pendingFlow = flows.get(byAccount.get(id));
  if (pendingFlow) { try { await cancelLogin(pendingFlow.flowId); } catch {} }
  const server = hostOf(id);
  if (server && (server.turns.size || server.holds?.size || server.serverRequests.size)) throw err(409, '这个账号还有任务在跑，先停掉再删');
  // 先停用：登出那十几秒里别再有新轮选到它（删 home 时它若还在跑，会话记录写到一半就没了）
  const wasDisabled = !!a.disabled;
  updateAccount(id, { disabled: true });
  try { await (await ensureHost(id)).request('account/logout', {}, 15_000); } catch {}
  if (!(await dropHost(id, { force: false, forGood: true }))) {
    if (!wasDisabled) updateAccount(id, { disabled: false });
    throw err(409, '这个账号还有任务在跑，先停掉再删');
  }
  const home = homeOf(a);
  let orphan = null;
  try { orphan = stashRollouts(id, home); } catch {}
  try { removeHome(home); } catch {}
  removeAccount(id);
  return { ok: true, orphan };
}

/** 启动时：上次登录到一半（pending）留下的号与 home 清掉。 */
export async function cleanupPending() {
  for (const a of listAccounts()) {
    if (!a.pending || a.id === LOCAL_ID) continue;
    const home = homeOf(a);
    removeAccount(a.id);
    try { removeHome(home); } catch {}
  }
}

export function _resetLoginForTest() {
  for (const f of flows.values()) clearTimeout(f.timer);
  flows.clear(); byAccount.clear(); listeners.clear();
}
