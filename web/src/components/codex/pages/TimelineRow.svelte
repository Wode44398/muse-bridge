<script>
  import { t } from '../../../lib/i18n.js';
  import { errText } from '../../../lib/codex/store.svelte.js';
  import { codexApi } from '../../../lib/codex/api.js';
  import { visit } from '../../../lib/codex/journal.svelte.js';
  import Icon from '../Icon.svelte';
  import Patch from './Patch.svelte';
  import Artifacts from './Artifacts.svelte';

  let { row } = $props();
  let selected = $state(-1), detail = $state.raw(null), error = $state(''), loading = $state(false);
  async function expand(i) {
    selected = selected === i ? -1 : i;
    if (detail || selected < 0 || loading) return;
    loading = true; error = '';
    try {
      const r = await codexApi.history({ mode:'timeline', sid:row.sid, detail:row.index });
      const match = r.rows[0];
      if (!match || match.turnId !== row.turnId || match.at !== row.at) throw new Error(t('记录已变更，请刷新后重试。'));
      detail = match.changes;
    } catch (e) { error = errText(e); }
    finally { loading = false; }
  }
</script>

<div class="j-entry">
  <button class="j-title" onclick={() => visit({ ...row, kind:'user' })}>{row.prompt || row.title}</button>
  <small>{row.title}{row.model ? '　'+row.model : ''}{#if row.status === 'error'}　<span class="negative">{t('失败')}</span>{/if}</small>
  {#if row.text}<button class="j-summary" onclick={() => visit(row)}>{row.text}</button>{/if}
  {#each row.changes as change,i}
    <button class="j-path" aria-expanded={selected === i} onclick={() => expand(i)} title={change.file}>
      <Icon name="chev" /><span dir="auto">{change.file}</span><em>+{change.plus}</em><em class="negative">−{change.minus}</em>
    </button>
    {#if selected === i}
      {#if error}<p class="j-error">{error}</p>
      {:else if loading}<small>{t('正在读取记录…')}</small>
      {:else if detail?.[i]}<Patch diff={detail[i].diff} type={change.type} />{/if}
    {/if}
  {/each}
  {#each row.tests as test}
    <button class="j-path" title={test.cmd} onclick={() => visit({ ...row, kind:'tool', id:test.id })}>
      <Icon name="term" /><span>{test.cmd}</span>
      <em class:negative={test.exit != null && test.exit !== 0}>{test.exit == null ? t('未完成') : test.exit === 0 ? t('通过') : t('失败')}</em>
    </button>
  {/each}
  {#if row.files.length}<Artifacts files={row.files.map(file => ({ file, sid:row.sid }))} />{/if}
  {#if row.partial}<small>{t('部分差异未保存')}</small>{/if}
</div>