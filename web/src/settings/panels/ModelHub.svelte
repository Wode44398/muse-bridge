<script>
  // 模型中心 › 模型服务：正文与旧外壳共用（components/modelhub/HubHome）；点开的详情是挂在应用根上的浮层（HubOverlays）
  import HubHome from '../../components/modelhub/HubHome.svelte';
  import { Act, Empty, Row, Section, Seg, Switch } from '../ui.js';
  import { cx } from '../context.svelte.js';
  import { panelConfirm } from '../state/panel-ask.js';
  import { useShell } from '../shell/ctx.js';
  import { held } from './held.js';
  import { opsOf } from './ops.js';
  const { nav } = useShell(), KIT = { Act, Empty, Row, Section, Seg, Switch }, ops = opsOf('models');
</script>

<HubHome shell="look" kit={KIT} phone={!cx.wide} confirm={panelConfirm} onplugin={(id) => nav.push({ page: 'plugins/panel', arg: id })} held={held('models.list')} {ops} />
