<script>
  // 添加 Google 账号：浏览器授权；服务器支持时也能直接填 Refresh Token，收在「高级」里。加完回到账号列表
  import { onDestroy } from 'svelte';
  import { t } from '../../../../lib/i18n.js';
  import { showToast } from '../../../../lib/toast.svelte.js';
  import { accLabel, addAgyAccountManual, agyPool, planChoices } from '../../../../lib/agy/pool.svelte.js';
  import { Btn, ChoiceRow, Foot, Section, TextRow } from '../../../ui.js';
  import { useShell } from '../../../shell/ctx.js';
  import { settled } from '../pool.svelte.js';
  import Google from '../parts/Google.svelte';
  const { nav } = useShell();
  let name = $state(''), plan = $state(''), token = $state(''), waiting = $state(false), busy = $state(false), why = $state(''), more = $state(false), alive = true;
  onDestroy(() => { alive = false; });
  function done(r) {
    settled(r);
    showToast(t('已添加「{name}」', { name: r?.account?.label ? accLabel(r.account.label) : name.trim() || t('Google 账号') }));
    if (alive) nav.pop();
  }
  async function add() {
    if (busy || !token.trim()) return;
    busy = true; why = '';
    const r = await addAgyAccountManual({ label: name, refreshToken: token, plan });
    busy = false;
    if (r.ok) done(r); else why = r.error || t('添加账号失败');
  }
</script>

<Section>
  <TextRow id="agyNew.name" label={t('备注名')} value={name} placeholder={t('留空则使用邮箱前缀')} max={60} form disabled={waiting} onchange={(v) => (name = v)} />
  <ChoiceRow label={t('套餐')} options={planChoices()} value={plan} as="segment" disabled={waiting} onchange={(v) => (plan = v)} />
  <div data-row="agyNew.login"><Google label={name} {plan} bind:waiting ondone={done} /></div>
</Section>
{#if agyPool.manualTokenSupported}
  <Section title={t('高级')} fold bind:open={more}>
    <TextRow label="Refresh Token" value={token} placeholder="1//…" secret form onchange={(v) => { token = v; why = ''; }} />
    <Foot {why}><Btn kind="main" {busy} busyText={t('正在验证…')} disabled={!token.trim()} onclick={add}>{t('验证并添加')}</Btn></Foot>
  </Section>
{/if}
