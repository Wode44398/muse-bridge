<script>
  // 从 Codex 桌面端导入：先扫描，再按工作空间挑对话。取数与勾选用 lib/codex/desktop 那一份，和旧外壳相同
  import { t } from '../../../../lib/i18n.js';
  import { desktopController } from '../../../../lib/codex/desktop.svelte.js';
  import { ActionRow, Btn, Check, Empty, Fold, Row, Search } from '../../../ui.js';
  import { noteDesktop } from '../desktop.svelte.js';
  import { whenText } from '../../../state/serverView.js';
  const sync = desktopController();
  let q = $state(''), open = $state(/** @type {Record<string, boolean>} */ ({}));
  $effect(() => { if (sync.groups) noteDesktop(sync.data); });
  const needle = $derived(q.trim().toLowerCase());
  const groups = $derived((sync.groups || []).map((g) => {
    const name = g.projectless ? t('无项目') : g.name, match = `${name} ${g.path}`.toLowerCase().includes(needle);
    const threads = match ? g.threads : g.threads.filter((x) => x.title.toLowerCase().includes(needle));
    // 还没有的工作空间自己也算一项；原目录不在了的只导入历史记录
    const folder = !g.projectless && !g.exists && !g.missing;
    return { ...g, name, match, threads, folder, ids: [...(folder && match ? [g.key] : []), ...threads.filter((x) => x.changed).map((x) => x.id)] };
  }).filter((g) => g.match || g.threads.length));
  const all = $derived(groups.flatMap((g) => g.ids));
  const some = (ids) => ids.filter((id) => sync.selected.has(id)).length;
  const every = (ids) => ids.length > 0 && some(ids) === ids.length;
  const threadNote = (g, x) => [x.archived ? t('已归档') : '', x.linked ? (x.changed ? t('可更新') : t('已导入')) : '', g.projectless && !x.workspacePath ? t('原目录不可用') : ''].filter(Boolean).join(' · ');
  const about = (g) => (g.projectless ? '' : g.missing ? t('原目录不可用，仅导入历史记录') : g.path);
</script>

<ActionRow id="codexDesktop.scan" label={t('从 Codex 桌面端导入')} sub={sync.result} state={sync.error ? 'broken' : ''} error={sync.error}
  acts={[{ text: sync.groups ? t('重新扫描') : t('扫描'), busy: sync.busy && !!sync.data, busyText: sync.groups ? t('处理中…') : t('正在扫描…'), onclick: sync.scan }]} />
{#if sync.groups}
  {#if !sync.groups.length}<Empty text={t('未找到可导入的内容')} />
  {:else}
    <div class="find"><Search side bind:value={q} placeholder={t('搜索工作空间或对话')} /></div>
    <Row label={needle ? t('全选搜索结果') : t('全选')} role="checkbox" checked={every(all)} disabled={!all.length || sync.busy} onclick={() => sync.select(all, !every(all))}>
      {#snippet lead()}<Check plain on={every(all)} mixed={some(all) > 0} disabled={!all.length || sync.busy} />{/snippet}
      {#snippet trail()}<span class="go"><Btn kind="main" busy={sync.busy} busyText={t('处理中…')} disabled={!sync.selected.size} onclick={sync.submit}>{t('导入所选项（{n}）', { n: sync.selected.size })}</Btn></span>{/snippet}
    </Row>
    {#each groups as g (g.key)}
      {@const on = !!needle || !!open[g.key]}
      <Row label={g.name} sub={about(g)} value={t('{n} 个', { n: g.threads.length })} chev="open" expanded={on} onclick={() => (open = { ...open, [g.key]: !on })}>
        {#snippet lead()}<Check label={g.name} on={every(g.ids)} mixed={some(g.ids) > 0} disabled={!g.ids.length || sync.busy} onchange={(v) => sync.select(g.ids, v)} />{/snippet}
      </Row>
      <Fold open={on}><div class="in">
        {#if g.folder}
          <!-- 选了里面的对话，工作空间一定跟着建 -->
          {@const must = g.threads.some((x) => sync.selected.has(x.id))}
          <Row label={t('导入工作空间')} role="checkbox" checked={must || sync.selected.has(g.key)} disabled={must || sync.busy} onclick={() => sync.select([g.key], !sync.selected.has(g.key))}>{#snippet lead()}<Check plain on={must || sync.selected.has(g.key)} disabled={must} />{/snippet}</Row>
        {/if}
        {#each g.threads as x (x.id)}
          <Row label={x.title || t('未命名对话')} who={threadNote(g, x)} value={whenText(x.updated, { day: true })} role="checkbox" checked={sync.selected.has(x.id)} disabled={!x.changed || sync.busy} onclick={() => sync.select([x.id], !sync.selected.has(x.id))}>{#snippet lead()}<Check plain on={sync.selected.has(x.id)} disabled={!x.changed} />{/snippet}</Row>
        {/each}
      </div></Fold>
    {:else}<Empty text={t('无匹配结果')} />{/each}
    <p class="lk-hint note">{t('导入后与桌面端共用对话记录。从 Bridge 移除对话不影响桌面端原件。')}</p>
  {/if}
{/if}

<style>
  .find { margin: 0 -12px; }
  .in { padding-left: 28px; }
  .go { pointer-events: auto; }
  .note { border-top: 1px solid var(--lk-line); padding-top: 12px !important; }
</style>
