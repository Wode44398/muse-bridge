// 整表保存的页和节：改动先进草稿，由保存条一起提交。草稿放在模块里，在设置里换页不丢、不问，关掉设置才问。
import { SvelteMap } from 'svelte/reactivity';
import { runUserChange } from '../lib/adminUserChange.js';
import { me } from '../lib/state.svelte.js';
import { t } from '../lib/i18n.js';
import { adapterOf, cellOf, complain, splitRef } from './adapters/index.js';
import { hold } from './guard.js';
import { loadPending } from './restart.svelte.js';
import { whoKey } from './who.js';
import { agreed, reason, same } from './write.svelte.js';

/**
 * agreed：这个值已经确认过，没存成再点保存时不重问。
 * unsure：交过一次、不知道写成没有。服务器上可能已经是另一个值，这时改回原来的值也是一处改动，得再交一遍
 * bad：填得不合格的原因，有一格不合格就整页不提交；seen：点过保存了，这时才把原因写出来，边填边报错会催人
 * @typedef {{ page: string, ref: string, at?: import('./manifest/types').At, value: unknown, how: import('./write.svelte.js').How, who: string, agreed?: boolean, unsure?: boolean, bad?: string, seen?: boolean }} Entry
 */
/** @type {SvelteMap<string, Entry>} */
const drafts = new SvelteMap();
/** 没存成的原因，一页一条 @type {SvelteMap<string, string>} */
const errors = new SvelteMap();
/** 正在保存的页：'saving' | 'waiting'（过了 30 秒还没有结果）。一页一个，一页的请求一直没有结果时不拖累别的页 @type {SvelteMap<string, string>} */
const saving = new SvelteMap();
const keyOf = (page, ref, at) => JSON.stringify([page, ref, at?.item || '']);
// 换了账号，上一个人没保存的改动不算数：画出来是泄露，提交出去就成了以新身份改的
const mine = (d) => d?.who === whoKey();
const settledAt = (d) => same(adapterOf(d.ref), splitRef(d.ref)[1], cellOf(d.ref, d.at)?.value, d.value);

/** page 一律写「页[:参数]」，不带标签和行 @param {string} page @param {string} ref @param {import('./manifest/types').At} [at] */
export const draftOf = (page, ref, at) => { const d = drafts.get(keyOf(page, ref, at)); return mine(d) ? d : undefined; };
/** @param {string} page @param {string} ref @param {import('./manifest/types').At | undefined} at @param {unknown} value @param {import('./write.svelte.js').How} [how] 行上写的确认、重启：提交时用 @param {string} [bad] 填得不合格的原因 */
export function setDraft(page, ref, at, value, how = {}, bad = '') {
  const k = keyOf(page, ref, at), unsure = !!draftOf(page, ref, at)?.unsure, d = { page, ref, at, value, how, who: whoKey(), unsure, bad };
  // 改回原来的值就不算改动，保存条跟着收掉。正在保存、上一次不知道写成没有时除外：屏幕上的「原值」说明不了服务器上是什么
  if (!draftBusy(page) && !unsure && settledAt(d)) drafts.delete(k); else drafts.set(k, d);
  if (!of(page).some(([, x]) => x.unsure)) errors.delete(page);
}
/** 点过保存以后，这一格为什么不合格 */
export const draftBad = (page, ref, at) => { const d = draftOf(page, ref, at); return d?.seen ? d.bad || '' : ''; };
const of = (page) => [...drafts].filter(([, d]) => mine(d) && (!page || d.page === page));
export const draftCount = (page) => of(page).length;
export const draftBusy = (page) => saving.has(page);
/** 请求发出去很久了还没有结果 */
export const draftWaiting = (page) => saving.get(page) === 'waiting';
export const draftError = (page) => errors.get(page) || '';
export function discardDraft(page) {
  const list = of(page);
  for (const [k] of list) drafts.delete(k);
  if (page) errors.delete(page); else errors.clear();
  // 不知道写成没有的：画着的可能已经是旧值，重读一遍
  for (const a of new Set(list.filter(([, d]) => d.unsure).map(([, d]) => adapterOf(d.ref)))) reread(a);
}
/** 换了人：别人的草稿扔掉。只是登录失效的先留着，重新登录后还是他就接着改；这期间 mine() 不认，画不出来也交不出去 */
export function dropForeign() { if (me.kind === 'none') return; for (const [k, d] of [...drafts]) if (!mine(d)) { drafts.delete(k); errors.delete(d.page); } }
/** @param {import('./manifest/types').Adapter} a */
const reread = (a) => Promise.resolve().then(() => a.load(true)).catch(() => false);

