<script>
  // 「属于别处的工作组」那枚标记（AwayTag）点开的卡：卡头是组所在的工作空间，下面是整组（同侧栏里的工作组块，展开着），
  // 这一条（标记所在的会话）垫选中色。点卡里任意一行跳到那条会话：规划者 / 同在组空间里的成员跳过去后，侧栏落在组块上（reveal.js）。
  //
  // 侧栏会滚动、会裁切，卡挂在 document.body 上、按视口定位（fixed）：锚在标记下方、右边对齐标记，下面放不下翻到上方，
  // 再不够就限高、卡里自己滚。挂到 body 上就离开了所在分页的容器，那一页给的 --co-* 拿不到——挂上时从标记身上把它们量下来、
  // 原样写在卡上（字体也跟着），颜色仍是那一页的。
  // 点卡外面、按 Esc、系统返回、点了任意一行都会调 onclose；锚点被重画掉（行没了）也收起。
  import { onMount } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import GroupBlock from './GroupBlock.svelte';
  import Glyph from './Glyph.svelte';
  import { calm } from '../calm.js';
  import { t } from '../../../lib/i18n.js';
  import { awaySel, headSel, reveal, rowOfTag } from './reveal.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';
  import './fx.css';

  let { anchor = null, agent = '', sessionId = '', G = null, home = null, dark = false, onopen = null, onclose = null, source = pageSource } = $props();

  const W = 320, MAX_H = 420, GAP = 6, M = 8;
  const VARS = ['--co-fg', '--co-fg2', '--co-fg3', '--co-line', '--co-hover', '--co-sel', '--co-card', '--co-pop', '--co-mono', '--co-row-fs'];
  const view = $derived(source.view());
  // 组在视图里的最新那一份（卡开着时成员回报、进度变了跟着变）
  const GG = $derived(G && view && view.groups ? view.groups[G.id] || G : G);

  let node = $state();
  let pos = $state({ left: 0, top: null, bottom: null, width: W, maxH: MAX_H, ox: W - 20, up: false });
  function place() {
    if (!anchor || !anchor.isConnected) { onclose?.(); return; }
    const r = anchor.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const width = Math.min(W, vw - 2 * M);
    const left = Math.max(M, Math.min(r.right - width, vw - width - M));
    const below = vh - r.bottom - GAP - M, above = r.top - GAP - M;
    const need = node ? Math.min(MAX_H, node.scrollHeight) : 240;
    const up = below < need && above > below;
    pos = {
      left, width, up, ox: Math.max(14, Math.min(width - 14, r.left + r.width / 2 - left)),
      top: up ? null : r.bottom + GAP, bottom: up ? vh - r.top + GAP : null,
      maxH: Math.max(120, Math.min(MAX_H, up ? above : below)),
    };
  }
  // 挂到 body 上、带上所在分页的令牌
  function portal(el) {
    if (anchor) {
      const cs = getComputedStyle(anchor);
      for (const v of VARS) { const x = cs.getPropertyValue(v); if (x) el.style.setProperty(v, x.trim()); }
      el.style.fontFamily = cs.fontFamily;
    }
    document.body.appendChild(el);
    return { destroy() { el.remove(); } };
  }
  onMount(() => {
    const offUse = source.use?.();
    const offBack = source.backLayer?.(() => onclose?.());
    place();
    const down = (e) => { const at = e.target; if ((node && node.contains(at)) || (anchor && anchor.contains && anchor.contains(at))) return; onclose?.(); };
    const key = (e) => { if (e.key !== 'Escape') return; e.stopPropagation(); onclose?.(); anchor?.focus?.(); };
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key, true);
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    if (ro && node) ro.observe(node);
    return () => {
      offUse?.(); offBack?.(); ro?.disconnect();
      removeEventListener('pointerdown', down, true); removeEventListener('keydown', key, true);
      removeEventListener('resize', place); removeEventListener('scroll', place, true);
    };
  });

  // 点了一行：先收起，再打开，再在侧栏里落一下——同样住在组外面的成员落在它自己那一行（它的标记）上，
  // 规划者与住在组空间里的成员落在组块头上；点的就是标记所在的这一条时不用落（它就在眼前）
  function land(id) {
    if (!GG || id === sessionId) return;
    const s = Object.values((view && view.sess) || {}).find((x) => x && x.agent === agent && x.sessionId === id);
    if (s && typeof source.awayMember === 'function' && source.awayMember(GG, s.id)) reveal(awaySel(agent, id), { pick: rowOfTag, still: calm() });
    else reveal(headSel(GG.id), { still: calm() });
  }
  const openOwn = (id, info) => { onclose?.(); onopen?.(id, info); land(id); };
  const inner = $derived(Object.create(source, { open: { value: (o) => { onclose?.(); return source.open(o); } } }));

  let grown = false;
  const grow = () => ({
    duration: calm() ? 1 : grown ? 150 : 240, easing: cubicOut,
    css: (u) => `opacity:${Math.min(1, u * 1.6)};transform:translateY(${(1 - u) * (pos.up ? 6 : -6)}px) scale(${.95 + u * .05})`,
  });
</script>

{#if GG}
  <div class="ap co-page co-pop" class:dark role="dialog" aria-label={t('{space} 的工作组', { space: home ? home.name : '' })} bind:this={node} use:portal
    transition:grow onintroend={() => (grown = true)}
    style:left="{pos.left}px" style:top={pos.top === null ? null : pos.top + 'px'} style:bottom={pos.bottom === null ? null : pos.bottom + 'px'}
    style:width="{pos.width}px" style:max-height="{pos.maxH}px" style:transform-origin="{pos.ox}px {pos.up ? '100%' : '0'}">
    <div class="ph"><Glyph k="folder" size={13} /><span class="sn">{home ? home.name : ''}</span><span class="sub">{t('工作组')}</span></div>
    <div class="pl">
      <GroupBlock {view} G={GG} now={source.now} {dark} {agent} selected={sessionId} collapsible={false} open={true}
        onopen={onopen ? openOwn : null} source={inner} />
    </div>
  </div>
{/if}

<style>
  .ap { position: fixed; z-index: 2147483000; box-sizing: border-box; display: flex; flex-direction: column; padding: 6px; border-radius: 14px; text-align: left;
        background: var(--co-pop, var(--co-card, Canvas)); color: var(--co-fg, inherit); font-size: 13px;
        box-shadow: 0 0 0 1px var(--co-line, rgba(128, 128, 128, .25)), 0 18px 44px -10px rgba(0, 0, 0, .45), 0 4px 12px rgba(0, 0, 0, .12);
        --co-row-r: 9px; }
  .ph { flex: none; display: flex; align-items: center; gap: 6px; padding: 6px 8px 6px 9px; color: var(--co-fg3, inherit); }
  .sn { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; line-height: 18px; font-weight: 600; color: var(--co-fg2, inherit); }
  .sub { flex: none; font-size: 12px; line-height: 18px; }
  .sub::before { content: '·'; margin-right: 6px; }
  .pl { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
  .pl::-webkit-scrollbar { display: none; }
</style>
