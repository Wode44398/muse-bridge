<script>
  // 结果列表里的内容：一组一个小标题，下面一行一条。电脑面板（Palette）与手机面板（PullPanel）共用；
  // 选中底、滚动、开合由外面管，指针事件经 on* 报出去。
  //   groups   [{ id, label, ctx?, rows: [{ it, i }] }]，i 是它在全部条目里的序号
  //   enter    行挂上时的 action（rowFx 的 enter）；first = false 时第一组不画小标题（手机上它在面板的头里）；hint = false：不画空状态那句话（分两列时只由第一列画）
  import Row from './Row.svelte';
  import Pi from './Pi.svelte';
  import { t } from '../../lib/i18n.js';

  let { groups, m, dark = false, phone = false, wide = false, first = true, hint = true, enter, mutate, onpick, ondown = null, onup = null, onhover = null, onmenu = null } = $props();
</script>

{#each groups as g, gi (g.id)}
  <div class="grp">
    {#if gi || first}<div class="gh" data-k={'gh:' + g.id} data-g={g.id}>{g.label}</div>{/if}
    {#if g.ctx}
      <div class="ctxc">
        <Pi name={g.ctx.kind === 'text' ? 'quote' : 'link'} size={16} />
        <span class="ctxt" class:mono={g.ctx.kind !== 'text'}>{g.ctx.kind === 'text' ? g.ctx.text : g.ctx.url}</span>
        <button type="button" class="ctxx" tabindex="-1" aria-label={t('移除')} onclick={(e) => { e.stopPropagation(); mutate(() => { m.ctx = null; m.hi = 0; }); }}><Pi name="x" size={13} /></button>
      </div>
    {/if}
    {#each g.rows as { it, i } (it.key)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div class="row" class:more={it.kind === 'more'} data-k={it.key} data-i={i} data-on={i === m.hi ? '' : undefined} role="option" tabindex="-1" aria-selected={i === m.hi} use:enter={it.key}
        onpointermove={(e) => onhover?.(e, i)} onpointerdown={(e) => ondown?.(e, i)} onpointerup={() => onup?.()} onpointercancel={() => onup?.()} onpointerleave={() => onup?.()}
        oncontextmenu={(e) => onmenu?.(e, i)} onclick={() => onpick(i)}>
        <Row {it} {m} {dark} {phone} {wide} sel={i === m.hi} {mutate} />
      </div>
    {/each}
  </div>
{/each}
{#if hint && m.view.hint}<div class="hint">{m.view.hint}</div>{/if}

<style>
  /* 小标题和行里的标志左缘对在一条线上（外面 8 + 这里 12） */
  .gh { height: 32px; padding: 12px 12px 0; box-sizing: border-box; font-size: 12px; line-height: 16px; font-weight: 600; letter-spacing: .02em; color: var(--gh, var(--i-label3)); }
  .grp:first-of-type .gh { height: 28px; padding-top: 8px; }
  .row { position: relative; display: flex; align-items: center; gap: 12px; min-height: var(--row-h, 44px); padding: 9px 12px; border-radius: 14px; cursor: pointer; -webkit-tap-highlight-color: transparent; outline: 0; }
  .row.more { min-height: 36px; padding-top: 6px; padding-bottom: 6px; }
  .hint { padding: 28px 16px; font-size: 13px; line-height: 18px; color: var(--gh, var(--i-label3)); text-align: center; }
  .ctxc { display: flex; align-items: flex-start; gap: 10px; margin: 2px 0 4px; padding: 10px 8px 10px 12px; border-radius: 14px; background: var(--sel); color: var(--i-label2); }
  .ctxc :global(.pi) { margin-top: 1px; }
  .ctxt { flex: 1; min-width: 0; font-size: 13px; line-height: 18px; color: var(--i-label); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .ctxt.mono { font-family: var(--cv-mono); font-size: 12.5px; }
  .ctxx { flex: none; width: 24px; height: 24px; display: grid; place-items: center; border: 0; padding: 0; border-radius: 8px; background: none; color: var(--i-label3); cursor: pointer; }
  .ctxx:hover { background: var(--sel); color: var(--i-label); }
</style>
