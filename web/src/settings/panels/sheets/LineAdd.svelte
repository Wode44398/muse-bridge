<script>
  // 添加线路：填地址 → 检查 → 看结果 → 启用。检查只是先看一眼，登记时服务器会再查一遍，以那次为准。
  import { onDestroy } from 'svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { addLine, checkLine, pl } from '../../../lib/publicLines.svelte.js';
  import { findLine, parseLineInput } from '../../../lib/publicLinesView.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { Btn, Field, Foot } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { reasonOf as reason } from '../../state/reason.js';
  import CheckResult from '../net/CheckResult.svelte';
  let { onclose } = $props();
  let address = $state(''), label = $state(''), phase = $state(''), why = $state('');
  let result = $state.raw(/** @type {{ origin: string, check: any } | null} */ (null)), alive = true;   // 改了地址就作废
  onDestroy(() => { alive = false; });
  const stage = $derived(phase ? pl.stage[parseLineInput(address)] : ''), pass = $derived(!!result?.check?.ok);

  function problem(origin) {
    if (!origin) return t('公网地址无效，格式应为 https://bridge.example.com');
    const hit = findLine(pl.data, origin);
    return !hit ? '' : hit.primary ? t('此地址已是主地址。') : t('此线路已存在。');
  }
  async function check() {
    const origin = parseLineInput(address);
    result = null;
    if ((why = problem(origin))) return;
    phase = 'check';
    try { const c = await checkLine(origin); if (alive) result = { origin, check: c }; }
    catch (e) { if (alive) why = t('检查失败：{reason}', { reason: reason(e) }); }
    phase = '';
  }
  function told(res) {
    if (res.outcome === 'saved') showToast(t('已添加线路'));
    else if (res.outcome !== 'waiting') showToast(res.outcome === 'rejected' ? reason(res.error) : t('无法确认更改是否生效，已标记为「尚未核实」'), 'err');
  }
  async function enable() {
    const origin = /** @type {any} */ (result).origin;
    phase = 'add'; why = '';
    const res = await addLine(origin, label, told);
    phase = '';
    if (!res) { why = t('正在保存其他更改，请稍后重试'); return; }
    if (res.outcome === 'rejected' && alive) {
      const c = res.error?.body?.check;
      if (c) result = { origin, check: pl.checks[origin] || c }; else why = reason(res.error);
      return;
    }
    told(res);   // 没有明确结果的由名单标出来
    if (alive) onclose?.();
  }
  const go = (e) => { e.preventDefault(); if (!phase && address.trim()) { if (pass) enable(); else check(); } };
</script>

<form onsubmit={go}>
  <Field label={t('公网地址')} bind:value={address} placeholder="https://line.example.com" mode="url" bad={why} focus={!cx.touch} disabled={!!phase} oninput={() => { result = null; why = ''; }} />
  <Field label={t('名称')} bind:value={label} placeholder={t('可选')} disabled={phase === 'add'} />
  {#if phase}<p class="lk-hint say" role="status">{stage === 'client' ? t('服务器无法访问此地址，正在由当前设备检查…') : phase === 'add' ? t('正在启用…') : t('正在检查…')}</p>
  {:else if result}<div class="say" role="status"><CheckResult check={result.check} origin={result.origin} /></div>{/if}
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn type="submit" kind="main" busy={!!phase} busyText={phase === 'add' ? t('正在启用…') : t('正在检查…')} disabled={!address.trim()}>{pass ? t('启用') : result ? t('重新检查') : tc('线路', '检查')}</Btn></Foot>
</form>

<style>
  .say { border-top: 1px solid var(--lk-line); padding: 12px 0 0; }
</style>
