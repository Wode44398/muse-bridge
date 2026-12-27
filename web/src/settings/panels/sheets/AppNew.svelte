<script>
  // 手动登记一个应用：名称、返回地址、要不要密钥。编号与密钥回来以后在页里显示
  import { t, tc } from '../../../lib/i18n.js';
  import { ui } from '../../../lib/state.svelte.js';
  import { Btn, Field, Foot, ToggleRow } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { createApp } from '../../state/access.svelte.js';
  import { reasonOf } from '../../state/reason.js';
  let { onclose } = $props();
  let name = $state(''), uri = $state(''), secret = $state(false), busy = $state(false), why = $state('');
  async function create(e) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    busy = true; why = '';
    try { await createApp({ name: name.trim(), redirectUri: uri.trim(), secret }); onclose?.(); } catch (err) { why = reasonOf(err, t('登记失败')); }
    busy = false;
  }
</script>

<form onsubmit={create}>
  <Field label={t('应用名称')} bind:value={name} placeholder={t('例如：{v}', { v: 'Muse' })} focus={!cx.touch} disabled={busy} oninput={() => (why = '')} />
  <Field label={t('返回地址')} bind:value={uri} placeholder={t('可选')} mode="url" bad={why} disabled={busy} oninput={() => (why = '')} />
  <ToggleRow label={t('同时生成应用密钥')} on={secret} disabled={busy} onchange={(v) => (secret = v)} />
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={tc('connector', '正在登记…')} disabled={!name.trim() || ui.offline}>{tc('connector', '登记')}</Btn></Foot>
</form>
