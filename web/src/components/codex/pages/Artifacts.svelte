<script>
  import { t } from '../../../lib/i18n.js';
  import { kindOf, codexArtifactUrl } from '../../../lib/preview.svelte.js';
  import { preview, visit } from '../../../lib/codex/journal.svelte.js';
  import Icon from '../Icon.svelte';
  import VideoThumb from '../VideoThumb.svelte';
  let { files, gallery = false } = $props();
  let broken = $state({});
</script>

<div class="j-files" class:gallery>
  {#each files as row, index}
    {@const file = row.file}
    {@const k = file.kind || kindOf(file.name)}
    <div class="j-tile">
      <button class="j-thumb" title={file.name} onclick={e => preview(files,index,e)}>
        {#if k === 'image' && !broken[file.path]}
          <img src={codexArtifactUrl(row.sid,file.path,{name:file.name})} loading="lazy" decoding="async" alt={file.name} onerror={() => broken[file.path] = true} />
        {:else if k === 'video'}
          <VideoThumb sid={row.sid} {file} size="gallery" />
        {:else}<Icon name={k === 'audio' ? 'wave' : 'file'} />{/if}
        <span>{file.name}</span>
      </button>
      {#if gallery}<button class="j-source" title={t('打开线程')} onclick={() => visit(row)}>{row.title}</button>{/if}
    </div>
  {/each}
</div>