<script>
  // 自己的 Claude 账号：改名字、标套餐（自动识别不出时才需要标）
  import { untrack } from 'svelte';
  import { t, tr } from '../../../lib/i18n.js';
  import { errorText } from '../../../lib/adminUserChange.js';
  import { PLAN_CHOICES } from '../../../lib/agentSettings.svelte.js';
  import { Btn, Field, Foot, Seg } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { mineClaude } from '../../adapters/claudePool.svelte.js';
  let { arg, onclose } = $props();
  const was = untrack(() => mineClaude.data?.accounts?.find((a) => a.id === arg)), shown = tr(was?.label || '');
  let label = $state(shown), plan = $state(was?.plan || ''), busy = $state(false), why = $state('');
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    busy = true; why = '';
    // 名字没动过就不交：「账号 2」这类自动起的名字存的是中文，界面上跟着语言显示
    try { await mineClaude.post('update', { id: arg, ...(label.trim() && label !== shown ? { label: label.trim() } : {}), plan }); onclose?.(); }
    catch (err) { why = tr(errorText(err)) || t('保存失败'); }
    finally { busy = false; }
  }
</script>

<form onsubmit={save}>
  <Field label={t('名称')} bind:value={label} focus={!cx.touch} />
  <div class="lk-fr far"><span>{t('套餐')}</span><Seg options={PLAN_CHOICES()} value={plan} label={t('套餐')} onchange={(v) => (plan = v)} /></div>
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在保存…')}>{t('保存')}</Btn></Foot>
</form>

<style>.far { justify-content: space-between; }</style>
