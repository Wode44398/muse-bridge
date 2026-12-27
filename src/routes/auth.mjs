// Auth surface. admin = access token (sets bridge_auth). user = username/password
// against the account store (sets bridge_user session cookie). Registration needs a
// single-use invite code. /api/auth reports the caller's identity to the page.

import { pluginsOff, pluginUpdates } from '../plugins/state.mjs';
import { can } from '../runtime/principal.mjs';
import { emitBridgeEvent } from '../plugins/events.mjs';
import { registerAuthProviderRoutes } from '../plugins/auth-providers.mjs';
import { readBody } from '../runtime/body.mjs';
import * as users from '../users.mjs';
import { contextFor, ownerKey } from '../runtime/identity.mjs';
import { FEATURES, TOKEN_HASH, DEPLOY } from '../config/index.mjs';
import { fleetFeature } from './fleet.mjs';
import { enabledAgents } from '../runtime/agent-status.mjs';
import { registrationOpen } from '../runtime/policy.mjs';
import { describeClient } from './pair.mjs';
import { getProfile } from '../runtime/profiles.mjs';

// In-memory login throttle, resets on restart. 双键：按用户名（6 次/5 分钟，护账号）
// + 按来源 IP（20 次/15 分钟，防换用户名绕过的枚举/撞库——之前只按用户名计数，
// 攻击者每次换个名字就永远不会被锁）。
const fails = new Map(); // key -> { n, until, ts }
const RULES = { u: { max: 6, lock: 5 * 60 * 1000 }, ip: { max: 20, lock: 15 * 60 * 1000 } };
const ruleFor = (k) => (k.startsWith('ip:') ? RULES.ip : RULES.u);
const locked = (k) => { const r = fails.get(k); return !!r && r.until > Date.now(); };
function noteFail(k) {
  const rule = ruleFor(k);
  const r = fails.get(k) || { n: 0, until: 0 };
  r.n++; r.ts = Date.now();
  if (r.n >= rule.max) { r.until = Date.now() + rule.lock; r.n = 0; }
  fails.set(k, r);
  // 防 Map 无界增长（海量随机用户名/IP）：超 500 条时清掉过期 + 半小时无动静的。
  if (fails.size > 500) {
    const cut = Date.now() - 30 * 60 * 1000;
    for (const [key, v] of fails) if (v.until < Date.now() && (v.ts || 0) < cut) fails.delete(key);
  }
}
const clearFail = (k) => fails.delete(k);
// 真实来源 IP：cloudflared 隧道后 remoteAddress 恒为 127.0.0.1，优先取 CF/代理头。
function clientIp(req) {
  return String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');
}

