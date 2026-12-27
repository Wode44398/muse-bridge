<script>
  // 吉祥物的定格图：精灵图里的第一帧。图取自服务器上的 Codex 桌面版，还没取到时空着
  import { petPreviewStyle, pets } from '../../../../lib/codex/pets.svelte.js';
  let { name } = $props();
</script>
<span class="pet" style={petPreviewStyle(pets.previews[name])}></span>
<style>
  .pet { display: block; width: 58px; height: 63px; margin: auto; }
</style>
