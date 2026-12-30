<script>
  // 分页扩展：Media Studio、Codex、Antigravity、dimensio 装没装、开没开。正文与旧外壳共用（components/ext/plugins/ModuleTiles）
  import '../../components/ext/cz.css';
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { me } from '../../lib/state.svelte.js';
  import ModuleTiles from '../../components/ext/plugins/ModuleTiles.svelte';
  import '../../components/ext/look.css';
  import { Row, Said, Switch } from '../ui.js';
  import { plugins } from '../state/plugins.svelte.js';
  import { opsOf } from './ops.js';
  const mods = $derived(plugins().mods), KIT = { Said, Switch }, ops = opsOf('pluginAdmin');
  // 别处拨了开关、别的设备改了：App 经总线刷新 me.agents，这里跟着重读
  let first = true;
  $effect(() => { JSON.stringify(me.agents); if (first) { first = false; return; } untrack(() => mods.load()); });
</script>

{#if mods.upPct >= 0}<Row label={t('上传离线包')} value={mods.upPct < 100 ? t('上传中 {p}%', { p: mods.upPct }) : t('安装中…')} />{/if}
{#if mods.data}<div class="cz czl"><ModuleTiles {mods} kit={KIT} {ops} /></div>
{:else if mods.loadErr}<Row label={mods.loadErr} tone="err" />
{:else}{#each { length: 4 } as _, i (i)}<Row loading />{/each}{/if}
