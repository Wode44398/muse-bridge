<script>
  // 头像：有照片画照片，没有就是墨色渐变底上一个衬线字母（和应用图标同一种材质）。
  // 尺寸由外面给 size（像素）；字号按尺寸算。颜色读 --av-bg / --av-ink，外壳没给就用这里的默认（明暗各一套）。
  import { initialOf } from '../../lib/profile.svelte.js';
  let { name = '', src = null, size = 32, dark = true, class: cls = '' } = $props();
  const letter = $derived(initialOf(name));
</script>

<span class="av {cls}" class:light={!dark} class:img={!!src} style:--s="{size}px" aria-hidden="true">
  {#if src}<img src={src} alt="" draggable="false" />{:else}{letter}{/if}
</span>

<style>
  .av {
    width: var(--s); height: var(--s); border-radius: 50%; flex: none; overflow: hidden;
    display: inline-flex; align-items: center; justify-content: center;
    background: var(--av-bg, linear-gradient(160deg, #3a3631, #211f1b)); color: var(--av-ink, #efe9dd);
    box-shadow: inset 0 0 0 .5px rgba(241, 236, 226, .14);
    font-family: var(--font-brand-serif), Georgia, "Songti SC", serif; font-weight: 500;
    font-size: calc(var(--s) * .44); line-height: 1; user-select: none;
  }
  .av.light { background: var(--av-bg, linear-gradient(160deg, #e8e3d9, #d6cfc1)); color: var(--av-ink, #3a352d); box-shadow: inset 0 0 0 .5px rgba(29, 27, 24, .16); }
  .av.img { background: #d6cfc1; }
  img { width: 100%; height: 100%; object-fit: cover; display: block; }
</style>
