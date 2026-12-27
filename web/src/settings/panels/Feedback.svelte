<script>
  // 提交反馈：正文、图片与视频、要不要同时发给开发者。写到一半的存在模块里（state/feedback-draft.svelte.js），换页再回来还在。
  import { flip } from 'svelte/animate';
  import { scale } from 'svelte/transition';
  import { t } from '../../lib/i18n.js';
  import { DUR, Btn, Empty, Ic, Meter, ToggleRow, reduced } from '../ui.js';
  import { feedbackForm } from '../state/feedback-draft.svelte.js';

  const fb = feedbackForm();
  if (fb.fbDone) fb.openFeedback();   // 上一条已经交了，再进来是新的一条
  else { fb.fbConsent = false; fb.loadFbUp(); }   // 同意只对这一次算数，每次进来都从关闭开始

  const push = $derived(fb.fbUp?.mode === 'push'), pending = $derived(fb.fbAtts.some((a) => a.pending));
  const where = $derived(!fb.fbUp || push ? '' : fb.fbUp.mode === 'inbox' ? t('反馈将提交给开发者。') : t('反馈仅保存在此服务器上，由管理员查看。'));
  const risk = $derived(fb.fbDest.public
    ? t('开启后，将同时向 {to} 发送反馈文字、所在界面、版本与系统信息，不含账号名与服务器地址。此内容将公开发布，所有人可见，请勿填写隐私信息、账号或密钥。图片不公开发布，仅记录数量；视频不发送。', { to: fb.fbDest.to })
    : t('开启后，将同时向 {to} 发送反馈文字、所在界面、版本与系统信息，不含账号名与服务器地址。图片最多 3 张，按原样发送，截图中的内容开发者均可见；视频不发送。', { to: fb.fbDest.to }));
  const sent = $derived(fb.fbSentUp === 'queued' ? t('已提交，并将转发给 {to}。', { to: fb.fbDest.to }) : fb.fbSentUp === 'off' ? t('已提交，服务器管理员可查看。') : t('反馈已提交给开发者。'));
  const ms = () => (reduced() ? 0 : DUR.quick);
</script>

{#if fb.fbDone}
  <div class="done" role="status"><Empty title={t('感谢你的反馈')} text={sent} act={t('继续提交')} onact={fb.openFeedback} /></div>
{:else}
  <form data-row="feedback.form" onsubmit={(e) => { e.preventDefault(); if (!fb.fbBusy) fb.submitFeedback(); }}>
    <textarea class="lk-area" rows="6" bind:value={fb.fbText} placeholder={t('描述问题或建议…')} aria-label={t('描述问题或建议')}></textarea>
    <div class="atts" data-row="feedback.files">
      {#each fb.fbAtts as a (a)}
        <div class="att" class:busy={a.pending} animate:flip={{ duration: ms() }} transition:scale={{ duration: ms(), start: .9 }}>
          {#if a.kind === 'image' && a.url}<img src={a.url} alt={a.name} />{:else}<span class="film"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="6" width="12" height="12" rx="2.6" /><path d="M15.5 10.8l5-2.8v8l-5-2.8" /></svg><span class="nm">{a.name}</span></span>{/if}
          {#if a.pending}<span class="up" role="progressbar" aria-label={t('正在上传…')} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round((a.progress || 0) * 100)}><Meter p={a.progress || 0} on /></span>{/if}
          <button type="button" class="x" aria-label={t('移除「{name}」', { name: a.name })} title={t('移除')} onclick={() => fb.removeFbAtt(a)}><Ic n="x" s={13} w={2} /></button>
        </div>
      {/each}
      <button type="button" class="add" onclick={() => fb.fbFileInput?.click()}><Ic n="plus" s={20} /><span>{t('添加图片或视频')}</span></button>
      <input type="file" accept="image/*,video/*" multiple hidden bind:this={fb.fbFileInput} onchange={fb.onFbFiles} />
    </div>
    {#if push}<ToggleRow id="feedback.share" label={t('同时发送给 {to}', { to: fb.fbDest.to })} on={fb.fbConsent} onchange={(v) => (fb.fbConsent = v)} /><p class="lk-hint">{risk}</p>
    {:else if where}<p class="lk-hint">{where}</p>{/if}
    <div class="lk-fa">{#if fb.fbErr}<span class="lk-why" role="alert">{fb.fbErr}</span>{/if}<Btn type="submit" kind="main" busy={fb.fbBusy} busyText={t('提交中…')} disabled={pending || (!fb.fbText.trim() && !fb.fbAtts.length)}>{pending ? t('正在上传…') : t('提交')}</Btn></div>
  </form>
{/if}

<style>
  .atts { display: flex; flex-wrap: wrap; gap: 10px; padding: 14px 0; }
  .att, .add { position: relative; flex: none; width: 88px; height: 88px; border-radius: 12px; }
  .att img { width: 100%; height: 100%; object-fit: cover; border-radius: 12px; box-shadow: 0 0 0 .5px rgba(128, 120, 108, .5); }
  .film, .add { display: grid; place-content: center; justify-items: center; gap: 6px; background: var(--lk-fill); color: var(--lk-ink2); font-size: 12px; line-height: 16px; text-align: center; box-shadow: 0 0 0 .5px rgba(128, 120, 108, .5); }
  .film { width: 100%; height: 100%; border-radius: 12px; }
  .busy .film { padding-bottom: 26px; }   /* 名字让到进度条上面 */
  .nm { max-width: 74px; overflow: hidden; white-space: nowrap; }
  .add { width: 116px; padding: 0 8px; transition: color 140ms; }
  .add span { text-wrap: balance; }
  .add:hover { color: var(--lk-ink); }
  .add:focus-visible, .x:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: 2px; }
  .up { position: absolute; left: 8px; right: 8px; bottom: 8px; padding: 6px 7px; border-radius: 8px; background: var(--lk-raise); }
  .x { position: absolute; right: -7px; top: -7px; width: 24px; height: 24px; border-radius: 12px; display: grid; place-items: center; background: var(--lk-raise); color: var(--lk-ink); box-shadow: var(--lk-shadow); }
  .x::before { content: ''; position: absolute; inset: -8px; }
  .done { padding-top: 24px; }
</style>
