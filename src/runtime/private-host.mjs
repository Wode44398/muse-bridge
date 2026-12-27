// 主机名 / IP 是不是内网、本机或保留地址（只看字面，不解析域名）。单独一个文件、只依赖 node:net：本机直连的判据
//（local-direct.mjs）也用它，不该为此把 undici 连进来。
import net from 'node:net';

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) blocked.addSubnet(a, p, 'ipv6');

/** 这个 IP 是不是内网 / 本机 / 保留地址（IPv4 映射的 IPv6 按里面的 IPv4 判）。认不出的一律当内网。 */
export function isPrivateIp(ip) {
  let s = String(ip || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = /^::ffff:(?:0:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (mapped) s = mapped[1];
  const fam = net.isIP(s);
  if (!fam) return true;
  return blocked.check(s, fam === 4 ? 'ipv4' : 'ipv6');
}

export const LOCAL_NAMES = /^(localhost|localhost\.localdomain|ip6-localhost|ip6-loopback)$|\.(localhost|local|internal|intranet|lan|home|corp|arpa)$/i;

/** 主机名本身就看得出是内网 / 本机（IP 字面量、localhost、.local、不带点的短名）；不解析域名。 */
export function isPrivateHostName(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return net.isIP(host) ? isPrivateIp(host) : LOCAL_NAMES.test(host) || !host.includes('.');
}
