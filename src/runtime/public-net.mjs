// 只许连公网：给「普通成员自带 Key 的模型服务」用（2026-10-27，claude-providers*.mjs）。
//
// 成员填的接口地址由主机替他去连——不拦就是 SSRF：127.0.0.1 上的 bridge 控制台、局域网路由器、云厂商元数据
// 169.254.169.254 都能被他借主机的网络摸到。所以：
//   · assertPublicUrl(url)  保存 / 测试前查一遍：IP 字面量直接判；域名解析出的【每个】地址都得是公网；
//   · publicDispatcher()    真正发请求用的 undici 连接器：连接时再解析、再判一次，查过的那个地址就是连的那个
//                           （防 DNS rebinding——查时公网、连时换成内网）。跳转、上游回的下载地址都从这里连，写死的 IP 也判。
// 成员在用管理员共享的服务时地址是管理员定的，本机、局域网里的都算数：lentDispatcher(管理员配的地址) 只放行那一个主机和端口，
// 上游另外回来的地址（结果文件、跳转）照样不许落在内网。
// 主机管理员自己用不走这里（他本来就能连本机模型、局域网服务）。
import net from 'node:net';
import dns from 'node:dns';
import { Agent, EnvHttpProxyAgent, buildConnector, getGlobalDispatcher } from 'undici';
import { KEEPALIVE, retireDispatcher, withWarm } from './upstream-conn.mjs';
import { LOCAL_NAMES, isPrivateIp } from './private-host.mjs';
export { isPrivateIp, isPrivateHostName } from './private-host.mjs';

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

// 内网、本机、保留段之外另外不许的：把 IPv4 包在里面的几种 IPv6 写法，和 Azure 虚拟机用来取元数据的 168.63.129.16。
// 不并进 private-host.mjs：那份还用来判「请求是不是本机来的」，多认几个内网地址就是多放行
const hidden = new net.BlockList();
for (const [a, p] of [['::', 96], ['::ffff:0:0:0', 96], ['2001::', 32], ['2002::', 16]]) hidden.addSubnet(a, p, 'ipv6');
hidden.addAddress('168.63.129.16', 'ipv4');
const offLimits = (ip) => isPrivateIp(ip) || hidden.check(String(ip).replace(/%.*$/, ''), net.isIP(ip) === 6 ? 'ipv6' : 'ipv4');

// 借用管理员的服务时，解析结果里两样不算内网，不然原来能出图的网络就出不了了（写死在地址里的照样不许）：
//   · 代理的 fake-ip：所有域名都解析到 198.18.0.0/15，开了 IPv6 的还另给一个 fc00::/7 里的；
//   · 只有 IPv6 的网络用的 DNS64（64:ff9b::/96）：公网 IPv4 包在里面，按里面的判。
const fakeV4 = new net.BlockList(), fakeV6 = new net.BlockList(), dns64 = new net.BlockList();
fakeV4.addSubnet('198.18.0.0', 15, 'ipv4'); fakeV6.addSubnet('fc00::', 7, 'ipv6'); dns64.addSubnet('64:ff9b::', 96, 'ipv6');
const embeddedV4 = (ip) => { const h = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split(':').slice(-2).map((x) => parseInt(x || '0', 16)); return [h[0] >> 8, h[0] & 255, h[1] >> 8, h[1] & 255].join('.'); };
const isFakeV4 = (ip) => net.isIP(ip) === 4 && fakeV4.check(ip, 'ipv4');
function lentOffLimits(ips) {
  const faked = ips.some(isFakeV4);
  return ips.some((ip) => offLimits(ip) && !(net.isIP(ip) === 4 ? isFakeV4(ip)
    : (faked && fakeV6.check(ip, 'ipv6')) || (dns64.check(ip, 'ipv6') && !offLimits(embeddedV4(ip)))));
}

