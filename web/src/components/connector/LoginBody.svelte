<script>
  // 批准卡片 · 连接请求（kind:'login'）：授权页上没有 bridge 登录态时，客户端请用户到这里确认。
  // 要输入授权页上显示的 6 位数字才能允许——别人推来的授权链接，没看着那一页的人输不出这个数字。
  // 一条请求一个实例（外层按 id 重建），输入的数字、完全访问开关、错误都只属于这一条。
  import { t, tr } from '../../lib/i18n.js';
  import CodeInput from './CodeInput.svelte';

  let { item, busy = false, titleId = '', onDecide } = $props();

  const c = $derived(item.client || {});
  const who = $derived(c.verified ? (c.host || c.name) : (c.name || c.host || t('未命名客户端')));
  // manual = 用户自己在设置里登记的客户端（名字是登记人起的）；bind = 这次允许后固定跳回地址
  const wantsFull = $derived((item.scopes || []).includes('full'));
  let full = $state(true);
  let code = $state('');
  let err = $state('');
  let codeEl = $state();
  const uid = $props.id();
  const fine = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;   // 触屏上不自动弹键盘

  async function decide(allow) {
    if (busy) return;
    if (allow && code.length !== 6) return;
    err = '';
    const e = await onDecide(allow, allow ? { code, full: wantsFull && item.fullAllowed && full } : {});
    if (e) { err = e; code = ''; codeEl?.focus(); }
  }
</script>

<h2 class="ca-title" id={titleId}>{t('连接请求')}</h2>

<div class="ca-who">
  <span class="ca-name sel-text">{who}</span>
  {#if c.verified}
    <span class="ca-badge ok">
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M6 .9 7.4 2l1.8-.1.5 1.7 1.5 1-.6 1.7.6 1.7-1.5 1-.5 1.7-1.8-.1L6 11.1 4.6 10l-1.8.1-.5-1.7-1.5-1 .6-1.7-.6-1.7 1.5-1 .5-1.7L4.6 2Z" fill="currentColor" /><path d="M3.9 6.1 5.3 7.4 8.1 4.6" fill="none" stroke="var(--ca-surface)" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg>
      {t('已验证')}
    </span>
  {:else if c.manual}
    <span class="ca-badge">
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" stroke-width="1.2" /><path d="M3.9 6.1 5.3 7.4 8.1 4.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
      {t('手动登记')}
    </span>
  {:else}
    <span class="ca-badge">
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 1.4" /></svg>
      {t('未验证')}
    </span>
  {/if}
</div>
{#if !c.verified && !c.manual}<p class="ca-note">{t('名称由客户端自行提供，无法核实。')}</p>{/if}

{#if c.redirectHost}
  <p class="ca-line">{t('授权后返回')} <span class="ca-mono sel-text">{c.redirectHost}</span></p>
{/if}
{#if c.bind}
  <p class="ca-note warn">{t('首次授权：允许后，返回地址将固定为 {host}，此后不接受其他地址。', { host: c.redirectHost || '—' })}</p>
{/if}
{#if c.loopbackOnly}
  <p class="ca-note warn">{t('授权后将返回本机程序。任何本地程序均可占用此类地址，请仅在本人刚发起连接时允许。')}</p>
{/if}

<div class="ca-perms">
  <div class="ca-perm">
    <span class="ca-perm-tx"><span class="ca-perm-t">{t('Bridge 操作')}</span><span class="ca-perm-d">{t('查阅手册、读取会话、向 Claude 分派任务、记忆与定时任务')}</span></span>
    <svg class="ca-perm-ck" viewBox="0 0 12 10" width="12" height="10" aria-hidden="true"><path d="M1 5.2 4.4 8.6 11 1.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
  </div>
  {#if wantsFull}
    <div class="ca-perm">
      <span class="ca-perm-tx"><span class="ca-perm-t">{t('完全访问')}</span><span class="ca-perm-d">{item.fullAllowed ? t('服务器上的文件与命令、你的电脑、手机') : t('当前账号仅可授予 Bridge 操作')}</span></span>
      {#if item.fullAllowed}
        <button type="button" class="ca-sw" class:on={full} role="switch" aria-checked={full} aria-label={t('完全访问')} onclick={() => (full = !full)}><span></span></button>
      {/if}
    </div>
  {/if}
</div>

<label class="ca-code-l" for="{uid}-code">{t('输入授权页上显示的 6 位数字')}</label>
<CodeInput bind:this={codeEl} bind:value={code} id="{uid}-code" invalid={!!err} autofocus={fine} onenter={() => decide(true)} />
{#if err}<p class="ca-err" role="alert">{tr(err)}</p>{/if}

<div class="ca-acts">
  <button type="button" class="ca-btn" disabled={busy} onclick={() => decide(false)}>{t('拒绝')}</button>
  <button type="button" class="ca-btn primary" disabled={busy || code.length !== 6} onclick={() => decide(true)}>{t('允许')}</button>
</div>
