// 一个只读接口在本机的一份：读到的值、读得怎么样、给适配层的单元格。几个适配层、几页共用同一份，不各读各的。
// 三种结果分得开：读到了；服务器没有这一项或这个身份读不到（401、403、404，值是 null）；没读到（断网、超时、5xx，有旧的就留着旧的）。
import { answered } from '../../lib/latestRead.js';
import { ui } from '../../lib/state.svelte.js';
import { checkLogin } from '../login.js';
import { whoKey } from '../who.js';

const NONE = [401, 403, 404];
const TIMEOUT = 30_000;

/** @param {() => Promise<any>} get @param {{ fresh?: number }} [o] fresh：多久以内读过的不重读（毫秒），fresh 读法不受它限制 */
export function createSource(get, { fresh = 3000 } = {}) {
  // 换了人，上一个人的数据不能露出来：按身份认，不对就当没读过
  let cur = $state.raw({ who: '', v: /** @type {any} */ (undefined), err: false, at: 0 }), asking = $state(false);
  let going = /** @type {Promise<boolean> | null} */ (null), goingWho = '';
  let puts = 0;   // 换上过几次写操作带回来的新数据
  const mine = () => cur.who === whoKey();
  function start() {
    const who = whoKey(), n = puts;
    goingWho = who; asking = true;
    const p = (async () => {
      let next;
      let timer;
      try {
        const v = answered(await Promise.race([get(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), TIMEOUT); })]));
        next = { who, v: v ?? null, err: false, at: Date.now() };
      } catch (e) {
        checkLogin(e);
        next = NONE.includes(e?.status) ? { who, v: null, err: false, at: Date.now() } : { who, v: cur.who === who ? cur.v : undefined, err: true, at: cur.who === who ? cur.at : 0 };
      } finally { clearTimeout(timer); }
      if (whoKey() !== who) return false;
      if (puts !== n) return true;   // 读的途中写成了一次：手上的更新，读回来的可能是写之前的样子
      cur = next;
      return !next.err;
    })();
    going = p;
    p.finally(() => { if (going === p) { going = null; asking = false; } });
    return p;
  }
  return {
    get value() { return mine() ? cur.v : undefined; },
    get at() { return mine() ? cur.at : 0; },
    /** @returns {import('../manifest/types').Cell['load']} */
    get load() {
      if (!mine()) return asking ? 'loading' : 'idle';
      if (cur.v === undefined) return cur.err ? 'failed' : 'loading';   // 重试的时候还算失败：页顶那条提示不闪走再回来
      return cur.err || (ui.offline && cur.v !== null) ? 'stale' : 'ready';
    },
    /** 取一次。fresh：要的是此刻之后的数据，已经在路上的那次不算（刚写完） */
    read(force = false) {
      if (going && goingWho === whoKey()) return force ? going.then(() => (going || start())) : going;
      if (!force && mine() && !cur.err && Date.now() - cur.at < fresh) return Promise.resolve(true);
      return start();
    },
    /** 服务器回了新的一份，直接换上 */
    put(v) { puts++; cur = { who: whoKey(), v, err: false, at: Date.now() }; },
    /**
     * 从这份数据里取一格。pick 回 null / undefined 都是「服务器没给」，这一行不出
     * @param {(v: any) => unknown} pick @param {(value: any, v: any) => Partial<import('../manifest/types').Cell>} [more] @returns {import('../manifest/types').Cell | null}
     */
    cell(pick, more) {
      const v = this.value;
      if (v === undefined) return { value: undefined, state: 'ok', load: this.load };
      const x = v === null ? null : pick(v);
      return x === null || x === undefined ? null : { value: x, state: 'ok', load: this.load, ...more?.(x, v) };
    },
  };
}
/** 几份一起读，都读到才算 @param {ReturnType<typeof createSource>[]} list @param {boolean} [force] */
export const readAll = (list, force) => Promise.all(list.map((s) => s.read(force))).then((r) => r.every(Boolean));

/** 几份里最差的那个：任何一份没读到，合起来的数就不能当准 @param {{ load: string }[]} list @returns {import('../manifest/types').Cell['load']} */
export const worst = (list) => /** @type {any} */ (['failed', 'stale', 'loading', 'idle'].find((x) => list.some((s) => s.load === x)) || 'ready');

/**
 * 页面在场时按间隔重读；窗口在后台时不读，回到前台补一次。回收尾函数。
 * every 每秒现看：第一次读回来以后、安排了重启以后间隔会变短，不能等上一次的长间隔走完才算数 @param {() => unknown} run @param {() => number} every
 */
export function poll(run, every) {
  let last = Date.now();
  const tick = () => { if (document.hidden || ui.offline || Date.now() - last < every()) return; last = Date.now(); run(); };
  const timer = setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
}
