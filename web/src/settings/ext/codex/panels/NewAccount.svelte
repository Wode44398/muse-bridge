<script>
  // 添加 ChatGPT 账号：设备码登录，或直接用 API 密钥。加完回到账号列表
  import { onDestroy } from 'svelte';
  import { t, tr } from '../../../../lib/i18n.js';
  import { showToast } from '../../../../lib/toast.svelte.js';
  import { errorText } from '../../../../lib/adminUserChange.js';
  import { api } from '../../../../lib/api.js';
  import { accLabel, flowStateText } from '../../../../lib/codex/settings-logic.js';
  import { accountById, cx } from '../../../../lib/codex/settings.svelte.js';
  import { Btn, Foot, Section, TextRow } from '../../../ui.js';
  import { useShell } from '../../../shell/ctx.js';
  import pool from '../pool.svelte.js';
  import Device from '../parts/Device.svelte';
  const { nav } = useShell();
  let name = $state(''), keyName = $state(''), key = $state(''), waiting = $state(false), busy = $state(false), why = $state(''), alive = true;
  cx.errors = { ...cx.errors, login: '' };   // 上一次没登成的原因不带过来
  onDestroy(() => { alive = false; });

  async function done(flow) {
    await pool.reread?.('list');
    const a = accountById(flow.accountId);
    showToast(flow.state === 'duplicate' ? flowStateText('duplicate') : t('已添加「{name}」', { name: a ? accLabel(a) : t('ChatGPT 账号') }));
    if (alive) nav.pop();
  }
  async function add() {
    if (busy || !key.trim()) return;
    busy = true; why = '';
    try {
      const r = await api.post('/api/codex/pool/apikey', { apiKey: key.trim(), label: keyName.trim() });
      await pool.reread?.('list');
      showToast(t('已添加「{name}」', { name: r?.account?.label || keyName.trim() || t('API 密钥') }));
      if (alive) nav.pop();
    } catch (e) { why = tr(errorText(e)) || t('添加失败'); }
    finally { busy = false; }
  }
</script>

<Section title={t('ChatGPT 账号')} desc={t('请先在 ChatGPT 网页版「设置 › 安全」中开启设备码登录。')}>
  <TextRow id="codexNew.name" label={t('备注名')} value={name} placeholder={t('可选')} max={40} form disabled={waiting} onchange={(v) => (name = v)} />
  <div data-row="codexNew.login"><Device label={name} bind:waiting ondone={done} /></div>
</Section>
<Section title={t('改用 API 密钥')}>
  <TextRow label={t('备注名')} value={keyName} placeholder={t('可选')} max={40} form onchange={(v) => (keyName = v)} />
  <TextRow id="codexNew.key" label={t('API 密钥')} value={key} placeholder="sk-…" secret form onchange={(v) => { key = v; why = ''; }} />
  <Foot {why}><Btn kind="main" {busy} busyText={t('正在验证…')} disabled={!key.trim()} onclick={add}>{t('验证并添加')}</Btn></Foot>
</Section>
