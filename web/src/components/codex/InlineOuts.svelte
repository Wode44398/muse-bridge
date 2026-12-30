<script>
  // 内联图表、媒体（图 / 视频 / 音频）、Codex 自带生图。
  // 跑着时由 WorkLog 紧跟在产生它的工具行下方原地渲染（新步骤继续长在它下面、绝不遮挡最新进展，且整个运行期零重挂载）；
  // 跑完折叠工作记录后由 Turn 摆在该工作段折叠条下方（留在它自己的阶段里，一直看得见）。
  import WidgetFrame from '../claude/WidgetFrame.svelte';
  import ChatMediaImage from '../claude/ChatMediaImage.svelte';
  import ChatMediaVideo from '../claude/ChatMediaVideo.svelte';
  import ChatMediaAudio from '../claude/ChatMediaAudio.svelte';
  import GenImage from './GenImage.svelte';
  import { codexArtifactUrl, openPreview, kindOf } from '../../lib/preview.svelte.js';
  import { send, enqueue } from '../../lib/codex/store.svelte.js';

  let { outs = [], sid = '', live = false, running = false } = $props();

  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
  // 图表里的按钮替你发话：跑着就排进「稍后发送」
  const widgetSend = (text) => (running ? enqueue(text) : send(text));
</script>

{#if outs.length}
  <div class="cx-outs">
    {#each outs as o (o.key)}
      {#if o.type === 'widget'}
        <div class="t-widget">{#key o.seg.id}<WidgetFrame seg={o.seg} {live} sendPrompt={widgetSend} />{/key}</div>
      {:else if o.type === 'gen'}
        <GenImage {sid} path={o.row.path} status={o.row.status} failure={o.row.failure} {live} />
      {:else if o.type === 'media'}
        <div class="t-media">
          {#key o.seg.id}
            {#if o.seg.mediaKind === 'image'}<ChatMediaImage id={o.seg.id} prompt={o.seg.prompt} ext={o.seg.ext || ''} />
            {:else if o.seg.mediaKind === 'video'}<ChatMediaVideo seg={o.seg} />
            {:else}<ChatMediaAudio seg={o.seg} />{/if}
          {/key}
        </div>
      {:else}
        {@const fk = kindOf(baseName(o.path))}
        {@const src = codexArtifactUrl(sid, o.path, fk === 'image' ? { thumb: 'preview' } : { name: baseName(o.path), media: true })}
        {#if fk === 'video'}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video class="t-av sq" {src} poster={codexArtifactUrl(sid, o.path, { thumb: 'grid' })} controls preload="none"></video>
        {:else if fk === 'audio'}
          <audio class="t-aud" {src} controls preload="metadata"></audio>
        {:else}
          <button class="t-gen sq" onclick={() => openPreview({ origin: 'codex', id: sid, path: o.path, name: baseName(o.path), kind: 'image' })} title={o.path}>
            <img {src} alt="" loading="lazy" />
          </button>
        {/if}
      {/if}
    {/each}
  </div>
{/if}

<style>
  .cx-outs { display: flex; flex-direction: column; gap: 8px; }
  .t-widget { margin: 2px 0; }
  .t-media { align-self: flex-start; max-width: 100%; }
  .t-gen { align-self: flex-start; --r: 12px; overflow: hidden; border: 1px solid var(--line2); background: var(--fill1); }
  .t-gen img { display: block; max-width: min(100%, 360px); max-height: 320px; object-fit: contain; }
  .t-av { align-self: flex-start; display: block; --r: 12px; max-width: min(100%, 480px); max-height: 320px; background: var(--fill2); }
  .t-aud { align-self: flex-start; width: min(100%, 420px); }
</style>
