// 三个子命令的编排：拼好配置、状态目录、锁和真实环境，交给 request / status / 执行者。
import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolveConfig, executorArgs } from './config.mjs';
import { createStore, readJson } from './store.mjs';
import { createLock } from './lock.mjs';
import { realProc } from './proc.mjs';
import { createRealEnv } from './real-env.mjs';
import { spawnDetached, applyEnvFile } from './spawn.mjs';
import { request, formatRequest, confirmExecutor } from './request.mjs';
import { status } from './status.mjs';
import { runExecutor } from './executor.mjs';

export async function main(cmd, opts, { self }) {
  if (cmd === 'run' && opts['state-dir']) {
    // 执行者经 WMI 起来，环境是注册表里的默认值：先换上登记方留下的 PATH / TEMP，再推导别的
    applyEnvFile(process.env, path.join(opts['state-dir'], 'executor-env.json'), readJson);
  }
  const cfg = resolveConfig(opts);
  const store = createStore(cfg.stateDir);
  const lock = createLock(store.lockFile, realProc);
  const env = createRealEnv(cfg, { store });

  if (cmd === 'request') {
    // 从功能分支的工作树里登记时，执行者也要跑主目录里的这份脚本，不跑功能分支上的
    const mainScript = path.join(cfg.repo, 'scripts', 'release.mjs');
    const script = existsSync(mainScript) ? mainScript : self;
    const spawnExecutor = () => spawnDetached({ script, args: executorArgs(cfg), cwd: cfg.repo, envFile: store.envFile });
    const r = await request({ cfg, env, store, lock, spawnExecutor, opts });
    if (r.started?.ok) r.confirm = await confirmExecutor({ store, lock, ticketId: r.ticket.id, since: r.spawnedAt });
    console.log(formatRequest(r, 'scripts/release.mjs', cfg));
  } else if (cmd === 'status') {
    console.log(await status({ cfg, env, store, lock, arg: opts._[1] }));
  } else if (cmd === 'run') {
    const r = await runExecutor({ env, store, lock, cfg });
    console.log(r.held ? '已有执行者在跑，这次不接手' : `执行者退出：续出 ${r.resumed} 版，新出 ${r.batches} 版（详见 ${store.executorLog}）`);
  } else {
    console.log('用法：node scripts/release.mjs request --title … --notes-file … | status [票据|提交] | run（见文件头）');
    process.exitCode = cmd ? 2 : 0;
  }
}
