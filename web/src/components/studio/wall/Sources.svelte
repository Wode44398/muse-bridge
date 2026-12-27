<script>
  // 作品当时用的素材（参考图、首尾帧、源视频…）：一排缩略图，角色写在块下面，点开走核心查看器。
  // 素材可能来自作品库、上传目录或工作空间，地址统一交给查看器的归一化去拼；文件已被删掉时 Img 自己给出失败态。
  import { t } from '../../../lib/i18n.js';
  import { openPreview, normalizeItem } from '../../../lib/preview.svelte.js';
  import { roleTag, roleName } from '../../../modules/studio/media.svelte.js';
  import { sourceItems } from '../../../modules/studio/sources.js';
  import { icon } from '../../../modules/studio/icons.js';
  import Img from '../ui/Img.svelte';

  let { asset } = $props();
  const items = $derived(sourceItems(asset).map((x) => {
    const n = normalizeItem(x.raw);
    return { ...x, src: x.kind === 'audio' ? '' : n.thumbUrl || n.poster || n.previewUrl || n.url,
      tag: x.origin ? t('源视频') : roleTag(x.role), name: x.origin ? t('源视频') : roleName(x.role) };
  }));
</script>

{#if items.length}
  <div class="sf-srcs" role="group" aria-label={t('使用的素材')} data-hscroll>
    {#each items as x, i (i)}
      <button class="cp-item" type="button" title={x.name} aria-label={x.name} onclick={() => openPreview(items.map((y) => y.raw), i)}>
        <span class="cp-att">
          {#if x.src}<Img src={x.src} alt="" passive />{:else}<span class="cp-att-ic">{@html icon(x.role === 'song' ? 'music' : 'audio')}</span>{/if}
        </span>
        <span class="cp-cap">{x.tag}</span>
      </button>
    {/each}
  </div>
{/if}
