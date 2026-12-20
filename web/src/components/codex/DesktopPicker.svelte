<script>
  import { t, tr } from '../../lib/i18n.js';

  let { sync } = $props();
  let query = $state('');
  const needle = $derived(query.trim().toLowerCase());
  const groups = $derived((sync.groups || []).map(g => {
    const name = g.projectless ? t('无项目') : g.name;
    const match = (name + ' ' + g.path).toLowerCase().includes(needle);
    const threads = match ? g.threads : g.threads.filter(x => x.title.toLowerCase().includes(needle));
    const folder = !g.projectless && !g.exists && !g.missing;
    const ids = [...(folder && match ? [g.key] : []), ...threads.filter(x => x.changed).map(x => x.id)];
    return { ...g, name, match, threads, folder, ids };
  }).filter(g => g.match || g.threads.length));
  const all = $derived(groups.flatMap(g => g.ids));
  const picked = ids => ids.filter(id => sync.selected.has(id)).length;
</script>

{#snippet check(ids, label)}
  {@const n = picked(ids)}
  <input type="checkbox" aria-label={label} checked={!!n && n === ids.length} indeterminate={!!n && n < ids.length}
    disabled={!ids.length || sync.busy} onchange={e => sync.select(ids, e.currentTarget.checked)} />
{/snippet}

<div class="picker">
  {#if sync.data?.enabled && sync.data.last}
    <p>{t('上次同步')} · {new Date(sync.data.last).toLocaleString()}</p>
  {/if}
  {#if sync.error || sync.data?.error}<p class="error" role="alert">{sync.error || tr(sync.data.error)}</p>{/if}
  {#if sync.result}<p role="status">{sync.result}</p>{/if}
  {#if sync.groups}
    <div class="tools">
      <input type="search" bind:value={query} placeholder={t('搜索工作空间或对话')} aria-label={t('搜索工作空间或对话')} />
      <button disabled={sync.busy} onclick={sync.scan}>{t('重新扫描')}</button>
    </div>
    <div class="tools">
      <label>{@render check(all, t('全选'))}{needle ? t('全选搜索结果') : t('全选')}</label>
      <button class="primary" disabled={sync.busy || !sync.selected.size} onclick={sync.submit}>
        {sync.busy ? t('处理中…') : t('导入所选项（{n}）', { n:sync.selected.size })}
      </button>
    </div>
    <div class="list">
      {#each groups as g (g.key)}
        <div class="folder">
          {@render check(g.ids, g.name)}
          <details open={!!needle}>
            <summary>
              <span class="title"><strong>{g.name}</strong><small dir="auto">{g.path}</small></span>
              <span class="count">{g.threads.length}</span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 3l5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </summary>
            {#if !g.projectless}
            {#if g.missing}<p>{t('原目录不可用，仅导入历史记录')}</p>
            {:else if g.exists}<p>{t('已关联现有工作空间')}</p>
            {:else if g.threads.some(x => sync.selected.has(x.id))}
              <label><input type="checkbox" checked disabled />{t('导入工作空间')}</label>
            {:else}<label>{@render check([g.key], t('导入工作空间'))}{t('导入工作空间')}</label>{/if}
            {/if}
            {#each g.threads as x (x.id)}
              <label>
                {@render check(x.changed ? [x.id] : [], x.title || t('无标题'))}
                <span class="title">{x.title || t('无标题')}
                  <small>{g.projectless && !x.workspacePath ? t('原目录不可用，仅导入历史记录') + ' · ' : ''}{new Date(x.updated).toLocaleDateString()}{x.archived ? ' · ' + t('已归档') : ''}{x.linked ? ' · ' + (x.changed ? t('可更新') : t('已导入')) : ''}</small>
                </span>
              </label>
            {/each}
          </details>
        </div>
      {:else}<p>{needle ? t('无匹配结果') : t('未找到可导入的内容')}</p>{/each}
    </div>
    <p>{t('导入对话时将关联原工作空间。续聊共用桌面端记录，从 Bridge 移除对话会保留桌面端原件。')}</p>
  {/if}
</div>

<style>
  .picker { --line:var(--i-sep,var(--dsk-line)); --ink:var(--i-label,var(--dsk-ink)); color:var(--ink); font-size:14px; line-height:1.4; }
  .picker:not(:empty) { padding: 8px 16px 14px }
  p,small,.count { font-size:12px; color:var(--i-label2,var(--dsk-ink-2)); }
  p { margin:6px 0; line-height:1.55; }
  .error { color:var(--i-red,#bf493a) }
  .tools,.folder,summary,label { display:flex; align-items:center; gap:10px; min-width:0 }
  .tools { justify-content:space-between; margin:8px 0 }
  input[type=search] { flex:1; min-width:0; font:inherit; border:0; color:inherit; padding:9px 12px; border-radius:10px; background:color-mix(in srgb,currentColor 6%,transparent) }
  input[type=checkbox] { appearance:auto; width:18px; height:18px; flex:none; accent-color:var(--ink); cursor:pointer; margin:0 }
  button { font:inherit; font-weight:500; color:inherit; border:0; background:none; cursor:pointer; padding:8px 0 }
  .primary { background:var(--ink); color:var(--i-card,var(--dsk-panel)); border-radius:18px; padding:8px 14px; }
  button:disabled { opacity:.42; cursor:default }
  .list { max-height:min(54vh,520px); overflow:auto; overscroll-behavior:contain }
  .folder { align-items:flex-start; border-top:1px solid var(--line) }
  .folder > input { margin-top:21px }
  details, .title { flex:1; min-width:0 }
  .title { display:block; overflow-wrap:anywhere }
  strong { font-weight:550 }
  summary, label { cursor:pointer; min-height:40px }
  summary { min-height:60px; list-style:none }
  summary::-webkit-details-marker { display:none }
  small { display:block; margin-top:2px; overflow:hidden; white-space:nowrap; mask-image:linear-gradient(to left,transparent,#000 16px) }
  details[open] svg { transform:rotate(90deg) }
  svg { transition:transform .18s; opacity:.6; flex:none }
  details label { padding:6px 0; border-top:1px solid var(--line) }
  details label:has(input:disabled) { opacity:.6 }
</style>
