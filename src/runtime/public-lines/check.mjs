// 检查一个公网地址后面是不是这台服务器、反向代理配得对不对。
//
//   ① 身份：经该地址取 /api/app/hello，用自己的公钥验签（原文绑着服务器 id 与 Host）——证明后面就是这台、Host 原样传到；
//   ② 来源头：造一次性随机数，经该地址访问 /api/app/line-check。这个请求在服务器看来若是「本机直连」，说明反向代理没写
//      来源头：外网的人会被当成坐在这台机器前，不许启用。判的时候只看连接与转发头（looksLocal），不看 Host 兜底那条；
//   ③ 自填的来源头：再访问一次，自己带上假的来源地址。服务器要是采用了它，访客就能每次换一个、绕过登录限频——提醒。
//      必须单独发：并进 ② 的话，假的头会让「没写来源头」看起来像写了；
//   ④ https 时顺带取证书到期日。
//
// 有些路由器不支持从内网绕公网访问自己：服务器自己够不着时给一个 clientCheck（id + 网址），由管理员当前的客户端打开那个网址，
// 再带着 checkId 回来要结果。随机数只存在本进程内存里，它能带着正确的 Host 到达这里，就已经证明了 ①。这种方式查不了 ③：
// 浏览器不许页面自己写这些头。
//
// 随机数一次性、2 分钟有效、32 字节；检查接口除了「收到了」什么都不说；没命中的请求限频，命中的不受限频影响
//（否则别人刷这个接口就能让检查永远通不过）。
import { randomBytes } from 'node:crypto';
import { PROXY_MARKS, looksLocal } from '../local-direct.mjs';
import { normalizeHelloHost } from '../server-address.mjs';
import { visit } from './visit.mjs';
import { checkText, shortText, warning, needsFix, proxyFix } from './texts.mjs';
import { sourceIp } from './traffic.mjs';

export const CHECK_PATH = '/api/app/line-check';
const TICKET_TTL = 2 * 60_000;
const MAX_TICKETS = 64;
const MISS_PER_MIN = 60;
const RUNS_PER_MIN = 20;
export const CERT_WARN_DAYS = 14;
// 文档保留地址，不会是真实访客
const FAKE_IP = '192.0.2.77';
const FORGED = { 'cf-connecting-ip': FAKE_IP, 'x-forwarded-for': FAKE_IP };

/** 每分钟最多 n 次的计数闸（固定窗口）。 */
function perMinute(n) {
  let start = 0, count = 0;
  return (now) => { if (now - start >= 60_000 || now < start) { start = now; count = 0; } return ++count <= n; };
}

const hostOf = (origin) => { try { return normalizeHelloHost(new URL(origin).host); } catch { return ''; } };

/**
 * @param {object} o
 * @param {() => object} o.identity  serverAddress()：{ load, verifyHello }
 * @param {number} o.port            给反向代理示例用
 * @param {object} [o.net]           visit 的选项（测试注入 lookup / ca / timeoutMs）
 */
