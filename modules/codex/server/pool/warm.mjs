// 当前号常驻：bridge 启动、切号、登录完成、重新启用时，把「当前号」（设置里标「使用中」的那个）的进程拉起来，
// 顺手拉一次它的模型目录和额度。
// 为什么要这样：选择器的模型目录（models/catalog.mjs）和额度（limits.mjs）都只在进程在跑时去读、绝不为读它们拉起进程；
// 以前预热的固定是本机账号，选中的号要等第一轮才起——没起之前选择器里只有本机号（免费号）的那几个模型、额度卡也读不到。
// 当前号不参与空闲回收（hosts.mjs reapIdle）。

import { activeAccountId, getAccount, onRegistryChange } from './accounts.mjs';
import { ensureHost } from './hosts.mjs';
import { loggedIn } from './router.mjs';
import { readLimits } from './limits.mjs';
import { modelsFor } from '../models/catalog.mjs';

const seenLogin = new Map();   // accountId -> 上次预热时看到的 lastLoginAt（重新登录过就现读目录和额度：套餐可能变了）
let running = null;
let again = false;

async function warmOnce() {
  const id = activeAccountId();
  const a = getAccount(id);
  // 停用、还没登录完的号不起：起了也用不了，还白占一个进程
  if (!a || a.disabled || !loggedIn(a)) return null;
  const server = await ensureHost(id);
  const login = a.lastLoginAt || 0;
  const force = seenLogin.has(id) && seenLogin.get(id) !== login;
  seenLogin.set(id, login);
  await Promise.allSettled([modelsFor(id, { force }), readLimits(id, { force })]);
  return { accountId: id, pid: server.proc?.pid || null };
}

/** 把当前号拉起来（并发调用合并成一次；跑的时候又被叫了，跑完再来一遍，切号很快时只认最后那个号）。 */
export function warmActive() {
  if (running) { again = true; return running; }
  running = (async () => {
    let out = null;
    do {
      again = false;
      try { out = await warmOnce(); }
      catch (e) {
        const m = String(e?.message || e);
        if (/ENOENT/.test(m)) console.log('[codex] 未找到 Codex CLI，Codex 分页不可用（需要时见 README「可选功能」）');
        else console.warn('[codex] 当前号的 app-server 预热失败，下一轮会再试：', m);
        out = null;
      }
    } while (again);
    return out;
  })().finally(() => { running = null; });
  return running;
}

let watching = false;
/**
 * 盯着注册表：当前号换了、登录完成、重新启用时再预热一次（已经在跑、目录也新鲜时只是空转一下）。
 * isEnabled：Codex 这个 agent 此刻开着没有（关着不起进程）。
 */
export function watchActive({ isEnabled = () => true } = {}) {
  if (watching) return () => {};
  watching = true;
  let timer = null;
  const off = onRegistryChange(() => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (isEnabled()) warmActive().catch(() => {});
    }, 500);
    timer.unref?.();
  });
  return () => { off(); clearTimeout(timer); timer = null; watching = false; };
}

export function _resetWarmForTest() { seenLogin.clear(); running = null; again = false; }
