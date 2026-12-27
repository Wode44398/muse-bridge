<script>
  // 浮层在手机上是推入的一页：页名和设置里别的页一样，跟着正文滚，滚走以后由左上角长开的返回钮（HubBar）写着。
  // 放在每个浮层自己那块滚动区的最前面；写什么由外框给（provideHead）。宽屏和旧外壳里标题在外框的顶栏，这里什么都不出
  import { useHead } from './head.js';
  import BrandLogo from './BrandLogo.svelte';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  const head = useHead();
</script>

{#if head?.on}
  <header class="hb-ttl"><h1 class="lk-h1">{#if head.logo}<BrandLogo plain size={26} logo={head.logo} name={head.logoName || head.title} />{/if}<span use:fadeOverflow>{head.title}</span></h1>
    {#if head.sub}<p use:fadeOverflow>{head.sub}</p>{/if}</header>
{/if}
