<script>
  // 隧道最近的输出，新的在下面
  import { t } from '../../lib/i18n.js';
  import { publicAccess } from '../state/server.svelte.js';
  const lines = $derived(publicAccess.value?.log || []);
  const tone = (l) => (/\bERR\b|失败|出错/.test(l) ? 'err' : /\bWRN\b/.test(l) ? 'warn' : '');   // i18n-ignore 日志原文里的字
  let box = $state(), pinned = true;
  $effect(() => { if (lines.length && box && pinned) box.scrollTop = box.scrollHeight; });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex 键盘要能滚这一块 -->
<div class="log" role="log" aria-label={t('隧道日志')} tabindex="0" bind:this={box} onscroll={() => { pinned = box.scrollTop + box.clientHeight > box.scrollHeight - 30; }}>{#each lines as l, i (i)}<div class={tone(l)}>{l}</div>{/each}</div>

<style>
  .log { max-height: 280px; overflow: auto; overscroll-behavior: contain; padding: 4px 0 14px; font: 400 12px/18px var(--lk-mono); color: var(--lk-ink2); overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
  .warn { color: var(--lk-warn); }
  .err { color: var(--lk-red); }
</style>
