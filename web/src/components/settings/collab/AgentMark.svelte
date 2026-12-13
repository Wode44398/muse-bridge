<script>
  // 参与名单里一家的标志：Claude 用 Clawd（并列展示四家时的约定，lib/collab/agents.js 的 CLAWD），其余三家用各自的品牌标。
  // dark = 标志落在深色底上（取浅色那一枚）。尺寸由调用方给（两套设置外壳的行首格子不一样大）。
  import { CLAWD, markSrc } from '../../../lib/collab/agents.js';
  let { agent = '', dark = false, size = 18 } = $props();
  const src = $derived(agent === 'claude' ? '' : markSrc(agent, dark));
</script>

{#if agent === 'claude'}
  <svg class="am" viewBox={CLAWD.viewBox} style:width="{size}px" style:height="{size}px" aria-hidden="true">
    <path d={CLAWD.body} fill={CLAWD.fill} /><path d={CLAWD.eyes} fill={CLAWD.eyeFill} />
  </svg>
{:else if src}
  <img class="am" {src} alt="" draggable="false" style:width="{size}px" style:height="{size}px" />
{/if}

<style>
  .am { display: block; flex: none; object-fit: contain; }
</style>