/** 提交这一页的草稿。回假：没存成或没答应，草稿还在，原因在保存条上 @param {string} page */
export async function saveDraft(page) {
  if (saving.has(page)) return false;
  const wrong = of(page).filter(([, d]) => d.bad);
  if (wrong.length) { for (const [k, d] of wrong) drafts.set(k, { ...d, seen: true }); return false; }
  saving.set(page, 'saving'); errors.delete(page);
  try {
    // 要确认的先逐项问完再发：发到一半才问，答应不答应前面的都已经改了
    for (const [, d] of of(page)) {
      if (d.agreed) continue;
      if (!(await agreed(adapterOf(d.ref), splitRef(d.ref)[1], d.value, d.at, d.how))) return false;
      d.agreed = true;
    }
    for (const list of group(of(page), ([, d]) => splitRef(d.ref)[0] + '|' + (d.at?.item || ''))) if (!(await submit(page, list))) return false;
    return true;
  } catch (e) { errors.set(page, String(/** @type {any} */ (e)?.message || e)); return false; } finally { saving.delete(page); }
}
/** 同一个适配层、同一个对象的一起交 @param {string} page @param {[string, Entry][]} list */
async function submit(page, list) {
  // 交到一半换了账号：剩下的不能以新身份发出去
  const ours = () => list.every(([, d]) => mine(d));
  if (!ours()) return false;
  const a = adapterOf(list[0][1].ref), at = list[0][1].at, patch = Object.fromEntries(list.map(([, d]) => [splitRef(d.ref)[1], d.value]));
  const again = () => reread(a), holds = () => list.every(([, d]) => settledAt(d));
  let broken = null, done;
  const late = new Promise((r) => { done = r; });
  let r = await runUserChange({
    send: async () => {
      if (a.sendAll) return a.sendAll(patch, at);
      let last = {};
      for (const [k, v] of Object.entries(patch)) { if (!ours()) throw Object.assign(new Error('who'), { rejected: true }); last = await a.send(k, v, at); }
      return last;
    },
    apply: (reply) => { try { for (const [k, v] of Object.entries(patch)) a.apply?.(k, v, reply, at); } catch (e) { broken = e; } },
    reread: again, holds, mark: (v) => { if (v === 'waiting' || v === 'saving') saving.set(page, v); }, onLate: (x) => done(x),
  });
  if (r.outcome === 'waiting') r = await late;   // 占着不放：它随时可能生效，这时再发一次，后到的会把新值盖掉
  if (!ours()) return false;
  // 服务器写成了、回答没看懂：读一遍为准，同 write.svelte.js 的 once()
  if (broken) complain(`${a.id}：适配层的 apply() 出错：${broken?.message || broken}`);   // i18n-ignore
  if (r.outcome === 'unverified' || (broken && !((await again()) && holds()))) {
    errors.set(page, t('尚未核实是否已保存，请重试'));
    for (const [k] of list) { const now = drafts.get(k); if (mine(now)) drafts.set(k, { ...now, unsure: true }); }
    return false;
  }
  const saved = r.outcome === 'saved', gone = [];
  if (!saved) errors.set(page, reason(a, r.error));
  // 逐项发的，前面几项可能已经成了；没有 apply 的，屏幕上还是旧值。都要等重读回来再比
  const fresh = (saved && !!a.apply) || await again();
  for (const [k, d] of list) {
    const now = drafts.get(k);
    if (!mine(now)) continue;
    // 保存期间又改过的留着：那是还没提交的新改动。改回来和现在的值一样的不算
    if (saved ? now === d || (fresh && settledAt(now)) : fresh && settledAt(now)) { drafts.delete(k); gone.push(d); }
    else if (now.unsure && fresh) drafts.set(k, { ...now, unsure: false });
  }
  if ((saved ? list.map(([, d]) => d) : gone).some((d) => d.how?.restart)) loadPending();
  return saved;
}
function group(list, by) { const m = new Map(); for (const x of list) { const k = by(x); m.set(k, [...(m.get(k) || []), x]); } return m.values(); }

/** 外壳挂着时登记：关设置前问一次 */
export const guardDrafts = () => hold({
  until: 'close',
  dirty: () => of('').length > 0,
  async save() { for (const page of new Set(of('').map(([, d]) => d.page))) if (!(await saveDraft(page))) return false; return true; },
  discard: () => discardDraft(''),
});
