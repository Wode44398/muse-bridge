<script>
  // 批准卡片 · 工具调用（kind:'tool'）：连接器上会改东西的调用（跑命令、写文件、动桌面……）先在这里批准才执行。
  // 三个选择：拒绝、允许一次、这段时间内同类都允许（windowMin > 0 时才有，「同类」的口径由服务端定，见 windowKey）。
  // 一条请求一个实例（外层按 id 重建）。
  import { t, tr } from '../../lib/i18n.js';

  let { item, busy = false, titleId = '', onDecide } = $props();

  let open = $state(false);
  let err = $state('');
  const uid = $props.id();

  async function decide(allow, win = false) {
    if (busy) return;
    err = '';
    const e = await onDecide(allow, allow && win ? { window: true } : {});
    if (e) err = e;
  }
</script>

<h2 class="ca-title" id={titleId}>{t('{client} 请求操作', { client: item.client || t('客户端') })}</h2>

<p class="ca-what"><span>{tr(item.title || item.tool)}</span>{#if item.tool && item.title}<span class="ca-tool">{item.tool}</span>{/if}</p>
{#if item.summary}<pre class="ca-sum sel-text">{tr(item.summary)}</pre>{/if}

{#if item.detail}
  <button type="button" class="ca-more" aria-expanded={open} aria-controls="{uid}-detail" onclick={() => (open = !open)}>
    <svg class:up={open} viewBox="0 0 10 6" width="10" height="6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
    {open ? t('收起详情') : t('展开详情')}
  </button>
  {#if open}<pre class="ca-detail sel-text" id="{uid}-detail">{item.detail}</pre>{/if}
{/if}

{#if err}<p class="ca-err" role="alert">{tr(err)}</p>{/if}

<div class="ca-acts" class:three={item.windowMin > 0}>
  <button type="button" class="ca-btn" disabled={busy} onclick={() => decide(false)}>{t('拒绝')}</button>
  {#if item.windowMin > 0}
    <button type="button" class="ca-btn" disabled={busy} onclick={() => decide(true, true)}>{t('{n} 分钟内允许同类操作', { n: item.windowMin })}</button>
  {/if}
  <button type="button" class="ca-btn primary" disabled={busy} onclick={() => decide(true)}>{t('允许一次')}</button>
</div>