export function registerAuthRoutes(router, { adminCredential, adminGen, identify, getCookie, bearerToken, authCookie, clearAuthCookie, userCookie, clearUserCookie }) {
  const fleet = fleetFeature();
  // 插件提供的外部登录（plugins/auth-providers.mjs，四期）：/api/auth/providers、/api/auth/ext/{start,callback}
  registerAuthProviderRoutes(router, { userCookie });
  // "Who am I?" — the page polls this on load to decide login vs app.
  // 客户端不分版本，全靠这里告诉它：这个身份能用哪些 agent（agents，统一 id，已与全局开关与按人授权
  // 取过交集）、服务器开了哪些功能（features）、管理员令牌是不是只存了哈希（tokenHashed）。没登录也回 features，
  // 登录卡据此决定要不要摆「注册」。allow* 三个旧字段保留给旧前端。
  router.on('GET', '/api/auth', (req, res) => {
    const id = identify(req);
    const ctx = id.kind === 'none' ? null : contextFor(id);
    res.writeHead(id.kind === 'none' ? 401 : 200, { 'Content-Type': 'application/json' });
    const isAcct = id.kind === 'user' || id.kind === 'admin';
    const prof = isAcct && ctx?.key ? getProfile(ctx.key) : null;
    res.end(JSON.stringify({
      kind: id.kind,
      // user = 登录名（显示用，可改）；uid = 账号 id（不变）；key = owner 键（桌面客户端登记设备时据此认主人）
      user: id.kind === 'user' ? (ctx?.name || id.name || id.user || null) : (id.user || null),
      uid: id.kind === 'user' ? (id.user || null) : null,
      key: isAcct ? (ctx?.key || null) : null,
      tier: ctx?.tier || null,
      // 个人资料（runtime/profiles.mjs）：name = 显示名（没设 = null，界面退回登录名）；avatar = 小图的 data URL
      name: prof?.name || null,
      avatar: prof?.avatar || null,
      tokenHashed: !!TOKEN_HASH,
      // 部署形态两分（'host' 自己的电脑 / 'server' 服务器，config/deploy-profile.mjs 的 hosting）：前端据此挑「电脑 / 服务器」
      // 措辞（离线提示条等）。和发行版声明（品牌、默认语言：config/distro.mjs → window.__DISTRO__）不是一回事。
      hosting: (DEPLOY && DEPLOY.hosting) || 'host',
      // 没登录时给全局已启用的名单：只开了一个 agent 的服务器，访客打开网址就该直接落在那一页的登录框上。
      agents: ctx ? ctx.agents : enabledAgents(),
      features: { multiUser: FEATURES.multiUser, register: registrationOpen() || (FEATURES.multiUser && users.setupPending()), remoteAdmin: FEATURES.remoteAdmin,
        ...(fleet && ctx && can(ctx, 'server.manage') ? { fleet } : {}) },
      // 关着的内置功能（插件）：界面据此藏掉对应入口（设置 › 扩展 › 功能扩展里开关）
      // updates：插件市场里有更新的个数（只给主机；只提示、不自动装）
      plugins: { off: pluginsOff(), ...(ctx && can(ctx, 'server.manage') ? { updates: pluginUpdates().length } : {}) },
      service: !!ctx?.service,
      allowCodex: !!ctx?.allowCodex,
      allowAgy: !!ctx?.allowAgy,
      allowDimensio: !!ctx?.allowDimensio,
    }));
  });

  // admin (token in header -> durable admin cookie) OR user (username/password).
  // 管理员：拿主令牌来登录 → 铸一张管理员会话（cookie + JSON token 都是它，客户端据此把本地存的主令牌
  // 换掉）；已经是管理员会话的（刷新 cookie）→ 原样续上；本机无鉴权控制台照旧。
  router.on('POST', '/api/login', async (req, res) => {
    const adm = adminCredential(req);
    if (adm) {
      if (adm.via === 'noauth') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, kind: 'admin' }));
        return;
      }
      const tok = adm.via === 'session' ? adm.token
        : users.createAdminSession({ gen: adminGen, label: describeClient(req.headers['user-agent']), ip: clientIp(req) });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': authCookie(req, tok) });
      emitBridgeEvent('user.login', { kind: 'admin', login: 'host', via: 'token', ip: clientIp(req) });
      res.end(JSON.stringify({ ok: true, kind: 'admin', token: tok }));
      return;
    }
    let body; try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
    const username = String(body.username || '').trim();
    // 按账号计数（登录名和 id 都能登，同一个人换着写也算同一份次数）；没这个人就按写的名字计。
    // 计数键与 owner 键同形（principal.ownerKey，C2）；用户名为空时 ownerKey 会抛，按以前的 'u:' 计。
    const who = users.accountIdOf(username) || users.normName(username);
    const key = who ? ownerKey('user', who) : 'u:';
    const ipKey = 'ip:' + clientIp(req);
    if (locked(key) || locked(ipKey)) { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '登录尝试过多，请稍后重试' })); return; }
    const r = await users.checkLogin(username, String(body.password || ''));
    // 多用户关着（主机形态）：只有服务账号（QQ 机器人这类）还能登；普通账号当作登录失败，
    // 文案不区分「没这个人」和「不让登」，免得借此探账号。
    if (!r.error && !FEATURES.multiUser && !users.userGrants(users.getUser(r.name)).service) r.error = '此服务器仅支持访问令牌登录';
    if (r.error) {
      noteFail(key); noteFail(ipKey);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: r.error }));
      return;
    }
    clearFail(key);
    clearFail(ipKey);
    const tok = users.createSession(r.id || r.name);
    // token 一并回前端：在线壳靠 Set-Cookie，离线 apk 跨源不带 cookie → 存 localStorage 当 Bearer。
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': userCookie(req, tok) });
    emitBridgeEvent('user.login', { kind: 'user', login: r.name, id: String(r.id || ''), via: 'password', ip: clientIp(req) });
    res.end(JSON.stringify({ ok: true, kind: 'user', user: r.name, token: tok }));
  });

  // Register with an invite code; auto-login on success.
  router.on('POST', '/api/register', async (req, res) => {
    if (!FEATURES.multiUser) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '此服务器未开放注册' })); return; }
    // 限流：按来源 IP（复用登录的 20 次/15 分钟规则）——堵邀请码爆破（注册端点之前无任何限流）。
    const ipKey = 'ip:' + clientIp(req);
    if (locked(ipKey)) { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '注册尝试过多，请稍后重试' })); return; }
    let body; try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const password2 = String(body.password2 || '');
    const invite = String(body.invite || '').trim();
    const fail = (msg, code = 400) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: msg })); };
    if (!users.validName(username)) return fail('用户名须为 2–32 位字母、数字、下划线或连字符，且不能以 _ 或 - 开头');
    if (password.length < 8) return fail('密码至少 8 位');
    if (password !== password2) return fail('两次输入的密码不一致');
    // 迁来的账号设密码：账号早就在了，关了注册也能用
    const setup = await users.redeemSetup(invite, username, password);
    if (setup) {
      if (setup.error) { noteFail(ipKey); return fail(setup.error); }
      clearFail(ipKey);
      const tok = users.createSession(setup.id);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': userCookie(req, tok) });
      emitBridgeEvent('user.login', { kind: 'user', login: setup.name, id: setup.id, via: 'setup', ip: clientIp(req) });
      res.end(JSON.stringify({ ok: true, kind: 'user', user: setup.name, token: tok }));
      return;
    }
    if (!registrationOpen()) return fail('注册已关闭，请联系管理员为你创建账号', 403);
    if (users.getUser(username)) return fail('该用户名已存在');
    // Consume the invite only after everything else validates, so a bad form
    // doesn't burn a code. createUser 若仍失败（极小概率竞态/校验），回滚邀请码。
    const tier = users.consumeInvite(invite, users.normName(username)); // 'pro' | 'user' | null（过期 / 作废 / 用过都是 null）
    if (!tier) { noteFail(ipKey); return fail('邀请码无效、已过期或已被使用'); }
    let c;
    try { c = await users.createUser(username, password, tier); }
    catch (e) {
      // users.json 读坏时 createUser 抛错（拒绝写回）：账号没建成，邀请码退回去，不然只能让管理员重发
      try { users.revertInvite(invite); } catch (e2) { console.error('[register] 邀请码回滚失败：', (e2 && e2.message) || e2); }
      throw e;
    }
    if (c.error) { users.revertInvite(invite); return fail(c.error, 500); }
    // 补记新账号 id；完全信任的码是管理员确认过才发的，用它注册的账号直接记为已确认。
    const ackAt = users.noteInviteAccount(invite, c.id);
    if (c.tier === users.TIER_FULL && ackAt) users.ackTrust(c.id);
    clearFail(ipKey);
    const tok = users.createSession(c.id || c.name);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': userCookie(req, tok) });
    emitBridgeEvent('user.login', { kind: 'user', login: c.name, id: String(c.id || ''), via: 'register', ip: clientIp(req) });
    res.end(JSON.stringify({ ok: true, kind: 'user', user: c.name, token: tok }));
  });

  // 本机快捷切换账号（前端 lib/account.js 的账号保险箱）：页面已经换成目标账号的 Bearer，这一下把浏览器 cookie
  // 也对齐到它——设上它的 cookie、清掉另一种身份的残留 cookie。不铸新会话、不吊销任何会话（切回来还能用）：
  // 换发新令牌会让绑在旧会话上的设备令牌全部失效、还等于每切一次就给会话续 90 天，所以只在会话上记一笔接手时间。
  // 离线 apk 跨源本来就不带 cookie，调了也无妨。不带 Bearer = 「添加账号」：把两种 cookie 都摘掉（同样不吊销），
  // 好让接下来的账号密码登录不被残留的管理员 cookie 认成管理员。
  router.on('POST', '/api/auth/adopt', (req, res) => {
    const bt = bearerToken(req);
    const send = (code, body, cookies) => { res.writeHead(code, { 'Content-Type': 'application/json', ...(cookies ? { 'Set-Cookie': cookies } : {}) }); res.end(JSON.stringify(body)); };
    if (!bt) return send(200, { ok: true, kind: 'none' }, [clearAuthCookie(req), clearUserCookie(req)]);
    const id = identify(req);
    // 接手 = 一次重新登录（markSessionSwitched）：这台电脑若在这张会话创建之后被吊销过，切到这个号后能重新登记，
    // 和退出再登录一样（以前只能退出重登，客户端一直 409）。认人必须认的就是 Bearer 本身——Bearer 失效、
    // identify 回落到 cookie 认出来的人时，不能把失效的 Bearer 写进 cookie，更不能给它记接手。
    if (id.kind === 'user' && users.getSession(bt)) {
      users.markSessionSwitched(bt);
      return send(200, { ok: true, kind: 'user' }, [userCookie(req, bt), clearAuthCookie(req)]);
    }
    if (id.kind === 'admin') {
      const adm = adminCredential(req);
      if (adm && adm.via === 'session' && adm.token === bt) {
        users.markSessionSwitched(bt);
        return send(200, { ok: true, kind: 'admin' }, [authCookie(req, bt), clearUserCookie(req)]);
      }
      // 页面带的是主令牌（旧版登录存下的）：cookie 里不放主令牌，换发一张管理员登录令牌（和 /api/login 同一步），
      // 回给页面换上、cookie 也设成它——不然 cookie 还是上一个号的，桌面客户端按 cookie 认人就会把电脑登记到那个号名下。
      if (adm && adm.via === 'master' && adm.token === bt) {
        const tok = users.createAdminSession({ gen: adminGen, label: describeClient(req.headers['user-agent']), ip: clientIp(req) });
        return send(200, { ok: true, kind: 'admin', token: tok }, [authCookie(req, tok), clearUserCookie(req)]);
      }
      return send(200, { ok: true, kind: 'admin' });
    }
    send(401, { error: '这个账号的登录已失效，请重新登录' });
  });

  router.on('POST', '/api/logout', (req, res) => {
    // apk 跨源登出不带 cookie → 也认 Bearer 里的 session token，确保后端真正删除会话。
    // Bearer 优先：本机存着几个账号时，退出的是页面当前用的这个号，而不是 cookie 里残留的那个。
    const tok = bearerToken(req) || getCookie(req, 'bridge_user');
    if (tok) users.deleteSession(tok);
    // 管理员会话登出 = 吊销这一张（主令牌本身登不出去，也不需要）。
    const adm = adminCredential(req);
    if (adm && adm.via === 'session') users.revokeAdminSessions([users.adminSessionIdOf(adm.token)]);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': [clearAuthCookie(req), clearUserCookie(req)] });
    res.end(JSON.stringify({ ok: true }));
  });
}
