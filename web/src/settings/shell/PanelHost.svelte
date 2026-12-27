<script>
  // 清单里的复杂正文、弹层、头图：按名字取组件，取不到时说明并给重试
  import { t } from '../../lib/i18n.js';
  import { Act, Row } from '../ui.js';
  import { recovered } from '../chunk.js';
  import { loadPanel, panelNow } from '../panels/index.js';
  let { name, kind = 'panel', arg = undefined, props = {} } = $props();
  let C = $state.raw(null), failed = $state(false);
  $effect.pre(() => { const n = name, k = kind; C = panelNow(n, k) || null; failed = false; if (!C) get(n, k); });
  function get(n, k) {
    failed = false;
    loadPanel(n, k).then((x) => { if (n === name) C = x; }, (e) => { if (n === name && !recovered(e)) failed = true; });
  }
</script>

{#if C}<C {arg} {...props} />
{:else if failed}<div role="alert"><Row label={t('读取失败')}>{#snippet trail()}<Act onclick={() => get(name, kind)}>{t('重试')}</Act>{/snippet}</Row></div>
{:else if kind !== 'hero'}{#each { length: 3 } as _, i (i)}<Row loading />{/each}{/if}
