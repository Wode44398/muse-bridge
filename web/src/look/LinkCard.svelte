<script>
  // 一次性链接：只在生成的那一次显示，关掉就取不回来。写明是谁的、到几点。lost：换过却没收到
  import { t } from '../lib/i18n.js';
  import Btn from './Btn.svelte';
  import Foot from './Foot.svelte';
  let { title = '', url = '', until = '', copied = false, lost = false, onagain, oncopy, onclose } = $props();
  const all = (e) => { const r = document.createRange(); r.selectNodeContents(e.currentTarget); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
</script>
<div class="lk-sheet"><h2 class="lk-h2">{title}</h2>
  {#if lost}<p class="lk-akp">{t('已生效，但未收到链接，请重新生成。')}</p><Foot><Btn kind="quiet" onclick={onclose}>{t('关闭')}</Btn><Btn kind="main" onclick={onagain}>{t('重新生成')}</Btn></Foot>
  {:else}<!-- 复制有按钮；点一下全选是给鼠标的捷径 --><!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions --><p class="lk-lku" onclick={all}>{url}</p><p class="lk-lkn">{until ? t('{at} 前有效，仅显示一次。', { at: until }) : t('仅显示一次。')}</p>
    <Foot><Btn kind="quiet" onclick={onclose}>{t('关闭')}</Btn><Btn kind="main" onclick={() => oncopy?.(url)}>{copied ? t('已复制') : t('复制链接')}</Btn></Foot>{/if}</div>
