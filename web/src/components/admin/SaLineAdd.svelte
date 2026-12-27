<script>
  // 添加线路：填地址 → 检查 → 逐项看结果 → 启用。检查只是预览，真正登记时服务器会再查一遍，以那次为准。
  import { untrack } from 'svelte';
  import { t, tc, tr } from '../../lib/i18n.js';
  import { errorText } from '../../lib/adminUserChange.js';
  import { pl, addLine, checkLine } from '../../lib/publicLines.svelte.js';
  import { LABEL_MAX, findLine, parseLineInput } from '../../lib/publicLinesView.js';
  import { reason, reportChange } from './lineReport.js';
  import SaLineCheck from './SaLineCheck.svelte';

  let { onclose } = $props();
  let addr = $state('');
  let label = $state('');
  let phase = $state('');      // '' | 'check' | 'add'
  let result = $state(null);   // { origin, check }；改了地址就作废
  let err = $state('');
  let alive = true;
  $effect(() => () => { alive = false; });

  const stage = $derived(phase ? pl.stage[parseLineInput(addr)] : '');
  const ready = $derived(!!result?.check?.ok);
  const edited = () => { result = null; err = ''; };

  function problem(origin) {
    if (!origin) return t('公网地址无效，格式应为 https://bridge.example.com');
    const hit = findLine(pl.data, origin);
    return !hit ? '' : hit.primary ? t('此地址已是主地址。') : t('此线路已存在。');
  }
  async function check() {
    const origin = parseLineInput(addr);
    result = null;
    if ((err = problem(origin))) return;
    phase = 'check';
    try { const c = await checkLine(origin); if (alive) result = { origin, check: c }; }
    catch (e) { if (alive) err = t('检查失败：{reason}', { reason: reason(e) }); }
    phase = '';
  }
  async function enable() {
    const origin = result.origin;
    phase = 'add'; err = '';
    const res = await addLine(origin, label, (late) => reportChange(late, t('已添加线路')));
    phase = '';
    if (!res) return;
    if (res.outcome === 'rejected' && alive) {
      const c = res.error?.body?.check;
      if (c) result = { origin, check: pl.checks[origin] || c };
      else err = tr(errorText(res.error));
      return;
    }
    reportChange(res, t('已添加线路'));   // 没有明确结果的，由线路列表标出来
    if (alive) onclose();
  }
  const go = () => { if (phase) return; if (ready) enable(); else check(); };
  const focus = (node) => untrack(() => node.focus());
</script>

<svelte:window onkeydowncapture={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onclose(); } }} />
<button type="button" class="sa-mask" aria-label={t('关闭')} onclick={onclose}></button>
<div class="sa-modal add" role="dialog" aria-modal="true" aria-labelledby="ln-add-h">
  <h3 id="ln-add-h">{t('添加线路')}</h3>
  <label class="sa-lab" for="ln-addr">{t('公网地址')}</label>
  <input id="ln-addr" class="sa-in sa-mono" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://line.example.com"
    bind:value={addr} oninput={edited} readonly={!!phase} use:focus onkeydown={(e) => { if (e.key === 'Enter') go(); }} />
  <label class="sa-lab" for="ln-label">{t('名称（可选）')}</label>
  <input id="ln-label" class="sa-in" type="text" maxlength={LABEL_MAX} autocomplete="off" bind:value={label} readonly={phase === 'add'}
    onkeydown={(e) => { if (e.key === 'Enter') go(); }} />
  {#if err}<div class="sa-err" role="alert">{err}</div>{/if}
  {#if phase}
    <p role="status">{stage === 'client' ? t('服务器无法访问此地址，正在由当前设备检查…') : phase === 'add' ? t('正在启用…') : t('正在检查…')}</p>
  {:else if result}
    <div role="status"><SaLineCheck check={result.check} origin={result.origin} /></div>
  {/if}
  <div class="acts">
    <button type="button" class="sa-btn" onclick={onclose}>{t('取消')}</button>
    <button type="button" class="sa-btn pri" disabled={!!phase || !addr.trim()} onclick={go}>{ready || phase === 'add' ? t('启用') : result ? t('重新检查') : tc('线路', '检查')}</button>
  </div>
</div>

<style>
  .add { max-width: 460px; }
  .add .sa-mono { font-size: 13.5px; }
</style>
