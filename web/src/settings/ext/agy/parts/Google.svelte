<script>
  // Google 授权：打开授权页 → 浏览器里点完自动跳回，或把授权码、跳转后的链接粘进来。加新账号和重新授权共用。
  // cli：由服务器上的 agy 代为登录，不会自己跳回来，只能粘贴。离开时还在等就取消，不留一个没人管的授权
  import { onDestroy } from 'svelte';
  import { t, tr } from '../../../../lib/i18n.js';
  import { copyText } from '../../../../lib/clipboard.js';
  import { openExternalUrl } from '../../../../lib/pluginUi.svelte.js';
  import { cancelAgyOAuth, finishAgyOAuth, pollAgyOAuth, startAgyOAuth } from '../../../../lib/agy/pool.svelte.js';
  import { Act, ActionRow, LineForm, Row } from '../../../ui.js';
  /** accountId：重新授权哪个账号，不给就是加新的；ondone(回包) 授权成功 */
  let { accountId = '', label = '', plan = '', ondone, waiting = $bindable(false) } = $props();
  let flow = $state.raw(/** @type {{ flowId: string, url: string, mode?: string } | null} */ (null)), busy = $state(''), why = $state(''), code = $state(''), copied = $state(false), alive = true, timer = 0;
  const cli = $derived(flow?.mode === 'cli');
  /** 自动跳回和粘贴可能同时成功，同一次授权只报一次 */
  let told = '';
  function succeed(f, r) { if (flow === f) flow = null; if (told === f.flowId) return; told = f.flowId; ondone?.(r); }
  $effect(() => { waiting = !!flow; });

  async function begin() {
    if (busy) return;
    drop(); busy = 'start'; why = '';
    const r = await startAgyOAuth({ label: label.trim(), accountId, plan });
    busy = '';
    if (!r.ok) { why = r.error || t('无法发起 Google 授权'); return; }
    if (!alive) { cancelAgyOAuth(r.flowId); return; }
    flow = { flowId: r.flowId, url: r.url, mode: r.mode };
    openExternalUrl(r.url);
  }
  $effect(() => {
    const f = flow;
    if (!f || f.mode === 'cli') return;
    const id = setInterval(async () => {
      const st = await pollAgyOAuth(f.flowId);
      if (flow !== f) return;
      if (st?.status === 'done') succeed(f, st);
      else if (st?.status === 'error' || st?.status === 'expired') { flow = null; why = tr(st.error) || t('授权未完成，请重试'); }
    }, 1500);
    return () => clearInterval(id);
  });
  async function finish(input) {
    const f = flow;
    if (!f || busy) return;
    busy = 'finish'; why = '';
    const r = await finishAgyOAuth({ flowId: f.flowId, input, label: label.trim(), plan });
    busy = '';
    if (!r.ok) { if (flow === f) why = r.error || t('完成授权失败'); return; }
    succeed(f, r);
  }
  function drop() { if (flow) cancelAgyOAuth(flow.flowId); flow = null; code = ''; }
  onDestroy(() => { alive = false; clearTimeout(timer); drop(); });
  async function copy() { if (!flow || !(await copyText(flow.url))) return; copied = true; clearTimeout(timer); timer = window.setTimeout(() => (copied = false), 1800); }
</script>

{#if flow}
  <Row label={cli ? t('等待粘贴授权码…') : t('等待浏览器完成授权…')}>{#snippet trail()}<Act onclick={drop}>{t('取消')}</Act>{/snippet}</Row>
  <ActionRow label={t('授权页')} acts={[{ text: t('重新打开'), onclick: () => openExternalUrl(flow.url) }, { text: copied ? t('已复制') : t('复制链接'), onclick: copy }]} />
  <div class="paste">
    <p class="lk-hint">{cli ? t('请在浏览器中完成授权，并将页面显示的授权码或链接粘贴到下方。如需添加其他账号，请在授权页切换账号或使用无痕窗口。') : t('在其他设备上完成授权后，页面将跳转到 localhost。请复制地址栏中的完整链接并粘贴到下方。')}</p>
    <LineForm bind:value={code} label={t('授权码或回调链接')} placeholder={t('粘贴授权码或回调链接')} yes={t('完成授权')} busy={busy === 'finish'} busyText={t('提交中…')} onsubmit={finish} />
    {#if why}<p class="lk-hint bad" role="alert">{why}</p>{/if}
  </div>
{:else}
  <ActionRow id="agyLogin.start" label={t('Google 账号授权')} state={why ? 'broken' : ''} error={why} acts={[{ text: accountId ? t('重新授权') : t('使用 Google 账号登录'), busy: busy === 'start', busyText: t('正在发起…'), onclick: begin }]} />
{/if}

<style>
  .paste { border-top: 1px solid var(--lk-line); padding: 12px 0 10px; }
  .bad { color: var(--lk-red); }
</style>
