<script>
  // 新建预设：名称、从哪一份复制
  import { untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { presetError, presetName } from '../../../lib/promptPresets/create.svelte.js';
  import { Btn, Field, Foot, Pick } from '../../ui.js';
  let { desk, onclose } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { pp } = desk.product.store;
  let name = $state(''), from = $state(untrack(() => desk.cur)), why = $state(''), busy = $state(false);
  async function go(e) {
    e?.preventDefault(); if (busy) return;
    why = desk.nameBad(name); if (why) return;
    busy = true;
    try { await desk.add(name, from); onclose(); } catch (x) { why = presetError(x); }
    busy = false;
  }
</script>
<div class="lk-sheet"><h2 class="lk-h2">{t('新建预设')}</h2>
<form onsubmit={go}>
  <Field label={t('名称')} bind:value={name} focus bad={why} placeholder={t('例如：代码审查')} oninput={() => (why = '')} />
  <div class="lk-fr far"><span>{t('复制自')}</span><Pick label={t('复制自')} options={pp.list.map((x) => ({ value: x.id, label: presetName(x) }))} value={from} onchange={(v) => (from = v)} /></div>
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn kind="main" {busy} busyText={t('正在新建…')} onclick={go}>{t('新建')}</Btn></Foot>
</form></div>
