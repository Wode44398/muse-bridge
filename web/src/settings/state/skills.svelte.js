// 技能与连接器：列表和每个详情各是一页，共用这一份数据。换了人就换一份，上一个人的不留。
import { me } from '../../lib/state.svelte.js';
import { ExtStore } from '../../lib/extStore.svelte.js';
import { whoKey } from '../who.js';

/** @typedef {{ k: 'item', id: string } | { k: 'pkg', pkg: string } | { k: 'mk', kind: string, key: string }} Seen 看的是哪一个：装好的一项、一整包、市场里的一条 */

let cur = /** @type {{ who: string, store: ExtStore } | null} */ (null);
export function skills() {
  const who = whoKey();
  if (cur?.who !== who) { cur?.store.stop(); cur = { who, store: new ExtStore(me.kind === 'user') }; }
  return cur.store;
}
/** 地址里的参数 @param {Seen} v */
export const seenArg = (v) => (v.k === 'item' ? `item:${v.id}` : v.k === 'pkg' ? `pkg:${v.pkg}` : `mk:${v.kind}:${v.key}`);
/** @param {string} [arg] @returns {Seen | null} */
export function parseSeen(arg = '') {
  const [, k, rest] = /^(item|pkg|mk):(.+)$/s.exec(arg) || [];
  if (k === 'item') return { k, id: rest };
  if (k === 'pkg') return { k, pkg: rest };
  if (k === 'mk') { const i = rest.indexOf(':'); return i > 0 ? { k, kind: rest.slice(0, i), key: rest.slice(i + 1) } : null; }
  return null;
}
/** 市场里的那一条。skillpack 是整包的技能，在插件那一列里 @param {ExtStore} S @param {{ kind: string, key: string }} v */
export const entryOf = (S, v) => ((v.kind === 'skill' ? S.mk?.skills : v.kind === 'connector' ? S.mk?.connectors : S.mk?.plugins) || []).find((x) => x.key === v.key) || null;
