<script>
  // 重置一位成员的密码。服务器会同时把他的设备都退出登录，这里先说清楚
  import { untrack } from 'svelte';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { t } from '../../../lib/i18n.js';
  import { Act, Btn, Field, Foot } from '../../ui.js';
  import { member, resetPassword } from '../../adapters/members.svelte.js';
  import { cx } from '../../context.svelte.js';
  import { reasonOf } from '../../state/reason.js';
  let { arg, onclose } = $props();
  const id = untrack(() => arg), name = $derived(member(id)?.name || '');
  let password = $state(''), show = $state(false), busy = $state(false), why = $state('');
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    if (password.length < 8) { why = t('密码至少 8 位'); return; }
    busy = true; why = '';
    try { await resetPassword(id, password); onclose?.(); showToast(t('已重置密码')); } catch (err) { why = reasonOf(err); } finally { busy = false; }
  }
</script>

{#snippet eye()}<Act onclick={() => (show = !show)}>{show ? t('隐藏') : t('显示')}</Act>{/snippet}
<form onsubmit={save}>
  <div class="lk-fr"><span>{t('成员')}</span><b>{name}</b></div>
  <Field label={t('新密码')} type={show ? 'text' : 'password'} auto="new-password" bind:value={password} placeholder={t('至少 8 位')} bad={why} oninput={() => (why = '')} focus={!cx.touch} trail={eye} />
  <p class="lk-hint note">{t('该成员的全部设备将退出登录。')}</p>
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在重置…')}>{t('重置')}</Btn></Foot>
</form>

<style>
  .note { border-top: 1px solid var(--lk-line); padding: 12px 0 0 !important; }
</style>
