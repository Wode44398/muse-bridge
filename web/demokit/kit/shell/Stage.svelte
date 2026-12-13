<script>
  // 一块舞台：iframe 里跑样稿本体（视口 = 设备尺寸，媒体查询、vh、全局样式都按这块算），外面按可用空间等比缩放。
  // 外框和舞台只经 postMessage 说话：舞台常在不透明源里（bridge 预览的沙箱、file://），直接摸不到它的 window。
  import { onMount } from 'svelte';

  let { flags, w, h, scale = 1, caption = '', round = 0, onevent, onapi } = $props();
  let iframe = $state();
  let ready = $state(false);
  let failed = $state('');
  let seq = 0;
  const pending = new Map();
  const waiters = [];

  function onMessage(e) {
    if (!iframe || e.source !== iframe.contentWindow) return;
    const m = e.data;
    if (!m || m.__kit !== 1) return;
    if (m.re != null) {
      const p = pending.get(m.re);
      if (p) { pending.delete(m.re); m.ok ? p.res(m.value) : p.rej(new Error(m.error)); }
      return;
    }
    if (m.evt === 'ready') { ready = true; waiters.splice(0).forEach((r) => r()); }
    if (m.evt === 'error') failed = m.data?.message || '舞台加载失败';
    onevent?.(m.evt, m.data);
  }
  const whenReady = () => (ready ? Promise.resolve() : new Promise((r) => waiters.push(r)));
  function call(method, ...args) {
    return whenReady().then(() => new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      iframe.contentWindow.postMessage({ __kit: 1, id, method, args }, '*');
    }));
  }
  onMount(() => {
    onapi?.({ call, whenReady });
    window.addEventListener('message', onMessage);
    if (window.__kitFrameUrl) {
      const q = new URLSearchParams({ variant: flags.variant, theme: flags.theme, device: flags.device, params: JSON.stringify(flags.params || {}) });
      iframe.src = window.__kitFrameUrl + '?' + q;
    } else {
      // 舞台页一出生就按主题定好底色，加载途中不闪白
      const pre = `<script>window.__kitFrame=${JSON.stringify(flags).replace(/</g, '\\u003c')};document.documentElement.style.colorScheme=${JSON.stringify(flags.theme === 'dark' ? 'dark' : 'light')};<\/script>`;
      iframe.srcdoc = String(window.__kitFrameHtml || '').replace(/<head>/i, '<head>' + pre);
    }
    return () => window.removeEventListener('message', onMessage);
  });
</script>

<figure class="stage" style:width="{w * scale}px" style:height="{h * scale}px">
  <div class="frame" style:width="{w}px" style:height="{h}px" style:transform="scale({scale})" style:border-radius="{round}px" class:ready>
    <iframe bind:this={iframe} title={caption || '样稿舞台'} allow="clipboard-write; fullscreen"></iframe>
  </div>
  {#if failed}<div class="err" role="alert">{failed}</div>{/if}
  {#if caption}<figcaption>{caption}</figcaption>{/if}
</figure>

<style>
  .stage { position: relative; flex: none; margin: 0; }
  .frame { position: absolute; left: 0; top: 0; transform-origin: 0 0; overflow: hidden; background: var(--k-stage); box-shadow: var(--k-stage-shadow); }
  iframe { display: block; width: 100%; height: 100%; border: 0; background: transparent; opacity: 0; transition: opacity .25s; }
  .frame.ready iframe { opacity: 1; }
  figcaption { position: absolute; left: 0; right: 0; top: 100%; margin-top: 8px; text-align: center; font-size: 12px; color: var(--k-fg3); letter-spacing: .02em; }
  .err { position: absolute; inset: auto 12px 12px; padding: 8px 10px; border-radius: 10px; background: var(--k-cap-solid); color: var(--k-fg); font-size: 12px; box-shadow: var(--k-shadow); }
</style>
