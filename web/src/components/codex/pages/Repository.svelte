<script>
  import { t } from '../../../lib/i18n.js';
  import { codexApi } from '../../../lib/codex/api.js';
  import { errText } from '../../../lib/codex/store.svelte.js';
  import Icon from '../Icon.svelte';
  import Patch from './Patch.svelte';

  let { project, repo = null, commit = null, reload } = $props();
  let files = $state.raw(null), open = $state(false), selected = $state(''), info = $state.raw(null);
  let error = $state(''), busy = $state(false), confirm = $state(''), message = $state(''), loading = $state(false);
  const rev = $derived(commit?.rev || '');
  const changes = $derived(repo?.files || files || []);
  const restore = $derived(commit ? t('恢复此版本') : t('撤销文件更改'));
  let seq = 0;
  async function expand() {
    if (busy) return;
    open = !open;
    if (!open || !commit || files || loading) return;
    loading = true; error = '';
    try {
      const r = await codexApi.git(project,'files',{ rev });
      files = r.files.map(file => ({ file }));
    } catch (e) { error = errText(e); }
    finally { loading = false; }
  }
  async function inspect(file) {
    const ticket = ++seq;
    selected = selected === file ? '' : file;
    info = null; confirm = ''; message = ''; error = ''; loading = !!selected;
    if (!selected) return;
    try {
      const r = await codexApi.git(project,'preview',{ rev, file });
      if (ticket === seq) info = r;
    } catch (e) { if (ticket === seq) error = errText(e); }
    finally { if (ticket === seq) loading = false; }
  }
  async function apply() {
    if (busy || !info || !confirm) return;
    busy = true;
    try {
      await codexApi.git(project,confirm,{ rev, file:selected, token:info.token, message });
      confirm = ''; info = null; selected = '';
      reload();
    } catch (e) { error = errText(e); confirm = ''; info = null; }
    finally { busy = false; }
  }
</script>

<div class="j-entry" class:j-working={!!repo}>
  {#if repo}
    <button class="j-path" aria-expanded={open} disabled={!changes.length || busy} onclick={expand}>
      <Icon name="branch" /><b>{repo.branch || 'Git'}</b><span>{changes.length ? t('{n} 个文件未提交',{ n:changes.length }) : t('工作区无更改')}</span>
      {#if changes.length}<Icon name="chev" />{/if}
    </button>
  {:else}
    <button class="j-title" aria-expanded={open} disabled={busy} onclick={expand}>{commit.text}</button>
    <small><code>{rev.slice(0,8)}</code>　<button class="j-link" disabled={busy} onclick={expand}>{open ? t('收起') : t('查看变更')}</button></small>
  {/if}
  {#if open}
    {#if !selected && loading}<small>{t('正在读取记录…')}</small>{/if}
    {#if !selected && error}<p class="j-error">{error}</p>{/if}
    {#each changes as change}
      <button class="j-path" disabled={busy} aria-expanded={selected === change.file} onclick={() => inspect(change.file)} title={change.file}>
        <Icon name="chev" />{#if change.status}<code>{change.status}</code>{/if}<span>{change.file}</span>
      </button>
      {#if selected === change.file}
        {#if loading}<small>{t('正在读取记录…')}</small>
        {:else if error}<p class="j-error">{error}</p>
        {:else if info}
          {#if info.binary}<small>{t('二进制文件不支持文本对比')}</small>
          {:else if !info.diff && !rev}<small>{t('工作区无更改')}</small>
          {:else}
            <Patch diff={confirm === 'restore' && rev ? info.compare : info.diff} />
            {#if confirm}
              <div class="j-confirm">
                {#if confirm === 'commit'}
                  <input aria-label={t('提交说明')} placeholder={t('提交说明')} maxlength="500" bind:value={message} disabled={busy} />
                  <p>{t('仅提交此文件的全部当前更改，包括未暂存的部分。')}</p>
                {:else}
                  <p>{rev ? t('工作区文件将替换为所选版本，暂存区保持不变。') : t('此文件的全部未提交更改将丢失，包括其他会话的修改。')}</p>
                {/if}
                <div class="j-actions">
                  <button class="tbtn" disabled={busy} onclick={() => confirm = ''}>{t('取消')}</button>
                  <button class="tbtn pri" disabled={busy || (confirm === 'commit' && !message.trim())} onclick={apply}>{confirm === 'commit' ? t('确认提交') : t('确认恢复')}</button>
                </div>
              </div>
            {:else}
              <div class="j-actions">
                {#if info.canRestore}<button class="tbtn" onclick={() => confirm = 'restore'}>{restore}</button>{/if}
                {#if info.canCommit}<button class="tbtn" onclick={() => confirm = 'commit'}>{t('提交此文件')}</button>{/if}
              </div>
            {/if}
          {/if}
        {/if}
      {/if}
    {/each}
  {/if}
</div>