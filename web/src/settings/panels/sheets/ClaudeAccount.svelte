<script>
  // 添加、编辑 Claude 账号。带 arg 是编辑：令牌留空则不变
  import { untrack } from 'svelte';
  import { t, tr } from '../../../lib/i18n.js';
  import { errorText } from '../../../lib/adminUserChange.js';
  import { PLAN_CHOICES, accLabel, ags } from '../../../lib/agentSettings.svelte.js';
  import { Btn, Field, Foot, Seg } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { saveAccount } from '../../adapters/claudePool.svelte.js';
  let { arg = undefined, onclose } = $props();
  const was = untrack(() => ags.accounts.find((a) => a.id === arg)), isNew = !was;
  let label = $state(was ? accLabel(was.label) : ''), token = $state(''), plan = $state(was?.plan || ''), busy = $state(false), why = $state(''), empty = $state(false);
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    if (isNew && !token.trim()) { empty = true; why = t('令牌不能为空'); return; }
    busy = true; why = '';
    // 名字没动过就把原名交回去：「账号 2」这类自动起的名字存的是中文，界面上跟着语言显示
    try { await saveAccount({ id: was?.id, label: was && label === accLabel(was.label) ? was.label : label, token, plan }); onclose?.(); }
    catch (err) { why = tr(errorText(err)) || t('保存失败'); }
    finally { busy = false; }
  }
</script>

<form onsubmit={save}>
  <Field label={t('名称')} bind:value={label} placeholder={t('例如：主账号')} focus={!cx.touch} />
  <Field label={t('令牌')} type="password" bind:value={token} bad={empty ? why : ''} oninput={() => { empty = false; why = ''; }} placeholder={isNew ? 'sk-ant-oat…' : was.hasToken ? t('留空则保持不变（当前 …{tail}）', { tail: was.tokenTail || '' }) : t('留空则使用本机登录凭证')} />
  <div class="lk-fr"><span>{t('套餐')}</span><Seg options={PLAN_CHOICES()} value={plan} label={t('套餐')} onchange={(v) => (plan = v)} /></div>
  <p class="lk-hint how">{t('在目标账号已登录的状态下运行 claude setup-token，然后粘贴返回的长期 token。')}</p>
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={isNew ? t('正在添加…') : t('正在保存…')}>{isNew ? t('添加') : t('保存')}</Btn></Foot>
</form>

<style>
  .how { border-top: 1px solid var(--lk-line); padding: 12px 0 4px !important; }
  .lk-fr { justify-content: space-between; }
</style>
