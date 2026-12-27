// 成员那边的会话库（sqlite）里删旧行：库在他写得到的目录里，直接在服务进程里打开它，等于拿他摆弄过的文件去喂数据库引擎，
// 目录护栏也管不到不经 node:fs 的打开。放进他自己的沙箱里做，跑的是同一段代码（pool/rollout-rewrite.mjs）。
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { memberExecFile } from '@bridge/core/runtime/member-box.mjs';

const SCRIPT = fileURLToPath(new URL('../pool/rollout-rewrite.mjs', import.meta.url));
const RUN = `import { pathToFileURL } from 'node:url';
const [file, home, id] = process.argv.slice(1);
process.stdout.write(JSON.stringify((await import(pathToFileURL(file).href)).purgeThreadRows(home, id)));`;
const FAILED = { removed: 0, locked: [], failed: ['会话库'] };

let exec = memberExecFile;
export function _setExecForTest(fn) { exec = fn || memberExecFile; }

/** 同 purgeThreadRows；还没有库（这个号头一次用）就什么都不做。 */
export async function purgeInBox(seat, threadId) {
  let names = [];
  try { names = readdirSync(seat.home); } catch {}
  if (!names.some((n) => n.endsWith('.sqlite'))) return { removed: 0, locked: [], failed: [] };
  return new Promise((resolve) => {
    exec(seat.member, process.execPath, ['--no-warnings', '--input-type=module', '-e', RUN, SCRIPT, seat.home, threadId], { timeout: 20_000, cwd: seat.home, box: { readable: [SCRIPT] } }, (e, out) => {
      try { const r = JSON.parse(String(out)); resolve(e || !Array.isArray(r.locked) || !Array.isArray(r.failed) ? FAILED : { removed: Number(r.removed) || 0, locked: r.locked.slice(0, 9).map(String), failed: r.failed.slice(0, 9).map(String) }); }
      catch { resolve(FAILED); }
    });
  });
}
