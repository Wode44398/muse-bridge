<script>
  // 模型中心 › 搜索资源 › 搜索源：按语言看顺序、拖着排次序、逐个启停
  import HubSearch from '../../components/modelhub/search/HubSearch.svelte';
  import { Empty, Row, Seg, Switch } from '../ui.js';
  import { cx } from '../context.svelte.js';
  import { opsOf } from './ops.js';
  const KIT = { Empty, Row, Seg, Switch }, ops = opsOf('modelSearch');
</script>

<HubSearch shell="look" kit={KIT} phone={!cx.wide} {ops} />