/** 地址只许指向公网：不是就抛 400（人话）。 */
export async function assertPublicUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw bad('接口地址无效'); }
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw bad('接口地址缺主机名');
  if (net.isIP(host)) {
    if (offLimits(host)) throw bad(`接口地址 ${host} 为内网或本机地址，仅服务器管理员可接入`);
    return;
  }
  if (LOCAL_NAMES.test(host) || !host.includes('.')) throw bad(`接口地址 ${host} 为内网或本机地址，仅服务器管理员可接入`);
  let addrs;
  try { addrs = await dns.promises.lookup(host, { all: true, verbatim: true }); }
  catch (e) { throw Object.assign(new Error(`解析不了域名 ${host}（${(e && e.code) || e}）`), { status: 502 }); }
  const hit = addrs.find((a) => offLimits(a.address));
  if (hit) throw bad(`接口地址 ${host} 解析到内网地址 ${hit.address}，仅服务器管理员可接入`);
}

// lent：借用管理员的服务，地址不能给成员看，只放在 at 上供管理员的调用日志用
const refuse = (at, lent = false) => Object.assign(new Error('拒绝连接内网地址' + (lent ? '' : ' ' + at)), { code: 'EPRIVATEADDR', at, lent });

// 连接那一刻查地址的连接器。解析结果里有内网地址就整个拒掉（不挑公网的那个用——宁可不连）；写死的 IP 不经过解析，单独判
function guardedConnect(lent = false) {
  const forbidden = lent ? lentOffLimits : (ips) => ips.some(offLimits);
  const lookup = (hostname, options, cb) => dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    let list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: options && options.family }];
    if (!list.length || forbidden(list.map((a) => a.address))) return cb(refuse(hostname, lent));
    // 跟着 fake-ip 一起放过的 IPv6 只是「不当内网拦」，不能真去连：假地址连不上时会轮到它，而它可能就是内网的
    if (lent && list.some((a) => isFakeV4(a.address))) list = list.filter((a) => net.isIP(a.address) === 4);
    if (options && options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
  const connect = buildConnector({ timeout: 30_000, lookup });
  return (o, cb) => (net.isIP(o.hostname) && offLimits(o.hostname) ? cb(refuse(o.hostname, lent)) : connect(o, cb));
}

let agent = null;
/** 直连、连接时查地址的 undici dispatcher（用于成员自己填的服务；每一跳都从这里连，都查）。 */
export function publicDispatcher() {
  return (agent ||= withWarm(new Agent({ ...KEEPALIVE, connect: guardedConnect() })));
}

// 借用管理员的服务时，配的那个地址之外的请求走这里：出口和服务进程一样（出站代理、NO_PROXY 照旧），直连的那部分连接时查地址
const PROXY_ENV = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY'];
let exit = null, exitKey = '';
function guardedExit() {
  const key = PROXY_ENV.map((k) => process.env[k] || '').join('|');
  if (exit && key === exitKey) return exit;
  retireDispatcher(exit);
  exitKey = key;
  return (exit = new EnvHttpProxyAgent({ ...KEEPALIVE, connect: guardedConnect(true) }));
}
async function vetLent(u) {
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (net.isIP(host) ? offLimits(host) : LOCAL_NAMES.test(host) || !host.includes('.')) throw refuse(host, true);
  // 直连的到连接时再查；走出站代理的由代理解析，这里先按本机的解析看一眼，解析不了就交给代理
  if (net.isIP(host) || !PROXY_ENV.some((k) => process.env[k])) return;
  const list = await dns.promises.lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (lentOffLimits(list.map((a) => a.address))) throw refuse(host, true);
}
const hostPort = (url) => { try { const u = new URL(url); return `${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`; } catch { return ''; } };

// 只借它的 compose：fetch 递进来的回调要包成新写法，下面才能用 onResponseError 报错。它自己从不发请求
const shell = new Agent();
/**
 * 成员在用管理员共享的服务时的 dispatcher。configured = 管理员配的接口地址：主机和端口一样的，原来怎么走还怎么走；
 * 别的（上游回的结果地址、跳转，每一跳都算）落在内网就不连。
 * 出口每个请求现取：一次任务要跑几分钟，这期间出站代理可能换过，旧的那个已经关了（net-proxy.mjs installGlobal）。
 */
export function lentDispatcher(configured = []) {
  const own = new Set(configured.map(hostPort).filter(Boolean));
  return shell.compose(() => (opts, handler) => {
    const origin = String(opts.origin);
    if (own.has(hostPort(origin))) return getGlobalDispatcher().dispatch(opts, handler);
    vetLent(new URL(origin)).then(() => { guardedExit().dispatch(opts, handler); }).catch((e) => handler.onResponseError(null, e));
    return true;
  });
}
