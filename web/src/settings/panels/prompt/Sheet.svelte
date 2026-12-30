<script>
  // 全文：真正发给模型的那些字，按先后排在一张纸上，跟着左边的改动当场增减。
  // 每一章各有一个吸住的章首，写明来源；右缘的缩略条用同一套花纹，滚到哪里都知道是谁写的
  import { onMount, tick, untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicInOut } from 'svelte/easing';
  import { t } from '../../../lib/i18n.js';
  import { Act, DUR, Empty, SOFT, Spring, clamp, glide, reduced } from '../../ui.js';
  import Outline from './Outline.svelte';
  import Src from './Src.svelte';
  import { partWhy, srcKey } from './labels.js';
  /** desk 状态；at 打开时先到哪一段；layer 占满一层（手机、窄窗口），不是右边那张纸 */
  let { desk, at = '', layer = false } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { name, srcs, srcName, order, fixTip, localTip } = desk.product;
  let peek = $state(''), lit = $state(''), wide = $state({}), sc = $state(), inn = $state(), top = $state(0), total = $state(0), view = $state(0), marks = $state.raw([]), was = $state({});
  const NAME = $derived({ fix: t('固定添加'), body: t('正文'), given: t('附加说明'), notes: t('说明'), mine: t('附加内容'), local: '' });
  const all = $derived(desk.segs.filter((x) => !x.chart));
  /** 随项目而定、这份全文里没有的 */
  const varies = $derived(desk.view?.varies ?? []);
  const C = $derived(order.map((id) => { const L = all.filter((x) => x.part === id); return { id, src: L[0]?.src ?? (id === 'local' ? 'local' : id === 'given' ? 'official' : 'custom'), list: L.filter((x) => x.on || x.id === peek), tok: L.reduce((n, x) => n + (x.on ? x.all ?? x.tok : 0), 0) }; }).filter((c) => c.list.length || (c.id === 'given' && desk.partsMissing) || (c.id === 'local' && varies.length && srcs.includes('local'))));
  const s = $derived(desk.s), official = $derived(desk.view?.official);
  const sub = $derived([s?.body === 'tweak' && official ? t('微调自官方 {v}', { v: official.version }) : s?.body === 'official' && official ? `${name} ${official.version}` : '', desk.dirty ? t('有未保存的更改') : ''].filter(Boolean));
  const dur = () => ({ duration: desk.bulk || reduced() ? 0 : DUR.slow ?? 280, easing: cubicInOut });
  // 改过的句子末尾常带换行：换行留在框外，框不会多出半截空行
  const split = (x) => { const m = /\s*$/.exec(x); return [x.slice(0, m.index), m[0]]; };

  function measure() {
    if (!sc || !inn) return;
    const o = inn.getBoundingClientRect().top; total = sc.scrollHeight; view = sc.clientHeight; top = sc.scrollTop;
    const L = [...inn.querySelectorAll('[data-mark]')].map((e, i) => { const r = e.getBoundingClientRect(); return { id: desk.cur + ':' + i, src: e.dataset.mark, y: r.top - o, h: r.height }; });
    marks = [...L.filter((x) => x.src !== 'custom'), ...L.filter((x) => x.src === 'custom')];   // 改过的画在官方上面
  }
  const HEAD = 46, isSrc = (id) => id.startsWith('src:'), SEG = (id) => `[data-seg="${CSS.escape(id)}"]`;
  const find = (id) => (isSrc(id) ? inn?.querySelector(`[data-ch="${CSS.escape(C.find((c) => srcKey(c.src) === id)?.id ?? '')}"]`) ?? inn?.querySelector(`[data-mark="${id.slice(4)}"]`) : id === 'edit' ? inn?.querySelector(SEG('body') + ' [data-mark="custom"]') : inn?.querySelector(SEG(id)));
  const yOf = (e, id) => { const y = e.getBoundingClientRect().top - inn.getBoundingClientRect().top; return e.matches('[data-ch]') ? y : Math.max(0, y - (e.previousElementSibling?.matches('[data-seg]') || id === 'edit' ? HEAD + (id === 'edit' ? 40 : 0) : HEAD + 2)); };
  let turn = 0;
  // 远的不一路滚过去（几千像素的字飞过去看不清）：直接到附近，字淡入，只走最后一小段
  const travel = (y) => { const d = y - sc.scrollTop; if (Math.abs(d) > view * .8 && !reduced()) { sc.scrollTop = y - Math.sign(d) * 120; ink.jump(0); ink.set(1); } glide(sc, y); };
  /** 去某一段，或某个来源的第一章。关着的那一段临时显示出来，写明未包含 */
  export async function goto(id, { flash = true, now: jump = false } = {}) {
    const x = all.find((q) => q.id === id); if (x?.part === 'local') wide[id] = true; peek = x && !x.on && x.text.trim() ? id : ''; await tick();
    const e = find(id); if (!e) return;
    const y = yOf(e, id); if (jump) sc.scrollTop = y; else travel(y);
    if (flash && (x || id === 'edit')) { const n = ++turn; lit = id; setTimeout(() => { if (n === turn) lit = ''; }, 1500); }
  }
  export const text = () => desk.segs.filter((x) => x.on && x.text).map((x) => x.text).join('\n\n');
  let placed = false;
  onMount(() => { const ro = new ResizeObserver(measure); ro.observe(inn); ro.observe(sc); measure(); return () => ro.disconnect(); });
  $effect(() => { if (placed || !C.length || !inn) return; placed = true; if (at) untrack(() => tick().then(() => goto(at, { now: true, flash: !isSrc(at) && at !== 'body' && at !== 'fix' }))); });
  $effect(() => { void C; void was; void wide; tick().then(measure); });

  // 换预设：纸上的字整张换，淡入；回到开头
  const ink = new Spring(1, { ...SOFT, eps: .004 }); let cur = untrack(() => desk.cur);
  $effect.pre(() => { const c = desk.cur; untrack(() => { if (c === cur) return; cur = c; peek = ''; lit = ''; was = {}; wide = {}; if (sc) sc.scrollTop = 0; if (!reduced()) { ink.jump(0); ink.set(1); } }); });
