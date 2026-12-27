<script>
  // 修改密码：原密码、新密码、确认新密码。校验与保存和旧外壳共用一份
  import { untrack } from 'svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { createPasswordChange } from '../../../lib/settings/common.svelte.js';
  import { Btn, Field, Foot } from '../../ui.js';
  let { onclose } = $props();
  const pw = createPasswordChange();
  untrack(() => { pw.form = { old: '', next: '', again: '', busy: false, err: '' }; });
  async function save(e) {
    e.preventDefault();
    await pw.save();
    if (pw.done) { onclose?.(); showToast(t('已修改，其他设备需使用新密码重新登录')); }
  }
  const clear = () => { if (pw.form) pw.form.err = ''; };
</script>

{#if pw.form}
  <form onsubmit={save}>
    <Field label={tc('field', '原密码')} type="password" auto="current-password" bind:value={pw.form.old} oninput={clear} focus />
    <Field label={tc('field', '新密码')} type="password" auto="new-password" bind:value={pw.form.next} placeholder={t('至少 8 位')} oninput={clear} />
    <Field label={tc('field', '确认新密码')} type="password" auto="new-password" bind:value={pw.form.again} oninput={clear} />
    <Foot why={pw.form.err}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" busy={pw.form.busy} busyText={t('正在保存…')}>{t('保存')}</Btn></Foot>
  </form>
{/if}
