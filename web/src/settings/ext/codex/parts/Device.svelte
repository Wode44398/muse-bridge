<script>
  // ChatGPT 设备码登录：发起 → 验证码与验证页 → 等对方输完。加新账号和重新登录共用。
  // 进度以 cx.flows 为准：总线会推，另外每 2 秒问一次；离开时还在等就取消，服务器会收掉新账号留下的空目录
  import { onDestroy, untrack } from 'svelte';
  import { t, tr } from '../../../../lib/i18n.js';
  import { copyText } from '../../../../lib/clipboard.js';
  import { openExternalUrl } from '../../../../lib/pluginUi.svelte.js';
  import { cancelDeviceLogin, cx, pollDeviceLogin, startDeviceLogin } from '../../../../lib/codex/settings.svelte.js';
  import { flowStateText } from '../../../../lib/codex/settings-logic.js';
  import { Act, ActionRow, Row } from '../../../ui.js';
  /** accountId：重新登录哪个账号，不给就是加新的；auto：一挂上就发起；ondone(流程) 登录成功、或这个账号本来就有 */
  let { accountId = '', label = '', auto = false, ondone, waiting = $bindable(false) } = $props();
  let id = $state(''), now = $state(Date.now()), copied = $state(''), alive = true, told = false, timer = 0;
  const flow = $derived(id ? cx.flows[id] || null : null), st = $derived(flow?.state || '');
  const live = $derived(st === 'pending' || st === 'finishing'), ended = $derived(['failed', 'expired', 'cancelled'].includes(st)), starting = $derived(cx.busy === 'login');
  $effect(() => { waiting = live; });
  const left = $derived.by(() => { if (st !== 'pending' || !flow?.expiresAt) return ''; const s = Math.max(0, Math.floor((Number(flow.expiresAt) - now) / 1000)); return t('{time} 后过期', { time: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }); });
  const page = $derived((flow?.verificationUrl || '').replace(/^https?:\/\//, ''));

  async function begin() {
    if (starting) return;
    drop();
    const f = await startDeviceLogin({ accountId: accountId || null, label: accountId ? '' : label });
    if (!f) return;
    if (alive) id = f.flowId; else cancelDeviceLogin(f.flowId);   // 等回话时已经走开了
  }
  function drop() { if (id && cx.flows[id]?.state === 'pending') cancelDeviceLogin(id); id = ''; }
  $effect(() => { if (auto) untrack(begin); });
  $effect(() => {
    const f = id;
    if (!f || !live) return;
    const poll = setInterval(() => pollDeviceLogin(f), 2000), tick = setInterval(() => { now = Date.now(); }, 1000);
    now = Date.now();
    return () => { clearInterval(poll); clearInterval(tick); };
  });
  $effect(() => { if ((st === 'done' || st === 'duplicate') && !told) { told = true; const f = $state.snapshot(flow); untrack(() => ondone?.(f)); } });
  onDestroy(() => { alive = false; clearTimeout(timer); drop(); });
  async function copy(what, s) { if (!(await copyText(s))) return; copied = what; clearTimeout(timer); timer = window.setTimeout(() => (copied = ''), 1800); }
</script>

{#if live && flow.userCode}
  <div class="code" data-row="codexLogin.code"><span>{t('验证码')}</span><b>{flow.userCode}</b><Act onclick={() => copy('code', flow.userCode)}>{copied === 'code' ? t('已复制') : t('复制')}</Act></div>
  {#if page}<ActionRow label={t('验证页')} sub={page} acts={[{ text: t('打开'), onclick: () => openExternalUrl(flow.verificationUrl) }, { text: copied === 'url' ? t('已复制') : t('复制链接'), onclick: () => copy('url', flow.verificationUrl) }]} />{/if}
{/if}
{#if live}
  <Row label={flowStateText(st)} sub={left}>{#snippet trail()}{#if st === 'pending'}<Act onclick={drop}>{t('取消登录')}</Act>{/if}{/snippet}</Row>
{:else}
  <ActionRow id="codexLogin.start" label={ended ? flowStateText(st) : t('设备码登录')} sub={ended && flow.error && st !== 'cancelled' ? tr(flow.error) : ''} state={cx.errors.login ? 'broken' : ''} error={cx.errors.login}
    acts={[{ text: ended ? t('重新开始') : accountId ? t('开始登录') : t('使用 ChatGPT 账号登录'), busy: starting, busyText: t('正在发起…'), onclick: begin }]} />
{/if}

<style>
  /* 要对着另一块屏幕敲的一串：放大、等宽，和别的行同一道线 */
  .code { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 0 16px; border-top: 1px solid var(--lk-line); padding: 14px 0 16px; }
  .code > span { grid-column: 1 / -1; font-size: 13px; line-height: 18px; color: var(--lk-ink2); }
  .code > b { font: 500 30px/42px var(--lk-mono); letter-spacing: .06em; font-variant-numeric: tabular-nums; user-select: text; }
</style>
