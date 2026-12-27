// 官方渠道声明：把官方反馈中继地址与去向写进程序根的 bridge-build.json（Windows 安装包由 client/build/stage.ps1 写同样两项，
// 改地址或去向时两处一起改）。install.sh、update.sh 和 Dockerfile 调用；读它的是 src/runtime/feedback-upstream.mjs 与 src/config/distro.mjs。
// 写了不等于会发：转发开关默认关，管理员打开、提交人勾选之后才往外发。
//
//   node scripts/server/channel.mjs          写官方渠道
//   node scripts/server/channel.mjs --off    写成空地址：这台没有反馈外发通道，之后重装、更新都保持
//
// 从别的仓库克隆的不写：改过的版本带着官方地址，它的问题就会报到官方仓库来。没有 .git 的（压缩包、镜像构建上下文）认不出来源，照写；
// 改过源码再分发 Docker 镜像的，构建参数 WITH_FEEDBACK_RELAY=0。
//
// 不写 buildId / version：模块与更新逻辑拿它们判断「是不是 Windows 打包形态」。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OFFICIAL_CHANNEL = Object.freeze({
  feedbackRelay: 'https://muse-bridge-feedback.huole8610.workers.dev',
  feedbackDest: Object.freeze({ to: 'The Bridge 的公开 GitHub Issue', toEn: 'The Bridge’s public GitHub issues', public: true }),
});

export const isOfficialRemote = (url) => /(?:^|[/@.])github\.com(?::\d+)?[:/]+Wode44398\/bridge(?:\.git)?\/*$/i.test(String(url || '').trim());

function originOf(root) {
  // 只认程序根自己的仓库：不让 git 往上找到外层仓库
  if (!existsSync(path.join(root, '.git'))) return null;
  try { return execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

/** 回 'written' | 'same' | 'off'（关着，保持）| 'custom'（已有别的中继地址，没动）| 'fork'（不是官方仓库，不带） */
export function writeChannel(root, { off = false, origin = originOf(root) } = {}) {
  const file = path.join(root, 'bridge-build.json');
  let cur = {};
  if (existsSync(file)) {
    // 解析不了就抛：文件里可能有打包号，不拿一份新的盖掉
    cur = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) throw new Error('bridge-build.json 不是一个对象');
  }
  const next = { ...cur };
  if (off) {
    next.feedbackRelay = '';
    delete next.feedbackDest;
  } else {
    if (cur.feedbackRelay === '') return 'off';
    // 别人自己填的中继不能换成官方的：去向会跟着变成公开 Issue
    if (cur.feedbackRelay && cur.feedbackRelay !== OFFICIAL_CHANNEL.feedbackRelay) return 'custom';
    if (origin !== null && !isOfficialRemote(origin)) {
      if (!cur.feedbackRelay) return 'fork';
      // 官方装法后来改指自己的仓库：以前写的官方地址拿掉。删字段而不写空串，换回官方仓库还能再写上
      delete next.feedbackRelay;
      delete next.feedbackDest;
    } else Object.assign(next, OFFICIAL_CHANNEL);
  }
  if (JSON.stringify(next) === JSON.stringify(cur)) return off ? 'off' : 'same';
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, file);
  return off ? 'off' : next.feedbackRelay ? 'written' : 'fork';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const r = writeChannel(root, { off: process.argv.includes('--off') });
  console.log('反馈中继：' + {
    written: '已写入官方地址，重启服务后生效（转发默认关闭，由管理员在「设置 › 服务器 › 反馈」打开）',
    same: '官方地址已在',
    off: '不带中继地址，反馈只存在这台服务器',
    custom: '已有自定义地址，保持不变',
    fork: '不是官方仓库的代码，不带官方地址',
  }[r]);
}
