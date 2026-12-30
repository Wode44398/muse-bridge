<script>
  // 选预设，看整段有多长、几种来源各占多少。电脑上点一处让右边的全文翻过去；手机把几种来源的开头摆出来，点开是全文
  import { untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { presetName } from '../../../lib/promptPresets/create.svelte.js';
  import { Act, Pick, Roll, Row, Seg } from '../../ui.js';
  import Course from './Course.svelte';
  import Src from './Src.svelte';
  import { srcKey } from './labels.js';
  import { total as sum } from './segs.js';
  /** k 各节共用的那一份：指着哪一段、怎么翻到全文 */
  let { desk, k, onnew } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { srcs: SRCS, srcName, store: { pp } } = desk.product;
  const L = $derived(desk.segs), total = $derived(desk.total), opts = $derived(pp.list.map((x) => ({ value: x.id, label: presetName(x) })));
  const by = $derived(Object.fromEntries(SRCS.map((c) => [c, sum(L, (x) => x.src === c)])));
  // 手机的开头：每种来源取最有代表性的一段
  const lead = (c) => { const A = L.filter((x) => x.on && x.src === c && x.text), x = c === 'official' ? A.find((q) => q.id === 'body') ?? A[0] : A[0]; return x?.text.replace(/\s+/g, ' ').trim().slice(0, 160) ?? (by[c] ? t('正文中的改动') : ''); };

  // 合计：上一次滚完才滚下一次，连着换预设时数字不会半路掉头
  let shown = $state(untrack(() => total)), busy = 0;
  $effect(() => {
    const n = total, wait = Math.max(0, busy - performance.now()), go = () => { if (untrack(() => shown) !== n) { shown = n; busy = performance.now() + 420; } };
    if (!wait) { go(); return; }
    const id = setTimeout(go, wait); return () => clearTimeout(id);
  });
</script>

<div class="pick">
  {#if opts.length > 4}<Pick start label={t('预设')} options={opts} value={desk.s.id} onchange={desk.pick} />{:else}<Seg tabs label={t('预设')} options={opts} value={desk.s.id} onchange={desk.pick} />{/if}
  <Act onclick={onnew}>{t('新建')}</Act>
</div>

{#if !L.length && desk.error}<Row label={t('无法生成全文')} state="broken" error={desk.error} onretry={desk.again} />
{:else}<div class="fig" role="group" aria-label={t('约 {n} token', { n: total })} aria-busy={!L.length || desk.late}>
  <p class="n" class:wait={!L.length}><small>{t('约')}</small><Roll v={shown} places={5} /><span>{t('token')}</span></p>
  <Course segs={L} full={desk.full} hot={k.hot} onhot={(id) => (k.hot = id)} onpick={(id) => { if (k.side) k.onview(id); k.goto(id); }} />
  {#if k.side}<div class="sts">{#each SRCS as c (c)}<button type="button" class="st" disabled={!by[c]} onpointerenter={(e) => { if (e.pointerType === 'mouse') k.hot = srcKey(c); }} onpointerleave={() => (k.hot = null)} onclick={() => k.onview(srcKey(c))}><Src src={c} /><span>{srcName(c)}</span><b>{by[c]}</b></button>{/each}</div>
  {:else}<div class="pvs">{#each SRCS as c (c)}<button type="button" class="pv" disabled={!by[c]} onclick={() => k.onview(srcKey(c))}><span class="ph"><Src src={c} size={12} /><b>{srcName(c)}</b><i>{by[c]}</i></span><span class="pt">{lead(c) || (L.length ? t('无') : '')}</span></button>{/each}</div>{/if}
</div>
{#if desk.error}<Row label={t('全文未更新')} state="broken" error={desk.error} onretry={desk.again} />
{:else if desk.partsMissing && !k.side}<Row label={t('全文不完整')} state="broken" error={t('未能读取附加说明，合计未包含这一部分。')} onretry={desk.again} />{/if}{/if}

<style>
  .pick { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 38px; }
  .fig { padding: 20px 0 18px; }
  .n { display: flex; align-items: baseline; gap: 8px; font: 300 44px/52px var(--lk-num); transition: opacity 200ms; } .n.wait { opacity: .35; }
  .n small, .n span:last-child { font: 400 14px/20px var(--lk-sans); color: var(--lk-ink2); }
  .n :global(.lk-roll) { margin-left: -.02em; }
  .sts { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 4px 10px; padding-top: 10px; }
  .st { position: relative; display: flex; gap: 6px; align-items: center; font-size: 13px; line-height: 20px; color: var(--lk-ink2); white-space: nowrap; }
  .st::after { content: ''; position: absolute; inset: -10px -8px; }
  .st b { font-weight: 500; color: var(--lk-ink); font-variant-numeric: tabular-nums; } .st:disabled { opacity: .5; }
  .pvs { padding-top: 6px; }
  .pv { display: block; width: 100%; text-align: left; padding: 12px 0; } .pv + .pv { border-top: 1px solid var(--lk-line); }
  .ph { display: flex; align-items: center; gap: 9px; font-size: 13px; line-height: 22px; color: var(--lk-ink2); } .ph b { font: 600 16px/22px var(--lk-serif); color: var(--lk-ink); } .ph i { min-width: 5ch; text-align: right; margin-left: auto; font-style: normal; font-variant-numeric: tabular-nums; }
  .pt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; height: 40px; margin-top: 4px; font-size: 13px; line-height: 20px; color: var(--lk-ink2); overflow-wrap: anywhere; }
  .pv:disabled { opacity: .5; }
</style>
