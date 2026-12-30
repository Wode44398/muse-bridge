<script>
  import { t } from '../../../lib/i18n.js';
  import { kindOf, codexArtifactUrl } from '../../../lib/preview.svelte.js';
  import { preview, visit } from '../../../lib/codex/journal.svelte.js';
  import Icon from '../Icon.svelte';
  import VideoThumb from '../VideoThumb.svelte';
  let { files, gallery = false } = $props();
  let broken = $state({});
  // 全局自愈（mediaHeal）换线路重试过、带 _heal 的那次也失败才算坏
  const lost = (e, path) => { if (/[?&]_heal=/.test(e.currentTarget.src)) broken[path] = true; };
</script>

<div class="j-files" class:gallery>
  {#each files as row, index}
    {@const file = row.file}
    {@const k = file.kind || kindOf(file.name)}
    <div class="j-tile">
      <button class="j-thumb" title={file.name} onclick={e => preview(files,index,e)}>
        {#if k === 'image' && !broken[file.path]}
          <img src={codexArtifactUrl(row.sid,file.path,{thumb:'grid'})} loading="lazy" decoding="async" alt={file.name} onerror={e => lost(e, file.path)} />
        {:else if k === 'video'}
          <VideoThumb sid={row.sid} {file} size="gallery" />
        {:else}<Icon name={k === 'audio' ? 'wave' : 'file'} />{/if}
        <span>{file.name}</span>
      </button>
      {#if gallery}<button class="j-source" title={t('打开线程')} onclick={() => visit(row)}>{row.title}</button>{/if}
    </div>
  {/each}
</div>