</script>

<div class="sheet" class:layer role="region" aria-label={t('全文')} aria-busy={desk.late}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="sc" bind:this={sc} tabindex="0" onscroll={() => (top = sc.scrollTop)}>
    <div class="in" bind:this={inn} style:opacity={clamp(ink.v)}>
      {#if !C.length}<div class="wait">{#if desk.error}<Empty text={desk.error} /><Act onclick={desk.again}>{t('重试')}</Act>{:else}<Empty text={t('正在读取官方正文…')} />{/if}</div>{/if}
      {#each C as c (c.id)}<section data-ch={c.id} transition:slide={dur()}>
        <h2><Src src={c.src} size={12} /><b>{srcName(c.src)}</b><span>{[NAME[c.id], ...(c.id === 'body' ? sub : [])].filter(Boolean).join(' · ')}</span>{#if c.id !== 'given' || !desk.partsMissing}<i>{t('约 {n}', { n: c.tok })}</i>{/if}</h2>
        {#if c.id === 'given' && desk.partsMissing}<p class="tip">{t('未能读取附加说明，合计未包含这一部分。')}</p><Act disabled={desk.waiting} onclick={desk.again}>{t('重试')}</Act>{/if}
        {#if c.id === 'local'}<p class="tip">{localTip(desk.s, varies)}</p>{/if}
        {#each c.list as x (x.id)}<div class="sg" data-seg={x.id} data-mark={x.id === 'body' && x.pieces?.length > 1 ? null : x.src} class:lit={lit === x.id} class:off={!x.on} transition:slide={dur()}>
          {#if c.id === 'fix'}<p class="tip">{fixTip(desk.view)}</p>{/if}
          {#if c.id !== 'fix' && c.id !== 'body'}<h3><span>{x.label}{#if x.phoneOnly}<small>{t('仅从手机发起时附带')}</small>{/if}</span><i>{!x.on ? t('未包含') : [partWhy(x.note), x.tok || ''].filter(Boolean).join(' · ')}</i></h3>{/if}
          {#if x.id === 'body' && x.pieces?.length > 1}<p>{#each x.pieces as q, i (i)}{#if q.src === 'custom'}{@const [a, z] = split(q.text)}<span class="own" class:lit={lit === 'edit'} data-mark="custom"
              role="button" tabindex="0" aria-expanded={!!was[i]} aria-label={t('已更改，显示原文')} onclick={() => { if (!getSelection()?.toString()) was = { ...was, [i]: !was[i] }; }} onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); was = { ...was, [i]: !was[i] }; } }}>{a || t('已删去')}</span>{#if was[i]}<del>{q.was ? split(q.was)[0] : t('原文无此内容')}</del>{/if}{z}{:else}<span data-mark="official">{q.text}</span>{/if}{/each}</p>
          {:else if x.text && c.id === 'local'}<p class="at">{x.path}</p><p class:cut={!wide[x.id]}>{x.text}</p><Act aria-expanded={!!wide[x.id]} onclick={() => (wide = { ...wide, [x.id]: !wide[x.id] })}>{wide[x.id] ? t('收起') : t('展开')}</Act>
          {:else if x.text}<p>{x.text}</p>{/if}
        </div>{/each}
      </section>{/each}
    </div>
  </div>
  <Outline of={desk.cur} items={marks} {total} {view} {top} onjump={(y) => travel(y - 80)} ondrag={(y) => (sc.scrollTop = y)} />
</div>

<style>
  .sheet { position: absolute; inset: 0; background: var(--g); --g: var(--lk-raise); border-radius: 18px; box-shadow: var(--lk-shadow); overflow: clip; }
  .sheet.layer { inset: calc(74px + var(--lk-top)) 0 0; --g: var(--lk-sky); border-radius: 0; box-shadow: none; }
  .sc { position: absolute; inset: 0; overflow: hidden auto; scrollbar-width: none; overscroll-behavior: contain; outline: none; }
  .sc::-webkit-scrollbar { display: none; }
  .in { padding: 0 46px 76px 22px; }
  .layer .in { padding: 0 46px calc(40px + var(--lk-bottom)) 20px; }
  .wait { padding-top: 28px; }
  section + section { padding-top: 26px; }
  /* 章首吸住，底下的字在它下面化开，不画横线 */
  h2 { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 8px; height: 46px; margin: 0 -8px; padding: 4px 8px 0; font: 400 13px/20px var(--lk-sans); color: var(--lk-ink2); background: var(--g); white-space: nowrap; }
  h2::after { content: ''; position: absolute; left: 0; right: 0; top: 100%; height: 12px; background: linear-gradient(var(--g), transparent); pointer-events: none; }
  h2 b { font: 600 16px/24px var(--lk-serif); color: var(--lk-ink); }
  h2 span { min-width: 0; overflow: hidden; mask-image: linear-gradient(90deg, #000 calc(100% - 16px), transparent); padding-right: 16px; }
  i { font-style: normal; margin-left: auto; font-variant-numeric: tabular-nums; }
  .sg { padding: 6px 8px 12px; margin: 0 -8px; border-radius: 8px; transition: background 400ms; }
  .lit { background: var(--lk-fill); }
  h3 { display: flex; justify-content: space-between; gap: 16px; font: 500 13px/20px var(--lk-sans); padding-bottom: 2px; }
  h3 i { font-weight: 400; font-size: 12px; color: var(--lk-ink3); white-space: nowrap; }
  h3 small { font-weight: 400; font-size: 12px; color: var(--lk-ink3); margin-left: 10px; }
  p { font-size: 12.5px; line-height: 20px; color: var(--lk-ink2); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; min-height: 20px; }
  .tip { color: var(--lk-ink3); white-space: normal; padding-bottom: 6px; }
  .at { color: var(--lk-ink3); padding-bottom: 4px; }
  .cut { max-height: 100px; overflow: hidden; mask-image: linear-gradient(#000 30%, transparent); }
  .own { color: var(--lk-ink); border-radius: 4px; padding: 1px 3px; margin: 0 -1px; box-shadow: inset 0 0 0 1px var(--lk-ink3); box-decoration-break: clone; -webkit-box-decoration-break: clone; cursor: pointer; transition: background 400ms; }
  .own:focus-visible { box-shadow: inset 0 0 0 1.5px var(--lk-ink); outline: none; }
  del { color: var(--lk-ink3); padding-left: 6px; text-decoration-color: var(--lk-ink3); }
  .off { opacity: .6; }
  .layer p { font-size: 14px; line-height: 23px; } .layer h3 { font-size: 15px; line-height: 22px; }
</style>
