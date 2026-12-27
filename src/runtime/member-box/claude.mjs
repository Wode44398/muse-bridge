// 成员的 Claude CLI 在他的沙箱里起：经 SDK 的 spawnClaudeCodeProcess 换掉起进程那一步，别的参数照旧。
import path from 'node:path';
import { cliAtLeast } from '../claude-cli.mjs';
import { whenNetDown } from './net.mjs';
import { boxCommand, boxed, trackMemberProcess } from './spawn.mjs';
import { spawn } from 'node:child_process';

// 进程起来时叫一声 fn(成员, { env, kill })，回的函数在它退出时调（member-accounts 用它占着服主账号的代签资格、记下谁手里拿着自己的令牌）
let onStart = () => () => {};
export function setClaudeSpawnHook(fn) { onStart = fn; }

/**
 * 并进 query() 选项的那一份；不进沙箱的身份返回 {}。调用前先 await readyBox(ctx)。
 * @param {object} ctx
 * @param {{ readable?: string[] }} [o] 沙箱里另外要读得到的目录（全服扩展、他自己的技能）
 */
export function boxedClaudeOptions(ctx, { readable = [] } = {}) {
  const id = boxed(ctx);
  if (!id) return {};
  return {
    // 设置走 stdin，不进命令行参数（老版本读不了 stdin 里的那份）
    settingsDelivery: cliAtLeast('2.1.327') ? 'initialize' : 'argv',
    spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
      // env 已经是照沙箱拼好的（claudeEngineEnv），SDK 只往里加它自己的几个标记
      const c = boxCommand(id, command, args, { cwd, net: true, programs: [path.dirname(command)], readable, env });
      const child = spawn(c.file, c.args, { cwd: c.cwd, env: c.env, stdio: ['pipe', 'pipe', 'pipe'] });
      const kill = () => { try { child.kill('SIGKILL'); } catch {} };
      const untrack = trackMemberProcess(id, kill, c.net), deaf = whenNetDown(c.net, kill);
      const off = () => { untrack(); deaf(); };
      const release = onStart(id, { env, kill });
      let tail = '';
      child.stderr.on('data', (d) => { tail = (tail + d).slice(-2000); });
      child.once('error', () => { off(); release(); });
      child.once('exit', (code) => {
        off();
        release();
        // 沙箱自己起不来时 CLI 一个字都没说，原因只在 stderr 里
        if (code && /^(bwrap|nsenter):/m.test(tail)) console.error(`[member-box] ${id} 的 Claude 没起来：${tail.trim().slice(-400)}`);
      });
      if (signal) {
        if (signal.aborted) kill(); else signal.addEventListener('abort', kill, { once: true });
      }
      return child;
    },
  };
}
