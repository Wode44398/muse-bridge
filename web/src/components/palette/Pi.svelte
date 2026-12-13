<script>
  // 面板的线稿图标（20 网格、线宽 1.5，路径在 icons.js）
  import { ICONS } from './icons.js';
  let { name, size = 18, sw = 1.5 } = $props();
</script>

<svg class="pi" viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor" stroke-width={sw} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html ICONS[name] || ''}</svg>

<style>
  .pi { flex: none; display: block; }
</style>
