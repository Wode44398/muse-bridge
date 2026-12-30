// 同一个数据根上可能同时有几个服务进程：调试实例、没抢到端口却没退出的第二份正式服务。
// 盘上没结束的任务只能由一个进程接手，否则排着的会被提交两次、在跑的会被误标中断。靠两样东西分清：
//   · 进程标记 running/<编号>.json：每条没结束的任务记着归哪个进程（job.by），那个进程确实没了才许别人接手；
//   · 提交标记 running/claims/<任务号>：排过队的任务请求上游之前独占创建。两个进程怎么抢，也只有一个能提交。
// 这两样都放在数据目录里，管不到复制出去的那一份：标记不再续期、提交标记各是一份，两边都会去提交。
// 所以排队的任务还记着受理时的数据目录（homeOf），对不上就不接着提交。
// 提交标记不随任务结束删除：别的进程手里可能还是「排队中」的旧样子，过期（30 天）才清。

import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { STUDIO_DIR } from '@bridge/core/runtime/studio-settings.mjs';

const DIR = path.join(STUDIO_DIR, 'running');
const CLAIMS = path.join(DIR, 'claims');
const BEAT_MS = 10_000;
// 按「连着几次没动静」算，不按时间差算：电脑睡醒后所有标记都是几小时前的，那时谁都没死
const STALE_BEATS = 4;
// 非正式实例多等一会儿：正式服务重启只要几十秒，不能趁这个空档把它的队列接走
const STANDBY_BEATS = 6;
const DAY = 86_400_000;

let me = null, timer = null, standby = false;
const watched = new Map();   // 编号 → { mark, still, dead }
const listeners = new Set();
const fileOf = (id) => path.join(DIR, id + '.json');
// 头一次受理任务就会建 running/：进程启动时还没有它，说明盘上的任务记录都是旧版写的
let fresh = !existsSync(DIR);
/** 从没有进程标记的旧版升上来后的头一次运行：旧记录里没有幂等键，也没有排队的任务。 */
export const firstRun = () => fresh;

function sweep(dir, days) {
  try {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, d.name);
      if (d.isFile() && Date.now() - statSync(f).mtimeMs > days * DAY) rmSync(f, { force: true });
    }
  } catch {}
}
function mark() {
  try { mkdirSync(DIR, { recursive: true }); writeFileSync(fileOf(me), JSON.stringify({ pid: process.pid, host: hostname() })); }
  catch (e) { console.error('[studio] 进程标记写入失败：', e?.code || e?.message || e); }
}
/** 本进程的编号；第一次用到时登记并开始续期。 */
export function self() {
  if (me) return me;
  me = randomUUID();
  mark();
  sweep(DIR, 2); sweep(CLAIMS, 30);
  timer = setInterval(beat, BEAT_MS);
  timer.unref?.();
  return me;
}
function beat() {
  if (me) try { const now = new Date(); utimesSync(fileOf(me), now, now); } catch { mark(); }
  for (const id of watched.keys()) { const was = watched.get(id).mark, w = look(id); if (w.mark === was) w.still++; }
  for (const fn of listeners) try { fn(); } catch (e) { console.error('[studio] 接手任务失败：', e?.message || e); }
}
/** 每次续期后调一次：留给任务表看有没有可以接手的。 */
export const onBeat = (fn) => { listeners.add(fn); };
export const setStandby = (v) => { standby = !!v; };

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code !== 'ESRCH'; } };
function probe(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return { mark: 'none', dead: true };   // 没记归属的旧记录
  let raw, at;
  try { raw = readFileSync(fileOf(id), 'utf8'); at = String(statSync(fileOf(id)).mtimeMs); }
  catch (e) { return e?.code === 'ENOENT' ? { mark: 'none', dead: true } : { mark: Symbol('unknown'), dead: false }; }
  let o = null;
  try { o = JSON.parse(raw); } catch {}
  // 进程号只在同一台机器上有意义。和本进程同号的只能是以前的：容器重启后进程号常常一样
  return { mark: at, dead: !!o && o.host === hostname() && (o.pid === process.pid || !pidAlive(o.pid)) };
}
function look(id) {
  const w = watched.get(id) || { mark: undefined, still: 0, dead: false }, now = probe(id);
  if (now.mark !== w.mark) w.still = 0;
  Object.assign(w, now);
  watched.set(id, w);
  return w;
}
/** 这个进程确实没了，它名下没结束的任务可以接手。拿不准时回 false，过几次续期再看。 */
export function gone(id) {
  id = String(id || '');
  if (id === self()) return false;
  const w = look(id);
  if (standby) return w.still >= STANDBY_BEATS;
  return w.dead || w.still >= STALE_BEATS;
}

/**
 * 这份数据的记号：提交标记所在目录的位置，加文件系统给它的编号。取不到回 ''，算对不上。
 * 用这个目录而不是整个数据目录：能不能接着提交，只取决于提交标记还是不是受理时的那一批。删掉数据再还原，
 * 哪怕外层目录原样留着，这一层也是新建的，编号不同。
 * 管不到的：目录都留着、只把文件换回备份里的样子（镜像式同步），以及路径与编号都一样的整机克隆。
 */
export function homeOf() {
  let dir = CLAIMS;
  try { mkdirSync(dir, { recursive: true }); } catch {}
  try { dir = realpathSync.native(dir); } catch {}   // 个别虚拟盘不支持取真实路径，用原样的
  try {
    const { ino } = statSync(dir, { bigint: true });   // Windows 上也有区分大小写的目录，小写只用来比位置
    return createHash('sha256').update(`${process.platform === 'win32' ? dir.toLowerCase() : dir}|${ino}`).digest('hex').slice(0, 16);
  } catch { return ''; }
}

/** 请求上游之前占下这个任务的提交权：'ok' 归本进程；'taken' 已经有进程提交过；'' 写不进盘。 */
export function claimSubmit(jobId) {
  try {
    mkdirSync(CLAIMS, { recursive: true });
    closeSync(openSync(path.join(CLAIMS, jobId), 'wx'));
    return 'ok';
  } catch (e) { return e?.code === 'EEXIST' ? 'taken' : ''; }
}
/** 占下了但确定没有请求上游：让出来，之后还能重新开跑。 */
export function releaseSubmit(jobId) { try { rmSync(path.join(CLAIMS, jobId), { force: true }); } catch {} }
/** 有没有进程占过提交权（可能已经请求过上游）。 */
export const claimedSubmit = (jobId) => existsSync(path.join(CLAIMS, jobId));

/** 单测：当成换了一个进程；beatForTests 代替等 10 秒。 */
export function _resetInstanceForTests() { clearInterval(timer); me = null; timer = null; standby = false; watched.clear(); fresh = !existsSync(DIR); }
export const _beatForTests = beat;