export function createChecker({ identity, port, net = {}, now = Date.now }) {
  const tickets = new Map();   // 随机数 -> { id, origin, expiresAt, seen }
  const missOk = perMinute(MISS_PER_MIN);
  const runOk = perMinute(RUNS_PER_MIN);

  function issue(origin) {
    const t = now();
    for (const [k, v] of tickets) if (v.expiresAt <= t) tickets.delete(k);
    while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value);
    const nonce = randomBytes(32).toString('base64url');
    const ticket = { id: randomBytes(12).toString('base64url'), nonce, origin, expiresAt: t + TICKET_TTL, seen: null };
    tickets.set(nonce, ticket);
    return ticket;
  }

  /** 检查接口收到一次请求。返回该回的状态码：200 认得、404 不认得（含用过、过期）、429 不认得且太频繁。 */
  function arrive(req, nonce) {
    const t = tickets.get(String(nonce || ''));
    if (!t || t.seen || t.expiresAt <= now()) return missOk(now()) ? 404 : 429;
    const h = req.headers;
    t.seen = { direct: looksLocal(req), marked: PROXY_MARKS.some((k) => h[k] != null), clientIp: !!(h['cf-connecting-ip'] || h['x-forwarded-for']), https: h['x-forwarded-proto'] === 'https' || !!req.socket?.encrypted, host: normalizeHelloHost(h.host), forged: sourceIp(req) === FAKE_IP };
    return 200;
  }

  function result(origin, by, code, { params = {}, warnings = [], cert = null, ticket = null } = {}) {
    const codes = [code, ...warnings.map((w) => w.code)];
    return {
      at: now(), by, ok: code === 'ok', code, text: checkText(code, params), warnings, cert,
      ...(needsFix(codes) ? { fix: proxyFix(origin, port) } : {}),
      ...(ticket ? { clientCheck: { id: ticket.id, url: origin + CHECK_PATH + '?n=' + ticket.nonce, expiresAt: ticket.expiresAt } } : {}),
    };
  }

  // 随机数到达了：按服务器看到的那次请求下结论。forged = 另一次回访里自填的来源地址被采用了
  function judge(origin, by, seen, cert, forged = false) {
    if (seen.host !== hostOf(origin)) return result(origin, by, 'host-lost', { cert });
    if (seen.direct) return result(origin, by, 'local-direct', { cert });
    const secure = origin.startsWith('https:');
    const warnings = [];
    if (!secure) warnings.push(warning('http'));
    // 既不是 https（服务器自己不做 TLS）又没有任何转发头：多半是端口直接对外开放，连接的对端就是访客本人，没有反代可说
    if (forged) warnings.push(warning('spoofable-ip'));
    else if (!seen.clientIp && (secure || seen.marked)) warnings.push(warning('no-client-ip'));
    if (secure && !seen.https) warnings.push(warning('no-proto'));
    if (cert && cert.daysLeft < CERT_WARN_DAYS) warnings.push(warning('cert-expiring', { days: Math.max(0, cert.daysLeft) }));
    return result(origin, by, 'ok', { warnings, cert });
  }

  // 一次回访的结果 → 失败结论；没问题回 null
  function badVisit(origin, v) {
    if (!v.reached) return result(origin, 'server', v.tls ? 'certificate' : 'unreachable', { params: { error: v.tls && v.code ? v.code : v.error }, ticket: issue(origin) });
    const s = v.status, params = { status: s }, cert = v.cert;
    if (s >= 300 && s < 400) return result(origin, 'server', 'redirect', { params, cert });
    if (s === 502 || s === 503 || s === 504 || (s >= 520 && s <= 530)) return result(origin, 'server', 'upstream', { params, cert });
    return null;
  }

  /** hello 验签：{ ok } 或 { fail: 结论 }；ms / cert / reached 是这次回访的实测。监测也用它（quiet：不发代查票据）。 */
  async function greet(origin, { quiet = false } = {}) {
    const n = randomBytes(24).toString('base64url');
    const v = await visit(origin + '/api/app/hello?n=' + n, net);
    const m = { ms: v.ms, cert: v.cert, reached: v.reached };
    if (quiet && !v.reached) return { ...m, ok: false, code: v.tls ? 'certificate' : 'unreachable', error: v.error, detail: '' };
    const fail = (r) => ({ ...m, ok: false, code: r.code, error: shortText(r.code, { status: v.status }), detail: r.text, fail: r });
    const bad = badVisit(origin, v);
    if (bad) return fail(bad);
    if (v.status !== 200) return fail(result(origin, 'server', 'bad-status', { params: { status: v.status }, cert: v.cert }));
    let j = null;
    try { j = JSON.parse(v.body); } catch {}
    if (!j || typeof j !== 'object' || !j.id || !j.sig) return fail(result(origin, 'server', 'not-bridge', { cert: v.cert }));
    if (j.id !== identity().load().id) return fail(result(origin, 'server', 'other-server', { cert: v.cert }));
    if (!identity().verifyHello(n, hostOf(origin), j.sig)) {
      // 是自己签的、只是 Host 不对 → 反代改了 Host；连自己报的 Host 都验不过 → 有人冒充这个 id
      return fail(result(origin, 'server', identity().verifyHello(n, String(j.host || ''), j.sig) ? 'host-lost' : 'other-server', { cert: v.cert }));
    }
    return { ...m, ok: true };
  }

  /**
   * 完整检查。checkId = 客户端代为访问过之后来要结果。
   * background = 服务器自己到期重做的：不占管理员的次数，也不发代查票据（没人会去用）。管理员查得太频繁回 null。
   */
  async function run(origin, { checkId = '', background = false } = {}) {
    const r = await runOnce(origin, checkId, background);
    if (background && r.clientCheck) { for (const [k, v] of tickets) if (v.id === r.clientCheck.id) tickets.delete(k); delete r.clientCheck; }
    return r;
  }

  // 带假来源头的那次没到（有的入口见到这些头就拒绝，例如 Cloudflare）：访客也填不进来，不算问题
  async function acceptsForged(origin) {
    const t = issue(origin);
    await visit(origin + CHECK_PATH + '?n=' + t.nonce, { ...net, headers: FORGED });
    tickets.delete(t.nonce);
    return !!t.seen?.forged;
  }

  async function runOnce(origin, checkId, background) {
    if (checkId) {
      const t = [...tickets.values()].find((x) => x.id === checkId);
      if (!t || t.origin !== origin || t.expiresAt <= now()) return result(origin, 'client', 'expired');
      if (!t.seen) return result(origin, 'client', 'client-unreachable');
      tickets.delete(t.nonce);
      return judge(origin, 'client', t.seen, null);
    }
    if (!background && !runOk(now())) return null;
    const g = await greet(origin);
    if (!g.ok) return g.fail;
    const t = issue(origin);
    const v = await visit(origin + CHECK_PATH + '?n=' + t.nonce, net);
    if (t.seen) {
      tickets.delete(t.nonce);
      const r = judge(origin, 'server', t.seen, v.cert || g.cert);
      return r.ok && await acceptsForged(origin) ? judge(origin, 'server', t.seen, v.cert || g.cert, true) : r;
    }
    const bad = badVisit(origin, v);
    tickets.delete(t.nonce);
    if (bad) return bad;
    // hello 认得自己、随机数却没到本进程：后面是另一台搬了同一份身份文件的服务器
    return result(origin, 'server', v.status === 404 ? 'other-server' : 'bad-status', { params: { status: v.status }, cert: v.cert });
  }

  return { run, greet, arrive, _tickets: tickets };
}
