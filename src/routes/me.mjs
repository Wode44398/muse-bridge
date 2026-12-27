// 用户自助（三端拆分 P4）：看自己的额度与用量、改自己的密码、改自己的显示名和头像。
//   GET  /api/me/usage     —— 管理员回 { unlimited:true }；注册用户回生效额度、今天 / 最近 7 天用量、累计；
//                             own.can = 能登录自己账号的分页；own.using = 下一条消息会用自己账号的（不受额度限制，界面不再报剩余）
//   POST /api/me/password  —— { old, password }：原密码对了才改；改完这个人别的设备全部下线，发起修改的这台保留
//   POST /api/me/profile   —— { name?, avatar? }：出现的字段才改；name 空 = 退回登录名，avatar null = 移除（runtime/profiles.mjs）
import { readBody } from '../runtime/body.mjs';
import * as users from '../users.mjs';
import { quotaState } from '../runtime/quota.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { ownAdapters } from '../runtime/member-accounts.mjs';
import { setProfile, AVATAR_MAX } from '../runtime/profiles.mjs';

// 改密码要验原密码：已登录才能打到这里，但会话被人拿到时不能拿它无限次猜原密码——按账号计数，
// 10 分钟内错 5 次锁 10 分钟（内存里，重启清零）。
const wrong = new Map();   // name -> { n, until }
const LOCK_MS = 10 * 60 * 1000;

export function registerMeRoutes(router, { identify, getCookie, bearerToken }) {
  const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };

  router.on('GET', '/api/me/usage', (req, res) => {
    const id = identify(req);
    if (id.kind === 'admin') return J(res, 200, { unlimited: true });
    if (id.kind !== 'user') return J(res, 401, { error: 'unauthorized' });
    const ctx = contextFor(id), mine = ownAdapters().filter(([agent]) => ctx.agents.includes(agent)), own = { can: mine.filter(([, a]) => a.open(ctx)).map(([agent]) => agent), using: mine.filter(([, a]) => a.using(ctx)).map(([agent]) => agent) };
    J(res, 200, { unlimited: false, ...quotaState(id.user), totals: users.getUsage(id.user), own });
  });

  router.on('POST', '/api/me/password', async (req, res) => {
    const id = identify(req);
    if (id.kind === 'admin') return J(res, 400, { error: '管理员使用访问令牌登录，无密码可修改' });
    if (id.kind !== 'user') return J(res, 401, { error: 'unauthorized' });
    const name = users.normName(id.user);
    const w = wrong.get(name);
    if (w && w.until > Date.now()) return J(res, 429, { error: '原密码错误次数过多，请 10 分钟后重试' });
    let b = {}; try { b = JSON.parse(await readBody(req)) || {}; } catch {}
    const pw = String(b.password || '');
    if (pw.length < 8) return J(res, 400, { error: '新密码至少 8 位' });
    const ok = await users.checkLogin(name, String(b.old || ''));
    if (ok.error) {
      let r = wrong.get(name);
      if (!r || (r.until && r.until <= Date.now())) r = { n: 0, until: 0 };   // 没记过 / 上一次锁已过期 → 重新数
      r.n++;
      if (r.n >= 5) { r.until = Date.now() + LOCK_MS; r.n = 0; }
      wrong.set(name, r);
      return J(res, 400, { error: '原密码错误' });
    }
    wrong.delete(name);
    const s = await users.setPassword(name, pw);
    if (s.error) return J(res, 400, s);
    users.deleteUserSessions(name, bearerToken(req) || getCookie(req, 'bridge_user'));
    J(res, 200, { ok: true });
  });

  // 主机和成员都能改；分享 / 快照这类借来的身份没有自己的资料
  router.on('POST', '/api/me/profile', async (req, res) => {
    const id = identify(req);
    if (id.kind !== 'admin' && id.kind !== 'user') return J(res, 401, { error: 'unauthorized' });
    let b = {}; try { b = JSON.parse(await readBody(req, AVATAR_MAX + 4096)) || {}; } catch { return J(res, 400, { error: '请求格式无效' }); }
    const patch = {};
    if (Object.hasOwn(b, 'name')) patch.name = b.name;
    if (Object.hasOwn(b, 'avatar')) patch.avatar = b.avatar;
    const r = setProfile(contextFor(id).key, patch);
    J(res, r.error ? 400 : 200, r);
  });
}
