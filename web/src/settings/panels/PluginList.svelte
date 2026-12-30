<script>
  // 管理插件的几节：可更新、已安装、插件市场、Bridge 自带。正文与旧外壳共用（components/ext/PluginsPanel），一节画一份，数据共用一份
  import '../../components/ext/cz.css';
  import PluginsPanel from '../../components/ext/PluginsPanel.svelte';
  import '../../components/ext/look.css';
  import { Act, Btn, Empty, Pick, Pop, Row, Said, Seg, Switch, ToggleRow } from '../ui.js';
  import { useShell } from '../shell/ctx.js';
  import { panelConfirm, panelToast } from '../state/panel-ask.js';
  import { entryArg, plugins } from '../state/plugins.svelte.js';
  import { loadPending } from '../restart.svelte.js';
  import { leave } from '../guard.js';
  import { opsOf } from './ops.js';
  let { part, id = '', ch = '' } = $props();
  const { nav, page } = useShell(), KIT = { Act, Btn, Empty, Pick, Pop, Row, Said, Seg, Switch, ToggleRow }, ops = opsOf('pluginAdmin');
  const go = { open: (p) => nav.push({ page: 'plugins/detail', arg: p.id }), market: (x) => nav.push({ page: 'plugins/entry', arg: entryArg(x) }), publish: (p) => nav.push({ page: 'plugins/publish', arg: p.id }), panel: (p) => nav.push({ page: 'plugins/panel', arg: p.id }), leave: () => leave('close'), back: () => nav.pop() };
  // 开关、换版本以后可能要重启才生效：页顶那一条跟着变
  const store = $derived(plugins().store), waits = $derived((store.data?.plugins || []).filter((p) => p.pendingRestart || p.override?.pending).length);
  let was = -1;
  $effect(() => { const n = waits; if (was >= 0 && n !== was) loadPending(); was = n; });
</script>

<div class="cz czl"><PluginsPanel skin="look" {part} {id} {ch} {store} kit={KIT} nav={go} toast={panelToast} confirm={panelConfirm} onguard={(g) => page?.hold(g)} {ops} /></div>
