<script>
  // 生成邀请码：权限、有效期。注册关着时先开放，说清楚后果，按钮上写明。生成以后就在这里给码
  import { copyText } from '../../../lib/clipboard.js';
  import { t } from '../../../lib/i18n.js';
  import { Btn, Check, Foot, Seg } from '../../ui.js';
  import { boxed, closed, createInvite } from '../../adapters/members.svelte.js';
  import { tierName } from '../../state/membersView.js';
  import { reasonOf } from '../../state/reason.js';
  import { whenText } from '../../state/serverView.js';
  let { onclose } = $props();
  const TIERS = [{ value: 'user', label: t('普通') }, { value: 'pro', label: t('完全信任') }], DAYS = [1, 7, 30, 90].map((n) => ({ value: n, label: t('{n} 天', { n }) }));
  let tier = $state('user'), days = $state(7), sure = $state(false), busy = $state(false), why = $state(''), made = $state.raw(/** @type {any} */ (null)), copied = $state(false);
  const shut = $derived(closed());
  async function make(e) {
    e.preventDefault();
    if (busy) return;
    if (tier === 'pro' && !sure) { why = t('请先确认授予完全信任'); return; }
    busy = true; why = '';
    try { made = await createInvite({ tier, days, open: shut }); } catch (err) { why = reasonOf(err); } finally { busy = false; }
  }
  async function copy() { copied = await copyText(made.code); if (!copied) why = t('复制失败'); }
  const all = (e) => { const r = document.createRange(); r.selectNodeContents(e.currentTarget); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); };
</script>

{#if made}
  <!-- 复制有按钮；点一下全选是给鼠标的捷径 --><!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <p class="lk-lku" onclick={all}>{made.code}</p>
  <p class="lk-lkn">{[tierName(made), made.expiresAt ? t('{time} 前有效', { time: whenText(made.expiresAt) }) : '', t('可使用一次')].filter(Boolean).join(' · ')}</p>
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('关闭')}</Btn><Btn kind="main" onclick={copy}>{copied ? t('已复制') : t('复制邀请码')}</Btn></Foot>
{:else}
  <form onsubmit={make}>
    <div class="lk-fr far"><span>{t('权限')}</span><Seg options={TIERS} value={tier} label={t('权限')} onchange={(v) => { tier = v; sure = false; why = ''; }} /></div>
    {#if tier === 'pro'}<label class="sure"><Check on={sure} label={t('确认授予完全信任')} onchange={(v) => { sure = v; why = ''; }} /><span>{boxed() ? t('可使用命令行；相关进程在其独立沙箱中运行，无法访问其他成员的数据和服务器凭据') : t('可使用命令行，能读取服务器上所有成员的数据与全部凭据，权限等同管理员')}</span></label>{/if}
    <div class="lk-fr far"><span>{t('有效期')}</span><Seg options={DAYS} value={days} label={t('有效期')} onchange={(v) => (days = v)} /></div>
    {#if shut}<p class="lk-hint shut">{t('注册当前处于关闭状态。开放后，所有持有未使用邀请码的用户均可注册账号。')}</p>{/if}
    <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在生成…')}>{shut ? t('开放注册并生成') : t('生成')}</Btn></Foot>
  </form>
{/if}

<style>
  .far { justify-content: space-between; }
  .sure { display: flex; align-items: flex-start; gap: 4px; border-top: 1px solid var(--lk-line); padding: 10px 0; font-size: 13px; line-height: 19px; color: var(--lk-ink2); }
  .sure :global(.lk-chk) { margin: -12px 0 -12px -4px; }
  .shut { border-top: 1px solid var(--lk-line); padding: 12px 0 0 !important; color: var(--lk-warn); }
</style>
