// 沙箱里进程的环境变量：从白名单起（member-boundary.mjs），不从服务进程继承别的——沙箱里用不到，留着只会多带东西进去。
import path from 'node:path';
import { memberProcessEnv } from '../member-boundary.mjs';
import { boxHome, boxTmp } from './mounts.mjs';
import { doorProxy } from './door.mjs';

const BIN = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];

/**
 * @param {string} id 成员
 * @param {Record<string,string|undefined>} [extra] 这个程序另要的（认证、端点……），排在最后
 */
export function boxEnv(id, extra = {}) {
  const out = memberProcessEnv(process.env, { shell: false });
  for (const k of Object.keys(out)) if (/^(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|SHELL|XDG_.*)$/i.test(k)) delete out[k];
  // 指着本机端口的出站代理在沙箱里连不到，带进去只会让什么都上不了网；要走它由门转（door.mjs 的 egress）
  for (const k of Object.keys(out)) if (/_proxy$/i.test(k) && !/^no_proxy$/i.test(k) && /\/\/(?:[^@/]*@)?(?:127\.|localhost|\[?::1)/i.test(out[k])) delete out[k];
  Object.assign(out, {
    HOME: boxHome(id), TMPDIR: boxTmp(id), TMP: boxTmp(id), TEMP: boxTmp(id),
    USER: 'member', LOGNAME: 'member', SHELL: '/bin/bash',
    PATH: [path.dirname(process.execPath), path.join(boxHome(id), '.local', 'bin'), ...BIN].join(':'),
  });
  const proxy = doorProxy(id);
  if (proxy) Object.assign(out, { HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });
  for (const [k, v] of Object.entries(extra)) { if (v == null) delete out[k]; else out[k] = String(v); }
  return out;
}
