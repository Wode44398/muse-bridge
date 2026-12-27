<script>
  // 一个适配层在场：取数、开始轮询，卸载时收尾。单独成组件：open() 里可以用 $effect，要在组件初始化时调；
  // 扩展的适配层晚到，到了才挂上来，第一次进页也就有轮询和订阅。
  import { onDestroy, untrack } from 'svelte';
  import { cx } from '../context.svelte.js';
  import { readFrom } from '../adapters/index.js';
  import { onReconnect } from './reconnect.svelte.js';
  let { a, arg = undefined } = $props();
  const stop = untrack(() => { readFrom(a).catch(() => {}); return a.open?.(cx, arg ? { arg } : undefined); });
  onReconnect(() => { readFrom(a, true).catch(() => {}); });
  onDestroy(() => stop?.());
</script>
