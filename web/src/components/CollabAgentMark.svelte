<script>
  // 跨 agent 往来里「哪一家」的小标志（Antigravity / Codex 两页的转来消息抬头、会话行首「谁开的」）。
  // 并列四家时 Claude 用 Clawd（lib/collab/agents.js 的 CLAWD，内联矢量），别家用 markSrc 的图标；认不出的一家不画。
  // dark = 标志落在深色底上。只画，不管交互；读屏文字由外层给（这里 aria-hidden）。
  import { CLAWD, markSrc, isAgent } from '../lib/collab/agents.js';

  let { agent = '', size = 14, dark = false } = $props();

  const src = $derived(agent && agent !== 'claude' ? markSrc(agent, dark) : '');
</script>

{#if agent === 'claude'}
  <svg class="cam" viewBox={CLAWD.viewBox} style:width="{size}px" style:height="{size}px" aria-hidden="true" focusable="false">
    <path d={CLAWD.body} fill={CLAWD.fill} /><path d={CLAWD.eyes} fill={CLAWD.eyeFill} />
  </svg>
{:else if isAgent(agent) && src}
  <img class="cam" {src} alt="" draggable="false" style:width="{size}px" style:height="{size}px" />
{/if}

<style>
  .cam { display: inline-block; flex: none; vertical-align: middle; object-fit: contain; }
</style>
