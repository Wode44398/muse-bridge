<script>
  // 手机上浮起的一排：左边返回（页名滚走以后长开写上页名），右边至多一枚圆钮（连接设置）。y 是正文滚了多少
  import Back from '../../look/Back.svelte';
  import { t } from '../../lib/i18n.js';
  let { title = '', y = 0, onback, right = null } = $props();
</script>

<div class="lk-float tl hb-bar"><Back label={t('返回')} {title} show={y > 34} onclick={onback} /></div>
{#if right}<div class="lk-float tr hb-bar">{@render right()}</div>{/if}
