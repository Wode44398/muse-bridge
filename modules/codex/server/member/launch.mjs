// 成员的 Codex 在他自己的沙箱里起（核心 runtime/member-box）：官方 app-server 原样跑，只有登录文件与配置由这里放好。
//   自己的号  登录文件是真的，官方程序直连 OpenAI，和他在自己电脑上用一样；
//   服主的号  登录文件是占位的，地址指到门（door.mjs）。插件与连接器关掉：那是服主账号里的东西，门也不通。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { boxCommand, doorUrl, readyBox, trackMemberProcess } from '@bridge/core/runtime/member-box.mjs';
import { whenNetDown } from '@bridge/core/runtime/member-box/net.mjs';
import { getAccount } from '../pool/accounts.mjs';
import { baselineConfig } from '../pool/homes.mjs';
import { appServerCommand } from '../runtime/binary.mjs';
import { authDir, dropAuth, keepAuth, putAuth } from './creds.mjs';

// 放文件这一步也在沙箱里做：目录是他的，里面有什么说不准，不替他在外面删改。
//   · 登录文件是一条链接，指到内存盘上：官方程序认得链接，续期时写在链接指着的那边；
//   · 服主的号每次重写配置（里面是这一次的门）；自己的号没有才写，之后随他改。
const START = `set -eu
umask 077
cd "$CODEX_HOME"
if [ -n "$BRIDGE_AUTH" ]; then rm -rf auth.json; ln -s "$BRIDGE_AUTH" auth.json; fi
if [ "$BRIDGE_REWRITE" = 1 ] || [ ! -f config.toml ]; then rm -rf config.toml; printf %s "$BRIDGE_CONFIG" > config.toml; fi
unset BRIDGE_AUTH BRIDGE_CONFIG BRIDGE_REWRITE
exec "$@"`;

const LENT_OFF = { apps: false, plugins: false, remote_plugin: false, plugin_discovery_prefetch: false };
export function configOf(seat) {
  if (seat.config) return seat.config();   // 模型中心那个进程（hub/provider.mjs）
  const kind = seat.chatgpt ? 'chatgpt' : 'apikey';
  if (seat.own) return baselineConfig({ kind });
  const door = doorUrl(seat.member, 'codex', '/' + seat.accountId);
  return `openai_base_url = "${door}"\nchatgpt_base_url = "${door}/backend"\n` + baselineConfig({ kind, features: LENT_OFF });
}

const live = new Map();   // 座位的键 → 这一次的登记 { seat }
/** 他在这个号上此刻真有一个进程开着：没有这一条，拿着门的地址就能把服主的号当免费接口用。 */
export const seatLive = (member, accountId) => live.has(`${accountId}@${member}`);
/** 登记一次启动，回收尾函数。同一个座位可能已经又起了一个新的（旧的拖着没退干净）：那时登录文件归新的，不能删。 */
export function occupy(seat) {
  const mine = { seat };
  live.set(seat.key, mine);
  return () => { if (live.get(seat.key) !== mine) return; live.delete(seat.key); if (!seat.login) dropAuth(seat); };   // 目录整个删掉，没有登录文件的也一样
}
// 续期多半发生在一轮的开头，进程却可能再开几个小时：隔一阵存一次，机器突然断电也丢不了多少；bridge 退出时再存一遍
const keepAll = (member = '') => { for (const { seat } of live.values()) if (!member || seat.member === member) { try { keepAuth(seat); } catch {} } };
setInterval(() => keepAll(), 60_000).unref?.();
process.once('exit', () => keepAll());
/** 他的内存盘目录马上要被整个收掉（停用成员）：先存。 */
export const keepOf = (member) => { if (member) keepAll(member); };

/** 起一个座位上的进程（登录时用的临时座位也走这里，它没有登录文件，目录本身就在内存盘上）。 */
export async function launchSeat(seat) {
  await readyBox(seat.member);
  const cmd = appServerCommand();
  if (!cmd) throw new Error('服务器上没有 Codex 程序');
  const auth = seat.login || seat.hub ? '' : putAuth(seat, { plan: seat.own ? '' : getAccount(seat.accountId)?.plan || '' });
  const off = occupy(seat), dir = seat.login ? seat.home : authDir(seat);
  try {
    const c = boxCommand(seat.member, '/bin/sh', ['-c', START, 'codex', cmd.file, ...cmd.args], {
      cwd: seat.home, net: true, programs: [path.dirname(cmd.file)], binds: [[dir, dir]],
      env: { ...seat.env, CODEX_HOME: seat.home, BRIDGE_AUTH: auth, BRIDGE_CONFIG: configOf(seat), BRIDGE_REWRITE: seat.own ? '0' : '1' },
    });
    const child = spawn(c.file, c.args, { cwd: c.cwd, env: c.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => { try { child.kill('SIGKILL'); } catch {} };
    const undo = [trackMemberProcess(seat.member, kill, c.net), whenNetDown(c.net, kill), off];
    const gone = () => { for (const fn of undo.splice(0)) fn?.(); };
    child.once('error', gone);
    child.once('exit', gone);
    return child;
  } catch (e) { off(); throw e; }
}
