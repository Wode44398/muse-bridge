<script>
  // 二维码那一块：深浅主题都是深码浅底，反白的码很多相机认不出。码不能用时盖一层，写明原因，点了重新出一张
  /** svg 服务器或本机画好的码；live 能扫；text 盖在上面的字；onrefresh 给了才点得动；label 给读屏 */
  let { svg = '', live = false, text = '', size = 200, label = '', onrefresh = null } = $props();
</script>

<div class="tile" class:dim={!live} style:--q="{size}px">
  <div class="code" role="img" aria-label={label} aria-hidden={!live}>{#if svg}{@html svg}{/if}</div>
  {#if !live && onrefresh}<button type="button" class="over" onclick={onrefresh}>{text}</button>
  {:else if !live}<span class="over" role="status">{text}</span>{/if}
</div>

<style>
  .tile { position: relative; width: var(--q); height: var(--q); border-radius: 12px; background: #fdfcf9; box-shadow: 0 0 0 .5px var(--lk-line); color: #1c1a17; }
  .code { position: absolute; inset: 14px; transition: opacity 200ms; }
  .dim .code { opacity: .07; }
  .code :global(svg) { width: 100%; height: 100%; }
  .over { position: absolute; inset: 0; display: grid; place-items: center; padding: 20px !important; text-align: center !important; font-size: 14px; line-height: 20px; text-wrap: balance; color: #1c1a17; border-radius: 12px; }
</style>
