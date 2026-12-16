<script>
  // 手机 / 网页设置（iOS 外壳）› Antigravity 的配置选择与编辑子页：
  // 默认运行模式、默认项目、界面主题、附加目录与系统提示追加。
  import Sym from '../../../ios27/Sym.svelte';
  import ProjectPicker from '../../../ProjectPicker.svelte';
  import { hasNativePickDirectory, nativePickDirectory } from '../../../../lib/nativeDesktop.js';
  import { t } from '../../../../lib/i18n.js';
  import {
    agyPrefs,
    patchAgySettings,
    addAgyExtraDir,
    removeAgyExtraDir,
    resetAgySystemPrompt,
    settingsModeCatalog,
    agyThemeOptions,
  } from '../../../../lib/agy/settings.svelte.js';

  let { pid = '', onModal = null } = $props();

  let pickingExtraDir = $state(false);
  let promptDraft = $state('');
  let promptInitKey = '';

  $effect(() => {
    onModal?.(pickingExtraDir);
    return () => onModal?.(false);
  });

  const cfg = $derived(agyPrefs.settings);
  const modeCat = $derived(settingsModeCatalog());
  const themeOpts = $derived(agyThemeOptions());

  const promptChanged = $derived(
    String(cfg.systemPromptAppend ?? '') !== String(agyPrefs.defaults.systemPromptAppend ?? '')
  );

  $effect(() => {
    if (pid === 'agy:prompt') {
      const serverVal = String(cfg.systemPromptAppend ?? '');
      if (promptInitKey !== serverVal) {
        promptInitKey = serverVal;
        promptDraft = serverVal;
      }
    }
  });

  async function pickExtraFolder() {
    if (hasNativePickDirectory()) {
      const p = await nativePickDirectory(cfg.defaultCwd || '');
      if (p) await addAgyExtraDir(p);
      return;
    }
    pickingExtraDir = true;
  }

  async function savePrompt() {
    const val = String(promptDraft ?? '');
    promptInitKey = val;
    await patchAgySettings({ systemPromptAppend: val }, 'prompt');
  }

  async function restoreDefaultPrompt() {
    const ok = await resetAgySystemPrompt();
    if (ok) {
      promptDraft = String(agyPrefs.settings.systemPromptAppend ?? '');
      promptInitKey = promptDraft;
    }
  }
</script>

{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}

{#if pid === 'agy:mode'}
  <div class="ig">
    {#each modeCat.options as m (m.id)}
      <button class="r" type="button" onclick={() => patchAgySettings({ defaultMode: m.id }, 'defaults')}>
        <span class="r-main">
          <span class="r-tx">{m.name}</span>
          {#if cfg.defaultMode === m.id}{@render check()}{/if}
        </span>
      </button>
    {/each}
  </div>

{:else if pid === 'agy:project'}
  <div class="ig">
    <button class="r" type="button" onclick={() => patchAgySettings({ defaultProjectId: '' }, 'defaults')}>
      <span class="r-main">
        <span class="r-tx">
          <span>{t('不指定（新对话不归入项目）')}</span>
        </span>
        {#if !cfg.defaultProjectId}{@render check()}{/if}
      </span>
    </button>
    {#each agyPrefs.projects as p (p.id)}
      <button class="r" type="button" onclick={() => patchAgySettings({ defaultProjectId: p.id }, 'defaults')}>
        <span class="r-main">
          <span class="r-tx">
            <span>{p.name}</span>
            <span class="r-sub dm-path">{p.path}</span>
          </span>
          {#if cfg.defaultProjectId === p.id}{@render check()}{/if}
        </span>
      </button>
    {/each}
  </div>
  {#if agyPrefs.errors.defaults}<p class="gfoot err">{agyPrefs.errors.defaults}</p>{/if}

{:else if pid === 'agy:theme'}
  <div class="ig">
    {#each themeOpts as o (o.value)}
      <button class="r" type="button" onclick={() => patchAgySettings({ theme: o.value }, 'appearance')}>
        <span class="r-main">
          <span class="r-tx">{o.label}</span>
          {#if cfg.theme === o.value}{@render check()}{/if}
        </span>
      </button>
    {/each}
  </div>

{:else if pid === 'agy:dirs'}
  {#if (cfg.additionalDirectories || []).length > 0}
    <div class="ig">
      {#each cfg.additionalDirectories as dir (dir)}
        <div class="r">
          <span class="r-main">
            <span class="r-tx dm-path">{dir}</span>
            <span class="dv-minis">
              <button
                type="button"
                class="red"
                disabled={agyPrefs.busy === 'dirs'}
                onclick={() => removeAgyExtraDir(dir)}
              >{t('移除')}</button>
            </span>
          </span>
        </div>
      {/each}
    </div>
  {/if}
  <div class="ig">
    <button class="r" type="button" disabled={agyPrefs.busy === 'dirs'} onclick={pickExtraFolder}>
      <span class="r-main center"><span class="r-tx accent">{t('添加目录…')}</span></span>
    </button>
  </div>
  {#if agyPrefs.errors.dirs}<p class="gfoot err">{agyPrefs.errors.dirs}</p>{/if}

{:else if pid === 'agy:prompt'}
  <div class="ig prompt-card">
    <textarea
      class="prompt-area"
      rows="7"
      bind:value={promptDraft}
      placeholder={agyPrefs.defaults.systemPromptAppend}
    ></textarea>
  </div>
  <div class="ig">
    <button
      class="r"
      type="button"
      disabled={agyPrefs.busy === 'prompt' || promptDraft === String(cfg.systemPromptAppend ?? '')}
      onclick={savePrompt}
    >
      <span class="r-main center">
        <span class="r-tx accent">{agyPrefs.busy === 'prompt' ? t('保存中…') : t('保存追加提示词')}</span>
      </span>
    </button>
    {#if promptChanged}
      <button class="r" type="button" disabled={agyPrefs.busy === 'prompt'} onclick={restoreDefaultPrompt}>
        <span class="r-main center"><span class="r-tx">{t('恢复默认')}</span></span>
      </button>
    {/if}
  </div>
  {#if agyPrefs.errors.prompt}<p class="gfoot err">{agyPrefs.errors.prompt}</p>{/if}
{/if}

{#if pickingExtraDir}
  <ProjectPicker
    title={t('添加附加工作目录')}
    preferPath={cfg.defaultCwd || ''}
    onPick={async (dir) => {
      pickingExtraDir = false;
      if (dir) await addAgyExtraDir(dir);
    }}
    onClose={() => { pickingExtraDir = false; }}
  />
{/if}

<style>
  @import '../kit.css';
  .prompt-card { padding: 12px 14px; }
  .prompt-area {
    width: 100%;
    box-sizing: border-box;
    border: 0;
    background: transparent;
    color: var(--i-label);
    font: inherit;
    font-size: 14px;
    line-height: 1.5;
    resize: vertical;
    outline: none;
  }
</style>
