<script>
  // 工作空间（手机 FilesPanel）菜单里的内容：标题、快捷四格、列表、分组小标题、删除段。
  // 底是 ios27/MorphMenu 的液态玻璃（从按钮长出来 / 从被按住的那一份旁边弹出），这里只管里面排什么。
  // spec { cap, quick: [{ label, icon, danger, onclick }], items: [{ label, icon, detail, checked, danger, disabled, onclick } | { sep: true } | { head: '…' }] }
  // 菜单收起途中调用方多半已经把状态清空了：照旧显示收起前那一份。
  // 样式在 panel.css（.pm*）：这块内容被 MorphMenu 挂在别处，scoped 样式够不着它外面的令牌类前缀。
  import { untrack } from 'svelte';
  import M from '../../../lib/files/wsMotion.js';
  import { ln } from './panelLook.js';

  // mode：'btn' 从按钮长出来（液滴形变，内容过四分之一才出、逐行从 0.7 放大）| 'ctx' 贴着物件弹出（内容依次落下）
  const { spec = null, open = false, mode = 'btn', onpick } = $props();
  let last = null;
  const view = $derived.by(() => { if (spec) last = spec; return last; });
  const noic = $derived(!(view?.items || []).some((it) => it.icon));
  let el = $state();
  // 长按弹出的菜单可能正好铺到还按着的那根手指底下（物件让位、菜单占了它原来的地方）：那根手指松开时，
  // 没认出长按的浏览器会照「点按」补一发 click，落在手指底下那一行上——轻则莫名进了改名，重则弹出删除确认。
  // 所以只认「在菜单里按下去」的点按；键盘 / 读屏的激活（detail 为 0）不经过指针，照常放行。
  let armed = false;
  const pick = (e, it) => { if (!armed && e.detail !== 0) return; onpick?.(it); };

  // 进场：只在展开那一下播一遍（一次性的 WAAPI，不留填充）
  $effect(() => {
    if (!open) return;
    untrack(() => {
      armed = false;
      if (!el || M.reduced) return;
      // 收起途中又点开（菜单原路长回去）：内容还在眼前，不重播进场——重播会先整片消失再一行行出来
      const body = el.closest('.mm-body');
      if (body && body.style.visibility !== 'hidden' && +body.style.opacity > .4) return;
      const rows = el.querySelectorAll('.pm-hero, .pm-cap, .pm-q, .pm-band, .pm-list > *');
      rows.forEach((r, i) => (mode === 'ctx'
        ? M.play(r, [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: M.EA.out, delay: 36 + i * 14, fill: 'backwards' })
        : M.play(r, [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: M.EA.out, delay: 150 + i * 16, fill: 'backwards' })));
    });
  });
</script>

{#if view}
  <div class="pm" class:noic bind:this={el} role="menu" onpointerdowncapture={() => (armed = true)}>
    {#if view.hero}
      <div class="pm-hero-w">
        <button type="button" role="menuitem" class="pm-hero" onclick={(e) => pick(e, view.hero)}>
          <span class="ic">{@html view.hero.icon || ''}</span>
          <span class="lb">{view.hero.label}{#if view.hero.detail}<small>{view.hero.detail}</small>{/if}</span>
        </button>
      </div>
    {/if}
    {#if view.cap}<div class="pm-cap">{view.cap}</div>{/if}
    {#if view.quick?.length}
      <div class="pm-q">
        {#each view.quick as it (it.label)}
          <button type="button" role="menuitem" class:danger={it.danger} onclick={(e) => pick(e, it)}>{@html it.icon || ''}<span>{it.label}</span></button>
        {/each}
      </div>
      {#if view.items?.length}<div class="pm-band"></div>{/if}
    {/if}
    {#if view.items?.length}
      <div class="pm-list">
        {#each view.items as it, i (i)}
          {#if it.sep}<div class="pm-sep" role="separator"></div>
          {:else if it.head}<div class="pm-head">{it.head}</div>
          {:else}
            <button type="button" role="menuitem" class="pm-it" class:danger={it.danger} disabled={it.disabled} onclick={(e) => pick(e, it)}>
              <span class="ic">{@html it.icon || ''}</span>
              <span class="lb">{it.label}{#if it.detail}<small>{it.detail}</small>{/if}</span>
              {#if it.checked}<span class="rt">{@html ln('check', 16, 1.9)}</span>{/if}
            </button>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{/if}
