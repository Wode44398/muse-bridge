<script>
  // 一家 agent 适合做什么，派发时给别的 agent 看。写完点保存（Ctrl+Enter 也行）。草稿用整表保存那一套，保存条由页来画；
  // 和别的整表保存的页不同：走开就看不到写了一半的，所以离开这一页时就问，不等到关设置
  import { t } from '../../lib/i18n.js';
  import { HINT_MAX, hintLen } from '../../components/settings/collab/core.js';
  import { Act, TextRow } from '../ui.js';
  import { cellOf } from '../adapters/index.js';
  import { formatLoc } from '../core/loc.js';
  import { unread } from '../core/unread.js';
  import { discardDraft, draftBusy, draftCount, draftOf, saveDraft, setDraft } from '../draft.svelte.js';
  import { act, acting, blocked, broke } from '../write.svelte.js';
  import { useShell } from '../shell/ctx.js';
  let { arg } = $props();
  const REF = 'collab.hint', RESET = 'collab.resetHint', { page } = useShell(), at = $derived({ arg }), key = $derived(formatLoc({ page: 'shared/collab-hint', arg }));
  const cell = $derived(cellOf(REF, at)), stale = $derived(blocked(REF, at) === 'stale'), why = $derived(broke(RESET, at));
  const text = $derived(String(draftOf(key, REF, at)?.value ?? cell?.value ?? ''));
  $effect(() => page.hold({ dirty: () => draftCount(key) > 0, save: () => saveDraft(key), discard: () => discardDraft(key) }));
  async function reset() { if (await act(RESET, at, { inline: true })) discardDraft(key); }
  function keys(e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && draftCount(key)) saveDraft(key); }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions 只是在里面的输入框上多认一个快捷键 -->
<div onkeydown={keys}>
  <TextRow id="collab.hint.text" form lines={4} max={HINT_MAX} label={t('适合的任务')} value={text} loading={unread(cell) === 'loading'} {stale} disabled={draftBusy(key)} state={why ? 'broken' : ''} error={why} onretry={reset} onchange={(v) => setDraft(key, REF, at, v)} />
</div>
<p class="foot"><span>{hintLen(text)} / {HINT_MAX}</span>{#if cell?.changed}<Act busy={acting(RESET, at)} busyText={t('正在恢复…')} disabled={!!blocked(REF, at)} onclick={reset}>{t('恢复默认')}</Act>{/if}</p>

<style>
  .foot { display: flex; justify-content: space-between; align-items: center; font-size: 13px; line-height: 24px; font-variant-numeric: tabular-nums; }
  .foot span { color: var(--lk-ink3); }
</style>
