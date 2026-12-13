// 演出实例的隔离校验。演出台用真 bridge 演剧本，演员会往会话目录里写 transcript、灌状态会写一整套数据文件：
// 只要有一个目录没隔离，就会写进正式服的数据或本机真实的 ~/.claude。所以 BRIDGE_STAGE=1 时，凡是 bridge 或它
// 拉起的组件会去读写的目录，都必须落在同一个演出目录（BRIDGE_STAGE_ROOT）里，否则拒绝启动。
//
// 「演出目录」要带标记文件 .bridge-stage（scripts/stage 在新建时写入）：防止把一个普通目录（比如家目录）
// 误当演出目录，校验再宽也兜得住。
//
// 只做纯判断、不读写数据，启动入口（stage/boot.mjs，任何数据模块载入之前）和服务端挂演出接口时各查一次。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STAGE_MARKER = '.bridge-stage';

// 必须设、且必须在演出目录里的环境变量。HOME / USERPROFILE：os.homedir() 与 CLI 都认它们（session-peers 写死读
// ~/.claude/sessions）；TEMP / TMP：工作流的 .output 落在系统临时目录；APPDATA / LOCALAPPDATA：CLI 运行组件与各家缓存。
const WIN_DIRS = ['BRIDGE_DATA_ROOT', 'VAULT_PATH', 'BRIDGE_USERS_ROOT', 'CLAUDE_CONFIG_DIR', 'USERPROFILE', 'HOME', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA'];
const POSIX_DIRS = ['BRIDGE_DATA_ROOT', 'VAULT_PATH', 'BRIDGE_USERS_ROOT', 'CLAUDE_CONFIG_DIR', 'HOME', 'TMPDIR'];

const norm = (p) => {
  const r = path.resolve(p);
  return process.platform === 'win32' ? r.toLowerCase() : r;
};
const inside = (child, parent) => {
  const c = norm(child), p = norm(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

/**
 * @param {object} env          要检查的环境（默认 process.env）
 * @param {object} [opts]
 * @param {string} [opts.programRoot]  程序目录：演出目录不能和它重叠（数据根缺省就是程序目录）
 * @param {string} [opts.realHome]     真实家目录：取自系统账户信息，不受 HOME / USERPROFILE 影响
 * @param {string} [opts.platform]
 * @returns {{ ok: boolean, root: string, problems: string[] }}
 */
export function checkStageIsolation(env = process.env, opts = {}) {
  const problems = [];
  const platform = opts.platform || process.platform;
  const realHome = opts.realHome ?? safeRealHome();
  const programRoot = opts.programRoot || '';
  const root = String(env.BRIDGE_STAGE_ROOT || '');

  if (env.BRIDGE_STAGE !== '1') problems.push('BRIDGE_STAGE 不是 1');
  if (!root) problems.push('没设 BRIDGE_STAGE_ROOT（演出目录）');
  else if (!path.isAbsolute(root)) problems.push(`BRIDGE_STAGE_ROOT 不是绝对路径：${root}`);
  else {
    if (!fs.existsSync(path.join(root, STAGE_MARKER))) problems.push(`演出目录里没有标记文件 ${STAGE_MARKER}：${root}`);
    if (realHome && (inside(realHome, root) || inside(root, path.join(realHome, '.claude')))) problems.push(`演出目录和真实家目录重叠：${root}`);
    // 演出目录可以在程序目录里面（演出副本把数据放在自己的 data/ 下）；反过来包住程序目录不行：数据根缺省就是程序目录
    if (programRoot && inside(programRoot, root)) problems.push(`演出目录包住了程序目录：${root}`);
  }

  for (const k of platform === 'win32' ? WIN_DIRS : POSIX_DIRS) {
    const v = env[k];
    if (!v) { problems.push(`没设 ${k}`); continue; }
    if (root && path.isAbsolute(root) && !inside(v, root)) problems.push(`${k} 不在演出目录里：${v}`);
  }

  // 第一期只有本机演出：免鉴权、只听回环。端口规矩同 server.mjs 的免鉴权实例（显式给、不能是正式服的 8787）
  if (env.BRIDGE_NO_AUTH !== '1') problems.push('演出实例要 BRIDGE_NO_AUTH=1（只听回环）');
  if (!env.PORT || Number(env.PORT) === 8787) problems.push(`PORT 要显式给且不能是 8787（当前 ${env.PORT || '未设'}）`);

  return { ok: problems.length === 0, root, problems };
}

function safeRealHome() {
  try { return os.userInfo().homedir || ''; } catch { return ''; }
}

export function formatIsolationProblems(r) {
  return '演出实例拒绝启动，隔离校验没过：\n' + r.problems.map((p) => '  - ' + p).join('\n');
}
