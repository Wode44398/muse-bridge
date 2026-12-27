<script>
  // 插件自己的控制面板：占满页名以下的地方，里面长什么样由插件管。安卓 App 不进这里，由原生另起一页（settings/plugin.js）
  import PluginFrame from '../../components/ext/PluginFrame.svelte';
  import { t } from '../../lib/i18n.js';
  import { pluginPanels } from '../../lib/pluginPanels.svelte.js';
  import { Empty } from '../ui.js';
  import { useShell } from '../shell/ctx.js';
  let { arg = '' } = $props();
  const { nav } = useShell(), p = $derived(pluginPanels.list.find((x) => x.id === arg));
</script>

{#if p}<div class="fill">{#key p.id}<PluginFrame id={p.id} page={p.page} mode="panel" onBack={() => nav.pop()} />{/key}</div>
{:else}<Empty text={t('此插件面板不可用：插件已停用或卸载。')} />{/if}

<style>
  /* 页名占去的高度以外都给它；底下那截页边收回来，外面就不用再滚一层 */
  .fill { height: calc(100dvh - 112px); margin-bottom: -56px; }
  :global(.look.phone) .fill { height: calc(100dvh - 142px - var(--lk-top) - var(--lk-bottom)); margin: 0 -20px -40px; }
</style>
