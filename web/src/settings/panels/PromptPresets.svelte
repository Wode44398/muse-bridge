<script>
  // 系统提示词：左边选预设、改设置，电脑上右边一直摆着真正发出去的全文；放不下两栏的，全文往里一层。
  // 正文的编辑页也在里层：手机整页推入、左缘拖着返回，电脑交叉淡入。各节自己在 prompt/ 里，这里只管编排。
  // 哪一家的由 product 给（prompt/claude.js；扩展的在 settings/ext/<家>/prompt-product.js），没给就是 Claude Code
  import { onMount, tick, untrack } from 'svelte';
  import { copyText } from '../../lib/clipboard.js';
  import { t } from '../../lib/i18n.js';
  import { presetError, presetName } from '../../lib/promptPresets/create.svelte.js';
  import { Back, Fab, Float, PULL, PUSH, Page, Pop, Row, SOFT, SaveBar, Spring, clamp, edgeBack, glide, openLayer, useLook, usePage } from '../ui.js';
  import { useShell } from '../shell/ctx.js';
  import Body from './prompt/Body.svelte';
  import Edit from './prompt/Edit.svelte';
  import Extras from './prompt/Extras.svelte';
  import Figure from './prompt/Figure.svelte';
  import New from './prompt/New.svelte';
  import Notes from './prompt/Notes.svelte';
  import Preview from './prompt/Preview.svelte';
  import Scope from './prompt/Scope.svelte';
  import Sheet from './prompt/Sheet.svelte';
  import { claudeProduct } from './prompt/claude.js';
  import { createDesk } from './prompt/desk.svelte.js';
  import { outside, recede } from './prompt/outside.js';

  /** @type {{ product?: typeof claudeProduct }} */
  let { product = claudeProduct } = $props();
  // svelte-ignore state_referenced_locally
  const lk = useLook(), pg = usePage(), { page } = useShell(), desk = createDesk(product), { pp } = desk.product.store;
  const phone = $derived(lk.phone), aside = $derived(pg.aside ?? 0);
  let models = $state.raw(null), projects = $state.raw(null), failed = $state(''), root = $state(), paper = $state(), sheet = $state(), top = $state(), eye = $state(), making = $state(false), copied = $state(false), tab = $state('edit'), at2 = $state(0);
  /** 各节共用：指着哪一段、哪一行亮一下、哪几组展开 */
  const k = $state({ hot: null, flash: '', open: {}, still: false, get side() { return aside > 0; }, onview: (at) => open('full', at), onedit: () => { tab = 'edit'; open('edit'); }, goto });

  desk.watch();
  async function load() {
    failed = '';
    try { const [, m] = await Promise.all([desk.product.store.loadPresets(), desk.product.models()]); models = m.list; if (!desk.model) { if (m.first) desk.model = m.first; else desk.anyModel(); } } catch (e) { failed = presetError(e); }
  }
  onMount(load);
  $effect(() => page?.hold({ dirty: () => desk.dirtyAll, save: desk.saveAll, discard: desk.forgetAll }));

  /* —— 里层 —— */

  let view = $state.raw(null), aim = $state(0);
  const go = new Spring(0, PUSH), p = $derived(clamp(go.v)), soft = { ...SOFT, eps: .002 };
  async function open(kind, at = 'body') {
    if (kind === 'full' && aside) { paper?.goto(at); return; }
    if (!view) from = document.activeElement;
    view = { kind, at, n: Date.now(), id: desk.s?.id + ':' + desk.s?.body }; at2 = 0; aim = 1;
    await tick(); go.set(1, { o: phone ? PUSH : soft });
    // 底下那一页接着就不可操作了：焦点先跟到这一层，键盘和读屏才接得上
    const h = top?.querySelector('h1, h2'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }
  /** 从哪一行进来的：收起以后焦点还给它 @type {Element | null} */
  let from = null;
  function home() {
    // 「查看全文」在里层打开时撤掉了，回来的是新的一个
    const e = from?.isConnected ? from : eye?.querySelector('button'), now = document.activeElement; from = null;
    if (e instanceof HTMLElement && (!now || now === document.body)) e.focus({ preventScroll: true });
  }
  // 正编辑的那一套换掉了（别处删除、来源改回官方）：这一层没有东西可编了
  $effect(() => { const id = desk.s?.id + ':' + desk.s?.body; untrack(() => { if (view?.kind === 'edit' && view.id !== id) back(); }); });
  function back() { if (view) { aim = 0; go.set(0, { o: phone ? PULL : soft }); } }
  $effect(() => { if (!aim && p < .003 && view) untrack(() => { go.jump(0); view = null; tick().then(home); }); });
  $effect(() => { if (view && aim) return untrack(() => openLayer(lk, back)); });
  $effect(() => { const e = top, v = p, ph = phone; if (e) recede(e.parentElement, e, v, ph); });
  $effect(() => { const e = top, host = e?.parentElement; if (e) return () => recede(host, e, 0, false); });
  const edge = edgeBack({ spring: () => go, width: () => pg.W, guard: () => phone && !!view && aim === 1, onback: () => { aim = 0; } });
  // 左缘拖返回只归最上面这一层，不让外壳把整页也带走
  const own = Object.fromEntries(Object.entries(edge).map(([n, f]) => [n, typeof f === 'function' ? (e) => { e.stopPropagation(); f(e); } : f]));

  async function copy() { if (!await copyText((paper ?? sheet)?.text() ?? '')) return; copied = true; setTimeout(() => (copied = false), 1600); }

  /* —— 点长度图的一块：到那一行 —— */

  let turn = 0;
  const above = (f, el) => { let n = 0; for (const x of f.querySelectorAll('[data-row]')) { if (x === el) break; n += x.offsetHeight; } return n; };
  async function goto(id) {
    const box = root?.closest('.lk-scroll'), n = desk.dir.list.find((x) => x.id === id); if (!box) return;
    const find = (row) => box.querySelector(`[data-row="${CSS.escape(row)}"]`), b = box.getBoundingClientRect(), g = n && find(desk.product.row + 'g-' + n.group);
    // 那一组还收着、又在屏幕外：直接展开，不演收放，只剩滚动一件事在动
    const shut = n && !k.open[n.group], away = shut && g && g.getBoundingClientRect().bottom > b.bottom;
    if (shut) { k.still = !!away; k.open[n.group] = true; await tick(); }
    const row = n ? 'n:' + id : id === 'edit' ? 'body' : id.startsWith('md:') ? 'md' : id, el = find(n || row.startsWith('f:') ? row : desk.product.row + row);
    // 没有开关的一段在左边没有自己的行：翻到全文里看它
    if (!el) { if (!k.side && desk.segs.some((x) => x.id === id && x.loose)) open('full', id); return; }
    const f = shut && !away ? el.closest('.lk-fold') : null, y = f ? f.getBoundingClientRect().top + above(f, el) : el.getBoundingClientRect().top;
    glide(box, box.scrollTop + y - b.top - b.height * (phone ? .6 : .38));
    k.flash = ''; const mine = ++turn;
    setTimeout(() => { k.still = false; if (mine !== turn) return; k.flash = row; setTimeout(() => { if (mine === turn) k.flash = ''; }, 1500); }, shut ? 420 : 60);
  }
</script>

<div class="pr" bind:this={root}>
  {#if desk.s && pp.loaded}
    <Figure {desk} {k} onnew={() => (making = true)} />
    <Preview {desk} {models} {projects} />
    <Body {desk} {k} /><Notes {desk} {k} /><Extras {desk} {k} /><Scope {desk} bind:projects ongone={() => { const b = root?.closest('.lk-scroll'); if (b) glide(b, 0); }} />
  {:else if failed}<Row label={t('读取失败')} state="broken" error={failed} onretry={load} />
  {:else}{#each { length: 4 } as _, i (i)}<Row loading />{/each}{/if}

  {#if aside && desk.s}<div class="pap" use:outside style:width="{aside - 14}px"><Sheet bind:this={paper} {desk} /><div class="cp"><Fab icon={copied ? 'check' : 'copy'} text={copied ? t('已复制') : t('复制全文')} disabled={!desk.segs.length} onclick={copy} /></div></div>{/if}
  {#if !aside && desk.s && !view}<div class="eye" use:outside bind:this={eye}><Float at="tr"><Fab icon="eye" label={t('查看全文')} onclick={() => open('full')} /></Float></div>{/if}
  {#if view}{#key view.n}<div class="ly" class:phone use:outside bind:this={top} {...own} role="presentation" inert={!aim} style:transform={phone ? `translateX(${((1 - p) * 100).toFixed(3)}%)` : null} style:opacity={phone ? null : clamp((p - .3) / .65)}>
    {#if view.kind === 'full'}<Sheet bind:this={sheet} {desk} layer at={view.at} />
      <Float at="tl"><Back title={t('全文')} show onclick={back} /></Float><Float at="tr"><Fab icon={copied ? 'check' : 'copy'} label={copied ? t('已复制') : t('复制全文')} onclick={copy} /></Float>
    {:else}<Page title={desk.s.body === 'tweak' ? t('编辑正文') : t('自定义正文')} subs={[t('预设：{name}', { name: presetName(desk.s) })]} onback={phone ? null : back} back={t('系统提示词')} docked={desk.dirty} pad={phone ? null : Math.max(40, (pg.W + aside - 800) / 2)} bind:scrolled={at2}>
        <div class="lk-flow wide room"><Edit {desk} bind:tab /></div>
      </Page>
      {#if phone}<Float at="tl"><Back title={desk.s.body === 'tweak' ? t('编辑正文') : t('自定义正文')} show={at2 > 34} onclick={back} /></Float>{/if}
      {@const op = desk.op('draft:' + desk.s.body)}<Float at="save"><SaveBar n={desk.dirty ? 1 : 0} state={desk.dirty ? op.state ?? '' : ''} error={op.error ?? ''} onsave={() => desk.save()} onrevert={() => desk.forget()} /></Float>{/if}
  </div>{/key}{/if}
  <div class="pop" data-keep use:outside><Pop what={making ? { a: 1 } : null} label={t('新建预设')} top={152} right={aside ? aside + 28 : null} onclose={() => (making = false)}>{#snippet children()}<New {desk} onclose={() => (making = false)} />{/snippet}</Pop></div>
</div>

<style>
  .pap { position: absolute; right: 14px; top: 14px; bottom: 14px; }
  .cp { position: absolute; right: 42px; bottom: 16px; }
  .eye, .pop { display: contents; }
  .ly { position: absolute; inset: 0; z-index: 6; touch-action: pan-y; }
  .ly.phone { background: var(--lk-sky); box-shadow: 0 0 40px rgba(0, 0, 0, .14); }
  .room { padding-bottom: 120px; }
</style>
