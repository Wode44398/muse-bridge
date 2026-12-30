<script>
  // 全文按哪个项目、哪个型号来算。只管预览，不改预设
  import { t } from '../../../lib/i18n.js';
  import { Pick } from '../../ui.js';
  let { desk, models, projects } = $props();
  const P = $derived([{ value: '', label: t('所有项目共有') }, ...(projects ?? []).map((p) => ({ value: p.path, label: p.name }))]);
  const M = $derived(models ?? []);
</script>
<div class="of"><span>{t('预览对象')}</span><Pick label={t('预览项目')} options={P} value={desk.cwd} onchange={(v) => (desk.cwd = v)} />{#if M.length}<Pick label={t('预览型号')} options={M} value={desk.model} onchange={(v) => (desk.model = v)} />{/if}</div>
<style>
  .of { display: flex; align-items: center; gap: 14px; min-height: 40px; font-size: 14px; color: var(--lk-ink2); }
  .of > span:first-child { margin-right: auto; white-space: nowrap; }
</style>
