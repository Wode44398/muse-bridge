// 一个适配层要读几样东西时，各记各的成败。同一样正在读就等那一次；写入之前发出的读，带回来的可能是旧值，写完先 outdate()，它回来了也不采用。
// 没有这个接口、这个身份读不了（401、403、404）不是读取失败，记成 none：那几行不出，不说「读取失败」。
import { withTimeout } from '../../lib/adminUserChange.js';
import { answered } from '../../lib/latestRead.js';
import { checkLogin } from '../login.js';

const NONE = [401, 403, 404];
const TIMEOUT = 30_000;

/** @template {string} K @param {K[]} keys */
export function createReads(keys) {
  /** @type {Record<string, 'idle' | 'loading' | 'ready' | 'failed' | 'none'>} */
  const got = $state(Object.fromEntries(keys.map((k) => [k, 'idle'])));
  /** @type {Record<string, Promise<boolean>>} */
  const going = {};
  /** @type {Record<string, number>} */
  const seq = {};
  /** @type {Record<string, number>} */
  const when = {};
  return {
    got,
    /** 回真：屏幕上已是新数据 @param {K} k @param {() => Promise<any>} fetch @param {(r: any) => void} put @param {() => void} [none] 读不了时把手上的旧数据清掉 @returns {Promise<boolean>} */
    read(k, fetch, put, none) {
      if (k in going) return going[k];
      const n = (seq[k] = (seq[k] || 0) + 1), mine = () => seq[k] === n;
      if (got[k] === 'idle' || got[k] === 'none') got[k] = 'loading';
      // 请求自己不会超时：一直没有回音的，到点算没读到，页上才有重试可点
      const p = withTimeout(fetch(), TIMEOUT).then(answered).then((r) => { if (mine()) { put(r); got[k] = 'ready'; when[k] = Date.now(); } return true; }, (e) => {
        if (!mine()) return false;
        checkLogin(e);
        if (!NONE.includes(e?.status)) { got[k] = 'failed'; return false; }
        none?.(); got[k] = 'none';
        return true;
      }).finally(() => { if (going[k] === p) delete going[k]; });
      return (going[k] = p);
    },
    /** @param {K[]} ks */
    outdate(...ks) { for (const k of ks) { seq[k] = (seq[k] || 0) + 1; delete going[k]; when[k] = Date.now(); } },
    /** 手上这一份最后一次读到、写过是什么时候。别处读到的同一份，请求发出得比它晚才算更新 @param {K} k */
    at: (k) => when[k] || 0,
    /** 单元格的 load。有上次的快照时：读取失败算旧数据，还没读完就先照着画 @param {K} k @param {boolean} have @returns {import('../manifest/types').Cell['load']} */
    load: (k, have) => (got[k] === 'failed' ? (have ? 'stale' : 'failed') : got[k] === 'ready' || got[k] === 'none' || have ? 'ready' : 'loading'),
  };
}
