<script>
  // 没成的那一版：原因（一句中文，上游原话收进详情）、重试（已受理过的会先确认再计费，见 retryJob）、
  // 继续查询（可续查时，只查结果不重新提交）、移除（这一格从链上拿掉）。版本卡里展开、手机上在锚在失败标签上的卡里。
  import { t } from '../../../lib/i18n.js';
  import { studio, retryJob, resumeJob, dropTurn } from '../../../modules/studio/media.svelte.js';
  import { errBrief } from '../../../modules/studio/errors.js';
  import { icon } from '../../../modules/studio/icons.js';

  let { turn, model = '', onclose = null } = $props();

  const job = $derived(turn?.jobId ? studio.jobs.find((j) => j.id === turn.jobId) || null : null);
  const b = $derived(errBrief(turn?.error || job?.error || ''));
  let open = $state(false), busy = $state(false), err = $state('');
  // 先把这一轮和任务拍下来：onclose 一关，这张卡就卸载了，props 读不到
  async function retry() {
    const j = job;
    if (!j || busy) return;
    busy = true; err = '';
    const r = await retryJob(j);
    busy = false;
    if (r.ok) onclose?.(); else err = r.error || '';
  }
  async function resume() {
    const j = job;
    if (!j || busy) return;
    busy = true; err = '';
    const r = await resumeJob(j);
    busy = false;
    if (r?.ok) onclose?.(); else err = r?.error || '';
  }
  function remove() { const tn = turn; onclose?.(); dropTurn(tn); }
</script>

<div class="bw-fail">
  <dl class="bw-kv">
    <dt>{t('原因')}</dt><dd class="why">{b.head}</dd>
    {#if model}<dt>{t('模型')}</dt><dd>{model}</dd>{/if}
    {#if job?.upstreamId}<dt>{t('服务商任务 ID')}</dt><dd class="mono sel-text">{job.upstreamId}</dd>{/if}
  </dl>
  {#if b.detail}
    <button class="bw-more" type="button" aria-expanded={open} onclick={() => (open = !open)}>{open ? t('收起详情') : t('详情')}</button>
    {#if open}<small class="bw-detail sel-text">{b.detail}</small>{/if}
  {/if}
  {#if err}<small class="bw-detail sel-text">{err}</small>{/if}
  <div class="bw-row2">
    {#if job?.resumable}<button class="bw-btn pri" type="button" disabled={busy} onclick={resume}>{t('继续查询')}</button>{/if}
    {#if job && !b.policy}<button class="bw-btn" class:pri={!job.resumable} type="button" disabled={busy} onclick={retry}>{@html icon('reload')}<span>{t('重试')}</span></button>{/if}
    <button class="bw-btn" type="button" onclick={remove}>{t('移除')}</button>
  </div>
</div>
