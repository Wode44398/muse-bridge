<script>
  // 新建端口转发：选电脑、填端口、备注（可选）
  import { untrack } from 'svelte';
  import { me, ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { devices, forwards, thisDeviceId } from '../../lib/devices.svelte.js';
  import { Btn, ChoiceRow, Empty, Foot, Row, TextRow } from '../ui.js';
  import { createForward, forwardable } from '../adapters/devices.svelte.js';
  import { cx } from '../context.svelte.js';
  import { useShell } from '../shell/ctx.js';
  const { nav } = useShell(), list = $derived(forwardable().map((d) => ({ value: d.id, label: d.name })));
  let pick = $state(untrack(() => thisDeviceId())), port = $state(''), label = $state(''), bad = $state(''), why = $state(''), busy = $state(false);
  const id = $derived(list.some((o) => o.value === pick) ? pick : list[0]?.value || '');
  const wrong = (p) => (!/^\d+$/.test(p) || +p < 1 || +p > 65535 ? t('端口需在 1 到 65535 之间') : forwards.list.some((f) => f.deviceId === id && f.port === +p) ? t('此端口已转发') : '');
  async function create(e) {
    e.preventDefault();
    if (busy) return;
    if ((bad = wrong(String(port).trim()))) return;
    busy = true; why = '';
    try { await createForward(id, Number(port), label.trim()); if (nav.here?.page === 'me/forward-new') nav.pop(); }   // 等的时候可能已经退出去了，别把上一页也退掉
    catch (err) { why = err?.message || t('创建失败，请重试'); }
    busy = false;
  }
  // 没配预览域名时按路径转发，网页应用里从根路径取的资源会找不到
  const note = $derived(!forwards.loaded || forwards.previewDomain ? '' : me.kind === 'admin' ? t('服务器未配置预览域名，网页应用可能无法完整显示。') : t('服务器未配置预览域名，网页应用可能无法完整显示。请联系管理员配置。'));
</script>

{#if !list.length}{#if devices.loaded}<Empty text={t('暂无可转发端口的电脑')} />{:else if !devices.err}<Row loading />{/if}
{:else}
  <form onsubmit={create}>
    {#if list.length > 1}<ChoiceRow id="forward.device" label={t('电脑')} options={list} value={id} as={cx.touch ? 'list' : 'menu'} onchange={(v) => (pick = v)} />{:else}<Row id="forward.device" label={t('电脑')} value={list[0].label} />{/if}
    <TextRow id="forward.port" form label={t('本机端口')} value={port} mode="numeric" width={120} placeholder={t('例如：{v}', { v: '5173' })} {bad} onchange={(v) => { port = v; bad = ''; }} />
    <TextRow id="forward.label" form label={t('备注')} placeholder={t('可选')} value={label} max={60} width={cx.wide ? 220 : 168} onchange={(v) => (label = v)} />
    {#if note}<p class="lk-hint note">{note}</p>{/if}
    <Foot {why}><Btn type="submit" kind="main" {busy} busyText={t('正在创建…')} disabled={!String(port).trim() || ui.offline}>{t('创建转发')}</Btn></Foot>
  </form>
{/if}

<style>
  .note { border-top: 1px solid var(--lk-line); padding: 12px 0 0 !important; }
</style>
