<script>
  // 半截回答标记：回答流到一半连接断了、没有重试补完（SDK assistant 帧 aborted:true / transcript isAbortedMidStream），
  // 已流出的字照常显示，末尾这一行说明它不完整。用户自己按停止的不标（服务端与历史重建都已排除，runtime/info-line.mjs）。
  // 「继续」只给最新一条回答、这一轮已结束的时候：发一句继续，让 Claude 从断处接着写。
  import { chat, send } from '../../lib/chat.svelte.js';
  import { session } from '../../lib/state.svelte.js';
  import { IS_CSNAP } from '../../lib/csnap.js';
  import { t } from '../../lib/i18n.js';

  let { m } = $props();

  const canGo = $derived(!IS_CSNAP && !!session.id && !session.busy && m.status !== 'streaming' && chat.messages.at(-1) === m);
  function go() { if (canGo) send(t('继续'), []); }
</script>

<div class="cut">
  <span class="tx">{t('连接中断，此回答不完整')}</span>
  {#if canGo}<button type="button" class="go" onclick={go}>{t('继续')}</button>{/if}
</div>

<style>
  /* 跟在正文后面的一行次级小字（同工具行下的「允许一次」那一行）：不加框、不加底色，靠字号与字色退到正文后面 */
  .cut { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 14px; margin: 2px 0 6px; font-size: 13px; line-height: 18px; color: var(--muted); }
  .go { font: inherit; padding: 2px 0; margin: 0; border: 0; background: none; color: var(--muted); cursor: pointer; text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 3px; transition: color var(--mo-micro, 140ms), text-decoration-color var(--mo-micro, 140ms); }
  @media (hover: hover) { .go:hover { color: var(--text); text-decoration-color: currentColor; } }
</style>
