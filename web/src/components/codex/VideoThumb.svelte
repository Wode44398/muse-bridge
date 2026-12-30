<script>
  import Icon from './Icon.svelte';
  import { codexArtifactUrl } from '../../lib/preview.svelte.js';

  let { sid = '', file, size = 'message', local = '' } = $props();
  const small = $derived(size === 'small');
  const poster = $derived(file.path && codexArtifactUrl(sid, file.path, {
    thumb: size === 'gallery' ? 'grid' : '1',
  }));
  let failed = $state('');
  let ready = $state('');
  let failedLocal = $state('');
  // 全局自愈（mediaHeal）换线路重试过、带 _heal 的那次也失败才算坏
  const lost = (e) => { if (/[?&]_heal=/.test(e.currentTarget.src)) failed = poster; };
</script>

<i class="video-thumb vt-{size}" aria-hidden="true">
  {#if local && failedLocal !== local && (!poster || ready !== poster)}
    <video src={local + '#t=0.1'} muted playsinline preload="metadata" tabindex="-1" onerror={() => failedLocal = local}></video>
  {/if}
  {#if poster && failed !== poster}
    {#key poster}
      <img src={poster} alt="" loading="lazy" decoding="async" draggable="false"
        onload={() => ready = poster} onerror={lost} />
    {/key}
  {:else if size === 'message'}
    <b>{file.name}</b>
  {/if}
  <i class="play"><Icon name="play" size={small ? 14 : 20} /></i>
</i>

<style>
  .video-thumb { position: relative; display: grid; place-items: center; overflow: hidden; background: var(--fill1); font-style: normal; pointer-events: none; }
  .vt-message { width: 112px; height: 72px; }
  .vt-small { width: 32px; height: 32px; border-radius: 8px; }
  .vt-gallery { width: 100%; aspect-ratio: 16 / 10; }
  img, video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .play { position: relative; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; color: white; background: rgb(0 0 0 / 56%); }
  .vt-small .play { width: 19px; height: 19px; }
  b { position: absolute; bottom: 5px; width: 90%; color: var(--fg2); font-size: 11px; font-weight: 400; white-space: nowrap; text-align: center; overflow: hidden; text-overflow: ellipsis; }
</style>
