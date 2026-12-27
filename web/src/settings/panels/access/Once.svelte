<script>
  // 只显示一次的内容：刚生成的密钥、刚登记的应用。整串用等宽字，点一下全选；没点「我已保存」就要走，先问。
  import { onDestroy, onMount } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { copyText } from '../../../lib/clipboard.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { Act, Btn, glide } from '../../ui.js';
  import { useShell } from '../../shell/ctx.js';
  /** items：[{ label, value, secret }]；main：主按钮 { text, value }，不给就是「我已保存」自己；ondone 收起 */
  let { title, items, note = '', main = null, ondone } = $props();
  const { page } = useShell(), secret = $derived(items.some((x) => x.secret));
  $effect(() => page.hold({ dirty: () => secret, save: () => { ondone(); return true; }, discard: ondone, words: { title: t('密钥尚未确认保存'), text: t('密钥仅显示一次，离开后无法再次查看。'), stay: t('返回'), leave: t('仍要离开') } }));
  // 这一层真的没了（关掉设置、换了账号）才扔掉；往里走一层再回来还在
  onDestroy(() => ondone());
  // 出在名单末尾，常在屏幕外面：滚进来，焦点也放过来，读屏念得出
  let el = $state();
  onMount(() => { const box = el.closest('.scroll'), over = el.getBoundingClientRect().bottom - (box?.getBoundingClientRect().bottom ?? 0) + 24; if (box && over > 0) glide(box, box.scrollTop + over); el.focus({ preventScroll: true }); });
  let busy = $state(''), done = $state('');
  async function copy(v, k) {
    busy = k; const ok = await copyText(v); busy = '';
    if (!ok) { showToast(t('复制失败'), 'err'); return; }
    done = k; setTimeout(() => { if (done === k) done = ''; }, 2400);
  }
  const all = (e) => { const r = document.createRange(); r.selectNodeContents(e.currentTarget); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); };
</script>

<div class="once" role="group" aria-label={title} tabindex="-1" bind:this={el}>
  <h3>{title}</h3>
  {#each items as x (x.label)}
    <div class="one">
      <span class="lb">{x.label}</span>
      <!-- 复制有按钮；点一下全选是给鼠标的捷径 -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <code onclick={all}>{x.value}</code>
      <Act busy={busy === x.label} disabled={done === x.label} onclick={() => copy(x.value, x.label)}>{done === x.label ? t('已复制') : t('复制')}</Act>
    </div>
  {/each}
  {#if note}<p class="lk-hint">{note}</p>{/if}
  <div class="lk-fa">
    {#if main}<Btn kind="quiet" onclick={ondone}>{secret ? t('我已保存') : t('完成')}</Btn><Btn kind="main" onclick={() => copy(main.value, 'main')}>{done === 'main' ? t('已复制') : main.text}</Btn>
    {:else}<Btn kind="main" onclick={ondone}>{secret ? t('我已保存') : t('完成')}</Btn>{/if}
  </div>
</div>

<style>
  .once { outline: 0; border-top: 1px solid var(--lk-line); padding: 12px 0 16px; }
  h3 { font-size: 14px; line-height: 20px; font-weight: 600; margin-bottom: 4px; }
  .one { display: grid; grid-template-columns: 92px minmax(0, 1fr) auto; gap: 12px; align-items: baseline; padding: 6px 0; }
  .lb { color: var(--lk-ink2); font-size: 13px; line-height: 20px; }
  code { font: 500 13px/20px var(--lk-mono); overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
  .lk-hint { padding: 8px 0 0; }
  :global(.look.phone) .once h3 { font-size: 16px; line-height: 22px; }
  /* 手机上标签和复制在一行，整串占满下一行 */
  :global(.look.phone) .one { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
  :global(.look.phone) .one code { grid-column: 1 / -1; grid-row: 2; }
</style>
