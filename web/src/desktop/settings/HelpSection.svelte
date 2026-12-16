<script>
  // 桌面设置 › 反馈：一张信纸 + 附件，去向的勾选与管理员开关。状态在外壳创建的控制器里（./ctx.js 的 useDesk），这里只画。
  import { useDesk } from './ctx.js';
  import DButton from '../kit/DButton.svelte';
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import { t } from '../../lib/i18n.js';
  import { SI } from '../../lib/settingsIcons.js';

  const D = useDesk();
  const { fb } = D;
  const svgOf = (name, w = 1.6) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${SI[name] || ''}</svg>`;
</script>
<div class="fb card" class:hl-line={D.fl('feedback')}>
  <textarea rows="6" placeholder={t('描述问题或建议…')} bind:value={fb.fbText}></textarea>
  {#if fb.fbAtts.length}
    <div class="fb-atts">
      {#each fb.fbAtts as a (a.name)}
        <span class="fba" class:pending={a.pending}>{a.name}<button onclick={() => { fb.fbAtts = fb.fbAtts.filter((x) => x !== a); }} aria-label={t('移除')}>{@html svgOf('plus', 2)}</button></span>
      {/each}
    </div>
  {/if}
  {#if fb.fbUp?.mode === 'push'}
    <div class="fb-consent">
      <span class="fb-consent-tx"><b>{t('同时发送给 {to}', { to: fb.fbDest.to })}</b>{fb.fbDest.public ? t('开启后，将同时向 {to} 发送反馈文字、所在界面、版本与系统信息，不含账号名与服务器地址。此内容将公开发布，所有人可见，请勿填写隐私信息、账号或密钥。图片不公开发布，仅记录数量；视频不发送。', { to: fb.fbDest.to }) : t('开启后，将同时向 {to} 发送反馈文字、所在界面、版本与系统信息，不含账号名与服务器地址。图片最多 3 张，按原样发送，截图中的内容开发者均可见；视频不发送。', { to: fb.fbDest.to })}</span>
      <DSwitch bind:checked={fb.fbConsent} />
    </div>
  {/if}
  <div class="fb-acts">
    <DButton variant="ghost" onclick={() => fb.fbFileInput.click()}>{t('添加图片 / 视频')}</DButton>
    <input type="file" accept="image/*,video/*" multiple hidden bind:this={fb.fbFileInput} onchange={fb.onFbFiles} />
    <span class="sp"></span>
    {#if fb.fbDone}<span class="ok">{t('反馈已提交')}</span>{/if}
    {#if fb.fbErr}<span class="err sel-text">{fb.fbErr}</span>{/if}
    <DButton variant="primary" disabled={fb.fbBusy} onclick={fb.submitFeedback}>{fb.fbBusy ? t('提交中…') : t('提交反馈')}</DButton>
  </div>
</div>
{#if fb.fbUpNote && fb.fbUp?.admin && fb.fbUp.libraryDir}<p class="fb-note sel-text">{fb.fbUpNote}</p>{/if}
{#if fb.fbInboxLine}<p class="fb-note sel-text" class:bad={!!fb.fbUp.lastPullError || fb.fbUp.reason === 'no-relay'}>{fb.fbInboxLine}</p>{/if}
{#if fb.fbUp?.admin && fb.fbUp.mode !== 'inbox' && !fb.fbUp.reason}
  <DGroup foot={fb.fbUp.pending ? t('{n} 条反馈尚未发送，恢复连接后将自动补发。', { n: fb.fbUp.pending }) : ''}>
    <DRow title={t('同时向 {to} 发送用户反馈', { to: fb.fbDest.to })} sub={fb.fbUp.relayHost ? t('发往 {host}。', { host: fb.fbUp.relayHost }) : ''} highlight={D.fl('fbup')}>
      {#snippet trailing()}<DSwitch checked={fb.fbUp.mode === 'push'} disabled={fb.fbUpBusy} onchange={fb.onFbUp} />{/snippet}
    </DRow>
  </DGroup>
{/if}

<style>
  @import './kit.css';
</style>
