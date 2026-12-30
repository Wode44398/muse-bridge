// 成员的会话库（sqlite）在他写得到的目录里：直接在服务进程里打开，等于拿他摆弄过的文件去喂数据库引擎，目录护栏也管不到不经 node:fs 的打开。
// 所以在他自己的沙箱里开一个小进程读（db-worker.mjs），闲一分钟就停。它回什么都不全信：只收几个数字，说错了也只影响他自己看到的状态。
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { boxed, memberSpawn } from '@bridge/core/runtime/member-box.mjs';

const WORKER = fileURLToPath(new URL('./db-worker.mjs', import.meta.url)), SHARED = fileURLToPath(new URL('../db-activity.mjs', import.meta.url));
const IDLE_MS = 60_000, WAIT_MS = 5000, MAX_STEPS = 2000;
const stop = (member, r) => { if (readers.get(member) === r) readers.delete(member); try { r.child.kill('SIGKILL'); } catch {} };   // 先摘掉：退干净之前又有人问，另起一个

let start = (member) => memberSpawn(member, process.execPath, ['--no-warnings', WORKER], { stdio: ['pipe', 'pipe', 'ignore'] }, { readable: [WORKER, SHARED] });
/** 测试用：没有沙箱的平台上直接起。 */
export function _setDbStartForTest(fn) { stopDbReaders(); start = fn; }

/** 这个库要不要拿到沙箱里读。 */
export const readsInBox = (file) => !!boxed(file);

const int = (v) => (Number.isInteger(v) ? v : -1), ints = (v) => (Array.isArray(v) ? v.filter(Number.isInteger).slice(0, MAX_STEPS) : []);
const clean = (r) => (r?.exists !== true ? null : {
  exists: true, totalSteps: int(r.totalSteps), activeSteps: int(r.activeSteps), waitingSteps: int(r.waitingSteps),
  activeStepIdxs: ints(r.activeStepIdxs), activeTurnStepIdxs: ints(r.activeTurnStepIdxs), waitingStepIdxs: ints(r.waitingStepIdxs),
  hasActiveSteps: r.hasActiveSteps === true, hasRunning: r.hasRunning === true, hasWaiting: r.hasWaiting === true, lastIdx: int(r.lastIdx), lastStatus: int(r.lastStatus), maxPlannerIdx: int(r.maxPlannerIdx),
  turnStepAt: Math.max(0, int(r.turnStepAt)),
});

const readers = new Map();   // 成员 → { child, wait: Map(序号 → 回调), n, timer }
function readerOf(member) {
  let r = readers.get(member);
  if (r) return r;
  const child = start(member);
  r = { child, wait: new Map(), n: 0, timer: null };
  readers.set(member, r);
  const gone = () => { clearTimeout(r.timer); if (readers.get(member) === r) readers.delete(member); for (const fn of r.wait.values()) fn(null); r.wait.clear(); };
  child.once('error', gone);
  child.once('exit', gone);
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; } const fn = r.wait.get(m.n); r.wait.delete(m.n); fn?.(clean(m.res)); });
  return r;
}
/** 问一个库；读不到、等太久回 null。 */
export function askActivity(file) {
  return new Promise((resolve) => {
    const member = boxed(file);
    let r;
    try { r = readerOf(member); } catch { resolve(null); return; }
    const n = ++r.n, t = setTimeout(() => { r.wait.delete(n); resolve(null); }, WAIT_MS);
    r.wait.set(n, (v) => { clearTimeout(t); resolve(v); });
    clearTimeout(r.timer);
    r.timer = setTimeout(() => stop(member, r), IDLE_MS);
    r.timer.unref?.();
    r.child.stdin.write(JSON.stringify({ n, file }) + '\n');
  });
}
export function stopDbReaders(member = '') { for (const [m, r] of [...readers]) if (!member || m === member) stop(m, r); }
