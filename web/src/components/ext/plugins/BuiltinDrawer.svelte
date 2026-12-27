<script>
  // 「bridge 自带」：随 bridge 装好的内置功能，收在功能扩展页的页底，默认折着（分页扩展不在这里，它们是真扩展，单独一节，见 ModuleTiles）。
  // 折着：标题下一排刻度（每项一格，按组分段：实 = 启用、空 = 关闭、红 = 失败、琥珀 = 待重启、墨 = 可更新）+ 已启用数 + 要留意的计数标签；
  //       要留意的那几行（失败、待重启、可更新、缺依赖、配置无效）直接露在标题下面，不拉开也能开关、点进详情。
  // 拉开 / 收起：一根弹簧（wsMotion 的 M.run，逐帧）同时推内容高度、露出区高度、箭头、月桥、行的依次浮现和页面跟随滚动——
  // 一块画面一个驱动，手机主线程忙时整块一起停、不会撕开。中途再点从当前进度和速度掉头。
  import { tick, onDestroy } from 'svelte';
  import { M } from '../../../lib/files/wsMotion.js';
  import { t, tr } from '../../../lib/i18n.js';
  import { plText } from '../../../lib/pluginPanels.svelte.js';
  import { CATS, PLUGIN_G, svg } from './cats.js';

  let { items = [], mktOf = () => null, busy = {}, nameOf = (id) => id, onopen = () => {}, ontoggle = () => {}, ping = null, open = $bindable(false), kit: K = null, ops = null } = $props();   // kit、ops：新设置外壳的控件、开关走的写入口（settings/panels/ops.js）
  const pName = (p) => plText(p, 'name', p.name || p.id);
  const pDesc = (p) => plText(p, 'description', p.description || '');

  // ═══ 每一行的状态：标签（只有它带颜色）+ 一句中性的说明 ═══
  // kind：restart = 待重启（标题汇总成「待重启 N」）、fix = 要人去处理（缺依赖、配置无效，汇总成「待处理 N」）
  function stOf(p) {
    const mx = mktOf(p.id);
    if (p.status === 'error') return { tag: t('失败'), tone: 'crit', text: tr(p.error || '') };
    if (p.pendingRestart) return { tag: t('待重启'), tone: 'warn', kind: 'restart', text: p.enabled ? t('重启后启用') : t('重启后停用') };
    if (p.override?.pending) return { tag: t('待重启'), tone: 'warn', kind: 'restart', text: p.override.pending.restore ? t('重启后恢复内置版') : t('重启后改用市场版 v{v}', { v: p.override.pending.install }) };
    if (p.status === 'blocked') return { tag: t('缺依赖'), tone: 'warn', kind: 'fix', text: (p.blockedBy || []).map(nameOf).join('、') };
    if (p.problems?.length) return { tag: t('配置无效'), tone: 'warn', kind: 'fix', text: t('{n} 项已用默认值', { n: p.problems.length }) };
    if (mx?.update) return { tag: t('可更新'), tone: 'upd', text: t('市场版 v{v}', { v: mx.latest.version }) + (mx.latest.notes ? ' · ' + tr(mx.latest.notes) : '') };
    if (p.override?.active) return { text: t('市场版 v{v}', { v: p.override.version }) + ' · ' + pDesc(p) };
    return { text: pDesc(p) };
  }

  const groups = $derived.by(() => {
    const gs = [];
    const row = (p) => ({ k: 'p:' + p.id, p, st: stOf(p), on: !!p.enabled });
    for (const c of CATS) {
      const xs = items.filter((p) => p.category === c.key);
      if (xs.length) gs.push({ key: c.key, label: c.label, g: c.g, rows: xs.map(row) });
    }
    const other = items.filter((p) => !CATS.some((c) => c.key === p.category));
    if (other.length) gs.push({ key: '_other', label: t('其他'), g: PLUGIN_G, rows: other.map(row) });
    return gs;
  });
  const rows = $derived(groups.flatMap((g) => g.rows));
  const attn = $derived(rows.filter((r) => r.st.tone));
  const nOn = $derived(rows.filter((r) => r.on).length);
  const nOf = (tone, kind) => rows.filter((r) => r.st.tone === tone && (!kind || r.st.kind === kind)).length;
  const tickOf = (r) => r.st.tone || (r.on ? 'on' : 'off');

  // ═══ 开合：一根弹簧 ═══
  let shown = $state(false);       // 内容挂没挂（折着且停稳时摘掉，几十行开关不常驻）
  let settled = $state(false);     // 拉开且停稳：露出区这时收起不占地方（拉开时它要留意的那几行在各自的组里）
  let headEl = $state(), bodyEl = $state(), innerEl = $state(), peekEl = $state(), peekInEl = $state(), chevEl = $state(), reflEl = $state(), waterEl = $state();
  // 箭头不整个转（转起来外框忽大忽小，看着一跳一跳）：「⌄」的中点顺着弹簧移到上面变成「⌃」，两端跟着下沉，过冲时多走一点
  let x = 0;                       // 当前进度：0 折着、1 拉开（逐帧直接写样式，不经 Svelte 更新）
  let sp = null, natH = 0, peekH = 0, reveal = [], follow = null;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  function paint(v) {
    x = v;
    const c = Math.max(0, v), c1 = clamp01(v);
    if (bodyEl) bodyEl.style.height = (natH * c).toFixed(1) + 'px';
    if (peekEl && peekH) { peekEl.style.height = (peekH * (1 - c1)).toFixed(1) + 'px'; peekEl.style.opacity = (1 - c1).toFixed(3); }
    if (chevEl) { const k = Math.max(-0.12, Math.min(1.12, v)); chevEl.setAttribute('d', `M7 ${(10 + 4 * k).toFixed(2)} L12 ${(15 - 6 * k).toFixed(2)} L17 ${(10 + 4 * k).toFixed(2)}`); }
    // 月桥：倒影浮上来、两端合拢，和拱合成满月；水面收短退淡（同侧栏月桥的悬停）
    if (reflEl) {
      reflEl.style.strokeDasharray = `${(75.6 + 24.4 * c1).toFixed(2)} 200`;
      reflEl.style.strokeDashoffset = (-12.2 * (1 - c1)).toFixed(2);
      reflEl.style.strokeWidth = (0.85 + 0.45 * c1).toFixed(3);
      reflEl.style.opacity = (0.5 + 0.48 * c1).toFixed(3);
      reflEl.style.transform = `translateY(${(-1.2 * c).toFixed(3)}px)`;
    }
    if (waterEl) { waterEl.style.transform = `scaleX(${(1 - 0.3 * c1).toFixed(3)})`; waterEl.style.opacity = (1 - 0.84 * c1).toFixed(3); }
    // 拉开时行按阅读顺序依次浮现（前 14 个错开，后面的跟最后一个一起）
    for (let i = 0; i < reveal.length; i++) {
      const r = clamp01((v - Math.min(i, 14) * 0.03) / 0.42);
      reveal[i].style.opacity = r.toFixed(3);
      reveal[i].style.transform = r >= 1 ? '' : `translateY(${(-(1 - r) * 6).toFixed(2)}px)`;
    }
    // 页面跟随：滚动位置和高度读同一个进度、都随它线性变（拉开时把标题带上去；收起时让页面落到收完后的位置）
    if (follow) { const p = clamp01((v - follow.x0) / (follow.x1 - follow.x0)); follow.sc.scrollTop = follow.from + (follow.to - follow.from) * p; }
  }
  function scroller(el) {
    for (let e = el?.parentElement; e && e !== document.body; e = e.parentElement) if (/(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e;
    return document.scrollingElement;
  }
  function stopFollow() { follow = null; }

  /** 拉开 / 收起。instant：直接到位（从详情退回、直达某一项时用） */
  export async function setOpen(v, { instant = false } = {}) {
    open = v;
    settled = false;
    if (v && !shown) { shown = true; await tick(); }
    else await tick();
    if (!bodyEl) return;
    // 每次换方向都按当下重新量一次（内容可能变过）
    const sc = scroller(headEl);
    const vr = sc === document.scrollingElement ? { top: 0, bottom: innerHeight, height: innerHeight } : sc.getBoundingClientRect();
    peekH = peekInEl ? peekInEl.offsetHeight : 0;
    bodyEl.style.overflow = 'hidden';
    if (peekEl) { peekEl.style.overflow = 'hidden'; if (peekH) peekEl.style.height = (peekH * (1 - clamp01(x))).toFixed(1) + 'px'; }
    follow = null;
    let k = 380, z = 0.8;
    if (v) {
      natH = innerEl.offsetHeight;
      if (x < 0.05 && !instant) {
        reveal = [...innerEl.querySelectorAll('.bd-gh, .bd-row')];
        for (const el of reveal) { el.style.opacity = '0'; }
        const y = headEl.getBoundingClientRect().top - vr.top;
        // 抽屉在屏幕下半截：页面同步往上带，让标题停在上方约五分之一处
        if (y > vr.height * 0.5) follow = { sc, from: sc.scrollTop, to: sc.scrollTop + (y - vr.height * 0.2), x0: x, x1: 1 };
      }
    } else {
      for (const el of reveal) { el.style.opacity = ''; el.style.transform = ''; }
      reveal = [];
      // 收起：视野下面看不见的那一截当场截掉（看不见，不跳），剩下看得见的跟着弹簧收。
      // 页面同时落到收完后的位置：滚动和高度都随进度线性变，滚动位置始终在范围里——不让浏览器每帧去夹它
      // （夹的时候上面的内容会被一帧拽下来一大截，手机上收起一长串时最明显）
      const curH = bodyEl.offsetHeight;
      const vis = Math.max(0, Math.min(curH, vr.bottom - bodyEl.getBoundingClientRect().top));
      const xs = Math.max(x, 0.001);
      natH = vis / xs;                                   // 当前进度下的高度正好是看得见的那一截
      bodyEl.style.height = vis.toFixed(1) + 'px';
      const peekNow = peekEl ? peekEl.offsetHeight : 0;
      const hEnd = sc.scrollHeight - vis - peekNow + peekH;   // 收完后的页面高度
      const from = sc.scrollTop, to = Math.max(0, Math.min(from, hEnd - sc.clientHeight));
      if (from - to > 0.5) follow = { sc, from, to, x0: xs, x1: 0 };
      // 页面要落的距离大时弹簧放软：最快每帧约 40 像素（再快就像被拽下来）
      const d = from - to;
      k = d > 60 ? Math.max(80, Math.min(520, ((2400 * Math.E) / d) ** 2)) : 520;
      z = 1;
    }
    if (follow) {
      sc.addEventListener('wheel', stopFollow, { once: true, passive: true });
      sc.addEventListener('touchstart', stopFollow, { once: true, passive: true });
    }
    if (instant || M.reduced) { sp?.stop(); sp = null; paint(v ? 1 : 0); return done(v); }
    if (sp) { sp.set(v ? 1 : 0, k, z); return; }
    sp = M.run({ from: x, to: v ? 1 : 0, k, z, eps: 0.001, veps: 0.01,
      onUpdate: (val) => paint(val), onDone: () => { sp = null; done(open); } });
  }
  // 停稳：拉开了就让高度回到自然（里面开关变了、副行换了字都能自己长）；折好了就把内容摘掉
  function done(v) {
    for (const el of reveal) { el.style.opacity = ''; el.style.transform = ''; }
    reveal = []; follow = null;
    if (v) { settled = true; if (bodyEl) { bodyEl.style.height = ''; bodyEl.style.overflow = ''; } }
    else { shown = false; if (peekEl) { peekEl.style.height = ''; peekEl.style.opacity = ''; peekEl.style.overflow = ''; } }
  }
  onDestroy(() => sp?.stop());

  /** 把某一行摆进视野（从它的详情退回、或直达它时）；行的「亮一下」由 ping 负责 */
  export function focusRow(key) {
    const el = innerEl?.querySelector(`[data-row="${key}"]`) || peekInEl?.querySelector(`[data-row="${key}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }
</script>

{#snippet sw(on, label, onclick, dis = false, id = '')}
  {#if K}{@const op = ops.at('enabled', id)}<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions --><span class="cz-stop" onclick={(e) => e.stopPropagation()}><K.Switch on={op.on} state={op.state} {label} disabled={dis || op.disabled} onchange={(v) => ops.set('enabled', id, v)} /></span>{:else}<button class="cz-sw" class:on role="switch" aria-checked={on} aria-label={label} disabled={dis} onclick={(ev) => { ev.stopPropagation(); onclick(); }}><span></span></button>{/if}
{/snippet}

{#snippet row(r)}
  <div class="bd-row" class:off={!r.p.active} class:ping={ping === r.p.id} data-row={r.k} role="button" tabindex="0"
    onclick={() => onopen(r.p)} onkeydown={(ev) => { if (ev.key === 'Enter') onopen(r.p); }}>
    <span class="bd-rtx"><span class="bd-rn">{pName(r.p)}</span>{#snippet foot()}<small>{#if r.st.tag}<i class="bd-tag {r.st.tone}">{r.st.tag}</i>{/if}{r.st.text}</small>{/snippet}
      {#if K}{@const op = ops.at('enabled', r.p.id)}<K.Said state={op.state} error={op.error} onretry={op.onretry} onrecheck={op.onrecheck} children={foot} />{:else}{@render foot()}{/if}</span>
    {#if !r.p.locked}{@render sw(r.p.enabled, t('启用 {name}', { name: pName(r.p) }), () => ontoggle(r.p), !!busy[r.p.id], r.p.id)}{/if}
  </div>
{/snippet}

<section class="bd" class:open data-fk="drawer" data-row={K ? 'plugins.builtins' : null}>
  <button class="bd-head" bind:this={headEl} aria-expanded={open} onclick={() => setOpen(!open)}>
    <span class="bd-tile" aria-hidden="true">
      <svg class="mb" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">
        <path class="arch" d="M4.7 10.3A5.3 5.3 0 0 1 15.3 10.3" /><path class="water" bind:this={waterEl} d="M2.5 10.9H17.5" />
        <path class="refl" bind:this={reflEl} pathLength="100" d="M15.3 11.5A5.3 5.3 0 0 1 4.7 11.5" />
      </svg>
    </span>
    <span class="bd-tx">
      <b>{t('Bridge 内置')}</b>
      <span class="bd-meta">
        <span class="bd-ticks" aria-hidden="true">{#each groups as g (g.key)}<span class="bd-tg">{#each g.rows as r (r.k)}<i class={tickOf(r)}></i>{/each}</span>{/each}</span>
        <span class="bd-count">{t('已启用 {a} / {b}', { a: nOn, b: rows.length })}</span>
        {#if nOf('crit')}<i class="bd-tag crit">{t('失败 {n}', { n: nOf('crit') })}</i>{/if}
        {#if nOf('warn', 'restart')}<i class="bd-tag warn">{t('待重启 {n}', { n: nOf('warn', 'restart') })}</i>{/if}
        {#if nOf('warn', 'fix')}<i class="bd-tag warn">{t('待处理 {n}', { n: nOf('warn', 'fix') })}</i>{/if}
        {#if nOf('upd')}<i class="bd-tag upd">{t('可更新 {n}', { n: nOf('upd') })}</i>{/if}
      </span>
    </span>
    <span class="bd-act" aria-hidden="true">{open ? t('收起') : t('展开')}</span>
    <span class="bd-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path bind:this={chevEl} d="M7 10 L12 15 L17 10" /></svg></span>
  </button>

  {#if attn.length}
    <div class="bd-peek" class:gone={settled} bind:this={peekEl}>
      <div class="bd-peek-in" bind:this={peekInEl}><div class="bd-list">{#each attn as r (r.k)}{@render row(r)}{/each}</div></div>
    </div>
  {/if}

  {#if shown}
    <div class="bd-body" bind:this={bodyEl} style="height:0px;overflow:hidden">
      <div class="bd-in" bind:this={innerEl}>
        <div class="bd-cols">
          {#each groups as g (g.key)}
            <div class="bd-grp">
              <div class="bd-gh">{@html svg(g.g)}<span>{g.label}</span><span class="ct">{g.rows.filter((r) => r.on).length} / {g.rows.length}</span></div>
              <div class="bd-list">{#each g.rows as r (r.k)}{@render row(r)}{/each}</div>
            </div>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</section>

<style>
  /* 抽屉：比页面底再沉一档的托盘（暗色往黑里、亮色往灰里），里面的白卡浮在它上面；不加描边、不加彩色 */
  .bd { --bd-tray: color-mix(in srgb, var(--cz-ink) 4.5%, transparent); --bd-tray-hover: color-mix(in srgb, var(--cz-ink) 7%, transparent);
    position: relative; margin-top: 44px; border-radius: 16px; background: var(--bd-tray); }
  :global(.cz:not(.light)) .bd { --bd-tray: rgba(0, 0, 0, .22); --bd-tray-hover: rgba(0, 0, 0, .3); }
  .bd-head { width: 100%; display: flex; align-items: center; gap: 14px; padding: 14px 14px 14px 16px; border-radius: 16px; text-align: left; transition: background-color .14s ease; }
  .bd-head:hover { background: var(--bd-tray-hover); }
  .bd-head:focus-visible { outline: 1.5px solid var(--cz-ink3); outline-offset: -1.5px; }
  .bd-tile { flex: none; width: 44px; height: 44px; border-radius: 11px; display: flex; align-items: center; justify-content: center;
    background: var(--cz-card); box-shadow: inset 0 0 0 1px var(--cz-line2); color: var(--cz-ink); }
  .mb { width: 26px; height: 26px; overflow: visible; }
  .mb .arch { stroke-linecap: butt; }
  .mb .water { transform-origin: 10px 10.9px; }
  .mb .refl { stroke-dasharray: 75.6 200; stroke-dashoffset: -12.2; stroke-width: .85; opacity: .5; }
  .bd-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
  .bd-tx b { font-size: 16px; font-weight: 600; line-height: 1.3; }
  .bd-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; min-width: 0; font-size: 12.5px; color: var(--cz-ink3); }
  /* 刻度：一项一格，组与组之间空一点 */
  .bd-ticks { display: inline-flex; align-items: center; gap: 4px; }
  .bd-tg { display: inline-flex; gap: 2px; }
  .bd-tg i { display: block; width: 3px; height: 11px; border-radius: 1.5px; box-shadow: inset 0 0 0 1px var(--cz-line2); }
  .bd-tg i.on { background: color-mix(in srgb, var(--cz-ink) 46%, transparent); box-shadow: none; }
  .bd-tg i.crit { background: var(--cz-crit); box-shadow: none; }
  .bd-tg i.warn { background: var(--cz-warn); box-shadow: none; }
  .bd-tg i.upd { background: var(--cz-ink); box-shadow: none; }
  .bd-count { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .bd-act { flex: none; font-size: 13px; color: var(--cz-ink3); white-space: nowrap; }
  .bd-head:hover .bd-act { color: var(--cz-ink2); }
  .bd-chev { flex: none; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: var(--cz-ink3); }
  .bd-chev svg { width: 18px; height: 18px; }

  /* 状态标签：整页只有它带颜色 */
  .bd-tag { display: inline-block; flex: none; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 5px; font-style: normal; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
  .bd-tag.crit { color: var(--cz-crit); background: color-mix(in srgb, var(--cz-crit) 13%, transparent); }
  .bd-tag.warn { color: var(--cz-warn); background: color-mix(in srgb, var(--cz-warn) 15%, transparent); }
  .bd-tag.upd { color: var(--cz-ink); background: var(--cz-sel); }
  .bd-rtx small .bd-tag { margin-right: 7px; vertical-align: 1px; }

  .bd-peek { padding: 0 12px; }
  .bd-peek.gone { height: 0 !important; opacity: 0 !important; overflow: hidden; visibility: hidden; }
  .bd-peek-in { padding-bottom: 12px; }
  .bd-in { padding: 2px 12px 16px; }
  .bd-grp { break-inside: avoid; padding-top: 14px; }
  @container (min-width: 700px) { .bd-cols { columns: 2; column-gap: 14px; } }
  .bd-gh { display: flex; align-items: center; gap: 7px; margin: 0 6px 7px; font-size: 12.5px; font-weight: 600; color: var(--cz-ink3); }
  .bd-gh :global(svg) { width: 15px; height: 15px; }
  .bd-gh .ct { margin-left: auto; font-weight: 500; font-variant-numeric: tabular-nums; }
  .bd-list { border-radius: 12px; background: var(--cz-card); box-shadow: inset 0 0 0 1px var(--cz-line2); overflow: hidden; }
  .bd-row { position: relative; display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 14px 8px 16px; cursor: pointer; outline: none; transition: background-color .12s ease; }
  .bd-row + .bd-row::before { content: ''; position: absolute; top: 0; left: 16px; right: 16px; height: 1px; background: var(--cz-line); }
  .bd-row:hover { background: var(--cz-hover); }
  .bd-row:focus-visible { box-shadow: inset 0 0 0 1.5px var(--cz-ink3); }
  .bd-row :global(.cz-sw) { margin-top: 0; }
  .bd-rtx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .bd-rn { font-size: 15px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bd-rtx small { font-size: 12.5px; color: var(--cz-ink3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bd-row.off .bd-rn { opacity: .55; }
  /* 刚从这一项的详情退回：盖一层淡墨再退（只动 opacity） */
  .bd-row.ping::after { content: ''; position: absolute; inset: 0; background: color-mix(in srgb, var(--cz-ink) 9%, transparent); opacity: 0; pointer-events: none; animation: bd-ping 1.2s ease-out; }
  @keyframes bd-ping { 0% { opacity: 1; } 100% { opacity: 0; } }

  @container (max-width: 520px) {
    .bd-head { padding: 12px 10px 12px 12px; gap: 12px; }
    .bd-tile { width: 40px; height: 40px; }
    .bd-peek, .bd-in { padding-left: 8px; padding-right: 8px; }
    .bd-row { padding-left: 14px; }
  }
</style>
