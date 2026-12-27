<script>
  // 页面在场时让它用到的适配层取数、开始轮询，离开就收尾。往里走了一层、底下这一页不可见时，它随之卸载，轮询也就停了。
  import { untrack } from 'svelte';
  import { adapter, loadExt } from '../adapters/index.js';
  import { extHere } from '../context.svelte.js';
  import { adaptersOf } from '../core/refs.js';
  import AdapterLive from './AdapterLive.svelte';
  import { onReconnect } from './reconnect.svelte.js';
  let { page, arg = undefined } = $props();
  // 页名旁的点由根页去读。网络、更新两页的点归概况那一份，页里没有用到它：让它在场，就会跟着概况每 10 秒重读一遍资源与对话
  const ids = untrack(() => adaptersOf({ ...page, attention: undefined }));
  const mine = (a) => !a.lazy || page.id.startsWith(`agents/${a.ext || a.id}`);   // 取数会把后台进程拉起来的，只有进它自己的页才取
  const fetchExt = () => { for (const id of ids) if (!adapter(id) && extHere(id)) loadExt(id); };
  // 装没装要等名单：定下来了再取
  const here = $derived(ids.filter(extHere).join());
  $effect.pre(() => { here; untrack(fetchExt); });
  onReconnect(fetchExt);
</script>

{#each ids as id (id)}{@const a = adapter(id)}{#if a && mine(a)}<AdapterLive {a} {arg} />{/if}{/each}
