<script>
  import { heal } from '../../../modules/studio/heal.js';

  // 一版一个实例。原图可能先命中缓存，预览图也可能先解码，只有第一张可用图触发版本过渡。
  let { src, original, current = true, alt = '', onready } = $props();
  const upgrade = $derived(!!original && original !== src);
  let full = $state(false), ready = $state(false), failures = 0;

  function load(node, isFull) {
    let disposed = false;
    async function onstate(state) {
      if (state !== 'ok' && state !== 'failed') return;
      let ok = state === 'ok';
      if (ok) {
        try { await node.decode?.(); } catch { ok = false; }
      }
      if (disposed || !node.isConnected) return;
      if (!ok && ++failures < (upgrade ? 2 : 1)) return;
      if (ok && isFull) full = true;
      if (ready) return;
      ready = true;
      onready?.(node.parentElement, node);
    }
    const retry = heal(node, { onstate });
    return {
      destroy() {
        disposed = true;
        retry.destroy();
        // 切版或松开对照时，移除节点本身不一定会中断大图下载。
        if (!node.complete) node.removeAttribute('src');
      },
    };
  }
</script>

<div class="bw-ly" style:visibility={ready ? null : 'hidden'}>
  {#if !full}
    <img class="bw-ly" {src} {alt} draggable="false" use:load={false} />
  {/if}
  {#if upgrade && (current || full)}
    <!-- 透明作品不能把两张图叠着显示。解码后同一次更新撤掉预览、显示原图。 -->
    <img class="bw-ly" src={original} {alt} draggable="false" decoding="async" fetchpriority="low"
      style:visibility={full ? 'visible' : 'hidden'} use:load={true} />
  {/if}
</div>
