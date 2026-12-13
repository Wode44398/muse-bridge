<script>
  // 图像：画布是这一类作品的墙（wall/Wall）。打开一张 = 进工作台（bench/Bench，盖在墙上面）：在工作台里接着说一句 = 续改这条链
  // （后端按 thread 重建上下文，不支持多轮的方言用上一张当参考图，§3.3），画着蒙版时只改选区；墙上发 = 另起一张。
  import { t } from '../../../lib/i18n.js';
  import { studio } from '../../../modules/studio/media.svelte.js';
  import { bench } from '../../../modules/studio/bench/store.svelte.js';
  import CreateFrame from '../CreateFrame.svelte';
  import Wall from '../wall/Wall.svelte';
  import Bench from '../bench/Bench.svelte';

  let { active = false, sideOpen = false, wide = false } = $props();

  const placeholder = $derived(studio.focus?.page === 'image' ? (bench.mask ? t('描述选区要改成什么') : t('接着改整张图'))
    : studio.drafts.image.inputs.some((x) => x.role === 'edit') ? t('怎么改这张图') : t('描述画面'));
</script>

{#snippet canvas()}
  <Wall page="image" {active} />
  <Bench {active} />
{/snippet}

<CreateFrame page="image" {active} {wide} title={t('图像')} {placeholder} sendLabel={t('生成')} {canvas} />
